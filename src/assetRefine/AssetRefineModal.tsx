import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { CapModelSelect } from '../ModelSelect'
import { estimateImageCreditsFromSettings, type ImageResolution } from '../pricing'
import { ImageResolutionSelect, readStoredImageResolution, writeStoredImageResolution } from '../ImageResolutionSelect'
import { AssetRefineStage, renderStrokesToCanvas } from './AssetRefineStage'
import { TuningPanel } from './TuningPanel'
import {
  ANNOTATION_QUICK_HINTS,
  annotationMarker,
  buildPlainEffectSummary,
  formatAnnotationCoordSummary,
  formatAssetRefineError,
  INPAINT_QUICK_HINTS,
  type AnnotationTool,
  type AssetAnnotation,
  type AssetRefineModalProps,
  type AssetRefineMode,
  type AssetRefineResponse,
  type AssetRefineTab,
  type AssetRefineVersion,
  type BrushStroke,
  type BrushTool,
  type CompareViewMode,
  type CostumeTuning,
  type PropTuning,
  type ProxyErrBody,
  type SceneTuning,
  type StructureStrength,
} from './types'
import './assetRefine.css'

const REFINE_TIMEOUT_MS = 200_000
const MASK_MAX_DIM = 1536
const MODEL_STORAGE_KEY = 'storyboard-asset-refine-image-model'
const RES_STORAGE_KEY = 'storyboard-asset-refine-image-res'

const STRUCTURE_LEVELS: Array<{ value: StructureStrength; label: string; strengthNum: number }> = [
  { value: 'strong', label: '强锁定', strengthNum: 30 },
  { value: 'balanced', label: '平衡', strengthNum: 65 },
  { value: 'creative', label: '大幅重塑', strengthNum: 90 },
]

