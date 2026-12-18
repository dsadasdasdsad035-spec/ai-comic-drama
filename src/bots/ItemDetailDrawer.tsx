import { useCallback, useEffect, useRef, useState } from 'react'
import {
  AlertTriangle,
  Clock,
  Cpu,
  ExternalLink,
  FileCode,
  Paperclip,
  Radio,
  Send,
  X,
} from 'lucide-react'
import {
  ApiError,
  fetchBotItemDetail,
  formatDurationSec,
  formatRelativeTime,
  isConflictError,
  refreshBotTaskData,
  retryBotJobApi,
  subscribeBotEventFrames,
} from './botTaskApi'
import type {
  BotItem,
  BotItemComment,
  BotItemDetail,
  BotItemStatus,
  BotJob,
  BotJobStatus,
  BotToolCallRecord,
} from './botTaskTypes'
import NeedsYouCard from './NeedsYouCard'
import DispatchLiveDrawer from './DispatchLiveDrawer'
import OrchRunPanel from './OrchRunPanel'
import './taskCenterOrca.css'

export interface ItemDetailDrawerProps {
  itemId: number | null
  streamingByJobId: Record<string, string>
  onClose: () => void
}

// ============================================================================
// 轨道 B 自包含扩展类型与局部 API（零冲突，不依赖轨道 A 类型改动）
// ============================================================================

type BotItemLinkKind = 'dispatch' | 'artifact' | 'file' | 'url' | 'automation'

interface BotItemLink {
  id?: string
  kind: BotItemLinkKind | string
  title?: string
  label?: string
  target?: string
  ref?: string
  url?: string
  path?: string
  targetId?: string
  status?: string
  meta?: Record<string, unknown>
}

interface BotItemAttachment {
  id?: string
  name: string
  mimeType?: string
  type?: string
  size?: number
  url?: string
  dataUrl?: string
}

interface ExtendedBotItem extends Omit<BotItem, 'links' | 'sourceGroupId' | 'sourceSessionId'> {
  sourceGroupId?: string | null
  sourceSessionId?: string | null
  sourceMessageId?: string | null
  ownerBotName?: string | null
  links?: BotItemLink[]
}

interface ExtendedBotItemComment extends Omit<BotItemComment, 'attachments'> {
  attachments: BotItemAttachment[]
}

interface ExtendedBotItemDetail extends Omit<BotItemDetail, 'item' | 'comments'> {
  item: ExtendedBotItem
  comments: ExtendedBotItemComment[]
  links?: BotItemLink[]
}

interface BotSummary {
  id: string
  name: string
}

interface OpenWorkConflict {
  targetStatus: 'done' | 'cancelled'
  openJobs: number
  openDelegations: number
  message?: string
}

async function reqLocalJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      ...(init?.headers || {}),
    },
  })
  const text = await res.text()
  let data: any = null
  try {
    data = text ? JSON.parse(text) : null
  } catch {
    data = { message: text }
  }
  if (!res.ok || (data && data.ok === false)) {
    throw new ApiError(
      data?.message || data?.error || `请求失败 (${res.status})`,
      res.status,
      data?.code || data?.error,
      data,
    )
  }
  return data as T
}

async function fetchBotsList(): Promise<BotSummary[]> {
  const data = await reqLocalJson<any>('/api/bots')
  const rawList: any[] = Array.isArray(data)
    ? data
    : Array.isArray(data?.bots)
      ? data.bots
      : Array.isArray(data?.items)
        ? data.items
        : []
  return rawList
    .map((b) => ({
      id: String(b?.id || b?.botId || ''),
      name: String(b?.name || b?.displayName || b?.id || b?.botId || ''),
    }))
    .filter((b) => b.id.length > 0)
}

async function reassignBotItemLocal(
  itemId: number,
  ownerBotId: string,
): Promise<{ ok: boolean; item?: ExtendedBotItem }> {
  return reqLocalJson(`/api/bots/items/${encodeURIComponent(String(itemId))}/reassign`, {
    method: 'POST',
    body: JSON.stringify({ botId: ownerBotId }),
  })
}

async function patchBotItemLocal(
  itemId: number,
  patch: {
    status?: BotItemStatus
    expectedVersion?: number
    force?: boolean
    reason?: string
  },
): Promise<{ ok: true; item: ExtendedBotItem }> {
  return reqLocalJson(`/api/bots/items/${encodeURIComponent(String(itemId))}`, {
    method: 'PATCH',
    body: JSON.stringify(patch),
  })
}

async function postCommentWithAttachmentsLocal(
  itemId: number,
  payload: {
    authorKind?: 'owner' | 'bot' | 'system'
    authorId?: string
    body: string
    attachments?: BotItemAttachment[]
  },
): Promise<{ ok: true; comment: unknown }> {
  return reqLocalJson(`/api/bots/items/${encodeURIComponent(String(itemId))}/comments`, {
    method: 'POST',
    body: JSON.stringify(payload),
  })
}

function extractOpenWorkConflict(
  err: unknown,
  targetStatus: 'done' | 'cancelled',
): OpenWorkConflict | null {
  if (!(err instanceof ApiError) || err.status !== 409) return null
  const data = err.data as Record<string, any> | undefined
  const errCode = data?.error || err.code
  if (errCode !== 'item_has_open_work') return null
  const rawJobs = data?.openJobs ?? data?.open_jobs
  const rawDelegations = data?.openDelegations ?? data?.open_delegations
  const openJobs = Array.isArray(rawJobs) ? rawJobs.length : Number(rawJobs || 0)
  const openDelegations = Array.isArray(rawDelegations)
    ? rawDelegations.length
    : Number(rawDelegations || 0)
  return {
    targetStatus,
    openJobs: Number.isFinite(openJobs) ? openJobs : 0,
    openDelegations: Number.isFinite(openDelegations) ? openDelegations : 0,
    message: typeof data?.message === 'string' ? data.message : undefined,
  }
}

