import { useEffect, useMemo, useRef, useState } from 'react'
import { Check, ChevronDown, ChevronUp, Clapperboard, RefreshCw, Sparkles, Star } from 'lucide-react'
import type { AppSettings } from './api'
import { CapModelSelect, readStoredModelKey } from './ModelSelect'
import SkillSelect, { readStoredSkillId, SKILL_STORAGE_KEYS } from './SkillSelect'
import type { ShotData } from './types'
import {
  applyPrevisControls,
  extractPrevisControls,
  generateShotWhiteboxPrevis,
  PREVIS_ACTION_OPTIONS,
  PREVIS_DURATION_OPTIONS,
  PREVIS_MOVE_OPTIONS,
  PREVIS_SCENE_OPTIONS,
  rerenderShotWhiteboxPrevis,
  type PrevisActionPose,
  type PrevisCameraMove,
  type PrevisScenePreset,
  type PrevisTweakControls,
  type ShotWhiteboxPrevis,
} from './whiteboxPrevis'
import './whiteboxPrevis.css'

const PREVIS_TEXT_MODEL_STORAGE_KEY = 'storyboard-whitebox-previs-text-model'

function buildDefaultDirectorPrompt(data: ShotData): string {
  const parts = [
    String(data.videoPrompt || '').trim(),
    String(data.prompt || '').trim(),
    String(data.motionNote || '').trim(),
  ].filter(Boolean)
  return parts[0] || ''
}

type Props = {
  projectName: string
  shotNodeId: string
  data: ShotData
  aspect: string
  settings?: AppSettings | null
  boundVideoUrl?: string
  onSavePrevis: (previs: ShotWhiteboxPrevis) => void
  onBindReferenceVideo: (videoUrl: string, title: string) => void
}

