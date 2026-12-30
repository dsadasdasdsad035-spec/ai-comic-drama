import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Check, ChevronDown, Film, Search, X } from 'lucide-react'
import type { MediaItem } from '../api'
import './promptLens.css'

export type VideoSourceGroup = 'all' | 'shot' | 'whitebox' | 'depth' | 'ref'

export type ProjectVideoItem = MediaItem & {
  displayTitle?: string
  sourceHint?: 'shot' | 'asset'
}

export type ParsedVideoMeta = {
  item: ProjectVideoItem
  group: Exclude<VideoSourceGroup, 'all'> | 'other'
  sourceLabel: string
  title: string
  timeLabel: string
  sizeLabel: string
}

const INCOMPLETE_FILE_RE =
  /(?:\.part(?:\.[a-z0-9]+)?|\.(?:tmp|temp|crdownload|downloading|partial))$/i

function fileNameFromUrl(url: string): string {
  if (!url) return ''
  const clean = url.split('?')[0]
  const part = clean.split('/').pop() || ''
  try {
    return decodeURIComponent(part)
  } catch {
    return part
  }
}

/** 过滤 .part.mp4 等未完成临时残片文件 */
export function filterProjectVideos<T extends Pick<MediaItem, 'name' | 'url'>>(videos: T[]): T[] {
  return (videos || []).filter((v) => {
    const name = String(v?.name || '').trim()
    const urlName = fileNameFromUrl(String(v?.url || ''))
    const checkName = name || urlName
    if (!checkName || checkName.startsWith('.') || checkName.startsWith('~')) return false
    if (INCOMPLETE_FILE_RE.test(checkName) || (urlName && INCOMPLETE_FILE_RE.test(urlName))) {
      return false
    }
    return true
  })
}

