/**
 * 外部连接器框架与事件归一化（P2 核心）。
 *
 * 能力覆盖：
 * 1. ConnectorProvider 插件抽象与注册机制；
 * 2. 凭据 AES-256-GCM 加密落盘托管（支持 token / oauth 双模式），接口返回严格脱敏；
 * 3. 内置 GitHub、飞书（Feishu）、Slack 适配器：
 *    - 连接状态与连通性测试（支持 fetch 注入便于单测）
 *    - 消息通知发送
 *    - 外部事件归一化写入 bot-event-bus.mjs（自动驱动匹配的 wait Trigger）
 *    - 外部审批回调处理（自动联动 replyToDelegatedTask 唤醒挂起任务）
 */
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import {
  addBotItemComment,
  deleteBotConnectorRow,
  getBotConnectorRow,
  listBotConnectorRows,
  updateBotConnectorTestState,
  upsertBotConnectorRow,
} from './bot-db.mjs'
import { publishBotEvent } from './bot-event-bus.mjs'
import { replyToDelegatedTask } from './bot-orchestrator.mjs'
import { statePath } from './paths.mjs'

// ============================================================================
// 凭据加密（AES-256-GCM）与脱敏工具
// ============================================================================

const SENSITIVE_KEYS = new Set([
  'token',
  'accessToken',
  'refreshToken',
  'clientSecret',
  'webhookSecret',
  'signingSecret',
  'appSecret',
  'apiKey',
])

function getMasterKey() {
  const envSecret = String(process.env.BOT_CONNECTOR_SECRET || '').trim()
  if (envSecret) {
    return crypto.createHash('sha256').update(envSecret).digest()
  }
  const keyFile = statePath(process.cwd(), 'dsh', '.connector-key')
  fs.mkdirSync(path.dirname(keyFile), { recursive: true })
  if (fs.existsSync(keyFile)) {
    const raw = fs.readFileSync(keyFile, 'utf8').trim()
    if (raw.length >= 64) {
      return Buffer.from(raw.slice(0, 64), 'hex')
    }
  }
  const key = crypto.randomBytes(32)
  fs.writeFileSync(keyFile, key.toString('hex'), { mode: 0o600 })
  return key
}

export function encryptCredentials(credsObj = {}) {
  if (!credsObj || typeof credsObj !== 'object' || Object.keys(credsObj).length === 0) return ''
  const key = getMasterKey()
  const iv = crypto.randomBytes(12)
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv)
  const plaintext = JSON.stringify(credsObj)
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()])
  const tag = cipher.getAuthTag()
  return `v1:${iv.toString('hex')}:${tag.toString('hex')}:${encrypted.toString('hex')}`
}

export function decryptCredentials(encText = '') {
  const raw = String(encText || '').trim()
  if (!raw) return {}
  try {
    const parts = raw.split(':')
    if (parts.length !== 4 || parts[0] !== 'v1') return {}
    const key = getMasterKey()
    const iv = Buffer.from(parts[1], 'hex')
    const tag = Buffer.from(parts[2], 'hex')
    const data = Buffer.from(parts[3], 'hex')
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv)
    decipher.setAuthTag(tag)
    const decrypted = Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8')
    const parsed = JSON.parse(decrypted)
    return parsed && typeof parsed === 'object' ? parsed : {}
  } catch {
    return {}
  }
}

export function maskSecretValue(value) {
  const s = String(value || '')
  if (!s) return ''
  if (s.length <= 6) return '****'
  return `${s.slice(0, 3)}****${s.slice(-4)}`
}

export function maskCredentialsObject(creds = {}) {
  const masked = {}
  for (const [k, v] of Object.entries(creds || {})) {
    if (v === undefined || v === null || v === '') continue
    if (SENSITIVE_KEYS.has(k) || /secret|token|key|password/i.test(k)) {
      masked[k] = maskSecretValue(v)
    } else {
      masked[k] = v
    }
  }
  return masked
}

function sanitizeConnectorForApi(row) {
  if (!row) return null
  const creds = decryptCredentials(row.credentialsEnc)
  const { credentialsEnc: _removed, ...rest } = row
  return {
    ...rest,
    hasCredentials: Object.keys(creds).length > 0,
    credentialsMasked: maskCredentialsObject(creds),
  }
}

