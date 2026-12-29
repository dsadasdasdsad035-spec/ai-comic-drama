import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  AlertCircle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  Download,
  Film,
  FileVideo,
  Layers,
  Loader2,
  Pause,
  Play,
  RefreshCw,
  RotateCcw,
  SlidersHorizontal,
  Trash2,
  Upload,
  X,
} from 'lucide-react'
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
  toast: (msg: string) => void
}

type JobStatus = 'queued' | 'uploading' | 'processing' | 'downloading' | 'done' | 'failed'

type DepthCaptureConfig = {
  defaultGradioUrl: string
  gradioUrl: string
  reachable: boolean
  status: string
  message: string
  latencyMs?: number
}

type DepthCaptureJob = {
  id: string
  title: string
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
  { id: 'queued', label: '排队等待' },
  { id: 'uploading', label: '上传视频' },
  { id: 'processing', label: '深度推理' },
  { id: 'downloading', label: '下载回传' },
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

  return {
    defaultGradioUrl,
    gradioUrl,
    reachable,
    status: statusStr || (reachable ? 'connected' : 'unreachable'),
    message,
    latencyMs,
  }
}

function normalizeJob(raw: Record<string, unknown>): DepthCaptureJob {
  const id = String(raw.id || raw.jobId || raw.job_id || '').trim()
  const status = normalizeStatus(raw.status || raw.state)
  const params = (raw.params && typeof raw.params === 'object' ? raw.params : {}) as Record<string, unknown>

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
    maxLen: typeof maxLenVal === 'number' ? maxLenVal : maxLenVal !== '' && maxLenVal !== undefined && maxLenVal !== null && Number.isFinite(Number(maxLenVal)) ? Number(maxLenVal) : undefined,
    targetFps: typeof targetFpsVal === 'number' ? targetFpsVal : targetFpsVal !== '' && targetFpsVal !== undefined && targetFpsVal !== null && Number.isFinite(Number(targetFpsVal)) ? Number(targetFpsVal) : undefined,
    grayscale: typeof grayscaleVal === 'boolean' ? grayscaleVal : grayscaleVal === 'true' ? true : grayscaleVal === 'false' ? false : undefined,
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

function formatBytes(bytes?: number): string {
  if (bytes == null || !Number.isFinite(bytes) || bytes < 0) return '--'
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`
}

function formatDurationMs(ms?: number): string {
  if (ms == null || !Number.isFinite(ms) || ms < 0) return '--'
  const totalSec = Math.floor(ms / 1000)
  const mins = Math.floor(totalSec / 60)
  const secs = totalSec % 60
  if (mins > 0) return `${mins}m ${String(secs).padStart(2, '0')}s`
  if (ms < 10_000) return `${(ms / 1000).toFixed(1)}s`
  return `${totalSec}s`
}

function formatTimecode(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '00:00.0'
  const mins = Math.floor(seconds / 60)
  const secs = seconds % 60
  return `${String(mins).padStart(2, '0')}:${secs < 10 ? '0' : ''}${secs.toFixed(1)}`
}

function formatCreatedAt(iso?: string): string {
  if (!iso) return '--'
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return iso
  const mm = String(d.getMonth() + 1).padStart(2, '0')
  const dd = String(d.getDate()).padStart(2, '0')
  const hh = String(d.getHours()).padStart(2, '0')
  const mi = String(d.getMinutes()).padStart(2, '0')
  return `${mm}-${dd} ${hh}:${mi}`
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
  toast,
}: Props) {
  // ---- 配置与连通状态 ----
  const [config, setConfig] = useState<DepthCaptureConfig | null>(null)
  const [configLoading, setConfigLoading] = useState(true)
  const [configOpen, setConfigOpen] = useState(false)
  const [gradioUrlInput, setGradioUrlInput] = useState('')
  const [maxLen, setMaxLen] = useState(0)
  const [targetFps, setTargetFps] = useState(-1)
  const [grayscale, setGrayscale] = useState(false)

  // ---- 输入区 ----
  const [inputMode, setInputMode] = useState<InputMode>('upload')
  const [localFile, setLocalFile] = useState<File | null>(null)
  const [localPreviewUrl, setLocalPreviewUrl] = useState('')
  const [selectedProjectUrl, setSelectedProjectUrl] = useState('')
  const [jobTitle, setJobTitle] = useState('')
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

  const defaultGradioUrl = config?.defaultGradioUrl || DEFAULT_GRADIO_URL
  const effectiveGradioUrl = gradioUrlInput.trim() || config?.gradioUrl || defaultGradioUrl

  const selectedProjectVideo = useMemo(
    () => projectVideos.find((v) => v.url === selectedProjectUrl) || null,
    [projectVideos, selectedProjectUrl],
  )

  const selectedJob = useMemo(
    () => jobs.find((j) => j.id === selectedJobId) || null,
    [jobs, selectedJobId],
  )

  // 本地视频 ObjectURL 生命周期管理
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

  // 项目视频列表更新时默认选中第一条（仅当当前未选中或原选中项已不在列表）
  useEffect(() => {
    if (!projectVideos.length) {
      setSelectedProjectUrl('')
      return
    }
    if (!selectedProjectUrl || !projectVideos.some((v) => v.url === selectedProjectUrl)) {
      setSelectedProjectUrl(projectVideos[0].url)
    }
  }, [projectVideos, selectedProjectUrl])

  // 加载配置与连通状态
  const loadConfig = useCallback(async (customUrl?: string) => {
    setConfigLoading(true)
    try {
      const qs = new URLSearchParams({ probe: '1' })
      if (customUrl?.trim()) qs.set('gradioUrl', customUrl.trim())
      const res = await apiFetch(`/api/depth-capture/config?${qs.toString()}`)
      const data = await readJson(res)
      const normalized = normalizeConfig(data)
      setConfig(normalized)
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
  }, [gradioUrlInput])

  // 加载历史作业列表
  const loadJobs = useCallback(async (opts?: { silent?: boolean; preferId?: string }) => {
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
  }, [toast])

  useEffect(() => {
    void loadConfig()
    void loadJobs()
    // 仅挂载时初始化拉取一次
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // 进行中作业每秒推进本地已耗时显示
  const selectedIsActive = Boolean(selectedJob && isActiveStatus(selectedJob.status))
  const anyJobActive = useMemo(() => jobs.some((j) => isActiveStatus(j.status)), [jobs])

  useEffect(() => {
    if (!anyJobActive) return
    const timer = window.setInterval(() => setNowMs(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [anyJobActive])

  // 选中作业处于非终态时，每 1.8s 轮询 GET /api/depth-capture/jobs/:jobId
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

  // 切换选中作业时重置同步时间码显示
  useEffect(() => {
    setSyncTime(0)
    setSyncDuration(0)
  }, [selectedJobId])

  // 确认弹窗 Esc 关闭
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
        fd.append('gradioUrl', effectiveGradioUrl)
        fd.append('maxLen', String(safeMaxLen))
        fd.append('targetFps', String(safeTargetFps))
        fd.append('grayscale', String(grayscale))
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
            projectId: projectName || undefined,
            project: projectName || undefined,
            gradioUrl: effectiveGradioUrl,
            maxLen: safeMaxLen,
            targetFps: safeTargetFps,
            grayscale,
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
      toast('已提交深度捕捉任务，正在处理…')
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
  const handleSyncPlay = () => {
    const v1 = origVideoRef.current
    const v2 = depthVideoRef.current
    if (v1 && v2) {
      const targetTime = v1.ended ? 0 : v1.currentTime
      v1.currentTime = targetTime
      v2.currentTime = targetTime
      void v1.play().catch(() => {})
      void v2.play().catch(() => {})
      return
    }
    const single = v2 || v1
    if (single) void single.play().catch(() => {})
  }

  const handleSyncPause = () => {
    origVideoRef.current?.pause()
    depthVideoRef.current?.pause()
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
  }

  const canSubmit =
    !submitting &&
    ((inputMode === 'upload' && Boolean(localFile)) ||
      (inputMode === 'project' && Boolean(selectedProjectVideo)))

  const activeStepIndex = selectedJob
    ? STAGE_STEPS.findIndex((s) => s.id === selectedJob.status)
    : -1

  return (
    <div className="dc-panel" data-depth-capture-panel>
      {/* 顶部单行连通状态条 + 可折叠推理参数 */}
      <section className="dc-config-card" aria-label="Depth Anything V2 服务状态与参数">
        <div className="dc-config-bar">
          <div className="dc-config-left">
            <span className="dc-config-title">
              <Layers size={14} aria-hidden="true" />
              深度捕捉
            </span>
            {configLoading ? (
              <span className="dc-badge is-muted">
                <span className="dc-badge-dot" />
                检测中…
              </span>
            ) : config?.reachable ? (
              <span className="dc-badge is-ok" title={config.message || 'Gradio 服务可连通'}>
                <span className="dc-badge-dot" />
                已连通
                {config.latencyMs != null ? (
                  <span className="dc-mono">{config.latencyMs}ms</span>
                ) : null}
              </span>
            ) : (
              <span className="dc-badge is-error" title={config?.message || '无法连接 Gradio 服务'}>
                <span className="dc-badge-dot" />
                未连通
              </span>
            )}
            <code className="dc-config-url dc-mono" title={effectiveGradioUrl}>
              {effectiveGradioUrl}
            </code>
            <span className="dc-config-summary dc-mono" title="当前推理参数摘要">
              {maxLen <= 0 ? '不限帧' : `${maxLen}帧`} · {targetFps === -1 ? '原FPS' : `${targetFps}fps`} ·{' '}
              {grayscale ? '灰度' : '伪彩'}
            </span>
          </div>

          <div className="dc-config-right">
            <button
              type="button"
              className="dc-icon-btn"
              disabled={configLoading}
              onClick={() => void loadConfig(gradioUrlInput)}
              aria-label="重新检测 Gradio 连通性"
              title={config?.message ? `重新检测（${config.message}）` : '重新检测当前 Gradio 地址连通性'}
            >
              <RefreshCw size={13} className={configLoading ? 'dc-spin' : ''} aria-hidden="true" />
            </button>
            <button
              type="button"
              className={`dc-pill-btn ${configOpen ? 'is-open' : ''}`}
              aria-expanded={configOpen}
              onClick={() => setConfigOpen((v) => !v)}
            >
              <SlidersHorizontal size={12} aria-hidden="true" />
              <span>推理参数</span>
              {configOpen ? <ChevronUp size={12} /> : <ChevronDown size={12} />}
            </button>
          </div>
        </div>

        {configOpen ? (
          <div className="dc-config-drawer">
            <label className="dc-field">
              <span className="dc-field-label">
                Gradio 服务地址
                <span className="dc-field-hint">可覆写默认 HF Space 或自托管端点</span>
              </span>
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
                  title="恢复默认 Gradio 地址"
                >
                  恢复默认
                </button>
              </div>
            </label>

            <label className="dc-field">
              <span className="dc-field-label">
                最大帧数 (maxLen)
                <span className="dc-field-hint">0 = 不限制，完整保持原视频时长</span>
              </span>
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
              <span className="dc-field-label">
                目标帧率 (targetFps)
                <span className="dc-field-hint">-1 为原帧率</span>
              </span>
              <div className="dc-fps-row">
                <input
                  type="number"
                  min={-1}
                  max={30}
                  step={1}
                  aria-label="目标帧率"
                  className="dc-input dc-mono"
                  value={targetFps}
                  onChange={(e) => {
                    const n = Number(e.target.value)
                    setTargetFps(Number.isFinite(n) ? Math.max(-1, Math.min(30, n)) : -1)
                  }}
                />
                <div className="dc-fps-presets">
                  {([-1, 15, 24] as const).map((preset) => (
                    <button
                      key={preset}
                      type="button"
                      className={`dc-btn dc-btn-sm ${targetFps === preset ? 'dc-btn-accent' : 'dc-btn-ghost'} dc-mono`}
                      onClick={() => setTargetFps(preset)}
                    >
                      {preset === -1 ? '原帧率' : `${preset}`}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            <div className="dc-field">
              <span className="dc-field-label">
                深度着色模式
                <span className="dc-field-hint">{grayscale ? 'grayscale = true' : 'grayscale = false'}</span>
              </span>
              <div className="dc-segmented" role="group" aria-label="深度着色模式">
                <button
                  type="button"
                  className={`dc-segmented-btn ${!grayscale ? 'is-active' : ''}`}
                  onClick={() => setGrayscale(false)}
                >
                  伪彩色
                </button>
                <button
                  type="button"
                  className={`dc-segmented-btn ${grayscale ? 'is-active' : ''}`}
                  onClick={() => setGrayscale(true)}
                >
                  灰度深度
                </button>
              </div>
            </div>
          </div>
        ) : null}
      </section>

      {/* 主工作区：左侧输入+历史，右侧实时进度+双屏对比 */}
      <div className="dc-grid">
        <div className="dc-sidebar">
          {/* MP4 输入卡片 */}
          <section className="dc-card" aria-label="输入视频">
            <div className="dc-card-head">
              <h2 className="dc-card-title">
                <Film size={15} aria-hidden="true" />
                MP4 视频输入
              </h2>
              <span className="dc-card-meta dc-mono">
                {maxLen <= 0 ? '不限帧数' : `${maxLen} 帧`} · {targetFps === -1 ? '原帧率' : `${targetFps}fps`} ·{' '}
                {grayscale ? '灰度' : '伪彩'}
              </span>
            </div>

            <div className="dc-segmented" role="tablist" aria-label="视频来源切换">
              <button
                type="button"
                role="tab"
                aria-selected={inputMode === 'upload'}
                className={`dc-segmented-btn ${inputMode === 'upload' ? 'is-active' : ''}`}
                onClick={() => setInputMode('upload')}
              >
                上传本地 MP4
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={inputMode === 'project'}
                className={`dc-segmented-btn ${inputMode === 'project' ? 'is-active' : ''}`}
                onClick={() => setInputMode('project')}
              >
                项目已有视频 (<span className="dc-mono">{projectVideos.length}</span>)
              </button>
            </div>

            {inputMode === 'upload' ? (
              <>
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
                <div
                  className={`dc-dropzone ${dragging ? 'is-dragging' : ''}`}
                  role="button"
                  tabIndex={0}
                  aria-label="拖拽或点击选择本地 MP4 视频文件"
                  onClick={() => fileInputRef.current?.click()}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault()
                      fileInputRef.current?.click()
                    }
                  }}
                  onDragEnter={(e) => {
                    e.preventDefault()
                    dragDepthRef.current += 1
                    setDragging(true)
                  }}
                  onDragOver={(e) => {
                    e.preventDefault()
                  }}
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
                  <Upload size={20} className="dc-dropzone-icon" aria-hidden="true" />
                  <span className="dc-dropzone-title">
                    {localFile ? '点击或拖入替换视频文件' : '拖拽 MP4 到此处，或点击选择'}
                  </span>
                  <span className="dc-dropzone-sub">支持 .mp4 / .mov / .webm 等常见视频格式</span>
                </div>

                {localFile ? (
                  <>
                    <div className="dc-file-pill">
                      <div className="dc-file-info">
                        <span className="dc-file-name" title={localFile.name}>
                          {localFile.name}
                        </span>
                        <span className="dc-file-size dc-mono">
                          {formatBytes(localFile.size)}
                        </span>
                      </div>
                      <button
                        type="button"
                        className="dc-icon-btn"
                        aria-label="清除已选视频"
                        onClick={() => setLocalFile(null)}
                      >
                        <X size={14} />
                      </button>
                    </div>
                    {localPreviewUrl ? (
                      <video
                        src={localPreviewUrl}
                        className="dc-input-preview"
                        controls
                        playsInline
                        preload="metadata"
                      />
                    ) : null}
                  </>
                ) : null}
              </>
            ) : projectVideos.length === 0 ? (
              <div className="dc-empty-inline">
                <FileVideo size={18} style={{ marginBottom: 4 }} aria-hidden="true" />
                <div>
                  {projectName
                    ? '当前项目视频库与分镜成片暂无可用视频，请先切到「上传本地 MP4」或先在视频库导入素材。'
                    : '尚未选择项目，请切到「上传本地 MP4」直接上传。'}
                </div>
              </div>
            ) : (
              <>
                <label className="dc-field">
                  <span className="dc-field-label">快捷选择项目视频</span>
                  <select
                    className="dc-select"
                    value={selectedProjectUrl}
                    onChange={(e) => setSelectedProjectUrl(e.target.value)}
                  >
                    {projectVideos.map((v) => (
                      <option key={v.id} value={v.url}>
                        [{v.source === 'shot' ? '镜头成片' : '视频库'}] {v.title}
                      </option>
                    ))}
                  </select>
                </label>

                <div className="dc-proj-list" role="listbox" aria-label="项目视频快捷列表">
                  {projectVideos.map((v) => {
                    const on = v.url === selectedProjectUrl
                    return (
                      <button
                        key={v.id}
                        type="button"
                        role="option"
                        aria-selected={on}
                        className={`dc-proj-item ${on ? 'is-selected' : ''}`}
                        onClick={() => setSelectedProjectUrl(v.url)}
                        title={v.url}
                      >
                        <span className="dc-proj-item-name">{v.title}</span>
                        <span className="dc-proj-item-tag">
                          {v.source === 'shot' ? '镜头' : '视频库'}
                        </span>
                      </button>
                    )
                  })}
                </div>

                {selectedProjectVideo ? (
                  <video
                    src={selectedProjectVideo.url}
                    className="dc-input-preview"
                    controls
                    playsInline
                    preload="metadata"
                  />
                ) : null}
              </>
            )}

            <label className="dc-field">
              <span className="dc-field-label">
                任务名称
                <span className="dc-field-hint">选填，默认取视频名</span>
              </span>
              <input
                type="text"
                className="dc-input"
                placeholder={
                  inputMode === 'upload'
                    ? localFile?.name.replace(/\.[^.]+$/, '') || '例如：主角转身动作深度'
                    : selectedProjectVideo?.title || '例如：镜 03 动作深度参考'
                }
                value={jobTitle}
                onChange={(e) => setJobTitle(e.target.value)}
              />
            </label>

            <button
              type="button"
              className="dc-btn dc-btn-primary"
              disabled={!canSubmit}
              onClick={() => void handleSubmit()}
            >
              {submitting ? (
                <>
                  <Loader2 size={14} className="dc-spin" aria-hidden="true" />
                  提交任务中…
                </>
              ) : (
                <>
                  <Layers size={14} aria-hidden="true" />
                  生成深度动作视频
                </>
              )}
            </button>
          </section>

          {/* 历史捕捉记录列表 */}
          <section className="dc-card" aria-label="历史捕捉记录">
            <div className="dc-card-head">
              <h2 className="dc-card-title">
                <Clock size={15} aria-hidden="true" />
                历史捕捉记录
              </h2>
              <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                <span className="dc-card-meta dc-mono">{jobs.length} 条</span>
                <button
                  type="button"
                  className="dc-icon-btn"
                  aria-label="刷新历史记录"
                  disabled={jobsLoading}
                  onClick={() => void loadJobs()}
                  title="刷新记录列表"
                >
                  <RefreshCw size={13} className={jobsLoading ? 'dc-spin' : ''} />
                </button>
              </div>
            </div>

            {jobsLoading && jobs.length === 0 ? (
              <div className="dc-empty-inline">正在加载历史记录…</div>
            ) : jobs.length === 0 ? (
              <div className="dc-empty-inline">暂无历史深度捕捉记录，提交首个视频后将在此展示。</div>
            ) : (
              <ul className="dc-history-list">
                {jobs.map((job) => {
                  const selected = job.id === selectedJobId
                  const elapsed = computeJobElapsedMs(job, nowMs)
                  return (
                    <li
                      key={job.id}
                      className={`dc-history-item ${selected ? 'is-selected' : ''}`}
                      onClick={() => setSelectedJobId(job.id)}
                    >
                      <div className="dc-history-main">
                        <div className="dc-history-top">
                          <span className="dc-history-title" title={job.title}>
                            {job.title}
                          </span>
                          <span className={`dc-badge ${statusBadgeClass(job.status)}`}>
                            <span className="dc-badge-dot" />
                            {statusLabel(job.status)}
                          </span>
                        </div>
                        <div className="dc-history-meta dc-mono">
                          <span>{formatCreatedAt(job.createdAt)}</span>
                          <span>耗时 {formatDurationMs(elapsed)}</span>
                          {job.maxLen != null ? (
                            <span>{job.maxLen <= 0 ? '不限帧数' : `${job.maxLen} 帧`}</span>
                          ) : null}
                        </div>
                      </div>
                      <button
                        type="button"
                        className="dc-icon-btn is-danger"
                        aria-label={`删除记录 ${job.title}`}
                        title="删除记录"
                        onClick={(e) => {
                          e.stopPropagation()
                          setDeleteTarget(job)
                        }}
                      >
                        <Trash2 size={14} />
                      </button>
                    </li>
                  )
                })}
              </ul>
            )}
          </section>
        </div>

        {/* 右侧主预览区 */}
        <section className="dc-stage" aria-label="深度捕捉预览与双屏对比">
          {!selectedJob ? (
            <div className="dc-stage-empty">
              <div className="dc-stage-empty-icon">
                <Layers size={22} aria-hidden="true" />
              </div>
              <h3>输入 MP4 生成深度动作视频</h3>
              <p>
                在左侧上传本地 MP4 或直接选用当前项目视频，提交后将自动通过 Depth Anything V2 /
                Gradio 提取时序一致的深度动作视频，完成后可在此左右双屏同步对比并一键下载。
              </p>
            </div>
          ) : (
            <>
              <header className="dc-stage-head">
                <div className="dc-stage-title-group">
                  <div className="dc-stage-title-row">
                    <h2 className="dc-stage-title">{selectedJob.title}</h2>
                    <span className={`dc-badge ${statusBadgeClass(selectedJob.status)}`}>
                      <span className="dc-badge-dot" />
                      {statusLabel(selectedJob.status)}
                    </span>
                  </div>
                  <div className="dc-stage-params dc-mono">
                    <span>创建 {formatCreatedAt(selectedJob.createdAt)}</span>
                    <span>耗时 {formatDurationMs(computeJobElapsedMs(selectedJob, nowMs))}</span>
                    {selectedJob.maxLen != null ? (
                      <span>
                        maxLen {selectedJob.maxLen <= 0 ? '0（不限）' : selectedJob.maxLen}
                      </span>
                    ) : null}
                    {selectedJob.targetFps != null ? (
                      <span>
                        FPS {selectedJob.targetFps === -1 ? '原帧率' : selectedJob.targetFps}
                      </span>
                    ) : null}
                    {selectedJob.grayscale != null ? (
                      <span>{selectedJob.grayscale ? '灰度深度' : '伪彩色'}</span>
                    ) : null}
                    {selectedJob.fileSize != null ? (
                      <span>{formatBytes(selectedJob.fileSize)}</span>
                    ) : null}
                  </div>
                </div>

                <div className="dc-stage-actions">
                  {selectedJob.status === 'done' && selectedJob.depthVideoUrl ? (
                    <a
                      className="dc-btn dc-btn-accent"
                      href={selectedJob.depthVideoUrl}
                      download={downloadNameForJob(selectedJob)}
                    >
                      <Download size={14} aria-hidden="true" />
                      下载深度视频
                    </a>
                  ) : null}
                  <button
                    type="button"
                    className="dc-btn dc-btn-ghost"
                    onClick={() => setDeleteTarget(selectedJob)}
                  >
                    <Trash2 size={14} aria-hidden="true" />
                    删除
                  </button>
                </div>
              </header>

              {/* 非终态：实时进度视图 */}
              {isActiveStatus(selectedJob.status) ? (
                <>
                  <div className="dc-progress-card">
                    <div className="dc-progress-top">
                      <span className="dc-progress-title">
                        <Loader2 size={16} className="dc-spin" aria-hidden="true" />
                        正在执行：{statusLabel(selectedJob.status)}
                      </span>
                      <span className="dc-progress-elapsed dc-mono">
                        已耗时 {formatDurationMs(computeJobElapsedMs(selectedJob, nowMs))}
                        {selectedJob.progress != null ? ` · ${selectedJob.progress}%` : ''}
                      </span>
                    </div>

                    <div className="dc-steps" aria-label="任务阶段">
                      {STAGE_STEPS.map((step, idx) => {
                        const isDone = activeStepIndex > idx
                        const isCurrent = activeStepIndex === idx
                        return (
                          <div
                            key={step.id}
                            className={`dc-step ${isDone ? 'is-done' : isCurrent ? 'is-active' : ''}`}
                          >
                            {isDone ? (
                              <CheckCircle2 size={13} aria-hidden="true" />
                            ) : isCurrent ? (
                              <Loader2 size={13} className="dc-spin" aria-hidden="true" />
                            ) : (
                              <span className="dc-mono">{idx + 1}.</span>
                            )}
                            <span>{step.label}</span>
                          </div>
                        )
                      })}
                    </div>

                    <div className="dc-progress-track" aria-hidden="true">
                      <div
                        className={`dc-progress-fill ${selectedJob.progress == null ? 'is-indeterminate' : ''}`}
                        style={
                          selectedJob.progress != null ? { width: `${selectedJob.progress}%` } : undefined
                        }
                      />
                    </div>

                    <p className="dc-progress-msg">
                      {selectedJob.message ||
                        '每 1.8 秒自动轮询后端进度，完成后将自动展示原视频与深度动作视频双屏对比。'}
                    </p>
                  </div>

                  {selectedJob.sourceVideoUrl ? (
                    <div className="dc-video-pane">
                      <div className="dc-video-pane-head">
                        <span className="dc-video-pane-title">原视频 MP4（已提交）</span>
                        <span className="dc-video-pane-sub dc-mono">
                          {fileNameOf(selectedJob.sourceVideoUrl)}
                        </span>
                      </div>
                      <div className="dc-video-box">
                        <video
                          src={selectedJob.sourceVideoUrl}
                          className="dc-video-el"
                          controls
                          playsInline
                          preload="metadata"
                        />
                      </div>
                    </div>
                  ) : null}
                </>
              ) : null}

              {/* 失败状态 */}
              {selectedJob.status === 'failed' ? (
                <>
                  <div className="dc-error-box" role="alert">
                    <AlertCircle size={18} style={{ flexShrink: 0, marginTop: 1 }} aria-hidden="true" />
                    <div className="dc-error-content">
                      <span className="dc-error-title">深度捕捉任务失败</span>
                      <p className="dc-error-text">
                        {selectedJob.error || selectedJob.message || '上游推理异常，请检查 Gradio 服务连通性或重试。'}
                      </p>
                    </div>
                  </div>
                  {selectedJob.sourceVideoUrl ? (
                    <div className="dc-video-pane">
                      <div className="dc-video-pane-head">
                        <span className="dc-video-pane-title">原视频 MP4</span>
                        <span className="dc-video-pane-sub dc-mono">
                          {fileNameOf(selectedJob.sourceVideoUrl)}
                        </span>
                      </div>
                      <div className="dc-video-box">
                        <video
                          src={selectedJob.sourceVideoUrl}
                          className="dc-video-el"
                          controls
                          playsInline
                          preload="metadata"
                        />
                      </div>
                    </div>
                  ) : null}
                </>
              ) : null}

              {/* 完成状态：左右双屏对比播放 */}
              {selectedJob.status === 'done' ? (
                <>
                  <div className="dc-sync-bar">
                    <div className="dc-sync-controls">
                      <button
                        type="button"
                        className="dc-btn dc-btn-sm dc-btn-primary"
                        onClick={handleSyncPlay}
                      >
                        <Play size={13} aria-hidden="true" />
                        同步播放
                      </button>
                      <button
                        type="button"
                        className="dc-btn dc-btn-sm"
                        onClick={handleSyncPause}
                      >
                        <Pause size={13} aria-hidden="true" />
                        同步暂停
                      </button>
                      <button
                        type="button"
                        className="dc-btn dc-btn-sm dc-btn-ghost"
                        onClick={handleSyncReset}
                      >
                        <RotateCcw size={13} aria-hidden="true" />
                        重新对齐开头
                      </button>
                    </div>
                    <span className="dc-sync-time dc-mono">
                      {formatTimecode(syncTime)} / {formatTimecode(syncDuration)}
                    </span>
                  </div>

                  <div className="dc-compare-grid">
                    <div className="dc-video-pane">
                      <div className="dc-video-pane-head">
                        <span className="dc-video-pane-title">原视频 MP4</span>
                        <span className="dc-video-pane-sub dc-mono">
                          {fileNameOf(selectedJob.sourceVideoUrl) || '源视频'}
                        </span>
                      </div>
                      <div className="dc-video-box">
                        {selectedJob.sourceVideoUrl ? (
                          <video
                            ref={origVideoRef}
                            src={selectedJob.sourceVideoUrl}
                            className="dc-video-el"
                            controls
                            playsInline
                            preload="metadata"
                            onTimeUpdate={(e) => setSyncTime(e.currentTarget.currentTime)}
                            onLoadedMetadata={(e) => {
                              if (Number.isFinite(e.currentTarget.duration)) {
                                setSyncDuration(e.currentTarget.duration)
                              }
                            }}
                          />
                        ) : (
                          <div className="dc-video-empty">该记录未返回原视频预览地址</div>
                        )}
                      </div>
                    </div>

                    <div className="dc-video-pane">
                      <div className="dc-video-pane-head">
                        <span className="dc-video-pane-title">深度动作视频 MP4</span>
                        <span className="dc-video-pane-sub dc-mono">
                          {fileNameOf(selectedJob.depthVideoUrl) || '深度视频'}
                        </span>
                      </div>
                      <div className="dc-video-box">
                        {selectedJob.depthVideoUrl ? (
                          <video
                            ref={depthVideoRef}
                            src={selectedJob.depthVideoUrl}
                            className="dc-video-el"
                            controls
                            playsInline
                            preload="metadata"
                            onTimeUpdate={(e) => {
                              if (!selectedJob.sourceVideoUrl) {
                                setSyncTime(e.currentTarget.currentTime)
                              }
                            }}
                            onLoadedMetadata={(e) => {
                              if (!selectedJob.sourceVideoUrl && Number.isFinite(e.currentTarget.duration)) {
                                setSyncDuration(e.currentTarget.duration)
                              }
                            }}
                          />
                        ) : (
                          <div className="dc-video-empty">尚未获取到深度视频地址</div>
                        )}
                      </div>
                    </div>
                  </div>
                </>
              ) : null}
            </>
          )}
        </section>
      </div>

      {/* 站内语义二次确认弹窗（严禁使用 window.confirm） */}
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
              删除深度捕捉记录「{deleteTarget.title}」？
            </h3>
            <p className="dc-modal-body">
              删除后将移除该条历史记录及其关联的深度视频产物，且无法撤销。项目视频库中的原始视频素材不受影响。
            </p>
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
