import { CREDIT_MICRO, creditsFromMicro, microFromCredits } from './constants.mjs'
import { getBillingDb, withBillingTxn } from './db.mjs'

/**
 * 悬空冻结的回收时限。
 *
 * 冻结依赖「请求结束」来释放：桌面端被关掉、断网、代理超时都会让请求中途消失，
 * 于是 hold_micro 永远留在库里，用户看到「可用余额」比实际少。
 * 单次生成最长约 10 分钟，给 60 分钟余量后再回收，正常请求不可能跨过这个窗口。
 */
const HOLD_TTL_MS = 60 * 60_000

function walletRow(userId) {
  const d = getBillingDb()
  let row = d.prepare('SELECT * FROM wallets WHERE user_id = ?').get(userId)
  if (!row) {
    d.prepare('INSERT INTO wallets (user_id, balance_micro, hold_micro) VALUES (?, 0, 0)').run(userId)
    row = d.prepare('SELECT * FROM wallets WHERE user_id = ?').get(userId)
  }
  return row
}

/** 超过 HOLD_TTL_MS 仍没释放的冻结视为悬空，直接清零（调用方需在事务内） */
function reclaimStaleHold(d, userId, w) {
  const hold = Number(w.hold_micro || 0)
  if (hold <= 0) return w
  const since = Number(w.hold_since_ms || 0)
  if (since && Date.now() - since <= HOLD_TTL_MS) return w
  d.prepare("UPDATE wallets SET hold_micro = 0, hold_since_ms = NULL, updated_at = datetime('now') WHERE user_id = ?").run(
    userId,
  )
  console.warn(`[billing] 回收悬空冻结 user=${userId} hold=${creditsFromMicro(hold)} credit`)
  return { ...w, hold_micro: 0, hold_since_ms: null }
}

function normalizeClientType(raw) {
  const s = String(raw || '').trim().toLowerCase()
  return s === 'desktop' ? 'desktop' : 'web'
}

/** 从消费记录 metadata 透出或按模型前缀回退推断渠道 providerKind（历史存量默认回退 apimart） */
export function resolveUsageProviderKind(meta, model = '') {
  const explicit = String(meta?.providerKind ?? meta?.provider_kind ?? '').trim().toLowerCase()
  if (explicit && explicit !== '*') return explicit
  const m = String(model || meta?.model || '').trim().toLowerCase()
  if (/^doubao-|^ep-/.test(m)) return 'ark'
  if (/^minimax|speech-0[12]|^abab/.test(m)) return 'minimax'
  if (/^eleven_|multilingual_v2/.test(m)) return 'elevenlabs'
  if (/volc[-_]?tts/.test(m)) return 'volc-tts'
  return explicit || 'apimart'
}

export function getWalletSummary(userId) {
  const w = walletRow(userId)
  const balanceMicro = Number(w.balance_micro)
  const holdMicro = Number(w.hold_micro)
  const available = Math.max(0, balanceMicro - holdMicro)
  const arrearsMicro = Math.max(0, -balanceMicro)
  return {
    balance_micro: balanceMicro,
    hold_micro: holdMicro,
    available_micro: available,
    arrears_micro: arrearsMicro,
    credits: creditsFromMicro(balanceMicro),
    available_credits: creditsFromMicro(available),
    arrears_credits: creditsFromMicro(arrearsMicro),
  }
}

