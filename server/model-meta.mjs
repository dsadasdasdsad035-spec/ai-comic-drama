/**
 * 统一标准化模型与渠道元数据（纯函数 + 计费价目表内存缓存只读联动）。
 *
 * 供 GET /api/settings（含普通会员脱敏只读视图）、GET /api/models、
 * GET /api/bots/options 及视觉候选列表共用，保证各入口返回一致的渠道、能力与实时费率字段，
 * 且绝不携带任何明文 apiKey / secret。
 */
import { isBillingDbOpen } from './billing/db.mjs'
import { microFromCredits } from './billing/constants.mjs'
import {
  FALLBACK_MARKUP_RATE,
  RECOMMENDED_MARKUP_RATE,
  SEED_ROWS,
  calculateRuleCharge,
  estimateImageBreakdown,
  listPriceRules,
  modelKeyFromId,
  normalizeProviderKind,
  seedPriceCatalogIfEmpty,
} from './billing/price-catalog.mjs'
import { IMAGE_RESOLUTIONS, arkModelMinResolution } from './image-resolution.mjs'

/** 渠道 kind -> 友好中文显示名兜底映射 */
export const PROVIDER_KIND_LABELS = Object.freeze({
  apimart: 'APIMart (apib.ai)',
  ark: '火山方舟',
  'ark-plan': '火山方舟 Agent Plan',
  openai: 'OpenAI 兼容',
  minimax: 'MiniMax',
  elevenlabs: 'ElevenLabs',
  'volc-tts': '火山语音',
  deepseek: 'DeepSeek',
  anthropic: 'Anthropic',
  gemini: 'Google Gemini',
  google: 'Google Gemini',
})

const KNOWN_PROVIDER_KINDS = new Set([
  'apimart',
  'ark',
  'ark-plan',
  'openai',
  'minimax',
  'elevenlabs',
  'volc-tts',
])

const LOCAL_FREE_PROVIDER_KINDS = new Set([
  'local',
  'macos-say',
  'say',
  'edge-tts',
  'ollama',
  'lmstudio',
  'free',
  'none',
])

const PERSISTABLE_CAPS = new Set([
  'text',
  'textPro',
  'vision',
  'videoVision',
  'image',
  'view',
  'video',
  'videoRef',
  'audio',
  'music',
])

let fallbackSeedRulesCache = null

function getFallbackSeedRules() {
  if (fallbackSeedRulesCache) return fallbackSeedRulesCache
  fallbackSeedRulesCache = SEED_ROWS.map((r) => ({
    provider_kind: normalizeProviderKind(r.provider_kind ?? r.providerKind, '*'),
    capability: String(r.capability || 'text'),
    model_key: String(r.model_key || '*'),
    metric: String(r.metric || 'request'),
    spec_key: String(r.spec_key || 'default') || 'default',
    upstream_unit_micro: microFromCredits(r.credits_per_unit),
    markup_mode: r.markup_mode || 'rate_add',
    markup_rate: r.markup_rate ?? (r.model_key === '*' ? FALLBACK_MARKUP_RATE : RECOMMENDED_MARKUP_RATE),
    markup_fixed_micro: 0,
    enabled: true,
  }))
  return fallbackSeedRulesCache
}

/** 复用 price-catalog.mjs 内存缓存获取启用规则；账本未打开或异常时静默降级至 SEED_ROWS */
function getEnabledPriceRulesSafe() {
  try {
    if (isBillingDbOpen()) {
      seedPriceCatalogIfEmpty()
      const live = listPriceRules({ enabled: true })
      if (Array.isArray(live) && live.length > 0) return live
    }
  } catch {
    /* 单次读取异常时静默降级至内置种子规则 */
  }
  return getFallbackSeedRules()
}

function buildCandidateModelKeys(model) {
  const out = []
  const push = (v) => {
    const s = String(v || '').trim().toLowerCase()
    if (!s || s === '*' || out.includes(s)) return
    out.push(s)
  }
  const rawModel = String(model?.model || '').trim()
  if (rawModel) {
    push(rawModel)
    const slug = rawModel.toLowerCase().split('/').pop().split(':')[0]
    push(slug)
    push(modelKeyFromId(rawModel))
  }
  const rawKey = String(model?.key || '').trim()
  if (rawKey) {
    push(rawKey)
    push(modelKeyFromId(rawKey))
  }
  return out
}

