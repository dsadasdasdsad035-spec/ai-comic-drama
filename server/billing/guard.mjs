import crypto from 'node:crypto'
import { isBillingEnabled } from './settings.mjs'
import {
  sessionFromToken,
  parseSessionCookie,
  parseBearer,
} from './auth.mjs'
import { holdCredits, releaseHold, settleFromHold } from './wallet.mjs'
import {
  estimateTextBreakdown,
  settleTextBreakdown,
  estimateImageBreakdown,
  estimateVideoBreakdown,
  creditsToMicro,
  seedPriceCatalogIfEmpty,
} from './price-catalog.mjs'

export function isPlatformApimartKey(provider) {
  const own = String(provider?.apiKey || '').trim()
  if (own) return false
  const env = String(process.env.APIB_API_KEY || process.env.APIMART_API_KEY || '').trim()
  return Boolean(env)
}

export function sessionFromRequest(req) {
  const bearer = parseBearer(req.headers?.authorization)
  const cookie = parseSessionCookie(req.headers?.cookie)
  return sessionFromToken(bearer || cookie)
}

function clientTypeFromReq(req) {
  const raw = String(req?.headers?.['x-client-type'] || req?.headers?.['x-sb-client'] || '').trim().toLowerCase()
  return raw === 'desktop' ? 'desktop' : 'web'
}

function projectIdFromReq(req, body) {
  return String(body?.projectId || body?.project_id || req?.headers?.['x-project-id'] || '').trim()
}

export function billingDecision(provider, req) {
  if (!isBillingEnabled()) return { skipBilling: true, reason: 'disabled' }
  try {
    seedPriceCatalogIfEmpty()
  } catch {
    /* 库未初始化时仅做 BYOK/开关判断 */
  }
  if (provider?.kind !== 'apimart') return { skipBilling: true, reason: 'not-apimart' }
  if (!isPlatformApimartKey(provider)) return { skipBilling: true, reason: 'byok' }
  const session = sessionFromRequest(req)
  if (!session) {
    return {
      skipBilling: false,
      error: { status: 401, kind: 'auth', code: 'login_required', message: '平台代调用需要先登录' },
    }
  }
  if (!session.emailVerified) {
    return {
      skipBilling: false,
      error: {
        status: 403,
        kind: 'auth',
        code: 'email_unverified',
        message: '请先完成邮箱验证后再使用平台积分',
      },
    }
  }
  return {
    skipBilling: false,
    session,
    traceId: crypto.randomBytes(8).toString('hex'),
    clientType: clientTypeFromReq(req),
  }
}

export function guardApimartText({ provider, req, model, body }) {
  const base = billingDecision(provider, req)
  if (base.skipBilling) return base
  if (base.error) return base
  const promptEst = Math.ceil(String(body?.prompt || JSON.stringify(body?.messages || '')).length / 4)
  const maxOut = Number(body?.maxTokens) || 8192
  const estBreak = estimateTextBreakdown(model, promptEst, maxOut)
  const est = estBreak.total_charged
  try {
    holdCredits(base.session.userId, est)
  } catch {
    return {
      error: {
        status: 402,
        kind: 'billing',
        code: 'user_insufficient_credits',
        message: '平台积分不足，请充值后再试',
      },
    }
  }
  return {
    ...base,
    cap: 'text',
    model,
    holdCredits: est,
    estimateCredits: est,
    estimateBreakdown: estBreak,
    projectId: projectIdFromReq(req, body),
  }
}

export function finalizeApimartText(ctx, usage) {
  if (ctx?.skipBilling || !ctx?.session) return
  const actualBreak = settleTextBreakdown(ctx.model, usage)
  const actual = actualBreak.total_charged
  const hold = ctx.holdCredits ?? ctx.estimateCredits ?? actual
  try {
    settleFromHold(ctx.session.userId, hold, actual, {
      cap: 'text',
      model: ctx.model,
      trace_id: ctx.traceId,
      client_type: ctx.clientType || 'web',
      project_id: ctx.projectId || '',
      upstream_cost_micro: actualBreak.upstream_cost_micro,
      platform_markup_micro: actualBreak.platform_markup_micro,
      total_charge_micro: actualBreak.total_charge_micro,
      usage,
    })
  } catch (e) {
    releaseHold(ctx.session.userId, hold)
    throw e
  }
}

