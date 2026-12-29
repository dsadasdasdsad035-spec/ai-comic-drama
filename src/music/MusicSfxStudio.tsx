import { useCallback, useEffect, useMemo, useState } from 'react'
import { AudioLines, ChevronDown, ChevronRight, Music2, Sparkles, Volume2, Wand2 } from 'lucide-react'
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
import WaveformAudioCard from './WaveformAudioCard'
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
  { id: 'suno-v6.1', label: 'Suno V6.1 · 剧情配乐与主题曲', engine: 'suno', version: 'v6.1', maxSeconds: 360 },
  { id: 'suno-v6', label: 'Suno V6 · 经典编曲', engine: 'suno', version: 'v6', maxSeconds: 360 },
  { id: 'flow-lyria-4', label: 'Flow Music · Lyria 4（支持 300s / BPM / Seed）', engine: 'flowmusic', version: 'lyria-4', maxSeconds: 300 },
  { id: 'flow-lyria-3.5', label: 'Flow Music · Lyria 3.5', engine: 'flowmusic', version: 'lyria-3.5', maxSeconds: 240 },
  { id: 'flow-lyria-3-pro', label: 'Flow Music · Lyria 3 Pro', engine: 'flowmusic', version: 'lyria-3-pro', maxSeconds: 240 },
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

  // 切换到带词演唱模式时按需读取知识库清单，供歌词生成关联剧本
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
    const tid = startTask('voice', `${label} (${activeEngineMeta.label.split(' ')[0]})`, {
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
        toast(clear ? `已取消第 ${activeEpisodeNo} 集 BGM` : `已将「${asset.title}」设为第 ${activeEpisodeNo} 集 BGM（音量 30%）`)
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
      return sfxList.length > 0 ? sfxList : assets.slice(0, 6)
    }
    return assets.slice(0, 8)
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
      {/* 顶部栏：3 个一体化分段 Tab + 当前分集 BGM 状态 + 黄金混音比例提示 */}
      <div className="ms-topbar">
        <div className="ms-topbar-left">
          <span className="ms-brand">
            <Music2 size={16} className="ms-brand-icon" />
            音乐与音效工坊
          </span>
          <div className="ms-seg-tabs" role="tablist">
            <button
              type="button"
              role="tab"
              aria-selected={studioTab === 'music'}
              className={`ms-seg-tab ${studioTab === 'music' ? 'active' : ''}`}
              data-ms-tab="music"
              onClick={() => setStudioTab('music')}
            >
              剧情配乐 & 主题曲
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={studioTab === 'sfx'}
              className={`ms-seg-tab ${studioTab === 'sfx' ? 'active' : ''}`}
              data-ms-tab="sfx"
              onClick={() => setStudioTab('sfx')}
            >
              环境音 & 动作音效 (SFX)
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={studioTab === 'library'}
              className={`ms-seg-tab ${studioTab === 'library' ? 'active' : ''}`}
              data-ms-tab="library"
              onClick={() => setStudioTab('library')}
            >
              我的音轨库
              <span className="ms-count-mono">{counts.all}</span>
            </button>
          </div>
        </div>

        <div className="ms-topbar-right">
          {episodeNumbers.length > 1 ? (
            <select
              className="ms-ep-select"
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
          <span
            className={`ms-bgm-pill ${currentEpisodeBgm ? '' : 'empty'}`}
            title={currentEpisodeBgm ? `第 ${activeEpisodeNo} 集当前 BGM：${currentEpisodeBgm.title}` : '点击任意音轨即可设为当前分集 BGM'}
          >
            <Volume2 size={13} />
            {currentEpisodeBgm
              ? `第 ${activeEpisodeNo} 集 BGM：${currentEpisodeBgm.title}`
              : `第 ${activeEpisodeNo} 集 BGM：未设定`}
          </span>
          <span className="ms-mix-tip" title="成片推荐黄金混音配比">
            推荐混音：<b>人声 100%</b> · SFX 70% · BGM 30%
          </span>
        </div>
      </div>

      {/* Tab 1 & Tab 2：左右 1 : 1.15 双栏创作台 */}
      {studioTab !== 'library' ? (
        <div className="ms-workspace">
          {studioTab === 'music' ? (
            <section className="ms-left-panel" aria-label="剧情配乐与主题曲参数面板">
              {/* 1. 模型与实时积分 */}
              <div className="ms-field">
                <div className="ms-field-head">
                  <span className="ms-field-label">生成引擎与模型</span>
                  <span className="ms-credit-badge" data-ms-music-price>
                    {musicEstimate.label}
                  </span>
                </div>
                <select
                  className="ms-select"
                  value={engineChoice}
                  onChange={(e) => setEngineChoice(e.target.value as EngineChoice)}
                >
                  {ENGINE_OPTIONS.map((opt) => (
                    <option key={opt.id} value={opt.id}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </div>

              {/* 2. 纯音乐开关（默认开启，关闭展开歌词与 AI 写词） */}
              <div className="ms-toggle-card">
                <div className="ms-toggle-copy">
                  <span className="ms-toggle-title">纯音乐模式 (Instrumental)</span>
                  <span className="ms-toggle-desc">默认开启无人声，避免与角色台词冲突</span>
                </div>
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
              </div>

              {/* 3. 带词演唱模式展开区 + AI 一键写词 */}
              {!instrumental ? (
                <div className="ms-lyrics-box" data-ms-lyrics-section>
                  <div className="ms-field-head">
                    <span className="ms-field-label">主题曲歌词（支持 [Verse] / [Chorus] / [Bridge]）</span>
                    <button
                      type="button"
                      className="ms-ai-lyrics-btn"
                      disabled={lyricsRunning}
                      onClick={() => void handleGenerateLyrics()}
                      title={`调用 Suno AI 歌词生成，消耗 ${lyricsEstimate.label}`}
                    >
                      <Sparkles size={12} />
                      {lyricsRunning
                        ? '写词中…'
                        : `AI 一键生成歌词 · ${formatCreditNumber(lyricsEstimate.credits)} 积分`}
                    </button>
                  </div>

                  <div className="ms-lyrics-assist-row">
                    <input
                      className="ms-input"
                      style={{ flex: 1, minWidth: 160, height: 32 }}
                      value={lyricsTheme}
                      onChange={(e) => setLyricsTheme(e.target.value)}
                      placeholder="一句话歌词主题（留空则自动关联当前项目剧情）"
                    />
                    {kbs.length > 0 ? (
                      <select
                        className="ms-select"
                        style={{ width: 148, height: 32 }}
                        value={selectedKbId}
                        onChange={(e) => setSelectedKbId(e.target.value)}
                        title="可选关联知识库剧本"
                      >
                        <option value="">关联项目简介</option>
                        {kbs.map((kb) => (
                          <option key={kb.id} value={kb.id}>
                            知识库：{kb.name}
                          </option>
                        ))}
                      </select>
                    ) : null}
                    {selectedKbId && kbDocs.length > 0 ? (
                      <select
                        className="ms-select"
                        style={{ width: 150, height: 32 }}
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

                  <textarea
                    className="ms-textarea"
                    rows={5}
                    value={musicLyrics}
                    onChange={(e) => setMusicLyrics(e.target.value)}
                    placeholder={'[Verse]\n雨夜霓虹倒映着你的身影...\n[Chorus]\n穿过迷雾追寻真相...'}
                  />
                </div>
              ) : null}

              {/* 4. 漫剧情绪与曲风快捷胶囊 */}
              <div className="ms-field">
                <div className="ms-field-head">
                  <span className="ms-field-label">漫剧情绪与曲风快捷胶囊</span>
                  {projectName ? <span className="ms-panel-sub">已关联《{projectName}》</span> : null}
                </div>
                <div className="ms-chips">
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
              </div>

              {/* 5. 标题与配乐提示词 */}
              <div className="ms-field">
                <span className="ms-field-label">音轨标题（可选）</span>
                <input
                  className="ms-input"
                  value={musicTitle}
                  onChange={(e) => setMusicTitle(e.target.value)}
                  placeholder={instrumental ? '如：雨夜潜行 · 悬疑垫底版' : '如：霓虹心跳（主题曲）'}
                />
              </div>

              <div className="ms-field">
                <span className="ms-field-label">配乐提示词 (Prompt / Style)</span>
                <textarea
                  className="ms-textarea"
                  rows={4}
                  value={musicPrompt}
                  onChange={(e) => setMusicPrompt(e.target.value)}
                  placeholder="描述乐器编配、情绪张力、适用镜头节奏（例：赛博朋克雨夜悬疑纯音乐，低沉合成器贝斯铺底，点缀清冷电钢琴）"
                />
              </div>

              {/* 6. 高级参数折叠区（BPM / 时长 / Seed / 声线 / 排除元素，默认折叠） */}
              <div className="ms-adv-fold">
                <button
                  type="button"
                  className="ms-adv-trigger"
                  onClick={() => setMusicAdvOpen((v) => !v)}
                  aria-expanded={musicAdvOpen}
                >
                  <span>高级参数（BPM / 时长 / {isFlow ? 'Seed' : !instrumental ? '声线' : '排除元素'}）</span>
                  {musicAdvOpen ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                </button>
                {musicAdvOpen ? (
                  <div className="ms-param-grid">
                    <div className="ms-param-cell">
                      <label htmlFor="ms-bpm-input">{isFlow ? '节拍 BPM (60-180)' : '节拍提示 BPM'}</label>
                      <input
                        id="ms-bpm-input"
                        type="number"
                        min={40}
                        max={240}
                        placeholder="如 118"
                        value={musicBpm}
                        onChange={(e) => setMusicBpm(e.target.value)}
                      />
                    </div>
                    <div className="ms-param-cell">
                      <label htmlFor="ms-dur-input">目标时长 (≤{activeEngineMeta.maxSeconds}s)</label>
                      <input
                        id="ms-dur-input"
                        type="number"
                        min={isFlow ? 1 : 10}
                        max={activeEngineMeta.maxSeconds}
                        placeholder="120"
                        value={musicLength}
                        onChange={(e) => setMusicLength(e.target.value)}
                      />
                    </div>
                    {isFlow ? (
                      <div className="ms-param-cell">
                        <label htmlFor="ms-seed-input">风格种子 (Seed)</label>
                        <input
                          id="ms-seed-input"
                          type="number"
                          min={0}
                          placeholder="随机"
                          value={musicSeed}
                          onChange={(e) => setMusicSeed(e.target.value)}
                        />
                      </div>
                    ) : !instrumental ? (
                      <div className="ms-param-cell">
                        <label htmlFor="ms-gender-select">人声性别</label>
                        <select
                          id="ms-gender-select"
                          value={vocalGender}
                          onChange={(e) => setVocalGender(e.target.value)}
                        >
                          <option value="">自动</option>
                          <option value="Female">女声 Female</option>
                          <option value="Male">男声 Male</option>
                        </select>
                      </div>
                    ) : (
                      <div className="ms-param-cell">
                        <label htmlFor="ms-neg-input">排除元素</label>
                        <input
                          id="ms-neg-input"
                          type="text"
                          placeholder="如 vocals, metal"
                          value={negativeTags}
                          onChange={(e) => setNegativeTags(e.target.value)}
                        />
                      </div>
                    )}
                  </div>
                ) : null}
              </div>

              {musicError ? <div className="ms-error-banner">{musicError}</div> : null}

              <button
                type="button"
                className="ms-primary-btn"
                disabled={musicRunning || !projectName}
                onClick={() => void handleGenerateMusic()}
                data-ms-generate-music
              >
                <Wand2 size={15} />
                {musicRunning
                  ? '作曲生成中，请稍候…'
                  : `生成${instrumental ? '剧情配乐' : '主题曲'} · 消耗 ${formatCreditNumber(musicEstimate.credits)} 积分`}
              </button>
            </section>
          ) : (
            <section className="ms-left-panel" aria-label="环境音与动作音效参数面板">
              {/* 1. 双类型切换 + Suno sounds 实时积分价 */}
              <div className="ms-field">
                <div className="ms-field-head">
                  <div className="ms-sfx-mode-bar" role="tablist">
                    <button
                      type="button"
                      className={`ms-sfx-mode-btn ${sfxCategory === 'ambience' ? 'active' : ''}`}
                      onClick={() => setSfxCategory('ambience')}
                    >
                      环境底噪 (Ambience)
                    </button>
                    <button
                      type="button"
                      className={`ms-sfx-mode-btn ${sfxCategory === 'sfx' ? 'active' : ''}`}
                      onClick={() => setSfxCategory('sfx')}
                    >
                      动作音效 (SFX)
                    </button>
                  </div>
                  <span className="ms-credit-badge" data-ms-sfx-price>
                    {sfxEstimate.label}
                  </span>
                </div>
              </div>

              {/* 2. 循环铺底开关（仅环境底噪） */}
              {sfxCategory === 'ambience' ? (
                <div className="ms-toggle-card">
                  <div className="ms-toggle-copy">
                    <span className="ms-toggle-title">适合循环铺底 (Seamless Loop)</span>
                    <span className="ms-toggle-desc">自动优化环境底噪首尾过渡，适合铺满整场戏</span>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={sfxLoopHint}
                    className={`ms-switch ${sfxLoopHint ? 'on' : ''}`}
                    onClick={() => setSfxLoopHint((v) => !v)}
                  >
                    <span className="ms-switch-thumb" />
                  </button>
                </div>
              ) : null}

              {/* 3. 漫剧高频场景预设胶囊 */}
              <div className="ms-field">
                <span className="ms-field-label">
                  {sfxCategory === 'ambience' ? '环境音高频预设（点击一键填入）' : '动作音效高频预设（点击一键填入）'}
                </span>
                <div className="ms-chips">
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
              </div>

              <div className="ms-field">
                <span className="ms-field-label">音效标题（可选）</span>
                <input
                  className="ms-input"
                  value={sfxTitle}
                  onChange={(e) => setSfxTitle(e.target.value)}
                  placeholder={sfxCategory === 'ambience' ? '如：雨夜霓虹街道底噪' : '如：金属拔刀出鞘'}
                />
              </div>

              <div className="ms-field">
                <span className="ms-field-label">音效场景描述 (Prompt)</span>
                <textarea
                  className="ms-textarea"
                  rows={4}
                  value={sfxPrompt}
                  onChange={(e) => setSfxPrompt(e.target.value)}
                  placeholder="描述声音细节、距离感与质感（Suno Sounds 引擎生成，失败全额退还积分）"
                />
              </div>

              {/* 4. 参考时长选择 */}
              <div className="ms-field">
                <div className="ms-field-head">
                  <span className="ms-field-label">参考时长档位</span>
                  <span className="ms-count-mono">{sfxDuration}s</span>
                </div>
                <div className="ms-chips">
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

              {sfxError ? <div className="ms-error-banner">{sfxError}</div> : null}

              <button
                type="button"
                className="ms-primary-btn"
                disabled={sfxRunning || !projectName}
                onClick={() => void handleGenerateSfx()}
                data-ms-generate-sfx
              >
                <AudioLines size={15} />
                {sfxRunning
                  ? '音效生成中，请稍候…'
                  : `生成${sfxCategory === 'ambience' ? '环境底噪' : '动作音效'} · 消耗 ${formatCreditNumber(sfxEstimate.credits)} 积分`}
              </button>
            </section>
          )}

          {/* 右栏：本轮生成 & 最近音轨波形试听区 */}
          <section className="ms-right-panel" aria-label="本轮生成与最近音轨试听区">
            <div className="ms-panel-head">
              <span className="ms-panel-title">本轮生成 & 最近音轨</span>
              <span className="ms-panel-sub">自动沉淀至项目音轨库 · 失败免扣</span>
            </div>

            {!projectName ? (
              <div className="ms-empty">
                <Music2 size={22} />
                <span>请先在顶部选择一个项目，生成的音轨将自动沉淀到项目音轨库</span>
              </div>
            ) : loadingLib && assets.length === 0 ? (
              <div className="ms-empty">正在加载项目音轨库…</div>
            ) : recentTracks.length === 0 ? (
              <div className="ms-empty">
                <AudioLines size={22} />
                <span>还没有生成音轨</span>
                <span className="ms-panel-sub">在左侧选择模型与漫剧情绪胶囊，一键生成 BGM、主题曲或音效</span>
              </div>
            ) : (
              <div className="ms-track-list">
                {recentTracks.map((asset) => (
                  <WaveformAudioCard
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
        /* Tab 3：我的音轨库全宽管理视图 */
        <section className="ms-library-panel" aria-label="我的音轨库">
          <div className="ms-library-toolbar">
            <div className="ms-chips">
              {(
                [
                  ['all', `全部 (${counts.all})`],
                  ['bgm', `BGM (${counts.bgm})`],
                  ['song', `主题曲 (${counts.song})`],
                  ['ambience', `环境音 (${counts.ambience})`],
                  ['sfx', `动作 SFX (${counts.sfx})`],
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
              className="ms-search-input"
              placeholder="搜索标题、提示词、模型或 clip_id…"
              value={libQuery}
              onChange={(e) => setLibQuery(e.target.value)}
            />
          </div>

          {!projectName ? (
            <div className="ms-empty">先选择项目以查看项目音轨库</div>
          ) : filteredLibrary.length === 0 ? (
            <div className="ms-empty">
              <span>当前筛选下暂无音轨</span>
              <span className="ms-panel-sub">切回「剧情配乐」或「环境音 & 动作音效」立即创作</span>
            </div>
          ) : (
            <div className="ms-track-list">
              {filteredLibrary.map((asset) => (
                <WaveformAudioCard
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
