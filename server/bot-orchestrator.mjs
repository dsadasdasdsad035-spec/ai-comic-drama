/**
 * 多 Bot 编排执行器（持久化状态机 + 真 Agent Loop + EventBus 异步唤醒）。
 *
 * 保持原有全部导出函数签名向后兼容：
 * - delegateToBot / replyToDelegatedTask / runBotDag
 * - startBotJob / getBotJob / listBotJobs / cancelBotJob / retryBotJob
 * 底层状态全部落库至 server/bot-db.mjs（SQLite WAL），彻底取代进程内存 Map。
 */
import { getExpert } from './experts.mjs'
import {
  getBotDb,
  recoverOrphanBotJobs,
  insertBotJob,
  updateBotJob,
  getBotJobRow,
  listBotJobRows,
  createBotDelegation,
  getBotDelegation,
  listBotDelegations,
  markBotDelegationAnswered,
  createBotItem,
  getBotItem,
  updateBotItem,
  addBotItemComment,
  getBotGroupRow,
  insertBotGroupMessage,
} from './bot-db.mjs'
import { runBotAgentLoop } from './bot-agent-loop.mjs'
import { cancelDshBot } from './dsh-bots-client.mjs'
import { publishBotEvent } from './bot-event-bus.mjs'
import {
  advanceOrchRun,
  checkStaleDispatchesAndEscalate,
  createOrchRun,
  dispatchOrchTask,
  getOrchRunDetail,
  listOrchRuns,
  recordHeartbeat,
  retryOrchTask,
  settleOrchDispatch,
} from './orch-engine.mjs'

export const DEFAULT_MAX_DELEGATION_DEPTH = 2

/** 仅存放当前进程运行中 Job 的 AbortController（非持久化状态） */
const activeControllers = new Map()
/** 仅用于同进程单测透传自定义 runTurn / gatewayUrl 等非序列化运行时句柄 */
const runtimeOverridesByTask = new Map()

/** 运行中及近期完成委派 Job 的内存实时快照表（Map<jobId, liveState>） */
const LIVE_JOB_TTL_MS = 10 * 60 * 1000
const LIVE_JOB_MAX_ENTRIES = 200
const liveJobStates = new Map()

const TERMINAL_JOB_STATUSES = new Set(['done', 'failed', 'cancelled'])

function normalizeJobIdInput(jobId) {
  const raw = String(jobId || '').trim()
  if (!raw) return ''
  return raw.startsWith('dispatch:') ? raw.slice('dispatch:'.length).trim() : raw
}

function normalizeSubCalls(subCalls) {
  if (!Array.isArray(subCalls)) return undefined
  return subCalls.map((sc, idx) => normalizeToolCallEntry(sc, idx))
}

function normalizeToolCallEntry(raw, fallbackIdx = 0) {
  const obj = raw && typeof raw === 'object' ? raw : {}
  const callId = String(obj.callId || obj.toolCallId || obj.id || `tc_${fallbackIdx}`).trim()
  const toolName = String(obj.toolName || obj.name || '').trim()
  const description = obj.description != null ? String(obj.description) : undefined
  const args = obj.args !== undefined ? obj.args : obj.arguments !== undefined ? obj.arguments : undefined
  const result = obj.result !== undefined ? obj.result : undefined
  const error = obj.error != null && String(obj.error) !== '' ? String(obj.error) : undefined
  const ok =
    obj.ok !== undefined
      ? Boolean(obj.ok)
      : obj.failed === true || Boolean(error)
        ? false
        : obj.status === 'failed' || obj.status === 'error'
          ? false
          : obj.status === 'running'
            ? undefined
            : true
  const status = obj.status
    ? String(obj.status)
    : ok === false
      ? 'failed'
      : result !== undefined || ok === true
        ? 'done'
        : 'running'
  const durationMs =
    obj.durationMs != null && Number.isFinite(Number(obj.durationMs)) ? Number(obj.durationMs) : undefined
  const subCalls = normalizeSubCalls(obj.subCalls)
  return {
    callId,
    toolName,
    ...(description !== undefined ? { description } : {}),
    ...(args !== undefined ? { args } : {}),
    ...(result !== undefined ? { result } : {}),
    ...(ok !== undefined ? { ok } : {}),
    status,
    ...(durationMs !== undefined ? { durationMs } : {}),
    ...(error !== undefined ? { error } : {}),
    ...(subCalls !== undefined ? { subCalls } : {}),
  }
}

function mergeToolCallLists(primaryList, fallbackList) {
  const primary = Array.isArray(primaryList) ? primaryList : []
  const fallback = Array.isArray(fallbackList) ? fallbackList : []
  if (primary.length === 0 && fallback.length === 0) return []
  const merged = []
  const byCallId = new Map()
  for (let i = 0; i < fallback.length; i += 1) {
    const entry = normalizeToolCallEntry(fallback[i], i)
    merged.push(entry)
    if (entry.callId) byCallId.set(entry.callId, merged.length - 1)
  }
  for (let i = 0; i < primary.length; i += 1) {
    const entry = normalizeToolCallEntry(primary[i], i)
    const idx = entry.callId && byCallId.has(entry.callId) ? byCallId.get(entry.callId) : -1
    if (idx >= 0) {
      const prev = merged[idx]
      merged[idx] = {
        ...prev,
        ...entry,
        ...(entry.description === undefined && prev.description !== undefined ? { description: prev.description } : {}),
        ...(entry.args === undefined && prev.args !== undefined ? { args: prev.args } : {}),
        ...(entry.subCalls === undefined && prev.subCalls !== undefined ? { subCalls: prev.subCalls } : {}),
      }
    } else {
      merged.push(entry)
      if (entry.callId) byCallId.set(entry.callId, merged.length - 1)
    }
  }
  return merged
}

function pruneLiveJobStates() {
  const now = Date.now()
  for (const [id, state] of liveJobStates.entries()) {
    if (TERMINAL_JOB_STATUSES.has(state.status) && state._finishedAtMs && now - state._finishedAtMs > LIVE_JOB_TTL_MS) {
      liveJobStates.delete(id)
    }
  }
  if (liveJobStates.size <= LIVE_JOB_MAX_ENTRIES) return
  // 优先淘汰已终态的最旧条目，再按 LRU 淘汰最旧条目
  for (const [id, state] of liveJobStates.entries()) {
    if (liveJobStates.size <= LIVE_JOB_MAX_ENTRIES) break
    if (TERMINAL_JOB_STATUSES.has(state.status)) liveJobStates.delete(id)
  }
  while (liveJobStates.size > LIVE_JOB_MAX_ENTRIES) {
    const oldestKey = liveJobStates.keys().next().value
    if (!oldestKey) break
    liveJobStates.delete(oldestKey)
  }
}

function touchLiveJobState(jobId, state) {
  liveJobStates.delete(jobId)
  liveJobStates.set(jobId, state)
  pruneLiveJobStates()
}

function emitJobStatusEvent(state, { sessionId = '' } = {}) {
  if (!state?.id) return
  publishBotEvent({
    eventType: 'job.status',
    itemId: state.itemId ?? null,
    jobId: state.id,
    sessionId: sessionId || state._sessionId || '',
    persist: false,
    payload: {
      jobId: state.id,
      botId: state.botId || '',
      botName: state.botName || '',
      groupId: state.groupId || '',
      itemId: state.itemId ?? null,
      status: state.status,
      ...(state.error ? { error: state.error } : {}),
      ...(state.result != null ? { result: state.result } : {}),
      ...(state.startedAt ? { startedAt: state.startedAt } : {}),
      ...(state.finishedAt ? { finishedAt: state.finishedAt } : {}),
    },
  })
}

function initLiveJobState({
  jobId,
  botId = '',
  botName = '',
  groupId = '',
  itemId = null,
  prompt = '',
  sessionId = '',
  status = 'running',
  startedAt = '',
} = {}) {
  const jid = normalizeJobIdInput(jobId)
  if (!jid) return null
  const nowIso = new Date().toISOString()
  const existing = liveJobStates.get(jid)
  const state = {
    id: jid,
    botId: String(botId || existing?.botId || '').trim(),
    botName: resolveBotDisplayName(botId || existing?.botId || '', botName || existing?.botName || ''),
    groupId: String(groupId || existing?.groupId || '').trim(),
    itemId: itemId != null ? itemId : existing?.itemId ?? null,
    status: String(status || 'running'),
    prompt: String(prompt || existing?.prompt || ''),
    result: existing?.result ?? null,
    error: '',
    streamText: existing?.streamText || '',
    reasoning: existing?.reasoning || '',
    toolCalls: Array.isArray(existing?.toolCalls) ? existing.toolCalls : [],
    startedAt: startedAt || existing?.startedAt || nowIso,
    finishedAt: '',
    updatedAt: nowIso,
    _sessionId: String(sessionId || existing?._sessionId || ''),
    _finishedAtMs: 0,
  }
  touchLiveJobState(jid, state)
  emitJobStatusEvent(state, { sessionId: state._sessionId })
  return state
}

