import { useEffect, useMemo, useState } from 'react'
import { listSkillTexts } from './skills/api'
import type { SkillTextRecord } from './skills/types'
import './skillSelect.css'

export type SkillAssetKind = 'character' | 'scene' | 'prop' | 'whitebox'

export const RECOMMENDED_SKILL_IDS: Record<SkillAssetKind, readonly string[]> = {
  character: ['character-refs', 'hell-grind-ai-cinema-suite', 'short-drama-assets'],
  scene: ['novel-art', 'short-drama-assets', 'hell-grind-ai-cinema-suite'],
  prop: ['novel-art', 'short-drama-assets', 'hell-grind-ai-cinema-suite'],
  whitebox: [
    'whitebox-to-video-pipeline',
    'scenario-blender-previs-storyboard',
    'scenario-blender-blockout',
    'shot-by-shot-visualization',
  ],
}

export const SKILL_STORAGE_KEYS: Record<SkillAssetKind, string> = {
  character: 'storyboard-skill-select-character',
  scene: 'storyboard-skill-select-scene',
  prop: 'storyboard-skill-select-prop',
  whitebox: 'storyboard-skill-select-whitebox',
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
 * 统一素材生图技能选择器（对标 CapModelSelect / ImageResolutionSelect）：
 * - 从 /api/skills 动态拉取已安装技能
 * - 按 kind 智能置顶推荐技能，并提供「不使用技能（原文直出）」选项
 * - 支持 compact 紧凑模式、语义 Token 与 localStorage 记忆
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

  const sorted = useMemo(() => sortSkillsForKind(records, kind), [records, kind])
  const recommended = useMemo(() => sorted.filter((s) => s.recommended), [sorted])
  const others = useMemo(() => sorted.filter((s) => !s.recommended), [sorted])

  const activeItem = useMemo(() => sorted.find((s) => s.id === value) ?? null, [sorted, value])

  const effectiveStorageKey = storageKey ?? SKILL_STORAGE_KEYS[kind]

  const handleChange = (next: string) => {
    onChange(next)
    if (effectiveStorageKey) writeStoredSkillId(effectiveStorageKey, next)
  }

  return (
    <label
      className={`sks-root${compact ? ' is-compact' : ''}${value ? ' is-active' : ''}${className ? ` ${className}` : ''}`}
      data-skill-select
      data-skill-kind={kind}
      data-skill-value={value}
      title={
        activeItem
          ? `${activeItem.name} (${activeItem.id})${activeItem.description ? `\n${activeItem.description}` : ''}`
          : '不使用技能，直接使用当前原文提示词生图'
      }
    >
      {label ? <span className="sks-label">{label}</span> : null}
      <div className="sks-select-wrap">
        <select
          className="sks-select"
          aria-label={ariaLabel}
          disabled={disabled || loading}
          value={value}
          onChange={(e) => handleChange(e.target.value)}
        >
          <option value="">不使用技能（原文直出）</option>
          {recommended.length > 0 ? (
            <optgroup label="推荐技能">
              {recommended.map((s) => (
                <option key={s.id} value={s.id}>
                  ★ {s.name}
                </option>
              ))}
            </optgroup>
          ) : null}
          {others.length > 0 ? (
            <optgroup label="全部已安装技能">
              {others.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </optgroup>
          ) : null}
        </select>
      </div>
    </label>
  )
}

export default SkillSelect
