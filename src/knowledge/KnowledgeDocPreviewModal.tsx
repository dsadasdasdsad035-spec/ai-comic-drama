import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import ReactMarkdown, { type Components } from 'react-markdown'
import remarkGfm from 'remark-gfm'
import {
  AlertCircle,
  Check,
  Code2,
  Copy,
  Eye,
  File,
  FileCode2,
  FileSpreadsheet,
  FileText,
  FileType,
  Info,
  Pencil,
  RefreshCw,
  Save,
  X,
} from 'lucide-react'
import {
  getKnowledgeDocApi,
  KnowledgeDocApiError,
  resolveKnowledgeDocIds,
  updateKnowledgeDocApi,
  type KnowledgeDocDetail,
  type KnowledgeDocListItem,
} from './knowledgeApi'

export interface KnowledgeDocPreviewModalProps {
  open: boolean
  slug: string
  kbName?: string
  doc: KnowledgeDocListItem | null
  onClose: () => void
  onSaved?: (updated: KnowledgeDocDetail) => void | Promise<void>
  toast?: (message: string) => void
}

type ModalMode = 'preview' | 'edit'
type PreviewViewKind = 'rendered' | 'source'
type PendingGuard = null | 'close' | 'cancelEdit'

const MD_EXTS = new Set(['md', 'markdown', 'mdx'])
const JSON_EXTS = new Set(['json', 'jsonl'])
const WORD_EXTS = new Set(['docx', 'doc'])
const EXCEL_EXTS = new Set(['xlsx', 'xls'])
const EXTRACTED_SOURCE_EXTS = new Set(['pdf', 'docx', 'xlsx', 'xls'])

function extractExt(title?: string, location?: string): string {
  const fromTitle = String(title || '').trim().match(/\.([a-zA-Z0-9]{1,8})$/)?.[1]
  if (fromTitle) return fromTitle.toLowerCase()
  const cleanedLoc = String(location || '')
    .trim()
    .replace(/-[0-9a-f-]{8,}\.json$/i, '')
    .replace(/-[0-9a-f]{6,}$/i, '')
  const fromLoc = cleanedLoc.match(/\.([a-zA-Z0-9]{1,8})$/)?.[1]
  if (fromLoc) return fromLoc.toLowerCase()
  return ''
}

function getExtBadgeInfo(ext: string): { cls: string; kind: 'pdf' | 'word' | 'excel' | 'md' | 'txt' | 'other' } {
  if (ext === 'pdf') return { cls: 'is-pdf', kind: 'pdf' }
  if (WORD_EXTS.has(ext)) return { cls: 'is-word', kind: 'word' }
  if (EXCEL_EXTS.has(ext)) return { cls: 'is-excel', kind: 'excel' }
  if (MD_EXTS.has(ext)) return { cls: 'is-md', kind: 'md' }
  if (ext === 'txt') return { cls: 'is-txt', kind: 'txt' }
  return { cls: '', kind: 'other' }
}

function renderBadgeIcon(kind: 'pdf' | 'word' | 'excel' | 'md' | 'txt' | 'other') {
  switch (kind) {
    case 'pdf':
      return <FileText size={11} className="kb-ext-badge-icon" aria-hidden="true" />
    case 'word':
      return <FileType size={11} className="kb-ext-badge-icon" aria-hidden="true" />
    case 'excel':
      return <FileSpreadsheet size={11} className="kb-ext-badge-icon" aria-hidden="true" />
    case 'md':
      return <FileCode2 size={11} className="kb-ext-badge-icon" aria-hidden="true" />
    case 'txt':
      return <FileText size={11} className="kb-ext-badge-icon" aria-hidden="true" />
    default:
      return <File size={11} className="kb-ext-badge-icon" aria-hidden="true" />
  }
}

function hasMarkdownTable(content: string): boolean {
  return /^\s*\|.+\|\r?\n\s*\|[\s:|-]+\|/m.test(content)
}

