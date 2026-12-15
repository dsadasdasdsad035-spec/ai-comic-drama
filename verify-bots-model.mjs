import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-bots-model-'))
process.env.SB_STATE_ROOT = tmpRoot

const {
  listBuiltinExperts,
  listAllExperts,
  saveCustomExperts,
  mergeCustomExperts,
  getExpert,
  deriveBotFromTemplate,
} = await import('./server/experts.mjs')

try {
  const builtins = listBuiltinExperts()
  assert.ok(builtins.length > 0, 'should have builtin templates')

  // 1. Derive custom bot from builtin template
  const tpl = builtins[0]
  const draft = deriveBotFromTemplate(tpl.id, { id: 'my-test-bot', name: '我的测试 Bot' })
  assert.equal(draft.id, 'my-test-bot')
  assert.equal(draft.templateId, tpl.id)
  assert.equal(draft.source, 'custom')
  assert.equal(draft.soul, tpl.soul)

  // 2. Save with new Bot capability fields
  const saved = saveCustomExperts([
    {
      ...draft,
      modelId: 'deepseek-chat',
      defaultKbId: 'kb-lore',
      mcpServerIds: ['mcp-notion', 'mcp-github'],
      canDelegateTo: ['*'],
    },
  ])
  assert.equal(saved.length, 1)
  const loaded = getExpert('my-test-bot')
  assert.equal(loaded.modelId, 'deepseek-chat')
  assert.equal(loaded.defaultKbId, 'kb-lore')
  assert.deepEqual(loaded.mcpServerIds, ['mcp-notion', 'mcp-github'])
  assert.equal(loaded.templateId, tpl.id)
  assert.deepEqual(loaded.canDelegateTo, ['*'])

  // 3. Backward-compatible legacy custom expert (no new fields)
  mergeCustomExperts([
    {
      id: 'legacy-expert',
      name: '旧专家',
      description: '无新字段',
      soul: '你是旧专家',
      skillIds: ['*'],
      toolIds: ['list_installed_skills'],
    },
  ])
  const legacy = getExpert('legacy-expert')
  assert.equal(legacy.name, '旧专家')
  assert.equal(legacy.modelId, undefined)
  assert.equal(legacy.defaultKbId, undefined)
  assert.equal(legacy.mcpServerIds, undefined)

  // 4. Builtin template id cannot be overwritten
  assert.throws(() => saveCustomExperts([{ id: tpl.id, name: 'hack', soul: 'x', skillIds: [], toolIds: [] }]))

  const all = listAllExperts()
  assert.ok(all.some((b) => b.id === 'my-test-bot'))
  assert.ok(all.some((b) => b.id === 'legacy-expert'))

  console.log('verify-bots-model: ALL PASSED')
} finally {
  fs.rmSync(tmpRoot, { recursive: true, force: true })
}
