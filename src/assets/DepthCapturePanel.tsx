import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  AlertCircle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Download,
  FileVideo,
  FolderPlus,
  Layers,
  Loader2,
  Pause,
  Play,
  RefreshCw,
  RotateCcw,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  Upload,
  X,
} from 'lucide-react'
import ProjectVideoPicker, {
  filterProjectVideos,
  type ProjectVideoItem,
} from '../promptLens/ProjectVideoPicker'
import './depthCapture.css'

const DEFAULT_GRADIO_URL = 'https://depth-anything-video-depth-anything.hf.space'
const POLL_INTERVAL_MS = 1800

export type DepthCaptureProjectVideo = {
  id: string
  title: string
  url: string
  source?: 'asset' | 'shot'
  note?: string
}

type Props = {
  projectName?: string
  projectVideos?: DepthCaptureProjectVideo[]
  initialVideoUrl?: string
  onLibrarySaved?: () => void | Promise<void>
  onAddAssetCard?: (asset: { kind: 'video'; title: string; url: string; note?: string }) => void
  toast: (msg: string) => void
}

type CaptureEngine = 'depth' | 'dwpose'
type JobStatus = 'queued' | 'uploading' | 'processing' | 'downloading' | 'done' | 'failed'
type DepthModelId = 'small' | 'large'

type DwposeModelsStatus = {
  ortReady: boolean
  ready: boolean
  downloading: boolean
  progress: number
  downloadedBytes: number
  totalBytes: number
  currentModel: string | null
  error: string | null
}

type DepthModelStatus = {
  id: DepthModelId
  label: string
  ready: boolean
  sizeBytes: number
  source: 'bundled' | 'downloaded' | null
  downloading: boolean
  progress: number
  downloadedBytes: number
  totalBytes: number
  error: string | null
}

type DepthCaptureConfig = {
  defaultGradioUrl: string
  gradioUrl: string
  reachable: boolean
  status: string
  message: string
  latencyMs?: number
  models?: Record<DepthModelId, DepthModelStatus>
  dwpose?: DwposeModelsStatus
}

type DepthCaptureJob = {
  id: string
  title: string
  engine: CaptureEngine
  status: JobStatus
  progress?: number
  message?: string
  error?: string
  sourceVideoUrl: string
  depthVideoUrl: string
  createdAt: string
  startedAt?: string
  finishedAt?: string
  elapsedMs?: number
  fileSize?: number
  gradioUrl?: string
  maxLen?: number
  targetFps?: number
  grayscale?: boolean
}

type InputMode = 'upload' | 'project'

const ACTIVE_STATUSES = new Set<JobStatus>(['queued', 'uploading', 'processing', 'downloading'])

const STAGE_STEPS: { id: JobStatus; label: string }[] = [
  { id: 'queued', label: '排队' },
  { id: 'uploading', label: '上传' },
  { id: 'processing', label: '推理' },
  { id: 'downloading', label: '回传' },
]

function isActiveStatus(status: JobStatus): boolean {
  return ACTIVE_STATUSES.has(status)
}

function normalizeStatus(raw: unknown): JobStatus {
  const s = String(raw || '').toLowerCase().trim()
  if (s === 'queued' || s === 'pending' || s === 'waiting') return 'queued'
  if (s === 'uploading' || s === 'upload') return 'uploading'
  if (s === 'processing' || s === 'running' || s === 'inferring' || s === 'predicting') return 'processing'
  if (s === 'downloading' || s === 'download' || s === 'saving') return 'downloading'
  if (s === 'done' || s === 'completed' || s === 'succeeded' || s === 'success') return 'done'
  if (s === 'failed' || s === 'error' || s === 'cancelled' || s === 'canceled') return 'failed'
  return 'queued'
}

function statusLabel(status: JobStatus): string {
  switch (status) {
    case 'queued':
      return '排队中'
    case 'uploading':
      return '上传中'
    case 'processing':
      return '推理中'
    case 'downloading':
      return '下载中'
    case 'done':
      return '已完成'
    case 'failed':
      return '失败'
  }
}

function statusBadgeClass(status: JobStatus): string {
  switch (status) {
    case 'done':
      return 'is-ok'
    case 'failed':
      return 'is-error'
    case 'queued':
      return 'is-warn'
    default:
      return 'is-accent'
  }
}

function normalizeConfig(raw: Record<string, unknown>): DepthCaptureConfig {
  const probe =
    raw.probe && typeof raw.probe === 'object' ? (raw.probe as Record<string, unknown>) : null
  const defaultGradioUrl =
    String(raw.defaultGradioUrl || raw.default_gradio_url || DEFAULT_GRADIO_URL).trim() ||
    DEFAULT_GRADIO_URL
  const gradioUrl =
    String(raw.gradioUrl || raw.gradio_url || raw.url || defaultGradioUrl).trim() ||
    defaultGradioUrl
  const statusStr = String(raw.status ?? probe?.status ?? '').trim()
  const lower = statusStr.toLowerCase()

  let reachable = false
  if (probe && typeof probe.reachable === 'boolean') {
    reachable = probe.reachable && probe.ok !== false
  } else if (typeof raw.reachable === 'boolean') {
    reachable = raw.reachable
  } else if (typeof raw.connected === 'boolean') {
    reachable = raw.connected
  } else if (['online', 'connected', 'ok', 'ready', 'healthy'].includes(lower)) {
    reachable = true
  } else if (['offline', 'disconnected', 'error', 'unreachable', 'failed'].includes(lower)) {
    reachable = false
  } else if (typeof raw.ok === 'boolean') {
    reachable = raw.ok
  }

  const message = String(probe?.error || raw.message || raw.error || '').trim()
  const latencyMs =
    typeof probe?.latencyMs === 'number'
      ? probe.latencyMs
      : typeof raw.latencyMs === 'number'
        ? raw.latencyMs
        : undefined

  const rawModels =
    raw.models && typeof raw.models === 'object'
      ? (raw.models as Record<DepthModelId, DepthModelStatus>)
      : undefined
  const rawDwpose =
    raw.dwpose && typeof raw.dwpose === 'object'
      ? (raw.dwpose as DwposeModelsStatus)
      : undefined

  return {
    defaultGradioUrl,
    gradioUrl,
    reachable,
    status: statusStr || (reachable ? 'connected' : 'unreachable'),
    message,
    latencyMs,
    models: rawModels,
    dwpose: rawDwpose,
  }
}

