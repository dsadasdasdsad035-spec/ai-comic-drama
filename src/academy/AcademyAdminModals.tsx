import React, { useEffect, useState } from 'react'
import { AlertTriangle, Check, Plus, Save, Trash2, X } from 'lucide-react'
import type {
  AcademyChapter,
  AcademyCourseSummary,
  AcademyExampleBlock,
  AcademyMediaItem,
  AcademyMediaType,
  AcademyShowcaseCase,
  AdminChapterPayload,
  AdminCoursePayload,
} from './academyTypes'

/* ==========================================================================
   1. 站内语义二次确认弹窗（严格替代 window.confirm，L3 壳体 + z-index: 80）
   ========================================================================== */

export interface AcademyConfirmDialogProps {
  open: boolean
  title: string
  description: string
  confirmLabel?: string
  danger?: boolean
  busy?: boolean
  onCancel: () => void
  onConfirm: () => void | Promise<void>
}

export const AcademyConfirmDialog: React.FC<AcademyConfirmDialogProps> = ({
  open,
  title,
  description,
  confirmLabel = '确认删除',
  danger = true,
  busy = false,
  onCancel,
  onConfirm,
}) => {
  useEffect(() => {
    if (!open) return
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !busy) onCancel()
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [open, busy, onCancel])

  if (!open) return null

  return (
    <div
      className="ac-modal-backdrop is-confirm"
      role="dialog"
      aria-modal="true"
      aria-labelledby="ac-confirm-title"
      onClick={() => {
        if (!busy) onCancel()
      }}
    >
      <div className="ac-modal" onClick={(e) => e.stopPropagation()}>
        <div className="ac-modal-head">
          <h3 id="ac-confirm-title" className="ac-modal-title">
            <AlertTriangle size={16} aria-hidden className={danger ? 'ac-icon-danger' : 'ac-icon-warn'} />
            <span>{title}</span>
          </h3>
          <button
            type="button"
            className="ac-btn ac-btn-ghost ac-btn-sm"
            onClick={onCancel}
            disabled={busy}
            aria-label="关闭弹窗"
          >
            <X size={15} aria-hidden />
          </button>
        </div>
        <div className="ac-modal-body">
          <p className="ac-example-desc">{description}</p>
        </div>
        <div className="ac-modal-foot">
          <button type="button" className="ac-btn" onClick={onCancel} disabled={busy}>
            取消
          </button>
          <button
            type="button"
            className={`ac-btn ${danger ? 'ac-btn-danger' : 'ac-btn-accent'}`}
            onClick={() => void onConfirm()}
            disabled={busy}
          >
            <span>{busy ? '处理中…' : confirmLabel}</span>
          </button>
        </div>
      </div>
    </div>
  )
}

/* ==========================================================================
   2. 课程新建 / 编辑弹窗（仅管理员，L3 标准壳体）
   ========================================================================== */

export interface CourseEditorModalProps {
  open: boolean
  mode: 'create' | 'edit'
  initial?: AcademyCourseSummary | null
  defaultSortOrder?: number
  saving: boolean
  onClose: () => void
  onSubmit: (payload: AdminCoursePayload) => Promise<void>
}

