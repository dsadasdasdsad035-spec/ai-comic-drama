import { getBillingDb, withBillingTxn } from './db.mjs'
import { getBillingSettings } from './settings.mjs'
import { CREDIT_MICRO, creditsFromMicro, microFromCredits } from './constants.mjs'

export const VALID_CAPABILITIES = new Set(['text', 'image', 'video', 'audio', 'vision'])
export const VALID_METRICS = new Set(['text_in', 'text_out', 'image', 'video_second', 'audio_char', 'audio_kchar', 'request'])
export const VALID_MARKUP_MODES = new Set(['fixed_add', 'rate_add', 'hybrid'])

const SCALE = 1_000_000n
const HALF_SCALE = 500_000n

/** 黄金价样例（Credits）；与 apimart.ai 定价页 order-of-magnitude 对齐 */
export const SEED_ROWS = [
  { capability: 'image', model_key: 'seedream-5-0-pro', metric: 'image', spec_key: 'default', credits_per_unit: 0.36 },
  { capability: 'image', model_key: 'seedream-5-0-pro', metric: 'image', spec_key: '1K', credits_per_unit: 0.2925 },
  { capability: 'text', model_key: 'nano-banana-2-lite', metric: 'text_in', spec_key: 'default', credits_per_unit: 0.000002 },
  { capability: 'text', model_key: 'nano-banana-2-lite', metric: 'text_out', spec_key: 'default', credits_per_unit: 0.000012 },
  { capability: 'text', model_key: 'gpt-5.1', metric: 'text_in', spec_key: 'default', credits_per_unit: 0.000004 },
  { capability: 'text', model_key: 'gpt-5.1', metric: 'text_out', spec_key: 'default', credits_per_unit: 0.000024 },
  { capability: 'video', model_key: 'seedance', metric: 'video_second', spec_key: '480p', credits_per_unit: 0.08 },
  { capability: 'video', model_key: 'seedance', metric: 'video_second', spec_key: '720p', credits_per_unit: 0.15 },
  { capability: 'audio', model_key: 'gpt-4o-mini-tts', metric: 'audio_char', spec_key: 'default', credits_per_unit: 0.00005 },
  { capability: 'audio', model_key: 'flowmusic', metric: 'request', spec_key: 'default', credits_per_unit: 0.2 },
]

/** 内存缓存：绑定当前 DB 实例引用，避免测试切换独立 DB 文件时读到旧缓存 */
let cacheDbRef = null
let rulesCache = null

export function invalidatePriceRulesCache() {
  rulesCache = null
  cacheDbRef = null
}

function divRound(num, den) {
  if (den === 0n) return 0n
  if (num >= 0n) return (num + den / 2n) / den
  return -((-num + den / 2n) / den)
}

function toBigScaled(value) {
  const n = Number(value)
  if (!Number.isFinite(n) || n < 0) return 0n
  return BigInt(Math.round(n * Number(SCALE)))
}

function capabilityForMetric(metric) {
  if (metric === 'text_in' || metric === 'text_out') return 'text'
  if (metric === 'image') return 'image'
  if (metric === 'video_second') return 'video'
  if (metric === 'audio_char' || metric === 'audio_kchar') return 'audio'
  return 'text'
}

export function seedPriceCatalogIfEmpty() {
  const d = getBillingDb()
  const oldCount = d.prepare('SELECT COUNT(*) AS c FROM price_catalog').get().c
  if (oldCount === 0) {
    const ins = d.prepare(
      `INSERT OR IGNORE INTO price_catalog (model_key, metric, spec_key, credits_per_unit, synced_at)
       VALUES (?, ?, ?, ?, datetime('now'))`,
    )
    for (const r of SEED_ROWS) ins.run(r.model_key, r.metric, r.spec_key, r.credits_per_unit)
  }

  const ruleCount = d.prepare('SELECT COUNT(*) AS c FROM price_rules').get().c
  if (ruleCount === 0) {
    const insRule = d.prepare(
      `INSERT OR IGNORE INTO price_rules
       (capability, model_key, metric, spec_key, upstream_unit_micro, markup_mode, markup_rate, markup_fixed_micro, enabled, note, updated_by, updated_at)
       VALUES (?, ?, ?, ?, ?, 'rate_add', 0.0, 0, 1, 'seed', 'system', datetime('now'))`,
    )
    for (const r of SEED_ROWS) {
      const cap = r.capability || capabilityForMetric(r.metric)
      insRule.run(cap, r.model_key, r.metric, r.spec_key, microFromCredits(r.credits_per_unit))
    }
    invalidatePriceRulesCache()
  } else {
    // 兼容存量库升级：若缺失新增的音乐默认按次计费规则，补齐种子行
    const hasMusic = d
      .prepare("SELECT 1 FROM price_rules WHERE capability = 'audio' AND model_key = 'flowmusic' AND metric = 'request' AND spec_key = 'default'")
      .get()
    if (!hasMusic) {
      d.prepare(
        `INSERT OR IGNORE INTO price_rules
         (capability, model_key, metric, spec_key, upstream_unit_micro, markup_mode, markup_rate, markup_fixed_micro, enabled, note, updated_by, updated_at)
         VALUES ('audio', 'flowmusic', 'request', 'default', ?, 'rate_add', 0.0, 0, 1, 'seed', 'system', datetime('now'))`,
      ).run(microFromCredits(0.2))
      invalidatePriceRulesCache()
    }
  }
}

