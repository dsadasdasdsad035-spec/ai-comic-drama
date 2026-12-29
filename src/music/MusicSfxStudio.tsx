import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  AudioLines,
  Check,
  ChevronDown,
  ChevronRight,
  Download,
  MoreHorizontal,
  Music2,
  Pause,
  Play,
  PlusCircle,
  Sparkles,
  Trash2,
  Volume2,
  Wand2,
} from 'lucide-react'
import {
  bindProjectAudioAsset,
  deleteProjectAudioAssetApi,
  generateMusic,
  generateMusicLyrics,
  generateSfx,
  getKnowledgeDocs,
  listKnowledgeBases,
  listProjectAudioAssets,
  type AppSettings,
  type EpisodeBgmInfo,
  type KnowledgeBaseSummary,
  type KnowledgeDoc,
  type ProjectAudioAsset,
  type ProjectAudioCategory,
  type ProjectEpisode,
  type ProjectShot,
} from '../api'
import { estimateMusicActionCreditsFromSettings, formatCreditNumber } from '../pricing'
import { endTask, startTask } from '../tasks'
import './musicStudio.css'

type StudioTab = 'music' | 'sfx' | 'library'
type EngineChoice = 'suno-v6.1' | 'suno-v6' | 'flow-lyria-4' | 'flow-lyria-3.5' | 'flow-lyria-3-pro'

const ENGINE_OPTIONS: {
  id: EngineChoice
  label: string
  engine: 'suno' | 'flowmusic'
  version: string
  maxSeconds: number
}[] = [
  { id: 'suno-v6.1', label: 'Suno V6.1', engine: 'suno', version: 'v6.1', maxSeconds: 360 },
  { id: 'suno-v6', label: 'Suno V6', engine: 'suno', version: 'v6', maxSeconds: 360 },
  { id: 'flow-lyria-4', label: 'Lyria 4', engine: 'flowmusic', version: 'lyria-4', maxSeconds: 300 },
  { id: 'flow-lyria-3.5', label: 'Lyria 3.5', engine: 'flowmusic', version: 'lyria-3.5', maxSeconds: 240 },
  { id: 'flow-lyria-3-pro', label: 'Lyria 3 Pro', engine: 'flowmusic', version: 'lyria-3-pro', maxSeconds: 240 },
]

const MOOD_PRESETS: { label: string; tags: string }[] = [
  { label: '悬疑潜行', tags: '暗黑悬疑铺垫，低沉合成器贝斯与微弱时钟滴答，张力克制' },
  { label: '赛博霓虹', tags: '赛博朋克霓虹电子，冷冽模拟合成器与雨夜氛围，电影感' },
  { label: '热血追逐', tags: '高潮追逐战，疾速弦乐与重击定音鼓，高燃节奏推进' },
  { label: '温情治愈', tags: '温暖治愈日常，轻柔木吉他、清澈电钢琴与微风氛围' },
  { label: '搞笑轻快', tags: '幽默滑稽轻快，拨弦 pizzicato 与俏皮马林巴节奏' },
  { label: '史诗高潮', tags: '史诗管弦交响高潮，宏大铜管合唱与震撼打击乐' },
  { label: '古风仙侠', tags: '国风仙侠配乐，竹笛、古筝与飘渺弦乐，空灵大气' },
]

const AMBIENCE_PRESETS: { label: string; prompt: string }[] = [
  { label: '雨夜霓虹街道', prompt: '雨夜霓虹街道环境音，细密雨声敲打地面与远处微弱电流嗡鸣' },
  { label: '猫咖门铃与低语', prompt: '温馨室内猫咖环境底噪，清脆风铃、咖啡机轻响与轻柔低语' },
  { label: '深夜天台狂风', prompt: '深夜高楼天台呼啸狂风，低频风压与远处城市隐约车流' },
  { label: '古镇集市喧闹', prompt: '古镇热闹集市环境音，叫卖人声、木屐脚步与微风灯笼轻响' },
  { label: '老旧电梯嗡鸣', prompt: '老旧电梯机械缆绳运行低频嗡鸣与微弱金属震动' },
  { label: '飞船舱内引擎', prompt: '太空飞船舰桥内部环境底噪，深沉稳定低频引擎与仪表微响' },
  { label: '风雪荒原', prompt: '苍茫风雪荒原呼啸寒风，细碎冰晶刮过空旷雪原' },
]

const SFX_PRESETS: { label: string; prompt: string }[] = [
  { label: '雨地飞奔溅水', prompt: '急促脚步在积水路面飞奔踩踏溅起水花，清晰干脆动作音效' },
  { label: '能量粒子爆发', prompt: '高能粒子蓄力到瞬间爆发冲击波，科幻合成能量震撼音效' },
  { label: '金属拔刀出鞘', prompt: '锋利武士刀急速拔出金属鞘，清冽金属摩擦与寒光回响' },
  { label: '重型机械门开启', prompt: '液压气压释放与重型科幻金属闸门缓缓滑开，低沉机械厚重感' },
  { label: '魔法蓄力释放', prompt: '奇幻法阵旋转聚能后清脆释放光束，星尘闪烁余韵' },
  { label: '心跳骤停', prompt: '紧张悬疑沉重低频心跳加速后突然静止，电影戏剧停顿音' },
  { label: '搞笑滑稽转场音', prompt: '轻快滑音哨声与弹跳卡通转场音效，漫剧搞笑节奏点' },
]

const SFX_DURATION_OPTIONS = [3, 5, 10, 15]

