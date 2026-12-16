import React, { useEffect, useMemo, useState } from 'react'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import {
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  Download,
  ExternalLink,
  Eye,
  File,
  FileSpreadsheet,
  FileText,
  FolderOpen,
  Maximize2,
  Music,
  Presentation,
} from 'lucide-react'
import type { BotGroupMember, GroupMessageAttachment } from './botP1Types'
import type { BotArtifact } from './botP2Types'
import {
  getBotArtifactApi,
  getBotArtifactRawUrl,
  openBotArtifactFileApi,
  openBotArtifactFolderApi,
} from './botP2Api'
import {
  formatFileSize,
  InlineArtifactCard,
  resolveArtifactMeta,
} from './InlineArtifactCard'

export interface PreviewImagePayload {
  src: string
  alt?: string
}

export interface BotMessageRichContentProps {
  content: string
  members: BotGroupMember[]
  artifactId?: string
  attachments?: GroupMessageAttachment[]
  onOpenArtifact?: (artifactId: string) => void
  onPreviewImage?: (img: PreviewImagePayload) => void
}

type MediaAttachmentKind = 'video' | 'audio' | 'image' | 'pdf' | 'file'

interface ExtractedAttachment {
  raw: string
  url: string
  label: string
  ext: string
  badge: string
  kind: MediaAttachmentKind
  isWebAccessible: boolean
  sizeBytes?: number
}

const VIDEO_EXTS = new Set(['mp4', 'webm', 'mov', 'm4v'])
const AUDIO_EXTS = new Set(['mp3', 'wav', 'ogg', 'm4a'])
const IMAGE_EXTS = new Set(['png', 'jpg', 'jpeg', 'webp', 'gif', 'svg'])
const PDF_EXTS = new Set(['pdf'])
const DOC_EXTS = new Set(['doc', 'docx', 'rtf', 'odt'])
const SHEET_EXTS = new Set(['xls', 'xlsx', 'csv', 'tsv', 'ods'])
const SLIDE_EXTS = new Set(['ppt', 'pptx', 'odp', 'key'])
const MD_EXTS = new Set(['md', 'markdown'])
const FILE_EXTS = new Set([...DOC_EXTS, ...SHEET_EXTS, ...SLIDE_EXTS])

function isMarkdownMedia(ext?: string, mimeType?: string): boolean {
  if (ext && MD_EXTS.has(ext.toLowerCase())) return true
  const mime = String(mimeType || '').trim().toLowerCase()
  return mime === 'text/markdown' || mime === 'text/x-markdown' || mime.startsWith('text/markdown;')
}

const artifactCache = new Map<string, BotArtifact>()
const artifactPending = new Map<string, Promise<BotArtifact | null>>()

async function fetchArtifactCached(id: string): Promise<BotArtifact | null> {
  const hit = artifactCache.get(id)
  if (hit) return hit
  const inflight = artifactPending.get(id)
  if (inflight) return inflight
  const p = getBotArtifactApi(id)
    .then((art) => {
      if (art) artifactCache.set(id, art)
      return art
    })
    .catch(() => null)
    .finally(() => {
      artifactPending.delete(id)
    })
  artifactPending.set(id, p)
  return p
}

function isSafeUrl(url?: string): boolean {
  if (!url) return false
  const trimmed = url.trim().toLowerCase()
  if (
    trimmed.startsWith('javascript:') ||
    trimmed.startsWith('vbscript:') ||
    trimmed.startsWith('data:')
  ) {
    return false
  }
  return (
    trimmed.startsWith('http://') ||
    trimmed.startsWith('https://') ||
    trimmed.startsWith('/') ||
    trimmed.startsWith('blob:') ||
    trimmed.startsWith('#') ||
    trimmed.startsWith('mailto:')
  )
}

