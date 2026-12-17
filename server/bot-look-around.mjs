/**
 * 主动只读巡检框架（Look-around，P2 核心）。
 *
 * 能力覆盖：
 * 1. 低频只读巡检配置（开关、频率、停滞阈值）与定时调度；
 * 2. 扫描待处理 Item（needs_you / 长时间未更新）、失败任务（failed jobs）、外部连接器事件（github / feishu / slack）；
 * 3. 生成结构化建议持久化至 bot_suggestions 表（带 fingerprint 去重）；
 * 4. 支持采纳一键转 Item（status -> accepted + acceptedItemId）与忽略（status -> dismissed）。
 */
import crypto from 'node:crypto'
import {
  createBotItem,
  findPendingSuggestionByFingerprint,
  getBotKvSetting,
  getBotSuggestionRow,
  insertBotSuggestionRow,
  listBotEventsAfter,
  listBotItems,
  listBotJobRows,
  listBotSuggestionRows,
  listBotTriggerRows,
  setBotKvSetting,
  updateBotSuggestionStatus,
} from './bot-db.mjs'
import { publishBotEvent } from './bot-event-bus.mjs'

const CONFIG_KEY = 'look_around_config'
const DEFAULT_CONFIG = {
  enabled: false,
  intervalMinutes: 30,
  staleItemMinutes: 120,
  waitingCheckbackMinutes: 4320,
  defaultOwnerBotId: 'main',
  lastRunAt: '',
  lastSummary: '',
}

let lookAroundTimer = null

function genSuggestionId() {
  return `sug-${Date.now().toString(36)}-${crypto.randomBytes(3).toString('hex')}`
}

export function getLookAroundConfig() {
  const saved = getBotKvSetting(CONFIG_KEY, null)
  return {
    ...DEFAULT_CONFIG,
    ...(saved && typeof saved === 'object' ? saved : {}),
  }
}

export function updateLookAroundConfig(patch = {}) {
  const current = getLookAroundConfig()
  const next = {
    ...current,
    ...(patch.enabled !== undefined ? { enabled: Boolean(patch.enabled) } : {}),
    ...(patch.intervalMinutes !== undefined
      ? { intervalMinutes: Math.max(1, Math.min(1440, Number(patch.intervalMinutes) || 30)) }
      : {}),
    ...(patch.staleItemMinutes !== undefined
      ? { staleItemMinutes: Math.max(1, Math.min(43200, Number(patch.staleItemMinutes) || 120)) }
      : {}),
    ...(patch.waitingCheckbackMinutes !== undefined
      ? {
          waitingCheckbackMinutes: Math.max(
            0.001,
            Math.min(432000, Number(patch.waitingCheckbackMinutes) || 4320),
          ),
        }
      : {}),
    ...(patch.defaultOwnerBotId !== undefined
      ? { defaultOwnerBotId: String(patch.defaultOwnerBotId || 'main').trim() || 'main' }
      : {}),
    ...(patch.lastRunAt !== undefined ? { lastRunAt: String(patch.lastRunAt || '') } : {}),
    ...(patch.lastSummary !== undefined ? { lastSummary: String(patch.lastSummary || '') } : {}),
  }
  setBotKvSetting(CONFIG_KEY, next)
  syncLookAroundTimer(next)
  return next
}

function syncLookAroundTimer(cfg = getLookAroundConfig()) {
  stopLookAroundScheduler()
  if (!cfg.enabled) return
  const intervalMs = Math.max(60_000, Number(cfg.intervalMinutes || 30) * 60_000)
  lookAroundTimer = setInterval(() => {
    try {
      runLookAroundNow()
    } catch {
      // 巡检异常不阻断主进程
    }
  }, intervalMs)
  if (typeof lookAroundTimer.unref === 'function') lookAroundTimer.unref()
}

export function startLookAroundScheduler() {
  const cfg = getLookAroundConfig()
  syncLookAroundTimer(cfg)
  return { ok: true, enabled: cfg.enabled, intervalMinutes: cfg.intervalMinutes }
}

export function stopLookAroundScheduler() {
  if (lookAroundTimer) {
    clearInterval(lookAroundTimer)
    lookAroundTimer = null
  }
}

function createSuggestionIfAbsent(spec) {
  if (spec.fingerprint) {
    const existing = findPendingSuggestionByFingerprint(spec.fingerprint)
    if (existing) return null
  }
  const row = insertBotSuggestionRow({
    id: genSuggestionId(),
    ...spec,
  })
  publishBotEvent({
    eventType: 'look_around.suggestion.created',
    itemId: row.relatedItemId,
    jobId: row.relatedJobId,
    payload: {
      suggestionId: row.id,
      source: row.source,
      severity: row.severity,
      title: row.title,
    },
  })
  return row
}

