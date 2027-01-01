import {
  getSessionFromRequest,
  parseAdminEmails,
  requireAdmin,
  resolveUserRole,
} from './auth.mjs'
import {
  CREDIT_MICRO,
  DEFAULT_RECHARGE_PACKS,
  TEST_RECHARGE_PACK,
  creditsFromMicro,
} from './constants.mjs'
import { getBillingDb } from './db.mjs'
import {
  listPriceRules,
  getPriceRuleById,
  createPriceRule,
  updatePriceRule,
  deletePriceRule,
  listPriceAuditLogs,
  simulatePrice,
  seedPriceCatalogIfEmpty,
  bulkUpdateMarkupRate,
  resetToRecommendedPricing,
} from './price-catalog.mjs'
import { syncApibPricingNow, getApibPricingSyncStatus } from './apib-pricing-sync.mjs'
import { syncAdminChannelBalance } from './channel-balance-sync.mjs'
import { getBillingSettings } from './settings.mjs'
import {
  adjustWalletBalance,
  queryUserBillingDetails,
  resolveUsageProviderKind,
  settlePaymentOrderPaid,
} from './wallet.mjs'
import { queryPayment, xunhuConfigured } from './xunhupay.mjs'

function json(res, status, body) {
  res.statusCode = status
  res.setHeader('Content-Type', 'application/json; charset=utf-8')
  res.end(JSON.stringify(body))
}

function requireSession(req) {
  const s = getSessionFromRequest(req)
  if (!s) {
    throw Object.assign(new Error('请先登录'), { status: 401, kind: 'auth', code: 'login_required' })
  }
  return s
}

function safeJson(raw) {
  try {
    return JSON.parse(String(raw || '{}'))
  } catch {
    return {}
  }
}

function roundMoney(v) {
  return Math.round((Number(v) || 0) * 100) / 100
}

function normalizeDateStart(raw) {
  const s = String(raw || '').trim()
  if (!s) return ''
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return `${s} 00:00:00`
  return s.replace('T', ' ').replace(/Z$/, '')
}

function normalizeDateEnd(raw) {
  const s = String(raw || '').trim()
  if (!s) return ''
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return `${s} 23:59:59`
  return s.replace('T', ' ').replace(/Z$/, '')
}

function parsePagination(searchParams) {
  const limit = Math.min(200, Math.max(1, Number(searchParams.get('limit')) || 50))
  const offset = Math.max(0, Number(searchParams.get('offset')) || 0)
  return { limit, offset }
}

function buildPackTitleMap() {
  const map = new Map()
  for (const p of [TEST_RECHARGE_PACK, ...DEFAULT_RECHARGE_PACKS]) {
    if (p?.id) map.set(p.id, String(p.title || p.id))
  }
  try {
    const packs = getBillingSettings()?.recharge_packs || []
    for (const p of packs) {
      if (p?.id) map.set(p.id, String(p.title || p.id))
    }
  } catch {
    /* ignore */
  }
  return map
}

function formatAdminOrder(row, packTitles = buildPackTitleMap()) {
  const packId = String(row.pack_id || '')
  const packTitle = packTitles.get(packId) || packId
  const creditsMicro = Number(row.credits_micro || 0)
  const amountCny = roundMoney(row.amount_cny)
  return {
    id: Number(row.id),
    userId: Number(row.user_id),
    user_id: Number(row.user_id),
    email: String(row.email || ''),
    tradeOrderId: String(row.trade_order_id || ''),
    trade_order_id: String(row.trade_order_id || ''),
    xunhuOpenOrderId: String(row.xunhu_open_order_id || ''),
    xunhu_open_order_id: String(row.xunhu_open_order_id || ''),
    providerOrderId: String(row.xunhu_open_order_id || ''),
    openOrderId: String(row.xunhu_open_order_id || ''),
    channel: '虎皮椒',
    packId,
    pack_id: packId,
    packTitle,
    pack_title: packTitle,
    amountCny,
    amount_cny: amountCny,
    credits: creditsFromMicro(creditsMicro),
    credits_micro: creditsMicro,
    status: String(row.status || 'pending'),
    createdAt: String(row.created_at || ''),
    created_at: String(row.created_at || ''),
    paidAt: row.paid_at ? String(row.paid_at) : null,
    paid_at: row.paid_at ? String(row.paid_at) : null,
  }
}

