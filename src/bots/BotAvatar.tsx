import { useEffect, useState, useSyncExternalStore } from 'react'
import type { CSSProperties } from 'react'
import { RotateCcw } from 'lucide-react'

// ============================================================================
// 10 套预置专家卡通形象体系（严格对齐 docs/ui-bots-cartoon-cards.md）
// ============================================================================

export type BotAvatarId =
  | 'director'
  | 'blender3d'
  | 'writer'
  | 'storyboard'
  | 'voice'
  | 'pm'
  | 'dev'
  | 'qa'
  | 'designer'
  | 'ops'

export interface BotAvatarPreset {
  id: BotAvatarId
  label: string
  shortLabel: string
  role: string
  src: string
  builtinIds: readonly string[]
  keywords: readonly string[]
}

export const BOT_AVATAR_PRESETS: readonly BotAvatarPreset[] = [
  {
    id: 'director',
    label: '全能漫剧导演',
    shortLabel: '导演',
    role: '全能漫剧导演',
    src: '/bot-avatars/director.png',
    builtinIds: ['expert-omni', 'omni', 'director', 'bot-director'],
    keywords: ['导演', '总控', '总导', '主控', 'omni', 'director'],
  },
  {
    id: 'blender3d',
    label: '3D / Blender 导演',
    shortLabel: '3D导演',
    role: '3D / Blender 导演',
    src: '/bot-avatars/blender3d.png',
    builtinIds: ['expert-blender', 'blender', 'blender3d', 'bot-blender'],
    keywords: ['blender', '3d', '三维', '场景三维', '建模', '渲染'],
  },
  {
    id: 'writer',
    label: '资深编剧',
    shortLabel: '编剧',
    role: '资深编剧',
    src: '/bot-avatars/writer.png',
    builtinIds: ['expert-writer', 'writer', 'screenwriter', 'bot-writer'],
    keywords: ['编剧', '剧本', '文案', '台词', '故事', '剧作', 'writer', 'script'],
  },
  {
    id: 'storyboard',
    label: '分镜导演',
    shortLabel: '分镜',
    role: '分镜导演',
    src: '/bot-avatars/storyboard.png',
    builtinIds: ['expert-storyboard', 'storyboard', 'bot-storyboard'],
    keywords: ['分镜', '镜头', '画面', '运镜', '构图', 'storyboard', 'shot'],
  },
  {
    id: 'voice',
    label: '配音与音效师',
    shortLabel: '配音',
    role: '配音与音效师',
    src: '/bot-avatars/voice.png',
    builtinIds: ['expert-voice', 'voice', 'audio', 'bot-voice'],
    keywords: ['配音', '音色', '音频', '音效', '声优', '旁白', '语音', 'tts', 'voice', 'audio'],
  },
  {
    id: 'pm',
    label: '产品 / 项目经理',
    shortLabel: '产品PM',
    role: '产品 / 项目经理',
    src: '/bot-avatars/pm.png',
    builtinIds: ['expert-pm', 'pm', 'product', 'bot-pm'],
    keywords: ['产品', '项目经理', '需求', '排期', '进度', 'product', 'manager', 'pm'],
  },
  {
    id: 'dev',
    label: '开发工程师',
    shortLabel: '开发',
    role: '开发工程师',
    src: '/bot-avatars/dev.png',
    builtinIds: ['expert-dev', 'dev', 'developer', 'engineer', 'bot-dev'],
    keywords: ['开发', '前端', '后端', '架构', '全栈', '程序', '代码', '工程师', 'frontend', 'backend', 'dev', 'engineer'],
  },
  {
    id: 'qa',
    label: '测试验收专家',
    shortLabel: '测试QA',
    role: '测试验收专家',
    src: '/bot-avatars/qa.png',
    builtinIds: ['expert-qa', 'qa', 'tester', 'bot-qa'],
    keywords: ['测试', '验收', '质检', '质量', '评审', 'qa', 'test', 'verify'],
  },
  {
    id: 'designer',
    label: '美工 / UI 设计师',
    shortLabel: '美工设计',
    role: '美工 / UI 设计师',
    src: '/bot-avatars/designer.png',
    builtinIds: ['expert-designer', 'designer', 'ui', 'art', 'bot-designer'],
    keywords: ['美工', '设计', '视觉', '美术', '原画', '插画', '画风', 'ui', 'ux', 'designer', 'design'],
  },
  {
    id: 'ops',
    label: '运维 / 审批专家',
    shortLabel: '运维审批',
    role: '运维 / 审批专家',
    src: '/bot-avatars/ops.png',
    builtinIds: ['expert-ops', 'ops', 'devops', 'bot-ops'],
    keywords: ['运维', '审批', '部署', '发布', '安全', '风控', 'ops', 'devops', 'deploy'],
  },
] as const

