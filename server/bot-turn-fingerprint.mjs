/**
 * Bot 单轮记忆 / SOUL 指纹 Diff 增量热更新（零重复注入）。
 *
 * 按 sessionId（如 `group:<gid>:bot:<bid>` 或 `home:<bid>:<sid>`）在内存中维护
 * 最近一次已注入的指纹与文本快照（LRU 容量上限保护）：
 * - 首轮：返回 `isFirstTurn: true, fullInjection: true`，记录初始快照与 SHA-256 指纹；
 * - 后续轮次无变更：返回 `isFirstTurn: false, hasChanges: false, deltaPrompt: ''`（零注入）；
 * - 后续轮次发生外部变更：生成紧凑 Diff / 变更摘要（严格截断 <= 3000 字符）并更新快照。
 */
import crypto from 'node:crypto'

export const DEFAULT_MAX_SESSIONS = 512
export const DEFAULT_MAX_DELTA_CHARS = 3000
export const DEFAULT_MAX_TOPIC_FILES = 100
export const DEFAULT_MAX_TOPIC_BYTES = 20 * 1024

/** @type {Map<string, { soulHash: string, soulText: string, memoryHash: string, memoryText: string, topicHashes: Map<string, string>, updatedAt: number }>} */
const sessionStore = new Map()
let maxSessionsLimit = DEFAULT_MAX_SESSIONS

function sha256(text) {
  return crypto.createHash('sha256').update(String(text ?? ''), 'utf8').digest('hex')
}

