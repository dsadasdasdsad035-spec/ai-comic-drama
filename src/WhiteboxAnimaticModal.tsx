import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  Clapperboard,
  Download,
  Loader2,
  Play,
  Sparkles,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react'
import type { ShotNodeType } from './data'
import {
  buildEpisodeWhiteboxAnimatic,
  generateShotWhiteboxPrevis,
  previsMoveLabel,
  type ShotWhiteboxPrevis,
  type WhiteboxAnimaticResult,
} from './whiteboxPrevis'
import './whiteboxPrevis.css'

type Props = {
  open: boolean
  projectName: string
  epNo: number
  aspect: string
  shotNodes: ShotNodeType[]
  onClose: () => void
  onShotPrevisUpdated: (nodeId: string, previs: ShotWhiteboxPrevis) => void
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
  seconds: number
  videoUrl: string
  thumbUrl: string
  voiceUrl: string
  ready: boolean
  startSec: number
  endSec: number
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
  onClose,
  onShotPrevisUpdated,
  onReloadProject,
  toast,
}: Props) {
  const [animatic, setAnimatic] = useState<WhiteboxAnimaticResult | null>(null)
  const [busyAll, setBusyAll] = useState(false)
  const [busyShotId, setBusyShotId] = useState<string | null>(null)
  const [includeAudio, setIncludeAudio] = useState(false)
  const [activeIndex, setActiveIndex] = useState(0)
  const [playTime, setPlayTime] = useState(0)
  const [error, setError] = useState('')
  const videoRef = useRef<HTMLVideoElement | null>(null)
  const voiceAudioRef = useRef<HTMLAudioElement | null>(null)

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
      const p = n.data.whiteboxPrevis
      const dur = Math.max(1, Number(p?.duration || n.data.seconds) || 4)
      const ready = Boolean(p?.videoUrl)
      const startSec = cursor
      const endSec = cursor + dur
      if (ready) cursor = endSec
      return {
        nodeId: n.id,
        shotId: String(n.data.shotId || n.data.no || n.id),
        no: String(n.data.no || n.id),
        size: String(n.data.size || '中景'),
        move: p?.previsJson?.camera?.moveType
          ? previsMoveLabel(p.previsJson.camera.moveType)
          : String(n.data.move || '推进'),
        dialogue: String(n.data.dialogue || '').replace(/\s+/g, ' ').trim(),
        seconds: dur,
        videoUrl: p?.videoUrl || '',
        thumbUrl: p?.thumbUrl || '',
        voiceUrl: String(n.data.voiceUrl || n.data.voiceMeta?.url || ''),
        ready,
        startSec,
        endSec,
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
    const firstReady = items.findIndex((it) => it.ready)
    setActiveIndex(firstReady >= 0 ? firstReady : 0)
  }, [open, epNo])

  // 播放整集拼接 MP4 或单镜切换时，同步高亮与可选配音叠播
  const usingStitched = Boolean(animatic?.videoUrl)
  const activeItem = items[activeIndex] ?? items[0] ?? null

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
    // 自动连播下一个已就绪分镜
    const nextIdx = items.findIndex((it, idx) => idx > activeIndex && it.ready)
    if (nextIdx >= 0) {
      jumpToShot(nextIdx)
    }
  }

  const handleGenerateOne = async (item: TimelineItem) => {
    if (!projectName || busyShotId || busyAll) return
    const node = shotNodes.find((n) => n.id === item.nodeId)
    if (!node) return
    setBusyShotId(item.shotId)
    setError('')
    try {
      const res = await generateShotWhiteboxPrevis({
        projectName,
        shotId: item.shotId,
        aspect: aspect || '16:9',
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

  return (
    <div
      className="wba-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label={`第 ${epNo} 集整集白模动态预演`}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
      data-whitebox-animatic-modal
    >
      <div className="wba-modal">
        <header className="wba-header">
          <div className="wba-header-left">
            <Clapperboard size={16} aria-hidden="true" />
            <h2 className="wba-title">第 {epNo} 集 · 整集白模动态预演（Animatic）</h2>
            <span className={`wba-coverage ${missingCount === 0 && totalShots > 0 ? 'wba-coverage--full' : ''}`}>
              已就绪 {readyCount}/{totalShots} 镜
            </span>
          </div>

          <div className="wba-header-right">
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
                  补齐并拼接中…
                </>
              ) : missingCount > 0 ? (
                <>
                  <Sparkles size={13} aria-hidden="true" />
                  一键补齐缺失镜（AI 编排）
                </>
              ) : (
                <>
                  <Play size={13} aria-hidden="true" />
                  重新拼接整集 Animatic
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
                      <span>“{activeItem.dialogue.slice(0, 56)}”</span>
                    ) : null}
                  </div>
                ) : null}
              </>
            ) : (
              <div className="wbp-empty">
                <p className="wbp-empty-hint">
                  当前第 {epNo} 集还没有已生成的白模预演。点击右上角「一键补齐缺失镜（AI 编排）」即可批量生成并拼接整集 Animatic（Blender 渲染免费，AI 语义编排按文本消耗少量积分）。
                </p>
                <button
                  type="button"
                  className="wbp-gen-btn"
                  disabled={busyAll || totalShots === 0}
                  onClick={() => void handleBuildAnimatic(true)}
                >
                  <Sparkles size={13} aria-hidden="true" />
                  开始整集白模预演
                </button>
              </div>
            )}
          </div>
          <audio ref={voiceAudioRef} hidden />
        </div>

        <div className="wba-toolbar">
          <div className="wba-toolbar-group">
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
              {usingStitched ? ' · 整集已拼接' : ' · 分镜连播态'}
            </span>
          </div>

          <div className="wba-toolbar-group">
            {error ? <span className="wbp-error">{error}</span> : null}
            {animatic?.videoUrl ? (
              <a
                className="wba-toggle-btn wba-toggle-btn--on"
                href={animatic.videoUrl}
                download={`whitebox-animatic-E${String(epNo).padStart(2, '0')}.mp4`}
                data-wba-export
              >
                <Download size={13} aria-hidden="true" />
                导出整集预演 MP4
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
                拼接导出 MP4
              </button>
            )}
          </div>
        </div>

        <div className="wba-timeline-wrap" aria-label="分镜时间轴">
          {items.map((item, idx) => {
            const widthPx = Math.round(Math.max(92, Math.min(240, item.seconds * 34)))
            const isActive = idx === activeIndex
            const isGenBusy = busyShotId === item.shotId
            return (
              <div
                key={item.nodeId}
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
                    {item.ready ? item.move : '待渲染'}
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
                      {isGenBusy ? '渲染中…' : '生成'}
                    </button>
                  ) : null}
                </div>
              </div>
            )
          })}
        </div>
      </div>
    </div>
  )
}
