import type { AppSettings, Cap, ModelEntry, ModelPricingMeta } from './api'

/** 积分与人民币参考换算（10 积分 = ¥7.00，与后端 server/billing/constants.mjs 保持一致） */
export const CREDITS_PER_CNY_TEN = 7
export const CNY_PER_CREDIT = 0.7

export type VideoResolution = '480p' | '720p' | '1080p' | '4k'
export type ImageResolution = '1K' | '2K' | '4K'
export const IMAGE_RESOLUTIONS: readonly ImageResolution[] = ['1K', '2K', '4K'] as const

const IMAGE_RES_RANK: Record<ImageResolution, number> = {
  '1K': 1,
  '2K': 2,
  '4K': 3,
}

export function normalizeFrontendImageResolution(
  raw: unknown,
  fallback: ImageResolution = '1K',
): ImageResolution {
  const s = String(raw ?? '').trim().toUpperCase()
  if (s === '1K' || s === '2K' || s === '4K') return s
  return fallback
}

export function coerceImageResolution(
  value: ImageResolution,
  supportedSpecs: readonly ImageResolution[],
  preferredDefault?: ImageResolution,
): ImageResolution {
  if (!supportedSpecs.length) return value
  if (supportedSpecs.includes(value)) return value
  const wantRank = IMAGE_RES_RANK[value]
  // 优先向不高于目标档位的最高支持档降级（如 4K -> 2K），否则取最低支持档（如 1K -> 2K）
  const lower = supportedSpecs.filter((sp) => IMAGE_RES_RANK[sp] <= wantRank)
  if (lower.length) return lower[lower.length - 1]
  if (preferredDefault && supportedSpecs.includes(preferredDefault)) return preferredDefault
  return supportedSpecs[0]
}

/**
 * 兼容旧设置的估价结构（单位已统一为平台积分 Credits；实际估算优先从后端 pricingByCap 读取）。
 */
export type Pricing = {
  /** 每张图（兜底）积分 */
  image: number
  /** 视频每秒（兜底）积分 */
  video480: number
  video720: number
  video1080?: number
  /** 配音每次（兜底）积分 */
  audio: number
}

/** 与后端 price-catalog.mjs 默认通配符（+25% 保底）对齐的兜底积分基准，不再使用旧人民币写死值 */
export const DEFAULT_PRICING: Pricing = {
  image: 0.45,
  video480: 0.625,
  video720: 1.25,
  video1080: 2.8125,
  audio: 0,
}

export type CreditEstimate = {
  /** 估算消耗积分（platform 模式下为平台积分，free 模式下为 0） */
  credits: number
  /** 单单位积分（每张 / 每秒 / 每千字） */
  unitCredits: number
  /** 计费模式：platform | byok | free */
  billingMode: 'platform' | 'byok' | 'free'
  /** 是否来自后端真实下发的 pricingByCap / pricing */
  fromBackend: boolean
  /** 展示用简短文案（如 "20.28 积分"、"免费"、"BYOK"） */
  label: string
}

/** 格式化积分数值：极小额保留 4 位，常规保留 2 位，整数去掉尾随 0 */
export function formatCreditNumber(v: number): string {
  if (!Number.isFinite(v) || v <= 0) return '0'
  if (v < 0.0001) return '<0.0001'
  if (v < 0.01) return Number(v.toFixed(4)).toString()
  if (v < 1) return Number(v.toFixed(3)).toString()
  return Number(v.toFixed(2)).toString()
}

/** 展示用：保留原有导出名，语义统一为积分数值格式化 */
export function money(v: number): string {
  return formatCreditNumber(v)
}

