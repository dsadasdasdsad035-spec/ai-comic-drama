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
  createPriceRule,
  updatePriceRule,
  listPriceRules,
  listPriceAuditLogs,
  simulatePrice,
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

  // 2. SEED_ROWS 自动初始化 + 热生效缓存更新
  {
    const seeded = listPriceRules()
    assert.ok(seeded.length >= 8, '应从 SEED_ROWS 初始化默认规则')

    const beforeImg = estimateImageBreakdown('seedream-5-0-pro', 1, 'default')
    assert.equal(beforeImg.total_charge_micro, 360_000)
    assert.equal(beforeImg.platform_markup_micro, 0)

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
    // upstream: 100k*4 + 50k*24 = 400_000 + 1_200_000 = 1_600_000
    // markup: 10% = 160_000
    assert.equal(txtSettle.upstream_cost_micro, 1_600_000)
    assert.equal(txtSettle.platform_markup_micro, 160_000)
    assert.equal(txtSettle.total_charge_micro, 1_760_000)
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
      assert.equal(r.json.rules.length, 3)
      assert.ok(r.json.rules.some((x) => x.model_key === 'gpt-4o-mini-tts' && x.metric === 'audio_char'))
      assert.ok(r.json.rules.some((x) => x.model_key === 'flowmusic' && x.metric === 'request'))
      assert.ok(r.json.rules.some((x) => x.model_key === 'tts-1' && x.metric === 'audio_kchar'))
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
  }

  console.log('✅ verify-billing-pricing.mjs 全部断言通过！')
} finally {
  fs.rmSync(tmpDir, { recursive: true, force: true })
}
