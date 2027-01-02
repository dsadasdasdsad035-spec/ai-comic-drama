import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { AppSettings, Cap, ModelEntry, ModelPricingMeta, Provider, Stage } from './api'
import { isRunnableModel, modelHasCap } from './modelCaps'
import './modelSelect.css'

export type { ModelPricingMeta }

/** 环节手选：只存模型表键；空串/缺省 = 用环节默认 */
export type StagePick = Partial<Record<Stage, string>>

/** 模型选择器支持的能力类型：向后兼容全部 Cap，并新增语义别名 'voice'（严格指 TTS 配音） */
export type ModelSelectCap = Cap | 'voice'

export const STAGE_PICK_KEY = 'storyboard-stage-model-pick'

const PROVIDER_KIND_FALLBACK_LABELS: Record<string, string> = {
  apimart: 'APIMart (apib.ai)',
  ark: '火山方舟',
  'ark-plan': '火山方舟 (Coding Plan)',
  minimax: 'MiniMax',
  openai: 'OpenAI',
  elevenlabs: 'ElevenLabs',
  'volc-tts': '火山引擎语音',
}

function isMusicGenModel(m: ModelEntry): boolean {
  return (
    Boolean(m.features?.music) ||
    /^(?:flow[-_ ]?music|suno|ai[-_ ]?music)(?:[-_. ]v?6(?:\.1|-1)?(?:[-_. ](?:wild|mini))?)?$/i.test(
      String(m.model || '').trim(),
    )
  )
}

function normalizeSelectCap(cap: ModelSelectCap): Cap {
  return cap === 'voice' ? 'audio' : cap
}

function entryMatchesSelectCap(m: ModelEntry, cap: ModelSelectCap): boolean {
  if (cap === 'voice') {
    return modelHasCap(m, 'audio') && !isMusicGenModel(m)
  }
  return modelHasCap(m, cap)
}

/** 读取本机记忆的模型键（带 try/catch 防隐私模式异常） */
export function readStoredModelKey(storageKey?: string): string {
  if (!storageKey || typeof window === 'undefined') return ''
  try {
    return String(window.localStorage.getItem(storageKey) || '').trim()
  } catch {
    return ''
  }
}

/** 写入本机记忆的模型键；空串表示回到「跟随全局默认」并清除记录 */
export function writeStoredModelKey(storageKey: string | undefined, key: string): void {
  if (!storageKey || typeof window === 'undefined') return
  try {
    const clean = String(key || '').trim()
    if (clean) window.localStorage.setItem(storageKey, clean)
    else window.localStorage.removeItem(storageKey)
  } catch {
    /* ignore storage quota / privacy errors */
  }
}

/** 全站同能力模型偏好变更事件（用于同页多个同类选择器实时同步） */
export const MODEL_PREF_CHANGE_EVENT = 'sb-model-pref-change'

/**
 * 将能力归并到全局偏好分组：
 * - text / textPro -> text
 * - image / view -> image
 * - video / videoRef -> video
 * - music（含 defaultCap='music'）-> music
 * - voice / audio -> audio
 * - vision -> vision
 * - videoVision -> videoVision
 */
export function resolveModelPrefGroup(cap: ModelSelectCap, defaultCap?: ModelSelectCap): string {
  if (defaultCap === 'music' || cap === 'music') return 'music'
  switch (cap) {
    case 'text':
    case 'textPro':
      return 'text'
    case 'image':
    case 'view':
      return 'image'
    case 'video':
    case 'videoRef':
      return 'video'
    case 'voice':
    case 'audio':
      return 'audio'
    case 'vision':
      return 'vision'
    case 'videoVision':
      return 'videoVision'
    default:
      return String(cap)
  }
}

export function globalModelPrefStorageKey(cap: ModelSelectCap, defaultCap?: ModelSelectCap): string {
  return `sb-model-pref-${resolveModelPrefGroup(cap, defaultCap)}`
}

/** 读取某能力维度的全站用户偏好模型键 */
export function readGlobalModelPref(cap: ModelSelectCap, defaultCap?: ModelSelectCap): string {
  return readStoredModelKey(globalModelPrefStorageKey(cap, defaultCap))
}

/** 写入某能力维度的全站用户偏好模型键，并通知同页所有同类选择器 */
export function writeGlobalModelPref(
  cap: ModelSelectCap,
  key: string,
  defaultCap?: ModelSelectCap,
): void {
  const group = resolveModelPrefGroup(cap, defaultCap)
  const storageKey = `sb-model-pref-${group}`
  const clean = String(key || '').trim()
  writeStoredModelKey(storageKey, clean)
  if (typeof window !== 'undefined') {
    try {
      window.dispatchEvent(
        new CustomEvent(MODEL_PREF_CHANGE_EVENT, {
          detail: { group, key: clean },
        }),
      )
    } catch {
      /* ignore */
    }
  }
}

/** 读取当前组件应优先使用的模型键：局部 storageKey > 全站能力偏好 */
export function readPreferredModelKey(
  cap: ModelSelectCap,
  storageKey?: string,
  defaultCap?: ModelSelectCap,
): string {
  const local = readStoredModelKey(storageKey)
  if (local) return local
  return readGlobalModelPref(cap, defaultCap)
}

export type ResolvedProviderMeta = {
  providerId: string
  providerLabel: string
  providerKind: string
}

/**
 * 解析模型的渠道元数据：
 * 优先使用后端新增的 providerId / providerLabel / providerKind；
 * 旧数据无 providerLabel 时，自动通过 settings.providers 或 providerKind 优雅兜底。
 */
