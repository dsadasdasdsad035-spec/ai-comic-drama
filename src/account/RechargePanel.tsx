/**
 * 充值档位与自定义金额充值。
 *
 * 交互选择：固定档位先点选中再点「去支付」，避免误触扣款；
 * 下方提供紧凑的「自定义金额充值」区，按 ¥7 = 10 积分（零赠送）实时换算并直连站内收款码弹窗。
 */
import { type FormEvent, useMemo, useState } from 'react'
import { AlertCircle, Check, CreditCard, Gift, Loader2, X } from 'lucide-react'
import '../billing/billing.css'
import {
  CUSTOM_RECHARGE_MAX_CNY,
  CUSTOM_RECHARGE_MIN_CNY,
  CUSTOM_RECHARGE_PACK_ID,
  calcCustomRechargeCredits,
} from '../billingApi'
import type { BillingAccount } from './useBillingAccount'
import { bonusPercent, formatCny, formatCredits, unitPrice } from './format'

type CustomAmountValidation =
  | { status: 'empty' }
  | { status: 'invalid'; message: string }
  | { status: 'valid'; amountCny: number; credits: number }

function validateCustomAmount(raw: string): CustomAmountValidation {
  const trimmed = raw.trim()
  if (!trimmed) return { status: 'empty' }
  if (!/^-?\d+(?:\.\d+)?$/.test(trimmed)) {
    return { status: 'invalid', message: '请输入有效数字金额（最多 2 位小数，例如 7 或 19.99）' }
  }
  const num = Number(trimmed)
  if (!Number.isFinite(num) || num <= 0) {
    return { status: 'invalid', message: '充值金额须大于 0，范围 ¥0.10 ~ ¥50,000' }
  }
  const dotIdx = trimmed.indexOf('.')
  if (dotIdx >= 0 && trimmed.length - dotIdx - 1 > 2) {
    return { status: 'invalid', message: '充值金额最多支持 2 位小数' }
  }
  if (num < CUSTOM_RECHARGE_MIN_CNY) {
    return { status: 'invalid', message: '单笔自定义充值最低 ¥0.10' }
  }
  if (num > CUSTOM_RECHARGE_MAX_CNY) {
    return { status: 'invalid', message: '单笔自定义充值最高 ¥50,000' }
  }
  const normalized = Math.round(num * 100) / 100
  return {
    status: 'valid',
    amountCny: normalized,
    credits: calcCustomRechargeCredits(normalized),
  }
}

