import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Check, ChevronDown, ChevronUp } from 'lucide-react'
import { listSkillTexts } from './skills/api'
import type { SkillTextRecord } from './skills/types'
import './skillSelect.css'

export type SkillAssetKind = 'character' | 'scene' | 'prop' | 'costume' | 'whitebox' | 'grid_panel_refine'

/**
 * 场景化精准白名单：默认仅展示与当前场景强相关的技能，彻底隐藏无关项
 */
export const RECOMMENDED_SKILL_IDS: Record<SkillAssetKind, readonly string[]> = {
  character: ['character-refs', 'hell-grind-ai-cinema-suite', 'short-drama-assets'],
  scene: ['novel-art', 'short-drama-assets', 'hell-grind-ai-cinema-suite'],
  prop: ['novel-art', 'short-drama-assets', 'hell-grind-ai-cinema-suite'],
  costume: ['costume-concept-sheet', 'costume-vton-styling'],
  whitebox: [
    'whitebox-to-video-pipeline',
    'scenario-blender-previs-storyboard',
    'scenario-blender-blockout',
    'shot-by-shot-visualization',
    'novel-staging',
  ],
  grid_panel_refine: [
    'storyboard-panel-refine',
    'grid-storyboard-plan',
    'shot-by-shot-visualization',
    'hell-grind-ai-cinema-suite',
  ],
}

export const SKILL_STORAGE_KEYS: Record<SkillAssetKind, string> = {
  character: 'storyboard-skill-select-character',
  scene: 'storyboard-skill-select-scene',
  prop: 'storyboard-skill-select-prop',
  costume: 'storyboard-skill-select-costume',
  whitebox: 'storyboard-skill-select-whitebox',
  grid_panel_refine: 'storyboard-skill-select-grid-panel-refine',
}

export type SkillOptionItem = {
  id: string
  name: string
  description: string
  recommended: boolean
  source: SkillTextRecord['source']
}

