import { useEffect } from 'react'
import type { SettingsWorkbench } from '../../useSettingsWorkbench'
import { SecretInput, SettingRow, SettingsSectionCard, SettingToggle } from '../../SettingsPrimitives'

type Props = { wb: SettingsWorkbench }

/**
 * 知识库连接配置：服务地址、启用开关、上游对话模型、API Key 与连通性检测。
 * Key 回读永远只有「已配置」状态，没有回显原文的路径。
 */
export function KnowledgePane({ wb }: Props) {
  const { knowledge, knowledgeKeyInput, setKnowledgeKeyInput } = wb
  const fromEnv = knowledge.compact || { baseUrlFromEnv: false, apiKeyFromEnv: false }

  // 面板打开时重拉一次：别的入口（知识库页的引导态）可能刚保存过配置
  useEffect(() => {
    void wb.refreshKnowledgeSettings()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  return (
    <SettingsSectionCard
      id="knowledge"
      dataPane="knowledge"
      title="知识库连接"
      subtitle="连接外部或内置文档知识服务（AnythingLLM）；未配置时知识库视图只显示引导，不影响其它功能。"
      action={
        <button
          type="button"
          className="st-btn st-btn--primary"
          data-knowledge-test
          disabled={wb.knowledgeTesting || !knowledge.baseUrl}
          onClick={() => void wb.testKnowledgeConnection()}
        >
          {wb.knowledgeTesting ? '检测中…' : '保存并测试连接'}
        </button>
      }
      highlighted={wb.highlightedId === 'knowledge'}
    >
      {knowledge.builtin ? (
        <div className="st-notice-banner" data-knowledge-builtin>
          <p>
            <strong>桌面版已内置知识库</strong>，随应用自动启动，地址与 Key 由应用托管。内置模式下地址与 Key
            输入框为只读；如需改用自建 AnythingLLM，请设置环境变量{' '}
            <code>SB_DISABLE_BUILTIN_KNOWLEDGE=1</code> 后重启应用。
          </p>
        </div>
      ) : null}

      <SettingRow
        id="row-knowledge-enabled"
        highlighted={wb.highlightedId === 'row-knowledge-enabled'}
        title="启用知识库连接"
        subtitle={
          knowledge.builtin
            ? '内置知识库模式自动开启，无需手动开关。'
            : '开启后可在知识库页与 Bot 会话中检索外部文档知识库。'
        }
        control={
          <SettingToggle
            label="启用知识库连接"
            checked={Boolean(knowledge.enabled)}
            disabled={Boolean(knowledge.builtin)}
            onChange={(on) => wb.setKnowledge((prev) => ({ ...prev, enabled: on }))}
          />
        }
      />

      <SettingRow
        id="row-knowledge-url"
        highlighted={wb.highlightedId === 'row-knowledge-url'}
        title={
          <span className="st-row-title-inline">
            <span>服务地址</span>
            {fromEnv.baseUrlFromEnv ? <em className="st-env-tag">来自环境变量</em> : null}
          </span>
        }
        subtitle={
          <>
            只填到端口，不要带 <code>/api</code>。本机服务会直连，不走系统代理。
          </>
        }
        control={
          <input
            className="st-input st-control-w"
            data-knowledge-base-url
            readOnly={Boolean(knowledge.builtin)}
            value={knowledge.baseUrl}
            placeholder={knowledge.defaultBaseUrl || 'http://127.0.0.1:3001'}
            onChange={(e) => wb.setKnowledge((prev) => ({ ...prev, baseUrl: e.target.value.trim() }))}
          />
        }
      />

      <SettingRow
        id="row-knowledge-model"
        highlighted={wb.highlightedId === 'row-knowledge-model'}
        title="上游对话模型"
        subtitle="点「保存并测试连接」时，会把本应用已配好的 MiniMax 渠道与该模型名推给上游；留空用默认值。"
        control={
          <input
            className="st-input st-control-w"
            data-knowledge-llm-model
            value={knowledge.llmModel || ''}
            placeholder="MiniMax-M3.1-Flash"
            onChange={(e) => wb.setKnowledge((prev) => ({ ...prev, llmModel: e.target.value.trim() }))}
          />
        }
      />

      <SettingRow
        id="row-knowledge-key"
        highlighted={wb.highlightedId === 'row-knowledge-key'}
        title={
          <span className="st-row-title-inline">
            <span>API Key</span>
            {fromEnv.apiKeyFromEnv ? <em className="st-env-tag">来自环境变量</em> : null}
          </span>
        }
        subtitle={
          knowledge.hasApiKey
            ? '已保存的 Key 不会回显；如需更换直接输入新 Key 并保存。'
            : 'Key 仅存在服务端，浏览器永远拿不到原文。'
        }
        control={
          <div className="st-control-stack">
            <SecretInput
              className="st-control-w"
              data-knowledge-api-key
              readOnly={Boolean(knowledge.builtin)}
              value={knowledgeKeyInput}
              placeholder={knowledge.hasApiKey ? '已配置（留空则保持不变）' : '在 AnythingLLM 设置 → API Keys 生成'}
              onCopied={() => wb.toast('已复制输入的知识库 Key')}
              onChange={(e) => setKnowledgeKeyInput(e.target.value)}
            />
            {!knowledge.builtin && (
              <div className="st-control-subaction">
                <button
                  type="button"
                  className="st-btn st-btn--compact st-btn--danger"
                  data-knowledge-clear-key
                  disabled={!knowledge.hasApiKey}
                  onClick={() => {
                    wb.setKnowledge((prev) => ({ ...prev, hasApiKey: false }))
                    wb.setKnowledgeKeyInput('')
                    void wb.saveWithKnowledge({ clearApiKey: true })
                  }}
                >
                  清除已保存的 Key
                </button>
              </div>
            )}
          </div>
        }
      />

      {(wb.knowledgeTestResult || wb.knowledgeTestError) && (
        <div className="st-card-pad st-card-pad--tight-top">
          {wb.knowledgeTestResult ? (
            <div className="st-ok-banner" data-knowledge-test-ok>
              <div>
                连接成功：{wb.knowledgeTestResult.baseUrl}，上游有{' '}
                {wb.knowledgeTestResult.workspaceCount} 个知识库。
              </div>
              {wb.knowledgeTestResult.llm ? (
                wb.knowledgeTestResult.llm.ok ? (
                  <div data-knowledge-llm-ok style={{ marginTop: 4 }}>
                    已把对话模型推给上游（{wb.knowledgeTestResult.llmSource || '本应用渠道'} ·{' '}
                    {wb.knowledgeTestResult.llm.written?.length || 0} 项）。
                  </div>
                ) : (
                  <div data-knowledge-llm-fail className="st-hint" style={{ marginTop: 4 }}>
                    连接正常，但自动配置对话模型失败：{wb.knowledgeTestResult.llm.error}
                    <br />
                    请到 AnythingLLM 界面手工选 generic-openai 并填 MiniMax 的地址与 Key。
                  </div>
                )
              ) : (
                <div data-knowledge-llm-none className="st-hint" style={{ marginTop: 4 }}>
                  本应用还没有可用的 MiniMax 渠道，未自动配置上游模型。请先到「模型与渠道」配置 MiniMax。
                </div>
              )}
            </div>
          ) : null}
          {wb.knowledgeTestError ? (
            <div className="st-err-banner" data-knowledge-test-error>
              {wb.knowledgeTestError}
            </div>
          ) : null}
        </div>
      )}

      <div className="st-card-footnote">
        <details className="st-inline-details" data-knowledge-checklist>
          <summary>自建上游检查清单（使用自建 AnythingLLM 时展开查看）</summary>
          <ol style={{ margin: '8px 0 0', paddingLeft: '1.25rem' }}>
            <li>
              配置<strong>对话模型</strong>（LLM）：缺失会导致上传成功但问答失败。
            </li>
            <li>
              保持默认<strong>向量化模型</strong>（embedder）：开源内置，无需额外 Key。
            </li>
            <li>
              在 AnythingLLM 中生成 <strong>API Key</strong> 并填入上方。知识库问答消耗上游额度，不计入本应用钱包。
            </li>
          </ol>
        </details>
      </div>
    </SettingsSectionCard>
  )
}
