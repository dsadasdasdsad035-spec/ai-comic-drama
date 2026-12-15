import { useCallback, useEffect, useRef, useState } from 'react'
import {
  fetchBotItemDetail,
  formatDurationSec,
  formatRelativeTime,
  isConflictError,
  patchBotItemApi,
  postBotItemCommentApi,
  refreshBotTaskData,
  retryBotJobApi,
  subscribeBotEventFrames,
} from './botTaskApi'
import type { BotItemDetail, BotItemStatus, BotJob, BotJobStatus, BotToolCallRecord } from './botTaskTypes'
import NeedsYouCard from './NeedsYouCard'

export interface ItemDetailDrawerProps {
  itemId: number | null
  streamingByJobId: Record<string, string>
  onClose: () => void
}

export const ITEM_STATUS_META: Record<
  BotItemStatus,
  { label: string; icon: string; tone: 'warn' | 'accent' | 'muted' | 'ok' | 'cancelled' }
> = {
  needs_you: { label: '待你决策', icon: '●', tone: 'warn' },
  in_progress: { label: '进行中', icon: '◌', tone: 'accent' },
  waiting: { label: '等待外部', icon: '○', tone: 'muted' },
  done: { label: '已完成', icon: '✓', tone: 'ok' },
  cancelled: { label: '已取消', icon: '⊘', tone: 'cancelled' },
}

function normalizeJobStatus(status: BotJobStatus | string): 'pending' | 'running' | 'needs_input' | 'completed' | 'failed' | 'cancelled' {
  if (status === 'queued' || status === 'pending') return 'pending'
  if (status === 'running') return 'running'
  if (status === 'needs_input') return 'needs_input'
  if (status === 'done' || status === 'completed') return 'completed'
  if (status === 'failed') return 'failed'
  return 'cancelled'
}

const JOB_STATUS_META: Record<
  ReturnType<typeof normalizeJobStatus>,
  { label: string; icon: string; tone: 'muted' | 'accent' | 'warn' | 'ok' | 'danger' }
> = {
  pending: { label: '排队中', icon: '○', tone: 'muted' },
  running: { label: '执行中', icon: '◌', tone: 'accent' },
  needs_input: { label: '等待回复', icon: '!', tone: 'warn' },
  completed: { label: '成功', icon: '✓', tone: 'ok' },
  failed: { label: '失败', icon: '✕', tone: 'danger' },
  cancelled: { label: '已取消', icon: '⊘', tone: 'muted' },
}

