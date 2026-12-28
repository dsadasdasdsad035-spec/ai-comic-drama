/**
 * 多渠道计费底层架构升级回归验证：
 * 1. isPlatformManagedProvider / billingDecision 解除 apimart 单渠道硬编码（BYOK/未配环境变量/本地工具跳过）
 * 2. price_rules 存量表幂等迁移（新增 provider_kind 列 + 包含 provider_kind 的唯一索引）
 * 3. lookupPriceRule 4 级优先级匹配（渠道+模型 > 渠道+* > *+模型 > *+*）
 * 4. 非 apimart 托管渠道预扣/结算/失败冲正与账本 metadata.providerKind 记录
 * 5. 管理员 API（prices CRUD/筛选、按渠道 bulk-markup、admin/usage 与 details 透出并筛选 providerKind、按渠道对账）
 *
 * 跑法：node verify-billing-multi-provider.mjs
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'

import { openBillingDbFile, getBillingDb } from './server/billing/db.mjs'
import {
  seedPriceCatalogIfEmpty,
  lookupPriceRule,
  createPriceRule,
  updatePriceRule,
  listPriceRules,
  estimateTextBreakdown,
  settleTextBreakdown,
  estimateImageBreakdown,
  estimateVideoBreakdown,
  estimateAudioBreakdown,
  estimateMusicBreakdown,
  settleUpstreamActualBreakdown,
  simulatePrice,
  bulkUpdateMarkupRate,
} from './server/billing/price-catalog.mjs'
import { registerUser, loginUser } from './server/billing/auth.mjs'
import {
  creditWallet,
  getWalletSummary,
  listLedger,
  queryUserBillingDetails,
  resolveUsageProviderKind,
} from './server/billing/wallet.mjs'
import {
  isPlatformManagedProvider,
  isPlatformApimartKey,
  billingDecision,
  guardApimartText,
  finalizeApimartText,
  guardApimartImage,
  finalizeApimartImage,
  guardApimartVideo,
  finalizeApimartVideo,
  guardApimartAudio,
  finalizeApimartAudio,
  releaseApimartHold,
} from './server/billing/guard.mjs'
import { handleBillingAdminHttp } from './server/billing/admin-routes.mjs'
import { buildReconciliationReport } from './server/billing/reconcile.mjs'

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-billing-multi-provider-'))
const savedEnv = { ...process.env }

function clearProviderEnv() {
  for (const k of [
    'APIB_API_KEY',
    'APIMART_API_KEY',
    'ARK_API_KEY',
    'VOLC_ARK_API_KEY',
    'ARK_AGENT_PLAN_API_KEY',
    'ARK_PLAN_API_KEY',
    'VOLC_API_KEY',
    'OPENAI_API_KEY',
    'MINIMAX_API_KEY',
    'ELEVENLABS_API_KEY',
    'VOLC_TTS_TOKEN',
    'VOLC_TTS_ACCESS_TOKEN',
    'VOLC_TTS_API_KEY',
  ]) {
    delete process.env[k]
  }
}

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
  // =========================================================================
  // 1. price_rules 存量表迁移（无 provider_kind + 旧 UNIQUE(capability, model_key, metric)）
  // =========================================================================
  {
    const legacyFile = path.join(tmpDir, 'legacy-provider-migration.sqlite')
    const raw = new DatabaseSync(legacyFile)
    raw.exec(`
      CREATE TABLE price_rules (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        capability TEXT NOT NULL CHECK (capability IN ('text', 'image', 'video', 'audio', 'vision')),
        model_key TEXT NOT NULL,
        metric TEXT NOT NULL CHECK (metric IN ('text_in', 'text_out', 'image', 'video_second', 'audio_char', 'audio_kchar', 'request')),
        spec_key TEXT NOT NULL DEFAULT 'default',
        upstream_unit_micro INTEGER NOT NULL,
        markup_mode TEXT NOT NULL DEFAULT 'rate_add' CHECK (markup_mode IN ('fixed_add', 'rate_add', 'hybrid')),
        markup_rate REAL NOT NULL DEFAULT 0.0,
        markup_fixed_micro INTEGER NOT NULL DEFAULT 0,
        enabled INTEGER NOT NULL DEFAULT 1,
        note TEXT NOT NULL DEFAULT '',
        updated_by TEXT NOT NULL DEFAULT 'system',
        updated_at TEXT NOT NULL DEFAULT (datetime('now')),
        UNIQUE(capability, model_key, metric)
      );
      CREATE INDEX idx_price_rules_lookup ON price_rules(capability, model_key, enabled);
    `)
    raw
      .prepare(
        `INSERT INTO price_rules
         (id, capability, model_key, metric, spec_key, upstream_unit_micro, markup_mode, markup_rate, markup_fixed_micro, enabled, note, updated_by, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(5, 'text', 'gpt-5.1', 'text_out', 'default', 24, 'rate_add', 0.2, 0, 1, '存量文本规则', 'admin', '2026-01-01 00:00:00')
    raw
      .prepare(
        `INSERT INTO price_rules
         (id, capability, model_key, metric, spec_key, upstream_unit_micro, markup_mode, markup_rate, markup_fixed_micro, enabled, note, updated_by, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(9, 'image', 'seedream-5-0-pro', 'image', 'default', 360000, 'rate_add', 0.2, 0, 1, '存量图像规则', 'admin', '2026-01-02 00:00:00')
    raw.close()

    const d = openBillingDbFile(legacyFile)
    const cols = d.prepare('PRAGMA table_info(price_rules)').all().map((r) => String(r.name))
    assert.ok(cols.includes('provider_kind'), '迁移后应存在 provider_kind 列')

    // 检查唯一索引包含 provider_kind
    const idxList = d.prepare('PRAGMA index_list(price_rules)').all().filter((i) => Number(i.unique) === 1)
    const hasProviderUnique = idxList.some((idx) => {
      const idxCols = d
        .prepare(`PRAGMA index_info("${String(idx.name).replace(/"/g, '""')}")`)
        .all()
        .map((c) => String(c.name))
      return (
        idxCols.includes('provider_kind') &&
        idxCols.includes('capability') &&
        idxCols.includes('model_key') &&
        idxCols.includes('metric')
      )
    })
    assert.ok(hasProviderUnique, '唯一索引应已平滑重建为包含 provider_kind')

    // 存量数据完整保留且 provider_kind 默认 '*'
    const rows = d.prepare('SELECT * FROM price_rules ORDER BY id ASC').all()
    assert.equal(rows.length, 2)
    assert.equal(rows[0].id, 5)
    assert.equal(rows[0].provider_kind, '*')
    assert.equal(rows[0].note, '存量文本规则')
    assert.equal(rows[1].id, 9)
    assert.equal(rows[1].provider_kind, '*')

    // 同模型不同渠道可共存写入（证明旧唯一索引已被替换）
    d.prepare(
      `INSERT INTO price_rules
       (provider_kind, capability, model_key, metric, spec_key, upstream_unit_micro, markup_mode, markup_rate, note)
       VALUES ('openai', 'text', 'gpt-5.1', 'text_out', 'default', 30, 'rate_add', 0.3, 'openai专属价')`,
    ).run()
    const openaiRow = d
      .prepare("SELECT * FROM price_rules WHERE provider_kind = 'openai' AND model_key = 'gpt-5.1'")
      .get()
    assert.ok(openaiRow && Number(openaiRow.id) > 9)

    // 重复打开幂等
    const dReopen = openBillingDbFile(legacyFile)
    assert.equal(dReopen.prepare('SELECT COUNT(*) AS c FROM price_rules').get().c, 3)
    console.log('✅ 1. price_rules 存量表迁移与唯一索引重建通过')
  }

  // =========================================================================
  // 2. 初始化独立测试库，测试 isPlatformManagedProvider 与 billingDecision
  // =========================================================================
  const dbPath = path.join(tmpDir, 'main-billing.sqlite')
  process.env.BILLING_DB_PATH = dbPath
  process.env.BILLING_ADMIN_EMAIL = 'admin-mp@example.com'
  process.env.SB_IGNORE_DOTENV = '1'
  clearProviderEnv()

  openBillingDbFile(dbPath)
  seedPriceCatalogIfEmpty()

  const adminReg = registerUser('admin-mp@example.com', 'AdminPass123!')
  const userReg = registerUser('user-mp@example.com', 'UserPass123!')
  getBillingDb()
    .prepare("UPDATE users SET email_verified_at = datetime('now') WHERE id IN (?, ?)")
    .run(adminReg.userId, userReg.userId)
  const adminLogin = loginUser('admin-mp@example.com', 'AdminPass123!')
  const userLogin = loginUser('user-mp@example.com', 'UserPass123!')
  creditWallet(userReg.userId, 500, 'gift', 'test', 'mp-init')

  const authReq = { headers: { authorization: `Bearer ${userLogin.token}`, 'x-client-type': 'desktop' } }
  const anonReq = { headers: {} }

  {
    // 未配置环境变量时，任何留空 apiKey 的渠道均跳过计费
    assert.equal(isPlatformManagedProvider({ kind: 'ark', apiKey: '' }), false)
    assert.equal(isPlatformManagedProvider({ kind: 'openai', apiKey: '' }), false)
    assert.equal(isPlatformManagedProvider({ kind: 'minimax', apiKey: '' }), false)
    assert.equal(isPlatformApimartKey({ kind: 'apimart', apiKey: '' }), false)
    assert.equal(billingDecision({ kind: 'ark', apiKey: '' }, anonReq).skipBilling, true)
    assert.equal(billingDecision({ kind: 'ark', apiKey: '' }, anonReq).reason, 'no-platform-credential')

    // 配置各非 apimart 渠道托管环境变量
    process.env.ARK_API_KEY = 'plat-ark-key'
    process.env.ARK_AGENT_PLAN_API_KEY = 'plat-ark-plan-key'
    process.env.OPENAI_API_KEY = 'plat-openai-key'
    process.env.MINIMAX_API_KEY = 'plat-minimax-key'
    process.env.ELEVENLABS_API_KEY = 'plat-eleven-key'
    process.env.VOLC_TTS_ACCESS_TOKEN = 'plat-volc-tts-token'
    process.env.APIMART_API_KEY = 'plat-apimart-key'

    for (const kind of ['apimart', 'ark', 'ark-plan', 'openai', 'minimax', 'elevenlabs', 'volc-tts']) {
      assert.equal(isPlatformManagedProvider({ kind, apiKey: '' }), true, `${kind} 应识别为平台托管渠道`)
      // 未登录时必须进入守卫并拦截 401
      const unauth = billingDecision({ kind, apiKey: '' }, anonReq)
      assert.equal(unauth.skipBilling, false, `${kind} 未登录不应跳过计费`)
      assert.equal(unauth.error?.code, 'login_required')
      // 已登录进入守卫并透出 providerKind
      const authed = billingDecision({ kind, apiKey: '' }, authReq)
      assert.equal(authed.skipBilling, false)
      assert.equal(authed.providerKind, kind)
      // BYOK（自填 apiKey）必须跳过计费
      assert.equal(isPlatformManagedProvider({ kind, apiKey: 'sk-user-own' }), false, `${kind} BYOK 应返回 false`)
      const byok = billingDecision({ kind, apiKey: 'sk-user-own' }, anonReq)
      assert.equal(byok.skipBilling, true)
      assert.equal(byok.reason, 'byok')
    }

    // VOLC_ARK_API_KEY 别名兼容
    delete process.env.ARK_API_KEY
    process.env.VOLC_ARK_API_KEY = 'plat-volc-ark-alias'
    assert.equal(isPlatformManagedProvider({ kind: 'ark', apiKey: '' }), true)
    assert.equal(isPlatformManagedProvider({ kind: 'ark-plan', apiKey: '' }), true)
    process.env.ARK_API_KEY = 'plat-ark-key'

    // 向后兼容 isPlatformApimartKey
    assert.equal(isPlatformApimartKey({ kind: 'apimart', apiKey: '' }), true)
    assert.equal(isPlatformApimartKey({ kind: 'apimart', apiKey: 'own' }), false)

    // 本地免费工具始终跳过计费
    for (const freeProv of [
      { kind: 'macos-say', apiKey: '' },
      { kind: 'ollama', apiKey: '' },
      { kind: 'local', apiKey: '' },
      { kind: 'openai', apiKey: '', local: true },
    ]) {
      const dec = billingDecision(freeProv, anonReq)
      assert.equal(dec.skipBilling, true)
      assert.equal(dec.reason, 'local-free')
    }
    console.log('✅ 2. isPlatformManagedProvider 与多渠道 billingDecision 通过')
  }

  // =========================================================================
  // 3. 4 级定价优先级匹配（精确渠道+精确模型 > 精确渠道+* > *+精确模型 > *+*）
  // =========================================================================
  {
    // 准备 4 级规则：
    // Level 4: ('*', '*') -> 种子已有 text_out: 24 micro, +25% => 30 micro/tok
    // Level 3: ('*', 'gpt-5.1') -> 种子已有 text_out: 24 micro, +20% => 28.8 micro/tok
    // Level 2: ('openai', '*') -> 100 micro, +30% => 130 micro/tok
    const lv2 = createPriceRule(
      {
        providerKind: 'openai',
        capability: 'text',
        model_key: '*',
        metric: 'text_out',
        spec_key: 'default',
        upstream_unit_micro: 100,
        markup_mode: 'rate_add',
        markup_rate: 0.3,
        note: 'OpenAI 通配输出价',
      },
      'admin-mp',
    )
    assert.equal(lv2.provider_kind, 'openai')
    assert.equal(lv2.providerKind, 'openai')

    // Level 1: ('openai', 'gpt-5.1') -> 200 micro, +50% => 300 micro/tok
    const lv1 = createPriceRule(
      {
        provider_kind: 'openai',
        capability: 'text',
        model_key: 'gpt-5.1',
        metric: 'text_out',
        spec_key: 'default',
        upstream_unit_micro: 200,
        markup_mode: 'rate_add',
        markup_rate: 0.5,
        note: 'OpenAI GPT-5.1 专属价',
      },
      'admin-mp',
    )
    assert.equal(lv1.provider_kind, 'openai')

    // 匹配顺序校验
    const hit1 = lookupPriceRule('text', 'gpt-5.1', 'text_out', 'default', { providerKind: 'openai' })
    assert.equal(hit1.id, lv1.id, '优先级 1：应命中 (openai, gpt-5.1)')

    const hit2 = lookupPriceRule('text', 'gpt-4o-unpriced', 'text_out', 'default', { providerKind: 'openai' })
    assert.equal(hit2.id, lv2.id, '优先级 2：应命中 (openai, *) 而非 (*, *)')

    const hit3 = lookupPriceRule('text', 'gpt-5.1', 'text_out', 'default', { providerKind: 'ark' })
    assert.equal(hit3.provider_kind, '*')
    assert.equal(hit3.model_key, 'gpt-5.1', '优先级 3：ark 无专属规则时应命中 (*, gpt-5.1)')

    const hit4 = lookupPriceRule('text', 'doubao-unpriced', 'text_out', 'default', { providerKind: 'ark' })
    assert.equal(hit4.provider_kind, '*')
    assert.equal(hit4.model_key, '*', '优先级 4：最终回落 (*, *) +25% 兜底')
    assert.equal(hit4.markup_rate, 0.25)

    // 停用 Level 1 后，(openai, gpt-5.1) 应优先落到 Level 2 (openai, *) 而非 Level 3 (*, gpt-5.1)
    updatePriceRule(lv1.id, { enabled: false }, 'admin-mp')
    const hitFallbackToLv2 = lookupPriceRule('text', 'gpt-5.1', 'text_out', 'default', { providerKind: 'openai' })
    assert.equal(hitFallbackToLv2.id, lv2.id, '停用级别 1 后应命中级别 2 (openai, *) 而非级别 3 (*, gpt-5.1)')
    updatePriceRule(lv1.id, { enabled: true }, 'admin-mp')

    // 估算、结算、试算均接受并透出 providerKind
    const estOpenai = estimateTextBreakdown('gpt-5.1', 1000, 1000, { providerKind: 'openai' })
    assert.equal(estOpenai.providerKind, 'openai')
    assert.equal(estOpenai.provider_kind, 'openai')

    const settleOpenai = settleTextBreakdown('gpt-5.1', { prompt_tokens: 0, completion_tokens: 1000 }, { providerKind: 'openai' })
    assert.equal(settleOpenai.providerKind, 'openai')
    assert.equal(settleOpenai.upstream_cost_micro, 200_000)
    assert.equal(settleOpenai.platform_markup_micro, 100_000)
    assert.equal(settleOpenai.total_charge_micro, 300_000)

    const settleArk = settleTextBreakdown('gpt-5.1', { prompt_tokens: 0, completion_tokens: 1000 }, { providerKind: 'ark' })
    assert.equal(settleArk.providerKind, 'ark')
    assert.equal(settleArk.upstream_cost_micro, 80_000)
    assert.equal(settleArk.platform_markup_micro, 16_000)

    // 上游实报实销按渠道取对应规则倍率（openai gpt-5.1 为 +50%）
    const upOpenai = settleUpstreamActualBreakdown(1.0, {
      capability: 'text',
      model: 'gpt-5.1',
      metric: 'text_out',
      providerKind: 'openai',
    })
    assert.equal(upOpenai.providerKind, 'openai')
    assert.equal(upOpenai.markup_rate, 0.5)
    assert.equal(upOpenai.total_charge_micro, 1_500_000)

    // simulatePrice 支持并透出 providerKind
    const simOpenai = simulatePrice({
      providerKind: 'openai',
      capability: 'text',
      model_key: 'gpt-5.1',
      metric: 'text_out',
      qty: 1000,
    })
    assert.equal(simOpenai.providerKind, 'openai')
    assert.equal(simOpenai.provider_kind, 'openai')
    assert.equal(simOpenai.total_charge_micro, 300_000)

    // Image / Video / Audio / Music breakdown 透出 providerKind
    assert.equal(estimateImageBreakdown('seedream-5-0-pro', 1, 'default', { providerKind: 'ark' }).providerKind, 'ark')
    assert.equal(estimateVideoBreakdown('seedance-2.5', 5, '720p', { providerKind: 'ark' }).providerKind, 'ark')
    assert.equal(estimateAudioBreakdown('speech-02', 100, 'default', { providerKind: 'minimax' }).providerKind, 'minimax')
    assert.equal(estimateMusicBreakdown('flowmusic', 1, 'default', { providerKind: 'apimart' }).providerKind, 'apimart')
    console.log('✅ 3. lookupPriceRule 4 级优先级匹配与估算/结算/试算透出 providerKind 通过')
  }

  // =========================================================================
  // 4. 非 apimart 托管渠道预扣 / 结算 / 失败冲正 & metadata.providerKind 落库
  // =========================================================================
  {
    // 为 ark 生图、minimax 配音配置渠道专属规则
    createPriceRule(
      {
        providerKind: 'ark',
        capability: 'image',
        model_key: 'seedream-5-0-pro',
        metric: 'image',
        spec_key: 'default',
        upstream_unit_micro: 500_000,
        markup_mode: 'rate_add',
        markup_rate: 0.2,
        note: '方舟生图价',
      },
      'admin-mp',
    )
    createPriceRule(
      {
        providerKind: 'minimax',
        capability: 'audio',
        model_key: '*',
        metric: 'audio_char',
        spec_key: 'default',
        upstream_unit_micro: 100,
        markup_mode: 'rate_add',
        markup_rate: 0.25,
        note: 'MiniMax 语音渠道通配价',
      },
      'admin-mp',
    )

    // 4a. OpenAI 托管文本调用 -> 命中 (openai, gpt-5.1) 200*1.5 = 300 micro/tok
    const w0 = getWalletSummary(userReg.userId)
    const openaiCtx = guardApimartText({
      provider: { kind: 'openai', apiKey: '' },
      providerKind: 'openai',
      req: authReq,
      model: 'gpt-5.1',
      body: { prompt: 'hello', maxTokens: 100 },
    })
    assert.equal(openaiCtx.skipBilling, false)
    assert.equal(openaiCtx.providerKind, 'openai')
    finalizeApimartText(openaiCtx, { prompt_tokens: 0, completion_tokens: 1000 })
    const w1 = getWalletSummary(userReg.userId)
    assert.equal(w0.balance_micro - w1.balance_micro, 300_000)
    assert.equal(w1.hold_micro, 0)
    const latestLedger = listLedger(userReg.userId, 1, 0)[0]
    assert.equal(latestLedger.providerKind, 'openai')
    assert.equal(latestLedger.meta.providerKind, 'openai')

    // 4b. Ark 托管生图调用 -> 命中 (ark, seedream-5-0-pro) 500_000 * 1.2 = 600_000
    const arkImgCtx = guardApimartImage({
      provider: { kind: 'ark', apiKey: '' },
      providerKind: 'ark',
      req: authReq,
      model: 'seedream-5-0-pro',
      n: 1,
      projectId: 'proj-ark',
    })
    assert.equal(arkImgCtx.skipBilling, false)
    assert.equal(arkImgCtx.providerKind, 'ark')
    finalizeApimartImage(arkImgCtx, { produced: 1 })
    const w2 = getWalletSummary(userReg.userId)
    assert.equal(w1.balance_micro - w2.balance_micro, 600_000)

    // 4c. MiniMax 托管配音调用 -> 命中 (minimax, *) 100 * 1.25 * 200 = 25_000
    const mmCtx = guardApimartAudio({
      provider: { kind: 'minimax', apiKey: '' },
      providerKind: 'minimax',
      req: authReq,
      model: 'speech-02-hd',
      chars: 200,
      projectId: 'proj-mm',
    })
    assert.equal(mmCtx.skipBilling, false)
    assert.equal(mmCtx.providerKind, 'minimax')
    finalizeApimartAudio(mmCtx, { chars: 200 })
    const w3 = getWalletSummary(userReg.userId)
    assert.equal(w2.balance_micro - w3.balance_micro, 25_000)

    // 4d. Ark 托管视频失败冲正 -> 全额释放冻结并记录 refunded 事件且含 providerKind='ark'
    const arkVidCtx = guardApimartVideo({
      provider: { kind: 'ark', apiKey: '' },
      providerKind: 'ark',
      req: authReq,
      model: 'seedance-2.5',
      seconds: 5,
      res: '720p',
      projectId: 'proj-ark-fail',
    })
    assert.equal(arkVidCtx.skipBilling, false)
    assert.ok(getWalletSummary(userReg.userId).hold_micro > 0)
    releaseApimartHold(arkVidCtx, 'ark_upstream_timeout')
    const w4 = getWalletSummary(userReg.userId)
    assert.equal(w4.hold_micro, 0)
    assert.equal(w4.balance_micro, w3.balance_micro, '失败冲正不应扣减余额')

    // 4e. BYOK 渠道跳过扣费
    const byokCtx = guardApimartImage({
      provider: { kind: 'ark', apiKey: 'user-byok-ark-key' },
      providerKind: 'ark',
      req: anonReq,
      model: 'seedream-5-0-pro',
      n: 1,
    })
    assert.equal(byokCtx.skipBilling, true)
    assert.equal(byokCtx.reason, 'byok')

    // 4f. 写入一条无 providerKind metadata 的历史存量 usage_events，验证回退推断
    getBillingDb()
      .prepare(
        `INSERT INTO usage_events
         (user_id, cap, model, spec_key, qty, total_micro, upstream_cost_micro, platform_markup_micro, client_type, project_id, status, trace_id, meta_json)
         VALUES (?, 'image', 'seedream-5-0-pro', 'default', 1, 432000, 360000, 72000, 'web', 'legacy-proj', 'charged', 'legacy-trace-1', '{}')`,
      )
      .run(userReg.userId)
    assert.equal(resolveUsageProviderKind({}, 'seedream-5-0-pro'), 'apimart')
    assert.equal(resolveUsageProviderKind({}, 'doubao-seed-1-6'), 'ark')
    assert.equal(resolveUsageProviderKind({}, 'MiniMax-M2.7'), 'minimax')
    assert.equal(resolveUsageProviderKind({ providerKind: 'openai' }, 'doubao-seed-1-6'), 'openai')
    console.log('✅ 4. 非 apimart 托管渠道预扣/结算/冲正与 providerKind 元数据落库通过')
  }

  // =========================================================================
  // 5. 管理员 API & 用户账单明细 & 按渠道对账
  // =========================================================================
  {
    const adminToken = adminLogin.token
    const userToken = userLogin.token

    // 5a. POST /api/billing/admin/prices 写入带 providerKind 的规则
    const createCtx = mockReqRes('POST', '/api/billing/admin/prices', {
      token: adminToken,
      body: {
        providerKind: 'ark',
        capability: 'text',
        model_key: 'doubao-seed-1-6',
        metric: 'text_out',
        spec_key: 'default',
        upstream_unit_micro: 50,
        markup_mode: 'rate_add',
        markup_rate: 0.2,
        note: '方舟文本规则',
      },
    })
    await handleBillingAdminHttp(createCtx.req, createCtx.res, createCtx.req.url, createCtx.readJson)
    const created = createCtx.result()
    assert.equal(created.status, 201)
    assert.equal(created.json.ok, true)
    assert.equal(created.json.rule.provider_kind, 'ark')
    assert.equal(created.json.rule.providerKind, 'ark')
    const arkTextRuleId = created.json.rule.id

    // 5b. GET /api/billing/admin/prices?providerKind=ark 筛选并校验响应同时包含 provider_kind 与 providerKind
    const listArkCtx = mockReqRes('GET', '/api/billing/admin/prices?providerKind=ark', { token: adminToken })
    await handleBillingAdminHttp(listArkCtx.req, listArkCtx.res, listArkCtx.req.url, listArkCtx.readJson)
    const listArk = listArkCtx.result()
    assert.equal(listArk.status, 200)
    assert.ok(listArk.json.rules.length >= 2)
    assert.ok(listArk.json.rules.every((r) => r.provider_kind === 'ark' && r.providerKind === 'ark'))

    // 5c. PATCH & PUT /api/billing/admin/prices/:id 修改 providerKind
    const patchCtx = mockReqRes('PATCH', `/api/billing/admin/prices/${arkTextRuleId}`, {
      token: adminToken,
      body: { providerKind: 'ark-plan', note: '切到 ark-plan' },
    })
    await handleBillingAdminHttp(patchCtx.req, patchCtx.res, patchCtx.req.url, patchCtx.readJson)
    assert.equal(patchCtx.result().status, 200)
    assert.equal(patchCtx.result().json.rule.providerKind, 'ark-plan')
    assert.equal(patchCtx.result().json.rule.provider_kind, 'ark-plan')

    const putCtx = mockReqRes('PUT', `/api/billing/admin/prices/${arkTextRuleId}`, {
      token: adminToken,
      body: { provider_kind: 'ark', note: '切回 ark' },
    })
    await handleBillingAdminHttp(putCtx.req, putCtx.res, putCtx.req.url, putCtx.readJson)
    assert.equal(putCtx.result().status, 200)
    assert.equal(putCtx.result().json.rule.providerKind, 'ark')

    // 5d. POST /api/billing/admin/pricing/bulk-markup 按 providerKind 批量调价（只影响 ark，不动 openai 与 *）
    const openaiBefore = listPriceRules({ providerKind: 'openai' }).find((r) => r.model_key === 'gpt-5.1')
    const wildcardBefore = listPriceRules({ providerKind: '*' }).find((r) => r.model_key === 'seedream-5-0-pro')
    const bulkCtx = mockReqRes('POST', '/api/billing/admin/pricing/bulk-markup', {
      token: adminToken,
      body: { multiplier: 1.5, providerKind: 'ark', reason: '方舟渠道统一调至 1.50x' },
    })
    await handleBillingAdminHttp(bulkCtx.req, bulkCtx.res, bulkCtx.req.url, bulkCtx.readJson)
    const bulkRes = bulkCtx.result()
    assert.equal(bulkRes.status, 200)
    assert.equal(bulkRes.json.ok, true)
    assert.equal(bulkRes.json.providerKind, 'ark')
    assert.equal(bulkRes.json.provider_kind, 'ark')
    assert.equal(bulkRes.json.affected, 2, '仅应更新 2 条 ark 启用规则')

    const arkAfter = listPriceRules({ providerKind: 'ark' })
    assert.ok(arkAfter.every((r) => Math.abs(r.markup_rate - 0.5) < 1e-9), 'ark 渠道规则均应更新为 +50%')
    const openaiAfter = listPriceRules({ providerKind: 'openai' }).find((r) => r.model_key === 'gpt-5.1')
    const wildcardAfter = listPriceRules({ providerKind: '*' }).find((r) => r.model_key === 'seedream-5-0-pro')
    assert.equal(openaiAfter.markup_rate, openaiBefore.markup_rate, 'openai 规则不应受 ark bulk-markup 影响')
    assert.equal(wildcardAfter.markup_rate, wildcardBefore.markup_rate, '* 通用规则不应受 ark bulk-markup 影响')

    // 5e. GET /api/billing/admin/usage 透出 providerKind 并支持按 providerKind 筛选
    const usageAllCtx = mockReqRes('GET', '/api/billing/admin/usage', { token: adminToken })
    await handleBillingAdminHttp(usageAllCtx.req, usageAllCtx.res, usageAllCtx.req.url, usageAllCtx.readJson)
    const usageAll = usageAllCtx.result()
    assert.equal(usageAll.status, 200)
    assert.ok(usageAll.json.items.length >= 5)
    assert.ok(usageAll.json.items.every((it) => typeof it.providerKind === 'string' && it.providerKind.length > 0))
    const providersSeen = new Set(usageAll.json.items.map((it) => it.providerKind))
    assert.ok(providersSeen.has('openai'))
    assert.ok(providersSeen.has('ark'))
    assert.ok(providersSeen.has('minimax'))
    assert.ok(providersSeen.has('apimart'), '历史无 metadata 记录应回退推断为 apimart')

    const usageArkCtx = mockReqRes('GET', '/api/billing/admin/usage?providerKind=ark', { token: adminToken })
    await handleBillingAdminHttp(usageArkCtx.req, usageArkCtx.res, usageArkCtx.req.url, usageArkCtx.readJson)
    const usageArk = usageArkCtx.result()
    assert.equal(usageArk.status, 200)
    assert.equal(usageArk.json.total, 2, 'ark 应包含 1 笔 charged 生图 + 1 笔 refunded 视频')
    assert.equal(usageArk.json.summary.chargedCount, 1)
    assert.equal(usageArk.json.summary.refundedCount, 1)
    assert.equal(usageArk.json.summary.total_charge_micro, 600_000)
    assert.ok(usageArk.json.items.every((it) => it.providerKind === 'ark' && it.provider_kind === 'ark'))

    // 5f. 用户个人账单明细 /api/billing/details 与 listLedger 支持 providerKind 透出和筛选
    const detailsCtx = mockReqRes('GET', '/api/billing/details?providerKind=minimax', { token: userToken })
    await handleBillingAdminHttp(detailsCtx.req, detailsCtx.res, detailsCtx.req.url, detailsCtx.readJson)
    const details = detailsCtx.result()
    assert.equal(details.status, 200)
    assert.equal(details.json.items.length, 1)
    assert.equal(details.json.items[0].providerKind, 'minimax')
    assert.equal(details.json.summary.total_charge_micro, 25_000)

    const userDetailsDirect = queryUserBillingDetails(userReg.userId, { providerKind: 'openai' })
    assert.equal(userDetailsDirect.items.length, 1)
    assert.equal(userDetailsDirect.items[0].providerKind, 'openai')

    const ledgerOpenai = listLedger(userReg.userId, 50, 0, { providerKind: 'openai' })
    assert.equal(ledgerOpenai.length, 1)
    assert.equal(ledgerOpenai[0].providerKind, 'openai')

    // 5g. 按渠道对账报表 buildReconciliationReport
    const report = buildReconciliationReport()
    assert.ok(Array.isArray(report.usage_by_provider))
    const byProv = new Map(report.usage_by_provider.map((r) => [r.providerKind, r]))
    assert.equal(byProv.get('openai')?.total_charged, 0.3)
    assert.equal(byProv.get('ark')?.total_charged, 0.6)
    assert.equal(byProv.get('minimax')?.total_charged, 0.025)
    assert.equal(byProv.get('apimart')?.total_charged, 0.432)

    // 直接调用 bulkUpdateMarkupRate 也支持 provider_kind 别名
    const directBulk = bulkUpdateMarkupRate({
      multiplier: 1.4,
      provider_kind: 'minimax',
      operatorEmail: 'admin-mp@example.com',
    })
    assert.equal(directBulk.providerKind, 'minimax')
    assert.equal(directBulk.affected, 1)
    console.log('✅ 5. 管理员 API、账单明细与按渠道对账验证通过')
  }

  console.log('\n🎉 verify-billing-multi-provider.mjs 全部断言通过！')
} finally {
  for (const k of Object.keys(process.env)) {
    if (!(k in savedEnv)) delete process.env[k]
  }
  Object.assign(process.env, savedEnv)
  fs.rmSync(tmpDir, { recursive: true, force: true })
}
