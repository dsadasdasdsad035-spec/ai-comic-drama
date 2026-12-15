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
  linkGroupMessageItem,
  listBotGroupMessageRows,
  listBotGroupRows,
  updateBotGroupRow,
} from './bot-db.mjs'
import { publishBotEvent } from './bot-event-bus.mjs'
import { delegateToBot } from './bot-orchestrator.mjs'

function resolveMemberExperts(memberBotIds) {
  const all = listAllExperts()
  const byId = new Map(all.map((e) => [e.id, e]))
  return memberBotIds.map((id) => byId.get(id) || { id, name: id, description: '' })
}

/**
 * 解析文本中 `@` 点名的群内成员 Bot ID 列表（按出现顺序去重）。
 */
export function extractGroupMentions(content, memberExperts) {
  const text = String(content || '')
  if (!text || !Array.isArray(memberExperts) || memberExperts.length === 0) return []
  const matches = []
  for (const expert of memberExperts) {
    const candidates = [expert.id, expert.name].filter(Boolean)
    let earliest = -1
    for (const token of candidates) {
      const idx = text.indexOf(`@${token}`)
      if (idx >= 0 && (earliest < 0 || idx < earliest)) {
        earliest = idx
      }
    }
    if (earliest >= 0) {
      matches.push({ id: expert.id, pos: earliest })
    }
  }
  matches.sort((a, b) => a.pos - b.pos)
  return matches.map((m) => m.id)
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

  // 决定首轮唤醒的 Bot 列表：有 @ 则仅唤醒被 @ 的 Bot；否则唤醒默认主 Bot
  const initialTargets =
    mentions.length > 0
      ? mentions
      : group.defaultBotId
        ? [group.defaultBotId]
        : group.memberBotIds.slice(0, 1)

  const parsedRelayDepth =
    maxRelayDepth === undefined || maxRelayDepth === null || maxRelayDepth === ''
      ? 2
      : Number(maxRelayDepth)
  const resolvedMaxRelayDepth = Number.isFinite(parsedRelayDepth) ? Math.max(0, parsedRelayDepth) : 2

  const replies = []
  const relayWarnings = []
  let currentLayer = initialTargets.map((botId) => ({
    botId,
    depth: 0,
    triggerText: text,
    fromName: senderName,
  }))
  const spokenInRound = new Set()

  while (currentLayer.length > 0) {
    // 同一层统一去重并校验 spokenInRound，提前标记本层发言者
    const batch = []
    for (const item of currentLayer) {
      if (!item || spokenInRound.has(item.botId)) continue
      spokenInRound.add(item.botId)
      batch.push(item)
    }
    if (batch.length === 0) break

    const settled = await Promise.allSettled(
      batch.map(async (current) => {
        const expert = group.members.find((m) => m.id === current.botId)
        const history = listBotGroupMessageRows(group.id, { limit: 20 })
          .map((m) => `${m.senderName || m.senderId}: ${m.content}`)
          .join('\n')

        const botSessionId = group.sessionId
          ? `${group.sessionId}:group:${group.id}:bot:${current.botId}`
          : `group:${group.id}:bot:${current.botId}`
        const groupContext = [
          `【多 Bot 群聊：${group.name}】`,
          `你的身份：${expert?.name || current.botId}（@${current.botId}）`,
          `群成员：${group.members.map((m) => `@${m.id}(${m.name})`).join('、')}`,
          '群聊协作要求：',
          '1. 请严格遵循你的角色设定，直接用中文给出完整、清晰的最终回复。',
          '2. 如需在群内点名其他成员接力协作，请在最终回复中直接使用 `@成员ID` 或 `@成员名`。',
          '3. 除非当前任务明确要求查询本地文件或调用特定工具，否则不要调用无关的本地仓库探索/命令工具，也不要输出英文思考过程。',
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
        const nextMentions = extractGroupMentions(replyText, group.members).filter((id) => id !== current.botId)

        // 每个 Bot 完成后立即落库并推送 SSE 回群，无需等待同层最慢的 Bot
        const botMsg = insertBotGroupMessage({
          groupId: group.id,
          senderKind: 'bot',
          senderId: current.botId,
          senderName: expert?.name || current.botId,
          content: replyText,
          mentions: nextMentions,
          relayDepth: current.depth,
        })
        replies.push(botMsg)

        publishBotEvent({
          eventType: 'group.message',
          sessionId: group.sessionId,
          payload: { groupId: group.id, message: botMsg },
        })

        return { current, expert, res, replyText, nextMentions, botMsg }
      })
    )

    // 等本层全部并发任务 settle 后，汇总本层所有成功回复中解析出的下一层 @ 接力目标（按 depth + 1）
    const nextLayer = []
    for (const outcome of settled) {
      if (outcome.status !== 'fulfilled' || !outcome.value) continue
      const { current, expert, res, replyText, nextMentions, botMsg } = outcome.value
      const msgWarnings = []
      if (res.ok && nextMentions.length > 0 && current.depth < resolvedMaxRelayDepth) {
        for (const targetBotId of nextMentions) {
          if (!spokenInRound.has(targetBotId)) {
            nextLayer.push({
              botId: targetBotId,
              depth: current.depth + 1,
              triggerText: replyText,
              fromName: expert?.name || current.botId,
            })
          } else {
            const targetExpert = group.members.find((m) => m.id === targetBotId)
            const targetLabel = targetExpert?.name ? `${targetExpert.name}(@${targetBotId})` : `@${targetBotId}`
            const fromLabel = expert?.name || current.botId
            const warning = `检测到循环接力：${fromLabel} 再次 @${targetLabel}，但 ${targetLabel} 本轮已发言，已自动拦截以防死循环。`
            msgWarnings.push(warning)
            relayWarnings.push(warning)
            publishBotEvent({
              eventType: 'group.relay_warning',
              sessionId: group.sessionId,
              payload: {
                groupId: group.id,
                messageId: botMsg.id,
                fromBotId: current.botId,
                targetBotId,
                depth: current.depth,
                relayWarning: warning,
              },
            })
          }
        }
      }
      if (msgWarnings.length > 0) {
        botMsg.relayWarning = msgWarnings.join('；')
      }
    }

    currentLayer = nextLayer
  }

  return {
    ok: true,
    groupId: group.id,
    message: userMessage,
    replies,
    ...(relayWarnings.length > 0 ? { relayWarning: relayWarnings.join('；'), relayWarnings } : {}),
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
