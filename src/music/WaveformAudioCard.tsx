import { useEffect, useMemo, useRef, useState } from 'react'
import { Check, ChevronDown, Download, Pause, Play, PlusCircle, Scissors, Sparkles, Trash2 } from 'lucide-react'
import type { ProjectAudioAsset, ProjectAudioCategory, ProjectShot } from '../api'

const BAR_COUNT = 48

const CATEGORY_LABELS: Record<ProjectAudioCategory, string> = {
  bgm: 'BGM',
  song: '主题曲',
  ambience: '环境音',
  sfx: '动作 SFX',
}

function formatTime(sec: number): string {
  const s = Number.isFinite(sec) && sec > 0 ? Math.floor(sec) : 0
  const m = Math.floor(s / 60)
  const r = s % 60
  return `${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}`
}

/** 基于音轨 ID 生成稳定的视觉声纹柱高度（22%–95%），保证无解码延迟且每条音轨有辨识度 */
function buildWaveformBars(seedKey: string): number[] {
  let h = 2166136261
  for (let i = 0; i < seedKey.length; i += 1) {
    h ^= seedKey.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  const bars: number[] = []
  for (let i = 0; i < BAR_COUNT; i += 1) {
    h ^= h << 13
    h ^= h >>> 17
    h ^= h << 5
    const raw = (Math.abs(h) % 100) / 100
    // 中段稍高、两端略收敛的自然包络
    const env = 0.55 + 0.45 * Math.sin(((i + 1) / (BAR_COUNT + 1)) * Math.PI)
    const pct = Math.round(Math.min(96, Math.max(20, (24 + raw * 72) * env)))
    bars.push(pct)
  }
  return bars
}

type Props = {
  asset: ProjectAudioAsset
  activeEpisodeNo: number
  isEpisodeBgm: boolean
  shots: ProjectShot[]
  isPlaying: boolean
  onTogglePlay: (asset: ProjectAudioAsset) => void
  onSetEpisodeBgm: (asset: ProjectAudioAsset, clear: boolean) => void
  onToggleShotBind: (asset: ProjectAudioAsset, shot: ProjectShot, alreadyBound: boolean) => void
  onDelete: (asset: ProjectAudioAsset) => void
  onSendToCanvas?: (asset: ProjectAudioAsset) => void
  busy?: boolean
}

export default function WaveformAudioCard({
  asset,
  activeEpisodeNo,
  isEpisodeBgm,
  shots,
  isPlaying,
  onTogglePlay,
  onSetEpisodeBgm,
  onToggleShotBind,
  onDelete,
  onSendToCanvas,
  busy = false,
}: Props) {
  const audioRef = useRef<HTMLAudioElement | null>(null)
  const [currentTime, setCurrentTime] = useState(0)
  const [duration, setDuration] = useState<number>(asset.duration || 0)
  const [shotMenuOpen, setShotMenuOpen] = useState(false)
  const menuWrapRef = useRef<HTMLDivElement | null>(null)

  const bars = useMemo(() => buildWaveformBars(`${asset.id}:${asset.clipId || ''}:${asset.title}`), [
    asset.id,
    asset.clipId,
    asset.title,
  ])

  useEffect(() => {
    if (asset.duration > 0 && duration <= 0) setDuration(asset.duration)
  }, [asset.duration, duration])

  useEffect(() => {
    const el = audioRef.current
    if (!el) return
    if (isPlaying) {
      el.play().catch(() => {
        onTogglePlay(asset)
      })
    } else if (!el.paused) {
      el.pause()
    }
  }, [isPlaying, asset, onTogglePlay])

  useEffect(() => {
    if (!shotMenuOpen) return
    const onDown = (e: MouseEvent) => {
      if (menuWrapRef.current && !menuWrapRef.current.contains(e.target as Node)) {
        setShotMenuOpen(false)
      }
    }
    window.addEventListener('mousedown', onDown)
    return () => window.removeEventListener('mousedown', onDown)
  }, [shotMenuOpen])

  const progress = duration > 0 ? Math.min(1, Math.max(0, currentTime / duration)) : 0
  const playedBars = Math.round(progress * BAR_COUNT)

  const handleSeek = (e: React.MouseEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.getBoundingClientRect()
    if (rect.width <= 0) return
    const ratio = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width))
    const el = audioRef.current
    const targetDur = el && Number.isFinite(el.duration) && el.duration > 0 ? el.duration : duration
    if (el && targetDur > 0) {
      el.currentTime = ratio * targetDur
      setCurrentTime(el.currentTime)
    }
  }

  const boundSet = useMemo(() => new Set((asset.boundShots || []).map((b) => b.shotId)), [asset.boundShots])
  const boundSummary = useMemo(() => {
    const list = asset.boundShots || []
    if (!list.length) return ''
    const labels = list.map((b) => b.shotNo || b.shotId).slice(0, 2)
    return list.length > 2 ? `${labels.join(' / ')} +${list.length - 2}` : labels.join(' / ')
  }, [asset.boundShots])

  const modelLabel =
    asset.model === 'flowmusic'
      ? `Flow Music${asset.version ? ` · ${asset.version}` : ''}`
      : asset.category === 'ambience' || asset.category === 'sfx'
        ? `Suno Sounds${asset.version ? ` · ${asset.version}` : ''}`
        : `Suno${asset.version ? ` ${asset.version.toUpperCase()}` : ' V6.1'}`

  const downloadName = `${(asset.title || 'audio').replace(/[\\/:*?"<>|]+/g, '_')}.${
    asset.audioUrl.split('?')[0].split('.').pop() || 'mp3'
  }`

  return (
    <div className={`ms-track-card ${isPlaying ? 'playing' : ''}`} data-audio-asset-id={asset.id}>
      <audio
        ref={audioRef}
        src={asset.audioUrl}
        preload="metadata"
        onLoadedMetadata={(e) => {
          const d = e.currentTarget.duration
          if (Number.isFinite(d) && d > 0) setDuration(d)
        }}
        onTimeUpdate={(e) => setCurrentTime(e.currentTarget.currentTime)}
        onEnded={() => {
          setCurrentTime(0)
          if (isPlaying) onTogglePlay(asset)
        }}
      />

      {/* 第一行：播放钮 + 标题 + 分类徽标 + 元信息 + 等宽时长 */}
      <div className="ms-track-top">
        <div className="ms-track-identity">
          <button
            type="button"
            className={`ms-play-btn ${isPlaying ? 'active' : ''}`}
            onClick={() => onTogglePlay(asset)}
            aria-label={isPlaying ? '暂停播放' : '播放音轨'}
          >
            {isPlaying ? <Pause size={14} /> : <Play size={14} />}
          </button>
          <div className="ms-track-info">
            <div className="ms-track-title-row">
              <span className="ms-track-title" title={asset.title}>
                {asset.title}
              </span>
              <span className={`ms-cat-badge cat-${asset.category}`}>
                {CATEGORY_LABELS[asset.category]}
              </span>
            </div>
            <div className="ms-track-meta">
              <span>{modelLabel}</span>
              {asset.category === 'bgm' || asset.category === 'song' ? (
                <span>· {asset.instrumental ? '纯音乐' : '带词演唱'}</span>
              ) : asset.loopHint ? (
                <span>· 可循环铺底</span>
              ) : null}
              {asset.bpm > 0 ? <span>· {asset.bpm} BPM</span> : null}
              {asset.clipId ? <code title={`clip_id: ${asset.clipId}`}>clip:{asset.clipId.slice(0, 8)}</code> : null}
            </div>
          </div>
        </div>
        <span className="ms-track-time">
          {isPlaying || currentTime > 0 ? `${formatTime(currentTime)} / ` : ''}
          {formatTime(duration)}
        </span>
      </div>

      {/* 第二行：36px 交互式波形条（点击精准 Seek） */}
      <div
        className="ms-waveform"
        role="slider"
        tabIndex={0}
        aria-label="音轨波形进度条"
        aria-valuemin={0}
        aria-valuemax={Math.round(duration)}
        aria-valuenow={Math.round(currentTime)}
        onClick={handleSeek}
      >
        {bars.map((pct, i) => (
          <span
            key={i}
            className={`ms-wave-bar ${i < playedBars ? 'played' : ''}`}
            style={{ height: `${pct}%` }}
          />
        ))}
      </div>

      {/* 第三行：画布联动操作栏 */}
      <div className="ms-track-actions">
        <div className="ms-action-group" ref={menuWrapRef}>
          <button
            type="button"
            className={`ms-act-btn ${isEpisodeBgm ? 'ok' : ''}`}
            disabled={busy}
            onClick={() => onSetEpisodeBgm(asset, isEpisodeBgm)}
            title="绑定至当前分集背景音乐轨（默认推荐音量 30%，避免盖过台词）"
          >
            {isEpisodeBgm ? (
              <>
                <Check size={13} /> 已设为第 {activeEpisodeNo} 集 BGM
              </>
            ) : (
              <>设为第 {activeEpisodeNo} 集 BGM</>
            )}
          </button>

          <button
            type="button"
            className={`ms-act-btn ${boundSummary ? 'bound' : ''}`}
            disabled={busy}
            onClick={() => setShotMenuOpen((v) => !v)}
            title="挂载到指定分镜卡（推荐 SFX 70% / 环境音 50%）"
          >
            <span>{boundSummary ? `已挂分镜 ${boundSummary}` : '挂载到分镜卡'}</span>
            <ChevronDown size={13} />
          </button>

          {shotMenuOpen ? (
            <div className="ms-shot-popover" role="menu">
              {shots.length === 0 ? (
                <div className="ms-panel-sub" style={{ padding: '6px 8px' }}>
                  当前项目暂无分镜卡，拆镜后即可挂载
                </div>
              ) : (
                shots.map((s) => {
                  const sid = s.id
                  const bound = boundSet.has(sid)
                  return (
                    <button
                      key={sid}
                      type="button"
                      className={`ms-shot-item ${bound ? 'selected' : ''}`}
                      onClick={() => onToggleShotBind(asset, s, bound)}
                    >
                      <span>
                        {s.no || s.id}
                        {s.desc ? ` · ${s.desc.slice(0, 14)}` : ''}
                      </span>
                      {bound ? <Check size={13} /> : null}
                    </button>
                  )
                })
              )}
            </div>
          ) : null}

          {onSendToCanvas ? (
            <button
              type="button"
              className="ms-act-btn"
              onClick={() => onSendToCanvas(asset)}
              title="将本音轨发送到画布作为音频素材卡"
            >
              <PlusCircle size={13} /> 发画布
            </button>
          ) : null}
        </div>

        <div className="ms-action-group">
          <button
            type="button"
            className="ms-act-btn"
            disabled
            title={
              asset.clipId
                ? `P1 即将开放：续写延长（已持久化 clip_id: ${asset.clipId}）`
                : 'P1 即将开放：续写延长'
            }
          >
            <Sparkles size={12} /> 续写
          </button>
          <button
            type="button"
            className="ms-act-btn"
            disabled
            title={
              asset.clipId
                ? `P1 即将开放：词曲去人声分轨（已持久化 clip_id: ${asset.clipId}）`
                : 'P1 即将开放：词曲去人声分轨'
            }
          >
            <Scissors size={12} /> 去人声分轨
          </button>
          <a className="ms-act-btn" href={asset.audioUrl} download={downloadName} title="下载音频文件">
            <Download size={13} /> 下载
          </a>
          <button
            type="button"
            className="ms-act-btn danger"
            disabled={busy}
            onClick={() => onDelete(asset)}
            title="从项目音轨库删除"
          >
            <Trash2 size={13} />
          </button>
        </div>
      </div>
    </div>
  )
}
