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
  extractUpstreamActualCostCredits,
  aggregateUpstreamActualCostCredits,
  settleUpstreamActualBreakdown,
  creditsToMicro,
  seedPriceCatalogIfEmpty,
  normalizeProviderKind,
} from './price-catalog.mjs'

const LOCAL_FREE_PROVIDER_KINDS = new Set([
  'local',
  'macos-say',
  'say',
  'edge-tts',
  'ollama',
  'lmstudio',
  'free',
  'none',
])

export const PROVIDER_MANAGED_ENV_KEYS = {
  apimart: ['APIB_API_KEY', 'APIMART_API_KEY'],
  ark: ['ARK_API_KEY', 'VOLC_ARK_API_KEY'],
  'ark-plan': ['ARK_AGENT_PLAN_API_KEY', 'ARK_PLAN_API_KEY', 'ARK_API_KEY', 'VOLC_ARK_API_KEY', 'VOLC_API_KEY'],
  openai: ['OPENAI_API_KEY'],
  minimax: ['MINIMAX_API_KEY'],
  elevenlabs: ['ELEVENLABS_API_KEY'],
  'volc-tts': [
    'VOLC_TTS_TOKEN',
    'VOLC_TTS_ACCESS_TOKEN',
    'VOLC_TTS_API_KEY',
    'ARK_AGENT_PLAN_API_KEY',
    'ARK_PLAN_API_KEY',
    'VOLC_API_KEY',
  ],
  deepseek: ['DEEPSEEK_API_KEY'],
  anthropic: ['ANTHROPIC_API_KEY'],
  gemini: ['GEMINI_API_KEY', 'GOOGLE_API_KEY'],
  google: ['GOOGLE_API_KEY', 'GEMINI_API_KEY'],
  qwen: ['DASHSCOPE_API_KEY', 'QWEN_API_KEY'],
  dashscope: ['DASHSCOPE_API_KEY'],
  kling: ['KLING_API_KEY'],
  vidu: ['VIDU_API_KEY'],
  runway: ['RUNWAY_API_KEY'],
  suno: ['SUNO_API_KEY'],
}

function isLocalFreeProvider(provider) {
  if (!provider || typeof provider !== 'object') return false
  if (provider.local === true || provider.isFree === true || provider.free === true) return true
  const kind = normalizeProviderKind(provider.kind, '')
  return Boolean(kind && LOCAL_FREE_PROVIDER_KINDS.has(kind))
}

/**
 * 通用平台托管渠道判断：
 * 只要 provider.apiKey 留空（非 BYOK）、非本地免费工具，且服务端环境变量配置了对应渠道托管凭据，
 * 即视为平台托管渠道，进入统一计费守卫。
 */
export function isPlatformManagedProvider(provider) {
  if (!provider || typeof provider !== 'object') return false
  if (isLocalFreeProvider(provider)) return false
  const own = String(provider.apiKey || '').trim()
  if (own) return false
  const kind = normalizeProviderKind(provider.kind, '')
  if (!kind) return false
  const envNames = PROVIDER_MANAGED_ENV_KEYS[kind]
  if (!Array.isArray(envNames) || envNames.length === 0) return false
  return envNames.some((name) => Boolean(String(process.env[name] || '').trim()))
}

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
  if (!provider || isLocalFreeProvider(provider)) {
    return { skipBilling: true, reason: 'local-free' }
  }
  const ownKey = String(provider?.apiKey || '').trim()
  if (ownKey) {
    return { skipBilling: true, reason: 'byok' }
  }
  if (!isPlatformManagedProvider(provider)) {
    return { skipBilling: true, reason: 'no-platform-credential' }
  }
  const providerKind = normalizeProviderKind(provider?.kind, '*')
  const session = sessionFromRequest(req)
  if (!session) {
    return {
      skipBilling: false,
      providerKind,
      error: { status: 401, kind: 'auth', code: 'login_required', message: '平台代调用需要先登录' },
    }
  }
  if (!session.emailVerified) {
    return {
      skipBilling: false,
      providerKind,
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
    providerKind,
    session,
    traceId: crypto.randomBytes(8).toString('hex'),
    clientType: clientTypeFromReq(req),
  }
}

