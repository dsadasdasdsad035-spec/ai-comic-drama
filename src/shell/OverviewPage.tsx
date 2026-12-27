import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  ArrowRight,
  ArrowUpRight,
  BookOpen,
  Bot,
  Box,
  Clapperboard,
  FilePlus2,
  Film,
  GraduationCap,
  Image as ImageIcon,
  Layers,
  Library,
  Mic,
  Users,
  type LucideIcon,
} from 'lucide-react'
import { getKnowledgeBases, type ProjectShot, type ProjectSummary } from '../api'
import type { ViewId } from './nav'
import {
  academyChapterHash,
  academyHash,
  botsHash,
  knowledgeHash,
  navigate,
  primeMaterialTab,
  type MaterialTabId,
} from './route'
import './overviewPage.css'

export type OverviewPageProps = {
  project: ProjectSummary
  shots: ProjectShot[]
  episodes: Array<{ no: number; title?: string; targetSeconds?: number }>
  charactersCount: number
  /** 当前活跃分集号（供 Hero 主 CTA 直达最近活跃分集） */
  activeEpisode?: number
  onNavigate: (view: ViewId) => void
  onIntake: () => void
  /** 点集行或继续编辑：切到该集并打开画布 */
  onOpenEpisode?: (no: number) => void
  /** 跳全局路由（知识库 / Bots / 学院等） */
  onOpenGlobal?: (hash: string) => void
  /** 跳素材库指定 Tab（角色 / 音色 / 深度捕捉 / 场景三维等） */
  onOpenMaterialTab?: (tab: MaterialTabId) => void
}

type NextAction = {
  title: string
  detail: string
  label: string
  run: () => void
  secondaryLabel?: string
  secondaryRun?: () => void
}

type WorkflowStep = {
  num: string
  title: string
  desc: string
  entryLabel: string
  icon: LucideIcon
  status: 'done' | 'active' | 'warn' | 'idle'
  statusText: string
  run: () => void
}

type AcademyLink = {
  id: string
  tag: string
  title: string
  desc: string
  chipLabel: string
  hash: string
}

const ACADEMY_CATALOG: Record<string, AcademyLink> = {
  scriptKb: {
    id: 'scriptKb',
    tag: '推荐 · 第 5 章 5.4',
    title: '知识库托管剧本（MD 上传、动态修改与大模型检索）',
    desc: '把剧本大纲、人物小传与分集台本托管到知识库，驱动拆镜与改稿零幻觉。',
    chipLabel: '5.4 知识库剧本',
    hash: academyChapterHash('ch-05-scriptwriting', '5.4'),
  },
  visualConsistency: {
    id: 'visualConsistency',
    tag: '推荐 · 第 1 章',
    title: '视觉一致性：角色四视图、面部真实感微调与场景道具锁死',
    desc: '建立统一角色设定卡与外观锚点，避免跨镜变脸、换装与画风漂移。',
    chipLabel: '第 1 章 视觉一致性',
    hash: academyChapterHash('ch-01-visual-consistency'),
  },
  dialogueAudio: {
    id: 'dialogueAudio',
    tag: '推荐 · 第 2 章',
    title: '配音与字幕：角色音色母本绑定与时间轴对齐',
    desc: '掌握 5 秒黄金台词字数配比、情绪曲线与批量配音口型同步。',
    chipLabel: '第 2 章 配音字幕',
    hash: academyChapterHash('ch-02-dialogue-audio'),
  },
  videoPipeline: {
    id: 'videoPipeline',
    tag: '推荐 · 第 3 章',
    title: '视频生成流水线：首尾帧锁定与四槽位多模态出片',
    desc: '区分文生图、图生视频与多模态参考链路，兼顾画面稳定与积分成本。',
    chipLabel: '第 3 章 视频出片',
    hash: academyChapterHash('ch-03-video-pipeline'),
  },
  directorCamera: {
    id: 'directorCamera',
    tag: '推荐 · 第 4 章',
    title: '运镜与转场：景别阶梯、动势转场与成片节奏精修',
    desc: '把静帧升级为影视段落，打磨情绪节拍与高燃衔接转场。',
    chipLabel: '第 4 章 运镜转场',
    hash: academyChapterHash('ch-04-director-camera'),
  },
  botsOrchestration: {
    id: 'botsOrchestration',
    tag: '推荐 · 第 9 章',
    title: '多智能体协作（Bots）：@Bot 群聊流水线与自动化编排',
    desc: '在工坊群用 @Bot 分工写剧本、洗台词、跑预演并自动复检。',
    chipLabel: '第 9 章 Bots 协作',
    hash: academyChapterHash('ch-09-bots-orchestration'),
  },
}

