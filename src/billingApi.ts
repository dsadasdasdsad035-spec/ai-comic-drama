export type BillingUserRole = 'admin' | 'member'

export type BillingUser = {
  id: number | string
  email: string
  email_verified: boolean
  role: BillingUserRole
  isAdmin: boolean
  is_admin?: boolean
}

export function resolveUserIsAdmin(
  rawUser: Record<string, unknown> | null | undefined,
  topLevel?: Record<string, unknown> | null,
): boolean {
  const check = (obj?: Record<string, unknown> | null): boolean | undefined => {
    if (!obj) return undefined
    if (typeof obj.role === 'string' && obj.role.trim()) {
      const r = obj.role.trim().toLowerCase()
      if (r === 'admin') return true
      if (r === 'member' || r === 'user') {
        if (obj.isAdmin === true || obj.is_admin === true || obj.is_admin === 1) return true
        return false
      }
    }
    if (typeof obj.isAdmin === 'boolean') return obj.isAdmin
    if (typeof obj.is_admin === 'boolean') return obj.is_admin
    if (typeof obj.is_admin === 'number') return obj.is_admin !== 0
    return undefined
  }
  const fromUser = check(rawUser)
  if (fromUser !== undefined) return fromUser
  const fromTop = check(topLevel)
  if (fromTop !== undefined) return fromTop
  return false
}

export function normalizeBillingUser(
  rawUser: unknown,
  topLevel?: Record<string, unknown> | null,
): BillingUser | null {
  if (!rawUser || typeof rawUser !== 'object') return null
  const rec = rawUser as Record<string, unknown>
  const isAdmin = resolveUserIsAdmin(rec, topLevel)
  const role: BillingUserRole = isAdmin ? 'admin' : 'member'
  return {
    id: typeof rec.id === 'number' || typeof rec.id === 'string' ? rec.id : '',
    email: typeof rec.email === 'string' ? rec.email : '',
    email_verified: Boolean(rec.email_verified ?? rec.emailVerified),
    role,
    isAdmin,
    is_admin: isAdmin,
  }
}

export function isBillingAdmin(user?: Partial<BillingUser> | null): boolean {
  if (!user) return false
  return resolveUserIsAdmin(user as Record<string, unknown>)
}

export type BillingWallet = {
  credits: number
  available_credits: number
}

export type RechargePack = {
  id: string
  title: string
  price_cny: number
  credits_total: number
  credits_bonus?: number
}

async function billJson<T>(path: string, init?: RequestInit): Promise<T> {
  const r = await fetch(path, { ...init, credentials: 'include' })
  const j = await r.json().catch(() => ({}))
  if (!r.ok || j.ok === false) {
    throw new Error(j.message || `请求失败 ${r.status}`)
  }
  return j as T
}

export async function fetchAuthMe(): Promise<{
  user: BillingUser | null
  role: BillingUserRole
  isAdmin: boolean
  wallet?: BillingWallet
  /** 计费开关：前端闸门据此与服务端 guard 用同一边界判断是否要求登录 */
  billingEnabled?: boolean
}> {
  const raw = await billJson<Record<string, unknown>>('/api/auth/me')
  const user = normalizeBillingUser(raw.user, raw)
  const isAdmin = user ? user.isAdmin : resolveUserIsAdmin(null, raw)
  const role: BillingUserRole = isAdmin ? 'admin' : 'member'
  return {
    user,
    role,
    isAdmin,
    wallet: (raw.wallet as BillingWallet | undefined) ?? undefined,
    billingEnabled: typeof raw.billingEnabled === 'boolean' ? raw.billingEnabled : undefined,
  }
}

export async function loginBilling(email: string, password: string) {
  const raw = await billJson<Record<string, unknown>>('/api/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password }),
  })
  const user = normalizeBillingUser(raw.user, raw)
  return { user: user as BillingUser }
}

export async function registerBilling(email: string, password: string) {
  return billJson<{ email: string; email_sent?: boolean; message: string }>('/api/auth/register', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password }),
  })
}

export async function resendVerifyBilling(email: string) {
  return billJson<{ message: string }>('/api/auth/resend-verify', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email }),
  })
}

export type EmailStatus = {
  driver: string
  host: string
  port: number
  secure: boolean
  user: string
  from: string
  pass_set: boolean
}