function normalizeJob(raw: Record<string, unknown>): DepthCaptureJob {
  const id = String(raw.id || raw.jobId || raw.job_id || '').trim()
  const status = normalizeStatus(raw.status || raw.state)
  const params = (raw.params && typeof raw.params === 'object' ? raw.params : {}) as Record<string, unknown>
  const rawEngine = String(raw.engine || params.engine || 'depth').toLowerCase().trim()
  const engine: CaptureEngine = rawEngine === 'dwpose' || rawEngine === 'pose' ? 'dwpose' : 'depth'

  const sourceVideoUrl = String(
    raw.sourceVideoUrl ||
      raw.source_video_url ||
      raw.inputVideoUrl ||
      raw.input_video_url ||
      raw.inputUrl ||
      raw.sourceUrl ||
      raw.videoUrl ||
      '',
  ).trim()

  const depthVideoUrl = String(
    raw.depthVideoUrl ||
      raw.depth_video_url ||
      raw.grayVideoUrl ||
      raw.outputVideoUrl ||
      raw.output_video_url ||
      raw.outputUrl ||
      raw.resultVideoUrl ||
      raw.resultUrl ||
      '',
  ).trim()

  const title = String(
    raw.title ||
      raw.name ||
      raw.fileName ||
      raw.filename ||
      raw.originalName ||
      fileNameOf(sourceVideoUrl) ||
      id ||
      '深度捕捉任务',
  ).trim()

  let elapsedMs: number | undefined
  if (typeof raw.elapsedMs === 'number' && Number.isFinite(raw.elapsedMs)) {
    elapsedMs = raw.elapsedMs
  } else if (typeof raw.durationMs === 'number' && Number.isFinite(raw.durationMs)) {
    elapsedMs = raw.durationMs
  } else if (typeof raw.elapsedSeconds === 'number' && Number.isFinite(raw.elapsedSeconds)) {
    elapsedMs = Math.round(raw.elapsedSeconds * 1000)
  }

  const rawProgress = typeof raw.progress === 'number' && Number.isFinite(raw.progress) ? raw.progress : undefined
  const progress =
    rawProgress !== undefined
      ? rawProgress > 0 && rawProgress < 1
        ? Math.round(rawProgress * 100)
        : Math.max(0, Math.min(100, Math.round(rawProgress)))
      : undefined

  const maxLenVal = raw.maxLen ?? raw.max_len ?? params.maxLen ?? params.max_len
  const targetFpsVal = raw.targetFps ?? raw.target_fps ?? params.targetFps ?? params.target_fps
  const grayscaleVal = raw.grayscale ?? params.grayscale

  return {
    id,
    title,
    engine,
    status,
    progress,
    message: String(raw.message || raw.progressMessage || raw.stageText || raw.detail || '').trim() || undefined,
    error:
      String(raw.error || raw.errorMessage || (status === 'failed' ? raw.message || '' : '')).trim() ||
      undefined,
    sourceVideoUrl,
    depthVideoUrl,
    createdAt: String(raw.createdAt || raw.created_at || '').trim(),
    startedAt: String(raw.startedAt || raw.started_at || '').trim() || undefined,
    finishedAt: String(raw.finishedAt || raw.finished_at || '').trim() || undefined,
    elapsedMs,
    fileSize:
      typeof raw.fileSize === 'number'
        ? raw.fileSize
        : typeof raw.inputFileSize === 'number'
          ? raw.inputFileSize
          : typeof raw.size === 'number'
            ? raw.size
            : undefined,
    gradioUrl: String(raw.gradioUrl || raw.gradio_url || params.gradioUrl || '').trim() || undefined,
    maxLen:
      typeof maxLenVal === 'number'
        ? maxLenVal
        : maxLenVal !== '' && maxLenVal !== undefined && maxLenVal !== null && Number.isFinite(Number(maxLenVal))
          ? Number(maxLenVal)
          : undefined,
    targetFps:
      typeof targetFpsVal === 'number'
        ? targetFpsVal
        : targetFpsVal !== '' &&
            targetFpsVal !== undefined &&
            targetFpsVal !== null &&
            Number.isFinite(Number(targetFpsVal))
          ? Number(targetFpsVal)
          : undefined,
    grayscale:
      typeof grayscaleVal === 'boolean'
        ? grayscaleVal
        : grayscaleVal === 'true'
          ? true
          : grayscaleVal === 'false'
            ? false
            : undefined,
  }
}

function fileNameOf(url: string): string {
  if (!url) return ''
  const clean = url.split('?')[0]
  const part = clean.split('/').pop() || clean
  try {
    return decodeURIComponent(part)
  } catch {
    return part
  }
}

function formatDurationMs(ms?: number): string {
  if (ms == null || !Number.isFinite(ms) || ms < 0) return '--'
  const totalSec = Math.floor(ms / 1000)
  const mins = Math.floor(totalSec / 60)
  const secs = totalSec % 60
  if (mins > 0) return `${mins}m${String(secs).padStart(2, '0')}s`
  if (ms < 10_000) return `${(ms / 1000).toFixed(1)}s`
  return `${totalSec}s`
}