function updateLiveJobToolCall(state, frame, { isResult = false } = {}) {
  if (!state) return null
  const raw = frame && typeof frame === 'object' ? frame : {}
  const callId = String(raw.callId || raw.toolCallId || raw.id || `tc_${state.toolCalls.length}`).trim()
  const toolName = String(raw.toolName || raw.name || '').trim()
  const description = raw.description != null ? String(raw.description) : undefined
  const args = raw.args !== undefined ? raw.args : raw.arguments !== undefined ? raw.arguments : undefined
  const subCalls = normalizeSubCalls(raw.subCalls)

  let idx = state.toolCalls.findIndex((tc) => tc.callId === callId)
  if (idx < 0 && isResult && toolName) {
    for (let i = state.toolCalls.length - 1; i >= 0; i -= 1) {
      if (state.toolCalls[i].toolName === toolName && state.toolCalls[i].status === 'running') {
        idx = i
        break
      }
    }
  }

  let entry
  if (!isResult) {
    entry = {
      callId,
      toolName,
      ...(description !== undefined ? { description } : {}),
      ...(args !== undefined ? { args } : {}),
      status: 'running',
      ...(subCalls !== undefined ? { subCalls } : {}),
    }
    if (idx >= 0) {
      state.toolCalls[idx] = { ...state.toolCalls[idx], ...entry }
      entry = state.toolCalls[idx]
    } else {
      state.toolCalls.push(entry)
    }
  } else {
    const ok = raw.ok === false || raw.failed === true || Boolean(raw.error) ? false : true
    const status = raw.status ? String(raw.status) : ok ? 'done' : 'failed'
    const durationMs =
      raw.durationMs != null && Number.isFinite(Number(raw.durationMs)) ? Number(raw.durationMs) : undefined
    const error = raw.error != null && String(raw.error) !== '' ? String(raw.error) : undefined
    const prev = idx >= 0 ? state.toolCalls[idx] : { callId, toolName }
    entry = {
      ...prev,
      callId: prev.callId || callId,
      toolName: toolName || prev.toolName || '',
      ...(description !== undefined ? { description } : {}),
      ...(args !== undefined ? { args } : {}),
      ...(raw.result !== undefined ? { result: raw.result } : {}),
      ok,
      status,
      ...(durationMs !== undefined ? { durationMs } : {}),
      ...(error !== undefined ? { error } : {}),
      ...(subCalls !== undefined ? { subCalls } : {}),
    }
    if (idx >= 0) state.toolCalls[idx] = entry
    else state.toolCalls.push(entry)
  }
  state.updatedAt = new Date().toISOString()
  touchLiveJobState(state.id, state)
  return entry
}

function finishLiveJobState(
  jobId,
  { status, result = undefined, error = '', finishedAt = '', toolCalls = undefined, reasoning = undefined, sessionId = '' } = {},
) {
  const jid = normalizeJobIdInput(jobId)
  if (!jid) return null
  const state = liveJobStates.get(jid)
  if (!state) return null
  const nowIso = finishedAt || new Date().toISOString()
  state.status = String(status || state.status)
  if (result !== undefined) state.result = result
  if (error !== undefined) state.error = String(error || '')
  if (Array.isArray(toolCalls)) {
    state.toolCalls = mergeToolCallLists(toolCalls, state.toolCalls)
  }
  if (reasoning !== undefined && String(reasoning)) {
    state.reasoning = String(reasoning)
  }
  state.finishedAt = nowIso
  state.updatedAt = nowIso
  state._finishedAtMs = Date.now()
  if (sessionId) state._sessionId = String(sessionId)
  touchLiveJobState(jid, state)
  emitJobStatusEvent(state, { sessionId: state._sessionId })
  return state
}

function ensureDbReady() {
  getBotDb({ autoRecover: true })
}

export function initBotOrchestrator() {
  getBotDb({ autoRecover: false })
  return recoverOrphanBotJobs()
}

async function defaultRunTurn(params) {
  return runBotAgentLoop(params)
}

function resolveBotDisplayName(botId, fallback = '') {
  const explicit = String(fallback || '').trim()
  if (explicit) return explicit
  const id = String(botId || '').trim()
  if (!id) return ''
  try {
    return getExpert(id)?.name || id
  } catch {
    return id
  }
}

export function parseGroupIdFromSessionId(sessionId) {
  const raw = String(sessionId || '').trim()
  if (!raw) return ''
  const m = raw.match(/(?:^|:)group:([^:]+)(?::|$)/)
  return m?.[1] ? String(m[1]).trim() : ''
}

export function parseBotIdFromSessionId(sessionId) {
  const raw = String(sessionId || '').trim()
  if (!raw) return ''
  const m = raw.match(/(?:^|:)group:[^:]+:bot:([^:]+)$/)
  return m?.[1] ? String(m[1]).trim() : ''
}

export function emitGroupDispatchActivity({
  groupId,
  fromBotId = '',
  fromBotName = '',
  targets = [],
} = {}) {
  const gid = String(groupId || '').trim()
  if (!gid) return null
  const group = getBotGroupRow(gid)
  if (!group) return null
  const normalizedTargets = (Array.isArray(targets) ? targets : [])
    .map((t) => {
      const bid = String(t?.botId || '').trim()
      if (!bid) return null
      const bname = resolveBotDisplayName(bid, t?.botName)
      const sid = String(t?.sessionId || '').trim()
      return {
        botId: bid,
        botName: bname,
        ...(sid ? { sessionId: sid } : {}),
      }
    })
    .filter(Boolean)
  if (normalizedTargets.length === 0) return null
  const resolvedFromId = String(fromBotId || '').trim()
  const resolvedFromName = resolveBotDisplayName(resolvedFromId, fromBotName) || '系统'
  const targetNames = normalizedTargets.map((t) => t.botName || t.botId).join('、')
  const message = insertBotGroupMessage({
    groupId: group.id,
    senderKind: 'system',
    senderId: 'system',
    senderName: '系统',
    content: `${resolvedFromName} 派活给 ${targetNames}`,
    metadata: {
      eventKind: 'dispatch',
      fromBotId: resolvedFromId,
      fromBotName: resolvedFromName,
      targets: normalizedTargets,
    },
  })
  publishBotEvent({
    eventType: 'group.message',
    sessionId: group.sessionId || '',
    payload: { groupId: group.id, message },
  })
  return message
}

export function emitGroupFollowupActivity({
  groupId,
  botId,
  botName = '',
  sessionId = '',
  fromBotId = '',
  ok,
} = {}) {
  const gid = String(groupId || '').trim()
  const resolvedBotId = String(botId || '').trim()
  if (!gid || !resolvedBotId) return null
  const group = getBotGroupRow(gid)
  if (!group) return null
  const resolvedBotName = resolveBotDisplayName(resolvedBotId, botName)
  const resolvedSessionId = String(sessionId || '').trim()
  const resolvedFromId = String(fromBotId || '').trim()
  const message = insertBotGroupMessage({
    groupId: group.id,
    senderKind: 'system',
    senderId: 'system',
    senderName: '系统',
    content: `${resolvedBotName} 已完成交付`,
    metadata: {
      eventKind: 'followup',
      botId: resolvedBotId,
      botName: resolvedBotName,
      sessionId: resolvedSessionId,
      ...(resolvedFromId ? { fromBotId: resolvedFromId } : {}),
      ...(ok !== undefined ? { ok: Boolean(ok) } : {}),
    },
  })
  publishBotEvent({
    eventType: 'group.message',
    sessionId: group.sessionId || '',
    payload: { groupId: group.id, message },
  })
  return message
}

