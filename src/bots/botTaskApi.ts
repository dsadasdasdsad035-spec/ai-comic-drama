import { useEffect, useState } from 'react'
import type {
  BotDelegation,
  BotEventFrame,
  BotItem,
  BotItemDetail,
  BotItemStatus,
  BotJob,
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

export async function fetchBotItems(params?: {
  status?: string
  sessionId?: string
  limit?: number
  offset?: number
}): Promise<{ items: BotItem[]; total?: number }> {
  const sp = new URLSearchParams()
  if (params?.status) sp.set('status', params.status)
  if (params?.sessionId) sp.set('sessionId', params.sessionId)
  if (params?.limit != null) sp.set('limit', String(params.limit))
  if (params?.offset != null) sp.set('offset', String(params.offset))
  const qs = sp.toString()
  return reqJson(`/api/bots/items${qs ? `?${qs}` : ''}`)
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

export async function patchBotItemApi(
  itemId: number,
  patch: Partial<{
    title: string
    description: string
    doneMeans: string
    status: BotItemStatus
    waitingNote: string
    expectedVersion: number
  }>,
): Promise<{ ok: true; item: BotItem }> {
  return reqJson(`/api/bots/items/${encodeURIComponent(String(itemId))}`, {
    method: 'PATCH',
    body: JSON.stringify(patch),
  })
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
