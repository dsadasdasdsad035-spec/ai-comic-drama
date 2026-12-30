import { useCallback, useEffect, useRef, useState } from 'react'
import { Check, Copy, Film, Layers, Plus, Search, Sparkles, Trash2, Upload, X } from 'lucide-react'
import {
  createVfxActionAssetApi,
  deleteVfxActionAssetApi,
  importDepthCaptureToActionApi,
  importWhiteboxToActionApi,
  listImportableActionSourcesApi,
  listVfxActionAssetsApi,
  MARTIAL_STYLE_OPTIONS,
  setProjectMartialStylesApi,
  SOURCE_TYPE_LABELS,
  updateVfxActionAssetApi,
  uploadVfxActionMediaApi,
  type ImportableActionSource,
  type VfxActionAsset,
} from './vfxActionApi'
import VfxActionPickerModal from './VfxActionPickerModal'
import './vfxAction.css'

type Props = {
  projectName: string
  toast: (msg: string) => void
  onCountChange?: (count: number) => void
  onOpenCaseLibrary?: () => void
  onAddAssetCard?: (input: { title: string; kind: string; url: string }) => void
}

export default function ActionMartialPanel({
  projectName,
  toast,
  onCountChange,
  onOpenCaseLibrary,
  onAddAssetCard,
}: Props) {
  const [assets, setAssets] = useState<VfxActionAsset[]>([])
  const [martialStyles, setMartialStyles] = useState<string[]>([])
  const [stylePickerOpen, setStylePickerOpen] = useState(false)
  const [loading, setLoading] = useState(false)
  const [query, setQuery] = useState('')
  const [selectedId, setSelectedId] = useState<string>('')
  const [copiedId, setCopiedId] = useState('')

  // 右侧拆解抽屉编辑态
  const [setupDraft, setSetupDraft] = useState('')
  const [actionDraft, setActionDraft] = useState('')
  const [followDraft, setFollowDraft] = useState('')
  const [promptDraft, setPromptDraft] = useState('')
  const [savingDrawer, setSavingDrawer] = useState(false)

  // 新建弹窗
  const [createOpen, setCreateOpen] = useState(false)
  const [formName, setFormName] = useState('')
  const [formStyle, setFormStyle] = useState('')
  const [formTempo, setFormTempo] = useState('标准节奏')
  const [formMediaUrl, setFormMediaUrl] = useState('')
  const [formPrompt, setFormPrompt] = useState('')
  const [uploading, setUploading] = useState(false)
  const fileInputRef = useRef<HTMLInputElement | null>(null)

  // 从深度捕捉 / 白模预演一键导入弹窗
  const [importOpen, setImportOpen] = useState(false)
  const [pickerOpen, setPickerOpen] = useState(false)
  const [importLoading, setImportLoading] = useState(false)
  const [depthSources, setDepthSources] = useState<ImportableActionSource[]>([])
  const [whiteboxSources, setWhiteboxSources] = useState<ImportableActionSource[]>([])

  const selected = assets.find((a) => a.id === selectedId) || null

  const loadAssets = useCallback(async () => {
    if (!projectName) return
    setLoading(true)
    try {
      const res = await listVfxActionAssetsApi(projectName, {
        kind: 'action',
        q: query.trim(),
      })
      setAssets(res.assets)
      setMartialStyles(res.martialStyles || [])
      onCountChange?.(res.counts.action)
    } catch (e) {
      toast(e instanceof Error ? e.message : '加载动作库失败')
    } finally {
      setLoading(false)
    }
  }, [projectName, query, onCountChange, toast])

  useEffect(() => {
    const t = window.setTimeout(() => {
      void loadAssets()
    }, 120)
    return () => window.clearTimeout(t)
  }, [loadAssets])

  useEffect(() => {
    if (!selected) return
    setSetupDraft(selected.choreoPhases?.setup || '')
    setActionDraft(selected.choreoPhases?.action || '')
    setFollowDraft(selected.choreoPhases?.follow || '')
    setPromptDraft(selected.prompt || '')
  }, [selected?.id, selected?.updatedAt])

  const toggleMartialStyle = async (style: string) => {
    if (!projectName) return
    const next = martialStyles.includes(style)
      ? martialStyles.filter((s) => s !== style)
      : [...martialStyles, style]
    setMartialStyles(next)
    try {
      await setProjectMartialStylesApi(projectName, next)
    } catch (e) {
      toast(e instanceof Error ? e.message : '保存武术体系失败')
    }
  }

  const handleSaveDrawer = async () => {
    if (!projectName || !selected) return
    setSavingDrawer(true)
    try {
      await updateVfxActionAssetApi(projectName, selected.id, {
        choreoPhases: {
          setup: setupDraft.trim(),
          action: actionDraft.trim(),
          follow: followDraft.trim(),
        },
        prompt: promptDraft.trim(),
      })
      toast('招式拆解已保存')
      await loadAssets()
    } catch (e) {
      toast(e instanceof Error ? e.message : '保存失败')
    } finally {
      setSavingDrawer(false)
    }
  }

  const handleDelete = async (item: VfxActionAsset) => {
    if (!projectName) return
    try {
      await deleteVfxActionAssetApi(projectName, item.id)
      if (selectedId === item.id) setSelectedId('')
      toast('已删除招式资产')
      await loadAssets()
    } catch (e) {
      toast(e instanceof Error ? e.message : '删除失败')
    }
  }

  const handleUploadFile = async (file: File) => {
    if (!projectName) return
    setUploading(true)
    try {
      const saved = await uploadVfxActionMediaApi(projectName, file)
      setFormMediaUrl(saved.mediaUrl)
      if (!formName.trim()) setFormName(file.name.replace(/\.[^.]+$/, ''))
      toast('参考动作视频已上传')
    } catch (e) {
      toast(e instanceof Error ? e.message : '上传失败')
    } finally {
      setUploading(false)
    }
  }

  const handleCreate = async () => {
    if (!projectName) return
    if (!formName.trim()) {
      toast('请填写招式名称')
      return
    }
    try {
      const res = await createVfxActionAssetApi(projectName, {
        kind: 'action',
        name: formName.trim(),
        martialStyle: formStyle || martialStyles[0] || '',
        tempo: formTempo,
        mediaType: 'video',
        mediaUrl: formMediaUrl.trim(),
        prompt: formPrompt.trim(),
        sourceType: 'upload',
      })
      setCreateOpen(false)
      setSelectedId(res.asset.id)
      toast('已新增动作招式')
      await loadAssets()
    } catch (e) {
      toast(e instanceof Error ? e.message : '新建失败')
    }
  }

  const openImportModal = async () => {
    if (!projectName) return
    setImportOpen(true)
    setImportLoading(true)
    try {
      const res = await listImportableActionSourcesApi(projectName)
      setDepthSources(res.depthCaptures || [])
      setWhiteboxSources(res.whiteboxPrevis || [])
    } catch (e) {
      toast(e instanceof Error ? e.message : '读取项目深度/白模来源失败')
    } finally {
      setImportLoading(false)
    }
  }

  const handleImportSource = async (src: ImportableActionSource) => {
    if (!projectName) return
    try {
      const res =
        src.sourceType === 'depth_capture'
          ? await importDepthCaptureToActionApi(projectName, {
              jobId: src.id,
              mediaUrl: src.mediaUrl,
              name: src.name,
              martialStyle: martialStyles[0] || '',
            })
          : await importWhiteboxToActionApi(projectName, {
              shotId: src.shotId || src.id,
              shotNo: src.shotNo || '',
              mediaUrl: src.mediaUrl,
              posterUrl: src.posterUrl || '',
              name: src.name,
              martialStyle: martialStyles[0] || '',
            })
      toast(`已收入动作库：${res.asset.name}`)
      setSelectedId(res.asset.id)
      setImportOpen(false)
      await loadAssets()
    } catch (e) {
      toast(e instanceof Error ? e.message : '导入失败')
    }
  }

  const goCaseLibrary = () => {
    if (onOpenCaseLibrary) {
      onOpenCaseLibrary()
    } else {
      window.location.hash = '#/cases'
    }
  }

  return (
    <div className="va-shell" data-action-martial-panel>
      {/* 全剧武术体系定调条 */}
      <div className="va-martial-bar">
        <div className="va-martial-left">
          <span className="va-martial-dot" />
          <span className="va-martial-title">全剧武术体系</span>
          <div className="va-martial-pills">
            {martialStyles.length > 0 ? (
              martialStyles.map((s) => (
                <span key={s} className="va-martial-pill">
                  {s}
                </span>
              ))
            ) : (
              <span className="va-martial-empty">尚未定调，点击右侧选择本项目武术流派</span>
            )}
          </div>
        </div>
        <button
          type="button"
          className="va-btn-ghost"
          onClick={() => setStylePickerOpen((v) => !v)}
        >
          {stylePickerOpen ? '收起体系' : '切换体系'}
        </button>
      </div>

      {stylePickerOpen ? (
        <div className="va-martial-picker">
          {MARTIAL_STYLE_OPTIONS.map((style) => {
            const on = martialStyles.includes(style)
            return (
              <button
                key={style}
                type="button"
                className={`va-style-opt ${on ? 'is-selected' : ''}`}
                onClick={() => void toggleMartialStyle(style)}
              >
                {style}
              </button>
            )
          })}
        </div>
      ) : null}

      <div className="va-topbar">
        <div className="va-search-pill">
          <Search size={14} aria-hidden="true" />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="搜索招式名称、流派、起手/发力/收势…"
          />
          {query ? (
            <button type="button" className="va-micro-btn" onClick={() => setQuery('')} aria-label="清空搜索">
              <X size={12} />
            </button>
          ) : null}
        </div>
        <div className="va-topbar-actions">
          <button type="button" className="va-btn-ghost" onClick={() => setPickerOpen(true)}>
            <Sparkles size={14} />
            按特点搜索挑选
          </button>
          <button type="button" className="va-btn-ghost" onClick={() => void openImportModal()}>
            <Layers size={14} />
            从深度/白模导入
          </button>
          <button
            type="button"
            className="va-btn-primary"
            onClick={() => {
              setFormName('')
              setFormStyle(martialStyles[0] || '')
              setFormTempo('标准节奏')
              setFormMediaUrl('')
              setFormPrompt('')
              setCreateOpen(true)
            }}
          >
            <Plus size={14} />
            新建招式
          </button>
        </div>
      </div>

      {loading && assets.length === 0 ? (
        <div className="va-empty">
          <p>正在加载项目动作资产…</p>
        </div>
      ) : assets.length === 0 ? (
        <div className="va-empty">
          <Film size={28} />
          <h3>本项目还没有动作与武术资产</h3>
          <p>
            无内置假招式。你可以从提示词案例库一键收编真实动作参考，或直接从本项目的深度捕捉、Blender 白模预演及本地视频导入。
          </p>
          <div className="va-empty-actions">
            <button type="button" className="va-btn-primary" onClick={() => setPickerOpen(true)}>
              按特点搜索挑选 →
            </button>
            <button type="button" className="va-btn-ghost" onClick={() => void openImportModal()}>
              <Layers size={14} />
              从深度/白模导入
            </button>
            <button type="button" className="va-btn-ghost" onClick={() => setCreateOpen(true)}>
              <Upload size={14} />
              本地上传
            </button>
          </div>
        </div>
      ) : (
        <div className={`va-action-layout ${selected ? 'has-drawer' : ''}`}>
          <div className="va-action-grid">
            {assets.map((item) => (
              <article
                key={item.id}
                className={`va-card is-action ${selectedId === item.id ? 'is-selected' : ''}`}
                onClick={() => setSelectedId(item.id)}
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
                    <span>暂无参考视频</span>
                  </div>
                )}

                <span className="va-card-badge">
                  {SOURCE_TYPE_LABELS[item.sourceType] || '实拍参考'}
                </span>

                <div className="va-card-footer">
                  <div style={{ minWidth: 0 }}>
                    <div className="va-card-title">{item.name}</div>
                    <div className="va-card-sub">
                      {[item.martialStyle, item.tempo].filter(Boolean).join(' · ') || '动作参考'}
                    </div>
                  </div>
                </div>
              </article>
            ))}
          </div>

          {selected ? (
            <aside className="va-drawer" aria-label="武术指导拆解抽屉">
              <div className="va-drawer-head">
                <div>
                  <h4 className="va-drawer-title">{selected.name}</h4>
                  <div className="va-drawer-meta">
                    {[
                      SOURCE_TYPE_LABELS[selected.sourceType],
                      selected.martialStyle,
                      selected.tempo,
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </div>
                </div>
                <div style={{ display: 'flex', gap: 6 }}>
                  {onAddAssetCard && selected.mediaUrl ? (
                    <button
                      type="button"
                      className="va-btn-primary"
                      style={{ height: 28, padding: '0 10px', fontSize: 12 }}
                      onClick={() => {
                        onAddAssetCard({
                          title: selected.name,
                          kind: selected.mediaType === 'video' ? 'video' : 'image',
                          url: selected.mediaUrl,
                        })
                        toast(`已将「${selected.name}」发送到画布`)
                      }}
                    >
                      引用到画布
                    </button>
                  ) : null}
                  <button
                    type="button"
                    className="va-micro-btn"
                    onClick={() => setSelectedId('')}
                    aria-label="收起抽屉"
                  >
                    <X size={13} />
                  </button>
                </div>
              </div>

              <div className="va-timeline">
                <div className="va-phase-box">
                  <span className="va-phase-label">01 起手（Setup）</span>
                  <textarea
                    value={setupDraft}
                    onChange={(e) => setSetupDraft(e.target.value)}
                    placeholder="重心下沉、视线锁定、准备姿态…"
                  />
                </div>
                <div className="va-phase-box">
                  <span className="va-phase-label">02 发力（Action）</span>
                  <textarea
                    value={actionDraft}
                    onChange={(e) => setActionDraft(e.target.value)}
                    placeholder="核心躯干扭转、出招轨迹与冲击瞬间…"
                  />
                </div>
                <div className="va-phase-box">
                  <span className="va-phase-label">03 收势（Follow-through）</span>
                  <textarea
                    value={followDraft}
                    onChange={(e) => setFollowDraft(e.target.value)}
                    placeholder="卸力稳步、衣袂惯性飘动与定格眼神…"
                  />
                </div>
              </div>

              <div className="va-prompt-block">
                <div className="va-prompt-head">
                  <span>物理动作 Prompt</span>
                  <button
                    type="button"
                    className="va-micro-btn"
                    onClick={async () => {
                      if (!promptDraft.trim()) return
                      await navigator.clipboard.writeText(promptDraft.trim()).catch(() => {})
                      setCopiedId(selected.id)
                      window.setTimeout(() => setCopiedId(''), 1500)
                    }}
                  >
                    {copiedId === selected.id ? <Check size={11} /> : <Copy size={11} />}
                    {copiedId === selected.id ? '已复制' : '复制'}
                  </button>
                </div>
                <div className="va-field">
                  <textarea
                    rows={3}
                    value={promptDraft}
                    onChange={(e) => setPromptDraft(e.target.value)}
                    placeholder="连续物理动作提示词…"
                  />
                </div>
              </div>

              <div className="va-modal-foot" style={{ justifyContent: 'space-between' }}>
                <button
                  type="button"
                  className="va-btn-ghost"
                  onClick={() => void handleDelete(selected)}
                >
                  <Trash2 size={13} />
                  删除
                </button>
                <button
                  type="button"
                  className="va-btn-primary"
                  disabled={savingDrawer}
                  onClick={() => void handleSaveDrawer()}
                >
                  {savingDrawer ? '保存中…' : '保存拆解'}
                </button>
              </div>
            </aside>
          ) : null}
        </div>
      )}

      {pickerOpen ? (
        <VfxActionPickerModal
          projectName={projectName}
          kind="action"
          toast={toast}
          onClose={() => setPickerOpen(false)}
          onImported={() => void loadAssets()}
          onOpenFullCaseLibrary={goCaseLibrary}
        />
      ) : null}

      {/* 新建招式弹窗 */}
      {createOpen ? (
        <div className="va-modal-mask" onClick={() => setCreateOpen(false)}>
          <div className="va-modal" onClick={(e) => e.stopPropagation()}>
            <div className="va-modal-head">
              <h3>新建动作与武术资产</h3>
              <button type="button" className="va-micro-btn" onClick={() => setCreateOpen(false)}>
                <X size={14} />
              </button>
            </div>
            <div className="va-form-grid">
              <div className="va-field">
                <label>招式名称</label>
                <input
                  value={formName}
                  onChange={(e) => setFormName(e.target.value)}
                  placeholder="例如：雨夜贴身寸劲肘击"
                />
              </div>
              <div className="va-field">
                <label>武术流派</label>
                <input
                  value={formStyle}
                  onChange={(e) => setFormStyle(e.target.value)}
                  placeholder="如：咏春近身快打"
                />
              </div>
              <div className="va-field">
                <label>节奏标签</label>
                <input
                  value={formTempo}
                  onChange={(e) => setFormTempo(e.target.value)}
                  placeholder="极速连击 / 蓄力重击 / 闪避反击"
                />
              </div>
              <div className="va-field">
                <label>动作参考视频</label>
                <div style={{ display: 'flex', gap: 8 }}>
                  <input
                    value={formMediaUrl}
                    onChange={(e) => setFormMediaUrl(e.target.value)}
                    placeholder="上传本地视频或粘贴地址"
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
              <label>物理动作 Prompt</label>
              <textarea
                rows={3}
                value={formPrompt}
                onChange={(e) => setFormPrompt(e.target.value)}
                placeholder="描述动作轨迹、发力瞬间与镜头配合…"
              />
            </div>
            <div className="va-modal-foot">
              <button type="button" className="va-btn-ghost" onClick={() => setCreateOpen(false)}>
                取消
              </button>
              <button type="button" className="va-btn-primary" onClick={() => void handleCreate()}>
                创建招式
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {/* 从深度捕捉 / 白模预演一键导入弹窗 */}
      {importOpen ? (
        <div className="va-modal-mask" onClick={() => setImportOpen(false)}>
          <div className="va-modal" onClick={(e) => e.stopPropagation()}>
            <div className="va-modal-head">
              <h3>从项目深度捕捉 / 白模预演导入动作库</h3>
              <button type="button" className="va-micro-btn" onClick={() => setImportOpen(false)}>
                <X size={14} />
              </button>
            </div>
            {importLoading ? (
              <p className="va-martial-empty">正在扫描当前项目的深度捕捉与白模预演成片…</p>
            ) : depthSources.length === 0 && whiteboxSources.length === 0 ? (
              <p className="va-martial-empty">
                当前项目暂无已完成的深度捕捉或白模预演视频。请先在「深度捕捉」或分镜白模预演中生成动作视频。
              </p>
            ) : (
              <div className="va-source-list">
                {depthSources.map((s) => (
                  <div key={`depth-${s.id}`} className="va-source-row">
                    <span>[深度捕捉] {s.name}</span>
                    <button
                      type="button"
                      className="va-btn-primary"
                      style={{ height: 28, padding: '0 12px', fontSize: 12 }}
                      onClick={() => void handleImportSource(s)}
                    >
                      收入动作库
                    </button>
                  </div>
                ))}
                {whiteboxSources.map((s) => (
                  <div key={`wb-${s.id}`} className="va-source-row">
                    <span>[白模预演] {s.name}</span>
                    <button
                      type="button"
                      className="va-btn-primary"
                      style={{ height: 28, padding: '0 12px', fontSize: 12 }}
                      onClick={() => void handleImportSource(s)}
                    >
                      收入动作库
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      ) : null}
    </div>
  )
}
