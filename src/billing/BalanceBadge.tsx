import React, { useCallback, useEffect, useRef, useState } from 'react'
import { AlertTriangle, Check, LogIn, ReceiptText, RefreshCw, Sparkles, Wallet } from 'lucide-react'
import { syncAdminChannelBalance } from '../billingApi'
import './userBilling.css'

export interface UserWalletSummary {
  balance_micro: number
  hold_micro: number
  available_micro: number
  credits: number
  available_credits: number
  today_spent?: number
  today_spent_micro?: number
}

export interface AuthMeResponse {
  ok?: boolean
  role?: 'admin' | 'member' | string
  isAdmin?: boolean
  is_admin?: boolean
  user?: {
    id: string | number
    email?: string
    email_verified?: boolean
    role?: 'admin' | 'member' | string
    isAdmin?: boolean
    is_admin?: boolean
  } | null
  wallet?: UserWalletSummary | null
  billingEnabled?: boolean
}

export const MICRO_PER_UNIT = 1_000_000
export const DEFAULT_LOW_BALANCE_THRESHOLD = 2.0

/** 按规范格式化积分/金额：默认以「积分」展示，支持传 currencySymbol（如 '¥'）前缀兼容 */
export function formatBillingAmount(
  amount: number,
  options?: { symbol?: string; showSign?: boolean },
): string {
  const symbol = options?.symbol ?? '积分'
  const isSuffixUnit = symbol === '积分' || symbol === 'Credits' || symbol === 'credits'
  const showSign = options?.showSign ?? false
  const safe = Number.isFinite(amount) ? amount : 0
  const abs = Math.abs(safe)
  const sign = safe < 0 ? '-' : showSign && safe > 0 ? '+' : ''

  if (abs === 0) return isSuffixUnit ? `${sign}0.00 ${symbol}` : `${sign}${symbol}0.00`
  if (abs < 0.0001) return isSuffixUnit ? `${sign}< 0.0001 ${symbol}` : `${sign}< ${symbol}0.0001`
  if (abs < 0.01) return isSuffixUnit ? `${sign}${abs.toFixed(4)} ${symbol}` : `${sign}${symbol}${abs.toFixed(4)}`
  return isSuffixUnit ? `${sign}${abs.toFixed(2)} ${symbol}` : `${sign}${symbol}${abs.toFixed(2)}`
}

/** 悬浮 title 展示内部 6 位小数精确值 */
export function formatBillingExact(amount: number, symbol = '积分'): string {
  const safe = Number.isFinite(amount) ? amount : 0
  const sign = safe < 0 ? '-' : ''
  const isSuffixUnit = symbol === '积分' || symbol === 'Credits' || symbol === 'credits'
  return isSuffixUnit
    ? `${sign}${Math.abs(safe).toFixed(6)} ${symbol}`
    : `${sign}${symbol}${Math.abs(safe).toFixed(6)}`
}

export function microToAmount(micro?: number | null): number {
  const n = Number(micro ?? 0)
  return Number.isFinite(n) ? n / MICRO_PER_UNIT : 0
}

export async function fetchUserWallet(): Promise<{
  loggedIn: boolean
  wallet: UserWalletSummary | null
  userEmail?: string
}> {
  const res = await fetch('/api/billing/wallet', { credentials: 'include' })
  if (res.status === 401 || res.status === 403) {
    return { loggedIn: false, wallet: null }
  }
  if (!res.ok) {
    throw new Error(`获取余额失败 (${res.status})`)
  }
  const data = (await res.json()) as { ok?: boolean; wallet?: UserWalletSummary }
  return {
    loggedIn: true,
    wallet: data.wallet ?? null,
  }
}

