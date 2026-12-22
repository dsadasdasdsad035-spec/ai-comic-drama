import type { SettingsWorkbench } from '../../useSettingsWorkbench'
import { SettingRow, SettingsSectionCard, SettingToggle } from '../../SettingsPrimitives'

type Props = { wb: SettingsWorkbench }

export function CreativePane({ wb }: Props) {
  return (
    <SettingsSectionCard
      id="creative"
      dataPane="creative"
      dataAttrs={{ 'data-settings-creative': true }}
      title="创意助手"
      subtitle="管理创意会话关联入口及素材页「反推我的片子」外部工具（rea-video）。"
      highlighted={wb.highlightedId === 'creative'}
    >
      <SettingRow
        id="row-creative-links"
        highlighted={wb.highlightedId === 'row-creative-links'}
        stacked
        title="创意会话关联配置"
        subtitle="创意工作室为 Pi 纯聊天，顶栏选定项目后可用内置 read/submit 写回；聊天主循环由以下三处协同决定："
      >
        <div className="st-creative-guide" data-creative-pi-doc>
          <ol>
            <li>
              <strong>默认模型路由</strong> →「创意（对话助手）」：指定主对话模型
            </li>
            <li>
              <strong>技能管理</strong> → SkillHub 安装任意 Agent 包作为宿主能力
            </li>
            <li>
              <strong>MCP 服务</strong> → 勾选「创意聊天」以合并外部工具（生图、检索等）
            </li>
          </ol>
          <div className="st-inline-actions">
            <button
              type="button"
              className="st-btn st-btn--compact st-btn--secondary"
              data-creative-goto-routing
              onClick={() => wb.openSettingsPane('routing')}
            >
              前往默认路由
            </button>
            <button
              type="button"
              className="st-btn st-btn--compact st-btn--secondary"
              data-creative-goto-skills
              onClick={() => {
                wb.openSettingsPane('skills')
                wb.setSkillsSubview('market')
              }}
            >
              前往 SkillHub
            </button>
            <button
              type="button"
              className="st-btn st-btn--compact st-btn--secondary"
              data-creative-goto-mcp
              onClick={() => wb.openSettingsPane('mcp')}
            >
              前往 MCP
            </button>
          </div>
        </div>
      </SettingRow>

      <div data-settings-reverse-tool>
        <div className="st-subband">
          <div className="st-subband-title">提示词案例 · 反推工具（rea-video）</div>
          <p className="st-subband-hint">
            可选外部 CLI，用于拆解参考片；未安装不影响案例浏览、导入与复制。需要 Python ≥ 3.10 与 ffmpeg：
          </p>
          <pre className="pc-cmd st-cmd-snippet">
            uv tool install &quot;rea-video[ocr] @ git+https://github.com/JuneYaooo/rea-video&quot;
          </pre>
        </div>

        <SettingRow
          id="row-creative-reverse-bin"
          highlighted={wb.highlightedId === 'row-creative-reverse-bin'}
          title="可执行文件路径"
          subtitle="留空自动按 PATH 探测；装在 PATH 里无需填写。"
          control={
            <input
              className="st-input st-control-w"
              data-reverse-bin
              value={wb.creative.reverseTool?.bin || ''}
              placeholder="留空按 PATH 探测（如 ~/.local/bin/rea-video）"
              onChange={(e) => wb.setReverseTool({ bin: e.target.value })}
            />
          }
        />

        <SettingRow
          id="row-creative-reverse-tier"
          highlighted={wb.highlightedId === 'row-creative-reverse-tier'}
          title="默认反推档位"
          subtitle="快速档仅做切镜与逐镜制作方式判定，不触发任何模型下载。"
          control={
            <select
              className="st-select st-control-w"
              data-reverse-tier
              value={wb.creative.reverseTool?.tier || 'quick'}
              onChange={(e) =>
                wb.setReverseTool({ tier: e.target.value === 'full' ? 'full' : 'quick' })
              }
            >
              <option value="quick">快速（零模型下载）</option>
              <option value="full">完整（首次下载约 411 MB）</option>
            </select>
          }
        />

        <SettingRow
          id="row-creative-reverse-vlm"
          highlighted={wb.highlightedId === 'row-creative-reverse-vlm'}
          title="使用视觉模型复核"
          subtitle="开启后复用「默认路由 → 视觉」模型复核实拍/AI/3D 判定；未配置视觉模型时自动降级。"
          control={
            <SettingToggle
              label="使用视觉模型复核"
              checked={wb.creative.reverseTool?.useVlm !== false}
              dataAttrs={{ 'data-reverse-use-vlm': true }}
              onChange={(on) => wb.setReverseTool({ useVlm: on })}
            />
          }
        />

        <SettingRow
          title="工具可用性检测"
          subtitle={
            wb.reverseHealth ? (
              <span
                className={wb.reverseHealth.ok ? 'st-text-ok' : 'st-text-bad'}
                data-reverse-health={wb.reverseHealth.ok ? 'ok' : 'bad'}
              >
                {wb.reverseHealth.ok
                  ? `可用${wb.reverseHealth.version ? ` · v${wb.reverseHealth.version}` : ''} · ${wb.reverseHealth.path || ''}`
                  : wb.reverseHealth.message || '不可用'}
              </span>
            ) : (
              '点击右侧按钮探测本机 rea-video 环境。'
            )
          }
          control={
            <button
              type="button"
              className="st-btn st-btn--secondary"
              data-reverse-detect
              disabled={wb.reverseProbing}
              onClick={() => void wb.detectReverseTool()}
            >
              {wb.reverseProbing ? '检测中…' : '检测可用性'}
            </button>
          }
        />
      </div>

      <div className="st-card-footnote">
        旧版创意「能力绑定 / 分析与成本」已从界面移除；本机若曾保存过相关字段仍会随设置读写，供{' '}
        <code>/api/creative/*</code> 与后续扩展使用。
      </div>
    </SettingsSectionCard>
  )
}
