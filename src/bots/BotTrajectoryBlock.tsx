import React, { useMemo, useState } from 'react'
import {
  ArrowUpRight,
  Brain,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  LayoutGrid,
  Loader2,
  Wrench,
  XCircle,
} from 'lucide-react'
import type { GroupToolCallRecord, GroupToolSubCallRecord } from './botP1Types'
import { openStoryboardGridInCanvas } from '../shell/route'
import '../storyboardGrid.css'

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

function resolveRawToolName(call: GroupToolCallRecord): string {
  const raw = call.toolName ?? call.name
  if (typeof raw === 'string' && raw.trim()) return raw.trim()
  return 'tool'
}

function parseInputObject(value: unknown): Record<string, unknown> | null {
  if (!value) return null
  if (typeof value === 'object' && !Array.isArray(value)) {
    return value as Record<string, unknown>
  }
  if (typeof value === 'string') {
    const trimmed = value.trim()
    if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
      try {
        const parsed = JSON.parse(trimmed)
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          return parsed as Record<string, unknown>
        }
      } catch {
        return null
      }
    }
  }
  return null
}

function resolveRunCodeDescription(call: GroupToolCallRecord): string {
  if (typeof call.description === 'string' && call.description.trim()) {
    return call.description.trim()
  }
  const candidates = [call.args, call.input, call.arguments]
  for (const candidate of candidates) {
    const obj = parseInputObject(candidate)
    if (obj && typeof obj.description === 'string' && obj.description.trim()) {
      return obj.description.trim()
    }
  }
  return ''
}

function resolveToolName(call: GroupToolCallRecord): string {
  const rawName = resolveRawToolName(call)
  if (rawName === 'run_code') {
    const desc = resolveRunCodeDescription(call)
    if (desc) return desc
  }
  return rawName
}

function resolveCallId(call: GroupToolCallRecord, fallbackIndex: number): string {
  const raw = call.callId ?? call.toolCallId ?? call.id
  if (typeof raw === 'string' && raw.trim()) return raw.trim()
  return `${resolveToolName(call)}-${fallbackIndex}`
}

function resolveSubCallName(sub: GroupToolSubCallRecord): string {
  const raw = sub.toolName ?? sub.name
  if (typeof raw === 'string' && raw.trim()) return raw.trim()
  return 'tool'
}

function resolveSubCallId(sub: GroupToolSubCallRecord, fallbackIndex: number): string {
  const raw = sub.callId ?? sub.toolCallId ?? sub.id
  if (typeof raw === 'string' && raw.trim()) return raw.trim()
  return `${resolveSubCallName(sub)}-${fallbackIndex}`
}

function resolveSubCallStatus(sub: GroupToolSubCallRecord): 'running' | 'success' | 'error' {
  const raw = typeof sub.status === 'string' ? sub.status.toLowerCase() : ''
  if (raw === 'running') return 'running'
  if (sub.error || sub.ok === false || raw === 'error' || raw === 'failed') return 'error'
  return 'success'
}

