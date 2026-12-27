import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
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
  Download,
  Edit3,
  Film,
  Image as ImageIcon,
  ImageOff,
  Link2,
  Loader2,
  Music,
  Share2,
  Sparkles,
  Terminal,
  Trash2,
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
import {
  formatSectionNo,
  hasMarkdownImage,
  parseChapterContent,
  resolveMediaType,
  type ChapterSubsection,
} from './academyMarkdown'
import {
  AcademyLightbox,
  AcademyMarkdown,
  MediaErrorFallback,
  copyTextToClipboard,
  type LightboxImage,
} from './AcademyRichMarkdown'
import { copyAcademyShareUrl, getSubsectionShareKey } from './academyShareLink'
import { AcademyApiError, exportAcademyChapterZip } from './academyApi'

export interface SectionJumpRequest {
  chapterId: string
  sectionId: string
  nonce: number
}

export interface AcademyChapterDetailProps {
  courseId: string
  chapter: AcademyChapter
  chapterIndex: number
  totalChapters: number
  enrollmentStatus: AcademyEnrollmentStatus
  isLoggedIn: boolean
  isAdmin: boolean
  completing: boolean
  /** 当前左侧目录或地址栏定位的小节 DOM id，用于章节顶部「分享链接」携带 section 参数 */
  activeSectionId?: string | null
  /** 左侧目录点击小节或直达链接触发的定位与高亮请求 */
  sectionJumpRequest?: SectionJumpRequest | null
  /** 触发 400 creation_required 时在头部打卡栏下方平滑展开柔和引导条 */
  creationGateMessage?: string | null
  onDismissCreationGate?: () => void
  onGoCreate?: () => void
  onComplete: (chapter: AcademyChapter) => void
  onPrevChapter?: () => void
  onNextChapter?: () => void
  onEditChapter?: (chapter: AcademyChapter) => void
  onDeleteChapter?: (chapter: AcademyChapter) => void
  /** 点击二级小节「复制小节链接」后顺手同步当前小节态与地址栏 section 参数 */
  onSyncSection?: (chapterId: string, sectionId: string, sectionKey: string) => void
  onNotify?: (type: 'ok' | 'danger', message: string) => void
}

function hasExampleBlockContent(block: AcademyExampleBlock | null | undefined): boolean {
  if (!block) return false
  if (block.title?.trim() || block.description?.trim() || block.prompt?.trim()) return true
  if (block.mediaUrl?.trim()) return true
  if (block.points?.some((pt) => Boolean(pt?.trim()))) return true
  if (block.media?.some((m) => Boolean(m?.url?.trim()))) return true
  return false
}

function hasShowcaseCaseContent(item: AcademyShowcaseCase | null | undefined): boolean {
  if (!item) return false
  if (
    item.title?.trim() ||
    item.description?.trim() ||
    item.videoUrl?.trim() ||
    item.prompt?.trim() ||
    item.refAudioUrl?.trim()
  ) {
    return true
  }
  if (item.refImages?.some((u) => Boolean(u?.trim()))) return true
  return false
}

