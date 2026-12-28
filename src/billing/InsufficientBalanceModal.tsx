import React, { useEffect, useState } from 'react'
import { AlertTriangle, CheckCircle2, RefreshCw, Sparkles, X } from 'lucide-react'
import {
  fetchUserWallet,
  formatBillingAmount,
  formatBillingExact,
} from './BalanceBadge'
import './userBilling.css'

export interface InsufficientBalanceModalProps {
  open: boolean
  /** 当前可用余额（元） */
  availableBalance: number
  /** 本次预估费用（元） */
  estimatedCost: number
  /** 可选：触发拦截的操作名称，如「生成 4 张分镜图」或「Seedance 视频生成」 */
  actionLabel?: string
  currencySymbol?: string
  /** 关闭弹窗回调 */
  onClose: () => void
  /** 点击「去充值」回调（可打开充值弹窗或跳转充值页） */
  onRecharge: () => void
  /** 点击「充值后一键重试」回调 */
  onRetry: () => Promise<void> | void
  /** 可选：刷新最新余额的函数；未传时默认请求 /api/billing/wallet */
  onRefreshBalance?: () => Promise<number | null>
}

export const InsufficientBalanceModal: React.FC<InsufficientBalanceModalProps> = ({
  open,
  availableBalance,
  estimatedCost,
  actionLabel,
  currencySymbol = '积分',
  onClose,
  onRecharge,
  onRetry,
  onRefreshBalance,
}) => {
  const [liveBalance, setLiveBalance] = useState<number>(availableBalance)
  const [hasClickedRecharge, setHasClickedRecharge] = useState(false)
  const [busy, setBusy] = useState(false)
  const [statusMessage, setStatusMessage] = useState<string | null>(null)

  useEffect(() => {
    setLiveBalance(availableBalance)
  }, [availableBalance, open])

  useEffect(() => {
    if (!open) {
      setHasClickedRecharge(false)
      setBusy(false)
      setStatusMessage(null)
    }
  }, [open])

  useEffect(() => {
    if (!open) return
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !busy) onClose()
    }
    document.addEventListener('keydown', handleKeyDown)
    return () => document.removeEventListener('keydown', handleKeyDown)
  }, [open, busy, onClose])

  if (!open) return null

  const shortfall = Math.max(0, estimatedCost - liveBalance)
  const isSufficientNow = liveBalance >= estimatedCost

  const handleRechargeClick = () => {
    if (busy) return
    setHasClickedRecharge(true)
    setStatusMessage('完成充值后，点击「充值后一键重试」即可自动校验余额并继续。')
    onRecharge()
  }

  const handleRetryClick = async () => {
    if (busy) return
    setBusy(true)
    setStatusMessage(null)
    try {
      let latest = liveBalance
      if (onRefreshBalance) {
        const refreshed = await onRefreshBalance()
        if (typeof refreshed === 'number' && Number.isFinite(refreshed)) {
          latest = refreshed
          setLiveBalance(refreshed)
        }
      } else {
        try {
          const res = await fetchUserWallet()
          if (res.wallet) {
            latest = res.wallet.available_credits
            setLiveBalance(latest)
          }
        } catch {
          // 网络异常时允许直接走 onRetry 由后端再次权威校验
        }
      }

      if (latest < estimatedCost) {
        setStatusMessage(
          `当前可用余额仍为 ${formatBillingAmount(latest, { symbol: currencySymbol })}，请确认充值到账后再试。`,
        )
        return
      }

      await onRetry()
      onClose()
    } catch (err) {
      setStatusMessage(err instanceof Error ? err.message : '重试失败，请稍后再试')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div
      className="ub-modal-backdrop"
      role="presentation"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !busy) onClose()
      }}
    >
      <div
        className="ub-modal"
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="ub-insufficient-title"
      >
        <div className="ub-modal-head">
          <div className="ub-modal-title-row">
            <div
              className={`ub-modal-danger-icon ${isSufficientNow ? 'ub-modal-ok-icon' : ''}`}
              aria-hidden="true"
            >
              {isSufficientNow ? <CheckCircle2 size={17} /> : <AlertTriangle size={17} />}
            </div>
            <div>
              <h3 id="ub-insufficient-title" className="ub-modal-title">
                {isSufficientNow ? '余额已充足，可立即重试' : '当前余额不足，无法发起调用'}
              </h3>
              {actionLabel && <p className="ub-modal-desc">触发操作：{actionLabel}</p>}
            </div>
          </div>
          <button
            type="button"
            className="ub-btn ub-btn-ghost ub-btn-icon"
            onClick={onClose}
            disabled={busy}
            title="关闭 (Esc)"
            aria-label="关闭"
          >
            <X size={15} aria-hidden="true" />
          </button>
        </div>

        <div className="ub-modal-body">
          <div className="ub-compare-box">
            <div className="ub-compare-row">
              <span className="ub-compare-label">当前可用余额</span>
              <span
                className={`ub-compare-val ${isSufficientNow ? 'is-ok' : 'is-danger'}`}
                title={`精确值：${formatBillingExact(liveBalance, currencySymbol)}`}
              >
                {formatBillingAmount(liveBalance, { symbol: currencySymbol })}
              </span>
            </div>

            <div className="ub-compare-row">
              <span className="ub-compare-label">本次预估费用</span>
              <span
                className="ub-compare-val"
                title={`精确值：${formatBillingExact(estimatedCost, currencySymbol)}`}
              >
                {formatBillingAmount(estimatedCost, { symbol: currencySymbol })}
              </span>
            </div>

            {!isSufficientNow && (
              <>
                <div className="ub-compare-divider" />
                <div className="ub-compare-row">
                  <span className="ub-compare-label">至少还需补足</span>
                  <span
                    className="ub-compare-val is-warn"
                    title={`精确差额：${formatBillingExact(shortfall, currencySymbol)}`}
                  >
                    {formatBillingAmount(shortfall, { symbol: currencySymbol })}
                  </span>
                </div>
              </>
            )}
          </div>

          <div className={`ub-modal-hint ${isSufficientNow ? 'is-ok' : ''}`} role="status">
            <span>
              {statusMessage ||
                '调用仅按实际成功用量扣费；若上游异常或超时，预扣金额将自动全额退还。'}
            </span>
          </div>
        </div>

        <div className="ub-modal-foot">
          <button type="button" className="ub-btn ub-btn-ghost" onClick={onClose} disabled={busy}>
            暂不处理
          </button>

          {!isSufficientNow && (
            <button
              type="button"
              className={`ub-btn ${hasClickedRecharge ? '' : 'ub-btn-primary'}`}
              onClick={handleRechargeClick}
              disabled={busy}
            >
              <Sparkles size={13} aria-hidden="true" />
              <span>去充值</span>
            </button>
          )}

          <button
            type="button"
            className={`ub-btn ${hasClickedRecharge || isSufficientNow ? 'ub-btn-primary' : ''}`}
            onClick={() => void handleRetryClick()}
            disabled={busy}
          >
            <RefreshCw size={13} className={busy ? 'ub-spin' : ''} aria-hidden="true" />
            <span>{busy ? '校验并重试中...' : '充值后一键重试'}</span>
          </button>
        </div>
      </div>
    </div>
  )
}

export default InsufficientBalanceModal
