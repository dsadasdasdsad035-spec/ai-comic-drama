/**
 * 全平台生图分辨率（1K / 2K / 4K）统一协议与单一事实源。
 *
 * 供 server/apimart.mjs、server/app.ts、server/asset-refine.mjs、server/face-refine.mjs
 * 与 server/model-meta.mjs 共用，确保：
 * 1. APIMart 分支：严格透传 resolution（1K/2K/4K）与可选 quality，size 保持画幅比例；
 * 2. Ark / OpenAI 兼容分支：按 (ratio, effectiveResolution) 动态计算像素尺寸，
 *    绝不硬编码 2K 像素却按 1K/default 扣费；
 * 3. 计费 specKey 与实际发往上游的规格 100% 源自同一份 resolveImageRequestSpec 结果。
 */

export const IMAGE_RESOLUTIONS = Object.freeze(['1K', '2K', '4K'])

const RESOLUTION_RANK = Object.freeze({
  '1K': 1,
  '2K': 2,
  '4K': 3,
})

const VALID_QUALITIES = new Set(['low', 'medium', 'high', 'auto', 'standard', 'hd'])

/**
 * 全站统一画幅 × 分辨率像素尺寸表（消除 app.ts 与 asset-refine.mjs 的 21:9 偏差）。
 * - 1K 长边 1024~1512（对应 normalizeImageSpec -> '1K'）
 * - 2K 长边 2048~3024（对应 normalizeImageSpec -> '2K'）
 * - 4K 长边 3840~4096（对应 normalizeImageSpec -> '4K'）
 */
export const RATIO_SIZE_BY_RESOLUTION = Object.freeze({
  '1K': Object.freeze({
    '16:9': '1280x720',
    '9:16': '720x1280',
    '4:3': '1152x864',
    '3:4': '864x1152',
    '1:1': '1024x1024',
    '21:9': '1512x648',
  }),
  '2K': Object.freeze({
    '16:9': '2560x1440',
    '9:16': '1440x2560',
    '4:3': '2304x1728',
    '3:4': '1728x2304',
    '1:1': '2048x2048',
    '21:9': '3024x1296',
  }),
  '4K': Object.freeze({
    '16:9': '3840x2160',
    '9:16': '2160x3840',
    '4:3': '3840x2880',
    '3:4': '2880x3840',
    '1:1': '4096x4096',
    '21:9': '4032x1728',
  }),
})

/**
 * 宽松归一化图像分辨率：支持 '1K'/'2K'/'4K'（大小写不敏感）以及像素串（如 '2560x1440'）。
 * 未传 / 'default' / 'auto' / 不可识别值返回 ''。
 */
export function normalizeImageResolution(raw) {
  const s = String(raw ?? '').trim()
  if (!s) return ''
  const lower = s.toLowerCase()
  if (lower === 'default' || lower === 'auto') return ''
  if (lower === '1k' || lower === '1024' || lower === '1024x1024') return '1K'
  if (lower === '2k' || lower === '2048' || lower === '2048x2048') return '2K'
  if (lower === '4k' || lower === '4096' || lower === '4096x4096') return '4K'
  const dimMatch = lower.match(/^(\d{3,5})\s*[x×]\s*(\d{3,5})$/)
  if (dimMatch) {
    const maxDim = Math.max(Number(dimMatch[1]), Number(dimMatch[2]))
    if (maxDim >= 3840) return '4K'
    if (maxDim >= 1920) return '2K'
    if (maxDim >= 768) return '1K'
  }
  return ''
}

/**
 * 严格校验请求体里的 resolution 字段：
 * - 缺省 / null / '' / 'default' / 'auto' 合法（返回 resolution: ''）
 * - '1K' / '2K' / '4K'（大小写不敏感）合法
 * - 其它非空值视为非法参数并给出明确中文提示
 */
export function parseImageResolutionInput(raw) {
  if (raw === undefined || raw === null) return { ok: true, resolution: '' }
  if (typeof raw !== 'string') {
    return { ok: false, resolution: '', error: 'resolution 必须是字符串（仅支持 1K / 2K / 4K）' }
  }
  const s = raw.trim()
  if (!s || s.toLowerCase() === 'default' || s.toLowerCase() === 'auto') {
    return { ok: true, resolution: '' }
  }
  const norm = normalizeImageResolution(s)
  if (!norm) {
    return { ok: false, resolution: '', error: `不支持的生图分辨率 resolution：${s}（仅支持 1K / 2K / 4K）` }
  }
  return { ok: true, resolution: norm }
}