/** 根据当前选择与设置解析对应的 ModelEntry */
export function resolveActiveModelEntry(
  settings: AppSettings | null | undefined,
  cap: Cap,
  pickedKey?: string,
  fallbackCaps: Cap[] = [],
): ModelEntry | undefined {
  const models = settings?.models
  if (!Array.isArray(models) || models.length === 0) return undefined
  const wantKey = String(pickedKey || settings?.defaults?.[cap] || '').trim()
  if (wantKey) {
    const exact = models.find((m) => m.key === wantKey || m.model === wantKey)
    if (exact) return exact
  }
  const capsToTry: Cap[] = [cap, ...fallbackCaps]
  for (const c of capsToTry) {
    const defKey = String(settings?.defaults?.[c] || '').trim()
    if (defKey) {
      const defHit = models.find((m) => m.key === defKey)
      if (defHit) return defHit
    }
    const firstAvailable = models.find(
      (m) =>
        m.isAvailable !== false &&
        (m.cap === c || (Array.isArray(m.caps) && m.caps.includes(c))),
    )
    if (firstAvailable) return firstAvailable
  }
  return undefined
}

function readModelCapPricing(model: ModelEntry | undefined, capCandidates: string[]): ModelPricingMeta | undefined {
  if (!model) return undefined
  const byCap = model.pricingByCap
  if (byCap && typeof byCap === 'object') {
    for (const key of capCandidates) {
      const hit = byCap[key]
      if (hit && (hit.billingMode === 'free' || Number(hit.unitPriceCredits) >= 0)) {
        return hit
      }
    }
    if (model.cap && byCap[model.cap]) return byCap[model.cap]
  }
  return model.pricing
}

function formatEstimateLabel(
  credits: number,
  billingMode: 'platform' | 'byok' | 'free',
  suffix = '',
): string {
  if (billingMode === 'free') return '免费'
  if (billingMode === 'byok') {
    return credits > 0 ? `BYOK · 约 ${formatCreditNumber(credits)} 积分${suffix}` : 'BYOK'
  }
  if (credits <= 0) return '按实扣计费'
  return `${formatCreditNumber(credits)} 积分${suffix}`
}

export type ImageModelSpecsInfo = {
  model: ModelEntry | undefined
  meta: ModelPricingMeta | undefined
  supportedSpecs: ImageResolution[]
  hasExplicitSpecs: boolean
  defaultSpec: ImageResolution
  bySpec: Partial<Record<ImageResolution, number>>
  billingMode: 'platform' | 'byok' | 'free'
}

/**
 * 解析当前生图模型支持的 1K / 2K / 4K 规格清单与各档积分单价（与后端 pricingByCap 对齐）。
 */
export function resolveImageModelSpecs(
  settings: AppSettings | null | undefined,
  opts?: { modelKey?: string; cap?: 'image' | 'view'; fallbackPricing?: Pricing },
): ImageModelSpecsInfo {
  const cap = opts?.cap || 'image'
  const model = resolveActiveModelEntry(
    settings,
    cap,
    opts?.modelKey,
    cap === 'view' ? ['image'] : ['view'],
  )
  const meta = readModelCapPricing(model, cap === 'view' ? ['view', 'image'] : ['image', 'view'])
  const billingMode = (meta?.billingMode === 'free' || meta?.billingMode === 'byok'
    ? meta.billingMode
    : 'platform') as 'platform' | 'byok' | 'free'

  const fromSupported = Array.isArray(meta?.supportedSpecs)
    ? IMAGE_RESOLUTIONS.filter((sp) => meta.supportedSpecs!.includes(sp))
    : []
  const fromBySpec = meta?.bySpec
    ? IMAGE_RESOLUTIONS.filter(
        (sp) => Number.isFinite(Number(meta.bySpec?.[sp])) && Number(meta.bySpec?.[sp]) > 0,
      )
    : []
  const explicitSpecs = fromSupported.length > 0 ? fromSupported : fromBySpec
  const hasExplicitSpecs = explicitSpecs.length > 0
  const supportedSpecs: ImageResolution[] = hasExplicitSpecs
    ? [...explicitSpecs]
    : [...IMAGE_RESOLUTIONS]

  const rawDefault = String(meta?.defaultSpec || '').toUpperCase()
  const defaultSpec: ImageResolution =
    (rawDefault === '1K' || rawDefault === '2K' || rawDefault === '4K') &&
    supportedSpecs.includes(rawDefault)
      ? rawDefault
      : supportedSpecs.includes('1K')
        ? '1K'
        : supportedSpecs[0]

  const bySpec: Partial<Record<ImageResolution, number>> = {}
  for (const sp of supportedSpecs) {
    if (billingMode === 'free') {
      bySpec[sp] = 0
    } else if (meta?.bySpec && Number.isFinite(Number(meta.bySpec[sp])) && Number(meta.bySpec[sp]) > 0) {
      bySpec[sp] = Number(meta.bySpec[sp])
    } else {
      bySpec[sp] = estimateImageCreditsFromSettings(settings, 1, {
        modelKey: opts?.modelKey,
        cap,
        resolution: sp,
        fallbackPricing: opts?.fallbackPricing,
      }).unitCredits
    }
  }

  return {
    model,
    meta,
    supportedSpecs,
    hasExplicitSpecs,
    defaultSpec,
    bySpec,
    billingMode,
  }
}