/** 全平台消费账单查询（管理员） */
export function queryAdminUsage(filters = {}) {
  const d = getBillingDb()
  const where = []
  const params = []

  const rawUserId = String(filters.userId || filters.user_id || '').trim()
  if (rawUserId && /^\d+$/.test(rawUserId)) {
    where.push('e.user_id = ?')
    params.push(Number(rawUserId))
  }

  const email = String(filters.email || '').trim().toLowerCase()
  if (email) {
    where.push('LOWER(COALESCE(u.email, \'\')) LIKE ?')
    params.push(`%${email}%`)
  }

  const keyword = String(filters.keyword || '').trim().toLowerCase()
  if (keyword) {
    where.push(
      '(LOWER(COALESCE(u.email, \'\')) LIKE ? OR LOWER(COALESCE(e.model, \'\')) LIKE ? OR LOWER(COALESCE(e.trace_id, \'\')) LIKE ?)',
    )
    const pat = `%${keyword}%`
    params.push(pat, pat, pat)
  }

  const modelKey = String(filters.modelKey || filters.model_key || filters.model || '').trim().toLowerCase()
  if (modelKey) {
    where.push('LOWER(COALESCE(e.model, \'\')) LIKE ?')
    params.push(`%${modelKey}%`)
  }

  const cap = String(filters.capability || filters.type || filters.cap || '').trim().toLowerCase()
  if (cap) {
    where.push('LOWER(e.cap) = ?')
    params.push(cap)
  }

  const status = String(filters.status || '').trim().toLowerCase()
  if (status) {
    where.push('LOWER(e.status) = ?')
    params.push(status)
  }

  const clientType = String(filters.clientType || filters.client_type || '').trim().toLowerCase()
  if (clientType === 'web' || clientType === 'desktop') {
    where.push('e.client_type = ?')
    params.push(clientType)
  }

  const startDate = normalizeDateStart(filters.startDate || filters.start_date || filters.from)
  if (startDate) {
    where.push('e.created_at >= ?')
    params.push(startDate)
  }

  const endDate = normalizeDateEnd(filters.endDate || filters.end_date || filters.to)
  if (endDate) {
    where.push('e.created_at <= ?')
    params.push(endDate)
  }

  const rawProviderKind = String(filters.providerKind || filters.provider_kind || '').trim().toLowerCase()
  const providerKindFilter = rawProviderKind && rawProviderKind !== 'all' ? rawProviderKind : ''

  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : ''
  const limit = Math.min(200, Math.max(1, Number(filters.limit) || 50))
  const offset = Math.max(0, Number(filters.offset) || 0)

  const mapRow = (r) => {
    const totalMicro = Number(r.total_micro || 0)
    const upstreamMicro = Number(r.upstream_cost_micro || 0)
    const marginMicro = Number(r.platform_markup_micro || 0)
    const meta = safeJson(r.meta_json)
    const providerKind = resolveUsageProviderKind(meta, r.model)
    return {
      id: Number(r.id),
      userId: Number(r.user_id),
      user_id: Number(r.user_id),
      email: String(r.email || ''),
      providerKind,
      provider_kind: providerKind,
      capability: String(r.cap || ''),
      cap: String(r.cap || ''),
      modelKey: String(r.model || ''),
      model: String(r.model || ''),
      specKey: String(r.spec_key || 'default'),
      spec_key: String(r.spec_key || 'default'),
      qty: Number(r.qty ?? 1),
      totalCharged: totalMicro / CREDIT_MICRO,
      total_charged: totalMicro / CREDIT_MICRO,
      total_charge_micro: totalMicro,
      upstreamCost: upstreamMicro / CREDIT_MICRO,
      upstream_cost: upstreamMicro / CREDIT_MICRO,
      upstream_cost_micro: upstreamMicro,
      platformMargin: marginMicro / CREDIT_MICRO,
      platform_margin: marginMicro / CREDIT_MICRO,
      platform_markup_micro: marginMicro,
      clientType: String(r.client_type || 'web'),
      client_type: String(r.client_type || 'web'),
      projectId: String(r.project_id || ''),
      project_id: String(r.project_id || ''),
      status: String(r.status || 'charged'),
      traceId: String(r.trace_id || ''),
      trace_id: String(r.trace_id || ''),
      meta,
      createdAt: String(r.created_at || ''),
      created_at: String(r.created_at || ''),
    }
  }

  let items
  let totalCount = 0
  let chargedCount = 0
  let refundedCount = 0
  let totalChargeMicro = 0
  let upstreamMicro = 0
  let marginMicro = 0

  if (providerKindFilter) {
    const allRows = d
      .prepare(
        `SELECT e.id, e.user_id, u.email, e.cap, e.model, e.spec_key, e.qty, e.total_micro,
                e.upstream_cost_micro, e.platform_markup_micro, e.client_type, e.project_id,
                e.status, e.trace_id, e.meta_json, e.created_at
         FROM usage_events e
         LEFT JOIN users u ON u.id = e.user_id
         ${whereSql}
         ORDER BY e.id DESC`,
      )
      .all(...params)
    const filtered = allRows.map(mapRow).filter((item) => item.providerKind === providerKindFilter)
    totalCount = filtered.length
    for (const item of filtered) {
      if (item.status === 'charged') chargedCount += 1
      else if (item.status === 'refunded') refundedCount += 1
      totalChargeMicro += item.total_charge_micro
      upstreamMicro += item.upstream_cost_micro
      marginMicro += item.platform_markup_micro
    }
    items = filtered.slice(offset, offset + limit)
  } else {
    const rows = d
      .prepare(
        `SELECT e.id, e.user_id, u.email, e.cap, e.model, e.spec_key, e.qty, e.total_micro,
                e.upstream_cost_micro, e.platform_markup_micro, e.client_type, e.project_id,
                e.status, e.trace_id, e.meta_json, e.created_at
         FROM usage_events e
         LEFT JOIN users u ON u.id = e.user_id
         ${whereSql}
         ORDER BY e.id DESC
         LIMIT ? OFFSET ?`,
      )
      .all(...params, limit, offset)

    const agg = d
      .prepare(
        `SELECT COUNT(*) AS total_count,
                COALESCE(SUM(CASE WHEN e.status = 'charged' THEN 1 ELSE 0 END), 0) AS charged_count,
                COALESCE(SUM(CASE WHEN e.status = 'refunded' THEN 1 ELSE 0 END), 0) AS refunded_count,
                COALESCE(SUM(e.total_micro), 0) AS total_charge_micro,
                COALESCE(SUM(e.upstream_cost_micro), 0) AS upstream_cost_micro,
                COALESCE(SUM(e.platform_markup_micro), 0) AS platform_markup_micro
         FROM usage_events e
         LEFT JOIN users u ON u.id = e.user_id
         ${whereSql}`,
      )
      .get(...params)

    items = rows.map(mapRow)
    totalCount = Number(agg?.total_count || 0)
    chargedCount = Number(agg?.charged_count || 0)
    refundedCount = Number(agg?.refunded_count || 0)
    totalChargeMicro = Number(agg?.total_charge_micro || 0)
    upstreamMicro = Number(agg?.upstream_cost_micro || 0)
    marginMicro = Number(agg?.platform_markup_micro || 0)
  }

  return {
    total: totalCount,
    summary: {
      totalCount,
      total_count: totalCount,
      totalCalls: totalCount,
      chargedCount,
      charged_count: chargedCount,
      refundedCount,
      refunded_count: refundedCount,
      totalChargedCredits: totalChargeMicro / CREDIT_MICRO,
      total_charged: totalChargeMicro / CREDIT_MICRO,
      total_charge_micro: totalChargeMicro,
      totalRevenueMicro: totalChargeMicro,
      totalUpstreamCostCredits: upstreamMicro / CREDIT_MICRO,
      upstream_cost: upstreamMicro / CREDIT_MICRO,
      upstream_cost_micro: upstreamMicro,
      totalCostMicro: upstreamMicro,
      totalMarginCredits: marginMicro / CREDIT_MICRO,
      platform_margin: marginMicro / CREDIT_MICRO,
      platform_markup_micro: marginMicro,
      totalProfitMicro: marginMicro,
    },
    items,
    pagination: { total: totalCount, limit, offset },
  }
}