export function resolveModelProviderMeta(
  m: ModelEntry,
  settings: { providers?: Provider[] } | null | undefined,
): ResolvedProviderMeta {
  const providerId = String(m.providerId || m.provider || '').trim() || 'other'
  const matchedProvider = settings?.providers?.find((p) => p.id === providerId)
  const providerKind = String(m.providerKind || matchedProvider?.kind || '').trim()
  const rawLabel = String(m.providerLabel || matchedProvider?.label || '').trim()
  const fallbackLabel =
    (providerKind && PROVIDER_KIND_FALLBACK_LABELS[providerKind]) ||
    PROVIDER_KIND_FALLBACK_LABELS[providerId] ||
    (providerId !== 'other' ? providerId : '其他渠道')
  return {
    providerId,
    providerLabel: rawLabel || fallbackLabel,
    providerKind,
  }
}

/**
 * 解析模型可用性：
 * 优先使用后端派生字段 isAvailable；
 * 缺省时回退到所属 provider 的 keyAvailable；均无则默认可用（不误伤旧数据/单测）。
 */
export function resolveModelAvailability(
  m: ModelEntry,
  settings: { providers?: Provider[] } | null | undefined,
): boolean {
  if (typeof m.isAvailable === 'boolean') return m.isAvailable
  const providerId = String(m.providerId || m.provider || '').trim()
  const matchedProvider = providerId ? settings?.providers?.find((p) => p.id === providerId) : undefined
  if (typeof matchedProvider?.keyAvailable === 'boolean') return matchedProvider.keyAvailable
  return true
}

/** 文本族：text / textPro 是同一种能力的两个档位，手选时一起列 */
export const isTextCap = (cap: Cap) => cap === 'text' || cap === 'textPro'

/** 非对话旧补全模型（如 babbage-002 / davinci-002 / text-davinci-* / curie / ada），从文本候选列表中过滤 */
const LEGACY_COMPLETION_MODEL_RE =
  /(?:^|[/:])(?:text-(?:davinci|curie|babbage|ada)(?:[-_.]\w+)?|(?:babbage|davinci|curie|ada)(?:-\d{3})?)$/i

export function isLegacyCompletionModel(m: ModelEntry): boolean {
  const name = String(m.model || '').trim()
  if (name && LEGACY_COMPLETION_MODEL_RE.test(name)) return true
  const key = String(m.key || '').trim()
  if (!name && key && LEGACY_COMPLETION_MODEL_RE.test(key)) return true
  return false
}

export function textModelEntries(settings: AppSettings | null): ModelEntry[] {
  return (settings?.models ?? []).filter(
    (m) => (modelHasCap(m, 'text') || modelHasCap(m, 'textPro')) && isRunnableModel(m) && !isLegacyCompletionModel(m),
  )
}

/** 环节可选模型：视觉环节只看 vision / videoVision；其余走文本族 */
export function stageModelEntries(settings: AppSettings | null, stage: Stage): ModelEntry[] {
  if (stage === 'vision') {
    return (settings?.models ?? []).filter((m) => modelHasCap(m, 'vision') && isRunnableModel(m))
  }
  if (stage === 'videoVision') {
    return (settings?.models ?? []).filter((m) => modelHasCap(m, 'videoVision') && isRunnableModel(m))
  }
  return textModelEntries(settings)
}

export type StageResolution = {
  entry?: ModelEntry
  source: 'pick' | 'stage' | 'textDefault' | 'first' | 'none'
  /** 配置里写了键、但模型表里找不到；生成时把这个键交给服务端换明确报错 */
  invalidKey?: string
}

/**
 * 环节解析：手选 > 设置页环节默认 > 文本默认 > 文本族第一条。
 * 配了键却找不到时不做静默替换，交给生成请求报 model-key-not-found，
 * 否则用户会以为自己在用 A，实际跑了 B。
 */
export function resolveStageModel(
  settings: AppSettings | null,
  stage: Stage,
  pick?: StagePick,
): StageResolution {
  const models = stageModelEntries(settings, stage)
  const pickKey = String(pick?.[stage] || '').trim()
  if (pickKey) {
    const hit = models.find((m) => m.key === pickKey)
    return hit ? { entry: hit, source: 'pick' } : { source: 'none', invalidKey: pickKey }
  }
  const stageKey = String(settings?.stageModels?.[stage] || '').trim()
  if (stageKey) {
    const hit = models.find((m) => m.key === stageKey)
    return hit ? { entry: hit, source: 'stage' } : { source: 'none', invalidKey: stageKey }
  }
  if (stage === 'vision' || stage === 'videoVision') {
    const defKey = String(settings?.defaults?.[stage] || '').trim()
    if (defKey) {
      const hit = models.find((m) => m.key === defKey)
      if (hit) return { entry: hit, source: 'stage' }
    }
    return models[0] ? { entry: models[0], source: 'first' } : { source: 'none' }
  }
  const defKey = String(settings?.defaults?.text || '').trim()
  if (defKey) {
    const hit = models.find((m) => m.key === defKey)
    return hit ? { entry: hit, source: 'textDefault' } : { source: 'none', invalidKey: defKey }
  }
  return models[0] ? { entry: models[0], source: 'first' } : { source: 'none' }
}

/** 生成时实际传给 /api/text 的键；为空表示交给服务端按文本默认解析 */
export function stageModelKey(settings: AppSettings | null, stage: Stage, pick?: StagePick): string {
  const r = resolveStageModel(settings, stage, pick)
  return r.entry?.key || r.invalidKey || ''
}

export function stageDefaultLabel(settings: AppSettings | null, stage: Stage, pick?: StagePick): string {
  const r = resolveStageModel(settings, stage, pick)
  if (r.entry) return `${r.entry.label} · ${r.entry.model}`
  if (r.invalidKey) return `配置的模型不可用（${r.invalidKey}）`
  return stage === 'vision'
    ? '未配置视觉模型'
    : stage === 'videoVision'
      ? '未配置视频理解模型'
      : '未配置文本模型'
}

/** 生成按钮是否可用：没有文本族模型时不能发请求 */
export function hasTextModels(settings: AppSettings | null): boolean {
  return textModelEntries(settings).length > 0
}

