import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  Eye,
  EyeOff,
  GripVertical,
  ImagePlus,
  Import,
  LayoutGrid,
  Loader2,
  Pencil,
  Plus,
  Save,
  Scissors,
  Search,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react'
import {
  applyStoryboardGrid,
  createGridPromptPlan,
  deleteGridPromptPlan,
  generateStoryboardGrid,
  listGridPromptPlans,
  resliceStoryboardGrid,
  updateGridPromptPlan,
  type AppSettings,
  type DesignSheet,
  type GridAspect,
  type GridLayout,
  type GridPlanCell,
  type GridPlanRecord,
  type GridPlanRefAsset,
  type GridSliceRecord,
  type ProjectShot,
} from './api'
import { CapModelSelect, readStoredModelKey } from './ModelSelect'
import { estimateImageCreditsFromSettings, type ImageResolution } from './pricing'
import { ImageResolutionSelect, readStoredImageResolution, writeStoredImageResolution } from './ImageResolutionSelect'
import type { CharacterSheet } from './characters'
import './storyboardGrid.css'

export type StoryboardGridModalProps = {
  open: boolean
  projectId: string
  episode: number
  projectAspect?: string
  settings: AppSettings | null
  characters: CharacterSheet[]
  designs: DesignSheet[]
  canvasAssets: Array<{ id: string; title: string; url: string; kind?: string }>
  episodeShots: ProjectShot[]
  selectedShotIds: string[]
  initialPlanId?: string | null
  onClose: () => void
  onApplied: (info: { mode: 'fill_existing' | 'create_new'; count: number; shotIds: string[] }) => void | Promise<void>
  onToast?: (msg: string) => void
}

const SHOT_SIZES = ['', '远景', '全景', '中景', '近景', '特写', '大特写']
const STORAGE_MODEL_KEY = 'storyboard-grid-image-model'
const STORAGE_RES_KEY = 'storyboard-grid-image-res'

function layoutCount(layout: GridLayout): number {
  if (layout === '3x3') return 9
  if (layout === '2x3') return 6
  return 4
}

function gridDims(layout: GridLayout, aspect: GridAspect): { cols: number; rows: number } {
  if (layout === '3x3') return { cols: 3, rows: 3 }
  if (layout === '2x3') return aspect === '9:16' ? { cols: 2, rows: 3 } : { cols: 3, rows: 2 }
  return { cols: 2, rows: 2 }
}

function ensureCells(cells: GridPlanCell[], layout: GridLayout): GridPlanCell[] {
  const n = layoutCount(layout)
  const out: GridPlanCell[] = []
  for (let i = 1; i <= n; i++) {
    const found = cells.find((c) => c.index === i) || cells[i - 1]
    out.push({
      index: i,
      shotSize: found?.shotSize || '',
      prompt: found?.prompt || '',
      dialogue: found?.dialogue || '',
    })
  }
  return out
}

function defaultSplits(count: number): number[] {
  return Array.from({ length: Math.max(0, count - 1) }, (_, i) => Number(((i + 1) / count).toFixed(4)))
}

function formatRelativeTime(iso: string): string {
  if (!iso) return ''
  const ts = Date.parse(iso)
  if (!Number.isFinite(ts)) return ''
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000))
  if (diffSec < 60) return '刚刚'
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m前`
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}h前`
  if (diffSec < 172800) return '昨天'
  const d = new Date(ts)
  return `${d.getMonth() + 1}/${d.getDate()}`
}

function sourceLabel(src: string): string {
  if (src === 'creative') return '创意'
  if (src === 'bots') return 'Bots'
  return '手动'
}