export const CourseEditorModal: React.FC<CourseEditorModalProps> = ({
  open,
  mode,
  initial,
  defaultSortOrder = 1,
  saving,
  onClose,
  onSubmit,
}) => {
  const [title, setTitle] = useState('')
  const [description, setDescription] = useState('')
  const [coverUrl, setCoverUrl] = useState('')
  const [rewardCredits, setRewardCredits] = useState('1')
  const [durationDays, setDurationDays] = useState('30')
  const [sortOrder, setSortOrder] = useState(String(defaultSortOrder))
  const [published, setPublished] = useState(true)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!open) return
    setTitle(initial?.title ?? '')
    setDescription(initial?.description ?? '')
    setCoverUrl(initial?.coverUrl ?? '')
    setRewardCredits(String(initial?.rewardCredits ?? 1))
    setDurationDays(String(initial?.durationDays ?? 30))
    setSortOrder(String(initial?.sortOrder ?? defaultSortOrder))
    setPublished(initial?.published ?? true)
    setError(null)
  }, [open, initial, defaultSortOrder])

  useEffect(() => {
    if (!open) return
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !saving) onClose()
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [open, saving, onClose])

  if (!open) return null

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!title.trim()) {
      setError('请填写课程标题')
      return
    }
    const reward = Number(rewardCredits)
    const days = Number(durationDays)
    const order = Number(sortOrder)
    if (!Number.isFinite(reward) || reward < 0) {
      setError('完课奖励积分必须为非负数字')
      return
    }
    if (!Number.isFinite(days) || days < 1) {
      setError('学习有效天数至少为 1 天')
      return
    }
    setError(null)
    try {
      await onSubmit({
        title: title.trim(),
        description: description.trim(),
        coverUrl: coverUrl.trim(),
        rewardCredits: reward,
        durationDays: Math.floor(days),
        sortOrder: Number.isFinite(order) ? Math.floor(order) : 0,
        published,
      })
    } catch (err) {
      setError(err instanceof Error ? err.message : '保存课程失败')
    }
  }

  return (
    <div
      className="ac-modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="ac-course-modal-title"
      onClick={() => {
        if (!saving) onClose()
      }}
    >
      <form className="ac-modal" onClick={(e) => e.stopPropagation()} onSubmit={(e) => void handleSave(e)}>
        <div className="ac-modal-head">
          <h3 id="ac-course-modal-title" className="ac-modal-title">
            {mode === 'create' ? '新建学院课程' : '编辑课程信息'}
          </h3>
          <button
            type="button"
            className="ac-btn ac-btn-ghost ac-btn-sm"
            onClick={onClose}
            disabled={saving}
            aria-label="关闭"
          >
            <X size={15} aria-hidden />
          </button>
        </div>

        <div className="ac-modal-body">
          {error && <div className="ac-form-error">{error}</div>}

          <div className="ac-field">
            <label className="ac-label" htmlFor="ac-course-title">
              课程标题 *
            </label>
            <input
              id="ac-course-title"
              className="ac-input"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="例如：AI 漫剧创作全流程实战课"
              required
            />
          </div>

          <div className="ac-field">
            <label className="ac-label" htmlFor="ac-course-desc">
              课程简介
            </label>
            <textarea
              id="ac-course-desc"
              className="ac-textarea"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="概述本门课程的学习目标、适用人群与产出效果…"
            />
          </div>

          <div className="ac-field">
            <label className="ac-label" htmlFor="ac-course-cover">
              封面图地址（可选）
            </label>
            <input
              id="ac-course-cover"
              className="ac-input"
              value={coverUrl}
              onChange={(e) => setCoverUrl(e.target.value)}
              placeholder="/generated/... 或 https://..."
            />
          </div>

          <div className="ac-field-row">
            <div className="ac-field">
              <label className="ac-label" htmlFor="ac-course-reward">
                完课奖励积分
              </label>
              <input
                id="ac-course-reward"
                type="number"
                step="0.5"
                min="0"
                className="ac-input ac-mono"
                value={rewardCredits}
                onChange={(e) => setRewardCredits(e.target.value)}
              />
            </div>

            <div className="ac-field">
              <label className="ac-label" htmlFor="ac-course-days">
                有效学习天数
              </label>
              <input
                id="ac-course-days"
                type="number"
                min="1"
                className="ac-input ac-mono"
                value={durationDays}
                onChange={(e) => setDurationDays(e.target.value)}
              />
            </div>

            <div className="ac-field">
              <label className="ac-label" htmlFor="ac-course-order">
                排序值（越小越靠前）
              </label>
              <input
                id="ac-course-order"
                type="number"
                className="ac-input ac-mono"
                value={sortOrder}
                onChange={(e) => setSortOrder(e.target.value)}
              />
            </div>
          </div>

          <label className="ac-checkbox-row">
            <input
              type="checkbox"
              checked={published}
              onChange={(e) => setPublished(e.target.checked)}
            />
            <span>对外发布（普通会员可见）</span>
          </label>
        </div>

        <div className="ac-modal-foot">
          <button type="button" className="ac-btn" onClick={onClose} disabled={saving}>
            取消
          </button>
          <button type="submit" className="ac-btn ac-btn-accent" disabled={saving}>
            <Save size={14} aria-hidden />
            <span>{saving ? '保存中…' : '保存课程'}</span>
          </button>
        </div>
      </form>
    </div>
  )
}