function isWebAccessibleUrl(url: string): boolean {
  const trimmed = url.trim()
  if (/^https?:\/\//i.test(trimmed)) return true
  if (
    trimmed.startsWith('/api/') ||
    trimmed.startsWith('/project-assets/') ||
    trimmed.startsWith('/videos/') ||
    trimmed.startsWith('/generated/') ||
    trimmed.startsWith('/voices/') ||
    trimmed.startsWith('/uploads/')
  ) {
    return true
  }
  return false
}

function extractExtFromUrl(raw: string): string {
  const clean = raw.split('?')[0].split('#')[0]
  const lastSlash = clean.lastIndexOf('/')
  const base = lastSlash >= 0 ? clean.slice(lastSlash + 1) : clean
  const dot = base.lastIndexOf('.')
  if (dot <= 0 || dot === base.length - 1) return ''
  return base.slice(dot + 1).toLowerCase()
}

function extractFilenameFromUrl(raw: string): string {
  const clean = raw.split('?')[0].split('#')[0]
  const parts = clean.replace(/\\/g, '/').split('/').filter(Boolean)
  const last = parts[parts.length - 1] || raw
  try {
    return decodeURIComponent(last)
  } catch {
    return last
  }
}

function classifyExt(ext: string): MediaAttachmentKind | null {
  if (VIDEO_EXTS.has(ext)) return 'video'
  if (AUDIO_EXTS.has(ext)) return 'audio'
  if (IMAGE_EXTS.has(ext)) return 'image'
  if (PDF_EXTS.has(ext)) return 'pdf'
  if (FILE_EXTS.has(ext)) return 'file'
  return null
}

function stripTrailingPunctuation(s: string): string {
  return s.replace(/[),.;:!?，。；：！？》」』】"'`]+$/, '')
}

function extractAttachmentsFromContent(content: string): {
  attachments: ExtractedAttachment[]
} {
  if (!content) return { attachments: [] }
  // 排除围栏代码块，避免把示例代码里的路径误识别为附件
  const withoutFences = content.replace(/```[\s\S]*?```/g, ' ')

  // 记录已在 Markdown 图片语法 ![alt](url) 中出现的图片，避免重复渲染
  const mdImageUrls = new Set<string>()
  const mdImgRe = /!\[[^\]]*\]\(([^)\s]+)\)/g
  let m: RegExpExecArray | null
  while ((m = mdImgRe.exec(withoutFences)) !== null) {
    mdImageUrls.add(m[1].trim())
  }

  const seen = new Set<string>()
  const attachments: ExtractedAttachment[] = []

  const pushCandidate = (rawUrl: string, customLabel?: string) => {
    const cleaned = stripTrailingPunctuation(rawUrl.trim())
    if (!cleaned || seen.has(cleaned)) return
    const ext = extractExtFromUrl(cleaned)
    const kind = classifyExt(ext)
    if (!kind) return
    if (kind === 'image' && mdImageUrls.has(cleaned)) return

    const webAccessible = isWebAccessibleUrl(cleaned)
    if (webAccessible && !isSafeUrl(cleaned)) return
    // 音视频与图片若不是可访问 URL，退化为文件卡片
    const effectiveKind: MediaAttachmentKind =
      !webAccessible && (kind === 'video' || kind === 'audio' || kind === 'image' || kind === 'pdf')
        ? 'file'
        : kind

    seen.add(cleaned)
    attachments.push({
      raw: cleaned,
      url: cleaned,
      label: customLabel?.trim() || extractFilenameFromUrl(cleaned),
      ext,
      badge: ext.toUpperCase() || 'FILE',
      kind: effectiveKind,
      isWebAccessible: webAccessible,
    })
  }

  // 1. Markdown 链接 [label](url)
  const mdLinkRe = /(?<!!)\[([^\]]+)\]\(([^)\s]+)\)/g
  while ((m = mdLinkRe.exec(withoutFences)) !== null) {
    pushCandidate(m[2], m[1])
  }

  // 2. 裸 HTTP(S) URL
  const httpRe = /https?:\/\/[^\s<>()[\]"'`]+/gi
  while ((m = httpRe.exec(withoutFences)) !== null) {
    pushCandidate(m[0])
  }

  // 3. 站内相对路径或本地绝对路径（带已知扩展名）
  const pathRe = /(?:^|[\s(`"'（【])((?:\/[\w.@%+\-\u4e00-\u9fa5]+)+\.(?:mp4|webm|mov|m4v|mp3|wav|ogg|m4a|png|jpe?g|webp|gif|svg|pdf|docx?|xlsx?|pptx?|csv|tsv)(?:\?[^\s<>()[\]"'`]*)?)/gi
  while ((m = pathRe.exec(withoutFences)) !== null) {
    pushCandidate(m[1])
  }

  return { attachments }
}