function formatReadableTime(mtime: number): string {
  if (!mtime || !Number.isFinite(mtime)) return ''
  const ms = mtime < 1e12 ? mtime * 1000 : mtime
  const d = new Date(ms)
  if (Number.isNaN(d.getTime())) return ''
  const now = new Date()
  const pad = (n: number) => String(n).padStart(2, '0')
  const hm = `${pad(d.getHours())}:${pad(d.getMinutes())}`
  const isSameDay =
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate()
  if (isSameDay) return `今天 ${hm}`
  const yesterday = new Date(now)
  yesterday.setDate(now.getDate() - 1)
  const isYesterday =
    d.getFullYear() === yesterday.getFullYear() &&
    d.getMonth() === yesterday.getMonth() &&
    d.getDate() === yesterday.getDate()
  if (isYesterday) return `昨天 ${hm}`
  if (d.getFullYear() === now.getFullYear()) {
    return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${hm}`
  }
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

function formatFileSize(bytes: number): string {
  if (!bytes || !Number.isFinite(bytes) || bytes <= 0) return ''
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

function extractShortSuffix(stem: string): string {
  const parts = stem.split(/[-_]+/).filter(Boolean)
  const last = parts[parts.length - 1] || ''
  if (/^[a-f0-9]{6,}$/i.test(last) || /^\d{10,}$/.test(last)) {
    return last.slice(-4)
  }
  return ''
}

export function parseProjectVideoMeta(item: ProjectVideoItem): ParsedVideoMeta {
  const rawName = String(item.name || '').trim()
  const displayTitle = String(item.displayTitle || '').trim()
  const stem = rawName.replace(/\.[^.]+$/, '')
  const lower = stem.toLowerCase()
  const timeLabel = formatReadableTime(item.mtime)
  const sizeLabel = formatFileSize(item.size)

  // 1. 白模预演：whitebox-previs-e01-s05-* / whitebox-animatic-e01-*
  const wbPrevis = lower.match(/^whitebox[-_]previs[-_]e(\d+)[-_]s(\d+)/i)
  if (wbPrevis) {
    const ep = Number(wbPrevis[1])
    const shot = wbPrevis[2].padStart(2, '0')
    return {
      item,
      group: 'whitebox',
      sourceLabel: '白模预演',
      title: `第 ${ep} 集 S${shot} 白模预演`,
      timeLabel,
      sizeLabel,
    }
  }
  const wbAnimatic = lower.match(/^whitebox[-_]animatic[-_]e(\d+)/i)
  if (wbAnimatic) {
    const ep = Number(wbAnimatic[1])
    return {
      item,
      group: 'whitebox',
      sourceLabel: '白模预演',
      title: `第 ${ep} 集整集白模预演`,
      timeLabel,
      sizeLabel,
    }
  }
  if (lower.startsWith('whitebox-') || lower.startsWith('whitebox_')) {
    const suffix = extractShortSuffix(stem)
    return {
      item,
      group: 'whitebox',
      sourceLabel: '白模预演',
      title: suffix ? `白模预演 · ${suffix}` : '白模预演',
      timeLabel,
      sizeLabel,
    }
  }

  // 2. 深度捕捉：depth-out-* / depth-src-*
  if (lower.startsWith('depth-out-') || lower.startsWith('depth_out_')) {
    const suffix = extractShortSuffix(stem)
    return {
      item,
      group: 'depth',
      sourceLabel: '深度捕捉',
      title: suffix ? `深度捕捉输出 · ${suffix}` : '深度捕捉输出',
      timeLabel,
      sizeLabel,
    }
  }
  if (lower.startsWith('depth-src-') || lower.startsWith('depth_src_')) {
    const suffix = extractShortSuffix(stem)
    return {
      item,
      group: 'depth',
      sourceLabel: '深度捕捉',
      title: suffix ? `深度捕捉原片 · ${suffix}` : '深度捕捉原片',
      timeLabel,
      sizeLabel,
    }
  }
  if (lower.startsWith('depth-') || lower.startsWith('depth_')) {
    const suffix = extractShortSuffix(stem)
    return {
      item,
      group: 'depth',
      sourceLabel: '深度捕捉',
      title: suffix ? `深度捕捉 · ${suffix}` : '深度捕捉',
      timeLabel,
      sizeLabel,
    }
  }

  // 3. 分镜成片：shot-vid-*
  if (lower.startsWith('shot-vid-') || lower.startsWith('shot_vid_') || lower.startsWith('shot-')) {
    const epShot = lower.match(/e(\d+)[-_]s(\d+)/i)
    if (epShot) {
      return {
        item,
        group: 'shot',
        sourceLabel: '分镜成片',
        title: `第 ${Number(epShot[1])} 集 S${epShot[2].padStart(2, '0')} 分镜成片`,
        timeLabel,
        sizeLabel,
      }
    }
    const onlyShot = lower.match(/(?:^|[-_])s(\d+)(?:$|[-_])/i)
    if (onlyShot) {
      return {
        item,
        group: 'shot',
        sourceLabel: '分镜成片',
        title: `S${onlyShot[1].padStart(2, '0')} 分镜成片`,
        timeLabel,
        sizeLabel,
      }
    }
    const suffix = extractShortSuffix(stem)
    return {
      item,
      group: 'shot',
      sourceLabel: '分镜成片',
      title: suffix ? `分镜成片 · ${suffix}` : '分镜成片',
      timeLabel,
      sizeLabel,
    }
  }

  // 4. 参考视频：ref-*
  if (lower.startsWith('ref-') || lower.startsWith('ref_')) {
    const suffix = extractShortSuffix(stem)
    return {
      item,
      group: 'ref',
      sourceLabel: '参考视频',
      title: suffix ? `参考视频 · ${suffix}` : '参考视频',
      timeLabel,
      sizeLabel,
    }
  }

  // 5. 其他项目视频（若调用方显式标记为分镜来源，归入分镜成片）
  if (item.sourceHint === 'shot') {
    return {
      item,
      group: 'shot',
      sourceLabel: '分镜成片',
      title: displayTitle || stem || rawName,
      timeLabel,
      sizeLabel,
    }
  }
  return {
    item,
    group: 'other',
    sourceLabel: '项目视频',
    title: displayTitle || stem || rawName,
    timeLabel,
    sizeLabel,
  }
}

const SOURCE_TABS: { id: VideoSourceGroup; label: string }[] = [
  { id: 'all', label: '全部' },
  { id: 'shot', label: '分镜成片' },
  { id: 'whitebox', label: '白模预演' },
  { id: 'depth', label: '深度捕捉' },
  { id: 'ref', label: '参考视频' },
]

type Props = {
  videos: ProjectVideoItem[]
  value: string
  onChange: (url: string) => void
  placeholder?: string
  ariaLabel?: string
  className?: string
}

type PopoverPos = {
  top: number
  left: number
  width: number
  maxHeight: number
}

function VideoPreviewCard({
  meta,
  selected,
  onSelect,
}: {
  meta: ParsedVideoMeta
  selected: boolean
  onSelect: () => void
}) {
  const videoRef = useRef<HTMLVideoElement | null>(null)

  const handleMouseEnter = () => {
    const el = videoRef.current
    if (!el) return
    el.currentTime = 0
    void el.play().catch(() => {})
  }

  const handleMouseLeave = () => {
    const el = videoRef.current
    if (!el) return
    el.pause()
    el.currentTime = 0
  }

  return (
    <button
      type="button"
      className={`pl-vpick-card ${selected ? 'is-selected' : ''}`}
      onClick={onSelect}
      onMouseEnter={handleMouseEnter}
      onMouseLeave={handleMouseLeave}
      title={meta.item.name}
    >
      <div className="pl-vpick-thumb">
        <video
          ref={videoRef}
          src={meta.item.url}
          preload="metadata"
          muted
          playsInline
          loop
          className="pl-vpick-video"
        />
        <span className={`pl-vpick-badge is-${meta.group}`}>{meta.sourceLabel}</span>
        {selected ? (
          <span className="pl-vpick-check" aria-hidden="true">
            <Check size={12} />
          </span>
        ) : null}
      </div>
      <div className="pl-vpick-info">
        <div className="pl-vpick-card-title">{meta.title}</div>
        <div className="pl-vpick-card-meta">
          <span>{meta.timeLabel || '项目素材'}</span>
          {meta.sizeLabel ? <span>{meta.sizeLabel}</span> : null}
        </div>
      </div>
    </button>
  )
}

export default function ProjectVideoPicker({
  videos,
  value,
  onChange,
  placeholder = '选择项目视频',
  ariaLabel = '选择项目视频',
  className = '',
}: Props) {
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [activeGroup, setActiveGroup] = useState<VideoSourceGroup>('all')
  const [pos, setPos] = useState<PopoverPos>({ top: 0, left: 0, width: 640, maxHeight: 460 })

  const triggerRef = useRef<HTMLButtonElement | null>(null)
  const popoverRef = useRef<HTMLDivElement | null>(null)
  const searchInputRef = useRef<HTMLInputElement | null>(null)

  const parsedItems = useMemo(() => {
    const clean = filterProjectVideos(videos)
    return clean.map(parseProjectVideoMeta)
  }, [videos])

  const selectedMeta = useMemo(
    () => parsedItems.find((m) => m.item.url === value) || null,
    [parsedItems, value],
  )

  const groupCounts = useMemo(() => {
    const counts: Record<VideoSourceGroup, number> = {
      all: parsedItems.length,
      shot: 0,
      whitebox: 0,
      depth: 0,
      ref: 0,
    }
    for (const item of parsedItems) {
      if (item.group !== 'other') counts[item.group] += 1
    }
    return counts
  }, [parsedItems])

  const filteredItems = useMemo(() => {
    const q = query.trim().toLowerCase()
    return parsedItems.filter((m) => {
      if (activeGroup !== 'all' && m.group !== activeGroup) return false
      if (!q) return true
      return (
        m.title.toLowerCase().includes(q) ||
        m.sourceLabel.toLowerCase().includes(q) ||
        m.item.name.toLowerCase().includes(q)
      )
    })
  }, [parsedItems, activeGroup, query])

  const updatePosition = useCallback(() => {
    const trigger = triggerRef.current
    if (!trigger) return
    const rect = trigger.getBoundingClientRect()
    const margin = 12
    const gap = 6
    const vw = window.innerWidth
    const vh = window.innerHeight
    const width = Math.min(680, Math.max(300, vw - margin * 2))

    let left = rect.left
    if (left + width > vw - margin) {
      left = Math.max(margin, rect.right - width)
    }
    left = Math.min(Math.max(margin, left), Math.max(margin, vw - width - margin))

    const spaceBelow = vh - rect.bottom - gap - margin
    const spaceAbove = rect.top - gap - margin
    const preferredHeight = 460

    let top: number
    let maxHeight: number
    if (spaceBelow >= 280 || spaceBelow >= spaceAbove) {
      top = rect.bottom + gap
      maxHeight = Math.min(preferredHeight, Math.max(220, spaceBelow))
    } else {
      maxHeight = Math.min(preferredHeight, Math.max(220, spaceAbove))
      top = Math.max(margin, rect.top - gap - maxHeight)
    }

    setPos({ top, left, width, maxHeight })
  }, [])

  useLayoutEffect(() => {
    if (!open) return
    updatePosition()
  }, [open, updatePosition])

  useEffect(() => {
    if (!open) return
    const raf = requestAnimationFrame(() => {
      searchInputRef.current?.focus()
    })
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false)
    }
    const onMouseDown = (e: MouseEvent) => {
      const target = e.target as Node | null
      if (!target) return
      if (triggerRef.current?.contains(target)) return
      if (popoverRef.current?.contains(target)) return
      setOpen(false)
    }
    const onViewportChange = () => updatePosition()

    window.addEventListener('keydown', onKeyDown)
    window.addEventListener('mousedown', onMouseDown)
    window.addEventListener('resize', onViewportChange)
    window.addEventListener('scroll', onViewportChange, true)
    return () => {
      cancelAnimationFrame(raf)
      window.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('mousedown', onMouseDown)
      window.removeEventListener('resize', onViewportChange)
      window.removeEventListener('scroll', onViewportChange, true)
    }
  }, [open, updatePosition])

  const popoverNode = open
    ? createPortal(
        <div
          ref={popoverRef}
          className="pl-vpick-popover"
          role="dialog"
          aria-label={ariaLabel}
          style={{
            top: pos.top,
            left: pos.left,
            width: pos.width,
            maxHeight: pos.maxHeight,
          }}
        >
          <div className="pl-vpick-head">
            <div className="pl-vpick-search">
              <Search size={13} className="pl-vpick-search-icon" aria-hidden="true" />
              <input
                ref={searchInputRef}
                type="text"
                className="pl-vpick-search-input"
                placeholder="搜索视频标题、来源或文件名…"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
              {query ? (
                <button
                  type="button"
                  className="pl-vpick-search-clear"
                  aria-label="清空搜索"
                  onClick={() => setQuery('')}
                >
                  <X size={12} />
                </button>
              ) : null}
            </div>

            <div className="pl-vpick-tabs" role="tablist" aria-label="视频来源分组">
              {SOURCE_TABS.map((tab) => {
                const count = groupCounts[tab.id]
                const isActive = activeGroup === tab.id
                return (
                  <button
                    key={tab.id}
                    type="button"
                    role="tab"
                    aria-selected={isActive}
                    className={`pl-vpick-tab ${isActive ? 'is-active' : ''}`}
                    onClick={() => setActiveGroup(tab.id)}
                  >
                    <span>{tab.label}</span>
                    <span className="pl-vpick-tab-count">{count}</span>
                  </button>
                )
              })}
            </div>
          </div>

          <div className="pl-vpick-body">
            {filteredItems.length === 0 ? (
              <div className="pl-vpick-empty">
                {parsedItems.length === 0
                  ? '当前项目暂无可用视频素材'
                  : '没有匹配的视频，请尝试切换分组或关键词'}
              </div>
            ) : (
              <div className="pl-vpick-grid">
                {filteredItems.map((meta) => (
                  <VideoPreviewCard
                    key={meta.item.url}
                    meta={meta}
                    selected={meta.item.url === value}
                    onSelect={() => {
                      onChange(meta.item.url)
                      setOpen(false)
                    }}
                  />
                ))}
              </div>
            )}
          </div>
        </div>,
        document.body,
      )
    : null

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        className={`pl-vpick-trigger ${open ? 'is-open' : ''} ${className}`.trim()}
        aria-label={ariaLabel}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        title={selectedMeta ? `${selectedMeta.title} (${selectedMeta.item.name})` : placeholder}
      >
        <Film size={13} className="pl-vpick-trigger-icon" aria-hidden="true" />
        {selectedMeta ? (
          <>
            <span className={`pl-vpick-trigger-badge is-${selectedMeta.group}`}>
              {selectedMeta.sourceLabel}
            </span>
            <span className="pl-vpick-trigger-title">{selectedMeta.title}</span>
          </>
        ) : (
          <span className="pl-vpick-trigger-placeholder">{placeholder}</span>
        )}
        <ChevronDown size={13} className="pl-vpick-trigger-caret" aria-hidden="true" />
      </button>
      {popoverNode}
    </>
  )
}
