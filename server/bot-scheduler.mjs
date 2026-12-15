/**
 * Bot 常驻调度器、Webhook 网关与一次性 Wait+Deadline 引擎（P1 核心）。
 *
 * 能力覆盖：
 * 1. 分钟级防重入 Cron 常驻调度器（支持时区与内存并发防重入锁 runningTriggerIds）；
 * 2. 带 HMAC-SHA256 签名校验（crypto.timingSafeEqual）的 Webhook 网关（202 Accepted 异步落盘）；
 * 3. 一次性条件等待（Wait + Deadline 超时机制，原子抢占，先到者胜出）。
 */
import crypto from 'node:crypto'
import {
  claimBotTriggerOnce,
  getBotTriggerRow,
  insertBotTriggerRun,
  listBotTriggerRows,
  updateBotTriggerRunState,
} from './bot-db.mjs'
import { publishBotEvent, subscribeBotEvents } from './bot-event-bus.mjs'
import { delegateToBot, startBotJob } from './bot-orchestrator.mjs'

const runningTriggerIds = new Set()
let schedulerTimer = null
let eventUnsubscribe = null
let schedulerRunTurn = null

// ============================================================================
// Cron 表达式解析（5 段：min hour dom mon dow）+ 时区支持
// ============================================================================

function parseCronField(expr, min, max, { isDow = false } = {}) {
  const allowed = new Set()
  const raw = String(expr || '*').trim()
  for (const part of raw.split(',')) {
    const token = part.trim()
    if (!token) continue
    const [rangePart, stepPart] = token.split('/')
    const step = stepPart !== undefined ? Number(stepPart) : 1
    if (!Number.isInteger(step) || step <= 0) {
      throw new Error(`Cron 步长不合法：${token}`)
    }
    let start = min
    let end = max
    if (rangePart !== '*') {
      if (rangePart.includes('-')) {
        const [a, b] = rangePart.split('-').map(Number)
        if (!Number.isInteger(a) || !Number.isInteger(b)) {
          throw new Error(`Cron 范围不合法：${token}`)
        }
        start = a
        end = b
      } else {
        const v = Number(rangePart)
        if (!Number.isInteger(v)) throw new Error(`Cron 数值不合法：${token}`)
        start = v
        end = stepPart !== undefined ? max : v
      }
    }
    for (let v = start; v <= end; v += step) {
      const normalized = isDow && v === 7 ? 0 : v
      if (normalized < min || normalized > max) {
        throw new Error(`Cron 数值越界：${v} (允许 ${min}-${max})`)
      }
      allowed.add(normalized)
    }
  }
  if (allowed.size === 0) throw new Error(`Cron 字段为空：${expr}`)
  return allowed
}

export function parseCronExpression(schedule) {
  const parts = String(schedule || '').trim().split(/\s+/)
  if (parts.length !== 5) {
    throw new Error(`Cron 表达式必须为 5 段（分 时 日 月 周）：${schedule}`)
  }
  return {
    minute: parseCronField(parts[0], 0, 59),
    hour: parseCronField(parts[1], 0, 23),
    dom: parseCronField(parts[2], 1, 31),
    month: parseCronField(parts[3], 1, 12),
    dow: parseCronField(parts[4], 0, 6, { isDow: true }),
    domWildcard: parts[2].trim() === '*',
    dowWildcard: parts[4].trim() === '*',
  }
}

const WEEKDAY_MAP = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 }

function getDatePartsInTimezone(date, timezone = '') {
  const tz = String(timezone || '').trim()
  if (!tz) {
    return {
      minute: date.getMinutes(),
      hour: date.getHours(),
      dom: date.getDate(),
      month: date.getMonth() + 1,
      dow: date.getDay(),
    }
  }
  const fmt = new Intl.DateTimeFormat('en-US', {
    timeZone: tz,
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    hour: 'numeric',
    minute: 'numeric',
    weekday: 'short',
    hour12: false,
  })
  const parts = fmt.formatToParts(date)
  const map = Object.fromEntries(parts.map((p) => [p.type, p.value]))
  const hour = Number(map.hour) === 24 ? 0 : Number(map.hour)
  return {
    minute: Number(map.minute),
    hour,
    dom: Number(map.day),
    month: Number(map.month),
    dow: WEEKDAY_MAP[map.weekday] ?? 0,
  }
}

function matchesCron(parsed, parts) {
  if (!parsed.minute.has(parts.minute)) return false
  if (!parsed.hour.has(parts.hour)) return false
  if (!parsed.month.has(parts.month)) return false
  const domMatch = parsed.dom.has(parts.dom)
  const dowMatch = parsed.dow.has(parts.dow)
  if (!parsed.domWildcard && !parsed.dowWildcard) return domMatch || dowMatch
  return domMatch && dowMatch
}

