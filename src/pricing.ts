import type { AppSettings, Cap, ModelEntry, ModelPricingMeta } from './api'

/** 积分与人民币参考换算（10 积分 = ¥7.00，与后端 server/billing/constants.mjs 保持一致） */
export const CREDITS_PER_CNY_TEN = 7
export const CNY_PER_CREDIT = 0.7

export type VideoResolution = '480p' | '720p' | '1080p' | '4k'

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

/**
 * 读取后端 pricingByCap 估算生图 / 三视图消耗（单位：平台积分 Credits）。
 */
export function estimateImageCreditsFromSettings(
  settings: AppSettings | null | undefined,
  n = 1,
  opts?: { modelKey?: string; cap?: 'image' | 'view'; fallbackPricing?: Pricing },
): CreditEstimate {
  const count = Math.max(1, Number(n) || 1)
  const cap = opts?.cap || 'image'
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
  const fallbackUnit = opts?.fallbackPricing?.image ?? DEFAULT_PRICING.image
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