function verifyHmacSha256Hex(secret, rawBody, signatureHeader, prefix = 'sha256=') {
  const key = String(secret || '').trim()
  if (!key) return true
  const provided = String(signatureHeader || '').trim()
  if (!provided) return false
  const digest = crypto.createHmac('sha256', key).update(String(rawBody ?? ''), 'utf8').digest('hex')
  const expected = `${prefix}${digest}`
  const normalized = provided.startsWith(prefix) ? provided : `${prefix}${provided}`
  const a = Buffer.from(expected, 'utf8')
  const b = Buffer.from(normalized, 'utf8')
  if (a.length !== b.length) return false
  return crypto.timingSafeEqual(a, b)
}

// ============================================================================
// ConnectorProvider 插件抽象与注册表
// ============================================================================

const providerRegistry = new Map()

export function registerConnectorProvider(providerId, impl) {
  const id = String(providerId || '').trim().toLowerCase()
  if (!id || !impl || typeof impl !== 'object') {
    throw new Error('registerConnectorProvider 需要合法的 providerId 与实现对象')
  }
  providerRegistry.set(id, { id, ...impl })
}

export function getConnectorProvider(providerId) {
  return providerRegistry.get(String(providerId || '').trim().toLowerCase()) || null
}

export function listConnectorProviders() {
  return Array.from(providerRegistry.values()).map((p) => ({
    id: p.id,
    displayName: p.displayName || p.id,
    supportedAuthModes: p.supportedAuthModes || ['token'],
    description: p.description || '',
  }))
}

// ============================================================================
// 内置 Provider 1：GitHub
// ============================================================================

registerConnectorProvider('github', {
  displayName: 'GitHub',
  supportedAuthModes: ['token', 'oauth'],
  description: 'GitHub 仓库事件、PR/Issue 通知与评论审批',
  getAuthUrl({ config = {}, state = '' } = {}) {
    const clientId = String(config.oauthClientId || '').trim()
    const redirectUri = String(config.oauthRedirectUri || '').trim()
    const scope = String(config.oauthScopes || 'repo read:user').trim()
    const params = new URLSearchParams({
      client_id: clientId,
      redirect_uri: redirectUri,
      scope,
      state: String(state || ''),
    })
    return `https://github.com/login/oauth/authorize?${params.toString()}`
  },
  verifyWebhook({ credentials = {}, rawBody = '', headers = {} }) {
    const secret = credentials.webhookSecret || ''
    if (!secret) return true
    const sig = headers['x-hub-signature-256'] || headers['X-Hub-Signature-256'] || ''
    return verifyHmacSha256Hex(secret, rawBody, sig, 'sha256=')
  },
  async testConnection({ config = {}, credentials = {}, fetchImpl = globalThis.fetch } = {}) {
    const token = credentials.accessToken || credentials.token || ''
    if (!token) {
      return { ok: false, error: '缺少 GitHub Token / AccessToken' }
    }
    const baseUrl = String(config.baseUrl || 'https://api.github.com').replace(/\/+$/, '')
    const res = await fetchImpl(`${baseUrl}/user`, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/vnd.github+json',
        'User-Agent': 'ai-comic-drama-bot-connector',
      },
    })
    if (!res.ok) {
      return { ok: false, error: `GitHub API 返回 HTTP ${res.status}` }
    }
    const data = await res.json().catch(() => ({}))
    return { ok: true, detail: { login: data.login || '', baseUrl } }
  },
  async sendNotification({ config = {}, credentials = {}, message = '', title = '', target = '', fetchImpl = globalThis.fetch } = {}) {
    const token = credentials.accessToken || credentials.token || ''
    const repo = String(target || config.repo || '').trim()
    const issueNumber = config.defaultIssueNumber
    if (!token || !repo) {
      return { ok: false, error: 'GitHub 通知需要配置 token 与 repo（owner/repo）' }
    }
    const baseUrl = String(config.baseUrl || 'https://api.github.com').replace(/\/+$/, '')
    const url = issueNumber
      ? `${baseUrl}/repos/${repo}/issues/${issueNumber}/comments`
      : `${baseUrl}/repos/${repo}/issues`
    const body = issueNumber
      ? { body: title ? `**${title}**\n\n${message}` : message }
      : { title: title || 'Bot 通知', body: message }
    const res = await fetchImpl(url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/vnd.github+json',
        'Content-Type': 'application/json',
        'User-Agent': 'ai-comic-drama-bot-connector',
      },
      body: JSON.stringify(body),
    })
    if (!res.ok) {
      return { ok: false, error: `GitHub 通知发送失败：HTTP ${res.status}` }
    }
    const data = await res.json().catch(() => ({}))
    return { ok: true, externalId: String(data.id || ''), url: data.html_url || '' }
  },
  normalizeEvent({ eventName = '', headers = {}, payload = {} }) {
    const ghEvent = String(eventName || headers['x-github-event'] || headers['X-GitHub-Event'] || 'event').toLowerCase()
    const action = String(payload?.action || '').toLowerCase()
    let eventType = `github.${ghEvent}`
    if (ghEvent === 'pull_request') {
      eventType = action ? `github.pr.${action}` : 'github.pr.updated'
    } else if (ghEvent === 'issues') {
      eventType = action ? `github.issue.${action}` : 'github.issue.updated'
    } else if (ghEvent === 'issue_comment') {
      eventType = 'github.comment.created'
    }
    return {
      eventType,
      summary:
        payload?.pull_request?.title ||
        payload?.issue?.title ||
        payload?.comment?.body?.slice(0, 120) ||
        `GitHub ${ghEvent} ${action}`.trim(),
      actor: payload?.sender?.login || '',
      repo: payload?.repository?.full_name || '',
      raw: payload,
    }
  },
  parseApprovalCallback({ payload = {} }) {
    if (payload?.approval && payload.approval.taskId) {
      return {
        taskId: String(payload.approval.taskId),
        itemId: payload.approval.itemId != null ? Number(payload.approval.itemId) : null,
        decision: String(payload.approval.decision || 'approved'),
        answer: String(payload.approval.answer || payload.approval.decision || 'approved'),
        actor: String(payload.approval.actor || payload?.sender?.login || 'github-user'),
      }
    }
    const commentBody = String(payload?.comment?.body || '').trim()
    const match = commentBody.match(/^\/(approve|reject)\s+([a-zA-Z0-9_-]+)(?:\s+([\s\S]+))?$/i)
    if (match) {
      const decision = match[1].toLowerCase() === 'approve' ? 'approved' : 'rejected'
      return {
        taskId: match[2],
        itemId: null,
        decision,
        answer: (match[3] || '').trim() || decision,
        actor: String(payload?.sender?.login || 'github-user'),
      }
    }
    return null
  },
})

