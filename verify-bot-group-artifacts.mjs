import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'

// 使用独立临时目录隔离 SQLite
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bot-group-artifacts-'))
process.env.SB_STATE_ROOT = tmpDir

const {
  createBotGroup,
  listBotGroupMessages,
  promoteGroupMessageToArtifact,
  sendBotGroupMessage,
  detectDeliverableFromContent,
} = await import('./server/bot-group-chat.mjs')
const { getBotArtifact, listBotArtifacts } = await import('./server/bot-artifacts.mjs')
const { subscribeBotEvents } = await import('./server/bot-event-bus.mjs')
const { registerOrchestrationTools } = await import('./server/dsh-plugins/bots-runtime/tool-registrations.mjs')

const events = []
const unsub = subscribeBotEvents((frame) => {
  events.push(frame)
})

console.log('=== verify-bot-group-artifacts.mjs 开始验收 ===')

// 1. 纯函数检测：HTML 代码块、Markdown 报告、短回复
{
  const htmlSpec = detectDeliverableFromContent(
    '这是预览页：\n```html\n<!doctype html><html><head><title>分镜看板</title></head><body><h1>看板</h1></body></html>\n```',
    { senderName: '前端Bot' },
  )
  assert.equal(htmlSpec?.kind, 'html')
  assert.equal(htmlSpec?.title, '分镜看板')
  assert.ok(htmlSpec?.content.includes('<h1>看板</h1>'))

  const mdSpec = detectDeliverableFromContent(
    '# 项目复盘报告\n\n| 指标 | 数值 |\n| --- | --- |\n| 完成率 | 98% |\n',
    { senderName: '产品Bot' },
  )
  assert.equal(mdSpec?.kind, 'markdown')
  assert.equal(mdSpec?.title, '项目复盘报告')

  const shortSpec = detectDeliverableFromContent('好的，收到！', { senderName: '助手' })
  assert.equal(shortSpec, null)
  console.log('  [PASS] detectDeliverableFromContent：HTML/Markdown/短回复判定正确')
}

// 2. 群聊自动沉淀 + artifactId 回写 + artifact.created / group.message 事件
const group = createBotGroup({
  name: '交付测试群',
  memberBotIds: ['expert-omni', 'expert-blender'],
  defaultBotId: 'expert-omni',
  sessionId: 'sess-art-test',
})

{
  events.length = 0
  const htmlReply =
    '已为你生成交互原型：\n```html\n<!doctype html><html><head><title>角色设定页</title></head><body><div>主角设定</div></body></html>\n```'
  const res = await sendBotGroupMessage({
    groupId: group.id,
    content: '@expert-omni 帮我画个角色设定 HTML 页',
    maxRelayDepth: 0,
    runTurn: async () => ({ output: htmlReply }),
  })
  assert.equal(res.ok, true)
  assert.equal(res.replies.length, 1)
  const botMsg = res.replies[0]
  assert.ok(botMsg.artifactId, '子 Bot HTML 交付应自动关联 artifactId')

  const art = getBotArtifact(botMsg.artifactId)
  assert.ok(art, '应能在 Artifact 表查到自动沉淀记录')
  assert.equal(art.kind, 'html')
  assert.equal(art.title, '角色设定页')
  assert.equal(art.groupId, group.id)
  assert.equal(art.createdBy, 'expert-omni')
  assert.equal(art.metadata?.messageId, botMsg.id)

  const persisted = listBotGroupMessages(group.id).find((m) => m.id === botMsg.id)
  assert.equal(persisted?.artifactId, art.id, 'artifactId 应持久化到 bot_group_messages')

  const createdEv = events.find((e) => e.eventType === 'artifact.created' && e.payload?.artifactId === art.id)
  assert.ok(createdEv, '应推送 artifact.created 事件')
  assert.equal(createdEv.payload.groupId, group.id)

  const msgEv = events.find((e) => e.eventType === 'group.message' && e.payload?.message?.id === botMsg.id)
  assert.equal(msgEv?.payload?.message?.artifactId, art.id, 'group.message SSE 事件应携带 artifactId')
  console.log('  [PASS] 群聊自动沉淀：HTML 自动创建 Artifact、回写 artifactId 并推送 SSE 事件')
}

