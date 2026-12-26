import { useEffect, useMemo, useState } from 'react'
import { Film, Copy, Sparkles, Play } from 'lucide-react'
import {
  analyzeVideo,
  askVideoVision,
  extractFrames,
  listMedia,
  type AppSettings,
  type MediaItem,
} from '../api'
import { CapModelSelect, readStoredModelKey } from '../ModelSelect'
import { modelHasCap } from '../modelCaps'

type Props = {
  projectName: string
  settings?: AppSettings | null
  toast: (msg: string) => void
}

type ParsedShot = {
  index: number
  timeRange: string
  shotType: string
  cameraMove: string
  prompt: string
}

const PROMPT_LENS_VLM_STORAGE_KEY = 'sb-model-promptlens-vlm'

function parseShotsFromVlm(rawText: string, rawJson?: unknown): ParsedShot[] {
  const tryExtract = (obj: unknown): ParsedShot[] => {
    const arr = Array.isArray(obj)
      ? obj
      : obj && typeof obj === 'object' && Array.isArray((obj as { shots?: unknown }).shots)
        ? (obj as { shots: unknown[] }).shots
        : null
    if (!arr?.length) return []
    return arr
      .map((item, idx) => {
        if (!item || typeof item !== 'object') return null
        const rec = item as Record<string, unknown>
        const prompt = String(rec.prompt || rec.video_prompt || rec.description || '').trim()
        if (!prompt) return null
        return {
          index: Number(rec.index) || idx + 1,
          timeRange: String(rec.timeRange || rec.time_range || rec.time || `镜头 ${idx + 1}`).trim(),
          shotType: String(rec.shotType || rec.shot_type || rec.size || '中景').trim(),
          cameraMove: String(rec.cameraMove || rec.camera_move || rec.move || '平稳').trim(),
          prompt,
        }
      })
      .filter((x): x is ParsedShot => Boolean(x))
  }

  const fromJson = tryExtract(rawJson)
  if (fromJson.length) return fromJson

  const text = String(rawText || '').trim()
  if (!text) return []
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i)
  const candidate = fenced ? fenced[1].trim() : text
  const start = candidate.search(/[\[{]/)
  if (start >= 0) {
    try {
      const parsed = JSON.parse(candidate.slice(start))
      const fromTextJson = tryExtract(parsed)
      if (fromTextJson.length) return fromTextJson
    } catch {
      /* fall through to plain text */
    }
  }
  return [
    {
      index: 1,
      timeRange: '整段',
      shotType: '视觉分析',
      cameraMove: '—',
      prompt: text,
    },
  ]
}

export default function ReferenceVideoPanel({ projectName, settings = null, toast }: Props) {
  const [videos, setVideos] = useState<MediaItem[]>([])
  const [selectedUrl, setSelectedUrl] = useState('')
  const [vlmModelKey, setVlmModelKey] = useState(() => readStoredModelKey(PROMPT_LENS_VLM_STORAGE_KEY))
  const [styleNote, setStyleNote] = useState('电影级光影，写实质感，保持主体连贯')
  const [analyzing, setAnalyzing] = useState(false)
  const [error, setError] = useState('')
  const [usedModelLabel, setUsedModelLabel] = useState('')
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

  const selectedModelEntry = useMemo(
    () => (vlmModelKey ? settings?.models?.find((m) => m.key === vlmModelKey) : undefined),
    [vlmModelKey, settings],
  )

  const handleAnalyze = async () => {
    if (!selectedUrl) {
      toast('请先选择或上传一个参考视频')
      return
    }
    setAnalyzing(true)
    setError('')
    try {
      const effectiveModelKey =
        vlmModelKey || settings?.defaults?.videoVision || settings?.defaults?.vision || ''
      const analysisPrompt =
        `请作为资深电影分镜师，根据提供的参考视频/关键帧拆解镜头提示词。` +
        `风格与要求：${styleNote || '保持镜头语言与光影连贯'}。\n` +
        `请只输出 JSON：{"shots":[{"index":1,"timeRange":"00:00 - 00:02","shotType":"中景","cameraMove":"缓推","prompt":"完整可用于视频生成的详细画面与运镜提示词"}]}`

      const isPublicUrl = /^https?:\/\//i.test(selectedUrl)
      const supportsVideoInput =
        !selectedModelEntry || modelHasCap(selectedModelEntry, 'videoVision')

      if (isPublicUrl && supportsVideoInput) {
        const res = await askVideoVision({
          prompt: analysisPrompt,
          video: selectedUrl,
          ...(effectiveModelKey ? { modelKey: effectiveModelKey } : {}),
          json: true,
          maxTokens: 2000,
        })
        const parsed = parseShotsFromVlm(res.text, res.json)
        setShots(parsed)
        setUsedModelLabel(res.modelLabel || res.model || effectiveModelKey)
        toast(`已完成参考视频分镜拆解（${parsed.length} 个镜头）`)
      } else {
        const extracted = await extractFrames(selectedUrl, 6)
        const frames = (extracted.urls || []).slice(0, 6)
        if (!frames.length) {
          throw new Error('未能从该视频抽取关键帧，请确认视频文件完整')
        }
        const res = await analyzeVideo({
          prompt: analysisPrompt,
          frames,
          ...(effectiveModelKey ? { modelKey: effectiveModelKey } : {}),
          maxTokens: 2000,
        })
        const parsed = parseShotsFromVlm(res.text)
        setShots(parsed)
        setUsedModelLabel(res.model || effectiveModelKey)
        toast(`已完成参考视频分镜拆解（${parsed.length} 个镜头）`)
      }
    } catch (e) {
      const msg = (e as Error)?.message || '参考视频拆解失败'
      setError(msg)
      toast(msg)
    } finally {
      setAnalyzing(false)
    }
  }

  return (
    <div style={{ display: 'grid', gridTemplateColumns: '340px 1fr', gap: 16, alignItems: 'start' }}>
      <div className="card" style={{ padding: 14, display: 'flex', flexDirection: 'column', gap: 12 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontWeight: 600 }}>
          <Film size={16} />
          <span>参考视频输入</span>
        </div>

        <CapModelSelect
          cap="videoVision"
          caps={['videoVision', 'vision']}
          label="视觉理解模型"
          settings={settings}
          value={vlmModelKey}
          onChange={setVlmModelKey}
          storageKey={PROMPT_LENS_VLM_STORAGE_KEY}
        />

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
            style={{ width: '100%', borderRadius: 8, background: 'var(--media-bg)', maxHeight: 200 }}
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

        {error ? <div className="gen-error">{error}</div> : null}

        <button
          type="button"
          className="btn-primary"
          disabled={analyzing || !selectedUrl}
          onClick={() => void handleAnalyze()}
          style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 6 }}
        >
          <Sparkles size={14} />
          <span>{analyzing ? '视觉拆解中…' : '拆解镜头提示词'}</span>
        </button>
      </div>

      <div className="card" style={{ padding: 14, display: 'flex', flexDirection: 'column', gap: 12 }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
          <span style={{ fontWeight: 600 }}>分镜拆解结果</span>
          <span style={{ fontSize: 12, color: 'var(--muted)' }}>
            {shots.length} 个镜头{usedModelLabel ? ` · ${usedModelLabel}` : ''}
          </span>
        </div>

        {!shots.length ? (
          <div style={{ padding: '40px 0', textAlign: 'center', color: 'var(--muted)', fontSize: 13 }}>
            在左侧选择参考视频与视觉模型，点击「拆解镜头提示词」即可生成结构化分镜与提示词。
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