const PRESET_BY_ID = new Map<BotAvatarId, BotAvatarPreset>(
  BOT_AVATAR_PRESETS.map((preset) => [preset.id, preset]),
)

export function isBotAvatarId(value?: string | null): value is BotAvatarId {
  if (!value) return false
  return PRESET_BY_ID.has(value.trim() as BotAvatarId)
}

export function getBotAvatarPreset(id?: string | null): BotAvatarPreset | undefined {
  if (!id) return undefined
  return PRESET_BY_ID.get(id.trim() as BotAvatarId)
}

// ============================================================================
// localStorage 轻量兜底缓存（兼容后端尚未持久化 avatarId 时刷新不丢且全局联动）
// ============================================================================

const AVATAR_STORAGE_KEY = 'storyboard.botAvatarOverrides.v1'
const AVATAR_CHANGE_EVENT = 'storyboard:bot-avatar-overrides-changed'

let overrideStoreVersion = 0
const overrideListeners = new Set<() => void>()

function emitOverrideChange(): void {
  overrideStoreVersion += 1
  for (const fn of overrideListeners) {
    try {
      fn()
    } catch {
      // ignore subscriber errors
    }
  }
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(AVATAR_CHANGE_EVENT))
  }
}

function readOverrideMap(): Record<string, BotAvatarId> {
  if (typeof window === 'undefined') return {}
  try {
    const raw = window.localStorage.getItem(AVATAR_STORAGE_KEY)
    if (!raw) return {}
    const parsed = JSON.parse(raw) as Record<string, unknown>
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
    const next: Record<string, BotAvatarId> = {}
    for (const [k, v] of Object.entries(parsed)) {
      if (typeof v === 'string' && isBotAvatarId(v)) {
        next[k] = v
      }
    }
    return next
  } catch {
    return {}
  }
}

export function getStoredBotAvatarOverride(botId?: string | null): BotAvatarId | undefined {
  const key = String(botId || '').trim()
  if (!key) return undefined
  return readOverrideMap()[key]
}

export function setStoredBotAvatarOverride(botId?: string | null, avatarId?: string | null): void {
  const key = String(botId || '').trim()
  if (!key || typeof window === 'undefined') return
  const map = readOverrideMap()
  const clean = typeof avatarId === 'string' ? avatarId.trim() : ''
  if (clean && isBotAvatarId(clean)) {
    if (map[key] === clean) return
    map[key] = clean
  } else {
    if (!(key in map)) return
    delete map[key]
  }
  try {
    window.localStorage.setItem(AVATAR_STORAGE_KEY, JSON.stringify(map))
  } catch {
    // ignore quota / privacy mode errors
  }
  emitOverrideChange()
}

function subscribeOverrideStore(listener: () => void): () => void {
  overrideListeners.add(listener)
  if (typeof window === 'undefined') {
    return () => {
      overrideListeners.delete(listener)
    }
  }
  const onStorage = (e: StorageEvent) => {
    if (e.key === AVATAR_STORAGE_KEY) {
      overrideStoreVersion += 1
      listener()
    }
  }
  window.addEventListener('storage', onStorage)
  return () => {
    overrideListeners.delete(listener)
    window.removeEventListener('storage', onStorage)
  }
}

function getOverrideStoreSnapshot(): number {
  return overrideStoreVersion
}

// ============================================================================
// resolveBotAvatar(bot) 匹配规则：
// 显式 avatarId / avatar / avatarUrl -> 本地缓存覆盖 -> 内置 ID -> 关键词 -> 稳定哈希兜底
// ============================================================================

export interface BotAvatarInput {
  id?: string
  name?: string
  description?: string
  avatarId?: string
  avatar?: string
  avatarUrl?: string
  iconUrl?: string
}

export interface ResolvedBotAvatar {
  id: BotAvatarId | null
  src: string
  label: string
  shortLabel: string
  source: 'explicit' | 'custom-url' | 'stored' | 'builtin' | 'keyword' | 'hash'
}