/**
 * 严格按 price-catalog.mjs 的 4 级优先级匹配费率规则（每级内先精确 spec_key 再回退 'default'）：
 * 1. 精确 provider_kind + 精确 model_key
 * 2. 精确 provider_kind + 通配符 '*'
 * 3. 通用 '*' + 精确 model_key
 * 4. 通用 '*' + 通配符 '*'
 */
function matchRule4Level(rules, capability, modelKeys, metrics, specKey, providerKind) {
  const cap = String(capability || '')
  const sk = String(specKey || 'default') || 'default'
  const pk = normalizeProviderKind(providerKind, '*')
  const capRules = rules.filter((r) => r && r.enabled !== false && r.capability === cap)
  if (!capRules.length) return null

  const findMatch = (tierPk, tierMk) => {
    for (const metric of metrics) {
      const exact = capRules.find(
        (r) =>
          r.provider_kind === tierPk &&
          r.model_key === tierMk &&
          r.metric === metric &&
          r.spec_key === sk,
      )
      if (exact) return exact
      if (sk !== 'default') {
        const def = capRules.find(
          (r) =>
            r.provider_kind === tierPk &&
            r.model_key === tierMk &&
            r.metric === metric &&
            r.spec_key === 'default',
        )
        if (def) return def
      }
    }
    return null
  }

  if (pk !== '*') {
    for (const mk of modelKeys) {
      const hit = findMatch(pk, mk)
      if (hit) return hit
    }
    const hitPkWildcard = findMatch(pk, '*')
    if (hitPkWildcard) return hitPkWildcard
  }

  for (const mk of modelKeys) {
    const hit = findMatch('*', mk)
    if (hit) return hit
  }

  return findMatch('*', '*')
}

function formatCreditsAmount(value) {
  const n = Number(value)
  if (!Number.isFinite(n) || n <= 0) return '0'
  if (n >= 100) return String(Math.round(n * 10) / 10)
  if (n >= 0.1) return n.toFixed(2)
  if (n >= 0.01) {
    const s = n.toFixed(3)
    return s.endsWith('0') ? s.slice(0, -1) : s
  }
  if (n >= 0.001) {
    return n.toFixed(4).replace(/0+$/, '').replace(/\.$/, '')
  }
  return n.toFixed(6).replace(/0+$/, '').replace(/\.$/, '')
}

function describeCapPricingTarget(cap, musicOnly) {
  switch (cap) {
    case 'text':
    case 'textPro':
      return { billingCap: 'text', metrics: ['text_out', 'text_in'], specKey: 'default', unit: '1K tok' }
    case 'vision':
    case 'videoVision':
      return { billingCap: 'vision', fallbackCap: 'text', metrics: ['text_out', 'text_in'], specKey: 'default', unit: '1K tok' }
    case 'image':
    case 'view':
      return { billingCap: 'image', metrics: ['image'], specKey: 'default', unit: '张' }
    case 'video':
      return { billingCap: 'video', metrics: ['video_second'], specKey: '720p', unit: '秒' }
    case 'videoRef':
      return { billingCap: 'video', metrics: ['video_second'], specKey: '720p-ref', fallbackSpecKey: '720p', unit: '秒' }
    case 'music':
      return { billingCap: 'audio', metrics: ['request'], specKey: 'default', unit: '首' }
    case 'voice':
      return { billingCap: 'audio', metrics: ['audio_char', 'audio_kchar'], specKey: 'default', unit: '千字' }
    case 'audio':
      return musicOnly
        ? { billingCap: 'audio', metrics: ['request'], specKey: 'default', unit: '首' }
        : { billingCap: 'audio', metrics: ['audio_char', 'audio_kchar'], specKey: 'default', unit: '千字' }
    default:
      return null
  }
}

