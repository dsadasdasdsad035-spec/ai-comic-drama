import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-bot-self-extend-'))
const tmpSkills = path.join(tmpRoot, 'skills')
process.env.SB_STATE_ROOT = tmpRoot

const { listBuiltinExperts, saveCustomExperts, getExpert } = await import('./server/experts.mjs')
const { setSessionBotId, getSessionBotId } = await import('./server/bot-sessions.mjs')
const { listMcpServers } = await import('./server/mcp-hub.mjs')
const { attachMcpToBot, attachSkillToBot } = await import('./server/bot-self-extend.mjs')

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
        result: { tools: [{ name: 'ping', description: 'Ping', inputSchema: { type: 'object' } }] },
      }),
    )
  })
})

try {
  await new Promise((resolve) => mockMcp.listen(0, '127.0.0.1', resolve))
  const port = mockMcp.address().port

  saveCustomExperts([
    {
      id: 'self-bot',
      name: '自进化 Bot',
      description: 'test',
      soul: '你是自进化 Bot',
      skillIds: [],
      toolIds: ['list_installed_skills'],
    },
  ])
  setSessionBotId('sess-self', 'self-bot')

  // 1. Dead MCP fails probe & does not persist
  const deadRes = await attachMcpToBot({
    sessionId: 'sess-self',
    server: { id: 'dead-mcp', name: 'Dead', transport: 'streamable-http', url: 'http://127.0.0.1:1/dead' },
    timeoutMs: 1000,
  })
  assert.equal(deadRes.ok, false)
  assert.equal(listMcpServers().length, 0)

  // 2. Healthy MCP passes probe, persists & binds to bot
  const okMcp = await attachMcpToBot({
    sessionId: 'sess-self',
    server: { id: 'live-mcp', name: 'Live', transport: 'streamable-http', url: `http://127.0.0.1:${port}/mcp` },
  })
  assert.equal(okMcp.ok, true)
  assert.deepEqual(getExpert('self-bot').mcpServerIds, ['live-mcp'])

  // 3. Create & bind skill (writes SKILL.md & updates skillIds)
  const okSkill = await attachSkillToBot({
    sessionId: 'sess-self',
    skillId: 'storyboard-review',
    content: '# 分镜审稿规范\n- 检查镜头连贯性',
    skillsRoot: tmpSkills,
  })
  assert.equal(okSkill.ok, true)
  assert.ok(fs.existsSync(path.join(tmpSkills, 'storyboard-review', 'SKILL.md')))
  assert.deepEqual(getExpert('self-bot').skillIds, ['storyboard-review'])

  // 4. Invalid skillId rejected (path traversal)
  const badSkill = await attachSkillToBot({
    sessionId: 'sess-self',
    skillId: '../evil',
    content: 'bad',
    skillsRoot: tmpSkills,
  })
  assert.equal(badSkill.ok, false)

  // 5. Builtin template protected with autoFork
  const builtins = listBuiltinExperts()
  if (builtins.length) {
    const tpl = builtins[0]
    setSessionBotId('sess-builtin', tpl.id)
    const denied = await attachSkillToBot({
      sessionId: 'sess-builtin',
      skillId: 'storyboard-review',
      autoFork: false,
      skillsRoot: tmpSkills,
    })
    assert.equal(denied.ok, false)

    const forked = await attachSkillToBot({
      sessionId: 'sess-builtin',
      skillId: 'storyboard-review',
      autoFork: true,
      skillsRoot: tmpSkills,
    })
    assert.equal(forked.ok, true)
    assert.equal(forked.forkedFrom, tpl.id)
    assert.notEqual(forked.botId, tpl.id)
    assert.equal(getSessionBotId('sess-builtin'), forked.botId)
  }

  console.log('verify-bot-self-extend: ALL PASSED')
} finally {
  mockMcp.close()
  fs.rmSync(tmpRoot, { recursive: true, force: true })
}
