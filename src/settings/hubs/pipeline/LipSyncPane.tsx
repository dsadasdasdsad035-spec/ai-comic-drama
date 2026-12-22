import type { LipSyncSettings } from '../../../api'
import type { SettingsWorkbench } from '../../useSettingsWorkbench'
import { SecretInput, SettingRow, SettingsSectionCard } from '../../SettingsPrimitives'

type Props = { wb: SettingsWorkbench }

export function LipSyncPane({ wb }: Props) {
  return (
    <SettingsSectionCard
      id="lipsync"
      dataPane="lipsync"
      title="口型同步"
      subtitle="默认关闭，仅用于单说话人镜头；Key 只存本地设置库，不写进项目或日志。"
      highlighted={wb.highlightedId === 'lipsync'}
    >
      <SettingRow
        id="row-lipsync-provider"
        highlighted={wb.highlightedId === 'row-lipsync-provider'}
        title="口型同步服务（Provider）"
        subtitle="关闭时仍可使用 prompt 模式与本地抽帧验收；多说话人镜头暂不支持 provider 口型。"
        control={
          <select
            className="st-select st-control-w"
            value={wb.lipSync.provider}
            onChange={(e) =>
              wb.setLipSync({ ...wb.lipSync, provider: e.target.value as LipSyncSettings['provider'] })
            }
          >
            <option value="off">关闭</option>
            <option value="sync-labs">Sync Labs</option>
          </select>
        }
      />

      <SettingRow
        id="row-lipsync-url"
        highlighted={wb.highlightedId === 'row-lipsync-url'}
        title="Base URL"
        subtitle="仅在启用 provider 模式时生效。"
        control={
          <input
            className="st-input st-control-w"
            value={wb.lipSync.baseUrl ?? ''}
            onChange={(e) => wb.setLipSync({ ...wb.lipSync, baseUrl: e.target.value })}
            placeholder="https://api.sync.so"
          />
        }
      />

      <SettingRow
        id="row-lipsync-key"
        highlighted={wb.highlightedId === 'row-lipsync-key'}
        title="API Key"
        subtitle="留空则沿用环境变量 SYNC_LABS_API_KEY；不写入项目、日志与证据。"
        control={
          <SecretInput
            className="st-control-w"
            value={wb.lipSync.apiKey ?? ''}
            onCopied={() => wb.toast('已复制口型同步 API Key')}
            onChange={(e) => wb.setLipSync({ ...wb.lipSync, apiKey: e.target.value })}
            placeholder="留空 = 沿用 SYNC_LABS_API_KEY"
          />
        }
      />

      <SettingRow
        id="row-lipsync-price"
        highlighted={wb.highlightedId === 'row-lipsync-price'}
        title="估算 · 每秒单价"
        subtitle="设为 0 表示不计入本地成本估算。"
        control={
          <input
            className="st-input st-control-w--sm"
            type="number"
            step="0.01"
            min="0"
            value={wb.lipSync.pricePerSecond ?? 0}
            onChange={(e) =>
              wb.setLipSync({ ...wb.lipSync, pricePerSecond: Number(e.target.value) || 0 })
            }
          />
        }
      />
    </SettingsSectionCard>
  )
}
