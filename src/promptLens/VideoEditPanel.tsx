import { useEffect, useRef, useState } from 'react'
import { Scissors, Play, Pause } from 'lucide-react'
import { listMedia, type MediaItem } from '../api'

type Props = {
  projectName: string
  toast: (msg: string) => void
}

export default function VideoEditPanel({ projectName, toast }: Props) {
  const [videos, setVideos] = useState<MediaItem[]>([])
  const [selectedUrl, setSelectedUrl] = useState('')
  const [startSec, setStartSec] = useState(0)
  const [endSec, setEndSec] = useState(5)
  const [speed, setSpeed] = useState(1)
  const [playing, setPlaying] = useState(false)
  const videoRef = useRef<HTMLVideoElement | null>(null)

  useEffect(() => {
    if (!projectName) return
    listMedia(projectName)
      .then((b) => {
        setVideos(b.videos || [])
        if (b.videos?.length && !selectedUrl) setSelectedUrl(b.videos[0].url)
      })
      .catch(() => {})
  }, [projectName])

  useEffect(() => {
    if (videoRef.current) videoRef.current.playbackRate = speed
  }, [speed])

  const togglePlay = () => {
    const el = videoRef.current
    if (!el) return
    if (el.paused) {
      el.currentTime = startSec
      void el.play()
      setPlaying(true)
    } else {
      el.pause()
      setPlaying(false)
    }
  }

  return (
    <div style={{ display: 'grid', gridTemplateColumns: '1fr 320px', gap: 16, alignItems: 'start' }}>
      <div className="card" style={{ padding: 14, display: 'flex', flexDirection: 'column', gap: 12 }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontWeight: 600 }}>
            <Scissors size={16} />
            <span>片段预览</span>
          </div>
          <select
            value={selectedUrl}
            onChange={(e) => setSelectedUrl(e.target.value)}
            style={{ maxWidth: 260 }}
          >
            <option value="">-- 选择项目视频 --</option>
            {videos.map((v) => (
              <option key={v.url} value={v.url}>
                {v.name}
              </option>
            ))}
          </select>
        </div>

        {selectedUrl ? (
          <video
            ref={videoRef}
            src={selectedUrl}
            controls
            onTimeUpdate={() => {
              const el = videoRef.current
              if (el && el.currentTime >= endSec && !el.paused) {
                el.pause()
                setPlaying(false)
              }
            }}
            style={{ width: '100%', borderRadius: 8, background: '#000', maxHeight: 360 }}
          />
        ) : (
          <div
            style={{
              height: 260,
              borderRadius: 8,
              border: '1px dashed var(--line)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              color: 'var(--muted)',
              fontSize: 13,
            }}
          >
            请先在右上角选择一个项目视频
          </div>
        )}
      </div>

      <div className="card" style={{ padding: 14, display: 'flex', flexDirection: 'column', gap: 12 }}>
        <div style={{ fontWeight: 600 }}>剪辑参数</div>
        <label style={{ fontSize: 12, color: 'var(--muted)' }}>
          入点（秒）
          <input
            type="number"
            min={0}
            step={0.1}
            value={startSec}
            onChange={(e) => setStartSec(Math.max(0, Number(e.target.value) || 0))}
            style={{ width: '100%', marginTop: 4 }}
          />
        </label>
        <label style={{ fontSize: 12, color: 'var(--muted)' }}>
          出点（秒）
          <input
            type="number"
            min={0.5}
            step={0.1}
            value={endSec}
            onChange={(e) => setEndSec(Math.max(startSec + 0.5, Number(e.target.value) || 1))}
            style={{ width: '100%', marginTop: 4 }}
          />
        </label>
        <label style={{ fontSize: 12, color: 'var(--muted)' }}>
          播放倍速（{speed} 倍）
          <input
            type="range"
            min={0.5}
            max={2}
            step={0.25}
            value={speed}
            onChange={(e) => setSpeed(Number(e.target.value))}
            style={{ width: '100%', marginTop: 4 }}
          />
        </label>

        <div style={{ display: 'flex', gap: 8, marginTop: 4 }}>
          <button
            type="button"
            className="btn-primary"
            disabled={!selectedUrl}
            onClick={togglePlay}
            style={{ flex: 1, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 6 }}
          >
            {playing ? <Pause size={14} /> : <Play size={14} />}
            <span>{playing ? '暂停' : '试看片段'}</span>
          </button>
          <button
            type="button"
            className="btn-ghost"
            disabled={!selectedUrl}
            onClick={() => toast(`已记录剪辑区间 ${startSec} 秒 - ${endSec} 秒（${speed} 倍速）`)}
          >
            保存参数
          </button>
        </div>
      </div>
    </div>
  )
}