const SubCallItem: React.FC<{ sub: GroupToolSubCallRecord }> = ({ sub }) => {
  const [expanded, setExpanded] = useState(false)
  const subName = resolveSubCallName(sub)
  const subStatus = resolveSubCallStatus(sub)
  const inputVal =
    sub.args !== undefined
      ? sub.args
      : sub.input !== undefined
        ? sub.input
        : sub.arguments
  const outputVal = sub.result !== undefined ? sub.result : sub.output
  const formattedInput = useMemo(() => formatPayload(inputVal), [inputVal])
  const formattedOutput = useMemo(
    () => (sub.error ? sub.error : formatPayload(outputVal)),
    [sub.error, outputVal],
  )
  const durationText = formatDurationMs(sub.durationMs)
  const hasDetails = Boolean(formattedInput || formattedOutput)

  const statusMeta =
    subStatus === 'running'
      ? { cls: 'is-running', label: '运行中', icon: <Loader2 size={11} className="bp2-spin" /> }
      : subStatus === 'error'
        ? { cls: 'is-error', label: '失败', icon: <XCircle size={11} /> }
        : { cls: 'is-success', label: '成功', icon: <CheckCircle2 size={11} /> }

  return (
    <div className={`bot-traj-subcall-card ${statusMeta.cls}`}>
      <button
        type="button"
        className="bot-traj-subcall-head"
        onClick={() => hasDetails && setExpanded((v) => !v)}
        aria-expanded={expanded}
        disabled={!hasDetails}
      >
        <span className="bot-traj-tool-left">
          <Wrench size={11} className="bot-traj-tool-ico" />
          <span className="bot-traj-subcall-name bp2-mono" title={subName}>
            {subName}
          </span>
        </span>
        <span className="bot-traj-tool-right">
          <span className={`bot-traj-status-badge ${statusMeta.cls}`}>
            {statusMeta.icon}
            <span>{statusMeta.label}</span>
          </span>
          {durationText && <span className="bot-traj-duration bp2-mono">{durationText}</span>}
          {hasDetails && (
            <span className="bot-traj-chevron" aria-hidden="true">
              {expanded ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
            </span>
          )}
        </span>
      </button>

      {expanded && hasDetails && (
        <div className="bot-traj-subcall-body">
          {formattedInput && (
            <div className="bot-traj-io-section">
              <div className="bot-traj-io-label">入参</div>
              <pre className="bot-traj-io-pre bp2-mono">{formattedInput}</pre>
            </div>
          )}
          {formattedOutput && (
            <div className={`bot-traj-io-section ${sub.error ? 'is-error' : ''}`}>
              <div className="bot-traj-io-label">{sub.error ? '错误' : '出参'}</div>
              <pre className="bot-traj-io-pre bp2-mono">{formattedOutput}</pre>
            </div>
          )}
        </div>
      )}
    </div>
  )
}

const ToolCallCard: React.FC<{ call: GroupToolCallRecord }> = ({ call }) => {
  const [expanded, setExpanded] = useState(false)

  const rawToolName = resolveRawToolName(call)
  const isRunCode = rawToolName === 'run_code'
  const toolName = resolveToolName(call)
  const hasRunCodeDesc = isRunCode && toolName !== rawToolName
  const inputVal =
    call.args !== undefined
      ? call.args
      : call.input !== undefined
        ? call.input
        : call.arguments
  const outputVal = call.result !== undefined ? call.result : call.output

  const { runCodeSource, formattedInput } = useMemo(() => {
    if (isRunCode) {
      const parsed = parseInputObject(inputVal)
      if (parsed && typeof parsed.code === 'string') {
        const rest: Record<string, unknown> = {}
        for (const [k, v] of Object.entries(parsed)) {
          if (k === 'code' || k === 'description') continue
          rest[k] = v
        }
        return {
          runCodeSource: parsed.code,
          formattedInput: Object.keys(rest).length > 0 ? formatPayload(rest) : '',
        }
      }
    }
    return {
      runCodeSource: '',
      formattedInput: formatPayload(inputVal),
    }
  }, [isRunCode, inputVal])

  const formattedOutput = useMemo(
    () => (call.error ? call.error : formatPayload(outputVal)),
    [call.error, outputVal],
  )
  const subCalls = Array.isArray(call.subCalls) ? call.subCalls : []
  const durationText = formatDurationMs(call.durationMs)
  const hasDetails = Boolean(runCodeSource || formattedInput || formattedOutput || subCalls.length > 0)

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
          {hasRunCodeDesc && (
            <span className="bot-traj-ptc-badge bp2-mono" title="run_code">
              PTC
            </span>
          )}
          <span
            className={`bot-traj-tool-name${hasRunCodeDesc ? '' : ' bp2-mono'}`}
            title={toolName}
          >
            {toolName}
          </span>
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
          {runCodeSource && (
            <div className="bot-traj-io-section">
              <div className="bot-traj-io-label">执行代码</div>
              <pre className="bot-traj-code-pre bp2-mono">
                <code>{runCodeSource}</code>
              </pre>
            </div>
          )}
          {formattedInput && (
            <div className="bot-traj-io-section">
              <div className="bot-traj-io-label">{runCodeSource ? '其他参数' : '入参'}</div>
              <pre className="bot-traj-io-pre bp2-mono">{formattedInput}</pre>
            </div>
          )}
          {subCalls.length > 0 && (
            <div className="bot-traj-io-section">
              <div className="bot-traj-io-label">内部工具调用 · {subCalls.length} 项</div>
              <div className="bot-traj-subcalls" role="list" aria-label="内部工具调用记录">
                {subCalls.map((sub, idx) => (
                  <SubCallItem key={resolveSubCallId(sub, idx)} sub={sub} />
                ))}
              </div>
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

    const savedGridPlans = useMemo(() => {
      const found: Array<{
        planId: string
        projectId: string
        title: string
        layout: string
        cellCount: number
      }> = []
      const seen = new Set<string>()
      const inspectOutput = (rawName: string, rawOut: unknown) => {
        if (rawName !== 'save_grid_prompt_plan' && rawName !== 'update_grid_prompt_plan') return
        const obj = parseInputObject(rawOut)
        if (!obj || obj.ok === false) return
        const planObj = parseInputObject(obj.plan)
        const planId = String(obj.planId || planObj?.id || '').trim()
        const projectId = String(obj.projectId || planObj?.projectId || '').trim()
        if (!planId || !projectId || seen.has(planId)) return
        seen.add(planId)
        const title = String(obj.title || planObj?.title || '多宫格方案').trim()
        const layout = String(obj.layout || planObj?.layout || '2x2').replace('x', '×')
        const cellCount =
          Number(obj.cellCount) || (Array.isArray(planObj?.cells) ? planObj.cells.length : 4)
        found.push({ planId, projectId, title, layout, cellCount })
      }
      for (const call of safeToolCalls) {
        inspectOutput(resolveRawToolName(call), call.result !== undefined ? call.result : call.output)
        if (Array.isArray(call.subCalls)) {
          for (const sub of call.subCalls) {
            inspectOutput(resolveSubCallName(sub), sub.result !== undefined ? sub.result : sub.output)
          }
        }
      }
      return found
    }, [safeToolCalls])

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
        const subs = Array.isArray(call.subCalls) ? call.subCalls : []
        let addedSub = false
        for (const sub of subs) {
          const subRaw = sub.toolName ?? sub.name
          const subName = typeof subRaw === 'string' && subRaw.trim() ? subRaw.trim() : ''
          if (subName) {
            addedSub = true
            if (!seenNames.has(subName)) {
              seenNames.add(subName)
              uniqueNames.push(subName)
            }
          }
        }
        if (!addedSub) {
          const name = resolveToolName(call)
          if (!seenNames.has(name)) {
            seenNames.add(name)
            uniqueNames.push(name)
          }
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

        {savedGridPlans.map((gp) => (
          <div key={gp.planId} className="sg-chat-card" data-grid-plan-card={gp.planId}>
            <div className="sg-chat-card-left">
              <span className="sg-chat-card-ico" aria-hidden="true">
                <LayoutGrid size={15} />
              </span>
              <div className="sg-chat-card-info">
                <span className="sg-chat-card-title">{gp.title}</span>
                <span className="sg-chat-card-meta">
                  {gp.layout} · {gp.cellCount} 格已入库
                </span>
              </div>
            </div>
            <button
              type="button"
              className="sg-chat-card-btn"
              onClick={() => openStoryboardGridInCanvas(gp.projectId, gp.planId)}
            >
              <span>在画布多宫格中打开</span>
              <ArrowUpRight size={13} />
            </button>
          </div>
        ))}
      </div>
    )
  },
)

BotTrajectoryBlock.displayName = 'BotTrajectoryBlock'