function renderFileIcon(ext: string) {
  if (SHEET_EXTS.has(ext)) return <FileSpreadsheet size={18} />
  if (SLIDE_EXTS.has(ext)) return <Presentation size={18} />
  if (DOC_EXTS.has(ext) || MD_EXTS.has(ext) || PDF_EXTS.has(ext)) return <FileText size={18} />
  if (AUDIO_EXTS.has(ext)) return <Music size={18} />
  return <File size={18} />
}

/** 将文本子节点中的 @Bot 高亮为胶囊 */
function highlightMentionsInChildren(
  children: React.ReactNode,
  splitRe: RegExp | null,
  tokenSet: Set<string>,
): React.ReactNode {
  if (!splitRe || tokenSet.size === 0) return children

  const transform = (node: React.ReactNode, keyPrefix: string): React.ReactNode => {
    if (typeof node === 'string') {
      if (!node.includes('@')) return node
      const parts = node.split(splitRe)
      if (parts.length <= 1) return node
      return parts.map((part, idx) => {
        if (part.startsWith('@') && tokenSet.has(part.slice(1))) {
          return (
            <span key={`${keyPrefix}-${idx}`} className="bot-mention-pill">
              {part}
            </span>
          )
        }
        return part
      })
    }
    if (Array.isArray(node)) {
      return node.map((child, idx) => (
        <React.Fragment key={`${keyPrefix}-arr-${idx}`}>
          {transform(child, `${keyPrefix}-${idx}`)}
        </React.Fragment>
      ))
    }
    if (React.isValidElement<{ children?: React.ReactNode }>(node)) {
      // 不处理代码块、链接内部
      if (node.type === 'code' || node.type === 'pre' || node.type === 'a') {
        return node
      }
      if (node.props && node.props.children !== undefined) {
        return React.cloneElement(node, {
          ...node.props,
          children: transform(node.props.children, `${keyPrefix}-el`),
        })
      }
    }
    return node
  }

  return transform(children, 'm')
}

function extractCodeText(node: React.ReactNode): string {
  if (typeof node === 'string') return node
  if (typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(extractCodeText).join('')
  if (React.isValidElement<{ children?: React.ReactNode }>(node)) {
    return extractCodeText(node.props.children)
  }
  return ''
}

const MarkdownCodeBlock: React.FC<{ children?: React.ReactNode }> = ({ children }) => {
  const [copied, setCopied] = useState(false)

  let lang = ''
  if (React.isValidElement<{ className?: string; children?: React.ReactNode }>(children)) {
    const cls = children.props.className || ''
    const match = /language-([\w+-]+)/i.exec(cls)
    if (match) lang = match[1]
  }
  const codeText = useMemo(() => extractCodeText(children).replace(/\n$/, ''), [children])

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(codeText)
      setCopied(true)
      window.setTimeout(() => setCopied(false), 1500)
    } catch {
      /* 忽略剪贴板异常 */
    }
  }

  return (
    <div className="bot-md-codeblock">
      <div className="bot-md-codeblock-head">
        <span className="bot-md-codeblock-lang">{lang || 'code'}</span>
        <button
          type="button"
          className="bot-md-codeblock-copy"
          onClick={() => void handleCopy()}
          title="复制代码"
        >
          {copied ? <Check size={12} /> : <Copy size={12} />}
          <span>{copied ? '已复制' : '复制'}</span>
        </button>
      </div>
      <pre className="bot-md-pre">{children}</pre>
    </div>
  )
}