export async function fetchAuthWallet(): Promise<{
  loggedIn: boolean
  wallet: UserWalletSummary | null
  userEmail?: string
  isAdmin: boolean
}> {
  const res = await fetch('/api/auth/me', { credentials: 'include' })
  if (res.status === 401 || res.status === 403) {
    return { loggedIn: false, wallet: null, isAdmin: false }
  }
  if (!res.ok) {
    const fallback = await fetchUserWallet()
    return { ...fallback, isAdmin: false }
  }
  const data = (await res.json()) as AuthMeResponse
  if (!data.user) {
    return { loggedIn: false, wallet: null, isAdmin: false }
  }
  const isAdmin = Boolean(
    data.user.role === 'admin' ||
      data.user.isAdmin === true ||
      data.user.is_admin === true ||
      data.isAdmin === true ||
      data.is_admin === true,
  )
  return {
    loggedIn: true,
    wallet: data.wallet ?? null,
    userEmail: data.user.email,
    isAdmin,
  }
}

export interface BalanceBadgeProps {
  /** 受控：是否已登录；不传则组件内部自动探测 /api/auth/me */
  isLoggedIn?: boolean
  /** 受控：是否管理员；不传则自动从 /api/auth/me 探测 */
  isAdmin?: boolean
  /** 受控：钱包汇总数据 */
  wallet?: UserWalletSummary | null
  /** 受控：用户邮箱/账号展示 */
  userEmail?: string
  /** 受控：今日消费金额（元），未传时尝试读取 wallet.today_spent */
  todaySpent?: number
  /** 低余额提醒阈值，默认 ¥2.00 */
  lowBalanceThreshold?: number
  /** 货币符号，默认 ¥ */
  currencySymbol?: string
  /** 点击「登录云端账号」回调 */
  onLogin?: () => void
  /** 点击「立即充值」回调 */
  onRecharge?: () => void
  /** 点击「消费明细」回调 */
  onOpenLedger?: () => void
  /** 外部自定义刷新回调（返回最新钱包或 void） */
  onRefresh?: () => Promise<UserWalletSummary | null | void> | void
  className?: string
}