/**
 * 读取后端 pricingByCap（含 bySpec 分档价）估算生图 / 三视图消耗（单位：平台积分 Credits）。
 */
export function estimateImageCreditsFromSettings(
  settings: AppSettings | null | undefined,
  n = 1,
  opts?: {
    modelKey?: string
    cap?: 'image' | 'view'
    resolution?: ImageResolution
    fallbackPricing?: Pricing
  },
): CreditEstimate {
  const count = Math.max(1, Number(n) || 1)
  const cap = opts?.cap || 'image'
  const res = opts?.resolution
  const model = resolveActiveModelEntry(
    settings,
    cap,
    opts?.modelKey,
    cap === 'view' ? ['image'] : ['view'],
  )
  const meta = readModelCapPricing(model, cap === 'view' ? ['view', 'image'] : ['image', 'view'])
  const mode = (meta?.billingMode === 'free' || meta?.billingMode === 'byok'
    ? meta.billingMode
    : 'platform') as 'platform' | 'byok' | 'free'

  if (mode === 'free') {
    return { credits: 0, unitCredits: 0, billingMode: 'free', fromBackend: true, label: '免费' }
  }

  // 1. 优先读取后端精确分档价 pricingByCap.image.bySpec[resolution]
  if (
    res &&
    meta?.bySpec &&
    Number.isFinite(Number(meta.bySpec[res])) &&
    Number(meta.bySpec[res]) > 0
  ) {
    const unit = Number(meta.bySpec[res])
    const total = Math.round(unit * count * 1_000_000) / 1_000_000
    return {
      credits: total,
      unitCredits: unit,
      billingMode: mode,
      fromBackend: true,
      label: formatEstimateLabel(total, mode),
    }
  }

  // 2. 指定高规格但模型缺失显式高档规则时，与后端 anti-downgrade 阶梯倍率保持一致（绝不静默回落 1K）
  if (res && (res === '2K' || res === '4K') && meta && Number.isFinite(Number(meta.unitPriceCredits)) && Number(meta.unitPriceCredits) > 0) {
    const baseUnit = Number(meta.unitPriceCredits)
    const spec2k = meta.bySpec && Number(meta.bySpec['2K']) > 0 ? Number(meta.bySpec['2K']) : 0
    const scaled =
      res === '4K'
        ? spec2k > 0
          ? Math.max(1.25, spec2k * 1.5)
          : Math.max(1.25, baseUnit * 3)
        : Math.max(0.9, baseUnit * 2)
    const unit = Math.round(scaled * 1_000_000) / 1_000_000
    const total = Math.round(unit * count * 1_000_000) / 1_000_000
    return {
      credits: total,
      unitCredits: unit,
      billingMode: mode,
      fromBackend: true,
      label: formatEstimateLabel(total, mode),
    }
  }

  if (meta && Number.isFinite(Number(meta.unitPriceCredits)) && Number(meta.unitPriceCredits) > 0) {
    const unit = Number(meta.unitPriceCredits)
    const total = Math.round(unit * count * 1_000_000) / 1_000_000
    return {
      credits: total,
      unitCredits: unit,
      billingMode: mode,
      fromBackend: true,
      label: formatEstimateLabel(total, mode),
    }
  }
  const baseFallback = opts?.fallbackPricing?.image ?? DEFAULT_PRICING.image
  const fallbackUnit =
    res === '4K' ? Math.max(1.25, baseFallback * 2.5) : res === '2K' ? Math.max(0.9, baseFallback * 2) : baseFallback
  const total = Math.round(fallbackUnit * count * 1_000_000) / 1_000_000
  return {
    credits: total,
    unitCredits: fallbackUnit,
    billingMode: mode,
    fromBackend: false,
    label: formatEstimateLabel(total, mode),
  }
}