type MediaItemInput = Omit<AcademyMediaItem, 'type'> & {
  type?: AcademyMediaType | string | null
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
        decoding="async"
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
      preload="none"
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
        preload="none"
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
        decoding="async"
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
        preload="none"
        onError={() => setLoadFailed(true)}
      />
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

interface SectionLinkCopyButtonProps {
  courseId: string
  chapterId: string
  sectionId: string
  sectionShareKey: string
  sectionTitle: string
  onSyncSection?: (chapterId: string, sectionId: string, sectionKey: string) => void
  onNotify?: (type: 'ok' | 'danger', message: string) => void
}

const SectionLinkCopyButton: React.FC<SectionLinkCopyButtonProps> = ({
  courseId,
  chapterId,
  sectionId,
  sectionShareKey,
  sectionTitle,
  onSyncSection,
  onNotify,
}) => {
  const [copied, setCopied] = useState(false)
  const timerRef = useRef<number | null>(null)

  useEffect(() => {
    setCopied(false)
  }, [courseId, chapterId, sectionShareKey])

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current)
      }
    }
  }, [])

  const handleCopySectionLink = useCallback(async () => {
    onSyncSection?.(chapterId, sectionId, sectionShareKey)
    const { ok } = await copyAcademyShareUrl({
      course: courseId,
      chapter: chapterId,
      section: sectionShareKey,
    })
    if (ok) {
      setCopied(true)
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current)
      }
      timerRef.current = window.setTimeout(() => {
        setCopied(false)
        timerRef.current = null
      }, 1500)
    } else {
      onNotify?.('danger', '复制小节链接失败，请手动复制地址栏链接')
    }
  }, [courseId, chapterId, sectionId, sectionShareKey, onSyncSection, onNotify])

  return (
    <button
      type="button"
      className={`ac-section-link-btn ${copied ? 'is-copied' : ''}`}
      data-academy-copy-section-link={sectionShareKey}
      onClick={() => void handleCopySectionLink()}
      title={copied ? '小节链接已复制' : `复制「${sectionTitle}」直达链接`}
      aria-label={copied ? '小节链接已复制' : `复制「${sectionTitle}」直达链接`}
    >
      {copied ? <Check size={12} aria-hidden /> : <Link2 size={13} aria-hidden />}
      {copied && <span>已复制</span>}
    </button>
  )
}

interface ChapterSubsectionItemProps {
  courseId: string
  chapterId: string
  section: ChapterSubsection
  sectionShareKey: string
  isHighlighted: boolean
  isSingleSourceMarkdown: boolean
  eagerFirstImage?: boolean
  media: AcademyMediaItem[]
  cases: AcademyShowcaseCase[]
  onZoomImage: (img: LightboxImage) => void
  onCopiedCode: (lang: string) => void
  onCopiedPrompt: () => void
  onSyncSection?: (chapterId: string, sectionId: string, sectionKey: string) => void
  onNotify?: (type: 'ok' | 'danger', message: string) => void
}

