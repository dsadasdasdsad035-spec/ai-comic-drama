import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { openBillingDbFile, getBillingDb } from './server/billing/db.mjs'
import {
  seedPriceCatalogIfEmpty,
  extractUpstreamActualCostCredits,
  aggregateUpstreamActualCostCredits,
  settleUpstreamActualBreakdown,
  settleTextBreakdown,
  bulkUpdateMarkupRate,
  resetToRecommendedPricing,
  invalidatePriceRulesCache,
} from './server/billing/price-catalog.mjs'
import { registerUser, loginUser } from './server/billing/auth.mjs'
import { creditWallet, listLedger, queryUserBillingDetails } from './server/billing/wallet.mjs'
import {
  guardApimartText,
  finalizeApimartText,
  guardApimartImage,
  finalizeApimartImage,
  guardApimartVideo,
  finalizeApimartVideo,
  guardApimartAudio,
  finalizeApimartAudio,
  guardApimartMusic,
  finalizeApimartMusic,
} from './server/billing/guard.mjs'
import { ChatStreamParser } from './server/text-stream.mjs'
import { parseChatBody } from './server/apimart.mjs'

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-billing-dual-'))
const dbPath = path.join(tmpDir, 'billing.sqlite')

process.env.BILLING_DB_PATH = dbPath
process.env.APIMART_API_KEY = 'platform-test-key'

