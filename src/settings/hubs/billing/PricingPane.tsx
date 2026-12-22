import { useEffect, useState } from 'react'
import { ChevronDown, ChevronUp } from 'lucide-react'
import type { SettingsWorkbench } from '../../useSettingsWorkbench'
import { SettingRow, SettingsSectionCard } from '../../SettingsPrimitives'

type Props = { wb: SettingsWorkbench }

export function PricingPane({ wb }: Props) {
  const [open, setOpen] = useState(false)

  useEffect(() => {
    if (wb.highlightedId === 'pricing' || wb.highlightedId.startsWith('row-pricing-')) {
      setOpen(true)
    }
  }, [wb.highlightedId])

  return (
    <SettingsSectionCard
      id="pricing"
      dataPane="pricing"
      title="本地估算单价"
      subtitle="仅用于本地成本估算（不影响平台钱包扣费）；图片按张、视频按秒、配音按次。"
      highlighted={wb.highlightedId === 'pricing'}
    >
      <SettingRow
        id="row-pricing-summary"
        className={open ? 'st-collapse-summary-row is-open' : 'st-collapse-summary-row'}
        title={
          <span className="st-row-title-inline">
            <span>本地估算单价表</span>
            <span className="st-count-badge" data-pricing-count>
              4
            </span>
          </span>
        }
        subtitle={`图片 ${wb.pricing.image}/张 · 480p ${wb.pricing.video480}/秒 · 720p ${wb.pricing.video720}/秒 · 配音 ${wb.pricing.audio}/次；默认收起，点击展开编辑。`}
        control={
          <button
            type="button"
            className="st-btn st-btn--compact st-btn--secondary"
            data-pricing-toggle
            aria-expanded={open}
            onClick={() => setOpen((v) => !v)}
          >
            {open ? (
              <>
                <ChevronUp size={13} aria-hidden />
                <span>收起</span>
              </>
            ) : (
              <>
                <ChevronDown size={13} aria-hidden />
                <span>展开查看</span>
              </>
            )}
          </button>
        }
      />

      {open ? (
        <div className="st-collapse-rows">
          <SettingRow
            id="row-pricing-image"
            highlighted={wb.highlightedId === 'row-pricing-image'}
            title="图片 · 每张"
            subtitle="Seedream 一次生成 N 张按 N × 单价估算。"
            control={
              <input
                className="st-input st-control-w--sm"
                type="number"
                step="0.01"
                min="0"
                value={wb.pricing.image}
                onChange={(e) => wb.setPricing({ ...wb.pricing, image: Number(e.target.value) || 0 })}
              />
            }
          />

          <SettingRow
            id="row-pricing-video480"
            highlighted={wb.highlightedId === 'row-pricing-video480'}
            title="视频 · 480p 每秒"
            subtitle="方舟按 tokens 计费，秒单价为本地近似估算值。"
            control={
              <input
                className="st-input st-control-w--sm"
                type="number"
                step="0.01"
                min="0"
                value={wb.pricing.video480}
                onChange={(e) => wb.setPricing({ ...wb.pricing, video480: Number(e.target.value) || 0 })}
              />
            }
          />

          <SettingRow
            id="row-pricing-video720"
            highlighted={wb.highlightedId === 'row-pricing-video720'}
            title="视频 · 720p 每秒"
            subtitle="720p 成本一般为 480p 的两倍左右。"
            control={
              <input
                className="st-input st-control-w--sm"
                type="number"
                step="0.01"
                min="0"
                value={wb.pricing.video720}
                onChange={(e) => wb.setPricing({ ...wb.pricing, video720: Number(e.target.value) || 0 })}
              />
            }
          />

          <SettingRow
            id="row-pricing-audio"
            highlighted={wb.highlightedId === 'row-pricing-audio'}
            title="配音 · 每次"
            subtitle="设为 0 表示不计入本地估算。"
            control={
              <input
                className="st-input st-control-w--sm"
                type="number"
                step="0.01"
                min="0"
                value={wb.pricing.audio}
                onChange={(e) => wb.setPricing({ ...wb.pricing, audio: Number(e.target.value) || 0 })}
              />
            }
          />
        </div>
      ) : null}
    </SettingsSectionCard>
  )
}