function isImageAttachment(att: BotItemAttachment): boolean {
  const mime = (att.mimeType || att.type || '').toLowerCase()
  if (mime.startsWith('image/')) return true
  const src = (att.url || att.dataUrl || att.name || '').toLowerCase()
  return /\.(png|jpe?g|gif|webp|svg|bmp|avif)(\?|#|$)/i.test(src) || src.startsWith('data:image/')
}

function formatFileSize(bytes?: number): string {
  if (typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes < 0) return ''
  if (bytes < 1024) return `${bytes}B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)}KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)}MB`
}

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : '')
    reader.onerror = () => reject(reader.error || new Error('读取文件失败'))
    reader.readAsDataURL(file)
  })
}

export const ITEM_STATUS_META: Record<
  BotItemStatus,
  { label: string; icon: string; tone: 'warn' | 'accent' | 'muted' | 'ok' | 'cancelled' | 'planned' }
> = {
  planned: { label: '已计划', icon: '◇', tone: 'planned' },
  needs_you: { label: '待你决策', icon: '●', tone: 'warn' },
  in_progress: { label: '进行中', icon: '◌', tone: 'accent' },
  waiting: { label: '等待外部', icon: '○', tone: 'muted' },
  done: { label: '已完成', icon: '✓', tone: 'ok' },
  cancelled: { label: '已取消', icon: '⊘', tone: 'cancelled' },
}

function normalizeJobStatus(
  status: BotJobStatus | string,
): 'pending' | 'running' | 'needs_input' | 'completed' | 'failed' | 'cancelled' {
  if (status === 'queued' || status === 'pending') return 'pending'
  if (status === 'running') return 'running'
  if (status === 'needs_input') return 'needs_input'
  if (status === 'done' || status === 'completed') return 'completed'
  if (status === 'failed') return 'failed'
  return 'cancelled'
}

const JOB_STATUS_META: Record<
  ReturnType<typeof normalizeJobStatus>,
  { label: string; icon: string; tone: 'muted' | 'accent' | 'warn' | 'ok' | 'danger' }
> = {
  pending: { label: '排队中', icon: '○', tone: 'muted' },
  running: { label: '执行中', icon: '◌', tone: 'accent' },
  needs_input: { label: '等待回复', icon: '!', tone: 'warn' },
  completed: { label: '成功', icon: '✓', tone: 'ok' },
  failed: { label: '失败', icon: '✕', tone: 'danger' },
  cancelled: { label: '已取消', icon: '⊘', tone: 'muted' },
}

function linkDotTone(status?: string): 'accent' | 'ok' | 'danger' | 'warn' | 'muted' {
  if (!status) return 'muted'
  const s = status.toLowerCase()
  if (s === 'running' || s === 'in_progress' || s === 'active') return 'accent'
  if (s === 'done' || s === 'completed' || s === 'ok' || s === 'succeeded') return 'ok'
  if (s === 'failed' || s === 'error') return 'danger'
  if (s === 'needs_input' || s === 'pending' || s === 'waiting') return 'warn'
  return 'muted'
}