// ============================================================================
// 内置 Provider 2：飞书（Feishu）
// ============================================================================

registerConnectorProvider('feishu', {
  displayName: '飞书 (Feishu)',
  supportedAuthModes: ['token', 'oauth'],
  description: '飞书机器人消息通知、事件订阅与审批卡片回调',
  getAuthUrl({ config = {}, state = '' } = {}) {
    const appId = String(config.oauthClientId || config.appId || '').trim()
    const redirectUri = String(config.oauthRedirectUri || '').trim()
    const params = new URLSearchParams({ app_id: appId, redirect_uri: redirectUri, state: String(state || '') })
    return `https://open.feishu.cn/open-apis/authen/v1/authorize?${params.toString()}`
  },
  verifyWebhook({ credentials = {}, rawBody = '', headers = {} }) {
    const secret = credentials.webhookSecret || credentials.signingSecret || ''
    if (!secret) return true
    const sig = headers['x-lark-signature'] || headers['X-Lark-Signature'] || headers['x-feishu-signature'] || ''
    return verifyHmacSha256Hex(secret, rawBody, sig, 'sha256=')
  },
  async testConnection({ config = {}, credentials = {}, fetchImpl = globalThis.fetch } = {}) {
    const webhookUrl = String(config.webhookUrl || '').trim()
    const token = credentials.accessToken || credentials.token || ''
    if (!webhookUrl && !token) {
      return { ok: false, error: '缺少飞书 webhookUrl 或 accessToken' }
    }
    if (webhookUrl) {
      const res = await fetchImpl(webhookUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ msg_type: 'text', content: { text: '[连通性测试] Bot 连接器测试成功' } }),
      })
      if (!res.ok) return { ok: false, error: `飞书 Webhook 返回 HTTP ${res.status}` }
      return { ok: true, detail: { mode: 'webhook' } }
    }
    const baseUrl = String(config.baseUrl || 'https://open.feishu.cn').replace(/\/+$/, '')
    const res = await fetchImpl(`${baseUrl}/open-apis/bot/v3/info/`, {
      method: 'GET',
      headers: { Authorization: `Bearer ${token}` },
    })
    if (!res.ok) return { ok: false, error: `飞书 OpenAPI 返回 HTTP ${res.status}` }
    return { ok: true, detail: { mode: 'openapi' } }
  },
  async sendNotification({ config = {}, credentials = {}, message = '', title = '', fetchImpl = globalThis.fetch } = {}) {
    const webhookUrl = String(config.webhookUrl || '').trim()
    if (!webhookUrl) {
      return { ok: false, error: '飞书通知需要配置 config.webhookUrl' }
    }
    const text = title ? `【${title}】\n${message}` : message
    const payload = { msg_type: 'text', content: { text } }
    const secret = credentials.webhookSecret || ''
    if (secret) {
      const ts = Math.floor(Date.now() / 1000).toString()
      payload.timestamp = ts
      payload.sign = crypto.createHmac('sha256', `${ts}\n${secret}`).digest('base64')
    }
    const res = await fetchImpl(webhookUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    })
    if (!res.ok) return { ok: false, error: `飞书通知发送失败：HTTP ${res.status}` }
    return { ok: true }
  },
  normalizeEvent({ eventName = '', payload = {} }) {
    const rawType = String(eventName || payload?.header?.event_type || payload?.type || 'event')
    let eventType = 'feishu.event'
    if (rawType.includes('message')) eventType = 'feishu.message.received'
    else if (rawType.includes('card') || payload?.action?.value) eventType = 'feishu.approval.responded'
    else eventType = `feishu.${rawType.replace(/[^a-zA-Z0-9._-]/g, '_')}`

    let messageText = ''
    const rawContent = payload?.event?.message?.content
    if (typeof rawContent === 'string' && rawContent.trim()) {
      try {
        const parsed = JSON.parse(rawContent)
        if (parsed && typeof parsed === 'object' && typeof parsed.text === 'string') {
          messageText = parsed.text
        } else {
          messageText = rawContent
        }
      } catch {
        messageText = rawContent
      }
    } else if (rawContent && typeof rawContent === 'object' && typeof rawContent.text === 'string') {
      messageText = rawContent.text
    }

    const actor =
      payload?.event?.sender?.sender_id?.open_id ||
      payload?.event?.sender?.open_id ||
      payload?.open_id ||
      ''

    return {
      eventType,
      summary:
        messageText ||
        payload?.action?.value?.answer ||
        `Feishu ${rawType}`,
      actor,
      channel: payload?.event?.message?.chat_id || '',
      raw: payload,
    }
  },
  parseApprovalCallback({ payload = {} }) {
    const val = payload?.action?.value || payload?.approval || null
    if (val && val.taskId) {
      return {
        taskId: String(val.taskId),
        itemId: val.itemId != null ? Number(val.itemId) : null,
        decision: String(val.decision || 'approved'),
        answer: String(val.answer || val.decision || 'approved'),
        actor: String(payload?.open_id || val.actor || 'feishu-user'),
      }
    }
    return null
  },
})