/**
 * 读取后端 pricingByCap（含 bySpec 分辨率精确表）估算视频生成消耗（单位：平台积分 Credits）。
 */
export function estimateVideoCreditsFromSettings(
  settings: AppSettings | null | undefined,
  seconds: number,
  res: VideoResolution = '480p',
  opts?: { modelKey?: string; cap?: 'video' | 'videoRef'; hasVideoRef?: boolean; fallbackPricing?: Pricing },
): CreditEstimate {
  const secs = Math.max(1, Number(seconds) || 5)
  const hasVideoRef = Boolean(opts?.hasVideoRef) || opts?.cap === 'videoRef'
  const cap = opts?.cap || (hasVideoRef ? 'videoRef' : 'video')
  const model = resolveActiveModelEntry(
    settings,
    cap,
    opts?.modelKey,
    cap === 'videoRef' ? ['video'] : ['videoRef'],
  )
  const meta = readModelCapPricing(model, cap === 'videoRef' ? ['videoRef', 'video'] : ['video', 'videoRef'])
  const mode = (meta?.billingMode === 'free' || meta?.billingMode === 'byok'
    ? meta.billingMode
    : 'platform') as 'platform' | 'byok' | 'free'

  if (mode === 'free') {
    return { credits: 0, unitCredits: 0, billingMode: 'free', fromBackend: true, label: '免费' }
  }

  let unit = 0
  let fromBackend = false
  const refSpecKey = `${res}-ref`
  if (
    hasVideoRef &&
    meta?.bySpec &&
    Number.isFinite(Number(meta.bySpec[refSpecKey])) &&
    Number(meta.bySpec[refSpecKey]) > 0
  ) {
    unit = Number(meta.bySpec[refSpecKey])
    fromBackend = true
  } else if (meta?.bySpec && Number.isFinite(Number(meta.bySpec[res])) && Number(meta.bySpec[res]) > 0) {
    unit = Number(meta.bySpec[res])
    fromBackend = true
  } else if (meta && Number.isFinite(Number(meta.unitPriceCredits)) && Number(meta.unitPriceCredits) > 0) {
    // 后端 pricingByCap.video.unitPriceCredits 默认基准为 720p；未带 bySpec 时按分辨率像素比推算
    const base720 = Number(meta.unitPriceCredits)
    unit =
      res === '4k'
        ? base720 * 4
        : res === '1080p'
          ? base720 * 2.25
          : res === '480p'
            ? base720 * 0.5
            : base720
    fromBackend = true
  } else {
    const fb = opts?.fallbackPricing
    unit =
      res === '4k'
        ? 6.25
        : res === '1080p'
          ? fb?.video1080 ?? DEFAULT_PRICING.video1080!
          : res === '720p'
            ? fb?.video720 ?? DEFAULT_PRICING.video720
            : fb?.video480 ?? DEFAULT_PRICING.video480
  }

  const total = Math.round(unit * secs * 1_000_000) / 1_000_000
  return {
    credits: total,
    unitCredits: unit,
    billingMode: mode,
    fromBackend,
    label: formatEstimateLabel(total, mode, ' / 次'),
  }
}

/** 兼容旧调用：返回以积分为基准的 Pricing 对象（淘汰旧人民币默认值） */
export function normalizePricing(p: Partial<Pricing> | undefined): Pricing {
  const num = (v: unknown, d: number) => {
    const n = Number(v)
    return Number.isFinite(n) && n >= 0 ? n : d
  }
  return {
    image: num(p?.image, DEFAULT_PRICING.image),
    video480: num(p?.video480, DEFAULT_PRICING.video480),
    video720: num(p?.video720, DEFAULT_PRICING.video720),
    video1080: num(p?.video1080, DEFAULT_PRICING.video1080!),
    audio: num(p?.audio, DEFAULT_PRICING.audio),
  }
}

