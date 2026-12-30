import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  Check,
  ChevronDown,
  ChevronUp,
  Clapperboard,
  Download,
  Loader2,
  Play,
  RefreshCw,
  Sparkles,
  Star,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react'
import { getSettings, type AppSettings } from './api'
import type { ShotNodeType } from './data'
import { CapModelSelect, readStoredModelKey } from './ModelSelect'
import SkillSelect, { readStoredSkillId, SKILL_STORAGE_KEYS } from './SkillSelect'
import {
  applyPrevisControls,
  buildEpisodeWhiteboxAnimatic,
  extractPrevisControls,
  generateShotWhiteboxPrevis,
  PREVIS_ACTION_OPTIONS,
  PREVIS_DURATION_OPTIONS,
  PREVIS_MOVE_OPTIONS,
  PREVIS_SCENE_OPTIONS,
  previsMoveLabel,
  rerenderShotWhiteboxPrevis,
  type PrevisActionPose,
  type PrevisCameraMove,
  type PrevisScenePreset,
  type PrevisTweakControls,
  type ShotWhiteboxPrevis,
  type WhiteboxAnimaticResult,
} from './whiteboxPrevis'
import './whiteboxPrevis.css'

const PREVIS_TEXT_MODEL_STORAGE_KEY = 'storyboard-whitebox-previs-text-model'

type Props = {
  open: boolean
  projectName: string
  epNo: number
  aspect: string
  shotNodes: ShotNodeType[]
  initialShotId?: string | null
  settings?: AppSettings | null
  onClose: () => void
  onShotPrevisUpdated: (nodeId: string, previs: ShotWhiteboxPrevis) => void
  onBindReferenceVideo?: (nodeId: string, videoUrl: string, title: string) => void
  onReloadProject?: () => Promise<void> | void
  toast?: (msg: string) => void
}

type TimelineItem = {
  nodeId: string
  shotId: string
  no: string
  size: string
  move: string
  dialogue: string
  defaultPrompt: string
  seconds: number
  videoUrl: string
  thumbUrl: string
  voiceUrl: string
  ready: boolean
  startSec: number
  endSec: number
  previs: ShotWhiteboxPrevis | null
}

function shotNoOrder(no: string): number {
  const m = String(no || '').match(/(\d+)(?!.*\d)/)
  return m ? Number(m[1]) : Number.MAX_SAFE_INTEGER
}

function formatClock(sec: number): string {
  const s = Math.max(0, Math.floor(sec))
  const mm = String(Math.floor(s / 60)).padStart(2, '0')
  const ss = String(s % 60).padStart(2, '0')
  return `${mm}:${ss}`
}