function loadRulesCache() {
  const d = getBillingDb()
  if (rulesCache && cacheDbRef === d) return rulesCache
  const rows = d.prepare('SELECT * FROM price_rules ORDER BY id ASC').all()
  rulesCache = rows.map(normalizeRuleRow)
  cacheDbRef = d
  return rulesCache
}

function normalizeRuleRow(row) {
  const upstreamUnitMicro = Math.max(0, Math.round(Number(row.upstream_unit_micro) || 0))
  const markupMode = VALID_MARKUP_MODES.has(row.markup_mode) ? row.markup_mode : 'rate_add'
  const markupRate = Number.isFinite(Number(row.markup_rate)) ? Math.max(0, Number(row.markup_rate)) : 0
  const markupFixedMicro = Math.max(0, Math.round(Number(row.markup_fixed_micro) || 0))
  const unit = calculateRuleCharge(
    {
      upstream_unit_micro: upstreamUnitMicro,
      markup_mode: markupMode,
      markup_rate: markupRate,
      markup_fixed_micro: markupFixedMicro,
    },
    1,
  )
  return {
    id: Number(row.id),
    capability: String(row.capability),
    model_key: String(row.model_key),
    metric: String(row.metric),
    spec_key: String(row.spec_key || 'default'),
    upstream_unit_micro: upstreamUnitMicro,
    upstream_unit_credits: upstreamUnitMicro / CREDIT_MICRO,
    markup_mode: markupMode,
    markup_rate: markupRate,
    markup_fixed_micro: markupFixedMicro,
    markup_fixed_credits: markupFixedMicro / CREDIT_MICRO,
    platform_unit_micro: unit.total_charge_micro,
    platform_unit_credits: unit.total_charge_micro / CREDIT_MICRO,
    enabled: Number(row.enabled) !== 0,
    note: String(row.note || ''),
    updated_by: String(row.updated_by || 'system'),
    updated_at: String(row.updated_at || ''),
  }
}

/**
 * 整数微元动态加价计算（彻底规避 JS 浮点精度误差）。
 * 保证 upstream_cost_micro + platform_markup_micro === total_charge_micro。
 */
export function calculateRuleCharge(rule, qty = 1) {
  const upstreamUnit = BigInt(Math.max(0, Math.round(Number(rule?.upstream_unit_micro) || 0)))
  const mode = VALID_MARKUP_MODES.has(rule?.markup_mode) ? rule.markup_mode : 'rate_add'
  const rateScaled = toBigScaled(rule?.markup_rate ?? 0)
  const fixedUnit = BigInt(Math.max(0, Math.round(Number(rule?.markup_fixed_micro) || 0)))
  const qtyScaled = toBigScaled(Math.max(0, Number(qty) || 0))

  const upstreamCost = divRound(upstreamUnit * qtyScaled, SCALE)
  let markupFromRate = 0n
  let markupFromFixed = 0n

  if (mode === 'rate_add' || mode === 'hybrid') {
    markupFromRate = divRound(upstreamCost * rateScaled, SCALE)
  }
  if (mode === 'fixed_add' || mode === 'hybrid') {
    markupFromFixed = divRound(fixedUnit * qtyScaled, SCALE)
  }

  const platformMarkup = markupFromRate + markupFromFixed
  const totalCharge = upstreamCost + platformMarkup

  const unitRateMarkup = mode === 'rate_add' || mode === 'hybrid' ? divRound(upstreamUnit * rateScaled, SCALE) : 0n
  const unitFixedMarkup = mode === 'fixed_add' || mode === 'hybrid' ? fixedUnit : 0n
  const unitPlatform = upstreamUnit + unitRateMarkup + unitFixedMarkup

  return {
    upstream_cost_micro: Number(upstreamCost),
    platform_markup_micro: Number(platformMarkup),
    platform_margin_micro: Number(platformMarkup),
    total_charge_micro: Number(totalCharge),
    upstream_cost: Number(upstreamCost) / CREDIT_MICRO,
    platform_margin: Number(platformMarkup) / CREDIT_MICRO,
    total_charged: Number(totalCharge) / CREDIT_MICRO,
    unit_upstream_micro: Number(upstreamUnit),
    unit_platform_micro: Number(unitPlatform),
  }
}

