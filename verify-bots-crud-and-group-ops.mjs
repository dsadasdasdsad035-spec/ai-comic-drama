/**
 * 自动化自测：
 * 1. /api/bots 统一增删改查接口（字段别名兼容、即时生效、内置 Bot 禁止删改返回 403）
 * 2. DELETE /api/bots/groups/:id（级联清理群消息、不存在返回 404）
 * 3. 群聊循环接力拦截透传 relayWarning（响应体、reply 字段、SSE 事件）
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'

const tmpState = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-bots-crud-'))
process.env.SB_STATE_ROOT = tmpState

const { createAppHandler } = await import('./server-build/app.mjs')
const { createBotGroup, listBotGroupMessages, sendBotGroupMessage } = await import('./server/bot-group-chat.mjs')
const { listBotEventsAfter } = await import('./server/bot-db.mjs')
const { readBotMemory, botMemoryPath } = await import('./server/bot-memory.mjs')

const app = createAppHandler({ root: process.cwd() })
const server = http.createServer(app)
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
const port = server.address().port
const base = `http://127.0.0.1:${port}`

async function reqJson(method, urlPath, body) {
  const res = await fetch(`${base}${urlPath}`, {
    method,
    headers: body !== undefined ? { 'Content-Type': 'application/json' } : {},
    body: body !== undefined ? JSON.stringify(body) : undefined,
  })
  const data = await res.json().catch(() => ({}))
  return { status: res.status, data }
}

try {
  console.log('=== verify-bots-crud-and-group-ops.mjs 开始验收 ===')

  // 0. GET /api/bots/options 选项聚合接口
  const optsRes = await reqJson('GET', '/api/bots/options')
  assert.equal(optsRes.status, 200, 'GET /api/bots/options 应返回 200')
  assert.equal(optsRes.data.ok, true)
  assert.ok(Array.isArray(optsRes.data.models), 'options.models 应为数组')
  assert.ok(Array.isArray(optsRes.data.skills), 'options.skills 应为数组')
  assert.ok(Array.isArray(optsRes.data.mcpServers), 'options.mcpServers 应为数组')
  assert.ok(Array.isArray(optsRes.data.knowledgeBases), 'options.knowledgeBases 应为数组')
  assert.deepEqual(optsRes.data.workspaceModes, [
    { id: 'inherit', label: '继承默认工作区' },
    { id: 'sandbox_dir', label: '独立沙箱目录' },
    { id: 'git_worktree', label: 'Git Worktree 隔离' },
  ])
  for (const m of optsRes.data.models) {
    assert.ok(typeof m.id === 'string' && m.id.length > 0 && typeof m.label === 'string')
  }
  for (const s of optsRes.data.skills) {
    assert.ok(typeof s.id === 'string' && s.id.length > 0 && typeof s.name === 'string')
  }
  console.log('  [PASS] GET /api/bots/options 返回结构断言通过')

  // 1. /api/bots 列表与内置 Bot 保护
  const list1 = await reqJson('GET', '/api/bots')
  assert.equal(list1.status, 200)
  assert.equal(list1.data.ok, true)
  assert.ok(Array.isArray(list1.data.bots) && list1.data.bots.length > 0, '应返回内置 Bot 列表')
  const builtinBot = list1.data.bots.find((b) => b.source === 'builtin')
  assert.ok(builtinBot, '应至少存在一个 builtin Bot')

  const delBuiltin = await reqJson('DELETE', `/api/bots/${encodeURIComponent(builtinBot.id)}`)
  assert.equal(delBuiltin.status, 403, '删除内置 Bot 应返回 403')
  assert.equal(delBuiltin.data.ok, false)
  assert.match(delBuiltin.data.message, /内置.*禁止删除/)

  const patchBuiltin = await reqJson('PATCH', `/api/bots/${encodeURIComponent(builtinBot.id)}`, { name: '非法修改' })
  assert.equal(patchBuiltin.status, 403, '直接修改内置 Bot 应返回 403')
  console.log('  [PASS] 内置 Bot 列表与 403 删除/修改保护通过')

  // 2. 创建、查询、PATCH/PUT 修改、删除自定义 Bot（含字段别名兼容、新字段持久化与 initialMemory 写入）
  const created = await reqJson('POST', '/api/bots', {
    id: 'qa-bot-alpha',
    name: '测试审查官',
    description: '负责自动化验收',
    systemPrompt: '你是严格的 QA 审查官。',
    model: 'gpt-4.1',
    skills: ['skill-qa', 'skill-review'],
    mcpServers: ['mcp-git'],
    allowedTools: ['read_file', 'run_command'],
    memoryEnabled: false,
    knowledgeBaseIds: ['kb-alpha', 'kb-beta'],
    workspaceMode: 'sandbox_dir',
    initialMemory: '# 核心记忆\n- 严格检查边界条件\n- 输出中文结论',
  })
  assert.equal(created.status, 201)
  assert.equal(created.data.ok, true)
  assert.equal(created.data.bot.id, 'qa-bot-alpha')
  assert.equal(created.data.bot.soul, '你是严格的 QA 审查官。')
  assert.equal(created.data.bot.modelId, 'gpt-4.1')
  assert.deepEqual(created.data.bot.skillIds, ['skill-qa', 'skill-review'])
  assert.deepEqual(created.data.bot.mcpServerIds, ['mcp-git'])
  assert.deepEqual(created.data.bot.toolIds, ['read_file', 'run_command'])
  assert.equal(created.data.bot.memoryEnabled, false)
  assert.deepEqual(created.data.bot.knowledgeBaseIds, ['kb-alpha', 'kb-beta'])
  assert.equal(created.data.bot.workspaceMode, 'sandbox_dir')
  assert.equal(created.data.bot.source, 'custom')

  // 校验 initialMemory 已自动写入 MEMORY.md
  assert.ok(fs.existsSync(botMemoryPath('qa-bot-alpha')), '传入 initialMemory 后应生成 MEMORY.md')
  assert.equal(readBotMemory('qa-bot-alpha'), '# 核心记忆\n- 严格检查边界条件\n- 输出中文结论')

  // 校验默认新字段（未传时 memoryEnabled=true, knowledgeBaseIds=[], workspaceMode='inherit'）
  const createdDefault = await reqJson('POST', '/api/bots', {
    id: 'qa-bot-defaults',
    name: '默认配置 Bot',
  })
  assert.equal(createdDefault.status, 201)
  assert.equal(createdDefault.data.bot.memoryEnabled, true)
  assert.deepEqual(createdDefault.data.bot.knowledgeBaseIds, [])
  assert.equal(createdDefault.data.bot.workspaceMode, 'inherit')
  await reqJson('DELETE', '/api/bots/qa-bot-defaults')

  // 兼容 /api/experts/:id 立即生效
  const viaExperts = await reqJson('GET', '/api/experts/qa-bot-alpha')
  assert.equal(viaExperts.status, 200)
  assert.equal(viaExperts.data.expert.name, '测试审查官')
  assert.equal(viaExperts.data.expert.memoryEnabled, false)
  assert.deepEqual(viaExperts.data.expert.knowledgeBaseIds, ['kb-alpha', 'kb-beta'])
  assert.equal(viaExperts.data.expert.workspaceMode, 'sandbox_dir')

  // PATCH 部分更新
  const patched = await reqJson('PATCH', '/api/bots/qa-bot-alpha', {
    name: '高级审查官',
    model: 'claude-3-7-sonnet',
    mcpServers: ['mcp-git', 'mcp-db'],
    memoryEnabled: true,
    knowledgeBaseIds: ['kb-gamma'],
    workspaceMode: 'git_worktree',
  })
  assert.equal(patched.status, 200)
  assert.equal(patched.data.bot.name, '高级审查官')
  assert.equal(patched.data.bot.modelId, 'claude-3-7-sonnet')
  assert.deepEqual(patched.data.bot.mcpServerIds, ['mcp-git', 'mcp-db'])
  assert.equal(patched.data.bot.memoryEnabled, true)
  assert.deepEqual(patched.data.bot.knowledgeBaseIds, ['kb-gamma'])
  assert.equal(patched.data.bot.workspaceMode, 'git_worktree')
  assert.equal(patched.data.bot.soul, '你是严格的 QA 审查官。', '未传字段应保持原值')

  // PUT 更新
  const putRes = await reqJson('PUT', '/api/bots/qa-bot-alpha', {
    soul: '更新后的 SOUL',
    skills: ['skill-qa'],
  })
  assert.equal(putRes.status, 200)
  assert.equal(putRes.data.bot.soul, '更新后的 SOUL')
  assert.deepEqual(putRes.data.bot.skillIds, ['skill-qa'])

  // DELETE 自定义 Bot
  const deleted = await reqJson('DELETE', '/api/bots/qa-bot-alpha')
  assert.equal(deleted.status, 200)
  assert.equal(deleted.data.ok, true)
  assert.equal(deleted.data.deleted, true)
  assert.equal(deleted.data.id, 'qa-bot-alpha')

  const afterDelGet = await reqJson('GET', '/api/bots/qa-bot-alpha')
  assert.equal(afterDelGet.status, 404)
  const afterDelDel = await reqJson('DELETE', '/api/bots/qa-bot-alpha')
  assert.equal(afterDelDel.status, 404)
  console.log('  [PASS] /api/bots POST/GET/PATCH/PUT/DELETE 及 /api/experts 互通通过')

  // 3. DELETE /api/bots/groups/:id 与消息级联清理
  const createGrp = await reqJson('POST', '/api/bots/groups', {
    id: 'grp-delete-test',
    name: '待删群聊',
    memberBotIds: [builtinBot.id],
  })
  assert.equal(createGrp.status, 201)

  // 发送一条消息（使用本地 runTurn）
  const msgRes = await sendBotGroupMessage({
    groupId: 'grp-delete-test',
    content: '测试消息',
    runTurn: async () => ({ ok: true, summary: '收到' }),
  })
  assert.equal(msgRes.ok, true)
  assert.ok(listBotGroupMessages('grp-delete-test').length >= 2)

  const delGrp = await reqJson('DELETE', '/api/bots/groups/grp-delete-test')
  assert.equal(delGrp.status, 200)
  assert.equal(delGrp.data.ok, true)
  assert.equal(delGrp.data.deleted, true)
  assert.equal(delGrp.data.id, 'grp-delete-test')

  const getDeletedGrp = await reqJson('GET', '/api/bots/groups/grp-delete-test')
  assert.equal(getDeletedGrp.status, 404)
  assert.equal(listBotGroupMessages('grp-delete-test').length, 0, '群消息应被级联清理')

  const delMissingGrp = await reqJson('DELETE', '/api/bots/groups/grp-not-exists')
  assert.equal(delMissingGrp.status, 404)
  console.log('  [PASS] DELETE /api/bots/groups/:id 级联清理与 404 语义通过')

  // 4. 循环接力拦截与 relayWarning 透传
  const botA = list1.data.bots[0]
  const botB = list1.data.bots[1]
  assert.ok(botA && botB, '至少需要 2 个 Bot 用于循环接力测试')
  const grpLoop = createBotGroup({
    id: 'grp-loop-warn',
    name: '循环接力测试群',
    memberBotIds: [botA.id, botB.id],
    defaultBotId: botA.id,
    sessionId: 'sess-loop-warn',
  })
  const beforeEvents = listBotEventsAfter(0, { sessionId: 'sess-loop-warn' })
  const lastSeq = beforeEvents.length ? beforeEvents[beforeEvents.length - 1].seq : 0

  const loopRes = await sendBotGroupMessage({
    groupId: grpLoop.id,
    content: `@${botA.id} 开始讨论`,
    maxRelayDepth: 3,
    runTurn: async ({ bot }) => {
      if (bot.id === botA.id) return { output: `请 @${botB.id} 补充意见` }
      if (bot.id === botB.id) return { output: `我补充完了，再请 @${botA.id} 确认` }
      return { output: 'ok' }
    },
  })
  assert.equal(loopRes.ok, true)
  assert.equal(loopRes.replies.length, 2, '循环接力应被 spokenInRound 拦截，仅 2 条回复')
  assert.ok(typeof loopRes.relayWarning === 'string' && loopRes.relayWarning.includes('循环接力'), '响应体应透出中文 relayWarning')
  assert.ok(Array.isArray(loopRes.relayWarnings) && loopRes.relayWarnings.length === 1)
  assert.ok(loopRes.replies[1].relayWarning && loopRes.replies[1].relayWarning.includes('循环接力'), '触发拦截的 reply 应携带 relayWarning')

  const afterEvents = listBotEventsAfter(lastSeq, { sessionId: 'sess-loop-warn' })
  const warnEvent = afterEvents.find((e) => e.eventType === 'group.relay_warning')
  assert.ok(warnEvent, '应向 bot-event-bus 发布 group.relay_warning 事件')
  assert.ok(warnEvent.payload?.relayWarning?.includes('循环接力'))
  console.log('  [PASS] 群聊循环接力拦截与 relayWarning（响应体 + reply + SSE 事件）透传通过')

  console.log('=== verify-bots-crud-and-group-ops.mjs 全部通过（5 组断言）===')
} finally {
  server.close()
  fs.rmSync(tmpState, { recursive: true, force: true })
}
