import React, { useEffect, useMemo, useRef, useState } from 'react'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import {
  AlertTriangle,
  Check,
  Copy,
  Download,
  ExternalLink,
  File,
  FileArchive,
  FileSpreadsheet,
  FileText,
  FolderOpen,
  Maximize2,
  Minimize2,
  Music,
  Presentation,
} from 'lucide-react'
import {
  getBotArtifactRawUrl,
  openBotArtifactFileApi,
  openBotArtifactFolderApi,
} from './botP2Api'
import type { BotArtifact, BotArtifactKind } from './botP2Types'
import './botP2.css'

export interface InlineArtifactCardProps {
  artifact: BotArtifact
  defaultHeight?: number
  className?: string
  initialMode?: 'render' | 'source'
}

export type ArtifactPreviewKind =
  | 'html'
  | 'markdown'
  | 'table'
  | 'json'
  | 'chart'
  | 'video'
  | 'audio'
  | 'image'
  | 'pdf'
  | 'binary'
  | 'text'

export interface ResolvedArtifactMeta {
  filePath?: string
  filename?: string
  mimeType?: string
  sizeBytes?: number
  ext: string
  previewKind: ArtifactPreviewKind
  badgeText: string
  hasLocalFile: boolean
  isTextLike: boolean
}

const VIDEO_EXTS = new Set(['mp4', 'webm', 'mov', 'm4v'])
const AUDIO_EXTS = new Set(['mp3', 'wav', 'ogg', 'm4a'])
const IMAGE_EXTS = new Set(['png', 'jpg', 'jpeg', 'webp', 'gif', 'svg', 'bmp'])
const PDF_EXTS = new Set(['pdf'])
const MARKDOWN_EXTS = new Set(['md', 'markdown'])
const HTML_EXTS = new Set(['html', 'htm'])
const DELIMITED_EXTS = new Set(['csv', 'tsv'])
const JSON_EXTS = new Set(['json'])
const CODE_TEXT_EXTS = new Set([
  'txt',
  'js',
  'mjs',
  'ts',
  'tsx',
  'py',
  'css',
  'yml',
  'yaml',
  'xml',
  'sh',
  'sql',
  'log',
])
const OFFICE_DOC_EXTS = new Set(['doc', 'docx', 'rtf', 'odt'])
const OFFICE_SHEET_EXTS = new Set(['xls', 'xlsx', 'ods'])
const OFFICE_SLIDE_EXTS = new Set(['ppt', 'pptx', 'odp', 'key'])
const ARCHIVE_EXTS = new Set(['zip', 'rar', '7z', 'tar', 'gz', 'tgz', 'bz2'])
const BINARY_EXTS = new Set([
  ...OFFICE_DOC_EXTS,
  ...OFFICE_SHEET_EXTS,
  ...OFFICE_SLIDE_EXTS,
  ...ARCHIVE_EXTS,
  'exe',
  'dmg',
  'pkg',
  'apk',
  'bin',
  'iso',
])

const KIND_BADGE: Record<string, string> = {
  html: 'HTML',
  markdown: 'MD',
  json_table: 'TABLE',
  table: 'TABLE',
  csv: 'CSV',
  chart: 'CHART',
  json: 'JSON',
  text: 'TEXT',
  video: 'VIDEO',
  audio: 'AUDIO',
  image: 'IMG',
  pdf: 'PDF',
  file: 'FILE',
}

function readMetaString(meta: Record<string, unknown> | undefined, keys: string[]): string | undefined {
  if (!meta) return undefined
  for (const key of keys) {
    const val = meta[key]
    if (typeof val === 'string' && val.trim()) return val.trim()
  }
  return undefined
}

function readMetaNumber(meta: Record<string, unknown> | undefined, keys: string[]): number | undefined {
  if (!meta) return undefined
  for (const key of keys) {
    const val = meta[key]
    if (typeof val === 'number' && Number.isFinite(val) && val >= 0) return val
    if (typeof val === 'string' && val.trim() && Number.isFinite(Number(val))) {
      const n = Number(val)
      if (n >= 0) return n
    }
  }
  return undefined
}