function markupMult() {
  const p = Number(getBillingSettings().usage_markup_percent) || 0
  return 1 + p / 100
}

/**
 * 规则匹配优先级：
 * 1. 精确 model_key + 精确 spec_key
 * 2. 精确 model_key + 'default'
 * 3. 通配符 '*' + 精确 spec_key
 * 4. 通配符 '*' + 'default'
 */
export function lookupPriceRule(capability, modelKey, metric, specKey = 'default') {
  const rules = loadRulesCache()
  const cap = String(capability || capabilityForMetric(metric))
  const mk = String(modelKey || '')
  const mt = String(metric || '')
  const sk = String(specKey || 'default')

  const enabledRules = rules.filter((r) => r.enabled && r.capability === cap && r.metric === mt)
  const candidates = [
    enabledRules.find((r) => r.model_key === mk && r.spec_key === sk),
    sk !== 'default' ? enabledRules.find((r) => r.model_key === mk && r.spec_key === 'default') : null,
    enabledRules.find((r) => r.model_key === '*' && r.spec_key === sk),
    sk !== 'default' ? enabledRules.find((r) => r.model_key === '*' && r.spec_key === 'default') : null,
  ]
  for (const hit of candidates) {
    if (hit) return hit
  }
  return null
}

function lookupLegacyRow(modelKey, metric, specKey = 'default') {
  const d = getBillingDb()
  let row = d
    .prepare('SELECT credits_per_unit FROM price_catalog WHERE model_key = ? AND metric = ? AND spec_key = ?')
    .get(modelKey, metric, specKey)
  if (!row) {
    row = d
      .prepare('SELECT credits_per_unit FROM price_catalog WHERE model_key = ? AND metric = ? AND spec_key = ?')
      .get(modelKey, metric, 'default')
  }
  if (!row) return null
  const upstreamMicro = microFromCredits(Number(row.credits_per_unit))
  const p = Number(getBillingSettings().usage_markup_percent) || 0
  return {
    upstream_unit_micro: upstreamMicro,
    markup_mode: 'rate_add',
    markup_rate: Math.max(0, p / 100),
    markup_fixed_micro: 0,
  }
}

function resolveRuleOrFallback(capability, modelKey, metric, specKey, fallbackModelKey, fallbackCreditsPerUnit) {
  const rule =
    lookupPriceRule(capability, modelKey, metric, specKey) ||
    (fallbackModelKey ? lookupPriceRule(capability, fallbackModelKey, metric, specKey) : null) ||
    lookupLegacyRow(modelKey, metric, specKey) ||
    (fallbackModelKey ? lookupLegacyRow(fallbackModelKey, metric, specKey) : null)
  if (rule) return rule
  return {
    upstream_unit_micro: microFromCredits(fallbackCreditsPerUnit),
    markup_mode: 'rate_add',
    markup_rate: Math.max(0, (Number(getBillingSettings().usage_markup_percent) || 0) / 100),
    markup_fixed_micro: 0,
  }
}

/** 从 ModelEntry.model 字符串归一化价目键 */
export function modelKeyFromId(model) {
  const m = String(model || '').toLowerCase()
  if (/seedream.*5.*0.*pro/i.test(m)) return 'seedream-5-0-pro'
  if (/nano-banana.*lite/i.test(m)) return 'nano-banana-2-lite'
  if (/gpt-5/i.test(m)) return 'gpt-5.1'
  if (/seedance|doubao-seedance/i.test(m)) return 'seedance'
  if (/flowmusic/i.test(m)) return 'flowmusic'
  return m.split('/').pop().split(':')[0] || 'default'
}

