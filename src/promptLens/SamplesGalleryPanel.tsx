import { useCallback, useEffect, useRef, useState } from 'react'
import {
  ArrowDown,
  ArrowUp,
  Check,
  Copy,
  Download,
  Film,
  Image as ImageIcon,
  Music,
  Pause,
  Pencil,
  Play,
  Plus,
  Search,
  Sparkles,
  Swords,
  Trash2,
  Upload,
  Volume2,
  X,
} from 'lucide-react'
import { importCaseToVfxActionApi } from '../assets/vfxActionApi'
import {
  createPromptCase,
  createPromptCaseCategory,
  deletePromptCase,
  deletePromptCaseCategory,
  fetchPromptCaseCategories,
  fetchPromptCases,
  reorderPromptCaseCategories,
  updatePromptCase,
  updatePromptCaseCategory,
  uploadPromptCaseMedia,
  type PromptCaseCategory,
  type PromptCaseInput,
  type PromptCaseItem,
  type PromptCaseMediaType,
  type PromptCaseRefKind,
} from './promptCasesApi'
import './promptCases.css'

type Props = {
  toast: (msg: string) => void
  isAdmin?: boolean
  projectName?: string
}

const MEDIA_TABS: Array<{ id: '' | PromptCaseMediaType; label: string }> = [
  { id: '', label: '全部' },
  { id: 'video', label: '视频' },
  { id: 'image', label: '图片' },
  { id: 'music', label: '音乐' },
  { id: 'audio', label: '音频' },
]

const REF_KIND_LABELS: Record<PromptCaseRefKind, string> = {
  image_ref: '生图参考图',
  video_ref_image: '视频参考图',
  ref_audio: '参考音频',
  ref_video: '参考视频',
}

function formatDuration(sec: number | null): string {
  if (sec == null || !Number.isFinite(sec) || sec <= 0) return ''
  const s = Math.round(sec)
  const m = Math.floor(s / 60)
  const r = s % 60
  return `${m}:${String(r).padStart(2, '0')}`
}

function mediaTypeLabel(t: PromptCaseMediaType): string {
  if (t === 'video') return '视频'
  if (t === 'image') return '图片'
  if (t === 'music') return '音乐'
  return '音频'
}

