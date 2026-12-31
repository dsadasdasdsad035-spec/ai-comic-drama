import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import {
  Box,
  Check,
  Columns2,
  ExternalLink,
  Film,
  Loader2,
  MapPin,
  Paintbrush,
  Sparkles,
  Square,
  Star,
  Undo2,
  X,
} from 'lucide-react'
import {
  compositeStoryboardGridPanel,
  refineStoryboardGridPanel,
  type AppSettings,
  type GridAspect,
  type GridLayout,
  type GridPanelLayout3dSource,
  type GridPanelRefineMode,
  type GridSliceRecord,
  type ProjectShot,
} from './api'
import { CapModelSelect } from './ModelSelect'
import { ImageResolutionSelect, readStoredImageResolution, writeStoredImageResolution } from './ImageResolutionSelect'
import { estimateImageCreditsFromSettings, type ImageResolution } from './pricing'
import { SkillSelect, SKILL_STORAGE_KEYS, readStoredSkillId, writeStoredSkillId } from './SkillSelect'
import { AssetRefineStage, renderStrokesToCanvas } from './assetRefine/AssetRefineStage'
import type {
  AnnotationTool,
  AssetAnnotation,
  AssetRefineMode,
  AssetRefineResponse,
  BrushStroke,
  BrushTool,
  CompareViewMode,
} from './assetRefine/types'
import type { Material3dScene } from './material3d/material3dTypes'
import './assetRefine/assetRefine.css'
import './gridPanelRefine.css'

const RES_STORAGE_KEY = 'storyboard-grid-panel-refine-res'
const MODEL_STORAGE_KEY = 'storyboard-grid-panel-refine-model'
const MASK_MAX_DIM = 1536

const SHOT_PRESETS: Array<{ id: string; label: string }> = [
  { id: 'extreme_closeup', label: '大特写' },
  { id: 'medium_closeup', label: '中近景' },
  { id: 'wide_shot', label: '全景' },
  { id: 'low_angle', label: '低角仰拍' },
  { id: 'over_shoulder', label: '过肩镜头' },
  { id: 'high_angle', label: '俯拍' },
]

export type GridPanelRefineModalProps = {
  open: boolean
  projectId: string
  planId?: string
  cellIndex: number
  layout: GridLayout
  aspect: GridAspect
  fullImageUrl: string
  slices: GridSliceRecord[]
  xSplits: number[]
  ySplits: number[]
  trimBorderPx: number
  globalStyle?: string
  initialPrompt?: string
  characterRefUrls?: string[]
  settings: AppSettings | null
  initialModelKey?: string
  /** 与本格关联的分镜卡（用于白模预演视频读取与贴回同步） */
  linkedShot?: ProjectShot | null
  /** 项目 3D 场景列表（含已存机位书签） */
  material3dScenes?: Material3dScene[]
  onOpenMaterial3d?: () => void
  onClose: () => void
  onComposited: (res: {
    fullImageUrl: string
    panelUrl: string
    cellIndex: number
    syncedShotId?: string | null
  }) => void | Promise<void>
  onToast?: (msg: string) => void
}