/**
 * 立即执行一次只读巡检，扫描：
 * 1. 待处理 / 停滞 Item
 * 2. 失败的后台任务
 * 3. 近期外部连接器事件（github / feishu / slack）
 */
export function runLookAroundNow({ now = new Date(), waitingCheckbackMinutes } = {}) {
  const cfg = getLookAroundConfig()
  const nowMs = (now instanceof Date ? now : new Date(now)).getTime()
  const staleThresholdMs = Math.max(1, Number(cfg.staleItemMinutes || 120)) * 60_000
  const effectiveWaitingMinutes =
    waitingCheckbackMinutes !== undefined && Number.isFinite(Number(waitingCheckbackMinutes))
      ? Math.max(0.001, Number(waitingCheckbackMinutes))
      : Math.max(0.001, Number(cfg.waitingCheckbackMinutes || 4320))
  const waitingThresholdMs = effectiveWaitingMinutes * 60_000
  const created = []

  // 1. 扫描待决策（needs_you）与超时停滞的 Item
  const needsYouRes = listBotItems({ status: 'needs_you', limit: 50 })
  const needsYouItems = Array.isArray(needsYouRes) ? needsYouRes : needsYouRes?.items || []
  for (const item of needsYouItems) {
    const sug = createSuggestionIfAbsent({
      fingerprint: `item:needs_you:${item.id}`,
      source: 'item',
      severity: 'high',
      title: `工单 #${item.id} 等待你的决策：${item.title}`,
      description: item.description || `工单 #${item.id} 当前处于 needs_you 状态，请及时拍板以恢复执行。`,
      recommendedAction: '回复决策卡片或确认下一步方案',
      ownerBotId: item.ownerBotId || cfg.defaultOwnerBotId,
      relatedItemId: item.id,
      payload: { itemStatus: item.status, version: item.version },
    })
    if (sug) created.push(sug)
  }

  const inProgressRes = listBotItems({ status: 'in_progress', limit: 50 })
  const inProgressItems = Array.isArray(inProgressRes) ? inProgressRes : inProgressRes?.items || []
  for (const item of inProgressItems) {
    const updatedMs = Date.parse(item.updatedAt || item.createdAt || '')
    if (Number.isFinite(updatedMs) && nowMs - updatedMs >= staleThresholdMs) {
      const sug = createSuggestionIfAbsent({
        fingerprint: `item:stale:${item.id}`,
        source: 'item',
        severity: 'warn',
        title: `工单 #${item.id} 长时间未更新：${item.title}`,
        description: `该工单超过 ${cfg.staleItemMinutes} 分钟无进展，建议检查关联任务或重新分配。`,
        recommendedAction: '检查任务进度或重新触发执行',
        ownerBotId: item.ownerBotId || cfg.defaultOwnerBotId,
        relatedItemId: item.id,
        payload: { updatedAt: item.updatedAt },
      })
      if (sug) created.push(sug)
    }
  }

  // 1.5 扫描 waiting 状态超时且无活跃唤醒 Wait 的 Item，生成 check-back 巡检建议
  const waitingRes = listBotItems({ status: 'waiting', limit: 50 })
  const waitingItems = Array.isArray(waitingRes) ? waitingRes : waitingRes?.items || []
  const activeWaits = listBotTriggerRows({ kind: 'wait', enabled: true })
  const activeWaitItemIds = new Set(
    activeWaits.map((t) => Number(t.itemId)).filter((id) => Number.isInteger(id) && id > 0),
  )
  for (const item of waitingItems) {
    if (activeWaitItemIds.has(item.id)) continue
    const updatedMs = Date.parse(item.updatedAt || item.createdAt || '')
    if (Number.isFinite(updatedMs) && nowMs - updatedMs >= waitingThresholdMs) {
      const sug = createSuggestionIfAbsent({
        fingerprint: `item:waiting_checkback:${item.id}`,
        source: 'item',
        severity: 'warn',
        title: `工单 #${item.id} 等待超时需回查（check-back）：${item.title}`,
        description: `该工单处于 waiting 状态已超过 ${effectiveWaitingMinutes} 分钟，且无活跃唤醒 Wait，建议人工回查或推进。${item.waitingNote ? `（等待说明：${item.waitingNote}）` : ''}`,
        recommendedAction: '回查外部依赖状态、补充等待唤醒或恢复推进',
        ownerBotId: item.ownerBotId || cfg.defaultOwnerBotId,
        relatedItemId: item.id,
        payload: {
          itemStatus: item.status,
          updatedAt: item.updatedAt,
          waitingNote: item.waitingNote,
          waitingCheckbackMinutes: effectiveWaitingMinutes,
          checkback: true,
        },
      })
      if (sug) created.push(sug)
    }
  }

  // 2. 扫描失败的后台任务
  const failedJobs = listBotJobRows({ status: 'failed', limit: 30 })
  for (const job of failedJobs) {
    const sug = createSuggestionIfAbsent({
      fingerprint: `job:failed:${job.jobId}`,
      source: 'job',
      severity: 'high',
      title: `后台任务失败（${job.botId || job.kind}）：${String(job.task || job.jobId).slice(0, 60)}`,
      description: job.error || '任务执行失败，建议排查错误或一键重试。',
      recommendedAction: '排查失败原因并重试任务',
      ownerBotId: job.botId || cfg.defaultOwnerBotId,
      relatedItemId: job.itemId,
      relatedJobId: job.jobId,
      payload: { kind: job.kind, error: job.error },
    })
    if (sug) created.push(sug)
  }

  // 3. 扫描外部连接器近期事件
  const recentEvents = listBotEventsAfter(0, { limit: 200 })
  for (const ev of recentEvents) {
    if (!/^(github|feishu|slack)\./i.test(ev.eventType)) continue
    const sug = createSuggestionIfAbsent({
      fingerprint: `connector_event:${ev.seq}`,
      source: 'connector_event',
      severity: 'info',
      title: `外部事件待跟进 [${ev.eventType}]`,
      description: String(ev.payload?.summary || `收到来自 ${ev.payload?.provider || 'connector'} 的外部事件`),
      recommendedAction: '转为工单交由对应 Bot 处理',
      ownerBotId: cfg.defaultOwnerBotId,
      relatedItemId: ev.itemId,
      relatedEventSeq: ev.seq,
      payload: {
        eventType: ev.eventType,
        connectorId: ev.payload?.connectorId || '',
        provider: ev.payload?.provider || '',
      },
    })
    if (sug) created.push(sug)
  }

  const runAt = new Date(nowMs).toISOString()
  const summary = `巡检完成：新增 ${created.length} 条建议（扫描 needs_you=${needsYouItems.length}, failed_jobs=${failedJobs.length}）`
  updateLookAroundConfig({ lastRunAt: runAt, lastSummary: summary })

  publishBotEvent({
    eventType: 'look_around.completed',
    payload: {
      runAt,
      createdCount: created.length,
      summary,
    },
  })

  return {
    ok: true,
    runAt,
    createdCount: created.length,
    suggestions: created,
    summary,
  }
}

