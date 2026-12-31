import { useMemo } from 'react'
import { ArrowRight, Clapperboard, LayoutGrid, Play } from 'lucide-react'
import type { ProjectEpisode, ProjectShot } from '../api'
import { formatEpisodeLabel } from '../shotRows'
import { useVideoFirstFrame } from '../videoFirstFrame'
import { listBoardEpisodes } from './episodeCover'
import { BoardListToolbar } from '../BoardListToolbar'
import { BOARD_LIST_PAGE_SIZE, boardEpisodeMatch, useBoardListFilter } from '../boardListFilter'
import { downloadStoryboardZip, type RefIndex } from '../storyboardMarkdown'

type Props = {
  projectReady: boolean
  episodes: ProjectEpisode[]
  shots: ProjectShot[]
  onPick: (epNo: number) => void
  onOpenGrid?: (epNo: number) => void
  onOpenWhitebox?: (epNo: number) => void
  onOpenPreview?: (epNo: number) => void
  onAddEpisode: () => void
  addBusy?: boolean
  projectTitle?: string
  onNotice?: (msg: string) => void
  refIndex?: RefIndex
}

function EpisodeCardCover({ kind, src }: { kind: 'keyframe' | 'clip' | 'none'; src: string | null }) {
  const videoFrame = useVideoFirstFrame(kind === 'clip' ? src ?? undefined : undefined)
  if (kind === 'keyframe' && src) {
    return <img className="board-ep-cover-img" src={src} alt="" loading="lazy" decoding="async" />
  }
  if (kind === 'clip' && videoFrame) {
    return <img className="board-ep-cover-img" src={videoFrame} alt="" loading="lazy" decoding="async" />
  }
  if (kind === 'clip' && src) {
    return <video className="board-ep-cover-vid" src={src} preload="metadata" muted playsInline aria-hidden />
  }
  return (
    <div className="board-ep-cover-placeholder" aria-hidden>
      <span>缺首帧</span>
    </div>
  )
}

function EpisodeDirToolbar({
  onAddEpisode,
  addBusy,
  canExport,
  exportTitle,
  onExportAll,
}: Pick<Props, 'onAddEpisode' | 'addBusy'> & {
  canExport: boolean
  exportTitle: string
  onExportAll: () => void
}) {
  return (
    <div className="board-ep-toolbar">
      <div className="board-ep-toolgroup">
        <span className="board-ep-toollabel">分集</span>
        <button type="button" className="btn primary" data-board-add-ep disabled={addBusy} onClick={onAddEpisode}>
          {addBusy ? '添加中…' : '新建分集'}
        </button>
      </div>
      <div className="board-ep-toolgroup" aria-label="分镜">
        <span className="board-ep-toollabel">分镜</span>
        <button
          type="button"
          className="btn"
          data-board-export-all
          disabled={!canExport}
          title={exportTitle}
          onClick={onExportAll}
        >
          导出全部
        </button>
      </div>
    </div>
  )
}

type CardProps = {
  row: ReturnType<typeof listBoardEpisodes>[number]
  onPick: (epNo: number) => void
  onOpenGrid?: (epNo: number) => void
  onOpenWhitebox?: (epNo: number) => void
  onOpenPreview?: (epNo: number) => void
}

function BoardEpisodeCard({ row, onPick, onOpenGrid, onOpenWhitebox, onOpenPreview }: CardProps) {
  const displayTitle = row.title || '未命名'

  return (
    <article className="board-ep-card" data-board-ep-card={row.no}>
      <button
        type="button"
        className="board-ep-enter"
        data-board-ep={row.no}
        onClick={() => onPick(row.no)}
        aria-label={`${formatEpisodeLabel(row.no)} ${displayTitle}，进入分镜画布`}
      >
        <div className="board-ep-cover-wrap">
          <EpisodeCardCover kind={row.cover.kind} src={row.cover.src} />
          <span className="board-ep-cover-badge">{formatEpisodeLabel(row.no)}</span>
        </div>
        <div className="board-ep-body">
          <h2 className="board-ep-title">{displayTitle}</h2>
          <p className="board-ep-sub">
            {row.shotCount > 0 ? `${row.shotCount} 镜` : '尚无分镜'}
            {row.targetSeconds ? ` · 目标 ${row.targetSeconds}s` : ''}
          </p>
        </div>
      </button>

      <footer className="board-ep-foot">
        <button type="button" className="btn-mini primary board-ep-btn-board" onClick={() => onPick(row.no)}>
          <span>进入分镜画布</span>
          <ArrowRight size={14} aria-hidden="true" />
        </button>
        {(onOpenGrid || onOpenWhitebox || onOpenPreview) && (
          <div className="board-ep-foot-subactions">
            {onOpenGrid && (
              <button
                type="button"
                className="btn-mini board-ep-btn-sub"
                data-board-ep-grid={row.no}
                title={`打开 ${formatEpisodeLabel(row.no)} 多宫格出图与单格精修工作台`}
                onClick={() => onOpenGrid(row.no)}
              >
                <LayoutGrid size={13} aria-hidden="true" />
                <span>多宫格</span>
              </button>
            )}
            {onOpenWhitebox && (
              <button
                type="button"
                className="btn-mini board-ep-btn-sub"
                data-board-ep-whitebox={row.no}
                disabled={row.shotCount === 0}
                title={
                  row.shotCount === 0
                    ? '本集尚无分镜，无法进行白模预演'
                    : `打开 ${formatEpisodeLabel(row.no)} 整集白模动作预演`
                }
                onClick={() => onOpenWhitebox(row.no)}
              >
                <Clapperboard size={13} aria-hidden="true" />
                <span>白模预演</span>
              </button>
            )}
            {onOpenPreview && (
              <button
                type="button"
                className="btn-mini board-ep-btn-sub"
                data-board-ep-preview={row.no}
                disabled={row.shotCount === 0}
                title={
                  row.shotCount === 0
                    ? '本集尚无分镜，无法预览成片'
                    : `打开 ${formatEpisodeLabel(row.no)} 成片预览`
                }
                onClick={() => onOpenPreview(row.no)}
              >
                <Play size={13} aria-hidden="true" />
                <span>成片预览</span>
              </button>
            )}
          </div>
        )}
      </footer>
    </article>
  )
}

