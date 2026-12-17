import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'

// 使用独立临时目录隔离 SQLite 与测试交付文件
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bot-group-artifacts-'))
process.env.SB_STATE_ROOT = tmpDir

const {
  createBotGroup,
  listBotGroupMessages,
  promoteGroupMessageToArtifact,
  sendBotGroupMessage,
  extractLocalFileDeliverables,
} = await import('./server/bot-group-chat.mjs')
const {
  createBotArtifact,
  DISK_TEXT_TRUNCATED_NOTICE,
  getBotArtifact,
  listBotArtifacts,
  MAX_DISK_TEXT_PREVIEW_BYTES,
} = await import('./server/bot-artifacts.mjs')
const { subscribeBotEvents } = await import('./server/bot-event-bus.mjs')
const { registerOrchestrationTools } = await import('./server/dsh-plugins/bots-runtime/tool-registrations.mjs')

const events = []
const unsub = subscribeBotEvents((frame) => {
  events.push(frame)
})

console.log('=== verify-bot-group-artifacts.mjs 开始验收 ===')

const group = createBotGroup({
  name: '交付测试群',
  memberBotIds: ['expert-omni', 'expert-blender'],
  defaultBotId: 'expert-omni',
  sessionId: 'sess-art-test',
})

// 1. 普通长文本 / Markdown（≥ 500 字含标题与表格）及 HTML 代码块聊天回复：绝不自动生成 Artifact
{
  events.length = 0
  const longMarkdownReply = [
    '# 项目复盘与分镜排期方案',
    '',
    '| 阶段 | 负责人 | 状态 | 备注 |',
    '| --- | --- | --- | --- |',
    '| 分镜拆解 | 导演Bot | 完成 | 已确认 24 个镜头 |',
    '| 视觉设定 | 美术Bot | 进行中 | 主角三视图已定稿 |',
    '',
    '## 详细说明',
    '这是一段用于验证不会自动沉淀为 Artifact 的长文本回复。'.repeat(25),
    '',
    '```html',
    '<!doctype html><html><head><title>内联预览</title></head><body><h1>纯聊天 HTML 块</h1></body></html>',
    '```',
  ].join('\n')
  assert.ok(longMarkdownReply.length >= 500, '测试样本应 ≥ 500 字')

  const res = await sendBotGroupMessage({
    groupId: group.id,
    content: '@expert-omni 给我一份详细的复盘报告和预览代码',
    maxRelayDepth: 0,
    runTurn: async () => ({ output: longMarkdownReply }),
  })
  assert.equal(res.ok, true)
  assert.equal(res.replies.length, 1)
  const botMsg = res.replies[0]
  assert.equal(botMsg.artifactId, '', '普通长文本/Markdown/HTML 聊天回复绝不应自动生成 Artifact')
  assert.equal(listBotArtifacts({ groupId: group.id }).length, 0, '群内 Artifact 列表应仍为空')
  assert.equal(
    events.some((e) => e.eventType === 'artifact.created'),
    false,
    '不应推送 artifact.created 事件',
  )
  console.log('  [PASS] 普通长文本 / Markdown（≥ 500 字含标题表格）/ HTML 代码块回复绝不自动生成 Artifact')
}

