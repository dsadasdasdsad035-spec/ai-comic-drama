import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  AlertTriangle,
  ArrowUpRight,
  Check,
  Clock,
  Loader2,
  Radar,
  RotateCcw,
  Sparkles,
  XCircle,
} from 'lucide-react'
import {
  acceptLookAroundSuggestionApi,
  dismissLookAroundSuggestionApi,
  getLookAroundConfigApi,
  listLookAroundSuggestionsApi,
  runLookAroundNowApi,
  updateLookAroundConfigApi,
} from './botP2Api'
import type {
  LookAroundConfig,
  LookAroundSuggestion,
  LookAroundSuggestionStatus,
} from './botP2Types'
import './botP2.css'

export interface LookAroundPanelProps {
  className?: string
  onOpenItem?: (itemId: number) => void
}

const FREQUENCY_OPTIONS = [
  { value: 30, label: '每 30 分钟' },
  { value: 60, label: '每 1 小时' },
  { value: 240, label: '每 4 小时' },
  { value: 1440, label: '每天' },
]

function formatRelativeTime(iso?: string): string {
  if (!iso) return '尚未扫描'
  const ts = new Date(iso).getTime()
  if (Number.isNaN(ts)) return iso
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000))
  if (diffSec < 60) return `${diffSec}s 前`
  const diffMin = Math.floor(diffSec / 60)
  if (diffMin < 60) return `${diffMin}m 前`
  const diffHr = Math.floor(diffMin / 60)
  if (diffHr < 24) return `${diffHr}h 前`
  return `${Math.floor(diffHr / 24)}d 前`
}

function getSourceMeta(source: string): { label: string; tone: 'is-danger' | 'is-warn' | 'is-accent' } {
  const s = (source || '').toLowerCase()
  if (s.includes('fail') || s.includes('job') || s.includes('error')) {
    return { label: '失败任务', tone: 'is-danger' }
  }
  if (s.includes('stale') || s.includes('item') || s.includes('needs')) {
    return { label: '滞留 Item', tone: 'is-warn' }
  }
  return { label: '外部事件', tone: 'is-accent' }
}

