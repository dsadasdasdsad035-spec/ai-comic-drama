import type { SettingsWorkbench } from '../../useSettingsWorkbench'
import { McpSettingsPanel } from '../../McpSettingsPanel'
import { SettingsSectionCard } from '../../SettingsPrimitives'

type Props = { wb: SettingsWorkbench }

export function McpPane({ wb }: Props) {
  return (
    <SettingsSectionCard
      id="mcp"
      dataPane="mcp"
      dataAttrs={{ 'data-settings-section': 'mcp' }}
      title="MCP 服务"
      subtitle="市场安装与凭据配置；勾选「创意聊天」后工具会进入创意工作室 Pi 循环。"
      highlighted={wb.highlightedId === 'mcp'}
    >
      <McpSettingsPanel
        toast={wb.toast}
        defaultCollapsed
        forceOpen={wb.highlightedId === 'mcp'}
      />
    </SettingsSectionCard>
  )
}
