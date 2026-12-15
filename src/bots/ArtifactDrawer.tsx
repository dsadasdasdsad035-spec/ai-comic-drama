import React, { useCallback, useEffect, useMemo, useState } from 'react'
import { ArrowLeft, RefreshCw, X } from 'lucide-react'
import { getBotArtifactApi, listBotArtifactsApi } from './botP2Api'
import type { BotArtifact } from './botP2Types'
import { InlineArtifactCard } from './InlineArtifactCard'
import './botP2.css'

export interface ArtifactDrawerProps {
  open: boolean
  onClose: () => void
  itemId?: number | null
  sessionId?: string
  groupId?: string
  /** 可选：由外部直接传入列表时优先使用，否则自动拉取后端 */
  artifacts?: BotArtifact[]
}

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
  artifacts: externalArtifacts,
}) => {
  const [items, setItems] = useState<BotArtifact[]>(externalArtifacts || [])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [filterKind, setFilterKind] = useState<FilterKind>('all')
  const [keyword, setKeyword] = useState('')
  const [selected, setSelected] = useState<BotArtifact | null>(null)
  const [selectedVersion, setSelectedVersion] = useState<number | null>(null)

  const loadList = useCallback(async () => {
    if (externalArtifacts) {
      setItems(externalArtifacts)
      return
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
    } catch (err) {
      setError(err instanceof Error ? err.message : '加载 Artifact 列表失败')
    } finally {
      setLoading(false)
    }
  }, [externalArtifacts, itemId, sessionId, groupId])

  useEffect(() => {
    if (open) {
      void loadList()
    }
  }, [open, loadList])

  useEffect(() => {
    if (!open) return
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        onClose()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [open, onClose])

  const filtered = useMemo(() => {
    const q = keyword.trim().toLowerCase()
    return items.filter((art) => {
      if (filterKind !== 'all' && art.kind !== filterKind) return false
      if (!q) return true
      return (
        (art.title || '').toLowerCase().includes(q) ||
        formatSource(art).toLowerCase().includes(q) ||
        art.kind.toLowerCase().includes(q)
      )
    })
  }, [items, filterKind, keyword])

  const handleSelectArtifact = async (art: BotArtifact) => {
    setSelected(art)
    setSelectedVersion(art.version ?? 1)
    if (!art.content && !externalArtifacts) {
      try {
        const full = await getBotArtifactApi(art.id)
        setSelected(full)
        setSelectedVersion(full.version ?? 1)
      } catch {
        // 保留已有摘要
      }
    }
  }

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
      className="bp2-drawer-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="Artifact 交付物抽屉"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <aside className="bp2-drawer">
        <div className="bp2-drawer-header">
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            {selected && (
              <button
                type="button"
                className="bp2-btn bp2-btn-sm bp2-btn-ghost"
                onClick={() => setSelected(null)}
                title="返回列表"
              >
                <ArrowLeft size={14} />
              </button>
            )}
            <h3 className="bp2-drawer-title">
              {selected ? 'Artifact 详情预览' : `Artifact 交付物 (${filtered.length})`}
            </h3>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            {!externalArtifacts && (
              <button
                type="button"
                className="bp2-btn bp2-btn-sm bp2-btn-ghost"
                onClick={() => void loadList()}
                disabled={loading}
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

        {!selected && (
          <div className="bp2-drawer-controls">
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
            <input
              type="search"
              className="bp2-input"
              placeholder="搜索标题、来源或类型…"
              value={keyword}
              onChange={(e) => setKeyword(e.target.value)}
            />
          </div>
        )}

        <div className="bp2-drawer-content">
          {error && <div className="bp2-art-error-bar">{error}</div>}

          {selected && activeArtifact ? (
            <>
              <div className="bp2-version-bar">
                <span style={{ fontSize: 12, color: 'var(--text-2)' }}>
                  来源：{formatSource(selected)}
                </span>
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
              </div>
              <InlineArtifactCard artifact={activeArtifact} defaultHeight={380} />
            </>
          ) : loading && items.length === 0 ? (
            <div className="bp2-empty">加载中…</div>
          ) : filtered.length === 0 ? (
            <div className="bp2-empty">暂无匹配的 Artifact 交付物</div>
          ) : (
            filtered.map((art) => (
              <button
                key={art.id}
                type="button"
                className="bp2-art-list-item"
                onClick={() => void handleSelectArtifact(art)}
              >
                <div className="bp2-art-list-top">
                  <span className="bp2-art-badge">{KIND_BADGE[art.kind] || art.kind.toUpperCase()}</span>
                  <span className="bp2-art-title">{art.title || '未命名 Artifact'}</span>
                  <span className="bp2-art-version">v{art.version ?? 1}</span>
                </div>
                <div className="bp2-art-list-bottom">
                  <span>{formatSource(art)}</span>
                  <span className="bp2-mono">{formatTime(art.updatedAt || art.createdAt)}</span>
                </div>
              </button>
            ))
          )}
        </div>
      </aside>
    </div>
  )
}

export default ArtifactDrawer
