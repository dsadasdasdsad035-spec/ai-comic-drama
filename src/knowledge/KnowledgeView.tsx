import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { File, FileCode2, FileSpreadsheet, FileText, FileType } from 'lucide-react'
import PromptDialog from '../PromptDialog'
import KnowledgeDocPreviewModal from './KnowledgeDocPreviewModal'
import {
  createKnowledgeBase,
  deleteKnowledgeBase,
  getKnowledgeAcceptedTypes,
  getKnowledgeBases,
  getKnowledgeDocs,
  getKnowledgeSettings,
  purgeKnowledgeDocs,
  removeKnowledgeDocs,
  renameKnowledgeBase,
  uploadKnowledgeDoc,
  type KnowledgeBaseSummary,
  type KnowledgeDoc,
  type KnowledgeSettingsView,
} from '../api'
import './knowledge.css'

/**
 * 知识库视图（全局，只做维护）。
 *
 * 为什么这里没有问答：问答统一在创意会话里（模型按会话选定的库检索）。
 * 本页只承载「建库 / 上传 / 清理」，见 openspec 变更 knowledge-base-library-model。
 *
 * 四个状态必须都能画出来：
 * 1. 未配置 → 整页引导，不是报错框；
 * 2. 连不上 → 保留上次已知清单并显示可重试连接条，不整体空白；
 * 3. 还没有库 → 空态 + 新建入口（不再自动建库：库名是用户的，自动建等于造垃圾）；
 * 4. 正常 → 左库列表 + 右文档清单。
 */

type Props = {
  toast: (message: string) => void
  /** 跳到设置页的知识库面板；未配置时引导用（仅管理员传入） */
  onOpenSettings?: () => void
}

type DocTypeFilter = 'all' | 'pdf' | 'word' | 'excel' | 'md' | 'txt' | 'other'

type ConfirmState =
  | null
  | { kind: 'deleteBase'; base: KnowledgeBaseSummary }
  | { kind: 'purgeDoc'; doc: KnowledgeDoc }
  | { kind: 'clearDocs'; base: KnowledgeBaseSummary; count: number }

const NAME_MAX = 60

const TYPE_FILTERS: Array<{ id: DocTypeFilter; label: string }> = [
  { id: 'all', label: '全部' },
  { id: 'pdf', label: 'PDF' },
  { id: 'word', label: 'Word' },
  { id: 'excel', label: 'Excel' },
  { id: 'md', label: 'MD' },
  { id: 'txt', label: 'TXT' },
  { id: 'other', label: '其他' },
]

const PRIORITY_ACCEPT_EXTS = ['.pdf', '.docx', '.xlsx', '.xls', '.md', '.txt', '.json', '.csv']
const FALLBACK_ACCEPT_PREVIEW = ['.pdf', '.docx', '.xlsx', '.xls', '.md', '.txt']

function extractDocExt(doc: KnowledgeDoc): string {
  const fromTitle = doc.title?.trim().match(/\.([a-zA-Z0-9]{1,8})$/)?.[1]
  if (fromTitle) return fromTitle.toLowerCase()
  const cleanedLoc = doc.location
    .trim()
    .replace(/-[0-9a-f-]{8,}\.json$/i, '')
    .replace(/-[0-9a-f]{6,}$/i, '')
  const fromLoc = cleanedLoc.match(/\.([a-zA-Z0-9]{1,8})$/)?.[1]
  if (fromLoc) return fromLoc.toLowerCase()
  return ''
}

function classifyDocExt(ext: string): Exclude<DocTypeFilter, 'all'> {
  if (ext === 'pdf') return 'pdf'
  if (ext === 'docx' || ext === 'doc') return 'word'
  if (ext === 'xlsx' || ext === 'xls') return 'excel'
  if (ext === 'md' || ext === 'markdown' || ext === 'mdx') return 'md'
  if (ext === 'txt') return 'txt'
  return 'other'
}

function docTypeBadgeClass(kind: Exclude<DocTypeFilter, 'all'>): string {
  switch (kind) {
    case 'pdf':
      return 'is-pdf'
    case 'word':
      return 'is-word'
    case 'excel':
      return 'is-excel'
    case 'md':
      return 'is-md'
    case 'txt':
      return 'is-txt'
    default:
      return ''
  }
}