const AttachmentItemView: React.FC<{
  item: ExtractedAttachment
  artifactId?: string
  onOpenArtifact?: (artifactId: string) => void
  onPreviewImage?: (img: PreviewImagePayload) => void
}> = ({ item, artifactId, onOpenArtifact, onPreviewImage }) => {
  const [pdfExpanded, setPdfExpanded] = useState(false)
  const [busyAction, setBusyAction] = useState<'file' | 'folder' | null>(null)
  const [toast, setToast] = useState<string>('')

  const triggerToast = (msg: string) => {
    setToast(msg)
    window.setTimeout(() => setToast(''), 2200)
  }

  const handleOpenSystemFile = async () => {
    if (!artifactId || busyAction) return
    setBusyAction('file')
    try {
      await openBotArtifactFileApi(artifactId)
      triggerToast('已调用系统应用打开')
    } catch (e) {
      triggerToast(e instanceof Error ? e.message : '系统打开失败')
    } finally {
      setBusyAction(null)
    }
  }

  const handleOpenFolder = async () => {
    if (!artifactId || busyAction) return
    setBusyAction('folder')
    try {
      await openBotArtifactFolderApi(artifactId)
      triggerToast('已打开所在文件夹')
    } catch (e) {
      triggerToast(e instanceof Error ? e.message : '打开文件夹失败')
    } finally {
      setBusyAction(null)
    }
  }

  if (item.kind === 'video') {
    return (
      <div className="bot-gc-attach-media">
        <video className="bot-gc-attach-video" controls preload="metadata" src={item.url} />
        <div className="bot-gc-attach-caption">
          <span className="bp2-art-badge">{item.badge}</span>
          <span className="bot-gc-attach-name" title={item.url}>
            {item.label}
          </span>
          <a
            className="bp2-btn bp2-btn-sm"
            href={item.url}
            download={item.label}
            target="_blank"
            rel="noopener noreferrer"
          >
            <Download size={12} />
            <span>下载</span>
          </a>
        </div>
      </div>
    )
  }

  if (item.kind === 'audio') {
    return (
      <div className="bot-gc-attach-audio">
        <div className="bot-gc-attach-caption">
          <Music size={14} />
          <span className="bp2-art-badge">{item.badge}</span>
          <span className="bot-gc-attach-name" title={item.url}>
            {item.label}
          </span>
        </div>
        <audio className="bot-gc-attach-audio-el" controls src={item.url} />
      </div>
    )
  }

  if (item.kind === 'image') {
    return (
      <div className="bot-gc-attach-image-wrap">
        <button
          type="button"
          className="bot-gc-attach-image-btn"
          onClick={() => onPreviewImage?.({ src: item.url, alt: item.label })}
          title="点击放大预览"
        >
          <img className="bot-gc-attach-image" src={item.url} alt={item.label} loading="lazy" />
          <span className="bot-gc-attach-image-zoom" aria-hidden="true">
            <Maximize2 size={12} />
          </span>
        </button>
      </div>
    )
  }

  if (item.kind === 'pdf') {
    return (
      <div className="bot-gc-attach-pdf">
        <div className="bot-gc-file-card">
          <span className="bot-gc-file-icon">{renderFileIcon(item.ext)}</span>
          <div className="bot-gc-file-info">
            <div className="bot-gc-file-name-row">
              <span className="bp2-art-badge">PDF</span>
              <span className="bot-gc-file-name" title={item.url}>
                {item.label}
              </span>
            </div>
            <div className="bot-gc-file-actions">
              <button
                type="button"
                className="bp2-btn bp2-btn-sm bp2-btn-primary"
                onClick={() => setPdfExpanded((v) => !v)}
              >
                {pdfExpanded ? <ChevronUp size={12} /> : <Eye size={12} />}
                <span>{pdfExpanded ? '收起预览' : '展开内联预览'}</span>
              </button>
              <a
                className="bp2-btn bp2-btn-sm"
                href={item.url}
                target="_blank"
                rel="noopener noreferrer"
              >
                <ExternalLink size={12} />
                <span>打开</span>
              </a>
              <a className="bp2-btn bp2-btn-sm" href={item.url} download={item.label}>
                <Download size={12} />
                <span>下载</span>
              </a>
            </div>
          </div>
        </div>
        {pdfExpanded && (
          <div className="bot-gc-pdf-frame-wrap">
            <iframe className="bot-gc-pdf-iframe" title={item.label} src={item.url} />
          </div>
        )}
      </div>
    )
  }

  // 通用文件卡片（Word / Excel / PPT / CSV / MD / 本地路径）
  const downloadHref = artifactId ? getBotArtifactRawUrl(artifactId) : item.isWebAccessible ? item.url : ''
  return (
    <div className="bot-gc-file-card">
      <span className="bot-gc-file-icon">{renderFileIcon(item.ext)}</span>
      <div className="bot-gc-file-info">
        <div className="bot-gc-file-name-row">
          <span className="bp2-art-badge">{item.badge}</span>
          <span className="bot-gc-file-name" title={item.raw}>
            {item.label}
          </span>
        </div>
        {item.raw !== item.label && (
          <div className="bot-gc-file-path bp2-mono" title={item.raw}>
            {item.raw}
          </div>
        )}
        <div className="bot-gc-file-actions">
          {artifactId && onOpenArtifact && (
            <button
              type="button"
              className="bp2-btn bp2-btn-sm bp2-btn-primary"
              onClick={() => onOpenArtifact(artifactId)}
            >
              <Eye size={12} />
              <span>预览</span>
            </button>
          )}
          {artifactId && (
            <>
              <button
                type="button"
                className="bp2-btn bp2-btn-sm"
                disabled={busyAction !== null}
                onClick={() => void handleOpenSystemFile()}
              >
                <ExternalLink size={12} />
                <span>{busyAction === 'file' ? '打开中…' : '系统应用打开'}</span>
              </button>
              <button
                type="button"
                className="bp2-btn bp2-btn-sm"
                disabled={busyAction !== null}
                onClick={() => void handleOpenFolder()}
              >
                <FolderOpen size={12} />
                <span>{busyAction === 'folder' ? '打开中…' : '打开所在文件夹'}</span>
              </button>
            </>
          )}
          {!artifactId && item.isWebAccessible && (
            <a
              className="bp2-btn bp2-btn-sm"
              href={item.url}
              target="_blank"
              rel="noopener noreferrer"
            >
              <ExternalLink size={12} />
              <span>打开</span>
            </a>
          )}
          {downloadHref && (
            <a className="bp2-btn bp2-btn-sm" href={downloadHref} download={item.label}>
              <Download size={12} />
              <span>下载</span>
            </a>
          )}
        </div>
        {toast && <div className="bot-gc-file-toast">{toast}</div>}
      </div>
    </div>
  )
}