export function RechargePanel({ account }: { account: BillingAccount }) {
  const { packs } = account
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [customInput, setCustomInput] = useState('')

  // 单价最低的档位打「最划算」标；只有两档以上才有比较意义
  const bestId = useMemo(() => {
    if (packs.length < 2) return null
    let best = packs[0]
    for (const p of packs) {
      if (unitPrice(p.price_cny, p.credits_total) < unitPrice(best.price_cny, best.credits_total)) best = p
    }
    return best.id
  }, [packs])

  const selected = packs.find((p) => p.id === selectedId) ?? null
  const payingCustom = account.payingPackId === CUSTOM_RECHARGE_PACK_ID
  const payingPack = Boolean(account.payingPackId) && !payingCustom
  const busy = Boolean(account.busy)

  const customValidation = useMemo(() => validateCustomAmount(customInput), [customInput])
  const canSubmitCustom = customValidation.status === 'valid' && !busy

  const handleCustomSubmit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    if (customValidation.status !== 'valid' || busy) return
    const paid = await account.rechargeCustom(customValidation.amountCny)
    if (paid) {
      setCustomInput('')
    }
  }

  return (
    <section id="acct-recharge-section" className="acct-panel" aria-label="充值">
      <header className="acct-panel-head">
        <h3>充值</h3>
        <span className="acct-panel-hint">支付完成后余额自动刷新；未到账可点上方「刷新」。</span>
      </header>

      {packs.length === 0 ? (
        <p className="acct-empty">暂无可用档位，请联系管理员配置充值包。</p>
      ) : (
        <>
          <div className="acct-packs" role="radiogroup" aria-label="选择充值档位">
            {packs.map((p) => {
              const bonus = bonusPercent(p.credits_bonus, p.credits_total)
              const active = selectedId === p.id
              return (
                <button
                  key={p.id}
                  type="button"
                  role="radio"
                  aria-checked={active}
                  className={`acct-pack${active ? ' on' : ''}`}
                  onClick={() => setSelectedId(active ? null : p.id)}
                  disabled={busy}
                >
                  {bestId === p.id && <span className="acct-pack-ribbon">最划算</span>}
                  <span className="acct-pack-title">{p.title}</span>
                  <span className="acct-pack-price">¥{formatCny(p.price_cny)}</span>
                  <span className="acct-pack-credits">
                    {formatCredits(p.credits_total)}
                    <em>积分</em>
                    {active && (
                      <span className="acct-pack-check" aria-hidden>
                        <Check size={11} />
                      </span>
                    )}
                  </span>
                  <span className="acct-pack-meta">
                    {p.credits_bonus && p.credits_bonus > 0 ? (
                      <span className="acct-pack-bonus">
                        <Gift size={11} aria-hidden />
                        {formatCredits(p.credits_bonus)}
                        {bonus > 0 ? ` / +${bonus}%` : ''}
                      </span>
                    ) : (
                      <span className="acct-pack-unit">无赠送</span>
                    )}
                    <span className="acct-pack-unit">¥{unitPrice(p.price_cny, p.credits_total)}</span>
                  </span>
                </button>
              )
            })}
          </div>

          <div className="acct-paybar">
            {selected ? (
              <span className="acct-paybar-summary">
                已选 <b>{formatCredits(selected.credits_total)}</b> 积分 · ¥{formatCny(selected.price_cny)}
              </span>
            ) : (
              <span className="acct-paybar-summary muted">选择一个档位后可发起支付</span>
            )}
            <span className="spacer" />
            {payingPack ? (
              <button type="button" className="btn" onClick={() => account.cancelPay()}>
                <X size={13} aria-hidden />
                停止等待
              </button>
            ) : null}
            <button
              type="button"
              className="btn primary"
              disabled={!selected || busy}
              onClick={() => selected && void account.pay(selected)}
            >
              {payingPack ? (
                <>
                  <Loader2 size={13} className="acct-spin" aria-hidden />
                  等待支付…
                </>
              ) : (
                <>
                  <CreditCard size={13} aria-hidden />
                  去支付
                </>
              )}
            </button>
          </div>
        </>
      )}

      {/* 自定义金额充值区：固定套餐下方紧凑区块，直连站内虎皮椒收款码弹窗 */}
      <div className="bp-custom-recharge" data-testid="custom-recharge-section">
        <div className="bp-custom-head">
          <span className="bp-custom-title">自定义金额充值</span>
          <span className="bp-custom-rate">
            按 <span className="bp-mono">¥7 = 10</span> 积分，零赠送
          </span>
        </div>

        <form className="bp-custom-form" onSubmit={(e) => void handleCustomSubmit(e)} noValidate>
          <label
            className={`bp-custom-input-group${
              customValidation.status === 'invalid' ? ' is-invalid' : ''
            }`}
          >
            <span className="bp-custom-prefix" aria-hidden>
              ¥
            </span>
            <input
              type="text"
              inputMode="decimal"
              className="bp-custom-input"
              value={customInput}
              onChange={(e) => setCustomInput(e.target.value)}
              placeholder="输入金额（0.1 ~ 50000）"
              aria-label="自定义充值金额（人民币元）"
              aria-invalid={customValidation.status === 'invalid'}
              aria-describedby="bp-custom-recharge-feedback"
              disabled={busy}
              autoComplete="off"
              data-testid="custom-recharge-input"
            />
          </label>

          <div className="bp-custom-preview" aria-live="polite" data-testid="custom-recharge-preview">
            <span className="bp-custom-preview-label">预计到账</span>
            <strong
              className={`bp-custom-preview-val${
                customValidation.status === 'valid' ? ' is-ready' : ''
              }`}
            >
              {customValidation.status === 'valid'
                ? `+${formatCredits(customValidation.credits)}`
                : '—'}
              <span className="bp-custom-preview-unit">积分</span>
            </strong>
          </div>

          <div className="bp-custom-actions">
            {payingCustom && !account.activePaymentOrder ? (
              <button type="button" className="bp-btn bp-custom-cancel" onClick={() => account.cancelPay()}>
                <X size={13} aria-hidden />
                停止等待
              </button>
            ) : null}
            <button
              type="submit"
              className="bp-btn bp-btn-primary bp-custom-submit"
              disabled={!canSubmitCustom}
              data-testid="custom-recharge-submit"
            >
              {payingCustom ? (
                <>
                  <Loader2 size={13} className="bp-spin" aria-hidden />
                  {account.activePaymentOrder ? '等待支付…' : '创建订单…'}
                </>
              ) : (
                <>
                  <CreditCard size={13} aria-hidden />
                  立即充值
                </>
              )}
            </button>
          </div>
        </form>

        <div
          id="bp-custom-recharge-feedback"
          className={`bp-custom-feedback${customValidation.status === 'invalid' ? ' is-error' : ''}`}
          role={customValidation.status === 'invalid' ? 'alert' : undefined}
          data-testid="custom-recharge-feedback"
        >
          {customValidation.status === 'invalid' ? (
            <>
              <AlertCircle size={12} aria-hidden />
              <span>{customValidation.message}</span>
            </>
          ) : (
            <span>
              支持 <span className="bp-mono">¥0.10 ~ ¥50,000</span>（最多 2 位小数），按{' '}
              <span className="bp-mono">¥7 = 10</span> 积分计费、零赠送，回车即可提交。
            </span>
          )}
        </div>
      </div>
    </section>
  )
}