export default function WhiteboxPrevisPanel({
  projectName,
  shotNodeId,
  data,
  aspect,
  settings = null,
  boundVideoUrl,
  onSavePrevis,
  onBindReferenceVideo,
}: Props) {
  const previs = data.whiteboxPrevis ?? null
  const shotKey = String(data.shotId || data.no || shotNodeId)
  const [modelKey, setModelKey] = useState<string>(() =>
    readStoredModelKey(PREVIS_TEXT_MODEL_STORAGE_KEY),
  )
  const [skillId, setSkillId] = useState<string>(() =>
    readStoredSkillId(SKILL_STORAGE_KEYS.whitebox, 'scenario-blender-previs-storyboard'),
  )
  const [directorPrompt, setDirectorPrompt] = useState<string>(() => buildDefaultDirectorPrompt(data))
  const [controls, setControls] = useState<PrevisTweakControls>(() =>
    extractPrevisControls(previs?.previsJson),
  )
  const [busyMode, setBusyMode] = useState<'idle' | 'generate' | 'rerender'>('idle')
  const [tweaksOpen, setTweaksOpen] = useState(false)
  const [elapsedSec, setElapsedSec] = useState(0)
  const [error, setError] = useState('')
  const [note, setNote] = useState('')
  const timerRef = useRef<number | null>(null)

  // 切换分镜卡时，自动同步该分镜的画面/动作描述
  useEffect(() => {
    setDirectorPrompt(buildDefaultDirectorPrompt(data))
  }, [shotNodeId])

  useEffect(() => {
    setControls(extractPrevisControls(previs?.previsJson))
    setError('')
    setNote('')
  }, [shotNodeId, previs?.updatedAt, previs?.videoUrl])

  useEffect(() => {
    if (busyMode === 'idle') {
      if (timerRef.current) window.clearInterval(timerRef.current)
      timerRef.current = null
      return
    }
    const started = Date.now()
    setElapsedSec(0)
    timerRef.current = window.setInterval(() => {
      setElapsedSec((Date.now() - started) / 1000)
    }, 100)
    return () => {
      if (timerRef.current) window.clearInterval(timerRef.current)
      timerRef.current = null
    }
  }, [busyMode])

  const savedControls = useMemo(
    () => extractPrevisControls(previs?.previsJson),
    [previs?.previsJson],
  )

  const isDirty = useMemo(() => {
    if (!previs) return false
    return (
      controls.scenePreset !== savedControls.scenePreset ||
      controls.actionPose !== savedControls.actionPose ||
      controls.cameraMove !== savedControls.cameraMove ||
      controls.duration !== savedControls.duration
    )
  }, [previs, controls, savedControls])

  const isBoundAsRef = Boolean(previs?.videoUrl && boundVideoUrl && boundVideoUrl === previs.videoUrl)
  const isPortrait = (previs?.previsJson?.aspect || aspect) === '9:16'
  const busy = busyMode !== 'idle'

  const handleGenerate = async () => {
    if (!projectName) {
      setError('请先在顶栏选择一个项目后再生成白模预演')
      return
    }
    setBusyMode('generate')
    setError('')
    setNote('')
    try {
      const trimmedPrompt = directorPrompt.trim()
      const result = await generateShotWhiteboxPrevis({
        projectName,
        shotId: shotKey,
        aspect: aspect || '16:9',
        modelKey: modelKey || undefined,
        skillId,
        customPrompt: trimmedPrompt || undefined,
        shot: {
          id: shotKey,
          no: data.no,
          seconds: data.seconds,
          size: data.size,
          move: data.move,
          prompt: data.prompt,
          video_prompt: data.videoPrompt,
          dialogue: data.dialogue,
          cast: data.cast,
          performance: data.performance,
          scene_slug: data.sceneSlug,
          motion_note: data.motionNote,
        },
      })
      onSavePrevis({
        previsJson: result.previsJson,
        videoUrl: result.videoUrl,
        thumbUrl: result.thumbUrl,
        duration: result.duration,
        width: result.width,
        height: result.height,
        fps: result.fps,
        source: result.source,
        updatedAt: result.updatedAt,
      })
      if (result.llmNote) setNote(result.llmNote)
    } catch (e) {
      setError((e as Error).message || '生成白模预演失败')
    } finally {
      setBusyMode('idle')
    }
  }

  const handleRerender = async () => {
    if (!projectName) {
      setError('请先选择项目')
      return
    }
    if (!previs?.previsJson) {
      await handleGenerate()
      return
    }
    setBusyMode('rerender')
    setError('')
    setNote('')
    try {
      const nextJson = applyPrevisControls(previs.previsJson, controls)
      const result = await rerenderShotWhiteboxPrevis({
        projectName,
        shotId: shotKey,
        aspect: nextJson.aspect || aspect || '16:9',
        previsJson: nextJson,
      })
      onSavePrevis({
        previsJson: result.previsJson,
        videoUrl: result.videoUrl,
        thumbUrl: result.thumbUrl,
        duration: result.duration,
        width: result.width,
        height: result.height,
        fps: result.fps,
        source: result.source,
        updatedAt: result.updatedAt,
      })
    } catch (e) {
      setError((e as Error).message || '0 积分重渲失败')
    } finally {
      setBusyMode('idle')
    }
  }

  const handleBindRef = () => {
    if (!previs?.videoUrl) return
    onBindReferenceVideo(previs.videoUrl, `白模预演 · ${data.no || shotKey}`)
  }

  return (
    <section className="wbp-card" data-whitebox-previs>
      <header className="wbp-head">
        <span className="wbp-title">
          <Clapperboard size={14} aria-hidden="true" />
          白模动作预演
        </span>
        <span className="wbp-free-badge">Blender 渲染免费 · AI 编排按文本计费</span>
      </header>

      <div className="wbp-config" data-wbp-config>
        <div className="wbp-config-row">
          <CapModelSelect
            cap="text"
            label="编排模型"
            settings={settings}
            value={modelKey}
            onChange={setModelKey}
            storageKey={PREVIS_TEXT_MODEL_STORAGE_KEY}
            className="wbp-config-select"
            compact
            disabled={busy}
          />
          <SkillSelect
            kind="whitebox"
            label="编排技能"
            value={skillId}
            onChange={setSkillId}
            storageKey={SKILL_STORAGE_KEYS.whitebox}
            className="wbp-config-select"
            ariaLabel="选择白模编排技能"
            compact
            disabled={busy}
          />
        </div>

        <label className="wbp-prompt-field">
          <span className="wbp-prompt-label">导演走位 / 动作指令</span>
          <textarea
            className="wbp-prompt-input"
            rows={2}
            value={directorPrompt}
            disabled={busy}
            onChange={(e) => setDirectorPrompt(e.target.value)}
            placeholder="自动带入当前分镜画面/动作描述，可随时修改补充人物走位与运镜节奏…"
            data-wbp-director-prompt
          />
        </label>

        {previs?.videoUrl ? (
          <button
            type="button"
            className="wbp-gen-btn wbp-gen-btn--full"
            disabled={busy || !projectName}
            onClick={() => void handleGenerate()}
            data-wbp-generate
          >
            <Sparkles size={13} aria-hidden="true" />
            生成白模预演（AI 编排）
          </button>
        ) : null}
      </div>

      <div className={`wbp-viewport ${isPortrait ? 'wbp-viewport--portrait' : ''}`}>
        {busy ? (
          <div className="wbp-rendering" role="status" aria-live="polite">
            <div className="wbp-pulse-bar">
              <div className="wbp-pulse-fill" />
            </div>
            <div className="wbp-rendering-stage">
              {busyMode === 'generate'
                ? '解析分镜语义 → Blender 极速渲染中…'
                : '跳过模型推理 · Blender 0 积分重渲中…'}
            </div>
            <div className="wbp-rendering-time">{elapsedSec.toFixed(1)}s</div>
          </div>
        ) : previs?.videoUrl ? (
          <>
            <video
              key={previs.videoUrl}
              src={previs.videoUrl}
              poster={previs.thumbUrl || undefined}
              controls
              loop
              muted
              playsInline
              preload="metadata"
            />
            <span className="wbp-meta-badge">
              Blender 4.5 · {previs.height >= 1000 ? `${previs.width}p` : `${previs.height}p`} · {previs.fps}fps
            </span>
          </>
        ) : (
          <div className="wbp-empty">
            <svg
              className="wbp-wireframe-icon"
              width="38"
              height="38"
              viewBox="0 0 40 40"
              fill="none"
              aria-hidden="true"
            >
              <circle cx="20" cy="10" r="4" stroke="currentColor" strokeWidth="1.5" />
              <path
                d="M12 22L16 16H24L28 22M16 16V26L14 35M24 16V26L26 35M7 33C13 30 27 30 33 33"
                stroke="currentColor"
                strokeWidth="1.5"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
            <p className="wbp-empty-hint">先用 Blender 白模预演人物走位与运镜（参数微调重渲 0 积分）</p>
            <button
              type="button"
              className="wbp-gen-btn"
              disabled={busy || !projectName}
              onClick={() => void handleGenerate()}
              data-wbp-generate
            >
              <Sparkles size={13} aria-hidden="true" />
              生成白模预演（AI 编排）
            </button>
          </div>
        )}
      </div>

      {previs?.videoUrl ? (
        <>
          <div className="wbp-actions">
            <button
              type="button"
              className={`wbp-rerender-btn ${isDirty ? 'wbp-rerender-btn--dirty' : ''}`}
              disabled={busy}
              onClick={() => void handleRerender()}
              title="按当前参数直接走本机 Blender 重渲，不消耗模型积分"
              data-wbp-rerender
            >
              <RefreshCw size={13} aria-hidden="true" />
              0 积分重渲
            </button>

            <button
              type="button"
              className={`wbp-ref-btn ${isBoundAsRef ? 'wbp-ref-btn--bound' : ''}`}
              disabled={busy}
              onClick={handleBindRef}
              title="将当前白模预演绑定为该分镜的 reference_video 槽位"
              data-wbp-bind-ref
            >
              {isBoundAsRef ? (
                <>
                  <Check size={13} aria-hidden="true" />
                  已设为参考视频
                </>
              ) : (
                <>
                  <Star size={13} aria-hidden="true" />
                  设为参考视频
                </>
              )}
            </button>
          </div>

          <div className={`wbp-tweaks-box ${tweaksOpen ? 'is-open' : ''}`}>
            <button
              type="button"
              className="wbp-tweaks-toggle"
              onClick={() => setTweaksOpen((v) => !v)}
              aria-expanded={tweaksOpen}
              data-wbp-tweaks-toggle
            >
              <span className="wbp-tweaks-toggle-label">
                动作与运镜参数
                {isDirty ? <span className="wbp-dirty-dot" title="参数已修改，可 0 积分重渲" /> : null}
              </span>
              <span className="wbp-tweaks-toggle-meta">
                {PREVIS_ACTION_OPTIONS.find((o) => o.value === controls.actionPose)?.label || controls.actionPose}
                {' · '}
                {PREVIS_MOVE_OPTIONS.find((o) => o.value === controls.cameraMove)?.label || controls.cameraMove}
                {' · '}
                {controls.duration}s
                {tweaksOpen ? <ChevronUp size={13} aria-hidden="true" /> : <ChevronDown size={13} aria-hidden="true" />}
              </span>
            </button>

            {tweaksOpen ? (
              <div className="wbp-tweaks">
                <label className="wbp-pill">
                  <span className="wbp-pill-label">场景</span>
                  <select
                    aria-label="场景模板"
                    value={controls.scenePreset}
                    disabled={busy}
                    onChange={(e) =>
                      setControls((c) => ({ ...c, scenePreset: e.target.value as PrevisScenePreset }))
                    }
                  >
                    {PREVIS_SCENE_OPTIONS.map((opt) => (
                      <option key={opt.value} value={opt.value}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                </label>

                <label className="wbp-pill">
                  <span className="wbp-pill-label">动作</span>
                  <select
                    aria-label="核心动作"
                    value={controls.actionPose}
                    disabled={busy}
                    onChange={(e) =>
                      setControls((c) => ({ ...c, actionPose: e.target.value as PrevisActionPose }))
                    }
                  >
                    {PREVIS_ACTION_OPTIONS.map((opt) => (
                      <option key={opt.value} value={opt.value}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                </label>

                <label className="wbp-pill">
                  <span className="wbp-pill-label">运镜</span>
                  <select
                    aria-label="摄像机运镜"
                    value={controls.cameraMove}
                    disabled={busy}
                    onChange={(e) =>
                      setControls((c) => ({ ...c, cameraMove: e.target.value as PrevisCameraMove }))
                    }
                  >
                    {PREVIS_MOVE_OPTIONS.map((opt) => (
                      <option key={opt.value} value={opt.value}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                </label>

                <label className="wbp-pill">
                  <span className="wbp-pill-label">时长</span>
                  <select
                    aria-label="预演时长"
                    value={controls.duration}
                    disabled={busy}
                    onChange={(e) =>
                      setControls((c) => ({ ...c, duration: Number(e.target.value) || 5 }))
                    }
                  >
                    {PREVIS_DURATION_OPTIONS.map((sec) => (
                      <option key={sec} value={sec}>
                        {sec}s
                      </option>
                    ))}
                  </select>
                </label>
              </div>
            ) : null}
          </div>
        </>
      ) : null}

      {error ? <div className="wbp-error">{error}</div> : null}
      {note ? <div className="wbp-note">{note}</div> : null}
    </section>
  )
}
