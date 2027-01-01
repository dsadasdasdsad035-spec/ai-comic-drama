/**
 * 管理员上游渠道余额同步模块。
 *
 * 查询上游 APIMart 渠道真实可用余额（GET /v1/user/balance），
 * 按平台既有积分汇率（CREDITS_PER_USD = 10 Credits / $1）换算后，
 * 将当前管理员账号的可用积分对齐同步至渠道余额，并记入一条管理员余额同步流水。
 *
 * 安全约束：
 * - 仅限管理员接口调用；
 * - 任何返回值与错误消息中绝不包含上游 API Key。
 */
import { getApimartFetch } from '../apimart-network.mjs'
import { resolveBaseUrl } from '../apimart.mjs'
import { getSetting } from '../db.mjs'
import { CNY_PER_USD, CREDITS_PER_USD, creditsFromMicro, microFromCredits } from './constants.mjs'
import { resolveProviderCredential } from './credentials.mjs'
import { getBillingSettings } from './settings.mjs'
import { getWalletSummary, syncWalletBalanceToTarget } from './wallet.mjs'

const BALANCE_TIMEOUT_MS = 15_000

function pickFiniteNumber(obj, keys) {
  if (!obj || typeof obj !== 'object') return null
  for (const key of keys) {
    const raw = obj[key]
    if (raw === null || raw === undefined || raw === '') continue
    const num = Number(raw)
    if (Number.isFinite(num)) return num
  }
  return null
}

function resolveApimartProviderFromSettings() {
  try {
    const app = getSetting('app')
    const providers = Array.isArray(app?.providers) ? app.providers : []
    const candidates = providers.filter(
      (p) => p && typeof p === 'object' && String(p.kind || '').toLowerCase() === 'apimart' && String(p.apiKey || '').trim(),
    )
    const picked = candidates.find((p) => p.enabled !== false) || candidates[0]
    if (!picked) return null
    return {
      apiKey: String(picked.apiKey || '').trim(),
      baseUrl: String(picked.baseUrl || '').trim() || undefined,
    }
  } catch {
    return null
  }
}

/**
 * 纯函数：解析上游 APIMart 余额接口响应。
 * 兼容顶层字段与 data 嵌套结构。
 */
export function parseApimartBalancePayload(payload) {
  if (!payload || typeof payload !== 'object') {
    throw Object.assign(new Error('上游渠道余额响应格式无效'), { status: 502, code: 'upstream_invalid_payload' })
  }
  if (payload.success === false) {
    const msg = String(payload.message || payload.error?.message || '上游渠道余额查询失败')
    throw Object.assign(new Error(msg), { status: 502, code: 'upstream_balance_failed' })
  }
  const body =
    payload.data && typeof payload.data === 'object' && !Array.isArray(payload.data)
      ? payload.data
      : payload

  const rawCurrency = String(body.currency || payload.currency || 'USD').trim().toUpperCase()
  const isCnyCurrency = rawCurrency === 'CNY' || rawCurrency === 'RMB'

  const remainBalanceRaw = pickFiniteNumber(body, [
    'remain_balance',
    'remaining_balance',
    'available_balance',
    'balance_usd',
    'balance',
  ])
  const remainCredits = pickFiniteNumber(body, [
    'remain_credits',
    'remaining_credits',
    'available_credits',
    'credits',
  ])
  const usedBalanceRaw = pickFiniteNumber(body, ['used_balance', 'used_usd'])
  const usedCredits = pickFiniteNumber(body, ['used_credits'])

  if (remainBalanceRaw === null && remainCredits === null) {
    throw Object.assign(new Error('上游渠道余额响应缺少可用余额字段'), {
      status: 502,
      code: 'upstream_missing_balance',
    })
  }

  const settings = (() => {
    try {
      return getBillingSettings()
    } catch {
      return {}
    }
  })()
  const fxUsdCny =
    Number.isFinite(Number(settings?.fx_usd_cny)) && Number(settings.fx_usd_cny) > 0
      ? Number(settings.fx_usd_cny)
      : CNY_PER_USD

  let channelBalanceUsd
  let channelBalanceCny
  if (remainBalanceRaw !== null) {
    if (isCnyCurrency) {
      channelBalanceCny = Math.max(0, Math.round(remainBalanceRaw * 100) / 100)
      channelBalanceUsd = Math.max(0, Math.round((remainBalanceRaw / fxUsdCny) * 10000) / 10000)
    } else {
      channelBalanceUsd = Math.max(0, Math.round(remainBalanceRaw * 10000) / 10000)
      channelBalanceCny = Math.round(channelBalanceUsd * fxUsdCny * 100) / 100
    }
  } else {
    channelBalanceUsd = Math.max(0, Math.round((remainCredits / CREDITS_PER_USD) * 10000) / 10000)
    channelBalanceCny = Math.round(channelBalanceUsd * fxUsdCny * 100) / 100
  }

  const targetCredits =
    remainCredits !== null
      ? Math.max(0, Math.round(remainCredits * 1000) / 1000)
      : Math.max(0, Math.round(channelBalanceUsd * CREDITS_PER_USD * 1000) / 1000)

  const usedBalanceUsd =
    usedBalanceRaw !== null
      ? Math.max(0, Math.round((isCnyCurrency ? usedBalanceRaw / fxUsdCny : usedBalanceRaw) * 10000) / 10000)
      : null

  return {
    channel: 'apimart',
    currency: isCnyCurrency ? 'CNY' : 'USD',
    channel_balance_usd: channelBalanceUsd,
    channel_balance_cny: channelBalanceCny,
    upstream_remain_credits: remainCredits !== null ? Math.round(remainCredits * 10000) / 10000 : targetCredits,
    used_balance_usd: usedBalanceUsd,
    used_credits: usedCredits !== null ? Math.round(usedCredits * 10000) / 10000 : null,
    credits_per_usd: CREDITS_PER_USD,
    fx_usd_cny: fxUsdCny,
    target_credits: targetCredits,
    target_credits_micro: microFromCredits(targetCredits),
  }
}

