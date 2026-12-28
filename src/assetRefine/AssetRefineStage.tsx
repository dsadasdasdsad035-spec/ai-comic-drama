import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  annotationMarker,
  MAX_ANNOTATIONS,
  type AnnotationTool,
  type AssetAnnotation,
  type AssetRefineMode,
  type AssetRefineResponse,
  type BrushStroke,
  type BrushTool,
  type CompareViewMode,
} from './types'

const MASK_MAX_DIM = 1536

export function renderStrokesToCanvas(
  canvas: HTMLCanvasElement,
  strokes: BrushStroke[],
  strokeColor: string,
) {
  const ctx = canvas.getContext('2d')
  if (!ctx) return
  ctx.clearRect(0, 0, canvas.width, canvas.height)
  ctx.lineCap = 'round'
  ctx.lineJoin = 'round'

  for (const stroke of strokes) {
    if (stroke.points.length === 0) continue
    ctx.save()
    ctx.globalCompositeOperation = stroke.tool === 'eraser' ? 'destination-out' : 'source-over'
    ctx.strokeStyle = strokeColor
    ctx.fillStyle = strokeColor
    ctx.lineWidth = stroke.size

    if (stroke.points.length === 1) {
      const p = stroke.points[0]
      ctx.beginPath()
      ctx.arc(p.x, p.y, stroke.size / 2, 0, Math.PI * 2)
      ctx.fill()
    } else {
      ctx.beginPath()
      ctx.moveTo(stroke.points[0].x, stroke.points[0].y)
      for (let i = 1; i < stroke.points.length; i += 1) {
        const prev = stroke.points[i - 1]
        const curr = stroke.points[i]
        const midX = (prev.x + curr.x) / 2
        const midY = (prev.y + curr.y) / 2
        ctx.quadraticCurveTo(prev.x, prev.y, midX, midY)
      }
      const last = stroke.points[stroke.points.length - 1]
      ctx.lineTo(last.x, last.y)
      ctx.stroke()
    }
    ctx.restore()
  }
}

type AssetRefineStageProps = {
  assetName: string
  sourceImageUrl: string
  mode: AssetRefineMode
  submitting: boolean
  elapsedSec: number
  onCancelGenerate: () => void
  // 标注模式
  annotationTool: AnnotationTool
  onChangeAnnotationTool: (tool: AnnotationTool) => void
  annotations: AssetAnnotation[]
  selectedAnnotationId: string | null
  onSelectAnnotation: (id: string | null) => void
  onAddAnnotation: (ann: AssetAnnotation) => void
  onUpdateAnnotation: (id: string, patch: Partial<AssetAnnotation>) => void
  onUndoAnnotation: () => void
  onClearAnnotations: () => void
  // 画笔模式
  brushTool: BrushTool
  onChangeBrushTool: (tool: BrushTool) => void
  brushSize: number
  onChangeBrushSize: (size: number) => void
  strokes: BrushStroke[]
  onPushStroke: (stroke: BrushStroke) => void
  onUndoStroke: () => void
  onClearStrokes: () => void
  imgDim: { w: number; h: number }
  onImgDimChange: (dim: { w: number; h: number }) => void
  // 结果对比
  result: AssetRefineResponse | null
  compareView: CompareViewMode
  onChangeCompareView: (view: CompareViewMode) => void
  splitPct: number
  onChangeSplitPct: (pct: number) => void
}

function clamp01(v: number): number {
  return Math.max(0, Math.min(1, Math.round(v * 10000) / 10000))
}

