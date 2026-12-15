/**
 * Bots 全链路冒烟测试（零费用、不调用上游付费 API）。
 *
 * 覆盖：
 * 1. Bots 增删改查 & 内置模板库派生 & 内置保护
 * 2. 会话动态绑定（sessionId -> botId）与免重启生效
 * 3. 自定义 MCP Client Hub + 对话自扩展 bot_attach_mcp（含白名单与失败隔离）
 * 4. 对话自扩展 bot_attach_skill + 内置模板 autoFork 保护 + orchestration 技能检查
 * 5. Per-Bot 长期记忆（Memory Journal）读写与隔离
 * 6. 多 Bot 协作与编排（delegateToBot、深度/防循环、失败不伪造、ask/reply、runBotDag）
 * 7. Bot 触发器（cron/webhook）增删与立即执行
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-bots-smoke-'))
const tmpSkills = path.join(tmpRoot, 'skills')
process.env.SB_STATE_ROOT = tmpRoot

const {
  listBuiltinExperts,
  listAllExperts,
  getExpert,
  saveCustomExperts,
  mergeCustomExperts,
  deriveBotFromTemplate,
} = await import('./server/experts.mjs')
const { getSessionBotId, setSessionBotId } = await import('./server/bot-sessions.mjs')
const { listMcpServers, listMcpToolsForBot, callMcpTool, deleteMcpServer } = await import('./server/mcp-hub.mjs')
const { attachMcpToBot, attachSkillToBot } = await import('./server/bot-self-extend.mjs')
const { appendBotMemory, readBotMemory, clearBotMemory } = await import('./server/bot-memory.mjs')
const {
  delegateToBot,
  replyToDelegatedTask,
  runBotDag,
  startBotJob,
  getBotJob,
  listBotJobs,
  cancelBotJob,
} = await import('./server/bot-orchestrator.mjs')
const { upsertBotTrigger, listBotTriggers, runBotTriggerNow, deleteBotTrigger } = await import('./server/bot-triggers.mjs')

const mockMcp = http.createServer((req, res) => {
  let body = ''
  req.on('data', (c) => (body += c))
  req.on('end', () => {
    const rpc = JSON.parse(body || '{}')
    res.setHeader('Content-Type', 'application/json')
    if (rpc.method === 'tools/list') {
      res.end(
        JSON.stringify({
          jsonrpc: '2.0',
          id: rpc.id,
          result: { tools: [{ name: 'search_lore', description: 'Search lore', inputSchema: { type: 'object' } }] },
        }),
      )
      return
    }
    if (rpc.method === 'tools/call') {
      res.end(
        JSON.stringify({
          jsonrpc: '2.0',
          id: rpc.id,
          result: { content: [{ type: 'text', text: `lore:${rpc.params?.arguments?.q || ''}` }] },
        }),
      )
      return
    }
    res.end(JSON.stringify({ jsonrpc: '2.0', id: rpc.id, error: { code: -32601, message: 'Method not found' } }))
  })
})

let passed = 0
function step(label, fn) {
  return Promise.resolve()
    .then(fn)
    .then(() => {
      passed += 1
      console.log(`  [PASS] ${label}`)
    })
}

try {
  await new Promise((resolve) => mockMcp.listen(0, '127.0.0.1', resolve))
  const mcpPort = mockMcp.address().port
  const mcpUrl = `http://127.0.0.1:${mcpPort}/mcp`

  console.log('Running Bots E2E Smoke Suite...')

  // 1. Bots CRUD & 模板派生
  const builtins = listBuiltinExperts()
  assert.ok(builtins.length > 0, '仓库应至少包含 1 个内置模板')
  const tpl = builtins[0]

  await step('1.1 从内置模板库派生自定义 Bot 并新增保存', () => {
    const draft = deriveBotFromTemplate(tpl.id, { id: 'smoke-writer', name: '冒烟编剧 Bot' })
    assert.equal(draft.templateId, tpl.id)
    assert.equal(draft.source, 'custom')
    saveCustomExperts([
      {
        ...draft,
        modelId: 'deepseek-chat',
        defaultKbId: 'kb-smoke',
        mcpServerIds: [],
        skillIds: ['orchestration'],
        toolIds: ['list_installed_skills', 'read_project_context'],
      },
      {
        id: 'smoke-director',
        name: '冒烟导演 Bot',
        description: '拆分镜',
        soul: '你是冒烟导演 Bot',
        modelId: 'deepseek-reasoner',
        skillIds: ['*'],
        toolIds: ['read_project_context'],
      },
      {
        id: 'smoke-temp',
        name: '临时待删 Bot',
        description: 'temp',
        soul: 'temp',
        skillIds: [],
        toolIds: [],
      },
    ])
    assert.equal(getExpert('smoke-writer').modelId, 'deepseek-chat')
    assert.equal(getExpert('smoke-writer').defaultKbId, 'kb-smoke')
    assert.ok(listAllExperts().some((b) => b.id === 'smoke-director'))
  })

  await step('1.2 修改自定义 Bot 与删除自定义 Bot', () => {
    mergeCustomExperts([
      {
        ...getExpert('smoke-writer'),
        name: '冒烟编剧 Bot v2',
        toolIds: ['list_installed_skills', 'read_project_context', 'submit_shots'],
      },
    ])
    assert.equal(getExpert('smoke-writer').name, '冒烟编剧 Bot v2')
    assert.ok(getExpert('smoke-writer').toolIds.includes('submit_shots'))

    // 删除 smoke-temp（通过保存不含它的自定义列表）
    const remaining = listAllExperts().filter((b) => b.source === 'custom' && b.id !== 'smoke-temp')
    saveCustomExperts(remaining)
    assert.throws(() => getExpert('smoke-temp'))
  })

  await step('1.3 内置模板 ID 禁止被自定义覆盖', () => {
    assert.throws(() =>
      saveCustomExperts([{ id: tpl.id, name: 'overwrite', soul: 'x', skillIds: [], toolIds: [] }]),
    )
  })

  // 2. 会话动态绑定
  await step('2.1 会话绑定、切换与清空（免重启）', () => {
    setSessionBotId('smoke-sess-1', 'smoke-writer')
    assert.equal(getSessionBotId('smoke-sess-1'), 'smoke-writer')
    setSessionBotId('smoke-sess-1', 'smoke-director')
    assert.equal(getSessionBotId('smoke-sess-1'), 'smoke-director')
    setSessionBotId('smoke-sess-1', 'smoke-writer')
  })

  // 3. MCP Hub + 自扩展 bot_attach_mcp
  await step('3.1 对话自扩展接入 MCP 并校验白名单与失败隔离', async () => {
    const dead = await attachMcpToBot({
      sessionId: 'smoke-sess-1',
      server: { id: 'dead-srv', name: 'Dead', transport: 'streamable-http', url: 'http://127.0.0.1:1/dead' },
      timeoutMs: 800,
    })
    assert.equal(dead.ok, false)
    assert.equal(listMcpServers().length, 0)

    const ok = await attachMcpToBot({
      sessionId: 'smoke-sess-1',
      server: { id: 'lore-mcp', name: 'Lore MCP', transport: 'streamable-http', url: mcpUrl },
    })
    assert.equal(ok.ok, true)
    assert.deepEqual(getExpert('smoke-writer').mcpServerIds, ['lore-mcp'])

    const listed = await listMcpToolsForBot(getExpert('smoke-writer').mcpServerIds)
    assert.equal(listed.tools.length, 1)
    assert.equal(listed.tools[0].qualifiedName, 'mcp:lore-mcp:search_lore')

    const callOk = await callMcpTool({
      serverId: 'lore-mcp',
      toolName: 'search_lore',
      args: { q: 'cyber' },
      allowedServerIds: getExpert('smoke-writer').mcpServerIds,
    })
    assert.equal(callOk.ok, true)
    assert.equal(callOk.result.content[0].text, 'lore:cyber')

    const callDenied = await callMcpTool({
      serverId: 'lore-mcp',
      toolName: 'search_lore',
      args: { q: 'cyber' },
      allowedServerIds: getExpert('smoke-director').mcpServerIds || [],
    })
    assert.equal(callDenied.ok, false)
    assert.match(callDenied.error, /未授权/)

    deleteMcpServer('lore-mcp')
    assert.equal(listMcpServers().length, 0)
  })

  // 4. 自扩展技能 + orchestration 技能校验
  await step('4.1 校验 orchestration 技能存在，并测试 bot_attach_skill 与内置模板 autoFork', async () => {
    const orchSkillPath = path.join(process.cwd(), 'skills', 'orchestration', 'SKILL.md')
    assert.ok(fs.existsSync(orchSkillPath), 'skills/orchestration/SKILL.md 应存在')
    const orchText = fs.readFileSync(orchSkillPath, 'utf8')
    assert.match(orchText, /run_bot_dag/)
    assert.match(orchText, /reply_to_bot/)

    const skillOk = await attachSkillToBot({
      sessionId: 'smoke-sess-1',
      skillId: 'smoke-rule',
      content: '# 冒烟规范\n- 保持节奏紧凑',
      skillsRoot: tmpSkills,
    })
    assert.equal(skillOk.ok, true)
    assert.ok(getExpert('smoke-writer').skillIds.includes('smoke-rule'))

    // 内置模板 autoFork 保护
    setSessionBotId('smoke-sess-builtin', tpl.id)
    const forked = await attachSkillToBot({
      sessionId: 'smoke-sess-builtin',
      skillId: 'smoke-rule',
      autoFork: true,
      skillsRoot: tmpSkills,
    })
    assert.equal(forked.ok, true)
    assert.equal(forked.forkedFrom, tpl.id)
    assert.notEqual(forked.botId, tpl.id)
    assert.equal(getSessionBotId('smoke-sess-builtin'), forked.botId)
  })

  // 5. Per-Bot 长期记忆
  await step('5.1 Per-Bot 长期记忆读写与隔离', () => {
    appendBotMemory('smoke-writer', '主角设定为赛博女侦探', { tag: 'character' })
    assert.match(readBotMemory('smoke-writer'), /赛博女侦探/)
    assert.equal(readBotMemory('smoke-director'), '')
    clearBotMemory('smoke-writer')
    assert.equal(readBotMemory('smoke-writer'), '')
  })

  // 6. 多 Bot 协作与编排（委派、防循环、失败不伪造、ask/reply、DAG）
  await step('6.1 delegateToBot 正常委派、防递归、防循环与失败不伪造', async () => {
    const ok = await delegateToBot({
      botId: 'smoke-director',
      task: '拆解第 1 场',
      runTurn: async ({ bot, task }) => ({ output: `[${bot.name}] 完成 ${task}`, modelUsed: bot.modelId }),
    })
    assert.equal(ok.ok, true)
    assert.equal(ok.card.status, 'done')

    const tooDeep = await delegateToBot({ botId: 'smoke-director', task: 'deep', depth: 2, maxDepth: 2 })
    assert.equal(tooDeep.ok, false)

    const cycle = await delegateToBot({
      botId: 'smoke-director',
      task: 'cycle',
      callChain: ['smoke-writer', 'smoke-director'],
    })
    assert.equal(cycle.ok, false)

    const failed = await delegateToBot({
      botId: 'smoke-director',
      task: 'fail',
      runTurn: async () => {
        throw new Error('上游超时')
      },
    })
    assert.equal(failed.ok, false)
    assert.equal(failed.card.status, 'failed')
  })

  await step('6.2 子 Bot 中途反向 ask/reply 追问与恢复', async () => {
    let n = 0
    const first = await delegateToBot({
      botId: 'smoke-writer',
      task: '写开场对白',
      runTurn: async ({ context }) => {
        n += 1
        if (n === 1) return { needsInput: true, question: '请确认对白语气：严肃还是幽默？' }
        return { output: `已按要求完成：${context}` }
      },
    })
    assert.equal(first.status, 'needs_input')
    const second = await replyToDelegatedTask({ taskId: first.taskId, reply: '幽默轻松' })
    assert.equal(second.ok, true)
    assert.match(second.card.output, /幽默轻松/)
  })

  await step('6.3 runBotDag 并发调度、上游传下游、环依赖拦截与上游失败跳过', async () => {
    const dag = await runBotDag({
      tasks: [
        { id: 'outline', botId: 'smoke-writer', task: '写大纲' },
        { id: 'shots', botId: 'smoke-director', task: '拆分镜', dependsOn: ['outline'] },
      ],
      runTurn: async ({ bot, task, context }) => ({
        output: `${bot.id}:${task}${context ? `<-OK` : ''}`,
      }),
    })
    assert.equal(dag.ok, true)
    assert.match(dag.results.shots.card.output, /<-OK/)

    const dagCycle = await runBotDag({
      tasks: [
        { id: 'n1', botId: 'smoke-writer', task: 'a', dependsOn: ['n2'] },
        { id: 'n2', botId: 'smoke-director', task: 'b', dependsOn: ['n1'] },
      ],
    })
    assert.equal(dagCycle.ok, false)
    assert.match(dagCycle.error, /循环依赖/)

    const dagFail = await runBotDag({
      tasks: [
        { id: 'bad', botId: 'smoke-writer', task: 'fail' },
        { id: 'after', botId: 'smoke-director', task: 'skip', dependsOn: ['bad'] },
      ],
      runTurn: async () => {
        throw new Error('模拟失败')
      },
    })
    assert.equal(dagFail.ok, false)
    assert.equal(dagFail.results.after.skipped, true)
  })

  await step('6.4 startBotJob 后台非阻塞启动、完成查询与运行中取消', async () => {
    const started = startBotJob({
      botId: 'smoke-director',
      task: '后台生成分镜',
      runTurn: async () => {
        await new Promise((r) => setTimeout(r, 40))
        return { output: '后台分镜已完成' }
      },
    })
    assert.equal(started.ok, true)
    assert.equal(started.status, 'running')
    assert.equal(getBotJob(started.jobId).job.status, 'running')

    await new Promise((r) => setTimeout(r, 80))
    const done = getBotJob(started.jobId)
    assert.equal(done.job.status, 'done')
    assert.match(done.job.summary, /后台分镜已完成/)

    // 测试运行中取消
    const slow = startBotJob({
      botId: 'smoke-writer',
      task: '慢任务',
      runTurn: async () => {
        await new Promise((r) => setTimeout(r, 5000))
        return { output: 'should-not-finish' }
      },
    })
    assert.equal(slow.status, 'running')
    const cancelled = cancelBotJob(slow.jobId)
    assert.equal(cancelled.ok, true)
    assert.equal(cancelled.job.status, 'cancelled')
    assert.ok(listBotJobs().jobs.length >= 2)
  })

  // 7. Bot 触发器
  await step('7.1 Bot 触发器增删与立即执行', async () => {
    upsertBotTrigger({
      id: 'smoke-cron',
      botId: 'smoke-writer',
      name: '冒烟定时任务',
      kind: 'cron',
      schedule: '0 8 * * *',
      prompt: '检查今日任务',
    })
    const run = await runBotTriggerNow('smoke-cron', {
      runTurn: async ({ task }) => ({ output: `done:${task}` }),
    })
    assert.equal(run.ok, true)
    assert.equal(listBotTriggers()[0].lastStatus, 'done')
    deleteBotTrigger('smoke-cron')
    assert.equal(listBotTriggers().length, 0)
  })

  console.log(`\nverify-bots-smoke: ALL ${passed} SCENARIOS PASSED`)
} finally {
  mockMcp.close()
  fs.rmSync(tmpRoot, { recursive: true, force: true })
}
