import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  ChevronDown,
  ChevronRight,
  Clock,
  GitBranch,
  MessageSquare,
  Radio,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
} from 'lucide-react'
import {
  ensureBotTaskStreamStarted,
  formatRelativeTime,
  subscribeBotEventFrames,
} from './botTaskApi'
import {
  getOrchRunDetailApi,
  listOrchRunsApi,
  resolveOrchGateApi,
  retryOrchTaskApi,
} from './orchApi'
import type {
  OrchGate,
  OrchMessage,
  OrchMessageType,
  OrchRun,
  OrchRunDetail,
  OrchTask,
  OrchTaskStatus,
} from './orchTypes'
import './taskCenterOrca.css'

export interface OrchRunPanelProps {
  itemId: number | string
  onOpenDispatch?: (dispatchId: string) => void
}

type StatusTone = 'muted' | 'accent' | 'warn' | 'ok' | 'danger'

interface StatusMeta {
  label: string
  icon: string
  tone: StatusTone
  spin?: boolean
}

const RUN_STATUS_META: Record<string, StatusMeta> = {
  pending: { label: '待启动', icon: '○', tone: 'muted' },
  running: { label: '编排中', icon: '◌', tone: 'accent', spin: true },
  waiting_gate: { label: '等待拍板', icon: '●', tone: 'warn' },
  paused: { label: '已暂停', icon: '⏸', tone: 'muted' },
  completed: { label: '已完成', icon: '✓', tone: 'ok' },
  failed: { label: '已失败', icon: '✕', tone: 'danger' },
  cancelled: { label: '已取消', icon: '⊘', tone: 'muted' },
}

const TASK_STATUS_META: Record<OrchTaskStatus, StatusMeta> = {
  pending: { label: '待就绪', icon: '○', tone: 'muted' },
  ready: { label: '已就绪', icon: '◇', tone: 'accent' },
  dispatched: { label: '执行中', icon: '◌', tone: 'accent', spin: true },
  blocked: { label: '已阻塞', icon: '!', tone: 'warn' },
  completed: { label: '已完成', icon: '✓', tone: 'ok' },
  failed: { label: '已失败', icon: '✕', tone: 'danger' },
  circuit_broken: { label: '已熔断', icon: '⚡', tone: 'danger' },
}

const MSG_TYPE_META: Record<OrchMessageType, { label: string; tone: StatusTone }> = {
  worker_done: { label: '完成回报', tone: 'ok' },
  heartbeat: { label: '心跳', tone: 'muted' },
  escalation: { label: '升级告警', tone: 'danger' },
  question: { label: '提问', tone: 'warn' },
  decision_gate: { label: '决策门', tone: 'warn' },
  status: { label: '状态', tone: 'accent' },
}

interface LayeredTask {
  task: OrchTask
  level: number
}

function sortTasksByLayer(tasks: OrchTask[]): LayeredTask[] {
  if (tasks.length === 0) return []
  const byKey = new Map<string, OrchTask>()
  const indexMap = new Map<string, number>()
  tasks.forEach((t, idx) => {
    byKey.set(t.taskKey, t)
    byKey.set(t.taskId, t)
    indexMap.set(t.taskId, idx)
  })

  const memo = new Map<string, number>()
  const visiting = new Set<string>()

  const getLevel = (task: OrchTask): number => {
    if (memo.has(task.taskId)) return memo.get(task.taskId)!
    if (visiting.has(task.taskId)) return 0
    visiting.add(task.taskId)
    let maxDep = -1
    for (const dep of task.dependsOn) {
      const parent = byKey.get(dep)
      if (parent && parent.taskId !== task.taskId) {
        maxDep = Math.max(maxDep, getLevel(parent))
      }
    }
    visiting.delete(task.taskId)
    const lv = maxDep + 1
    memo.set(task.taskId, lv)
    return lv
  }

  return tasks
    .map((task) => ({ task, level: getLevel(task) }))
    .sort((a, b) => {
      if (a.level !== b.level) return a.level - b.level
      return (indexMap.get(a.task.taskId) ?? 0) - (indexMap.get(b.task.taskId) ?? 0)
    })
}

