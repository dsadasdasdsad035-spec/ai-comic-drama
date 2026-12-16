import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  ArrowLeft,
  Bot,
  Clock,
  GitBranch,
  History,
  Loader2,
  MessageSquare,
  MessageSquarePlus,
  RefreshCw,
  Send,
  Trash2,
  Users,
  X,
} from 'lucide-react'
import {
  clearBotSessionsApi,
  deleteBotSessionApi,
  fetchBotSessionMessagesApi,
  fetchBotSessionsApi,
  resetBotHomeChatApi,
  sendBotHomeMessageApi,
} from './botP1Api'
import type {
  BotGroupMember,
  BotProfile,
  BotSessionMessage,
  BotSessionSummary,
  GroupToolCallRecord,
} from './botP1Types'
import { subscribeBotEventFrames } from './botTaskApi'
import { BotMessageRichContent, type PreviewImagePayload } from './BotMessageRichContent'
import { BotTrajectoryBlock } from './BotTrajectoryBlock'
import './botP2.css'

export interface BotSessionDrawerProps {
  bot: BotProfile | null
  initialSessionId?: string | null
  onClose: () => void
  onOpenArtifact?: (artifactId: string) => void
}

export interface BotSessionViewProps {
  bot: BotProfile
  initialSessionId?: string | null
  mode?: 'drawer' | 'inline'
  onClose?: () => void
  onOpenArtifact?: (artifactId: string) => void
  onToggleSidebar?: () => void
}

type DrawerTabKey = 'home' | 'sessions'

interface HomeStreamingDraft {
  sessionId?: string
  content: string
  reasoning: string
  toolCalls: GroupToolCallRecord[]
  startedAt: string
}

function avatarChar(name?: string, id?: string): string {
  const s = String(name || id || '?').trim()
  return s ? s.slice(0, 1).toUpperCase() : '?'
}

function formatTime(iso?: string): string {
  if (!iso) return ''
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  const mm = String(d.getMonth() + 1).padStart(2, '0')
  const dd = String(d.getDate()).padStart(2, '0')
  const hh = String(d.getHours()).padStart(2, '0')
  const mi = String(d.getMinutes()).padStart(2, '0')
  return `${mm}-${dd} ${hh}:${mi}`
}

function formatShortTime(iso?: string): string {
  if (!iso) return ''
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  const hh = String(d.getHours()).padStart(2, '0')
  const mi = String(d.getMinutes()).padStart(2, '0')
  return `${hh}:${mi}`
}

function sessionKindMeta(kind: string): {
  label: string
  cls: string
  icon: React.ReactNode
} {
  if (kind === 'home') {
    return { label: '1v1 私聊', cls: 'is-home', icon: <MessageSquare size={11} /> }
  }
  if (kind === 'group') {
    return { label: '群聊子会话', cls: 'is-group', icon: <Users size={11} /> }
  }
  if (kind === 'delegation') {
    return { label: '后台委派', cls: 'is-delegation', icon: <GitBranch size={11} /> }
  }
  return { label: kind || '会话', cls: 'is-other', icon: <History size={11} /> }
}

function pickActiveHomeSession(list: BotSessionSummary[]): BotSessionSummary | null {
  const homeSessions = list.filter((s) => s.kind === 'home')
  if (homeSessions.length === 0) return null
  const active = homeSessions.find((s) => s.active)
  if (active) return active
  return [...homeSessions].sort((a, b) =>
    String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')),
  )[0]
}