// ============================================================================
// 内置 Provider 3：Slack
// ============================================================================

registerConnectorProvider('slack', {
  displayName: 'Slack',
  supportedAuthModes: ['token', 'oauth'],
  description: 'Slack 频道通知、@Mention 事件接入与 Block Actions 审批回调',
  getAuthUrl({ config = {}, state = '' } = {}) {
    const clientId = String(config.oauthClientId || '').trim()
    const redirectUri = String(config.oauthRedirectUri || '').trim()
    const scope = String(config.oauthScopes || 'chat:write,app_mentions:read').trim()
    const params = new URLSearchParams({ client_id: clientId, redirect_uri: redirectUri, scope, state: String(state || '') })
    return `https://slack.com/oauth/v2/authorize?${params.toString()}`
  },
  verifyWebhook({ credentials = {}, rawBody = '', headers = {} }) {
    const secret = credentials.signingSecret || credentials.webhookSecret || ''
    if (!secret) return true
    const sig = headers['x-slack-signature'] || headers['X-Slack-Signature'] || ''
    return verifyHmacSha256Hex(secret, rawBody, sig, 'sha256=')
  },
  async testConnection({ config = {}, credentials = {}, fetchImpl = globalThis.fetch } = {}) {
    const token = credentials.accessToken || credentials.token || ''
    const webhookUrl = String(config.webhookUrl || '').trim()
    if (!token && !webhookUrl) {
      return { ok: false, error: '缺少 Slack Bot Token 或 webhookUrl' }
    }
    if (token) {
      const baseUrl = String(config.baseUrl || 'https://slack.com/api').replace(/\/+$/, '')
      const res = await fetchImpl(`${baseUrl}/auth.test`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
      })
      if (!res.ok) return { ok: false, error: `Slack auth.test 返回 HTTP ${res.status}` }
      const data = await res.json().catch(() => ({}))
      if (data.ok === false) return { ok: false, error: `Slack 鉴权失败：${data.error || 'unknown'}` }
      return { ok: true, detail: { team: data.team || '', user: data.user || '' } }
    }
    const res = await fetchImpl(webhookUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: '[Connectivity Test] Bot connector connected.' }),
    })
    if (!res.ok) return { ok: false, error: `Slack Webhook 返回 HTTP ${res.status}` }
    return { ok: true, detail: { mode: 'webhook' } }
  },
  async sendNotification({ config = {}, credentials = {}, message = '', title = '', target = '', fetchImpl = globalThis.fetch } = {}) {
    const text = title ? `*${title}*\n${message}` : message
    const webhookUrl = String(config.webhookUrl || '').trim()
    if (webhookUrl) {
      const res = await fetchImpl(webhookUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text }),
      })
      if (!res.ok) return { ok: false, error: `Slack Webhook 发送失败：HTTP ${res.status}` }
      return { ok: true }
    }
    const token = credentials.accessToken || credentials.token || ''
    const channel = String(target || config.channelId || '').trim()
    if (!token || !channel) {
      return { ok: false, error: 'Slack 通知需要配置 token + channelId 或 webhookUrl' }
    }
    const baseUrl = String(config.baseUrl || 'https://slack.com/api').replace(/\/+$/, '')
    const res = await fetchImpl(`${baseUrl}/chat.postMessage`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ channel, text }),
    })
    if (!res.ok) return { ok: false, error: `Slack chat.postMessage 失败：HTTP ${res.status}` }
    const data = await res.json().catch(() => ({}))
    if (data.ok === false) return { ok: false, error: `Slack 发送失败：${data.error || 'unknown'}` }
    return { ok: true, externalId: String(data.ts || '') }
  },
  normalizeEvent({ eventName = '', payload = {} }) {
    const evType = String(eventName || payload?.event?.type || payload?.type || 'event').toLowerCase()
    let eventType = `slack.${evType}`
    if (evType === 'app_mention') eventType = 'slack.mention'
    else if (evType === 'block_actions') eventType = 'slack.approval.responded'
    return {
      eventType,
      summary: payload?.event?.text || payload?.text || `Slack ${evType}`,
      actor: payload?.event?.user || payload?.user?.id || '',
      channel: payload?.event?.channel || payload?.channel?.id || '',
      raw: payload,
    }
  },
  parseApprovalCallback({ payload = {} }) {
    if (payload?.approval && payload.approval.taskId) {
      return {
        taskId: String(payload.approval.taskId),
        itemId: payload.approval.itemId != null ? Number(payload.approval.itemId) : null,
        decision: String(payload.approval.decision || 'approved'),
        answer: String(payload.approval.answer || payload.approval.decision || 'approved'),
        actor: String(payload.approval.actor || payload?.user?.id || 'slack-user'),
      }
    }
    const firstAction = Array.isArray(payload?.actions) ? payload.actions[0] : null
    if (firstAction?.value) {
      try {
        const parsed = typeof firstAction.value === 'string' ? JSON.parse(firstAction.value) : firstAction.value
        if (parsed?.taskId) {
          return {
            taskId: String(parsed.taskId),
            itemId: parsed.itemId != null ? Number(parsed.itemId) : null,
            decision: String(parsed.decision || 'approved'),
            answer: String(parsed.answer || parsed.decision || 'approved'),
            actor: String(payload?.user?.username || payload?.user?.id || 'slack-user'),
          }
        }
      } catch {
        // ignore non-json action value
      }
    }
    return null
  },
})

