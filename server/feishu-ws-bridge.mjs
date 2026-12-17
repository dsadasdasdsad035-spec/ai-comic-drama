/**
 * 飞书官方长连接（WSClient）桥接服务：
 * 打通 飞书私聊 / 群聊@机器人 ↔ 本地 Bots 群聊 双向对话。
 *
 * 能力覆盖：
 * 1. 维护每个 feishu 连接器的 WSClient 实例与运行状态
 *    （wsStatus / wsLastError / wsReceivedCount / wsConnectedAt）；
 * 2. 连接器 enabled !== false、已配置 appId + appSecret 且 config.wsEnabled !== false 时
 *    自动拉起 lark.WSClient + EventDispatcher 监听 im.message.receive_v1；
 * 3. message_id 内存 LRU + TTL 去重，防止飞书重推导致重复触发；
 * 4. 私聊（p2p）直接触发，群聊（group）仅当 mentions 非空 / @机器人 时触发，
 *    自动清理 @_user_1 等占位符；
 * 5. 路由至 config.targetGroupId（缺省取首个活跃 Bots 群聊），调用 sendBotGroupMessage
 *    等待本轮 Bot 回复（过滤 NO_REPLY）；
 * 6. 通过飞书 SDK（im.v1.message.reply 优先，失败回退 im.v1.message.create）
 *    将回复回发至原飞书会话，支持长文本分段保护。
 */
import * as lark from '@larksuiteoapi/node-sdk'
import { getBotConnectorRow, listBotConnectorRows } from './bot-db.mjs'
import { decryptCredentials } from './bot-connectors.mjs'
import { listBotGroups, sendBotGroupMessage } from './bot-group-chat.mjs'

const MESSAGE_DEDUP_TTL_MS = 10 * 60 * 1000
const MESSAGE_DEDUP_MAX_SIZE = 2000
const FEISHU_MAX_CHUNK_CHARS = 3800
const FEISHU_MAX_CHUNKS = 5

/** @type {Map<string, any>} */
const bridgeRegistry = new Map()

/** @type {Map<string, number>} */
const seenMessageIds = new Map()

function pruneSeenMessages(now = Date.now()) {
  for (const [id, ts] of seenMessageIds.entries()) {
    if (now - ts > MESSAGE_DEDUP_TTL_MS) {
      seenMessageIds.delete(id)
    }
  }
  while (seenMessageIds.size > MESSAGE_DEDUP_MAX_SIZE) {
    const oldestKey = seenMessageIds.keys().next().value
    if (!oldestKey) break
    seenMessageIds.delete(oldestKey)
  }
}

export function isDuplicateFeishuMessage(messageId, now = Date.now()) {
  const id = String(messageId || '').trim()
  if (!id) return false
  pruneSeenMessages(now)
  if (seenMessageIds.has(id)) {
    // LRU: refresh recency
    seenMessageIds.delete(id)
    seenMessageIds.set(id, now)
    return true
  }
  seenMessageIds.set(id, now)
  pruneSeenMessages(now)
  return false
}

export function clearFeishuMessageDedup() {
  seenMessageIds.clear()
}

function resolveFeishuCredentials(row) {
  const config = row?.config && typeof row.config === 'object' ? row.config : {}
  const creds = decryptCredentials(row?.credentialsEnc || '')
  const appId = String(config.appId || config.oauthClientId || creds.appId || '').trim()
  const appSecret = String(creds.appSecret || creds.oauthClientSecret || config.appSecret || '').trim()
  return { appId, appSecret, config, creds }
}

/**
 * 解析飞书 im.message.receive_v1 事件。
 * 返回 null 表示应忽略（如非文本、机器人自身消息、群聊未 @ 等）。
 */
