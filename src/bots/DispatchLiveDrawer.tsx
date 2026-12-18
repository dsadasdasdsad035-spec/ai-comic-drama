import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  AlertCircle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock,
  HelpCircle,
  Radio,
  RefreshCw,
  Slash,
  X,
  XCircle,
} from 'lucide-react'
import {
  ensureBotTaskStreamStarted,
  getBotJobDetailApi,
  subscribeBotEventFrames,
} from './botTaskApi'
import type { BotJobDetail } from './botTaskTypes'
import type { GroupToolCallRecord, GroupToolSubCallRecord } from './botP1Types'
import { BotTrajectoryBlock } from './BotTrajectoryBlock'
import { BotMessageRichContent } from './BotMessageRichContent'
import './taskCenterOrca.css'

export interface DispatchLiveDrawerProps {
  jobId: string | null
  onClose: () => void
  botNameHint?: string
  botAvatarHint?: string
  promptHint?: string
}

type NormalizedLiveStatus =
  | 'running'
  | 'completed'
  | 'failed'
  | 'needs_input'
  | 'cancelled'
  | 'pending'

function normalizeLiveStatus(raw?: string | null): NormalizedLiveStatus {
  const s = String(raw || '').trim().toLowerCase()
  if (s === 'running' || s === 'in_progress' || s === 'active') return 'running'
  if (s === 'done' || s === 'completed' || s === 'succeeded' || s === 'ok') return 'completed'
  if (s === 'failed' || s === 'error') return 'failed'
  if (s === 'needs_input' || s === 'needs_you' || s === 'waiting') return 'needs_input'
  if (s === 'cancelled' || s === 'canceled') return 'cancelled'
  return 'pending'
}

const LIVE_STATUS_META: Record<
  NormalizedLiveStatus,
  {
    label: string
    tone: 'accent' | 'ok' | 'danger' | 'warn' | 'muted'
    pulse?: boolean
  }
> = {
  running: { label: '运行中', tone: 'accent', pulse: true },
  completed: { label: '已完成', tone: 'ok' },
  failed: { label: '执行失败', tone: 'danger' },
  needs_input: { label: '待决策', tone: 'warn' },
  cancelled: { label: '已取消', tone: 'muted' },
  pending: { label: '排队中', tone: 'muted' },
}

function formatElapsedMs(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return '0.0s'
  const totalSec = ms / 1000
  if (totalSec < 60) return `${totalSec.toFixed(1)}s`
  const mins = Math.floor(totalSec / 60)
  const remSec = totalSec - mins * 60
  return `${mins}m ${remSec.toFixed(1)}s`
}

function extractResultOutput(detail: BotJobDetail | null): string {
  if (!detail) return ''
  if (typeof detail.result === 'string' && detail.result.trim()) {
    return detail.result
  }
  if (detail.result && typeof detail.result === 'object') {
    const res = detail.result as Record<string, unknown>
    const candidate = res.output ?? res.text ?? res.content ?? res.summary
    if (typeof candidate === 'string' && candidate.trim()) return candidate
  }
  if (typeof detail.summary === 'string' && detail.summary.trim()) {
    return detail.summary
  }
  return ''
}

function normalizeToolCallStatus(raw?: unknown, hasError?: boolean): 'running' | 'success' | 'error' {
  if (hasError) return 'error'
  const s = String(raw || '').trim().toLowerCase()
  if (s === 'running' || s === 'in_progress' || s === 'pending') return 'running'
  if (s === 'error' || s === 'failed') return 'error'
  return 'success'
}

function resolvePayloadCallId(payload: Record<string, unknown>): string {
  const raw = payload.callId ?? payload.toolCallId ?? payload.id
  return typeof raw === 'string' && raw.trim() ? raw.trim() : ''
}

function resolvePayloadToolName(payload: Record<string, unknown>): string {
  const raw = payload.toolName ?? payload.name
  return typeof raw === 'string' && raw.trim() ? raw.trim() : 'tool'
}

