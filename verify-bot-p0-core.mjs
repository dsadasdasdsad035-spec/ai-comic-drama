/**
 * P0 后端核心底座自测脚本：
 * 1. 多轮 Tool-Calling 循环 + 白名单校验 + 流式 delta 广播 + 上下文压缩
 * 2. ask_owner 挂起落盘 + Item 状态联动 + 重启后回复断点续跑 + 父会话唤醒
 * 3. Item 乐观锁冲突（409 VERSION_CONFLICT）与活跃任务关闭拦截
 * 4. 服务重启孤儿任务自动恢复 + retryBotJob 一键重试
 * 5. EventBus 持久化与 Last-Event-ID 断线补发
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-bot-p0-core-'))
process.env.SB_STATE_ROOT = tmpRoot

const { saveCustomExperts } = await import('./server/experts.mjs')
const {
  closeBotDb,
  createBotItem,
  getBotItem,
  updateBotItem,
  listBotItemComments,
  insertBotJob,
  getBotJobRow,
  recoverOrphanBotJobs,
  listBotDelegations,
  createBotGroupRow,
  listBotGroupMessageRows,
} = await import('./server/bot-db.mjs')
const {
  onParentSessionWakeup,
  drainParentSessionWakeups,
  replayBotEvents,
  subscribeBotEvents,
  formatSseFrame,
} = await import('./server/bot-event-bus.mjs')
const { compactMessagesIfNeeded } = await import('./server/bot-agent-loop.mjs')
const {
  setDshBotsHostResolver,
  clearDshBotsHostResolver,
} = await import('./server/dsh-bots-client.mjs')
const {
  delegateToBot,
  replyToDelegatedTask,
  startBotJob,
  getBotJob,
  retryBotJob,
} = await import('./server/bot-orchestrator.mjs')

function makeNdjsonResponse(frames) {
  const encoder = new TextEncoder()
  const stream = new ReadableStream({
    start(controller) {
      for (const f of frames) {
        controller.enqueue(encoder.encode(`${JSON.stringify(f)}\n`))
      }
      controller.close()
    },
  })
  return new Response(stream, {
    status: 200,
    headers: { 'Content-Type': 'application/x-ndjson; charset=utf-8' },
  })
}

setDshBotsHostResolver(() => ({
  baseUrl: 'http://127.0.0.1:18789',
  internalToken: 'p0-core-test-token',
}))

try {
  saveCustomExperts([
    {
      id: 'writer-bot',
      name: '编剧 Bot',
      description: '写剧本',
      soul: '你是编剧 Bot',
      skillIds: ['*'],
      toolIds: ['search_lore'],
      mcpServerIds: [],
    },
  ])

  // ========================================================================
  // 1. /internal/dsh-bots/execute 多轮 Tool-Calling + 流式 delta 广播 + 上下文压缩
  // ========================================================================
  const deltas = []
  const toolEvents = []
  const unsubDelta = subscribeBotEvents(
    (frame) => {
      if (frame.eventType === 'job.step.delta') deltas.push(frame.payload.delta)
      if (frame.eventType === 'job.tool_call' || frame.eventType === 'job.tool_result') {
        toolEvents.push(frame)
      }
    },
    { sessionId: 'sess-loop' },
  )

  let capturedExecuteBody = null
  const mockFetchLoop = async (url, init) => {
    assert.ok(String(url).endsWith('/internal/dsh-bots/execute'), `应调用 /internal/dsh-bots/execute，实际为 ${url}`)
    assert.equal(init.headers['x-studio-internal'], 'p0-core-test-token')
    capturedExecuteBody = JSON.parse(init.body)
    return makeNdjsonResponse([
      { type: 'tool_call', step: 1, callId: 'call_ok', toolCallId: 'call_ok', name: 'search_lore' },
      { type: 'tool_result', step: 1, callId: 'call_ok', name: 'search_lore', ok: true },
      { type: 'tool_call', step: 1, callId: 'call_deny', toolCallId: 'call_deny', name: 'forbidden_tool' },
      { type: 'tool_result', step: 1, callId: 'call_deny', name: 'forbidden_tool', failed: true },
      { type: 'delta', step: 2, delta: '第一集大纲：' },
      { type: 'delta', step: 2, delta: '赛博长安夜雨。' },
      {
        type: 'done',
        output: '第一集大纲：赛博长安夜雨。',
        modelUsed: 'mock-dsh-llm',
        steps: 2,
      },
    ])
  }

  const loopRes = await delegateToBot({
    botId: 'writer-bot',
    task: '写赛博长安大纲',
    sessionId: 'sess-loop',
    jobId: 'job-loop-1',
    extraTools: [
      { name: 'search_lore', description: '查设定', parameters: { type: 'object', properties: { q: { type: 'string' } } } },
    ],
    fetchImpl: mockFetchLoop,
  })
  unsubDelta()

  assert.equal(loopRes.ok, true)
  assert.equal(loopRes.card.output, '第一集大纲：赛博长安夜雨。')
  assert.equal(loopRes.card.steps, 2)
  assert.deepEqual(deltas, ['第一集大纲：', '赛博长安夜雨。'])
  assert.equal(capturedExecuteBody.botId, 'writer-bot')
  assert.equal(capturedExecuteBody.task, '写赛博长安大纲')
  assert.deepEqual(capturedExecuteBody.botConfig.toolIds, ['search_lore'])
  assert.ok(toolEvents.some((e) => e.eventType === 'job.tool_result' && e.payload.name === 'search_lore' && e.payload.ok === true))
  assert.ok(toolEvents.some((e) => e.eventType === 'job.tool_result' && e.payload.name === 'forbidden_tool' && e.payload.ok === false))

  // 上下文预算压缩校验
  const compacted = compactMessagesIfNeeded(
    [
      { role: 'system', content: 'sys' },
      { role: 'tool', content: 'A'.repeat(2000) },
      { role: 'assistant', content: 'mid' },
      { role: 'user', content: 'tail' },
    ],
    1000,
  )
  assert.match(compacted[1].content, /上下文压缩/)

  // ========================================================================
  // 2. ask_owner 断点挂起 + 持久化 + 重启后回复续跑 + Item 联动 + 父会话唤醒
  // ========================================================================
  const wakeups = []
  const unsubWakeup = onParentSessionWakeup((w) => wakeups.push(w))

  const item = createBotItem({
    title: '第一集剧本定稿',
    doneMeans: '完成角色设定与开场剧本',
    ownerBotId: 'writer-bot',
    sessionId: 'sess-ask',
  })
  assert.equal(item.version, 1)
  assert.equal(item.status, 'in_progress')

  let askPhase = 0
  const mockFetchAsk = async (url, init) => {
    assert.ok(String(url).endsWith('/internal/dsh-bots/execute'), `应调用 /internal/dsh-bots/execute，实际为 ${url}`)
    askPhase += 1
    const body = JSON.parse(init.body)
    if (askPhase === 1) {
      return makeNdjsonResponse([
        {
          type: 'needs_input',
          step: 1,
          question: '请问主角年龄设定为多少岁？',
          options: ['16岁', '18岁', '22岁'],
          recommendedIndex: 1,
          contextSummary: '开场戏需要确定主角年龄气质',
          askToolCallId: 'call_ask_1',
          messages: [
            { role: 'user', content: body.task },
            {
              role: 'assistant',
              content: '',
              tool_calls: [
                {
                  id: 'call_ask_1',
                  type: 'function',
                  function: {
                    name: 'ask_owner',
                    arguments: JSON.stringify({
                      question: '请问主角年龄设定为多少岁？',
                      options: ['16岁', '18岁', '22岁'],
                      recommendedIndex: 1,
                      contextSummary: '开场戏需要确定主角年龄气质',
                    }),
                  },
                },
              ],
            },
          ],
        },
      ])
    }
    // 续跑时应包含恢复的 ask_owner tool 回复消息
    const toolReply = body.messages.find((m) => m.role === 'tool' && m.name === 'ask_owner')
    assert.ok(toolReply, '续跑消息应包含 ask_owner 的 tool 回复')
    assert.match(toolReply.content, /18岁/)
    return makeNdjsonResponse([
      { type: 'delta', step: 2, delta: '已按 18 岁主角定稿开场！' },
      { type: 'done', output: '已按 18 岁主角定稿开场！', modelUsed: 'mock-dsh-llm', steps: 2 },
    ])
  }

  const askRes = await delegateToBot({
    botId: 'writer-bot',
    task: '写开场戏',
    itemId: item.id,
    sessionId: 'sess-ask',
    fetchImpl: mockFetchAsk,
  })
  assert.equal(askRes.ok, true)
  assert.equal(askRes.status, 'needs_input')
  assert.equal(askRes.recommendedIndex, 1)
  assert.equal(getBotItem(item.id).status, 'needs_you')
  assert.equal(listBotDelegations({ status: 'pending' }).length, 1)
  assert.ok(wakeups.some((w) => w.eventType === 'delegation.needs_input' && w.sessionId === 'sess-ask'))
  assert.ok(drainParentSessionWakeups('sess-ask').length >= 1)

  // 模拟服务重启：关闭 SQLite 连接后重新回复续跑
  closeBotDb()
  const resumed = await replyToDelegatedTask({
    taskId: askRes.taskId,
    reply: '18岁',
    fetchImpl: mockFetchAsk,
  })
  assert.equal(resumed.ok, true)
  assert.equal(resumed.card.output, '已按 18 岁主角定稿开场！')
  assert.equal(getBotItem(item.id).status, 'in_progress')
  unsubWakeup()

  // ========================================================================
  // 3. 乐观锁冲突（VERSION_CONFLICT / 409）
  // ========================================================================
  const curItem = getBotItem(item.id)
  const okUpd = updateBotItem(item.id, { title: '第一集剧本定稿 v2', expectedVersion: curItem.version })
  assert.equal(okUpd.ok, true)
  assert.equal(okUpd.item.version, curItem.version + 1)

  const conflictUpd = updateBotItem(item.id, { title: '旧版本覆盖', expectedVersion: curItem.version })
  assert.equal(conflictUpd.ok, false)
  assert.equal(conflictUpd.code, 'VERSION_CONFLICT')
  assert.equal(conflictUpd.status, 409)
  assert.equal(conflictUpd.currentVersion, curItem.version + 1)

  // HTTP 接口契约回归：PATCH /api/bots/items/:id 携带过期 expectedVersion / version 返回 409 Conflict
  const { createAppHandler } = await import('./server-build/app.mjs')
  const httpServer = http.createServer(createAppHandler({ root: process.cwd() }))
  await new Promise((resolve) => httpServer.listen(0, '127.0.0.1', resolve))
  try {
    const { port } = httpServer.address()
    const patchUrl = `http://127.0.0.1:${port}/api/bots/items/${item.id}`

    const resExpected = await fetch(patchUrl, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'HTTP expectedVersion 过期覆盖', expectedVersion: curItem.version }),
    })
    assert.equal(resExpected.status, 409)
    const bodyExpected = await resExpected.json()
    assert.equal(bodyExpected.ok, false)
    assert.equal(bodyExpected.code, 'VERSION_CONFLICT')
    assert.equal(bodyExpected.currentVersion, curItem.version + 1)

    const resVersion = await fetch(patchUrl, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'HTTP version 过期覆盖', version: curItem.version }),
    })
    assert.equal(resVersion.status, 409)
    const bodyVersion = await resVersion.json()
    assert.equal(bodyVersion.ok, false)
    assert.equal(bodyVersion.code, 'VERSION_CONFLICT')
    assert.equal(bodyVersion.currentVersion, curItem.version + 1)

    // expectedVersion 优先于 version：传当前 expectedVersion + 过期 version 应成功
    const resPriority = await fetch(patchUrl, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: '第一集剧本定稿 v3',
        expectedVersion: okUpd.item.version,
        version: curItem.version,
      }),
    })
    assert.equal(resPriority.status, 200)
    const bodyPriority = await resPriority.json()
    assert.equal(bodyPriority.ok, true)
    assert.equal(bodyPriority.item.version, okUpd.item.version + 1)
    okUpd.item = bodyPriority.item
  } finally {
    await new Promise((resolve) => httpServer.close(resolve))
  }

  // ========================================================================
  // 4. 服务重启孤儿任务自动恢复 + retryBotJob 一键重试
  // ========================================================================
  insertBotJob({
    jobId: 'bjob-orphan-1',
    itemId: item.id,
    sessionId: 'sess-orphan',
    kind: 'single',
    botId: 'writer-bot',
    task: '生成分镜表',
    status: 'running',
  })
  // 存在 running 任务时，关闭 Item（非 force）应被拦截
  const blockedDone = updateBotItem(item.id, { status: 'done', expectedVersion: okUpd.item.version })
  assert.equal(blockedDone.ok, false)
  assert.equal(blockedDone.code, 'ITEM_HAS_ACTIVE_WORK')

  // 模拟重启恢复
  closeBotDb()
  const recovered = recoverOrphanBotJobs()
  assert.equal(recovered.length, 1)
  assert.equal(recovered[0].jobId, 'bjob-orphan-1')
  assert.equal(recovered[0].status, 'failed')
  assert.match(recovered[0].error, /服务重启/)
  const comments = listBotItemComments(item.id)
  assert.ok(comments.some((c) => c.authorKind === 'system' && c.body.includes('bjob-orphan-1')))

  // 一键重试
  const retried = retryBotJob('bjob-orphan-1', {
    runTurn: async () => ({ output: '重试成功产出分镜表' }),
  })
  assert.equal(retried.ok, true)
  assert.ok(retried.jobId && retried.jobId !== 'bjob-orphan-1')
  await new Promise((r) => setTimeout(r, 50))
  const retriedJob = getBotJob(retried.jobId)
  assert.equal(retriedJob.ok, true)
  assert.equal(retriedJob.job.status, 'done')
  assert.equal(retriedJob.job.parentJobId, 'bjob-orphan-1')

  // ========================================================================
  // 5. EventBus 持久化与 Last-Event-ID 断线补发
  // ========================================================================
  const allEvents = replayBotEvents(0)
  assert.ok(allEvents.length >= 4)
  const midSeq = allEvents[1].seq
  const replayed = replayBotEvents(midSeq)
  assert.ok(replayed.length > 0)
  assert.ok(replayed.every((e) => e.seq > midSeq))
  const sseText = formatSseFrame(replayed[0])
  assert.match(sseText, /^id: \d+\nevent: .+\ndata: \{.+\}\n\n$/)

  // ========================================================================
  // 6. 群聊触发 ask_owner -> replyToDelegatedTask -> Item needs_you 立即变 in_progress 并推送 item.updated
  //    -> Bot 续跑完成回群落库并推送 group.message -> Item 变为 done
  // ========================================================================
  const group = createBotGroupRow({
    id: 'grp-p0-resume',
    name: 'P0 续跑测试群',
    memberBotIds: ['writer-bot'],
    defaultBotId: 'writer-bot',
    sessionId: 'group:grp-p0-resume',
  })
  const groupBotSessionId = `group:${group.id}:bot:writer-bot`

  let groupAskPhase = 0
  let itemStatusDuringResume = ''
  const groupEvents = []
  const unsubGroupEvents = subscribeBotEvents(
    (frame) => {
      groupEvents.push(frame)
    },
    { sessionId: group.sessionId },
  )

  const mockFetchGroupAsk = async (url, init) => {
    assert.ok(String(url).endsWith('/internal/dsh-bots/execute'))
    groupAskPhase += 1
    const body = JSON.parse(init.body)
    if (groupAskPhase === 1) {
      return makeNdjsonResponse([
        {
          type: 'needs_input',
          step: 1,
          question: '群聊分镜风格选哪一种？',
          options: ['赛博朋克', '水墨国风'],
          recommendedIndex: 0,
          contextSummary: '群聊剧本需要主人拍板风格',
          askToolCallId: 'call_group_ask_1',
          messages: [
            { role: 'user', content: body.task },
            {
              role: 'assistant',
              content: '',
              tool_calls: [
                {
                  id: 'call_group_ask_1',
                  type: 'function',
                  function: {
                    name: 'ask_owner',
                    arguments: JSON.stringify({
                      question: '群聊分镜风格选哪一种？',
                      options: ['赛博朋克', '水墨国风'],
                      recommendedIndex: 0,
                    }),
                  },
                },
              ],
            },
          ],
        },
      ])
    }
    // 续跑执行中：此时关联 Item 必须已立即切为 in_progress 且已广播 item.updated
    itemStatusDuringResume = getBotItem(groupAskRes.itemId).status
    assert.equal(itemStatusDuringResume, 'in_progress', '续跑开始前 Item 应已立即变为 in_progress')
    assert.ok(
      groupEvents.some((e) => e.eventType === 'item.updated' && e.itemId === groupAskRes.itemId && e.payload?.status === 'in_progress'),
      '续跑开始前应已推送 item.updated (in_progress) SSE',
    )
    const toolReply = body.messages.find((m) => m.role === 'tool' && m.name === 'ask_owner')
    assert.ok(toolReply && toolReply.content.includes('赛博朋克'))
    return makeNdjsonResponse([
      { type: 'delta', step: 2, delta: '已按赛博朋克风格完成群聊分镜初稿。' },
      { type: 'done', output: '已按赛博朋克风格完成群聊分镜初稿。', modelUsed: 'mock-dsh-llm', steps: 2 },
    ])
  }

  const groupAskRes = await delegateToBot({
    botId: 'writer-bot',
    task: '请给群聊生成第一集分镜',
    sessionId: groupBotSessionId,
    groupId: group.id,
    recordDelegation: false,
    fetchImpl: mockFetchGroupAsk,
  })
  assert.equal(groupAskRes.ok, true)
  assert.equal(groupAskRes.status, 'needs_input')
  assert.ok(groupAskRes.itemId != null, '群聊 ask_owner 应自动创建关联 Item')
  assert.equal(getBotItem(groupAskRes.itemId).status, 'needs_you')

  // 模拟重启后通过 delegation taskId 回复续跑
  closeBotDb()
  const groupResumed = await replyToDelegatedTask({
    taskId: groupAskRes.taskId,
    reply: '赛博朋克',
    fetchImpl: mockFetchGroupAsk,
  })
  unsubGroupEvents()

  assert.equal(groupResumed.ok, true)
  assert.equal(groupResumed.card.output, '已按赛博朋克风格完成群聊分镜初稿。')
  assert.equal(itemStatusDuringResume, 'in_progress')

  // 校验续跑回复已落库原群聊并推送 group.message SSE
  const groupMsgs = listBotGroupMessageRows(group.id)
  const resumedGroupMsg = groupMsgs.find(
    (m) => m.senderKind === 'bot' && m.senderId === 'writer-bot' && m.content.includes('已按赛博朋克风格完成群聊分镜初稿'),
  )
  assert.ok(resumedGroupMsg, '续跑回复应落库到原群聊')
  assert.equal(resumedGroupMsg.metadata?.resumedFromTaskId, groupAskRes.taskId)

  const groupMsgEvent = groupEvents.find(
    (e) => e.eventType === 'group.message' && e.payload?.groupId === group.id && e.payload?.message?.id === resumedGroupMsg.id,
  )
  assert.ok(groupMsgEvent, '应推送携带完整规范化消息对象的 group.message SSE')

  // 校验关联 Item 已推进为 done 并推送 item.updated (done) SSE
  assert.equal(getBotItem(groupAskRes.itemId).status, 'done')
  assert.ok(
    groupEvents.some((e) => e.eventType === 'item.updated' && e.itemId === groupAskRes.itemId && e.payload?.status === 'done'),
    '续跑完成后应推送 item.updated (done) SSE',
  )

  console.log('verify-bot-p0-core: ALL PASSED')
} finally {
  clearDshBotsHostResolver()
  closeBotDb()
  fs.rmSync(tmpRoot, { recursive: true, force: true })
}
