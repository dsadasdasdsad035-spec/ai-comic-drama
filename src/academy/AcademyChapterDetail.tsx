import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import ReactMarkdown, { type Components } from 'react-markdown'
import remarkBreaks from 'remark-breaks'
import remarkGfm from 'remark-gfm'
import {
  AlertTriangle,
  ArrowUpRight,
  BookOpen,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Clapperboard,
  Copy,
  Edit3,
  Film,
  Image as ImageIcon,
  ImageOff,
  List,
  Music,
  Sparkles,
  Terminal,
  Trash2,
  VideoOff,
  VolumeX,
  X,
  ZoomIn,
} from 'lucide-react'
import type {
  AcademyChapter,
  AcademyEnrollmentStatus,
  AcademyExampleBlock,
  AcademyMediaItem,
  AcademyMediaType,
  AcademyShowcaseCase,
} from './academyTypes'

export interface AcademyChapterDetailProps {
  chapter: AcademyChapter
  chapterIndex: number
  totalChapters: number
  enrollmentStatus: AcademyEnrollmentStatus
  isLoggedIn: boolean
  isAdmin: boolean
  completing: boolean
  /** 触发 400 creation_required 时在头部打卡栏下方平滑展开柔和引导条 */
  creationGateMessage?: string | null
  onDismissCreationGate?: () => void
  onGoCreate?: () => void
  onComplete: (chapter: AcademyChapter) => void
  onPrevChapter?: () => void
  onNextChapter?: () => void
  onEditChapter?: (chapter: AcademyChapter) => void
  onDeleteChapter?: (chapter: AcademyChapter) => void
  onNotify?: (type: 'ok' | 'danger', message: string) => void
}

async function copyTextToClipboard(text: string): Promise<boolean> {
  if (!text) return false
  try {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      await navigator.clipboard.writeText(text)
      return true
    }
  } catch {
    /* 降级到 execCommand */
  }
  try {
    const textarea = document.createElement('textarea')
    textarea.value = text
    textarea.style.position = 'fixed'
    textarea.style.opacity = '0'
    document.body.appendChild(textarea)
    textarea.select()
    const ok = document.execCommand('copy')
    document.body.removeChild(textarea)
    return ok
  } catch {
    return false
  }
}

interface LightboxImage {
  url: string
  title?: string
  caption?: string
}

type MediaItemInput = Omit<AcademyMediaItem, 'type'> & {
  type?: AcademyMediaType | string | null
}

function stripUrlQueryAndHash(url: string): string {
  return url.split('#')[0].split('?')[0].trim().toLowerCase()
}

function inferMediaTypeFromUrl(
  url: string,
  fallback: AcademyMediaType = 'image',
): AcademyMediaType {
  const clean = stripUrlQueryAndHash(url)
  if (/\.(mp4|webm|mov|m4v|ogv)$/.test(clean)) return 'video'
  if (/\.(mp3|wav|ogg|m4a|aac|opus|flac)$/.test(clean)) return 'audio'
  if (/\.(png|jpe?g|webp|gif|avif|bmp|svg)$/.test(clean)) return 'image'
  return fallback
}

function resolveMediaType(
  explicitType: unknown,
  url: string,
  fallback: AcademyMediaType = 'image',
): AcademyMediaType {
  const normalized = typeof explicitType === 'string' ? explicitType.trim().toLowerCase() : ''
  if (normalized === 'image' || normalized === 'img' || normalized === 'photo') return 'image'
  if (normalized === 'audio' || normalized === 'voice' || normalized === 'sound') return 'audio'
  if (normalized === 'video' || normalized === 'clip' || normalized === 'movie') return 'video'
  return inferMediaTypeFromUrl(url, fallback)
}

function formatSectionNo(n: number): string {
  return String(n).padStart(2, '0')
}

interface ChapterSubsection {
  id: string
  index: number
  /** 去除行内 Markdown 标记后的纯文本标题 */
  plainTitle: string
  /** 从二级小节标题提取的编号键（如 "1.1"、"2.3"），用于匹配专属媒体与案例 */
  sectionKey: string | null
  /** 导航胶囊序号（优先提取标题自带编号，如 1.1；否则补两位序号） */
  badge: string
  /** 导航胶囊简洁标签 */
  shortLabel: string
  /** 含 ## 标题行与小节正文的完整 Markdown */
  markdown: string
}

interface ParsedChapterContent {
  leadMarkdown: string
  sections: ChapterSubsection[]
}

const MARKDOWN_REMARK_PLUGINS = [remarkGfm, remarkBreaks]

