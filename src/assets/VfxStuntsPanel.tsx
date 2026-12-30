import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Check, Copy, Film, Plus, Search, Sparkles, Trash2, Upload, X } from 'lucide-react'
import {
  createVfxActionAssetApi,
  deleteVfxActionAssetApi,
  INTENSITY_LABELS,
  listPublicVfxActionPacksApi,
  listVfxActionAssetsApi,
  publicPackToVfxActionAsset,
  updateVfxActionAssetApi,
  uploadVfxActionMediaApi,
  VFX_CATEGORIES,
  type VfxActionAsset,
  type VfxIntensity,
} from './vfxActionApi'
import './vfxAction.css'

type Props = {
  projectName: string
  toast: (msg: string) => void
  onCountChange?: (count: number) => void
  onOpenCaseLibrary?: () => void
  onAddAssetCard?: (input: { title: string; kind: string; url: string }) => void
}

function formatSec(sec: number): string {
  if (!sec || !Number.isFinite(sec) || sec <= 0) return ''
  const s = Math.round(sec)
  const m = Math.floor(s / 60)
  const r = s % 60
  return `${m}:${String(r).padStart(2, '0')}`
}

function matchesQuery(item: VfxActionAsset, q: string): boolean {
  if (!q) return true
  const needle = q.toLowerCase()
  const hay = [item.name, item.category, item.prompt, ...(item.tags || [])].join(' ').toLowerCase()
  return hay.includes(needle)
}

