import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { AppSettings } from '../api'
import type { CharacterSheet } from '../characters'
import { CapModelSelect } from '../ModelSelect'
import { estimateImageCreditsFromSettings, type ImageResolution } from '../pricing'
import { ImageResolutionSelect, readStoredImageResolution, writeStoredImageResolution } from '../ImageResolutionSelect'
import './faceRefine.css'

export type FaceRefineMode = 'global' | 'inpaint'
export type SkinTextureLevel = 'off' | 'subtle' | 'pronounced'

export type FaceRefinePresetId = 'natural' | 'cinematic' | 'mature' | 'gritty'
export type MakeupStylePresetId =
  | 'bare_makeup'
  | 'hongkong_retro'
  | 'ancient_huadian'
  | 'cyber_neon'
  | 'battle_damaged'

export type FaceRefineResponse = {
  imageUrl: string
  appliedPrompt: string
  summaryTraits: string
}

export type FaceRefineApplyPayload = {
  imageUrl: string
  appliedPrompt: string
  summaryTraits: string
  writeBackTraits: boolean
  regenerateViews: boolean
  mode: FaceRefineMode
}

export type FaceRefineModalProps = {
  open: boolean
  character: CharacterSheet
  projectId: string
  sourceImageUrl: string
  settings: AppSettings | null
  initialModelKey?: string
  onClose: () => void
  onApply: (payload: FaceRefineApplyPayload) => void
}

type PresetConfig = {
  id: FaceRefinePresetId
  label: string
  desc: string
  skinTexture: SkinTextureLevel
  blemishes: string[]
  boneAsymmetry: string[]
  lighting: string[]
  identityLock: number
}

const PRESETS: PresetConfig[] = [
  {
    id: 'natural',
    label: '自然素颜肌',
    desc: '轻毛孔与细微绒毛，保留干净原生感',
    skinTexture: 'subtle',
    blemishes: ['freckles', 'lip_lines'],
    boneAsymmetry: ['remove_influencer_face', 'slight_asymmetry'],
    lighting: ['remove_studio_retouch', 'natural_ambient_light'],
    identityLock: 85,
  },
  {
    id: 'cinematic',
    label: '电影纪实感',
    desc: '实拍胶片肤质、自然泪沟与散射环境光',
    skinTexture: 'pronounced',
    blemishes: ['tear_troughs', 'nasolabial_folds', 'lip_lines'],
    boneAsymmetry: ['remove_influencer_face', 'slight_asymmetry'],
    lighting: ['remove_studio_retouch', 'natural_ambient_light'],
    identityLock: 85,
  },
  {
    id: 'mature',
    label: '轻熟岁月感',
    desc: '适度法令纹、眼下纹理与小痣细节',
    skinTexture: 'pronounced',
    blemishes: ['tear_troughs', 'nasolabial_folds', 'moles', 'lip_lines'],
    boneAsymmetry: ['remove_influencer_face', 'slight_asymmetry'],
    lighting: ['remove_studio_retouch', 'natural_ambient_light'],
    identityLock: 80,
  },
  {
    id: 'gritty',
    label: '硬朗写实风',
    desc: '粗粝真实肤质、浅疤痕与克制骨相',
    skinTexture: 'pronounced',
    blemishes: ['tear_troughs', 'nasolabial_folds', 'scars', 'lip_lines'],
    boneAsymmetry: ['remove_influencer_face', 'slight_asymmetry'],
    lighting: ['remove_studio_retouch', 'natural_ambient_light'],
    identityLock: 75,
  },
]

const SKIN_TEXTURE_OPTIONS: Array<{ value: SkinTextureLevel; label: string }> = [
  { value: 'off', label: '关闭' },
  { value: 'subtle', label: '轻微毛孔与绒毛' },
  { value: 'pronounced', label: '明显真实肤质' },
]

const BLEMISH_OPTIONS: Array<{ id: string; label: string }> = [
  { id: 'freckles', label: '轻微雀斑' },
  { id: 'tear_troughs', label: '自然眼袋/泪沟' },
  { id: 'nasolabial_folds', label: '淡淡法令纹' },
  { id: 'moles', label: '眼角/嘴角小痣' },
  { id: 'lip_lines', label: '微干自然唇纹' },
  { id: 'scars', label: '浅疤痕' },
]

const BONE_OPTIONS: Array<{ id: string; label: string }> = [
  { id: 'remove_influencer_face', label: '去网红脸骨相' },
  { id: 'slight_asymmetry', label: '轻微自然不对称' },
]

const LIGHTING_OPTIONS: Array<{ id: string; label: string }> = [
  { id: 'remove_studio_retouch', label: '去影楼磨皮高光' },
  { id: 'natural_ambient_light', label: '自然环境散射光' },
]

const INPAINT_PROMPT_EXAMPLES = [
  '左脸颊加一道浅疤',
  '嘴唇改薄一点，增加自然唇纹',
  '眼下增加淡淡泪沟与真实肌理',
  '鼻翼两侧增加轻微雀斑',
  '眉心添加精致朱红古风花钿',
  '嘴唇改为复古正红丝绒哑光唇妆',
]

type MakeupPresetConfig = {
  id: MakeupStylePresetId
  label: string
  desc: string
  lipColor: string
  lipFinish: string
  eyeMakeup: string
  blush: string
  eyebrow: string
}

const MAKEUP_STYLE_PRESETS: MakeupPresetConfig[] = [
  {
    id: 'bare_makeup',
    label: '伪素颜',
    desc: '清透贴肤底妆、内眼线与裸粉唇颊',
    lipColor: 'nude_peach',
    lipFinish: 'glossy',
    eyeMakeup: 'natural_inner',
    blush: 'natural_flush',
    eyebrow: 'wild_natural',
  },
  {
    id: 'hongkong_retro',
    label: '港风复古',
    desc: '柔雾哑光底妆、英气剑眉与正红丝绒唇',
    lipColor: 'classic_red',
    lipFinish: 'velvet_matte',
    eyeMakeup: 'smoky_brown',
    blush: 'sculpt_contour',
    eyebrow: 'arched_sword',
  },
  {
    id: 'ancient_huadian',
    label: '古风花钿',
    desc: '眉心朱红花钿、远山黛眉与嫣红眼尾',
    lipColor: 'classic_red',
    lipFinish: 'sheer_mist',
    eyeMakeup: 'red_tail',
    blush: 'under_eye',
    eyebrow: 'distant_willow',
  },
  {
    id: 'cyber_neon',
    label: '赛博霓虹',
    desc: '金属高光、几何霓虹眼线与冷调科技唇',
    lipColor: 'berry_plum',
    lipFinish: 'glossy',
    eyeMakeup: 'neon_graphic',
    blush: 'sculpt_contour',
    eyebrow: 'sharp_sculpt',
  },
  {
    id: 'battle_damaged',
    label: '战损妆',
    desc: '写实擦伤血痕、烟熏尘灰与汗湿肌理',
    lipColor: 'bare_balm',
    lipFinish: 'sheer_mist',
    eyeMakeup: 'smoky_brown',
    blush: '',
    eyebrow: 'wild_natural',
  },
]

const LIP_COLOR_OPTIONS: Array<{ id: string; label: string }> = [
  { id: 'nude_peach', label: '裸杏蜜桃' },
  { id: 'rose_bean', label: '温柔豆沙' },
  { id: 'coral_orange', label: '元气珊瑚橘' },
  { id: 'classic_red', label: '复古正红' },
  { id: 'berry_plum', label: '浆果梅子' },
  { id: 'brick_terracotta', label: '焦糖红棕' },
  { id: 'bare_balm', label: '原生润唇' },
]