function resolveCapPricingEntry(cap, { modelKeys, musicOnly, providerKind, billingMode, rules }) {
  const target = describeCapPricingTarget(cap, musicOnly)
  if (!target) return null
  const pk = normalizeProviderKind(providerKind, '*')

  if (billingMode === 'free') {
    return {
      label: '免费',
      unitPriceCredits: 0,
      unit: target.unit,
      billingMode: 'free',
      providerKind: pk,
    }
  }

  let rule = matchRule4Level(rules, target.billingCap, modelKeys, target.metrics, target.specKey, pk)
  // 对音乐主能力：若存在精确 action 'music' 规则（如 suno 的 music=$0.05 区别于 default=$0.068），优先作为主单价展示
  if (musicOnly && target.billingCap === 'audio' && target.metrics.includes('request')) {
    const exactMusic = rules.find(
      (r) =>
        r &&
        r.enabled !== false &&
        r.capability === 'audio' &&
        (r.provider_kind === pk || r.provider_kind === '*') &&
        modelKeys.includes(r.model_key) &&
        r.metric === 'request' &&
        r.spec_key === 'music',
    )
    if (exactMusic) rule = exactMusic
  }
  if (!rule && target.fallbackSpecKey) {
    rule = matchRule4Level(rules, target.billingCap, modelKeys, target.metrics, target.fallbackSpecKey, pk)
  }
  if (!rule && target.fallbackCap) {
    rule = matchRule4Level(rules, target.fallbackCap, modelKeys, target.metrics, target.specKey, pk)
  }

  if (!rule) {
    return {
      label: billingMode === 'byok' ? 'BYOK' : '按实扣计费',
      unitPriceCredits: 0,
      unit: target.unit,
      billingMode,
      providerKind: pk,
    }
  }

  const qty =
    rule.metric === 'text_out' || rule.metric === 'text_in' || rule.metric === 'audio_char'
      ? 1000
      : 1
  const charge = calculateRuleCharge(rule, qty)
  const unitPriceCredits = Math.round(charge.total_charged * 1_000_000) / 1_000_000
  const baseLabel = `${formatCreditsAmount(unitPriceCredits)} 积分/${target.unit}`
  const label = billingMode === 'byok' ? `BYOK · ${baseLabel}` : baseLabel

  let bySpec
  let supportedSpecs
  let defaultSpec
  if (target.billingCap === 'image') {
    bySpec = {}
    const exactSpecs = []
    const findExactImageSpecRule = (sp) => {
      if (pk !== '*') {
        for (const mk of modelKeys) {
          const hit = rules.find(
            (r) =>
              r &&
              r.enabled !== false &&
              r.capability === 'image' &&
              r.provider_kind === pk &&
              r.model_key === mk &&
              target.metrics.includes(r.metric) &&
              r.spec_key === sp,
          )
          if (hit) return hit
        }
      }
      for (const mk of modelKeys) {
        const hit = rules.find(
          (r) =>
            r &&
            r.enabled !== false &&
            r.capability === 'image' &&
            r.provider_kind === '*' &&
            r.model_key === mk &&
            target.metrics.includes(r.metric) &&
            r.spec_key === sp,
        )
        if (hit) return hit
      }
      return null
    }

    for (const sp of IMAGE_RESOLUTIONS) {
      const exactRule = findExactImageSpecRule(sp)
      if (exactRule) {
        const spCharge = calculateRuleCharge(exactRule, 1)
        bySpec[sp] = Math.round(spCharge.total_charged * 1_000_000) / 1_000_000
        exactSpecs.push(sp)
      }
    }

    if (exactSpecs.length > 0) {
      // Ark Seedream 4.5 强制要求 >= 2K，过滤掉 1K 避免前端选 1K 后被后端夹取
      const minRes = pk === 'ark' || pk === 'ark-plan' ? arkModelMinResolution(modelKeys[0] || '') : '1K'
      if (minRes === '2K') {
        delete bySpec['1K']
        supportedSpecs = exactSpecs.filter((sp) => sp !== '1K')
      } else {
        supportedSpecs = exactSpecs
      }
      // Ark 渠道若仅配了 1K/2K 也支持通过动态像素出图；保持已精确匹配档位
      if (supportedSpecs.length > 0) {
        const matchedDef = supportedSpecs.find(
          (sp) => Math.abs((bySpec[sp] ?? -1) - unitPriceCredits) < 1e-6,
        )
        defaultSpec = matchedDef || supportedSpecs[0]
      }
    } else if (pk === 'ark' || pk === 'ark-plan') {
      // Ark 渠道支持按像素动态请求 1K/2K/4K（Seedream 4.5 最低 2K）
      const minRes = arkModelMinResolution(modelKeys[0] || '')
      const arkSpecs = minRes === '2K' ? ['2K', '4K'] : ['1K', '2K', '4K']
      supportedSpecs = arkSpecs
      for (const sp of arkSpecs) {
        try {
          if (isBillingDbOpen()) {
            const est = estimateImageBreakdown(modelKeys[0] || '', 1, sp, { providerKind: pk })
            bySpec[sp] = Math.round(est.total_charged * 1_000_000) / 1_000_000
          } else {
            const spRule = matchRule4Level(rules, 'image', ['*'], target.metrics, sp, pk) || rule
            if (spRule) {
              const spCharge = calculateRuleCharge(spRule, 1)
              bySpec[sp] = Math.round(spCharge.total_charged * 1_000_000) / 1_000_000
            }
          }
        } catch {
          /* ignore */
        }
      }
      defaultSpec = arkSpecs[0]
    }

    if (Object.keys(bySpec).length === 0) bySpec = undefined
    if (Array.isArray(supportedSpecs) && supportedSpecs.length === 0) supportedSpecs = undefined
  } else if (target.billingCap === 'video') {
    bySpec = {}
    for (const sp of ['480p', '720p', '1080p', '4k', '480p-ref', '720p-ref', '1080p-ref', '4k-ref']) {
      // 对 -ref 规格只采精确命中（不把普通 default 回退错当成 -ref 专属价）
      if (sp.endsWith('-ref')) {
        const exactRef = rules.find(
          (r) =>
            r.enabled &&
            r.capability === 'video' &&
            (r.provider_kind === pk || r.provider_kind === '*') &&
            modelKeys.includes(r.model_key) &&
            target.metrics.includes(r.metric) &&
            r.spec_key === sp,
        )
        if (exactRef) {
          const spCharge = calculateRuleCharge(exactRef, 1)
          bySpec[sp] = Math.round(spCharge.total_charged * 1_000_000) / 1_000_000
        }
        continue
      }
      const spRule = matchRule4Level(rules, 'video', modelKeys, target.metrics, sp, pk)
      if (spRule) {
        const spCharge = calculateRuleCharge(spRule, 1)
        bySpec[sp] = Math.round(spCharge.total_charged * 1_000_000) / 1_000_000
      }
    }
    if (Object.keys(bySpec).length === 0) bySpec = undefined
  } else if (musicOnly && target.billingCap === 'audio' && target.metrics.includes('request')) {
    bySpec = {}
    for (const sp of ['default', 'music', 'sounds', 'lyrics', 'extend', 'cover', 'stems']) {
      const exactAct =
        rules.find(
          (r) =>
            r &&
            r.enabled !== false &&
            r.capability === 'audio' &&
            r.provider_kind === pk &&
            modelKeys.includes(r.model_key) &&
            r.metric === 'request' &&
            r.spec_key === sp,
        ) ||
        rules.find(
          (r) =>
            r &&
            r.enabled !== false &&
            r.capability === 'audio' &&
            r.provider_kind === '*' &&
            modelKeys.includes(r.model_key) &&
            r.metric === 'request' &&
            r.spec_key === sp,
        )
      if (exactAct) {
        const spCharge = calculateRuleCharge(exactAct, 1)
        bySpec[sp] = Math.round(spCharge.total_charged * 1_000_000) / 1_000_000
      }
    }
    if (Object.keys(bySpec).length === 0) bySpec = undefined
  }

  return {
    label,
    unitPriceCredits,
    unit: target.unit,
    billingMode,
    providerKind: pk,
    ...(bySpec ? { bySpec } : {}),
    ...(supportedSpecs ? { supportedSpecs } : {}),
    ...(defaultSpec ? { defaultSpec } : {}),
  }
}