const LinkedArtifactInlinePreview: React.FC<{
  artifactId: string
  onOpenArtifact?: (artifactId: string) => void
}> = ({ artifactId, onOpenArtifact }) => {
  const [artifact, setArtifact] = useState<BotArtifact | null>(() => artifactCache.get(artifactId) || null)
  const [expanded, setExpanded] = useState(false)
  const [busyAction, setBusyAction] = useState<'file' | 'folder' | null>(null)
  const [toast, setToast] = useState('')

  useEffect(() => {
    let active = true
    const cached = artifactCache.get(artifactId)
    if (cached) {
      setArtifact(cached)
      return
    }
    void fetchArtifactCached(artifactId).then((res) => {
      if (active && res) setArtifact(res)
    })
    return () => {
      active = false
    }
  }, [artifactId])

  const resolved = useMemo(() => (artifact ? resolveArtifactMeta(artifact) : null), [artifact])

  if (!artifact || !resolved) return null
  if (
    artifact.type === 'markdown' ||
    resolved.previewKind === 'markdown' ||
    isMarkdownMedia(resolved.ext, resolved.mimeType)
  ) {
    return null
  }

  const autoInlineMedia =
    resolved.previewKind === 'video' ||
    resolved.previewKind === 'audio' ||
    resolved.previewKind === 'image'

  const rawUrl = getBotArtifactRawUrl(artifact.id)
  const displayName = resolved.filename || artifact.title || '交付物'
  const sizeStr = formatFileSize(resolved.sizeBytes)

  const handleOpenFile = async () => {
    if (busyAction) return
    setBusyAction('file')
    try {
      await openBotArtifactFileApi(artifact.id)
      setToast('已调用系统应用打开')
      window.setTimeout(() => setToast(''), 2200)
    } catch (e) {
      setToast(e instanceof Error ? e.message : '系统打开失败')
      window.setTimeout(() => setToast(''), 2200)
    } finally {
      setBusyAction(null)
    }
  }

  const handleOpenFolder = async () => {
    if (busyAction) return
    setBusyAction('folder')
    try {
      await openBotArtifactFolderApi(artifact.id)
      setToast('已打开所在文件夹')
      window.setTimeout(() => setToast(''), 2200)
    } catch (e) {
      setToast(e instanceof Error ? e.message : '打开文件夹失败')
      window.setTimeout(() => setToast(''), 2200)
    } finally {
      setBusyAction(null)
    }
  }

  if (autoInlineMedia || expanded) {
    return (
      <div className="bot-gc-inline-art-wrap">
        {!autoInlineMedia && (
          <div className="bot-gc-inline-art-collapse">
            <button
              type="button"
              className="bp2-btn bp2-btn-sm bp2-btn-ghost"
              onClick={() => setExpanded(false)}
            >
              <ChevronUp size={12} />
              <span>收起交付物内联预览</span>
            </button>
          </div>
        )}
        <InlineArtifactCard artifact={artifact} defaultHeight={280} />
      </div>
    )
  }

  return (
    <div className="bot-gc-file-card is-artifact">
      <span className="bot-gc-file-icon">{renderFileIcon(resolved.ext)}</span>
      <div className="bot-gc-file-info">
        <div className="bot-gc-file-name-row">
          <span className="bp2-art-badge">{resolved.badgeText}</span>
          <span className="bot-gc-file-name" title={displayName}>
            {displayName}
          </span>
          {sizeStr && <span className="bot-gc-file-size bp2-mono">{sizeStr}</span>}
        </div>
        {resolved.filePath && (
          <div className="bot-gc-file-path bp2-mono" title={resolved.filePath}>
            {resolved.filePath}
          </div>
        )}
        <div className="bot-gc-file-actions">
          <button
            type="button"
            className="bp2-btn bp2-btn-sm bp2-btn-primary"
            onClick={() => setExpanded(true)}
          >
            <ChevronDown size={12} />
            <span>展开预览</span>
          </button>
          {onOpenArtifact && (
            <button
              type="button"
              className="bp2-btn bp2-btn-sm"
              onClick={() => onOpenArtifact(artifact.id)}
            >
              <Eye size={12} />
              <span>抽屉打开</span>
            </button>
          )}
          <button
            type="button"
            className="bp2-btn bp2-btn-sm"
            disabled={busyAction !== null}
            onClick={() => void handleOpenFile()}
          >
            <ExternalLink size={12} />
            <span>{busyAction === 'file' ? '打开中…' : '系统应用打开'}</span>
          </button>
          <button
            type="button"
            className="bp2-btn bp2-btn-sm"
            disabled={busyAction !== null}
            onClick={() => void handleOpenFolder()}
          >
            <FolderOpen size={12} />
            <span>{busyAction === 'folder' ? '打开中…' : '打开所在文件夹'}</span>
          </button>
          <a className="bp2-btn bp2-btn-sm" href={rawUrl} download={displayName}>
            <Download size={12} />
            <span>下载</span>
          </a>
        </div>
        {toast && <div className="bot-gc-file-toast">{toast}</div>}
      </div>
    </div>
  )
}

