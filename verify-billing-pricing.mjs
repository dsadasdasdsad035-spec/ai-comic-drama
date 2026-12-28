import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { openBillingDbFile, getBillingDb } from './server/billing/db.mjs'
import {
  seedPriceCatalogIfEmpty,
  calculateRuleCharge,
  estimateImageBreakdown,
  estimateTextBreakdown,
  settleTextBreakdown,
  estimateVideoBreakdown,
  estimateAudioBreakdown,
  estimateMusicBreakdown,
  lookupPriceRule,
  modelKeyFromId,
  createPriceRule,
  updatePriceRule,
  deletePriceRule,
  listPriceRules,
  listPriceAuditLogs,
  simulatePrice,
  bulkUpdateMarkupRate,
  resetToRecommendedPricing,
  RECOMMENDED_MARKUP_RATE,
  FALLBACK_MARKUP_RATE,
} from './server/billing/price-catalog.mjs'
import { registerUser, loginUser } from './server/billing/auth.mjs'
import {
  creditWallet,
  getWalletSummary,
  holdCredits,
  settleFromHold,
  releaseHold,
  listLedger,
  queryUserBillingDetails,
} from './server/billing/wallet.mjs'
import { buildReconciliationReport } from './server/billing/reconcile.mjs'
import { registerBillingAdminRoutes } from './server/billing/admin-routes.mjs'
import { patchBillingSettings, getBillingSettings, publicBillingSettings, isBillingEnabled } from './server/billing/settings.mjs'
import {
  billingDecision,
  guardApimartImage,
  finalizeApimartImage,
  guardApimartAudio,
  finalizeApimartAudio,
  guardApimartMusic,
  finalizeApimartMusic,
  releaseApimartHold,
} from './server/billing/guard.mjs'

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-billing-pricing-'))
const dbPath = path.join(tmpDir, 'billing.sqlite')

process.env.SB_IGNORE_DOTENV = '1'
process.env.BILLING_ADMIN_EMAIL = 'admin@example.com'

function mockReqRes(method, url, { token = '', body = null } = {}) {
  const headers = {}
  if (token) headers.authorization = `Bearer ${token}`
  const req = { method, url, headers }
  let statusCode = 200
  let rawBody = ''
  const res = {
    setHeader() {},
    end(chunk) {
      rawBody = String(chunk || '')
    },
    set statusCode(code) {
      statusCode = code
    },
    get statusCode() {
      return statusCode
    },
  }
  const readJson = async () => body || {}
  return {
    req,
    res,
    readJson,
    result: () => ({ status: statusCode, json: rawBody ? JSON.parse(rawBody) : null }),
  }
}