export function parseFeishuMessageEvent(data) {
  const event = data?.event && typeof data.event === 'object' ? data.event : data
  if (!event || typeof event !== 'object') return null

  const sender = event.sender || {}
  const senderType = String(sender.sender_type || '').toLowerCase()
  if (senderType === 'app' || senderType === 'bot') {
    return null
  }

  const message = event.message || {}
  const messageId = String(message.message_id || '').trim()
  const chatId = String(message.chat_id || '').trim()
  const chatType = String(message.chat_type || 'p2p').trim().toLowerCase()
  const messageType = String(message.message_type || 'text').trim().toLowerCase()

  if (!chatId && !messageId) return null
  if (messageType && messageType !== 'text') return null

  let rawText = ''
  const rawContent = message.content
  if (typeof rawContent === 'string' && rawContent.trim()) {
    try {
      const parsed = JSON.parse(rawContent)
      if (parsed && typeof parsed === 'object' && typeof parsed.text === 'string') {
        rawText = parsed.text
      } else {
        rawText = rawContent
      }
    } catch {
      rawText = rawContent
    }
  } else if (rawContent && typeof rawContent === 'object' && typeof rawContent.text === 'string') {
    rawText = rawContent.text
  }

  const mentions = Array.isArray(message.mentions) ? message.mentions : []
  if (chatType === 'group') {
    const hasMention = mentions.length > 0 || /@_user_\d+/.test(rawText)
    if (!hasMention) return null
  }

  let cleanText = String(rawText || '')
  for (const m of mentions) {
    if (m?.key) {
      cleanText = cleanText.split(String(m.key)).join(' ')
    }
  }
  cleanText = cleanText
    .replace(/@_user_\d+/g, ' ')
    .replace(/@_all\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()

  if (!cleanText) return null

  const openId = String(sender?.sender_id?.open_id || sender?.open_id || '').trim()
  const userId = String(sender?.sender_id?.user_id || '').trim()
  const senderLabel = openId ? `飞书用户 (${openId.slice(-6)})` : '飞书用户'

  return {
    messageId,
    chatId,
    chatType,
    text: cleanText,
    rawText,
    openId,
    userId,
    senderName: senderLabel,
    mentions,
  }
}

/**
 * 从 sendBotGroupMessage 的 replies 中提取有效回复文本（过滤 NO_REPLY 与空输出）。
 */
export function extractBotReplyText(replies = []) {
  if (!Array.isArray(replies) || replies.length === 0) return ''
  const valid = []
  for (const r of replies) {
    const text = String(r?.content || '').trim()
    if (!text) continue
    if (text === 'NO_REPLY' || text === '（无输出）') continue
    if (/^NO_REPLY[\s.!。！]*$/i.test(text)) continue
    valid.push({
      senderName: String(r?.senderName || r?.senderId || 'Bot').trim(),
      content: text,
    })
  }
  if (valid.length === 0) return ''
  if (valid.length === 1) return valid[0].content
  return valid.map((item) => `【${item.senderName}】\n${item.content}`).join('\n\n')
}

/**
 * 长文本分段保护：按最大字符数切分，超出最大段数时截断并附提示。
 */
export function splitFeishuText(text, maxChars = FEISHU_MAX_CHUNK_CHARS, maxChunks = FEISHU_MAX_CHUNKS) {
  const src = String(text || '').trim()
  if (!src) return []
  if (src.length <= maxChars) return [src]

  const chunks = []
  let offset = 0
  while (offset < src.length && chunks.length < maxChunks) {
    let end = Math.min(offset + maxChars, src.length)
    if (end < src.length) {
      const nl = src.lastIndexOf('\n', end)
      if (nl > offset + Math.floor(maxChars * 0.5)) {
        end = nl
      }
    }
    chunks.push(src.slice(offset, end).trim())
    offset = end
    while (offset < src.length && (src[offset] === '\n' || src[offset] === '\r')) offset += 1
  }
  if (offset < src.length && chunks.length > 0) {
    const lastIdx = chunks.length - 1
    chunks[lastIdx] = `${chunks[lastIdx].slice(0, Math.max(0, maxChars - 30))}\n\n…（回复较长已截断）`
  }
  return chunks.filter(Boolean)
}

/**
 * 通过飞书 SDK 回发消息：优先 im.v1.message.reply，失败回退 im.v1.message.create。
 */
async function sendReplyToFeishu(apiClient, { messageId, chatId, text }) {
  const chunks = splitFeishuText(text)
  if (chunks.length === 0) return { ok: false, error: '回复内容为空' }

  const results = []
  for (let i = 0; i < chunks.length; i += 1) {
    const content = JSON.stringify({ text: chunks[i] })
    let sent = false
    let lastErr = null

    if (i === 0 && messageId && typeof apiClient?.im?.v1?.message?.reply === 'function') {
      try {
        const res = await apiClient.im.v1.message.reply({
          path: { message_id: messageId },
          data: { msg_type: 'text', content },
        })
        if (res && res.code !== undefined && res.code !== 0) {
          throw new Error(res.msg || `code=${res.code}`)
        }
        results.push({ method: 'reply', res })
        sent = true
      } catch (err) {
        lastErr = err
      }
    }

    if (!sent && chatId && typeof apiClient?.im?.v1?.message?.create === 'function') {
      const res = await apiClient.im.v1.message.create({
        params: { receive_id_type: 'chat_id' },
        data: {
          receive_id: chatId,
          msg_type: 'text',
          content,
        },
      })
      if (res && res.code !== undefined && res.code !== 0) {
        throw new Error(res.msg || `code=${res.code}`)
      }
      results.push({ method: 'create', res })
      sent = true
    }

    if (!sent) {
      throw lastErr || new Error('飞书回发失败：缺少可用的 reply/create 接口或 chatId')
    }
  }
  return { ok: true, chunks: results.length, results }
}

function resolveTargetGroupId(connectorRow) {
  const configured = String(connectorRow?.config?.targetGroupId || '').trim()
  if (configured) return configured
  const groups = listBotGroups()
  if (Array.isArray(groups) && groups.length > 0) {
    const active = groups.find((g) => g && g.archived !== true) || groups[0]
    return String(active?.id || '').trim()
  }
  return ''
}

/**
 * 处理单条飞书入站消息事件（可独立用于单测）。
 */
export async function handleFeishuIncomingMessage(
  connectorId,
  eventData,
  { apiClient = null, router = null, onError = null } = {},
) {
  const parsed = parseFeishuMessageEvent(eventData)
  if (!parsed) {
    return { ok: true, ignored: true, reason: 'filtered' }
  }

  if (parsed.messageId && isDuplicateFeishuMessage(parsed.messageId)) {
    return { ok: true, ignored: true, reason: 'duplicate', messageId: parsed.messageId }
  }

  const entry = bridgeRegistry.get(connectorId)
  if (entry) {
    entry.wsReceivedCount = (entry.wsReceivedCount || 0) + 1
  }

  const row = getBotConnectorRow(connectorId)
  if (!row) {
    return { ok: false, error: `连接器不存在：${connectorId}` }
  }

  const targetGroupId = resolveTargetGroupId(row)
  if (!targetGroupId) {
    const errMsg = '未找到可路由的本地 Bots 群聊（请先创建群聊或配置 targetGroupId）'
    if (entry) entry.wsLastError = errMsg
    return { ok: false, error: errMsg }
  }

  const routeFn =
    typeof router === 'function'
      ? router
      : (params) => sendBotGroupMessage(params)

  let routeRes
  try {
    routeRes = await routeFn({
      groupId: targetGroupId,
      senderKind: 'external',
      senderId: parsed.openId ? `feishu:${parsed.openId}` : 'feishu:user',
      senderName: parsed.senderName,
      content: parsed.text,
      source: 'feishu_ws',
      connectorId,
      feishuChatId: parsed.chatId,
      feishuMessageId: parsed.messageId,
    })
  } catch (err) {
    const errMsg = err?.message || String(err)
    if (entry) entry.wsLastError = errMsg
    if (typeof onError === 'function') onError(err)
    return { ok: false, error: errMsg }
  }

  if (!routeRes?.ok) {
    const errMsg = routeRes?.error || '群聊路由执行失败'
    if (entry) entry.wsLastError = errMsg
    return { ok: false, error: errMsg }
  }

  const replyText = extractBotReplyText(routeRes.replies)
  if (!replyText) {
    return { ok: true, replied: false, reason: 'no_reply', groupId: targetGroupId }
  }

  const client = apiClient || entry?.apiClient
  if (!client) {
    return { ok: false, error: '飞书 API Client 未初始化' }
  }

  try {
    const sendRes = await sendReplyToFeishu(client, {
      messageId: parsed.messageId,
      chatId: parsed.chatId,
      text: replyText,
    })
    return {
      ok: true,
      replied: true,
      groupId: targetGroupId,
      replyText,
      sendRes,
    }
  } catch (err) {
    const errMsg = err?.message || String(err)
    if (entry) entry.wsLastError = errMsg
    if (typeof onError === 'function') onError(err)
    return { ok: false, error: errMsg }
  }
}

function defaultWsStatus() {
  return {
    wsStatus: 'disconnected',
    wsLastError: '',
    wsReceivedCount: 0,
    wsConnectedAt: '',
  }
}

export function getFeishuWsStatus(connectorId) {
  const id = String(connectorId || '').trim()
  const entry = bridgeRegistry.get(id)
  if (!entry) return defaultWsStatus()
  return {
    wsStatus: entry.wsStatus || 'disconnected',
    wsLastError: entry.wsLastError || '',
    wsReceivedCount: Number(entry.wsReceivedCount || 0),
    wsConnectedAt: entry.wsConnectedAt || '',
  }
}

export async function stopFeishuWsBridge(connectorId) {
  const id = String(connectorId || '').trim()
  const entry = bridgeRegistry.get(id)
  if (!entry) {
    return { ok: true, ...defaultWsStatus() }
  }
  try {
    if (entry.wsClient && typeof entry.wsClient.close === 'function') {
      await entry.wsClient.close({ force: true })
    }
  } catch {
    // 忽略关闭异常
  }
  entry.wsClient = null
  entry.wsStatus = 'disconnected'
  entry.wsConnectedAt = ''
  return { ok: true, ...getFeishuWsStatus(id) }
}

export async function startFeishuWsBridge(
  connectorId,
  { createWsClient = null, createApiClient = null, createEventDispatcher = null, router = null } = {},
) {
  const id = String(connectorId || '').trim()
  if (!id) return { ok: false, error: 'connectorId 不能为空', ...defaultWsStatus() }

  const row = getBotConnectorRow(id)
  if (!row) {
    await stopFeishuWsBridge(id)
    bridgeRegistry.delete(id)
    return { ok: false, error: `连接器不存在：${id}`, ...defaultWsStatus() }
  }
  if (row.provider !== 'feishu') {
    return { ok: false, error: `连接器 ${id} 不是飞书类型`, ...defaultWsStatus() }
  }

  const { appId, appSecret, config } = resolveFeishuCredentials(row)
  const shouldRun = row.enabled !== false && config.wsEnabled !== false && Boolean(appId && appSecret)

  if (!shouldRun) {
    await stopFeishuWsBridge(id)
    const existing = bridgeRegistry.get(id)
    if (existing) {
      existing.wsLastError = ''
    }
    return { ok: true, skipped: true, ...getFeishuWsStatus(id) }
  }

  // 先停止旧连接
  await stopFeishuWsBridge(id)

  const prev = bridgeRegistry.get(id)
  const entry = {
    connectorId: id,
    appId,
    wsStatus: 'connecting',
    wsLastError: '',
    wsReceivedCount: prev?.wsReceivedCount || 0,
    wsConnectedAt: '',
    wsClient: null,
    apiClient: null,
    eventDispatcher: null,
    router,
  }
  bridgeRegistry.set(id, entry)

  try {
    const apiClient =
      typeof createApiClient === 'function'
        ? createApiClient({ appId, appSecret })
        : new lark.Client({
            appId,
            appSecret,
            loggerLevel: lark.LoggerLevel.warn,
          })

    const eventDispatcher =
      typeof createEventDispatcher === 'function'
        ? createEventDispatcher({ appId, appSecret })
        : new lark.EventDispatcher({ loggerLevel: lark.LoggerLevel.warn })

    eventDispatcher.register({
      'im.message.receive_v1': async (data) => {
        try {
          await handleFeishuIncomingMessage(id, data, {
            apiClient,
            router: entry.router,
          })
        } catch (err) {
          entry.wsLastError = err?.message || String(err)
          console.error(`[feishu-ws:${id}] 处理入站消息异常:`, err)
        }
      },
    })

    const wsClient =
      typeof createWsClient === 'function'
        ? createWsClient({ appId, appSecret })
        : new lark.WSClient({
            appId,
            appSecret,
            loggerLevel: lark.LoggerLevel.warn,
          })

    entry.apiClient = apiClient
    entry.eventDispatcher = eventDispatcher
    entry.wsClient = wsClient

    await wsClient.start({ eventDispatcher })

    entry.wsStatus = 'connected'
    entry.wsLastError = ''
    entry.wsConnectedAt = new Date().toISOString()
    return { ok: true, ...getFeishuWsStatus(id) }
  } catch (err) {
    const errMsg = err?.message || String(err)
    entry.wsStatus = 'error'
    entry.wsLastError = errMsg
    entry.wsConnectedAt = ''
    return { ok: false, error: errMsg, ...getFeishuWsStatus(id) }
  }
}

export async function reconnectFeishuWsBridge(connectorId, options = {}) {
  await stopFeishuWsBridge(connectorId)
  return startFeishuWsBridge(connectorId, options)
}

export async function bootstrapFeishuWsBridges(options = {}) {
  const rows = listBotConnectorRows({ provider: 'feishu' })
  const results = []
  for (const row of rows) {
    const { appId, appSecret, config } = resolveFeishuCredentials(row)
    if (row.enabled !== false && config.wsEnabled !== false && appId && appSecret) {
      const res = await startFeishuWsBridge(row.id, options)
      results.push({ id: row.id, ...res })
    }
  }
  return results
}

export async function stopAllFeishuWsBridges() {
  const ids = Array.from(bridgeRegistry.keys())
  for (const id of ids) {
    await stopFeishuWsBridge(id)
  }
}