export async function delegateToBot({
  botId,
  task,
  context = '',
  messages = null,
  depth = 0,
  callChain = [],
  maxDepth = DEFAULT_MAX_DELEGATION_DEPTH,
  itemId = null,
  jobId = '',
  dispatchJobId = '',
  parentJobId = '',
  sessionId = '',
  callerSessionId = '',
  groupId = '',
  fromBotId = '',
  jobKind = 'single',
  dagNodeId = '',
  recordDelegation = true,
  modelOverride = '',
  dshBaseUrl,
  gatewayUrl,
  internalToken,
  signal,
  extraTools,
  toolExecutor,
  fetchImpl,
  maxSteps,
  onDelta,
  onReasoning,
  onToolCall,
  onToolResult,
  runTurn = defaultRunTurn,
}) {
  ensureDbReady()
  const targetId = String(botId || '').trim()
  const taskText = String(task || '').trim()
  if (!targetId) return { ok: false, error: '缺少目标 botId' }
  if (!taskText) return { ok: false, error: '缺少委派任务说明 task' }

  if (depth >= maxDepth) {
    return {
      ok: false,
      error: `超过最大委派深度（${maxDepth} 层），已拒绝向 Bot「${targetId}」递归委派。`,
      card: { botId: targetId, status: 'denied', error: `超过最大委派深度（${maxDepth} 层）`, depth },
    }
  }
  if (callChain.includes(targetId)) {
    return {
      ok: false,
      error: `检测到循环委派（${[...callChain, targetId].join(' -> ')}），已拒绝执行。`,
      card: { botId: targetId, status: 'denied', error: '检测到循环委派', depth },
    }
  }

  let bot
  try {
    bot = getExpert(targetId)
  } catch (e) {
    return {
      ok: false,
      error: e?.message || `目标 Bot「${targetId}」不存在`,
      card: { botId: targetId, status: 'failed', error: '目标 Bot 不存在', depth },
    }
  }

  const resolvedFromBotId =
    String(fromBotId || '').trim() ||
    (Array.isArray(callChain) && callChain.length > 0 ? String(callChain[callChain.length - 1] || '').trim() : '') ||
    parseBotIdFromSessionId(callerSessionId)
  const normalizedKind = jobKind === 'dag_node' ? 'dag_node' : 'single'
  const sidStr = String(sessionId || '').trim()
  const isDirectOrGroup = sidStr.startsWith('home:') || sidStr.startsWith('group:')
  const shouldRecordJob =
    recordDelegation !== false &&
    !isDirectOrGroup &&
    (normalizedKind === 'dag_node' || !String(jobId || '').trim())

  let recordedJobId = ''
  if (shouldRecordJob) {
    const prefix = normalizedKind === 'dag_node' ? 'bjob_node' : 'bjob_del'
    recordedJobId =
      String(dispatchJobId || '').trim() ||
      `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`
    insertBotJob({
      jobId: recordedJobId,
      itemId,
      parentJobId: String(parentJobId || (normalizedKind === 'dag_node' ? jobId : '') || ''),
      sessionId: `delegation:job:${recordedJobId}`,
      kind: normalizedKind,
      botId: bot.id,
      task: taskText,
      status: 'running',
    })
  }
  const effectiveJobId = recordedJobId || String(jobId || '')
  const resolvedGroupId =
    String(groupId || '').trim() ||
    parseGroupIdFromSessionId(sessionId) ||
    parseGroupIdFromSessionId(callerSessionId)
  const childSessionId = recordedJobId ? `delegation:job:${recordedJobId}` : String(sessionId || '').trim()

  if (resolvedGroupId && recordDelegation !== false && normalizedKind !== 'dag_node') {
    try {
      emitGroupDispatchActivity({
        groupId: resolvedGroupId,
        fromBotId: resolvedFromBotId,
        targets: [{ botId: bot.id, botName: bot.name, sessionId: childSessionId }],
      })
    } catch {
      // 活动条落库失败不阻断委派执行
    }
  }

  const normalizedModelOverride = typeof modelOverride === 'string' ? modelOverride.trim() : ''
  const liveState = effectiveJobId
    ? initLiveJobState({
        jobId: effectiveJobId,
        botId: bot.id,
        botName: bot.name,
        groupId: resolvedGroupId,
        itemId,
        prompt: taskText,
        sessionId: childSessionId || sessionId || '',
        status: 'running',
      })
    : null

  const wrappedOnDelta = (delta, frame) => {
    const chunk = String(delta || '')
    if (liveState && chunk) {
      liveState.streamText += chunk
      liveState.updatedAt = new Date().toISOString()
      touchLiveJobState(liveState.id, liveState)
      publishBotEvent({
        eventType: 'job.delta',
        itemId: liveState.itemId,
        jobId: liveState.id,
        sessionId: liveState._sessionId,
        persist: false,
        payload: {
          jobId: liveState.id,
          botId: liveState.botId,
          delta: chunk,
          text: liveState.streamText,
        },
      })
    }
    if (typeof onDelta === 'function') onDelta(delta, frame)
  }

  const wrappedOnReasoning = (reasoningChunk, frame) => {
    const chunk = String(reasoningChunk || '')
    if (liveState && chunk) {
      liveState.reasoning += chunk
      liveState.updatedAt = new Date().toISOString()
      touchLiveJobState(liveState.id, liveState)
    }
    if (typeof onReasoning === 'function') onReasoning(reasoningChunk, frame)
  }

  const wrappedOnToolCall = (frame) => {
    if (liveState) {
      const entry = updateLiveJobToolCall(liveState, frame, { isResult: false })
      if (entry) {
        publishBotEvent({
          eventType: 'job.tool_call',
          itemId: liveState.itemId,
          jobId: liveState.id,
          sessionId: liveState._sessionId,
          persist: false,
          payload: {
            jobId: liveState.id,
            botId: liveState.botId,
            callId: entry.callId,
            toolName: entry.toolName,
            ...(entry.description !== undefined ? { description: entry.description } : {}),
            ...(entry.args !== undefined ? { args: entry.args } : {}),
            status: 'running',
            ...(entry.subCalls !== undefined ? { subCalls: entry.subCalls } : {}),
          },
        })
      }
    }
    if (typeof onToolCall === 'function') onToolCall(frame)
  }

  const wrappedOnToolResult = (frame) => {
    if (liveState) {
      const entry = updateLiveJobToolCall(liveState, frame, { isResult: true })
      if (entry) {
        publishBotEvent({
          eventType: 'job.tool_result',
          itemId: liveState.itemId,
          jobId: liveState.id,
          sessionId: liveState._sessionId,
          persist: false,
          payload: {
            jobId: liveState.id,
            botId: liveState.botId,
            callId: entry.callId,
            toolName: entry.toolName,
            ...(entry.description !== undefined ? { description: entry.description } : {}),
            ...(entry.result !== undefined ? { result: entry.result } : {}),
            ok: entry.ok !== false,
            status: entry.status || (entry.ok === false ? 'failed' : 'done'),
            ...(entry.durationMs !== undefined ? { durationMs: entry.durationMs } : {}),
            ...(entry.error !== undefined ? { error: entry.error } : {}),
            ...(entry.subCalls !== undefined ? { subCalls: entry.subCalls } : {}),
          },
        })
      }
    }
    if (typeof onToolResult === 'function') onToolResult(frame)
  }

  try {
    const res = await runTurn({
      bot,
      task: taskText,
      context: String(context || '').trim(),
      messages,
      depth: depth + 1,
      callChain: [...callChain, targetId],
      itemId,
      jobId: effectiveJobId,
      sessionId,
      ...(normalizedModelOverride ? { modelOverride: normalizedModelOverride } : {}),
      dshBaseUrl,
      gatewayUrl,
      internalToken,
      signal,
      extraTools,
      toolExecutor,
      fetchImpl,
      maxSteps,
      onDelta: wrappedOnDelta,
      onReasoning: wrappedOnReasoning,
      onToolCall: wrappedOnToolCall,
      onToolResult: wrappedOnToolResult,
    })

    // 支持子 Bot 中途反向追问（对标 Orca ask/reply）
    if (res?.needsInput && res?.question) {
      const taskId = `bt-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`
      const options = Array.isArray(res.options) ? res.options.map(String) : []
      const recommendedIdx =
        Number.isInteger(res.recommendedIndex) && res.recommendedIndex >= 0 ? res.recommendedIndex : null

      let effectiveItemId = itemId
      if (effectiveItemId == null && resolvedGroupId) {
        try {
          const groupRow = getBotGroupRow(resolvedGroupId)
          const createdItem = createBotItem({
            title: String(res.question).trim().slice(0, 60) || `来自群聊的待决策追问`,
            description: [
              groupRow?.name ? `来源群聊：${groupRow.name}` : `来源群聊：${resolvedGroupId}`,
              `发起 Bot：${bot.name}（${bot.id}）`,
              `追问内容：${String(res.question)}`,
              res.contextSummary ? `背景摘要：${String(res.contextSummary)}` : '',
            ]
              .filter(Boolean)
              .join('\n'),
            doneMeans: '完成用户决策并继续执行群聊任务',
            ownerBotId: bot.id,
            sessionId: groupRow?.sessionId || sessionId || '',
            sourceGroupId: resolvedGroupId,
            sourceSessionId: groupRow?.sessionId || sessionId || '',
            status: 'needs_you',
          })
          effectiveItemId = createdItem?.id ?? null
        } catch {
          effectiveItemId = itemId
        }
      }

      createBotDelegation({
        taskId,
        jobId: effectiveJobId,
        itemId: effectiveItemId,
        botId: bot.id,
        task: taskText,
        context: String(context || '').trim(),
        messages: Array.isArray(res.messages) ? res.messages : [],
        question: String(res.question),
        options,
        recommendedIdx,
        depth,
        callChain,
      })

      if (
        runTurn !== defaultRunTurn ||
        dshBaseUrl ||
        gatewayUrl ||
        internalToken ||
        toolExecutor ||
        fetchImpl ||
        sessionId ||
        resolvedGroupId
      ) {
        runtimeOverridesByTask.set(taskId, {
          maxDepth,
          dshBaseUrl,
          gatewayUrl,
          internalToken,
          extraTools,
          toolExecutor,
          fetchImpl,
          maxSteps,
          sessionId,
          groupId: resolvedGroupId,
          runTurn,
        })
      }

      // 联动：若关联 Item，自动置为 needs_you 并写入决策卡片评论
      if (effectiveItemId != null) {
        updateBotItem(effectiveItemId, { status: 'needs_you' })
        addBotItemComment({
          itemId: effectiveItemId,
          authorKind: 'bot',
          authorId: bot.id,
          body: res.contextSummary || `子 Bot「${bot.name}」需要你拍板：${res.question}`,
          asks: [
            {
              taskId,
              question: String(res.question),
              options,
              recommendedIndex: recommendedIdx,
              answer: '',
            },
          ],
        })
        publishBotEvent({
          eventType: 'item.needs_you',
          itemId: effectiveItemId,
          jobId,
          sessionId,
          payload: {
            taskId,
            botId: bot.id,
            botName: bot.name,
            question: String(res.question),
            options,
            recommendedIndex: recommendedIdx,
          },
        })
      }

      publishBotEvent({
        eventType: 'delegation.needs_input',
        itemId: effectiveItemId,
        jobId,
        sessionId,
        payload: {
          taskId,
          botId: bot.id,
          botName: bot.name,
          question: String(res.question),
          options,
          recommendedIndex: recommendedIdx,
        },
      })

      const needsInputToolCalls = mergeToolCallLists(res?.toolCalls, liveState?.toolCalls)
      const needsInputResult = {
        ok: true,
        status: 'needs_input',
        taskId,
        ...(effectiveItemId != null ? { itemId: effectiveItemId } : {}),
        botId: bot.id,
        botName: bot.name,
        ...(resolvedFromBotId ? { fromBotId: resolvedFromBotId } : {}),
        ...(dagNodeId ? { dagNodeId } : {}),
        question: String(res.question),
        options,
        recommendedIndex: recommendedIdx,
        toolCalls: needsInputToolCalls,
        summary: `【子 Bot：${bot.name} 需要补充信息（taskId: ${taskId}）】\n${res.question}`,
        card: {
          kind: 'bot-delegation',
          taskId,
          ...(effectiveItemId != null ? { itemId: effectiveItemId } : {}),
          botId: bot.id,
          botName: bot.name,
          modelId: res?.modelUsed || bot.modelId || 'default',
          status: 'needs_input',
          task: taskText,
          question: String(res.question),
          options,
          recommendedIndex: recommendedIdx,
          toolCalls: needsInputToolCalls,
          depth: depth + 1,
        },
      }
      const needsInputFinishedAt = new Date().toISOString()
      if (recordedJobId) {
        updateBotJob(recordedJobId, {
          status: 'needs_input',
          result: needsInputResult,
          finishedAt: needsInputFinishedAt,
        })
      }
      if (effectiveJobId) {
        finishLiveJobState(effectiveJobId, {
          status: 'needs_you',
          result: needsInputResult,
          finishedAt: needsInputFinishedAt,
          toolCalls: needsInputToolCalls,
          sessionId: childSessionId || sessionId || '',
        })
      }
      return needsInputResult
    }

    const output = String(res?.output || '').trim()
    const reasoning = String(res?.reasoning || liveState?.reasoning || '')
    const toolCalls = mergeToolCallLists(res?.toolCalls, liveState?.toolCalls)
    const attachments = Array.isArray(res?.attachments) ? res.attachments : []
    const summary = output.length > 600 ? `${output.slice(0, 600)}…` : output
    const doneResult = {
      ok: true,
      botId: bot.id,
      botName: bot.name,
      ...(resolvedFromBotId ? { fromBotId: resolvedFromBotId } : {}),
      ...(dagNodeId ? { dagNodeId } : {}),
      modelUsed: res?.modelUsed || bot.modelId || 'default',
      output,
      reasoning,
      toolCalls,
      ...(attachments.length > 0 ? { attachments } : {}),
      summary: `【子 Bot：${bot.name}】\n${summary}`,
      card: {
        kind: 'bot-delegation',
        botId: bot.id,
        botName: bot.name,
        modelId: res?.modelUsed || bot.modelId || 'default',
        defaultKbId: bot.defaultKbId || '',
        mcpServerIds: bot.mcpServerIds || [],
        status: 'done',
        task: taskText,
        output,
        reasoning,
        steps: res?.steps || 1,
        toolLogs: res?.toolLogs || [],
        toolCalls,
        ...(attachments.length > 0 ? { attachments } : {}),
        depth: depth + 1,
      },
    }
    const doneFinishedAt = new Date().toISOString()
    if (recordedJobId) {
      updateBotJob(recordedJobId, {
        status: 'done',
        result: doneResult,
        error: '',
        finishedAt: doneFinishedAt,
      })
    }
    if (effectiveJobId) {
      finishLiveJobState(effectiveJobId, {
        status: 'done',
        result: doneResult,
        error: '',
        finishedAt: doneFinishedAt,
        toolCalls,
        reasoning,
        sessionId: childSessionId || sessionId || '',
      })
    }
    if (resolvedGroupId && recordDelegation !== false) {
      try {
        emitGroupFollowupActivity({
          groupId: resolvedGroupId,
          botId: bot.id,
          botName: bot.name,
          sessionId: childSessionId,
          fromBotId: resolvedFromBotId,
          ok: true,
        })
      } catch {}
    }
    return doneResult
  } catch (e) {
    const rawMsg = e?.message || String(e)
    const cause = e?.cause
    let msg = rawMsg
    if (cause && typeof cause === 'object') {
      const code = cause.code ? String(cause.code) : ''
      const cMsg = cause.message ? String(cause.message) : ''
      const extras = [code, cMsg].filter((v) => v && !rawMsg.includes(v))
      if (extras.length > 0) msg = `${rawMsg} [${extras.join(': ')}]`
    }
    const failedToolCalls = mergeToolCallLists([], liveState?.toolCalls)
    const failedResult = {
      ok: false,
      botId: bot.id,
      botName: bot.name,
      ...(resolvedFromBotId ? { fromBotId: resolvedFromBotId } : {}),
      ...(dagNodeId ? { dagNodeId } : {}),
      ...(e?.code ? { code: String(e.code) } : {}),
      ...(e?.statusCode ? { statusCode: Number(e.statusCode) } : {}),
      error: `子 Bot「${bot.name}」执行失败：${msg}`,
      retryable: true,
      toolCalls: failedToolCalls,
      card: {
        kind: 'bot-delegation',
        botId: bot.id,
        botName: bot.name,
        modelId: bot.modelId || 'default',
        status: 'failed',
        task: taskText,
        error: msg,
        toolCalls: failedToolCalls,
        ...(e?.code ? { code: String(e.code) } : {}),
        ...(e?.statusCode ? { statusCode: Number(e.statusCode) } : {}),
        depth: depth + 1,
      },
    }
    const failedFinishedAt = new Date().toISOString()
    if (recordedJobId) {
      updateBotJob(recordedJobId, {
        status: 'failed',
        result: failedResult,
        error: msg,
        finishedAt: failedFinishedAt,
      })
    }
    if (effectiveJobId) {
      finishLiveJobState(effectiveJobId, {
        status: 'failed',
        result: failedResult,
        error: msg,
        finishedAt: failedFinishedAt,
        toolCalls: failedToolCalls,
        sessionId: childSessionId || sessionId || '',
      })
    }
    if (resolvedGroupId && recordDelegation !== false) {
      try {
        emitGroupFollowupActivity({
          groupId: resolvedGroupId,
          botId: bot.id,
          botName: bot.name,
          sessionId: childSessionId,
          fromBotId: resolvedFromBotId,
          ok: false,
        })
      } catch {}
    }
    return failedResult
  }
}

