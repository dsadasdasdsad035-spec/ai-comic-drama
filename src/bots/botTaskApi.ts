import { useEffect, useState } from 'react'
import type {
  BotDelegation,
  BotEventFrame,
  BotItem,
  BotItemDetail,
  BotItemListPage,
  BotItemListParams,
  BotItemStatus,
  BotJob,
  BotJobDetail,
  OpenWorkConflictDetail,
  SseConnectionState,
} from './botTaskTypes'

export class ApiError extends Error {
  status: number
  code?: string
  data?: unknown
  constructor(message: string, status: number, code?: string, data?: unknown) {
    super(message)
    this.status = status
    this.code = code
    this.data = data
  }
}

async function reqJson<T>(url: string, init?: RequestInit): Promise<T> {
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
      data?.code,
      data,
    )
  }
  return data as T
}

export async function fetchBotItems(
  params?: BotItemListParams,
): Promise<{ items: BotItem[]; total?: number; nextCursor?: string | null; hasMore?: boolean }> {
  const sp = new URLSearchParams()
  if (params?.status && params.status !== 'all') sp.set('status', params.status)
  if (params?.sessionId) sp.set('sessionId', params.sessionId)
  if (params?.groupId) sp.set('groupId', params.groupId)
  if (params?.botId) sp.set('botId', params.botId)
  if (params?.keyword && params.keyword.trim()) sp.set('keyword', params.keyword.trim())
  if (params?.cursor) sp.set('cursor', params.cursor)
  if (params?.limit != null) sp.set('limit', String(params.limit))
  if (params?.offset != null) sp.set('offset', String(params.offset))
  const qs = sp.toString()
  return reqJson(`/api/bots/items${qs ? `?${qs}` : ''}`)
}

export async function listBotItemsPageApi(params?: BotItemListParams): Promise<BotItemListPage> {
  const res = await fetchBotItems(params)
  const items = Array.isArray(res.items) ? res.items : []
  const total = typeof res.total === 'number' && Number.isFinite(res.total) ? res.total : items.length
  let nextCursor: string | null = null
  if (typeof res.nextCursor === 'string' && res.nextCursor.trim()) {
    nextCursor = res.nextCursor
  } else if (res.nextCursor === null) {
    nextCursor = null
  } else if (res.hasMore === true && items.length > 0) {
    nextCursor = String(items[items.length - 1].id)
  }
  return { items, nextCursor, total }
}

export async function listBotItemsApi(params?: BotItemListParams): Promise<BotItem[]> {
  const page = await listBotItemsPageApi(params)
  return page.items
}

export async function createBotItemApi(input: {
  title: string
  description?: string
  doneMeans?: string
  ownerBotId?: string
  status?: BotItemStatus
}): Promise<{ ok: true; item: BotItem }> {
  return reqJson('/api/bots/items', {
    method: 'POST',
    body: JSON.stringify(input),
  })
}

export async function fetchBotItemDetail(itemId: number): Promise<BotItemDetail> {
  return reqJson(`/api/bots/items/${encodeURIComponent(String(itemId))}`)
}

export function isConflictError(err: unknown): boolean {
  if (err instanceof ApiError) {
    if (err.status === 409) return true
    if (err.code === 'CONFLICT' || err.code === 'VERSION_CONFLICT') return true
  }
  return false
}

export function isOpenWorkConflictError(err: unknown): boolean {
  if (!(err instanceof ApiError) || err.status !== 409) return false
  const data = err.data && typeof err.data === 'object' ? (err.data as Record<string, unknown>) : null
  const code = String(data?.error || data?.code || err.code || '').trim()
  return code === 'item_has_open_work'
}

