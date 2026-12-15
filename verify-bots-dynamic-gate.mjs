import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-bots-gate-'))
process.env.SB_STATE_ROOT = tmpRoot

const { saveCustomExperts, getExpert } = await import('./server/experts.mjs')
const { setSessionBotId, getSessionBotId } = await import('./server/bot-sessions.mjs')
const { apply: applyExpertPlugin } = await import('./server/dsh-plugins/creative-expert/index.js')

try {
  saveCustomExperts([
    {
      id: 'dyn-bot',
      name: '动态测试 Bot',
      description: 'desc',
      soul: '你是动态 Bot',
      skillIds: ['skill-a'],
      toolIds: ['read_project_context'],
    },
  ])
  setSessionBotId('s-100', 'dyn-bot')
  assert.equal(getSessionBotId('s-100'), 'dyn-bot')
  assert.deepEqual(getExpert(getSessionBotId('s-100')).toolIds, ['read_project_context'])

  // Update bot tools & skills on disk without restarting host
  saveCustomExperts([
    {
      id: 'dyn-bot',
      name: '动态测试 Bot',
      description: 'desc',
      soul: '你是动态 Bot',
      skillIds: ['*'],
      toolIds: ['read_project_context', 'submit_shots'],
    },
  ])
  const reloaded = getExpert(getSessionBotId('s-100'))
  assert.deepEqual(reloaded.toolIds, ['read_project_context', 'submit_shots'])
  assert.deepEqual(reloaded.skillIds, ['*'])

  // Verify dynamic mode in creative-expert plugin skips static tools.restrict
  let restricted = false
  let hookRegistered = false
  const fakeCtx = {
    effect: (fn) => fn(),
    tools: {
      restrict: () => {
        restricted = true
      },
    },
    on: (ev) => {
      if (ev === 'tools/pre-execute') hookRegistered = true
    },
  }
  applyExpertPlugin(fakeCtx, { expertId: 'dyn-bot', toolIds: ['a'], skillIds: ['s'], dynamic: true })
  assert.equal(restricted, false, 'dynamic mode should not statically restrict tools')
  assert.equal(hookRegistered, true, 'pre-execute hook should still attach studioExpertId')

  console.log('verify-bots-dynamic-gate: ALL PASSED')
} finally {
  fs.rmSync(tmpRoot, { recursive: true, force: true })
}