export default function ItemDetailDrawer({
  itemId,
  streamingByJobId,
  onClose,
}: ItemDetailDrawerProps) {
  const [detail, setDetail] = useState<BotItemDetail | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [expandedJobs, setExpandedJobs] = useState<Record<string, boolean>>({})
  const [expandedErrors, setExpandedErrors] = useState<Record<string, boolean>>({})
  const [retryingJobId, setRetryingJobId] = useState<string | null>(null)
  const [copiedKey, setCopiedKey] = useState<string | null>(null)
  const [cancelPromptOpen, setCancelPromptOpen] = useState(false)
  const [cancelReason, setCancelReason] = useState('')
  const [mutating, setMutating] = useState(false)

  const needsYouRef = useRef<HTMLDivElement | null>(null)

  const loadDetail = useCallback(async (opts?: { preserveError?: boolean }) => {
    if (itemId == null) return
    setLoading(true)
    if (!opts?.preserveError) setError('')
    try {
      const data = await fetchBotItemDetail(itemId)
      setDetail(data)
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setLoading(false)
    }
  }, [itemId])

  useEffect(() => {
    if (itemId == null) {
      setDetail(null)
      setCancelPromptOpen(false)
      setCancelReason('')
      return
    }
    void loadDetail()
  }, [itemId, loadDetail])

  // 监听 SSE 事件自动刷新当前抽屉
  useEffect(() => {
    if (itemId == null) return
    return subscribeBotEventFrames((frame) => {
      if (frame.itemId === itemId || frame.eventType.startsWith('job.') || frame.eventType.startsWith('delegation.')) {
        if (frame.eventType !== 'job.step.delta') {
          void loadDetail()
        }
      }
    })
  }, [itemId, loadDetail])

  // Esc 关闭抽屉
  useEffect(() => {
    if (itemId == null) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [itemId, onClose])

  if (itemId == null) return null

  const item = detail?.item
  const pendingDelegations = (detail?.delegations || []).filter((d) => d.status === 'pending')
  const jobs = detail?.jobs || []
  const comments = detail?.comments || []

  const completedJobsCount = jobs.filter((j) => normalizeJobStatus(j.status) === 'completed').length

  const handleMarkDone = async () => {
    if (!item || mutating) return
    setMutating(true)
    setError('')
    try {
      await patchBotItemApi(item.id, { status: 'done', expectedVersion: item.version })
      await Promise.all([loadDetail(), refreshBotTaskData()])
    } catch (e) {
      if (isConflictError(e)) {
        setError('任务已被他人或 Bot 更新（版本冲突），已自动刷新最新状态，请确认后再操作')
        await Promise.all([loadDetail({ preserveError: true }), refreshBotTaskData()])
      } else {
        setError(e instanceof Error ? e.message : String(e))
      }
    } finally {
      setMutating(false)
    }
  }

  const handleConfirmCancel = async () => {
    if (!item || mutating) return
    setMutating(true)
    setError('')
    try {
      await patchBotItemApi(item.id, { status: 'cancelled', expectedVersion: item.version })
      if (cancelReason.trim()) {
        await postBotItemCommentApi(item.id, {
          authorKind: 'owner',
          authorId: 'owner',
          body: `取消任务原因：${cancelReason.trim()}`,
        })
      }
      setCancelPromptOpen(false)
      setCancelReason('')
      await Promise.all([loadDetail(), refreshBotTaskData()])
    } catch (e) {
      if (isConflictError(e)) {
        setCancelPromptOpen(false)
        setError('任务已被他人或 Bot 更新（版本冲突），已自动刷新最新状态，请确认后再操作')
        await Promise.all([loadDetail({ preserveError: true }), refreshBotTaskData()])
      } else {
        setError(e instanceof Error ? e.message : String(e))
      }
    } finally {
      setMutating(false)
    }
  }

  const handleRetryJob = async (jobId: string) => {
    setRetryingJobId(jobId)
    setError('')
    try {
      await retryBotJobApi(jobId)
      await Promise.all([loadDetail(), refreshBotTaskData()])
    } catch (e) {
      if (isConflictError(e)) {
        setError('节点状态已变化（版本冲突），已自动刷新最新状态')
        await Promise.all([loadDetail({ preserveError: true }), refreshBotTaskData()])
      } else {
        setError(e instanceof Error ? e.message : String(e))
      }
    } finally {
      setRetryingJobId(null)
    }
  }

  const handleCopy = async (key: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text)
      setCopiedKey(key)
      setTimeout(() => setCopiedKey((k) => (k === key ? null : k)), 1500)
    } catch {}
  }

  const statusMeta = item ? ITEM_STATUS_META[item.status] || ITEM_STATUS_META.in_progress : null

  return (
    <div className="itd-backdrop" role="presentation" onClick={onClose}>
      <aside
        className="itd-drawer"
        role="dialog"
        aria-modal="true"
        aria-label={item ? `任务详情：${item.title}` : '任务详情'}
        onClick={(e) => e.stopPropagation()}
      >
        {/* 1. Sticky 头部概览 */}
        <header className="itd-header">
          <div className="itd-header-top">
            {statusMeta && (
              <span className={`it-badge tone-${statusMeta.tone}`}>
                <span className={`it-badge-ico ${item?.status === 'in_progress' ? 'is-spin' : ''}`} aria-hidden="true">
                  {statusMeta.icon}
                </span>
                <span>{statusMeta.label}</span>
              </span>
            )}
            <h2 className="itd-title">{item?.title || (loading ? '加载中…' : `Item #${itemId}`)}</h2>
            <button
              type="button"
              className="itd-close-btn"
              onClick={onClose}
              aria-label="关闭详情抽屉"
              title="关闭 (Esc)"
            >
              ✕
            </button>
          </div>

          {item?.doneMeans && (
            <div className="itd-done-means">
              <span className="itd-done-tag">完成标准</span>
              <span className="itd-done-text">{item.doneMeans}</span>
            </div>
          )}

          {item && item.status !== 'done' && item.status !== 'cancelled' && (
            <div className="itd-header-actions">
              <button
                type="button"
                className="itd-btn primary"
                disabled={mutating}
                onClick={() => void handleMarkDone()}
              >
                ✓ 标记完成
              </button>
              <button
                type="button"
                className="itd-btn danger"
                disabled={mutating}
                onClick={() => setCancelPromptOpen((v) => !v)}
              >
                ⊘ 取消任务
              </button>
            </div>
          )}

          {cancelPromptOpen && (
            <div className="itd-cancel-confirm">
              <input
                type="text"
                className="itd-cancel-input"
                placeholder="输入取消原因（可选）…"
                value={cancelReason}
                onChange={(e) => setCancelReason(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') void handleConfirmCancel()
                }}
              />
              <button
                type="button"
                className="itd-btn danger"
                disabled={mutating}
                onClick={() => void handleConfirmCancel()}
              >
                确认取消
              </button>
              <button
                type="button"
                className="itd-btn"
                onClick={() => {
                  setCancelPromptOpen(false)
                  setCancelReason('')
                }}
              >
                返回
              </button>
            </div>
          )}
        </header>

        <div className="itd-body">
          {error && (
            <div className="ny-banner danger" role="alert">
              <span aria-hidden="true">✕</span> {error}
            </div>
          )}

          {/* 2. Needs You 决策区（条件置顶） */}
          {pendingDelegations.length > 0 && (
            <section className="itd-section" ref={needsYouRef}>
              <div className="itd-section-head">
                <h3 className="itd-section-title is-warn">
                  <span aria-hidden="true">●</span> 待你决策
                </h3>
                <span className="itd-mono-meta">{pendingDelegations.length} 项</span>
              </div>
              <div className="itd-ny-stack">
                {pendingDelegations.map((d) => (
                  <NeedsYouCard
                    key={d.taskId}
                    delegation={d}
                    itemTitle={item?.title}
                    hideItemLink
                    onSubmitted={() => {
                      void loadDetail()
                      void refreshBotTaskData()
                    }}
                    onConflictRefresh={() => {
                      void loadDetail()
                      void refreshBotTaskData()
                    }}
                  />
                ))}
              </div>
            </section>
          )}

          {/* 3. DAG / 子任务执行看板 */}
          <section className="itd-section">
            <div className="itd-section-head">
              <h3 className="itd-section-title">执行进度</h3>
              <span className="itd-mono-meta">
                已完成 {completedJobsCount} / {jobs.length}
              </span>
            </div>

            {jobs.length === 0 ? (
              <div className="itd-empty">暂无关联的 Bot 执行节点</div>
            ) : (
              <div className="dag-list">
                {jobs.map((job: BotJob) => {
                  const norm = normalizeJobStatus(job.status)
                  const meta = JOB_STATUS_META[norm]
                  const isExpanded = !!expandedJobs[job.jobId] || norm === 'running'
                  const isErrExpanded = !!expandedErrors[job.jobId]
                  const streamText = streamingByJobId[job.jobId] || ''
                  const outputText = String(job.result?.output || job.result?.text || job.summary || '')
                  const toolCalls = Array.isArray(job.result?.toolCalls)
                    ? (job.result?.toolCalls as BotToolCallRecord[])
                    : []
                  const dependsOn = Array.isArray(job.dagSpec?.dependsOn) ? job.dagSpec.dependsOn : []
                  const isIntercepted =
                    Boolean(job.result?.intercepted) ||
                    /循环委派|超深|超过最大委派深度/i.test(job.error || '')
                  const isUpstreamSkipped =
                    norm === 'cancelled' && /上游|blocked|skipped/i.test(job.error || job.summary || '')
                  const dur = formatDurationSec(job.startedAt, job.finishedAt)

                  return (
                    <div
                      key={job.jobId}
                      className={`dag-node tone-${meta.tone} ${isUpstreamSkipped ? 'is-skipped' : ''}`}
                    >
                      <div className="dag-rail" aria-hidden="true">
                        <span className={`dag-dot tone-${meta.tone} ${norm === 'running' ? 'is-spin' : ''}`}>
                          {meta.icon}
                        </span>
                        <span className="dag-line" />
                      </div>

                      <div className={`dag-card ${norm === 'failed' ? 'is-failed' : ''}`}>
                        <button
                          type="button"
                          className="dag-card-head"
                          onClick={() => {
                            if (norm === 'needs_input' && needsYouRef.current) {
                              needsYouRef.current.scrollIntoView({ behavior: 'smooth', block: 'start' })
                              return
                            }
                            setExpandedJobs((prev) => ({ ...prev, [job.jobId]: !isExpanded }))
                          }}
                          aria-expanded={isExpanded}
                        >
                          <span className={`dag-status-pill tone-${meta.tone}`}>
                            <span aria-hidden="true">{meta.icon}</span> {meta.label}
                          </span>
                          <span className="dag-bot">{job.botId || 'Bot'}</span>
                          <span className="dag-task" title={job.task}>
                            {job.task || job.jobId}
                          </span>
                          {dur && <span className="dag-dur">{dur}</span>}
                          <span className="dag-chevron" aria-hidden="true">
                            {isExpanded ? '▴' : '▾'}
                          </span>
                        </button>

                        {dependsOn.length > 0 && (
                          <div className="dag-deps">依赖: {dependsOn.join(', ')}</div>
                        )}

                        {isIntercepted && (
                          <div className="dag-intercept-row">
                            <span className="it-badge tone-danger">已拦截</span>
                            <span className="dag-intercept-reason">
                              原因：{job.error || '触发循环委派或超深限制'}
                            </span>
                          </div>
                        )}

                        {isUpstreamSkipped && (
                          <div className="dag-skip-note">因上游节点失败已跳过</div>
                        )}

                        {norm === 'failed' && !isIntercepted && (
                          <div className="dag-fail-bar">
                            <span className="dag-fail-summary" title={job.error}>
                              {job.error || '节点执行失败'}
                            </span>
                            <div className="dag-fail-actions">
                              <button
                                type="button"
                                className="dag-retry-btn"
                                disabled={retryingJobId === job.jobId}
                                onClick={() => void handleRetryJob(job.jobId)}
                              >
                                {retryingJobId === job.jobId ? '重试中…' : '重试该节点'}
                              </button>
                              <button
                                type="button"
                                className="dag-err-toggle"
                                onClick={() =>
                                  setExpandedErrors((prev) => ({
                                    ...prev,
                                    [job.jobId]: !prev[job.jobId],
                                  }))
                                }
                              >
                                {isErrExpanded ? '收起错误' : '查看错误详情'}
                              </button>
                            </div>
                          </div>
                        )}

                        {isErrExpanded && job.error && (
                          <pre className="dag-error-detail">{job.error}</pre>
                        )}

                        {isExpanded && (
                          <div className="dag-expand-body">
                            {(streamText || norm === 'running') && (
                              <div className="dag-stream-box">
                                <div className="dag-sub-label">流式执行摘要</div>
                                <div className="dag-stream-text">
                                  {streamText || '正在执行中…'}
                                  {norm === 'running' && <span className="dag-cursor" aria-hidden="true" />}
                                </div>
                              </div>
                            )}

                            {toolCalls.length > 0 && (
                              <details className="dag-tools-details">
                                <summary className="dag-sub-label">
                                  工具调用记录（{toolCalls.length}）
                                </summary>
                                <ul className="dag-tools-list">
                                  {toolCalls.map((tc, idx) => (
                                    <li key={idx} className="dag-tool-row">
                                      <span
                                        className={`dag-tool-dot ${tc.status === 'error' ? 'is-err' : 'is-ok'}`}
                                        aria-hidden="true"
                                      />
                                      <span className="dag-tool-name">
                                        {tc.name}({tc.argsSummary || ''})
                                      </span>
                                      {tc.durationMs != null && (
                                        <span className="dag-tool-dur">
                                          {(tc.durationMs / 1000).toFixed(1)}s
                                        </span>
                                      )}
                                    </li>
                                  ))}
                                </ul>
                              </details>
                            )}

                            {outputText && (
                              <div className="dag-output-box">
                                <div className="dag-output-head">
                                  <span className="dag-sub-label">最终产出</span>
                                  <button
                                    type="button"
                                    className="ny-text-btn"
                                    onClick={() => void handleCopy(job.jobId, outputText)}
                                  >
                                    {copiedKey === job.jobId ? '已复制 ✓' : '复制产出'}
                                  </button>
                                </div>
                                <div className="dag-output-content">{outputText}</div>
                              </div>
                            )}
                          </div>
                        )}
                      </div>
                    </div>
                  )
                })}
              </div>
            )}
          </section>

          {/* 4. 时间线与产出沉淀 */}
          <section className="itd-section">
            <div className="itd-section-head">
              <h3 className="itd-section-title">时间线与产出沉淀</h3>
              <span className="itd-mono-meta">{comments.length} 条</span>
            </div>

            {comments.length === 0 ? (
              <div className="itd-empty">暂无时间线记录</div>
            ) : (
              <div className="tl-list">
                {comments.map((c) => (
                  <div key={c.id} className="tl-item">
                    <span className={`tl-dot kind-${c.authorKind}`} aria-hidden="true" />
                    <div className="tl-content">
                      <div className="tl-meta">
                        <span className="tl-author">
                          {c.authorKind === 'owner'
                            ? '你'
                            : c.authorKind === 'system'
                              ? '系统'
                              : c.authorId}
                        </span>
                        <span className="tl-time" title={c.createdAt}>
                          {formatRelativeTime(c.createdAt)}
                        </span>
                      </div>
                      <div className="tl-body">{c.body}</div>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>
        </div>
      </aside>
    </div>
  )
}
