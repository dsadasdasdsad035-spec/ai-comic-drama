import React, { useMemo, useState } from 'react'
import {
  Brain,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Loader2,
  Wrench,
  XCircle,
} from 'lucide-react'
import type { GroupToolCallRecord } from './botP1Types'

export interface BotTrajectoryBlockProps {
  reasoning?: string
  toolCalls?: GroupToolCallRecord[]
  isStreaming?: boolean
}

function formatDurationMs(ms?: number): string {
  if (typeof ms !== 'number' || !Number.isFinite(ms) || ms < 0) return ''
  if (ms < 1000) return `${Math.round(ms)}ms`
  return `${(ms / 1000).toFixed(ms >= 10_000 ? 1 : 2)}s`
}

function formatPayload(value: unknown): string {
  if (value === undefined) return ''
  if (typeof value === 'string') {
    const trimmed = value.trim()
    if (
      (trimmed.startsWith('{') && trimmed.endsWith('}')) ||
      (trimmed.startsWith('[') && trimmed.endsWith(']'))
    ) {
      try {
        return JSON.stringify(JSON.parse(trimmed), null, 2)
      } catch {
        return value
      }
    }
    return value
  }
  try {
    return JSON.stringify(value, null, 2)
  } catch {
    return String(value)
  }
}

function resolveToolName(call: GroupToolCallRecord): string {
  const raw = call.toolName ?? call.name
  if (typeof raw === 'string' && raw.trim()) return raw.trim()
  return 'tool'
}

function resolveCallId(call: GroupToolCallRecord, fallbackIndex: number): string {
  const raw = call.callId ?? call.toolCallId ?? call.id
  if (typeof raw === 'string' && raw.trim()) return raw.trim()
  return `${resolveToolName(call)}-${fallbackIndex}`
}

