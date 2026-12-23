import { creditsFromMicro } from './constants.mjs'
import { getBillingDb } from './db.mjs'
import { getBillingSettings } from './settings.mjs'
import { creditWallet, resolveUsageProviderKind } from './wallet.mjs'

function safeJson(raw) {
  try {
    return JSON.parse(String(raw || '{}'))
  } catch {
    return {}
  }
}

function sumMicro(sql, params = []) {
  const row = getBillingDb().prepare(sql).get(...params)
  return Number(row?.s ?? 0)
}

/** 平台侧对账：用户负债、流水、用量与支付订单是否自洽 */
export function buildReconciliationReport() {
  const d = getBillingDb()
  const wallets = d.prepare('SELECT SUM(balance_micro) AS bal, SUM(hold_micro) AS hold, COUNT(*) AS n FROM wallets').get()
  const ledgerByType = d
    .prepare(`SELECT type, SUM(amount_micro) AS s, COUNT(*) AS c FROM ledger_entries GROUP BY type`)
    .all()
  const usageAgg = d
    .prepare(
      `SELECT cap, COUNT(*) AS calls,
              SUM(total_micro) AS credits_micro,
              SUM(upstream_cost_micro) AS upstream_cost_micro,
              SUM(platform_markup_micro) AS platform_markup_micro
       FROM usage_events WHERE status = 'charged' GROUP BY cap`,
    )
    .all()
  const usageByClient = d
    .prepare(
      `SELECT client_type, COUNT(*) AS calls,
              SUM(total_micro) AS credits_micro,
              SUM(upstream_cost_micro) AS upstream_cost_micro,
              SUM(platform_markup_micro) AS platform_markup_micro
       FROM usage_events WHERE status = 'charged' GROUP BY client_type`,
    )
    .all()
  const chargedRows = d
    .prepare(
      `SELECT model, total_micro, upstream_cost_micro, platform_markup_micro, meta_json
       FROM usage_events WHERE status = 'charged'`,
    )
    .all()
  const providerAggMap = new Map()
  for (const r of chargedRows) {
    const pk = resolveUsageProviderKind(safeJson(r.meta_json), r.model)
    const cur = providerAggMap.get(pk) || {
      provider_kind: pk,
      providerKind: pk,
      calls: 0,
      credits_micro: 0,
      upstream_cost_micro: 0,
      platform_markup_micro: 0,
    }
    cur.calls += 1
    cur.credits_micro += Number(r.total_micro || 0)
    cur.upstream_cost_micro += Number(r.upstream_cost_micro || 0)
    cur.platform_markup_micro += Number(r.platform_markup_micro || 0)
    providerAggMap.set(pk, cur)
  }
  const usageByProvider = [...providerAggMap.values()]
    .sort((a, b) => b.credits_micro - a.credits_micro)
    .map((r) => ({
      provider_kind: r.provider_kind,
      providerKind: r.providerKind,
      calls: r.calls,
      credits: creditsFromMicro(r.credits_micro),
      upstream_cost: creditsFromMicro(r.upstream_cost_micro),
      platform_margin: creditsFromMicro(r.platform_markup_micro),
      total_charged: creditsFromMicro(r.credits_micro),
    }))
  const apimartMicro = providerAggMap.get('apimart')?.credits_micro ?? 0
  const orders = d
    .prepare(
      `SELECT status, COUNT(*) AS c, SUM(credits_micro) AS credits_micro, SUM(amount_cny) AS cny
       FROM payment_orders GROUP BY status`,
    )
    .all()

  const ledgerMap = Object.fromEntries(ledgerByType.map((r) => [r.type, r]))
  const usageMicro = sumMicro("SELECT COALESCE(SUM(total_micro), 0) AS s FROM usage_events WHERE status = 'charged'")
  const upstreamMicro = sumMicro("SELECT COALESCE(SUM(upstream_cost_micro), 0) AS s FROM usage_events WHERE status = 'charged'")
  const marginMicro = sumMicro("SELECT COALESCE(SUM(platform_markup_micro), 0) AS s FROM usage_events WHERE status = 'charged'")
  const usageLedgerMicro = Math.abs(Number(ledgerMap.usage?.s ?? 0))
  const rechargeMicro = Number(ledgerMap.recharge?.s ?? 0)
  const giftMicro = Number(ledgerMap.gift?.s ?? 0)

  const balances = d.prepare('SELECT user_id, balance_micro, hold_micro FROM wallets').all()
  let ledgerMismatch = 0
  for (const w of balances) {
    const last = d
      .prepare('SELECT balance_after_micro FROM ledger_entries WHERE user_id = ? ORDER BY id DESC LIMIT 1')
      .get(w.user_id)
    if (last && Number(last.balance_after_micro) !== Number(w.balance_micro)) ledgerMismatch++
  }

  const issues = []
  if (ledgerMismatch > 0) issues.push(`wallet_balance_mismatch_users:${ledgerMismatch}`)
  if (Math.abs(usageMicro - usageLedgerMicro) > 1) {
    issues.push(`usage_events_vs_ledger:${usageMicro - usageLedgerMicro}`)
  }

  const userLiabilityMicro = Number(wallets?.bal ?? 0)
  const userHoldMicro = Number(wallets?.hold ?? 0)

  return {
    generated_at: new Date().toISOString(),
    billing_enabled: Boolean(getBillingSettings().billing_enabled),
    users_with_wallet: Number(wallets?.n ?? 0),
    user_balance_credits: creditsFromMicro(userLiabilityMicro),
    user_hold_credits: creditsFromMicro(userHoldMicro),
    user_available_credits: creditsFromMicro(userLiabilityMicro - userHoldMicro),
    ledger_by_type: ledgerByType.map((r) => ({
      type: r.type,
      count: r.c,
      credits: creditsFromMicro(r.s),
    })),
    usage_by_cap: usageAgg.map((r) => ({
      cap: r.cap,
      calls: r.c,
      credits: creditsFromMicro(r.credits_micro),
      upstream_cost: creditsFromMicro(r.upstream_cost_micro ?? 0),
      platform_margin: creditsFromMicro(r.platform_markup_micro ?? 0),
      total_charged: creditsFromMicro(r.credits_micro ?? 0),
    })),
    usage_by_client: usageByClient.map((r) => ({
      client_type: r.client_type || 'web',
      calls: r.calls,
      upstream_cost: creditsFromMicro(r.upstream_cost_micro ?? 0),
      platform_margin: creditsFromMicro(r.platform_markup_micro ?? 0),
      total_charged: creditsFromMicro(r.credits_micro ?? 0),
    })),
    usage_by_provider: usageByProvider,
    totals: {
      gifted_credits: creditsFromMicro(giftMicro),
      recharged_credits: creditsFromMicro(rechargeMicro),
      consumed_credits: creditsFromMicro(usageMicro),
      upstream_cost_credits: creditsFromMicro(upstreamMicro),
      platform_margin_credits: creditsFromMicro(marginMicro),
    },
    payment_orders: orders.map((o) => ({
      status: o.status,
      count: o.c,
      credits: creditsFromMicro(o.credits_micro ?? 0),
      cny: Number(o.cny ?? 0),
    })),
    /** 按渠道对账：按各平台托管渠道拆分上游应付成本与平台毛利 */
    channel: {
      platform_apimart_credits_owed: creditsFromMicro(apimartMicro || usageMicro),
      by_provider: usageByProvider,
      note: '上游各托管渠道账户余额需在对应渠道控制台单独核对；此处按渠道汇总本平台对用户记账的消费额与成本',
    },
    ok: issues.length === 0,
    issues,
  }
}

/** 冒烟 / 测试：将 pending 订单标记 paid 并入账（需 BILLING_ALLOW_SIMULATE=1） */
export function simulatePaymentPaid(tradeOrderId) {
  if (String(process.env.BILLING_ALLOW_SIMULATE || '') !== '1') {
    throw new Error('未启用 BILLING_ALLOW_SIMULATE=1，禁止模拟入账')
  }
  const d = getBillingDb()
  const order = d.prepare('SELECT * FROM payment_orders WHERE trade_order_id = ?').get(tradeOrderId)
  if (!order) throw new Error('订单不存在')
  if (order.status === 'paid') return { already: true, trade_order_id: tradeOrderId }
  d.prepare(`UPDATE payment_orders SET status = 'paid', paid_at = datetime('now') WHERE trade_order_id = ?`).run(
    tradeOrderId,
  )
  const credits = order.credits_micro / 1_000_000
  creditWallet(order.user_id, credits, 'recharge', 'payment_order', tradeOrderId, {
    pack_id: order.pack_id,
    simulated: true,
  })
  return { already: false, trade_order_id: tradeOrderId, credits }
}