export default function WhiteboxAnimaticModal({
  open,
  projectName,
  epNo,
  aspect,
  shotNodes,
  initialShotId = null,
  settings: propSettings = null,
  onClose,
  onShotPrevisUpdated,
  onBindReferenceVideo,
  onReloadProject,
  toast,
}: Props) {
  const [loadedSettings, setLoadedSettings] = useState<AppSettings | null>(propSettings)
  const [modelKey, setModelKey] = useState<string>(() =>
    readStoredModelKey(PREVIS_TEXT_MODEL_STORAGE_KEY),
  )
  const [skillId, setSkillId] = useState<string>(() =>
    readStoredSkillId(SKILL_STORAGE_KEYS.whitebox, 'scenario-blender-previs-storyboard'),
  )
  const [animatic, setAnimatic] = useState<WhiteboxAnimaticResult | null>(null)
  const [busyAll, setBusyAll] = useState(false)
  const [busyShotId, setBusyShotId] = useState<string | null>(null)
  const [includeAudio, setIncludeAudio] = useState(false)
  const [activeIndex, setActiveIndex] = useState(0)
  const [playTime, setPlayTime] = useState(0)
  const [error, setError] = useState('')

  // 右侧单镜编辑状态：按 shotId 保留当前弹窗内改过的导演走位提示词草稿
  const [promptDrafts, setPromptDrafts] = useState<Record<string, string>>({})
  const [controls, setControls] = useState<PrevisTweakControls>(() => extractPrevisControls(null))
  const [tweaksOpen, setTweaksOpen] = useState(false)
  const [boundShotIds, setBoundShotIds] = useState<Record<string, boolean>>({})

  const videoRef = useRef<HTMLVideoElement | null>(null)
  const voiceAudioRef = useRef<HTMLAudioElement | null>(null)
  const activeBlockRef = useRef<HTMLDivElement | null>(null)

  const settings = propSettings ?? loadedSettings

  useEffect(() => {
    if (!open || propSettings || loadedSettings) return
    let alive = true
    getSettings()
      .then((res) => {
        if (alive && res?.settings) setLoadedSettings(res.settings)
      })
      .catch(() => {})
    return () => {
      alive = false
    }
  }, [open, propSettings, loadedSettings])

  const items = useMemo<TimelineItem[]>(() => {
    const sorted = shotNodes
      .filter((n) => (Number(n.data?.episode) || 1) === epNo)
      .slice()
      .sort(
        (a, b) =>
          shotNoOrder(a.data.no) - shotNoOrder(b.data.no) ||
          String(a.data.no || '').localeCompare(String(b.data.no || ''), 'zh'),
      )

    let cursor = 0
    return sorted.map((n) => {
      const p = n.data.whiteboxPrevis ?? null
      const dur = Math.max(1, Number(p?.duration || n.data.seconds) || 4)
      const ready = Boolean(p?.videoUrl)
      const startSec = cursor
      const endSec = cursor + dur
      if (ready) cursor = endSec
      const defaultPrompt =
        [
          String(n.data.videoPrompt || '').trim(),
          String(n.data.prompt || '').trim(),
          String(n.data.motionNote || '').trim(),
        ].filter(Boolean)[0] || ''
      return {
        nodeId: n.id,
        shotId: String(n.data.shotId || n.data.no || n.id),
        no: String(n.data.no || n.id),
        size: String(n.data.size || '中景'),
        move: p?.previsJson?.camera?.moveType
          ? previsMoveLabel(p.previsJson.camera.moveType)
          : String(n.data.move || '推进'),
        dialogue: String(n.data.dialogue || '').replace(/\s+/g, ' ').trim(),
        defaultPrompt,
        seconds: dur,
        videoUrl: p?.videoUrl || '',
        thumbUrl: p?.thumbUrl || '',
        voiceUrl: String(n.data.voiceUrl || n.data.voiceMeta?.url || ''),
        ready,
        startSec,
        endSec,
        previs: p,
      }
    })
  }, [shotNodes, epNo])

  const readyItems = useMemo(() => items.filter((it) => it.ready), [items])
  const totalShots = items.length
  const readyCount = readyItems.length
  const missingCount = totalShots - readyCount
  const totalDuration = useMemo(
    () => items.reduce((acc, it) => acc + it.seconds, 0),
    [items],
  )
  const readyDuration = useMemo(
    () => readyItems.reduce((acc, it) => acc + it.seconds, 0),
    [readyItems],
  )

  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        onClose()
      }
    }
    document.addEventListener('keydown', onKey, true)
    return () => document.removeEventListener('keydown', onKey, true)
  }, [open, onClose])

  useEffect(() => {
    if (!open) return
    setError('')
    if (initialShotId) {
      const targetIdx = items.findIndex(
        (it) => it.shotId === initialShotId || it.nodeId === initialShotId || it.no === initialShotId,
      )
      if (targetIdx >= 0) {
        setActiveIndex(targetIdx)
        return
      }
    }
    const firstReady = items.findIndex((it) => it.ready)
    setActiveIndex(firstReady >= 0 ? firstReady : 0)
  }, [open, epNo, initialShotId])

  useEffect(() => {
    if (!open) return
    activeBlockRef.current?.scrollIntoView({ behavior: 'smooth', inline: 'center', block: 'nearest' })
  }, [open, activeIndex])

  const usingStitched = Boolean(animatic?.videoUrl)
  const activeItem = items[activeIndex] ?? items[0] ?? null

  // 切换选中分镜时，同步右侧微调参数
  useEffect(() => {
    setControls(extractPrevisControls(activeItem?.previs?.previsJson))
  }, [activeItem?.shotId, activeItem?.previs?.updatedAt, activeItem?.previs?.videoUrl])

  const activePrompt = activeItem
    ? promptDrafts[activeItem.shotId] ?? activeItem.defaultPrompt
    : ''

  const savedControls = useMemo(
    () => extractPrevisControls(activeItem?.previs?.previsJson),
    [activeItem?.previs?.previsJson],
  )

  const controlsDirty = useMemo(() => {
    if (!activeItem?.previs) return false
    return (
      controls.scenePreset !== savedControls.scenePreset ||
      controls.actionPose !== savedControls.actionPose ||
      controls.cameraMove !== savedControls.cameraMove ||
      controls.duration !== savedControls.duration
    )
  }, [activeItem?.previs, controls, savedControls])

  const promptDirty = useMemo(() => {
    if (!activeItem) return false
    return activePrompt.trim() !== activeItem.defaultPrompt.trim()
  }, [activeItem, activePrompt])

  const syncVoiceForItem = useCallback(
    (item: TimelineItem | null) => {
      const audio = voiceAudioRef.current
      if (!audio) return
      audio.pause()
      if (!includeAudio || usingStitched || !item?.voiceUrl) {
        audio.removeAttribute('src')
        return
      }
      audio.src = item.voiceUrl
      audio.currentTime = 0
      void audio.play().catch(() => {})
    },
    [includeAudio, usingStitched],
  )

  const jumpToShot = (idx: number) => {
    const target = items[idx]
    if (!target) return
    setActiveIndex(idx)
    if (usingStitched && animatic && videoRef.current) {
      const seg = animatic.segments.find((s) => s.shotId === target.shotId && s.ready)
      if (seg && seg.startSec != null) {
        videoRef.current.currentTime = seg.startSec
        setPlayTime(seg.startSec)
        void videoRef.current.play().catch(() => {})
      }
      return
    }
    if (target.ready) {
      setPlayTime(target.startSec)
      requestAnimationFrame(() => {
        if (videoRef.current) {
          videoRef.current.currentTime = 0
          void videoRef.current.play().catch(() => {})
        }
        syncVoiceForItem(target)
      })
    }
  }

  const handleVideoTimeUpdate = () => {
    const v = videoRef.current
    if (!v) return
    if (usingStitched && animatic) {
      const t = v.currentTime
      setPlayTime(t)
      const hitSeg = animatic.segments.find(
        (s) => s.ready && s.startSec != null && s.endSec != null && t >= s.startSec && t < s.endSec + 0.08,
      )
      if (hitSeg) {
        const idx = items.findIndex((it) => it.shotId === hitSeg.shotId)
        if (idx >= 0 && idx !== activeIndex) setActiveIndex(idx)
      }
    } else if (activeItem) {
      setPlayTime(activeItem.startSec + v.currentTime)
    }
  }

  const handleSingleEnded = () => {
    if (usingStitched) return
    const nextIdx = items.findIndex((it, idx) => idx > activeIndex && it.ready)
    if (nextIdx >= 0) {
      jumpToShot(nextIdx)
    }
  }

  const handleGenerateOne = async (item: TimelineItem, customPromptOverride?: string) => {
    if (!projectName || busyShotId || busyAll) return
    const node = shotNodes.find((n) => n.id === item.nodeId)
    if (!node) return
    setBusyShotId(item.shotId)
    setError('')
    try {
      const trimmedPrompt = (customPromptOverride ?? promptDrafts[item.shotId] ?? item.defaultPrompt).trim()
      const res = await generateShotWhiteboxPrevis({
        projectName,
        shotId: item.shotId,
        aspect: aspect || '16:9',
        modelKey: modelKey || undefined,
        skillId,
        customPrompt: trimmedPrompt || undefined,
        shot: {
          id: item.shotId,
          no: node.data.no,
          seconds: node.data.seconds,
          size: node.data.size,
          move: node.data.move,
          prompt: node.data.prompt,
          video_prompt: node.data.videoPrompt,
          dialogue: node.data.dialogue,
          cast: node.data.cast,
          performance: node.data.performance,
          scene_slug: node.data.sceneSlug,
          motion_note: node.data.motionNote,
        },
      })
      onShotPrevisUpdated(node.id, {
        previsJson: res.previsJson,
        videoUrl: res.videoUrl,
        thumbUrl: res.thumbUrl,
        duration: res.duration,
        width: res.width,
        height: res.height,
        fps: res.fps,
        source: res.source,
        updatedAt: res.updatedAt,
      })
      setAnimatic(null)
      toast?.(`已完成 ${item.no} 白模动作预演`)
    } catch (e) {
      setError((e as Error).message || `生成 ${item.no} 白模预演失败`)
    } finally {
      setBusyShotId(null)
    }
  }

  const handleRerenderActive = async () => {
    if (!activeItem || !projectName || busyShotId || busyAll) return
    // 若尚未生成白模，或用户修改了导演走位提示词，则走 AI 编排 + Blender 渲染
    if (!activeItem.previs?.previsJson || promptDirty) {
      await handleGenerateOne(activeItem, activePrompt)
      return
    }
    setBusyShotId(activeItem.shotId)
    setError('')
    try {
      const nextJson = applyPrevisControls(activeItem.previs.previsJson, controls)
      const res = await rerenderShotWhiteboxPrevis({
        projectName,
        shotId: activeItem.shotId,
        aspect: nextJson.aspect || aspect || '16:9',
        previsJson: nextJson,
      })
      onShotPrevisUpdated(activeItem.nodeId, {
        previsJson: res.previsJson,
        videoUrl: res.videoUrl,
        thumbUrl: res.thumbUrl,
        duration: res.duration,
        width: res.width,
        height: res.height,
        fps: res.fps,
        source: res.source,
        updatedAt: res.updatedAt,
      })
      setAnimatic(null)
      toast?.(`已 0 积分重渲 ${activeItem.no}`)
    } catch (e) {
      setError((e as Error).message || `重渲 ${activeItem.no} 失败`)
    } finally {
      setBusyShotId(null)
    }
  }

  const handleBindRefActive = () => {
    if (!activeItem?.videoUrl) return
    if (onBindReferenceVideo) {
      onBindReferenceVideo(activeItem.nodeId, activeItem.videoUrl, `白模预演 · ${activeItem.no}`)
      setBoundShotIds((prev) => ({ ...prev, [activeItem.shotId]: true }))
      toast?.(`已将 ${activeItem.no} 白模设为参考视频`)
    } else {
      toast?.(`请在 ${activeItem.no} 分镜检查器中点击「设为参考视频」完成绑定`)
    }
  }

  const handleBuildAnimatic = async (fillMissing: boolean) => {
    if (!projectName || busyAll) return
    setBusyAll(true)
    setError('')
    try {
      const res = await buildEpisodeWhiteboxAnimatic({
        projectName,
        epNo,
        fillMissing,
        includeAudio,
        aspect: aspect || '16:9',
        modelKey: modelKey || undefined,
        skillId,
      })
      setAnimatic(res)
      if (onReloadProject) await onReloadProject()
      toast?.(
        res.generatedShotIds.length
          ? `已补齐 ${res.generatedShotIds.length} 镜并拼接整集白模 Animatic`
          : `已拼接整集白模 Animatic（${res.readyCount} 镜 · ${res.duration.toFixed(1)}s）`,
      )
    } catch (e) {
      setError((e as Error).message || '整集白模预演拼接失败')
    } finally {
      setBusyAll(false)
    }
  }

  if (!open) return null

  const currentSrc = usingStitched ? animatic!.videoUrl : activeItem?.ready ? activeItem.videoUrl : ''
  const isBusyActive = Boolean(activeItem && busyShotId === activeItem.shotId)
  const isBoundActive = Boolean(activeItem && boundShotIds[activeItem.shotId])

  return (
    <div
      className="wba-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label={`第 ${epNo} 集整集白模预演`}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
      data-whitebox-animatic-modal
    >
      <div className="wba-modal">
        {/* 顶部 44px 单行全局控制栏 */}
        <header className="wba-header">
          <div className="wba-header-left">
            <Clapperboard size={15} aria-hidden="true" />
            <h2 className="wba-title">第 {epNo} 集 · 整集白模预演</h2>
            <span className={`wba-coverage ${missingCount === 0 && totalShots > 0 ? 'wba-coverage--full' : ''}`}>
              {readyCount}/{totalShots}
            </span>
          </div>

          <div className="wba-header-right">
            <CapModelSelect
              cap="text"
              label=""
              settings={settings}
              value={modelKey}
              onChange={setModelKey}
              storageKey={PREVIS_TEXT_MODEL_STORAGE_KEY}
              className="wba-header-select"
              compact
              disabled={busyAll}
            />
            <SkillSelect
              kind="whitebox"
              label=""
              value={skillId}
              onChange={setSkillId}
              storageKey={SKILL_STORAGE_KEYS.whitebox}
              className="wba-header-select"
              ariaLabel="选择全局白模技能"
              compact
              disabled={busyAll}
            />
            <button
              type="button"
              className="wba-fill-btn"
              disabled={busyAll || totalShots === 0}
              onClick={() => void handleBuildAnimatic(true)}
              data-wba-fill-missing
            >
              {busyAll ? (
                <>
                  <Loader2 size={13} className="spin" aria-hidden="true" />
                  处理中…
                </>
              ) : missingCount > 0 ? (
                <>
                  <Sparkles size={13} aria-hidden="true" />
                  补齐缺失 (0 积分)
                </>
              ) : (
                <>
                  <Play size={13} aria-hidden="true" />
                  重新拼接
                </>
              )}
            </button>
            <button
              type="button"
              className="wba-close-btn"
              onClick={onClose}
              aria-label="关闭整集白模预演弹窗"
            >
              <X size={15} />
            </button>
          </div>
        </header>

        {/* 中部左右分栏：左连播大视口 + 右 320px 单镜编辑区 */}
        <div className="wba-body">
          <div className="wba-stage-col">
            <div className="wba-stage">
              <div className="wba-player-wrap">
                {currentSrc ? (
                  <>
                    <video
                      ref={videoRef}
                      key={currentSrc}
                      src={currentSrc}
                      controls
                      autoPlay
                      playsInline
                      muted={!usingStitched}
                      onTimeUpdate={handleVideoTimeUpdate}
                      onEnded={handleSingleEnded}
                    />
                    {activeItem ? (
                      <div className="wba-overlay-caption" data-wba-caption>
                        <span className="wba-overlay-shot">{activeItem.no}</span>
                        <span className="wba-overlay-meta">
                          {activeItem.size} · {activeItem.move}
                        </span>
                        {activeItem.dialogue ? (
                          <span>“{activeItem.dialogue.slice(0, 52)}”</span>
                        ) : null}
                      </div>
                    ) : null}
                  </>
                ) : (
                  <div className="wbp-empty">
                    <p className="wbp-empty-hint">
                      {activeItem
                        ? `${activeItem.no} 尚未生成白模预演，可在右侧微调提示词后点击重渲，或点击顶栏「补齐缺失」一键生成整集。`
                        : `当前第 ${epNo} 集暂无分镜。`}
                    </p>
                    <button
                      type="button"
                      className="wbp-gen-btn"
                      disabled={busyAll || totalShots === 0}
                      onClick={() => void handleBuildAnimatic(true)}
                    >
                      <Sparkles size={13} aria-hidden="true" />
                      补齐缺失并连播
                    </button>
                  </div>
                )}
              </div>
              <audio ref={voiceAudioRef} hidden />
            </div>

            <div className="wba-stage-bar">
              <button
                type="button"
                className={`wba-toggle-btn ${includeAudio ? 'wba-toggle-btn--on' : ''}`}
                onClick={() => {
                  setIncludeAudio((v) => !v)
                  setAnimatic(null)
                }}
                title="拼接或连播时叠加各分镜已生成的台词配音轨"
              >
                {includeAudio ? <Volume2 size={13} /> : <VolumeX size={13} />}
                配音叠播：{includeAudio ? '开' : '关'}
              </button>
              <span className="wba-time-readout">
                {formatClock(playTime)} / {formatClock(usingStitched ? animatic!.duration : readyDuration || totalDuration)}
                {activeItem ? ` · ${activeItem.no} ${activeItem.size} ${activeItem.move}` : ''}
              </span>
            </div>
          </div>

          {/* 右侧 320px 单镜编辑区 */}
          <aside className="wba-editor" aria-label="当前分镜编辑" data-wba-editor>
            {activeItem ? (
              <>
                <div className="wba-editor-head">
                  <span className="wba-editor-shot">当前镜：{activeItem.no}</span>
                  <span className="wba-editor-meta">
                    {activeItem.size} · {activeItem.move}
                  </span>
                </div>

                <label className="wba-editor-field">
                  <span className="wba-editor-label">导演走位提示词（可编辑）</span>
                  <textarea
                    className="wba-editor-textarea"
                    rows={5}
                    value={activePrompt}
                    disabled={busyAll || isBusyActive}
                    onChange={(e) =>
                      setPromptDrafts((prev) => ({
                        ...prev,
                        [activeItem.shotId]: e.target.value,
                      }))
                    }
                    placeholder="输入或修改人物走位、动作与运镜节奏…"
                    data-wba-director-prompt
                  />
                </label>

                {/* 折叠的动作/运镜/场景/时长微调 */}
                <div className={`wbp-tweaks-box ${tweaksOpen ? 'is-open' : ''}`}>
                  <button
                    type="button"
                    className="wbp-tweaks-toggle"
                    onClick={() => setTweaksOpen((v) => !v)}
                    aria-expanded={tweaksOpen}
                    data-wba-tweaks-toggle
                  >
                    <span className="wbp-tweaks-toggle-label">
                      动作 / 运镜 / 景别 / 时长
                      {controlsDirty ? <span className="wbp-dirty-dot" title="参数已修改" /> : null}
                    </span>
                    <span className="wbp-tweaks-toggle-meta">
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
                          disabled={busyAll || isBusyActive}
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
                          disabled={busyAll || isBusyActive}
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
                          disabled={busyAll || isBusyActive}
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
                          disabled={busyAll || isBusyActive}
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

                <div className="wba-editor-actions">
                  <button
                    type="button"
                    className={`wbp-rerender-btn ${controlsDirty || promptDirty ? 'wbp-rerender-btn--dirty' : ''}`}
                    disabled={busyAll || isBusyActive}
                    onClick={() => void handleRerenderActive()}
                    data-wba-rerender-shot
                  >
                    {isBusyActive ? (
                      <>
                        <Loader2 size={13} className="spin" aria-hidden="true" />
                        渲染中…
                      </>
                    ) : (
                      <>
                        <RefreshCw size={13} aria-hidden="true" />
                        0 积分重渲本镜
                      </>
                    )}
                  </button>

                  <button
                    type="button"
                    className={`wbp-ref-btn ${isBoundActive ? 'wbp-ref-btn--bound' : ''}`}
                    disabled={busyAll || isBusyActive || !activeItem.ready}
                    onClick={handleBindRefActive}
                    data-wba-bind-ref
                  >
                    {isBoundActive ? (
                      <>
                        <Check size={13} aria-hidden="true" />
                        已设参考
                      </>
                    ) : (
                      <>
                        <Star size={13} aria-hidden="true" />
                        设为参考视频
                      </>
                    )}
                  </button>
                </div>

                {error ? <div className="wbp-error">{error}</div> : null}
              </>
            ) : (
              <div className="wbp-empty-hint">请从底部时间轴选择分镜</div>
            )}
          </aside>
        </div>

        {/* 底部 76px 时间轴条 + 导出按钮 */}
        <footer className="wba-footer">
          <div className="wba-timeline-wrap" aria-label="分镜时间轴">
            {items.map((item, idx) => {
              const widthPx = Math.round(Math.max(88, Math.min(220, item.seconds * 30)))
              const isActive = idx === activeIndex
              const isGenBusy = busyShotId === item.shotId
              return (
                <div
                  key={item.nodeId}
                  ref={isActive ? activeBlockRef : undefined}
                  role="button"
                  tabIndex={0}
                  className={`wba-block ${isActive ? 'wba-block--active' : ''} ${!item.ready ? 'wba-block--missing' : ''}`}
                  style={{ width: `${widthPx}px` }}
                  onClick={() => jumpToShot(idx)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault()
                      jumpToShot(idx)
                    }
                  }}
                  title={`${item.no} · ${item.seconds}s · ${item.size} · ${item.move}`}
                >
                  {item.ready && item.thumbUrl ? (
                    <img className="wba-block-thumb" src={item.thumbUrl} alt="" loading="lazy" />
                  ) : null}
                  <div className="wba-block-top">
                    <span className="wba-block-no">{item.no}</span>
                    <span className="wba-block-dur">{item.seconds.toFixed(1)}s</span>
                  </div>
                  <div className="wba-block-bottom">
                    <span className="wba-block-move">
                      {item.ready ? item.move : '待生成'}
                    </span>
                    {!item.ready ? (
                      <button
                        type="button"
                        className="wba-block-gen"
                        disabled={busyAll || Boolean(busyShotId)}
                        onClick={(e) => {
                          e.stopPropagation()
                          void handleGenerateOne(item)
                        }}
                      >
                        {isGenBusy ? '…' : '生成'}
                      </button>
                    ) : null}
                  </div>
                </div>
              )
            })}
          </div>

          <div className="wba-footer-export">
            {animatic?.videoUrl ? (
              <a
                className="wba-toggle-btn wba-toggle-btn--on"
                href={animatic.videoUrl}
                download={`whitebox-animatic-E${String(epNo).padStart(2, '0')}.mp4`}
                data-wba-export
              >
                <Download size={13} aria-hidden="true" />
                导出整集 MP4
              </a>
            ) : (
              <button
                type="button"
                className="wba-toggle-btn"
                disabled={busyAll || readyCount === 0}
                onClick={() => void handleBuildAnimatic(false)}
                title="把当前已就绪的白模分镜拼接导出为连续 MP4"
              >
                <Download size={13} aria-hidden="true" />
                导出整集 MP4
              </button>
            )}
          </div>
        </footer>
      </div>
    </div>
  )
}
