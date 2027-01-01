import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { MoreHorizontal } from 'lucide-react'
import './assetsBoardPolish.css'
import { BoardListToolbar } from './BoardListToolbar'
import { BOARD_LIST_PAGE_SIZE, characterListMatch, useBoardListFilter } from './boardListFilter'
import { generateImage, type AppSettings } from './api'
import { estimateImageCreditsFromSettings, type ImageResolution, type Pricing } from './pricing'
import { ImageResolutionSelect, readStoredImageResolution, writeStoredImageResolution } from './ImageResolutionSelect'
import { SkillSelect, SKILL_STORAGE_KEYS, readStoredSkillId, writeStoredSkillId } from './SkillSelect'
import { composeSkillPrompt } from './skills/api'
import type { CharacterSheet } from './characters'
import CharacterCard from './CharacterCard'
import { CapModelSelect, readStoredModelKey, writeStoredModelKey } from './ModelSelect'
import { IMAGE_CAPS } from './modelCaps'
import { endTask, startTask } from './tasks'
import WorkbenchBar from './WorkbenchBar'
import { FaceRefineModal, type FaceRefineApplyPayload } from './character/FaceRefineModal'

type FaceRefineHistoryEntry = {
  previousImage?: string
  previousCandidates?: string[]
  previousActiveIdx?: number
  previousLookCn: string
  previousLookEn: string
  appliedImage: string
  summaryTraits?: string
  appliedAt: number
}

const MAX_REFINE_HISTORY = 10

function resolveCharacterSourceImage(c: CharacterSheet, missing: Set<string>): string {
  if (c.image && !missing.has(c.image)) return c.image
  const usableRef = (c.referenceImages ?? []).find((url) => Boolean(url) && !missing.has(url))
  return usableRef || ''
}

function mergeTraitsIntoAppearance(
  c: CharacterSheet,
  summaryTraits: string,
): { lookCn: string; lookEn: string } {
  const clean = summaryTraits.trim()
  if (!clean) return { lookCn: c.lookCn, lookEn: c.lookEn }
  const hasCjk = /[\u4e00-\u9fff]/.test(clean)
  if (hasCjk) {
    if (c.lookCn.includes(clean)) return { lookCn: c.lookCn, lookEn: c.lookEn }
    const base = c.lookCn.trim().replace(/[。；;，,]+$/, '')
    return {
      lookCn: base ? `${base}；面部真实特征：${clean}` : clean,
      lookEn: c.lookEn,
    }
  }
  if (c.lookEn.includes(clean)) return { lookCn: c.lookCn, lookEn: c.lookEn }
  const baseEn = c.lookEn.trim().replace(/[,;]+$/, '')
  return {
    lookCn: c.lookCn,
    lookEn: baseEn ? `${baseEn}, ${clean}` : clean,
  }
}

export type CharacterBoardProps = {
  characters: CharacterSheet[]
  patch: (id: string, p: Partial<CharacterSheet>) => CharacterSheet[]
  selectedShot: { id: string; no: string } | null
  selectedShotBudget?: { used: number; max: number | null; expression: boolean; omitted: number } | null
  onInject: (charId: string) => void
  onAdd: () => void
  onDelete: (charId: string) => void
  onRename: (oldId: string, name: string) => void
  viewModel?: string
  onPickViewModel: (key: string) => void
  viewRes?: ImageResolution
  onChangeViewRes?: (v: ImageResolution) => void
  skillId?: string
  onChangeSkillId?: (skillId: string) => void
  skillModelKey?: string
  onChangeSkillModelKey?: (key: string) => void
  settings: AppSettings | null
  price?: Pricing
  projectName: string
  onPersist: (next: CharacterSheet[]) => void
  onPublishSheet: (charId: string) => void
  toast: (message: string) => void
  missing: Set<string>
  onImageMissing: (ref: string) => void
  charsOn: boolean
  onToggleChars: () => void
  /** 嵌入素材页：不重复顶栏，由 AssetBoard 的 WorkbenchBar 承载动作 */
  embedded?: boolean
}

