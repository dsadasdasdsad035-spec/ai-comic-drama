import { useEffect, useMemo, useState } from 'react'
import { listVoicesCached, type VoiceOption } from './api'
import type { AssetNodeType, ShotNodeType } from './data'
import { parseSrtBlocks } from './subtitleCard'
import { resolveAudioModelKey } from './assetCardGeneration'
import type { AppSettings, Cap } from './api'

type TimedVoiceMeta = {
  cueCount: number
  seconds: number
  sourceSubtitleId: string
  subtitleTitle: string
  modelKey: string
  voice: string
  overflow: { index: number; text: string; speaker?: string; startMs: number; windowSec: number; audioSec: number; overSec: number }[]
  createdAt: string
}

/**
 * 音频卡的「按字幕生成配音」区块。
 *
 * 单独成一个组件而不是塞进 AssetPanel：它有自己的异步状态（音色目录）
 * 与较长的报告区，混在素材卡主面板里会让那条已经很长的手写分支更难读。
 */
export default function TimedVoicePanel({
  node,
  patch,
  settings,
  pick,
  onGenerateTimedVoice,
  nodes,
}: {
  node: AssetNodeType
  patch: (id: string, p: Record<string, unknown>) => void
  settings: AppSettings | null
  pick: Partial<Record<Cap, string>>
  onGenerateTimedVoice?: (id: string) => void
  nodes: ShotNodeType[]
}) {
  const d = node.data as typeof node.data & {
    srtSourceIds?: string[]
    voiceId?: string
    timedVoiceMeta?: TimedVoiceMeta
  }
  const [voices, setVoices] = useState<VoiceOption[]>([])
  const [voiceErr, setVoiceErr] = useState('')
  const [exportFmt, setExportFmt] = useState('mp3')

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

  const subIds = d.srtSourceIds ?? []
  const subtitle = useMemo(() => {
    const hit = nodes.find((n) => n.id === subIds[0])
    if (!hit) return null
    const data = hit.data as { title?: string; srtBody?: string }
    return { node: hit, title: data.title || '未命名字幕卡', srtBody: String(data.srtBody ?? '') }
  }, [nodes, subIds])

  const cueCount = useMemo(
    () => (subtitle ? parseSrtBlocks(subtitle.srtBody).length : 0),
    [subtitle],
  )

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
    <>
      <label className="field">
        <span>配音音色</span>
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
        {voiceErr ? <span className="st-hint error-text">{voiceErr}</span> : null}
        {d.voiceId && voices.length > 0 && !voices.some((v) => v.id === d.voiceId) ? (
          <span className="st-hint error-text">
            卡上音色不在当前模型目录里，生成会被拦截；请改选或更换配音模型
          </span>
        ) : null}
      </label>

      <div className="field">
        <span>时间轴来源（字幕卡）</span>
        {subtitle ? (
          <>
            <span className="st-hint">
              「{subtitle.title}」 · {cueCount} 条 cue
            </span>
            {subIds.length > 1 ? (
              <span className="st-hint">已连 {subIds.length} 张，生成时只用第一张</span>
            ) : null}
            {!cueCount ? (
              <span className="st-hint error-text">这张字幕卡还没有 SRT 正文</span>
            ) : null}
          </>
        ) : (
          <span className="st-hint">尚无：从字幕卡拖到本卡（虚线「字幕时间轴」）</span>
        )}
      </div>

      {onGenerateTimedVoice ? (
        <button
          type="button"
          className="gen-go"
          disabled={running}
          onClick={() => onGenerateTimedVoice(node.id)}
          data-generate-timed-voice
        >
          {running ? '生成中…' : cueCount ? `按字幕生成配音（${cueCount} 句）` : '按字幕生成配音'}
        </button>
      ) : null}

      {meta ? (
        <div className="field" data-timed-voice-report>
          <span>生成结果</span>
          <span className="st-hint">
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
          ) : (
            <span className="st-hint">全部句子都在字幕窗口内</span>
          )}
        </div>
      ) : null}

      {d.url ? (
        <div className="field">
          <span>导出音频</span>
          <div className="asset-upload-row">
            <select value={exportFmt} onChange={(e) => setExportFmt(e.target.value)} data-timed-voice-format>
              <option value="mp3">mp3</option>
              <option value="wav">wav</option>
              <option value="m4a">m4a</option>
              <option value="ogg">ogg</option>
              <option value="flac">flac</option>
            </select>
            <a className="btn-mini ghost" href={downloadUrl} download data-timed-voice-export>
              下载
            </a>
          </div>
        </div>
      ) : null}
    </>
  )
}
