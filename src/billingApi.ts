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