// 2. 回复正文与工具结果包含真实存在的本地文件（.md / .pdf / .mp4）时，自动登记为指向真实 filePath 的 Artifact，且同路径去重
{
  const deliverablesDir = path.join(tmpDir, 'deliverables')
  fs.mkdirSync(deliverablesDir, { recursive: true })
  const mdFile = path.join(deliverablesDir, 'storyboard-plan.md')
  const pdfFile = path.join(deliverablesDir, 'shoot-report.pdf')
  const mp4File = path.join(deliverablesDir, 'preview-cut.mp4')
  const fakeFile = path.join(deliverablesDir, 'not-exist.pdf')

  fs.writeFileSync(mdFile, '# 真实分镜文档\n内容正文', 'utf8')
  fs.writeFileSync(pdfFile, '%PDF-1.4\n%fake-pdf-bytes\n', 'utf8')
  fs.writeFileSync(mp4File, Buffer.from([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70]))

  // 纯函数校验：存在的文件被提取，不存在的文件被忽略
  const extracted = extractLocalFileDeliverables({
    content: `已生成 [分镜文档](file://${mdFile}) 和不存在的文件 ${fakeFile}`,
    metadata: {
      toolCalls: [{ name: 'export_video', result: { outputPath: mp4File } }],
      attachments: [{ filePath: pdfFile }],
    },
  })
  assert.deepEqual(
    extracted.map((f) => f.filePath),
    [path.resolve(mdFile), path.resolve(pdfFile), path.resolve(mp4File)],
  )

  events.length = 0
  const replyWithFiles = `已为你生成交付文件：\n- 分镜文档：file://${mdFile}\n- 不存在路径：${fakeFile}`
  const res = await sendBotGroupMessage({
    groupId: group.id,
    content: '@expert-omni 导出分镜文档、PDF 报告和预览视频',
    maxRelayDepth: 0,
    runTurn: async () => ({
      output: replyWithFiles,
      attachments: [{ filePath: pdfFile }],
      toolCalls: [{ name: 'render_preview', result: `渲染完成：${mp4File}` }],
    }),
  })
  assert.equal(res.ok, true)
  const botMsg = res.replies[0]
  assert.ok(botMsg.artifactId, '包含真实本地交付文件时应在群消息上挂上 artifactId')

  const arts = listBotArtifacts({ groupId: group.id })
  assert.equal(arts.length, 3, '应恰好登记 3 个真实存在的本地文件 Artifact（.md / .pdf / .mp4）')

  const byPath = new Map(arts.map((a) => [path.resolve(a.filePath), a]))
  const mdArt = byPath.get(path.resolve(mdFile))
  const pdfArt = byPath.get(path.resolve(pdfFile))
  const mp4Art = byPath.get(path.resolve(mp4File))
  assert.ok(mdArt && pdfArt && mp4Art, '三个真实文件均应登记成功')

  assert.equal(mdArt.filename, 'storyboard-plan.md')
  assert.equal(mdArt.sizeBytes, fs.statSync(mdFile).size)
  assert.equal(mdArt.content, undefined, '列表接口不应预读填充文件 Artifact 的 content')
  assert.equal(
    getBotArtifact(mdArt.id).content,
    '# 真实分镜文档\n内容正文',
    '详情接口应自动从磁盘读取文本类文件 Artifact 的真实内容（而非聊天正文）',
  )

  assert.equal(pdfArt.filename, 'shoot-report.pdf')
  assert.equal(pdfArt.mimeType, 'application/pdf')
  assert.equal(pdfArt.sizeBytes, fs.statSync(pdfFile).size)
  assert.equal(getBotArtifact(pdfArt.id).content, '', 'PDF 二进制交付物不应触发文本读取')

  assert.equal(mp4Art.filename, 'preview-cut.mp4')
  assert.equal(mp4Art.mimeType, 'video/mp4')
  assert.equal(mp4Art.sizeBytes, fs.statSync(mp4File).size)
  assert.equal(getBotArtifact(mp4Art.id).content, '', 'MP4 视频交付物不应触发文本读取')

  const persisted = listBotGroupMessages(group.id).find((m) => m.id === botMsg.id)
  assert.equal(persisted?.artifactId, mdArt.id, 'artifactId 应持久化到 bot_group_messages')

  const createdEvents = events.filter((e) => e.eventType === 'artifact.created')
  assert.equal(createdEvents.length, 3, '应为 3 个新文件各推送一次 artifact.created 事件')

  // 去重校验：再次提及同一文件路径，不应重复创建 Artifact
  events.length = 0
  const dupRes = await sendBotGroupMessage({
    groupId: group.id,
    content: '@expert-omni 再发一遍刚才的文件路径',
    maxRelayDepth: 0,
    runTurn: async () => ({
      output: `还是这个文件：${mdFile}`,
    }),
  })
  assert.equal(dupRes.ok, true)
  assert.equal(dupRes.replies[0].artifactId, mdArt.id, '重复提及同一文件应复用已有 artifactId')
  assert.equal(listBotArtifacts({ groupId: group.id }).length, 3, '同群同文件路径不应重复创建 Artifact')
  assert.equal(
    events.some((e) => e.eventType === 'artifact.created'),
    false,
    '去重命中时不应重复推送 artifact.created',
  )
  console.log('  [PASS] 真实本地文件产物提取（.md/.pdf/.mp4）、事件推送与同路径去重全部通过')
}

