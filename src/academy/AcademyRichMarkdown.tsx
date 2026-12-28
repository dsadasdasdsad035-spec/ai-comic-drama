/**
 * 「学院（Academy）」富媒体 Markdown 渲染器与共享媒体灯箱 / 兜底组件
 * 同时服务于右侧阅读态正文与管理员编辑弹窗实时预览，确保所见即所得。
 *
 * 原生支持语法：
 * - 图片：`![alt](url)`（支持点击全屏灯箱预览 + onError 兜底；默认 loading="lazy" decoding="async"，仅章节首图可 eager）
 * - 音频：`[audio:名](url)`（带标题 `<audio controls preload="none" />` + onError 兜底）
 * - 视频：`[video:名](url)`（带标题 `<video controls playsInline preload="none" />` + onError 兜底）
 * - 文件：`[file:名](url)`（带图标、文件名、类型与下载按钮的语义文件卡片）
 * - 常规 Markdown（## / ### / 引用 / 代码块 / 分割线 / 斜体 / 加粗 / 行内代码 / 列表 / GFM 表格）
 */

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import ReactMarkdown, { type Components } from 'react-markdown'
import remarkBreaks from 'remark-breaks'
import remarkGfm from 'remark-gfm'
import {
  Check,
  Code2,
  Copy,
  Download,
  File as FileIcon,
  FileArchive,
  FileCode2,
  FileSpreadsheet,
  FileText,
  Film,
  ImageOff,
  Music,
  Terminal,
  VideoOff,
  VolumeX,
  X,
  ZoomIn,
} from 'lucide-react'
import type { AcademyMediaType } from './academyTypes'
import { copyTextToClipboard } from './academyShareLink'

export { copyTextToClipboard }

export interface LightboxImage {
  url: string
  title?: string
  caption?: string
}

export interface MediaErrorFallbackProps {
  kind: AcademyMediaType
  url: string
  compact?: boolean
}

const MEDIA_ERROR_LABELS: Record<AcademyMediaType, string> = {
  image: '图片加载失败',
  video: '视频加载失败',
  audio: '音频加载失败',
}

export const MediaErrorFallback: React.FC<MediaErrorFallbackProps> = ({
  kind,
  url,
  compact = false,
}) => {
  const label = MEDIA_ERROR_LABELS[kind]
  const Icon = kind === 'image' ? ImageOff : kind === 'video' ? VideoOff : VolumeX

  return (
    <div
      className={`ac-media-fallback ${compact ? 'is-compact' : ''}`}
      role="status"
      aria-label={`${label}：${url}`}
    >
      <div className="ac-media-fallback-head">
        <Icon size={compact ? 15 : 18} aria-hidden className="ac-icon-warn" />
        <span className="ac-media-fallback-title">{label}</span>
      </div>
      <span className="ac-media-fallback-url ac-mono" title={url}>
        {url}
      </span>
    </div>
  )
}

export interface AcademyLightboxProps {
  image: LightboxImage
  onClose: () => void
}

export const AcademyLightbox: React.FC<AcademyLightboxProps> = ({ image, onClose }) => {
  const [loadFailed, setLoadFailed] = useState(false)

  useEffect(() => {
    setLoadFailed(false)
  }, [image.url])

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [onClose])

  const hasCaption = Boolean(image.caption && image.caption !== image.title)
  const trimmedUrl = image.url.trim()
  const downloadFilename = buildMediaDownloadFilename(
    trimmedUrl,
    image.title || image.caption,
    'image',
  )

  return (
    <div
      className="ac-lightbox-backdrop"
      data-academy-md-lightbox
      role="dialog"
      aria-modal="true"
      aria-label={image.title ? `图片放大预览：${image.title}` : '图片放大预览'}
      onClick={onClose}
    >
      <div className="ac-lightbox-topbar" onClick={(e) => e.stopPropagation()}>
        {trimmedUrl && (
          <a
            href={trimmedUrl}
            download={downloadFilename}
            className="ac-lightbox-action-btn"
            data-academy-md-lightbox-download
            onClick={(e) => handleMediaDownloadClick(e, trimmedUrl, downloadFilename)}
            aria-label={image.title ? `下载原图：${image.title}` : `下载原图：${downloadFilename}`}
            title={`下载原图（${downloadFilename}）`}
          >
            <Download size={15} aria-hidden />
            <span>下载原图</span>
          </a>
        )}
        <button
          type="button"
          className="ac-lightbox-close"
          onClick={(e) => {
            e.stopPropagation()
            onClose()
          }}
          aria-label="关闭大图预览"
          title="关闭预览 (Esc)"
        >
          <X size={18} aria-hidden />
        </button>
      </div>

      <div className="ac-lightbox-wrap" onClick={(e) => e.stopPropagation()}>
        {loadFailed ? (
          <div className="ac-lightbox-fallback">
            <MediaErrorFallback kind="image" url={image.url} />
          </div>
        ) : (
          <img
            className="ac-lightbox-img"
            src={image.url}
            alt={image.title || image.caption || '预览图'}
            decoding="async"
            onError={() => setLoadFailed(true)}
          />
        )}

        {(image.title || hasCaption) && (
          <div className="ac-lightbox-meta">
            {image.title && <div className="ac-lightbox-title">{image.title}</div>}
            {hasCaption && <div className="ac-lightbox-caption">{image.caption}</div>}
          </div>
        )}
      </div>
    </div>
  )
}

