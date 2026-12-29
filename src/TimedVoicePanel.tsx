import { useCallback, useEffect, useMemo, useState } from 'react'
import './audioSubtitlePolish.css'
import { callText, listVoicesCached, type VoiceOption } from './api'
import type { AssetNodeType } from './data'
import { parseSrtBlocks, syncSrtWithAudioSecs } from './subtitleCard'
import { resolveAudioModelKey, resolveTextModelKey, textModelReady } from './assetCardGeneration'
import { CapModelSelect, readStoredModelKey } from './ModelSelect'
import type { AppSettings, Cap } from './api'
import {
  CUE_EMOTION_OPTIONS,
  CUE_PACE_OPTIONS,
  CUE_VOLUME_OPTIONS,
  cueEmotionDirectorSystemPrompt,
  cueEmotionDirectorUserPrompt,
  defaultCuePerformance,
  hasNonDefaultCuePerformance,
  normalizeCueVoicePerformance,
  parseCuePerformancesFromLlm,
  type CueVoiceEmotion,
  type CueVoicePace,
  type CueVoicePerformance,
  type CueVoiceVolume,
} from './timedVoiceEmotion'

type TimedVoiceMeta = {
  cueCount: number
  seconds: number
  sourceSubtitleId: string
  subtitleTitle: string
  modelKey: string
  voice: string
  audioSecs?: number[]
  overflow: { index: number; text: string; speaker?: string; startMs: number; windowSec: number; audioSec: number; overSec: number }[]
  createdAt: string
}

/**
 * 音频卡的「按字幕生成配音」区块。
 *
 * 单独成一个组件而不是塞进 AssetPanel：它有自己的异步状态（音色目录）
 * 与较长的报告区，混在素材卡主面板里会让那条已经很长的手写分支更难读。
 */
const TIMED_VOICE_MODEL_STORAGE_KEY = 'sb-model-timed-voice'
const CUE_EMOTION_MODEL_STORAGE_KEY = 'sb-model-cue-emotion'

