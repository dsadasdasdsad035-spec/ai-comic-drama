/**
 * 知识库单篇文档在线预览与在线编辑保存端到端回归测试。
 *
 * 覆盖：
 * 1. 上传文档（含中文文件名）
 * 2. GET /api/knowledge/workspaces/:slug/docs/:docId 全文读取（URL 解码 + 完整字段）
 * 3. PUT /api/knowledge/workspaces/:slug/docs/:docId 仅改正文 / 改正文与标题 / 空白标题保持原样
 * 4. 磁盘文件与 SQLite 同步更新、再次 GET 与文档清单回读一致
 * 5. SQLite 检索索引（kb_chunks）实时重建：立刻搜到新关键词、不再命中已删除旧关键词（kbId 与 sessionId 双路径）
 * 6. 404（不存在的库、不存在的文档、跨库隔离、移出后）与 400/405 参数与方法校验
 * 7. 存量 SQLite 缺少 updated_at 列时的自动迁移兼容
 *
 * 运行方式：
 *   ./desktop/bin/node verify-knowledge-doc-edit.mjs
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-kb-doc-edit-'))
const projectsDir = path.join(tmpRoot, 'projects')
const stateDir = path.join(tmpRoot, 'state')
const kbDir = path.join(tmpRoot, 'knowledge')
fs.mkdirSync(projectsDir, { recursive: true })
fs.mkdirSync(stateDir, { recursive: true })
fs.mkdirSync(kbDir, { recursive: true })

process.env.SB_PROJECTS_DIR = projectsDir
process.env.SB_STATE_ROOT = stateDir
process.env.SB_KNOWLEDGE_DATA_DIR = kbDir
process.env.BILLING_DB_PATH = path.join(stateDir, 'billing.sqlite')
process.env.BILLING_ADMIN_EMAIL = 'kb-doc-admin@example.com'
delete process.env.ANYTHINGLLM_BASE_URL
delete process.env.ANYTHINGLLM_API_KEY
delete process.env.SB_BILLING_REMOTE_BASE

const { createAppHandler } = await import('./server-build/app.mjs')
const { createEmbeddedKnowledgeClient } = await import('./server/knowledge-embedded.mjs')
const handler = createAppHandler({ root: projectsDir })
const server = http.createServer(handler)

await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
const { port } = server.address()
const base = `http://127.0.0.1:${port}`

let adminCookie = ''
let memberCookie = ''

async function reqJson(urlPath, init = {}) {
  const { auth = 'admin', ...fetchInit } = init
  const headers = { ...(fetchInit.headers || {}) }
  if (auth === 'admin' && adminCookie && !headers.Cookie && !headers.cookie) {
    headers.Cookie = adminCookie
  } else if (auth === 'member' && memberCookie && !headers.Cookie && !headers.cookie) {
    headers.Cookie = memberCookie
  }
  const res = await fetch(`${base}${urlPath}`, { ...fetchInit, headers })
  const data = await res.json()
  return { status: res.status, data, headers: res.headers }
}

async function setupAuthSessions() {
  for (const [email, role] of [
    ['kb-doc-admin@example.com', 'admin'],
    ['kb-doc-member@example.com', 'member'],
  ]) {
    await reqJson('/api/auth/register', {
      auth: 'none',
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password: 'Password123!' }),
    })
    const db = new DatabaseSync(process.env.BILLING_DB_PATH)
    db.prepare("UPDATE users SET role = ?, email_verified_at = datetime('now') WHERE email = ?").run(
      role,
      email,
    )
    db.close()
    const login = await reqJson('/api/auth/login', {
      auth: 'none',
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password: 'Password123!' }),
    })
    assert.equal(login.status, 200)
    const cookie = String(login.headers.get('set-cookie') || '').split(';')[0]
    assert.ok(cookie.startsWith('sb_session='))
    if (role === 'admin') adminCookie = cookie
    else memberCookie = cookie
  }
}

let passed = 0
function ok(label) {
  passed += 1
  console.log(`  ✓ ${label}`)
}

try {
  console.log('[verify-knowledge-doc-edit] 开始知识库文档在线预览与编辑回归测试...')
  await setupAuthSessions()

  // 1. 创建两个知识库（用于主流程 + 跨库隔离测试）
  const createWs1 = await reqJson('/api/knowledge/bases', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: '在线编辑主库' }),
  })
  assert.equal(createWs1.status, 200)
  assert.equal(createWs1.data.ok, true)
  const kb1 = createWs1.data.base
  assert.ok(kb1.id && kb1.upstreamSlug)

  const createWs2 = await reqJson('/api/knowledge/bases', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: '隔离对照库' }),
  })
  assert.equal(createWs2.status, 200)
  const kb2 = createWs2.data.base
  assert.ok(kb2.id && kb2.upstreamSlug)
  ok('创建两个独立知识库')

  // 2. 上传中文文件名文档
  const initialContent = [
    '# 星穹纪元设定初稿',
    '',
    '旧词验证：主角沈渊佩戴赤铜怀表，隶属星象局。',
    'OldToken: LegacyOrbitAlpha',
  ].join('\n')

  const uploadRes = await reqJson(
    `/api/knowledge/upload?kbId=${encodeURIComponent(kb1.id)}&filename=${encodeURIComponent('世界观 初稿.md')}`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'text/markdown' },
      body: initialContent,
    },
  )
  assert.equal(uploadRes.status, 200)
  assert.equal(uploadRes.data.ok, true)
  assert.equal(uploadRes.data.documents.length, 1)
  const docLoc = uploadRes.data.documents[0].location
  assert.ok(docLoc.startsWith('embedded-docs/'))
  ok(`上传中文文件名文档 (${docLoc})`)

  // 3. GET /api/knowledge/workspaces/:slug/docs/:docId（带 URL 编码 %2F 与中文，对齐读接口无需管理员权限）
  const encodedSlug = encodeURIComponent(kb1.upstreamSlug)
  const encodedDocId = encodeURIComponent(docLoc)
  const getInitial = await reqJson(`/api/knowledge/workspaces/${encodedSlug}/docs/${encodedDocId}`, {
    auth: 'none',
  })
  assert.equal(getInitial.status, 200)
  assert.equal(getInitial.data.ok, true)
  assert.equal(getInitial.data.id, docLoc)
  assert.equal(getInitial.data.docId, docLoc)
  assert.equal(getInitial.data.location, docLoc)
  assert.equal(getInitial.data.slug, kb1.upstreamSlug)
  assert.equal(getInitial.data.kbId, kb1.id)
  assert.equal(getInitial.data.title, '世界观 初稿.md')
  assert.ok(typeof getInitial.data.filename === 'string' && getInitial.data.filename.length > 0)
  assert.equal(getInitial.data.content, initialContent)
  assert.equal(getInitial.data.text, initialContent)
  assert.equal(getInitial.data.size, Buffer.byteLength(initialContent, 'utf8'))
  assert.ok(getInitial.data.wordCount > 10)
  assert.ok(
    typeof getInitial.data.updatedAt === 'string' && !Number.isNaN(Date.parse(getInitial.data.updatedAt)),
    `updatedAt 应为合法 ISO 时间，实际：${getInitial.data.updatedAt}`,
  )
  ok('GET 单篇文档全文与完整字段断言 (id/title/content/size/updatedAt/兼容字段)')

  // 3.1 兼容用 kbId 作为 :slug、用 file_path 作为 :docId 读取
  const getByKbIdAndFile = await reqJson(
    `/api/knowledge/workspaces/${encodeURIComponent(kb1.id)}/docs/${encodeURIComponent(getInitial.data.filename)}`,
  )
  assert.equal(getByKbIdAndFile.status, 200)
  assert.equal(getByKbIdAndFile.data.id, docLoc)
  assert.equal(getByKbIdAndFile.data.content, initialContent)
  ok('GET 兼容 kbId 与 file_path 寻址')

  // 4. 编辑前检索应命中旧词
  const searchBefore = await reqJson('/api/knowledge/search', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ kbId: kb1.id, query: '赤铜怀表 LegacyOrbitAlpha' }),
  })
  assert.equal(searchBefore.status, 200)
  assert.ok(searchBefore.data.hits.length >= 1)
  ok('编辑前检索命中旧关键词')

  // 4.5 鉴权断言：未登录 PUT -> 401，普通成员 PUT -> 403
  const unauthPut = await reqJson(`/api/knowledge/workspaces/${encodedSlug}/docs/${encodedDocId}`, {
    auth: 'none',
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ content: 'should-reject' }),
  })
  assert.equal(unauthPut.status, 401)
  assert.equal(unauthPut.data.ok, false)

  const memberPut = await reqJson(`/api/knowledge/workspaces/${encodedSlug}/docs/${encodedDocId}`, {
    auth: 'member',
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ content: 'should-reject' }),
  })
  assert.equal(memberPut.status, 403)
  assert.equal(memberPut.data.ok, false)
  ok('PUT 鉴权守卫：未登录 401、普通成员 403（GET 读接口允许普通访问）')

  // 5. PUT 仅更新 content（空白 title 不覆盖原标题）
  const contentV2 = [
    '# 星穹纪元设定修订版',
    '',
    '新增内容：主角改为使用白玉星盘，隶属潮汐议会。',
    'NewToken: QuantumTideBeta',
  ].join('\n')

  const putContentOnly = await reqJson(`/api/knowledge/workspaces/${encodedSlug}/docs/${encodedDocId}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ content: contentV2, title: '   ' }),
  })
  assert.equal(putContentOnly.status, 200)
  assert.equal(putContentOnly.data.ok, true)
  assert.equal(putContentOnly.data.id, docLoc)
  assert.equal(putContentOnly.data.title, '世界观 初稿.md')
  assert.equal(putContentOnly.data.content, contentV2)
  assert.equal(putContentOnly.data.size, Buffer.byteLength(contentV2, 'utf8'))
  assert.ok(Date.parse(putContentOnly.data.updatedAt) > Date.parse(getInitial.data.updatedAt))
  ok('PUT 仅更新正文且空白 title 保留原标题')

  // 6. PUT 同时更新 content 与非空 title
  const contentV3 = [
    '# 星穹纪元终稿',
    '',
    '终稿设定：秘银棱镜驱动浮空灯塔，守望者联盟镇守北境裂隙。',
    'FinalToken: MithrilBeaconGamma',
  ].join('\n')
  const newTitle = '世界观 终稿.md'

  const putBoth = await reqJson(`/api/knowledge/workspaces/${encodedSlug}/docs/${encodedDocId}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ content: contentV3, title: `  ${newTitle}  ` }),
  })
  assert.equal(putBoth.status, 200)
  assert.equal(putBoth.data.ok, true)
  assert.equal(putBoth.data.id, docLoc)
  assert.equal(putBoth.data.title, newTitle)
  assert.equal(putBoth.data.content, contentV3)
  assert.equal(putBoth.data.size, Buffer.byteLength(contentV3, 'utf8'))
  assert.ok(Date.parse(putBoth.data.updatedAt) > Date.parse(putContentOnly.data.updatedAt))
  ok('PUT 同时更新正文与标题并推进 updatedAt')

  // 7. 磁盘文件已同步更新
  const diskFile = path.join(kbDir, 'files', putBoth.data.filename)
  assert.equal(fs.readFileSync(diskFile, 'utf8'), contentV3)
  ok('磁盘文档文件与最新正文一致')

  // 8. 再次 GET 单篇文档与文档清单均返回最新内容与元数据
  const getAfter = await reqJson(`/api/knowledge/workspaces/${encodedSlug}/docs/${encodedDocId}`)
  assert.equal(getAfter.status, 200)
  assert.equal(getAfter.data.title, newTitle)
  assert.equal(getAfter.data.content, contentV3)
  assert.equal(getAfter.data.size, Buffer.byteLength(contentV3, 'utf8'))
  assert.equal(getAfter.data.updatedAt, putBoth.data.updatedAt)

  const listAfter = await reqJson(`/api/knowledge/docs?kbId=${encodeURIComponent(kb1.id)}`)
  assert.equal(listAfter.status, 200)
  assert.equal(listAfter.data.documents.length, 1)
  assert.equal(listAfter.data.documents[0].title, newTitle)
  assert.equal(listAfter.data.documents[0].size, Buffer.byteLength(contentV3, 'utf8'))
  assert.equal(listAfter.data.documents[0].updatedAt, putBoth.data.updatedAt)
  ok('再次 GET 单篇文档与列表接口均反映最新内容、标题、size 与 updatedAt')

  // 9. 检索接口实时索引验证：立刻搜到新关键词、不再命中已删除旧关键词
  const sessionId = 'doc-edit-session-01'
  const bindRes = await reqJson('/api/knowledge/session-kb', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ sessionId, kbId: kb1.id }),
  })
  assert.equal(bindRes.status, 200)

  const searchNewZh = await reqJson('/api/knowledge/search', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ kbId: kb1.id, query: '秘银棱镜 浮空灯塔' }),
  })
  assert.equal(searchNewZh.status, 200)
  assert.ok(searchNewZh.data.hits.length >= 1, '应立刻命中新中文关键词')
  assert.equal(searchNewZh.data.hits[0].title, newTitle)
  assert.ok(searchNewZh.data.hits[0].text.includes('秘银棱镜'))

  const searchNewEnBySession = await reqJson('/api/knowledge/search', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ sessionId, query: 'MithrilBeaconGamma' }),
  })
  assert.equal(searchNewEnBySession.status, 200)
  assert.ok(searchNewEnBySession.data.hits.length >= 1, '会话检索应立刻命中新英文关键词')
  assert.equal(searchNewEnBySession.data.hits[0].title, newTitle)

  for (const oldQuery of ['赤铜怀表', '星象局', 'LegacyOrbitAlpha', '白玉星盘', 'QuantumTideBeta']) {
    const searchOld = await reqJson('/api/knowledge/search', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ kbId: kb1.id, query: oldQuery }),
    })
    assert.equal(searchOld.status, 200)
    assert.equal(
      searchOld.data.hits.length,
      0,
      `已删除旧词「${oldQuery}」不应再被搜到，实际命中 ${searchOld.data.hits.length} 条`,
    )
  }
  ok('检索索引实时重建：新词立刻命中且已删除旧词 0 命中（kbId + sessionId）')

  // 10. 404 与跨库隔离断言
  const missingWsGet = await reqJson(
    `/api/knowledge/workspaces/non-existent-ws/docs/${encodedDocId}`,
  )
  assert.equal(missingWsGet.status, 404)
  assert.equal(missingWsGet.data.ok, false)

  const missingWsPut = await reqJson(
    `/api/knowledge/workspaces/non-existent-ws/docs/${encodedDocId}`,
    {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ content: 'hello' }),
    },
  )
  assert.equal(missingWsPut.status, 404)
  assert.equal(missingWsPut.data.ok, false)

  const missingDocGet = await reqJson(
    `/api/knowledge/workspaces/${encodedSlug}/docs/${encodeURIComponent('embedded-docs/no-such-doc.md')}`,
  )
  assert.equal(missingDocGet.status, 404)
  assert.equal(missingDocGet.data.ok, false)
  assert.match(missingDocGet.data.message, /文档/)

  const missingDocPut = await reqJson(
    `/api/knowledge/workspaces/${encodedSlug}/docs/${encodeURIComponent('embedded-docs/no-such-doc.md')}`,
    {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ content: 'hello' }),
    },
  )
  assert.equal(missingDocPut.status, 404)
  assert.equal(missingDocPut.data.ok, false)

  // 跨库隔离：kb1 的文档不能通过 kb2 的 slug 读取或修改
  const crossWsGet = await reqJson(
    `/api/knowledge/workspaces/${encodeURIComponent(kb2.upstreamSlug)}/docs/${encodedDocId}`,
  )
  assert.equal(crossWsGet.status, 404)
  assert.equal(crossWsGet.data.ok, false)

  const crossWsPut = await reqJson(
    `/api/knowledge/workspaces/${encodeURIComponent(kb2.upstreamSlug)}/docs/${encodedDocId}`,
    {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ content: 'cross-workspace-tamper' }),
    },
  )
  assert.equal(crossWsPut.status, 404)
  assert.equal(crossWsPut.data.ok, false)
  ok('404 校验与跨库隔离（不存在库/文档、跨库 GET/PUT 均返回 404）')

  // 11. 400 / 405 参数校验断言
  const badJsonPut = await reqJson(`/api/knowledge/workspaces/${encodedSlug}/docs/${encodedDocId}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: '{not-valid-json',
  })
  assert.equal(badJsonPut.status, 400)
  assert.equal(badJsonPut.data.ok, false)

  const arrayBodyPut = await reqJson(`/api/knowledge/workspaces/${encodedSlug}/docs/${encodedDocId}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(['invalid']),
  })
  assert.equal(arrayBodyPut.status, 400)

  const missingContentPut = await reqJson(
    `/api/knowledge/workspaces/${encodedSlug}/docs/${encodedDocId}`,
    {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'only-title.md' }),
    },
  )
  assert.equal(missingContentPut.status, 400)

  const nonStringContentPut = await reqJson(
    `/api/knowledge/workspaces/${encodedSlug}/docs/${encodedDocId}`,
    {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ content: 12345 }),
    },
  )
  assert.equal(nonStringContentPut.status, 400)

  const nonStringTitlePut = await reqJson(
    `/api/knowledge/workspaces/${encodedSlug}/docs/${encodedDocId}`,
    {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ content: 'valid', title: 999 }),
    },
  )
  assert.equal(nonStringTitlePut.status, 400)

  const badEncodingGet = await reqJson(
    `/api/knowledge/workspaces/${encodedSlug}/docs/%E0%A4%A`,
  )
  assert.equal(badEncodingGet.status, 400)

  const wrongMethod = await reqJson(
    `/api/knowledge/workspaces/${encodedSlug}/docs/${encodedDocId}`,
    { method: 'DELETE' },
  )
  assert.equal(wrongMethod.status, 405)
  assert.equal(wrongMethod.data.ok, false)
  ok('400 / 405 参数校验与非法编码/方法拦截')

  // 12. 移出文档后再次 GET / PUT 应返回 404
  const removeRes = await reqJson('/api/knowledge/remove', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ kbId: kb1.id, locations: [docLoc] }),
  })
  assert.equal(removeRes.status, 200)
  const afterRemoveGet = await reqJson(`/api/knowledge/workspaces/${encodedSlug}/docs/${encodedDocId}`)
  assert.equal(afterRemoveGet.status, 404)
  ok('移出文档后 GET 返回 404')

  // 13. 存量旧库缺少 updated_at 列时的自动迁移验证
  const legacyDir = path.join(tmpRoot, 'legacy-kb')
  fs.mkdirSync(path.join(legacyDir, 'files'), { recursive: true })
  const legacyDb = new DatabaseSync(path.join(legacyDir, 'knowledge.sqlite'))
  legacyDb.exec(`
    CREATE TABLE kb_workspaces (
      slug TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );
    CREATE TABLE kb_documents (
      location TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      mime TEXT NOT NULL DEFAULT '',
      ext TEXT NOT NULL DEFAULT '',
      file_path TEXT NOT NULL,
      content TEXT NOT NULL,
      word_count INTEGER NOT NULL DEFAULT 0,
      size_bytes INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL
    );
    CREATE TABLE kb_workspace_docs (
      workspace_slug TEXT NOT NULL,
      doc_location TEXT NOT NULL,
      added_at INTEGER NOT NULL,
      PRIMARY KEY (workspace_slug, doc_location)
    );
    CREATE TABLE kb_chunks (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      doc_location TEXT NOT NULL,
      chunk_index INTEGER NOT NULL,
      content TEXT NOT NULL
    );
  `)
  const createdTs = Date.now() - 60_000
  fs.writeFileSync(path.join(legacyDir, 'files', 'legacy.txt'), '旧库正文旧词')
  legacyDb
    .prepare('INSERT INTO kb_workspaces (slug, name, created_at) VALUES (?, ?, ?)')
    .run('kb-legacy', '旧库', createdTs)
  legacyDb
    .prepare(
      `INSERT INTO kb_documents
        (location, title, mime, ext, file_path, content, word_count, size_bytes, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      'embedded-docs/legacy.txt',
      'legacy.txt',
      'text/plain',
      '.txt',
      'legacy.txt',
      '旧库正文旧词',
      6,
      Buffer.byteLength('旧库正文旧词', 'utf8'),
      createdTs,
    )
  legacyDb
    .prepare('INSERT INTO kb_workspace_docs (workspace_slug, doc_location, added_at) VALUES (?, ?, ?)')
    .run('kb-legacy', 'embedded-docs/legacy.txt', createdTs)
  legacyDb
    .prepare('INSERT INTO kb_chunks (doc_location, chunk_index, content) VALUES (?, ?, ?)')
    .run('embedded-docs/legacy.txt', 0, '旧库正文旧词')
  legacyDb.close()

  const legacyClient = createEmbeddedKnowledgeClient({ dataDir: legacyDir })
  try {
    const legacyDoc = await legacyClient.getWorkspaceDoc('kb-legacy', 'embedded-docs/legacy.txt')
    assert.equal(legacyDoc.updatedAt, new Date(createdTs).toISOString())
    const legacyUpdated = await legacyClient.updateWorkspaceDoc(
      'kb-legacy',
      'embedded-docs/legacy.txt',
      { content: '旧库迁移后新词' },
    )
    assert.ok(Date.parse(legacyUpdated.updatedAt) > createdTs)
    const legacyHitsNew = await legacyClient.search('kb-legacy', '迁移后新词')
    const legacyHitsOld = await legacyClient.search('kb-legacy', '正文旧词')
    assert.equal(legacyHitsNew.length, 1)
    assert.equal(legacyHitsOld.length, 0)
  } finally {
    legacyClient.close()
  }
  ok('存量 SQLite 自动补齐 updated_at 并支持编辑与实时索引重建')

  console.log(`[verify-knowledge-doc-edit] 全部 ${passed} 项断言通过！`)
} finally {
  server.close()
  fs.rmSync(tmpRoot, { recursive: true, force: true })
}
