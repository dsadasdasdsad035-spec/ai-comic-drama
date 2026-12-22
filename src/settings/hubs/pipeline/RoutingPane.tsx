import type { SettingsWorkbench } from '../../useSettingsWorkbench'
import type { ModelEntry, Provider } from '../../../api'
import PipelinePreviewCard from '../../PipelinePreviewCard'
import { CAP_META, STAGE_META } from '../../settingsMeta'
import { isRunnableModel, modelHasCap } from '../../../modelCaps'
import { capModelEntries, resolveStageModel, stageModelEntries } from '../../../ModelSelect'
import { SettingRow, SettingsSectionCard } from '../../SettingsPrimitives'

type Props = { wb: SettingsWorkbench }

type ProviderModelGroup = {
  providerId: string
  label: string
  missingKey: boolean
  models: ModelEntry[]
}

function formatModelOptionLabel(m: ModelEntry): string {
  const label = (m.label || '').trim()
  const model = (m.model || '').trim()
  if (!model) return `${label || m.key} · 未填模型 ID`
  if (!label || label === model) return model
  return `${label} · ${model}`
}

function groupModelsByProvider(entries: ModelEntry[], providers: Provider[]): ProviderModelGroup[] {
  const byProvider = new Map<string, ModelEntry[]>()
  for (const m of entries) {
    const pid = m.provider || '__unknown__'
    const list = byProvider.get(pid)
    if (list) list.push(m)
    else byProvider.set(pid, [m])
  }

  const groups: ProviderModelGroup[] = []
  const seen = new Set<string>()
  for (const p of providers) {
    const list = byProvider.get(p.id)
    if (!list || list.length === 0) continue
    seen.add(p.id)
    groups.push({
      providerId: p.id,
      label: p.label || p.id,
      missingKey: p.keyAvailable === false,
      models: list,
    })
  }
  for (const [pid, list] of byProvider.entries()) {
    if (seen.has(pid) || list.length === 0) continue
    groups.push({
      providerId: pid,
      label: pid === '__unknown__' ? '其他渠道' : `其他渠道（${pid}）`,
      missingKey: false,
      models: list,
    })
  }
  return groups
}

export function RoutingPane({ wb }: Props) {
  const { models, defaults, stageModels, stageMaxTokens, settingsDraft } = wb

  return (
    <SettingsSectionCard
      id="routing"
      dataPane="routing"
      dataAttrs={{ 'data-settings-routing': true }}
      title="默认模型路由"
      subtitle="按渠道分组选择各场景默认模型；批量生成走这里的默认，工作台里仍可临时改。"
      highlighted={wb.highlightedId === 'routing'}
    >
      <div className="st-card-pad st-card-pad--tight-bottom">
        <PipelinePreviewCard models={models} defaults={defaults} stageModels={stageModels} />
      </div>

      {CAP_META.map((c) => {
        const key = wb.defaults[c.cap] || ''
        const model = wb.models.find((m) => m.key === key)
        const providerId = model?.provider || ''
        const options = capModelEntries({ models }, c.cap, undefined, key)
        const grouped = groupModelsByProvider(options, wb.providers)
        const invalid = Boolean(key) && (!model || !modelHasCap(model, c.cap) || !isRunnableModel(model))
        const needsFallback = Boolean(key) && !options.some((m) => m.key === key)
        const providerMissingKey =
          !invalid &&
          Boolean(providerId) &&
          wb.providers.find((p) => p.id === providerId)?.keyAvailable === false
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
                <span
                  className={`st-routing-pill ${statusCls}`}
                  title={
                    invalid
                      ? '当前选中的默认模型已失效或不可运行，请重新选择'
                      : providerMissingKey
                        ? '所属渠道缺少 API Key'
                        : undefined
                  }
                >
                  {statusText}
                </span>
              </span>
            }
            subtitle={
              invalid ? (
                <>
                  <span>{c.hint}</span>
                  <span className="st-row-sub-warn"> · 默认模型已失效，请重新选择</span>
                </>
              ) : (
                c.hint
              )
            }
            control={
              <select
                className={`st-select st-select--routing${invalid ? ' is-invalid' : providerMissingKey ? ' is-warn' : ''}`}
                data-routing-model-select={c.cap}
                aria-label={`${c.label} 模型`}
                value={key}
                onChange={(e) => wb.setDefaults((d) => ({ ...d, [c.cap]: e.target.value }))}
              >
                <option value="">（未设置）</option>
                {needsFallback && (
                  <option value={key}>
                    ⚠ 失效：{model ? formatModelOptionLabel(model) : key}
                  </option>
                )}
                {grouped.map((g) => (
                  <optgroup key={g.providerId} label={g.missingKey ? `${g.label}（缺 Key）` : g.label}>
                    {g.models.map((m) => (
                      <option key={m.key} value={m.key}>
                        {formatModelOptionLabel(m)}
                      </option>
                    ))}
                  </optgroup>
                ))}
              </select>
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
        const grouped = groupModelsByProvider(options, wb.providers)
        const resolved = resolveStageModel(settingsDraft, s.stage, {})
        const current = stageModels[s.stage] || ''
        const currentEntry = current ? models.find((m) => m.key === current) : undefined
        const invalidStage = Boolean(current) && !options.some((m) => m.key === current)
        const stageProviderMissingKey =
          !invalidStage &&
          Boolean(currentEntry?.provider) &&
          wb.providers.find((p) => p.id === currentEntry?.provider)?.keyAvailable === false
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
            title={
              <span className="st-row-title-inline">
                <span>{s.label}</span>
                {invalidStage ? (
                  <span className="st-routing-pill bad" title="当前绑定的环节模型不可用或已删除">
                    失效
                  </span>
                ) : stageProviderMissingKey ? (
                  <span className="st-routing-pill warn" title="所属渠道缺少 API Key">
                    缺 Key
                  </span>
                ) : null}
              </span>
            }
            subtitle={
              <>
                <span>{s.hint}</span>
                <span className={invalidStage ? 'st-row-sub-warn' : 'st-stage-resolved-inline'}>
                  {' · '}
                  {resolved.entry ? `当前：${resolved.entry.label}` : resolved.invalidKey ? '模型不可用' : '未解析'}
                </span>
              </>
            }
            control={
              <div className="st-stage-controls">
                <select
                  className={`st-select st-select--stage-model${invalidStage ? ' is-invalid' : stageProviderMissingKey ? ' is-warn' : ''}`}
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
                  {invalidStage && (
                    <option value={current}>
                      ⚠ 失效：{currentEntry ? formatModelOptionLabel(currentEntry) : current}
                    </option>
                  )}
                  {grouped.map((g) => (
                    <optgroup key={g.providerId} label={g.missingKey ? `${g.label}（缺 Key）` : g.label}>
                      {g.models.map((m) => (
                        <option key={m.key} value={m.key}>
                          {formatModelOptionLabel(m)}
                        </option>
                      ))}
                    </optgroup>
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
