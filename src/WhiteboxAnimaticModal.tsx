import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  Check,
  Clapperboard,
  Download,
  Loader2,
  Maximize2,
  Pause,
  Play,
  RefreshCw,
  Repeat,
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
  const safe = Math.max(0, Number.isFinite(sec) ? sec : 0)
  const mm = String(Math.floor(safe / 60)).padStart(2, '0')
  const ss = String(Math.floor(safe % 60)).padStart(2, '0')
  const tenth = Math.floor((safe % 1) * 10)
  return `${mm}:${ss}.${tenth}`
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
  const [loopPlay, setLoopPlay] = useState(false)
  const [isPlaying, setIsPlaying] = useState(false)
  const [activeIndex, setActiveIndex] = useState(0)
  const [playTime, setPlayTime] = useState(0)
  const [error, setError] = useState('')

  // 右侧单镜编辑状态：按 shotId 保留当前弹窗内改过的导演走位提示词草稿
  const [promptDrafts, setPromptDrafts] = useState<Record<string, string>>({})
  const [controls, setControls] = useState<PrevisTweakControls>(() => extractPrevisControls(null))
  const [boundShotIds, setBoundShotIds] = useState<Record<string, boolean>>({})

  const videoRef = useRef<HTMLVideoElement | null>(null)
  const playerWrapRef = useRef<HTMLDivElement | null>(null)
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
    if (usingStitched) {
      if (loopPlay && videoRef.current) {
        videoRef.current.currentTime = 0
        void videoRef.current.play().catch(() => {})
      } else {
        setIsPlaying(false)
      }
      return
    }
    const nextIdx = items.findIndex((it, idx) => idx > activeIndex && it.ready)
    if (nextIdx >= 0) {
      jumpToShot(nextIdx)
    } else if (loopPlay) {
      const firstReady = items.findIndex((it) => it.ready)
      if (firstReady >= 0) jumpToShot(firstReady)
    } else {
      setIsPlaying(false)
    }
  }

  const handleTogglePlay = () => {
    const v = videoRef.current
    if (!v) return
    if (v.paused) {
      void v.play().catch(() => {})
    } else {
      v.pause()
      voiceAudioRef.current?.pause()
    }
  }

  const handleSeekBarClick = (e: React.MouseEvent<HTMLDivElement>) => {
    const v = videoRef.current
    const dur = usingStitched ? animatic?.duration || 0 : readyDuration || totalDuration
    if (!v || dur <= 0) return
    const rect = e.currentTarget.getBoundingClientRect()
    const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width))
    const targetSec = ratio * dur
    if (usingStitched) {
      v.currentTime = targetSec
      setPlayTime(targetSec)
      return
    }
    const hitIdx = items.findIndex((it) => it.ready && targetSec >= it.startSec && targetSec <= it.endSec)
    if (hitIdx >= 0) {
      const target = items[hitIdx]
      setActiveIndex(hitIdx)
      setPlayTime(targetSec)
      requestAnimationFrame(() => {
        if (videoRef.current) {
          videoRef.current.currentTime = Math.max(0, targetSec - target.startSec)
        }
      })
    }
  }

  const handleFullscreen = () => {
    const el = playerWrapRef.current
    if (!el) return
    if (document.fullscreenElement) {
      void document.exitFullscreen().catch(() => {})
    } else {
      void el.requestFullscreen?.().catch(() => {})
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
  const effectiveDuration = usingStitched ? animatic!.duration : readyDuration || totalDuration
  const progressPct = effectiveDuration > 0 ? Math.min(100, Math.max(0, (playTime / effectiveDuration) * 100)) : 0
  const epLabel = `EP${String(epNo).padStart(2, '0')}`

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
        {/* ---------- 顶部 52px 极简毛玻璃全局栏 ---------- */}
        <header className="wba-header">
          <div className="wba-header-left">
            <Clapperboard size={15} aria-hidden="true" />
            <h2 className="wba-title">整集白模预演</h2>
            <span className="wba-spec-mono">
              {epLabel} · {totalShots} 镜 · {totalDuration.toFixed(1)}s
            </span>
          </div>

          <div className="wba-header-center">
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
          </div>

          <div className="wba-header-right">
            <span className="wba-free-dot-pill">
              <span className="wba-free-dot" aria-hidden="true" />
              0 积分免费彩排
            </span>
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
                  批量补齐缺失镜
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

        {/* ---------- 主视口 (68%) + 杂志风精修栏 (356px) ---------- */}
        <div className="wba-body">
          <div className="wba-stage-col">
            <div className="wba-stage">
              <div className="wba-player-wrap" ref={playerWrapRef}>
                {/* 极微弱电影安全框四角标 */}
                <span className="wba-safe-corner is-tl" aria-hidden="true" />
                <span className="wba-safe-corner is-tr" aria-hidden="true" />
                <span className="wba-safe-corner is-bl" aria-hidden="true" />
                <span className="wba-safe-corner is-br" aria-hidden="true" />

                {currentSrc ? (
                  <>
                    <video
                      ref={videoRef}
                      key={currentSrc}
                      src={currentSrc}
                      autoPlay
                      playsInline
                      muted={!usingStitched}
                      onClick={handleTogglePlay}
                      onPlay={() => setIsPlaying(true)}
                      onPause={() => setIsPlaying(false)}
                      onTimeUpdate={handleVideoTimeUpdate}
                      onEnded={handleSingleEnded}
                    />
                    {activeItem ? (
                      <div className="wba-monitor-badge" data-wba-caption>
                        <span className="wba-monitor-shot">
                          镜 {String(activeIndex + 1).padStart(2, '0')} / {String(totalShots).padStart(2, '0')}
                        </span>
                        <span className="wba-monitor-sep">·</span>
                        <span>{activeItem.move}</span>
                        <span className="wba-monitor-sep">·</span>
                        <span className="wba-monitor-free">0 积分</span>
                      </div>
                    ) : null}

                    {/* 底部悬浮磨砂播控条 */}
                    <div className="wba-monitor-controls">
                      <div
                        className="wba-progress-track"
                        role="slider"
                        aria-label="播放进度"
                        aria-valuemin={0}
                        aria-valuemax={Math.round(effectiveDuration)}
                        aria-valuenow={Math.round(playTime)}
                        tabIndex={0}
                        onClick={handleSeekBarClick}
                      >
                        <div className="wba-progress-fill" style={{ width: `${progressPct}%` }} />
                      </div>
                      <div className="wba-controls-row">
                        <div className="wba-controls-left">
                          <button
                            type="button"
                            className="wba-ctrl-ico"
                            onClick={handleTogglePlay}
                            aria-label={isPlaying ? '暂停' : '播放'}
                          >
                            {isPlaying ? <Pause size={14} /> : <Play size={14} />}
                          </button>
                          <span className="wba-time-readout">
                            {formatClock(playTime)} / {formatClock(effectiveDuration)}
                          </span>
                        </div>
                        <div className="wba-controls-right">
                          <button
                            type="button"
                            className={`wba-ctrl-pill ${includeAudio ? 'is-on' : ''}`}
                            onClick={() => {
                              setIncludeAudio((v) => !v)
                              setAnimatic(null)
                            }}
                            title="拼接或连播时叠加各分镜已生成的台词配音轨"
                          >
                            {includeAudio ? <Volume2 size={12} /> : <VolumeX size={12} />}
                            <span>配音</span>
                          </button>
                          <button
                            type="button"
                            className={`wba-ctrl-ico ${loopPlay ? 'is-on' : ''}`}
                            onClick={() => setLoopPlay((v) => !v)}
                            title="循环播放"
                            aria-label="循环播放"
                          >
                            <Repeat size={13} />
                          </button>
                          <button
                            type="button"
                            className="wba-ctrl-ico"
                            onClick={handleFullscreen}
                            title="全屏"
                            aria-label="全屏"
                          >
                            <Maximize2 size={13} />
                          </button>
                        </div>
                      </div>
                    </div>
                  </>
                ) : (
                  <div className="wbp-empty">
                    <p className="wbp-empty-hint">
                      {activeItem
                        ? `${activeItem.no} 尚未生成白模预演，可在右侧微调提示词后点击重渲，或点击顶栏「批量补齐缺失镜」一键生成整集。`
                        : `当前第 ${epNo} 集暂无分镜。`}
                    </p>
                    <button
                      type="button"
                      className="wba-fill-btn"
                      disabled={busyAll || totalShots === 0}
                      onClick={() => void handleBuildAnimatic(true)}
                    >
                      <Sparkles size={13} aria-hidden="true" />
                      批量补齐缺失镜
                    </button>
                  </div>
                )}
              </div>
              <audio ref={voiceAudioRef} hidden />
            </div>

            {/* 监视器底角操作栏：左下导出整集 Animatic + 右下纯白胶囊「设为参考视频」 */}
            <div className="wba-stage-bar">
              <div className="wba-stage-bar-left">
                {animatic?.videoUrl ? (
                  <a
                    className="wba-ghost-btn"
                    href={animatic.videoUrl}
                    download={`whitebox-animatic-E${String(epNo).padStart(2, '0')}.mp4`}
                    data-wba-export
                  >
                    <Download size={13} aria-hidden="true" />
                    导出整集 Animatic
                  </a>
                ) : (
                  <button
                    type="button"
                    className="wba-ghost-btn"
                    disabled={busyAll || readyCount === 0}
                    onClick={() => void handleBuildAnimatic(false)}
                    title="把当前已就绪的白模分镜拼接导出为连续 MP4"
                  >
                    <Download size={13} aria-hidden="true" />
                    导出整集 Animatic
                  </button>
                )}
                {activeItem?.dialogue ? (
                  <span className="wba-stage-dialogue" title={activeItem.dialogue}>
                    “{activeItem.dialogue.slice(0, 44)}”
                  </span>
                ) : null}
              </div>

              <button
                type="button"
                className={`wba-ref-capsule ${isBoundActive ? 'is-bound' : ''}`}
                disabled={busyAll || isBusyActive || !activeItem?.ready}
                onClick={handleBindRefActive}
                data-wba-bind-ref
              >
                {isBoundActive ? (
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
          </div>

          {/* 右侧 356px：杂志风单镜走位精修栏 */}
          <aside className="wba-editor" aria-label="当前分镜精修" data-wba-editor>
            {activeItem ? (
              <>
                <div className="wba-editor-head">
                  <div className="wba-editor-title-wrap">
                    <span className="wba-editor-shot">{activeItem.no}</span>
                    <span className="wba-editor-meta">
                      {activeItem.size} · {activeItem.move}
                    </span>
                  </div>
                  <span className="wba-editor-dur">{activeItem.seconds.toFixed(1)}s</span>
                </div>

                <label className="wba-editor-field">
                  <span className="wba-editor-label">导演走位提示词</span>
                  <textarea
                    className="wba-editor-textarea"
                    rows={6}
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

                {/* 2×2 极简参数微调胶囊 */}
                <div className="wba-tweaks-section">
                  <div className="wba-tweaks-head">
                    <span className="wba-editor-label">镜头参数微调</span>
                    {controlsDirty ? <span className="wbp-dirty-dot" title="参数已修改" /> : null}
                  </div>
                  <div className="wba-tweaks-grid">
                    <label className="wba-tweak-pill">
                      <span className="wba-tweak-label">场景</span>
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

                    <label className="wba-tweak-pill">
                      <span className="wba-tweak-label">动作节奏</span>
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

                    <label className="wba-tweak-pill">
                      <span className="wba-tweak-label">运镜方式</span>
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

                    <label className="wba-tweak-pill">
                      <span className="wba-tweak-label">时长</span>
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
                </div>

                {error ? <div className="wbp-error">{error}</div> : null}

                <div className="wba-editor-footer">
                  <button
                    type="button"
                    className={`wba-rerender-capsule ${controlsDirty || promptDirty ? 'is-dirty' : ''}`}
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
                </div>
              </>
            ) : (
              <div className="wbp-empty-hint">请从底部时间轴选择分镜</div>
            )}
          </aside>
        </div>

        {/* ---------- 最底部通栏：84px 电影胶片感等比时间轴 ---------- */}
        <footer className="wba-footer">
          <div className="wba-timeline-wrap" aria-label="分镜时间轴">
            {items.map((item, idx) => {
              const widthPx = Math.round(Math.max(96, Math.min(230, item.seconds * 32)))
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
                  {isActive ? <span className="wba-playhead" aria-hidden="true" /> : null}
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
        </footer>
      </div>
    </div>
  )
}