export function AssetRefineStage({
  assetName,
  sourceImageUrl,
  mode,
  submitting,
  elapsedSec,
  onCancelGenerate,
  annotationTool,
  onChangeAnnotationTool,
  annotations,
  selectedAnnotationId,
  onSelectAnnotation,
  onAddAnnotation,
  onUpdateAnnotation,
  onUndoAnnotation,
  onClearAnnotations,
  brushTool,
  onChangeBrushTool,
  brushSize,
  onChangeBrushSize,
  strokes,
  onPushStroke,
  onUndoStroke,
  onClearStrokes,
  imgDim,
  onImgDimChange,
  result,
  compareView,
  onChangeCompareView,
  splitPct,
  onChangeSplitPct,
}: AssetRefineStageProps) {
  const displayCanvasRef = useRef<HTMLCanvasElement | null>(null)
  const annotLayerRef = useRef<HTMLDivElement | null>(null)
  const compareWrapRef = useRef<HTMLDivElement | null>(null)

  // 画笔状态
  const drawingStrokeRef = useRef<BrushStroke | null>(null)
  const isDrawingBrushRef = useRef(false)
  const [cursorPos, setCursorPos] = useState<{ x: number; y: number; radius: number } | null>(null)

  // 框选拖拽与标注移动状态
  const [draftBox, setDraftBox] = useState<{ x: number; y: number; w: number; h: number } | null>(
    null,
  )
  const draftStartRef = useRef<{ x: number; y: number } | null>(null)
  const dragMoveRef = useRef<{
    id: string
    kind: 'pin' | 'box'
    offsetX: number
    offsetY: number
    w: number
    h: number
  } | null>(null)

  // 卷帘拖动状态
  const [draggingSplit, setDraggingSplit] = useState(false)

  const canvasDims = useMemo(() => {
    const { w, h } = imgDim
    if (!w || !h) return { width: 1024, height: 1024 }
    const scale = Math.min(1, MASK_MAX_DIM / Math.max(w, h))
    return {
      width: Math.max(64, Math.round(w * scale)),
      height: Math.max(64, Math.round(h * scale)),
    }
  }, [imgDim])

  // 重绘可见画笔涂抹层（读取主题 --accent 语义色）
  const repaintDisplayCanvas = useCallback((strokeList: BrushStroke[]) => {
    const canvas = displayCanvasRef.current
    if (!canvas) return
    const ctx = canvas.getContext('2d')
    if (!ctx) return
    ctx.clearRect(0, 0, canvas.width, canvas.height)
    if (strokeList.length === 0) return

    const accentColor =
      typeof window !== 'undefined'
        ? window.getComputedStyle(document.documentElement).getPropertyValue('--accent').trim() ||
          'currentColor'
        : 'currentColor'

    const offscreen = document.createElement('canvas')
    offscreen.width = canvas.width
    offscreen.height = canvas.height
    renderStrokesToCanvas(offscreen, strokeList, accentColor)

    ctx.save()
    ctx.globalAlpha = 0.48
    ctx.drawImage(offscreen, 0, 0)
    ctx.restore()
  }, [])

  useEffect(() => {
    if (mode !== 'inpaint' || result) return
    repaintDisplayCanvas(strokes)
  }, [mode, result, strokes, canvasDims, repaintDisplayCanvas])

  // 卷帘拖动监听
  const updateSplitFromClientX = useCallback(
    (clientX: number) => {
      const el = compareWrapRef.current
      if (!el) return
      const rect = el.getBoundingClientRect()
      if (rect.width <= 0) return
      const pct = ((clientX - rect.left) / rect.width) * 100
      onChangeSplitPct(Math.max(0, Math.min(100, pct)))
    },
    [onChangeSplitPct],
  )

  useEffect(() => {
    if (!draggingSplit) return
    const onMove = (e: PointerEvent) => updateSplitFromClientX(e.clientX)
    const onUp = () => setDraggingSplit(false)
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
    window.addEventListener('pointercancel', onUp)
    return () => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      window.removeEventListener('pointercancel', onUp)
    }
  }, [draggingSplit, updateSplitFromClientX])

  // 标注叠加层归一化坐标换算
  const pointerToUnit = (clientX: number, clientY: number) => {
    const el = annotLayerRef.current
    if (!el) return null
    const rect = el.getBoundingClientRect()
    if (rect.width <= 0 || rect.height <= 0) return null
    return {
      x: clamp01((clientX - rect.left) / rect.width),
      y: clamp01((clientY - rect.top) / rect.height),
    }
  }

  const handleAnnotLayerPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (submitting || result || mode !== 'annotate') return
    if (e.target !== e.currentTarget) return
    if (annotations.length >= MAX_ANNOTATIONS) return
    const pt = pointerToUnit(e.clientX, e.clientY)
    if (!pt) return

    if (annotationTool === 'pin') {
      const id = `ann-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`
      onAddAnnotation({
        id,
        kind: 'pin',
        x: pt.x,
        y: pt.y,
        instruction: '',
      })
      return
    }

    e.currentTarget.setPointerCapture(e.pointerId)
    draftStartRef.current = pt
    setDraftBox({ x: pt.x, y: pt.y, w: 0, h: 0 })
  }

  const handleAnnotLayerPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (submitting || result) return
    const pt = pointerToUnit(e.clientX, e.clientY)
    if (!pt) return

    if (dragMoveRef.current) {
      const drag = dragMoveRef.current
      if (drag.kind === 'pin') {
        onUpdateAnnotation(drag.id, { x: pt.x, y: pt.y })
      } else {
        const nextX = clamp01(Math.min(1 - drag.w, Math.max(0, pt.x - drag.offsetX)))
        const nextY = clamp01(Math.min(1 - drag.h, Math.max(0, pt.y - drag.offsetY)))
        onUpdateAnnotation(drag.id, { x: nextX, y: nextY })
      }
      return
    }

    if (draftStartRef.current) {
      const start = draftStartRef.current
      const x = Math.min(start.x, pt.x)
      const y = Math.min(start.y, pt.y)
      const w = Math.abs(pt.x - start.x)
      const h = Math.abs(pt.y - start.y)
      setDraftBox({ x, y, w, h })
    }
  }

  const handleAnnotLayerPointerUp = () => {
    if (dragMoveRef.current) {
      dragMoveRef.current = null
      return
    }
    if (draftStartRef.current && draftBox) {
      const box = draftBox
      draftStartRef.current = null
      setDraftBox(null)
      // 过小拖动忽略（防止误触拉出 0 像素框）
      if (box.w >= 0.025 && box.h >= 0.025 && annotations.length < MAX_ANNOTATIONS) {
        const id = `ann-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`
        onAddAnnotation({
          id,
          kind: 'box',
          x: clamp01(box.x),
          y: clamp01(box.y),
          w: clamp01(box.w),
          h: clamp01(box.h),
          instruction: '',
        })
      }
    }
  }

  // 画笔指针事件
  const pointerToCanvas = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const canvas = displayCanvasRef.current
    if (!canvas) return null
    const rect = canvas.getBoundingClientRect()
    if (rect.width <= 0 || rect.height <= 0) return null
    const relX = e.clientX - rect.left
    const relY = e.clientY - rect.top
    const scaleX = canvas.width / rect.width
    const scaleY = canvas.height / rect.height
    return {
      cx: relX * scaleX,
      cy: relY * scaleY,
      relX,
      relY,
      displayRadius: Math.max(4, (brushSize / 2) * (rect.width / canvas.width)),
    }
  }

  const handleCanvasPointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (submitting || result) return
    const pt = pointerToCanvas(e)
    if (!pt) return
    e.currentTarget.setPointerCapture(e.pointerId)
    isDrawingBrushRef.current = true
    const nextStroke: BrushStroke = {
      tool: brushTool,
      size: brushSize,
      points: [{ x: pt.cx, y: pt.cy }],
    }
    drawingStrokeRef.current = nextStroke
    setCursorPos({ x: pt.relX, y: pt.relY, radius: pt.displayRadius })
    repaintDisplayCanvas([...strokes, nextStroke])
  }

  const handleCanvasPointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const pt = pointerToCanvas(e)
    if (!pt) return
    setCursorPos({ x: pt.relX, y: pt.relY, radius: pt.displayRadius })
    if (!isDrawingBrushRef.current || !drawingStrokeRef.current) return
    drawingStrokeRef.current.points.push({ x: pt.cx, y: pt.cy })
    repaintDisplayCanvas([...strokes, drawingStrokeRef.current])
  }

  const finishBrushStroke = () => {
    if (!isDrawingBrushRef.current || !drawingStrokeRef.current) return
    const finished = drawingStrokeRef.current
    isDrawingBrushRef.current = false
    drawingStrokeRef.current = null
    onPushStroke(finished)
  }

  return (
    <section className="ar-stage-col" aria-label="素材精修画布与对比">
      <div className="ar-stage-toolbar">
        {result ? (
          <>
            <div className="ar-stage-toolbar-group">
              <span className="ar-stage-label">对比视图</span>
              <button
                type="button"
                className={`ar-tool-btn${compareView === 'curtain' ? ' is-active' : ''}`}
                onClick={() => onChangeCompareView('curtain')}
              >
                卷帘对比
              </button>
              <button
                type="button"
                className={`ar-tool-btn${compareView === 'before' ? ' is-active' : ''}`}
                onClick={() => onChangeCompareView('before')}
              >
                查看原图
              </button>
              <button
                type="button"
                className={`ar-tool-btn${compareView === 'after' ? ' is-active' : ''}`}
                onClick={() => onChangeCompareView('after')}
              >
                查看新图
              </button>
            </div>
            <span className="ar-stage-meta">
              {compareView === 'curtain'
                ? '左右拖动分隔线对比细节'
                : compareView === 'before'
                  ? '当前显示：精修前原图'
                  : '当前显示：精修后新图'}
            </span>
          </>
        ) : mode === 'annotate' ? (
          <>
            <div className="ar-stage-toolbar-group">
              <button
                type="button"
                className={`ar-tool-btn${annotationTool === 'pin' ? ' is-active' : ''}`}
                disabled={submitting}
                onClick={() => onChangeAnnotationTool('pin')}
                title="点击画面打 ① ② ③ 数字图钉"
              >
                图钉标注
              </button>
              <button
                type="button"
                className={`ar-tool-btn${annotationTool === 'box' ? ' is-active' : ''}`}
                disabled={submitting}
                onClick={() => onChangeAnnotationTool('box')}
                title="在画面按住拖出修改框选区域"
              >
                框选区域
              </button>
            </div>
            <div className="ar-stage-toolbar-group">
              <span className="ar-stage-meta">
                已标 {annotations.length}/{MAX_ANNOTATIONS}
              </span>
              <button
                type="button"
                className="ar-tool-btn"
                disabled={submitting || annotations.length === 0}
                onClick={onUndoAnnotation}
                title="撤回最后一条标注"
              >
                撤回标注
              </button>
              <button
                type="button"
                className="ar-tool-btn"
                disabled={submitting || annotations.length === 0}
                onClick={onClearAnnotations}
              >
                清空
              </button>
            </div>
          </>
        ) : mode === 'inpaint' ? (
          <>
            <div className="ar-stage-toolbar-group">
              <button
                type="button"
                className={`ar-tool-btn${brushTool === 'brush' ? ' is-active' : ''}`}
                disabled={submitting}
                onClick={() => onChangeBrushTool('brush')}
              >
                画笔
              </button>
              <button
                type="button"
                className={`ar-tool-btn${brushTool === 'eraser' ? ' is-active' : ''}`}
                disabled={submitting}
                onClick={() => onChangeBrushTool('eraser')}
              >
                橡皮擦
              </button>
              <label className="ar-brush-size">
                <span>大小</span>
                <input
                  type="range"
                  min={10}
                  max={140}
                  step={2}
                  value={brushSize}
                  disabled={submitting}
                  onChange={(e) => onChangeBrushSize(Number(e.target.value))}
                />
                <span>{brushSize}</span>
              </label>
            </div>
            <div className="ar-stage-toolbar-group">
              <button
                type="button"
                className="ar-tool-btn"
                disabled={submitting || strokes.length === 0}
                onClick={onUndoStroke}
                title="撤销上一笔 (Ctrl/Cmd+Z)"
              >
                撤销
              </button>
              <button
                type="button"
                className="ar-tool-btn"
                disabled={submitting || strokes.length === 0}
                onClick={onClearStrokes}
              >
                清空蒙版
              </button>
            </div>
          </>
        ) : (
          <>
            <span className="ar-stage-label">当前底图预览</span>
            <span className="ar-stage-meta">
              {imgDim.w} × {imgDim.h} · 选择右侧光影/材质预设后点击生成对比
            </span>
          </>
        )}
      </div>

      <div className="ar-stage-viewport">
        {result ? (
          <div
            ref={compareWrapRef}
            className="ar-compare-wrap"
            role={compareView === 'curtain' ? 'slider' : undefined}
            aria-label="Before / After 卷帘对比"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={Math.round(splitPct)}
            tabIndex={compareView === 'curtain' ? 0 : -1}
            onPointerDown={(e) => {
              if (compareView !== 'curtain') return
              setDraggingSplit(true)
              updateSplitFromClientX(e.clientX)
            }}
            onKeyDown={(e) => {
              if (compareView !== 'curtain') return
              if (e.key === 'ArrowLeft') {
                e.preventDefault()
                onChangeSplitPct(Math.max(0, splitPct - 5))
              } else if (e.key === 'ArrowRight') {
                e.preventDefault()
                onChangeSplitPct(Math.min(100, splitPct + 5))
              }
            }}
          >
            <img
              className="ar-compare-base"
              src={compareView === 'before' ? sourceImageUrl : result.imageUrl}
              alt={compareView === 'before' ? `${assetName} 原图` : `${assetName} 精修后`}
              draggable={false}
            />
            {compareView === 'curtain' ? (
              <>
                <img
                  className="ar-compare-before"
                  src={sourceImageUrl}
                  alt={`${assetName} 精修前`}
                  draggable={false}
                  style={{ clipPath: `inset(0 ${100 - splitPct}% 0 0)` }}
                />
                <div className="ar-compare-divider" style={{ left: `${splitPct}%` }}>
                  <span className="ar-compare-handle" aria-hidden="true">
                    ⇄
                  </span>
                </div>
                <span className="ar-corner-badge is-left">原图 Before</span>
                <span className="ar-corner-badge is-right">精修后 After</span>
              </>
            ) : (
              <span className="ar-corner-badge is-left">
                {compareView === 'before' ? '原图 Before' : '精修后 After'}
              </span>
            )}
          </div>
        ) : (
          <div className="ar-media-frame">
            <img
              className="ar-source-img"
              src={sourceImageUrl}
              alt={assetName}
              draggable={false}
              onLoad={(e) => {
                const el = e.currentTarget
                if (el.naturalWidth > 0 && el.naturalHeight > 0) {
                  onImgDimChange({ w: el.naturalWidth, h: el.naturalHeight })
                }
              }}
            />

            {mode === 'annotate' ? (
              <>
                <div
                  ref={annotLayerRef}
                  className="ar-annot-layer"
                  onPointerDown={handleAnnotLayerPointerDown}
                  onPointerMove={handleAnnotLayerPointerMove}
                  onPointerUp={handleAnnotLayerPointerUp}
                  onPointerCancel={handleAnnotLayerPointerUp}
                >
                  {annotations.map((ann, idx) => {
                    const marker = annotationMarker(idx)
                    const selected = ann.id === selectedAnnotationId
                    if (ann.kind === 'pin') {
                      return (
                        <button
                          key={ann.id}
                          type="button"
                          className={`ar-annot-pin${selected ? ' is-selected' : ''}`}
                          style={{ left: `${ann.x * 100}%`, top: `${ann.y * 100}%` }}
                          title={ann.instruction ? `${marker} ${ann.instruction}` : `${marker} 拖动调整位置`}
                          onPointerDown={(e) => {
                            e.stopPropagation()
                            onSelectAnnotation(ann.id)
                            if (submitting) return
                            annotLayerRef.current?.setPointerCapture(e.pointerId)
                            dragMoveRef.current = {
                              id: ann.id,
                              kind: 'pin',
                              offsetX: 0,
                              offsetY: 0,
                              w: 0,
                              h: 0,
                            }
                          }}
                        >
                          {marker}
                        </button>
                      )
                    }
                    return (
                      <div
                        key={ann.id}
                        className={`ar-annot-box${selected ? ' is-selected' : ''}`}
                        style={{
                          left: `${ann.x * 100}%`,
                          top: `${ann.y * 100}%`,
                          width: `${ann.w * 100}%`,
                          height: `${ann.h * 100}%`,
                        }}
                        title={ann.instruction ? `${marker} ${ann.instruction}` : `${marker} 拖动框选区域`}
                        onPointerDown={(e) => {
                          e.stopPropagation()
                          onSelectAnnotation(ann.id)
                          if (submitting) return
                          const pt = pointerToUnit(e.clientX, e.clientY)
                          if (!pt) return
                          annotLayerRef.current?.setPointerCapture(e.pointerId)
                          dragMoveRef.current = {
                            id: ann.id,
                            kind: 'box',
                            offsetX: pt.x - ann.x,
                            offsetY: pt.y - ann.y,
                            w: ann.w,
                            h: ann.h,
                          }
                        }}
                      >
                        <span className="ar-annot-box-tag">{marker}</span>
                      </div>
                    )
                  })}
                  {draftBox ? (
                    <div
                      className="ar-annot-box is-draft"
                      style={{
                        left: `${draftBox.x * 100}%`,
                        top: `${draftBox.y * 100}%`,
                        width: `${draftBox.w * 100}%`,
                        height: `${draftBox.h * 100}%`,
                      }}
                    />
                  ) : null}
                </div>
                <span className="ar-corner-badge is-left">
                  {annotationTool === 'pin'
                    ? '点击画面打 ① ② ③ 图钉（可拖动微调）'
                    : '按住拖动拉框标注修改范围'}
                </span>
              </>
            ) : mode === 'inpaint' ? (
              <>
                <canvas
                  ref={displayCanvasRef}
                  className="ar-mask-canvas"
                  width={canvasDims.width}
                  height={canvasDims.height}
                  onPointerDown={handleCanvasPointerDown}
                  onPointerMove={handleCanvasPointerMove}
                  onPointerUp={finishBrushStroke}
                  onPointerCancel={finishBrushStroke}
                  onPointerLeave={() => {
                    setCursorPos(null)
                    finishBrushStroke()
                  }}
                />
                {cursorPos && !submitting ? (
                  <span
                    className={`ar-brush-cursor${brushTool === 'eraser' ? ' is-eraser' : ''}`}
                    style={{
                      left: `${cursorPos.x}px`,
                      top: `${cursorPos.y}px`,
                      width: `${cursorPos.radius * 2}px`,
                      height: `${cursorPos.radius * 2}px`,
                    }}
                    aria-hidden="true"
                  />
                ) : null}
                <span className="ar-corner-badge is-left">
                  {brushTool === 'brush'
                    ? '涂抹区域 = 局部重绘（未涂区 100% 保留原像素）'
                    : '橡皮擦 = 擦除蒙版'}
                </span>
              </>
            ) : (
              <span className="ar-corner-badge is-left">原图</span>
            )}
          </div>
        )}

        {submitting ? (
          <div className="ar-loading-overlay" role="status" aria-live="polite">
            <span className="ar-spinner" />
            <span className="ar-loading-title">
              {mode === 'annotate'
                ? '正在按多处标注批量精修细节…'
                : mode === 'inpaint'
                  ? '正在执行画笔局部重绘与无损羽化融合…'
                  : '正在生成光影与材质精修效果…'}
            </span>
            <span className="ar-loading-sub">
              已等待 {elapsedSec}s · 保持主体结构与空间透视稳定
            </span>
            <button type="button" className="ar-btn" onClick={onCancelGenerate}>
              取消生成
            </button>
          </div>
        ) : null}
      </div>

      {result ? (
        <div className="ar-stage-foot">
          <div className="ar-notes-row">
            <span className="ar-notes-tag">精修摘要</span>
            <span className="ar-notes-text">
              {result.summaryNotes || '已完成素材精修编辑'}
            </span>
          </div>
          {result.appliedPrompt ? (
            <details className="ar-prompt-details">
              <summary>查看本次执行的完整提示词</summary>
              <pre className="ar-prompt-code">{result.appliedPrompt}</pre>
            </details>
          ) : null}
        </div>
      ) : null}
    </section>
  )
}
