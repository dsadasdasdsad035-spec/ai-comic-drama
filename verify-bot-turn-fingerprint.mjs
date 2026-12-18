import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-bot-turn-fp-'))
process.env.SB_STATE_ROOT = tmpRoot

const {
  DEFAULT_MAX_DELTA_CHARS,
  clearAllSessionFingerprints,
  clearSessionFingerprint,
  computeBotTurnMemoryDelta,
  getSessionFingerprint,
  getSessionFingerprintCount,
  setSessionFingerprintMaxCapacity,
} = await import('./server/bot-turn-fingerprint.mjs')
const {
  listBotMemoryTopicSnapshots,
  writeBotMemory,
  writeBotMemoryTopic,
} = await import('./server/bot-memory.mjs')
const { closeBotDb, createBotGroupRow } = await import('./server/bot-db.mjs')
const { listAllExperts } = await import('./server/experts.mjs')
const { sendBotHomeMessage, startNewBotHomeChat } = await import('./server/bot-direct-chat.mjs')
const { clearBotGroupMessages, sendBotGroupMessage } = await import('./server/bot-group-chat.mjs')

try {
  // ==========================================================================
  // 1. 纯函数核心断言：首轮全量 / 次轮零注入 / MEMORY Diff / SOUL / Topic / 截断 / 重置 / LRU
  // ==========================================================================
  clearAllSessionFingerprints()

  const sid = 'home:director:sess-unit-1'
  const baseSoul = '你是总导演。\n风格偏写实电影感。\n保持中文回复。'
  const baseMemory = [
    '- [2026-12-01] 项目默认画幅 16:9',
    '- [2026-12-02] 主角叫林深，性格沉稳',
    '- [2026-12-03] 禁用过度饱和的霓虹色调',
    '- [2026-12-04] 每集时长控制在 90 秒以内',
    '- [2026-12-05] 镜头切换节奏偏克制，少用闪白',
  ].join('\n')
  const baseTopics = [
    { name: 'characters', content: '# 角色设定\n林深：30岁建筑师，穿深灰风衣。' },
  ]

  // 1.1 首轮：全量注入
  const turn1 = computeBotTurnMemoryDelta({
    sessionId: sid,
    soulText: baseSoul,
    memoryText: baseMemory,
    topics: baseTopics,
  })
  assert.equal(turn1.isFirstTurn, true, '首轮 isFirstTurn 应为 true')
  assert.equal(turn1.fullInjection, true, '首轮 fullInjection 应为 true')
  assert.equal(turn1.hasChanges, false, '首轮 hasChanges 应为 false')
  assert.equal(turn1.deltaPrompt, '', '首轮 deltaPrompt 应为空')
  assert.ok(getSessionFingerprint(sid), '首轮后应记录指纹快照')

  // 1.2 次轮无变更：零注入
  const turn2 = computeBotTurnMemoryDelta({
    sessionId: sid,
    soulText: baseSoul,
    memoryText: baseMemory,
    topics: baseTopics,
  })
  assert.equal(turn2.isFirstTurn, false, '次轮 isFirstTurn 应为 false')
  assert.equal(turn2.fullInjection, false, '次轮 fullInjection 应为 false')
  assert.equal(turn2.hasChanges, false, '无变更时 hasChanges 应为 false')
  assert.equal(turn2.deltaPrompt, '', '无变更时 deltaPrompt 应为空（零注入）')

  // 1.3 外部修改 MEMORY.md：仅注入紧凑 Diff（<= 3000 字符）
  const updatedMemory = [
    '- [2026-12-01] 项目默认画幅 16:9',
    '- [2026-12-02] 主角叫林深，性格沉稳',
    '- [2026-12-04] 每集时长控制在 90 秒以内',
    '- [2026-12-05] 镜头切换节奏偏克制，少用闪白',
    '- [2026-12-18] 第二集改为雨夜冷蓝主色调',
  ].join('\n')
  const turn3 = computeBotTurnMemoryDelta({
    sessionId: sid,
    soulText: baseSoul,
    memoryText: updatedMemory,
    topics: baseTopics,
  })
  assert.equal(turn3.isFirstTurn, false)
  assert.equal(turn3.hasChanges, true)
  assert.equal(turn3.changes.memoryChanged, true)
  assert.equal(turn3.changes.soulChanged, false)
  assert.ok(turn3.deltaPrompt.includes('[MEMORY.md 在本会话外发生变更]'), '应包含 MEMORY 变更头')
  assert.ok(turn3.deltaPrompt.includes('禁用过度饱和的霓虹色调'), '紧凑 Diff 应包含被删除行')
  assert.ok(turn3.deltaPrompt.includes('第二集改为雨夜冷蓝主色调'), '紧凑 Diff 应包含新增行')
  assert.ok(!turn3.deltaPrompt.includes('项目默认画幅 16:9'), '紧凑 Diff 不应重复未变更行')
  assert.ok(turn3.deltaPrompt.length <= DEFAULT_MAX_DELTA_CHARS, 'deltaPrompt 必须 <= 3000 字符')

  // 1.4 变更后下一轮未再改：重新回到零注入
  const turn4 = computeBotTurnMemoryDelta({
    sessionId: sid,
    soulText: baseSoul,
    memoryText: updatedMemory,
    topics: baseTopics,
  })
  assert.equal(turn4.hasChanges, false)
  assert.equal(turn4.deltaPrompt, '')

  // 1.5 topic 增删改：仅列文件名与少量摘要 + 按需 read_memory_topic 提示，不注入全文
  const secretTopicBody = '# 灯光方案\n第一行摘要：雨夜冷蓝顶光\n' + '详细布光参数段落。'.repeat(40)
  const turn5 = computeBotTurnMemoryDelta({
    sessionId: sid,
    soulText: baseSoul,
    memoryText: updatedMemory,
    topics: [
      { name: 'lighting', content: secretTopicBody },
    ],
  })
  assert.equal(turn5.hasChanges, true)
  assert.deepEqual(turn5.changes.addedTopics, ['lighting'])
  assert.deepEqual(turn5.changes.removedTopics, ['characters'])
  assert.ok(turn5.deltaPrompt.includes('memory/lighting.md'), '应列出新增 topic 文件名')
  assert.ok(turn5.deltaPrompt.includes('memory/characters.md'), '应列出删除 topic 文件名')
  assert.ok(turn5.deltaPrompt.includes('read_memory_topic'), '应提示按需调用 read_memory_topic')
  assert.ok(!turn5.deltaPrompt.includes('详细布光参数段落。'.repeat(5)), '不应把 topic 全文塞进 deltaPrompt')

  // 1.6 SOUL 变更 + 超长 Diff 严格截断 <= 3000 字符
  const hugeMemory = Array.from({ length: 120 }, (_, i) => `- [2026-12-18] 规则条目 #${i + 1}：${'详细约束内容'.repeat(8)}`).join('\n')
  const turn6 = computeBotTurnMemoryDelta({
    sessionId: sid,
    soulText: baseSoul + '\n新增要求：所有分镜附带镜头运动标注。',
    memoryText: hugeMemory,
    topics: [{ name: 'lighting', content: secretTopicBody }],
  })
  assert.equal(turn6.hasChanges, true)
  assert.equal(turn6.changes.soulChanged, true)
  assert.equal(turn6.changes.memoryChanged, true)
  assert.ok(turn6.deltaPrompt.includes('[SOUL 配置已更新]'), '应包含 SOUL 更新头')
  assert.ok(turn6.deltaPrompt.length <= 3000, `超长变更必须严格截断 <= 3000 字符，实际=${turn6.deltaPrompt.length}`)

  // 1.7 clearSessionFingerprint 重置后恢复首轮全量
  assert.equal(clearSessionFingerprint(sid), true)
  assert.equal(getSessionFingerprint(sid), null)
  const turnAfterClear = computeBotTurnMemoryDelta({
    sessionId: sid,
    soulText: baseSoul,
    memoryText: updatedMemory,
    topics: [],
  })
  assert.equal(turnAfterClear.isFirstTurn, true, '重置后应回到首轮全量')
  assert.equal(turnAfterClear.fullInjection, true)

  // 1.8 LRU 容量上限淘汰
  clearAllSessionFingerprints()
  setSessionFingerprintMaxCapacity(3)
  computeBotTurnMemoryDelta({ sessionId: 's1', memoryText: 'a' })
  computeBotTurnMemoryDelta({ sessionId: 's2', memoryText: 'b' })
  computeBotTurnMemoryDelta({ sessionId: 's3', memoryText: 'c' })
  // 访问 s1 使其刷新为最近使用，再插入 s4，应淘汰 s2
  computeBotTurnMemoryDelta({ sessionId: 's1', memoryText: 'a' })
  computeBotTurnMemoryDelta({ sessionId: 's4', memoryText: 'd' })
  assert.equal(getSessionFingerprintCount(), 3, 'LRU 容量不应超过上限')
  assert.ok(getSessionFingerprint('s1'), '最近访问的 s1 应保留')
  assert.equal(getSessionFingerprint('s2'), null, '最久未访问的 s2 应被淘汰')
  assert.ok(getSessionFingerprint('s3'))
  assert.ok(getSessionFingerprint('s4'))
  setSessionFingerprintMaxCapacity(512)
  clearAllSessionFingerprints()

  // ==========================================================================
  // 2. listBotMemoryTopicSnapshots 磁盘读取与上限保护验证
  // ==========================================================================
  const allExperts = listAllExperts()
  assert.ok(allExperts.length > 0)
  const botId = allExperts[0].id
  writeBotMemoryTopic(botId, 'alpha', '# Alpha\n短主题内容')
  writeBotMemoryTopic(botId, 'big', 'A'.repeat(30 * 1024))
  const snaps = listBotMemoryTopicSnapshots(botId, { maxFiles: 100, maxBytes: 20480 })
  assert.equal(snaps.length, 2)
  const bigSnap = snaps.find((s) => s.name === 'big')
  assert.ok(bigSnap, '应读取到 big 主题快照')
  assert.equal(bigSnap.truncated, true, '超过 20KB 的 topic 应被截断')
  assert.ok(bigSnap.bytes <= 20480, '单文件字节数必须 <= 20KB')
  assert.ok(bigSnap.hash && bigSnap.hash.length === 64, '应生成 SHA-256 指纹')

  // ==========================================================================
  // 3. Home Chat 集成回归：首轮 -> 次轮零注入 -> 外部改 MEMORY -> 外部改 topic -> new-chat 重置
  // ==========================================================================
  writeBotMemory(botId, '- [2026-12-01] 初始核心记忆A\n- [2026-12-02] 初始核心记忆B\n- [2026-12-03] 初始核心记忆C\n')
  const homePrompts = []
  const fakeRunTurn = async ({ context, prompt }) => {
    homePrompts.push(String(context || prompt || ''))
    return { output: '收到', text: '收到', summary: '收到' }
  }

  // 首轮
  const h1 = await sendBotHomeMessage(botId, { content: '第一轮你好', runTurn: fakeRunTurn })
  assert.equal(h1.ok, true)
  assert.ok(!homePrompts[0].includes('[MEMORY.md 在本会话外发生变更]'), '首轮不应注入 deltaPrompt')

  // 次轮无变更：零注入
  await sendBotHomeMessage(botId, { content: '第二轮继续', runTurn: fakeRunTurn })
  assert.ok(!homePrompts[1].includes('[MEMORY.md 在本会话外发生变更]'), '次轮无变更不应注入 deltaPrompt')
  assert.ok(!homePrompts[1].includes('[记忆主题文件变更]'), '次轮无变更不应注入 topic delta')

  // 外部修改 MEMORY.md
  writeBotMemory(
    botId,
    '- [2026-12-01] 初始核心记忆A\n- [2026-12-02] 初始核心记忆B\n- [2026-12-03] 初始核心记忆C\n- [2026-12-18] 外部新增偏好：统一使用暗色调\n',
  )
  await sendBotHomeMessage(botId, { content: '第三轮检查记忆变更', runTurn: fakeRunTurn })
  assert.ok(homePrompts[2].includes('[MEMORY.md 在本会话外发生变更]'), '外部修改 MEMORY.md 应前置注入紧凑 Diff')
  assert.ok(homePrompts[2].includes('统一使用暗色调'), '应包含新增记忆行')

  // 外部新增 topic 文件
  writeBotMemoryTopic(botId, 'storyboard_rules', '# 分镜规范\n禁止跳轴，保持 180 度轴线。')
  await sendBotHomeMessage(botId, { content: '第四轮检查主题变更', runTurn: fakeRunTurn })
  assert.ok(homePrompts[3].includes('memory/storyboard_rules.md'), 'topic 变更应提示文件名')
  assert.ok(homePrompts[3].includes('read_memory_topic'), 'topic 变更应提示按需读取')

  // new-chat 重置指纹
  const oldHomeSid = h1.sessionId
  const newChat = startNewBotHomeChat(botId)
  assert.equal(getSessionFingerprint(oldHomeSid), null, 'new-chat 应清除旧会话指纹')
  assert.equal(getSessionFingerprint(newChat.sessionId), null, '新会话初始应无指纹')

  // ==========================================================================
  // 4. 群聊集成回归：首轮 -> 外部改 MEMORY -> 群聊注入 Diff -> 清空群聊重置指纹
  // ==========================================================================
  const group = createBotGroupRow({
    id: 'grp_fp_test',
    name: '指纹测试群',
    memberBotIds: [botId],
    defaultBotId: botId,
    sessionId: 'group:grp_fp_test',
  })
  const groupPrompts = []
  const fakeGroupTurn = async ({ context, prompt }) => {
    groupPrompts.push(String(context || prompt || ''))
    return { output: '群里收到', text: '群里收到', summary: '群里收到' }
  }

  await sendBotGroupMessage({
    groupId: group.id,
    content: `@${botId} 第一轮同步`,
    runTurn: fakeGroupTurn,
  })
  assert.equal(groupPrompts.length, 1)
  assert.ok(!groupPrompts[0].includes('[MEMORY.md 在本会话外发生变更]'), '群聊首轮不应注入 deltaPrompt')

  writeBotMemory(
    botId,
    '- [2026-12-01] 初始核心记忆A\n- [2026-12-02] 初始核心记忆B\n- [2026-12-03] 初始核心记忆C\n- [2026-12-18] 群聊外部新增：输出附带分镜编号\n',
  )
  await sendBotGroupMessage({
    groupId: group.id,
    content: `@${botId} 第二轮同步`,
    runTurn: fakeGroupTurn,
  })
  assert.equal(groupPrompts.length, 2)
  assert.ok(groupPrompts[1].includes('[MEMORY.md 在本会话外发生变更]'), '群聊外部修改 MEMORY 应注入紧凑 Diff')
  assert.ok(groupPrompts[1].includes('输出附带分镜编号'))

  const groupBotSid = `group:${group.id}:bot:${botId}`
  assert.ok(getSessionFingerprint(groupBotSid), '群聊发言后应记录群聊子会话指纹')
  clearBotGroupMessages(group.id)
  assert.equal(getSessionFingerprint(groupBotSid), null, '清空群聊消息应重置群内 Bot 指纹')

  console.log('verify-bot-turn-fingerprint: ALL PASSED')
} finally {
  try {
    closeBotDb()
  } catch {}
  fs.rmSync(tmpRoot, { recursive: true, force: true })
}