/* ---------- 富媒体 Markdown 内联/块级卡片 ---------- */

function extractFilenameFromUrl(url: string): string {
  try {
    const clean = url.split('#')[0].split('?')[0]
    const seg = clean.split('/').pop() || ''
    return decodeURIComponent(seg).trim()
  } catch {
    return ''
  }
}

const DEFAULT_MEDIA_EXT: Record<AcademyMediaType, string> = {
  image: 'png',
  video: 'mp4',
  audio: 'mp3',
}

const DEFAULT_MEDIA_BASENAME: Record<AcademyMediaType, string> = {
  image: 'academy-image',
  video: 'academy-video',
  audio: 'academy-audio',
}

const DATA_URI_MIME_EXT: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/jpg': 'jpg',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'image/avif': 'avif',
  'image/svg+xml': 'svg',
  'video/mp4': 'mp4',
  'video/webm': 'webm',
  'video/quicktime': 'mov',
  'audio/mpeg': 'mp3',
  'audio/mp3': 'mp3',
  'audio/wav': 'wav',
  'audio/x-wav': 'wav',
  'audio/ogg': 'ogg',
  'audio/mp4': 'm4a',
  'audio/aac': 'aac',
  'audio/flac': 'flac',
  'audio/webm': 'webm',
}

function sanitizeDownloadFilename(raw: string): string {
  return raw
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^\.+/, '')
    .trim()
    .slice(0, 96)
    .trim()
}

function extractExtFromDataUri(url: string): string {
  const m = url.trim().match(/^data:([^;,]+)/i)
  if (!m) return ''
  const mime = m[1].toLowerCase()
  if (DATA_URI_MIME_EXT[mime]) return DATA_URI_MIME_EXT[mime]
  const subtype = mime.split('/')[1] || ''
  const cleanSubtype = subtype.replace(/\+.*$/, '').replace(/[^a-z0-9]/g, '')
  return cleanSubtype && cleanSubtype.length <= 6 ? cleanSubtype : ''
}

function buildMediaDownloadFilename(
  url: string,
  label: string | undefined,
  kind: AcademyMediaType,
): string {
  const trimmedUrl = url.trim()
  const isSpecialScheme = /^(data|blob):/i.test(trimmedUrl)
  const defaultExt = DEFAULT_MEDIA_EXT[kind]

  if (!isSpecialScheme) {
    const fromUrl = sanitizeDownloadFilename(extractFilenameFromUrl(trimmedUrl))
    if (fromUrl && /\.[a-zA-Z0-9]{1,8}$/.test(fromUrl)) {
      return fromUrl
    }
  }

  const ext = isSpecialScheme
    ? extractExtFromDataUri(trimmedUrl) || defaultExt
    : trimmedUrl.split('#')[0].split('?')[0].match(/\.([a-zA-Z0-9]{1,8})$/)?.[1]?.toLowerCase() ||
      defaultExt

  const sanitizedLabel = sanitizeDownloadFilename(label || '')
  if (sanitizedLabel) {
    if (/\.[a-zA-Z0-9]{1,8}$/.test(sanitizedLabel)) return sanitizedLabel
    return `${sanitizedLabel}.${ext}`
  }

  if (!isSpecialScheme) {
    const fromUrl = sanitizeDownloadFilename(extractFilenameFromUrl(trimmedUrl))
    if (fromUrl) return `${fromUrl}.${ext}`
  }

  return `${DEFAULT_MEDIA_BASENAME[kind]}.${ext}`
}

