import type { SettingsWorkbench } from '../../useSettingsWorkbench'
import { VOICE_SOURCE_LABELS } from '../../../voiceCatalog'
import { modelHasCap } from '../../../modelCaps'
import { generateVoice, type VoiceOption } from '../../../api'
import { SettingRow, SettingsSectionCard } from '../../SettingsPrimitives'

type Props = { wb: SettingsWorkbench }

export function VoicesPane({ wb }: Props) {
  const audioModels = wb.models.filter((m) => modelHasCap(m, 'audio'))
  const voiceProviderId =
    wb.models.find((m) => m.key === wb.voiceModelKey)?.provider ||
    wb.voiceList?.voices[0]?.provider ||
    ''
  const caps = wb.voiceList?.capabilities
  const groups = new Map<string, VoiceOption[]>()
  for (const v of wb.voiceList?.voices ?? []) {
    const key = `${v.provider || '当前渠道'} · ${VOICE_SOURCE_LABELS[v.source || 'preset']}`
    const list = groups.get(key) || []
    list.push(v)
    groups.set(key, list)
  }
  const myCustom = wb.customVoices.filter((v) => !voiceProviderId || v.provider === voiceProviderId)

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

  return (
    <SettingsSectionCard
      id="voices"
      dataPane="voices"
      title="配音音色"
      subtitle="按渠道能力提供预置、账号、克隆/设计与自定义音色，支持在线试听。"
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
          (wb.voiceList ? `已加载 ${wb.voiceList.voices.length} 个可用音色` : '切换模型后音色目录与自定义能力将同步切换')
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
        stacked
        title="音色目录"
        subtitle={
          <>
            {caps?.supportsCustomVoiceId
              ? '该渠道支持自定义 voice_id：可在下方添加，保存后角色卡可选中。'
              : '该渠道仅支持预置/系统音色，不提供应用内自定义新增。'}
            {caps?.supportsClone || caps?.supportsDesign ? ' 克隆/设计入口需按渠道能力单独接入。' : ''}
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
          </>
        }
      >
        <div className="st-rules">
          {[...groups.entries()].map(([label, list]) => (
            <div key={label} className="st-rule">
              <header>
                <b>{label}</b>
                <span className="st-src">{list.length} 个</span>
              </header>
              <div className="st-voice-list">
                {list.map((v) => (
                  <div key={`${v.provider}:${v.id}`} className="st-voice-item">
                    <div className="st-voice-item-info">
                      <span className="st-voice-item-name">{v.label}</span>
                      <code className="st-inline-code">{v.id}</code>
                      {v.note ? <em className="st-voice-item-note">{v.note}</em> : null}
                    </div>
                    <button
                      type="button"
                      className="st-btn st-btn--compact st-btn--secondary"
                      onClick={async () => {
                        try {
                          const r = await generateVoice({
                            text: '这是一段音色试听。',
                            voice: v.id,
                            modelKey: wb.voiceModelKey,
                          })
                          wb.setVoicePreview(r.url)
                        } catch (e) {
                          wb.setVoiceError((e as Error).message)
                        }
                      }}
                    >
                      试听
                    </button>
                  </div>
                ))}
              </div>
            </div>
          ))}
          {!wb.voiceLoading && (wb.voiceList?.voices.length ?? 0) === 0 && (
            <p className="st-hint">当前目录没有音色。请检查 Key / 账号音色，或切换至预置渠道。</p>
          )}
        </div>

        {wb.voicePreview && (
          <div className="st-voice-preview">
            <span className="st-hint">试听预览</span>
            <audio src={wb.voicePreview} controls preload="metadata" />
          </div>
        )}
      </SettingRow>

      {caps?.supportsCustomVoiceId && (
        <SettingRow
          stacked
          title="添加自定义音色"
          subtitle="保存至本地设置库，供角色卡配音选择。"
        >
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
            <button type="button" className="st-btn st-btn--secondary" onClick={addCustom}>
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
        </SettingRow>
      )}
    </SettingsSectionCard>
  )
}
