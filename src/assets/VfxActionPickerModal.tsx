import { useCallback, useEffect, useState } from 'react'
import { Check, ExternalLink, Film, Plus, Sparkles, X } from 'lucide-react'
import {
  importCaseToVfxActionApi,
  importPackItemToVfxActionApi,
  listPublicVfxActionPacksApi,
  type PublicVfxActionPackItem,
  type VfxActionKind,
} from './vfxActionApi'
import { fetchPromptCases, type PromptCaseItem } from '../promptLens/promptCasesApi'
import './vfxAction.css'

type Props = {
  projectName: string
  kind: VfxActionKind
  toast: (msg: string) => void
  onClose: () => void
  onImported: () => void
  onOpenFullCaseLibrary?: () => void
}

export default function VfxActionPickerModal({
  projectName,
  kind,
  toast,
  onClose,
  onImported,
  onOpenFullCaseLibrary,
}: Props) {
  const [sourceTab, setSourceTab] = useState<'packs' | 'cases'>('packs')
  const [packCategory, setPackCategory] = useState('全部')
  const [packCategories, setPackCategories] = useState<string[]>([])
  const [packItems, setPackItems] = useState<PublicVfxActionPackItem[]>([])
  const [caseItems, setCaseItems] = useState<PromptCaseItem[]>([])
  const [loading, setLoading] = useState(false)
  const [importedIds, setImportedIds] = useState<Record<string, boolean>>({})
  const [busyId, setBusyId] = useState('')

  const loadPacks = useCallback(async () => {
    setLoading(true)
    try {
      const res = await listPublicVfxActionPacksApi({
        kind,
        category: packCategory === '全部' ? '' : packCategory,
      })
      setPackItems(res.items || [])
      setPackCategories(res.categories || [])
    } catch (e) {
      toast(e instanceof Error ? e.message : '加载公共参考视频包失败')
    } finally {
      setLoading(false)
    }
  }, [kind, packCategory, toast])

  const loadCases = useCallback(async () => {
    setLoading(true)
    try {
      const res = await fetchPromptCases({
        page: 1,
        pageSize: 36,
      })
      setCaseItems((res.items || []).filter((c) => c.media_type === 'video' || c.media_type === 'image'))
    } catch (e) {
      toast(e instanceof Error ? e.message : '加载案例库视频失败')
    } finally {
      setLoading(false)
    }
  }, [toast])

  useEffect(() => {
    if (sourceTab === 'packs') void loadPacks()
    else void loadCases()
  }, [sourceTab, loadPacks, loadCases])

  const handleImportPack = async (item: PublicVfxActionPackItem) => {
    if (busyId === item.id || importedIds[item.id]) return
    if (!projectName) {
      toast('请先打开一个项目')
      return
    }
    setBusyId(item.id)
    try {
      await importPackItemToVfxActionApi(projectName, { packId: item.id, kind })
      setImportedIds((prev) => ({ ...prev, [item.id]: true }))
      toast(`已收进当前项目：${item.name}`)
      onImported()
    } catch (e) {
      toast(e instanceof Error ? e.message : '收进项目失败')
    } finally {
      setBusyId('')
    }
  }

  const handleImportCase = async (item: PromptCaseItem) => {
    if (busyId === item.id || importedIds[item.id]) return
    if (!projectName) {
      toast('请先打开一个项目')
      return
    }
    setBusyId(item.id)
    try {
      await importCaseToVfxActionApi(projectName, {
        caseId: item.id,
        kind,
        name: item.title,
        mediaType: item.media_type === 'image' ? 'image' : 'video',
        mediaUrl: item.media_url,
        posterUrl: item.cover_url || '',
        prompt: item.video_prompt || item.image_prompt || '',
        durationSec: item.duration_sec || 0,
      })
      setImportedIds((prev) => ({ ...prev, [item.id]: true }))
      toast(`已收进当前项目：${item.title}`)
      onImported()
    } catch (e) {
      toast(e instanceof Error ? e.message : '收进项目失败')
    } finally {
      setBusyId('')
    }
  }

  return (
    <div className="va-modal-mask" onClick={onClose}>
      <div className="va-modal va-picker-modal" onClick={(e) => e.stopPropagation()}>
        <div className="va-modal-head">
          <div className="va-picker-title">
            <Sparkles size={16} />
            <h3>挑选参考视频 · {kind === 'vfx' ? '特效与特技' : '动作与武术'}</h3>
          </div>
          <div className="va-picker-head-actions">
            {onOpenFullCaseLibrary ? (
              <button
                type="button"
                className="va-btn-ghost va-picker-link-btn"
                onClick={() => {
                  onClose()
                  onOpenFullCaseLibrary()
                }}
              >
                <ExternalLink size={12} />
                打开完整案例库
              </button>
            ) : null}
            <button type="button" className="va-micro-btn" onClick={onClose} aria-label="关闭">
              <X size={14} />
            </button>
          </div>
        </div>

        <div className="va-picker-bar">
          <div className="va-cat-flow" role="tablist" aria-label="参考视频来源">
            <button
              type="button"
              role="tab"
              aria-selected={sourceTab === 'packs'}
              className={`va-cat-chip ${sourceTab === 'packs' ? 'is-active' : ''}`}
              onClick={() => setSourceTab('packs')}
            >
              公共参考视频包
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={sourceTab === 'cases'}
              className={`va-cat-chip ${sourceTab === 'cases' ? 'is-active' : ''}`}
              onClick={() => setSourceTab('cases')}
            >
              案例库视频
            </button>
          </div>
        </div>

        {sourceTab === 'packs' && packCategories.length > 0 ? (
          <div className="va-cat-flow" role="tablist" aria-label="分类筛选">
            {['全部', ...packCategories].map((c) => (
              <button
                key={c}
                type="button"
                role="tab"
                aria-selected={packCategory === c}
                className={`va-cat-chip ${packCategory === c ? 'is-active' : ''}`}
                onClick={() => setPackCategory(c)}
              >
                {c}
              </button>
            ))}
          </div>
        ) : null}

        {loading ? (
          <div className="va-empty va-picker-empty">
            <p>正在加载参考视频…</p>
          </div>
        ) : sourceTab === 'packs' ? (
          packItems.length === 0 ? (
            <div className="va-empty va-picker-empty">
              <p>当前分类暂无公共参考视频。</p>
            </div>
          ) : (
            <div className="va-picker-grid">
              {packItems.map((item) => {
                const done = Boolean(importedIds[item.id])
                const busy = busyId === item.id
                return (
                  <article
                    key={item.id}
                    className={`va-card is-action va-picker-card ${done ? 'is-imported' : ''}`}
                    onClick={() => void handleImportPack(item)}
                    onMouseEnter={(e) => {
                      const v = e.currentTarget.querySelector('video')
                      if (v) void v.play().catch(() => {})
                    }}
                    onMouseLeave={(e) => {
                      const v = e.currentTarget.querySelector('video')
                      if (v) {
                        v.pause()
                        v.currentTime = 0
                      }
                    }}
                  >
                    {item.mediaUrl ? (
                      <video
                        className="va-card-media"
                        src={item.mediaUrl}
                        poster={item.posterUrl || undefined}
                        muted
                        loop
                        playsInline
                        preload="metadata"
                      />
                    ) : (
                      <div className="va-card-placeholder">
                        <Film size={20} />
                      </div>
                    )}
                    <span className="va-card-badge">
                      {item.sourceType.includes('bvh') ? '白模动捕' : item.category || '免版税'}
                    </span>
                    <div className="va-card-hover-actions va-picker-card-actions">
                      <button
                        type="button"
                        className="va-micro-btn"
                        disabled={busy || done}
                        onClick={(e) => {
                          e.stopPropagation()
                          void handleImportPack(item)
                        }}
                      >
                        {done ? <Check size={11} /> : <Plus size={11} />}
                        {done ? '已收进' : busy ? '收进中…' : '收进项目'}
                      </button>
                    </div>
                    <div className="va-card-footer">
                      <div className="va-picker-card-meta">
                        <div className="va-card-title">{item.name}</div>
                        <div className="va-card-sub">
                          {[item.category, item.martialStyle, ...(item.tags || []).slice(0, 2)]
                            .filter(Boolean)
                            .join(' · ')}
                        </div>
                      </div>
                    </div>
                  </article>
                )
              })}
            </div>
          )
        ) : caseItems.length === 0 ? (
          <div className="va-empty va-picker-empty">
            <p>案例库暂无可用视频。</p>
          </div>
        ) : (
          <div className="va-picker-grid">
            {caseItems.map((item) => {
              const done = Boolean(importedIds[item.id])
              const busy = busyId === item.id
              return (
                <article
                  key={item.id}
                  className={`va-card is-action va-picker-card ${done ? 'is-imported' : ''}`}
                  onClick={() => void handleImportCase(item)}
                  onMouseEnter={(e) => {
                    const v = e.currentTarget.querySelector('video')
                    if (v) void v.play().catch(() => {})
                  }}
                  onMouseLeave={(e) => {
                    const v = e.currentTarget.querySelector('video')
                    if (v) {
                      v.pause()
                      v.currentTime = 0
                    }
                  }}
                >
                  {item.media_type === 'video' ? (
                    <video
                      className="va-card-media"
                      src={item.media_url}
                      poster={item.cover_url || undefined}
                      muted
                      loop
                      playsInline
                      preload="metadata"
                    />
                  ) : (
                    <img
                      className="va-card-media"
                      src={item.media_url || item.cover_url}
                      alt={item.title}
                      loading="lazy"
                    />
                  )}
                  {item.category_name ? (
                    <span className="va-card-badge">{item.category_name}</span>
                  ) : null}
                  <div className="va-card-hover-actions va-picker-card-actions">
                    <button
                      type="button"
                      className="va-micro-btn"
                      disabled={busy || done}
                      onClick={(e) => {
                        e.stopPropagation()
                        void handleImportCase(item)
                      }}
                    >
                      {done ? <Check size={11} /> : <Plus size={11} />}
                      {done ? '已收进' : busy ? '收进中…' : '收进项目'}
                    </button>
                  </div>
                  <div className="va-card-footer">
                    <div className="va-picker-card-meta">
                      <div className="va-card-title">{item.title}</div>
                      <div className="va-card-sub">
                        {item.video_prompt || item.image_prompt || item.category_name || '案例库'}
                      </div>
                    </div>
                  </div>
                </article>
              )
            })}
          </div>
        )}
      </div>
    </div>
  )
}
