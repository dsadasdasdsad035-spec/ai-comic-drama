import React, { useCallback, useEffect, useRef, useState } from 'react'
import {
  AlertTriangle,
  Bold,
  Code2,
  Columns2,
  Eye,
  Film,
  Heading2,
  Heading3,
  Image as ImageIcon,
  Italic,
  List,
  ListOrdered,
  Loader2,
  Minus,
  Music,
  Paperclip,
  PenLine,
  Quote,
  Save,
  Upload,
  X,
} from 'lucide-react'
import { uploadAcademyMediaApi } from './academyApi'
import type {
  AcademyChapter,
  AcademyCourseSummary,
  AcademyUploadedMedia,
  AdminChapterPayload,
  AdminCoursePayload,
} from './academyTypes'
import { AcademyLightbox, AcademyMarkdown, type LightboxImage } from './AcademyRichMarkdown'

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
   3. 极简章节新建 / 编辑弹窗（仅保留标题 + 富媒体 Markdown 编辑器）
   ========================================================================== */

type EditorViewMode = 'edit' | 'split' | 'preview'
type MarkdownToolAction = 'h2' | 'h3' | 'bold' | 'italic' | 'ul' | 'ol' | 'quote' | 'code' | 'hr'

export interface ChapterEditorModalProps {
  open: boolean
  mode: 'create' | 'edit'
  initial?: AcademyChapter | null
  saving: boolean
  onClose: () => void
  onSubmit: (payload: AdminChapterPayload) => Promise<void>
}

function sanitizeMarkdownLabel(name: string): string {
  return (
    name
      .replace(/[\r\n]+/g, ' ')
      .replace(/\[/g, '(')
      .replace(/\]/g, ')')
      .trim() || '文件'
  )
}

function formatUploadedMarkdown(uploaded: AcademyUploadedMedia): string {
  const safeName = sanitizeMarkdownLabel(uploaded.name)
  if (uploaded.kind === 'image') return `![${safeName}](${uploaded.url})`
  if (uploaded.kind === 'audio') return `[audio:${safeName}](${uploaded.url})`
  if (uploaded.kind === 'video') return `[video:${safeName}](${uploaded.url})`
  return `[file:${safeName}](${uploaded.url})`
}