/** 归一化可选画质参数（如 low / medium / high / auto / standard / hd） */
export function normalizeImageQuality(raw) {
  if (raw === undefined || raw === null) return ''
  const s = String(raw).trim().toLowerCase()
  return VALID_QUALITIES.has(s) ? s : ''
}

/**
 * 火山方舟部分模型（如 Seedream 4.5）强制要求最小像素 >= 3.68MP（即 >= 2K），
 * 对这类模型自动夹取最低 2K，并同步反映到 effectiveResolution 与 billingSpecKey。
 */
export function arkModelMinResolution(model) {
  const m = String(model || '').trim().toLowerCase()
  if (/(?:doubao-)?seedream[-_ .]*4[-_ .]*5\b/i.test(m)) return '2K'
  return '1K'
}

/** 根据画幅与分辨率返回 Ark / OpenAI 兼容接口的 WxH 像素尺寸 */
export function pixelSizeForRatioAndResolution(ratio = '16:9', resolution = '1K') {
  const res = normalizeImageResolution(resolution) || '1K'
  const table = RATIO_SIZE_BY_RESOLUTION[res] || RATIO_SIZE_BY_RESOLUTION['1K']
  const cleanRatio = String(ratio || '16:9').trim()
  return table[cleanRatio] || table['16:9']
}

/**
 * 单一事实源：计算发往上游的实际规格与计费守卫使用的 specKey。
 *
 * - APIMart 渠道：
 *   - 用户指定 1K/2K/4K -> 上游 payload 透传 resolution='1K'|'2K'|'4K'，计费 specKey='1K'|'2K'|'4K'
 *   - 用户未指定 -> 上游 payload 不强制覆写 resolution，计费 specKey='default'
 * - Ark / ark-plan / OpenAI 兼容渠道：
 *   - 必然发送具体 WxH 像素尺寸（默认 1K，Seedream 4.5 最低夹取至 2K）
 *   - 上游 payload 的 size 像素与计费 specKey（'1K'|'2K'|'4K'）严格一一对应，彻底消除 2K 像素按 1K 扣费倒挂
 */
export function resolveImageRequestSpec({
  providerKind = 'ark',
  model = '',
  ratio = '16:9',
  resolution = '',
  size = '',
  quality = '',
  defaultArkResolution = '1K',
} = {}) {
  const pk = String(providerKind || 'ark').trim().toLowerCase() || 'ark'
  const cleanRatio = String(ratio || '16:9').trim() || '16:9'
  const requestedResolution =
    normalizeImageResolution(resolution) || normalizeImageResolution(size)
  const normQuality = normalizeImageQuality(quality)

  if (pk === 'apimart') {
    const effectiveResolution = requestedResolution
    return {
      providerKind: 'apimart',
      ratio: cleanRatio,
      requestedResolution,
      effectiveResolution,
      billingSpecKey: effectiveResolution || 'default',
      apimartResolution: effectiveResolution || undefined,
      apimartQuality: normQuality || undefined,
      pixelSize: effectiveResolution
        ? pixelSizeForRatioAndResolution(cleanRatio, effectiveResolution)
        : '',
      clamped: false,
    }
  }

  const targetRes = requestedResolution || normalizeImageResolution(defaultArkResolution) || '1K'
  const minRes = pk === 'ark' || pk === 'ark-plan' ? arkModelMinResolution(model) : '1K'
  const effectiveResolution =
    RESOLUTION_RANK[targetRes] < RESOLUTION_RANK[minRes] ? minRes : targetRes
  const clamped = effectiveResolution !== targetRes
  const pixelSize = pixelSizeForRatioAndResolution(cleanRatio, effectiveResolution)

  return {
    providerKind: pk,
    ratio: cleanRatio,
    requestedResolution,
    effectiveResolution,
    billingSpecKey: effectiveResolution,
    apimartResolution: undefined,
    apimartQuality: normQuality || undefined,
    pixelSize,
    clamped,
  }
}