const ChapterSubsectionItem: React.FC<ChapterSubsectionItemProps> = React.memo(
  ({
    courseId,
    chapterId,
    section,
    sectionShareKey,
    isHighlighted,
    isSingleSourceMarkdown,
    eagerFirstImage = false,
    media,
    cases,
    onZoomImage,
    onCopiedCode,
    onCopiedPrompt,
    onSyncSection,
    onNotify,
  }) => {
    const hasEmbeds = !isSingleSourceMarkdown && (media.length > 0 || cases.length > 0)
    const h2Action = useMemo(
      () => (
        <SectionLinkCopyButton
          courseId={courseId}
          chapterId={chapterId}
          sectionId={section.id}
          sectionShareKey={sectionShareKey}
          sectionTitle={section.title}
          onSyncSection={onSyncSection}
          onNotify={onNotify}
        />
      ),
      [courseId, chapterId, section.id, sectionShareKey, section.title, onSyncSection, onNotify],
    )

    return (
      <div
        id={section.id}
        data-academy-subsection={section.id}
        data-academy-section-key={section.sectionKey ?? undefined}
        className={`ac-md-section ${isHighlighted ? 'is-highlighted' : ''}`}
      >
        <AcademyMarkdown
          className="ac-md-body"
          content={section.markdown}
          onZoomImage={onZoomImage}
          onCopiedCode={onCopiedCode}
          h2Action={h2Action}
          eagerFirstImage={eagerFirstImage}
        />

        {hasEmbeds && (
          <div
            className="ac-sub-embeds"
            data-academy-subsection-embeds={section.sectionKey ?? section.id}
          >
            {media.length > 0 && (
              <div className="ac-sub-embed-group" data-academy-subsection-media>
                <div className="ac-sub-embed-head">
                  <span className="ac-sub-embed-title">
                    <Sparkles size={13} aria-hidden className="ac-icon-accent" />
                    <span>本节素材演示</span>
                  </span>
                  <span className="ac-pill ac-mono">{media.length} 项</span>
                </div>
                <div
                  className={`ac-media-grid ac-sub-media-grid ${
                    media.length === 1 ? 'is-single' : ''
                  }`}
                >
                  {media.map((item, idx) => (
                    <MediaItemView
                      key={item.id || `${item.url}-${idx}`}
                      item={item}
                      onZoomImage={onZoomImage}
                    />
                  ))}
                </div>
              </div>
            )}

            {cases.length > 0 && (
              <div className="ac-sub-embed-group" data-academy-subsection-cases>
                <div className="ac-sub-embed-head">
                  <span className="ac-sub-embed-title">
                    <Clapperboard size={13} aria-hidden className="ac-icon-accent" />
                    <span>本节实战案例</span>
                  </span>
                  <span className="ac-pill ac-mono">{cases.length} 个案例</span>
                </div>
                <div className="ac-sub-cases-list">
                  {cases.map((item, idx) => (
                    <CaseCard
                      key={item.id || `${section.id}-case-${idx}`}
                      item={item}
                      index={idx}
                      embedded
                      onZoomImage={onZoomImage}
                      onCopied={onCopiedPrompt}
                    />
                  ))}
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    )
  },
)

export const AcademyChapterDetail: React.FC<AcademyChapterDetailProps> = ({
  courseId,
  chapter,
  chapterIndex,
  totalChapters,
  enrollmentStatus,
  isLoggedIn,
  isAdmin,
  completing,
  activeSectionId,
  sectionJumpRequest,
  creationGateMessage,
  onDismissCreationGate,
  onGoCreate,
  onComplete,
  onPrevChapter,
  onNextChapter,
  onEditChapter,
  onDeleteChapter,
  onSyncSection,
  onNotify,
}) => {
  const [lightbox, setLightbox] = useState<LightboxImage | null>(null)
  const [highlightedSectionId, setHighlightedSectionId] = useState<string | null>(null)
  const [chapterShareCopied, setChapterShareCopied] = useState(false)
  const [exportingChapter, setExportingChapter] = useState(false)
  const highlightTimerRef = useRef<number | null>(null)
  const highlightFrameRef = useRef<number | null>(null)
  const jumpFrameRef = useRef<number | null>(null)
  const chapterShareTimerRef = useRef<number | null>(null)
  const exportingChapterRef = useRef(false)
  const mountedRef = useRef(true)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  const parsedContent = useMemo(
    () => parseChapterContent(chapter.id, chapter.contentMd),
    [chapter.id, chapter.contentMd],
  )
  // 精准定位本章首张正文图片所在分段：仅该分段的首图使用 loading="eager"，其余全部懒加载
  const firstImageBlockKey = useMemo<string | null>(() => {
    if (parsedContent.leadMarkdown && hasMarkdownImage(parsedContent.leadMarkdown)) {
      return '__lead__'
    }
    for (const sec of parsedContent.sections) {
      if (hasMarkdownImage(sec.markdown)) {
        return sec.id
      }
    }
    return null
  }, [parsedContent])
  const validMedia = useMemo(
    () => (chapter.media ?? []).filter((item) => Boolean(item?.url?.trim())),
    [chapter.media],
  )
  const validCases = useMemo(
    () => (chapter.cases ?? []).filter(hasShowcaseCaseContent),
    [chapter.cases],
  )
  const hasPromptText = Boolean(chapter.promptText?.trim())
  const hasGoodExample = hasExampleBlockContent(chapter.goodExample)
  const hasBadExample = hasExampleBlockContent(chapter.badExample)

  /**
   * 单源 Markdown 模式判定：
   * prompt_templates（promptText）、positive_example（goodExample）、negative_example（badExample）、
   * showcase_media（media）、cases 均为空/无有效内容时启用清爽单源阅读态。
   */
  const isSingleSourceMarkdown =
    !hasPromptText &&
    !hasGoodExample &&
    !hasBadExample &&
    validMedia.length === 0 &&
    validCases.length === 0

  /**
   * 按二级小节 sectionKey 分组本章专属媒体与实战案例（仅兼容含旧结构字段的章节）：
   * - 命中某小节的条目内嵌到对应 `.ac-md-section` 下方；
   * - 未绑定 sectionKey 或未命中本章任何小节的条目，归入底部展示，保证向后兼容且零重复。
   */
  const { mediaBySectionId, unmatchedMedia, casesBySectionId, unmatchedCases } = useMemo(() => {
    const mediaMap = new Map<string, AcademyMediaItem[]>()
    const restMedia: AcademyMediaItem[] = []
    const casesMap = new Map<string, AcademyShowcaseCase[]>()
    const restCases: AcademyShowcaseCase[] = []

    if (isSingleSourceMarkdown) {
      return {
        mediaBySectionId: mediaMap,
        unmatchedMedia: restMedia,
        casesBySectionId: casesMap,
        unmatchedCases: restCases,
      }
    }

    const keyToSectionId = new Map<string, string>()
    for (const sec of parsedContent.sections) {
      if (sec.sectionKey && !keyToSectionId.has(sec.sectionKey)) {
        keyToSectionId.set(sec.sectionKey, sec.id)
      }
    }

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

    for (const item of validCases) {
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
  }, [isSingleSourceMarkdown, parsedContent.sections, validMedia, validCases])

  const clearHighlightTimers = useCallback(() => {
    if (highlightTimerRef.current !== null) {
      window.clearTimeout(highlightTimerRef.current)
      highlightTimerRef.current = null
    }
    if (highlightFrameRef.current !== null) {
      window.cancelAnimationFrame(highlightFrameRef.current)
      highlightFrameRef.current = null
    }
    if (jumpFrameRef.current !== null) {
      window.cancelAnimationFrame(jumpFrameRef.current)
      jumpFrameRef.current = null
    }
  }, [])

  // 切换章节时关闭灯箱并复位分享复制状态
  useEffect(() => {
    setLightbox(null)
    setChapterShareCopied(false)
    if (chapterShareTimerRef.current !== null) {
      window.clearTimeout(chapterShareTimerRef.current)
      chapterShareTimerRef.current = null
    }
  }, [chapter.id])

  useEffect(() => {
    return () => {
      if (chapterShareTimerRef.current !== null) {
        window.clearTimeout(chapterShareTimerRef.current)
        chapterShareTimerRef.current = null
      }
    }
  }, [])

  // 响应左侧目录小节点击：等待本章渲染完成后平滑滚动并触发 1.8s 语义高亮
  useEffect(() => {
    clearHighlightTimers()

    if (!sectionJumpRequest || sectionJumpRequest.chapterId !== chapter.id) {
      setHighlightedSectionId(null)
      return
    }

    const targetId = sectionJumpRequest.sectionId
    jumpFrameRef.current = window.requestAnimationFrame(() => {
      jumpFrameRef.current = null
      const targetEl = document.getElementById(targetId)
      if (targetEl) {
        targetEl.scrollIntoView({ behavior: 'smooth', block: 'start' })
      }
      setHighlightedSectionId((prev) => {
        if (prev === targetId) {
          highlightFrameRef.current = window.requestAnimationFrame(() => {
            highlightFrameRef.current = null
            setHighlightedSectionId(targetId)
          })
          return null
        }
        return targetId
      })
      highlightTimerRef.current = window.setTimeout(() => {
        setHighlightedSectionId(null)
        highlightTimerRef.current = null
      }, 1800)
    })
  }, [chapter.id, sectionJumpRequest, clearHighlightTimers])

  useEffect(() => {
    return () => clearHighlightTimers()
  }, [clearHighlightTimers])

  const handleCopied = useCallback(() => {
    onNotify?.('ok', '提示词已复制到剪贴板')
  }, [onNotify])

  const handleCopiedCode = useCallback(
    (lang: string) => {
      onNotify?.('ok', lang === 'PROMPT' ? '提示词已复制到剪贴板' : '代码已复制到剪贴板')
    },
    [onNotify],
  )

  const handleOpenLightbox = useCallback((img: LightboxImage) => {
    setLightbox(img)
  }, [])

  const handleCloseLightbox = useCallback(() => {
    setLightbox(null)
  }, [])

  const currentShareSectionKey = useMemo(() => {
    const targetId = highlightedSectionId || activeSectionId
    if (!targetId) return undefined
    const matched = parsedContent.sections.find((sec) => sec.id === targetId)
    if (!matched) return undefined
    return getSubsectionShareKey(matched, parsedContent.sections)
  }, [highlightedSectionId, activeSectionId, parsedContent.sections])

  const handleShareChapterLink = useCallback(async () => {
    const { ok } = await copyAcademyShareUrl({
      course: courseId,
      chapter: chapter.id,
      section: currentShareSectionKey,
    })
    if (ok) {
      setChapterShareCopied(true)
      if (chapterShareTimerRef.current !== null) {
        window.clearTimeout(chapterShareTimerRef.current)
      }
      chapterShareTimerRef.current = window.setTimeout(() => {
        setChapterShareCopied(false)
        chapterShareTimerRef.current = null
      }, 1500)
    } else {
      onNotify?.('danger', '复制分享链接失败，请手动复制地址栏链接')
    }
  }, [courseId, chapter.id, currentShareSectionKey, onNotify])

  const handleExportChapter = useCallback(async () => {
    if (!isAdmin || exportingChapterRef.current) return
    exportingChapterRef.current = true
    setExportingChapter(true)
    try {
      const fallbackName = `${formatSectionNo(chapterIndex + 1)}-${chapter.title}`
      const { filename } = await exportAcademyChapterZip(chapter.id, fallbackName)
      onNotify?.('ok', `已开始下载「${filename}」`)
    } catch (err) {
      if (err instanceof AcademyApiError && err.isAuthRequired) {
        onNotify?.('danger', '无导出权限：请先登录管理员账号')
      } else if (err instanceof AcademyApiError && err.isAdminRequired) {
        onNotify?.('danger', '无导出权限：仅管理员可导出课程内容')
      } else {
        const msg = err instanceof Error && err.message ? err.message : '导出章节失败，请稍后重试'
        onNotify?.('danger', msg)
      }
    } finally {
      exportingChapterRef.current = false
      if (mountedRef.current) {
        setExportingChapter(false)
      }
    }
  }, [isAdmin, chapter.id, chapter.title, chapterIndex, onNotify])

  const canCheckIn = isLoggedIn && (enrollmentStatus === 'active' || enrollmentStatus === 'completed')

  const checkInDisabledReason = !isLoggedIn
    ? '请先登录账号后再报名打卡'
    : enrollmentStatus === 'not_enrolled'
      ? '请先点击上方「免费报名开始学习」后再打卡'
      : enrollmentStatus === 'expired'
        ? '上次学习期已结束，请先重新免费报名'
        : undefined

  // 仅当存在旧结构字段时展示兼容区块；单源 Markdown 模式下隐藏冗余编号头与全部旧卡片区块
  const showPromptSection = !isSingleSourceMarkdown && hasPromptText
  const showMediaSection = !isSingleSourceMarkdown && unmatchedMedia.length > 0
  const showCompareSection = !isSingleSourceMarkdown && (hasGoodExample || hasBadExample)
  const showCasesSection = !isSingleSourceMarkdown && unmatchedCases.length > 0
  const hasExtraBlocks =
    !isSingleSourceMarkdown &&
    (showPromptSection || showMediaSection || showCompareSection || showCasesSection)

  let sectionSeq = 0
  const introNo = formatSectionNo(++sectionSeq)
  const promptNo = showPromptSection ? formatSectionNo(++sectionSeq) : ''
  const mediaNo = showMediaSection ? formatSectionNo(++sectionSeq) : ''
  const compareNo = showCompareSection ? formatSectionNo(++sectionSeq) : ''
  const casesNo = showCasesSection ? formatSectionNo(++sectionSeq) : ''

  return (
    <div className="ac-detail" data-academy-chapter-detail={chapter.id}>
      {/* 区块 1：精简清爽的章节头部与打卡操作 */}
      <header className="ac-chapter-top" aria-label="章节头部与打卡">
        <div className="ac-chapter-header">
          <div className="ac-chapter-header-left">
            <div className="ac-chapter-kicker-row">
              <span className="ac-chapter-kicker">
                第 {chapterIndex + 1} 章
              </span>
              {parsedContent.sections.length > 0 && (
                <span className="ac-chapter-meta-dot ac-mono">
                  {parsedContent.sections.length} 小节
                </span>
              )}
              {chapter.isFree && <span className="ac-free-badge">免费开放</span>}
            </div>
            <h2 className="ac-chapter-title">{chapter.title}</h2>
            {chapter.summary.trim() && (
              <p className="ac-chapter-summary">{chapter.summary.trim()}</p>
            )}
          </div>

          <div className="ac-chapter-header-actions">
            <button
              type="button"
              className={`ac-btn ac-share-btn ${chapterShareCopied ? 'is-copied' : ''}`}
              data-academy-share-chapter-btn
              onClick={() => void handleShareChapterLink()}
              title={
                currentShareSectionKey
                  ? '复制当前小节直达分享链接'
                  : '复制当前章节直达分享链接'
              }
              aria-label={chapterShareCopied ? '链接已复制' : '复制分享链接'}
            >
              {chapterShareCopied ? (
                <Check size={14} aria-hidden />
              ) : (
                <Share2 size={14} aria-hidden />
              )}
              <span>{chapterShareCopied ? '链接已复制' : '分享链接'}</span>
            </button>

            {isAdmin && (
              <button
                type="button"
                className="ac-btn ac-export-btn"
                data-academy-export-chapter-btn
                disabled={exportingChapter}
                aria-busy={exportingChapter}
                onClick={() => void handleExportChapter()}
                title="导出本章 Markdown 及资源文件 (.zip)"
                aria-label={
                  exportingChapter
                    ? '正在导出本章 Markdown 及资源文件'
                    : '导出本章 Markdown 及资源文件 (.zip)'
                }
              >
                {exportingChapter ? (
                  <Loader2 size={14} aria-hidden className="ac-spin" />
                ) : (
                  <Download size={14} aria-hidden />
                )}
                <span>{exportingChapter ? '导出中...' : '导出 MD'}</span>
              </button>
            )}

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

      {/* 区块 2：课程正文（单源富媒体 Markdown 清爽阅读态 / 兼容旧 sectionKey 内嵌课件） */}
      <section
        className={`ac-block ${isSingleSourceMarkdown ? 'ac-block-single-md' : ''}`}
        aria-label="课程正文介绍"
        data-academy-single-source-md={isSingleSourceMarkdown ? 'true' : undefined}
      >
        {!isSingleSourceMarkdown && hasExtraBlocks && (
          <div className="ac-block-head">
            <h3 className="ac-block-title">
              <span className="ac-section-index">{introNo}</span>
              <BookOpen size={15} aria-hidden className="ac-icon-muted" />
              <span>课程正文</span>
            </h3>
          </div>
        )}

        {chapter.contentMd.trim() ? (
          parsedContent.sections.length > 0 ? (
            <div className="ac-md-flow">
              {parsedContent.leadMarkdown && (
                <AcademyMarkdown
                  className="ac-md-lead"
                  content={parsedContent.leadMarkdown}
                  onZoomImage={handleOpenLightbox}
                  onCopiedCode={handleCopiedCode}
                  eagerFirstImage={firstImageBlockKey === '__lead__'}
                />
              )}
              <div className="ac-md-sections">
                {parsedContent.sections.map((sec) => (
                  <ChapterSubsectionItem
                    key={sec.id}
                    courseId={courseId}
                    chapterId={chapter.id}
                    section={sec}
                    sectionShareKey={getSubsectionShareKey(sec, parsedContent.sections)}
                    isHighlighted={highlightedSectionId === sec.id}
                    isSingleSourceMarkdown={isSingleSourceMarkdown}
                    eagerFirstImage={firstImageBlockKey === sec.id}
                    media={mediaBySectionId.get(sec.id) ?? []}
                    cases={casesBySectionId.get(sec.id) ?? []}
                    onZoomImage={handleOpenLightbox}
                    onCopiedCode={handleCopiedCode}
                    onCopiedPrompt={handleCopied}
                    onSyncSection={onSyncSection}
                    onNotify={onNotify}
                  />
                ))}
              </div>
            </div>
          ) : (
            <AcademyMarkdown
              content={chapter.contentMd}
              onZoomImage={handleOpenLightbox}
              onCopiedCode={handleCopiedCode}
              eagerFirstImage
            />
          )
        ) : (
          <div className="ac-empty-box">
            <span>本章节暂未编写详细介绍正文。</span>
          </div>
        )}
      </section>

      {/* 区块 3：IDE 级可复制 Prompt 代码块（仅存在提示词时展示） */}
      {showPromptSection && (
        <section className="ac-block" aria-label="标准提示词示范">
          <div className="ac-block-head">
            <h3 className="ac-block-title">
              <span className="ac-section-index">{promptNo}</span>
              <Terminal size={15} aria-hidden className="ac-icon-muted" />
              <span>标准提示词示范</span>
            </h3>
          </div>
          <div className="ac-prompt-box">
            <div className="ac-prompt-bar">
              <span className="ac-prompt-lang">PROMPT</span>
              <CopyButton text={chapter.promptText} label="一键复制" onCopied={handleCopied} />
            </div>
            <pre className="ac-prompt-code">{chapter.promptText}</pre>
          </div>
        </section>
      )}

      {/* 区块 4：成品展示区（仅展示未内嵌至具体小节的条目） */}
      {showMediaSection && (
        <section className="ac-block" aria-label="生成成品展示区">
          <div className="ac-block-head">
            <h3 className="ac-block-title">
              <span className="ac-section-index">{mediaNo}</span>
              <Sparkles size={15} aria-hidden className="ac-icon-muted" />
              <span>成品展示</span>
            </h3>
            <span className="ac-pill ac-mono">{unmatchedMedia.length} 项</span>
          </div>
          <div className={`ac-media-grid ${unmatchedMedia.length === 1 ? 'is-single' : ''}`}>
            {unmatchedMedia.map((item, idx) => (
              <MediaItemView
                key={item.id || `${item.url}-${idx}`}
                item={item}
                onZoomImage={handleOpenLightbox}
              />
            ))}
          </div>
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
              block={hasGoodExample ? chapter.goodExample : null}
              onZoomImage={handleOpenLightbox}
              onCopied={handleCopied}
            />
            <ExampleCard
              kind="bad"
              block={hasBadExample ? chapter.badExample : null}
              onZoomImage={handleOpenLightbox}
              onCopied={handleCopied}
            />
          </div>
        </section>
      )}

      {/* 区块 6：底部实战案例画廊（仅展示未内嵌至具体小节的案例） */}
      {showCasesSection && (
        <section className="ac-block" aria-label="实战案例参考">
          <div className="ac-block-head">
            <h3 className="ac-block-title">
              <span className="ac-section-index">{casesNo}</span>
              <Clapperboard size={15} aria-hidden className="ac-icon-muted" />
              <span>实战案例参考</span>
            </h3>
            <span className="ac-pill ac-mono">{unmatchedCases.length} 个案例</span>
          </div>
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
