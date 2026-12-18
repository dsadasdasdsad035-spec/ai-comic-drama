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

export const DEFAULT_MAX_DELEGATION_DEPTH = 2

/** 仅存放当前进程运行中 Job 的 AbortController（非持久化状态） */
const activeControllers = new Map()
/** 仅用于同进程单测透传自定义 runTurn / gatewayUrl 等非序列化运行时句柄 */
const runtimeOverridesByTask = new Map()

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
    recordedJobId = `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`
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
      onDelta,
      onReasoning,
      onToolCall,
      onToolResult,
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

      const needsInputToolCalls = Array.isArray(res?.toolCalls) ? res.toolCalls : []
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
      if (recordedJobId) {
        updateBotJob(recordedJobId, {
          status: 'needs_input',
          result: needsInputResult,
          finishedAt: new Date().toISOString(),
        })
      }
      return needsInputResult
    }

    const output = String(res?.output || '').trim()
    const reasoning = String(res?.reasoning || '')
    const toolCalls = Array.isArray(res?.toolCalls) ? res.toolCalls : []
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
    if (recordedJobId) {
      updateBotJob(recordedJobId, {
        status: 'done',
        result: doneResult,
        error: '',
        finishedAt: new Date().toISOString(),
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
      card: {
        kind: 'bot-delegation',
        botId: bot.id,
        botName: bot.name,
        modelId: bot.modelId || 'default',
        status: 'failed',
        task: taskText,
        error: msg,
        ...(e?.code ? { code: String(e.code) } : {}),
        ...(e?.statusCode ? { statusCode: Number(e.statusCode) } : {}),
        depth: depth + 1,
      },
    }
    if (recordedJobId) {
      updateBotJob(recordedJobId, {
        status: 'failed',
        result: failedResult,
        error: msg,
        finishedAt: new Date().toISOString(),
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

/**
 * 多 Bot 任务 DAG 编排调度器（对标 Orca Task DAG）。
 *
 * P1 增强：
 * - 并发信号量限流（maxConcurrency，默认 3），防止瞬时打爆网关/本地资源；
 * - 单节点超时熔断（nodeTimeoutMs，默认 120_000ms），超时触发 AbortController 并自动跳过下游依赖节点。
 */
export async function runBotDag({
  tasks = [],
  callChain = [],
  depth = 0,
  itemId = null,
  jobId = '',
  sessionId = '',
  callerSessionId = '',
  groupId = '',
  maxConcurrency = 3,
  nodeTimeoutMs = 300_000,
  dshBaseUrl,
  internalToken,
  fetchImpl,
  signal,
  runTurn,
} = {}) {
  ensureDbReady()
  if (!Array.isArray(tasks) || tasks.length === 0) {
    return { ok: false, error: 'DAG 任务列表不能为空' }
  }
  const byId = new Map()
  for (const t of tasks) {
    const id = String(t?.id || '').trim()
    if (!id) return { ok: false, error: 'DAG 节点缺少 id' }
    if (byId.has(id)) return { ok: false, error: `DAG 节点 id 重复：${id}` }
    byId.set(id, {
      id,
      botId: String(t?.botId || '').trim(),
      task: String(t?.task || '').trim(),
      dependsOn: Array.isArray(t?.dependsOn) ? t.dependsOn.map(String) : [],
      timeoutMs: t?.timeoutMs != null ? Number(t.timeoutMs) : Number(nodeTimeoutMs) || 300_000,
    })
  }
  for (const node of byId.values()) {
    for (const dep of node.dependsOn) {
      if (!byId.has(dep)) return { ok: false, error: `节点「${node.id}」依赖了不存在的节点「${dep}」` }
    }
  }

  // 预先做 Kahn 拓扑环检测，避免异步调度中死锁
  {
    const inDegree = new Map()
    const dependents = new Map()
    for (const node of byId.values()) {
      inDegree.set(node.id, node.dependsOn.length)
      for (const dep of node.dependsOn) {
        if (!dependents.has(dep)) dependents.set(dep, [])
        dependents.get(dep).push(node.id)
      }
    }
    const q = [...inDegree.entries()].filter(([, d]) => d === 0).map(([id]) => id)
    let visited = 0
    while (q.length > 0) {
      const cur = q.shift()
      visited += 1
      for (const nxt of dependents.get(cur) || []) {
        const nd = inDegree.get(nxt) - 1
        inDegree.set(nxt, nd)
        if (nd === 0) q.push(nxt)
      }
    }
    if (visited < byId.size) {
      const cyclic = [...inDegree.entries()].filter(([, d]) => d > 0).map(([id]) => id)
      return {
        ok: false,
        error: `检测到 DAG 循环依赖，无法继续调度：${cyclic.join(', ')}`,
        results: {},
      }
    }
  }

  const results = new Map()
  const remaining = new Set(byId.keys())
  const inFlight = new Set()
  const semaphore = createSemaphore(maxConcurrency)
  const resolvedGroupId =
    String(groupId || '').trim() ||
    parseGroupIdFromSessionId(sessionId) ||
    parseGroupIdFromSessionId(callerSessionId)
  const dagFromBotId =
    (Array.isArray(callChain) && callChain.length > 0 ? String(callChain[callChain.length - 1] || '').trim() : '') ||
    parseBotIdFromSessionId(callerSessionId)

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

  async function runSingleNode(node) {
    const failedDep = node.dependsOn.find((dep) => !results.get(dep)?.ok)
    if (failedDep) {
      return {
        ok: false,
        error: `前置依赖节点「${failedDep}」失败，已跳过本节点`,
        skipped: true,
      }
    }

    await semaphore.acquire()
    const nodeController = new AbortController()
    const onParentAbort = () => nodeController.abort(signal?.reason || new Error('DAG 已取消'))
    if (signal) {
      if (signal.aborted) {
        semaphore.release()
        return { ok: false, error: 'DAG 任务已取消', cancelled: true }
      }
      signal.addEventListener('abort', onParentAbort, { once: true })
    }

    const timeoutMs = Math.max(0, Number(node.timeoutMs) || 0)
    let timedOut = false
    let timer = null

    try {
      const depContext = node.dependsOn
        .map((dep) => `【前置节点 ${dep} 结果】\n${results.get(dep)?.card?.output || results.get(dep)?.summary || ''}`)
        .join('\n\n')

      const execPromise = delegateToBot({
        botId: node.botId,
        task: node.task,
        context: depContext,
        depth,
        callChain,
        itemId,
        jobId,
        parentJobId: jobId,
        jobKind: 'dag_node',
        dagNodeId: node.id,
        fromBotId: Array.isArray(callChain) && callChain.length > 0 ? String(callChain[callChain.length - 1] || '') : '',
        recordDelegation: true,
        sessionId: '',
        ...(resolvedGroupId ? { groupId: resolvedGroupId } : {}),
        dshBaseUrl,
        internalToken,
        fetchImpl,
        signal: nodeController.signal,
        ...(runTurn ? { runTurn } : {}),
      })

      if (timeoutMs > 0) {
        const timeoutPromise = new Promise((resolve) => {
          timer = setTimeout(() => {
            timedOut = true
            nodeController.abort(new Error(`节点超时 (${timeoutMs}ms)`))
            resolve({
              ok: false,
              timedOut: true,
              error: `节点「${node.id}」执行超时（${timeoutMs}ms），已触发熔断`,
            })
          }, timeoutMs)
        })
        return await Promise.race([execPromise, timeoutPromise])
      }
      return await execPromise
    } catch (e) {
      if (timedOut) {
        return {
          ok: false,
          timedOut: true,
          error: `节点「${node.id}」执行超时（${timeoutMs}ms），已触发熔断`,
        }
      }
      return { ok: false, error: e?.message || String(e) }
    } finally {
      if (timer) clearTimeout(timer)
      if (signal) signal.removeEventListener('abort', onParentAbort)
      semaphore.release()
    }
  }

  await new Promise((resolveAll) => {
    const scheduleReady = () => {
      if (signal?.aborted) {
        if (inFlight.size === 0) resolveAll()
        return
      }
      if (remaining.size === 0 && inFlight.size === 0) {
        resolveAll()
        return
      }
      const ready = [...remaining]
        .filter((id) => !inFlight.has(id))
        .map((id) => byId.get(id))
        .filter((node) => node.dependsOn.every((dep) => results.has(dep)))

      for (const node of ready) {
        inFlight.add(node.id)
        runSingleNode(node).then((res) => {
          results.set(node.id, res)
          remaining.delete(node.id)
          inFlight.delete(node.id)
          scheduleReady()
        })
      }
    }
    scheduleReady()
  })

  if (signal?.aborted) {
    return { ok: false, error: 'DAG 任务已取消', results: Object.fromEntries(results) }
  }

  const allOk = [...results.values()].every((r) => r.ok)
  const summaryLines = [...results.entries()].map(
    ([id, r]) => `- ${id} (${r.botName || r.botId || '?'}): ${r.ok ? '成功' : `失败 - ${r.error}`}`,
  )
  return {
    ok: allOk,
    results: Object.fromEntries(results),
    summary: `DAG 编排完成（${[...results.values()].filter((r) => r.ok).length}/${results.size} 成功）：\n${summaryLines.join('\n')}`,
  }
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
  const jid = String(jobId || '').trim()
  const job = getBotJobRow(jid)
  if (!job) return { ok: false, error: `未找到后台任务：${jid || '(空)'}` }
  return { ok: true, job }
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
  const updated = updateBotJob(jid, {
    status: 'cancelled',
    finishedAt: new Date().toISOString(),
    error: '任务已被手动取消',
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
