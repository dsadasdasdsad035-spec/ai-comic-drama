import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { MoreHorizontal } from 'lucide-react'

type Props = {
  /** 每张图单价（来自设置页计价，默认 0.22） */
  perImage?: string
  /** 有 ARK key 才能批量出图 */
  canGen: boolean
  batch: { total: number; done: number } | null
  charsOn: boolean
  diagOn: boolean
  onAddImageAsset: () => void
  onAddAudioAsset: () => void
  onAddMusicAsset: () => void
  onAddSubtitleAsset: () => void
  onAddVideoShot: () => void
  onAddAsset?: () => void
  onGenAll: () => void
  onUnifyTransitions: () => void
  /** 导出本集字幕（按镜号顺序累加时间，输出一份完整 SRT） */
  onExportEpisodeSrt: () => void
  /** 本集可导出的字幕 cue 数；0 时按钮禁用 */
  episodeCaptionCount: number
  onFit: () => void
  /** 按分区与栅格重排画布（只改位置，可重复执行） */
  onTidy: () => void
  onToggleChars: () => void
  onToggleDiag: () => void
  /** 清空画布 = 删除当前集全部镜头（真删，需二次确认） */
  onClear: () => void
  /** 清空的范围提示；无项目或无镜头时给出原因 */
  clear: { available: boolean; episodeLabel: string; count: number; reason?: string }
  /** 收口自顶栏的低频操作（100% 保留原功能） */
  epNo?: number
  epTargetSeconds?: number
  onChangeEpisodeTarget?: (sec: number) => void
  onExportEpisode?: () => void
  canExportEpisode?: boolean
  onImportEpisode?: () => void
  canImportEpisode?: boolean
  onFixAnchors?: () => void
  missingAnchorCount?: number
  onInsertShotAfter?: () => void
  canInsertShotAfter?: boolean
}

/**
 * 画布右上角操作收进「···」极简下拉。
 * 批量任务在跑时，触发器上直接显示进度 —— 收进菜单也不能丢可见性。
 */
