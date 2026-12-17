import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { FolderOpen, RefreshCw, Trash2, X } from 'lucide-react'
import {
  clearBotArtifactsApi,
  deleteBotArtifactApi,
  getBotArtifactApi,
  listBotArtifactsApi,
  openBotArtifactFolderApi,
} from './botP2Api'
import type { BotArtifact } from './botP2Types'
import { formatFileSize, InlineArtifactCard, resolveArtifactMeta } from './InlineArtifactCard'
import './botP2.css'

export interface ArtifactDrawerProps {
  open: boolean
  onClose: () => void
  itemId?: number | null
  sessionId?: string
  groupId?: string
  /** 可选：打开抽屉时自动定位并预览的 Artifact ID */
  initialArtifactId?: string | null
  /** 可选：由外部直接传入列表时优先使用，否则自动拉取后端 */
  artifacts?: BotArtifact[]
  /** 可选：删除或清空 Artifact 后的回调，用于同步外部计数 */
  onArtifactsChanged?: () => void
}

type ConfirmState =
  | { mode: 'clear' }
  | { mode: 'delete'; artifact: BotArtifact }
  | null

type FilterKind = 'all' | 'html' | 'markdown' | 'json_table' | 'chart'

const FILTER_TABS: Array<{ id: FilterKind; label: string }> = [
  { id: 'all', label: '全部' },
  { id: 'html', label: 'HTML' },
  { id: 'markdown', label: 'Markdown' },
  { id: 'json_table', label: '表格' },
  { id: 'chart', label: '图表' },
]

const KIND_BADGE: Record<string, string> = {
  html: 'HTML',
  markdown: 'MD',
  json_table: 'TABLE',
  chart: 'CHART',
  json: 'JSON',
  text: 'TEXT',
}

function formatTime(iso?: string): string {
  if (!iso) return '—'
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return iso
  const mm = String(d.getMonth() + 1).padStart(2, '0')
  const dd = String(d.getDate()).padStart(2, '0')
  const hh = String(d.getHours()).padStart(2, '0')
  const mi = String(d.getMinutes()).padStart(2, '0')
  return `${mm}-${dd} ${hh}:${mi}`
}

function formatSource(art: BotArtifact): string {
  if (art.sourceLabel) return art.sourceLabel
  if (art.itemId != null) return `Item #${art.itemId}`
  if (art.groupId) return `群聊 ${art.groupId}`
  if (art.botId) return `Bot · ${art.botId}`
  if (art.createdBy && art.createdBy !== 'system') return `来源 · ${art.createdBy}`
  if (art.sessionId) return `会话 ${art.sessionId.slice(0, 8)}`
  return '工作区'
}