export function estimateTextBreakdown(model, promptTokensEst, maxOutputTokens) {
  const key = modelKeyFromId(model)
  const inRule = resolveRuleOrFallback('text', key, 'text_in', 'default', 'gpt-5.1', 0.000004)
  const outRule = resolveRuleOrFallback('text', key, 'text_out', 'default', 'gpt-5.1', 0.000024)
  const inTok = Math.max(1, Number(promptTokensEst) || 500)
  const outTok = Math.max(1, Number(maxOutputTokens) || 1024)
  const inCharge = calculateRuleCharge(inRule, inTok)
  const outCharge = calculateRuleCharge(outRule, outTok)
  const upstreamMicro = inCharge.upstream_cost_micro + outCharge.upstream_cost_micro
  const markupMicro = inCharge.platform_markup_micro + outCharge.platform_markup_micro
  const totalMicro = upstreamMicro + markupMicro
  return {
    upstream_cost_micro: upstreamMicro,
    platform_markup_micro: markupMicro,
    platform_margin_micro: markupMicro,
    total_charge_micro: totalMicro,
    upstream_cost: upstreamMicro / CREDIT_MICRO,
    platform_margin: markupMicro / CREDIT_MICRO,
    total_charged: totalMicro / CREDIT_MICRO,
  }
}

export function settleTextBreakdown(model, usage) {
  const key = modelKeyFromId(model)
  const inRule = resolveRuleOrFallback('text', key, 'text_in', 'default', 'gpt-5.1', 0.000004)
  const outRule = resolveRuleOrFallback('text', key, 'text_out', 'default', 'gpt-5.1', 0.000024)
  const inTok = Math.max(0, Number(usage?.prompt_tokens) || 0)
  const outTok = Math.max(0, Number(usage?.completion_tokens) || 0)
  const inCharge = calculateRuleCharge(inRule, inTok)
  const outCharge = calculateRuleCharge(outRule, outTok)
  const upstreamMicro = inCharge.upstream_cost_micro + outCharge.upstream_cost_micro
  const markupMicro = inCharge.platform_markup_micro + outCharge.platform_markup_micro
  const totalMicro = upstreamMicro + markupMicro
  return {
    upstream_cost_micro: upstreamMicro,
    platform_markup_micro: markupMicro,
    platform_margin_micro: markupMicro,
    total_charge_micro: totalMicro,
    upstream_cost: upstreamMicro / CREDIT_MICRO,
    platform_margin: markupMicro / CREDIT_MICRO,
    total_charged: totalMicro / CREDIT_MICRO,
  }
}

export function estimateImageBreakdown(model, n = 1, specKey = 'default') {
  const key = modelKeyFromId(model)
  const rule = resolveRuleOrFallback('image', key, 'image', specKey, 'seedream-5-0-pro', 0.36)
  return calculateRuleCharge(rule, Math.max(1, Number(n) || 1))
}

export function estimateVideoBreakdown(model, seconds, res = '480p') {
  const key = modelKeyFromId(model)
  const spec = res === '720p' ? '720p' : res === '1080p' ? '1080p' : '480p'
  const rule = resolveRuleOrFallback('video', key, 'video_second', spec, 'seedance', 0.08)
  return calculateRuleCharge(rule, Math.max(1, Number(seconds) || 5))
}

export function estimateAudioBreakdown(model, chars = 1, specKey = 'default') {
  const key = modelKeyFromId(model)
  const count = Math.max(0, Number(chars) || 0)
  const charRule =
    lookupPriceRule('audio', key, 'audio_char', specKey) ||
    lookupPriceRule('audio', 'gpt-4o-mini-tts', 'audio_char', specKey)
  if (charRule) return calculateRuleCharge(charRule, count)
  const kcharRule =
    lookupPriceRule('audio', key, 'audio_kchar', specKey) ||
    lookupPriceRule('audio', 'gpt-4o-mini-tts', 'audio_kchar', specKey)
  if (kcharRule) return calculateRuleCharge(kcharRule, count / 1000)
  const fallback = resolveRuleOrFallback('audio', key, 'audio_char', specKey, 'gpt-4o-mini-tts', 0.00005)
  return calculateRuleCharge(fallback, count)
}