function isCrossOriginHttpUrl(url: string): boolean {
  const trimmed = url.trim()
  if (!/^https?:\/\//i.test(trimmed)) return false
  if (typeof window === 'undefined' || !window.location?.origin) return false
  try {
    return new URL(trimmed, window.location.href).origin !== window.location.origin
  } catch {
    return false
  }
}

async function downloadCrossOriginMedia(url: string, filename: string): Promise<void> {
  try {
    const res = await fetch(url, { mode: 'cors', credentials: 'omit' })
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    const blob = await res.blob()
    const objectUrl = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = objectUrl
    link.download = filename
    link.style.display = 'none'
    document.body.appendChild(link)
    link.click()
    document.body.removeChild(link)
    window.setTimeout(() => URL.revokeObjectURL(objectUrl), 10_000)
  } catch {
    // 跨域资源未开放 CORS 时退回新标签页/系统浏览器打开，避免当前学院页面跳转丢失
    window.open(url, '_blank', 'noopener,noreferrer')
  }
}

/**
 * 统一媒体下载点击处理：
 * - 始终 stopPropagation，避免误触图片放大预览或灯箱关闭；
 * - 同源、data: 与 blob: 链接不阻止默认行为，直接走原生 `<a href download>`，
 *   兼容 Chrome / Safari / Electron 桌面端一键下载（避免 target="_blank" 被 Electron 外链拦截）；
 * - 跨域 http(s) 链接通过 CORS Blob 触发浏览器下载，失败时退回新标签页打开。
 */
function handleMediaDownloadClick(
  e: React.MouseEvent<HTMLAnchorElement>,
  url: string,
  filename: string,
): void {
  e.stopPropagation()
  const trimmed = url.trim()
  if (!trimmed) {
    e.preventDefault()
    return
  }
  if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) {
    return
  }
  if (!isCrossOriginHttpUrl(trimmed)) {
    return
  }
  e.preventDefault()
  void downloadCrossOriginMedia(trimmed, filename)
}

function extractFileExt(name: string, url: string): string {
  const fromName = name.match(/\.([a-zA-Z0-9]{1,8})$/)?.[1]
  if (fromName) return fromName.toUpperCase()
  const cleanUrl = url.split('#')[0].split('?')[0]
  const fromUrl = cleanUrl.match(/\.([a-zA-Z0-9]{1,8})$/)?.[1]
  return fromUrl ? fromUrl.toUpperCase() : 'FILE'
}

function extractPlainTextFromChildren(children: React.ReactNode): string {
  if (typeof children === 'string' || typeof children === 'number') {
    return String(children)
  }
  if (Array.isArray(children)) {
    return children.map(extractPlainTextFromChildren).join('')
  }
  if (React.isValidElement<{ children?: React.ReactNode }>(children)) {
    return extractPlainTextFromChildren(children.props.children)
  }
  return ''
}

type RichLinkDirective =
  | { kind: 'audio'; title: string }
  | { kind: 'video'; title: string }
  | { kind: 'file'; title: string }

function parseRichLinkDirective(text: string): RichLinkDirective | null {
  const trimmed = text.trim()
  const m = trimmed.match(/^(audio|video|file):(.*)$/i)
  if (!m) return null
  const kind = m[1].toLowerCase() as 'audio' | 'video' | 'file'
  return { kind, title: m[2].trim() }
}

interface HastNodeLike {
  type?: string
  tagName?: string
  value?: string
  position?: {
    start?: {
      line?: number
    }
  }
  properties?: {
    className?: string | string[]
    dataFirstImage?: string
  }
  children?: HastNodeLike[]
}

function extractLangFromClassName(className: string | string[] | undefined): string {
  if (!className) return ''
  const raw = Array.isArray(className) ? className.join(' ') : String(className)
  const matched = raw.match(/\blanguage-([^\s]+)/i)
  return matched ? matched[1].trim() : ''
}

