import { useEffect, useRef, useState } from 'react'
import { ApiError, formatRelativeTime, replyBotDelegationApi } from './botTaskApi'
import type { BotDelegation } from './botTaskTypes'
import './taskCenterOrca.css'

export interface NeedsYouQuestion {
  id: string
  question: string
  options: string[]
  recommendedIndex: number | null
}

export interface NeedsYouCardProps {
  /** 向后兼容：传入单条决策 */
  delegation?: BotDelegation
  /** 多问题并行与已答归档：传入同一 Item 下的多条决策（含 pending 与 answered） */
  delegations?: BotDelegation[]
  itemTitle?: string
  hideItemLink?: boolean
  autoDismissOnSubmit?: boolean
  onOpenItem?: (itemId: number) => void
  onSubmitted?: (taskId: string) => void
  onDismissed?: (taskId: string) => void
  onConflictRefresh?: () => void
}

function buildQuestions(d: BotDelegation): NeedsYouQuestion[] {
  return [
    {
      id: d.taskId,
      question: d.question,
      options: Array.isArray(d.options) ? d.options : [],
      recommendedIndex: d.recommendedIdx,
    },
  ]
}

/** 已答决策折叠归档条（BotItemFoldedAnswer） */
export function BotItemFoldedAnswer({
  delegation,
  indexLabel,
}: {
  delegation: BotDelegation
  indexLabel?: string
}) {
  const [expanded, setExpanded] = useState(false)
  const answerText = (delegation.answer || '').trim()
  const contextText = (delegation.context || delegation.task || '').trim()
  const answeredTime = delegation.answeredAt || delegation.createdAt
  const relTime = formatRelativeTime(answeredTime)

  return (
    <div className="ny-folded-card" data-task-id={delegation.taskId}>
      <button
        type="button"
        className="ny-folded-head"
        aria-expanded={expanded}
        onClick={() => setExpanded((v) => !v)}
      >
        <span className="ny-folded-check" aria-hidden="true">
          ✓
        </span>
        <span className="ny-folded-q" title={delegation.question}>
          已回答{indexLabel ? ` ${indexLabel}` : ''}：{delegation.question}
        </span>
        {answerText && (
          <span className="ny-folded-a-preview" title={answerText}>
            {answerText}
          </span>
        )}
        <span className="ny-folded-chevron" aria-hidden="true">
          {expanded ? '▴' : '▾'}
        </span>
      </button>

      {expanded && (
        <div className="ny-folded-body">
          <div className="ny-folded-meta">
            <span>{delegation.botId || 'Bot'}</span>
            {answeredTime && (
              <span className="ny-folded-time" title={answeredTime}>
                {relTime ? `${relTime} · ` : ''}
                {answeredTime}
              </span>
            )}
          </div>

          {contextText && <div className="ny-folded-ctx">{contextText}</div>}

          <div className="ny-folded-full-q">{delegation.question}</div>

          <div className="ny-folded-full-a">
            <span className="ny-folded-full-a-label">你的回复：</span>
            {answerText || '（已提交）'}
          </div>
        </div>
      )}
    </div>
  )
}

interface SinglePendingCardProps {
  delegation: BotDelegation
  indexLabel?: string
  itemTitle?: string
  hideItemLink?: boolean
  autoDismissOnSubmit?: boolean
  onOpenItem?: (itemId: number) => void
  onSubmitted?: (taskId: string) => void
  onDismissed?: (taskId: string) => void
  onConflictRefresh?: () => void
}

