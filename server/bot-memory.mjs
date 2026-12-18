/**
 * Per-Bot 分层记忆架构（P1 升级，对标 Orca Bot Memory）。
 *
 * 目录位于 `<状态根>/dsh/experts/<botId>/`：
 * - `MEMORY.md`：核心索引层（上限 8KB），每次会话启动必注入；
 * - `memory/<topic>.md`：主题详情层，按需检索；
 * - `journal/YYYY-MM.md`：归档日志层，记录已关闭 Item 与历史沉淀。
 *
 * 兼容自动迁移存量 `memory.md`，并保持既有导出（botMemoryPath/readBotMemory/
 * writeBotMemory/appendBotMemory/clearBotMemory）100% 向后兼容。
 */
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { safeExpertId } from './experts.mjs'
import { statePath } from './paths.mjs'
import { publishBotEvent } from './bot-event-bus.mjs'

function emitMemoryUpdated(botId, action, extra = {}) {
  try {
    const safeId = safeExpertId(botId)
    const payload = {
      botId: safeId,
      action: String(action || 'update'),
      ...(extra?.topic ? { topic: String(extra.topic) } : {}),
    }
    publishBotEvent({
      eventType: 'memory.updated',
      payload,
      persist: false,
    })
  } catch {
    /* ignore event bus failures */
  }
}

export const MAX_CORE_MEMORY_BYTES = 8 * 1024
const MAX_TOPIC_BYTES = 64 * 1024
const SAFE_TOPIC_RE = /^[a-zA-Z0-9\u4e00-\u9fa5][a-zA-Z0-9\u4e00-\u9fa5._-]{0,63}$/
const SAFE_MONTH_RE = /^\d{4}-\d{2}$/

function botExpertDir(botId) {
  const safe = safeExpertId(botId)
  return statePath(process.cwd(), 'dsh', 'experts', safe)
}

function legacyMemoryPath(botId) {
  return path.join(botExpertDir(botId), 'memory.md')
}

export function botMemoryPath(botId) {
  return path.join(botExpertDir(botId), 'MEMORY.md')
}

function botTopicsDir(botId) {
  return path.join(botExpertDir(botId), 'memory')
}

function botJournalDir(botId) {
  return path.join(botExpertDir(botId), 'journal')
}

function safeTopicName(topic) {
  const v = String(topic || '').trim()
  if (!SAFE_TOPIC_RE.test(v)) throw new Error(`记忆主题名称不合法：${v || '(空)'}`)
  return v
}

export function truncateUtf8(str, maxBytes) {
  const text = String(str || '')
  const limit = Math.max(0, Number(maxBytes) || 0)
  const buf = Buffer.from(text, 'utf8')
  if (buf.length <= limit) return text
  if (limit === 0) return ''
  let end = limit
  while (end > 0 && (buf[end] & 0xc0) === 0x80) {
    end -= 1
  }
  return buf.subarray(0, end).toString('utf8')
}

/**
 * 若存在旧版 `memory.md` 且尚未生成 `MEMORY.md`，自动迁移：
 * - 前 8KB 写入 `MEMORY.md`；
 * - 超出部分归档到当月 `journal/YYYY-MM.md`；
 * - 旧文件重命名为 `memory.md.bak`（仅在不存在时）。
 */
export function migrateLegacyBotMemoryIfNeeded(botId) {
  const coreFile = botMemoryPath(botId)
  const legacyFile = legacyMemoryPath(botId)
  if (fs.existsSync(coreFile) || !fs.existsSync(legacyFile)) return false
  try {
    const raw = fs.readFileSync(legacyFile, 'utf8')
    fs.mkdirSync(path.dirname(coreFile), { recursive: true })
    if (Buffer.byteLength(raw, 'utf8') <= MAX_CORE_MEMORY_BYTES) {
      fs.writeFileSync(coreFile, raw, 'utf8')
    } else {
      const coreText = truncateUtf8(raw, MAX_CORE_MEMORY_BYTES)
      fs.writeFileSync(coreFile, coreText, 'utf8')
      const overflow = raw.slice(coreText.length).trim()
      if (overflow) {
        appendBotJournal(botId, `【存量 memory.md 溢出归档】\n${overflow}`)
      }
    }
    const bakFile = `${legacyFile}.bak`
    if (!fs.existsSync(bakFile)) {
      fs.renameSync(legacyFile, bakFile)
    } else {
      fs.unlinkSync(legacyFile)
    }
    return true
  } catch {
    return false
  }
}

