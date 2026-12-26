import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Check, ChevronDown, Cpu, Plus, Search, X } from 'lucide-react'
import { resolveBotModelProvider } from './botP1Api'
import type { BotModelOption, BotModelPricingInfo } from './botP1Types'

export interface BotModelSelectProps {
  options: BotModelOption[]
  value: string
  onChange: (nextValue: string) => void
  /** 形态：composer（底部输入框紧凑胶囊）| form（弹窗表单标准宽度） */
  variant?: 'composer' | 'form'
  /** 默认（空值）选项展示文案 */
  defaultLabel?: string
  /** 默认（空值）选项补充说明 */
  defaultDescription?: string
  /** 是否展示默认（空值）选项，默认 true */
  allowDefault?: boolean
  /** 紧凑形态左侧前缀文案（默认 '模型'，传 '' 隐藏） */
  prefixLabel?: string
  /** 可选：自定义模型 ID 回调（用于在弹窗表单内切到手工输入模式） */
  onSelectCustom?: () => void
  /** 自定义模型入口文案 */
  customActionLabel?: string
  disabled?: boolean
  ariaLabel?: string
  title?: string
  className?: string
  /** 浮层方向偏好：composer 默认 up，form 默认 auto */
  placement?: 'auto' | 'up' | 'down'
}

interface EnrichedModelItem {
  option: BotModelOption
  value: string
  label: string
  modelCode: string
  providerId: string
  providerLabel: string
  providerKind?: string
  caps: string[]
  isAvailable: boolean
  isDefault: boolean
  pricingLabel: string
  searchText: string
}

interface ProviderGroup {
  providerId: string
  providerLabel: string
  items: EnrichedModelItem[]
}

interface PopoverCoords {
  left: number
  top?: number
  bottom?: number
  width: number
  maxHeight: number
  resolvedPlacement: 'up' | 'down'
}

const CAP_LABEL_MAP: Record<string, string> = {
  text: '文本',
  textpro: '旗舰',
  vision: '视觉',
  videovision: '视频理解',
  reasoning: '推理',
  image: '图像',
  video: '视频',
  audio: '语音',
}

function formatCapTag(cap: string): string | null {
  const norm = cap.trim().toLowerCase()
  if (!norm || norm === 'text') return null
  return CAP_LABEL_MAP[norm] || cap
}

const PRICING_UNIT_LABEL_MAP: Record<string, string> = {
  '1k_tokens': '1K tok',
  '1k_token': '1K tok',
  ktok: '1K tok',
  token: 'tok',
  tokens: 'tok',
  text_in: 'tok',
  text_out: 'tok',
  image: '张',
  video_second: '秒',
  second: '秒',
  audio_kchar: '1K 字符',
  audio_char: '字符',
  request: '次',
}

function formatCreditNumber(value: number): string {
  if (!Number.isFinite(value) || value < 0) return ''
  if (value === 0) return '0'
  if (value >= 100) return String(Number(value.toFixed(2)))
  if (value >= 1) return String(Number(value.toFixed(3)))
  if (value >= 0.001) return String(Number(value.toFixed(4)))
  return value.toFixed(6).replace(/\.?0+$/, '')
}

function formatPricingInfoLabel(info?: BotModelPricingInfo | null): string {
  if (!info || typeof info !== 'object') return ''
  if (typeof info.label === 'string' && info.label.trim()) {
    return info.label.trim()
  }
  if (
    typeof info.unitPriceCredits === 'number' &&
    Number.isFinite(info.unitPriceCredits) &&
    info.unitPriceCredits >= 0 &&
    typeof info.unit === 'string' &&
    info.unit.trim()
  ) {
    const numStr = formatCreditNumber(info.unitPriceCredits)
    if (!numStr) return ''
    const rawUnit = info.unit.trim()
    const mappedUnit = PRICING_UNIT_LABEL_MAP[rawUnit.toLowerCase()] || rawUnit
    return `${numStr} 积分/${mappedUnit}`
  }
  return ''
}

export function resolveBotModelPricingLabel(opt?: BotModelOption | null): string {
  if (!opt || typeof opt !== 'object') return ''
  return (
    formatPricingInfoLabel(opt.pricingByCap?.text) ||
    formatPricingInfoLabel(opt.pricingByCap?.textPro) ||
    formatPricingInfoLabel(opt.pricing)
  )
}