export const ChapterEditorModal: React.FC<ChapterEditorModalProps> = ({
  open,
  mode,
  initial,
  saving,
  onClose,
  onSubmit,
}) => {
  const [title, setTitle] = useState('')
  const [contentMd, setContentMd] = useState('')
  const [viewMode, setViewMode] = useState<EditorViewMode>('edit')
  const [uploadingInfo, setUploadingInfo] = useState<string | null>(null)
  const [isDragActive, setIsDragActive] = useState(false)
  const [previewLightbox, setPreviewLightbox] = useState<LightboxImage | null>(null)
  const [error, setError] = useState<string | null>(null)

  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const selectionRef = useRef<{ start: number; end: number }>({ start: 0, end: 0 })
  const dragDepthRef = useRef(0)

  const imageInputRef = useRef<HTMLInputElement>(null)
  const audioInputRef = useRef<HTMLInputElement>(null)
  const videoInputRef = useRef<HTMLInputElement>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (!open) return
    const nextContent = initial?.contentMd ?? ''
    setTitle(initial?.title ?? '')
    setContentMd(nextContent)
    setViewMode('edit')
    setUploadingInfo(null)
    setIsDragActive(false)
    setPreviewLightbox(null)
    setError(null)
    selectionRef.current = { start: nextContent.length, end: nextContent.length }
    dragDepthRef.current = 0
  }, [open, initial])

  useEffect(() => {
    if (!open) return
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !saving && !uploadingInfo && !previewLightbox) {
        onClose()
      }
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [open, saving, uploadingInfo, previewLightbox, onClose])

  const captureSelection = useCallback(() => {
    const el = textareaRef.current
    if (!el) return
    selectionRef.current = {
      start: el.selectionStart ?? contentMd.length,
      end: el.selectionEnd ?? contentMd.length,
    }
  }, [contentMd.length])

  const focusAndSelect = useCallback((start: number, end: number) => {
    selectionRef.current = { start, end }
    window.requestAnimationFrame(() => {
      const el = textareaRef.current
      if (!el) return
      el.focus()
      el.setSelectionRange(start, end)
    })
  }, [])

  const insertSnippetAtCursor = useCallback(
    (snippet: string, ensureOwnBlock = false) => {
      setContentMd((prev) => {
        const el = textareaRef.current
        const rawStart = el ? el.selectionStart : selectionRef.current.start
        const rawEnd = el ? el.selectionEnd : selectionRef.current.end
        const start = Math.max(0, Math.min(rawStart, prev.length))
        const end = Math.max(start, Math.min(rawEnd, prev.length))

        const before = prev.slice(0, start)
        const after = prev.slice(end)

        let prefix = ''
        let suffix = ''
        if (ensureOwnBlock) {
          if (before.length > 0 && !before.endsWith('\n')) prefix = '\n\n'
          else if (before.endsWith('\n') && !before.endsWith('\n\n')) prefix = '\n'

          if (after.length > 0 && !after.startsWith('\n')) suffix = '\n\n'
          else if (after.startsWith('\n') && !after.startsWith('\n\n')) suffix = '\n'
        }

        const inserted = `${prefix}${snippet}${suffix}`
        const nextText = `${before}${inserted}${after}`
        const caretPos = before.length + inserted.length
        focusAndSelect(caretPos, caretPos)
        return nextText
      })
    },
    [focusAndSelect],
  )

  const applyMarkdownTool = useCallback(
    (action: MarkdownToolAction) => {
      if (viewMode === 'preview') {
        setViewMode('edit')
      }

      const current = contentMd
      const el = textareaRef.current
      const rawStart = el ? el.selectionStart : selectionRef.current.start
      const rawEnd = el ? el.selectionEnd : selectionRef.current.end
      const start = Math.max(0, Math.min(rawStart, current.length))
      const end = Math.max(start, Math.min(rawEnd, current.length))
      const selected = current.slice(start, end)
      const before = current.slice(0, start)
      const after = current.slice(end)

      const wrapInline = (marker: string, placeholder: string) => {
        const inner = selected || placeholder
        const next = `${before}${marker}${inner}${marker}${after}`
        const selStart = before.length + marker.length
        const selEnd = selStart + inner.length
        setContentMd(next)
        focusAndSelect(selStart, selEnd)
      }

      const prefixLines = (prefixForLine: (idx: number) => string, placeholder: string) => {
        if (selected) {
          const lines = selected.split('\n')
          const transformed = lines.map((line, i) => `${prefixForLine(i)}${line}`).join('\n')
          const needsLeadingNl = before.length > 0 && !before.endsWith('\n')
          const lead = needsLeadingNl ? '\n' : ''
          const next = `${before}${lead}${transformed}${after}`
          const selStart = before.length + lead.length
          const selEnd = selStart + transformed.length
          setContentMd(next)
          focusAndSelect(selStart, selEnd)
          return
        }

        const linePrefix = prefixForLine(0)
        const needsLeadingNl = before.length > 0 && !before.endsWith('\n')
        const lead = needsLeadingNl ? '\n' : ''
        const next = `${before}${lead}${linePrefix}${placeholder}${after}`
        const selStart = before.length + lead.length + linePrefix.length
        const selEnd = selStart + placeholder.length
        setContentMd(next)
        focusAndSelect(selStart, selEnd)
      }

      switch (action) {
        case 'h2':
          prefixLines(() => '## ', '二级小节标题')
          break
        case 'h3':
          prefixLines(() => '### ', '三级小标题')
          break
        case 'bold':
          wrapInline('**', '加粗文字')
          break
        case 'italic':
          wrapInline('*', '斜体文字')
          break
        case 'ul':
          prefixLines(() => '- ', '列表项')
          break
        case 'ol':
          prefixLines((i) => `${i + 1}. `, '有序列表项')
          break
        case 'quote':
          prefixLines(() => '> ', '重点引用说明')
          break
        case 'code': {
          const inner = selected || '在此输入代码或提示词模板'
          const lead = before.length > 0 && !before.endsWith('\n') ? '\n\n' : ''
          const trail = after.length > 0 && !after.startsWith('\n') ? '\n\n' : ''
          const openFence = '```\n'
          const closeFence = '\n```'
          const next = `${before}${lead}${openFence}${inner}${closeFence}${trail}${after}`
          const selStart = before.length + lead.length + openFence.length
          const selEnd = selStart + inner.length
          setContentMd(next)
          focusAndSelect(selStart, selEnd)
          break
        }
        case 'hr': {
          insertSnippetAtCursor('---', true)
          break
        }
      }
    },
    [contentMd, viewMode, focusAndSelect, insertSnippetAtCursor],
  )

  const handleUploadFiles = useCallback(
    async (files: File[]) => {
      const validFiles = files.filter((f) => f && f.size >= 0)
      if (validFiles.length === 0) return

      setError(null)
      const insertedSnippets: string[] = []

      try {
        for (let i = 0; i < validFiles.length; i++) {
          const file = validFiles[i]
          const progressLabel =
            validFiles.length > 1
              ? `正在上传 (${i + 1}/${validFiles.length})：${file.name}`
              : `正在上传：${file.name}`
          setUploadingInfo(progressLabel)
          const uploaded = await uploadAcademyMediaApi(file)
          insertedSnippets.push(formatUploadedMarkdown(uploaded))
        }

        if (insertedSnippets.length > 0) {
          insertSnippetAtCursor(insertedSnippets.join('\n\n'), true)
        }
      } catch (err) {
        setError(err instanceof Error ? err.message : '文件上传失败，请重试')
      } finally {
        setUploadingInfo(null)
      }
    },
    [insertSnippetAtCursor],
  )

  const handleFileInputChange = useCallback(
    (e: React.ChangeEvent<HTMLInputElement>) => {
      const files = Array.from(e.target.files ?? [])
      e.target.value = ''
      if (files.length > 0) {
        void handleUploadFiles(files)
      }
    },
    [handleUploadFiles],
  )

  const handleEditorPaste = useCallback(
    (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
      const items = Array.from(e.clipboardData?.items ?? [])
      const imageFiles: File[] = []
      for (const item of items) {
        if (item.kind === 'file' && item.type.startsWith('image/')) {
          const file = item.getAsFile()
          if (file) imageFiles.push(file)
        }
      }
      if (imageFiles.length === 0) return

      e.preventDefault()
      captureSelection()
      void handleUploadFiles(imageFiles)
    },
    [captureSelection, handleUploadFiles],
  )

  const handleDragEnter = useCallback((e: React.DragEvent<HTMLDivElement>) => {
    if (!e.dataTransfer?.types?.includes('Files')) return
    e.preventDefault()
    e.stopPropagation()
    dragDepthRef.current += 1
    setIsDragActive(true)
  }, [])

  const handleDragOver = useCallback((e: React.DragEvent<HTMLDivElement>) => {
    if (!e.dataTransfer?.types?.includes('Files')) return
    e.preventDefault()
    e.stopPropagation()
    e.dataTransfer.dropEffect = 'copy'
  }, [])

  const handleDragLeave = useCallback((e: React.DragEvent<HTMLDivElement>) => {
    if (!e.dataTransfer?.types?.includes('Files')) return
    e.preventDefault()
    e.stopPropagation()
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1)
    if (dragDepthRef.current === 0) {
      setIsDragActive(false)
    }
  }, [])

  const handleDrop = useCallback(
    (e: React.DragEvent<HTMLDivElement>) => {
      e.preventDefault()
      e.stopPropagation()
      dragDepthRef.current = 0
      setIsDragActive(false)
      const files = Array.from(e.dataTransfer?.files ?? [])
      if (files.length > 0) {
        captureSelection()
        void handleUploadFiles(files)
      }
    },
    [captureSelection, handleUploadFiles],
  )

  if (!open) return null

  const isBusy = saving || Boolean(uploadingInfo)

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!title.trim()) {
      setError('请填写章节标题')
      return
    }
    if (uploadingInfo) {
      setError('文件正在上传中，请稍候完成后再保存')
      return
    }

    setError(null)
    try {
      await onSubmit({
        title: title.trim(),
        content_md: contentMd,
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
        if (!isBusy) onClose()
      }}
    >
      <form
        className="ac-modal is-editor"
        onClick={(e) => e.stopPropagation()}
        onSubmit={(e) => void handleSubmit(e)}
      >
        <div className="ac-modal-head">
          <h3 id="ac-chapter-modal-title" className="ac-modal-title">
            {mode === 'create' ? '新增章节' : `编辑章节 · ${initial?.title || ''}`}
          </h3>
          <button
            type="button"
            className="ac-btn ac-btn-ghost ac-btn-sm"
            onClick={onClose}
            disabled={isBusy}
            aria-label="关闭"
          >
            <X size={15} aria-hidden />
          </button>
        </div>

        <div className="ac-modal-body ac-editor-modal-body">
          {error && <div className="ac-form-error">{error}</div>}

          <div className="ac-field">
            <label className="ac-label" htmlFor="ac-ch-title">
              章节标题 *
            </label>
            <input
              id="ac-ch-title"
              className="ac-input"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="输入章节标题，例如：第 1 章 · 角色与场景一致性实战"
              required
            />
          </div>

          <div className="ac-field ac-editor-field">
            <div className="ac-editor-label-row">
              <label className="ac-label" htmlFor="ac-ch-md">
                详情内容（Markdown · 支持富媒体上传）
              </label>
              <span className="ac-editor-hint">
                使用 <code className="ac-inline-code">## 小节名</code> 自动生成左侧小节目录
              </span>
            </div>

            <div
              className={`ac-editor-shell ${isDragActive ? 'is-dragging' : ''}`}
              onDragEnter={handleDragEnter}
              onDragOver={handleDragOver}
              onDragLeave={handleDragLeave}
              onDrop={handleDrop}
              data-academy-md-editor
            >
              {/* 顶部工具栏：Markdown 快捷格式 + 编辑/分栏/预览切换 */}
              <div className="ac-editor-toolbar">
                <div className="ac-editor-tool-group" role="toolbar" aria-label="Markdown 格式工具">
                  <button
                    type="button"
                    className="ac-editor-tool-btn"
                    title="二级标题 (## )"
                    aria-label="二级标题"
                    disabled={Boolean(uploadingInfo)}
                    onClick={() => applyMarkdownTool('h2')}
                  >
                    <Heading2 size={14} aria-hidden />
                  </button>
                  <button
                    type="button"
                    className="ac-editor-tool-btn"
                    title="三级标题 (### )"
                    aria-label="三级标题"
                    disabled={Boolean(uploadingInfo)}
                    onClick={() => applyMarkdownTool('h3')}
                  >
                    <Heading3 size={14} aria-hidden />
                  </button>
                  <span className="ac-editor-divider" aria-hidden="true" />
                  <button
                    type="button"
                    className="ac-editor-tool-btn"
                    title="加粗 (**文字**)"
                    aria-label="加粗"
                    disabled={Boolean(uploadingInfo)}
                    onClick={() => applyMarkdownTool('bold')}
                  >
                    <Bold size={14} aria-hidden />
                  </button>
                  <button
                    type="button"
                    className="ac-editor-tool-btn"
                    title="斜体 (*文字*)"
                    aria-label="斜体"
                    disabled={Boolean(uploadingInfo)}
                    onClick={() => applyMarkdownTool('italic')}
                  >
                    <Italic size={14} aria-hidden />
                  </button>
                  <span className="ac-editor-divider" aria-hidden="true" />
                  <button
                    type="button"
                    className="ac-editor-tool-btn"
                    title="无序列表 (- )"
                    aria-label="无序列表"
                    disabled={Boolean(uploadingInfo)}
                    onClick={() => applyMarkdownTool('ul')}
                  >
                    <List size={14} aria-hidden />
                  </button>
                  <button
                    type="button"
                    className="ac-editor-tool-btn"
                    title="有序列表 (1. )"
                    aria-label="有序列表"
                    disabled={Boolean(uploadingInfo)}
                    onClick={() => applyMarkdownTool('ol')}
                  >
                    <ListOrdered size={14} aria-hidden />
                  </button>
                  <button
                    type="button"
                    className="ac-editor-tool-btn"
                    title="引用 (> )"
                    aria-label="引用"
                    disabled={Boolean(uploadingInfo)}
                    onClick={() => applyMarkdownTool('quote')}
                  >
                    <Quote size={14} aria-hidden />
                  </button>
                  <button
                    type="button"
                    className="ac-editor-tool-btn"
                    title="代码块 (```)"
                    aria-label="代码块"
                    disabled={Boolean(uploadingInfo)}
                    onClick={() => applyMarkdownTool('code')}
                  >
                    <Code2 size={14} aria-hidden />
                  </button>
                  <button
                    type="button"
                    className="ac-editor-tool-btn"
                    title="分割线 (---)"
                    aria-label="分割线"
                    disabled={Boolean(uploadingInfo)}
                    onClick={() => applyMarkdownTool('hr')}
                  >
                    <Minus size={14} aria-hidden />
                  </button>
                </div>

                <div className="ac-editor-mode-tabs" role="tablist" aria-label="编辑与预览视图">
                  <button
                    type="button"
                    role="tab"
                    aria-selected={viewMode === 'edit'}
                    className={`ac-editor-mode-btn ${viewMode === 'edit' ? 'is-active' : ''}`}
                    onClick={() => setViewMode('edit')}
                  >
                    <PenLine size={12} aria-hidden />
                    <span>编辑</span>
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={viewMode === 'split'}
                    className={`ac-editor-mode-btn ${viewMode === 'split' ? 'is-active' : ''}`}
                    onClick={() => setViewMode('split')}
                  >
                    <Columns2 size={12} aria-hidden />
                    <span>分栏</span>
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={viewMode === 'preview'}
                    className={`ac-editor-mode-btn ${viewMode === 'preview' ? 'is-active' : ''}`}
                    onClick={() => setViewMode('preview')}
                  >
                    <Eye size={12} aria-hidden />
                    <span>预览</span>
                  </button>
                </div>
              </div>

              {/* 富媒体一键上传条 */}
              <div className="ac-editor-upload-bar">
                <div className="ac-editor-upload-btns">
                  <button
                    type="button"
                    className="ac-editor-upload-btn"
                    disabled={Boolean(uploadingInfo)}
                    data-academy-upload-image
                    onClick={() => {
                      captureSelection()
                      imageInputRef.current?.click()
                    }}
                  >
                    <ImageIcon size={13} aria-hidden />
                    <span>上传图片</span>
                  </button>
                  <button
                    type="button"
                    className="ac-editor-upload-btn"
                    disabled={Boolean(uploadingInfo)}
                    data-academy-upload-audio
                    onClick={() => {
                      captureSelection()
                      audioInputRef.current?.click()
                    }}
                  >
                    <Music size={13} aria-hidden />
                    <span>上传音频</span>
                  </button>
                  <button
                    type="button"
                    className="ac-editor-upload-btn"
                    disabled={Boolean(uploadingInfo)}
                    data-academy-upload-video
                    onClick={() => {
                      captureSelection()
                      videoInputRef.current?.click()
                    }}
                  >
                    <Film size={13} aria-hidden />
                    <span>上传视频</span>
                  </button>
                  <button
                    type="button"
                    className="ac-editor-upload-btn"
                    disabled={Boolean(uploadingInfo)}
                    data-academy-upload-file
                    onClick={() => {
                      captureSelection()
                      fileInputRef.current?.click()
                    }}
                  >
                    <Paperclip size={13} aria-hidden />
                    <span>上传文件</span>
                  </button>
                </div>

                <div className="ac-editor-status" role="status" aria-live="polite">
                  {uploadingInfo ? (
                    <span className="ac-editor-uploading">
                      <Loader2 size={13} aria-hidden className="ac-spin" />
                      <span>{uploadingInfo}</span>
                    </span>
                  ) : (
                    <span className="ac-editor-upload-tip">支持拖拽文件或粘贴图片直接上传</span>
                  )}
                </div>

                {/* 隐藏文件选择器 */}
                <input
                  ref={imageInputRef}
                  type="file"
                  accept="image/*"
                  multiple
                  hidden
                  onChange={handleFileInputChange}
                />
                <input
                  ref={audioInputRef}
                  type="file"
                  accept="audio/*"
                  multiple
                  hidden
                  onChange={handleFileInputChange}
                />
                <input
                  ref={videoInputRef}
                  type="file"
                  accept="video/*"
                  multiple
                  hidden
                  onChange={handleFileInputChange}
                />
                <input
                  ref={fileInputRef}
                  type="file"
                  multiple
                  hidden
                  onChange={handleFileInputChange}
                />
              </div>

              {/* 编辑 / 分栏 / 实时预览工作区 */}
              <div className={`ac-editor-workspace is-${viewMode}`}>
                {viewMode !== 'preview' && (
                  <div className="ac-editor-pane">
                    <textarea
                      ref={textareaRef}
                      id="ac-ch-md"
                      className="ac-editor-textarea"
                      value={contentMd}
                      onChange={(e) => {
                        setContentMd(e.target.value)
                        selectionRef.current = {
                          start: e.target.selectionStart,
                          end: e.target.selectionEnd,
                        }
                      }}
                      onSelect={captureSelection}
                      onKeyUp={captureSelection}
                      onClick={captureSelection}
                      onPaste={handleEditorPaste}
                      placeholder={
                        '使用 Markdown 撰写课程详情…\n\n## 1.1 小节标题\n正文内容，支持点击上方按钮、拖拽文件或粘贴图片直接插入图片 / 音频 / 视频 / 附件。'
                      }
                    />
                  </div>
                )}

                {viewMode !== 'edit' && (
                  <div className="ac-editor-preview" data-academy-md-preview>
                    {contentMd.trim() ? (
                      <AcademyMarkdown content={contentMd} onZoomImage={setPreviewLightbox} />
                    ) : (
                      <div className="ac-editor-preview-empty">
                        <span>暂无内容，在左侧输入 Markdown 或上传素材即可实时预览效果</span>
                      </div>
                    )}
                  </div>
                )}

                {isDragActive && (
                  <div className="ac-editor-drop-overlay" aria-hidden="true">
                    <Upload size={24} aria-hidden className="ac-icon-accent" />
                    <span>释放文件即可上传并自动插入到光标位置</span>
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>

        <div className="ac-modal-foot">
          <button type="button" className="ac-btn" onClick={onClose} disabled={isBusy}>
            取消
          </button>
          <button type="submit" className="ac-btn ac-btn-accent" disabled={isBusy}>
            <Save size={14} aria-hidden />
            <span>{saving ? '保存中…' : '保存章节'}</span>
          </button>
        </div>
      </form>

      {previewLightbox && (
        <AcademyLightbox image={previewLightbox} onClose={() => setPreviewLightbox(null)} />
      )}
    </div>
  )
}
