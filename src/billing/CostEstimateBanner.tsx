import React from 'react'
import { AlertTriangle, CheckCircle2, ShieldCheck, Sparkles } from 'lucide-react'
import { formatBillingAmount, formatBillingExact } from './BalanceBadge'
import './userBilling.css'

export interface CostEstimateBannerProps {
  /** 单次/单单位预估费用（元），可选；若传入 unitPrice 与 quantity，总费用自动按两者乘积计算 */
  unitPrice?: number
  /** 数量（如生图张数、视频秒数），默认 1 */
  quantity?: number
  /** 单位文案（如 "张"、"秒"、"次"） */
  unitLabel?: string
  /** 直接指定总预估费用（元）；未传时由 unitPrice * quantity 得出 */
  totalCost?: number
  /** 可选：当前可用余额（元），传入后自动展示余额是否充足 */
  availableBalance?: number
  /** 可选：操作标题前缀，默认「预计消耗约」 */
  label?: string
  /** 紧凑胶囊模式（适用于按钮旁）或详细横幅模式（适用于弹窗底部） */
  compact?: boolean
  currencySymbol?: string
  /** 余额不足时的快捷充值回调 */
  onRecharge?: () => void
  className?: string
}

export const CostEstimateBanner: React.FC<CostEstimateBannerProps> = ({
  unitPrice,
  quantity = 1,
  unitLabel = '次',
  totalCost,
  availableBalance,
  label = '预计消耗约',
  compact = false,
  currencySymbol = '积分',
  onRecharge,
  className = '',
}) => {
  const safeQty = Math.max(0, Number.isFinite(quantity) ? quantity : 1)
  const resolvedTotal =
    totalCost !== undefined
      ? Math.max(0, totalCost)
      : unitPrice !== undefined
        ? Math.max(0, unitPrice * safeQty)
        : 0

  const hasBalance = availableBalance !== undefined && Number.isFinite(availableBalance)
  const isInsufficient = hasBalance && availableBalance < resolvedTotal

  const formattedTotal = formatBillingAmount(resolvedTotal, { symbol: currencySymbol })
  const exactTotal = formatBillingExact(resolvedTotal, currencySymbol)

  return (
    <div
      className={`ub-estimate-banner ${compact ? 'is-compact' : ''} ${
        isInsufficient ? 'is-insufficient' : ''
      } ${className}`.trim()}
      role="status"
      aria-live="polite"
    >
      <div className="ub-estimate-main">
        <AlertTriangle size={13} className="ub-estimate-icon" aria-hidden="true" />
        <span>{label}</span>
        <span className="ub-estimate-cost" title={`精确预估：${exactTotal}`}>
          {formattedTotal}
        </span>

        {!compact && unitPrice !== undefined && safeQty > 0 && (
          <span
            className="ub-estimate-formula"
            title={`单价 ${formatBillingExact(unitPrice, currencySymbol)} × ${safeQty} ${unitLabel}`}
          >
            ({formatBillingAmount(unitPrice, { symbol: currencySymbol })}/{unitLabel} × {safeQty}{' '}
            {unitLabel})
          </span>
        )}

        <span className="ub-estimate-refund">
          <ShieldCheck size={12} aria-hidden="true" />
          <span>· 失败自动退还 / 免扣</span>
        </span>
      </div>

      {hasBalance && !compact && (
        <div
          className={`ub-estimate-balance-status ${
            isInsufficient ? 'is-insufficient' : 'is-ok'
          }`}
        >
          {isInsufficient ? (
            <>
              <span>
                余额不足（当前{' '}
                <strong
                  className="ub-mono"
                  title={formatBillingExact(availableBalance, currencySymbol)}
                >
                  {formatBillingAmount(availableBalance, { symbol: currencySymbol })}
                </strong>
                ）
              </span>
              {onRecharge && (
                <button
                  type="button"
                  className="ub-btn ub-btn-primary"
                  style={{ height: 24, padding: '0 8px', fontSize: 11 }}
                  onClick={onRecharge}
                >
                  <Sparkles size={11} aria-hidden="true" />
                  <span>去充值</span>
                </button>
              )}
            </>
          ) : (
            <>
              <CheckCircle2 size={13} aria-hidden="true" />
              <span>
                余额充足（剩余{' '}
                <strong
                  className="ub-mono"
                  title={formatBillingExact(availableBalance, currencySymbol)}
                >
                  {formatBillingAmount(availableBalance, { symbol: currencySymbol })}
                </strong>
                ）
              </span>
            </>
          )}
        </div>
      )}
    </div>
  )
}

export default CostEstimateBanner