/** 全平台支付充值订单查询（管理员） */
export function queryAdminOrders(filters = {}) {
  const d = getBillingDb()
  const where = []
  const params = []

  const rawUserId = String(filters.userId || filters.user_id || '').trim()
  if (rawUserId && /^\d+$/.test(rawUserId)) {
    where.push('o.user_id = ?')
    params.push(Number(rawUserId))
  }

  const status = String(filters.status || '').trim().toLowerCase()
  if (status) {
    where.push('LOWER(o.status) = ?')
    params.push(status)
  }

  const email = String(filters.email || '').trim().toLowerCase()
  if (email) {
    where.push('LOWER(COALESCE(u.email, \'\')) LIKE ?')
    params.push(`%${email}%`)
  }

  const keyword = String(filters.keyword || '').trim().toLowerCase()
  if (keyword) {
    where.push(
      '(LOWER(COALESCE(u.email, \'\')) LIKE ? OR LOWER(o.trade_order_id) LIKE ? OR LOWER(COALESCE(o.xunhu_open_order_id, \'\')) LIKE ? OR LOWER(o.pack_id) LIKE ?)',
    )
    const pat = `%${keyword}%`
    params.push(pat, pat, pat, pat)
  }

  const startDate = normalizeDateStart(filters.startDate || filters.start_date || filters.from)
  if (startDate) {
    where.push('o.created_at >= ?')
    params.push(startDate)
  }

  const endDate = normalizeDateEnd(filters.endDate || filters.end_date || filters.to)
  if (endDate) {
    where.push('o.created_at <= ?')
    params.push(endDate)
  }

  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : ''
  const limit = Math.min(200, Math.max(1, Number(filters.limit) || 50))
  const offset = Math.max(0, Number(filters.offset) || 0)

  const rows = d
    .prepare(
      `SELECT o.*, u.email
       FROM payment_orders o
       LEFT JOIN users u ON u.id = o.user_id
       ${whereSql}
       ORDER BY o.id DESC
       LIMIT ? OFFSET ?`,
    )
    .all(...params, limit, offset)

  const agg = d
    .prepare(
      `SELECT COUNT(*) AS total_count,
              COALESCE(SUM(CASE WHEN o.status = 'paid' THEN 1 ELSE 0 END), 0) AS paid_count,
              COALESCE(SUM(CASE WHEN o.status = 'pending' THEN 1 ELSE 0 END), 0) AS pending_count,
              COALESCE(SUM(CASE WHEN o.status = 'closed' THEN 1 ELSE 0 END), 0) AS closed_count,
              COALESCE(SUM(CASE WHEN o.status NOT IN ('paid', 'pending', 'closed') THEN 1 ELSE 0 END), 0) AS failed_count,
              COALESCE(SUM(CASE WHEN o.status = 'paid' THEN o.amount_cny ELSE 0 END), 0) AS total_paid_cny,
              COALESCE(SUM(CASE WHEN o.status = 'paid' THEN o.credits_micro ELSE 0 END), 0) AS total_paid_credits_micro
       FROM payment_orders o
       LEFT JOIN users u ON u.id = o.user_id
       ${whereSql}`,
    )
    .get(...params)

  const packTitles = buildPackTitleMap()
  const items = rows.map((r) => formatAdminOrder(r, packTitles))

  const totalCount = Number(agg?.total_count || 0)
  const paidCount = Number(agg?.paid_count || 0)
  const pendingCount = Number(agg?.pending_count || 0)
  const closedCount = Number(agg?.closed_count || 0)
  const failedCount = Number(agg?.failed_count || 0)
  const totalPaidAmountCny = roundMoney(agg?.total_paid_cny)
  const totalPaidMicro = Math.round(totalPaidAmountCny * CREDIT_MICRO)
  const totalPaidCredits = creditsFromMicro(agg?.total_paid_credits_micro || 0)

  return {
    total: totalCount,
    summary: {
      totalCount,
      total_count: totalCount,
      paidCount,
      paid_count: paidCount,
      pendingCount,
      pending_count: pendingCount,
      closedCount,
      closed_count: closedCount,
      failedCount,
      failed_count: failedCount,
      totalPaidAmountCny,
      total_paid_amount_cny: totalPaidAmountCny,
      totalPaidCny: totalPaidAmountCny,
      totalPaidMicro,
      totalPaidCredits,
      total_paid_credits: totalPaidCredits,
    },
    items,
    pagination: { total: totalCount, limit, offset },
  }
}

