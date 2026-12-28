import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  ArrowRight,
  Bot,
  FilePlus2,
  GraduationCap,
  Library,
  Play,
  Users,
} from 'lucide-react'
import { getKnowledgeBases, type ProjectShot, type ProjectSummary } from '../api'
import type { ViewId } from './nav'
import {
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
  /** 当前活跃分集号（供主 CTA 直达最近活跃分集） */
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

/**
 * 项目概览页（v2.0 极简三段式一屏布局，max-width: 860px）：
 * 1. 紧凑项目头 + 单行等宽数字摘要 + 4px 双色进度条 + 主次 CTA
 * 2. 核心分集扁平列表（点击直达对应分集画布）
 * 3. 底部单行 4 枚快捷入口胶囊（知识库 / 角色与素材 / Bots 协作 / 学院教程）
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
  const [kbDocs, setKbDocs] = useState<number>(0)

  // 静默聚合知识库文档数：未配置/离线/异常场景均兜底 0，绝不阻断渲染
  useEffect(() => {
    let cancelled = false
    getKnowledgeBases()
      .then((bases) => {
        if (cancelled || !Array.isArray(bases)) return
        const healthy = bases.filter((b) => !b.broken)
        const docs = healthy.reduce((sum, b) => sum + (Number(b.docCount) || 0), 0)
        setKbDocs(docs)
      })
      .catch(() => {
        if (!cancelled) setKbDocs(0)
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
    let keyframeDone = 0
    let videoDone = 0
    for (const s of shots) {
      eps.add(Number(s.episode) || 1)
      if (String(s.keyframe || '').trim()) keyframeDone += 1
      if (String(s.clip || '').trim()) videoDone += 1
    }
    const totalShots = shots.length
    const keyframePct = totalShots > 0 ? Math.round((keyframeDone / totalShots) * 100) : 0
    const videoPct = totalShots > 0 ? Math.round((videoDone / totalShots) * 100) : 0
    const overallPct =
      totalShots > 0 ? Math.round(((keyframeDone + videoDone) / (totalShots * 2)) * 100) : 0
    return {
      episodes: Math.max(eps.size, episodes.length),
      shots: totalShots,
      keyframeDone,
      videoDone,
      keyframePct,
      videoPct,
      overallPct,
    }
  }, [shots, episodes.length])

  const perEpisode = useMemo(() => {
    const map = new Map<number, { shots: number; keyframeDone: number; videoDone: number }>()
    for (const s of shots) {
      const n = Number(s.episode) || 1
      const cur = map.get(n) ?? { shots: 0, keyframeDone: 0, videoDone: 0 }
      cur.shots += 1
      if (String(s.keyframe || '').trim()) cur.keyframeDone += 1
      if (String(s.clip || '').trim()) cur.videoDone += 1
      map.set(n, cur)
    }
    const declared = episodes.map((e) => Number(e.no) || 1)
    const all = [...new Set([...declared, ...map.keys()])].sort((a, b) => a - b)
    return all.map((no) => {
      const meta = episodes.find((e) => Number(e.no) === no)
      const agg = map.get(no) ?? { shots: 0, keyframeDone: 0, videoDone: 0 }
      const kfPct = agg.shots > 0 ? Math.round((agg.keyframeDone / agg.shots) * 100) : 0
      const vidPct = agg.shots > 0 ? Math.round((agg.videoDone / agg.shots) * 100) : 0
      const pct =
        agg.shots > 0 ? Math.round(((agg.keyframeDone + agg.videoDone) / (agg.shots * 2)) * 100) : 0
      return {
        no,
        title: meta?.title || '',
        shots: agg.shots,
        keyframeDone: agg.keyframeDone,
        videoDone: agg.videoDone,
        kfPct,
        vidPct,
        pct,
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

  const primaryCtaLabel =
    continueEpisodeNo !== null ? `进入第 ${continueEpisodeNo} 集画布` : '进入分镜画布'

  return (
    <div className="ov" data-ov-root>
      <div className="ov-shell">
        {/* 第 1 段：紧凑项目头（无卡片框，通透呈现） */}
        <header className="ov-hero" data-ov-hero>
          <div className="ov-hero-head">
            <div className="ov-title">
              <h1>{project.title || project.name}</h1>
            </div>
            <div className="ov-hero-actions">
              <button
                type="button"
                className="ov-btn-secondary"
                data-ov-intake
                onClick={onIntake}
              >
                <FilePlus2 size={14} aria-hidden />
                导入剧本
              </button>
              <button
                type="button"
                className="ov-btn-primary"
                data-ov-continue-board
                onClick={openBoard}
              >
                <Play size={12} fill="currentColor" aria-hidden />
                {primaryCtaLabel}
              </button>
            </div>
          </div>

          <p className="ov-hero-summary" data-ov-summary>
            {stats.episodes} 集 · {stats.shots} 镜 · 出图 {stats.keyframeDone}/{stats.shots} · 视频{' '}
            {stats.videoDone}/{stats.shots}
            {stats.shots > 0 ? ` (${stats.videoPct}%)` : ''}
          </p>

          <div
            className="ov-dual-bar"
            role="progressbar"
            aria-label="项目出图与视频制作进度"
            aria-valuenow={stats.overallPct}
            aria-valuemin={0}
            aria-valuemax={100}
          >
            <div className="ov-dual-bar-kf" style={{ width: `${stats.keyframePct}%` }} />
            <div className="ov-dual-bar-vid" style={{ width: `${stats.videoPct}%` }} />
          </div>
        </header>

        {/* 第 2 段：分集列表（绝对视觉重心） */}
        <section className="ov-section" aria-labelledby="ov-eps-title" data-ov-episodes>
          <div className="ov-section-head">
            <h2 id="ov-eps-title" className="ov-section-title">
              分集列表
            </h2>
            <span className="ov-section-count">{perEpisode.length}</span>
          </div>

          <div className="ov-eps-box">
            {perEpisode.length === 0 ? (
              <div className="ov-eps-empty">
                <p className="ov-muted">还没有分集，导入剧本即可自动拆镜</p>
                <button type="button" className="ov-btn-secondary" onClick={onIntake}>
                  <FilePlus2 size={14} aria-hidden />
                  导入剧本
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
                      title={`打开第 ${e.no} 集画布 · 出图 ${e.keyframeDone}/${e.shots} · 视频 ${e.videoDone}/${e.shots}`}
                    >
                      <div className="ov-ep-left">
                        <span className="ov-ep-no">EP {String(e.no).padStart(2, '0')}</span>
                        <span className="ov-ep-title">{e.title || '未命名'}</span>
                      </div>
                      <div className="ov-ep-right">
                        <span className="ov-ep-count">{e.shots} 镜</span>
                        <div className="ov-ep-mini-bar" aria-hidden>
                          <div className="ov-ep-mini-kf" style={{ width: `${e.kfPct}%` }} />
                          <div className="ov-ep-mini-vid" style={{ width: `${e.vidPct}%` }} />
                        </div>
                        <span className="ov-ep-pct">{e.pct}%</span>
                        <ArrowRight size={13} className="ov-ep-arrow" aria-hidden />
                      </div>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </section>

        {/* 第 3 段：极简单行快捷入口 */}
        <section className="ov-section" aria-labelledby="ov-quick-title" data-ov-quick-entries>
          <div className="ov-section-head">
            <h2 id="ov-quick-title" className="ov-section-title">
              常用入口
            </h2>
          </div>

          <div className="ov-quick-row">
            <button
              type="button"
              className="ov-quick-pill"
              data-ov-quick="knowledge"
              onClick={() => openGlobal(knowledgeHash())}
            >
              <Library size={14} className="ov-quick-icon" aria-hidden />
              <span>知识库</span>
              <span className="ov-quick-sep" aria-hidden>
                ·
              </span>
              <span className="ov-quick-count">{kbDocs}</span>
            </button>

            <button
              type="button"
              className="ov-quick-pill"
              data-ov-quick="characters"
              onClick={() => openMaterial('character')}
            >
              <Users size={14} className="ov-quick-icon" aria-hidden />
              <span>角色与素材</span>
              <span className="ov-quick-sep" aria-hidden>
                ·
              </span>
              <span className="ov-quick-count">{charactersCount}</span>
            </button>

            <button
              type="button"
              className="ov-quick-pill"
              data-ov-quick="bots"
              onClick={() => openGlobal(botsHash())}
            >
              <Bot size={14} className="ov-quick-icon" aria-hidden />
              <span>Bots 协作</span>
            </button>

            <button
              type="button"
              className="ov-quick-pill"
              data-ov-quick="academy"
              onClick={() => openGlobal(academyHash())}
            >
              <GraduationCap size={14} className="ov-quick-icon" aria-hidden />
              <span>学院教程</span>
            </button>
          </div>
        </section>
      </div>
    </div>
  )
}