export default function SamplesGalleryPanel({ toast, isAdmin: isAdminProp, projectName }: Props) {
  const [detectedAdmin, setDetectedAdmin] = useState(false)
  const isAdmin = isAdminProp !== undefined ? isAdminProp : detectedAdmin
  const [collectingKind, setCollectingKind] = useState<'' | 'vfx' | 'action'>('')

  const resolveTargetProject = useCallback(async (): Promise<string> => {
    if (projectName) return projectName
    try {
      const cached = localStorage.getItem('storyboard-current-project') || localStorage.getItem('sb:project') || ''
      if (cached) return cached
    } catch {
      /* ignore */
    }
    try {
      const res = await fetch('/api/projects')
      const data = await res.json().catch(() => ({}))
      const first = Array.isArray(data?.projects) ? data.projects[0] : Array.isArray(data) ? data[0] : null
      return typeof first === 'string' ? first : first?.name || ''
    } catch {
      return ''
    }
  }, [projectName])

  const handleCollectToProject = useCallback(
    async (item: PromptCaseItem, kind: 'vfx' | 'action') => {
      const target = await resolveTargetProject()
      if (!target) {
        toast('请先打开一个项目，再将案例收编进项目素材库')
        return
      }
      setCollectingKind(kind)
      try {
        await importCaseToVfxActionApi(target, {
          caseId: item.id,
          kind,
          name: item.title,
          mediaType: item.media_type === 'image' ? 'image' : 'video',
          mediaUrl: item.media_url,
          posterUrl: item.cover_url || '',
          prompt: item.video_prompt || item.image_prompt || '',
          durationSec: item.duration_sec || 0,
        })
        toast(`已收编进「${target}」的${kind === 'vfx' ? '特效与特技' : '动作与武术'}库`)
      } catch (e) {
        toast(e instanceof Error ? e.message : '收编失败')
      } finally {
        setCollectingKind('')
      }
    },
    [resolveTargetProject, toast],
  )

  const [categories, setCategories] = useState<PromptCaseCategory[]>([])
  const [totalCount, setTotalCount] = useState(0)
  const [items, setItems] = useState<PromptCaseItem[]>([])
  const [loading, setLoading] = useState(true)

  const [mediaType, setMediaType] = useState<'' | PromptCaseMediaType>('')
  const [categoryId, setCategoryId] = useState('')
  const [searchInput, setSearchInput] = useState('')
  const [debouncedQuery, setDebouncedQuery] = useState('')

  const [activeCase, setActiveCase] = useState<PromptCaseItem | null>(null)
  const [stageOverride, setStageOverride] = useState<{ kind: 'image' | 'video'; url: string; label: string } | null>(null)
  const [copiedKey, setCopiedKey] = useState<string>('')
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null)
  const searchInputRef = useRef<HTMLInputElement | null>(null)

  // 原位音频试听
  const [playingAudioUrl, setPlayingAudioUrl] = useState<string>('')
  const inlineAudioRef = useRef<HTMLAudioElement | null>(null)

  // 管理员弹窗
  const [catModalOpen, setCatModalOpen] = useState(false)
  const [caseModalOpen, setCaseModalOpen] = useState(false)
  const [editingCase, setEditingCase] = useState<PromptCaseItem | null>(null)

  useEffect(() => {
    if (isAdminProp !== undefined) return
    let cancelled = false
    fetch('/api/auth/me', { credentials: 'include' })
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (!cancelled && data?.user?.role === 'admin') {
          setDetectedAdmin(true)
        }
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [isAdminProp])

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedQuery(searchInput.trim())
    }, 180)
    return () => window.clearTimeout(timer)
  }, [searchInput])

  const loadCategories = useCallback(async () => {
    try {
      const data = await fetchPromptCaseCategories(mediaType)
      setCategories(data.categories)
      setTotalCount(data.totalCount)
      setCategoryId((prev) => {
        if (!prev) return ''
        const matched = data.categories.find((c) => c.id === prev)
        return matched && matched.case_count > 0 ? prev : ''
      })
    } catch (e) {
      toast(e instanceof Error ? e.message : '加载分类失败')
    }
  }, [mediaType, toast])

  const loadCases = useCallback(async () => {
    setLoading(true)
    try {
      const data = await fetchPromptCases({
        q: debouncedQuery,
        type: mediaType,
        categoryId,
        page: 1,
        pageSize: 60,
      })
      setItems(data.items)
    } catch (e) {
      toast(e instanceof Error ? e.message : '加载案例失败')
    } finally {
      setLoading(false)
    }
  }, [debouncedQuery, mediaType, categoryId, toast])

  useEffect(() => {
    void loadCategories()
  }, [loadCategories])

  useEffect(() => {
    void loadCases()
  }, [loadCases])

  // Cmd/Ctrl+K 快捷聚焦搜索条
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        searchInputRef.current?.focus()
        searchInputRef.current?.select()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  // Esc 关闭放映室
  useEffect(() => {
    if (!activeCase) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setActiveCase(null)
        setStageOverride(null)
        setConfirmDeleteId(null)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [activeCase])

  // 卸载时停掉原位音频
  useEffect(() => {
    return () => {
      inlineAudioRef.current?.pause()
    }
  }, [])

  const toggleInlineAudio = useCallback((url: string, e?: React.MouseEvent) => {
    e?.stopPropagation()
    if (!url) return
    if (playingAudioUrl === url) {
      inlineAudioRef.current?.pause()
      setPlayingAudioUrl('')
      return
    }
    if (!inlineAudioRef.current) {
      inlineAudioRef.current = new Audio()
      inlineAudioRef.current.onended = () => setPlayingAudioUrl('')
    }
    inlineAudioRef.current.src = url
    inlineAudioRef.current.play().then(
      () => setPlayingAudioUrl(url),
      () => toast('音频播放失败'),
    )
  }, [playingAudioUrl, toast])

  const handleCopy = useCallback((key: string, text: string, label: string) => {
    if (!text) return
    navigator.clipboard?.writeText(text)
    setCopiedKey(key)
    toast(`已复制${label}`)
    window.setTimeout(() => {
      setCopiedKey((prev) => (prev === key ? '' : prev))
    }, 1600)
  }, [toast])

  const handleDeleteCase = async (id: string) => {
    try {
      await deletePromptCase(id)
      toast('案例已删除')
      setActiveCase(null)
      setConfirmDeleteId(null)
      await Promise.all([loadCases(), loadCategories()])
    } catch (e) {
      toast(e instanceof Error ? e.message : '删除失败')
    }
  }

  return (
    <div className="pcl-root">
      {/* 2.1 悬浮无分割线毛玻璃顶栏 + 轻盈无框分类流（统一 sticky 容器防重叠裁切） */}
      <div className="pcl-sticky-header">
        <header className="pcl-topbar">
          <div className="pcl-topbar-left">
            <nav className="pcl-type-tabs" aria-label="成品类型筛选">
              {MEDIA_TABS.map((t) => (
                <button
                  key={t.id || 'all'}
                  type="button"
                  className={`pcl-type-tab ${mediaType === t.id ? 'is-active' : ''}`}
                  onClick={() => {
                  setMediaType(t.id)
                  setCategoryId('')
                }}
                >
                  {t.label}
                </button>
              ))}
            </nav>
          </div>

          <div className="pcl-topbar-center">
            <div className="pcl-search-wrap">
              <Search size={14} className="pcl-search-icon" />
              <input
                ref={searchInputRef}
                type="text"
                className="pcl-search-input"
                placeholder="搜索 电影运镜、流体、胶片、景别…"
                value={searchInput}
                onChange={(e) => setSearchInput(e.target.value)}
              />
              {searchInput ? (
                <button
                  type="button"
                  className="pcl-search-clear"
                  aria-label="清空搜索"
                  onClick={() => setSearchInput('')}
                >
                  <X size={13} />
                </button>
              ) : (
                <kbd className="pcl-search-kbd">⌘K</kbd>
              )}
            </div>
          </div>

          <div className="pcl-topbar-right">
            {isAdmin && (
              <>
                <button
                  type="button"
                  className="pcl-admin-link"
                  onClick={() => setCatModalOpen(true)}
                >
                  分类
                </button>
                <button
                  type="button"
                  className="pcl-admin-add"
                  onClick={() => {
                    setEditingCase(null)
                    setCaseModalOpen(true)
                  }}
                >
                  <Plus size={14} />
                  <span>新增</span>
                </button>
              </>
            )}
          </div>
        </header>

        {/* 2.1 轻盈无框分类流（浏览态默认隐藏 case_count === 0 的空分类） */}
        <div className="pcl-cat-bar" role="tablist" aria-label="案例分类">
          <button
            type="button"
            className={`pcl-cat-pill ${categoryId === '' ? 'is-active' : ''}`}
            onClick={() => setCategoryId('')}
          >
            <span>全部</span>
            <span className="pcl-cat-count">{totalCount}</span>
          </button>
          {categories
            .filter((cat) => cat.case_count > 0)
            .map((cat) => (
              <button
                key={cat.id}
                type="button"
                className={`pcl-cat-pill ${categoryId === cat.id ? 'is-active' : ''}`}
                onClick={() => setCategoryId(cat.id)}
              >
                <span>{cat.name}</span>
                <span className="pcl-cat-count">{cat.case_count}</span>
              </button>
            ))}
        </div>
      </div>

      {/* 2.2 真瀑布流电影画廊 */}
      <main className="pcl-grid-wrap">
        {loading ? (
          <div className="pcl-empty">正在加载电影画廊…</div>
        ) : items.length === 0 ? (
          <div className="pcl-empty">
            <Film size={28} />
            <div>暂无匹配的提示词案例</div>
            {isAdmin && (
              <button
                type="button"
                className="pcl-admin-add"
                onClick={() => {
                  setEditingCase(null)
                  setCaseModalOpen(true)
                }}
              >
                <Plus size={14} />
                <span>新增第一个案例</span>
              </button>
            )}
          </div>
        ) : (
          <div className="pcl-masonry">
            {items.map((item) => (
              <CinemaCard
                key={item.id}
                item={item}
                isPlayingAudio={playingAudioUrl === item.media_url && Boolean(item.media_url)}
                isCopied={copiedKey === `card:${item.id}`}
                onQuickCopy={(e) => {
                  e.stopPropagation()
                  const primaryPrompt = item.video_prompt || item.image_prompt
                  if (!primaryPrompt) return
                  handleCopy(`card:${item.id}`, primaryPrompt, '提示词')
                }}
                onToggleAudio={(e) => toggleInlineAudio(item.media_url, e)}
                onOpen={() => {
                  setActiveCase(item)
                  setStageOverride(null)
                  setConfirmDeleteId(null)
                }}
              />
            ))}
          </div>
        )}
      </main>

      {/* 4. 电影放映室（Cinema Lightbox） */}
      {activeCase && (
        <div
          className="pcl-lightbox-mask"
          role="dialog"
          aria-modal="true"
          aria-label={activeCase.title}
          onClick={() => {
            setActiveCase(null)
            setStageOverride(null)
            setConfirmDeleteId(null)
          }}
        >
          <div className="pcl-lightbox" onClick={(e) => e.stopPropagation()}>
            {/* 左侧 68%：沉浸无边框大屏放映区 */}
            <section className="pcl-stage">
              <div className="pcl-stage-top">
                <span className="pcl-stage-pill">
                  {stageOverride
                    ? `参考预览 · ${stageOverride.label}`
                    : `${mediaTypeLabel(activeCase.media_type)}${activeCase.category_name ? ` · ${activeCase.category_name}` : ''}`}
                </span>
                {stageOverride && (
                  <button
                    type="button"
                    className="pcl-stage-pill"
                    style={{ border: 'none', cursor: 'pointer' }}
                    onClick={() => setStageOverride(null)}
                  >
                    返回主成品
                  </button>
                )}
              </div>

              {stageOverride ? (
                stageOverride.kind === 'video' ? (
                  <video
                    key={stageOverride.url}
                    src={stageOverride.url}
                    className="pcl-stage-media"
                    controls
                    autoPlay
                    playsInline
                  />
                ) : (
                  <img
                    src={stageOverride.url}
                    alt={stageOverride.label}
                    className="pcl-stage-media"
                  />
                )
              ) : activeCase.media_type === 'video' ? (
                <video
                  key={activeCase.media_url}
                  src={activeCase.media_url}
                  poster={activeCase.cover_url || undefined}
                  className="pcl-stage-media"
                  controls
                  autoPlay
                  loop
                  playsInline
                />
              ) : activeCase.media_type === 'image' ? (
                <img
                  src={activeCase.media_url || activeCase.cover_url}
                  alt={activeCase.title}
                  className="pcl-stage-media"
                />
              ) : (
                <div className="cinema-card-audio-stage" style={{ width: '100%', height: '100%' }}>
                  {activeCase.cover_url && (
                    <img
                      src={activeCase.cover_url}
                      alt={activeCase.title}
                      style={{ width: 160, height: 160, borderRadius: 14, objectFit: 'cover' }}
                    />
                  )}
                  <audio src={activeCase.media_url} controls style={{ width: '72%' }} />
                </div>
              )}

              <div className="pcl-stage-bottom">
                <div className="pcl-stage-meta">
                  {[
                    activeCase.model_hint,
                    activeCase.aspect_ratio,
                    activeCase.resolution,
                    activeCase.duration_sec ? `${activeCase.duration_sec}s` : '',
                  ]
                    .filter(Boolean)
                    .join(' · ') || mediaTypeLabel(activeCase.media_type)}
                </div>
                <button
                  type="button"
                  className="pcl-download-btn"
                  disabled={collectingKind === 'vfx'}
                  onClick={() => void handleCollectToProject(activeCase, 'vfx')}
                  title="将本案例的真实视频/图与提示词一键收编进当前项目「特效与特技」库"
                >
                  <Sparkles size={13} />
                  <span>{collectingKind === 'vfx' ? '收编中…' : '收进本项目特效'}</span>
                </button>
                <button
                  type="button"
                  className="pcl-download-btn"
                  disabled={collectingKind === 'action'}
                  onClick={() => void handleCollectToProject(activeCase, 'action')}
                  title="将本案例的真实视频/图与提示词一键收编进当前项目「动作与武术」库"
                >
                  <Swords size={13} />
                  <span>{collectingKind === 'action' ? '收编中…' : '收进本项目动作'}</span>
                </button>
                {activeCase.media_url && (
                  <a
                    href={activeCase.media_url}
                    download
                    target="_blank"
                    rel="noreferrer"
                    className="pcl-download-btn"
                  >
                    <Download size={14} />
                    <span>下载成品</span>
                  </a>
                )}
              </div>
            </section>

            {/* 右侧 360px：杂志风信息栏 */}
            <aside className="pcl-info">
              <div className="pcl-info-head">
                {isAdmin && (
                  <>
                    <button
                      type="button"
                      className="pcl-icon-btn"
                      onClick={() => {
                        setEditingCase(activeCase)
                        setCaseModalOpen(true)
                      }}
                    >
                      <Pencil size={13} />
                      <span>编辑</span>
                    </button>
                    {confirmDeleteId === activeCase.id ? (
                      <button
                        type="button"
                        className="pcl-icon-btn is-danger"
                        onClick={() => void handleDeleteCase(activeCase.id)}
                      >
                        确认删除
                      </button>
                    ) : (
                      <button
                        type="button"
                        className="pcl-icon-btn is-danger"
                        onClick={() => setConfirmDeleteId(activeCase.id)}
                      >
                        <Trash2 size={13} />
                        <span>删除</span>
                      </button>
                    )}
                  </>
                )}
                <button
                  type="button"
                  className="pcl-icon-btn"
                  aria-label="关闭放映室"
                  onClick={() => {
                    setActiveCase(null)
                    setStageOverride(null)
                    setConfirmDeleteId(null)
                  }}
                >
                  <X size={16} />
                </button>
              </div>

              <div>
                <h2 className="pcl-info-title">{activeCase.title}</h2>
                {activeCase.tags.length > 0 && (
                  <div className="pcl-tags">
                    {activeCase.tags.map((tag) => (
                      <span key={tag} className="pcl-tag">
                        #{tag}
                      </span>
                    ))}
                  </div>
                )}
              </div>

              {activeCase.video_prompt && (
                <div className="pcl-block">
                  <div className="pcl-block-head">
                    <span className="pcl-block-label">视频提示词</span>
                    <button
                      type="button"
                      className={`pcl-copy-btn ${copiedKey === 'video' ? 'is-copied' : ''}`}
                      onClick={() => handleCopy('video', activeCase.video_prompt, '视频提示词')}
                    >
                      {copiedKey === 'video' ? <Check size={12} /> : <Copy size={12} />}
                      <span>{copiedKey === 'video' ? '已复制' : '复制'}</span>
                    </button>
                  </div>
                  <div className="pcl-prompt-box">{activeCase.video_prompt}</div>
                </div>
              )}

              {activeCase.image_prompt && (
                <div className="pcl-block">
                  <div className="pcl-block-head">
                    <span className="pcl-block-label">图片提示词</span>
                    <button
                      type="button"
                      className={`pcl-copy-btn ${copiedKey === 'image' ? 'is-copied' : ''}`}
                      onClick={() => handleCopy('image', activeCase.image_prompt, '图片提示词')}
                    >
                      {copiedKey === 'image' ? <Check size={12} /> : <Copy size={12} />}
                      <span>{copiedKey === 'image' ? '已复制' : '复制'}</span>
                    </button>
                  </div>
                  <div className="pcl-prompt-box">{activeCase.image_prompt}</div>
                </div>
              )}

              {activeCase.ref_assets.length > 0 && (
                <div className="pcl-block">
                  <div className="pcl-block-head">
                    <span className="pcl-block-label">参考素材 · {activeCase.ref_assets.length}</span>
                  </div>
                  <div className="pcl-ref-list">
                    {activeCase.ref_assets.map((ref, idx) => {
                      const isImg = ref.kind === 'image_ref' || ref.kind === 'video_ref_image'
                      const isAudio = ref.kind === 'ref_audio'
                      const isVid = ref.kind === 'ref_video'
                      const playing = playingAudioUrl === ref.url
                      return (
                        <div key={`${ref.url}-${idx}`} className="pcl-ref-item">
                          {isImg ? (
                            <img
                              src={ref.url}
                              alt={ref.label}
                              className="pcl-ref-thumb"
                              onClick={() =>
                                setStageOverride({ kind: 'image', url: ref.url, label: ref.label || REF_KIND_LABELS[ref.kind] })
                              }
                            />
                          ) : isAudio ? (
                            <button
                              type="button"
                              className="pcl-ref-thumb"
                              style={{ border: 'none' }}
                              onClick={(e) => toggleInlineAudio(ref.url, e)}
                              aria-label="试听参考音频"
                            >
                              {playing ? <Pause size={15} /> : <Volume2 size={15} />}
                            </button>
                          ) : (
                            <button
                              type="button"
                              className="pcl-ref-thumb"
                              style={{ border: 'none' }}
                              onClick={() =>
                                setStageOverride({ kind: 'video', url: ref.url, label: ref.label || REF_KIND_LABELS[ref.kind] })
                              }
                              aria-label="预览参考视频"
                            >
                              <Play size={15} />
                            </button>
                          )}
                          <div className="pcl-ref-meta">
                            <span className="pcl-ref-label">{ref.label || REF_KIND_LABELS[ref.kind]}</span>
                            <span className="pcl-ref-kind">{REF_KIND_LABELS[ref.kind]}</span>
                          </div>
                          {isVid && (
                            <button
                              type="button"
                              className="pcl-icon-btn"
                              title="在左侧放映预览"
                              onClick={() =>
                                setStageOverride({ kind: 'video', url: ref.url, label: ref.label || REF_KIND_LABELS[ref.kind] })
                              }
                            >
                              <Play size={13} />
                            </button>
                          )}
                          <a
                            href={ref.url}
                            download
                            target="_blank"
                            rel="noreferrer"
                            className="pcl-icon-btn"
                            title="下载素材"
                          >
                            <Download size={14} />
                          </a>
                        </div>
                      )
                    })}
                  </div>
                </div>
              )}
            </aside>
          </div>
        </div>
      )}

      {/* 管理员：分类管理弹窗 */}
      {isAdmin && catModalOpen && (
        <CategoryManagerModal
          categories={categories}
          toast={toast}
          onClose={() => setCatModalOpen(false)}
          onChanged={async () => {
            await Promise.all([loadCategories(), loadCases()])
          }}
        />
      )}

      {/* 管理员：新增 / 编辑案例弹窗 */}
      {isAdmin && caseModalOpen && (
        <CaseEditorModal
          categories={categories}
          initial={editingCase}
          toast={toast}
          onClose={() => {
            setCaseModalOpen(false)
            setEditingCase(null)
          }}
          onSaved={async (saved) => {
            setCaseModalOpen(false)
            setEditingCase(null)
            if (activeCase && activeCase.id === saved.id) {
              setActiveCase(saved)
            }
            await Promise.all([loadCases(), loadCategories()])
          }}
        />
      )}
    </div>
  )
}

