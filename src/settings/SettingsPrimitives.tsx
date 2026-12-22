import { useEffect, useState, type InputHTMLAttributes, type ReactNode } from 'react'
import { Check, Copy, Eye, EyeOff, AlertTriangle } from 'lucide-react'

/* ---------------------------------------------------------------- 分节卡片 */

type SectionCardProps = {
  id: string
  dataPane?: string
  dataAttrs?: Record<string, string | boolean | undefined>
  title: string
  subtitle?: string
  action?: ReactNode
  danger?: boolean
  highlighted?: boolean
  className?: string
  children: ReactNode
}

export function SettingsSectionCard({
  id,
  dataPane,
  dataAttrs,
  title,
  subtitle,
  action,
  danger = false,
  highlighted = false,
  className = '',
  children,
}: SectionCardProps) {
  const extra: Record<string, string | undefined> = {}
  if (dataPane) extra['data-settings-pane'] = dataPane
  if (dataAttrs) {
    for (const [k, v] of Object.entries(dataAttrs)) {
      if (v === true) extra[k] = ''
      else if (typeof v === 'string') extra[k] = v
    }
  }
  return (
    <section
      id={id}
      data-settings-anchor={id}
      className={`st-card${danger ? ' st-card--danger' : ''}${highlighted ? ' st-highlight-pulse' : ''}${className ? ` ${className}` : ''}`}
      {...extra}
    >
      <header className="st-card-head">
        <div className="st-card-head-text">
          <h3>{title}</h3>
          {subtitle ? <p className="st-card-sub">{subtitle}</p> : null}
        </div>
        {action ? <div className="st-card-head-action">{action}</div> : null}
      </header>
      <div className="st-card-body">{children}</div>
    </section>
  )
}

/* ---------------------------------------------------------------- 标准设置行 */

type SettingRowProps = {
  id?: string
  title: ReactNode
  subtitle?: ReactNode
  control?: ReactNode
  stacked?: boolean
  highlighted?: boolean
  className?: string
  dataAttrs?: Record<string, string | boolean | undefined>
  children?: ReactNode
}

export function SettingRow({
  id,
  title,
  subtitle,
  control,
  stacked = false,
  highlighted = false,
  className = '',
  dataAttrs,
  children,
}: SettingRowProps) {
  const extra: Record<string, string | undefined> = {}
  if (dataAttrs) {
    for (const [k, v] of Object.entries(dataAttrs)) {
      if (v === true) extra[k] = ''
      else if (typeof v === 'string') extra[k] = v
    }
  }
  return (
    <div
      id={id}
      className={`st-row${stacked ? ' st-row--stacked' : ''}${highlighted ? ' st-highlight-pulse' : ''}${className ? ` ${className}` : ''}`}
      {...extra}
    >
      {stacked ? (
        <>
          {(title || subtitle || control) && (
            <div className="st-row-top">
              <div className="st-row-info">
                <div className="st-row-title">{title}</div>
                {subtitle ? <div className="st-row-sub">{subtitle}</div> : null}
              </div>
              {control ? <div className="st-row-control">{control}</div> : null}
            </div>
          )}
          {children ? <div className="st-row-stack-body">{children}</div> : null}
        </>
      ) : (
        <>
          <div className="st-row-info">
            <div className="st-row-title">{title}</div>
            {subtitle ? <div className="st-row-sub">{subtitle}</div> : null}
          </div>
          {control ? <div className="st-row-control">{control}</div> : null}
          {children}
        </>
      )}
    </div>
  )
}

/* ---------------------------------------------------------------- 密钥掩码框 */

type SecretInputProps = Omit<InputHTMLAttributes<HTMLInputElement>, 'type'> & {
  onCopied?: () => void
  copyDisabled?: boolean
}