/** 回复挂起中的子 Bot 追问并从持久化断点续跑（ask/reply） */
export async function replyToDelegatedTask({
  taskId,
  reply,
  runTurn,
  dshBaseUrl,
  gatewayUrl,
  internalToken,
  extraTools,
  toolExecutor,
  fetchImpl,
  maxSteps,
} = {}) {
  ensureDbReady()
  const tid = String(taskId || '').trim()
  const state = getBotDelegation(tid)
  if (!state) return { ok: false, error: `未找到挂起中的子任务：${tid || '(空)'}` }
  if (state.status !== 'pending') {
    return { ok: false, error: `子任务 ${tid} 当前状态为 ${state.status}，无法重复回复` }
  }

  const answerText = String(reply || '').trim()
  const updated = markBotDelegationAnswered(tid, answerText)
  if (!updated) {
    return { ok: false, error: `子任务 ${tid} 已被其他请求处理` }
  }

  const overrides = runtimeOverridesByTask.get(tid) || {}
  runtimeOverridesByTask.delete(tid)

  const jobRow = state.jobId ? getBotJobRow(state.jobId) : null
  const effectiveItemId = state.itemId ?? jobRow?.itemId ?? null
  const itemRow = effectiveItemId != null ? getBotItem(effectiveItemId) : null
  const sessionId = overrides.sessionId || jobRow?.sessionId || itemRow?.sessionId || ''
  const resolvedGroupId =
    String(overrides.groupId || '').trim() ||
    parseGroupIdFromSessionId(sessionId) ||
    parseGroupIdFromSessionId(itemRow?.sessionId || '')
  const groupRow = resolvedGroupId ? getBotGroupRow(resolvedGroupId) : null
  const eventSessionId = groupRow?.sessionId || sessionId

  // 联动：若关联 Item，仅当该 Item 下无其他 pending delegations 时才推进为 in_progress；否则保持 needs_you
  if (effectiveItemId != null) {
    const remainingPending = listBotDelegations({ itemId: effectiveItemId, status: 'pending', limit: 50 })
    const targetStatus = remainingPending.length === 0 ? 'in_progress' : 'needs_you'
    const updStatus = updateBotItem(effectiveItemId, { status: targetStatus })
    addBotItemComment({
      itemId: effectiveItemId,
      authorKind: 'owner',
      authorId: 'owner',
      body: `已回复追问（${tid}）：${answerText}`,
    })
    publishBotEvent({
      eventType: 'item.updated',
      itemId: effectiveItemId,
      jobId: state.jobId,
      sessionId: eventSessionId,
      payload: {
        status: updStatus?.item?.status || targetStatus,
        resumedTaskId: tid,
        remainingPendingDelegations: remainingPending.length,
        ...(groupRow ? { groupId: groupRow.id } : {}),
      },
    })
  }

  publishBotEvent({
    eventType: 'delegation.resumed',
    itemId: effectiveItemId,
    jobId: state.jobId,
    sessionId: eventSessionId,
    payload: {
      taskId: tid,
      botId: state.botId,
      answer: answerText,
      ...(groupRow ? { groupId: groupRow.id } : {}),
    },
  })

  if (state.jobId) {
    updateBotJob(state.jobId, { status: 'running', finishedAt: '' })
  }

  // 恢复多轮 Agent Loop 消息快照
  const resumeGuard =
    '主人已明确回复你上一轮的 ask_owner 追问，请直接基于主人回复完成最终交付，禁止再次调用 ask_owner。'
  let resumedMessages = null
  if (Array.isArray(state.messages) && state.messages.length > 0) {
    resumedMessages = state.messages.map((m) => ({ ...m }))
    const lastMsg = resumedMessages[resumedMessages.length - 1]
    const askCall = Array.isArray(lastMsg?.tool_calls)
      ? lastMsg.tool_calls.find((tc) => tc?.function?.name === 'ask_owner')
      : null
    if (askCall) {
      resumedMessages.push({
        role: 'tool',
        tool_call_id: askCall.id,
        name: 'ask_owner',
        content: JSON.stringify({
          ok: true,
          answer: answerText,
          instruction: resumeGuard,
        }),
      })
      resumedMessages.push({
        role: 'user',
        content: resumeGuard,
      })
    } else {
      resumedMessages.push({
        role: 'user',
        content: `【用户/主 Bot 回复】\n${answerText}\n\n${resumeGuard}`,
      })
    }
  }

  const mergedContext = [
    state.context,
    `【子 Bot 追问】${state.question}`,
    `【用户/主 Bot 回复】${answerText}`,
    resumeGuard,
  ]
    .filter(Boolean)
    .join('\n\n')

  const result = await delegateToBot({
    botId: state.botId,
    task: state.task,
    context: mergedContext,
    messages: resumedMessages,
    depth: state.depth,
    callChain: state.callChain,
    maxDepth: overrides.maxDepth ?? DEFAULT_MAX_DELEGATION_DEPTH,
    itemId: effectiveItemId,
    jobId: state.jobId,
    sessionId,
    groupId: resolvedGroupId,
    recordDelegation: resolvedGroupId ? false : true,
    dshBaseUrl: dshBaseUrl || overrides.dshBaseUrl,
    gatewayUrl: gatewayUrl || overrides.gatewayUrl,
    internalToken: internalToken || overrides.internalToken,
    extraTools: extraTools || overrides.extraTools,
    toolExecutor: toolExecutor || overrides.toolExecutor,
    fetchImpl: fetchImpl || overrides.fetchImpl,
    maxSteps: maxSteps || overrides.maxSteps,
    runTurn: runTurn || overrides.runTurn || defaultRunTurn,
  })

  // 同步更新关联 Job 状态
  if (state.jobId) {
    const finishedAt = new Date().toISOString()
    if (result?.status === 'needs_input') {
      updateBotJob(state.jobId, { status: 'needs_input', result, finishedAt })
    } else if (result?.ok) {
      updateBotJob(state.jobId, { status: 'done', result, error: '', finishedAt })
      publishBotEvent({
        eventType: 'job.completed',
        itemId: effectiveItemId,
        jobId: state.jobId,
        sessionId: eventSessionId,
        payload: { jobId: state.jobId, summary: result.summary || '' },
      })
    } else {
      updateBotJob(state.jobId, { status: 'failed', result, error: result?.error || '续跑失败', finishedAt })
      publishBotEvent({
        eventType: 'job.failed',
        itemId: effectiveItemId,
        jobId: state.jobId,
        sessionId: eventSessionId,
        payload: { jobId: state.jobId, error: result?.error || '续跑失败' },
      })
    }
  }

  // 若来自群聊：将续跑回复落库到原群聊并推送 group.message SSE，同时推进关联 Item 状态
  if (groupRow) {
    const botName = resolveBotDisplayName(state.botId, result?.botName)
    if (result?.status === 'needs_input') {
      const nextQuestion = String(result.question || '').trim()
      if (nextQuestion) {
        try {
          const askMsg = insertBotGroupMessage({
            groupId: groupRow.id,
            senderKind: 'bot',
            senderId: state.botId,
            senderName: botName,
            content: nextQuestion,
            metadata: {
              resumedFromTaskId: tid,
              taskId: result.taskId,
              status: 'needs_input',
              question: nextQuestion,
              options: Array.isArray(result.options) ? result.options : [],
              recommendedIndex: result.recommendedIndex ?? null,
              ...(effectiveItemId != null ? { itemId: effectiveItemId } : {}),
            },
          })
          publishBotEvent({
            eventType: 'group.message',
            sessionId: eventSessionId,
            itemId: effectiveItemId,
            jobId: state.jobId,
            payload: { groupId: groupRow.id, message: askMsg },
          })
        } catch {
          // 群聊追问落库失败不阻断返回
        }
      }
    } else if (result?.ok) {
      const replyText = String(result.output || result.card?.output || '').trim() || '已完成处理。'
      let botMsg = null
      try {
        botMsg = insertBotGroupMessage({
          groupId: groupRow.id,
          senderKind: 'bot',
          senderId: state.botId,
          senderName: botName,
          content: replyText,
          metadata: {
            resumedFromTaskId: tid,
            ...(effectiveItemId != null ? { itemId: effectiveItemId } : {}),
            ...(result.modelUsed ? { modelUsed: result.modelUsed } : {}),
            ...(result.reasoning ? { reasoning: result.reasoning } : {}),
            ...(Array.isArray(result.toolCalls) && result.toolCalls.length > 0 ? { toolCalls: result.toolCalls } : {}),
            ...(Array.isArray(result.attachments) && result.attachments.length > 0 ? { attachments: result.attachments } : {}),
          },
        })
        publishBotEvent({
          eventType: 'group.message',
          sessionId: eventSessionId,
          itemId: effectiveItemId,
          jobId: state.jobId,
          payload: { groupId: groupRow.id, message: botMsg },
        })
      } catch {
        // 群聊消息落库失败不阻断 Item 状态推进
      }
      if (effectiveItemId != null) {
        const doneUpd = updateBotItem(effectiveItemId, { status: 'done' })
        addBotItemComment({
          itemId: effectiveItemId,
          authorKind: 'bot',
          authorId: state.botId,
          body: replyText,
        })
        publishBotEvent({
          eventType: 'item.updated',
          itemId: effectiveItemId,
          jobId: state.jobId,
          sessionId: eventSessionId,
          payload: {
            status: doneUpd?.item?.status || 'done',
            resumedTaskId: tid,
            groupId: groupRow.id,
            ...(botMsg?.id != null ? { messageId: botMsg.id } : {}),
          },
        })
      }
    } else {
      const errMsg = String(result?.error || '续跑失败').trim()
      try {
        const errMsgRow = insertBotGroupMessage({
          groupId: groupRow.id,
          senderKind: 'bot',
          senderId: state.botId,
          senderName: botName,
          content: `⚠️ 续跑失败：${errMsg}`,
          metadata: {
            resumedFromTaskId: tid,
            failed: true,
            error: errMsg,
            ...(effectiveItemId != null ? { itemId: effectiveItemId } : {}),
          },
        })
        publishBotEvent({
          eventType: 'group.message',
          sessionId: eventSessionId,
          itemId: effectiveItemId,
          jobId: state.jobId,
          payload: { groupId: groupRow.id, message: errMsgRow },
        })
      } catch {
        // 群聊错误消息落库失败不阻断 Item 状态更新
      }
      if (effectiveItemId != null) {
        const failUpd = updateBotItem(effectiveItemId, { status: 'waiting' })
        addBotItemComment({
          itemId: effectiveItemId,
          authorKind: 'system',
          authorId: 'system',
          body: `续跑失败（${tid}）：${errMsg}`,
        })
        publishBotEvent({
          eventType: 'item.updated',
          itemId: effectiveItemId,
          jobId: state.jobId,
          sessionId: eventSessionId,
          payload: {
            status: failUpd?.item?.status || 'waiting',
            resumedTaskId: tid,
            groupId: groupRow.id,
            error: errMsg,
          },
        })
      }
    }
  }

  return result
}