/** 管理员主动查单对账单个支付订单 */
export async function reconcileAdminOrder(orderIdOrTradeId, operatorUserId = '') {
  const key = String(orderIdOrTradeId || '').trim()
  if (!key) {
    throw Object.assign(new Error('缺少订单标识'), { status: 400, code: 'invalid_order_id' })
  }
  const d = getBillingDb()
  let row = d
    .prepare(
      `SELECT o.*, u.email
       FROM payment_orders o
       LEFT JOIN users u ON u.id = o.user_id
       WHERE o.trade_order_id = ?`,
    )
    .get(key)
  if (!row && /^\d+$/.test(key)) {
    row = d
      .prepare(
        `SELECT o.*, u.email
         FROM payment_orders o
         LEFT JOIN users u ON u.id = o.user_id
         WHERE o.id = ?`,
      )
      .get(Number(key))
  }
  if (!row) {
    throw Object.assign(new Error('订单不存在'), { status: 404, code: 'order_not_found' })
  }

  if (row.status === 'paid') {
    const formatted = formatAdminOrder(row)
    return {
      orderId: String(formatted.id),
      status: formatted.status,
      message: '订单已是已支付状态，无需重复入账',
      reconciled: false,
      alreadyPaid: true,
      credited: false,
      upstreamStatus: 'OD',
      upstreamData: {},
      order: formatted,
    }
  }

  if (!xunhuConfigured()) {
    throw Object.assign(new Error('虎皮椒未配置：请设置 XUNHUPAY_APPID 与 XUNHUPAY_SECRET'), {
      status: 503,
      kind: 'config',
      code: 'xunhupay_not_configured',
    })
  }

  let up
  try {
    up = await queryPayment(row.trade_order_id)
  } catch (e) {
    throw Object.assign(new Error(`向虎皮椒查单失败：${e?.message || String(e)}`), {
      status: 502,
      kind: 'upstream',
      code: 'reconcile_failed',
    })
  }

  let reconciled = false
  let alreadyPaid = false
  let credited = false

  if (up.paid) {
    const settled = settlePaymentOrderPaid(
      row.trade_order_id,
      { source: 'admin_reconcile', operator_user_id: String(operatorUserId || ''), ...(up.data || {}) },
      {
        openOrderId: String(up.data?.open_order_id || up.data?.transaction_id || ''),
        meta: { source: 'admin_reconcile', operator_user_id: String(operatorUserId || '') },
      },
    )
    reconciled = settled.settled
    alreadyPaid = settled.alreadyPaid
    credited = settled.settled
  } else if (up.status === 'CD' && row.status === 'pending') {
    d.prepare("UPDATE payment_orders SET status = 'closed', notify_payload = ? WHERE id = ? AND status = 'pending'").run(
      JSON.stringify({ source: 'admin_reconcile', ...(up.data || {}) }),
      row.id,
    )
    reconciled = true
  }

  const fresh = d
    .prepare(
      `SELECT o.*, u.email
       FROM payment_orders o
       LEFT JOIN users u ON u.id = o.user_id
       WHERE o.id = ?`,
    )
    .get(row.id)

  const formatted = formatAdminOrder(fresh || row)
  const message = credited
    ? '已核验支付成功并完成幂等补账'
    : up.status === 'CD'
      ? '上游订单已取消，本地状态已更新为已关闭'
      : `查单完成，当前上游状态：${up.status || '未知'}`

  return {
    orderId: String(formatted.id),
    status: formatted.status,
    message,
    reconciled,
    alreadyPaid,
    credited,
    upstreamStatus: String(up.status || ''),
    upstreamData: up.data || {},
    order: formatted,
  }
}