function tryFormatJson(content: string): { valid: boolean; formatted: string } {
  const trimmed = content.trim()
  if (!trimmed || (trimmed[0] !== '{' && trimmed[0] !== '[')) {
    return { valid: false, formatted: content }
  }
  try {
    const parsed = JSON.parse(trimmed)
    return { valid: true, formatted: JSON.stringify(parsed, null, 2) }
  } catch {
    return { valid: false, formatted: content }
  }
}

function looksLikeMarkdown(content: string): boolean {
  if (!content.trim()) return false
  let score = 0
  if (/^#{1,6}\s+\S/m.test(content)) score += 2
  if (/```[\s\S]*?```/.test(content)) score += 2
  if (hasMarkdownTable(content)) score += 2
  if (/^>\s+\S/m.test(content)) score += 1
  if (/^\s*[-*+]\s+\S/m.test(content)) score += 1
  if (/^\s*\d+\.\s+\S/m.test(content)) score += 1
  if (/\*\*[^*\n]+\*\*/.test(content)) score += 1
  if (/\[[^\]\n]+\]\(https?:\/\/[^)\s]+\)/.test(content)) score += 1
  return score >= 2
}

function formatByteSize(bytes?: number): string {
  if (bytes == null || !Number.isFinite(bytes) || bytes < 0) return ''
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(bytes < 10 * 1024 ? 1 : 0)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`
}

function formatUpdatedAt(raw?: string): string {
  if (!raw) return ''
  const d = new Date(raw)
  if (Number.isNaN(d.getTime())) return raw
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  const hh = String(d.getHours()).padStart(2, '0')
  const mm = String(d.getMinutes()).padStart(2, '0')
  return `${y}-${m}-${day} ${hh}:${mm}`
}

function isSafeHref(href?: string): boolean {
  if (!href) return false
  const normalized = href.trim().toLowerCase()
  if (
    normalized.startsWith('javascript:') ||
    normalized.startsWith('vbscript:') ||
    normalized.startsWith('data:')
  ) {
    return false
  }
  return true
}

async function copyTextToClipboard(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text)
      return true
    }
  } catch {
    /* 降级到隐藏 textarea 复制 */
  }
  try {
    const el = document.createElement('textarea')
    el.value = text
    el.setAttribute('readonly', '')
    el.style.position = 'fixed'
    el.style.opacity = '0'
    document.body.appendChild(el)
    el.select()
    const ok = document.execCommand('copy')
    document.body.removeChild(el)
    return ok
  } catch {
    return false
  }
}

const markdownComponents: Components = {
  a: ({ href, children, ...rest }) => {
    if (!isSafeHref(href)) {
      return <span className="kb-md-unsafe-link">{children}</span>
    }
    return (
      <a href={href} target="_blank" rel="noopener noreferrer" {...rest}>
        {children}
      </a>
    )
  },
  table: ({ children, ...rest }) => (
    <div className="kb-md-table-wrap">
      <table className="kb-md-table" {...rest}>
        {children}
      </table>
    </div>
  ),
  pre: ({ children, ...rest }) => (
    <pre className="kb-md-pre" {...rest}>
      {children}
    </pre>
  ),
  code: ({ className, children, ...rest }) => {
    const isBlock = Boolean(className && /language-/.test(className))
    return (
      <code
        className={[isBlock ? 'kb-md-code-block' : 'kb-md-inline-code', className]
          .filter(Boolean)
          .join(' ')}
        {...rest}
      >
        {children}
      </code>
    )
  },
}

export default function KnowledgeDocPreviewModal({
  open,
  slug,
  kbName,
  doc,
  onClose,
  onSaved,
  toast,
}: KnowledgeDocPreviewModalProps) {
  const [loading, setLoading] = useState(false)
  const [loadError, setLoadError] = useState('')
  const [detail, setDetail] = useState<KnowledgeDocDetail | null>(null)
  const [activeDocId, setActiveDocId] = useState('')

  const [mode, setMode] = useState<ModalMode>('preview')
  const [previewView, setPreviewView] = useState<PreviewViewKind>('rendered')
  const [prettyJson, setPrettyJson] = useState(true)

  const [draftContent, setDraftContent] = useState('')
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState('')
  const [saveSuccessHint, setSaveSuccessHint] = useState('')
  const [copied, setCopied] = useState(false)
  const [pendingGuard, setPendingGuard] = useState<PendingGuard>(null)

  const editorRef = useRef<HTMLTextAreaElement | null>(null)
  const copyTimerRef = useRef<number | null>(null)
  const saveHintTimerRef = useRef<number | null>(null)
  const reqSeqRef = useRef(0)

  const savedContent = detail?.content ?? ''
  const isDirty = mode === 'edit' && draftContent !== savedContent

  const loadDocument = useCallback(async () => {
    if (!open || !doc || !slug) return
    const seq = ++reqSeqRef.current
    const { primaryId, fallbackId } = resolveKnowledgeDocIds(doc)

    setLoading(true)
    setLoadError('')
    setSaveError('')
    setPendingGuard(null)

    try {
      let fetched: KnowledgeDocDetail
      let resolvedId = primaryId
      try {
        fetched = await getKnowledgeDocApi(slug, primaryId)
      } catch (err) {
        if (
          err instanceof KnowledgeDocApiError &&
          err.status === 404 &&
          fallbackId &&
          fallbackId !== primaryId
        ) {
          fetched = await getKnowledgeDocApi(slug, fallbackId)
          resolvedId = fallbackId
        } else {
          throw err
        }
      }

      if (seq !== reqSeqRef.current) return
      const merged: KnowledgeDocDetail = {
        ...fetched,
        id: fetched.id || resolvedId,
        title: fetched.title || doc.title || resolvedId,
        location: fetched.location || doc.location,
        wordCount: fetched.wordCount ?? doc.wordCount,
        size: fetched.size ?? doc.size,
        updatedAt: fetched.updatedAt ?? doc.updatedAt,
      }
      setDetail(merged)
      setActiveDocId(merged.id || resolvedId)
      setDraftContent(merged.content)
    } catch (err) {
      if (seq !== reqSeqRef.current) return
      setDetail(null)
      setLoadError((err as Error).message || '读取文档失败，请稍后重试')
    } finally {
      if (seq === reqSeqRef.current) {
        setLoading(false)
      }
    }
  }, [open, doc, slug])

  useEffect(() => {
    if (!open || !doc) {
      setDetail(null)
      setLoadError('')
      setSaveError('')
      setSaveSuccessHint('')
      setPendingGuard(null)
      setMode('preview')
      setPreviewView('rendered')
      setPrettyJson(true)
      setCopied(false)
      return
    }
    setMode('preview')
    setPreviewView('rendered')
    setPrettyJson(true)
    setSaveSuccessHint('')
    void loadDocument()
  }, [open, doc, loadDocument])

  useEffect(() => {
    return () => {
      if (copyTimerRef.current) window.clearTimeout(copyTimerRef.current)
      if (saveHintTimerRef.current) window.clearTimeout(saveHintTimerRef.current)
    }
  }, [])

  useEffect(() => {
    if (open && mode === 'edit' && !loading) {
      editorRef.current?.focus()
    }
  }, [open, mode, loading])

  const displayTitle = detail?.title || doc?.title || doc?.location || '未命名文档'
  const displayLocation = detail?.location || doc?.location || ''
  const docExt = useMemo(
    () => extractExt(displayTitle, displayLocation),
    [displayTitle, displayLocation],
  )

  const isExtractedSourceDoc = EXTRACTED_SOURCE_EXTS.has(docExt)
  const isExcelDoc = EXCEL_EXTS.has(docExt)
  const isWordDoc = WORD_EXTS.has(docExt)

  const jsonInfo = useMemo(() => tryFormatJson(savedContent), [savedContent])
  const isJsonDoc = useMemo(
    () => JSON_EXTS.has(docExt) || (jsonInfo.valid && !MD_EXTS.has(docExt) && !isExtractedSourceDoc),
    [docExt, jsonInfo.valid, isExtractedSourceDoc],
  )
  const isMarkdownDoc = useMemo(() => {
    if (MD_EXTS.has(docExt)) return true
    const mime = String(detail?.mimeType || '').toLowerCase()
    if (mime.includes('markdown')) return true
    if (isJsonDoc) return false
    if (isExcelDoc && hasMarkdownTable(savedContent)) return true
    return looksLikeMarkdown(savedContent)
  }, [docExt, detail?.mimeType, isJsonDoc, isExcelDoc, savedContent])

  const computedBytes = useMemo(() => {
    if (detail?.size != null) return detail.size
    const currentText = mode === 'edit' ? draftContent : savedContent
    if (!currentText) return undefined
    try {
      return new TextEncoder().encode(currentText).length
    } catch {
      return currentText.length
    }
  }, [detail?.size, mode, draftContent, savedContent])

  const editorStats = useMemo(() => {
    const chars = draftContent.length
    const lines = draftContent ? draftContent.split(/\r?\n/).length : 0
    return { chars, lines }
  }, [draftContent])

  const requestClose = useCallback(() => {
    if (saving) return
    if (isDirty) {
      setPendingGuard('close')
      return
    }
    onClose()
  }, [saving, isDirty, onClose])

  const switchToEdit = useCallback(() => {
    if (loading || loadError || !detail) return
    setPendingGuard(null)
    setSaveError('')
    setSaveSuccessHint('')
    setDraftContent(detail.content)
    setMode('edit')
  }, [loading, loadError, detail])

  const requestSwitchToPreview = useCallback(() => {
    if (saving) return
    if (isDirty) {
      setPendingGuard('cancelEdit')
      return
    }
    setPendingGuard(null)
    setSaveError('')
    setDraftContent(savedContent)
    setMode('preview')
  }, [saving, isDirty, savedContent])

  const handleSave = useCallback(async () => {
    if (saving || !slug || !detail) return
    const targetId = activeDocId || detail.id || detail.location || doc?.location || ''
    if (!targetId) {
      setSaveError('缺少文档标识，无法保存')
      return
    }
    setSaving(true)
    setSaveError('')
    setPendingGuard(null)
    try {
      const updated = await updateKnowledgeDocApi(slug, targetId, {
        content: draftContent,
        title: detail.title || doc?.title,
      })
      const nextDetail: KnowledgeDocDetail = {
        ...detail,
        ...updated,
        id: updated.id || targetId,
        title: updated.title || detail.title,
        content: updated.content ?? draftContent,
        updatedAt: updated.updatedAt || new Date().toISOString(),
      }
      setDetail(nextDetail)
      setActiveDocId(nextDetail.id)
      setDraftContent(nextDetail.content)
      setMode('preview')
      setSaveSuccessHint('已保存并重建索引')
      if (saveHintTimerRef.current) window.clearTimeout(saveHintTimerRef.current)
      saveHintTimerRef.current = window.setTimeout(() => setSaveSuccessHint(''), 3200)
      toast?.(`已保存并重建索引：${nextDetail.title}`)
      await onSaved?.(nextDetail)
    } catch (err) {
      setSaveError((err as Error).message || '保存文档失败，请重试')
    } finally {
      setSaving(false)
    }
  }, [saving, slug, detail, activeDocId, doc?.location, doc?.title, draftContent, toast, onSaved])

  const handleCopyAll = useCallback(async () => {
    const text = mode === 'edit' ? draftContent : savedContent
    const ok = await copyTextToClipboard(text)
    if (!ok) {
      toast?.('复制失败，请手动全选复制')
      return
    }
    setCopied(true)
    if (copyTimerRef.current) window.clearTimeout(copyTimerRef.current)
    copyTimerRef.current = window.setTimeout(() => setCopied(false), 2000)
  }, [mode, draftContent, savedContent, toast])

  // 全局 Esc 关闭与编辑态 Ctrl/Cmd+S 快捷键
  useEffect(() => {
    if (!open) return
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        if (pendingGuard) {
          setPendingGuard(null)
          return
        }
        requestClose()
        return
      }
      if (mode === 'edit' && (e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
        e.preventDefault()
        e.stopPropagation()
        if (!saving && isDirty) {
          void handleSave()
        }
      }
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [open, mode, saving, isDirty, pendingGuard, requestClose, handleSave])

  if (!open || !doc) return null

  const sizeLabel = formatByteSize(computedBytes)
  const updatedLabel = formatUpdatedAt(detail?.updatedAt)
  const extBadge = getExtBadgeInfo(docExt)

  const previewPlainText =
    isJsonDoc && jsonInfo.valid && prettyJson ? jsonInfo.formatted : savedContent

  return (
    <div
      className="kb-drawer-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label={`文档预览：${displayTitle}`}
      data-knowledge-doc-modal
      onClick={requestClose}
    >
      <div className="kb-drawer" onClick={(e) => e.stopPropagation()}>
        {/* 顶栏 */}
        <header className="kb-drawer-header">
          <div className="kb-drawer-title-col">
            <div className="kb-drawer-title-row">
              <span className={`kb-ext-badge ${extBadge.cls}`} data-doc-ext={docExt || 'doc'}>
                {renderBadgeIcon(extBadge.kind)}
                <span>{(docExt || 'doc').slice(0, 4)}</span>
              </span>
              <h3 className="kb-drawer-title" title={displayTitle}>
                {displayTitle}
              </h3>
              {saveSuccessHint ? (
                <span className="kb-drawer-pill is-ok" role="status">
                  <Check size={12} aria-hidden="true" />
                  {saveSuccessHint}
                </span>
              ) : null}
              {isDirty ? (
                <span className="kb-drawer-pill is-warn" role="status">
                  未保存
                </span>
              ) : null}
            </div>
            <div className="kb-drawer-meta">
              {kbName ? <span>{kbName}</span> : null}
              {sizeLabel ? <span>{sizeLabel}</span> : null}
              {detail?.wordCount ? <span>{detail.wordCount.toLocaleString()} 词</span> : null}
              {updatedLabel ? <span>更新于 {updatedLabel}</span> : null}
            </div>
          </div>

          <div className="kb-drawer-controls">
            {/* 预览 / 编辑模式切换 */}
            <div className="kb-mode-switch" role="tablist" aria-label="文档模式切换">
              <button
                type="button"
                role="tab"
                aria-selected={mode === 'preview'}
                className={`kb-mode-btn ${mode === 'preview' ? 'is-active' : ''}`}
                disabled={saving}
                onClick={requestSwitchToPreview}
                data-doc-mode="preview"
              >
                <Eye size={13} aria-hidden="true" />
                预览
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={mode === 'edit'}
                className={`kb-mode-btn ${mode === 'edit' ? 'is-active' : ''}`}
                disabled={loading || Boolean(loadError) || !detail || detail.editable === false || saving}
                onClick={switchToEdit}
                data-doc-mode="edit"
              >
                <Pencil size={13} aria-hidden="true" />
                编辑
              </button>
            </div>

            <button
              type="button"
              className={`kb-btn-secondary kb-copy-btn ${copied ? 'is-copied' : ''}`}
              disabled={loading || Boolean(loadError) || !detail}
              onClick={() => void handleCopyAll()}
              title="复制全文内容"
              data-doc-copy
            >
              {copied ? <Check size={13} aria-hidden="true" /> : <Copy size={13} aria-hidden="true" />}
              {copied ? '已复制' : '复制全文'}
            </button>

            <button
              type="button"
              className="kb-drawer-close"
              disabled={saving}
              onClick={requestClose}
              title="关闭 (Esc)"
              aria-label="关闭弹窗"
              data-doc-close
            >
              <X size={16} aria-hidden="true" />
            </button>
          </div>
        </header>

        {/* 未保存修改防误关提示条 */}
        {pendingGuard ? (
          <div className="kb-guard-bar" role="alert">
            <span className="kb-guard-text">
              {pendingGuard === 'close'
                ? '当前有未保存的编辑内容，确定放弃修改并关闭吗？'
                : '当前有未保存的编辑内容，确定放弃修改并返回预览吗？'}
            </span>
            <div className="kb-guard-actions">
              <button
                type="button"
                className="kb-btn-secondary"
                onClick={() => setPendingGuard(null)}
              >
                继续编辑
              </button>
              <button
                type="button"
                className="kb-btn-danger-solid"
                onClick={() => {
                  const action = pendingGuard
                  setPendingGuard(null)
                  setSaveError('')
                  setDraftContent(savedContent)
                  if (action === 'close') {
                    onClose()
                  } else {
                    setMode('preview')
                  }
                }}
              >
                {pendingGuard === 'close' ? '放弃并关闭' : '放弃修改'}
              </button>
            </div>
          </div>
        ) : null}

        {/* PDF / Word / Excel 解析索引文本轻提示 */}
        {!loading && !loadError && detail && isExtractedSourceDoc ? (
          <div className="kb-extracted-banner" role="note" data-doc-extracted-banner>
            <Info size={14} className="kb-extracted-banner-icon" aria-hidden="true" />
            <span>当前展示已提取的索引文本，编辑保存将更新知识库检索内容</span>
          </div>
        ) : null}

        {/* 预览子工具栏（Markdown 富文本/源码切换 或 JSON 格式化切换） */}
        {mode === 'preview' && !loading && !loadError && detail && (isMarkdownDoc || (isJsonDoc && jsonInfo.valid)) ? (
          <div className="kb-drawer-subbar">
            <span className="kb-drawer-subbar-label">
              {isMarkdownDoc ? (
                isExcelDoc ? (
                  <>
                    <FileSpreadsheet size={13} aria-hidden="true" />
                    Excel 表格（Markdown 预览）
                  </>
                ) : docExt === 'pdf' ? (
                  <>
                    <FileText size={13} aria-hidden="true" />
                    PDF 索引文本（Markdown 预览）
                  </>
                ) : isWordDoc ? (
                  <>
                    <FileType size={13} aria-hidden="true" />
                    Word 索引文本（Markdown 预览）
                  </>
                ) : (
                  <>
                    <FileText size={13} aria-hidden="true" />
                    Markdown 文档
                  </>
                )
              ) : (
                <>
                  <FileCode2 size={13} aria-hidden="true" />
                  JSON 文档
                </>
              )}
            </span>
            <div className="kb-subbar-toggle">
              {isMarkdownDoc ? (
                <>
                  <button
                    type="button"
                    className={`kb-subbar-btn ${previewView === 'rendered' ? 'is-active' : ''}`}
                    onClick={() => setPreviewView('rendered')}
                  >
                    <Eye size={12} aria-hidden="true" />
                    富文本
                  </button>
                  <button
                    type="button"
                    className={`kb-subbar-btn ${previewView === 'source' ? 'is-active' : ''}`}
                    onClick={() => setPreviewView('source')}
                  >
                    <Code2 size={12} aria-hidden="true" />
                    源码
                  </button>
                </>
              ) : (
                <>
                  <button
                    type="button"
                    className={`kb-subbar-btn ${prettyJson ? 'is-active' : ''}`}
                    onClick={() => setPrettyJson(true)}
                  >
                    美化
                  </button>
                  <button
                    type="button"
                    className={`kb-subbar-btn ${!prettyJson ? 'is-active' : ''}`}
                    onClick={() => setPrettyJson(false)}
                  >
                    原文
                  </button>
                </>
              )}
            </div>
          </div>
        ) : null}

        {/* 主体区域 */}
        <div className={`kb-drawer-body ${mode === 'edit' ? 'is-edit' : 'is-preview'}`}>
          {loading ? (
            <div className="kb-doc-loading" aria-busy="true" aria-label="正在加载文档">
              <div className="kb-doc-loading-head">
                <span className="kb-spinner" aria-hidden="true" />
                <span>正在读取文档内容…</span>
              </div>
              <div className="kb-doc-skeleton-lines">
                <div className="kb-doc-skeleton-line is-title" />
                <div className="kb-doc-skeleton-line" />
                <div className="kb-doc-skeleton-line is-mid" />
                <div className="kb-doc-skeleton-line" />
                <div className="kb-doc-skeleton-line is-short" />
              </div>
            </div>
          ) : loadError ? (
            <div className="kb-doc-error-box" role="alert">
              <div className="kb-doc-error-head">
                <AlertCircle size={18} aria-hidden="true" />
                <span>文档加载失败</span>
              </div>
              <p className="kb-doc-error-msg">{loadError}</p>
              <button
                type="button"
                className="kb-btn-secondary"
                onClick={() => void loadDocument()}
              >
                <RefreshCw size={13} aria-hidden="true" />
                重试
              </button>
            </div>
          ) : mode === 'edit' ? (
            <div className="kb-editor-wrap">
              <textarea
                ref={editorRef}
                className="kb-editor-textarea"
                value={draftContent}
                disabled={saving}
                spellCheck={false}
                placeholder="在此输入或编辑文档内容…"
                aria-label="文档正文编辑框"
                onChange={(e) => setDraftContent(e.target.value)}
                data-doc-editor
              />
            </div>
          ) : !savedContent.trim() ? (
            <div className="kb-doc-empty-box">
              <p className="kb-empty-title">文档暂无文本内容</p>
              <p className="kb-empty-desc">
                该文档目前为空，或暂未提取到可展示的正文。你可以切换到编辑模式补充内容。
              </p>
              {detail?.editable !== false ? (
                <button type="button" className="kb-btn-primary" onClick={switchToEdit}>
                  <Pencil size={13} aria-hidden="true" />
                  开始编辑
                </button>
              ) : null}
            </div>
          ) : isMarkdownDoc && previewView === 'rendered' ? (
            <article className="kb-md-body" data-doc-markdown>
              <ReactMarkdown remarkPlugins={[remarkGfm]} components={markdownComponents}>
                {savedContent}
              </ReactMarkdown>
            </article>
          ) : (
            <pre className="kb-code-pre" data-doc-plaintext>
              <code>{previewPlainText}</code>
            </pre>
          )}
        </div>

        {/* 编辑态底栏 */}
        {mode === 'edit' && !loading && !loadError ? (
          <footer className="kb-drawer-footer">
            {saveError ? (
              <div className="kb-save-error" role="alert">
                <AlertCircle size={14} aria-hidden="true" />
                <span>{saveError}</span>
              </div>
            ) : null}
            <div className="kb-drawer-footer-bar">
              <div className="kb-editor-status">
                <span className="kb-editor-count">
                  {editorStats.chars.toLocaleString()} 字 · {editorStats.lines.toLocaleString()} 行
                </span>
                <span className={`kb-editor-dirty ${isDirty ? 'is-dirty' : ''}`}>
                  {saving ? '正在保存并重建索引…' : isDirty ? '有未保存修改 · ⌘/Ctrl+S 保存' : '内容未修改'}
                </span>
              </div>
              <div className="kb-drawer-footer-actions">
                <button
                  type="button"
                  className="kb-btn-secondary"
                  disabled={saving}
                  onClick={requestSwitchToPreview}
                >
                  取消编辑
                </button>
                <button
                  type="button"
                  className="kb-btn-primary"
                  disabled={saving || !isDirty}
                  onClick={() => void handleSave()}
                  data-doc-save
                >
                  {saving ? (
                    <span className="kb-spinner kb-spinner-on-accent" aria-hidden="true" />
                  ) : (
                    <Save size={13} aria-hidden="true" />
                  )}
                  {saving ? '保存中…' : '保存并重建索引'}
                </button>
              </div>
            </div>
          </footer>
        ) : null}
      </div>
    </div>
  )
}