/**
 * 简单计数信号量，用于 DAG 并发度限流。
 */
function createSemaphore(limit) {
  const max = Math.max(1, Number(limit) || 3)
  let active = 0
  const queue = []
  return {
    async acquire() {
      if (active < max) {
        active += 1
        return
      }
      await new Promise((resolve) => queue.push(resolve))
      active += 1
    },
    release() {
      active = Math.max(0, active - 1)
      const next = queue.shift()
      if (next) next()
    },
  }
}

/** 仅用于同进程续推/单测透传的非序列化 Run 运行时上下文 */
const orchRunContexts = new Map()
/** 防止同一 runId 并发重入多个调度循环 */
const activeOrchRunLoops = new Map()
/** 定时巡检句柄 */
let orchPatrolTimer = null

const DEFAULT_ORCH_HEARTBEAT_MS = 15_000
const DEFAULT_ORCH_PATROL_INTERVAL_MS = 30_000
const DEFAULT_ORCH_STALE_TIMEOUT_MS = 120_000

function emitOrchUpdatedEvent({ runId, itemId = null, sessionId = '', reason = 'updated', run = null, task = null, gate = null, message = null } = {}) {
  const rid = String(runId || run?.id || '').trim()
  if (!rid) return
  publishBotEvent({
    eventType: 'orch.updated',
    itemId: itemId ?? run?.itemId ?? null,
    sessionId: String(sessionId || ''),
    persist: false,
    payload: {
      runId: rid,
      reason,
      ...(run ? { run, status: run.status } : {}),
      ...(task ? { taskId: task.id, taskKey: task.taskKey, taskStatus: task.status } : {}),
      ...(gate ? { gateId: gate.id, gateStatus: gate.status } : {}),
      ...(message ? { messageId: message.id, messageType: message.type } : {}),
    },
  })
}

function buildOrchDepContext(task, allTasks) {
  const byKey = new Map(allTasks.map((t) => [t.taskKey, t]))
  const parts = []
  for (const depKey of task.dependsOn || []) {
    const depTask = byKey.get(depKey)
    if (!depTask) continue
    parts.push(`【前置节点 ${depKey} 结果】\n${depTask.result || ''}`)
  }
  return parts.join('\n\n')
}