function classifyAttachmentFromMeta(att: GroupMessageAttachment): ExtractedAttachment | null {
  const url = String(att.url || '').trim()
  if (!url) return null
  const ext = extractExtFromUrl(att.filename || url)
  const mime = String(att.mimeType || '').toLowerCase()
  if (isMarkdownMedia(ext, mime)) return null
  let kind: MediaAttachmentKind = 'file'
  if (mime.startsWith('image/') || IMAGE_EXTS.has(ext)) kind = 'image'
  else if (mime.startsWith('video/') || VIDEO_EXTS.has(ext)) kind = 'video'
  else if (mime.startsWith('audio/') || AUDIO_EXTS.has(ext)) kind = 'audio'
  else if (mime === 'application/pdf' || PDF_EXTS.has(ext)) kind = 'pdf'

  const webAccessible = isWebAccessibleUrl(url) || url.startsWith('blob:')
  if (webAccessible && !isSafeUrl(url)) return null
  const effectiveKind: MediaAttachmentKind =
    !webAccessible && (kind === 'video' || kind === 'audio' || kind === 'image' || kind === 'pdf')
      ? 'file'
      : kind

  return {
    raw: url,
    url,
    label: att.filename || extractFilenameFromUrl(url),
    ext,
    badge: (ext || mime.split('/')[1] || 'FILE').toUpperCase().slice(0, 8),
    kind: effectiveKind,
    isWebAccessible: webAccessible,
    sizeBytes: att.sizeBytes,
  }
}