export function SecretInput({
  value,
  className = '',
  onCopied,
  copyDisabled,
  readOnly,
  ...rest
}: SecretInputProps) {
  const [visible, setVisible] = useState(false)
  const [copied, setCopied] = useState(false)
  const strVal = String(value ?? '')
  const canCopy = !copyDisabled && Boolean(strVal.trim())

  const handleCopy = async () => {
    if (!canCopy) return
    try {
      await navigator.clipboard.writeText(strVal)
      setCopied(true)
      onCopied?.()
      window.setTimeout(() => setCopied(false), 1400)
    } catch {
      /* 剪贴板不可用时静默忽略 */
    }
  }

  return (
    <div className={`st-secret${className ? ` ${className}` : ''}`}>
      <input
        {...rest}
        type={visible ? 'text' : 'password'}
        value={value}
        readOnly={readOnly}
        className="st-secret-input"
        autoComplete="off"
        spellCheck={false}
      />
      <div className="st-secret-actions">
        <button
          type="button"
          className="st-secret-btn"
          onClick={() => setVisible((v) => !v)}
          aria-label={visible ? '隐藏密钥' : '显示密钥'}
          title={visible ? '隐藏' : '显示'}
        >
          {visible ? <EyeOff size={14} aria-hidden /> : <Eye size={14} aria-hidden />}
        </button>
        <button
          type="button"
          className="st-secret-btn"
          onClick={() => void handleCopy()}
          disabled={!canCopy}
          aria-label="复制密钥"
          title={copied ? '已复制' : '复制'}
        >
          {copied ? <Check size={14} aria-hidden /> : <Copy size={14} aria-hidden />}
        </button>
      </div>
    </div>
  )
}

/* ---------------------------------------------------------------- 开关（36x20px） */

type SettingToggleProps = {
  checked: boolean
  onChange: (next: boolean) => void
  disabled?: boolean
  label?: string
  dataAttrs?: Record<string, string | boolean | undefined>
}

export function SettingToggle({
  checked,
  onChange,
  disabled = false,
  label,
  dataAttrs,
}: SettingToggleProps) {
  const extra: Record<string, string | undefined> = {}
  if (dataAttrs) {
    for (const [k, v] of Object.entries(dataAttrs)) {
      if (v === true) extra[k] = ''
      else if (typeof v === 'string') extra[k] = v
    }
  }
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      className={`st-toggle${checked ? ' is-on' : ''}`}
      onClick={() => {
        if (!disabled) onChange(!checked)
      }}
      {...extra}
    >
      <span className="st-toggle-thumb" aria-hidden />
    </button>
  )
}

/* ---------------------------------------------------------------- 站内二次确认弹窗 */

type ConfirmModalProps = {
  open: boolean
  title: string
  description: ReactNode
  confirmLabel?: string
  cancelLabel?: string
  danger?: boolean
  busy?: boolean
  onCancel: () => void
  onConfirm: () => void
}

export function ConfirmModal({
  open,
  title,
  description,
  confirmLabel = '确认',
  cancelLabel = '取消',
  danger = false,
  busy = false,
  onCancel,
  onConfirm,
}: ConfirmModalProps) {
  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !busy) onCancel()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, busy, onCancel])

  if (!open) return null

  return (
    <div
      className="st-confirm-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="st-confirm-title"
      onClick={() => {
        if (!busy) onCancel()
      }}
    >
      <div className="st-confirm-dialog" onClick={(e) => e.stopPropagation()}>
        <div className="st-confirm-head">
          {danger ? (
            <span className="st-confirm-icon" aria-hidden>
              <AlertTriangle size={18} />
            </span>
          ) : null}
          <h3 id="st-confirm-title">{title}</h3>
        </div>
        <div className="st-confirm-body">{description}</div>
        <div className="st-confirm-foot">
          <button type="button" className="st-btn st-btn--secondary" disabled={busy} onClick={onCancel}>
            {cancelLabel}
          </button>
          <button
            type="button"
            className={`st-btn ${danger ? 'st-btn--danger-solid' : 'st-btn--primary'}`}
            disabled={busy}
            onClick={onConfirm}
            data-confirm-accept
          >
            {busy ? '处理中…' : confirmLabel}
          </button>
        </div>
      </div>
    </div>
  )
}