export function StoryboardGridModal({
  open,
  projectId,
  episode,
  projectAspect,
  settings,
  characters,
  designs,
  canvasAssets,
  episodeShots,
  selectedShotIds,
  initialPlanId,
  onClose,
  onApplied,
  onToast,
}: StoryboardGridModalProps) {
  const defaultAspect: GridAspect = projectAspect === '9:16' ? '9:16' : '16:9'

  // 左侧方案库状态
  const [plans, setPlans] = useState<GridPlanRecord[]>([])
  const [loadingPlans, setLoadingPlans] = useState(false)
  const [search, setSearch] = useState('')
  const [activePlanId, setActivePlanId] = useState<string>('')
  const [renamingId, setRenamingId] = useState<string>('')
  const [renameText, setRenameText] = useState('')
  const [confirmDeleteId, setConfirmDeleteId] = useState<string>('')

  // 右侧编辑态
  const [title, setTitle] = useState('')
  const [layout, setLayout] = useState<GridLayout>('2x2')
  const [aspect, setAspect] = useState<GridAspect>(defaultAspect)
  const [globalStyle, setGlobalStyle] = useState('')
  const [cells, setCells] = useState<GridPlanCell[]>(() => ensureCells([], '2x2'))
  const [refAssets, setRefAssets] = useState<GridPlanRefAsset[]>([])
  const [dirty, setDirty] = useState(false)
  const [saving, setSaving] = useState(false)

  // 模型、分辨率与参考素材选择器（多宫格切格推荐默认 2K 保细节，支持 1K/2K/4K 切换）
  const [modelKey, setModelKey] = useState<string>(() => readStoredModelKey(STORAGE_MODEL_KEY) || '')
  const [resolution, setResolutionState] = useState<ImageResolution>(() =>
    readStoredImageResolution(STORAGE_RES_KEY, '2K'),
  )
  const setResolution = useCallback((next: ImageResolution) => {
    setResolutionState(next)
    writeStoredImageResolution(STORAGE_RES_KEY, next)
  }, [])
  const [pickerOpen, setPickerOpen] = useState(false)
  const [configOpen, setConfigOpen] = useState(false)

  // 生成与智能切格态
  const [generating, setGenerating] = useState(false)
  const [reslicing, setReslicing] = useState(false)
  const [applying, setApplying] = useState(false)
  const [errorMsg, setErrorMsg] = useState('')
  const [warnMsg, setWarnMsg] = useState('')
  const [gridJobId, setGridJobId] = useState('')
  const [fullImageUrl, setFullImageUrl] = useState('')
  const [xSplits, setXSplits] = useState<number[]>(() => defaultSplits(2))
  const [ySplits, setYSplits] = useState<number[]>(() => defaultSplits(2))
  const [trimBorderPx, setTrimBorderPx] = useState<number>(0)
  const [slices, setSlices] = useState<GridSliceRecord[]>([])
  const [splitsDirty, setSplitsDirty] = useState(false)
  const [showGuides, setShowGuides] = useState(true)
  const [checkedIndices, setCheckedIndices] = useState<Set<number>>(new Set())

  // 落盘模式
  const [applyMode, setApplyMode] = useState<'create_new' | 'fill_existing'>(
    selectedShotIds.length > 0 ? 'fill_existing' : 'create_new',
  )
  const [updatePromptOnFill, setUpdatePromptOnFill] = useState(true)

  // 拖拽排序 & 分割线拖动
  const [dragCellIdx, setDragCellIdx] = useState<number | null>(null)
  const [dropCellIdx, setDropCellIdx] = useState<number | null>(null)
  const [draggingGuide, setDraggingGuide] = useState<{ axis: 'x' | 'y'; idx: number } | null>(null)
  const stageRef = useRef<HTMLDivElement | null>(null)
  const genAbortRef = useRef<AbortController | null>(null)

  const dims = useMemo(() => gridDims(layout, aspect), [layout, aspect])

  // 可挂载的项目资产候选（角色四视图/锚点图 + 场景/道具设定图 + 画布图片素材卡）
  const availableAssets = useMemo<GridPlanRefAsset[]>(() => {
    const list: GridPlanRefAsset[] = []
    const seen = new Set<string>()
    const push = (item: GridPlanRefAsset) => {
      if (!item.url || seen.has(item.url) || item.url.startsWith('data:image/svg')) return
      seen.add(item.url)
      list.push(item)
    }
    for (const c of characters) {
      if (c.image) {
        push({ id: `char:${c.id || c.name}`, kind: '角色', label: c.name, url: c.image })
      }
      if (Array.isArray(c.referenceImages)) {
        c.referenceImages.forEach((url, idx) => {
          if (url) {
            push({
              id: `charref:${c.id || c.name}:${idx}`,
              kind: '角色参考',
              label: `${c.name}·参考${idx + 1}`,
              url,
            })
          }
        })
      }
    }
    for (const d of designs) {
      if (d.image) {
        push({
          id: `design:${d.id}`,
          kind: d.kind === 'prop' ? '道具' : '场景',
          label: d.name,
          url: d.image,
        })
      }
    }
    for (const a of canvasAssets) {
      if (a.url) {
        push({ id: `asset:${a.id}`, kind: '素材', label: a.title || '画布素材', url: a.url })
      }
    }
    return list
  }, [characters, designs, canvasAssets])

  // 解析当前选中图像模型 × 分辨率规格的实时分档积分价
  const activePriceLabel = useMemo(() => {
    if (!settings?.models?.length) return ''
    const est = estimateImageCreditsFromSettings(settings, 1, {
      modelKey: modelKey || undefined,
      cap: 'image',
      resolution,
    })
    return `${resolution} · ${est.label}`
  }, [settings, modelKey, resolution])

  const loadPlanIntoEditor = useCallback(
    (plan: GridPlanRecord | null) => {
      setErrorMsg('')
      setWarnMsg('')
      if (!plan) {
        setActivePlanId('')
        setTitle(`E${String(episode).padStart(2, '0')}-新多宫格方案`)
        setLayout('2x2')
        setAspect(defaultAspect)
        setGlobalStyle('')
        setCells(ensureCells([], '2x2'))
        setRefAssets([])
        setDirty(false)
        setGridJobId('')
        setFullImageUrl('')
        setXSplits(defaultSplits(2))
        setYSplits(defaultSplits(2))
        setTrimBorderPx(0)
        setSlices([])
        setSplitsDirty(false)
        setCheckedIndices(new Set())
        return
      }
      setActivePlanId(plan.id)
      setTitle(plan.title)
      setLayout(plan.layout)
      setAspect(plan.aspect)
      setGlobalStyle(plan.globalStyle || '')
      setCells(ensureCells(plan.cells, plan.layout))
      setRefAssets(plan.refAssets || [])
      setDirty(false)

      const job = plan.lastJob
      if (job && job.fullImageUrl) {
        const d = gridDims(job.layout || plan.layout, job.aspect || plan.aspect)
        setGridJobId(job.id)
        setFullImageUrl(job.fullImageUrl)
        setXSplits(job.xSplits?.length === d.cols - 1 ? job.xSplits : defaultSplits(d.cols))
        setYSplits(job.ySplits?.length === d.rows - 1 ? job.ySplits : defaultSplits(d.rows))
        setTrimBorderPx(Number(job.trimBorderPx) || 0)
        setSlices(Array.isArray(job.slices) ? job.slices : [])
        setSplitsDirty(false)
        setCheckedIndices(new Set((job.slices || []).map((s) => s.index)))
      } else {
        const d = gridDims(plan.layout, plan.aspect)
        setGridJobId('')
        setFullImageUrl('')
        setXSplits(defaultSplits(d.cols))
        setYSplits(defaultSplits(d.rows))
        setTrimBorderPx(0)
        setSlices([])
        setSplitsDirty(false)
        setCheckedIndices(new Set())
      }
    },
    [defaultAspect, episode],
  )

  // 打开弹窗时拉取当前项目的方案库
  useEffect(() => {
    if (!open || !projectId) return
    let cancelled = false
    setLoadingPlans(true)
    setErrorMsg('')
    setApplyMode(selectedShotIds.length > 0 ? 'fill_existing' : 'create_new')
    void listGridPromptPlans(projectId)
      .then((list) => {
        if (cancelled) return
        setPlans(list)
        if (initialPlanId) {
          const hit = list.find((p) => p.id === initialPlanId)
          if (hit) {
            loadPlanIntoEditor(hit)
            return
          }
        }
        if (list.length > 0) {
          loadPlanIntoEditor(list[0])
        } else {
          loadPlanIntoEditor(null)
        }
      })
      .catch((e) => {
        if (!cancelled) setErrorMsg((e as Error)?.message || '读取方案库失败')
      })
      .finally(() => {
        if (!cancelled) setLoadingPlans(false)
      })
    return () => {
      cancelled = true
    }
  }, [open, projectId, initialPlanId, loadPlanIntoEditor, selectedShotIds.length])

  // Esc 关闭弹窗
  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (pickerOpen) setPickerOpen(false)
        else onClose()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, pickerOpen, onClose])

  // 卸载时中止未完成生图请求
  useEffect(() => {
    return () => {
      genAbortRef.current?.abort()
    }
  }, [])

  // 拖动分割线 Pointer 监听
  useEffect(() => {
    if (!draggingGuide) return
    const onMove = (e: PointerEvent) => {
      const box = stageRef.current?.getBoundingClientRect()
      if (!box || box.width <= 0 || box.height <= 0) return
      if (draggingGuide.axis === 'x') {
        const raw = (e.clientX - box.left) / box.width
        setXSplits((prev) => {
          const next = [...prev]
          const minBound = draggingGuide.idx > 0 ? next[draggingGuide.idx - 1] + 0.05 : 0.05
          const maxBound = draggingGuide.idx < next.length - 1 ? next[draggingGuide.idx + 1] - 0.05 : 0.95
          next[draggingGuide.idx] = Number(Math.max(minBound, Math.min(maxBound, raw)).toFixed(4))
          return next
        })
      } else {
        const raw = (e.clientY - box.top) / box.height
        setYSplits((prev) => {
          const next = [...prev]
          const minBound = draggingGuide.idx > 0 ? next[draggingGuide.idx - 1] + 0.05 : 0.05
          const maxBound = draggingGuide.idx < next.length - 1 ? next[draggingGuide.idx + 1] - 0.05 : 0.95
          next[draggingGuide.idx] = Number(Math.max(minBound, Math.min(maxBound, raw)).toFixed(4))
          return next
        })
      }
      setSplitsDirty(true)
    }
    const onUp = () => setDraggingGuide(null)
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
    return () => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
    }
  }, [draggingGuide])

  const filteredPlans = useMemo(() => {
    const q = search.trim().toLowerCase()
    if (!q) return plans
    return plans.filter((p) => p.title.toLowerCase().includes(q))
  }, [plans, search])

  const handleCreateBlank = async () => {
    if (!projectId) return
    setErrorMsg('')
    try {
      const created = await createGridPromptPlan(projectId, {
        title: `E${String(episode).padStart(2, '0')}-新多宫格 ${plans.length + 1}`,
        layout: '2x2',
        aspect: defaultAspect,
        source: 'manual',
        globalStyle: '',
        cells: ensureCells([], '2x2'),
        refAssets: [],
      })
      setPlans((prev) => [created, ...prev])
      loadPlanIntoEditor(created)
      onToast?.('已新建空白多宫格方案')
    } catch (e) {
      setErrorMsg((e as Error)?.message || '新建方案失败')
    }
  }

  const handleImportFromShots = async () => {
    const sourceShots =
      selectedShotIds.length > 0
        ? episodeShots.filter((s) => selectedShotIds.includes(s.id))
        : episodeShots.slice(0, 9)
    if (!sourceShots.length) {
      setErrorMsg('当前集没有可导入的分镜卡片')
      return
    }
    const nextLayout: GridLayout =
      sourceShots.length <= 4 ? '2x2' : sourceShots.length <= 6 ? '2x3' : '3x3'
    const n = layoutCount(nextLayout)
    const importedCells: GridPlanCell[] = sourceShots.slice(0, n).map((s, idx) => ({
      index: idx + 1,
      shotSize: String(s.size || ''),
      prompt: String(s.keyframe_prompt || s.desc || s.video_prompt || ''),
      dialogue: String(s.dialogue || ''),
    }))
    try {
      const created = await createGridPromptPlan(projectId, {
        title: `E${String(episode).padStart(2, '0')}-画布导入 ${sourceShots[0]?.no || ''} (${nextLayout.replace('x', '×')})`,
        layout: nextLayout,
        aspect: defaultAspect,
        source: 'manual',
        cells: ensureCells(importedCells, nextLayout),
        refAssets,
      })
      setPlans((prev) => [created, ...prev])
      loadPlanIntoEditor(created)
      onToast?.(`已从画布导入 ${Math.min(n, sourceShots.length)} 个分镜提示词`)
    } catch (e) {
      setErrorMsg((e as Error)?.message || '从画布导入失败')
    }
  }

  const handleDuplicatePlan = async (plan: GridPlanRecord) => {
    try {
      const dup = await createGridPromptPlan(projectId, {
        title: `${plan.title} 副本`,
        layout: plan.layout,
        aspect: plan.aspect,
        source: 'manual',
        globalStyle: plan.globalStyle,
        cells: plan.cells,
        refAssets: plan.refAssets,
      })
      setPlans((prev) => [dup, ...prev])
      loadPlanIntoEditor(dup)
      onToast?.('已复制方案')
    } catch (e) {
      setErrorMsg((e as Error)?.message || '复制方案失败')
    }
  }

  const handleCommitRename = async (planId: string) => {
    const nextTitle = renameText.trim()
    setRenamingId('')
    if (!nextTitle) return
    try {
      const updated = await updateGridPromptPlan(projectId, planId, { title: nextTitle })
      setPlans((prev) => prev.map((p) => (p.id === planId ? updated : p)))
      if (activePlanId === planId) setTitle(updated.title)
    } catch (e) {
      setErrorMsg((e as Error)?.message || '重命名失败')
    }
  }

  const handleDeletePlan = async (planId: string) => {
    setConfirmDeleteId('')
    try {
      await deleteGridPromptPlan(projectId, planId)
      const rest = plans.filter((p) => p.id !== planId)
      setPlans(rest)
      if (activePlanId === planId) {
        loadPlanIntoEditor(rest[0] || null)
      }
      onToast?.('已删除方案')
    } catch (e) {
      setErrorMsg((e as Error)?.message || '删除方案失败')
    }
  }

  const handleChangeLayout = (next: GridLayout) => {
    setLayout(next)
    setCells((prev) => ensureCells(prev, next))
    const d = gridDims(next, aspect)
    setXSplits(defaultSplits(d.cols))
    setYSplits(defaultSplits(d.rows))
    setDirty(true)
  }

  const handleChangeAspect = (next: GridAspect) => {
    setAspect(next)
    const d = gridDims(layout, next)
    setXSplits(defaultSplits(d.cols))
    setYSplits(defaultSplits(d.rows))
    setDirty(true)
  }

  const handleCellPatch = (idx: number, patch: Partial<GridPlanCell>) => {
    setCells((prev) => prev.map((c) => (c.index === idx ? { ...c, ...patch } : c)))
    setDirty(true)
  }

  const handleReorderCell = (fromIdx: number, toIdx: number) => {
    if (fromIdx === toIdx) return
    setCells((prev) => {
      const arr = [...prev]
      const fromPos = arr.findIndex((c) => c.index === fromIdx)
      const toPos = arr.findIndex((c) => c.index === toIdx)
      if (fromPos < 0 || toPos < 0) return prev
      const [moved] = arr.splice(fromPos, 1)
      arr.splice(toPos, 0, moved)
      return arr.map((c, i) => ({ ...c, index: i + 1 }))
    })
    setDirty(true)
  }

  const handleToggleRefAsset = (item: GridPlanRefAsset) => {
    setRefAssets((prev) => {
      const exists = prev.some((r) => r.url === item.url)
      if (exists) return prev.filter((r) => r.url !== item.url)
      if (prev.length >= 10) return prev
      return [...prev, item]
    })
    setDirty(true)
  }

  const handleSavePlan = async (): Promise<GridPlanRecord | null> => {
    if (!projectId) return null
    setSaving(true)
    setErrorMsg('')
    try {
      const payload = {
        title: title.trim() || `E${String(episode).padStart(2, '0')}-多宫格方案`,
        layout,
        aspect,
        globalStyle,
        cells: ensureCells(cells, layout),
        refAssets,
      }
      let saved: GridPlanRecord
      if (activePlanId) {
        saved = await updateGridPromptPlan(projectId, activePlanId, {
          ...payload,
          replaceCells: true,
        })
        setPlans((prev) => [saved, ...prev.filter((p) => p.id !== saved.id)])
      } else {
        saved = await createGridPromptPlan(projectId, { ...payload, source: 'manual' })
        setPlans((prev) => [saved, ...prev])
        setActivePlanId(saved.id)
      }
      setDirty(false)
      onToast?.('方案已保存')
      return saved
    } catch (e) {
      setErrorMsg((e as Error)?.message || '保存方案失败')
      return null
    } finally {
      setSaving(false)
    }
  }

  const handleGenerate = async () => {
    if (!projectId || generating) return
    const hasPrompt = cells.some((c) => c.prompt.trim()) || globalStyle.trim()
    if (!hasPrompt) {
      setErrorMsg('请先填写至少一格画面提示词再生成多宫格大图')
      return
    }
    setErrorMsg('')
    setWarnMsg('')
    // 若尚未落库，先自动保存方案以关联 lastJob
    let targetPlanId = activePlanId
    if (!targetPlanId || dirty) {
      const saved = await handleSavePlan()
      if (saved) targetPlanId = saved.id
    }

    genAbortRef.current?.abort()
    const ac = new AbortController()
    genAbortRef.current = ac
    setGenerating(true)
    try {
      const res = await generateStoryboardGrid(
        {
          projectId,
          planId: targetPlanId || undefined,
          layout,
          aspect,
          resolution,
          modelKey: modelKey || undefined,
          globalStyle,
          cells: ensureCells(cells, layout),
          refImageUrls: refAssets.map((a) => a.url),
          refAssets,
        },
        ac.signal,
      )
      setGridJobId(res.gridJobId)
      setFullImageUrl(res.fullImageUrl)
      setXSplits(res.detectedSplits?.x?.length ? res.detectedSplits.x : defaultSplits(res.cols))
      setYSplits(res.detectedSplits?.y?.length ? res.detectedSplits.y : defaultSplits(res.rows))
      setTrimBorderPx(Number(res.trimBorderPx) || 0)
      setSlices(res.slices || [])
      setSplitsDirty(false)
      setCheckedIndices(new Set((res.slices || []).map((s) => s.index)))
      if (res.warning) setWarnMsg(res.warning)

      // 同步刷新左侧方案的 lastJob
      if (targetPlanId) {
        const refreshed = await listGridPromptPlans(projectId).catch(() => null)
        if (refreshed) setPlans(refreshed)
      }
      onToast?.(`多宫格生成并自动切出 ${res.slices.length} 镜`)
    } catch (e) {
      if ((e as Error)?.name !== 'AbortError') {
        setErrorMsg((e as Error)?.message || '多宫格出图失败')
      }
    } finally {
      setGenerating(false)
    }
  }

  const handleReslice = async () => {
    if (!projectId || !gridJobId || reslicing) return
    setReslicing(true)
    setErrorMsg('')
    try {
      const res = await resliceStoryboardGrid({
        projectId,
        gridJobId,
        xSplits,
        ySplits,
        trimBorderPx,
      })
      setXSplits(res.detectedSplits.x)
      setYSplits(res.detectedSplits.y)
      setTrimBorderPx(res.trimBorderPx)
      setSlices(res.slices)
      setSplitsDirty(false)
      setCheckedIndices((prev) => {
        if (prev.size === 0) return new Set(res.slices.map((s) => s.index))
        return prev
      })
      onToast?.('已按新网格线无损重切（0 积分）')
    } catch (e) {
      setErrorMsg((e as Error)?.message || '重新切格失败')
    } finally {
      setReslicing(false)
    }
  }

  const targetShotsForFill = useMemo(() => {
    if (selectedShotIds.length > 0) {
      const selected = episodeShots.filter((s) => selectedShotIds.includes(s.id))
      if (selected.length > 0) return selected
    }
    return episodeShots
  }, [episodeShots, selectedShotIds])

  const checkedSlices = useMemo(
    () => slices.filter((s) => checkedIndices.has(s.index)),
    [slices, checkedIndices],
  )

  const handleApplyToCanvas = async () => {
    if (!projectId || !checkedSlices.length || applying) return
    setApplying(true)
    setErrorMsg('')
    try {
      const mappings = checkedSlices.map((sl, orderIdx) => {
        const cell = cells.find((c) => c.index === sl.index)
        const targetShot = applyMode === 'fill_existing' ? targetShotsForFill[orderIdx] : undefined
        return {
          cellIndex: sl.index,
          ...(targetShot ? { shotId: targetShot.id } : {}),
          imageUrl: sl.url,
          prompt: cell?.prompt || '',
          shotSize: cell?.shotSize || '',
          dialogue: cell?.dialogue || '',
          updatePrompt: updatePromptOnFill,
        }
      })
      if (applyMode === 'fill_existing' && !mappings.some((m) => m.shotId)) {
        setErrorMsg('当前集没有可回填的分镜节点，请切换为「新建连续分镜卡片」')
        setApplying(false)
        return
      }
      const res = await applyStoryboardGrid({
        projectId,
        episode,
        mode: applyMode,
        mappings,
      })
      await onApplied({ mode: res.mode, count: res.appliedCount, shotIds: res.shotIds })
      onToast?.(
        res.mode === 'fill_existing'
          ? `已回填 ${res.appliedCount} 个分镜首帧到画布`
          : `已在第 ${episode} 集新建 ${res.appliedCount} 张连续分镜卡片`,
      )
      onClose()
    } catch (e) {
      setErrorMsg((e as Error)?.message || '应用到画布失败')
    } finally {
      setApplying(false)
    }
  }

  if (!open) return null

  const xBounds = [0, ...xSplits, 1]
  const yBounds = [0, ...ySplits, 1]

  return (
    <div
      className="sg-overlay"
      role="dialog"
      aria-modal="true"
      aria-label="分镜多宫格生成与智能切格工作台"
      data-storyboard-grid-modal
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <div className="sg-modal">
        {/* ---------- 左栏：248px 多宫格提示词方案库 ---------- */}
        <aside className="sg-sidebar">
          <div className="sg-sidebar-head">
            <span className="sg-sidebar-title">
              <LayoutGrid size={15} />
              <span>多宫格方案库</span>
            </span>
            <button
              type="button"
              className="sg-icon-btn"
              onClick={() => void handleCreateBlank()}
              title="新建空白方案"
              aria-label="新建空白方案"
            >
              <Plus size={16} />
            </button>
          </div>

          <div className="sg-sidebar-tools">
            <div className="sg-search-wrap">
              <Search size={13} className="sg-search-ico" />
              <input
                type="text"
                className="sg-search-input"
                placeholder="搜索方案…"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
            </div>
            <button
              type="button"
              className="sg-import-btn"
              onClick={() => void handleImportFromShots()}
              disabled={episodeShots.length === 0}
              title="将画布选中分镜（未选则取当前集前 N 镜）导入为新方案"
            >
              <Import size={13} />
              <span>
                {selectedShotIds.length > 0
                  ? `从画布已选 ${selectedShotIds.length} 镜导入`
                  : '从画布分镜导入'}
              </span>
            </button>
          </div>

          <div className="sg-plan-list" role="listbox" aria-label="多宫格方案列表">
            {loadingPlans ? (
              <div className="sg-plan-empty">正在读取方案库…</div>
            ) : filteredPlans.length === 0 ? (
              <div className="sg-plan-empty">
                {plans.length === 0
                  ? '暂无方案。可点击上方「+」新建，或在创意会话 / Bots 中让专家生成并保存方案。'
                  : '未找到匹配的方案'}
              </div>
            ) : (
              filteredPlans.map((p) => {
                const isActive = p.id === activePlanId
                const isConfirming = confirmDeleteId === p.id
                return (
                  <div
                    key={p.id}
                    role="option"
                    aria-selected={isActive}
                    className={`sg-plan-row ${isActive ? 'is-active' : ''} ${isConfirming ? 'is-confirming' : ''}`}
                    onClick={() => {
                      if (renamingId === p.id) return
                      loadPlanIntoEditor(p)
                    }}
                  >
                    <div className="sg-plan-row-top">
                      {renamingId === p.id ? (
                        <input
                          type="text"
                          className="sg-plan-rename-input"
                          value={renameText}
                          autoFocus
                          onClick={(e) => e.stopPropagation()}
                          onChange={(e) => setRenameText(e.target.value)}
                          onBlur={() => void handleCommitRename(p.id)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') void handleCommitRename(p.id)
                            if (e.key === 'Escape') setRenamingId('')
                          }}
                        />
                      ) : (
                        <span className="sg-plan-name" title={p.title}>
                          {p.title}
                        </span>
                      )}
                      {renamingId !== p.id && (
                        <div className="sg-plan-actions" onClick={(e) => e.stopPropagation()}>
                          <button
                            type="button"
                            className="sg-mini-ico"
                            title="重命名"
                            onClick={() => {
                              setRenamingId(p.id)
                              setRenameText(p.title)
                            }}
                          >
                            <Pencil size={12} />
                          </button>
                          <button
                            type="button"
                            className="sg-mini-ico"
                            title="复制方案"
                            onClick={() => void handleDuplicatePlan(p)}
                          >
                            <Copy size={12} />
                          </button>
                          <button
                            type="button"
                            className="sg-mini-ico is-danger"
                            title="删除方案"
                            onClick={() => setConfirmDeleteId(p.id)}
                          >
                            <Trash2 size={12} />
                          </button>
                        </div>
                      )}
                    </div>
                    <div className="sg-plan-row-meta">
                      <span className="sg-layout-badge">{p.layout.replace('x', '×')}</span>
                      <span className={`sg-source-pill is-${p.source}`}>{sourceLabel(p.source)}</span>
                      <span>{formatRelativeTime(p.updatedAt)}</span>
                    </div>
                    {isConfirming && (
                      <div className="sg-delete-confirm" onClick={(e) => e.stopPropagation()}>
                        <span>确认删除？</span>
                        <div className="sg-delete-confirm-btns">
                          <button
                            type="button"
                            className="sg-tiny-btn"
                            onClick={() => setConfirmDeleteId('')}
                          >
                            取消
                          </button>
                          <button
                            type="button"
                            className="sg-tiny-btn is-danger"
                            onClick={() => void handleDeletePlan(p.id)}
                          >
                            删除
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                )
              })
            )}
          </div>
        </aside>

        {/* ---------- 右栏：编排 + 挂素材 + 出图与智能切格 ---------- */}
        <section className="sg-main">
          {/* 顶栏：44px 单行紧凑条（标题 + 版式 + 画幅 + 模型 + 规格 + 关闭） */}
          <header className="sg-topbar">
            <div className="sg-title-group">
              <input
                type="text"
                className="sg-title-input"
                value={title}
                onChange={(e) => {
                  setTitle(e.target.value)
                  setDirty(true)
                }}
                placeholder="输入多宫格方案名称…"
                aria-label="方案名称"
              />
              {dirty && <span className="sg-dirty-dot" title="有未保存改动" />}
            </div>

            <div className="sg-topbar-right">
              <div className="sg-seg" role="group" aria-label="版式切换">
                {(['2x2', '2x3', '3x3'] as GridLayout[]).map((l) => (
                  <button
                    key={l}
                    type="button"
                    className={`sg-seg-btn ${layout === l ? 'is-active' : ''}`}
                    onClick={() => handleChangeLayout(l)}
                    aria-pressed={layout === l}
                  >
                    {l.replace('x', '×')}
                  </button>
                ))}
              </div>

              <div className="sg-seg" role="group" aria-label="画幅切换">
                {(['16:9', '9:16'] as GridAspect[]).map((a) => (
                  <button
                    key={a}
                    type="button"
                    className={`sg-seg-btn ${aspect === a ? 'is-active' : ''}`}
                    onClick={() => handleChangeAspect(a)}
                    aria-pressed={aspect === a}
                  >
                    {a}
                  </button>
                ))}
              </div>

              <div className="sg-topbar-model">
                <CapModelSelect
                  cap="image"
                  label=""
                  settings={settings}
                  value={modelKey}
                  activeSpec={resolution}
                  onChange={setModelKey}
                  storageKey={STORAGE_MODEL_KEY}
                  compact
                />
              </div>

              <ImageResolutionSelect
                compact
                cap="image"
                settings={settings}
                modelKey={modelKey || undefined}
                value={resolution}
                onChange={setResolution}
                disabled={generating}
                storageKey={STORAGE_RES_KEY}
              />

              <button
                type="button"
                className="sg-icon-btn"
                onClick={onClose}
                title="关闭 (Esc)"
                aria-label="关闭弹窗"
              >
                <X size={16} />
              </button>
            </div>
          </header>

          {/* 36px 折叠条：全局风格与参考素材（默认折叠，释放 78%+ 高度给双栏视口） */}
          <div className={`sg-config-collapsible ${configOpen ? 'is-open' : ''}`}>
            <button
              type="button"
              className="sg-config-toggle"
              onClick={() => setConfigOpen((v) => !v)}
              aria-expanded={configOpen}
              data-sg-config-toggle
            >
              <span className="sg-config-summary">
                <span className="sg-config-summary-title">
                  全局风格 · {refAssets.length} 素材
                </span>
                {globalStyle.trim() ? (
                  <span className="sg-config-summary-preview">{globalStyle.trim()}</span>
                ) : (
                  <span className="sg-config-summary-hint">点击展开设置全格画风与角色/场景参考图</span>
                )}
              </span>
              <span className="sg-config-caret">
                {configOpen ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
              </span>
            </button>

            {configOpen && (
              <div className="sg-config-bar">
                <div className="sg-config-row">
                  <div className="sg-style-field">
                    <span className="sg-field-label">全局一致性</span>
                    <input
                      type="text"
                      className="sg-style-input"
                      value={globalStyle}
                      onChange={(e) => {
                        setGlobalStyle(e.target.value)
                        setDirty(true)
                      }}
                      placeholder="锁死全格画风、光影、服装与色调（如：赛博雨夜霓虹冷暖对比、电影感暗调）"
                    />
                  </div>
                </div>

                <div className="sg-refs-row">
                  <span className="sg-field-label">参考素材</span>
                  {refAssets.map((a) => (
                    <span key={a.url} className="sg-ref-chip" title={`${a.kind}：${a.label}`}>
                      <img src={a.url} alt={a.label} className="sg-ref-thumb" />
                      <span className="sg-ref-chip-label">
                        {a.kind}:{a.label}
                      </span>
                      <button
                        type="button"
                        className="sg-ref-chip-rm"
                        aria-label={`移除参考 ${a.label}`}
                        onClick={() => {
                          setRefAssets((prev) => prev.filter((x) => x.url !== a.url))
                          setDirty(true)
                        }}
                      >
                        <X size={11} />
                      </button>
                    </span>
                  ))}
                  <button
                    type="button"
                    className="sg-add-ref-btn"
                    onClick={() => setPickerOpen(true)}
                  >
                    <ImagePlus size={13} />
                    <span>+ 添加角色/场景/道具</span>
                  </button>
                </div>
              </div>
            )}
          </div>

          {errorMsg && (
            <div className="sg-banner-err" role="alert">
              <span>{errorMsg}</span>
              <button type="button" className="sg-mini-ico" onClick={() => setErrorMsg('')}>
                <X size={12} />
              </button>
            </div>
          )}
          {warnMsg && <div className="sg-banner-warn">{warnMsg}</div>}

          {/* 中部双栏：左 1–N 格提示词编排 + 右 大图与智能切格 */}
          <div className="sg-body">
            {/* 左半区：逐格提示词 */}
            <div className="sg-pane sg-pane-left">
              <div className="sg-pane-head">
                <span className="sg-pane-title">
                  逐格提示词编排（1–{cells.length} 格）
                </span>
                <span className="sg-pane-sub">拖拽卡片手柄可调整顺序</span>
              </div>
              <div className="sg-cells-scroll">
                <div className="sg-cells-grid">
                  {cells.map((cell) => (
                    <div
                      key={cell.index}
                      className={`sg-cell-card ${dragCellIdx === cell.index ? 'is-dragging' : ''} ${
                        dropCellIdx === cell.index && dragCellIdx !== cell.index ? 'is-drop-target' : ''
                      }`}
                      draggable
                      onDragStart={() => setDragCellIdx(cell.index)}
                      onDragOver={(e) => {
                        e.preventDefault()
                        setDropCellIdx(cell.index)
                      }}
                      onDragLeave={() => {
                        if (dropCellIdx === cell.index) setDropCellIdx(null)
                      }}
                      onDrop={(e) => {
                        e.preventDefault()
                        if (dragCellIdx !== null) handleReorderCell(dragCellIdx, cell.index)
                        setDragCellIdx(null)
                        setDropCellIdx(null)
                      }}
                      onDragEnd={() => {
                        setDragCellIdx(null)
                        setDropCellIdx(null)
                      }}
                    >
                      <div className="sg-cell-head">
                        <div className="sg-cell-head-left">
                          <span className="sg-cell-num">{String(cell.index).padStart(2, '0')}</span>
                          <select
                            className="sg-size-select"
                            value={cell.shotSize}
                            onChange={(e) => handleCellPatch(cell.index, { shotSize: e.target.value })}
                            aria-label={`第 ${cell.index} 格景别`}
                          >
                            {SHOT_SIZES.map((sz) => (
                              <option key={sz || 'none'} value={sz}>
                                {sz || '景别'}
                              </option>
                            ))}
                          </select>
                        </div>
                        <span className="sg-drag-handle" title="拖拽排序">
                          <GripVertical size={13} />
                        </span>
                      </div>
                      <textarea
                        className="sg-cell-textarea"
                        rows={3}
                        value={cell.prompt}
                        onChange={(e) => handleCellPatch(cell.index, { prompt: e.target.value })}
                        placeholder={`第 ${cell.index} 格画面描述（主体动作、构图、光线…）`}
                      />
                      <input
                        type="text"
                        className="sg-cell-dialogue"
                        value={cell.dialogue}
                        onChange={(e) => handleCellPatch(cell.index, { dialogue: e.target.value })}
                        placeholder="台词备注（可选，不会绘制文字）"
                      />
                    </div>
                  ))}
                </div>
              </div>
            </div>

            {/* 右半区：大图预览与可拖动切格参考线 */}
            <div className="sg-pane">
              <div className="sg-pane-head">
                <span className="sg-pane-title">
                  多宫格预览 & 智能切格（{dims.rows}×{dims.cols}）
                </span>
                {fullImageUrl && (
                  <button
                    type="button"
                    className="sg-btn-ghost"
                    onClick={() => setShowGuides((v) => !v)}
                  >
                    {showGuides ? <EyeOff size={12} /> : <Eye size={12} />}
                    <span>{showGuides ? '隐藏参考线' : '显示参考线'}</span>
                  </button>
                )}
              </div>

              <div className="sg-preview-scroll">
                {!fullImageUrl ? (
                  <div className="sg-empty-stage">
                    <div
                      className={`sg-wireframe ${aspect === '9:16' ? 'is-portrait' : ''}`}
                      style={{ gridTemplateColumns: `repeat(${dims.cols}, minmax(0, 1fr))` }}
                    >
                      {Array.from({ length: dims.cols * dims.rows }, (_, i) => (
                        <div key={i} className="sg-wireframe-cell">
                          {String(i + 1).padStart(2, '0')}
                        </div>
                      ))}
                    </div>
                    <div className="sg-empty-hint">
                      点击下方「生成多宫格大图」，一次生成 {dims.cols * dims.rows} 张画风与角色高度一致的连贯分镜，并自动识别分割线切除黑边。
                    </div>
                  </div>
                ) : (
                  <>
                    <div className="sg-stage-box" ref={stageRef}>
                      <img src={fullImageUrl} alt="多宫格生成大图" className="sg-full-img" />
                      <div className="sg-stage-overlay">
                        {/* 每一格勾选遮罩 */}
                        {Array.from({ length: dims.rows }, (_, r) =>
                          Array.from({ length: dims.cols }, (_, c) => {
                            const idx = r * dims.cols + c + 1
                            const x0 = xBounds[c] ?? c / dims.cols
                            const x1 = xBounds[c + 1] ?? (c + 1) / dims.cols
                            const y0 = yBounds[r] ?? r / dims.rows
                            const y1 = yBounds[r + 1] ?? (r + 1) / dims.rows
                            const checked = checkedIndices.has(idx)
                            return (
                              <div
                                key={idx}
                                className={`sg-cell-overlay ${checked ? '' : 'is-unchecked'}`}
                                style={{
                                  left: `${x0 * 100}%`,
                                  top: `${y0 * 100}%`,
                                  width: `${Math.max(0, x1 - x0) * 100}%`,
                                  height: `${Math.max(0, y1 - y0) * 100}%`,
                                }}
                              >
                                <button
                                  type="button"
                                  className={`sg-cell-check ${checked ? 'is-checked' : ''}`}
                                  onClick={() => {
                                    setCheckedIndices((prev) => {
                                      const next = new Set(prev)
                                      if (next.has(idx)) next.delete(idx)
                                      else next.add(idx)
                                      return next
                                    })
                                  }}
                                  title={checked ? '点击取消选中此格' : '点击选中此格'}
                                >
                                  {checked && <Check size={10} />}
                                  <span>{String(idx).padStart(2, '0')}</span>
                                </button>
                              </div>
                            )
                          }),
                        )}

                        {/* 可拖动竖向分割线 */}
                        {showGuides &&
                          xSplits.map((frac, idx) => (
                            <div
                              key={`vx-${idx}`}
                              className={`sg-guide-v ${
                                draggingGuide?.axis === 'x' && draggingGuide.idx === idx ? 'is-dragging' : ''
                              }`}
                              style={{ left: `${frac * 100}%` }}
                              onPointerDown={(e) => {
                                e.preventDefault()
                                setDraggingGuide({ axis: 'x', idx })
                              }}
                              title="左右拖动微调竖向分割线（0 积分无损重切）"
                            >
                              <span className="sg-guide-tag">{Math.round(frac * 100)}%</span>
                            </div>
                          ))}

                        {/* 可拖动横向分割线 */}
                        {showGuides &&
                          ySplits.map((frac, idx) => (
                            <div
                              key={`hy-${idx}`}
                              className={`sg-guide-h ${
                                draggingGuide?.axis === 'y' && draggingGuide.idx === idx ? 'is-dragging' : ''
                              }`}
                              style={{ top: `${frac * 100}%` }}
                              onPointerDown={(e) => {
                                e.preventDefault()
                                setDraggingGuide({ axis: 'y', idx })
                              }}
                              title="上下拖动微调横向分割线（0 积分无损重切）"
                            >
                              <span className="sg-guide-tag">{Math.round(frac * 100)}%</span>
                            </div>
                          ))}
                      </div>
                    </div>

                    {/* 智能切格状态与 0 积分重切工具条 */}
                    <div className="sg-slice-bar">
                      <span className="sg-slice-status">
                        已自动识别分割线并去边 · 已选 {checkedSlices.length}/{slices.length} 格
                      </span>
                      <div className="sg-slice-controls">
                        <label className="sg-check-inline">
                          <span>收边(px)</span>
                          <input
                            type="number"
                            min={0}
                            max={60}
                            className="sg-trim-input"
                            value={trimBorderPx}
                            onChange={(e) => {
                              setTrimBorderPx(Math.max(0, Math.min(60, Number(e.target.value) || 0)))
                              setSplitsDirty(true)
                            }}
                          />
                        </label>
                        <button
                          type="button"
                          className="sg-btn-ghost"
                          disabled={!gridJobId || reslicing}
                          onClick={() => void handleReslice()}
                          title="按当前参考线坐标无损重新切格，不消耗积分"
                        >
                          {reslicing ? <Loader2 size={12} className="sg-spin" /> : <Scissors size={12} />}
                          <span>{splitsDirty ? '重新切格 (0 积分)*' : '重新切格 (0 积分)'}</span>
                        </button>
                      </div>
                    </div>

                    {/* 切出的干净单镜图预览 */}
                    {slices.length > 0 && (
                      <div className="sg-slices-grid">
                        {slices.map((sl) => {
                          const checked = checkedIndices.has(sl.index)
                          return (
                            <div
                              key={sl.url}
                              className={`sg-slice-thumb-card ${checked ? 'is-checked' : ''}`}
                              onClick={() => {
                                setCheckedIndices((prev) => {
                                  const next = new Set(prev)
                                  if (next.has(sl.index)) next.delete(sl.index)
                                  else next.add(sl.index)
                                  return next
                                })
                              }}
                            >
                              <img
                                src={sl.url}
                                alt={`切格 ${sl.index}`}
                                className={`sg-slice-thumb-img ${aspect === '9:16' ? 'is-portrait' : ''}`}
                              />
                              <div className="sg-slice-thumb-foot">
                                <span>#{String(sl.index).padStart(2, '0')}</span>
                                <span>
                                  {sl.width}×{sl.height}
                                </span>
                              </div>
                            </div>
                          )
                        })}
                      </div>
                    )}
                  </>
                )}
              </div>
            </div>
          </div>

          {/* 吸底操作栏 */}
          <footer className="sg-footer">
            <div className="sg-footer-left">
              <button
                type="button"
                className="sg-btn"
                disabled={saving}
                onClick={() => void handleSavePlan()}
              >
                {saving ? <Loader2 size={14} className="sg-spin" /> : <Save size={14} />}
                <span>{saving ? '保存中…' : '保存方案'}</span>
              </button>
            </div>

            <div className="sg-footer-right">
              <button
                type="button"
                className="sg-btn sg-btn-contrast"
                disabled={generating}
                onClick={() => void handleGenerate()}
              >
                {generating ? <Loader2 size={14} className="sg-spin" /> : <Sparkles size={14} />}
                <span>{generating ? '生成并智能切格中…' : '生成多宫格大图'}</span>
                {activePriceLabel && !generating && (
                  <span className="sg-price-tag">({activePriceLabel})</span>
                )}
              </button>

              <select
                className="sg-apply-mode"
                value={applyMode}
                onChange={(e) => setApplyMode(e.target.value as 'create_new' | 'fill_existing')}
                aria-label="落盘模式"
              >
                <option value="create_new">新建连续分镜卡片</option>
                <option value="fill_existing">
                  回填已有分镜首帧（{selectedShotIds.length > 0 ? `已选 ${selectedShotIds.length} 镜` : `本集 ${episodeShots.length} 镜`}）
                </option>
              </select>

              {applyMode === 'fill_existing' && (
                <label className="sg-check-inline" title="勾选后同时把对应格的提示词写入分镜卡片">
                  <input
                    type="checkbox"
                    checked={updatePromptOnFill}
                    onChange={(e) => setUpdatePromptOnFill(e.target.checked)}
                  />
                  <span>同步提示词</span>
                </label>
              )}

              <button
                type="button"
                className="sg-btn sg-btn-accent"
                disabled={checkedSlices.length === 0 || applying}
                onClick={() => void handleApplyToCanvas()}
              >
                {applying ? <Loader2 size={14} className="sg-spin" /> : <Check size={14} />}
                <span>
                  {applying
                    ? '应用中…'
                    : `一键应用到画布${checkedSlices.length > 0 ? ` (${checkedSlices.length}镜)` : ''}`}
                </span>
              </button>
            </div>
          </footer>
        </section>

        {/* 参考素材选择浮层 */}
        {pickerOpen && (
          <div
            className="sg-picker-backdrop"
            onMouseDown={(e) => {
              if (e.target === e.currentTarget) setPickerOpen(false)
            }}
          >
            <div className="sg-picker-card">
              <div className="sg-picker-head">
                <span>从项目素材库选择参考图（最多 10 张）</span>
                <button type="button" className="sg-icon-btn" onClick={() => setPickerOpen(false)}>
                  <X size={15} />
                </button>
              </div>
              <div className="sg-picker-body">
                {availableAssets.length === 0 ? (
                  <div className="sg-plan-empty" style={{ gridColumn: '1 / -1' }}>
                    当前项目尚无角色图、场景/道具设定图或画布图片素材。先到「素材」页生成角色四视图或设定图，即可在此自由挂载。
                  </div>
                ) : (
                  availableAssets.map((item) => {
                    const selected = refAssets.some((r) => r.url === item.url)
                    return (
                      <button
                        key={item.id}
                        type="button"
                        className={`sg-picker-item ${selected ? 'is-selected' : ''}`}
                        onClick={() => handleToggleRefAsset(item)}
                      >
                        <img src={item.url} alt={item.label} className="sg-picker-img" />
                        <div className="sg-picker-meta">
                          <span className="sg-picker-kind">{item.kind}</span>
                          <span className="sg-picker-name">{item.label}</span>
                        </div>
                      </button>
                    )
                  })
                )}
              </div>
              <div className="sg-picker-foot">
                <span>已挂载 {refAssets.length} / 10 张参考图</span>
                <button
                  type="button"
                  className="sg-btn sg-btn-accent"
                  onClick={() => setPickerOpen(false)}
                >
                  完成
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
