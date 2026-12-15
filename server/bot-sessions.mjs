/**
 * 创意会话 → Bot 绑定持久化。
 *
 * 按 dsh 会话 id 记录当前选中的 botId（留空表示默认无 Bot 模式）。
 * 落盘在 `<状态根>/dsh/bot-sessions.json`，重启后自动恢复。
 */
import fs from 'node:fs'
import path from 'node:path'
import { statePath } from './paths.mjs'

function sessionsFile() {
  return statePath(process.cwd(), 'dsh', 'bot-sessions.json')
}

function readAll() {
  try {
    const raw = fs.readFileSync(sessionsFile(), 'utf8')
    const parsed = JSON.parse(raw)
    return parsed && typeof parsed === 'object' ? parsed : {}
  } catch {
    return {}
  }
}

function writeAll(map) {
  const file = sessionsFile()
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, `${JSON.stringify(map, null, 2)}\n`, 'utf8')
}

export function getSessionBotId(sessionId) {
  const sid = String(sessionId || '').trim()
  if (!sid) return ''
  const map = readAll()
  return typeof map[sid] === 'string' ? map[sid] : ''
}

export function setSessionBotId(sessionId, botId) {
  const sid = String(sessionId || '').trim()
  if (!sid) throw new Error('缺少 sessionId')
  const bid = String(botId || '').trim()
  const map = readAll()
  if (!bid) delete map[sid]
  else map[sid] = bid
  writeAll(map)
  return bid
}

export function listSessionBotBindings() {
  return readAll()
}