export function getOpenWorkConflictDetail(err: unknown): OpenWorkConflictDetail | null {
  if (!isOpenWorkConflictError(err) || !(err instanceof ApiError)) return null
  const data = (err.data && typeof err.data === 'object' ? err.data : {}) as Record<string, unknown>
  const rawJobs = data.openJobs ?? data.open_jobs
  const rawDelegations = data.openDelegations ?? data.open_delegations
  const parsedJobs = Array.isArray(rawJobs) ? rawJobs.length : Number(rawJobs || 0)
  const parsedDelegations = Array.isArray(rawDelegations)
    ? rawDelegations.length
    : Number(rawDelegations || 0)
  const openJobs = Number.isFinite(parsedJobs) ? parsedJobs : 0
  const openDelegations = Number.isFinite(parsedDelegations) ? parsedDelegations : 0
  const openJobIds = Array.isArray(rawJobs)
    ? rawJobs.map((j) => (typeof j === 'string' ? j : String((j as any)?.jobId || (j as any)?.id || ''))).filter(Boolean)
    : undefined
  const openDelegationIds = Array.isArray(rawDelegations)
    ? rawDelegations
        .map((d) => (typeof d === 'string' ? d : String((d as any)?.taskId || (d as any)?.id || '')))
        .filter(Boolean)
    : undefined
  return {
    error: 'item_has_open_work',
    message: String(data.message || err.message || '该任务仍有进行中的工作'),
    openJobs,
    openDelegations,
    ...(openJobIds ? { openJobIds } : {}),
    ...(openDelegationIds ? { openDelegationIds } : {}),
  }
}

export async function patchBotItemApi(
  itemId: number | string,
  patch: Partial<{
    title: string
    description: string
    doneMeans: string
    status: BotItemStatus
    waitingNote: string
    expectedVersion: number
    force: boolean
    reason: string
  }>,
): Promise<{ ok: true; item: BotItem }> {
  return reqJson(`/api/bots/items/${encodeURIComponent(String(itemId))}`, {
    method: 'PATCH',
    body: JSON.stringify(patch),
  })
}

export function markBotItemSeenLocally(itemId: number | string): void {
  const targetId = Number(itemId)
  if (!Number.isFinite(targetId)) return
  const idx = state.items.findIndex((x) => x.id === targetId)
  if (idx < 0 || !state.items[idx].hasUnread) return
  const copy = state.items.slice()
  copy[idx] = {
    ...copy[idx],
    hasUnread: false,
    seenAt: new Date().toISOString(),
  }
  state.items = copy
  emit()
}

export async function markBotItemSeenApi(
  itemId: number | string,
): Promise<{ ok: boolean; item?: BotItem; seenAt?: string }> {
  markBotItemSeenLocally(itemId)
  const res = await reqJson<{ ok: boolean; item?: BotItem; seenAt?: string }>(
    `/api/bots/items/${encodeURIComponent(String(itemId))}/seen`,
    {
      method: 'POST',
      body: JSON.stringify({}),
    },
  )
  if (res.item) {
    const idx = state.items.findIndex((x) => x.id === res.item!.id)
    if (idx >= 0) {
      const copy = state.items.slice()
      copy[idx] = { ...copy[idx], ...res.item, hasUnread: false }
      state.items = copy
      emit()
    }
  }
  return res
}

export async function reassignBotItemApi(
  itemId: number | string,
  ownerBotId: string,
): Promise<{ ok: boolean; item?: BotItem }> {
  const res = await reqJson<{ ok: boolean; item?: BotItem }>(
    `/api/bots/items/${encodeURIComponent(String(itemId))}/reassign`,
    {
      method: 'POST',
      body: JSON.stringify({ botId: ownerBotId }),
    },
  )
  if (res.item) {
    const idx = state.items.findIndex((x) => x.id === res.item!.id)
    if (idx >= 0) {
      const copy = state.items.slice()
      copy[idx] = res.item
      state.items = copy
      emit()
    }
  }
  return res
}

export async function postBotItemCommentApi(
  itemId: number,
  body: {
    authorKind?: 'owner' | 'bot' | 'system'
    authorId?: string
    body: string
  },
): Promise<{ ok: true; comment: unknown }> {
  return reqJson(`/api/bots/items/${encodeURIComponent(String(itemId))}/comments`, {
    method: 'POST',
    body: JSON.stringify(body),
  })
}

export async function fetchBotDelegations(params?: {
  status?: string
  itemId?: number | null
}): Promise<{ ok: true; delegations: BotDelegation[] }> {
  const sp = new URLSearchParams()
  if (params?.status) sp.set('status', params.status)
  if (params?.itemId != null) sp.set('itemId', String(params.itemId))
  const qs = sp.toString()
  return reqJson(`/api/bots/delegations${qs ? `?${qs}` : ''}`)
}