async function driveOrchRunLoop(runId, runtimeOpts = {}) {
  const rid = String(runId || '').trim()
  if (!rid) return { ok: false, error: '缺少 runId' }

  const existingLoop = activeOrchRunLoops.get(rid)
  if (existingLoop) {
    existingLoop.needsRescan = true
    return existingLoop.promise
  }

  const savedCtx = orchRunContexts.get(rid) || {}
  const ctx = {
    ...savedCtx,
    ...runtimeOpts,
  }
  orchRunContexts.set(rid, ctx)

  const state = { needsRescan: false, promise: null }

  const loopPromise = (async () => {
    const detail0 = getOrchRunDetail(rid)
    if (!detail0) return { ok: false, error: `Run 不存在: ${rid}` }

    const resultsByKey = ctx.resultsByKey instanceof Map ? ctx.resultsByKey : new Map()
    ctx.resultsByKey = resultsByKey
    const nodeTimeoutByKey = ctx.nodeTimeoutByKey instanceof Map ? ctx.nodeTimeoutByKey : new Map()
    const maxConcurrency = Math.max(1, Number(ctx.maxConcurrency) || 3)
    const defaultNodeTimeoutMs = ctx.nodeTimeoutMs != null ? Number(ctx.nodeTimeoutMs) : 300_000
    const heartbeatIntervalMs = Math.max(
      1000,
      Number(ctx.heartbeatIntervalMs) || DEFAULT_ORCH_HEARTBEAT_MS,
    )
    const semaphore = createSemaphore(maxConcurrency)
    const inFlightTaskIds = new Set()
    const signal = ctx.signal

    async function executeOrchTask(orchTask, latestTasks) {
      const dispatchJobId = `bjob_node_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`
      let dispatchedTask
      try {
        dispatchedTask = dispatchOrchTask(orchTask.id, { dispatchId: dispatchJobId })
      } catch {
        return
      }
      emitOrchUpdatedEvent({
        runId: rid,
        itemId: ctx.itemId ?? detail0.run.itemId ?? null,
        sessionId: ctx.sessionId || '',
        reason: 'task_dispatched',
        task: dispatchedTask,
      })

      await semaphore.acquire()
      const nodeController = new AbortController()
      const onParentAbort = () => nodeController.abort(signal?.reason || new Error('DAG 已取消'))
      if (signal) {
        if (signal.aborted) {
          semaphore.release()
          const res = { ok: false, error: 'DAG 任务已取消', cancelled: true }
          resultsByKey.set(orchTask.taskKey, res)
          try {
            const settled = settleOrchDispatch(orchTask.id, {
              dispatchId: dispatchJobId,
              ok: false,
              error: res.error,
            })
            if (settled.ok) {
              emitOrchUpdatedEvent({
                runId: rid,
                itemId: ctx.itemId ?? detail0.run.itemId ?? null,
                sessionId: ctx.sessionId || '',
                reason: 'task_settled',
                run: settled.run,
                task: settled.task,
              })
            }
          } catch {}
          return
        }
        signal.addEventListener('abort', onParentAbort, { once: true })
      }

      const timeoutMs = Math.max(
        0,
        nodeTimeoutByKey.has(orchTask.taskKey)
          ? Number(nodeTimeoutByKey.get(orchTask.taskKey)) || 0
          : defaultNodeTimeoutMs,
      )
      let timedOut = false
      let timeoutTimer = null
      const hbTimer = setInterval(() => {
        try {
          recordHeartbeat(orchTask.id, { dispatchId: dispatchJobId, note: 'running' })
        } catch {
          // 忽略已结算/已阻塞任务的心跳报错
        }
      }, heartbeatIntervalMs)
      hbTimer.unref?.()

      let res
      try {
        const depContext = buildOrchDepContext(orchTask, latestTasks)
        const execPromise = delegateToBot({
          botId: orchTask.botId,
          task: orchTask.prompt,
          context: depContext,
          depth: ctx.depth ?? 0,
          callChain: Array.isArray(ctx.callChain) ? ctx.callChain : [],
          itemId: ctx.itemId ?? detail0.run.itemId ?? null,
          jobId: ctx.jobId || '',
          dispatchJobId,
          parentJobId: ctx.jobId || '',
          jobKind: 'dag_node',
          dagNodeId: orchTask.taskKey,
          fromBotId:
            Array.isArray(ctx.callChain) && ctx.callChain.length > 0
              ? String(ctx.callChain[ctx.callChain.length - 1] || '')
              : String(detail0.run.coordinatorBotId || ''),
          recordDelegation: true,
          sessionId: '',
          ...(ctx.resolvedGroupId || detail0.run.groupId
            ? { groupId: ctx.resolvedGroupId || detail0.run.groupId }
            : {}),
          dshBaseUrl: ctx.dshBaseUrl,
          internalToken: ctx.internalToken,
          fetchImpl: ctx.fetchImpl,
          signal: nodeController.signal,
          ...(ctx.onDelta ? { onDelta: ctx.onDelta } : {}),
          ...(ctx.onReasoning ? { onReasoning: ctx.onReasoning } : {}),
          ...(ctx.onToolCall ? { onToolCall: ctx.onToolCall } : {}),
          ...(ctx.onToolResult ? { onToolResult: ctx.onToolResult } : {}),
          ...(ctx.runTurn ? { runTurn: ctx.runTurn } : {}),
        })

        if (timeoutMs > 0) {
          const timeoutPromise = new Promise((resolve) => {
            timeoutTimer = setTimeout(() => {
              timedOut = true
              nodeController.abort(new Error(`节点超时 (${timeoutMs}ms)`))
              resolve({
                ok: false,
                timedOut: true,
                error: `节点「${orchTask.taskKey}」执行超时（${timeoutMs}ms），已触发熔断`,
              })
            }, timeoutMs)
          })
          res = await Promise.race([execPromise, timeoutPromise])
        } else {
          res = await execPromise
        }
      } catch (e) {
        if (timedOut) {
          res = {
            ok: false,
            timedOut: true,
            error: `节点「${orchTask.taskKey}」执行超时（${timeoutMs}ms），已触发熔断`,
          }
        } else {
          res = { ok: false, error: e?.message || String(e) }
        }
      } finally {
        clearInterval(hbTimer)
        if (timeoutTimer) clearTimeout(timeoutTimer)
        if (signal) signal.removeEventListener('abort', onParentAbort)
        semaphore.release()
      }

      resultsByKey.set(orchTask.taskKey, res)
      const outputText = String(res?.card?.output || res?.output || res?.summary || '')
      try {
        const settled = settleOrchDispatch(orchTask.id, {
          dispatchId: dispatchJobId,
          ok: Boolean(res?.ok),
          result: outputText,
          error: res?.ok ? '' : String(res?.error || '节点执行失败'),
        })
        if (settled.ok) {
          emitOrchUpdatedEvent({
            runId: rid,
            itemId: ctx.itemId ?? detail0.run.itemId ?? null,
            sessionId: ctx.sessionId || '',
            reason: settled.circuitBroken ? 'task_circuit_broken' : 'task_settled',
            run: settled.run,
            task: settled.task,
          })
        }
      } catch {
        // 状态机已由外部变更时不阻断循环
      }
    }

    await new Promise((resolveAll) => {
      const scheduleReady = () => {
        state.needsRescan = false
        if (signal?.aborted) {
          if (inFlightTaskIds.size === 0) resolveAll()
          return
        }

        try {
          advanceOrchRun(rid)
        } catch {
          if (inFlightTaskIds.size === 0) resolveAll()
          return
        }

        const detail = getOrchRunDetail(rid)
        if (!detail || detail.run.status === 'cancelled') {
          if (inFlightTaskIds.size === 0) resolveAll()
          return
        }

        const readyTasks = detail.tasks.filter(
          (t) => t.status === 'ready' && !inFlightTaskIds.has(t.id),
        )
        if (readyTasks.length === 0) {
          if (inFlightTaskIds.size === 0) {
            if (state.needsRescan) {
              scheduleReady()
              return
            }
            resolveAll()
          }
          return
        }

        for (const t of readyTasks) {
          inFlightTaskIds.add(t.id)
          executeOrchTask(t, detail.tasks).finally(() => {
            inFlightTaskIds.delete(t.id)
            scheduleReady()
          })
        }
      }
      scheduleReady()
    })

    const finalDetail = getOrchRunDetail(rid)
    if (finalDetail) {
      for (const t of finalDetail.tasks) {
        if (!resultsByKey.has(t.taskKey)) {
          if (t.status === 'completed') {
            resultsByKey.set(t.taskKey, {
              ok: true,
              botId: t.botId,
              summary: t.result,
              card: { output: t.result },
            })
          } else if (t.status === 'pending') {
            const failedDep = (t.dependsOn || []).find((dep) => {
              const depRes = resultsByKey.get(dep)
              return depRes && !depRes.ok
            })
            if (failedDep) {
              resultsByKey.set(t.taskKey, {
                ok: false,
                botId: t.botId,
                error: `前置依赖节点「${failedDep}」失败，已跳过本节点`,
                skipped: true,
              })
            }
          }
        }
      }
      emitOrchUpdatedEvent({
        runId: rid,
        itemId: ctx.itemId ?? finalDetail.run.itemId ?? null,
        sessionId: ctx.sessionId || '',
        reason: 'run_settled',
        run: finalDetail.run,
      })
    }

    if (signal?.aborted) {
      return { ok: false, runId: rid, error: 'DAG 任务已取消', results: Object.fromEntries(resultsByKey) }
    }

    const allOk =
      Boolean(finalDetail && finalDetail.run.status === 'completed') &&
      [...resultsByKey.values()].every((r) => r.ok)
    const summaryLines = [...resultsByKey.entries()].map(
      ([id, r]) => `- ${id} (${r.botName || r.botId || '?'}): ${r.ok ? '成功' : `失败 - ${r.error}`}`,
    )
    return {
      ok: allOk,
      runId: rid,
      run: finalDetail?.run || null,
      results: Object.fromEntries(resultsByKey),
      summary: `DAG 编排完成（${[...resultsByKey.values()].filter((r) => r.ok).length}/${resultsByKey.size} 成功）：\n${summaryLines.join('\n')}`,
    }
  })()

  state.promise = loopPromise
  activeOrchRunLoops.set(rid, state)
  try {
    return await loopPromise
  } finally {
    if (activeOrchRunLoops.get(rid) === state) {
      activeOrchRunLoops.delete(rid)
    }
  }
}