function formatDeadline(iso?: string | null): string {
  if (!iso) return ''
  const ts = Date.parse(iso)
  if (!Number.isFinite(ts)) return iso
  const diffSec = Math.floor((ts - Date.now()) / 1000)
  if (diffSec <= 0) return '已到期'
  if (diffSec < 60) return `${diffSec}s 后截止`
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m 后截止`
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}h 后截止`
  return `${Math.floor(diffSec / 86400)}d 后截止`
}

export default function OrchRunPanel({ itemId, onOpenDispatch }: OrchRunPanelProps) {
  const [runs, setRuns] = useState<OrchRun[]>([])
  const [selectedRunId, setSelectedRunId] = useState<string | null>(null)
  const [detail, setDetail] = useState<OrchRunDetail | null>(null)
  const [initialLoaded, setInitialLoaded] = useState(false)
  const [refreshing, setRefreshing] = useState(false)
  const [error, setError] = useState('')

  // Gate 拍板状态
  const [gateDrafts, setGateDrafts] = useState<Record<string, string>>({})
  const [resolvingGateId, setResolvingGateId] = useState<string | null>(null)

  // Task 重试防重
  const [retryingTaskId, setRetryingTaskId] = useState<string | null>(null)

  // 异步消息流折叠状态（默认折叠）
  const [messagesOpen, setMessagesOpen] = useState(false)

  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const selectedRunIdRef = useRef<string | null>(null)
  selectedRunIdRef.current = selectedRunId

  const loadRunDetail = useCallback(async (runId: string, opts?: { silent?: boolean }) => {
    if (!opts?.silent) setRefreshing(true)
    try {
      const next = await getOrchRunDetailApi(runId)
      setDetail(next)
      setError('')
    } catch (e) {
      if (!opts?.silent) {
        setError(e instanceof Error ? e.message : String(e))
      }
    } finally {
      if (!opts?.silent) setRefreshing(false)
    }
  }, [])

  const loadRuns = useCallback(
    async (opts?: { silent?: boolean }) => {
      if (!opts?.silent) setRefreshing(true)
      try {
        const list = await listOrchRunsApi(itemId)
        setRuns(list)
        if (list.length === 0) {
          setSelectedRunId(null)
          setDetail(null)
          setError('')
          return
        }
        const curId = selectedRunIdRef.current
        const targetId =
          curId && list.some((r) => r.runId === curId) ? curId : list[0].runId
        setSelectedRunId(targetId)
        const nextDetail = await getOrchRunDetailApi(targetId)
        setDetail(nextDetail)
        setError('')
      } catch (e) {
        if (!opts?.silent) {
          setError(e instanceof Error ? e.message : String(e))
        }
      } finally {
        setInitialLoaded(true)
        if (!opts?.silent) setRefreshing(false)
      }
    },
    [itemId],
  )

  useEffect(() => {
    setInitialLoaded(false)
    setRuns([])
    setSelectedRunId(null)
    setDetail(null)
    setError('')
    void loadRuns()
  }, [itemId, loadRuns])

  // 订阅 /api/bots/events SSE，收到 orch.* 或 job.* 事件时防抖静默刷新
  useEffect(() => {
    ensureBotTaskStreamStarted()
    const unsub = subscribeBotEventFrames((frame) => {
      const ev = frame.eventType || ''
      if (ev === 'job.step.delta') return
      const isOrchOrJob = ev.startsWith('orch.') || ev.startsWith('job.')
      if (!isOrchOrJob) return
      if (debounceRef.current) clearTimeout(debounceRef.current)
      debounceRef.current = setTimeout(() => {
        debounceRef.current = null
        const curRunId = selectedRunIdRef.current
        if (curRunId) {
          void loadRunDetail(curRunId, { silent: true })
        } else {
          void loadRuns({ silent: true })
        }
      }, 260)
    })
    return () => {
      unsub()
      if (debounceRef.current) {
        clearTimeout(debounceRef.current)
        debounceRef.current = null
      }
    }
  }, [loadRunDetail, loadRuns])

  const handleSelectRun = (runId: string) => {
    if (runId === selectedRunId) return
    setSelectedRunId(runId)
    void loadRunDetail(runId)
  }

  const handleResolveGate = async (gate: OrchGate, resolutionText: string) => {
    const val = resolutionText.trim()
    if (!val || resolvingGateId) return
    setResolvingGateId(gate.gateId)
    setError('')
    try {
      await resolveOrchGateApi(gate.gateId, val, 'owner')
      setGateDrafts((prev) => {
        const next = { ...prev }
        delete next[gate.gateId]
        return next
      })
      if (selectedRunId) {
        await loadRunDetail(selectedRunId)
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setResolvingGateId(null)
    }
  }

  const handleRetryTask = async (task: OrchTask) => {
    if (retryingTaskId) return
    setRetryingTaskId(task.taskId)
    setError('')
    try {
      await retryOrchTaskApi(task.taskId)
      if (selectedRunId) {
        await loadRunDetail(selectedRunId)
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setRetryingTaskId(null)
    }
  }

  const activeRun = detail?.run ?? runs.find((r) => r.runId === selectedRunId) ?? null
  const layeredTasks = useMemo(
    () => sortTasksByLayer(detail?.tasks || []),
    [detail?.tasks],
  )
  const gates = detail?.gates || []
  const pendingGates = useMemo(
    () => gates.filter((g) => g.status === 'pending'),
    [gates],
  )
  const settledGates = useMemo(
    () => gates.filter((g) => g.status !== 'pending'),
    [gates],
  )
  const messages = detail?.messages || []

  // 无关联 Run 时静默返回 null，不破坏普通 Item 的视觉简洁度
  if (!initialLoaded || runs.length === 0 || !activeRun) {
    return null
  }

  const runMeta = RUN_STATUS_META[activeRun.status] || {
    label: activeRun.status || '未知',
    icon: '○',
    tone: 'muted' as StatusTone,
  }
  const completedTaskCount = layeredTasks.filter((x) => x.task.status === 'completed').length

  return (
    <section className="itd-section orch-panel" aria-label="持久编排视图">
      {/* 顶部多 Run 轻量切换条 */}
      {runs.length > 1 && (
        <div className="orch-run-tabs" role="tablist" aria-label="切换编排运行">
          {runs.map((r, idx) => {
            const isSelected = r.runId === activeRun.runId
            const meta = RUN_STATUS_META[r.status] || { label: r.status, icon: '○', tone: 'muted' }
            return (
              <button
                key={r.runId}
                type="button"
                role="tab"
                aria-selected={isSelected}
                className={`orch-run-tab ${isSelected ? 'is-active' : ''}`}
                onClick={() => handleSelectRun(r.runId)}
                title={r.objective}
              >
                <span className={`orch-tab-dot tone-${meta.tone}`} aria-hidden="true" />
                <span className="orch-tab-label">Run #{runs.length - idx}</span>
              </button>
            )
          })}
        </div>
      )}

      {/* Run 头部 */}
      <div className="orch-header">
        <div className="orch-header-top">
          <div className="orch-header-title-row">
            <GitBranch size={14} className="orch-header-ico" aria-hidden="true" />
            <h3 className="itd-section-title">持久编排</h3>
            <span className={`orch-badge tone-${runMeta.tone}`}>
              <span className={runMeta.spin ? 'it-badge-ico is-spin' : 'it-badge-ico'} aria-hidden="true">
                {runMeta.icon}
              </span>
              <span>{runMeta.label}</span>
            </span>
          </div>
          <div className="orch-header-meta">
            <span className="orch-gen-pill" title="Consumer Generation（围栏代数）">
              gen {activeRun.consumerGeneration}
            </span>
            <button
              type="button"
              className="orch-refresh-btn"
              disabled={refreshing}
              onClick={() => void loadRunDetail(activeRun.runId)}
              aria-label="刷新编排状态"
              title="刷新编排状态"
            >
              <RefreshCw size={12} className={refreshing ? 'orch-spin' : ''} aria-hidden="true" />
            </button>
          </div>
        </div>
        <p className="orch-objective">{activeRun.objective}</p>
      </div>

      {error && (
        <div className="orch-error-banner" role="alert">
          <span aria-hidden="true">✕</span>
          <span>{error}</span>
        </div>
      )}

      {/* Decision Gate 拍板区（置顶高亮） */}
      {gates.length > 0 && (
        <div className="orch-gates-wrap">
          {pendingGates.map((gate) => {
            const draft = gateDrafts[gate.gateId] ?? ''
            const busy = resolvingGateId === gate.gateId
            const deadlineLabel = formatDeadline(gate.deadlineAt)
            return (
              <div key={gate.gateId} className="orch-gate-card is-pending" role="region" aria-label={`待拍板：${gate.title}`}>
                <div className="orch-gate-head">
                  <span className="orch-badge tone-warn">
                    <ShieldAlert size={11} aria-hidden="true" />
                    <span>待拍板</span>
                  </span>
                  <span className="orch-gate-title">{gate.title}</span>
                  {deadlineLabel && (
                    <span className="orch-gate-deadline" title={gate.deadlineAt || ''}>
                      <Clock size={11} aria-hidden="true" />
                      <span>{deadlineLabel}</span>
                    </span>
                  )}
                </div>
                {gate.question && <p className="orch-gate-question">{gate.question}</p>}

                {gate.options.length > 0 && (
                  <div className="orch-gate-options">
                    {gate.options.map((opt) => (
                      <button
                        key={opt.value}
                        type="button"
                        className="orch-gate-opt-btn"
                        disabled={Boolean(resolvingGateId)}
                        onClick={() => void handleResolveGate(gate, opt.value)}
                        title={opt.description || opt.label}
                      >
                        {busy ? '提交中…' : opt.label}
                      </button>
                    ))}
                  </div>
                )}

                <div className="orch-gate-custom">
                  <input
                    type="text"
                    className="orch-gate-input"
                    placeholder="输入自定义拍板意见…"
                    value={draft}
                    disabled={Boolean(resolvingGateId)}
                    onChange={(e) =>
                      setGateDrafts((prev) => ({ ...prev, [gate.gateId]: e.target.value }))
                    }
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && draft.trim()) {
                        e.preventDefault()
                        void handleResolveGate(gate, draft)
                      }
                    }}
                  />
                  <button
                    type="button"
                    className="orch-gate-submit-btn"
                    disabled={Boolean(resolvingGateId) || !draft.trim()}
                    onClick={() => void handleResolveGate(gate, draft)}
                  >
                    {busy ? '提交中' : '拍板'}
                  </button>
                </div>
              </div>
            )
          })}

          {settledGates.map((gate) => {
            const isTimeout = gate.status === 'timeout'
            return (
              <div key={gate.gateId} className="orch-gate-settled">
                <span className={`orch-badge tone-${isTimeout ? 'danger' : 'ok'}`}>
                  <span aria-hidden="true">{isTimeout ? '⏱' : '✓'}</span>
                  <span>{isTimeout ? '已超时' : '已拍板'}</span>
                </span>
                <span className="orch-gate-settled-title" title={gate.title}>
                  {gate.title}
                </span>
                {gate.resolution && (
                  <span className="orch-gate-settled-res" title={gate.resolution}>
                    → {gate.resolution}
                  </span>
                )}
                {gate.resolvedBy && (
                  <span className="orch-gate-settled-by">{gate.resolvedBy}</span>
                )}
              </div>
            )
          })}
        </div>
      )}

      {/* Task 依赖图与状态列表 */}
      <div className="orch-tasks-block">
        <div className="orch-subhead">
          <span className="orch-subhead-title">任务依赖与状态</span>
          <span className="orch-mono-meta">
            {completedTaskCount} / {layeredTasks.length}
          </span>
        </div>

        {layeredTasks.length === 0 ? (
          <div className="orch-empty">暂无编排子任务</div>
        ) : (
          <div className="orch-task-list">
            {layeredTasks.map(({ task, level }) => {
              const meta = TASK_STATUS_META[task.status] || TASK_STATUS_META.pending
              const canRetry = task.status === 'failed' || task.status === 'circuit_broken'
              const isRetrying = retryingTaskId === task.taskId
              const indentPx = Math.min(level, 4) * 12

              return (
                <div
                  key={task.taskId}
                  className={`orch-task-card tone-${meta.tone}`}
                  style={indentPx > 0 ? { marginLeft: `${indentPx}px` } : undefined}
                >
                  <div className="orch-task-row">
                    <span className={`orch-badge tone-${meta.tone}`}>
                      <span
                        className={meta.spin ? 'it-badge-ico is-spin' : 'it-badge-ico'}
                        aria-hidden="true"
                      >
                        {meta.icon}
                      </span>
                      <span>{meta.label}</span>
                    </span>

                    <span className="orch-task-title" title={task.title}>
                      {task.title}
                    </span>

                    <span className="orch-task-attempts" title="重试次数 / 最大重试次数">
                      {task.attemptCount}/{task.maxAttempts}
                    </span>
                  </div>

                  <div className="orch-task-meta-row">
                    <span className="orch-task-key">{task.taskKey}</span>
                    {task.botId && <span className="orch-task-bot">@{task.botId}</span>}
                    {task.dependsOn.length > 0 && (
                      <div className="orch-deps-tags" aria-label="前置依赖">
                        {task.dependsOn.map((dep) => (
                          <span key={dep} className="orch-dep-tag">
                            ← {dep}
                          </span>
                        ))}
                      </div>
                    )}

                    <div className="orch-task-actions">
                      {task.activeDispatchId && onOpenDispatch && (
                        <button
                          type="button"
                          className="orch-dispatch-pill"
                          onClick={() => onOpenDispatch(task.activeDispatchId!)}
                          title={`查看实时执行：${task.activeDispatchId}`}
                        >
                          <Radio size={11} aria-hidden="true" />
                          <span>执行直播</span>
                        </button>
                      )}
                      {canRetry && (
                        <button
                          type="button"
                          className="orch-retry-btn"
                          disabled={Boolean(retryingTaskId)}
                          onClick={() => void handleRetryTask(task)}
                        >
                          <RotateCcw size={11} aria-hidden="true" />
                          <span>{isRetrying ? '重试中…' : '重试'}</span>
                        </button>
                      )}
                    </div>
                  </div>

                  {task.error && (
                    <div className="orch-task-err" title={task.error}>
                      {task.error}
                    </div>
                  )}
                </div>
              )
            })}
          </div>
        )}
      </div>

      {/* 异步消息流（可折叠） */}
      <div className="orch-messages-block">
        <button
          type="button"
          className="orch-messages-toggle"
          aria-expanded={messagesOpen}
          onClick={() => setMessagesOpen((v) => !v)}
        >
          {messagesOpen ? (
            <ChevronDown size={13} aria-hidden="true" />
          ) : (
            <ChevronRight size={13} aria-hidden="true" />
          )}
          <MessageSquare size={12} aria-hidden="true" />
          <span>异步消息流</span>
          <span className="orch-mono-meta">{messages.length} 条</span>
        </button>

        {messagesOpen && (
          <div className="orch-messages-list">
            {messages.length === 0 ? (
              <div className="orch-empty">暂无编排消息</div>
            ) : (
              messages.map((msg: OrchMessage) => {
                const typeMeta = MSG_TYPE_META[msg.type] || MSG_TYPE_META.status
                const isUrgent = msg.priority === 'urgent'
                const isHigh = msg.priority === 'high'
                return (
                  <div
                    key={msg.messageId}
                    className={`orch-msg-row ${isUrgent ? 'is-urgent' : isHigh ? 'is-high' : ''}`}
                  >
                    <div className="orch-msg-head">
                      <span className={`orch-badge tone-${typeMeta.tone}`}>{typeMeta.label}</span>
                      {(isUrgent || isHigh) && (
                        <span className={`orch-priority-pill ${isUrgent ? 'is-urgent' : 'is-high'}`}>
                          {isUrgent ? 'URGENT' : 'HIGH'}
                        </span>
                      )}
                      {(msg.fromActor || msg.toActor) && (
                        <span className="orch-msg-route">
                          {msg.fromActor || 'system'} → {msg.toActor || 'coordinator'}
                        </span>
                      )}
                      {msg.createdAt && (
                        <span className="orch-msg-time" title={msg.createdAt}>
                          {formatRelativeTime(msg.createdAt)}
                        </span>
                      )}
                    </div>
                    {msg.summary && <div className="orch-msg-summary">{msg.summary}</div>}
                  </div>
                )
              })
            )}
          </div>
        )}
      </div>
    </section>
  )
}
