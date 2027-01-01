import { useMemo, useState } from 'react'
import type { AppSettings, Cap } from './api'
import type { AssetNodeType, ShotNodeType } from './data'
import { isMusicAudioModel, resolveMusicModelKey } from './assetCardGeneration'
import { resolveShotsFromSourceIds, type ShotPromptField } from './assetShotPromptRef'
import { CapModelSelect } from './ModelSelect'
import { estimateMusicActionCreditsFromSettings } from './pricing'
import { PromptPolishButton } from './assets/PromptPolishButton'

type Props = {
  node: AssetNodeType
  onClose?: () => void
  patch: (id: string, p: Record<string, unknown>) => void
  onDelete: (id: string) => void
  settings: AppSettings | null
  pick: Partial<Record<Cap, string>>
  onPick: (cap: Cap, key: string) => void
  onGenerate?: (id: string) => void
  shotNodes?: ShotNodeType[]
}

/** 画布音乐素材卡：支持 Flow Music（version / bpm / seed / ≤300s）与 Suno V6/V6.1（纯音乐/带词模式） */
export default function MusicAssetPanel({
  node,
  onClose,
  patch,
  onDelete,
  settings,
  pick,
  onPick,
  onGenerate,
  shotNodes = [],
}: Props) {
  const d = node.data
  const [advOpen, setAdvOpen] = useState(false)
  const set = (p: Record<string, unknown>) => patch(node.id, p)
  const linkedLabel = useMemo(() => {
    const linked = resolveShotsFromSourceIds(shotNodes, d.sourceShotIds ?? [])
    return linked.length ? linked.map((s) => s.no || s.id).join('、') : '尚无（从分镜拖到本卡）'
  }, [shotNodes, d.sourceShotIds])

  const resolvedKey = resolveMusicModelKey(pick.music, settings)
  const engine: 'suno' | 'flowmusic' =
    d.musicEngine || (/suno|ai-music/i.test(resolvedKey) ? 'suno' : 'flowmusic')
  const isSuno = engine === 'suno'
  const instrumental = d.musicInstrumental !== false
  const maxSeconds = isSuno ? 360 : 300
  const est = useMemo(
    () => estimateMusicActionCreditsFromSettings(settings, { engine, action: 'music', modelKey: resolvedKey }),
    [settings, engine, resolvedKey],
  )

  return (
    <aside className="inspector">
      <header className="panel-head">
        <b>音乐素材卡</b>
        <span className="panel-sid">{node.id.slice(0, 14)}</span>
        {onClose ? (
          <button type="button" className="tr-x" onClick={onClose} title="关闭检查器" aria-label="关闭检查器">
            ×
          </button>
        ) : null}
      </header>
      <label className="field">
        <span>标题</span>
        <input value={d.title} onChange={(e) => set({ title: e.target.value })} />
      </label>
      <div className="field">
        <span>生成引擎</span>
        <select
          value={engine}
          onChange={(e) => {
            const nextEng = e.target.value === 'suno' ? 'suno' : 'flowmusic'
            set({
              musicEngine: nextEng,
              musicVersion: nextEng === 'suno' ? 'v6.1' : 'lyria-4',
            })
          }}
        >
          <option value="suno">Suno AI Music (V6 / V6.1)</option>
          <option value="flowmusic">Flow Music (Lyria 3 Pro / 3.5 / 4)</option>
        </select>
      </div>
      <div className="field">
        <span>模型版本 (version)</span>
        <select
          value={d.musicVersion || (isSuno ? 'v6.1' : 'lyria-4')}
          onChange={(e) => set({ musicVersion: e.target.value })}
        >
          {isSuno ? (
            <>
              <option value="v6.1">v6.1 (推荐)</option>
              <option value="v6.1-wild">v6.1-wild</option>
              <option value="v6">v6</option>
              <option value="v6-mini">v6-mini</option>
            </>
          ) : (
            <>
              <option value="lyria-4">lyria-4 (支持 300s)</option>
              <option value="lyria-3.5">lyria-3.5</option>
              <option value="lyria-3-pro">lyria-3-pro</option>
            </>
          )}
        </select>
      </div>
      <label className="field" style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
        <span>纯音乐模式 (Instrumental)</span>
        <input
          type="checkbox"
          checked={instrumental}
          onChange={(e) => set({ musicInstrumental: e.target.checked })}
          style={{ width: 'auto' }}
        />
      </label>
      <label className="field">
        <span>风格 / 情绪描述</span>
        <div className="ppb-field-wrap">
          <textarea
            className="prompt-box"
            value={d.prompt ?? ''}
            onChange={(e) => set({ prompt: e.target.value })}
            rows={4}
            placeholder="BPM、乐器、情绪；可连线分镜合并进描述"
          />
          <PromptPolishButton
            kind="music"
            value={d.prompt ?? ''}
            onApply={(next) => set({ prompt: next })}
            modelKey={pick.text}
            context={d.title}
          />
        </div>
      </label>
      <button
        type="button"
        className="btn-ghost"
        onClick={() => setAdvOpen((v) => !v)}
        style={{
          height: 28,
          padding: '0 8px',
          fontSize: 12,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          width: '100%',
        }}
      >
        <span>高级参数（时长 / BPM{!isSuno ? ' / Seed' : ''}）</span>
        <span>{advOpen ? '▴' : '▾'}</span>
      </button>
      {advOpen ? (
        <>
          <label className="field">
            <span>目标时长（秒，上限 {maxSeconds}s）</span>
            <input
              type="number"
              min={isSuno ? 10 : 1}
              max={maxSeconds}
              value={Number(d.musicLength) || 60}
              onChange={(e) =>
                set({
                  musicLength: Math.min(maxSeconds, Math.max(1, Math.round(Number(e.target.value) || 60))),
                })
              }
            />
          </label>
          <label className="field">
            <span>节拍 BPM（可选，60–180）</span>
            <input
              type="number"
              min={40}
              max={240}
              value={String(d.musicBpm ?? '')}
              onChange={(e) => set({ musicBpm: e.target.value })}
              placeholder="如 118"
            />
          </label>
          {!isSuno ? (
            <label className="field">
              <span>随机种子 Seed（可选，复现曲风）</span>
              <input
                type="number"
                min={0}
                value={String(d.musicSeed ?? '')}
                onChange={(e) => set({ musicSeed: e.target.value })}
                placeholder="留空随机"
              />
            </label>
          ) : null}
        </>
      ) : null}
      {!instrumental ? (
        <label className="field">
          <span>歌词（带词演唱模式）</span>
          <textarea
            className="prompt-box"
            rows={4}
            value={String(d.musicLyrics ?? '')}
            onChange={(e) => set({ musicLyrics: e.target.value })}
            placeholder="[Verse]\n...\n[Chorus]\n..."
          />
        </label>
      ) : null}
      <p className="st-hint">
        预计消耗：{est.label} · 生成后自动沉淀至「素材 → 音乐/音效」音轨库（保留 clip_id）
      </p>
      <div className="field">
        <span>分镜引用字段</span>
        <select
          value={(d.promptSource as ShotPromptField) || 'dialogue'}
          onChange={(e) => set({ promptSource: e.target.value })}
        >
          <option value="dialogue">台词 dialogue</option>
          <option value="video_prompt">出片提示词</option>
        </select>
      </div>
      <div className="field">
        <span>已引用分镜</span>
        <span className="st-hint">{linkedLabel}</span>
      </div>
      <div className="field">
        <span>预览</span>
        {d.url ? (
          <div className="asset-preview asset-preview-audio">
            <audio src={d.url} controls preload="metadata" />
            <span className="st-hint">
              {d.musicClipId ? `clip_id: ${d.musicClipId}` : '连线到出片镜时作为音频参考'}
            </span>
          </div>
        ) : (
          <div className="refx-empty">尚未生成</div>
        )}
      </div>
      <CapModelSelect
        cap="audio"
        defaultCap="music"
        label="音乐模型"
        settings={settings}
        value={pick.music}
        onChange={(key) => onPick('music', key)}
        filterEntry={isMusicAudioModel}
      />
      {onGenerate ? (
        <button
          type="button"
          className="gen-go"
          disabled={d.genState === 'running'}
          onClick={() => onGenerate(node.id)}
        >
          {d.genState === 'running' ? '作曲中…' : `生成音乐 · ${est.label}`}
        </button>
      ) : null}
      {d.genError ? <p className="st-hint error-text">{d.genError}</p> : null}
      <p className="st-hint muted">
        当前解析：{resolvedKey || (isSuno ? 'suno (APIMart)' : 'flowmusic (APIMart)')}
      </p>
      <button className="btn-ghost reset" onClick={() => onDelete(node.id)}>
        删除素材卡
      </button>
    </aside>
  )
}
