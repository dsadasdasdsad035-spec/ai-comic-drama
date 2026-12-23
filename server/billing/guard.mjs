import crypto from 'node:crypto'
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
  estimateAudioBreakdown,
  estimateMusicBreakdown,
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
  const bearer = parseBearer(req?.headers?.authorization)
  const headerSession = String(req?.headers?.['x-sb-session'] || '').trim()
  const cookie = parseSessionCookie(req?.headers?.cookie)
  return (
    (headerSession ? sessionFromToken(headerSession) : null) ||
    (bearer ? sessionFromToken(bearer) : null) ||
    (cookie ? sessionFromToken(cookie) : null)
  )
}

function clientTypeFromReq(req) {
  const raw = String(req?.headers?.['x-client-type'] || req?.headers?.['x-sb-client'] || '').trim().toLowerCase()
  return raw === 'desktop' ? 'desktop' : 'web'
}

function projectIdFromReq(req, body) {
  return String(body?.projectId || body?.project_id || req?.headers?.['x-project-id'] || '').trim()
}

export function billingDecision(provider, req) {
  try {
    seedPriceCatalogIfEmpty()
  } catch {
    /* 库未初始化时仅做 BYOK/渠道判断 */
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

export function finalizeApimartImage(ctx, actualCreditsOrOpts = null) {
  if (ctx?.skipBilling || !ctx?.session) return
  const opts =
    actualCreditsOrOpts && typeof actualCreditsOrOpts === 'object' ? actualCreditsOrOpts : null
  const produced =
    opts && Number.isFinite(Number(opts.produced)) && Number(opts.produced) > 0
      ? Math.max(1, Math.round(Number(opts.produced)))
      : null
  const rawActualCredits = opts ? opts.actualCredits ?? null : actualCreditsOrOpts

  let actualBreak = null
  let actual = ctx.estimateCredits
  let qty = ctx.qty ?? 1

  if (produced !== null) {
    qty = produced
    actualBreak = estimateImageBreakdown(ctx.model, produced, ctx.specKey || 'default')
    actual = rawActualCredits !== null && rawActualCredits !== undefined ? Number(rawActualCredits) : actualBreak.total_charged
    if (rawActualCredits !== null && rawActualCredits !== undefined) {
      const actualMicro = creditsToMicro(actual)
      if (actualBreak.total_charge_micro > 0 && actualMicro !== actualBreak.total_charge_micro) {
        const upstreamMicro = Math.round(
          (actualBreak.upstream_cost_micro * actualMicro) / actualBreak.total_charge_micro,
        )
        actualBreak = {
          upstream_cost_micro: upstreamMicro,
          platform_markup_micro: actualMicro - upstreamMicro,
          total_charge_micro: actualMicro,
        }
      }
    }
  } else if (rawActualCredits === null || rawActualCredits === undefined) {
    actual = ctx.estimateCredits
    actualBreak = ctx.estimateBreakdown || estimateImageBreakdown(ctx.model, qty, ctx.specKey || 'default')
  } else {
    actual = Number(rawActualCredits)
    const actualMicro = creditsToMicro(actual)
    const estBreak = ctx.estimateBreakdown || estimateImageBreakdown(ctx.model, qty, ctx.specKey || 'default')
    if (estBreak && estBreak.total_charge_micro > 0) {
      if (actualMicro === estBreak.total_charge_micro) {
        actualBreak = {
          upstream_cost_micro: estBreak.upstream_cost_micro,
          platform_markup_micro: estBreak.platform_markup_micro,
          total_charge_micro: estBreak.total_charge_micro,
        }
      } else {
        const upstreamMicro = Math.round((estBreak.upstream_cost_micro * actualMicro) / estBreak.total_charge_micro)
        actualBreak = {
          upstream_cost_micro: upstreamMicro,
          platform_markup_micro: actualMicro - upstreamMicro,
          total_charge_micro: actualMicro,
        }
      }
    }
  }

  const hold = ctx.holdCredits ?? actual
  settleFromHold(ctx.session.userId, hold, actual, {
    cap: 'image',
    model: ctx.model,
    spec_key: ctx.specKey || 'default',
    qty,
    trace_id: ctx.traceId,
    client_type: ctx.clientType || 'web',
    project_id: ctx.projectId || '',
    ...(actualBreak
      ? {
          upstream_cost_micro: actualBreak.upstream_cost_micro,
          platform_markup_micro: actualBreak.platform_markup_micro,
          total_charge_micro: actualBreak.total_charge_micro,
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

export function guardApimartAudio({
  provider,
  req,
  model = 'gpt-4o-mini-tts',
  chars = 0,
  text = '',
  specKey = 'default',
  projectId = '',
}) {
  const base = billingDecision(provider, req)
  if (base.skipBilling) return base
  if (base.error) return base
  const charCount = Math.max(1, Math.round(Number(chars) || String(text || '').length || 1))
  const estBreak = estimateAudioBreakdown(model, charCount, specKey)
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
    cap: 'audio',
    model,
    specKey,
    holdCredits: est,
    estimateCredits: est,
    estimateBreakdown: estBreak,
    chars: charCount,
    qty: charCount,
    projectId: projectId || projectIdFromReq(req),
  }
}

export function finalizeApimartAudio(ctx, usageOrChars = null) {
  if (ctx?.skipBilling || !ctx?.session) return
  const actualChars =
    usageOrChars && typeof usageOrChars === 'object'
      ? Math.max(1, Math.round(Number(usageOrChars.chars ?? ctx.chars ?? ctx.qty ?? 1) || 1))
      : usageOrChars !== null && usageOrChars !== undefined
        ? Math.max(1, Math.round(Number(usageOrChars) || 1))
        : Math.max(1, Math.round(Number(ctx.chars ?? ctx.qty ?? 1) || 1))
  const actualBreak = estimateAudioBreakdown(ctx.model, actualChars, ctx.specKey || 'default')
  const actual = actualBreak.total_charged
  const hold = ctx.holdCredits ?? ctx.estimateCredits ?? actual
  try {
    settleFromHold(ctx.session.userId, hold, actual, {
      cap: 'audio',
      model: ctx.model,
      spec_key: ctx.specKey || 'default',
      qty: actualChars,
      trace_id: ctx.traceId,
      client_type: ctx.clientType || 'web',
      project_id: ctx.projectId || '',
      upstream_cost_micro: actualBreak.upstream_cost_micro,
      platform_markup_micro: actualBreak.platform_markup_micro,
      total_charge_micro: actualBreak.total_charge_micro,
      usage: { chars: actualChars },
    })
  } catch (e) {
    releaseHold(ctx.session.userId, hold)
    throw e
  }
}

export function guardApimartMusic({
  provider,
  req,
  model = 'flowmusic',
  count = 1,
  specKey = 'default',
  projectId = '',
}) {
  const base = billingDecision(provider, req)
  if (base.skipBilling) return base
  if (base.error) return base
  const qty = Math.max(1, Math.round(Number(count) || 1))
  const estBreak = estimateMusicBreakdown(model, qty, specKey)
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
    cap: 'audio',
    metric: 'request',
    model,
    specKey,
    holdCredits: est,
    estimateCredits: est,
    estimateBreakdown: estBreak,
    qty,
    projectId: projectId || projectIdFromReq(req),
  }
}

export function finalizeApimartMusic(ctx, actualCreditsOrOpts = null) {
  if (ctx?.skipBilling || !ctx?.session) return
  const opts = actualCreditsOrOpts && typeof actualCreditsOrOpts === 'object' ? actualCreditsOrOpts : null
  const qty =
    opts && Number.isFinite(Number(opts.count ?? opts.qty)) && Number(opts.count ?? opts.qty) > 0
      ? Math.max(1, Math.round(Number(opts.count ?? opts.qty)))
      : Math.max(1, Math.round(Number(ctx.qty ?? 1) || 1))
  const rawActualCredits = opts ? opts.actualCredits ?? null : actualCreditsOrOpts
  let actualBreak = estimateMusicBreakdown(ctx.model || 'flowmusic', qty, ctx.specKey || 'default')
  let actual = actualBreak.total_charged
  if (rawActualCredits !== null && rawActualCredits !== undefined) {
    actual = Number(rawActualCredits)
    const actualMicro = creditsToMicro(actual)
    if (actualBreak.total_charge_micro > 0 && actualMicro !== actualBreak.total_charge_micro) {
      const upstreamMicro = Math.round(
        (actualBreak.upstream_cost_micro * actualMicro) / actualBreak.total_charge_micro,
      )
      actualBreak = {
        upstream_cost_micro: upstreamMicro,
        platform_markup_micro: actualMicro - upstreamMicro,
        total_charge_micro: actualMicro,
      }
    }
  }
  const hold = ctx.holdCredits ?? ctx.estimateCredits ?? actual
  try {
    settleFromHold(ctx.session.userId, hold, actual, {
      cap: 'audio',
      metric: 'request',
      model: ctx.model || 'flowmusic',
      spec_key: ctx.specKey || 'default',
      qty,
      trace_id: ctx.traceId,
      client_type: ctx.clientType || 'web',
      project_id: ctx.projectId || '',
      upstream_cost_micro: actualBreak.upstream_cost_micro,
      platform_markup_micro: actualBreak.platform_markup_micro,
      total_charge_micro: actualBreak.total_charge_micro,
      usage: { count: qty },
    })
  } catch (e) {
    releaseHold(ctx.session.userId, hold)
    throw e
  }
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