export const BotMessageRichContent: React.FC<BotMessageRichContentProps> = React.memo(
  ({ content, members, artifactId, attachments: metaAttachments, onOpenArtifact, onPreviewImage }) => {
    const { splitRe, tokenSet } = useMemo(() => {
      const tokens = members
        .flatMap((m) => [m.name, m.id])
        .filter((t): t is string => Boolean(t && t.trim()))
        .sort((a, b) => b.length - a.length)
      if (tokens.length === 0) {
        return { splitRe: null as RegExp | null, tokenSet: new Set<string>() }
      }
      const escaped = tokens.map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
      return {
        splitRe: new RegExp(`(@(?:${escaped.join('|')}))`, 'g'),
        tokenSet: new Set(tokens),
      }
    }, [members])

    const { attachments } = useMemo(() => {
      const extracted = extractAttachmentsFromContent(content).attachments
      if (!Array.isArray(metaAttachments) || metaAttachments.length === 0) {
        return { attachments: extracted }
      }
      const seen = new Set(extracted.map((a) => a.url))
      const merged = [...extracted]
      for (const att of metaAttachments) {
        const converted = classifyAttachmentFromMeta(att)
        if (converted && !seen.has(converted.url)) {
          seen.add(converted.url)
          merged.push(converted)
        }
      }
      return { attachments: merged }
    }, [content, metaAttachments])

    const hl = (children: React.ReactNode) =>
      highlightMentionsInChildren(children, splitRe, tokenSet)

    return (
      <div className="bot-gc-rich">
        {content ? (
          <div className="bot-gc-md">
            <ReactMarkdown
              remarkPlugins={[remarkGfm]}
              components={{
                p: ({ children }) => <p>{hl(children)}</p>,
                li: ({ children }) => <li>{hl(children)}</li>,
                blockquote: ({ children }) => <blockquote>{hl(children)}</blockquote>,
                h1: ({ children }) => <h1>{hl(children)}</h1>,
                h2: ({ children }) => <h2>{hl(children)}</h2>,
                h3: ({ children }) => <h3>{hl(children)}</h3>,
                h4: ({ children }) => <h4>{hl(children)}</h4>,
                h5: ({ children }) => <h5>{hl(children)}</h5>,
                h6: ({ children }) => <h6>{hl(children)}</h6>,
                strong: ({ children }) => <strong>{hl(children)}</strong>,
                em: ({ children }) => <em>{hl(children)}</em>,
                del: ({ children }) => <del>{hl(children)}</del>,
                td: ({ children }) => <td>{hl(children)}</td>,
                th: ({ children }) => <th>{hl(children)}</th>,
                table: ({ children }) => (
                  <div className="bot-md-table-wrap">
                    <table>{children}</table>
                  </div>
                ),
                pre: ({ children }) => <MarkdownCodeBlock>{children}</MarkdownCodeBlock>,
                a: ({ href, children, ...props }) => {
                  if (!isSafeUrl(href)) {
                    return <span>{children}</span>
                  }
                  return (
                    <a href={href} target="_blank" rel="noopener noreferrer" {...props}>
                      {children}
                    </a>
                  )
                },
                img: ({ src, alt }) => {
                  if (!isSafeUrl(src)) return null
                  return (
                    <button
                      type="button"
                      className="bot-gc-attach-image-btn is-inline-md"
                      onClick={() => onPreviewImage?.({ src: src!, alt: alt || '图片预览' })}
                      title="点击放大预览"
                    >
                      <img
                        className="bot-gc-attach-image"
                        src={src}
                        alt={alt || '图片预览'}
                        loading="lazy"
                      />
                      <span className="bot-gc-attach-image-zoom" aria-hidden="true">
                        <Maximize2 size={12} />
                      </span>
                    </button>
                  )
                },
              }}
            >
              {content}
            </ReactMarkdown>
          </div>
        ) : null}

        {attachments.length > 0 && (
          <div className="bot-gc-attachments">
            {attachments.map((att) => (
              <AttachmentItemView
                key={att.raw}
                item={att}
                artifactId={artifactId}
                onOpenArtifact={onOpenArtifact}
                onPreviewImage={onPreviewImage}
              />
            ))}
          </div>
        )}

        {artifactId && (
          <LinkedArtifactInlinePreview
            artifactId={artifactId}
            onOpenArtifact={onOpenArtifact}
          />
        )}
      </div>
    )
  },
)

BotMessageRichContent.displayName = 'BotMessageRichContent'