export function readBotMemory(botId) {
  migrateLegacyBotMemoryIfNeeded(botId)
  try {
    return fs.readFileSync(botMemoryPath(botId), 'utf8')
  } catch {
    return ''
  }
}

export function writeBotMemory(botId, content, { emitEvent = true, action = 'save' } = {}) {
  migrateLegacyBotMemoryIfNeeded(botId)
  const safeId = safeExpertId(botId)
  const file = botMemoryPath(safeId)
  const text = truncateUtf8(String(content || ''), MAX_CORE_MEMORY_BYTES)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, text, 'utf8')
  if (emitEvent) emitMemoryUpdated(safeId, action)
  return {
    ok: true,
    botId: safeId,
    bytes: Buffer.byteLength(text, 'utf8'),
    truncated: Buffer.byteLength(String(content || ''), 'utf8') > MAX_CORE_MEMORY_BYTES,
  }
}

export function appendBotMemory(botId, entry, { tag = '', topic = '' } = {}) {
  const body = String(entry || '').trim()
  if (!body) throw new Error('记忆内容不能为空')
  const stamp = new Date().toISOString().slice(0, 10)
  const header = tag ? `- [${stamp}] (${tag}) ` : `- [${stamp}] `
  const line = `${header}${body}`

  if (topic) {
    const prevTopic = readBotMemoryTopic(botId, topic).trimEnd()
    const nextTopic = prevTopic ? `${prevTopic}\n${line}\n` : `${line}\n`
    return writeBotMemoryTopic(botId, topic, nextTopic, { emitEvent: true, action: 'append' })
  }

  const prev = readBotMemory(botId).trimEnd()
  const next = prev ? `${prev}\n${line}\n` : `${line}\n`
  return writeBotMemory(botId, next, { emitEvent: true, action: 'append' })
}

/**
 * 精准遗忘：按子串匹配移除 MEMORY.md（及可选主题文件）中的指定事实行。
 */
export function forgetBotMemory(botId, factSubstring, { topic = '' } = {}) {
  const needle = String(factSubstring || '').trim()
  if (!needle) throw new Error('遗忘关键词不能为空')
  const safeId = safeExpertId(botId)

  if (topic) {
    const prev = readBotMemoryTopic(safeId, topic)
    if (!prev) return { ok: true, botId: safeId, topic, removedCount: 0, remainingBytes: 0 }
    const lines = prev.split('\n')
    const kept = lines.filter((line) => !line.toLowerCase().includes(needle.toLowerCase()))
    const removedCount = lines.length - kept.length
    const nextText = kept.join('\n').replace(/\n{3,}/g, '\n\n')
    const writeRes = writeBotMemoryTopic(safeId, topic, nextText, { emitEvent: false })
    if (removedCount > 0) emitMemoryUpdated(safeId, 'forget', { topic: writeRes.topic })
    return { ok: true, botId: safeId, topic: writeRes.topic, removedCount, remainingBytes: writeRes.bytes }
  }

  const prev = readBotMemory(safeId)
  if (!prev) return { ok: true, botId: safeId, removedCount: 0, remainingBytes: 0 }
  const lines = prev.split('\n')
  const kept = lines.filter((line) => !line.toLowerCase().includes(needle.toLowerCase()))
  const removedCount = lines.length - kept.length
  const nextText = kept.join('\n').replace(/\n{3,}/g, '\n\n')
  const writeRes = writeBotMemory(safeId, nextText, { emitEvent: false })
  if (removedCount > 0) emitMemoryUpdated(safeId, 'forget')
  return { ok: true, botId: safeId, removedCount, remainingBytes: writeRes.bytes }
}