const CATEGORY_LABELS: Record<ProjectAudioCategory, string> = {
  bgm: 'BGM',
  song: '主题曲',
  ambience: '环境音',
  sfx: 'SFX',
}

function formatTrackTime(sec: number): string {
  const s = Number.isFinite(sec) && sec > 0 ? Math.floor(sec) : 0
  const m = Math.floor(s / 60)
  const r = s % 60
  return `${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}`
}

type CompactTrackRowProps = {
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

function CompactTrackRow({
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
}: CompactTrackRowProps) {
  const audioRef = useRef<HTMLAudioElement | null>(null)
  const menuRef = useRef<HTMLDivElement | null>(null)
  const [currentTime, setCurrentTime] = useState(0)
  const [duration, setDuration] = useState<number>(asset.duration || 0)
  const [menuOpen, setMenuOpen] = useState(false)
  const [shotSubOpen, setShotSubOpen] = useState(false)

  useEffect(() => {
    if (asset.duration > 0 && duration <= 0) setDuration(asset.duration)
  }, [asset.duration, duration])

  useEffect(() => {
    const el = audioRef.current
    if (!el) return
    if (isPlaying) {
      el.play().catch(() => onTogglePlay(asset))
    } else if (!el.paused) {
      el.pause()
    }
  }, [isPlaying, asset, onTogglePlay])

  useEffect(() => {
    if (!menuOpen) return
    const onDown = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setMenuOpen(false)
        setShotSubOpen(false)
      }
    }
    window.addEventListener('mousedown', onDown)
    return () => window.removeEventListener('mousedown', onDown)
  }, [menuOpen])

  const progress = duration > 0 ? Math.min(100, Math.max(0, (currentTime / duration) * 100)) : 0
  const boundSet = useMemo(() => new Set((asset.boundShots || []).map((b) => b.shotId)), [asset.boundShots])
  const boundCount = asset.boundShots?.length || 0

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

  const downloadName = `${(asset.title || 'audio').replace(/[\\/:*?"<>|]+/g, '_')}.${
    asset.audioUrl.split('?')[0].split('.').pop() || 'mp3'
  }`

  return (
    <div className={`ms-row ${isPlaying ? 'is-playing' : ''}`} data-audio-asset-id={asset.id}>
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

      <button
        type="button"
        className={`ms-row-play ${isPlaying ? 'active' : ''}`}
        onClick={() => onTogglePlay(asset)}
        aria-label={isPlaying ? '暂停播放' : '播放音轨'}
      >
        {isPlaying ? <Pause size={13} /> : <Play size={13} />}
      </button>

      <div className="ms-row-info">
        <div className="ms-row-title-line">
          <span className="ms-row-title" title={asset.title}>
            {asset.title}
          </span>
          <span className={`ms-cat-tag cat-${asset.category}`}>{CATEGORY_LABELS[asset.category]}</span>
          {boundCount > 0 ? <span className="ms-bound-dot">挂{boundCount}镜</span> : null}
        </div>
      </div>

      <div className="ms-row-progress-wrap">
        <div
          className="ms-mini-bar"
          role="slider"
          tabIndex={0}
          aria-label="播放进度"
          aria-valuemin={0}
          aria-valuemax={Math.round(duration)}
          aria-valuenow={Math.round(currentTime)}
          onClick={handleSeek}
        >
          <div className="ms-mini-bar-fill" style={{ width: `${progress}%` }} />
        </div>
        <span className="ms-row-time">
          {isPlaying || currentTime > 0 ? formatTrackTime(currentTime) : formatTrackTime(duration)}
        </span>
      </div>

      <div className="ms-row-ops" ref={menuRef}>
        <button
          type="button"
          className={`ms-row-primary-op ${isEpisodeBgm ? 'is-ok' : ''}`}
          disabled={busy}
          onClick={() => onSetEpisodeBgm(asset, isEpisodeBgm)}
          title={isEpisodeBgm ? `取消第 ${activeEpisodeNo} 集 BGM` : `设为第 ${activeEpisodeNo} 集 BGM`}
        >
          {isEpisodeBgm ? (
            <>
              <Check size={12} /> BGM
            </>
          ) : (
            '设BGM'
          )}
        </button>

        <button
          type="button"
          className="ms-row-more-btn"
          aria-label="更多操作"
          aria-expanded={menuOpen}
          onClick={() => {
            setMenuOpen((v) => !v)
            setShotSubOpen(false)
          }}
        >
          <MoreHorizontal size={14} />
        </button>

        {menuOpen ? (
          <div className="ms-more-menu" role="menu">
            <button
              type="button"
              className="ms-more-item"
              onClick={() => setShotSubOpen((v) => !v)}
            >
              <span>挂载分镜{boundCount > 0 ? ` (${boundCount})` : ''}</span>
              <ChevronRight size={12} />
            </button>

            {shotSubOpen ? (
              <div className="ms-more-shots">
                {shots.length === 0 ? (
                  <div className="ms-more-empty">暂无分镜卡</div>
                ) : (
                  shots.map((s) => {
                    const bound = boundSet.has(s.id)
                    return (
                      <button
                        key={s.id}
                        type="button"
                        className={`ms-more-item ${bound ? 'is-selected' : ''}`}
                        onClick={() => onToggleShotBind(asset, s, bound)}
                      >
                        <span className="ms-more-shot-name">
                          {s.no || s.id}
                          {s.desc ? ` · ${s.desc.slice(0, 10)}` : ''}
                        </span>
                        {bound ? <Check size={12} /> : null}
                      </button>
                    )
                  })
                )}
              </div>
            ) : null}

            {onSendToCanvas ? (
              <button
                type="button"
                className="ms-more-item"
                onClick={() => {
                  onSendToCanvas(asset)
                  setMenuOpen(false)
                }}
              >
                <PlusCircle size={12} />
                <span>发画布</span>
              </button>
            ) : null}

            <a
              className="ms-more-item"
              href={asset.audioUrl}
              download={downloadName}
              onClick={() => setMenuOpen(false)}
            >
              <Download size={12} />
              <span>下载音频</span>
            </a>

            <button
              type="button"
              className="ms-more-item is-danger"
              disabled={busy}
              onClick={() => {
                setMenuOpen(false)
                onDelete(asset)
              }}
            >
              <Trash2 size={12} />
              <span>删除音轨</span>
            </button>
          </div>
        ) : null}
      </div>
    </div>
  )
}