/**
 * 按能力取可选模型，同一渠道同一模型只留一条。
 *
 * 生图族（image / view）互相蕴含后，同一个 Seedream 会在默认目录里以两行存在
 * （如 ark-image 与 ark-view），两边下拉会各出现两条同名模型。这里按
 * provider + modelId 去重，并优先保留：
 * 1. preferKey 指向的那一行（已选键必须留在列表里，否则下拉显示空白）；
 * 2. cap 与本次能力匹配的那一行；
 * 3. 先出现的那一行。
 * 这样存量 defaults.image / defaults.view 仍能各自命中自己的键。
 */
export function capModelEntries(
  settings: { models?: ModelEntry[] } | null,
  cap: ModelSelectCap,
  caps?: ModelSelectCap[],
  preferKey?: string,
): ModelEntry[] {
  const family = caps?.length ? caps : [cap]
  const normalizedCap = normalizeSelectCap(cap)
  const isTextFamily = isTextCap(normalizedCap) || family.some((c) => c === 'text' || c === 'textPro')
  const matched = (settings?.models ?? []).filter(
    (m) =>
      family.some((c) => entryMatchesSelectCap(m, c)) &&
      isRunnableModel(m) &&
      (!isTextFamily || !isLegacyCompletionModel(m)),
  )
  const keep = String(preferKey || '').trim()
  /** 同名条目里谁该留下：已选键 > 能力匹配 > 先出现 */
  const rank = (m: ModelEntry) => (m.key === keep ? 0 : m.cap === normalizedCap ? 1 : 2)
  const byModel = new Map<string, ModelEntry>()
  for (const m of matched) {
    const prov = String(m.providerId || m.provider || '')
    const id = `${prov}\u0000${m.model}`
    const prev = byModel.get(id)
    // set 已有键不改变插入位置，顺序仍按首次出现
    if (!prev || rank(m) < rank(prev)) byModel.set(id, m)
  }
  return [...byModel.values()]
}

const PRICING_UNIT_LABELS: Record<string, string> = {
  '1k_tokens': '1K tok',
  '1k_token': '1K tok',
  '1k_tok': '1K tok',
  ktok: '1K tok',
  token: 'tok',
  tokens: 'tok',
  text_in: 'tok',
  text_out: 'tok',
  image: '张',
  per_image: '张',
  img: '张',
  video_second: '秒',
  second: '秒',
  sec: '秒',
  s: '秒',
  audio_kchar: '1K 字符',
  '1k_chars': '1K 字符',
  kchar: '1K 字符',
  audio_char: '字符',
  char: '字符',
  request: '次',
  req: '次',
  call: '次',
}

function pricingCapCandidates(cap?: ModelSelectCap): string[] {
  if (!cap) return []
  switch (cap) {
    case 'voice':
      return ['voice', 'audio']
    case 'view':
      return ['view', 'image']
    case 'videoRef':
      return ['videoRef', 'video']
    case 'textPro':
      return ['textPro', 'text']
    case 'videoVision':
      return ['videoVision', 'vision', 'text']
    case 'vision':
      return ['vision', 'text']
    case 'music':
      return ['music', 'audio']
    default:
      return [cap]
  }
}

function stageToPricingCap(stage: Stage): ModelSelectCap {
  if (stage === 'vision') return 'vision'
  if (stage === 'videoVision') return 'videoVision'
  return 'text'
}

function formatCreditAmount(value: number): string {
  if (!Number.isFinite(value) || value < 0) return ''
  if (value === 0) return '0'
  if (value >= 100) return String(Number(value.toFixed(2)))
  if (value >= 0.1) {
    const fixed2 = value.toFixed(2)
    // 若第 3 位非 0（如 0.125），最多保留 3 位；否则整齐展示 2 位小数（如 0.24 / 1.20）
    const rounded2 = Number(fixed2)
    return Math.abs(value - rounded2) < 1e-6 ? fixed2 : String(Number(value.toFixed(3)))
  }
  if (value >= 0.001) return String(Number(value.toFixed(4)))
  return value.toFixed(6).replace(/\.?0+$/, '')
}

function formatPricingMeta(meta?: ModelPricingMeta | null): string {
  if (!meta || typeof meta !== 'object') return ''
  if (typeof meta.label === 'string' && meta.label.trim()) {
    return meta.label.trim()
  }
  if (
    typeof meta.unitPriceCredits === 'number' &&
    Number.isFinite(meta.unitPriceCredits) &&
    meta.unitPriceCredits >= 0
  ) {
    const numStr = formatCreditAmount(meta.unitPriceCredits)
    if (!numStr) return ''
    const rawUnit = typeof meta.unit === 'string' ? meta.unit.trim() : ''
    if (!rawUnit) return `${numStr} 积分`
    const unitLabel = PRICING_UNIT_LABELS[rawUnit.toLowerCase()] || rawUnit
    return `${numStr} 积分/${unitLabel}`
  }
  return ''
}

/**
 * 解析模型的实时渠道费率元数据：
 * 优先按当前选择器的能力 cap 查找 pricingByCap[cap]（含语义别名与能力回退），
 * 再按模型主能力查找 pricingByCap[entry.cap]，最终兜底 entry.pricing。
 */
export function resolveModelPricingMeta(
  m: ModelEntry | null | undefined,
  cap?: ModelSelectCap,
): ModelPricingMeta | undefined {
  if (!m) return undefined
  const byCap = m.pricingByCap
  if (byCap && typeof byCap === 'object') {
    const candidates = pricingCapCandidates(cap)
    for (const key of candidates) {
      const hit = byCap[key]
      if (hit && formatPricingMeta(hit)) return hit
    }
    if (m.cap && byCap[m.cap] && formatPricingMeta(byCap[m.cap])) {
      return byCap[m.cap]
    }
  }
  if (m.pricing && formatPricingMeta(m.pricing)) {
    return m.pricing
  }
  return undefined
}