function isUrlLike(value?: string | null): boolean {
  if (!value) return false
  const s = value.trim()
  return (
    s.startsWith('/') ||
    s.startsWith('http://') ||
    s.startsWith('https://') ||
    s.startsWith('data:image/') ||
    s.startsWith('blob:')
  )
}

function matchesKeyword(haystack: string, keyword: string): boolean {
  if (!haystack || !keyword) return false
  // 纯 ASCII 短词（如 pm / qa / ui / 3d / dev / ops）做词边界或独立片段匹配，避免误命中英文单词子串
  if (/^[a-z0-9]+$/i.test(keyword)) {
    const escaped = keyword.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    const re = new RegExp(`(^|[^a-z0-9])${escaped}($|[^a-z0-9])`, 'i')
    return re.test(haystack)
  }
  return haystack.includes(keyword)
}

function matchPresetByText(text: string): BotAvatarPreset | undefined {
  const norm = text.trim().toLowerCase()
  if (!norm) return undefined
  for (const preset of BOT_AVATAR_PRESETS) {
    if (preset.keywords.some((kw) => matchesKeyword(norm, kw.toLowerCase()))) {
      return preset
    }
  }
  return undefined
}

function stableHashIndex(seed: string, length: number): number {
  let hash = 2166136261
  for (let i = 0; i < seed.length; i += 1) {
    hash ^= seed.charCodeAt(i)
    hash = Math.imul(hash, 16777619)
  }
  return (hash >>> 0) % length
}

export function resolveAutoBotAvatar(bot?: BotAvatarInput | null): ResolvedBotAvatar {
  const idStr = String(bot?.id || '').trim().toLowerCase()
  const nameStr = String(bot?.name || '').trim()
  const descStr = String(bot?.description || '').trim()

  // 1. 内置 ID 映射
  if (idStr) {
    for (const preset of BOT_AVATAR_PRESETS) {
      if (preset.builtinIds.some((bid) => idStr === bid || idStr.startsWith(`${bid}-`))) {
        return {
          id: preset.id,
          src: preset.src,
          label: preset.label,
          shortLabel: preset.shortLabel,
          source: 'builtin',
        }
      }
    }
  }

  // 2. 名称关键词优先，再看描述关键词与 ID 关键词
  const nameHit = matchPresetByText(nameStr)
  if (nameHit) {
    return {
      id: nameHit.id,
      src: nameHit.src,
      label: nameHit.label,
      shortLabel: nameHit.shortLabel,
      source: 'keyword',
    }
  }

  const descHit = matchPresetByText(descStr)
  if (descHit) {
    return {
      id: descHit.id,
      src: descHit.src,
      label: descHit.label,
      shortLabel: descHit.shortLabel,
      source: 'keyword',
    }
  }

  const idHit = matchPresetByText(idStr)
  if (idHit) {
    return {
      id: idHit.id,
      src: idHit.src,
      label: idHit.label,
      shortLabel: idHit.shortLabel,
      source: 'keyword',
    }
  }

  // 3. 稳定哈希兜底落入 10 套形象之一
  const seed = idStr || nameStr || 'bot'
  const fallback = BOT_AVATAR_PRESETS[stableHashIndex(seed, BOT_AVATAR_PRESETS.length)]
  return {
    id: fallback.id,
    src: fallback.src,
    label: fallback.label,
    shortLabel: fallback.shortLabel,
    source: 'hash',
  }
}

export function resolveBotAvatar(
  bot?: BotAvatarInput | null,
  options?: { ignoreStoredOverride?: boolean },
): ResolvedBotAvatar {
  const explicitAvatarId = String(bot?.avatarId || '').trim()
  if (isBotAvatarId(explicitAvatarId)) {
    const preset = PRESET_BY_ID.get(explicitAvatarId)!
    return {
      id: preset.id,
      src: preset.src,
      label: preset.label,
      shortLabel: preset.shortLabel,
      source: 'explicit',
    }
  }

  const avatarField = String(bot?.avatar || '').trim()
  if (isBotAvatarId(avatarField)) {
    const preset = PRESET_BY_ID.get(avatarField)!
    return {
      id: preset.id,
      src: preset.src,
      label: preset.label,
      shortLabel: preset.shortLabel,
      source: 'explicit',
    }
  }
  if (isUrlLike(avatarField)) {
    return {
      id: null,
      src: avatarField,
      label: bot?.name || '自定义形象',
      shortLabel: '自定义',
      source: 'custom-url',
    }
  }

  const explicitUrl = String(bot?.avatarUrl || '').trim()
  if (isUrlLike(explicitUrl)) {
    return {
      id: null,
      src: explicitUrl,
      label: bot?.name || '自定义形象',
      shortLabel: '自定义',
      source: 'custom-url',
    }
  }

  if (!options?.ignoreStoredOverride && bot?.id) {
    const stored = getStoredBotAvatarOverride(bot.id)
    if (stored) {
      const preset = PRESET_BY_ID.get(stored)!
      return {
        id: preset.id,
        src: preset.src,
        label: preset.label,
        shortLabel: preset.shortLabel,
        source: 'stored',
      }
    }
  }

  return resolveAutoBotAvatar(bot)
}