export function AssetRefineModal({
  open,
  design,
  projectId,
  sourceImageUrl,
  settings,
  initialModelKey,
  onClose,
  onApply,
}: AssetRefineModalProps) {
  const kindCn = design.kind === 'prop' ? '道具' : design.kind === 'costume' ? '服装' : '场景'

  // 当前工作底图（支持弹窗内连续多轮迭代精修与逐级撤回）
  const [workingSourceUrl, setWorkingSourceUrl] = useState(sourceImageUrl)
  const [versions, setVersions] = useState<AssetRefineVersion[]>([])

  // v2.0 双模式 Tab：全局微调 | 局部标注（两者可叠加一次提交）
  const [activeTab, setActiveTab] = useState<AssetRefineTab>('global')
  // 局部标注子模式（画布交互）：annotate（图钉/框选）| inpaint（画笔）| preset（纯浏览）
  const [canvasMode, setCanvasMode] = useState<AssetRefineMode>('preset')

  const [modelKey, setModelKey] = useState<string>(initialModelKey || '')
  const [resolution, setResolutionState] = useState<ImageResolution>(() =>
    readStoredImageResolution(RES_STORAGE_KEY, '2K'),
  )
  const setResolution = useCallback((next: ImageResolution) => {
    setResolutionState(next)
    writeStoredImageResolution(RES_STORAGE_KEY, next)
  }, [])
  const refinePriceEst = useMemo(
    () =>
      estimateImageCreditsFromSettings(settings, 1, {
        modelKey: modelKey || undefined,
        cap: 'image',
        resolution,
      }),
    [settings, modelKey, resolution],
  )

  // v2.0 全局可视化微调状态
  const [sceneTuning, setSceneTuning] = useState<SceneTuning>({})
  const [propTuning, setPropTuning] = useState<PropTuning>({})
  const [costumeTuning, setCostumeTuning] = useState<CostumeTuning>({})
  const [structureStrength, setStructureStrength] = useState<StructureStrength>('balanced')

  // 局部标注状态（100% 保留）
  const [annotationTool, setAnnotationTool] = useState<AnnotationTool>('pin')
  const [annotations, setAnnotations] = useState<AssetAnnotation[]>([])
  const [selectedAnnotationId, setSelectedAnnotationId] = useState<string | null>(null)

  // 画笔蒙版状态（100% 保留）
  const [brushTool, setBrushTool] = useState<BrushTool>('brush')
  const [brushSize, setBrushSize] = useState<number>(48)
  const [strokes, setStrokes] = useState<BrushStroke[]>([])
  const [imgDim, setImgDim] = useState<{ w: number; h: number }>({ w: 1280, h: 720 })

  // 补充指令
  const [customPrompt, setCustomPrompt] = useState<string>('')

  // 生成与对比视图
  const [submitting, setSubmitting] = useState(false)
  const [elapsedSec, setElapsedSec] = useState(0)
  const [error, setError] = useState('')
  const [result, setResult] = useState<AssetRefineResponse | null>(null)
  const [compareView, setCompareView] = useState<CompareViewMode>('curtain')
  const [splitPct, setSplitPct] = useState<number>(50)
  const [writeBackSummary, setWriteBackSummary] = useState(true)

  const abortRef = useRef<AbortController | null>(null)
  const annotInputRefs = useRef<Record<string, HTMLTextAreaElement | null>>({})

  // 打开弹窗或切换设定卡时重置
  useEffect(() => {
    if (!open) return
    setWorkingSourceUrl(sourceImageUrl)
    setVersions([])
    setActiveTab('global')
    setCanvasMode('preset')
    setSceneTuning({})
    setPropTuning({})
    setStructureStrength('balanced')
    setAnnotationTool('pin')
    setAnnotations([])
    setSelectedAnnotationId(null)
    setStrokes([])
    setCustomPrompt('')
    setError('')
    setResult(null)
    setCompareView('curtain')
    setSplitPct(50)
    setSubmitting(false)
    setElapsedSec(0)
    setWriteBackSummary(true)
  }, [open, design.id, sourceImageUrl])

  useEffect(() => {
    return () => {
      abortRef.current?.abort()
    }
  }, [])

  // 计时器
  useEffect(() => {
    if (!submitting) return
    const t0 = Date.now()
    setElapsedSec(0)
    const id = window.setInterval(() => {
      setElapsedSec(Math.floor((Date.now() - t0) / 1000))
    }, 1000)
    return () => window.clearInterval(id)
  }, [submitting])

  // Esc 关闭 & Ctrl/Cmd+Z 撤回
  useEffect(() => {
    if (!open) return
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (e.defaultPrevented || submitting) return
        onClose()
        return
      }
      if (!result && !submitting && (e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z' && !e.shiftKey) {
        const tag = (e.target as HTMLElement | null)?.tagName
        if (tag === 'TEXTAREA' || tag === 'INPUT') return
        if (canvasMode === 'inpaint') {
          e.preventDefault()
          setStrokes((prev) => (prev.length ? prev.slice(0, -1) : prev))
        } else if (canvasMode === 'annotate') {
          e.preventDefault()
          setAnnotations((prev) => (prev.length ? prev.slice(0, -1) : prev))
        }
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [open, submitting, canvasMode, result, onClose])

  const canvasDims = useMemo(() => {
    const { w, h } = imgDim
    if (!w || !h) return { width: 1024, height: 1024 }
    const scale = Math.min(1, MASK_MAX_DIM / Math.max(w, h))
    return {
      width: Math.max(64, Math.round(w * scale)),
      height: Math.max(64, Math.round(h * scale)),
    }
  }, [imgDim])

  const hasBrushStroke = useMemo(
    () => strokes.some((s) => s.tool === 'brush' && s.points.length > 0),
    [strokes],
  )

  const hasGlobalTuning = useMemo(() => {
    if (design.kind === 'scene') {
      return Boolean(
        sceneTuning.preset ||
          sceneTuning.view ||
          (sceneTuning.timeWeather && sceneTuning.timeWeather.length > 0) ||
          typeof sceneTuning.colorTempK === 'number' ||
          sceneTuning.lightQuality ||
          sceneTuning.surfaceMaterial ||
          sceneTuning.artStyle ||
          sceneTuning.dofLens,
      )
    }
    if (design.kind === 'costume') {
      return Boolean(
        costumeTuning.preset ||
          costumeTuning.silhouette ||
          costumeTuning.primaryColor ||
          costumeTuning.secondaryColor ||
          costumeTuning.colorNote?.trim() ||
          costumeTuning.fabric ||
          costumeTuning.collar ||
          costumeTuning.sleeve ||
          costumeTuning.hem,
      )
    }
    return Boolean(
      propTuning.preset ||
        (propTuning.materials && propTuning.materials.length > 0) ||
        propTuning.wearLevel ||
        propTuning.lightingBg ||
        propTuning.craftDetail ||
        propTuning.viewStyle,
    )
  }, [design.kind, sceneTuning, propTuning, costumeTuning])

  const plainSummary = useMemo(
    () =>
      buildPlainEffectSummary({
        kind: design.kind,
        sceneTuning,
        propTuning,
        costumeTuning,
        structureStrength,
        annotationCount: annotations.length,
        hasMask: hasBrushStroke,
      }),
    [design.kind, sceneTuning, propTuning, costumeTuning, structureStrength, annotations.length, hasBrushStroke],
  )

  // 导出纯黑白蒙版 dataURL（涂抹区纯白，未涂区纯黑；与原图等比例）
  const exportMaskDataUrl = useCallback((): string => {
    const { width, height } = canvasDims
    const alphaLayer = document.createElement('canvas')
    alphaLayer.width = width
    alphaLayer.height = height
    renderStrokesToCanvas(alphaLayer, strokes, 'rgb(255,255,255)')

    const exportCanvas = document.createElement('canvas')
    exportCanvas.width = width
    exportCanvas.height = height
    const ctx = exportCanvas.getContext('2d')
    if (!ctx) return ''
    ctx.fillStyle = 'rgb(0,0,0)'
    ctx.fillRect(0, 0, width, height)
    ctx.drawImage(alphaLayer, 0, 0)
    return exportCanvas.toDataURL('image/png')
  }, [canvasDims, strokes])

  const handleActivateCanvasMode = useCallback((nextMode: AssetRefineMode) => {
    setCanvasMode(nextMode)
    if (nextMode === 'annotate' || nextMode === 'inpaint') {
      setActiveTab('local')
    }
    setResult(null)
    setError('')
  }, [])

  const handleAddAnnotation = useCallback((ann: AssetAnnotation) => {
    setAnnotations((prev) => [...prev, ann])
    setSelectedAnnotationId(ann.id)
    setActiveTab('local')
    setError('')
    window.setTimeout(() => {
      annotInputRefs.current[ann.id]?.focus()
    }, 20)
  }, [])

  const handleUpdateAnnotation = useCallback((id: string, patch: Partial<AssetAnnotation>) => {
    setAnnotations((prev) =>
      prev.map((item) => (item.id === id ? ({ ...item, ...patch } as AssetAnnotation) : item)),
    )
  }, [])

  const handleDeleteAnnotation = useCallback((id: string) => {
    setAnnotations((prev) => prev.filter((item) => item.id !== id))
    setSelectedAnnotationId((curr) => (curr === id ? null : curr))
  }, [])

  const handleQuickHintClick = (hint: string) => {
    if (canvasMode === 'annotate') {
      if (selectedAnnotationId) {
        const target = annotations.find((a) => a.id === selectedAnnotationId)
        if (target) {
          handleUpdateAnnotation(target.id, {
            instruction: target.instruction.trim()
              ? `${target.instruction.trim()}，${hint}`
              : hint,
          })
          return
        }
      }
      if (annotations.length > 0) {
        const last = annotations[annotations.length - 1]
        setSelectedAnnotationId(last.id)
        handleUpdateAnnotation(last.id, {
          instruction: last.instruction.trim() ? `${last.instruction.trim()}，${hint}` : hint,
        })
        return
      }
    }
    setCustomPrompt((prev) => (prev.trim() ? `${prev.trim()}，${hint}` : hint))
  }

  const handleGenerate = async () => {
    if (submitting) return
    setError('')

    if (!workingSourceUrl) {
      setError(`当前${kindCn}缺少可用底图，请先生成或上传主图。`)
      return
    }

    // 决定最终提交模式：画笔蒙版优先走 inpaint（触发无损羽化融合），有图钉/框选走 annotate，纯全局微调走 preset
    const effectiveMode: AssetRefineMode = hasBrushStroke
      ? 'inpaint'
      : annotations.length > 0
        ? 'annotate'
        : 'preset'

    if (annotations.length > 0) {
      const emptyIdx = annotations.findIndex((a) => !a.instruction.trim())
      if (emptyIdx >= 0) {
        const target = annotations[emptyIdx]
        setActiveTab('local')
        setCanvasMode('annotate')
        setSelectedAnnotationId(target.id)
        annotInputRefs.current[target.id]?.focus()
        setError(`请为第 ${annotationMarker(emptyIdx)} 处标注填写具体的修改指令，或删除空白标注。`)
        return
      }
    }

    if (!hasGlobalTuning && annotations.length === 0 && !hasBrushStroke && !customPrompt.trim()) {
      setError('请先在右侧选择可视化微调项、在左侧添加局部标注，或填写补充说明。')
      return
    }

    let maskDataUrl: string | undefined
    if (effectiveMode === 'inpaint') {
      if (!customPrompt.trim() && !hasGlobalTuning) {
        setError('画笔局部重绘需要填写重绘指令，或在「全局微调」中选择效果项。')
        return
      }
      maskDataUrl = exportMaskDataUrl()
      if (!maskDataUrl) {
        setError('蒙版导出失败，请清空后重新涂抹。')
        return
      }
    }

    const strengthObj =
      STRUCTURE_LEVELS.find((l) => l.value === structureStrength) || STRUCTURE_LEVELS[1]

    const controller = new AbortController()
    abortRef.current = controller
    let timedOut = false
    const timer = window.setTimeout(() => {
      timedOut = true
      controller.abort()
    }, REFINE_TIMEOUT_MS)

    setSubmitting(true)
    try {
      const body = {
        projectId,
        assetId: design.id,
        assetName: design.name,
        assetKind: design.kind,
        sourceImageUrl: workingSourceUrl,
        modelKey: modelKey.trim(),
        resolution,
        mode: effectiveMode,
        annotations:
          annotations.length > 0
            ? annotations.map((a) =>
                a.kind === 'box'
                  ? {
                      id: a.id,
                      kind: 'box',
                      x: a.x,
                      y: a.y,
                      w: a.w,
                      h: a.h,
                      instruction: a.instruction.trim(),
                    }
                  : {
                      id: a.id,
                      kind: 'pin',
                      x: a.x,
                      y: a.y,
                      instruction: a.instruction.trim(),
                    },
              )
            : [],
        strength: strengthObj.strengthNum,
        structureStrength,
        ...(design.kind === 'scene' && hasGlobalTuning ? { sceneTuning } : {}),
        ...(design.kind === 'prop' && hasGlobalTuning ? { propTuning } : {}),
        ...(design.kind === 'costume' && hasGlobalTuning
          ? { costumeTuning, ...(costumeTuning.preset ? { preset: costumeTuning.preset } : {}) }
          : {}),
        customPrompt: customPrompt.trim(),
        ...(maskDataUrl ? { maskDataUrl } : {}),
      }

      let res: Response
      try {
        res = await fetch('/api/asset/refine', {
          method: 'POST',
          credentials: 'include',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
          signal: controller.signal,
        })
      } catch (e) {
        if ((e as Error)?.name === 'AbortError') {
          throw new Error(timedOut ? '生成超时，请稍后重试或切换其他生图模型' : '已取消本次生成')
        }
        throw new Error('网络连接失败或本地服务未响应，请确认服务正在运行后重试')
      }

      let data: (ProxyErrBody & Partial<AssetRefineResponse> & { url?: string; data?: Partial<AssetRefineResponse> }) | null =
        null
      try {
        data = await res.json()
      } catch {
        throw new Error(`服务端返回了非 JSON 响应（HTTP ${res.status}）`)
      }

      if (!res.ok || data?.ok === false) {
        throw new Error(formatAssetRefineError(data, res.status))
      }

      const payload = data?.data && typeof data.data === 'object' ? data.data : data
      const imageUrl = String(payload?.imageUrl || data?.url || '').trim()
      if (!imageUrl) {
        throw new Error('接口未返回精修后的图片地址，请稍后重试')
      }

      const appliedPrompt = String(payload?.appliedPrompt || '').trim()
      const summaryNotes = String(payload?.summaryNotes || '').trim()
      const nextResult: AssetRefineResponse = {
        imageUrl,
        appliedPrompt,
        summaryNotes,
        mode: effectiveMode,
        annotationCount: payload?.annotationCount,
        presetId: payload?.presetId,
      }
      setResult(nextResult)
      setCompareView('curtain')
      setSplitPct(50)
    } catch (e) {
      setError((e as Error).message || '素材精修失败，请重试')
    } finally {
      window.clearTimeout(timer)
      if (abortRef.current === controller) abortRef.current = null
      setSubmitting(false)
    }
  }

  // 将当前结果采纳为下一轮底图（支持连续多轮局部微调 + 弹窗内版本撤回）
  const handleContinueFromResult = () => {
    if (!result) return
    const entry: AssetRefineVersion = {
      id: `ver-${Date.now()}`,
      beforeUrl: workingSourceUrl,
      afterUrl: result.imageUrl,
      appliedPrompt: result.appliedPrompt,
      summaryNotes: result.summaryNotes,
      mode: result.mode,
      createdAt: Date.now(),
    }
    setVersions((prev) => [...prev, entry])
    setWorkingSourceUrl(result.imageUrl)
    setResult(null)
    setAnnotations([])
    setSelectedAnnotationId(null)
    setStrokes([])
    setError('')
  }

  // 弹窗内撤回上一轮底图
  const handleUndoWorkingVersion = () => {
    if (result) {
      setResult(null)
      setError('')
      return
    }
    if (versions.length === 0) return
    const last = versions[versions.length - 1]
    setVersions((prev) => prev.slice(0, -1))
    setWorkingSourceUrl(last.beforeUrl)
    setAnnotations([])
    setSelectedAnnotationId(null)
    setStrokes([])
    setError('')
  }

  const handleApplyFinal = () => {
    const activeUrl = result?.imageUrl || (versions.length > 0 ? workingSourceUrl : '')
    if (!activeUrl) return
    const allNotes = [
      ...versions.map((v) => v.summaryNotes).filter(Boolean),
      ...(result?.summaryNotes ? [result.summaryNotes] : []),
    ]
    const lastPrompt =
      result?.appliedPrompt || versions[versions.length - 1]?.appliedPrompt || ''
    const lastMode = result?.mode || versions[versions.length - 1]?.mode || canvasMode
    onApply({
      imageUrl: activeUrl,
      appliedPrompt: lastPrompt,
      summaryNotes: [...new Set(allNotes)].join('；'),
      writeBackSummary,
      mode: lastMode,
    })
  }

  if (!open || typeof document === 'undefined') return null

  const quickHints =
    canvasMode === 'inpaint' ? INPAINT_QUICK_HINTS[design.kind] : ANNOTATION_QUICK_HINTS[design.kind]
  const canApply = Boolean(result || versions.length > 0)
  const localBadgeCount = annotations.length + (hasBrushStroke ? 1 : 0)
  const strengthIdx = STRUCTURE_LEVELS.findIndex((l) => l.value === structureStrength)

  return createPortal(
    <div
      className="ar-backdrop"
      role="presentation"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !submitting) onClose()
      }}
    >
      <div
        className="ar-modal ar-modal-v2"
        role="dialog"
        aria-modal="true"
        aria-label={`${design.name} 可视化精修`}
        onMouseDown={(e) => e.stopPropagation()}
      >
        <div className="ar-body ar-body-v2">
          {/* 左侧 65%：沉浸纯黑画布 + 顶部悬浮磨砂微条 + 底部实时白话摘要 */}
          <AssetRefineStage
            assetName={design.name}
            sourceImageUrl={workingSourceUrl}
            mode={canvasMode}
            submitting={submitting}
            elapsedSec={elapsedSec}
            onCancelGenerate={() => abortRef.current?.abort()}
            annotationTool={annotationTool}
            onChangeAnnotationTool={setAnnotationTool}
            annotations={annotations}
            selectedAnnotationId={selectedAnnotationId}
            onSelectAnnotation={setSelectedAnnotationId}
            onAddAnnotation={handleAddAnnotation}
            onUpdateAnnotation={handleUpdateAnnotation}
            onUndoAnnotation={() => setAnnotations((prev) => prev.slice(0, -1))}
            onClearAnnotations={() => {
              setAnnotations([])
              setSelectedAnnotationId(null)
            }}
            brushTool={brushTool}
            onChangeBrushTool={setBrushTool}
            brushSize={brushSize}
            onChangeBrushSize={setBrushSize}
            strokes={strokes}
            onPushStroke={(stroke) => setStrokes((prev) => [...prev, stroke])}
            onUndoStroke={() => setStrokes((prev) => prev.slice(0, -1))}
            onClearStrokes={() => setStrokes([])}
            imgDim={imgDim}
            onImgDimChange={setImgDim}
            result={result}
            compareView={compareView}
            onChangeCompareView={setCompareView}
            splitPct={splitPct}
            onChangeSplitPct={setSplitPct}
            plainSummary={plainSummary}
            onActivateMode={handleActivateCanvasMode}
          />

          {/* 右侧 368px：极简可视化精修面板 */}
          <aside className="ar-controls-col ar-controls-v2" aria-label="精修参数控制">
            {/* 顶部 48px 无框切换栏 */}
            <header className="ar-v2-topbar">
              <div className="ar-v2-tabs" role="tablist" aria-label="精修面板切换">
                <button
                  type="button"
                  role="tab"
                  aria-selected={activeTab === 'global'}
                  className={`ar-v2-tab${activeTab === 'global' ? ' is-active' : ''}`}
                  disabled={submitting}
                  onClick={() => setActiveTab('global')}
                >
                  全局微调
                  {hasGlobalTuning ? <span className="ar-v2-tab-dot" aria-hidden="true" /> : null}
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={activeTab === 'local'}
                  className={`ar-v2-tab${activeTab === 'local' ? ' is-active' : ''}`}
                  disabled={submitting}
                  onClick={() => {
                    setActiveTab('local')
                    if (canvasMode === 'preset') setCanvasMode('annotate')
                  }}
                >
                  局部标注
                  {localBadgeCount > 0 ? (
                    <span className="ar-v2-tab-count">{localBadgeCount}</span>
                  ) : null}
                </button>
              </div>
              <button
                type="button"
                className="ar-close-btn"
                aria-label="关闭可视化精修"
                title={submitting ? '生成中，请先等待或取消生成' : '关闭 (Esc)'}
                disabled={submitting}
                onClick={onClose}
              >
                ×
              </button>
            </header>

            <div className="ar-controls-scroll ar-v2-scroll">
              {versions.length > 0 ? (
                <div className="ar-history-bar">
                  <span>已迭代 {versions.length} 轮</span>
                  <button
                    type="button"
                    className="ar-tool-btn"
                    disabled={submitting}
                    onClick={handleUndoWorkingVersion}
                  >
                    撤回上一轮
                  </button>
                </div>
              ) : null}

              {activeTab === 'global' ? (
                <>
                  <TuningPanel
                    kind={design.kind}
                    sceneTuning={sceneTuning}
                    propTuning={propTuning}
                    costumeTuning={costumeTuning}
                    disabled={submitting}
                    onChangeSceneTuning={setSceneTuning}
                    onChangePropTuning={setPropTuning}
                    onChangeCostumeTuning={setCostumeTuning}
                    onChangeStructureStrength={setStructureStrength}
                  />

                  <section className="ar-v2-sec">
                    <div className="ar-v2-sec-head">
                      <span className="ar-v2-sec-title">补充说明（可选）</span>
                      <span className="ar-v2-sec-sub">{customPrompt.length}/2400</span>
                    </div>
                    <textarea
                      className="ar-textarea ar-v2-textarea"
                      maxLength={2400}
                      rows={2}
                      disabled={submitting}
                      placeholder={
                        design.kind === 'prop'
                          ? '可补充细节要求（如：保留手柄雕花，去掉背景阴影）'
                          : '可补充细节要求（如：保留前景路灯，天空微暗）'
                      }
                      value={customPrompt}
                      onChange={(e) => setCustomPrompt(e.target.value)}
                    />
                  </section>
                </>
              ) : (
                <>
                  {/* 局部标注子模式切换：图钉/框选 vs 画笔涂抹 */}
                  <div className="ar-v2-local-switch">
                    <button
                      type="button"
                      className={`ar-v2-mini-pill${canvasMode !== 'inpaint' ? ' is-active' : ''}`}
                      disabled={submitting}
                      onClick={() => setCanvasMode('annotate')}
                    >
                      ①②③ 图钉 / 框选
                    </button>
                    <button
                      type="button"
                      className={`ar-v2-mini-pill${canvasMode === 'inpaint' ? ' is-active' : ''}`}
                      disabled={submitting}
                      onClick={() => setCanvasMode('inpaint')}
                    >
                      画笔局部重绘
                    </button>
                  </div>

                  {canvasMode === 'inpaint' ? (
                    <div className="ar-tip-box">
                      画笔局部重绘会自动执行无损向内羽化像素融合：仅涂抹区重绘，<strong>未涂抹区 100% 保留原像素</strong>。可与「全局微调」叠加提交。
                    </div>
                  ) : (
                    <section className="ar-v2-sec">
                      <div className="ar-v2-sec-head">
                        <span className="ar-v2-sec-title">多处标注修改清单</span>
                        <span className="ar-v2-sec-sub">可与全局微调叠加</span>
                      </div>
                      <div className="ar-annot-list">
                        {annotations.length === 0 ? (
                          <div className="ar-annot-empty">
                            在左侧画面点击打 ① ② ③ 图钉，或用顶部悬浮微条切到「框选」拉出修改框。
                          </div>
                        ) : (
                          annotations.map((ann, idx) => {
                            const marker = annotationMarker(idx)
                            const selected = ann.id === selectedAnnotationId
                            return (
                              <div
                                key={ann.id}
                                className={`ar-annot-item${selected ? ' is-selected' : ''}`}
                                onClick={() => setSelectedAnnotationId(ann.id)}
                              >
                                <div className="ar-annot-item-head">
                                  <span className="ar-annot-item-meta">
                                    <span className="ar-annot-marker">{marker}</span>
                                    <span className="ar-annot-coord">
                                      {formatAnnotationCoordSummary(ann)}
                                    </span>
                                  </span>
                                  <button
                                    type="button"
                                    className="ar-annot-del"
                                    disabled={submitting}
                                    onClick={(e) => {
                                      e.stopPropagation()
                                      handleDeleteAnnotation(ann.id)
                                    }}
                                  >
                                    删除
                                  </button>
                                </div>
                                <textarea
                                  ref={(el) => {
                                    annotInputRefs.current[ann.id] = el
                                  }}
                                  className="ar-annot-input"
                                  rows={2}
                                  disabled={submitting}
                                  placeholder={`输入 ${marker} 处的修改指令`}
                                  value={ann.instruction}
                                  onFocus={() => setSelectedAnnotationId(ann.id)}
                                  onChange={(e) =>
                                    handleUpdateAnnotation(ann.id, { instruction: e.target.value })
                                  }
                                />
                              </div>
                            )
                          })
                        )}
                      </div>
                    </section>
                  )}

                  <section className="ar-v2-sec">
                    <div className="ar-v2-sec-head">
                      <span className="ar-v2-sec-title">常用指令</span>
                      <span className="ar-v2-sec-sub">点击填入</span>
                    </div>
                    <div className="ar-chip-list">
                      {quickHints.map((hint) => (
                        <button
                          key={hint}
                          type="button"
                          className="ar-chip"
                          disabled={submitting}
                          onClick={() => handleQuickHintClick(hint)}
                        >
                          + {hint}
                        </button>
                      ))}
                    </div>
                  </section>

                  <section className="ar-v2-sec">
                    <div className="ar-v2-sec-head">
                      <span className="ar-v2-sec-title">
                        {canvasMode === 'inpaint' ? '局部重绘指令' : '补充说明（可选）'}
                      </span>
                      <span className="ar-v2-sec-sub">{customPrompt.length}/2400</span>
                    </div>
                    <textarea
                      className="ar-textarea ar-v2-textarea"
                      maxLength={2400}
                      rows={2}
                      disabled={submitting}
                      placeholder={
                        canvasMode === 'inpaint'
                          ? '描述涂抹区域要改成什么'
                          : '补充整体约束或细节要求'
                      }
                      value={customPrompt}
                      onChange={(e) => setCustomPrompt(e.target.value)}
                    />
                  </section>
                </>
              )}

              {error ? (
                <div className="ar-error-box" role="alert">
                  {error}
                </div>
              ) : null}
            </div>

            {/* 底部固定操作区 */}
            <footer className="ar-footer ar-v2-footer">
              {result ? (
                <>
                  <div className="ar-footer-checks">
                    <label className="ar-check">
                      <input
                        type="checkbox"
                        checked={writeBackSummary}
                        disabled={submitting}
                        onChange={(e) => setWriteBackSummary(e.target.checked)}
                      />
                      <span>精修摘要写入{kindCn}中文摘要</span>
                    </label>
                  </div>
                  <div className="ar-footer-actions">
                    <button
                      type="button"
                      className="ar-btn"
                      disabled={submitting}
                      onClick={() => setResult(null)}
                    >
                      返回编辑
                    </button>
                    <button
                      type="button"
                      className="ar-btn"
                      disabled={submitting}
                      onClick={handleContinueFromResult}
                    >
                      继续精修
                    </button>
                    <button
                      type="button"
                      className="ar-btn is-primary"
                      disabled={submitting}
                      onClick={handleApplyFinal}
                    >
                      应用到{kindCn}卡
                    </button>
                  </div>
                </>
              ) : (
                <>
                  {/* 上行：结构保持强度滑块 */}
                  <div className="ar-v2-strength-row">
                    <span className="ar-v2-strength-label">结构保持</span>
                    <input
                      type="range"
                      className="ar-v2-strength-slider"
                      min={0}
                      max={2}
                      step={1}
                      value={strengthIdx >= 0 ? strengthIdx : 1}
                      disabled={submitting}
                      aria-label="结构保持强度"
                      onChange={(e) => {
                        const lv = STRUCTURE_LEVELS[Number(e.target.value)]
                        if (lv) setStructureStrength(lv.value)
                      }}
                    />
                    <span className="ar-v2-strength-val">
                      {STRUCTURE_LEVELS[strengthIdx >= 0 ? strengthIdx : 1].label}
                    </span>
                  </div>

                  {/* 中行：生图模型下拉 + 1K/2K/4K 积分分段条 */}
                  <div className="ar-v2-spec-row">
                    <CapModelSelect
                      cap="image"
                      label="生图模型"
                      settings={settings}
                      value={modelKey}
                      activeSpec={resolution}
                      onChange={setModelKey}
                      storageKey={MODEL_STORAGE_KEY}
                      compact
                      disabled={submitting}
                      className="ar-v2-model-select"
                    />
                    <ImageResolutionSelect
                      compact
                      cap="image"
                      settings={settings}
                      modelKey={modelKey || undefined}
                      value={resolution}
                      onChange={setResolution}
                      disabled={submitting}
                      storageKey={RES_STORAGE_KEY}
                    />
                  </div>

                  {/* 下行：左侧积分摘要 + 右侧应用/主按钮「✨ 开始精修」 */}
                  <div className="ar-v2-action-row">
                    <span className="ar-v2-price-tag" title="预计本次精修消耗积分">
                      {refinePriceEst.label}
                    </span>

                    <div className="ar-v2-action-btns">
                      {canApply ? (
                        <button
                          type="button"
                          className="ar-btn ar-v2-apply-btn"
                          disabled={submitting}
                          onClick={handleApplyFinal}
                        >
                          应用
                        </button>
                      ) : null}

                      <button
                        type="button"
                        className="ar-v2-primary-btn"
                        disabled={submitting}
                        onClick={() => void handleGenerate()}
                      >
                        {submitting ? '精修中…' : '✨ 开始精修'}
                      </button>
                    </div>
                  </div>
                </>
              )}
            </footer>
          </aside>
        </div>
      </div>
    </div>,
    document.body,
  )
}
