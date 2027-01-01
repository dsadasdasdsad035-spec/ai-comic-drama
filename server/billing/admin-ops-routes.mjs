/**
 * 管理员专属「运营与对账中心」后端接口模块
 *
 * 路由前缀：/api/admin/ops/*
 * 权限红线：
 * - 全部接口强制调用 requireAdmin(req, res)：未登录 401，非管理员 403；
 * - 严禁在任何字段或错误消息中透出上游 API Key 明文或脱敏片段。
 */
import { getBillingDb } from './db.mjs'
import { requireAdmin } from './auth.mjs'
import { CNY_PER_USD, CREDITS_PER_USD, creditsFromMicro } from './constants.mjs'
import { getBillingSettings, patchBillingSettings } from './settings.mjs'
import { fetchApimartChannelBalance, fetchApimartChannelUsage } from './channel-balance-sync.mjs'
import { emailDriver, sendSystemEmail } from './email.mjs'

const CHANNEL_CACHE_TTL_MS = 60_000
const USAGE_CACHE_TTL_MS = 60_000
const DEFAULT_ALERT_THRESHOLD_USD = 200
const DEFAULT_ALERT_COOLDOWN_HOURS = 12
const ALERT_POLL_INTERVAL_MS = 30 * 60_000
const LARGE_USAGE_THRESHOLD_CREDITS = 50

let cachedChannelBalance = null
let cachedChannelAt = 0
let alertMonitorTimer = null
const usageCache = new Map()

function sendJson(res, status, body) {
  res.statusCode = status
  res.setHeader('Content-Type', 'application/json; charset=utf-8')
  res.end(JSON.stringify(body))
}

function safeJsonParse(raw) {
  if (!raw || typeof raw !== 'string') return {}
  try {
    const parsed = JSON.parse(raw)
    return parsed && typeof parsed === 'object' ? parsed : {}
  } catch {
    return {}
  }
}

function round2(n) {
  return Math.round((Number(n) || 0) * 100) / 100
}

function round3(n) {
  return Math.round((Number(n) || 0) * 1000) / 1000
}

function sanitizeErrorMessage(err) {
  const raw = String(err?.message || err || '查询失败')
  return raw.replace(/sk-[a-zA-Z0-9_-]{8,}/g, '[REDACTED]')
}

function getFxAndRate() {
  let settings = {}
  try {
    settings = getBillingSettings() || {}
  } catch {
    settings = {}
  }
  const fxUsdCny =
    Number.isFinite(Number(settings.fx_usd_cny)) && Number(settings.fx_usd_cny) > 0
      ? Number(settings.fx_usd_cny)
      : CNY_PER_USD
  const cnyPerCredit = fxUsdCny / CREDITS_PER_USD
  const alertThresholdUsd =
    Number.isFinite(Number(settings.ops_channel_alert_usd)) && Number(settings.ops_channel_alert_usd) >= 0
      ? Number(settings.ops_channel_alert_usd)
      : DEFAULT_ALERT_THRESHOLD_USD
  return { fxUsdCny, cnyPerCredit, alertThresholdUsd }
}

function normalizeRange(raw) {
  const r = String(raw || '7d').trim().toLowerCase()
  if (r === 'today' || r === '7d' || r === '30d' || r === 'all') return r
  return '7d'
}

/**
 * 返回 SQLite datetime 格式的起止时间（UTC，与 datetime('now') 一致）
 */
function resolveRangeBounds(range) {
  const now = new Date()
  const fmt = (d) => d.toISOString().slice(0, 19).replace('T', ' ')
  const dayStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), 0, 0, 0))

  if (range === 'today') {
    const prevStart = new Date(dayStart.getTime() - 86_400_000)
    return { from: fmt(dayStart), prevFrom: fmt(prevStart), prevTo: fmt(dayStart), days: 1 }
  }
  if (range === '7d') {
    const from = new Date(dayStart.getTime() - 6 * 86_400_000)
    const prevFrom = new Date(from.getTime() - 7 * 86_400_000)
    return { from: fmt(from), prevFrom: fmt(prevFrom), prevTo: fmt(from), days: 7 }
  }
  if (range === '30d') {
    const from = new Date(dayStart.getTime() - 29 * 86_400_000)
    const prevFrom = new Date(from.getTime() - 30 * 86_400_000)
    return { from: fmt(from), prevFrom: fmt(prevFrom), prevTo: fmt(from), days: 30 }
  }
  return { from: null, prevFrom: null, prevTo: null, days: 30 }
}

function normalizeCapability(cap, model = '') {
  const c = String(cap || '').toLowerCase()
  const m = String(model || '').toLowerCase()
  if (c === 'video' || m.includes('seedance') || m.includes('kling') || m.includes('veo')) return 'video'
  if (c === 'image' || m.includes('flux') || m.includes('seedream') || m.includes('imagen')) return 'image'
  if (c === 'music' || m.includes('suno') || m.includes('music')) return 'music'
  if (c === 'audio' || c === 'tts' || c === 'voice' || m.includes('tts') || m.includes('voice')) return 'audio'
  return 'text'
}

const CAP_LABELS = {
  video: '生视频',
  image: '生图',
  audio: '配音',
  music: '音乐',
  text: '文本',
}

/**
 * 从 usage_events 提取单条上游成本（micro）与营收（micro）
 */
function extractUsageMicro(row) {
  const meta = safeJsonParse(row.meta_json)
  const revenueMicro = Math.max(0, Number(row.total_micro) || 0)
  const rawCost = Number(meta.upstream_cost_micro ?? meta.cost_micro)
  const costMicro = Number.isFinite(rawCost) && rawCost >= 0 ? rawCost : Math.round(revenueMicro * 0.6)
  return { revenueMicro, costMicro }
}