/** 从 SKILL.md frontmatter 提取 name 与 description（轻量解析，不依赖重型 parser） */
export function parseSkillMeta(record: Pick<SkillTextRecord, 'id' | 'text' | 'source' | 'skillhub'>): {
  id: string
  name: string
  description: string
  source: SkillTextRecord['source']
} {
  const text = String(record.text || '')
  let name = record.skillhub?.name || record.id
  let description = ''
  const fm = text.match(/^---\r?\n([\s\S]*?)\r?\n---/)
  if (fm) {
    const block = fm[1]
    const nameMatch = block.match(/^\s*name:\s*(.+?)\s*$/m)
    if (nameMatch) {
      const cleaned = nameMatch[1].replace(/^['"]|['"]$/g, '').trim()
      if (cleaned) name = cleaned
    }
    const descMatch = block.match(/^\s*description:\s*(.+?)\s*$/m)
    if (descMatch) {
      const cleaned = descMatch[1].replace(/^['"]|['"]$/g, '').trim()
      if (cleaned && cleaned !== '|' && cleaned !== '>') description = cleaned
    }
  }
  return { id: record.id, name, description, source: record.source }
}

/**
 * 按 kind 对已安装技能排序：
 * 1) 命中 RECOMMENDED_SKILL_IDS[kind] 的技能按推荐顺序置顶，并标记 recommended = true
 * 2) 其余技能按 id 字母序排列
 */
export function sortSkillsForKind(
  records: Pick<SkillTextRecord, 'id' | 'text' | 'source' | 'skillhub'>[],
  kind: SkillAssetKind,
): SkillOptionItem[] {
  const recList = RECOMMENDED_SKILL_IDS[kind] ?? []
  const recRank = new Map<string, number>()
  recList.forEach((id, idx) => recRank.set(id, idx))

  const items: SkillOptionItem[] = records.map((r) => {
    const meta = parseSkillMeta(r)
    return {
      ...meta,
      recommended: recRank.has(meta.id),
    }
  })

  items.sort((a, b) => {
    const ra = recRank.has(a.id) ? (recRank.get(a.id) as number) : Number.POSITIVE_INFINITY
    const rb = recRank.has(b.id) ? (recRank.get(b.id) as number) : Number.POSITIVE_INFINITY
    if (ra !== rb) return ra - rb
    return a.id.localeCompare(b.id)
  })
  return items
}

/**
 * 按场景白名单过滤技能：
 * - showAll = false 时仅返回白名单内技能（若当前选中的 value 不在白名单内，也保留该项避免显示断档）
 * - showAll = true 时返回全部已安装技能
 */
export function filterSkillsForKind(
  records: Pick<SkillTextRecord, 'id' | 'text' | 'source' | 'skillhub'>[],
  kind: SkillAssetKind,
  showAll = false,
  currentValue = '',
): { visible: SkillOptionItem[]; hidden: SkillOptionItem[]; total: number } {
  const sorted = sortSkillsForKind(records, kind)
  const recommended = sorted.filter((s) => s.recommended)
  const others = sorted.filter((s) => !s.recommended)
  if (showAll) {
    return { visible: sorted, hidden: [], total: sorted.length }
  }
  const activeOutside = currentValue ? others.find((s) => s.id === currentValue) : undefined
  const visible = activeOutside ? [...recommended, activeOutside] : recommended
  const hidden = activeOutside ? others.filter((s) => s.id !== activeOutside.id) : others
  return { visible, hidden, total: sorted.length }
}

export function readStoredSkillId(storageKey: string, fallback = ''): string {
  if (typeof window === 'undefined' || !storageKey) return fallback
  try {
    const raw = window.localStorage.getItem(storageKey)
    return raw === null ? fallback : raw
  } catch {
    return fallback
  }
}

export function writeStoredSkillId(storageKey: string, value: string): void {
  if (typeof window === 'undefined' || !storageKey) return
  try {
    window.localStorage.setItem(storageKey, value)
  } catch {
    /* ignore storage errors */
  }
}

let cachedSkillRecords: SkillTextRecord[] | null = null
let inflightSkillsPromise: Promise<SkillTextRecord[]> | null = null

async function loadInstalledSkillsCached(): Promise<SkillTextRecord[]> {
  if (cachedSkillRecords) return cachedSkillRecords
  if (!inflightSkillsPromise) {
    inflightSkillsPromise = listSkillTexts()
      .then((list) => {
        cachedSkillRecords = list
        return list
      })
      .finally(() => {
        inflightSkillsPromise = null
      })
  }
  return inflightSkillsPromise
}

export type SkillSelectProps = {
  kind: SkillAssetKind
  /** 当前选中的技能 id；空字符串表示「不使用技能（原文直出）」 */
  value: string
  onChange: (nextSkillId: string) => void
  label?: string
  compact?: boolean
  disabled?: boolean
  storageKey?: string
  className?: string
  ariaLabel?: string
}

/**
 * 场景化精准过滤技能选择器：
 * - 默认严格按场景白名单展示相关技能，彻底隐藏无关项
 * - 下拉菜单最底部提供极简折叠「显示全部 N 个技能 ▾」逃生口，点开才展开全部技能
 */
export function SkillSelect({
  kind,
  value,
  onChange,
  label = '出图技能',
  compact = false,
  disabled = false,
  storageKey,
  className = '',
  ariaLabel = '选择出图技能',
}: SkillSelectProps) {
  const [records, setRecords] = useState<SkillTextRecord[]>(() => cachedSkillRecords ?? [])
  const [loading, setLoading] = useState<boolean>(() => !cachedSkillRecords)
  const [open, setOpen] = useState(false)
  const [showAll, setShowAll] = useState(false)
  const [menuPos, setMenuPos] = useState<{
    top: number
    left: number
    minWidth: number
    maxHeight: number
  } | null>(null)
  const rootRef = useRef<HTMLDivElement | null>(null)
  const triggerRef = useRef<HTMLButtonElement | null>(null)
  const menuRef = useRef<HTMLDivElement | null>(null)

  const updateMenuPos = useCallback(() => {
    const trigger = triggerRef.current
    if (!trigger) return
    const rect = trigger.getBoundingClientRect()
    const margin = 8
    const gap = 4
    const minWidth = Math.max(220, Math.min(300, Math.round(rect.width)))
    const measuredWidth = menuRef.current?.offsetWidth || minWidth
    const maxLeft = Math.max(margin, window.innerWidth - measuredWidth - margin)
    const left = Math.max(margin, Math.min(rect.left, maxLeft))
    const spaceBelow = window.innerHeight - rect.bottom - margin - gap
    const spaceAbove = rect.top - margin - gap
    const openUpward = spaceBelow < 180 && spaceAbove > spaceBelow
    if (openUpward) {
      const maxHeight = Math.max(140, Math.min(360, spaceAbove))
      const measuredHeight = menuRef.current?.offsetHeight || Math.min(260, maxHeight)
      const top = Math.max(margin, rect.top - gap - Math.min(measuredHeight, maxHeight))
      setMenuPos({ top, left, minWidth, maxHeight })
    } else {
      const maxHeight = Math.max(140, Math.min(360, spaceBelow))
      const top = Math.max(margin, Math.min(rect.bottom + gap, window.innerHeight - margin - 80))
      setMenuPos({ top, left, minWidth, maxHeight })
    }
  }, [])

  useEffect(() => {
    let alive = true
    if (cachedSkillRecords) {
      setRecords(cachedSkillRecords)
      setLoading(false)
      return () => {
        alive = false
      }
    }
    setLoading(true)
    loadInstalledSkillsCached()
      .then((list) => {
        if (!alive) return
        setRecords(list)
        setLoading(false)
      })
      .catch(() => {
        if (!alive) return
        setLoading(false)
      })
    return () => {
      alive = false
    }
  }, [])

  // 点击外部或按 Escape 关闭下拉菜单，同时在滚动/resize 时同步浮层位置
  useLayoutEffect(() => {
    if (!open) {
      setMenuPos(null)
      return
    }
    updateMenuPos()
  }, [open, showAll, updateMenuPos])

  useEffect(() => {
    if (!open) return
    const onPointerDown = (e: MouseEvent) => {
      const target = e.target as Node
      if (
        rootRef.current &&
        !rootRef.current.contains(target) &&
        (!menuRef.current || !menuRef.current.contains(target))
      ) {
        setOpen(false)
      }
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation()
        setOpen(false)
      }
    }
    const onViewportChange = () => updateMenuPos()
    document.addEventListener('mousedown', onPointerDown, true)
    document.addEventListener('keydown', onKeyDown, true)
    window.addEventListener('resize', onViewportChange)
    window.addEventListener('scroll', onViewportChange, true)
    return () => {
      document.removeEventListener('mousedown', onPointerDown, true)
      document.removeEventListener('keydown', onKeyDown, true)
      window.removeEventListener('resize', onViewportChange)
      window.removeEventListener('scroll', onViewportChange, true)
    }
  }, [open, updateMenuPos])

  // 每次关闭菜单时收起「显示全部」，保持日常零噪音
  useEffect(() => {
    if (!open) setShowAll(false)
  }, [open])

  const sorted = useMemo(() => sortSkillsForKind(records, kind), [records, kind])
  const { visible, hidden, total } = useMemo(
    () => filterSkillsForKind(records, kind, showAll, value),
    [records, kind, showAll, value],
  )

  const activeItem = useMemo(() => sorted.find((s) => s.id === value) ?? null, [sorted, value])
  const effectiveStorageKey = storageKey ?? SKILL_STORAGE_KEYS[kind]

  const handleSelect = (next: string) => {
    onChange(next)
    if (effectiveStorageKey) writeStoredSkillId(effectiveStorageKey, next)
    setOpen(false)
  }

  const triggerText = loading
    ? '加载技能…'
    : activeItem
      ? activeItem.name
      : '不使用技能（原文直出）'

  return (
    <div
      ref={rootRef}
      className={`sks-root${compact ? ' is-compact' : ''}${value ? ' is-active' : ''}${open ? ' is-open' : ''}${className ? ` ${className}` : ''}`}
      data-skill-select
      data-skill-kind={kind}
      data-skill-value={value}
      title={
        activeItem
          ? `${activeItem.name} (${activeItem.id})${activeItem.description ? `\n${activeItem.description}` : ''}`
          : '不使用技能，直接使用当前原文提示词'
      }
    >
      {label ? <span className="sks-label">{label}</span> : null}
      <div className="sks-select-wrap">
        <button
          ref={triggerRef}
          type="button"
          className="sks-trigger"
          aria-label={ariaLabel}
          aria-haspopup="listbox"
          aria-expanded={open}
          disabled={disabled || loading}
          onClick={() => setOpen((v) => !v)}
          data-skill-trigger
        >
          <span className="sks-trigger-text">{triggerText}</span>
          <ChevronDown size={12} className="sks-trigger-caret" aria-hidden="true" />
        </button>

        {open && menuPos && typeof document !== 'undefined'
          ? createPortal(
              <div
                ref={menuRef}
                className="sks-menu"
                role="listbox"
                aria-label={ariaLabel}
                data-skill-menu
                style={{
                  position: 'fixed',
                  top: `${menuPos.top}px`,
                  left: `${menuPos.left}px`,
                  minWidth: `${menuPos.minWidth}px`,
                  maxHeight: `${menuPos.maxHeight}px`,
                  zIndex: 1400,
                }}
              >
            <div className="sks-menu-list">
              <button
                type="button"
                role="option"
                aria-selected={value === ''}
                className={`sks-option${value === '' ? ' is-selected' : ''}`}
                onClick={() => handleSelect('')}
                data-skill-option=""
              >
                <span className="sks-option-main">
                  <span className="sks-option-name">不使用技能（原文直出）</span>
                </span>
                {value === '' ? <Check size={12} className="sks-option-check" aria-hidden="true" /> : null}
              </button>

              {visible.length > 0 ? (
                <div className="sks-group-label">{showAll ? '全部技能' : '当前场景推荐'}</div>
              ) : null}

              {visible.map((s) => {
                const selected = s.id === value
                return (
                  <button
                    key={s.id}
                    type="button"
                    role="option"
                    aria-selected={selected}
                    className={`sks-option${selected ? ' is-selected' : ''}`}
                    title={s.description || s.id}
                    onClick={() => handleSelect(s.id)}
                    data-skill-option={s.id}
                  >
                    <span className="sks-option-main">
                      <span className="sks-option-name">
                        {s.recommended ? '★ ' : ''}
                        {s.name}
                      </span>
                    </span>
                    {selected ? <Check size={12} className="sks-option-check" aria-hidden="true" /> : null}
                  </button>
                )
              })}
            </div>

            {hidden.length > 0 || showAll ? (
              <div className="sks-menu-footer">
                <button
                  type="button"
                  className="sks-show-all-btn"
                  onClick={() => setShowAll((v) => !v)}
                  data-skill-show-all
                >
                  {showAll ? (
                    <>
                      <span>收起其他技能</span>
                      <ChevronUp size={12} aria-hidden="true" />
                    </>
                  ) : (
                    <>
                      <span>显示全部 {total} 个技能</span>
                      <ChevronDown size={12} aria-hidden="true" />
                    </>
                  )}
                </button>
              </div>
            ) : null}
              </div>,
              document.body,
            )
          : null}
      </div>
    </div>
  )
}

export default SkillSelect
