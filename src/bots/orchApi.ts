import { ApiError } from './botTaskApi'
import type {
  OrchGate,
  OrchGateOption,
  OrchGateStatus,
  OrchMessage,
  OrchMessageDeliveryStatus,
  OrchMessagePriority,
  OrchMessageType,
  OrchRun,
  OrchRunDetail,
  OrchTask,
  OrchTaskStatus,
} from './orchTypes'

async function reqOrchJson<T>(url: string, init?: RequestInit): Promise<T> {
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

function asString(v: unknown, fallback = ''): string {
  if (typeof v === 'string') return v
  if (typeof v === 'number' && Number.isFinite(v)) return String(v)
  return fallback
}

function asOptionalString(v: unknown): string | null {
  if (typeof v === 'string' && v.trim()) return v
  if (typeof v === 'number' && Number.isFinite(v)) return String(v)
  return null
}

function asNumber(v: unknown, fallback = 0): number {
  const n = typeof v === 'number' ? v : Number(v)
  return Number.isFinite(n) ? n : fallback
}

function parseJsonArray(raw: unknown): unknown[] {
  if (Array.isArray(raw)) return raw
  if (typeof raw === 'string' && raw.trim()) {
    try {
      const parsed = JSON.parse(raw)
      return Array.isArray(parsed) ? parsed : []
    } catch {
      return []
    }
  }
  return []
}

function parseDependsOn(raw: Record<string, any>): string[] {
  const arr = parseJsonArray(raw.dependsOn ?? raw.depends_on ?? raw.depends_on_json)
  return arr.map((x) => String(x || '').trim()).filter(Boolean)
}

function parseGateOptions(raw: Record<string, any>): OrchGateOption[] {
  const arr = parseJsonArray(raw.options ?? raw.options_json)
  const out: OrchGateOption[] = []
  for (const entry of arr) {
    if (typeof entry === 'string' && entry.trim()) {
      out.push({ label: entry.trim(), value: entry.trim() })
    } else if (entry && typeof entry === 'object') {
      const obj = entry as Record<string, unknown>
      const value = asString(obj.value ?? obj.id ?? obj.label ?? obj.text).trim()
      const label = asString(obj.label ?? obj.title ?? obj.text ?? value).trim()
      if (value || label) {
        out.push({
          label: label || value,
          value: value || label,
          description: asString(obj.description).trim() || undefined,
        })
      }
    }
  }
  return out
}

function normalizeTaskStatus(raw: unknown): OrchTaskStatus {
  const s = asString(raw).toLowerCase().trim()
  switch (s) {
    case 'pending':
    case 'ready':
    case 'dispatched':
    case 'blocked':
    case 'completed':
    case 'failed':
    case 'circuit_broken':
      return s
    case 'running':
      return 'dispatched'
    case 'done':
    case 'succeeded':
      return 'completed'
    default:
      return 'pending'
  }
}

function normalizeGateStatus(raw: unknown): OrchGateStatus {
  const s = asString(raw).toLowerCase().trim()
  if (s === 'resolved' || s === 'approved' || s === 'answered') return 'resolved'
  if (s === 'timeout' || s === 'expired') return 'timeout'
  return 'pending'
}

function normalizeMessageType(raw: unknown): OrchMessageType {
  const s = asString(raw).toLowerCase().trim()
  switch (s) {
    case 'worker_done':
    case 'heartbeat':
    case 'escalation':
    case 'question':
    case 'decision_gate':
    case 'status':
      return s
    default:
      return 'status'
  }
}

function normalizeMessagePriority(raw: unknown): OrchMessagePriority {
  const s = asString(raw).toLowerCase().trim()
  if (s === 'urgent' || s === 'high') return s
  return 'normal'
}

function normalizeDeliveryStatus(raw: unknown): OrchMessageDeliveryStatus {
  const s = asString(raw).toLowerCase().trim()
  if (s === 'acknowledged' || s === 'ack') return 'acknowledged'
  if (s === 'fenced') return 'fenced'
  return 'outstanding'
}

export function normalizeOrchRun(raw: any): OrchRun {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, any>
  const id = asString(r.id ?? r.runId ?? r.run_id)
  return {
    id,
    runId: asString(r.runId ?? r.run_id ?? id),
    itemId: r.itemId ?? r.item_id ?? null,
    objective: asString(r.objective ?? r.goal ?? r.title, '未命名编排目标'),
    status: asString(r.status, 'pending'),
    consumerGeneration: asNumber(r.consumerGeneration ?? r.consumer_generation, 0),
    coordinatorBotId: asOptionalString(r.coordinatorBotId ?? r.coordinator_bot_id),
    summary: asOptionalString(r.summary),
    error: asOptionalString(r.error),
    createdAt: asOptionalString(r.createdAt ?? r.created_at) ?? undefined,
    updatedAt: asOptionalString(r.updatedAt ?? r.updated_at) ?? undefined,
    completedAt: asOptionalString(r.completedAt ?? r.completed_at),
  }
}

export function normalizeOrchTask(raw: any): OrchTask {
  const t = (raw && typeof raw === 'object' ? raw : {}) as Record<string, any>
  const id = asString(t.id ?? t.taskId ?? t.task_id)
  const taskKey = asString(t.taskKey ?? t.task_key ?? id)
  return {
    id,
    taskId: asString(t.taskId ?? t.task_id ?? id),
    runId: asString(t.runId ?? t.run_id),
    taskKey,
    title: asString(t.title ?? t.name ?? taskKey, '未命名子任务'),
    description: asOptionalString(t.description) ?? undefined,
    botId: asOptionalString(t.botId ?? t.bot_id ?? t.workerBotId ?? t.worker_bot_id),
    status: normalizeTaskStatus(t.status),
    dependsOn: parseDependsOn(t),
    activeDispatchId: asOptionalString(t.activeDispatchId ?? t.active_dispatch_id ?? t.dispatchId ?? t.dispatch_id),
    attemptCount: asNumber(t.attemptCount ?? t.attempt_count, 0),
    maxAttempts: Math.max(1, asNumber(t.maxAttempts ?? t.max_attempts, 3)),
    lastHeartbeatAt: asOptionalString(t.lastHeartbeatAt ?? t.last_heartbeat_at),
    error: asOptionalString(t.error ?? t.lastError ?? t.last_error),
    resultSummary: asOptionalString(t.resultSummary ?? t.result_summary ?? t.summary),
    createdAt: asOptionalString(t.createdAt ?? t.created_at) ?? undefined,
    updatedAt: asOptionalString(t.updatedAt ?? t.updated_at) ?? undefined,
  }
}

export function normalizeOrchGate(raw: any): OrchGate {
  const g = (raw && typeof raw === 'object' ? raw : {}) as Record<string, any>
  const id = asString(g.id ?? g.gateId ?? g.gate_id)
  return {
    id,
    gateId: asString(g.gateId ?? g.gate_id ?? id),
    runId: asString(g.runId ?? g.run_id),
    taskId: asOptionalString(g.taskId ?? g.task_id),
    title: asString(g.title ?? g.subject, '决策审批'),
    question: asString(g.question ?? g.prompt ?? g.description),
    status: normalizeGateStatus(g.status),
    options: parseGateOptions(g),
    resolution: asOptionalString(g.resolution),
    resolvedBy: asOptionalString(g.resolvedBy ?? g.resolved_by),
    deadlineAt: asOptionalString(g.deadlineAt ?? g.deadline_at),
    createdAt: asOptionalString(g.createdAt ?? g.created_at) ?? undefined,
    resolvedAt: asOptionalString(g.resolvedAt ?? g.resolved_at),
  }
}

export function normalizeOrchMessage(raw: any): OrchMessage {
  const m = (raw && typeof raw === 'object' ? raw : {}) as Record<string, any>
  const id = asString(m.id ?? m.messageId ?? m.message_id)
  let payload: Record<string, unknown> | string | null = null
  const rawPayload = m.payload ?? m.payload_json
  if (typeof rawPayload === 'string' && rawPayload.trim()) {
    try {
      const parsed = JSON.parse(rawPayload)
      payload = parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : rawPayload
    } catch {
      payload = rawPayload
    }
  } else if (rawPayload && typeof rawPayload === 'object') {
    payload = rawPayload as Record<string, unknown>
  }

  const payloadObj = payload && typeof payload === 'object' ? payload : null
  const summary =
    asOptionalString(m.summary ?? m.body ?? m.subject) ??
    asOptionalString(payloadObj?.summary ?? payloadObj?.message ?? payloadObj?.body ?? payloadObj?.reason) ??
    (typeof payload === 'string' ? payload : undefined)

  return {
    id,
    messageId: asString(m.messageId ?? m.message_id ?? id),
    runId: asString(m.runId ?? m.run_id),
    taskId: asOptionalString(m.taskId ?? m.task_id),
    type: normalizeMessageType(m.type ?? m.messageType ?? m.message_type),
    priority: normalizeMessagePriority(m.priority),
    deliveryStatus: normalizeDeliveryStatus(m.deliveryStatus ?? m.delivery_status),
    fromActor: asOptionalString(m.fromActor ?? m.from_actor ?? m.fromBotId ?? m.from_bot_id ?? m.sender),
    toActor: asOptionalString(m.toActor ?? m.to_actor ?? m.toBotId ?? m.to_bot_id ?? m.recipient),
    summary,
    payload,
    createdAt: asOptionalString(m.createdAt ?? m.created_at) ?? undefined,
  }
}

export async function listOrchRunsApi(itemId: number | string): Promise<OrchRun[]> {
  const qs = new URLSearchParams({ itemId: String(itemId) }).toString()
  try {
    const data = await reqOrchJson<{ ok?: boolean; runs?: unknown[] }>(`/api/bots/orch/runs?${qs}`)
    const list = Array.isArray(data?.runs) ? data.runs : []
    return list.map(normalizeOrchRun).filter((r) => r.runId.length > 0)
  } catch (err) {
    if (err instanceof ApiError && err.status === 404) {
      return []
    }
    throw err
  }
}

export async function getOrchRunDetailApi(runId: string): Promise<OrchRunDetail> {
  const data = await reqOrchJson<{
    ok?: boolean
    run?: unknown
    tasks?: unknown[]
    gates?: unknown[]
    messages?: unknown[]
  }>(`/api/bots/orch/runs/${encodeURIComponent(runId)}`)
  return {
    run: normalizeOrchRun(data?.run),
    tasks: Array.isArray(data?.tasks) ? data.tasks.map(normalizeOrchTask) : [],
    gates: Array.isArray(data?.gates) ? data.gates.map(normalizeOrchGate) : [],
    messages: Array.isArray(data?.messages) ? data.messages.map(normalizeOrchMessage) : [],
  }
}

export async function resolveOrchGateApi(
  gateId: string,
  resolution: string,
  resolvedBy = 'owner',
): Promise<{ ok: boolean; gate?: OrchGate; run?: OrchRun }> {
  const data = await reqOrchJson<{ ok?: boolean; gate?: unknown; run?: unknown }>(
    `/api/bots/orch/gates/${encodeURIComponent(gateId)}/resolve`,
    {
      method: 'POST',
      body: JSON.stringify({ resolution, resolvedBy }),
    },
  )
  return {
    ok: data?.ok !== false,
    gate: data?.gate ? normalizeOrchGate(data.gate) : undefined,
    run: data?.run ? normalizeOrchRun(data.run) : undefined,
  }
}

export async function retryOrchTaskApi(
  taskId: string,
): Promise<{ ok: boolean; task?: OrchTask; run?: OrchRun }> {
  const data = await reqOrchJson<{ ok?: boolean; task?: unknown; run?: unknown }>(
    `/api/bots/orch/tasks/${encodeURIComponent(taskId)}/retry`,
    {
      method: 'POST',
      body: JSON.stringify({}),
    },
  )
  return {
    ok: data?.ok !== false,
    task: data?.task ? normalizeOrchTask(data.task) : undefined,
    run: data?.run ? normalizeOrchRun(data.run) : undefined,
  }
}