/**
 * 续推未完成的持久化 Orchestration Run（Gate 拍板后、单节点重试后或服务重启后调用）。
 */
export async function resumeOrchRun(runId, options = {}) {
  ensureDbReady()
  const rid = String(runId || '').trim()
  if (!rid) return { ok: false, error: '缺少 runId' }
  const detail = getOrchRunDetail(rid)
  if (!detail) return { ok: false, error: `Run 不存在: ${rid}` }
  const advanced = advanceOrchRun(rid)
  emitOrchUpdatedEvent({
    runId: rid,
    itemId: detail.run.itemId ?? null,
    reason: 'run_resumed',
    run: advanced.run,
  })
  return driveOrchRunLoop(rid, options)
}

/**
 * 重试单个失败/熔断节点并异步续推 Run。
 */
export function retryAndDispatchOrchTask(taskId, options = {}) {
  ensureDbReady()
  const { task, run } = retryOrchTask(taskId)
  emitOrchUpdatedEvent({
    runId: run.id,
    itemId: run.itemId ?? null,
    reason: 'task_retried',
    run,
    task,
  })
  void resumeOrchRun(run.id, options).catch(() => {
    /* 异步续推异常已记录于任务状态 */
  })
  return { ok: true, task, run }
}

/**
 * 服务重启后扫描未完成的 running Run，对存在 ready 节点的 Run 自动异步续推。
 */
export function resumePendingOrchRuns(options = {}) {
  ensureDbReady()
  const runs = listOrchRuns({ status: 'running', limit: 50 })
  const resumedRunIds = []
  for (const r of runs) {
    if ((r.taskSummary?.ready || 0) > 0) {
      resumedRunIds.push(r.id)
      void resumeOrchRun(r.id, options).catch(() => {})
    }
  }
  return { ok: true, resumedRunIds }
}

/**
 * 单次执行 Orchestration 巡检：检查超期 Gate 与失联 dispatched 心跳并广播 orch.updated SSE。
 */
export function runOrchPatrolOnce({ timeoutMs = DEFAULT_ORCH_STALE_TIMEOUT_MS, now } = {}) {
  ensureDbReady()
  const timedOutGates = []
  const affectedRunIds = new Set()

  const activeRuns = [
    ...listOrchRuns({ status: 'running', limit: 100 }),
    ...listOrchRuns({ status: 'blocked', limit: 100 }),
  ]
  for (const r of activeRuns) {
    try {
      const adv = advanceOrchRun(r.id, { now })
      if (adv.timedOutGates.length > 0) {
        timedOutGates.push(...adv.timedOutGates)
        affectedRunIds.add(r.id)
      }
    } catch {
      /* ignore single run error */
    }
  }

  const staleRes = checkStaleDispatchesAndEscalate({ timeoutMs, now })
  for (const msg of staleRes.escalatedMessages || []) {
    if (msg?.runId) affectedRunIds.add(msg.runId)
  }

  for (const rid of affectedRunIds) {
    const detail = getOrchRunDetail(rid)
    emitOrchUpdatedEvent({
      runId: rid,
      itemId: detail?.run?.itemId ?? null,
      reason: 'patrol_escalated',
      run: detail?.run || null,
    })
  }

  return {
    ok: true,
    timedOutGates,
    staleTasks: staleRes.staleTasks || [],
    escalatedMessages: staleRes.escalatedMessages || [],
  }
}

/**
 * 启动轻量定时巡检（默认每 30s），支持安全清理。
 */
export function startOrchPatrol({
  intervalMs = DEFAULT_ORCH_PATROL_INTERVAL_MS,
  timeoutMs = DEFAULT_ORCH_STALE_TIMEOUT_MS,
} = {}) {
  stopOrchPatrol()
  const ms = Math.max(1000, Number(intervalMs) || DEFAULT_ORCH_PATROL_INTERVAL_MS)
  orchPatrolTimer = setInterval(() => {
    try {
      runOrchPatrolOnce({ timeoutMs })
    } catch {
      /* 定时巡检异常不崩溃主进程 */
    }
  }, ms)
  orchPatrolTimer.unref?.()
  return () => stopOrchPatrol()
}

export function stopOrchPatrol() {
  if (orchPatrolTimer) {
    clearInterval(orchPatrolTimer)
    orchPatrolTimer = null
  }
}

/**
 * 多 Bot 任务 DAG 编排调度器（接入 orch-engine 持久状态机 + 并发限流 + 心跳 + 超时熔断）。
 */
export async function runBotDag({
  tasks = [],
  objective = '',
  callChain = [],
  depth = 0,
  itemId = null,
  jobId = '',
  sessionId = '',
  callerSessionId = '',
  groupId = '',
  maxConcurrency = 3,
  nodeTimeoutMs = 300_000,
  heartbeatIntervalMs = DEFAULT_ORCH_HEARTBEAT_MS,
  dshBaseUrl,
  internalToken,
  fetchImpl,
  signal,
  onDelta,
  onReasoning,
  onToolCall,
  onToolResult,
  runTurn,
} = {}) {
  ensureDbReady()
  if (!Array.isArray(tasks) || tasks.length === 0) {
    return { ok: false, error: 'DAG 任务列表不能为空' }
  }
  const byId = new Map()
  const nodeTimeoutByKey = new Map()
  for (const t of tasks) {
    const id = String(t?.id || t?.taskKey || '').trim()
    if (!id) return { ok: false, error: 'DAG 节点缺少 id' }
    if (byId.has(id)) return { ok: false, error: `DAG 节点 id 重复：${id}` }
    const timeoutMs = t?.timeoutMs != null ? Number(t.timeoutMs) : Number(nodeTimeoutMs) || 300_000
    nodeTimeoutByKey.set(id, timeoutMs)
    byId.set(id, {
      id,
      title: String(t?.title || id).trim(),
      botId: String(t?.botId || '').trim(),
      task: String(t?.task || t?.prompt || '').trim(),
      dependsOn: Array.isArray(t?.dependsOn) ? t.dependsOn.map(String) : [],
      maxAttempts: t?.maxAttempts != null ? Number(t.maxAttempts) : 3,
      timeoutMs,
    })
  }

  const resolvedGroupId =
    String(groupId || '').trim() ||
    parseGroupIdFromSessionId(sessionId) ||
    parseGroupIdFromSessionId(callerSessionId)
  const dagFromBotId =
    (Array.isArray(callChain) && callChain.length > 0 ? String(callChain[callChain.length - 1] || '').trim() : '') ||
    parseBotIdFromSessionId(callerSessionId)

  let created
  try {
    created = createOrchRun({
      itemId,
      groupId: resolvedGroupId,
      coordinatorBotId: dagFromBotId,
      objective: String(objective || '').trim() || `DAG 编排（${byId.size} 个任务）`,
      tasks: [...byId.values()].map((n) => ({
        taskKey: n.id,
        title: n.title,
        botId: n.botId,
        prompt: n.task,
        dependsOn: n.dependsOn,
        maxAttempts: n.maxAttempts,
      })),
    })
  } catch (e) {
    return {
      ok: false,
      error: e?.message || String(e),
      results: {},
    }
  }

  emitOrchUpdatedEvent({
    runId: created.run.id,
    itemId,
    sessionId: sessionId || callerSessionId || '',
    reason: 'run_created',
    run: created.run,
  })

  if (resolvedGroupId) {
    try {
      const seenBotIds = new Set()
      const dagTargets = []
      for (const node of byId.values()) {
        if (!node.botId || seenBotIds.has(node.botId)) continue
        seenBotIds.add(node.botId)
        dagTargets.push({ botId: node.botId })
      }
      if (dagTargets.length > 0) {
        emitGroupDispatchActivity({
          groupId: resolvedGroupId,
          fromBotId: dagFromBotId,
          targets: dagTargets,
        })
      }
    } catch {}
  }

  return driveOrchRunLoop(created.run.id, {
    callChain,
    depth,
    itemId,
    jobId,
    sessionId: sessionId || callerSessionId || '',
    resolvedGroupId,
    maxConcurrency,
    nodeTimeoutMs,
    heartbeatIntervalMs,
    nodeTimeoutByKey,
    dshBaseUrl,
    internalToken,
    fetchImpl,
    signal,
    onDelta,
    onReasoning,
    onToolCall,
    onToolResult,
    runTurn,
  })
}

