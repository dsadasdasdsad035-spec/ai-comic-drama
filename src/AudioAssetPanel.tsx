import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import './audioSubtitlePolish.css'
import {
  callText,
  listVoicesCached,
  type AppSettings,
  type Cap,
  type VoiceOption,
} from './api'
import { uploadImageFile } from './mediaUpload'
import type { AssetNodeType, ShotNodeType } from './data'
import { parseSrtBlocks, syncSrtWithAudioSecs } from './subtitleCard'
import {
  isMusicAudioModel,
  resolveAudioModelKey,
  resolveTextModelKey,
  textModelReady,
} from './assetCardGeneration'
import { CapModelSelect } from './ModelSelect'
import MediaPicker from './MediaPicker'
import { resolveShotsFromSourceIds, type ShotPromptField } from './assetShotPromptRef'
import { pickKind, pickTitle, type PickItem } from './mediaPick'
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
  overflow: {
    index: number
    text: string
    speaker?: string
    startMs: number
    windowSec: number
    audioSec: number
    overSec: number
  }[]
  createdAt: string
}

const EMOTION_ACCENT: Record<CueVoiceEmotion, string> = {
  neutral: 'var(--line-2)',
  calm: 'var(--accent)',
  happy: 'var(--warn)',
  sad: 'var(--badge-scene)',
  angry: 'var(--danger)',
  fearful: 'var(--edge-flashback)',
  disgusted: 'var(--ok)',
  surprised: 'var(--badge-prop)',
}

type AudioMode = 'subtitle' | 'free'

