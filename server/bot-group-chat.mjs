/**
 * 多 Bot 群聊协作服务（P1 体验升级）。
 *
 * 能力覆盖：
 * - 拉群与成员管理（createBotGroup / listBotGroups / getBotGroup / updateBotGroupMembers）；
 * - 消息列表与发送（listBotGroupMessages / sendBotGroupMessage）；
 * - 显式 `@Bot` 路由与接力发言（支持 `@botId` 或 `@botName`，受 maxRelayDepth 限制防死循环）；
 * - 群消息一键转为 Item 工单追踪（promoteGroupMessageToItem）。
 */
import { listAllExperts } from './experts.mjs'
import {
  createBotGroupRow,
  createBotItem,
  deleteBotGroupRow,
  getBotGroupMessageRow,
  getBotGroupRow,
  insertBotGroupMessage,
  linkGroupMessageArtifact,
  linkGroupMessageItem,
  listBotGroupMessageRows,
  listBotGroupRows,
  updateBotGroupRow,
} from './bot-db.mjs'
import { createBotArtifact, getBotArtifact } from './bot-artifacts.mjs'
import { publishBotEvent } from './bot-event-bus.mjs'
import { delegateToBot } from './bot-orchestrator.mjs'

function stripInlineMarkdown(line) {
  return String(line || '')
    .replace(/^#{1,6}\s+/, '')
    .replace(/[*_`~]/g, '')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/\s+/g, ' ')
    .trim()
}

function extractFirstHeading(text) {
  const lines = String(text || '').split(/\r?\n/)
  let inFence = false
  for (const raw of lines) {
    const line = raw.trim()
    if (line.startsWith('```')) {
      inFence = !inFence
      continue
    }
    if (inFence) continue
    const m = line.match(/^#{1,2}\s+(.+)$/)
    if (m && m[1]) {
      const clean = stripInlineMarkdown(m[1]).slice(0, 60)
      if (clean) return clean
    }
  }
  return ''
}

function extractHtmlTitle(html) {
  const titleMatch = String(html || '').match(/<title[^>]*>([\s\S]*?)<\/title>/i)
  if (titleMatch?.[1]) {
    const clean = titleMatch[1].replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim().slice(0, 60)
    if (clean) return clean
  }
  const h1Match = String(html || '').match(/<h1[^>]*>([\s\S]*?)<\/h1>/i)
  if (h1Match?.[1]) {
    const clean = h1Match[1].replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim().slice(0, 60)
    if (clean) return clean
  }
  return ''
}

function extractSummarySnippet(text, maxLen = 40) {
  const lines = String(text || '').split(/\r?\n/)
  for (const raw of lines) {
    const line = raw.trim()
    if (!line || line.startsWith('```')) continue
    const clean = stripInlineMarkdown(line)
    if (clean) return clean.slice(0, maxLen)
  }
  return ''
}

function extractLongestHtmlFence(text) {
  const re = /```(?:html|htm)\s*\r?\n([\s\S]*?)```/gi
  let best = ''
  let m
  while ((m = re.exec(String(text || ''))) !== null) {
    const body = String(m[1] || '').trim()
    if (body.length > best.length) best = body
  }
  return best
}

function isFullHtmlDocument(text) {
  const t = String(text || '').trim()
  if (!t) return false
  return /(?:<!doctype\s+html|<html[\s>])/i.test(t) && /<\/html>/i.test(t)
}

/**
 * 检测 Bot 回复是否包含实质性交付内容；若命中则返回可直接传给 createBotArtifact 的规格，否则返回 null。
 */
export function detectDeliverableFromContent(content, { senderName = '' } = {}) {
  const text = String(content || '').trim()
  if (!text || text.startsWith('执行失败：') || text === '（无输出）') return null
  const label = String(senderName || 'Bot').trim() || 'Bot'

  // 1. 完整 HTML 代码块或 HTML 文档
  const fencedHtml = extractLongestHtmlFence(text)
  if (fencedHtml && (fencedHtml.length >= 60 || /<(?:html|body|div|section|main|table|svg|canvas|script|style)[\s>]/i.test(fencedHtml))) {
    const htmlTitle = extractHtmlTitle(fencedHtml) || extractFirstHeading(text)
    const title = htmlTitle || `${label} 交付：HTML 预览`
    return {
      kind: 'html',
      title,
      content: fencedHtml,
      summary: extractSummarySnippet(text, 120) || title,
    }
  }
  if (isFullHtmlDocument(text)) {
    const htmlTitle = extractHtmlTitle(text)
    const title = htmlTitle || `${label} 交付：HTML 文档`
    return {
      kind: 'html',
      title,
      content: text,
      summary: title,
    }
  }

  // 2. Markdown 报告 / 方案 / 表格 / ≥ 300 字结构化交付
  const hasHeading = /^#{1,3}\s+.+/m.test(text)
  const hasTable = /\|.+\|\s*\r?\n\|\s*:?-{2,}/m.test(text)
  const hasList = /^(?:[-*+]|\d+\.)\s+.+/m.test(text)
  const hasCodeBlock = /```[\s\S]*?```/.test(text)
  const hasMultiParagraph = text.split(/\r?\n\s*\r?\n/).filter((p) => p.trim()).length >= 2

  const isSubstantialMarkdown =
    hasTable ||
    (hasHeading && (text.length >= 80 || hasList || hasCodeBlock)) ||
    (text.length >= 300 && (hasHeading || hasList || hasCodeBlock || hasMultiParagraph || text.length >= 300))

  if (!isSubstantialMarkdown) return null

  const heading = extractFirstHeading(text)
  const snippet = extractSummarySnippet(text, 36)
  const title = heading || `${label} 交付：${snippet || 'Markdown 文档'}`
  return {
    kind: 'markdown',
    title,
    content: text,
    summary: extractSummarySnippet(text, 120) || title,
  }
}

function buildArtifactSpecFromMessage(msg, { title = '', kind = '' } = {}) {
  const senderLabel = msg.senderName || msg.senderId || '成员'
  const detected = detectDeliverableFromContent(msg.content, { senderName: senderLabel })
  const cleanTitle = String(title || '').trim()
  const cleanKind = String(kind || '').trim().toLowerCase()

  if (detected) {
    return {
      kind: cleanKind || detected.kind,
      title: cleanTitle || detected.title,
      content: cleanKind && cleanKind !== 'html' ? msg.content : detected.content,
      summary: detected.summary,
    }
  }

  const snippet = extractSummarySnippet(msg.content, 36) || `消息 #${msg.id}`
  return {
    kind: cleanKind || 'markdown',
    title: cleanTitle || `${senderLabel} 交付：${snippet}`,
    content: String(msg.content || ''),
    summary: extractSummarySnippet(msg.content, 120) || snippet,
  }
}

function resolveMemberExperts(memberBotIds) {
  const all = listAllExperts()
  const byId = new Map(all.map((e) => [e.id, e]))
  return memberBotIds.map((id) => byId.get(id) || { id, name: id, description: '' })
}

// 按 groupId:botId 维护增量历史游标（值为该 Bot 上次发言落库的消息 id）
const groupBotHistoryCursor = new Map()

function historyCursorKey(groupId, botId) {
  return `${groupId}:${botId}`
}

function clearGroupHistoryCursors(groupId) {
  const prefix = `${groupId}:`
  for (const key of groupBotHistoryCursor.keys()) {
    if (key.startsWith(prefix)) groupBotHistoryCursor.delete(key)
  }
}

function blankRangePreservingNewlines(chars, start, end) {
  for (let i = start; i < end && i < chars.length; i += 1) {
    if (chars[i] !== '\n' && chars[i] !== '\r') {
      chars[i] = ' '
    }
  }
}

/**
 * 解析 @Bot 前先抹空非正文区域（原地替换为空格，保持字符偏移量不变）：
 * - <quoted_room_history>...</quoted_room_history>
 * - fenced 代码块（```...``` / ~~~...~~~）
 * - 引用块（行首 > ...）
 * - 行内代码（`...`）
 * - 中英文引号内容（"..." / “...”）
 * - @path/file 文件路径（如 @src/App.tsx、@server/app.ts、@./foo.js）
 */
export function maskNonMentionRegions(content) {
  const text = String(content || '')
  if (!text) return ''
  const chars = Array.from(text)

  // 1. <quoted_room_history>...</quoted_room_history>
  const quotedRoomRe = /<quoted_room_history\b[^>]*>[\s\S]*?<\/quoted_room_history>/gi
  let m
  while ((m = quotedRoomRe.exec(text)) !== null) {
    blankRangePreservingNewlines(chars, m.index, m.index + m[0].length)
  }

  // 2. fenced 代码块（``` / ~~~）与 3. 行首引用块（> ...）
  let pos = 0
  let activeFenceChar = ''
  let activeFenceLen = 0
  while (pos < chars.length) {
    let lineEnd = pos
    while (lineEnd < chars.length && chars[lineEnd] !== '\n') lineEnd += 1
    const lineStr = chars.slice(pos, lineEnd).join('')

    if (activeFenceChar) {
      blankRangePreservingNewlines(chars, pos, lineEnd)
      const closeMatch = lineStr.match(/^\s{0,3}(`{3,}|~{3,})\s*$/)
      if (closeMatch && closeMatch[1][0] === activeFenceChar && closeMatch[1].length >= activeFenceLen) {
        activeFenceChar = ''
        activeFenceLen = 0
      }
    } else {
      const openMatch = lineStr.match(/^\s{0,3}(`{3,}|~{3,})/)
      if (openMatch) {
        activeFenceChar = openMatch[1][0]
        activeFenceLen = openMatch[1].length
        blankRangePreservingNewlines(chars, pos, lineEnd)
      } else if (/^\s*>/.test(lineStr)) {
        blankRangePreservingNewlines(chars, pos, lineEnd)
      }
    }

    pos = lineEnd < chars.length ? lineEnd + 1 : lineEnd
  }

  // 4. 行内代码（支持单反引号与多反引号）
  const afterBlock = chars.join('')
  const inlineCodeRe = /(`+)([^\n`]|`(?!\1))*?\1/g
  while ((m = inlineCodeRe.exec(afterBlock)) !== null) {
    blankRangePreservingNewlines(chars, m.index, m.index + m[0].length)
  }

  // 5. 中英文引号内容（"..." / “...”）
  const afterInline = chars.join('')
  const quoteRe = /"(?:\\.|[^"\\\r\n])*"|“[^”\r\n]*”/g
  while ((m = quoteRe.exec(afterInline)) !== null) {
    blankRangePreservingNewlines(chars, m.index, m.index + m[0].length)
  }

  // 6. @path/file 文件路径（含斜杠或 ./ / ../ 路径前缀的 token）
  const afterQuote = chars.join('')
  const atPathRe = /(?<![A-Za-z0-9_.+-])@(?:[A-Za-z0-9_.\-\/]+\/[A-Za-z0-9_.\-\/]*|\.\.?\/[A-Za-z0-9_.\-\/]*)/g
  while ((m = atPathRe.exec(afterQuote)) !== null) {
    blankRangePreservingNewlines(chars, m.index, m.index + m[0].length)
  }

  return chars.join('')
}

/**
 * 解析文本中 `@` 点名的群内成员 Bot ID 列表（按出现顺序去重）：
 * - 先抹空非正文区域，避免代码块/引用/引号/@path 误唤醒；
 * - 按候选名称（botId 与 displayName）长度降序匹配，并标记已消耗区间，防止短名误命中长名；
 * - 严格检查前后边界，避免邮箱（user@bot）或前缀/后缀粘连误匹配。
 */
export function extractGroupMentions(content, memberExperts) {
  const raw = String(content || '')
  if (!raw || !Array.isArray(memberExperts) || memberExperts.length === 0) return []

  const masked = maskNonMentionRegions(raw)
  const working = Array.from(masked)

  // 收集所有候选（botId + displayName），按长度降序排列
  const candidates = []
  for (const expert of memberExperts) {
    if (!expert || !expert.id) continue
    const seenTokens = new Set()
    for (const token of [expert.id, expert.name]) {
      const clean = String(token || '').trim()
      if (!clean || seenTokens.has(clean)) continue
      seenTokens.add(clean)
      candidates.push({ id: expert.id, token: clean })
    }
  }
  candidates.sort((a, b) => b.token.length - a.token.length || a.id.localeCompare(b.id))

  const earliestById = new Map()

  for (const { id, token } of candidates) {
    const needle = `@${token}`
    const currentText = working.join('')
    let searchFrom = 0
    while (searchFrom < currentText.length) {
      const idx = currentText.indexOf(needle, searchFrom)
      if (idx < 0) break
      const end = idx + needle.length
      searchFrom = idx + 1

      // 前边界：避免邮箱（user@bot）或标识符粘连
      const prevChar = idx > 0 ? currentText[idx - 1] : ''
      if (prevChar && /[A-Za-z0-9_.+-]/.test(prevChar)) continue

      // 后边界：避免 @bot 误匹配 @bot2 或 @前端开发 误匹配 @前端开发部
      const nextChar = end < currentText.length ? currentText[end] : ''
      if (nextChar && /[A-Za-z0-9_\u4e00-\u9fff]/.test(nextChar)) continue

      // 命中：记录该 Bot 的最早出现位置，并将已匹配区间原地置空，防止短名重复命中
      const prevPos = earliestById.get(id)
      if (prevPos === undefined || idx < prevPos) {
        earliestById.set(id, idx)
      }
      blankRangePreservingNewlines(working, idx, end)
      searchFrom = end
    }
  }

  return [...earliestById.entries()]
    .sort((a, b) => a[1] - b[1])
    .map(([id]) => id)
}

/**
 * 为指定群聊中的某个 Bot 选取增量历史消息：
 * - 优先使用内存游标；若内存无记录（如重启后），兜底取该 Bot 上次在群里发言的消息 id；
 * - 首次发言返回完整近期上下文（最多 20 条）；
 * - 后续发言仅返回上次发言之后的增量消息（若增量为空则保留最后一条触发消息）。
 */
function selectIncrementalGroupHistory(groupId, botId, recentRows) {
  if (!Array.isArray(recentRows) || recentRows.length === 0) return []
  const key = historyCursorKey(groupId, botId)
  let cursorId = groupBotHistoryCursor.get(key)

  if (cursorId === undefined || cursorId === null) {
    for (let i = recentRows.length - 1; i >= 0; i -= 1) {
      const row = recentRows[i]
      if (row.senderKind === 'bot' && row.senderId === botId) {
        cursorId = row.id
        break
      }
    }
  }

  if (cursorId === undefined || cursorId === null) {
    return recentRows.slice(-20)
  }

  const cursorIdx = recentRows.findIndex((r) => r.id === cursorId)
  let delta
  if (cursorIdx >= 0) {
    delta = recentRows.slice(cursorIdx + 1)
  } else {
    const numericCursor = Number(cursorId)
    delta = Number.isFinite(numericCursor)
      ? recentRows.filter((r) => Number(r.id) > numericCursor)
      : recentRows.slice(-20)
  }

  if (delta.length === 0) {
    return recentRows.slice(-1)
  }
  return delta.slice(-20)
}

export function createBotGroup({ id, name, memberBotIds = [], defaultBotId = '', sessionId = '' } = {}) {
  const members = Array.isArray(memberBotIds)
    ? [...new Set(memberBotIds.map((x) => String(x || '').trim()).filter(Boolean))]
    : []
  if (members.length === 0) {
    throw new Error('群聊至少需要 1 个成员 Bot')
  }
  const group = createBotGroupRow({ id, name, memberBotIds: members, defaultBotId, sessionId })
  return { ...group, members: resolveMemberExperts(group.memberBotIds) }
}

export function listBotGroups() {
  return listBotGroupRows().map((g) => ({
    ...g,
    members: resolveMemberExperts(g.memberBotIds),
  }))
}

export function getBotGroup(groupId) {
  const g = getBotGroupRow(groupId)
  if (!g) return null
  return { ...g, members: resolveMemberExperts(g.memberBotIds) }
}

export function updateBotGroupMembers(groupId, { name, memberBotIds, defaultBotId } = {}) {
  const updated = updateBotGroupRow(groupId, { name, memberBotIds, defaultBotId })
  if (!updated) throw new Error(`群聊不存在：${groupId}`)
  return { ...updated, members: resolveMemberExperts(updated.memberBotIds) }
}

export function deleteBotGroup(groupId) {
  const deleted = deleteBotGroupRow(groupId)
  if (!deleted) return null
  clearGroupHistoryCursors(deleted.id)
  publishBotEvent({
    eventType: 'group.deleted',
    sessionId: deleted.sessionId,
    payload: { groupId: deleted.id },
  })
  return { ok: true, deleted: true, id: deleted.id }
}

export function listBotGroupMessages(groupId, { limit = 200 } = {}) {
  return listBotGroupMessageRows(groupId, { limit })
}

/**
 * 发送群消息并执行 `@Bot` 路由与接力发言。
 */
export async function sendBotGroupMessage({
  groupId,
  senderKind = 'owner',
  senderId = 'owner',
  senderName = '我',
  content = '',
  maxRelayDepth = 2,
  dshBaseUrl,
  internalToken,
  fetchImpl,
  runTurn,
} = {}) {
  const group = getBotGroup(groupId)
  if (!group) return { ok: false, error: `群聊不存在：${groupId}` }
  const text = String(content || '').trim()
  if (!text) return { ok: false, error: '消息内容不能为空' }

  const mentions = extractGroupMentions(text, group.members)
  const userMessage = insertBotGroupMessage({
    groupId: group.id,
    senderKind,
    senderId,
    senderName,
    content: text,
    mentions,
    relayDepth: 0,
  })

  publishBotEvent({
    eventType: 'group.message',
    sessionId: group.sessionId,
    payload: { groupId: group.id, message: userMessage },
  })

  // 1. 明确群主机器人（Hub）：作为本群唯一调度中心
  const hubBotId = group.defaultBotId || group.memberBotIds[0] || ''
  const hubExpert = group.members.find((m) => m.id === hubBotId)
  const hubLabel = hubExpert?.name ? `${hubExpert.name}（@${hubBotId}）` : `@${hubBotId}`

  // 决定首轮唤醒的 Bot 列表：有 @ 则仅唤醒被 @ 的 Bot；否则唤醒群主（Hub）
  const initialTargets =
    mentions.length > 0
      ? mentions
      : hubBotId
        ? [hubBotId]
        : []

  const parsedRelayDepth =
    maxRelayDepth === undefined || maxRelayDepth === null || maxRelayDepth === ''
      ? 2
      : Number(maxRelayDepth)
  const resolvedMaxRelayDepth = Number.isFinite(parsedRelayDepth) ? Math.max(0, parsedRelayDepth) : 2

  const replies = []
  let currentLayer = initialTargets.map((botId) => ({
    botId,
    depth: 0,
    triggerText: text,
    fromName: senderName,
    dispatchedByHub: false,
  }))

  while (currentLayer.length > 0) {
    // 同一波内去重，防止同一波重复派发给同一个 Bot
    const seenInWave = new Set()
    const batch = []
    for (const item of currentLayer) {
      if (!item || !item.botId || seenInWave.has(item.botId)) continue
      seenInWave.add(item.botId)
      batch.push(item)
    }
    if (batch.length === 0) break

    const settled = await Promise.allSettled(
      batch.map(async (current) => {
        const expert = group.members.find((m) => m.id === current.botId)
        const isHub = current.botId === hubBotId
        const recentRows = listBotGroupMessageRows(group.id, { limit: 50 })
        const historyRows = selectIncrementalGroupHistory(group.id, current.botId, recentRows)
        const history = historyRows
          .map((m) => `${m.senderName || m.senderId}: ${m.content}`)
          .join('\n')

        const botSessionId = group.sessionId
          ? `${group.sessionId}:group:${group.id}:bot:${current.botId}`
          : `group:${group.id}:bot:${current.botId}`
        const roleRules = isHub
          ? [
              '2. 你是本群的群主（唯一调度中心），负责拆解任务、通过 `@成员ID` 或 `@成员名` 并发派活给具体干活机器人，并在干活机器人回报后做统一汇总。',
              '3. 防误 @ 约束：仅在确实需要唤醒对应成员执行任务时才写出 `@成员ID` 或 `@成员名`；做最终汇总或不需要继续派活时，请勿在回复中写出任何 `@成员`。',
            ]
          : [
              `2. 你是本群的执行成员，请只专注完成自己负责的交付并直接向群主（${hubLabel}）汇报结果，不要互相 @ 其他平级机器人，也不要转派任务。`,
              '3. 完成交付后系统会自动通知群主进行统一汇总，无需在回复中手动 @ 其他成员。',
            ]
        const groupContext = [
          `【多 Bot 群聊：${group.name}】`,
          `你的身份：${expert?.name || current.botId}（@${current.botId}）${isHub ? '【群主/调度中心】' : '【执行成员】'}`,
          `本群群主：${hubLabel}`,
          `群成员：${group.members.map((m) => `@${m.id}(${m.name})`).join('、')}`,
          '群聊协作要求：',
          '1. 请严格遵循你的角色设定，直接用中文给出完整、清晰的最终回复。',
          ...roleRules,
          '4. 除非当前任务明确要求查询本地文件或调用特定工具，否则不要调用无关的本地仓库探索/命令工具，也不要输出英文思考过程。',
          `最近聊天记录：\n${history}`,
        ].join('\n')

        let res
        try {
          res = await delegateToBot({
            botId: current.botId,
            task: current.triggerText,
            context: groupContext,
            sessionId: botSessionId,
            ...(dshBaseUrl ? { dshBaseUrl } : {}),
            ...(internalToken ? { internalToken } : {}),
            ...(fetchImpl ? { fetchImpl } : {}),
            ...(runTurn ? { runTurn } : {}),
          })
        } catch (err) {
          const baseMsg = err?.message || String(err)
          const cause = err?.cause
          const code = cause && typeof cause === 'object' && cause.code ? ` [${cause.code}]` : ''
          res = { ok: false, error: `${baseMsg}${code}` }
        }

        const replyText = res.ok
          ? String(res.card?.output || res.summary || '').trim() || '（无输出）'
          : `执行失败：${res.error || '未知错误'}`
        // 仅群主发言中的 @其他Bot 用于派活；非群主（干活机器人）不解析/转发平级 @
        const nextMentions = isHub
          ? extractGroupMentions(replyText, group.members).filter((id) => id !== current.botId)
          : []

        // 每个 Bot 完成后立即落库；若包含实质性交付则自动沉淀为 Artifact 并回写 artifactId
        let botMsg = insertBotGroupMessage({
          groupId: group.id,
          senderKind: 'bot',
          senderId: current.botId,
          senderName: expert?.name || current.botId,
          content: replyText,
          mentions: nextMentions,
          relayDepth: current.depth,
        })
        groupBotHistoryCursor.set(historyCursorKey(group.id, current.botId), botMsg.id)

        if (res.ok) {
          try {
            const spec = detectDeliverableFromContent(replyText, {
              senderName: expert?.name || current.botId,
            })
            if (spec) {
              const artifact = createBotArtifact({
                title: spec.title,
                kind: spec.kind,
                content: spec.content,
                summary: spec.summary,
                metadata: {
                  source: 'group_chat_auto',
                  groupId: group.id,
                  groupName: group.name,
                  messageId: botMsg.id,
                  senderId: current.botId,
                  senderName: expert?.name || current.botId,
                },
                sessionId: group.sessionId,
                groupId: group.id,
                createdBy: current.botId,
              })
              const linked = linkGroupMessageArtifact(botMsg.id, artifact.id)
              if (linked) botMsg = linked
            }
          } catch {
            // 自动沉淀失败不阻断群消息正常落库与广播
          }
        }

        replies.push(botMsg)

        publishBotEvent({
          eventType: 'group.message',
          sessionId: group.sessionId,
          payload: { groupId: group.id, message: botMsg },
        })

        return { current, expert, isHub, res, replyText, nextMentions, botMsg }
      })
    )

    // Hub-and-Spoke 调度推进：
    // - 群主发言中的 @其他Bot -> 同层并发派活给干活机器人（dispatchedByHub: true）
    // - 群主派出的干活机器人全部落库后 -> 若至少有一条成功产出且未超 maxRelayDepth，自动唤醒群主统一汇总
    // - 非群主机器人不转发平级 @，也不再触发循环接力告警
    const nextLayer = []
    const succeededWorkers = []
    let maxWorkerDepth = -1

    for (const outcome of settled) {
      if (outcome.status !== 'fulfilled' || !outcome.value) continue
      const { current, expert, isHub, res, replyText, nextMentions } = outcome.value

      if (isHub) {
        if (res.ok && nextMentions.length > 0 && current.depth < resolvedMaxRelayDepth) {
          for (const targetBotId of nextMentions) {
            if (targetBotId === hubBotId) continue
            nextLayer.push({
              botId: targetBotId,
              depth: current.depth + 1,
              triggerText: replyText,
              fromName: expert?.name || current.botId,
              dispatchedByHub: true,
            })
          }
        }
      } else if (current.dispatchedByHub && res.ok) {
        succeededWorkers.push({
          botId: current.botId,
          name: expert?.name || current.botId,
          replyText,
        })
        if (current.depth > maxWorkerDepth) {
          maxWorkerDepth = current.depth
        }
      }
    }

    if (
      nextLayer.length === 0 &&
      hubBotId &&
      succeededWorkers.length > 0 &&
      maxWorkerDepth < resolvedMaxRelayDepth
    ) {
      const workerNames = succeededWorkers.map((w) => `${w.name}(@${w.botId})`).join('、')
      const summaryTrigger = [
        `本轮派活的干活机器人（${workerNames}）已全部完成并在群内提交交付。`,
        '请作为群主对以上各位成员的交付内容进行统一汇总与结论收敛（若仍需下一波协作再 @ 对应成员；若已完成请直接给出最终汇总，不要再 @ 其他成员）。',
      ].join('\n')
      nextLayer.push({
        botId: hubBotId,
        depth: maxWorkerDepth + 1,
        triggerText: summaryTrigger,
        fromName: '系统汇总通知',
        dispatchedByHub: false,
      })
    }

    currentLayer = nextLayer
  }

  return {
    ok: true,
    groupId: group.id,
    message: userMessage,
    replies,
  }
}

/**
 * 将群消息一键转为 Item 工单追踪。
 */
export function promoteGroupMessageToItem({
  groupId,
  messageId,
  title = '',
  doneMeans = '',
  ownerBotId = '',
} = {}) {
  const group = getBotGroup(groupId)
  if (!group) return { ok: false, error: `群聊不存在：${groupId}` }
  const msg = getBotGroupMessageRow(messageId)
  if (!msg || msg.groupId !== group.id) {
    return { ok: false, error: `群消息不存在：${messageId}` }
  }
  const resolvedOwner =
    String(ownerBotId || '').trim() ||
    (msg.senderKind === 'bot' ? msg.senderId : '') ||
    group.defaultBotId ||
    group.memberBotIds[0] ||
    'director'

  const item = createBotItem({
    title: String(title || msg.content.slice(0, 60)).trim() || `来自群聊 ${group.name} 的追踪项`,
    description: `来源群聊：${group.name}（消息 #${msg.id}，发送者：${msg.senderName || msg.senderId}）\n\n${msg.content}`,
    doneMeans: String(doneMeans || '完成群聊讨论确定的交付目标'),
    ownerBotId: resolvedOwner,
    sessionId: group.sessionId,
  })
  const updatedMsg = linkGroupMessageItem(msg.id, item.id)
  publishBotEvent({
    eventType: 'item.updated',
    itemId: item.id,
    sessionId: group.sessionId,
    payload: { item, sourceGroupId: group.id, sourceMessageId: msg.id },
  })
  return { ok: true, item, message: updatedMsg }
}