/**
 * 画布集目录：分集列表与分镜画布入口。
 */
export default function BoardEpisodeGrid({
  projectReady,
  episodes,
  shots,
  onPick,
  onOpenGrid,
  onOpenWhitebox,
  onOpenPreview,
  onAddEpisode,
  addBusy,
  projectTitle,
  onNotice,
  refIndex,
}: Props) {
  const rows = useMemo(() => listBoardEpisodes(episodes, shots), [episodes, shots])
  const list = useBoardListFilter(rows, boardEpisodeMatch)

  const canExport = projectReady && rows.length > 0
  const exportTitle = !projectReady
    ? '项目加载中'
    : rows.length === 0
      ? '还没有分集，没有可分镜表可导出'
      : `把 ${rows.length} 集各导出一份 Markdown，打包成 zip 下载`

  const handleExportAll = () => {
    const zip = downloadStoryboardZip({ projectName: projectTitle, episodes, shots, refIndex })
    onNotice?.(`已导出 ${zip.entries.length} 集：${zip.fileName}`)
  }

  const headCopy =
    rows.length === 0
      ? '新建分集后，即可进入画布拆镜。'
      : '封面取自本集第一条有画面的镜头，点击卡片进入分镜画布。'

  if (!projectReady) {
    return (
      <div className="board-ep-stage" data-board-phase="episodes">
        <p className="board-ep-empty">项目加载中…</p>
      </div>
    )
  }

  return (
    <div className="board-ep-stage" data-board-phase="episodes">
      <header className="board-ep-head">
        <div className="board-ep-head-row">
          <div className="board-ep-head-copy">
            <h1>分集工作台</h1>
            <p>{headCopy}</p>
          </div>
          <EpisodeDirToolbar
            onAddEpisode={onAddEpisode}
            addBusy={addBusy}
            canExport={canExport}
            exportTitle={exportTitle}
            onExportAll={handleExportAll}
          />
        </div>
      </header>

      {rows.length === 0 ? (
        <div className="board-ep-zero">
          <p className="board-ep-zero-lead">还没有任何一集</p>
          <div className="board-ep-zero-actions">
            <button type="button" className="btn primary" disabled={addBusy} onClick={onAddEpisode}>
              新建第一集
            </button>
          </div>
        </div>
      ) : (
        <>
          <BoardListToolbar
            query={list.query}
            onQueryChange={list.setQuery}
            placeholder="搜索集号、标题、镜数、目标时长…"
            ariaLabel="搜索分集"
            filteredCount={list.filteredCount}
            totalCount={list.totalCount}
            page={list.page}
            totalPages={list.totalPages}
            onPageChange={list.setPage}
            pageSize={BOARD_LIST_PAGE_SIZE}
          />
          <div className="board-ep-grid" role="list">
            {list.filteredCount === 0 ? (
              <p className="board-ep-empty">没有匹配的分集，换个关键词试试。</p>
            ) : null}
            {list.slice.map((row) => (
              <BoardEpisodeCard
                key={row.no}
                row={row}
                onPick={onPick}
                onOpenGrid={onOpenGrid}
                onOpenWhitebox={onOpenWhitebox}
                onOpenPreview={onOpenPreview}
              />
            ))}
          </div>
        </>
      )}
    </div>
  )
}