const LIP_FINISH_OPTIONS: Array<{ id: string; label: string }> = [
  { id: 'velvet_matte', label: '丝绒哑光' },
  { id: 'satin', label: '缎光柔润' },
  { id: 'glossy', label: '镜面水光' },
  { id: 'sheer_mist', label: '轻薄柔雾' },
]

const EYE_MAKEUP_OPTIONS: Array<{ id: string; label: string }> = [
  { id: 'natural_inner', label: '自然内眼线' },
  { id: 'cat_wing', label: '上扬猫眼线' },
  { id: 'smoky_brown', label: '大地烟熏' },
  { id: 'peach_shimmer', label: '细闪卧蚕' },
  { id: 'red_tail', label: '嫣红眼尾' },
  { id: 'neon_graphic', label: '霓虹线条眼线' },
]

const BLUSH_OPTIONS: Array<{ id: string; label: string }> = [
  { id: 'natural_flush', label: '微醺自然红晕' },
  { id: 'sun_kissed', label: '日晒晒伤腮红' },
  { id: 'under_eye', label: '眼下氛围腮红' },
  { id: 'sculpt_contour', label: '颧骨修容腮红' },
  { id: 'peach_apple', label: '苹果肌元气粉' },
]

const EYEBROW_OPTIONS: Array<{ id: string; label: string }> = [
  { id: 'wild_natural', label: '野生绒感眉' },
  { id: 'arched_sword', label: '利落英气剑眉' },
  { id: 'distant_willow', label: '细长远山黛眉' },
  { id: 'soft_flat', label: '温柔平直眉' },
  { id: 'sharp_sculpt', label: '立体欧美挑眉' },
]

const MAX_MAKEUP_REF_FILE_BYTES = 10 * 1024 * 1024
const ACCEPTED_MAKEUP_REF_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp'])

type BrushTool = 'brush' | 'eraser'

type BrushStroke = {
  tool: BrushTool
  /** 画笔直径（按 canvas 内部坐标像素） */
  size: number
  points: Array<{ x: number; y: number }>
}

const REFINE_TIMEOUT_MS = 200_000
const MASK_MAX_DIM = 1536
const MODEL_STORAGE_KEY = 'storyboard-face-refine-image-model'
const RES_STORAGE_KEY = 'storyboard-face-refine-image-res'

type ProxyErrBody = {
  ok?: boolean
  message?: string
  error?: string
  kind?: string
  code?: string
}

function formatRefineError(body: ProxyErrBody | null, status: number): string {
  const base = String(body?.message || body?.error || '').trim()
  if (body?.kind === 'billing' || status === 402) {
    if (body?.code === 'user_insufficient_credits') {
      return `${base || '平台积分不足'}（请到「账号与充值」页充值）`
    }
    if (body?.code === 'upstream_apimart_balance') {
      return `${base || '上游渠道余额不足'}（请联系管理员）`
    }
    return base || '余额不足，无法完成面部微调'
  }
  if (body?.kind === 'auth' || status === 401) {
    if (body?.code === 'login_required') return `${base || '需要登录'}（请先在「账号与充值」页登录）`
    if (body?.code === 'email_unverified') return `${base || '邮箱未验证'}（请先完成邮箱验证）`
    return base || '鉴权失败，请检查登录状态或渠道密钥'
  }
  return base || `面部微调请求失败（HTTP ${status}）`
}

function toggleListItem(list: string[], item: string): string[] {
  return list.includes(item) ? list.filter((x) => x !== item) : [...list, item]
}

function identityLockTier(value: number): { label: string; desc: string } {
  if (value >= 75) {
    return {
      label: '强锁定',
      desc: '严格保留原角色五官轮廓、发色与整体辨识度，仅提升肤质与光影真实感。',
    }
  }
  if (value >= 40) {
    return {
      label: '中锁定',
      desc: '保留核心身份特征，允许轻微骨相比例、神态与光影质感自然优化。',
    }
  }
  return {
    label: '弱锁定',
    desc: '允许更大幅度的真实感重塑与细节变化，长相可能出现轻度偏移。',
  }
}