function extractSubCalls(payload: Record<string, unknown>): GroupToolSubCallRecord[] | undefined {
  const raw = payload.subCalls ?? payload.sub_calls
  return Array.isArray(raw) ? (raw as GroupToolSubCallRecord[]) : undefined
}

function upsertToolCall(
  prev: GroupToolCallRecord[],
  payload: Record<string, unknown>,
  isResult: boolean,
): GroupToolCallRecord[] {
  const callId = resolvePayloadCallId(payload)
  const toolName = resolvePayloadToolName(payload)
  const description =
    typeof payload.description === 'string' && payload.description.trim()
      ? payload.description.trim()
      : undefined
  const subCalls = extractSubCalls(payload)
  const errorStr =
    typeof payload.error === 'string' && payload.error.trim()
      ? payload.error.trim()
      : payload.ok === false && typeof payload.message === 'string'
        ? payload.message
        : undefined
  const durationMs =
    typeof payload.durationMs === 'number' && Number.isFinite(payload.durationMs)
      ? payload.durationMs
      : typeof payload.duration_ms === 'number' && Number.isFinite(payload.duration_ms)
        ? payload.duration_ms
        : undefined

  let matchIdx = -1
  if (callId) {
    matchIdx = prev.findIndex(
      (c) => c.callId === callId || c.toolCallId === callId || c.id === callId,
    )
  }
  if (matchIdx < 0 && isResult) {
    for (let i = prev.length - 1; i >= 0; i -= 1) {
      const c = prev[i]
      if (c.status === 'running' && (c.toolName === toolName || c.name === toolName)) {
        matchIdx = i
        break
      }
    }
  }

  if (matchIdx >= 0) {
    const existing = prev[matchIdx]
    const nextStatus = isResult
      ? normalizeToolCallStatus(payload.status, Boolean(errorStr || payload.ok === false))
      : existing.status
    const merged: GroupToolCallRecord = {
      ...existing,
      ...(callId ? { callId, id: existing.id || callId } : {}),
      toolName: existing.toolName || toolName,
      name: existing.name || toolName,
      description: description ?? existing.description,
      status: nextStatus,
      ...(payload.args !== undefined ? { args: payload.args } : {}),
      ...(payload.input !== undefined ? { input: payload.input } : {}),
      ...(payload.arguments !== undefined ? { arguments: payload.arguments } : {}),
      ...(payload.result !== undefined ? { result: payload.result } : {}),
      ...(payload.output !== undefined ? { output: payload.output } : {}),
      ...(errorStr ? { error: errorStr } : {}),
      ...(durationMs !== undefined ? { durationMs } : {}),
      ...(typeof payload.finishedAt === 'string' ? { finishedAt: payload.finishedAt } : {}),
      subCalls: subCalls ?? existing.subCalls,
    }
    const copy = prev.slice()
    copy[matchIdx] = merged
    return copy
  }

  const created: GroupToolCallRecord = {
    ...(callId ? { id: callId, callId } : {}),
    toolName,
    name: toolName,
    ...(description ? { description } : {}),
    status: isResult
      ? normalizeToolCallStatus(payload.status, Boolean(errorStr || payload.ok === false))
      : 'running',
    ...(payload.args !== undefined ? { args: payload.args } : {}),
    ...(payload.input !== undefined ? { input: payload.input } : {}),
    ...(payload.arguments !== undefined ? { arguments: payload.arguments } : {}),
    ...(payload.result !== undefined ? { result: payload.result } : {}),
    ...(payload.output !== undefined ? { output: payload.output } : {}),
    ...(errorStr ? { error: errorStr } : {}),
    ...(durationMs !== undefined ? { durationMs } : {}),
    ...(typeof payload.startedAt === 'string' ? { startedAt: payload.startedAt } : {}),
    ...(typeof payload.finishedAt === 'string' ? { finishedAt: payload.finishedAt } : {}),
    ...(subCalls ? { subCalls } : {}),
  }
  return [...prev, created]
}