export function estimateMusicBreakdown(model = 'flowmusic', count = 1, specKey = 'default') {
  const key = modelKeyFromId(model) || 'flowmusic'
  const rule = resolveRuleOrFallback('audio', key, 'request', specKey, 'flowmusic', 0.2)
  return calculateRuleCharge(rule, Math.max(1, Number(count) || 1))
}

// ---------- 向后兼容的既有导出函数 ----------

export function estimateTextCredits(model, promptTokensEst, maxOutputTokens) {
  return estimateTextBreakdown(model, promptTokensEst, maxOutputTokens).total_charged
}

export function settleTextCredits(model, usage) {
  return settleTextBreakdown(model, usage).total_charged
}

export function estimateImageCredits(model, n = 1, specKey = 'default') {
  return estimateImageBreakdown(model, n, specKey).total_charged
}

export function estimateVideoCredits(model, seconds, res = '480p') {
  return estimateVideoBreakdown(model, seconds, res).total_charged
}

export function creditsToMicro(credits) {
  return microFromCredits(credits)
}

// ---------- 管理员费率 CRUD + 审计日志 + 实时试算 ----------

function validationError(message, status = 400) {
  return Object.assign(new Error(message), { status, kind: 'validation' })
}

function parseMicroInput(microVal, creditsVal, fieldName) {
  if (microVal !== undefined && microVal !== null && microVal !== '') {
    const n = Number(microVal)
    if (!Number.isFinite(n) || n < 0) throw validationError(`${fieldName} 不能为负数`)
    return Math.round(n)
  }
  if (creditsVal !== undefined && creditsVal !== null && creditsVal !== '') {
    const n = Number(creditsVal)
    if (!Number.isFinite(n) || n < 0) throw validationError(`${fieldName} 不能为负数`)
    return microFromCredits(n)
  }
  return null
}

function writeAuditLog(d, { ruleId, operatorUserId, action, before, after, reason }) {
  d.prepare(
    `INSERT INTO price_audit_logs (rule_id, operator_user_id, action, before_json, after_json, reason, created_at)
     VALUES (?, ?, ?, ?, ?, ?, datetime('now'))`,
  ).run(
    Number(ruleId),
    String(operatorUserId || 'system'),
    action,
    JSON.stringify(before || {}),
    JSON.stringify(after || {}),
    String(reason || ''),
  )
}

export function listPriceRules(filters = {}) {
  const all = loadRulesCache()
  return all.filter((r) => {
    if (filters.capability && r.capability !== filters.capability) return false
    if (filters.model_key && r.model_key !== filters.model_key) return false
    if (filters.metric && r.metric !== filters.metric) return false
    if (filters.enabled !== undefined && filters.enabled !== null && filters.enabled !== '') {
      const want = filters.enabled === true || filters.enabled === 'true' || filters.enabled === 1 || filters.enabled === '1'
      if (r.enabled !== want) return false
    }
    if (filters.keyword) {
      const kw = String(filters.keyword).trim().toLowerCase()
      if (kw && !r.model_key.toLowerCase().includes(kw) && !r.note.toLowerCase().includes(kw)) return false
    }
    return true
  })
}

export function getPriceRuleById(id) {
  const numId = Number(id)
  if (!Number.isInteger(numId) || numId <= 0) return null
  const row = getBillingDb().prepare('SELECT * FROM price_rules WHERE id = ?').get(numId)
  return row ? normalizeRuleRow(row) : null
}