function extractCodeLanguage(node: HastNodeLike | undefined, children: React.ReactNode): string {
  if (node && Array.isArray(node.children)) {
    const codeHast = node.children.find(
      (child) => child.type === 'element' && child.tagName === 'code',
    )
    const fromHast = extractLangFromClassName(codeHast?.properties?.className)
    if (fromHast) return fromHast
  }

  for (const child of React.Children.toArray(children)) {
    if (React.isValidElement<{ className?: string }>(child)) {
      const fromElement = extractLangFromClassName(child.props.className)
      if (fromElement) return fromElement
    }
  }
  return ''
}

function formatCodeLanguageLabel(rawLang: string): string {
  const normalized = rawLang.trim().toLowerCase()
  if (!normalized || normalized === 'txt' || normalized === 'text' || normalized === 'plaintext') {
    return 'TEXT'
  }
  if (normalized === 'prompt') return 'PROMPT'
  return normalized.toUpperCase()
}

function shouldWrapCodeLanguage(langLabel: string): boolean {
  return (
    langLabel === 'PROMPT' ||
    langLabel === 'TEXT' ||
    langLabel === 'MARKDOWN' ||
    langLabel === 'MD'
  )
}

function isTerminalCodeLanguage(langLabel: string): boolean {
  return (
    langLabel === 'PROMPT' ||
    langLabel === 'BASH' ||
    langLabel === 'SH' ||
    langLabel === 'SHELL' ||
    langLabel === 'ZSH'
  )
}

function getHastText(node: HastNodeLike): string {
  if (node.type === 'text' && typeof node.value === 'string') return node.value
  if (Array.isArray(node.children)) {
    return node.children.map(getHastText).join('')
  }
  return ''
}

function isRichEmbedHastChild(child: HastNodeLike): boolean {
  if (child.type !== 'element') return false
  if (child.tagName === 'img') return true
  if (child.tagName === 'a') {
    return Boolean(parseRichLinkDirective(getHastText(child)))
  }
  return false
}

/**
 * 判断 `<p>` 节点是否包含富媒体内嵌（图片或 audio/video/file 卡片）。
 * 含块级媒体卡片时改用 `<div>` 承载，避免 `<p>` 嵌套块级元素导致 React DOM 告警。
 */
function paragraphHasBlockMedia(node: HastNodeLike | undefined): boolean {
  if (!node || !Array.isArray(node.children)) return false
  return node.children.some((child) => isRichEmbedHastChild(child))
}

interface MarkdownImageBlockProps {
  src: string
  alt?: string
  loading?: 'eager' | 'lazy'
  onZoomImage?: (img: LightboxImage) => void
}

const MarkdownImageBlock: React.FC<MarkdownImageBlockProps> = ({
  src,
  alt,
  loading = 'lazy',
  onZoomImage,
}) => {
  const [loadFailed, setLoadFailed] = useState(false)

  useEffect(() => {
    setLoadFailed(false)
  }, [src])

  const caption = alt?.trim() || ''
  const trimmedSrc = src.trim()

  if (loadFailed || !trimmedSrc) {
    return (
      <div className="ac-md-embed-card">
        <MediaErrorFallback kind="image" url={src || '空图片地址'} />
      </div>
    )
  }

  const downloadFilename = buildMediaDownloadFilename(trimmedSrc, caption, 'image')
  const fallbackTitle = /^(data|blob):/i.test(trimmedSrc)
    ? '课程图片'
    : extractFilenameFromUrl(trimmedSrc) || '课程图片'

  return (
    <figure className="ac-md-img-figure" data-academy-md-image>
      <div className="ac-md-img-stage">
        <button
          type="button"
          className="ac-md-img-btn"
          onClick={() =>
            onZoomImage?.({
              url: trimmedSrc,
              title: caption || fallbackTitle,
            })
          }
          aria-label={caption ? `点击放大查看：${caption}` : '点击放大查看图片'}
          title="点击全屏预览图片"
        >
          <img
            src={trimmedSrc}
            alt={caption || '课程配图'}
            loading={loading}
            decoding="async"
            onError={() => setLoadFailed(true)}
          />
          <span className="ac-media-zoom-overlay" aria-hidden="true">
            <span className="ac-media-zoom-hint">
              <ZoomIn size={13} aria-hidden />
              <span>全屏预览</span>
            </span>
          </span>
        </button>
        <div className="ac-md-img-toolbar" onClick={(e) => e.stopPropagation()}>
          <a
            href={trimmedSrc}
            download={downloadFilename}
            className="ac-md-img-dl-btn"
            data-academy-md-image-download
            onClick={(e) => handleMediaDownloadClick(e, trimmedSrc, downloadFilename)}
            aria-label={caption ? `下载原图：${caption}` : `下载原图：${downloadFilename}`}
            title={`下载原图（${downloadFilename}）`}
          >
            <Download size={13} aria-hidden />
            <span>下载原图</span>
          </a>
        </div>
      </div>
      {caption && <figcaption className="ac-md-img-caption">{caption}</figcaption>}
    </figure>
  )
}