function extractBasename(p?: string): string | undefined {
  if (!p) return undefined
  const normalized = p.replace(/\\/g, '/')
  const parts = normalized.split('/').filter(Boolean)
  return parts.length > 0 ? parts[parts.length - 1] : undefined
}

function extractExt(name?: string): string {
  if (!name) return ''
  const clean = name.split('?')[0].split('#')[0]
  const base = extractBasename(clean) || clean
  const idx = base.lastIndexOf('.')
  if (idx <= 0 || idx === base.length - 1) return ''
  return base.slice(idx + 1).toLowerCase()
}

export function formatFileSize(bytes?: number): string {
  if (bytes == null || !Number.isFinite(bytes) || bytes < 0) return ''
  if (bytes < 1024) return `${Math.round(bytes)} B`
  const kb = bytes / 1024
  if (kb < 1024) return `${kb < 10 ? kb.toFixed(1) : Math.round(kb)} KB`
  const mb = kb / 1024
  if (mb < 1024) return `${mb < 10 ? mb.toFixed(2) : mb.toFixed(1)} MB`
  const gb = mb / 1024
  return `${gb.toFixed(2)} GB`
}

export function resolveArtifactMeta(artifact: BotArtifact): ResolvedArtifactMeta {
  const meta = artifact.metadata
  const filePath =
    artifact.filePath ||
    readMetaString(meta, ['filePath', 'file_path', 'localPath', 'local_path', 'path'])
  const filename =
    artifact.filename ||
    readMetaString(meta, ['filename', 'fileName', 'file_name', 'name']) ||
    extractBasename(filePath)
  const mimeType = (
    artifact.mimeType ||
    readMetaString(meta, ['mimeType', 'mime_type', 'contentType', 'content_type']) ||
    ''
  ).toLowerCase()
  const sizeBytes =
    artifact.sizeBytes ?? readMetaNumber(meta, ['sizeBytes', 'size_bytes', 'size', 'fileSize'])
  const ext = extractExt(filename) || extractExt(filePath) || extractExt(artifact.title)
  const rawKind = String(artifact.type || artifact.kind || '').toLowerCase()
  const hasLocalFile = Boolean(filePath || filename)

  let previewKind: ArtifactPreviewKind = 'text'
  if (rawKind === 'chart') {
    previewKind = 'chart'
  } else if (rawKind === 'html' || HTML_EXTS.has(ext) || mimeType.startsWith('text/html')) {
    previewKind = 'html'
  } else if (rawKind === 'video' || VIDEO_EXTS.has(ext) || mimeType.startsWith('video/')) {
    previewKind = 'video'
  } else if (rawKind === 'audio' || AUDIO_EXTS.has(ext) || mimeType.startsWith('audio/')) {
    previewKind = 'audio'
  } else if (rawKind === 'image' || IMAGE_EXTS.has(ext) || mimeType.startsWith('image/')) {
    previewKind = 'image'
  } else if (rawKind === 'pdf' || PDF_EXTS.has(ext) || mimeType === 'application/pdf') {
    previewKind = 'pdf'
  } else if (
    rawKind === 'markdown' ||
    rawKind === 'md' ||
    MARKDOWN_EXTS.has(ext) ||
    mimeType === 'text/markdown'
  ) {
    previewKind = 'markdown'
  } else if (
    rawKind === 'json_table' ||
    rawKind === 'table' ||
    rawKind === 'csv' ||
    DELIMITED_EXTS.has(ext) ||
    mimeType === 'text/csv' ||
    mimeType === 'text/tab-separated-values'
  ) {
    previewKind = 'table'
  } else if (
    rawKind === 'json' ||
    JSON_EXTS.has(ext) ||
    mimeType === 'application/json' ||
    mimeType.endsWith('+json')
  ) {
    previewKind = 'json'
  } else if (
    rawKind === 'code' ||
    rawKind === 'text' ||
    CODE_TEXT_EXTS.has(ext) ||
    mimeType.startsWith('text/')
  ) {
    previewKind = 'text'
  } else if (
    rawKind === 'file' ||
    BINARY_EXTS.has(ext) ||
    mimeType.includes('officedocument') ||
    mimeType.includes('msword') ||
    mimeType.includes('ms-excel') ||
    mimeType.includes('ms-powerpoint') ||
    mimeType === 'application/zip' ||
    mimeType === 'application/octet-stream' ||
    (!artifact.content && hasLocalFile)
  ) {
    previewKind = 'binary'
  }

  const isTextLike =
    previewKind === 'html' ||
    previewKind === 'markdown' ||
    previewKind === 'table' ||
    previewKind === 'json' ||
    previewKind === 'chart' ||
    previewKind === 'text'

  let badgeText = KIND_BADGE[rawKind] || (rawKind ? rawKind.toUpperCase() : 'FILE')
  if (ext && (previewKind === 'binary' || previewKind === 'video' || previewKind === 'audio' || previewKind === 'image' || previewKind === 'pdf' || DELIMITED_EXTS.has(ext) || CODE_TEXT_EXTS.has(ext))) {
    badgeText = ext.toUpperCase()
  } else if (previewKind === 'markdown') {
    badgeText = 'MD'
  } else if (previewKind === 'html') {
    badgeText = 'HTML'
  } else if (previewKind === 'json') {
    badgeText = 'JSON'
  } else if (previewKind === 'chart') {
    badgeText = 'CHART'
  }

  return {
    filePath,
    filename,
    mimeType: mimeType || undefined,
    sizeBytes,
    ext,
    previewKind,
    badgeText,
    hasLocalFile,
    isTextLike,
  }
}