export function createPriceRule(payload, operatorUserId = 'admin', reason = '') {
  const capability = String(payload?.capability || '').trim()
  const modelKey = String(payload?.model_key || '').trim()
  const metric = String(payload?.metric || '').trim()
  const specKey = String(payload?.spec_key || 'default').trim() || 'default'
  const markupMode = String(payload?.markup_mode || 'rate_add').trim()
  const markupRate = payload?.markup_rate !== undefined ? Number(payload.markup_rate) : 0
  const enabled = payload?.enabled === undefined ? 1 : payload.enabled ? 1 : 0
  const note = String(payload?.note || '').trim()

  if (!VALID_CAPABILITIES.has(capability)) throw validationError(`不支持的能力类型: ${capability}`)
  if (!modelKey) throw validationError('model_key 不能为空')
  if (!VALID_METRICS.has(metric)) throw validationError(`不支持的计费维度: ${metric}`)
  if (!VALID_MARKUP_MODES.has(markupMode)) throw validationError(`不支持的加价模式: ${markupMode}`)
  if (!Number.isFinite(markupRate) || markupRate < 0) throw validationError('markup_rate 不能为负数')

  const upstreamUnitMicro = parseMicroInput(
    payload?.upstream_unit_micro,
    payload?.upstream_unit_price ?? payload?.upstream_unit_credits,
    'upstream_unit_micro',
  )
  if (upstreamUnitMicro === null) throw validationError('缺少 upstream_unit_micro（或 upstream_unit_price）')

  const markupFixedMicro =
    parseMicroInput(
      payload?.markup_fixed_micro,
      payload?.markup_fixed ?? payload?.markup_fixed_credits,
      'markup_fixed_micro',
    ) ?? 0

  const created = withBillingTxn((d) => {
    const dup = d
      .prepare('SELECT id FROM price_rules WHERE capability = ? AND model_key = ? AND metric = ? AND spec_key = ?')
      .get(capability, modelKey, metric, specKey)
    if (dup) throw validationError('同能力/模型/维度/规格的计费规则已存在', 409)

    const info = d
      .prepare(
        `INSERT INTO price_rules
         (capability, model_key, metric, spec_key, upstream_unit_micro, markup_mode, markup_rate, markup_fixed_micro, enabled, note, updated_by, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))`,
      )
      .run(
        capability,
        modelKey,
        metric,
        specKey,
        upstreamUnitMicro,
        markupMode,
        markupRate,
        markupFixedMicro,
        enabled,
        note,
        String(operatorUserId || 'admin'),
      )
    const row = d.prepare('SELECT * FROM price_rules WHERE id = ?').get(Number(info.lastInsertRowid))
    const normalized = normalizeRuleRow(row)
    writeAuditLog(d, {
      ruleId: normalized.id,
      operatorUserId,
      action: 'create',
      before: {},
      after: normalized,
      reason: reason || payload?.reason || '',
    })
    return normalized
  })

  invalidatePriceRulesCache()
  return created
}

export function updatePriceRule(id, patch, operatorUserId = 'admin', reason = '') {
  const numId = Number(id)
  if (!Number.isInteger(numId) || numId <= 0) throw validationError('无效的规则 ID')

  const updated = withBillingTxn((d) => {
    const existingRow = d.prepare('SELECT * FROM price_rules WHERE id = ?').get(numId)
    if (!existingRow) throw validationError('计费规则不存在', 404)
    const before = normalizeRuleRow(existingRow)

    const nextCapability = patch?.capability !== undefined ? String(patch.capability).trim() : before.capability
    const nextModelKey = patch?.model_key !== undefined ? String(patch.model_key).trim() : before.model_key
    const nextMetric = patch?.metric !== undefined ? String(patch.metric).trim() : before.metric
    const nextSpecKey = patch?.spec_key !== undefined ? String(patch.spec_key).trim() || 'default' : before.spec_key
    const nextMarkupMode = patch?.markup_mode !== undefined ? String(patch.markup_mode).trim() : before.markup_mode
    const nextMarkupRate = patch?.markup_rate !== undefined ? Number(patch.markup_rate) : before.markup_rate
    const nextEnabled = patch?.enabled !== undefined ? (patch.enabled ? 1 : 0) : before.enabled ? 1 : 0
    const nextNote = patch?.note !== undefined ? String(patch.note).trim() : before.note

    if (!VALID_CAPABILITIES.has(nextCapability)) throw validationError(`不支持的能力类型: ${nextCapability}`)
    if (!nextModelKey) throw validationError('model_key 不能为空')
    if (!VALID_METRICS.has(nextMetric)) throw validationError(`不支持的计费维度: ${nextMetric}`)
    if (!VALID_MARKUP_MODES.has(nextMarkupMode)) throw validationError(`不支持的加价模式: ${nextMarkupMode}`)
    if (!Number.isFinite(nextMarkupRate) || nextMarkupRate < 0) throw validationError('markup_rate 不能为负数')

    const parsedUpstream = parseMicroInput(
      patch?.upstream_unit_micro,
      patch?.upstream_unit_price ?? patch?.upstream_unit_credits,
      'upstream_unit_micro',
    )
    const nextUpstreamUnitMicro = parsedUpstream !== null ? parsedUpstream : before.upstream_unit_micro

    const parsedFixed = parseMicroInput(
      patch?.markup_fixed_micro,
      patch?.markup_fixed ?? patch?.markup_fixed_credits,
      'markup_fixed_micro',
    )
    const nextMarkupFixedMicro = parsedFixed !== null ? parsedFixed : before.markup_fixed_micro

    d.prepare(
      `UPDATE price_rules
       SET capability = ?, model_key = ?, metric = ?, spec_key = ?,
           upstream_unit_micro = ?, markup_mode = ?, markup_rate = ?, markup_fixed_micro = ?,
           enabled = ?, note = ?, updated_by = ?, updated_at = datetime('now')
       WHERE id = ?`,
    ).run(
      nextCapability,
      nextModelKey,
      nextMetric,
      nextSpecKey,
      nextUpstreamUnitMicro,
      nextMarkupMode,
      nextMarkupRate,
      nextMarkupFixedMicro,
      nextEnabled,
      nextNote,
      String(operatorUserId || 'admin'),
      numId,
    )

    const afterRow = d.prepare('SELECT * FROM price_rules WHERE id = ?').get(numId)
    const after = normalizeRuleRow(afterRow)

    const isToggleOnly =
      patch?.enabled !== undefined &&
      Object.keys(patch).every((k) => k === 'enabled' || k === 'reason' || k === 'note')
    writeAuditLog(d, {
      ruleId: numId,
      operatorUserId,
      action: isToggleOnly ? 'toggle' : 'update',
      before,
      after,
      reason: reason || patch?.reason || '',
    })
    return after
  })

  invalidatePriceRulesCache()
  return updated
}

