import { useEffect, useMemo } from 'react'
import type { AppSettings } from './api'
import {
  coerceImageResolution,
  estimateImageCreditsFromSettings,
  formatCreditNumber,
  normalizeFrontendImageResolution,
  resolveImageModelSpecs,
  type ImageResolution,
  type Pricing,
} from './pricing'
import './imageResolutionSelect.css'

export const DEFAULT_IMAGE_RES_STORAGE_KEY = 'storyboard-image-resolution-default'

export function readStoredImageResolution(
  storageKey: string,
  fallback: ImageResolution = '1K',
): ImageResolution {
  if (typeof window === 'undefined' || !storageKey) return fallback
  try {
    const raw = window.localStorage.getItem(storageKey)
    if (!raw) return fallback
    return normalizeFrontendImageResolution(raw, fallback)
  } catch {
    return fallback
  }
}

export function writeStoredImageResolution(storageKey: string, value: ImageResolution): void {
  if (typeof window === 'undefined' || !storageKey) return
  try {
    window.localStorage.setItem(storageKey, value)
  } catch {
    /* ignore storage errors */
  }
}

export type ImageResolutionSelectProps = {
  settings: AppSettings | null
  modelKey?: string
  cap?: 'image' | 'view'
  value: ImageResolution
  onChange: (next: ImageResolution) => void
  /** 本次生成张数（用于悬浮提示与汇总标价；默认 1） */
  count?: number
  fallbackPricing?: Pricing
  /** 可选前置标签（如 "分辨率"） */
  label?: string
  /** 占满容器宽度（适合 Inspector 侧栏） */
  block?: boolean
  /** 紧凑模式（适合弹窗顶栏 / 工作台工具条） */
  compact?: boolean
  disabled?: boolean
  /** 传入时自动持久化至 localStorage */
  storageKey?: string
  /** 是否在按钮内展示实时单张积分价（默认 true） */
  showPrice?: boolean
  className?: string
  ariaLabel?: string
}

/**
 * 全平台统一的生图 1K / 2K / 4K 规格选择器：
 * - 按当前模型 pricingByCap.image.supportedSpecs / bySpec 动态展示支持档位；
 * - 切模型时若当前档位不被新模型支持，自动收敛到最近合法档位；
 * - 实时联动 pricingByCap 显示各档积分单价。
 */
export function ImageResolutionSelect({
  settings,
  modelKey,
  cap = 'image',
  value,
  onChange,
  count = 1,
  fallbackPricing,
  label,
  block = false,
  compact = false,
  disabled = false,
  storageKey,
  showPrice = true,
  className = '',
  ariaLabel = '生图分辨率规格',
}: ImageResolutionSelectProps) {
  const specsInfo = useMemo(
    () => resolveImageModelSpecs(settings, { modelKey, cap, fallbackPricing }),
    [settings, modelKey, cap, fallbackPricing],
  )

  const effectiveValue = useMemo(
    () => coerceImageResolution(value, specsInfo.supportedSpecs, specsInfo.defaultSpec),
    [value, specsInfo.supportedSpecs, specsInfo.defaultSpec],
  )

  // 切换模型后若当前选中的档位不在该模型支持清单内，自动同步回父状态，确保前端显示与请求参数一致
  useEffect(() => {
    if (effectiveValue !== value) {
      onChange(effectiveValue)
      if (storageKey) writeStoredImageResolution(storageKey, effectiveValue)
    }
  }, [effectiveValue, value, onChange, storageKey])

  const activeEstimate = useMemo(
    () =>
      estimateImageCreditsFromSettings(settings, count, {
        modelKey,
        cap,
        resolution: effectiveValue,
        fallbackPricing,
      }),
    [settings, count, modelKey, cap, effectiveValue, fallbackPricing],
  )

  const handlePick = (sp: ImageResolution) => {
    if (disabled) return
    onChange(sp)
    if (storageKey) writeStoredImageResolution(storageKey, sp)
  }

  const formatSpecPrice = (sp: ImageResolution): string => {
    if (specsInfo.billingMode === 'free') return '免费'
    const unit = specsInfo.bySpec[sp]
    if (!Number.isFinite(Number(unit)) || Number(unit) <= 0) return ''
    return `${formatCreditNumber(Number(unit))}分`
  }

  return (
    <div
      className={`irs-root${block ? ' is-block' : ''}${compact ? ' is-compact' : ''}${className ? ` ${className}` : ''}`}
      data-image-resolution-select
      data-resolution={effectiveValue}
    >
      {block ? (
        <div className="irs-head">
          <span className="irs-label">{label || '生图规格'}</span>
          <span className="irs-total-price" data-image-resolution-price>
            {count > 1 ? `${count} 张 · ${activeEstimate.label}` : activeEstimate.label}
          </span>
        </div>
      ) : label ? (
        <span className="irs-label">{label}</span>
      ) : null}
      <div className="irs-group" role="group" aria-label={ariaLabel}>
        {specsInfo.supportedSpecs.map((sp) => {
          const active = sp === effectiveValue
          const priceTag = showPrice ? formatSpecPrice(sp) : ''
          const unitVal = specsInfo.bySpec[sp]
          const titleText =
            specsInfo.billingMode === 'free'
              ? `${sp}（免费）`
              : unitVal && unitVal > 0
                ? `${sp} · ${formatCreditNumber(unitVal)} 积分/张${count > 1 ? `（${count} 张约 ${formatCreditNumber(Math.round(unitVal * count * 1_000_000) / 1_000_000)} 积分）` : ''}`
                : sp
          return (
            <button
              key={sp}
              type="button"
              className={`irs-btn${active ? ' is-active' : ''}`}
              aria-pressed={active}
              disabled={disabled}
              title={titleText}
              data-res-option={sp}
              onClick={() => handlePick(sp)}
            >
              <span className="irs-spec">{sp}</span>
              {priceTag ? <span className="irs-price">{priceTag}</span> : null}
            </button>
          )
        })}
      </div>
    </div>
  )
}

export default ImageResolutionSelect
