import { useCallback, useEffect, useMemo, useState } from 'react'
import { ArrowUpRight, Brain, Plus, RefreshCw, Trash2 } from 'lucide-react'
import {
  appendBotMemoryApi,
  forgetBotMemoryApi,
  getBotMemoryOverviewApi,
} from './botP1Api'
import type { BotMemoryOverview } from './botP1Types'

interface ParsedMemoryEntry {
  id: string
  date?: string
  content: string
  rawLine: string
}

function parseCoreMemoryEntries(core: string): ParsedMemoryEntry[] {
  if (!core) return []
  const lines = core.split(/\r?\n/)
  const entries: ParsedMemoryEntry[] = []
  for (let i = 0; i < lines.length; i += 1) {
    const raw = lines[i].trim()
    if (!raw) continue
    // 跳过纯 markdown 标题行（如 # MEMORY / ## Core）
    if (/^#{1,6}\s+/.test(raw)) continue
    const stripped = raw.replace(/^[-*•]\s+/, '').trim()
    if (!stripped) continue
    // 匹配开头的日期标注：[2026-12-16] 或 (2026-12-16) 或 2026-12-16:
    const dateMatch = stripped.match(/^[\[(]?(\d{4}-\d{2}-\d{2})[\])]?[\s:：-]*(.*)$/)
    if (dateMatch && dateMatch[2].trim()) {
      entries.push({
        id: `${i}-${stripped.slice(0, 24)}`,
        date: dateMatch[1],
        content: dateMatch[2].trim(),
        rawLine: stripped,
      })
    } else {
      entries.push({
        id: `${i}-${stripped.slice(0, 24)}`,
        content: stripped,
        rawLine: stripped,
      })
    }
  }
  return entries
}

function formatKb(bytes: number): string {
  return `${(bytes / 1024).toFixed(1)}KB`
}

export interface BotEditorMemoryTabProps {
  botId: string
  memoryEnabled: boolean
  onToggleMemoryEnabled: (enabled: boolean) => void
  onOpenMemory?: (botId: string) => void
}

export function BotEditorMemoryTab({
  botId,
  memoryEnabled,
  onToggleMemoryEnabled,
  onOpenMemory,
}: BotEditorMemoryTabProps) {
  const [overview, setOverview] = useState<BotMemoryOverview | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [draftEntry, setDraftEntry] = useState('')
  const [appending, setAppending] = useState(false)
  const [confirmForgetId, setConfirmForgetId] = useState<string | null>(null)
  const [forgettingId, setForgettingId] = useState<string | null>(null)

  const loadOverview = useCallback(async () => {
    setLoading(true)
    setError('')
    try {
      const data = await getBotMemoryOverviewApi(botId)
      setOverview(data)
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setLoading(false)
    }
  }, [botId])

  useEffect(() => {
    void loadOverview()
  }, [loadOverview])

  const entries = useMemo(() => parseCoreMemoryEntries(overview?.core || ''), [overview?.core])
  const coreBytes = overview?.coreBytes ?? 0
  const maxCoreBytes = overview?.maxCoreBytes || 8192
  const usageRatio = Math.min(100, Math.round((coreBytes / maxCoreBytes) * 100))
  const isNearLimit = usageRatio >= 80

  const handleAppend = async () => {
    const text = draftEntry.trim()
    if (!text || appending) return
    setAppending(true)
    setError('')
    try {
      await appendBotMemoryApi(botId, text)
      setDraftEntry('')
      await loadOverview()
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setAppending(false)
    }
  }

  const handleForget = async (entry: ParsedMemoryEntry) => {
    setForgettingId(entry.id)
    setError('')
    try {
      await forgetBotMemoryApi(botId, entry.content)
      setConfirmForgetId(null)
      await loadOverview()
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setForgettingId(null)
    }
  }

  return (
    <div className="bot-ed-mem-tab">
      {/* 顶部总开关卡片 */}
      <div className="bot-ed-mem-switch-card">
        <div className="bot-ed-mem-switch-info">
          <div className="bot-ed-mem-switch-title">
            <Brain size={15} />
            <span>启用分层记忆</span>
          </div>
          <p className="bot-ed-mem-switch-desc">
            关闭后，该 Bot 在对话与群聊中将不会注入历史记忆
          </p>
        </div>
        <button
          type="button"
          role="switch"
          aria-checked={memoryEnabled}
          aria-label="启用分层记忆"
          className={`bot-roster-switch ${memoryEnabled ? 'is-on' : ''}`}
          onClick={() => onToggleMemoryEnabled(!memoryEnabled)}
        >
          <span className="bot-roster-switch-thumb" />
        </button>
      </div>

      {!memoryEnabled && (
        <div className="bot-ed-mem-paused-hint" role="status">
          已暂停注入，仍可查看历史记录
        </div>
      )}

      <div className={`bot-ed-mem-content ${memoryEnabled ? '' : 'is-dimmed'}`}>
        {/* 容量进度条 + 跳转完整记忆面板 */}
        <div className="bot-ed-mem-capacity-card">
          <div className="bot-ed-mem-cap-head">
            <div className="bot-ed-mem-cap-title-row">
              <span className="bot-ed-mem-cap-label">核心记忆容量（MEMORY.md）</span>
              <span className={`bot-ed-mem-cap-val bp2-mono ${isNearLimit ? 'is-warn' : ''}`}>
                {formatKb(coreBytes)} / {formatKb(maxCoreBytes)}
              </span>
            </div>
            <div className="bot-ed-mem-cap-ops">
              <button
                type="button"
                className="bot-inline-link-btn is-muted"
                onClick={() => void loadOverview()}
                disabled={loading}
                title="刷新记忆列表"
              >
                <RefreshCw size={12} className={loading ? 'bp2-spin' : ''} />
                <span>刷新</span>
              </button>
              {onOpenMemory && (
                <button
                  type="button"
                  className="bot-inline-link-btn"
                  onClick={() => onOpenMemory(botId)}
                >
                  <span>打开完整记忆面板</span>
                  <ArrowUpRight size={13} />
                </button>
              )}
            </div>
          </div>
          <div
            className="bot-ed-mem-progress-track"
            role="progressbar"
            aria-valuenow={usageRatio}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-label="核心记忆容量占用"
          >
            <div
              className={`bot-ed-mem-progress-fill ${isNearLimit ? 'is-warn' : ''}`}
              style={{ width: `${usageRatio}%` }}
            />
          </div>
        </div>

        {/* 内联快速追加核心记忆 */}
        <div className="bot-ed-mem-append-box">
          <textarea
            rows={2}
            value={draftEntry}
            onChange={(e) => setDraftEntry(e.target.value)}
            onKeyDown={(e) => {
              if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
                e.preventDefault()
                void handleAppend()
              }
            }}
            placeholder="快速追加一条核心记忆（如：输出分镜表时必须包含景别与运镜说明）…"
            disabled={appending}
          />
          <button
            type="button"
            className="bp2-btn bp2-btn-primary bot-ed-mem-append-btn"
            disabled={appending || !draftEntry.trim()}
            onClick={() => void handleAppend()}
          >
            <Plus size={13} />
            <span>{appending ? '追加中…' : '追加'}</span>
          </button>
        </div>

        {error && <div className="bot-form-error">{error}</div>}

        {/* 核心记忆列表 */}
        <div className="bot-ed-mem-list">
          {loading && !overview ? (
            <div className="bot-picker-empty">正在加载核心记忆…</div>
          ) : entries.length === 0 ? (
            <div className="bot-picker-empty">暂无核心记忆条目，可在上方快速追加</div>
          ) : (
            entries.map((entry) => {
              const isConfirming = confirmForgetId === entry.id
              const isForgetting = forgettingId === entry.id
              return (
                <div key={entry.id} className="bot-ed-mem-item">
                  <div className="bot-ed-mem-item-body">
                    {entry.date && (
                      <span className="bot-ed-mem-item-date bp2-mono">{entry.date}</span>
                    )}
                    <span className="bot-ed-mem-item-text">{entry.content}</span>
                  </div>
                  <div className="bot-ed-mem-item-ops">
                    {isConfirming ? (
                      <>
                        <button
                          type="button"
                          className="bp2-btn bp2-btn-sm bp2-btn-danger"
                          disabled={isForgetting}
                          onClick={() => void handleForget(entry)}
                        >
                          {isForgetting ? '遗忘中…' : '确认遗忘'}
                        </button>
                        <button
                          type="button"
                          className="bp2-btn bp2-btn-sm bp2-btn-ghost"
                          disabled={isForgetting}
                          onClick={() => setConfirmForgetId(null)}
                        >
                          取消
                        </button>
                      </>
                    ) : (
                      <button
                        type="button"
                        className="bp2-btn bp2-btn-sm bp2-btn-ghost bot-ed-mem-forget-btn"
                        onClick={() => setConfirmForgetId(entry.id)}
                        title="遗忘该条核心记忆"
                      >
                        <Trash2 size={12} />
                        <span>遗忘</span>
                      </button>
                    )}
                  </div>
                </div>
              )
            })
          )}
        </div>
      </div>
    </div>
  )
}
