import React, { useEffect, useMemo, useRef, useState } from 'react'
import ReactMarkdown from 'react-markdown'
import { Check, Copy, Download, Maximize2, Minimize2, AlertTriangle } from 'lucide-react'
import type { BotArtifact, BotArtifactKind } from './botP2Types'
import './botP2.css'

export interface InlineArtifactCardProps {
  artifact: BotArtifact
  defaultHeight?: number
  className?: string
  initialMode?: 'render' | 'source'
}

const KIND_BADGE: Record<string, string> = {
  html: 'HTML',
  markdown: 'MD',
  json_table: 'TABLE',
  chart: 'CHART',
  json: 'JSON',
  text: 'TEXT',
}

function getFileExtension(kind: BotArtifactKind): string {
  switch (kind) {
    case 'html':
      return 'html'
    case 'markdown':
      return 'md'
    case 'json_table':
    case 'chart':
    case 'json':
      return 'json'
    default:
      return 'txt'
  }
}

function sanitizeFilename(title: string, ext: string): string {
  const base = (title || 'artifact').replace(/[\\/:*?"<>|]+/g, '_').trim() || 'artifact'
  return `${base}.${ext}`
}

interface ParsedTable {
  columns: string[]
  rows: string[][]
}

function parseJsonTable(content: string): { table: ParsedTable | null; error: string | null } {
  try {
    const parsed = JSON.parse(content)
    if (Array.isArray(parsed)) {
      if (parsed.length === 0) return { table: { columns: [], rows: [] }, error: null }
      if (typeof parsed[0] === 'object' && parsed[0] !== null && !Array.isArray(parsed[0])) {
        const colSet = new Set<string>()
        for (const item of parsed) {
          if (item && typeof item === 'object') {
            Object.keys(item as Record<string, unknown>).forEach((k) => colSet.add(k))
          }
        }
        const columns = Array.from(colSet)
        const rows = parsed.map((item) =>
          columns.map((col) => {
            const val = (item as Record<string, unknown>)[col]
            return val === null || val === undefined ? '' : typeof val === 'object' ? JSON.stringify(val) : String(val)
          }),
        )
        return { table: { columns, rows }, error: null }
      }
      return {
        table: {
          columns: ['值'],
          rows: parsed.map((v) => [typeof v === 'object' ? JSON.stringify(v) : String(v)]),
        },
        error: null,
      }
    }
    if (parsed && typeof parsed === 'object') {
      const obj = parsed as Record<string, unknown>
      const rawCols = Array.isArray(obj.columns) ? obj.columns.map((c) => String(c)) : []
      const rawRows = Array.isArray(obj.rows) ? obj.rows : []
      const rows = rawRows.map((r) => {
        if (Array.isArray(r)) return r.map((cell) => (cell == null ? '' : String(cell)))
        if (r && typeof r === 'object') {
          const rec = r as Record<string, unknown>
          const keys = rawCols.length > 0 ? rawCols : Object.keys(rec)
          return keys.map((k) => (rec[k] == null ? '' : String(rec[k])))
        }
        return [String(r)]
      })
      const columns =
        rawCols.length > 0
          ? rawCols
          : rawRows.length > 0 && typeof rawRows[0] === 'object' && rawRows[0] !== null && !Array.isArray(rawRows[0])
            ? Object.keys(rawRows[0] as Record<string, unknown>)
            : rows[0]?.map((_, i) => `列 ${i + 1}`) || []
      return { table: { columns, rows }, error: null }
    }
    return { table: null, error: '表格数据格式无效' }
  } catch (err) {
    return { table: null, error: err instanceof Error ? err.message : 'JSON 解析失败' }
  }
}

interface ParsedChart {
  title?: string
  items: Array<{ label: string; value: number }>
}

function parseChartData(content: string): { chart: ParsedChart | null; error: string | null } {
  try {
    const parsed = JSON.parse(content)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { chart: null, error: '图表配置必须是 JSON 对象' }
    }
    const obj = parsed as Record<string, unknown>
    const title = typeof obj.title === 'string' ? obj.title : undefined
    const items: Array<{ label: string; value: number }> = []

    if (Array.isArray(obj.labels) && Array.isArray(obj.datasets) && obj.datasets.length > 0) {
      const firstDs = obj.datasets[0] as Record<string, unknown>
      const dataArr = Array.isArray(firstDs?.data) ? firstDs.data : []
      obj.labels.forEach((lbl, idx) => {
        const num = Number(dataArr[idx] ?? 0)
        items.push({ label: String(lbl), value: Number.isFinite(num) ? num : 0 })
      })
    } else if (Array.isArray(obj.data)) {
      obj.data.forEach((entry, idx) => {
        if (typeof entry === 'number') {
          items.push({ label: `#${idx + 1}`, value: entry })
        } else if (entry && typeof entry === 'object') {
          const rec = entry as Record<string, unknown>
          const label = String(rec.label ?? rec.name ?? rec.x ?? `#${idx + 1}`)
          const value = Number(rec.value ?? rec.y ?? rec.count ?? 0)
          items.push({ label, value: Number.isFinite(value) ? value : 0 })
        }
      })
    }
    return { chart: { title, items }, error: null }
  } catch (err) {
    return { chart: null, error: err instanceof Error ? err.message : '图表 JSON 解析失败' }
  }
}

export const InlineArtifactCard: React.FC<InlineArtifactCardProps> = ({
  artifact,
  defaultHeight = 320,
  className = '',
  initialMode = 'render',
}) => {
  const [mode, setMode] = useState<'render' | 'source'>(initialMode)
  const [copied, setCopied] = useState(false)
  const [fullscreen, setFullscreen] = useState(false)
  const [iframeLoaded, setIframeLoaded] = useState(false)
  const [renderError, setRenderError] = useState<string | null>(null)
  const [height, setHeight] = useState(Math.min(560, Math.max(180, defaultHeight)))
  const dragStartRef = useRef<{ y: number; h: number } | null>(null)

  const badgeText = KIND_BADGE[artifact.kind] || artifact.kind.toUpperCase()
  const versionLabel = `v${artifact.version ?? 1}`

  useEffect(() => {
    setIframeLoaded(false)
    setRenderError(null)
  }, [artifact.id, artifact.content, artifact.version])

  useEffect(() => {
    if (!fullscreen) return
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        e.stopImmediatePropagation()
        setFullscreen(false)
      }
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [fullscreen])

  const tableParsed = useMemo(
    () => (artifact.kind === 'json_table' ? parseJsonTable(artifact.content) : null),
    [artifact.kind, artifact.content],
  )

  const chartParsed = useMemo(
    () => (artifact.kind === 'chart' ? parseChartData(artifact.content) : null),
    [artifact.kind, artifact.content],
  )

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(artifact.content)
      setCopied(true)
      window.setTimeout(() => setCopied(false), 1500)
    } catch {
      // 忽略剪贴板权限异常
    }
  }

  const handleDownload = () => {
    const ext = getFileExtension(artifact.kind)
    const mime = artifact.mimeType || 'text/plain; charset=utf-8'
    const blob = new Blob([artifact.content], { type: mime })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = sanitizeFilename(artifact.title, ext)
    document.body.appendChild(a)
    a.click()
    a.remove()
    URL.revokeObjectURL(url)
  }

  const handleResizePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault()
    dragStartRef.current = { y: e.clientY, h: height }
    const onMove = (ev: PointerEvent) => {
      if (!dragStartRef.current) return
      const nextH = Math.min(560, Math.max(180, dragStartRef.current.h + (ev.clientY - dragStartRef.current.y)))
      setHeight(nextH)
    }
    const onUp = () => {
      dragStartRef.current = null
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
  }

  const renderErrorBanner = (msg: string) => (
    <div className="bp2-art-error-bar" role="alert">
      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
        <AlertTriangle size={14} />
        <span>渲染失败或触发安全拦截：{msg}</span>
      </span>
      <button type="button" className="bp2-btn bp2-btn-sm" onClick={() => setMode('source')}>
        切至源码查看
      </button>
    </div>
  )

  const renderBody = (isFullscreenView: boolean) => {
    if (mode === 'source') {
      return (
        <pre className="bp2-art-source" style={isFullscreenView ? { maxHeight: 'none', flex: 1 } : undefined}>
          <code>{artifact.content}</code>
        </pre>
      )
    }

    if (artifact.kind === 'html') {
      if (renderError) {
        return renderErrorBanner(renderError)
      }
      return (
        <>
          <div
            className="bp2-art-iframe-wrap"
            style={isFullscreenView ? { flex: 1, height: '100%' } : { height: `${height}px` }}
          >
            {!iframeLoaded && (
              <div className="bp2-art-skeleton" aria-hidden="true">
                <div className="bp2-art-skeleton-bar" style={{ width: '42%' }} />
                <div className="bp2-art-skeleton-bar" style={{ width: '78%' }} />
                <div className="bp2-art-skeleton-bar" style={{ width: '64%' }} />
              </div>
            )}
            {/* 严禁添加 allow-same-origin，强制沙箱隔离 */}
            <iframe
              className="bp2-art-iframe"
              title={artifact.title || 'HTML Artifact'}
              sandbox="allow-scripts"
              srcDoc={artifact.content}
              onLoad={() => setIframeLoaded(true)}
              onError={() => setRenderError('HTML 沙箱加载异常')}
            />
          </div>
          {!isFullscreenView && (
            <div
              className="bp2-art-resize-handle"
              title="拖拽调整预览高度"
              onPointerDown={handleResizePointerDown}
            />
          )}
        </>
      )
    }

    if (artifact.kind === 'markdown') {
      return (
        <div className="bp2-art-markdown" style={isFullscreenView ? { maxHeight: 'none' } : undefined}>
          <ReactMarkdown>{artifact.content}</ReactMarkdown>
        </div>
      )
    }

    if (artifact.kind === 'json_table') {
      if (tableParsed?.error || !tableParsed?.table) {
        return renderErrorBanner(tableParsed?.error || '表格数据不可解析')
      }
      const { columns, rows } = tableParsed.table
      return (
        <div className="bp2-art-table-wrap" style={isFullscreenView ? { maxHeight: 'none' } : undefined}>
          <table className="bp2-art-table">
            <thead>
              <tr>
                {columns.map((col, idx) => (
                  <th key={`${col}-${idx}`}>{col}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((row, rIdx) => (
                <tr key={rIdx}>
                  {row.map((cell, cIdx) => (
                    <td key={cIdx}>{cell}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )
    }

    if (artifact.kind === 'chart') {
      if (chartParsed?.error || !chartParsed?.chart) {
        return renderErrorBanner(chartParsed?.error || '图表配置不可解析')
      }
      const { title, items } = chartParsed.chart
      const maxVal = Math.max(1, ...items.map((i) => Math.abs(i.value)))
      return (
        <div className="bp2-art-chart">
          {title && <div className="bp2-art-chart-title">{title}</div>}
          {items.length > 0 ? (
            <div className="bp2-art-chart-bars">
              {items.map((item, idx) => {
                const pct = Math.max(2, Math.round((Math.abs(item.value) / maxVal) * 100))
                return (
                  <div className="bp2-art-chart-row" key={`${item.label}-${idx}`}>
                    <span className="bp2-art-chart-label" title={item.label}>
                      {item.label}
                    </span>
                    <div className="bp2-art-chart-track">
                      <div className="bp2-art-chart-fill" style={{ width: `${pct}%` }} />
                    </div>
                    <span className="bp2-art-chart-val">{item.value}</span>
                  </div>
                )
              })}
            </div>
          ) : (
            <pre className="bp2-art-source">
              <code>{artifact.content}</code>
            </pre>
          )}
        </div>
      )
    }

    return (
      <pre className="bp2-art-source" style={isFullscreenView ? { maxHeight: 'none', flex: 1 } : undefined}>
        <code>{artifact.content}</code>
      </pre>
    )
  }

  const renderToolbarActions = (inFullscreen: boolean) => (
    <div className="bp2-art-actions">
      <div className="bp2-seg" role="tablist" aria-label="视图模式">
        <button
          type="button"
          role="tab"
          aria-selected={mode === 'render'}
          className={`bp2-seg-btn ${mode === 'render' ? 'is-active' : ''}`}
          onClick={() => setMode('render')}
        >
          渲染
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={mode === 'source'}
          className={`bp2-seg-btn ${mode === 'source' ? 'is-active' : ''}`}
          onClick={() => setMode('source')}
        >
          源码
        </button>
      </div>

      <button
        type="button"
        className={`bp2-btn bp2-btn-sm ${copied ? 'bp2-btn-ok' : ''}`}
        onClick={handleCopy}
        title="复制源码"
      >
        {copied ? <Check size={12} /> : <Copy size={12} />}
        <span>{copied ? '已复制' : '复制'}</span>
      </button>

      <button type="button" className="bp2-btn bp2-btn-sm" onClick={handleDownload} title="下载文件">
        <Download size={12} />
        <span>下载</span>
      </button>

      {inFullscreen ? (
        <button
          type="button"
          className="bp2-btn bp2-btn-sm"
          onClick={() => setFullscreen(false)}
          title="退出全屏 (Esc)"
        >
          <Minimize2 size={12} />
          <span>Esc 退出全屏</span>
        </button>
      ) : (
        <button
          type="button"
          className="bp2-btn bp2-btn-sm"
          onClick={() => setFullscreen(true)}
          title="全屏预览"
        >
          <Maximize2 size={12} />
          <span>全屏</span>
        </button>
      )}
    </div>
  )

  return (
    <>
      <div className={`bp2-art-card ${className}`.trim()}>
        <div className="bp2-art-header">
          <div className="bp2-art-meta">
            <span className="bp2-art-badge">{badgeText}</span>
            <span className="bp2-art-title" title={artifact.title}>
              {artifact.title || '未命名 Artifact'}
            </span>
            <span className="bp2-art-version">{versionLabel}</span>
          </div>
          {renderToolbarActions(false)}
        </div>
        <div className="bp2-art-body">{renderBody(false)}</div>
      </div>

      {fullscreen && (
        <div
          className="bp2-fullscreen-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label={`全屏预览：${artifact.title}`}
        >
          <div className="bp2-fullscreen-bar">
            <div className="bp2-art-meta">
              <span className="bp2-art-badge">{badgeText}</span>
              <span className="bp2-art-title">{artifact.title || '未命名 Artifact'}</span>
              <span className="bp2-art-version">{versionLabel}</span>
            </div>
            {renderToolbarActions(true)}
          </div>
          <div className="bp2-fullscreen-body">{renderBody(true)}</div>
        </div>
      )}
    </>
  )
}

export default InlineArtifactCard
