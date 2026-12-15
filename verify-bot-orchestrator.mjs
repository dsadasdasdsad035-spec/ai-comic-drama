import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-bot-orch-'))
process.env.SB_STATE_ROOT = tmpRoot

const { saveCustomExperts } = await import('./server/experts.mjs')
const { delegateToBot } = await import('./server/bot-orchestrator.mjs')

try {
  saveCustomExperts([
    {
      id: 'sub-director',
      name: '分镜子 Bot',
      description: '专精分镜',
      soul: '你是分镜子 Bot',
      skillIds: ['*'],
      toolIds: ['read_project_context'],
      modelId: 'deepseek-reasoner',
      defaultKbId: 'kb-shots',
      mcpServerIds: ['s1'],
    },
  ])

  // 1. Successful delegation
  const okRes = await delegateToBot({
    botId: 'sub-director',
    task: '拆解第三集开场三镜',
    runTurn: async ({ bot, task }) => ({
      output: `已按 ${bot.modelId} 完成：${task}`,
      modelUsed: bot.modelId,
    }),
  })
  assert.equal(okRes.ok, true)
  assert.match(okRes.summary, /分镜子 Bot/)
  assert.equal(okRes.card.kind, 'bot-delegation')
  assert.equal(okRes.card.modelId, 'deepseek-reasoner')
  assert.equal(okRes.card.status, 'done')

  // 2. Depth limit protection
  const depthErr = await delegateToBot({
    botId: 'sub-director',
    task: '递归测试',
    depth: 2,
    maxDepth: 2,
  })
  assert.equal(depthErr.ok, false)
  assert.match(depthErr.error, /最大委派深度/)

  // 3. Cycle detection
  const cycleErr = await delegateToBot({
    botId: 'sub-director',
    task: '循环测试',
    callChain: ['main-bot', 'sub-director'],
  })
  assert.equal(cycleErr.ok, false)
  assert.match(cycleErr.error, /循环委派/)

  // 4. Failure never fakes success
  const failRes = await delegateToBot({
    botId: 'sub-director',
    task: '模拟余额不足',
    runTurn: async () => {
      throw new Error('余额不足')
    },
  })
  assert.equal(failRes.ok, false)
  assert.equal(failRes.retryable, true)
  assert.equal(failRes.card.status, 'failed')
  assert.match(failRes.error, /余额不足/)

  console.log('verify-bot-orchestrator: ALL PASSED')
} finally {
  fs.rmSync(tmpRoot, { recursive: true, force: true })
}
