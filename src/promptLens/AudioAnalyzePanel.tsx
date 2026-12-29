import { useState } from 'react'
import { Music, Upload } from 'lucide-react'

type Props = {
  toast: (msg: string) => void
}

type BeatSummary = {
  fileName: string
  durationSec: number
  sampleRate: number
  peaks: number[]
}

export default function AudioAnalyzePanel({ toast }: Props) {
  const [summary, setSummary] = useState<BeatSummary | null>(null)
  const [loading, setLoading] = useState(false)

  const handleFile = async (file: File | undefined) => {
    if (!file) return
    setLoading(true)
    try {
      const buf = await file.arrayBuffer()
      const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext
      const ctx = new AudioCtx()
      const decoded = await ctx.decodeAudioData(buf)
      const data = decoded.getChannelData(0)
      const buckets = 48
      const step = Math.max(1, Math.floor(data.length / buckets))
      const peaks: number[] = []
      for (let i = 0; i < buckets; i++) {
        let max = 0
        const start = i * step
        for (let j = 0; j < step && start + j < data.length; j += Math.max(1, Math.floor(step / 64))) {
          const v = Math.abs(data[start + j])
          if (v > max) max = v
        }
        peaks.push(Math.round(max * 100))
      }
      await ctx.close()
      setSummary({
        fileName: file.name,
        durationSec: Number(decoded.duration.toFixed(2)),
        sampleRate: decoded.sampleRate,
        peaks,
      })
      toast(`已解码音频：${file.name}`)
    } catch (e: unknown) {
      toast(`音频解码失败：${e instanceof Error ? e.message : String(e)}`)
    } finally {
      setLoading(false)
    }
  }

  return (
    <div className="pl-panel">
      <div className="pl-toolbar">
        <div className="pl-toolbar-group">
          <span className="pl-title">
            <Music size={14} aria-hidden="true" />
            音频波形与节拍分析
          </span>
          {summary ? (
            <>
              <span className="pl-meta-pill" title={summary.fileName}>
                {summary.fileName}
              </span>
              <span className="pl-meta-pill">{summary.durationSec}s</span>
              <span className="pl-meta-pill">{summary.sampleRate} Hz</span>
            </>
          ) : null}
        </div>
        <label className="pl-pill-btn is-primary" style={{ cursor: 'pointer' }}>
          <Upload size={13} aria-hidden="true" />
          <span>{loading ? '解码中…' : '选择本地音频'}</span>
          <input
            type="file"
            accept="audio/*"
            hidden
            onChange={(e) => void handleFile(e.target.files?.[0])}
          />
        </label>
      </div>

      <div className="pl-audio-body">
        {!summary ? (
          <div className="pl-empty">
            支持 MP3 / WAV / AAC 等浏览器可解码音频，上传后自动生成波形能量分布。
          </div>
        ) : (
          <div className="pl-wave-box">
            {summary.peaks.map((p, idx) => (
              <div
                key={idx}
                title={`第 ${idx + 1} 段：${p}%`}
                className={`pl-wave-bar ${p > 70 ? 'is-peak' : ''}`}
                style={{ height: `${Math.max(6, p)}%` }}
              />
            ))}
          </div>
        )}
      </div>
    </div>
  )
}