export function guardApimartImage({ provider, req, model, n = 1, specKey = 'default', projectId = '' }) {
  const base = billingDecision(provider, req)
  if (base.skipBilling) return base
  if (base.error) return base
  const estBreak = estimateImageBreakdown(model, n, specKey)
  const est = estBreak.total_charged
  try {
    holdCredits(base.session.userId, est)
  } catch {
    return {
      error: {
        status: 402,
        kind: 'billing',
        code: 'user_insufficient_credits',
        message: '平台积分不足，请充值后再试',
      },
    }
  }
  return {
    ...base,
    cap: 'image',
    model,
    specKey,
    holdCredits: est,
    estimateCredits: est,
    estimateBreakdown: estBreak,
    qty: n,
    projectId: projectId || projectIdFromReq(req),
  }
}

export function finalizeApimartImage(ctx, actualCredits = null) {
  if (ctx?.skipBilling || !ctx?.session) return
  const actual = actualCredits ?? ctx.estimateCredits
  const hold = ctx.holdCredits ?? actual
  const useEstBreak = actualCredits === null && ctx.estimateBreakdown
  settleFromHold(ctx.session.userId, hold, actual, {
    cap: 'image',
    model: ctx.model,
    spec_key: ctx.specKey || 'default',
    qty: ctx.qty ?? 1,
    trace_id: ctx.traceId,
    client_type: ctx.clientType || 'web',
    project_id: ctx.projectId || '',
    ...(useEstBreak
      ? {
          upstream_cost_micro: ctx.estimateBreakdown.upstream_cost_micro,
          platform_markup_micro: ctx.estimateBreakdown.platform_markup_micro,
          total_charge_micro: ctx.estimateBreakdown.total_charge_micro,
        }
      : {}),
  })
}

export function guardApimartVideo({ provider, req, model, seconds, res = '480p', projectId = '' }) {
  const base = billingDecision(provider, req)
  if (base.skipBilling) return base
  if (base.error) return base
  const estBreak = estimateVideoBreakdown(model, seconds, res)
  const est = estBreak.total_charged
  try {
    holdCredits(base.session.userId, est)
  } catch {
    return {
      error: {
        status: 402,
        kind: 'billing',
        code: 'user_insufficient_credits',
        message: '平台积分不足，请充值后再试',
      },
    }
  }
  return {
    ...base,
    cap: 'video',
    model,
    specKey: res,
    holdCredits: est,
    estimateCredits: est,
    estimateBreakdown: estBreak,
    seconds,
    projectId: projectId || projectIdFromReq(req),
  }
}

export function finalizeApimartVideo(ctx, actualCredits = null) {
  if (ctx?.skipBilling || !ctx?.session) return
  const actual = actualCredits ?? ctx.estimateCredits
  const hold = ctx.holdCredits ?? actual
  const useEstBreak = actualCredits === null && ctx.estimateBreakdown
  settleFromHold(ctx.session.userId, hold, actual, {
    cap: 'video',
    model: ctx.model,
    spec_key: ctx.specKey || '480p',
    qty: ctx.seconds,
    trace_id: ctx.traceId,
    client_type: ctx.clientType || 'web',
    project_id: ctx.projectId || '',
    ...(useEstBreak
      ? {
          upstream_cost_micro: ctx.estimateBreakdown.upstream_cost_micro,
          platform_markup_micro: ctx.estimateBreakdown.platform_markup_micro,
          total_charge_micro: ctx.estimateBreakdown.total_charge_micro,
        }
      : {}),
  })
}

export function releaseApimartHold(ctx, reason = '') {
  if (ctx?.skipBilling || !ctx?.session || !ctx.holdCredits) return
  releaseHold(
    ctx.session.userId,
    ctx.holdCredits,
    ctx.cap
      ? {
          record_refund: true,
          cap: ctx.cap,
          model: ctx.model || '',
          spec_key: ctx.specKey || 'default',
          qty: ctx.qty ?? ctx.seconds ?? 1,
          client_type: ctx.clientType || 'web',
          project_id: ctx.projectId || '',
          trace_id: ctx.traceId || '',
          reason,
        }
      : null,
  )
}

export function upstreamApimartBillingMessage(err) {
  return {
    kind: 'billing',
    code: 'upstream_apimart_balance',
    message: '平台上游 APIMart 余额不足，请联系管理员处理',
    detail: err?.message || '',
  }
}

export function microEstimateSummary(ctx) {
  if (!ctx?.estimateCredits) return null
  return { credits: ctx.estimateCredits, micro: creditsToMicro(ctx.estimateCredits) }
}
