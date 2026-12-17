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
import { getFeishuWsStatus } from './feishu-ws-bridge.mjs'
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

const SAFE_CONFIG_KEYS = new Set(['tokenExpiresAt'])

function sanitizeConfigForApi(config = {}) {
  const src = config && typeof config === 'object' ? config : {}
  const safe = {}
  for (const [k, v] of Object.entries(src)) {
    if (!SAFE_CONFIG_KEYS.has(k) && (SENSITIVE_KEYS.has(k) || /secret|token|password/i.test(k))) continue
    safe[k] = v
  }
  safe.oauthConnected = Boolean(src.oauthConnected)
  safe.authorizedUserName = String(src.authorizedUserName || '')
  safe.authorizedOpenId = String(src.authorizedOpenId || '')
  safe.tokenExpiresAt = String(src.tokenExpiresAt || '')
  safe.targetGroupId = String(src.targetGroupId || '')
  if (src.wsEnabled !== undefined) {
    safe.wsEnabled = Boolean(src.wsEnabled)
  }
  return safe
}

function sanitizeConnectorForApi(row) {
  if (!row) return null
  const creds = decryptCredentials(row.credentialsEnc)
  const { credentialsEnc: _removed, ...rest } = row
  const safeConfig = sanitizeConfigForApi(row.config)
  const wsState =
    row.provider === 'feishu'
      ? getFeishuWsStatus(row.id)
      : { wsStatus: 'disconnected', wsLastError: '', wsReceivedCount: 0, wsConnectedAt: '' }
  return {
    ...rest,
    config: safeConfig,
    oauthConnected: safeConfig.oauthConnected,
    authorizedUserName: safeConfig.authorizedUserName,
    authorizedOpenId: safeConfig.authorizedOpenId,
    tokenExpiresAt: safeConfig.tokenExpiresAt,
    targetGroupId: safeConfig.targetGroupId,
    wsStatus: wsState.wsStatus,
    wsLastError: wsState.wsLastError,
    wsReceivedCount: wsState.wsReceivedCount,
    wsConnectedAt: wsState.wsConnectedAt,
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

async function readFeishuResponse(res) {
  let body = null
  let rawText = ''
  if (typeof res?.text === 'function') {
    rawText = await res.text().catch(() => '')
    if (rawText) {
      try {
        body = JSON.parse(rawText)
      } catch {
        body = null
      }
    }
  } else if (typeof res?.json === 'function') {
    body = await res.json().catch(() => null)
  }
  return { body: body && typeof body === 'object' ? body : null, rawText: String(rawText || '').trim() }
}

function formatFeishuOpenApiError(prefix, res, body, rawText = '') {
  const status = res?.status ?? 'unknown'
  const code = body?.code
  const msg = String(body?.msg || body?.message || body?.error_description || '').trim()
  const snippet = !msg && rawText ? rawText.slice(0, 200) : ''
  if (code !== undefined && code !== null) {
    return `${prefix} HTTP ${status} (code=${code}): ${msg || snippet || '未知错误'}`
  }
  if (msg || snippet) {
    return `${prefix} HTTP ${status}: ${msg || snippet}`
  }
  return `${prefix} HTTP ${status}`
}

async function fetchFeishuTenantAccessToken({ baseUrl, appId, appSecret, fetchImpl = globalThis.fetch }) {
  const res = await fetchImpl(`${baseUrl}/open-apis/auth/v3/tenant_access_token/internal`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
    body: JSON.stringify({ app_id: appId, app_secret: appSecret }),
  })
  const { body, rawText } = await readFeishuResponse(res)
  const tenantAccessToken = String(body?.tenant_access_token || '').trim()
  if (!res.ok || (body?.code !== undefined && body.code !== 0) || !tenantAccessToken) {
    return {
      ok: false,
      error: formatFeishuOpenApiError('获取飞书 tenant_access_token 失败，飞书 OpenAPI 返回', res, body, rawText),
    }
  }
  return { ok: true, token: tenantAccessToken }
}

registerConnectorProvider('feishu', {
  displayName: '飞书 (Feishu)',
  supportedAuthModes: ['token', 'oauth'],
  description: '飞书机器人消息通知、事件订阅与审批卡片回调',
  getAuthUrl({ config = {}, credentials = {}, state = '', redirectUri = '' } = {}) {
    const appId = String(config.appId || config.oauthClientId || credentials.appId || '').trim()
    const resolvedRedirectUri = String(redirectUri || config.oauthRedirectUri || '').trim()
    const params = new URLSearchParams({
      app_id: appId,
      redirect_uri: resolvedRedirectUri,
      state: String(state || ''),
    })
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
    const token = String(credentials.accessToken || credentials.token || '').trim()
    const appId = String(config.appId || config.oauthClientId || credentials.appId || '').trim()
    const appSecret = String(credentials.appSecret || credentials.oauthClientSecret || config.appSecret || '').trim()
    if (!webhookUrl && !token && !(appId && appSecret)) {
      return { ok: false, error: '缺少飞书 webhookUrl、accessToken 或 App ID / App Secret' }
    }
    if (webhookUrl) {
      const res = await fetchImpl(webhookUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ msg_type: 'text', content: { text: '[连通性测试] Bot 连接器测试成功' } }),
      })
      const { body, rawText } = await readFeishuResponse(res)
      if (!res.ok || (body?.code !== undefined && body.code !== 0)) {
        return { ok: false, error: formatFeishuOpenApiError('飞书 Webhook 返回', res, body, rawText) }
      }
      return { ok: true, detail: { mode: 'webhook' } }
    }
    const baseUrl = String(config.baseUrl || 'https://open.feishu.cn').replace(/\/+$/, '')
    const isOAuthUserToken = Boolean(token) && (Boolean(config.oauthConnected) || token.startsWith('u-'))
    let oauthError = ''
    if (isOAuthUserToken) {
      const userRes = await fetchImpl(`${baseUrl}/open-apis/authen/v1/user_info`, {
        method: 'GET',
        headers: { Authorization: `Bearer ${token}` },
      })
      const { body: userBody, rawText: userRaw } = await readFeishuResponse(userRes)
      if (userRes.ok && (userBody?.code === undefined || userBody.code === 0)) {
        const userData = userBody?.data || {}
        return {
          ok: true,
          detail: {
            mode: 'oauth',
            userName: String(userData?.name || userData?.en_name || '').trim(),
            openId: String(userData?.open_id || '').trim(),
          },
        }
      }
      oauthError = formatFeishuOpenApiError('飞书 OpenAPI 返回', userRes, userBody, userRaw)
      if (!(appId && appSecret)) {
        return { ok: false, error: oauthError }
      }
    }

    let botToken = isOAuthUserToken ? '' : token
    if (!botToken && appId && appSecret) {
      const tenantRes = await fetchFeishuTenantAccessToken({ baseUrl, appId, appSecret, fetchImpl })
      if (!tenantRes.ok) {
        return { ok: false, error: oauthError || tenantRes.error }
      }
      botToken = tenantRes.token
    }

    const res = await fetchImpl(`${baseUrl}/open-apis/bot/v3/info/`, {
      method: 'GET',
      headers: { Authorization: `Bearer ${botToken}` },
    })
    const { body, rawText } = await readFeishuResponse(res)
    if (!res.ok || (body?.code !== undefined && body.code !== 0)) {
      return { ok: false, error: formatFeishuOpenApiError('飞书 OpenAPI 返回', res, body, rawText) }
    }
    return {
      ok: true,
      detail: {
        mode: 'openapi',
        botName: String(body?.bot?.app_name || '').trim(),
      },
    }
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
    const { body, rawText } = await readFeishuResponse(res)
    if (!res.ok || (body?.code !== undefined && body.code !== 0)) {
      return { ok: false, error: formatFeishuOpenApiError('飞书通知发送失败，飞书 OpenAPI 返回', res, body, rawText) }
    }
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
  authMode,
  config = undefined,
  credentials = undefined,
  enabled = undefined,
  appId = undefined,
  appSecret = undefined,
  oauthRedirectUri = undefined,
  targetGroupId = undefined,
  wsEnabled = undefined,
} = {}) {
  const existing = id ? getBotConnectorRow(String(id).trim()) : null
  const prov = String(provider || existing?.provider || '').trim().toLowerCase()
  if (!prov) throw new Error('provider 不能为空')
  const impl = getConnectorProvider(prov)
  if (!impl) {
    throw new Error(`未注册的连接器 Provider：${prov}`)
  }
  const cid = String(id || `${prov}-${crypto.randomBytes(3).toString('hex')}`).trim()

  const incomingConfig = config && typeof config === 'object' ? { ...config } : {}
  const incomingCreds = credentials && typeof credentials === 'object' ? { ...credentials } : {}

  if (appId !== undefined && String(appId).trim()) {
    incomingConfig.appId = String(appId).trim()
  }
  if (oauthRedirectUri !== undefined) {
    incomingConfig.oauthRedirectUri = String(oauthRedirectUri || '').trim()
  }
  if (targetGroupId !== undefined) {
    incomingConfig.targetGroupId = String(targetGroupId || '').trim()
  }
  if (wsEnabled !== undefined) {
    incomingConfig.wsEnabled = Boolean(wsEnabled)
  }
  if (appSecret !== undefined && String(appSecret).trim()) {
    incomingCreds.appSecret = String(appSecret).trim()
  }
  if (typeof incomingConfig.appSecret === 'string' && incomingConfig.appSecret.trim()) {
    incomingCreds.appSecret = incomingConfig.appSecret.trim()
    delete incomingConfig.appSecret
  }
  if (typeof incomingConfig.oauthClientSecret === 'string' && incomingConfig.oauthClientSecret.trim()) {
    incomingCreds.oauthClientSecret = incomingConfig.oauthClientSecret.trim()
    delete incomingConfig.oauthClientSecret
  }

  const mergedConfig = {
    ...(existing?.config && typeof existing.config === 'object' ? existing.config : {}),
    ...incomingConfig,
  }

  let nextCredsEnc = existing?.credentialsEnc || ''
  if (Object.keys(incomingCreds).length > 0) {
    const mergedCreds = {
      ...decryptCredentials(existing?.credentialsEnc || ''),
      ...incomingCreds,
    }
    nextCredsEnc = encryptCredentials(mergedCreds)
  }

  const nextEnabled = enabled === undefined ? (existing ? Boolean(existing.enabled) : true) : Boolean(enabled)
  const nextAuthMode = authMode === undefined ? (existing?.authMode || 'token') : authMode === 'oauth' ? 'oauth' : 'token'
  const hasCreds = Object.keys(decryptCredentials(nextCredsEnc)).length > 0 || Boolean(mergedConfig?.webhookUrl)
  const status = !nextEnabled ? 'disabled' : hasCreds ? existing?.status || 'configured' : 'unconfigured'

  const row = upsertBotConnectorRow({
    id: cid,
    provider: prov,
    name: String(name || existing?.name || `${impl.displayName} (${cid})`),
    authMode: nextAuthMode,
    config: mergedConfig,
    credentialsEnc: nextCredsEnc,
    enabled: nextEnabled,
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

// ============================================================================
// OAuth State 管理与飞书 OAuth 扫码授权闭环
// ============================================================================

const OAUTH_STATE_TTL_MS = 5 * 60 * 1000
const oauthStateStore = new Map()

function pruneExpiredOAuthStates(now = Date.now()) {
  for (const [k, rec] of oauthStateStore.entries()) {
    if (!rec || rec.expiresAt <= now) {
      oauthStateStore.delete(k)
    }
  }
}

function resolveConnectorAppCredentials(row) {
  const config = row?.config && typeof row.config === 'object' ? row.config : {}
  const creds = decryptCredentials(row?.credentialsEnc || '')
  const appId = String(config.appId || config.oauthClientId || creds.appId || '').trim()
  const appSecret = String(creds.appSecret || creds.oauthClientSecret || config.appSecret || '').trim()
  return { appId, appSecret, creds, config }
}

function resolveOAuthRedirectUri(row, { redirectUri = '', origin = '' } = {}) {
  const explicit = String(redirectUri || '').trim()
  if (explicit) return explicit
  const configured = String(row?.config?.oauthRedirectUri || '').trim()
  if (configured) return configured
  const cleanOrigin = String(origin || '').trim().replace(/\/+$/, '')
  if (!cleanOrigin) return ''
  const routeSegment = row?.provider === 'feishu' ? 'feishu' : encodeURIComponent(String(row?.id || ''))
  return `${cleanOrigin}/api/bots/connectors/${routeSegment}/oauth/callback`
}

export function createConnectorOAuthUrl(id, { state = '', redirectUri = '', origin = '' } = {}) {
  const row = getBotConnectorRow(id)
  if (!row) throw new Error(`连接器不存在：${id}`)
  const impl = getConnectorProvider(row.provider)
  if (!impl || typeof impl.getAuthUrl !== 'function') {
    throw new Error(`Provider ${row.provider} 不支持 OAuth`)
  }
  pruneExpiredOAuthStates()
  const { appId, appSecret, creds, config } = resolveConnectorAppCredentials(row)
  const resolvedRedirectUri = resolveOAuthRedirectUri(row, { redirectUri, origin })
  const resolvedState = String(state || '').trim() || crypto.randomBytes(16).toString('hex')
  const now = Date.now()
  oauthStateStore.set(resolvedState, {
    connectorId: row.id,
    provider: row.provider,
    redirectUri: resolvedRedirectUri,
    createdAt: now,
    expiresAt: now + OAUTH_STATE_TTL_MS,
  })
  const oauthUrl = impl.getAuthUrl({
    config: { ...config, oauthRedirectUri: resolvedRedirectUri },
    credentials: creds,
    state: resolvedState,
    redirectUri: resolvedRedirectUri,
  })
  const hasCredentials = Boolean(appId && appSecret)
  return {
    ok: true,
    oauthUrl,
    url: oauthUrl,
    redirectUri: resolvedRedirectUri,
    state: resolvedState,
    appId,
    hasCredentials,
  }
}

export function getConnectorOAuthUrl(id, { state = '', redirectUri = '', origin = '' } = {}) {
  return createConnectorOAuthUrl(id, { state, redirectUri, origin }).oauthUrl
}

function escapeHtml(str = '') {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

export function renderOAuthCallbackHtml({
  ok = false,
  title = '',
  message = '',
  connectorId = '',
  provider = 'feishu',
  userName = '',
  openId = '',
} = {}) {
  const safeTitle = escapeHtml(title || (ok ? '飞书授权成功' : '飞书授权失败'))
  const safeMsg = escapeHtml(message || (ok ? '已完成飞书账号授权，窗口即将自动关闭。' : '授权未完成，请关闭窗口后重试。'))
  const payload = JSON.stringify({
    type: 'bot-connector-oauth-result',
    ok: Boolean(ok),
    provider: String(provider || 'feishu'),
    connectorId: String(connectorId || ''),
    authorizedUserName: String(userName || ''),
    authorizedOpenId: String(openId || ''),
    message: String(message || ''),
  })
  const badgeColor = ok ? '#10b981' : '#ef4444'
  const badgeIcon = ok ? '✓' : '✕'
  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>${safeTitle}</title>
  <style>
    body { margin: 0; font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", "Segoe UI", sans-serif; background: #0f172a; color: #f8fafc; display: flex; align-items: center; justify-content: center; min-height: 100vh; }
    .card { background: #1e293b; border: 1px solid #334155; border-radius: 16px; padding: 32px 28px; max-width: 420px; width: 90%; text-align: center; box-shadow: 0 20px 50px rgba(0,0,0,0.4); }
    .icon { width: 52px; height: 52px; border-radius: 999px; background: ${badgeColor}; color: #fff; font-size: 26px; font-weight: 700; display: inline-flex; align-items: center; justify-content: center; margin-bottom: 16px; }
    h1 { margin: 0 0 10px; font-size: 20px; font-weight: 600; }
    p { margin: 0 0 20px; font-size: 14px; color: #cbd5e1; line-height: 1.6; }
    .btn { background: #334155; color: #f8fafc; border: 0; border-radius: 8px; padding: 9px 18px; font-size: 13px; cursor: pointer; }
    .btn:hover { background: #475569; }
  </style>
</head>
<body>
  <div class="card">
    <div class="icon">${badgeIcon}</div>
    <h1>${safeTitle}</h1>
    <p>${safeMsg}</p>
    <button class="btn" onclick="window.close()">关闭窗口</button>
  </div>
  <script>
    (function () {
      try {
        if (window.opener && !window.opener.closed) {
          window.opener.postMessage(${payload}, '*')
        }
      } catch (e) {}
      ${ok ? 'setTimeout(function () { try { window.close() } catch (e) {} }, 1500)' : ''}
    })()
  </script>
</body>
</html>`
}

export async function handleFeishuOAuthCallback({
  connectorIdOrProvider = 'feishu',
  code = '',
  state = '',
  fetchImpl = globalThis.fetch,
} = {}) {
  pruneExpiredOAuthStates()
  const cleanCode = String(code || '').trim()
  const cleanState = String(state || '').trim()
  if (!cleanCode || !cleanState) {
    return { ok: false, statusCode: 400, error: '缺少必要参数 code 或 state' }
  }
  const stateRecord = oauthStateStore.get(cleanState)
  if (!stateRecord) {
    return { ok: false, statusCode: 400, error: '授权 state 无效或已过期，请重新发起授权' }
  }
  const target = String(connectorIdOrProvider || '').trim()
  if (target && target !== stateRecord.connectorId && target !== stateRecord.provider) {
    return { ok: false, statusCode: 400, error: '授权 state 与目标连接器不匹配' }
  }
  // 一次性消费 state
  oauthStateStore.delete(cleanState)

  const row = getBotConnectorRow(stateRecord.connectorId)
  if (!row) {
    return { ok: false, statusCode: 400, error: `连接器不存在：${stateRecord.connectorId}` }
  }
  const { appId, appSecret, creds, config } = resolveConnectorAppCredentials(row)
  if (!appId || !appSecret) {
    return { ok: false, statusCode: 400, error: '连接器未配置飞书 App ID 或 App Secret' }
  }

  const baseUrl = String(config.baseUrl || 'https://open.feishu.cn').replace(/\/+$/, '')

  try {
    // 1. 换取 app_access_token
    const appTokenRes = await fetchImpl(`${baseUrl}/open-apis/auth/v3/app_access_token/internal`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json; charset=utf-8' },
      body: JSON.stringify({ app_id: appId, app_secret: appSecret }),
    })
    const { body: appTokenJson, rawText: appTokenRaw } = await readFeishuResponse(appTokenRes)
    const appAccessToken = String(appTokenJson?.app_access_token || '').trim()
    if (!appTokenRes.ok || (appTokenJson?.code !== undefined && appTokenJson.code !== 0) || !appAccessToken) {
      return {
        ok: false,
        statusCode: 502,
        error: formatFeishuOpenApiError('获取飞书 app_access_token 失败，飞书 OpenAPI 返回', appTokenRes, appTokenJson, appTokenRaw),
      }
    }

    // 2. 用 authorization_code 换取 user_access_token / refresh_token
    const oidcRes = await fetchImpl(`${baseUrl}/open-apis/authen/v1/oidc/access_token`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        Authorization: `Bearer ${appAccessToken}`,
      },
      body: JSON.stringify({
        grant_type: 'authorization_code',
        code: cleanCode,
      }),
    })
    const { body: oidcJson, rawText: oidcRaw } = await readFeishuResponse(oidcRes)
    const oidcData = oidcJson?.data || {}
    const userAccessToken = String(oidcData?.access_token || '').trim()
    const refreshToken = String(oidcData?.refresh_token || '').trim()
    const expiresInSec = Number(oidcData?.expires_in || 7200)
    if (!oidcRes.ok || (oidcJson?.code !== undefined && oidcJson.code !== 0) || !userAccessToken) {
      return {
        ok: false,
        statusCode: 502,
        error: formatFeishuOpenApiError('换取飞书 user_access_token 失败，飞书 OpenAPI 返回', oidcRes, oidcJson, oidcRaw),
      }
    }

    // 3. 获取授权用户信息
    const userRes = await fetchImpl(`${baseUrl}/open-apis/authen/v1/user_info`, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${userAccessToken}`,
      },
    })
    const { body: userJson, rawText: userRaw } = await readFeishuResponse(userRes)
    const userData = userJson?.data || {}
    if (!userRes.ok || (userJson?.code !== undefined && userJson.code !== 0)) {
      return {
        ok: false,
        statusCode: 502,
        error: formatFeishuOpenApiError('获取飞书用户信息失败，飞书 OpenAPI 返回', userRes, userJson, userRaw),
      }
    }

    const authorizedUserName = String(userData?.name || userData?.en_name || '').trim()
    const authorizedOpenId = String(userData?.open_id || '').trim()
    const authorizedAvatarUrl = String(userData?.avatar_url || userData?.avatar_thumb || '').trim()
    const now = Date.now()
    const nowIso = new Date(now).toISOString()
    const tokenExpiresAt = new Date(now + Math.max(60, expiresInSec) * 1000).toISOString()

    const nextCreds = {
      ...creds,
      accessToken: userAccessToken,
      ...(refreshToken ? { refreshToken } : {}),
    }
    const nextConfig = {
      ...config,
      oauthConnected: true,
      authorizedUserName,
      authorizedOpenId,
      authorizedAvatarUrl,
      tokenExpiresAt,
      oauthAuthorizedAt: nowIso,
    }

    const updatedRow = upsertBotConnectorRow({
      id: row.id,
      provider: row.provider,
      name: row.name,
      authMode: 'oauth',
      config: nextConfig,
      credentialsEnc: encryptCredentials(nextCreds),
      enabled: true,
      status: 'connected',
      lastTestedAt: nowIso,
      lastError: '',
    })
    const connector = sanitizeConnectorForApi(updatedRow)

    publishBotEvent({
      eventType: 'connector.updated',
      payload: {
        connectorId: row.id,
        provider: row.provider,
        oauthConnected: true,
        authorizedUserName,
        authorizedOpenId,
        tokenExpiresAt,
      },
    })

    return {
      ok: true,
      statusCode: 200,
      connector,
      user: {
        name: authorizedUserName,
        openId: authorizedOpenId,
        avatarUrl: authorizedAvatarUrl,
      },
    }
  } catch (err) {
    return {
      ok: false,
      statusCode: 502,
      error: `飞书 OAuth 回调处理异常：${err instanceof Error ? err.message : String(err)}`,
    }
  }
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