async function getChannelStatus(forceRefresh = false) {
  const { fxUsdCny, cnyPerCredit, alertThresholdUsd } = getFxAndRate()
  const now = Date.now()

  if (forceRefresh || !cachedChannelBalance || now - cachedChannelAt > CHANNEL_CACHE_TTL_MS) {
    try {
      const live = await fetchApimartChannelBalance()
      cachedChannelBalance = {
        ok: true,
        channel: 'apimart',
        channel_name: 'APIMart 主渠道',
        currency: live.currency || 'USD',
        balance_usd: live.channel_balance_usd,
        balance_cny: round2(live.channel_balance_cny),
        remain_credits: live.upstream_remain_credits ?? null,
        used_usd: live.used_balance_usd != null ? live.used_balance_usd : null,
        used_credits: live.used_credits != null ? live.used_credits : null,
        fetched_at: new Date().toISOString(),
        error: null,
      }
      cachedChannelAt = now
    } catch (err) {
      cachedChannelBalance = {
        ok: false,
        channel: 'apimart',
        channel_name: 'APIMart 主渠道',
        currency: cachedChannelBalance?.currency || 'USD',
        balance_usd: cachedChannelBalance?.balance_usd ?? null,
        balance_cny: cachedChannelBalance?.balance_cny ?? null,
        remain_credits: cachedChannelBalance?.remain_credits ?? null,
        used_usd: cachedChannelBalance?.used_usd ?? null,
        used_credits: cachedChannelBalance?.used_credits ?? null,
        fetched_at: new Date().toISOString(),
        error: sanitizeErrorMessage(err),
      }
      cachedChannelAt = now
    }
  }

  const db = getBillingDb()
  const todayStart = new Date().toISOString().slice(0, 10) + ' 00:00:00'
  const weekStart = new Date(Date.now() - 7 * 86_400_000).toISOString().slice(0, 19).replace('T', ' ')

  const todayRows = db
    .prepare('SELECT total_micro, meta_json FROM usage_events WHERE created_at >= ?')
    .all(todayStart)
  let todayCostMicro = 0
  for (const r of todayRows) todayCostMicro += extractUsageMicro(r).costMicro

  const weekRows = db
    .prepare('SELECT total_micro, meta_json FROM usage_events WHERE created_at >= ?')
    .all(weekStart)
  let weekCostMicro = 0
  for (const r of weekRows) weekCostMicro += extractUsageMicro(r).costMicro

  const todayCostCny = round2(creditsFromMicro(todayCostMicro) * cnyPerCredit)
  const todayCostUsd = round2(todayCostCny / fxUsdCny)
  const avgDailyCostUsd = round3((creditsFromMicro(weekCostMicro) * cnyPerCredit) / fxUsdCny / 7)
  const balanceUsd = cachedChannelBalance?.balance_usd

  let estimatedDaysLeft = null
  if (balanceUsd != null && avgDailyCostUsd > 0) {
    estimatedDaysLeft = round2(balanceUsd / avgDailyCostUsd)
  } else if (balanceUsd != null) {
    estimatedDaysLeft = 999
  }

  const isLowBalance = balanceUsd != null && balanceUsd < alertThresholdUsd
  const status = !cachedChannelBalance?.ok && balanceUsd == null
    ? 'unavailable'
    : isLowBalance
      ? 'low'
      : 'healthy'

  const result = {
    channel: 'apimart',
    channel_name: 'APIMart 主渠道',
    currency: cachedChannelBalance?.currency || 'USD',
    status,
    balance_usd: balanceUsd,
    balance_cny: balanceUsd != null ? round2(balanceUsd * fxUsdCny) : null,
    remain_credits: cachedChannelBalance?.remain_credits ?? null,
    used_balance_usd: cachedChannelBalance?.used_usd ?? null,
    used_credits: cachedChannelBalance?.used_credits ?? null,
    fx_usd_cny: fxUsdCny,
    today_cost_usd: todayCostUsd,
    today_cost_cny: todayCostCny,
    avg_daily_cost_usd: avgDailyCostUsd,
    estimated_days_left: estimatedDaysLeft,
    alert_threshold_usd: alertThresholdUsd,
    alert_threshold_cny: round2(alertThresholdUsd * fxUsdCny),
    is_low_balance: isLowBalance,
    fetched_at: cachedChannelBalance?.fetched_at || new Date().toISOString(),
    error: cachedChannelBalance?.error || null,
  }

  if (forceRefresh && isLowBalance) {
    void evaluateChannelBalanceAlert(result).catch(() => {})
  }
  return result
}

async function getChannelUsage(range, forceRefresh = false) {
  const key = normalizeRange(range)
  const now = Date.now()
  const hit = usageCache.get(key)
  if (!forceRefresh && hit && now - hit.at < USAGE_CACHE_TTL_MS) {
    return hit.value
  }

  const nowSec = Math.floor(now / 1000)
  let startSec
  if (key === 'today') {
    const d = new Date()
    const shanghaiOffsetSec = 8 * 3600
    const localDayStart = Math.floor((nowSec + shanghaiOffsetSec) / 86_400) * 86_400 - shanghaiOffsetSec
    startSec = localDayStart
  } else if (key === '7d') {
    startSec = nowSec - 7 * 86_400
  } else {
    // 30d 或 all（上游单次最大 31 天，统一取近 30 天真实账单）
    startSec = nowSec - 30 * 86_400
  }

  try {
    const data = await fetchApimartChannelUsage({ startSec, endSec: nowSec })
    const value = {
      ok: true,
      costSource: 'channel_usage',
      data,
      fetched_at: new Date().toISOString(),
      error: null,
    }
    usageCache.set(key, { at: now, value })
    return value
  } catch (err) {
    const value = {
      ok: false,
      costSource: 'local_estimate',
      data: null,
      fetched_at: new Date().toISOString(),
      error: sanitizeErrorMessage(err),
    }
    usageCache.set(key, { at: now, value })
    return value
  }
}