export async function fetchEmailStatus(): Promise<EmailStatus> {
  return billJson<EmailStatus>('/api/billing/email-status')
}

export async function sendTestEmail(to: string) {
  return billJson<{ message: string }>('/api/billing/email-test', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ to }),
  })
}

export async function logoutBilling() {
  return billJson('/api/auth/logout', { method: 'POST' })
}

export async function fetchRechargePacks(): Promise<RechargePack[]> {
  const j = await billJson<{ packs: RechargePack[] }>('/api/billing/packs')
  return j.packs
}

export const CUSTOM_RECHARGE_PACK_ID = 'custom'
export const CUSTOM_RECHARGE_MIN_CNY = 0.1
export const CUSTOM_RECHARGE_MAX_CNY = 50000

/** 自定义金额预计到账积分（按 ¥7.00 = 10 积分，零赠送，保留两位小数） */
export function calcCustomRechargeCredits(amountCny: number): number {
  if (!Number.isFinite(amountCny) || amountCny <= 0) return 0
  return Math.round((amountCny / 7) * 10 * 100) / 100
}

export type StartRechargeOptions = {
  returnUrl?: string
  customAmountCny?: number
}

export async function startRecharge(
  packId: string,
  returnUrlOrOptions?: string | StartRechargeOptions,
  customAmountCnyArg?: number,
) {
  const opts: StartRechargeOptions =
    typeof returnUrlOrOptions === 'string'
      ? { returnUrl: returnUrlOrOptions, customAmountCny: customAmountCnyArg }
      : {
          returnUrl: returnUrlOrOptions?.returnUrl,
          customAmountCny: returnUrlOrOptions?.customAmountCny ?? customAmountCnyArg,
        }
  const resolvedReturnUrl =
    opts.returnUrl || (typeof window !== 'undefined' ? window.location.href : undefined)
  const payload: {
    packId: string
    returnUrl?: string
    customAmountCny?: number
  } = {
    packId,
    returnUrl: resolvedReturnUrl,
  }
  if (
    packId === CUSTOM_RECHARGE_PACK_ID &&
    typeof opts.customAmountCny === 'number' &&
    Number.isFinite(opts.customAmountCny)
  ) {
    payload.customAmountCny = opts.customAmountCny
  }
  return billJson<{
    url_qrcode?: string
    url?: string
    trade_order_id: string
    credits?: number
    amount_cny?: number
  }>('/api/billing/recharge', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  })
}

export type RechargeOrderStatus = 'pending' | 'paid' | 'failed' | 'closed'

export async function fetchRechargeOrderStatus(tradeOrderId: string) {
  return billJson<{ status: RechargeOrderStatus; credits: number; paid_at?: string | null }>(
    `/api/billing/order?trade_order_id=${encodeURIComponent(tradeOrderId)}`,
  )
}

export async function fetchLedger(limit = 30) {
  return billJson<{ entries: unknown[] }>(`/api/billing/ledger?limit=${limit}`)
}

export async function fetchBillingSettingsAdmin() {
  return billJson<{ settings: Record<string, unknown> }>('/api/billing/settings')
}

export async function patchBillingSettingsAdmin(patch: Record<string, unknown>) {
  return billJson<{ settings: Record<string, unknown> }>('/api/billing/settings', {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(patch),
  })
}

export type AdjustBalanceDirection = 'increase' | 'decrease'

export type AdjustBalanceResult = {
  ok: true
  ledger_id: number
  user_id: number
  direction: AdjustBalanceDirection
  amount_credits: number
  delta_credits: number
  previous_credits: number
  balance_after_credits: number
  reason: string
  wallet: BillingWallet & {
    balance_micro?: number
    hold_micro?: number
    available_micro?: number
  }
}

export async function adjustAdminBalance(params: {
  direction: AdjustBalanceDirection
  amount: number
  reason?: string
  userId?: number
}): Promise<AdjustBalanceResult> {
  return billJson<AdjustBalanceResult>('/api/billing/admin/adjust-balance', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      direction: params.direction,
      amount: params.amount,
      reason: params.reason?.trim() || '管理员手工调账',
      ...(params.userId ? { userId: params.userId } : {}),
    }),
  })
}