function formatTimecode(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '00:00'
  const totalSec = Math.floor(seconds)
  const mins = Math.floor(totalSec / 60)
  const secs = totalSec % 60
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`
}

function computeJobElapsedMs(job: DepthCaptureJob, nowMs: number): number | undefined {
  if (!isActiveStatus(job.status)) {
    if (job.elapsedMs != null) return job.elapsedMs
    if (job.startedAt && job.finishedAt) {
      const diff = Date.parse(job.finishedAt) - Date.parse(job.startedAt)
      if (Number.isFinite(diff) && diff >= 0) return diff
    }
    if (job.createdAt && job.finishedAt) {
      const diff = Date.parse(job.finishedAt) - Date.parse(job.createdAt)
      if (Number.isFinite(diff) && diff >= 0) return diff
    }
    return undefined
  }
  const base = Date.parse(job.startedAt || job.createdAt)
  if (Number.isFinite(base)) {
    return Math.max(0, nowMs - base)
  }
  return job.elapsedMs
}

function downloadNameForJob(job: DepthCaptureJob): string {
  const base = (job.title || job.id || 'depth-video')
    .replace(/\.[^.]+$/, '')
    .replace(/[\\/:*?"<>|]+/g, '_')
    .trim()
  return `${base || 'depth-video'}_depth.mp4`
}

async function apiFetch(input: string, init?: RequestInit): Promise<Response> {
  return fetch(input, { ...init, credentials: 'include' })
}

async function readJson(res: Response): Promise<Record<string, unknown>> {
  const text = await res.text()
  let parsed: unknown = null
  if (text) {
    try {
      parsed = JSON.parse(text)
    } catch {
      if (!res.ok) throw new Error(`请求失败（HTTP ${res.status}）`)
      throw new Error(`服务端返回了非 JSON 响应（HTTP ${res.status}）`)
    }
  }
  const obj = (parsed && typeof parsed === 'object' ? parsed : {}) as Record<string, unknown>
  if (!res.ok) {
    throw new Error(String(obj.message || obj.error || `请求失败（HTTP ${res.status}）`))
  }
  return obj
}

export default function DepthCapturePanel({
  projectName = '',
  projectVideos = [],
  initialVideoUrl = '',
  onLibrarySaved,
  onAddAssetCard,
  toast,
}: Props) {
  // ---- 双引擎模式 ----
  const [engine, setEngine] = useState<CaptureEngine>('depth')
  const [drawBody, setDrawBody] = useState(true)
  const [drawHands, setDrawHands] = useState(true)
  const [drawFace, setDrawFace] = useState(true)
  const [dwposeState, setDwposeState] = useState<DwposeModelsStatus | null>(null)
  const [savingToLibrary, setSavingToLibrary] = useState(false)

  // ---- 配置与连通状态 ----
  const [config, setConfig] = useState<DepthCaptureConfig | null>(null)
  const [configLoading, setConfigLoading] = useState(true)
  const [configOpen, setConfigOpen] = useState(false)
  const [gradioUrlInput, setGradioUrlInput] = useState('')
  const [maxLen, setMaxLen] = useState(0)
  const [targetFps, setTargetFps] = useState(-1)
  const [grayscale, setGrayscale] = useState(false)
  const [depthModel, setDepthModel] = useState<DepthModelId>('small')
  const [modelsState, setModelsState] = useState<Record<DepthModelId, DepthModelStatus> | null>(null)
  const [jobTitle, setJobTitle] = useState('')

  // ---- 输入区 ----
  const [inputMode, setInputMode] = useState<InputMode>(() => (initialVideoUrl ? 'project' : 'upload'))
  const [localFile, setLocalFile] = useState<File | null>(null)
  const [localPreviewUrl, setLocalPreviewUrl] = useState('')
  const [selectedProjectUrl, setSelectedProjectUrl] = useState(() => initialVideoUrl || '')
  const [dragging, setDragging] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const fileInputRef = useRef<HTMLInputElement | null>(null)
  const dragDepthRef = useRef(0)

  // ---- 历史作业与轮询 ----
  const [jobs, setJobs] = useState<DepthCaptureJob[]>([])
  const [jobsLoading, setJobsLoading] = useState(true)
  const [selectedJobId, setSelectedJobId] = useState('')
  const [nowMs, setNowMs] = useState(() => Date.now())

  // ---- 删除确认弹窗 ----
  const [deleteTarget, setDeleteTarget] = useState<DepthCaptureJob | null>(null)
  const [deleting, setDeleting] = useState(false)

  // ---- 双屏同步播放 ----
  const origVideoRef = useRef<HTMLVideoElement | null>(null)
  const depthVideoRef = useRef<HTMLVideoElement | null>(null)
  const [syncTime, setSyncTime] = useState(0)
  const [syncDuration, setSyncDuration] = useState(0)
  const [syncPlaying, setSyncPlaying] = useState(false)

  const defaultGradioUrl = config?.defaultGradioUrl || DEFAULT_GRADIO_URL
  const effectiveGradioUrl = gradioUrlInput.trim() || config?.gradioUrl || defaultGradioUrl

  const pickerVideos = useMemo<ProjectVideoItem[]>(() => {
    const mapped: ProjectVideoItem[] = projectVideos.map((v) => ({
      name: fileNameOf(v.url) || v.title,
      url: v.url,
      size: 0,
      mtime: 0,
      displayTitle: v.title,
      sourceHint: v.source,
    }))
    return filterProjectVideos(mapped)
  }, [projectVideos])

  const selectedProjectVideo = useMemo(() => {
    if (!selectedProjectUrl) return null
    if (!pickerVideos.some((v) => v.url === selectedProjectUrl)) return null
    return projectVideos.find((v) => v.url === selectedProjectUrl) || null
  }, [pickerVideos, projectVideos, selectedProjectUrl])

  const selectedJob = useMemo(
    () => jobs.find((j) => j.id === selectedJobId) || null,
    [jobs, selectedJobId],
  )

  useEffect(() => {
    if (!localFile) {
      setLocalPreviewUrl('')
      return
    }
    const url = URL.createObjectURL(localFile)
    setLocalPreviewUrl(url)
    return () => {
      URL.revokeObjectURL(url)
    }
  }, [localFile])

  useEffect(() => {
    if (!initialVideoUrl) return
    setInputMode('project')
    setSelectedProjectUrl(initialVideoUrl)
    setJobTitle('')
  }, [initialVideoUrl])

  useEffect(() => {
    if (!pickerVideos.length) {
      setSelectedProjectUrl('')
      return
    }
    if (!selectedProjectUrl || !pickerVideos.some((v) => v.url === selectedProjectUrl)) {
      setSelectedProjectUrl(pickerVideos[0].url)
    }
  }, [pickerVideos, selectedProjectUrl])

  const loadConfig = useCallback(
    async (customUrl?: string) => {
      setConfigLoading(true)
      try {
        const qs = new URLSearchParams({ probe: '1' })
        if (customUrl?.trim()) qs.set('gradioUrl', customUrl.trim())
        const res = await apiFetch(`/api/depth-capture/config?${qs.toString()}`)
        const data = await readJson(res)
        const normalized = normalizeConfig(data)
        setConfig(normalized)
        if (normalized.models) setModelsState(normalized.models)
        if (normalized.dwpose) setDwposeState(normalized.dwpose)
        if (!customUrl && !gradioUrlInput) {
          setGradioUrlInput(normalized.gradioUrl)
        }
      } catch (e) {
        const msg = (e as Error).message || '无法读取深度捕捉服务状态'
        setConfig({
          defaultGradioUrl: DEFAULT_GRADIO_URL,
          gradioUrl: customUrl?.trim() || DEFAULT_GRADIO_URL,
          reachable: false,
          status: 'unreachable',
          message: msg,
        })
      } finally {
        setConfigLoading(false)
      }
    },
    [gradioUrlInput],
  )

  const loadJobs = useCallback(
    async (opts?: { silent?: boolean; preferId?: string }) => {
      if (!opts?.silent) setJobsLoading(true)
      try {
        const res = await apiFetch('/api/depth-capture/jobs')
        const data = await readJson(res)
        const rawList = Array.isArray(data)
          ? data
          : Array.isArray(data.jobs)
            ? data.jobs
            : Array.isArray(data.items)
              ? data.items
              : []
        const list = rawList
          .filter((x): x is Record<string, unknown> => Boolean(x && typeof x === 'object'))
          .map(normalizeJob)
          .filter((j) => Boolean(j.id))
          .sort((a, b) => Date.parse(b.createdAt || '') - Date.parse(a.createdAt || ''))
        setJobs(list)
        setSelectedJobId((prev) => {
          if (opts?.preferId && list.some((j) => j.id === opts.preferId)) return opts.preferId
          if (prev && list.some((j) => j.id === prev)) return prev
          return list[0]?.id || ''
        })
      } catch (e) {
        if (!opts?.silent) {
          toast((e as Error).message || '读取深度捕捉历史失败')
        }
      } finally {
        if (!opts?.silent) setJobsLoading(false)
      }
    },
    [toast],
  )

  useEffect(() => {
    void loadConfig()
    void loadJobs()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const selectedIsActive = Boolean(selectedJob && isActiveStatus(selectedJob.status))
  const anyJobActive = useMemo(() => jobs.some((j) => isActiveStatus(j.status)), [jobs])

  const anyModelDownloading = Boolean(
    modelsState?.small?.downloading || modelsState?.large?.downloading,
  )
  const dwposeDownloading = Boolean(dwposeState?.downloading)

  useEffect(() => {
    if (!dwposeDownloading) return
    let alive = true
    const timer = window.setInterval(async () => {
      try {
        const res = await apiFetch('/api/depth-capture/dwpose/models')
        const data = await readJson(res)
        if (!alive) return
        const next = data as unknown as DwposeModelsStatus
        setDwposeState(next)
        if (!next.downloading && next.ready) {
          toast('离线 DWPose 骨骼模型下载完成，可随时离线提取')
        } else if (!next.downloading && next.error) {
          toast(`DWPose 模型下载失败：${next.error}`)
        }
      } catch {
        /* ignore transient poll error */
      }
    }, 1500)
    return () => {
      alive = false
      window.clearInterval(timer)
    }
  }, [dwposeDownloading, toast])

  const handleDownloadDwpose = async () => {
    try {
      const res = await apiFetch('/api/depth-capture/dwpose/models/download', {
        method: 'POST',
      })
      const data = await readJson(res)
      setDwposeState(data as unknown as DwposeModelsStatus)
      toast('已开始后台下载 DWPose 骨骼模型（约 350 MB）…')
    } catch (e) {
      toast((e as Error).message || '触发 DWPose 模型下载失败')
    }
  }

  const handleSaveToLibrary = async (job: DepthCaptureJob) => {
    if (savingToLibrary) return
    if (!projectName) {
      toast('请先打开一个项目再存入项目视频库')
      return
    }
    setSavingToLibrary(true)
    try {
      const res = await apiFetch(`/api/depth-capture/jobs/${encodeURIComponent(job.id)}/save-to-library`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ projectId: projectName, title: job.title }),
      })
      const data = await readJson(res)
      if (data.ok === false) {
        throw new Error(String(data.message || data.error || '存入项目视频库失败'))
      }
      const asset = data.asset as { kind?: string; title?: string; url?: string; note?: string } | undefined
      if (asset?.url && onAddAssetCard) {
        onAddAssetCard({
          kind: 'video',
          title: asset.title || job.title,
          url: asset.url,
          note: asset.note,
        })
      }
      await onLibrarySaved?.()
      toast(`已存入项目视频库：${asset?.title || job.title}`)
    } catch (e) {
      toast((e as Error).message || '存入项目视频库失败')
    } finally {
      setSavingToLibrary(false)
    }
  }

  useEffect(() => {
    if (!anyModelDownloading) return
    let alive = true
    const timer = window.setInterval(async () => {
      try {
        const res = await apiFetch('/api/depth-capture/models')
        const data = await readJson(res)
        if (!alive) return
        if (data.models && typeof data.models === 'object') {
          const next = data.models as Record<DepthModelId, DepthModelStatus>
          setModelsState(next)
          if (!next.large?.downloading && next.large?.ready) {
            toast('Depth Anything V2 Large 模型下载完成，可直接切换使用')
          } else if (!next.large?.downloading && next.large?.error) {
            toast(`Large 模型下载失败：${next.large.error}`)
          }
        }
      } catch {
        /* ignore transient poll error */
      }
    }, 1500)
    return () => {
      alive = false
      window.clearInterval(timer)
    }
  }, [anyModelDownloading, toast])

  const handleDownloadModel = async (modelId: DepthModelId) => {
    try {
      const res = await apiFetch('/api/depth-capture/models/download', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ model: modelId }),
      })
      const data = await readJson(res)
      if (data.models && typeof data.models === 'object') {
        setModelsState(data.models as Record<DepthModelId, DepthModelStatus>)
      }
      toast('已开始后台下载 Depth Anything V2 Large 模型…')
    } catch (e) {
      toast((e as Error).message || '触发模型下载失败')
    }
  }

  useEffect(() => {
    if (!anyJobActive) return
    const timer = window.setInterval(() => setNowMs(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [anyJobActive])

  useEffect(() => {
    if (!selectedJobId || !selectedIsActive) return
    let alive = true
    let timerId: number | null = null
    let controller: AbortController | null = null

    const pollOnce = async () => {
      if (!alive) return
      controller = new AbortController()
      try {
        const res = await apiFetch(`/api/depth-capture/jobs/${encodeURIComponent(selectedJobId)}`, {
          signal: controller.signal,
        })
        const data = await readJson(res)
        if (!alive) return
        const rawJob = (data.job && typeof data.job === 'object' ? data.job : data) as Record<
          string,
          unknown
        >
        const updated = normalizeJob(rawJob)
        if (!updated.id) return

        setJobs((prev) => {
          const idx = prev.findIndex((j) => j.id === updated.id)
          if (idx === -1) return [updated, ...prev]
          const next = [...prev]
          next[idx] = { ...next[idx], ...updated }
          return next
        })

        if (!isActiveStatus(updated.status)) {
          void loadJobs({ silent: true, preferId: updated.id })
          if (updated.status === 'done') {
            toast(`深度捕捉完成：${updated.title}`)
          } else if (updated.status === 'failed') {
            toast(`深度捕捉失败：${updated.error || updated.message || '请查看错误信息'}`)
          }
          return
        }
      } catch (e) {
        if ((e as Error)?.name === 'AbortError' || !alive) return
      }
      if (alive) {
        timerId = window.setTimeout(() => void pollOnce(), POLL_INTERVAL_MS)
      }
    }

    timerId = window.setTimeout(() => void pollOnce(), POLL_INTERVAL_MS)
    return () => {
      alive = false
      if (timerId !== null) window.clearTimeout(timerId)
      controller?.abort()
    }
  }, [selectedJobId, selectedIsActive, loadJobs, toast])

  useEffect(() => {
    setSyncTime(0)
    setSyncDuration(0)
    setSyncPlaying(false)
  }, [selectedJobId])

  useEffect(() => {
    if (!deleteTarget) return
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !deleting) setDeleteTarget(null)
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [deleteTarget, deleting])

  const acceptLocalFile = (file: File | null | undefined) => {
    if (!file) return
    if (!file.type.startsWith('video/') && !/\.(mp4|mov|webm|mkv|m4v|avi)$/i.test(file.name)) {
      toast('请选择 MP4 或常见视频文件')
      return
    }
    setLocalFile(file)
    setInputMode('upload')
    if (!jobTitle.trim()) {
      setJobTitle(file.name.replace(/\.[^.]+$/, ''))
    }
  }

  const handleSubmit = async () => {
    if (submitting) return
    if (inputMode === 'upload' && !localFile) {
      toast('请先选择或拖入本地 MP4 视频文件')
      return
    }
    if (inputMode === 'project' && !selectedProjectVideo) {
      toast('请先选择一条项目视频')
      return
    }

    const rawMaxLen = Number(maxLen)
    const safeMaxLen = Number.isFinite(rawMaxLen) ? Math.max(0, Math.min(1000, Math.round(rawMaxLen))) : 0
    const rawFps = Number(targetFps)
    const safeTargetFps = Number.isFinite(rawFps) ? Math.max(-1, Math.min(30, rawFps)) : -1
    const cleanTitle =
      jobTitle.trim() ||
      (inputMode === 'upload'
        ? localFile?.name.replace(/\.[^.]+$/, '') || '本地视频'
        : selectedProjectVideo?.title || '项目视频')

    setSubmitting(true)
    try {
      let res: Response
      if (inputMode === 'upload' && localFile) {
        const fd = new FormData()
        fd.append('file', localFile)
        fd.append('title', cleanTitle)
        fd.append('engine', engine)
        fd.append('gradioUrl', effectiveGradioUrl)
        fd.append('maxLen', String(safeMaxLen))
        fd.append('targetFps', String(safeTargetFps))
        fd.append('grayscale', String(grayscale))
        fd.append('model', depthModel)
        fd.append('drawBody', String(drawBody))
        fd.append('drawHands', String(drawHands))
        fd.append('drawFace', String(drawFace))
        if (projectName) {
          fd.append('projectId', projectName)
          fd.append('project', projectName)
        }
        res = await apiFetch('/api/depth-capture/jobs', {
          method: 'POST',
          body: fd,
        })
      } else if (selectedProjectVideo) {
        res = await apiFetch('/api/depth-capture/jobs', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            sourceVideoUrl: selectedProjectVideo.url,
            videoUrl: selectedProjectVideo.url,
            title: cleanTitle,
            engine,
            projectId: projectName || undefined,
            project: projectName || undefined,
            gradioUrl: effectiveGradioUrl,
            maxLen: safeMaxLen,
            targetFps: safeTargetFps,
            grayscale,
            model: depthModel,
            drawBody,
            drawHands,
            drawFace,
          }),
        })
      } else {
        return
      }

      const data = await readJson(res)
      if (data.ok === false) {
        throw new Error(String(data.message || data.error || '提交深度捕捉任务失败'))
      }

      const rawJob = (data.job && typeof data.job === 'object' ? data.job : data) as Record<
        string,
        unknown
      >
      const createdId = String(data.jobId || data.job_id || rawJob.id || rawJob.jobId || '').trim()
      const createdJob = normalizeJob({
        ...rawJob,
        id: createdId,
        title: rawJob.title || cleanTitle,
        sourceVideoUrl:
          rawJob.sourceVideoUrl ||
          rawJob.inputVideoUrl ||
          (inputMode === 'project' ? selectedProjectVideo?.url : ''),
        createdAt: rawJob.createdAt || new Date().toISOString(),
        gradioUrl: rawJob.gradioUrl || effectiveGradioUrl,
        maxLen: rawJob.maxLen ?? safeMaxLen,
        targetFps: rawJob.targetFps ?? safeTargetFps,
        grayscale: rawJob.grayscale ?? grayscale,
      })

      if (createdJob.id) {
        setJobs((prev) => [createdJob, ...prev.filter((j) => j.id !== createdJob.id)])
        setSelectedJobId(createdJob.id)
      } else {
        await loadJobs({ silent: true })
      }
      setJobTitle('')
      toast(engine === 'dwpose' ? '已提交离线骨骼提取任务，正在处理…' : '已提交深度捕捉任务，正在处理…')
    } catch (e) {
      toast((e as Error).message || '提交深度捕捉任务失败')
    } finally {
      setSubmitting(false)
    }
  }

  const handleConfirmDelete = async () => {
    if (!deleteTarget || deleting) return
    setDeleting(true)
    const targetId = deleteTarget.id
    try {
      const res = await apiFetch(`/api/depth-capture/jobs/${encodeURIComponent(targetId)}?deleteFiles=1`, {
        method: 'DELETE',
      })
      const data = await readJson(res)
      if (data.ok === false) {
        throw new Error(String(data.message || data.error || '删除记录失败'))
      }
      setJobs((prev) => {
        const remaining = prev.filter((j) => j.id !== targetId)
        if (selectedJobId === targetId) {
          setSelectedJobId(remaining[0]?.id || '')
        }
        return remaining
      })
      setDeleteTarget(null)
      toast('已删除深度捕捉记录')
    } catch (e) {
      toast((e as Error).message || '删除记录失败')
    } finally {
      setDeleting(false)
    }
  }

  // ---- 双屏同步控制 ----
  const handleSyncToggle = () => {
    if (syncPlaying) {
      origVideoRef.current?.pause()
      depthVideoRef.current?.pause()
      setSyncPlaying(false)
      return
    }
    const v1 = origVideoRef.current
    const v2 = depthVideoRef.current
    if (v1 && v2) {
      const targetTime = v1.ended ? 0 : v1.currentTime
      v1.currentTime = targetTime
      v2.currentTime = targetTime
      void v1.play().catch(() => {})
      void v2.play().catch(() => {})
      setSyncPlaying(true)
      return
    }
    const single = v2 || v1
    if (single) {
      if (single.ended) single.currentTime = 0
      void single.play().catch(() => {})
      setSyncPlaying(true)
    }
  }

  const handleSyncReset = () => {
    const v1 = origVideoRef.current
    const v2 = depthVideoRef.current
    if (v1) {
      v1.pause()
      v1.currentTime = 0
    }
    if (v2) {
      v2.pause()
      v2.currentTime = 0
    }
    setSyncTime(0)
    setSyncPlaying(false)
  }

  const canSubmit =
    !submitting &&
    ((inputMode === 'upload' && Boolean(localFile)) ||
      (inputMode === 'project' && Boolean(selectedProjectVideo)))

  const activeStepIndex = selectedJob
    ? STAGE_STEPS.findIndex((s) => s.id === selectedJob.status)
    : -1

  // 左视口当前预览地址：优先本地/项目待提交视频，否则回显当前选中历史任务的原视频
  const leftPreviewUrl =
    inputMode === 'upload'
      ? localPreviewUrl || selectedJob?.sourceVideoUrl || ''
      : selectedProjectVideo?.url || selectedJob?.sourceVideoUrl || ''

  const hasResultVideo = Boolean(selectedJob?.status === 'done' && selectedJob.depthVideoUrl)
  const canSyncControl = Boolean(leftPreviewUrl || hasResultVideo)

  const statusDotClass =
    engine === 'dwpose'
      ? configLoading
        ? 'is-muted'
        : dwposeState?.ready
          ? 'is-ok'
          : dwposeState?.ortReady
            ? 'is-warn'
            : 'is-error'
      : configLoading
        ? 'is-muted'
        : config?.reachable
          ? 'is-ok'
          : 'is-error'

  const statusTooltip =
    engine === 'dwpose'
      ? configLoading
        ? '正在检测 DWPose 离线模型状态…（点击刷新）'
        : dwposeState?.ready
          ? '离线 DWPose 骨骼模型已就绪 · 0积分（点击刷新）'
          : dwposeState?.downloading
            ? `DWPose 模型下载中 ${dwposeState.progress}%（点击刷新）`
            : dwposeState?.ortReady
              ? '首次运行自动按需下载 DWPose 模型，也可在参数设置中预下载（点击刷新）'
              : dwposeState?.error || '缺少 ONNX 运行时（点击刷新）'
      : configLoading
        ? '正在检测深度捕捉服务连通性…（点击刷新）'
        : config?.reachable
          ? config.gradioUrl === 'builtin://local'
            ? '内置离线深度模型已就绪（点击刷新）'
            : config.latencyMs != null
              ? `Gradio 服务已连通 · ${config.latencyMs}ms（点击刷新）`
              : 'Gradio 服务已连通（点击刷新）'
          : config?.message || '深度捕捉服务未连通（点击刷新）'

  const rightCornerLabel =
    (selectedJob?.engine ?? engine) === 'dwpose' ? '骨骼结果' : '深度结果'

  return (
    <div className="dc-panel" data-depth-capture-panel>
      {/* 1. 单行极简高定工具栏 */}
      <header className="dc-topbar">
        <div className="dc-topbar-left">
          <div className="dc-seg" role="tablist" aria-label="捕捉引擎">
            <button
              type="button"
              role="tab"
              aria-selected={engine === 'depth'}
              className={`dc-seg-btn ${engine === 'depth' ? 'is-active' : ''}`}
              onClick={() => setEngine('depth')}
            >
              深度 Depth
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={engine === 'dwpose'}
              className={`dc-seg-btn ${engine === 'dwpose' ? 'is-active' : ''}`}
              onClick={() => setEngine('dwpose')}
            >
              骨骼 DWPose
            </button>
          </div>

          <div className="dc-seg" role="tablist" aria-label="视频来源">
            <button
              type="button"
              role="tab"
              aria-selected={inputMode === 'upload'}
              className={`dc-seg-btn ${inputMode === 'upload' ? 'is-active' : ''}`}
              onClick={() => setInputMode('upload')}
            >
              本地上传
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={inputMode === 'project'}
              className={`dc-seg-btn ${inputMode === 'project' ? 'is-active' : ''}`}
              onClick={() => setInputMode('project')}
            >
              项目视频 ({pickerVideos.length})
            </button>
          </div>

          {inputMode === 'project' && pickerVideos.length > 0 ? (
            <ProjectVideoPicker
              videos={pickerVideos}
              value={selectedProjectUrl}
              onChange={setSelectedProjectUrl}
              placeholder="选择项目视频"
              ariaLabel="选择项目视频"
              className="dc-video-picker"
            />
          ) : null}

          {inputMode === 'upload' && localFile ? (
            <button
              type="button"
              className="dc-icon-btn"
              aria-label="清除已选视频"
              title={`清除已选：${localFile.name}`}
              onClick={() => setLocalFile(null)}
            >
              <X size={13} />
            </button>
          ) : null}

          <button
            type="button"
            className="dc-status-dot-btn"
            disabled={configLoading}
            onClick={() => void loadConfig(gradioUrlInput)}
            aria-label={statusTooltip}
            title={statusTooltip}
          >
            <span className={`dc-dot ${statusDotClass}`} />
          </button>
        </div>

        <div className="dc-topbar-right">
          <button
            type="button"
            className={`dc-settings-btn ${configOpen ? 'is-open' : ''}`}
            aria-expanded={configOpen}
            onClick={() => setConfigOpen((v) => !v)}
          >
            <SlidersHorizontal size={12} />
            <span>参数设置</span>
            {configOpen ? <ChevronUp size={12} /> : <ChevronDown size={12} />}
          </button>

          <button
            type="button"
            className="dc-btn dc-btn-primary dc-submit-btn"
            disabled={!canSubmit}
            onClick={() => void handleSubmit()}
          >
            {submitting ? (
              <>
                <Loader2 size={13} className="dc-spin" /> 提交中
              </>
            ) : engine === 'dwpose' ? (
              <>
                <Sparkles size={13} /> 生成骨骼视频
              </>
            ) : (
              <>
                <Layers size={13} /> 生成深度视频
              </>
            )}
          </button>
        </div>
      </header>

      {/* 参数设置折叠浮层（默认完全隐藏，未点开时零表单干扰） */}
      {configOpen ? (
        <div className="dc-settings-drawer">
          {engine === 'dwpose' ? (
            <>
              <div className="dc-field">
                <span className="dc-field-label">骨架绘制层</span>
                <div className="dc-seg" aria-label="骨架层开关">
                  <button
                    type="button"
                    className={`dc-seg-btn ${drawBody ? 'is-active' : ''}`}
                    aria-pressed={drawBody}
                    onClick={() => setDrawBody((v) => !v)}
                  >
                    身体
                  </button>
                  <button
                    type="button"
                    className={`dc-seg-btn ${drawHands ? 'is-active' : ''}`}
                    aria-pressed={drawHands}
                    onClick={() => setDrawHands((v) => !v)}
                  >
                    手部
                  </button>
                  <button
                    type="button"
                    className={`dc-seg-btn ${drawFace ? 'is-active' : ''}`}
                    aria-pressed={drawFace}
                    onClick={() => setDrawFace((v) => !v)}
                  >
                    面部
                  </button>
                </div>
              </div>

              {dwposeState && !dwposeState.ready && dwposeState.ortReady ? (
                <div className="dc-field">
                  <span className="dc-field-label">离线模型</span>
                  <button
                    type="button"
                    className="dc-btn dc-btn-sm dc-btn-ghost"
                    disabled={dwposeState.downloading}
                    onClick={() => void handleDownloadDwpose()}
                  >
                    <Download size={11} />
                    <span>
                      {dwposeState.downloading
                        ? `下载中 ${dwposeState.progress}%`
                        : '预下载 DWPose 模型'}
                    </span>
                  </button>
                </div>
              ) : null}
            </>
          ) : (
            <>
              <label className="dc-field">
                <span className="dc-field-label">Gradio 地址</span>
                <div className="dc-input-row">
                  <input
                    type="url"
                    className="dc-input dc-mono"
                    value={gradioUrlInput}
                    placeholder={defaultGradioUrl}
                    onChange={(e) => setGradioUrlInput(e.target.value)}
                  />
                  <button
                    type="button"
                    className="dc-btn dc-btn-sm dc-btn-ghost"
                    onClick={() => setGradioUrlInput(defaultGradioUrl)}
                  >
                    默认
                  </button>
                </div>
              </label>

              <div className="dc-field">
                <span className="dc-field-label">深度模型</span>
                <div className="dc-seg">
                  <button
                    type="button"
                    className={`dc-seg-btn ${depthModel === 'small' ? 'is-active' : ''}`}
                    onClick={() => setDepthModel('small')}
                  >
                    V2 Small
                  </button>
                  <button
                    type="button"
                    className={`dc-seg-btn ${depthModel === 'large' ? 'is-active' : ''}`}
                    onClick={() => setDepthModel('large')}
                  >
                    V2 Large
                  </button>
                </div>
                {depthModel === 'large' && modelsState && !modelsState.large?.ready ? (
                  <div className="dc-input-row" style={{ marginTop: 6 }}>
                    <button
                      type="button"
                      className="dc-btn dc-btn-sm dc-btn-ghost"
                      disabled={Boolean(modelsState.large?.downloading)}
                      onClick={() => void handleDownloadModel('large')}
                    >
                      <Download size={12} />
                      <span>
                        {modelsState.large?.downloading
                          ? `下载中 ${modelsState.large.progress}%`
                          : '下载 Large (~1.3 GB)'}
                      </span>
                    </button>
                    {modelsState.large?.error ? (
                      <span className="dc-status-text">{modelsState.large.error}</span>
                    ) : null}
                  </div>
                ) : null}
              </div>

              <div className="dc-field">
                <span className="dc-field-label">着色模式</span>
                <div className="dc-seg">
                  <button
                    type="button"
                    className={`dc-seg-btn ${!grayscale ? 'is-active' : ''}`}
                    onClick={() => setGrayscale(false)}
                  >
                    伪彩
                  </button>
                  <button
                    type="button"
                    className={`dc-seg-btn ${grayscale ? 'is-active' : ''}`}
                    onClick={() => setGrayscale(true)}
                  >
                    灰度
                  </button>
                </div>
              </div>
            </>
          )}

          <label className="dc-field">
            <span className="dc-field-label">最大帧数 (0=不限)</span>
            <input
              type="number"
              min={0}
              max={1000}
              step={16}
              className="dc-input dc-mono"
              value={maxLen}
              onChange={(e) => {
                const raw = e.target.value.trim()
                if (raw === '') {
                  setMaxLen(0)
                  return
                }
                const n = Number(raw)
                setMaxLen(Number.isFinite(n) ? Math.max(0, Math.min(1000, Math.round(n))) : 0)
              }}
            />
          </label>

          <div className="dc-field">
            <span className="dc-field-label">目标帧率 (-1=原FPS)</span>
            <div className="dc-input-row">
              <input
                type="number"
                min={-1}
                max={30}
                step={1}
                aria-label="目标帧率"
                className="dc-input dc-mono"
                style={{ width: 64 }}
                value={targetFps}
                onChange={(e) => {
                  const n = Number(e.target.value)
                  setTargetFps(Number.isFinite(n) ? Math.max(-1, Math.min(30, n)) : -1)
                }}
              />
              {([-1, 15, 24] as const).map((preset) => (
                <button
                  key={preset}
                  type="button"
                  className={`dc-btn dc-btn-sm ${targetFps === preset ? 'is-selected' : 'dc-btn-ghost'} dc-mono`}
                  onClick={() => setTargetFps(preset)}
                >
                  {preset === -1 ? '原' : preset}
                </button>
              ))}
            </div>
          </div>

          <label className="dc-field">
            <span className="dc-field-label">任务名称（选填）</span>
            <input
              type="text"
              className="dc-input"
              placeholder="默认取视频名"
              value={jobTitle}
              onChange={(e) => setJobTitle(e.target.value)}
            />
          </label>
        </div>
      ) : null}

      <input
        ref={fileInputRef}
        type="file"
        accept="video/mp4,video/*,.mp4,.mov,.webm,.mkv"
        hidden
        onChange={(e) => {
          acceptLocalFile(e.target.files?.[0])
          e.target.value = ''
        }}
      />

      {/* 2. 极简双屏监视器 */}
      <div className="dc-viewports">
        {/* 左屏：原视频监视器 */}
        <section className="dc-pane" aria-label="原视频输入与预览">
          <div
            className={`dc-stage-box ${dragging ? 'is-dragging' : ''}`}
            onDragEnter={(e) => {
              e.preventDefault()
              dragDepthRef.current += 1
              setDragging(true)
            }}
            onDragOver={(e) => e.preventDefault()}
            onDragLeave={(e) => {
              e.preventDefault()
              dragDepthRef.current = Math.max(0, dragDepthRef.current - 1)
              if (dragDepthRef.current === 0) setDragging(false)
            }}
            onDrop={(e) => {
              e.preventDefault()
              dragDepthRef.current = 0
              setDragging(false)
              acceptLocalFile(e.dataTransfer.files?.[0])
            }}
          >
            <span className="dc-corner-badge">原视频</span>

            {leftPreviewUrl ? (
              <video
                ref={origVideoRef}
                src={leftPreviewUrl}
                className="dc-video"
                controls
                playsInline
                preload="metadata"
                onPlay={() => setSyncPlaying(true)}
                onPause={() => setSyncPlaying(false)}
                onEnded={() => setSyncPlaying(false)}
                onTimeUpdate={(e) => setSyncTime(e.currentTarget.currentTime)}
                onLoadedMetadata={(e) => {
                  if (Number.isFinite(e.currentTarget.duration)) {
                    setSyncDuration(e.currentTarget.duration)
                  }
                }}
              />
            ) : inputMode === 'project' && pickerVideos.length === 0 ? (
              <div className="dc-empty-stage">
                <FileVideo size={22} />
                <span>当前项目暂无可用视频</span>
              </div>
            ) : (
              <button
                type="button"
                className="dc-drop-trigger"
                onClick={() => fileInputRef.current?.click()}
              >
                <Upload size={24} />
                <span>拖拽 MP4 到此处，或点击选择视频</span>
              </button>
            )}
          </div>
        </section>

        {/* 右屏：深度 / 骨骼结果监视器 */}
        <section className="dc-pane" aria-label="提取结果预览">
          <div className="dc-stage-box">
            <span className="dc-corner-badge">
              {rightCornerLabel}
              {selectedJob && selectedJob.status !== 'done' ? (
                <span className={`dc-dot-sm ${statusBadgeClass(selectedJob.status)}`} />
              ) : null}
            </span>

            {!selectedJob ? (
              <div className="dc-empty-stage">
                {engine === 'dwpose' ? <Sparkles size={22} /> : <Layers size={22} />}
                <span>
                  选择视频并点击右上角「{engine === 'dwpose' ? '生成骨骼视频' : '生成深度视频'}」
                </span>
              </div>
            ) : isActiveStatus(selectedJob.status) ? (
              <div className="dc-progress-stage">
                <div className="dc-progress-head">
                  <Loader2 size={15} className="dc-spin" />
                  <span>{statusLabel(selectedJob.status)}</span>
                  <span className="dc-mono">
                    {formatDurationMs(computeJobElapsedMs(selectedJob, nowMs))}
                    {selectedJob.progress != null ? ` · ${selectedJob.progress}%` : ''}
                  </span>
                </div>
                <div className="dc-progress-track">
                  <div
                    className={`dc-progress-fill ${selectedJob.progress == null ? 'is-indeterminate' : ''}`}
                    style={
                      selectedJob.progress != null ? { width: `${selectedJob.progress}%` } : undefined
                    }
                  />
                </div>
                <div className="dc-step-row">
                  {STAGE_STEPS.map((step, idx) => {
                    const isDone = activeStepIndex > idx
                    const isCurrent = activeStepIndex === idx
                    return (
                      <span
                        key={step.id}
                        className={`dc-step-pill ${isDone ? 'is-done' : isCurrent ? 'is-active' : ''}`}
                      >
                        {isDone ? <CheckCircle2 size={11} /> : null}
                        {step.label}
                      </span>
                    )
                  })}
                </div>
              </div>
            ) : selectedJob.status === 'failed' ? (
              <div className="dc-error-stage" role="alert">
                <AlertCircle size={20} />
                <span>{selectedJob.error || selectedJob.message || '推理失败，请重试'}</span>
              </div>
            ) : selectedJob.depthVideoUrl ? (
              <video
                ref={depthVideoRef}
                src={selectedJob.depthVideoUrl}
                className="dc-video"
                controls
                playsInline
                preload="metadata"
                onPlay={() => {
                  if (!leftPreviewUrl) setSyncPlaying(true)
                }}
                onPause={() => {
                  if (!leftPreviewUrl) setSyncPlaying(false)
                }}
                onEnded={() => {
                  if (!leftPreviewUrl) setSyncPlaying(false)
                }}
                onTimeUpdate={(e) => {
                  if (!leftPreviewUrl) setSyncTime(e.currentTarget.currentTime)
                }}
                onLoadedMetadata={(e) => {
                  if (!leftPreviewUrl && Number.isFinite(e.currentTarget.duration)) {
                    setSyncDuration(e.currentTarget.duration)
                  }
                }}
              />
            ) : (
              <div className="dc-empty-stage">尚未获取到结果视频</div>
            )}
          </div>
        </section>
      </div>

      {/* 3. 双屏正下方统一极简控制条 */}
      <div className="dc-control-bar" aria-label="同步播放与结果操作">
        <div className="dc-sync-capsule">
          <button
            type="button"
            className="dc-sync-btn"
            disabled={!canSyncControl}
            title={syncPlaying ? '同步暂停' : '同步播放'}
            aria-label={syncPlaying ? '同步暂停' : '同步播放'}
            onClick={handleSyncToggle}
          >
            {syncPlaying ? <Pause size={12} /> : <Play size={12} />}
            <span>同步播放</span>
          </button>
          <button
            type="button"
            className="dc-sync-icon-btn"
            disabled={!canSyncControl}
            title="重新对齐开头"
            aria-label="重新对齐开头"
            onClick={handleSyncReset}
          >
            <RotateCcw size={12} />
          </button>
          <span className="dc-sync-sep" aria-hidden="true" />
          <span className="dc-sync-time dc-mono">
            {formatTimecode(syncTime)} / {formatTimecode(syncDuration)}
          </span>
        </div>

        <div className="dc-result-actions">
          {hasResultVideo && selectedJob ? (
            <>
              <button
                type="button"
                className="dc-glass-btn"
                disabled={savingToLibrary || !projectName}
                title={projectName ? '存入当前项目视频库，供画布分镜直接引用' : '请先打开一个项目'}
                onClick={() => void handleSaveToLibrary(selectedJob)}
              >
                {savingToLibrary ? <Loader2 size={12} className="dc-spin" /> : <FolderPlus size={12} />}
                <span>存入视频库</span>
              </button>
              <a
                className="dc-glass-btn"
                href={selectedJob.depthVideoUrl}
                download={downloadNameForJob(selectedJob)}
              >
                <Download size={12} />
                <span>下载</span>
              </a>
            </>
          ) : null}
          {selectedJob ? (
            <button
              type="button"
              className="dc-icon-btn dc-delete-btn is-danger"
              title="删除当前记录"
              aria-label="删除当前记录"
              onClick={() => setDeleteTarget(selectedJob)}
            >
              <Trash2 size={13} />
            </button>
          ) : null}
        </div>
      </div>

      {/* 极简底部历史记录条（仅当有历史记录时显示） */}
      {jobs.length > 0 ? (
        <div className="dc-history-strip" aria-label="历史捕捉记录">
          <span className="dc-history-label">历史 ({jobs.length})</span>
          <div className="dc-history-pills">
            {jobs.map((job) => {
              const selected = job.id === selectedJobId
              return (
                <button
                  key={job.id}
                  type="button"
                  className={`dc-history-pill ${selected ? 'is-selected' : ''}`}
                  onClick={() => setSelectedJobId(job.id)}
                  title={`${job.title} · ${statusLabel(job.status)}`}
                >
                  <span className={`dc-dot-sm ${statusBadgeClass(job.status)}`} />
                  <span className="dc-history-pill-name">
                    {job.engine === 'dwpose' ? '[骨骼] ' : ''}
                    {job.title}
                  </span>
                </button>
              )
            })}
          </div>
          <button
            type="button"
            className="dc-icon-btn"
            aria-label="刷新历史"
            disabled={jobsLoading}
            onClick={() => void loadJobs()}
          >
            <RefreshCw size={12} className={jobsLoading ? 'dc-spin' : ''} />
          </button>
        </div>
      ) : null}

      {/* 站内语义二次确认弹窗 */}
      {deleteTarget ? (
        <div
          className="dc-modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-labelledby="dc-delete-title"
          onClick={() => {
            if (!deleting) setDeleteTarget(null)
          }}
        >
          <div className="dc-modal" onClick={(e) => e.stopPropagation()}>
            <h3 id="dc-delete-title" className="dc-modal-title">
              删除「{deleteTarget.title}」？
            </h3>
            <p className="dc-modal-body">删除后将移除该条记录及深度视频产物，原素材不受影响。</p>
            <div className="dc-modal-actions">
              <button
                type="button"
                className="dc-btn dc-btn-ghost"
                disabled={deleting}
                onClick={() => setDeleteTarget(null)}
              >
                取消
              </button>
              <button
                type="button"
                className="dc-btn dc-btn-danger"
                disabled={deleting}
                onClick={() => void handleConfirmDelete()}
              >
                {deleting ? '删除中…' : '确认删除'}
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  )
}