export default function AudioAssetPanel({
  node,
  onClose,
  patch,
  onDelete,
  projectName,
  settings,
  pick,
  onPick,
  onGenerateAudio,
  onGenerateTimedVoice,
  shotNodes,
  canvasNodes,
}: {
  node: AssetNodeType
  onClose?: () => void
  patch: (id: string, p: Record<string, unknown>) => void
  onDelete: (id: string) => void
  projectName: string
  settings: AppSettings | null
  pick: Partial<Record<Cap, string>>
  onPick: (cap: Cap, key: string) => void
  onGenerateAudio?: (id: string) => void
  onGenerateTimedVoice?: (id: string, opts?: { modelKey?: string }) => void
  shotNodes: ShotNodeType[]
  canvasNodes: { id: string; data: unknown }[]
}) {
  const d = node.data as typeof node.data & {
    srtSourceIds?: string[]
    voiceId?: string
    cuePerformances?: CueVoicePerformance[]
    directorNote?: string
    timedVoiceMeta?: TimedVoiceMeta
    voiceRefKey?: string
    sourceShotIds?: string[]
    promptSource?: ShotPromptField
    note?: string
  }

  const subIds = d.srtSourceIds ?? []
  const [mode, setMode] = useState<AudioMode>(() => (subIds.length > 0 ? 'subtitle' : 'free'))
  const [voices, setVoices] = useState<VoiceOption[]>([])
  const [voiceErr, setVoiceErr] = useState('')
  const [exportFmt, setExportFmt] = useState('mp3')
  const [exportBusy, setExportBusy] = useState(false)
  const [exportErr, setExportErr] = useState('')
  const [dirBusy, setDirBusy] = useState(false)
  const [dirErr, setDirErr] = useState('')
  const [syncNotice, setSyncNotice] = useState('')
  const [uploading, setUploading] = useState(false)
  const [uploadErr, setUploadErr] = useState('')
  const [pickerOpen, setPickerOpen] = useState(false)
  const fileRef = useRef<HTMLInputElement>(null)

  // 连上字幕卡时自动切到「按字幕配音」模式
  useEffect(() => {
    if (subIds.length > 0) setMode('subtitle')
  }, [subIds.length])

  const audioKey = resolveAudioModelKey(pick.audio, settings)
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

  const subtitle = useMemo(() => {
    const hit = canvasNodes.find((n) => n.id === subIds[0])
    if (!hit) return null
    const data = hit.data as { title?: string; srtBody?: string }
    return { node: hit, title: data.title || '未命名字幕卡', srtBody: String(data.srtBody ?? '') }
  }, [canvasNodes, subIds])

  const cues = useMemo(() => (subtitle ? parseSrtBlocks(subtitle.srtBody) : []), [subtitle])
  const cueCount = cues.length
  const cuePerfs = d.cuePerformances ?? []
  const directorNote = String(d.directorNote ?? '')
  const hasAnyCustomPerf = useMemo(
    () => cues.some((_, i) => hasNonDefaultCuePerformance(cuePerfs[i])),
    [cues, cuePerfs],
  )
  const linkedShots = useMemo(
    () => resolveShotsFromSourceIds(shotNodes, d.sourceShotIds ?? []),
    [shotNodes, d.sourceShotIds],
  )

  const meta = d.timedVoiceMeta
  const running = d.genState === 'running'
  const set = useCallback((p: Record<string, unknown>) => patch(node.id, p), [patch, node.id])

  const handleExport = useCallback(async () => {
    if (!d.url) return
    setExportErr('')
    setExportBusy(true)
    try {
      const name = String(d.title || 'voice-timeline')
      const res = await fetch('/api/voice-timeline/export', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          url: d.url,
          format: exportFmt,
          name,
          ...(exportFmt === 'mp4' && subtitle?.srtBody?.trim()
            ? { srtBody: subtitle.srtBody.trim() }
            : {}),
        }),
      })
      if (!res.ok) {
        const msg = (await res.text().catch(() => '')) || `导出失败 (${res.status})`
        throw new Error(msg)
      }
      const blob = await res.blob()
      const href = URL.createObjectURL(blob)
      const safeName = name.replace(/[^a-zA-Z0-9\u4e00-\u9fa5._-]+/g, '_').slice(0, 60) || 'voice-timeline'
      const a = document.createElement('a')
      a.href = href
      a.download = `${safeName}.${exportFmt}`
      a.click()
      window.setTimeout(() => URL.revokeObjectURL(href), 1500)
    } catch (e) {
      setExportErr((e as Error).message || '导出失败')
    } finally {
      setExportBusy(false)
    }
  }, [d.url, d.title, exportFmt, subtitle])

  const analyzeCueEmotions = useCallback(async () => {
    if (!subtitle || !cues.length) {
      setDirErr('请先从含有效 SRT 正文的字幕卡连线到本卡，再分析逐句情绪')
      return
    }
    const textPickKey = pick.text || pick.textPro || ''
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
      set({ cuePerformances: parsed.items })
    } catch (e) {
      setDirErr((e as Error).message || '逐句情绪分析失败')
    } finally {
      setDirBusy(false)
    }
  }, [subtitle, cues, pick.text, pick.textPro, settings, directorNote, set])

  const updateCuePerf = useCallback(
    (idx: number, partial: Partial<CueVoicePerformance>) => {
      const next: CueVoicePerformance[] = cues.map((_, i) =>
        cuePerfs[i] ? normalizeCueVoicePerformance(cuePerfs[i]) : defaultCuePerformance(),
      )
      next[idx] = normalizeCueVoicePerformance({ ...next[idx], ...partial })
      set({ cuePerformances: next })
    },
    [cues, cuePerfs, set],
  )

  const resetCuePerfs = useCallback(() => {
    setDirErr('')
    set({ cuePerformances: [] })
  }, [set])

  const onFile = async (f: File | undefined) => {
    if (!f) return
    if (!projectName) {
      setUploadErr('请先打开项目再上传')
      return
    }
    setUploadErr('')
    setUploading(true)
    try {
      const url = await uploadImageFile(f, { project: projectName, prefix: 'asset-audio' })
      set({ url, title: d.title || f.name.replace(/\.[^.]+$/, '') })
    } catch (e) {
      setUploadErr((e as Error).message || '上传失败')
    } finally {
      setUploading(false)
      if (fileRef.current) fileRef.current.value = ''
    }
  }

  const confirmPick = (item: PickItem) => {
    set({
      url: item.url,
      kind: pickKind(item, d.kind),
      title: pickTitle(item, d.title),
    })
    setPickerOpen(false)
  }

  const voiceSection = (
    <div className="asp-section">
      <div className="asp-section-head">
        <span className="asp-section-title">声线配置</span>
      </div>
      <CapModelSelect
        cap="voice"
        label="配音模型"
        settings={settings}
        value={pick.audio}
        onChange={(key) => onPick('audio', key)}
        storageKey="sb-model-timed-voice"
        filterEntry={(m) => !isMusicAudioModel(m)}
        compact
      />
      <label className="asp-row">
        <span className="asp-row-label">配音音色</span>
        <select
          value={String(d.voiceId ?? '')}
          onChange={(e) => set({ voiceId: e.target.value })}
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
  )

  return (
    <aside className="inspector aud-inspector asp-panel" data-audio-asset-panel>
      <header className="panel-head">
        <b>音频素材卡</b>
        <span className="panel-sid">{node.id.slice(0, 14)}</span>
        {onClose ? (
          <button type="button" className="tr-x" onClick={onClose} title="关闭检查器" aria-label="关闭检查器">
            ×
          </button>
        ) : null}
      </header>

      {/* 标题输入（紧凑单行） */}
      <label className="asp-row">
        <span className="asp-row-label">标题</span>
        <input value={d.title} onChange={(e) => set({ title: e.target.value })} placeholder="配音名称" />
      </label>

      {/* 顶部即时试听 / 空态预览 */}
      <div className="asp-section">
        {d.url ? (
          <>
            <audio controls src={d.url} className="aud-player asp-player" />
            {meta ? (
              <div className="asp-meta-strip">
                <span className="asp-pill">{meta.cueCount} 句</span>
                <span className="asp-pill">{meta.seconds.toFixed(1)}s</span>
                <span className="asp-pill">{meta.voice || '默认音色'}</span>
              </div>
            ) : null}
          </>
        ) : (
          <div className="asp-section-head">
            <span className="st-hint" style={{ margin: 0 }}>未上传音频</span>
            <div className="asp-action-row">
              <button
                type="button"
                className="btn-mini ghost"
                disabled={uploading}
                onClick={() => fileRef.current?.click()}
              >
                {uploading ? '上传中…' : '上传'}
              </button>
              <button
                type="button"
                className="btn-mini ghost"
                onClick={() => setPickerOpen(true)}
              >
                素材库
              </button>
            </div>
          </div>
        )}
        <input
          ref={fileRef}
          type="file"
          accept="audio/*"
          style={{ display: 'none' }}
          onChange={(e) => void onFile(e.target.files?.[0])}
        />
        {uploadErr ? <span className="st-hint error-text">{uploadErr}</span> : null}
      </div>

      {/* 双模式分段切换 */}
      <div className="asp-tabs" role="tablist" aria-label="配音模式">
        <button
          type="button"
          role="tab"
          aria-selected={mode === 'subtitle'}
          className={`asp-tab ${mode === 'subtitle' ? 'is-active' : ''}`}
          onClick={() => setMode('subtitle')}
          data-audio-mode-subtitle
        >
          按字幕配音
          {cueCount > 0 ? <span className="asp-tab-badge">{cueCount}</span> : null}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={mode === 'free'}
          className={`asp-tab ${mode === 'free' ? 'is-active' : ''}`}
          onClick={() => setMode('free')}
          data-audio-mode-free
        >
          自由配音
        </button>
      </div>

      {mode === 'subtitle' ? (
        <>
          {/* 字幕来源状态卡 */}
          <div className="asp-section">
            <div className="asp-section-head">
              <span className="asp-section-title">字幕时间轴</span>
              {subtitle ? (
                <span className={`asp-pill ${cueCount > 0 ? 'asp-pill--ok' : 'asp-pill--warn'}`}>
                  {cueCount > 0 ? `${cueCount} 句就绪` : '无 SRT'}
                </span>
              ) : (
                <span className="asp-pill">未连线</span>
              )}
            </div>
            {subtitle ? (
              <div className="aud-source-info">
                <span className="aud-source-name">「{subtitle.title}」</span>
                {subIds.length > 1 ? (
                  <span className="st-hint">已连 {subIds.length} 张，使用第一张</span>
                ) : null}
                {!cueCount ? (
                  <span className="st-hint error-text">这张字幕卡还没有 SRT 正文</span>
                ) : null}
              </div>
            ) : (
              <span className="st-hint" style={{ margin: 0 }}>从画布字幕卡连线到本卡即可绑定时间轴</span>
            )}
          </div>

          {voiceSection}

          {/* 逐句情绪导演卡（低频进阶参数默认折叠） */}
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
                  重置全部
                </button>
              ) : null}
            </summary>
            <div className="asp-fold-body">
              <textarea
                className="prompt-box"
                rows={2}
                value={directorNote}
                onChange={(e) => set({ directorNote: e.target.value })}
                placeholder="导演说明（如：前两句压低气声，最后一句爆发）"
                data-timed-voice-director-note
              />
              <CapModelSelect
                cap="text"
                caps={['text', 'textPro']}
                label="情绪分析模型"
                settings={settings}
                value={pick.text || pick.textPro || ''}
                onChange={(key) => onPick('text', key)}
                storageKey="sb-model-cue-emotion"
                compact
                disabled={dirBusy || running}
              />
              <button
                type="button"
                className="btn aud-ai-btn"
                disabled={dirBusy || running}
                onClick={() => void analyzeCueEmotions()}
                data-timed-voice-analyze-emotion
              >
                {dirBusy ? 'AI 分析中…' : 'AI 分析逐句情绪'}
              </button>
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
                        style={{ borderLeftColor: EMOTION_ACCENT[p.emotion] }}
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
                              onChange={(e) =>
                                updateCuePerf(idx, { intensity: Number(e.target.value) })
                              }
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
                        <input
                          className="asp-cue-emphasis"
                          aria-label={`第 ${idx + 1} 句语气/重音说明`}
                          value={p.emphasis || ''}
                          onChange={(e) => updateCuePerf(idx, { emphasis: e.target.value })}
                          placeholder="语气/重音说明（可选）"
                          data-cue-emphasis={idx}
                        />
                      </div>
                    )
                  })}
                </div>
              ) : null}
            </div>
          </details>

          {/* 唯一主按钮（按字幕配音） */}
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

          {/* 生成报告 & 溢出预警 */}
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
                {meta.cueCount} 句 · {meta.seconds.toFixed(1)}s · {meta.voice || '默认'}
                {meta.subtitleTitle ? ` · 来源「${meta.subtitleTitle}」` : ''}
              </span>
              {meta.overflow.length ? (
                <div className="aud-overflow-list">
                  {meta.overflow.map((o) => (
                    <div key={`${o.index}-${o.startMs}`} className="aud-overflow-item">
                      <b>#{o.index}</b>「{o.text}」合成 {o.audioSec}s / 窗口 {o.windowSec}s（+{o.overSec}s）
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
                    setSyncNotice('已同步字幕时间轴，再点一次「按字幕生成配音」即可消除叠音')
                  }}
                  data-timed-voice-sync-srt
                >
                  按实际语音同步字幕时间轴
                </button>
              ) : null}
              {syncNotice ? <span className="st-hint">{syncNotice}</span> : null}
            </div>
          ) : null}
        </>
      ) : (
        <>
          {voiceSection}

          {/* 自由配音文本区 */}
          <div className="asp-section">
            <div className="asp-section-head">
              <span className="asp-section-title">配音文案</span>
              {linkedShots.length ? (
                <span className="asp-pill asp-pill--ok">
                  已引 {linkedShots.map((s) => s.no || s.id).join('、')}
                </span>
              ) : null}
            </div>
            <textarea
              className="prompt-box"
              rows={4}
              value={d.prompt || ''}
              onChange={(e) => set({ prompt: e.target.value })}
              placeholder="输入要配音的台词或旁白，也可从分镜卡连线引用台词"
            />
            {linkedShots.length ? (
              <label className="asp-row">
                <span className="asp-row-label">引用字段</span>
                <select
                  value={(d.promptSource || 'dialogue') as ShotPromptField}
                  onChange={(e) => set({ promptSource: e.target.value as ShotPromptField })}
                >
                  <option value="dialogue">台词 dialogue</option>
                  <option value="video_prompt">出片提示词</option>
                </select>
              </label>
            ) : null}
          </div>

          {/* 唯一主按钮（自由配音） */}
          {onGenerateAudio ? (
            <button
              type="button"
              className="gen-go"
              disabled={running}
              onClick={() => onGenerateAudio(node.id)}
            >
              {running ? '生成中…' : '生成配音'}
            </button>
          ) : null}
        </>
      )}

      {d.genError ? <p className="st-hint error-text">{d.genError}</p> : null}

      {/* 导出音频 / 黑屏 MP4（紧凑单行） */}
      {d.url ? (
        <div className="asp-section">
          <div className="asp-row">
            <span className="asp-row-label">导出</span>
            <select
              value={exportFmt}
              onChange={(e) => setExportFmt(e.target.value)}
              data-timed-voice-format
            >
              <option value="mp3">mp3</option>
              <option value="wav">wav</option>
              <option value="m4a">m4a</option>
              <option value="ogg">ogg</option>
              <option value="flac">flac</option>
              <option value="mp4">mp4（9:16 字幕视频）</option>
            </select>
            <button
              type="button"
              className="btn-mini ghost"
              disabled={exportBusy}
              onClick={() => void handleExport()}
              data-timed-voice-export
            >
              {exportBusy ? '导出中…' : '下载'}
            </button>
          </div>
          {exportErr ? <span className="st-hint error-text">{exportErr}</span> : null}
        </div>
      ) : null}

      {/* 高级折叠区：文件替换 / URL / 备注 */}
      <details className="asp-fold">
        <summary>
          <span className="asp-fold-summary-main">文件来源与备注</span>
        </summary>
        <div className="asp-fold-body">
          <div className="asp-action-row">
            <button
              type="button"
              className="btn-mini ghost"
              disabled={uploading}
              onClick={() => fileRef.current?.click()}
            >
              {uploading ? '上传中…' : '替换本地文件'}
            </button>
            <button
              type="button"
              className="btn-mini ghost"
              onClick={() => setPickerOpen(true)}
            >
              从素材库选
            </button>
          </div>
          <label className="asp-row">
            <span className="asp-row-label">音频地址</span>
            <input
              value={d.url}
              onChange={(e) => set({ url: e.target.value })}
              placeholder="/project-assets/... 或 https://..."
            />
          </label>
          <label className="field">
            <span>备注</span>
            <textarea
              rows={2}
              value={d.note || ''}
              onChange={(e) => set({ note: e.target.value })}
              placeholder="用途或版本说明"
            />
          </label>
        </div>
      </details>

      <div className="asp-secondary-bar">
        <span className="st-hint" style={{ margin: 0 }}>素材操作</span>
        <button type="button" className="asp-danger-btn" onClick={() => onDelete(node.id)}>
          删除素材卡
        </button>
      </div>

      {pickerOpen ? (
        <MediaPicker
          projectName={projectName}
          currentUrl={d.url}
          currentKind={d.kind}
          onConfirm={confirmPick}
          onClose={() => setPickerOpen(false)}
        />
      ) : null}
    </aside>
  )
}
