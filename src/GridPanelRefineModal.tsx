import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import {
  Check,
  Compass,
  ExternalLink,
  ImagePlus,
  Loader2,
  MapPin,
  Pause,
  Play,
  RefreshCw,
  RotateCcw,
  Sparkles,
  Square,
  Star,
  Upload,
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
import { CapModelSelect, readStoredModelKey } from './ModelSelect'
import { ImageResolutionSelect, readStoredImageResolution, writeStoredImageResolution } from './ImageResolutionSelect'
import { estimateImageCreditsFromSettings, type ImageResolution } from './pricing'
import { SkillSelect, SKILL_STORAGE_KEYS, readStoredSkillId, writeStoredSkillId } from './SkillSelect'
import { createScultaTimeoutSignal, formatScultaError } from './scultaError'
import { GridPanelScultaViewport, type GridPanelScultaViewportHandle } from './GridPanelScultaViewport'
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
import {
  buildWhiteboxPrevisJsonForRefine,
  formatPitchLabel,
  formatTimecode,
  inherit3dRefineFromShot,
  render3dCompositionSnapshot,
  SCENE3D_FACING_OPTIONS,
  SCENE3D_FOCAL_OPTIONS,
  SCENE3D_POSITION_OPTIONS,
  WHITEBOX_CURVE_OPTIONS,
  WHITEBOX_DURATION_OPTIONS,
  WHITEBOX_MOTION_OPTIONS,
  WHITEBOX_PACE_OPTIONS,
  type Scene3dRefineState,
  type WhiteboxRefineState,
} from './gridPanel3dRefine'
import {
  generateShotWhiteboxPrevis,
  rerenderShotWhiteboxPrevis,
  type PrevisJson,
} from './whiteboxPrevis'
import './assetRefine/assetRefine.css'
import './gridPanelRefine.css'

const RES_STORAGE_KEY = 'storyboard-grid-panel-refine-res'
const MODEL_STORAGE_KEY = 'storyboard-grid-panel-refine-model'
const PREVIS_TEXT_MODEL_STORAGE_KEY = 'storyboard-whitebox-previs-text-model'
const SCULTA_MODEL_STORAGE_KEY = 'sculta-generate-model'
const MASK_MAX_DIM = 1536
const EMPTY_STR_ARR: string[] = []
const EMPTY_3D_SCENES: Material3dScene[] = []

const SHOT_PRESETS: Array<{ id: string; label: string }> = [
  { id: 'extreme_closeup', label: '大特写' },
  { id: 'medium_closeup', label: '中近景' },
  { id: 'cowboy_shot', label: '牛仔镜七分身' },
  { id: 'wide_shot', label: '全景' },
  { id: 'extreme_wide_shot', label: '大远景' },
]

type CompositionGroupId = 'geometry' | 'depth' | 'camera' | 'lighting' | 'narrative'

const COMPOSITION_PRESET_GROUPS: Array<{
  id: CompositionGroupId
  label: string
  items: Array<{ id: string; label: string }>
}> = [
  {
    id: 'geometry',
    label: '构图几何',
    items: [
      { id: 'frame_in_frame', label: '框式构图 (Frame in Frame)' },
      { id: 'leading_lines', label: '引导线构图 (Leading Lines)' },
      { id: 'diagonal_tension', label: '对角线张力 (Diagonal Tension)' },
      { id: 'negative_space', label: '负空间留白 (Negative Space)' },
      { id: 'looking_room', label: '视线留白 (Looking Room)' },
      { id: 'triangular', label: '三角构图 (Triangular)' },
      { id: 'rule_of_thirds', label: '三分法构图' },
      { id: 'center_symmetry', label: '中心对称' },
    ],
  },
  {
    id: 'depth',
    label: '景深层次',
    items: [
      { id: 'blurred_foreground', label: '前景虚焦偷窥 (Blurred Foreground)' },
      { id: 'shallow_dof', label: '极浅景深 (Shallow DOF / Bokeh)' },
      { id: 'deep_focus', label: '深焦全景深 (Deep Focus)' },
      { id: 'selective_focus', label: '局部聚焦 (Selective Focus)' },
    ],
  },
  {
    id: 'camera',
    label: '戏剧机位',
    items: [
      { id: 'worms_eye', label: "贴地虫眼 (Worm's-Eye)" },
      { id: 'ultra_wide_16mm', label: '极广角强透视 (16mm Ultra-Wide)' },
      { id: 'telephoto_135mm', label: '长焦压缩 (135mm Telephoto)' },
      { id: 'following_shot', label: '背影入画 (Following Shot)' },
      { id: 'low_angle_up', label: '低角度仰拍' },
      { id: 'high_angle_down', label: '高角度俯拍' },
      { id: 'ots', label: '过肩镜头 (OTS)' },
      { id: 'dutch_angle', label: '荷兰斜角 (Dutch Angle)' },
    ],
  },
  {
    id: 'lighting',
    label: '光影构图',
    items: [
      { id: 'chiaroscuro', label: '明暗分割 (Chiaroscuro)' },
      { id: 'silhouette_backlight', label: '逆光剪影 (Silhouette Backlight)' },
      { id: 'warm_cool_split', label: '冷暖撞色纵深 (Warm-Cool Split)' },
      { id: 'spotlight_key', label: '主光聚焦 (Spotlight Key)' },
    ],
  },
  {
    id: 'narrative',
    label: '叙事反差',
    items: [
      { id: 'scale_contrast', label: '巨物反差 (Scale Contrast)' },
      { id: 'tight_headroom', label: '压迫顶框 (Tight Headroom)' },
    ],
  },
]

const COMPOSITION_ANGLE_PRESETS: Array<{ id: string; label: string }> = COMPOSITION_PRESET_GROUPS.flatMap(
  (g) => g.items,
)

const SPATIAL_AXIS_PRESETS: Array<{ id: string; label: string }> = [
  { id: 'keep_180_axis', label: '严守 180° 轴线不越轴' },
  { id: 'subject_face_left', label: '主体朝左' },
  { id: 'subject_face_right', label: '主体朝右' },
  { id: 'eyeline_match', label: '正反打视线对齐' },
]

const SCALE_RATIO_PRESETS: Array<{ id: string; label: string }> = [
  { id: 'fix_height_diff', label: '修正双人身高差' },
  { id: 'align_eyeline_height', label: '拉齐视线高度' },
  { id: 'fix_head_body_ratio', label: '修正头身比' },
  { id: 'pull_depth_shrink_side', label: '拉远景深缩小配角' },
]

type Stage3dTool = 'pin' | 'box' | 'orbit'

type Local3dMark = {
  kind: 'pin' | 'box'
  x: number
  y: number
  w?: number
  h?: number
  label: string
}

const MAX_EXTRA_REF_IMAGES = 6
const EMPTY_EXTRA_REFS: Array<{ id?: string; url: string; label?: string }> = []

function normalizeInitialExtraRefs(
  items: Array<{ id?: string; url: string; label?: string }>,
): Array<{ id: string; url: string; label: string }> {
  const seen = new Set<string>()
  const out: Array<{ id: string; url: string; label: string }> = []
  for (let i = 0; i < items.length; i++) {
    const u = String(items[i]?.url || '').trim()
    if (!u || seen.has(u) || u.startsWith('data:image/svg')) continue
    seen.add(u)
    out.push({
      id: String(items[i]?.id || `init-ref-${i}`),
      url: u,
      label: String(items[i]?.label || `参考图 ${out.length + 1}`),
    })
    if (out.length >= MAX_EXTRA_REF_IMAGES) break
  }
  return out
}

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
  /** 从多宫格方案自动继承的参考素材（角色/场景/道具等） */
  initialExtraRefImages?: Array<{ id?: string; url: string; label?: string }>
  settings: AppSettings | null
  initialModelKey?: string
  /** 与本格关联的分镜卡（用于自动继承场景/角色/动作参数与白模预演重渲） */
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
  characterRefUrls = EMPTY_STR_ARR,
  initialExtraRefImages = EMPTY_EXTRA_REFS,
  settings,
  initialModelKey = '',
  linkedShot,
  material3dScenes = EMPTY_3D_SCENES,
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

  const inherited = useMemo(
    () => inherit3dRefineFromShot(linkedShot, cellIndex, initialPrompt),
    [linkedShot, cellIndex, initialPrompt],
  )

  const [mode, setMode] = useState<GridPanelRefineMode>('detail')
  const [selectedNeighborIndices, setSelectedNeighborIndices] = useState<Set<number>>(
    () => new Set(neighborSlices.map((s) => s.index)),
  )
  const [shotSize, setShotSize] = useState<string>('')
  const [compositionGroup, setCompositionGroup] = useState<CompositionGroupId>('geometry')
  const [compositionPreset, setCompositionPreset] = useState<string>('')
  const [axisPreset, setAxisPreset] = useState<string>('')
  const [scalePreset, setScalePreset] = useState<string>('')
  const [skillId, setSkillId] = useState<string>(() =>
    readStoredSkillId(SKILL_STORAGE_KEYS.grid_panel_refine, 'storyboard-panel-refine'),
  )
  const [prompt, setPrompt] = useState<string>(initialPrompt)
  const [extraRefImages, setExtraRefImages] = useState<Array<{ id: string; url: string; label: string }>>(() =>
    normalizeInitialExtraRefs(initialExtraRefImages),
  )
  const [assetPickerOpen, setAssetPickerOpen] = useState(false)
  const [projectAssets, setProjectAssets] = useState<Array<{ id: string; name: string; url: string; category: string }>>([])
  const [assetsLoading, setAssetsLoading] = useState(false)
  const localRefFileInputRef = useRef<HTMLInputElement | null>(null)

  const openAssetPicker = useCallback(async () => {
    setAssetPickerOpen(true)
    if (!projectId) return
    setAssetsLoading(true)
    try {
      const resp = await fetch(`/api/projects/${encodeURIComponent(projectId)}`, { credentials: 'include' })
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`)
      const data = await resp.json()
      const proj = data?.project || data || {}
      const list: Array<{ id: string; name: string; url: string; category: string }> = []
      const seen = new Set<string>()
      const pushAsset = (id: string, name: string, url: unknown, category: string) => {
        const u = String(url || '').trim()
        if (!u || seen.has(u) || u.startsWith('data:image/svg')) return
        seen.add(u)
        list.push({ id, name: name || category, url: u, category })
      }
      const collections: Array<[string, string]> = [
        ['characters', '角色'],
        ['scenes', '场景'],
        ['props', '道具'],
        ['costumes', '服装'],
        ['assets', '素材'],
      ]
      for (const [field, cat] of collections) {
        const arr = Array.isArray(proj?.[field]) ? proj[field] : []
        for (const item of arr) {
          if (!item || typeof item !== 'object') continue
          const baseName = String(item.name || item.title || item.label || cat)
          pushAsset(`${field}-${item.id || list.length}`, baseName, item.imageUrl || item.url || item.avatarUrl || item.sheetUrl, cat)
          if (Array.isArray(item.images)) {
            item.images.forEach((img: any, idx: number) => {
              pushAsset(`${field}-${item.id || list.length}-img-${idx}`, `${baseName} #${idx + 1}`, typeof img === 'string' ? img : img?.url || img?.imageUrl, cat)
            })
          }
        }
      }
      setProjectAssets(list)
    } catch {
      setProjectAssets([])
    } finally {
      setAssetsLoading(false)
    }
  }, [projectId])

  const handleToggleExtraAsset = useCallback((asset: { id: string; name: string; url: string }) => {
    setExtraRefImages((prev) => {
      const exists = prev.some((x) => x.url === asset.url)
      if (exists) return prev.filter((x) => x.url !== asset.url)
      if (prev.length >= MAX_EXTRA_REF_IMAGES) return prev
      return [...prev, { id: asset.id, url: asset.url, label: asset.name }]
    })
  }, [])

  const handleUploadLocalRef = useCallback((e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files || [])
    e.target.value = ''
    if (!files.length) return
    const remain = Math.max(0, MAX_EXTRA_REF_IMAGES - extraRefImages.length)
    files.slice(0, remain).forEach((file) => {
      if (!file.type.startsWith('image/')) return
      const reader = new FileReader()
      reader.onload = () => {
        const dataUrl = String(reader.result || '')
        if (!dataUrl.startsWith('data:image/')) return
        setExtraRefImages((prev) => {
          if (prev.length >= MAX_EXTRA_REF_IMAGES || prev.some((x) => x.url === dataUrl)) return prev
          return [...prev, { id: `local-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`, url: dataUrl, label: file.name }]
        })
      }
      reader.readAsDataURL(file)
    })
  }, [extraRefImages.length])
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
  const [elapsedSec] = useState<number>(0)

  // 模式 3：场景三维 & Blender 白模交互式微调态
  const [layout3dSource, setLayout3dSource] = useState<GridPanelLayout3dSource>('scene3d')
  const [selectedBookmarkKey, setSelectedBookmarkKey] = useState<string>('')
  const [layout3dRefUrl, setLayout3dRefUrl] = useState<string>('')

  const [scene3dState, setScene3dState] = useState<Scene3dRefineState>(() => inherited.scene3d)
  const [whiteboxState, setWhiteboxState] = useState<WhiteboxRefineState>(() => inherited.whitebox)
  const [scultaModelKey, setScultaModelKey] = useState<string>(() =>
    readStoredModelKey(SCULTA_MODEL_STORAGE_KEY),
  )
  const [scultaAssetId, setScultaAssetId] = useState<string>('')
  const [scultaCode, setScultaCode] = useState<string>('')
  const [scultaGlbUrl, setScultaGlbUrl] = useState<string>('')
  const [scultaCacheBust, setScultaCacheBust] = useState<number>(0)
  const [scultaResetToken, setScultaResetToken] = useState<number>(0)
  const [scultaGenerating, setScultaGenerating] = useState<boolean>(false)
  const [scultaStatusNote, setScultaStatusNote] = useState<string>('')
  const scultaViewportRef = useRef<GridPanelScultaViewportHandle | null>(null)
  const [stage3dTool, setStage3dTool] = useState<Stage3dTool>('pin')
  const [yawOffsetDeg, setYawOffsetDeg] = useState<number>(0)
  const [scene3dMark, setScene3dMark] = useState<Local3dMark | null>(null)
  const [whiteboxMark, setWhiteboxMark] = useState<Local3dMark | null>(null)
  const [dragBoxStart, setDragBoxStart] = useState<{ x: number; y: number } | null>(null)
  const [orbitDragStart, setOrbitDragStart] = useState<{ clientX: number; yaw: number } | null>(null)
  const stage3dRef = useRef<HTMLDivElement | null>(null)

  // 白模预演视频 & 时间轴抽帧状态
  const [whiteboxVideoUrl, setWhiteboxVideoUrl] = useState<string>(
    () => linkedShot?.whitebox_previs?.videoUrl || '',
  )
  const [whiteboxPrevisJson, setWhiteboxPrevisJson] = useState<PrevisJson | null>(
    () => (linkedShot?.whitebox_previs?.previsJson as PrevisJson | undefined) || null,
  )
  const [whiteboxTime, setWhiteboxTime] = useState<number>(1.4)
  const [whiteboxDuration, setWhiteboxDuration] = useState<number>(
    () => Number(linkedShot?.whitebox_previs?.duration) || inherited.whitebox.duration,
  )
  const [whiteboxPlaying, setWhiteboxPlaying] = useState<boolean>(false)
  const [whiteboxRerendering, setWhiteboxRerendering] = useState<boolean>(false)
  const [lockedFrameSec, setLockedFrameSec] = useState<number>(1.4)
  const [whiteboxModelKey, setWhiteboxModelKey] = useState<string>(() =>
    readStoredModelKey(PREVIS_TEXT_MODEL_STORAGE_KEY),
  )
  const [whiteboxSkillId, setWhiteboxSkillId] = useState<string>(() =>
    readStoredSkillId(SKILL_STORAGE_KEYS.whitebox, 'scenario-blender-previs-storyboard'),
  )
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

  // 打开时重置并自动继承当前分镜卡信息
  useEffect(() => {
    if (!open) return
    setMode('detail')
    setSelectedNeighborIndices(new Set(neighborSlices.map((s) => s.index)))
    setShotSize('')
    setCompositionGroup('geometry')
    setCompositionPreset('')
    setAxisPreset('')
    setScalePreset('')
    setPrompt(initialPrompt || '')
    setAnnotations([])
    setSelectedAnnotationId(null)
    setStrokes([])
    setRefinedUrl('')
    setErrorMsg('')
    setCanvasMode('annotate')
    setCompareView('curtain')
    setSplitPct(50)

    // 自动继承 3D & 白模参数
    setScene3dState(inherited.scene3d)
    setWhiteboxState(inherited.whitebox)
    setYawOffsetDeg(0)
    setStage3dTool('pin')
    setScene3dMark({
      kind: 'pin',
      x: inherited.scene3d.position === 'right' ? 0.62 : inherited.scene3d.position === 'left' ? 0.36 : 0.5,
      y: 0.42,
      label: `${inherited.subjectName}站位${
        inherited.scene3d.position === 'right' ? '右移' : inherited.scene3d.position === 'left' ? '左移' : '居中'
      } · 镜头${formatPitchLabel(inherited.scene3d.pitchDeg)}`,
    })
    setWhiteboxMark({
      kind: 'box',
      x: 0.54,
      y: 0.32,
      w: 0.16,
      h: 0.24,
      label: inherited.whitebox.localInstruction.slice(0, 18) || '局部动作幅度微调',
    })

    const wbUrl = linkedShot?.whitebox_previs?.videoUrl || ''
    const wbDur = Number(linkedShot?.whitebox_previs?.duration) || inherited.whitebox.duration
    const initSec = Math.min(wbDur, Math.round(wbDur * 0.45 * 10) / 10)
    setWhiteboxVideoUrl(wbUrl)
    setWhiteboxPrevisJson((linkedShot?.whitebox_previs?.previsJson as PrevisJson | undefined) || null)
    setWhiteboxDuration(wbDur)
    setWhiteboxTime(initSec)
    setLockedFrameSec(initSec)
    setWhiteboxPlaying(false)

    if (bookmarkOptions.length > 0) {
      setSelectedBookmarkKey(bookmarkOptions[0].key)
      setLayout3dRefUrl(bookmarkOptions[0].previewImage || '')
    } else {
      setSelectedBookmarkKey('')
      setLayout3dRefUrl('')
    }
  }, [open, cellIndex, initialPrompt, neighborSlices, bookmarkOptions, inherited, linkedShot])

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

  const focalLabel = useMemo(
    () => SCENE3D_FOCAL_OPTIONS.find((f) => f.id === scene3dState.focalId)?.shotLabel || '35mm 标准',
    [scene3dState.focalId],
  )

  const posLabel = useMemo(
    () => SCENE3D_POSITION_OPTIONS.find((p) => p.id === scene3dState.position)?.label || '居中',
    [scene3dState.position],
  )

  const facingLabel = useMemo(
    () => SCENE3D_FACING_OPTIONS.find((f) => f.id === scene3dState.facing)?.label || '正对镜头',
    [scene3dState.facing],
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
      const compLabel = COMPOSITION_ANGLE_PRESETS.find((p) => p.id === compositionPreset)?.label || ''
      const axisLabel = SPATIAL_AXIS_PRESETS.find((p) => p.id === axisPreset)?.label || ''
      const scaleLabel = SCALE_RATIO_PRESETS.find((p) => p.id === scalePreset)?.label || ''
      const tags = [
        shotLabel ? `切换为${shotLabel}` : '',
        compLabel,
        axisLabel,
        scaleLabel,
      ].filter(Boolean)
      return `✦ 即将生效：重绘${cellTag} · ${neighborText}${tags.length ? ` · ${tags.join(' + ')}` : ''}`
    }
    if (layout3dSource === 'whitebox') {
      return `✦ 白模预演：${formatTimecode(lockedFrameSec)} 动作帧 · ${whiteboxState.duration}s 极速预览`
    }
    return `✦ 实时 3D 构图：${focalLabel} · ${formatPitchLabel(scene3dState.pitchDeg)} · ${inherited.subjectName}${posLabel}站位`
  }, [
    cellIndex,
    mode,
    selectedNeighborUrls.length,
    annotations.length,
    strokes.length,
    prompt,
    shotSize,
    compositionPreset,
    axisPreset,
    scalePreset,
    layout3dSource,
    lockedFrameSec,
    whiteboxState.duration,
    focalLabel,
    scene3dState.pitchDeg,
    inherited.subjectName,
    posLabel,
  ])

  // Sculta 生成 / 增量刷新 3D 场景并实时更新构图底图
  const handleRefresh3dComposition = useCallback(async () => {
    setErrorMsg('')
    // 1. 先立即刷新本地 3D 构图底图快照，保证零延迟视觉反馈
    const snap = render3dCompositionSnapshot({
      state: scene3dState,
      subjectName: inherited.subjectName,
      yawOffsetDeg,
      annotationLabel: scene3dMark?.label,
      annotationPos: scene3dMark ? { x: scene3dMark.x, y: scene3dMark.y } : undefined,
    })
    if (snap) {
      setLayout3dRefUrl(snap)
      setRefinedUrl('')
    }

    // 2. 驱动 Sculta 文本生成 / 增量微调 3D 场景（透传 modelKey 与局部 ① 标注指令）
    if (!projectId) {
      onToast?.(`已刷新 3D 构图（${focalLabel} · ${formatPitchLabel(scene3dState.pitchDeg)}）`)
      return
    }
    setScultaGenerating(true)
    try {
      const instructionParts = [
        inherited.sceneName ? `场景：${inherited.sceneName}` : '',
        `主体角色：${inherited.subjectName}（站位${posLabel}，朝向${facingLabel}）`,
        `机位：${focalLabel}，${formatPitchLabel(scene3dState.pitchDeg)}`,
        scene3dMark ? `局部标注①：${scene3dMark.label}` : '',
        scene3dState.localInstruction.trim() ? `微调指令：${scene3dState.localInstruction.trim()}` : '',
      ].filter(Boolean)

      const resp = await fetch('/api/sculta/generate', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        signal: createScultaTimeoutSignal(),
        body: JSON.stringify({
          projectName: projectId,
          modelKey: scultaModelKey || undefined,
          messages: [{ role: 'user', content: instructionParts.join('；') }],
          currentCode: scultaCode || undefined,
          assetId: scultaAssetId || undefined,
          name: `${inherited.shotLabel}-3d-scene`,
        }),
      })
      const data = await resp.json().catch(() => ({ ok: false, message: `HTTP ${resp.status}` }))
      if (!resp.ok || !data?.ok) {
        throw new Error(formatScultaError(data?.message, 'Sculta 生成 3D 场景失败'))
      }
      setScultaAssetId(String(data.assetId || scultaAssetId))
      setScultaCode(String(data.code || scultaCode))
      if (data.url) {
        setScultaGlbUrl(String(data.url))
        setScultaCacheBust((n) => n + 1)
      }
      setScultaStatusNote(
        `Sculta 3D 已${scultaCode ? '增量微调' : '生成'}（${data.engine || 'auto'}）`,
      )
      onToast?.(`Sculta 3D 场景已${scultaCode ? '增量刷新' : '生成'}并更新构图底图`)
    } catch (e: any) {
      setErrorMsg(formatScultaError(e, 'Sculta 生成 3D 场景失败'))
    } finally {
      setScultaGenerating(false)
    }
  }, [
    scene3dState,
    inherited.subjectName,
    inherited.sceneName,
    inherited.shotLabel,
    yawOffsetDeg,
    scene3dMark,
    focalLabel,
    posLabel,
    facingLabel,
    projectId,
    scultaModelKey,
    scultaCode,
    scultaAssetId,
    onToast,
  ])

  // 抽取当前白模帧
  const captureCurrentWhiteboxFrame = useCallback(
    (secOverride?: number): string => {
      const v = videoRef.current
      const sec = secOverride ?? whiteboxTime
      if (v && v.videoWidth && v.videoHeight) {
        const canvas = document.createElement('canvas')
        canvas.width = v.videoWidth
        canvas.height = v.videoHeight
        const ctx = canvas.getContext('2d')
        if (ctx) {
          ctx.drawImage(v, 0, 0, canvas.width, canvas.height)
          const dataUrl = canvas.toDataURL('image/jpeg', 0.9)
          setLayout3dRefUrl(dataUrl)
          setLockedFrameSec(sec)
          return dataUrl
        }
      }
      setLockedFrameSec(sec)
      return layout3dRefUrl
    },
    [whiteboxTime, layout3dRefUrl],
  )

  // 0 积分重渲 Blender 白模预演
  const handleRerenderWhitebox = useCallback(async () => {
    if (!projectId) {
      setErrorMsg('缺少项目标识，无法触发白模预演重渲')
      return
    }
    setWhiteboxRerendering(true)
    setErrorMsg('')
    try {
      const shotId = String(linkedShot?.id || linkedShot?.no || `cell-${cellIndex}`)
      const nextJson = buildWhiteboxPrevisJsonForRefine({
        base: whiteboxPrevisJson,
        aspect,
        scenePreset: inherited.scenePreset,
        subjectName: inherited.subjectName,
        state: whiteboxState,
      })
      const result = whiteboxPrevisJson
        ? await rerenderShotWhiteboxPrevis({
            projectName: projectId,
            shotId,
            aspect,
            previsJson: nextJson,
            modelKey: whiteboxModelKey || undefined,
            skillId: whiteboxSkillId,
          })
        : await generateShotWhiteboxPrevis({
            projectName: projectId,
            shotId,
            aspect,
            previsJson: nextJson,
            modelKey: whiteboxModelKey || undefined,
            skillId: whiteboxSkillId,
            customPrompt: whiteboxState.localInstruction.trim() || undefined,
            shot: linkedShot
              ? {
                  id: linkedShot.id,
                  no: linkedShot.no,
                  seconds: whiteboxState.duration,
                  size: linkedShot.size,
                  move: linkedShot.move,
                  prompt: linkedShot.keyframe_prompt,
                  video_prompt: linkedShot.video_prompt,
                  cast: linkedShot.cast,
                  scene_slug: linkedShot.scene_slug,
                }
              : undefined,
          })
      setWhiteboxVideoUrl(result.videoUrl)
      setWhiteboxPrevisJson(result.previsJson)
      setWhiteboxDuration(result.duration || whiteboxState.duration)
      const nextLock = Math.min(result.duration || whiteboxState.duration, lockedFrameSec)
      setWhiteboxTime(nextLock)
      setLockedFrameSec(nextLock)
      setRefinedUrl('')
      onToast?.(`白模预演已 0 积分重渲完成（${result.duration || whiteboxState.duration}s）`)
    } catch (e: any) {
      setErrorMsg(e?.message || '0 积分重渲白模失败')
    } finally {
      setWhiteboxRerendering(false)
    }
  }, [
    projectId,
    linkedShot,
    cellIndex,
    whiteboxPrevisJson,
    aspect,
    inherited.scenePreset,
    inherited.subjectName,
    whiteboxState,
    whiteboxModelKey,
    whiteboxSkillId,
    lockedFrameSec,
    onToast,
  ])

  // 3D/白模画布指针交互：点选局部 / 框选区域 / 自由机位
  const handleStage3dPointerDown = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      const el = stage3dRef.current
      if (!el) return
      const rect = el.getBoundingClientRect()
      const nx = Math.max(0.05, Math.min(0.95, (e.clientX - rect.left) / rect.width))
      const ny = Math.max(0.08, Math.min(0.92, (e.clientY - rect.top) / rect.height))

      if (stage3dTool === 'orbit' && layout3dSource === 'scene3d') {
        if (scultaGlbUrl) return
        setOrbitDragStart({ clientX: e.clientX, yaw: yawOffsetDeg })
        return
      }
      if (stage3dTool === 'box') {
        setDragBoxStart({ x: nx, y: ny })
        return
      }
      // 点选局部
      if (layout3dSource === 'scene3d') {
        const label =
          scene3dState.localInstruction.trim().slice(0, 24) ||
          `${inherited.subjectName}站位${posLabel} · ${formatPitchLabel(scene3dState.pitchDeg)}`
        setScene3dMark({ kind: 'pin', x: nx, y: ny, label })
      } else {
        const label = whiteboxState.localInstruction.trim().slice(0, 20) || '局部动作幅度加大'
        setWhiteboxMark({ kind: 'pin', x: nx, y: ny, label })
      }
    },
    [stage3dTool, layout3dSource, yawOffsetDeg, scene3dState, inherited.subjectName, posLabel, whiteboxState],
  )

  const handleStage3dPointerMove = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (orbitDragStart) {
        const dx = e.clientX - orbitDragStart.clientX
        setYawOffsetDeg(Math.max(-35, Math.min(35, Math.round(orbitDragStart.yaw + dx * 0.25))))
        return
      }
      if (dragBoxStart && stage3dRef.current) {
        const rect = stage3dRef.current.getBoundingClientRect()
        const nx = Math.max(0.05, Math.min(0.95, (e.clientX - rect.left) / rect.width))
        const ny = Math.max(0.08, Math.min(0.92, (e.clientY - rect.top) / rect.height))
        const x = Math.min(dragBoxStart.x, nx)
        const y = Math.min(dragBoxStart.y, ny)
        const w = Math.max(0.06, Math.abs(nx - dragBoxStart.x))
        const h = Math.max(0.08, Math.abs(ny - dragBoxStart.y))
        if (layout3dSource === 'scene3d') {
          setScene3dMark({
            kind: 'box',
            x,
            y,
            w,
            h,
            label: scene3dState.localInstruction.trim().slice(0, 22) || '局部构图微调',
          })
        } else {
          setWhiteboxMark({
            kind: 'box',
            x,
            y,
            w,
            h,
            label: whiteboxState.localInstruction.trim().slice(0, 20) || '局部动作轨迹微调',
          })
        }
      }
    },
    [orbitDragStart, dragBoxStart, layout3dSource, scene3dState.localInstruction, whiteboxState.localInstruction],
  )

  const handleStage3dPointerUp = useCallback(() => {
    setOrbitDragStart(null)
    setDragBoxStart(null)
  }, [])

  // 白模时间轴 7 格关键帧刻度
  const whiteboxTicks = useMemo(() => {
    const dur = Math.max(1, whiteboxDuration || whiteboxState.duration)
    const count = 7
    return Array.from({ length: count }, (_, i) => Math.round(((dur * i) / (count - 1)) * 10) / 10)
  }, [whiteboxDuration, whiteboxState.duration])

  const handleSelectWhiteboxTick = useCallback(
    (t: number) => {
      setWhiteboxTime(t)
      setLockedFrameSec(t)
      if (videoRef.current) {
        videoRef.current.pause()
        setWhiteboxPlaying(false)
        videoRef.current.currentTime = t
      }
      window.setTimeout(() => {
        captureCurrentWhiteboxFrame(t)
      }, 120)
    },
    [captureCurrentWhiteboxFrame],
  )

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

      // 3D / 白模模式下自动准备构图底图与结构化微调元数据
      let effectiveLayout3dRefUrl = layout3dRefUrl
      let effectivePrompt = prompt.trim()
      let effectiveAnnotations = annotations.map((a) => ({
        type: a.kind,
        x: a.x,
        y: a.y,
        w: a.kind === 'box' ? a.w : undefined,
        h: a.kind === 'box' ? a.h : undefined,
        instruction: a.instruction,
      }))
      let layout3dMeta:
        | {
            focalPreset?: string
            pitchDeg?: number
            subjectPosition?: string
            subjectFacing?: string
            actionPace?: string
            motionDir?: string
            cameraCurve?: string
            lockedFrameSec?: number
          }
        | undefined

      if (mode === 'layout_3d') {
        if (layout3dSource === 'scene3d') {
          if (scultaGlbUrl) {
            const webglSnap = scultaViewportRef.current?.captureSnapshot()
            if (webglSnap) {
              effectiveLayout3dRefUrl = webglSnap
              setLayout3dRefUrl(webglSnap)
            }
          }
          if (!effectiveLayout3dRefUrl) {
            effectiveLayout3dRefUrl = render3dCompositionSnapshot({
              state: scene3dState,
              subjectName: inherited.subjectName,
              yawOffsetDeg,
              annotationLabel: scene3dMark?.label,
              annotationPos: scene3dMark ? { x: scene3dMark.x, y: scene3dMark.y } : undefined,
            })
            if (effectiveLayout3dRefUrl) setLayout3dRefUrl(effectiveLayout3dRefUrl)
          }
          effectivePrompt = scene3dState.localInstruction.trim() || effectivePrompt
          effectiveAnnotations = scene3dMark
            ? [
                {
                  type: scene3dMark.kind,
                  x: scene3dMark.x,
                  y: scene3dMark.y,
                  w: scene3dMark.w,
                  h: scene3dMark.h,
                  instruction: scene3dState.localInstruction.trim() || scene3dMark.label,
                },
              ]
            : []
          layout3dMeta = {
            focalPreset: focalLabel,
            pitchDeg: scene3dState.pitchDeg,
            subjectPosition: posLabel,
            subjectFacing: facingLabel,
          }
        } else {
          effectiveLayout3dRefUrl = captureCurrentWhiteboxFrame(lockedFrameSec)
          effectivePrompt = whiteboxState.localInstruction.trim() || effectivePrompt
          effectiveAnnotations = whiteboxMark
            ? [
                {
                  type: whiteboxMark.kind,
                  x: whiteboxMark.x,
                  y: whiteboxMark.y,
                  w: whiteboxMark.w,
                  h: whiteboxMark.h,
                  instruction: whiteboxState.localInstruction.trim() || whiteboxMark.label,
                },
              ]
            : []
          layout3dMeta = {
            actionPace: WHITEBOX_PACE_OPTIONS.find((o) => o.id === whiteboxState.pace)?.label,
            motionDir: WHITEBOX_MOTION_OPTIONS.find((o) => o.id === whiteboxState.motionDir)?.label,
            cameraCurve: WHITEBOX_CURVE_OPTIONS.find((o) => o.id === whiteboxState.cameraCurve)?.label,
            lockedFrameSec,
          }
        }
      }

      const res = await refineStoryboardGridPanel(
        {
          projectId,
          planId,
          cellIndex,
          mode,
          sourceImageUrl: currentSlice.url,
          neighborImageUrls: selectedNeighborUrls,
          extraRefImages: extraRefImages.map((item) => item.url),
          characterRefUrls,
          layout3dRefUrl: mode === 'layout_3d' ? effectiveLayout3dRefUrl || undefined : undefined,
          layout3dSource: mode === 'layout_3d' ? layout3dSource : undefined,
          layout3dMeta,
          shotSize: mode === 'shot_reframe' ? shotSize : mode === 'layout_3d' ? focalLabel : undefined,
          compositionPreset: mode === 'shot_reframe' ? compositionPreset || undefined : undefined,
          axisPreset: mode === 'shot_reframe' ? axisPreset || undefined : undefined,
          scalePreset: mode === 'shot_reframe' ? scalePreset || undefined : undefined,
          skillId,
          annotations: mode === 'detail' || mode === 'layout_3d' ? effectiveAnnotations : [],
          maskDataUrl: maskDataUrl || undefined,
          prompt: effectivePrompt,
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
      onToast?.(`第 ${String(cellIndex).padStart(2, '0')} 格预览已生成，可拖动卷帘对比或贴回宫格`)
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
    compositionPreset,
    axisPreset,
    scalePreset,
    skillId,
    annotations,
    prompt,
    aspect,
    globalStyle,
    modelKey,
    resolution,
    scene3dState,
    whiteboxState,
    inherited.subjectName,
    yawOffsetDeg,
    scene3dMark,
    whiteboxMark,
    focalLabel,
    posLabel,
    facingLabel,
    lockedFrameSec,
    captureCurrentWhiteboxFrame,
    onToast,
  ])

  const handleComposite = useCallback(async () => {
    if (!refinedUrl) return
    setCompositing(true)
    setErrorMsg('')
    try {
      const syncText =
        mode === 'layout_3d'
          ? layout3dSource === 'whitebox'
            ? whiteboxState.localInstruction.trim()
            : scene3dState.localInstruction.trim()
          : prompt.trim()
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
        syncPrompt: syncText || undefined,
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
    mode,
    layout3dSource,
    whiteboxState.localInstruction,
    scene3dState.localInstruction,
    prompt,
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
    onComposited,
    onClose,
  ])

  if (!open || !currentSlice) return null

  const isLayout3d = mode === 'layout_3d'
  const showInteractive3dStage = isLayout3d && !refinedUrl
  const activeMark = layout3dSource === 'scene3d' ? scene3dMark : whiteboxMark

  // 3D 立板实时预览几何样式
  const figureScale =
    scene3dState.focalId === '85mm'
      ? 1.24
      : scene3dState.focalId === '50mm'
        ? 1.08
        : scene3dState.focalId === '24mm' || scene3dState.focalId === 'wide'
          ? 0.78
          : 0.96
  const figureLeftPct =
    (scene3dState.position === 'left' ? 35 : scene3dState.position === 'right' ? 63 : 50) + yawOffsetDeg * 0.25
  const figureTranslateY = -scene3dState.pitchDeg * 0.65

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
            {showInteractive3dStage ? (
              <>
                {/* 3D / 白模专属顶部居中 36px 磨砂微条 */}
                <div className="gpr-stage-toolbar">
                  <button
                    type="button"
                    className={`gpr-tool-btn ${stage3dTool === 'pin' ? 'is-active' : ''}`}
                    onClick={() => setStage3dTool('pin')}
                  >
                    <MapPin size={13} />
                    <span>点选局部</span>
                  </button>
                  <button
                    type="button"
                    className={`gpr-tool-btn ${stage3dTool === 'box' ? 'is-active' : ''}`}
                    onClick={() => setStage3dTool('box')}
                  >
                    <Square size={13} />
                    <span>{layout3dSource === 'whitebox' ? '框选轨迹' : '框选区域'}</span>
                  </button>
                  {layout3dSource === 'scene3d' ? (
                    <button
                      type="button"
                      className={`gpr-tool-btn ${stage3dTool === 'orbit' ? 'is-active' : ''}`}
                      onClick={() => setStage3dTool('orbit')}
                    >
                      <Compass size={13} />
                      <span>自由机位</span>
                    </button>
                  ) : (
                    <button
                      type="button"
                      className={`gpr-tool-btn ${whiteboxPlaying ? 'is-active' : ''}`}
                      disabled={!whiteboxVideoUrl}
                      onClick={() => {
                        const v = videoRef.current
                        if (!v) return
                        if (v.paused) {
                          void v.play()
                          setWhiteboxPlaying(true)
                        } else {
                          v.pause()
                          setWhiteboxPlaying(false)
                        }
                      }}
                    >
                      {whiteboxPlaying ? <Pause size={13} /> : <Play size={13} />}
                      <span>{whiteboxPlaying ? '暂停预演' : '播放预演'}</span>
                    </button>
                  )}
                  <button
                    type="button"
                    className="gpr-tool-btn"
                    onClick={() => {
                      setYawOffsetDeg(0)
                      if (layout3dSource === 'scene3d') {
                        setScene3dState(inherited.scene3d)
                        setScultaResetToken((n) => n + 1)
                      } else {
                        setWhiteboxState(inherited.whitebox)
                      }
                    }}
                  >
                    <RotateCcw size={13} />
                    <span>{layout3dSource === 'whitebox' ? '重置' : '重置视角'}</span>
                  </button>
                </div>

                {/* 3D / 白模沉浸交互画布 */}
                <div
                  ref={stage3dRef}
                  className={`gpr-3d-stage ${stage3dTool === 'orbit' ? 'is-orbit' : ''}`}
                  onPointerDown={handleStage3dPointerDown}
                  onPointerMove={handleStage3dPointerMove}
                  onPointerUp={handleStage3dPointerUp}
                  onPointerLeave={handleStage3dPointerUp}
                >
                  {/* 电影安全框四角 */}
                  <span className="gpr-safe-corner is-tl" aria-hidden="true" />
                  <span className="gpr-safe-corner is-tr" aria-hidden="true" />
                  <span className="gpr-safe-corner is-bl" aria-hidden="true" />
                  <span className="gpr-safe-corner is-br" aria-hidden="true" />
                  <div className="gpr-3d-grid-floor" aria-hidden="true" />

                  {layout3dSource === 'scene3d' ? (
                    scultaGlbUrl ? (
                      <GridPanelScultaViewport
                        ref={scultaViewportRef}
                        glbUrl={`${scultaGlbUrl}${scultaGlbUrl.includes('?') ? '&' : '?'}v=${scultaCacheBust}`}
                        focalId={scene3dState.focalId}
                        pitchDeg={scene3dState.pitchDeg}
                        position={scene3dState.position}
                        yawOffsetDeg={yawOffsetDeg}
                        interactive={stage3dTool === 'orbit'}
                        resetToken={scultaResetToken}
                        onLoadError={(msg) => setErrorMsg(`3D 模型加载失败：${msg}`)}
                      />
                    ) : (
                      <>
                        {layout3dRefUrl && !layout3dRefUrl.startsWith('data:image/jpeg') && (
                          <img className="gpr-3d-bg-img" src={layout3dRefUrl} alt="3D 场景机位" />
                        )}
                        <div
                          className={`gpr-3d-standee is-facing-${scene3dState.facing}`}
                          style={{
                            left: `${figureLeftPct}%`,
                            transform: `translate(-50%, calc(-50% + ${figureTranslateY}px)) scale(${figureScale})`,
                          }}
                        >
                          <div className="gpr-3d-standee-head" />
                          <div className="gpr-3d-standee-body" />
                        </div>
                      </>
                    )
                  ) : whiteboxVideoUrl ? (
                    <video
                      ref={videoRef}
                      className="gpr-wb-video"
                      src={whiteboxVideoUrl}
                      muted
                      playsInline
                      loop
                      crossOrigin="anonymous"
                      onLoadedMetadata={(e) => {
                        const d = e.currentTarget.duration || whiteboxState.duration
                        setWhiteboxDuration(d)
                        const target = Math.min(d, lockedFrameSec)
                        e.currentTarget.currentTime = target
                        setWhiteboxTime(target)
                      }}
                      onTimeUpdate={(e) => {
                        if (whiteboxPlaying) {
                          setWhiteboxTime(e.currentTarget.currentTime)
                        }
                      }}
                    />
                  ) : (
                    <div className="gpr-wb-placeholder">
                      <div className="gpr-wb-mannequin">
                        <div className="gpr-wb-head" />
                        <div className="gpr-wb-torso" />
                      </div>
                      <span className="gpr-wb-empty-tip">点击右下角「0 积分重渲白模」即可实时生成 Blender 动态预览</span>
                    </div>
                  )}

                  {/* 框选轨迹 / 区域虚线框 */}
                  {activeMark?.kind === 'box' && activeMark.w && activeMark.h && (
                    <div
                      className="gpr-3d-box-overlay"
                      style={{
                        left: `${activeMark.x * 100}%`,
                        top: `${activeMark.y * 100}%`,
                        width: `${activeMark.w * 100}%`,
                        height: `${activeMark.h * 100}%`,
                      }}
                    />
                  )}

                  {/* 极简磨砂 ① 标注微标气泡 */}
                  {activeMark && (
                    <div
                      className={`gpr-3d-pin-bubble ${layout3dSource === 'whitebox' ? 'is-whitebox' : ''}`}
                      style={{
                        left: `${Math.min(78, Math.max(12, (activeMark.kind === 'box' ? activeMark.x + (activeMark.w || 0) : activeMark.x) * 100 + 2))}%`,
                        top: `${Math.min(82, Math.max(16, activeMark.y * 100))}%`,
                      }}
                    >
                      <span className="gpr-3d-pin-num">1</span>
                      <span className="gpr-3d-pin-text">{activeMark.label}</span>
                    </div>
                  )}
                </div>

                {/* 白模模式：底部极简暗黑时间轴抽帧条（68px） */}
                {layout3dSource === 'whitebox' ? (
                  <div className="gpr-wb-timeline">
                    <div className="gpr-wb-timeline-head">
                      <span className="gpr-wb-timeline-meta">
                        Blender 白模抽帧条 · {formatTimecode(whiteboxTime)} / {formatTimecode(whiteboxDuration)}
                      </span>
                      <span className="gpr-wb-lock-pill">
                        <span className="gpr-live-dot" />
                        {formatTimecode(lockedFrameSec)} · 已锁定动作帧
                      </span>
                    </div>
                    <div className="gpr-wb-ticks">
                      {whiteboxTicks.map((t) => {
                        const isLocked = Math.abs(t - lockedFrameSec) < 0.26
                        return (
                          <button
                            key={t}
                            type="button"
                            className={`gpr-wb-tick ${isLocked ? 'is-locked' : ''}`}
                            onClick={() => handleSelectWhiteboxTick(t)}
                          >
                            <span>{t.toFixed(1)}s{isLocked ? ' ★' : ''}</span>
                          </button>
                        )
                      })}
                    </div>
                  </div>
                ) : (
                  <div className="gpr-summary-pill gpr-summary-pill--3d" title={plainSummary}>
                    <span className="gpr-summary-text">{plainSummary}</span>
                    <span className="gpr-summary-free">
                      <span className="gpr-live-dot" />0 积分预览
                    </span>
                  </div>
                )}
              </>
            ) : (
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
            )}
          </div>

          {/* 右侧 368px 极简高定面板 */}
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

              {isLayout3d ? (
                <>
                  {/* 无框双 Tab：场景三维 | 白模预演 */}
                  <div className="gpr-frameless-tabs" role="tablist" aria-label="3D 与白模模式切换">
                    <button
                      type="button"
                      role="tab"
                      aria-selected={layout3dSource === 'scene3d'}
                      className={`gpr-frameless-tab ${layout3dSource === 'scene3d' ? 'is-active' : ''}`}
                      onClick={() => {
                        setLayout3dSource('scene3d')
                        setStage3dTool('pin')
                      }}
                    >
                      场景三维
                    </button>
                    <button
                      type="button"
                      role="tab"
                      aria-selected={layout3dSource === 'whitebox'}
                      className={`gpr-frameless-tab ${layout3dSource === 'whitebox' ? 'is-active' : ''}`}
                      onClick={() => {
                        setLayout3dSource('whitebox')
                        setStage3dTool('box')
                      }}
                    >
                      白模预演
                    </button>
                  </div>

                  {layout3dSource === 'scene3d' ? (
                    <>
                      {/* 0. Sculta 3D 生成文本大模型选择器（Portal 防裁切） */}
                      <div className="gpr-section">
                        <div className="gpr-section-head">
                          <span>Sculta 3D 建模大模型</span>
                          <span className="gpr-inherit-tag">
                            {scultaStatusNote || `已继承 ${inherited.shotLabel}`}
                          </span>
                        </div>
                        <CapModelSelect
                          cap="text"
                          caps={['text', 'textPro']}
                          label=""
                          settings={settings}
                          value={scultaModelKey}
                          onChange={setScultaModelKey}
                          storageKey={SCULTA_MODEL_STORAGE_KEY}
                          className="gpr-wb-select"
                          compact
                          disabled={scultaGenerating}
                        />
                      </div>

                      {/* 1. 景别与焦段胶囊（2×3） */}
                      <div className="gpr-section">
                        <div className="gpr-section-head">
                          <span>景别与焦段</span>
                        </div>
                        <div className="gpr-shot-grid">
                          {SCENE3D_FOCAL_OPTIONS.map((opt) => (
                            <button
                              key={opt.id}
                              type="button"
                              className={`gpr-chip ${scene3dState.focalId === opt.id ? 'is-active' : ''}`}
                              onClick={() => setScene3dState((s) => ({ ...s, focalId: opt.id }))}
                            >
                              {opt.label}
                            </button>
                          ))}
                        </div>
                      </div>

                      {/* 2. 仰俯机位微调条 */}
                      <div className="gpr-section">
                        <div className="gpr-section-head">
                          <span>仰俯机位微调</span>
                          <span className="gpr-mono-accent">{formatPitchLabel(scene3dState.pitchDeg)}</span>
                        </div>
                        <input
                          type="range"
                          className="gpr-pitch-slider"
                          min={-30}
                          max={30}
                          step={5}
                          value={scene3dState.pitchDeg}
                          onChange={(e) => {
                            const deg = Number(e.target.value)
                            setScene3dState((s) => ({ ...s, pitchDeg: deg }))
                            setScene3dMark((m) =>
                              m
                                ? {
                                    ...m,
                                    label: `${inherited.subjectName}站位${posLabel} · 镜头${formatPitchLabel(deg)}`,
                                  }
                                : m,
                            )
                          }}
                        />
                        <div className="gpr-pitch-scale">
                          <span>-30° 俯拍</span>
                          <span>0° 平视</span>
                          <span>+30° 仰拍</span>
                        </div>
                      </div>

                      {/* 3. 人物站位 / 朝向快选 */}
                      <div className="gpr-section">
                        <div className="gpr-section-head">
                          <span>人物站位 / 朝向</span>
                        </div>
                        <div className="gpr-shot-grid">
                          {SCENE3D_POSITION_OPTIONS.map((opt) => (
                            <button
                              key={opt.id}
                              type="button"
                              className={`gpr-chip ${scene3dState.position === opt.id ? 'is-active' : ''}`}
                              onClick={() => {
                                setScene3dState((s) => ({ ...s, position: opt.id }))
                                setScene3dMark((m) =>
                                  m
                                    ? {
                                        ...m,
                                        x: opt.id === 'right' ? 0.63 : opt.id === 'left' ? 0.35 : 0.5,
                                        label: `${inherited.subjectName}站位${opt.label} · 镜头${formatPitchLabel(scene3dState.pitchDeg)}`,
                                      }
                                    : m,
                                )
                              }}
                            >
                              {opt.label}
                            </button>
                          ))}
                        </div>
                        <div className="gpr-shot-grid">
                          {SCENE3D_FACING_OPTIONS.map((opt) => (
                            <button
                              key={opt.id}
                              type="button"
                              className={`gpr-chip ${scene3dState.facing === opt.id ? 'is-active' : ''}`}
                              onClick={() => setScene3dState((s) => ({ ...s, facing: opt.id }))}
                            >
                              {opt.label}
                            </button>
                          ))}
                        </div>
                      </div>

                      {/* 可选：已有 3D 场景书签快选 */}
                      {bookmarkOptions.length > 0 && (
                        <div className="gpr-section">
                          <div className="gpr-section-head">
                            <span>3D 场景机位书签</span>
                            {onOpenMaterial3d && (
                              <button type="button" className="gpr-inline-link" onClick={onOpenMaterial3d}>
                                <ExternalLink size={11} />
                                <span>场景三维</span>
                              </button>
                            )}
                          </div>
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
                            {bookmarkOptions.map((o) => (
                              <option key={o.key} value={o.key}>
                                {o.label}
                              </option>
                            ))}
                          </select>
                        </div>
                      )}

                      {/* 4. 局部微调指令框（双向同步画布 ① 标注） */}
                      <div className="gpr-section">
                        <div className="gpr-section-head">
                          <span>局部微调指令</span>
                          {scene3dMark && <span className="gpr-link-badge">已关联标注 ①</span>}
                        </div>
                        <textarea
                          className="gpr-textarea"
                          value={scene3dState.localInstruction}
                          onChange={(e) => {
                            const val = e.target.value
                            setScene3dState((s) => ({ ...s, localInstruction: val }))
                            setScene3dMark((m) => (m ? { ...m, label: val.trim().slice(0, 24) || m.label } : m))
                          }}
                          placeholder="① 林小橘站位右移半步，突出左侧雨夜霓虹招牌空间感"
                        />
                      </div>
                    </>
                  ) : (
                    <>
                      {/* 白模 0. 文本大模型与白模技能选择器（与 WhiteboxAnimaticModal 100% 拉齐） */}
                      <div className="gpr-section">
                        <div className="gpr-section-head">
                          <span>编排模型与白模技能</span>
                          <span className="gpr-inherit-tag">已继承 {inherited.shotLabel}</span>
                        </div>
                        <div className="gpr-wb-model-row">
                          <CapModelSelect
                            cap="text"
                            label=""
                            settings={settings}
                            value={whiteboxModelKey}
                            onChange={setWhiteboxModelKey}
                            storageKey={PREVIS_TEXT_MODEL_STORAGE_KEY}
                            className="gpr-wb-select"
                            compact
                            disabled={whiteboxRerendering}
                          />
                          <SkillSelect
                            kind="whitebox"
                            label=""
                            value={whiteboxSkillId}
                            onChange={(next) => {
                              setWhiteboxSkillId(next)
                              writeStoredSkillId(SKILL_STORAGE_KEYS.whitebox, next)
                            }}
                            storageKey={SKILL_STORAGE_KEYS.whitebox}
                            className="gpr-wb-select"
                            ariaLabel="选择白模编排技能"
                            compact
                            disabled={whiteboxRerendering}
                          />
                        </div>
                      </div>

                      {/* 白模 1. 核心动作与节奏胶囊 */}
                      <div className="gpr-section">
                        <div className="gpr-section-head">
                          <span>核心动作与节奏</span>
                        </div>
                        <div className="gpr-shot-grid">
                          {WHITEBOX_PACE_OPTIONS.map((opt) => (
                            <button
                              key={opt.id}
                              type="button"
                              className={`gpr-chip ${whiteboxState.pace === opt.id ? 'is-active' : ''}`}
                              onClick={() => setWhiteboxState((s) => ({ ...s, pace: opt.id }))}
                            >
                              {opt.label}
                            </button>
                          ))}
                        </div>
                      </div>

                      {/* 白模 2. 走位方向 & 运镜曲线（2×2） */}
                      <div className="gpr-section">
                        <div className="gpr-section-head">
                          <span>走位方向 & 运镜曲线</span>
                        </div>
                        <div className="gpr-3d-tabs">
                          {WHITEBOX_MOTION_OPTIONS.map((opt) => (
                            <button
                              key={opt.id}
                              type="button"
                              className={`gpr-chip ${whiteboxState.motionDir === opt.id ? 'is-active' : ''}`}
                              onClick={() => setWhiteboxState((s) => ({ ...s, motionDir: opt.id }))}
                            >
                              {opt.label}
                            </button>
                          ))}
                        </div>
                        <div className="gpr-3d-tabs">
                          {WHITEBOX_CURVE_OPTIONS.map((opt) => (
                            <button
                              key={opt.id}
                              type="button"
                              className={`gpr-chip ${whiteboxState.cameraCurve === opt.id ? 'is-active' : ''}`}
                              onClick={() => setWhiteboxState((s) => ({ ...s, cameraCurve: opt.id }))}
                            >
                              {opt.label}
                            </button>
                          ))}
                        </div>
                      </div>

                      {/* 白模 3. 极速预演时长切换 */}
                      <div className="gpr-section">
                        <div className="gpr-section-head">
                          <span>极速预演时长</span>
                          <span className="gpr-free-tag">0 积分</span>
                        </div>
                        <div className="gpr-3d-tabs">
                          {WHITEBOX_DURATION_OPTIONS.map((opt) => (
                            <button
                              key={opt.value}
                              type="button"
                              className={`gpr-chip ${whiteboxState.duration === opt.value ? 'is-active' : ''}`}
                              onClick={() => setWhiteboxState((s) => ({ ...s, duration: opt.value }))}
                            >
                              {opt.label}
                            </button>
                          ))}
                        </div>
                      </div>

                      {/* 白模 4. 局部动作 / 特效微调输入框 */}
                      <div className="gpr-section">
                        <div className="gpr-section-head">
                          <span>局部动作 / 特效微调</span>
                          {whiteboxMark && <span className="gpr-link-badge is-ok">已关联框选 ①</span>}
                        </div>
                        <textarea
                          className="gpr-textarea"
                          value={whiteboxState.localInstruction}
                          onChange={(e) => {
                            const val = e.target.value
                            setWhiteboxState((s) => ({ ...s, localInstruction: val }))
                            setWhiteboxMark((m) => (m ? { ...m, label: val.trim().slice(0, 20) || m.label } : m))
                          }}
                          placeholder="① 右手举起怀表幅度加大，衣摆随转身微微扬起"
                        />
                      </div>
                    </>
                  )}
                </>
              ) : (
                <>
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

                  {/* 补充参考图（自动继承方案参考素材，全模式生效，最多 6 张） */}
                  <div className="gpr-section">
                    <div className="gpr-section-head">
                      <span>补充参考图（角色/场景/道具/服装）</span>
                      <span>已选 {extraRefImages.length}/{MAX_EXTRA_REF_IMAGES}</span>
                    </div>
                    <div className="gpr-extra-ref-actions">
                      <button
                        type="button"
                        className="gpr-extra-ref-btn"
                        disabled={extraRefImages.length >= MAX_EXTRA_REF_IMAGES}
                        onClick={openAssetPicker}
                      >
                        <ImagePlus size={13} />
                        <span>+ 从素材库选择</span>
                      </button>
                      <button
                        type="button"
                        className="gpr-extra-ref-btn"
                        disabled={extraRefImages.length >= MAX_EXTRA_REF_IMAGES}
                        onClick={() => localRefFileInputRef.current?.click()}
                      >
                        <Upload size={13} />
                        <span>+ 上传本地图</span>
                      </button>
                      <input
                        ref={localRefFileInputRef}
                        type="file"
                        accept="image/*"
                        multiple
                        style={{ display: 'none' }}
                        onChange={handleUploadLocalRef}
                      />
                    </div>
                    {extraRefImages.length > 0 && (
                      <div className="gpr-extra-ref-grid">
                        {extraRefImages.map((item) => (
                          <div key={item.id} className="gpr-extra-ref-item" title={item.label}>
                            <img src={item.url} alt={item.label} />
                            <span className="gpr-extra-ref-label">{item.label}</span>
                            <button
                              type="button"
                              className="gpr-extra-ref-remove"
                              aria-label={`移除参考图 ${item.label}`}
                              onClick={() =>
                                setExtraRefImages((prev) => prev.filter((x) => x.id !== item.id))
                              }
                            >
                              <X size={11} />
                            </button>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>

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

                  {/* 模式 2：景别快选 / 专业构图词库 / 空间轴线 / 身高比例校正 一键预设胶囊 */}
                  {mode === 'shot_reframe' && (
                    <>
                      <div className="gpr-section">
                        <div className="gpr-section-head">
                          <span>景别快选</span>
                        </div>
                        <div className="gpr-chip-wrap">
                          {SHOT_PRESETS.map((p) => (
                            <button
                              key={p.id}
                              type="button"
                              className={`gpr-chip gpr-chip--pill ${shotSize === p.id ? 'is-active' : ''}`}
                              onClick={() => setShotSize(shotSize === p.id ? '' : p.id)}
                            >
                              {p.label}
                            </button>
                          ))}
                        </div>
                      </div>

                      <div className="gpr-section">
                        <div className="gpr-section-head">
                          <span>专业构图词库</span>
                          {compositionPreset ? (
                            <button
                              type="button"
                              className="gpr-comp-selected-tag"
                              onClick={() => setCompositionPreset('')}
                              title="点击清除已选构图"
                            >
                              <span>
                                {COMPOSITION_ANGLE_PRESETS.find((p) => p.id === compositionPreset)?.label ||
                                  compositionPreset}
                              </span>
                              <X size={10} />
                            </button>
                          ) : (
                            <span className="gpr-inherit-tag">5 组电影级词库</span>
                          )}
                        </div>
                        <div className="gpr-comp-tabs" role="tablist" aria-label="构图词库分组">
                          {COMPOSITION_PRESET_GROUPS.map((grp) => {
                            const isActive = compositionGroup === grp.id
                            const hasSelected = grp.items.some((item) => item.id === compositionPreset)
                            return (
                              <button
                                key={grp.id}
                                type="button"
                                role="tab"
                                aria-selected={isActive}
                                className={`gpr-comp-tab ${isActive ? 'is-active' : ''} ${hasSelected ? 'has-selected' : ''}`}
                                onClick={() => setCompositionGroup(grp.id)}
                              >
                                <span>{grp.label}</span>
                                {hasSelected && <span className="gpr-comp-tab-dot" aria-hidden="true" />}
                              </button>
                            )
                          })}
                        </div>
                        <div className="gpr-chip-wrap">
                          {(
                            COMPOSITION_PRESET_GROUPS.find((g) => g.id === compositionGroup) ||
                            COMPOSITION_PRESET_GROUPS[0]
                          ).items.map((p) => (
                            <button
                              key={p.id}
                              type="button"
                              className={`gpr-chip gpr-chip--pill ${compositionPreset === p.id ? 'is-active' : ''}`}
                              onClick={() => setCompositionPreset(compositionPreset === p.id ? '' : p.id)}
                            >
                              {p.label}
                            </button>
                          ))}
                        </div>
                      </div>

                      <div className="gpr-section">
                        <div className="gpr-section-head">
                          <span>空间轴线</span>
                          <span className="gpr-inherit-tag">1.8</span>
                        </div>
                        <div className="gpr-chip-wrap">
                          {SPATIAL_AXIS_PRESETS.map((p) => (
                            <button
                              key={p.id}
                              type="button"
                              className={`gpr-chip gpr-chip--pill ${axisPreset === p.id ? 'is-active' : ''}`}
                              onClick={() => setAxisPreset(axisPreset === p.id ? '' : p.id)}
                            >
                              {p.label}
                            </button>
                          ))}
                        </div>
                      </div>

                      <div className="gpr-section">
                        <div className="gpr-section-head">
                          <span>身高比例校正</span>
                          <span className="gpr-inherit-tag">1.8</span>
                        </div>
                        <div className="gpr-chip-wrap">
                          {SCALE_RATIO_PRESETS.map((p) => (
                            <button
                              key={p.id}
                              type="button"
                              className={`gpr-chip gpr-chip--pill ${scalePreset === p.id ? 'is-active' : ''}`}
                              onClick={() => setScalePreset(scalePreset === p.id ? '' : p.id)}
                            >
                              {p.label}
                            </button>
                          ))}
                        </div>
                      </div>
                    </>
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
                </>
              )}

              {errorMsg && <div className="gpr-error">{errorMsg}</div>}
            </div>

            {/* 底栏固定区 */}
            <footer className="gpr-footer">
              {isLayout3d ? (
                <>
                  {layout3dSource === 'scene3d' ? (
                    <button
                      type="button"
                      className="gpr-secondary-btn gpr-secondary-btn--full"
                      disabled={scultaGenerating || submitting || compositing}
                      onClick={() => void handleRefresh3dComposition()}
                    >
                      {scultaGenerating ? <Loader2 size={13} className="spin" /> : <RefreshCw size={13} />}
                      <span>
                        {scultaGenerating
                          ? 'Sculta 正在生成/微调 3D 场景…'
                          : scultaCode
                            ? 'Sculta 增量微调并刷新 3D 构图'
                            : 'Sculta 生成/刷新 3D 场景'}
                      </span>
                    </button>
                  ) : (
                    <button
                      type="button"
                      className="gpr-secondary-btn gpr-secondary-btn--full"
                      disabled={whiteboxRerendering || submitting || compositing}
                      onClick={handleRerenderWhitebox}
                    >
                      {whiteboxRerendering ? <Loader2 size={13} className="spin" /> : <RefreshCw size={13} />}
                      <span>{whiteboxRerendering ? 'Blender 0 积分重渲中…' : '0 积分重渲白模'}</span>
                    </button>
                  )}

                  {refinedUrl ? (
                    <button
                      type="button"
                      className="gpr-primary-btn"
                      disabled={compositing || submitting}
                      onClick={handleComposite}
                    >
                      {compositing ? <Loader2 size={14} className="spin" /> : <Star size={14} />}
                      <span>{compositing ? '贴回合成中…' : '贴回宫格并同步分镜卡'}</span>
                    </button>
                  ) : (
                    <button
                      type="button"
                      className="gpr-primary-btn"
                      disabled={submitting || compositing || whiteboxRerendering}
                      onClick={handleGenerate}
                    >
                      {submitting ? <Loader2 size={14} className="spin" /> : <Sparkles size={14} />}
                      <span>
                        {submitting
                          ? '重绘单格中…'
                          : layout3dSource === 'whitebox'
                            ? '用当前帧重绘单格'
                            : '以此构图重绘单格'}
                      </span>
                    </button>
                  )}
                </>
              ) : (
                <>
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
                </>
              )}
            </footer>
          </aside>
        </div>
      </div>

      {assetPickerOpen &&
        createPortal(
          <div
            className="gpr-asset-picker-backdrop"
            role="dialog"
            aria-modal="true"
            aria-label="从素材库选择补充参考图"
            onClick={(e) => {
              if (e.target === e.currentTarget) setAssetPickerOpen(false)
            }}
          >
            <div className="gpr-asset-picker-dialog">
              <div className="gpr-asset-picker-head">
                <span>从当前项目素材库选择（已选 {extraRefImages.length}/{MAX_EXTRA_REF_IMAGES}）</span>
                <button
                  type="button"
                  className="gpr-close-btn"
                  onClick={() => setAssetPickerOpen(false)}
                  aria-label="关闭素材库选择"
                >
                  <X size={14} />
                </button>
              </div>
              <div className="gpr-asset-picker-body">
                {assetsLoading ? (
                  <div className="gpr-asset-picker-empty">正在加载项目素材…</div>
                ) : projectAssets.length === 0 ? (
                  <div className="gpr-asset-picker-empty">当前项目暂无可选图片素材，可直接点击「+ 上传本地图」</div>
                ) : (
                  projectAssets.map((asset) => {
                    const picked = extraRefImages.some((x) => x.url === asset.url)
                    return (
                      <button
                        key={asset.id}
                        type="button"
                        className={`gpr-asset-picker-card ${picked ? 'is-picked' : ''}`}
                        onClick={() => handleToggleExtraAsset(asset)}
                        title={`${asset.category} · ${asset.name}`}
                      >
                        <img src={asset.url} alt={asset.name} />
                        <span className="gpr-asset-picker-meta">
                          {asset.category} · {asset.name}
                        </span>
                      </button>
                    )
                  })
                )}
              </div>
            </div>
          </div>,
          document.body,
        )}
    </div>,
    document.body,
  )
}