export default function VfxStuntsPanel({
  projectName,
  toast,
  onCountChange,
  onAddAssetCard,
}: Props) {
  const [projectAssets, setProjectAssets] = useState<VfxActionAsset[]>([])
  const [projectTotal, setProjectTotal] = useState(0)
  const [publicAssets, setPublicAssets] = useState<VfxActionAsset[]>([])
  const [publicCategories, setPublicCategories] = useState<string[]>([])
  const [loading, setLoading] = useState(false)
  const [category, setCategory] = useState<string>('全部')
  const [query, setQuery] = useState('')
  const [copiedId, setCopiedId] = useState('')

  const [modalOpen, setModalOpen] = useState(false)
  const [editing, setEditing] = useState<VfxActionAsset | null>(null)
  const [viewingPublic, setViewingPublic] = useState<VfxActionAsset | null>(null)
  const [formName, setFormName] = useState('')
  const [formCategory, setFormCategory] = useState<string>(VFX_CATEGORIES[0])
  const [formIntensity, setFormIntensity] = useState<VfxIntensity>('normal')
  const [formMediaType, setFormMediaType] = useState<'video' | 'image'>('video')
  const [formMediaUrl, setFormMediaUrl] = useState('')
  const [formPrompt, setFormPrompt] = useState('')
  const [saving, setSaving] = useState(false)
  const [uploading, setUploading] = useState(false)
  const fileInputRef = useRef<HTMLInputElement | null>(null)

  const loadPublicPacks = useCallback(async () => {
    try {
      const res = await listPublicVfxActionPacksApi({ kind: 'vfx' })
      setPublicAssets((res.items || []).map(publicPackToVfxActionAsset))
      setPublicCategories(res.categories || [])
    } catch (e) {
      toast(e instanceof Error ? e.message : '加载公共特效参考库失败')
    }
  }, [toast])

  useEffect(() => {
    void loadPublicPacks()
  }, [loadPublicPacks])

  const loadProjectAssets = useCallback(async () => {
    if (!projectName) return
    setLoading(true)
    try {
      const res = await listVfxActionAssetsApi(projectName, {
        kind: 'vfx',
        category: category === '全部' ? '' : category,
        q: query.trim(),
      })
      setProjectAssets(res.assets || [])
      setProjectTotal(res.counts?.vfx ?? (res.assets || []).length)
    } catch (e) {
      toast(e instanceof Error ? e.message : '加载项目特效库失败')
    } finally {
      setLoading(false)
    }
  }, [projectName, category, query, toast])

  useEffect(() => {
    const t = window.setTimeout(() => {
      void loadProjectAssets()
    }, 120)
    return () => window.clearTimeout(t)
  }, [loadProjectAssets])

  useEffect(() => {
    onCountChange?.(projectTotal + publicAssets.length)
  }, [projectTotal, publicAssets.length, onCountChange])

  const allCategories = useMemo(() => {
    const merged = new Set<string>([...VFX_CATEGORIES, ...publicCategories])
    return ['全部', ...Array.from(merged)]
  }, [publicCategories])

  const visibleAssets = useMemo(() => {
    const trimmed = query.trim()
    const filteredPublic = publicAssets.filter((item) => {
      if (category !== '全部' && item.category !== category) return false
      return matchesQuery(item, trimmed)
    })
    return [...projectAssets, ...filteredPublic]
  }, [projectAssets, publicAssets, category, query])

  const openCreate = () => {
    setEditing(null)
    setFormName('')
    setFormCategory(category === '全部' ? VFX_CATEGORIES[0] : category)
    setFormIntensity('normal')
    setFormMediaType('video')
    setFormMediaUrl('')
    setFormPrompt('')
    setModalOpen(true)
  }

  const openCard = (item: VfxActionAsset) => {
    if (item.isPublic) {
      setViewingPublic(item)
      return
    }
    setEditing(item)
    setFormName(item.name)
    setFormCategory(item.category || VFX_CATEGORIES[0])
    setFormIntensity(item.intensity || 'normal')
    setFormMediaType(item.mediaType || 'video')
    setFormMediaUrl(item.mediaUrl || '')
    setFormPrompt(item.prompt || '')
    setModalOpen(true)
  }

  const handleUploadFile = async (file: File) => {
    if (!projectName) return
    setUploading(true)
    try {
      const saved = await uploadVfxActionMediaApi(projectName, file)
      setFormMediaType(saved.mediaType)
      setFormMediaUrl(saved.mediaUrl)
      if (!formName.trim()) {
        setFormName(file.name.replace(/\.[^.]+$/, ''))
      }
      toast('参考素材已上传')
    } catch (e) {
      toast(e instanceof Error ? e.message : '上传失败')
    } finally {
      setUploading(false)
    }
  }

  const handleSave = async () => {
    if (!projectName) return
    if (!formName.trim()) {
      toast('请填写特效名称')
      return
    }
    setSaving(true)
    try {
      if (editing) {
        await updateVfxActionAssetApi(projectName, editing.id, {
          name: formName.trim(),
          category: formCategory,
          intensity: formIntensity,
          mediaType: formMediaType,
          mediaUrl: formMediaUrl.trim(),
          prompt: formPrompt.trim(),
        })
        toast('特效资产已更新')
      } else {
        await createVfxActionAssetApi(projectName, {
          kind: 'vfx',
          name: formName.trim(),
          category: formCategory,
          intensity: formIntensity,
          mediaType: formMediaType,
          mediaUrl: formMediaUrl.trim(),
          prompt: formPrompt.trim(),
          sourceType: 'upload',
        })
        toast('已新增特效资产')
      }
      setModalOpen(false)
      await loadProjectAssets()
    } catch (e) {
      toast(e instanceof Error ? e.message : '保存失败')
    } finally {
      setSaving(false)
    }
  }

  const handleDelete = async (item: VfxActionAsset) => {
    if (!projectName || item.isPublic) return
    try {
      await deleteVfxActionAssetApi(projectName, item.id)
      toast('已删除特效资产')
      setModalOpen(false)
      await loadProjectAssets()
    } catch (e) {
      toast(e instanceof Error ? e.message : '删除失败')
    }
  }

  const handleCopyPrompt = async (item: VfxActionAsset) => {
    if (!item.prompt) {
      toast('该特效暂无提示词')
      return
    }
    try {
      await navigator.clipboard.writeText(item.prompt)
      setCopiedId(item.id)
      window.setTimeout(() => setCopiedId((prev) => (prev === item.id ? '' : prev)), 1500)
    } catch {
      toast('复制失败')
    }
  }

  return (
    <div className="va-shell" data-vfx-stunts-panel>
      <div className="va-topbar">
        <div className="va-search-pill">
          <Search size={14} aria-hidden="true" />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="搜索流体、粒子、雷电、子弹时间、威亚…"
          />
          {query ? (
            <button type="button" className="va-micro-btn" onClick={() => setQuery('')} aria-label="清空搜索">
              <X size={12} />
            </button>
          ) : null}
        </div>
        <div className="va-topbar-actions">
          <button type="button" className="va-btn-primary" onClick={openCreate}>
            <Plus size={14} />
            本地上传 / 新建
          </button>
        </div>
      </div>

      <div className="va-cat-flow" role="tablist" aria-label="特效分类">
        {allCategories.map((cat) => (
          <button
            key={cat}
            type="button"
            role="tab"
            aria-selected={category === cat}
            className={`va-cat-chip ${category === cat ? 'is-active' : ''}`}
            onClick={() => setCategory(cat)}
          >
            {cat}
          </button>
        ))}
      </div>

      {loading && visibleAssets.length === 0 ? (
        <div className="va-empty">
          <p>正在加载特效与特技参考库…</p>
        </div>
      ) : visibleAssets.length === 0 ? (
        <div className="va-empty">
          <Sparkles size={28} />
          <h3>没有匹配的特效参考视频</h3>
          <p>可以切换分类或清空搜索词，也可以上传本地特效参考素材。</p>
          <div className="va-empty-actions">
            {category !== '全部' || query.trim() ? (
              <button
                type="button"
                className="va-btn-ghost"
                onClick={() => {
                  setCategory('全部')
                  setQuery('')
                }}
              >
                重置筛选
              </button>
            ) : null}
            <button type="button" className="va-btn-primary" onClick={openCreate}>
              <Upload size={14} />
              本地上传 / 新建
            </button>
          </div>
        </div>
      ) : (
        <div className="va-vfx-grid">
          {visibleAssets.map((item) => (
            <article
              key={item.id}
              className="va-card"
              onClick={() => openCard(item)}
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
                item.mediaType === 'video' ? (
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
                  <img className="va-card-media" src={item.mediaUrl} alt={item.name} loading="lazy" />
                )
              ) : (
                <div className="va-card-placeholder">
                  <Film size={22} />
                  <span>暂无参考画面</span>
                </div>
              )}

              <span className="va-card-badge">
                {item.isPublic
                  ? formatSec(item.durationSec)
                    ? `公共参考 · ${formatSec(item.durationSec)}`
                    : '公共参考'
                  : formatSec(item.durationSec) || '项目自定义'}
              </span>

              <div className="va-card-hover-actions" onClick={(e) => e.stopPropagation()}>
                <button
                  type="button"
                  className="va-micro-btn"
                  onClick={() => void handleCopyPrompt(item)}
                >
                  {copiedId === item.id ? <Check size={11} /> : <Copy size={11} />}
                  {copiedId === item.id ? '已复制' : '复制 Prompt'}
                </button>
                {onAddAssetCard && item.mediaUrl ? (
                  <button
                    type="button"
                    className="va-micro-btn"
                    onClick={() => {
                      onAddAssetCard({
                        title: item.name,
                        kind: item.mediaType === 'video' ? 'video' : 'image',
                        url: item.mediaUrl,
                      })
                      toast(`已将「${item.name}」发送到画布`)
                    }}
                  >
                    一键引用
                  </button>
                ) : null}
              </div>

              <div className="va-card-footer">
                <div className="va-card-meta">
                  <div className="va-card-title">{item.name}</div>
                  <div className="va-card-sub">
                    {item.category || '未分类'}
                    {!item.isPublic ? ` · ${INTENSITY_LABELS[item.intensity] || '标准'}` : ''}
                  </div>
                </div>
              </div>
            </article>
          ))}
        </div>
      )}

      {viewingPublic ? (
        <div className="va-modal-mask" onClick={() => setViewingPublic(null)}>
          <div className="va-modal" onClick={(e) => e.stopPropagation()}>
            <div className="va-modal-head">
              <div className="va-picker-title">
                <h3>{viewingPublic.name}</h3>
                <span className="va-readonly-pill">公共参考 · 只读</span>
              </div>
              <button type="button" className="va-micro-btn" onClick={() => setViewingPublic(null)}>
                <X size={14} />
              </button>
            </div>
            {viewingPublic.mediaUrl ? (
              <video
                className="va-preview-video"
                src={viewingPublic.mediaUrl}
                poster={viewingPublic.posterUrl || undefined}
                controls
                muted
                loop
                playsInline
              />
            ) : null}
            <div className="va-field">
              <label>核心物理与光影 Prompt</label>
              <textarea rows={4} value={viewingPublic.prompt || '暂无提示词'} readOnly />
            </div>
            <div className="va-modal-foot">
              <button
                type="button"
                className="va-btn-ghost"
                onClick={() => void handleCopyPrompt(viewingPublic)}
              >
                {copiedId === viewingPublic.id ? <Check size={13} /> : <Copy size={13} />}
                {copiedId === viewingPublic.id ? '已复制' : '复制 Prompt'}
              </button>
              {onAddAssetCard && viewingPublic.mediaUrl ? (
                <button
                  type="button"
                  className="va-btn-primary"
                  onClick={() => {
                    onAddAssetCard({
                      title: viewingPublic.name,
                      kind: 'video',
                      url: viewingPublic.mediaUrl,
                    })
                    toast(`已将「${viewingPublic.name}」发送到画布`)
                    setViewingPublic(null)
                  }}
                >
                  一键引用到画布
                </button>
              ) : null}
            </div>
          </div>
        </div>
      ) : null}

      {modalOpen ? (
        <div className="va-modal-mask" onClick={() => setModalOpen(false)}>
          <div className="va-modal" onClick={(e) => e.stopPropagation()}>
            <div className="va-modal-head">
              <h3>{editing ? '编辑特效与特技资产' : '新建特效与特技资产'}</h3>
              <button type="button" className="va-micro-btn" onClick={() => setModalOpen(false)}>
                <X size={14} />
              </button>
            </div>

            <div className="va-form-grid">
              <div className="va-field">
                <label>特效名称</label>
                <input
                  value={formName}
                  onChange={(e) => setFormName(e.target.value)}
                  placeholder="例如：青蓝能量流体爆发"
                />
              </div>
              <div className="va-field">
                <label>所属分类</label>
                <select value={formCategory} onChange={(e) => setFormCategory(e.target.value)}>
                  {VFX_CATEGORIES.map((c) => (
                    <option key={c} value={c}>
                      {c}
                    </option>
                  ))}
                </select>
              </div>
              <div className="va-field">
                <label>视觉强度</label>
                <select
                  value={formIntensity}
                  onChange={(e) => setFormIntensity(e.target.value as VfxIntensity)}
                >
                  <option value="subtle">轻微点缀</option>
                  <option value="normal">标准</option>
                  <option value="explosive">全屏爆裂</option>
                </select>
              </div>
              <div className="va-field">
                <label>参考素材（视频 / 图片）</label>
                <div style={{ display: 'flex', gap: 8 }}>
                  <input
                    value={formMediaUrl}
                    onChange={(e) => setFormMediaUrl(e.target.value)}
                    placeholder="上传本地文件或粘贴地址"
                  />
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept="video/*,image/*"
                    style={{ display: 'none' }}
                    onChange={(e) => {
                      const f = e.target.files?.[0]
                      if (f) void handleUploadFile(f)
                      e.target.value = ''
                    }}
                  />
                  <button
                    type="button"
                    className="va-btn-ghost"
                    disabled={uploading}
                    onClick={() => fileInputRef.current?.click()}
                  >
                    <Upload size={13} />
                    {uploading ? '上传中…' : '上传'}
                  </button>
                </div>
              </div>
            </div>

            <div className="va-field">
              <label>核心物理与光影 Prompt（用于画布生视频一键引用）</label>
              <textarea
                rows={4}
                value={formPrompt}
                onChange={(e) => setFormPrompt(e.target.value)}
                placeholder="描述物理运动形态、材质反射与环境光交互…"
              />
            </div>

            <div className="va-modal-foot">
              {editing ? (
                <button
                  type="button"
                  className="va-btn-ghost"
                  onClick={() => void handleDelete(editing)}
                >
                  <Trash2 size={13} />
                  删除
                </button>
              ) : null}
              <button type="button" className="va-btn-ghost" onClick={() => setModalOpen(false)}>
                取消
              </button>
              <button
                type="button"
                className="va-btn-primary"
                disabled={saving}
                onClick={() => void handleSave()}
              >
                {saving ? '保存中…' : '保存'}
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  )
}