export function deletePriceRule(id, operatorUserId = 'admin', reason = '', opts = {}) {
  const numId = Number(id)
  if (!Number.isInteger(numId) || numId <= 0) throw validationError('无效的规则 ID')
  const hard = Boolean(opts?.hard)

  const result = withBillingTxn((d) => {
    const existingRow = d.prepare('SELECT * FROM price_rules WHERE id = ?').get(numId)
    if (!existingRow) throw validationError('计费规则不存在', 404)
    const before = normalizeRuleRow(existingRow)

    if (hard) {
      d.prepare('DELETE FROM price_rules WHERE id = ?').run(numId)
      writeAuditLog(d, {
        ruleId: numId,
        operatorUserId,
        action: 'delete',
        before,
        after: {},
        reason: reason || '',
      })
      return { deleted: true, hard: true, id: numId }
    }

    d.prepare("UPDATE price_rules SET enabled = 0, updated_by = ?, updated_at = datetime('now') WHERE id = ?").run(
      String(operatorUserId || 'admin'),
      numId,
    )
    const after = normalizeRuleRow(d.prepare('SELECT * FROM price_rules WHERE id = ?').get(numId))
    writeAuditLog(d, {
      ruleId: numId,
      operatorUserId,
      action: 'delete',
      before,
      after,
      reason: reason || '',
    })
    return { deleted: true, hard: false, id: numId, rule: after }
  })

  invalidatePriceRulesCache()
  return result
}

export function listPriceAuditLogs({ rule_id, limit = 50, offset = 0 } = {}) {
  const d = getBillingDb()
  const lim = Math.min(200, Math.max(1, Number(limit) || 50))
  const off = Math.max(0, Number(offset) || 0)
  const rows =
    rule_id !== undefined && rule_id !== null && rule_id !== ''
      ? d
          .prepare('SELECT * FROM price_audit_logs WHERE rule_id = ? ORDER BY id DESC LIMIT ? OFFSET ?')
          .all(Number(rule_id), lim, off)
      : d.prepare('SELECT * FROM price_audit_logs ORDER BY id DESC LIMIT ? OFFSET ?').all(lim, off)

  return rows.map((r) => ({
    id: Number(r.id),
    rule_id: Number(r.rule_id),
    operator_user_id: String(r.operator_user_id),
    action: String(r.action),
    before: safeJson(r.before_json),
    after: safeJson(r.after_json),
    reason: String(r.reason || ''),
    created_at: String(r.created_at),
  }))
}

/**
 * 实时试算：支持按已存规则试算，或传入未保存的 rule_override 进行所见即所得试算。
 * 返回上游成本（upstream_cost）、平台毛利（platform_margin）、用户实付（total_charged）及 micro 整数值。
 */