const MARKDOWN_COMPONENTS: Components = {
  a: ({ href, children, ...props }) => {
    const isExternal = Boolean(href && /^https?:\/\//i.test(href))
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
}

function stripInlineMarkdown(raw: string): string {
  return raw
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/__([^_]+)__/g, '$1')
    .replace(/~~([^~]+)~~/g, '$1')
    .replace(/\*([^*]+)\*/g, '$1')
    .replace(/(^|\s)_([^_]+)_(?=\s|$)/g, '$1$2')
    .replace(/\s+/g, ' ')
    .trim()
}

function extractSubsectionKey(plainTitle: string): string | null {
  const matched = plainTitle.trim().match(/^(\d+(?:\.\d+)+)\b/)
  return matched ? matched[1] : null
}

function splitSubsectionBadge(
  plainTitle: string,
  index: number,
): { badge: string; shortLabel: string } {
  const multiLevel = plainTitle.match(/^(\d+(?:\.\d+)+)(?:[.\s、:：]+)(.+)$/)
  if (multiLevel && multiLevel[2].trim()) {
    return { badge: multiLevel[1], shortLabel: multiLevel[2].trim() }
  }
  const punctuated = plainTitle.match(/^(\d+)[.、:：]\s*(.+)$/)
  if (punctuated && punctuated[2].trim()) {
    return { badge: punctuated[1], shortLabel: punctuated[2].trim() }
  }
  const zeroPadded = plainTitle.match(/^(0\d+)\s+(.+)$/)
  if (zeroPadded && zeroPadded[2].trim()) {
    return { badge: zeroPadded[1], shortLabel: zeroPadded[2].trim() }
  }
  return { badge: formatSectionNo(index + 1), shortLabel: plainTitle }
}

function buildSubsectionId(
  chapterId: string,
  plainTitle: string,
  index: number,
  usedIds: Set<string>,
): string {
  const chapterPrefix =
    chapterId.replace(/[^a-zA-Z0-9_-]+/g, '-').replace(/^-+|-+$/g, '') || 'chapter'
  const titleSlug = plainTitle
    .toLowerCase()
    .replace(/[^a-z0-9\u4e00-\u9fa5]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 28)
  const baseId = titleSlug
    ? `ac-sec-${chapterPrefix}-${index + 1}-${titleSlug}`
    : `ac-sec-${chapterPrefix}-${index + 1}`

  let candidate = baseId
  let suffix = 2
  while (usedIds.has(candidate)) {
    candidate = `${baseId}-${suffix}`
    suffix += 1
  }
  usedIds.add(candidate)
  return candidate
}

/**
 * 解析章节正文中的 `## ` 二级小标题（忽略围栏代码块内的 `##`），
 * 拆分为可选导语 + 有序小节列表，保证导航胶囊与 DOM 锚点严格一一对应。
 */
function parseChapterContent(chapterId: string, contentMd: string): ParsedChapterContent {
  const normalized = contentMd.replace(/\r\n?/g, '\n')
  if (!normalized.trim()) {
    return { leadMarkdown: '', sections: [] }
  }

  const lines = normalized.split('\n')
  const leadLines: string[] = []
  const rawSections: Array<{ rawHeadingLine: string; headingText: string; bodyLines: string[] }> = []

  let fenceChar: '`' | '~' | null = null
  let fenceLen = 0

  for (const line of lines) {
    const fenceMatch = line.match(/^[ \t]{0,3}(`{3,}|~{3,})(.*)$/)
    if (fenceMatch) {
      const marker = fenceMatch[1]
      const rest = fenceMatch[2]
      if (!fenceChar) {
        fenceChar = marker[0] as '`' | '~'
        fenceLen = marker.length
      } else if (marker[0] === fenceChar && marker.length >= fenceLen && rest.trim() === '') {
        fenceChar = null
        fenceLen = 0
      }
    }

    const h2Match = !fenceChar ? line.match(/^[ \t]{0,3}##[ \t]+(.+?)(?:[ \t]+#+[ \t]*)?$/) : null
    if (h2Match) {
      rawSections.push({
        rawHeadingLine: line,
        headingText: h2Match[1].trim(),
        bodyLines: [],
      })
      continue
    }

    if (rawSections.length === 0) {
      leadLines.push(line)
    } else {
      rawSections[rawSections.length - 1].bodyLines.push(line)
    }
  }

  const usedIds = new Set<string>()
  const sections: ChapterSubsection[] = rawSections.map((sec, idx) => {
    const plainTitle = stripInlineMarkdown(sec.headingText) || `小节 ${idx + 1}`
    const sectionKey = extractSubsectionKey(plainTitle)
    const { badge, shortLabel } = splitSubsectionBadge(plainTitle, idx)
    const id = buildSubsectionId(chapterId, plainTitle, idx, usedIds)
    const bodyText = sec.bodyLines.join('\n').trim()
    const markdown = bodyText ? `${sec.rawHeadingLine}\n\n${bodyText}` : sec.rawHeadingLine
    return {
      id,
      index: idx,
      plainTitle,
      sectionKey,
      badge,
      shortLabel,
      markdown,
    }
  })

  return {
    leadMarkdown: leadLines.join('\n').trim(),
    sections,
  }
}

interface CopyButtonProps {
  text: string
  label?: string
  onCopied?: () => void
}

const CopyButton: React.FC<CopyButtonProps> = ({ text, label = '一键复制', onCopied }) => {
  const [copied, setCopied] = useState(false)
  const timerRef = useRef<number | null>(null)

  useEffect(() => {
    return () => {
      if (timerRef.current) window.clearTimeout(timerRef.current)
    }
  }, [])

  const handleCopy = useCallback(async () => {
    const ok = await copyTextToClipboard(text)
    if (ok) {
      setCopied(true)
      onCopied?.()
      if (timerRef.current) window.clearTimeout(timerRef.current)
      timerRef.current = window.setTimeout(() => setCopied(false), 1500)
    }
  }, [text, onCopied])

  return (
    <button
      type="button"
      className={`ac-copy-btn ${copied ? 'is-copied' : ''}`}
      onClick={() => void handleCopy()}
      disabled={!text.trim()}
    >
      {copied ? <Check size={12} aria-hidden /> : <Copy size={12} aria-hidden />}
      <span>{copied ? '已复制' : label}</span>
    </button>
  )
}

interface MediaErrorFallbackProps {
  kind: AcademyMediaType
  url: string
  compact?: boolean
}

const MEDIA_ERROR_LABELS: Record<AcademyMediaType, string> = {
  image: '图片加载失败',
  video: '视频加载失败',
  audio: '音频加载失败',
}

const MediaErrorFallback: React.FC<MediaErrorFallbackProps> = ({ kind, url, compact = false }) => {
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

interface MediaItemViewProps {
  item: MediaItemInput
  fallbackType?: AcademyMediaType
  variant?: 'card' | 'frame'
  onZoomImage: (img: LightboxImage) => void
}

const MediaItemView: React.FC<MediaItemViewProps> = ({
  item,
  fallbackType = 'image',
  variant = 'card',
  onZoomImage,
}) => {
  const resolvedType = resolveMediaType(item.type, item.url, fallbackType)
  const [loadFailed, setLoadFailed] = useState(false)

  useEffect(() => {
    setLoadFailed(false)
  }, [item.url, resolvedType])

  const altText = item.title || item.caption || '成品展示图'

  const mediaBody = loadFailed ? (
    <MediaErrorFallback kind={resolvedType} url={item.url} compact={resolvedType === 'audio'} />
  ) : resolvedType === 'image' ? (
    <button
      type="button"
      className="ac-media-preview-btn"
      onClick={() =>
        onZoomImage({
          url: item.url,
          title: item.title,
          caption: item.caption,
        })
      }
      aria-label={`点击放大查看：${altText}`}
      title="点击放大查看原图"
    >
      <img
        src={item.url}
        alt={altText}
        loading="lazy"
        onError={() => setLoadFailed(true)}
      />
      <span className="ac-media-zoom-overlay" aria-hidden="true">
        <span className="ac-media-zoom-hint">
          <ZoomIn size={13} aria-hidden />
          <span>点击放大</span>
        </span>
      </span>
    </button>
  ) : resolvedType === 'video' ? (
    <video
      className="ac-media-video"
      src={item.url}
      poster={item.poster}
      controls
      playsInline
      preload="metadata"
      onError={() => setLoadFailed(true)}
    />
  ) : (
    <div className="ac-media-audio-wrap">
      <div className="ac-media-audio-head">
        <Music size={13} aria-hidden className="ac-icon-accent" />
        <span>音频试听</span>
      </div>
      <audio
        src={item.url}
        controls
        preload="metadata"
        onError={() => setLoadFailed(true)}
      />
    </div>
  )

  if (variant === 'frame') {
    return <div className="ac-case-media-frame">{mediaBody}</div>
  }

  return (
    <div className="ac-media-card">
      {mediaBody}
      {(item.title || item.caption) && (
        <div className="ac-media-caption">
          {item.title && <div className="ac-media-caption-title">{item.title}</div>}
          {item.caption && <div className="ac-media-caption-desc">{item.caption}</div>}
        </div>
      )}
    </div>
  )
}

interface CaseRefImageThumbProps {
  url: string
  title: string
  index: number
  onZoomImage: (img: LightboxImage) => void
}

const CaseRefImageThumb: React.FC<CaseRefImageThumbProps> = ({
  url,
  title,
  index,
  onZoomImage,
}) => {
  const [loadFailed, setLoadFailed] = useState(false)

  useEffect(() => {
    setLoadFailed(false)
  }, [url])

  const label = `${title} · 参考图 ${index + 1}`

  if (loadFailed) {
    return (
      <div
        className="ac-ref-thumb is-error"
        role="status"
        title={`参考图加载失败：${url}`}
        aria-label={`参考图加载失败：${url}`}
      >
        <ImageOff size={15} aria-hidden className="ac-icon-warn" />
        <span>加载失败</span>
      </div>
    )
  }

  return (
    <button
      type="button"
      className="ac-ref-thumb"
      onClick={() => onZoomImage({ url, title: label })}
      title="点击放大查看参考图"
      aria-label={`点击放大查看：${label}`}
    >
      <img
        src={url}
        alt={label}
        loading="lazy"
        onError={() => setLoadFailed(true)}
      />
      <span className="ac-ref-thumb-zoom" aria-hidden="true">
        <ZoomIn size={13} aria-hidden />
      </span>
    </button>
  )
}

interface CaseAudioBoxProps {
  url: string
}

const CaseAudioBox: React.FC<CaseAudioBoxProps> = ({ url }) => {
  const [loadFailed, setLoadFailed] = useState(false)

  useEffect(() => {
    setLoadFailed(false)
  }, [url])

  if (loadFailed) {
    return <MediaErrorFallback kind="audio" url={url} compact />
  }

  return (
    <div className="ac-case-audio-box">
      <audio
        src={url}
        controls
        preload="metadata"
        onError={() => setLoadFailed(true)}
      />
    </div>
  )
}

interface AcademyLightboxProps {
  image: LightboxImage
  onClose: () => void
}

const AcademyLightbox: React.FC<AcademyLightboxProps> = ({ image, onClose }) => {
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

  return (
    <div
      className="ac-lightbox-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label={image.title ? `图片放大预览：${image.title}` : '图片放大预览'}
      onClick={onClose}
    >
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

interface ExampleCardProps {
  kind: 'good' | 'bad'
  block: AcademyExampleBlock | null
  onZoomImage: (img: LightboxImage) => void
  onCopied: () => void
}

const ExampleCard: React.FC<ExampleCardProps> = ({ kind, block, onZoomImage, onCopied }) => {
  const isGood = kind === 'good'
  const mediaList: MediaItemInput[] = block?.media?.length
    ? block.media.filter((m) => Boolean(m?.url?.trim()))
    : block?.mediaUrl?.trim()
      ? [
          {
            type: resolveMediaType(block.mediaType, block.mediaUrl, 'image'),
            url: block.mediaUrl.trim(),
            title: block.title,
          },
        ]
      : []

  return (
    <div className={`ac-example-card ${isGood ? 'is-good' : 'is-bad'}`}>
      <div className="ac-example-head">
        <span className="ac-example-badge">
          {isGood ? <Check size={12} aria-hidden /> : <X size={12} aria-hidden />}
          <span>{isGood ? '正例示范' : '反例避坑'}</span>
        </span>
        {block?.title && <span className="ac-example-title">{block.title}</span>}
      </div>

      {!block ? (
        <div className="ac-empty-box" style={{ padding: '18px 12px' }}>
          <span>{isGood ? '暂未配置正例对比内容' : '暂未配置反例对比内容'}</span>
        </div>
      ) : (
        <>
          {mediaList.length > 0 && (
            <div className="ac-example-media">
              {mediaList.map((m, idx) => (
                <MediaItemView key={`${m.url}-${idx}`} item={m} onZoomImage={onZoomImage} />
              ))}
            </div>
          )}

          {block.description && <p className="ac-example-desc">{block.description}</p>}

          {block.points && block.points.length > 0 && (
            <ul className="ac-example-points">
              {block.points.map((pt, idx) => (
                <li key={idx}>{pt}</li>
              ))}
            </ul>
          )}

          {block.prompt && (
            <div className="ac-prompt-box">
              <div className="ac-prompt-bar">
                <span className="ac-prompt-lang">PROMPT</span>
                <CopyButton text={block.prompt} label="一键复制" onCopied={onCopied} />
              </div>
              <pre className="ac-prompt-code">{block.prompt}</pre>
            </div>
          )}
        </>
      )}
    </div>
  )
}

interface CaseCardProps {
  item: AcademyShowcaseCase
  index: number
  embedded?: boolean
  onZoomImage: (img: LightboxImage) => void
  onCopied: () => void
}

const CaseCard: React.FC<CaseCardProps> = ({
  item,
  index,
  embedded = false,
  onZoomImage,
  onCopied,
}) => {
  const [promptExpanded, setPromptExpanded] = useState(false)
  const promptTooLong = (item.prompt?.length ?? 0) > 220
  const primaryMediaUrl = item.videoUrl?.trim() || ''
  const primaryMediaType: AcademyMediaType | null = primaryMediaUrl
    ? resolveMediaType(undefined, primaryMediaUrl, 'video')
    : null
  const primaryLabel =
    primaryMediaType === 'image'
      ? '成品展示图'
      : primaryMediaType === 'audio'
        ? '成品音频'
        : '成品视频'
  const PrimaryIcon =
    primaryMediaType === 'image'
      ? ImageIcon
      : primaryMediaType === 'audio'
        ? Music
        : Film
  const validRefImages = item.refImages.map((u) => u.trim()).filter(Boolean)

  return (
    <article className={`ac-case-card ${embedded ? 'is-embedded' : ''}`}>
      <div className="ac-case-head">
        <h4 className="ac-case-title">
          <span className="ac-section-index">{formatSectionNo(index + 1)}</span>
          <span>{item.title}</span>
        </h4>
      </div>

      {item.description && <p className="ac-example-desc">{item.description}</p>}

      <div className="ac-case-grid">
        <div>
          <div className="ac-case-sublabel">
            <span className="ac-case-sublabel-inline">
              <PrimaryIcon size={13} aria-hidden />
              {primaryLabel}
            </span>
          </div>
          {primaryMediaUrl && primaryMediaType ? (
            <MediaItemView
              item={{
                type: primaryMediaType,
                url: primaryMediaUrl,
                title: item.title,
                caption: item.description,
              }}
              fallbackType="video"
              variant="frame"
              onZoomImage={onZoomImage}
            />
          ) : (
            <div className="ac-empty-box" style={{ padding: '24px 12px' }}>
              <Clapperboard size={18} aria-hidden />
              <span>该案例暂未上传成品视频、图片或音频</span>
            </div>
          )}
        </div>

        <div className="ac-case-assets">
          {validRefImages.length > 0 && (
            <div>
              <div className="ac-case-sublabel">
                <span className="ac-case-sublabel-inline">
                  <ImageIcon size={13} aria-hidden />
                  参考图（<span className="ac-mono">{validRefImages.length}</span> 张，点击放大）
                </span>
              </div>
              <div className="ac-ref-strip">
                {validRefImages.map((imgUrl, idx) => (
                  <CaseRefImageThumb
                    key={`${imgUrl}-${idx}`}
                    url={imgUrl}
                    title={item.title}
                    index={idx}
                    onZoomImage={onZoomImage}
                  />
                ))}
              </div>
            </div>
          )}

          {item.refAudioUrl?.trim() && (
            <div>
              <div className="ac-case-sublabel">
                <span className="ac-case-sublabel-inline">
                  <Music size={13} aria-hidden />
                  参考音频
                </span>
              </div>
              <CaseAudioBox url={item.refAudioUrl.trim()} />
            </div>
          )}

          {item.prompt && (
            <div className="ac-prompt-box">
              <div className="ac-prompt-bar">
                <span className="ac-prompt-lang">
                  <Terminal size={12} aria-hidden />
                  <span>CASE PROMPT</span>
                </span>
                <div className="ac-prompt-bar-actions">
                  {promptTooLong && (
                    <button
                      type="button"
                      className="ac-copy-btn"
                      onClick={() => setPromptExpanded((v) => !v)}
                    >
                      {promptExpanded ? <ChevronUp size={12} aria-hidden /> : <ChevronDown size={12} aria-hidden />}
                      <span>{promptExpanded ? '收起' : '展开'}</span>
                    </button>
                  )}
                  <CopyButton text={item.prompt} label="一键复制" onCopied={onCopied} />
                </div>
              </div>
              <pre className="ac-prompt-code">
                {promptExpanded || !promptTooLong
                  ? item.prompt
                  : `${item.prompt.slice(0, 200)}…`}
              </pre>
            </div>
          )}
        </div>
      </div>
    </article>
  )
}

export const AcademyChapterDetail: React.FC<AcademyChapterDetailProps> = ({
  chapter,
  chapterIndex,
  totalChapters,
  enrollmentStatus,
  isLoggedIn,
  isAdmin,
  completing,
  creationGateMessage,
  onDismissCreationGate,
  onGoCreate,
  onComplete,
  onPrevChapter,
  onNextChapter,
  onEditChapter,
  onDeleteChapter,
  onNotify,
}) => {
  const [lightbox, setLightbox] = useState<LightboxImage | null>(null)
  const [activeSectionId, setActiveSectionId] = useState<string | null>(null)
  const [highlightedSectionId, setHighlightedSectionId] = useState<string | null>(null)
  const highlightTimerRef = useRef<number | null>(null)
  const highlightFrameRef = useRef<number | null>(null)

  const parsedContent = useMemo(
    () => parseChapterContent(chapter.id, chapter.contentMd),
    [chapter.id, chapter.contentMd],
  )
  const hasSectionToc = parsedContent.sections.length >= 2
  const validMedia = useMemo(
    () => chapter.media.filter((item) => Boolean(item?.url?.trim())),
    [chapter.media],
  )

  /**
   * 按二级小节 sectionKey 分组本章专属媒体与实战案例：
   * - 命中某小节的条目内嵌到对应 `.ac-md-section` 下方；
   * - 未绑定 sectionKey 或未命中本章任何小节的条目，归入底部展示，保证向后兼容且零重复。
   */
  const { mediaBySectionId, unmatchedMedia, casesBySectionId, unmatchedCases } = useMemo(() => {
    const keyToSectionId = new Map<string, string>()
    for (const sec of parsedContent.sections) {
      if (sec.sectionKey && !keyToSectionId.has(sec.sectionKey)) {
        keyToSectionId.set(sec.sectionKey, sec.id)
      }
    }

    const mediaMap = new Map<string, AcademyMediaItem[]>()
    const restMedia: AcademyMediaItem[] = []
    for (const item of validMedia) {
      const key = item.sectionKey?.trim()
      const targetId = key ? keyToSectionId.get(key) : undefined
      if (targetId) {
        const list = mediaMap.get(targetId)
        if (list) list.push(item)
        else mediaMap.set(targetId, [item])
      } else {
        restMedia.push(item)
      }
    }

    const casesMap = new Map<string, AcademyShowcaseCase[]>()
    const restCases: AcademyShowcaseCase[] = []
    for (const item of chapter.cases) {
      const key = item.sectionKey?.trim()
      const targetId = key ? keyToSectionId.get(key) : undefined
      if (targetId) {
        const list = casesMap.get(targetId)
        if (list) list.push(item)
        else casesMap.set(targetId, [item])
      } else {
        restCases.push(item)
      }
    }

    return {
      mediaBySectionId: mediaMap,
      unmatchedMedia: restMedia,
      casesBySectionId: casesMap,
      unmatchedCases: restCases,
    }
  }, [parsedContent.sections, validMedia, chapter.cases])

  const clearHighlightTimers = useCallback(() => {
    if (highlightTimerRef.current !== null) {
      window.clearTimeout(highlightTimerRef.current)
      highlightTimerRef.current = null
    }
    if (highlightFrameRef.current !== null) {
      window.cancelAnimationFrame(highlightFrameRef.current)
      highlightFrameRef.current = null
    }
  }, [])

  // 切换章节时自动重置导航激活态、目标小节高亮与灯箱状态
  useEffect(() => {
    clearHighlightTimers()
    setActiveSectionId(null)
    setHighlightedSectionId(null)
    setLightbox(null)
  }, [chapter.id, clearHighlightTimers])

  useEffect(() => {
    return () => clearHighlightTimers()
  }, [clearHighlightTimers])

  const handleJumpToSection = useCallback(
    (sectionId: string) => {
      const targetEl = document.getElementById(sectionId)
      if (targetEl) {
        targetEl.scrollIntoView({ behavior: 'smooth', block: 'start' })
      }
      setActiveSectionId(sectionId)
      clearHighlightTimers()
      setHighlightedSectionId((prev) => {
        if (prev === sectionId) {
          highlightFrameRef.current = window.requestAnimationFrame(() => {
            highlightFrameRef.current = null
            setHighlightedSectionId(sectionId)
          })
          return null
        }
        return sectionId
      })
      highlightTimerRef.current = window.setTimeout(() => {
        setHighlightedSectionId(null)
        highlightTimerRef.current = null
      }, 1800)
    },
    [clearHighlightTimers],
  )

  const handleCopied = useCallback(() => {
    onNotify?.('ok', '提示词已复制到剪贴板')
  }, [onNotify])

  const handleOpenLightbox = useCallback((img: LightboxImage) => {
    setLightbox(img)
  }, [])

  const handleCloseLightbox = useCallback(() => {
    setLightbox(null)
  }, [])

  const canCheckIn = isLoggedIn && (enrollmentStatus === 'active' || enrollmentStatus === 'completed')

  const checkInDisabledReason = !isLoggedIn
    ? '请先登录账号后再报名打卡'
    : enrollmentStatus === 'not_enrolled'
      ? '请先点击上方「免费报名开始学习」后再打卡'
      : enrollmentStatus === 'expired'
        ? '上次学习期已结束，请先重新免费报名'
        : undefined

  // 动态连续递增区块编号：当整章底部成品区 / 正反例 / 实战案例区被隐藏（含全部条目已内嵌至小节）时，可见区块编号严格连续（01 / 02 / 03 ...）
  const allMediaEmbedded = validMedia.length > 0 && unmatchedMedia.length === 0
  const allCasesEmbedded = chapter.cases.length > 0 && unmatchedCases.length === 0
  const showMediaSection = unmatchedMedia.length > 0 || (validMedia.length === 0 && isAdmin)
  const showCompareSection = Boolean(chapter.goodExample || chapter.badExample || isAdmin)
  const showCasesSection = !allCasesEmbedded

  let sectionSeq = 0
  const introNo = formatSectionNo(++sectionSeq)
  const promptNo = formatSectionNo(++sectionSeq)
  const mediaNo = showMediaSection ? formatSectionNo(++sectionSeq) : ''
  const compareNo = showCompareSection ? formatSectionNo(++sectionSeq) : ''
  const casesNo = showCasesSection ? formatSectionNo(++sectionSeq) : ''

  return (
    <div className="ac-detail" data-academy-chapter-detail={chapter.id}>
      {/* 区块 1：头部打卡栏 */}
      <header className="ac-chapter-top" aria-label="章节头部与打卡">
        <div className="ac-chapter-header">
          <div className="ac-chapter-header-left">
            <div className="ac-chapter-kicker-row">
              <span className="ac-chapter-kicker">
                第 {chapterIndex + 1} 章
              </span>
              {chapter.isFree && <span className="ac-free-badge">免费开放</span>}
            </div>
            <h2 className="ac-chapter-title">{chapter.title}</h2>
            {chapter.summary && <p className="ac-chapter-summary">{chapter.summary}</p>}
          </div>

          <div className="ac-chapter-header-actions">
            {chapter.completed ? (
              <span className="ac-completed-badge" role="status" aria-label="本节已完成">
                <Check size={14} aria-hidden />
                <span>本节已完成</span>
              </span>
            ) : (
              <button
                type="button"
                className="ac-btn ac-btn-accent"
                data-academy-complete-btn
                disabled={!canCheckIn || completing}
                title={checkInDisabledReason || '标记本节完成（将自动校验平台真实创作账单）'}
                onClick={() => onComplete(chapter)}
              >
                <CheckCircle2 size={15} aria-hidden />
                <span>{completing ? '校验并打卡中…' : '标记本节完成'}</span>
              </button>
            )}

            {isAdmin && onEditChapter && (
              <button
                type="button"
                className="ac-btn ac-btn-sm"
                data-academy-admin-edit-chapter
                onClick={() => onEditChapter(chapter)}
              >
                <Edit3 size={13} aria-hidden />
                <span>编辑本节</span>
              </button>
            )}
            {isAdmin && onDeleteChapter && (
              <button
                type="button"
                className="ac-btn ac-btn-danger ac-btn-sm"
                data-academy-admin-delete-chapter
                onClick={() => onDeleteChapter(chapter)}
                aria-label="删除章节"
              >
                <Trash2 size={13} aria-hidden />
                <span>删除</span>
              </button>
            )}
          </div>
        </div>

        {!chapter.completed && checkInDisabledReason && (
          <p className="ac-checkin-hint">提示：{checkInDisabledReason}</p>
        )}

        {/* 防刷校验引导条（触发 400 creation_required 时在头部下方平滑展开） */}
        {creationGateMessage && (
          <div className="ac-creation-guide" role="alert" data-academy-creation-guide>
            <div className="ac-creation-guide-main">
              <AlertTriangle size={16} aria-hidden className="ac-creation-guide-icon" />
              <span>{creationGateMessage}</span>
            </div>
            <div className="ac-creation-guide-actions">
              {onGoCreate && (
                <button
                  type="button"
                  className="ac-btn ac-btn-primary ac-btn-sm"
                  data-academy-go-create-btn
                  onClick={onGoCreate}
                >
                  <span>前往创作</span>
                  <ArrowUpRight size={13} aria-hidden />
                </button>
              )}
              {onDismissCreationGate && (
                <button
                  type="button"
                  className="ac-btn ac-btn-ghost ac-btn-xs"
                  onClick={onDismissCreationGate}
                  aria-label="收起提示"
                >
                  <X size={13} aria-hidden />
                </button>
              )}
            </div>
          </div>
        )}
      </header>

      {/* 区块 2：课程正文介绍 */}
      <section className="ac-block" aria-label="课程正文介绍">
        <div className="ac-block-head">
          <h3 className="ac-block-title">
            <span className="ac-section-index">{introNo}</span>
            <BookOpen size={15} aria-hidden className="ac-icon-muted" />
            <span>课程正文介绍</span>
          </h3>
          {hasSectionToc && (
            <span className="ac-pill ac-mono">{parsedContent.sections.length} 个小节</span>
          )}
        </div>
        {chapter.contentMd.trim() ? (
          <>
            {hasSectionToc && (
              <nav className="ac-toc" aria-label="本章小节导航" data-academy-section-toc>
                <div className="ac-toc-head">
                  <List size={13} aria-hidden className="ac-icon-accent" />
                  <span>本章小节</span>
                </div>
                <div className="ac-toc-list">
                  {parsedContent.sections.map((sec) => {
                    const isActive = activeSectionId === sec.id
                    return (
                      <button
                        key={sec.id}
                        type="button"
                        className={`ac-toc-pill ${isActive ? 'is-active' : ''}`}
                        title={sec.plainTitle}
                        aria-current={isActive ? 'location' : undefined}
                        data-academy-toc-target={sec.id}
                        onClick={() => handleJumpToSection(sec.id)}
                      >
                        <span className="ac-toc-num ac-mono">{sec.badge}</span>
                        <span className="ac-toc-label">{sec.shortLabel}</span>
                      </button>
                    )
                  })}
                </div>
              </nav>
            )}

            {parsedContent.sections.length > 0 ? (
              <div className="ac-md-flow">
                {parsedContent.leadMarkdown && (
                  <div className="ac-md-lead ac-markdown">
                    <ReactMarkdown
                      remarkPlugins={MARKDOWN_REMARK_PLUGINS}
                      components={MARKDOWN_COMPONENTS}
                    >
                      {parsedContent.leadMarkdown}
                    </ReactMarkdown>
                  </div>
                )}
                <div className="ac-md-sections">
                  {parsedContent.sections.map((sec) => {
                    const secMedia = mediaBySectionId.get(sec.id) ?? []
                    const secCases = casesBySectionId.get(sec.id) ?? []
                    const hasEmbeds = secMedia.length > 0 || secCases.length > 0

                    return (
                      <div
                        key={sec.id}
                        id={sec.id}
                        data-academy-subsection={sec.id}
                        data-academy-section-key={sec.sectionKey ?? undefined}
                        className={`ac-md-section ${
                          highlightedSectionId === sec.id ? 'is-highlighted' : ''
                        }`}
                      >
                        <div className="ac-md-body ac-markdown">
                          <ReactMarkdown
                            remarkPlugins={MARKDOWN_REMARK_PLUGINS}
                            components={MARKDOWN_COMPONENTS}
                          >
                            {sec.markdown}
                          </ReactMarkdown>
                        </div>

                        {hasEmbeds && (
                          <div
                            className="ac-sub-embeds"
                            data-academy-subsection-embeds={sec.sectionKey ?? sec.id}
                          >
                            {secMedia.length > 0 && (
                              <div className="ac-sub-embed-group" data-academy-subsection-media>
                                <div className="ac-sub-embed-head">
                                  <span className="ac-sub-embed-title">
                                    <Sparkles size={13} aria-hidden className="ac-icon-accent" />
                                    <span>本节素材演示</span>
                                  </span>
                                  <span className="ac-pill ac-mono">{secMedia.length} 项</span>
                                </div>
                                <div
                                  className={`ac-media-grid ac-sub-media-grid ${
                                    secMedia.length === 1 ? 'is-single' : ''
                                  }`}
                                >
                                  {secMedia.map((item, idx) => (
                                    <MediaItemView
                                      key={item.id || `${item.url}-${idx}`}
                                      item={item}
                                      onZoomImage={handleOpenLightbox}
                                    />
                                  ))}
                                </div>
                              </div>
                            )}

                            {secCases.length > 0 && (
                              <div className="ac-sub-embed-group" data-academy-subsection-cases>
                                <div className="ac-sub-embed-head">
                                  <span className="ac-sub-embed-title">
                                    <Clapperboard size={13} aria-hidden className="ac-icon-accent" />
                                    <span>本节实战案例</span>
                                  </span>
                                  <span className="ac-pill ac-mono">{secCases.length} 个案例</span>
                                </div>
                                <div className="ac-sub-cases-list">
                                  {secCases.map((item, idx) => (
                                    <CaseCard
                                      key={item.id || `${sec.id}-case-${idx}`}
                                      item={item}
                                      index={idx}
                                      embedded
                                      onZoomImage={handleOpenLightbox}
                                      onCopied={handleCopied}
                                    />
                                  ))}
                                </div>
                              </div>
                            )}
                          </div>
                        )}
                      </div>
                    )
                  })}
                </div>
              </div>
            ) : (
              <div className="ac-markdown">
                <ReactMarkdown
                  remarkPlugins={MARKDOWN_REMARK_PLUGINS}
                  components={MARKDOWN_COMPONENTS}
                >
                  {chapter.contentMd}
                </ReactMarkdown>
              </div>
            )}
          </>
        ) : (
          <div className="ac-empty-box">
            <span>本章节暂未编写详细介绍正文。</span>
          </div>
        )}
      </section>

      {/* 区块 3：IDE 级可复制 Prompt 代码块 */}
      <section className="ac-block" aria-label="标准提示词示范">
        <div className="ac-block-head">
          <h3 className="ac-block-title">
            <span className="ac-section-index">{promptNo}</span>
            <Terminal size={15} aria-hidden className="ac-icon-muted" />
            <span>标准提示词示范</span>
          </h3>
        </div>
        {chapter.promptText.trim() ? (
          <div className="ac-prompt-box">
            <div className="ac-prompt-bar">
              <span className="ac-prompt-lang">PROMPT</span>
              <CopyButton text={chapter.promptText} label="一键复制" onCopied={handleCopied} />
            </div>
            <pre className="ac-prompt-code">{chapter.promptText}</pre>
          </div>
        ) : (
          <div className="ac-empty-box">
            <span>本章节暂未配置标准提示词模板。</span>
          </div>
        )}
      </section>

      {/* 区块 4：成品展示区（图 / 音 / 视频，仅展示未内嵌至具体小节的条目） */}
      {showMediaSection && (
        <section className="ac-block" aria-label="生成成品展示区">
          <div className="ac-block-head">
            <h3 className="ac-block-title">
              <span className="ac-section-index">{mediaNo}</span>
              <Sparkles size={15} aria-hidden className="ac-icon-muted" />
              <span>成品展示</span>
            </h3>
            {unmatchedMedia.length > 0 && (
              <span className="ac-pill ac-mono">{unmatchedMedia.length} 项</span>
            )}
          </div>
          {unmatchedMedia.length > 0 ? (
            <div className={`ac-media-grid ${unmatchedMedia.length === 1 ? 'is-single' : ''}`}>
              {unmatchedMedia.map((item, idx) => (
                <MediaItemView
                  key={item.id || `${item.url}-${idx}`}
                  item={item}
                  onZoomImage={handleOpenLightbox}
                />
              ))}
            </div>
          ) : (
            <div className="ac-empty-box">
              <span>暂未挂载成品图片、音频或视频，管理员可点击「编辑本节」添加展示素材。</span>
            </div>
          )}
        </section>
      )}

      {/* 区块 5：正例 vs 反例双栏对比卡片 */}
      {showCompareSection && (
        <section className="ac-block" aria-label="正例与反例对比">
          <div className="ac-block-head">
            <h3 className="ac-block-title">
              <span className="ac-section-index">{compareNo}</span>
              <span>正例 vs 反例对比</span>
            </h3>
          </div>
          <div className="ac-compare-grid">
            <ExampleCard
              kind="good"
              block={chapter.goodExample}
              onZoomImage={handleOpenLightbox}
              onCopied={handleCopied}
            />
            <ExampleCard
              kind="bad"
              block={chapter.badExample}
              onZoomImage={handleOpenLightbox}
              onCopied={handleCopied}
            />
          </div>
        </section>
      )}

      {/* 区块 6：底部实战案例画廊（仅展示未内嵌至具体小节的案例；全部已内嵌时自动隐藏） */}
      {showCasesSection && (
        <section className="ac-block" aria-label="实战案例参考">
          <div className="ac-block-head">
            <h3 className="ac-block-title">
              <span className="ac-section-index">{casesNo}</span>
              <Clapperboard size={15} aria-hidden className="ac-icon-muted" />
              <span>实战案例参考</span>
            </h3>
            {unmatchedCases.length > 0 && (
              <span className="ac-pill ac-mono">{unmatchedCases.length} 个案例</span>
            )}
          </div>
          {unmatchedCases.length > 0 ? (
            <div className="ac-cases-list">
              {unmatchedCases.map((item, idx) => (
                <CaseCard
                  key={item.id || `case-${idx}`}
                  item={item}
                  index={idx}
                  onZoomImage={handleOpenLightbox}
                  onCopied={handleCopied}
                />
              ))}
            </div>
          ) : (
            <div className="ac-empty-box">
              <Clapperboard size={18} aria-hidden />
              <span>
                {isAdmin
                  ? '暂未配置实战案例，管理员可点击「编辑本节」添加视频、提示词、参考图与音频案例。'
                  : '本章节实战案例持续补充中，欢迎先结合上方提示词前往画布动手创作。'}
              </span>
            </div>
          )}
        </section>
      )}

      {/* 上下章翻页栏 */}
      <nav className="ac-pager" aria-label="章节翻页">
        <button
          type="button"
          className="ac-btn"
          disabled={!onPrevChapter}
          onClick={onPrevChapter}
        >
          <ChevronLeft size={15} aria-hidden />
          <span>上一章</span>
        </button>
        <span className="ac-pill ac-mono">
          {formatSectionNo(chapterIndex + 1)} / {formatSectionNo(totalChapters)}
        </span>
        <button
          type="button"
          className="ac-btn"
          disabled={!onNextChapter}
          onClick={onNextChapter}
        >
          <span>下一章</span>
          <ChevronRight size={15} aria-hidden />
        </button>
      </nav>

      {/* 图片放大灯箱 */}
      {lightbox && <AcademyLightbox image={lightbox} onClose={handleCloseLightbox} />}
    </div>
  )
}