export const LookAroundPanel: React.FC<LookAroundPanelProps> = ({
  className = '',
  onOpenItem,
}) => {
  const [config, setConfig] = useState<LookAroundConfig>({
    enabled: false,
    intervalMinutes: 30,
    lastRunAt: '',
  })
  const [suggestions, setSuggestions] = useState<LookAroundSuggestion[]>([])
  const [activeTab, setActiveTab] = useState<LookAroundSuggestionStatus>('pending')
  const [loading, setLoading] = useState(false)
  const [scanning, setScanning] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [acceptingIds, setAcceptingIds] = useState<Record<string, boolean>>({})
  const [acceptedMap, setAcceptedMap] = useState<Record<string, number>>({})
  const [leavingIds, setLeavingIds] = useState<Record<string, boolean>>({})
  const [expandedId, setExpandedId] = useState<string | null>(null)

  // 5 秒内支持撤销的忽略 Toast
  const [undoState, setUndoState] = useState<{ suggestion: LookAroundSuggestion; timerId: number } | null>(null)
  const undoRef = useRef(undoState)
  undoRef.current = undoState

  const loadAll = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const [cfg, list] = await Promise.all([
        getLookAroundConfigApi(),
        listLookAroundSuggestionsApi({ limit: 100 }),
      ])
      setConfig(cfg)
      setSuggestions(list)
    } catch (err) {
      setError(err instanceof Error ? err.message : '加载主动巡检数据失败')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void loadAll()
  }, [loadAll])

  // 组件卸载时 flush 5 秒撤销窗口内尚未落盘的 pending dismiss 请求，避免切换 Tab 丢失忽略操作
  useEffect(() => {
    return () => {
      const pending = undoRef.current
      if (pending) {
        undoRef.current = null
        window.clearTimeout(pending.timerId)
        void dismissLookAroundSuggestionApi(pending.suggestion.id).catch(() => {})
      }
    }
  }, [])

  const handleToggleEnabled = async () => {
    const nextEnabled = !config.enabled
    setConfig((prev) => ({ ...prev, enabled: nextEnabled }))
    try {
      const updated = await updateLookAroundConfigApi({ enabled: nextEnabled })
      setConfig(updated)
    } catch (err) {
      setConfig((prev) => ({ ...prev, enabled: !nextEnabled }))
      setError(err instanceof Error ? err.message : '更新巡检开关失败')
    }
  }

  const handleIntervalChange = async (minutes: number) => {
    setConfig((prev) => ({ ...prev, intervalMinutes: minutes }))
    try {
      const updated = await updateLookAroundConfigApi({ intervalMinutes: minutes })
      setConfig(updated)
    } catch (err) {
      setError(err instanceof Error ? err.message : '更新巡检频率失败')
    }
  }

  const handleScanNow = async () => {
    if (scanning) return
    setScanning(true)
    setError(null)
    try {
      await runLookAroundNowApi()
      await loadAll()
    } catch (err) {
      setError(err instanceof Error ? err.message : '执行主动巡检失败')
    } finally {
      setScanning(false)
    }
  }

  const handleAccept = async (sug: LookAroundSuggestion) => {
    if (acceptingIds[sug.id]) return
    setAcceptingIds((prev) => ({ ...prev, [sug.id]: true }))
    setError(null)
    try {
      const res = await acceptLookAroundSuggestionApi(sug.id)
      const createdId = res.item?.id ?? res.itemId ?? res.suggestion?.acceptedItemId ?? 0
      if (createdId) {
        setAcceptedMap((prev) => ({ ...prev, [sug.id]: createdId }))
      }
      // 在待处理 Tab 中延迟 1s 平滑移出
      window.setTimeout(() => {
        setLeavingIds((prev) => ({ ...prev, [sug.id]: true }))
      }, 750)
      window.setTimeout(() => {
        setSuggestions((prev) =>
          prev.map((item) =>
            item.id === sug.id
              ? { ...item, status: 'accepted', acceptedItemId: createdId || item.acceptedItemId }
              : item,
          ),
        )
        setLeavingIds((prev) => {
          const next = { ...prev }
          delete next[sug.id]
          return next
        })
      }, 1000)
    } catch (err) {
      setError(err instanceof Error ? err.message : '采纳建议失败')
    } finally {
      setAcceptingIds((prev) => ({ ...prev, [sug.id]: false }))
    }
  }

  const handleDismiss = (sug: LookAroundSuggestion) => {
    // 若已有上一个未提交的撤销定时器，先立即提交
    if (undoRef.current) {
      const prevPending = undoRef.current
      undoRef.current = null
      window.clearTimeout(prevPending.timerId)
      void dismissLookAroundSuggestionApi(prevPending.suggestion.id).catch(() => {})
    }

    // 乐观更新为已忽略，5 秒后真正提交后端（期间可一键撤销）
    setSuggestions((prev) =>
      prev.map((item) => (item.id === sug.id ? { ...item, status: 'dismissed' } : item)),
    )

    const timerId = window.setTimeout(() => {
      undoRef.current = null
      setUndoState(null)
      void dismissLookAroundSuggestionApi(sug.id).catch((err) => {
        setError(err instanceof Error ? err.message : '忽略建议失败')
      })
    }, 5000)

    const nextPending = { suggestion: sug, timerId }
    undoRef.current = nextPending
    setUndoState(nextPending)
  }

  const handleUndoDismiss = () => {
    const pending = undoRef.current
    if (!pending) return
    undoRef.current = null
    window.clearTimeout(pending.timerId)
    const target = pending.suggestion
    setUndoState(null)
    setSuggestions((prev) =>
      prev.map((item) => (item.id === target.id ? { ...item, status: 'pending' } : item)),
    )
  }

  const pendingCount = useMemo(
    () => suggestions.filter((s) => s.status === 'pending').length,
    [suggestions],
  )

  const visibleSuggestions = useMemo(
    () => suggestions.filter((s) => s.status === activeTab),
    [suggestions, activeTab],
  )

  return (
    <section className={`bp2-la-panel ${className}`.trim()} aria-label="主动巡检建议列表">
      <div className="bp2-la-bar">
        <div className="bp2-la-bar-group">
          <Radar size={16} style={{ color: 'var(--accent)' }} />
          <span className="bp2-la-title">主动巡检（Look-around）</span>
          <button
            type="button"
            role="switch"
            aria-checked={config.enabled}
            aria-label="启用主动巡检"
            className="bp2-switch"
            onClick={() => void handleToggleEnabled()}
          >
            <span className="bp2-switch-thumb" />
          </button>
        </div>

        <div className="bp2-la-bar-group">
          <select
            className="bp2-select"
            aria-label="巡检频率"
            value={config.intervalMinutes}
            onChange={(e) => void handleIntervalChange(Number(e.target.value))}
          >
            {FREQUENCY_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>
          <span className="bp2-mono" style={{ fontSize: 12, color: 'var(--muted)' }}>
            上次扫描: {formatRelativeTime(config.lastRunAt)}
          </span>
        </div>

        <button
          type="button"
          className="bp2-btn bp2-btn-primary"
          disabled={scanning}
          onClick={() => void handleScanNow()}
        >
          {scanning ? <Loader2 size={13} className="bp2-spin" /> : <Sparkles size={13} />}
          <span>{scanning ? '巡检中…' : '立即巡检'}</span>
        </button>
      </div>

      {error && <div className="bp2-conn-test-feedback is-danger">{error}</div>}

      <div className="bp2-la-tabs" role="tablist" aria-label="建议状态筛选">
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'pending'}
          className={`bp2-la-tab ${activeTab === 'pending' ? 'is-active' : ''}`}
          onClick={() => setActiveTab('pending')}
        >
          <span>待处理</span>
          <span className="bp2-count-badge">{pendingCount}</span>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'accepted'}
          className={`bp2-la-tab ${activeTab === 'accepted' ? 'is-active' : ''}`}
          onClick={() => setActiveTab('accepted')}
        >
          已采纳
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'dismissed'}
          className={`bp2-la-tab ${activeTab === 'dismissed' ? 'is-active' : ''}`}
          onClick={() => setActiveTab('dismissed')}
        >
          已忽略
        </button>
      </div>

      <div className="bp2-sug-list">
        {loading && suggestions.length === 0 ? (
          <div className="bp2-empty">加载巡检建议中…</div>
        ) : visibleSuggestions.length === 0 ? (
          <div className="bp2-empty">
            {activeTab === 'pending'
              ? '暂无待处理建议，系统将在下次巡检时自动扫描'
              : activeTab === 'accepted'
                ? '暂无已采纳的巡检建议'
                : '暂无已忽略的巡检建议'}
          </div>
        ) : (
          visibleSuggestions.map((sug) => {
            const srcMeta = getSourceMeta(sug.source)
            const acceptedItemId = acceptedMap[sug.id] || sug.acceptedItemId
            const isAccepting = Boolean(acceptingIds[sug.id])
            const isLeaving = Boolean(leavingIds[sug.id])
            const isExpanded = expandedId === sug.id

            return (
              <article
                key={sug.id}
                className={`bp2-sug-card ${sug.severity === 'high' ? 'is-high' : ''} ${
                  isLeaving ? 'is-leaving' : ''
                } ${isExpanded ? 'is-expanded' : ''}`}
                onClick={(e) => {
                  if ((e.target as HTMLElement).closest('button')) return
                  setExpandedId((prev) => (prev === sug.id ? null : sug.id))
                }}
              >
                <div className="bp2-sug-row1">
                  <div className="bp2-sug-head">
                    <span className={`bp2-source-badge ${srcMeta.tone}`}>
                      {srcMeta.tone === 'is-danger' ? (
                        <XCircle size={11} />
                      ) : srcMeta.tone === 'is-warn' ? (
                        <AlertTriangle size={11} />
                      ) : (
                        <Clock size={11} />
                      )}
                      <span>{srcMeta.label}</span>
                    </span>
                    <span className="bp2-sug-title">{sug.title}</span>
                  </div>
                  <span className="bp2-mono" style={{ fontSize: 11.5, color: 'var(--muted)', flexShrink: 0 }}>
                    {formatRelativeTime(sug.createdAt)}
                  </span>
                </div>

                <p className="bp2-sug-summary">{sug.description || sug.summary || ''}</p>

                {sug.relatedItemId != null && (
                  <div>
                    <button
                      type="button"
                      className="bp2-sug-link bp2-mono"
                      onClick={() => onOpenItem?.(sug.relatedItemId!)}
                    >
                      <span>关联: Item #{sug.relatedItemId}</span>
                      <ArrowUpRight size={12} />
                    </button>
                  </div>
                )}

                <div className="bp2-sug-actions">
                  {acceptedItemId ? (
                    <button
                      type="button"
                      className="bp2-btn bp2-btn-sm bp2-btn-ok"
                      onClick={() => onOpenItem?.(acceptedItemId)}
                    >
                      <Check size={12} />
                      <span>已采纳 · 查看 Item #{acceptedItemId}</span>
                      <ArrowUpRight size={12} />
                    </button>
                  ) : sug.status === 'pending' ? (
                    <>
                      <button
                        type="button"
                        className="bp2-btn bp2-btn-sm bp2-btn-primary"
                        disabled={isAccepting}
                        onClick={() => void handleAccept(sug)}
                      >
                        {isAccepting ? <Loader2 size={12} className="bp2-spin" /> : <Check size={12} />}
                        <span>{isAccepting ? '创建中…' : '采纳并转为 Item'}</span>
                      </button>
                      <button
                        type="button"
                        className="bp2-btn bp2-btn-sm bp2-btn-ghost"
                        onClick={() => handleDismiss(sug)}
                      >
                        忽略
                      </button>
                    </>
                  ) : (
                    <span style={{ fontSize: 12, color: 'var(--muted)' }}>
                      {sug.status === 'accepted' ? '已采纳' : '已忽略'}
                    </span>
                  )}
                </div>
              </article>
            )
          })
        )}
      </div>

      {undoState && (
        <div className="bp2-undo-toast" role="status" aria-live="polite">
          <span>已忽略「{undoState.suggestion.title}」</span>
          <button
            type="button"
            className="bp2-btn bp2-btn-sm"
            onClick={handleUndoDismiss}
          >
            <RotateCcw size={12} />
            <span>撤销</span>
          </button>
        </div>
      )}
    </section>
  )
}

export default LookAroundPanel
