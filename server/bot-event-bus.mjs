/**
 * 内部事件总线与异步回调唤醒（Reactive Wakeup）。
 *
 * - 单例 EventEmitter + SQLite bot_events 持久化写穿（Write-through）；
 * - 支持按 sessionId 订阅实时事件与按 Last-Event-ID 断线补发；
 * - 当子 Job 进入终态（job.completed / job.failed）或 delegation.needs_input 时，
 *   自动触发父会话唤醒回调（消除主对话轮询）。
 */
import { EventEmitter } from 'node:events'
import { appendBotEvent, listBotEventsAfter } from './bot-db.mjs'

const WAKEUP_EVENT_TYPES = new Set([
  'job.completed',
  'job.failed',
  'delegation.needs_input',
  'item.needs_you',
])

const emitter = new EventEmitter()
emitter.setMaxListeners(200)

const parentWakeupHandlers = new Set()
const pendingWakeupsBySession = new Map()

/**
 * 发布事件：先写入 bot_events 拿到自增 seq，再向内存订阅者广播。
 * 对于高频流式事件（如 job.step.delta），支持 persist=false 仅实时广播不落库。
 */
export function publishBotEvent({
  eventType,
  itemId = null,
  jobId = '',
  sessionId = '',
  payload = {},
  persist = true,
} = {}) {
  const frame = persist
    ? appendBotEvent({ eventType, itemId, jobId, sessionId, payload })
    : {
        seq: 0,
        eventType: String(eventType || 'unknown'),
        itemId: itemId != null ? Number(itemId) : null,
        jobId: String(jobId || ''),
        sessionId: String(sessionId || ''),
        timestamp: new Date().toISOString(),
        payload: payload ?? {},
      }

  emitter.emit('event', frame)
  emitter.emit(frame.eventType, frame)

  if (WAKEUP_EVENT_TYPES.has(frame.eventType)) {
    triggerParentSessionWakeup(frame)
  }
  return frame
}

/**
 * 订阅实时事件，返回取消订阅函数。
 */
export function subscribeBotEvents(listener, { sessionId = '', eventTypes = null } = {}) {
  const typeSet = Array.isArray(eventTypes) && eventTypes.length > 0 ? new Set(eventTypes) : null
  const sid = String(sessionId || '').trim()
  const wrapped = (frame) => {
    if (sid && frame.sessionId && frame.sessionId !== sid) return
    if (typeSet && !typeSet.has(frame.eventType)) return
    try {
      listener(frame)
    } catch {}
  }
  emitter.on('event', wrapped)
  return () => {
    emitter.off('event', wrapped)
  }
}

/**
 * 从持久化 bot_events 补发 seq > lastEventId 的历史事件（用于 SSE Last-Event-ID 断线重连）。
 */
export function replayBotEvents(lastEventId = 0, { sessionId = '', limit = 200 } = {}) {
  return listBotEventsAfter(lastEventId, { sessionId, limit })
}

/**
 * 注册父会话反应式唤醒处理器。
 */
export function onParentSessionWakeup(handler) {
  if (typeof handler !== 'function') return () => {}
  parentWakeupHandlers.add(handler)
  return () => {
    parentWakeupHandlers.delete(handler)
  }
}

function triggerParentSessionWakeup(frame) {
  const wakeup = {
    seq: frame.seq,
    eventType: frame.eventType,
    sessionId: frame.sessionId,
    itemId: frame.itemId,
    jobId: frame.jobId,
    timestamp: frame.timestamp,
    payload: frame.payload,
  }
  if (frame.sessionId) {
    const queue = pendingWakeupsBySession.get(frame.sessionId) || []
    queue.push(wakeup)
    if (queue.length > 50) queue.shift()
    pendingWakeupsBySession.set(frame.sessionId, queue)
  }
  for (const handler of parentWakeupHandlers) {
    try {
      handler(wakeup)
    } catch {}
  }
}

/**
 * 消费指定父会话积压的唤醒回调消息。
 */
export function drainParentSessionWakeups(sessionId) {
  const sid = String(sessionId || '').trim()
  if (!sid) return []
  const list = pendingWakeupsBySession.get(sid) || []
  pendingWakeupsBySession.delete(sid)
  return list
}

/**
 * 将事件帧格式化为标准 SSE 文本帧。
 */
export function formatSseFrame(frame) {
  const lines = []
  if (frame.seq > 0) lines.push(`id: ${frame.seq}`)
  lines.push(`event: ${frame.eventType}`)
  lines.push(`data: ${JSON.stringify(frame)}`)
  return `${lines.join('\n')}\n\n`
}