export function imageCost(price: Pricing, n = 1): number {
  return Math.round(price.image * Math.max(1, n) * 1000) / 1000
}

export function videoCost(price: Pricing, seconds: number, res: VideoResolution = '480p'): number {
  const per =
    res === '1080p'
      ? price.video1080 ?? price.video720 * 2.25
      : res === '720p'
        ? price.video720
        : price.video480
  return Math.round(per * Math.max(1, seconds) * 1000) / 1000
}

export function audioCost(price: Pricing): number {
  return Math.round(price.audio * 1000) / 1000
}

export type MusicBillingAction = 'music' | 'sounds' | 'lyrics'

const MUSIC_FALLBACK_CREDITS: Record<'flowmusic' | 'suno', Record<MusicBillingAction, number>> = {
  flowmusic: {
    music: 0.72,
    sounds: 0.72,
    lyrics: 0.24,
  },
  suno: {
    music: 0.6,
    sounds: 0.1152,
    lyrics: 0.096,
  },
}

/**
 * 读取后端 pricingByCap（含 bySpec 子动作价）估算音乐 / 音效 / AI 歌词单次消耗积分。
 * 优先级：指定模型 pricingByCap.music.bySpec[action] → pricingByCap.music.unitPriceCredits → 按引擎匹配的模型 → 与 price-catalog.mjs 对齐的兜底基准。
 */
export function estimateMusicActionCreditsFromSettings(
  settings: AppSettings | null | undefined,
  opts: {
    engine: 'suno' | 'flowmusic'
    action?: MusicBillingAction
    modelKey?: string
  },
): CreditEstimate {
  const engine = opts.engine === 'flowmusic' ? 'flowmusic' : 'suno'
  const action: MusicBillingAction = opts.action || 'music'
  const models = Array.isArray(settings?.models) ? settings!.models : []

  const matchesEngine = (m: ModelEntry) => {
    const id = String(m.model || '').trim().toLowerCase()
    return engine === 'suno'
      ? /^(?:suno|ai[-_ ]?music)/i.test(id)
      : /^(?:flow[-_ ]?music|lyria)/i.test(id)
  }

  let entry: ModelEntry | undefined
  const wantKey = String(opts.modelKey || '').trim()
  if (wantKey) {
    entry = models.find((m) => m.key === wantKey || m.model === wantKey)
  }
  if (!entry || !matchesEngine(entry)) {
    entry = models.find(matchesEngine) || entry
  }

  const meta = readModelCapPricing(entry, ['music', 'audio'])
  const mode = (meta?.billingMode === 'free' || meta?.billingMode === 'byok'
    ? meta.billingMode
    : 'platform') as 'platform' | 'byok' | 'free'

  if (mode === 'free') {
    return { credits: 0, unitCredits: 0, billingMode: 'free', fromBackend: true, label: '免费' }
  }

  const bySpec = meta?.bySpec
  let unit = 0
  let fromBackend = false
  if (bySpec && Number.isFinite(Number(bySpec[action])) && Number(bySpec[action]) > 0) {
    unit = Number(bySpec[action])
    fromBackend = true
  } else if (action === 'music' && bySpec && Number.isFinite(Number(bySpec.default)) && Number(bySpec.default) > 0) {
    unit = Number(bySpec.default)
    fromBackend = true
  } else if (action === 'music' && meta && Number.isFinite(Number(meta.unitPriceCredits)) && Number(meta.unitPriceCredits) > 0) {
    unit = Number(meta.unitPriceCredits)
    fromBackend = true
  } else {
    unit = MUSIC_FALLBACK_CREDITS[engine][action]
    fromBackend = false
  }

  const rounded = Math.round(unit * 1_000_000) / 1_000_000
  return {
    credits: rounded,
    unitCredits: rounded,
    billingMode: mode,
    fromBackend,
    label: formatEstimateLabel(rounded, mode, ' / 次'),
  }
}
