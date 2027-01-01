import React, { useCallback, useEffect, useRef, useState } from 'react'
import { AlertTriangle, Check, LogIn, Minus, Plus, ReceiptText, RefreshCw, SlidersHorizontal, Sparkles, Wallet } from 'lucide-react'
import { adjustAdminBalance, type AdjustBalanceDirection } from '../billingApi'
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
  const [adjustOpen, setAdjustOpen] = useState(false)
  const [adjustDirection, setAdjustDirection] = useState<AdjustBalanceDirection>('increase')
  const [adjustAmount, setAdjustAmount] = useState('')
  const [adjustReason, setAdjustReason] = useState('')
  const [adjusting, setAdjusting] = useState(false)
  const [adjustMessage, setAdjustMessage] = useState<string | null>(null)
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

  const handleAdjustBalance = useCallback(async () => {
    const parsed = Number(adjustAmount)
    if (!Number.isFinite(parsed) || parsed <= 0) {
      setError('请输入大于 0 的调账积分')
      return
    }
    setAdjusting(true)
    setError(null)
    setAdjustMessage(null)
    try {
      const res = await adjustAdminBalance({
        direction: adjustDirection,
        amount: parsed,
        reason: adjustReason.trim() || '管理员手工调账',
      })
      const nextWallet: UserWalletSummary = {
        balance_micro: Number(res.wallet?.balance_micro ?? Math.round(res.balance_after_credits * MICRO_PER_UNIT)),
        hold_micro: Number(res.wallet?.hold_micro ?? 0),
        available_micro: Number(res.wallet?.available_micro ?? Math.round(res.balance_after_credits * MICRO_PER_UNIT)),
        credits: res.wallet?.credits ?? res.balance_after_credits,
        available_credits: res.wallet?.available_credits ?? res.balance_after_credits,
      }
      if (controlledWallet === undefined) {
        setInternalWallet(nextWallet)
      }
      const sign = res.direction === 'decrease' ? '-' : '+'
      setAdjustMessage(
        `已${res.direction === 'decrease' ? '扣减' : '增加'} ${sign}${res.amount_credits.toFixed(2)} 积分，当前可用 ${formatBillingAmount(res.balance_after_credits, { symbol: currencySymbol })}`,
      )
      setAdjustAmount('')
      setAdjustReason('')
      setAdjustOpen(false)
      window.dispatchEvent(new CustomEvent('sb:billing-wallet-updated', { detail: nextWallet }))
      if (onRefresh) {
        await onRefresh()
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : '手工调账失败')
    } finally {
      setAdjusting(false)
    }
  }, [adjustAmount, adjustDirection, adjustReason, controlledWallet, currencySymbol, onRefresh])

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
                onClick={() => {
                  setError(null)
                  setAdjustMessage(null)
                  setAdjustOpen((prev) => !prev)
                }}
                disabled={adjusting || loading}
                title="管理员手工增加或减少积分（记入账单流水）"
              >
                <SlidersHorizontal size={12} aria-hidden="true" />
                <span>手工调账</span>
              </button>
            )}
          </div>

          {isAdmin && adjustOpen && (
            <div className="ub-adjust-form" role="region" aria-label="管理员手工调账">
              <div className="ub-adjust-seg" role="group" aria-label="调账方向">
                <button
                  type="button"
                  className={`ub-adjust-seg-btn ${adjustDirection === 'increase' ? 'is-active' : ''}`}
                  onClick={() => setAdjustDirection('increase')}
                  disabled={adjusting}
                >
                  <Plus size={12} aria-hidden="true" />
                  <span>增加</span>
                </button>
                <button
                  type="button"
                  className={`ub-adjust-seg-btn ${adjustDirection === 'decrease' ? 'is-active' : ''}`}
                  onClick={() => setAdjustDirection('decrease')}
                  disabled={adjusting}
                >
                  <Minus size={12} aria-hidden="true" />
                  <span>减少</span>
                </button>
              </div>
              <input
                type="number"
                className="ub-adjust-input"
                min="0.01"
                step="any"
                placeholder="输入积分数量（如 100）"
                value={adjustAmount}
                onChange={(e) => setAdjustAmount(e.target.value)}
                disabled={adjusting}
              />
              <input
                type="text"
                className="ub-adjust-input"
                placeholder="备注（默认：管理员手工调账）"
                value={adjustReason}
                onChange={(e) => setAdjustReason(e.target.value)}
                disabled={adjusting}
              />
              <div className="ub-adjust-actions">
                <button
                  type="button"
                  className="ub-btn ub-btn-ghost"
                  onClick={() => setAdjustOpen(false)}
                  disabled={adjusting}
                >
                  取消
                </button>
                <button
                  type="button"
                  className="ub-btn ub-btn-primary"
                  onClick={() => void handleAdjustBalance()}
                  disabled={adjusting}
                >
                  {adjusting ? '提交中…' : '确认调账'}
                </button>
              </div>
            </div>
          )}

          {adjustMessage && (
            <div className="ub-popover-success" role="status">
              <Check size={13} aria-hidden="true" />
              <span>{adjustMessage}</span>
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