export const DispatchLiveDrawer: React.FC<DispatchLiveDrawerProps> = ({
  jobId,
  onClose,
  botNameHint,
  botAvatarHint,
  promptHint,
}) => {
  const [detail, setDetail] = useState<BotJobDetail | null>(null)
  const [loading, setLoading] = useState(false)
  const [loadError, setLoadError] = useState('')
  const [streamText, setStreamText] = useState('')
  const [reasoning, setReasoning] = useState('')
  const [toolCalls, setToolCalls] = useState<GroupToolCallRecord[]>([])
  const [promptOpen, setPromptOpen] = useState(true)
  const [nowMs, setNowMs] = useState(() => Date.now())

  const mountStartedRef = useRef<number>(Date.now())
  const activeJobIdRef = useRef<string | null>(jobId)
  activeJobIdRef.current = jobId

  const fetchDetail = useCallback(
    async (targetJobId: string, opts?: { silent?: boolean }) => {
      if (!opts?.silent) {
        setLoading(true)
        setLoadError('')
      }
      try {
        const res = await getBotJobDetailApi(targetJobId)
        if (activeJobIdRef.current !== targetJobId) return
        setDetail(res)
        if (typeof res.streamText === 'string' && res.streamText) {
          setStreamText((prev) => (res.streamText!.length >= prev.length ? res.streamText! : prev))
        }
        if (typeof res.reasoning === 'string' && res.reasoning) {
          setReasoning((prev) => (res.reasoning!.length >= prev.length ? res.reasoning! : prev))
        }
        if (Array.isArray(res.toolCalls) && res.toolCalls.length > 0) {
          setToolCalls((prev) => (res.toolCalls!.length >= prev.length ? res.toolCalls! : prev))
        }
      } catch (e) {
        if (activeJobIdRef.current !== targetJobId) return
        if (!opts?.silent) {
          setLoadError(e instanceof Error ? e.message : String(e))
        }
      } finally {
        if (!opts?.silent && activeJobIdRef.current === targetJobId) {
          setLoading(false)
        }
      }
    },
    [],
  )

  // 初始化加载 & 重置状态
  useEffect(() => {
    if (!jobId) {
      setDetail(null)
      setLoadError('')
      setStreamText('')
      setReasoning('')
      setToolCalls([])
      return
    }
    mountStartedRef.current = Date.now()
    setDetail(null)
    setLoadError('')
    setStreamText('')
    setReasoning('')
    setToolCalls([])
    setPromptOpen(true)
    void fetchDetail(jobId)
  }, [jobId, fetchDetail])

  // SSE 实时直播订阅
  useEffect(() => {
    if (!jobId) return
    ensureBotTaskStreamStarted()
    return subscribeBotEventFrames((frame) => {
      const payload = (frame.payload && typeof frame.payload === 'object'
        ? frame.payload
        : {}) as Record<string, unknown>
      const frameJobId =
        frame.jobId ||
        (typeof payload.jobId === 'string' ? payload.jobId : '') ||
        (typeof payload.id === 'string' ? payload.id : '')
      if (frameJobId !== jobId) return

      const type = frame.eventType || ''

      if (type === 'job.delta' || type === 'job.step.delta') {
        const delta = String(payload.delta ?? payload.text ?? '')
        if (delta) {
          setStreamText((prev) => prev + delta)
        }
        return
      }

      if (type === 'job.reasoning') {
        const delta = String(payload.delta ?? payload.reasoning ?? payload.text ?? '')
        if (delta) {
          setReasoning((prev) => prev + delta)
        }
        return
      }

      if (type === 'job.tool_call') {
        const tcPayload =
          payload.toolCall && typeof payload.toolCall === 'object'
            ? (payload.toolCall as Record<string, unknown>)
            : payload
        setToolCalls((prev) => upsertToolCall(prev, tcPayload, false))
        return
      }

      if (type === 'job.tool_result') {
        const tcPayload =
          payload.toolCall && typeof payload.toolCall === 'object'
            ? (payload.toolCall as Record<string, unknown>)
            : payload
        setToolCalls((prev) => upsertToolCall(prev, tcPayload, true))
        return
      }

      if (type === 'job.status' || type === 'job.completed' || type === 'job.failed') {
        const nextStatus =
          type === 'job.completed'
            ? 'completed'
            : type === 'job.failed'
              ? 'failed'
              : typeof payload.status === 'string'
                ? payload.status
                : undefined
        const nextFinishedAt =
          typeof payload.finishedAt === 'string'
            ? payload.finishedAt
            : type === 'job.completed' || type === 'job.failed'
              ? frame.timestamp || new Date().toISOString()
              : undefined
        const nextError =
          typeof payload.error === 'string' ? payload.error : undefined
        const nextResult = payload.result !== undefined ? payload.result : undefined

        setDetail((prev) => {
          const base: BotJobDetail = prev ?? {
            jobId,
            status: nextStatus || 'running',
          }
          return {
            ...base,
            ...(nextStatus ? { status: nextStatus } : {}),
            ...(nextFinishedAt ? { finishedAt: nextFinishedAt } : {}),
            ...(nextError !== undefined ? { error: nextError } : {}),
            ...(nextResult !== undefined ? { result: nextResult as BotJobDetail['result'] } : {}),
          }
        })

        const normNext = normalizeLiveStatus(nextStatus)
        if (
          type === 'job.completed' ||
          type === 'job.failed' ||
          normNext === 'completed' ||
          normNext === 'failed' ||
          normNext === 'cancelled'
        ) {
          void fetchDetail(jobId, { silent: true })
        }
      }
    })
  }, [jobId, fetchDetail])

  // capture 阶段拦截 Esc，仅关闭本抽屉，不误关底层 ItemDetailDrawer
  useEffect(() => {
    if (!jobId) return
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      e.preventDefault()
      e.stopPropagation()
      onClose()
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [jobId, onClose])

  const normStatus = normalizeLiveStatus(detail?.status)
  const isRunning = normStatus === 'running' || normStatus === 'pending'

  // 运行中实时计时器
  useEffect(() => {
    if (!jobId || !isRunning) return
    setNowMs(Date.now())
    const timer = window.setInterval(() => {
      setNowMs(Date.now())
    }, 200)
    return () => window.clearInterval(timer)
  }, [jobId, isRunning])

  const elapsedText = useMemo(() => {
    if (!isRunning && typeof detail?.durationMs === 'number' && Number.isFinite(detail.durationMs)) {
      return formatElapsedMs(detail.durationMs)
    }
    const startTs = detail?.startedAt ? Date.parse(detail.startedAt) : mountStartedRef.current
    if (!Number.isFinite(startTs)) return ''
    const endTs = !isRunning && detail?.finishedAt ? Date.parse(detail.finishedAt) : nowMs
    if (!Number.isFinite(endTs) || endTs < startTs) return '0.0s'
    return formatElapsedMs(endTs - startTs)
  }, [isRunning, detail?.durationMs, detail?.startedAt, detail?.finishedAt, nowMs])

  if (!jobId) return null

  const statusMeta = LIVE_STATUS_META[normStatus]
  const botDisplayName = detail?.botName || botNameHint || detail?.botId || 'Worker'
  const botAvatar = detail?.botAvatar || botAvatarHint || ''
  const isAvatarUrl = /^(https?:\/\/|\/|data:image\/)/i.test(botAvatar)
  const promptText = detail?.prompt || detail?.task || detail?.spec || promptHint || ''
  const resultOutput = extractResultOutput(detail)
  const displayOutput = streamText || resultOutput
  const errorText = detail?.error || loadError || ''

  const renderStatusIcon = () => {
    if (normStatus === 'running') {
      return <span className="dld-pulse-dot" aria-hidden="true" />
    }
    if (normStatus === 'completed') return <CheckCircle2 size={12} aria-hidden="true" />
    if (normStatus === 'failed') return <XCircle size={12} aria-hidden="true" />
    if (normStatus === 'needs_input') return <HelpCircle size={12} aria-hidden="true" />
    if (normStatus === 'cancelled') return <Slash size={12} aria-hidden="true" />
    return <Clock size={12} aria-hidden="true" />
  }

  return (
    <div
      className="dld-backdrop"
      role="presentation"
      onClick={(e) => {
        e.stopPropagation()
        onClose()
      }}
    >
      <aside
        className="dld-drawer"
        role="dialog"
        aria-modal="true"
        aria-label={`Worker 执行直播：${botDisplayName}`}
        onClick={(e) => e.stopPropagation()}
      >
        {/* 头部 */}
        <header className="dld-header">
          <div className="dld-header-left">
            <span className="dld-avatar" aria-hidden="true">
              {isAvatarUrl ? (
                <img src={botAvatar} alt={botDisplayName} className="dld-avatar-img" />
              ) : (
                botDisplayName.slice(0, 1).toUpperCase()
              )}
            </span>
            <div className="dld-title-group">
              <div className="dld-title-row">
                <h2 className="dld-bot-name" title={botDisplayName}>
                  {botDisplayName}
                </h2>
                <span className={`dld-status-badge tone-${statusMeta.tone}`}>
                  {renderStatusIcon()}
                  <span>{statusMeta.label}</span>
                </span>
              </div>
              <div className="dld-sub-row">
                <Radio size={11} className={isRunning ? 'dld-live-ico is-live' : 'dld-live-ico'} />
                <span className="dld-job-id" title={jobId}>
                  {jobId}
                </span>
                {elapsedText && (
                  <span className="dld-timer" title="执行耗时">
                    <Clock size={11} aria-hidden="true" />
                    <span>{elapsedText}</span>
                  </span>
                )}
              </div>
            </div>
          </div>

          <div className="dld-header-actions">
            <button
              type="button"
              className="dld-icon-btn"
              onClick={() => void fetchDetail(jobId)}
              disabled={loading}
              aria-label="刷新执行状态"
              title="刷新"
            >
              <RefreshCw size={14} className={loading ? 'dld-spin' : ''} />
            </button>
            <button
              type="button"
              className="dld-icon-btn"
              onClick={onClose}
              aria-label="关闭直播抽屉"
              title="关闭 (Esc)"
            >
              <X size={15} />
            </button>
          </div>
        </header>

        {/* 主体内容 */}
        <div className="dld-body">
          {/* 任务说明区（可折叠） */}
          {promptText && (
            <section className="dld-section dld-prompt-card">
              <button
                type="button"
                className="dld-collapse-head"
                onClick={() => setPromptOpen((v) => !v)}
                aria-expanded={promptOpen}
              >
                <span className="dld-collapse-title">
                  {promptOpen ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                  <span>任务说明</span>
                </span>
                <span className="dld-mono-hint">{promptText.length} 字</span>
              </button>
              {promptOpen && <div className="dld-prompt-body">{promptText}</div>}
            </section>
          )}

          {/* 柔和错误提示条 */}
          {errorText && (
            <div className="dld-error-banner" role="alert">
              <AlertCircle size={14} className="dld-error-ico" aria-hidden="true" />
              <div className="dld-error-text">{errorText}</div>
            </div>
          )}

          {/* 实时执行轨迹区 */}
          {(reasoning.trim() || toolCalls.length > 0) && (
            <section className="dld-section">
              <div className="dld-section-label">执行轨迹</div>
              <BotTrajectoryBlock
                reasoning={reasoning}
                toolCalls={toolCalls}
                isStreaming={isRunning}
              />
            </section>
          )}

          {/* 实时输出流区 */}
          <section className="dld-section dld-output-section">
            <div className="dld-section-label">
              <span>实时输出</span>
              {isRunning && <span className="dld-streaming-tag">LIVE</span>}
            </div>
            {displayOutput ? (
              <div className="dld-output-card">
                <BotMessageRichContent content={displayOutput} members={[]} />
                {isRunning && <span className="dld-stream-cursor" aria-hidden="true" />}
              </div>
            ) : (
              <div className="dld-empty-output">
                {loading
                  ? '正在加载执行详情…'
                  : isRunning
                    ? 'Worker 正在执行中，等待实时输出…'
                    : '暂无输出内容'}
                {isRunning && <span className="dld-stream-cursor" aria-hidden="true" />}
              </div>
            )}
          </section>
        </div>
      </aside>
    </div>
  )
}

export default DispatchLiveDrawer
