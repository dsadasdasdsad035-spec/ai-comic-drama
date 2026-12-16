/**
 * P0 群聊后端三项能力自动化自测：
 * 1. 流式增量推送（group.bot_delta / group.bot_reasoning / group.bot_tool_call / group.bot_tool_result）+ metadata 持久化（reasoning / toolCalls）
 * 2. 一键停止生成（POST /api/bots/groups/:id/stop 中止同群并发 Bot 与后续接力 + group.stopped 事件）
 * 3. 群聊附件上传（multipart/form-data + JSON base64）+ GET .../raw（含 Range 206）+ 消息 metadata.attachments 持久化与提示词上下文注入
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'

const tmpState = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-group-p0-'))
process.env.SB_STATE_ROOT = tmpState
process.env.SB_BOTS_DB_PATH = path.join(tmpState, 'bots.sqlite')

const { subscribeBotEvents } = await import('./server/bot-event-bus.mjs')
const { createBotGroup, listBotGroupMessages, retryBotGroupMessage, sendBotGroupMessage, stopBotGroup } = await import('./server/bot-group-chat.mjs')
const { insertBotGroupMessage } = await import('./server/bot-db.mjs')
const { listBotSessionMessages } = await import('./server/bot-direct-chat.mjs')
const { delegateToBot, runBotDag } = await import('./server/bot-orchestrator.mjs')
const { listAllExperts } = await import('./server/experts.mjs')
const { createAppHandler } = await import('./server-build/app.mjs')

const experts = listAllExperts()
assert.ok(experts.length >= 2, '至少需要 2 个内置专家用于群聊自测')
const botA = experts[0].id
const botB = experts[1].id

function startServer(server) {
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address()
      resolve(`http://127.0.0.1:${addr.port}`)
    })
  })
}

async function run() {
  // --------------------------------------------------------------------------
  // 1. 流式增量推送 + metadata 持久化（真实 NDJSON 模拟 dsh-bots 宿主）
  // --------------------------------------------------------------------------
  const mockDshServer = http.createServer((req, res) => {
    if (req.url === '/internal/dsh-bots/health') {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ ok: true, ready: true, agentReady: true }))
      return
    }
    if (req.url === '/internal/dsh-bots/cancel') {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ ok: true, cancelled: true }))
      return
    }
    if (req.url === '/internal/dsh-bots/execute') {
      res.writeHead(200, { 'Content-Type': 'application/x-ndjson; charset=utf-8' })
      const frames = [
        { type: 'delta', text: '', reasoning: '先分析需求，', step: 1 },
        { type: 'delta', text: '', reasoning: '再调用检索工具。', step: 1 },
        { type: 'tool_call', callId: 'call_1', toolName: 'search_docs', args: { q: '群聊流式' }, step: 1 },
        { type: 'tool_result', callId: 'call_1', toolName: 'search_docs', ok: true, status: 'done', result: { hits: 2 }, durationMs: 42, step: 1 },
        { type: 'delta', text: '流式', step: 1 },
        { type: 'delta', text: '回复完成。', step: 1 },
        { type: 'done', output: '流式回复完成。', steps: 1 },
      ]
      for (const f of frames) {
        res.write(`${JSON.stringify(f)}\n`)
      }
      res.end()
      return
    }
    res.writeHead(404)
    res.end()
  })
  const dshBaseUrl = await startServer(mockDshServer)

  const g1 = createBotGroup({
    name: 'P0 流式与轨迹测试群',
    memberBotIds: [botA, botB],
    defaultBotId: botA,
    sessionId: 'sess-p0-stream',
  })

  const busEvents = []
  const unsub = subscribeBotEvents((ev) => {
    busEvents.push(ev)
  })

  const sendRes = await sendBotGroupMessage({
    groupId: g1.id,
    content: '请帮我分析一下群聊流式能力',
    dshBaseUrl,
    maxRelayDepth: 1,
  })
  assert.equal(sendRes.ok, true, 'sendBotGroupMessage 应成功')
  assert.equal(sendRes.replies.length, 1, '应有 1 条 Bot 回复')

  const deltaEvs = busEvents.filter((e) => e.eventType === 'group.bot_delta' && e.payload?.groupId === g1.id)
  const reasoningEvs = busEvents.filter((e) => e.eventType === 'group.bot_reasoning' && e.payload?.groupId === g1.id)
  const toolCallEvs = busEvents.filter((e) => e.eventType === 'group.bot_tool_call' && e.payload?.groupId === g1.id)
  const toolResultEvs = busEvents.filter((e) => e.eventType === 'group.bot_tool_result' && e.payload?.groupId === g1.id)

  assert.equal(deltaEvs.map((e) => e.payload.delta).join(''), '流式回复完成。', 'group.bot_delta 拼接应完整')
  assert.equal(reasoningEvs.map((e) => e.payload.delta).join(''), '先分析需求，再调用检索工具。', 'group.bot_reasoning 拼接应完整')
  assert.equal(toolCallEvs.length, 1, '应推送 1 条 group.bot_tool_call')
  assert.equal(toolCallEvs[0].payload.callId, 'call_1')
  assert.equal(toolCallEvs[0].payload.toolName, 'search_docs')
  assert.deepEqual(toolCallEvs[0].payload.args, { q: '群聊流式' })
  assert.equal(toolResultEvs.length, 1, '应推送 1 条 group.bot_tool_result')
  assert.equal(toolResultEvs[0].payload.ok, true)
  assert.equal(toolResultEvs[0].payload.durationMs, 42)
  assert.ok(toolCallEvs[0].payload.turnId, '应包含 turnId')

  // 验证刷新页面（重新查库）后 metadata.reasoning 与 metadata.toolCalls 完整回显
  const persistedMsgs = listBotGroupMessages(g1.id)
  const botPersisted = persistedMsgs.find((m) => m.senderKind === 'bot')
  assert.ok(botPersisted, '应查到落库的 Bot 消息')
  assert.equal(botPersisted.metadata?.reasoning, '先分析需求，再调用检索工具。', 'metadata.reasoning 应持久化')
  assert.equal(botPersisted.metadata?.toolCalls?.length, 1, 'metadata.toolCalls 应持久化')
  assert.equal(botPersisted.metadata.toolCalls[0].callId, 'call_1')
  assert.equal(botPersisted.metadata.toolCalls[0].toolName, 'search_docs')
  assert.equal(botPersisted.metadata.toolCalls[0].ok, true)
  assert.equal(botPersisted.metadata.toolCalls[0].status, 'done')
  assert.equal(botPersisted.metadata.toolCalls[0].durationMs, 42)
  console.log('  [PASS] 1. 流式增量推送（delta/reasoning/tool_call/tool_result）与 metadata 持久化回显通过')

  // --------------------------------------------------------------------------
  // 2. 一键停止生成（Stop）
  // --------------------------------------------------------------------------
  const g2 = createBotGroup({
    name: 'P0 停止测试群',
    memberBotIds: [botA, botB],
    defaultBotId: botA,
    sessionId: 'sess-p0-stop',
  })

  let abortedCount = 0
  const runningPromise = sendBotGroupMessage({
    groupId: g2.id,
    content: `@${botA} @${botB} 同时执行长任务`,
    runTurn: async ({ signal }) => {
      return new Promise((resolve, reject) => {
        const onAbort = () => {
          abortedCount += 1
          reject(new Error('任务已取消'))
        }
        if (signal?.aborted) {
          onAbort()
          return
        }
        signal?.addEventListener('abort', onAbort, { once: true })
      })
    },
  })

  await new Promise((r) => setTimeout(r, 40))
  const stopRes = stopBotGroup(g2.id, { reason: 'user_clicked_stop' })
  assert.equal(stopRes.ok, true)
  assert.equal(stopRes.stopped, true, '活跃群聊停止应返回 stopped: true')

  const sendStoppedRes = await runningPromise
  assert.equal(sendStoppedRes.ok, true)
  assert.equal(sendStoppedRes.stopped, true)
  assert.equal(abortedCount, 2, '同群 2 个并发 Bot 应全部收到 abort 信号')
  const stoppedEv = busEvents.find((e) => e.eventType === 'group.stopped' && e.payload?.groupId === g2.id)
  assert.ok(stoppedEv, '应推送 group.stopped SSE 事件')
  assert.equal(stoppedEv.payload.stopped, true)
  assert.equal(stoppedEv.payload.reason, 'user_clicked_stop')
  console.log('  [PASS] 2. 一键停止生成：同群多并发 Bot 中止 + group.stopped 事件通过')

  // --------------------------------------------------------------------------
  // 3. HTTP 路由集成：POST /stop、POST /attachments（JSON + multipart）、GET /raw（200 + Range 206）、上下文注入
  // --------------------------------------------------------------------------
  const appServer = http.createServer(createAppHandler({ root: process.cwd() }))
  const appBaseUrl = await startServer(appServer)

  // 3a. POST /api/bots/groups/:id/stop（空闲群）
  const httpStop = await fetch(`${appBaseUrl}/api/bots/groups/${encodeURIComponent(g2.id)}/stop`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ reason: 'manual_stop' }),
  })
  assert.equal(httpStop.status, 200)
  const httpStopJson = await httpStop.json()
  assert.equal(httpStopJson.ok, true)
  assert.equal(httpStopJson.stopped, false)

  // 3b. JSON base64 上传文本附件
  const sampleText = '第一行：角色设定表\n第二行：主角林渊，性格沉稳。'
  const jsonUploadRes = await fetch(`${appBaseUrl}/api/bots/groups/${encodeURIComponent(g1.id)}/attachments`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      filename: 'notes.md',
      mimeType: 'text/markdown',
      contentBase64: Buffer.from(sampleText, 'utf8').toString('base64'),
    }),
  })
  assert.equal(jsonUploadRes.status, 201)
  const jsonUploadData = await jsonUploadRes.json()
  assert.equal(jsonUploadData.ok, true)
  assert.ok(jsonUploadData.attachment?.id)
  assert.equal(jsonUploadData.attachment.filename, 'notes.md')
  assert.equal(jsonUploadData.attachment.textPreview, sampleText)
  assert.equal(jsonUploadData.id, jsonUploadData.attachment.id, '顶层平铺字段兼容')

  // 3c. multipart/form-data 上传二进制附件
  const boundary = '----WebKitFormBoundaryP0Test1234'
  const binaryPayload = Buffer.from('0123456789ABCDEFGHIJ', 'utf8')
  const multipartBody = Buffer.concat([
    Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="clip.mp4"\r\nContent-Type: video/mp4\r\n\r\n`,
      'utf8',
    ),
    binaryPayload,
    Buffer.from(`\r\n--${boundary}--\r\n`, 'utf8'),
  ])
  const mpUploadRes = await fetch(`${appBaseUrl}/api/bots/groups/${encodeURIComponent(g1.id)}/attachments`, {
    method: 'POST',
    headers: { 'Content-Type': `multipart/form-data; boundary=${boundary}` },
    body: multipartBody,
  })
  assert.equal(mpUploadRes.status, 201)
  const mpUploadData = await mpUploadRes.json()
  assert.equal(mpUploadData.ok, true)
  assert.equal(mpUploadData.attachment.filename, 'clip.mp4')
  assert.equal(mpUploadData.attachment.mimeType, 'video/mp4')
  assert.equal(mpUploadData.attachment.sizeBytes, binaryPayload.length)

  // 3d. GET /raw 200 与 Range 206
  const rawFullRes = await fetch(`${appBaseUrl}${mpUploadData.attachment.url}`)
  assert.equal(rawFullRes.status, 200)
  assert.equal(rawFullRes.headers.get('content-type'), 'video/mp4')
  assert.equal(await rawFullRes.text(), '0123456789ABCDEFGHIJ')

  const rawRangeRes = await fetch(`${appBaseUrl}${mpUploadData.attachment.url}`, {
    headers: { Range: 'bytes=4-9' },
  })
  assert.equal(rawRangeRes.status, 206)
  assert.equal(await rawRangeRes.text(), '456789')

  // 3e. 发送带 attachments 的群消息，校验 metadata.attachments 持久化 + 提示词上下文注入
  let capturedContext = ''
  const msgWithAttRes = await sendBotGroupMessage({
    groupId: g1.id,
    content: '请阅读附件并总结',
    attachments: [jsonUploadData.attachment],
    runTurn: async ({ context }) => {
      capturedContext = context
      return { output: '已阅读附件 notes.md，主角是林渊。' }
    },
  })
  assert.equal(msgWithAttRes.ok, true)
  assert.equal(msgWithAttRes.message.metadata?.attachments?.length, 1)
  assert.equal(msgWithAttRes.message.metadata.attachments[0].filename, 'notes.md')
  assert.ok(capturedContext.includes('notes.md'), 'Bot 上下文应包含附件文件名')
  assert.ok(capturedContext.includes('主角林渊'), 'Bot 上下文应包含文本附件 textPreview')
  console.log('  [PASS] 3. 附件上传（JSON + multipart）、raw（200 + Range 206）、metadata 持久化与上下文注入通过')

  // ---------------------------------------------------------------------------
  // 4. 派活（dispatch）与交付（followup）轻量活动条 + SSE 推送 + LLM 上下文过滤
  // ---------------------------------------------------------------------------
  const g4 = createBotGroup({
    name: '派活与交付活动条自测群',
    memberBotIds: [botA, botB],
    defaultBotId: botA,
  })
  busEvents.length = 0
  const capturedContexts = []
  let hubTurnCount = 0
  const relayRes = await sendBotGroupMessage({
    groupId: g4.id,
    content: '请安排协作任务',
    runTurn: async ({ bot, context }) => {
      capturedContexts.push({ botId: bot.id, context })
      if (bot.id === botA) {
        hubTurnCount += 1
        if (hubTurnCount === 1) {
          return { output: `好的，请 @${botB} 负责细化分镜。` }
        }
        return { output: '收到，已完成最终汇总。' }
      }
      return { output: '分镜细化已完成，请群主汇总。' }
    },
  })
  assert.equal(relayRes.ok, true)

  const g4MsgsAfterRelay = listBotGroupMessages(g4.id, { limit: 50 })
  const relayDispatchMsg = g4MsgsAfterRelay.find(
    (m) => m.senderKind === 'system' && m.metadata?.eventKind === 'dispatch',
  )
  assert.ok(relayDispatchMsg, '群主 @Bot 接力派活应落库 dispatch 系统活动条')
  assert.ok(relayDispatchMsg.content.includes('派活给'), 'dispatch 文案应包含「派活给」')
  assert.equal(relayDispatchMsg.metadata.fromBotId, botA)
  assert.equal(relayDispatchMsg.metadata.targets?.[0]?.botId, botB)
  assert.ok(
    busEvents.some(
      (e) =>
        e.eventType === 'group.message' &&
        e.payload?.groupId === g4.id &&
        e.payload?.message?.metadata?.eventKind === 'dispatch',
    ),
    'dispatch 活动条应推送 SSE group.message 事件',
  )
  assert.ok(
    capturedContexts.every((c) => !c.context.includes(relayDispatchMsg.content)),
    'LLM 历史上下文应过滤 dispatch 活动条',
  )

  // 4b. 工具委派（delegateToBot & runBotDag）自动落库 dispatch + followup 活动条
  busEvents.length = 0
  const callerSid = `group:${g4.id}:bot:${botA}`
  const delRes = await delegateToBot({
    botId: botB,
    task: '工具委派子任务',
    fromBotId: botA,
    callerSessionId: callerSid,
    runTurn: async () => ({ output: '工具委派已完成' }),
  })
  assert.equal(delRes.ok, true)

  const dagRes = await runBotDag({
    tasks: [{ id: 'n1', botId: botB, task: 'DAG 节点任务' }],
    callChain: [botA],
    callerSessionId: callerSid,
    runTurn: async () => ({ output: 'DAG 节点已完成' }),
  })
  assert.equal(dagRes.ok, true)

  const g4MsgsAfterTools = listBotGroupMessages(g4.id, { limit: 50 })
  const toolDispatchMsgs = g4MsgsAfterTools.filter(
    (m) => m.senderKind === 'system' && m.metadata?.eventKind === 'dispatch',
  )
  const toolFollowupMsgs = g4MsgsAfterTools.filter(
    (m) => m.senderKind === 'system' && m.metadata?.eventKind === 'followup',
  )
  assert.ok(toolDispatchMsgs.length >= 3, '应包含接力 + delegateToBot + runBotDag 的 dispatch 活动条')
  assert.ok(toolFollowupMsgs.length >= 2, '应包含 delegateToBot + runBotDag 的 followup 活动条')
  assert.ok(toolFollowupMsgs.every((m) => m.content.includes('已完成交付')), 'followup 文案应包含「已完成交付」')
  assert.ok(
    toolFollowupMsgs.every((m) => m.metadata?.botId === botB && m.metadata?.ok === true && Boolean(m.metadata?.sessionId)),
    'followup metadata 应包含 botId / sessionId / ok',
  )
  assert.ok(
    busEvents.some(
      (e) =>
        e.eventType === 'group.message' &&
        e.payload?.groupId === g4.id &&
        e.payload?.message?.metadata?.eventKind === 'followup',
    ),
    'followup 活动条应推送 SSE group.message 事件',
  )

  let postActivityContext = ''
  const afterActivityRes = await sendBotGroupMessage({
    groupId: g4.id,
    content: '请确认后续历史上下文干净',
    runTurn: async ({ context }) => {
      postActivityContext = context
      return { output: '上下文干净' }
    },
  })
  assert.equal(afterActivityRes.ok, true)
  assert.ok(
    toolDispatchMsgs.every((m) => !postActivityContext.includes(m.content)),
    '后续轮次上下文不应包含 dispatch 活动条',
  )
  assert.ok(
    toolFollowupMsgs.every((m) => !postActivityContext.includes(m.content)),
    '后续轮次上下文不应包含 followup 活动条',
  )
  console.log('  [PASS] 4. dispatch / followup 活动条落库、SSE 推送与 LLM 上下文过滤通过')

  // --------------------------------------------------------------------------
  // 5. 回归：分页截取取最新 N 条正序返回、senderKind/senderName 规范化、callerSessionId 派活来源与子会话一致性
  // --------------------------------------------------------------------------
  const g5 = createBotGroup({
    name: '分页与发送人回归群',
    memberBotIds: [botA, botB],
    defaultBotId: botA,
    sessionId: 'sess-p0-g5',
  })

  // 5a. 写入 12 条消息，以 limit=5 读取，应返回最新 5 条且按 id 升序
  const insertedIds = []
  for (let i = 1; i <= 12; i += 1) {
    const m = insertBotGroupMessage({
      groupId: g5.id,
      senderKind: i % 2 === 1 ? 'user' : 'bot',
      senderId: i % 2 === 1 ? 'owner' : botA,
      senderName: i % 2 === 1 ? '' : experts[0].name,
      content: `分页测试消息 #${i}`,
    })
    insertedIds.push(m.id)
    if (i % 2 === 1) {
      assert.equal(m.senderKind, 'owner', 'senderKind="user" 应规范化为 "owner"')
      assert.equal(m.senderName, '我', 'owner 空 senderName 应兜底为 "我"')
    }
  }
  const paged5 = listBotGroupMessages(g5.id, { limit: 5 })
  assert.equal(paged5.length, 5, 'limit=5 应返回 5 条')
  assert.deepEqual(
    paged5.map((m) => m.id),
    insertedIds.slice(-5),
    '超过 limit 时应取最新 5 条并按 id 升序返回（不得截断最新消息）',
  )
  assert.equal(paged5[0].content, '分页测试消息 #8')
  assert.equal(paged5[4].content, '分页测试消息 #12')

  // 5b. delegateToBot 仅传 callerSessionId（不传 fromBotId / callChain）时，dispatch 活动条应解析出真实发起 Bot 名称
  const g5DispatchRes = await delegateToBot({
    botId: botB,
    task: '回归验证 callerSessionId 派活来源',
    callerSessionId: `group:${g5.id}:bot:${botA}`,
    runTurn: async () => ({ output: '已完成 callerSessionId 派活回归' }),
  })
  assert.equal(g5DispatchRes.ok, true)
  const g5All = listBotGroupMessages(g5.id, { limit: 50 })
  const g5Dispatch = g5All.find((m) => m.metadata?.eventKind === 'dispatch')
  assert.ok(g5Dispatch, '应落库 dispatch 活动条')
  assert.equal(g5Dispatch.metadata?.fromBotId, botA, '应从 callerSessionId 解析出 fromBotId')
  assert.equal(g5Dispatch.metadata?.fromBotName, experts[0].name, '应解析出群主 displayName 而非「系统」')
  assert.ok(g5Dispatch.content.startsWith(`${experts[0].name} 派活给`), 'dispatch 文案应以群主名开头')

  // 5c. 群聊子会话 listBotSessionMessages 应保留 senderKind/senderId 及活动条 metadata（eventKind 等）
  const subSession = listBotSessionMessages(botA, `group:${g5.id}:bot:${botA}`, { limit: 5 })
  assert.equal(subSession.kind, 'group')
  assert.equal(subSession.messages.length, 5)
  const subDispatch = subSession.messages.find((m) => m.metadata?.eventKind === 'dispatch')
  assert.ok(subDispatch, '群聊子会话应保留 dispatch 活动条的 metadata.eventKind')
  assert.equal(subDispatch.senderKind, 'system')
  assert.equal(subDispatch.senderId, 'system')
  assert.equal(subDispatch.metadata.fromBotId, botA)
  console.log('  [PASS] 5. 分页最新截取、senderKind 规范化、callerSessionId 派活来源与子会话一致性通过')

  // --------------------------------------------------------------------------
  // 6. NO_REPLY 静默协议：不落库 + 不触发后续接力 + 推送 group.bot_silent
  // --------------------------------------------------------------------------
  const g6 = createBotGroup({
    name: 'NO_REPLY 静默测试群',
    memberBotIds: [botA, botB],
    defaultBotId: botA,
    sessionId: 'sess-p0-silent',
  })
  busEvents.length = 0
  let silentPromptContext = ''
  const silentRes = await sendBotGroupMessage({
    groupId: g6.id,
    content: '好的收到，先这样吧',
    runTurn: async ({ context }) => {
      silentPromptContext = context
      return { output: '  NO_REPLY \n' }
    },
  })
  assert.equal(silentRes.ok, true)
  assert.equal(silentRes.replies.length, 0, 'NO_REPLY 不应计入 replies')
  assert.ok(silentPromptContext.includes('NO_REPLY'), '系统提示词应包含 NO_REPLY 静默说明')
  const g6Msgs = listBotGroupMessages(g6.id, { limit: 20 })
  assert.equal(g6Msgs.length, 1, '仅应落库用户消息，不应落库 NO_REPLY 气泡')
  assert.equal(g6Msgs[0].senderKind, 'owner')
  const silentEv = busEvents.find((e) => e.eventType === 'group.bot_silent' && e.payload?.groupId === g6.id)
  assert.ok(silentEv, '应推送 group.bot_silent SSE 事件')
  assert.equal(silentEv.payload.botId, botA)
  assert.ok(silentEv.payload.turnId, 'group.bot_silent 应包含 turnId')
  console.log('  [PASS] 6. NO_REPLY 静默协议：不落库 + 推送 group.bot_silent 通过')

  // --------------------------------------------------------------------------
  // 7. 失败消息一键原地重试（retryBotGroupMessage + HTTP POST .../retry 校验）
  // --------------------------------------------------------------------------
  const g7 = createBotGroup({
    name: '失败消息原地重试测试群',
    memberBotIds: [botA, botB],
    defaultBotId: botA,
    sessionId: 'sess-p0-retry',
  })
  busEvents.length = 0
  const failSendRes = await sendBotGroupMessage({
    groupId: g7.id,
    content: '请执行可能失败的任务',
    modelOverride: 'test-model-v1',
    runTurn: async () => {
      throw new Error('模拟上游 503 超时')
    },
  })
  assert.equal(failSendRes.ok, true)
  assert.equal(failSendRes.replies.length, 1)
  const failedMsg = failSendRes.replies[0]
  assert.equal(failedMsg.metadata?.failed, true, '失败消息应标记 failed: true')
  assert.equal(failedMsg.metadata?.retryTargetBotId, botA)
  assert.equal(failedMsg.metadata?.retryPrompt, '请执行可能失败的任务')
  assert.equal(failedMsg.metadata?.triggerMessageId, failSendRes.message.id)
  assert.equal(failedMsg.metadata?.modelOverride, 'test-model-v1')

  // 7a. HTTP 404 / 400 校验
  const retry404Group = await fetch(`${appBaseUrl}/api/bots/groups/nonexistent-group/messages/${failedMsg.id}/retry`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({}),
  })
  assert.equal(retry404Group.status, 404)
  const retry404Msg = await fetch(`${appBaseUrl}/api/bots/groups/${encodeURIComponent(g7.id)}/messages/999999/retry`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({}),
  })
  assert.equal(retry404Msg.status, 404)
  const retry400Owner = await fetch(`${appBaseUrl}/api/bots/groups/${encodeURIComponent(g7.id)}/messages/${failSendRes.message.id}/retry`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({}),
  })
  assert.equal(retry400Owner.status, 400)

  // 7b. 再次失败：原地更新错误信息并保持 failed: true + 推送 group.message_updated
  busEvents.length = 0
  const retryFailAgain = await retryBotGroupMessage({
    groupId: g7.id,
    messageId: failedMsg.id,
    runTurn: async () => {
      throw new Error('第二次仍超时')
    },
  })
  assert.equal(retryFailAgain.ok, false)
  assert.equal(retryFailAgain.message.id, failedMsg.id, '再次失败应原地更新同一 messageId')
  assert.equal(retryFailAgain.message.metadata?.failed, true)
  assert.ok(retryFailAgain.message.content.includes('第二次仍超时'))
  assert.ok(
    busEvents.some((e) => e.eventType === 'group.message_updated' && e.payload?.message?.id === failedMsg.id),
    '再次失败应推送 group.message_updated',
  )

  // 7c. 重试成功：原地更新 content、清除 failed、写入 reasoning/toolCalls/retriedAt + 推送 group.message_updated
  busEvents.length = 0
  const retrySuccess = await retryBotGroupMessage({
    groupId: g7.id,
    messageId: failedMsg.id,
    modelOverride: 'test-model-v2',
    dshBaseUrl,
  })
  assert.equal(retrySuccess.ok, true, '原地重试应成功')
  assert.equal(retrySuccess.message.id, failedMsg.id, '应原地更新同一 messageId')
  assert.equal(retrySuccess.message.content, '流式回复完成。')
  assert.equal(retrySuccess.message.metadata?.failed, undefined, '成功后应清除 failed')
  assert.ok(retrySuccess.message.metadata?.retriedAt, '应记录 retriedAt')
  assert.equal(retrySuccess.message.metadata?.reasoning, '先分析需求，再调用检索工具。')
  assert.equal(retrySuccess.message.metadata?.toolCalls?.length, 1)
  assert.equal(retrySuccess.message.metadata?.modelOverride, 'test-model-v2')
  const g7MsgsAfterRetry = listBotGroupMessages(g7.id, { limit: 20 })
  assert.equal(g7MsgsAfterRetry.length, 2, '原地重试不应新增消息行')
  assert.equal(g7MsgsAfterRetry[1].content, '流式回复完成。')
  assert.ok(
    busEvents.some(
      (e) =>
        e.eventType === 'group.message_updated' &&
        e.payload?.groupId === g7.id &&
        e.payload?.message?.id === failedMsg.id &&
        e.payload?.message?.content === '流式回复完成。',
    ),
    '重试成功应推送 group.message_updated',
  )
  console.log('  [PASS] 7. 失败消息一键原地重试（404/400 校验 + 再次失败 + 原地成功更新 + SSE）通过')

  // --------------------------------------------------------------------------
  // 8. 引用回复（replyToMessageId 持久化 + replyToPreview + LLM 上下文注入）
  // --------------------------------------------------------------------------
  const g8 = createBotGroup({
    name: '引用回复测试群',
    memberBotIds: [botA, botB],
    defaultBotId: botA,
    sessionId: 'sess-p0-reply',
  })
  const origLongText = '这是被引用的原始消息内容，用于验证超过一百二十字时的截断逻辑。'.repeat(5)
  const origMsg = insertBotGroupMessage({
    groupId: g8.id,
    senderKind: 'bot',
    senderId: botB,
    senderName: experts[1].name,
    content: origLongText,
  })
  busEvents.length = 0
  let replyContextCaptured = ''
  const replySendRes = await sendBotGroupMessage({
    groupId: g8.id,
    content: '针对上面这条，请补充具体步骤',
    replyToMessageId: origMsg.id,
    runTurn: async ({ context }) => {
      replyContextCaptured = context
      return { output: '已按引用内容补充步骤。' }
    },
  })
  assert.equal(replySendRes.ok, true)
  assert.equal(replySendRes.message.replyToMessageId, origMsg.id, '发消息返回应含 replyToMessageId')
  assert.ok(replySendRes.message.replyToPreview, '发消息返回应含 replyToPreview')
  assert.equal(replySendRes.message.replyToPreview.id, origMsg.id)
  assert.equal(replySendRes.message.replyToPreview.senderName, experts[1].name)
  assert.equal(replySendRes.message.replyToPreview.snippet.length, 120, 'snippet 应截取前 120 字')
  assert.ok(
    busEvents.some(
      (e) =>
        e.eventType === 'group.message' &&
        e.payload?.message?.id === replySendRes.message.id &&
        e.payload?.message?.replyToPreview?.id === origMsg.id,
    ),
    'SSE group.message 应附带 replyToPreview',
  )
  const g8Msgs = listBotGroupMessages(g8.id, { limit: 20 })
  const listedReplyMsg = g8Msgs.find((m) => m.id === replySendRes.message.id)
  assert.equal(listedReplyMsg?.replyToMessageId, origMsg.id)
  assert.equal(listedReplyMsg?.replyToPreview?.id, origMsg.id)
  assert.equal(listedReplyMsg?.replyToPreview?.senderName, experts[1].name)
  assert.ok(
    replyContextCaptured.includes(`[引用 ${experts[1].name} 的消息 #${origMsg.id}: `),
    'LLM 上下文应注入引用格式 [引用 <senderName> 的消息 #<id>: <原句>]',
  )
  console.log('  [PASS] 8. 引用回复（replyToMessageId 持久化 + replyToPreview + LLM 上下文注入）通过')

  unsub()
  mockDshServer.close()
  appServer.close()
  fs.rmSync(tmpState, { recursive: true, force: true })
  console.log('=== verify-group-chat-p0.mjs 全部通过 ===')
}

run().catch((err) => {
  console.error(err)
  process.exit(1)
})