export function clearBotMemory(botId, { includeTopics = false, includeJournals = false } = {}) {
  const safeId = safeExpertId(botId)
  for (const file of [botMemoryPath(safeId), legacyMemoryPath(safeId)]) {
    try {
      fs.unlinkSync(file)
    } catch {}
  }
  if (includeTopics) {
    try {
      fs.rmSync(botTopicsDir(safeId), { recursive: true, force: true })
    } catch {}
  }
  if (includeJournals) {
    try {
      fs.rmSync(botJournalDir(safeId), { recursive: true, force: true })
    } catch {}
  }
  emitMemoryUpdated(safeId, 'clear')
  return { ok: true, botId: safeId }
}

// ============================================================================
// 主题详情层：memory/<topic>.md
// ============================================================================

export function listBotMemoryTopics(botId) {
  const dir = botTopicsDir(botId)
  if (!fs.existsSync(dir)) return []
  return fs
    .readdirSync(dir)
    .filter((f) => f.endsWith('.md'))
    .map((f) => f.slice(0, -3))
    .sort()
}

/**
 * 高效读取当前 Bot 的 topic 文件指纹快照清单（用于轮次指纹 Diff）。
 * 默认最多扫描 100 个文件、单文件读取上限 20KB。
 */
export function listBotMemoryTopicSnapshots(botId, { maxFiles = 100, maxBytes = 20480 } = {}) {
  const dir = botTopicsDir(botId)
  if (!fs.existsSync(dir)) return []
  const fileLimit = Math.max(0, Number(maxFiles) || 100)
  const byteLimit = Math.max(0, Number(maxBytes) || 20480)
  if (fileLimit === 0) return []

  let entries = []
  try {
    entries = fs
      .readdirSync(dir)
      .filter((f) => f.endsWith('.md'))
      .sort()
      .slice(0, fileLimit)
  } catch {
    return []
  }

  const snapshots = []
  for (const filename of entries) {
    const name = filename.slice(0, -3)
    const filePath = path.join(dir, filename)
    try {
      const stat = fs.statSync(filePath)
      if (!stat.isFile()) continue
      let content = ''
      let truncated = false
      if (stat.size <= byteLimit) {
        content = fs.readFileSync(filePath, 'utf8')
      } else {
        const fd = fs.openSync(filePath, 'r')
        try {
          const buf = Buffer.alloc(byteLimit)
          const bytesRead = fs.readSync(fd, buf, 0, byteLimit, 0)
          content = truncateUtf8(buf.subarray(0, bytesRead).toString('utf8'), byteLimit)
          truncated = true
        } finally {
          fs.closeSync(fd)
        }
      }
      const hash = crypto.createHash('sha256').update(content, 'utf8').digest('hex')
      snapshots.push({
        name,
        content,
        hash,
        bytes: Buffer.byteLength(content, 'utf8'),
        truncated,
      })
    } catch {
      // 忽略单文件瞬态读取失败
    }
  }
  return snapshots
}

export function readBotMemoryTopic(botId, topic) {
  const safeTopic = safeTopicName(topic)
  const file = path.join(botTopicsDir(botId), `${safeTopic}.md`)
  try {
    return fs.readFileSync(file, 'utf8')
  } catch {
    return ''
  }
}

export function writeBotMemoryTopic(botId, topic, content, { emitEvent = true, action = 'writeTopic' } = {}) {
  const safeId = safeExpertId(botId)
  const safeTopic = safeTopicName(topic)
  const file = path.join(botTopicsDir(safeId), `${safeTopic}.md`)
  const text = truncateUtf8(String(content || ''), MAX_TOPIC_BYTES)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, text, 'utf8')
  if (emitEvent) emitMemoryUpdated(safeId, action, { topic: safeTopic })
  return {
    ok: true,
    botId: safeId,
    topic: safeTopic,
    bytes: Buffer.byteLength(text, 'utf8'),
  }
}