export async function replyBotDelegationApi(
  taskId: string,
  reply: string,
): Promise<{ ok: boolean; [key: string]: unknown }> {
  return reqJson(`/api/bots/delegations/${encodeURIComponent(taskId)}/reply`, {
    method: 'POST',
    body: JSON.stringify({ reply }),
  })
}

export async function fetchBotJobs(params?: {
  itemId?: number | null
  status?: string
  sessionId?: string
}): Promise<{ jobs: BotJob[] }> {
  const sp = new URLSearchParams()
  if (params?.itemId != null) sp.set('itemId', String(params.itemId))
  if (params?.status) sp.set('status', params.status)
  if (params?.sessionId) sp.set('sessionId', params.sessionId)
  const qs = sp.toString()
  return reqJson(`/api/bots/jobs${qs ? `?${qs}` : ''}`)
}

export async function getBotJobDetailApi(jobId: string): Promise<BotJobDetail> {
  const data = await reqJson<any>(`/api/bots/jobs/${encodeURIComponent(jobId)}`)
  const raw = (data && typeof data === 'object' ? (data.job ?? data.data ?? data) : {}) as Record<string, any>
  const resultObj =
    raw.result && typeof raw.result === 'object' ? (raw.result as Record<string, any>) : null
  const rawToolCalls = Array.isArray(raw.toolCalls)
    ? raw.toolCalls
    : Array.isArray(resultObj?.toolCalls)
      ? resultObj.toolCalls
      : []
  const promptText =
    typeof raw.prompt === 'string' && raw.prompt
      ? raw.prompt
      : typeof raw.task === 'string' && raw.task
        ? raw.task
        : typeof raw.spec === 'string'
          ? raw.spec
          : ''
  const streamText =
    typeof raw.streamText === 'string'
      ? raw.streamText
      : typeof raw.stream_text === 'string'
        ? raw.stream_text
        : ''
  const reasoning =
    typeof raw.reasoning === 'string'
      ? raw.reasoning
      : typeof resultObj?.reasoning === 'string'
        ? resultObj.reasoning
        : ''

  return {
    ...raw,
    id: typeof raw.id === 'string' ? raw.id : typeof raw.jobId === 'string' ? raw.jobId : jobId,
    jobId: typeof raw.jobId === 'string' && raw.jobId ? raw.jobId : typeof raw.id === 'string' && raw.id ? raw.id : jobId,
    botId: typeof raw.botId === 'string' ? raw.botId : typeof raw.bot_id === 'string' ? raw.bot_id : undefined,
    botName: typeof raw.botName === 'string' ? raw.botName : typeof raw.bot_name === 'string' ? raw.bot_name : undefined,
    botAvatar: typeof raw.botAvatar === 'string' ? raw.botAvatar : typeof raw.bot_avatar === 'string' ? raw.bot_avatar : undefined,
    groupId: raw.groupId ?? raw.group_id ?? null,
    sessionId: typeof raw.sessionId === 'string' ? raw.sessionId : typeof raw.session_id === 'string' ? raw.session_id : undefined,
    itemId: raw.itemId ?? raw.item_id ?? null,
    status: typeof raw.status === 'string' && raw.status ? raw.status : 'running',
    prompt: promptText,
    task: typeof raw.task === 'string' ? raw.task : promptText,
    spec: typeof raw.spec === 'string' ? raw.spec : undefined,
    result: raw.result ?? null,
    summary: typeof raw.summary === 'string' ? raw.summary : typeof resultObj?.summary === 'string' ? resultObj.summary : '',
    error: typeof raw.error === 'string' ? raw.error : null,
    startedAt: typeof raw.startedAt === 'string' ? raw.startedAt : typeof raw.started_at === 'string' ? raw.started_at : undefined,
    finishedAt: typeof raw.finishedAt === 'string' ? raw.finishedAt : typeof raw.finished_at === 'string' ? raw.finished_at : undefined,
    updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : typeof raw.updated_at === 'string' ? raw.updated_at : undefined,
    durationMs: typeof raw.durationMs === 'number' ? raw.durationMs : typeof raw.duration_ms === 'number' ? raw.duration_ms : undefined,
    streamText,
    reasoning,
    toolCalls: rawToolCalls,
  }
}