function truncateUtf8(str, maxBytes) {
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

function setLruEntry(sessionId, entry) {
  if (sessionStore.has(sessionId)) {
    sessionStore.delete(sessionId)
  }
  sessionStore.set(sessionId, entry)
  while (sessionStore.size > maxSessionsLimit) {
    const oldestKey = sessionStore.keys().next().value
    if (oldestKey === undefined) break
    sessionStore.delete(oldestKey)
  }
}

function touchLruEntry(sessionId, entry) {
  sessionStore.delete(sessionId)
  entry.updatedAt = Date.now()
  sessionStore.set(sessionId, entry)
}

function splitLines(text) {
  const normalized = String(text ?? '').replace(/\r\n/g, '\n')
  if (!normalized) return []
  return normalized.split('\n')
}

/**
 * 计算行级 Added / Removed 紧凑 Diff。
 * 若新全文比 Diff 更短（或旧文本为空），直接返回新全文。
 */
function computeCompactTextDelta(oldText, newText) {
  const oldStr = String(oldText ?? '').trim()
  const newStr = String(newText ?? '').trim()

  if (!newStr) {
    return '（内容已清空）'
  }
  if (!oldStr) {
    return newStr
  }

  const oldLines = splitLines(oldStr)
  const newLines = splitLines(newStr)

  // 裁剪公共前后缀以缩小 DP 规模
  let prefix = 0
  while (prefix < oldLines.length && prefix < newLines.length && oldLines[prefix] === newLines[prefix]) {
    prefix += 1
  }
  let suffix = 0
  while (
    suffix < oldLines.length - prefix &&
    suffix < newLines.length - prefix &&
    oldLines[oldLines.length - 1 - suffix] === newLines[newLines.length - 1 - suffix]
  ) {
    suffix += 1
  }

  const midOld = oldLines.slice(prefix, oldLines.length - suffix)
  const midNew = newLines.slice(prefix, newLines.length - suffix)

  const removed = []
  const added = []

  // 若中间变更规模适中（<= 300 x 300），使用 LCS 精确提取行级增删
  if (midOld.length * midNew.length <= 90000) {
    const m = midOld.length
    const n = midNew.length
    const dp = Array.from({ length: m + 1 }, () => new Uint16Array(n + 1))
    for (let i = m - 1; i >= 0; i -= 1) {
      for (let j = n - 1; j >= 0; j -= 1) {
        if (midOld[i] === midNew[j]) {
          dp[i][j] = dp[i + 1][j + 1] + 1
        } else {
          dp[i][j] = dp[i + 1][j] >= dp[i][j + 1] ? dp[i + 1][j] : dp[i][j + 1]
        }
      }
    }
    let i = 0
    let j = 0
    while (i < m && j < n) {
      if (midOld[i] === midNew[j]) {
        i += 1
        j += 1
      } else if (dp[i + 1][j] >= dp[i][j + 1]) {
        if (midOld[i].trim()) removed.push(midOld[i])
        i += 1
      } else {
        if (midNew[j].trim()) added.push(midNew[j])
        j += 1
      }
    }
    while (i < m) {
      if (midOld[i].trim()) removed.push(midOld[i])
      i += 1
    }
    while (j < n) {
      if (midNew[j].trim()) added.push(midNew[j])
      j += 1
    }
  } else {
    // 大文本回退：按行频次差计算增删
    const newCounts = new Map()
    for (const line of midNew) {
      newCounts.set(line, (newCounts.get(line) || 0) + 1)
    }
    for (const line of midOld) {
      const c = newCounts.get(line) || 0
      if (c > 0) {
        newCounts.set(line, c - 1)
      } else if (line.trim()) {
        removed.push(line)
      }
    }
    const oldCounts = new Map()
    for (const line of midOld) {
      oldCounts.set(line, (oldCounts.get(line) || 0) + 1)
    }
    for (const line of midNew) {
      const c = oldCounts.get(line) || 0
      if (c > 0) {
        oldCounts.set(line, c - 1)
      } else if (line.trim()) {
        added.push(line)
      }
    }
  }

  const diffParts = []
  if (removed.length > 0) {
    diffParts.push(`Removed:\n${removed.map((l) => `- ${l}`).join('\n')}`)
  }
  if (added.length > 0) {
    diffParts.push(`Added:\n${added.map((l) => `+ ${l}`).join('\n')}`)
  }
  const diffText = diffParts.join('\n')

  if (!diffText || newStr.length <= diffText.length) {
    return newStr
  }
  return diffText
}

function extractTopicSnippet(content, maxLen = 60) {
  const lines = splitLines(content)
  for (const raw of lines) {
    const clean = raw.replace(/^#+\s*/, '').replace(/\s+/g, ' ').trim()
    if (clean) {
      return clean.length > maxLen ? `${clean.slice(0, maxLen)}…` : clean
    }
  }
  return ''
}

function normalizeTopics(topics, { maxFiles = DEFAULT_MAX_TOPIC_FILES, maxBytes = DEFAULT_MAX_TOPIC_BYTES } = {}) {
  const list = Array.isArray(topics) ? topics : []
  const fileLimit = Math.max(0, Number(maxFiles) || DEFAULT_MAX_TOPIC_FILES)
  const byteLimit = Math.max(0, Number(maxBytes) || DEFAULT_MAX_TOPIC_BYTES)

  const dedup = new Map()
  for (const item of list) {
    if (!item || typeof item !== 'object') continue
    const rawName = String(item.name || '').trim()
    if (!rawName) continue
    const name = rawName.endsWith('.md') ? rawName.slice(0, -3) : rawName
    if (!name || dedup.has(name)) continue
    const content = truncateUtf8(String(item.content ?? ''), byteLimit)
    const hash = typeof item.hash === 'string' && item.hash.trim() ? item.hash.trim() : sha256(content)
    dedup.set(name, {
      name,
      hash,
      snippet: extractTopicSnippet(content, 60),
    })
  }

  const sortedNames = [...dedup.keys()].sort().slice(0, fileLimit)
  const topicHashes = new Map()
  const topicMeta = new Map()
  for (const name of sortedNames) {
    const entry = dedup.get(name)
    topicHashes.set(name, entry.hash)
    topicMeta.set(name, entry)
  }
  return { topicHashes, topicMeta }
}

function truncateDeltaPrompt(text, maxChars = DEFAULT_MAX_DELTA_CHARS) {
  const limit = Math.max(1, Number(maxChars) || DEFAULT_MAX_DELTA_CHARS)
  const str = String(text || '')
  if (str.length <= limit) return str
  const suffix = '\n…（增量更新已截断）'
  if (limit <= suffix.length) return str.slice(0, limit)
  return `${str.slice(0, limit - suffix.length)}${suffix}`
}

/**
 * 计算当前会话轮次的 SOUL / MEMORY / topic 增量变更。
 *
 * @param {object} params
 * @param {string} params.sessionId - 会话标识（如 `group:<gid>:bot:<bid>` 或 `home:<bid>:<sid>`）
 * @param {string} [params.soulText] - 当前 SOUL 正文
 * @param {string} [params.memoryText] - 当前 MEMORY.md 正文
 * @param {Array<{ name: string, content?: string, hash?: string }>} [params.topics] - topic 文件快照清单
 * @param {number} [params.maxChars] - deltaPrompt 字符上限（默认 3000）
 * @param {number} [params.maxTopicFiles] - 最多扫描 topic 数量（默认 100）
 * @param {number} [params.maxTopicBytes] - 单 topic 文件字节上限（默认 20KB）
 */
export function computeBotTurnMemoryDelta({
  sessionId,
  soulText = '',
  memoryText = '',
  topics = [],
  maxChars = DEFAULT_MAX_DELTA_CHARS,
  maxTopicFiles = DEFAULT_MAX_TOPIC_FILES,
  maxTopicBytes = DEFAULT_MAX_TOPIC_BYTES,
} = {}) {
  const sid = String(sessionId || '').trim()
  const nextSoulText = String(soulText ?? '')
  const nextMemoryText = String(memoryText ?? '')
  const soulHash = sha256(nextSoulText)
  const memoryHash = sha256(nextMemoryText)
  const { topicHashes, topicMeta } = normalizeTopics(topics, {
    maxFiles: maxTopicFiles,
    maxBytes: maxTopicBytes,
  })

  // 无有效 sessionId 时保守回退为首轮全量
  if (!sid) {
    return {
      sessionId: '',
      isFirstTurn: true,
      fullInjection: true,
      hasChanges: false,
      deltaPrompt: '',
      changes: {
        soulChanged: false,
        memoryChanged: false,
        addedTopics: [],
        modifiedTopics: [],
        removedTopics: [],
      },
      fingerprints: {
        soulHash,
        memoryHash,
        topicCount: topicHashes.size,
      },
    }
  }

  const prev = sessionStore.get(sid)
  if (!prev) {
    setLruEntry(sid, {
      soulHash,
      soulText: nextSoulText,
      memoryHash,
      memoryText: nextMemoryText,
      topicHashes,
      updatedAt: Date.now(),
    })
    return {
      sessionId: sid,
      isFirstTurn: true,
      fullInjection: true,
      hasChanges: false,
      deltaPrompt: '',
      changes: {
        soulChanged: false,
        memoryChanged: false,
        addedTopics: [],
        modifiedTopics: [],
        removedTopics: [],
      },
      fingerprints: {
        soulHash,
        memoryHash,
        topicCount: topicHashes.size,
      },
    }
  }

  const soulChanged = prev.soulHash !== soulHash
  const memoryChanged = prev.memoryHash !== memoryHash

  const addedTopics = []
  const modifiedTopics = []
  const removedTopics = []

  for (const [name, hash] of topicHashes.entries()) {
    if (!prev.topicHashes.has(name)) {
      addedTopics.push(name)
    } else if (prev.topicHashes.get(name) !== hash) {
      modifiedTopics.push(name)
    }
  }
  for (const name of prev.topicHashes.keys()) {
    if (!topicHashes.has(name)) {
      removedTopics.push(name)
    }
  }

  const hasTopicChanges = addedTopics.length > 0 || modifiedTopics.length > 0 || removedTopics.length > 0
  const hasChanges = soulChanged || memoryChanged || hasTopicChanges

  if (!hasChanges) {
    touchLruEntry(sid, prev)
    return {
      sessionId: sid,
      isFirstTurn: false,
      fullInjection: false,
      hasChanges: false,
      deltaPrompt: '',
      changes: {
        soulChanged: false,
        memoryChanged: false,
        addedTopics: [],
        modifiedTopics: [],
        removedTopics: [],
      },
      fingerprints: {
        soulHash,
        memoryHash,
        topicCount: topicHashes.size,
      },
    }
  }

  const sections = []

  if (soulChanged) {
    const soulDelta = computeCompactTextDelta(prev.soulText, nextSoulText)
    sections.push(`[SOUL 配置已更新]\n${soulDelta}`)
  }

  if (memoryChanged) {
    const memoryDelta = computeCompactTextDelta(prev.memoryText, nextMemoryText)
    sections.push(`[MEMORY.md 在本会话外发生变更]\n${memoryDelta}`)
  }

  if (hasTopicChanges) {
    const topicLines = []
    for (const name of addedTopics) {
      const snip = topicMeta.get(name)?.snippet
      topicLines.push(`- 新增 memory/${name}.md${snip ? `（${snip}）` : ''}`)
    }
    for (const name of modifiedTopics) {
      const snip = topicMeta.get(name)?.snippet
      topicLines.push(`- 更新 memory/${name}.md${snip ? `（${snip}）` : ''}`)
    }
    for (const name of removedTopics) {
      topicLines.push(`- 删除 memory/${name}.md`)
    }
    topicLines.push('如与当前任务相关请按需调用 read_memory_topic 读取。')
    sections.push(`[记忆主题文件变更]\n${topicLines.join('\n')}`)
  }

  const deltaPrompt = truncateDeltaPrompt(sections.join('\n\n'), maxChars)

  setLruEntry(sid, {
    soulHash,
    soulText: nextSoulText,
    memoryHash,
    memoryText: nextMemoryText,
    topicHashes,
    updatedAt: Date.now(),
  })

  return {
    sessionId: sid,
    isFirstTurn: false,
    fullInjection: false,
    hasChanges: true,
    deltaPrompt,
    changes: {
      soulChanged,
      memoryChanged,
      addedTopics,
      modifiedTopics,
      removedTopics,
    },
    fingerprints: {
      soulHash,
      memoryHash,
      topicCount: topicHashes.size,
    },
  }
}

/**
 * 清除指定会话的指纹快照（在 new-chat / 删除清空会话时调用）。
 */
export function clearSessionFingerprint(sessionId) {
  const sid = String(sessionId || '').trim()
  if (!sid) return false
  return sessionStore.delete(sid)
}

/**
 * 按前缀批量清除会话指纹快照（例如清空/删除群聊 `group:<groupId>:`）。
 */
export function clearSessionFingerprintsByPrefix(prefix) {
  const p = String(prefix || '').trim()
  if (!p) return 0
  let count = 0
  for (const key of sessionStore.keys()) {
    if (key.startsWith(p)) {
      sessionStore.delete(key)
      count += 1
    }
  }
  return count
}

/**
 * 清除指定 Bot 关联的全部会话指纹快照（`home:<botId>:` 或 `:bot:<botId>`）。
 */
export function clearSessionFingerprintsByBot(botId) {
  const bid = String(botId || '').trim()
  if (!bid) return 0
  const homePrefix = `home:${bid}:`
  const groupSuffix = `:bot:${bid}`
  let count = 0
  for (const key of sessionStore.keys()) {
    if (key.startsWith(homePrefix) || key.endsWith(groupSuffix) || key.includes(`${groupSuffix}:`)) {
      sessionStore.delete(key)
      count += 1
    }
  }
  return count
}

export function clearAllSessionFingerprints() {
  sessionStore.clear()
}

export function getSessionFingerprint(sessionId) {
  const sid = String(sessionId || '').trim()
  if (!sid) return null
  return sessionStore.get(sid) || null
}

export function getSessionFingerprintCount() {
  return sessionStore.size
}

export function setSessionFingerprintMaxCapacity(limit) {
  const next = Math.max(1, Number(limit) || DEFAULT_MAX_SESSIONS)
  maxSessionsLimit = next
  while (sessionStore.size > maxSessionsLimit) {
    const oldestKey = sessionStore.keys().next().value
    if (oldestKey === undefined) break
    sessionStore.delete(oldestKey)
  }
}
