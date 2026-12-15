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
  delegateToBot,
  replyToDelegatedTask,
  startBotJob,
  getBotJob,
  retryBotJob,
} = await import('./server/bot-orchestrator.mjs')

function makeSseResponse(chunks) {
  const encoder = new TextEncoder()
  const stream = new ReadableStream({
    start(controller) {
      for (const c of chunks) {
        controller.enqueue(encoder.encode(`data: ${JSON.stringify(c)}\n\n`))
      }
      controller.enqueue(encoder.encode('data: [DONE]\n\n'))
      controller.close()
    },
  })
  return new Response(stream, {
    status: 200,
    headers: { 'Content-Type': 'text/event-stream' },
  })
}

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
  // 1. 多轮 Tool-Calling + 白名单校验 + 流式 delta 广播 + 上下文压缩
  // ========================================================================
  const deltas = []
  const unsubDelta = subscribeBotEvents(
    (frame) => {
      if (frame.eventType === 'job.step.delta') deltas.push(frame.payload.delta)
    },
    { sessionId: 'sess-loop' },
  )

  let callStep = 0
  let capturedToolMessages = []
  const mockFetchLoop = async (_url, init) => {
    callStep += 1
    const body = JSON.parse(init.body)
    if (callStep === 1) {
      // 第 1 轮：同时调用白名单内工具 search_lore 和越权工具 forbidden_tool
      return makeSseResponse([
        {
          model: 'mock-llm',
          choices: [
            {
              index: 0,
              delta: {
                tool_calls: [
                  { index: 0, id: 'call_ok', function: { name: 'search_lore', arguments: '{"q":"赛博长安"}' } },
                  { index: 1, id: 'call_deny', function: { name: 'forbidden_tool', arguments: '{}' } },
                ],
              },
              finish_reason: 'tool_calls',
            },
          ],
        },
      ])
    }
    capturedToolMessages = body.messages.filter((m) => m.role === 'tool')
    // 第 2 轮：流式输出最终答案
    return makeSseResponse([
      { model: 'mock-llm', choices: [{ index: 0, delta: { content: '第一集大纲：' } }] },
      { model: 'mock-llm', choices: [{ index: 0, delta: { content: '赛博长安夜雨。' }, finish_reason: 'stop' }] },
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
    toolExecutor: async ({ name, args }) => ({ ok: true, hit: `${name}:${args.q}` }),
    fetchImpl: mockFetchLoop,
  })
  unsubDelta()

  assert.equal(loopRes.ok, true)
  assert.equal(loopRes.card.output, '第一集大纲：赛博长安夜雨。')
  assert.equal(loopRes.card.steps, 2)
  assert.deepEqual(deltas, ['第一集大纲：', '赛博长安夜雨。'])
  assert.equal(capturedToolMessages.length, 2)
  assert.match(capturedToolMessages[0].content, /search_lore:赛博长安/)
  assert.match(capturedToolMessages[1].content, /权限拒绝/)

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
  const mockFetchAsk = async (_url, init) => {
    askPhase += 1
    const body = JSON.parse(init.body)
    if (askPhase === 1) {
      return makeSseResponse([
        {
          model: 'mock-llm',
          choices: [
            {
              index: 0,
              delta: {
                tool_calls: [
                  {
                    index: 0,
                    id: 'call_ask_1',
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
              finish_reason: 'tool_calls',
            },
          ],
        },
      ])
    }
    // 续跑时应包含恢复的 ask_owner tool 回复消息
    const toolReply = body.messages.find((m) => m.role === 'tool' && m.name === 'ask_owner')
    assert.ok(toolReply, '续跑消息应包含 ask_owner 的 tool 回复')
    assert.match(toolReply.content, /18岁/)
    return makeSseResponse([
      { model: 'mock-llm', choices: [{ index: 0, delta: { content: '已按 18 岁主角定稿开场！' }, finish_reason: 'stop' }] },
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

  console.log('verify-bot-p0-core: ALL PASSED')
} finally {
  closeBotDb()
  fs.rmSync(tmpRoot, { recursive: true, force: true })
}