// ============================================================================
// 连接器管理与运行时服务
// ============================================================================

export function upsertBotConnector({
  id,
  provider,
  name,
  authMode = 'token',
  config = {},
  credentials = undefined,
  enabled = true,
} = {}) {
  const prov = String(provider || '').trim().toLowerCase()
  if (!prov) throw new Error('provider 不能为空')
  const impl = getConnectorProvider(prov)
  if (!impl) {
    throw new Error(`未注册的连接器 Provider：${prov}`)
  }
  const cid = String(id || `${prov}-${crypto.randomBytes(3).toString('hex')}`).trim()
  const existing = getBotConnectorRow(cid)

  let nextCredsEnc = existing?.credentialsEnc || ''
  if (credentials && typeof credentials === 'object') {
    const mergedCreds = {
      ...decryptCredentials(existing?.credentialsEnc || ''),
      ...credentials,
    }
    nextCredsEnc = encryptCredentials(mergedCreds)
  }

  const hasCreds = Object.keys(decryptCredentials(nextCredsEnc)).length > 0 || Boolean(config?.webhookUrl)
  const status = !enabled ? 'disabled' : hasCreds ? existing?.status || 'configured' : 'unconfigured'

  const row = upsertBotConnectorRow({
    id: cid,
    provider: prov,
    name: String(name || `${impl.displayName} (${cid})`),
    authMode: authMode === 'oauth' ? 'oauth' : 'token',
    config: config && typeof config === 'object' ? config : existing?.config || {},
    credentialsEnc: nextCredsEnc,
    enabled: Boolean(enabled),
    status,
    lastTestedAt: existing?.lastTestedAt || '',
    lastError: existing?.lastError || '',
  })
  return sanitizeConnectorForApi(row)
}

