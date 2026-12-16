import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'

// 使用独立临时目录隔离 SQLite 与落盘目录
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bot-artifacts-files-'))
process.env.SB_STATE_ROOT = tmpDir

const {
  createBotArtifact,
  getBotArtifact,
  listBotArtifacts,
  updateBotArtifact,
  deleteBotArtifact,
  getBotArtifactPreview,
  getBotArtifactsRoot,
  sanitizeArtifactFilename,
  mimeTypeForExt,
} = await import('./server/bot-artifacts.mjs')
const { insertBotArtifactRow } = await import('./server/bot-db.mjs')
const { createAppHandler } = await import('./server-build/app.mjs')

console.log('=== verify-bot-artifacts-files.mjs 开始验收 ===')

// 1. 扩展名 MIME 映射与安全文件名清理
{
  const cases = [
    ['report.md', 'text/markdown; charset=utf-8'],
    ['index.html', 'text/html; charset=utf-8'],
    ['data.json', 'application/json; charset=utf-8'],
    ['table.csv', 'text/csv; charset=utf-8'],
    ['table.tsv', 'text/tab-separated-values; charset=utf-8'],
    ['clip.mp4', 'video/mp4'],
    ['clip.webm', 'video/webm'],
    ['clip.mov', 'video/quicktime'],
    ['voice.mp3', 'audio/mpeg'],
    ['voice.wav', 'audio/wav'],
    ['img.png', 'image/png'],
    ['img.jpg', 'image/jpeg'],
    ['img.webp', 'image/webp'],
    ['img.gif', 'image/gif'],
    ['icon.svg', 'image/svg+xml'],
    ['doc.pdf', 'application/pdf'],
    ['doc.doc', 'application/msword'],
    ['doc.docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'],
    ['sheet.xls', 'application/vnd.ms-excel'],
    ['sheet.xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'],
    ['deck.ppt', 'application/vnd.ms-powerpoint'],
    ['deck.pptx', 'application/vnd.openxmlformats-officedocument.presentationml.presentation'],
    ['note.txt', 'text/plain; charset=utf-8'],
  ]
  for (const [name, expected] of cases) {
    assert.equal(mimeTypeForExt(name), expected, `MIME 映射不匹配: ${name}`)
  }

  const safe1 = sanitizeArtifactFilename('../../etc/passwd', { kind: 'text' })
  assert.ok(!safe1.includes('..') && !safe1.includes('/') && !safe1.includes('\\'), `非法路径未清理: ${safe1}`)
  const safe2 = sanitizeArtifactFilename('a:b*c?d<e>f|g', { kind: 'markdown' })
  assert.ok(safe2.endsWith('.md') && !/[:*?<>|]/.test(safe2), `非法字符未清理: ${safe2}`)
  console.log('  [PASS] MIME 映射与安全文件名清理通过')
}

// 2. 创建、查询、列表、更新、预览的同步落盘与元信息
{
  const created = createBotArtifact({
    title: '分镜脚本:第一集/初稿',
    kind: 'markdown',
    content: '# 第一集\n\n测试同步落盘内容。',
  })
  assert.ok(created.filePath && fs.existsSync(created.filePath), '创建后应同步落盘')
  assert.ok(created.filePath.startsWith(getBotArtifactsRoot()), '应落盘在 artifacts 根目录下')
  assert.ok(created.filename.endsWith('.md'))
  assert.equal(created.mimeType, 'text/markdown; charset=utf-8')
  assert.equal(created.sizeBytes, Buffer.byteLength('# 第一集\n\n测试同步落盘内容。', 'utf8'))

  const fetched = getBotArtifact(created.id)
  assert.equal(fetched.filePath, created.filePath)
  assert.equal(fetched.filename, created.filename)

  const listed = listBotArtifacts({ limit: 20 })
  const inList = listed.find((a) => a.id === created.id)
  assert.ok(inList && inList.filePath === created.filePath && inList.filename === created.filename)

  const updated = updateBotArtifact(created.id, { content: '# 第一集（终稿）\n\n已更新内容！' })
  assert.equal(fs.readFileSync(updated.filePath, 'utf8'), '# 第一集（终稿）\n\n已更新内容！')
  assert.equal(updated.sizeBytes, Buffer.byteLength('# 第一集（终稿）\n\n已更新内容！', 'utf8'))

  const preview = getBotArtifactPreview(created.id)
  assert.equal(preview.filePath, updated.filePath)
  assert.equal(preview.filename, updated.filename)

  assert.equal(deleteBotArtifact(created.id), true)
  assert.equal(fs.existsSync(updated.filePath), false, '删除后应清理托管落盘文件')
  console.log('  [PASS] CRUD 同步落盘与元信息通过')
}

// 3. 关联项目内已有真实文件（.mp4）
const externalMp4 = path.join(tmpDir, 'sample-clip.mp4')
const mp4Bytes = Buffer.from('0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ', 'utf8')
fs.writeFileSync(externalMp4, mp4Bytes)