export const ArtifactDrawer: React.FC<ArtifactDrawerProps> = ({
  open,
  onClose,
  itemId,
  sessionId,
  groupId,
  initialArtifactId,
  artifacts: externalArtifacts,
  onArtifactsChanged,
}) => {
  const [items, setItems] = useState<BotArtifact[]>(externalArtifacts || [])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [filterKind, setFilterKind] = useState<FilterKind>('all')
  const [keyword, setKeyword] = useState('')
  const [selected, setSelected] = useState<BotArtifact | null>(null)
  const [selectedVersion, setSelectedVersion] = useState<number | null>(null)
  const [loadingDetail, setLoadingDetail] = useState(false)
  const [openingRootFolder, setOpeningRootFolder] = useState(false)
  const [clearing, setClearing] = useState(false)
  const [deletingId, setDeletingId] = useState<string | null>(null)
  const [confirmState, setConfirmState] = useState<ConfirmState>(null)
  const [drawerNotice, setDrawerNotice] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null)
  const noticeTimerRef = useRef<number | null>(null)
  const appliedInitialIdRef = useRef<string | null>(null)
  const selectReqIdRef = useRef(0)
  const selectedIdRef = useRef<string | null>(null)
  selectedIdRef.current = selected?.id ?? null
  const filterStateRef = useRef({ filterKind, keyword })
  filterStateRef.current = { filterKind, keyword }

  const showDrawerNotice = useCallback((kind: 'ok' | 'err', text: string) => {
    setDrawerNotice({ kind, text })
    if (noticeTimerRef.current) window.clearTimeout(noticeTimerRef.current)
    noticeTimerRef.current = window.setTimeout(() => setDrawerNotice(null), 2800)
  }, [])

  useEffect(() => {
    return () => {
      if (noticeTimerRef.current) window.clearTimeout(noticeTimerRef.current)
    }
  }, [])

  const handleOpenRootFolder = useCallback(async () => {
    if (openingRootFolder) return
    setOpeningRootFolder(true)
    try {
      const res = await openBotArtifactFolderApi()
      showDrawerNotice('ok', res.message || '已打开交付物文件夹')
    } catch (err) {
      showDrawerNotice('err', err instanceof Error ? err.message : '打开交付物文件夹失败')
    } finally {
      setOpeningRootFolder(false)
    }
  }, [openingRootFolder, showDrawerNotice])

  const handleSelectArtifact = useCallback(
    async (art: BotArtifact) => {
      const reqId = ++selectReqIdRef.current
      setSelected(art)
      setSelectedVersion(art.version ?? 1)
      if (!art.content && !externalArtifacts) {
        setLoadingDetail(true)
        try {
          const full = await getBotArtifactApi(art.id)
          if (selectReqIdRef.current !== reqId) return
          setSelected(full)
          setSelectedVersion(full.version ?? 1)
          setItems((prev) => prev.map((item) => (item.id === full.id ? { ...item, ...full } : item)))
        } catch {
          // 保留已有摘要
        } finally {
          if (selectReqIdRef.current === reqId) {
            setLoadingDetail(false)
          }
        }
      } else {
        setLoadingDetail(false)
      }
    },
    [externalArtifacts],
  )

  const loadList = useCallback(async (): Promise<BotArtifact[]> => {
    if (externalArtifacts) {
      setItems(externalArtifacts)
      return externalArtifacts
    }
    setLoading(true)
    setError(null)
    try {
      const list = await listBotArtifactsApi({
        itemId: itemId ?? undefined,
        sessionId,
        groupId,
        includeContent: true,
        limit: 100,
      })
      setItems(list)
      return list
    } catch (err) {
      setError(err instanceof Error ? err.message : '加载 Artifact 列表失败')
      return []
    } finally {
      setLoading(false)
    }
  }, [externalArtifacts, itemId, sessionId, groupId])

  useEffect(() => {
    if (!open) {
      appliedInitialIdRef.current = null
      return
    }
    let cancelled = false
    void (async () => {
      const list = await loadList()
      if (cancelled) return
      if (initialArtifactId && appliedInitialIdRef.current !== initialArtifactId) {
        appliedInitialIdRef.current = initialArtifactId
        const found = list.find((art) => art.id === initialArtifactId)
        if (found) {
          const { filterKind: curKind, keyword: curKeyword } = filterStateRef.current
          const q = curKeyword.trim().toLowerCase()
          const matchesFilter =
            (curKind === 'all' || found.kind === curKind) &&
            (!q ||
              (found.title || '').toLowerCase().includes(q) ||
              formatSource(found).toLowerCase().includes(q) ||
              found.kind.toLowerCase().includes(q))
          if (!matchesFilter) {
            setFilterKind('all')
            setKeyword('')
          }
          void handleSelectArtifact(found)
          return
        }
        if (!externalArtifacts) {
          setFilterKind('all')
          setKeyword('')
          try {
            const full = await getBotArtifactApi(initialArtifactId)
            if (!cancelled && full) {
              setSelected(full)
              setSelectedVersion(full.version ?? 1)
              return
            }
          } catch {
            // 未找到则回退到自动选中第一条
          }
        }
      }
      if (list.length > 0) {
        const current = selectedIdRef.current ? list.find((art) => art.id === selectedIdRef.current) : null
        void handleSelectArtifact(current || list[0])
      } else {
        setSelected(null)
        setSelectedVersion(null)
      }
    })()
    return () => {
      cancelled = true
    }
  }, [open, initialArtifactId, loadList, handleSelectArtifact, externalArtifacts])

  const handleConfirmClearAll = useCallback(async () => {
    if (clearing) return
    setClearing(true)
    try {
      await clearBotArtifactsApi()
      setItems([])
      setSelected(null)
      setSelectedVersion(null)
      setConfirmState(null)
      onArtifactsChanged?.()
      showDrawerNotice('ok', '已清空全部 Artifact 交付物')
    } catch (err) {
      showDrawerNotice('err', err instanceof Error ? err.message : '清空交付物失败')
    } finally {
      setClearing(false)
    }
  }, [clearing, onArtifactsChanged, showDrawerNotice])

  const handleConfirmDeleteOne = useCallback(
    async (art: BotArtifact) => {
      if (deletingId) return
      setDeletingId(art.id)
      try {
        await deleteBotArtifactApi(art.id)
        const nextList = items.filter((item) => item.id !== art.id)
        setItems(nextList)
        if (selectedIdRef.current === art.id) {
          if (nextList.length > 0) {
            void handleSelectArtifact(nextList[0])
          } else {
            setSelected(null)
            setSelectedVersion(null)
          }
        }
        setConfirmState(null)
        onArtifactsChanged?.()
        showDrawerNotice('ok', '已删除交付物')
      } catch (err) {
        showDrawerNotice('err', err instanceof Error ? err.message : '删除交付物失败')
      } finally {
        setDeletingId(null)
      }
    },
    [deletingId, items, handleSelectArtifact, onArtifactsChanged, showDrawerNotice],
  )

  useEffect(() => {
    if (!open) return
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        if (confirmState) {
          if (!clearing && !deletingId) setConfirmState(null)
          return
        }
        onClose()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [open, onClose, confirmState, clearing, deletingId])

  const filtered = useMemo(() => {
    const q = keyword.trim().toLowerCase()
    return items.filter((art) => {
      if (filterKind !== 'all') {
        const resolved = resolveArtifactMeta(art)
        const matchKind =
          art.kind === filterKind ||
          (filterKind === 'html' && resolved.previewKind === 'html') ||
          (filterKind === 'markdown' && resolved.previewKind === 'markdown') ||
          (filterKind === 'json_table' && resolved.previewKind === 'table') ||
          (filterKind === 'chart' && resolved.previewKind === 'chart')
        if (!matchKind) return false
      }
      if (!q) return true
      return (
        (art.title || '').toLowerCase().includes(q) ||
        formatSource(art).toLowerCase().includes(q) ||
        art.kind.toLowerCase().includes(q)
      )
    })
  }, [items, filterKind, keyword])

  const activeArtifact: BotArtifact | null = useMemo(() => {
    if (!selected) return null
    if (!selected.versions || selected.versions.length === 0 || selectedVersion == null) {
      return selected
    }
    const ver = selected.versions.find((v) => v.version === selectedVersion)
    if (!ver) return selected
    return {
      ...selected,
      version: ver.version,
      content: ver.content,
      updatedAt: ver.updatedAt,
    }
  }, [selected, selectedVersion])

  if (!open) return null

  return (
    <div
      className="bp2-drawer-backdrop bp2-artifact-drawer-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="Artifact 交付物抽屉"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <aside className="bp2-drawer bp2-artifact-drawer">
        <div className="bp2-drawer-header">
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
            <h3 className="bp2-drawer-title">
              Artifact 交付物 ({filtered.length})
            </h3>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
            <button
              type="button"
              className="bp2-btn bp2-btn-sm"
              onClick={() => void handleOpenRootFolder()}
              disabled={openingRootFolder}
              title="在系统文件管理器中打开交付物总目录"
            >
              <FolderOpen size={13} />
              <span>{openingRootFolder ? '打开中…' : '打开交付物文件夹'}</span>
            </button>
            {!externalArtifacts && (
              <button
                type="button"
                className="bp2-btn bp2-btn-sm bp2-btn-danger"
                onClick={() => setConfirmState({ mode: 'clear' })}
                disabled={items.length === 0 || loading || clearing || Boolean(deletingId)}
                title="清空全部 Artifact 交付物"
              >
                <Trash2 size={13} />
                <span>{clearing ? '清空中…' : '清空全部'}</span>
              </button>
            )}
            {!externalArtifacts && (
              <button
                type="button"
                className="bp2-btn bp2-btn-sm bp2-btn-ghost"
                onClick={() => void loadList()}
                disabled={loading || clearing}
                title="刷新列表"
              >
                <RefreshCw size={13} className={loading ? 'bp2-spin' : ''} />
              </button>
            )}
            <button
              type="button"
              className="bp2-btn bp2-btn-sm bp2-btn-ghost"
              onClick={onClose}
              title="关闭 (Esc)"
            >
              <X size={15} />
            </button>
          </div>
        </div>

        {drawerNotice && (
          <div className={`bp2-art-toast ${drawerNotice.kind === 'ok' ? 'is-ok' : 'is-err'}`} role="status">
            {drawerNotice.text}
          </div>
        )}

        {error && <div className="bp2-art-error-bar">{error}</div>}

        <div className="bp2-artifact-split">
          <div className="bp2-artifact-sidebar">
            <div className="bp2-drawer-controls">
              <input
                type="search"
                className="bp2-input"
                placeholder="搜索标题、来源或类型…"
                value={keyword}
                onChange={(e) => setKeyword(e.target.value)}
              />
              <div className="bp2-filter-row" role="tablist" aria-label="按类型筛选">
                {FILTER_TABS.map((tab) => (
                  <button
                    key={tab.id}
                    type="button"
                    role="tab"
                    aria-selected={filterKind === tab.id}
                    className={`bp2-chip ${filterKind === tab.id ? 'is-active' : ''}`}
                    onClick={() => setFilterKind(tab.id)}
                  >
                    {tab.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="bp2-artifact-list">
              {loading && items.length === 0 ? (
                <div className="bp2-empty">加载中…</div>
              ) : filtered.length === 0 ? (
                <div className="bp2-empty">暂无匹配的 Artifact 交付物</div>
              ) : (
                filtered.map((art) => {
                  const resolved = resolveArtifactMeta(art)
                  const sizeStr = formatFileSize(resolved.sizeBytes)
                  const isDeletingThis = deletingId === art.id
                  const isSelected = selected?.id === art.id
                  return (
                    <div
                      key={art.id}
                      role="button"
                      tabIndex={0}
                      aria-current={isSelected ? 'true' : undefined}
                      className={`bp2-art-list-item bp2-art-list-item-compact ${isSelected ? 'is-selected' : ''}`}
                      onClick={() => void handleSelectArtifact(art)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault()
                          void handleSelectArtifact(art)
                        }
                      }}
                    >
                      <div className="bp2-art-list-top">
                        <span className="bp2-art-badge">
                          {resolved.badgeText || KIND_BADGE[art.kind] || art.kind.toUpperCase()}
                        </span>
                        <span className="bp2-art-title" style={{ flex: 1, minWidth: 0 }}>
                          {art.title || resolved.filename || '未命名 Artifact'}
                        </span>
                        {!externalArtifacts && (
                          <button
                            type="button"
                            className="bp2-btn bp2-btn-sm bp2-btn-ghost bp2-art-item-del"
                            disabled={clearing || Boolean(deletingId)}
                            title="删除此交付物"
                            aria-label={`删除 ${art.title || resolved.filename || 'Artifact'}`}
                            onClick={(e) => {
                              e.stopPropagation()
                              setConfirmState({ mode: 'delete', artifact: art })
                            }}
                          >
                            <Trash2 size={12} />
                            {isDeletingThis && <span>…</span>}
                          </button>
                        )}
                      </div>
                      <div className="bp2-art-list-bottom">
                        <span className="bp2-art-list-source">
                          {formatSource(art)}
                          {sizeStr ? ` · ${sizeStr}` : ''}
                        </span>
                        <span className="bp2-mono">
                          v{art.version ?? 1} · {formatTime(art.updatedAt || art.createdAt)}
                        </span>
                      </div>
                    </div>
                  )
                })
              )}
            </div>
          </div>

          <div className="bp2-artifact-preview-pane">
            {selected && activeArtifact ? (
              <>
                <div className="bp2-version-bar">
                  <span className="bp2-artifact-preview-source">
                    来源：{formatSource(selected)}
                    {loadingDetail ? ' · 正在加载详情…' : ''}
                  </span>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexShrink: 0 }}>
                    {selected.versions && selected.versions.length > 1 ? (
                      <div className="bp2-filter-row">
                        {selected.versions.map((v) => (
                          <button
                            key={v.version}
                            type="button"
                            className={`bp2-chip bp2-mono ${selectedVersion === v.version ? 'is-active' : ''}`}
                            onClick={() => setSelectedVersion(v.version)}
                          >
                            v{v.version}
                          </button>
                        ))}
                      </div>
                    ) : (
                      <span className="bp2-art-version">v{selected.version ?? 1}</span>
                    )}
                    {!externalArtifacts && (
                      <button
                        type="button"
                        className="bp2-btn bp2-btn-sm bp2-btn-danger"
                        onClick={() => setConfirmState({ mode: 'delete', artifact: selected })}
                        disabled={clearing || deletingId === selected.id}
                        title="删除此交付物"
                      >
                        <Trash2 size={12} />
                        <span>{deletingId === selected.id ? '删除中…' : '删除'}</span>
                      </button>
                    )}
                  </div>
                </div>
                <InlineArtifactCard
                  key={activeArtifact.id}
                  artifact={activeArtifact}
                  defaultHeight={520}
                  className="bp2-artifact-preview-card"
                />
              </>
            ) : loading && items.length === 0 ? (
              <div className="bp2-empty">加载交付物中…</div>
            ) : (
              <div className="bp2-empty">请从左侧选择一个交付物进行即时预览</div>
            )}
          </div>
        </div>
      </aside>

      {confirmState && (
        <div
          className="bp2-modal-backdrop bp2-sd-confirm-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label={confirmState.mode === 'clear' ? '确认清空全部交付物' : '确认删除交付物'}
          onClick={(e) => {
            if (e.target === e.currentTarget && !clearing && !deletingId) {
              setConfirmState(null)
            }
          }}
        >
          <div className="bp2-modal" style={{ width: 420 }}>
            <div className="bp2-modal-header">
              <strong style={{ fontSize: 14 }}>
                {confirmState.mode === 'clear' ? '清空全部 Artifact 交付物' : '删除 Artifact 交付物'}
              </strong>
              <button
                type="button"
                className="bp2-btn bp2-btn-sm bp2-btn-ghost"
                onClick={() => setConfirmState(null)}
                disabled={clearing || Boolean(deletingId)}
                aria-label="关闭确认弹窗"
              >
                <X size={14} />
              </button>
            </div>
            <div className="bp2-modal-body">
              {confirmState.mode === 'clear' ? (
                <p className="bot-confirm-text" style={{ margin: 0 }}>
                  将清空全部 Artifact 交付物记录及托管文件，不影响外部项目原文件。确定继续吗？
                </p>
              ) : (
                <p className="bot-confirm-text" style={{ margin: 0 }}>
                  确定要删除交付物{' '}
                  <strong>
                    {confirmState.artifact.title ||
                      resolveArtifactMeta(confirmState.artifact).filename ||
                      confirmState.artifact.id}
                  </strong>{' '}
                  吗？该操作将移除记录及托管文件，不影响外部项目原文件。
                </p>
              )}
            </div>
            <div className="bp2-modal-footer" style={{ justifyContent: 'flex-end' }}>
              <button
                type="button"
                className="bp2-btn bp2-btn-sm"
                onClick={() => setConfirmState(null)}
                disabled={clearing || Boolean(deletingId)}
              >
                取消
              </button>
              <button
                type="button"
                className="bp2-btn bp2-btn-sm bp2-btn-danger"
                disabled={clearing || Boolean(deletingId)}
                onClick={() => {
                  if (confirmState.mode === 'clear') {
                    void handleConfirmClearAll()
                  } else {
                    void handleConfirmDeleteOne(confirmState.artifact)
                  }
                }}
              >
                {confirmState.mode === 'clear'
                  ? clearing
                    ? '清空中…'
                    : '确认清空'
                  : deletingId
                    ? '删除中…'
                    : '确认删除'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

export default ArtifactDrawer