/**
 * 计算下一次 Cron 触发时间（ISO8601），从 fromDate 之后的下一整分钟开始扫描。
 */
export function computeNextCronRun(schedule, { fromDate = new Date(), timezone = '' } = {}) {
  const parsed = parseCronExpression(schedule)
  const base = fromDate instanceof Date ? new Date(fromDate.getTime()) : new Date(fromDate)
  base.setSeconds(0, 0)
  base.setMinutes(base.getMinutes() + 1)

  // 最多向前扫描 366 天（527040 分钟）
  const maxMinutes = 366 * 24 * 60
  for (let i = 0; i < maxMinutes; i += 1) {
    const candidate = new Date(base.getTime() + i * 60_000)
    const parts = getDatePartsInTimezone(candidate, timezone)
    if (matchesCron(parsed, parts)) {
      return candidate.toISOString()
    }
  }
  return ''
}

// ============================================================================
// HMAC-SHA256 Webhook 签名与异步网关
// ============================================================================

export function signWebhookPayload(secret, rawBody) {
  const key = String(secret || '')
  const bodyBuf = Buffer.isBuffer(rawBody) ? rawBody : Buffer.from(String(rawBody ?? ''), 'utf8')
  const digest = crypto.createHmac('sha256', key).update(bodyBuf).digest('hex')
  return `sha256=${digest}`
}

export function verifyWebhookSignature(secret, rawBody, signatureHeader) {
  const key = String(secret || '').trim()
  if (!key) return true
  const provided = String(signatureHeader || '').trim()
  if (!provided) return false
  const expectedFull = signWebhookPayload(key, rawBody)
  const normalizedProvided = provided.startsWith('sha256=') ? provided : `sha256=${provided}`
  const bufA = Buffer.from(expectedFull, 'utf8')
  const bufB = Buffer.from(normalizedProvided, 'utf8')
  if (bufA.length !== bufB.length) return false
  return crypto.timingSafeEqual(bufA, bufB)
}

/**
 * Webhook 接收网关：校验 HMAC-SHA256 签名，异步投入 startBotJob，立即返回 202 Accepted。
 */
export function handleBotWebhook({
  triggerId,
  rawBody = '',
  signature = '',
  headers = {},
  runTurn,
} = {}) {
  const trig = getBotTriggerRow(triggerId)
  if (!trig) {
    return { ok: false, statusCode: 404, error: `Webhook 触发器不存在：${triggerId}` }
  }
  if (trig.kind !== 'webhook') {
    return { ok: false, statusCode: 400, error: `触发器 ${triggerId} 类型为 ${trig.kind}，非 webhook` }
  }
  if (!trig.enabled) {
    return { ok: false, statusCode: 403, error: `Webhook 触发器已禁用：${triggerId}` }
  }
  if (trig.webhookSecret && !verifyWebhookSignature(trig.webhookSecret, rawBody, signature)) {
    return { ok: false, statusCode: 401, error: 'Webhook HMAC-SHA256 签名校验失败' }
  }

  if (trig.once && !claimBotTriggerOnce(trig.id)) {
    return { ok: false, statusCode: 409, error: `一次性 Webhook 触发器已消费：${triggerId}` }
  }

  const bodyText = Buffer.isBuffer(rawBody) ? rawBody.toString('utf8') : String(rawBody ?? '')
  const summarySnippet = bodyText.slice(0, 2000)
  const extraContext = [
    `【Webhook 触发】triggerId=${trig.id}`,
    headers?.['x-event-type'] ? `event=${headers['x-event-type']}` : '',
    summarySnippet ? `payload:\n${summarySnippet}` : '',
  ]
    .filter(Boolean)
    .join('\n')

  const startedAt = new Date().toISOString()
  const jobRes = startBotJob({
    botId: trig.botId,
    task: trig.prompt,
    context: extraContext,
    itemId: trig.itemId,
    ...(runTurn ? { runTurn } : {}),
  })

  if (!jobRes.ok) {
    insertBotTriggerRun({
      triggerId: trig.id,
      status: 'failed',
      reason: 'webhook',
      summary: jobRes.error || '启动异步任务失败',
      startedAt,
      finishedAt: new Date().toISOString(),
    })
    return { ok: false, statusCode: 500, error: jobRes.error || '启动异步任务失败' }
  }

  updateBotTriggerRunState(trig.id, {
    lastRunAt: startedAt,
    lastStatus: 'accepted',
    lastSummary: `Webhook 已接收并派发任务 ${jobRes.jobId}`,
  })
  insertBotTriggerRun({
    triggerId: trig.id,
    jobId: jobRes.jobId,
    status: 'accepted',
    reason: 'webhook',
    summary: `Webhook 异步派发 jobId=${jobRes.jobId}`,
    startedAt,
    finishedAt: startedAt,
  })
  publishBotEvent({
    eventType: 'trigger.fired',
    itemId: trig.itemId,
    jobId: jobRes.jobId,
    payload: { triggerId: trig.id, kind: 'webhook', reason: 'webhook', jobId: jobRes.jobId },
  })

  return {
    ok: true,
    statusCode: 202,
    accepted: true,
    triggerId: trig.id,
    jobId: jobRes.jobId,
    status: 'running',
  }
}