export async function retryBotJobApi(jobId: string): Promise<{ ok: boolean; job?: BotJob }> {
  return reqJson(`/api/bots/jobs/${encodeURIComponent(jobId)}/retry`, {
    method: 'POST',
    body: JSON.stringify({}),
  })
}

export async function cancelBotJobApi(jobId: string): Promise<{ ok: boolean; job?: BotJob }> {
  return reqJson(`/api/bots/jobs/${encodeURIComponent(jobId)}/cancel`, {
    method: 'POST',
    body: JSON.stringify({}),
  })
}

// ============================================================================
// 全局 Bot 任务中心 Store + SSE 订阅（支持 Last-Event-ID 断线重连）
// ============================================================================

export interface BotTaskSnapshot {
  items: BotItem[]
  delegations: BotDelegation[]
  jobs: BotJob[]
  streamingByJobId: Record<string, string>
  sseState: SseConnectionState
  lastEventId: number
  loading: boolean
  lastSyncedAt: number
}

const state: BotTaskSnapshot = {
  items: [],
  delegations: [],
  jobs: [],
  streamingByJobId: {},
  sseState: 'disconnected',
  lastEventId: 0,
  loading: false,
  lastSyncedAt: 0,
}

const listeners = new Set<() => void>()
const eventListeners = new Set<(frame: BotEventFrame) => void>()

let started = false
let reconnectTimer: ReturnType<typeof setTimeout> | null = null
let abortCtrl: AbortController | null = null
let refreshTimer: ReturnType<typeof setTimeout> | null = null
let reconnectAttempt = 0

function emit() {
  for (const fn of listeners) {
    try {
      fn()
    } catch {}
  }
}

export function subscribeBotEventFrames(fn: (frame: BotEventFrame) => void): () => void {
  eventListeners.add(fn)
  return () => {
    eventListeners.delete(fn)
  }
}

export async function refreshBotTaskData(): Promise<void> {
  state.loading = true
  emit()
  try {
    const [itemsRes, delRes, jobsRes] = await Promise.allSettled([
      fetchBotItems({ limit: 100 }),
      fetchBotDelegations({ status: 'pending' }),
      fetchBotJobs(),
    ])
    if (itemsRes.status === 'fulfilled' && Array.isArray(itemsRes.value.items)) {
      state.items = itemsRes.value.items
    }
    if (delRes.status === 'fulfilled' && Array.isArray(delRes.value.delegations)) {
      state.delegations = delRes.value.delegations
    }
    if (jobsRes.status === 'fulfilled' && Array.isArray(jobsRes.value.jobs)) {
      state.jobs = jobsRes.value.jobs
    }
    state.lastSyncedAt = Date.now()
  } finally {
    state.loading = false
    emit()
  }
}

function scheduleRefresh() {
  if (refreshTimer) return
  refreshTimer = setTimeout(() => {
    refreshTimer = null
    void refreshBotTaskData()
  }, 180)
}

function handleSseFrame(frame: BotEventFrame) {
  if (frame.seq > state.lastEventId) {
    state.lastEventId = frame.seq
  }
  const type = frame.eventType || ''
  if (type === 'job.step.delta' && frame.jobId) {
    const delta = String(frame.payload?.delta || frame.payload?.text || '')
    if (delta) {
      state.streamingByJobId = {
        ...state.streamingByJobId,
        [frame.jobId]: (state.streamingByJobId[frame.jobId] || '') + delta,
      }
      emit()
    }
  } else if (type === 'item.updated' && frame.payload?.item) {
    const nextItem = frame.payload.item as BotItem
    const idx = state.items.findIndex((x) => x.id === nextItem.id)
    if (idx >= 0) {
      const copy = state.items.slice()
      copy[idx] = nextItem
      state.items = copy
    } else {
      state.items = [nextItem, ...state.items]
    }
    emit()
  } else if (
    type === 'item.needs_you' ||
    type === 'delegation.needs_input' ||
    type === 'delegation.answered' ||
    type === 'item.commented' ||
    type.startsWith('job.')
  ) {
    if ((type === 'job.completed' || type === 'job.failed') && frame.jobId) {
      const nextMap = { ...state.streamingByJobId }
      delete nextMap[frame.jobId]
      state.streamingByJobId = nextMap
    }
    scheduleRefresh()
  }

  for (const fn of eventListeners) {
    try {
      fn(frame)
    } catch {}
  }
}

