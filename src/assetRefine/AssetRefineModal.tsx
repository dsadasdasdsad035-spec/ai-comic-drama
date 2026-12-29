import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { CapModelSelect } from '../ModelSelect'
import { estimateImageCreditsFromSettings, type ImageResolution } from '../pricing'
import { ImageResolutionSelect, readStoredImageResolution, writeStoredImageResolution } from '../ImageResolutionSelect'
import { AssetRefineStage, renderStrokesToCanvas } from './AssetRefineStage'
import {
  ANNOTATION_QUICK_HINTS,
  annotationMarker,
  formatAnnotationCoordSummary,
  formatAssetRefineError,
  INPAINT_QUICK_HINTS,
  presetsForKind,
  type AnnotationTool,
  type AssetAnnotation,
  type AssetRefineModalProps,
  type AssetRefineMode,
  type AssetRefineResponse,
  type AssetRefineVersion,
  type BrushStroke,
  type BrushTool,
  type CompareViewMode,
  type ProxyErrBody,
} from './types'
import './assetRefine.css'

const REFINE_TIMEOUT_MS = 200_000
const MASK_MAX_DIM = 1536
const MODEL_STORAGE_KEY = 'storyboard-asset-refine-image-model'
const RES_STORAGE_KEY = 'storyboard-asset-refine-image-res'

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
  const presets = useMemo(() => presetsForKind(design.kind), [design.kind])
  const kindCn = design.kind === 'prop' ? '道具' : '场景'

  // 当前工作底图（支持弹窗内连续多轮迭代精修与逐级撤回）
  const [workingSourceUrl, setWorkingSourceUrl] = useState(sourceImageUrl)
  const [versions, setVersions] = useState<AssetRefineVersion[]>([])

  const [mode, setMode] = useState<AssetRefineMode>('annotate')
  const [modelKey, setModelKey] = useState<string>(initialModelKey || '')
  const [resolution, setResolutionState] = useState<ImageResolution>(() =>
    readStoredImageResolution(RES_STORAGE_KEY, '1K'),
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

  // 标注模式状态
  const [annotationTool, setAnnotationTool] = useState<AnnotationTool>('pin')
  const [annotations, setAnnotations] = useState<AssetAnnotation[]>([])
  const [selectedAnnotationId, setSelectedAnnotationId] = useState<string | null>(null)

  // 画笔模式状态
  const [brushTool, setBrushTool] = useState<BrushTool>('brush')
  const [brushSize, setBrushSize] = useState<number>(48)
  const [strokes, setStrokes] = useState<BrushStroke[]>([])
  const [imgDim, setImgDim] = useState<{ w: number; h: number }>({ w: 1280, h: 720 })

  // 预设与补充参数
  const [presetId, setPresetId] = useState<string>('')
  const [strength, setStrength] = useState<number>(70)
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
    setMode('annotate')
    setAnnotationTool('pin')
    setAnnotations([])
    setSelectedAnnotationId(null)
    setStrokes([])
    setPresetId('')
    setStrength(70)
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
        if (mode === 'inpaint') {
          e.preventDefault()
          setStrokes((prev) => (prev.length ? prev.slice(0, -1) : prev))
        } else if (mode === 'annotate') {
          e.preventDefault()
          setAnnotations((prev) => (prev.length ? prev.slice(0, -1) : prev))
        }
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [open, submitting, mode, result, onClose])

  const canvasDims = useMemo(() => {
    const { w, h } = imgDim
    if (!w || !h) return { width: 1024, height: 1024 }
    const scale = Math.min(1, MASK_MAX_DIM / Math.max(w, h))
    return {
      width: Math.max(64, Math.round(w * scale)),
      height: Math.max(64, Math.round(h * scale)),
    }
  }, [imgDim])

  // 导出纯黑白蒙版 dataURL（涂抹区纯白，未涂区纯黑；与原图等比例）
  const exportMaskDataUrl = useCallback((): string => {
    const { width, height } = canvasDims
    const alphaLayer = document.createElement('canvas')
    alphaLayer.width = width
    alphaLayer.height = height
    // 二值蒙版编码像素，不参与界面视觉呈现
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

  const handleAddAnnotation = useCallback((ann: AssetAnnotation) => {
    setAnnotations((prev) => [...prev, ann])
    setSelectedAnnotationId(ann.id)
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
    if (mode === 'annotate') {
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

    if (mode === 'annotate') {
      if (annotations.length === 0 && !presetId && !customPrompt.trim()) {
        setError('请先在左侧画面打 ① ② ③ 图钉或拉框标注，并填写修改指令。')
        return
      }
      const emptyIdx = annotations.findIndex((a) => !a.instruction.trim())
      if (emptyIdx >= 0) {
        const target = annotations[emptyIdx]
        setSelectedAnnotationId(target.id)
        annotInputRefs.current[target.id]?.focus()
        setError(`请为第 ${annotationMarker(emptyIdx)} 处标注填写具体的修改指令，或删除空白标注。`)
        return
      }
    }

    let maskDataUrl: string | undefined
    if (mode === 'inpaint') {
      const hasBrushStroke = strokes.some((s) => s.tool === 'brush' && s.points.length > 0)
      if (!hasBrushStroke) {
        setError('请先使用画笔在左侧画面涂抹需要局部重绘的区域。')
        return
      }
      if (!customPrompt.trim() && !presetId) {
        setError('请填写局部重绘修改指令，或叠加选择一项光影/材质预设。')
        return
      }
      maskDataUrl = exportMaskDataUrl()
      if (!maskDataUrl) {
        setError('蒙版导出失败，请清空后重新涂抹。')
        return
      }
    }

    if (mode === 'preset' && !presetId && !customPrompt.trim()) {
      setError('请先选择一项氛围或材质预设，或填写补充修改指令。')
      return
    }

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
        mode,
        annotations:
          mode === 'annotate'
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
        preset: presetId,
        strength,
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
        mode,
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
    const lastMode = result?.mode || versions[versions.length - 1]?.mode || mode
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
    mode === 'inpaint' ? INPAINT_QUICK_HINTS[design.kind] : ANNOTATION_QUICK_HINTS[design.kind]
  const canApply = Boolean(result || versions.length > 0)

  return createPortal(
    <div
      className="ar-backdrop"
      role="presentation"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !submitting) onClose()
      }}
    >
      <div
        className="ar-modal"
        role="dialog"
        aria-modal="true"
        aria-label={`${design.name} 标注精修`}
        onMouseDown={(e) => e.stopPropagation()}
      >
        {/* 顶栏 */}
        <header className="ar-header">
          <div className="ar-header-left">
            <h3 className="ar-title">标注精修</h3>
            <span className={`ar-kind-badge${design.kind === 'prop' ? ' is-prop' : ''}`}>
              {kindCn}
            </span>
            <span className="ar-asset-pill" title={design.name}>
              {design.name}
            </span>
          </div>

          <div className="ar-mode-tabs" role="tablist" aria-label="精修模式">
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'annotate'}
              className={`ar-mode-tab${mode === 'annotate' ? ' is-active' : ''}`}
              disabled={submitting}
              onClick={() => {
                setMode('annotate')
                setResult(null)
                setError('')
              }}
            >
              ①②③ 标注修改
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'inpaint'}
              className={`ar-mode-tab${mode === 'inpaint' ? ' is-active' : ''}`}
              disabled={submitting}
              onClick={() => {
                setMode('inpaint')
                setResult(null)
                setError('')
              }}
            >
              画笔局部重绘
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'preset'}
              className={`ar-mode-tab${mode === 'preset' ? ' is-active' : ''}`}
              disabled={submitting}
              onClick={() => {
                setMode('preset')
                setResult(null)
                setError('')
              }}
            >
              光影/材质预设
            </button>
          </div>

          <div className="ar-header-right">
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
              className="ar-model-select"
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
            <button
              type="button"
              className="ar-close-btn"
              aria-label="关闭标注精修"
              title={submitting ? '生成中，请先等待或取消生成' : '关闭 (Esc)'}
              disabled={submitting}
              onClick={onClose}
            >
              ×
            </button>
          </div>
        </header>

        {/* 主体双栏 */}
        <div className="ar-body">
          <AssetRefineStage
            assetName={design.name}
            sourceImageUrl={workingSourceUrl}
            mode={mode}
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
          />

          {/* 右侧控制面板 */}
          <aside className="ar-controls-col" aria-label="精修参数控制">
            <div className="ar-controls-scroll">
              {versions.length > 0 ? (
                <div className="ar-history-bar">
                  <span>已迭代 {versions.length} 轮（基于新图继续精修）</span>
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

              {/* 模式 1：多处图钉/框选标注清单 */}
              {mode === 'annotate' ? (
                <section className="ar-section">
                  <div className="ar-section-head">
                    <span className="ar-section-title">多处标注修改清单</span>
                    <span className="ar-section-hint">点击左侧画面打点或拉框，一次批量精修</span>
                  </div>
                  <div className="ar-annot-list">
                    {annotations.length === 0 ? (
                      <div className="ar-annot-empty">
                        在左侧画面点击打 ① ② ③ 图钉，或切换到「框选区域」拖出修改框，每处填写修改要求后一次提交批量精修。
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
                              placeholder={`输入 ${marker} 处的修改指令（例如：把招牌改为发光霓虹灯牌）`}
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
              ) : null}

              {/* 模式 2：画笔局部重绘说明 */}
              {mode === 'inpaint' ? (
                <div className="ar-tip-box">
                  画笔局部重绘会在服务端自动执行无损向内羽化像素融合：仅涂抹区采纳重绘结果，<strong>未涂抹区域 100% 保留原像素不变</strong>。
                </div>
              ) : null}

              {/* 一键氛围/材质预设（预设模式为主，标注/画笔模式也可按需叠加） */}
              <section className="ar-section">
                <div className="ar-section-head">
                  <span className="ar-section-title">
                    {design.kind === 'prop' ? '道具材质与规范预设' : '场景氛围与光影预设'}
                  </span>
                  <span className="ar-section-hint">
                    {mode === 'preset' ? '一键切换' : '可选叠加（再次点击取消）'}
                  </span>
                </div>
                <div className="ar-preset-grid">
                  {presets.map((p) => {
                    const active = presetId === p.id
                    return (
                      <button
                        key={p.id}
                        type="button"
                        className={`ar-preset-pill${active ? ' is-active' : ''}`}
                        disabled={submitting}
                        onClick={() => setPresetId((curr) => (curr === p.id ? '' : p.id))}
                      >
                        <span className="ar-preset-name">{p.label}</span>
                        <span className="ar-preset-desc">{p.desc}</span>
                      </button>
                    )
                  })}
                </div>
              </section>

              {/* 快捷指令示例 */}
              {mode !== 'preset' ? (
                <section className="ar-section">
                  <div className="ar-section-head">
                    <span className="ar-section-title">常用精修指令</span>
                    <span className="ar-section-hint">
                      {mode === 'annotate' && annotations.length > 0
                        ? '点击填入当前选中标注'
                        : '点击追加到下方说明'}
                    </span>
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
              ) : null}

              {/* 精修幅度 */}
              <section className="ar-section">
                <div className="ar-section-head">
                  <span className="ar-section-title">精修幅度</span>
                  <span className="ar-section-hint">
                    {strength <= 35 ? '克制微调' : strength <= 75 ? '均衡精修' : '深度重塑'}
                  </span>
                </div>
                <div className="ar-slider-row">
                  <input
                    type="range"
                    min={15}
                    max={100}
                    step={5}
                    value={strength}
                    disabled={submitting}
                    onChange={(e) => setStrength(Number(e.target.value))}
                  />
                  <span className="ar-slider-val">{strength}%</span>
                </div>
              </section>

              {/* 修改 / 补充指令 */}
              <section className="ar-section">
                <div className="ar-section-head">
                  <span className="ar-section-title">
                    {mode === 'inpaint' ? '局部重绘指令' : '全局补充说明（可选）'}
                  </span>
                  <span className="ar-section-hint">{customPrompt.length}/2400</span>
                </div>
                <textarea
                  className="ar-textarea"
                  maxLength={2400}
                  disabled={submitting}
                  placeholder={
                    mode === 'inpaint'
                      ? '描述涂抹区域要改成什么（例如：清理地面杂物并加入雨夜湿润倒影）'
                      : '补充整体光影、材质或画风约束（例如：保持原有青蓝冷调，不要改变前景栏杆）'
                  }
                  value={customPrompt}
                  onChange={(e) => setCustomPrompt(e.target.value)}
                />
              </section>

              {error ? (
                <div className="ar-error-box" role="alert">
                  {error}
                </div>
              ) : null}
            </div>

            {/* 底部动作条 */}
            <footer className="ar-footer">
              {canApply ? (
                <div className="ar-footer-checks">
                  <label className="ar-check">
                    <input
                      type="checkbox"
                      checked={writeBackSummary}
                      disabled={submitting}
                      onChange={(e) => setWriteBackSummary(e.target.checked)}
                    />
                    <span>将精修摘要补充写入{kindCn}中文摘要</span>
                  </label>
                </div>
              ) : null}

              <div className="ar-footer-actions">
                {result ? (
                  <>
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
                      title="把当前精修结果设为新底图，继续进行下一轮标注或局部涂抹"
                    >
                      继续精修
                    </button>
                    <button
                      type="button"
                      className="ar-btn is-accent"
                      disabled={submitting}
                      onClick={() => void handleGenerate()}
                    >
                      重新生成
                    </button>
                    <button
                      type="button"
                      className="ar-btn is-primary"
                      disabled={submitting}
                      onClick={handleApplyFinal}
                    >
                      应用到{kindCn}卡
                    </button>
                  </>
                ) : (
                  <>
                    <button
                      type="button"
                      className="ar-btn"
                      disabled={submitting}
                      onClick={onClose}
                    >
                      取消
                    </button>
                    {versions.length > 0 ? (
                      <button
                        type="button"
                        className="ar-btn is-primary"
                        disabled={submitting}
                        onClick={handleApplyFinal}
                      >
                        应用当前结果
                      </button>
                    ) : null}
                    <button
                      type="button"
                      className="ar-btn is-accent"
                      disabled={submitting}
                      onClick={() => void handleGenerate()}
                    >
                      {submitting
                        ? '精修生成中…'
                        : `${
                            mode === 'annotate'
                              ? `生成对比${annotations.length ? `（${annotations.length} 处标注）` : ''}`
                              : mode === 'inpaint'
                                ? '局部重绘对比'
                                : '套用预设对比'
                          } · ${resolution} ${refinePriceEst.label}`}
                    </button>
                  </>
                )}
              </div>
            </footer>
          </aside>
        </div>
      </div>
    </div>,
    document.body,
  )
}