export default function BoardMenu({
  perImage = '0.45 积分',
  canGen,
  batch,
  charsOn,
  diagOn,
  onAddImageAsset,
  onAddAudioAsset,
  onAddMusicAsset,
  onAddSubtitleAsset,
  onAddVideoShot,
  onAddAsset,
  onGenAll,
  onUnifyTransitions,
  onExportEpisodeSrt,
  episodeCaptionCount,
  onFit,
  onTidy,
  onToggleChars,
  onToggleDiag,
  onClear,
  clear,
  epNo,
  epTargetSeconds,
  onChangeEpisodeTarget,
  onExportEpisode,
  canExportEpisode,
  onImportEpisode,
  canImportEpisode,
  onFixAnchors,
  missingAnchorCount = 0,
  onInsertShotAfter,
  canInsertShotAfter,
}: Props) {
  const [open, setOpen] = useState(false)
  const boxRef = useRef<HTMLDivElement | null>(null)
  const triggerRef = useRef<HTMLButtonElement | null>(null)
  const panelRef = useRef<HTMLDivElement | null>(null)
  const [panelPos, setPanelPos] = useState<{
    top: number
    left: number
    maxHeight: number
  } | null>(null)

  const updatePanelPos = useCallback(() => {
    const trigger = triggerRef.current
    if (!trigger) return
    const rect = trigger.getBoundingClientRect()
    const viewportW = window.innerWidth
    const viewportH = window.innerHeight
    const pad = 8
    const gap = 6
    const panelW = Math.min(panelRef.current?.offsetWidth || 246, viewportW - pad * 2)

    // 默认右对齐触发按钮，并钳制在视口左右安全边界内
    const left = Math.max(pad, Math.min(rect.right - panelW, viewportW - panelW - pad))

    const spaceBelow = viewportH - rect.bottom - gap - pad
    const spaceAbove = rect.top - gap - pad
    const openUp = spaceBelow < 220 && spaceAbove > spaceBelow
    const maxHeight = Math.max(160, Math.floor(openUp ? spaceAbove : spaceBelow))
    const panelH = Math.min(panelRef.current?.scrollHeight || maxHeight, maxHeight)
    const top = openUp
      ? Math.max(pad, rect.top - gap - panelH)
      : Math.min(rect.bottom + gap, viewportH - pad - 160)

    setPanelPos({ top, left, maxHeight })
  }, [])

  useLayoutEffect(() => {
    if (!open) {
      setPanelPos(null)
      return
    }
    updatePanelPos()
    const raf = window.requestAnimationFrame(updatePanelPos)
    const onViewportChange = () => updatePanelPos()
    window.addEventListener('resize', onViewportChange)
    window.addEventListener('scroll', onViewportChange, true)
    return () => {
      window.cancelAnimationFrame(raf)
      window.removeEventListener('resize', onViewportChange)
      window.removeEventListener('scroll', onViewportChange, true)
    }
  }, [open, updatePanelPos])

  useEffect(() => {
    if (!open) return
    const onDoc = (e: MouseEvent) => {
      const target = e.target as Node
      if (boxRef.current?.contains(target) || panelRef.current?.contains(target)) return
      setOpen(false)
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false)
    }
    document.addEventListener('mousedown', onDoc)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDoc)
      document.removeEventListener('keydown', onKey)
    }
  }, [open])

  const busy = Boolean(batch)
  const progText = batch ? `生成中 ${batch.done}/${batch.total}` : ''

  const act = (fn: () => void) => () => {
    fn()
    setOpen(false)
  }

  return (
    <div className="tm bm" ref={boxRef}>
      <button
        ref={triggerRef}
        type="button"
        className={`bm-more-btn ${busy ? 'on' : ''}`}
        onClick={() => setOpen((v) => !v)}
        title="画布更多操作（批量出图 / 导入导出 / 视图 / 整理 / 清理）"
        aria-label="画布更多操作"
        aria-expanded={open}
        data-board-menu-trigger
      >
        <MoreHorizontal size={15} aria-hidden="true" />
        {busy ? <span className="bm-prog">{progText}</span> : null}
      </button>

      {open &&
        createPortal(
          <div
            ref={panelRef}
            className="tm-panel bm-panel bm-panel--portal"
            style={
              panelPos
                ? {
                    top: `${panelPos.top}px`,
                    left: `${panelPos.left}px`,
                    maxHeight: `${panelPos.maxHeight}px`,
                  }
                : { visibility: 'hidden' }
            }
          >
          {typeof epTargetSeconds === 'number' && onChangeEpisodeTarget ? (
            <>
              <div className="bm-sec">分集设置</div>
              <div className="bm-target-row">
                <span>目标时长</span>
                <span className="bm-target-input-wrap">
                  <input
                    type="number"
                    min={10}
                    step={5}
                    key={`${epNo ?? 1}:${epTargetSeconds}`}
                    defaultValue={epTargetSeconds}
                    className="bm-target-input"
                    onBlur={(e) => onChangeEpisodeTarget(Number(e.target.value) || epTargetSeconds)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') (e.target as HTMLInputElement).blur()
                    }}
                    aria-label="当前集目标时长（秒）"
                  />
                  <span>秒</span>
                </span>
              </div>
            </>
          ) : null}

          <div className="bm-sec">生成与分镜</div>
          <button
            className="bm-item"
            onClick={act(onGenAll)}
            disabled={busy || !canGen}
            title={canGen ? `按顺序对已填提示词的图片素材卡出图（约 ${perImage}/张）` : '未配置可用生图渠道 Key'}
          >
            批量出图（素材卡）
            <span className="bm-hint">{batch ? `${batch.done}/${batch.total}` : `${perImage}/张`}</span>
          </button>
          {onFixAnchors ? (
            <button
              className="bm-item"
              onClick={act(onFixAnchors)}
              disabled={busy || missingAnchorCount === 0}
              title="把首帧提示词里无法展开的角色占位替换为外观锚点（只作用于当前集）"
            >
              补齐角色锚点
              <span className="bm-hint">{missingAnchorCount > 0 ? `缺 ${missingAnchorCount}` : '已齐全'}</span>
            </button>
          ) : null}
          {onInsertShotAfter ? (
            <button
              className="bm-item"
              onClick={act(onInsertShotAfter)}
              disabled={busy || !canInsertShotAfter}
              title="在所选镜头之后插入一个正式镜头"
            >
              在所选后插入镜头
              <span className="bm-hint">{canInsertShotAfter ? '插入' : '先选镜头'}</span>
            </button>
          ) : null}
          <button
            className="bm-item"
            onClick={act(onUnifyTransitions)}
            disabled={busy}
            title="只把效果模式的转场统一成叠化 0.5s；生成转场保持不变"
          >
            全片统一叠化
            <span className="bm-hint">0.5s · 跳过生成</span>
          </button>

          <div className="bm-sec">导入与导出</div>
          {onImportEpisode ? (
            <button
              className="bm-item"
              onClick={act(onImportEpisode)}
              disabled={busy || !canImportEpisode}
              title={canImportEpisode ? '上传或粘贴分镜表，确认后直接写入项目并出现在画布' : '先在顶栏选择项目'}
            >
              导入分镜表
              <span className="bm-hint">Markdown</span>
            </button>
          ) : null}
          {onExportEpisode ? (
            <button
              className="bm-item"
              onClick={act(onExportEpisode)}
              disabled={busy || !canExportEpisode}
              title={canExportEpisode ? '把当前集导出为分镜表 Markdown，可直接回灌导入入口' : '当前集没有镜头'}
            >
              导出分镜表
              <span className="bm-hint">Markdown</span>
            </button>
          ) : null}
          <button
            className="bm-item"
            onClick={act(onExportEpisodeSrt)}
            disabled={busy || episodeCaptionCount === 0}
            data-export-episode-srt
            title={
              episodeCaptionCount
                ? `按镜号顺序生成本集完整字幕，时间累加（${episodeCaptionCount} 条 cue）`
                : '本集还没有台词，没有可导出的字幕'
            }
          >
            导出本集字幕
            <span className="bm-hint">{episodeCaptionCount ? `${episodeCaptionCount} 条` : '无台词'}</span>
          </button>

          <div className="bm-sec">画布与视图</div>
          {onAddAsset ? (
            <button
              className="bm-item"
              onClick={act(onAddAsset)}
              title="添加素材卡：场景图 / 道具图 / 参考图 / 视频素材，连线到分镜卡即为参考"
            >
              添加参考素材卡<span className="bm-hint">+ 素材</span>
            </button>
          ) : null}
          <button className="bm-item" onClick={act(onAddImageAsset)}>
            新建图片素材卡<span className="bm-hint">Seedream</span>
          </button>
          <button className="bm-item" onClick={act(onAddAudioAsset)}>
            新建配音素材卡<span className="bm-hint">TTS / 旁白</span>
          </button>
          <button className="bm-item" onClick={act(onAddMusicAsset)}>
            新建音乐素材卡<span className="bm-hint">BGM / 歌曲</span>
          </button>
          <button className="bm-item" onClick={act(onAddSubtitleAsset)}>
            新建字幕素材卡<span className="bm-hint">cue · SRT</span>
          </button>
          <button className="bm-item" onClick={act(onAddVideoShot)}>
            新建出片镜<span className="bm-hint">Seedance</span>
          </button>
          <button className="bm-item" onClick={act(onFit)}>
            适配视图<span className="bm-hint">Fit</span>
          </button>
          <button
            className="bm-item"
            onClick={act(onTidy)}
            title="按分区与栅格重排全部卡片：分镜按镜号、素材向上生长、角色单行；只改位置，可重复执行"
          >
            整理画布<span className="bm-hint">Tidy</span>
          </button>
          <button className={`bm-item ${charsOn ? 'on' : ''}`} onClick={act(onToggleChars)}>
            角色上画布
            <span className="bm-hint">{charsOn ? '开' : '关'}</span>
          </button>
          <button className={`bm-item ${diagOn ? 'on' : ''}`} onClick={act(onToggleDiag)}>
            连续性诊断
            <span className="bm-hint">{diagOn ? '开' : '关'}</span>
          </button>

          <div className="bm-sec">危险</div>
          <button
            className="bm-item danger"
            onClick={act(onClear)}
            disabled={!clear.available}
            title={
              clear.available
                ? `删除 ${clear.episodeLabel} 在项目里的全部 ${clear.count} 镜，不可撤销；需要手打集号确认`
                : clear.reason || '当前集在项目里没有镜头'
            }
          >
            清空画布
            <span className="bm-hint">
              {clear.available ? `删本集 ${clear.count} 镜` : '无镜头'}
            </span>
          </button>
        </div>,
          document.body,
        )}
    </div>
  )
}