function CinemaCard({
  item,
  isPlayingAudio,
  isCopied,
  onQuickCopy,
  onToggleAudio,
  onOpen,
}: {
  item: PromptCaseItem
  isPlayingAudio: boolean
  isCopied: boolean
  onQuickCopy: (e: React.MouseEvent) => void
  onToggleAudio: (e: React.MouseEvent) => void
  onOpen: () => void
}) {
  const videoRef = useRef<HTMLVideoElement | null>(null)
  const [hovered, setHovered] = useState(false)

  const handleMouseEnter = () => {
    setHovered(true)
    if (item.media_type === 'video' && videoRef.current) {
      videoRef.current.play().catch(() => {})
    }
  }

  const handleMouseLeave = () => {
    setHovered(false)
    if (item.media_type === 'video' && videoRef.current) {
      videoRef.current.pause()
      videoRef.current.currentTime = 0
    }
  }

  const dur = formatDuration(item.duration_sec)
  const hasPrompt = Boolean(item.video_prompt || item.image_prompt)

  return (
    <div
      className={`pcl-card is-${item.media_type}`}
      role="button"
      tabIndex={0}
      onClick={onOpen}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault()
          onOpen()
        }
      }}
      onMouseEnter={handleMouseEnter}
      onMouseLeave={handleMouseLeave}
    >
      {/* 视频类：左上角仅留极淡时长微点；图片类默认 0 徽标 */}
      {item.media_type === 'video' && dur && (
        <span className="pcl-card-duration">{dur}</span>
      )}

      {/* 悬停态右上角：磨砂「复制提示词」微钮 */}
      {hasPrompt && (
        <button
          type="button"
          className={`pcl-card-copy ${isCopied ? 'is-copied' : ''}`}
          onClick={onQuickCopy}
          aria-label="复制提示词"
        >
          {isCopied ? <Check size={12} /> : <Copy size={12} />}
          <span>{isCopied ? '已复制' : '复制提示词'}</span>
        </button>
      )}

      {item.media_type === 'video' ? (
        item.media_url ? (
          <video
            ref={videoRef}
            src={item.media_url}
            poster={item.cover_url || undefined}
            muted
            loop
            playsInline
            preload={hovered ? 'auto' : 'metadata'}
            className="pcl-card-media"
          />
        ) : (
          <div className="cinema-card-audio-stage">
            <Film size={24} />
          </div>
        )
      ) : item.media_type === 'image' ? (
        item.media_url || item.cover_url ? (
          <img
            src={item.cover_url || item.media_url}
            alt={item.title}
            loading="lazy"
            className="pcl-card-media"
          />
        ) : (
          <div className="cinema-card-audio-stage">
            <ImageIcon size={24} />
          </div>
        )
      ) : (
        <div className="cinema-card-audio-stage">
          <div className={`cinema-card-wave ${isPlayingAudio ? 'is-playing' : ''}`}>
            <span style={{ height: isPlayingAudio ? 18 : 10 }} />
            <span style={{ height: isPlayingAudio ? 24 : 16 }} />
            <span style={{ height: isPlayingAudio ? 14 : 22 }} />
            <span style={{ height: isPlayingAudio ? 26 : 12 }} />
            <span style={{ height: isPlayingAudio ? 16 : 18 }} />
            <span style={{ height: isPlayingAudio ? 22 : 11 }} />
            <span style={{ height: isPlayingAudio ? 15 : 19 }} />
          </div>
          <button
            type="button"
            className="cinema-card-play-btn"
            aria-label={isPlayingAudio ? '暂停试听' : '快捷试听'}
            onClick={onToggleAudio}
          >
            {isPlayingAudio ? <Pause size={16} /> : item.media_type === 'music' ? <Music size={16} /> : <Play size={16} />}
          </button>
        </div>
      )}

      <div className="pcl-card-scrim" />
      <div className="pcl-card-caption">
        <div className="pcl-card-title">{item.title}</div>
        {item.category_name && (
          <div className="pcl-card-sub">{item.category_name}</div>
        )}
      </div>
    </div>
  )
}