// 3. 短回复不自动沉淀，随后手动 to-artifact（含幂等 & 404）
{
  events.length = 0
  const res = await sendBotGroupMessage({
    groupId: group.id,
    content: '@expert-blender 确认一下进度',
    maxRelayDepth: 0,
    runTurn: async () => ({ output: '收到，一切正常。' }),
  })
  assert.equal(res.ok, true)
  const shortMsg = res.replies[0]
  assert.equal(shortMsg.artifactId, '', '短回复不应自动沉淀')

  // 手动沉淀
  events.length = 0
  const first = promoteGroupMessageToArtifact({
    groupId: group.id,
    messageId: shortMsg.id,
    title: '进度确认记录',
  })
  assert.equal(first.ok, true)
  assert.equal(first.existed, false)
  assert.equal(first.artifact.title, '进度确认记录')
  assert.equal(first.artifact.kind, 'markdown')
  assert.equal(first.message.artifactId, first.artifact.id)
  assert.ok(
    events.some((e) => e.eventType === 'artifact.created' && e.payload?.artifactId === first.artifact.id),
    '手动沉淀应推送 artifact.created',
  )
  assert.ok(
    events.some((e) => e.eventType === 'group.message_updated' && e.payload?.message?.artifactId === first.artifact.id),
    '手动沉淀应推送 group.message_updated',
  )

  // 幂等再次调用
  events.length = 0
  const second = promoteGroupMessageToArtifact({
    groupId: group.id,
    messageId: shortMsg.id,
  })
  assert.equal(second.ok, true)
  assert.equal(second.existed, true)
  assert.equal(second.artifact.id, first.artifact.id)
  assert.equal(second.message.artifactId, first.artifact.id)
  assert.equal(events.length, 0, '幂等命中不应重复创建或重复发事件')

  // 404 检查
  const notFoundGroup = promoteGroupMessageToArtifact({ groupId: 'grp-not-exist', messageId: shortMsg.id })
  assert.equal(notFoundGroup.ok, false)
  assert.equal(notFoundGroup.statusCode, 404)

  const notFoundMsg = promoteGroupMessageToArtifact({ groupId: group.id, messageId: 999999 })
  assert.equal(notFoundMsg.ok, false)
  assert.equal(notFoundMsg.statusCode, 404)

  const allArts = listBotArtifacts({ groupId: group.id })
  assert.equal(allArts.length, 2, '该群应恰好有 2 条 Artifact（1 自动 + 1 手动）')
  console.log('  [PASS] 手动 to-artifact：首次创建、事件推送、幂等复用与 404 校验全部通过')
}

// 4. dsh 工具注册 create_artifact + 内部桥接请求验证
{
  let receivedReq = null
  const mockServer = http.createServer(async (req, res) => {
    let raw = ''
    for await (const chunk of req) raw += chunk
    receivedReq = {
      method: req.method,
      url: req.url,
      token: req.headers['x-studio-internal'],
      body: JSON.parse(raw || '{}'),
    }
    res.statusCode = 201
    res.setHeader('Content-Type', 'application/json')
    res.end(
      JSON.stringify({
        ok: true,
        artifact: {
          id: 'art-mock-001',
          title: receivedReq.body.title,
          kind: receivedReq.body.kind,
          sizeBytes: Buffer.byteLength(String(receivedReq.body.content || ''), 'utf8'),
        },
      }),
    )
  })
  await new Promise((resolve) => mockServer.listen(0, '127.0.0.1', resolve))
  const port = mockServer.address().port

  const registered = new Map()
  const mockCtx = {
    tools: {
      register(def) {
        registered.set(def.name, def)
        return () => registered.delete(def.name)
      },
    },
    logger: { warn() {} },
  }
  const dispose = registerOrchestrationTools(
    mockCtx,
    { signalNeedsInput: () => true, execute: async () => {} },
    { baseUrl: `http://127.0.0.1:${port}`, internalToken: 'tok-test-123' },
  )

  assert.ok(registered.has('create_artifact'), '应注册 create_artifact 工具')
  const tool = registered.get('create_artifact')
  const out = await tool.execute(
    {
      title: '分镜节奏分析',
      kind: 'markdown',
      content: '# 节奏分析\n- 第 1 镜：快切',
      groupId: group.id,
    },
    { sessionId: 'sess-dsh-1', botId: 'director' },
  )

  assert.equal(out.failed, false)
  assert.equal(out.summary.ok, true)
  assert.equal(out.summary.artifactId, 'art-mock-001')
  assert.equal(receivedReq?.method, 'POST')
  assert.equal(receivedReq?.url, '/api/bots/artifacts')
  assert.equal(receivedReq?.token, 'tok-test-123')
  assert.equal(receivedReq?.body?.sessionId, 'sess-dsh-1')
  assert.equal(receivedReq?.body?.createdBy, 'director')
  assert.equal(receivedReq?.body?.groupId, group.id)

  dispose()
  await new Promise((resolve) => mockServer.close(resolve))
  console.log('  [PASS] dsh create_artifact 工具注册与 /api/bots/artifacts 内部桥接通过')
}

unsub()
fs.rmSync(tmpDir, { recursive: true, force: true })
console.log('=== verify-bot-group-artifacts.mjs 全部通过（4 组断言）===')