function getFileExtension(kind: BotArtifactKind, ext: string): string {
  if (ext) return ext
  switch (kind) {
    case 'html':
      return 'html'
    case 'markdown':
      return 'md'
    case 'json_table':
    case 'chart':
    case 'json':
      return 'json'
    case 'csv':
      return 'csv'
    default:
      return 'txt'
  }
}

function sanitizeFilename(title: string, ext: string): string {
  const base = (title || 'artifact').replace(/[\\/:*?"<>|]+/g, '_').trim() || 'artifact'
  if (ext && base.toLowerCase().endsWith(`.${ext.toLowerCase()}`)) return base
  return ext ? `${base}.${ext}` : base
}

function isSafeHref(href?: string): boolean {
  if (!href) return false
  const trimmed = href.trim().toLowerCase()
  if (trimmed.startsWith('javascript:') || trimmed.startsWith('vbscript:') || trimmed.startsWith('data:')) {
    return false
  }
  return true
}

interface ParsedTable {
  columns: string[]
  rows: string[][]
}

function parseDelimitedTable(content: string, delimiter: ',' | '\t'): ParsedTable {
  const rows: string[][] = []
  let currentRow: string[] = []
  let currentField = ''
  let inQuotes = false
  const text = content.replace(/^\uFEFF/, '')

  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          currentField += '"'
          i++
        } else {
          inQuotes = false
        }
      } else {
        currentField += ch
      }
    } else if (ch === '"') {
      inQuotes = true
    } else if (ch === delimiter) {
      currentRow.push(currentField)
      currentField = ''
    } else if (ch === '\r') {
      if (text[i + 1] === '\n') i++
      currentRow.push(currentField)
      rows.push(currentRow)
      currentRow = []
      currentField = ''
    } else if (ch === '\n') {
      currentRow.push(currentField)
      rows.push(currentRow)
      currentRow = []
      currentField = ''
    } else {
      currentField += ch
    }
  }
  if (currentField.length > 0 || currentRow.length > 0) {
    currentRow.push(currentField)
    rows.push(currentRow)
  }

  const nonEmpty = rows.filter((r) => r.some((cell) => cell.trim() !== ''))
  if (nonEmpty.length === 0) return { columns: [], rows: [] }
  const columns = nonEmpty[0].map((c, idx) => c.trim() || `列 ${idx + 1}`)
  const bodyRows = nonEmpty.slice(1).map((r) => {
    const padded = r.slice(0, columns.length)
    while (padded.length < columns.length) padded.push('')
    return padded
  })
  return { columns, rows: bodyRows }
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
      if (!Array.isArray(obj.columns) && !Array.isArray(obj.rows)) {
        return { table: null, error: '表格数据格式无效' }
      }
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