function formatUpdatedAt(value?: string): string {
  if (!value) return '未保存'
  const d = new Date(value)
  if (Number.isNaN(d.getTime())) return '未保存'
  return `更新于 ${d.toLocaleString('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  })}`
}

/**
 * 项目概览页（4 层创作指挥台）：
 * 1. 顶部 Hero 指挥台（实时进度摘要 + 双色进度条 + 唯一主 CTA）
 * 2. 6 张可点击核心资产与进度指标卡
 * 3. 标准化 6 步漫剧制作工作流导航（3×2）
 * 4. 底部双栏：分集进度列表 + 智能「下一步」与学院实战速查卡
 */
export default function OverviewPage({
  project,
  shots,
  episodes,
  charactersCount,
  activeEpisode,
  onNavigate,
  onIntake,
  onOpenEpisode,
  onOpenGlobal,
  onOpenMaterialTab,
}: OverviewPageProps) {
  const [kbStats, setKbStats] = useState<{ docs: number; bases: number }>({
    docs: 0,
    bases: 0,
  })

  // 静默聚合知识库文档数：任何未配置/离线/错误场景均兜底 0，绝不阻断或报错
  useEffect(() => {
    let cancelled = false
    getKnowledgeBases()
      .then((bases) => {
        if (cancelled || !Array.isArray(bases)) return
        const healthy = bases.filter((b) => !b.broken)
        const docs = healthy.reduce((sum, b) => sum + (Number(b.docCount) || 0), 0)
        setKbStats({ docs, bases: healthy.length })
      })
      .catch(() => {
        if (!cancelled) setKbStats({ docs: 0, bases: 0 })
      })
    return () => {
      cancelled = true
    }
  }, [project.name])

  const openGlobal = useCallback(
    (hash: string) => {
      if (onOpenGlobal) {
        onOpenGlobal(hash)
      } else {
        navigate(hash)
      }
    },
    [onOpenGlobal],
  )

  const openMaterial = useCallback(
    (tab: MaterialTabId) => {
      if (onOpenMaterialTab) {
        onOpenMaterialTab(tab)
      } else {
        primeMaterialTab(tab)
        onNavigate('assets')
      }
    },
    [onOpenMaterialTab, onNavigate],
  )

  const stats = useMemo(() => {
    const eps = new Set<number>()
    let seconds = 0
    let keyframeDone = 0
    let videoDone = 0
    let audioConfigured = 0
    let motionRefConfigured = 0
    for (const s of shots) {
      eps.add(Number(s.episode) || 1)
      seconds += Number(s.seconds) || 0
      if (String(s.keyframe || '').trim()) keyframeDone += 1
      if (String(s.clip || '').trim()) videoDone += 1
      if (s.audio_ref?.url || s.voice_meta) audioConfigured += 1
      if (s.lexicon_ref_url) motionRefConfigured += 1
    }
    const totalShots = shots.length
    const keyframePct = totalShots > 0 ? Math.round((keyframeDone / totalShots) * 100) : 0
    const videoPct = totalShots > 0 ? Math.round((videoDone / totalShots) * 100) : 0
    return {
      episodes: Math.max(eps.size, episodes.length),
      shots: totalShots,
      seconds,
      keyframeDone,
      videoDone,
      keyframePct,
      videoPct,
      audioConfigured,
      motionRefConfigured,
    }
  }, [shots, episodes.length])

  const health = project.health
  const missingKeyframe = health
    ? health.missing_keyframe
    : Math.max(0, stats.shots - stats.keyframeDone)
  const missingAnchor = health ? health.missing_anchor : 0

  const perEpisode = useMemo(() => {
    const map = new Map<
      number,
      { shots: number; keyframeDone: number; videoDone: number; seconds: number }
    >()
    for (const s of shots) {
      const n = Number(s.episode) || 1
      const cur = map.get(n) ?? { shots: 0, keyframeDone: 0, videoDone: 0, seconds: 0 }
      cur.shots += 1
      if (String(s.keyframe || '').trim()) cur.keyframeDone += 1
      if (String(s.clip || '').trim()) cur.videoDone += 1
      cur.seconds += Number(s.seconds) || 0
      map.set(n, cur)
    }
    const declared = episodes.map((e) => Number(e.no) || 1)
    const all = [...new Set([...declared, ...map.keys()])].sort((a, b) => a - b)
    return all.map((no) => {
      const meta = episodes.find((e) => Number(e.no) === no)
      const agg = map.get(no) ?? { shots: 0, keyframeDone: 0, videoDone: 0, seconds: 0 }
      const kfPct = agg.shots > 0 ? Math.round((agg.keyframeDone / agg.shots) * 100) : 0
      const vidPct = agg.shots > 0 ? Math.round((agg.videoDone / agg.shots) * 100) : 0
      return {
        no,
        title: meta?.title || '',
        target: meta?.targetSeconds,
        shots: agg.shots,
        keyframeDone: agg.keyframeDone,
        videoDone: agg.videoDone,
        kfPct,
        vidPct,
      }
    })
  }, [shots, episodes])

  const continueEpisodeNo = useMemo(() => {
    if (perEpisode.length === 0) return null
    if (activeEpisode && perEpisode.some((e) => e.no === activeEpisode)) {
      return activeEpisode
    }
    const withShots = perEpisode.filter((e) => e.shots > 0)
    if (withShots.length > 0) return withShots[withShots.length - 1].no
    return perEpisode[0].no
  }, [perEpisode, activeEpisode])

  const openBoard = useCallback(() => {
    if (continueEpisodeNo !== null && onOpenEpisode) {
      onOpenEpisode(continueEpisodeNo)
    } else {
      onNavigate('board')
    }
  }, [continueEpisodeNo, onOpenEpisode, onNavigate])

  const workflowSteps: WorkflowStep[] = useMemo(
    () => [
      {
        num: '01',
        title: '剧本与知识库',
        desc: '上传 MD/PDF/Word/Excel 剧本至知识库，在线预览编辑、供大模型实时检索',
        entryLabel: '打开知识库',
        icon: Library,
        status: kbStats.docs > 0 ? 'done' : stats.shots === 0 ? 'active' : 'idle',
        statusText: kbStats.docs > 0 ? `${kbStats.docs} 篇已托管` : '待托管',
        run: () => openGlobal(knowledgeHash()),
      },
      {
        num: '02',
        title: '角色与视觉资产',
        desc: '生成角色四视图、面部真实感微调、场景全景图与道具三视图',
        entryLabel: '进入角色板',
        icon: Users,
        status:
          charactersCount > 0
            ? 'done'
            : stats.shots > 0
              ? 'warn'
              : 'idle',
        statusText: charactersCount > 0 ? `${charactersCount} 个角色` : '待建卡',
        run: () => openMaterial('character'),
      },
      {
        num: '03',
        title: '台词、配音与字幕',
        desc: '角色音色绑定、批量配音与字幕时间轴对齐',
        entryLabel: '打开音色库',
        icon: Mic,
        status: stats.audioConfigured > 0 ? 'done' : 'idle',
        statusText: stats.audioConfigured > 0 ? `${stats.audioConfigured} 镜已配音` : '按需配置',
        run: () => openMaterial('voices'),
      },
      {
        num: '04',
        title: '分镜画布与出片',
        desc: '文生图/图生视频/首尾帧锁定、转场与成片预览',
        entryLabel: '打开画布',
        icon: Clapperboard,
        status:
          stats.shots > 0 && stats.videoDone === stats.shots
            ? 'done'
            : stats.shots > 0
              ? 'active'
              : 'idle',
        statusText:
          stats.shots > 0 ? `成片 ${stats.videoPct}%` : '待拆镜',
        run: openBoard,
      },
      {
        num: '05',
        title: '深度捕捉与场景三维',
        desc: '动作参考视频提取、Blender 白模与 3D 导演台',
        entryLabel: '打开三维与深度',
        icon: Box,
        status: stats.motionRefConfigured > 0 ? 'done' : 'idle',
        statusText: stats.motionRefConfigured > 0 ? '已接入参考' : '进阶能力',
        run: () => openMaterial('depth'),
      },
      {
        num: '06',
        title: '多智能体协作（Bots）',
        desc: '群聊 @Bot 分工写剧本、拆镜与自动执行任务',
        entryLabel: '进入 Bots 工坊',
        icon: Bot,
        status: 'idle',
        statusText: '随时协作',
        run: () => openGlobal(botsHash()),
      },
    ],
    [kbStats.docs, stats, charactersCount, openGlobal, openMaterial, openBoard],
  )

  const nextAction: NextAction = useMemo(() => {
    if (stats.shots === 0) {
      if (kbStats.docs === 0) {
        return {
          title: '上传剧本或导入分镜表',
          detail: '项目还没有镜头与知识库文档。先上传剧本至知识库供大模型检索，或直接导入分镜表开拍。',
          label: '导入分镜表',
          run: onIntake,
          secondaryLabel: '去知识库上传',
          secondaryRun: () => openGlobal(knowledgeHash()),
        }
      }
      return {
        title: '导入分镜表或拆解镜头',
        detail: `知识库已托管 ${kbStats.docs} 篇文档，可直接导入分镜表，或前往 Bots 工坊基于知识库自动拆镜。`,
        label: '导入分镜表',
        run: onIntake,
        secondaryLabel: '去 Bots 拆镜',
        secondaryRun: () => openGlobal(botsHash()),
      }
    }
    if (charactersCount === 0) {
      return {
        title: '补齐角色与视觉资产',
        detail: '角色卡决定首帧提示词里的外观锚点与跨镜一致性，先去角色板完成建卡与面部微调。',
        label: '去角色板建卡',
        run: () => openMaterial('character'),
      }
    }
    if (missingKeyframe > 0) {
      return {
        title: `还有 ${missingKeyframe} 镜没有首帧`,
        detail: '在分镜画布按集批量出首帧，锁定构图与人物造型后再进入视频生成。',
        label: '去画布出首帧',
        run: openBoard,
      }
    }
    if (missingAnchor > 0) {
      return {
        title: `还有 ${missingAnchor} 镜的首帧提示词缺锚点`,
        detail: '画布工具条上的「补齐锚点」可以一次性修复当前集的角色外观描述。',
        label: '去画布补齐锚点',
        run: openBoard,
      }
    }
    if (stats.videoDone < stats.shots) {
      const remain = stats.shots - stats.videoDone
      return {
        title: `首帧已齐，还有 ${remain} 镜待出成片`,
        detail: '前往画布配置首尾帧锁定、运镜参考与原生音色，分集推进视频出片。',
        label: '去画布出片',
        run: openBoard,
      }
    }
    return {
      title: '画面与成片齐了，可以预览交付',
      detail: `全部 ${stats.shots} 镜已完成首帧与成片，前往画布审片或导出交付。`,
      label: '打开画布预览',
      run: openBoard,
    }
  }, [
    stats.shots,
    stats.videoDone,
    kbStats.docs,
    charactersCount,
    missingKeyframe,
    missingAnchor,
    onIntake,
    openGlobal,
    openMaterial,
    openBoard,
  ])

  const academyAdvice = useMemo(() => {
    let primary: AcademyLink
    if (stats.shots === 0) {
      primary = ACADEMY_CATALOG.scriptKb
    } else if (charactersCount === 0 || missingKeyframe > 0 || missingAnchor > 0) {
      primary = ACADEMY_CATALOG.visualConsistency
    } else if (stats.videoDone < stats.shots) {
      primary = ACADEMY_CATALOG.videoPipeline
    } else {
      primary = ACADEMY_CATALOG.directorCamera
    }

    const secondaryOrder: AcademyLink[] = [
      ACADEMY_CATALOG.visualConsistency,
      ACADEMY_CATALOG.videoPipeline,
      ACADEMY_CATALOG.scriptKb,
      ACADEMY_CATALOG.dialogueAudio,
      ACADEMY_CATALOG.botsOrchestration,
    ]
    const chips = secondaryOrder.filter((item) => item.id !== primary.id).slice(0, 4)
    return { primary, chips }
  }, [stats.shots, stats.videoDone, charactersCount, missingKeyframe, missingAnchor])

  const keyframeWarn = missingKeyframe > 0 || missingAnchor > 0
  const characterWarn = stats.shots > 0 && charactersCount === 0

  return (
    <div className="ov" data-ov-root>
      <div className="ov-shell">
        {/* Layer 1: 项目指挥台 Hero 区 */}
        <header className="ov-hero" data-ov-hero>
          <div className="ov-hero-main">
            <div className="ov-hero-top">
              <span className="ov-eyebrow">项目指挥台</span>
              <div className="ov-pills">
                <span className="ov-pill">{project.style || '未设定风格'}</span>
                <span className="ov-pill ov-pill--mono">{project.aspect || '16:9'}</span>
                <span className="ov-pill">{formatUpdatedAt(project.updated_at)}</span>
              </div>
            </div>

            <div className="ov-title">
              <h1>{project.title || project.name}</h1>
            </div>

            <p className="ov-hero-summary">
              共 <strong>{stats.episodes}</strong> 集 <strong>{stats.shots}</strong> 镜 · 首帧完成{' '}
              <strong>{stats.keyframePct}%</strong> · 成片完成 <strong>{stats.videoPct}%</strong>
            </p>

            <div className="ov-progress-wrap">
              <div
                className="ov-dual-bar"
                role="progressbar"
                aria-label="项目首帧与成片制作进度"
                aria-valuenow={stats.videoPct}
                aria-valuemin={0}
                aria-valuemax={100}
              >
                <div className="ov-dual-bar-kf" style={{ width: `${stats.keyframePct}%` }} />
                <div className="ov-dual-bar-vid" style={{ width: `${stats.videoPct}%` }} />
              </div>
              <div className="ov-progress-legend">
                <span className="ov-legend-item">
                  <span className="ov-legend-dot ov-legend-dot--kf" aria-hidden />
                  首帧 {stats.keyframeDone}/{stats.shots} ({stats.keyframePct}%)
                </span>
                <span className="ov-legend-item">
                  <span className="ov-legend-dot ov-legend-dot--vid" aria-hidden />
                  成片 {stats.videoDone}/{stats.shots} ({stats.videoPct}%)
                </span>
              </div>
            </div>
          </div>

          <div className="ov-hero-actions">
            <button
              type="button"
              className="ov-btn-secondary"
              data-ov-intake
              onClick={onIntake}
            >
              <FilePlus2 size={15} aria-hidden />
              导入 / 新建分镜
            </button>
            <button
              type="button"
              className="ov-btn-primary"
              data-ov-continue-board
              onClick={openBoard}
            >
              <Clapperboard size={15} aria-hidden />
              继续编辑分镜画布
              <ArrowRight size={14} aria-hidden />
            </button>
          </div>
        </header>

        {/* Layer 2: 6 张可点击核心资产与进度指标卡 */}
        <section aria-label="核心资产与进度指标">
          <div className="ov-kpi-grid">
            <button
              type="button"
              className="ov-stat ov-kpi"
              data-ov-kpi="episodes"
              onClick={openBoard}
            >
              <div className="ov-kpi-head">
                <span className="ov-kpi-label">
                  <Layers size={13} className="ov-kpi-icon" aria-hidden />
                  分集与镜头
                </span>
                <ArrowUpRight size={13} className="ov-kpi-arrow" aria-hidden />
              </div>
              <b className="ov-kpi-value">
                {stats.episodes} 集 · {stats.shots} 镜
              </b>
              <span className="ov-kpi-sub">总时长 {Math.round(stats.seconds)}s</span>
            </button>

            <button
              type="button"
              className={keyframeWarn ? 'ov-stat ov-kpi is-warn' : 'ov-stat ov-kpi'}
              data-ov-kpi="keyframes"
              onClick={openBoard}
            >
              <div className="ov-kpi-head">
                <span className="ov-kpi-label">
                  <ImageIcon size={13} className="ov-kpi-icon" aria-hidden />
                  首帧进度
                </span>
                <ArrowUpRight size={13} className="ov-kpi-arrow" aria-hidden />
              </div>
              <b className="ov-kpi-value">
                {stats.keyframeDone} / {stats.shots}
              </b>
              <span className="ov-kpi-sub">
                缺首帧 <span data-ov-missing-keyframe>{missingKeyframe}</span> · 缺锚点{' '}
                <span data-ov-missing-anchor>{missingAnchor}</span>
              </span>
            </button>

            <button
              type="button"
              className="ov-stat ov-kpi"
              data-ov-kpi="videos"
              onClick={openBoard}
            >
              <div className="ov-kpi-head">
                <span className="ov-kpi-label">
                  <Film size={13} className="ov-kpi-icon" aria-hidden />
                  成片视频
                </span>
                <ArrowUpRight size={13} className="ov-kpi-arrow" aria-hidden />
              </div>
              <b className="ov-kpi-value">
                {stats.videoDone} / {stats.shots}
              </b>
              <span className="ov-kpi-sub">成片完成度 {stats.videoPct}%</span>
            </button>

            <button
              type="button"
              className={characterWarn ? 'ov-stat ov-kpi is-warn' : 'ov-stat ov-kpi'}
              data-ov-kpi="characters"
              onClick={() => openMaterial('character')}
            >
              <div className="ov-kpi-head">
                <span className="ov-kpi-label">
                  <Users size={13} className="ov-kpi-icon" aria-hidden />
                  角色与资产
                </span>
                <ArrowUpRight size={13} className="ov-kpi-arrow" aria-hidden />
              </div>
              <b className="ov-kpi-value">{charactersCount} 个角色卡</b>
              <span className="ov-kpi-sub ov-kpi-sub--sans">支持面部真实感微调</span>
            </button>

            <button
              type="button"
              className="ov-stat ov-kpi"
              data-ov-kpi="knowledge"
              onClick={() => openGlobal(knowledgeHash())}
            >
              <div className="ov-kpi-head">
                <span className="ov-kpi-label">
                  <Library size={13} className="ov-kpi-icon" aria-hidden />
                  知识库剧本
                </span>
                <ArrowUpRight size={13} className="ov-kpi-arrow" aria-hidden />
              </div>
              <b className="ov-kpi-value">{kbStats.docs} 篇文档</b>
              <span className="ov-kpi-sub ov-kpi-sub--sans">
                {kbStats.bases > 0 ? `${kbStats.bases} 个知识库 · 实时检索` : '点击托管剧本与设定'}
              </span>
            </button>

            <button
              type="button"
              className="ov-stat ov-kpi"
              data-ov-kpi="bots"
              onClick={() => openGlobal(botsHash())}
            >
              <div className="ov-kpi-head">
                <span className="ov-kpi-label">
                  <Bot size={13} className="ov-kpi-icon" aria-hidden />
                  智能体协作
                </span>
                <ArrowUpRight size={13} className="ov-kpi-arrow" aria-hidden />
              </div>
              <b className="ov-kpi-value ov-kpi-value--text">Bots 工坊</b>
              <span className="ov-kpi-sub ov-kpi-sub--sans">Bots 群聊与任务编排</span>
            </button>
          </div>
        </section>

        {/* Layer 3: 标准化 6 步漫剧制作工作流导航（3×2） */}
        <section aria-labelledby="ov-wf-heading">
          <div className="ov-section-head">
            <h2 id="ov-wf-heading" className="ov-section-title">
              标准化漫剧制作工作流
            </h2>
            <p className="ov-section-hint">按 01–06 阶段推进，点击卡片直达对应工作台</p>
          </div>
          <div className="ov-wf-grid">
            {workflowSteps.map((step) => {
              const Icon = step.icon
              return (
                <button
                  key={step.num}
                  type="button"
                  className="ov-wf-card"
                  data-ov-step={step.num}
                  onClick={step.run}
                >
                  <div className="ov-wf-top">
                    <div className="ov-wf-step">
                      <span className="ov-wf-num">{step.num}</span>
                      <span className="ov-wf-status">
                        <span className={`ov-wf-dot is-${step.status}`} aria-hidden />
                        {step.statusText}
                      </span>
                    </div>
                    <Icon size={15} className="ov-wf-icon" aria-hidden />
                  </div>
                  <div className="ov-wf-body">
                    <h3 className="ov-wf-title">{step.title}</h3>
                    <p className="ov-wf-desc">{step.desc}</p>
                  </div>
                  <div className="ov-wf-foot">
                    <span className="ov-wf-entry">
                      {step.entryLabel}
                      <ArrowRight size={12} aria-hidden />
                    </span>
                  </div>
                </button>
              )
            })}
          </div>
        </section>

        {/* Layer 4: 底部双栏（分集进度列表 + 智能下一步 & 学院实战速查） */}
        <div className="ov-bottom">
          {/* 左栏：分集进度列表 */}
          <section className="ov-panel" aria-labelledby="ov-eps-title">
            <div className="ov-panel-head">
              <h3 id="ov-eps-title" className="ov-panel-title">
                分集进度
              </h3>
              <span className="ov-panel-badge">{perEpisode.length} 集</span>
            </div>

            {perEpisode.length === 0 ? (
              <div className="ov-eps-empty">
                <p className="ov-muted">
                  还没有分集。导入分镜表或前往知识库/Bots 拆解剧本后会自动生成分集列表。
                </p>
                <button type="button" className="ov-btn-secondary" onClick={onIntake}>
                  <FilePlus2 size={14} aria-hidden />
                  立即导入分镜表
                </button>
              </div>
            ) : (
              <ul className="ov-eps">
                {perEpisode.map((e) => (
                  <li key={e.no}>
                    <button
                      type="button"
                      className="ov-ep-open"
                      data-ov-ep={e.no}
                      onClick={() => (onOpenEpisode ? onOpenEpisode(e.no) : onNavigate('board'))}
                      title={`打开第 ${e.no} 集画布`}
                    >
                      <div className="ov-ep-row-top">
                        <span className="ov-ep-no">E{String(e.no).padStart(2, '0')}</span>
                        <span className="ov-ep-title">{e.title || '未命名'}</span>
                        <span className="ov-ep-count">
                          {e.shots} 镜{e.target ? ` · 目标 ${e.target}s` : ''}
                        </span>
                      </div>
                      <div className="ov-ep-row-progress">
                        <div className="ov-ep-mini-bar" aria-hidden>
                          <div className="ov-ep-mini-kf" style={{ width: `${e.kfPct}%` }} />
                          <div className="ov-ep-mini-vid" style={{ width: `${e.vidPct}%` }} />
                        </div>
                        <span className="ov-ep-mini-nums">
                          首帧 {e.keyframeDone}/{e.shots} · 成片 {e.videoDone}/{e.shots}
                        </span>
                      </div>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </section>

          {/* 右栏：智能「下一步」+ 学院实战速查卡 */}
          <div className="ov-side-stack">
            <section
              className={`ov-panel ov-next-card ${health?.empty ? 'is-empty' : ''}`}
              aria-labelledby="ov-next-title"
              data-ov-next
            >
              <div className="ov-next-copy">
                <span className="ov-eyebrow">智能下一步</span>
                <h2 id="ov-next-title">{nextAction.title}</h2>
                <p>{nextAction.detail}</p>
              </div>
              <div className="ov-next-actions">
                <button type="button" className="ov-next-cta" onClick={nextAction.run}>
                  {nextAction.label}
                  <ArrowRight size={14} aria-hidden />
                </button>
                {nextAction.secondaryLabel && nextAction.secondaryRun ? (
                  <button
                    type="button"
                    className="ov-link-btn"
                    onClick={nextAction.secondaryRun}
                  >
                    {nextAction.secondaryLabel}
                    <ArrowUpRight size={13} aria-hidden />
                  </button>
                ) : null}
              </div>
            </section>

            <section
              className="ov-panel ov-academy-card"
              aria-labelledby="ov-academy-title"
              data-ov-academy
            >
              <div className="ov-panel-head">
                <h3 id="ov-academy-title" className="ov-panel-title">
                  <GraduationCap size={15} aria-hidden />
                  学院实战速查
                </h3>
                <button
                  type="button"
                  className="ov-link-btn"
                  onClick={() => openGlobal(academyHash())}
                >
                  全部课程
                  <ArrowUpRight size={13} aria-hidden />
                </button>
              </div>

              <button
                type="button"
                className="ov-ac-primary"
                onClick={() => openGlobal(academyAdvice.primary.hash)}
              >
                <div className="ov-ac-primary-head">
                  <span className="ov-ac-tag">{academyAdvice.primary.tag}</span>
                  <ArrowUpRight size={14} className="ov-kpi-arrow" aria-hidden />
                </div>
                <p className="ov-ac-primary-title">{academyAdvice.primary.title}</p>
                <p className="ov-ac-primary-desc">{academyAdvice.primary.desc}</p>
              </button>

              <div className="ov-ac-chips" aria-label="快捷章节入口">
                {academyAdvice.chips.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    className="ov-ac-chip"
                    onClick={() => openGlobal(item.hash)}
                  >
                    <BookOpen size={11} aria-hidden />
                    {item.chipLabel}
                  </button>
                ))}
              </div>
            </section>
          </div>
        </div>
      </div>
    </div>
  )
}