export type SyncChannelBalanceResult = {
  ok: true
  channel: string
  channel_balance_usd: number
  channel_balance_cny: number
  credits_per_usd: number
  fx_usd_cny: number
  previous_credits: number
  synced_credits: number
  delta_credits: number
  ledger_id: number
  synced_at: string
  wallet: BillingWallet & {
    balance_micro?: number
    hold_micro?: number
    available_micro?: number
  }
}

export async function syncAdminChannelBalance(): Promise<SyncChannelBalanceResult> {
  return billJson<SyncChannelBalanceResult>('/api/billing/admin/sync-channel-balance', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({}),
  })
}

export type ReconcileReport = {
  ok: boolean
  issues: string[]
  totals: { gifted_credits: number; recharged_credits: number; consumed_credits: number }
  channel: { platform_apimart_credits_owed: number; note: string }
  user_available_credits?: number
}

export async function fetchReconciliationReport() {
  return billJson<{ report: ReconcileReport }>('/api/billing/reconcile')
}

export type AdminOpsRange = 'today' | '7d' | '30d' | 'all'

export type AdminOpsChannelStatus = {
  channel: string
  channel_name: string
  currency?: 'USD' | 'CNY'
  status: 'healthy' | 'low' | 'unavailable'
  balance_usd: number | null
  balance_cny: number | null
  remain_credits?: number | null
  used_balance_usd?: number | null
  used_credits?: number | null
  fx_usd_cny?: number
  today_cost_usd: number
  today_cost_cny: number
  avg_daily_cost_usd: number
  estimated_days_left: number | null
  alert_threshold_usd: number
  alert_threshold_cny: number
  is_low_balance: boolean
  fetched_at: string
  error: string | null
}

export type AdminOpsCostSource = 'channel_usage' | 'local_estimate'

export type AdminOpsOverviewResponse = {
  ok: true
  range: AdminOpsRange
  fx_usd_cny: number
  cost_source?: AdminOpsCostSource
  cost_source_error?: string | null
  channel: AdminOpsChannelStatus
  usage_reconcile?: {
    cost_source: AdminOpsCostSource
    cost_source_error?: string | null
    local_usage_credits: number
    local_usage_cny: number
    channel_usage_credits: number | null
    channel_usage_usd: number | null
    channel_usage_cny: number | null
    diff_credits: number | null
    diff_cny: number | null
  }
  kpis: {
    recharge_revenue_cny: number
    recharge_orders_count: number
    recharge_growth_pct: number | null
    usage_revenue_cny: number
    usage_credits: number
    upstream_cost_cny: number
    upstream_cost_usd: number
    gross_profit_cny: number
    gross_margin_pct: number
  }
  daily_trend: Array<{
    date: string
    revenue_cny: number
    cost_cny: number
    profit_cny: number
    recharge_cny: number
  }>
  capability_breakdown: Array<{
    key: 'video' | 'image' | 'audio' | 'music' | 'text'
    label: string
    credits: number
    calls: number
    share_pct: number
  }>
  daily_users: Array<{
    date: string
    new_users: number
    active_users: number
  }>
  top_models: Array<{
    model: string
    capability: string
    capability_label: string
    credits: number
    calls: number
    share_pct: number
  }>
}

export type AdminOpsLedgerItem = {
  id: number
  user_id: number
  user_email: string
  type: string
  model: string
  capability: string
  amount_credits: number
  balance_after_credits: number
  upstream_cost_cny: number | null
  ref_type: string
  ref_id: string
  reason: string
  is_large: boolean
  is_refund: boolean
  created_at: string
}

export type AdminOpsReconcileResponse = {
  ok: true
  fx_usd_cny: number
  reconciliation: {
    status: 'balanced' | 'mismatch'
    cost_source?: AdminOpsCostSource
    cost_source_error?: string | null
    diff_credits: number
    total_inflow_credits: number
    total_inflow_cny: number
    total_recharge_cny: number
    total_adjust_credits: number
    total_liability_credits: number
    total_liability_cny: number
    total_held_credits: number
    upstream_balance_usd: number | null
    upstream_balance_cny: number | null
    upstream_status: 'healthy' | 'low' | 'unavailable'
    local_usage_30d_credits?: number
    local_usage_30d_cny?: number
    channel_usage_30d_credits?: number | null
    channel_usage_30d_usd?: number | null
    channel_usage_30d_cny?: number | null
    usage_diff_30d_credits?: number | null
    usage_diff_30d_cny?: number | null
  }
  ledger: {
    page: number
    pageSize: number
    total: number
    items: AdminOpsLedgerItem[]
  }
}

