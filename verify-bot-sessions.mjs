import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-bot-sessions-'))
process.env.SB_STATE_ROOT = tmpRoot

const { getSessionBotId, setSessionBotId, listSessionBotBindings } = await import('./server/bot-sessions.mjs')
const {
  closeBotDb,
  createBotDelegation,
  createBotGroupRow,
  insertBotGroupMessage,
  insertBotJob,
} = await import('./server/bot-db.mjs')
const { listAllExperts } = await import('./server/experts.mjs')
const { subscribeBotEvents } = await import('./server/bot-event-bus.mjs')
const {
  listBotSessionMessages,
  listBotSessions,
  sendBotHomeMessage,
  startNewBotHomeChat,
} = await import('./server/bot-direct-chat.mjs')
const { delegateToBot, runBotDag } = await import('./server/bot-orchestrator.mjs')

try {
  // 1. 存量 bot-sessions.mjs 绑定回归
  assert.equal(getSessionBotId('sess-1'), '')
  setSessionBotId('sess-1', 'my-bot')
  assert.equal(getSessionBotId('sess-1'), 'my-bot')
  setSessionBotId('sess-2', 'director')
  assert.deepEqual(listSessionBotBindings(), { 'sess-1': 'my-bot', 'sess-2': 'director' })
  setSessionBotId('sess-1', '')
  assert.equal(getSessionBotId('sess-1'), '')
  assert.throws(() => setSessionBotId('', 'my-bot'))

  // 2. 1v1 Home Chat 发消息 + SSE 流式事件 + metadata 落库
  const allExperts = listAllExperts()
  assert.ok(allExperts.length > 0, '应至少存在一个内置专家')
  const botId = allExperts[0].id
  const receivedEvents = []
  const unsub = subscribeBotEvents((frame) => {
    receivedEvents.push(frame)
  })

  const observedContexts = []
  const fakeRunTurn = async ({ prompt, onDelta, onReasoning, onToolCall, onToolResult }) => {
    observedContexts.push(String(prompt || ''))
    onReasoning?.('正在分析用户需求...')
    onToolCall?.({ callId: 'tc_home_1', toolName: 'search_script', args: { q: '第一幕' } })
    onToolResult?.({
      callId: 'tc_home_1',
      toolName: 'search_script',
      ok: true,
      result: { hits: 2 },
      durationMs: 18,
    })
    onDelta?.('好的，')
    onDelta?.('我已完成第一幕分镜构思。')
    return {
      output: '好的，我已完成第一幕分镜构思。',
      text: '好的，我已完成第一幕分镜构思。',
      summary: '好的，我已完成第一幕分镜构思。',
    }
  }

  const res1 = await sendBotHomeMessage(botId, {
    content: '帮我构思第一幕分镜',
    attachments: [{ name: 'outline.md', url: '/files/outline.md' }],
    runTurn: fakeRunTurn,
  })
  assert.equal(res1.ok, true)
  assert.ok(res1.sessionId.startsWith(`home:${botId}:`))
  assert.equal(res1.userMessage.role, 'user')
  assert.equal(res1.userMessage.content, '帮我构思第一幕分镜')
  assert.equal(res1.userMessage.metadata.attachments.length, 1)
  assert.equal(res1.assistantMessage.role, 'assistant')
  assert.equal(res1.assistantMessage.content, '好的，我已完成第一幕分镜构思。')
  assert.equal(res1.assistantMessage.metadata.reasoning, '正在分析用户需求...')
  assert.equal(res1.assistantMessage.metadata.toolCalls.length, 1)
  assert.equal(res1.assistantMessage.metadata.toolCalls[0].toolName, 'search_script')
  assert.equal(res1.assistantMessage.metadata.toolCalls[0].ok, true)

  const eventTypes = new Set(receivedEvents.map((e) => e.eventType))
  assert.ok(eventTypes.has('bot.home_delta'), '应推送 bot.home_delta')
  assert.ok(eventTypes.has('bot.home_reasoning'), '应推送 bot.home_reasoning')
  assert.ok(eventTypes.has('bot.home_tool_call'), '应推送 bot.home_tool_call')
  assert.ok(eventTypes.has('bot.home_tool_result'), '应推送 bot.home_tool_result')
  assert.ok(eventTypes.has('bot.home_message'), '应推送 bot.home_message')
  const deltaEvt = receivedEvents.find((e) => e.eventType === 'bot.home_delta')
  assert.equal(deltaEvt.payload.botId, botId)
  assert.equal(deltaEvt.payload.sessionId, res1.sessionId)
  assert.ok(deltaEvt.payload.turnId)

  // 3. new-chat 归档与新会话严格隔离
  const newChatRes = startNewBotHomeChat(botId)
  assert.equal(newChatRes.ok, true)
  assert.equal(newChatRes.archivedSessionId, res1.sessionId)
  assert.notEqual(newChatRes.sessionId, res1.sessionId)
  assert.ok(newChatRes.sessionId.startsWith(`home:${botId}:`))

  const res2 = await sendBotHomeMessage(botId, {
    content: '开启一个全新话题：讨论第二幕灯光',
    runTurn: fakeRunTurn,
  })
  assert.equal(res2.sessionId, newChatRes.sessionId)
  // 新会话传给模型的上下文不应包含已归档旧会话的内容
  const secondPrompt = observedContexts[observedContexts.length - 1]
  assert.ok(!secondPrompt.includes('第一幕分镜'), '新 Home Chat 不应携带归档会话历史')

  unsub()

  // 4. 构造群聊子会话与后台委派/DAG 会话，验证 GET /sessions 聚合与排序
  const group = createBotGroupRow({
    id: 'grp_sessions_test',
    name: '导演制作群',
    memberBotIds: [botId, 'writer'],
    defaultBotId: botId,
    sessionId: 'group:grp_sessions_test',
  })
  insertBotGroupMessage({
    groupId: group.id,
    senderKind: 'owner',
    senderId: 'owner',
    senderName: '我',
    content: '@director 群里同步下进度',
  })
  insertBotGroupMessage({
    groupId: group.id,
    senderKind: 'bot',
    senderId: botId,
    senderName: '导演',
    content: '收到，群里已同步分镜进度。',
    metadata: { reasoning: '群聊思考过程', toolCalls: [] },
  })

  insertBotJob({
    jobId: 'job_del_1',
    sessionId: 'delegation:job_del_1',
    kind: 'single',
    botId,
    task: '后台生成分镜表',
    status: 'done',
  })
  createBotDelegation({
    taskId: 'del_task_1',
    botId,
    task: '确认配乐风格',
    question: '偏向史诗还是轻快？',
  })

  const allSessions = listBotSessions(botId)
  const homeSessions = allSessions.filter((s) => s.kind === 'home')
  const groupSessions = allSessions.filter((s) => s.kind === 'group')
  const delegationSessions = allSessions.filter((s) => s.kind === 'delegation')

  assert.equal(homeSessions.length, 2, '应包含 1 个活跃 + 1 个归档 Home Chat')
  assert.equal(homeSessions.filter((s) => s.active).length, 1)
  assert.equal(homeSessions.find((s) => s.sessionId === res1.sessionId)?.active, false)
  assert.equal(homeSessions.find((s) => s.sessionId === res2.sessionId)?.active, true)
  assert.equal(groupSessions.length, 1, '应聚合该 Bot 参与的群聊')
  assert.equal(groupSessions[0].groupId, group.id)
  assert.equal(groupSessions[0].sessionId, `group:${group.id}:bot:${botId}`, '群聊子会话 sessionId 应统一为 group:<groupId>:bot:<botId>')
  assert.equal(delegationSessions.length, 2, '应聚合 job 与 delegation 记录')

  // active 优先排序校验：所有 active=true 必须排在 active=false 之前
  let seenInactive = false
  for (const s of allSessions) {
    if (!s.active) seenInactive = true
    if (seenInactive) assert.equal(s.active, false, 'active=true 会话必须排在 active=false 之前')
  }

  // 5. 验证 GET /sessions/:sessionId/messages 读取三类会话完整消息
  const homeMsgRes = listBotSessionMessages(botId, res1.sessionId)
  assert.equal(homeMsgRes.kind, 'home')
  assert.equal(homeMsgRes.messages.length, 2)
  assert.equal(homeMsgRes.messages[1].metadata.reasoning, '正在分析用户需求...')
  assert.equal(homeMsgRes.messages[1].metadata.toolCalls.length, 1)

  const groupMsgRes = listBotSessionMessages(botId, group.sessionId)
  assert.equal(groupMsgRes.kind, 'group')
  assert.equal(groupMsgRes.messages.length, 2)
  assert.equal(groupMsgRes.messages[0].role, 'user')
  assert.equal(groupMsgRes.messages[1].role, 'assistant')
  assert.equal(groupMsgRes.messages[1].metadata.reasoning, '群聊思考过程')

  // 回归：用 group:<groupId>:bot:<botId> 与存量带前缀格式拉取群聊子会话消息，均应返回完整非空消息列表
  const groupBotMsgRes = listBotSessionMessages(botId, `group:${group.id}:bot:${botId}`)
  assert.equal(groupBotMsgRes.kind, 'group')
  assert.equal(groupBotMsgRes.groupId, group.id)
  assert.equal(groupBotMsgRes.messages.length, 2)
  assert.equal(groupBotMsgRes.messages[0].content, '@director 群里同步下进度')
  assert.equal(groupBotMsgRes.messages[1].content, '收到，群里已同步分镜进度。')

  const legacyGroupBotMsgRes = listBotSessionMessages(botId, `sess-legacy:group:${group.id}:bot:${botId}`)
  assert.equal(legacyGroupBotMsgRes.kind, 'group')
  assert.equal(legacyGroupBotMsgRes.groupId, group.id)
  assert.equal(legacyGroupBotMsgRes.messages.length, 2)

  const delMsgRes = listBotSessionMessages(botId, 'delegation:task:del_task_1')
  assert.equal(delMsgRes.kind, 'delegation')
  assert.equal(delMsgRes.messages.length, 2)
  assert.equal(delMsgRes.messages[0].content, '确认配乐风格')
  assert.equal(delMsgRes.messages[1].content, '偏向史诗还是轻快？')

  // 6. 回归：直接调用 delegateToBot 与 runBotDag 同步完成后，立即可在目标 Bot 的 sessions / messages 中查到
  const targetBotId = allExperts[1]?.id || botId
  const pmBotId = allExperts[0].id
  const beforeDelCount = listBotSessions(targetBotId).filter((s) => s.kind === 'delegation').length

  const syncDelRes = await delegateToBot({
    botId: targetBotId,
    task: '请梳理第三幕角色情绪转折点',
    callChain: [pmBotId],
    runTurn: async () => ({
      output: '第三幕情绪转折点：主角在雨夜得知真相后从犹豫转为决绝。',
      reasoning: '先对比前两幕伏笔，再提炼情绪峰值。',
      toolCalls: [{ callId: 'tc_del_1', toolName: 'read_script', args: { act: 3 }, ok: true, status: 'done' }],
    }),
  })
  assert.equal(syncDelRes.ok, true)

  const afterDelSessions = listBotSessions(targetBotId).filter((s) => s.kind === 'delegation')
  assert.equal(afterDelSessions.length, beforeDelCount + 1, '同步 delegateToBot 完成后应落库 1 条 delegation 会话')
  const syncedSession = afterDelSessions.find((s) => s.lastAsk.includes('第三幕角色情绪转折点'))
  assert.ok(syncedSession, '应能在 sessions 列表中找到刚委派的会话')
  assert.ok(syncedSession.lastReply.includes('雨夜得知真相'), 'lastReply 应包含子 Bot 回复')

  const syncedMsgs = listBotSessionMessages(targetBotId, syncedSession.sessionId)
  assert.equal(syncedMsgs.kind, 'delegation')
  assert.equal(syncedMsgs.messages.length, 2)
  assert.equal(syncedMsgs.messages[0].role, 'user')
  assert.equal(syncedMsgs.messages[0].content, '请梳理第三幕角色情绪转折点')
  assert.equal(syncedMsgs.messages[1].role, 'assistant')
  assert.equal(syncedMsgs.messages[1].content, '第三幕情绪转折点：主角在雨夜得知真相后从犹豫转为决绝。')
  assert.equal(syncedMsgs.messages[1].metadata.reasoning, '先对比前两幕伏笔，再提炼情绪峰值。')
  assert.equal(syncedMsgs.messages[1].metadata.toolCalls.length, 1)
  assert.equal(syncedMsgs.messages[1].metadata.toolCalls[0].toolName, 'read_script')

  // runBotDag 多节点委派落库验证
  const dagRes = await runBotDag({
    callChain: [pmBotId],
    tasks: [
      { id: 'n1', botId: targetBotId, task: 'DAG 节点1：起草大纲' },
      { id: 'n2', botId: targetBotId, task: 'DAG 节点2：细化对白', dependsOn: ['n1'] },
    ],
    runTurn: async ({ task }) => ({
      output: `已完成：${task}`,
      reasoning: `思考：${task}`,
      toolCalls: [],
    }),
  })
  assert.equal(dagRes.ok, true)
  const afterDagSessions = listBotSessions(targetBotId).filter((s) => s.kind === 'delegation')
  assert.equal(afterDagSessions.length, beforeDelCount + 3, 'runBotDag 的 2 个子节点应各自落库为 delegation 会话')
  const dagNode2Session = afterDagSessions.find((s) => s.lastAsk.includes('DAG 节点2：细化对白'))
  assert.ok(dagNode2Session, '应能在 sessions 中找到 DAG 节点2 会话')
  const dagNode2Msgs = listBotSessionMessages(targetBotId, dagNode2Session.sessionId)
  assert.equal(dagNode2Msgs.kind, 'delegation')
  assert.equal(dagNode2Msgs.messages.length, 2)
  assert.equal(dagNode2Msgs.messages[0].content, 'DAG 节点2：细化对白')
  assert.equal(dagNode2Msgs.messages[1].content, '已完成：DAG 节点2：细化对白')
  assert.equal(dagNode2Msgs.messages[1].metadata.reasoning, '思考：DAG 节点2：细化对白')

  console.log('verify-bot-sessions: ALL PASSED')
} finally {
  closeBotDb()
  fs.rmSync(tmpRoot, { recursive: true, force: true })
}