/**
 * 查询上游 APIMart 渠道真实可用余额（绝不向外暴露 API Key）。
 * 读取优先级：显式参数 > 设置库 providers(apimart) > .env / 环境变量。
 */
export async function fetchApimartChannelBalance(opts = {}) {
  const fromSettings = resolveApimartProviderFromSettings()
  const fromEnv = resolveProviderCredential({ kind: 'apimart' })
  const apiKey = String(opts.apiKey || fromSettings?.apiKey || fromEnv?.apiKey || '').trim()

  if (!apiKey) {
    throw Object.assign(new Error('未配置上游 APIMart 渠道凭据，无法查询渠道余额'), {
      status: 400,
      code: 'upstream_credentials_missing',
    })
  }

  const baseUrl = resolveBaseUrl(opts.baseUrl || fromSettings?.baseUrl || fromEnv?.baseUrl)
  const endpoint = `${baseUrl}/user/balance`
  const fetchImpl = opts.fetchImpl || ((...args) => getApimartFetch()(...args))
  const timeoutMs = Number(opts.timeoutMs) > 0 ? Number(opts.timeoutMs) : BALANCE_TIMEOUT_MS

  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), timeoutMs)
  let res
  let text = ''
  try {
    res = await fetchImpl(endpoint, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        Accept: 'application/json',
      },
      signal: ctrl.signal,
    })
    text = await res.text()
  } catch (err) {
    const isAbort = err?.name === 'AbortError'
    throw Object.assign(
      new Error(isAbort ? '查询上游渠道余额超时，请稍后重试' : `无法连接上游渠道查询余额：${err?.message || '网络异常'}`),
      { status: 502, code: isAbort ? 'upstream_timeout' : 'upstream_network_error' },
    )
  } finally {
    clearTimeout(timer)
  }

  if (!res.ok) {
    let errMsg = `上游渠道余额接口返回 HTTP ${res.status}`
    try {
      const parsed = JSON.parse(text)
      const m = parsed?.error?.message || parsed?.message
      if (m) errMsg = `上游渠道余额查询失败（HTTP ${res.status}）：${String(m).slice(0, 200)}`
    } catch {
      /* ignore */
    }
    throw Object.assign(new Error(errMsg), {
      status: res.status === 401 || res.status === 403 ? 502 : 502,
      code: 'upstream_balance_http_error',
    })
  }

  let payload
  try {
    payload = JSON.parse(text)
  } catch {
    throw Object.assign(new Error('上游渠道余额响应不是有效 JSON'), {
      status: 502,
      code: 'upstream_invalid_json',
    })
  }

  return parseApimartBalancePayload(payload)
}

/**
 * 同步上游 APIMart 渠道余额至当前管理员账号，并落库一条管理员余额同步流水。
 */
export async function syncAdminChannelBalance(adminSession, opts = {}) {
  const userId = Number(adminSession?.userId)
  if (!Number.isFinite(userId) || userId <= 0) {
    throw Object.assign(new Error('无效的管理员会话'), { status: 401, code: 'login_required' })
  }

  const upstream = await fetchApimartChannelBalance(opts)
  const syncedAt = new Date().toISOString()
  const refId = `apimart_sync_${Date.now()}`

  const syncResult = syncWalletBalanceToTarget(userId, upstream.target_credits_micro, refId, {
    channel: upstream.channel,
    channel_balance_usd: upstream.channel_balance_usd,
    channel_balance_cny: upstream.channel_balance_cny,
    credits_per_usd: upstream.credits_per_usd,
    fx_usd_cny: upstream.fx_usd_cny,
    operator_email: String(adminSession?.email || ''),
    operator_user_id: userId,
    synced_at: syncedAt,
    reason: '管理员一键同步上游渠道余额',
    client_type: opts.clientType || 'web',
  })

  const wallet = getWalletSummary(userId)

  return {
    ok: true,
    channel: upstream.channel,
    channel_balance_usd: upstream.channel_balance_usd,
    channel_balance_cny: upstream.channel_balance_cny,
    credits_per_usd: upstream.credits_per_usd,
    fx_usd_cny: upstream.fx_usd_cny,
    previous_credits: syncResult.previous_credits,
    synced_credits: creditsFromMicro(syncResult.next_available_micro),
    delta_credits: syncResult.delta_credits,
    ledger_id: syncResult.ledger_id,
    synced_at: syncedAt,
    wallet,
  }
}
