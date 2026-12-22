import { useState } from 'react'
import { ChevronDown, ChevronUp } from 'lucide-react'
import type { SettingsWorkbench } from '../../useSettingsWorkbench'
import type { ProviderKind } from '../../../api'
import { isRunnableModel, modelCapsLabel } from '../../../modelCaps'
import {
  KIND_META,
  PROVIDER_CAPS,
  PROVIDER_PRESETS,
  capsOf,
  kindShortLabel,
  providerInitial,
  providerKeyPlaceholder,
} from '../../settingsMeta'
import { SecretInput, SettingsSectionCard } from '../../SettingsPrimitives'

type Props = { wb: SettingsWorkbench }

export function ProvidersPane({ wb }: Props) {
  const [openModelsByProvider, setOpenModelsByProvider] = useState<Record<string, boolean>>({})
  const [searchByProvider, setSearchByProvider] = useState<Record<string, string>>({})

  const toggleProviderModels = (pid: string) => {
    setOpenModelsByProvider((prev) => ({ ...prev, [pid]: !prev[pid] }))
  }

  const addAction = (
    <div className="st-add-wrap">
      <button
        type="button"
        className="st-btn st-btn--secondary"
        onClick={() => wb.setAddMenu((v) => !v)}
      >
        + 新增渠道
      </button>
      {wb.addMenu && (
        <>
          <div className="st-menu-backdrop" onClick={() => wb.setAddMenu(false)} />
          <div className="st-menu" role="menu">
            {PROVIDER_PRESETS.map((preset) => {
              const exists = Boolean(preset.id) && wb.providers.some((p) => p.id === preset.id)
              return (
                <button
                  key={preset.id || 'custom'}
                  type="button"
                  role="menuitem"
                  disabled={exists}
                  onClick={() => wb.addProviderFromPreset(preset)}
                >
                  <b>{preset.label}</b>
                  <em>{preset.note}</em>
                  {exists && <span>已存在</span>}
                </button>
              )
            })}
          </div>
        </>
      )}
    </div>
  )

  return (
    <SettingsSectionCard
      id="providers"
      dataPane="providers"
      title="渠道与 API Key"
      subtitle="每个渠道只出现一次；用途决定它能出现在哪些能力里。"
      action={addAction}
      highlighted={wb.highlightedId === 'providers'}
    >
      <div className="st-card-pad">
        <div className="st-providers st-providers--single">
          {wb.providers.map((p) => {
            const result = wb.tested[p.id]
            const badge = result
              ? result.ok
                ? '可用'
                : result.kind === 'billing'
                  ? '余额不足'
                  : result.kind === 'auth'
                    ? '鉴权失败'
                    : '不可用'
              : p.keyAvailable === false
                ? '缺 Key'
                : p.keyAvailable
                  ? '已配置'
                  : '未测试'
            const badgeClass = result
              ? result.ok
                ? 'ok'
                : 'bad'
              : p.keyAvailable === false
                ? 'bad'
                : p.keyAvailable
                  ? 'ok'
                  : 'muted'
            const providerModels = wb.models.filter((m) => m.provider === p.id)
            const count = providerModels.length
            const runnableCount = providerModels.filter(isRunnableModel).length
            const modelsOpen = Boolean(openModelsByProvider[p.id])
            const q = (searchByProvider[p.id] || '').trim().toLowerCase()
            const visibleProviderModels = modelsOpen
              ? q
                ? providerModels.filter((m) => `${m.label} ${m.model}`.toLowerCase().includes(q))
                : providerModels
              : []
            const isPreset = PROVIDER_PRESETS.some((x) => x.id === p.id)
            const connOpen = p.keyAvailable === false || Boolean(String(p.apiKey || '').trim())
            const domId = `provider-${p.id}`
            return (
              <article
                key={p.id}
                id={domId}
                className={`st-prov st-prov-card st-prov-card--${badgeClass}${wb.highlightedId === domId ? ' st-highlight-pulse' : ''}`}
                data-pid={p.id}
              >
                <header className="st-prov-card-head">
                  <div className="st-prov-avatar" aria-hidden>
                    {providerInitial(p.label, p.id)}
                  </div>
                  <div className="st-prov-card-titles">
                    <input
                      className="st-prov-name"
                      value={p.label}
                      aria-label="渠道显示名"
                      onChange={(e) => wb.patchProvider(p.id, { label: e.target.value })}
                    />
                    <div className="st-prov-card-meta">
                      {isPreset ? (
                        <span className="st-kind-badge">{kindShortLabel(p.kind)}</span>
                      ) : (
                        <select
                          className="st-prov-kind-select"
                          value={p.kind}
                          aria-label="渠道类型"
                          onChange={(e) => wb.patchProvider(p.id, { kind: e.target.value as ProviderKind })}
                        >
                          {KIND_META.map((k) => (
                            <option key={k.kind} value={k.kind}>
                              {k.label}
                            </option>
                          ))}
                        </select>
                      )}
                      <span className="st-prov-model-pill">{count} 个模型</span>
                    </div>
                  </div>
                  <span className={`st-badge ${badgeClass}`}>{badge}</span>
                </header>

                {p.note ? <p className="st-prov-card-desc">{p.note}</p> : null}

                <details className="st-prov-details" open={connOpen}>
                  <summary>连接配置（Base URL 与 API Key）</summary>
                  <div className="st-prov-fields">
                    <label className="st-field">
                      <span>Base URL</span>
                      <input
                        className="st-input"
                        value={p.baseUrl}
                        onChange={(e) => wb.patchProvider(p.id, { baseUrl: e.target.value })}
                      />
                    </label>
                    <label className="st-field">
                      <span>API Key</span>
                      <SecretInput
                        value={p.apiKey || ''}
                        placeholder={providerKeyPlaceholder(p.kind)}
                        onCopied={() => wb.toast(`已复制 ${p.label} API Key`)}
                        onChange={(e) =>
                          wb.patchProvider(p.id, { apiKey: e.target.value, keyAvailable: undefined })
                        }
                      />
                    </label>
                  </div>
                </details>

                <div className="st-prov-caps">
                  <span className="st-cap-label">用途</span>
                  {PROVIDER_CAPS.map((x) => (
                    <button
                      key={x.pc}
                      type="button"
                      className={`st-cap ${capsOf(p).includes(x.pc) ? 'on' : ''}`}
                      onClick={() => wb.toggleProviderCap(p, x.pc)}
                      title={`这个渠道是否承接${x.label}`}
                    >
                      {x.label}
                    </button>
                  ))}
                </div>

                {count > 0 ? (
                  <div className="st-prov-models-box">
                    <div className="st-prov-models-bar">
                      <span className="st-prov-models-title">
                        <span>已同步模型</span>
                        <span className="st-count-badge">{count}</span>
                        {runnableCount < count ? (
                          <span className="st-prov-models-sub">可运行 {runnableCount}</span>
                        ) : null}
                      </span>
                      <button
                        type="button"
                        className="st-btn st-btn--compact st-btn--secondary"
                        data-provider-models-toggle={p.id}
                        aria-expanded={modelsOpen}
                        onClick={() => toggleProviderModels(p.id)}
                      >
                        {modelsOpen ? (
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
                    </div>

                    {modelsOpen ? (
                      <div className="st-prov-models-panel">
                        {count > 8 ? (
                          <input
                            className="st-input st-prov-models-search"
                            placeholder={`筛选 ${p.label} 下的 ${count} 个模型…`}
                            value={searchByProvider[p.id] || ''}
                            onChange={(e) =>
                              setSearchByProvider((prev) => ({ ...prev, [p.id]: e.target.value }))
                            }
                          />
                        ) : null}
                        <div className="st-prov-models-list">
                          {visibleProviderModels.map((m) => {
                            const runnable = isRunnableModel(m)
                            const sameName = !m.model || m.label === m.model
                            return (
                              <div key={m.key} className={`st-prov-models-item${runnable ? '' : ' is-muted'}`}>
                                <div className="st-prov-models-item-main">
                                  <span className="st-prov-models-item-name">{m.label || m.model || m.key}</span>
                                  {!sameName ? (
                                    <code className="st-inline-code">{m.model}</code>
                                  ) : null}
                                </div>
                                <div className="st-prov-models-item-meta">
                                  <span className="st-prov-models-caps">{modelCapsLabel(m) || '未声明'}</span>
                                  {!runnable ? <b className="st-badge bad">未接入</b> : null}
                                  <button
                                    type="button"
                                    className="st-prov-models-edit-btn"
                                    onClick={() => {
                                      wb.setProviderFilter(p.id)
                                      wb.setCapFilter('all')
                                      wb.setModelSearch('')
                                      wb.setExpandedModel(m.key)
                                      wb.jumpToTarget({ hub: 'models', anchor: 'models', targetId: `model-${m.key}` })
                                    }}
                                  >
                                    编辑
                                  </button>
                                </div>
                              </div>
                            )
                          })}
                          {visibleProviderModels.length === 0 ? (
                            <div className="st-prov-models-empty">没有匹配的模型</div>
                          ) : null}
                        </div>
                      </div>
                    ) : null}
                  </div>
                ) : null}

                <footer className="st-prov-foot">
                  {p.kind === 'apimart' && (
                    <button
                      type="button"
                      className="st-btn st-btn--compact st-btn--secondary"
                      onClick={() => wb.openCatalog(p)}
                    >
                      同步目录
                    </button>
                  )}
                  <button
                    type="button"
                    className="st-btn st-btn--compact st-btn--secondary"
                    disabled={!!wb.testing[p.id]}
                    onClick={() => void wb.runTest(p)}
                    title="用最轻的请求验证 Key / baseUrl"
                  >
                    {wb.testing[p.id] ? '测试中…' : '测试连通'}
                  </button>
                  <span className="spacer" />
                  <button
                    type="button"
                    className="st-btn st-btn--compact st-btn--danger"
                    onClick={() => wb.removeProvider(p)}
                    title="删除渠道及其模型"
                  >
                    删除
                  </button>
                </footer>

                {result && (
                  <div className={`st-test ${result.ok ? 'ok' : 'bad'}`}>
                    <b>{result.ok ? '可用' : '不可用'}</b>
                    {typeof result.latency === 'number' && result.latency > 0 ? ` · ${result.latency}ms` : ''}
                    {' · '}
                    {result.message}
                    {result.endpoint && <code className="st-test-ep">{result.endpoint}</code>}
                  </div>
                )}
              </article>
            )
          })}
          {wb.providers.length === 0 && (
            <div className="st-empty-state st-model-empty">还没有渠道，点右上角「+ 新增渠道」开始配置</div>
          )}
        </div>
      </div>
    </SettingsSectionCard>
  )
}