/** 格式化模型在当前能力下的渠道费率文案；支持按分档规格（如 1K/2K/4K）精确标价 */
export function formatModelPricingLabel(
  m: ModelEntry | null | undefined,
  cap?: ModelSelectCap,
  activeSpec?: string,
): string {
  const meta = resolveModelPricingMeta(m, cap)
  if (!meta) return ''
  if (meta.billingMode === 'free') return meta.label?.trim() || '免费'
  const rawUnit = typeof meta.unit === 'string' ? meta.unit.trim() : ''
  const unitLabel = rawUnit ? PRICING_UNIT_LABELS[rawUnit.toLowerCase()] || rawUnit : ''
  const prefix = meta.billingMode === 'byok' ? 'BYOK · ' : ''
  const bySpec = meta.bySpec
  if (activeSpec && bySpec && Number.isFinite(Number(bySpec[activeSpec])) && Number(bySpec[activeSpec]) > 0) {
    const numStr = formatCreditAmount(Number(bySpec[activeSpec]))
    if (numStr) {
      return `${prefix}${numStr} 积分${unitLabel ? `/${unitLabel}` : ''}`
    }
  }
  if ((cap === 'image' || cap === 'view') && bySpec) {
    const specVals = ['1K', '2K', '4K']
      .map((sp) => Number(bySpec[sp]))
      .filter((v) => Number.isFinite(v) && v > 0)
    if (specVals.length >= 2) {
      const minVal = Math.min(...specVals)
      const maxVal = Math.max(...specVals)
      if (maxVal - minVal > 1e-6) {
        const numStr = formatCreditAmount(minVal)
        if (numStr) {
          return `${prefix}${numStr} 积分${unitLabel ? `/${unitLabel}` : ''}起`
        }
      }
    }
  }
  return formatPricingMeta(meta)
}

type EnrichedModel = {
  entry: ModelEntry
  providerId: string
  providerLabel: string
  providerKind: string
  isAvailable: boolean
  pricingLabel: string
  tags: { text: string; tone?: 'accent' | 'warn' }[]
}

function buildModelTags(m: ModelEntry, isAvailable: boolean): { text: string; tone?: 'accent' | 'warn' }[] {
  const tags: { text: string; tone?: 'accent' | 'warn' }[] = []
  if (!isAvailable) {
    tags.push({ text: '不可用', tone: 'warn' })
  }
  if (m.supportsVideoRef || modelHasCap(m, 'videoRef')) {
    tags.push({ text: '视频参考', tone: 'accent' })
  }
  if (modelHasCap(m, 'videoVision')) {
    tags.push({ text: '视频理解', tone: 'accent' })
  } else if (modelHasCap(m, 'vision') && m.cap !== 'vision') {
    tags.push({ text: '视觉' })
  }
  if (m.features?.audioOut) {
    tags.push({ text: '原生音频' })
  }
  if (m.cap === 'textPro' && !m.label.toLowerCase().includes('pro')) {
    tags.push({ text: 'Pro' })
  }
  return tags
}

type PopoverPos = {
  top: number
  left: number
  width: number
  maxHeight: number
}