interface MarkdownAudioCardProps {
  title: string
  url: string
}

const MarkdownAudioCard: React.FC<MarkdownAudioCardProps> = ({ title, url }) => {
  const [loadFailed, setLoadFailed] = useState(false)

  useEffect(() => {
    setLoadFailed(false)
  }, [url])

  const displayTitle = title || extractFilenameFromUrl(url) || '音频素材'
  const downloadFilename = buildMediaDownloadFilename(url, title, 'audio')

  return (
    <div className="ac-md-audio-card" data-academy-md-audio>
      <div className="ac-md-media-head">
        <span className="ac-md-media-title" title={displayTitle}>
          <Music size={14} aria-hidden className="ac-icon-accent" />
          <span>{displayTitle}</span>
        </span>
        <div className="ac-md-media-head-actions">
          <span className="ac-pill ac-mono">AUDIO</span>
          <a
            href={url}
            download={downloadFilename}
            className="ac-btn ac-btn-xs ac-md-media-dl"
            data-academy-md-audio-download
            onClick={(e) => handleMediaDownloadClick(e, url, downloadFilename)}
            aria-label={`下载音频：${displayTitle}`}
            title={`下载音频（${downloadFilename}）`}
          >
            <Download size={12} aria-hidden />
            <span>下载音频</span>
          </a>
        </div>
      </div>
      {loadFailed ? (
        <MediaErrorFallback kind="audio" url={url} compact />
      ) : (
        <audio
          className="ac-md-audio-player"
          src={url}
          controls
          preload="none"
          onError={() => setLoadFailed(true)}
        />
      )}
    </div>
  )
}

interface MarkdownVideoCardProps {
  title: string
  url: string
}

const MarkdownVideoCard: React.FC<MarkdownVideoCardProps> = ({ title, url }) => {
  const [loadFailed, setLoadFailed] = useState(false)

  useEffect(() => {
    setLoadFailed(false)
  }, [url])

  const displayTitle = title || extractFilenameFromUrl(url) || '视频素材'
  const downloadFilename = buildMediaDownloadFilename(url, title, 'video')

  return (
    <div className="ac-md-video-card" data-academy-md-video>
      <div className="ac-md-media-head">
        <span className="ac-md-media-title" title={displayTitle}>
          <Film size={14} aria-hidden className="ac-icon-accent" />
          <span>{displayTitle}</span>
        </span>
        <div className="ac-md-media-head-actions">
          <span className="ac-pill ac-mono">VIDEO</span>
          <a
            href={url}
            download={downloadFilename}
            className="ac-btn ac-btn-xs ac-md-media-dl"
            data-academy-md-video-download
            onClick={(e) => handleMediaDownloadClick(e, url, downloadFilename)}
            aria-label={`下载视频：${displayTitle}`}
            title={`下载视频（${downloadFilename}）`}
          >
            <Download size={12} aria-hidden />
            <span>下载视频</span>
          </a>
        </div>
      </div>
      {loadFailed ? (
        <MediaErrorFallback kind="video" url={url} />
      ) : (
        <video
          className="ac-md-video-player"
          src={url}
          controls
          playsInline
          preload="none"
          onError={() => setLoadFailed(true)}
        />
      )}
    </div>
  )
}

interface MarkdownFileCardProps {
  title: string
  url: string
}