async function connectSse() {
  if (!started) return
  if (abortCtrl) {
    try {
      abortCtrl.abort()
    } catch {}
  }
  const ctrl = new AbortController()
  abortCtrl = ctrl

  state.sseState = reconnectAttempt === 0 ? 'reconnecting' : 'reconnecting'
  emit()

  try {
    const headers: Record<string, string> = {
      Accept: 'text/event-stream',
    }
    if (state.lastEventId > 0) {
      headers['Last-Event-ID'] = String(state.lastEventId)
    }
    const qs = state.lastEventId > 0 ? `?lastEventId=${state.lastEventId}` : ''
    const res = await fetch(`/api/bots/events/stream${qs}`, {
      method: 'GET',
      headers,
      signal: ctrl.signal,
    })

    if (!res.ok || !res.body) {
      throw new Error(`SSE HTTP ${res.status}`)
    }

    reconnectAttempt = 0
    state.sseState = 'connected'
    emit()

    const reader = res.body.getReader()
    const decoder = new TextDecoder()
    let buffer = ''
    let curEvent = ''
    let curId = 0
    let dataLines: string[] = []

    const flushEvent = () => {
      if (dataLines.length === 0) {
        curEvent = ''
        curId = 0
        return
      }
      const raw = dataLines.join('\n')
      dataLines = []
      try {
        const parsed = JSON.parse(raw) as BotEventFrame
        if (curId > 0 && !parsed.seq) parsed.seq = curId
        if (curEvent && !parsed.eventType) parsed.eventType = curEvent
        handleSseFrame(parsed)
      } catch {}
      curEvent = ''
      curId = 0
    }

    while (true) {
      const { value, done } = await reader.read()
      if (done) break
      buffer += decoder.decode(value, { stream: true })
      const lines = buffer.split(/\r?\n/)
      buffer = lines.pop() || ''
      for (const line of lines) {
        if (line === '') {
          flushEvent()
        } else if (line.startsWith(':')) {
          // heartbeat / comment
        } else if (line.startsWith('id:')) {
          const n = Number(line.slice(3).trim())
          if (Number.isFinite(n) && n > 0) curId = n
        } else if (line.startsWith('event:')) {
          curEvent = line.slice(6).trim()
        } else if (line.startsWith('data:')) {
          dataLines.push(line.slice(5).trimStart())
        }
      }
    }
  } catch {
    if (ctrl.signal.aborted) return
  }

  if (!started) return
  state.sseState = 'reconnecting'
  emit()
  reconnectAttempt += 1
  const delay = Math.min(15_000, 1000 * Math.pow(1.6, Math.min(reconnectAttempt, 6)))
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null
    void connectSse()
  }, delay)
}

export function ensureBotTaskStreamStarted() {
  if (started) return
  started = true
  void refreshBotTaskData()
  void connectSse()
}

export function useBotTaskStore(): BotTaskSnapshot {
  const [, setTick] = useState(0)
  useEffect(() => {
    ensureBotTaskStreamStarted()
    const fn = () => setTick((t) => t + 1)
    listeners.add(fn)
    return () => {
      listeners.delete(fn)
    }
  }, [])
  return state
}

export function formatRelativeTime(iso: string): string {
  if (!iso) return ''
  const ts = Date.parse(iso)
  if (!Number.isFinite(ts)) return ''
  const diff = Math.max(0, Math.floor((Date.now() - ts) / 1000))
  if (diff < 60) return `${diff}s前`
  if (diff < 3600) return `${Math.floor(diff / 60)}m前`
  if (diff < 86400) return `${Math.floor(diff / 3600)}h前`
  return `${Math.floor(diff / 86400)}d前`
}

export function formatDurationSec(startedAt?: string, finishedAt?: string, durationMs?: number): string {
  if (typeof durationMs === 'number' && Number.isFinite(durationMs) && durationMs >= 0) {
    return `${(durationMs / 1000).toFixed(1)}s`
  }
  if (!startedAt) return ''
  const s = Date.parse(startedAt)
  if (!Number.isFinite(s)) return ''
  const e = finishedAt ? Date.parse(finishedAt) : Date.now()
  if (!Number.isFinite(e) || e < s) return ''
  return `${((e - s) / 1000).toFixed(1)}s`
}
