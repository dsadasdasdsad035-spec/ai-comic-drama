import type { SettingsWorkbench } from '../../useSettingsWorkbench'
import PipelinePreviewCard from '../../PipelinePreviewCard'
import { CAP_META, STAGE_META } from '../../settingsMeta'
import { isRunnableModel, modelHasCap } from '../../../modelCaps'
import { capModelEntries, resolveStageModel, stageModelEntries } from '../../../ModelSelect'
import { SettingRow, SettingsSectionCard } from '../../SettingsPrimitives'

type Props = { wb: SettingsWorkbench }

export function RoutingPane({ wb }: Props) {
  const { models, defaults, stageModels, stageMaxTokens, settingsDraft } = wb

  return (
    <SettingsSectionCard
      id="routing"
      dataPane="routing"
      dataAttrs={{ 'data-settings-routing': true }}
      title="默认模型路由"
      subtitle="先选渠道，再选模型；批量生成走这里的默认，工作台里仍可临时改。"
      highlighted={wb.highlightedId === 'routing'}
    >
      <div className="st-card-pad st-card-pad--tight-bottom">
        <PipelinePreviewCard models={models} defaults={defaults} stageModels={stageModels} />
      </div>

      {CAP_META.map((c) => {
        const key = wb.defaults[c.cap] || ''
        const model = wb.models.find((m) => m.key === key)
        const providerId = model?.provider || ''
        const eligibleProviders = wb.providers.filter((p) =>
          wb.models.some((m) => m.provider === p.id && modelHasCap(m, c.cap) && isRunnableModel(m)),
        )
        const providerModels = capModelEntries({ models }, c.cap, undefined, key).filter(
          (m) => m.provider === providerId,
        )
        const invalid = Boolean(key) && (!model || !modelHasCap(model, c.cap) || !isRunnableModel(model))
        const providerMissingKey = wb.providers.find((p) => p.id === providerId)?.keyAvailable === false
        const statusCls = invalid ? 'bad' : providerMissingKey ? 'warn' : key ? 'ok' : 'muted'
        const statusText = invalid ? '失效' : providerMissingKey ? '缺 Key' : key ? '可用' : '未设置'
        const rowId = `row-routing-${c.cap}`

        return (
          <SettingRow
            key={c.cap}
            id={rowId}
            highlighted={wb.highlightedId === rowId}
            dataAttrs={{ 'data-routing-cap': c.cap }}
            title={
              <span className="st-row-title-inline">
                <span>{c.label}</span>
                <span className={`st-routing-pill ${statusCls}`}>{statusText}</span>
              </span>
            }
            subtitle={c.hint}
            control={
              <div className="st-routing-controls">
                <select
                  className="st-select st-select--provider"
                  aria-label={`${c.label} 渠道`}
                  value={providerId}
                  onChange={(e) => {
                    const pid = e.target.value
                    const first = wb.models.find(
                      (m) => m.provider === pid && modelHasCap(m, c.cap) && isRunnableModel(m),
                    )
                    wb.setDefaults((d) => ({ ...d, [c.cap]: first?.key || '' }))
                  }}
                >
                  <option value="">（选择渠道）</option>
                  {eligibleProviders.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.label}
                    </option>
                  ))}
                </select>
                <select
                  className="st-select st-select--model"
                  aria-label={`${c.label} 模型`}
                  value={key}
                  disabled={!providerId || providerModels.length === 0}
                  onChange={(e) => wb.setDefaults((d) => ({ ...d, [c.cap]: e.target.value }))}
                >
                  <option value="">（未设置）</option>
                  {providerModels.map((m) => (
                    <option key={m.key} value={m.key}>
                      {m.label} · {m.model || '未填模型 ID'}
                    </option>
                  ))}
                </select>
              </div>
            }
          />
        )
      })}

      <div
        id="row-stage-defaults"
        className={`st-subband${wb.highlightedId === 'row-stage-defaults' ? ' st-highlight-pulse' : ''}`}
      >
        <div className="st-subband-title">生成环节默认与输出上限</div>
        <p className="st-subband-hint">
          文本环节留空 = 跟随「文本 · 常规」；视觉留空 = 素材只给标签；输出上限留空 = 请求不带 max_tokens。
        </p>
      </div>

      {STAGE_META.map((s) => {
        const options = stageModelEntries(settingsDraft, s.stage)
        const resolved = resolveStageModel(settingsDraft, s.stage, {})
        const current = stageModels[s.stage] || ''
        const invalidStage = Boolean(current) && !options.some((m) => m.key === current)
        const emptyLabel =
          s.stage === 'vision'
            ? '（未绑定 · 只给标签）'
            : s.stage === 'videoVision'
              ? '（未绑定 · 回退关键帧）'
              : '（跟随文本默认）'
        const rowId = `row-stage-${s.stage}`

        return (
          <SettingRow
            key={s.stage}
            id={rowId}
            highlighted={wb.highlightedId === rowId}
            dataAttrs={{ 'data-stage-row': s.stage }}
            title={s.label}
            subtitle={
              <>
                <span>{s.hint}</span>
                <span className="st-stage-resolved-inline">
                  {' · '}
                  {resolved.entry ? `当前：${resolved.entry.label}` : resolved.invalidKey ? '模型不可用' : '未解析'}
                </span>
              </>
            }
            control={
              <div className="st-stage-controls">
                <select
                  className="st-select st-select--stage-model"
                  data-stage-model-select={s.stage}
                  aria-label={`${s.label} 模型`}
                  value={current}
                  onChange={(e) => {
                    wb.setStageModels((prev) => {
                      const next = { ...prev }
                      if (e.target.value) next[s.stage] = e.target.value
                      else delete next[s.stage]
                      return next
                    })
                  }}
                >
                  <option value="">{emptyLabel}</option>
                  {invalidStage && <option value={current}>配置的模型不可用（{current}）</option>}
                  {options.map((m) => (
                    <option key={m.key} value={m.key}>
                      {m.label} · {m.model || '未填模型 ID'}
                    </option>
                  ))}
                </select>
                <input
                  data-stage-max-tokens={s.stage}
                  type="number"
                  min={1}
                  max={200000}
                  step={1}
                  inputMode="numeric"
                  placeholder="输出上限"
                  title="输出上限（tokens）；留空 = 请求不带 max_tokens"
                  aria-label={`${s.label} 输出上限`}
                  className="st-input st-input--tokens"
                  value={stageMaxTokens[s.stage] ?? ''}
                  onChange={(e) => {
                    const raw = e.target.value.trim()
                    const n = Math.floor(Number(raw))
                    wb.setStageMaxTokens((prev) => {
                      const next = { ...prev }
                      if (!raw || !Number.isFinite(n) || n < 1) delete next[s.stage]
                      else next[s.stage] = n
                      return next
                    })
                  }}
                />
              </div>
            }
          />
        )
      })}

      <div className="st-card-footnote">
        角色三视图使用上方「图像 · 角色三视图」默认；角色板里仍可按单镜单独切换。
      </div>
    </SettingsSectionCard>
  )
}