export default function ItemDetailDrawer({
  itemId,
  streamingByJobId,
  onClose,
}: ItemDetailDrawerProps) {
  const [detail, setDetail] = useState<ExtendedBotItemDetail | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [toast, setToast] = useState('')
  const [expandedJobs, setExpandedJobs] = useState<Record<string, boolean>>({})
  const [expandedErrors, setExpandedErrors] = useState<Record<string, boolean>>({})
  const [retryingJobId, setRetryingJobId] = useState<string | null>(null)
  const [copiedKey, setCopiedKey] = useState<string | null>(null)
  const [cancelPromptOpen, setCancelPromptOpen] = useState(false)
  const [cancelReason, setCancelReason] = useState('')
  const [mutating, setMutating] = useState(false)

  // 负责人转派下拉
  const [bots, setBots] = useState<BotSummary[]>([])
  const [assigneeMenuOpen, setAssigneeMenuOpen] = useState(false)
  const [reassigning, setReassigning] = useState(false)

  // 409 item_has_open_work 防误关确认弹窗
  const [forceConflict, setForceConflict] = useState<OpenWorkConflict | null>(null)
  const [forceReason, setForceReason] = useState('')

  // 评论输入与附件
  const [commentText, setCommentText] = useState('')
  const [pendingAttachments, setPendingAttachments] = useState<BotItemAttachment[]>([])
  const [postingComment, setPostingComment] = useState(false)

  // 图片灯箱预览
  const [lightboxImg, setLightboxImg] = useState<{ src: string; name: string } | null>(null)
  // Worker 实时执行直播抽屉
  const [liveJobId, setLiveJobId] = useState<string | null>(null)

  const needsYouRef = useRef<HTMLDivElement | null>(null)
  const assigneeWrapRef = useRef<HTMLDivElement | null>(null)
  const fileInputRef = useRef<HTMLInputElement | null>(null)
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  const showToast = useCallback((msg: string) => {
    setToast(msg)
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current)
    toastTimerRef.current = setTimeout(() => setToast(''), 2600)
  }, [])

  useEffect(() => {
    return () => {
      if (toastTimerRef.current) clearTimeout(toastTimerRef.current)
    }
  }, [])

  const loadDetail = useCallback(
    async (opts?: { preserveError?: boolean }) => {
      if (itemId == null) return
      setLoading(true)
      if (!opts?.preserveError) setError('')
      try {
        const data = (await fetchBotItemDetail(itemId)) as unknown as ExtendedBotItemDetail
        setDetail(data)
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e))
      } finally {
        setLoading(false)
      }
    },
    [itemId],
  )

  useEffect(() => {
    if (itemId == null) {
      setDetail(null)
      setCancelPromptOpen(false)
      setCancelReason('')
      setAssigneeMenuOpen(false)
      setForceConflict(null)
      setForceReason('')
      setCommentText('')
      setPendingAttachments([])
      setLightboxImg(null)
      setLiveJobId(null)
      return
    }
    void loadDetail()
    void fetchBotsList()
      .then((list) => setBots(list))
      .catch(() => {})
  }, [itemId, loadDetail])

  // 点击外部关闭负责人转派菜单
  useEffect(() => {
    if (!assigneeMenuOpen) return
    const onDown = (e: MouseEvent) => {
      if (assigneeWrapRef.current && !assigneeWrapRef.current.contains(e.target as Node)) {
        setAssigneeMenuOpen(false)
      }
    }
    window.addEventListener('mousedown', onDown)
    return () => window.removeEventListener('mousedown', onDown)
  }, [assigneeMenuOpen])

  // 监听 SSE 事件自动刷新当前抽屉
  useEffect(() => {
    if (itemId == null) return
    return subscribeBotEventFrames((frame) => {
      if (
        frame.itemId === itemId ||
        frame.eventType.startsWith('job.') ||
        frame.eventType.startsWith('delegation.')
      ) {
        if (frame.eventType !== 'job.step.delta') {
          void loadDetail()
        }
      }
    })
  }, [itemId, loadDetail])

  // Esc 分层关闭：灯箱 > 强制关闭弹窗 > 转派菜单 > 抽屉
  useEffect(() => {
    if (itemId == null) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      if (lightboxImg) {
        setLightboxImg(null)
        return
      }
      if (forceConflict) {
        setForceConflict(null)
        setForceReason('')
        return
      }
      if (assigneeMenuOpen) {
        setAssigneeMenuOpen(false)
        return
      }
      onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [itemId, lightboxImg, forceConflict, assigneeMenuOpen, onClose])

  if (itemId == null) return null

  const item = detail?.item
  const allDelegations = detail?.delegations || []
  const pendingDelegations = allDelegations.filter((d) => d.status === 'pending')
  const answeredDelegations = allDelegations.filter((d) => d.status === 'answered')
  const jobs = detail?.jobs || []
  const comments = (detail?.comments || []) as ExtendedBotItemComment[]
  const links: BotItemLink[] = Array.isArray(item?.links)
    ? item!.links
    : Array.isArray(detail?.links)
      ? detail!.links
      : []

  const completedJobsCount = jobs.filter((j) => normalizeJobStatus(j.status) === 'completed').length

  const currentBotName = (() => {
    if (!item?.ownerBotId) return '未指派'
    const matched = bots.find((b) => b.id === item.ownerBotId)
    return matched?.name || item.ownerBotName || item.ownerBotId
  })()

  const sourceGroupId = item?.sourceGroupId || ''
  const sourceSessionId = item?.sourceSessionId || item?.sessionId || ''
  const hasOriginChat = Boolean(sourceGroupId || sourceSessionId)

  const handleGoOriginChat = () => {
    if (!hasOriginChat) return
    if (sourceGroupId) {
      window.location.hash = `#/bots?groupId=${encodeURIComponent(sourceGroupId)}`
    } else if (sourceSessionId) {
      window.location.hash = `#/bots?sessionId=${encodeURIComponent(sourceSessionId)}`
    }
    onClose()
  }

  const handleReassign = async (targetBot: BotSummary) => {
    if (!item || reassigning || targetBot.id === item.ownerBotId) {
      setAssigneeMenuOpen(false)
      return
    }
    setReassigning(true)
    setError('')
    try {
      await reassignBotItemLocal(item.id, targetBot.id)
      setAssigneeMenuOpen(false)
      showToast(`已转派给 ${targetBot.name}`)
      await Promise.all([loadDetail(), refreshBotTaskData()])
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setReassigning(false)
    }
  }

  const handleChangeStatus = async (nextStatus: BotItemStatus) => {
    if (!item || mutating || nextStatus === item.status) return
    if (nextStatus === 'done') {
      await handleMarkDone()
      return
    }
    if (nextStatus === 'cancelled') {
      setCancelPromptOpen(true)
      return
    }
    setMutating(true)
    setError('')
    try {
      await patchBotItemLocal(item.id, { status: nextStatus, expectedVersion: item.version })
      showToast(`状态已切换为「${ITEM_STATUS_META[nextStatus].label}」`)
      await Promise.all([loadDetail(), refreshBotTaskData()])
    } catch (e) {
      if (isConflictError(e)) {
        setError('任务已被他人或 Bot 更新（版本冲突），已自动刷新最新状态，请确认后再操作')
        await Promise.all([loadDetail({ preserveError: true }), refreshBotTaskData()])
      } else {
        setError(e instanceof Error ? e.message : String(e))
      }
    } finally {
      setMutating(false)
    }
  }

  const handleMarkDone = async () => {
    if (!item || mutating) return
    setMutating(true)
    setError('')
    try {
      await patchBotItemLocal(item.id, { status: 'done', expectedVersion: item.version })
      await Promise.all([loadDetail(), refreshBotTaskData()])
    } catch (e) {
      const openWork = extractOpenWorkConflict(e, 'done')
      if (openWork) {
        setForceConflict(openWork)
        setForceReason('')
      } else if (isConflictError(e)) {
        setError('任务已被他人或 Bot 更新（版本冲突），已自动刷新最新状态，请确认后再操作')
        await Promise.all([loadDetail({ preserveError: true }), refreshBotTaskData()])
      } else {
        setError(e instanceof Error ? e.message : String(e))
      }
    } finally {
      setMutating(false)
    }
  }

  const handleConfirmCancel = async () => {
    if (!item || mutating) return
    setMutating(true)
    setError('')
    try {
      await patchBotItemLocal(item.id, {
        status: 'cancelled',
        expectedVersion: item.version,
        ...(cancelReason.trim() ? { reason: cancelReason.trim() } : {}),
      })
      if (cancelReason.trim()) {
        await postCommentWithAttachmentsLocal(item.id, {
          authorKind: 'owner',
          authorId: 'owner',
          body: `取消任务原因：${cancelReason.trim()}`,
        })
      }
      setCancelPromptOpen(false)
      setCancelReason('')
      await Promise.all([loadDetail(), refreshBotTaskData()])
    } catch (e) {
      const openWork = extractOpenWorkConflict(e, 'cancelled')
      if (openWork) {
        setForceConflict(openWork)
        setForceReason(cancelReason.trim())
      } else if (isConflictError(e)) {
        setCancelPromptOpen(false)
        setError('任务已被他人或 Bot 更新（版本冲突），已自动刷新最新状态，请确认后再操作')
        await Promise.all([loadDetail({ preserveError: true }), refreshBotTaskData()])
      } else {
        setError(e instanceof Error ? e.message : String(e))
      }
    } finally {
      setMutating(false)
    }
  }

  const handleForceCloseSubmit = async () => {
    if (!item || !forceConflict || mutating) return
    setMutating(true)
    setError('')
    try {
      await patchBotItemLocal(item.id, {
        status: forceConflict.targetStatus,
        expectedVersion: item.version,
        force: true,
        reason: forceReason.trim() || undefined,
      })
      setForceConflict(null)
      setForceReason('')
      setCancelPromptOpen(false)
      setCancelReason('')
      showToast(forceConflict.targetStatus === 'done' ? '已强制标记完成' : '已强制取消任务')
      await Promise.all([loadDetail(), refreshBotTaskData()])
    } catch (e) {
      if (isConflictError(e)) {
        setForceConflict(null)
        setError('任务版本已变化，已自动刷新最新状态，请确认后再操作')
        await Promise.all([loadDetail({ preserveError: true }), refreshBotTaskData()])
      } else {
        setError(e instanceof Error ? e.message : String(e))
      }
    } finally {
      setMutating(false)
    }
  }

  const handleRetryJob = async (jobId: string) => {
    setRetryingJobId(jobId)
    setError('')
    try {
      await retryBotJobApi(jobId)
      await Promise.all([loadDetail(), refreshBotTaskData()])
    } catch (e) {
      if (isConflictError(e)) {
        setError('节点状态已变化（版本冲突），已自动刷新最新状态')
        await Promise.all([loadDetail({ preserveError: true }), refreshBotTaskData()])
      } else {
        setError(e instanceof Error ? e.message : String(e))
      }
    } finally {
      setRetryingJobId(null)
    }
  }

  const handleCopy = async (key: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text)
      setCopiedKey(key)
      setTimeout(() => setCopiedKey((k) => (k === key ? null : k)), 1500)
    } catch {}
  }

  const handlePickAttachments = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files || [])
    e.target.value = ''
    if (files.length === 0) return
    const next: BotItemAttachment[] = []
    for (const f of files) {
      try {
        const dataUrl = f.type.startsWith('image/') && f.size <= 5 * 1024 * 1024
          ? await readFileAsDataUrl(f)
          : undefined
        next.push({
          id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
          name: f.name,
          mimeType: f.type || 'application/octet-stream',
          size: f.size,
          ...(dataUrl ? { dataUrl, url: dataUrl } : {}),
        })
      } catch {
        next.push({
          id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
          name: f.name,
          mimeType: f.type || 'application/octet-stream',
          size: f.size,
        })
      }
    }
    setPendingAttachments((prev) => [...prev, ...next])
  }

  const handleSendComment = async () => {
    if (!item || postingComment) return
    const body = commentText.trim()
    if (!body && pendingAttachments.length === 0) return
    setPostingComment(true)
    setError('')
    try {
      await postCommentWithAttachmentsLocal(item.id, {
        authorKind: 'owner',
        authorId: 'owner',
        body: body || `发送了 ${pendingAttachments.length} 个附件`,
        ...(pendingAttachments.length > 0 ? { attachments: pendingAttachments } : {}),
      })
      setCommentText('')
      setPendingAttachments([])
      await Promise.all([loadDetail(), refreshBotTaskData()])
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setPostingComment(false)
    }
  }

  const handleLinkClick = (link: BotItemLink) => {
    if (link.kind === 'dispatch') {
      const rawRef = String(link.target || link.ref || link.url || link.targetId || '').trim()
      const parsedJobId = rawRef.replace(/^dispatch:/i, '').trim()
      if (parsedJobId) {
        setLiveJobId(parsedJobId)
        return
      }
    }
    const href = link.url || (link.target && /^https?:\/\//i.test(link.target) ? link.target : '')
    if (link.kind === 'url' && href) {
      window.open(href, '_blank', 'noopener,noreferrer')
      return
    }
    if (href && /^https?:\/\//i.test(href)) {
      window.open(href, '_blank', 'noopener,noreferrer')
      return
    }
    const copyVal = link.path || link.target || link.url || link.targetId || link.title || link.label || ''
    if (copyVal) {
      void handleCopy(`link-${copyVal}`, copyVal)
      showToast(`已复制关联信息：${copyVal}`)
    }
  }

  const renderLinkIcon = (kind: string) => {
    switch (kind) {
      case 'dispatch':
        return <Cpu size={13} />
      case 'artifact':
        return <FileCode size={13} />
      case 'file':
        return <Paperclip size={13} />
      case 'url':
        return <ExternalLink size={13} />
      case 'automation':
        return <Clock size={13} />
      default:
        return <Paperclip size={13} />
    }
  }

  const statusMeta = item ? ITEM_STATUS_META[item.status] || ITEM_STATUS_META.in_progress : null

  return (
    <div className="itd-backdrop" role="presentation" onClick={onClose}>
      <aside
        className="itd-drawer itd-drawer-orca"
        role="dialog"
        aria-modal="true"
        aria-label={item ? `任务详情：${item.title}` : '任务详情'}
        onClick={(e) => e.stopPropagation()}
      >
        {/* 1. Sticky 头部概览 */}
        <header className="itd-header">
          <div className="itd-header-top">
            {statusMeta && item && (
              <span
                className={`it-badge tone-${statusMeta.tone} status-${item.status}`}
                data-status={item.status}
              >
                <span
                  className={`it-badge-ico ${item.status === 'in_progress' ? 'is-spin' : ''}`}
                  aria-hidden="true"
                >
                  {statusMeta.icon}
                </span>
                <span>{statusMeta.label}</span>
              </span>
            )}
            <h2 className="itd-title">{item?.title || (loading ? '加载中…' : `Item #${itemId}`)}</h2>
            <button
              type="button"
              className="itd-close-btn"
              onClick={onClose}
              aria-label="关闭详情抽屉"
              title="关闭 (Esc)"
            >
              ✕
            </button>
          </div>

          {item?.doneMeans && (
            <div className="itd-done-means">
              <span className="itd-done-tag">完成标准</span>
              <span className="itd-done-text">{item.doneMeans}</span>
            </div>
          )}

          {/* 元信息与协作行：负责人转派 + 前往原会话 + 完成/取消 */}
          {item && (
            <div className="itd-collab-row">
              <div className="itd-collab-left">
                {/* 负责人转派下拉（BotItemAssigneeMenu） */}
                <div className="itd-assignee-wrap" ref={assigneeWrapRef}>
                  <button
                    type="button"
                    className="itd-assignee-trigger"
                    disabled={reassigning}
                    aria-haspopup="listbox"
                    aria-expanded={assigneeMenuOpen}
                    onClick={() => setAssigneeMenuOpen((v) => !v)}
                    title="点击转派负责人"
                  >
                    <span className="itd-assignee-avatar" aria-hidden="true">
                      {currentBotName.slice(0, 1).toUpperCase()}
                    </span>
                    <span className="itd-assignee-label">负责人:</span>
                    <span className="itd-assignee-name">
                      {reassigning ? '转派中…' : currentBotName}
                    </span>
                    <span aria-hidden="true">▾</span>
                  </button>

                  {assigneeMenuOpen && (
                    <div className="itd-assignee-menu" role="listbox" aria-label="选择负责人 Bot">
                      {bots.length === 0 ? (
                        <div className="itd-assignee-menu-empty">暂无可转派 Bot</div>
                      ) : (
                        bots.map((b) => {
                          const isCurrent = b.id === item.ownerBotId
                          return (
                            <button
                              key={b.id}
                              type="button"
                              role="option"
                              aria-selected={isCurrent}
                              className={`itd-assignee-opt ${isCurrent ? 'is-current' : ''}`}
                              disabled={reassigning}
                              onClick={() => void handleReassign(b)}
                            >
                              <span className="itd-assignee-avatar" aria-hidden="true">
                                {b.name.slice(0, 1).toUpperCase()}
                              </span>
                              <span>{b.name}</span>
                              {isCurrent && (
                                <span className="itd-assignee-opt-check" aria-hidden="true">
                                  ✓
                                </span>
                              )}
                            </button>
                          )
                        })
                      )}
                    </div>
                  )}
                </div>

                {/* 前往原群聊 / 原私聊（BotItemChatLink） */}
                {hasOriginChat && (
                  <button
                    type="button"
                    className="itd-chat-link"
                    onClick={handleGoOriginChat}
                    title={sourceGroupId ? `前往原群聊 ${sourceGroupId}` : `前往原私聊 ${sourceSessionId}`}
                  >
                    {sourceGroupId ? '前往原群聊 ↗' : '前往原私聊 ↗'}
                  </button>
                )}
              </div>

              {item.status !== 'done' && item.status !== 'cancelled' && (
                <div className="itd-collab-right">
                  {item.status === 'planned' && (
                    <button
                      type="button"
                      className="itd-btn primary"
                      disabled={mutating}
                      onClick={() => void handleChangeStatus('in_progress')}
                    >
                      ▶ 开始执行
                    </button>
                  )}
                  <select
                    className="itd-status-select"
                    value={item.status}
                    disabled={mutating}
                    aria-label="切换任务状态"
                    title="切换任务状态"
                    onChange={(e) => void handleChangeStatus(e.target.value as BotItemStatus)}
                  >
                    <option value="planned">已计划</option>
                    <option value="in_progress">进行中</option>
                    <option value="waiting">等待外部</option>
                    {item.status === 'needs_you' && <option value="needs_you">待你决策</option>}
                    <option value="done">已完成</option>
                    <option value="cancelled">已取消</option>
                  </select>
                  <button
                    type="button"
                    className={`itd-btn ${item.status === 'planned' ? '' : 'primary'}`}
                    disabled={mutating}
                    onClick={() => void handleMarkDone()}
                  >
                    ✓ 标记完成
                  </button>
                  <button
                    type="button"
                    className="itd-btn danger"
                    disabled={mutating}
                    onClick={() => setCancelPromptOpen((v) => !v)}
                  >
                    ⊘ 取消任务
                  </button>
                </div>
              )}
            </div>
          )}

          {cancelPromptOpen && (
            <div className="itd-cancel-confirm">
              <input
                type="text"
                className="itd-cancel-input"
                placeholder="输入取消原因（可选）…"
                value={cancelReason}
                onChange={(e) => setCancelReason(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') void handleConfirmCancel()
                }}
              />
              <button
                type="button"
                className="itd-btn danger"
                disabled={mutating}
                onClick={() => void handleConfirmCancel()}
              >
                确认取消
              </button>
              <button
                type="button"
                className="itd-btn"
                onClick={() => {
                  setCancelPromptOpen(false)
                  setCancelReason('')
                }}
              >
                返回
              </button>
            </div>
          )}
        </header>

        <div className="itd-body">
          {toast && (
            <div className="itd-toast" role="status">
              <span aria-hidden="true">✓</span> {toast}
            </div>
          )}

          {error && (
            <div className="ny-banner danger" role="alert">
              <span aria-hidden="true">✕</span> {error}
            </div>
          )}

          {/* 1.5 结构化关联胶囊区（BotItemLinkChips） */}
          {links.length > 0 && (
            <div className="itd-links-bar" aria-label="关联资源">
              {links.map((lk, idx) => {
                const title = lk.title || lk.label || lk.path || lk.url || lk.targetId || lk.kind
                const dotTone = lk.status ? linkDotTone(lk.status) : null
                return (
                  <button
                    key={lk.id || `${lk.kind}-${idx}`}
                    type="button"
                    className="itd-link-chip"
                    onClick={() => handleLinkClick(lk)}
                    title={`${lk.kind}: ${title}${lk.status ? ` (${lk.status})` : ''}`}
                  >
                    <span className="itd-link-chip-ico" aria-hidden="true">
                      {renderLinkIcon(lk.kind)}
                    </span>
                    <span className="itd-link-chip-title">{title}</span>
                    {dotTone && (
                      <span
                        className={`itd-link-dot tone-${dotTone}`}
                        aria-label={`状态: ${lk.status}`}
                      />
                    )}
                  </button>
                )
              })}
            </div>
          )}

          {/* 2. Needs You 决策区（支持多问题并行 + 已答折叠归档） */}
          {(pendingDelegations.length > 0 || answeredDelegations.length > 0) && (
            <section className="itd-section" ref={needsYouRef}>
              <div className="itd-section-head">
                <h3
                  className={`itd-section-title ${pendingDelegations.length > 0 ? 'is-warn' : ''}`}
                >
                  <span aria-hidden="true">{pendingDelegations.length > 0 ? '●' : '✓'}</span>{' '}
                  {pendingDelegations.length > 0 ? '待你决策' : '历史决策记录'}
                </h3>
                <span className="itd-mono-meta">
                  {pendingDelegations.length > 0 ? `待答 ${pendingDelegations.length}` : ''}
                  {pendingDelegations.length > 0 && answeredDelegations.length > 0 ? ' · ' : ''}
                  {answeredDelegations.length > 0 ? `已答 ${answeredDelegations.length}` : ''}
                </span>
              </div>
              <NeedsYouCard
                delegations={allDelegations}
                itemTitle={item?.title}
                hideItemLink
                onSubmitted={() => {
                  void loadDetail()
                  void refreshBotTaskData()
                }}
                onConflictRefresh={() => {
                  void loadDetail()
                  void refreshBotTaskData()
                }}
              />
            </section>
          )}

          {/* 2.5 Orchestration 持久编排视图（无关联 Run 时静默返回 null） */}
          {item && (
            <OrchRunPanel itemId={item.id} onOpenDispatch={(jobId) => setLiveJobId(jobId)} />
          )}

          {/* 3. DAG / 子任务执行看板 */}
          <section className="itd-section">
            <div className="itd-section-head">
              <h3 className="itd-section-title">执行进度</h3>
              <span className="itd-mono-meta">
                已完成 {completedJobsCount} / {jobs.length}
              </span>
            </div>

            {jobs.length === 0 ? (
              <div className="itd-empty">暂无关联的 Bot 执行节点</div>
            ) : (
              <div className="dag-list">
                {jobs.map((job: BotJob) => {
                  const norm = normalizeJobStatus(job.status)
                  const meta = JOB_STATUS_META[norm]
                  const isExpanded = !!expandedJobs[job.jobId] || norm === 'running'
                  const isErrExpanded = !!expandedErrors[job.jobId]
                  const streamText = streamingByJobId[job.jobId] || ''
                  const outputText = String(job.result?.output || job.result?.text || job.summary || '')
                  const toolCalls = Array.isArray(job.result?.toolCalls)
                    ? (job.result?.toolCalls as BotToolCallRecord[])
                    : []
                  const dependsOn = Array.isArray(job.dagSpec?.dependsOn) ? job.dagSpec.dependsOn : []
                  const isIntercepted =
                    Boolean(job.result?.intercepted) ||
                    /循环委派|超深|超过最大委派深度/i.test(job.error || '')
                  const isUpstreamSkipped =
                    norm === 'cancelled' && /上游|blocked|skipped/i.test(job.error || job.summary || '')
                  const dur = formatDurationSec(job.startedAt, job.finishedAt)

                  return (
                    <div
                      key={job.jobId}
                      className={`dag-node tone-${meta.tone} ${isUpstreamSkipped ? 'is-skipped' : ''}`}
                    >
                      <div className="dag-rail" aria-hidden="true">
                        <span className={`dag-dot tone-${meta.tone} ${norm === 'running' ? 'is-spin' : ''}`}>
                          {meta.icon}
                        </span>
                        <span className="dag-line" />
                      </div>

                      <div className={`dag-card ${norm === 'failed' ? 'is-failed' : ''}`}>
                        <div
                          role="button"
                          tabIndex={0}
                          className="dag-card-head"
                          onClick={() => setLiveJobId(job.jobId)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter' || e.key === ' ') {
                              e.preventDefault()
                              setLiveJobId(job.jobId)
                            }
                          }}
                          title="点击查看 Worker 实时执行直播"
                        >
                          <span className={`dag-status-pill tone-${meta.tone}`}>
                            <span aria-hidden="true">{meta.icon}</span> {meta.label}
                          </span>
                          <span className="dag-bot">{job.botId || 'Bot'}</span>
                          <span className="dag-task" title={job.task}>
                            {job.task || job.jobId}
                          </span>
                          {dur && <span className="dag-dur">{dur}</span>}
                          <button
                            type="button"
                            className="dag-live-btn"
                            onClick={(e) => {
                              e.stopPropagation()
                              setLiveJobId(job.jobId)
                            }}
                            title="查看实时执行直播"
                          >
                            <Radio size={11} aria-hidden="true" />
                            <span>查看直播</span>
                          </button>
                          <button
                            type="button"
                            className="dag-chevron"
                            aria-expanded={isExpanded}
                            aria-label={isExpanded ? '收起节点详情' : '展开节点详情'}
                            title={isExpanded ? '收起节点详情' : '展开节点详情'}
                            onClick={(e) => {
                              e.stopPropagation()
                              if (norm === 'needs_input' && needsYouRef.current) {
                                needsYouRef.current.scrollIntoView({ behavior: 'smooth', block: 'start' })
                                return
                              }
                              setExpandedJobs((prev) => ({ ...prev, [job.jobId]: !isExpanded }))
                            }}
                          >
                            {isExpanded ? '▴' : '▾'}
                          </button>
                        </div>

                        {dependsOn.length > 0 && (
                          <div className="dag-deps">依赖: {dependsOn.join(', ')}</div>
                        )}

                        {isIntercepted && (
                          <div className="dag-intercept-row">
                            <span className="it-badge tone-danger">已拦截</span>
                            <span className="dag-intercept-reason">
                              原因：{job.error || '触发循环委派或超深限制'}
                            </span>
                          </div>
                        )}

                        {isUpstreamSkipped && (
                          <div className="dag-skip-note">因上游节点失败已跳过</div>
                        )}

                        {norm === 'failed' && !isIntercepted && (
                          <div className="dag-fail-bar">
                            <span className="dag-fail-summary" title={job.error}>
                              {job.error || '节点执行失败'}
                            </span>
                            <div className="dag-fail-actions">
                              <button
                                type="button"
                                className="dag-retry-btn"
                                disabled={retryingJobId === job.jobId}
                                onClick={() => void handleRetryJob(job.jobId)}
                              >
                                {retryingJobId === job.jobId ? '重试中…' : '重试该节点'}
                              </button>
                              <button
                                type="button"
                                className="dag-err-toggle"
                                onClick={() =>
                                  setExpandedErrors((prev) => ({
                                    ...prev,
                                    [job.jobId]: !prev[job.jobId],
                                  }))
                                }
                              >
                                {isErrExpanded ? '收起错误' : '查看错误详情'}
                              </button>
                            </div>
                          </div>
                        )}

                        {isErrExpanded && job.error && (
                          <pre className="dag-error-detail">{job.error}</pre>
                        )}

                        {isExpanded && (
                          <div className="dag-expand-body">
                            {(streamText || norm === 'running') && (
                              <div className="dag-stream-box">
                                <div className="dag-sub-label">流式执行摘要</div>
                                <div className="dag-stream-text">
                                  {streamText || '正在执行中…'}
                                  {norm === 'running' && <span className="dag-cursor" aria-hidden="true" />}
                                </div>
                              </div>
                            )}

                            {toolCalls.length > 0 && (
                              <details className="dag-tools-details">
                                <summary className="dag-sub-label">
                                  工具调用记录（{toolCalls.length}）
                                </summary>
                                <ul className="dag-tools-list">
                                  {toolCalls.map((tc, idx) => (
                                    <li key={idx} className="dag-tool-row">
                                      <span
                                        className={`dag-tool-dot ${tc.status === 'error' ? 'is-err' : 'is-ok'}`}
                                        aria-hidden="true"
                                      />
                                      <span className="dag-tool-name">
                                        {tc.name}({tc.argsSummary || ''})
                                      </span>
                                      {tc.durationMs != null && (
                                        <span className="dag-tool-dur">
                                          {(tc.durationMs / 1000).toFixed(1)}s
                                        </span>
                                      )}
                                    </li>
                                  ))}
                                </ul>
                              </details>
                            )}

                            {outputText && (
                              <div className="dag-output-box">
                                <div className="dag-output-head">
                                  <span className="dag-sub-label">最终产出</span>
                                  <button
                                    type="button"
                                    className="ny-text-btn"
                                    onClick={() => void handleCopy(job.jobId, outputText)}
                                  >
                                    {copiedKey === job.jobId ? '已复制 ✓' : '复制产出'}
                                  </button>
                                </div>
                                <div className="dag-output-content">{outputText}</div>
                              </div>
                            )}
                          </div>
                        )}
                      </div>
                    </div>
                  )
                })}
              </div>
            )}
          </section>

          {/* 4. 评论时间线与产出沉淀（含附件缩略图与文件胶囊） */}
          <section className="itd-section">
            <div className="itd-section-head">
              <h3 className="itd-section-title">时间线与产出沉淀</h3>
              <span className="itd-mono-meta">{comments.length} 条</span>
            </div>

            {comments.length === 0 ? (
              <div className="itd-empty">暂无时间线记录</div>
            ) : (
              <div className="tl-list">
                {comments.map((c) => {
                  const atts = Array.isArray(c.attachments) ? c.attachments : []
                  const imgAtts = atts.filter((a) => isImageAttachment(a) && (a.url || a.dataUrl))
                  const fileAtts = atts.filter((a) => !(isImageAttachment(a) && (a.url || a.dataUrl)))

                  return (
                    <div
                      key={c.id}
                      className={`tl-item ${c.authorKind === 'system' ? 'is-system' : ''}`}
                    >
                      <span className={`tl-dot kind-${c.authorKind}`} aria-hidden="true" />
                      <div className="tl-content">
                        <div className="tl-meta">
                          <span className="tl-author">
                            {c.authorKind === 'owner'
                              ? '你'
                              : c.authorKind === 'system'
                                ? '系统'
                                : c.authorId}
                          </span>
                          <span className="tl-time" title={c.createdAt}>
                            {formatRelativeTime(c.createdAt)}
                          </span>
                        </div>
                        <div className="tl-body">{c.body}</div>

                        {(imgAtts.length > 0 || fileAtts.length > 0) && (
                          <div className="tl-attachments">
                            {imgAtts.length > 0 && (
                              <div className="tl-img-strip">
                                {imgAtts.map((img, iIdx) => {
                                  const src = img.url || img.dataUrl || ''
                                  return (
                                    <button
                                      key={img.id || iIdx}
                                      type="button"
                                      className="tl-img-btn"
                                      onClick={() => setLightboxImg({ src, name: img.name })}
                                      title={`放大预览：${img.name}`}
                                    >
                                      <img
                                        src={src}
                                        alt={img.name}
                                        className="tl-img-thumb"
                                        loading="lazy"
                                      />
                                    </button>
                                  )
                                })}
                              </div>
                            )}

                            {fileAtts.length > 0 && (
                              <div className="tl-file-strip">
                                {fileAtts.map((f, fIdx) => {
                                  const href = f.url || f.dataUrl
                                  const sizeStr = formatFileSize(f.size)
                                  return href ? (
                                    <a
                                      key={f.id || fIdx}
                                      href={href}
                                      target="_blank"
                                      rel="noopener noreferrer"
                                      className="tl-file-chip"
                                      title={f.name}
                                    >
                                      <Paperclip size={12} />
                                      <span className="tl-file-name">{f.name}</span>
                                      {sizeStr && <span className="tl-file-size">{sizeStr}</span>}
                                    </a>
                                  ) : (
                                    <span key={f.id || fIdx} className="tl-file-chip" title={f.name}>
                                      <Paperclip size={12} />
                                      <span className="tl-file-name">{f.name}</span>
                                      {sizeStr && <span className="tl-file-size">{sizeStr}</span>}
                                    </span>
                                  )
                                })}
                              </div>
                            )}
                          </div>
                        )}
                      </div>
                    </div>
                  )
                })}
              </div>
            )}
          </section>
        </div>

        {/* 5. 底部评论输入区（支持回形针附件选择与可移除芯片） */}
        {item && (
          <div className="itd-composer">
            {pendingAttachments.length > 0 && (
              <div className="itd-composer-chips">
                {pendingAttachments.map((att, idx) => (
                  <span key={att.id || idx} className="itd-composer-chip" title={att.name}>
                    <Paperclip size={11} />
                    <span className="itd-composer-chip-name">{att.name}</span>
                    <button
                      type="button"
                      className="itd-composer-chip-rm"
                      aria-label={`移除附件 ${att.name}`}
                      onClick={() =>
                        setPendingAttachments((prev) => prev.filter((_, i) => i !== idx))
                      }
                    >
                      <X size={11} />
                    </button>
                  </span>
                ))}
              </div>
            )}

            <div className="itd-composer-row">
              <input
                ref={fileInputRef}
                type="file"
                multiple
                hidden
                onChange={(e) => void handlePickAttachments(e)}
              />
              <button
                type="button"
                className="itd-attach-btn"
                disabled={postingComment}
                onClick={() => fileInputRef.current?.click()}
                aria-label="添加附件"
                title="添加附件"
              >
                <Paperclip size={15} />
              </button>
              <textarea
                className="itd-composer-input"
                rows={1}
                disabled={postingComment}
                placeholder="发表评论或补充说明…（⌘/Ctrl + Enter 发送）"
                value={commentText}
                onChange={(e) => setCommentText(e.target.value)}
                onKeyDown={(e) => {
                  if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
                    e.preventDefault()
                    void handleSendComment()
                  }
                }}
              />
              <button
                type="button"
                className="itd-send-btn"
                disabled={postingComment || (!commentText.trim() && pendingAttachments.length === 0)}
                onClick={() => void handleSendComment()}
              >
                <Send size={13} />
                <span>{postingComment ? '发送中' : '发送'}</span>
              </button>
            </div>
          </div>
        )}
      </aside>

      {/* 防误关强制关闭二次确认弹窗（z-index: 80） */}
      {forceConflict && (
        <div
          className="itd-force-backdrop"
          role="presentation"
          onClick={(e) => {
            e.stopPropagation()
            setForceConflict(null)
            setForceReason('')
          }}
        >
          <div
            className="itd-force-modal"
            role="alertdialog"
            aria-modal="true"
            aria-labelledby="itd-force-title"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="itd-force-head">
              <span className="itd-force-ico" aria-hidden="true">
                <AlertTriangle size={16} />
              </span>
              <h3 id="itd-force-title" className="itd-force-title">
                该任务仍有进行中的工作
              </h3>
            </div>

            <p className="itd-force-desc">
              {forceConflict.message ||
                '当前任务下仍有未结束的子任务或待回复决策。强行关闭将中断等待中的流程，请确认是否继续。'}
            </p>

            <ul className="itd-force-summary">
              <li>
                <span className="itd-force-count">{forceConflict.openJobs}</span>
                <span>个运行中的子任务（openJobs）</span>
              </li>
              <li>
                <span className="itd-force-count">{forceConflict.openDelegations}</span>
                <span>个待回复决策（openDelegations）</span>
              </li>
            </ul>

            <input
              type="text"
              className="itd-force-input"
              placeholder="填写强制关闭原因（推荐）…"
              value={forceReason}
              onChange={(e) => setForceReason(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') void handleForceCloseSubmit()
              }}
              autoFocus
            />

            <div className="itd-force-actions">
              <button
                type="button"
                className="itd-btn"
                disabled={mutating}
                onClick={() => {
                  setForceConflict(null)
                  setForceReason('')
                }}
              >
                继续等待
              </button>
              <button
                type="button"
                className="itd-btn-danger-solid"
                disabled={mutating}
                onClick={() => void handleForceCloseSubmit()}
              >
                {mutating ? '处理中…' : '强制关闭'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 图片灯箱预览（z-index: 80） */}
      {lightboxImg && (
        <div
          className="itd-lightbox"
          role="presentation"
          onClick={(e) => {
            e.stopPropagation()
            setLightboxImg(null)
          }}
        >
          <div className="itd-lightbox-inner" onClick={(e) => e.stopPropagation()}>
            <img src={lightboxImg.src} alt={lightboxImg.name} className="itd-lightbox-img" />
            <div className="itd-lightbox-caption">{lightboxImg.name}</div>
          </div>
        </div>
      )}
      {/* Worker 实时执行直播抽屉（z-index: 85） */}
      <DispatchLiveDrawer jobId={liveJobId} onClose={() => setLiveJobId(null)} />
    </div>
  )
}
