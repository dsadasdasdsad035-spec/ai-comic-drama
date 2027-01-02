import React, { useMemo, useState } from 'react'
import {
  CAMERA_LEXICON_META,
  CameraLexiconIcon,
  type CameraLexiconGroupId,
  type CameraLexiconItemMeta,
} from './CameraLexiconIcons'
import './cameraLexicon.css'

export type CameraLexiconTabGroup = {
  id: CameraLexiconGroupId
  label: string
  itemIds: string[]
}

/** 5 大类完整电影词汇分组（含运镜，适用于整集白模预演等全功能场景） */
export const DEFAULT_CAMERA_LEXICON_GROUPS: CameraLexiconTabGroup[] = [
  {
    id: 'geometry',
    label: '几何',
    itemIds: [
      'rule_of_thirds',
      'frame_in_frame',
      'leading_lines',
      'diagonal_tension',
      'negative_space',
      'looking_room',
      'triangular',
      'center_symmetry',
    ],
  },
  {
    id: 'depth',
    label: '景深',
    itemIds: ['blurred_foreground', 'shallow_dof', 'deep_focus', 'selective_focus'],
  },
  {
    id: 'camera',
    label: '机位',
    itemIds: [
      'extreme_closeup',
      'medium_closeup',
      'cowboy_shot',
      'wide_shot',
      'low_angle_up',
      'high_angle_down',
      'ots',
      'dutch_angle',
      'worms_eye',
    ],
  },
  {
    id: 'lighting',
    label: '光影',
    itemIds: ['chiaroscuro', 'silhouette_backlight', 'warm_cool_split', 'spotlight_key'],
  },
  {
    id: 'narrative',
    label: '运镜',
    itemIds: ['scale_contrast', 'tight_headroom', 'dolly_in', 'dolly_out', 'orbit', 'handheld'],
  },
]

export type CameraLexiconGridProps = {
  itemIds: string[]
  selectedId?: string
  disabled?: boolean
  compact?: boolean
  emptyHint?: string
  onSelect: (item: CameraLexiconItemMeta) => void
}

/**
 * 无 Tab 的纯 3 列电影取景器微图网格（带底部 1 行悬停/选中白话释义）
 * 适合「景别快选」等单组快选区
 */
export function CameraLexiconGrid({
  itemIds,
  selectedId = '',
  disabled = false,
  compact = false,
  emptyHint = '悬停微图查看镜头效果白话说明',
  onSelect,
}: CameraLexiconGridProps) {
  const [hoveredId, setHoveredId] = useState<string>('')

  const items = useMemo(
    () => itemIds.map((id) => CAMERA_LEXICON_META[id]).filter(Boolean),
    [itemIds],
  )

  const activeMeta = CAMERA_LEXICON_META[hoveredId] || CAMERA_LEXICON_META[selectedId] || null

  return (
    <div className="lex-picker">
      <div className={`lex-grid ${compact ? 'lex-grid--compact' : ''}`}>
        {items.map((item) => {
          const isSelected = selectedId === item.id
          return (
            <button
              key={item.id}
              type="button"
              aria-pressed={isSelected}
              className={`lex-card ${isSelected ? 'is-active' : ''}`}
              disabled={disabled}
              title={item.desc}
              onMouseEnter={() => setHoveredId(item.id)}
              onMouseLeave={() => setHoveredId((cur) => (cur === item.id ? '' : cur))}
              onFocus={() => setHoveredId(item.id)}
              onBlur={() => setHoveredId((cur) => (cur === item.id ? '' : cur))}
              onClick={() => onSelect(item)}
            >
              <CameraLexiconIcon id={item.id} active={isSelected || hoveredId === item.id} />
              <span className="lex-card-label">{item.shortLabel}</span>
            </button>
          )
        })}
      </div>
      <div className={`lex-hint ${activeMeta ? 'is-highlight' : ''}`} aria-live="polite">
        <span className="lex-hint-text">{activeMeta ? activeMeta.desc : emptyHint}</span>
      </div>
    </div>
  )
}