function resolveDefaultAdminEmail() {
  try {
    const db = getBillingDb()
    const row = db.prepare("SELECT email FROM users WHERE role = 'admin' ORDER BY id ASC LIMIT 1").get()
    return String(row?.email || '').trim()
  } catch {
    return ''
  }
}

export function getChannelAlertConfig() {
  let settings = {}
  try {
    settings = getBillingSettings() || {}
  } catch {
    settings = {}
  }
  const { fxUsdCny, alertThresholdUsd } = getFxAndRate()
  const enabled = Boolean(settings.ops_alert_enabled)
  const savedEmail = String(settings.ops_alert_email || '').trim()
  const alertEmail = savedEmail || resolveDefaultAdminEmail()
  const cooldownHours =
    Number.isFinite(Number(settings.ops_alert_cooldown_hours)) && Number(settings.ops_alert_cooldown_hours) > 0
      ? Number(settings.ops_alert_cooldown_hours)
      : DEFAULT_ALERT_COOLDOWN_HOURS
  const lastAlertAt = settings.ops_last_alert_at ? String(settings.ops_last_alert_at) : null

  return {
    enabled,
    threshold_usd: alertThresholdUsd,
    threshold_cny: round2(alertThresholdUsd * fxUsdCny),
    alert_email: alertEmail,
    cooldown_hours: cooldownHours,
    last_alert_at: lastAlertAt,
    email_driver: emailDriver(),
  }
}

export async function evaluateChannelBalanceAlert(channelStatus, opts = {}) {
  const cfg = opts.config || getChannelAlertConfig()
  const nowMs = Number.isFinite(opts.nowMs) ? opts.nowMs : Date.now()
  const sendImpl = opts.sendEmailImpl || sendSystemEmail

  if (!cfg.enabled) {
    return { triggered: false, reason: 'disabled' }
  }
  if (!cfg.alert_email || !cfg.alert_email.includes('@')) {
    return { triggered: false, reason: 'missing_email' }
  }
  const balUsd = channelStatus?.balance_usd
  if (balUsd == null || !Number.isFinite(Number(balUsd))) {
    return { triggered: false, reason: 'balance_unavailable' }
  }
  if (Number(balUsd) >= Number(cfg.threshold_usd)) {
    return { triggered: false, reason: 'above_threshold' }
  }

  const cooldownMs = Math.max(1, Number(cfg.cooldown_hours) || DEFAULT_ALERT_COOLDOWN_HOURS) * 3600_000
  if (cfg.last_alert_at) {
    const lastMs = Date.parse(cfg.last_alert_at)
    if (Number.isFinite(lastMs) && nowMs - lastMs < cooldownMs) {
      return { triggered: false, reason: 'cooldown', last_alert_at: cfg.last_alert_at }
    }
  }

  const nowIso = new Date(nowMs).toISOString()
  const subject = '【蓝豆芽告警】上游渠道余额低于预警线'
  const text = [
    `渠道：${channelStatus.channel_name || 'APIMart 主渠道'}`,
    `当前剩余余额：$${Number(balUsd).toFixed(4)} USD（约 ¥${Number(channelStatus.balance_cny ?? 0).toFixed(2)} CNY）`,
    `预警阈值：$${Number(cfg.threshold_usd).toFixed(2)} USD（约 ¥${Number(cfg.threshold_cny ?? 0).toFixed(2)} CNY）`,
    `今日消耗估算：$${Number(channelStatus.today_cost_usd ?? 0).toFixed(2)} USD（约 ¥${Number(channelStatus.today_cost_cny ?? 0).toFixed(2)} CNY）`,
    `巡检时间：${nowIso}`,
    '',
    '请及时前往上游渠道充值，避免影响平台 AI 生成服务。',
  ].join('\n')

  await sendImpl({ to: cfg.alert_email, subject, text })
  if (!opts.skipPersist) {
    try {
      patchBillingSettings({ ops_last_alert_at: nowIso })
    } catch {
      /* ignore */
    }
  }
  return { triggered: true, reason: 'sent', sent_at: nowIso, to: cfg.alert_email }
}

export function startChannelBalanceAlertMonitor() {
  if (alertMonitorTimer) return
  alertMonitorTimer = setInterval(() => {
    const cfg = getChannelAlertConfig()
    if (!cfg.enabled) return
    void getChannelStatus(true)
      .then((ch) => evaluateChannelBalanceAlert(ch))
      .catch(() => {})
  }, ALERT_POLL_INTERVAL_MS)
  if (typeof alertMonitorTimer.unref === 'function') {
    alertMonitorTimer.unref()
  }
}

function buildDateBuckets(days) {
  const list = []
  const now = new Date()
  for (let i = days - 1; i >= 0; i--) {
    const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - i))
    list.push(d.toISOString().slice(0, 10))
  }
  return list
}