function ModelPickerPopover({
  settings,
  list,
  value,
  defaultEntry,
  defaultHint,
  defaultWarn,
  pricingCap,
  activeSpec,
  label,
  compact,
  disabled,
  onSelect,
}: {
  settings: AppSettings | null
  list: ModelEntry[]
  value: string
  defaultEntry?: ModelEntry
  defaultHint: string
  defaultWarn?: boolean
  pricingCap?: ModelSelectCap
  activeSpec?: string
  label: string
  compact?: boolean
  disabled?: boolean
  onSelect: (key: string) => void
}) {
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [providerFilter, setProviderFilter] = useState<string>('all')
  const [pos, setPos] = useState<PopoverPos | null>(null)
  const triggerRef = useRef<HTMLButtonElement | null>(null)
  const popoverRef = useRef<HTMLDivElement | null>(null)
  const searchRef = useRef<HTMLInputElement | null>(null)

  const enriched = useMemo<EnrichedModel[]>(() => {
    return list.map((entry) => {
      const meta = resolveModelProviderMeta(entry, settings)
      const isAvailable = resolveModelAvailability(entry, settings)
      const pricingLabel = formatModelPricingLabel(entry, pricingCap, activeSpec)
      return {
        entry,
        ...meta,
        isAvailable,
        pricingLabel,
        tags: buildModelTags(entry, isAvailable),
      }
    })
  }, [list, settings, pricingCap, activeSpec])

  const selectedItem = useMemo(
    () => (value ? enriched.find((x) => x.entry.key === value) : undefined),
    [enriched, value],
  )

  const defaultProviderMeta = useMemo(
    () => (defaultEntry ? resolveModelProviderMeta(defaultEntry, settings) : null),
    [defaultEntry, settings],
  )

  const defaultPricingLabel = useMemo(
    () => formatModelPricingLabel(defaultEntry, pricingCap, activeSpec),
    [defaultEntry, pricingCap, activeSpec],
  )

  const defaultHitText = useMemo(() => {
    if (defaultEntry) {
      const pLabel = defaultProviderMeta?.providerLabel || ''
      return pLabel
        ? `${pLabel} · ${defaultEntry.label}（${defaultEntry.model}）`
        : `${defaultEntry.label}（${defaultEntry.model}）`
    }
    return defaultHint
  }, [defaultEntry, defaultProviderMeta, defaultHint])

  /** 渠道筛选胶囊：按 settings.providers 顺序优先，其次按首次出现顺序 */
  const providerPills = useMemo(() => {
    const orderMap = new Map<string, number>()
    ;(settings?.providers ?? []).forEach((p, idx) => orderMap.set(p.id, idx))
    const byId = new Map<
      string,
      { id: string; label: string; count: number; availableCount: number; order: number }
    >()
    enriched.forEach((item, idx) => {
      const prev = byId.get(item.providerId)
      if (prev) {
        prev.count += 1
        if (item.isAvailable) prev.availableCount += 1
      } else {
        byId.set(item.providerId, {
          id: item.providerId,
          label: item.providerLabel,
          count: 1,
          availableCount: item.isAvailable ? 1 : 0,
          order: orderMap.has(item.providerId) ? orderMap.get(item.providerId)! : 10_000 + idx,
        })
      }
    })
    return [...byId.values()].sort((a, b) => a.order - b.order)
  }, [enriched, settings?.providers])

  /** 若当前选中的渠道胶囊已不存在，自动回到「全部」 */
  useEffect(() => {
    if (providerFilter !== 'all' && !providerPills.some((p) => p.id === providerFilter)) {
      setProviderFilter('all')
    }
  }, [providerFilter, providerPills])

  const grouped = useMemo(() => {
    const q = query.trim().toLowerCase()
    const filtered = enriched.filter((item) => {
      if (providerFilter !== 'all' && item.providerId !== providerFilter) return false
      if (!q) return true
      const hay = `${item.entry.label} ${item.entry.model} ${item.entry.key} ${item.providerLabel} ${item.providerKind} ${item.entry.note || ''}`.toLowerCase()
      return hay.includes(q)
    })
    const pillOrder = new Map(providerPills.map((p, idx) => [p.id, idx]))
    const map = new Map<
      string,
      { providerId: string; providerLabel: string; anyAvailable: boolean; items: EnrichedModel[] }
    >()
    for (const item of filtered) {
      let group = map.get(item.providerId)
      if (!group) {
        group = {
          providerId: item.providerId,
          providerLabel: item.providerLabel,
          anyAvailable: false,
          items: [],
        }
        map.set(item.providerId, group)
      }
      if (item.isAvailable) group.anyAvailable = true
      group.items.push(item)
    }
    return [...map.values()].sort(
      (a, b) => (pillOrder.get(a.providerId) ?? 9999) - (pillOrder.get(b.providerId) ?? 9999),
    )
  }, [enriched, providerFilter, query, providerPills])

  const updatePosition = useCallback(() => {
    const el = triggerRef.current
    if (!el || typeof window === 'undefined') return
    const rect = el.getBoundingClientRect()
    const vw = window.innerWidth
    const vh = window.innerHeight
    const margin = 8
    const popWidth = Math.min(392, Math.max(304, rect.width), vw - margin * 2)
    const spaceBelow = vh - rect.bottom - margin
    const spaceAbove = rect.top - margin
    const preferredMaxH = 430
    const openUp = spaceBelow < 240 && spaceAbove > spaceBelow
    const availH = Math.max(180, Math.min(preferredMaxH, openUp ? spaceAbove - 6 : spaceBelow - 6))
    const left = Math.max(margin, Math.min(rect.left, vw - popWidth - margin))
    const top = openUp
      ? Math.max(margin, rect.top - availH - 4)
      : Math.min(vh - availH - margin, rect.bottom + 4)
    setPos({ top, left, width: popWidth, maxHeight: availH })
  }, [])

  useLayoutEffect(() => {
    if (!open) return
    updatePosition()
    const raf = window.requestAnimationFrame(() => {
      searchRef.current?.focus()
    })
    const onScrollOrResize = () => updatePosition()
    window.addEventListener('resize', onScrollOrResize)
    window.addEventListener('scroll', onScrollOrResize, true)
    return () => {
      window.cancelAnimationFrame(raf)
      window.removeEventListener('resize', onScrollOrResize)
      window.removeEventListener('scroll', onScrollOrResize, true)
    }
  }, [open, updatePosition])

  useEffect(() => {
    if (!open) return
    const onPointerDown = (e: MouseEvent) => {
      const target = e.target as Node | null
      if (!target) return
      if (triggerRef.current?.contains(target) || popoverRef.current?.contains(target)) return
      setOpen(false)
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation()
        setOpen(false)
        triggerRef.current?.focus()
      }
    }
    document.addEventListener('mousedown', onPointerDown, true)
    document.addEventListener('keydown', onKeyDown, true)
    return () => {
      document.removeEventListener('mousedown', onPointerDown, true)
      document.removeEventListener('keydown', onKeyDown, true)
    }
  }, [open])

  const handleToggle = () => {
    if (disabled) return
    setOpen((prev) => {
      if (!prev) {
        setQuery('')
        setProviderFilter('all')
      }
      return !prev
    })
  }

  const handleChoose = (key: string) => {
    onSelect(key)
    setOpen(false)
    triggerRef.current?.focus()
  }

  // 触发器展示文案
  const isDefaultSelected = !value
  const triggerUnavailable = Boolean(selectedItem && !selectedItem.isAvailable)
  const triggerMainText = selectedItem
    ? compact
      ? selectedItem.entry.label || selectedItem.entry.model
      : selectedItem.entry.label
    : defaultEntry
      ? compact
        ? defaultEntry.label || defaultEntry.model
        : defaultEntry.label
      : defaultHint
  const triggerSubText = selectedItem
    ? compact
      ? ''
      : selectedItem.providerLabel
    : defaultEntry && !compact
      ? defaultProviderMeta?.providerLabel || ''
      : ''

  const triggerTitle = selectedItem
    ? `${label}：${selectedItem.providerLabel} · ${selectedItem.entry.label}（${selectedItem.entry.model}）${
        selectedItem.pricingLabel ? ` · ${selectedItem.pricingLabel}` : ''
      }${!selectedItem.isAvailable ? '（当前渠道不可用）' : ''}`
    : value
      ? `${label}：模型不可用（${value}）`
      : `${label}：跟随全局默认 → ${defaultHitText}${
          defaultPricingLabel ? ` · ${defaultPricingLabel}` : ''
        }`

  return (
    <div className="ms-root">
      <button
        ref={triggerRef}
        type="button"
        className={`ms-trigger${compact ? ' is-compact' : ''}${open ? ' is-open' : ''}${
          triggerUnavailable || (isDefaultSelected && defaultWarn) ? ' is-unavailable' : ''
        }`}
        disabled={disabled}
        aria-label={label}
        aria-haspopup="listbox"
        aria-expanded={open}
        title={triggerTitle}
        onClick={handleToggle}
      >
        <span className="ms-trigger-main">
          {isDefaultSelected ? (
            <span className={`ms-trigger-badge${defaultWarn ? ' is-warn' : ' is-default'}`}>默认</span>
          ) : triggerUnavailable ? (
            <span className="ms-trigger-badge is-warn">不可用</span>
          ) : null}
          <span className="ms-trigger-text">{triggerMainText}</span>
          {triggerSubText ? <span className="ms-trigger-sub">· {triggerSubText}</span> : null}
        </span>
        <span className="ms-caret" aria-hidden="true">
          <svg width="12" height="12" viewBox="0 0 12 12" fill="none">
            <path
              d="M3 4.5L6 7.5L9 4.5"
              stroke="currentColor"
              strokeWidth="1.4"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        </span>
      </button>

      {open && pos && typeof document !== 'undefined'
        ? createPortal(
            <div
              ref={popoverRef}
              className="ms-popover"
              role="dialog"
              aria-label={`${label}选择面板`}
              style={{
                top: `${pos.top}px`,
                left: `${pos.left}px`,
                width: `${pos.width}px`,
                maxHeight: `${pos.maxHeight}px`,
                zIndex: 1400,
              }}
              onMouseDown={(e) => e.stopPropagation()}
            >
              <div className="ms-pop-head">
                <div className="ms-search-wrap">
                  <span className="ms-search-icon" aria-hidden="true">
                    <svg width="13" height="13" viewBox="0 0 16 16" fill="none">
                      <circle cx="7" cy="7" r="4.8" stroke="currentColor" strokeWidth="1.4" />
                      <path
                        d="M10.7 10.7L14 14"
                        stroke="currentColor"
                        strokeWidth="1.4"
                        strokeLinecap="round"
                      />
                    </svg>
                  </span>
                  <input
                    ref={searchRef}
                    type="text"
                    className="ms-search"
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    placeholder="搜索模型名、ID 或渠道…"
                    aria-label="搜索模型"
                  />
                  {query ? (
                    <button
                      type="button"
                      className="ms-search-clear"
                      aria-label="清空搜索"
                      onClick={() => {
                        setQuery('')
                        searchRef.current?.focus()
                      }}
                    >
                      ×
                    </button>
                  ) : null}
                </div>

                {providerPills.length > 0 ? (
                  <div className="ms-pills" role="tablist" aria-label="按渠道筛选">
                    <button
                      type="button"
                      role="tab"
                      aria-selected={providerFilter === 'all'}
                      className={`ms-pill${providerFilter === 'all' ? ' is-active' : ''}`}
                      onClick={() => setProviderFilter('all')}
                    >
                      <span>全部</span>
                      <span className="ms-pill-count">{enriched.length}</span>
                    </button>
                    {providerPills.map((p) => (
                      <button
                        key={p.id}
                        type="button"
                        role="tab"
                        aria-selected={providerFilter === p.id}
                        className={`ms-pill${providerFilter === p.id ? ' is-active' : ''}${
                          p.availableCount === 0 ? ' is-unavailable' : ''
                        }`}
                        title={
                          p.availableCount === 0
                            ? `${p.label}（当前渠道密钥未配置，暂不可用）`
                            : `${p.label}（${p.count} 个模型）`
                        }
                        onClick={() => setProviderFilter(p.id)}
                      >
                        <span>{p.label}</span>
                        <span className="ms-pill-count">{p.count}</span>
                      </button>
                    ))}
                  </div>
                ) : null}
              </div>

              <div className="ms-default-wrap">
                <button
                  type="button"
                  role="option"
                  aria-selected={isDefaultSelected}
                  className={`ms-default-opt${isDefaultSelected ? ' is-selected' : ''}`}
                  onClick={() => handleChoose('')}
                >
                  <span className="ms-default-body">
                    <span className="ms-default-title">
                      <span>跟随全局默认</span>
                      <span className="ms-trigger-badge is-default">自动</span>
                    </span>
                    <span className={`ms-default-hit${defaultWarn ? ' is-warn' : ''}`}>
                      当前命中：{defaultHitText}
                    </span>
                  </span>
                  {defaultPricingLabel || isDefaultSelected ? (
                    <span className="ms-option-right">
                      {defaultPricingLabel ? (
                        <span
                          className="ms-price-badge is-default"
                          title={`默认模型费率：${defaultPricingLabel}`}
                        >
                          {defaultPricingLabel}
                        </span>
                      ) : null}
                      {isDefaultSelected ? <span className="ms-check" aria-hidden="true">✓</span> : null}
                    </span>
                  ) : null}
                </button>
              </div>

              <div className="ms-list" role="listbox" aria-label={label}>
                {grouped.length === 0 ? (
                  <div className="ms-empty">
                    <span>
                      {enriched.length === 0
                        ? '当前能力下暂无可选模型，请前往设置页启用或添加'
                        : '没有找到匹配的模型'}
                    </span>
                    {(query || providerFilter !== 'all') && enriched.length > 0 ? (
                      <button
                        type="button"
                        className="ms-empty-btn"
                        onClick={() => {
                          setQuery('')
                          setProviderFilter('all')
                        }}
                      >
                        清除筛选
                      </button>
                    ) : null}
                  </div>
                ) : (
                  grouped.map((group) => (
                    <div key={group.providerId} className="ms-group" role="group" aria-label={group.providerLabel}>
                      <div className="ms-group-head">
                        <span className="ms-group-head-left">
                          <span className="ms-group-name">{group.providerLabel}</span>
                          <span className="ms-group-count">{group.items.length}</span>
                        </span>
                        {!group.anyAvailable ? (
                          <span className="ms-group-status">渠道未就绪</span>
                        ) : null}
                      </div>

                      {group.items.map((item) => {
                        const isSelected = value === item.entry.key
                        const unavailable = !item.isAvailable
                        return (
                          <button
                            key={item.entry.key}
                            type="button"
                            role="option"
                            aria-selected={isSelected}
                            aria-disabled={unavailable}
                            className={`ms-option${isSelected ? ' is-selected' : ''}${
                              unavailable ? ' is-unavailable' : ''
                            }`}
                            title={
                              unavailable
                                ? `${item.providerLabel} · ${item.entry.label}（渠道未配置密钥，暂不可用）`
                                : `${item.providerLabel} · ${item.entry.label} · ${item.entry.model}${
                                    item.pricingLabel ? ` · ${item.pricingLabel}` : ''
                                  }`
                            }
                            onClick={() => {
                              if (unavailable) return
                              handleChoose(item.entry.key)
                            }}
                          >
                            <span className="ms-option-body">
                              <span className="ms-option-top">
                                <span className="ms-option-label">{item.entry.label}</span>
                                {item.tags.length > 0 ? (
                                  <span className="ms-tags">
                                    {item.tags.map((t, idx) => (
                                      <span
                                        key={`${t.text}-${idx}`}
                                        className={`ms-tag${t.tone ? ` is-${t.tone}` : ''}`}
                                      >
                                        {t.text}
                                      </span>
                                    ))}
                                  </span>
                                ) : null}
                              </span>
                              <span className="ms-option-sub">
                                <span className="ms-option-id">{item.entry.model}</span>
                              </span>
                            </span>
                            {item.pricingLabel || isSelected ? (
                              <span className="ms-option-right">
                                {item.pricingLabel ? (
                                  <span
                                    className="ms-price-badge"
                                    title={`当前渠道费率：${item.pricingLabel}`}
                                  >
                                    {item.pricingLabel}
                                  </span>
                                ) : null}
                                {isSelected ? <span className="ms-check" aria-hidden="true">✓</span> : null}
                              </span>
                            ) : null}
                          </button>
                        )
                      })}
                    </div>
                  ))
                )}
              </div>
            </div>,
            document.body,
          )
        : null}
    </div>
  )
}