/**
 * 将群消息一键存为 Artifact（幂等：若该消息已关联且 Artifact 存在，直接返回已有记录）。
 */
export function promoteGroupMessageToArtifact({
  groupId,
  messageId,
  title = '',
  kind = '',
} = {}) {
  const group = getBotGroup(groupId)
  if (!group) return { ok: false, statusCode: 404, error: `群聊不存在：${groupId}` }
  const msg = getBotGroupMessageRow(messageId)
  if (!msg || msg.groupId !== group.id) {
    return { ok: false, statusCode: 404, error: `群消息不存在：${messageId}` }
  }

  if (msg.artifactId) {
    const existing = getBotArtifact(msg.artifactId)
    if (existing) {
      return { ok: true, existed: true, artifact: existing, message: msg }
    }
  }

  const spec = buildArtifactSpecFromMessage(msg, { title, kind })
  const artifact = createBotArtifact({
    title: spec.title,
    kind: spec.kind,
    content: spec.content,
    summary: spec.summary,
    metadata: {
      source: 'group_chat_manual',
      groupId: group.id,
      groupName: group.name,
      messageId: msg.id,
      senderId: msg.senderId,
      senderName: msg.senderName,
    },
    sessionId: group.sessionId,
    groupId: group.id,
    createdBy: msg.senderId || 'owner',
  })

  const updatedMsg = linkGroupMessageArtifact(msg.id, artifact.id) || { ...msg, artifactId: artifact.id }
  publishBotEvent({
    eventType: 'group.message_updated',
    sessionId: group.sessionId,
    payload: { groupId: group.id, message: updatedMsg, artifactId: artifact.id },
  })

  return { ok: true, existed: false, artifact, message: updatedMsg }
}