function CategoryManagerModal({
  categories,
  toast,
  onClose,
  onChanged,
}: {
  categories: PromptCaseCategory[]
  toast: (msg: string) => void
  onClose: () => void
  onChanged: () => Promise<void>
}) {
  const [newName, setNewName] = useState('')
  const [editingId, setEditingId] = useState<string | null>(null)
  const [editingName, setEditingName] = useState('')
  const [busy, setBusy] = useState(false)

  const handleAdd = async () => {
    if (!newName.trim()) return
    setBusy(true)
    try {
      await createPromptCaseCategory({ name: newName.trim() })
      setNewName('')
      toast('分类已添加')
      await onChanged()
    } catch (e) {
      toast(e instanceof Error ? e.message : '新增分类失败')
    } finally {
      setBusy(false)
    }
  }

  const handleRename = async (id: string) => {
    if (!editingName.trim()) return
    setBusy(true)
    try {
      await updatePromptCaseCategory(id, { name: editingName.trim() })
      setEditingId(null)
      toast('分类已重命名')
      await onChanged()
    } catch (e) {
      toast(e instanceof Error ? e.message : '更新分类失败')
    } finally {
      setBusy(false)
    }
  }

  const handleMove = async (idx: number, dir: -1 | 1) => {
    const nextIdx = idx + dir
    if (nextIdx < 0 || nextIdx >= categories.length) return
    const next = [...categories]
    const [moved] = next.splice(idx, 1)
    next.splice(nextIdx, 0, moved)
    setBusy(true)
    try {
      await reorderPromptCaseCategories(next.map((c) => c.id))
      await onChanged()
    } catch (e) {
      toast(e instanceof Error ? e.message : '排序失败')
    } finally {
      setBusy(false)
    }
  }

  const handleDelete = async (cat: PromptCaseCategory) => {
    setBusy(true)
    try {
      await deletePromptCaseCategory(cat.id)
      toast(`已删除分类「${cat.name}」`)
      await onChanged()
    } catch (e) {
      toast(e instanceof Error ? e.message : '删除分类失败')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="pcl-modal-mask" onClick={onClose}>
      <div className="pcl-modal is-compact" onClick={(e) => e.stopPropagation()}>
        <div className="pcl-modal-head">
          <h3 className="pcl-modal-title">分类管理</h3>
          <button type="button" className="pcl-icon-btn" onClick={onClose}>
            <X size={16} />
          </button>
        </div>

        <div className="pcl-modal-body">
          {categories.map((cat, idx) => (
            <div key={cat.id} className="pcl-cat-row">
              {editingId === cat.id ? (
                <>
                  <input
                    className="pcl-input"
                    value={editingName}
                    onChange={(e) => setEditingName(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') void handleRename(cat.id)
                    }}
                  />
                  <button
                    type="button"
                    className="pcl-icon-btn"
                    disabled={busy}
                    onClick={() => void handleRename(cat.id)}
                  >
                    <Check size={14} />
                  </button>
                </>
              ) : (
                <>
                  <span style={{ flex: 1, fontSize: 13 }}>{cat.name}</span>
                  <span className="pcl-cat-count">{cat.case_count}</span>
                  <button
                    type="button"
                    className="pcl-icon-btn"
                    disabled={busy || idx === 0}
                    onClick={() => void handleMove(idx, -1)}
                    title="上移"
                  >
                    <ArrowUp size={13} />
                  </button>
                  <button
                    type="button"
                    className="pcl-icon-btn"
                    disabled={busy || idx === categories.length - 1}
                    onClick={() => void handleMove(idx, 1)}
                    title="下移"
                  >
                    <ArrowDown size={13} />
                  </button>
                  <button
                    type="button"
                    className="pcl-icon-btn"
                    onClick={() => {
                      setEditingId(cat.id)
                      setEditingName(cat.name)
                    }}
                    title="重命名"
                  >
                    <Pencil size={13} />
                  </button>
                  <button
                    type="button"
                    className="pcl-icon-btn is-danger"
                    disabled={busy}
                    onClick={() => void handleDelete(cat)}
                    title="删除分类"
                  >
                    <Trash2 size={13} />
                  </button>
                </>
              )}
            </div>
          ))}

          <div style={{ display: 'flex', gap: 8, marginTop: 6 }}>
            <input
              className="pcl-input"
              placeholder="输入新分类名称…"
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') void handleAdd()
              }}
            />
            <button
              type="button"
              className="pcl-admin-add"
              disabled={busy || !newName.trim()}
              onClick={() => void handleAdd()}
            >
              添加
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}