/** 推断单条模型的计费模式：'free'（本地免费）| 'byok'（自填 Key）| 'platform'（平台托管） */
export function resolveModelBillingMode(model, provider, opts = {}) {
  const explicit = String(opts?.billingMode || '').trim().toLowerCase()
  if (explicit) return explicit
  const pk = normalizeProviderKind(opts?.providerKind || resolveProviderKind(provider, model?.provider), '')
  if (
    opts?.isLocalFree === true ||
    provider?.local === true ||
    provider?.isFree === true ||
    provider?.free === true ||
    (pk && LOCAL_FREE_PROVIDER_KINDS.has(pk))
  ) {
    return 'free'
  }
  if (opts?.isByok === true || Boolean(String(provider?.apiKey || '').trim())) {
    return 'byok'
  }
  return 'platform'
}

/**
 * 联动 price-catalog.mjs 4 级匹配计算单条模型的标准化费率（主费率 pricing 与分能力 pricingByCap）。
 * 单条异常时静默降级为 null，不拖垮设置/模型接口。
 */
export function resolveModelPricing(model, provider, opts = {}) {
  try {
    if (!model || typeof model !== 'object') return null
    const providerKind = normalizeProviderKind(
      opts?.providerKind || resolveProviderKind(provider, model?.provider),
      '*',
    )
    const caps = Array.isArray(opts?.caps) ? opts.caps : normalizeStandardModelCaps(model)
    if (!caps.length) return null

    const billingMode = resolveModelBillingMode(model, provider, { ...opts, providerKind })
    const musicOnly = isMusicOnlyModel(model)
    const modelKeys = buildCandidateModelKeys(model)
    const rules = Array.isArray(opts?.priceRules) ? opts.priceRules : getEnabledPriceRulesSafe()

    const pricingByCap = {}
    for (const cap of caps) {
      try {
        const entry = resolveCapPricingEntry(cap, {
          modelKeys,
          musicOnly,
          providerKind,
          billingMode,
          rules,
        })
        if (entry) pricingByCap[cap] = entry
      } catch {
        /* 单个能力解析失败不影响其它能力 */
      }
    }

    const capKeys = Object.keys(pricingByCap)
    if (!capKeys.length) return null

    const declaredCap = String(model.cap || '').trim()
    let primaryCap = capKeys[0]
    if (musicOnly && pricingByCap.music) {
      primaryCap = 'music'
    } else if (declaredCap === 'audio' && pricingByCap.voice) {
      primaryCap = 'voice'
    } else if (declaredCap && pricingByCap[declaredCap]) {
      primaryCap = declaredCap
    }

    const pricing = { ...pricingByCap[primaryCap] }
    return { pricing, pricingByCap }
  } catch {
    return null
  }
}