async function handleOverview(req, res, q) {
  const range = normalizeRange(q.get('range'))
  const forceRefresh = q.get('refresh') === '1' || q.get('refresh') === 'true'
  const { fxUsdCny, cnyPerCredit } = getFxAndRate()
  const bounds = resolveRangeBounds(range)
  const db = getBillingDb()

  const [channel, channelUsage] = await Promise.all([
    getChannelStatus(forceRefresh),
    getChannelUsage(range, forceRefresh),
  ])

  // 1. 充值营收（本期 + 上期环比）
  const rechargeSql = bounds.from
    ? "SELECT COALESCE(SUM(amount_cny), 0) AS total_cny, COUNT(*) AS cnt FROM payment_orders WHERE status = 'paid' AND COALESCE(paid_at, created_at) >= ?"
    : "SELECT COALESCE(SUM(amount_cny), 0) AS total_cny, COUNT(*) AS cnt FROM payment_orders WHERE status = 'paid'"
  const rechargeRow = bounds.from ? db.prepare(rechargeSql).get(bounds.from) : db.prepare(rechargeSql).get()
  const rechargeRevenueCny = round2(rechargeRow?.total_cny || 0)

  let rechargeGrowthPct = null
  if (bounds.prevFrom && bounds.prevTo) {
    const prevRow = db
      .prepare(
        "SELECT COALESCE(SUM(amount_cny), 0) AS total_cny FROM payment_orders WHERE status = 'paid' AND COALESCE(paid_at, created_at) >= ? AND COALESCE(paid_at, created_at) < ?",
      )
      .get(bounds.prevFrom, bounds.prevTo)
    const prevCny = Number(prevRow?.total_cny || 0)
    if (prevCny > 0) {
      rechargeGrowthPct = round2(((rechargeRevenueCny - prevCny) / prevCny) * 100)
    } else if (rechargeRevenueCny > 0) {
      rechargeGrowthPct = 100
    } else {
      rechargeGrowthPct = 0
    }
  }

  // 2. 积分消耗与上游成本估算
  const usageRows = bounds.from
    ? db.prepare('SELECT cap, model, total_micro, meta_json, created_at, user_id FROM usage_events WHERE created_at >= ?').all(bounds.from)
    : db.prepare('SELECT cap, model, total_micro, meta_json, created_at, user_id FROM usage_events').all()

  let totalUsageRevenueMicro = 0
  let totalUpstreamCostMicro = 0

  const capMap = {
    video: { key: 'video', label: CAP_LABELS.video, credits: 0, calls: 0 },
    image: { key: 'image', label: CAP_LABELS.image, credits: 0, calls: 0 },
    audio: { key: 'audio', label: CAP_LABELS.audio, credits: 0, calls: 0 },
    music: { key: 'music', label: CAP_LABELS.music, credits: 0, calls: 0 },
    text: { key: 'text', label: CAP_LABELS.text, credits: 0, calls: 0 },
  }
  const modelMap = new Map()
  const trendDays = bounds.days
  const dateBuckets = buildDateBuckets(trendDays)
  const dailyTrendMap = new Map(
    dateBuckets.map((date) => [
      date,
      { date, revenue_cny: 0, cost_cny: 0, profit_cny: 0, recharge_cny: 0 },
    ]),
  )
  const dailyActiveUsersMap = new Map(dateBuckets.map((date) => [date, new Set()]))

  for (const row of usageRows) {
    const { revenueMicro, costMicro } = extractUsageMicro(row)
    totalUsageRevenueMicro += revenueMicro
    totalUpstreamCostMicro += costMicro

    const credits = creditsFromMicro(revenueMicro)
    const revCny = credits * cnyPerCredit
    const costCny = creditsFromMicro(costMicro) * cnyPerCredit

    const capKey = normalizeCapability(row.cap, row.model)
    capMap[capKey].credits += credits
    capMap[capKey].calls += 1

    const modelName = String(row.model || 'unknown').trim() || 'unknown'
    if (!modelMap.has(modelName)) {
      modelMap.set(modelName, { model: modelName, capability: capKey, credits: 0, calls: 0 })
    }
    const mItem = modelMap.get(modelName)
    mItem.credits += credits
    mItem.calls += 1

    const dayKey = String(row.created_at || '').slice(0, 10)
    if (dailyTrendMap.has(dayKey)) {
      const bucket = dailyTrendMap.get(dayKey)
      bucket.revenue_cny += revCny
      bucket.cost_cny += costCny
      bucket.profit_cny += revCny - costCny
    }
    if (dailyActiveUsersMap.has(dayKey) && row.user_id != null) {
      dailyActiveUsersMap.get(dayKey).add(row.user_id)
    }
  }

  // 合并每日充值到趋势序列
  const paidOrdersForTrend = bounds.from
    ? db
        .prepare("SELECT amount_cny, COALESCE(paid_at, created_at) AS ts FROM payment_orders WHERE status = 'paid' AND COALESCE(paid_at, created_at) >= ?")
        .all(bounds.from)
    : db
        .prepare("SELECT amount_cny, COALESCE(paid_at, created_at) AS ts FROM payment_orders WHERE status = 'paid'")
        .all()
  for (const o of paidOrdersForTrend) {
    const dayKey = String(o.ts || '').slice(0, 10)
    if (dailyTrendMap.has(dayKey)) {
      dailyTrendMap.get(dayKey).recharge_cny += Number(o.amount_cny || 0)
    }
  }

  const usageCredits = round3(creditsFromMicro(totalUsageRevenueMicro))
  const usageRevenueCny = round2(usageCredits * cnyPerCredit)
  const localEstimateCostCny = round2(creditsFromMicro(totalUpstreamCostMicro) * cnyPerCredit)
  const localEstimateCostUsd = round2(localEstimateCostCny / fxUsdCny)

  const useChannelUsage = channelUsage.ok && channelUsage.data != null
  const costSource = useChannelUsage ? 'channel_usage' : 'local_estimate'
  const upstreamCostCny = useChannelUsage ? round2(channelUsage.data.total.amount_cny) : localEstimateCostCny
  const upstreamCostUsd = useChannelUsage ? channelUsage.data.total.amount_usd : localEstimateCostUsd
  const grossProfitCny = round2(usageRevenueCny - upstreamCostCny)
  const grossMarginPct = usageRevenueCny > 0 ? round2((grossProfitCny / usageRevenueCny) * 100) : 0

  const channelByDate = useChannelUsage ? channelUsage.data.by_date || {} : {}
  const dailyTrend = Array.from(dailyTrendMap.values()).map((d) => {
    const dayCostCny = useChannelUsage
      ? round2(channelByDate[d.date]?.amount_cny || 0)
      : round2(d.cost_cny)
    const dayRevCny = round2(d.revenue_cny)
    return {
      date: d.date,
      revenue_cny: dayRevCny,
      cost_cny: dayCostCny,
      profit_cny: round2(dayRevCny - dayCostCny),
      recharge_cny: round2(d.recharge_cny),
    }
  })

  const channelUsageCredits = useChannelUsage ? round3(channelUsage.data.total.credits) : null
  const usageReconcile = {
    cost_source: costSource,
    cost_source_error: channelUsage.error || null,
    local_usage_credits: usageCredits,
    local_usage_cny: usageRevenueCny,
    channel_usage_credits: channelUsageCredits,
    channel_usage_usd: useChannelUsage ? channelUsage.data.total.amount_usd : null,
    channel_usage_cny: useChannelUsage ? round2(channelUsage.data.total.amount_cny) : null,
    diff_credits: channelUsageCredits != null ? round3(usageCredits - channelUsageCredits) : null,
    diff_cny: useChannelUsage ? round2(usageRevenueCny - channelUsage.data.total.amount_cny) : null,
  }

  // 3. 5 大能力占比
  const totalCapCredits = Object.values(capMap).reduce((acc, item) => acc + item.credits, 0)
  const capabilityBreakdown = Object.values(capMap).map((item) => ({
    key: item.key,
    label: item.label,
    credits: round3(item.credits),
    calls: item.calls,
    share_pct: totalCapCredits > 0 ? round2((item.credits / totalCapCredits) * 100) : 0,
  }))

  // 4. 每日新增/活跃用户序列
  const newUserRows = db
    .prepare('SELECT substr(created_at, 1, 10) AS day, COUNT(*) AS cnt FROM users WHERE created_at >= ? GROUP BY day')
    .all(dateBuckets[0] + ' 00:00:00')
  const newUsersByDay = new Map(newUserRows.map((r) => [String(r.day), Number(r.cnt || 0)]))
  const dailyUsers = dateBuckets.map((date) => ({
    date,
    new_users: newUsersByDay.get(date) || 0,
    active_users: dailyActiveUsersMap.get(date)?.size || 0,
  }))

  // 5. 热门模型消耗 Top 排行
  const totalModelCredits = Array.from(modelMap.values()).reduce((s, m) => s + m.credits, 0)
  const topModels = Array.from(modelMap.values())
    .sort((a, b) => b.credits - a.credits)
    .slice(0, 8)
    .map((m) => ({
      model: m.model,
      capability: m.capability,
      capability_label: CAP_LABELS[m.capability] || m.capability,
      credits: round3(m.credits),
      calls: m.calls,
      share_pct: totalModelCredits > 0 ? round2((m.credits / totalModelCredits) * 100) : 0,
    }))

  sendJson(res, 200, {
    ok: true,
    range,
    fx_usd_cny: fxUsdCny,
    cost_source: costSource,
    cost_source_error: channelUsage.error || null,
    channel,
    usage_reconcile: usageReconcile,
    kpis: {
      recharge_revenue_cny: rechargeRevenueCny,
      recharge_orders_count: Number(rechargeRow?.cnt || 0),
      recharge_growth_pct: rechargeGrowthPct,
      usage_revenue_cny: usageRevenueCny,
      usage_credits: usageCredits,
      upstream_cost_cny: upstreamCostCny,
      upstream_cost_usd: upstreamCostUsd,
      gross_profit_cny: grossProfitCny,
      gross_margin_pct: grossMarginPct,
    },
    daily_trend: dailyTrend,
    capability_breakdown: capabilityBreakdown,
    daily_users: dailyUsers,
    top_models: topModels,
  })
}