/** 全平台会员与余额概览查询（管理员） */
export function queryAdminUsers(filters = {}) {
  const d = getBillingDb()
  const adminEmails = parseAdminEmails()
  const adminCondSql = adminEmails.length
    ? `(LOWER(COALESCE(u.role, 'member')) = 'admin' OR LOWER(u.email) IN (${adminEmails.map(() => '?').join(', ')}))`
    : `(LOWER(COALESCE(u.role, 'member')) = 'admin')`

  const where = []
  const whereParams = []

  const keyword = String(filters.keyword || filters.email || '').trim().toLowerCase()
  if (keyword) {
    where.push('(LOWER(u.email) LIKE ? OR CAST(u.id AS TEXT) = ?)')
    whereParams.push(`%${keyword}%`, keyword)
  }

  const roleFilter = String(filters.role || '').trim().toLowerCase()
  if (roleFilter === 'admin') {
    where.push(adminCondSql)
    whereParams.push(...adminEmails)
  } else if (roleFilter === 'member') {
    where.push(`NOT ${adminCondSql}`)
    whereParams.push(...adminEmails)
  }

  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : ''
  const limit = Math.min(200, Math.max(1, Number(filters.limit) || 50))
  const offset = Math.max(0, Number(filters.offset) || 0)

  const baseJoins = `
    FROM users u
    LEFT JOIN wallets w ON w.user_id = u.id
    LEFT JOIN (
      SELECT user_id, COALESCE(SUM(amount_micro), 0) AS recharged_micro
      FROM ledger_entries
      WHERE type = 'recharge'
      GROUP BY user_id
    ) lr ON lr.user_id = u.id
    LEFT JOIN (
      SELECT user_id, COALESCE(SUM(amount_cny), 0) AS paid_cny, COUNT(*) AS paid_orders
      FROM payment_orders
      WHERE status = 'paid'
      GROUP BY user_id
    ) po ON po.user_id = u.id
    LEFT JOIN (
      SELECT user_id, COALESCE(SUM(total_micro), 0) AS consumed_micro, COUNT(*) AS usage_count
      FROM usage_events
      WHERE status = 'charged'
      GROUP BY user_id
    ) ue ON ue.user_id = u.id
  `

  const rows = d
    .prepare(
      `SELECT u.id, u.email, u.role, u.email_verified_at, u.disabled, u.created_at,
              COALESCE(w.balance_micro, 0) AS balance_micro,
              COALESCE(w.hold_micro, 0) AS hold_micro,
              COALESCE(lr.recharged_micro, 0) AS recharged_micro,
              COALESCE(po.paid_cny, 0) AS paid_cny,
              COALESCE(po.paid_orders, 0) AS paid_orders,
              COALESCE(ue.consumed_micro, 0) AS consumed_micro,
              COALESCE(ue.usage_count, 0) AS usage_count
       ${baseJoins}
       ${whereSql}
       ORDER BY u.id DESC
       LIMIT ? OFFSET ?`,
    )
    .all(...whereParams, limit, offset)

  const agg = d
    .prepare(
      `SELECT COUNT(*) AS total_users,
              COALESCE(SUM(CASE WHEN ${adminCondSql} THEN 1 ELSE 0 END), 0) AS admin_count,
              COALESCE(SUM(CASE WHEN u.email_verified_at IS NOT NULL THEN 1 ELSE 0 END), 0) AS verified_count,
              COALESCE(SUM(COALESCE(w.balance_micro, 0)), 0) AS total_balance_micro,
              COALESCE(SUM(COALESCE(lr.recharged_micro, 0)), 0) AS total_recharged_micro,
              COALESCE(SUM(COALESCE(po.paid_cny, 0)), 0) AS total_recharged_cny,
              COALESCE(SUM(COALESCE(ue.consumed_micro, 0)), 0) AS total_consumed_micro
       ${baseJoins}
       ${whereSql}`,
    )
    .get(...adminEmails, ...whereParams)

  const items = rows.map((r) => {
    const dbRole = String(r.role || '').trim().toLowerCase() === 'admin' ? 'admin' : 'member'
    const role = resolveUserRole({ email: r.email, role: dbRole })
    const isAdmin = role === 'admin'
    const balanceMicro = Number(r.balance_micro || 0)
    const holdMicro = Number(r.hold_micro || 0)
    const availableMicro = Math.max(0, balanceMicro - holdMicro)
    const rechargedMicro = Number(r.recharged_micro || 0)
    const consumedMicro = Number(r.consumed_micro || 0)
    const totalRechargedCny = roundMoney(r.paid_cny)
    const emailVerified = Boolean(r.email_verified_at)
    return {
      id: Number(r.id),
      email: String(r.email || ''),
      role,
      dbRole,
      isAdmin,
      is_admin: isAdmin,
      emailVerified,
      email_verified: emailVerified,
      disabled: Boolean(r.disabled),
      credits: creditsFromMicro(balanceMicro),
      availableCredits: creditsFromMicro(availableMicro),
      available_credits: creditsFromMicro(availableMicro),
      holdCredits: creditsFromMicro(holdMicro),
      hold_credits: creditsFromMicro(holdMicro),
      balanceMicro: balanceMicro,
      balance_micro: balanceMicro,
      heldMicro: holdMicro,
      hold_micro: holdMicro,
      totalRechargedMicro: rechargedMicro,
      totalRechargedCredits: creditsFromMicro(rechargedMicro),
      total_recharged_credits: creditsFromMicro(rechargedMicro),
      totalRechargedCny,
      total_recharged_cny: totalRechargedCny,
      paidOrders: Number(r.paid_orders || 0),
      totalSpentMicro: consumedMicro,
      totalConsumedCredits: creditsFromMicro(consumedMicro),
      total_consumed_credits: creditsFromMicro(consumedMicro),
      usageCount: Number(r.usage_count || 0),
      createdAt: String(r.created_at || ''),
      created_at: String(r.created_at || ''),
    }
  })

  const totalUsers = Number(agg?.total_users || 0)
  const adminCount = Number(agg?.admin_count || 0)
  const memberCount = Math.max(0, totalUsers - adminCount)
  const verifiedCount = Number(agg?.verified_count || 0)
  const totalBalanceMicro = Number(agg?.total_balance_micro || 0)
  const totalRechargedMicro = Number(agg?.total_recharged_micro || 0)
  const totalSpentMicro = Number(agg?.total_consumed_micro || 0)
  const totalBalanceCredits = creditsFromMicro(totalBalanceMicro)
  const totalRechargedCredits = creditsFromMicro(totalRechargedMicro)
  const totalRechargedCny = roundMoney(agg?.total_recharged_cny || 0)
  const totalConsumedCredits = creditsFromMicro(totalSpentMicro)

  return {
    total: totalUsers,
    summary: {
      totalUsers,
      total_users: totalUsers,
      adminCount,
      admin_count: adminCount,
      memberCount,
      member_count: memberCount,
      verifiedCount,
      verified_count: verifiedCount,
      totalBalanceMicro,
      totalBalanceCredits,
      total_balance_credits: totalBalanceCredits,
      totalRechargedMicro,
      totalRechargedCredits,
      total_recharged_credits: totalRechargedCredits,
      totalRechargedCny,
      total_recharged_cny: totalRechargedCny,
      totalSpentMicro,
      totalConsumedCredits,
      total_consumed_credits: totalConsumedCredits,
    },
    items,
    pagination: { total: totalUsers, limit, offset },
  }
}