export function listLookAroundSuggestions({ status = '', source = '', limit = 100 } = {}) {
  return listBotSuggestionRows({ status, source, limit })
}

export function getLookAroundSuggestion(id) {
  return getBotSuggestionRow(id)
}

/**
 * 采纳建议并一键转为 Bot Item 工单。
 */
export function acceptLookAroundSuggestion(
  id,
  { title, description, doneMeans, ownerBotId, sessionId = '' } = {},
) {
  const sug = getBotSuggestionRow(id)
  if (!sug) return { ok: false, statusCode: 404, error: `建议不存在：${id}` }
  if (sug.status !== 'pending') {
    return { ok: false, statusCode: 409, error: `建议当前状态为 ${sug.status}，无法重复采纳` }
  }

  const cfg = getLookAroundConfig()
  const item = createBotItem({
    title: String(title || sug.title).trim(),
    description: String(description || sug.description || '').trim(),
    doneMeans: String(doneMeans || sug.recommendedAction || '完成巡检建议对应的处理动作').trim(),
    ownerBotId: String(ownerBotId || sug.ownerBotId || cfg.defaultOwnerBotId || 'main').trim(),
    sessionId: String(sessionId || ''),
  })

  const updated = updateBotSuggestionStatus(sug.id, {
    status: 'accepted',
    acceptedItemId: item.id,
  })

  publishBotEvent({
    eventType: 'look_around.suggestion.accepted',
    itemId: item.id,
    payload: {
      suggestionId: sug.id,
      itemId: item.id,
    },
  })

  return { ok: true, suggestion: updated, item }
}

/**
 * 忽略建议。
 */
export function dismissLookAroundSuggestion(id) {
  const sug = getBotSuggestionRow(id)
  if (!sug) return { ok: false, statusCode: 404, error: `建议不存在：${id}` }
  if (sug.status !== 'pending') {
    return { ok: false, statusCode: 409, error: `建议当前状态为 ${sug.status}，无法忽略` }
  }
  const updated = updateBotSuggestionStatus(sug.id, { status: 'dismissed' })
  publishBotEvent({
    eventType: 'look_around.suggestion.dismissed',
    payload: { suggestionId: sug.id },
  })
  return { ok: true, suggestion: updated }
}
