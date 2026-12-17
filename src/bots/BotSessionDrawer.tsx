import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  Activity,
  ArrowLeft,
  ArrowUp,
  Bot,
  ChevronDown,
  GitBranch,
  History,
  Loader2,
  Lock,
  MessageSquare,
  MessageSquarePlus,
  Plus,
  RefreshCw,
  Trash2,
  Users,
  X,
} from 'lucide-react'
import {
  clearBotSessionsApi,
  deleteBotSessionApi,
  fetchBotOptionsApi,
  fetchBotSessionMessagesApi,
  fetchBotSessionsApi,
  resetBotHomeChatApi,
  sendBotHomeMessageApi,
  updateBotApi,
} from './botP1Api'
import type {
  BotGroupMember,
  BotModelOption,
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
type SessionFilterKind = 'all' | 'home' | 'group' | 'delegation'

interface HomeStreamingDraft {
  sessionId?: string
  content: string
  reasoning: string
  toolCalls: GroupToolCallRecord[]
  startedAt: string
}

const FILTER_OPTIONS: Array<{ key: SessionFilterKind; label: string }> = [
  { key: 'all', label: '全部' },
  { key: 'home', label: '私聊' },
  { key: 'group', label: '群聊' },
  { key: 'delegation', label: '委派' },
]

function avatarChar(name?: string, id?: string): string {
  const s = String(name || id || '?').trim()
  return s ? s.slice(0, 1).toUpperCase() : '?'
}

function hashToneClass(seed?: string): string {
  const str = String(seed || 'bot')
  let hash = 0
  for (let i = 0; i < str.length; i += 1) {
    hash = (hash * 31 + str.charCodeAt(i)) >>> 0
  }
  return `is-tone-${hash % 6}`
}

function formatShortTime(iso?: string): string {
  if (!iso) return ''
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  const hh = String(d.getHours()).padStart(2, '0')
  const mi = String(d.getMinutes()).padStart(2, '0')
  return `${hh}:${mi}`
}

function formatRelativeTime(iso?: string): string {
  if (!iso) return '—'
  const ts = Date.parse(iso)
  if (!Number.isFinite(ts)) return '—'
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000))
  if (diffSec < 60) return '刚刚'
  const diffMin = Math.floor(diffSec / 60)
  if (diffMin < 60) return `${diffMin}m前`
  const diffHour = Math.floor(diffMin / 60)
  if (diffHour < 24) return `${diffHour}h前`
  const diffDay = Math.floor(diffHour / 24)
  if (diffDay < 7) return `${diffDay}d前`
  const d = new Date(ts)
  const mm = String(d.getMonth() + 1).padStart(2, '0')
  const dd = String(d.getDate()).padStart(2, '0')
  return `${mm}-${dd}`
}