// ============================================================================
// Wait + Deadline 一次性条件等待
// ============================================================================

export function matchesEventFilter(eventFilter, frame) {
  const raw = String(eventFilter || '').trim()
  if (!raw || !frame) return false
  if (raw.startsWith('{')) {
    try {
      const rule = JSON.parse(raw)
      if (rule.eventType && !matchesEventFilter(rule.eventType, frame)) return false
      if (rule.itemId != null && Number(frame.itemId) !== Number(rule.itemId)) return false
      if (rule.jobId && String(frame.jobId) !== String(rule.jobId)) return false
      return true
    } catch {
      return false
    }
  }
  if (raw === '*') return true
  if (raw.endsWith('*')) {
    return String(frame.eventType || '').startsWith(raw.slice(0, -1))
  }
  return String(frame.eventType || '') === raw
}

function fireWaitTrigger(trig, { reason, detail, runTurn }) {
  if (!claimBotTriggerOnce(trig.id)) return null
  const startedAt = new Date().toISOString()
  const extraContext = `【Wait 条件唤醒】触发原因：${reason}\n${detail || ''}`.trim()
  const jobRes = startBotJob({
    botId: trig.botId,
    task: trig.prompt,
    context: extraContext,
    itemId: trig.itemId,
    ...(runTurn ? { runTurn } : {}),
  })
  updateBotTriggerRunState(trig.id, {
    enabled: false,
    lastRunAt: startedAt,
    lastStatus: jobRes.ok ? 'done' : 'failed',
    lastSummary: `${reason}${jobRes.jobId ? ` (job=${jobRes.jobId})` : ''}`,
  })
  insertBotTriggerRun({
    triggerId: trig.id,
    jobId: jobRes.jobId || '',
    status: jobRes.ok ? 'done' : 'failed',
    reason,
    summary: detail || reason,
    startedAt,
    finishedAt: new Date().toISOString(),
  })
  publishBotEvent({
    eventType: 'trigger.fired',
    itemId: trig.itemId,
    jobId: jobRes.jobId || '',
    payload: { triggerId: trig.id, kind: 'wait', reason, jobId: jobRes.jobId || '' },
  })
  return { ok: jobRes.ok, triggerId: trig.id, jobId: jobRes.jobId || '', reason }
}

/**
 * 处理单条 EventBus 事件，检查是否命中任何活跃的 wait 触发器。
 */
export function processWaitEvent(frame, { runTurn } = {}) {
  const waits = listBotTriggerRows({ kind: 'wait', enabled: true })
  const fired = []
  for (const trig of waits) {
    if (!matchesEventFilter(trig.eventFilter, frame)) continue
    const res = fireWaitTrigger(trig, {
      reason: `事件到达 (${frame.eventType})`,
      detail: JSON.stringify(frame.payload ?? {}).slice(0, 1000),
      runTurn: runTurn || schedulerRunTurn,
    })
    if (res) fired.push(res)
  }
  return fired
}

// ============================================================================
// Cron 常驻调度器 + 防重入锁
// ============================================================================

export function isTriggerRunning(triggerId) {
  return runningTriggerIds.has(String(triggerId || ''))
}

/**
 * 执行一次 Cron 触发器（带防重入锁）。
 */