/**
 * 按能力选模型。空值 = 用设置页该能力的默认模型。
 * 出图 / 出片 / 配音 / 三视图 / 文本 / 视觉理解共用。
 * 100% 向后兼容既有调用方；支持可选 storageKey 自动记忆用户偏好。
 */
export function CapModelSelect({
  cap,
  caps,
  defaultCap,
  label,
  settings,
  value,
  onChange,
  className = 'mp-row',
  filterEntry,
  storageKey,
  activeSpec,
  compact,
  disabled,
}: {
  cap: ModelSelectCap
  /** 可选：同时列出多个能力的模型（如视频族 video + videoRef） */
  caps?: ModelSelectCap[]
  /** 默认 modelKey 取自 defaults 的哪一项（如音乐卡用 music，模型表仍属 audio 能力） */
  defaultCap?: ModelSelectCap
  label: string
  settings: AppSettings | null
  value?: string
  onChange: (key: string) => void
  className?: string
  filterEntry?: (m: ModelEntry) => boolean
  /** 可选：按功能维度持久化上次手选的模型键到 localStorage */
  storageKey?: string
  /** 可选：当前选中的生图/视频规格（如 1K / 2K / 4K），联动实时分档标价 */
  activeSpec?: string
  /** 可选：紧凑样式，用于顶栏或工具条 */
  compact?: boolean
  disabled?: boolean
}) {
  const defCap = normalizeSelectCap(defaultCap ?? cap)
  const defKey = settings?.defaults?.[defCap] || ''
  const prefGroup = resolveModelPrefGroup(cap, defaultCap)
  const list = useMemo(
    () =>
      capModelEntries(settings, cap, caps, value || defKey).filter((m) =>
        filterEntry ? filterEntry(m) : true,
      ),
    [settings, cap, caps, value, defKey, filterEntry],
  )
  const def = useMemo(() => list.find((m) => m.key === defKey) || list[0], [list, defKey])

  // 偏好记忆：首次 settings 就绪且外部尚未指定 value 时，按「局部 storageKey > 全站能力偏好」自动回填有效且可用的模型
  const hydratedScopeRef = useRef<string>('')
  const scopeId = `${storageKey || ''}::${prefGroup}`
  useEffect(() => {
    if (hydratedScopeRef.current === scopeId) return
    if (!list.length) return
    hydratedScopeRef.current = scopeId
    if (value) return
    const candidates = [
      storageKey ? readStoredModelKey(storageKey) : '',
      readGlobalModelPref(cap, defaultCap),
    ].filter(Boolean)
    for (const saved of candidates) {
      const hit = list.find((m) => m.key === saved)
      if (hit && resolveModelAvailability(hit, settings)) {
        onChange(saved)
        return
      }
    }
  }, [scopeId, storageKey, cap, defaultCap, list, value, settings, onChange])

  // 同页/跨标签页偏好联动：用户在任意同类下拉选了新模型，同页其他同类选择器实时感知
  useEffect(() => {
    if (typeof window === 'undefined') return
    const applySyncedKey = (nextKey: string) => {
      if (nextKey === (value || '')) return
      if (!nextKey) return
      const hit = list.find((m) => m.key === nextKey)
      if (hit && resolveModelAvailability(hit, settings)) {
        hydratedScopeRef.current = scopeId
        if (storageKey) writeStoredModelKey(storageKey, nextKey)
        onChange(nextKey)
      }
    }
    const onPrefEvent = (e: Event) => {
      const detail = (e as CustomEvent<{ group?: string; key?: string }>).detail
      if (!detail || detail.group !== prefGroup) return
      applySyncedKey(String(detail.key || '').trim())
    }
    const prefStorageKey = `sb-model-pref-${prefGroup}`
    const onStorage = (e: StorageEvent) => {
      if (e.key !== prefStorageKey) return
      applySyncedKey(String(e.newValue || '').trim())
    }
    window.addEventListener(MODEL_PREF_CHANGE_EVENT, onPrefEvent)
    window.addEventListener('storage', onStorage)
    return () => {
      window.removeEventListener(MODEL_PREF_CHANGE_EVENT, onPrefEvent)
      window.removeEventListener('storage', onStorage)
    }
  }, [prefGroup, scopeId, storageKey, list, value, settings, onChange])

  const handleSelect = useCallback(
    (key: string) => {
      hydratedScopeRef.current = scopeId
      if (storageKey) {
        writeStoredModelKey(storageKey, key)
      }
      writeGlobalModelPref(cap, key, defaultCap)
      onChange(key)
    },
    [scopeId, storageKey, cap, defaultCap, onChange],
  )

  return (
    <div
      className={className}
      data-cap-model-select={cap}
      title="这个环节用哪个模型；不选就用设置页的默认"
    >
      <span className="label">{label}</span>
      <ModelPickerPopover
        settings={settings}
        list={list}
        value={value || ''}
        defaultEntry={def}
        defaultHint={def ? `${def.label}（${def.model}）` : '未配置默认模型'}
        defaultWarn={!def}
        pricingCap={defaultCap ?? cap}
        activeSpec={activeSpec}
        label={label}
        compact={compact}
        disabled={disabled}
        onSelect={handleSelect}
      />
    </div>
  )
}