const linkedArt = createBotArtifact({
  title: '成片预览',
  kind: 'file',
  metadata: { filePath: externalMp4 },
})
assert.equal(linkedArt.filePath, externalMp4)
assert.equal(linkedArt.filename, 'sample-clip.mp4')
assert.equal(linkedArt.mimeType, 'video/mp4')
assert.equal(linkedArt.sizeBytes, mp4Bytes.length)

// 4. 历史存量未落盘 Artifact（直接插表不写盘），验证按需懒落盘
const legacyId = 'art-legacy-test-001'
insertBotArtifactRow({
  id: legacyId,
  title: '历史存量报告',
  kind: 'markdown',
  mimeType: 'text/markdown; charset=utf-8',
  content: '# 存量数据\n\n懒落盘成功！',
  sizeBytes: Buffer.byteLength('# 存量数据\n\n懒落盘成功！', 'utf8'),
  summary: 'legacy',
  metadata: {},
  itemId: null,
  sessionId: '',
  groupId: '',
  createdBy: 'system',
})
const legacyBefore = getBotArtifact(legacyId)
assert.equal(fs.existsSync(legacyBefore.filePath), false, '存量数据初始尚未落盘')

// 5. 启动 HTTP 服务验证 /raw (200 & 206 Range & 404) 与 open-folder / open-file
const middleware = createAppHandler({ root: process.cwd() })
const server = http.createServer((req, res) => {
  middleware(req, res, () => {
    res.statusCode = 404
    res.end('Not Found')
  })
})

await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
const port = server.address().port
const base = `http://127.0.0.1:${port}`

try {
  // 5.1 GET /raw 200（外链 mp4）
  const fullRes = await fetch(`${base}/api/bots/artifacts/${linkedArt.id}/raw`)
  assert.equal(fullRes.status, 200)
  assert.equal(fullRes.headers.get('content-type'), 'video/mp4')
  assert.equal(fullRes.headers.get('accept-ranges'), 'bytes')
  assert.equal(await fullRes.text(), mp4Bytes.toString('utf8'))

  // 5.2 GET /raw 206 Partial Content（Range 拖拽）
  const rangeRes = await fetch(`${base}/api/bots/artifacts/${linkedArt.id}/raw`, {
    headers: { Range: 'bytes=4-11' },
  })
  assert.equal(rangeRes.status, 206)
  assert.equal(rangeRes.headers.get('content-range'), `bytes 4-11/${mp4Bytes.length}`)
  assert.equal(rangeRes.headers.get('content-length'), '8')
  assert.equal(await rangeRes.text(), '456789AB')

  // 5.3 GET /raw 懒落盘存量数据
  const legacyRes = await fetch(`${base}/api/bots/artifacts/${legacyId}/raw`)
  assert.equal(legacyRes.status, 200)
  assert.equal(legacyRes.headers.get('content-type'), 'text/markdown; charset=utf-8')
  assert.equal(await legacyRes.text(), '# 存量数据\n\n懒落盘成功！')
  assert.equal(fs.existsSync(legacyBefore.filePath), true, '读取 /raw 后存量数据应已懒落盘')

  // 5.4 GET /raw 404
  const notFoundRaw = await fetch(`${base}/api/bots/artifacts/not-exist-id/raw`)
  assert.equal(notFoundRaw.status, 404)

  // 5.5 POST /api/bots/artifacts/open-folder (dryRun)
  const openRootRes = await fetch(`${base}/api/bots/artifacts/open-folder`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ dryRun: true }),
  })
  assert.equal(openRootRes.status, 200)
  const openRootJson = await openRootRes.json()
  assert.equal(openRootJson.ok, true)
  assert.equal(openRootJson.path, getBotArtifactsRoot())
  assert.equal(typeof openRootJson.revealed, 'boolean')
  assert.equal(fs.existsSync(openRootJson.path), true)

  // 5.6 POST /api/bots/artifacts/:id/open-folder (dryRun)
  const openItemFolderRes = await fetch(`${base}/api/bots/artifacts/${linkedArt.id}/open-folder`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ dryRun: true }),
  })
  assert.equal(openItemFolderRes.status, 200)
  const openItemFolderJson = await openItemFolderRes.json()
  assert.equal(openItemFolderJson.ok, true)
  assert.equal(openItemFolderJson.path, externalMp4)
  assert.equal(openItemFolderJson.revealed, process.platform === 'darwin' || process.platform === 'win32')

  // 5.7 POST /api/bots/artifacts/:id/open-file (dryRun)
  const openFileRes = await fetch(`${base}/api/bots/artifacts/${linkedArt.id}/open-file`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ dryRun: true }),
  })
  assert.equal(openFileRes.status, 200)
  const openFileJson = await openFileRes.json()
  assert.equal(openFileJson.ok, true)
  assert.equal(openFileJson.path, externalMp4)

  // 5.8 不存在 ID 返回 404
  const open404 = await fetch(`${base}/api/bots/artifacts/not-exist-id/open-file`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ dryRun: true }),
  })
  assert.equal(open404.status, 404)

  console.log('  [PASS] HTTP /raw (200/206/404/懒落盘) 与 open-folder/open-file 全部通过')
} finally {
  server.close()
  fs.rmSync(tmpDir, { recursive: true, force: true })
}

console.log('=== verify-bot-artifacts-files.mjs 全部通过 ===')
