import type { SettingsWorkbench } from '../../useSettingsWorkbench'
import { SettingRow, SettingsSectionCard } from '../../SettingsPrimitives'

type Props = { wb: SettingsWorkbench }

export function PricingPane({ wb }: Props) {
  return (
    <SettingsSectionCard
      id="pricing"
      dataPane="pricing"
      title="本地估算单价"
      subtitle="仅用于本地成本估算（不影响平台钱包扣费）；图片按张、视频按秒、配音按次。"
      highlighted={wb.highlightedId === 'pricing'}
    >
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
    </SettingsSectionCard>
  )
}