export type CameraLexiconPickerProps = {
  groups?: CameraLexiconTabGroup[]
  activeGroup?: CameraLexiconGroupId
  onGroupChange?: (group: CameraLexiconGroupId) => void
  selectedId?: string
  /** 支持多选高亮（例如白模提示词已包含的词） */
  selectedIds?: Set<string>
  disabled?: boolean
  compact?: boolean
  emptyHint?: string
  onSelect: (item: CameraLexiconItemMeta) => void
}

/**
 * 5 大类无框 Tab + 3 列电影取景器微图卡 + 底部 1 行悬停/选中白话释义
 * 统一复用于单格精修「改景别/构图」与整集白模预演弹窗
 */
export function CameraLexiconPicker({
  groups = DEFAULT_CAMERA_LEXICON_GROUPS,
  activeGroup: controlledGroup,
  onGroupChange,
  selectedId = '',
  selectedIds,
  disabled = false,
  compact = false,
  emptyHint = '悬停微图查看白话释义，点击一键应用',
  onSelect,
}: CameraLexiconPickerProps) {
  const [innerGroup, setInnerGroup] = useState<CameraLexiconGroupId>(groups[0]?.id ?? 'geometry')
  const [hoveredId, setHoveredId] = useState<string>('')

  const currentGroupId = controlledGroup ?? innerGroup
  const currentGroup = useMemo(
    () => groups.find((g) => g.id === currentGroupId) || groups[0],
    [groups, currentGroupId],
  )

  const handleGroupClick = (id: CameraLexiconGroupId) => {
    setInnerGroup(id)
    onGroupChange?.(id)
  }

  const items = useMemo(
    () => (currentGroup?.itemIds || []).map((id) => CAMERA_LEXICON_META[id]).filter(Boolean),
    [currentGroup],
  )

  const isItemSelected = (id: string) =>
    selectedId === id || (selectedIds ? selectedIds.has(id) : false)

  const activeMeta =
    CAMERA_LEXICON_META[hoveredId] ||
    (selectedId ? CAMERA_LEXICON_META[selectedId] : null) ||
    null

  return (
    <div className="lex-picker">
      <div className="lex-tabs" role="tablist" aria-label="电影构图与镜头词库">
        {groups.map((grp) => {
          const isActive = grp.id === currentGroup?.id
          const hasSelected = grp.itemIds.some((id) => isItemSelected(id))
          return (
            <button
              key={grp.id}
              type="button"
              role="tab"
              aria-selected={isActive}
              className={`lex-tab ${isActive ? 'is-active' : ''}`}
              onClick={() => handleGroupClick(grp.id)}
            >
              <span>{grp.label}</span>
              {hasSelected && <span className="lex-tab-dot" aria-hidden="true" />}
            </button>
          )
        })}
      </div>

      <div className={`lex-grid ${compact ? 'lex-grid--compact' : ''}`}>
        {items.map((item) => {
          const isSelected = isItemSelected(item.id)
          return (
            <button
              key={item.id}
              type="button"
              aria-pressed={isSelected}
              className={`lex-card ${isSelected ? 'is-active' : ''}`}
              disabled={disabled}
              title={item.desc}
              onMouseEnter={() => setHoveredId(item.id)}
              onMouseLeave={() => setHoveredId((cur) => (cur === item.id ? '' : cur))}
              onFocus={() => setHoveredId(item.id)}
              onBlur={() => setHoveredId((cur) => (cur === item.id ? '' : cur))}
              onClick={() => onSelect(item)}
            >
              <CameraLexiconIcon id={item.id} active={isSelected || hoveredId === item.id} />
              <span className="lex-card-label">{item.shortLabel}</span>
            </button>
          )
        })}
      </div>

      <div className={`lex-hint ${activeMeta ? 'is-highlight' : ''}`} aria-live="polite">
        <span className="lex-hint-text">{activeMeta ? activeMeta.desc : emptyHint}</span>
      </div>
    </div>
  )
}