function SingleNeedsYouCard({
  delegation,
  indexLabel,
  itemTitle,
  hideItemLink = false,
  autoDismissOnSubmit = false,
  onOpenItem,
  onSubmitted,
  onDismissed,
  onConflictRefresh,
}: SinglePendingCardProps) {
  const questions = buildQuestions(delegation)
  const [selectedByQ, setSelectedByQ] = useState<Record<string, number | null>>({})
  const [textByQ, setTextByQ] = useState<Record<string, string>>({})
  const [contextExpanded, setContextExpanded] = useState(false)
  const [contextOverflow, setContextOverflow] = useState(false)
  const [phase, setPhase] = useState<'idle' | 'submitting' | 'submitted' | 'conflict' | 'error'>(
    delegation.status === 'answered' ? 'submitted' : 'idle',
  )
  const [errorMsg, setErrorMsg] = useState('')
  const [submittedSummary, setSubmittedSummary] = useState(delegation.answer || '')
  const [collapsing, setCollapsing] = useState(false)

  const ctxRef = useRef<HTMLDivElement | null>(null)
  const dismissTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  const contextText = (delegation.context || delegation.task || '').trim()

  useEffect(() => {
    const el = ctxRef.current
    if (!el || contextExpanded) return
    setContextOverflow(el.scrollHeight > el.clientHeight + 2)
  }, [contextText, contextExpanded])

  useEffect(() => {
    return () => {
      if (dismissTimerRef.current) clearTimeout(dismissTimerRef.current)
    }
  }, [])

  const canSubmit =
    (phase === 'idle' || phase === 'error') &&
    questions.some((q) => {
      const sel = selectedByQ[q.id]
      const txt = (textByQ[q.id] || '').trim()
      return (sel != null && sel >= 0) || txt.length > 0
    })

  const buildReplyText = (): string => {
    const parts: string[] = []
    questions.forEach((q, idx) => {
      const sel = selectedByQ[q.id]
      const chosen = sel != null && q.options[sel] != null ? q.options[sel] : ''
      const custom = (textByQ[q.id] || '').trim()
      const line = [chosen, custom].filter(Boolean).join(' — ')
      if (line) {
        parts.push(questions.length > 1 ? `Q${idx + 1}: ${line}` : line)
      }
    })
    return parts.join('\n')
  }

  const handleSubmit = async () => {
    if (!canSubmit) return
    const reply = buildReplyText()
    if (!reply) return

    setPhase('submitting')
    setErrorMsg('')
    try {
      await replyBotDelegationApi(delegation.taskId, reply)
      setSubmittedSummary(reply)
      setPhase('submitted')
      onSubmitted?.(delegation.taskId)

      if (autoDismissOnSubmit) {
        dismissTimerRef.current = setTimeout(() => {
          setCollapsing(true)
          setTimeout(() => onDismissed?.(delegation.taskId), 200)
        }, 1200)
      }
    } catch (err) {
      const apiErr = err instanceof ApiError ? err : null
      const msg = err instanceof Error ? err.message : String(err)
      const isConflict =
        apiErr?.status === 409 ||
        apiErr?.code === 'CONFLICT' ||
        /已处理|已回复|已关闭|不存在|already|answered|closed/i.test(msg)
      if (isConflict) {
        setPhase('conflict')
        setErrorMsg('该决策已被处理或任务已关闭，已自动刷新最新状态')
        onConflictRefresh?.()
      } else {
        setPhase('error')
        setErrorMsg(msg || '提交失败，请重试')
      }
    }
  }

  const handleTextareaChange = (qId: string, e: React.ChangeEvent<HTMLTextAreaElement>) => {
    const el = e.target
    setTextByQ((prev) => ({ ...prev, [qId]: el.value }))
    el.style.height = '34px'
    el.style.height = `${Math.min(el.scrollHeight, 108)}px`
  }

  const botName = delegation.botId || 'Bot'
  const botInitial = botName.slice(0, 1).toUpperCase()
  const relTime = formatRelativeTime(delegation.createdAt)
  const isReadOnly = phase === 'submitting' || phase === 'submitted' || phase === 'conflict'

  return (
    <div
      className={`ny-card ${phase === 'submitted' ? 'is-submitted' : ''} ${phase === 'conflict' ? 'is-conflict' : ''} ${collapsing ? 'is-collapsing' : ''}`}
      data-task-id={delegation.taskId}
    >
      {phase === 'submitted' && (
        <div className="ny-banner ok" role="status">
          <span aria-hidden="true">✓</span> 已回复，正在唤醒 Bot 续跑…
        </div>
      )}
      {phase === 'conflict' && (
        <div className="ny-banner danger" role="alert">
          <span aria-hidden="true">✕</span> {errorMsg}
        </div>
      )}
      {phase === 'error' && errorMsg && (
        <div className="ny-banner danger" role="alert">
          <span aria-hidden="true">!</span> {errorMsg}
        </div>
      )}

      <div className="ny-head">
        <div className="ny-source">
          {indexLabel && <span className="ny-q-index-pill">{indexLabel}</span>}
          <span className="ny-avatar" aria-hidden="true">
            {botInitial}
          </span>
          <span className="ny-bot-name">{botName}</span>
          {!hideItemLink && delegation.itemId != null && (
            <>
              <span className="ny-sep" aria-hidden="true">
                ·
              </span>
              <button
                type="button"
                className="ny-item-link"
                onClick={() => onOpenItem?.(delegation.itemId!)}
                title={`打开关联任务：${itemTitle || `#${delegation.itemId}`}`}
              >
                关联: {itemTitle || `Item #${delegation.itemId}`} ↗
              </button>
            </>
          )}
        </div>
        {relTime && (
          <span className="ny-time" title={delegation.createdAt}>
            {relTime}
          </span>
        )}
      </div>

      {contextText && (
        <div className="ny-context-box">
          <div
            ref={ctxRef}
            className={`ny-context-text ${contextExpanded ? 'is-expanded' : ''}`}
          >
            {contextText}
          </div>
          {(contextOverflow || contextExpanded) && (
            <div className="ny-context-toggle-row">
              <button
                type="button"
                className="ny-text-btn"
                onClick={() => setContextExpanded((v) => !v)}
              >
                {contextExpanded ? '收起 ▴' : '展开全文 ▾'}
              </button>
            </div>
          )}
        </div>
      )}

      {phase === 'submitted' ? (
        <div className="ny-readonly-summary">
          <div className="ny-readonly-q">
            <span className="ny-q-num">{indexLabel || 'Q1'}.</span> {delegation.question}
          </div>
          <div className="ny-readonly-a">你的回复：{submittedSummary || '（已提交）'}</div>
        </div>
      ) : (
        <div className="ny-questions">
          {questions.map((q, idx) => {
            const selIdx = selectedByQ[q.id] ?? null
            return (
              <div key={q.id} className="ny-q-block">
                <div className="ny-q-title">
                  <span className="ny-q-num">{indexLabel || `Q${idx + 1}`}.</span>
                  <span>{q.question}</span>
                </div>

                {q.options.length > 0 && (
                  <div className="ny-options" role="radiogroup" aria-label={q.question}>
                    {q.options.map((opt, oIdx) => {
                      const isRec = q.recommendedIndex === oIdx
                      const isSel = selIdx === oIdx
                      return (
                        <button
                          key={oIdx}
                          type="button"
                          role="radio"
                          aria-checked={isSel}
                          disabled={isReadOnly}
                          className={`ny-opt-btn ${isRec ? 'is-rec' : ''} ${isSel ? 'is-selected' : ''}`}
                          onClick={() =>
                            setSelectedByQ((prev) => ({
                              ...prev,
                              [q.id]: prev[q.id] === oIdx ? null : oIdx,
                            }))
                          }
                        >
                          {isSel && (
                            <span className="ny-opt-check" aria-hidden="true">
                              ✓
                            </span>
                          )}
                          {isRec && <span className="ny-rec-badge">推荐</span>}
                          <span>{opt}</span>
                        </button>
                      )
                    })}
                  </div>
                )}

                <textarea
                  className="ny-textarea"
                  rows={1}
                  disabled={isReadOnly}
                  placeholder="或输入自定义回复说明…"
                  value={textByQ[q.id] || ''}
                  onChange={(e) => handleTextareaChange(q.id, e)}
                  onKeyDown={(e) => {
                    if ((e.metaKey || e.ctrlKey) && e.key === 'Enter' && canSubmit) {
                      e.preventDefault()
                      void handleSubmit()
                    }
                  }}
                />
              </div>
            )
          })}

          <div className="ny-actions">
            <button
              type="button"
              className="ny-submit-btn"
              disabled={!canSubmit || isReadOnly}
              onClick={() => void handleSubmit()}
            >
              {phase === 'submitting' ? '提交中…' : '提交回复并续跑'}
            </button>
          </div>
        </div>
      )}
    </div>
  )
}

export default function NeedsYouCard({
  delegation,
  delegations,
  itemTitle,
  hideItemLink = false,
  autoDismissOnSubmit = false,
  onOpenItem,
  onSubmitted,
  onDismissed,
  onConflictRefresh,
}: NeedsYouCardProps) {
  // 多条模式（新）：自动按 pending 与 answered 分组，各自独立作答 + 已答折叠归档
  if (Array.isArray(delegations)) {
    const pendingList = delegations.filter((d) => d.status === 'pending')
    const answeredList = delegations.filter((d) => d.status === 'answered')
    if (pendingList.length === 0 && answeredList.length === 0) return null

    const showIndex = pendingList.length > 1

    return (
      <div className="ny-multi-root">
        {pendingList.length > 0 && (
          <div className="ny-pending-stack">
            {pendingList.map((d, idx) => (
              <SingleNeedsYouCard
                key={d.taskId}
                delegation={d}
                indexLabel={showIndex ? `#${idx + 1}` : undefined}
                itemTitle={itemTitle}
                hideItemLink={hideItemLink}
                autoDismissOnSubmit={autoDismissOnSubmit}
                onOpenItem={onOpenItem}
                onSubmitted={onSubmitted}
                onDismissed={onDismissed}
                onConflictRefresh={onConflictRefresh}
              />
            ))}
          </div>
        )}

        {answeredList.length > 0 && (
          <div className="ny-folded-list">
            {answeredList.map((d) => (
              <BotItemFoldedAnswer key={d.taskId} delegation={d} />
            ))}
          </div>
        )}
      </div>
    )
  }

  // 单条模式（向后兼容旧用法）
  if (!delegation) return null
  if (delegation.status === 'answered') {
    return <BotItemFoldedAnswer delegation={delegation} />
  }

  return (
    <SingleNeedsYouCard
      delegation={delegation}
      itemTitle={itemTitle}
      hideItemLink={hideItemLink}
      autoDismissOnSubmit={autoDismissOnSubmit}
      onOpenItem={onOpenItem}
      onSubmitted={onSubmitted}
      onDismissed={onDismissed}
      onConflictRefresh={onConflictRefresh}
    />
  )
}
