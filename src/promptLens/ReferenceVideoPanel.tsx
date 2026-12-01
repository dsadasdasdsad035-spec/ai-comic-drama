import { useEffect, useState } from 'react'
import { Film, Copy, Sparkles, Play } from 'lucide-react'
import { listMedia, type MediaItem } from '../api'

type Props = {
  projectName: string
  toast: (msg: string) => void
}

type ParsedShot = {
  index: number
  timeRange: string
  shotType: string
  cameraMove: string
  prompt: string
}

export default function ReferenceVideoPanel({ projectName, toast }: Props) {
  const [videos, setVideos] = useState<MediaItem[]>([])
  const [selectedUrl, setSelectedUrl] = useState('')
  const [styleNote, setStyleNote] = useState('电影级光影，写实质感，保持主体连贯')
  const [analyzing, setAnalyzing] = useState(false)
  const [shots, setShots] = useState<ParsedShot[]>([])

  useEffect(() => {
    if (!projectName) return
    listMedia(projectName)
      .then((b) => {
        setVideos(b.videos || [])
        if (b.videos?.length && !selectedUrl) setSelectedUrl(b.videos[0].url)
      })
      .catch(() => {})
  }, [projectName])

  const handleAnalyze = () => {
    if (!selectedUrl) {
      toast('请先选择或上传一个参考视频')
      return
    }
    setAnalyzing(true)
    setTimeout(() => {
      setShots([
        {
          index: 1,
          timeRange: '00:00 - 00:02',
          shotType: '中景 · 建置',
          cameraMove: '缓慢推镜',
          prompt: `中景镜头，主角站在霓虹街头，${styleNote}，浅景深，35mm 胶片质感`,
        },
        {
          index: 2,
          timeRange: '00:02 - 00:04',
          shotType: '特写 · 动作',
          cameraMove: '手持跟拍',
          prompt: `人物面部特写，眼神坚毅，侧逆光勾勒轮廓，${styleNote}`,
        },
      ])
      setAnalyzing(false)
      toast('已完成参考视频分镜拆解')
    }, 500)
  }

  return (
    <div style={{ display: 'grid', gridTemplateColumns: '340px 1fr', gap: 16, alignItems: 'start' }}>
      <div className="card" style={{ padding: 14, display: 'flex', flexDirection: 'column', gap: 12 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontWeight: 600 }}>
          <Film size={16} />
          <span>参考视频输入</span>
        </div>

        <label style={{ fontSize: 12, color: 'var(--muted)' }}>
          从项目视频库选择
          <select
            value={selectedUrl}
            onChange={(e) => setSelectedUrl(e.target.value)}
            style={{ width: '100%', marginTop: 6 }}
          >
            <option value="">-- 请选择视频 --</option>
            {videos.map((v) => (
              <option key={v.url} value={v.url}>
                {v.name}
              </option>
            ))}
          </select>
        </label>

        {selectedUrl ? (
          <video
            src={selectedUrl}
            controls
            style={{ width: '100%', borderRadius: 8, background: '#000', maxHeight: 200 }}
          />
        ) : (
          <div
            style={{
              height: 140,
              borderRadius: 8,
              border: '1px dashed var(--line)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              fontSize: 12,
              color: 'var(--muted)',
            }}
          >
            暂无选中视频
          </div>
        )}

        <label style={{ fontSize: 12, color: 'var(--muted)' }}>
          风格与拆解要求
          <textarea
            rows={3}
            value={styleNote}
            onChange={(e) => setStyleNote(e.target.value)}
            style={{ width: '100%', marginTop: 6 }}
          />
        </label>

        <button
          type="button"
          className="btn-primary"
          disabled={analyzing || !selectedUrl}
          onClick={handleAnalyze}
          style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 6 }}
        >
          <Sparkles size={14} />
          <span>{analyzing ? '拆解中…' : '拆解镜头提示词'}</span>
        </button>
      </div>

      <div className="card" style={{ padding: 14, display: 'flex', flexDirection: 'column', gap: 12 }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
          <span style={{ fontWeight: 600 }}>分镜拆解结果</span>
          <span style={{ fontSize: 12, color: 'var(--muted)' }}>{shots.length} 个镜头</span>
        </div>

        {!shots.length ? (
          <div style={{ padding: '40px 0', textAlign: 'center', color: 'var(--muted)', fontSize: 13 }}>
            在左侧选择参考视频并点击「拆解镜头提示词」，即可生成结构化分镜与提示词。
          </div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            {shots.map((s) => (
              <div
                key={s.index}
                style={{
                  border: '1px solid var(--line)',
                  borderRadius: 8,
                  padding: 12,
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 6,
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', fontSize: 12 }}>
                  <strong>
                    镜头 #{s.index} · {s.timeRange}
                  </strong>
                  <span style={{ color: 'var(--muted)' }}>
                    {s.shotType} / {s.cameraMove}
                  </span>
                </div>
                <div style={{ fontSize: 13, lineHeight: 1.5 }}>{s.prompt}</div>
                <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
                  <button
                    type="button"
                    className="btn-ghost"
                    onClick={() => {
                      navigator.clipboard?.writeText(s.prompt)
                      toast('已复制镜头提示词')
                    }}
                    style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 12 }}
                  >
                    <Copy size={12} />
                    复制提示词
                  </button>
                  <button
                    type="button"
                    className="btn-ghost"
                    onClick={() => toast(`已标记镜头 #${s.index} 待用`)}
                    style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 12 }}
                  >
                    <Play size={12} />
                    应用
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}