export function getInitialBotAvatarId(bot?: BotAvatarInput | null): string {
  if (!bot) return ''
  if (isBotAvatarId(bot.avatarId)) return bot.avatarId
  if (isBotAvatarId(bot.avatar)) return bot.avatar
  const stored = getStoredBotAvatarOverride(bot.id)
  if (stored) return stored
  return ''
}

// ============================================================================
// 首字降级辅助函数（仅图片 onError 时触发）
// ============================================================================

function fallbackInitial(name?: string, id?: string): string {
  const s = String(name || id || '?').trim()
  return s ? s.slice(0, 1).toUpperCase() : '?'
}

const FALLBACK_TONES = ['is-tone-accent', 'is-tone-ok', 'is-tone-warn', 'is-tone-neutral'] as const

function fallbackToneClass(seed?: string): string {
  const s = String(seed || 'bot')
  let hash = 0
  for (let i = 0; i < s.length; i += 1) {
    hash = (hash * 31 + s.charCodeAt(i)) | 0
  }
  return FALLBACK_TONES[Math.abs(hash) % FALLBACK_TONES.length]
}

function radiusForSize(size: number): number {
  if (size >= 56) return 14
  if (size >= 40) return 10
  if (size >= 28) return 8
  return 6
}

function fontSizeForSize(size: number): number {
  if (size >= 56) return 22
  if (size >= 40) return 16
  if (size >= 28) return 12
  if (size >= 24) return 11.5
  return 10.5
}

// ============================================================================
// <BotAvatar /> 统一专家卡通头像组件
// ============================================================================

export type BotAvatarStatus = 'streaming' | 'background' | 'needs_you' | 'paused' | 'idle'

export interface BotAvatarProps {
  bot?: BotAvatarInput | null
  /** 直接覆盖展示的预置形象 ID（常用于挑选器与实时预览） */
  avatarId?: string
  /** 当未传入完整 bot 对象时，可直接传入 id 与 name */
  id?: string
  name?: string
  /** 像素尺寸（规范：64 人物卡 / 44 挑选器 / 28 列表与消息流 / 26 私聊顶栏 / 22 @候选） */
  size?: number
  /** 可选右下角 8px 状态微点 */
  status?: BotAvatarStatus
  /** 是否在父级卡片 hover 时启用人物轻缩放（1.04） */
  hoverZoom?: boolean
  /** 外层附加类名 */
  className?: string
  /** 无障碍替代文本 */
  alt?: string
  /** 是否纯装饰（默认 true） */
  decorative?: boolean
}

