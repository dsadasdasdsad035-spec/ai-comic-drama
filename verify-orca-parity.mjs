import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-orca-parity-'))
process.env.SB_STATE_ROOT = tmpRoot

const { saveCustomExperts } = await import('./server/experts.mjs')
const { appendBotMemory, readBotMemory, clearBotMemory } = await import('./server/bot-memory.mjs')
const { delegateToBot, replyToDelegatedTask, runBotDag } = await import('./server/bot-orchestrator.mjs')
const { upsertBotTrigger, runBotTriggerNow, listBotTriggers } = await import('./server/bot-triggers.mjs')

try {
  saveCustomExperts([
    {
      id: 'writer-bot',
      name: '编剧 Bot',
      description: '写剧本',
      soul: '你是编剧 Bot',
      skillIds: ['*'],
      toolIds: [],
    },
    {
      id: 'director-bot',
      name: '导演 Bot',
      description: '拆分镜',
      soul: '你是导演 Bot',
      skillIds: ['*'],
      toolIds: [],
    },
  ])

  // 1. Per-Bot Memory Journal
  appendBotMemory('writer-bot', '偏好国漫赛博朋克画风', { tag: 'style' })
  assert.match(readBotMemory('writer-bot'), /国漫赛博朋克画风/)
  assert.equal(readBotMemory('director-bot'), '')

  // 2. Sub-Bot ask/reply
  let turnCount = 0
  const askRes = await delegateToBot({
    botId: 'writer-bot',
    task: '写第一集开场',
    runTurn: async ({ context }) => {
      turnCount += 1
      if (turnCount === 1) return { needsInput: true, question: '请问主角年龄是多少？' }
      return { output: `收到补充后完成开场：${context}` }
    },
  })
  assert.equal(askRes.ok, true)
  assert.equal(askRes.status, 'needs_input')
  assert.ok(askRes.taskId)

  const resumed = await replyToDelegatedTask({ taskId: askRes.taskId, reply: '主角 18 岁' })
  assert.equal(resumed.ok, true)
  assert.match(resumed.card.output, /主角 18 岁/)

  // 3. Task DAG (parallel upstream -> downstream)
  const dagRes = await runBotDag({
    tasks: [
      { id: 'script', botId: 'writer-bot', task: '写大纲' },
      { id: 'shots', botId: 'director-bot', task: '按大纲拆镜', dependsOn: ['script'] },
    ],
    runTurn: async ({ bot, task, context }) => ({
      output: `${bot.id}:${task}${context ? `|from=${context.includes('writer-bot:写大纲')}` : ''}`,
    }),
  })
  assert.equal(dagRes.ok, true)
  assert.match(dagRes.results.shots.card.output, /from=true/)

  // DAG cycle detection
  const cycleDag = await runBotDag({
    tasks: [
      { id: 'a', botId: 'writer-bot', task: 't1', dependsOn: ['b'] },
      { id: 'b', botId: 'director-bot', task: 't2', dependsOn: ['a'] },
    ],
  })
  assert.equal(cycleDag.ok, false)
  assert.match(cycleDag.error, /循环依赖/)

  // 4. Bot Triggers / Requests
  upsertBotTrigger({
    id: 'daily-digest',
    botId: 'writer-bot',
    name: '每日灵感日报',
    kind: 'cron',
    schedule: '0 9 * * *',
    prompt: '总结今日热点',
  })
  const trigRun = await runBotTriggerNow('daily-digest', {
    runTurn: async ({ task }) => ({ output: `已执行：${task}` }),
  })
  assert.equal(trigRun.ok, true)
  assert.equal(listBotTriggers()[0].lastStatus, 'done')

  clearBotMemory('writer-bot')
  assert.equal(readBotMemory('writer-bot'), '')

  console.log('verify-orca-parity: ALL PASSED')
} finally {
  fs.rmSync(tmpRoot, { recursive: true, force: true })
}