function parseAnyTable(
  content: string,
  ext: string,
  mimeType?: string,
): { table: ParsedTable | null; error: string | null } {
  const trimmed = (content || '').trim()
  if (!trimmed) return { table: { columns: [], rows: [] }, error: null }
  if (ext === 'tsv' || mimeType === 'text/tab-separated-values') {
    return { table: parseDelimitedTable(content, '\t'), error: null }
  }
  if (ext === 'csv' || mimeType === 'text/csv') {
    return { table: parseDelimitedTable(content, ','), error: null }
  }
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    return parseJsonTable(content)
  }
  // 兜底尝试 CSV 解析
  return { table: parseDelimitedTable(content, ','), error: null }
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

function renderBinaryIcon(ext: string) {
  if (OFFICE_SHEET_EXTS.has(ext)) return <FileSpreadsheet size={28} />
  if (OFFICE_SLIDE_EXTS.has(ext)) return <Presentation size={28} />
  if (OFFICE_DOC_EXTS.has(ext)) return <FileText size={28} />
  if (ARCHIVE_EXTS.has(ext)) return <FileArchive size={28} />
  return <File size={28} />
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
  const [openingFolder, setOpeningFolder] = useState(false)
  const [openingFile, setOpeningFile] = useState(false)
  const [actionToast, setActionToast] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null)
  const [rawContent, setRawContent] = useState<string | null>(null)
  const [rawLoading, setRawLoading] = useState(false)
  const [rawError, setRawError] = useState<string | null>(null)
  const dragStartRef = useRef<{ y: number; h: number } | null>(null)
  const toastTimerRef = useRef<number | null>(null)

  const resolved = useMemo(() => resolveArtifactMeta(artifact), [artifact])
  const rawUrl = useMemo(() => getBotArtifactRawUrl(artifact.id), [artifact.id])
  const versionLabel = `v${artifact.version ?? 1}`
  const isMediaOrBinary =
    resolved.previewKind === 'video' ||
    resolved.previewKind === 'audio' ||
    resolved.previewKind === 'image' ||
    resolved.previewKind === 'pdf' ||
    resolved.previewKind === 'binary'
  const hasInlineContent = Boolean(artifact.content && artifact.content.trim().length > 0)
  const shouldFetchRaw = resolved.isTextLike && !hasInlineContent && Boolean(artifact.id)

  useEffect(() => {
    if (!shouldFetchRaw) {
      setRawContent(null)
      setRawLoading(false)
      setRawError(null)
      return
    }
    const controller = new AbortController()
    setRawLoading(true)
    setRawError(null)
    setRawContent(null)

    void (async () => {
      try {
        const res = await fetch(rawUrl, { signal: controller.signal })
        if (!res.ok) {
          throw new Error(`读取文件内容失败 (${res.status})`)
        }
        const text = await res.text()
        if (!controller.signal.aborted) {
          setRawContent(text)
        }
      } catch (err) {
        if (controller.signal.aborted || (err instanceof DOMException && err.name === 'AbortError')) {
          return
        }
        setRawError(err instanceof Error ? err.message : '加载正文失败')
      } finally {
        if (!controller.signal.aborted) {
          setRawLoading(false)
        }
      }
    })()

    return () => {
      controller.abort()
    }
  }, [shouldFetchRaw, rawUrl, artifact.id, artifact.version])

  const effectiveContent = hasInlineContent ? artifact.content : (rawContent ?? artifact.content ?? '')
  const hasTextContent = Boolean(effectiveContent && effectiveContent.length > 0)
  const canToggleSource = hasTextContent && !isMediaOrBinary
  const showSystemOpen = resolved.hasLocalFile || resolved.previewKind !== 'text'

  const showToast = (kind: 'ok' | 'err', text: string) => {
    setActionToast({ kind, text })
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current)
    toastTimerRef.current = window.setTimeout(() => setActionToast(null), 2600)
  }

  useEffect(() => {
    return () => {
      if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current)
    }
  }, [])

  useEffect(() => {
    setIframeLoaded(false)
    setRenderError(null)
  }, [artifact.id, effectiveContent, artifact.version])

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
    () =>
      resolved.previewKind === 'table'
        ? parseAnyTable(effectiveContent, resolved.ext, resolved.mimeType)
        : null,
    [resolved.previewKind, resolved.ext, resolved.mimeType, effectiveContent],
  )

  const jsonFormatted = useMemo(() => {
    if (resolved.previewKind !== 'json') return null
    const trimmed = effectiveContent.trim()
    if (!trimmed) return { text: '', error: null as string | null }
    try {
      const parsed = JSON.parse(trimmed)
      return { text: JSON.stringify(parsed, null, 2), error: null as string | null }
    } catch (err) {
      return { text: effectiveContent, error: err instanceof Error ? err.message : 'JSON 解析失败' }
    }
  }, [resolved.previewKind, effectiveContent])

  const chartParsed = useMemo(
    () => (resolved.previewKind === 'chart' ? parseChartData(effectiveContent) : null),
    [resolved.previewKind, effectiveContent],
  )

  const handleCopy = async () => {
    if (!hasTextContent) return
    try {
      await navigator.clipboard.writeText(effectiveContent)
      setCopied(true)
      window.setTimeout(() => setCopied(false), 1500)
    } catch {
      // 忽略剪贴板权限异常
    }
  }

  const handleDownload = () => {
    const ext = getFileExtension(artifact.kind, resolved.ext)
    const downloadName = resolved.filename || sanitizeFilename(artifact.title, ext)
    if (isMediaOrBinary || (!hasTextContent && resolved.hasLocalFile)) {
      const a = document.createElement('a')
      a.href = rawUrl
      a.download = downloadName
      document.body.appendChild(a)
      a.click()
      a.remove()
      return
    }
    const mime = resolved.mimeType || 'text/plain; charset=utf-8'
    const blob = new Blob([effectiveContent], { type: mime })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = downloadName
    document.body.appendChild(a)
    a.click()
    a.remove()
    URL.revokeObjectURL(url)
  }

  const handleOpenFolder = async () => {
    if (openingFolder) return
    setOpeningFolder(true)
    try {
      await openBotArtifactFolderApi(artifact.id)
      showToast('ok', '已打开所在文件夹')
    } catch (err) {
      showToast('err', err instanceof Error ? err.message : '打开文件夹失败')
    } finally {
      setOpeningFolder(false)
    }
  }

  const handleOpenFile = async () => {
    if (openingFile) return
    setOpeningFile(true)
    try {
      await openBotArtifactFileApi(artifact.id)
      showToast('ok', '已调用系统应用打开')
    } catch (err) {
      showToast('err', err instanceof Error ? err.message : '系统打开失败')
    } finally {
      setOpeningFile(false)
    }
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
      {canToggleSource && (
        <button type="button" className="bp2-btn bp2-btn-sm" onClick={() => setMode('source')}>
          切至源码查看
        </button>
      )}
    </div>
  )

  const renderBody = (isFullscreenView: boolean) => {
    if (resolved.isTextLike && rawLoading && !hasTextContent) {
      return (
        <div className="bp2-art-skeleton" aria-live="polite" aria-busy="true">
          <div className="bp2-art-skeleton-bar" style={{ width: '42%' }} />
          <div className="bp2-art-skeleton-bar" style={{ width: '78%' }} />
          <div className="bp2-art-skeleton-bar" style={{ width: '64%' }} />
        </div>
      )
    }

    if (resolved.isTextLike && rawError && !hasTextContent) {
      return (
        <div className="bp2-art-error-bar" role="alert">
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
            <AlertTriangle size={14} />
            <span>正文加载失败：{rawError}</span>
          </span>
        </div>
      )
    }

    if (mode === 'source' && canToggleSource) {
      return (
        <pre className="bp2-art-source" style={isFullscreenView ? { maxHeight: 'none', flex: 1 } : undefined}>
          <code>{effectiveContent}</code>
        </pre>
      )
    }

    if (resolved.previewKind === 'html') {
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
              srcDoc={effectiveContent}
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

    if (resolved.previewKind === 'video') {
      return (
        <div className={`bp2-art-media-wrap ${isFullscreenView ? 'is-fullscreen' : ''}`}>
          <video className="bp2-art-video" controls preload="metadata" src={rawUrl} />
        </div>
      )
    }

    if (resolved.previewKind === 'audio') {
      const sizeStr = formatFileSize(resolved.sizeBytes)
      return (
        <div className="bp2-art-audio-wrap">
          <div className="bp2-art-audio-meta">
            <span className="bp2-art-file-icon">
              <Music size={20} />
            </span>
            <div className="bp2-art-file-info">
              <div className="bp2-art-file-name" title={resolved.filename || artifact.title}>
                {resolved.filename || artifact.title || '音频文件'}
              </div>
              {sizeStr && <div className="bp2-art-file-sub bp2-mono">{sizeStr}</div>}
            </div>
          </div>
          <audio className="bp2-art-audio" controls src={rawUrl} />
        </div>
      )
    }

    if (resolved.previewKind === 'image') {
      return (
        <div className={`bp2-art-media-wrap ${isFullscreenView ? 'is-fullscreen' : ''}`}>
          <img
            className="bp2-art-image"
            src={rawUrl}
            alt={artifact.title || resolved.filename || '图片预览'}
          />
        </div>
      )
    }

    if (resolved.previewKind === 'pdf') {
      return (
        <>
          <div
            className="bp2-art-pdf-wrap"
            style={isFullscreenView ? { flex: 1, height: '100%' } : { height: `${Math.max(height, 360)}px` }}
          >
            <iframe
              className="bp2-art-pdf-iframe"
              title={artifact.title || resolved.filename || 'PDF 预览'}
              src={rawUrl}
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

    if (resolved.previewKind === 'binary') {
      const displayName = resolved.filename || artifact.title || '未命名文件'
      const sizeStr = formatFileSize(resolved.sizeBytes)
      return (
        <div className="bp2-art-file-card">
          <div className="bp2-art-file-icon is-lg">{renderBinaryIcon(resolved.ext)}</div>
          <div className="bp2-art-file-info">
            <div className="bp2-art-file-name-row">
              <span className="bp2-art-badge">{resolved.badgeText}</span>
              <span className="bp2-art-file-name" title={displayName}>
                {displayName}
              </span>
            </div>
            <div className="bp2-art-file-meta-row">
              {sizeStr && <span className="bp2-mono">{sizeStr}</span>}
              {resolved.mimeType && <span>{resolved.mimeType}</span>}
            </div>
            {resolved.filePath && (
              <div className="bp2-art-file-path bp2-mono" title={resolved.filePath}>
                {resolved.filePath}
              </div>
            )}
            <div className="bp2-art-file-actions">
              <button
                type="button"
                className="bp2-btn bp2-btn-sm bp2-btn-primary"
                onClick={() => void handleOpenFile()}
                disabled={openingFile}
              >
                <ExternalLink size={12} />
                <span>{openingFile ? '打开中…' : '系统应用打开'}</span>
              </button>
              <button
                type="button"
                className="bp2-btn bp2-btn-sm"
                onClick={() => void handleOpenFolder()}
                disabled={openingFolder}
              >
                <FolderOpen size={12} />
                <span>{openingFolder ? '打开中…' : '打开所在文件夹'}</span>
              </button>
              <button type="button" className="bp2-btn bp2-btn-sm" onClick={handleDownload}>
                <Download size={12} />
                <span>下载</span>
              </button>
            </div>
          </div>
        </div>
      )
    }

    if (resolved.previewKind === 'markdown') {
      return (
        <div className="bp2-art-markdown" style={isFullscreenView ? { maxHeight: 'none' } : undefined}>
          <ReactMarkdown
            remarkPlugins={[remarkGfm]}
            components={{
              a: ({ href, children, ...props }) => {
                if (!isSafeHref(href)) {
                  return <span>{children}</span>
                }
                return (
                  <a href={href} target="_blank" rel="noopener noreferrer" {...props}>
                    {children}
                  </a>
                )
              },
            }}
          >
            {effectiveContent}
          </ReactMarkdown>
        </div>
      )
    }

    if (resolved.previewKind === 'json') {
      return (
        <pre className="bp2-art-source" style={isFullscreenView ? { maxHeight: 'none', flex: 1 } : undefined}>
          <code>{jsonFormatted?.text ?? effectiveContent}</code>
        </pre>
      )
    }

    if (resolved.previewKind === 'table') {
      // 普通 JSON 若无法解析为表格，直接回退为源码视图而非报错
      const isPlainJson =
        String(artifact.type || artifact.kind || '').toLowerCase() === 'json' || resolved.ext === 'json'
      if (tableParsed?.error || !tableParsed?.table) {
        if (isPlainJson) {
          return (
            <pre className="bp2-art-source" style={isFullscreenView ? { maxHeight: 'none', flex: 1 } : undefined}>
              <code>{effectiveContent}</code>
            </pre>
          )
        }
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

    if (resolved.previewKind === 'chart') {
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
              <code>{effectiveContent}</code>
            </pre>
          )}
        </div>
      )
    }

    return (
      <pre className="bp2-art-source" style={isFullscreenView ? { maxHeight: 'none', flex: 1 } : undefined}>
        <code>{effectiveContent}</code>
      </pre>
    )
  }

  const renderToolbarActions = (inFullscreen: boolean) => (
    <div className="bp2-art-actions">
      {canToggleSource && (
        <div className="bp2-seg" role="tablist" aria-label="视图模式">
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'render'}
            className={`bp2-seg-btn ${mode === 'render' ? 'is-active' : ''}`}
            onClick={() => setMode('render')}
          >
            预览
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
      )}

      {showSystemOpen && (
        <button
          type="button"
          className="bp2-btn bp2-btn-sm"
          onClick={() => void handleOpenFile()}
          disabled={openingFile}
          title="使用系统默认应用打开"
        >
          <ExternalLink size={12} />
          <span>{openingFile ? '打开中…' : '系统打开'}</span>
        </button>
      )}

      <button
        type="button"
        className="bp2-btn bp2-btn-sm"
        onClick={() => void handleOpenFolder()}
        disabled={openingFolder}
        title="在系统文件管理器中打开所在文件夹"
      >
        <FolderOpen size={12} />
        <span>{openingFolder ? '打开中…' : '打开文件夹'}</span>
      </button>

      {hasTextContent && (
        <button
          type="button"
          className={`bp2-btn bp2-btn-sm ${copied ? 'bp2-btn-ok' : ''}`}
          onClick={handleCopy}
          title="复制源码"
        >
          {copied ? <Check size={12} /> : <Copy size={12} />}
          <span>{copied ? '已复制' : '复制'}</span>
        </button>
      )}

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
            <span className="bp2-art-badge">{resolved.badgeText}</span>
            <span className="bp2-art-title" title={artifact.title || resolved.filename}>
              {artifact.title || resolved.filename || '未命名 Artifact'}
            </span>
            <span className="bp2-art-version">{versionLabel}</span>
          </div>
          {renderToolbarActions(false)}
        </div>
        {actionToast && (
          <div className={`bp2-art-toast ${actionToast.kind === 'ok' ? 'is-ok' : 'is-err'}`} role="status">
            {actionToast.text}
          </div>
        )}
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
              <span className="bp2-art-badge">{resolved.badgeText}</span>
              <span className="bp2-art-title">{artifact.title || resolved.filename || '未命名 Artifact'}</span>
              <span className="bp2-art-version">{versionLabel}</span>
            </div>
            {renderToolbarActions(true)}
          </div>
          {actionToast && (
            <div className={`bp2-art-toast ${actionToast.kind === 'ok' ? 'is-ok' : 'is-err'}`} role="status">
              {actionToast.text}
            </div>
          )}
          <div className="bp2-fullscreen-body">{renderBody(true)}</div>
        </div>
      )}
    </>
  )
}

export default InlineArtifactCard
