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
    <div className="card" style={{ padding: 16, display: 'flex', flexDirection: 'column', gap: 14 }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontWeight: 600 }}>
          <Music size={16} />
          <span>音频波形与节拍分析</span>
        </div>
        <label className="btn-primary" style={{ cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: 6 }}>
          <Upload size={14} />
          <span>{loading ? '解码中…' : '选择本地音频'}</span>
          <input
            type="file"
            accept="audio/*"
            hidden
            onChange={(e) => void handleFile(e.target.files?.[0])}
          />
        </label>
      </div>

      {!summary ? (
        <div style={{ padding: '44px 0', textAlign: 'center', color: 'var(--muted)', fontSize: 13 }}>
          支持 MP3 / WAV / AAC 等浏览器可解码音频，上传后自动生成波形能量分布。
        </div>
      ) : (
        <>
          <div style={{ display: 'flex', gap: 16, fontSize: 12, color: 'var(--muted)' }}>
            <span>文件：{summary.fileName}</span>
            <span>时长：{summary.durationSec} 秒</span>
            <span>采样率：{summary.sampleRate} Hz</span>
          </div>
          <div
            style={{
              height: 120,
              display: 'flex',
              alignItems: 'flex-end',
              gap: 3,
              padding: '12px 8px',
              borderRadius: 8,
              border: '1px solid var(--line)',
              background: 'var(--panel-2, rgba(0,0,0,0.04))',
            }}
          >
            {summary.peaks.map((p, idx) => (
              <div
                key={idx}
                title={`第 ${idx + 1} 段：${p}%`}
                style={{
                  flex: 1,
                  height: `${Math.max(6, p)}%`,
                  borderRadius: 2,
                  background: p > 70 ? 'var(--accent, #2563eb)' : 'var(--muted)',
                  opacity: p > 70 ? 0.95 : 0.45,
                }}
              />
            ))}
          </div>
        </>
      )}
    </div>
  )
}