function renderStrokesToCanvas(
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

export function FaceRefineModal({
  open,
  character,
  projectId,
  sourceImageUrl,
  settings,
  initialModelKey,
  onClose,
  onApply,
}: FaceRefineModalProps) {
  const defaultPreset = PRESETS[0]

  const [mode, setMode] = useState<FaceRefineMode>('global')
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

  // P0 全局真实感参数
  const [preset, setPreset] = useState<FaceRefinePresetId | ''>(defaultPreset.id)
  const [skinTexture, setSkinTexture] = useState<SkinTextureLevel>(defaultPreset.skinTexture)
  const [blemishes, setBlemishes] = useState<string[]>(defaultPreset.blemishes)
  const [boneAsymmetry, setBoneAsymmetry] = useState<string[]>(defaultPreset.boneAsymmetry)
  const [lighting, setLighting] = useState<string[]>(defaultPreset.lighting)
  const [identityLock, setIdentityLock] = useState<number>(defaultPreset.identityLock)
  const [customPrompt, setCustomPrompt] = useState<string>('')

  // 妆容 / 美妆参数（复用于全局精修与局部涂抹）
  const [makeupStyle, setMakeupStyle] = useState<MakeupStylePresetId | ''>('')
  const [lipColor, setLipColor] = useState<string>('')
  const [lipFinish, setLipFinish] = useState<string>('')
  const [eyeMakeup, setEyeMakeup] = useState<string>('')
  const [blush, setBlush] = useState<string>('')
  const [eyebrow, setEyebrow] = useState<string>('')
  const [makeupRefImageUrl, setMakeupRefImageUrl] = useState<string>('')
  const [makeupRefName, setMakeupRefName] = useState<string>('')
  const [makeupRefDragOver, setMakeupRefDragOver] = useState<boolean>(false)
  const [makeupPanelOpen, setMakeupPanelOpen] = useState<boolean>(true)
  const [makeupSection, setMakeupSection] = useState<'preset' | 'detail' | 'ref'>('preset')
  const makeupFileInputRef = useRef<HTMLInputElement | null>(null)

  // P1 局部涂抹参数
  const [brushTool, setBrushTool] = useState<BrushTool>('brush')
  const [brushSize, setBrushSize] = useState<number>(42)
  const [strokes, setStrokes] = useState<BrushStroke[]>([])
  const [imgDim, setImgDim] = useState<{ w: number; h: number }>({ w: 1024, h: 1024 })
  const [cursorPos, setCursorPos] = useState<{ x: number; y: number; radius: number } | null>(null)

  const displayCanvasRef = useRef<HTMLCanvasElement | null>(null)
  const drawingStrokeRef = useRef<BrushStroke | null>(null)
  const isDrawingRef = useRef(false)
  const abortRef = useRef<AbortController | null>(null)

  // 生成结果与对比视图
  const [submitting, setSubmitting] = useState(false)
  const [elapsedSec, setElapsedSec] = useState(0)
  const [error, setError] = useState('')
  const [result, setResult] = useState<FaceRefineResponse | null>(null)
  const [compareView, setCompareView] = useState<'curtain' | 'before' | 'after'>('curtain')
  const [splitPct, setSplitPct] = useState<number>(50)
  const [draggingSplit, setDraggingSplit] = useState(false)
  const compareWrapRef = useRef<HTMLDivElement | null>(null)

  // 底部应用复选框
  const [writeBackTraits, setWriteBackTraits] = useState(true)
  const [regenerateViews, setRegenerateViews] = useState(false)

  // 打开弹窗或切换角色/源图时重置状态
  useEffect(() => {
    if (!open) return
    setError('')
    setResult(null)
    setCompareView('curtain')
    setSplitPct(50)
    setStrokes([])
    setSubmitting(false)
    setElapsedSec(0)
    setMakeupStyle('')
    setLipColor('')
    setLipFinish('')
    setEyeMakeup('')
    setBlush('')
    setEyebrow('')
    setMakeupRefImageUrl('')
    setMakeupRefName('')
    setMakeupRefDragOver(false)
    setMakeupPanelOpen(true)
  }, [open, character.id, sourceImageUrl])

  // 组件卸载时中止在途请求
  useEffect(() => {
    return () => {
      abortRef.current?.abort()
    }
  }, [])

  // 生成计时器
  useEffect(() => {
    if (!submitting) return
    const t0 = Date.now()
    setElapsedSec(0)
    const id = window.setInterval(() => {
      setElapsedSec(Math.floor((Date.now() - t0) / 1000))
    }, 1000)
    return () => window.clearInterval(id)
  }, [submitting])

  // Esc 关闭（生成中防误关）与 P1 Ctrl/Cmd+Z 撤销
  useEffect(() => {
    if (!open) return
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (e.defaultPrevented || submitting) return
        onClose()
        return
      }
      if (
        mode === 'inpaint' &&
        !result &&
        !submitting &&
        (e.metaKey || e.ctrlKey) &&
        e.key.toLowerCase() === 'z' &&
        !e.shiftKey
      ) {
        const tag = (e.target as HTMLElement | null)?.tagName
        if (tag === 'TEXTAREA' || tag === 'INPUT') return
        e.preventDefault()
        setStrokes((prev) => (prev.length ? prev.slice(0, -1) : prev))
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [open, submitting, mode, result, onClose])

  // 计算 Canvas 内部尺寸（保持与原图完全同比例）
  const canvasDims = useMemo(() => {
    const { w, h } = imgDim
    if (!w || !h) return { width: 1024, height: 1024 }
    const scale = Math.min(1, MASK_MAX_DIM / Math.max(w, h))
    return {
      width: Math.max(64, Math.round(w * scale)),
      height: Math.max(64, Math.round(h * scale)),
    }
  }, [imgDim])

  // 重绘可见涂抹层（使用主题语义 --accent 颜色 + 统一半透明叠加，避免重叠变脏）
  const repaintDisplayCanvas = useCallback(
    (strokeList: BrushStroke[]) => {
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
    },
    [],
  )

  useEffect(() => {
    if (!open || mode !== 'inpaint' || result) return
    repaintDisplayCanvas(strokes)
  }, [open, mode, result, strokes, canvasDims, repaintDisplayCanvas])

  // 导出标准黑白 maskDataUrl（未涂抹纯黑 #000000，涂抹纯白 #FFFFFF，与原图同比例）
  const exportMaskDataUrl = useCallback((): string => {
    const { width, height } = canvasDims
    const alphaLayer = document.createElement('canvas')
    alphaLayer.width = width
    alphaLayer.height = height
    renderStrokesToCanvas(alphaLayer, strokes, '#FFFFFF')

    const exportCanvas = document.createElement('canvas')
    exportCanvas.width = width
    exportCanvas.height = height
    const ctx = exportCanvas.getContext('2d')
    if (!ctx) return ''
    ctx.fillStyle = '#000000'
    ctx.fillRect(0, 0, width, height)
    ctx.drawImage(alphaLayer, 0, 0)
    return exportCanvas.toDataURL('image/png')
  }, [canvasDims, strokes])

  // 画布指针坐标换算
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
    isDrawingRef.current = true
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
    if (!isDrawingRef.current || !drawingStrokeRef.current) return
    drawingStrokeRef.current.points.push({ x: pt.cx, y: pt.cy })
    repaintDisplayCanvas([...strokes, drawingStrokeRef.current])
  }

  const finishStroke = () => {
    if (!isDrawingRef.current || !drawingStrokeRef.current) return
    const finished = drawingStrokeRef.current
    isDrawingRef.current = false
    drawingStrokeRef.current = null
    setStrokes((prev) => [...prev, finished])
  }

  // 卷帘拖动更新
  const updateSplitFromClientX = useCallback((clientX: number) => {
    const el = compareWrapRef.current
    if (!el) return
    const rect = el.getBoundingClientRect()
    if (rect.width <= 0) return
    const pct = ((clientX - rect.left) / rect.width) * 100
    setSplitPct(Math.max(0, Math.min(100, pct)))
  }, [])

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

  // 应用预设胶囊
  const applyPreset = (p: PresetConfig) => {
    setPreset(p.id)
    setSkinTexture(p.skinTexture)
    setBlemishes([...p.blemishes])
    setBoneAsymmetry([...p.boneAsymmetry])
    setLighting([...p.lighting])
    setIdentityLock(p.identityLock)
  }

  // 妆容风格预设切换（支持再点取消，并联动填充推荐局部妆容参数）
  const toggleMakeupStyle = (mp: MakeupPresetConfig) => {
    if (makeupStyle === mp.id) {
      setMakeupStyle('')
      return
    }
    setMakeupStyle(mp.id)
    setLipColor(mp.lipColor)
    setLipFinish(mp.lipFinish)
    setEyeMakeup(mp.eyeMakeup)
    setBlush(mp.blush)
    setEyebrow(mp.eyebrow)
  }

  const clearAllMakeup = () => {
    setMakeupStyle('')
    setLipColor('')
    setLipFinish('')
    setEyeMakeup('')
    setBlush('')
    setEyebrow('')
    setMakeupRefImageUrl('')
    setMakeupRefName('')
    if (makeupFileInputRef.current) {
      makeupFileInputRef.current.value = ''
    }
  }

  const handleMakeupRefFile = (file: File | null | undefined) => {
    if (!file) return
    if (!ACCEPTED_MAKEUP_REF_TYPES.has(file.type)) {
      setError('参考妆容图仅支持 PNG / JPG / WebP 格式。')
      return
    }
    if (file.size > MAX_MAKEUP_REF_FILE_BYTES) {
      setError('参考妆容图大小不能超过 10MB，请压缩后重新上传。')
      return
    }
    setError('')
    const reader = new FileReader()
    reader.onload = () => {
      const dataUrl = typeof reader.result === 'string' ? reader.result : ''
      if (!dataUrl.startsWith('data:image/')) {
        setError('参考妆容图读取失败，请重试。')
        return
      }
      setMakeupRefImageUrl(dataUrl)
      setMakeupRefName(file.name || '参考妆容图')
    }
    reader.onerror = () => {
      setError('参考妆容图读取失败，请重新选择图片。')
    }
    reader.readAsDataURL(file)
  }

  const clearMakeupRef = () => {
    setMakeupRefImageUrl('')
    setMakeupRefName('')
    if (makeupFileInputRef.current) {
      makeupFileInputRef.current.value = ''
    }
  }

  const activeMakeupCount =
    (makeupStyle ? 1 : 0) +
    (lipColor ? 1 : 0) +
    (lipFinish ? 1 : 0) +
    (eyeMakeup ? 1 : 0) +
    (blush ? 1 : 0) +
    (eyebrow ? 1 : 0) +
    (makeupRefImageUrl ? 1 : 0)
  const hasMakeupConfig = activeMakeupCount > 0

  // 提交面部微调请求
  const handleGenerate = async () => {
    if (submitting) return
    setError('')

    if (!sourceImageUrl) {
      setError('当前角色缺少可用的源图，请先上传或生成角色主图。')
      return
    }

    let maskDataUrl: string | undefined
    if (mode === 'inpaint') {
      const hasBrushStroke = strokes.some((s) => s.tool === 'brush' && s.points.length > 0)
      if (!hasBrushStroke) {
        setError('请先在左侧画面涂抹需要局部重绘的区域，再提交生成。')
        return
      }
      if (!customPrompt.trim() && !hasMakeupConfig) {
        setError('请输入局部修改指令，或在「妆容 / 美妆」区块中选择目标妆容参数。')
        return
      }
      maskDataUrl = exportMaskDataUrl()
      if (!maskDataUrl) {
        setError('蒙版导出失败，请重试或清空蒙版后重新涂抹。')
        return
      }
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
      const skinTexturePayload =
        skinTexture === 'off' ? 0 : skinTexture === 'subtle' ? 35 : 80

      const hasRemoveInfluencer = boneAsymmetry.includes('remove_influencer_face')
      const hasSlightAsym = boneAsymmetry.includes('slight_asymmetry')
      const boneAsymmetryPayload: number | string =
        hasRemoveInfluencer && hasSlightAsym
          ? 65
          : hasSlightAsym
            ? 35
            : hasRemoveInfluencer
              ? '去网红脸骨相，立体自然骨骼转折'
              : 0

      const hasRemoveStudio = lighting.includes('remove_studio_retouch')
      const hasAmbient = lighting.includes('natural_ambient_light')
      const lightingPayload =
        hasRemoveStudio && hasAmbient
          ? '去影楼磨皮高光，自然环境散射光'
          : hasAmbient
            ? 'overcast'
            : hasRemoveStudio
              ? '去影楼磨皮高光，真实皮肤漫反射'
              : ''

      const makeupPayload = hasMakeupConfig
        ? {
            ...(makeupStyle ? { style: makeupStyle } : {}),
            ...(lipColor ? { lipColor } : {}),
            ...(lipFinish ? { lipFinish } : {}),
            ...(eyeMakeup ? { eyeMakeup } : {}),
            ...(blush ? { blush } : {}),
            ...(eyebrow ? { eyebrow } : {}),
            ...(makeupRefImageUrl ? { referenceImage: makeupRefImageUrl } : {}),
          }
        : undefined

      const body = {
        projectId,
        characterId: character.id,
        sourceImageUrl,
        modelKey: modelKey.trim(),
        resolution,
        mode,
        preset: mode === 'global' ? preset : '',
        skinTexture: skinTexturePayload,
        blemishes,
        boneAsymmetry: boneAsymmetryPayload,
        lighting: lightingPayload,
        identityLock,
        customPrompt: customPrompt.trim(),
        ...(makeupPayload ? { makeup: makeupPayload } : {}),
        ...(makeupRefImageUrl ? { makeupRefImageUrl } : {}),
        ...(maskDataUrl ? { maskDataUrl } : {}),
      }

      let res: Response
      try {
        res = await fetch('/api/character/face-refine', {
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

      let data: (ProxyErrBody & Partial<FaceRefineResponse> & { url?: string; data?: Partial<FaceRefineResponse> }) | null =
        null
      try {
        data = await res.json()
      } catch {
        throw new Error(`服务端返回了非 JSON 响应（HTTP ${res.status}）`)
      }

      if (!res.ok || data?.ok === false) {
        throw new Error(formatRefineError(data, res.status))
      }

      const payload = data?.data && typeof data.data === 'object' ? data.data : data
      const imageUrl = String(payload?.imageUrl || data?.url || '').trim()
      if (!imageUrl) {
        throw new Error('接口未返回微调后的图片地址，请稍后重试')
      }

      const appliedPrompt = String(payload?.appliedPrompt || '').trim()
      const summaryTraits = String(payload?.summaryTraits || '').trim()

      setResult({ imageUrl, appliedPrompt, summaryTraits })
      setCompareView('curtain')
      setSplitPct(50)
      setWriteBackTraits(Boolean(summaryTraits))
    } catch (e) {
      setError((e as Error).message || '面部微调失败，请重试')
    } finally {
      window.clearTimeout(timer)
      if (abortRef.current === controller) abortRef.current = null
      setSubmitting(false)
    }
  }

  const handleCancelGenerate = () => {
    abortRef.current?.abort()
  }

  const handleApplyResult = () => {
    if (!result) return
    onApply({
      imageUrl: result.imageUrl,
      appliedPrompt: result.appliedPrompt,
      summaryTraits: result.summaryTraits,
      writeBackTraits,
      regenerateViews,
      mode,
    })
  }

  if (!open || typeof document === 'undefined') return null

  const tier = identityLockTier(identityLock)
  const hasStrokes = strokes.length > 0

  const renderMakeupSection = () => (
    <section className="fr-makeup-card" aria-label="妆容与美妆精调">
      <div className="fr-makeup-header">
        <button
          type="button"
          className="fr-makeup-toggle"
          aria-expanded={makeupPanelOpen}
          disabled={submitting}
          onClick={() => setMakeupPanelOpen((v) => !v)}
        >
          <span className="fr-section-title">妆容 / 美妆</span>
          {hasMakeupConfig ? (
            <span className="fr-makeup-badge">已选 {activeMakeupCount} 项</span>
          ) : (
            <span className="fr-section-hint">可选 · 预设 / 局部精调 / 参考图</span>
          )}
          <span className="fr-makeup-chevron" aria-hidden="true">
            {makeupPanelOpen ? '收起' : '展开'}
          </span>
        </button>
        {hasMakeupConfig ? (
          <button
            type="button"
            className="fr-mini-pill"
            disabled={submitting}
            onClick={clearAllMakeup}
            title="清空全部妆容设置与参考妆容图"
          >
            清空妆容
          </button>
        ) : null}
      </div>

      {makeupPanelOpen ? (
        <div className="fr-makeup-body">
          {/* 1. 妆容风格预设（手风琴第 1 段，默认展开） */}
          <div className="fr-makeup-sub">
            <button
              type="button"
              className="fr-accordion-trigger"
              aria-expanded={makeupSection === 'preset'}
              onClick={() => setMakeupSection((cur) => (cur === 'preset' ? 'detail' : 'preset'))}
              style={{
                width: '100%',
                height: 28,
                padding: '0 8px',
                borderRadius: 6,
                border: '1px solid var(--line)',
                background: makeupSection === 'preset' ? 'var(--panel-2)' : 'var(--bg-2)',
                color: 'var(--text)',
                fontSize: 12,
                fontWeight: 600,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                cursor: 'pointer',
              }}
            >
              <span>妆容预设{makeupStyle ? ' · 已选' : ''}</span>
              <span style={{ color: 'var(--muted)', fontSize: 11 }}>{makeupSection === 'preset' ? '▾' : '▸'}</span>
            </button>
            {makeupSection === 'preset' ? (
              <div className="fr-preset-grid fr-makeup-preset-grid">
                {MAKEUP_STYLE_PRESETS.map((mp) => {
                  const active = makeupStyle === mp.id
                  return (
                    <button
                      key={mp.id}
                      type="button"
                      aria-pressed={active}
                      className={`fr-preset-pill${active ? ' is-active' : ''}`}
                      disabled={submitting}
                      onClick={() => toggleMakeupStyle(mp)}
                    >
                      <span className="fr-preset-name">{mp.label}</span>
                      <span className="fr-preset-desc">{mp.desc}</span>
                    </button>
                  )
                })}
              </div>
            ) : null}
          </div>

          {/* 2. 局部微调（手风琴第 2 段：口红 / 眼妆 / 腮红 / 眉形） */}
          <div className="fr-makeup-sub">
            <button
              type="button"
              className="fr-accordion-trigger"
              aria-expanded={makeupSection === 'detail'}
              onClick={() => setMakeupSection((cur) => (cur === 'detail' ? 'preset' : 'detail'))}
              style={{
                width: '100%',
                height: 28,
                padding: '0 8px',
                borderRadius: 6,
                border: '1px solid var(--line)',
                background: makeupSection === 'detail' ? 'var(--panel-2)' : 'var(--bg-2)',
                color: 'var(--text)',
                fontSize: 12,
                fontWeight: 600,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                cursor: 'pointer',
              }}
            >
              <span>局部微调（口红 / 眼妆 / 腮红 / 眉形）</span>
              <span style={{ color: 'var(--muted)', fontSize: 11 }}>{makeupSection === 'detail' ? '▾' : '▸'}</span>
            </button>
            {makeupSection === 'detail' ? (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 10, paddingTop: 4 }}>
                <div className="fr-makeup-sub">
                  <div className="fr-section-head">
                    <span className="fr-makeup-sub-title">口红色号与质地</span>
                    <span className="fr-section-hint">单选可取消，可与风格预设叠用</span>
                  </div>
                  <div className="fr-chips" role="group" aria-label="口红色号">
                    {LIP_COLOR_OPTIONS.map((item) => {
                      const active = lipColor === item.id
                      return (
                        <button
                          key={item.id}
                          type="button"
                          aria-pressed={active}
                          className={`fr-chip${active ? ' is-active' : ''}`}
                          disabled={submitting}
                          onClick={() => setLipColor((prev) => (prev === item.id ? '' : item.id))}
                        >
                          {item.label}
                        </button>
                      )
                    })}
                  </div>
                  <div className="fr-segmented fr-segmented-4" role="group" aria-label="口红质地">
                    {LIP_FINISH_OPTIONS.map((item) => {
                      const active = lipFinish === item.id
                      return (
                        <button
                          key={item.id}
                          type="button"
                          aria-pressed={active}
                          className={`fr-seg-btn${active ? ' is-active' : ''}`}
                          disabled={submitting}
                          onClick={() => setLipFinish((prev) => (prev === item.id ? '' : item.id))}
                        >
                          {item.label}
                        </button>
                      )
                    })}
                  </div>
                </div>

                <div className="fr-makeup-sub">
                  <div className="fr-section-head">
                    <span className="fr-makeup-sub-title">眼妆 / 眼线</span>
                    <span className="fr-section-hint">单选可取消</span>
                  </div>
                  <div className="fr-chips" role="group" aria-label="眼妆与眼线">
                    {EYE_MAKEUP_OPTIONS.map((item) => {
                      const active = eyeMakeup === item.id
                      return (
                        <button
                          key={item.id}
                          type="button"
                          aria-pressed={active}
                          className={`fr-chip${active ? ' is-active' : ''}`}
                          disabled={submitting}
                          onClick={() => setEyeMakeup((prev) => (prev === item.id ? '' : item.id))}
                        >
                          {item.label}
                        </button>
                      )
                    })}
                  </div>
                </div>

                <div className="fr-makeup-sub">
                  <div className="fr-section-head">
                    <span className="fr-makeup-sub-title">腮红</span>
                    <span className="fr-section-hint">单选可取消</span>
                  </div>
                  <div className="fr-chips" role="group" aria-label="腮红">
                    {BLUSH_OPTIONS.map((item) => {
                      const active = blush === item.id
                      return (
                        <button
                          key={item.id}
                          type="button"
                          aria-pressed={active}
                          className={`fr-chip${active ? ' is-active' : ''}`}
                          disabled={submitting}
                          onClick={() => setBlush((prev) => (prev === item.id ? '' : item.id))}
                        >
                          {item.label}
                        </button>
                      )
                    })}
                  </div>
                </div>

                <div className="fr-makeup-sub">
                  <div className="fr-section-head">
                    <span className="fr-makeup-sub-title">眉形</span>
                    <span className="fr-section-hint">单选可取消</span>
                  </div>
                  <div className="fr-chips" role="group" aria-label="眉形">
                    {EYEBROW_OPTIONS.map((item) => {
                      const active = eyebrow === item.id
                      return (
                        <button
                          key={item.id}
                          type="button"
                          aria-pressed={active}
                          className={`fr-chip${active ? ' is-active' : ''}`}
                          disabled={submitting}
                          onClick={() => setEyebrow((prev) => (prev === item.id ? '' : item.id))}
                        >
                          {item.label}
                        </button>
                      )
                    })}
                  </div>
                </div>
              </div>
            ) : null}
          </div>

          {/* 3. 参考妆容图（手风琴第 3 段） */}
          <div className="fr-makeup-sub">
            <button
              type="button"
              className="fr-accordion-trigger"
              aria-expanded={makeupSection === 'ref'}
              onClick={() => setMakeupSection((cur) => (cur === 'ref' ? 'preset' : 'ref'))}
              style={{
                width: '100%',
                height: 28,
                padding: '0 8px',
                borderRadius: 6,
                border: '1px solid var(--line)',
                background: makeupSection === 'ref' ? 'var(--panel-2)' : 'var(--bg-2)',
                color: 'var(--text)',
                fontSize: 12,
                fontWeight: 600,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                cursor: 'pointer',
              }}
            >
              <span>参考妆容图{makeupRefImageUrl ? ' · 已上传' : ''}</span>
              <span style={{ color: 'var(--muted)', fontSize: 11 }}>{makeupSection === 'ref' ? '▾' : '▸'}</span>
            </button>
            {makeupSection === 'ref' ? (
              <div style={{ paddingTop: 4 }}>
                <input
                  ref={makeupFileInputRef}
                  type="file"
                  accept="image/png,image/jpeg,image/webp"
                  className="fr-file-input-hidden"
                  disabled={submitting}
                  onChange={(e) => {
                    handleMakeupRefFile(e.target.files?.[0])
                    e.currentTarget.value = ''
                  }}
                />
                {makeupRefImageUrl ? (
                  <div className="fr-makeup-ref-preview">
                    <img
                      className="fr-makeup-ref-thumb"
                      src={makeupRefImageUrl}
                      alt="参考妆容图预览"
                    />
                    <div className="fr-makeup-ref-meta">
                      <span className="fr-makeup-ref-name" title={makeupRefName}>
                        {makeupRefName || '已上传参考妆容图'}
                      </span>
                      <span className="fr-section-hint">
                        将随本次请求透传给后端编辑通道，保持原角色身份不变
                      </span>
                      <div className="fr-makeup-ref-actions">
                        <button
                          type="button"
                          className="fr-mini-pill"
                          disabled={submitting}
                          onClick={() => makeupFileInputRef.current?.click()}
                        >
                          更换图片
                        </button>
                        <button
                          type="button"
                          className="fr-mini-pill is-danger"
                          disabled={submitting}
                          onClick={clearMakeupRef}
                        >
                          移除
                        </button>
                      </div>
                    </div>
                  </div>
                ) : (
                  <button
                    type="button"
                    className={`fr-makeup-dropzone${makeupRefDragOver ? ' is-dragover' : ''}`}
                    disabled={submitting}
                    onClick={() => makeupFileInputRef.current?.click()}
                    onDragOver={(e) => {
                      e.preventDefault()
                      if (!submitting) setMakeupRefDragOver(true)
                    }}
                    onDragLeave={() => setMakeupRefDragOver(false)}
                    onDrop={(e) => {
                      e.preventDefault()
                      setMakeupRefDragOver(false)
                      if (submitting) return
                      handleMakeupRefFile(e.dataTransfer.files?.[0])
                    }}
                  >
                    <span className="fr-makeup-dropzone-title">+ 上传参考妆容图</span>
                    <span className="fr-section-hint">
                      点击或拖拽 PNG / JPG / WebP（≤ 10MB），学习妆面配色与晕染质地
                    </span>
                  </button>
                )}
              </div>
            ) : null}
          </div>
        </div>
      ) : null}
    </section>
  )

  return createPortal(
    <div
      className="fr-backdrop"
      role="presentation"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !submitting) onClose()
      }}
    >
      <div
        className="fr-modal"
        role="dialog"
        aria-modal="true"
        aria-label={`${character.name} 面部真实感微调`}
        onMouseDown={(e) => e.stopPropagation()}
      >
        {/* 顶栏：角色名 + P0/P1 模式切换 + 模型选择器 + 关闭 */}
        <header className="fr-header">
          <div className="fr-header-left">
            <h3 className="fr-title">面部真实感微调</h3>
            <span className="fr-char-pill" title={character.name}>
              {character.name}
            </span>
          </div>

          <div className="fr-mode-tabs" role="tablist" aria-label="微调模式">
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'global'}
              className={`fr-mode-tab${mode === 'global' ? ' is-active' : ''}`}
              disabled={submitting}
              onClick={() => {
                setMode('global')
                setError('')
              }}
            >
              P0 全局真实感微调
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'inpaint'}
              className={`fr-mode-tab${mode === 'inpaint' ? ' is-active' : ''}`}
              disabled={submitting}
              onClick={() => {
                setMode('inpaint')
                setError('')
              }}
            >
              P1 局部涂抹重绘
            </button>
          </div>

          <div className="fr-header-right">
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
              className="fr-model-select"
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
              className="fr-close-btn"
              aria-label="关闭面部微调"
              title={submitting ? '生成中，请先等待完成或点击取消生成' : '关闭 (Esc)'}
              disabled={submitting}
              onClick={onClose}
            >
              ×
            </button>
          </div>
        </header>

        {/* 主体双栏 */}
        <div className="fr-body">
          {/* 左栏：预览 / P1 涂抹画布 / Before-After 卷帘对比 */}
          <section className="fr-stage-col" aria-label="画面预览与对比">
            <div className="fr-stage-toolbar">
              {result ? (
                <>
                  <div className="fr-stage-toolbar-group">
                    <span className="fr-stage-label">对比视图</span>
                    <button
                      type="button"
                      className={`fr-tool-btn${compareView === 'curtain' ? ' is-active' : ''}`}
                      onClick={() => setCompareView('curtain')}
                    >
                      卷帘对比
                    </button>
                    <button
                      type="button"
                      className={`fr-tool-btn${compareView === 'before' ? ' is-active' : ''}`}
                      onClick={() => setCompareView('before')}
                    >
                      查看原图
                    </button>
                    <button
                      type="button"
                      className={`fr-tool-btn${compareView === 'after' ? ' is-active' : ''}`}
                      onClick={() => setCompareView('after')}
                    >
                      查看新图
                    </button>
                  </div>
                  <span className="fr-stage-meta">
                    {compareView === 'curtain' ? '左右拖动分隔线对比细节' : compareView === 'before' ? '当前显示：微调前原图' : '当前显示：微调后新图'}
                  </span>
                </>
              ) : mode === 'inpaint' ? (
                <>
                  <div className="fr-stage-toolbar-group">
                    <button
                      type="button"
                      className={`fr-tool-btn${brushTool === 'brush' ? ' is-active' : ''}`}
                      disabled={submitting}
                      onClick={() => setBrushTool('brush')}
                    >
                      画笔
                    </button>
                    <button
                      type="button"
                      className={`fr-tool-btn${brushTool === 'eraser' ? ' is-active' : ''}`}
                      disabled={submitting}
                      onClick={() => setBrushTool('eraser')}
                    >
                      橡皮擦
                    </button>
                    <label className="fr-brush-size">
                      <span>大小</span>
                      <input
                        type="range"
                        min={10}
                        max={120}
                        step={2}
                        value={brushSize}
                        disabled={submitting}
                        onChange={(e) => setBrushSize(Number(e.target.value))}
                      />
                      <span>{brushSize}</span>
                    </label>
                  </div>
                  <div className="fr-stage-toolbar-group">
                    <button
                      type="button"
                      className="fr-tool-btn"
                      disabled={submitting || !hasStrokes}
                      onClick={() => setStrokes((prev) => prev.slice(0, -1))}
                      title="撤销上一笔 (Ctrl/Cmd+Z)"
                    >
                      撤销
                    </button>
                    <button
                      type="button"
                      className="fr-tool-btn"
                      disabled={submitting || !hasStrokes}
                      onClick={() => setStrokes([])}
                      title="清空全部涂抹蒙版"
                    >
                      清空蒙版
                    </button>
                  </div>
                </>
              ) : (
                <>
                  <span className="fr-stage-label">当前源图预览</span>
                  <span className="fr-stage-meta">
                    {imgDim.w} × {imgDim.h} · 调整右侧参数后点击生成对比
                  </span>
                </>
              )}
            </div>

            <div className="fr-stage-viewport">
              {result ? (
                <div
                  ref={compareWrapRef}
                  className="fr-compare-wrap"
                  role={compareView === 'curtain' ? 'slider' : undefined}
                  aria-label="Before / After 对比卷帘"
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
                      setSplitPct((v) => Math.max(0, v - 5))
                    } else if (e.key === 'ArrowRight') {
                      e.preventDefault()
                      setSplitPct((v) => Math.min(100, v + 5))
                    }
                  }}
                >
                  <img
                    className="fr-compare-base"
                    src={compareView === 'before' ? sourceImageUrl : result.imageUrl}
                    alt={compareView === 'before' ? `${character.name} 原图` : `${character.name} 微调后`}
                    draggable={false}
                  />

                  {compareView === 'curtain' ? (
                    <>
                      <img
                        className="fr-compare-before"
                        src={sourceImageUrl}
                        alt={`${character.name} 微调前`}
                        draggable={false}
                        style={{ clipPath: `inset(0 ${100 - splitPct}% 0 0)` }}
                      />
                      <div className="fr-compare-divider" style={{ left: `${splitPct}%` }}>
                        <span className="fr-compare-handle" aria-hidden="true">
                          ⇄
                        </span>
                      </div>
                      <span className="fr-corner-badge is-left">原图 Before</span>
                      <span className="fr-corner-badge is-right">微调后 After</span>
                    </>
                  ) : (
                    <span className="fr-corner-badge is-left">
                      {compareView === 'before' ? '原图 Before' : '微调后 After'}
                    </span>
                  )}
                </div>
              ) : (
                <div className="fr-media-frame">
                  <img
                    className="fr-source-img"
                    src={sourceImageUrl}
                    alt={character.name}
                    draggable={false}
                    onLoad={(e) => {
                      const el = e.currentTarget
                      if (el.naturalWidth > 0 && el.naturalHeight > 0) {
                        setImgDim({ w: el.naturalWidth, h: el.naturalHeight })
                      }
                    }}
                  />
                  {mode === 'inpaint' ? (
                    <>
                      <canvas
                        ref={displayCanvasRef}
                        className="fr-mask-canvas"
                        width={canvasDims.width}
                        height={canvasDims.height}
                        onPointerDown={handleCanvasPointerDown}
                        onPointerMove={handleCanvasPointerMove}
                        onPointerUp={finishStroke}
                        onPointerCancel={finishStroke}
                        onPointerLeave={() => {
                          setCursorPos(null)
                          finishStroke()
                        }}
                      />
                      {cursorPos && !submitting ? (
                        <span
                          className={`fr-brush-cursor${brushTool === 'eraser' ? ' is-eraser' : ''}`}
                          style={{
                            left: `${cursorPos.x}px`,
                            top: `${cursorPos.y}px`,
                            width: `${cursorPos.radius * 2}px`,
                            height: `${cursorPos.radius * 2}px`,
                          }}
                          aria-hidden="true"
                        />
                      ) : null}
                      <span className="fr-corner-badge is-left">
                        {brushTool === 'brush' ? '涂抹高亮区域 = 重绘区' : '橡皮擦 = 擦除蒙版'}
                      </span>
                    </>
                  ) : (
                    <span className="fr-corner-badge is-left">原图</span>
                  )}
                </div>
              )}

              {submitting ? (
                <div className="fr-loading-overlay" role="status" aria-live="polite">
                  <span className="fr-spinner" />
                  <span className="fr-loading-title">
                    {mode === 'inpaint' ? '正在执行局部涂抹重绘…' : '正在生成面部真实感微调…'}
                  </span>
                  <span className="fr-loading-sub">
                    已等待 {elapsedSec}s · 保持角色身份锁定与真实肤质细节
                  </span>
                  <button type="button" className="fr-btn" onClick={handleCancelGenerate}>
                    取消生成
                  </button>
                </div>
              ) : null}
            </div>

            {result ? (
              <div className="fr-stage-foot">
                <div className="fr-traits-row">
                  <span className="fr-traits-tag">提炼特征</span>
                  <span className="fr-traits-text">
                    {result.summaryTraits || '已完成面部真实感优化（未返回结构化特征摘要）'}
                  </span>
                </div>
                {result.appliedPrompt ? (
                  <details className="fr-prompt-details">
                    <summary>查看本次执行的完整提示词</summary>
                    <pre className="fr-prompt-code">{result.appliedPrompt}</pre>
                  </details>
                ) : null}
              </div>
            ) : null}
          </section>

          {/* 右栏：P0 全局参数 / P1 局部指令 */}
          <aside className="fr-controls-col" aria-label="微调参数设置">
            <div className="fr-controls-scroll">
              {mode === 'global' ? (
                <>
                  {/* 一键预设胶囊 */}
                  <div className="fr-section">
                    <div className="fr-section-head">
                      <span className="fr-section-title">一键写实预设</span>
                      <span className="fr-section-hint">点击自动填充下方参数，可再微调</span>
                    </div>
                    <div className="fr-preset-grid">
                      {PRESETS.map((p) => (
                        <button
                          key={p.id}
                          type="button"
                          className={`fr-preset-pill${preset === p.id ? ' is-active' : ''}`}
                          disabled={submitting}
                          onClick={() => applyPreset(p)}
                        >
                          <span className="fr-preset-name">{p.label}</span>
                          <span className="fr-preset-desc">{p.desc}</span>
                        </button>
                      ))}
                    </div>
                  </div>

                  {/* 妆容 / 美妆（风格预设 + 局部精调 + 参考妆容图） */}
                  {renderMakeupSection()}

                  {/* 皮肤肌理强度 */}
                  <div className="fr-section">
                    <div className="fr-section-head">
                      <span className="fr-section-title">皮肤肌理强度</span>
                      <span className="fr-section-hint">控制毛孔、绒毛与表皮微纹理</span>
                    </div>
                    <div className="fr-segmented" role="radiogroup" aria-label="皮肤肌理强度">
                      {SKIN_TEXTURE_OPTIONS.map((opt) => (
                        <button
                          key={opt.value}
                          type="button"
                          role="radio"
                          aria-checked={skinTexture === opt.value}
                          className={`fr-seg-btn${skinTexture === opt.value ? ' is-active' : ''}`}
                          disabled={submitting}
                          onClick={() => {
                            setSkinTexture(opt.value)
                            setPreset('')
                          }}
                        >
                          {opt.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  {/* 自然瑕疵（多选胶囊） */}
                  <div className="fr-section">
                    <div className="fr-section-head">
                      <span className="fr-section-title">自然瑕疵</span>
                      <span className="fr-section-hint">多选 · 打破 AI 塑料感</span>
                    </div>
                    <div className="fr-chips">
                      {BLEMISH_OPTIONS.map((item) => {
                        const active = blemishes.includes(item.id)
                        return (
                          <button
                            key={item.id}
                            type="button"
                            aria-pressed={active}
                            className={`fr-chip${active ? ' is-active' : ''}`}
                            disabled={submitting}
                            onClick={() => {
                              setBlemishes((prev) => toggleListItem(prev, item.id))
                              setPreset('')
                            }}
                          >
                            {item.label}
                          </button>
                        )
                      })}
                    </div>
                  </div>

                  {/* 骨相与对称度 */}
                  <div className="fr-section">
                    <div className="fr-section-head">
                      <span className="fr-section-title">骨相与对称度</span>
                      <span className="fr-section-hint">降低模板化网红对称感</span>
                    </div>
                    <div className="fr-chips">
                      {BONE_OPTIONS.map((item) => {
                        const active = boneAsymmetry.includes(item.id)
                        return (
                          <button
                            key={item.id}
                            type="button"
                            aria-pressed={active}
                            className={`fr-chip${active ? ' is-active' : ''}`}
                            disabled={submitting}
                            onClick={() => {
                              setBoneAsymmetry((prev) => toggleListItem(prev, item.id))
                              setPreset('')
                            }}
                          >
                            {item.label}
                          </button>
                        )
                      })}
                    </div>
                  </div>

                  {/* 光影质感 */}
                  <div className="fr-section">
                    <div className="fr-section-head">
                      <span className="fr-section-title">光影质感</span>
                      <span className="fr-section-hint">消除过度柔光与影楼油光</span>
                    </div>
                    <div className="fr-chips">
                      {LIGHTING_OPTIONS.map((item) => {
                        const active = lighting.includes(item.id)
                        return (
                          <button
                            key={item.id}
                            type="button"
                            aria-pressed={active}
                            className={`fr-chip${active ? ' is-active' : ''}`}
                            disabled={submitting}
                            onClick={() => {
                              setLighting((prev) => toggleListItem(prev, item.id))
                              setPreset('')
                            }}
                          >
                            {item.label}
                          </button>
                        )
                      })}
                    </div>
                  </div>

                  {/* 身份锁定强度 */}
                  <div className="fr-section">
                    <div className="fr-section-head">
                      <span className="fr-section-title">身份锁定强度</span>
                      <span className="fr-section-hint">0–100 数值，越高越忠于原脸</span>
                    </div>
                    <div className="fr-slider-box">
                      <div className="fr-slider-top">
                        <span className="fr-slider-tier">{tier.label}</span>
                        <span className="fr-slider-val">{identityLock} / 100</span>
                      </div>
                      <input
                        type="range"
                        className="fr-range"
                        min={0}
                        max={100}
                        step={5}
                        value={identityLock}
                        disabled={submitting}
                        onChange={(e) => {
                          setIdentityLock(Number(e.target.value))
                          setPreset('')
                        }}
                      />
                      <div className="fr-slider-presets">
                        <span className="fr-slider-note">{tier.desc}</span>
                        <div className="fr-slider-quick">
                          <button
                            type="button"
                            className={`fr-mini-pill${identityLock >= 75 ? ' is-active' : ''}`}
                            disabled={submitting}
                            onClick={() => setIdentityLock(85)}
                          >
                            强锁定
                          </button>
                          <button
                            type="button"
                            className={`fr-mini-pill${identityLock >= 40 && identityLock < 75 ? ' is-active' : ''}`}
                            disabled={submitting}
                            onClick={() => setIdentityLock(55)}
                          >
                            中锁定
                          </button>
                        </div>
                      </div>
                    </div>
                  </div>

                  {/* 自由补充指令 */}
                  <div className="fr-section">
                    <div className="fr-section-head">
                      <span className="fr-section-title">自由补充指令</span>
                      <span className="fr-section-hint">可选 · 补充局部或风格细节</span>
                    </div>
                    <textarea
                      className="fr-textarea"
                      rows={3}
                      value={customPrompt}
                      disabled={submitting}
                      onChange={(e) => setCustomPrompt(e.target.value)}
                      placeholder="例如：保留原有冷白皮和眉形，增强鼻翼两侧自然毛孔与轻微红血丝，嘴唇增加微干自然唇纹，保持中性棚拍光线…"
                    />
                  </div>
                </>
              ) : (
                <>
                  {/* P1 局部涂抹指引 */}
                  <div className="fr-section">
                    <div className="fr-section-head">
                      <span className="fr-section-title">局部涂抹蒙版</span>
                      <span className="fr-section-hint">仅重绘涂抹区域，其余严格保持原图</span>
                    </div>
                    <div className="fr-inpaint-guide">
                      <span className="fr-inpaint-status">
                        <span className={`fr-inpaint-dot${hasStrokes ? ' is-ready' : ''}`} />
                        {hasStrokes
                          ? `已涂抹 ${strokes.length} 笔（导出为同比例黑白蒙版）`
                          : '尚未涂抹 · 请在左侧原图上用画笔标出需要修改的部位'}
                      </span>
                      <span>
                        支持鼠标与触控笔涂抹，可使用顶部工具栏切换橡皮擦、调整画笔大小，或按 Ctrl/Cmd+Z 撤销。
                      </span>
                    </div>
                  </div>

                  {/* 局部修改指令 */}
                  <div className="fr-section">
                    <div className="fr-section-head">
                      <span className="fr-section-title">局部修改指令</span>
                      <span className="fr-section-hint">
                        {hasMakeupConfig ? '可选 · 已选择下方妆容参数' : '必填 · 或在下方选择妆容参数'}
                      </span>
                    </div>
                    <textarea
                      className="fr-textarea"
                      rows={4}
                      value={customPrompt}
                      disabled={submitting}
                      onChange={(e) => setCustomPrompt(e.target.value)}
                      placeholder="例如：左脸颊加一道浅疤、嘴唇改为复古正红丝绒哑光、眉心添加朱红花钿…"
                    />
                    <div className="fr-chips">
                      {INPAINT_PROMPT_EXAMPLES.map((example) => (
                        <button
                          key={example}
                          type="button"
                          className="fr-chip"
                          disabled={submitting}
                          onClick={() =>
                            setCustomPrompt((prev) =>
                              prev.trim() ? `${prev.trim()}，${example}` : example,
                            )
                          }
                        >
                          + {example}
                        </button>
                      ))}
                    </div>
                  </div>

                  {/* 局部涂抹同样可复用结构化妆容精调与参考妆容图 */}
                  {renderMakeupSection()}

                  {/* 身份锁定强度（局部模式同样支持控制融合度） */}
                  <div className="fr-section">
                    <div className="fr-section-head">
                      <span className="fr-section-title">周边融合与身份锁定</span>
                      <span className="fr-section-hint">建议保持强锁定以无缝过渡</span>
                    </div>
                    <div className="fr-slider-box">
                      <div className="fr-slider-top">
                        <span className="fr-slider-tier">{tier.label}</span>
                        <span className="fr-slider-val">{identityLock} / 100</span>
                      </div>
                      <input
                        type="range"
                        className="fr-range"
                        min={0}
                        max={100}
                        step={5}
                        value={identityLock}
                        disabled={submitting}
                        onChange={(e) => setIdentityLock(Number(e.target.value))}
                      />
                      <span className="fr-slider-note">{tier.desc}</span>
                    </div>
                  </div>
                </>
              )}

              {error ? (
                <div className="fr-error-box" role="alert">
                  {error}
                </div>
              ) : null}
            </div>
          </aside>
        </div>

        {/* 底部栏 */}
        <footer className="fr-footer">
          {result ? (
            <>
              <div className="fr-apply-options">
                <label className="fr-checkbox">
                  <input
                    type="checkbox"
                    checked={writeBackTraits}
                    disabled={submitting}
                    onChange={(e) => setWriteBackTraits(e.target.checked)}
                  />
                  <span>将本次真实特征回写到角色描述</span>
                </label>
                <label className="fr-checkbox">
                  <input
                    type="checkbox"
                    checked={regenerateViews}
                    disabled={submitting}
                    onChange={(e) => setRegenerateViews(e.target.checked)}
                  />
                  <span>基于新脸重新生成角色四视图</span>
                  <span className="fr-checkbox-sub">（应用后自动触发）</span>
                </label>
              </div>
              <div className="fr-footer-actions">
                <button
                  type="button"
                  className="fr-btn"
                  disabled={submitting}
                  onClick={() => {
                    setResult(null)
                    setError('')
                  }}
                >
                  继续微调
                </button>
                <button
                  type="button"
                  className="fr-btn"
                  disabled={submitting}
                  onClick={() => void handleGenerate()}
                >
                  重新生成
                </button>
                <button
                  type="button"
                  className="fr-btn is-primary"
                  disabled={submitting}
                  onClick={handleApplyResult}
                >
                  应用为角色主图
                </button>
              </div>
            </>
          ) : (
            <>
              <span className="fr-footer-note">
                {mode === 'global'
                  ? '提示：应用后会自动保留原图到本次会话历史，可随时一键撤回。'
                  : '提示：提交时将自动导出与原图同比例的黑白蒙版进行局部精修。'}
              </span>
              <div className="fr-footer-actions">
                <button
                  type="button"
                  className="fr-btn"
                  disabled={submitting}
                  onClick={onClose}
                >
                  取消
                </button>
                <button
                  type="button"
                  className="fr-btn is-primary"
                  disabled={submitting}
                  onClick={() => void handleGenerate()}
                >
                  {submitting
                    ? `生成中（${elapsedSec}s）…`
                    : `${mode === 'inpaint' ? '生成局部重绘' : '生成真实感微调'}（${resolution} · ${refinePriceEst.label}）`}
                </button>
              </div>
            </>
          )}
        </footer>
      </div>
    </div>,
    document.body,
  )
}
