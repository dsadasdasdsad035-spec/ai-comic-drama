/**
 * 统一标准化模型与渠道元数据（纯函数层）。
 *
 * 供 GET /api/settings（含普通会员脱敏只读视图）、GET /api/models、
 * GET /api/bots/options 及视觉候选列表共用，保证各入口返回一致的渠道与能力字段，
 * 且绝不携带任何明文 apiKey / secret。
 */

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

/** 是否为纯音乐生成模型（如 Flow Music），避免误标为 voice 配音能力 */
export function isMusicOnlyModel(model) {
  if (!model || typeof model !== 'object') return false
  return Boolean(model.features?.music) || /^flowmusic$/i.test(String(model.model || '').trim())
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
  return {
    providerId,
    providerLabel,
    providerKind,
    caps,
    isAvailable,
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