export default function TimedVoicePanel({
  node,
  patch,
  settings,
  pick,
  onPickAudioModel,
  onGenerateTimedVoice,
  nodes,
}: {
  node: AssetNodeType
  patch: (id: string, p: Record<string, unknown>) => void
  settings: AppSettings | null
  pick: Partial<Record<Cap, string>>
  onPickAudioModel?: (key: string) => void
  onGenerateTimedVoice?: (id: string, opts?: { modelKey?: string }) => void
  nodes: { id: string; data: unknown }[]
}) {
  const d = node.data as typeof node.data & {
    srtSourceIds?: string[]
    voiceId?: string
    cuePerformances?: CueVoicePerformance[]
    directorNote?: string
    timedVoiceMeta?: TimedVoiceMeta
  }
  const [voiceModelKey, setVoiceModelKey] = useState(
    () => readStoredModelKey(TIMED_VOICE_MODEL_STORAGE_KEY) || pick.audio || '',
  )
  const [emotionModelKey, setEmotionModelKey] = useState(
    () => readStoredModelKey(CUE_EMOTION_MODEL_STORAGE_KEY) || pick.text || pick.textPro || '',
  )
  const [voices, setVoices] = useState<VoiceOption[]>([])
  const [voiceErr, setVoiceErr] = useState('')
  const [exportFmt, setExportFmt] = useState('mp3')
  const [dirBusy, setDirBusy] = useState(false)
  const [dirErr, setDirErr] = useState('')
  const [syncNotice, setSyncNotice] = useState('')

  const handleVoiceModelChange = useCallback(
    (key: string) => {
      setVoiceModelKey(key)
      onPickAudioModel?.(key)
    },
    [onPickAudioModel],
  )

  const selectedAudioPick = voiceModelKey || pick.audio || ''
  const audioKey = resolveAudioModelKey(selectedAudioPick, settings)
  useEffect(() => {
    let alive = true
    setVoiceErr('')
    listVoicesCached(audioKey || undefined)
      .then((v) => {
        if (!alive) return
        setVoices(v.voices ?? [])
        if (v.error) setVoiceErr(v.error)
      })
      .catch((e) => {
        if (alive) setVoiceErr((e as Error).message || '音色目录加载失败')
      })
    return () => {
      alive = false
    }
  }, [audioKey])

  const subIds = d.srtSourceIds ?? []
  const subtitle = useMemo(() => {
    const hit = nodes.find((n) => n.id === subIds[0])
    if (!hit) return null
    const data = hit.data as { title?: string; srtBody?: string }
    return { node: hit, title: data.title || '未命名字幕卡', srtBody: String(data.srtBody ?? '') }
  }, [nodes, subIds])

  const cues = useMemo(
    () => (subtitle ? parseSrtBlocks(subtitle.srtBody) : []),
    [subtitle],
  )
  const cueCount = cues.length
  const cuePerfs = d.cuePerformances ?? []
  const directorNote = String(d.directorNote ?? '')
  const hasAnyCustomPerf = useMemo(
    () => cues.some((_, i) => hasNonDefaultCuePerformance(cuePerfs[i])),
    [cues, cuePerfs],
  )

  const analyzeCueEmotions = useCallback(async () => {
    if (!subtitle || !cues.length) {
      setDirErr('请先从含有效 SRT 正文的字幕卡连线到本卡，再分析逐句情绪')
      return
    }
    const textPickKey = emotionModelKey || pick.text || pick.textPro || ''
    const key = resolveTextModelKey(textPickKey, settings)
    const ready = textModelReady(key, settings?.models ?? [])
    if (!ready.ok) {
      setDirErr(ready.reason)
      return
    }
    setDirErr('')
    setDirBusy(true)
    try {
      const res = await callText({
        system: cueEmotionDirectorSystemPrompt(),
        prompt: cueEmotionDirectorUserPrompt(cues, directorNote),
        modelKey: ready.entry.key,
        json: true,
      })
      const parsed = parseCuePerformancesFromLlm(res.text || '', cues.length)
      if (!parsed.ok) {
        setDirErr(parsed.error)
        return
      }
      patch(node.id, { cuePerformances: parsed.items })
    } catch (e) {
      setDirErr((e as Error).message || '逐句情绪分析失败')
    } finally {
      setDirBusy(false)
    }
  }, [subtitle, cues, emotionModelKey, pick.text, pick.textPro, settings, directorNote, patch, node.id])

  const updateCuePerf = useCallback(
    (idx: number, partial: Partial<CueVoicePerformance>) => {
      const next: CueVoicePerformance[] = cues.map((_, i) =>
        cuePerfs[i] ? normalizeCueVoicePerformance(cuePerfs[i]) : defaultCuePerformance(),
      )
      next[idx] = normalizeCueVoicePerformance({ ...next[idx], ...partial })
      patch(node.id, { cuePerformances: next })
    },
    [cues, cuePerfs, patch, node.id],
  )

  const resetCuePerfs = useCallback(() => {
    setDirErr('')
    patch(node.id, { cuePerformances: [] })
  }, [patch, node.id])

  const meta = d.timedVoiceMeta
  const running = d.genState === 'running'

  const downloadUrl = useMemo(() => {
    if (!d.url) return ''
    const q = new URLSearchParams({
      url: d.url,
      format: exportFmt,
      name: String(d.title || 'voice-timeline'),
    })
    return `/api/voice-timeline/export?${q.toString()}`
  }, [d.url, exportFmt, d.title])

  return (
    <div className="asp-panel">
      <div className="asp-section">
        <CapModelSelect
          cap="voice"
          label="配音模型"
          settings={settings}
          value={selectedAudioPick}
          onChange={handleVoiceModelChange}
          storageKey={TIMED_VOICE_MODEL_STORAGE_KEY}
          compact
        />
        <label className="asp-row">
          <span className="asp-row-label">配音音色</span>
          <select
            value={String(d.voiceId ?? '')}
            onChange={(e) => patch(node.id, { voiceId: e.target.value })}
            data-audio-card-voice
          >
            <option value="">-- 默认音色（目录第一条） --</option>
            {voices.map((v) => (
              <option key={v.id} value={v.id}>
                {v.label || v.id}
              </option>
            ))}
          </select>
        </label>
        {voiceErr ? <span className="st-hint error-text">{voiceErr}</span> : null}
        {d.voiceId && voices.length > 0 && !voices.some((v) => v.id === d.voiceId) ? (
          <span className="st-hint error-text">
            卡上音色不在当前模型目录里，生成会被拦截；请改选或更换配音模型
          </span>
        ) : null}
      </div>

      <div className="asp-section">
        <div className="asp-section-head">
          <span className="asp-section-title">字幕时间轴</span>
          {subtitle ? (
            <span className={`asp-pill ${cueCount > 0 ? 'asp-pill--ok' : 'asp-pill--warn'}`}>
              {cueCount > 0 ? `${cueCount} 条 cue` : '无 SRT'}
            </span>
          ) : (
            <span className="asp-pill">未连线</span>
          )}
        </div>
        {subtitle ? (
          <>
            <span className="st-hint" style={{ margin: 0 }}>
              「{subtitle.title}」
              {subIds.length > 1 ? ` · 已连 ${subIds.length} 张（仅用第一张）` : ''}
            </span>
            {!cueCount ? (
              <span className="st-hint error-text">这张字幕卡还没有 SRT 正文</span>
            ) : null}
          </>
        ) : (
          <span className="st-hint" style={{ margin: 0 }}>从字幕卡拖到本卡（虚线「字幕时间轴」）</span>
        )}
      </div>

      {/* 逐句情绪导演（低频进阶参数默认折叠） */}
      <details className="asp-fold" data-timed-voice-emotion-section>
        <summary>
          <span className="asp-fold-summary-main">
            <span>逐句情绪导演</span>
            {hasAnyCustomPerf ? <span className="asp-pill asp-pill--ok">已配置</span> : <span className="asp-pill">可选</span>}
          </span>
          {hasAnyCustomPerf ? (
            <button
              type="button"
              className="asp-link-btn"
              disabled={dirBusy || running}
              onClick={(e) => {
                e.preventDefault()
                e.stopPropagation()
                resetCuePerfs()
              }}
              data-timed-voice-reset-emotion
            >
              重置
            </button>
          ) : null}
        </summary>
        <div className="asp-fold-body">
          <input
            value={directorNote}
            onChange={(e) => patch(node.id, { directorNote: e.target.value })}
            placeholder="导演说明：如「前两句压低声音，最后一句突然爆发」"
            data-timed-voice-director-note
          />
          <CapModelSelect
            cap="text"
            caps={['text', 'textPro']}
            label="情绪分析模型"
            settings={settings}
            value={emotionModelKey}
            onChange={setEmotionModelKey}
            storageKey={CUE_EMOTION_MODEL_STORAGE_KEY}
            compact
            disabled={dirBusy || running}
          />
          <div className="asp-action-row">
            <button
              type="button"
              className="btn"
              style={{ flex: 1 }}
              disabled={dirBusy || running}
              onClick={() => void analyzeCueEmotions()}
              data-timed-voice-analyze-emotion
            >
              {dirBusy ? '分析中…' : 'AI 分析逐句情绪'}
            </button>
          </div>
          {dirErr ? <span className="st-hint error-text">{dirErr}</span> : null}
          {cues.length > 0 ? (
            <div className="asp-cue-list" data-timed-voice-cue-list>
              {cues.map((c, idx) => {
                const p = cuePerfs[idx]
                  ? normalizeCueVoicePerformance(cuePerfs[idx])
                  : defaultCuePerformance()
                return (
                  <div
                    key={`${idx}-${c.startMs}`}
                    className="asp-cue-row"
                    data-timed-voice-cue-row={idx}
                  >
                    <div className="asp-cue-text" title={c.text}>
                      <span className="asp-cue-idx">#{idx + 1}</span>
                      <span>{c.text}</span>
                    </div>
                    <div className="asp-cue-controls">
                      <select
                        aria-label={`第 ${idx + 1} 句情绪`}
                        value={p.emotion}
                        onChange={(e) =>
                          updateCuePerf(idx, { emotion: e.target.value as CueVoiceEmotion })
                        }
                        data-cue-emotion={idx}
                      >
                        {CUE_EMOTION_OPTIONS.map((o) => (
                          <option key={o.value} value={o.value}>
                            {o.label}
                          </option>
                        ))}
                      </select>
                      {p.emotion !== 'neutral' ? (
                        <select
                          aria-label={`第 ${idx + 1} 句强度`}
                          value={String(p.intensity ?? 3)}
                          onChange={(e) => updateCuePerf(idx, { intensity: Number(e.target.value) })}
                          data-cue-intensity={idx}
                        >
                          {[1, 2, 3, 4, 5].map((n) => (
                            <option key={n} value={n}>
                              强{n}
                            </option>
                          ))}
                        </select>
                      ) : null}
                      <select
                        aria-label={`第 ${idx + 1} 句语速`}
                        value={p.pace}
                        onChange={(e) =>
                          updateCuePerf(idx, { pace: e.target.value as CueVoicePace })
                        }
                        data-cue-pace={idx}
                      >
                        {CUE_PACE_OPTIONS.map((o) => (
                          <option key={o.value} value={o.value}>
                            {o.label}
                          </option>
                        ))}
                      </select>
                      <select
                        aria-label={`第 ${idx + 1} 句音量`}
                        value={p.volume}
                        onChange={(e) =>
                          updateCuePerf(idx, { volume: e.target.value as CueVoiceVolume })
                        }
                        data-cue-volume={idx}
                      >
                        {CUE_VOLUME_OPTIONS.map((o) => (
                          <option key={o.value} value={o.value}>
                            {o.label}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>
                )
              })}
            </div>
          ) : null}
        </div>
      </details>

      {onGenerateTimedVoice ? (
        <button
          type="button"
          className="gen-go"
          disabled={running}
          onClick={() => onGenerateTimedVoice(node.id, { modelKey: audioKey || undefined })}
          data-generate-timed-voice
        >
          {running ? '生成中…' : cueCount ? `按字幕生成配音（${cueCount} 句）` : '按字幕生成配音'}
        </button>
      ) : null}

      {meta ? (
        <div
          className={`asp-section ${meta.overflow.length ? 'asp-section--warn' : ''}`}
          data-timed-voice-report
        >
          <div className="asp-section-head">
            <span className="asp-section-title">生成结果</span>
            <span className={`asp-pill ${meta.overflow.length ? 'asp-pill--warn' : 'asp-pill--ok'}`}>
              {meta.overflow.length ? `${meta.overflow.length} 句超时` : '全部对齐'}
            </span>
          </div>
          <span className="st-hint" style={{ margin: 0 }}>
            {meta.cueCount} 句 · {meta.seconds.toFixed(1)}s · 音色 {meta.voice || '默认'}
            {meta.subtitleTitle ? ` · 来源「${meta.subtitleTitle}」` : ''}
          </span>
          {meta.overflow.length ? (
            <div className="st-hint">
              <b>{meta.overflow.length} 句超出窗口（已原速保留）：</b>
              {meta.overflow.map((o) => (
                <div key={`${o.index}-${o.startMs}`}>
                  第 {o.index} 句「{o.text}」{[o.speaker ? `${o.speaker}：` : '']}
                  合成 {o.audioSec}s / 窗口 {o.windowSec}s，超出 {o.overSec}s
                </div>
              ))}
            </div>
          ) : null}
          {subtitle && meta.audioSecs && meta.audioSecs.length === cues.length ? (
            <button
              type="button"
              className="btn-mini ghost"
              onClick={() => {
                const synced = syncSrtWithAudioSecs(subtitle.srtBody, meta.audioSecs!)
                patch(subtitle.node.id, { srtBody: synced })
                setSyncNotice('已按实际语音时长同步字幕卡时间轴，可重新点「按字幕生成配音」消除叠音')
              }}
              data-timed-voice-sync-srt
            >
              按实际语音同步字幕时间轴
            </button>
          ) : null}
          {syncNotice ? <span className="st-hint">{syncNotice}</span> : null}
        </div>
      ) : null}

      {d.url ? (
        <div className="asp-section">
          <div className="asp-row">
            <span className="asp-row-label">导出</span>
            <select value={exportFmt} onChange={(e) => setExportFmt(e.target.value)} data-timed-voice-format>
              <option value="mp3">mp3</option>
              <option value="wav">wav</option>
              <option value="m4a">m4a</option>
              <option value="ogg">ogg</option>
              <option value="flac">flac</option>
              <option value="mp4">mp4（黑屏视频）</option>
            </select>
            <a className="btn-mini ghost" href={downloadUrl} download data-timed-voice-export>
              下载
            </a>
          </div>
        </div>
      ) : null}
    </div>
  )
}
