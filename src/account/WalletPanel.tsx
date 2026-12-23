/**
 * 已登录时的账号身份条 + 钱包 + 站内收款码弹窗。
 *
 * 余额是这一页唯一的视觉主角：等宽大数字 + 一条可用/冻结的比例条，
 * 其余信息（邮箱、验证状态、退出）降到次要层级。
 */
import { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import {
  CheckCircle2,
  ExternalLink,
  Loader2,
  LogOut,
  MailWarning,
  QrCode,
  RefreshCw,
  ShieldCheck,
  Snowflake,
  X,
} from 'lucide-react'
import '../billing/billing.css'
import { isBillingAdmin } from '../billingApi'
import type { ActivePaymentOrder, BillingAccount } from './useBillingAccount'
import { formatCny, formatCredits, initialOf } from './format'

export function WalletPanel({ account }: { account: BillingAccount }) {
  const { user, wallet, activePaymentOrder } = account
  if (!user) return null

  const available = wallet?.available_credits ?? 0
  const balance = wallet?.credits ?? 0
  // 冻结 = 已预扣但任务未结算的部分
  const hold = Math.max(0, balance - available)
  const ratio = balance > 0 ? Math.min(1, Math.max(0, available / balance)) : 1

  return (
    <>
      <section className="acct-panel acct-wallet" aria-label="账号信息与余额">
        <header className="acct-identity">
          <span className="acct-avatar" aria-hidden>
            {initialOf(user.email)}
          </span>
          <div className="acct-identity-main">
            <div className="acct-identity-mail" title={user.email}>
              {user.email}
            </div>
            <div className="acct-identity-meta">
              {user.email_verified ? (
                <span className="acct-badge ok">
                  <ShieldCheck size={12} aria-hidden />
                  邮箱已验证
                </span>
              ) : (
                <span className="acct-badge warn">
                  <MailWarning size={12} aria-hidden />
                  邮箱未验证
                </span>
              )}
              {isBillingAdmin(user) && <span className="acct-badge">管理员</span>}
            </div>
          </div>
          <div className="acct-identity-actions">
            {!user.email_verified && (
              <button
                type="button"
                className="btn"
                disabled={Boolean(account.busy)}
                onClick={() => void account.resendVerify()}
              >
                {account.busy === 'verify' ? '发送中…' : '重发验证邮件'}
              </button>
            )}
            <button
              type="button"
              className="btn"
              disabled={Boolean(account.busy)}
              onClick={() => void account.logout()}
            >
              <LogOut size={13} aria-hidden />
              退出
            </button>
          </div>
        </header>

        <div className="acct-balance">
          <div className="acct-balance-main">
            <span className="acct-balance-label">可用积分</span>
            <strong className="acct-balance-num" data-testid="acct-balance">
              {formatCredits(available)}
            </strong>
            <span className="acct-balance-sub">
              账户余额 {formatCredits(balance)}
              {hold > 0 && (
                <>
                  <span className="acct-dot" aria-hidden />
                  <span className="acct-hold">
                    <Snowflake size={11} aria-hidden />
                    冻结 {formatCredits(hold)}
                  </span>
                </>
              )}
            </span>
          </div>
          <div className="acct-balance-side">
            <button
              type="button"
              className="btn"
              disabled={Boolean(account.busy)}
              onClick={() => void account.refresh()}
              title="重新拉取余额与流水"
            >
              {account.busy === 'refresh' ? (
                <Loader2 size={13} className="acct-spin" aria-hidden />
              ) : (
                <RefreshCw size={13} aria-hidden />
              )}
              刷新
            </button>
          </div>
        </div>

        {/* 可用 / 余额的比例条：一眼看出有多少被冻结 */}
        <div
          className="acct-meter"
          role="img"
          aria-label={`可用占余额 ${Math.round(ratio * 100)}%`}
        >
          <span style={{ width: `${Math.round(ratio * 100)}%` }} />
        </div>
      </section>

      {activePaymentOrder && (
        <PaymentQrModal
          order={activePaymentOrder}
          onClose={account.closePaymentOrder}
          onCheckNow={account.checkPaymentOrderNow}
        />
      )}
    </>
  )
}

function PaymentQrModal({
  order,
  onClose,
  onCheckNow,
}: {
  order: ActivePaymentOrder
  onClose: () => void
  onCheckNow: () => Promise<void>
}) {
  const [imgError, setImgError] = useState(false)

  useEffect(() => {
    setImgError(false)
  }, [order.orderId, order.urlQrcode])

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        onClose()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [onClose])

  const modal = (
    <div
      className="bp-overlay bp-pay-overlay"
      role="presentation"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <div
        className="bp-modal bp-pay-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="bp-pay-modal-title"
        data-testid="payment-qr-modal"
      >
        <header className="bp-modal-header">
          <div className="bp-pay-title-wrap">
            <QrCode size={16} aria-hidden />
            <h3 id="bp-pay-modal-title" className="bp-modal-title">
              扫码完成支付
            </h3>
          </div>
          <button
            type="button"
            className="bp-icon-btn"
            onClick={onClose}
            aria-label="关闭收款码弹窗"
            title="关闭"
          >
            <X size={16} aria-hidden />
          </button>
        </header>

        <div className="bp-modal-body bp-pay-body">
          <div className="bp-pay-summary">
            <div className="bp-pay-pack">
              <span className="bp-pay-pack-title">{order.packTitle}</span>
              <span className="bp-pay-credits">+{formatCredits(order.credits)} 积分</span>
            </div>
            <div className="bp-pay-amount" data-testid="payment-qr-amount">
              <span className="bp-pay-amount-currency">¥</span>
              {formatCny(order.amountCny)}
            </div>
          </div>

          <div className="bp-pay-qr-wrap">
            <div className="bp-pay-qr-frame">
              {imgError ? (
                <div className="bp-pay-qr-fallback">
                  收款码加载失败，请点击下方链接在新窗口打开支付页
                </div>
              ) : (
                <img
                  src={order.urlQrcode}
                  alt={`${order.packTitle} 收款码`}
                  className="bp-pay-qr-img"
                  onError={() => setImgError(true)}
                />
              )}
            </div>
            <p className="bp-pay-scan-tip">请使用微信扫码支付，支付完成后本窗口将自动关闭</p>
          </div>

          <div className={`bp-pay-poll-status${order.timedOut ? ' is-paused' : ''}`} role="status">
            {order.timedOut ? (
              <span>自动轮询已暂停，完成支付后请点击下方「立即查询」刷新到账状态</span>
            ) : (
              <>
                <Loader2 size={13} className="bp-spin" aria-hidden />
                <span>自动轮询支付状态中（每 3 秒检查一次），到账后自动刷新余额</span>
              </>
            )}
          </div>

          <div className="bp-pay-order-id" title={order.orderId}>
            订单号：{order.orderId}
          </div>
        </div>

        <footer className="bp-modal-footer bp-pay-footer">
          <button
            type="button"
            className="bp-btn bp-btn-primary bp-pay-check-btn"
            disabled={Boolean(order.checking)}
            onClick={() => void onCheckNow()}
          >
            {order.checking ? (
              <>
                <Loader2 size={14} className="bp-spin" aria-hidden />
                正在查询支付结果…
              </>
            ) : (
              <>
                <CheckCircle2 size={14} aria-hidden />
                我已完成支付，立即查询
              </>
            )}
          </button>

          {order.url && (
            <a
              href={order.url}
              target="_blank"
              rel="noopener noreferrer"
              className="bp-pay-ext-link"
            >
              <ExternalLink size={13} aria-hidden />
              在新窗口打开支付页
            </a>
          )}
        </footer>
      </div>
    </div>
  )

  return typeof document !== 'undefined' ? createPortal(modal, document.body) : modal
}