function CaseEditorModal({
  categories,
  initial,
  toast,
  onClose,
  onSaved,
}: {
  categories: PromptCaseCategory[]
  initial: PromptCaseItem | null
  toast: (msg: string) => void
  onClose: () => void
  onSaved: (item: PromptCaseItem) => Promise<void>
}) {
  const [title, setTitle] = useState(initial?.title || '')
  const [categoryId, setCategoryId] = useState(initial?.category_id || categories[0]?.id || '')
  const [mediaType, setMediaType] = useState<PromptCaseMediaType>(initial?.media_type || 'video')
  const [mediaUrl, setMediaUrl] = useState(initial?.raw_media_url || initial?.media_url || '')
  const [coverUrl, setCoverUrl] = useState(initial?.raw_cover_url || initial?.cover_url || '')
  const [durationSec, setDurationSec] = useState(initial?.duration_sec != null ? String(initial.duration_sec) : '')
  const [aspectRatio, setAspectRatio] = useState(initial?.aspect_ratio || '16:9')
  const [modelHint, setModelHint] = useState(initial?.model_hint || '')
  const [tagsText, setTagsText] = useState((initial?.tags || []).join(', '))
  const [videoPrompt, setVideoPrompt] = useState(initial?.video_prompt || '')
  const [imagePrompt, setImagePrompt] = useState(initial?.image_prompt || '')
  const [refAssets, setRefAssets] = useState<Array<{ kind: PromptCaseRefKind; label: string; url: string }>>(
    (initial?.ref_assets || []).map((r) => ({ kind: r.kind, label: r.label, url: r.raw_url || r.url })),
  )
  const [saving, setSaving] = useState(false)
  const [uploading, setUploading] = useState(false)

  const handleUploadFile = async (
    file: File | undefined,
    onDone: (url: string) => void,
  ) => {
    if (!file) return
    setUploading(true)
    try {
      const res = await uploadPromptCaseMedia(file)
      onDone(res.raw_url || res.url)
      toast('媒体上传成功')
    } catch (e) {
      toast(e instanceof Error ? e.message : '上传失败')
    } finally {
      setUploading(false)
    }
  }

  const handleSubmit = async () => {
    if (!title.trim()) {
      toast('请填写案例标题')
      return
    }
    setSaving(true)
    try {
      const payload: PromptCaseInput = {
        title: title.trim(),
        category_id: categoryId || null,
        media_type: mediaType,
        media_url: mediaUrl.trim(),
        cover_url: coverUrl.trim(),
        duration_sec: durationSec.trim() ? Number(durationSec) : null,
        aspect_ratio: aspectRatio.trim(),
        model_hint: modelHint.trim(),
        tags: tagsText
          .split(/[,，\n#]+/)
          .map((x) => x.trim())
          .filter(Boolean),
        video_prompt: videoPrompt.trim(),
        image_prompt: imagePrompt.trim(),
        ref_assets: refAssets.filter((r) => r.url.trim()),
      }
      const saved = initial
        ? await updatePromptCase(initial.id, payload)
        : await createPromptCase(payload)
      toast(initial ? '案例已更新' : '案例已创建')
      await onSaved(saved)
    } catch (e) {
      toast(e instanceof Error ? e.message : '保存失败')
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="pcl-modal-mask" onClick={onClose}>
      <div className="pcl-modal" onClick={(e) => e.stopPropagation()}>
        <div className="pcl-modal-head">
          <h3 className="pcl-modal-title">{initial ? '编辑案例' : '新增案例'}</h3>
          <button type="button" className="pcl-icon-btn" onClick={onClose}>
            <X size={16} />
          </button>
        </div>

        <div className="pcl-modal-body">
          <div className="pcl-field">
            <label>案例标题 *</label>
            <input
              className="pcl-input"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="例如：液态金属流体粒子炸裂转场"
            />
          </div>

          <div className="pcl-row-2">
            <div className="pcl-field">
              <label>所属分类</label>
              <select
                className="pcl-select"
                value={categoryId}
                onChange={(e) => setCategoryId(e.target.value)}
              >
                <option value="">未分类</option>
                {categories.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
            </div>
            <div className="pcl-field">
              <label>成品类型</label>
              <select
                className="pcl-select"
                value={mediaType}
                onChange={(e) => setMediaType(e.target.value as PromptCaseMediaType)}
              >
                <option value="video">视频</option>
                <option value="image">图片</option>
                <option value="music">音乐</option>
                <option value="audio">音频</option>
              </select>
            </div>
          </div>

          <div className="pcl-field">
            <label>成品媒体 URL（支持直接上传到 /case-media/）</label>
            <div style={{ display: 'flex', gap: 8 }}>
              <input
                className="pcl-input"
                value={mediaUrl}
                onChange={(e) => setMediaUrl(e.target.value)}
                placeholder="/case-media/... 或 https://..."
              />
              <label className="pcl-admin-link" style={{ display: 'inline-flex', alignItems: 'center', gap: 4, whiteSpace: 'nowrap' }}>
                <Upload size={13} />
                <span>{uploading ? '上传中' : '上传'}</span>
                <input
                  type="file"
                  style={{ display: 'none' }}
                  onChange={(e) => void handleUploadFile(e.target.files?.[0], setMediaUrl)}
                />
              </label>
            </div>
          </div>

          <div className="pcl-row-2">
            <div className="pcl-field">
              <label>封面图 URL（可选）</label>
              <input
                className="pcl-input"
                value={coverUrl}
                onChange={(e) => setCoverUrl(e.target.value)}
                placeholder="/case-media/..."
              />
            </div>
            <div className="pcl-field">
              <label>推荐模型 / 规格</label>
              <input
                className="pcl-input"
                value={modelHint}
                onChange={(e) => setModelHint(e.target.value)}
                placeholder="例如：Seedance 2.5 / Kling v3"
              />
            </div>
          </div>

          <div className="pcl-row-2">
            <div className="pcl-field">
              <label>时长（秒，可选）</label>
              <input
                className="pcl-input"
                type="number"
                step="0.1"
                value={durationSec}
                onChange={(e) => setDurationSec(e.target.value)}
                placeholder="5.0"
              />
            </div>
            <div className="pcl-field">
              <label>画幅比例</label>
              <input
                className="pcl-input"
                value={aspectRatio}
                onChange={(e) => setAspectRatio(e.target.value)}
                placeholder="16:9"
              />
            </div>
          </div>

          <div className="pcl-field">
            <label>标签（逗号分隔）</label>
            <input
              className="pcl-input"
              value={tagsText}
              onChange={(e) => setTagsText(e.target.value)}
              placeholder="流体, 粒子特效, 慢动作"
            />
          </div>

          <div className="pcl-field">
            <label>视频提示词（video_prompt）</label>
            <textarea
              className="pcl-textarea"
              value={videoPrompt}
              onChange={(e) => setVideoPrompt(e.target.value)}
              placeholder="输入完整视频生成提示词…"
            />
          </div>

          <div className="pcl-field">
            <label>图片提示词（image_prompt）</label>
            <textarea
              className="pcl-textarea"
              value={imagePrompt}
              onChange={(e) => setImagePrompt(e.target.value)}
              placeholder="输入首帧/参考图生图提示词…"
            />
          </div>

          <div className="pcl-field">
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
              <label>参考素材（参考图 / 音频 / 视频）</label>
              <button
                type="button"
                className="pcl-admin-link"
                onClick={() =>
                  setRefAssets((prev) => [...prev, { kind: 'image_ref', label: '生图参考图', url: '' }])
                }
              >
                + 添加参考素材
              </button>
            </div>
            {refAssets.map((ref, idx) => (
              <div key={idx} style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                <select
                  className="pcl-select"
                  style={{ width: 130 }}
                  value={ref.kind}
                  onChange={(e) =>
                    setRefAssets((prev) =>
                      prev.map((x, i) => (i === idx ? { ...x, kind: e.target.value as PromptCaseRefKind } : x)),
                    )
                  }
                >
                  <option value="image_ref">生图参考图</option>
                  <option value="video_ref_image">视频参考图</option>
                  <option value="ref_audio">参考音频</option>
                  <option value="ref_video">参考视频</option>
                </select>
                <input
                  className="pcl-input"
                  style={{ width: 130 }}
                  value={ref.label}
                  onChange={(e) =>
                    setRefAssets((prev) =>
                      prev.map((x, i) => (i === idx ? { ...x, label: e.target.value } : x)),
                    )
                  }
                  placeholder="标签"
                />
                <input
                  className="pcl-input"
                  value={ref.url}
                  onChange={(e) =>
                    setRefAssets((prev) =>
                      prev.map((x, i) => (i === idx ? { ...x, url: e.target.value } : x)),
                    )
                  }
                  placeholder="素材 URL"
                />
                <label className="pcl-icon-btn" title="上传素材">
                  <Upload size={13} />
                  <input
                    type="file"
                    style={{ display: 'none' }}
                    onChange={(e) =>
                      void handleUploadFile(e.target.files?.[0], (u) =>
                        setRefAssets((prev) =>
                          prev.map((x, i) => (i === idx ? { ...x, url: u } : x)),
                        ),
                      )
                    }
                  />
                </label>
                <button
                  type="button"
                  className="pcl-icon-btn is-danger"
                  onClick={() => setRefAssets((prev) => prev.filter((_, i) => i !== idx))}
                >
                  <Trash2 size={13} />
                </button>
              </div>
            ))}
          </div>
        </div>

        <div className="pcl-modal-foot">
          <button type="button" className="pcl-admin-link" onClick={onClose}>
            取消
          </button>
          <button
            type="button"
            className="pcl-admin-add"
            disabled={saving || uploading}
            onClick={() => void handleSubmit()}
          >
            {saving ? '保存中…' : '保存案例'}
          </button>
        </div>
      </div>
    </div>
  )
}