export function getBotConnector(id) {
  return sanitizeConnectorForApi(getBotConnectorRow(id))
}

export function listBotConnectors({ provider = '', enabled = null } = {}) {
  return listBotConnectorRows({ provider, enabled }).map(sanitizeConnectorForApi)
}

export function deleteBotConnector(id) {
  return deleteBotConnectorRow(id)
}

export function getConnectorOAuthUrl(id, { state = '' } = {}) {
  const row = getBotConnectorRow(id)
  if (!row) throw new Error(`连接器不存在：${id}`)
  const impl = getConnectorProvider(row.provider)
  if (!impl || typeof impl.getAuthUrl !== 'function') {
    throw new Error(`Provider ${row.provider} 不支持 OAuth`)
  }
  return impl.getAuthUrl({ config: row.config, state: state || crypto.randomBytes(8).toString('hex') })
}

export async function testBotConnectorConnection(id, { fetchImpl = globalThis.fetch } = {}) {
  const row = getBotConnectorRow(id)
  if (!row) {
    return { ok: false, statusCode: 404, error: `连接器不存在：${id}` }
  }
  const impl = getConnectorProvider(row.provider)
  if (!impl || typeof impl.testConnection !== 'function') {
    return { ok: false, statusCode: 400, error: `Provider ${row.provider} 未实现连通性测试` }
  }
  const creds = decryptCredentials(row.credentialsEnc)
  const testedAt = new Date().toISOString()
  try {
    const result = await impl.testConnection({ config: row.config, credentials: creds, fetchImpl })
    const updated = updateBotConnectorTestState(row.id, {
      status: result.ok ? 'connected' : 'error',
      lastTestedAt: testedAt,
      lastError: result.ok ? '' : String(result.error || '连通性测试失败'),
    })
    return {
      ok: Boolean(result.ok),
      detail: result.detail || null,
      error: result.ok ? '' : String(result.error || ''),
      connector: sanitizeConnectorForApi(updated),
    }
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : String(err)
    const updated = updateBotConnectorTestState(row.id, {
      status: 'error',
      lastTestedAt: testedAt,
      lastError: errMsg,
    })
    return { ok: false, error: errMsg, connector: sanitizeConnectorForApi(updated) }
  }
}