export const BotSessionView: React.FC<BotSessionViewProps> = ({
  bot,
  initialSessionId,
  mode = 'drawer',
  onClose,
  onOpenArtifact,
  onToggleSidebar,
}) => {
  const [activeTab, setActiveTab] = useState<DrawerTabKey>('home')
  const [sessions, setSessions] = useState<BotSessionSummary[]>([])
  const [loadingSessions, setLoadingSessions] = useState(false)
  const [sessionsError, setSessionsError] = useState('')

  // Home 1v1 私聊状态
  const [homeSessionId, setHomeSessionId] = useState<string>('')
  const [homeMessages, setHomeMessages] = useState<BotSessionMessage[]>([])
  const [loadingHome, setLoadingHome] = useState(false)
  const [homeError, setHomeError] = useState('')
  const [inputText, setInputText] = useState('')
  const [sending, setSending] = useState(false)
  const [resetting, setResetting] = useState(false)
  const [streamingDraft, setStreamingDraft] = useState<HomeStreamingDraft | null>(null)

  // 全部会话只读详情状态
  const [inspectSession, setInspectSession] = useState<BotSessionSummary | null>(null)
  const [inspectMessages, setInspectMessages] = useState<BotSessionMessage[]>([])
  const [loadingInspect, setLoadingInspect] = useState(false)
  const [inspectError, setInspectError] = useState('')

  // 图片灯箱预览
  const [lightboxImage, setLightboxImage] = useState<PreviewImagePayload | null>(null)

  // 清空全部会话 / 删除单条会话二次确认弹窗（禁止 window.confirm）
  const [confirmClearAllOpen, setConfirmClearAllOpen] = useState(false)
  const [clearingAllSessions, setClearingAllSessions] = useState(false)
  const [clearAllError, setClearAllError] = useState('')
  const [deleteSessionTarget, setDeleteSessionTarget] = useState<BotSessionSummary | null>(null)
  const [deletingSession, setDeletingSession] = useState(false)
  const [deleteSessionError, setDeleteSessionError] = useState('')

  const homeEndRef = useRef<HTMLDivElement | null>(null)
  const homeSessionIdRef = useRef<string>('')
  homeSessionIdRef.current = homeSessionId
  const botIdRef = useRef<string>('')
  botIdRef.current = bot?.id || ''

  const membersForRich = useMemo<BotGroupMember[]>(() => {
    if (!bot) return []
    return [
      {
        id: bot.id,
        name: bot.name,
        description: bot.description,
        iconUrl: bot.iconUrl,
      },
    ]
  }, [bot])

  const soulSummary = useMemo(() => {
    const raw = (bot?.soul || bot?.description || '').trim()
    if (!raw) return '暂无 SOUL 人格摘要'
    const singleLine = raw.replace(/\s+/g, ' ')
    return singleLine.length > 96 ? `${singleLine.slice(0, 96)}…` : singleLine
  }, [bot])

  const scrollToHomeBottom = useCallback(() => {
    window.requestAnimationFrame(() => {
      homeEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' })
    })
  }, [])

  const loadHomeMessages = useCallback(
    async (targetBotId: string, targetSessionId: string, silent = false) => {
      if (!targetBotId || !targetSessionId) {
        setHomeMessages([])
        return
      }
      if (!silent) {
        setLoadingHome(true)
        setHomeError('')
      }
      try {
        const list = await fetchBotSessionMessagesApi(targetBotId, targetSessionId)
        if (botIdRef.current !== targetBotId) return
        setHomeMessages(list)
        scrollToHomeBottom()
      } catch (err) {
        if (botIdRef.current !== targetBotId) return
        if (!silent) {
          setHomeError(err instanceof Error ? err.message : '加载私聊记录失败')
        }
      } finally {
        if (!silent && botIdRef.current === targetBotId) {
          setLoadingHome(false)
        }
      }
    },
    [scrollToHomeBottom],
  )

  const loadSessions = useCallback(
    async (targetBotId: string, opts?: { silent?: boolean; reloadHome?: boolean }) => {
      if (!targetBotId) return
      const silent = Boolean(opts?.silent)
      if (!silent) {
        setLoadingSessions(true)
        setSessionsError('')
      }
      try {
        const list = await fetchBotSessionsApi(targetBotId)
        if (botIdRef.current !== targetBotId) return
        setSessions(list)
        setInspectSession((prev) => {
          if (!prev) return prev
          const matched = list.find((s) => s.sessionId === prev.sessionId)
          return matched || prev
        })
        const activeHome = pickActiveHomeSession(list)
        const nextHomeId = activeHome?.sessionId || ''
        setHomeSessionId(nextHomeId)
        if (opts?.reloadHome !== false) {
          if (nextHomeId) {
            await loadHomeMessages(targetBotId, nextHomeId, silent)
          } else {
            setHomeMessages([])
          }
        }
      } catch (err) {
        if (botIdRef.current !== targetBotId) return
        if (!silent) {
          setSessionsError(err instanceof Error ? err.message : '加载会话列表失败')
        }
      } finally {
        if (!silent && botIdRef.current === targetBotId) {
          setLoadingSessions(false)
        }
      }
    },
    [loadHomeMessages],
  )

  // 打开抽屉或切换 Bot / initialSessionId 时重置并拉取数据
  useEffect(() => {
    if (!bot) return
    const targetSid = (initialSessionId || '').trim()
    setStreamingDraft(null)
    setSending(false)
    setResetting(false)
    setInputText('')
    setHomeError('')
    setSessionsError('')

    if (targetSid) {
      setActiveTab('sessions')
      setInspectSession({
        sessionId: targetSid,
        kind: 'delegation',
        title: `会话 ${targetSid}`,
        messageCount: 0,
        updatedAt: '',
      })
      setInspectMessages([])
      setInspectError('')
      setLoadingInspect(true)
      void loadSessions(bot.id, { silent: false, reloadHome: false })
      void fetchBotSessionMessagesApi(bot.id, targetSid)
        .then((list) => {
          if (botIdRef.current !== bot.id) return
          setInspectMessages(list)
        })
        .catch((err) => {
          if (botIdRef.current !== bot.id) return
          setInspectError(err instanceof Error ? err.message : '加载会话消息失败')
        })
        .finally(() => {
          if (botIdRef.current === bot.id) {
            setLoadingInspect(false)
          }
        })
    } else {
      setActiveTab('home')
      setInspectSession(null)
      setInspectMessages([])
      setInspectError('')
      void loadSessions(bot.id)
    }
  }, [bot, initialSessionId, loadSessions])

  // Esc 关闭确认弹窗 / 灯箱 / 抽屉
  useEffect(() => {
    if (!bot) return
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (deleteSessionTarget) {
          if (!deletingSession) setDeleteSessionTarget(null)
          return
        }
        if (confirmClearAllOpen) {
          if (!clearingAllSessions) setConfirmClearAllOpen(false)
          return
        }
        if (lightboxImage) {
          setLightboxImage(null)
          return
        }
        if (mode === 'drawer' && onClose) {
          onClose()
        }
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [
    bot,
    clearingAllSessions,
    confirmClearAllOpen,
    deleteSessionTarget,
    deletingSession,
    lightboxImage,
    mode,
    onClose,
  ])

  // 订阅 SSE bot.home_* 流式事件
  useEffect(() => {
    if (!bot) return
    const targetBotId = bot.id
    return subscribeBotEventFrames((frame) => {
      const et = frame.eventType
      if (
        et !== 'bot.home_delta' &&
        et !== 'bot.home_reasoning' &&
        et !== 'bot.home_tool_call' &&
        et !== 'bot.home_tool_result' &&
        et !== 'bot.home_message'
      ) {
        return
      }
      const p = (frame.payload || {}) as Record<string, unknown>
      const evBotId = String(p.botId || p.bot_id || '').trim()
      if (evBotId && evBotId !== targetBotId) return

      const evSessionId = String(p.sessionId || p.session_id || '').trim()
      if (evSessionId && !homeSessionIdRef.current) {
        setHomeSessionId(evSessionId)
      }
      if (evSessionId && homeSessionIdRef.current && evSessionId !== homeSessionIdRef.current) {
        return
      }

      if (et === 'bot.home_delta') {
        const delta = String(p.delta ?? p.text ?? '')
        if (!delta) return
        setStreamingDraft((prev) => ({
          sessionId: evSessionId || prev?.sessionId || homeSessionIdRef.current || undefined,
          content: (prev?.content || '') + delta,
          reasoning: prev?.reasoning || '',
          toolCalls: prev?.toolCalls || [],
          startedAt: prev?.startedAt || new Date().toISOString(),
        }))
        scrollToHomeBottom()
        return
      }

      if (et === 'bot.home_reasoning') {
        const delta = String(p.delta ?? p.reasoning ?? p.text ?? '')
        if (!delta) return
        setStreamingDraft((prev) => ({
          sessionId: evSessionId || prev?.sessionId || homeSessionIdRef.current || undefined,
          content: prev?.content || '',
          reasoning: (prev?.reasoning || '') + delta,
          toolCalls: prev?.toolCalls || [],
          startedAt: prev?.startedAt || new Date().toISOString(),
        }))
        scrollToHomeBottom()
        return
      }

      if (et === 'bot.home_tool_call') {
        const rawCall =
          p.toolCall && typeof p.toolCall === 'object'
            ? (p.toolCall as Record<string, unknown>)
            : p
        const toolCallId = String(rawCall.toolCallId || rawCall.id || `tc-${Date.now()}`)
        const name = String(rawCall.name || 'tool')
        const args = rawCall.args !== undefined ? rawCall.args : rawCall.input
        setStreamingDraft((prev) => {
          const existing = prev?.toolCalls || []
          const idx = existing.findIndex(
            (c) => (c.toolCallId && c.toolCallId === toolCallId) || (c.id && c.id === toolCallId),
          )
          const nextCall: GroupToolCallRecord = {
            id: toolCallId,
            toolCallId,
            name,
            status: 'running',
            ...(args !== undefined ? { args } : {}),
            startedAt: new Date().toISOString(),
          }
          const nextCalls =
            idx >= 0
              ? existing.map((c, i) => (i === idx ? { ...c, ...nextCall } : c))
              : [...existing, nextCall]
          return {
            sessionId: evSessionId || prev?.sessionId || homeSessionIdRef.current || undefined,
            content: prev?.content || '',
            reasoning: prev?.reasoning || '',
            toolCalls: nextCalls,
            startedAt: prev?.startedAt || new Date().toISOString(),
          }
        })
        scrollToHomeBottom()
        return
      }

      if (et === 'bot.home_tool_result') {
        const rawRes =
          p.toolCall && typeof p.toolCall === 'object'
            ? (p.toolCall as Record<string, unknown>)
            : p
        const toolCallId = String(rawRes.toolCallId || rawRes.id || '')
        const name = String(rawRes.name || 'tool')
        const result = rawRes.result !== undefined ? rawRes.result : rawRes.output
        const errorText = typeof rawRes.error === 'string' ? rawRes.error : undefined
        const durationMs = typeof rawRes.durationMs === 'number' ? rawRes.durationMs : undefined
        const statusRaw = String(rawRes.status || (errorText ? 'error' : 'success')).toLowerCase()
        const status: 'running' | 'success' | 'error' =
          statusRaw === 'error' || statusRaw === 'failed'
            ? 'error'
            : statusRaw === 'running'
              ? 'running'
              : 'success'

        setStreamingDraft((prev) => {
          const existing = prev?.toolCalls || []
          const idx = existing.findIndex(
            (c) =>
              (toolCallId && (c.toolCallId === toolCallId || c.id === toolCallId)) ||
              (!toolCallId && c.name === name && c.status === 'running'),
          )
          const patch: Partial<GroupToolCallRecord> = {
            status,
            ...(result !== undefined ? { result } : {}),
            ...(errorText ? { error: errorText } : {}),
            ...(durationMs !== undefined ? { durationMs } : {}),
            finishedAt: new Date().toISOString(),
          }
          const nextCalls =
            idx >= 0
              ? existing.map((c, i) => (i === idx ? { ...c, ...patch } : c))
              : [
                  ...existing,
                  {
                    id: toolCallId || `tc-${Date.now()}`,
                    toolCallId: toolCallId || undefined,
                    name,
                    status,
                    ...(result !== undefined ? { result } : {}),
                    ...(errorText ? { error: errorText } : {}),
                    ...(durationMs !== undefined ? { durationMs } : {}),
                  },
                ]
          return {
            sessionId: evSessionId || prev?.sessionId || homeSessionIdRef.current || undefined,
            content: prev?.content || '',
            reasoning: prev?.reasoning || '',
            toolCalls: nextCalls,
            startedAt: prev?.startedAt || new Date().toISOString(),
          }
        })
        scrollToHomeBottom()
        return
      }

      if (et === 'bot.home_message') {
        setStreamingDraft(null)
        setSending(false)
        const sid = evSessionId || homeSessionIdRef.current
        if (sid) {
          void loadHomeMessages(targetBotId, sid, true)
        }
        void loadSessions(targetBotId, { silent: true, reloadHome: !sid })
      }
    })
  }, [bot, loadHomeMessages, loadSessions, scrollToHomeBottom])

  const handleOpenInspectSession = useCallback(
    async (session: BotSessionSummary) => {
      if (!bot) return
      setInspectSession(session)
      setInspectMessages([])
      setInspectError('')
      setLoadingInspect(true)
      try {
        const list = await fetchBotSessionMessagesApi(bot.id, session.sessionId)
        if (botIdRef.current !== bot.id) return
        setInspectMessages(list)
      } catch (err) {
        if (botIdRef.current !== bot.id) return
        setInspectError(err instanceof Error ? err.message : '加载会话消息失败')
      } finally {
        if (botIdRef.current === bot.id) {
          setLoadingInspect(false)
        }
      }
    },
    [bot],
  )

  const handleResetHomeChat = useCallback(async () => {
    if (!bot || resetting || sending) return
    setResetting(true)
    setHomeError('')
    try {
      const res = await resetBotHomeChatApi(bot.id)
      if (botIdRef.current !== bot.id) return
      setStreamingDraft(null)
      setHomeMessages([])
      if (res.sessionId) {
        setHomeSessionId(res.sessionId)
      }
      setActiveTab('home')
      setInspectSession(null)
      await loadSessions(bot.id, { silent: true, reloadHome: true })
    } catch (err) {
      if (botIdRef.current !== bot.id) return
      setHomeError(err instanceof Error ? err.message : '新建私聊失败')
    } finally {
      if (botIdRef.current === bot.id) {
        setResetting(false)
      }
    }
  }, [bot, loadSessions, resetting, sending])

  const handleConfirmClearAllSessions = useCallback(async () => {
    if (!bot || clearingAllSessions) return
    setClearingAllSessions(true)
    setClearAllError('')
    try {
      const res = await clearBotSessionsApi(bot.id)
      if (botIdRef.current !== bot.id) return
      setStreamingDraft(null)
      setHomeMessages([])
      setInspectSession(null)
      setInspectMessages([])
      setInspectError('')
      setHomeSessionId(res.sessionId || '')
      setConfirmClearAllOpen(false)
      await loadSessions(bot.id, { silent: false, reloadHome: true })
    } catch (err) {
      if (botIdRef.current !== bot.id) return
      setClearAllError(err instanceof Error ? err.message : '清空全部会话失败')
    } finally {
      if (botIdRef.current === bot.id) {
        setClearingAllSessions(false)
      }
    }
  }, [bot, clearingAllSessions, loadSessions])

  const handleConfirmDeleteSession = useCallback(async () => {
    if (!bot || !deleteSessionTarget || deletingSession) return
    setDeletingSession(true)
    setDeleteSessionError('')
    try {
      const targetId = deleteSessionTarget.sessionId
      await deleteBotSessionApi(bot.id, targetId)
      if (botIdRef.current !== bot.id) return
      const deletedIsInspect = inspectSession?.sessionId === targetId
      const deletedIsHome = homeSessionIdRef.current === targetId
      if (deletedIsInspect) {
        setInspectSession(null)
        setInspectMessages([])
        setInspectError('')
      }
      if (deletedIsHome) {
        setStreamingDraft(null)
        setHomeMessages([])
        setHomeSessionId('')
      }
      setDeleteSessionTarget(null)
      await loadSessions(bot.id, { silent: false, reloadHome: deletedIsHome })
    } catch (err) {
      if (botIdRef.current !== bot.id) return
      setDeleteSessionError(err instanceof Error ? err.message : '删除会话失败')
    } finally {
      if (botIdRef.current === bot.id) {
        setDeletingSession(false)
      }
    }
  }, [bot, deleteSessionTarget, deletingSession, inspectSession, loadSessions])

  const handleSendHomeMessage = useCallback(async () => {
    if (!bot || sending) return
    const text = inputText.trim()
    if (!text) return

    setInputText('')
    setHomeError('')
    setSending(true)

    const optimisticId = `opt-${Date.now()}`
    const optimisticMsg: BotSessionMessage = {
      id: optimisticId,
      role: 'user',
      content: text,
      createdAt: new Date().toISOString(),
    }
    setHomeMessages((prev) => [...prev, optimisticMsg])
    scrollToHomeBottom()

    try {
      const res = await sendBotHomeMessageApi(bot.id, text)
      if (botIdRef.current !== bot.id) return
      const nextSid = res.sessionId || homeSessionIdRef.current
      if (nextSid && nextSid !== homeSessionIdRef.current) {
        setHomeSessionId(nextSid)
      }
      // 若服务端同步返回了完整 reply 且未走流式推送，清理草稿并刷新落盘
      if (res.reply) {
        setStreamingDraft(null)
      }
      if (nextSid) {
        await loadHomeMessages(bot.id, nextSid, true)
      }
      await loadSessions(bot.id, { silent: true, reloadHome: false })
    } catch (err) {
      if (botIdRef.current !== bot.id) return
      setHomeError(err instanceof Error ? err.message : '发送私聊消息失败')
      setStreamingDraft(null)
    } finally {
      if (botIdRef.current === bot.id) {
        setSending(false)
      }
    }
  }, [bot, inputText, loadHomeMessages, loadSessions, scrollToHomeBottom, sending])

  const handleInputKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault()
      void handleSendHomeMessage()
    }
  }

  const isInline = mode === 'inline'

  const innerContent = (
    <>
      {/* 顶栏：Bot 名称 + SOUL 摘要 + 新建私聊 + 清空全部会话 + 刷新 (+ 关闭) */}
      <header className={`bp2-drawer-head bp2-sd-head ${isInline ? 'is-inline' : ''}`}>
        <div className="bp2-sd-head-main">
          {isInline && onToggleSidebar && (
            <button
              type="button"
              className="bot-gc-mobile-toggle"
              onClick={onToggleSidebar}
              aria-label="切换会话列表"
            >
              会话列表
            </button>
          )}
          <span className="bp2-sd-avatar" aria-hidden="true">
            {bot.iconUrl ? (
              <img src={bot.iconUrl} alt={bot.name} />
            ) : (
              avatarChar(bot.name, bot.id)
            )}
          </span>
          <div className="bp2-sd-head-info">
            <div className="bp2-sd-title-row">
              <h2 className="bp2-drawer-title">{bot.name}</h2>
              <span className="bp2-sd-bot-id bp2-mono">{bot.id}</span>
            </div>
            <p className="bp2-sd-soul" title={bot.soul || bot.description || ''}>
              {soulSummary}
            </p>
          </div>
        </div>

        <div className="bp2-sd-head-actions">
          <button
            type="button"
            className="bp2-btn bp2-btn-sm bp2-btn-primary"
            onClick={() => void handleResetHomeChat()}
            disabled={resetting || sending || clearingAllSessions}
            title="归档当前 1v1 私聊并开启全新对话"
          >
            {resetting ? <Loader2 size={13} className="bp2-spin" /> : <MessageSquarePlus size={13} />}
            <span>+ 新建私聊</span>
          </button>
          <button
            type="button"
            className="bp2-btn bp2-btn-sm bp2-btn-danger"
            onClick={() => {
              setClearAllError('')
              setConfirmClearAllOpen(true)
            }}
            disabled={clearingAllSessions || sending || resetting}
            title="清空该 Bot 全部历史会话并重置 1v1 私聊"
          >
            <Trash2 size={13} />
            <span>清空全部会话</span>
          </button>
          <button
            type="button"
            className="bp2-btn bp2-btn-sm bp2-btn-ghost"
            onClick={() => void loadSessions(bot.id)}
            disabled={loadingSessions}
            title="刷新会话与消息"
            aria-label="刷新会话"
          >
            <RefreshCw size={13} className={loadingSessions ? 'bp2-spin' : ''} />
          </button>
          {!isInline && onClose && (
            <button
              type="button"
              className="bp2-btn bp2-btn-sm bp2-btn-ghost"
              onClick={onClose}
              aria-label="关闭抽屉"
              title="关闭 (Esc)"
            >
              <X size={15} />
            </button>
          )}
        </div>
      </header>

        {/* 顶部视图切换 Tab */}
        <div className="bp2-sd-tabs" role="tablist" aria-label="会话视图切换">
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'home'}
            className={`bp2-sd-tab ${activeTab === 'home' ? 'is-active' : ''}`}
            onClick={() => setActiveTab('home')}
          >
            <MessageSquare size={14} />
            <span>1v1 私聊（Home）</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'sessions'}
            className={`bp2-sd-tab ${activeTab === 'sessions' ? 'is-active' : ''}`}
            onClick={() => {
              setActiveTab('sessions')
              void loadSessions(bot.id, { silent: false, reloadHome: false })
            }}
          >
            <History size={14} />
            <span>全部会话</span>
            <span className="bp2-sd-tab-count bp2-mono">{sessions.length}</span>
          </button>
        </div>

        {/* 主内容区 */}
        {activeTab === 'home' ? (
          <div className="bp2-sd-home-wrap">
            <div className="bp2-sd-messages" role="log" aria-live="polite">
              {homeError && <div className="bp2-sd-error">{homeError}</div>}

              {loadingHome && homeMessages.length === 0 ? (
                <div className="bp2-sd-empty">
                  <Loader2 size={18} className="bp2-spin" />
                  <span>正在加载 1v1 私聊记录…</span>
                </div>
              ) : homeMessages.length === 0 && !streamingDraft ? (
                <div className="bp2-sd-empty">
                  <Bot size={26} />
                  <div className="bp2-sd-empty-title">与「{bot.name}」开始 1v1 私聊</div>
                  <div className="bp2-sd-empty-sub">
                    此处的对话与群聊、后台委派会话隔离，可随时点击右上角「+ 新建私聊」归档重开。
                  </div>
                </div>
              ) : (
                <>
                  {homeMessages.map((msg) => {
                    const isUser = msg.role === 'user'
                    const isSystem = msg.role === 'system'
                    const reasoning = msg.reasoning || msg.metadata?.reasoning
                    const toolCalls = msg.toolCalls || msg.metadata?.toolCalls
                    const attachments = msg.attachments || msg.metadata?.attachments
                    return (
                      <div
                        key={String(msg.id)}
                        className={`bp2-sd-msg ${isUser ? 'is-user' : isSystem ? 'is-system' : 'is-assistant'}`}
                      >
                        <div className="bp2-sd-msg-meta">
                          <span className="bp2-sd-msg-sender">
                            {isUser ? '我' : isSystem ? '系统' : bot.name}
                          </span>
                          {msg.createdAt && (
                            <span className="bp2-sd-msg-time bp2-mono">
                              {formatShortTime(msg.createdAt)}
                            </span>
                          )}
                        </div>
                        <div className="bp2-sd-msg-bubble">
                          {!isUser && (reasoning || (toolCalls && toolCalls.length > 0)) && (
                            <BotTrajectoryBlock
                              reasoning={reasoning}
                              toolCalls={toolCalls}
                              isStreaming={false}
                            />
                          )}
                          <BotMessageRichContent
                            content={msg.content}
                            members={membersForRich}
                            attachments={attachments}
                            onOpenArtifact={onOpenArtifact}
                            onPreviewImage={(img) => setLightboxImage(img)}
                          />
                        </div>
                      </div>
                    )
                  })}

                  {streamingDraft && (
                    <div className="bp2-sd-msg is-assistant is-streaming">
                      <div className="bp2-sd-msg-meta">
                        <span className="bp2-sd-msg-sender">{bot.name}</span>
                        <span className="bp2-sd-streaming-tag">
                          <Loader2 size={11} className="bp2-spin" />
                          <span>回复中…</span>
                        </span>
                      </div>
                      <div className="bp2-sd-msg-bubble">
                        {(streamingDraft.reasoning || streamingDraft.toolCalls.length > 0) && (
                          <BotTrajectoryBlock
                            reasoning={streamingDraft.reasoning}
                            toolCalls={streamingDraft.toolCalls}
                            isStreaming={true}
                          />
                        )}
                        {streamingDraft.content ? (
                          <BotMessageRichContent
                            content={streamingDraft.content}
                            members={membersForRich}
                            onOpenArtifact={onOpenArtifact}
                            onPreviewImage={(img) => setLightboxImage(img)}
                          />
                        ) : (
                          !streamingDraft.reasoning &&
                          streamingDraft.toolCalls.length === 0 && (
                            <div className="bp2-sd-typing">正在思考…</div>
                          )
                        )}
                      </div>
                    </div>
                  )}
                </>
              )}
              <div ref={homeEndRef} />
            </div>

            {/* 底部输入框 */}
            <div className="bp2-sd-composer">
              <textarea
                className="bp2-sd-textarea"
                rows={2}
                value={inputText}
                onChange={(e) => setInputText(e.target.value)}
                onKeyDown={handleInputKeyDown}
                placeholder={`向 ${bot.name} 发送 1v1 私聊消息…（Enter 发送，Shift+Enter 换行）`}
                disabled={sending}
              />
              <button
                type="button"
                className="bp2-btn bp2-btn-primary bp2-sd-send-btn"
                onClick={() => void handleSendHomeMessage()}
                disabled={sending || !inputText.trim()}
                title="发送 (Enter)"
              >
                {sending ? <Loader2 size={14} className="bp2-spin" /> : <Send size={14} />}
                <span>发送</span>
              </button>
            </div>
          </div>
        ) : (
          <div className="bp2-sd-sessions-wrap">
            {inspectSession ? (
              <div className="bp2-sd-inspect">
                <div className="bp2-sd-inspect-bar">
                  <button
                    type="button"
                    className="bp2-btn bp2-btn-sm bp2-btn-ghost"
                    onClick={() => {
                      setInspectSession(null)
                      setInspectMessages([])
                      setInspectError('')
                    }}
                  >
                    <ArrowLeft size={13} />
                    <span>返回会话列表</span>
                  </button>
                  <div className="bp2-sd-inspect-title" title={inspectSession.title}>
                    {inspectSession.title}
                  </div>
                  <span className="bp2-sd-readonly-badge">只读</span>
                </div>

                <div className="bp2-sd-messages">
                  {inspectError && <div className="bp2-sd-error">{inspectError}</div>}
                  {loadingInspect ? (
                    <div className="bp2-sd-empty">
                      <Loader2 size={18} className="bp2-spin" />
                      <span>正在加载会话消息…</span>
                    </div>
                  ) : inspectMessages.length === 0 ? (
                    <div className="bp2-sd-empty">
                      <History size={22} />
                      <span>该会话暂无消息记录</span>
                    </div>
                  ) : (
                    inspectMessages.map((msg) => {
                      const isUser = msg.role === 'user'
                      const isSystem = msg.role === 'system'
                      const reasoning = msg.reasoning || msg.metadata?.reasoning
                      const toolCalls = msg.toolCalls || msg.metadata?.toolCalls
                      const attachments = msg.attachments || msg.metadata?.attachments
                      return (
                        <div
                          key={String(msg.id)}
                          className={`bp2-sd-msg ${isUser ? 'is-user' : isSystem ? 'is-system' : 'is-assistant'}`}
                        >
                          <div className="bp2-sd-msg-meta">
                            <span className="bp2-sd-msg-sender">
                              {isUser ? '用户' : isSystem ? '系统' : bot.name}
                            </span>
                            {msg.createdAt && (
                              <span className="bp2-sd-msg-time bp2-mono">
                                {formatTime(msg.createdAt)}
                              </span>
                            )}
                          </div>
                          <div className="bp2-sd-msg-bubble">
                            {!isUser && (reasoning || (toolCalls && toolCalls.length > 0)) && (
                              <BotTrajectoryBlock
                                reasoning={reasoning}
                                toolCalls={toolCalls}
                                isStreaming={false}
                              />
                            )}
                            <BotMessageRichContent
                              content={msg.content}
                              members={membersForRich}
                              attachments={attachments}
                              onOpenArtifact={onOpenArtifact}
                              onPreviewImage={(img) => setLightboxImage(img)}
                            />
                          </div>
                        </div>
                      )
                    })
                  )}
                </div>
              </div>
            ) : (
              <div className="bp2-sd-session-list">
                {sessionsError && <div className="bp2-sd-error">{sessionsError}</div>}
                {loadingSessions && sessions.length === 0 ? (
                  <div className="bp2-sd-empty">
                    <Loader2 size={18} className="bp2-spin" />
                    <span>正在加载全部会话…</span>
                  </div>
                ) : sessions.length === 0 ? (
                  <div className="bp2-sd-empty">
                    <History size={24} />
                    <div className="bp2-sd-empty-title">暂无隔离会话记录</div>
                    <div className="bp2-sd-empty-sub">
                      该 Bot 参与的 1v1 私聊、群聊子会话与后台委派会话都会自动沉淀在这里。
                    </div>
                  </div>
                ) : (
                  sessions.map((s) => {
                    const meta = sessionKindMeta(s.kind)
                    return (
                      <div
                        key={s.sessionId}
                        role="button"
                        tabIndex={0}
                        className={`bp2-sd-session-card ${s.active ? 'is-active' : ''}`}
                        onClick={() => void handleOpenInspectSession(s)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault()
                            void handleOpenInspectSession(s)
                          }
                        }}
                      >
                        <div className="bp2-sd-session-card-top">
                          <span className={`bp2-sd-kind-badge ${meta.cls}`}>
                            {meta.icon}
                            <span>{meta.label}</span>
                          </span>
                          {s.active && <span className="bp2-sd-active-pill">当前活跃</span>}
                          <span className="bp2-sd-session-time bp2-mono">
                            <Clock size={11} />
                            <span>{formatTime(s.updatedAt) || '—'}</span>
                          </span>
                        </div>
                        <div className="bp2-sd-session-title">{s.title}</div>
                        {(s.lastAsk || s.lastReply) && (
                          <div className="bp2-sd-session-preview">
                            {s.lastAsk && (
                              <div className="bp2-sd-preview-line">
                                <span className="bp2-sd-preview-label">问：</span>
                                <span>{s.lastAsk}</span>
                              </div>
                            )}
                            {s.lastReply && (
                              <div className="bp2-sd-preview-line">
                                <span className="bp2-sd-preview-label">答：</span>
                                <span>{s.lastReply}</span>
                              </div>
                            )}
                          </div>
                        )}
                        <div className="bp2-sd-session-foot bp2-mono">
                          <span className="bp2-sd-session-foot-meta">
                            <span>{s.messageCount} 条消息</span>
                            <span>ID: {s.sessionId.slice(0, 14)}</span>
                          </span>
                          <button
                            type="button"
                            className="bp2-sd-session-delete-btn"
                            title="删除该会话"
                            aria-label={`删除会话 ${s.title}`}
                            onClick={(e) => {
                              e.stopPropagation()
                              setDeleteSessionError('')
                              setDeleteSessionTarget(s)
                            }}
                          >
                            <Trash2 size={12} />
                            <span>删除</span>
                          </button>
                        </div>
                      </div>
                    )
                  })
                )}
              </div>
            )}
          </div>
        )}
      </>
    )

  const overlays = (
    <>
      {/* 清空全部会话确认弹窗 */}
      {confirmClearAllOpen && (
        <div
          className="bot-modal-backdrop bp2-sd-confirm-backdrop"
          role="presentation"
          onClick={() => {
            if (!clearingAllSessions) setConfirmClearAllOpen(false)
          }}
        >
          <div
            className="bot-modal"
            style={{ width: 420 }}
            role="dialog"
            aria-modal="true"
            aria-label="确认清空全部会话"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="bot-modal-head">
              <h3>确认清空全部会话</h3>
              <button
                type="button"
                className="bot-icon-btn"
                disabled={clearingAllSessions}
                onClick={() => setConfirmClearAllOpen(false)}
                aria-label="关闭"
              >
                <X size={16} />
              </button>
            </div>
            <div className="bot-modal-body">
              <p className="bot-confirm-text">
                确定要清空 <strong>{bot.name}</strong> 的全部历史会话并重置一个全新的 1v1 私聊吗？此操作不可撤销。
              </p>
              {clearAllError && <div className="bot-form-error">{clearAllError}</div>}
            </div>
            <div className="bot-modal-foot">
              <button
                type="button"
                className="bot-btn-ghost"
                disabled={clearingAllSessions}
                onClick={() => setConfirmClearAllOpen(false)}
              >
                取消
              </button>
              <button
                type="button"
                className="bp2-btn bp2-btn-danger"
                disabled={clearingAllSessions}
                onClick={() => void handleConfirmClearAllSessions()}
              >
                {clearingAllSessions ? <Loader2 size={13} className="bp2-spin" /> : <Trash2 size={13} />}
                <span>{clearingAllSessions ? '清空中…' : '确认清空'}</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 删除单条会话确认弹窗 */}
      {deleteSessionTarget && (
        <div
          className="bot-modal-backdrop bp2-sd-confirm-backdrop"
          role="presentation"
          onClick={() => {
            if (!deletingSession) setDeleteSessionTarget(null)
          }}
        >
          <div
            className="bot-modal"
            style={{ width: 420 }}
            role="dialog"
            aria-modal="true"
            aria-label="确认删除会话"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="bot-modal-head">
              <h3>确认删除会话</h3>
              <button
                type="button"
                className="bot-icon-btn"
                disabled={deletingSession}
                onClick={() => setDeleteSessionTarget(null)}
                aria-label="关闭"
              >
                <X size={16} />
              </button>
            </div>
            <div className="bot-modal-body">
              <p className="bot-confirm-text">
                确定要删除会话 <strong>{deleteSessionTarget.title}</strong>（{deleteSessionTarget.messageCount} 条消息）吗？此操作不可撤销。
              </p>
              {deleteSessionError && <div className="bot-form-error">{deleteSessionError}</div>}
            </div>
            <div className="bot-modal-foot">
              <button
                type="button"
                className="bot-btn-ghost"
                disabled={deletingSession}
                onClick={() => setDeleteSessionTarget(null)}
              >
                取消
              </button>
              <button
                type="button"
                className="bp2-btn bp2-btn-danger"
                disabled={deletingSession}
                onClick={() => void handleConfirmDeleteSession()}
              >
                {deletingSession ? <Loader2 size={13} className="bp2-spin" /> : <Trash2 size={13} />}
                <span>{deletingSession ? '删除中…' : '确认删除'}</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {lightboxImage && (
        <div
          className="bot-gc-lightbox"
          role="dialog"
          aria-modal="true"
          aria-label="图片预览"
          onClick={() => setLightboxImage(null)}
        >
          <button
            type="button"
            className="bot-gc-lightbox-close"
            onClick={() => setLightboxImage(null)}
            aria-label="关闭图片预览"
          >
            <X size={18} />
          </button>
          <img
            className="bot-gc-lightbox-img"
            src={lightboxImage.src}
            alt={lightboxImage.alt || '预览图片'}
            onClick={(e) => e.stopPropagation()}
          />
        </div>
      )}
    </>
  )

  if (isInline) {
    return (
      <div
        className="bp2-session-inline"
        aria-label={`${bot.name} 专属会话与 1v1 私聊`}
      >
        {innerContent}
        {overlays}
      </div>
    )
  }

  return (
    <div
      className="bp2-drawer-backdrop"
      role="presentation"
      onClick={(e) => {
        if (e.target === e.currentTarget && onClose) onClose()
      }}
    >
      <aside
        className="bp2-drawer bp2-session-drawer"
        role="dialog"
        aria-modal="true"
        aria-label={`${bot.name} 专属会话与 1v1 私聊`}
      >
        {innerContent}
      </aside>
      {overlays}
    </div>
  )
}

export const BotSessionDrawer: React.FC<BotSessionDrawerProps> = ({
  bot,
  initialSessionId,
  onClose,
  onOpenArtifact,
}) => {
  if (!bot) return null
  return (
    <BotSessionView
      bot={bot}
      initialSessionId={initialSessionId}
      mode="drawer"
      onClose={onClose}
      onOpenArtifact={onOpenArtifact}
    />
  )
}

export default BotSessionDrawer