function sessionKindMeta(kind: string): {
  label: string
  cls: string
  icon: React.ReactNode
} {
  if (kind === 'home') {
    return { label: '私聊', cls: 'is-home', icon: <MessageSquare size={11} /> }
  }
  if (kind === 'group') {
    return { label: '群聊', cls: 'is-group', icon: <Users size={11} /> }
  }
  if (kind === 'delegation') {
    return { label: '委派', cls: 'is-delegation', icon: <GitBranch size={11} /> }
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

function sortSessionsForCatalog(
  list: BotSessionSummary[],
  activeHomeId: string,
): BotSessionSummary[] {
  return [...list].sort((a, b) => {
    const aIsActiveHome =
      a.kind === 'home' && (Boolean(a.active) || (Boolean(activeHomeId) && a.sessionId === activeHomeId))
    const bIsActiveHome =
      b.kind === 'home' && (Boolean(b.active) || (Boolean(activeHomeId) && b.sessionId === activeHomeId))
    if (aIsActiveHome !== bIsActiveHome) return aIsActiveHome ? -1 : 1
    const aTs = a.updatedAt ? Date.parse(a.updatedAt) : 0
    const bTs = b.updatedAt ? Date.parse(b.updatedAt) : 0
    const safeA = Number.isFinite(aTs) ? aTs : 0
    const safeB = Number.isFinite(bTs) ? bTs : 0
    if (safeB !== safeA) return safeB - safeA
    return a.sessionId.localeCompare(b.sessionId)
  })
}

function isSystemActivityMessage(msg: BotSessionMessage): boolean {
  const kind = String(msg.senderKind || '').toLowerCase()
  const eventKind = String(msg.metadata?.eventKind || '').toLowerCase()
  return (
    msg.role === 'system' ||
    kind === 'system' ||
    eventKind === 'dispatch' ||
    eventKind === 'followup'
  )
}

function sanitizeSessionMessages(list: BotSessionMessage[]): BotSessionMessage[] {
  const deduped = new Map<string, BotSessionMessage>()
  for (const msg of list) {
    if (!msg) continue
    const isSys = isSystemActivityMessage(msg)
    const hasContent = Boolean(String(msg.content || '').trim())
    const hasReasoning = Boolean(String(msg.reasoning || msg.metadata?.reasoning || '').trim())
    const hasTools = Boolean(
      (msg.toolCalls && msg.toolCalls.length > 0) ||
        (msg.metadata?.toolCalls && msg.metadata.toolCalls.length > 0),
    )
    const hasAttachments = Boolean(
      (msg.attachments && msg.attachments.length > 0) ||
        (msg.metadata?.attachments && msg.metadata.attachments.length > 0),
    )
    if (!isSys && !hasContent && !hasReasoning && !hasTools && !hasAttachments) {
      continue
    }
    deduped.set(String(msg.id), msg)
  }
  return Array.from(deduped.values())
}

const MessageSkeleton: React.FC = () => (
  <div className="bp2-sd-skeleton" aria-label="正在加载消息">
    <div className="bp2-sd-skel-row is-right">
      <div className="bp2-sd-skel-bubble is-short" />
    </div>
    <div className="bp2-sd-skel-row is-left">
      <div className="bp2-sd-skel-bubble is-long" />
    </div>
    <div className="bp2-sd-skel-row is-right">
      <div className="bp2-sd-skel-bubble is-mid" />
    </div>
    <div className="bp2-sd-skel-row is-left">
      <div className="bp2-sd-skel-bubble is-long" />
    </div>
  </div>
)

const CatalogSkeleton: React.FC = () => (
  <div className="bp2-sd-catalog-skeleton" aria-label="正在加载会话目录">
    {[0, 1, 2, 3].map((idx) => (
      <div key={idx} className="bp2-sd-catalog-skel-item">
        <div className="bp2-sd-skel-line is-w60" />
        <div className="bp2-sd-skel-line is-w90" />
        <div className="bp2-sd-skel-line is-w40" />
      </div>
    ))}
  </div>
)

export const BotSessionView: React.FC<BotSessionViewProps> = ({
  bot,
  initialSessionId,
  mode = 'drawer',
  onClose,
  onOpenArtifact,
  onToggleSidebar,
}) => {
  const isInline = mode === 'inline'

  // 抽屉模式 Tab
  const [activeTab, setActiveTab] = useState<DrawerTabKey>('home')
  // 内联模式类型筛选与历史会话切换弹层
  const [filterKind, setFilterKind] = useState<SessionFilterKind>('all')
  const [pickerOpen, setPickerOpen] = useState(false)
  const pickerRef = useRef<HTMLDivElement | null>(null)

  // 会话列表态
  const [sessions, setSessions] = useState<BotSessionSummary[]>([])
  const [loadingSessions, setLoadingSessions] = useState(true)
  const [sessionsError, setSessionsError] = useState('')

  // 当前活跃 1v1 私聊态
  const [homeSessionId, setHomeSessionId] = useState<string>('')
  const [homeMessages, setHomeMessages] = useState<BotSessionMessage[]>([])
  const [loadingHome, setLoadingHome] = useState(true)
  const [homeError, setHomeError] = useState('')
  const [inputText, setInputText] = useState('')
  const [sending, setSending] = useState(false)
  const [resetting, setResetting] = useState(false)
  const [streamingDraft, setStreamingDraft] = useState<HomeStreamingDraft | null>(null)
  const [modelOptions, setModelOptions] = useState<BotModelOption[]>([])
  const [selectedModel, setSelectedModel] = useState<string>(() => bot.modelId || '')
  const [savingModel, setSavingModel] = useState(false)

  // 选中的子会话（内联模式主从联动 & 抽屉模式全部会话详情）
  const [selectedSessionId, setSelectedSessionId] = useState<string>('')
  const [selectedSessionMessages, setSelectedSessionMessages] = useState<BotSessionMessage[]>([])
  const [loadingSelected, setLoadingSelected] = useState(false)
  const [selectedError, setSelectedError] = useState('')
  const [inspectSessionFallback, setInspectSessionFallback] = useState<BotSessionSummary | null>(null)

  // 图片灯箱预览
  const [lightboxImage, setLightboxImage] = useState<PreviewImagePayload | null>(null)

  // 站内暗色二次确认弹窗（禁止 window.confirm）
  const [confirmClearAllOpen, setConfirmClearAllOpen] = useState(false)
  const [clearingAllSessions, setClearingAllSessions] = useState(false)
  const [clearAllError, setClearAllError] = useState('')
  const [deleteSessionTarget, setDeleteSessionTarget] = useState<BotSessionSummary | null>(null)
  const [deletingSession, setDeletingSession] = useState(false)
  const [deleteSessionError, setDeleteSessionError] = useState('')

  // Refs & 竞态序列号
  const messageEndRef = useRef<HTMLDivElement | null>(null)
  const botIdRef = useRef<string>(bot.id)
  botIdRef.current = bot.id
  const homeSessionIdRef = useRef<string>(homeSessionId)
  homeSessionIdRef.current = homeSessionId
  const selectedSessionIdRef = useRef<string>(selectedSessionId)
  selectedSessionIdRef.current = selectedSessionId

  const sessionsReqSeqRef = useRef(0)
  const homeMsgReqSeqRef = useRef(0)
  const selectedMsgReqSeqRef = useRef(0)

  const membersForRich = useMemo<BotGroupMember[]>(() => {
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
    const raw = (bot.description || bot.soul || '').trim()
    if (!raw) return '暂无角色简介'
    const singleLine = raw.replace(/\s+/g, ' ')
    return singleLine.length > 84 ? `${singleLine.slice(0, 84)}…` : singleLine
  }, [bot])

  const botToneClass = useMemo(() => hashToneClass(bot.id || bot.name), [bot.id, bot.name])

  const hasFallbackModelOption = useMemo(
    () => Boolean(selectedModel && !modelOptions.some((m) => m.id === selectedModel)),
    [modelOptions, selectedModel],
  )

  useEffect(() => {
    let cancelled = false
    void fetchBotOptionsApi().then((opts) => {
      if (!cancelled) {
        setModelOptions(opts.models || [])
      }
    })
    return () => {
      cancelled = true
    }
  }, [])

  useEffect(() => {
    setSelectedModel(bot.modelId || '')
  }, [bot.id, bot.modelId])

  const sortedSessions = useMemo(
    () => sortSessionsForCatalog(sessions, homeSessionId),
    [sessions, homeSessionId],
  )

  const filteredSessions = useMemo(() => {
    if (filterKind === 'all') return sortedSessions
    return sortedSessions.filter((s) => s.kind === filterKind)
  }, [sortedSessions, filterKind])

  const activeHomeSession = useMemo(
    () =>
      sessions.find((s) => s.sessionId === homeSessionId) || pickActiveHomeSession(sessions),
    [sessions, homeSessionId],
  )

  const selectedSession = useMemo(() => {
    if (!selectedSessionId) return null
    const matched = sessions.find((s) => s.sessionId === selectedSessionId)
    if (matched) return matched
    if (inspectSessionFallback && inspectSessionFallback.sessionId === selectedSessionId) {
      return inspectSessionFallback
    }
    return null
  }, [sessions, selectedSessionId, inspectSessionFallback])

  const isSelectedActiveHome = useMemo(() => {
    if (!selectedSessionId) return true
    if (homeSessionId && selectedSessionId === homeSessionId) return true
    if (selectedSession && selectedSession.kind === 'home' && selectedSession.active) return true
    return false
  }, [selectedSessionId, homeSessionId, selectedSession])

  const scrollToBottom = useCallback(() => {
    window.requestAnimationFrame(() => {
      messageEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' })
    })
  }, [])

  const loadHomeMessages = useCallback(
    async (targetBotId: string, targetSessionId: string, silent = false) => {
      const reqSeq = ++homeMsgReqSeqRef.current
      if (!targetBotId || !targetSessionId) {
        if (botIdRef.current === targetBotId && homeMsgReqSeqRef.current === reqSeq) {
          setHomeMessages([])
          if (!silent) setLoadingHome(false)
        }
        return
      }
      if (!silent) {
        setLoadingHome(true)
        setHomeError('')
      }
      try {
        const list = await fetchBotSessionMessagesApi(targetBotId, targetSessionId)
        if (botIdRef.current !== targetBotId || homeMsgReqSeqRef.current !== reqSeq) return
        setHomeMessages(sanitizeSessionMessages(list))
        scrollToBottom()
      } catch (err) {
        if (botIdRef.current !== targetBotId || homeMsgReqSeqRef.current !== reqSeq) return
        if (!silent) {
          setHomeError(err instanceof Error ? err.message : '加载私聊记录失败')
        }
      } finally {
        if (!silent && botIdRef.current === targetBotId && homeMsgReqSeqRef.current === reqSeq) {
          setLoadingHome(false)
        }
      }
    },
    [scrollToBottom],
  )

  const loadSelectedMessages = useCallback(
    async (targetBotId: string, targetSessionId: string) => {
      const reqSeq = ++selectedMsgReqSeqRef.current
      if (!targetBotId || !targetSessionId) {
        if (botIdRef.current === targetBotId && selectedMsgReqSeqRef.current === reqSeq) {
          setSelectedSessionMessages([])
          setLoadingSelected(false)
        }
        return
      }
      setLoadingSelected(true)
      setSelectedError('')
      setSelectedSessionMessages([])
      try {
        const list = await fetchBotSessionMessagesApi(targetBotId, targetSessionId)
        if (
          botIdRef.current !== targetBotId ||
          selectedMsgReqSeqRef.current !== reqSeq
        ) {
          return
        }
        setSelectedSessionMessages(sanitizeSessionMessages(list))
      } catch (err) {
        if (
          botIdRef.current !== targetBotId ||
          selectedMsgReqSeqRef.current !== reqSeq
        ) {
          return
        }
        setSelectedError(err instanceof Error ? err.message : '加载会话消息失败')
      } finally {
        if (
          botIdRef.current === targetBotId &&
          selectedMsgReqSeqRef.current === reqSeq
        ) {
          setLoadingSelected(false)
        }
      }
    },
    [],
  )

  const loadSessions = useCallback(
    async (
      targetBotId: string,
      opts?: { silent?: boolean; reloadHome?: boolean; preferredSessionId?: string },
    ) => {
      if (!targetBotId) return
      const reqSeq = ++sessionsReqSeqRef.current
      const silent = Boolean(opts?.silent)
      if (!silent) {
        setLoadingSessions(true)
        setSessionsError('')
      }
      try {
        const list = await fetchBotSessionsApi(targetBotId)
        if (botIdRef.current !== targetBotId || sessionsReqSeqRef.current !== reqSeq) return
        setSessions(list)

        const activeHome = pickActiveHomeSession(list)
        const nextHomeId = activeHome?.sessionId || ''
        setHomeSessionId(nextHomeId)

        const preferred = (opts?.preferredSessionId || '').trim()
        if (preferred) {
          setSelectedSessionId(preferred)
        } else if (isInline) {
          const currentSel = selectedSessionIdRef.current
          const stillExists = currentSel && list.some((s) => s.sessionId === currentSel)
          if (!stillExists) {
            setSelectedSessionId(nextHomeId || list[0]?.sessionId || '')
          }
        }

        if (opts?.reloadHome !== false) {
          if (nextHomeId) {
            await loadHomeMessages(targetBotId, nextHomeId, silent)
          } else if (botIdRef.current === targetBotId && sessionsReqSeqRef.current === reqSeq) {
            setHomeMessages([])
            setLoadingHome(false)
          }
        }
      } catch (err) {
        if (botIdRef.current !== targetBotId || sessionsReqSeqRef.current !== reqSeq) return
        if (!silent) {
          setSessionsError(err instanceof Error ? err.message : '加载会话列表失败')
          setLoadingHome(false)
        }
      } finally {
        if (!silent && botIdRef.current === targetBotId && sessionsReqSeqRef.current === reqSeq) {
          setLoadingSessions(false)
        }
      }
    },
    [isInline, loadHomeMessages],
  )

  // 切换 Bot 或 initialSessionId 时立即清空旧状态并展示暗色骨架屏（防串台根因修复）
  useEffect(() => {
    let cancelled = false
    const targetBotId = bot.id
    const targetSid = (initialSessionId || '').trim()

    // 递增所有请求序号，丢弃切换前残留的在途响应
    sessionsReqSeqRef.current += 1
    homeMsgReqSeqRef.current += 1
    selectedMsgReqSeqRef.current += 1

    setSessions([])
    setHomeSessionId('')
    setHomeMessages([])
    setSelectedSessionId(targetSid)
    setSelectedSessionMessages([])
    setInspectSessionFallback(null)
    setStreamingDraft(null)
    setSending(false)
    setResetting(false)
    setInputText('')
    setHomeError('')
    setSessionsError('')
    setSelectedError('')
    setFilterKind('all')
    setPickerOpen(false)
    setLoadingSessions(true)
    setLoadingHome(!targetSid)

    if (targetSid) {
      setActiveTab('sessions')
      setInspectSessionFallback({
        sessionId: targetSid,
        kind: 'delegation',
        title: `会话 ${targetSid}`,
        messageCount: 0,
        updatedAt: '',
      })
      void (async () => {
        if (cancelled) return
        await Promise.all([
          loadSessions(targetBotId, {
            silent: false,
            reloadHome: false,
            preferredSessionId: targetSid,
          }),
          loadSelectedMessages(targetBotId, targetSid),
        ])
      })()
    } else {
      setActiveTab('home')
      void loadSessions(targetBotId, { silent: false, reloadHome: true })
    }

    return () => {
      cancelled = true
    }
  }, [bot.id, initialSessionId, loadSelectedMessages, loadSessions])

  // Esc 关闭确认弹窗 / 灯箱 / 抽屉
  useEffect(() => {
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
        if (pickerOpen) {
          setPickerOpen(false)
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
    clearingAllSessions,
    confirmClearAllOpen,
    deleteSessionTarget,
    deletingSession,
    lightboxImage,
    mode,
    onClose,
    pickerOpen,
  ])

  // 点击外部关闭历史会话切换弹层
  useEffect(() => {
    if (!pickerOpen) return
    const onMouseDown = (e: MouseEvent) => {
      if (pickerRef.current && !pickerRef.current.contains(e.target as Node)) {
        setPickerOpen(false)
      }
    }
    document.addEventListener('mousedown', onMouseDown)
    return () => document.removeEventListener('mousedown', onMouseDown)
  }, [pickerOpen])

  // 订阅 SSE bot.home_* 流式事件
  useEffect(() => {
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
        scrollToBottom()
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
        scrollToBottom()
        return
      }

      if (et === 'bot.home_tool_call') {
        const rawCall =
          p.toolCall && typeof p.toolCall === 'object'
            ? (p.toolCall as Record<string, unknown>)
            : p
        const callId = String(rawCall.callId ?? rawCall.toolCallId ?? rawCall.id ?? `tc-${Date.now()}`)
        const toolName = String(rawCall.toolName ?? rawCall.name ?? 'tool')
        const args =
          rawCall.args !== undefined
            ? rawCall.args
            : rawCall.input !== undefined
              ? rawCall.input
              : rawCall.arguments
        const description =
          typeof rawCall.description === 'string' && rawCall.description.trim()
            ? rawCall.description.trim()
            : undefined
        const subCalls = Array.isArray(rawCall.subCalls)
          ? (rawCall.subCalls as GroupToolCallRecord['subCalls'])
          : undefined
        setStreamingDraft((prev) => {
          const existing = prev?.toolCalls || []
          const idx = existing.findIndex(
            (c) =>
              (c.callId && c.callId === callId) ||
              (c.toolCallId && c.toolCallId === callId) ||
              (c.id && c.id === callId),
          )
          const nextCall: GroupToolCallRecord = {
            id: callId,
            callId,
            toolCallId: callId,
            name: toolName,
            toolName,
            ...(description ? { description } : {}),
            status: 'running',
            ...(args !== undefined ? { args } : {}),
            ...(subCalls ? { subCalls } : {}),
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
        scrollToBottom()
        return
      }

      if (et === 'bot.home_tool_result') {
        const rawRes =
          p.toolCall && typeof p.toolCall === 'object'
            ? (p.toolCall as Record<string, unknown>)
            : p
        const callId = String(rawRes.callId ?? rawRes.toolCallId ?? rawRes.id ?? '')
        const toolName = String(rawRes.toolName ?? rawRes.name ?? 'tool')
        const result = rawRes.result !== undefined ? rawRes.result : rawRes.output
        const errorText = typeof rawRes.error === 'string' ? rawRes.error : undefined
        const durationMs = typeof rawRes.durationMs === 'number' ? rawRes.durationMs : undefined
        const description =
          typeof rawRes.description === 'string' && rawRes.description.trim()
            ? rawRes.description.trim()
            : undefined
        const subCalls = Array.isArray(rawRes.subCalls)
          ? (rawRes.subCalls as GroupToolCallRecord['subCalls'])
          : undefined
        const statusRaw = String(rawRes.status || (errorText ? 'error' : 'success')).toLowerCase()
        const status: 'running' | 'success' | 'error' =
          statusRaw === 'error' || statusRaw === 'failed'
            ? 'error'
            : statusRaw === 'running'
              ? 'running'
              : 'success'

        setStreamingDraft((prev) => {
          const existing = prev?.toolCalls || []
          const idx = existing.findIndex((c) => {
            if (callId) {
              return c.callId === callId || c.toolCallId === callId || c.id === callId
            }
            const existingName = c.toolName ?? c.name ?? ''
            return existingName === toolName && c.status === 'running'
          })
          const patch: Partial<GroupToolCallRecord> = {
            status,
            ...(toolName && toolName !== 'tool' ? { name: toolName, toolName } : {}),
            ...(description ? { description } : {}),
            ...(result !== undefined ? { result } : {}),
            ...(subCalls ? { subCalls } : {}),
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
                    id: callId || `tc-${Date.now()}`,
                    callId: callId || undefined,
                    toolCallId: callId || undefined,
                    name: toolName,
                    toolName,
                    ...(description ? { description } : {}),
                    status,
                    ...(result !== undefined ? { result } : {}),
                    ...(subCalls ? { subCalls } : {}),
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
        scrollToBottom()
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
  }, [bot.id, loadHomeMessages, loadSessions, scrollToBottom])

  const handleSelectSession = useCallback(
    async (session: BotSessionSummary) => {
      setSelectedSessionId(session.sessionId)
      setInspectSessionFallback(session)
      setPickerOpen(false)
      const isHomeActive =
        session.kind === 'home' &&
        (Boolean(session.active) || session.sessionId === homeSessionIdRef.current)
      if (isHomeActive) {
        setHomeSessionId(session.sessionId)
        if (!isInline) {
          setActiveTab('home')
        }
        void loadHomeMessages(bot.id, session.sessionId, false)
      } else {
        await loadSelectedMessages(bot.id, session.sessionId)
      }
    },
    [bot.id, isInline, loadHomeMessages, loadSelectedMessages],
  )

  const handleReturnToActiveHome = useCallback(() => {
    const targetHomeId = homeSessionIdRef.current || activeHomeSession?.sessionId || ''
    setSelectedSessionId(targetHomeId)
    setInspectSessionFallback(null)
    if (!isInline) {
      setActiveTab('home')
    }
    if (targetHomeId) {
      void loadHomeMessages(bot.id, targetHomeId, false)
    }
  }, [activeHomeSession, bot.id, isInline, loadHomeMessages])

  const handleResetHomeChat = useCallback(async () => {
    if (resetting || sending) return
    setResetting(true)
    setHomeError('')
    try {
      const res = await resetBotHomeChatApi(bot.id)
      if (botIdRef.current !== bot.id) return
      setStreamingDraft(null)
      setHomeMessages([])
      const nextSid = res.sessionId || ''
      if (nextSid) {
        setHomeSessionId(nextSid)
        setSelectedSessionId(nextSid)
      }
      setInspectSessionFallback(null)
      setActiveTab('home')
      setFilterKind('all')
      await loadSessions(bot.id, {
        silent: true,
        reloadHome: true,
        preferredSessionId: nextSid || undefined,
      })
    } catch (err) {
      if (botIdRef.current !== bot.id) return
      setHomeError(err instanceof Error ? err.message : '新建私聊失败')
    } finally {
      if (botIdRef.current === bot.id) {
        setResetting(false)
      }
    }
  }, [bot.id, loadSessions, resetting, sending])

  const handleConfirmClearAllSessions = useCallback(async () => {
    if (clearingAllSessions) return
    setClearingAllSessions(true)
    setClearAllError('')
    try {
      const res = await clearBotSessionsApi(bot.id)
      if (botIdRef.current !== bot.id) return
      setStreamingDraft(null)
      setHomeMessages([])
      setSelectedSessionMessages([])
      setSelectedError('')
      setInspectSessionFallback(null)
      const nextSid = res.sessionId || ''
      setHomeSessionId(nextSid)
      setSelectedSessionId(nextSid)
      setConfirmClearAllOpen(false)
      await loadSessions(bot.id, {
        silent: false,
        reloadHome: true,
        preferredSessionId: nextSid || undefined,
      })
    } catch (err) {
      if (botIdRef.current !== bot.id) return
      setClearAllError(err instanceof Error ? err.message : '清空全部会话失败')
    } finally {
      if (botIdRef.current === bot.id) {
        setClearingAllSessions(false)
      }
    }
  }, [bot.id, clearingAllSessions, loadSessions])

  const handleConfirmDeleteSession = useCallback(async () => {
    if (!deleteSessionTarget || deletingSession) return
    setDeletingSession(true)
    setDeleteSessionError('')
    try {
      const targetId = deleteSessionTarget.sessionId
      await deleteBotSessionApi(bot.id, targetId)
      if (botIdRef.current !== bot.id) return
      const deletedIsSelected = selectedSessionIdRef.current === targetId
      const deletedIsHome = homeSessionIdRef.current === targetId
      if (deletedIsSelected) {
        setSelectedSessionId('')
        setSelectedSessionMessages([])
        setSelectedError('')
        setInspectSessionFallback(null)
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
  }, [bot.id, deleteSessionTarget, deletingSession, loadSessions])

  const handleSendHomeMessage = useCallback(async () => {
    if (sending) return
    const text = inputText.trim()
    if (!text) return

    setInputText('')
    setHomeError('')
    setSending(true)

    const optimisticId = `opt-${Date.now()}`
    const optimisticMsg: BotSessionMessage = {
      id: optimisticId,
      role: 'user',
      senderName: '我',
      content: text,
      createdAt: new Date().toISOString(),
    }
    setHomeMessages((prev) => [...prev, optimisticMsg])
    scrollToBottom()

    try {
      const trimmedModel = selectedModel.trim()
      const res = await sendBotHomeMessageApi(
        bot.id,
        text,
        trimmedModel ? { modelOverride: trimmedModel } : undefined,
      )
      if (botIdRef.current !== bot.id) return
      const nextSid = res.sessionId || homeSessionIdRef.current
      if (nextSid && nextSid !== homeSessionIdRef.current) {
        setHomeSessionId(nextSid)
        if (isInline && isSelectedActiveHome) {
          setSelectedSessionId(nextSid)
        }
      }
      if (res.assistantMessage || res.reply) {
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
  }, [
    bot.id,
    inputText,
    isInline,
    isSelectedActiveHome,
    loadHomeMessages,
    loadSessions,
    scrollToBottom,
    selectedModel,
    sending,
  ])

  const handleModelChange = useCallback(
    async (nextModel: string) => {
      setSelectedModel(nextModel)
      setSavingModel(true)
      try {
        await updateBotApi(bot.id, { modelId: nextModel })
      } catch (err) {
        if (botIdRef.current === bot.id) {
          setHomeError(err instanceof Error ? err.message : '更新模型配置失败')
        }
      } finally {
        if (botIdRef.current === bot.id) {
          setSavingModel(false)
        }
      }
    },
    [bot.id],
  )

  const handleInputKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault()
      void handleSendHomeMessage()
    }
  }

  // 统一消息项渲染（支持真实 senderName 与紧凑居中系统事件条）
  const renderMessageItem = (
    msg: BotSessionMessage,
    idx?: number,
    list?: BotSessionMessage[],
  ) => {
    if (isSystemActivityMessage(msg)) {
      const eventKind = String(msg.metadata?.eventKind || '').toLowerCase()
      return (
        <div key={String(msg.id)} className="bp2-sd-system-row">
          <div
            className={`bp2-sd-system-pill ${
              eventKind === 'followup' ? 'is-followup' : eventKind === 'dispatch' ? 'is-dispatch' : ''
            }`}
          >
            <Activity size={11} className="bp2-sd-system-icon" />
            <span className="bp2-sd-system-text">
              {msg.content || (eventKind === 'dispatch' ? '已派发后台任务' : '系统事件')}
            </span>
            {msg.createdAt && (
              <span className="bp2-sd-system-time bp2-mono">
                {formatShortTime(msg.createdAt)}
              </span>
            )}
          </div>
        </div>
      )
    }

    const isUser = msg.role === 'user'
    const prevMsg =
      typeof idx === 'number' && Array.isArray(list) && idx > 0 ? list[idx - 1] : null
    const prevIsSystem = !prevMsg || isSystemActivityMessage(prevMsg)
    const isGrouped =
      !prevIsSystem &&
      prevMsg!.role === msg.role &&
      (isUser ||
        ((prevMsg!.senderId || '') === (msg.senderId || '') &&
          (prevMsg!.senderName || bot.name) === (msg.senderName || bot.name)))
    const senderLabel = isUser
      ? msg.senderName || '我'
      : msg.senderName || bot.name
    const senderTone = hashToneClass(msg.senderId || senderLabel)
    const reasoning = msg.reasoning || msg.metadata?.reasoning
    const toolCalls = msg.toolCalls || msg.metadata?.toolCalls
    const attachments = msg.attachments || msg.metadata?.attachments

    return (
      <div
        key={String(msg.id)}
        className={`bp2-sd-msg ${isUser ? 'is-user' : 'is-assistant'}${
          isGrouped ? ' is-grouped' : ''
        }`}
      >
        <div className="bp2-sd-msg-meta">
          {!isUser && (
            <span className={`bp2-sd-msg-avatar ${senderTone}`} aria-hidden="true">
              {(!msg.senderId || msg.senderId === bot.id) && bot.iconUrl ? (
                <img src={bot.iconUrl} alt={senderLabel} />
              ) : (
                avatarChar(senderLabel, msg.senderId)
              )}
            </span>
          )}
          <span className="bp2-sd-msg-sender">{senderLabel}</span>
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
  }

  // 统一会话目录卡片渲染（三行紧凑结构）
  const renderSessionCard = (s: BotSessionSummary, isSelected: boolean) => {
    const meta = sessionKindMeta(s.kind)
    const isActiveHome =
      s.kind === 'home' && (Boolean(s.active) || s.sessionId === homeSessionId)
    const summaryText = (s.lastReply || s.lastAsk || '').replace(/\s+/g, ' ').trim()

    return (
      <div
        key={s.sessionId}
        role="button"
        tabIndex={0}
        aria-current={isSelected ? 'true' : undefined}
        className={`bp2-sd-cat-item ${isSelected ? 'is-selected' : ''} ${
          isActiveHome ? 'is-active-home' : ''
        }`}
        onClick={() => void handleSelectSession(s)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault()
            void handleSelectSession(s)
          }
        }}
      >
        <div className="bp2-sd-cat-row1">
          <span className={`bp2-sd-kind-badge ${meta.cls}`}>
            {meta.icon}
            <span>{meta.label}</span>
          </span>
          {isActiveHome && <span className="bp2-sd-live-dot" title="当前活跃 1v1 私聊" />}
          <span className="bp2-sd-cat-title" title={s.title}>
            {s.title}
          </span>
          <button
            type="button"
            className="bp2-sd-cat-del"
            title="删除该会话"
            aria-label={`删除会话 ${s.title}`}
            onClick={(e) => {
              e.stopPropagation()
              setDeleteSessionError('')
              setDeleteSessionTarget(s)
            }}
          >
            <Trash2 size={12} />
          </button>
        </div>

        <div className={`bp2-sd-cat-summary ${summaryText ? '' : 'is-empty'}`}>
          {summaryText || '暂无消息'}
        </div>

        <div className="bp2-sd-cat-meta bp2-mono">
          <span>{s.messageCount} 条</span>
          <span>{formatRelativeTime(s.updatedAt)}</span>
        </div>
      </div>
    )
  }

  // 只读引导条
  const renderReadonlyFooter = () => (
    <div className="bp2-sd-readonly-bar">
      <div className="bp2-sd-readonly-hint">
        <Lock size={13} />
        <span>该会话为历史只读记录，无法继续输入</span>
      </div>
      <button
        type="button"
        className="bp2-btn bp2-btn-sm bp2-btn-primary"
        onClick={handleReturnToActiveHome}
      >
        <MessageSquare size={12} />
        <span>回到当前 1v1 私聊</span>
      </button>
    </div>
  )

  // 流式输入框（与群聊统一 OrcaComposer 圆角大输入框）
  const renderComposer = () => (
    <div className="bp2-sd-composer">
      <div className="orca-composer bp2-sd-orca-composer">
        <textarea
          className="orca-composer-textarea bp2-sd-textarea"
          rows={2}
          value={inputText}
          onChange={(e) => {
            setInputText(e.target.value)
            e.currentTarget.style.height = 'auto'
            e.currentTarget.style.height = `${Math.min(e.currentTarget.scrollHeight, 180)}px`
          }}
          onKeyDown={handleInputKeyDown}
          placeholder={`给 ${bot.name} 发私聊消息…（Enter 发送，Shift+Enter 换行）`}
          disabled={sending}
        />
        <div className="orca-composer-toolbar">
          <div className="orca-composer-tools-left">
            <label className="orca-model-pill" title="切换该 Bot 默认模型并立即生效">
              <span className="orca-model-pill-label">模型</span>
              <select
                className="orca-model-pill-select"
                aria-label="私聊模型选择"
                value={selectedModel}
                disabled={sending || savingModel}
                onChange={(e) => void handleModelChange(e.target.value)}
              >
                <option value="">跟随系统默认</option>
                {hasFallbackModelOption && (
                  <option value={selectedModel}>{selectedModel}</option>
                )}
                {modelOptions.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.label || m.id}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <div className="orca-composer-tools-right">
            <button
              type="button"
              className="orca-send-btn bp2-sd-send-btn"
              onClick={() => void handleSendHomeMessage()}
              disabled={sending || !inputText.trim()}
              title="发送 (Enter)"
              aria-label="发送私聊消息"
            >
              {sending ? (
                <Loader2 size={15} className="bp2-spin" />
              ) : (
                <ArrowUp size={16} strokeWidth={2.4} />
              )}
            </button>
          </div>
        </div>
      </div>
    </div>
  )

  // 流式草稿气泡
  const renderStreamingBubble = () => {
    if (!streamingDraft) return null
    return (
      <div className="bp2-sd-msg is-assistant is-streaming">
        <div className="bp2-sd-msg-meta">
          <span className={`bp2-sd-msg-avatar ${botToneClass}`} aria-hidden="true">
            {bot.iconUrl ? (
              <img src={bot.iconUrl} alt={bot.name} />
            ) : (
              avatarChar(bot.name, bot.id)
            )}
          </span>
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
            <>
              <BotMessageRichContent
                content={streamingDraft.content}
                members={membersForRich}
                onOpenArtifact={onOpenArtifact}
                onPreviewImage={(img) => setLightboxImage(img)}
              />
              <span className="bot-gc-stream-cursor" aria-hidden="true" />
            </>
          ) : (
            !streamingDraft.reasoning &&
            streamingDraft.toolCalls.length === 0 && (
              <div className="bp2-sd-typing">正在思考…</div>
            )
          )}
        </div>
      </div>
    )
  }

  // 站内暗色二次确认弹窗与图片灯箱
  const overlays = (
    <>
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

  // ============================================================================
  // 1. 内联模式（mode="inline"）：单行 48px 极简顶栏 + 居中阅读流 + 历史会话切换 Popover
  // ============================================================================
  if (isInline) {
    const activeDetailSession = isSelectedActiveHome
      ? activeHomeSession || selectedSession
      : selectedSession
    const activeMessages = isSelectedActiveHome ? homeMessages : selectedSessionMessages
    const activeLoading = isSelectedActiveHome ? loadingHome : loadingSelected
    const activeError = isSelectedActiveHome ? homeError : selectedError
    const activeMsgCount = activeMessages.length || activeDetailSession?.messageCount || 0
    const activeSessionTitle = activeDetailSession?.title || '当前 1v1 私聊'

    return (
      <div
        className="bp2-session-inline orca-sd-inline"
        aria-label={`${bot.name} 专属会话与 1v1 私聊`}
      >
        {/* 单行 48px 极简顶栏 */}
        <header className="bp2-sd-inline-bar orca-sd-header">
          <div className="orca-sd-header-left">
            {onToggleSidebar && (
              <button
                type="button"
                className="bot-gc-mobile-toggle"
                onClick={onToggleSidebar}
                aria-label="切换会话列表"
              >
                列表
              </button>
            )}
            <span className={`bp2-sd-avatar orca-sd-avatar ${botToneClass}`} aria-hidden="true">
              {bot.iconUrl ? (
                <img src={bot.iconUrl} alt={bot.name} />
              ) : (
                avatarChar(bot.name, bot.id)
              )}
            </span>
            <h2 className="orca-sd-bot-name" title={bot.name}>
              {bot.name}
            </h2>
            <span className="orca-sd-slash" aria-hidden="true">/</span>

            {/* 紧凑历史会话切换按钮 + Popover */}
            <div className="orca-session-picker-wrap" ref={pickerRef}>
              <button
                type="button"
                className={`orca-session-picker-btn ${pickerOpen ? 'is-open' : ''}`}
                aria-expanded={pickerOpen}
                aria-haspopup="dialog"
                title="切换历史会话"
                onClick={() => setPickerOpen((v) => !v)}
              >
                <span className="orca-session-picker-title">{activeSessionTitle}</span>
                <span className="orca-session-picker-sep" aria-hidden="true">·</span>
                <span className="orca-session-picker-count bp2-mono">{activeMsgCount} 条</span>
                <ChevronDown
                  size={13}
                  className={`orca-session-picker-caret ${pickerOpen ? 'is-open' : ''}`}
                  aria-hidden="true"
                />
              </button>

              {pickerOpen && (
                <div
                  className="orca-session-picker-popover"
                  role="dialog"
                  aria-label="切换历史会话"
                >
                  <div className="orca-session-picker-filters" role="tablist" aria-label="会话类型筛选">
                    {FILTER_OPTIONS.map((opt) => (
                      <button
                        key={opt.key}
                        type="button"
                        role="tab"
                        aria-selected={filterKind === opt.key}
                        className={`orca-session-picker-filter-pill ${filterKind === opt.key ? 'is-active' : ''}`}
                        onClick={() => setFilterKind(opt.key)}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>

                  <div className="orca-session-picker-list">
                    {sessionsError && <div className="bp2-sd-error">{sessionsError}</div>}
                    {loadingSessions && sessions.length === 0 ? (
                      <CatalogSkeleton />
                    ) : filteredSessions.length === 0 ? (
                      <div className="bp2-sd-catalog-empty">
                        <History size={18} />
                        <span>{filterKind === 'all' ? '暂无会话记录' : '该类型下暂无会话'}</span>
                      </div>
                    ) : (
                      filteredSessions.map((s) =>
                        renderSessionCard(
                          s,
                          s.sessionId === (selectedSessionId || homeSessionId),
                        ),
                      )
                    )}
                  </div>
                </div>
              )}
            </div>

            {!isSelectedActiveHome && (
              <span className="bp2-sd-readonly-badge">历史只读</span>
            )}
          </div>

          <div className="orca-sd-header-actions">
            <button
              type="button"
              className="orca-sd-icon-btn"
              onClick={() => void handleResetHomeChat()}
              disabled={resetting || sending || clearingAllSessions}
              title="新建私聊（归档当前 1v1 私聊并开启全新对话）"
              aria-label="新建私聊"
            >
              {resetting ? <Loader2 size={14} className="bp2-spin" /> : <Plus size={15} />}
            </button>
            <button
              type="button"
              className="orca-sd-icon-btn is-danger"
              onClick={() => {
                setClearAllError('')
                setConfirmClearAllOpen(true)
              }}
              disabled={clearingAllSessions || sending || resetting}
              title="清空该 Bot 全部历史会话并重置 1v1 私聊"
              aria-label="清空全部会话"
            >
              <Trash2 size={14} />
            </button>
          </div>
        </header>

        {/* 单一通透主聊天视口（780px 居中阅读流） */}
        <main className="bp2-sd-detail orca-sd-main">
          {/* 消息流 */}
          <div className="bp2-sd-messages is-inline" role="log" aria-live="polite">
            <div className="bp2-sd-messages-inner">
              {activeError && <div className="bp2-sd-error">{activeError}</div>}

              {activeLoading && activeMessages.length === 0 ? (
                <MessageSkeleton />
              ) : activeMessages.length === 0 && !(isSelectedActiveHome && streamingDraft) ? (
                <div className="bp2-sd-empty">
                  <Bot size={26} />
                  <div className="bp2-sd-empty-title">
                    {isSelectedActiveHome
                      ? `与「${bot.name}」开始 1v1 私聊`
                      : '该会话暂无消息记录'}
                  </div>
                  <div className="bp2-sd-empty-sub">
                    {isSelectedActiveHome
                      ? '此处的对话与群聊、后台委派会话隔离，可随时点击右上角「+」归档重开。'
                      : '可点击顶栏会话切换器查看其他会话，或点击下方按钮回到当前 1v1 私聊。'}
                  </div>
                </div>
              ) : (
                <>
                  {activeMessages.map(renderMessageItem)}
                  {isSelectedActiveHome && renderStreamingBubble()}
                </>
              )}
              <div ref={messageEndRef} />
            </div>
          </div>

          {/* 底部交互区：活跃 1v1 私聊显示流式输入框，其他显示只读引导条 */}
          {isSelectedActiveHome ? renderComposer() : renderReadonlyFooter()}
        </main>

        {overlays}
      </div>
    )
  }

  // ============================================================================
  // 2. 抽屉模式（mode="drawer"）：520px 双 Tab 紧凑兼容形态
  // ============================================================================
  const drawerInspectSession = activeTab === 'sessions' ? selectedSession : null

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
        {/* 顶栏 */}
        <header className="bp2-drawer-head bp2-sd-head">
          <div className="bp2-sd-head-main">
            <span className={`bp2-sd-avatar ${botToneClass}`} aria-hidden="true">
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
              <p className="bp2-sd-soul" title={bot.description || bot.soul || ''}>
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
              <span>+ 新建</span>
            </button>
            <button
              type="button"
              className="bp2-btn bp2-btn-sm bp2-btn-danger"
              onClick={() => {
                setClearAllError('')
                setConfirmClearAllOpen(true)
              }}
              disabled={clearingAllSessions || sending || resetting}
              title="清空全部会话"
              aria-label="清空全部会话"
            >
              <Trash2 size={13} />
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
            {onClose && (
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

        {/* 双 Tab */}
        <div className="bp2-sd-tabs" role="tablist" aria-label="会话视图切换">
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'home'}
            className={`bp2-sd-tab ${activeTab === 'home' ? 'is-active' : ''}`}
            onClick={() => setActiveTab('home')}
          >
            <MessageSquare size={14} />
            <span>1v1 私聊</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'sessions'}
            className={`bp2-sd-tab ${activeTab === 'sessions' ? 'is-active' : ''}`}
            onClick={() => {
              setActiveTab('sessions')
              setSelectedSessionId('')
              setInspectSessionFallback(null)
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
                <MessageSkeleton />
              ) : homeMessages.length === 0 && !streamingDraft ? (
                <div className="bp2-sd-empty">
                  <Bot size={26} />
                  <div className="bp2-sd-empty-title">与「{bot.name}」开始 1v1 私聊</div>
                  <div className="bp2-sd-empty-sub">
                    此处的对话与群聊、后台委派会话隔离，可随时点击右上角「+ 新建」归档重开。
                  </div>
                </div>
              ) : (
                <>
                  {homeMessages.map(renderMessageItem)}
                  {renderStreamingBubble()}
                </>
              )}
              <div ref={messageEndRef} />
            </div>
            {renderComposer()}
          </div>
        ) : (
          <div className="bp2-sd-sessions-wrap">
            {drawerInspectSession ? (
              <div className="bp2-sd-inspect">
                <div className="bp2-sd-inspect-bar">
                  <button
                    type="button"
                    className="bp2-btn bp2-btn-sm bp2-btn-ghost"
                    onClick={() => {
                      setSelectedSessionId('')
                      setSelectedSessionMessages([])
                      setSelectedError('')
                      setInspectSessionFallback(null)
                    }}
                  >
                    <ArrowLeft size={13} />
                    <span>返回</span>
                  </button>
                  <span className={`bp2-sd-kind-badge ${sessionKindMeta(drawerInspectSession.kind).cls}`}>
                    {sessionKindMeta(drawerInspectSession.kind).icon}
                    <span>{sessionKindMeta(drawerInspectSession.kind).label}</span>
                  </span>
                  <div className="bp2-sd-inspect-title" title={drawerInspectSession.title}>
                    {drawerInspectSession.title}
                  </div>
                  <span className="bp2-sd-readonly-badge">历史只读</span>
                </div>

                <div className="bp2-sd-messages">
                  {selectedError && <div className="bp2-sd-error">{selectedError}</div>}
                  {loadingSelected ? (
                    <MessageSkeleton />
                  ) : selectedSessionMessages.length === 0 ? (
                    <div className="bp2-sd-empty">
                      <History size={22} />
                      <span>该会话暂无消息记录</span>
                    </div>
                  ) : (
                    selectedSessionMessages.map(renderMessageItem)
                  )}
                </div>

                {renderReadonlyFooter()}
              </div>
            ) : (
              <div className="bp2-sd-session-list">
                {sessionsError && <div className="bp2-sd-error">{sessionsError}</div>}
                {loadingSessions && sessions.length === 0 ? (
                  <CatalogSkeleton />
                ) : sortedSessions.length === 0 ? (
                  <div className="bp2-sd-empty">
                    <History size={24} />
                    <div className="bp2-sd-empty-title">暂无隔离会话记录</div>
                    <div className="bp2-sd-empty-sub">
                      该 Bot 参与的 1v1 私聊、群聊记录与委派任务都会自动沉淀在这里。
                    </div>
                  </div>
                ) : (
                  sortedSessions.map((s) =>
                    renderSessionCard(s, s.sessionId === selectedSessionId),
                  )
                )}
              </div>
            )}
          </div>
        )}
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
      key={bot.id}
      bot={bot}
      initialSessionId={initialSessionId}
      mode="drawer"
      onClose={onClose}
      onOpenArtifact={onOpenArtifact}
    />
  )
}

export default BotSessionDrawer
