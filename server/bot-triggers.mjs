/**
 * Bot 异步触发器与后台请求（对标 Orca Bot Requests / Cron Triggers）。
 *
 * 底层持久化于 SQLite bot_triggers（首次访问自动迁移存量 bot-triggers.json 并保留 .bak），
 * 保持 listBotTriggers / upsertBotTrigger / deleteBotTrigger / runBotTriggerNow 全部向后兼容。
 */
import crypto from 'node:crypto'
import { safeExpertId } from './experts.mjs'
import { delegateToBot } from './bot-orchestrator.mjs'
import {
  deleteBotTriggerRow,
  getBotTriggerRow,
  insertBotTriggerRun,
  listBotTriggerRows,
  listBotTriggerRuns as listDbTriggerRuns,
  updateBotTriggerRunState,
  upsertBotTriggerRow,
} from './bot-db.mjs'
import { computeNextCronRun } from './bot-scheduler.mjs'
import { publishBotEvent } from './bot-event-bus.mjs'

const TRIGGER_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/

function safeTriggerId(id) {
  const v = String(id || '').trim()
  if (!TRIGGER_ID_RE.test(v)) throw new Error(`触发器 id 不合法：${v || '(空)'}`)
  return v
}

function normalizeTrigger(row, existing = null) {
  const id = safeTriggerId(row?.id)
  const botId = safeExpertId(row?.botId)
  const kind = ['cron', 'webhook', 'wait'].includes(row?.kind) ? row.kind : 'cron'
  const schedule = kind === 'cron' ? String(row?.schedule || '0 9 * * *').trim() : ''
  const timezone = String(row?.timezone ?? existing?.timezone ?? '').trim()
  const enabled = row?.enabled !== false
  let nextRunAt = String(row?.nextRunAt ?? existing?.nextRunAt ?? '').trim()
  if (kind === 'cron' && enabled && schedule && (!nextRunAt || schedule !== existing?.schedule || timezone !== existing?.timezone)) {
    nextRunAt = computeNextCronRun(schedule, { timezone })
  }
  const webhookSecret =
    kind === 'webhook'
      ? String(row?.webhookSecret ?? existing?.webhookSecret ?? `whsec_${crypto.randomBytes(16).toString('hex')}`)
      : String(row?.webhookSecret ?? existing?.webhookSecret ?? '')

  return {
    id,
    botId,
    itemId: row?.itemId != null ? Number(row.itemId) : existing?.itemId ?? null,
    name: String(row?.name || existing?.name || id).slice(0, 120),
    kind,
    schedule,
    timezone,
    eventFilter: kind === 'wait' ? String(row?.eventFilter ?? existing?.eventFilter ?? '').trim() : '',
    deadlineAt: kind === 'wait' ? String(row?.deadlineAt ?? existing?.deadlineAt ?? '').trim() : '',
    once: kind === 'wait' ? true : Boolean(row?.once ?? existing?.once ?? false),
    webhookSecret,
    prompt: String(row?.prompt || '').trim(),
    enabled,
    lastRunAt: row?.lastRunAt ?? existing?.lastRunAt ?? '',
    lastStatus: row?.lastStatus ?? existing?.lastStatus ?? '',
    lastSummary: row?.lastSummary ?? existing?.lastSummary ?? '',
    nextRunAt,
  }
}

export function listBotTriggers(filter = {}) {
  return listBotTriggerRows(filter)
}

export function getBotTrigger(id) {
  return getBotTriggerRow(safeTriggerId(id))
}

export function upsertBotTrigger(trigger) {
  const existing = trigger?.id ? getBotTriggerRow(String(trigger.id).trim()) : null
  const next = normalizeTrigger(trigger, existing)
  if (!next.prompt) throw new Error('触发器缺少任务提示词 prompt')
  upsertBotTriggerRow(next)
  return listBotTriggers()
}

export function setBotTriggerEnabled(id, enabled) {
  const safe = safeTriggerId(id)
  const existing = getBotTriggerRow(safe)
  if (!existing) throw new Error(`触发器不存在：${safe}`)
  const flag = Boolean(enabled)
  let nextRunAt = existing.nextRunAt
  if (flag && existing.kind === 'cron' && existing.schedule) {
    nextRunAt = computeNextCronRun(existing.schedule, { timezone: existing.timezone })
  }
  return updateBotTriggerRunState(safe, { enabled: flag, nextRunAt })
}

export function deleteBotTrigger(id) {
  const safe = safeTriggerId(id)
  deleteBotTriggerRow(safe)
  return listBotTriggers()
}

export function listBotTriggerRuns(triggerId = '', { limit = 50 } = {}) {
  return listDbTriggerRuns(triggerId, { limit })
}

export async function runBotTriggerNow(id, { extraContext = '', runTurn } = {}) {
  const safe = safeTriggerId(id)
  const trig = getBotTriggerRow(safe)
  if (!trig) return { ok: false, error: `触发器不存在：${safe}` }

  const startedAt = new Date().toISOString()
  const res = await delegateToBot({
    botId: trig.botId,
    task: trig.prompt,
    context: extraContext,
    itemId: trig.itemId,
    ...(runTurn ? { runTurn } : {}),
  })
  const finishedAt = new Date().toISOString()
  const lastStatus = res.ok ? 'done' : 'failed'
  const lastSummary = res.ok ? String(res.summary || '').slice(0, 400) : String(res.error || '').slice(0, 400)
  const updated = updateBotTriggerRunState(safe, {
    lastRunAt: finishedAt,
    lastStatus,
    lastSummary,
  })
  insertBotTriggerRun({
    triggerId: safe,
    status: lastStatus,
    reason: 'manual',
    summary: lastSummary,
    startedAt,
    finishedAt,
  })
  publishBotEvent({
    eventType: 'trigger.fired',
    itemId: trig.itemId,
    payload: { triggerId: safe, kind: trig.kind, reason: 'manual', status: lastStatus, summary: lastSummary },
  })
  return { ...res, trigger: updated }
}