/** 是否为纯音乐生成模型（如 Flow Music / Suno AI Music），避免误标为 voice 配音能力 */
export function isMusicOnlyModel(model) {
  if (!model || typeof model !== 'object') return false
  return (
    Boolean(model.features?.music) ||
    /^(?:flow[-_ ]?music|suno|ai[-_ ]?music)(?:[-_. ]v?6(?:\.1|-1)?(?:[-_. ](?:wild|mini))?)?$/i.test(
      String(model.model || '').trim(),
    )
  )
}

/** 推断渠道协议 kind（优先取 provider.kind，缺失时按 providerId 推断） */
export function resolveProviderKind(provider, fallbackProviderId = '') {
  const explicit = String(provider?.kind || '').trim()
  if (explicit) return explicit
  const pid = String(provider?.id || fallbackProviderId || '').trim().toLowerCase()
  if (KNOWN_PROVIDER_KINDS.has(pid)) return pid
  if (pid === 'deepseek') return 'openai'
  return pid || 'openai'
}

/** 渠道友好显示名：优先 provider.name，再取 provider.label，缺失时按 kind 映射友好中文名 */
export function resolveProviderLabel(provider, fallbackProviderId = '') {
  const byName = String(provider?.name || '').trim()
  if (byName) return byName
  const byLabel = String(provider?.label || '').trim()
  if (byLabel) return byLabel
  const kind = resolveProviderKind(provider, fallbackProviderId)
  if (PROVIDER_KIND_LABELS[kind]) return PROVIDER_KIND_LABELS[kind]
  const pid = String(provider?.id || fallbackProviderId || '').trim()
  return pid || kind || '未知渠道'
}

