import React, { useCallback, useEffect, useRef, useState } from 'react'
import ReactMarkdown from 'react-markdown'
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
  Maximize2,
  Music,
  Sparkles,
  Terminal,
  Trash2,
  X,
} from 'lucide-react'
import type {
  AcademyChapter,
  AcademyEnrollmentStatus,
  AcademyExampleBlock,
  AcademyMediaItem,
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

function isImageUrl(url: string): boolean {
  const clean = url.split('?')[0].toLowerCase()
  return /\.(png|jpe?g|webp|gif|avif|bmp|svg)$/.test(clean)
}

function formatSectionNo(n: number): string {
  return String(n).padStart(2, '0')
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
  item: AcademyMediaItem
  onZoomImage: (url: string, title?: string) => void
}

const MediaItemView: React.FC<MediaItemViewProps> = ({ item, onZoomImage }) => {
  return (
    <div className="ac-media-card">
      {item.type === 'image' ? (
        <button
          type="button"
          className="ac-media-preview-btn"
          onClick={() => onZoomImage(item.url, item.title || item.caption)}
          title="点击放大查看原图"
        >
          <img src={item.url} alt={item.title || item.caption || '成品展示图'} loading="lazy" />
          <span className="ac-media-zoom-hint">
            <Maximize2 size={11} aria-hidden />
            放大
          </span>
        </button>
      ) : item.type === 'video' ? (
        <video
          className="ac-media-video"
          src={item.url}
          poster={item.poster}
          controls
          preload="metadata"
        />
      ) : (
        <div className="ac-media-audio-wrap">
          <div className="ac-case-sublabel" style={{ marginBottom: 0 }}>
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
              <Music size={13} aria-hidden />
              音频试听
            </span>
          </div>
          <audio src={item.url} controls preload="metadata" />
        </div>
      )}
      {(item.title || item.caption) && (
        <div className="ac-media-caption">
          {item.title && <div className="ac-media-caption-title">{item.title}</div>}
          {item.caption && <div className="ac-media-caption-desc">{item.caption}</div>}
        </div>
      )}
    </div>
  )
}

interface ExampleCardProps {
  kind: 'good' | 'bad'
  block: AcademyExampleBlock | null
  onZoomImage: (url: string, title?: string) => void
  onCopied: () => void
}

const ExampleCard: React.FC<ExampleCardProps> = ({ kind, block, onZoomImage, onCopied }) => {
  const isGood = kind === 'good'
  const mediaList: AcademyMediaItem[] = block?.media?.length
    ? block.media
    : block?.mediaUrl
      ? [{ type: block.mediaType ?? 'image', url: block.mediaUrl, title: block.title }]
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
  onZoomImage: (url: string, title?: string) => void
  onCopied: () => void
}

const CaseCard: React.FC<CaseCardProps> = ({ item, index, onZoomImage, onCopied }) => {
  const [promptExpanded, setPromptExpanded] = useState(false)
  const promptTooLong = (item.prompt?.length ?? 0) > 220
  const mediaIsImage = Boolean(item.videoUrl && isImageUrl(item.videoUrl))

  return (
    <article className="ac-case-card">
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
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
              {mediaIsImage ? <ImageIcon size={13} aria-hidden /> : <Film size={13} aria-hidden />}
              {mediaIsImage ? '成品展示图' : '成品视频'}
            </span>
          </div>
          {item.videoUrl ? (
            mediaIsImage ? (
              <div className="ac-case-media-frame">
                <button
                  type="button"
                  className="ac-media-preview-btn"
                  onClick={() => onZoomImage(item.videoUrl!, item.title)}
                  title="点击放大查看成品图"
                >
                  <img src={item.videoUrl} alt={item.title} loading="lazy" />
                  <span className="ac-media-zoom-hint">
                    <Maximize2 size={11} aria-hidden />
                    放大
                  </span>
                </button>
              </div>
            ) : (
              <div className="ac-case-media-frame">
                <video src={item.videoUrl} controls preload="metadata" />
              </div>
            )
          ) : (
            <div className="ac-empty-box" style={{ padding: '24px 12px' }}>
              <Clapperboard size={18} aria-hidden />
              <span>该案例暂未上传成品视频或图片</span>
            </div>
          )}
        </div>

        <div className="ac-case-assets">
          {item.refImages.length > 0 && (
            <div>
              <div className="ac-case-sublabel">
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                  <ImageIcon size={13} aria-hidden />
                  参考图（<span className="ac-mono">{item.refImages.length}</span> 张，点击放大）
                </span>
              </div>
              <div className="ac-ref-strip">
                {item.refImages.map((imgUrl, idx) => (
                  <button
                    key={`${imgUrl}-${idx}`}
                    type="button"
                    className="ac-ref-thumb"
                    onClick={() => onZoomImage(imgUrl, `${item.title} · 参考图 ${idx + 1}`)}
                    title="点击放大查看参考图"
                  >
                    <img src={imgUrl} alt={`${item.title} 参考图 ${idx + 1}`} loading="lazy" />
                  </button>
                ))}
              </div>
            </div>
          )}

          {item.refAudioUrl && (
            <div>
              <div className="ac-case-sublabel">
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                  <Music size={13} aria-hidden />
                  参考音频
                </span>
              </div>
              <div className="ac-case-audio-box">
                <audio src={item.refAudioUrl} controls preload="metadata" />
              </div>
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
  const [lightbox, setLightbox] = useState<{ url: string; title?: string } | null>(null)

  useEffect(() => {
    if (!lightbox) return
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setLightbox(null)
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [lightbox])

  const handleCopied = useCallback(() => {
    onNotify?.('ok', '提示词已复制到剪贴板')
  }, [onNotify])

  const canCheckIn = isLoggedIn && (enrollmentStatus === 'active' || enrollmentStatus === 'completed')

  const checkInDisabledReason = !isLoggedIn
    ? '请先登录账号后再报名打卡'
    : enrollmentStatus === 'not_enrolled'
      ? '请先点击上方「免费报名开始学习」后再打卡'
      : enrollmentStatus === 'expired'
        ? '上次学习期已结束，请先重新免费报名'
        : undefined

  // 动态连续递增区块编号：当空成品区 / 正反例等可选区块被隐藏时，可见区块编号依然严格连续（01 / 02 / 03 ...）
  const showMediaSection = chapter.media.length > 0 || isAdmin
  const showCompareSection = Boolean(chapter.goodExample || chapter.badExample || isAdmin)

  let sectionSeq = 0
  const introNo = formatSectionNo(++sectionSeq)
  const promptNo = formatSectionNo(++sectionSeq)
  const mediaNo = showMediaSection ? formatSectionNo(++sectionSeq) : ''
  const compareNo = showCompareSection ? formatSectionNo(++sectionSeq) : ''
  const casesNo = formatSectionNo(++sectionSeq)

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
        </div>
        {chapter.contentMd.trim() ? (
          <div className="ac-markdown">
            <ReactMarkdown remarkPlugins={[remarkGfm, remarkBreaks]}>
              {chapter.contentMd}
            </ReactMarkdown>
          </div>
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

      {/* 区块 4：成品展示区（图 / 音 / 视频） */}
      {showMediaSection && (
        <section className="ac-block" aria-label="生成成品展示区">
          <div className="ac-block-head">
            <h3 className="ac-block-title">
              <span className="ac-section-index">{mediaNo}</span>
              <Sparkles size={15} aria-hidden className="ac-icon-muted" />
              <span>成品展示</span>
            </h3>
            {chapter.media.length > 0 && (
              <span className="ac-pill ac-mono">{chapter.media.length} 项</span>
            )}
          </div>
          {chapter.media.length > 0 ? (
            <div className="ac-media-grid">
              {chapter.media.map((item, idx) => (
                <MediaItemView
                  key={`${item.url}-${idx}`}
                  item={item}
                  onZoomImage={(url, title) => setLightbox({ url, title })}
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
              onZoomImage={(url, title) => setLightbox({ url, title })}
              onCopied={handleCopied}
            />
            <ExampleCard
              kind="bad"
              block={chapter.badExample}
              onZoomImage={(url, title) => setLightbox({ url, title })}
              onCopied={handleCopied}
            />
          </div>
        </section>
      )}

      {/* 区块 6：底部实战案例画廊 */}
      <section className="ac-block" aria-label="实战案例参考">
        <div className="ac-block-head">
          <h3 className="ac-block-title">
            <span className="ac-section-index">{casesNo}</span>
            <Clapperboard size={15} aria-hidden className="ac-icon-muted" />
            <span>实战案例参考</span>
          </h3>
          {chapter.cases.length > 0 && (
            <span className="ac-pill ac-mono">{chapter.cases.length} 个案例</span>
          )}
        </div>
        {chapter.cases.length > 0 ? (
          <div className="ac-cases-list">
            {chapter.cases.map((item, idx) => (
              <CaseCard
                key={item.id || `case-${idx}`}
                item={item}
                index={idx}
                onZoomImage={(url, title) => setLightbox({ url, title })}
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
      {lightbox && (
        <div
          className="ac-modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label="图片放大预览"
          onClick={() => setLightbox(null)}
        >
          <div className="ac-lightbox-wrap" onClick={(e) => e.stopPropagation()}>
            <img className="ac-lightbox-img" src={lightbox.url} alt={lightbox.title || '预览图'} />
            <div className="ac-lightbox-bar">
              {lightbox.title && <span className="ac-pill">{lightbox.title}</span>}
              <button type="button" className="ac-btn ac-btn-sm" onClick={() => setLightbox(null)}>
                <X size={13} aria-hidden />
                <span>关闭预览</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
