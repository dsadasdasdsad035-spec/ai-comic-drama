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
const { createBotGroup, extractGroupMentions, listBotGroupMessages, sendBotGroupMessage, stopGroupMember } = await import('./server/bot-group-chat.mjs')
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
    assert.ok(typeof m.providerId === 'string' && m.providerId.length > 0, `model.providerId 应为非空字符串: ${m.id}`)
    assert.ok(typeof m.providerLabel === 'string' && m.providerLabel.length > 0, `model.providerLabel 应为非空字符串: ${m.id}`)
    assert.ok(typeof m.providerKind === 'string' && m.providerKind.length > 0, `model.providerKind 应为非空字符串: ${m.id}`)
    assert.ok(Array.isArray(m.caps) && m.caps.length > 0, `model.caps 应为非空数组: ${m.id}`)
    assert.equal(typeof m.isAvailable, 'boolean', `model.isAvailable 应为布尔值: ${m.id}`)
    assert.equal(Object.prototype.hasOwnProperty.call(m, 'apiKey'), false, `options.models 不得暴露 apiKey: ${m.id}`)
  }
  for (const s of optsRes.data.skills) {
    assert.ok(typeof s.id === 'string' && s.id.length > 0 && typeof s.name === 'string')
  }
  assert.ok(Array.isArray(optsRes.data.tools) && optsRes.data.tools.length > 0, 'options.tools 应为非空数组')
  const seenToolIds = new Set()
  const toolCategories = new Set()
  for (const t of optsRes.data.tools) {
    assert.ok(typeof t.id === 'string' && t.id.length > 0, 'tool.id 应为非空字符串')
    assert.ok(typeof t.name === 'string' && t.name.length > 0, 'tool.name 应为非空字符串')
    assert.equal(typeof t.description, 'string', 'tool.description 应为字符串')
    assert.ok(typeof t.category === 'string' && t.category.length > 0, 'tool.category 应为非空字符串')
    assert.ok(!seenToolIds.has(t.id), `options.tools 不应包含重复 id: ${t.id}`)
    seenToolIds.add(t.id)
    toolCategories.add(t.category)
  }
  for (const cat of ['分镜与画布', '媒体生成', '知识库', '编排与任务', '记忆与跨会话', 'Blender 专家']) {
    assert.ok(toolCategories.has(cat), `options.tools 应包含分类: ${cat}`)
  }
  for (const expectedId of ['read_shots', 'generate_keyframe', 'search_knowledge', 'delegate_to_bot', 'save_memory', 'blender_run']) {
    assert.ok(seenToolIds.has(expectedId), `options.tools 应包含内置工具: ${expectedId}`)
  }
  console.log(`  [PASS] GET /api/bots/options 返回结构断言通过（tools=${optsRes.data.tools.length}, categories=${toolCategories.size}）`)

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

  // PATCH 部分更新（含 toolIds 更新与回显）
  const patched = await reqJson('PATCH', '/api/bots/qa-bot-alpha', {
    name: '高级审查官',
    model: 'claude-3-7-sonnet',
    mcpServers: ['mcp-git', 'mcp-db'],
    toolIds: ['read_shots', 'generate_keyframe', 'blender_run'],
    memoryEnabled: true,
    knowledgeBaseIds: ['kb-gamma'],
    workspaceMode: 'git_worktree',
  })
  assert.equal(patched.status, 200)
  assert.equal(patched.data.bot.name, '高级审查官')
  assert.equal(patched.data.bot.modelId, 'claude-3-7-sonnet')
  assert.deepEqual(patched.data.bot.mcpServerIds, ['mcp-git', 'mcp-db'])
  assert.deepEqual(patched.data.bot.toolIds, ['read_shots', 'generate_keyframe', 'blender_run'])
  assert.equal(patched.data.bot.memoryEnabled, true)
  assert.deepEqual(patched.data.bot.knowledgeBaseIds, ['kb-gamma'])
  assert.equal(patched.data.bot.workspaceMode, 'git_worktree')
  assert.equal(patched.data.bot.soul, '你是严格的 QA 审查官。', '未传字段应保持原值')

  const afterPatchGet = await reqJson('GET', '/api/bots/qa-bot-alpha')
  assert.equal(afterPatchGet.status, 200)
  assert.deepEqual(afterPatchGet.data.bot.toolIds, ['read_shots', 'generate_keyframe', 'blender_run'], 'GET /api/bots/:id 应完整回显 toolIds')

  // PATCH 清空 toolIds 为 [] 代表恢复默认全部标准工具
  const patchedClearTools = await reqJson('PATCH', '/api/bots/qa-bot-alpha', { toolIds: [] })
  assert.equal(patchedClearTools.status, 200)
  assert.deepEqual(patchedClearTools.data.bot.toolIds, [], 'PATCH toolIds=[] 应持久化为空数组')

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

  // 4. Hub-and-Spoke 群聊调度：群主并发派活 -> 干活 Bot 平级 @ 不转发不告警 -> 自动回报群主汇总
  const botA = list1.data.bots[0]
  const botB = list1.data.bots[1]
  let botC = list1.data.bots[2]
  let createdBotC = false
  if (!botC) {
    const resC = await reqJson('POST', '/api/bots', {
      id: 'hub-worker-c',
      name: '并发执行成员C',
      description: '用于 Hub-and-Spoke 并发派活测试',
    })
    assert.equal(resC.status, 201)
    botC = resC.data.bot
    createdBotC = true
  }
  assert.ok(botA && botB && botC, '至少需要 3 个 Bot 用于 Hub-and-Spoke 群聊调度测试')
  const grpHub = createBotGroup({
    id: 'grp-hub-spoke',
    name: '群主中心调度测试群',
    memberBotIds: [botA.id, botB.id, botC.id],
    defaultBotId: botA.id,
    sessionId: 'sess-hub-spoke',
  })
  const beforeEvents = listBotEventsAfter(0, { sessionId: 'sess-hub-spoke' })
  const lastSeq = beforeEvents.length ? beforeEvents[beforeEvents.length - 1].seq : 0

  let hubCalls = 0
  const hubRes = await sendBotGroupMessage({
    groupId: grpHub.id,
    content: `@${botA.id} 请拆解任务并安排两位成员并发执行`,
    maxRelayDepth: 3,
    runTurn: async ({ bot }) => {
      if (bot.id === botA.id) {
        hubCalls += 1
        if (hubCalls === 1) return { output: `请 @${botB.id} 和 @${botC.id} 并发补充各自方案` }
        return { output: '【群主统一汇总】已收到两位成员的交付，最终结论已收敛。' }
      }
      if (bot.id === botB.id) return { output: `成员B交付完成（顺便提一下 @${botC.id} 和 @${botA.id}）` }
      if (bot.id === botC.id) return { output: `成员C交付完成（顺便提一下 @${botB.id}）` }
      return { output: 'ok' }
    },
  })
  assert.equal(hubRes.ok, true)
  assert.equal(hubRes.replies.length, 4, '应为：群主派活 + 成员B/C 并发交付 + 群主统一汇总（共 4 条）')
  assert.equal(hubRes.replies[0].senderId, botA.id)
  assert.equal(hubRes.replies[3].senderId, botA.id)
  assert.match(hubRes.replies[3].content, /群主统一汇总/)
  assert.equal(hubRes.relayWarning, undefined, '禁止平级互转后不应产生循环接力 relayWarning')
  assert.equal(hubRes.relayWarnings, undefined)
  assert.ok(hubRes.replies.every((r) => !r.relayWarning), '每条 reply 都不应携带循环接力告警')

  const afterEvents = listBotEventsAfter(lastSeq, { sessionId: 'sess-hub-spoke' })
  const warnEvent = afterEvents.find((e) => e.eventType === 'group.relay_warning')
  assert.equal(warnEvent, undefined, '不应向 bot-event-bus 发布 group.relay_warning 刷屏事件')
  if (createdBotC) {
    await reqJson('DELETE', `/api/bots/${encodeURIComponent(botC.id)}`)
  }
  console.log('  [PASS] Hub-and-Spoke 群主并发派活、屏蔽平级互转与自动汇总通过')

  // 5. Orca 级群聊机制：非正文区域抹空、最长成员名优先匹配、增量历史游标
  const mockMembers = [
    { id: 'fe-dev', name: '前端开发' },
    { id: 'fe-dev-2', name: '前端开发 2' },
    { id: 'src', name: 'src' },
    { id: 'qa-bot', name: '质检Bot' },
  ]

  // (a) 代码块 / 行内代码 / 引用块 / 中英文引号 / <quoted_room_history> / @path 不触发唤醒
  const nonBodySample = [
    '```ts',
    '// fenced backticks: @fe-dev @qa-bot',
    '```',
    '~~~md',
    'fenced tilde: @前端开发',
    '~~~',
    '行内代码 `@fe-dev` 与 ``@qa-bot`` 不应唤醒',
    '> 引用块里的 @fe-dev 和 @前端开发 2 也不应唤醒',
    '英文引号 "@fe-dev 请看下" 与中文引号 “@qa-bot 辛苦了” 不应唤醒',
    '<quoted_room_history>',
    '旧记录: @fe-dev 请处理',
    '</quoted_room_history>',
    '请查看文件路径 @src/App.tsx、@server/app.ts 与 @./fe-dev/index.ts',
    '邮箱联系 user@fe-dev.com 和前缀粘连 abc@qa-bot 不应唤醒',
  ].join('\n')
  assert.deepEqual(
    extractGroupMentions(nonBodySample, mockMembers),
    [],
    '非正文区域、@path 与邮箱中的 @Bot 不应触发任何唤醒',
  )

  // (b) 最长成员名优先匹配：@前端开发 2 仅精确匹配「前端开发 2」，不误匹配「前端开发」
  assert.deepEqual(
    extractGroupMentions('请 @前端开发 2 负责这个页面，不要打扰别人', mockMembers),
    ['fe-dev-2'],
    '@前端开发 2 应仅精确匹配 fe-dev-2，不误匹配 fe-dev',
  )
  assert.deepEqual(
    extractGroupMentions('先请 @前端开发 2 写布局，再请 @前端开发 联调，并抄送 @前端开发 2', mockMembers),
    ['fe-dev-2', 'fe-dev'],
    '同时出现长短成员名时应按出现顺序精确匹配并去重',
  )
  assert.deepEqual(
    extractGroupMentions('不要匹配后缀粘连 @前端开发部 或 @fe-dev2', mockMembers),
    [],
    '后缀粘连不应误匹配',
  )

  // (c) 同一 Bot 二次发言时上下文仅包含其上次发言后的增量消息（不重复喂入旧历史）
  const grpCursor = createBotGroup({
    id: 'grp-incremental-cursor',
    name: '增量历史游标测试群',
    memberBotIds: [botA.id, botB.id],
    defaultBotId: botA.id,
    sessionId: 'sess-incremental-cursor',
  })
  const capturedContexts = []
  const turn1 = await sendBotGroupMessage({
    groupId: grpCursor.id,
    content: `@${botA.id} 第一轮历史标记_ROUND_1`,
    maxRelayDepth: 0,
    runTurn: async ({ context }) => {
      capturedContexts.push(context)
      return { output: '第一轮回复_REPLY_1' }
    },
  })
  assert.equal(turn1.ok, true)
  assert.equal(capturedContexts.length, 1)
  assert.ok(capturedContexts[0].includes('第一轮历史标记_ROUND_1'), '首次发言应包含完整近期上下文')

  const turn2 = await sendBotGroupMessage({
    groupId: grpCursor.id,
    content: `@${botA.id} 第二轮新增消息_ROUND_2`,
    maxRelayDepth: 0,
    runTurn: async ({ context }) => {
      capturedContexts.push(context)
      return { output: '第二轮回复_REPLY_2' }
    },
  })
  assert.equal(turn2.ok, true)
  assert.equal(capturedContexts.length, 2)
  assert.ok(capturedContexts[1].includes('第二轮新增消息_ROUND_2'), '二次发言上下文应包含增量新消息')
  assert.equal(
    capturedContexts[1].includes('第一轮历史标记_ROUND_1'),
    false,
    '二次发言上下文不应重复喂入上次发言前的旧消息',
  )
  assert.equal(
    capturedContexts[1].includes('第一轮回复_REPLY_1'),
    false,
    '二次发言上下文不应重复喂入自己上次的回复',
  )
  console.log('  [PASS] 非正文抹空、最长成员名优先匹配与增量历史游标断言通过')

  // 7. 群成员级能力：pause / resume、DELETE member（含 defaultBotId 兜底）、单成员 Stop
  const grpMemberOps = createBotGroup({
    id: 'grp-member-ops',
    name: '群成员控制测试群',
    memberBotIds: [botA.id, botB.id],
    defaultBotId: botA.id,
    sessionId: 'sess-member-ops',
  })
  assert.deepEqual(grpMemberOps.pausedBotIds, [], '新建群聊默认 pausedBotIds 应为空数组')

  // (a) pause / resume 持久化、SSE group.updated 以及暂停期间 @ 被忽略
  const beforePauseEvents = listBotEventsAfter(0, { sessionId: grpMemberOps.sessionId })
  const seqBeforePause = beforePauseEvents.length > 0 ? beforePauseEvents[beforePauseEvents.length - 1].seq : 0

  const pauseRes = await reqJson('POST', `/api/bots/groups/${encodeURIComponent(grpMemberOps.id)}/members/${encodeURIComponent(botB.id)}/pause`)
  assert.equal(pauseRes.status, 200, 'pause 应返回 200')
  assert.equal(pauseRes.data.ok, true)
  assert.deepEqual(pauseRes.data.group.pausedBotIds, [botB.id], 'pause 后 pausedBotIds 应包含 botB')

  const getAfterPause = await reqJson('GET', `/api/bots/groups/${encodeURIComponent(grpMemberOps.id)}`)
  assert.equal(getAfterPause.status, 200)
  assert.deepEqual(getAfterPause.data.group.pausedBotIds, [botB.id], 'GET 群聊应持久化返回 pausedBotIds')

  const eventsAfterPause = listBotEventsAfter(seqBeforePause, { sessionId: grpMemberOps.sessionId })
  const pauseUpdatedEvt = eventsAfterPause.find((e) => e.eventType === 'group.updated')
  assert.ok(pauseUpdatedEvt, 'pause 应推送 SSE group.updated 事件')
  assert.deepEqual(pauseUpdatedEvt.payload?.group?.pausedBotIds, [botB.id])

  // 暂停期间 @ botB 应被忽略
  const calledWhenPaused = []
  const pausedMsgRes = await sendBotGroupMessage({
    groupId: grpMemberOps.id,
    content: `@${botB.id} 你在吗`,
    maxRelayDepth: 0,
    runTurn: async ({ bot }) => {
      calledWhenPaused.push(bot?.id)
      return { output: '不应被唤醒' }
    },
  })
  assert.equal(pausedMsgRes.ok, true)
  assert.deepEqual(calledWhenPaused, [], '暂停期间 @ 该 Bot 应被忽略')
  assert.equal(pausedMsgRes.replies.length, 0)

  // resume 后恢复唤醒并推送 group.updated
  const seqBeforeResume = eventsAfterPause.length > 0 ? eventsAfterPause[eventsAfterPause.length - 1].seq : seqBeforePause
  const resumeRes = await reqJson('POST', `/api/bots/groups/${encodeURIComponent(grpMemberOps.id)}/members/${encodeURIComponent(botB.id)}/resume`)
  assert.equal(resumeRes.status, 200, 'resume 应返回 200')
  assert.equal(resumeRes.data.ok, true)
  assert.deepEqual(resumeRes.data.group.pausedBotIds, [], 'resume 后 pausedBotIds 应清空')

  const eventsAfterResume = listBotEventsAfter(seqBeforeResume, { sessionId: grpMemberOps.sessionId })
  assert.ok(
    eventsAfterResume.some((e) => e.eventType === 'group.updated' && Array.isArray(e.payload?.group?.pausedBotIds) && e.payload.group.pausedBotIds.length === 0),
    'resume 应推送 SSE group.updated 事件',
  )

  const calledAfterResume = []
  const resumedMsgRes = await sendBotGroupMessage({
    groupId: grpMemberOps.id,
    content: `@${botB.id} 恢复测试`,
    maxRelayDepth: 0,
    runTurn: async ({ bot }) => {
      calledAfterResume.push(bot?.id)
      return { output: '已恢复响应' }
    },
  })
  assert.equal(resumedMsgRes.ok, true)
  assert.deepEqual(calledAfterResume, [botB.id], 'resume 后 @ 该 Bot 应正常唤醒')

  // (b) 单成员级 Stop：并发运行 botA 与 botB，仅 stop botA 不影响 botB，且推送 group.bot_stopped
  const eventsBeforeStop = listBotEventsAfter(0, { sessionId: grpMemberOps.sessionId })
  const seqBeforeStop = eventsBeforeStop.length > 0 ? eventsBeforeStop[eventsBeforeStop.length - 1].seq : 0

  let botAStartedResolve
  const botAStarted = new Promise((resolve) => { botAStartedResolve = resolve })
  let botAAborted = false
  let botBCompleted = false

  const concurrentPromise = sendBotGroupMessage({
    groupId: grpMemberOps.id,
    content: `@${botA.id} @${botB.id} 并发执行测试`,
    maxRelayDepth: 0,
    runTurn: async ({ bot, signal }) => {
      if (bot?.id === botA.id) {
        botAStartedResolve()
        return await new Promise((resolve, reject) => {
          const onAbort = () => {
            botAAborted = true
            reject(new Error('aborted_by_member_stop'))
          }
          if (signal?.aborted) return onAbort()
          signal?.addEventListener('abort', onAbort, { once: true })
          setTimeout(() => resolve({ output: 'botA 不应完成' }), 3000)
        })
      }
      await new Promise((r) => setTimeout(r, 80))
      botBCompleted = true
      return { output: 'botB 正常完成' }
    },
  })

  await botAStarted
  const memberStopRes = stopGroupMember(grpMemberOps.id, botA.id, { reason: 'unit_test_stop' })
  assert.equal(memberStopRes.ok, true)
  assert.equal(memberStopRes.stopped, true)
  assert.equal(memberStopRes.botId, botA.id)
  assert.ok(typeof memberStopRes.turnId === 'string' && memberStopRes.turnId.length > 0, '活跃中止时应携带 turnId')

  const concurrentRes = await concurrentPromise
  assert.equal(concurrentRes.ok, true)
  assert.equal(botAAborted, true, 'botA 应被单成员 stop 中止')
  assert.equal(botBCompleted, true, '同群并发的 botB 不应受 botA stop 影响')
  assert.equal(concurrentRes.replies.length, 1, '仅未中止的 botB 应落库')
  assert.equal(concurrentRes.replies[0].senderId, botB.id)

  const eventsAfterStop = listBotEventsAfter(seqBeforeStop, { sessionId: grpMemberOps.sessionId })
  const botStoppedEvt = eventsAfterStop.find(
    (e) => e.eventType === 'group.bot_stopped' && e.payload?.botId === botA.id && e.payload?.stopped === true,
  )
  assert.ok(botStoppedEvt, '单成员 stop 应推送 SSE group.bot_stopped 事件')
  assert.equal(botStoppedEvt.payload.groupId, grpMemberOps.id)
  assert.ok(botStoppedEvt.payload.turnId, 'group.bot_stopped payload 应包含 turnId')

  // HTTP 路由 POST /api/bots/groups/:id/members/:botId/stop
  const httpStopRes = await reqJson('POST', `/api/bots/groups/${encodeURIComponent(grpMemberOps.id)}/members/${encodeURIComponent(botB.id)}/stop`, {
    reason: 'http_member_stop',
  })
  assert.equal(httpStopRes.status, 200, 'HTTP 单成员 stop 应返回 200')
  assert.equal(httpStopRes.data.ok, true)
  assert.equal(httpStopRes.data.stopped, true)
  assert.equal(httpStopRes.data.botId, botB.id)

  // (c) DELETE /api/bots/groups/:id/members/:botId 移出 defaultBotId 与自动兜底
  await reqJson('POST', `/api/bots/groups/${encodeURIComponent(grpMemberOps.id)}/members/${encodeURIComponent(botA.id)}/pause`)
  const eventsBeforeDel = listBotEventsAfter(0, { sessionId: grpMemberOps.sessionId })
  const seqBeforeDel = eventsBeforeDel.length > 0 ? eventsBeforeDel[eventsBeforeDel.length - 1].seq : 0

  const delMemberRes = await reqJson('DELETE', `/api/bots/groups/${encodeURIComponent(grpMemberOps.id)}/members/${encodeURIComponent(botA.id)}`)
  assert.equal(delMemberRes.status, 200, 'DELETE 群成员应返回 200')
  assert.equal(delMemberRes.data.ok, true)
  assert.deepEqual(delMemberRes.data.group.memberBotIds, [botB.id], 'memberBotIds 应移除 botA')
  assert.deepEqual(delMemberRes.data.group.pausedBotIds, [], 'pausedBotIds 应同步移除 botA')
  assert.equal(delMemberRes.data.group.defaultBotId, botB.id, '移出 defaultBotId 后应自动切换为剩余成员的第一个')

  const eventsAfterDel = listBotEventsAfter(seqBeforeDel, { sessionId: grpMemberOps.sessionId })
  assert.ok(
    eventsAfterDel.some((e) => e.eventType === 'group.updated' && e.payload?.group?.defaultBotId === botB.id),
    '移出成员应推送 SSE group.updated 事件',
  )

  const delMissingRes = await reqJson('DELETE', `/api/bots/groups/${encodeURIComponent(grpMemberOps.id)}/members/${encodeURIComponent(botA.id)}`)
  assert.equal(delMissingRes.status, 404, '重复移出不存在的成员应返回 404')
  console.log('  [PASS] 群成员 pause/resume、单成员 Stop 与 DELETE member 自动兜底断言通过')

  console.log('=== verify-bots-crud-and-group-ops.mjs 全部通过（7 组断言）===')
} finally {
  server.close()
  fs.rmSync(tmpState, { recursive: true, force: true })
}