// 3. 手动 to-artifact 幂等接口与 404 检查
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
  assert.equal(shortMsg.artifactId, '', '普通文本回复不应自动沉淀')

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
  assert.equal(allArts.length, 4, '该群应恰好有 4 条 Artifact（3 真实文件 + 1 手动）')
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

// 5. 文件型文本交付物详情自动从磁盘读取填充 content（.md / .json / 超 512KB 截断 / 不存在静默降级）
{
  const diskDir = path.join(tmpDir, 'disk-hydrate')
  fs.mkdirSync(diskDir, { recursive: true })

  // 5.1 空 content + 本地 .md 文件
  const mdPath = path.join(diskDir, 'notes.md')
  const mdText = '# 自动填充测试\n\n- 支持中文与 Markdown\n'
  fs.writeFileSync(mdPath, mdText, 'utf8')
  const mdArt = createBotArtifact({
    title: 'notes.md',
    kind: 'markdown',
    content: '   ',
    metadata: { filePath: mdPath },
    groupId: group.id,
  })
  const mdDetail = getBotArtifact(mdArt.id)
  assert.equal(mdDetail.content, mdText, '.md 交付物空白 content 应自动从磁盘读取')
  assert.notEqual(mdDetail.metadata?.contentTruncated, true, '未超 512KB 不应标记 contentTruncated')

  // 5.2 空 content + 本地 .json 文件
  const jsonPath = path.join(diskDir, 'shots.json')
  const jsonText = JSON.stringify({ episode: 1, shots: [{ id: 1, duration: 4 }] }, null, 2)
  fs.writeFileSync(jsonPath, jsonText, 'utf8')
  const jsonArt = createBotArtifact({
    title: 'shots.json',
    kind: 'json',
    content: '',
    metadata: { filePath: jsonPath },
    groupId: group.id,
  })
  const jsonDetail = getBotArtifact(jsonArt.id)
  assert.equal(jsonDetail.content, jsonText, '.json 交付物空 content 应自动从磁盘读取')
  assert.notEqual(jsonDetail.metadata?.contentTruncated, true)

  // 5.3 超过 512KB 的文本文件安全截断并附加提示
  const bigPath = path.join(diskDir, 'large-script.md')
  const bigText = 'A'.repeat(MAX_DISK_TEXT_PREVIEW_BYTES + 4096)
  fs.writeFileSync(bigPath, bigText, 'utf8')
  const bigArt = createBotArtifact({
    title: 'large-script.md',
    kind: 'markdown',
    content: '',
    metadata: { filePath: bigPath },
    groupId: group.id,
  })
  const bigDetail = getBotArtifact(bigArt.id)
  assert.ok(bigDetail.content.startsWith('A'.repeat(1024)), '超限文件应保留前 512KB 内容')
  assert.ok(bigDetail.content.endsWith(DISK_TEXT_TRUNCATED_NOTICE), '超限文件末尾应附加截断提示')
  assert.equal(
    bigDetail.content.length,
    MAX_DISK_TEXT_PREVIEW_BYTES + DISK_TEXT_TRUNCATED_NOTICE.length,
    '超限 ASCII 文件截断后长度应精确为 512KB + 提示长度',
  )
  assert.equal(bigDetail.metadata?.contentTruncated, true, '超限文件应在 metadata 中标记 contentTruncated: true')

  // 5.4 文件被删除后静默降级不抛异常
  fs.rmSync(mdPath, { force: true })
  const missingDetail = getBotArtifact(mdArt.id)
  assert.equal(missingDetail.content, '   ', '磁盘文件不存在时应静默降级保留原值且不抛异常')

  console.log('  [PASS] 文件型文本交付物详情自动读取（.md/.json/超 512KB 截断/缺失降级）全部通过')
}

unsub()
fs.rmSync(tmpDir, { recursive: true, force: true })
console.log('=== verify-bot-group-artifacts.mjs 全部通过（5 组断言）===')