function buildLedgerQuery(q) {
  const search = String(q.get('q') || '').trim()
  const type = String(q.get('type') || 'all').trim().toLowerCase()
  const model = String(q.get('model') || '').trim()
  const onlyAnomaly = String(q.get('onlyAnomaly') || '').trim().toLowerCase()

  const where = []
  const params = []

  if (search) {
    where.push('(u.email LIKE ? OR CAST(l.user_id AS TEXT) = ? OR l.ref_id LIKE ? OR l.meta_json LIKE ?)')
    const like = `%${search}%`
    params.push(like, search, like, like)
  }

  if (type && type !== 'all') {
    if (type === 'usage') {
      where.push("l.type IN ('usage', 'consume', 'charge', 'debit')")
    } else if (type === 'recharge') {
      where.push("l.type IN ('recharge', 'topup', 'payment')")
    } else if (type === 'refund') {
      where.push("l.type IN ('refund', 'usage_refund', 'release', 'reversal')")
    } else if (type === 'admin_adjust') {
      where.push("l.type IN ('admin_adjust', 'admin_grant', 'admin_sync', 'signup_bonus')")
    } else {
      where.push('l.type = ?')
      params.push(type)
    }
  }

  if (model) {
    where.push('l.meta_json LIKE ?')
    params.push(`%${model}%`)
  }

  const largeMicro = LARGE_USAGE_THRESHOLD_CREDITS * 1_000_000
  if (onlyAnomaly === 'large') {
    where.push('ABS(l.amount_micro) >= ?')
    params.push(largeMicro)
  } else if (onlyAnomaly === 'refund') {
    where.push("l.type IN ('refund', 'usage_refund', 'release', 'reversal')")
  } else if (onlyAnomaly === '1' || onlyAnomaly === 'true' || onlyAnomaly === 'all') {
    where.push("(ABS(l.amount_micro) >= ? OR l.type IN ('refund', 'usage_refund', 'release', 'reversal'))")
    params.push(largeMicro)
  }

  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : ''
  return { whereSql, params }
}