export function appendLedger(userId, type, amountMicro, refType, refId, meta = {}) {
  return withBillingTxn((d) => {
    const w = walletRow(userId)
    const nextBalance = Number(w.balance_micro) + amountMicro
    if (nextBalance < 0) throw new Error('余额不足')
    d.prepare("UPDATE wallets SET balance_micro = ?, updated_at = datetime('now') WHERE user_id = ?").run(
      nextBalance,
      userId,
    )
    const info = d
      .prepare(
        `INSERT INTO ledger_entries
         (user_id, type, amount_micro, balance_after_micro, ref_type, ref_id, meta_json, client_type, trace_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        userId,
        type,
        amountMicro,
        nextBalance,
        refType,
        refId,
        JSON.stringify(meta),
        normalizeClientType(meta?.client_type),
        String(meta?.trace_id || ''),
      )
    return { id: info.lastInsertRowid, balance_after_micro: nextBalance }
  })
}

export function creditWallet(userId, credits, type, refType, refId, meta) {
  return appendLedger(userId, type, microFromCredits(credits), refType, refId, meta)
}

/**
 * 管理员余额对齐：将指定管理员账号的可用积分精确对齐至目标值，并记录一条清晰的余额同步流水。
 * 仅修改目标管理员的钱包与流水，不影响普通用户计费与扣费守卫。
 */
export function syncWalletBalanceToTarget(userId, targetAvailableMicro, refId, meta = {}) {
  const targetMicro = Math.max(0, Math.round(Number(targetAvailableMicro) || 0))
  return withBillingTxn((d) => {
    const w = reclaimStaleHold(d, userId, walletRow(userId))
    const prevBalanceMicro = Number(w.balance_micro || 0)
    const holdMicro = Math.max(0, Number(w.hold_micro || 0))
    const prevAvailableMicro = Math.max(0, prevBalanceMicro - holdMicro)
    const nextBalanceMicro = targetMicro + holdMicro
    const deltaMicro = nextBalanceMicro - prevBalanceMicro

    d.prepare("UPDATE wallets SET balance_micro = ?, updated_at = datetime('now') WHERE user_id = ?").run(
      nextBalanceMicro,
      userId,
    )

    const entryMeta = {
      ...meta,
      previous_balance_micro: prevBalanceMicro,
      previous_available_micro: prevAvailableMicro,
      target_available_micro: targetMicro,
      delta_micro: deltaMicro,
      previous_credits: creditsFromMicro(prevAvailableMicro),
      target_credits: creditsFromMicro(targetMicro),
      delta_credits: creditsFromMicro(deltaMicro),
    }

    const info = d
      .prepare(
        `INSERT INTO ledger_entries
         (user_id, type, amount_micro, balance_after_micro, ref_type, ref_id, meta_json, client_type, trace_id)
         VALUES (?, 'admin_channel_sync', ?, ?, 'channel_balance_sync', ?, ?, ?, ?)`,
      )
      .run(
        userId,
        deltaMicro,
        nextBalanceMicro,
        String(refId || `sync_${Date.now()}`),
        JSON.stringify(entryMeta),
        normalizeClientType(meta?.client_type),
        String(meta?.trace_id || ''),
      )

    return {
      ledger_id: Number(info.lastInsertRowid),
      previous_balance_micro: prevBalanceMicro,
      previous_available_micro: prevAvailableMicro,
      next_balance_micro: nextBalanceMicro,
      next_available_micro: targetMicro,
      delta_micro: deltaMicro,
      previous_credits: creditsFromMicro(prevAvailableMicro),
      target_credits: creditsFromMicro(targetMicro),
      delta_credits: creditsFromMicro(deltaMicro),
    }
  })
}

/**
 * 管理员手工调账：对指定账号（默认当前管理员）增加或减少积分，
 * 校验金额合法且扣减后余额不为负，并在 ledger_entries 写入一条清晰的调账流水。
 */
export function adjustWalletBalance(targetUserId, deltaCredits, opts = {}) {
  const uid = Number(targetUserId)
  if (!Number.isInteger(uid) || uid <= 0) {
    throw Object.assign(new Error('无效的目标用户 ID'), { status: 400, code: 'invalid_user_id' })
  }
  const numDelta = Number(deltaCredits)
  if (!Number.isFinite(numDelta) || numDelta === 0) {
    throw Object.assign(new Error('调账积分必须为非零数字'), { status: 400, code: 'invalid_amount' })
  }
  if (Math.abs(numDelta) > 1_000_000) {
    throw Object.assign(new Error('单次调账积分不能超过 1,000,000'), { status: 400, code: 'amount_too_large' })
  }
  const deltaMicro = microFromCredits(numDelta)
  if (deltaMicro === 0) {
    throw Object.assign(new Error('调账积分过小'), { status: 400, code: 'invalid_amount' })
  }

  const direction = deltaMicro > 0 ? 'increase' : 'decrease'
  const amountCredits = creditsFromMicro(Math.abs(deltaMicro))
  const reason = String(opts.reason || '').trim() || '管理员手工调账'
  const refId = String(opts.refId || `admin_adjust_${Date.now()}`)

  return withBillingTxn((d) => {
    const userRow = d.prepare('SELECT id, email FROM users WHERE id = ?').get(uid)
    if (!userRow) {
      throw Object.assign(new Error('目标用户不存在'), { status: 404, code: 'user_not_found' })
    }
    const w = reclaimStaleHold(d, uid, walletRow(uid))
    const prevBalanceMicro = Number(w.balance_micro || 0)
    const holdMicro = Math.max(0, Number(w.hold_micro || 0))
    const prevAvailableMicro = Math.max(0, prevBalanceMicro - holdMicro)
    const nextBalanceMicro = prevBalanceMicro + deltaMicro
    const nextAvailableMicro = nextBalanceMicro - holdMicro

    if (nextBalanceMicro < 0 || nextAvailableMicro < 0) {
      throw Object.assign(
        new Error(
          `扣减后可用余额不能为负（当前可用 ${creditsFromMicro(prevAvailableMicro)} 积分，尝试扣减 ${amountCredits} 积分）`,
        ),
        { status: 400, code: 'insufficient_balance_for_adjust' },
      )
    }

    d.prepare("UPDATE wallets SET balance_micro = ?, updated_at = datetime('now') WHERE user_id = ?").run(
      nextBalanceMicro,
      uid,
    )

    const entryMeta = {
      direction,
      amount_credits: amountCredits,
      delta_credits: creditsFromMicro(deltaMicro),
      previous_credits: creditsFromMicro(prevAvailableMicro),
      balance_after_credits: creditsFromMicro(nextAvailableMicro),
      reason,
      operator_email: String(opts.operatorEmail || ''),
      operator_user_id: Number(opts.operatorUserId || 0) || undefined,
      target_email: String(userRow.email || ''),
      client_type: normalizeClientType(opts.clientType),
    }

    const info = d
      .prepare(
        `INSERT INTO ledger_entries
         (user_id, type, amount_micro, balance_after_micro, ref_type, ref_id, meta_json, client_type, trace_id)
         VALUES (?, 'admin_adjust', ?, ?, 'admin_manual_adjust', ?, ?, ?, ?)`,
      )
      .run(
        uid,
        deltaMicro,
        nextBalanceMicro,
        refId,
        JSON.stringify(entryMeta),
        normalizeClientType(opts.clientType),
        String(opts.traceId || ''),
      )

    return {
      ledger_id: Number(info.lastInsertRowid),
      user_id: uid,
      direction,
      amount_credits: amountCredits,
      delta_credits: creditsFromMicro(deltaMicro),
      previous_credits: creditsFromMicro(prevAvailableMicro),
      balance_after_credits: creditsFromMicro(nextAvailableMicro),
      reason,
      wallet: getWalletSummary(uid),
    }
  })
}

/**
 * 原子幂等入账支付订单：在单一 IMMEDIATE 事务内更新 payment_orders 并增加钱包余额，
 * 避免异步回调与管理员主动对账并发导致重复入账。
 */
export function settlePaymentOrderPaid(tradeOrderId, payload = {}, opts = {}) {
  const idStr = String(tradeOrderId || '').trim()
  if (!idStr) throw new Error('缺少订单号')
  const openOrderId = String(
    opts.openOrderId || payload?.open_order_id || payload?.transaction_id || '',
  ).trim()

  return withBillingTxn((d) => {
    const order = d.prepare('SELECT * FROM payment_orders WHERE trade_order_id = ?').get(idStr)
    if (!order) throw Object.assign(new Error('订单不存在'), { status: 404, code: 'order_not_found' })
    if (order.status === 'paid') {
      return {
        settled: false,
        alreadyPaid: true,
        credits: creditsFromMicro(order.credits_micro),
        order,
      }
    }
    const upd = d
      .prepare(
        `UPDATE payment_orders
         SET status = 'paid',
             paid_at = COALESCE(paid_at, datetime('now')),
             xunhu_open_order_id = CASE WHEN ? != '' THEN ? ELSE xunhu_open_order_id END,
             notify_payload = ?
         WHERE id = ? AND status != 'paid'`,
      )
      .run(openOrderId, openOrderId, JSON.stringify(payload || {}), order.id)

    if (!upd.changes) {
      const fresh = d.prepare('SELECT * FROM payment_orders WHERE id = ?').get(order.id)
      return {
        settled: false,
        alreadyPaid: true,
        credits: creditsFromMicro(order.credits_micro),
        order: fresh || order,
      }
    }

    const w = walletRow(order.user_id)
    const addMicro = Math.max(0, Number(order.credits_micro || 0))
    const nextBalance = Number(w.balance_micro) + addMicro
    d.prepare("UPDATE wallets SET balance_micro = ?, updated_at = datetime('now') WHERE user_id = ?").run(
      nextBalance,
      order.user_id,
    )
    const meta = { pack_id: order.pack_id, ...(opts.meta || {}) }
    d.prepare(
      `INSERT INTO ledger_entries
       (user_id, type, amount_micro, balance_after_micro, ref_type, ref_id, meta_json, client_type, trace_id)
       VALUES (?, 'recharge', ?, ?, 'payment_order', ?, ?, 'web', '')`,
    ).run(order.user_id, addMicro, nextBalance, order.trade_order_id, JSON.stringify(meta))

    const fresh = d.prepare('SELECT * FROM payment_orders WHERE id = ?').get(order.id)
    return {
      settled: true,
      alreadyPaid: false,
      credits: creditsFromMicro(addMicro),
      balance_after_micro: nextBalance,
      order: fresh || { ...order, status: 'paid' },
    }
  })
}

/** 原子预扣：在事务内执行条件更新，防止并发超卖 */
export function holdCredits(userId, credits) {
  const micro = Math.max(0, microFromCredits(credits))
  return withBillingTxn((d) => {
    reclaimStaleHold(d, userId, walletRow(userId))
    const nowMs = Date.now()
    const info = d
      .prepare(
        `UPDATE wallets
         SET hold_micro = hold_micro + ?,
             hold_since_ms = CASE WHEN hold_micro > 0 AND hold_since_ms IS NOT NULL THEN hold_since_ms ELSE ? END,
             updated_at = datetime('now')
         WHERE user_id = ? AND balance_micro >= 0 AND (balance_micro - hold_micro) >= ?`,
      )
      .run(micro, nowMs, userId, micro)
    if (!info.changes) throw new Error('user_insufficient_credits')
    return { hold_micro: micro, hold_credits: credits }
  })
}

/** 失败自动冲正：全额退还预扣冻结余额 */
export function releaseHold(userId, credits, refundMeta = null) {
  const micro = Math.max(0, microFromCredits(credits))
  return withBillingTxn((d) => {
    const w = walletRow(userId)
    const hold = Math.max(0, Number(w.hold_micro) - micro)
    d.prepare("UPDATE wallets SET hold_micro = ?, hold_since_ms = ?, updated_at = datetime('now') WHERE user_id = ?").run(
      hold,
      hold > 0 ? (w.hold_since_ms ?? null) : null,
      userId,
    )
    if (refundMeta?.record_refund && refundMeta?.cap) {
      d.prepare(
        `INSERT INTO usage_events
         (user_id, cap, model, spec_key, qty, total_micro, upstream_cost_micro, platform_markup_micro, client_type, project_id, status, trace_id, meta_json)
         VALUES (?, ?, ?, ?, ?, 0, 0, 0, ?, ?, 'refunded', ?, ?)`,
      ).run(
        userId,
        String(refundMeta.cap),
        String(refundMeta.model || ''),
        String(refundMeta.spec_key || 'default'),
        Number(refundMeta.qty ?? 1),
        normalizeClientType(refundMeta.client_type),
        String(refundMeta.project_id || ''),
        String(refundMeta.trace_id || ''),
        JSON.stringify(refundMeta),
      )
    }
    return { released_micro: micro, hold_micro: hold }
  })
}

/** 从冻结中实扣：先减 hold 再减 balance，并拆分记录上游成本、平台毛利与用户实付 */
export function settleFromHold(userId, holdCreditsVal, actualCredits, usageMeta = {}) {
  const holdMicro = Math.max(0, microFromCredits(holdCreditsVal))
  const totalChargeMicro =
    usageMeta?.total_charge_micro !== undefined && usageMeta?.total_charge_micro !== null
      ? Math.max(0, Math.round(Number(usageMeta.total_charge_micro)))
      : Math.max(0, microFromCredits(actualCredits))

  const hasExplicitSplit =
    usageMeta?.upstream_cost_micro !== undefined ||
    usageMeta?.platform_markup_micro !== undefined ||
    usageMeta?.platform_margin_micro !== undefined

  const upstreamCostMicro = hasExplicitSplit
    ? Math.max(0, Math.round(Number(usageMeta.upstream_cost_micro ?? 0)))
    : totalChargeMicro
  const platformMarkupMicro = hasExplicitSplit
    ? Math.max(
        0,
        Math.round(
          Number(
            usageMeta.platform_markup_micro ??
              usageMeta.platform_margin_micro ??
              Math.max(0, totalChargeMicro - upstreamCostMicro),
          ),
        ),
      )
    : 0
  const finalTotalMicro = hasExplicitSplit ? upstreamCostMicro + platformMarkupMicro : totalChargeMicro
  const clientType = normalizeClientType(usageMeta?.client_type)
  const projectId = String(usageMeta?.project_id || '')
  const traceId = String(usageMeta?.trace_id || '')

  return withBillingTxn((d) => {
    // 幂等保护：相同 trace_id 不重复扣款
    if (traceId) {
      const dup = d
        .prepare("SELECT id, balance_after_micro, upstream_cost_micro, platform_markup_micro, total_charge_micro FROM ledger_entries WHERE user_id = ? AND type = 'usage' AND trace_id = ?")
        .get(userId, traceId)
      if (dup) {
        return {
          ledger_id: dup.id,
          balance_after_micro: Number(dup.balance_after_micro),
          upstream_cost_micro: Number(dup.upstream_cost_micro),
          platform_markup_micro: Number(dup.platform_markup_micro),
          total_charge_micro: Number(dup.total_charge_micro),
          idempotent: true,
        }
      }
    }

    const w = walletRow(userId)
    const newHold = Math.max(0, Number(w.hold_micro) - holdMicro)
    const newBalance = Number(w.balance_micro) - finalTotalMicro
    const allowOverdraft = usageMeta?.allowOverdraft !== false
    if (!allowOverdraft && (newBalance < 0 || newHold > newBalance)) {
      throw new Error('user_insufficient_credits')
    }
    const arrearsMicro = Math.max(0, -newBalance)
    const finalMeta =
      arrearsMicro > 0
        ? { ...usageMeta, overdraft: true, arrears_micro: arrearsMicro }
        : usageMeta
    d.prepare(
      "UPDATE wallets SET balance_micro = ?, hold_micro = ?, hold_since_ms = ?, updated_at = datetime('now') WHERE user_id = ?",
    ).run(newBalance, newHold, newHold > 0 ? (w.hold_since_ms ?? null) : null, userId)

    const entry = d
      .prepare(
        `INSERT INTO ledger_entries
         (user_id, type, amount_micro, balance_after_micro, ref_type, ref_id, meta_json, upstream_cost_micro, platform_markup_micro, total_charge_micro, client_type, trace_id)
         VALUES (?, 'usage', ?, ?, 'usage', ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        userId,
        -finalTotalMicro,
        newBalance,
        traceId,
        JSON.stringify(finalMeta),
        upstreamCostMicro,
        platformMarkupMicro,
        finalTotalMicro,
        clientType,
        traceId,
      )

    if (usageMeta.cap) {
      d.prepare(
        `INSERT INTO usage_events
         (user_id, cap, model, spec_key, qty, total_micro, upstream_cost_micro, platform_markup_micro, client_type, project_id, status, trace_id, meta_json)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'charged', ?, ?)`,
      ).run(
        userId,
        usageMeta.cap,
        usageMeta.model || '',
        usageMeta.spec_key || 'default',
        usageMeta.qty ?? 1,
        finalTotalMicro,
        upstreamCostMicro,
        platformMarkupMicro,
        clientType,
        projectId,
        traceId,
        JSON.stringify(finalMeta),
      )
    }

    return {
      ledger_id: entry.lastInsertRowid,
      balance_after_micro: newBalance,
      upstream_cost_micro: upstreamCostMicro,
      platform_markup_micro: platformMarkupMicro,
      total_charge_micro: finalTotalMicro,
      ...(arrearsMicro > 0 ? { overdraft: true, arrears_micro: arrearsMicro } : {}),
    }
  })
}

/** 登记异步计费任务（如视频生成拿到 upstream taskId 后落库，供 recover 补扣与防跨用户领片） */
export function recordAsyncBillingJob({
  upstreamTaskId,
  localJobId = '',
  userId,
  providerKind = '*',
  kind = 'video',
  pollEndpoint = '/v1/tasks/',
  model = '',
  seconds = 5,
  res = '480p',
  holdCreditsVal = 0,
  status = 'held',
  traceId = '',
  clientType = 'web',
  projectId = '',
  targetMeta = null,
  resultUrl = '',
  resultMeta = null,
  errorMessage = '',
}) {
  const tid = String(upstreamTaskId || '').trim()
  if (!tid || !userId) return null
  const d = getBillingDb()
  const holdMicro = Math.max(0, microFromCredits(holdCreditsVal))
  const targetMetaJson =
    targetMeta && typeof targetMeta === 'object' ? JSON.stringify(targetMeta) : String(targetMeta || '{}')
  const resultMetaJson =
    resultMeta && typeof resultMeta === 'object' ? JSON.stringify(resultMeta) : String(resultMeta || '{}')
  d.prepare(
    `INSERT INTO async_billing_jobs
     (upstream_task_id, local_job_id, user_id, provider_kind, kind, poll_endpoint, model, seconds, res, hold_micro, status, trace_id, client_type, project_id, target_meta_json, result_url, result_meta_json, error_message, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
     ON CONFLICT(upstream_task_id) DO UPDATE SET
       local_job_id = CASE WHEN excluded.local_job_id != '' THEN excluded.local_job_id ELSE async_billing_jobs.local_job_id END,
       kind = CASE WHEN excluded.kind != '' THEN excluded.kind ELSE async_billing_jobs.kind END,
       poll_endpoint = CASE WHEN excluded.poll_endpoint != '' THEN excluded.poll_endpoint ELSE async_billing_jobs.poll_endpoint END,
       target_meta_json = CASE WHEN excluded.target_meta_json != '{}' THEN excluded.target_meta_json ELSE async_billing_jobs.target_meta_json END,
       result_url = CASE WHEN excluded.result_url != '' THEN excluded.result_url ELSE async_billing_jobs.result_url END,
       result_meta_json = CASE WHEN excluded.result_meta_json != '{}' THEN excluded.result_meta_json ELSE async_billing_jobs.result_meta_json END,
       error_message = CASE WHEN excluded.error_message != '' THEN excluded.error_message ELSE async_billing_jobs.error_message END,
       status = excluded.status,
       updated_at = datetime('now')`,
  ).run(
    tid,
    String(localJobId || ''),
    Number(userId),
    String(providerKind || '*'),
    String(kind || 'video'),
    String(pollEndpoint || '/v1/tasks/'),
    String(model || ''),
    Number(seconds) || 5,
    String(res || '480p'),
    holdMicro,
    status === 'settled' || status === 'released' ? status : 'held',
    String(traceId || ''),
    normalizeClientType(clientType),
    String(projectId || ''),
    targetMetaJson,
    String(resultUrl || ''),
    resultMetaJson,
    String(errorMessage || ''),
  )
  return getAsyncBillingJob(tid)
}

function mapAsyncBillingJobRow(row) {
  if (!row) return null
  return {
    upstream_task_id: String(row.upstream_task_id),
    local_job_id: String(row.local_job_id || ''),
    user_id: Number(row.user_id),
    provider_kind: String(row.provider_kind || '*'),
    kind: String(row.kind || 'video'),
    poll_endpoint: String(row.poll_endpoint || '/v1/tasks/'),
    model: String(row.model || ''),
    seconds: Number(row.seconds) || 5,
    res: String(row.res || '480p'),
    hold_micro: Number(row.hold_micro || 0),
    hold_credits: creditsFromMicro(row.hold_micro || 0),
    status: String(row.status || 'held'),
    trace_id: String(row.trace_id || ''),
    client_type: String(row.client_type || 'web'),
    project_id: String(row.project_id || ''),
    target_meta: safeJson(row.target_meta_json),
    result_url: String(row.result_url || ''),
    result_meta: safeJson(row.result_meta_json),
    error_message: String(row.error_message || ''),
    created_at: String(row.created_at || ''),
    updated_at: String(row.updated_at || ''),
  }
}

export function getAsyncBillingJob(upstreamTaskId) {
  const tid = String(upstreamTaskId || '').trim()
  if (!tid) return null
  const row = getBillingDb()
    .prepare('SELECT * FROM async_billing_jobs WHERE upstream_task_id = ?')
    .get(tid)
  return mapAsyncBillingJobRow(row)
}

export function listPendingAsyncBillingJobs({ userId = null, includeAll = false, limit = 100 } = {}) {
  const d = getBillingDb()
  const lim = Math.min(500, Math.max(1, Number(limit) || 100))
  const rows =
    includeAll || !userId
      ? d
          .prepare("SELECT * FROM async_billing_jobs WHERE status = 'held' ORDER BY created_at DESC LIMIT ?")
          .all(lim)
      : d
          .prepare(
            "SELECT * FROM async_billing_jobs WHERE status = 'held' AND user_id = ? ORDER BY created_at DESC LIMIT ?",
          )
          .all(Number(userId), lim)
  return rows.map(mapAsyncBillingJobRow).filter(Boolean)
}

export function markAsyncBillingJobStatus(upstreamTaskId, status, extra = null) {
  const tid = String(upstreamTaskId || '').trim()
  if (!tid) return false
  if (!['held', 'settled', 'released'].includes(status)) return false
  const resultUrl = extra && typeof extra.resultUrl === 'string' ? extra.resultUrl : null
  const resultMetaJson =
    extra && extra.resultMeta && typeof extra.resultMeta === 'object' ? JSON.stringify(extra.resultMeta) : null
  const errorMessage = extra && typeof extra.errorMessage === 'string' ? extra.errorMessage : null
  const info = getBillingDb()
    .prepare(
      `UPDATE async_billing_jobs
       SET status = ?,
           result_url = COALESCE(?, result_url),
           result_meta_json = COALESCE(?, result_meta_json),
           error_message = COALESCE(?, error_message),
           updated_at = datetime('now')
       WHERE upstream_task_id = ?`,
    )
    .run(status, resultUrl, resultMetaJson, errorMessage, tid)
  return Number(info?.changes || 0) > 0
}

export function listLedger(userId, limit = 50, offset = 0, opts = {}) {
  const rawPk = String(opts?.providerKind ?? opts?.provider_kind ?? '').trim().toLowerCase()
  const filterPk = rawPk && rawPk !== 'all' ? rawPk : ''
  const d = getBillingDb()
  const sqlBase = `SELECT id, type, amount_micro, balance_after_micro, ref_type, ref_id, meta_json,
              upstream_cost_micro, platform_markup_micro, total_charge_micro, client_type, trace_id, created_at
       FROM ledger_entries WHERE user_id = ? ORDER BY id DESC`
  const rows = filterPk
    ? d.prepare(sqlBase).all(userId)
    : d.prepare(`${sqlBase} LIMIT ? OFFSET ?`).all(userId, limit, offset)

  const mapped = rows.map((r) => {
    const meta = safeJson(r.meta_json)
    const providerKind =
      r.type === 'usage'
        ? resolveUsageProviderKind(meta, meta?.model)
        : String(meta?.providerKind ?? meta?.provider_kind ?? '').trim().toLowerCase()
    return {
      ...r,
      providerKind,
      provider_kind: providerKind,
      amount_credits: creditsFromMicro(r.amount_micro),
      balance_after_credits: creditsFromMicro(r.balance_after_micro),
      upstream_cost: Number(r.upstream_cost_micro || 0) / CREDIT_MICRO,
      platform_margin: Number(r.platform_markup_micro || 0) / CREDIT_MICRO,
      total_charged: Number(r.total_charge_micro || 0) / CREDIT_MICRO,
      meta,
    }
  })

  if (!filterPk) return mapped
  return mapped.filter((item) => item.providerKind === filterPk).slice(offset, offset + limit)
}

/** 用户账单明细查询（含成本/毛利/实付/渠道，支持按渠道/项目/类型/模型/端/状态/时间筛选） */
export function queryUserBillingDetails(userId, filters = {}) {
  const d = getBillingDb()
  const where = ['user_id = ?']
  const params = [userId]

  const cap = String(filters.capability || filters.cap || '').trim()
  if (cap) {
    where.push('cap = ?')
    params.push(cap)
  }
  const model = String(filters.model || '').trim()
  if (model) {
    where.push('model = ?')
    params.push(model)
  }
  const clientType = String(filters.client_type || '').trim().toLowerCase()
  if (clientType === 'web' || clientType === 'desktop') {
    where.push('client_type = ?')
    params.push(clientType)
  }
  const projectId = String(filters.project_id || '').trim()
  if (projectId) {
    where.push('project_id = ?')
    params.push(projectId)
  }
  const status = String(filters.status || '').trim()
  if (status === 'charged' || status === 'refunded') {
    where.push('status = ?')
    params.push(status)
  }
  const from = String(filters.from || '').trim()
  if (from) {
    where.push('created_at >= ?')
    params.push(from)
  }
  const to = String(filters.to || '').trim()
  if (to) {
    where.push('created_at <= ?')
    params.push(to)
  }

  const rawProviderKind = String(filters.providerKind || filters.provider_kind || '').trim().toLowerCase()
  const providerKindFilter = rawProviderKind && rawProviderKind !== 'all' ? rawProviderKind : ''

  const whereSql = where.join(' AND ')
  const limit = Math.min(200, Math.max(1, Number(filters.limit) || 50))
  const offset = Math.max(0, Number(filters.offset) || 0)

  const mapRow = (r) => {
    const meta = safeJson(r.meta_json)
    const providerKind = resolveUsageProviderKind(meta, r.model)
    return {
      id: Number(r.id),
      providerKind,
      provider_kind: providerKind,
      capability: String(r.cap),
      cap: String(r.cap),
      model: String(r.model || ''),
      spec_key: String(r.spec_key || 'default'),
      qty: Number(r.qty ?? 1),
      upstream_cost_micro: Number(r.upstream_cost_micro || 0),
      platform_markup_micro: Number(r.platform_markup_micro || 0),
      total_charge_micro: Number(r.total_micro || 0),
      upstream_cost: Number(r.upstream_cost_micro || 0) / CREDIT_MICRO,
      platform_margin: Number(r.platform_markup_micro || 0) / CREDIT_MICRO,
      total_charged: Number(r.total_micro || 0) / CREDIT_MICRO,
      client_type: String(r.client_type || 'web'),
      project_id: String(r.project_id || ''),
      status: String(r.status || 'charged'),
      trace_id: String(r.trace_id || ''),
      meta,
      created_at: String(r.created_at),
    }
  }

  if (providerKindFilter) {
    const allRows = d
      .prepare(
        `SELECT id, user_id, cap, model, spec_key, qty, total_micro,
                upstream_cost_micro, platform_markup_micro, client_type, project_id, status, trace_id, meta_json, created_at
         FROM usage_events
         WHERE ${whereSql}
         ORDER BY id DESC`,
      )
      .all(...params)
    const filtered = allRows.map(mapRow).filter((item) => item.providerKind === providerKindFilter)
    let sumUp = 0
    let sumMargin = 0
    let sumTotal = 0
    for (const item of filtered) {
      sumUp += item.upstream_cost_micro
      sumMargin += item.platform_markup_micro
      sumTotal += item.total_charge_micro
    }
    return {
      items: filtered.slice(offset, offset + limit),
      summary: {
        total_count: filtered.length,
        upstream_cost_micro: sumUp,
        platform_markup_micro: sumMargin,
        total_charge_micro: sumTotal,
        upstream_cost: sumUp / CREDIT_MICRO,
        platform_margin: sumMargin / CREDIT_MICRO,
        total_charged: sumTotal / CREDIT_MICRO,
      },
    }
  }

  const rows = d
    .prepare(
      `SELECT id, user_id, cap, model, spec_key, qty, total_micro,
              upstream_cost_micro, platform_markup_micro, client_type, project_id, status, trace_id, meta_json, created_at
       FROM usage_events
       WHERE ${whereSql}
       ORDER BY id DESC LIMIT ? OFFSET ?`,
    )
    .all(...params, limit, offset)

  const agg = d
    .prepare(
      `SELECT COUNT(*) AS total_count,
              COALESCE(SUM(upstream_cost_micro), 0) AS upstream_cost_micro,
              COALESCE(SUM(platform_markup_micro), 0) AS platform_markup_micro,
              COALESCE(SUM(total_micro), 0) AS total_charge_micro
       FROM usage_events
       WHERE ${whereSql}`,
    )
    .get(...params)

  const items = rows.map(mapRow)

  const sumUp = Number(agg?.upstream_cost_micro || 0)
  const sumMargin = Number(agg?.platform_markup_micro || 0)
  const sumTotal = Number(agg?.total_charge_micro || 0)

  return {
    items,
    summary: {
      total_count: Number(agg?.total_count || 0),
      upstream_cost_micro: sumUp,
      platform_markup_micro: sumMargin,
      total_charge_micro: sumTotal,
      upstream_cost: sumUp / CREDIT_MICRO,
      platform_margin: sumMargin / CREDIT_MICRO,
      total_charged: sumTotal / CREDIT_MICRO,
    },
  }
}

function safeJson(s) {
  try {
    return JSON.parse(String(s || '{}'))
  } catch {
    return {}
  }
}