export type AdminOpsTopUser = {
  user_id: number
  email: string
  role: string
  balance_credits: number
  total_recharged_cny: number
  period_spent_credits: number
  total_spent_credits: number
  last_active_at: string
  created_at: string
}

export type AdminOpsUsersResponse = {
  ok: true
  range: AdminOpsRange
  growth: {
    total_users: number
    today_new_users: number
    active_creators: number
    paying_users: number
    paid_conversion_pct: number
    arppu_cny: number
  }
  top_users: AdminOpsTopUser[]
}

export async function fetchAdminOpsOverview(
  range: AdminOpsRange = '7d',
  refresh = false,
): Promise<AdminOpsOverviewResponse> {
  const qs = new URLSearchParams({ range })
  if (refresh) qs.set('refresh', '1')
  return billJson<AdminOpsOverviewResponse>(`/api/admin/ops/overview?${qs.toString()}`)
}

export async function updateAdminOpsAlertThreshold(alertThresholdUsd: number) {
  return billJson<{ ok: true; alert_threshold_usd: number }>('/api/admin/ops/alert-threshold', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ alert_threshold_usd: alertThresholdUsd }),
  })
}

export type AdminOpsAlertConfig = {
  enabled: boolean
  threshold_usd: number
  threshold_cny: number
  alert_email: string
  cooldown_hours: number
  last_alert_at: string | null
  email_driver: string
}

export async function fetchAdminOpsAlertConfig(): Promise<{ ok: true; config: AdminOpsAlertConfig }> {
  return billJson<{ ok: true; config: AdminOpsAlertConfig }>('/api/admin/ops/alert-config')
}

export async function updateAdminOpsAlertConfig(patch: {
  enabled?: boolean
  threshold_usd?: number
  alert_email?: string
  cooldown_hours?: number
}): Promise<{ ok: true; config: AdminOpsAlertConfig }> {
  return billJson<{ ok: true; config: AdminOpsAlertConfig }>('/api/admin/ops/alert-config', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(patch),
  })
}

export async function sendAdminOpsAlertTest(alertEmail?: string) {
  return billJson<{ ok: true; to: string; driver: string; sent_at: string }>('/api/admin/ops/alert-test', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(alertEmail ? { alert_email: alertEmail } : {}),
  })
}

export async function fetchAdminOpsReconcile(params?: {
  q?: string
  type?: string
  model?: string
  onlyAnomaly?: string
  page?: number
  pageSize?: number
}): Promise<AdminOpsReconcileResponse> {
  const qs = new URLSearchParams()
  if (params?.q) qs.set('q', params.q)
  if (params?.type && params.type !== 'all') qs.set('type', params.type)
  if (params?.model) qs.set('model', params.model)
  if (params?.onlyAnomaly) qs.set('onlyAnomaly', params.onlyAnomaly)
  if (params?.page) qs.set('page', String(params.page))
  if (params?.pageSize) qs.set('pageSize', String(params.pageSize))
  return billJson<AdminOpsReconcileResponse>(`/api/admin/ops/reconcile?${qs.toString()}`)
}

export function buildAdminOpsLedgerCsvUrl(params?: {
  q?: string
  type?: string
  model?: string
  onlyAnomaly?: string
}): string {
  const qs = new URLSearchParams()
  if (params?.q) qs.set('q', params.q)
  if (params?.type && params.type !== 'all') qs.set('type', params.type)
  if (params?.model) qs.set('model', params.model)
  if (params?.onlyAnomaly) qs.set('onlyAnomaly', params.onlyAnomaly)
  const suffix = qs.toString()
  return suffix ? `/api/admin/ops/ledger.csv?${suffix}` : '/api/admin/ops/ledger.csv'
}

export async function fetchAdminOpsUsers(params?: {
  range?: AdminOpsRange
  q?: string
  limit?: number
}): Promise<AdminOpsUsersResponse> {
  const qs = new URLSearchParams()
  if (params?.range) qs.set('range', params.range)
  if (params?.q) qs.set('q', params.q)
  if (params?.limit) qs.set('limit', String(params.limit))
  return billJson<AdminOpsUsersResponse>(`/api/admin/ops/users?${qs.toString()}`)
}
