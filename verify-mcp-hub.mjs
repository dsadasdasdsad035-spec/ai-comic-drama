import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-mcp-hub-'))
process.env.SB_STATE_ROOT = tmpRoot

const {
  upsertMcpServer,
  listMcpServers,
  testMcpServer,
  listMcpToolsForBot,
  callMcpTool,
  deleteMcpServer,
} = await import('./server/mcp-hub.mjs')

const mockServer = http.createServer((req, res) => {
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
          result: { tools: [{ name: 'echo', description: 'Echo text', inputSchema: { type: 'object' } }] },
        }),
      )
      return
    }
    if (rpc.method === 'tools/call') {
      res.end(
        JSON.stringify({
          jsonrpc: '2.0',
          id: rpc.id,
          result: { content: [{ type: 'text', text: `echo:${rpc.params?.arguments?.msg || ''}` }] },
        }),
      )
      return
    }
    res.end(JSON.stringify({ jsonrpc: '2.0', id: rpc.id, error: { code: -32601, message: 'Method not found' } }))
  })
})

try {
  await new Promise((resolve) => mockServer.listen(0, '127.0.0.1', resolve))
  const port = mockServer.address().port
  const url = `http://127.0.0.1:${port}/mcp`

  upsertMcpServer({ id: 's1', name: 'Mock MCP', transport: 'streamable-http', url })
  upsertMcpServer({ id: 's2', name: 'Broken MCP', transport: 'streamable-http', url: 'http://127.0.0.1:1/dead' })
  assert.equal(listMcpServers().length, 2)

  // Test connection
  const t1 = await testMcpServer('s1')
  assert.equal(t1.ok, true)
  assert.equal(t1.tools[0].qualifiedName, 'mcp:s1:echo')

  // Bot whitelist isolation
  const listed = await listMcpToolsForBot(['s1'])
  assert.equal(listed.tools.length, 1)
  assert.equal(listed.errors.length, 0)

  const denied = await callMcpTool({ serverId: 's2', toolName: 'echo', allowedServerIds: ['s1'] })
  assert.equal(denied.ok, false)
  assert.match(denied.error, /未授权/)

  // Valid call
  const okCall = await callMcpTool({ serverId: 's1', toolName: 'echo', args: { msg: 'hello' }, allowedServerIds: ['s1'] })
  assert.equal(okCall.ok, true)
  assert.equal(okCall.result.content[0].text, 'echo:hello')

  // Failure isolation on dead server
  const deadCall = await callMcpTool({ serverId: 's2', toolName: 'echo', allowedServerIds: ['s2'], timeoutMs: 1000 })
  assert.equal(deadCall.ok, false)
  assert.equal(deadCall.retryable, true)

  deleteMcpServer('s2')
  assert.equal(listMcpServers().length, 1)

  console.log('verify-mcp-hub: ALL PASSED')
} finally {
  mockServer.close()
  fs.rmSync(tmpRoot, { recursive: true, force: true })
}
