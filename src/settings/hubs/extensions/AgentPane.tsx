import type { SettingsWorkbench } from '../../useSettingsWorkbench'
import { AGENT_LIMIT_DEFAULTS, AGENT_LIMIT_RANGES, normalizeAgentLimits } from '../../../agent/agentLimits'
import { normalizeAgentHostMode } from '../../../agent/agentHostMode'
import { SecretInput, SettingRow, SettingsSectionCard } from '../../SettingsPrimitives'

type Props = { wb: SettingsWorkbench }

export function AgentPane({ wb }: Props) {
  return (
    <SettingsSectionCard
      id="agent"
      dataPane="agent"
      title="Agent 限制"
      subtitle="控制白模工作台与创意会话的总运行时长上限及宿主执行权限。"
      highlighted={wb.highlightedId === 'agent'}
    >
      <SettingRow
        id="row-agent-timeout"
        highlighted={wb.highlightedId === 'row-agent-timeout'}
        title="总运行时长（秒）"
        subtitle={`默认 ${AGENT_LIMIT_DEFAULTS.totalSeconds} 秒；允许范围 ${AGENT_LIMIT_RANGES.totalSeconds.min}–${AGENT_LIMIT_RANGES.totalSeconds.max} 秒，超时后保留已完成部分。`}
        control={
          <input
            className="st-input st-control-w--sm"
            type="number"
            min={AGENT_LIMIT_RANGES.totalSeconds.min}
            max={AGENT_LIMIT_RANGES.totalSeconds.max}
            step="1"
            value={wb.agentLimits.totalSeconds}
            onChange={(e) => {
              const raw = e.target.value
              wb.setAgentLimits((prev) => ({
                ...prev,
                totalSeconds: raw.trim() === '' ? AGENT_LIMIT_DEFAULTS.totalSeconds : Number(raw),
              }))
            }}
            onBlur={() => wb.setAgentLimits(normalizeAgentLimits(wb.agentLimits))}
          />
        }
      />

      <SettingRow
        id="row-agent-capability"
        highlighted={wb.highlightedId === 'row-agent-capability'}
        title="聊天工具能力状态"
        subtitle="由当前「白模 3D 代码」默认模型决定。"
        control={
          <span className="st-inline-status" data-agent-capability>
            {wb.sceneCapabilityText}
          </span>
        }
      />

      <SettingRow
        id="row-agent-host-mode"
        highlighted={wb.highlightedId === 'row-agent-host-mode'}
        title="白模工作台 Agent 宿主权限"
        subtitle="full_host 在本机 job 沙箱执行 shell；写入项目仍须 adopt（或 set_scene_code）与 run_render、finish。"
        control={
          <select
            className="st-select st-control-w"
            value={wb.agentHostMode}
            onChange={(e) => wb.setAgentHostMode(normalizeAgentHostMode(e.target.value))}
          >
            <option value="full_host">full_host（默认：沙箱 bash/文件 + adopt）</option>
            <option value="restricted">restricted（仅 set_scene_code，无 shell）</option>
          </select>
        }
      />

      <SettingRow
        id="row-agent-legacy-key"
        highlighted={wb.highlightedId === 'row-agent-legacy-key'}
        title="ARK API Key（旧兼容字段）"
        subtitle="建议改在「模型与渠道 → 渠道与 API Key」中配置；留空沿用 ~/.canghe-skills/.env。"
        control={
          <SecretInput
            className="st-control-w"
            value={wb.apiKey}
            placeholder="留空 = 沿用 ~/.canghe-skills/.env"
            onCopied={() => wb.toast('已复制 ARK API Key')}
            onChange={(e) => wb.setApiKey(e.target.value)}
          />
        }
      />
    </SettingsSectionCard>
  )
}