/**
 * 按生成环节选文本/视觉模型。首项显示当前默认解析结果，
 * 手选后由调用方写进 StagePick（本机持久化）；同时支持可选 storageKey。
 * compact：上沿上下文带里只显示模型名，完整信息放在 title，避免下拉撑宽整条带。
 */
export function StageModelSelect({
  stage,
  label = '模型',
  settings,
  pick,
  onChange,
  className = 'wb-field',
  disabled,
  compact,
  storageKey,
}: {
  stage: Stage
  label?: string
  settings: AppSettings | null
  pick?: StagePick
  onChange: (stage: Stage, key: string) => void
  className?: string
  disabled?: boolean
  compact?: boolean
  /** 可选：独立按功能维度记住本环节手选模型 */
  storageKey?: string
}) {
  const list = useMemo(() => stageModelEntries(settings, stage), [settings, stage])
  const value = pick?.[stage] || ''
  const pricingCap = stageToPricingCap(stage)
  const prefGroup = resolveModelPrefGroup(pricingCap)
  // 解析「不带本次手选」时的默认命中结果，确保「跟随全局默认」行展示真实默认模型
  const defaultResolution = useMemo(() => resolveStageModel(settings, stage, undefined), [settings, stage])
  const defEntry = defaultResolution.entry
  const defHint = useMemo(() => stageDefaultLabel(settings, stage, undefined), [settings, stage])
  const defWarn = !defEntry || Boolean(defaultResolution.invalidKey)

  const hydratedScopeRef = useRef<string>('')
  const scopeId = `${storageKey || ''}::${stage}::${prefGroup}`
  useEffect(() => {
    if (hydratedScopeRef.current === scopeId) return
    if (!list.length) return
    hydratedScopeRef.current = scopeId
    if (value) return
    const candidates = [
      storageKey ? readStoredModelKey(storageKey) : '',
      readGlobalModelPref(pricingCap),
    ].filter(Boolean)
    for (const saved of candidates) {
      const hit = list.find((m) => m.key === saved)
      if (hit && resolveModelAvailability(hit, settings)) {
        onChange(stage, saved)
        return
      }
    }
  }, [scopeId, storageKey, pricingCap, list, value, settings, stage, onChange])

  useEffect(() => {
    if (typeof window === 'undefined') return
    const applySyncedKey = (nextKey: string) => {
      if (nextKey === value || !nextKey) return
      const hit = list.find((m) => m.key === nextKey)
      if (hit && resolveModelAvailability(hit, settings)) {
        hydratedScopeRef.current = scopeId
        if (storageKey) writeStoredModelKey(storageKey, nextKey)
        onChange(stage, nextKey)
      }
    }
    const onPrefEvent = (e: Event) => {
      const detail = (e as CustomEvent<{ group?: string; key?: string }>).detail
      if (!detail || detail.group !== prefGroup) return
      applySyncedKey(String(detail.key || '').trim())
    }
    const prefStorageKey = `sb-model-pref-${prefGroup}`
    const onStorage = (e: StorageEvent) => {
      if (e.key !== prefStorageKey) return
      applySyncedKey(String(e.newValue || '').trim())
    }
    window.addEventListener(MODEL_PREF_CHANGE_EVENT, onPrefEvent)
    window.addEventListener('storage', onStorage)
    return () => {
      window.removeEventListener(MODEL_PREF_CHANGE_EVENT, onPrefEvent)
      window.removeEventListener('storage', onStorage)
    }
  }, [prefGroup, scopeId, storageKey, list, value, settings, stage, onChange])

  const handleSelect = useCallback(
    (key: string) => {
      hydratedScopeRef.current = scopeId
      if (storageKey) {
        writeStoredModelKey(storageKey, key)
      }
      writeGlobalModelPref(pricingCap, key)
      onChange(stage, key)
    },
    [scopeId, storageKey, pricingCap, stage, onChange],
  )

  return (
    <div
      className={className}
      data-stage-model-select={stage}
      title={`${label}：${stageDefaultLabel(settings, stage, pick)}\n默认来自设置页的「生成环节默认模型」，手选只保存在本机`}
    >
      <span className="label">{label}</span>
      <ModelPickerPopover
        settings={settings}
        list={list}
        value={value}
        defaultEntry={defEntry}
        defaultHint={defHint}
        defaultWarn={defWarn}
        pricingCap={stageToPricingCap(stage)}
        label={label}
        compact={compact}
        disabled={disabled || list.length === 0}
        onSelect={handleSelect}
      />
    </div>
  )
}