export async function sendBotConnectorNotification(
  id,
  { title = '', message = '', target = '', fetchImpl = globalThis.fetch } = {},
) {
  const row = getBotConnectorRow(id)
  if (!row) {
    return { ok: false, statusCode: 404, error: `连接器不存在：${id}` }
  }
  if (!row.enabled) {
    return { ok: false, statusCode: 403, error: `连接器已禁用：${id}` }
  }
  const impl = getConnectorProvider(row.provider)
  if (!impl || typeof impl.sendNotification !== 'function') {
    return { ok: false, statusCode: 400, error: `Provider ${row.provider} 不支持通知发送` }
  }
  const creds = decryptCredentials(row.credentialsEnc)
  try {
    const res = await impl.sendNotification({
      config: row.config,
      credentials: creds,
      title: String(title || ''),
      message: String(message || ''),
      target: String(target || ''),
      fetchImpl,
    })
    if (res.ok) {
      publishBotEvent({
        eventType: 'connector.notification.sent',
        payload: {
          connectorId: row.id,
          provider: row.provider,
          title: String(title || ''),
          externalId: res.externalId || '',
        },
      })
    }
    return res
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) }
  }
}

/**
 * 接收外部连接器事件/审批回调：
 * 1. 校验签名（若配置了 webhookSecret / signingSecret）
 * 2. 归一化事件写入 bot-event-bus.mjs（自动触发匹配的 wait Trigger）
 * 3. 若命中外部审批回调（含 taskId），自动联动 replyToDelegatedTask 唤醒挂起任务
 */
export async function handleBotConnectorEvent({
  connectorId,
  eventName = '',
  headers = {},
  rawBody = '',
  payload = {},
  runTurn,
} = {}) {
  const row = getBotConnectorRow(connectorId)
  if (!row) {
    return { ok: false, statusCode: 404, error: `连接器不存在：${connectorId}` }
  }
  if (!row.enabled) {
    return { ok: false, statusCode: 403, error: `连接器已禁用：${connectorId}` }
  }
  const impl = getConnectorProvider(row.provider)
  if (!impl) {
    return { ok: false, statusCode: 400, error: `未知 Provider：${row.provider}` }
  }

  const creds = decryptCredentials(row.credentialsEnc)
  const rawStr = rawBody || (typeof payload === 'string' ? payload : JSON.stringify(payload || {}))
  if (typeof impl.verifyWebhook === 'function') {
    const valid = impl.verifyWebhook({ credentials: creds, rawBody: rawStr, headers })
    if (!valid) {
      return { ok: false, statusCode: 401, error: '连接器 Webhook 签名校验失败' }
    }
  }

  // 飞书事件订阅 URL 校验握手（url_verification）
  if (
    row.provider === 'feishu' &&
    payload &&
    typeof payload === 'object' &&
    payload.type === 'url_verification' &&
    typeof payload.challenge === 'string'
  ) {
    return {
      ok: true,
      statusCode: 200,
      challenge: payload.challenge,
      rawResponse: { challenge: payload.challenge },
    }
  }

  const normalized =
    typeof impl.normalizeEvent === 'function'
      ? impl.normalizeEvent({ eventName, headers, payload })
      : { eventType: `${row.provider}.event`, summary: '', raw: payload }

  const eventFrame = publishBotEvent({
    eventType: normalized.eventType,
    itemId: payload?.itemId != null ? Number(payload.itemId) : null,
    sessionId: String(payload?.sessionId || ''),
    payload: {
      connectorId: row.id,
      provider: row.provider,
      summary: normalized.summary || '',
      actor: normalized.actor || '',
      repo: normalized.repo || '',
      channel: normalized.channel || '',
      data: normalized.raw ?? payload,
    },
  })

  // 处理外部审批回调
  let approvalResult = null
  const approval = typeof impl.parseApprovalCallback === 'function' ? impl.parseApprovalCallback({ payload }) : null
  if (approval && approval.taskId) {
    try {
      approvalResult = await replyToDelegatedTask({
        taskId: approval.taskId,
        reply: `[外部审批:${row.provider}/${approval.actor}] ${approval.decision}: ${approval.answer}`,
        runTurn,
      })
      if (approval.itemId) {
        addBotItemComment({
          itemId: approval.itemId,
          authorKind: 'system',
          authorId: `connector:${row.provider}`,
          body: `收到外部审批回调（${approval.actor}）：${approval.decision} — ${approval.answer}`,
        })
      }
    } catch (err) {
      approvalResult = { ok: false, error: err instanceof Error ? err.message : String(err) }
    }
  }

  return {
    ok: true,
    statusCode: 200,
    event: eventFrame,
    approval: approval
      ? {
          ...approval,
          result: approvalResult,
        }
      : null,
  }
}