const ToolCallCard: React.FC<{ call: GroupToolCallRecord }> = ({ call }) => {
  const [expanded, setExpanded] = useState(false)

  const toolName = resolveToolName(call)
  const inputVal =
    call.args !== undefined
      ? call.args
      : call.input !== undefined
        ? call.input
        : call.arguments
  const outputVal = call.result !== undefined ? call.result : call.output
  const formattedInput = useMemo(() => formatPayload(inputVal), [inputVal])
  const formattedOutput = useMemo(
    () => (call.error ? call.error : formatPayload(outputVal)),
    [call.error, outputVal],
  )
  const durationText = formatDurationMs(call.durationMs)
  const hasDetails = Boolean(formattedInput || formattedOutput)

  const statusMeta =
    call.status === 'running'
      ? { cls: 'is-running', label: '运行中', icon: <Loader2 size={12} className="bp2-spin" /> }
      : call.status === 'error'
        ? { cls: 'is-error', label: '失败', icon: <XCircle size={12} /> }
        : { cls: 'is-success', label: '成功', icon: <CheckCircle2 size={12} /> }

  return (
    <div className={`bot-traj-tool-card ${statusMeta.cls}`}>
      <button
        type="button"
        className="bot-traj-tool-head"
        onClick={() => hasDetails && setExpanded((v) => !v)}
        aria-expanded={expanded}
        disabled={!hasDetails}
      >
        <span className="bot-traj-tool-left">
          <Wrench size={12} className="bot-traj-tool-ico" />
          <span className="bot-traj-tool-name bp2-mono">{toolName}</span>
        </span>
        <span className="bot-traj-tool-right">
          <span className={`bot-traj-status-badge ${statusMeta.cls}`}>
            {statusMeta.icon}
            <span>{statusMeta.label}</span>
          </span>
          {durationText && <span className="bot-traj-duration bp2-mono">{durationText}</span>}
          {hasDetails && (
            <span className="bot-traj-chevron" aria-hidden="true">
              {expanded ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
            </span>
          )}
        </span>
      </button>

      {expanded && hasDetails && (
        <div className="bot-traj-tool-body">
          {formattedInput && (
            <div className="bot-traj-io-section">
              <div className="bot-traj-io-label">入参</div>
              <pre className="bot-traj-io-pre bp2-mono">{formattedInput}</pre>
            </div>
          )}
          {formattedOutput && (
            <div className={`bot-traj-io-section ${call.error ? 'is-error' : ''}`}>
              <div className="bot-traj-io-label">{call.error ? '错误' : '出参'}</div>
              <pre className="bot-traj-io-pre bp2-mono">{formattedOutput}</pre>
            </div>
          )}
        </div>
      )}
    </div>
  )
}

export const BotTrajectoryBlock: React.FC<BotTrajectoryBlockProps> = React.memo(
  ({ reasoning, toolCalls, isStreaming = false }) => {
    const trimmedReasoning = typeof reasoning === 'string' ? reasoning.trim() : ''
    const safeToolCalls = Array.isArray(toolCalls) ? toolCalls : []
    const [reasoningOpen, setReasoningOpen] = useState<boolean>(isStreaming)
    const [userToggled, setUserToggled] = useState(false)
    const [toolsOpen, setToolsOpen] = useState(false)

    const isReasoningExpanded = userToggled ? reasoningOpen : isStreaming || reasoningOpen

    const toolsSummary = useMemo(() => {
      const total = safeToolCalls.length
      if (total === 0) return null
      let runningCount = 0
      let errorCount = 0
      let totalDurationMs = 0
      let hasDuration = false
      const uniqueNames: string[] = []
      const seenNames = new Set<string>()
      for (const call of safeToolCalls) {
        const name = resolveToolName(call)
        if (!seenNames.has(name)) {
          seenNames.add(name)
          uniqueNames.push(name)
        }
        if (call.status === 'running') runningCount += 1
        else if (call.status === 'error') errorCount += 1
        if (typeof call.durationMs === 'number' && Number.isFinite(call.durationMs) && call.durationMs >= 0) {
          totalDurationMs += call.durationMs
          hasDuration = true
        }
      }
      const doneCount = total - runningCount
      const status =
        runningCount > 0 ? 'running' : errorCount > 0 ? 'error' : 'success'
      const title =
        runningCount > 0
          ? `调用工具中 · ${doneCount}/${total}`
          : `工具调用 · ${total} 项`
      const previewNames = uniqueNames.slice(0, 3)
      const extraNameCount = Math.max(0, uniqueNames.length - previewNames.length)
      const namesPreview =
        previewNames.length > 0
          ? `${previewNames.join('、')}${extraNameCount > 0 ? ` +${extraNameCount}` : ''}`
          : ''
      const namesTooltip = uniqueNames.join(', ')
      const durationText = hasDuration ? formatDurationMs(totalDurationMs) : ''
      const statusMeta =
        status === 'running'
          ? { cls: 'is-running', label: '运行中', icon: <Loader2 size={12} className="bp2-spin" /> }
          : status === 'error'
            ? { cls: 'is-error', label: '异常', icon: <XCircle size={12} /> }
            : { cls: 'is-success', label: '成功', icon: <CheckCircle2 size={12} /> }
      return { title, namesPreview, namesTooltip, durationText, statusMeta }
    }, [safeToolCalls])

    if (!trimmedReasoning && safeToolCalls.length === 0) {
      return null
    }

    const handleToggleReasoning = () => {
      setUserToggled(true)
      setReasoningOpen((prev) => !(userToggled ? prev : isStreaming || prev))
    }

    return (
      <div className="bot-traj-block">
        {trimmedReasoning && (
          <div className={`bot-traj-reasoning ${isStreaming ? 'is-streaming' : ''}`}>
            <button
              type="button"
              className="bot-traj-reasoning-head"
              onClick={handleToggleReasoning}
              aria-expanded={isReasoningExpanded}
            >
              <span className="bot-traj-reasoning-title">
                <Brain size={13} className="bot-traj-brain-ico" />
                <span>{isStreaming ? '思考中…' : '思考过程'}</span>
                {isStreaming && <span className="bot-traj-thinking-dot" aria-hidden="true" />}
              </span>
              <span className="bot-traj-reasoning-meta">
                <span className="bp2-mono">{trimmedReasoning.length} 字</span>
                {isReasoningExpanded ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
              </span>
            </button>
            {isReasoningExpanded && (
              <div className="bot-traj-reasoning-body">{trimmedReasoning}</div>
            )}
          </div>
        )}

        {toolsSummary && (
          <div className={`bot-traj-tools-group ${toolsSummary.statusMeta.cls}`}>
            <button
              type="button"
              className="bot-traj-tools-summary"
              onClick={() => setToolsOpen((v) => !v)}
              aria-expanded={toolsOpen}
            >
              <span className="bot-traj-tools-summary-left">
                <span className="bot-traj-chevron" aria-hidden="true">
                  {toolsOpen ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                </span>
                <Wrench size={12} className="bot-traj-tool-ico" />
                <span className="bot-traj-tools-summary-title">{toolsSummary.title}</span>
                {toolsSummary.namesPreview && (
                  <span
                    className="bot-traj-tools-summary-names bp2-mono"
                    title={toolsSummary.namesTooltip}
                    style={{
                      opacity: 0.75,
                      fontSize: '0.9em',
                      marginLeft: 6,
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      whiteSpace: 'nowrap',
                      maxWidth: 260,
                    }}
                  >
                    {toolsSummary.namesPreview}
                  </span>
                )}
              </span>
              <span className="bot-traj-tools-summary-right">
                <span className={`bot-traj-status-badge ${toolsSummary.statusMeta.cls}`}>
                  {toolsSummary.statusMeta.icon}
                  <span>{toolsSummary.statusMeta.label}</span>
                </span>
                {toolsSummary.durationText && (
                  <span className="bot-traj-duration bp2-mono">{toolsSummary.durationText}</span>
                )}
              </span>
            </button>
            {toolsOpen && (
              <div className="bot-traj-tools" role="list" aria-label="工具调用记录">
                {safeToolCalls.map((call, idx) => (
                  <ToolCallCard
                    key={resolveCallId(call, idx)}
                    call={call}
                  />
                ))}
              </div>
            )}
          </div>
        )}
      </div>
    )
  },
)

BotTrajectoryBlock.displayName = 'BotTrajectoryBlock'