export function GridPanelRefineModal({
  open,
  projectId,
  planId,
  cellIndex,
  layout,
  aspect,
  fullImageUrl,
  slices,
  xSplits,
  ySplits,
  trimBorderPx,
  globalStyle = '',
  initialPrompt = '',
  characterRefUrls = [],
  settings,
  initialModelKey = '',
  linkedShot,
  material3dScenes = [],
  onOpenMaterial3d,
  onClose,
  onComposited,
  onToast,
}: GridPanelRefineModalProps) {
  const currentSlice = useMemo(
    () => slices.find((s) => s.index === cellIndex) || null,
    [slices, cellIndex],
  )
  const neighborSlices = useMemo(
    () => slices.filter((s) => s.index !== cellIndex).slice(0, 3),
    [slices, cellIndex],
  )

  const [mode, setMode] = useState<GridPanelRefineMode>('detail')
  const [selectedNeighborIndices, setSelectedNeighborIndices] = useState<Set<number>>(
    () => new Set(neighborSlices.map((s) => s.index)),
  )
  const [shotSize, setShotSize] = useState<string>('')
  const [skillId, setSkillId] = useState<string>(() =>
    readStoredSkillId(SKILL_STORAGE_KEYS.grid_panel_refine, 'storyboard-panel-refine'),
  )
  const [prompt, setPrompt] = useState<string>(initialPrompt)
  const [modelKey, setModelKey] = useState<string>(initialModelKey)
  const [resolution, setResolutionState] = useState<ImageResolution>(() =>
    readStoredImageResolution(RES_STORAGE_KEY, '2K'),
  )
  const setResolution = useCallback((next: ImageResolution) => {
    setResolutionState(next)
    writeStoredImageResolution(RES_STORAGE_KEY, next)
  }, [])

  // 左侧画布标注与对比状态（复用 AssetRefineStage）
  const [canvasMode, setCanvasMode] = useState<AssetRefineMode>('annotate')
  const [annotationTool, setAnnotationTool] = useState<AnnotationTool>('pin')
  const [annotations, setAnnotations] = useState<AssetAnnotation[]>([])
  const [selectedAnnotationId, setSelectedAnnotationId] = useState<string | null>(null)
  const [strokes, setStrokes] = useState<BrushStroke[]>([])
  const [brushTool, setBrushTool] = useState<BrushTool>('brush')
  const [brushSize, setBrushSize] = useState<number>(44)
  const [imgDim, setImgDim] = useState<{ w: number; h: number }>({ w: 1280, h: 720 })
  const [compareView, setCompareView] = useState<CompareViewMode>('curtain')
  const [splitPct, setSplitPct] = useState<number>(50)
  const [elapsedSec, setElapsedSec] = useState<number>(0)

  // 模式 3：3D 场景书签 & Blender 白模抽帧
  const [layout3dSource, setLayout3dSource] = useState<GridPanelLayout3dSource>('scene3d')
  const [selectedBookmarkKey, setSelectedBookmarkKey] = useState<string>('')
  const [layout3dRefUrl, setLayout3dRefUrl] = useState<string>('')
  const [whiteboxTime, setWhiteboxTime] = useState<number>(0)
  const [whiteboxDuration, setWhiteboxDuration] = useState<number>(0)
  const videoRef = useRef<HTMLVideoElement | null>(null)

  // 生成与贴回状态
  const [submitting, setSubmitting] = useState(false)
  const [compositing, setCompositing] = useState(false)
  const [errorMsg, setErrorMsg] = useState('')
  const [refinedUrl, setRefinedUrl] = useState<string>('')
  const abortRef = useRef<AbortController | null>(null)

  const bookmarkOptions = useMemo(() => {
    const out: Array<{ key: string; label: string; previewImage?: string }> = []
    for (const sc of material3dScenes) {
      if (Array.isArray(sc.cameras) && sc.cameras.length > 0) {
        for (const cam of sc.cameras) {
          out.push({
            key: `${sc.id}::${cam.id}`,
            label: `${sc.name || '3D场景'} · ${cam.label || '机位'}`,
            previewImage: sc.previewImage,
          })
        }
      } else if (sc.previewImage) {
        out.push({
          key: `${sc.id}::default`,
          label: `${sc.name || '3D场景'} · 默认机位`,
          previewImage: sc.previewImage,
        })
      }
    }
    return out
  }, [material3dScenes])

  const whiteboxVideoUrl = linkedShot?.whitebox_previs?.videoUrl || ''

  // 打开时重置状态
  useEffect(() => {
    if (!open) return
    setMode('detail')
    setSelectedNeighborIndices(new Set(neighborSlices.map((s) => s.index)))
    setShotSize('')
    setPrompt(initialPrompt || '')
    setAnnotations([])
    setSelectedAnnotationId(null)
    setStrokes([])
    setRefinedUrl('')
    setErrorMsg('')
    setCanvasMode('annotate')
    setCompareView('curtain')
    setSplitPct(50)
    if (bookmarkOptions.length > 0) {
      setSelectedBookmarkKey(bookmarkOptions[0].key)
      setLayout3dRefUrl(bookmarkOptions[0].previewImage || '')
    } else {
      setSelectedBookmarkKey('')
      setLayout3dRefUrl('')
    }
  }, [open, cellIndex, initialPrompt, neighborSlices, bookmarkOptions])

  useEffect(() => {
    return () => {
      abortRef.current?.abort()
    }
  }, [])

  const priceEst = useMemo(
    () =>
      estimateImageCreditsFromSettings(settings, 1, {
        modelKey: modelKey || undefined,
        cap: 'image',
        resolution,
      }),
    [settings, modelKey, resolution],
  )

  const selectedNeighborUrls = useMemo(
    () => neighborSlices.filter((s) => selectedNeighborIndices.has(s.index)).map((s) => s.url),
    [neighborSlices, selectedNeighborIndices],
  )

  // 实时白话摘要
  const plainSummary = useMemo(() => {
    const cellTag = `第 ${String(cellIndex).padStart(2, '0')} 格`
    const neighborText =
      selectedNeighborUrls.length > 0
        ? `保持相邻 ${selectedNeighborUrls.length} 格角色服装与光影一致`
        : '独立重绘本格'
    if (mode === 'detail') {
      const parts = []
      if (annotations.length > 0) parts.push(`${annotations.length} 处标注`)
      if (strokes.length > 0) parts.push('画笔局部重绘')
      if (prompt.trim()) parts.push(prompt.trim().slice(0, 24))
      return `✦ 即将生效：仅精修${cellTag}细节（不动原构图）· ${neighborText}${parts.length ? ` · ${parts.join(' + ')}` : ''}`
    }
    if (mode === 'shot_reframe') {
      const shotLabel = SHOT_PRESETS.find((p) => p.id === shotSize)?.label || shotSize
      return `✦ 即将生效：重绘${cellTag} · ${neighborText}${shotLabel ? ` · 切换为${shotLabel}` : ''}`
    }
    const srcText = layout3dSource === 'whitebox' ? 'Blender 白模抽帧定动作构图' : '场景三维机位定空间构图'
    return `✦ 即将生效：${cellTag}采用${srcText} · ${neighborText}`
  }, [cellIndex, mode, selectedNeighborUrls.length, annotations.length, strokes.length, prompt, shotSize, layout3dSource])

  const handleCaptureWhiteboxFrame = useCallback(() => {
    const v = videoRef.current
    if (!v || !v.videoWidth || !v.videoHeight) {
      setErrorMsg('白模预演视频尚未加载完成，请稍候再抽帧')
      return
    }
    const canvas = document.createElement('canvas')
    canvas.width = v.videoWidth
    canvas.height = v.videoHeight
    const ctx = canvas.getContext('2d')
    if (!ctx) return
    ctx.drawImage(v, 0, 0, canvas.width, canvas.height)
    const dataUrl = canvas.toDataURL('image/jpeg', 0.9)
    setLayout3dRefUrl(dataUrl)
    setErrorMsg('')
    onToast?.(`已抽取 ${whiteboxTime.toFixed(1)}s 白模帧作为构图底图`)
  }, [whiteboxTime, onToast])

  const handleGenerate = useCallback(async () => {
    if (!currentSlice?.url) {
      setErrorMsg('未找到当前单格原图')
      return
    }
    setErrorMsg('')
    setSubmitting(true)
    abortRef.current?.abort()
    const ctrl = new AbortController()
    abortRef.current = ctrl

    try {
      let maskDataUrl = ''
      if (mode === 'detail' && strokes.length > 0) {
        const w = Math.min(MASK_MAX_DIM, imgDim.w || 1280)
        const h = Math.min(MASK_MAX_DIM, imgDim.h || 720)
        const maskCanvas = document.createElement('canvas')
        maskCanvas.width = w
        maskCanvas.height = h
        renderStrokesToCanvas(maskCanvas, strokes, '#ffffff')
        maskDataUrl = maskCanvas.toDataURL('image/png')
      }

      const res = await refineStoryboardGridPanel(
        {
          projectId,
          planId,
          cellIndex,
          mode,
          sourceImageUrl: currentSlice.url,
          neighborImageUrls: selectedNeighborUrls,
          characterRefUrls,
          layout3dRefUrl: mode === 'layout_3d' ? layout3dRefUrl : undefined,
          layout3dSource: mode === 'layout_3d' ? layout3dSource : undefined,
          shotSize: mode === 'shot_reframe' || mode === 'layout_3d' ? shotSize : undefined,
          skillId,
          annotations:
            mode === 'detail'
              ? annotations.map((a) => ({
                  type: a.kind,
                  x: a.x,
                  y: a.y,
                  w: a.kind === 'box' ? a.w : undefined,
                  h: a.kind === 'box' ? a.h : undefined,
                  instruction: a.instruction,
                }))
              : [],
          maskDataUrl: maskDataUrl || undefined,
          prompt: prompt.trim(),
          aspect,
          globalStyle,
          modelKey: modelKey || undefined,
          resolution,
        },
        ctrl.signal,
      )
      setRefinedUrl(res.imageUrl)
      setCompareView('curtain')
      setSplitPct(50)
      onToast?.(`第 ${String(cellIndex).padStart(2, '0')} 格预览已生成，可拖动卷帘对比`)
    } catch (e: any) {
      if (e?.name !== 'AbortError') {
        setErrorMsg(e?.message || '单格精修失败')
      }
    } finally {
      setSubmitting(false)
    }
  }, [
    currentSlice,
    mode,
    strokes,
    imgDim,
    projectId,
    planId,
    cellIndex,
    selectedNeighborUrls,
    characterRefUrls,
    layout3dRefUrl,
    layout3dSource,
    shotSize,
    skillId,
    annotations,
    prompt,
    aspect,
    globalStyle,
    modelKey,
    resolution,
    onToast,
  ])

  const handleComposite = useCallback(async () => {
    if (!refinedUrl) return
    setCompositing(true)
    setErrorMsg('')
    try {
      const res = await compositeStoryboardGridPanel({
        projectId,
        planId,
        cellIndex,
        fullImageUrl,
        refinedPanelUrl: refinedUrl,
        layout,
        aspect,
        xSplits,
        ySplits,
        trimBorderPx,
        crop: currentSlice?.crop,
        syncShotId: linkedShot?.id,
        syncPrompt: prompt.trim() || undefined,
      })
      await onComposited({
        fullImageUrl: res.fullImageUrl,
        panelUrl: res.panelUrl,
        cellIndex: res.cellIndex,
        syncedShotId: res.syncedShotId,
      })
      onClose()
    } catch (e: any) {
      setErrorMsg(e?.message || '贴回宫格失败')
    } finally {
      setCompositing(false)
    }
  }, [
    refinedUrl,
    projectId,
    planId,
    cellIndex,
    fullImageUrl,
    layout,
    aspect,
    xSplits,
    ySplits,
    trimBorderPx,
    currentSlice,
    linkedShot,
    prompt,
    onComposited,
    onClose,
  ])

  if (!open || !currentSlice) return null

  return createPortal(
    <div className="gpr-overlay" role="dialog" aria-modal="true" aria-label="单格可视化精修与贴回">
      <div className="gpr-modal">
        <header className="gpr-header">
          <div className="gpr-title-group">
            <span className="gpr-badge">格 #{String(cellIndex).padStart(2, '0')}</span>
            <span className="gpr-title">单格精修与上下文一致性重绘</span>
          </div>
          <div className="gpr-header-actions">
            <CapModelSelect
              cap="image"
              label="模型"
              settings={settings}
              value={modelKey}
              storageKey={MODEL_STORAGE_KEY}
              compact
              onChange={setModelKey}
            />
            <ImageResolutionSelect
              settings={settings}
              modelKey={modelKey || undefined}
              value={resolution}
              onChange={setResolution}
              compact
            />
            <button type="button" className="gpr-close" onClick={onClose} aria-label="关闭">
              <X size={16} />
            </button>
          </div>
        </header>

        <div className="gpr-body">
          {/* 左侧 65% 纯黑沉浸画布 */}
          <div className="gpr-stage-col">
            <div className="gpr-stage-toolbar">
              <button
                type="button"
                className={`gpr-tool-btn ${canvasMode === 'annotate' && annotationTool === 'pin' ? 'is-active' : ''}`}
                onClick={() => {
                  setCanvasMode('annotate')
                  setAnnotationTool('pin')
                }}
              >
                <MapPin size={13} />
                <span>图钉</span>
              </button>
              <button
                type="button"
                className={`gpr-tool-btn ${canvasMode === 'annotate' && annotationTool === 'box' ? 'is-active' : ''}`}
                onClick={() => {
                  setCanvasMode('annotate')
                  setAnnotationTool('box')
                }}
              >
                <Square size={13} />
                <span>框选</span>
              </button>
              <button
                type="button"
                className={`gpr-tool-btn ${canvasMode === 'inpaint' ? 'is-active' : ''}`}
                onClick={() => setCanvasMode('inpaint')}
              >
                <Paintbrush size={13} />
                <span>画笔</span>
              </button>
              {refinedUrl && (
                <button
                  type="button"
                  className={`gpr-tool-btn ${compareView === 'curtain' ? 'is-active' : ''}`}
                  onClick={() => setCompareView(compareView === 'curtain' ? 'after' : 'curtain')}
                >
                  <Columns2 size={13} />
                  <span>对比</span>
                </button>
              )}
              <button
                type="button"
                className="gpr-tool-btn"
                onClick={() => {
                  if (canvasMode === 'inpaint') setStrokes((prev) => prev.slice(0, -1))
                  else setAnnotations((prev) => prev.slice(0, -1))
                }}
                title="撤销上一笔或标注"
              >
                <Undo2 size={13} />
                <span>撤销</span>
              </button>
            </div>

            <div className="gpr-stage-canvas">
              <AssetRefineStage
                assetName={`第 ${String(cellIndex).padStart(2, '0')} 格`}
                sourceImageUrl={currentSlice.url}
                mode={canvasMode}
                submitting={submitting}
                elapsedSec={elapsedSec}
                onCancelGenerate={() => {
                  abortRef.current?.abort()
                  setSubmitting(false)
                }}
                annotationTool={annotationTool}
                onChangeAnnotationTool={setAnnotationTool}
                annotations={annotations}
                selectedAnnotationId={selectedAnnotationId}
                onSelectAnnotation={setSelectedAnnotationId}
                onAddAnnotation={(ann) => {
                  setAnnotations((prev) => [...prev, ann])
                  setSelectedAnnotationId(ann.id)
                }}
                onUpdateAnnotation={(id, patch) =>
                  setAnnotations((prev) =>
                    prev.map((a) => (a.id === id ? ({ ...a, ...patch } as AssetAnnotation) : a)),
                  )
                }
                onUndoAnnotation={() => setAnnotations((prev) => prev.slice(0, -1))}
                onClearAnnotations={() => setAnnotations([])}
                brushTool={brushTool}
                onChangeBrushTool={setBrushTool}
                brushSize={brushSize}
                onChangeBrushSize={setBrushSize}
                strokes={strokes}
                onPushStroke={(st) => setStrokes((prev) => [...prev, st])}
                onUndoStroke={() => setStrokes((prev) => prev.slice(0, -1))}
                onClearStrokes={() => setStrokes([])}
                imgDim={imgDim}
                onImgDimChange={setImgDim}
                result={
                  refinedUrl
                    ? ({
                        ok: true,
                        imageUrl: refinedUrl,
                        mode: 'annotate',
                        appliedPrompt: prompt,
                        summaryNotes: plainSummary,
                      } as AssetRefineResponse)
                    : null
                }
                compareView={refinedUrl ? compareView : 'before'}
                onChangeCompareView={setCompareView}
                splitPct={splitPct}
                onChangeSplitPct={setSplitPct}
                plainSummary={plainSummary}
                onActivateMode={setCanvasMode}
              />
            </div>

            <div className="gpr-summary-pill" title={plainSummary}>
              {plainSummary}
            </div>
          </div>

          {/* 右侧 368px 极简面板 */}
          <aside className="gpr-side">
            <div className="gpr-side-scroll">
              {/* 顶部 3 段模式切换 */}
              <div className="gpr-mode-seg" role="tablist" aria-label="单格精修模式">
                <button
                  type="button"
                  role="tab"
                  aria-selected={mode === 'detail'}
                  className={`gpr-mode-btn ${mode === 'detail' ? 'is-active' : ''}`}
                  onClick={() => setMode('detail')}
                >
                  修细节
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={mode === 'shot_reframe'}
                  className={`gpr-mode-btn ${mode === 'shot_reframe' ? 'is-active' : ''}`}
                  onClick={() => setMode('shot_reframe')}
                >
                  改景别
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={mode === 'layout_3d'}
                  className={`gpr-mode-btn ${mode === 'layout_3d' ? 'is-active' : ''}`}
                  onClick={() => setMode('layout_3d')}
                >
                  3D / 白模定构图
                </button>
              </div>

              {/* 相邻格一致性参考缩略条 */}
              {neighborSlices.length > 0 && (
                <div className="gpr-section">
                  <div className="gpr-section-head">
                    <span>相邻格一致性锚点（锁画风/角色/光影）</span>
                    <span>
                      已选 {selectedNeighborUrls.length}/{neighborSlices.length}
                    </span>
                  </div>
                  <div className="gpr-neighbors-strip">
                    {neighborSlices.map((sl) => {
                      const active = selectedNeighborIndices.has(sl.index)
                      return (
                        <button
                          key={sl.index}
                          type="button"
                          className={`gpr-neighbor-card ${active ? 'is-selected' : ''}`}
                          onClick={() => {
                            setSelectedNeighborIndices((prev) => {
                              const next = new Set(prev)
                              if (next.has(sl.index)) next.delete(sl.index)
                              else next.add(sl.index)
                              return next
                            })
                          }}
                          title={`点击${active ? '取消' : '启用'}第 ${String(sl.index).padStart(2, '0')} 格参考`}
                        >
                          <img src={sl.url} alt={`参考格 ${sl.index}`} />
                          <span className="gpr-neighbor-tag">{String(sl.index).padStart(2, '0')}</span>
                          {active && (
                            <span className="gpr-neighbor-check">
                              <Check size={10} />
                            </span>
                          )}
                        </button>
                      )
                    })}
                  </div>
                </div>
              )}

              {/* SkillSelect 技能选择 */}
              <div className="gpr-section">
                <SkillSelect
                  kind="grid_panel_refine"
                  value={skillId}
                  storageKey={SKILL_STORAGE_KEYS.grid_panel_refine}
                  onChange={(next) => {
                    setSkillId(next)
                    writeStoredSkillId(SKILL_STORAGE_KEYS.grid_panel_refine, next)
                  }}
                  label="精修技能"
                  compact
                />
              </div>

              {/* 模式 2：景别 / 机位快选胶囊 */}
              {mode === 'shot_reframe' && (
                <div className="gpr-section">
                  <div className="gpr-section-head">
                    <span>景别 / 机位快选</span>
                  </div>
                  <div className="gpr-shot-grid">
                    {SHOT_PRESETS.map((p) => (
                      <button
                        key={p.id}
                        type="button"
                        className={`gpr-chip ${shotSize === p.id ? 'is-active' : ''}`}
                        onClick={() => setShotSize(shotSize === p.id ? '' : p.id)}
                      >
                        {p.label}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {/* 模式 3：3D / 白模定构图（双入口） */}
              {mode === 'layout_3d' && (
                <div className="gpr-section">
                  <div className="gpr-3d-tabs">
                    <button
                      type="button"
                      className={`gpr-chip ${layout3dSource === 'scene3d' ? 'is-active' : ''}`}
                      onClick={() => setLayout3dSource('scene3d')}
                    >
                      <Box size={12} style={{ marginRight: 4, verticalAlign: -2 }} />
                      场景三维机位
                    </button>
                    <button
                      type="button"
                      className={`gpr-chip ${layout3dSource === 'whitebox' ? 'is-active' : ''}`}
                      onClick={() => setLayout3dSource('whitebox')}
                    >
                      <Film size={12} style={{ marginRight: 4, verticalAlign: -2 }} />
                      Blender 白模预演
                    </button>
                  </div>

                  {layout3dSource === 'scene3d' ? (
                    <div className="gpr-3d-box">
                      <select
                        className="gpr-select"
                        value={selectedBookmarkKey}
                        onChange={(e) => {
                          const k = e.target.value
                          setSelectedBookmarkKey(k)
                          const found = bookmarkOptions.find((o) => o.key === k)
                          setLayout3dRefUrl(found?.previewImage || '')
                        }}
                      >
                        {bookmarkOptions.length === 0 ? (
                          <option value="">暂无已存 3D 场景机位书签</option>
                        ) : (
                          bookmarkOptions.map((o) => (
                            <option key={o.key} value={o.key}>
                              {o.label}
                            </option>
                          ))
                        )}
                      </select>
                      <div className="gpr-3d-preview">
                        {layout3dRefUrl ? (
                          <img src={layout3dRefUrl} alt="3D 机位底图" />
                        ) : (
                          <span>选择已存机位或进入场景三维回传机位底图</span>
                        )}
                      </div>
                      {onOpenMaterial3d && (
                        <button type="button" className="gpr-secondary-btn" onClick={onOpenMaterial3d}>
                          <ExternalLink size={12} />
                          <span>进入场景三维调机位</span>
                        </button>
                      )}
                    </div>
                  ) : (
                    <div className="gpr-3d-box">
                      {whiteboxVideoUrl ? (
                        <>
                          <div className="gpr-3d-preview">
                            <video
                              ref={videoRef}
                              src={whiteboxVideoUrl}
                              muted
                              playsInline
                              crossOrigin="anonymous"
                              onLoadedMetadata={(e) => {
                                const d = e.currentTarget.duration || 0
                                setWhiteboxDuration(d)
                                setWhiteboxTime(0)
                              }}
                            />
                          </div>
                          <div className="gpr-scrubber-row">
                            <input
                              type="range"
                              min={0}
                              max={Math.max(0.1, whiteboxDuration)}
                              step={0.1}
                              value={whiteboxTime}
                              onChange={(e) => {
                                const t = Number(e.target.value)
                                setWhiteboxTime(t)
                                if (videoRef.current) videoRef.current.currentTime = t
                              }}
                            />
                            <span>{whiteboxTime.toFixed(1)}s</span>
                          </div>
                          <button type="button" className="gpr-secondary-btn" onClick={handleCaptureWhiteboxFrame}>
                            <Film size={12} />
                            <span>抽取当前帧作为动作构图底图</span>
                          </button>
                        </>
                      ) : (
                        <div className="gpr-3d-preview">当前分镜暂无 Blender 白模预演视频</div>
                      )}
                    </div>
                  )}
                </div>
              )}

              {/* 精修指令输入框 */}
              <div className="gpr-section">
                <div className="gpr-section-head">
                  <span>精修指令</span>
                </div>
                <textarea
                  className="gpr-textarea"
                  value={prompt}
                  onChange={(e) => setPrompt(e.target.value)}
                  placeholder="如：人物眼神更凌厉，雨滴反光增强，其余保持不变"
                />
              </div>

              {errorMsg && <div className="gpr-error">{errorMsg}</div>}
            </div>

            {/* 底栏固定区 */}
            <footer className="gpr-footer">
              <div className="gpr-footer-meta">
                <span className="gpr-price-pill">
                  {resolution} · {priceEst.label}
                </span>
                <button
                  type="button"
                  className="gpr-secondary-btn"
                  disabled={submitting || compositing}
                  onClick={handleGenerate}
                >
                  {submitting ? <Loader2 size={13} className="spin" /> : <Sparkles size={13} />}
                  <span>{submitting ? '生成中…' : '生成预览'}</span>
                </button>
              </div>
              <button
                type="button"
                className="gpr-primary-btn"
                disabled={!refinedUrl || compositing || submitting}
                onClick={handleComposite}
              >
                {compositing ? <Loader2 size={14} className="spin" /> : <Star size={14} />}
                <span>{compositing ? '贴回合成中…' : '贴回宫格并同步分镜卡'}</span>
              </button>
            </footer>
          </aside>
        </div>
      </div>
    </div>,
    document.body,
  )
}