export default function CharacterBoard({
  characters,
  patch,
  selectedShot,
  selectedShotBudget,
  onInject,
  onAdd,
  onDelete,
  onRename,
  viewModel,
  onPickViewModel,
  viewRes,
  onChangeViewRes,
  skillId,
  onChangeSkillId,
  skillModelKey,
  onChangeSkillModelKey,
  settings,
  projectName,
  onPersist,
  onPublishSheet,
  toast,
  missing,
  onImageMissing,
  charsOn,
  onToggleChars,
  price,
  embedded,
}: CharacterBoardProps) {
  const [localViewRes, setLocalViewRes] = useState<ImageResolution>(() =>
    readStoredImageResolution('storyboard-char-view-res', '1K'),
  )
  const effectiveViewRes: ImageResolution = viewRes ?? localViewRes
  const handleViewResChange = useCallback(
    (next: ImageResolution) => {
      if (onChangeViewRes) onChangeViewRes(next)
      else {
        setLocalViewRes(next)
        writeStoredImageResolution('storyboard-char-view-res', next)
      }
    },
    [onChangeViewRes],
  )
  const [localSkillId, setLocalSkillId] = useState<string>(() =>
    readStoredSkillId(SKILL_STORAGE_KEYS.character, ''),
  )
  const [localSkillModelKey, setLocalSkillModelKey] = useState<string>(() =>
    readStoredModelKey('storyboard-skill-text-model-character'),
  )
  const effectiveSkillModelKey = skillModelKey ?? localSkillModelKey
  const handleSkillModelChange = useCallback(
    (next: string) => {
      if (onChangeSkillModelKey) onChangeSkillModelKey(next)
      else {
        setLocalSkillModelKey(next)
        writeStoredModelKey('storyboard-skill-text-model-character', next)
      }
    },
    [onChangeSkillModelKey],
  )
  const effectiveSkillId = skillId ?? localSkillId
  const handleSkillChange = useCallback(
    (next: string) => {
      if (onChangeSkillId) onChangeSkillId(next)
      else {
        setLocalSkillId(next)
        writeStoredSkillId(SKILL_STORAGE_KEYS.character, next)
      }
    },
    [onChangeSkillId],
  )
  const [tipOpen, setTipOpen] = useState(true)
  const [refineCharId, setRefineCharId] = useState<string | null>(null)
  const [refineHistory, setRefineHistory] = useState<Record<string, FaceRefineHistoryEntry[]>>({})
  const [batchMenuOpen, setBatchMenuOpen] = useState(false)
  const [batchMenuPos, setBatchMenuPos] = useState<{ top: number; right: number; maxHeight: number } | null>(null)
  const batchMenuRef = useRef<HTMLDivElement>(null)
  const batchMenuPopRef = useRef<HTMLDivElement>(null)
  const list = useBoardListFilter(characters, characterListMatch)

  const updateBatchMenuPos = useCallback(() => {
    const anchor = batchMenuRef.current
    if (!anchor) return
    const rect = anchor.getBoundingClientRect()
    const margin = 8
    const gap = 4
    const menuWidth = batchMenuPopRef.current?.offsetWidth || 168
    const right = Math.max(margin, Math.min(window.innerWidth - rect.right, window.innerWidth - menuWidth - margin))
    const top = Math.max(margin, Math.min(rect.bottom + gap, window.innerHeight - margin - 80))
    const maxHeight = Math.max(120, window.innerHeight - top - margin)
    setBatchMenuPos({ top, right, maxHeight })
  }, [])

  useLayoutEffect(() => {
    if (!batchMenuOpen) {
      setBatchMenuPos(null)
      return
    }
    updateBatchMenuPos()
  }, [batchMenuOpen, updateBatchMenuPos])

  useEffect(() => {
    if (!batchMenuOpen) return
    const onDocDown = (e: MouseEvent) => {
      const target = e.target as Node
      if (
        batchMenuRef.current &&
        !batchMenuRef.current.contains(target) &&
        (!batchMenuPopRef.current || !batchMenuPopRef.current.contains(target))
      ) {
        setBatchMenuOpen(false)
      }
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation()
        setBatchMenuOpen(false)
      }
    }
    const onViewportChange = () => updateBatchMenuPos()
    document.addEventListener('mousedown', onDocDown, true)
    document.addEventListener('keydown', onKeyDown, true)
    window.addEventListener('resize', onViewportChange)
    window.addEventListener('scroll', onViewportChange, true)
    return () => {
      document.removeEventListener('mousedown', onDocDown, true)
      document.removeEventListener('keydown', onKeyDown, true)
      window.removeEventListener('resize', onViewportChange)
      window.removeEventListener('scroll', onViewportChange, true)
    }
  }, [batchMenuOpen, updateBatchMenuPos])

  const refineTarget = useMemo(
    () => (refineCharId ? characters.find((c) => c.id === refineCharId) ?? null : null),
    [characters, refineCharId],
  )
  const refineSourceUrl = useMemo(
    () => (refineTarget ? resolveCharacterSourceImage(refineTarget, missing) : ''),
    [refineTarget, missing],
  )

  const regenerateViewsFromNewFace = useCallback(
    async (c: CharacterSheet, newFaceUrl: string, lookEn: string, lookCn: string) => {
      if (!projectName) {
        toast('未选择项目，已应用新主图但跳过四视图重生成')
        return
      }
      const anchor = lookEn.trim() || lookCn.trim() || c.name
      patch(c.id, { state: 'running', error: undefined })
      const tid = startTask('image', `四视图重生成 ${c.name}`, {
        cost: estimateImageCreditsFromSettings(settings, 2, {
          modelKey: viewModel,
          cap: 'view',
          resolution: effectiveViewRes,
          fallbackPricing: price,
        }).credits,
      })
      try {
        let finalPrompt = anchor
        if (effectiveSkillId) {
          const composed = await composeSkillPrompt({
            skillId: effectiveSkillId,
            kind: 'character',
            prompt: anchor,
            appearance: lookCn.trim() || undefined,
            context: [c.name, c.role, c.age].filter(Boolean).join(' · ') || undefined,
            modelKey: effectiveSkillModelKey || undefined,
            referenceImageUrl: newFaceUrl || resolveCharacterSourceImage(c, missing) || undefined,
          })
          finalPrompt = composed.prompt
        }
        const extraRefs = (c.referenceImages ?? []).filter((u) => u && u !== newFaceUrl)
        const refImages = [newFaceUrl, ...extraRefs].slice(0, 4)
        const res = await generateImage({
          prompt: finalPrompt,
          ratio: '16:9',
          resolution: effectiveViewRes,
          n: 2,
          cap: 'view',
          modelKey: viewModel,
          project: projectName,
          refImage: newFaceUrl,
          refImages,
        })
        const urls = res.urls?.length ? res.urls : [res.url]
        const mergedCandidates = [...new Set([...urls, newFaceUrl])]
        const next = patch(c.id, {
          image: urls[0],
          candidates: mergedCandidates,
          activeIdx: 0,
          state: 'idle',
          error: undefined,
        })
        onPersist(next)
        endTask(tid)
        toast(`「${c.name}」已基于新脸重新生成角色视图`)
      } catch (e) {
        const msg = (e as Error).message || '重新生成视图失败'
        patch(c.id, { state: 'error', error: msg })
        endTask(tid, msg)
        toast(`「${c.name}」重新生成视图失败：${msg}`)
      }
    },
    [projectName, patch, price, viewModel, effectiveViewRes, effectiveSkillId, settings, onPersist, toast],
  )

  const handleApplyFaceRefine = useCallback(
    (payload: FaceRefineApplyPayload) => {
      if (!refineTarget) return
      const target = refineTarget

      // 仅在内存中保留撤回历史，不污染后端 schema
      const entry: FaceRefineHistoryEntry = {
        previousImage: target.image,
        previousCandidates: target.candidates ? [...target.candidates] : undefined,
        previousActiveIdx: target.activeIdx,
        previousLookCn: target.lookCn,
        previousLookEn: target.lookEn,
        appliedImage: payload.imageUrl,
        summaryTraits: payload.summaryTraits,
        appliedAt: Date.now(),
      }
      setRefineHistory((prev) => {
        const existing = prev[target.id] ?? []
        return {
          ...prev,
          [target.id]: [...existing.slice(-(MAX_REFINE_HISTORY - 1)), entry],
        }
      })

      const prevCandidates = [
        ...(target.image ? [target.image] : []),
        ...(target.candidates ?? []),
      ].filter((u, idx, arr) => Boolean(u) && u !== payload.imageUrl && arr.indexOf(u) === idx)

      const mergedLook =
        payload.writeBackTraits && payload.summaryTraits.trim()
          ? mergeTraitsIntoAppearance(target, payload.summaryTraits)
          : { lookCn: target.lookCn, lookEn: target.lookEn }

      const updatedFields: Partial<CharacterSheet> = {
        image: payload.imageUrl,
        candidates: [payload.imageUrl, ...prevCandidates],
        activeIdx: 0,
        lookCn: mergedLook.lookCn,
        lookEn: mergedLook.lookEn,
        state: 'idle',
        error: undefined,
      }

      const next = patch(target.id, updatedFields)
      onPersist(next)
      setRefineCharId(null)
      toast(
        payload.regenerateViews
          ? `已应用「${target.name}」面部微调，正在基于新脸重生成角色视图…`
          : `已应用「${target.name}」面部微调结果，可随时在角色卡一键撤回`,
      )

      if (payload.regenerateViews) {
        void regenerateViewsFromNewFace(
          target,
          payload.imageUrl,
          mergedLook.lookEn,
          mergedLook.lookCn,
        )
      }
    },
    [refineTarget, patch, onPersist, toast, regenerateViewsFromNewFace],
  )

  const handleUndoFaceRefine = useCallback(
    (c: CharacterSheet) => {
      const stack = refineHistory[c.id]
      if (!stack || stack.length === 0) return
      const last = stack[stack.length - 1]
      const next = patch(c.id, {
        image: last.previousImage,
        candidates: last.previousCandidates,
        activeIdx: last.previousActiveIdx,
        lookCn: last.previousLookCn,
        lookEn: last.previousLookEn,
        state: 'idle',
        error: undefined,
      })
      onPersist(next)
      setRefineHistory((prev) => {
        const rest = (prev[c.id] ?? []).slice(0, -1)
        if (rest.length === 0) {
          const clone = { ...prev }
          delete clone[c.id]
          return clone
        }
        return { ...prev, [c.id]: rest }
      })
      toast(`已撤回「${c.name}」的上次面部微调`)
    },
    [refineHistory, patch, onPersist, toast],
  )

  const scopeDetail = (
    <span className="board-hint">
      项目级 · {characters.length} 个角色 ·{' '}
      {selectedShot ? `当前镜头 ${selectedShot.no}` : '未选镜头（到画布选镜后可注入）'}
    </span>
  )

  const body = (
    <>
      {characters.length > 0 ? (
        <BoardListToolbar
          query={list.query}
          onQueryChange={list.setQuery}
          placeholder="搜索名称、角色、lookEn、关键词…"
          ariaLabel="搜索角色"
          filteredCount={list.filteredCount}
          totalCount={list.totalCount}
          page={list.page}
          totalPages={list.totalPages}
          onPageChange={list.setPage}
          pageSize={BOARD_LIST_PAGE_SIZE}
        />
      ) : null}

      <div className="ab-polish-grid">
        {characters.length > 0 && list.filteredCount === 0 ? (
          <div className="char-empty-board">没有匹配的角色，换个关键词试试。</div>
        ) : null}
        {list.slice.map((c) => {
          const sourceUrl = resolveCharacterSourceImage(c, missing)
          const canRefine = Boolean(sourceUrl) && c.state !== 'running'
          const historyStack = refineHistory[c.id] ?? []
          const refineDisabledTitle =
            c.state === 'running'
              ? '角色图像正在生成中，完成后可进行面部微调'
              : !sourceUrl
                ? '请先生成或上传角色主图或参考图后再进行面部微调'
                : '打开面部真实感微调（全局写实 / 局部涂抹重绘）'
          return (
            <CharacterCard
              key={c.id}
              c={c}
              patch={patch}
              canInject={Boolean(selectedShot)}
              onInject={() => onInject(c.id)}
              settings={settings}
              onDelete={() => onDelete(c.id)}
              onRename={(name) => onRename(c.id, name)}
              viewModel={viewModel}
              viewRes={effectiveViewRes}
              skillId={effectiveSkillId}
              skillModelKey={effectiveSkillModelKey}
              projectName={projectName}
              onPersist={onPersist}
              onPublishSheet={() => onPublishSheet(c.id)}
              selectedShot={selectedShot}
              selectedBudget={selectedShotBudget}
              missing={missing}
              onImageMissing={onImageMissing}
              price={price}
              onOpenFaceRefine={() => setRefineCharId(c.id)}
              canFaceRefine={canRefine}
              faceRefineTitle={refineDisabledTitle}
              faceRefineCount={historyStack.length}
              onUndoFaceRefine={() => handleUndoFaceRefine(c)}
            />
          )
        })}
        {characters.length === 0 && (
          <div className="char-empty-board">
            {tipOpen ? (
              <>
                <span>
                  还没有角色。三视图锁定外观，lookEn 会原样注入到每个镜头的提示词，保证多镜头长相一致。
                </span>
                <button className="btn-mini ghost" onClick={() => setTipOpen(false)}>
                  知道了
                </button>
              </>
            ) : (
              '还没有角色，点右上角「+ 新建角色」开始'
            )}
          </div>
        )}
      </div>

      {refineTarget && refineSourceUrl ? (
        <FaceRefineModal
          open
          character={refineTarget}
          projectId={projectName}
          sourceImageUrl={refineSourceUrl}
          settings={settings}
          onClose={() => setRefineCharId(null)}
          onApply={handleApplyFaceRefine}
        />
      ) : null}
    </>
  )

  if (embedded) {
    return <div className="board-character-embedded">{body}</div>
  }

  return (
    <div className="board ab-polish-board">
      <WorkbenchBar
        scope={<span className="wb-bar-title">角色</span>}
        scopeDetail={scopeDetail}
        settings={
          <>
            <CapModelSelect
              cap="view"
              caps={IMAGE_CAPS}
              label="三视图模型"
              settings={settings}
              value={viewModel}
              activeSpec={effectiveViewRes}
              onChange={onPickViewModel}
              className="wb-field"
            />
            <ImageResolutionSelect
              compact
              cap="view"
              settings={settings}
              modelKey={viewModel}
              value={effectiveViewRes}
              onChange={handleViewResChange}
              fallbackPricing={price}
              storageKey="storyboard-char-view-res"
            />
            <SkillSelect
              compact
              kind="character"
              value={effectiveSkillId}
              onChange={handleSkillChange}
              storageKey={SKILL_STORAGE_KEYS.character}
              className="wb-field"
            />
            {effectiveSkillId ? (
              <CapModelSelect
                cap="text"
                caps={['text', 'textPro']}
                label="技能改写模型"
                settings={settings}
                value={effectiveSkillModelKey}
                onChange={handleSkillModelChange}
                storageKey="storyboard-skill-text-model-character"
                className="wb-field"
              />
            ) : null}
          </>
        }
        actions={
          <>
            <button
              type="button"
              className="ab-btn-primary-sm"
              onClick={onAdd}
              title="新建一张角色卡"
            >
              + 新建角色
            </button>
            {characters.length > 0 && (
              <div className="ab-menu-wrap" ref={batchMenuRef}>
                <button
                  type="button"
                  className="ab-btn-icon-28"
                  aria-label="批量操作"
                  aria-expanded={batchMenuOpen}
                  title="批量操作"
                  onClick={() => setBatchMenuOpen((v) => !v)}
                >
                  <MoreHorizontal size={15} />
                </button>
                {batchMenuOpen && batchMenuPos && typeof document !== 'undefined'
                  ? createPortal(
                      <div
                        ref={batchMenuPopRef}
                        className="ab-menu-pop ab-menu-pop-portal"
                        role="menu"
                        style={{
                          position: 'fixed',
                          top: `${batchMenuPos.top}px`,
                          right: `${batchMenuPos.right}px`,
                          maxHeight: `${batchMenuPos.maxHeight}px`,
                          zIndex: 1200,
                        }}
                      >
                        <button
                          type="button"
                          className="ab-menu-item"
                          onClick={() => {
                            setBatchMenuOpen(false)
                            onToggleChars()
                          }}
                        >
                          <span>{charsOn ? '角色已在画布（点击切换）' : '全部上画布'}</span>
                        </button>
                      </div>,
                      document.body,
                    )
                  : null}
              </div>
            )}
          </>
        }
      />

      {body}
    </div>
  )
}