/**
 * 管理员费率管理、全平台账单/订单/用户查询 + 用户个人账单明细 HTTP 路由处理函数。
 *
 * 覆盖端点：
 * - GET    /api/billing/admin/prices                  （按 capability/model_key/enabled/keyword 筛选）
 * - POST   /api/billing/admin/prices                  （新增规则 + 自动写审计日志 + 热生效）
 * - PATCH  /api/billing/admin/prices/:id              （编辑/启停规则 + 审计日志 + 热生效）
 * - PUT    /api/billing/admin/prices/:id              （同 PATCH，兼容 REST PUT）
 * - DELETE /api/billing/admin/prices/:id              （删除/停用规则 + 审计日志 + 热生效）
 * - POST   /api/billing/admin/prices/simulate         （实时试算：返回上游成本、平台毛利、用户实付）
 * - POST   /api/billing/admin/prices/preview          （同 simulate，兼容架构文档路径）
 * - GET    /api/billing/admin/prices/audit            （调价审计日志查询）
 * - POST   /api/billing/admin/pricing/bulk-markup     （全局/按能力一键批量调整加价倍率 + 审计日志 + 热生效）
 * - POST   /api/billing/admin/pricing/reset-recommended（一键恢复推荐 1.20x 模板含 Seedance 2.5 与 +25% 兜底）
 * - GET    /api/billing/admin/usage                   （全平台消费账单汇总与明细分页）
 * - GET    /api/billing/admin/orders                  （全平台支付订单汇总与明细分页）
 * - POST   /api/billing/admin/orders/:id/reconcile    （向虎皮椒主动查单对账并幂等补账）
 * - GET    /api/billing/admin/users                   （全平台会员列表与余额/充值/消费概览）
 * - GET    /api/billing/details                       （用户个人账单明细查询）
 */
