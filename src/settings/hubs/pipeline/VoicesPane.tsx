import { useEffect, useMemo, useState } from 'react'
import { ChevronDown, ChevronUp, Volume2, X } from 'lucide-react'
import type { SettingsWorkbench } from '../../useSettingsWorkbench'
import { VOICE_SOURCE_LABELS } from '../../../voiceCatalog'
import { modelHasCap } from '../../../modelCaps'
import { generateVoice, type VoiceOption } from '../../../api'
import { SettingRow, SettingsSectionCard } from '../../SettingsPrimitives'

type Props = { wb: SettingsWorkbench }

type VoiceGroup = {
  key: string
  label: string
  order: number
  voices: VoiceOption[]
}

const DEFAULT_VOICE_STORAGE_KEY = 'sb.settings.defaultVoiceByModel'

const LANGUAGE_PREFIX_RULES: Array<{ re: RegExp; label: string; order: number }> = [
  { re: /^chinese\s*\(mandarin\)/i, label: '中文（普通话）', order: 10 },
  { re: /^cantonese/i, label: '粤语', order: 11 },
  { re: /^english/i, label: '英语', order: 12 },
  { re: /^japanese/i, label: '日语', order: 13 },
  { re: /^korean/i, label: '韩语', order: 14 },
  { re: /^spanish/i, label: '西班牙语', order: 15 },
  { re: /^portuguese/i, label: '葡萄牙语', order: 16 },
  { re: /^french/i, label: '法语', order: 17 },
  { re: /^german/i, label: '德语', order: 18 },
  { re: /^russian/i, label: '俄语', order: 19 },
  { re: /^italian/i, label: '意大利语', order: 20 },
  { re: /^indonesian/i, label: '印尼语', order: 21 },
  { re: /^dutch/i, label: '荷兰语', order: 22 },
  { re: /^thai/i, label: '泰语', order: 23 },
  { re: /^vietnamese/i, label: '越南语', order: 24 },
  { re: /^arabic/i, label: '阿拉伯语', order: 25 },
  { re: /^turkish/i, label: '土耳其语', order: 26 },
  { re: /^polish/i, label: '波兰语', order: 27 },
  { re: /^ukrainian/i, label: '乌克兰语', order: 28 },
  { re: /^romanian/i, label: '罗马尼亚语', order: 29 },
  { re: /^greek/i, label: '希腊语', order: 30 },
  { re: /^czech/i, label: '捷克语', order: 31 },
  { re: /^finnish/i, label: '芬兰语', order: 32 },
  { re: /^hindi/i, label: '印地语', order: 33 },
]

const SOURCE_ORDER: Record<string, number> = {
  custom: 1,
  account: 2,
  clone: 3,
  design: 4,
  system: 5,
}

function classifyVoiceGroup(v: VoiceOption): { key: string; label: string; order: number } {
  const src = v.source || 'preset'
  if (src !== 'preset') {
    const srcLabel = VOICE_SOURCE_LABELS[src] || src
    return {
      key: `src:${src}`,
      label: `${srcLabel}音色`,
      order: SOURCE_ORDER[src] ?? 8,
    }
  }
  const rawId = String(v.id || '').trim()
  const rawLabel = String(v.label || '').trim()
  for (const rule of LANGUAGE_PREFIX_RULES) {
    if (rule.re.test(rawId)) {
      return {
        key: `lang:${rule.label}`,
        label: `预置 · ${rule.label}`,
        order: rule.order,
      }
    }
  }
  if (/粤语/.test(rawLabel)) {
    return { key: 'lang:粤语', label: '预置 · 粤语', order: 11 }
  }
  if (/[\u4e00-\u9fff]/.test(rawLabel)) {
    return { key: 'lang:中文（普通话）', label: '预置 · 中文（普通话）', order: 10 }
  }
  return { key: 'lang:通用 / 英语', label: '预置 · 通用 / 英语', order: 35 }
}

function groupVoicesByCategory(voices: VoiceOption[]): VoiceGroup[] {
  const map = new Map<string, VoiceGroup>()
  for (const v of voices) {
    const cls = classifyVoiceGroup(v)
    const existing = map.get(cls.key)
    if (existing) {
      existing.voices.push(v)
    } else {
      map.set(cls.key, {
        key: cls.key,
        label: cls.label,
        order: cls.order,
        voices: [v],
      })
    }
  }
  return [...map.values()].sort((a, b) => a.order - b.order || b.voices.length - a.voices.length)
}