function mapLedgerRow(r, cnyPerCredit) {
  const meta = safeJsonParse(r.meta_json)
  const amountCredits = round3(creditsFromMicro(r.amount_micro))
  const balanceAfterCredits = round3(creditsFromMicro(r.balance_after_micro))
  const rawCostMicro = Number(meta.upstream_cost_micro ?? meta.cost_micro)
  const costCny = Number.isFinite(rawCostMicro) && rawCostMicro >= 0
    ? round2(creditsFromMicro(rawCostMicro) * cnyPerCredit)
    : null
  const isRefund = ['refund', 'usage_refund', 'release', 'reversal'].includes(String(r.type || '').toLowerCase())
  const isLarge = Math.abs(amountCredits) >= LARGE_USAGE_THRESHOLD_CREDITS
  return {
    id: r.id,
    user_id: r.user_id,
    user_email: r.user_email || `user#${r.user_id}`,
    type: r.type,
    model: String(meta.model || meta.model_key || ''),
    capability: String(meta.cap || meta.capability || ''),
    amount_credits: amountCredits,
    balance_after_credits: balanceAfterCredits,
    upstream_cost_cny: costCny,
    ref_type: r.ref_type || '',
    ref_id: r.ref_id || '',
    reason: String(meta.reason || meta.note || ''),
    is_large: isLarge,
    is_refund: isRefund,
    created_at: r.created_at,
  }
}

async function handleReconcile(req, res, q) {
  const { fxUsdCny, cnyPerCredit } = getFxAndRate()
  const db = getBillingDb()
  const forceRefresh = q.get('refresh') === '1' || q.get('refresh') === 'true'
  const [channel, channelUsage30d] = await Promise.all([
    getChannelStatus(forceRefresh),
    getChannelUsage('30d', forceRefresh),
  ])

  // 1. 总流入：累计充值 + 管理员调账净流入 + 新人赠金
  const rechargeRow = db
    .prepare("SELECT COALESCE(SUM(amount_cny), 0) AS cny, COALESCE(SUM(credits_micro), 0) AS micro FROM payment_orders WHERE status = 'paid'")
    .get()
  const adjustRow = db
    .prepare("SELECT COALESCE(SUM(amount_micro), 0) AS micro FROM ledger_entries WHERE type IN ('admin_adjust', 'admin_grant', 'signup_bonus')")
    .get()
  const totalInflowCredits = round3(creditsFromMicro((rechargeRow?.micro || 0) + (adjustRow?.micro || 0)))
  const totalInflowCny = round2(Number(rechargeRow?.cny || 0) + creditsFromMicro(adjustRow?.micro || 0) * cnyPerCredit)

  // 2. 全站用户剩余积分总负债
  const walletRow = db
    .prepare('SELECT COALESCE(SUM(balance_micro), 0) AS bal_micro, COALESCE(SUM(hold_micro), 0) AS hold_micro FROM wallets')
    .get()
  const totalLiabilityCredits = round3(creditsFromMicro(walletRow?.bal_micro || 0))
  const totalLiabilityCny = round2(totalLiabilityCredits * cnyPerCredit)
  const totalHeldCredits = round3(creditsFromMicro(walletRow?.hold_micro || 0))

  // 3. 累计净消耗与勾稽校验 + 近 30 日平台记账 vs 渠道实扣对账
  const ledgerNetRow = db.prepare('SELECT COALESCE(SUM(amount_micro), 0) AS net_micro FROM ledger_entries').get()
  const ledgerNetCredits = round3(creditsFromMicro(ledgerNetRow?.net_micro || 0))
  const diffCredits = round3(totalLiabilityCredits - ledgerNetCredits)
  const isBalanced = Math.abs(diffCredits) < 0.01

  const from30d = new Date(Date.now() - 30 * 86_400_000).toISOString().slice(0, 19).replace('T', ' ')
  const local30dRow = db
    .prepare('SELECT COALESCE(SUM(total_micro), 0) AS micro FROM usage_events WHERE created_at >= ?')
    .get(from30d)
  const local30dCredits = round3(creditsFromMicro(local30dRow?.micro || 0))
  const local30dCny = round2(local30dCredits * cnyPerCredit)
  const hasChannel30d = channelUsage30d.ok && channelUsage30d.data != null
  const channel30dCredits = hasChannel30d ? round3(channelUsage30d.data.total.credits) : null
  const channel30dUsd = hasChannel30d ? channelUsage30d.data.total.amount_usd : null
  const channel30dCny = hasChannel30d ? round2(channelUsage30d.data.total.amount_cny) : null

  // 4. 分页全站流水
  const page = Math.max(1, Number.parseInt(q.get('page') || '1', 10) || 1)
  const pageSize = Math.min(100, Math.max(1, Number.parseInt(q.get('pageSize') || '20', 10) || 20))
  const offset = (page - 1) * pageSize
  const { whereSql, params } = buildLedgerQuery(q)

  const totalRow = db
    .prepare(`SELECT COUNT(*) AS cnt FROM ledger_entries l LEFT JOIN users u ON u.id = l.user_id ${whereSql}`)
    .get(...params)
  const rows = db
    .prepare(
      `SELECT l.id, l.user_id, u.email AS user_email, l.type, l.amount_micro, l.balance_after_micro, l.ref_type, l.ref_id, l.meta_json, l.created_at
       FROM ledger_entries l
       LEFT JOIN users u ON u.id = l.user_id
       ${whereSql}
       ORDER BY l.id DESC
       LIMIT ? OFFSET ?`,
    )
    .all(...params, pageSize, offset)

  sendJson(res, 200, {
    ok: true,
    fx_usd_cny: fxUsdCny,
    reconciliation: {
      status: isBalanced ? 'balanced' : 'mismatch',
      cost_source: hasChannel30d ? 'channel_usage' : 'local_estimate',
      cost_source_error: channelUsage30d.error || null,
      diff_credits: diffCredits,
      total_inflow_credits: totalInflowCredits,
      total_inflow_cny: totalInflowCny,
      total_recharge_cny: round2(rechargeRow?.cny || 0),
      total_adjust_credits: round3(creditsFromMicro(adjustRow?.micro || 0)),
      total_liability_credits: totalLiabilityCredits,
      total_liability_cny: totalLiabilityCny,
      total_held_credits: totalHeldCredits,
      upstream_balance_usd: channel.balance_usd,
      upstream_balance_cny: channel.balance_cny,
      upstream_status: channel.status,
      local_usage_30d_credits: local30dCredits,
      local_usage_30d_cny: local30dCny,
      channel_usage_30d_credits: channel30dCredits,
      channel_usage_30d_usd: channel30dUsd,
      channel_usage_30d_cny: channel30dCny,
      usage_diff_30d_credits: channel30dCredits != null ? round3(local30dCredits - channel30dCredits) : null,
      usage_diff_30d_cny: channel30dCny != null ? round2(local30dCny - channel30dCny) : null,
    },
    ledger: {
      page,
      pageSize,
      total: Number(totalRow?.cnt || 0),
      items: rows.map((r) => mapLedgerRow(r, cnyPerCredit)),
    },
  })
}

