/**
 * P1 后端核心能力端到端自测：
 * 1. Cron 防重入、时区计算与存量 bot-triggers.json 自动迁移
 * 2. Webhook HMAC-SHA256 校验与 202 Accepted 异步落盘执行
 * 3. Wait + Deadline 一次性条件等待（事件到达 / 超时唤醒 / 原子防重）
 * 4. 工作区隔离（sandbox_dir 与 git_worktree 创建/清理）
 * 5. DAG 并发信号量限流（maxConcurrency）与单节点超时熔断（nodeTimeoutMs）
 * 6. 分层记忆（存量 memory.md 迁移、8KB 索引、主题详情、归档日志、检索与单条精准遗忘）
 * 7. 多 Bot 群聊（@Bot 路由、接力发言与群消息一键转 Item）
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-bot-p1-core-'))
process.env.SB_STATE_ROOT = tmpRoot

// 预埋存量 bot-triggers.json 验证自动迁移
const dshDir = path.join(tmpRoot, 'dsh')
fs.mkdirSync(dshDir, { recursive: true })
fs.writeFileSync(
  path.join(dshDir, 'bot-triggers.json'),
  JSON.stringify([
    {
      id: 'legacy-cron',
      botId: 'writer-bot',
      name: '存量定时任务',
      kind: 'cron',
      schedule: '0 9 * * *',
      prompt: '检查存量迁移',
      enabled: true,
    },
  ]),
  'utf8',
)

const { saveCustomExperts } = await import('./server/experts.mjs')
const { closeBotDb, getBotItem, getBotJobRow } = await import('./server/bot-db.mjs')
const { publishBotEvent, subscribeBotEvents } = await import('./server/bot-event-bus.mjs')
const { resolveMemoryTargetBotId } = await import('./server/studio-tool-bridge.mjs')
const {
  deleteBotTrigger,
  getBotTrigger,
  listBotTriggerRuns,
  listBotTriggers,
  setBotTriggerEnabled,
  upsertBotTrigger,
} = await import('./server/bot-triggers.mjs')
const {
  computeNextCronRun,
  executeCronTrigger,
  handleBotWebhook,
  processWaitEvent,
  signWebhookPayload,
  tickBotScheduler,
  verifyWebhookSignature,
} = await import('./server/bot-scheduler.mjs')
const { cleanupBotWorkspace, createBotWorkspace } = await import('./server/bot-workspace.mjs')
const { runBotDag } = await import('./server/bot-orchestrator.mjs')
const {
  MAX_CORE_MEMORY_BYTES,
  appendBotJournal,
  appendBotMemory,
  clearBotMemory,
  forgetBotMemory,
  getBotMemoryOverview,
  readBotMemory,
  readBotMemoryTopic,
  searchBotMemory,
  writeBotMemory,
  writeBotMemoryTopic,
} = await import('./server/bot-memory.mjs')
const {
  createBotGroup,
  listBotGroupMessages,
  promoteGroupMessageToItem,
  sendBotGroupMessage,
} = await import('./server/bot-group-chat.mjs')

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

try {
  saveCustomExperts([
    {
      id: 'writer-bot',
      name: '编剧Bot',
      description: '写剧本大纲',
      soul: '你是编剧 Bot',
      skillIds: ['*'],
      toolIds: [],
    },
    {
      id: 'director-bot',
      name: '导演Bot',
      description: '拆解分镜',
      soul: '你是导演 Bot',
      skillIds: ['*'],
      toolIds: [],
    },
    {
      id: 'qa-bot',
      name: '质检Bot',
      description: '质量审核',
      soul: '你是质检 Bot',
      skillIds: ['*'],
      toolIds: [],
    },
  ])

  // =========================================================================
  // 1. 存量 bot-triggers.json 自动迁移 + Cron 时区与防重入
  // =========================================================================
  const migratedTriggers = listBotTriggers()
  assert.ok(migratedTriggers.some((t) => t.id === 'legacy-cron'), '存量 bot-triggers.json 应自动迁移')
  assert.equal(fs.existsSync(path.join(dshDir, 'bot-triggers.json.bak')), true, '应保留 .bak 备份')

  const nextUtc = computeNextCronRun('30 9 * * *', {
    fromDate: new Date('2026-12-15T00:00:00.000Z'),
    timezone: 'Asia/Shanghai',
  })
  assert.equal(nextUtc, '2026-12-15T01:30:00.000Z', 'Asia/Shanghai 09:30 应对应 UTC 01:30')

  upsertBotTrigger({
    id: 'cron-reentrant',
    botId: 'writer-bot',
    name: '防重入测试',
    kind: 'cron',
    schedule: '*/5 * * * *',
    prompt: '执行定时汇总',
  })
  const cronTrig = getBotTrigger('cron-reentrant')
  const firstRunPromise = executeCronTrigger(cronTrig, {
    runTurn: async () => {
      await sleep(120)
      return { output: '第一次执行完成' }
    },
  })
  await sleep(20)
  const secondRun = await executeCronTrigger(cronTrig, {
    runTurn: async () => ({ output: '不应执行' }),
  })
  assert.equal(secondRun.skipped, true, '并发重入应被跳过')
  assert.equal(secondRun.reason, 'reentrant')
  const firstRun = await firstRunPromise
  assert.equal(firstRun.ok, true)
  assert.ok(listBotTriggerRuns('cron-reentrant').length >= 2, '运行日志应记录执行与跳过')

  // 启停切换
  const disabled = setBotTriggerEnabled('cron-reentrant', false)
  assert.equal(disabled.enabled, false)
  deleteBotTrigger('cron-reentrant')

  // =========================================================================
  // 2. Webhook HMAC-SHA256 校验 + 202 Accepted 异步落盘
  // =========================================================================
  const secret = 'whsec_test_secret_123'
  upsertBotTrigger({
    id: 'wh-github',
    botId: 'director-bot',
    name: 'GitHub Webhook',
    kind: 'webhook',
    webhookSecret: secret,
    prompt: '处理 Webhook 推送',
  })
  const rawPayload = JSON.stringify({ event: 'push', commit: 'abc123' })
  const validSig = signWebhookPayload(secret, rawPayload)
  assert.equal(verifyWebhookSignature(secret, rawPayload, validSig), true)
  assert.equal(verifyWebhookSignature(secret, rawPayload, 'sha256=deadbeef'), false)

  const badRes = handleBotWebhook({
    triggerId: 'wh-github',
    rawBody: rawPayload,
    signature: 'sha256=invalid',
  })
  assert.equal(badRes.ok, false)
  assert.equal(badRes.statusCode, 401)

  const okRes = handleBotWebhook({
    triggerId: 'wh-github',
    rawBody: rawPayload,
    signature: validSig,
    headers: { 'x-event-type': 'push' },
    runTurn: async ({ context }) => ({ output: `Webhook 已处理: ${context.includes('abc123')}` }),
  })
  assert.equal(okRes.ok, true)
  assert.equal(okRes.statusCode, 202)
  assert.ok(okRes.jobId)
  await sleep(60)
  const whJob = getBotJobRow(okRes.jobId)
  assert.equal(whJob.status, 'done')
  assert.match(whJob.result.card.output, /Webhook 已处理: true/)

  // =========================================================================
  // 3. Wait + Deadline 一次性条件等待
  // =========================================================================
  // 3a. 事件到达唤醒
  upsertBotTrigger({
    id: 'wait-event',
    botId: 'qa-bot',
    name: '等待上游完成',
    kind: 'wait',
    eventFilter: 'custom.ready',
    deadlineAt: new Date(Date.now() + 60_000).toISOString(),
    prompt: '收到事件后继续',
  })
  const frame = publishBotEvent({ eventType: 'custom.ready', payload: { ok: true } })
  const firedEvent = processWaitEvent(frame, {
    runTurn: async ({ context }) => ({ output: `事件唤醒: ${context}` }),
  })
  assert.equal(firedEvent.length, 1)
  assert.equal(getBotTrigger('wait-event').enabled, false, '一次性 Wait 触发后应自动禁用')
  // 再次推送同一事件不再触发
  const firedAgain = processWaitEvent(frame, {
    runTurn: async () => ({ output: '不应再触发' }),
  })
  assert.equal(firedAgain.length, 0)

  // 3b. Deadline 超时唤醒
  upsertBotTrigger({
    id: 'wait-deadline',
    botId: 'qa-bot',
    name: '等待超时兜底',
    kind: 'wait',
    eventFilter: 'never.happens',
    deadlineAt: new Date(Date.now() - 1000).toISOString(),
    prompt: '超时兜底处理',
  })
  const tickFired = await tickBotScheduler({
    runTurn: async ({ context }) => ({ output: `超时唤醒: ${context}` }),
  })
  assert.ok(tickFired.some((r) => r.triggerId === 'wait-deadline' && r.reason.includes('超时')))
  assert.equal(getBotTrigger('wait-deadline').enabled, false)

  // =========================================================================
  // 4. 工作区隔离（sandbox_dir & git_worktree）
  // =========================================================================
  const sandbox = createBotWorkspace({ jobId: 'job-sandbox-1', mode: 'sandbox_dir' })
  assert.equal(sandbox.ok, true)
  assert.equal(fs.existsSync(sandbox.workspacePath), true)
  fs.writeFileSync(path.join(sandbox.workspacePath, 'draft.txt'), 'hello', 'utf8')
  cleanupBotWorkspace(sandbox)
  assert.equal(fs.existsSync(sandbox.workspacePath), false)

  const repoDir = path.join(tmpRoot, 'test-git-repo')
  fs.mkdirSync(repoDir, { recursive: true })
  execFileSync('git', ['init'], { cwd: repoDir, stdio: 'ignore' })
  execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: repoDir, stdio: 'ignore' })
  execFileSync('git', ['config', 'user.name', 'Test'], { cwd: repoDir, stdio: 'ignore' })
  fs.writeFileSync(path.join(repoDir, 'README.md'), '# test\n', 'utf8')
  execFileSync('git', ['add', '.'], { cwd: repoDir, stdio: 'ignore' })
  execFileSync('git', ['commit', '-m', 'init'], { cwd: repoDir, stdio: 'ignore' })

  const wt = createBotWorkspace({ jobId: 'job-wt-1', mode: 'git_worktree', repoDir })
  assert.equal(wt.ok, true)
  assert.equal(wt.mode, 'git_worktree')
  assert.equal(fs.existsSync(path.join(wt.workspacePath, 'README.md')), true)
  cleanupBotWorkspace(wt, { deleteBranch: true })
  assert.equal(fs.existsSync(wt.workspacePath), false)

  // =========================================================================
  // 5. DAG 并发信号量限流 + 单节点超时熔断
  // =========================================================================
  let activeCount = 0
  let peakConcurrency = 0
  const dagConc = await runBotDag({
    maxConcurrency: 2,
    tasks: [
      { id: 'n1', botId: 'writer-bot', task: 't1' },
      { id: 'n2', botId: 'writer-bot', task: 't2' },
      { id: 'n3', botId: 'writer-bot', task: 't3' },
      { id: 'n4', botId: 'writer-bot', task: 't4' },
      { id: 'n5', botId: 'writer-bot', task: 't5' },
    ],
    runTurn: async ({ task }) => {
      activeCount += 1
      peakConcurrency = Math.max(peakConcurrency, activeCount)
      await sleep(40)
      activeCount -= 1
      return { output: `done:${task}` }
    },
  })
  assert.equal(dagConc.ok, true)
  assert.ok(peakConcurrency <= 2, `峰值并发 ${peakConcurrency} 不应超过 maxConcurrency=2`)

  const dagTimeout = await runBotDag({
    nodeTimeoutMs: 60,
    tasks: [
      { id: 'slow', botId: 'writer-bot', task: '慢任务' },
      { id: 'downstream', botId: 'director-bot', task: '下游任务', dependsOn: ['slow'] },
    ],
    runTurn: async ({ task }) => {
      if (task === '慢任务') {
        await sleep(300)
        return { output: 'late' }
      }
      return { output: 'ok' }
    },
  })
  assert.equal(dagTimeout.ok, false)
  assert.equal(dagTimeout.results.slow.timedOut, true)
  assert.equal(dagTimeout.results.downstream.skipped, true)

  // =========================================================================
  // 6. 分层记忆架构（迁移、8KB 上限、主题、归档、检索与精准遗忘）
  // =========================================================================
  // 预埋存量 memory.md
  const legacyDir = path.join(tmpRoot, 'dsh', 'experts', 'writer-bot')
  fs.mkdirSync(legacyDir, { recursive: true })
  fs.writeFileSync(path.join(legacyDir, 'memory.md'), '- [2026-12-01] (legacy) 存量偏好霓虹色调\n', 'utf8')

  const migratedMem = readBotMemory('writer-bot')
  assert.match(migratedMem, /存量偏好霓虹色调/)
  assert.equal(fs.existsSync(path.join(legacyDir, 'MEMORY.md')), true)

  appendBotMemory('writer-bot', '主角设定为赛博剑客', { tag: 'character' })
  appendBotMemory('writer-bot', '禁止出现现代广告牌', { tag: 'rule' })
  writeBotMemoryTopic('writer-bot', 'worldview', '- 2099 年新上海浮空城设定\n')
  appendBotJournal('writer-bot', 'Item #101 复盘：分镜节奏紧凑效果好', { month: '2026-12', tag: 'retro' })

  const searchRes = searchBotMemory('writer-bot', '浮空城')
  assert.equal(searchRes.hits.length, 1)
  assert.equal(searchRes.hits[0].layer, 'topic')

  const journalSearch = searchBotMemory('writer-bot', '复盘')
  assert.equal(journalSearch.hits.length, 1)
  assert.equal(journalSearch.hits[0].layer, 'journal')

  const forgot = forgetBotMemory('writer-bot', '现代广告牌')
  assert.equal(forgot.removedCount, 1)
  assert.doesNotMatch(readBotMemory('writer-bot'), /现代广告牌/)
  assert.match(readBotMemory('writer-bot'), /赛博剑客/, '其他记忆应保留')

  // 8KB 上限验证
  const bigRes = writeBotMemory('qa-bot', 'A'.repeat(10_000))
  assert.equal(bigRes.truncated, true)
  assert.ok(bigRes.bytes <= MAX_CORE_MEMORY_BYTES)

  const overview = getBotMemoryOverview('writer-bot')
  assert.deepEqual(overview.topics, ['worldview'])
  assert.ok(overview.journals.includes('2026-12'))
  assert.match(readBotMemoryTopic('writer-bot', 'worldview'), /浮空城/)
  clearBotMemory('qa-bot')

  // =========================================================================
  // 7. 多 Bot 群聊（Hub-and-Spoke：群主并发派活、禁止平级互转、自动汇总与转 Item）
  // =========================================================================
  const group = createBotGroup({
    name: '漫剧创作群',
    memberBotIds: ['writer-bot', 'director-bot', 'qa-bot'],
    defaultBotId: 'writer-bot',
    sessionId: 'sess-group-1',
  })
  assert.equal(group.memberBotIds.length, 3)

  let writerCallCount = 0
  const chatRes = await sendBotGroupMessage({
    groupId: group.id,
    content: '@writer-bot 请写一段赛博朋克开场，并安排导演拆分镜',
    maxRelayDepth: 2,
    runTurn: async ({ bot, context }) => {
      if (bot.id === 'writer-bot') {
        writerCallCount += 1
        assert.match(context, /群主/, '群主 Prompt 应明确其群主身份与派活/汇总职责')
        if (writerCallCount === 1) {
          return { output: '开场大纲已完成，请 @director-bot 接力拆解 3 个镜头。' }
        }
        return { output: '【群主汇总】已收齐导演分镜稿，本轮开场创作完成。' }
      }
      if (bot.id === 'director-bot') {
        assert.match(context, /不要互相 @/, '干活机器人 Prompt 应引导不要互相 @ 平级成员')
        // 即使干活 Bot 回复中误写了 @qa-bot，也不应转发给 qa-bot 或刷循环告警
        return { output: '已收到大纲，拆解为 3 个赛博霓虹镜头（备注：顺便提一下 @qa-bot）。' }
      }
      return { output: '不应被唤醒' }
    },
  })
  assert.equal(chatRes.ok, true)
  assert.equal(chatRes.replies.length, 3, '应完成 群主派活 -> director-bot 交付 -> 群主统一汇总，且不转发给 qa-bot')
  assert.equal(chatRes.replies[0].senderId, 'writer-bot')
  assert.equal(chatRes.replies[1].senderId, 'director-bot')
  assert.equal(chatRes.replies[2].senderId, 'writer-bot')
  assert.match(chatRes.replies[2].content, /群主汇总/)
  assert.equal(chatRes.relayWarning, undefined, 'Hub-and-Spoke 模式下不应触发循环接力告警')

  const msgs = listBotGroupMessages(group.id)
  const dispatchMsgs = msgs.filter((m) => m.senderKind === 'system' && m.metadata?.eventKind === 'dispatch')
  assert.equal(dispatchMsgs.length, 1, '应落库 1 条 dispatch 活动条')
  assert.equal(msgs.length, 5, '应包含 1 条用户消息 + 3 条 Bot 回复 + 1 条 dispatch 活动条')
  assert.ok(
    chatRes.replies[0].id < dispatchMsgs[0].id && dispatchMsgs[0].id < chatRes.replies[1].id,
    'dispatch 活动条应严格落库在群主派活之后、干活 Bot 回复之前',
  )

  const promoted = promoteGroupMessageToItem({
    groupId: group.id,
    messageId: chatRes.replies[1].id,
    title: '第一集 3 镜头分镜稿',
    doneMeans: '完成 3 个镜头分镜脚本',
  })
  assert.equal(promoted.ok, true)
  assert.ok(promoted.item.id > 0)
  assert.equal(getBotItem(promoted.item.id).ownerBotId, 'director-bot')

  // 7b. 群主 @ 多个干活 Bot -> 同层并发执行 -> 平级 @ 不转发不告警 -> 全部完成后自动回报群主汇总
  const concurrentStarted = []
  let activeWorkers = 0
  let peakWorkers = 0
  let hubRound2Calls = 0
  const multiRes = await sendBotGroupMessage({
    groupId: group.id,
    content: '请同时拆解分镜并做质检',
    maxRelayDepth: 2,
    runTurn: async ({ bot }) => {
      if (bot.id === 'writer-bot') {
        hubRound2Calls += 1
        if (hubRound2Calls === 1) {
          return { output: '任务拆解：请 @director-bot 拆解分镜，同时请 @qa-bot 制定质检清单。' }
        }
        return { output: '【群主最终汇总】分镜与质检清单均已齐备。' }
      }
      concurrentStarted.push(bot.id)
      activeWorkers += 1
      peakWorkers = Math.max(peakWorkers, activeWorkers)
      await sleep(40)
      activeWorkers -= 1
      if (bot.id === 'director-bot') {
        return { output: '分镜已完成，顺便 @qa-bot 和 @writer-bot 看一下' }
      }
      if (bot.id === 'qa-bot') {
        return { output: '质检清单已完成，顺便 @director-bot 同步一下' }
      }
      return { output: 'ok' }
    },
  })
  assert.equal(multiRes.ok, true)
  assert.equal(peakWorkers, 2, '群主派出的多个干活 Bot 应同层并发执行')
  assert.equal(multiRes.replies.length, 4, '应为：群主派活 + 2 个干活 Bot 交付 + 群主最终汇总')
  assert.equal(multiRes.replies[0].senderId, 'writer-bot')
  assert.equal(multiRes.replies[3].senderId, 'writer-bot')
  assert.match(multiRes.replies[3].content, /群主最终汇总/)
  assert.equal(multiRes.relayWarning, undefined, '干活 Bot 平级互 @ 不应触发循环接力告警')

  // 7c. maxRelayDepth=0 禁用接力：群主不派活
  const noRelayRes = await sendBotGroupMessage({
    groupId: group.id,
    content: '单轮测试',
    maxRelayDepth: 0,
    runTurn: async ({ bot }) => {
      if (bot.id === 'writer-bot') return { output: '尝试 @director-bot 但不应触发' }
      throw new Error('maxRelayDepth=0 时不应唤醒其他 Bot')
    },
  })
  assert.equal(noRelayRes.ok, true)
  assert.equal(noRelayRes.replies.length, 1)

  // 7d. 用户直接 @ 非群主机器人：正常执行回复，不触发平级互转也不自动唤醒群主
  const directWorkerRes = await sendBotGroupMessage({
    groupId: group.id,
    content: '@director-bot 直接给我一个镜头建议',
    maxRelayDepth: 2,
    runTurn: async ({ bot }) => {
      if (bot.id === 'director-bot') return { output: '建议用低机位推镜头，顺便提一下 @qa-bot' }
      throw new Error(`用户直接 @ 非群主时不应转发唤醒 ${bot.id}`)
    },
  })
  assert.equal(directWorkerRes.ok, true)
  assert.equal(directWorkerRes.replies.length, 1)
  assert.equal(directWorkerRes.replies[0].senderId, 'director-bot')

  // =========================================================================
  // 8. 群聊/私聊/显式 botId 解析 + memory.updated SSE 广播回归
  // =========================================================================
  assert.equal(
    resolveMemoryTargetBotId('group:grp_123:bot:director-bot', '', ''),
    'director-bot',
    '群聊 sessionId (group:<gid>:bot:<bid>) 应正确解析 botId',
  )
  assert.equal(
    resolveMemoryTargetBotId('home:writer-bot:s_abc', '', ''),
    'writer-bot',
    '私聊 sessionId (home:<bid>:...) 应正确解析 botId',
  )
  assert.equal(
    resolveMemoryTargetBotId('group:grp_123:bot:director-bot', '', 'qa-bot'),
    'qa-bot',
    '显式传入 botId 应优先于 sessionId 解析',
  )

  const memoryEvents = []
  const unsubMem = subscribeBotEvents((frame) => memoryEvents.push(frame), {
    eventTypes: ['memory.updated'],
  })
  try {
    appendBotMemory('qa-bot', 'SSE 测试核心记忆')
    writeBotMemoryTopic('qa-bot', 'sse-topic', '- [2026-12-17] SSE 主题记忆\n')
    forgetBotMemory('qa-bot', 'SSE 测试核心记忆')
    clearBotMemory('qa-bot', { includeTopics: true })
  } finally {
    unsubMem()
  }
  const qaMemActions = memoryEvents
    .filter((e) => e.payload?.botId === 'qa-bot')
    .map((e) => ({ action: e.payload?.action, topic: e.payload?.topic }))
  assert.ok(qaMemActions.some((a) => a.action === 'append'), 'appendBotMemory 应广播 memory.updated(append)')
  assert.ok(
    qaMemActions.some((a) => a.action === 'writeTopic' && a.topic === 'sse-topic'),
    'writeBotMemoryTopic 应广播 memory.updated(writeTopic, topic)',
  )
  assert.ok(qaMemActions.some((a) => a.action === 'forget'), 'forgetBotMemory 应广播 memory.updated(forget)')
  assert.ok(qaMemActions.some((a) => a.action === 'clear'), 'clearBotMemory 应广播 memory.updated(clear)')

  console.log('verify-bot-p1-core: ALL PASSED')
} finally {
  closeBotDb()
  fs.rmSync(tmpRoot, { recursive: true, force: true })
}