type Props = {
  projectName: string
  projectLogline?: string
  episodes?: ProjectEpisode[]
  shots?: ProjectShot[]
  settings: AppSettings | null
  onAddAssetCard?: (input: { title: string; kind: string; url: string }) => void
  onAudioCountChange?: (count: number) => void
  onProjectShotsMutated?: () => void
  toast: (msg: string) => void
}

export default function MusicSfxStudio({
  projectName,
  projectLogline,
  episodes = [],
  shots = [],
  settings,
  onAddAssetCard,
  onAudioCountChange,
  onProjectShotsMutated,
  toast,
}: Props) {
  const [studioTab, setStudioTab] = useState<StudioTab>('music')
  const [activeEpisodeNo, setActiveEpisodeNo] = useState<number>(1)

  // ---- 音轨库状态 ----
  const [assets, setAssets] = useState<ProjectAudioAsset[]>([])
  const [episodeBgmMap, setEpisodeBgmMap] = useState<Record<string, EpisodeBgmInfo>>({})
  const [loadingLib, setLoadingLib] = useState(false)
  const [playingId, setPlayingId] = useState<string>('')
  const [busyAssetId, setBusyAssetId] = useState<string>('')
  const [libCategory, setLibCategory] = useState<ProjectAudioCategory | 'all'>('all')
  const [libQuery, setLibQuery] = useState('')

  // ---- Tab 1：配乐与主题曲 ----
  const [engineChoice, setEngineChoice] = useState<EngineChoice>('suno-v6.1')
  const [instrumental, setInstrumental] = useState<boolean>(true)
  const [musicTitle, setMusicTitle] = useState('')
  const [musicPrompt, setMusicPrompt] = useState('')
  const [musicLyrics, setMusicLyrics] = useState('')
  const [musicBpm, setMusicBpm] = useState('')
  const [musicLength, setMusicLength] = useState<string>('120')
  const [musicSeed, setMusicSeed] = useState('')
  const [negativeTags, setNegativeTags] = useState('')
  const [vocalGender, setVocalGender] = useState('')
  const [selectedMoods, setSelectedMoods] = useState<string[]>([])
  const [musicAdvOpen, setMusicAdvOpen] = useState(false)
  const [musicRunning, setMusicRunning] = useState(false)
  const [musicError, setMusicError] = useState('')

  // ---- AI 歌词助手 ----
  const [lyricsTheme, setLyricsTheme] = useState('')
  const [lyricsRunning, setLyricsRunning] = useState(false)
  const [kbs, setKbs] = useState<KnowledgeBaseSummary[]>([])
  const [selectedKbId, setSelectedKbId] = useState('')
  const [kbDocs, setKbDocs] = useState<KnowledgeDoc[]>([])
  const [selectedDocLoc, setSelectedDocLoc] = useState('')

  // ---- Tab 2：环境音 & 动作音效 ----
  const [sfxCategory, setSfxCategory] = useState<'ambience' | 'sfx'>('ambience')
  const [sfxTitle, setSfxTitle] = useState('')
  const [sfxPrompt, setSfxPrompt] = useState('')
  const [sfxLoopHint, setSfxLoopHint] = useState(true)
  const [sfxDuration, setSfxDuration] = useState<number>(10)
  const [sfxAdvOpen, setSfxAdvOpen] = useState(false)
  const [sfxRunning, setSfxRunning] = useState(false)
  const [sfxError, setSfxError] = useState('')

  const activeEngineMeta = useMemo(
    () => ENGINE_OPTIONS.find((e) => e.id === engineChoice) || ENGINE_OPTIONS[0],
    [engineChoice],
  )

  const musicEstimate = useMemo(
    () =>
      estimateMusicActionCreditsFromSettings(settings, {
        engine: activeEngineMeta.engine,
        action: 'music',
      }),
    [settings, activeEngineMeta.engine],
  )

  const sfxEstimate = useMemo(
    () =>
      estimateMusicActionCreditsFromSettings(settings, {
        engine: 'suno',
        action: 'sounds',
      }),
    [settings],
  )

  const lyricsEstimate = useMemo(
    () =>
      estimateMusicActionCreditsFromSettings(settings, {
        engine: 'suno',
        action: 'lyrics',
      }),
    [settings],
  )

  const episodeNumbers = useMemo(() => {
    const nums = episodes.map((e) => e.no).filter((n) => Number.isFinite(n) && n >= 1)
    if (!nums.length) return [1]
    return [...new Set(nums)].sort((a, b) => a - b)
  }, [episodes])

  useEffect(() => {
    if (!episodeNumbers.includes(activeEpisodeNo)) {
      setActiveEpisodeNo(episodeNumbers[0] || 1)
    }
  }, [episodeNumbers, activeEpisodeNo])

  const loadAudioLibrary = useCallback(async () => {
    if (!projectName) {
      setAssets([])
      setEpisodeBgmMap({})
      onAudioCountChange?.(0)
      return
    }
    setLoadingLib(true)
    try {
      const res = await listProjectAudioAssets(projectName)
      setAssets(res.assets || [])
      setEpisodeBgmMap(res.episodeBgmMap || {})
      onAudioCountChange?.((res.assets || []).length)
    } catch {
      /* 静默降级 */
    } finally {
      setLoadingLib(false)
    }
  }, [projectName, onAudioCountChange])

  useEffect(() => {
    void loadAudioLibrary()
  }, [loadAudioLibrary])

  useEffect(() => {
    if (instrumental || kbs.length > 0) return
    listKnowledgeBases()
      .then((list) => setKbs(list || []))
      .catch(() => {})
  }, [instrumental, kbs.length])

  useEffect(() => {
    if (!selectedKbId) {
      setKbDocs([])
      setSelectedDocLoc('')
      return
    }
    getKnowledgeDocs(selectedKbId)
      .then((res) => setKbDocs(res.documents || []))
      .catch(() => setKbDocs([]))
  }, [selectedKbId])

  const counts = useMemo(
    () => ({
      all: assets.length,
      bgm: assets.filter((a) => a.category === 'bgm').length,
      song: assets.filter((a) => a.category === 'song').length,
      ambience: assets.filter((a) => a.category === 'ambience').length,
      sfx: assets.filter((a) => a.category === 'sfx').length,
    }),
    [assets],
  )

  const currentEpisodeBgm = episodeBgmMap[String(activeEpisodeNo)] || null

  const toggleMoodPreset = (label: string, tags: string) => {
    setSelectedMoods((prev) => {
      const exists = prev.includes(label)
      const next = exists ? prev.filter((x) => x !== label) : [...prev, label]
      setMusicPrompt((cur) => {
        if (exists) {
          return cur
            .replace(tags, '')
            .replace(/[，,；;]\s*[，,；;]/g, '，')
            .replace(/^[，,；;\s]+|[，,；;\s]+$/g, '')
        }
        const trimmed = cur.trim()
        if (trimmed.includes(tags)) return trimmed
        return trimmed ? `${trimmed}，${tags}` : tags
      })
      return next
    })
  }

  const handleGenerateLyrics = async () => {
    const theme = lyricsTheme.trim() || musicPrompt.trim() || projectLogline?.trim() || ''
    if (!theme && !selectedDocLoc && !projectName) {
      setMusicError('请先填写一句话歌词主题，或关联当前项目 / 知识库剧本')
      return
    }
    setMusicError('')
    setLyricsRunning(true)
    const tid = startTask('voice', 'AI 生成歌词', { cost: lyricsEstimate.credits })
    try {
      const res = await generateMusicLyrics({
        projectId: projectName || undefined,
        prompt: theme,
        kbId: selectedKbId || undefined,
        docId: selectedDocLoc || undefined,
        useProjectContext: Boolean(projectName),
      })
      setMusicLyrics(res.lyrics)
      if (!musicTitle.trim() && res.title) setMusicTitle(res.title)
      if (!musicPrompt.trim() && res.tags) setMusicPrompt(res.tags)
      endTask(tid)
      toast('已生成结构化歌词并自动回填')
    } catch (e) {
      const msg = (e as Error).message || 'AI 歌词生成失败'
      setMusicError(msg)
      endTask(tid, msg)
    } finally {
      setLyricsRunning(false)
    }
  }

  const handleGenerateMusic = async () => {
    if (!projectName) {
      setMusicError('请先在顶部选择或创建项目')
      return
    }
    const prompt = musicPrompt.trim()
    const lyrics = instrumental ? '' : musicLyrics.trim()
    if (!prompt && !lyrics) {
      setMusicError('请填写配乐风格/情绪提示词，或在带词模式下输入歌词')
      return
    }
    setMusicError('')
    setMusicRunning(true)
    const label = instrumental ? '剧情配乐生成' : '主题曲生成'
    const tid = startTask('voice', `${label} (${activeEngineMeta.label})`, {
      cost: musicEstimate.credits,
    })
    try {
      const durNum = Number(musicLength)
      const res = await generateMusic({
        projectId: projectName,
        engine: activeEngineMeta.engine,
        version: activeEngineMeta.version,
        title: musicTitle.trim() || (instrumental ? '剧情配乐' : '主题曲'),
        soundPrompt: prompt,
        style: prompt,
        lyrics: lyrics || undefined,
        instrumental,
        category: instrumental ? 'bgm' : 'song',
        bpm: musicBpm.trim() || undefined,
        seed: activeEngineMeta.engine === 'flowmusic' && musicSeed.trim() ? musicSeed.trim() : undefined,
        length: Number.isFinite(durNum) && durNum > 0 ? Math.min(activeEngineMeta.maxSeconds, durNum) : undefined,
        duration:
          activeEngineMeta.engine === 'suno' && Number.isFinite(durNum) && durNum >= 10
            ? Math.min(360, durNum)
            : undefined,
        negativeTags: activeEngineMeta.engine === 'suno' ? negativeTags.trim() || undefined : undefined,
        vocalGender: activeEngineMeta.engine === 'suno' && !instrumental ? vocalGender || undefined : undefined,
      })
      endTask(tid)
      await loadAudioLibrary()
      toast(
        res.tracks && res.tracks.length > 1
          ? `已生成 ${res.tracks.length} 首音轨并自动存入项目音轨库`
          : '配乐已生成并自动存入项目音轨库',
      )
    } catch (e) {
      const msg = (e as Error).message || '配乐生成失败'
      setMusicError(msg)
      endTask(tid, msg)
    } finally {
      setMusicRunning(false)
    }
  }

  const handleGenerateSfx = async () => {
    if (!projectName) {
      setSfxError('请先在顶部选择或创建项目')
      return
    }
    const prompt = sfxPrompt.trim()
    if (!prompt) {
      setSfxError('请先选择场景预设或填写音效描述')
      return
    }
    setSfxError('')
    setSfxRunning(true)
    const tid = startTask('voice', sfxCategory === 'ambience' ? '环境底噪生成' : '动作音效生成', {
      cost: sfxEstimate.credits,
    })
    try {
      await generateSfx({
        projectId: projectName,
        category: sfxCategory,
        prompt,
        title: sfxTitle.trim() || prompt.slice(0, 24),
        loopHint: sfxCategory === 'ambience' ? sfxLoopHint : false,
        duration: sfxDuration,
        version: 'v6.1',
      })
      endTask(tid)
      await loadAudioLibrary()
      toast(sfxCategory === 'ambience' ? '环境底噪已生成并入库' : '动作音效已生成并入库')
    } catch (e) {
      const msg = (e as Error).message || '音效生成失败'
      setSfxError(msg)
      endTask(tid, msg)
    } finally {
      setSfxRunning(false)
    }
  }

  const handleTogglePlay = useCallback((asset: ProjectAudioAsset) => {
    setPlayingId((cur) => (cur === asset.id ? '' : asset.id))
  }, [])

  const handleSetEpisodeBgm = useCallback(
    async (asset: ProjectAudioAsset, clear: boolean) => {
      if (!projectName) return
      setBusyAssetId(asset.id)
      try {
        const res = await bindProjectAudioAsset(projectName, asset.id, {
          action: clear ? 'clear-episode-bgm' : 'set-episode-bgm',
          episodeNo: activeEpisodeNo,
          volume: 0.3,
        })
        setAssets(res.assets || [])
        setEpisodeBgmMap(res.episodeBgmMap || {})
        toast(
          clear
            ? `已取消第 ${activeEpisodeNo} 集 BGM`
            : `已将「${asset.title}」设为第 ${activeEpisodeNo} 集 BGM（音量 30%）`,
        )
      } catch (e) {
        toast((e as Error).message || '设置分集 BGM 失败')
      } finally {
        setBusyAssetId('')
      }
    },
    [projectName, activeEpisodeNo, toast],
  )

  const handleToggleShotBind = useCallback(
    async (asset: ProjectAudioAsset, shot: ProjectShot, alreadyBound: boolean) => {
      if (!projectName) return
      setBusyAssetId(asset.id)
      try {
        const defaultVol = asset.category === 'bgm' ? 0.3 : asset.category === 'ambience' ? 0.5 : 0.7
        const res = await bindProjectAudioAsset(projectName, asset.id, {
          action: alreadyBound ? 'detach-shot' : 'attach-shot',
          shotId: shot.id,
          shotNo: shot.no || shot.id,
          volume: defaultVol,
        })
        setAssets(res.assets || [])
        setEpisodeBgmMap(res.episodeBgmMap || {})
        onProjectShotsMutated?.()
        toast(
          alreadyBound
            ? `已从分镜 ${shot.no || shot.id} 解除挂载`
            : `已挂载「${asset.title}」到分镜 ${shot.no || shot.id}`,
        )
      } catch (e) {
        toast((e as Error).message || '挂载分镜卡失败')
      } finally {
        setBusyAssetId('')
      }
    },
    [projectName, onProjectShotsMutated, toast],
  )

  const handleDeleteAsset = useCallback(
    async (asset: ProjectAudioAsset) => {
      if (!projectName) return
      if (!window.confirm(`确定从项目音轨库删除「${asset.title}」？`)) return
      setBusyAssetId(asset.id)
      try {
        const res = await deleteProjectAudioAssetApi(projectName, asset.id)
        if (playingId === asset.id) setPlayingId('')
        setAssets(res.assets || [])
        setEpisodeBgmMap(res.episodeBgmMap || {})
        onAudioCountChange?.((res.assets || []).length)
        onProjectShotsMutated?.()
        toast('已删除音轨')
      } catch (e) {
        toast((e as Error).message || '删除音轨失败')
      } finally {
        setBusyAssetId('')
      }
    },
    [projectName, playingId, onAudioCountChange, onProjectShotsMutated, toast],
  )

  const handleSendToCanvas = useCallback(
    (asset: ProjectAudioAsset) => {
      onAddAssetCard?.({
        title: asset.title,
        kind: asset.category === 'bgm' || asset.category === 'song' ? 'music' : 'audio',
        url: asset.audioUrl,
      })
    },
    [onAddAssetCard],
  )

  const recentTracks = useMemo(() => {
    if (studioTab === 'sfx') {
      const sfxList = assets.filter((a) => a.category === 'ambience' || a.category === 'sfx')
      return sfxList.length > 0 ? sfxList : assets.slice(0, 10)
    }
    return assets.slice(0, 12)
  }, [assets, studioTab])

  const filteredLibrary = useMemo(() => {
    const q = libQuery.trim().toLowerCase()
    return assets.filter((a) => {
      if (libCategory !== 'all' && a.category !== libCategory) return false
      if (!q) return true
      return (
        a.title.toLowerCase().includes(q) ||
        a.prompt.toLowerCase().includes(q) ||
        (a.clipId || '').toLowerCase().includes(q) ||
        a.model.toLowerCase().includes(q)
      )
    })
  }, [assets, libCategory, libQuery])

  const isFlow = activeEngineMeta.engine === 'flowmusic'

  return (
    <div className="ms-shell" data-music-sfx-studio>
      {/* 40px 极简单行顶栏：3 Tab + 模型与实时积分 + 分集 BGM 状态 */}
      <header className="ms-topbar">
        <div className="ms-tabs" role="tablist">
          <button
            type="button"
            role="tab"
            aria-selected={studioTab === 'music'}
            className={`ms-tab ${studioTab === 'music' ? 'active' : ''}`}
            data-ms-tab="music"
            onClick={() => setStudioTab('music')}
          >
            剧情配乐
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={studioTab === 'sfx'}
            className={`ms-tab ${studioTab === 'sfx' ? 'active' : ''}`}
            data-ms-tab="sfx"
            onClick={() => setStudioTab('sfx')}
          >
            环境音与音效
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={studioTab === 'library'}
            className={`ms-tab ${studioTab === 'library' ? 'active' : ''}`}
            data-ms-tab="library"
            onClick={() => setStudioTab('library')}
          >
            我的音轨库
            <span className="ms-count">{counts.all}</span>
          </button>
        </div>

        <div className="ms-topbar-right">
          {studioTab === 'music' ? (
            <>
              <select
                className="ms-top-select"
                aria-label="选择生成模型"
                value={engineChoice}
                onChange={(e) => setEngineChoice(e.target.value as EngineChoice)}
              >
                {ENGINE_OPTIONS.map((opt) => (
                  <option key={opt.id} value={opt.id}>
                    {opt.label}
                  </option>
                ))}
              </select>
              <span className="ms-credit" data-ms-music-price>
                {musicEstimate.label}
              </span>
            </>
          ) : studioTab === 'sfx' ? (
            <span className="ms-credit" data-ms-sfx-price>
              {sfxEstimate.label}
            </span>
          ) : null}

          {episodeNumbers.length > 1 ? (
            <select
              className="ms-top-select"
              aria-label="当前绑定分集"
              value={activeEpisodeNo}
              onChange={(e) => setActiveEpisodeNo(Number(e.target.value) || 1)}
            >
              {episodeNumbers.map((ep) => (
                <option key={ep} value={ep}>
                  第 {ep} 集
                </option>
              ))}
            </select>
          ) : null}

          {currentEpisodeBgm ? (
            <span className="ms-bgm-tag" title={`第 ${activeEpisodeNo} 集 BGM：${currentEpisodeBgm.title}`}>
              <Volume2 size={12} />
              <span>{currentEpisodeBgm.title}</span>
            </span>
          ) : null}
        </div>
      </header>

      {/* Tab 1 & Tab 2：极简双栏工作区 */}
      {studioTab !== 'library' ? (
        <div className="ms-workspace">
          {studioTab === 'music' ? (
            <section className="ms-left" aria-label="剧情配乐创作">
              <textarea
                className="ms-prompt"
                rows={4}
                value={musicPrompt}
                onChange={(e) => setMusicPrompt(e.target.value)}
                placeholder="描述配乐情绪、乐器与节奏，如：赛博朋克雨夜悬疑纯音乐，低沉合成器贝斯铺底…"
              />

              <div className="ms-chip-row">
                {MOOD_PRESETS.map((m) => (
                  <button
                    key={m.label}
                    type="button"
                    className={`ms-chip ${selectedMoods.includes(m.label) ? 'active' : ''}`}
                    onClick={() => toggleMoodPreset(m.label, m.tags)}
                  >
                    {m.label}
                  </button>
                ))}
              </div>

              <div className="ms-fold">
                <button
                  type="button"
                  className="ms-fold-btn"
                  onClick={() => setMusicAdvOpen((v) => !v)}
                  aria-expanded={musicAdvOpen}
                >
                  <span>
                    更多参数 {!instrumental ? '· 带词' : ''}
                    {musicBpm ? ` · ${musicBpm}BPM` : ''}
                  </span>
                  {musicAdvOpen ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                </button>

                {musicAdvOpen ? (
                  <div className="ms-fold-body">
                    <div className="ms-inline-row">
                      <label className="ms-check-label">
                        <span>纯音乐模式</span>
                        <button
                          type="button"
                          role="switch"
                          aria-checked={instrumental}
                          aria-label="纯音乐模式开关"
                          className={`ms-switch ${instrumental ? 'on' : ''}`}
                          data-ms-instrumental-toggle
                          onClick={() => setInstrumental((v) => !v)}
                        >
                          <span className="ms-switch-thumb" />
                        </button>
                      </label>
                      <input
                        className="ms-input"
                        style={{ flex: 1 }}
                        value={musicTitle}
                        onChange={(e) => setMusicTitle(e.target.value)}
                        placeholder="音轨标题（可选）"
                      />
                    </div>

                    {!instrumental ? (
                      <div className="ms-lyrics-wrap" data-ms-lyrics-section>
                        <div className="ms-inline-row">
                          <input
                            className="ms-input"
                            style={{ flex: 1 }}
                            value={lyricsTheme}
                            onChange={(e) => setLyricsTheme(e.target.value)}
                            placeholder="一句话歌词主题（留空关联项目）"
                          />
                          <button
                            type="button"
                            className="ms-mini-btn"
                            disabled={lyricsRunning}
                            onClick={() => void handleGenerateLyrics()}
                            title={`消耗 ${lyricsEstimate.label}`}
                          >
                            <Sparkles size={12} />
                            {lyricsRunning ? '写词中…' : `AI 写词 · ${formatCreditNumber(lyricsEstimate.credits)}`}
                          </button>
                        </div>

                        {kbs.length > 0 ? (
                          <div className="ms-inline-row">
                            <select
                              className="ms-select"
                              style={{ flex: 1 }}
                              value={selectedKbId}
                              onChange={(e) => setSelectedKbId(e.target.value)}
                            >
                              <option value="">关联项目简介</option>
                              {kbs.map((kb) => (
                                <option key={kb.id} value={kb.id}>
                                  知识库：{kb.name}
                                </option>
                              ))}
                            </select>
                            {selectedKbId && kbDocs.length > 0 ? (
                              <select
                                className="ms-select"
                                style={{ flex: 1 }}
                                value={selectedDocLoc}
                                onChange={(e) => setSelectedDocLoc(e.target.value)}
                              >
                                <option value="">选择剧本文档</option>
                                {kbDocs.map((d) => (
                                  <option key={d.location} value={d.location}>
                                    {d.title}
                                  </option>
                                ))}
                              </select>
                            ) : null}
                          </div>
                        ) : null}

                        <textarea
                          className="ms-prompt ms-lyrics-area"
                          rows={4}
                          value={musicLyrics}
                          onChange={(e) => setMusicLyrics(e.target.value)}
                          placeholder={'[Verse]\n雨夜霓虹倒映着你的身影...\n[Chorus]\n穿过迷雾追寻真相...'}
                        />
                      </div>
                    ) : null}

                    <div className="ms-param-grid">
                      <label className="ms-param-item">
                        <span>BPM</span>
                        <input
                          type="number"
                          min={40}
                          max={240}
                          placeholder="118"
                          value={musicBpm}
                          onChange={(e) => setMusicBpm(e.target.value)}
                        />
                      </label>
                      <label className="ms-param-item">
                        <span>时长(≤{activeEngineMeta.maxSeconds}s)</span>
                        <input
                          type="number"
                          min={isFlow ? 1 : 10}
                          max={activeEngineMeta.maxSeconds}
                          placeholder="120"
                          value={musicLength}
                          onChange={(e) => setMusicLength(e.target.value)}
                        />
                      </label>
                      {isFlow ? (
                        <label className="ms-param-item">
                          <span>Seed</span>
                          <input
                            type="number"
                            min={0}
                            placeholder="随机"
                            value={musicSeed}
                            onChange={(e) => setMusicSeed(e.target.value)}
                          />
                        </label>
                      ) : !instrumental ? (
                        <label className="ms-param-item">
                          <span>声线</span>
                          <select value={vocalGender} onChange={(e) => setVocalGender(e.target.value)}>
                            <option value="">自动</option>
                            <option value="Female">女声</option>
                            <option value="Male">男声</option>
                          </select>
                        </label>
                      ) : (
                        <label className="ms-param-item">
                          <span>排除</span>
                          <input
                            type="text"
                            placeholder="vocals"
                            value={negativeTags}
                            onChange={(e) => setNegativeTags(e.target.value)}
                          />
                        </label>
                      )}
                    </div>
                  </div>
                ) : null}
              </div>

              {musicError ? <div className="ms-error">{musicError}</div> : null}

              <button
                type="button"
                className="ms-primary-btn"
                disabled={musicRunning || !projectName}
                onClick={() => void handleGenerateMusic()}
                data-ms-generate-music
              >
                <Wand2 size={14} />
                {musicRunning
                  ? '生成中…'
                  : `生成${instrumental ? '剧情配乐' : '主题曲'} · ${formatCreditNumber(musicEstimate.credits)} 积分`}
              </button>
            </section>
          ) : (
            <section className="ms-left" aria-label="环境音与音效创作">
              <div className="ms-sfx-switch" role="tablist">
                <button
                  type="button"
                  className={`ms-sfx-opt ${sfxCategory === 'ambience' ? 'active' : ''}`}
                  onClick={() => setSfxCategory('ambience')}
                >
                  环境底噪
                </button>
                <button
                  type="button"
                  className={`ms-sfx-opt ${sfxCategory === 'sfx' ? 'active' : ''}`}
                  onClick={() => setSfxCategory('sfx')}
                >
                  动作音效
                </button>
              </div>

              <textarea
                className="ms-prompt"
                rows={4}
                value={sfxPrompt}
                onChange={(e) => setSfxPrompt(e.target.value)}
                placeholder="描述声音细节、距离感与质感，或直接点选下方预设…"
              />

              <div className="ms-chip-row">
                {(sfxCategory === 'ambience' ? AMBIENCE_PRESETS : SFX_PRESETS).map((preset) => (
                  <button
                    key={preset.label}
                    type="button"
                    className={`ms-chip ${sfxPrompt === preset.prompt ? 'active' : ''}`}
                    onClick={() => {
                      setSfxTitle(preset.label)
                      setSfxPrompt(preset.prompt)
                    }}
                  >
                    {preset.label}
                  </button>
                ))}
              </div>

              <div className="ms-fold">
                <button
                  type="button"
                  className="ms-fold-btn"
                  onClick={() => setSfxAdvOpen((v) => !v)}
                  aria-expanded={sfxAdvOpen}
                >
                  <span>
                    更多参数 · {sfxDuration}s{sfxCategory === 'ambience' && sfxLoopHint ? ' · 循环' : ''}
                  </span>
                  {sfxAdvOpen ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                </button>

                {sfxAdvOpen ? (
                  <div className="ms-fold-body">
                    <div className="ms-inline-row">
                      <input
                        className="ms-input"
                        style={{ flex: 1 }}
                        value={sfxTitle}
                        onChange={(e) => setSfxTitle(e.target.value)}
                        placeholder="音效标题（可选）"
                      />
                      {sfxCategory === 'ambience' ? (
                        <label className="ms-check-label">
                          <span>循环铺底</span>
                          <button
                            type="button"
                            role="switch"
                            aria-checked={sfxLoopHint}
                            className={`ms-switch ${sfxLoopHint ? 'on' : ''}`}
                            onClick={() => setSfxLoopHint((v) => !v)}
                          >
                            <span className="ms-switch-thumb" />
                          </button>
                        </label>
                      ) : null}
                    </div>
                    <div className="ms-chip-row">
                      {SFX_DURATION_OPTIONS.map((sec) => (
                        <button
                          key={sec}
                          type="button"
                          className={`ms-chip ${sfxDuration === sec ? 'active' : ''}`}
                          onClick={() => setSfxDuration(sec)}
                        >
                          {sec}s
                        </button>
                      ))}
                    </div>
                  </div>
                ) : null}
              </div>

              {sfxError ? <div className="ms-error">{sfxError}</div> : null}

              <button
                type="button"
                className="ms-primary-btn"
                disabled={sfxRunning || !projectName}
                onClick={() => void handleGenerateSfx()}
                data-ms-generate-sfx
              >
                <AudioLines size={14} />
                {sfxRunning
                  ? '生成中…'
                  : `生成${sfxCategory === 'ambience' ? '环境底噪' : '动作音效'} · ${formatCreditNumber(sfxEstimate.credits)} 积分`}
              </button>
            </section>
          )}

          {/* 右栏：52px 超紧凑单行音轨条 */}
          <section className="ms-right" aria-label="最近音轨">
            {!projectName ? (
              <div className="ms-empty">
                <Music2 size={18} />
                <span>请先选择项目</span>
              </div>
            ) : loadingLib && assets.length === 0 ? (
              <div className="ms-empty">加载中…</div>
            ) : recentTracks.length === 0 ? (
              <div className="ms-empty">
                <AudioLines size={18} />
                <span>暂无音轨，在左侧输入提示词生成</span>
              </div>
            ) : (
              <div className="ms-row-list">
                {recentTracks.map((asset) => (
                  <CompactTrackRow
                    key={asset.id}
                    asset={asset}
                    activeEpisodeNo={activeEpisodeNo}
                    isEpisodeBgm={currentEpisodeBgm?.assetId === asset.id}
                    shots={shots}
                    isPlaying={playingId === asset.id}
                    onTogglePlay={handleTogglePlay}
                    onSetEpisodeBgm={(a, clr) => void handleSetEpisodeBgm(a, clr)}
                    onToggleShotBind={(a, s, b) => void handleToggleShotBind(a, s, b)}
                    onDelete={(a) => void handleDeleteAsset(a)}
                    onSendToCanvas={onAddAssetCard ? handleSendToCanvas : undefined}
                    busy={busyAssetId === asset.id}
                  />
                ))}
              </div>
            )}
          </section>
        </div>
      ) : (
        /* Tab 3：我的音轨库 */
        <section className="ms-library" aria-label="我的音轨库">
          <div className="ms-library-bar">
            <div className="ms-chip-row">
              {(
                [
                  ['all', `全部 ${counts.all}`],
                  ['bgm', `BGM ${counts.bgm}`],
                  ['song', `主题曲 ${counts.song}`],
                  ['ambience', `环境音 ${counts.ambience}`],
                  ['sfx', `SFX ${counts.sfx}`],
                ] as [ProjectAudioCategory | 'all', string][]
              ).map(([cat, label]) => (
                <button
                  key={cat}
                  type="button"
                  className={`ms-chip ${libCategory === cat ? 'active' : ''}`}
                  onClick={() => setLibCategory(cat)}
                >
                  {label}
                </button>
              ))}
            </div>
            <input
              type="search"
              className="ms-search"
              placeholder="搜索音轨…"
              value={libQuery}
              onChange={(e) => setLibQuery(e.target.value)}
            />
          </div>

          {!projectName ? (
            <div className="ms-empty">请先选择项目</div>
          ) : filteredLibrary.length === 0 ? (
            <div className="ms-empty">暂无匹配音轨</div>
          ) : (
            <div className="ms-row-list">
              {filteredLibrary.map((asset) => (
                <CompactTrackRow
                  key={asset.id}
                  asset={asset}
                  activeEpisodeNo={activeEpisodeNo}
                  isEpisodeBgm={currentEpisodeBgm?.assetId === asset.id}
                  shots={shots}
                  isPlaying={playingId === asset.id}
                  onTogglePlay={handleTogglePlay}
                  onSetEpisodeBgm={(a, clr) => void handleSetEpisodeBgm(a, clr)}
                  onToggleShotBind={(a, s, b) => void handleToggleShotBind(a, s, b)}
                  onDelete={(a) => void handleDeleteAsset(a)}
                  onSendToCanvas={onAddAssetCard ? handleSendToCanvas : undefined}
                  busy={busyAssetId === asset.id}
                />
              ))}
            </div>
          )}
        </section>
      )}
    </div>
  )
}
