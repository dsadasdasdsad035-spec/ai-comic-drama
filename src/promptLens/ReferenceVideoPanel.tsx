import { useEffect, useMemo, useState } from 'react'
import { Film, Copy, Sparkles, Play, SlidersHorizontal, ChevronDown, ChevronUp } from 'lucide-react'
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
import ProjectVideoPicker, { filterProjectVideos } from './ProjectVideoPicker'

type Props = {
  projectName: string
  settings?: AppSettings | null
  initialVideoUrl?: string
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

export default function ReferenceVideoPanel({
  projectName,
  settings = null,
  initialVideoUrl = '',
  toast,
}: Props) {
  const [videos, setVideos] = useState<MediaItem[]>([])
  const [selectedUrl, setSelectedUrl] = useState(() => initialVideoUrl || '')
  const [vlmModelKey, setVlmModelKey] = useState(() => readStoredModelKey(PROMPT_LENS_VLM_STORAGE_KEY))
  const [styleNote, setStyleNote] = useState('电影级光影，写实质感，保持主体连贯')
  const [analyzing, setAnalyzing] = useState(false)
  const [error, setError] = useState('')
  const [usedModelLabel, setUsedModelLabel] = useState('')
  const [shots, setShots] = useState<ParsedShot[]>([])
  const [paramsOpen, setParamsOpen] = useState(false)

  useEffect(() => {
    if (!initialVideoUrl) return
    setSelectedUrl(initialVideoUrl)
  }, [initialVideoUrl])

  useEffect(() => {
    if (!projectName) return
    listMedia(projectName)
      .then((b) => {
        const clean = filterProjectVideos(b.videos || [])
        const merged =
          initialVideoUrl && !clean.some((v) => v.url === initialVideoUrl)
            ? [
                {
                  name: decodeURIComponent(initialVideoUrl.split('?')[0].split('/').pop() || '当前视频'),
                  url: initialVideoUrl,
                  size: 0,
                  mtime: Date.now(),
                },
                ...clean,
              ]
            : clean
        setVideos(merged)
        setSelectedUrl((prev) => {
          if (initialVideoUrl) return initialVideoUrl
          if (prev && merged.some((v) => v.url === prev)) return prev
          return merged[0]?.url || ''
        })
      })
      .catch(() => {})
  }, [projectName, initialVideoUrl])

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
    <div className="pl-panel">
      {/* 顶部单行紧凑工具条：视频选择 + 折叠参数 + 主操作 */}
      <div className="pl-toolbar">
        <div className="pl-toolbar-group pl-toolbar-grow">
          <span className="pl-title">
            <Film size={14} aria-hidden="true" />
            参考视频拆解
          </span>
          <ProjectVideoPicker
            videos={videos}
            value={selectedUrl}
            onChange={setSelectedUrl}
            ariaLabel="从项目视频库选择"
            placeholder="选择项目视频"
          />
          <span className="pl-meta-pill">
            {shots.length} 镜{usedModelLabel ? ` · ${usedModelLabel}` : ''}
          </span>
        </div>

        <div className="pl-toolbar-group">
          <button
            type="button"
            className={`pl-pill-btn ${paramsOpen ? 'is-open' : ''}`}
            aria-expanded={paramsOpen}
            onClick={() => setParamsOpen((v) => !v)}
          >
            <SlidersHorizontal size={12} aria-hidden="true" />
            <span>拆解参数</span>
            {paramsOpen ? <ChevronUp size={12} /> : <ChevronDown size={12} />}
          </button>
          <button
            type="button"
            className="pl-pill-btn is-primary"
            disabled={analyzing || !selectedUrl}
            onClick={() => void handleAnalyze()}
          >
            <Sparkles size={13} aria-hidden="true" />
            <span>{analyzing ? '视觉拆解中…' : '拆解镜头提示词'}</span>
          </button>
        </div>
      </div>

      {/* 低频参数折叠区：视觉模型 + 风格与拆解要求 */}
      {paramsOpen ? (
        <div className="pl-drawer">
          <CapModelSelect
            cap="videoVision"
            caps={['videoVision', 'vision']}
            label="视觉理解模型"
            settings={settings}
            value={vlmModelKey}
            onChange={setVlmModelKey}
            storageKey={PROMPT_LENS_VLM_STORAGE_KEY}
          />
          <label className="pl-field">
            <span>风格与拆解要求</span>
            <textarea
              className="pl-textarea"
              rows={2}
              value={styleNote}
              onChange={(e) => setStyleNote(e.target.value)}
            />
          </label>
        </div>
      ) : null}

      {error ? <div className="pl-error">{error}</div> : null}

      {/* 主内容区：左侧紧凑视频预览 + 右侧分镜结果 */}
      <div className="pl-ref-body">
        <div className="pl-preview-col">
          {selectedUrl ? (
            <video src={selectedUrl} controls className="pl-video" />
          ) : (
            <div className="pl-video-empty">暂无选中视频</div>
          )}
        </div>

        <div className="pl-shots-col">
          {!shots.length ? (
            <div className="pl-empty">
              在顶栏选择参考视频，点击「拆解镜头提示词」即可生成结构化分镜与提示词。
            </div>
          ) : (
            shots.map((s) => (
              <div key={s.index} className="pl-shot-card">
                <div className="pl-shot-head">
                  <span className="pl-shot-title">
                    镜头 #{s.index} · {s.timeRange}
                  </span>
                  <span className="pl-shot-meta">
                    {s.shotType} / {s.cameraMove}
                  </span>
                </div>
                <div className="pl-shot-prompt">{s.prompt}</div>
                <div className="pl-shot-actions">
                  <button
                    type="button"
                    className="pl-pill-btn"
                    onClick={() => {
                      navigator.clipboard?.writeText(s.prompt)
                      toast('已复制镜头提示词')
                    }}
                  >
                    <Copy size={12} />
                    复制提示词
                  </button>
                  <button
                    type="button"
                    className="pl-pill-btn"
                    onClick={() => toast(`已标记镜头 #${s.index} 待用`)}
                  >
                    <Play size={12} />
                    应用
                  </button>
                </div>
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  )
}