function csvEscape(val) {
  const s = val == null ? '' : String(val)
  if (/[",\r\n]/.test(s)) {
    return `"${s.replace(/"/g, '""')}"`
  }
  return s
}

function handleLedgerCsv(req, res, q) {
  const { cnyPerCredit } = getFxAndRate()
  const db = getBillingDb()
  const { whereSql, params } = buildLedgerQuery(q)

  const rows = db
    .prepare(
      `SELECT l.id, l.user_id, u.email AS user_email, l.type, l.amount_micro, l.balance_after_micro, l.ref_type, l.ref_id, l.meta_json, l.created_at
       FROM ledger_entries l
       LEFT JOIN users u ON u.id = l.user_id
       ${whereSql}
       ORDER BY l.id DESC
       LIMIT 5000`,
    )
    .all(...params)

  const header = ['流水ID', '时间', '用户邮箱', '类型', '模型', '变动积分', '余额快照', '上游成本估算(CNY)', '异常标记', '关联单号', '备注']
  const lines = [header.map(csvEscape).join(',')]
  for (const r of rows) {
    const item = mapLedgerRow(r, cnyPerCredit)
    const flags = [item.is_large ? '大额' : '', item.is_refund ? '已冲正' : ''].filter(Boolean).join('|')
    lines.push(
      [
        item.id,
        item.created_at,
        item.user_email,
        item.type,
        item.model,
        item.amount_credits,
        item.balance_after_credits,
        item.upstream_cost_cny ?? '',
        flags,
        item.ref_id,
        item.reason,
      ]
        .map(csvEscape)
        .join(','),
    )
  }

  const bom = '\uFEFF'
  const csvBody = bom + lines.join('\r\n')
  res.statusCode = 200
  res.setHeader('Content-Type', 'text/csv; charset=utf-8')
  res.setHeader('Content-Disposition', 'attachment; filename="ledger-reconcile.csv"')
  res.end(csvBody)
}

function handleUsers(req, res, q) {
  const range = normalizeRange(q.get('range'))
  const search = String(q.get('q') || '').trim()
  const limit = Math.min(100, Math.max(1, Number.parseInt(q.get('limit') || '20', 10) || 20))
  const bounds = resolveRangeBounds(range)
  const db = getBillingDb()

  const todayStart = new Date().toISOString().slice(0, 10) + ' 00:00:00'
  const totalUsers = Number(db.prepare('SELECT COUNT(*) AS cnt FROM users').get()?.cnt || 0)
  const todayNewUsers = Number(
    db.prepare('SELECT COUNT(*) AS cnt FROM users WHERE created_at >= ?').get(todayStart)?.cnt || 0,
  )

  const activeUsersRow = bounds.from
    ? db.prepare('SELECT COUNT(DISTINCT user_id) AS cnt FROM usage_events WHERE created_at >= ?').get(bounds.from)
    : db.prepare('SELECT COUNT(DISTINCT user_id) AS cnt FROM usage_events').get()
  const activeCreators = Number(activeUsersRow?.cnt || 0)

  const payingRow = db
    .prepare("SELECT COUNT(DISTINCT user_id) AS cnt, COALESCE(SUM(amount_cny), 0) AS total_cny FROM payment_orders WHERE status = 'paid'")
    .get()
  const payingUsers = Number(payingRow?.cnt || 0)
  const totalPaidCny = Number(payingRow?.total_cny || 0)
  const paidConversionPct = totalUsers > 0 ? round2((payingUsers / totalUsers) * 100) : 0
  const arppuCny = payingUsers > 0 ? round2(totalPaidCny / payingUsers) : 0

  const searchWhere = search ? 'WHERE (u.email LIKE ? OR CAST(u.id AS TEXT) = ?)' : ''
  const searchParams = search ? [`%${search}%`, search] : []

  const periodCond = bounds.from ? 'AND ue.created_at >= ?' : ''
  const periodParams = bounds.from ? [bounds.from] : []

  const rows = db
    .prepare(
      `SELECT
        u.id AS user_id,
        u.email,
        u.role,
        u.created_at,
        COALESCE(w.balance_micro, 0) AS balance_micro,
        COALESCE((SELECT SUM(po.amount_cny) FROM payment_orders po WHERE po.user_id = u.id AND po.status = 'paid'), 0) AS total_recharged_cny,
        COALESCE((SELECT SUM(ue.total_micro) FROM usage_events ue WHERE ue.user_id = u.id ${periodCond}), 0) AS period_spent_micro,
        COALESCE((SELECT SUM(ue2.total_micro) FROM usage_events ue2 WHERE ue2.user_id = u.id), 0) AS total_spent_micro,
        (SELECT MAX(ue3.created_at) FROM usage_events ue3 WHERE ue3.user_id = u.id) AS last_active_at
       FROM users u
       LEFT JOIN wallets w ON w.user_id = u.id
       ${searchWhere}
       ORDER BY period_spent_micro DESC, total_spent_micro DESC, u.id ASC
       LIMIT ?`,
    )
    .all(...periodParams, ...searchParams, limit)

  const topUsers = rows.map((r) => ({
    user_id: r.user_id,
    email: r.email,
    role: r.role || 'member',
    balance_credits: round3(creditsFromMicro(r.balance_micro)),
    total_recharged_cny: round2(r.total_recharged_cny),
    period_spent_credits: round3(creditsFromMicro(r.period_spent_micro)),
    total_spent_credits: round3(creditsFromMicro(r.total_spent_micro)),
    last_active_at: r.last_active_at || r.created_at,
    created_at: r.created_at,
  }))

  sendJson(res, 200, {
    ok: true,
    range,
    growth: {
      total_users: totalUsers,
      today_new_users: todayNewUsers,
      active_creators: activeCreators,
      paying_users: payingUsers,
      paid_conversion_pct: paidConversionPct,
      arppu_cny: arppuCny,
    },
    top_users: topUsers,
  })
}

export async function handleAdminOpsHttp(req, res, url, readJson) {
  const pathname = String(url || '').split('?')[0]
  if (pathname !== '/api/admin/ops' && !pathname.startsWith('/api/admin/ops/')) {
    return false
  }

  // 严格权限红线：未登录 401、非管理员 403
  const admin = requireAdmin(req, res)
  if (!admin) return true

  const q = new URL(req.url || url, 'http://x').searchParams

  try {
    if (pathname === '/api/admin/ops/overview' && req.method === 'GET') {
      await handleOverview(req, res, q)
      return true
    }

    if (pathname === '/api/admin/ops/reconcile' && req.method === 'GET') {
      await handleReconcile(req, res, q)
      return true
    }

    if (pathname === '/api/admin/ops/ledger.csv' && req.method === 'GET') {
      handleLedgerCsv(req, res, q)
      return true
    }

    if (pathname === '/api/admin/ops/users' && req.method === 'GET') {
      handleUsers(req, res, q)
      return true
    }

    if (pathname === '/api/admin/ops/alert-threshold' && req.method === 'PUT') {
      const body = await readJson(req)
      const val = Number(body?.alert_threshold_usd)
      if (!Number.isFinite(val) || val < 0 || val > 1_000_000) {
        sendJson(res, 400, { ok: false, message: '预警阈值必须为 0 ~ 1,000,000 之间的有效数字' })
        return true
      }
      patchBillingSettings({ ops_channel_alert_usd: round2(val) })
      sendJson(res, 200, { ok: true, alert_threshold_usd: round2(val) })
      return true
    }

    if (pathname === '/api/admin/ops/alert-config' && req.method === 'GET') {
      sendJson(res, 200, { ok: true, config: getChannelAlertConfig() })
      return true
    }

    if (pathname === '/api/admin/ops/alert-config' && req.method === 'PUT') {
      const body = await readJson(req)
      const patch = {}
      if (body?.enabled !== undefined) {
        patch.ops_alert_enabled = Boolean(body.enabled)
      }
      if (body?.threshold_usd !== undefined) {
        const val = Number(body.threshold_usd)
        if (!Number.isFinite(val) || val < 0 || val > 1_000_000) {
          sendJson(res, 400, { ok: false, message: '预警阈值必须为 0 ~ 1,000,000 之间的有效数字' })
          return true
        }
        patch.ops_channel_alert_usd = round2(val)
      }
      if (body?.alert_email !== undefined) {
        const mail = String(body.alert_email || '').trim()
        if (mail && !mail.includes('@')) {
          sendJson(res, 400, { ok: false, message: '接收邮箱格式不正确' })
          return true
        }
        patch.ops_alert_email = mail
      }
      if (body?.cooldown_hours !== undefined) {
        const hours = Number(body.cooldown_hours)
        if (!Number.isFinite(hours) || hours < 1 || hours > 168) {
          sendJson(res, 400, { ok: false, message: '冷却时间必须为 1 ~ 168 小时' })
          return true
        }
        patch.ops_alert_cooldown_hours = Math.round(hours)
      }
      patchBillingSettings(patch)
      sendJson(res, 200, { ok: true, config: getChannelAlertConfig() })
      return true
    }

    if (pathname === '/api/admin/ops/alert-test' && req.method === 'POST') {
      const body = await readJson(req).catch(() => ({}))
      const cfg = getChannelAlertConfig()
      const to = String(body?.alert_email || cfg.alert_email || admin.email || '').trim()
      if (!to || !to.includes('@')) {
        sendJson(res, 400, { ok: false, message: '请先填写有效的接收邮箱' })
        return true
      }
      const ch = await getChannelStatus(false)
      const nowIso = new Date().toISOString()
      const subject = '【蓝豆芽告警测试】上游渠道余额预警通道验证'
      const text = [
        '这是一封来自蓝豆芽「财务对账中心」的测试告警邮件，用于验证 SMTP 告警通道。',
        `渠道：${ch.channel_name || 'APIMart 主渠道'}`,
        `当前余额：${ch.balance_usd != null ? `$${Number(ch.balance_usd).toFixed(4)} USD` : '暂不可用'}`,
        `当前预警阈值：$${Number(cfg.threshold_usd).toFixed(2)} USD`,
        `发送时间：${nowIso}`,
      ].join('\n')
      const out = await sendSystemEmail({ to, subject, text })
      sendJson(res, 200, { ok: true, to, driver: out.driver, sent_at: nowIso })
      return true
    }

    sendJson(res, 404, { ok: false, message: '未知运营对账接口' })
    return true
  } catch (err) {
    const status = err?.status || 500
    sendJson(res, status, {
      ok: false,
      message: sanitizeErrorMessage(err),
    })
    return true
  }
}