try {
  openBillingDbFile(dbPath)
  seedPriceCatalogIfEmpty()

  // 1. 整数微元计算精度（fixed_add / rate_add / hybrid）
  {
    // 经典浮点陷阱：0.1 + 0.2 = 0.30000000000000004
    const c1 = calculateRuleCharge(
      { upstream_unit_micro: 100_000, markup_mode: 'fixed_add', markup_rate: 0, markup_fixed_micro: 200_000 },
      1,
    )
    assert.equal(c1.upstream_cost_micro, 100_000)
    assert.equal(c1.platform_markup_micro, 200_000)
    assert.equal(c1.total_charge_micro, 300_000)
    assert.equal(c1.total_charged, 0.3)

    // 生图固定加一毛：0.36 + 0.10 = 0.46，3 张 = 1.38
    const img = calculateRuleCharge(
      { upstream_unit_micro: 360_000, markup_mode: 'fixed_add', markup_rate: 0, markup_fixed_micro: 100_000 },
      3,
    )
    assert.equal(img.upstream_cost_micro, 1_080_000)
    assert.equal(img.platform_markup_micro, 300_000)
    assert.equal(img.total_charge_micro, 1_380_000)
    assert.equal(img.total_charged, 1.38)

    // 文本按用量费率加成：4 micro/token * 1,000,000 tokens * (1 + 0.1) = 4.40
    const txt = calculateRuleCharge(
      { upstream_unit_micro: 4, markup_mode: 'rate_add', markup_rate: 0.1, markup_fixed_micro: 0 },
      1_000_000,
    )
    assert.equal(txt.upstream_cost_micro, 4_000_000)
    assert.equal(txt.platform_markup_micro, 400_000)
    assert.equal(txt.total_charge_micro, 4_400_000)
    assert.equal(txt.total_charged, 4.4)

    // 视频混合加价：0.15 * 1.10 + 0.02 = 0.185 / 秒，10 秒 = 1.85
    const vid = calculateRuleCharge(
      { upstream_unit_micro: 150_000, markup_mode: 'hybrid', markup_rate: 0.1, markup_fixed_micro: 20_000 },
      10,
    )
    assert.equal(vid.upstream_cost_micro, 1_500_000)
    assert.equal(vid.platform_markup_micro, 350_000)
    assert.equal(vid.total_charge_micro, 1_850_000)
    assert.equal(vid.total_charged, 1.85)
    assert.equal(vid.upstream_cost_micro + vid.platform_markup_micro, vid.total_charge_micro)
  }

  // 2. SEED_ROWS 自动初始化（推荐 1.20x + Seedance 2.5 修正 + +25% 通配符兜底）+ 热生效缓存更新
  {
    const seeded = listPriceRules()
    assert.ok(seeded.length >= 20, '应从 SEED_ROWS 初始化默认规则及通配符兜底规则')

    // 2a. 默认常规模型温和加价 +20% (1.20x)
    const beforeImg = estimateImageBreakdown('seedream-5-0-pro', 1, 'default')
    assert.equal(beforeImg.upstream_cost_micro, 360_000)
    assert.equal(beforeImg.platform_markup_micro, 72_000, '默认生图规则应为 +20% 温和加价')
    assert.equal(beforeImg.total_charge_micro, 432_000)

    const beforeTxt = settleTextBreakdown('gpt-5.1', { prompt_tokens: 100_000, completion_tokens: 50_000 })
    assert.equal(beforeTxt.upstream_cost_micro, 5_000_000)
    assert.equal(beforeTxt.platform_markup_micro, 1_000_000, '默认文本规则应为 +20% 温和加价')
    assert.equal(beforeTxt.total_charge_micro, 6_000_000)

    // 2b. Seedance 2.5 分档修正（无参视 vs 带参视）+ 消除 1080p 穿透到低价
    assert.equal(modelKeyFromId('seedance-2.5'), 'seedance-2.5')
    assert.equal(modelKeyFromId('seedance-2-5'), 'seedance-2.5')
    assert.equal(modelKeyFromId('seedance2.5'), 'seedance-2.5')
    assert.equal(modelKeyFromId('doubao-seedance-2-5-260628'), 'seedance-2.5')
    assert.equal(modelKeyFromId('apimart-video-seedance-2-5'), 'seedance-2.5')
    assert.equal(modelKeyFromId('doubao-seedance-1-0-pro-250528'), 'seedance')

    const s25_720 = estimateVideoBreakdown('seedance-2.5', 5, '720p')
    assert.equal(s25_720.upstream_cost_micro, 10_800_000, 'Seedance 2.5 无参视 720p 5s 上游成本为 10.80 Credits')
    assert.equal(s25_720.platform_markup_micro, 2_160_000, 'Seedance 2.5 无参视 720p 应按 +20% 加价')
    assert.equal(s25_720.total_charge_micro, 12_960_000)

    const s25_720_ref = estimateVideoBreakdown('seedance-2.5', 5, '720p', { hasVideoRef: true })
    assert.equal(s25_720_ref.upstream_cost_micro, 16_900_000, 'Seedance 2.5 带参视 720p-ref 5s 上游成本应约等于实测 16.90 Credits')
    assert.equal(s25_720_ref.platform_markup_micro, 3_380_000, 'Seedance 2.5 带参视 720p-ref 应按 +20% 加价')
    assert.equal(s25_720_ref.total_charge_micro, 20_280_000)

    const s25_1080 = estimateVideoBreakdown('seedance-2.5', 5, '1080p')
    assert.equal(s25_1080.upstream_cost_micro, 26_730_000, 'Seedance 2.5 无参视 1080p 5s 绝不可穿透到低价')
    assert.equal(s25_1080.platform_markup_micro, 5_346_000)
    assert.equal(s25_1080.total_charge_micro, 32_076_000)

    const s25_1080_ref = estimateVideoBreakdown('seedance-2.5', 5, '1080p', { hasVideoRef: true })
    assert.equal(s25_1080_ref.upstream_cost_micro, 38_025_000, 'Seedance 2.5 带参视 1080p-ref 5s 绝不可穿透到低价')
    assert.equal(s25_1080_ref.platform_markup_micro, 7_605_000)
    assert.equal(s25_1080_ref.total_charge_micro, 45_630_000)

    const s25_480 = estimateVideoBreakdown('seedance-2.5', 5, '480p')
    assert.equal(s25_480.upstream_cost_micro, 4_804_000)
    assert.equal(s25_480.platform_markup_micro, 960_800)
    assert.equal(s25_480.total_charge_micro, 5_764_800)

    const s25_480_ref = estimateVideoBreakdown('seedance-2.5', 5, '480p', { hasVideoRef: true })
    assert.equal(s25_480_ref.upstream_cost_micro, 7_500_000)
    assert.equal(s25_480_ref.platform_markup_micro, 1_500_000)
    assert.equal(s25_480_ref.total_charge_micro, 9_000_000)

    const sLegacy1080 = estimateVideoBreakdown('doubao-seedance-1-0-pro-250528', 5, '1080p')
    assert.equal(sLegacy1080.upstream_cost_micro, 1_700_000, 'legacy seedance 1080p 也不应穿透到 0.08 Credits/秒')
    assert.equal(sLegacy1080.platform_markup_micro, 340_000)
    assert.equal(sLegacy1080.total_charge_micro, 2_040_000)

    // 2c. 未显式配价模型的通配符 '*' 兜底加价规则（统一 +25% 防倒挂）
    for (const cap of ['text', 'image', 'video', 'audio', 'vision']) {
      const wildcards = seeded.filter((r) => r.capability === cap && r.model_key === '*')
      assert.ok(wildcards.length > 0, `能力 ${cap} 应具备 '*' 通配符兜底规则`)
      for (const w of wildcards) {
        assert.equal(w.markup_mode, 'rate_add')
        assert.equal(w.markup_rate, FALLBACK_MARKUP_RATE, `通配符 '*' 兜底加价率应为 0.25 (+25%)`)
      }
    }

    const unknownText = settleTextBreakdown('claude-opus-4-unpriced', { prompt_tokens: 100_000, completion_tokens: 50_000 })
    assert.equal(unknownText.upstream_cost_micro, 1_600_000)
    assert.equal(unknownText.platform_markup_micro, 400_000, '未配价文本模型应走 * +25% 兜底')
    assert.equal(unknownText.total_charge_micro, 2_000_000)

    const unknownImg = estimateImageBreakdown('flux-2-unpriced', 1, 'default')
    assert.equal(unknownImg.upstream_cost_micro, 360_000)
    assert.equal(unknownImg.platform_markup_micro, 90_000, '未配价生图模型应走 * +25% 兜底')
    assert.equal(unknownImg.total_charge_micro, 450_000)

    const unknownVid720 = estimateVideoBreakdown('custom-unpriced-video-v1', 5, '720p')
    assert.equal(unknownVid720.upstream_cost_micro, 5_000_000)
    assert.equal(unknownVid720.platform_markup_micro, 1_250_000, '未配价视频模型 720p 应走 * +25% 兜底')
    assert.equal(unknownVid720.total_charge_micro, 6_250_000)

    const unknownVid1080 = estimateVideoBreakdown('custom-unpriced-video-v1', 5, '1080p')
    assert.equal(unknownVid1080.upstream_cost_micro, 11_250_000)
    assert.equal(unknownVid1080.platform_markup_micro, 2_812_500, '未配价视频模型 1080p 应走 * +25% 兜底')
    assert.equal(unknownVid1080.total_charge_micro, 14_062_500)

    // kling-v3 已按 apib.ai 黄金价补齐显式价目（720p=0.672/s * 5s * 1.20 = 4.032；1080p=0.896/s * 5s * 1.20 = 5.376）
    const klingVid720 = estimateVideoBreakdown('kling-v3', 5, '720p')
    assert.equal(klingVid720.total_charge_micro, 4_032_000)
    const klingVid1080 = estimateVideoBreakdown('kling-v3', 5, '1080p')
    assert.equal(klingVid1080.total_charge_micro, 5_376_000)

    const unknownAudio = estimateAudioBreakdown('minimax-tts-unpriced', 1000)
    assert.equal(unknownAudio.upstream_cost_micro, 580_000)
    assert.equal(unknownAudio.platform_markup_micro, 145_000, '未配价配音模型应走 * +25% 兜底')
    assert.equal(unknownAudio.total_charge_micro, 725_000)

    const unknownMusic = estimateMusicBreakdown('suno-v4-unpriced', 1)
    assert.equal(unknownMusic.upstream_cost_micro, 680_000)
    assert.equal(unknownMusic.platform_markup_micro, 170_000, '未配价音乐模型应走 * +25% 兜底')
    assert.equal(unknownMusic.total_charge_micro, 850_000)

    const unknownVisionRule = lookupPriceRule('vision', 'qwen-vl-unpriced', 'text_in', 'default')
    assert.ok(unknownVisionRule && unknownVisionRule.model_key === '*' && unknownVisionRule.markup_rate === 0.25)

    // 2d. 管理员单条调价热生效
    const imgRule = seeded.find((r) => r.model_key === 'seedream-5-0-pro' && r.spec_key === 'default')
    assert.ok(imgRule)
    updatePriceRule(
      imgRule.id,
      { markup_mode: 'fixed_add', markup_fixed_micro: 100_000 },
      'admin-1',
      '生图固定加一毛',
    )

    // 无需重启，缓存立即失效并按新价计算
    const afterImg = estimateImageBreakdown('seedream-5-0-pro', 1, 'default')
    assert.equal(afterImg.upstream_cost_micro, 360_000)
    assert.equal(afterImg.platform_markup_micro, 100_000)
    assert.equal(afterImg.total_charge_micro, 460_000)

    // 文本费率加成热生效
    const txtInRule = seeded.find((r) => r.model_key === 'gpt-5.1' && r.metric === 'text_in')
    const txtOutRule = seeded.find((r) => r.model_key === 'gpt-5.1' && r.metric === 'text_out')
    updatePriceRule(txtInRule.id, { markup_mode: 'rate_add', markup_rate: 0.1 }, 'admin-1', '文本+10%费率')
    updatePriceRule(txtOutRule.id, { markup_mode: 'rate_add', markup_rate: 0.1 }, 'admin-1', '文本+10%费率')
    const txtSettle = settleTextBreakdown('gpt-5.1', { prompt_tokens: 100_000, completion_tokens: 50_000 })
    // upstream: 100k*10 + 50k*80 = 1_000_000 + 4_000_000 = 5_000_000
    // markup: 10% = 500_000
    assert.equal(txtSettle.upstream_cost_micro, 5_000_000)
    assert.equal(txtSettle.platform_markup_micro, 500_000)
    assert.equal(txtSettle.total_charge_micro, 5_500_000)
  }

  // 3. 原子预扣防超卖 + 实扣成本毛利拆分 + 幂等 + 失败冲正
  const adminReg = registerUser('admin@example.com', 'password1234')
  const userReg = registerUser('creator@example.com', 'password1234')
  const adminLogin = loginUser('admin@example.com', 'password1234')
  const userLogin = loginUser('creator@example.com', 'password1234')

  {
    creditWallet(userReg.userId, 1.0, 'recharge', 'test', 'init-1', { client_type: 'web' })
    assert.equal(getWalletSummary(userReg.userId).balance_micro, 1_000_000)

    // 原子预扣 0.60 成功
    holdCredits(userReg.userId, 0.6)
    assert.equal(getWalletSummary(userReg.userId).available_micro, 400_000)

    // 再次预扣 0.50 应防超卖拦截
    assert.throws(() => holdCredits(userReg.userId, 0.5), /user_insufficient_credits/)

    // 实扣结算：0.46（上游 0.36 + 毛利 0.10），并释放全部 0.60 预扣
    const settled = settleFromHold(userReg.userId, 0.6, 0.46, {
      cap: 'image',
      model: 'seedream-5-0-pro',
      spec_key: 'default',
      qty: 1,
      upstream_cost_micro: 360_000,
      platform_markup_micro: 100_000,
      total_charge_micro: 460_000,
      client_type: 'desktop',
      project_id: 'proj-alpha',
      trace_id: 'trace-img-001',
    })
    assert.equal(settled.balance_after_micro, 540_000)
    assert.equal(getWalletSummary(userReg.userId).hold_micro, 0)
    assert.equal(getWalletSummary(userReg.userId).available_micro, 540_000)

    // 同 trace_id 幂等不重复扣款
    const dup = settleFromHold(userReg.userId, 0, 0.46, {
      cap: 'image',
      model: 'seedream-5-0-pro',
      upstream_cost_micro: 360_000,
      platform_markup_micro: 100_000,
      total_charge_micro: 460_000,
      trace_id: 'trace-img-001',
    })
    assert.equal(dup.idempotent, true)
    assert.equal(getWalletSummary(userReg.userId).balance_micro, 540_000)

    // 失败自动冲正
    holdCredits(userReg.userId, 0.3)
    assert.equal(getWalletSummary(userReg.userId).available_micro, 240_000)
    releaseHold(userReg.userId, 0.3, {
      record_refund: true,
      cap: 'video',
      model: 'seedance',
      client_type: 'web',
      project_id: 'proj-beta',
      trace_id: 'trace-vid-fail',
    })
    assert.equal(getWalletSummary(userReg.userId).hold_micro, 0)
    assert.equal(getWalletSummary(userReg.userId).available_micro, 540_000)

    // 校验流水与对账成本毛利拆分
    const ledger = listLedger(userReg.userId, 10, 0)
    const usageRow = ledger.find((e) => e.type === 'usage')
    assert.equal(usageRow.upstream_cost_micro, 360_000)
    assert.equal(usageRow.platform_markup_micro, 100_000)
    assert.equal(usageRow.total_charge_micro, 460_000)
    assert.equal(usageRow.client_type, 'desktop')

    const recon = buildReconciliationReport()
    assert.equal(recon.ok, true)
    assert.equal(recon.totals.upstream_cost_credits, 0.36)
    assert.equal(recon.totals.platform_margin_credits, 0.1)
    assert.equal(recon.usage_by_client.find((c) => c.client_type === 'desktop')?.total_charged, 0.46)
  }

  // 4. 管理员 CRUD + 非管理员 403 拦截 + 实时试算 + 审计日志 + 用户账单明细 API
  {
    const handleAdmin = registerBillingAdminRoutes()

    // 未登录 -> 401
    {
      const ctx = mockReqRes('GET', '/api/billing/admin/prices')
      await handleAdmin(ctx.req, ctx.res, ctx.req.url, ctx.readJson)
      assert.equal(ctx.result().status, 401)
    }

    // 非管理员 -> 403
    {
      const ctx = mockReqRes('GET', '/api/billing/admin/prices', { token: userLogin.token })
      await handleAdmin(ctx.req, ctx.res, ctx.req.url, ctx.readJson)
      assert.equal(ctx.result().status, 403)
    }

    // 管理员新增规则 -> 201
    let newRuleId = 0
    {
      const ctx = mockReqRes('POST', '/api/billing/admin/prices', {
        token: adminLogin.token,
        body: {
          capability: 'audio',
          model_key: 'tts-1',
          metric: 'audio_kchar',
          spec_key: 'default',
          upstream_unit_micro: 50_000,
          markup_mode: 'rate_add',
          markup_rate: 0.1,
          note: '配音默认费率',
          reason: '上线配音计费',
        },
      })
      await handleAdmin(ctx.req, ctx.res, ctx.req.url, ctx.readJson)
      const r = ctx.result()
      assert.equal(r.status, 201)
      assert.equal(r.json.ok, true)
      assert.equal(r.json.rule.platform_unit_micro, 55_000)
      newRuleId = r.json.rule.id
    }

    // 管理员按能力类型筛选
    {
      const ctx = mockReqRes('GET', '/api/billing/admin/prices?capability=audio', { token: adminLogin.token })
      await handleAdmin(ctx.req, ctx.res, ctx.req.url, ctx.readJson)
      const r = ctx.result()
      assert.equal(r.status, 200)
      assert.ok(r.json.rules.length >= 10)
      assert.ok(r.json.rules.some((x) => x.model_key === 'gpt-4o-mini-tts' && x.metric === 'audio_char'))
      assert.ok(r.json.rules.some((x) => x.model_key === 'speech-02-hd' && x.metric === 'audio_char'))
      assert.ok(r.json.rules.some((x) => x.model_key === 'eleven_multilingual_v2' && x.metric === 'audio_char'))
      assert.ok(r.json.rules.some((x) => x.model_key === 'seed-tts-2.0' && x.metric === 'audio_char'))
      assert.ok(r.json.rules.some((x) => x.model_key === 'flowmusic' && x.metric === 'request'))
      assert.ok(r.json.rules.some((x) => x.model_key === 'tts-1' && x.metric === 'audio_kchar'))
      assert.ok(r.json.rules.some((x) => x.model_key === '*' && x.metric === 'audio_char' && x.markup_rate === 0.25))
      assert.ok(r.json.rules.some((x) => x.model_key === '*' && x.metric === 'request' && x.markup_rate === 0.25))
    }

    // 管理员 PATCH 启停与修改
    {
      const ctx = mockReqRes('PATCH', `/api/billing/admin/prices/${newRuleId}`, {
        token: adminLogin.token,
        body: { markup_mode: 'hybrid', markup_rate: 0.1, markup_fixed_micro: 5_000, reason: '改为混合加价' },
      })
      await handleAdmin(ctx.req, ctx.res, ctx.req.url, ctx.readJson)
      const r = ctx.result()
      assert.equal(r.status, 200)
      assert.equal(r.json.rule.platform_unit_micro, 60_000)
    }

    // 实时试算 /simulate
    {
      const ctx = mockReqRes('POST', '/api/billing/admin/prices/simulate', {
        token: adminLogin.token,
        body: { capability: 'audio', model_key: 'tts-1', metric: 'audio_kchar', qty: 2 },
      })
      await handleAdmin(ctx.req, ctx.res, ctx.req.url, ctx.readJson)
      const r = ctx.result()
      assert.equal(r.status, 200)
      assert.equal(r.json.result.upstream_cost_micro, 100_000)
      assert.equal(r.json.result.platform_margin_micro, 20_000)
      assert.equal(r.json.result.total_charge_micro, 120_000)
    }

    // 审计日志查询 /audit
    {
      const ctx = mockReqRes('GET', `/api/billing/admin/prices/audit?rule_id=${newRuleId}`, {
        token: adminLogin.token,
      })
      await handleAdmin(ctx.req, ctx.res, ctx.req.url, ctx.readJson)
      const r = ctx.result()
      assert.equal(r.status, 200)
      assert.equal(r.json.logs.length, 2)
      assert.equal(r.json.logs[0].action, 'update')
      assert.equal(r.json.logs[1].action, 'create')
    }

    // 管理员 DELETE（停用）
    {
      const ctx = mockReqRes('DELETE', `/api/billing/admin/prices/${newRuleId}?reason=下线测试`, {
        token: adminLogin.token,
      })
      await handleAdmin(ctx.req, ctx.res, ctx.req.url, ctx.readJson)
      const r = ctx.result()
      assert.equal(r.status, 200)
      assert.equal(r.json.deleted, true)
      assert.equal(r.json.rule.enabled, false)
    }

    // 用户账单明细查询（含成本/毛利/实付、按项目/类型/端筛选）
    {
      const ctx = mockReqRes(
        'GET',
        '/api/billing/details?project_id=proj-alpha&capability=image&client_type=desktop',
        { token: userLogin.token },
      )
      await handleAdmin(ctx.req, ctx.res, ctx.req.url, ctx.readJson)
      const r = ctx.result()
      assert.equal(r.status, 200)
      assert.equal(r.json.items.length, 1)
      assert.equal(r.json.items[0].upstream_cost, 0.36)
      assert.equal(r.json.items[0].platform_margin, 0.1)
      assert.equal(r.json.items[0].total_charged, 0.46)
      assert.equal(r.json.summary.total_charged, 0.46)
    }

    // 7. 回归验证：生图 finalizeApimartImage 传入 actualCredits / { produced } 精确拆分成本与毛利
    //    以及音频 audio/audio_char 独立计费与 guardApimartAudio / finalizeApimartAudio
    {
      const prevApibKey = process.env.APIB_API_KEY
      process.env.APIB_API_KEY = 'sk-test-platform-key'
      patchBillingSettings({ billing_enabled: true })
      try {
        const provider = { kind: 'apimart', apiKey: '' }
        const req = {
          headers: {
            authorization: `Bearer ${userLogin.token}`,
            'x-client-type': 'desktop',
            'x-project-id': 'proj-reconcile',
          },
        }
        // 标记邮箱已验证并充值足够余额
        getBillingDb().prepare(`UPDATE users SET email_verified_at = datetime('now') WHERE id = ?`).run(userReg.userId)
        creditWallet(userReg.userId, 10.0, 'recharge', 'test', 'reconcile-topup', { client_type: 'desktop' })

        // 7a. 生图：预扣 1 张（0.36 上游 + 0.10 加价 = 0.46），传入 actualCredits=0.46 仍精确拆分
        const imgCtx1 = guardApimartImage({
          provider,
          req,
          model: 'seedream-5-0-pro',
          n: 1,
          specKey: 'default',
          projectId: 'proj-reconcile',
        })
        assert.equal(imgCtx1.skipBilling, false)
        assert.equal(imgCtx1.estimateBreakdown.upstream_cost_micro, 360_000)
        assert.equal(imgCtx1.estimateBreakdown.platform_markup_micro, 100_000)
        finalizeApimartImage(imgCtx1, 0.46)

        // 7b. 生图：预扣 2 张，实际产出 { produced: 1 }，精确按 1 张拆算成本与毛利
        const imgCtx2 = guardApimartImage({
          provider,
          req,
          model: 'seedream-5-0-pro',
          n: 2,
          specKey: 'default',
          projectId: 'proj-reconcile',
        })
        finalizeApimartImage(imgCtx2, { produced: 1 })

        const imgLedger = listLedger(userReg.userId, 20, 0).filter(
          (l) => l.type === 'usage' && l.meta?.project_id === 'proj-reconcile' && l.meta?.cap === 'image',
        )
        assert.equal(imgLedger.length, 2)
        for (const row of imgLedger) {
          assert.equal(row.upstream_cost_micro, 360_000, '生图上游成本应为 360,000 micro')
          assert.equal(row.platform_markup_micro, 100_000, '生图平台毛利应为 100,000 micro，不得归零')
          assert.equal(row.total_charge_micro, 460_000, '生图实付应为 460,000 micro')
        }

        // 7c. 音频：管理员创建 audio / audio_char 规则并验证 guardApimartAudio / finalizeApimartAudio
        const audioRule = createPriceRule(
          {
            capability: 'audio',
            model_key: 'tts-audio-test',
            metric: 'audio_char',
            spec_key: 'default',
            upstream_unit_micro: 100,
            markup_mode: 'rate_add',
            markup_rate: 0.25,
          },
          adminReg.userId,
          '新增音频按字符计费规则',
        )
        assert.equal(audioRule.capability, 'audio')
        assert.equal(audioRule.metric, 'audio_char')

        const audioCtx = guardApimartAudio({
          provider,
          req,
          model: 'tts-audio-test',
          chars: 200,
          projectId: 'proj-reconcile',
        })
        assert.equal(audioCtx.skipBilling, false)
        assert.equal(audioCtx.cap, 'audio')
        finalizeApimartAudio(audioCtx, { chars: 200 })

        const audioLedger = listLedger(userReg.userId, 20, 0).filter(
          (l) => l.type === 'usage' && l.meta?.project_id === 'proj-reconcile' && l.meta?.cap === 'audio',
        )
        assert.equal(audioLedger.length, 1)
        assert.equal(audioLedger[0].upstream_cost_micro, 20_000)
        assert.equal(audioLedger[0].platform_markup_micro, 5_000)
        assert.equal(audioLedger[0].total_charge_micro, 25_000)

        // 7d. 音频失败自动冲正
        const beforeHold = getWalletSummary(userReg.userId)
        const failAudioCtx = guardApimartAudio({
          provider,
          req,
          model: 'tts-audio-test',
          chars: 100,
          projectId: 'proj-reconcile',
        })
        releaseApimartHold(failAudioCtx, 'tts_failed')
        const afterRelease = getWalletSummary(userReg.userId)
        assert.equal(afterRelease.balance_micro, beforeHold.balance_micro)
        assert.equal(afterRelease.hold_micro, beforeHold.hold_micro)

        // 7e. 商业化计费强制常开：即使库里旧值或 patch 为 false，也绝不跳过计费
        getBillingDb().prepare(`UPDATE billing_settings SET json = '{"billing_enabled":false}' WHERE id = 1`).run()
        assert.equal(isBillingEnabled(), true)
        assert.equal(getBillingSettings().billing_enabled, true)
        assert.equal(publicBillingSettings().billing_enabled, true)
        patchBillingSettings({ billing_enabled: false })
        assert.equal(getBillingSettings().billing_enabled, true)

        const unauthDec = billingDecision(provider, { headers: {} })
        assert.equal(unauthDec.skipBilling, false)
        assert.equal(unauthDec.error?.code, 'login_required')
        assert.equal(billingDecision({ kind: 'apimart', apiKey: 'sk-byok' }, { headers: {} }).skipBilling, true)
        assert.equal(billingDecision({ kind: 'ark', apiKey: '' }, { headers: {} }).skipBilling, true)

        // 7f. 音乐按次计费（guardApimartMusic / finalizeApimartMusic / 失败冲正）
        const musicRule = listPriceRules({ capability: 'audio', model_key: 'flowmusic', metric: 'request' })[0]
        assert.ok(musicRule, '应内置 flowmusic 默认按次计费规则')
        updatePriceRule(
          musicRule.id,
          { upstream_unit_micro: 200_000, markup_mode: 'fixed_add', markup_fixed_micro: 50_000 },
          adminReg.userId,
          '音乐按次加价 0.05',
        )
        const musicBefore = getWalletSummary(userReg.userId)
        const musicCtx = guardApimartMusic({
          provider,
          req,
          model: 'flowmusic',
          count: 1,
          projectId: 'proj-music',
        })
        assert.equal(musicCtx.skipBilling, false)
        assert.equal(musicCtx.estimateBreakdown.upstream_cost_micro, 200_000)
        assert.equal(musicCtx.estimateBreakdown.platform_markup_micro, 50_000)
        assert.equal(musicCtx.estimateBreakdown.total_charge_micro, 250_000)
        finalizeApimartMusic(musicCtx, { count: 1 })
        const musicAfter = getWalletSummary(userReg.userId)
        assert.equal(musicBefore.balance_micro - musicAfter.balance_micro, 250_000)
        assert.equal(musicAfter.hold_micro, 0)

        const musicFailCtx = guardApimartMusic({
          provider,
          req,
          model: 'flowmusic',
          count: 1,
          projectId: 'proj-music',
        })
        assert.equal(getWalletSummary(userReg.userId).hold_micro, 250_000)
        releaseApimartHold(musicFailCtx, 'music_upstream_error')
        assert.equal(getWalletSummary(userReg.userId).hold_micro, 0)
        assert.equal(getWalletSummary(userReg.userId).balance_micro, musicAfter.balance_micro)
      } finally {
        if (prevApibKey === undefined) delete process.env.APIB_API_KEY
        else process.env.APIB_API_KEY = prevApibKey
      }
    }

    // 8. 全局一键批量调价（POST /api/billing/admin/pricing/bulk-markup）与恢复推荐模板（reset-recommended）
    {
      // 8a. 权限拦截：未登录 401、普通会员 403
      for (const ep of ['/api/billing/admin/pricing/bulk-markup', '/api/billing/admin/pricing/reset-recommended']) {
        const unauth = mockReqRes('POST', ep, { body: { multiplier: 1.2 } })
        await handleAdmin(unauth.req, unauth.res, unauth.req.url, unauth.readJson)
        assert.equal(unauth.result().status, 401, `${ep} 未登录应返 401`)

        const forbidden = mockReqRes('POST', ep, { token: userLogin.token, body: { multiplier: 1.2 } })
        await handleAdmin(forbidden.req, forbidden.res, forbidden.req.url, forbidden.readJson)
        assert.equal(forbidden.result().status, 403, `${ep} 普通会员应返 403`)
      }

      // 8b. 参数范围校验：multiplier < 1.0 或 > 5.0 或缺失参数应返 400
      for (const badBody of [{ multiplier: 0.99 }, { multiplier: 5.01 }, { markupRate: -0.1 }, { markupRate: 4.5 }, {}]) {
        const ctx = mockReqRes('POST', '/api/billing/admin/pricing/bulk-markup', {
          token: adminLogin.token,
          body: badBody,
        })
        await handleAdmin(ctx.req, ctx.res, ctx.req.url, ctx.readJson)
        assert.equal(ctx.result().status, 400, `非法参数 ${JSON.stringify(badBody)} 应返 400`)
      }

      // 8c. 指定 capability=video 批量调价至 1.30x：仅视频启用规则生效 + 审计日志 + 热生效 + 无 warning
      const logsBeforeBulk = listPriceAuditLogs({ limit: 200 }).length
      {
        const ctx = mockReqRes('POST', '/api/billing/admin/pricing/bulk-markup', {
          token: adminLogin.token,
          body: { multiplier: 1.3, capability: 'video', reason: '视频旺季调至 1.30x' },
        })
        await handleAdmin(ctx.req, ctx.res, ctx.req.url, ctx.readJson)
        const r = ctx.result()
        assert.equal(r.status, 200)
        assert.equal(r.json.ok, true)
        assert.equal(r.json.multiplier, 1.3)
        assert.equal(r.json.markupRate, 0.3)
        assert.equal(r.json.warning, undefined)
        const videoEnabledCount = listPriceRules({ capability: 'video', enabled: true }).length
        assert.equal(r.json.affected, videoEnabledCount)
        assert.ok(Array.isArray(r.json.rules) && r.json.rules.length >= videoEnabledCount)

        // 缓存立即热生效：Seedance 2.5 无参视 720p 1s = 2.16 * 1.30 = 2.808；带参视 720p-ref 1s = 3.38 * 1.30 = 4.394
        const hotVidNoRef = estimateVideoBreakdown('seedance-2.5', 1, '720p')
        assert.equal(hotVidNoRef.upstream_cost_micro, 2_160_000)
        assert.equal(hotVidNoRef.platform_markup_micro, 648_000)
        assert.equal(hotVidNoRef.total_charge_micro, 2_808_000)
        const hotVid = estimateVideoBreakdown('seedance-2.5', 1, '720p', { hasVideoRef: true })
        assert.equal(hotVid.upstream_cost_micro, 3_380_000)
        assert.equal(hotVid.platform_markup_micro, 1_014_000)
        assert.equal(hotVid.total_charge_micro, 4_394_000)

        const logsAfterBulk = listPriceAuditLogs({ limit: 200 })
        assert.ok(logsAfterBulk.length >= logsBeforeBulk + videoEnabledCount)
        assert.equal(logsAfterBulk[0].operator_user_id, 'admin@example.com')
        assert.equal(logsAfterBulk[0].reason, '视频旺季调至 1.30x')
      }

      // 8d. 兼容 { markupRate: 0.15 } 全站批量调价至 1.15x
      {
        const ctx = mockReqRes('POST', '/api/billing/admin/pricing/bulk-markup', {
          token: adminLogin.token,
          body: { markupRate: 0.15, reason: '促销全站 1.15x' },
        })
        await handleAdmin(ctx.req, ctx.res, ctx.req.url, ctx.readJson)
        const r = ctx.result()
        assert.equal(r.status, 200)
        assert.equal(r.json.multiplier, 1.15)
        assert.equal(r.json.markupRate, 0.15)
        assert.equal(r.json.warning, undefined)
        const allEnabled = listPriceRules({ enabled: true })
        assert.equal(r.json.affected, allEnabled.length)
        assert.ok(allEnabled.every((rule) => rule.markup_mode === 'rate_add' && rule.markup_rate === 0.15))

        // 生图也已热生效为 0.36 * 1.15 = 0.414
        const hotImg = estimateImageBreakdown('seedream-5-0-pro', 1, 'default')
        assert.equal(hotImg.total_charge_micro, 414_000)
      }

      // 8e. 低于 1.05x 亏损红线（multiplier = 1.02）返回 warning 提示
      {
        const ctx = mockReqRes('POST', '/api/billing/admin/pricing/bulk-markup', {
          token: adminLogin.token,
          body: { multiplier: 1.02, reason: '极低加价测试' },
        })
        await handleAdmin(ctx.req, ctx.res, ctx.req.url, ctx.readJson)
        const r = ctx.result()
        assert.equal(r.status, 200)
        assert.equal(r.json.ok, true)
        assert.equal(r.json.multiplier, 1.02)
        assert.ok(
          typeof r.json.warning === 'string' && r.json.warning.includes('低于 1.05x 亏损红线'),
          `multiplier < 1.05 应返回亏损红线 warning，实际: ${r.json.warning}`,
        )
      }

      // 8f. 硬删一条核心规则后，一键恢复推荐 1.20x 模板（reset-recommended）自动补齐并恢复全部推荐单价与 +25% 兜底
      {
        const s25_1080Rule = listPriceRules({ capability: 'video', model_key: 'seedance-2.5' }).find(
          (r) => r.spec_key === '1080p',
        )
        assert.ok(s25_1080Rule)
        deletePriceRule(s25_1080Rule.id, 'admin@example.com', '模拟误删', { hard: true })
        assert.equal(
          listPriceRules({ capability: 'video', model_key: 'seedance-2.5' }).some((r) => r.spec_key === '1080p'),
          false,
        )

        const ctx = mockReqRes('POST', '/api/billing/admin/pricing/reset-recommended', {
          token: adminLogin.token,
          body: { reason: '恢复推荐温和加价模板' },
        })
        await handleAdmin(ctx.req, ctx.res, ctx.req.url, ctx.readJson)
        const r = ctx.result()
        assert.equal(r.status, 200)
        assert.equal(r.json.ok, true)
        assert.equal(r.json.createdCount, 1, '被硬删的 seedance-2.5 1080p 应自动重建')
        assert.ok(r.json.updatedCount >= 20)
        assert.equal(r.json.recommendedMultiplier, 1.2)
        assert.equal(r.json.fallbackMultiplier, 1.25)

        // 校验恢复后的热生效价格：常规模型 1.20x、Seedance 2.5 两档正确、kling-v3 显式价目、通配符 '*' 1.25x
        assert.equal(estimateImageBreakdown('seedream-5-0-pro', 1, 'default').total_charge_micro, 432_000)
        assert.equal(estimateVideoBreakdown('seedance-2.5', 5, '720p').total_charge_micro, 12_960_000)
        assert.equal(estimateVideoBreakdown('seedance-2.5', 5, '1080p').total_charge_micro, 32_076_000)
        assert.equal(estimateVideoBreakdown('seedance-2.5', 5, '720p', { hasVideoRef: true }).total_charge_micro, 20_280_000)
        assert.equal(estimateVideoBreakdown('seedance-2.5', 5, '1080p', { hasVideoRef: true }).total_charge_micro, 45_630_000)
        assert.equal(estimateVideoBreakdown('kling-v3', 5, '720p').total_charge_micro, 4_032_000)
        assert.equal(estimateVideoBreakdown('custom-unpriced-video-v1', 5, '720p').total_charge_micro, 6_250_000)
        assert.equal(estimateImageBreakdown('flux-unknown', 1, 'default').total_charge_micro, 450_000)

        const wildcardRules = r.json.rules.filter((rule) => rule.model_key === '*')
        assert.ok(wildcardRules.length >= 10)
        assert.ok(wildcardRules.every((rule) => rule.markup_rate === FALLBACK_MARKUP_RATE))
        const nonWildcardEnabled = r.json.rules.filter((rule) => rule.model_key !== '*' && rule.enabled)
        assert.ok(nonWildcardEnabled.every((rule) => rule.markup_rate === RECOMMENDED_MARKUP_RATE))
      }

      // 8g. 直接导出函数 bulkUpdateMarkupRate / resetToRecommendedPricing 契约校验
      {
        const bulkDirect = bulkUpdateMarkupRate({
          multiplier: 1.25,
          capability: 'image',
          operatorEmail: 'ops@example.com',
          reason: '直接函数调价',
        })
        assert.equal(bulkDirect.multiplier, 1.25)
        assert.ok(bulkDirect.affected >= 3)
        assert.equal(estimateImageBreakdown('seedream-5-0-pro', 1, 'default').total_charge_micro, 450_000)

        const resetDirect = resetToRecommendedPricing({ operatorEmail: 'ops@example.com', reason: '直接函数恢复' })
        assert.ok(resetDirect.affected >= 20)
        assert.equal(estimateImageBreakdown('seedream-5-0-pro', 1, 'default').total_charge_micro, 432_000)
      }
    }
  }

  // 9. 存量旧库（全 0% 未人工修改 vs 含人工修改）平滑升级兼容性回归
  {
    const legacyDbPath = path.join(tmpDir, 'legacy-zero-markup.sqlite')
    const dLegacy = openBillingDbFile(legacyDbPath)
    dLegacy
      .prepare(
        `INSERT INTO price_rules
         (capability, model_key, metric, spec_key, upstream_unit_micro, markup_mode, markup_rate, markup_fixed_micro, enabled, note, updated_by, updated_at)
         VALUES
         ('image', 'seedream-5-0-pro', 'image', 'default', 360000, 'rate_add', 0.0, 0, 1, 'seed', 'system', datetime('now')),
         ('video', 'seedance', 'video_second', '480p', 80000, 'rate_add', 0.0, 0, 1, 'seed', 'system', datetime('now')),
         ('video', 'seedance', 'video_second', '720p', 150000, 'rate_add', 0.0, 0, 1, 'seed', 'system', datetime('now'))`,
      )
      .run()

    seedPriceCatalogIfEmpty()
    // 未人工调过的旧 0% 规则应平滑升级到 1.20x，并补齐 Seedance 2.5 两档与 '*' 兜底
    assert.equal(estimateImageBreakdown('seedream-5-0-pro', 1, 'default').total_charge_micro, 432_000)
    assert.equal(estimateVideoBreakdown('seedance-2.5', 5, '720p').total_charge_micro, 12_960_000)
    assert.equal(estimateVideoBreakdown('seedance-2.5', 5, '1080p').total_charge_micro, 32_076_000)
    assert.equal(estimateVideoBreakdown('seedance-2.5', 5, '720p', { hasVideoRef: true }).total_charge_micro, 20_280_000)
    assert.equal(estimateVideoBreakdown('seedance-2.5', 5, '1080p', { hasVideoRef: true }).total_charge_micro, 45_630_000)
    assert.equal(estimateVideoBreakdown('kling-v3', 5, '720p').total_charge_micro, 4_032_000)
    assert.equal(estimateVideoBreakdown('custom-unpriced-video-v1', 5, '720p').total_charge_micro, 6_250_000)

    // 含人工改价（updated_by != 'system'）的旧库：不覆盖人工规则，但补齐缺失的新规则与 '*' 兜底
    const manualDbPath = path.join(tmpDir, 'legacy-manual-markup.sqlite')
    const dManual = openBillingDbFile(manualDbPath)
    dManual
      .prepare(
        `INSERT INTO price_rules
         (capability, model_key, metric, spec_key, upstream_unit_micro, markup_mode, markup_rate, markup_fixed_micro, enabled, note, updated_by, updated_at)
         VALUES
         ('image', 'seedream-5-0-pro', 'image', 'default', 360000, 'rate_add', 0.0, 0, 1, '人工特惠零加价', 'admin-manual', datetime('now'))`,
      )
      .run()

    seedPriceCatalogIfEmpty()
    assert.equal(
      estimateImageBreakdown('seedream-5-0-pro', 1, 'default').total_charge_micro,
      360_000,
      '人工设置过的规则在自动升级时不得被静默覆盖',
    )
    assert.equal(
      estimateVideoBreakdown('seedance-2.5', 5, '720p').total_charge_micro,
      12_960_000,
      '缺失的 Seedance 2.5 无参视规则应自动补齐',
    )
    assert.equal(
      estimateVideoBreakdown('seedance-2.5', 5, '720p', { hasVideoRef: true }).total_charge_micro,
      20_280_000,
      '缺失的 Seedance 2.5 带参视规则应自动补齐',
    )
    assert.equal(
      estimateVideoBreakdown('custom-unpriced-video-v1', 5, '720p').total_charge_micro,
      6_250_000,
      '缺失的 * 兜底规则应自动补齐',
    )
  }

  console.log('✅ verify-billing-pricing.mjs 全部断言通过！')
} finally {
  fs.rmSync(tmpDir, { recursive: true, force: true })
}