function selectFileIcon(ext: string) {
  if (['ZIP', 'RAR', '7Z', 'TAR', 'GZ'].includes(ext)) return FileArchive
  if (['CSV', 'XLS', 'XLSX'].includes(ext)) return FileSpreadsheet
  if (['JSON', 'JS', 'TS', 'TSX', 'PY', 'HTML', 'CSS', 'YAML', 'YML'].includes(ext)) return FileCode2
  if (['PDF', 'DOC', 'DOCX', 'TXT', 'MD', 'PPT', 'PPTX'].includes(ext)) return FileText
  return FileIcon
}

const MarkdownFileCard: React.FC<MarkdownFileCardProps> = ({ title, url }) => {
  const displayName = title || extractFilenameFromUrl(url) || '附件文件'
  const ext = extractFileExt(displayName, url)
  const Icon = selectFileIcon(ext)

  return (
    <div className="ac-md-file-card" data-academy-md-file>
      <div className="ac-md-file-left">
        <span className="ac-md-file-icon" aria-hidden="true">
          <Icon size={17} aria-hidden />
        </span>
        <div className="ac-md-file-meta">
          <span className="ac-md-file-name" title={displayName}>
            {displayName}
          </span>
          <span className="ac-md-file-sub ac-mono">{ext} 附件</span>
        </div>
      </div>
      <a
        href={url}
        download={displayName}
        target="_blank"
        rel="noopener noreferrer"
        className="ac-btn ac-btn-sm ac-md-file-dl"
      >
        <Download size={13} aria-hidden />
        <span>下载</span>
      </a>
    </div>
  )
}

interface MarkdownCodeBlockProps extends React.HTMLAttributes<HTMLPreElement> {
  langLabel: string
  codeText: string
  onCopiedCode?: (lang: string) => void
}

const MarkdownCodeBlock: React.FC<MarkdownCodeBlockProps> = ({
  langLabel,
  codeText,
  onCopiedCode,
  className,
  children,
  ...preProps
}) => {
  const [copied, setCopied] = useState(false)
  const timerRef = useRef<number | null>(null)

  useEffect(() => {
    setCopied(false)
  }, [codeText])

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current)
      }
    }
  }, [])

  const handleCopy = useCallback(async () => {
    if (!codeText.trim()) return
    const ok = await copyTextToClipboard(codeText)
    if (!ok) return
    setCopied(true)
    onCopiedCode?.(langLabel)
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current)
    }
    timerRef.current = window.setTimeout(() => {
      setCopied(false)
      timerRef.current = null
    }, 1500)
  }, [codeText, langLabel, onCopiedCode])

  const isPrompt = langLabel === 'PROMPT'
  const wrapText = shouldWrapCodeLanguage(langLabel)
  const LangIcon = isTerminalCodeLanguage(langLabel) ? Terminal : Code2
  const preClassName = [
    'ac-md-code-pre',
    wrapText ? 'is-wrap' : '',
    className || '',
  ]
    .filter(Boolean)
    .join(' ')

  return (
    <div
      className={`ac-md-code-block ${isPrompt ? 'is-prompt' : ''}`}
      data-academy-md-code
      data-code-lang={langLabel}
    >
      <div className="ac-md-code-bar">
        <span className={`ac-md-code-lang ${isPrompt ? 'is-prompt' : ''}`}>
          <LangIcon size={12} aria-hidden />
          <span>{langLabel}</span>
        </span>
        <button
          type="button"
          className={`ac-copy-btn ac-md-code-copy-btn ${copied ? 'is-copied' : ''}`}
          data-academy-md-code-copy
          onClick={() => void handleCopy()}
          disabled={!codeText.trim()}
          aria-label={copied ? '已复制到剪贴板' : `复制 ${langLabel} 内容`}
        >
          {copied ? <Check size={12} aria-hidden /> : <Copy size={12} aria-hidden />}
          <span>{copied ? '已复制' : '复制'}</span>
        </button>
      </div>
      <pre className={preClassName} {...preProps}>
        {children}
      </pre>
    </div>
  )
}

const MARKDOWN_REMARK_PLUGINS = [remarkGfm, remarkBreaks]

/**
 * 轻量 HAST 插件：精准标记当前 Markdown 片段中的首张 `<img>`，
 * 确保即使在 React StrictMode 或多次渲染下，也仅对首图启用 `loading="eager"`。
 */