function formatVoiceOptionLabel(v: VoiceOption): string {
  const label = (v.label || '').trim()
  const id = (v.id || '').trim()
  if (!label || label === id) return id
  return `${label} · ${id}`
}

function readStoredVoiceMap(): Record<string, string> {
  if (typeof window === 'undefined') return {}
  try {
    const raw = window.localStorage.getItem(DEFAULT_VOICE_STORAGE_KEY)
    if (!raw) return {}
    const parsed = JSON.parse(raw)
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, string>) : {}
  } catch {
    return {}
  }
}

function writeStoredVoiceForModel(modelKey: string, voiceId: string) {
  if (typeof window === 'undefined' || !modelKey || !voiceId) return
  try {
    const cur = readStoredVoiceMap()
    cur[modelKey] = voiceId
    window.localStorage.setItem(DEFAULT_VOICE_STORAGE_KEY, JSON.stringify(cur))
  } catch {
    /* 忽略本地存储写入异常 */
  }
}

export function VoicesPane({ wb }: Props) {
  const [catalogOpen, setCatalogOpen] = useState(false)
  const [search, setSearch] = useState('')
  const [groupFilter, setGroupFilter] = useState('all')
  const [selectedVoiceId, setSelectedVoiceId] = useState('')
  const [previewBusyId, setPreviewBusyId] = useState('')
  const [previewVoiceLabel, setPreviewVoiceLabel] = useState('')

  const audioModels = wb.models.filter((m) => modelHasCap(m, 'audio'))
  const voices = wb.voiceList?.voices ?? []
  const voiceProviderId =
    wb.models.find((m) => m.key === wb.voiceModelKey)?.provider ||
    voices[0]?.provider ||
    ''
  const caps = wb.voiceList?.capabilities

  const groups = useMemo(() => groupVoicesByCategory(voices), [voices])
  const myCustom = useMemo(
    () => wb.customVoices.filter((v) => !voiceProviderId || v.provider === voiceProviderId),
    [wb.customVoices, voiceProviderId],
  )

  // 模型或目录变化时，保持合法的默认音色选中项（优先读取本地记忆，否则落到首项）
  useEffect(() => {
    if (voices.length === 0) {
      setSelectedVoiceId('')
      return
    }
    const stored = wb.voiceModelKey ? readStoredVoiceMap()[wb.voiceModelKey] : ''
    setSelectedVoiceId((cur) => {
      if (cur && voices.some((v) => v.id === cur)) return cur
      if (stored && voices.some((v) => v.id === stored)) return stored
      return voices[0].id
    })
  }, [voices, wb.voiceModelKey])

  // 分组筛选在目录切换后失效时自动重置
  useEffect(() => {
    if (groupFilter !== 'all' && !groups.some((g) => g.key === groupFilter)) {
      setGroupFilter('all')
    }
  }, [groups, groupFilter])

  const selectedVoice = useMemo(
    () => voices.find((v) => v.id === selectedVoiceId) || null,
    [voices, selectedVoiceId],
  )

  const filteredGroups = useMemo(() => {
    const q = search.trim().toLowerCase()
    const out: VoiceGroup[] = []
    for (const g of groups) {
      if (groupFilter !== 'all' && g.key !== groupFilter) continue
      const matched = q
        ? g.voices.filter((v) =>
            `${v.label || ''} ${v.id || ''} ${v.note || ''} ${g.label}`.toLowerCase().includes(q),
          )
        : g.voices
      if (matched.length > 0) {
        out.push({ ...g, voices: matched })
      }
    }
    return out
  }, [groups, groupFilter, search])

  const filteredCount = useMemo(
    () => filteredGroups.reduce((sum, g) => sum + g.voices.length, 0),
    [filteredGroups],
  )

  const pickVoice = (voiceId: string) => {
    setSelectedVoiceId(voiceId)
    if (wb.voiceModelKey && voiceId) {
      writeStoredVoiceForModel(wb.voiceModelKey, voiceId)
    }
  }

  const previewVoice = async (v: VoiceOption | null) => {
    if (!v || previewBusyId) return
    setPreviewBusyId(v.id)
    wb.setVoiceError('')
    try {
      const r = await generateVoice({
        text: '这是一段音色试听。',
        voice: v.id,
        modelKey: wb.voiceModelKey,
      })
      wb.setVoicePreview(r.url)
      setPreviewVoiceLabel(v.label || v.id)
      pickVoice(v.id)
    } catch (e) {
      wb.setVoiceError((e as Error).message)
    } finally {
      setPreviewBusyId('')
    }
  }

  const addCustom = () => {
    const voiceId = wb.voiceForm.voiceId.trim()
    if (!voiceId) {
      wb.setVoiceError('先填 voice_id')
      return
    }
    if (!voiceProviderId) {
      wb.setVoiceError('当前模型没有渠道信息，不能添加自定义音色')
      return
    }
    const label = wb.voiceForm.label.trim() || voiceId
    wb.setCustomVoices((prev) => [
      ...prev.filter((v) => !(v.provider === voiceProviderId && v.voiceId === voiceId)),
      {
        id: `${voiceProviderId}:${voiceId}`,
        label,
        provider: voiceProviderId,
        modelKey: wb.voiceModelKey,
        voiceId,
        ...(wb.voiceForm.note.trim() ? { note: wb.voiceForm.note.trim() } : {}),
        createdAt: new Date().toISOString(),
      },
    ])
    wb.setVoiceForm({ label: '', voiceId: '', note: '' })
    wb.setVoiceError('')
  }

  const summaryParts: string[] = []
  if (groups.length > 0) {
    summaryParts.push(`${groups.length} 个分组`)
  }
  if (myCustom.length > 0) {
    summaryParts.push(`含 ${myCustom.length} 个自定义`)
  } else if (caps?.supportsCustomVoiceId) {
    summaryParts.push('支持添加自定义 voice_id')
  }

  return (
    <SettingsSectionCard
      id="voices"
      dataPane="voices"
      title="配音音色"
      subtitle="按渠道能力提供预置、账号、克隆/设计与自定义音色，支持快速试听与按需展开目录管理。"
      action={
        <button
          type="button"
          className="st-btn st-btn--secondary"
          onClick={() => void wb.refreshVoices(true)}
          disabled={wb.voiceLoading || !wb.voiceModelKey}
        >
          {wb.voiceLoading ? '刷新中…' : '刷新音色'}
        </button>
      }
      highlighted={wb.highlightedId === 'voices'}
    >
      <SettingRow
        id="row-voices-model"
        highlighted={wb.highlightedId === 'row-voices-model'}
        title="当前音频模型"
        subtitle={
          wb.voiceError ||
          wb.voiceList?.error ||
          (wb.voiceList ? `已加载 ${voices.length} 个可用音色` : '切换模型后音色目录与自定义能力将同步切换')
        }
        control={
          <select
            className="st-select st-control-w"
            value={wb.voiceModelKey}
            onChange={(e) => wb.setVoiceModelKey(e.target.value)}
          >
            <option value="">跟随设置默认</option>
            {audioModels.map((m) => (
              <option key={m.key} value={m.key}>
                {m.label}
              </option>
            ))}
          </select>
        }
      />

      <SettingRow
        id="row-voices-default"
        highlighted={wb.highlightedId === 'row-voices-default'}
        title="默认音色"
        subtitle={
          selectedVoice
            ? `当前已选：${selectedVoice.label}${selectedVoice.label !== selectedVoice.id ? `（${selectedVoice.id}）` : ''}；角色卡未单独指定时优先参考。`
            : wb.voiceLoading
              ? '正在加载可用音色…'
              : '当前渠道暂无可用音色，请先检查渠道 Key 或刷新音色。'
        }
        control={
          <div className="st-voice-controls">
            <select
              className="st-select st-select--voice"
              data-voices-select
              aria-label="选择默认音色"
              value={selectedVoiceId}
              disabled={wb.voiceLoading || voices.length === 0}
              onChange={(e) => pickVoice(e.target.value)}
            >
              {voices.length === 0 ? (
                <option value="">{wb.voiceLoading ? '加载中…' : '（无可用音色）'}</option>
              ) : (
                groups.map((g) => (
                  <optgroup key={g.key} label={`${g.label} (${g.voices.length})`}>
                    {g.voices.map((v) => (
                      <option key={`${v.provider || ''}:${v.id}`} value={v.id}>
                        {formatVoiceOptionLabel(v)}
                      </option>
                    ))}
                  </optgroup>
                ))
              )}
            </select>
            <button
              type="button"
              className="st-btn st-btn--compact st-btn--secondary"
              data-voices-preview-btn
              disabled={!selectedVoice || Boolean(previewBusyId)}
              onClick={() => void previewVoice(selectedVoice)}
              title="试听当前选中的音色"
            >
              <Volume2 size={13} aria-hidden />
              <span>{previewBusyId && previewBusyId === selectedVoice?.id ? '生成中…' : '试听'}</span>
            </button>
          </div>
        }
      />

      {wb.voicePreview ? (
        <div className="st-voice-preview-strip" data-voices-preview-strip>
          <span className="st-voice-preview-label">
            试听预览{previewVoiceLabel ? ` · ${previewVoiceLabel}` : ''}
          </span>
          <audio src={wb.voicePreview} controls preload="metadata" />
          <button
            type="button"
            className="st-secret-btn"
            aria-label="关闭试听条"
            title="关闭"
            onClick={() => wb.setVoicePreview('')}
          >
            <X size={13} aria-hidden />
          </button>
        </div>
      ) : null}

      <SettingRow
        id="row-voices-catalog"
        className={catalogOpen ? 'st-collapse-summary-row is-open' : 'st-collapse-summary-row'}
        title={
          <span className="st-row-title-inline">
            <span>完整音色目录</span>
            <span className="st-count-badge" data-voices-count>
              {voices.length}
            </span>
          </span>
        }
        subtitle={
          voices.length === 0
            ? wb.voiceLoading
              ? '正在读取渠道音色目录…'
              : '当前目录为空；可检查渠道 Key 或点击右上角「刷新音色」。'
            : `${summaryParts.join(' · ')}；默认收起以保持页面紧凑，点击展开可搜索、筛选、试听与管理自定义音色。`
        }
        control={
          <button
            type="button"
            className="st-btn st-btn--compact st-btn--secondary"
            data-voices-toggle
            aria-expanded={catalogOpen}
            onClick={() => setCatalogOpen((v) => !v)}
          >
            {catalogOpen ? (
              <>
                <ChevronUp size={13} aria-hidden />
                <span>收起</span>
              </>
            ) : (
              <>
                <ChevronDown size={13} aria-hidden />
                <span>展开管理</span>
              </>
            )}
          </button>
        }
      />

      {catalogOpen ? (
        <div className="st-card-pad st-collapse-body" data-voices-catalog-panel>
          <div className="st-toolbar">
            <input
              type="search"
              className="st-input st-search"
              data-voices-search
              placeholder={`搜索 ${voices.length} 个音色的名称 / voice_id / 备注…`}
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
            <select
              className="st-select"
              data-voices-group-filter
              aria-label="按音色分类筛选"
              value={groupFilter}
              onChange={(e) => setGroupFilter(e.target.value)}
            >
              <option value="all">全部分组（{voices.length}）</option>
              {groups.map((g) => (
                <option key={g.key} value={g.key}>
                  {g.label}（{g.voices.length}）
                </option>
              ))}
            </select>
            <span className="st-hint board-list-toolbar-meta">
              {search.trim() || groupFilter !== 'all'
                ? `匹配 ${filteredCount} / ${voices.length}`
                : `共 ${voices.length} 个`}
            </span>
          </div>

          <div className="st-collapse-viewport">
            <div className="st-rules">
              {filteredGroups.map((g) => (
                <div key={g.key} className="st-rule">
                  <header>
                    <b>{g.label}</b>
                    <span className="st-count-badge">{g.voices.length}</span>
                  </header>
                  <div className="st-voice-list">
                    {g.voices.map((v) => {
                      const isPicked = v.id === selectedVoiceId
                      const isBusy = previewBusyId === v.id
                      return (
                        <div
                          key={`${v.provider || ''}:${v.id}`}
                          className={`st-voice-item${isPicked ? ' is-picked' : ''}`}
                        >
                          <div className="st-voice-item-info">
                            <span className="st-voice-item-name">{v.label}</span>
                            <code className="st-inline-code">{v.id}</code>
                            {v.note ? <em className="st-voice-item-note">{v.note}</em> : null}
                          </div>
                          <div className="st-inline-actions">
                            <button
                              type="button"
                              className="st-btn st-btn--compact st-btn--secondary"
                              disabled={isPicked}
                              onClick={() => pickVoice(v.id)}
                            >
                              {isPicked ? '已选' : '选用'}
                            </button>
                            <button
                              type="button"
                              className="st-btn st-btn--compact st-btn--secondary"
                              disabled={Boolean(previewBusyId)}
                              onClick={() => void previewVoice(v)}
                            >
                              {isBusy ? '生成中…' : '试听'}
                            </button>
                          </div>
                        </div>
                      )
                    })}
                  </div>
                </div>
              ))}
              {!wb.voiceLoading && filteredGroups.length === 0 && (
                <p className="st-hint">
                  {voices.length === 0
                    ? '当前目录没有音色。请检查 Key / 账号音色，或切换至预置渠道。'
                    : '没有匹配的音色，试试放宽搜索或分组筛选。'}
                </p>
              )}
            </div>
          </div>

          {caps?.supportsCustomVoiceId ? (
            <div className="st-voice-custom-box">
              <div className="st-voice-custom-head">
                <div>
                  <strong>添加自定义音色</strong>
                  <p className="st-hint" style={{ margin: '2px 0 0' }}>
                    保存至本地设置库，供角色卡配音选择。
                    {wb.voiceList?.providerKind === 'elevenlabs' && (
                      <>
                        {' '}
                        可先到{' '}
                        <a href="https://elevenlabs.io/app/voice-lab" target="_blank" rel="noreferrer">
                          ElevenLabs VoiceLab
                        </a>{' '}
                        创建/克隆，再将 voice_id 填到下方。
                      </>
                    )}
                  </p>
                </div>
                {myCustom.length > 0 ? <span className="st-count-badge">{myCustom.length}</span> : null}
              </div>

              <div className="st-grid st-grid--3">
                <label className="st-field">
                  <span>显示名</span>
                  <input
                    className="st-input"
                    value={wb.voiceForm.label}
                    onChange={(e) => wb.setVoiceForm({ ...wb.voiceForm, label: e.target.value })}
                    placeholder="我的音色"
                  />
                </label>
                <label className="st-field">
                  <span>voice_id</span>
                  <input
                    className="st-input"
                    value={wb.voiceForm.voiceId}
                    onChange={(e) => wb.setVoiceForm({ ...wb.voiceForm, voiceId: e.target.value })}
                    placeholder="供应商的 voice id"
                  />
                </label>
                <label className="st-field">
                  <span>备注（可选）</span>
                  <input
                    className="st-input"
                    value={wb.voiceForm.note}
                    onChange={(e) => wb.setVoiceForm({ ...wb.voiceForm, note: e.target.value })}
                    placeholder="音色风格说明"
                  />
                </label>
              </div>
              <div className="st-inline-actions" style={{ marginTop: 10 }}>
                <button type="button" className="st-btn st-btn--compact st-btn--secondary" onClick={addCustom}>
                  + 添加自定义音色
                </button>
              </div>
              {myCustom.length > 0 && (
                <div className="st-voice-list" style={{ marginTop: 10 }}>
                  {myCustom.map((v) => (
                    <div key={v.id} className="st-voice-item">
                      <div className="st-voice-item-info">
                        <span className="st-voice-item-name">{v.label}</span>
                        <code className="st-inline-code">{v.voiceId}</code>
                      </div>
                      <button
                        type="button"
                        className="st-btn st-btn--compact st-btn--danger"
                        onClick={() => wb.setCustomVoices((prev) => prev.filter((x) => x.id !== v.id))}
                      >
                        删除
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          ) : (
            <p className="st-hint" style={{ margin: '10px 0 0' }}>
              该渠道仅支持预置/系统音色，不提供应用内自定义新增。
              {caps?.supportsClone || caps?.supportsDesign ? ' 克隆/设计入口需按渠道能力单独接入。' : ''}
            </p>
          )}
        </div>
      ) : null}
    </SettingsSectionCard>
  )
}