export const BalanceBadge: React.FC<BalanceBadgeProps> = ({
  isLoggedIn: controlledLoggedIn,
  isAdmin: controlledIsAdmin,
  wallet: controlledWallet,
  userEmail: controlledEmail,
  todaySpent: controlledTodaySpent,
  lowBalanceThreshold = DEFAULT_LOW_BALANCE_THRESHOLD,
  currencySymbol = '积分',
  onLogin,
  onRecharge,
  onOpenLedger,
  onRefresh,
  className = '',
}) => {
  const [open, setOpen] = useState(false)
  const [loading, setLoading] = useState(false)
  const [syncing, setSyncing] = useState(false)
  const [syncMessage, setSyncMessage] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [internalLoggedIn, setInternalLoggedIn] = useState<boolean>(controlledLoggedIn ?? false)
  const [internalIsAdmin, setInternalIsAdmin] = useState<boolean>(controlledIsAdmin ?? false)
  const [internalWallet, setInternalWallet] = useState<UserWalletSummary | null>(controlledWallet ?? null)
  const [internalEmail, setInternalEmail] = useState<string | undefined>(controlledEmail)

  const wrapRef = useRef<HTMLDivElement>(null)

  const loggedIn = controlledLoggedIn !== undefined ? controlledLoggedIn : internalLoggedIn
  const isAdmin = controlledIsAdmin !== undefined ? controlledIsAdmin : internalIsAdmin
  const wallet = controlledWallet !== undefined ? controlledWallet : internalWallet
  const userEmail = controlledEmail !== undefined ? controlledEmail : internalEmail

  const loadWallet = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      if (onRefresh) {
        const res = await onRefresh()
        if (res && controlledWallet === undefined) {
          setInternalWallet(res)
          setInternalLoggedIn(true)
        }
        return
      }
      const result = await fetchAuthWallet()
      setInternalLoggedIn(result.loggedIn)
      setInternalIsAdmin(result.isAdmin)
      setInternalWallet(result.wallet)
      if (result.userEmail) setInternalEmail(result.userEmail)
    } catch (err) {
      setError(err instanceof Error ? err.message : '刷新余额失败')
    } finally {
      setLoading(false)
    }
  }, [onRefresh, controlledWallet])

  const handleSyncChannelBalance = useCallback(async () => {
    setSyncing(true)
    setError(null)
    setSyncMessage(null)
    try {
      const res = await syncAdminChannelBalance()
      const nextWallet: UserWalletSummary = {
        balance_micro: Number(res.wallet?.balance_micro ?? Math.round(res.synced_credits * MICRO_PER_UNIT)),
        hold_micro: Number(res.wallet?.hold_micro ?? 0),
        available_micro: Number(res.wallet?.available_micro ?? Math.round(res.synced_credits * MICRO_PER_UNIT)),
        credits: res.wallet?.credits ?? res.synced_credits,
        available_credits: res.wallet?.available_credits ?? res.synced_credits,
      }
      if (controlledWallet === undefined) {
        setInternalWallet(nextWallet)
      }
      setSyncMessage(
        `已同步渠道余额 $${res.channel_balance_usd.toFixed(2)} → ${formatBillingAmount(res.synced_credits, { symbol: currencySymbol })}`,
      )
      window.dispatchEvent(new CustomEvent('sb:billing-wallet-updated', { detail: nextWallet }))
      if (onRefresh) {
        await onRefresh()
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : '同步渠道余额失败')
    } finally {
      setSyncing(false)
    }
  }, [controlledWallet, currencySymbol, onRefresh])

  useEffect(() => {
    if (controlledLoggedIn === undefined && controlledWallet === undefined) {
      void loadWallet()
    } else if (controlledLoggedIn && controlledIsAdmin === undefined) {
      void fetchAuthWallet()
        .then((result) => {
          setInternalIsAdmin(result.isAdmin)
          if (controlledWallet === undefined && result.wallet) {
            setInternalWallet(result.wallet)
          }
        })
        .catch(() => {})
    }
  }, [controlledLoggedIn, controlledIsAdmin, controlledWallet, loadWallet])

  useEffect(() => {
    const onWalletUpdated = (ev: Event) => {
      const detail = (ev as CustomEvent<UserWalletSummary | undefined>).detail
      if (detail && controlledWallet === undefined) {
        setInternalWallet(detail)
      } else {
        void loadWallet()
      }
    }
    window.addEventListener('sb:billing-wallet-updated', onWalletUpdated)
    return () => window.removeEventListener('sb:billing-wallet-updated', onWalletUpdated)
  }, [controlledWallet, loadWallet])

  useEffect(() => {
    if (!open) return
    const handlePointerDown = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) {
        setOpen(false)
      }
    }
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false)
    }
    document.addEventListener('mousedown', handlePointerDown)
    document.addEventListener('keydown', handleKeyDown)
    return () => {
      document.removeEventListener('mousedown', handlePointerDown)
      document.removeEventListener('keydown', handleKeyDown)
    }
  }, [open])

  if (!loggedIn) {
    return (
      <div className={`ub-badge-wrap ${className}`.trim()}>
        <button
          type="button"
          className="ub-badge-trigger is-guest"
          onClick={onLogin}
          title="登录云端账号以同步余额与计费账单"
        >
          <LogIn size={13} aria-hidden="true" />
          <span>登录云端账号</span>
        </button>
      </div>
    )
  }

  const available =
    wallet?.available_credits !== undefined
      ? wallet.available_credits
      : microToAmount(wallet?.available_micro ?? wallet?.balance_micro)
  const held = microToAmount(wallet?.hold_micro)
  const todaySpent =
    controlledTodaySpent !== undefined
      ? controlledTodaySpent
      : wallet?.today_spent !== undefined
        ? wallet.today_spent
        : wallet?.today_spent_micro !== undefined
          ? microToAmount(wallet.today_spent_micro)
          : undefined

  const isLow = available < lowBalanceThreshold
  const formattedAvailable = formatBillingAmount(available, { symbol: currencySymbol })
  const exactAvailable = formatBillingExact(available, currencySymbol)

  return (
    <div ref={wrapRef} className={`ub-badge-wrap ${className}`.trim()}>
      <button
        type="button"
        className={`ub-badge-trigger ${isLow ? 'is-low' : ''}`}
        onClick={() => setOpen((prev) => !prev)}
        aria-expanded={open}
        aria-haspopup="dialog"
        title={`可用余额：${exactAvailable}${isLow ? '（余额偏低，建议及时充值）' : ''}`}
      >
        {isLow ? (
          <AlertTriangle size={13} aria-hidden="true" />
        ) : (
          <Wallet size={13} aria-hidden="true" />
        )}
        <span className="ub-badge-amount">{formattedAvailable}</span>
        {isLow && <span className="ub-badge-low-tag">偏低</span>}
      </button>

      {open && (
        <div className="ub-badge-popover" role="dialog" aria-label="云端账户余额">
          <div className="ub-popover-head">
            <span className="ub-popover-label">
              <Wallet size={13} aria-hidden="true" />
              <span>{userEmail ? userEmail : '可用余额'}</span>
            </span>
            <button
              type="button"
              className="ub-btn ub-btn-ghost ub-btn-icon"
              onClick={() => void loadWallet()}
              disabled={loading}
              title="刷新余额"
              aria-label="刷新余额"
            >
              <RefreshCw size={13} className={loading ? 'ub-spin' : ''} aria-hidden="true" />
            </button>
          </div>

          <div className="ub-popover-balance-row">
            <div
              className={`ub-popover-balance ${isLow ? 'is-low' : ''}`}
              title={`精确余额：${exactAvailable}`}
            >
              {formattedAvailable}
            </div>
            {isAdmin && (
              <button
                type="button"
                className="ub-btn ub-btn-sync"
                onClick={() => void handleSyncChannelBalance()}
                disabled={syncing || loading}
                title="将管理员可用积分一键对齐至上游渠道真实余额"
              >
                <RefreshCw size={12} className={syncing ? 'ub-spin' : ''} aria-hidden="true" />
                <span>{syncing ? '同步中…' : '同步渠道余额'}</span>
              </button>
            )}
          </div>

          {syncMessage && (
            <div className="ub-popover-success" role="status">
              <Check size={13} aria-hidden="true" />
              <span>{syncMessage}</span>
            </div>
          )}

          {held > 0 && (
            <div className="ub-popover-meta">
              <span>任务预扣冻结中</span>
              <span
                className="ub-popover-meta-val"
                title={formatBillingExact(held, currencySymbol)}
              >
                {formatBillingAmount(held, { symbol: currencySymbol })}
              </span>
            </div>
          )}

          <div className="ub-popover-meta">
            <span>今日消费</span>
            <span
              className="ub-popover-meta-val"
              title={
                todaySpent !== undefined
                  ? formatBillingExact(todaySpent, currencySymbol)
                  : '暂无今日消费数据'
              }
            >
              {todaySpent !== undefined
                ? formatBillingAmount(todaySpent, { symbol: currencySymbol })
                : '--'}
            </span>
          </div>

          {isLow && (
            <div className="ub-popover-warn" role="status">
              <AlertTriangle size={13} aria-hidden="true" />
              <span>
                余额低于 {formatBillingAmount(lowBalanceThreshold, { symbol: currencySymbol })}，请及时充值
              </span>
            </div>
          )}

          {error && (
            <div className="ub-popover-error" role="alert">
              {error}
            </div>
          )}

          <div className="ub-popover-actions">
            <button
              type="button"
              className="ub-btn ub-btn-primary"
              onClick={() => {
                setOpen(false)
                onRecharge?.()
              }}
            >
              <Sparkles size={13} aria-hidden="true" />
              <span>立即充值</span>
            </button>
            <button
              type="button"
              className="ub-btn"
              onClick={() => {
                setOpen(false)
                onOpenLedger?.()
              }}
            >
              <ReceiptText size={13} aria-hidden="true" />
              <span>消费明细</span>
            </button>
          </div>
        </div>
      )}
    </div>
  )
}

export default BalanceBadge