/* ==========================================================================
   3. 章节新建 / 编辑弹窗（支持表单项 + JSON 高级模式，L3 标准壳体）
   ========================================================================== */

type ChapterFormTab = 'basic' | 'media' | 'compare' | 'cases' | 'json'

export interface ChapterEditorModalProps {
  open: boolean
  mode: 'create' | 'edit'
  courseId: string
  initial?: AcademyChapter | null
  defaultSortOrder?: number
  saving: boolean
  onClose: () => void
  onSubmit: (payload: AdminChapterPayload) => Promise<void>
}

interface ExampleDraft {
  title: string
  description: string
  pointsText: string
  prompt: string
  mediaType: AcademyMediaType
  mediaUrl: string
}

function exampleToDraft(block: AcademyExampleBlock | null | undefined): ExampleDraft {
  const firstMedia = block?.media?.[0]
  return {
    title: block?.title ?? '',
    description: block?.description ?? '',
    pointsText: (block?.points ?? []).join('\n'),
    prompt: block?.prompt ?? '',
    mediaType: firstMedia?.type ?? block?.mediaType ?? 'image',
    mediaUrl: firstMedia?.url ?? block?.mediaUrl ?? '',
  }
}

function draftToExample(draft: ExampleDraft): AcademyExampleBlock | null {
  const title = draft.title.trim()
  const description = draft.description.trim()
  const prompt = draft.prompt.trim()
  const mediaUrl = draft.mediaUrl.trim()
  const points = draft.pointsText
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean)

  if (!title && !description && !prompt && !mediaUrl && points.length === 0) return null

  return {
    title: title || undefined,
    description: description || undefined,
    points: points.length > 0 ? points : undefined,
    prompt: prompt || undefined,
    mediaType: mediaUrl ? draft.mediaType : undefined,
    mediaUrl: mediaUrl || undefined,
    media: mediaUrl ? [{ type: draft.mediaType, url: mediaUrl, title: title || undefined }] : undefined,
  }
}