function renderDocTypeIcon(kind: Exclude<DocTypeFilter, 'all'>) {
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

export default function KnowledgeView({ toast, onOpenSettings }: Props) {
  const [settings, setSettings] = useState<KnowledgeSettingsView | null>(null)
  const [bases, setBases] = useState<KnowledgeBaseSummary[]>([])
  const [activeId, setActiveId] = useState('')
  const [activeSlug, setActiveSlug] = useState('')
  const [docs, setDocs] = useState<KnowledgeDoc[]>([])
  const [previewDoc, setPreviewDoc] = useState<KnowledgeDoc | null>(null)
  const [loading, setLoading] = useState(true)
  const [loadingDocs, setLoadingDocs] = useState(false)
  /** 连接错误：与「未配置」区分，这条只是可重试的横幅 */
  const [connError, setConnError] = useState('')
  /** 当前库的上游 workspace 已不存在：文档区给出「删记录重建」的说明 */
  const [docsError, setDocsError] = useState('')
  const [uploading, setUploading] = useState(false)
  const [accepted, setAccepted] = useState<string[]>([])
  const [busyDoc, setBusyDoc] = useState('')
  const [busyBase, setBusyBase] = useState('')
  const [clearingDocs, setClearingDocs] = useState(false)
  /** 桌面端不能用 window.prompt，建库/改名走统一弹窗 */
  const [namePrompt, setNamePrompt] = useState<
    null | { kind: 'create' } | { kind: 'rename'; base: KnowledgeBaseSummary }
  >(null)
  /** 站内暗色确认弹窗（替代原生 window.confirm） */
  const [confirmState, setConfirmState] = useState<ConfirmState>(null)

  /** 左侧库筛选 + 右侧文档搜索与类型胶囊筛选 */
  const [baseFilter, setBaseFilter] = useState('')
  const [docQuery, setDocQuery] = useState('')
  const [docType, setDocType] = useState<DocTypeFilter>('all')

  /** 全区拖拽上传状态 */
  const [dragging, setDragging] = useState(false)
  const dragCounterRef = useRef(0)

  const active = bases.find((b) => b.id === activeId) || null

  const nameOk = (value: string) => {
    const t = value.trim()
    return t.length > 0 && t.length <= NAME_MAX
  }

  const loadBases = useCallback(async (keepId?: string) => {
    setConnError('')
    const list = await getKnowledgeBases()
    setBases(list)
    // 选中项要跟着列表走：删掉当前库后不能继续显示它的文档
    const want = keepId ?? ''
    const next = list.find((b) => b.id === want) || list[0]
    setActiveId(next?.id || '')
    return list
  }, [])

  const loadDocs = useCallback(async (kbId: string) => {
    if (!kbId) {
      setDocs([])
      setActiveSlug('')
      setDocsError('')
      return
    }
    setLoadingDocs(true)
    setDocsError('')
    try {
      const result = await getKnowledgeDocs(kbId)
      setDocs(result.documents)
      setActiveSlug(result.slug || '')
    } catch (e) {
      // 上游库被手工删了：保留空清单 + 可读说明，不假装成功
      setDocs([])
      setActiveSlug('')
      setDocsError((e as Error).message || '读取文档清单失败')
    } finally {
      setLoadingDocs(false)
    }
  }, [])

  const boot = useCallback(async () => {
    setConnError('')
    try {
      const view = await getKnowledgeSettings()
      setSettings(view)
      if (!view.enabled) {
        setLoading(false)
        return
      }
      await loadBases()
    } catch (e) {
      setConnError((e as Error).message || '读取知识库失败')
    } finally {
      setLoading(false)
    }
  }, [loadBases])

  useEffect(() => {
    void boot()
  }, [boot])

  useEffect(() => {
    setDocQuery('')
    setDocType('all')
    setPreviewDoc(null)
    void loadDocs(activeId)
  }, [activeId, loadDocs])

  useEffect(() => {
    // 类型清单只认上游：拉一次即可，失败不阻塞上传（选择器退回不限类型）
    void getKnowledgeAcceptedTypes()
      .then((r) => setAccepted(r.extensions))
      .catch(() => setAccepted([]))
  }, [])

  useEffect(() => {
    if (!confirmState) return
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation()
        setConfirmState(null)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [confirmState])

  const totalDocs = useMemo(
    () => bases.reduce((sum, b) => sum + (b.docCount ?? 0), 0),
    [bases],
  )

  const filteredBases = useMemo(() => {
    const q = baseFilter.trim().toLowerCase()
    if (!q) return bases
    return bases.filter((b) => b.name.toLowerCase().includes(q))
  }, [bases, baseFilter])

  const docTypeCounts = useMemo(() => {
    const counts: Record<DocTypeFilter, number> = {
      all: docs.length,
      pdf: 0,
      word: 0,
      excel: 0,
      md: 0,
      txt: 0,
      other: 0,
    }
    for (const d of docs) {
      counts[classifyDocExt(extractDocExt(d))] += 1
    }
    return counts
  }, [docs])

  const acceptPreview = useMemo(() => {
    if (!accepted.length) return FALLBACK_ACCEPT_PREVIEW
    const lowerMap = new Map<string, string>()
    for (const raw of accepted) {
      const key = raw.toLowerCase()
      if (!lowerMap.has(key)) lowerMap.set(key, raw)
    }
    const ordered: string[] = []
    for (const pref of PRIORITY_ACCEPT_EXTS) {
      const hit = lowerMap.get(pref)
      if (hit) {
        ordered.push(hit)
        lowerMap.delete(pref)
      }
    }
    for (const rest of lowerMap.values()) {
      ordered.push(rest)
    }
    return ordered.slice(0, 8)
  }, [accepted])

  const filteredDocs = useMemo(() => {
    const q = docQuery.trim().toLowerCase()
    return docs.filter((d) => {
      if (q) {
        const hay = `${d.title || ''} ${d.location}`.toLowerCase()
        if (!hay.includes(q)) return false
      }
      if (docType !== 'all') {
        const ext = extractDocExt(d)
        if (classifyDocExt(ext) !== docType) return false
      }
      return true
    })
  }, [docs, docQuery, docType])

  const submitCreateBase = async (value: string) => {
    const trimmed = value.trim()
    if (!nameOk(trimmed)) return
    setNamePrompt(null)
    try {
      const base = await createKnowledgeBase(trimmed)
      toast(`已创建知识库：${base.name}`)
      await loadBases(base.id)
    } catch (e) {
      toast((e as Error).message || '创建知识库失败')
    }
  }

  const submitRenameBase = async (value: string) => {
    if (namePrompt?.kind !== 'rename') return
    const base = namePrompt.base
    const trimmed = value.trim()
    if (!nameOk(trimmed) || trimmed === base.name) {
      setNamePrompt(null)
      return
    }
    setNamePrompt(null)
    setBusyBase(base.id)
    try {
      const next = await renameKnowledgeBase(base.id, trimmed)
      toast(`已改名为：${next.name}`)
      await loadBases(base.id)
    } catch (e) {
      toast((e as Error).message || '改名失败')
    } finally {
      setBusyBase('')
    }
  }

  const executeDeleteBase = async (base: KnowledgeBaseSummary) => {
    setBusyBase(base.id)
    try {
      const r = await deleteKnowledgeBase(base.id)
      toast(`已删除知识库：${r.name}`)
      await loadBases('')
      if (r.warnings?.length) toast(r.warnings[0])
    } catch (e) {
      toast((e as Error).message || '删除知识库失败')
    } finally {
      setBusyBase('')
    }
  }

  const doUpload = async (files: FileList | File[] | null) => {
    if (!files || !files.length || !active) return
    // 先固化成数组：onChange 会立刻清空 input，FileList 也随之变空
    const list = Array.from(files)
    setUploading(true)
    // 逐个上传：上游每个文件单独解析，一个失败不能拖垮其余
    const failed: string[] = []
    for (const file of list) {
      try {
        await uploadKnowledgeDoc(active.id, file)
      } catch (e) {
        failed.push(`${file.name}：${(e as Error).message}`)
      }
    }
    setUploading(false)
    if (failed.length) {
      toast(`${failed.length} 个文件上传失败：${failed[0]}${failed.length > 1 ? ' 等' : ''}`)
    } else {
      toast(`已上传 ${list.length} 个文件`)
    }
    await Promise.all([loadDocs(active.id), loadBases(active.id)])
  }

  const removeDoc = async (doc: KnowledgeDoc) => {
    if (!active) return
    setBusyDoc(doc.location)
    try {
      await removeKnowledgeDocs(active.id, [doc.location])
      toast(`已移出本库：${doc.title}`)
      await Promise.all([loadDocs(active.id), loadBases(active.id)])
    } catch (e) {
      toast((e as Error).message || '移出失败')
    } finally {
      setBusyDoc('')
    }
  }

  const executePurgeDoc = async (doc: KnowledgeDoc) => {
    setBusyDoc(doc.location)
    try {
      await purgeKnowledgeDocs([doc.location])
      toast(`已彻底删除：${doc.title}`)
      await Promise.all([loadDocs(activeId), loadBases(activeId)])
    } catch (e) {
      toast((e as Error).message || '删除失败')
    } finally {
      setBusyDoc('')
    }
  }

  const executeClearDocs = async (base: KnowledgeBaseSummary) => {
    if (!docs.length) return
    setClearingDocs(true)
    try {
      const locations = docs.map((d) => d.location)
      await removeKnowledgeDocs(base.id, locations)
      toast(`已清空「${base.name}」内的 ${locations.length} 份文档引用`)
      await Promise.all([loadDocs(base.id), loadBases(base.id)])
    } catch (e) {
      toast((e as Error).message || '清空文档失败')
    } finally {
      setClearingDocs(false)
    }
  }

  const handleConfirmSubmit = async () => {
    const action = confirmState
    setConfirmState(null)
    if (!action) return
    if (action.kind === 'deleteBase') {
      await executeDeleteBase(action.base)
    } else if (action.kind === 'purgeDoc') {
      await executePurgeDoc(action.doc)
    } else if (action.kind === 'clearDocs') {
      await executeClearDocs(action.base)
    }
  }

  // ---- 拖拽事件处理（右侧文档区）
  const onWorkspaceDragEnter = (e: React.DragEvent) => {
    if (!active || uploading) return
    e.preventDefault()
    e.stopPropagation()
    dragCounterRef.current += 1
    if (e.dataTransfer?.types?.includes('Files')) {
      setDragging(true)
    }
  }

  const onWorkspaceDragOver = (e: React.DragEvent) => {
    if (!active || uploading) return
    e.preventDefault()
    e.stopPropagation()
  }

  const onWorkspaceDragLeave = (e: React.DragEvent) => {
    if (!active) return
    e.preventDefault()
    e.stopPropagation()
    dragCounterRef.current = Math.max(0, dragCounterRef.current - 1)
    if (dragCounterRef.current === 0) {
      setDragging(false)
    }
  }

  const onWorkspaceDrop = (e: React.DragEvent) => {
    e.preventDefault()
    e.stopPropagation()
    dragCounterRef.current = 0
    setDragging(false)
    if (!active || uploading) return
    const files = e.dataTransfer?.files
    if (files?.length) {
      void doUpload(files)
    }
  }

  const isUnconfigured = !loading && settings && !settings.enabled

  const statusBadge = isUnconfigured
    ? { cls: 'is-muted', label: '未配置', icon: 'dot' as const }
    : connError
      ? { cls: 'is-error', label: '连接异常', icon: 'bang' as const }
      : loading
        ? { cls: 'is-muted', label: '连接中', icon: 'dot' as const }
        : { cls: 'is-ok', label: '已连接', icon: 'dot' as const }

  // ---- 未配置：顶部上下文带 + 居中引导卡片
  if (isUnconfigured) {
    return (
      <div className="kb-view" data-knowledge-view data-knowledge-unconfigured>
        <header className="kb-topbar">
          <div className="kb-topbar-left">
            <h2 className="kb-topbar-title">知识库</h2>
            <span className="kb-status-badge is-muted">
              <span className="kb-status-dot" aria-hidden="true" />
              未配置
            </span>
          </div>
          <div className="kb-topbar-right">
            <span className="kb-stats">0 个库 · 0 份文档</span>
          </div>
        </header>

        <div className="kb-guide-wrap">
          <div className="kb-guide-card">
            <h2>尚未配置知识库服务</h2>
            <p>
              知识库是一个可选的伴生服务：上传文档后，创意会话里的助手能按需检索。
              不配置它不影响其它任何功能。
            </p>
            <ol>
              <li>
                启动一个 AnythingLLM 实例（默认 <code>127.0.0.1:3001</code>）。
                <small>
                  docker run -d -p 3001:3001 --cap-add SYS_ADMIN
                  -v ~/anythingllm:/app/server/storage
                  -e STORAGE_DIR=/app/server/storage mintplexlabs/anythingllm
                </small>
              </li>
              <li>在它的界面里生成一个 API Key（Settings → API Keys）。</li>
              <li>
                把地址与 Key 填进本应用的设置，点「保存并测试连接」。
                <small>
                  <strong>对话模型不用你去上游配</strong>：本应用会把自己已配好的 MiniMax
                  渠道自动推过去。向量化模型用上游内置的即可。
                </small>
              </li>
            </ol>
            {onOpenSettings ? (
              <button
                type="button"
                className="kb-btn-primary"
                data-knowledge-goto-settings
                onClick={onOpenSettings}
              >
                前往设置配置
              </button>
            ) : (
              <p className="kb-empty-hint">如需启用知识库，请联系平台管理员在系统设置中完成配置。</p>
            )}
          </div>
        </div>
      </div>
    )
  }

  return (
    <div className="kb-view" data-knowledge-view>
      {/* 顶部 48px 上下文带 */}
      <header className="kb-topbar">
        <div className="kb-topbar-left">
          <h2 className="kb-topbar-title">知识库</h2>
          <span className={`kb-status-badge ${statusBadge.cls}`}>
            {statusBadge.icon === 'bang' ? (
              <span aria-hidden="true">!</span>
            ) : (
              <span className="kb-status-dot" aria-hidden="true" />
            )}
            {statusBadge.label}
          </span>
        </div>
        <div className="kb-topbar-right">
          <span className="kb-stats">
            {bases.length} 个库 · {totalDocs} 份文档
          </span>
          <button
            type="button"
            className="kb-btn-secondary"
            onClick={() => void boot()}
            title="重新读取知识库列表"
          >
            刷新
          </button>
          <button
            type="button"
            className="kb-btn-primary"
            data-knowledge-create
            onClick={() => setNamePrompt({ kind: 'create' })}
          >
            + 新建知识库
          </button>
        </div>
      </header>

      {/* 连接异常横幅：保留下方已有列表不白屏 */}
      {connError ? (
        <div className="kb-conn-banner" data-knowledge-conn-error role="alert">
          <div className="kb-conn-banner-msg">
            <svg
              className="kb-conn-banner-icon"
              width="15"
              height="15"
              viewBox="0 0 16 16"
              fill="none"
              aria-hidden="true"
            >
              <circle cx="8" cy="8" r="6.5" stroke="currentColor" strokeWidth="1.4" />
              <path d="M8 4.5V8.5M8 11.2V11.5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
            </svg>
            <span className="kb-conn-banner-text">{connError}</span>
          </div>
          <button type="button" className="kb-conn-retry" onClick={() => void boot()}>
            重新连接
          </button>
        </div>
      ) : null}

      {/* 主体左右分栏 */}
      <div className="kb-main">
        {/* 左侧 260px 库列表 */}
        <aside className="kb-sidebar" data-knowledge-base-list>
          <div className="kb-sidebar-head">
            <span className="kb-sidebar-label">知识库列表</span>
          </div>

          {bases.length >= 5 ? (
            <div className="kb-sidebar-filter">
              <div className="kb-search-wrap">
                <svg
                  className="kb-search-icon"
                  width="13"
                  height="13"
                  viewBox="0 0 16 16"
                  fill="none"
                  aria-hidden="true"
                >
                  <circle cx="7" cy="7" r="4.8" stroke="currentColor" strokeWidth="1.4" />
                  <path d="M10.8 10.8L14 14" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
                </svg>
                <input
                  type="text"
                  className="kb-search-input"
                  placeholder="筛选知识库…"
                  value={baseFilter}
                  onChange={(e) => setBaseFilter(e.target.value)}
                />
              </div>
            </div>
          ) : null}

          {loading ? (
            <div className="kb-skeleton-list" aria-busy="true" aria-label="正在加载知识库">
              {[0, 1, 2, 3].map((i) => (
                <div key={i} className="kb-skeleton-bar is-base" />
              ))}
            </div>
          ) : bases.length === 0 ? (
            <div className="kb-sidebar-empty" data-knowledge-no-base>
              还没有知识库。点击右上角「+ 新建知识库」，再把剧本、设定或参考资料传进去。
            </div>
          ) : filteredBases.length === 0 ? (
            <div className="kb-sidebar-empty">没有匹配「{baseFilter}」的知识库。</div>
          ) : (
            <ul className="kb-base-list">
              {filteredBases.map((b) => {
                const isActive = b.id === activeId
                return (
                  <li
                    key={b.id}
                    data-knowledge-base-row
                    data-active={isActive ? '' : undefined}
                    aria-current={isActive ? 'true' : undefined}
                    className={`kb-base-item ${isActive ? 'is-active' : ''}`}
                    onClick={() => setActiveId(b.id)}
                  >
                    <div className="kb-base-info">
                      <span className="kb-base-name" title={b.upstreamSlug}>
                        {b.name}
                      </span>
                      <span className={`kb-base-count ${b.broken ? 'is-broken' : ''}`}>
                        {b.broken ? '已丢失' : b.docCount == null ? '—' : b.docCount}
                      </span>
                    </div>
                    <div className="kb-base-actions">
                      <button
                        type="button"
                        className="kb-icon-btn"
                        title="重命名"
                        aria-label={`重命名 ${b.name}`}
                        disabled={busyBase === b.id}
                        onClick={(e) => {
                          e.stopPropagation()
                          setNamePrompt({ kind: 'rename', base: b })
                        }}
                      >
                        <svg width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                          <path
                            d="M11.3 2.7a1.5 1.5 0 0 1 2.1 2.1L5.8 12.4 2.5 13.5l1.1-3.3 7.7-7.5Z"
                            stroke="currentColor"
                            strokeWidth="1.35"
                            strokeLinejoin="round"
                          />
                        </svg>
                      </button>
                      <button
                        type="button"
                        className="kb-icon-btn is-danger"
                        title="删除知识库"
                        aria-label={`删除 ${b.name}`}
                        data-knowledge-delete-base
                        disabled={busyBase === b.id}
                        onClick={(e) => {
                          e.stopPropagation()
                          setConfirmState({ kind: 'deleteBase', base: b })
                        }}
                      >
                        <svg width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                          <path
                            d="M3 4.5h10M6 4.5V3.2A1.2 1.2 0 0 1 7.2 2h1.6A1.2 1.2 0 0 1 10 3.2v1.3m-5.5 0 .7 8.3A1.2 1.2 0 0 0 6.4 14h3.2a1.2 1.2 0 0 0 1.2-1.2l.7-8.3"
                            stroke="currentColor"
                            strokeWidth="1.35"
                            strokeLinecap="round"
                            strokeLinejoin="round"
                          />
                        </svg>
                      </button>
                    </div>
                  </li>
                )
              })}
            </ul>
          )}
        </aside>

        {/* 右侧文档工作区（支持全区拖拽上传） */}
        <section
          className="kb-workspace"
          data-knowledge-doc-list
          onDragEnter={onWorkspaceDragEnter}
          onDragOver={onWorkspaceDragOver}
          onDragLeave={onWorkspaceDragLeave}
          onDrop={onWorkspaceDrop}
        >
          {dragging && active ? (
            <div className="kb-drop-overlay" aria-live="polite">
              <div className="kb-drop-overlay-title">松开即可上传至「{active.name}」</div>
              <div className="kb-drop-overlay-sub">
                支持 {acceptPreview.join(' ')}
                {accepted.length > acceptPreview.length ? ' 等格式' : ''}
              </div>
            </div>
          ) : null}

          <div className="kb-workspace-head">
            <div className="kb-workspace-title-group">
              <h3 className="kb-workspace-title">{active ? active.name : '文档'}</h3>
              {active ? (
                <span className="kb-workspace-count">{docs.length} 份</span>
              ) : null}
            </div>
            {active ? (
              <div className="kb-workspace-actions">
                <button
                  type="button"
                  className="kb-btn-danger-ghost"
                  disabled={!docs.length || clearingDocs || uploading}
                  onClick={() =>
                    setConfirmState({ kind: 'clearDocs', base: active, count: docs.length })
                  }
                >
                  {clearingDocs ? '清空中…' : '清空文档'}
                </button>
                <label className={`kb-btn-primary ${uploading ? 'is-busy' : ''}`} data-knowledge-upload>
                  {uploading ? '上传中…' : '上传文档'}
                  <input
                    type="file"
                    multiple
                    hidden
                    disabled={uploading}
                    accept={accepted.join(',')}
                    onChange={(e) => {
                      void doUpload(e.target.files)
                      e.currentTarget.value = ''
                    }}
                  />
                </label>
              </div>
            ) : null}
          </div>

          {active && !docsError && docs.length > 0 ? (
            <div className="kb-toolbar">
              <div className="kb-search-wrap kb-doc-search">
                <svg
                  className="kb-search-icon"
                  width="13"
                  height="13"
                  viewBox="0 0 16 16"
                  fill="none"
                  aria-hidden="true"
                >
                  <circle cx="7" cy="7" r="4.8" stroke="currentColor" strokeWidth="1.4" />
                  <path d="M10.8 10.8L14 14" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
                </svg>
                <input
                  type="text"
                  className="kb-search-input"
                  placeholder="搜索当前库文档…"
                  value={docQuery}
                  onChange={(e) => setDocQuery(e.target.value)}
                />
              </div>
              <div className="kb-filter-pills" role="group" aria-label="按文档类型筛选">
                {TYPE_FILTERS.map((t) => {
                  const count = docTypeCounts[t.id]
                  const isActive = docType === t.id
                  return (
                    <button
                      key={t.id}
                      type="button"
                      className={`kb-pill is-${t.id} ${isActive ? 'is-active' : ''}`}
                      aria-pressed={isActive}
                      data-doc-type-filter={t.id}
                      onClick={() => setDocType(t.id)}
                    >
                      <span>{t.label}</span>
                      {count > 0 ? <span className="kb-pill-count">{count}</span> : null}
                    </button>
                  )
                })}
              </div>
            </div>
          ) : null}

          <div className="kb-doc-scroll">
            {!active ? (
              <div className="kb-empty-card">
                <p className="kb-empty-title">选择一个知识库</p>
                <p className="kb-empty-desc">
                  在左侧选择一个知识库查看文档，或点击右上角「+ 新建知识库」。
                </p>
              </div>
            ) : loadingDocs ? (
              <div className="kb-skeleton-list is-docs" aria-busy="true" aria-label="正在加载文档">
                {[0, 1, 2, 3].map((i) => (
                  <div key={i} className="kb-skeleton-bar" />
                ))}
              </div>
            ) : docsError ? (
              <div className="kb-error-card" data-knowledge-doc-error>
                {docsError}
              </div>
            ) : docs.length === 0 ? (
              <div className="kb-empty-card" data-knowledge-empty>
                <div className="kb-empty-icon" aria-hidden="true">
                  <svg width="22" height="22" viewBox="0 0 24 24" fill="none">
                    <path
                      d="M12 16V4m0 0-4 4m4-4 4 4M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2"
                      stroke="currentColor"
                      strokeWidth="1.8"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                  </svg>
                </div>
                <h4 className="kb-empty-title">拖拽文件到此处，或点击上传</h4>
                <p className="kb-empty-desc">
                  这个库还没有文档。上传剧本、设定或参考资料，创意会话里提问时即可按需检索。
                </p>
                <div className="kb-ext-tags">
                  {acceptPreview.map((ext) => (
                    <span key={ext} className="kb-ext-tag">
                      {ext}
                    </span>
                  ))}
                  {accepted.length > acceptPreview.length ? (
                    <span className="kb-ext-tag">+{accepted.length - acceptPreview.length}</span>
                  ) : null}
                </div>
                <label className={`kb-btn-primary ${uploading ? 'is-busy' : ''}`}>
                  {uploading ? '上传中…' : '选择文件上传'}
                  <input
                    type="file"
                    multiple
                    hidden
                    disabled={uploading}
                    accept={accepted.join(',')}
                    onChange={(e) => {
                      void doUpload(e.target.files)
                      e.currentTarget.value = ''
                    }}
                  />
                </label>
              </div>
            ) : filteredDocs.length === 0 ? (
              <div className="kb-empty-card">
                <p className="kb-empty-title">没有匹配的文档</p>
                <p className="kb-empty-desc">尝试清空搜索词或切换类型筛选条件。</p>
                <button
                  type="button"
                  className="kb-btn-secondary"
                  onClick={() => {
                    setDocQuery('')
                    setDocType('all')
                  }}
                >
                  重置筛选
                </button>
              </div>
            ) : (
              <ul className="kb-doc-list">
                {filteredDocs.map((d) => {
                  const ext = extractDocExt(d)
                  const extKind = classifyDocExt(ext)
                  const isBusy = busyDoc === d.location
                  return (
                    <li
                      key={d.location}
                      data-knowledge-doc-row
                      className={`kb-doc-row ${isBusy ? 'is-busy' : ''}`}
                    >
                      <span
                        className={`kb-ext-badge ${docTypeBadgeClass(extKind)}`}
                        data-doc-ext={ext || 'doc'}
                      >
                        {renderDocTypeIcon(extKind)}
                        <span>{(ext || 'doc').slice(0, 4)}</span>
                      </span>
                      <button
                        type="button"
                        className="kb-doc-name-btn"
                        title={`点击预览：${d.title || d.location}`}
                        onClick={() => setPreviewDoc(d)}
                        data-knowledge-doc-title
                      >
                        {d.title || d.location}
                      </button>
                      <span className="kb-doc-stat">
                        {d.wordCount ? `${d.wordCount.toLocaleString()} 词` : '—'}
                      </span>
                      <div className="kb-doc-row-actions">
                        <button
                          type="button"
                          className="kb-row-btn is-preview"
                          disabled={isBusy}
                          onClick={() => setPreviewDoc(d)}
                          title="在线预览与编辑文档"
                          data-knowledge-preview-doc
                        >
                          预览
                        </button>
                        <button
                          type="button"
                          className="kb-row-btn"
                          disabled={isBusy}
                          onClick={() => void removeDoc(d)}
                          title="只从这个库移除，文档留在实例文档池"
                        >
                          {isBusy ? <span className="kb-spinner" aria-hidden="true" /> : null}
                          移出
                        </button>
                        <button
                          type="button"
                          className="kb-row-btn is-danger"
                          disabled={isBusy}
                          onClick={() => setConfirmState({ kind: 'purgeDoc', doc: d })}
                          title="从实例文档池彻底删除"
                        >
                          删除
                        </button>
                      </div>
                    </li>
                  )
                })}
              </ul>
            )}
          </div>
        </section>
      </div>

      {/* 建库 / 重命名弹窗 */}
      <PromptDialog
        open={namePrompt?.kind === 'create'}
        title="新建知识库"
        label="库名称"
        hint={`最多 ${NAME_MAX} 字；创意会话里按库检索文档`}
        placeholder="如 本项目参考资料"
        confirmText="创建"
        validate={nameOk}
        onCancel={() => setNamePrompt(null)}
        onConfirm={(v) => void submitCreateBase(v)}
      />
      <PromptDialog
        open={namePrompt?.kind === 'rename'}
        title="重命名知识库"
        label="新名称"
        defaultValue={namePrompt?.kind === 'rename' ? namePrompt.base.name : ''}
        confirmText="保存"
        validate={(v) =>
          nameOk(v) && namePrompt?.kind === 'rename' && v.trim() !== namePrompt.base.name
        }
        onCancel={() => setNamePrompt(null)}
        onConfirm={(v) => void submitRenameBase(v)}
      />

      {/* 站内暗色确认弹窗（替代原生 window.confirm） */}
      {confirmState ? (
        <div
          className="kb-modal-backdrop"
          role="dialog"
          aria-modal="true"
          onClick={() => setConfirmState(null)}
        >
          <div className="kb-modal" onClick={(e) => e.stopPropagation()}>
            <h3 className="kb-modal-title">
              {confirmState.kind === 'deleteBase'
                ? `删除知识库「${confirmState.base.name}」？`
                : confirmState.kind === 'purgeDoc'
                  ? `彻底删除「${confirmState.doc.title}」？`
                  : `清空「${confirmState.base.name}」内的文档？`}
            </h3>
            <p className="kb-modal-body">
              {confirmState.kind === 'deleteBase'
                ? `库内的 ${
                    confirmState.base.docCount == null ? '若干' : String(confirmState.base.docCount)
                  } 份文档不会被从文档池删除，只是不再属于这个库；如果它们只在这个库里，之后将没有库能检索到它们。\n\n删除后，选了这个库的创意会话需要重新选择知识库。`
                : confirmState.kind === 'purgeDoc'
                  ? '这会从实例文档池彻底删除该文档，其它库如果也挂载了同一份文档，会一并失效。\n\n如果只想从当前库移除，请使用「移出」。'
                  : `将从当前库移出全部 ${confirmState.count} 份文档引用。文档仍保留在实例文档池中，不会被彻底删除。`}
            </p>
            <div className="kb-modal-actions">
              <button
                type="button"
                className="kb-btn-secondary"
                onClick={() => setConfirmState(null)}
              >
                取消
              </button>
              <button
                type="button"
                className="kb-btn-danger-solid"
                onClick={() => void handleConfirmSubmit()}
              >
                {confirmState.kind === 'deleteBase'
                  ? '确认删除库'
                  : confirmState.kind === 'purgeDoc'
                    ? '确认彻底删除'
                    : '确认清空'}
              </button>
            </div>
          </div>
        </div>
      ) : null}
      {/* 文档在线预览与编辑抽屉 */}
      <KnowledgeDocPreviewModal
        open={Boolean(previewDoc && active)}
        slug={activeSlug || active?.upstreamSlug || active?.id || ''}
        kbName={active?.name}
        doc={previewDoc}
        onClose={() => setPreviewDoc(null)}
        onSaved={async () => {
          if (active) {
            await Promise.all([loadDocs(active.id), loadBases(active.id)])
          }
        }}
        toast={toast}
      />
    </div>
  )
}
