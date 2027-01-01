import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Box, ChevronDown, ChevronUp, Eye, Film, Flame, Layers, Mic, MoreHorizontal, Mountain, Music2, Package, ScanEye, Shirt, Sparkles, Swords, Users, Wand2 } from 'lucide-react'
import './assetsBoardPolish.css'
import {
  generateImage,
  getProject,
  patchProject,
  type AppSettings,
  type DesignKind,
  type DesignSheet,
  type DesignSubtype,
  type ProjectAsset,
  type ProjectData,
} from './api'
import { designRatio } from './designExtract'
import { SkillSelect, SKILL_STORAGE_KEYS, readStoredSkillId, writeStoredSkillId } from './SkillSelect'
import { AssetGenConfigBar } from './assets/AssetGenConfigBar'
import { PromptPolishButton } from './assets/PromptPolishButton'
import { ImageTakesPills, appendImageTake } from './assets/ImageTakesPills'
import { composeSkillPrompt } from './skills/api'
import {
  buildDesignViewPrompt,
  DESIGN_SUBTYPE_SPECS,
  designSubtypeSpec,
  designViewRatio,
  resolveDesignSubtype,
  subtypesForKind,
} from './designViews'
import { CapModelSelect, readStoredModelKey, writeStoredModelKey } from './ModelSelect'
import { IMAGE_CAPS, isRunnableModel, modelHasCap } from './modelCaps'
import { CharacterImageCropModal } from './CharacterImageCropModal'
import type { MaterialCropPlan } from './imageMaterialCrop'
import {
  materialUploadGateFromFile,
  materialUploadGateFromUrl,
  releaseMaterialCropPlan,
} from './materialImageGate'
import { ACCEPT_ATTR, uploadImageFile } from './mediaUpload'
import CameraLexiconBrowser from './CameraLexiconBrowser'
import { getCameraLexiconCatalog } from './cameraLexicon'
import OnlineStockList from './stock/OnlineStockList'
import type { StockImportResult, StockImportTarget, StockItem } from './stock/types'
import AssetVideoBoard from './AssetVideoBoard'
import WorkbenchBar from './WorkbenchBar'
import { assetMediaType } from './mediaPick'
import type { AssetKind } from './data'
import { estimateImageCreditsFromSettings, type ImageResolution, type Pricing } from './pricing'
import { ImageResolutionSelect, readStoredImageResolution, writeStoredImageResolution } from './ImageResolutionSelect'
import { endTask, startTask } from './tasks'
import { BoardListToolbar } from './BoardListToolbar'
import { BOARD_LIST_PAGE_SIZE, designListMatch, useBoardListFilter } from './boardListFilter'
import CharacterBoard, { type CharacterBoardProps } from './CharacterBoard'
import { MATERIAL_TAB_CHARACTER_KEY } from './shell/route'
import PromptLensTab from './promptLens/PromptLensTab'
import HotspotTab from './hotspot/HotspotTab'
import VoiceLibraryTab from './voices/VoiceLibraryTab'
import MusicSfxStudio from './music/MusicSfxStudio'
import DepthCapturePanel, { type DepthCaptureProjectVideo } from './assets/DepthCapturePanel'
import VfxStuntsPanel from './assets/VfxStuntsPanel'
import ActionMartialPanel from './assets/ActionMartialPanel'
import CostumeAssetsPanel from './assets/CostumeAssetsPanel'
import { AssetRefineModal, type AssetRefineApplyPayload } from './assetRefine'

type AssetRefineHistoryEntry = {
  previousImage?: string
  previousCandidates?: string[]
  previousActiveIdx?: number
  previousSummaryCn: string
  appliedImage: string
  summaryNotes?: string
  appliedAt: number
}

const MAX_ASSET_REFINE_HISTORY = 10

function mergeAssetRefineSummary(prevSummaryCn: string, summaryNotes: string): string {
  const clean = summaryNotes.trim()
  if (!clean) return prevSummaryCn
  if (prevSummaryCn.includes(clean)) return prevSummaryCn
  const base = prevSummaryCn.trim().replace(/[。；;，,]+$/, '')
  return base ? `${base}；标注精修：${clean}` : clean
}

const LazyMaterial3dStudio = lazy(() => import('./material3d/Material3dStudio'))

type MaterialTab =
  | DesignKind
  | 'costume'
  | 'vfx'
  | 'action'
  | 'video'
  | 'character'
  | 'studio3d'
  | 'prompt-lens'
  | 'hotspot'
  | 'voices'
  | 'music'
  | 'depth'

function readInitialMaterialTab(): MaterialTab {
  try {
    if (sessionStorage.getItem(MATERIAL_TAB_CHARACTER_KEY) === 'character') {
      sessionStorage.removeItem(MATERIAL_TAB_CHARACTER_KEY)
      return 'character'
    }
  } catch {
    /* 忽略 */
  }
  return 'character'
}

type Props = {
  projectName: string
  settings: AppSettings | null
  imageModelKey?: string
  onPickImageModel: (key: string) => void
  /** 已在当前项目画布上的设定 id */
  onCanvasDesignIds: Set<string>
  onPush: (designs: DesignSheet[]) => void
  /** 将设定卡的某个补充视图发送到画布 */
  onPushView?: (design: DesignSheet, viewKey: string, viewLabel: string, url: string) => void
  /** 在线素材导入后直接建一张画布素材卡 */
  onAddAssetCard?: (input: { title: string; kind: string; url: string }) => void
  toast: (m: string) => void
  price?: Pricing
  /** 服务端报告的缺失图片引用 */
  missing: Set<string>
  /** <img> 加载失败时补记缺失 */
  onImageMissing: (ref: string) => void
  /** 侧栏「素材」徽标：设定卡条数 */
  projectAspect?: string
  onDesignCountChange?: (count: number) => void
  /** 外部直达指定素材库子标签（如画布视频卡直达 depth 深度/DWPose 捕捉） */
  initialTab?: MaterialTab | null
  onConsumedInitialTab?: () => void
} & Omit<
  CharacterBoardProps,
  'embedded' | 'settings' | 'projectName' | 'price' | 'toast' | 'missing' | 'onImageMissing'
>

/** 非设定类 tab（video / studio3d / prompt-lens / hotspot / voices）不走设定卡列表，
 *  但列表工具栏与空态文案在这里共用一份索引。给个兜底文案，避免索引越界。 */
const KIND_LABEL: Record<DesignKind, string> = {
  scene: '场景',
  prop: '道具',
}

/** 设定卡列表只对 scene/prop 有意义；其它 tab 落到这里时用中性文案 */
function kindLabel(tab: MaterialTab): string {
  return tab === 'scene' || tab === 'prop' ? KIND_LABEL[tab] : '素材'
}

/**
 * 素材设定板：先拆场景/关键道具，生成可复用设定图，再按单卡或批量发布到画布。
 * 设定卡存 project.designs；画布上的 asset 卡只是发布后的视图。
 */