function rehypeMarkFirstImage() {
  return (tree: HastNodeLike) => {
    let marked = false
    const visit = (node: HastNodeLike | undefined) => {
      if (!node || marked) return
      if (node.type === 'element' && node.tagName === 'img') {
        node.properties = { ...(node.properties ?? {}), dataFirstImage: 'true' }
        marked = true
        return
      }
      if (Array.isArray(node.children)) {
        for (const child of node.children) {
          if (marked) break
          visit(child)
        }
      }
    }
    visit(tree)
  }
}

const MARKDOWN_REHYPE_PLUGINS_EAGER = [rehypeMarkFirstImage]

export interface AcademyMarkdownProps {
  content: string
  onZoomImage?: (img: LightboxImage) => void
  onCopiedCode?: (lang: string) => void
  /** 可选：紧跟在首行二级标题（h2）旁的轻量操作区（如「复制小节链接」按钮） */
  h2Action?: React.ReactNode
  /** 是否允许当前 Markdown 片段的首张正文图片使用 loading="eager"（其余图片恒为 lazy） */
  eagerFirstImage?: boolean
  className?: string
}

export const AcademyMarkdown: React.FC<AcademyMarkdownProps> = ({
  content,
  onZoomImage,
  onCopiedCode,
  h2Action,
  eagerFirstImage = false,
  className,
}) => {
  const components = useMemo<Components>(
    () => ({
      h2: ({ node, children, ...props }) => {
        const hastNode = node as unknown as HastNodeLike | undefined
        const startLine = hastNode?.position?.start?.line
        const shouldAttachAction =
          Boolean(h2Action) && (startLine === undefined || startLine === 1)
        if (!shouldAttachAction) {
          return <h2 {...props}>{children}</h2>
        }
        return (
          <div className="ac-md-h2-row">
            <h2 {...props}>{children}</h2>
            {h2Action}
          </div>
        )
      },
      p: ({ node, children, ...props }) => {
        if (paragraphHasBlockMedia(node as unknown as HastNodeLike)) {
          return <div className="ac-md-media-block">{children}</div>
        }
        return <p {...props}>{children}</p>
      },
      pre: ({ node, children, ...props }) => {
        const hastNode = node as unknown as HastNodeLike | undefined
        const langLabel = formatCodeLanguageLabel(extractCodeLanguage(hastNode, children))
        const rawCode = extractPlainTextFromChildren(children).replace(/\r?\n$/, '')
        return (
          <MarkdownCodeBlock
            langLabel={langLabel}
            codeText={rawCode}
            onCopiedCode={onCopiedCode}
            {...props}
          >
            {children}
          </MarkdownCodeBlock>
        )
      },
      img: ({ node, src, alt }) => {
        const hastNode = node as unknown as HastNodeLike | undefined
        const isFirst =
          eagerFirstImage && hastNode?.properties?.dataFirstImage === 'true'
        return (
          <MarkdownImageBlock
            src={src || ''}
            alt={alt}
            loading={isFirst ? 'eager' : 'lazy'}
            onZoomImage={onZoomImage}
          />
        )
      },
      a: ({ href, children, ...props }) => {
        const rawUrl = (href || '').trim()
        const plainText = extractPlainTextFromChildren(children)
        const directive = rawUrl ? parseRichLinkDirective(plainText) : null

        if (directive) {
          if (directive.kind === 'audio') {
            return <MarkdownAudioCard title={directive.title} url={rawUrl} />
          }
          if (directive.kind === 'video') {
            return <MarkdownVideoCard title={directive.title} url={rawUrl} />
          }
          return <MarkdownFileCard title={directive.title} url={rawUrl} />
        }

        const isExternal = Boolean(rawUrl && /^https?:\/\//i.test(rawUrl))
        return (
          <a
            href={href}
            target={isExternal ? '_blank' : undefined}
            rel={isExternal ? 'noopener noreferrer' : undefined}
            {...props}
          >
            {children}
          </a>
        )
      },
    }),
    [onZoomImage, onCopiedCode, h2Action, eagerFirstImage],
  )

  return (
    <div className={className ? `ac-markdown ${className}` : 'ac-markdown'}>
      <ReactMarkdown
        remarkPlugins={MARKDOWN_REMARK_PLUGINS}
        rehypePlugins={eagerFirstImage ? MARKDOWN_REHYPE_PLUGINS_EAGER : undefined}
        components={components}
      >
        {content}
      </ReactMarkdown>
    </div>
  )
}
