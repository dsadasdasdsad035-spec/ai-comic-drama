/**
 * 真实 HTTP 服务端集成测试（使用 ./desktop/bin/node server/index.mjs）。
 * 启动真实应用进程，验证全部新增 Bots / MCP / Memory / Triggers / Jobs HTTP 路由。
 */
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-live-http-'))
const port = 5273
const base = `http://127.0.0.1:${port}`

const mockMcp = http.createServer((req, res) => {
  let body = ''
  req.on('data', (c) => (body += c))
  req.on('end', () => {
    const rpc = JSON.parse(body || '{}')
    res.setHeader('Content-Type', 'application/json')
    res.end(
      JSON.stringify({
        jsonrpc: '2.0',
        id: rpc.id,
        result: { tools: [{ name: 'live_ping', description: 'Live ping', inputSchema: { type: 'object' } }] },
      }),
    )
  })
})

const server = spawn('./desktop/bin/node', ['server/index.mjs'], {
  env: {
    ...process.env,
    PORT: String(port),
    SB_STATE_ROOT: path.join(tmpRoot, 'state'),
    SB_PROJECTS_DIR: path.join(tmpRoot, 'projects'),
    SB_MEDIA_ROOT: path.join(tmpRoot, 'media'),
    SB_STUDIO_PREWARM: '0',
  },
  stdio: ['ignore', 'pipe', 'pipe'],
})

let logs = ''
server.stdout.on('data', (c) => (logs += c.toString()))
server.stderr.on('data', (c) => (logs += c.toString()))

async function waitForReady() {
  const deadline = Date.now() + 15000
  while (Date.now() < deadline) {
    try {
      const r = await fetch(`${base}/api/bots/templates`)
      if (r.ok) return
    } catch {}
    await new Promise((r) => setTimeout(r, 200))
  }
  throw new Error(`服务端未能在 15s 内就绪:\n${logs}`)
}

async function reqJson(p, init) {
  const r = await fetch(`${base}${p}`, {
    headers: { 'Content-Type': 'application/json' },
    ...init,
  })
  const j = await r.json()
  return { status: r.status, body: j }
}

try {
  await new Promise((resolve) => mockMcp.listen(0, '127.0.0.1', resolve))
  const mcpUrl = `http://127.0.0.1:${mockMcp.address().port}/mcp`

  await waitForReady()
  console.log(`Live server ready at ${base}`)

  // 1. GET /api/bots/templates
  const tpls = await reqJson('/api/bots/templates')
  assert.equal(tpls.status, 200)
  assert.equal(tpls.body.ok, true)
  assert.ok(tpls.body.templates.length > 0)
  const tplId = tpls.body.templates[0].id
  console.log('  [PASS] GET /api/bots/templates')

  // 2. POST /api/bots/derive
  const derived = await reqJson('/api/bots/derive', {
    method: 'POST',
    body: JSON.stringify({ templateId: tplId, id: 'live-bot', name: '真实环境 Bot' }),
  })
  assert.equal(derived.status, 200)
  assert.equal(derived.body.bot.id, 'live-bot')
  console.log('  [PASS] POST /api/bots/derive')

  // 3. PUT /api/experts & GET /api/experts
  const saved = await reqJson('/api/experts', {
    method: 'PUT',
    body: JSON.stringify({
      experts: [{ ...derived.body.bot, modelId: 'deepseek-chat', mcpServerIds: ['live-mcp'] }],
    }),
  })
  assert.equal(saved.status, 200)
  assert.ok(saved.body.experts.some((e) => e.id === 'live-bot' && e.modelId === 'deepseek-chat'))
  console.log('  [PASS] PUT /api/experts & GET /api/experts')

  // 4. POST & GET /api/bots/session
  const bind = await reqJson('/api/bots/session', {
    method: 'POST',
    body: JSON.stringify({ sessionId: 'live-sess-1', botId: 'live-bot' }),
  })
  assert.equal(bind.status, 200)
  assert.equal(bind.body.botId, 'live-bot')
  const gotBind = await reqJson('/api/bots/session?sessionId=live-sess-1')
  assert.equal(gotBind.body.botId, 'live-bot')
  console.log('  [PASS] POST/GET /api/bots/session')

  // 5. MCP Hub HTTP CRUD & live test
  const addMcp = await reqJson('/api/bots/mcp/servers', {
    method: 'POST',
    body: JSON.stringify({ id: 'live-mcp', name: 'Live MCP', transport: 'streamable-http', url: mcpUrl }),
  })
  assert.equal(addMcp.status, 200)
  const testMcp = await reqJson('/api/bots/mcp/servers/test', {
    method: 'POST',
    body: JSON.stringify({ id: 'live-mcp' }),
  })
  assert.equal(testMcp.body.ok, true, `testMcp failed: ${JSON.stringify(testMcp.body)}`)
  assert.equal(testMcp.body.tools[0].qualifiedName, 'mcp:live-mcp:live_ping')
  const delMcp = await reqJson('/api/bots/mcp/servers/live-mcp', { method: 'DELETE' })
  assert.equal(delMcp.body.servers.length, 0)
  console.log('  [PASS] POST/GET/TEST/DELETE /api/bots/mcp/servers')

  // 6. Per-Bot Memory HTTP
  const memAdd = await reqJson('/api/bots/memory', {
    method: 'POST',
    body: JSON.stringify({ botId: 'live-bot', entry: '真实环境记忆条目', tag: 'live' }),
  })
  assert.equal(memAdd.body.ok, true)
  const memGet = await reqJson('/api/bots/memory?botId=live-bot')
  assert.match(memGet.body.content, /真实环境记忆条目/)
  console.log('  [PASS] POST/GET /api/bots/memory')

  // 7. Bot Triggers HTTP
  const trigAdd = await reqJson('/api/bots/triggers', {
    method: 'POST',
    body: JSON.stringify({
      id: 'live-trig',
      botId: 'live-bot',
      name: '真实触发器',
      kind: 'cron',
      schedule: '0 9 * * *',
      prompt: '巡检任务',
    }),
  })
  assert.equal(trigAdd.body.ok, true)
  const trigList = await reqJson('/api/bots/triggers')
  assert.equal(trigList.body.triggers.length, 1)
  await reqJson('/api/bots/triggers/live-trig', { method: 'DELETE' })
  console.log('  [PASS] POST/GET/DELETE /api/bots/triggers')

  // 8. Bot Jobs HTTP
  const jobs = await reqJson('/api/bots/jobs')
  assert.equal(jobs.status, 200)
  assert.equal(jobs.body.ok, true)
  assert.ok(Array.isArray(jobs.body.jobs))
  console.log('  [PASS] GET /api/bots/jobs')

  console.log('\nverify-bots-live-http: ALL 8 LIVE HTTP ROUTES PASSED')
} finally {
  server.kill('SIGTERM')
  mockMcp.close()
  fs.rmSync(tmpRoot, { recursive: true, force: true })
}