export function guardApimartText({ provider, providerKind, req, model, body }) {
  const base = billingDecision(provider, req)
  if (base.skipBilling) return base
  if (base.error) return base
  const resolvedKind = normalizeProviderKind(providerKind || provider?.kind || base.providerKind, '*')
  const promptEst = Math.ceil(String(body?.prompt || JSON.stringify(body?.messages || '')).length / 4)
  const maxOut = Number(body?.maxTokens) || 8192
  const estBreak = estimateTextBreakdown(model, promptEst, maxOut, { providerKind: resolvedKind })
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
    providerKind: resolvedKind,
    cap: 'text',
    model,
    holdCredits: est,
    estimateCredits: est,
    estimateBreakdown: estBreak,
    projectId: projectIdFromReq(req, body),
  }
}

function formatUpstreamActualMeta(extracted, actualBreak) {
  if (!extracted) return null
  return {
    credits: extracted.upstreamCostCredits,
    upstream_cost_micro: actualBreak.upstream_cost_micro,
    raw_value: extracted.rawValue,
    unit: extracted.unit,
    field: extracted.field,
    markup_rate: actualBreak.markup_rate,
    ...(extracted.batchCount ? { batch_count: extracted.batchCount } : {}),
  }
}

export function finalizeApimartText(ctx, usage, upstreamMeta = null) {
  if (ctx?.skipBilling || !ctx?.session) return
  const providerKind = normalizeProviderKind(ctx.providerKind, '*')
  const headers = upstreamMeta?.headers || usage?.headers || null
  const extracted = extractUpstreamActualCostCredits(
    [usage, upstreamMeta?.response, upstreamMeta?.upstream, upstreamMeta?.costMeta, upstreamMeta],
    headers,
  )
  const actualBreak = extracted
    ? settleUpstreamActualBreakdown(extracted.upstreamCostCredits, {
        capability: 'text',
        model: ctx.model,
        metric: 'text_out',
        specKey: 'default',
        providerKind,
      })
    : settleTextBreakdown(ctx.model, usage, { providerKind })
  const pricingSource = extracted ? 'upstream_actual' : 'local_catalog'
  const actual = actualBreak.total_charged
  const hold = ctx.holdCredits ?? ctx.estimateCredits ?? actual
  try {
    settleFromHold(ctx.session.userId, hold, actual, {
      cap: 'text',
      model: ctx.model,
      providerKind,
      provider_kind: providerKind,
      trace_id: ctx.traceId,
      client_type: ctx.clientType || 'web',
      project_id: ctx.projectId || '',
      pricingSource,
      ...(extracted ? { upstream_actual: formatUpstreamActualMeta(extracted, actualBreak) } : {}),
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

export function guardApimartImage({ provider, providerKind, req, model, n = 1, specKey = 'default', projectId = '' }) {
  const base = billingDecision(provider, req)
  if (base.skipBilling) return base
  if (base.error) return base
  const resolvedKind = normalizeProviderKind(providerKind || provider?.kind || base.providerKind, '*')
  const estBreak = estimateImageBreakdown(model, n, specKey, { providerKind: resolvedKind })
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
    providerKind: resolvedKind,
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
  const providerKind = normalizeProviderKind(ctx.providerKind, '*')
  const opts =
    actualCreditsOrOpts && typeof actualCreditsOrOpts === 'object' ? actualCreditsOrOpts : null
  const produced =
    opts && Number.isFinite(Number(opts.produced)) && Number(opts.produced) > 0
      ? Math.max(1, Math.round(Number(opts.produced)))
      : null
  const rawActualCredits = opts ? opts.actualCredits ?? null : actualCreditsOrOpts

  let actualBreak = null
  let actual = ctx.estimateCredits
  let qty = produced !== null ? produced : (ctx.qty ?? 1)
  let pricingSource = 'local_catalog'
  let extracted = null

  if (opts && (rawActualCredits === null || rawActualCredits === undefined)) {
    extracted = Array.isArray(opts.taskDatas) && opts.taskDatas.length > 0
      ? aggregateUpstreamActualCostCredits(opts.taskDatas, opts.headers || null)
      : extractUpstreamActualCostCredits([opts.upstream, opts.response, opts.taskData, opts], opts.headers || null)
  }

  if (extracted) {
    actualBreak = settleUpstreamActualBreakdown(extracted.upstreamCostCredits, {
      capability: 'image',
      model: ctx.model,
      metric: 'image',
      specKey: ctx.specKey || 'default',
      providerKind,
    })
    actual = actualBreak.total_charged
    pricingSource = 'upstream_actual'
  } else if (produced !== null) {
    qty = produced
    actualBreak = estimateImageBreakdown(ctx.model, produced, ctx.specKey || 'default', { providerKind })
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
    actualBreak =
      ctx.estimateBreakdown || estimateImageBreakdown(ctx.model, qty, ctx.specKey || 'default', { providerKind })
  } else {
    actual = Number(rawActualCredits)
    const actualMicro = creditsToMicro(actual)
    const estBreak =
      ctx.estimateBreakdown || estimateImageBreakdown(ctx.model, qty, ctx.specKey || 'default', { providerKind })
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
    providerKind,
    provider_kind: providerKind,
    spec_key: ctx.specKey || 'default',
    qty,
    trace_id: ctx.traceId,
    client_type: ctx.clientType || 'web',
    project_id: ctx.projectId || '',
    pricingSource,
    ...(extracted ? { upstream_actual: formatUpstreamActualMeta(extracted, actualBreak) } : {}),
    ...(actualBreak
      ? {
          upstream_cost_micro: actualBreak.upstream_cost_micro,
          platform_markup_micro: actualBreak.platform_markup_micro,
          total_charge_micro: actualBreak.total_charge_micro,
        }
      : {}),
  })
}

export function guardApimartVideo({ provider, providerKind, req, model, seconds, res = '480p', projectId = '' }) {
  const base = billingDecision(provider, req)
  if (base.skipBilling) return base
  if (base.error) return base
  const resolvedKind = normalizeProviderKind(providerKind || provider?.kind || base.providerKind, '*')
  const estBreak = estimateVideoBreakdown(model, seconds, res, { providerKind: resolvedKind })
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
    providerKind: resolvedKind,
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

export function finalizeApimartVideo(ctx, actualCreditsOrOpts = null) {
  if (ctx?.skipBilling || !ctx?.session) return
  const providerKind = normalizeProviderKind(ctx.providerKind, '*')
  const opts =
    actualCreditsOrOpts && typeof actualCreditsOrOpts === 'object' ? actualCreditsOrOpts : null
  const rawActualCredits = opts ? opts.actualCredits ?? null : actualCreditsOrOpts
  const extracted =
    opts && (rawActualCredits === null || rawActualCredits === undefined)
      ? extractUpstreamActualCostCredits(
          [opts.upstream, opts.response, opts.taskData, opts.usage, opts],
          opts.headers || null,
        )
      : null

  let actualBreak = null
  let actual = ctx.estimateCredits
  let pricingSource = 'local_catalog'

  if (extracted) {
    actualBreak = settleUpstreamActualBreakdown(extracted.upstreamCostCredits, {
      capability: 'video',
      model: ctx.model,
      metric: 'video_second',
      specKey: ctx.specKey || '480p',
      providerKind,
    })
    actual = actualBreak.total_charged
    pricingSource = 'upstream_actual'
  } else if (rawActualCredits !== null && rawActualCredits !== undefined) {
    actual = Number(rawActualCredits)
  } else {
    actual = ctx.estimateCredits
    actualBreak =
      ctx.estimateBreakdown || estimateVideoBreakdown(ctx.model, ctx.seconds, ctx.specKey || '480p', { providerKind })
  }

  const hold = ctx.holdCredits ?? actual
  settleFromHold(ctx.session.userId, hold, actual, {
    cap: 'video',
    model: ctx.model,
    providerKind,
    provider_kind: providerKind,
    spec_key: ctx.specKey || '480p',
    qty: ctx.seconds,
    trace_id: ctx.traceId,
    client_type: ctx.clientType || 'web',
    project_id: ctx.projectId || '',
    pricingSource,
    ...(extracted ? { upstream_actual: formatUpstreamActualMeta(extracted, actualBreak) } : {}),
    ...(actualBreak
      ? {
          upstream_cost_micro: actualBreak.upstream_cost_micro,
          platform_markup_micro: actualBreak.platform_markup_micro,
          total_charge_micro: actualBreak.total_charge_micro,
        }
      : {}),
  })
}

export function guardApimartAudio({
  provider,
  providerKind,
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
  const resolvedKind = normalizeProviderKind(providerKind || provider?.kind || base.providerKind, '*')
  const charCount = Math.max(1, Math.round(Number(chars) || String(text || '').length || 1))
  const estBreak = estimateAudioBreakdown(model, charCount, specKey, { providerKind: resolvedKind })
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
    providerKind: resolvedKind,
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
  const providerKind = normalizeProviderKind(ctx.providerKind, '*')
  const opts = usageOrChars && typeof usageOrChars === 'object' ? usageOrChars : null
  const actualChars =
    opts
      ? Math.max(1, Math.round(Number(opts.chars ?? ctx.chars ?? ctx.qty ?? 1) || 1))
      : usageOrChars !== null && usageOrChars !== undefined
        ? Math.max(1, Math.round(Number(usageOrChars) || 1))
        : Math.max(1, Math.round(Number(ctx.chars ?? ctx.qty ?? 1) || 1))
  const extracted = opts
    ? extractUpstreamActualCostCredits([opts.upstream, opts.response, opts.usage, opts], opts.headers || null)
    : null
  const actualBreak = extracted
    ? settleUpstreamActualBreakdown(extracted.upstreamCostCredits, {
        capability: 'audio',
        model: ctx.model,
        metric: 'audio_char',
        specKey: ctx.specKey || 'default',
        providerKind,
      })
    : estimateAudioBreakdown(ctx.model, actualChars, ctx.specKey || 'default', { providerKind })
  const pricingSource = extracted ? 'upstream_actual' : 'local_catalog'
  const actual = actualBreak.total_charged
  const hold = ctx.holdCredits ?? ctx.estimateCredits ?? actual
  try {
    settleFromHold(ctx.session.userId, hold, actual, {
      cap: 'audio',
      model: ctx.model,
      providerKind,
      provider_kind: providerKind,
      spec_key: ctx.specKey || 'default',
      qty: actualChars,
      trace_id: ctx.traceId,
      client_type: ctx.clientType || 'web',
      project_id: ctx.projectId || '',
      pricingSource,
      ...(extracted ? { upstream_actual: formatUpstreamActualMeta(extracted, actualBreak) } : {}),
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
  providerKind,
  req,
  model = 'flowmusic',
  count = 1,
  specKey = 'default',
  projectId = '',
}) {
  const base = billingDecision(provider, req)
  if (base.skipBilling) return base
  if (base.error) return base
  const resolvedKind = normalizeProviderKind(providerKind || provider?.kind || base.providerKind, '*')
  const qty = Math.max(1, Math.round(Number(count) || 1))
  const estBreak = estimateMusicBreakdown(model, qty, specKey, { providerKind: resolvedKind })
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
    providerKind: resolvedKind,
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
  const providerKind = normalizeProviderKind(ctx.providerKind, '*')
  const opts = actualCreditsOrOpts && typeof actualCreditsOrOpts === 'object' ? actualCreditsOrOpts : null
  const qty =
    opts && Number.isFinite(Number(opts.count ?? opts.qty)) && Number(opts.count ?? opts.qty) > 0
      ? Math.max(1, Math.round(Number(opts.count ?? opts.qty)))
      : Math.max(1, Math.round(Number(ctx.qty ?? 1) || 1))
  const rawActualCredits = opts ? opts.actualCredits ?? null : actualCreditsOrOpts
  const extracted =
    opts && (rawActualCredits === null || rawActualCredits === undefined)
      ? extractUpstreamActualCostCredits(
          [opts.upstream, opts.response, opts.taskData, opts],
          opts.headers || null,
        )
      : null

  let actualBreak = null
  let actual = 0
  let pricingSource = 'local_catalog'

  if (extracted) {
    actualBreak = settleUpstreamActualBreakdown(extracted.upstreamCostCredits, {
      capability: 'audio',
      model: ctx.model || 'flowmusic',
      metric: 'request',
      specKey: ctx.specKey || 'default',
      providerKind,
    })
    actual = actualBreak.total_charged
    pricingSource = 'upstream_actual'
  } else {
    actualBreak = estimateMusicBreakdown(ctx.model || 'flowmusic', qty, ctx.specKey || 'default', { providerKind })
    actual = actualBreak.total_charged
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
  }

  const hold = ctx.holdCredits ?? ctx.estimateCredits ?? actual
  try {
    settleFromHold(ctx.session.userId, hold, actual, {
      cap: 'audio',
      metric: 'request',
      model: ctx.model || 'flowmusic',
      providerKind,
      provider_kind: providerKind,
      spec_key: ctx.specKey || 'default',
      qty,
      trace_id: ctx.traceId,
      client_type: ctx.clientType || 'web',
      project_id: ctx.projectId || '',
      pricingSource,
      ...(extracted ? { upstream_actual: formatUpstreamActualMeta(extracted, actualBreak) } : {}),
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
  const providerKind = normalizeProviderKind(ctx.providerKind, '*')
  releaseHold(
    ctx.session.userId,
    ctx.holdCredits,
    ctx.cap
      ? {
          record_refund: true,
          cap: ctx.cap,
          model: ctx.model || '',
          providerKind,
          provider_kind: providerKind,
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
