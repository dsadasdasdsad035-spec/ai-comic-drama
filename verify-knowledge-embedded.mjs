/**
 * 内置知识库端到端自测（零外部服务、零 Docker）。
 *
 * 运行方式：
 *   ./desktop/bin/node verify-knowledge-embedded.mjs
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-kb-embedded-'))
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
process.env.BILLING_ADMIN_EMAIL = 'kb-admin@example.com'
delete process.env.ANYTHINGLLM_BASE_URL
delete process.env.ANYTHINGLLM_API_KEY
delete process.env.SB_BILLING_REMOTE_BASE

const { createAppHandler } = await import('./server-build/app.mjs')
const handler = createAppHandler({ root: projectsDir })
const server = http.createServer(handler)

await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
const { port } = server.address()
const base = `http://127.0.0.1:${port}`

let adminCookie = ''

async function reqJson(urlPath, init = {}) {
  const headers = { ...(init.headers || {}) }
  if (adminCookie && !headers.Cookie && !headers.cookie) {
    headers.Cookie = adminCookie
  }
  const res = await fetch(`${base}${urlPath}`, { ...init, headers })
  const data = await res.json()
  return { status: res.status, data, headers: res.headers }
}

async function setupAdminSession() {
  await reqJson('/api/auth/register', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'kb-admin@example.com', password: 'AdminPassword123!' }),
  })
  const db = new DatabaseSync(process.env.BILLING_DB_PATH)
  db.prepare("UPDATE users SET role = 'admin', email_verified_at = datetime('now') WHERE email = ?").run(
    'kb-admin@example.com',
  )
  db.close()
  const login = await reqJson('/api/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'kb-admin@example.com', password: 'AdminPassword123!' }),
  })
  assert.equal(login.status, 200)
  adminCookie = String(login.headers.get('set-cookie') || '').split(';')[0]
  assert.ok(adminCookie.startsWith('sb_session='))
}

let passed = 0
function ok(label) {
  passed += 1
  console.log(`  ✓ ${label}`)
}

try {
  console.log('[verify-knowledge-embedded] 开始端到端自测...')
  await setupAdminSession()

  // 1. 健康检查与设置
  const health = await reqJson('/api/knowledge/health')
  assert.equal(health.status, 200)
  assert.equal(health.data.ok, true)
  assert.equal(health.data.mode, 'embedded')
  assert.equal(health.data.status, 'online')
  ok('健康检查 GET /api/knowledge/health (mode=embedded, online)')

  const settings = await reqJson('/api/knowledge/settings')
  assert.equal(settings.status, 200)
  assert.equal(settings.data.ok, true)
  assert.equal(settings.data.enabled, true)
  assert.equal(settings.data.builtin, true)
  assert.equal(settings.data.mode, 'embedded')
  ok('设置检查 GET /api/knowledge/settings (enabled=true, mode=embedded)')

  const testRes = await reqJson('/api/knowledge/test', { method: 'POST' })
  assert.equal(testRes.status, 200)
  assert.equal(testRes.data.ok, true)
  assert.equal(testRes.data.mode, 'embedded')
  assert.equal(testRes.data.authenticated, true)
  ok('连接测试 POST /api/knowledge/test')

  const typesRes = await reqJson('/api/knowledge/accepted-types')
  assert.equal(typesRes.status, 200)
  assert.equal(typesRes.data.ok, true)
  for (const ext of ['.md', '.txt', '.json', '.csv', '.html', '.pdf', '.docx', '.xlsx', '.xls']) {
    assert.ok(typesRes.data.extensions.includes(ext), `缺少扩展名 ${ext}`)
  }
  ok('支持类型 GET /api/knowledge/accepted-types')

  // 2. 新建知识库
  const createRes = await reqJson('/api/knowledge/bases', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: '测试剧本库' }),
  })
  assert.equal(createRes.status, 200)
  assert.equal(createRes.data.ok, true)
  const kbId = createRes.data.base.id
  assert.ok(kbId)
  assert.equal(createRes.data.base.name, '测试剧本库')
  ok(`新建知识库 POST /api/knowledge/bases (id=${kbId})`)

  // 3. 重命名知识库
  const renameRes = await reqJson(`/api/knowledge/bases/${encodeURIComponent(kbId)}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: '世界观设定集' }),
  })
  assert.equal(renameRes.status, 200)
  assert.equal(renameRes.data.ok, true)
  assert.equal(renameRes.data.base.name, '世界观设定集')
  ok('重命名知识库 PATCH /api/knowledge/bases/:id')

  // 4. 上传文档（md + html）
  const mdContent = [
    '# 赛博长安设定集',
    '',
    '主角林墨是一名穿梭于霓虹朱雀大街的机械画师，随身携带青铜罗盘。',
    '关键组织：天机阁负责维护城市算力塔，暗影会企图篡改核心协议。',
    'CodeName: Project-Neon-ChangAn.',
  ].join('\n')

  const upMd = await reqJson(
    `/api/knowledge/upload?kbId=${encodeURIComponent(kbId)}&filename=${encodeURIComponent('setting.md')}`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'text/markdown' },
      body: mdContent,
    },
  )
  assert.equal(upMd.status, 200)
  assert.equal(upMd.data.ok, true)
  assert.equal(upMd.data.documents.length, 1)
  const mdLoc = upMd.data.documents[0].location
  assert.ok(mdLoc)
  assert.ok(upMd.data.documents[0].wordCount > 10)
  ok('上传 Markdown 文档 POST /api/knowledge/upload')

  const htmlContent = `<html><head><style>body{color:red}</style><script>alert(1)</script></head><body><h1>角色表</h1><p>反派玄冥掌控着地下黑市与能源管道。</p></body></html>`
  const upHtml = await reqJson(
    `/api/knowledge/upload?kbId=${encodeURIComponent(kbId)}&filename=${encodeURIComponent('roles.html')}`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'text/html' },
      body: htmlContent,
    },
  )
  assert.equal(upHtml.status, 200)
  assert.equal(upHtml.data.ok, true)
  const htmlLoc = upHtml.data.documents[0].location
  ok('上传 HTML 文档并提取纯文本 POST /api/knowledge/upload')

  // 5. 文档列表
  const docsRes = await reqJson(`/api/knowledge/docs?kbId=${encodeURIComponent(kbId)}`)
  assert.equal(docsRes.status, 200)
  assert.equal(docsRes.data.ok, true)
  assert.equal(docsRes.data.docCount, 2)
  assert.equal(docsRes.data.documents.length, 2)
  ok('文档列表 GET /api/knowledge/docs (docCount=2)')

  // 6. 关键词检索（中文 + 英文）
  const searchZh = await reqJson('/api/knowledge/search', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ kbId, query: '青铜罗盘 天机阁', topN: 5 }),
  })
  assert.equal(searchZh.status, 200)
  assert.equal(searchZh.data.ok, true)
  assert.ok(searchZh.data.hits.length >= 1)
  assert.equal(searchZh.data.hits[0].title, 'setting.md')
  assert.ok(searchZh.data.hits[0].score > 0)
  ok('中文关键词检索 POST /api/knowledge/search')

  const searchEn = await reqJson('/api/knowledge/search', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ kbId, query: 'Neon ChangAn', topN: 5 }),
  })
  assert.equal(searchEn.status, 200)
  assert.ok(searchEn.data.hits.length >= 1)
  assert.equal(searchEn.data.hits[0].title, 'setting.md')
  ok('英文关键词检索 POST /api/knowledge/search')

  // 7. 读取单文档全文（并验证 HTML 标签已剥离）
  const readHtml = await reqJson(
    `/api/knowledge/doc?kbId=${encodeURIComponent(kbId)}&docName=${encodeURIComponent(htmlLoc)}`,
  )
  assert.equal(readHtml.status, 200)
  assert.equal(readHtml.data.ok, true)
  assert.ok(readHtml.data.text.includes('反派玄冥'))
  assert.ok(!readHtml.data.text.includes('alert(1)'))
  ok('读取文档全文 GET /api/knowledge/doc')

  // 8. 会话选库与按 sessionId 检索
  const sessionId = 'test-session-001'
  const bindRes = await reqJson('/api/knowledge/session-kb', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ sessionId, kbId }),
  })
  assert.equal(bindRes.status, 200)
  const searchBySession = await reqJson('/api/knowledge/search', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ sessionId, query: '玄冥' }),
  })
  assert.equal(searchBySession.status, 200)
  assert.ok(searchBySession.data.hits.length >= 1)
  assert.equal(searchBySession.data.hits[0].title, 'roles.html')
  ok('会话绑定与按 sessionId 检索')

  // 9. 移出文档 + 彻底删除文档
  const removeRes = await reqJson('/api/knowledge/remove', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ kbId, locations: [mdLoc] }),
  })
  assert.equal(removeRes.status, 200)
  assert.equal(removeRes.data.removed, 1)

  const purgeRes = await reqJson('/api/knowledge/purge', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ locations: [htmlLoc] }),
  })
  assert.equal(purgeRes.status, 200)
  assert.equal(purgeRes.data.purged, 1)

  const docsAfter = await reqJson(`/api/knowledge/docs?kbId=${encodeURIComponent(kbId)}`)
  assert.equal(docsAfter.data.docCount, 0)
  ok('移出与彻底删除文档 POST /api/knowledge/remove & /purge')

  // 10. 删除知识库
  const delRes = await reqJson(`/api/knowledge/bases/${encodeURIComponent(kbId)}`, {
    method: 'DELETE',
  })
  assert.equal(delRes.status, 200)
  assert.equal(delRes.data.ok, true)
  assert.equal(delRes.data.deleted, true)
  assert.deepEqual(delRes.data.warnings, [])

  const listAfter = await reqJson('/api/knowledge/bases')
  assert.equal(listAfter.data.bases.length, 0)
  ok('删除知识库 DELETE /api/knowledge/bases/:id')

  console.log(`[verify-knowledge-embedded] 全部 ${passed} 项断言通过！`)
} finally {
  server.close()
  fs.rmSync(tmpRoot, { recursive: true, force: true })
}
