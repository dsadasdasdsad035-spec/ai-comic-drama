import crypto from 'node:crypto'
import {
  sessionFromToken,
  parseSessionCookie,
  parseBearer,
  resolveUserRole,
} from './auth.mjs'
import {
  holdCredits,
  releaseHold,
  settleFromHold,
  getWalletSummary,
  recordAsyncBillingJob,
  getAsyncBillingJob,
  markAsyncBillingJobStatus,
} from './wallet.mjs'
import {
  estimateTextBreakdown,
  settleTextBreakdown,
  estimateVisionBreakdown,
  settleVisionBreakdown,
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
import {
  PROVIDER_MANAGED_ENV_KEYS,
  isLocalFreeProvider,
  effectiveProviderKind,
  resolveProviderCredential,
} from './credentials.mjs'

export {
  PROVIDER_MANAGED_ENV_KEYS,
  recordAsyncBillingJob,
  getAsyncBillingJob,
  markAsyncBillingJobStatus,
}

/**
 * 通用平台托管渠道判断（单一凭据口径）：
 * 只要 provider.apiKey 留空（非 BYOK）、非本地免费工具，且统一凭据解析器
 * （~/.canghe-skills/.env / ./.canghe-skills/.env / ./.env / process.env / 旧 settings.apiKey）
 * 能解析出平台托管 Key，即进入统一计费守卫。
 */
export function isPlatformManagedProvider(provider) {
  if (!provider || typeof provider !== 'object') return false
  if (isLocalFreeProvider(provider)) return false
  const cred = resolveProviderCredential(provider)
  return cred.source !== 'byok' && cred.source !== 'none'
}

export function isPlatformApimartKey(provider) {
  if (!provider || typeof provider !== 'object') return false
  const own = String(provider.apiKey || '').trim()
  if (own) return false
  const cred = resolveProviderCredential({ ...provider, kind: 'apimart' })
  return cred.source !== 'byok' && cred.source !== 'none'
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
  const raw = String(
    req?.headers?.['x-client-type'] ||
      req?.headers?.['x-sb-client-type'] ||
      req?.headers?.['x-sb-client'] ||
      '',
  )
    .trim()
    .toLowerCase()
  return raw === 'desktop' ? 'desktop' : 'web'
}

function projectIdFromReq(req, body) {
  return String(body?.projectId || body?.project_id || body?.project || req?.headers?.['x-project-id'] || '').trim()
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
  const providerKind = normalizeProviderKind(effectiveProviderKind(provider) || provider?.kind, '*')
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

function estimateMediaInputTokens(body) {
  let extra = 0
  if (body?.image) extra += 1200
  if (body?.video) extra += 2000
  if (Array.isArray(body?.frames)) extra += Math.max(1, body.frames.length) * 800
  if (Array.isArray(body?.messages)) {
    for (const m of body.messages) {
      if (Array.isArray(m?.content)) {
        for (const p of m.content) {
          if (p?.type === 'image_url') extra += 1200
          else if (p?.type === 'video_url') extra += 2000
        }
      }
    }
  }
  return extra
}

function resolveFallbackTextUsage(ctx, usage, upstreamMeta) {
  const rawIn = Math.max(0, Number(usage?.prompt_tokens ?? usage?.input_tokens) || 0)
  const rawOut = Math.max(0, Number(usage?.completion_tokens ?? usage?.output_tokens) || 0)
  if (rawIn > 0 || rawOut > 0) {
    return {
      usage: {
        ...(usage && typeof usage === 'object' ? usage : {}),
        prompt_tokens: rawIn,
        completion_tokens: rawOut,
      },
      estimated: false,
    }
  }

  // 上游未返回 usage（如未支持 stream_options 或流式提前断连）：按实际输入/输出字符保底估算，禁止实扣归 0
  let outChars = Math.max(0, Number(upstreamMeta?.fallbackOutputChars) || 0)
  if (typeof upstreamMeta?.outputText === 'string') {
    outChars = Math.max(outChars, upstreamMeta.outputText.length)
  }
  if (Number(upstreamMeta?.reasoningChars) > 0) {
    outChars += Number(upstreamMeta.reasoningChars)
  }
  if (Array.isArray(upstreamMeta?.toolCalls) && upstreamMeta.toolCalls.length > 0) {
    for (const tc of upstreamMeta.toolCalls) {
      const nameLen = String(tc?.name || tc?.function?.name || '').length
      const argLen = String(tc?.arguments || tc?.function?.arguments || '').length
      outChars += nameLen + argLen
    }
  }
  const respText = upstreamMeta?.response?.choices?.[0]?.message?.content
  if (typeof respText === 'string' && respText.length > outChars) {
    outChars = respText.length
  }

  const promptTokens = Math.max(
    1,
    Math.round(Number(upstreamMeta?.fallbackPromptTokens ?? ctx?.promptEst ?? 1) || 1),
  )
  const completionTokens = Math.max(1, Math.ceil(Math.max(1, outChars) / 3))
  return {
    usage: {
      prompt_tokens: promptTokens,
      completion_tokens: completionTokens,
      estimated_from_chars: true,
      output_chars: outChars,
    },
    estimated: true,
  }
}

export function guardApimartText({ provider, providerKind, req, model, body }) {
  const base = billingDecision(provider, req)
  if (base.skipBilling) return base
  if (base.error) return base
  const resolvedKind = normalizeProviderKind(
    effectiveProviderKind(provider) || providerKind || provider?.kind || base.providerKind,
    '*',
  )
  const rawPromptLen = String(body?.prompt || JSON.stringify(body?.messages || '')).length
  const promptEst = Math.max(1, Math.ceil(rawPromptLen / 3))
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
    promptEst,
    holdCredits: est,
    estimateCredits: est,
    estimateBreakdown: estBreak,
    projectId: projectIdFromReq(req, body),
  }
}

export function guardApimartVision({ provider, providerKind, req, model, body }) {
  const base = billingDecision(provider, req)
  if (base.skipBilling) return base
  if (base.error) return base
  const resolvedKind = normalizeProviderKind(
    effectiveProviderKind(provider) || providerKind || provider?.kind || base.providerKind,
    '*',
  )
  const textPromptLen = String(body?.prompt || body?.system || '').length
  const mediaTokens = estimateMediaInputTokens(body)
  const promptEst = Math.max(1, Math.ceil(textPromptLen / 3) + Math.max(1200, mediaTokens))
  const maxOut = Number(body?.maxTokens ?? body?.max_tokens) || 1800
  const estBreak = estimateVisionBreakdown(model, promptEst, maxOut, { providerKind: resolvedKind })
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
    cap: 'vision',
    model,
    promptEst,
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
  const cap = ctx.cap === 'vision' ? 'vision' : 'text'
  const headers = upstreamMeta?.headers || usage?.headers || null
  const extracted = extractUpstreamActualCostCredits(
    [usage, upstreamMeta?.response, upstreamMeta?.upstream, upstreamMeta?.costMeta, upstreamMeta],
    headers,
  )
  const resolvedUsage = extracted ? { usage, estimated: false } : resolveFallbackTextUsage(ctx, usage, upstreamMeta)
  const actualBreak = extracted
    ? settleUpstreamActualBreakdown(extracted.upstreamCostCredits, {
        capability: cap,
        model: ctx.model,
        metric: 'text_out',
        specKey: 'default',
        providerKind,
      })
    : cap === 'vision'
      ? settleVisionBreakdown(ctx.model, resolvedUsage.usage, { providerKind })
      : settleTextBreakdown(ctx.model, resolvedUsage.usage, { providerKind })
  const pricingSource = extracted
    ? 'upstream_actual'
    : resolvedUsage.estimated
      ? 'local_catalog_char_fallback'
      : 'local_catalog'
  const actual = actualBreak.total_charged
  const hold = ctx.holdCredits ?? ctx.estimateCredits ?? actual
  settleFromHold(ctx.session.userId, hold, actual, {
    cap,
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
    usage: resolvedUsage.usage,
  })
}

export function finalizeApimartVision(ctx, usage, upstreamMeta = null) {
  return finalizeApimartText(ctx ? { ...ctx, cap: 'vision' } : ctx, usage, upstreamMeta)
}

export function guardApimartImage({ provider, providerKind, req, model, n = 1, specKey = 'default', projectId = '' }) {
  const base = billingDecision(provider, req)
  if (base.skipBilling) return base
  if (base.error) return base
  const resolvedKind = normalizeProviderKind(
    effectiveProviderKind(provider) || providerKind || provider?.kind || base.providerKind,
    '*',
  )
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

export function guardApimartVideo({
  provider,
  providerKind,
  req,
  model,
  seconds,
  res = '480p',
  hasVideoRef = false,
  projectId = '',
}) {
  const base = billingDecision(provider, req)
  if (base.skipBilling) return base
  if (base.error) return base
  const resolvedKind = normalizeProviderKind(
    effectiveProviderKind(provider) || providerKind || provider?.kind || base.providerKind,
    '*',
  )
  const estBreak = estimateVideoBreakdown(model, seconds, res, { providerKind: resolvedKind, hasVideoRef })
  const effectiveSpec = estBreak.spec_key || (hasVideoRef && !String(res).endsWith('-ref') ? `${res}-ref` : res)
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
    specKey: effectiveSpec,
    hasVideoRef: Boolean(hasVideoRef),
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
          [opts.upstream, opts.response, opts.taskData, opts.taskData?.raw, opts.usage, opts],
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

/**
 * `/api/seedance/recover` 鉴权 + 幂等补扣守卫：
 * 1. 平台托管模式下强制登录并验证邮箱；
 * 2. 若 `async_billing_jobs` 有归属记录且不是本人（也非管理员）→ 403 拒绝跨用户领片；
 * 3. 若原任务已 `settled` → 幂等放行不重复扣费；
 * 4. 若原任务仍 `held` 或已 `released`（如超时/断连退款）或无记录 → 拉到成片后按上游实扣/目录价原子补扣
 *    （未冻结状态先验余额不足则返 402，严禁 0 积分白嫖）。
 */
export function prepareRecoverVideoBilling({ provider, req, upstreamTaskId }) {
  const base = billingDecision(provider, req)
  if (base.skipBilling) return { ...base, job: null }
  if (base.error) return base

  const job = getAsyncBillingJob(upstreamTaskId)
  if (job && job.user_id !== base.session.userId) {
    const isAdmin = resolveUserRole(base.session) === 'admin'
    if (!isAdmin) {
      return {
        skipBilling: false,
        error: {
          status: 403,
          kind: 'auth',
          code: 'task_owner_mismatch',
          message: '无权拉取其他用户的视频任务成片',
        },
      }
    }
  }

  return {
    ...base,
    upstreamTaskId,
    job,
  }
}

export function settleRecoverVideoBilling(
  prep,
  { model, seconds = 5, res = '720p', hasVideoRef = false, taskData = null, headers = null } = {},
) {
  if (!prep || prep.skipBilling || !prep.session) return { charged: false, alreadySettled: false }
  const job = prep.job || getAsyncBillingJob(prep.upstreamTaskId)
  if (job?.status === 'settled') {
    return { charged: false, alreadySettled: true }
  }

  const targetUserId = job?.user_id || prep.session.userId
  const providerKind = normalizeProviderKind(job?.provider_kind || prep.providerKind, '*')
  const effModel = job?.model || model || 'seedance-2.5'
  const effSeconds = Number(job?.seconds || seconds) || 5
  const effRes = job?.res || res || '720p'
  const effHasRef = Boolean(hasVideoRef) || String(effRes).endsWith('-ref')
  const traceId = job?.trace_id || `recover:${prep.upstreamTaskId}`
  const isHeld = job?.status === 'held' && Number(job?.hold_micro || 0) > 0
  const holdCreditsVal = isHeld ? job.hold_credits : 0

  const extracted = extractUpstreamActualCostCredits(
    [taskData, taskData?.raw, taskData?.usage],
    headers || null,
  )
  const actualBreak = extracted
    ? settleUpstreamActualBreakdown(extracted.upstreamCostCredits, {
        capability: 'video',
        model: effModel,
        metric: 'video_second',
        specKey: effRes,
        providerKind,
      })
    : estimateVideoBreakdown(effModel, effSeconds, effRes, { providerKind, hasVideoRef: effHasRef })

  const actual = actualBreak.total_charged
  if (!isHeld) {
    const wallet = getWalletSummary(targetUserId)
    if (wallet.available_micro < actualBreak.total_charge_micro) {
      return {
        error: {
          status: 402,
          kind: 'billing',
          code: 'user_insufficient_credits',
          message: '该任务已退还预扣积分，当前可用积分不足以补扣领取成片，请先充值',
        },
      }
    }
  }

  settleFromHold(targetUserId, holdCreditsVal, actual, {
    cap: 'video',
    model: effModel,
    providerKind,
    provider_kind: providerKind,
    spec_key: effRes,
    qty: effSeconds,
    trace_id: traceId,
    client_type: job?.client_type || prep.clientType || 'web',
    project_id: job?.project_id || '',
    pricingSource: extracted ? 'upstream_actual' : 'local_catalog',
    recovered: true,
    upstream_task_id: prep.upstreamTaskId,
    ...(extracted ? { upstream_actual: formatUpstreamActualMeta(extracted, actualBreak) } : {}),
    upstream_cost_micro: actualBreak.upstream_cost_micro,
    platform_markup_micro: actualBreak.platform_markup_micro,
    total_charge_micro: actualBreak.total_charge_micro,
  })

  if (job) {
    markAsyncBillingJobStatus(prep.upstreamTaskId, 'settled')
  } else {
    recordAsyncBillingJob({
      upstreamTaskId: prep.upstreamTaskId,
      userId: targetUserId,
      providerKind,
      model: effModel,
      seconds: effSeconds,
      res: effRes,
      holdCreditsVal: 0,
      status: 'settled',
      traceId,
      clientType: prep.clientType || 'web',
    })
  }
  return { charged: true, alreadySettled: false, totalCharged: actual }
}

export function guardApimartLipsync({
  provider,
  providerKind = 'sync-labs',
  req,
  model = 'lipsync-2',
  seconds = 5,
  projectId = '',
}) {
  const effProvider = provider || { id: 'sync-labs', kind: 'sync-labs', apiKey: '' }
  const base = billingDecision(effProvider, req)
  if (base.skipBilling) return base
  if (base.error) return base
  const resolvedKind = normalizeProviderKind(
    effectiveProviderKind(effProvider) || providerKind || base.providerKind,
    'sync-labs',
  )
  const qtySeconds = Math.max(1, Math.ceil(Number(seconds) || 5))
  const estBreak = estimateVideoBreakdown(model, qtySeconds, 'default', { providerKind: resolvedKind })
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
    specKey: 'default',
    holdCredits: est,
    estimateCredits: est,
    estimateBreakdown: estBreak,
    seconds: qtySeconds,
    qty: qtySeconds,
    projectId: projectId || projectIdFromReq(req),
  }
}

export function finalizeApimartLipsync(ctx, actualCreditsOrOpts = null) {
  return finalizeApimartVideo(ctx, actualCreditsOrOpts)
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
  const resolvedKind = normalizeProviderKind(
    effectiveProviderKind(provider) || providerKind || provider?.kind || base.providerKind,
    '*',
  )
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
  const resolvedKind = normalizeProviderKind(
    effectiveProviderKind(provider) || providerKind || provider?.kind || base.providerKind,
    '*',
  )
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

/** 判断轮询/下载失败是否属于可恢复（超时/客户端断线/网络瞬断，而非上游明确失败） */
export function isRecoverablePollingError(err, aborted = false) {
  if (aborted) return true
  const kind = String(err?.kind || '').toLowerCase()
  if (kind === 'timeout' || kind === 'cancelled' || kind === 'aborted' || kind === 'network') return true
  const msg = String(err?.message || err || '')
  return /超时|timeout|aborted|cancelled|fetch failed|网络|ECONNRESET|ETIMEDOUT/i.test(msg)
}

/** 拿到上游 taskId 后立即落库到 async_billing_jobs（用于超时/断线/重启后恢复与防坏账） */
export function recordPendingAsyncTask(
  ctx,
  {
    upstreamTaskId,
    localJobId = '',
    kind = 'image',
    pollEndpoint = '/v1/tasks/',
    model = '',
    seconds = 5,
    res = 'default',
    projectId = '',
    targetMeta = null,
  } = {},
) {
  const tid = String(upstreamTaskId || '').trim()
  if (!tid || !ctx || ctx.skipBilling || !ctx.session?.userId) return null
  return recordAsyncBillingJob({
    upstreamTaskId: tid,
    localJobId,
    userId: ctx.session.userId,
    providerKind: ctx.providerKind || 'apimart',
    kind,
    pollEndpoint,
    model: model || ctx.model || '',
    seconds,
    res: res || ctx.specKey || 'default',
    holdCreditsVal: ctx.holdCredits || 0,
    status: 'held',
    traceId: ctx.traceId || '',
    clientType: ctx.clientType || 'web',
    projectId: projectId || ctx.projectId || '',
    targetMeta,
  })
}

/** 统一恢复接口前置鉴权：必须登录且仅任务本人或管理员可恢复 */
export function prepareRecoverTaskBilling({ req, upstreamTaskId }) {
  const session = sessionFromRequest(req)
  if (!session?.userId) {
    return {
      error: {
        status: 401,
        kind: 'auth',
        code: 'login_required',
        message: '请先登录后再恢复异步任务',
      },
    }
  }
  const tid = String(upstreamTaskId || '').trim()
  if (!tid) {
    return {
      error: {
        status: 400,
        kind: 'bad-request',
        code: 'missing_task_id',
        message: '缺少 upstreamTaskId',
      },
    }
  }
  const job = getAsyncBillingJob(tid)
  if (!job) {
    return {
      error: {
        status: 404,
        kind: 'not-found',
        code: 'task_not_found',
        message: `未找到任务记录：${tid}`,
      },
    }
  }
  const isAdmin = resolveUserRole(session) === 'admin'
  if (job.user_id !== session.userId && !isAdmin) {
    return {
      error: {
        status: 403,
        kind: 'auth',
        code: 'task_owner_mismatch',
        message: '无权恢复其他用户的异步任务',
      },
    }
  }
  return { session, isAdmin, job, upstreamTaskId: tid }
}

/** 统一恢复任务原子结算（支持 video / image / grid / panel-refine / face-refine / refine / costume / music / sfx） */
export function settleRecoverTaskBilling(job, { taskData = null, headers = null, resultUrl = '', resultMeta = null } = {}) {
  if (!job?.upstream_task_id) return { charged: false, alreadySettled: false }
  const fresh = getAsyncBillingJob(job.upstream_task_id) || job
  if (fresh.status === 'settled') {
    return { charged: false, alreadySettled: true, resultUrl: fresh.result_url || resultUrl }
  }

  const targetUserId = fresh.user_id
  const providerKind = normalizeProviderKind(fresh.provider_kind, 'apimart')
  const kind = String(fresh.kind || 'video').toLowerCase()
  const effModel = fresh.model || 'unknown'
  const effSpec = fresh.res || 'default'
  const traceId = fresh.trace_id || `recover:${fresh.upstream_task_id}`
  const isHeld = fresh.status === 'held' && Number(fresh.hold_micro || 0) > 0
  const holdCreditsVal = isHeld ? fresh.hold_credits : 0

  const isVideo = kind === 'video'
  const isMusic = kind === 'music' || kind === 'sfx'
  const cap = isVideo ? 'video' : isMusic ? 'music' : 'image'
  const metric = isVideo ? 'video_second' : isMusic ? 'music_track' : 'image'
  const qty = isVideo ? Number(fresh.seconds) || 5 : 1

  const extracted = extractUpstreamActualCostCredits(
    [taskData, taskData?.raw, taskData?.usage],
    headers || null,
  )
  let actualBreak
  if (extracted) {
    actualBreak = settleUpstreamActualBreakdown(extracted.upstreamCostCredits, {
      capability: cap,
      model: effModel,
      metric,
      specKey: effSpec,
      providerKind,
    })
  } else if (isVideo) {
    actualBreak = estimateVideoBreakdown(effModel, qty, effSpec, {
      providerKind,
      hasVideoRef: String(effSpec).endsWith('-ref'),
    })
  } else if (isMusic) {
    actualBreak = estimateMusicBreakdown(effModel, 1, effSpec, { providerKind })
  } else {
    actualBreak = estimateImageBreakdown(effModel, 1, effSpec, { providerKind })
  }

  const actual = actualBreak.total_charged
  if (!isHeld) {
    const wallet = getWalletSummary(targetUserId)
    if (wallet.available_micro < actualBreak.total_charge_micro) {
      return {
        error: {
          status: 402,
          kind: 'billing',
          code: 'user_insufficient_credits',
          message: '该任务已退还预扣积分，当前可用积分不足以补扣领取产物，请先充值',
        },
      }
    }
  }

  settleFromHold(targetUserId, holdCreditsVal, actual, {
    cap,
    model: effModel,
    providerKind,
    provider_kind: providerKind,
    spec_key: effSpec,
    qty,
    trace_id: traceId,
    client_type: fresh.client_type || 'web',
    project_id: fresh.project_id || '',
    pricingSource: extracted ? 'upstream_actual' : 'local_catalog',
    recovered: true,
    upstream_task_id: fresh.upstream_task_id,
    ...(extracted ? { upstream_actual: formatUpstreamActualMeta(extracted, actualBreak) } : {}),
    upstream_cost_micro: actualBreak.upstream_cost_micro,
    platform_markup_micro: actualBreak.platform_markup_micro,
    total_charge_micro: actualBreak.total_charge_micro,
  })

  markAsyncBillingJobStatus(fresh.upstream_task_id, 'settled', {
    resultUrl: resultUrl || undefined,
    resultMeta: resultMeta || undefined,
  })
  return { charged: true, alreadySettled: false, totalCharged: actual }
}

/** 上游确认失败或过期时，释放预扣积分并标记为 released */
export function releaseRecoverTaskHold(job, reason = 'upstream_failed') {
  if (!job?.upstream_task_id) return { released: false }
  const fresh = getAsyncBillingJob(job.upstream_task_id) || job
  if (fresh.status !== 'held') return { released: false, status: fresh.status }
  if (Number(fresh.hold_micro || 0) > 0) {
    const kind = String(fresh.kind || 'video').toLowerCase()
    const cap = kind === 'video' ? 'video' : kind === 'music' || kind === 'sfx' ? 'music' : 'image'
    const providerKind = normalizeProviderKind(fresh.provider_kind, 'apimart')
    releaseHold(fresh.user_id, fresh.hold_credits, {
      record_refund: true,
      cap,
      model: fresh.model || '',
      providerKind,
      provider_kind: providerKind,
      spec_key: fresh.res || 'default',
      qty: kind === 'video' ? Number(fresh.seconds) || 5 : 1,
      client_type: fresh.client_type || 'web',
      project_id: fresh.project_id || '',
      trace_id: fresh.trace_id || '',
      reason,
    })
  }
  markAsyncBillingJobStatus(fresh.upstream_task_id, 'released', { errorMessage: String(reason || '') })
  return { released: true }
}