function executeJobAsync({
  jobId,
  isDag,
  botId,
  task,
  context,
  tasks,
  callChain,
  depth,
  itemId,
  sessionId,
  dshBaseUrl,
  gatewayUrl,
  internalToken,
  extraTools,
  toolExecutor,
  fetchImpl,
  maxSteps,
  runTurn,
  controller,
}) {
  const runner = isDag
    ? runBotDag({
        tasks,
        callChain,
        depth,
        itemId,
        jobId,
        sessionId,
        dshBaseUrl,
        internalToken,
        fetchImpl,
        signal: controller.signal,
        runTurn,
      })
    : delegateToBot({
        botId,
        task,
        context,
        callChain,
        depth,
        itemId,
        jobId,
        sessionId,
        dshBaseUrl,
        gatewayUrl,
        internalToken,
        extraTools,
        toolExecutor,
        fetchImpl,
        maxSteps,
        signal: controller.signal,
        ...(runTurn ? { runTurn } : {}),
      })

  Promise.resolve(runner)
    .then((res) => {
      activeControllers.delete(jobId)
      const current = getBotJobRow(jobId)
      if (!current || current.status === 'cancelled') return
      const finishedAt = new Date().toISOString()
      if (res?.status === 'needs_input') {
        updateBotJob(jobId, { status: 'needs_input', result: res, finishedAt })
      } else if (res?.ok) {
        updateBotJob(jobId, { status: 'done', result: res, error: '', finishedAt })
        publishBotEvent({
          eventType: 'job.completed',
          itemId,
          jobId,
          sessionId,
          payload: { jobId, kind: isDag ? 'dag' : 'single', botId, summary: res?.summary || '' },
        })
      } else {
        const errMsg = res?.error || '后台任务执行失败'
        updateBotJob(jobId, { status: 'failed', result: res, error: errMsg, finishedAt })
        publishBotEvent({
          eventType: 'job.failed',
          itemId,
          jobId,
          sessionId,
          payload: { jobId, kind: isDag ? 'dag' : 'single', botId, error: errMsg },
        })
      }
    })
    .catch((e) => {
      activeControllers.delete(jobId)
      const current = getBotJobRow(jobId)
      if (!current || current.status === 'cancelled') return
      const finishedAt = new Date().toISOString()
      const errMsg = e?.message || String(e)
      updateBotJob(jobId, { status: 'failed', error: errMsg, finishedAt })
      publishBotEvent({
        eventType: 'job.failed',
        itemId,
        jobId,
        sessionId,
        payload: { jobId, kind: isDag ? 'dag' : 'single', botId, error: errMsg },
      })
    })
}

/**
 * 启动后台非阻塞 Bot Job（单 Bot 或 DAG），落库 bot_jobs 并立即返回 jobId 与 status: 'running'。
 */
export function startBotJob({
  botId = '',
  task = '',
  context = '',
  tasks = null,
  callChain = [],
  depth = 0,
  itemId = null,
  parentJobId = '',
  sessionId = '',
  dshBaseUrl,
  gatewayUrl,
  internalToken,
  extraTools,
  toolExecutor,
  fetchImpl,
  maxSteps,
  runTurn,
} = {}) {
  ensureDbReady()
  const isDag = Array.isArray(tasks) && tasks.length > 0
  if (!isDag && (!String(botId || '').trim() || !String(task || '').trim())) {
    return { ok: false, error: 'startBotJob 需要提供 (botId + task) 或非空 tasks 数组' }
  }
  const jobId = `bjob-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`
  const controller = new AbortController()
  activeControllers.set(jobId, controller)

  const cleanBotId = isDag ? '' : String(botId).trim()
  const cleanTask = isDag ? '' : String(task).trim()
  const dagSpec = isDag ? { tasks, context } : { context }

  insertBotJob({
    jobId,
    itemId,
    parentJobId,
    sessionId,
    kind: isDag ? 'dag' : 'single',
    botId: cleanBotId,
    task: cleanTask,
    status: 'running',
    dagSpec,
    startedAt: new Date().toISOString(),
  })

  publishBotEvent({
    eventType: 'job.started',
    itemId,
    jobId,
    sessionId,
    payload: { jobId, kind: isDag ? 'dag' : 'single', botId: cleanBotId },
  })

  executeJobAsync({
    jobId,
    isDag,
    botId: cleanBotId,
    task: cleanTask,
    context,
    tasks,
    callChain,
    depth,
    itemId,
    sessionId,
    dshBaseUrl,
    gatewayUrl,
    internalToken,
    extraTools,
    toolExecutor,
    fetchImpl,
    maxSteps,
    runTurn,
    controller,
  })

  return {
    ok: true,
    jobId,
    kind: isDag ? 'dag' : 'single',
    status: 'running',
    summary: `已启动后台异步任务 ${jobId}（${isDag ? `${tasks.length} 个 DAG 节点` : `Bot: ${botId}`}），主对话可继续进行，随时用 get_bot_job 查询进度。`,
  }
}

export function getBotJob(jobId) {
  ensureDbReady()
  const jid = normalizeJobIdInput(jobId)
  const job = getBotJobRow(jid)
  if (!job) return { ok: false, error: `未找到后台任务：${jid || '(空)'}` }
  return { ok: true, job }
}

/**
 * 获取委派 Job / Dispatch 详情：兼容去掉 `dispatch:` 前缀，
 * 先查内存实时快照，再查数据库 bot_jobs / bot_delegations，合并实时态与落库态。
 */
export function getBotJobDetail(jobId) {
  ensureDbReady()
  pruneLiveJobStates()
  const jid = normalizeJobIdInput(jobId)
  if (!jid) return { ok: false, error: '缺少 jobId' }

  let live = liveJobStates.get(jid) || null
  let dbJob = getBotJobRow(jid)
  let delegation = null

  if (!live && !dbJob) {
    delegation = getBotDelegation(jid)
    if (delegation?.jobId) {
      live = liveJobStates.get(delegation.jobId) || null
      dbJob = getBotJobRow(delegation.jobId)
    }
  }

  if (!live && !dbJob && !delegation) {
    return { ok: false, error: `未找到任务：${jid}` }
  }

  const dbResult = dbJob?.result && typeof dbJob.result === 'object' ? dbJob.result : null
  const dbToolCalls = Array.isArray(dbResult?.toolCalls)
    ? dbResult.toolCalls
    : Array.isArray(dbResult?.card?.toolCalls)
      ? dbResult.card.toolCalls
      : []

  const botId = String(live?.botId || dbJob?.botId || delegation?.botId || dbResult?.botId || '').trim()
  const botName = resolveBotDisplayName(
    botId,
    live?.botName || dbResult?.botName || dbResult?.card?.botName || '',
  )
  const groupId = String(
    live?.groupId ||
      parseGroupIdFromSessionId(dbJob?.sessionId || '') ||
      '',
  ).trim()
  const itemId = live?.itemId ?? dbJob?.itemId ?? delegation?.itemId ?? null
  const isLive = Boolean(live && !TERMINAL_JOB_STATUSES.has(live.status))
  const status = String(
    (isLive ? live.status : dbJob?.status || live?.status || delegation?.status || 'running'),
  )
  const prompt = String(live?.prompt || dbJob?.task || delegation?.task || '')
  const result = dbResult && Object.keys(dbResult).length > 0 ? dbResult : live?.result ?? null
  const error = String(dbJob?.error || live?.error || dbResult?.error || '')
  const streamText = String(live?.streamText || dbResult?.output || dbResult?.card?.output || '')
  const reasoning = String(live?.reasoning || dbResult?.reasoning || dbResult?.card?.reasoning || '')
  const toolCalls = isLive
    ? mergeToolCallLists(live?.toolCalls, dbToolCalls)
    : mergeToolCallLists(dbToolCalls, live?.toolCalls)
  const startedAt = String(live?.startedAt || dbJob?.startedAt || delegation?.createdAt || '')
  const finishedAt = String(dbJob?.finishedAt || live?.finishedAt || delegation?.answeredAt || '')

  return {
    ok: true,
    job: {
      id: String(dbJob?.jobId || live?.id || delegation?.taskId || jid),
      botId,
      botName,
      groupId,
      itemId,
      status,
      prompt,
      result,
      error,
      streamText,
      reasoning,
      toolCalls,
      startedAt,
      finishedAt,
      isLive,
    },
  }
}

export function listBotJobs(filter = {}) {
  ensureDbReady()
  return {
    ok: true,
    jobs: listBotJobRows(filter),
  }
}

export function cancelBotJob(jobId) {
  ensureDbReady()
  const jid = String(jobId || '').trim()
  const job = getBotJobRow(jid)
  if (!job) return { ok: false, error: `未找到后台任务：${jid || '(空)'}` }
  if (job.status !== 'running' && job.status !== 'needs_input' && job.status !== 'queued') {
    return { ok: true, job, summary: `任务 ${jid} 已处于终态（${job.status}）` }
  }
  const cancelledAt = new Date().toISOString()
  const updated = updateBotJob(jid, {
    status: 'cancelled',
    finishedAt: cancelledAt,
    error: '任务已被手动取消',
  })
  finishLiveJobState(jid, {
    status: 'cancelled',
    error: '任务已被手动取消',
    finishedAt: cancelledAt,
    sessionId: job.sessionId,
  })
  const controller = activeControllers.get(jid)
  if (controller) {
    activeControllers.delete(jid)
    try {
      controller.abort()
    } catch {}
  }
  // 通知 dsh 宿主中止对应 AbortController 与活跃子会话（best-effort，不阻塞取消返回）
  void cancelDshBot({ jobId: jid }).catch(() => {})
  publishBotEvent({
    eventType: 'job.cancelled',
    itemId: job.itemId,
    jobId: jid,
    sessionId: job.sessionId,
    payload: { jobId: jid },
  })
  return { ok: true, job: updated, summary: `已取消后台任务 ${jid}` }
}

/**
 * 对失败/中断/已取消的后台任务一键重试（启动新 Job 并记录 parentJobId）。
 */
export function retryBotJob(jobId, overrides = {}) {
  ensureDbReady()
  const jid = String(jobId || '').trim()
  const orig = getBotJobRow(jid)
  if (!orig) return { ok: false, error: `未找到后台任务：${jid || '(空)'}` }
  if (orig.status === 'running') {
    return { ok: false, error: `任务 ${jid} 正在运行中，无需重试` }
  }
  const isDag = orig.kind === 'dag'
  return startBotJob({
    botId: orig.botId,
    task: orig.task,
    context: orig.dagSpec?.context || '',
    tasks: isDag ? orig.dagSpec?.tasks || [] : null,
    itemId: orig.itemId,
    parentJobId: orig.jobId,
    sessionId: orig.sessionId,
    ...overrides,
  })
}