/** 渠道是否处于启用状态（默认启用；显式 enabled=false 或 disabled=true 视为禁用） */
export function isProviderEnabled(provider) {
  if (!provider || typeof provider !== 'object') return false
  if (provider.enabled === false) return false
  if (provider.disabled === true) return false
  return true
}

/**
 * 标准化能力数组：
 * - 覆盖 "text" | "textPro" | "image" | "view" | "video" | "voice" | "vision" | "videoVision"
 * - 保留原有 "audio" / "music" / "videoRef" 向下兼容既有 modelHasCap 路由判定
 */
export function normalizeStandardModelCaps(model) {
  if (!model || typeof model !== 'object') return []
  const out = []
  const push = (cap) => {
    const v = String(cap || '').trim()
    if (!v || out.includes(v)) return
    out.push(v)
  }

  const rawCaps = Array.isArray(model.caps) && model.caps.length > 0 ? model.caps : model.cap ? [model.cap] : []
  for (const c of rawCaps) push(c)

  if (model.features?.vision === true) push('vision')
  if (model.features?.videoInput === true) push('videoVision')
  if (model.supportsVideoRef === true || model.features?.videoRef === true) push('videoRef')

  const musicOnly = isMusicOnlyModel(model)
  if (musicOnly) {
    push('music')
  } else if (out.includes('audio') || out.includes('voice')) {
    push('audio')
    push('voice')
  }

  return out
}

/**
 * 计算单条模型的标准化元数据字段（只读派生，零密钥）。
 */
export function buildStandardModelMeta(model, provider, opts = {}) {
  const fallbackPid = String(model?.provider || '').trim()
  const providerId = String(provider?.id || fallbackPid).trim()
  const providerKind = resolveProviderKind(provider, fallbackPid)
  const providerLabel = resolveProviderLabel(provider, fallbackPid)
  const caps = normalizeStandardModelCaps(model)
  const runnable = opts.isRunnable !== undefined ? Boolean(opts.isRunnable) : model?.runtime !== 'catalog-only'
  const enabled = isProviderEnabled(provider)
  const hasAccess = Boolean(opts.hasCredential || opts.isRemoteHosted || opts.isLocalFree)
  const isAvailable = Boolean(runnable && enabled && hasAccess)
  let pricing
  let pricingByCap
  try {
    const resolved = resolveModelPricing(model, provider, {
      ...opts,
      providerKind,
      caps,
    })
    if (resolved) {
      pricing = resolved.pricing
      pricingByCap = resolved.pricingByCap
    }
  } catch {
    /* 单条模型费率解析异常时静默降级，不拖垮接口 */
  }
  return {
    providerId,
    providerLabel,
    providerKind,
    caps,
    isAvailable,
    ...(pricing ? { pricing } : {}),
    ...(pricingByCap ? { pricingByCap } : {}),
  }
}

/**
 * 写库前剥离响应期派生字段，并把 standardized caps 中的 'voice' 别名归并回 'audio'，
 * 避免 GET -> PUT 往返把派生字段写进 SQLite 或破坏旧能力枚举。
 */
export function stripDerivedModelMeta(model) {
  if (!model || typeof model !== 'object') return model
  const {
    providerId: _providerId,
    providerLabel: _providerLabel,
    providerKind: _providerKind,
    isAvailable: _isAvailable,
    pricing: _pricing,
    pricingByCap: _pricingByCap,
    catalogSynced: _catalogSynced,
    ...rest
  } = model
  if (Array.isArray(rest.caps)) {
    const mapped = []
    for (const raw of rest.caps) {
      const c = raw === 'voice' ? 'audio' : raw
      if (PERSISTABLE_CAPS.has(c) && !mapped.includes(c)) mapped.push(c)
    }
    if (mapped.length > 0) rest.caps = mapped
    else delete rest.caps
  }
  return rest
}