function optionValueOf(opt: BotModelOption): string {
  return String(opt.value || opt.id || '').trim()
}

export const BotModelSelect: React.FC<BotModelSelectProps> = ({
  options,
  value,
  onChange,
  variant = 'form',
  defaultLabel = '跟随系统默认',
  defaultDescription,
  allowDefault = true,
  prefixLabel,
  onSelectCustom,
  customActionLabel = '自定义模型 ID…',
  disabled = false,
  ariaLabel = '选择模型',
  title,
  className = '',
  placement,
}) => {
  const resolvedPreferredPlacement = placement ?? (variant === 'composer' ? 'up' : 'auto')
  const resolvedPrefix = prefixLabel !== undefined ? prefixLabel : variant === 'composer' ? '模型' : ''

  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [selectedProviderId, setSelectedProviderId] = useState<string>('all')
  const [activeIndex, setActiveIndex] = useState(0)
  const [coords, setCoords] = useState<PopoverCoords | null>(null)

  const triggerRef = useRef<HTMLButtonElement | null>(null)
  const popoverRef = useRef<HTMLDivElement | null>(null)
  const searchInputRef = useRef<HTMLInputElement | null>(null)
  const listRef = useRef<HTMLDivElement | null>(null)

  // 标准化全部模型选项并补充稳定渠道归属
  const enrichedItems = useMemo<EnrichedModelItem[]>(() => {
    const seen = new Set<string>()
    const result: EnrichedModelItem[] = []
    for (const opt of options) {
      if (!opt) continue
      const val = optionValueOf(opt)
      if (!val || seen.has(val)) continue
      seen.add(val)

      const resolved = resolveBotModelProvider(opt)
      const label = String(opt.label || opt.model || val).trim() || val
      const modelCode = String(opt.model || opt.id || val).trim()
      const caps = Array.isArray(opt.caps)
        ? opt.caps.map((c) => String(c || '').trim()).filter(Boolean)
        : []
      const isAvailable = opt.isAvailable !== false
      const isDefault = Boolean(opt.isDefault)
      const pricingLabel = resolveBotModelPricingLabel(opt)
      const searchText = [
        label,
        opt.id,
        val,
        modelCode,
        opt.provider || '',
        resolved.providerId,
        resolved.providerLabel,
        resolved.providerKind || '',
        caps.join(' '),
        pricingLabel,
      ]
        .join(' ')
        .toLowerCase()

      result.push({
        option: opt,
        value: val,
        label,
        modelCode,
        providerId: resolved.providerId,
        providerLabel: resolved.providerLabel,
        providerKind: resolved.providerKind,
        caps,
        isAvailable,
        isDefault,
        pricingLabel,
        searchText,
      })
    }
    return result
  }, [options])

  const normalizedValue = value.trim()

  const selectedItem = useMemo(
    () => (normalizedValue ? enrichedItems.find((item) => item.value === normalizedValue) || null : null),
    [enrichedItems, normalizedValue],
  )

  const systemDefaultItem = useMemo(
    () => enrichedItems.find((item) => item.isDefault) || null,
    [enrichedItems],
  )

  const hasFallbackCustomValue = Boolean(normalizedValue && !selectedItem)

  const trimmedQuery = query.trim().toLowerCase()

  // 先按关键词过滤，用于驱动渠道胶囊上的实时命中数
  const queryMatchedItems = useMemo(() => {
    if (!trimmedQuery) return enrichedItems
    return enrichedItems.filter((item) => item.searchText.includes(trimmedQuery))
  }, [enrichedItems, trimmedQuery])

  // 全部渠道有序列表（按首次出现顺序稳定排列，other 兜底排最后）
  const providerTabs = useMemo(() => {
    const order: string[] = []
    const labelMap = new Map<string, string>()
    const totalCountMap = new Map<string, number>()
    for (const item of enrichedItems) {
      if (!labelMap.has(item.providerId)) {
        order.push(item.providerId)
        labelMap.set(item.providerId, item.providerLabel)
      }
      totalCountMap.set(item.providerId, (totalCountMap.get(item.providerId) || 0) + 1)
    }

    const matchedCountMap = new Map<string, number>()
    for (const item of queryMatchedItems) {
      matchedCountMap.set(item.providerId, (matchedCountMap.get(item.providerId) || 0) + 1)
    }

    order.sort((a, b) => {
      if (a === 'other' && b !== 'other') return 1
      if (b === 'other' && a !== 'other') return -1
      return 0
    })

    return order.map((providerId) => ({
      providerId,
      providerLabel: labelMap.get(providerId) || providerId,
      totalCount: totalCountMap.get(providerId) || 0,
      matchedCount: matchedCountMap.get(providerId) || 0,
    }))
  }, [enrichedItems, queryMatchedItems])

  // 若选中渠道不再存在，自动复位到 all
  useEffect(() => {
    if (
      selectedProviderId !== 'all' &&
      !providerTabs.some((tab) => tab.providerId === selectedProviderId)
    ) {
      setSelectedProviderId('all')
    }
  }, [providerTabs, selectedProviderId])

  // 按当前渠道筛选 + 关键词过滤后的渠道分组
  const visibleGroups = useMemo<ProviderGroup[]>(() => {
    const filtered =
      selectedProviderId === 'all'
        ? queryMatchedItems
        : queryMatchedItems.filter((item) => item.providerId === selectedProviderId)

    const map = new Map<string, ProviderGroup>()
    for (const item of filtered) {
      let group = map.get(item.providerId)
      if (!group) {
        group = {
          providerId: item.providerId,
          providerLabel: item.providerLabel,
          items: [],
        }
        map.set(item.providerId, group)
      }
      group.items.push(item)
    }

    const list = Array.from(map.values())
    list.sort((a, b) => {
      if (a.providerId === 'other' && b.providerId !== 'other') return 1
      if (b.providerId === 'other' && a.providerId !== 'other') return -1
      return 0
    })
    return list
  }, [queryMatchedItems, selectedProviderId])

  const showDefaultOption = useMemo(() => {
    if (!allowDefault) return false
    if (selectedProviderId !== 'all') return false
    if (!trimmedQuery) return true
    const haystack = [
      defaultLabel,
      defaultDescription || '',
      systemDefaultItem?.label || '',
      '默认 default 跟随',
    ]
      .join(' ')
      .toLowerCase()
    return haystack.includes(trimmedQuery)
  }, [allowDefault, selectedProviderId, trimmedQuery, defaultLabel, defaultDescription, systemDefaultItem])

  const showFallbackOption = useMemo(() => {
    if (!hasFallbackCustomValue) return false
    if (selectedProviderId !== 'all') return false
    if (!trimmedQuery) return true
    return normalizedValue.toLowerCase().includes(trimmedQuery)
  }, [hasFallbackCustomValue, selectedProviderId, trimmedQuery, normalizedValue])

  // 扁平化可键盘导航的候选列表
  const flatSelectableValues = useMemo<string[]>(() => {
    const out: string[] = []
    if (showDefaultOption) out.push('')
    if (showFallbackOption) out.push(normalizedValue)
    for (const grp of visibleGroups) {
      for (const item of grp.items) {
        out.push(item.value)
      }
    }
    return out
  }, [showDefaultOption, showFallbackOption, normalizedValue, visibleGroups])

  const updatePosition = useCallback(() => {
    const trigger = triggerRef.current
    if (!trigger) return
    const rect = trigger.getBoundingClientRect()
    const viewportW = window.innerWidth
    const viewportH = window.innerHeight
    const margin = 12
    const gap = 6

    const desiredWidth =
      variant === 'form'
        ? Math.min(Math.max(rect.width, 360), viewportW - margin * 2)
        : Math.min(396, viewportW - margin * 2)

    const left = Math.max(margin, Math.min(rect.left, viewportW - desiredWidth - margin))
    const spaceAbove = rect.top - margin - gap
    const spaceBelow = viewportH - rect.bottom - margin - gap

    let resolvedPlacement: 'up' | 'down'
    if (resolvedPreferredPlacement === 'up') {
      resolvedPlacement = spaceAbove >= 220 || spaceAbove >= spaceBelow ? 'up' : 'down'
    } else if (resolvedPreferredPlacement === 'down') {
      resolvedPlacement = spaceBelow >= 220 || spaceBelow >= spaceAbove ? 'down' : 'up'
    } else {
      resolvedPlacement = spaceBelow >= 280 || spaceBelow >= spaceAbove ? 'down' : 'up'
    }

    const availableSpace = resolvedPlacement === 'up' ? spaceAbove : spaceBelow
    const maxHeight = Math.max(200, Math.min(440, availableSpace))

    setCoords({
      left,
      ...(resolvedPlacement === 'up'
        ? { bottom: Math.max(margin, viewportH - rect.top + gap) }
        : { top: Math.max(margin, rect.bottom + gap) }),
      width: desiredWidth,
      maxHeight,
      resolvedPlacement,
    })
  }, [resolvedPreferredPlacement, variant])

  const closePopover = useCallback((restoreFocus = false) => {
    setOpen(false)
    setQuery('')
    setSelectedProviderId('all')
    if (restoreFocus) {
      window.requestAnimationFrame(() => {
        triggerRef.current?.focus()
      })
    }
  }, [])

  const openPopover = useCallback(() => {
    if (disabled) return
    setQuery('')
    setSelectedProviderId('all')
    setOpen(true)
  }, [disabled])

  const handleToggle = useCallback(() => {
    if (disabled) return
    if (open) {
      closePopover(false)
    } else {
      openPopover()
    }
  }, [disabled, open, closePopover, openPopover])

  const handleSelectValue = useCallback(
    (nextVal: string) => {
      onChange(nextVal)
      closePopover(true)
    },
    [onChange, closePopover],
  )

  // 打开时定位并聚焦搜索框
  useLayoutEffect(() => {
    if (!open) return
    updatePosition()
    const rafId = window.requestAnimationFrame(() => {
      searchInputRef.current?.focus()
    })
    return () => window.cancelAnimationFrame(rafId)
  }, [open, updatePosition])

  // 同步当前选中项的高亮索引
  useEffect(() => {
    if (!open) return
    const idx = flatSelectableValues.indexOf(normalizedValue)
    setActiveIndex(idx >= 0 ? idx : 0)
  }, [open, flatSelectableValues, normalizedValue])

  // 当 disabled 变为 true 时自动收起
  useEffect(() => {
    if (disabled && open) {
      setOpen(false)
    }
  }, [disabled, open])

  // 监听点击外部、Escape（捕获阶段，避免误关父级弹窗/抽屉）及窗口尺寸/外层滚动
  useEffect(() => {
    if (!open) return

    const onMouseDown = (e: MouseEvent) => {
      const target = e.target as Node | null
      if (!target) return
      if (triggerRef.current?.contains(target)) return
      if (popoverRef.current?.contains(target)) return
      closePopover(false)
    }

    const onKeyDownCapture = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        closePopover(true)
      }
    }

    const onViewportChange = (e: Event) => {
      const target = e.target as Node | null
      if (target && popoverRef.current?.contains(target)) return
      updatePosition()
    }

    document.addEventListener('mousedown', onMouseDown)
    window.addEventListener('keydown', onKeyDownCapture, true)
    window.addEventListener('resize', onViewportChange)
    window.addEventListener('scroll', onViewportChange, true)
    return () => {
      document.removeEventListener('mousedown', onMouseDown)
      window.removeEventListener('keydown', onKeyDownCapture, true)
      window.removeEventListener('resize', onViewportChange)
      window.removeEventListener('scroll', onViewportChange, true)
    }
  }, [open, closePopover, updatePosition])

  const handlePopoverKeyDown = (e: React.KeyboardEvent) => {
    if (flatSelectableValues.length === 0) return
    if (e.key === 'ArrowDown') {
      e.preventDefault()
      setActiveIndex((prev) => {
        const next = (prev + 1) % flatSelectableValues.length
        const el = listRef.current?.querySelector(`[data-ms-idx="${next}"]`) as HTMLElement | null
        el?.scrollIntoView({ block: 'nearest' })
        return next
      })
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      setActiveIndex((prev) => {
        const next = (prev - 1 + flatSelectableValues.length) % flatSelectableValues.length
        const el = listRef.current?.querySelector(`[data-ms-idx="${next}"]`) as HTMLElement | null
        el?.scrollIntoView({ block: 'nearest' })
        return next
      })
    } else if (e.key === 'Enter') {
      e.preventDefault()
      const picked = flatSelectableValues[activeIndex]
      if (picked !== undefined) {
        handleSelectValue(picked)
      }
    }
  }

  // 触发器展示文案与提示
  const triggerDisplayLabel = selectedItem
    ? selectedItem.label
    : hasFallbackCustomValue
      ? normalizedValue
      : defaultLabel

  const triggerProviderBadge =
    variant === 'form' && selectedItem ? selectedItem.providerLabel : ''

  const resolvedTitle = useMemo(() => {
    const parts: string[] = []
    if (title) parts.push(title)
    if (selectedItem) {
      const metaParts = [selectedItem.label, selectedItem.providerLabel]
      if (selectedItem.pricingLabel) metaParts.push(selectedItem.pricingLabel)
      parts.push(`${metaParts.join(' · ')} (${selectedItem.modelCode})`)
    } else if (hasFallbackCustomValue) {
      parts.push(`当前模型：${normalizedValue}`)
    } else if (systemDefaultItem) {
      const defSummary = systemDefaultItem.pricingLabel
        ? `${systemDefaultItem.label} · ${systemDefaultItem.pricingLabel}`
        : systemDefaultItem.label
      parts.push(`${defaultLabel}（当前系统默认：${defSummary}）`)
    } else {
      parts.push(defaultLabel)
    }
    return parts.join('\n')
  }, [title, selectedItem, hasFallbackCustomValue, normalizedValue, systemDefaultItem, defaultLabel])

  const hasActiveFilter = Boolean(trimmedQuery) || selectedProviderId !== 'all'
  const totalMatchedModels = visibleGroups.reduce((acc, g) => acc + g.items.length, 0)
  const isListEmpty = !showDefaultOption && !showFallbackOption && totalMatchedModels === 0

  // 计算渲染序号，用于键盘 ArrowUp/ArrowDown 高亮同步
  let runningIdx = 0
  const defaultIdx = showDefaultOption ? runningIdx++ : -1
  const fallbackIdx = showFallbackOption ? runningIdx++ : -1

  const popoverNode =
    open && coords
      ? createPortal(
          <div
            ref={popoverRef}
            className={`bot-ms-popover is-${variant}`}
            data-placement={coords.resolvedPlacement}
            role="dialog"
            aria-label={ariaLabel}
            onKeyDown={handlePopoverKeyDown}
            style={{
              left: `${coords.left}px`,
              width: `${coords.width}px`,
              maxHeight: `${coords.maxHeight}px`,
              ...(coords.top !== undefined ? { top: `${coords.top}px` } : {}),
              ...(coords.bottom !== undefined ? { bottom: `${coords.bottom}px` } : {}),
            }}
          >
            {/* 搜索栏 */}
            <div className="bot-ms-search-wrap">
              <Search size={13} className="bot-ms-search-icon" aria-hidden="true" />
              <input
                ref={searchInputRef}
                type="text"
                className="bot-ms-search-input"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="搜索模型名称、ID 或渠道…"
                aria-label="搜索模型"
              />
              {query && (
                <button
                  type="button"
                  className="bot-ms-search-clear"
                  onClick={() => {
                    setQuery('')
                    searchInputRef.current?.focus()
                  }}
                  aria-label="清空搜索"
                  title="清空搜索"
                >
                  <X size={12} />
                </button>
              )}
            </div>

            {/* 渠道筛选胶囊（全部 + 各渠道） */}
            {providerTabs.length > 0 && (
              <div className="bot-ms-providers" role="tablist" aria-label="按渠道筛选">
                <button
                  type="button"
                  role="tab"
                  aria-selected={selectedProviderId === 'all'}
                  className={`bot-ms-provider-pill ${selectedProviderId === 'all' ? 'is-active' : ''}`}
                  onClick={() => setSelectedProviderId('all')}
                >
                  <span>全部</span>
                  <span className="bot-ms-provider-count bp2-mono">
                    {trimmedQuery ? queryMatchedItems.length : enrichedItems.length}
                  </span>
                </button>
                {providerTabs.map((tab) => {
                  const isActive = selectedProviderId === tab.providerId
                  const displayCount = trimmedQuery ? tab.matchedCount : tab.totalCount
                  const isDim = Boolean(trimmedQuery) && tab.matchedCount === 0 && !isActive
                  return (
                    <button
                      key={tab.providerId}
                      type="button"
                      role="tab"
                      aria-selected={isActive}
                      className={`bot-ms-provider-pill ${isActive ? 'is-active' : ''} ${isDim ? 'is-empty' : ''}`}
                      onClick={() =>
                        setSelectedProviderId((prev) =>
                          prev === tab.providerId ? 'all' : tab.providerId,
                        )
                      }
                      title={`${tab.providerLabel}（${displayCount} 个模型）`}
                    >
                      <span className="bot-ms-provider-name">{tab.providerLabel}</span>
                      <span className="bot-ms-provider-count bp2-mono">{displayCount}</span>
                    </button>
                  )
                })}
              </div>
            )}

            {/* 模型分组列表 */}
            <div ref={listRef} className="bot-ms-list" role="listbox" aria-label={ariaLabel}>
              {showDefaultOption && (
                <div className="bot-ms-default-section">
                  <button
                    type="button"
                    role="option"
                    aria-selected={normalizedValue === ''}
                    data-ms-idx={defaultIdx}
                    className={`bot-ms-option is-default-option ${
                      normalizedValue === '' ? 'is-selected' : ''
                    } ${activeIndex === defaultIdx ? 'is-focused' : ''}`}
                    onMouseEnter={() => setActiveIndex(defaultIdx)}
                    onClick={() => handleSelectValue('')}
                  >
                    <div className="bot-ms-option-main">
                      <div className="bot-ms-option-title-row">
                        <span className="bot-ms-option-name">{defaultLabel}</span>
                        <span className="bot-ms-badge is-neutral">默认</span>
                      </div>
                      {(defaultDescription || systemDefaultItem) && (
                        <div className="bot-ms-option-sub">
                          {defaultDescription ||
                            (systemDefaultItem
                              ? `当前系统默认：${systemDefaultItem.label}`
                              : '')}
                        </div>
                      )}
                    </div>
                    {normalizedValue === '' && (
                      <Check size={14} className="bot-ms-option-check" aria-hidden="true" />
                    )}
                  </button>
                </div>
              )}

              {showFallbackOption && (
                <div className="bot-ms-group">
                  <div className="bot-ms-group-head">
                    <span className="bot-ms-group-title">当前配置</span>
                    <span className="bot-ms-group-count bp2-mono">1</span>
                  </div>
                  <button
                    type="button"
                    role="option"
                    aria-selected={true}
                    data-ms-idx={fallbackIdx}
                    className={`bot-ms-option is-selected ${
                      activeIndex === fallbackIdx ? 'is-focused' : ''
                    }`}
                    onMouseEnter={() => setActiveIndex(fallbackIdx)}
                    onClick={() => handleSelectValue(normalizedValue)}
                  >
                    <div className="bot-ms-option-main">
                      <div className="bot-ms-option-title-row">
                        <span className="bot-ms-option-name bp2-mono">{normalizedValue}</span>
                        <span className="bot-ms-badge is-warn">自定义</span>
                      </div>
                      <div className="bot-ms-option-sub">未在当前渠道模型清单中，保留原配置</div>
                    </div>
                    <Check size={14} className="bot-ms-option-check" aria-hidden="true" />
                  </button>
                </div>
              )}

              {visibleGroups.map((group) => (
                <div key={group.providerId} className="bot-ms-group">
                  <div className="bot-ms-group-head">
                    <span className="bot-ms-group-title">{group.providerLabel}</span>
                    <span className="bot-ms-group-count bp2-mono">{group.items.length}</span>
                  </div>
                  <div className="bot-ms-group-items">
                    {group.items.map((item) => {
                      const itemIdx = runningIdx++
                      const isSelected = normalizedValue === item.value
                      const isFocused = activeIndex === itemIdx
                      const capTags = item.caps
                        .map(formatCapTag)
                        .filter((t): t is string => Boolean(t))
                        .slice(0, 2)
                      const showCodeSub =
                        item.modelCode &&
                        item.modelCode.toLowerCase() !== item.label.toLowerCase()

                      return (
                        <button
                          key={item.value}
                          type="button"
                          role="option"
                          aria-selected={isSelected}
                          data-ms-idx={itemIdx}
                          className={`bot-ms-option ${isSelected ? 'is-selected' : ''} ${
                            isFocused ? 'is-focused' : ''
                          } ${!item.isAvailable ? 'is-unavailable' : ''}`}
                          onMouseEnter={() => setActiveIndex(itemIdx)}
                          onClick={() => handleSelectValue(item.value)}
                        >
                          <div className="bot-ms-option-main">
                            <div className="bot-ms-option-title-row">
                              <span className="bot-ms-option-name" title={item.label}>
                                {item.label}
                              </span>
                              {item.isDefault && (
                                <span className="bot-ms-badge is-accent">系统默认</span>
                              )}
                              {!item.isAvailable && (
                                <span className="bot-ms-badge is-warn">不可用</span>
                              )}
                              {capTags.map((tag) => (
                                <span key={tag} className="bot-ms-badge is-neutral">
                                  {tag}
                                </span>
                              ))}
                            </div>
                            {showCodeSub && (
                              <div className="bot-ms-option-sub bp2-mono" title={item.modelCode}>
                                {item.modelCode}
                              </div>
                            )}
                          </div>
                          {(item.pricingLabel || isSelected) && (
                            <div className="bot-ms-option-aside">
                              {item.pricingLabel && (
                                <span
                                  className="bot-ms-price-badge"
                                  title={`渠道费率：${item.pricingLabel}`}
                                >
                                  {item.pricingLabel}
                                </span>
                              )}
                              {isSelected && (
                                <Check
                                  size={14}
                                  className="bot-ms-option-check"
                                  aria-hidden="true"
                                />
                              )}
                            </div>
                          )}
                        </button>
                      )
                    })}
                  </div>
                </div>
              ))}

              {isListEmpty && (
                <div className="bot-ms-empty">
                  <Cpu size={18} className="bot-ms-empty-icon" aria-hidden="true" />
                  <div className="bot-ms-empty-title">
                    {enrichedItems.length === 0 ? '暂无可选模型' : '未找到匹配的模型'}
                  </div>
                  <div className="bot-ms-empty-desc">
                    {enrichedItems.length === 0
                      ? '请先在设置页配置模型渠道，或直接保持跟随默认'
                      : '可尝试更换关键词或切换其他渠道筛选'}
                  </div>
                  {hasActiveFilter && (
                    <button
                      type="button"
                      className="bot-ms-empty-reset"
                      onClick={() => {
                        setQuery('')
                        setSelectedProviderId('all')
                        searchInputRef.current?.focus()
                      }}
                    >
                      重置筛选
                    </button>
                  )}
                </div>
              )}
            </div>

            {/* 底部自定义模型 ID 入口（供表单弹窗使用） */}
            {onSelectCustom && (
              <div className="bot-ms-footer">
                <button
                  type="button"
                  className="bot-ms-custom-btn"
                  onClick={() => {
                    closePopover(false)
                    onSelectCustom()
                  }}
                >
                  <Plus size={13} aria-hidden="true" />
                  <span>{customActionLabel}</span>
                </button>
              </div>
            )}
          </div>,
          document.body,
        )
      : null

  return (
    <div className={`bot-ms-root is-${variant} ${className}`.trim()}>
      <button
        ref={triggerRef}
        type="button"
        className={`bot-ms-trigger is-${variant} ${open ? 'is-open' : ''} ${
          normalizedValue ? 'has-value' : 'is-default'
        }`}
        disabled={disabled}
        aria-label={ariaLabel}
        aria-haspopup="listbox"
        aria-expanded={open}
        title={resolvedTitle}
        onClick={handleToggle}
      >
        {resolvedPrefix && <span className="bot-ms-trigger-prefix">{resolvedPrefix}</span>}
        <span className="bot-ms-trigger-value">{triggerDisplayLabel}</span>
        {triggerProviderBadge && (
          <span className="bot-ms-trigger-provider">{triggerProviderBadge}</span>
        )}
        <ChevronDown
          size={variant === 'composer' ? 13 : 14}
          className={`bot-ms-trigger-chevron ${open ? 'is-open' : ''}`}
          aria-hidden="true"
        />
      </button>
      {popoverNode}
    </div>
  )
}

export default BotModelSelect