export default function AssetBoard({
  projectName,
  settings,
  imageModelKey,
  onPickImageModel,
  onCanvasDesignIds,
  onPush,
  onPushView,
  onAddAssetCard,
  toast,
  price,
  missing,
  onImageMissing,
  onDesignCountChange,
  initialTab,
  onConsumedInitialTab,
  ...characterProps
}: Props) {
  const [project, setProject] = useState<ProjectData | null>(null)
  const [designs, setDesigns] = useState<DesignSheet[]>([])
  const [tab, setTab] = useState<MaterialTab>(() => initialTab || readInitialMaterialTab())
  useEffect(() => {
    if (!initialTab) return
    setTab(initialTab)
    onConsumedInitialTab?.()
  }, [initialTab, onConsumedInitialTab])
  const [designRes, setDesignResState] = useState<ImageResolution>(() =>
    readStoredImageResolution('storyboard-asset-design-res', '1K'),
  )
  const setDesignRes = useCallback((v: ImageResolution) => {
    setDesignResState(v)
    writeStoredImageResolution('storyboard-asset-design-res', v)
  }, [])
  const [charViewRes, setCharViewResState] = useState<ImageResolution>(() =>
    readStoredImageResolution('storyboard-char-view-res', '1K'),
  )
  const setCharViewRes = useCallback((v: ImageResolution) => {
    setCharViewResState(v)
    writeStoredImageResolution('storyboard-char-view-res', v)
  }, [])
  const [charSkillId, setCharSkillIdState] = useState<string>(() =>
    readStoredSkillId(SKILL_STORAGE_KEYS.character, ''),
  )
  const setCharSkillId = useCallback((v: string) => {
    setCharSkillIdState(v)
    writeStoredSkillId(SKILL_STORAGE_KEYS.character, v)
  }, [])
  const [sceneSkillId, setSceneSkillIdState] = useState<string>(() =>
    readStoredSkillId(SKILL_STORAGE_KEYS.scene, ''),
  )
  const setSceneSkillId = useCallback((v: string) => {
    setSceneSkillIdState(v)
    writeStoredSkillId(SKILL_STORAGE_KEYS.scene, v)
  }, [])
  const [propSkillId, setPropSkillIdState] = useState<string>(() =>
    readStoredSkillId(SKILL_STORAGE_KEYS.prop, ''),
  )
  const setPropSkillId = useCallback((v: string) => {
    setPropSkillIdState(v)
    writeStoredSkillId(SKILL_STORAGE_KEYS.prop, v)
  }, [])
  const [charSkillModelKey, setCharSkillModelKeyState] = useState<string>(() =>
    readStoredModelKey('storyboard-skill-text-model-character'),
  )
  const setCharSkillModelKey = useCallback((v: string) => {
    setCharSkillModelKeyState(v)
    writeStoredModelKey('storyboard-skill-text-model-character', v)
  }, [])
  const [sceneSkillModelKey, setSceneSkillModelKeyState] = useState<string>(() =>
    readStoredModelKey('storyboard-skill-text-model-scene'),
  )
  const setSceneSkillModelKey = useCallback((v: string) => {
    setSceneSkillModelKeyState(v)
    writeStoredModelKey('storyboard-skill-text-model-scene', v)
  }, [])
  const [propSkillModelKey, setPropSkillModelKeyState] = useState<string>(() =>
    readStoredModelKey('storyboard-skill-text-model-prop'),
  )
  const setPropSkillModelKey = useCallback((v: string) => {
    setPropSkillModelKeyState(v)
    writeStoredModelKey('storyboard-skill-text-model-prop', v)
  }, [])
  const [polishing, setPolishing] = useState<Record<string, boolean>>({})
  const [composedPrompts, setComposedPrompts] = useState<Record<string, string>>({})
  const { characters } = characterProps
  const [lexiconOpen, setLexiconOpen] = useState(false)
  const [loading, setLoading] = useState(false)
  const [vfxCount, setVfxCount] = useState<number | null>(null)
  const [actionCount, setActionCount] = useState<number | null>(null)
  const [costumeCount, setCostumeCount] = useState<number | null>(null)
  const [stockOpen, setStockOpen] = useState(false)
  const [videoAddOpen, setVideoAddOpen] = useState(false)
  useEffect(() => {
    if (tab !== 'video') setVideoAddOpen(false)
  }, [tab])
  const [ready, setReady] = useState('')
  const [running, setRunning] = useState<Record<string, boolean>>({})
  const [viewRunning, setViewRunning] = useState<Record<string, boolean>>({})
  const [errors, setErrors] = useState<Record<string, string>>({})
  const [cropPending, setCropPending] = useState<{
    designId: string
    plan: MaterialCropPlan
    pendingUrls?: string[]
    candIdx?: number
  } | null>(null)
  const [cropBusy, setCropBusy] = useState(false)
  const [refineDesignId, setRefineDesignId] = useState<string | null>(null)
  const [refineHistory, setRefineHistory] = useState<Record<string, AssetRefineHistoryEntry[]>>({})
  const [batchMenuOpen, setBatchMenuOpen] = useState(false)
  const [batchMenuPos, setBatchMenuPos] = useState<{ top: number; right: number; maxHeight: number } | null>(null)
  const batchMenuRef = useRef<HTMLDivElement>(null)
  const batchMenuPopRef = useRef<HTMLDivElement>(null)
  const designsRef = useRef(designs)
  const savedSigRef = useRef('')
  const epochRef = useRef(0)
  /** 空板起始提示：本次会话关掉就不再出现 */
  const [tipOpen, setTipOpen] = useState(true)

  const updateBatchMenuPos = useCallback(() => {
    const anchor = batchMenuRef.current
    if (!anchor) return
    const rect = anchor.getBoundingClientRect()
    const margin = 8
    const gap = 4
    const menuWidth = batchMenuPopRef.current?.offsetWidth || 168
    const right = Math.max(margin, Math.min(window.innerWidth - rect.right, window.innerWidth - menuWidth - margin))
    const top = Math.max(margin, Math.min(rect.bottom + gap, window.innerHeight - margin - 80))
    const maxHeight = Math.max(120, window.innerHeight - top - margin)
    setBatchMenuPos({ top, right, maxHeight })
  }, [])

  useLayoutEffect(() => {
    if (!batchMenuOpen) {
      setBatchMenuPos(null)
      return
    }
    updateBatchMenuPos()
  }, [batchMenuOpen, updateBatchMenuPos])

  useEffect(() => {
    if (!batchMenuOpen) return
    const onDocDown = (e: MouseEvent) => {
      const target = e.target as Node
      if (
        batchMenuRef.current &&
        !batchMenuRef.current.contains(target) &&
        (!batchMenuPopRef.current || !batchMenuPopRef.current.contains(target))
      ) {
        setBatchMenuOpen(false)
      }
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation()
        setBatchMenuOpen(false)
      }
    }
    const onViewportChange = () => updateBatchMenuPos()
    document.addEventListener('mousedown', onDocDown, true)
    document.addEventListener('keydown', onKeyDown, true)
    window.addEventListener('resize', onViewportChange)
    window.addEventListener('scroll', onViewportChange, true)
    return () => {
      document.removeEventListener('mousedown', onDocDown, true)
      document.removeEventListener('keydown', onKeyDown, true)
      window.removeEventListener('resize', onViewportChange)
      window.removeEventListener('scroll', onViewportChange, true)
    }
  }, [batchMenuOpen, updateBatchMenuPos])
  useEffect(() => {
    designsRef.current = designs
  }, [designs])

  useEffect(() => {
    if (ready === projectName) onDesignCountChange?.(designs.length)
  }, [designs.length, ready, projectName, onDesignCountChange])

  useEffect(() => {
    const epoch = ++epochRef.current
    let alive = true
    setReady('')
    setProject(null)
    setDesigns([])
    setErrors({})
    setRefineDesignId(null)
    setRefineHistory({})
    if (!projectName) {
      setLoading(false)
      return () => {
        alive = false
      }
    }
    setLoading(true)
    getProject(projectName)
      .then((p) => {
        if (!alive || epoch !== epochRef.current) return
        const ds = (p.designs ?? []) as DesignSheet[]
        setProject(p)
        setDesigns(ds)
        savedSigRef.current = JSON.stringify(ds)
        setReady(projectName)
        setLoading(false)
      })
      .catch((e) => {
        if (!alive || epoch !== epochRef.current) return
        setLoading(false)
        setReady('')
        toast((e as Error).message || '读取素材设定失败')
      })
    return () => {
      alive = false
    }
    // 项目切换才重载；toast 是 App 的短提示函数，不参与依赖
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectName])

  // 编辑防抖回写；提取/生成会通过 savedSigRef 避免首屏空写
  useEffect(() => {
    if (!projectName || ready !== projectName) return
    const sig = JSON.stringify(designs)
    if (sig === savedSigRef.current) return
    const epochAtSchedule = epochRef.current
    const projectAtSchedule = projectName
    const t = window.setTimeout(() => {
      if (epochRef.current !== epochAtSchedule || projectName !== projectAtSchedule) return
      savedSigRef.current = sig
      patchProject(projectAtSchedule, { designs }).catch((e) => {
        toast((e as Error).message || '保存素材设定失败')
      })
    }, 900)
    return () => window.clearTimeout(t)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [designs, projectName, ready])

  const updateDesign = useCallback((id: string, p: Partial<DesignSheet>) => {
    setDesigns((ds) => ds.map((d) => (d.id === id ? { ...d, ...p } : d)))
  }, [])

  /** 手工新建一张设定卡：只有名称与类型，其余为空，与拆解得到的卡完全等价 */
  const addDesign = useCallback(
    (kind: DesignKind) => {
      const base = KIND_LABEL[kind]
      let i = 1
      const names = new Set(designsRef.current.map((d) => d.name))
      while (names.has(`新${base}${i}`)) i += 1
      const name = `新${base}${i}`
      const sheet: DesignSheet = {
        id: `design-manual-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        kind,
        name,
        refs: [],
        summaryCn: '',
        promptEn: '',
        keywords: [],
      }
      const dupName = designsRef.current.find(
        (d) => d.kind === kind && d.name.trim().toLowerCase() === name.trim().toLowerCase(),
      )
      if (dupName) toast(`已存在同名${base}卡，后续拆解会合并到同一张`)
      const next = [...designsRef.current, sheet]
      designsRef.current = next
      setDesigns(next)
      setTab(kind)
      toast(`已新建${base}卡：补英文锚点或上传图片后即可使用`)
    },
    [toast],
  )

  const removeDesign = useCallback(
    (d: DesignSheet) => {
      if (!window.confirm(`删除${KIND_LABEL[d.kind]}「${d.name}」？画布上已发布的素材卡不会自动删除。`)) return
      setDesigns((ds) => ds.filter((x) => x.id !== d.id))
    },
    [],
  )

  const generate = async (d: DesignSheet) => {
    if (!d.promptEn.trim()) {
      setErrors((x) => ({ ...x, [d.id]: '先补英文锚点（promptEn）再生成' }))
      return
    }
    // 生图族：图像与三视图是同一个能力，用谓词判断，避免选得到却在生成前被拦
    const imageModels = (settings?.models ?? []).filter(
      (m) => modelHasCap(m, 'image') && isRunnableModel(m),
    )
    if (imageModels.length === 0) {
      setErrors((x) => ({ ...x, [d.id]: '设置页还没有可用的生图模型' }))
      return
    }
    setErrors((x) => {
      const next = { ...x }
      delete next[d.id]
      return next
    })
    if (!projectName) {
      setErrors((x) => ({ ...x, [d.id]: '先选择项目再生成设定图' }))
      return
    }
    setRunning((x) => ({ ...x, [d.id]: true }))
    const tid = startTask('image', `设定图 ${d.name}`, {
      cost: estimateImageCreditsFromSettings(settings, 2, {
        modelKey: imageModelKey,
        cap: 'image',
        resolution: designRes,
        fallbackPricing: price,
      }).credits,
    })
    try {
      const activeSkillId = d.kind === 'scene' ? sceneSkillId : propSkillId
      const activeSkillModelKey = d.kind === 'scene' ? sceneSkillModelKey : propSkillModelKey
      let finalPrompt = d.promptEn.trim()
      if (activeSkillId) {
        const composed = await composeSkillPrompt({
          skillId: activeSkillId,
          kind: d.kind,
          prompt: finalPrompt,
          context: [d.name, d.summaryCn, project?.style ? `画风：${project.style}` : '']
            .filter(Boolean)
            .join('；') || undefined,
          modelKey: activeSkillModelKey || undefined,
          referenceImageUrl: d.image && !missing.has(d.image) ? d.image : undefined,
        })
        finalPrompt = composed.prompt
        setComposedPrompts((x) => ({ ...x, [d.id]: finalPrompt }))
      } else {
        setComposedPrompts((x) => {
          if (!(d.id in x)) return x
          const next = { ...x }
          delete next[d.id]
          return next
        })
      }
      const res = await generateImage({
        prompt: finalPrompt,
        ratio: designRatio(d),
        resolution: designRes,
        n: 2,
        cap: 'image',
        modelKey: imageModelKey,
        project: projectName,
      })
      const urls = res.urls?.length ? res.urls : [res.url]
      const gate = await materialUploadGateFromUrl(urls[0], 'design-gen')
      if (gate.mode === 'crop') {
        setCropPending({ designId: d.id, plan: gate.plan, pendingUrls: urls })
        endTask(tid)
        return
      }
      const next = designsRef.current.map((x) =>
        x.id === d.id
          ? {
              ...x,
              candidates: urls,
              activeIdx: 0,
              image: urls[0],
              imageTakes: appendImageTake(x.image, x.imageTakes, urls[0]),
            }
          : x,
      )
      designsRef.current = next
      setDesigns(next)
      const sig = JSON.stringify(next)
      patchProject(projectName, { designs: next })
        .then(() => {
          savedSigRef.current = sig
        })
        .catch((e) => toast((e as Error).message || '保存设定图失败'))
      endTask(tid)
    } catch (e) {
      const msg = (e as Error).message || '生成设定图失败'
      setErrors((x) => ({ ...x, [d.id]: msg }))
      endTask(tid, msg)
    } finally {
      setRunning((x) => {
        const next = { ...x }
        delete next[d.id]
        return next
      })
    }
  }

  const polishDesignWithSkill = async (d: DesignSheet) => {
    const activeSkillId = d.kind === 'scene' ? sceneSkillId : propSkillId
    const activeSkillModelKey = d.kind === 'scene' ? sceneSkillModelKey : propSkillModelKey
    if (!activeSkillId) return
    const basePrompt = d.promptEn.trim() || d.summaryCn.trim() || d.name
    if (!basePrompt) {
      setErrors((x) => ({ ...x, [d.id]: '先填中文摘要或英文锚点再润色' }))
      return
    }
    setErrors((x) => {
      const next = { ...x }
      delete next[d.id]
      return next
    })
    setPolishing((x) => ({ ...x, [d.id]: true }))
    try {
      const composed = await composeSkillPrompt({
        skillId: activeSkillId,
        kind: d.kind,
        prompt: basePrompt,
        context: [d.name, d.summaryCn, project?.style ? `画风：${project.style}` : '']
          .filter(Boolean)
          .join('；') || undefined,
        modelKey: activeSkillModelKey || undefined,
        referenceImageUrl: d.image && !missing.has(d.image) ? d.image : undefined,
      })
      setComposedPrompts((x) => ({ ...x, [d.id]: composed.prompt }))
      updateDesign(d.id, { promptEn: composed.prompt })
      toast(`已按技能「${activeSkillId}」润色并回填英文锚点`)
    } catch (e) {
      const msg = (e as Error).message || '技能润色失败'
      setErrors((x) => ({ ...x, [d.id]: msg }))
    } finally {
      setPolishing((x) => {
        const next = { ...x }
        delete next[d.id]
        return next
      })
    }
  }

  const generateView = async (d: DesignSheet, viewKey: string) => {
    const spec = designSubtypeSpec(d)
    const vdef = spec.views.find((v) => v.key === viewKey)
    if (!vdef) return
    if (!d.image || missing.has(d.image)) {
      setErrors((x) => ({ ...x, [d.id]: '先生成或上传主视图，再以主视图为锚点生成补充视图' }))
      return
    }
    if (!d.promptEn.trim()) {
      setErrors((x) => ({ ...x, [d.id]: '先补英文锚点（promptEn）再生成补充视图' }))
      return
    }
    const imageModels = (settings?.models ?? []).filter(
      (m) => modelHasCap(m, 'image') && isRunnableModel(m),
    )
    if (imageModels.length === 0) {
      setErrors((x) => ({ ...x, [d.id]: '设置页还没有可用的生图模型' }))
      return
    }
    if (!projectName) {
      setErrors((x) => ({ ...x, [d.id]: '先选择项目再生成补充视图' }))
      return
    }
    const runKey = `${d.id}:${viewKey}`
    setErrors((x) => {
      const next = { ...x }
      delete next[d.id]
      return next
    })
    setViewRunning((x) => ({ ...x, [runKey]: true }))
    const tid = startTask('image', `${d.name} · ${vdef.label}`, {
      cost: estimateImageCreditsFromSettings(settings, 1, {
        modelKey: imageModelKey,
        cap: 'image',
        resolution: designRes,
        fallbackPricing: price,
      }).credits,
    })
    try {
      const res = await generateImage({
        prompt: buildDesignViewPrompt(d, viewKey, project?.style),
        ratio: designViewRatio(d, viewKey),
        resolution: designRes,
        n: 1,
        cap: 'image',
        modelKey: imageModelKey,
        project: projectName,
        refImage: d.image,
      })
      const urls = res.urls?.length ? res.urls : [res.url]
      const next = designsRef.current.map((x) => {
        if (x.id !== d.id) return x
        return {
          ...x,
          views: {
            ...(x.views ?? {}),
            [viewKey]: { image: urls[0], candidates: urls, activeIdx: 0 },
          },
        }
      })
      designsRef.current = next
      setDesigns(next)
      const sig = JSON.stringify(next)
      patchProject(projectName, { designs: next })
        .then(() => {
          savedSigRef.current = sig
        })
        .catch((e) => toast((e as Error).message || '保存补充视图失败'))
      endTask(tid)
    } catch (e) {
      const msg = (e as Error).message || `生成${vdef.label}失败`
      setErrors((x) => ({ ...x, [d.id]: msg }))
      endTask(tid, msg)
    } finally {
      setViewRunning((x) => {
        const next = { ...x }
        delete next[runKey]
        return next
      })
    }
  }

  const generateAllViews = async (d: DesignSheet) => {
    const spec = designSubtypeSpec(d)
    for (const v of spec.views) {
      const latest = designsRef.current.find((x) => x.id === d.id) ?? d
      await generateView(latest, v.key)
    }
  }

  const uploadDesignViewImage = async (d: DesignSheet, viewKey: string, file: File) => {
    if (!projectName) {
      toast('先选择项目再上传补充视图')
      return
    }
    const runKey = `${d.id}:${viewKey}`
    setViewRunning((x) => ({ ...x, [runKey]: true }))
    try {
      const url = await uploadImageFile(file, { project: projectName, prefix: `design-${d.kind}-${viewKey}` })
      const next = designsRef.current.map((x) => {
        if (x.id !== d.id) return x
        const prevSlot = x.views?.[viewKey]
        const prevCands = prevSlot?.candidates ?? (prevSlot?.image ? [prevSlot.image] : [])
        const cands = [url, ...prevCands.filter((u) => u !== url)]
        return {
          ...x,
          views: {
            ...(x.views ?? {}),
            [viewKey]: { image: url, candidates: cands, activeIdx: 0 },
          },
        }
      })
      designsRef.current = next
      setDesigns(next)
      const sig = JSON.stringify(next)
      await patchProject(projectName, { designs: next })
      savedSigRef.current = sig
      toast('已上传补充视图')
    } catch (e) {
      toast((e as Error).message || '上传补充视图失败')
    } finally {
      setViewRunning((x) => {
        const next = { ...x }
        delete next[runKey]
        return next
      })
    }
  }

  const chooseCandidate = async (d: DesignSheet, idx: number) => {
    const url = d.candidates?.[idx]
    if (!url) return
    const gate = await materialUploadGateFromUrl(url, 'design-cand')
    if (gate.mode === 'crop') {
      setCropPending({ designId: d.id, plan: gate.plan, candIdx: idx })
      return
    }
    updateDesign(d.id, { activeIdx: idx, image: url })
  }

  /**
   * 上传设定图：立即成为当前图，并入候选列表。
   * 不依赖英文锚点 —— 手上已经有参考图的人不该被迫先生成一张。
   * 只有保存成功才写状态；失败时卡片保持原样，不留空图占位。
   */
  const finishDesignUpload = async (d: DesignSheet, file: File) => {
    if (!projectName) {
      setErrors((x) => ({ ...x, [d.id]: '先选择项目再上传图片' }))
      return
    }
    setErrors((x) => {
      const next = { ...x }
      delete next[d.id]
      return next
    })
    try {
      const url = await uploadImageFile(file, { project: projectName, prefix: `design-${d.kind}` })
      const prev = designsRef.current.find((x) => x.id === d.id)
      if (!prev) return
      // 生成图仍留在候选里可切回；上传图并入末尾并成为当前图
      const candidates = [...new Set([...(prev.candidates ?? []), url])]
      const next = designsRef.current.map((x) =>
        x.id === d.id ? { ...x, candidates, activeIdx: candidates.indexOf(url), image: url } : x,
      )
      designsRef.current = next
      setDesigns(next)
      const sig = JSON.stringify(next)
      patchProject(projectName, { designs: next })
        .then(() => {
          savedSigRef.current = sig
        })
        .catch((e) => {
          setErrors((x) => ({ ...x, [d.id]: (e as Error).message || '保存设定图失败' }))
        })
      toast(`已上传${KIND_LABEL[d.kind]}图：${d.name}`)
    } catch (e) {
      setErrors((x) => ({ ...x, [d.id]: (e as Error).message || '上传失败' }))
    }
  }

  const uploadDesignImage = async (d: DesignSheet, file: File) => {
    const gate = await materialUploadGateFromFile(file)
    if (!gate.ok) {
      setErrors((x) => ({ ...x, [d.id]: gate.reason }))
      return
    }
    if (gate.mode === 'crop') {
      setCropPending({ designId: d.id, plan: gate.plan })
      return
    }
    await finishDesignUpload(d, gate.file)
  }

  const persistDesignImageUrl = (designId: string, url: string, candidates: string[], activeIdx: number) => {
    const next = designsRef.current.map((x) =>
      x.id === designId ? { ...x, candidates, activeIdx, image: url } : x,
    )
    designsRef.current = next
    setDesigns(next)
    const sig = JSON.stringify(next)
    patchProject(projectName, { designs: next })
      .then(() => {
        savedSigRef.current = sig
      })
      .catch((e) => toast((e as Error).message || '保存设定图失败'))
  }

  const confirmDesignCrop = async () => {
    if (!cropPending || !projectName) return
    const { designId, plan, pendingUrls, candIdx } = cropPending
    const d = designsRef.current.find((x) => x.id === designId)
    if (!d) return
    setCropBusy(true)
    try {
      const file = plan.croppedFile
      const url = await uploadImageFile(file, { project: projectName, prefix: `design-${d.kind}` })
      if (pendingUrls) {
        persistDesignImageUrl(designId, url, [url, ...pendingUrls.slice(1)], 0)
        toast(`已裁切并保存${KIND_LABEL[d.kind]}图：${d.name}`)
      } else if (candIdx !== undefined) {
        const prev = [...(d.candidates ?? [])]
        if (candIdx >= 0 && candIdx < prev.length) prev[candIdx] = url
        persistDesignImageUrl(designId, url, prev, candIdx)
      } else {
        await finishDesignUpload(d, file)
      }
      releaseMaterialCropPlan(plan)
      setCropPending(null)
    } catch (e) {
      setErrors((x) => ({ ...x, [designId]: (e as Error).message || '裁切上传失败' }))
    } finally {
      setCropBusy(false)
    }
  }

  const pushOne = (d: DesignSheet) => {
    if (!d.image) {
      toast('先生成或上传这张设定图，再加入画布')
      return
    }
    if (missing.has(d.image)) {
      toast('这张设定图的文件缺失，请先重新生成')
      return
    }
    onPush([d])
  }

  const pushAll = () => {
    if (designs.length === 0) {
      toast('还没有场景/道具设定，先拆解')
      return
    }
    // 无图/缺图的卡片交给 App 统一跳过并报告，保留「跳过 N 张」的计数
    onPush(designs)
  }

  const refineTarget = useMemo(
    () => (refineDesignId ? designs.find((d) => d.id === refineDesignId) ?? null : null),
    [designs, refineDesignId],
  )
  const refineSourceUrl = useMemo(() => {
    if (!refineTarget?.image || missing.has(refineTarget.image)) return ''
    return refineTarget.image
  }, [refineTarget, missing])

  const handleApplyAssetRefine = useCallback(
    (payload: AssetRefineApplyPayload) => {
      if (!refineTarget) return
      const target = refineTarget
      const entry: AssetRefineHistoryEntry = {
        previousImage: target.image,
        previousCandidates: target.candidates ? [...target.candidates] : undefined,
        previousActiveIdx: target.activeIdx,
        previousSummaryCn: target.summaryCn,
        appliedImage: payload.imageUrl,
        summaryNotes: payload.summaryNotes,
        appliedAt: Date.now(),
      }
      setRefineHistory((prev) => {
        const existing = prev[target.id] ?? []
        return {
          ...prev,
          [target.id]: [...existing.slice(-(MAX_ASSET_REFINE_HISTORY - 1)), entry],
        }
      })

      const prevCandidates = [
        ...(target.image ? [target.image] : []),
        ...(target.candidates ?? []),
      ].filter((u, idx, arr) => Boolean(u) && u !== payload.imageUrl && arr.indexOf(u) === idx)

      const nextSummaryCn =
        payload.writeBackSummary && payload.summaryNotes.trim()
          ? mergeAssetRefineSummary(target.summaryCn, payload.summaryNotes)
          : target.summaryCn

      const next = designsRef.current.map((x) =>
        x.id === target.id
          ? {
              ...x,
              image: payload.imageUrl,
              candidates: [payload.imageUrl, ...prevCandidates],
              activeIdx: 0,
              summaryCn: nextSummaryCn,
            }
          : x,
      )
      designsRef.current = next
      setDesigns(next)
      setRefineDesignId(null)
      if (projectName) {
        const sig = JSON.stringify(next)
        patchProject(projectName, { designs: next })
          .then(() => {
            savedSigRef.current = sig
          })
          .catch((e) => toast((e as Error).message || '保存标注精修结果失败'))
      }
      toast(`已应用「${target.name}」标注精修结果，可随时在卡片一键撤回`)
    },
    [refineTarget, projectName, toast],
  )

  const handleUndoAssetRefine = useCallback(
    (d: DesignSheet) => {
      const stack = refineHistory[d.id]
      if (!stack || stack.length === 0) return
      const last = stack[stack.length - 1]
      const next = designsRef.current.map((x) =>
        x.id === d.id
          ? {
              ...x,
              image: last.previousImage,
              candidates: last.previousCandidates,
              activeIdx: last.previousActiveIdx,
              summaryCn: last.previousSummaryCn,
            }
          : x,
      )
      designsRef.current = next
      setDesigns(next)
      if (projectName) {
        const sig = JSON.stringify(next)
        patchProject(projectName, { designs: next })
          .then(() => {
            savedSigRef.current = sig
          })
          .catch((e) => toast((e as Error).message || '撤回精修保存失败'))
      }
      setRefineHistory((prev) => {
        const rest = (prev[d.id] ?? []).slice(0, -1)
        if (rest.length === 0) {
          const clone = { ...prev }
          delete clone[d.id]
          return clone
        }
        return { ...prev, [d.id]: rest }
      })
      toast(`已撤回「${d.name}」的上次标注精修`)
    },
    [refineHistory, projectName, toast],
  )

  /**
   * 在线素材导入落点：
   * - 素材卡：直接建卡（视频/音频只能走这里）
   * - 场景/道具：建一张没有英文锚点的设定卡，提示补锚点后再生成设定图
   */
  const onStockImported = (result: StockImportResult, item: StockItem, target: StockImportTarget) => {
    const mediaKind = item.mediaType === 'audio' ? 'audio' : item.mediaType === 'video' ? 'video' : 'image'
    if (target === 'scene' || target === 'prop') {
      if (item.mediaType !== 'image') {
        onAddAssetCard?.({ title: item.title, kind: mediaKind, url: result.url })
        return
      }
      const id = `design-stock-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`
      const sheet: DesignSheet = {
        id,
        kind: target === 'scene' ? 'scene' : 'prop',
        name: item.title || '在线素材',
        refs: [],
        summaryCn: item.author ? `来自 ${item.provider} · ${item.author}` : `来自 ${item.provider}`,
        promptEn: '',
        keywords: [],
        image: result.url,
        candidates: [result.url],
        activeIdx: 0,
      }
      const next = [...designsRef.current, sheet]
      designsRef.current = next
      setDesigns(next)
      patchProject(projectName, { designs: next }).catch(() => {})
      setTab(sheet.kind)
      toast('已作为设定卡导入，补英文锚点后即可生成设定图')
      return
    }
    onAddAssetCard?.({ title: item.title, kind: mediaKind, url: result.url })
  }

  const videoCount = useMemo(
    () =>
      (project?.assets || []).filter(
        (a) => assetMediaType(String(a.kind) as AssetKind, a.url) === 'video',
      ).length,
    [project?.assets],
  )
  const projectVideos = useMemo<DepthCaptureProjectVideo[]>(() => {
    const seen = new Set<string>()
    const list: DepthCaptureProjectVideo[] = []
    for (let i = 0; i < (project?.assets || []).length; i += 1) {
      const a = project!.assets![i]
      const url = String(a.url || '').trim()
      if (!url || seen.has(url)) continue
      if (assetMediaType(String(a.kind) as AssetKind, url) !== 'video') continue
      seen.add(url)
      list.push({
        id: `asset-${i}-${url}`,
        title: a.title?.trim() || url.split('/').pop() || '项目视频',
        url,
        source: 'asset',
        note: a.note,
      })
    }
    for (const s of project?.shots || []) {
      const url = String(s.clip || '').trim()
      if (!url || seen.has(url)) continue
      seen.add(url)
      const shotLabel = s.no ? `镜头 ${s.no}` : `镜头 ${s.id}`
      const brief = s.desc?.trim() ? ` · ${s.desc.trim().slice(0, 18)}` : ''
      list.push({
        id: `shot-${s.id}`,
        title: `${shotLabel}${brief}`,
        url,
        source: 'shot',
      })
    }
    return list
  }, [project?.assets, project?.shots])
  const [studio3dCount, setStudio3dCount] = useState(0)
  const [musicAudioCount, setMusicAudioCount] = useState<number | null>(null)
  useEffect(() => {
    setMusicAudioCount(null)
  }, [projectName])
  /**
   * 提示词案例：条数来自案例 Tab 的回报（全局库，不随项目变）。
   *
   * `null` 表示「还没读过」——Tab 是条件渲染，没打开过就不会取数。
   * 之前初始值是 0，于是徽标在打开 Tab 之前恒显示 0，而库里其实有货；
   * 未知就该显示未知，不能显示一个错的数字。
   */
  useEffect(() => {
    setStudio3dCount((project?.material3dScenes || []).length)
  }, [project?.material3dScenes])
  const shown = useMemo(
    () =>
      tab === 'costume' || tab === 'vfx' || tab === 'action' || tab === 'video' || tab === 'character' || tab === 'studio3d' ||
      tab === 'prompt-lens' || tab === 'hotspot' || tab === 'voices' || tab === 'music' || tab === 'depth'
        ? []
        : designs.filter((d) => d.kind === tab),
    [designs, tab],
  )
  const designList = useBoardListFilter(
    shown,
    designListMatch,
    BOARD_LIST_PAGE_SIZE,
    tab === 'costume' || tab === 'vfx' || tab === 'action' || tab === 'character' || tab === 'video' || tab === 'studio3d' ||
    tab === 'prompt-lens' || tab === 'hotspot' || tab === 'voices' || tab === 'music' || tab === 'depth' ? 'scene' : tab,
  )
  const sceneCount = designs.filter((d) => d.kind === 'scene').length
  const propCount = designs.filter((d) => d.kind === 'prop').length
  const withImage = designs.filter((d) => d.image && !missing.has(d.image)).length
  const canPush = Boolean(projectName && ready === projectName && withImage > 0)

  return (
    <div className="board ab-polish-board">
      <WorkbenchBar
        scope={<span className="wb-bar-title">素材</span>}
        scopeDetail={
          <span className="board-hint">
            {lexiconOpen
              ? projectName
                ? `镜头语言 · ${getCameraLexiconCatalog().count} 段预置运镜（编排见场景三维；成片见 Blender 专家）`
                : '镜头语言 · 先选择项目再导入'
              : tab === 'character'
                ? (
                    <>
                      项目级 · {characters.length} 个角色 ·{' '}
                      {characterProps.selectedShot
                        ? `当前镜头 ${characterProps.selectedShot.no}`
                        : '未选镜头（到画布选镜后可注入）'}
                    </>
                  )
              : tab === 'video'
                ? projectName
                  ? `视频库 ${videoCount} 条`
                  : '视频 · 先选择项目'
              : tab === 'studio3d'
                ? projectName
                  ? `场景三维 ${studio3dCount} 个`
                  : '场景三维 · 先选择项目'
              : tab === 'music'
                ? projectName
                  ? `音乐与音效工坊${musicAudioCount !== null ? ` · ${musicAudioCount} 条音轨` : ''}`
                  : '音乐与音效工坊 · 先选择项目'
              : tab === 'costume'
                ? projectName
                  ? `服装资产库${costumeCount !== null ? ` · ${costumeCount} 套` : ''}`
                  : '服装资产库 · 先选择项目'
              : tab === 'vfx'
                ? projectName
                  ? `特效与特技${vfxCount !== null ? ` · ${vfxCount} 条资产` : ''}`
                  : '特效与特技 · 先选择项目'
              : tab === 'action'
                ? projectName
                  ? `动作与武术${actionCount !== null ? ` · ${actionCount} 条招式` : ''}`
                  : '动作与武术 · 先选择项目'
              : tab === 'depth'
                ? projectVideos.length > 0
                  ? `深度捕捉 · ${projectVideos.length} 条项目视频可选`
                  : '深度捕捉 · 输入 MP4 生成深度动作视频'
              : projectName
                ? `场景 ${sceneCount} · 道具 ${propCount} · 项目级设定`
                : '先选择项目'}
          </span>
        }
        settings={
          lexiconOpen || tab === 'costume' || tab === 'vfx' || tab === 'action' || tab === 'video' || tab === 'studio3d' || tab === 'prompt-lens' || tab === 'hotspot' || tab === 'voices' || tab === 'music' || tab === 'depth' ? null : tab === 'character' ? (
            <AssetGenConfigBar
              settings={settings}
              imageCap="view"
              imageModelLabel="三视图模型"
              imageModelKey={characterProps.viewModel}
              onPickImageModel={characterProps.onPickViewModel}
              resolution={charViewRes}
              onResolutionChange={setCharViewRes}
              resolutionStorageKey="storyboard-char-view-res"
              fallbackPricing={price}
              skillKind="character"
              skillId={charSkillId}
              onSkillChange={setCharSkillId}
              skillStorageKey={SKILL_STORAGE_KEYS.character}
              textModelKey={charSkillModelKey}
              onPickTextModel={setCharSkillModelKey}
              textModelStorageKey="storyboard-skill-text-model-character"
            />
          ) : (
            <AssetGenConfigBar
              settings={settings}
              imageCap="image"
              imageModelLabel="设定图模型"
              imageModelKey={imageModelKey}
              onPickImageModel={onPickImageModel}
              resolution={designRes}
              onResolutionChange={setDesignRes}
              resolutionStorageKey="storyboard-asset-design-res"
              fallbackPricing={price}
              skillKind={tab === 'prop' ? 'prop' : 'scene'}
              skillId={tab === 'prop' ? propSkillId : sceneSkillId}
              onSkillChange={tab === 'prop' ? setPropSkillId : setSceneSkillId}
              skillStorageKey={tab === 'prop' ? SKILL_STORAGE_KEYS.prop : SKILL_STORAGE_KEYS.scene}
              textModelKey={tab === 'prop' ? propSkillModelKey : sceneSkillModelKey}
              onPickTextModel={tab === 'prop' ? setPropSkillModelKey : setSceneSkillModelKey}
              textModelStorageKey={
                tab === 'prop'
                  ? 'storyboard-skill-text-model-prop'
                  : 'storyboard-skill-text-model-scene'
              }
              hint="默认 2 张候选"
            />
          )
        }
        actions={
          lexiconOpen ? (
            <button
              type="button"
              className="btn-ghost"
              onClick={() => setLexiconOpen(false)}
            >
              返回素材分类
            </button>
          ) : tab === 'character' ? (
            <>
              <button
                type="button"
                className="ab-btn-primary-sm"
                onClick={characterProps.onAdd}
                title="新建一张角色卡"
              >
                + 新建角色
              </button>
              {characters.length > 0 ? (
                <div className="ab-menu-wrap" ref={batchMenuRef}>
                  <button
                    type="button"
                    className="ab-btn-icon-28"
                    aria-label="批量操作"
                    aria-expanded={batchMenuOpen}
                    title="批量操作"
                    onClick={() => setBatchMenuOpen((v) => !v)}
                  >
                    <MoreHorizontal size={15} />
                  </button>
                  {batchMenuOpen && batchMenuPos && typeof document !== 'undefined'
                    ? createPortal(
                        <div
                          ref={batchMenuPopRef}
                          className="ab-menu-pop ab-menu-pop-portal"
                          role="menu"
                          style={{
                            position: 'fixed',
                            top: `${batchMenuPos.top}px`,
                            right: `${batchMenuPos.right}px`,
                            maxHeight: `${batchMenuPos.maxHeight}px`,
                            zIndex: 1200,
                          }}
                        >
                          <button
                            type="button"
                            className="ab-menu-item"
                            onClick={() => {
                              setBatchMenuOpen(false)
                              characterProps.onToggleChars()
                            }}
                          >
                            <span>{characterProps.charsOn ? '角色已在画布（点击切换）' : '全部上画布'}</span>
                          </button>
                        </div>,
                        document.body,
                      )
                    : null}
                </div>
              ) : null}
            </>
          ) : tab === 'costume' || tab === 'vfx' || tab === 'action' || tab === 'depth' || tab === 'music' ? null : tab === 'video' ? (
            <button
              type="button"
              className="ab-btn-primary-sm"
              data-asset-video-add
              disabled={!projectName || ready !== projectName}
              onClick={() => setVideoAddOpen(true)}
              title="链接下载或上传本地 MP4 进视频库"
            >
              + 添加视频
            </button>
          ) : (
            <>
              <button
                type="button"
                className="ab-btn-primary-sm"
                disabled={!projectName || ready !== projectName}
                onClick={() => addDesign(tab === 'prop' ? 'prop' : 'scene')}
                title={`手工新建一张${tab === 'prop' ? '道具' : '场景'}卡`}
                data-add-design={tab === 'prop' ? 'prop' : 'scene'}
              >
                + 新建{tab === 'prop' ? '道具' : '场景'}
              </button>
              <div className="ab-menu-wrap" ref={batchMenuRef}>
                <button
                  type="button"
                  className="ab-btn-icon-28"
                  aria-label="批量操作"
                  aria-expanded={batchMenuOpen}
                  title="批量操作与更多新建"
                  onClick={() => setBatchMenuOpen((v) => !v)}
                >
                  <MoreHorizontal size={15} />
                </button>
                {batchMenuOpen && batchMenuPos && typeof document !== 'undefined'
                  ? createPortal(
                      <div
                        ref={batchMenuPopRef}
                        className="ab-menu-pop ab-menu-pop-portal"
                        role="menu"
                        style={{
                          position: 'fixed',
                          top: `${batchMenuPos.top}px`,
                          right: `${batchMenuPos.right}px`,
                          maxHeight: `${batchMenuPos.maxHeight}px`,
                          zIndex: 1200,
                        }}
                      >
                        <button
                          type="button"
                          className="ab-menu-item"
                          disabled={!canPush}
                          onClick={() => {
                            setBatchMenuOpen(false)
                            pushAll()
                          }}
                        >
                          <span>全部加入画布</span>
                        </button>
                        <button
                          type="button"
                          className="ab-menu-item"
                          disabled={!projectName || ready !== projectName}
                          onClick={() => {
                            setBatchMenuOpen(false)
                            setStockOpen(true)
                          }}
                        >
                          <span>在线素材列表</span>
                        </button>
                        <div className="ab-menu-sep" />
                        <button
                          type="button"
                          className="ab-menu-item"
                          disabled={!projectName || ready !== projectName}
                          data-add-design={tab === 'prop' ? 'scene' : 'prop'}
                          onClick={() => {
                            setBatchMenuOpen(false)
                            addDesign(tab === 'prop' ? 'scene' : 'prop')
                          }}
                        >
                          <span>+ 新建{tab === 'prop' ? '场景' : '道具'}卡</span>
                        </button>
                      </div>,
                      document.body,
                    )
                  : null}
              </div>
            </>
          )
        }
      />

      <div className="asset-tabs">
        <button
          type="button"
          className={!lexiconOpen && tab === 'character' ? 'on' : ''}
          data-asset-character-tab
          onClick={() => {
            setLexiconOpen(false)
            setTab('character')
          }}
        >
          <Users size={14} aria-hidden="true" />
          角色 <span>{characters.length}</span>
        </button>
        <button
          type="button"
          className={!lexiconOpen && tab === 'scene' ? 'on' : ''}
          onClick={() => {
            setLexiconOpen(false)
            setTab('scene')
          }}
        >
          <Mountain size={14} aria-hidden="true" />
          场景 <span>{sceneCount}</span>
        </button>
        <button type="button" className={tab === 'prop' && !lexiconOpen ? 'on' : ''} onClick={() => { setLexiconOpen(false); setTab('prop') }}>
          <Package size={14} aria-hidden="true" />
          道具 <span>{propCount}</span>
        </button>
        <button
          type="button"
          className={!lexiconOpen && tab === 'costume' ? 'on' : ''}
          data-asset-costume-tab
          onClick={() => {
            setLexiconOpen(false)
            setTab('costume')
          }}
          title="服装资产库：多品类生成、可视化微调与角色虚拟试穿"
        >
          <Shirt size={14} aria-hidden="true" />
          服装{costumeCount !== null ? <span>{costumeCount}</span> : null}
        </button>
        <button
          type="button"
          className={!lexiconOpen && tab === 'vfx' ? 'on' : ''}
          data-asset-vfx-tab
          onClick={() => {
            setLexiconOpen(false)
            setTab('vfx')
          }}
          title="特效与特技：流体、粒子、爆破、雷电、子弹时间、威亚特技"
        >
          <Sparkles size={14} aria-hidden="true" />
          特效{vfxCount !== null ? <span>{vfxCount}</span> : null}
        </button>
        <button
          type="button"
          className={!lexiconOpen && tab === 'action' ? 'on' : ''}
          data-asset-action-tab
          onClick={() => {
            setLexiconOpen(false)
            setTab('action')
          }}
          title="动作与武术指导：全剧武术体系定调、招式三段式拆解与参考视频绑定"
        >
          <Swords size={14} aria-hidden="true" />
          动作{actionCount !== null ? <span>{actionCount}</span> : null}
        </button>
        <button
          type="button"
          className={tab === 'video' && !lexiconOpen ? 'on' : ''}
          data-asset-video-tab
          onClick={() => {
            setLexiconOpen(false)
            setTab('video')
          }}
        >
          <Film size={14} aria-hidden="true" />
          视频 <span>{videoCount}</span>
        </button>
        <button
          type="button"
          className={!lexiconOpen && tab === 'studio3d' ? 'on' : ''}
          data-asset-studio3d-tab
          onClick={() => {
            setLexiconOpen(false)
            setTab('studio3d')
          }}
        >
          <Box size={14} aria-hidden="true" />
          场景三维 <span>{studio3dCount}</span>
        </button>
        <button
          type="button"
          className={!lexiconOpen && tab === 'prompt-lens' ? 'on' : ''}
          data-prompt-lens-tab
          onClick={() => {
            setLexiconOpen(false)
            setTab('prompt-lens')
          }}
          title="提示词透视：参考视频拆解、视频剪辑、音频分析"
        >
          <ScanEye size={14} aria-hidden="true" />
          拉片
        </button>
        <button
          type="button"
          className={!lexiconOpen && tab === 'hotspot' ? 'on' : ''}
          data-hotspot-tab
          onClick={() => {
            setLexiconOpen(false)
            setTab('hotspot')
          }}
          title="热点发现：按平台与关键词抓取热门视频与文案"
        >
          <Flame size={14} aria-hidden="true" />
          热点发现
        </button>
        <button
          type="button"
          className={!lexiconOpen && tab === 'voices' ? 'on' : ''}
          data-voices-tab
          onClick={() => {
            setLexiconOpen(false)
            setTab('voices')
          }}
          title="音色库：管理项目固定音色样本，供角色卡与音频生成参考"
        >
          <Mic size={14} aria-hidden="true" />
          音色库
        </button>
        <button
          type="button"
          className={!lexiconOpen && tab === 'music' ? 'on' : ''}
          data-music-studio-tab
          onClick={() => {
            setLexiconOpen(false)
            setTab('music')
          }}
          title="音乐与音效工坊：Flow Music + Suno 配乐、主题曲、环境音、动作 SFX 与项目音轨库"
        >
          <Music2 size={14} aria-hidden="true" />
          音乐/音效{musicAudioCount !== null ? <span>{musicAudioCount}</span> : null}
        </button>
        <button
          type="button"
          className={!lexiconOpen && tab === 'depth' ? 'on' : ''}
          data-depth-capture-tab
          onClick={() => {
            setLexiconOpen(false)
            setTab('depth')
          }}
          title="深度捕捉：基于 Depth Anything V2 / Gradio，输入 MP4 生成深度动作视频"
        >
          <Layers size={14} aria-hidden="true" />
          深度捕捉
        </button>
        <span className="asset-tabs-hint">
          {lexiconOpen
            ? '镜头语言：运镜参照与白模 · 浏览器编排请用「场景三维」Tab；成片 MP4 用创意 Blender 三维专家'
            : tab === 'character'
              ? '角色为项目级设定；在画布选中镜头后可在角色卡上注入 lookEn'
              : tab === 'video'
              ? '参考片与平台下载统一进视频库'
              : tab === 'studio3d'
                ? '场景三维：立板/CC0 道具/Poly Haven · 成片仍在 Blender 专家'
              : tab === 'prompt-lens'
                ? '提示词透视：参考视频拆解 · 视频剪辑 · 音频分析'
              : tab === 'hotspot'
                ? '热点发现：基于 MediaCrawler 抓取多平台热门视频与文案'
              : tab === 'voices'
                ? '音色库：项目固定音色样本，供角色卡与画布音频生成共用'
              : tab === 'music'
                ? '音乐与音效工坊：剧情配乐 · 主题曲 · 环境底噪 · 动作 SFX · 画布一键联动'
              : tab === 'costume'
                ? projectName
                  ? `服装资产库${costumeCount !== null ? ` · ${costumeCount} 套` : ''}`
                  : '服装资产库 · 先选择项目'
              : tab === 'vfx'
                ? '特效与特技：从案例库一键收编或上传本地参考，画布生视频一键引用'
              : tab === 'action'
                ? '动作与武术：定调全剧武术流派，管理三段式拆解与深度/白模动作参考'
              : tab === 'depth'
                ? '深度捕捉：上传 MP4 或选用项目视频，生成深度动作视频并双屏对比'
              : `${withImage} 张有图 · ${designs.filter((d) => onCanvasDesignIds.has(d.id)).length} 张已在画布`}
        </span>
      </div>

      {lexiconOpen ? (
        <CameraLexiconBrowser projectName={projectName} onPublishAsset={onAddAssetCard} toast={toast} />
      ) : tab === 'character' ? (
        <CharacterBoard
          embedded
          {...characterProps}
          viewRes={charViewRes}
          onChangeViewRes={setCharViewRes}
          skillId={charSkillId}
          onChangeSkillId={setCharSkillId}
          skillModelKey={charSkillModelKey}
          onChangeSkillModelKey={setCharSkillModelKey}
          settings={settings}
          projectName={projectName}
          price={price}
          toast={toast}
          missing={missing}
          onImageMissing={onImageMissing}
        />
      ) : tab === 'video' ? (
        <AssetVideoBoard
          projectName={projectName}
          disabled={!projectName || ready !== projectName}
          assets={project?.assets || []}
          ingestOpen={videoAddOpen}
          onIngestOpenChange={setVideoAddOpen}
          onAssetsChange={async (next) => {
            setProject((p) => (p ? { ...p, assets: next } : p))
            if (!projectName) return
            const p = await getProject(projectName)
            setProject(p)
          }}
          onAddAssetCard={onAddAssetCard}
          toast={toast}
        />
      ) : tab === 'prompt-lens' ? (
        <PromptLensTab projectName={projectName} settings={settings} toast={toast} />
      ) : tab === 'hotspot' ? (
        <HotspotTab projectName={projectName} toast={toast} />
      ) : tab === 'voices' ? (
        <VoiceLibraryTab projectName={projectName} settings={settings} toast={toast} />
      ) : tab === 'music' ? (
        <MusicSfxStudio
          projectName={projectName}
          projectLogline={project?.logline}
          episodes={project?.episodes || []}
          shots={project?.shots || []}
          settings={settings}
          onAddAssetCard={onAddAssetCard}
          onAudioCountChange={setMusicAudioCount}
          onProjectShotsMutated={() => {
            if (!projectName) return
            getProject(projectName)
              .then((p) => setProject(p))
              .catch(() => {})
          }}
          toast={toast}
        />
      ) : tab === 'costume' ? (
        <CostumeAssetsPanel
          projectId={projectName || ''}
          settings={settings}
          characters={characters}
          onCountChange={setCostumeCount}
          onCharacterOutfitSaved={() => {
            if (!projectName) return
            getProject(projectName)
              .then((p) => setProject(p))
              .catch(() => {})
          }}
        />
      ) : tab === 'vfx' ? (
        <VfxStuntsPanel
          projectName={projectName}
          toast={toast}
          onCountChange={setVfxCount}
          onOpenCaseLibrary={() => {
            window.location.hash = '#/cases'
          }}
          onAddAssetCard={onAddAssetCard}
        />
      ) : tab === 'action' ? (
        <ActionMartialPanel
          projectName={projectName}
          toast={toast}
          onCountChange={setActionCount}
          onOpenCaseLibrary={() => {
            window.location.hash = '#/cases'
          }}
          onAddAssetCard={onAddAssetCard}
        />
      ) : tab === 'depth' ? (
        <DepthCapturePanel
          projectName={projectName}
          projectVideos={projectVideos}
          onAddAssetCard={onAddAssetCard}
          toast={toast}
        />
      ) : tab === 'studio3d' ? (
        <Suspense fallback={<div className="char-empty-board">正在加载三维引擎…</div>}>
          <LazyMaterial3dStudio
            projectName={projectName}
            settings={settings}
            designs={designs}
            missing={missing}
            onScenesCountChange={setStudio3dCount}
            toast={toast}
          />
        </Suspense>
      ) : (
      <>
      {shown.length > 0 ? (
        <BoardListToolbar
          query={designList.query}
          onQueryChange={designList.setQuery}
          placeholder={`搜索${kindLabel(tab)}名称、中文说明、promptEn、镜号…`}
          ariaLabel={`搜索${kindLabel(tab)}设定`}
          filteredCount={designList.filteredCount}
          totalCount={designList.totalCount}
          page={designList.page}
          totalPages={designList.totalPages}
          onPageChange={designList.setPage}
          pageSize={BOARD_LIST_PAGE_SIZE}
        />
      ) : null}
      <div className="ab-polish-grid" data-asset-design-grid>
        {loading ? (
          <div className="char-empty-board">正在读取素材设定…</div>
        ) : !projectName ? (
          <div className="char-empty-board">先在顶栏选择项目，再新建场景/道具卡。</div>
        ) : shown.length === 0 ? (
          <div className="char-empty-board">
            {tipOpen ? (
              <>
                <span>
                  还没有{kindLabel(tab)}设定。场景图只放空镜、道具图不带手和人物，避免参考图污染镜头。
                </span>
                <button className="btn-mini ghost" onClick={() => setTipOpen(false)}>
                  知道了
                </button>
              </>
            ) : (
              `还没有${kindLabel(tab)}设定，点右上角「+ 新建${tab === 'scene' ? '场景' : '道具'}」或打开工作台 Pi 助手。`
            )}
          </div>
        ) : designList.filteredCount === 0 ? (
          <div className="char-empty-board">没有匹配的{kindLabel(tab)}，换个关键词试试。</div>
        ) : (
          designList.slice.map((d) => {
            const isCardRunning = Boolean(running[d.id])
            const hasUsableImage = Boolean(d.image && !missing.has(d.image))
            const historyStack = refineHistory[d.id] ?? []
            const refineDisabledTitle = isCardRunning
              ? '设定图正在生成中，完成后可进行标注精修'
              : !hasUsableImage
                ? `请先生成或上传${KIND_LABEL[d.kind]}主图后再进行标注精修`
                : '打开标注精修（图钉/框选多处修改、画笔局部重绘、氛围材质预设）'
            return (
              <DesignCard
                key={d.id}
                d={d}
                designRes={designRes}
                projectStyle={project?.style}
                skillId={d.kind === 'scene' ? sceneSkillId : propSkillId}
                polishing={Boolean(polishing[d.id])}
                composedPrompt={composedPrompts[d.id]}
                onClearComposedPrompt={() =>
                  setComposedPrompts((x) => {
                    const next = { ...x }
                    delete next[d.id]
                    return next
                  })
                }
                onPolish={() => void polishDesignWithSkill(d)}
                running={isCardRunning}
                viewRunning={viewRunning}
                error={errors[d.id]}
                onCanvas={onCanvasDesignIds.has(d.id)}
                price={price}
                generateCostLabel={
                  estimateImageCreditsFromSettings(settings, 2, {
                    modelKey: imageModelKey,
                    cap: 'image',
                    resolution: designRes,
                    fallbackPricing: price,
                  }).label
                }
                onUpdate={updateDesign}
                onDelete={() => removeDesign(d)}
                onGenerate={() => void generate(d)}
                onGenerateView={(viewKey) => void generateView(d, viewKey)}
                onGenerateAllViews={() => void generateAllViews(d)}
                onUpload={(file) => void uploadDesignImage(d, file)}
                onUploadView={(viewKey, file) => void uploadDesignViewImage(d, viewKey, file)}
                onChoose={(idx) => chooseCandidate(d, idx)}
                onPush={() => pushOne(d)}
                onPushView={(viewKey, viewLabel, url) => onPushView?.(d, viewKey, viewLabel, url)}
                missing={missing}
                onImageMissing={onImageMissing}
                onOpenRefine={() => setRefineDesignId(d.id)}
                canRefine={hasUsableImage && !isCardRunning}
                refineTitle={refineDisabledTitle}
                refineCount={historyStack.length}
                onUndoRefine={() => handleUndoAssetRefine(d)}
              />
            )
          })
        )}
      </div>
      </>
      )}
      {stockOpen && (
        <div className="mp-backdrop" onMouseDown={(e) => e.target === e.currentTarget && setStockOpen(false)}>
          <div className="mp-dialog stock-dialog" role="dialog" aria-modal="true" aria-label="在线素材列表">
            <header className="mp-head">
              <div>
                <b>在线素材列表</b>
                <span>推荐站点卡片 · 可站内检索导入</span>
              </div>
              <button type="button" className="mp-close" aria-label="关闭" onClick={() => setStockOpen(false)}>
                ×
              </button>
            </header>
            <div className="mp-stock-body">
              <OnlineStockList
                projectName={projectName}
                mode="library"
                onImported={onStockImported}
                toast={toast}
              />
            </div>
          </div>
        </div>
      )}
      <CharacterImageCropModal
        open={Boolean(cropPending)}
        title={
          cropPending?.pendingUrls
            ? '裁切生成的设定图'
            : cropPending?.candIdx !== undefined
              ? '裁切设定图候选'
              : '裁切设定图'
        }
        plan={cropPending?.plan ?? null}
        busy={cropBusy}
        onConfirm={() => void confirmDesignCrop()}
        onCancel={() => {
          releaseMaterialCropPlan(cropPending?.plan)
          setCropPending(null)
        }}
      />
      {refineTarget && refineSourceUrl ? (
        <AssetRefineModal
          open
          design={refineTarget}
          projectId={projectName}
          sourceImageUrl={refineSourceUrl}
          settings={settings}
          initialModelKey={imageModelKey}
          onClose={() => setRefineDesignId(null)}
          onApply={handleApplyAssetRefine}
        />
      ) : null}
    </div>
  )
}

function DesignCard({
  d,
  designRes = '1K',
  projectStyle,
  skillId,
  polishing,
  composedPrompt,
  onClearComposedPrompt,
  onPolish,
  running,
  viewRunning,
  error,
  onCanvas,
  generateCostLabel,
  onUpdate,
  onDelete,
  onGenerate,
  onGenerateView,
  onGenerateAllViews,
  onUpload,
  onUploadView,
  onChoose,
  onPush,
  onPushView,
  missing,
  onImageMissing,
  onOpenRefine,
  canRefine,
  refineTitle,
  refineCount = 0,
  onUndoRefine,
}: {
  d: DesignSheet
  designRes?: ImageResolution
  projectStyle?: string
  skillId?: string
  polishing?: boolean
  composedPrompt?: string
  onClearComposedPrompt?: () => void
  onPolish?: () => void
  running: boolean
  viewRunning: Record<string, boolean>
  error?: string
  onCanvas: boolean
  price?: Pricing
  generateCostLabel?: string
  onUpdate: (id: string, p: Partial<DesignSheet>) => void
  onDelete: () => void
  onGenerate: () => void
  onGenerateView: (viewKey: string) => void
  onGenerateAllViews: () => void
  onUpload: (file: File) => void
  onUploadView: (viewKey: string, file: File) => void
  onChoose: (idx: number) => void
  onPush: () => void
  onPushView: (viewKey: string, viewLabel: string, url: string) => void
  missing: Set<string>
  onImageMissing: (ref: string) => void
  onOpenRefine?: () => void
  canRefine?: boolean
  refineTitle?: string
  refineCount?: number
  onUndoRefine?: () => void
}) {
  const [editing, setEditing] = useState(false)
  const [menuOpen, setMenuOpen] = useState(false)
  const [lightboxOpen, setLightboxOpen] = useState(false)
  const [kw, setKw] = useState(d.keywords.join('、'))
  const uploadRef = useRef<HTMLInputElement | null>(null)
  const [uploadViewKey, setUploadViewKey] = useState<string | null>(null)
  const viewUploadRef = useRef<HTMLInputElement | null>(null)
  const menuRef = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    if (!menuOpen) return
    const onDocDown = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setMenuOpen(false)
      }
    }
    document.addEventListener('mousedown', onDocDown)
    return () => document.removeEventListener('mousedown', onDocDown)
  }, [menuOpen])

  const subtype = resolveDesignSubtype(d)
  const spec = designSubtypeSpec(d)
  const allowedSubtypes = subtypesForKind(d.kind)
  const anyViewRunning = spec.views.some((v) => Boolean(viewRunning[`${d.id}:${v.key}`]))

  useEffect(() => {
    if (!editing) setKw(d.keywords.join('、'))
  }, [d.keywords, editing])

  const toggleEdit = () => {
    if (!editing) setKw(d.keywords.join('、'))
    setEditing((v) => !v)
  }

  const candidates = d.candidates ?? []
  const imageMissing = Boolean(d.image && missing.has(d.image))
  const hasUsableImage = Boolean(d.image && !imageMissing)
  const summaryText = [
    spec.mainView.label,
    d.summaryCn.trim() || d.promptEn.trim() || '未填描述',
  ]
    .filter(Boolean)
    .join(' · ')

  return (
    <div className={`ab-card design-card ${editing ? 'editing' : ''}`}>
      {/* 1. 顶部满画幅画框 */}
      <div className={`ab-card-media ${d.kind === 'scene' ? 'is-scene' : ''}`}>
        {imageMissing ? (
          <div className="ab-card-empty char-missing">
            <span>图片文件缺失</span>
            <span className="ab-card-empty-sub">文件已不在项目媒体目录，请重新生成</span>
          </div>
        ) : d.image ? (
          <img src={d.image} alt={d.name} onError={() => d.image && onImageMissing(d.image)} />
        ) : (
          <div className="ab-card-empty">
            <span>还没有主视图（{spec.mainView.label}）</span>
            <span className="ab-card-empty-sub">{spec.mainView.hint}</span>
          </div>
        )}

        {running && (
          <div className="gen-overlay">
            <span className="spinner" />
            生成中
          </div>
        )}

        <div className="ab-card-badges">
          <span className="ab-badge">{designRes}</span>
          {candidates.length > 1 ? <span className="ab-badge">{candidates.length} 候选</span> : null}
          {onCanvas ? <span className="ab-badge ok">已在画布</span> : null}
          {refineCount > 0 ? (
            <span className="ab-badge ok" title="本次会话已应用标注精修">
              已精修{refineCount > 1 ? ` ×${refineCount}` : ''}
            </span>
          ) : null}
        </div>

        <ImageTakesPills
          currentUrl={d.image}
          takes={d.imageTakes}
          onSelect={(url) => onUpdate(d.id, { image: url })}
        />

        <div className="ab-card-hover-acts">
          <button
            type="button"
            className="ab-hover-btn"
            disabled={!hasUsableImage}
            title={hasUsableImage ? '放大预览设定图' : '暂无可预览图片'}
            aria-label="放大预览"
            onClick={() => setLightboxOpen(true)}
          >
            <Eye size={14} />
          </button>
          {onOpenRefine ? (
            <button
              type="button"
              className="ab-hover-btn"
              data-asset-refine-btn={d.id}
              disabled={!canRefine}
              title={refineTitle || '标注精修'}
              aria-label="标注精修"
              onClick={onOpenRefine}
            >
              <Wand2 size={14} />
            </button>
          ) : null}
        </div>

        {candidates.length > 1 && (
          <div className="cand-bar">
            {candidates.map((u, i) => (
              <button
                key={u}
                className={`cand-dot ${i === (d.activeIdx ?? 0) ? 'on' : ''}`}
                onClick={() => onChoose(i)}
                title={`候选 ${i + 1}`}
              />
            ))}
          </div>
        )}
      </div>

      {/* 2. 底部极简 2 行信息栏 */}
      <div className="ab-card-body">
        <div className="ab-card-row1">
          <span className="ab-card-title" title={d.name}>
            {d.name}
          </span>
          <div className="ab-card-row1-acts">
            <button
              type="button"
              className={`ab-card-main-btn ${hasUsableImage ? 'is-redraw' : 'is-generate'}`}
              disabled={running || polishing}
              onClick={onGenerate}
              title={`${hasUsableImage ? '重出设定图' : '生成设定图'}${generateCostLabel ? ` · ${generateCostLabel}` : ''}`}
            >
              {running ? '生成中…' : hasUsableImage ? '重绘' : '生成'}
            </button>

            <div className="ab-menu-wrap" ref={menuRef}>
              <button
                type="button"
                className="ab-card-more-btn"
                aria-label="更多操作"
                aria-expanded={menuOpen}
                onClick={() => setMenuOpen((v) => !v)}
              >
                <MoreHorizontal size={14} />
              </button>
              {menuOpen && (
                <div className="ab-menu-pop" role="menu">
                  {skillId && onPolish ? (
                    <button
                      type="button"
                      className="ab-menu-item"
                      disabled={running || polishing}
                      onClick={() => {
                        setMenuOpen(false)
                        onPolish()
                      }}
                    >
                      <span>{polishing ? '润色中…' : '✨ 仅按技能润色'}</span>
                    </button>
                  ) : null}
                  <button
                    type="button"
                    className="ab-menu-item"
                    disabled={running}
                    onClick={() => {
                      setMenuOpen(false)
                      uploadRef.current?.click()
                    }}
                  >
                    <span>上传设定图</span>
                  </button>
                  <button
                    type="button"
                    className="ab-menu-item"
                    disabled={!hasUsableImage}
                    onClick={() => {
                      setMenuOpen(false)
                      onPush()
                    }}
                  >
                    <span>{onCanvas ? '更新画布' : '加入画布'}</span>
                  </button>
                  {refineCount > 0 && onUndoRefine ? (
                    <button
                      type="button"
                      className="ab-menu-item"
                      data-asset-refine-undo={d.id}
                      disabled={running}
                      onClick={() => {
                        setMenuOpen(false)
                        onUndoRefine()
                      }}
                    >
                      <span>撤回上次精修</span>
                    </button>
                  ) : null}
                  <div className="ab-menu-sep" />
                  <button
                    type="button"
                    className="ab-menu-item danger"
                    onClick={() => {
                      setMenuOpen(false)
                      onDelete()
                    }}
                  >
                    <span>删除设定</span>
                  </button>
                </div>
              )}
            </div>
          </div>
        </div>

        <div className="ab-card-row2">
          <span className="ab-card-summary" title={summaryText}>
            {summaryText}
          </span>
          <button
            type="button"
            className="ab-card-expand-btn"
            aria-expanded={editing}
            onClick={toggleEdit}
          >
            {editing ? (
              <>
                收起 <ChevronUp size={12} />
              </>
            ) : (
              <>
                编辑参数 <ChevronDown size={12} />
              </>
            )}
          </button>
        </div>
      </div>

      {error && <div className="gen-error ab-card-error">{error}</div>}

      {/* 3. 默认折叠的进阶编辑区（100% 保留原有全部字段与补充视图） */}
      {editing && (
        <div className="ab-card-expand">
          <div className="char-edit">
            <label className="wide">
              <span>名称</span>
              <input value={d.name} onChange={(e) => onUpdate(d.id, { name: e.target.value })} />
            </label>
            <label className="wide">
              <span>素材子类</span>
              <select
                aria-label="素材子类"
                value={subtype}
                onChange={(e) => onUpdate(d.id, { subtype: e.target.value as DesignSubtype })}
                title={spec.purpose}
              >
                {allowedSubtypes.map((st) => (
                  <option key={st} value={st}>
                    {DESIGN_SUBTYPE_SPECS[st].label}
                  </option>
                ))}
              </select>
            </label>
            <label className="wide">
              <span>中文摘要</span>
              <div className="ppb-field-wrap">
                <textarea
                  rows={2}
                  value={d.summaryCn}
                  onChange={(e) => onUpdate(d.id, { summaryCn: e.target.value })}
                />
                <PromptPolishButton
                  kind={d.kind === 'prop' ? 'prop' : 'scene'}
                  value={d.summaryCn}
                  onApply={(next) => onUpdate(d.id, { summaryCn: next })}
                  skillId={skillId}
                  modelKey={readStoredModelKey(
                    d.kind === 'prop'
                      ? 'storyboard-skill-text-model-prop'
                      : 'storyboard-skill-text-model-scene',
                  )}
                  context={d.name}
                  referenceImageUrl={d.image}
                />
              </div>
            </label>
            <label className="wide">
              <span>英文锚点（生图复用）</span>
              <div className="ppb-field-wrap">
                <textarea
                  rows={4}
                  value={d.promptEn}
                  onChange={(e) => onUpdate(d.id, { promptEn: e.target.value })}
                />
                <PromptPolishButton
                  kind={d.kind === 'prop' ? 'prop' : 'scene'}
                  value={d.promptEn}
                  onApply={(next) => onUpdate(d.id, { promptEn: next })}
                  skillId={skillId}
                  modelKey={readStoredModelKey(
                    d.kind === 'prop'
                      ? 'storyboard-skill-text-model-prop'
                      : 'storyboard-skill-text-model-scene',
                  )}
                  appearance={d.summaryCn}
                  context={d.name}
                  referenceImageUrl={d.image}
                />
              </div>
            </label>
            <label className="wide">
              <span>关键词（顿号/逗号分隔）</span>
              <input
                value={kw}
                onChange={(e) => {
                  setKw(e.target.value)
                  onUpdate(d.id, {
                    keywords: e.target.value
                      .split(/[、,，]/)
                      .map((s) => s.trim())
                      .filter(Boolean),
                  })
                }}
              />
            </label>
          </div>

          {composedPrompt ? (
            <div className="sks-prompt-preview" data-skill-composed-prompt>
              <div className="sks-prompt-preview-head">
                <span>技能扩写最终 Prompt{skillId ? ` · ${skillId}` : ''}</span>
                {onClearComposedPrompt ? (
                  <button type="button" className="btn-mini ghost" onClick={onClearComposedPrompt}>
                    收起
                  </button>
                ) : null}
              </div>
              <div>{composedPrompt}</div>
            </div>
          ) : null}

          <div className="char-look">
            <span className="char-label">关联镜号</span>
            <p>{d.refs.length ? d.refs.join('、') : '（未标注）'}</p>
            {projectStyle && <span className="char-label">项目画风锁：{projectStyle}</span>}
          </div>

          {d.keywords.length > 0 && (
            <div className="char-tags">
              {d.keywords.map((k) => (
                <span key={k} className="char-tag">
                  {k}
                </span>
              ))}
            </div>
          )}

          {spec.views.length > 0 && (
            <div className="design-views-section" style={{ paddingTop: 8, borderTop: '1px solid var(--line)' }}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 8, gap: 8 }}>
                <span className="char-label" style={{ margin: 0 }}>
                  补充视图（主图锚定 · {spec.purpose}）
                </span>
                <button
                  type="button"
                  className="btn-mini"
                  disabled={!d.image || imageMissing || running || anyViewRunning}
                  onClick={onGenerateAllViews}
                  title={!d.image ? '先生成主视图作为参考锚点' : '以主视图为参考图依次生成全部补充视图'}
                >
                  {anyViewRunning ? '生成中…' : '一键生成全部'}
                </button>
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(150px, 1fr))', gap: 8 }}>
                {spec.views.map((v) => {
                  const slot = d.views?.[v.key]
                  const vRunning = Boolean(viewRunning[`${d.id}:${v.key}`])
                  const vMissing = Boolean(slot?.image && missing.has(slot.image))
                  return (
                    <div
                      key={v.key}
                      style={{
                        border: '1px solid var(--line)',
                        borderRadius: 8,
                        padding: 8,
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 6,
                        background: 'var(--panel)',
                      }}
                    >
                      <div style={{ fontSize: 12, fontWeight: 600 }}>{v.label}</div>
                      <div
                        style={{
                          position: 'relative',
                          aspectRatio: v.ratio === '1:1' ? '1 / 1' : '16 / 9',
                          borderRadius: 6,
                          overflow: 'hidden',
                          background: 'var(--bg-2)',
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          fontSize: 11,
                          color: 'var(--muted)',
                          textAlign: 'center',
                          padding: 4,
                        }}
                      >
                        {vMissing ? (
                          <span>文件缺失</span>
                        ) : slot?.image ? (
                          <img
                            src={slot.image}
                            alt={`${d.name} · ${v.label}`}
                            style={{ width: '100%', height: '100%', objectFit: 'cover' }}
                            onError={() => slot.image && onImageMissing(slot.image)}
                          />
                        ) : (
                          <span>{!d.image ? '需先生成主视图' : v.hint}</span>
                        )}
                        {vRunning && (
                          <div className="gen-overlay">
                            <span className="spinner" />
                            生成中
                          </div>
                        )}
                      </div>
                      <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
                        <button
                          type="button"
                          className="btn-mini"
                          disabled={!d.image || imageMissing || vRunning || running}
                          onClick={() => onGenerateView(v.key)}
                        >
                          {slot?.image ? '重出' : '生成'}
                        </button>
                        <button
                          type="button"
                          className="btn-mini"
                          disabled={vRunning || running}
                          onClick={() => {
                            setUploadViewKey(v.key)
                            viewUploadRef.current?.click()
                          }}
                        >
                          上传
                        </button>
                        <button
                          type="button"
                          className="btn-mini"
                          disabled={!slot?.image || vMissing}
                          onClick={() => slot?.image && onPushView(v.key, v.label, slot.image)}
                        >
                          发画布
                        </button>
                      </div>
                    </div>
                  )
                })}
              </div>
              <input
                ref={viewUploadRef}
                type="file"
                accept={ACCEPT_ATTR}
                hidden
                onChange={(e) => {
                  const file = e.target.files?.[0]
                  if (file && uploadViewKey) onUploadView(uploadViewKey, file)
                  setUploadViewKey(null)
                  e.target.value = ''
                }}
              />
            </div>
          )}
        </div>
      )}

      <input
        ref={uploadRef}
        type="file"
        accept={ACCEPT_ATTR}
        hidden
        onChange={(e) => {
          const file = e.target.files?.[0]
          if (file) onUpload(file)
          e.target.value = ''
        }}
      />

      {lightboxOpen && hasUsableImage && d.image ? (
        <div
          className="ab-lightbox-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label={`${d.name} 放大预览`}
          onClick={() => setLightboxOpen(false)}
        >
          <img
            className="ab-lightbox-img"
            src={d.image}
            alt={d.name}
            onClick={(e) => e.stopPropagation()}
          />
        </div>
      ) : null}
    </div>
  )
}