try {
  openBillingDbFile(dbPath)
  seedPriceCatalogIfEmpty()

  // 1. 纯函数提取校验：Credits 别名优先、USD×10 换算、响应头、无效/零值忽略
  {
    const c1 = extractUpstreamActualCostCredits({ usage: { credits: 0.5, cost: 0.99 } })
    assert.ok(c1)
    assert.equal(c1.unit, 'credits')
    assert.equal(c1.upstreamCostCredits, 0.5)
    assert.equal(c1.upstreamCostMicro, 500_000)

    const c2 = extractUpstreamActualCostCredits({ usage: { cost_credits: '1.25' } })
    assert.ok(c2)
    assert.equal(c2.unit, 'credits')
    assert.equal(c2.upstreamCostCredits, 1.25)

    // Seedance 2.5 真实结构：同时有 cost (USD) 与 credits_cost (Credits) 时优先 Credits
    const s25 = extractUpstreamActualCostCredits({
      status: 'completed',
      cost: 1.6902,
      credits_cost: 16.902,
      usage: { completion_tokens: 281700 },
    })
    assert.ok(s25)
    assert.equal(s25.unit, 'credits')
    assert.equal(s25.upstreamCostCredits, 16.902)
    assert.equal(s25.upstreamCostMicro, 16_902_000)

    // USD 换算：usage.cost = $0.15 => 1.5 Credits
    const u1 = extractUpstreamActualCostCredits({ usage: { cost: 0.15 } })
    assert.ok(u1)
    assert.equal(u1.unit, 'usd')
    assert.equal(u1.upstreamCostCredits, 1.5)
    assert.equal(u1.upstreamCostMicro, 1_500_000)

    // 响应头 x-credits / x-cost（兼容 Fetch Headers 与普通对象）
    const hCredits = extractUpstreamActualCostCredits({}, new Headers({ 'X-Credits': '2.4' }))
    assert.ok(hCredits)
    assert.equal(hCredits.unit, 'credits')
    assert.equal(hCredits.upstreamCostCredits, 2.4)
    assert.equal(hCredits.field, 'header:x-credits')

    const hUsd = extractUpstreamActualCostCredits({}, { 'x-cost': '0.3' })
    assert.ok(hUsd)
    assert.equal(hUsd.unit, 'usd')
    assert.equal(hUsd.upstreamCostCredits, 3.0)
    assert.equal(hUsd.field, 'header:x-cost')

    // apib.ai 实测文本返回结构（无实扣字段）与零值/负值 => null
    assert.equal(
      extractUpstreamActualCostCredits({
        id: 'chatcmpl-test',
        usage: { prompt_tokens: 9, completion_tokens: 1, total_tokens: 10 },
      }),
      null,
    )
    assert.equal(extractUpstreamActualCostCredits({ usage: { cost: 0, credits: 0 } }), null)
    assert.equal(extractUpstreamActualCostCredits({ usage: { cost: -0.5, credits: '' } }), null)

    // 多图批量聚合：全部命中才聚合，部分缺失返回 null（回退本地费率表防漏扣）
    const batchOk = aggregateUpstreamActualCostCredits([{ credits_cost: 0.36 }, { cost: 0.036 }])
    assert.ok(batchOk)
    assert.equal(batchOk.upstreamCostMicro, 720_000)
    assert.equal(batchOk.batchCount, 2)
    assert.equal(aggregateUpstreamActualCostCredits([{ credits_cost: 0.36 }, { status: 'completed' }]), null)
  }

  // 准备测试用户与足够余额
  const reg = registerUser('dual-settle@example.com', 'Pass123456!')
  getBillingDb().prepare(`UPDATE users SET email_verified_at = datetime('now') WHERE id = ?`).run(reg.userId)
  const login = loginUser('dual-settle@example.com', 'Pass123456!')
  const req = { headers: { authorization: `Bearer ${login.token}`, 'x-client-type': 'web' } }
  const provider = { kind: 'apimart', apiKey: '' }
  const uid = reg.userId
  creditWallet(uid, 500, 'gift', 'test', 'dual-init')

  // 2. 文本第 1 层：上游实扣 Credits 优先 × 对应规则倍率（1.20x），ledger & usage_events 标记 pricingSource: "upstream_actual"
  {
    const ctx = guardApimartText({ provider, req, model: 'gpt-5.1', body: { prompt: 'hello', maxTokens: 500 } })
    assert.ok(!ctx.error)
    finalizeApimartText(ctx, { prompt_tokens: 1000, completion_tokens: 500, credits: 2.0 })

    const ledger = listLedger(uid, 1, 0)[0]
    assert.equal(ledger.meta.pricingSource, 'upstream_actual')
    assert.equal(ledger.upstream_cost_micro, 2_000_000)
    assert.equal(ledger.platform_markup_micro, 400_000)
    assert.equal(ledger.total_charge_micro, 2_400_000)
    assert.equal(ledger.upstream_cost_micro + ledger.platform_markup_micro, ledger.total_charge_micro)
    assert.equal(ledger.meta.upstream_actual.unit, 'credits')

    const detail = queryUserBillingDetails(uid, { limit: 1 }).items[0]
    assert.equal(detail.meta.pricingSource, 'upstream_actual')
    assert.equal(detail.total_charge_micro, 2_400_000)
  }

  // 3. 文本第 1 层：上游实扣 USD（usage.cost）自动 ×10 换算 Credits 后 × (1 + markupRate)
  {
    const ctx = guardApimartText({ provider, req, model: 'gpt-5.1', body: { prompt: 'usd test', maxTokens: 500 } })
    assert.ok(!ctx.error)
    // $0.05 USD => 0.5 Credits => 0.5 * 1.20 = 0.6 Credits (600_000 micro)
    finalizeApimartText(ctx, { prompt_tokens: 100, completion_tokens: 20, cost: 0.05 })

    const ledger = listLedger(uid, 1, 0)[0]
    assert.equal(ledger.meta.pricingSource, 'upstream_actual')
    assert.equal(ledger.meta.upstream_actual.unit, 'usd')
    assert.equal(ledger.meta.upstream_actual.credits, 0.5)
    assert.equal(ledger.upstream_cost_micro, 500_000)
    assert.equal(ledger.platform_markup_micro, 100_000)
    assert.equal(ledger.total_charge_micro, 600_000)
  }

  // 4. 文本第 2 层：真实 apib.ai 文本返回（无实扣字段）无缝回退本地 price-catalog.mjs，标记 pricingSource: "local_catalog"
  {
    const realApibUsage = {
      prompt_tokens: 9,
      completion_tokens: 1,
      total_tokens: 10,
      prompt_tokens_details: { cached_tokens: 0, text_tokens: 0 },
      completion_tokens_details: { reasoning_tokens: 0, text_tokens: 0 },
    }
    const expected = settleTextBreakdown('gpt-5.1', realApibUsage)
    const ctx = guardApimartText({ provider, req, model: 'gpt-5.1', body: { prompt: 'Reply OK', maxTokens: 5 } })
    assert.ok(!ctx.error)
    finalizeApimartText(ctx, realApibUsage, {
      headers: new Headers({ 'x-oneapi-request-id': '20261223-test' }),
    })

    const ledger = listLedger(uid, 1, 0)[0]
    assert.equal(ledger.meta.pricingSource, 'local_catalog')
    assert.equal(ledger.meta.upstream_actual, undefined)
    assert.equal(ledger.upstream_cost_micro, expected.upstream_cost_micro)
    assert.equal(ledger.platform_markup_micro, expected.platform_markup_micro)
    assert.equal(ledger.total_charge_micro, expected.total_charge_micro)
  }

  // 5. 视频第 1 层与第 2 层：Seedance 2.5 真实任务字段 credits_cost=16.902 / cost=1.6902 vs 无实扣回退
  {
    const vCtx1 = guardApimartVideo({ provider, req, model: 'seedance-2.5', seconds: 5, res: '720p' })
    assert.ok(!vCtx1.error)
    finalizeApimartVideo(vCtx1, {
      taskData: {
        status: 'completed',
        cost: 1.6902,
        credits_cost: 16.902,
        usage: { completion_tokens: 281700 },
      },
    })
    const l1 = listLedger(uid, 1, 0)[0]
    assert.equal(l1.meta.pricingSource, 'upstream_actual')
    assert.equal(l1.upstream_cost_micro, 16_902_000)
    assert.equal(l1.platform_markup_micro, 3_380_400)
    assert.equal(l1.total_charge_micro, 20_282_400)

    const vCtx2 = guardApimartVideo({ provider, req, model: 'seedance-2.5', seconds: 5, res: '720p' })
    assert.ok(!vCtx2.error)
    finalizeApimartVideo(vCtx2, { taskData: { status: 'completed' } })
    const l2 = listLedger(uid, 1, 0)[0]
    assert.equal(l2.meta.pricingSource, 'local_catalog')
    assert.equal(l2.total_charge_micro, 12_960_000)

    const vCtx3 = guardApimartVideo({ provider, req, model: 'seedance-2.5', seconds: 5, res: '720p', hasVideoRef: true })
    assert.ok(!vCtx3.error)
    finalizeApimartVideo(vCtx3, { taskData: { status: 'completed' } })
    const l3 = listLedger(uid, 1, 0)[0]
    assert.equal(l3.meta.pricingSource, 'local_catalog')
    assert.equal(l3.total_charge_micro, 20_280_000)
  }

  // 6. 生图第 1 层（多图 taskDatas 聚合 + 1.20x）与第 2 层回退
  {
    const iCtx1 = guardApimartImage({ provider, req, model: 'seedream-5-0-pro', n: 2 })
    assert.ok(!iCtx1.error)
    finalizeApimartImage(iCtx1, {
      produced: 2,
      taskDatas: [{ credits_cost: 0.4 }, { cost: 0.04 }], // 0.4 + 0.4 = 0.8 Credits => * 1.20 = 0.96
    })
    const li1 = listLedger(uid, 1, 0)[0]
    assert.equal(li1.meta.pricingSource, 'upstream_actual')
    assert.equal(li1.upstream_cost_micro, 800_000)
    assert.equal(li1.platform_markup_micro, 160_000)
    assert.equal(li1.total_charge_micro, 960_000)

    const iCtx2 = guardApimartImage({ provider, req, model: 'seedream-5-0-pro', n: 1 })
    assert.ok(!iCtx2.error)
    finalizeApimartImage(iCtx2, { produced: 1, taskDatas: [{ status: 'completed' }] })
    const li2 = listLedger(uid, 1, 0)[0]
    assert.equal(li2.meta.pricingSource, 'local_catalog')
    assert.equal(li2.total_charge_micro, 432_000)
  }

  // 7. 音频（响应头 x-credits）与音乐（taskData.cost USD）双层结算
  {
    const aCtx = guardApimartAudio({ provider, req, model: 'gpt-4o-mini-tts', chars: 200 })
    assert.ok(!aCtx.error)
    finalizeApimartAudio(aCtx, { chars: 200, headers: { 'x-credits': '0.1' } })
    const la = listLedger(uid, 1, 0)[0]
    assert.equal(la.meta.pricingSource, 'upstream_actual')
    assert.equal(la.upstream_cost_micro, 100_000)
    assert.equal(la.platform_markup_micro, 20_000)
    assert.equal(la.total_charge_micro, 120_000)

    const mCtx = guardApimartMusic({ provider, req, model: 'flowmusic', count: 1 })
    assert.ok(!mCtx.error)
    finalizeApimartMusic(mCtx, { count: 1, taskData: { cost: 0.025 } }) // $0.025 => 0.25 Credits => *1.20 = 0.30
    const lm = listLedger(uid, 1, 0)[0]
    assert.equal(lm.meta.pricingSource, 'upstream_actual')
    assert.equal(lm.upstream_cost_micro, 250_000)
    assert.equal(lm.platform_markup_micro, 50_000)
    assert.equal(lm.total_charge_micro, 300_000)
  }

  // 8. 管理员调倍率热生效 & 无启用规则时默认回退 0.20 倍率
  {
    bulkUpdateMarkupRate({ multiplier: 1.35, capability: 'text', operatorEmail: 'admin@example.com' })
    const ctx = guardApimartText({ provider, req, model: 'gpt-5.1', body: { prompt: 'rate 1.35', maxTokens: 100 } })
    finalizeApimartText(ctx, { prompt_tokens: 10, completion_tokens: 10, credits: 1.0 })
    const l = listLedger(uid, 1, 0)[0]
    assert.equal(l.meta.pricingSource, 'upstream_actual')
    assert.equal(l.upstream_cost_micro, 1_000_000)
    assert.equal(l.platform_markup_micro, 350_000)
    assert.equal(l.total_charge_micro, 1_350_000)

    // 禁用全部规则验证全局默认 0.20 倍率兜底
    getBillingDb().prepare('UPDATE price_rules SET enabled = 0').run()
    invalidatePriceRulesCache()
    const defBreak = settleUpstreamActualBreakdown(1.0, { capability: 'text', model: 'unlisted-model' })
    assert.equal(defBreak.markup_rate, 0.2)
    assert.equal(defBreak.total_charge_micro, 1_200_000)
    resetToRecommendedPricing({ operatorEmail: 'admin@example.com' })
  }

  // 9. SSE 解析器保留顶层 cost/credits 字段
  {
    const parser = new ChatStreamParser()
    parser.push('data: {"choices":[{"delta":{"content":"hi"}}]}\n')
    parser.push('data: {"choices":[],"usage":{"prompt_tokens":5,"completion_tokens":2},"credits_cost":0.05}\n')
    parser.push('data: [DONE]\n')
    const out = parser.end()
    assert.equal(out.costMeta?.credits_cost, 0.05)

    const parsed = parseChatBody(
      'data: {"choices":[{"delta":{"content":"ok"}}]}\ndata: {"choices":[],"usage":{"prompt_tokens":3,"completion_tokens":1},"cost":0.002}\ndata: [DONE]\n',
      'text/event-stream',
    )
    assert.equal(parsed.cost, 0.002)
  }

  console.log('✅ verify-billing-dual-settlement: ALL PASSED')
} finally {
  fs.rmSync(tmpDir, { recursive: true, force: true })
}