export async function handleBillingAdminHttp(req, res, url, readJson) {
  const pathname = String(url || '').split('?')[0]
  const isAdminRoute = pathname === '/api/billing/admin' || pathname.startsWith('/api/billing/admin/')
  const isUserDetailsRoute = pathname === '/api/billing/details'
  if (!isAdminRoute && !isUserDetailsRoute) return false

  try {
    seedPriceCatalogIfEmpty()

    // ---------- 用户账单明细查询（本人） ----------
    if (isUserDetailsRoute && req.method === 'GET') {
      const s = requireSession(req)
      const q = new URL(req.url || pathname, 'http://x')
      const out = queryUserBillingDetails(s.userId, {
        providerKind: q.searchParams.get('providerKind') || q.searchParams.get('provider_kind') || '',
        capability: q.searchParams.get('capability') || q.searchParams.get('cap') || '',
        model: q.searchParams.get('model') || '',
        client_type: q.searchParams.get('client_type') || '',
        project_id: q.searchParams.get('project_id') || '',
        status: q.searchParams.get('status') || '',
        from: q.searchParams.get('from') || '',
        to: q.searchParams.get('to') || '',
        limit: q.searchParams.get('limit') || 50,
        offset: q.searchParams.get('offset') || 0,
      })
      json(res, 200, { ok: true, ...out })
      return true
    }

    // ---------- 以下全部为管理员接口，统一强制 requireAdmin ----------
    const admin = requireAdmin(req, res)
    if (!admin) return true

    // --- 全平台消费账单 ---
    if (pathname === '/api/billing/admin/usage' && req.method === 'GET') {
      const q = new URL(req.url || pathname, 'http://x')
      const sp = q.searchParams
      const { limit, offset } = parsePagination(sp)
      const out = queryAdminUsage({
        userId: sp.get('userId') || sp.get('user_id') || '',
        email: sp.get('email') || '',
        keyword: sp.get('keyword') || '',
        providerKind: sp.get('providerKind') || sp.get('provider_kind') || '',
        modelKey: sp.get('modelKey') || sp.get('model_key') || sp.get('model') || '',
        capability: sp.get('capability') || sp.get('type') || sp.get('cap') || '',
        status: sp.get('status') || '',
        clientType: sp.get('clientType') || sp.get('client_type') || '',
        startDate: sp.get('startDate') || sp.get('start_date') || sp.get('from') || '',
        endDate: sp.get('endDate') || sp.get('end_date') || sp.get('to') || '',
        limit,
        offset,
      })
      json(res, 200, { ok: true, ...out })
      return true
    }

    // --- 全平台支付充值订单 ---
    if (pathname === '/api/billing/admin/orders' && req.method === 'GET') {
      const q = new URL(req.url || pathname, 'http://x')
      const sp = q.searchParams
      const { limit, offset } = parsePagination(sp)
      const out = queryAdminOrders({
        userId: sp.get('userId') || sp.get('user_id') || '',
        status: sp.get('status') || '',
        email: sp.get('email') || '',
        keyword: sp.get('keyword') || '',
        startDate: sp.get('startDate') || sp.get('start_date') || sp.get('from') || '',
        endDate: sp.get('endDate') || sp.get('end_date') || sp.get('to') || '',
        limit,
        offset,
      })
      json(res, 200, { ok: true, ...out })
      return true
    }

    // --- 主动向虎皮椒查单对账并幂等入账 ---
    const reconcileMatch = pathname.match(/^\/api\/billing\/admin\/orders\/([^/]+)\/reconcile$/)
    if (reconcileMatch && req.method === 'POST') {
      const orderId = decodeURIComponent(reconcileMatch[1])
      const result = await reconcileAdminOrder(orderId, String(admin.userId))
      json(res, 200, { ok: true, ...result })
      return true
    }

    // --- 全平台会员列表与余额概览 ---
    if (pathname === '/api/billing/admin/users' && req.method === 'GET') {
      const q = new URL(req.url || pathname, 'http://x')
      const sp = q.searchParams
      const { limit, offset } = parsePagination(sp)
      const out = queryAdminUsers({
        keyword: sp.get('keyword') || '',
        email: sp.get('email') || '',
        role: sp.get('role') || '',
        limit,
        offset,
      })
      json(res, 200, { ok: true, ...out })
      return true
    }

    // --- 全局一键批量调价 & 一键恢复推荐模板 ---
    if (
      (pathname === '/api/billing/admin/pricing/bulk-markup' ||
        pathname === '/api/billing/admin/prices/bulk-markup') &&
      req.method === 'POST'
    ) {
      const body = (await readJson(req)) || {}
      const result = bulkUpdateMarkupRate({
        multiplier: body.multiplier,
        markupRate: body.markupRate ?? body.markup_rate,
        capability: body.capability || '',
        providerKind: body.providerKind ?? body.provider_kind ?? '',
        operatorEmail: String(admin.email || admin.userId || 'admin'),
        reason: body.reason || '',
      })
      json(res, 200, { ok: true, ...result })
      return true
    }

    if (
      (pathname === '/api/billing/admin/pricing/reset-recommended' ||
        pathname === '/api/billing/admin/prices/reset-recommended') &&
      req.method === 'POST'
    ) {
      const body = (await readJson(req)) || {}
      const result = resetToRecommendedPricing({
        operatorEmail: String(admin.email || admin.userId || 'admin'),
        reason: body.reason || '',
      })
      json(res, 200, { ok: true, ...result })
      return true
    }

    if (pathname === '/api/billing/admin/adjust-balance' && req.method === 'POST') {
      const body = (await readJson(req)) || {}
      const clientType =
        String(req.headers?.['x-sb-client-type'] || '').trim().toLowerCase() === 'desktop'
          ? 'desktop'
          : 'web'
      const targetUserId =
        body.userId !== undefined && body.userId !== null && String(body.userId).trim() !== ''
          ? Number(body.userId)
          : body.user_id !== undefined && body.user_id !== null && String(body.user_id).trim() !== ''
            ? Number(body.user_id)
            : Number(admin.userId)

      let deltaCredits
      if (body.deltaCredits !== undefined && body.deltaCredits !== null && String(body.deltaCredits).trim() !== '') {
        deltaCredits = Number(body.deltaCredits)
      } else if (
        body.delta_credits !== undefined &&
        body.delta_credits !== null &&
        String(body.delta_credits).trim() !== ''
      ) {
        deltaCredits = Number(body.delta_credits)
      } else {
        const rawAmount = Number(body.amount ?? body.credits)
        if (!Number.isFinite(rawAmount) || rawAmount <= 0) {
          json(res, 400, { ok: false, code: 'invalid_amount', message: '请输入大于 0 的调账积分' })
          return true
        }
        const dir = String(body.direction || 'increase').trim().toLowerCase()
        if (dir !== 'increase' && dir !== 'decrease') {
          json(res, 400, { ok: false, code: 'invalid_direction', message: '调账方向必须为 increase 或 decrease' })
          return true
        }
        deltaCredits = dir === 'decrease' ? -rawAmount : rawAmount
      }

      const result = adjustWalletBalance(targetUserId, deltaCredits, {
        reason: body.reason,
        operatorEmail: String(admin.email || ''),
        operatorUserId: Number(admin.userId),
        clientType,
      })
      json(res, 200, { ok: true, ...result })
      return true
    }

    if (pathname === '/api/billing/admin/sync-channel-balance' && req.method === 'POST') {
      const clientType = String(req.headers?.['x-sb-client-type'] || '').trim().toLowerCase() === 'desktop'
        ? 'desktop'
        : 'web'
      const result = await syncAdminChannelBalance(admin, { clientType })
      json(res, 200, result)
      return true
    }

    if (
      (pathname === '/api/billing/admin/pricing/sync-apib' ||
        pathname === '/api/billing/admin/prices/sync-apib') &&
      req.method === 'POST'
    ) {
      const body = (await readJson(req)) || {}
      const result = await syncApibPricingNow({
        url: body.url ? String(body.url) : undefined,
        markupRate: body.markupRate ?? body.markup_rate,
        operatorEmail: String(admin.email || admin.userId || 'admin'),
        reason: String(body.reason || 'admin_manual_sync'),
      })
      json(res, result.ok ? 200 : 502, result)
      return true
    }

    if (
      (pathname === '/api/billing/admin/pricing/sync-apib/status' ||
        pathname === '/api/billing/admin/prices/sync-apib/status') &&
      req.method === 'GET'
    ) {
      json(res, 200, { ok: true, status: getApibPricingSyncStatus() })
      return true
    }

    // --- 计费定价管理（保留并统一收口） ---
    if (pathname === '/api/billing/admin/prices/audit' && req.method === 'GET') {
      const q = new URL(req.url || pathname, 'http://x')
      const logs = listPriceAuditLogs({
        rule_id: q.searchParams.get('rule_id'),
        limit: q.searchParams.get('limit') || 50,
        offset: q.searchParams.get('offset') || 0,
      })
      json(res, 200, { ok: true, logs })
      return true
    }

    if (
      (pathname === '/api/billing/admin/prices/simulate' || pathname === '/api/billing/admin/prices/preview') &&
      req.method === 'POST'
    ) {
      const body = await readJson(req)
      const result = simulatePrice(body || {})
      json(res, 200, { ok: true, result })
      return true
    }

    if (pathname === '/api/billing/admin/prices' && req.method === 'GET') {
      const q = new URL(req.url || pathname, 'http://x')
      const rules = listPriceRules({
        providerKind: q.searchParams.get('providerKind') || q.searchParams.get('provider_kind') || '',
        capability: q.searchParams.get('capability') || '',
        model_key: q.searchParams.get('model_key') || '',
        metric: q.searchParams.get('metric') || '',
        enabled: q.searchParams.get('enabled'),
        keyword: q.searchParams.get('keyword') || '',
      })
      json(res, 200, { ok: true, rules })
      return true
    }

    if (pathname === '/api/billing/admin/prices' && req.method === 'POST') {
      const body = await readJson(req)
      const rule = createPriceRule(body || {}, String(admin.userId), body?.reason || '')
      json(res, 201, { ok: true, rule })
      return true
    }

    const idMatch = pathname.match(/^\/api\/billing\/admin\/prices\/(\d+)$/)
    if (idMatch) {
      const ruleId = Number(idMatch[1])

      if (req.method === 'GET') {
        const rule = getPriceRuleById(ruleId)
        if (!rule) {
          json(res, 404, { ok: false, message: '计费规则不存在' })
          return true
        }
        json(res, 200, { ok: true, rule })
        return true
      }

      if (req.method === 'PATCH' || req.method === 'PUT') {
        const body = await readJson(req)
        const rule = updatePriceRule(ruleId, body || {}, String(admin.userId), body?.reason || '')
        json(res, 200, { ok: true, rule })
        return true
      }

      if (req.method === 'DELETE') {
        const q = new URL(req.url || pathname, 'http://x')
        const hard = q.searchParams.get('hard') === '1' || q.searchParams.get('hard') === 'true'
        const reason = q.searchParams.get('reason') || ''
        const out = deletePriceRule(ruleId, String(admin.userId), reason, { hard })
        json(res, 200, { ok: true, ...out })
        return true
      }
    }

    json(res, 404, { ok: false, message: '未知计费管理接口' })
    return true
  } catch (e) {
    const status = e?.status || 500
    json(res, status, {
      ok: false,
      kind: e?.kind || 'api',
      ...(e?.code ? { code: e.code } : {}),
      message: e?.message || String(e),
    })
    return true
  }
}

/**
 * 供 server/app.ts 等入口一行挂载的工厂函数。
 * 返回标准异步处理函数 `(req, res, url, readJson) => Promise<boolean>`。
 */
export function registerBillingAdminRoutes() {
  return handleBillingAdminHttp
}