// ============================================================================
// 归档日志层：journal/YYYY-MM.md
// ============================================================================

export function listBotJournals(botId) {
  const dir = botJournalDir(botId)
  if (!fs.existsSync(dir)) return []
  return fs
    .readdirSync(dir)
    .filter((f) => f.endsWith('.md'))
    .map((f) => f.slice(0, -3))
    .sort()
    .reverse()
}

export function readBotJournal(botId, month = '') {
  const m = String(month || new Date().toISOString().slice(0, 7)).trim()
  if (!SAFE_MONTH_RE.test(m)) throw new Error(`归档月份格式应为 YYYY-MM：${m}`)
  const file = path.join(botJournalDir(botId), `${m}.md`)
  try {
    return fs.readFileSync(file, 'utf8')
  } catch {
    return ''
  }
}

export function appendBotJournal(botId, entry, { month = '', tag = '' } = {}) {
  const body = String(entry || '').trim()
  if (!body) throw new Error('归档日志内容不能为空')
  const m = String(month || new Date().toISOString().slice(0, 7)).trim()
  if (!SAFE_MONTH_RE.test(m)) throw new Error(`归档月份格式应为 YYYY-MM：${m}`)
  const file = path.join(botJournalDir(botId), `${m}.md`)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const stamp = new Date().toISOString().slice(0, 16).replace('T', ' ')
  const header = tag ? `- [${stamp}] (${tag}) ` : `- [${stamp}] `
  const line = `${header}${body}\n`
  fs.appendFileSync(file, line, 'utf8')
  return { ok: true, botId: safeExpertId(botId), month: m }
}

// ============================================================================
// 三层关键词检索 & 概览
// ============================================================================

/**
 * 在核心索引（MEMORY.md）、主题详情（memory/*.md）与归档日志（journal/*.md）中检索。
 */
export function searchBotMemory(botId, query = '', { tag = '', limit = 50 } = {}) {
  const safeId = safeExpertId(botId)
  migrateLegacyBotMemoryIfNeeded(safeId)
  const q = String(query || '').trim().toLowerCase()
  const tagNeedle = String(tag || '').trim().toLowerCase()
  const lim = Math.max(1, Math.min(200, Number(limit) || 50))
  const hits = []

  const scanText = (layer, file, topic, text) => {
    if (!text) return
    const lines = text.split('\n')
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i].trim()
      if (!line) continue
      const lower = line.toLowerCase()
      if (q && !lower.includes(q)) continue
      if (tagNeedle && !lower.includes(`(${tagNeedle})`)) continue
      hits.push({ layer, file, topic, lineNo: i + 1, text: line })
      if (hits.length >= lim) return
    }
  }

  scanText('core', 'MEMORY.md', '', readBotMemory(safeId))
  if (hits.length < lim) {
    for (const topic of listBotMemoryTopics(safeId)) {
      scanText('topic', `memory/${topic}.md`, topic, readBotMemoryTopic(safeId, topic))
      if (hits.length >= lim) break
    }
  }
  if (hits.length < lim) {
    for (const month of listBotJournals(safeId)) {
      scanText('journal', `journal/${month}.md`, month, readBotJournal(safeId, month))
      if (hits.length >= lim) break
    }
  }

  return { ok: true, botId: safeId, query: String(query || ''), tag: String(tag || ''), hits }
}

export function getBotMemoryOverview(botId) {
  const safeId = safeExpertId(botId)
  const core = readBotMemory(safeId)
  return {
    ok: true,
    botId: safeId,
    core,
    coreBytes: Buffer.byteLength(core, 'utf8'),
    maxCoreBytes: MAX_CORE_MEMORY_BYTES,
    topics: listBotMemoryTopics(safeId),
    journals: listBotJournals(safeId),
  }
}