export async function executeCronTrigger(trig, { now = new Date(), runTurn, reason = 'cron' } = {}) {
  if (runningTriggerIds.has(trig.id)) {
    insertBotTriggerRun({
      triggerId: trig.id,
      status: 'skipped',
      reason: 'reentrant',
      summary: '上一次执行尚未结束，防重入锁跳过本次触发',
      startedAt: now.toISOString(),
      finishedAt: now.toISOString(),
    })
    return { ok: true, skipped: true, reason: 'reentrant', triggerId: trig.id }
  }

  runningTriggerIds.add(trig.id)
  const startedAt = now.toISOString()
  // 先推进 next_run_at 防止同一分钟重入
  let nextRunAt = ''
  if (trig.kind === 'cron' && trig.schedule && !trig.once) {
    try {
      nextRunAt = computeNextCronRun(trig.schedule, { fromDate: now, timezone: trig.timezone })
    } catch {
      nextRunAt = ''
    }
  }
  updateBotTriggerRunState(trig.id, {
    nextRunAt,
    ...(trig.once ? { enabled: false } : {}),
  })

  try {
    const res = await delegateToBot({
      botId: trig.botId,
      task: trig.prompt,
      context: `【定时触发】triggerId=${trig.id} schedule=${trig.schedule}`,
      itemId: trig.itemId,
      ...(runTurn ? { runTurn } : {}),
    })
    const finishedAt = new Date().toISOString()
    const status = res.ok ? 'done' : 'failed'
    const summary = res.ok ? String(res.summary || '').slice(0, 400) : String(res.error || '').slice(0, 400)
    updateBotTriggerRunState(trig.id, {
      lastRunAt: finishedAt,
      lastStatus: status,
      lastSummary: summary,
    })
    insertBotTriggerRun({
      triggerId: trig.id,
      status,
      reason,
      summary,
      startedAt,
      finishedAt,
    })
    publishBotEvent({
      eventType: 'trigger.fired',
      itemId: trig.itemId,
      payload: { triggerId: trig.id, kind: trig.kind, reason, status, summary },
    })
    return { ...res, triggerId: trig.id, skipped: false }
  } catch (e) {
    const finishedAt = new Date().toISOString()
    const errMsg = e?.message || String(e)
    updateBotTriggerRunState(trig.id, {
      lastRunAt: finishedAt,
      lastStatus: 'failed',
      lastSummary: errMsg,
    })
    insertBotTriggerRun({
      triggerId: trig.id,
      status: 'failed',
      reason,
      summary: errMsg,
      startedAt,
      finishedAt,
    })
    return { ok: false, triggerId: trig.id, error: errMsg }
  } finally {
    runningTriggerIds.delete(trig.id)
  }
}

/**
 * 单次时间轮扫描：触发到期的 Cron 任务与超时的 Wait 任务。
 */
export async function tickBotScheduler({ now = new Date(), runTurn } = {}) {
  const current = now instanceof Date ? now : new Date(now)
  const nowIso = current.toISOString()
  const activeRunTurn = runTurn || schedulerRunTurn
  const triggered = []

  // 1. Cron 触发器
  const crons = listBotTriggerRows({ kind: 'cron', enabled: true })
  for (const trig of crons) {
    let nextRunAt = trig.nextRunAt
    if (!nextRunAt && trig.schedule) {
      try {
        nextRunAt = computeNextCronRun(trig.schedule, { fromDate: current, timezone: trig.timezone })
        updateBotTriggerRunState(trig.id, { nextRunAt })
      } catch {
        continue
      }
    }
    if (nextRunAt && nextRunAt <= nowIso) {
      const res = await executeCronTrigger(trig, { now: current, runTurn: activeRunTurn })
      triggered.push(res)
    }
  }

  // 2. Wait Deadline 超时触发器
  const waits = listBotTriggerRows({ kind: 'wait', enabled: true })
  for (const trig of waits) {
    if (trig.deadlineAt && trig.deadlineAt <= nowIso) {
      const res = fireWaitTrigger(trig, {
        reason: `截止时间超时 (deadline=${trig.deadlineAt})`,
        detail: `等待事件 ${trig.eventFilter || '*'} 超过截止时间 ${trig.deadlineAt}，自动唤醒。`,
        runTurn: activeRunTurn,
      })
      if (res) triggered.push(res)
    }
  }

  return triggered
}

export function startBotScheduler({ intervalMs = 15_000, runTurn = null } = {}) {
  stopBotScheduler()
  schedulerRunTurn = runTurn

  // 初始化所有活跃 Cron 的 nextRunAt
  const now = new Date()
  for (const trig of listBotTriggerRows({ kind: 'cron', enabled: true })) {
    if (!trig.nextRunAt && trig.schedule) {
      try {
        const nextRunAt = computeNextCronRun(trig.schedule, { fromDate: now, timezone: trig.timezone })
        updateBotTriggerRunState(trig.id, { nextRunAt })
      } catch {}
    }
  }

  eventUnsubscribe = subscribeBotEvents((frame) => {
    if (frame.eventType === 'trigger.fired') return
    processWaitEvent(frame, { runTurn: schedulerRunTurn })
  })

  schedulerTimer = setInterval(() => {
    tickBotScheduler({ runTurn: schedulerRunTurn }).catch(() => {})
  }, Math.max(500, Number(intervalMs) || 15_000))
  if (typeof schedulerTimer.unref === 'function') schedulerTimer.unref()

  return { ok: true, intervalMs: Math.max(500, Number(intervalMs) || 15_000) }
}

export function stopBotScheduler() {
  if (schedulerTimer) {
    clearInterval(schedulerTimer)
    schedulerTimer = null
  }
  if (eventUnsubscribe) {
    try {
      eventUnsubscribe()
    } catch {}
    eventUnsubscribe = null
  }
  schedulerRunTurn = null
}