export function simulatePrice(input = {}) {
  const capability = String(input.capability || '').trim()
  const modelKey = String(input.model_key || input.model || '').trim()
  const specKey = String(input.spec_key || 'default').trim() || 'default'

  // 文本双维度试算（prompt_tokens + completion_tokens）
  if (
    (capability === 'text' || (!input.metric && (input.prompt_tokens !== undefined || input.completion_tokens !== undefined))) &&
    !input.metric
  ) {
    const promptTokens = Math.max(0, Number(input.prompt_tokens) || 0)
    const completionTokens = Math.max(0, Number(input.completion_tokens) || 0)
    const inRule =
      input.in_rule_override ||
      lookupPriceRule('text', modelKeyFromId(modelKey) || modelKey, 'text_in', specKey) ||
      lookupPriceRule('text', modelKey, 'text_in', specKey)
    const outRule =
      input.out_rule_override ||
      lookupPriceRule('text', modelKeyFromId(modelKey) || modelKey, 'text_out', specKey) ||
      lookupPriceRule('text', modelKey, 'text_out', specKey)

    const inCalc = inRule ? calculateRuleCharge(inRule, promptTokens) : calculateRuleCharge({ upstream_unit_micro: 0 }, 0)
    const outCalc = outRule ? calculateRuleCharge(outRule, completionTokens) : calculateRuleCharge({ upstream_unit_micro: 0 }, 0)

    const upstreamMicro = inCalc.upstream_cost_micro + outCalc.upstream_cost_micro
    const markupMicro = inCalc.platform_markup_micro + outCalc.platform_markup_micro
    const totalMicro = upstreamMicro + markupMicro

    return {
      capability: 'text',
      model_key: modelKey,
      spec_key: specKey,
      prompt_tokens: promptTokens,
      completion_tokens: completionTokens,
      upstream_cost_micro: upstreamMicro,
      platform_markup_micro: markupMicro,
      platform_margin_micro: markupMicro,
      total_charge_micro: totalMicro,
      upstream_cost: upstreamMicro / CREDIT_MICRO,
      platform_margin: markupMicro / CREDIT_MICRO,
      total_charged: totalMicro / CREDIT_MICRO,
      breakdown: { input: inCalc, output: outCalc },
    }
  }

  // 单维度试算
  const metric = String(input.metric || (capability === 'image' ? 'image' : capability === 'video' ? 'video_second' : capability === 'audio' ? 'audio_char' : 'request'))
  const cap = capability || capabilityForMetric(metric)
  const qty = Math.max(0, Number(input.qty ?? 1) || 0)

  let rule = null
  if (input.rule_override && typeof input.rule_override === 'object') {
    const ov = input.rule_override
    const upstreamUnitMicro =
      parseMicroInput(ov.upstream_unit_micro, ov.upstream_unit_price ?? ov.upstream_unit_credits, 'upstream_unit_micro') ?? 0
    const markupFixedMicro =
      parseMicroInput(ov.markup_fixed_micro, ov.markup_fixed ?? ov.markup_fixed_credits, 'markup_fixed_micro') ?? 0
    rule = {
      upstream_unit_micro: upstreamUnitMicro,
      markup_mode: VALID_MARKUP_MODES.has(ov.markup_mode) ? ov.markup_mode : 'rate_add',
      markup_rate: Math.max(0, Number(ov.markup_rate) || 0),
      markup_fixed_micro: markupFixedMicro,
    }
  } else {
    rule =
      lookupPriceRule(cap, modelKey, metric, specKey) ||
      lookupPriceRule(cap, modelKeyFromId(modelKey), metric, specKey)
    if (!rule) throw validationError(`未找到匹配的计费规则: ${cap}/${modelKey}/${metric}/${specKey}`, 404)
  }

  const calc = calculateRuleCharge(rule, qty)
  return {
    capability: cap,
    model_key: modelKey,
    metric,
    spec_key: specKey,
    qty,
    rule_id: rule.id ?? null,
    markup_mode: rule.markup_mode,
    ...calc,
    credits_preview: creditsFromMicro(calc.total_charge_micro),
  }
}

function safeJson(s) {
  try {
    return JSON.parse(String(s || '{}'))
  } catch {
    return {}
  }
}