export const ChapterEditorModal: React.FC<ChapterEditorModalProps> = ({
  open,
  mode,
  courseId,
  initial,
  defaultSortOrder = 1,
  saving,
  onClose,
  onSubmit,
}) => {
  const [tab, setTab] = useState<ChapterFormTab>('basic')
  const [title, setTitle] = useState('')
  const [summary, setSummary] = useState('')
  const [sortOrder, setSortOrder] = useState(String(defaultSortOrder))
  const [contentMd, setContentMd] = useState('')
  const [promptText, setPromptText] = useState('')
  const [media, setMedia] = useState<AcademyMediaItem[]>([])
  const [goodDraft, setGoodDraft] = useState<ExampleDraft>(exampleToDraft(null))
  const [badDraft, setBadDraft] = useState<ExampleDraft>(exampleToDraft(null))
  const [cases, setCases] = useState<AcademyShowcaseCase[]>([])
  const [jsonText, setJsonText] = useState('')
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!open) return
    setTab('basic')
    setTitle(initial?.title ?? '')
    setSummary(initial?.summary ?? '')
    setSortOrder(String(initial?.sortOrder ?? defaultSortOrder))
    setContentMd(initial?.contentMd ?? '')
    setPromptText(initial?.promptText ?? '')
    setMedia(initial?.media ? initial.media.map((m) => ({ ...m })) : [])
    setGoodDraft(exampleToDraft(initial?.goodExample))
    setBadDraft(exampleToDraft(initial?.badExample))
    setCases(
      initial?.cases
        ? initial.cases.map((c) => ({ ...c, refImages: [...c.refImages] }))
        : [],
    )
    setError(null)
  }, [open, initial, defaultSortOrder])

  useEffect(() => {
    if (!open) return
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !saving) onClose()
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [open, saving, onClose])

  if (!open) return null

  const syncJsonFromForm = () => {
    const snapshot = {
      media,
      goodExample: draftToExample(goodDraft),
      badExample: draftToExample(badDraft),
      cases,
    }
    setJsonText(JSON.stringify(snapshot, null, 2))
  }

  const switchTab = (next: ChapterFormTab) => {
    if (tab === 'json' && next !== 'json') {
      try {
        const parsed = JSON.parse(jsonText || '{}') as {
          media?: AcademyMediaItem[]
          goodExample?: AcademyExampleBlock | null
          badExample?: AcademyExampleBlock | null
          cases?: AcademyShowcaseCase[]
        }
        if (Array.isArray(parsed.media)) setMedia(parsed.media)
        if (parsed.goodExample !== undefined) setGoodDraft(exampleToDraft(parsed.goodExample))
        if (parsed.badExample !== undefined) setBadDraft(exampleToDraft(parsed.badExample))
        if (Array.isArray(parsed.cases)) {
          setCases(
            parsed.cases.map((c) => ({
              ...c,
              refImages: Array.isArray(c.refImages) ? c.refImages : [],
            })),
          )
        }
        setError(null)
      } catch {
        setError('高级 JSON 格式无效，请修正后再切换页签')
        return
      }
    } else if (next === 'json') {
      syncJsonFromForm()
    }
    setTab(next)
  }

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!title.trim()) {
      setError('请填写章节标题')
      setTab('basic')
      return
    }

    let finalMedia = media.filter((m) => m.url.trim())
    let finalGood = draftToExample(goodDraft)
    let finalBad = draftToExample(badDraft)
    let finalCases = cases.filter(
      (c) => c.title.trim() || c.videoUrl?.trim() || c.prompt?.trim() || c.refImages.length > 0 || c.refAudioUrl?.trim(),
    )

    if (tab === 'json') {
      try {
        const parsed = JSON.parse(jsonText || '{}') as {
          media?: AcademyMediaItem[]
          goodExample?: AcademyExampleBlock | null
          badExample?: AcademyExampleBlock | null
          cases?: AcademyShowcaseCase[]
        }
        if (Array.isArray(parsed.media)) finalMedia = parsed.media
        if (parsed.goodExample !== undefined) finalGood = parsed.goodExample
        if (parsed.badExample !== undefined) finalBad = parsed.badExample
        if (Array.isArray(parsed.cases)) {
          finalCases = parsed.cases.map((c) => ({
            ...c,
            refImages: Array.isArray(c.refImages) ? c.refImages : [],
          }))
        }
      } catch {
        setError('高级 JSON 格式错误，请检查引号与逗号')
        return
      }
    }

    setError(null)
    try {
      await onSubmit({
        courseId,
        sortOrder: Number.isFinite(Number(sortOrder)) ? Math.floor(Number(sortOrder)) : 1,
        title: title.trim(),
        summary: summary.trim(),
        contentMd,
        promptText,
        media: finalMedia,
        goodExample: finalGood,
        badExample: finalBad,
        cases: finalCases,
      })
    } catch (err) {
      setError(err instanceof Error ? err.message : '保存章节失败')
    }
  }

  return (
    <div
      className="ac-modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="ac-chapter-modal-title"
      onClick={() => {
        if (!saving) onClose()
      }}
    >
      <form
        className="ac-modal is-wide"
        onClick={(e) => e.stopPropagation()}
        onSubmit={(e) => void handleSubmit(e)}
      >
        <div className="ac-modal-head">
          <h3 id="ac-chapter-modal-title" className="ac-modal-title">
            {mode === 'create' ? '新增课程章节' : `编辑章节 · ${initial?.title || ''}`}
          </h3>
          <button
            type="button"
            className="ac-btn ac-btn-ghost ac-btn-sm"
            onClick={onClose}
            disabled={saving}
            aria-label="关闭"
          >
            <X size={15} aria-hidden />
          </button>
        </div>

        <div className="ac-modal-body">
          {error && <div className="ac-form-error">{error}</div>}

          <div className="ac-form-tabs" role="tablist">
            {(
              [
                ['basic', '正文与提示词'],
                ['media', `成品展示 (${media.length})`],
                ['compare', '正例 vs 反例'],
                ['cases', `实战案例 (${cases.length})`],
                ['json', '高级 JSON'],
              ] as Array<[ChapterFormTab, string]>
            ).map(([id, label]) => (
              <button
                key={id}
                type="button"
                role="tab"
                aria-selected={tab === id}
                className={`ac-form-tab ${tab === id ? 'is-active' : ''}`}
                onClick={() => switchTab(id)}
              >
                {label}
              </button>
            ))}
          </div>

          {tab === 'basic' && (
            <>
              <div className="ac-field-row">
                <div className="ac-field" style={{ gridColumn: 'span 2' }}>
                  <label className="ac-label" htmlFor="ac-ch-title">
                    章节标题 *
                  </label>
                  <input
                    id="ac-ch-title"
                    className="ac-input"
                    value={title}
                    onChange={(e) => setTitle(e.target.value)}
                    placeholder="例如：视觉与角色/场景/道具/音色一致性"
                    required
                  />
                </div>
                <div className="ac-field">
                  <label className="ac-label" htmlFor="ac-ch-order">
                    章节序号
                  </label>
                  <input
                    id="ac-ch-order"
                    type="number"
                    className="ac-input ac-mono"
                    value={sortOrder}
                    onChange={(e) => setSortOrder(e.target.value)}
                  />
                </div>
              </div>

              <div className="ac-field">
                <label className="ac-label" htmlFor="ac-ch-summary">
                  一句话学习目标
                </label>
                <input
                  id="ac-ch-summary"
                  className="ac-input"
                  value={summary}
                  onChange={(e) => setSummary(e.target.value)}
                  placeholder="简要说明本节核心收获与产出标准"
                />
              </div>

              <div className="ac-field">
                <label className="ac-label" htmlFor="ac-ch-md">
                  课程详细介绍（支持 Markdown）
                </label>
                <textarea
                  id="ac-ch-md"
                  className="ac-textarea"
                  style={{ minHeight: 150 }}
                  value={contentMd}
                  onChange={(e) => setContentMd(e.target.value)}
                  placeholder="支持标题、列表、引用、表格、加粗等 Markdown 语法…"
                />
              </div>

              <div className="ac-field">
                <label className="ac-label" htmlFor="ac-ch-prompt">
                  标准提示词示范（Prompt）
                </label>
                <textarea
                  id="ac-ch-prompt"
                  className="ac-textarea is-mono"
                  style={{ minHeight: 110 }}
                  value={promptText}
                  onChange={(e) => setPromptText(e.target.value)}
                  placeholder="输入可直接供学员一键复制的标准提示词模板…"
                />
              </div>
            </>
          )}

          {tab === 'media' && (
            <>
              <div className="ac-subcard-head">
                <span className="ac-label">成品展示素材列表（支持图片、音频、视频 URL）</span>
                <button
                  type="button"
                  className="ac-btn ac-btn-sm"
                  onClick={() =>
                    setMedia((prev) => [...prev, { type: 'image', url: '', title: '', caption: '' }])
                  }
                >
                  <Plus size={13} aria-hidden />
                  <span>添加素材</span>
                </button>
              </div>
              {media.length === 0 ? (
                <div className="ac-empty-box">暂无成品素材，点击上方「添加素材」新增。</div>
              ) : (
                media.map((item, idx) => (
                  <div className="ac-subcard" key={idx}>
                    <div className="ac-subcard-head">
                      <span className="ac-pill ac-mono">素材 #{idx + 1}</span>
                      <button
                        type="button"
                        className="ac-btn ac-btn-danger ac-btn-sm"
                        onClick={() => setMedia((prev) => prev.filter((_, i) => i !== idx))}
                      >
                        <Trash2 size={12} aria-hidden />
                        <span>移除</span>
                      </button>
                    </div>
                    <div className="ac-field-row">
                      <div className="ac-field">
                        <label className="ac-label">类型</label>
                        <select
                          className="ac-select"
                          value={item.type}
                          onChange={(e) => {
                            const val = e.target.value as AcademyMediaType
                            setMedia((prev) => prev.map((m, i) => (i === idx ? { ...m, type: val } : m)))
                          }}
                        >
                          <option value="image">图片（image）</option>
                          <option value="audio">音频（audio）</option>
                          <option value="video">视频（video）</option>
                        </select>
                      </div>
                      <div className="ac-field">
                        <label className="ac-label">标题</label>
                        <input
                          className="ac-input"
                          value={item.title ?? ''}
                          onChange={(e) =>
                            setMedia((prev) =>
                              prev.map((m, i) => (i === idx ? { ...m, title: e.target.value } : m)),
                            )
                          }
                          placeholder="如：角色四视图成图"
                        />
                      </div>
                    </div>
                    <div className="ac-field">
                      <label className="ac-label">媒体地址（URL 或站内路径）</label>
                      <input
                        className="ac-input is-mono"
                        value={item.url}
                        onChange={(e) =>
                          setMedia((prev) =>
                            prev.map((m, i) => (i === idx ? { ...m, url: e.target.value } : m)),
                          )
                        }
                        placeholder="/generated/xxx.png 或 https://..."
                      />
                    </div>
                    <div className="ac-field">
                      <label className="ac-label">说明文字</label>
                      <input
                        className="ac-input"
                        value={item.caption ?? ''}
                        onChange={(e) =>
                          setMedia((prev) =>
                            prev.map((m, i) => (i === idx ? { ...m, caption: e.target.value } : m)),
                          )
                        }
                        placeholder="补充说明参数或看点"
                      />
                    </div>
                  </div>
                ))
              )}
            </>
          )}

          {tab === 'compare' && (
            <div className="ac-compare-grid">
              <div className="ac-subcard">
                <span className="ac-pill is-ok">
                  <Check size={12} aria-hidden />
                  <span>正例配置</span>
                </span>
                <div className="ac-field">
                  <label className="ac-label">正例标题</label>
                  <input
                    className="ac-input"
                    value={goodDraft.title}
                    onChange={(e) => setGoodDraft((d) => ({ ...d, title: e.target.value }))}
                    placeholder="如：锁定四视图与服装锚点"
                  />
                </div>
                <div className="ac-field">
                  <label className="ac-label">成功要点说明</label>
                  <textarea
                    className="ac-textarea"
                    value={goodDraft.description}
                    onChange={(e) => setGoodDraft((d) => ({ ...d, description: e.target.value }))}
                  />
                </div>
                <div className="ac-field">
                  <label className="ac-label">要点列表（每行一条）</label>
                  <textarea
                    className="ac-textarea"
                    value={goodDraft.pointsText}
                    onChange={(e) => setGoodDraft((d) => ({ ...d, pointsText: e.target.value }))}
                    placeholder="每行一条关键成功点"
                  />
                </div>
                <div className="ac-field">
                  <label className="ac-label">正例提示词（可选）</label>
                  <textarea
                    className="ac-textarea is-mono"
                    style={{ minHeight: 68 }}
                    value={goodDraft.prompt}
                    onChange={(e) => setGoodDraft((d) => ({ ...d, prompt: e.target.value }))}
                  />
                </div>
                <div className="ac-field-row">
                  <div className="ac-field">
                    <label className="ac-label">媒体类型</label>
                    <select
                      className="ac-select"
                      value={goodDraft.mediaType}
                      onChange={(e) =>
                        setGoodDraft((d) => ({ ...d, mediaType: e.target.value as AcademyMediaType }))
                      }
                    >
                      <option value="image">图片</option>
                      <option value="video">视频</option>
                      <option value="audio">音频</option>
                    </select>
                  </div>
                  <div className="ac-field">
                    <label className="ac-label">媒体地址</label>
                    <input
                      className="ac-input is-mono"
                      value={goodDraft.mediaUrl}
                      onChange={(e) => setGoodDraft((d) => ({ ...d, mediaUrl: e.target.value }))}
                      placeholder="可选"
                    />
                  </div>
                </div>
              </div>

              <div className="ac-subcard">
                <span className="ac-pill is-danger">
                  <X size={12} aria-hidden />
                  <span>反例配置</span>
                </span>
                <div className="ac-field">
                  <label className="ac-label">反例标题</label>
                  <input
                    className="ac-input"
                    value={badDraft.title}
                    onChange={(e) => setBadDraft((d) => ({ ...d, title: e.target.value }))}
                    placeholder="如：无参考图直出导致角色脸崩"
                  />
                </div>
                <div className="ac-field">
                  <label className="ac-label">翻车剖析与避坑建议</label>
                  <textarea
                    className="ac-textarea"
                    value={badDraft.description}
                    onChange={(e) => setBadDraft((d) => ({ ...d, description: e.target.value }))}
                  />
                </div>
                <div className="ac-field">
                  <label className="ac-label">问题清单（每行一条）</label>
                  <textarea
                    className="ac-textarea"
                    value={badDraft.pointsText}
                    onChange={(e) => setBadDraft((d) => ({ ...d, pointsText: e.target.value }))}
                    placeholder="每行一条常见问题"
                  />
                </div>
                <div className="ac-field">
                  <label className="ac-label">反例提示词（可选）</label>
                  <textarea
                    className="ac-textarea is-mono"
                    style={{ minHeight: 68 }}
                    value={badDraft.prompt}
                    onChange={(e) => setBadDraft((d) => ({ ...d, prompt: e.target.value }))}
                  />
                </div>
                <div className="ac-field-row">
                  <div className="ac-field">
                    <label className="ac-label">媒体类型</label>
                    <select
                      className="ac-select"
                      value={badDraft.mediaType}
                      onChange={(e) =>
                        setBadDraft((d) => ({ ...d, mediaType: e.target.value as AcademyMediaType }))
                      }
                    >
                      <option value="image">图片</option>
                      <option value="video">视频</option>
                      <option value="audio">音频</option>
                    </select>
                  </div>
                  <div className="ac-field">
                    <label className="ac-label">媒体地址</label>
                    <input
                      className="ac-input is-mono"
                      value={badDraft.mediaUrl}
                      onChange={(e) => setBadDraft((d) => ({ ...d, mediaUrl: e.target.value }))}
                      placeholder="可选"
                    />
                  </div>
                </div>
              </div>
            </div>
          )}

          {tab === 'cases' && (
            <>
              <div className="ac-subcard-head">
                <span className="ac-label">底部实战案例（视频/图 + 提示词 + 参考图 + 参考音频）</span>
                <button
                  type="button"
                  className="ac-btn ac-btn-sm"
                  onClick={() =>
                    setCases((prev) => [
                      ...prev,
                      {
                        id: `case-${Date.now()}`,
                        title: `实战案例 ${prev.length + 1}`,
                        description: '',
                        videoUrl: '',
                        prompt: '',
                        refImages: [],
                        refAudioUrl: '',
                      },
                    ])
                  }
                >
                  <Plus size={13} aria-hidden />
                  <span>新增案例</span>
                </button>
              </div>
              {cases.length === 0 ? (
                <div className="ac-empty-box">暂无实战案例，点击上方「新增案例」添加。</div>
              ) : (
                cases.map((item, idx) => (
                  <div className="ac-subcard" key={item.id || idx}>
                    <div className="ac-subcard-head">
                      <span className="ac-pill ac-mono">案例 #{idx + 1}</span>
                      <button
                        type="button"
                        className="ac-btn ac-btn-danger ac-btn-sm"
                        onClick={() => setCases((prev) => prev.filter((_, i) => i !== idx))}
                      >
                        <Trash2 size={12} aria-hidden />
                        <span>移除</span>
                      </button>
                    </div>
                    <div className="ac-field-row">
                      <div className="ac-field">
                        <label className="ac-label">案例标题</label>
                        <input
                          className="ac-input"
                          value={item.title}
                          onChange={(e) =>
                            setCases((prev) =>
                              prev.map((c, i) => (i === idx ? { ...c, title: e.target.value } : c)),
                            )
                          }
                        />
                      </div>
                      <div className="ac-field">
                        <label className="ac-label">成品视频 / 图片地址</label>
                        <input
                          className="ac-input is-mono"
                          value={item.videoUrl ?? ''}
                          onChange={(e) =>
                            setCases((prev) =>
                              prev.map((c, i) => (i === idx ? { ...c, videoUrl: e.target.value } : c)),
                            )
                          }
                          placeholder="/videos/xxx.mp4 或 https://..."
                        />
                      </div>
                    </div>
                    <div className="ac-field">
                      <label className="ac-label">完整提示词</label>
                      <textarea
                        className="ac-textarea is-mono"
                        value={item.prompt ?? ''}
                        onChange={(e) =>
                          setCases((prev) =>
                            prev.map((c, i) => (i === idx ? { ...c, prompt: e.target.value } : c)),
                          )
                        }
                      />
                    </div>
                    <div className="ac-field-row">
                      <div className="ac-field">
                        <label className="ac-label">参考图地址列表（每行一张）</label>
                        <textarea
                          className="ac-textarea is-mono"
                          style={{ minHeight: 72 }}
                          value={item.refImages.join('\n')}
                          onChange={(e) => {
                            const imgs = e.target.value
                              .split(/\r?\n/)
                              .map((s) => s.trim())
                              .filter(Boolean)
                            setCases((prev) =>
                              prev.map((c, i) => (i === idx ? { ...c, refImages: imgs } : c)),
                            )
                          }}
                          placeholder="每行填入一个图片 URL"
                        />
                      </div>
                      <div className="ac-field">
                        <label className="ac-label">参考音频地址（可选）</label>
                        <input
                          className="ac-input is-mono"
                          value={item.refAudioUrl ?? ''}
                          onChange={(e) =>
                            setCases((prev) =>
                              prev.map((c, i) => (i === idx ? { ...c, refAudioUrl: e.target.value } : c)),
                            )
                          }
                          placeholder="/voices/xxx.mp3 或 https://..."
                        />
                      </div>
                    </div>
                  </div>
                ))
              )}
            </>
          )}

          {tab === 'json' && (
            <div className="ac-field">
              <label className="ac-label" htmlFor="ac-ch-json">
                富媒体与案例结构化 JSON（media / goodExample / badExample / cases）
              </label>
              <textarea
                id="ac-ch-json"
                className="ac-textarea is-mono"
                style={{ minHeight: 320 }}
                value={jsonText}
                onChange={(e) => setJsonText(e.target.value)}
              />
            </div>
          )}
        </div>

        <div className="ac-modal-foot">
          <button type="button" className="ac-btn" onClick={onClose} disabled={saving}>
            取消
          </button>
          <button type="submit" className="ac-btn ac-btn-accent" disabled={saving}>
            <Save size={14} aria-hidden />
            <span>{saving ? '保存中…' : '保存章节'}</span>
          </button>
        </div>
      </form>
    </div>
  )
}
