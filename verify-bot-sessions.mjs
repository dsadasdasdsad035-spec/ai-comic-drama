import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-bot-sessions-'))
process.env.SB_STATE_ROOT = tmpRoot

const { getSessionBotId, setSessionBotId, listSessionBotBindings } = await import('./server/bot-sessions.mjs')

try {
  assert.equal(getSessionBotId('sess-1'), '')
  setSessionBotId('sess-1', 'my-bot')
  assert.equal(getSessionBotId('sess-1'), 'my-bot')
  setSessionBotId('sess-2', 'director')
  assert.deepEqual(listSessionBotBindings(), { 'sess-1': 'my-bot', 'sess-2': 'director' })
  setSessionBotId('sess-1', '')
  assert.equal(getSessionBotId('sess-1'), '')
  assert.throws(() => setSessionBotId('', 'my-bot'))
  console.log('verify-bot-sessions: ALL PASSED')
} finally {
  fs.rmSync(tmpRoot, { recursive: true, force: true })
}