export function BotAvatar({
  bot,
  avatarId,
  id,
  name,
  size = 28,
  status,
  hoverZoom = false,
  className = '',
  alt,
  decorative = true,
}: BotAvatarProps) {
  // 订阅 localStorage 形象覆盖变化，确保在任意页面修改形象后群聊/私聊立即同步
  useSyncExternalStore(subscribeOverrideStore, getOverrideStoreSnapshot, getOverrideStoreSnapshot)

  const mergedInput: BotAvatarInput = {
    id: id ?? bot?.id,
    name: name ?? bot?.name,
    description: bot?.description,
    avatarId: avatarId ?? bot?.avatarId,
    avatar: bot?.avatar,
    avatarUrl: bot?.avatarUrl,
    iconUrl: bot?.iconUrl,
  }

  const resolved = resolveBotAvatar(mergedInput, {
    // 若显式传入了空字符串 avatarId（预览自动匹配），跳过本地覆盖
    ignoreStoredOverride: avatarId === '',
  })

  const [imgError, setImgError] = useState(false)

  useEffect(() => {
    setImgError(false)
  }, [resolved.src])

  const radius = radiusForSize(size)
  const fontSize = fontSizeForSize(size)
  const displayName = mergedInput.name || mergedInput.id || resolved.label || 'Bot'
  const toneClass = fallbackToneClass(mergedInput.id || displayName)

  const wrapStyle: CSSProperties = {
    width: size,
    height: size,
    minWidth: size,
    minHeight: size,
    ['--bot-avatar-radius' as string]: `${radius}px`,
  }

  const frameStyle: CSSProperties = {
    borderRadius: radius,
    fontSize,
  }

  const classes = [
    'bot-avatar-root',
    size >= 56 ? 'is-portrait' : '',
    hoverZoom ? 'is-hover-zoom' : '',
    imgError ? `is-fallback ${toneClass}` : 'is-image',
    className,
  ]
    .filter(Boolean)
    .join(' ')

  return (
    <span
      className={classes}
      style={wrapStyle}
      aria-hidden={decorative ? 'true' : undefined}
    >
      <span className="bot-avatar-frame" style={frameStyle}>
        {!imgError && resolved.src ? (
          <img
            className="bot-avatar-img"
            src={resolved.src}
            alt={decorative ? '' : alt || displayName}
            loading="lazy"
            decoding="async"
            draggable={false}
            onError={() => setImgError(true)}
          />
        ) : (
          <span className="bot-avatar-fallback-char">
            {fallbackInitial(mergedInput.name, mergedInput.id)}
          </span>
        )}
      </span>
      {status && (
        <span
          className={`bot-avatar-status is-${status}`}
          aria-hidden="true"
        />
      )}
    </span>
  )
}

// ============================================================================
// <BotAvatarPicker /> 10 格专家卡通形象可视化挑选器（用于新建 / 编辑弹窗顶部）
// ============================================================================

export interface BotAvatarPickerProps {
  /** 显式选中的 avatarId，空字符串表示「自动匹配」 */
  value: string
  /** 当前表单内的 bot 信息，用于实时计算自动匹配预览 */
  botPreview: BotAvatarInput
  onChange: (nextAvatarId: string) => void
  disabled?: boolean
}

export function BotAvatarPicker({
  value,
  botPreview,
  onChange,
  disabled = false,
}: BotAvatarPickerProps) {
  const autoResolved = resolveAutoBotAvatar(botPreview)
  const explicitPreset = isBotAvatarId(value) ? getBotAvatarPreset(value) : undefined
  const activeId = explicitPreset ? explicitPreset.id : autoResolved.id
  const isManual = Boolean(explicitPreset)

  return (
    <div className="bot-avatar-picker">
      <div className="bot-avatar-picker-head">
        <div className="bot-avatar-picker-title-group">
          <span className="bot-avatar-picker-label">专家形象</span>
          <span className="bot-avatar-picker-current">
            {isManual
              ? `已选：${explicitPreset?.label}`
              : `自动匹配：${autoResolved.label}`}
          </span>
        </div>
        {isManual && (
          <button
            type="button"
            className="bot-avatar-picker-reset"
            disabled={disabled}
            onClick={() => onChange('')}
            title="恢复按名称与简介自动匹配"
          >
            <RotateCcw size={11} aria-hidden="true" />
            <span>恢复自动</span>
          </button>
        )}
      </div>

      <div
        className="bot-avatar-picker-grid"
        role="radiogroup"
        aria-label="选择专家卡通形象"
      >
        {BOT_AVATAR_PRESETS.map((preset) => {
          const isSelected = activeId === preset.id
          return (
            <button
              key={preset.id}
              type="button"
              role="radio"
              aria-checked={isSelected}
              disabled={disabled}
              className={`bot-avatar-picker-item ${isSelected ? 'is-selected' : ''} ${
                isSelected && !isManual ? 'is-auto' : ''
              }`}
              title={`${preset.label}（${preset.id}）`}
              aria-label={`${preset.label}${isSelected ? '，已选中' : ''}`}
              onClick={() => onChange(preset.id)}
            >
              <BotAvatar
                avatarId={preset.id}
                name={preset.shortLabel}
                size={44}
                className="bot-avatar-picker-thumb"
              />
              <span className="bot-avatar-picker-name">{preset.shortLabel}</span>
            </button>
          )
        })}
      </div>
    </div>
  )
}

export default BotAvatar
