import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  Activity,
  AlertCircle,
  AlertTriangle,
  ArrowLeft,
  ArrowUp,
  ArrowUpRight,
  AtSign,
  Bot,
  Check,
  ChevronDown,
  ChevronsRight,
  Copy,
  Eraser,
  FileText,
  FolderOpen,
  ListPlus,
  Loader2,
  MessageSquarePlus,
  MessagesSquare,
  PanelRightClose,
  PanelRightOpen,
  Paperclip,
  Pause,
  PauseCircle,
  Play,
  Plus,
  Radio,
  Reply,
  RotateCw,
  Search,
  Square,
  Trash2,
  Upload,
  UserMinus,
  UserPlus,
  X,
} from 'lucide-react'
import type { CreativeExpert } from '../creative/expertTypes'
import {
  clearGroupMessagesApi,
  createBotApi,
  createBotGroupApi,
  deleteBotGroupApi,
  fetchBotOptionsApi,
  fetchBotSessionsApi,
  isOwnerSenderKind,
  listBotGroupMessagesApi,
  listBotGroupsApi,
  mergeBotGroupMessages,
  normalizeBotGroupMessage,
  normalizeGroupSenderKind,
  pauseGroupMemberApi,
  promoteGroupMessageToItemApi,
  removeGroupMemberApi,
  resetBotHomeChatApi,
  resumeGroupMemberApi,
  retryGroupMessageApi,
  saveGroupMessageToArtifactApi,
  sendBotGroupMessageApi,
  stopGroupChatApi,
  stopGroupMemberApi,
  updateBotGroupApi,
  uploadGroupAttachmentApi,
} from './botP1Api'
import type {
  BotGroup,
  BotGroupMember,
  BotGroupMessage,
  BotGroupReplyPreview,
  BotGroupRelayWarningEvent,
  BotModelOption,
  BotProfile,
  BotSessionSummary,
  GroupMessageAttachment,
  GroupToolCallRecord,
} from './botP1Types'
import { subscribeBotEventFrames, useBotTaskStore } from './botTaskApi'
import { BotAvatar } from './BotAvatar'
import { BotMessageRichContent, type PreviewImagePayload } from './BotMessageRichContent'
import { BotModelSelect } from './BotModelSelect'
import { BotSessionView } from './BotSessionDrawer'
import { BotTrajectoryBlock } from './BotTrajectoryBlock'
import DispatchLiveDrawer from './DispatchLiveDrawer'
import { formatFileSize } from './InlineArtifactCard'
import ItemDetailDrawer, { ITEM_STATUS_META } from './ItemDetailDrawer'
import { useGroupBotActivity, type GroupBotActivity } from './useGroupBotActivity'
import './botP2.css'

const MAX_RELAY_DEPTH = 3
const MEMBER_SESSIONS_CACHE_TTL_MS = 15_000
const MEMBERS_COLLAPSED_STORAGE_KEY = 'sb_bot_group_members_collapsed'

type ActiveConversation =
  | { kind: 'group'; groupId: string }
  | { kind: 'bot'; botId: string; initialSessionId?: string; sessionNonce?: number }

interface MemberSessionStats {
  botId: string
  sessionCount: number
  lastActiveAt: string
  lastActiveMs: number
  summary: string
}

function summarizeBotSessions(botId: string, list: BotSessionSummary[]): MemberSessionStats {
  let latest: BotSessionSummary | null = null
  let latestMs = 0
  for (const s of list) {
    const ms = s.updatedAt ? Date.parse(s.updatedAt) : 0
    const safeMs = Number.isFinite(ms) ? ms : 0
    if (!latest || safeMs > latestMs) {
      latest = s
      latestMs = safeMs
    }
  }
  const rawSummary = latest?.lastReply || latest?.lastAsk || latest?.title || ''
  return {
    botId,
    sessionCount: list.length,
    lastActiveAt: latest?.updatedAt || '',
    lastActiveMs: latestMs,
    summary: String(rawSummary).replace(/\s+/g, ' ').trim(),
  }
}

interface StreamingDraft {
  key: string
  groupId: string
  botId: string
  botName: string
  turnId: string
  content: string
  reasoning: string
  toolCalls: GroupToolCallRecord[]
  startedAt: string
}

interface PendingAttachment {
  localId: string
  filename: string
  mimeType?: string
  sizeBytes?: number
  previewUrl?: string
  status: 'uploading' | 'ready' | 'error'
  error?: string
  uploaded?: GroupMessageAttachment
}

function formatShortTime(iso?: string): string {
  if (!iso) return ''
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  const hh = String(d.getHours()).padStart(2, '0')
  const mm = String(d.getMinutes()).padStart(2, '0')
  return `${hh}:${mm}`
}

function formatRelativeTime(iso?: string): string {
  if (!iso) return ''
  const ms = Date.parse(iso)
  if (!Number.isFinite(ms)) return ''
  const diffSec = Math.max(0, Math.floor((Date.now() - ms) / 1000))
  if (diffSec < 60) return '刚刚'
  const diffMin = Math.floor(diffSec / 60)
  if (diffMin < 60) return `${diffMin}m`
  const diffHr = Math.floor(diffMin / 60)
  if (diffHr < 24) return `${diffHr}h`
  const diffDay = Math.floor(diffHr / 24)
  if (diffDay < 30) return `${diffDay}d`
  const d = new Date(ms)
  return `${d.getMonth() + 1}/${d.getDate()}`
}

function isFailedBotMessage(msg: BotGroupMessage): boolean {
  if (msg.metadata?.failed === true) return true
  return normalizeGroupSenderKind(msg.senderKind) === 'bot' && msg.content.startsWith('执行失败：')
}

function buildReplySnippet(content: string, maxLen = 80): string {
  const compact = String(content || '').replace(/\s+/g, ' ').trim()
  if (!compact) return '（空消息）'
  return compact.length > maxLen ? `${compact.slice(0, maxLen)}…` : compact
}

export interface BotGroupChatProps {
  experts: CreativeExpert[]
  onOpenItem?: (itemId: number) => void
  onOpenArtifact?: (artifactId: string) => void
  onArtifactCreated?: (artifactId: string) => void
  onBotsChanged?: () => void | Promise<void>
  onOpenRoster?: () => void
  onOpenBotSession?: (bot: BotProfile, sessionId?: string) => void
}

export default function BotGroupChat({
  experts,
  onOpenItem,
  onOpenArtifact,
  onArtifactCreated,
  onBotsChanged,
  onOpenRoster,
  onOpenBotSession,
}: BotGroupChatProps) {
  const [groups, setGroups] = useState<BotGroup[]>([])
  const [loadingGroups, setLoadingGroups] = useState(true)
  const [activeConversation, setActiveConversation] = useState<ActiveConversation | null>(null)
  const activeGroupId = activeConversation?.kind === 'group' ? activeConversation.groupId : ''
  const [messages, setMessages] = useState<BotGroupMessage[]>([])
  const [loadingMessages, setLoadingMessages] = useState(false)
  const [error, setError] = useState('')

  // 窄屏成员抽屉 & 桌面端右侧成员栏折叠（持久化至 localStorage）
  const [membersDrawerOpen, setMembersDrawerOpen] = useState(false)
  const [membersCollapsed, setMembersCollapsed] = useState<boolean>(() => {
    try {
      return typeof window !== 'undefined' && window.localStorage.getItem(MEMBERS_COLLAPSED_STORAGE_KEY) === '1'
    } catch {
      return false
    }
  })
  const [groupListOpen, setGroupListOpen] = useState(false)

  // 发送与流式/插话控制
  const [draft, setDraft] = useState('')
  const [modelOptions, setModelOptions] = useState<BotModelOption[]>([])
  const [selectedModelOverride, setSelectedModelOverride] = useState('')
  const [inFlightCount, setInFlightCount] = useState(0)
  const [stopping, setStopping] = useState(false)
  const [busyBotIds, setBusyBotIds] = useState<string[]>([])
  const [streamingDrafts, setStreamingDrafts] = useState<Record<string, StreamingDraft>>({})
  const [interruptBanner, setInterruptBanner] = useState('')
  const [relayWarningBanner, setRelayWarningBanner] = useState('')
  const [relayWarningsByMsgId, setRelayWarningsByMsgId] = useState<Record<number, string>>({})
  const abortRef = useRef<AbortController | null>(null)
  const inputRef = useRef<HTMLTextAreaElement | null>(null)
  const fileInputRef = useRef<HTMLInputElement | null>(null)
  const streamEndRef = useRef<HTMLDivElement | null>(null)
  const activeGroupIdRef = useRef<string>('')
  const groupsRef = useRef<BotGroup[]>([])
  const expertsRef = useRef<CreativeExpert[]>(experts)
  const dragDepthRef = useRef(0)

  // 附件上传与拖拽状态
  const [pendingAttachments, setPendingAttachments] = useState<PendingAttachment[]>([])
  const [isDraggingFiles, setIsDraggingFiles] = useState(false)

  // @Bot 补全浮层
  const [mentionOpen, setMentionOpen] = useState(false)
  const [mentionQuery, setMentionQuery] = useState('')
  const [mentionStart, setMentionStart] = useState(-1)
  const [mentionIndex, setMentionIndex] = useState(0)

  // 复制反馈
  const [copiedMsgId, setCopiedMsgId] = useState<number | null>(null)
  // 存为交付物防重态
  const [savingArtifactMsgId, setSavingArtifactMsgId] = useState<number | null>(null)
  // 失败消息重试防重态
  const [retryingMsgIds, setRetryingMsgIds] = useState<Record<number, boolean>>({})
  // 引用回复目标与跳转高亮态
  const [replyingTo, setReplyingTo] = useState<BotGroupMessage | null>(null)
  const [highlightedMsgId, setHighlightedMsgId] = useState<string | null>(null)
  const msgHighlightTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  // 图片灯箱预览
  const [lightboxImage, setLightboxImage] = useState<PreviewImagePayload | null>(null)

  // 拉群 / 成员管理弹窗
  const [groupModalMode, setGroupModalMode] = useState<'create' | 'edit' | null>(null)
  const [modalName, setModalName] = useState('')
  const [modalMemberIds, setModalMemberIds] = useState<string[]>([])
  const [modalDefaultBotId, setModalDefaultBotId] = useState('')
  const [modalSaving, setModalSaving] = useState(false)
  const [modalError, setModalError] = useState('')

  // 拉群弹窗内快捷新建机器人
  const [quickBotOpen, setQuickBotOpen] = useState(false)
  const [quickBotName, setQuickBotName] = useState('')
  const [quickBotDesc, setQuickBotDesc] = useState('')
  const [quickBotSoul, setQuickBotSoul] = useState('')
  const [quickBotSaving, setQuickBotSaving] = useState(false)
  const [quickBotError, setQuickBotError] = useState('')

  // 删除群聊确认弹窗（禁止 window.confirm）
  const [deleteGroupTarget, setDeleteGroupTarget] = useState<BotGroup | null>(null)
  const [deletingGroup, setDeletingGroup] = useState(false)
  const [deleteGroupError, setDeleteGroupError] = useState('')

  // 清空群消息确认弹窗（禁止 window.confirm）
  const [clearGroupTarget, setClearGroupTarget] = useState<BotGroup | null>(null)
  const [clearingGroup, setClearingGroup] = useState(false)
  const [clearGroupError, setClearGroupError] = useState('')

  // 成员快捷操作态 & 移出成员二次确认弹窗（禁止 window.confirm）
  const [stoppingBotIds, setStoppingBotIds] = useState<Record<string, boolean>>({})
  const [togglingPauseBotIds, setTogglingPauseBotIds] = useState<Record<string, boolean>>({})
  const [removeMemberTarget, setRemoveMemberTarget] = useState<BotGroupMember | null>(null)
  const [removingMember, setRemovingMember] = useState(false)
  const [removeMemberError, setRemoveMemberError] = useState('')

  // 转为 Item 轻量确认弹窗
  const [promoteTarget, setPromoteTarget] = useState<BotGroupMessage | null>(null)
  const [promoteTitle, setPromoteTitle] = useState('')
  const [promoteDoneMeans, setPromoteDoneMeans] = useState('')
  const [promoteSaving, setPromoteSaving] = useState(false)
  const [promoteError, setPromoteError] = useState('')
  const [linkedItemTitles, setLinkedItemTitles] = useState<Record<number, string>>({})

  // 本群活跃任务胶囊浮层 & 一键钻取状态
  const [tasksPopoverOpen, setTasksPopoverOpen] = useState(false)
  const [localItemId, setLocalItemId] = useState<number | null>(null)
  const [liveJobId, setLiveJobId] = useState<string | null>(null)
  const [highlightedStreamingBotId, setHighlightedStreamingBotId] = useState<string | null>(null)
  const tasksPopoverRef = useRef<HTMLDivElement | null>(null)
  const highlightTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  // 左侧「群成员会话」聚合状态与轻量缓存
  const [memberSessionsByBotId, setMemberSessionsByBotId] = useState<Record<string, MemberSessionStats>>({})
  const [loadingMemberSessions, setLoadingMemberSessions] = useState(false)
  const memberSessionsCacheRef = useRef<Record<string, { stats: MemberSessionStats; fetchedAt: number }>>({})
  const memberSessionsReqIdRef = useRef(0)
  const memberSessionsRefreshTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const scheduleRefreshMemberSessionsRef = useRef<() => void>(() => {})

  // 左侧统一栏过滤筛选与统一新建菜单（v2 对标 Orca）
  const [sidebarQuery, setSidebarQuery] = useState('')
  const [newMenuOpen, setNewMenuOpen] = useState(false)
  const [newMenuStep, setNewMenuStep] = useState<'root' | 'pick-bot'>('root')
  const [newMenuBotQuery, setNewMenuBotQuery] = useState('')
  const [startingDmBotId, setStartingDmBotId] = useState<string | null>(null)
  const newMenuRef = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    if (!newMenuOpen) return
    const onMouseDown = (e: MouseEvent) => {
      if (newMenuRef.current && !newMenuRef.current.contains(e.target as Node)) {
        setNewMenuOpen(false)
      }
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setNewMenuOpen(false)
      }
    }
    document.addEventListener('mousedown', onMouseDown)
    window.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('mousedown', onMouseDown)
      window.removeEventListener('keydown', onKeyDown)
    }
  }, [newMenuOpen])

  const handleStartNewBotDm = useCallback(
    async (botId: string) => {
      if (!botId || startingDmBotId) return
      setStartingDmBotId(botId)
      setNewMenuOpen(false)
      try {
        await resetBotHomeChatApi(botId)
        setActiveConversation({
          kind: 'bot',
          botId,
          sessionNonce: Date.now(),
        })
        setGroupListOpen(false)
        scheduleRefreshMemberSessionsRef.current()
      } catch (e: unknown) {
        setError(e instanceof Error ? e.message : '新建私聊失败')
      } finally {
        setStartingDmBotId(null)
      }
    },
    [startingDmBotId],
  )

  const openItemDetail = useCallback(
    (itemId: number) => {
      if (onOpenItem) {
        onOpenItem(itemId)
      } else {
        setLocalItemId(itemId)
      }
    },
    [onOpenItem],
  )

  const scrollToStreamingBot = useCallback((botId: string) => {
    const escaped = typeof CSS !== 'undefined' && typeof CSS.escape === 'function' ? CSS.escape(botId) : botId
    const el = document.querySelector(`[data-streaming-bot-id="${escaped}"]`) as HTMLElement | null
    if (el) {
      el.scrollIntoView({ behavior: 'smooth', block: 'center' })
      setHighlightedStreamingBotId(botId)
      if (highlightTimerRef.current) clearTimeout(highlightTimerRef.current)
      highlightTimerRef.current = setTimeout(() => {
        highlightTimerRef.current = null
        setHighlightedStreamingBotId(null)
      }, 1800)
    }
  }, [])

  const scrollToMessage = useCallback((messageId: number | string) => {
    const targetId = String(messageId)
    const escaped = typeof CSS !== 'undefined' && typeof CSS.escape === 'function' ? CSS.escape(targetId) : targetId
    const el = document.querySelector(`[data-group-message-id="${escaped}"]`) as HTMLElement | null
    if (el) {
      el.scrollIntoView({ behavior: 'smooth', block: 'center' })
      setHighlightedMsgId(targetId)
      if (msgHighlightTimerRef.current) clearTimeout(msgHighlightTimerRef.current)
      msgHighlightTimerRef.current = setTimeout(() => {
        msgHighlightTimerRef.current = null
        setHighlightedMsgId(null)
      }, 1500)
    }
  }, [])

  const activeGroup = useMemo(
    () => groups.find((g) => g.id === activeGroupId) || null,
    [groups, activeGroupId],
  )

  const allBots = useMemo<BotProfile[]>(() => {
    const map = new Map<string, BotProfile>()
    for (const ex of experts) {
      map.set(ex.id, ex as BotProfile)
    }
    for (const grp of groups) {
      for (const m of grp.members) {
        if (!map.has(m.id)) {
          map.set(m.id, {
            id: m.id,
            name: m.name,
            description: m.description || '',
            soul: '',
            skillIds: [],
            toolIds: [],
            source: 'custom',
            iconUrl: m.iconUrl,
            avatarId: m.avatarId,
            avatar: m.avatar,
            avatarUrl: m.avatarUrl,
          })
        }
      }
    }
    return Array.from(map.values())
  }, [experts, groups])

  const botById = useMemo(() => {
    const map = new Map<string, BotProfile>()
    for (const b of allBots) {
      map.set(b.id, b)
    }
    return map
  }, [allBots])

  const activeBotProfile = useMemo<BotProfile | null>(() => {
    if (activeConversation?.kind !== 'bot') return null
    const botId = activeConversation.botId
    const found = allBots.find((b) => b.id === botId)
    if (found) return found
    return {
      id: botId,
      name: botId,
      description: '',
      soul: '',
      skillIds: [],
      toolIds: [],
      source: 'custom',
    }
  }, [activeConversation, allBots])

  const handleOpenActivitySession = useCallback(
    (botId: string, _botName?: string, sessionId?: string) => {
      if (!botId) return
      setActiveConversation({
        kind: 'bot',
        botId,
        ...(sessionId ? { initialSessionId: sessionId } : {}),
      })
      setMembersDrawerOpen(false)
      setGroupListOpen(false)
    },
    [],
  )

  const loadGroups = useCallback(async () => {
    setLoadingGroups(true)
    try {
      const list = await listBotGroupsApi()
      setGroups(list)
      setActiveConversation((prev) => {
        if (prev?.kind === 'bot') return prev
        if (prev?.kind === 'group' && list.some((g) => g.id === prev.groupId)) return prev
        return list[0]?.id ? { kind: 'group', groupId: list[0].id } : null
      })
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setLoadingGroups(false)
    }
  }, [])

  const loadMessages = useCallback(async (groupId: string) => {
    if (!groupId) {
      setMessages([])
      return
    }
    setLoadingMessages(true)
    try {
      const list = await listBotGroupMessagesApi(groupId, 200)
      if (activeGroupIdRef.current !== groupId) return
      setMessages((prev) => {
        const pendingOptimistic = prev.filter((m) => m.groupId === groupId && m.id < 0)
        return mergeBotGroupMessages(pendingOptimistic, list)
      })
    } catch (e: unknown) {
      if (activeGroupIdRef.current !== groupId) return
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      if (activeGroupIdRef.current === groupId) {
        setLoadingMessages(false)
      }
    }
  }, [])

  useEffect(() => {
    void loadGroups()
  }, [loadGroups])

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
    groupsRef.current = groups
  }, [groups])

  useEffect(() => {
    expertsRef.current = experts
  }, [experts])

  useEffect(() => {
    activeGroupIdRef.current = activeGroupId
    setRelayWarningBanner('')
    setBusyBotIds([])
    setReplyingTo(null)
    setRetryingMsgIds({})
    setPendingAttachments((prev) => {
      prev.forEach((p) => {
        if (p.previewUrl) URL.revokeObjectURL(p.previewUrl)
      })
      return []
    })
    if (activeGroupId) {
      setMessages([])
      void loadMessages(activeGroupId)
    } else {
      setMessages([])
    }
  }, [activeGroupId, loadMessages])

  // 订阅 SSE：接收流式增量、思考过程、工具调用、消息落库、停止、接力告警与群删除
  useEffect(() => {
    const resolveBotName = (groupId: string, botId: string, fallback?: string): string => {
      const cleanFallback = String(fallback || '').trim()
      if (cleanFallback && cleanFallback !== botId && cleanFallback !== '未知') return cleanFallback
      const grp = groupsRef.current.find((g) => g.id === groupId)
      const member = grp?.members.find((m) => m.id === botId)
      if (member?.name && member.name.trim()) return member.name.trim()
      const expert = expertsRef.current.find((e) => e.id === botId)
      if (expert?.name && expert.name.trim()) return expert.name.trim()
      return cleanFallback || botId || 'Bot'
    }

    const draftKeyFor = (groupId: string, botId: string, turnId?: string) =>
      `${groupId}::${botId}::${turnId || 'default'}`

    const handleRelayWarningPayload = (payload: BotGroupRelayWarningEvent | null) => {
      if (!payload || !payload.relayWarning) return
      if (payload.groupId && payload.groupId !== activeGroupIdRef.current) return
      setRelayWarningBanner(payload.relayWarning)
      if (typeof payload.messageId === 'number' && payload.messageId > 0) {
        const msgId = payload.messageId
        const warnText = payload.relayWarning
        setRelayWarningsByMsgId((prev) => ({ ...prev, [msgId]: warnText }))
        setMessages((prev) =>
          prev.map((m) => (m.id === msgId ? { ...m, relayWarning: m.relayWarning || warnText } : m)),
        )
      }
    }

    const handleGroupDeletedPayload = (payload: { groupId?: string } | null) => {
      const removedId = payload?.groupId
      if (!removedId) return
      setGroups((prev) => {
        const next = prev.filter((g) => g.id !== removedId)
        if (activeGroupIdRef.current === removedId) {
          setActiveConversation(next[0]?.id ? { kind: 'group', groupId: next[0].id } : null)
        }
        return next
      })
    }

    return subscribeBotEventFrames((frame) => {
      const eventType = frame.eventType || ''
      const payload = (frame.payload || {}) as Record<string, unknown>
      const evGroupId = typeof payload.groupId === 'string' ? payload.groupId : ''

      if (eventType === 'group.relay_warning') {
        handleRelayWarningPayload(payload as unknown as BotGroupRelayWarningEvent)
        return
      }
      if (eventType === 'group.deleted') {
        handleGroupDeletedPayload(payload as { groupId?: string })
        return
      }
      if (eventType === 'group.updated') {
        const rawGroup =
          payload.group && typeof payload.group === 'object'
            ? (payload.group as BotGroup)
            : typeof payload.id === 'string' && Array.isArray(payload.memberBotIds)
              ? (payload as unknown as BotGroup)
              : null
        if (rawGroup?.id) {
          setGroups((prev) =>
            prev.map((g) =>
              g.id === rawGroup.id
                ? {
                    ...g,
                    ...rawGroup,
                    memberBotIds: Array.isArray(rawGroup.memberBotIds)
                      ? rawGroup.memberBotIds
                      : g.memberBotIds,
                    pausedBotIds: Array.isArray(rawGroup.pausedBotIds)
                      ? rawGroup.pausedBotIds
                      : g.pausedBotIds,
                    members: Array.isArray(rawGroup.members) ? rawGroup.members : g.members,
                  }
                : g,
            ),
          )
        }
        return
      }
      if (eventType === 'group.cleared') {
        const clearedId = evGroupId || String(payload.id || '').trim()
        if (!clearedId) return
        setStreamingDrafts((prev) => {
          const next = { ...prev }
          let changed = false
          for (const [k, d] of Object.entries(next)) {
            if (d.groupId === clearedId) {
              delete next[k]
              changed = true
            }
          }
          return changed ? next : prev
        })
        if (clearedId === activeGroupIdRef.current) {
          setMessages([])
          setBusyBotIds([])
          setRelayWarningBanner('')
          setRelayWarningsByMsgId({})
          setInterruptBanner('')
          setReplyingTo(null)
          scheduleRefreshMemberSessionsRef.current()
        }
        return
      }

      if (eventType === 'bot.home_message') {
        scheduleRefreshMemberSessionsRef.current()
        return
      }

      if (eventType === 'group.bot_delta') {
        const botId = String(payload.botId || '')
        if (!evGroupId || !botId) return
        const turnId = String(payload.turnId || 'default')
        const delta = String(payload.delta ?? payload.text ?? '')
        if (!delta) return
        const botName = resolveBotName(evGroupId, botId, typeof payload.botName === 'string' ? payload.botName : undefined)
        const key = draftKeyFor(evGroupId, botId, turnId)
        setStreamingDrafts((prev) => {
          const cur = prev[key] || {
            key,
            groupId: evGroupId,
            botId,
            botName,
            turnId,
            content: '',
            reasoning: '',
            toolCalls: [],
            startedAt: new Date().toISOString(),
          }
          return {
            ...prev,
            [key]: { ...cur, botName, content: cur.content + delta },
          }
        })
        if (evGroupId === activeGroupIdRef.current) {
          setBusyBotIds((prev) => (prev.includes(botId) ? prev : [...prev, botId]))
        }
        return
      }

      if (eventType === 'group.bot_reasoning') {
        const botId = String(payload.botId || '')
        if (!evGroupId || !botId) return
        const turnId = String(payload.turnId || 'default')
        const delta = String(payload.delta ?? payload.text ?? '')
        if (!delta) return
        const botName = resolveBotName(evGroupId, botId, typeof payload.botName === 'string' ? payload.botName : undefined)
        const key = draftKeyFor(evGroupId, botId, turnId)
        setStreamingDrafts((prev) => {
          const cur = prev[key] || {
            key,
            groupId: evGroupId,
            botId,
            botName,
            turnId,
            content: '',
            reasoning: '',
            toolCalls: [],
            startedAt: new Date().toISOString(),
          }
          return {
            ...prev,
            [key]: { ...cur, botName, reasoning: cur.reasoning + delta },
          }
        })
        if (evGroupId === activeGroupIdRef.current) {
          setBusyBotIds((prev) => (prev.includes(botId) ? prev : [...prev, botId]))
        }
        return
      }

      if (eventType === 'group.bot_tool_call') {
        const botId = String(payload.botId || '')
        if (!evGroupId || !botId) return
        const turnId = String(payload.turnId || 'default')
        const toolCallId = String(payload.callId || payload.toolCallId || payload.id || `tc-${Date.now()}`)
        const name = String(payload.toolName || payload.name || 'tool')
        const botName = resolveBotName(evGroupId, botId, typeof payload.botName === 'string' ? payload.botName : undefined)
        const key = draftKeyFor(evGroupId, botId, turnId)
        const description =
          typeof payload.description === 'string' && payload.description.trim()
            ? payload.description.trim()
            : undefined
        const subCalls = Array.isArray(payload.subCalls)
          ? (payload.subCalls as GroupToolCallRecord['subCalls'])
          : undefined
        const record: GroupToolCallRecord = {
          id: toolCallId,
          toolCallId,
          name,
          ...(description ? { description } : {}),
          status: 'running',
          args: payload.args,
          input: payload.input,
          ...(subCalls ? { subCalls } : {}),
          startedAt: typeof payload.startedAt === 'string' ? payload.startedAt : new Date().toISOString(),
        }
        setStreamingDrafts((prev) => {
          const cur = prev[key] || {
            key,
            groupId: evGroupId,
            botId,
            botName,
            turnId,
            content: '',
            reasoning: '',
            toolCalls: [],
            startedAt: new Date().toISOString(),
          }
          const idx = cur.toolCalls.findIndex(
            (tc) => (tc.toolCallId || tc.id) === toolCallId,
          )
          const nextCalls =
            idx >= 0
              ? cur.toolCalls.map((tc, i) => (i === idx ? { ...tc, ...record } : tc))
              : [...cur.toolCalls, record]
          return {
            ...prev,
            [key]: { ...cur, botName, toolCalls: nextCalls },
          }
        })
        if (evGroupId === activeGroupIdRef.current) {
          setBusyBotIds((prev) => (prev.includes(botId) ? prev : [...prev, botId]))
        }
        return
      }

      if (eventType === 'group.bot_tool_result') {
        const botId = String(payload.botId || '')
        if (!evGroupId || !botId) return
        const turnId = String(payload.turnId || 'default')
        const toolCallId = String(payload.callId || payload.toolCallId || payload.id || '')
        const name = String(payload.toolName || payload.name || 'tool')
        const errStr = typeof payload.error === 'string' && payload.error ? payload.error : undefined
        const rawStatus = typeof payload.status === 'string' ? payload.status : ''
        const status: 'running' | 'success' | 'error' =
          errStr || payload.ok === false || rawStatus === 'error' || rawStatus === 'failed' ? 'error' : 'success'
        const durationMs = typeof payload.durationMs === 'number' ? payload.durationMs : undefined
        const description =
          typeof payload.description === 'string' && payload.description.trim()
            ? payload.description.trim()
            : undefined
        const subCalls = Array.isArray(payload.subCalls)
          ? (payload.subCalls as GroupToolCallRecord['subCalls'])
          : undefined
        const key = draftKeyFor(evGroupId, botId, turnId)
        setStreamingDrafts((prev) => {
          const cur = prev[key]
          if (!cur) return prev
          let matched = false
          const nextCalls = cur.toolCalls.map((tc) => {
            const tcId = tc.toolCallId || tc.id || ''
            if (!matched && ((toolCallId && tcId === toolCallId) || (!toolCallId && tc.name === name && tc.status === 'running'))) {
              matched = true
              return {
                ...tc,
                status,
                ...(description ? { description } : {}),
                result: payload.result !== undefined ? payload.result : tc.result,
                output: payload.output !== undefined ? payload.output : tc.output,
                ...(subCalls ? { subCalls } : {}),
                error: errStr,
                durationMs: durationMs ?? tc.durationMs,
                finishedAt: new Date().toISOString(),
              }
            }
            return tc
          })
          if (!matched) {
            nextCalls.push({
              id: toolCallId || `tc-${Date.now()}`,
              toolCallId: toolCallId || undefined,
              name,
              ...(description ? { description } : {}),
              status,
              result: payload.result,
              output: payload.output,
              ...(subCalls ? { subCalls } : {}),
              error: errStr,
              durationMs,
              finishedAt: new Date().toISOString(),
            })
          }
          return {
            ...prev,
            [key]: { ...cur, toolCalls: nextCalls },
          }
        })
        return
      }

      if (eventType === 'group.bot_silent') {
        const botId = String(payload.botId || '').trim()
        if (!evGroupId || !botId) return
        const turnId = String(payload.turnId || '').trim()
        setStreamingDrafts((prev) => {
          const next = { ...prev }
          let changed = false
          for (const [k, d] of Object.entries(next)) {
            if (
              d.groupId === evGroupId &&
              d.botId === botId &&
              (!turnId || d.turnId === turnId || d.turnId === 'default')
            ) {
              delete next[k]
              changed = true
            }
          }
          return changed ? next : prev
        })
        if (evGroupId === activeGroupIdRef.current) {
          setBusyBotIds((prev) => prev.filter((id) => id !== botId))
        }
        return
      }

      if (eventType === 'group.message' || eventType === 'group.message_updated') {
        const rawPayloadMsg =
          payload.message && typeof payload.message === 'object' ? payload.message : payload
        const normalizedMsg = normalizeBotGroupMessage(rawPayloadMsg, evGroupId)
        if (!normalizedMsg) return
        const msgGroupId = normalizedMsg.groupId || evGroupId
        if (!msgGroupId) return
        const msgBotId = String(
          payload.botId ||
            (normalizeGroupSenderKind(normalizedMsg.senderKind) === 'bot' ? normalizedMsg.senderId : '') ||
            '',
        )
        const msgTurnId = String(payload.turnId || normalizedMsg.metadata?.turnId || '')

        if ((eventType === 'group.message' || eventType === 'group.message_updated') && msgBotId) {
          setStreamingDrafts((prev) => {
            const next = { ...prev }
            let changed = false
            for (const [k, d] of Object.entries(next)) {
              if (
                d.groupId === msgGroupId &&
                d.botId === msgBotId &&
                (!msgTurnId || d.turnId === msgTurnId || d.turnId === 'default')
              ) {
                delete next[k]
                changed = true
              }
            }
            return changed ? next : prev
          })
          if (msgGroupId === activeGroupIdRef.current) {
            setBusyBotIds((prev) => prev.filter((id) => id !== msgBotId))
          }
        }

        if (msgGroupId === activeGroupIdRef.current && normalizedMsg.id > 0) {
          setMessages((prev) => mergeBotGroupMessages(prev, [normalizedMsg]))
        }
        if (eventType === 'group.message' && msgGroupId === activeGroupIdRef.current) {
          scheduleRefreshMemberSessionsRef.current()
        }
        return
      }

      if (eventType === 'group.bot_stopped') {
        const botId = String(payload.botId || '').trim()
        if (!evGroupId || !botId) return
        const turnId = String(payload.turnId || '').trim()
        setStreamingDrafts((prev) => {
          const next = { ...prev }
          let changed = false
          for (const [k, d] of Object.entries(next)) {
            if (
              d.groupId === evGroupId &&
              d.botId === botId &&
              (!turnId || d.turnId === turnId || d.turnId === 'default')
            ) {
              delete next[k]
              changed = true
            }
          }
          return changed ? next : prev
        })
        if (evGroupId === activeGroupIdRef.current) {
          setBusyBotIds((prev) => prev.filter((id) => id !== botId))
          setStoppingBotIds((prev) => {
            if (!prev[botId]) return prev
            const next = { ...prev }
            delete next[botId]
            return next
          })
        }
        return
      }

      if (eventType === 'group.stopped') {
        if (!evGroupId) return
        setStreamingDrafts((prev) => {
          const next = { ...prev }
          let changed = false
          for (const [k, d] of Object.entries(next)) {
            if (d.groupId === evGroupId) {
              delete next[k]
              changed = true
            }
          }
          return changed ? next : prev
        })
        if (evGroupId === activeGroupIdRef.current) {
          setBusyBotIds([])
          setInFlightCount(0)
          setStopping(false)
        }
      }
    })
  }, [])

  const activeStreamingDrafts = useMemo(
    () => Object.values(streamingDrafts).filter((d) => d.groupId === activeGroupId),
    [streamingDrafts, activeGroupId],
  )

  const taskStore = useBotTaskStore()

  const {
    activityByBotId,
    groupItems,
    workingCount,
    needsYouCount,
    streamingByJobId,
  } = useGroupBotActivity(
    activeGroup,
    messages,
    activeStreamingDrafts,
    busyBotIds,
    activeGroup?.pausedBotIds,
  )

  const runningGroupJobs = useMemo(() => {
    if (!activeGroup) return []
    const memberSet = new Set(activeGroup.memberBotIds || [])
    const itemIdSet = new Set(groupItems.map((e) => e.item.id))
    const activeStatuses = new Set(['running', 'queued', 'pending', 'needs_input'])
    return (taskStore.jobs || []).filter((job) => {
      if (!activeStatuses.has(job.status)) return false
      if (job.itemId != null && itemIdSet.has(job.itemId)) return true
      if (activeGroup.sessionId && job.sessionId === activeGroup.sessionId) return true
      if (job.botId && memberSet.has(job.botId)) return true
      return false
    })
  }, [activeGroup, groupItems, taskStore.jobs])

  const allBotsRef = useRef<BotProfile[]>(allBots)
  allBotsRef.current = allBots

  const allBotIdsKey = useMemo(
    () => allBots.map((b) => b.id).join(','),
    [allBots],
  )

  const loadMemberSessions = useCallback(
    async (bots: Pick<BotProfile, 'id'>[], force = false) => {
      const reqId = ++memberSessionsReqIdRef.current
      if (!bots.length) {
        setMemberSessionsByBotId({})
        setLoadingMemberSessions(false)
        return
      }
      const now = Date.now()
      const initial: Record<string, MemberSessionStats> = {}
      const toFetch: Pick<BotProfile, 'id'>[] = []
      for (const m of bots) {
        const cached = memberSessionsCacheRef.current[m.id]
        if (cached) {
          initial[m.id] = cached.stats
        }
        if (force || !cached || now - cached.fetchedAt > MEMBER_SESSIONS_CACHE_TTL_MS) {
          toFetch.push(m)
        }
      }
      setMemberSessionsByBotId(initial)
      if (toFetch.length === 0) {
        setLoadingMemberSessions(false)
        return
      }
      setLoadingMemberSessions(true)
      try {
        const results = await Promise.allSettled(
          toFetch.map(async (m) => {
            const list = await fetchBotSessionsApi(m.id)
            return summarizeBotSessions(m.id, list)
          }),
        )
        if (memberSessionsReqIdRef.current !== reqId) return
        const fetchedAt = Date.now()
        const updates: Record<string, MemberSessionStats> = {}
        results.forEach((res) => {
          if (res.status === 'fulfilled') {
            memberSessionsCacheRef.current[res.value.botId] = {
              stats: res.value,
              fetchedAt,
            }
            updates[res.value.botId] = res.value
          }
        })
        if (Object.keys(updates).length > 0) {
          setMemberSessionsByBotId((prev) => ({ ...prev, ...updates }))
        }
      } finally {
        if (memberSessionsReqIdRef.current === reqId) {
          setLoadingMemberSessions(false)
        }
      }
    },
    [],
  )

  useEffect(() => {
    if (allBots.length === 0) {
      setMemberSessionsByBotId({})
      setLoadingMemberSessions(false)
      return
    }
    void loadMemberSessions(allBots, false)
  }, [allBotIdsKey, loadMemberSessions])

  useEffect(() => {
    scheduleRefreshMemberSessionsRef.current = () => {
      if (memberSessionsRefreshTimerRef.current) {
        clearTimeout(memberSessionsRefreshTimerRef.current)
      }
      memberSessionsRefreshTimerRef.current = setTimeout(() => {
        memberSessionsRefreshTimerRef.current = null
        if (allBotsRef.current.length > 0) {
          void loadMemberSessions(allBotsRef.current, true)
        }
      }, 600)
    }
  }, [loadMemberSessions])

  useEffect(() => {
    return () => {
      if (memberSessionsRefreshTimerRef.current) {
        clearTimeout(memberSessionsRefreshTimerRef.current)
        memberSessionsRefreshTimerRef.current = null
      }
    }
  }, [])

  const sortedBotSessions = useMemo(() => {
    const orderMap = new Map<string, number>()
    allBots.forEach((b, idx) => orderMap.set(b.id, idx))

    return [...allBots].sort((a, b) => {
      const actA = activityByBotId[a.id]?.kind || (busyBotIds.includes(a.id) ? 'streaming' : 'idle')
      const actB = activityByBotId[b.id]?.kind || (busyBotIds.includes(b.id) ? 'streaming' : 'idle')
      const activeA = actA !== 'idle' ? 1 : 0
      const activeB = actB !== 'idle' ? 1 : 0
      if (activeA !== activeB) return activeB - activeA

      const sa = memberSessionsByBotId[a.id]
      const sb = memberSessionsByBotId[b.id]
      const msA = sa?.lastActiveMs || 0
      const msB = sb?.lastActiveMs || 0
      if (msA > 0 || msB > 0) {
        if (msA !== msB) return msB - msA
      }

      return (orderMap.get(a.id) ?? 0) - (orderMap.get(b.id) ?? 0)
    })
  }, [allBots, memberSessionsByBotId, activityByBotId, busyBotIds])

  // 点击浮层外部关闭本群活跃任务浮层
  useEffect(() => {
    if (!tasksPopoverOpen) return
    const onPointerDown = (e: MouseEvent) => {
      if (tasksPopoverRef.current && !tasksPopoverRef.current.contains(e.target as Node)) {
        setTasksPopoverOpen(false)
      }
    }
    window.addEventListener('mousedown', onPointerDown)
    return () => window.removeEventListener('mousedown', onPointerDown)
  }, [tasksPopoverOpen])

  // 切换群聊时关闭任务浮层
  useEffect(() => {
    setTasksPopoverOpen(false)
  }, [activeGroupId])

  useEffect(() => {
    return () => {
      if (highlightTimerRef.current) clearTimeout(highlightTimerRef.current)
    }
  }, [])
  const isGenerating = inFlightCount > 0 || activeStreamingDrafts.length > 0
  const hasUploadingAttachments = pendingAttachments.some((a) => a.status === 'uploading')
  const readyAttachments = useMemo(
    () =>
      pendingAttachments
        .filter((a) => a.status === 'ready' && a.uploaded)
        .map((a) => a.uploaded!),
    [pendingAttachments],
  )

  useEffect(() => {
    streamEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' })
  }, [messages.length, activeStreamingDrafts.length])

  // 全局 Esc 关闭弹窗/抽屉
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      if (lightboxImage) {
        setLightboxImage(null)
        return
      }
      if (tasksPopoverOpen) {
        setTasksPopoverOpen(false)
        return
      }
      if (mentionOpen) {
        setMentionOpen(false)
        return
      }
      if (removeMemberTarget && !removingMember) {
        setRemoveMemberTarget(null)
        return
      }
      if (clearGroupTarget && !clearingGroup) {
        setClearGroupTarget(null)
        return
      }
      if (deleteGroupTarget && !deletingGroup) {
        setDeleteGroupTarget(null)
        return
      }
      if (quickBotOpen && !quickBotSaving) {
        setQuickBotOpen(false)
        return
      }
      if (promoteTarget) {
        setPromoteTarget(null)
        return
      }
      if (groupModalMode) {
        setGroupModalMode(null)
        return
      }
      if (membersDrawerOpen) {
        setMembersDrawerOpen(false)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [lightboxImage, tasksPopoverOpen, mentionOpen, removeMemberTarget, removingMember, clearGroupTarget, clearingGroup, deleteGroupTarget, deletingGroup, quickBotOpen, quickBotSaving, promoteTarget, groupModalMode, membersDrawerOpen])

  const handleToggleMembersPanel = useCallback(() => {
    if (typeof window !== 'undefined' && window.innerWidth <= 1100) {
      setMembersDrawerOpen((v) => !v)
      return
    }
    setMembersCollapsed((prev) => {
      const next = !prev
      try {
        window.localStorage.setItem(MEMBERS_COLLAPSED_STORAGE_KEY, next ? '1' : '0')
      } catch {
        // ignore storage quota / privacy mode errors
      }
      return next
    })
  }, [])

  const handleMentionMember = useCallback((member: BotGroupMember) => {
    const token = `@${member.name} `
    setDraft((prev) => {
      if (!prev) return token
      const needsSpace = !/\s$/.test(prev)
      return `${prev}${needsSpace ? ' ' : ''}${token}`
    })
    setMembersDrawerOpen(false)
    requestAnimationFrame(() => {
      const el = inputRef.current
      if (el) {
        el.focus()
        const len = el.value.length
        el.setSelectionRange(len, len)
      }
    })
  }, [])

  const handleStopMember = useCallback(
    async (member: BotGroupMember) => {
      if (!activeGroup || stoppingBotIds[member.id]) return
      setStoppingBotIds((prev) => ({ ...prev, [member.id]: true }))
      try {
        await stopGroupMemberApi(activeGroup.id, member.id)
      } catch (e: unknown) {
        setError(e instanceof Error ? e.message : String(e))
      } finally {
        setStoppingBotIds((prev) => {
          const next = { ...prev }
          delete next[member.id]
          return next
        })
      }
    },
    [activeGroup, stoppingBotIds],
  )

  const handleTogglePauseMember = useCallback(
    async (member: BotGroupMember, currentlyPaused: boolean) => {
      if (!activeGroup || togglingPauseBotIds[member.id]) return
      setTogglingPauseBotIds((prev) => ({ ...prev, [member.id]: true }))
      try {
        const updated = currentlyPaused
          ? await resumeGroupMemberApi(activeGroup.id, member.id)
          : await pauseGroupMemberApi(activeGroup.id, member.id)
        if (updated?.id) {
          setGroups((prev) => prev.map((g) => (g.id === updated.id ? { ...g, ...updated } : g)))
        }
      } catch (e: unknown) {
        setError(e instanceof Error ? e.message : String(e))
      } finally {
        setTogglingPauseBotIds((prev) => {
          const next = { ...prev }
          delete next[member.id]
          return next
        })
      }
    },
    [activeGroup, togglingPauseBotIds],
  )

  const handleConfirmRemoveMember = useCallback(async () => {
    if (!activeGroup || !removeMemberTarget || removingMember) return
    setRemovingMember(true)
    setRemoveMemberError('')
    try {
      const updated = await removeGroupMemberApi(activeGroup.id, removeMemberTarget.id)
      if (updated?.id) {
        setGroups((prev) => prev.map((g) => (g.id === updated.id ? { ...g, ...updated } : g)))
      }
      setRemoveMemberTarget(null)
    } catch (e: unknown) {
      setRemoveMemberError(e instanceof Error ? e.message : String(e))
    } finally {
      setRemovingMember(false)
    }
  }, [activeGroup, removeMemberTarget, removingMember])

  // 计算过滤后的 @Bot 候选
  const mentionCandidates = useMemo(() => {
    const members = activeGroup?.members || []
    const q = mentionQuery.trim().toLowerCase()
    if (!q) return members
    return members.filter(
      (m) =>
        m.name.toLowerCase().includes(q) ||
        m.id.toLowerCase().includes(q) ||
        (m.description || '').toLowerCase().includes(q),
    )
  }, [activeGroup, mentionQuery])

  useEffect(() => {
    setMentionIndex(0)
  }, [mentionQuery, mentionOpen])

  const handleDraftChange = (val: string, cursorPos: number) => {
    setDraft(val)
    const before = val.slice(0, cursorPos)
    const atIdx = before.lastIndexOf('@')
    if (atIdx >= 0) {
      const prevChar = atIdx === 0 ? ' ' : before[atIdx - 1]
      const afterAt = before.slice(atIdx + 1)
      if ((/\s/.test(prevChar) || atIdx === 0) && !/\s/.test(afterAt)) {
        setMentionOpen(true)
        setMentionStart(atIdx)
        setMentionQuery(afterAt)
        return
      }
    }
    setMentionOpen(false)
    setMentionStart(-1)
    setMentionQuery('')
  }

  const insertMention = (member: BotGroupMember) => {
    if (mentionStart < 0) return
    const el = inputRef.current
    const cursor = el?.selectionStart ?? draft.length
    const prefix = draft.slice(0, mentionStart)
    const suffix = draft.slice(cursor)
    const token = `@${member.name} `
    const next = `${prefix}${token}${suffix}`
    setDraft(next)
    setMentionOpen(false)
    setMentionStart(-1)
    setMentionQuery('')
    requestAnimationFrame(() => {
      if (el) {
        el.focus()
        const pos = prefix.length + token.length
        el.setSelectionRange(pos, pos)
      }
    })
  }

  const uploadFiles = useCallback(
    async (files: FileList | File[]) => {
      if (!activeGroup) return
      const list = Array.from(files).filter((f) => f && f.size >= 0)
      if (list.length === 0) return

      const groupId = activeGroup.id
      const entries: PendingAttachment[] = list.map((file) => ({
        localId: `up-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        filename: file.name || `粘贴文件-${Date.now()}`,
        mimeType: file.type || undefined,
        sizeBytes: file.size,
        previewUrl: file.type.startsWith('image/') ? URL.createObjectURL(file) : undefined,
        status: 'uploading',
      }))

      setPendingAttachments((prev) => [...prev, ...entries])

      await Promise.all(
        list.map(async (file, idx) => {
          const localId = entries[idx].localId
          try {
            const uploaded = await uploadGroupAttachmentApi(groupId, file)
            setPendingAttachments((prev) =>
              prev.map((item) =>
                item.localId === localId ? { ...item, status: 'ready', uploaded } : item,
              ),
            )
          } catch (e: unknown) {
            const msg = e instanceof Error ? e.message : '上传失败'
            setPendingAttachments((prev) =>
              prev.map((item) =>
                item.localId === localId ? { ...item, status: 'error', error: msg } : item,
              ),
            )
          }
        }),
      )
    },
    [activeGroup],
  )

  const removePendingAttachment = (localId: string) => {
    setPendingAttachments((prev) => {
      const target = prev.find((p) => p.localId === localId)
      if (target?.previewUrl) URL.revokeObjectURL(target.previewUrl)
      return prev.filter((p) => p.localId !== localId)
    })
  }

  const handleComposerDragEnter = (e: React.DragEvent) => {
    if (!activeGroup) return
    if (!e.dataTransfer?.types?.includes('Files')) return
    e.preventDefault()
    e.stopPropagation()
    dragDepthRef.current += 1
    setIsDraggingFiles(true)
  }

  const handleComposerDragOver = (e: React.DragEvent) => {
    if (!activeGroup) return
    if (!e.dataTransfer?.types?.includes('Files')) return
    e.preventDefault()
    e.stopPropagation()
  }

  const handleComposerDragLeave = (e: React.DragEvent) => {
    if (!activeGroup) return
    e.preventDefault()
    e.stopPropagation()
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1)
    if (dragDepthRef.current === 0) {
      setIsDraggingFiles(false)
    }
  }

  const handleComposerDrop = (e: React.DragEvent) => {
    if (!activeGroup) return
    e.preventDefault()
    e.stopPropagation()
    dragDepthRef.current = 0
    setIsDraggingFiles(false)
    if (e.dataTransfer?.files && e.dataTransfer.files.length > 0) {
      void uploadFiles(e.dataTransfer.files)
    }
  }

  const handleInputPaste = (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    if (!activeGroup) return
    const dt = e.clipboardData
    if (!dt) return
    const pastedFiles: File[] = []
    if (dt.files && dt.files.length > 0) {
      for (let i = 0; i < dt.files.length; i += 1) {
        const f = dt.files[i]
        if (f) pastedFiles.push(f)
      }
    } else if (dt.items) {
      for (let i = 0; i < dt.items.length; i += 1) {
        const item = dt.items[i]
        if (item.kind === 'file') {
          const f = item.getAsFile()
          if (f) pastedFiles.push(f)
        }
      }
    }
    if (pastedFiles.length > 0) {
      e.preventDefault()
      void uploadFiles(pastedFiles)
    }
  }

  const handleStopGeneration = async () => {
    if (!activeGroup || stopping) return
    setStopping(true)
    if (abortRef.current) {
      abortRef.current.abort()
      abortRef.current = null
    }
    try {
      await stopGroupChatApi(activeGroup.id)
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : '停止生成失败')
    } finally {
      setStopping(false)
      setInFlightCount(0)
      setBusyBotIds([])
      setStreamingDrafts((prev) => {
        const next = { ...prev }
        for (const [k, d] of Object.entries(next)) {
          if (d.groupId === activeGroup.id) delete next[k]
        }
        return next
      })
      setInterruptBanner('已停止当前生成')
      window.setTimeout(() => setInterruptBanner(''), 2500)
    }
  }

  const handleStartReply = useCallback(
    (msg: BotGroupMessage) => {
      setReplyingTo(msg)
      if (normalizeGroupSenderKind(msg.senderKind) === 'bot') {
        const botName =
          msg.senderName?.trim() ||
          activeGroup?.members.find((m) => m.id === msg.senderId)?.name?.trim() ||
          ''
        if (botName) {
          const mentionToken = `@${botName}`
          setDraft((prev) => {
            if (prev.includes(mentionToken)) return prev
            const trimmedLead = prev.replace(/^\s+/, '')
            return trimmedLead ? `${mentionToken} ${trimmedLead}` : `${mentionToken} `
          })
        }
      }
      window.requestAnimationFrame(() => {
        const el = inputRef.current
        if (!el) return
        el.focus()
        const len = el.value.length
        el.setSelectionRange(len, len)
      })
    },
    [activeGroup],
  )

  const handleRetryMessage = useCallback(
    async (msg: BotGroupMessage) => {
      if (!activeGroup || msg.id <= 0 || retryingMsgIds[msg.id]) return
      const targetGroupId = activeGroup.id
      setRetryingMsgIds((prev) => ({ ...prev, [msg.id]: true }))
      setError('')
      try {
        const res = await retryGroupMessageApi(targetGroupId, msg.id)
        if (res.message && activeGroupIdRef.current === targetGroupId) {
          setMessages((prev) => mergeBotGroupMessages(prev, [res.message!]))
        }
      } catch (e: unknown) {
        if (activeGroupIdRef.current === targetGroupId) {
          setError(e instanceof Error ? e.message : String(e))
        }
      } finally {
        setRetryingMsgIds((prev) => {
          const next = { ...prev }
          delete next[msg.id]
          return next
        })
      }
    },
    [activeGroup, retryingMsgIds],
  )

  const handleSend = async () => {
    if (!activeGroup || hasUploadingAttachments) return
    const text = draft.trim()
    const attachmentsToSend = readyAttachments
    if (!text && attachmentsToSend.length === 0) return

    const replyTarget = replyingTo
    const wasBusy = isGenerating
    if (wasBusy) {
      setInterruptBanner('已插话，当前轮次将按最新指令调整')
      window.setTimeout(() => setInterruptBanner(''), 3500)
    }

    setDraft('')
    setReplyingTo(null)
    setPendingAttachments((prev) => {
      prev.forEach((p) => {
        if (p.previewUrl) URL.revokeObjectURL(p.previewUrl)
      })
      return []
    })
    setMentionOpen(false)
    setError('')

    // 乐观插入用户消息
    const targetGroupId = activeGroup.id
    const tempId = -Date.now()
    const optimisticReplyPreview: BotGroupReplyPreview | undefined = replyTarget
      ? {
          id: replyTarget.id,
          senderName:
            replyTarget.senderName ||
            (isOwnerSenderKind(replyTarget.senderKind) ? '我' : 'Bot'),
          snippet: buildReplySnippet(replyTarget.content),
        }
      : undefined
    const optimistic: BotGroupMessage = {
      id: tempId,
      groupId: targetGroupId,
      senderKind: 'owner',
      senderId: 'owner',
      senderName: '我',
      content: text || (attachmentsToSend.length > 0 ? `[上传了 ${attachmentsToSend.length} 个附件]` : ''),
      mentions: [],
      relayDepth: 0,
      ...(replyTarget ? { replyToMessageId: replyTarget.id, replyToPreview: optimisticReplyPreview } : {}),
      createdAt: new Date().toISOString(),
      ...(attachmentsToSend.length > 0 ? { metadata: { attachments: attachmentsToSend } } : {}),
    }
    setMessages((prev) => mergeBotGroupMessages(prev, [optimistic]))

    // 推断即将忙碌的 Bot
    const mentionedIds = activeGroup.members
      .filter((m) => text.includes(`@${m.name}`) || text.includes(`@${m.id}`))
      .map((m) => m.id)
    const targetIds =
      mentionedIds.length > 0
        ? mentionedIds
        : activeGroup.defaultBotId
          ? [activeGroup.defaultBotId]
          : activeGroup.memberBotIds.slice(0, 1)

    const ctrl = new AbortController()
    abortRef.current = ctrl
    setInFlightCount((c) => c + 1)
    setBusyBotIds((prev) => [...new Set([...prev, ...targetIds])])

    try {
      const trimmedModelOverride = selectedModelOverride.trim()
      const res = await sendBotGroupMessageApi(
        targetGroupId,
        {
          content: text,
          senderName: '我',
          maxRelayDepth: MAX_RELAY_DEPTH,
          ...(attachmentsToSend.length > 0 ? { attachments: attachmentsToSend } : {}),
          ...(trimmedModelOverride ? { modelOverride: trimmedModelOverride } : {}),
          ...(replyTarget && replyTarget.id > 0 ? { replyToMessageId: replyTarget.id } : {}),
        },
        ctrl.signal,
      )
      if (res.relayWarning && activeGroupIdRef.current === targetGroupId) {
        setRelayWarningBanner(res.relayWarning)
      }
      if (activeGroupIdRef.current === targetGroupId) {
        const replies = res.replies || []
        const hasMsgLevelWarn = replies.some((r) => Boolean(r.relayWarning))
        const incoming: BotGroupMessage[] = []
        if (res.message) incoming.push(res.message)
        for (let i = 0; i < replies.length; i += 1) {
          const r = replies[i]
          const attachedWarn =
            !r.relayWarning && !hasMsgLevelWarn && res.relayWarning && i === replies.length - 1
              ? res.relayWarning
              : r.relayWarning
          incoming.push(attachedWarn ? { ...r, relayWarning: attachedWarn } : r)
        }
        setMessages((prev) => mergeBotGroupMessages(prev, incoming, { replaceTempId: tempId }))
      }
      // 响应完成后清理本群残留的已落库流式草稿
      if (res.replies && res.replies.length > 0) {
        const repliedBotIds = new Set(res.replies.map((r) => r.senderId))
        setStreamingDrafts((prev) => {
          const next = { ...prev }
          let changed = false
          for (const [k, d] of Object.entries(next)) {
            if (d.groupId === targetGroupId && repliedBotIds.has(d.botId)) {
              delete next[k]
              changed = true
            }
          }
          return changed ? next : prev
        })
      }
    } catch (e: unknown) {
      if ((e as { name?: string })?.name !== 'AbortError') {
        if (activeGroupIdRef.current === targetGroupId) {
          setMessages((prev) => prev.filter((m) => m.id !== tempId))
          setError(e instanceof Error ? e.message : String(e))
        }
      }
    } finally {
      setInFlightCount((c) => Math.max(0, c - 1))
      if (activeGroupIdRef.current === targetGroupId) {
        setBusyBotIds((prev) => prev.filter((id) => !targetIds.includes(id)))
      }
      if (abortRef.current === ctrl) abortRef.current = null
    }
  }

  const handleInputKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (mentionOpen && mentionCandidates.length > 0) {
      if (e.key === 'ArrowDown') {
        e.preventDefault()
        setMentionIndex((i) => (i + 1) % mentionCandidates.length)
        return
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault()
        setMentionIndex((i) => (i - 1 + mentionCandidates.length) % mentionCandidates.length)
        return
      }
      if (e.key === 'Enter' || e.key === 'Tab') {
        e.preventDefault()
        const picked = mentionCandidates[mentionIndex]
        if (picked) insertMention(picked)
        return
      }
      if (e.key === 'Escape') {
        e.preventDefault()
        setMentionOpen(false)
        return
      }
    }
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault()
      void handleSend()
    }
  }

  // 打开新建 / 编辑群弹窗
  const openCreateModal = () => {
    setGroupModalMode('create')
    setModalName('')
    const defaults = experts.slice(0, 2).map((e) => e.id)
    setModalMemberIds(defaults)
    setModalDefaultBotId(defaults[0] || '')
    setModalError('')
  }

  const openEditModal = () => {
    if (!activeGroup) return
    setGroupModalMode('edit')
    setModalName(activeGroup.name)
    setModalMemberIds([...activeGroup.memberBotIds])
    setModalDefaultBotId(activeGroup.defaultBotId || activeGroup.memberBotIds[0] || '')
    setModalError('')
  }

  const toggleModalMember = (id: string) => {
    setModalMemberIds((prev) => {
      const next = prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]
      if (!next.includes(modalDefaultBotId)) {
        setModalDefaultBotId(next[0] || '')
      }
      return next
    })
  }

  const handleSaveGroup = async () => {
    const name = modalName.trim()
    if (!name) {
      setModalError('请填写群聊名称')
      return
    }
    const minMembers = groupModalMode === 'create' ? 2 : 1
    if (modalMemberIds.length < minMembers) {
      setModalError(groupModalMode === 'create' ? '创建群聊至少需要勾选 2 个 Bot' : '群聊至少需要保留 1 个 Bot')
      return
    }
    setModalSaving(true)
    setModalError('')
    try {
      if (groupModalMode === 'create') {
        const created = await createBotGroupApi({
          name,
          memberBotIds: modalMemberIds,
          defaultBotId: modalDefaultBotId || modalMemberIds[0],
        })
        setGroups((prev) => [created, ...prev])
        setActiveConversation({ kind: 'group', groupId: created.id })
      } else if (activeGroup) {
        const updated = await updateBotGroupApi(activeGroup.id, {
          name,
          memberBotIds: modalMemberIds,
          defaultBotId: modalDefaultBotId || modalMemberIds[0],
        })
        setGroups((prev) => prev.map((g) => (g.id === updated.id ? updated : g)))
      }
      setGroupModalMode(null)
    } catch (e: unknown) {
      setModalError(e instanceof Error ? e.message : String(e))
    } finally {
      setModalSaving(false)
    }
  }

  const handleQuickCreateBot = async () => {
    const name = quickBotName.trim()
    if (!name) {
      setQuickBotError('请填写机器人名称')
      return
    }
    setQuickBotSaving(true)
    setQuickBotError('')
    try {
      const created = await createBotApi({
        name,
        description: quickBotDesc.trim(),
        soul: quickBotSoul.trim(),
      })
      await onBotsChanged?.()
      setModalMemberIds((prev) => (prev.includes(created.id) ? prev : [...prev, created.id]))
      setModalDefaultBotId((prev) => prev || created.id)
      setQuickBotOpen(false)
      setQuickBotName('')
      setQuickBotDesc('')
      setQuickBotSoul('')
    } catch (e: unknown) {
      setQuickBotError(e instanceof Error ? e.message : String(e))
    } finally {
      setQuickBotSaving(false)
    }
  }

  const handleConfirmClearGroup = async () => {
    if (!clearGroupTarget || clearingGroup) return
    setClearingGroup(true)
    setClearGroupError('')
    try {
      const targetId = clearGroupTarget.id
      await clearGroupMessagesApi(targetId)
      setStreamingDrafts((prev) => {
        const next = { ...prev }
        let changed = false
        for (const [k, d] of Object.entries(next)) {
          if (d.groupId === targetId) {
            delete next[k]
            changed = true
          }
        }
        return changed ? next : prev
      })
      if (activeGroupIdRef.current === targetId) {
        setMessages([])
        setBusyBotIds([])
        setRelayWarningBanner('')
        setRelayWarningsByMsgId({})
        setInterruptBanner('')
      }
      setClearGroupTarget(null)
    } catch (e: unknown) {
      setClearGroupError(e instanceof Error ? e.message : String(e))
    } finally {
      setClearingGroup(false)
    }
  }

  const handleConfirmDeleteGroup = async () => {
    if (!deleteGroupTarget) return
    setDeletingGroup(true)
    setDeleteGroupError('')
    try {
      const targetId = deleteGroupTarget.id
      await deleteBotGroupApi(targetId)
      setGroups((prev) => {
        const next = prev.filter((g) => g.id !== targetId)
        if (activeGroupId === targetId) {
          setActiveConversation(next[0]?.id ? { kind: 'group', groupId: next[0].id } : null)
          if (next.length === 0) setMessages([])
        }
        return next
      })
      setDeleteGroupTarget(null)
    } catch (e: unknown) {
      setDeleteGroupError(e instanceof Error ? e.message : String(e))
    } finally {
      setDeletingGroup(false)
    }
  }

  const handleCopyMessage = async (msg: BotGroupMessage) => {
    try {
      await navigator.clipboard.writeText(msg.content)
      setCopiedMsgId(msg.id)
      window.setTimeout(() => setCopiedMsgId((cur) => (cur === msg.id ? null : cur)), 1500)
    } catch {
      /* 剪贴板不可用 */
    }
  }

  const handleSaveToArtifact = async (msg: BotGroupMessage) => {
    if (!activeGroup) return
    if (msg.artifactId) {
      onOpenArtifact?.(msg.artifactId)
      return
    }
    if (savingArtifactMsgId === msg.id) return
    setSavingArtifactMsgId(msg.id)
    try {
      const res = await saveGroupMessageToArtifactApi(activeGroup.id, msg.id)
      const artifactId = res.artifact?.id || res.artifactId || res.message?.artifactId
      if (artifactId) {
        setMessages((prev) =>
          prev.map((m) => (m.id === msg.id ? { ...m, artifactId } : m)),
        )
        onArtifactCreated?.(artifactId)
      }
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : '存为交付物失败')
    } finally {
      setSavingArtifactMsgId((cur) => (cur === msg.id ? null : cur))
    }
  }

  const openPromoteModal = (msg: BotGroupMessage) => {
    setPromoteTarget(msg)
    setPromoteTitle(msg.content.replace(/\s+/g, ' ').slice(0, 40))
    setPromoteDoneMeans('完成群聊讨论确定的交付目标')
    setPromoteError('')
  }

  const handleConfirmPromote = async () => {
    if (!activeGroup || !promoteTarget) return
    const title = promoteTitle.trim()
    if (!title) {
      setPromoteError('请填写 Item 标题')
      return
    }
    setPromoteSaving(true)
    setPromoteError('')
    try {
      const res = await promoteGroupMessageToItemApi(activeGroup.id, promoteTarget.id, {
        title,
        doneMeans: promoteDoneMeans.trim() || '完成群聊讨论确定的交付目标',
        ownerBotId: promoteTarget.senderKind === 'bot' ? promoteTarget.senderId : activeGroup.defaultBotId,
      })
      if (res.item) {
        setLinkedItemTitles((prev) => ({ ...prev, [res.item!.id]: res.item!.title }))
        setMessages((prev) =>
          prev.map((m) =>
            m.id === promoteTarget.id
              ? { ...m, linkedItemId: res.item!.id, linkedItemTitle: res.item!.title }
              : m,
          ),
        )
      }
      setPromoteTarget(null)
    } catch (e: unknown) {
      setPromoteError(e instanceof Error ? e.message : String(e))
    } finally {
      setPromoteSaving(false)
    }
  }

  const resolveMemberDisplayName = useCallback(
    (botId?: string, rawName?: string): string => {
      const cleanName = String(rawName || '').trim()
      const cleanId = String(botId || '').trim()
      if (cleanName && cleanName !== cleanId && cleanName !== '未知') return cleanName
      if (cleanId) {
        const fromActive = activeGroup?.members.find((m) => m.id === cleanId)
        if (fromActive?.name && fromActive.name.trim()) return fromActive.name.trim()
        for (const grp of groups) {
          const fromAny = grp.members.find((m) => m.id === cleanId)
          if (fromAny?.name && fromAny.name.trim()) return fromAny.name.trim()
        }
        const fromExperts = experts.find((e) => e.id === cleanId)
        if (fromExperts?.name && fromExperts.name.trim()) return fromExperts.name.trim()
      }
      return cleanName || cleanId || 'Bot'
    },
    [activeGroup, groups, experts],
  )

  const resolveMessageSenderName = useCallback(
    (msg: BotGroupMessage): string => {
      const kind = normalizeGroupSenderKind(msg.senderKind)
      const cleanName = String(msg.senderName || '').trim()
      if (kind === 'owner') {
        if (cleanName && cleanName.toLowerCase() !== 'owner' && cleanName.toLowerCase() !== 'user') {
          return cleanName
        }
        return '我'
      }
      if (kind === 'system') {
        if (cleanName && cleanName.toLowerCase() !== 'system') return cleanName
        return '系统'
      }
      return resolveMemberDisplayName(msg.senderId, cleanName)
    },
    [resolveMemberDisplayName],
  )

  // 计算每条 Bot 消息的接力来源与是否触发超深/循环警告
  const enrichedMessages = useMemo(() => {
    return messages.map((msg, idx) => {
      const senderKind = normalizeGroupSenderKind(msg.senderKind)
      const displayName = resolveMessageSenderName(msg)
      let relayFromName = msg.relayFromName || ''
      let relayWarning = msg.relayWarning || relayWarningsByMsgId[msg.id] || ''
      if (senderKind === 'bot' && msg.relayDepth > 0 && !relayFromName) {
        for (let j = idx - 1; j >= 0; j -= 1) {
          const prevMsg = messages[j]
          if (
            normalizeGroupSenderKind(prevMsg.senderKind) === 'bot' &&
            prevMsg.relayDepth === msg.relayDepth - 1
          ) {
            relayFromName = resolveMessageSenderName(prevMsg)
            break
          }
        }
      }
      if (senderKind === 'bot' && !relayWarning) {
        const hasMentions = Array.isArray(msg.mentions) && msg.mentions.length > 0
        if (hasMentions && msg.relayDepth >= MAX_RELAY_DEPTH) {
          relayWarning = '⊘ 已停止继续接力（达到最大深度 / 循环委派）'
        } else if (hasMentions && msg.mentions.includes(msg.senderId)) {
          relayWarning = '⊘ 已停止继续接力（达到最大深度 / 循环委派）'
        }
      }
      return { ...msg, senderKind, senderName: displayName, relayFromName, relayWarning }
    })
  }, [messages, relayWarningsByMsgId, resolveMessageSenderName])

  void onOpenBotSession
  const isBotMode = activeConversation?.kind === 'bot' && Boolean(activeBotProfile)

  const normalizedSidebarQuery = sidebarQuery.trim().toLowerCase()
  const filteredGroups = useMemo(() => {
    if (!normalizedSidebarQuery) return groups
    return groups.filter((g) => g.name.toLowerCase().includes(normalizedSidebarQuery))
  }, [groups, normalizedSidebarQuery])

  const filteredBotSessions = useMemo(() => {
    if (!normalizedSidebarQuery) return sortedBotSessions
    return sortedBotSessions.filter(
      (b) =>
        b.name.toLowerCase().includes(normalizedSidebarQuery) ||
        (b.description || '').toLowerCase().includes(normalizedSidebarQuery),
    )
  }, [sortedBotSessions, normalizedSidebarQuery])

  const filteredMenuBots = useMemo(() => {
    const q = newMenuBotQuery.trim().toLowerCase()
    if (!q) return allBots
    return allBots.filter(
      (b) =>
        b.name.toLowerCase().includes(q) ||
        (b.description || '').toLowerCase().includes(q),
    )
  }, [allBots, newMenuBotQuery])

  const visibleTotalCount = filteredGroups.length + filteredBotSessions.length

  return (
    <div className={`bot-group-chat ${isBotMode ? 'is-bot-session-mode' : ''}`}>
      {/* 左侧 248px Orca 极简统一会话列表（群聊会话 + 成员会话 Bot） */}
      <aside
        className={`bot-gc-sidebar orca-conv-sidebar ${groupListOpen ? 'is-open' : ''}`}
        aria-label="群聊与成员会话列表"
      >
        <div className="bot-gc-sidebar-head orca-conv-head">
          <div className="orca-conv-head-title">
            <span className="orca-conv-heading">会话</span>
            {(groups.length > 0 || sortedBotSessions.length > 0) && (
              <span className="orca-conv-count bp2-mono">
                {groups.length + sortedBotSessions.length}
              </span>
            )}
          </div>
          <div className="orca-new-menu-wrap" ref={newMenuRef}>
            <button
              type="button"
              className={`orca-conv-add-btn ${newMenuOpen ? 'is-open' : ''}`}
              title="新建群聊或私聊"
              aria-label="新建群聊或私聊"
              aria-expanded={newMenuOpen}
              aria-haspopup="menu"
              onClick={() => {
                setNewMenuOpen((prev) => {
                  const next = !prev
                  if (next) {
                    setNewMenuStep('root')
                    setNewMenuBotQuery('')
                  }
                  return next
                })
              }}
            >
              <Plus size={15} />
            </button>

            {newMenuOpen && (
              <div
                className="orca-new-menu"
                role="menu"
                aria-label="新建会话菜单"
              >
                {newMenuStep === 'root' ? (
                  <>
                    <button
                      type="button"
                      role="menuitem"
                      className="orca-new-menu-item"
                      onClick={() => {
                        setNewMenuOpen(false)
                        openCreateModal()
                      }}
                    >
                      <MessagesSquare size={14} />
                      <span>新建群聊</span>
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      className="orca-new-menu-item"
                      onClick={() => {
                        setNewMenuStep('pick-bot')
                        setNewMenuBotQuery('')
                      }}
                    >
                      <MessageSquarePlus size={14} />
                      <span>新建私聊</span>
                    </button>
                  </>
                ) : (
                  <div className="orca-new-menu-sub">
                    <div className="orca-new-menu-sub-head">
                      <button
                        type="button"
                        className="orca-new-menu-back"
                        aria-label="返回"
                        onClick={() => setNewMenuStep('root')}
                      >
                        <ArrowLeft size={13} />
                      </button>
                      <span className="orca-new-menu-sub-title">选择私聊机器人</span>
                    </div>
                    {allBots.length > 4 && (
                      <div className="orca-new-menu-search">
                        <Search size={12} aria-hidden="true" />
                        <input
                          type="text"
                          value={newMenuBotQuery}
                          onChange={(e) => setNewMenuBotQuery(e.target.value)}
                          placeholder="搜索机器人…"
                          aria-label="搜索机器人"
                          autoFocus
                        />
                      </div>
                    )}
                    <div className="orca-new-menu-bot-list">
                      {filteredMenuBots.length === 0 ? (
                        <div className="orca-new-menu-empty">无匹配机器人</div>
                      ) : (
                        filteredMenuBots.map((b) => (
                          <button
                            key={b.id}
                            type="button"
                            role="menuitem"
                            className="orca-new-menu-bot-item"
                            disabled={startingDmBotId === b.id}
                            onClick={() => void handleStartNewBotDm(b.id)}
                          >
                            <BotAvatar bot={b} size={22} className="orca-new-menu-bot-avatar" />
                            <span className="orca-new-menu-bot-name">{b.name}</span>
                            {startingDmBotId === b.id && (
                              <Loader2 size={12} className="bp2-spin" />
                            )}
                          </button>
                        ))
                      )}
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>

        {/* 紧凑过滤筛选区（总高 <= 68px）：28px 搜索框 + 26px 三等分分段胶囊 */}
        <div className="orca-conv-filter-bar">
          <div className="orca-conv-search">
            <Search size={13} className="orca-conv-search-ico" aria-hidden="true" />
            <input
              type="text"
              className="orca-conv-search-input"
              value={sidebarQuery}
              onChange={(e) => setSidebarQuery(e.target.value)}
              placeholder="搜索群聊或机器人…"
              aria-label="搜索群聊或机器人"
            />
            {sidebarQuery && (
              <button
                type="button"
                className="orca-conv-search-clear"
                onClick={() => setSidebarQuery('')}
                aria-label="清除搜索"
                title="清除搜索"
              >
                <X size={12} />
              </button>
            )}
          </div>
        </div>

        <div className="bot-gc-list is-unified orca-conv-list">
          {loadingGroups && groups.length === 0 && sortedBotSessions.length === 0 ? (
            <div className="orca-conv-empty">正在加载会话列表…</div>
          ) : normalizedSidebarQuery && visibleTotalCount === 0 ? (
            <div className="orca-conv-empty">未找到匹配的群聊或机器人</div>
          ) : (
            <>
              {filteredGroups.length === 0 && !normalizedSidebarQuery && (
                    <div className="orca-conv-empty-guide">
                      <span className="orca-conv-empty-label">暂无群聊</span>
                      <button
                        type="button"
                        className="orca-conv-empty-link"
                        onClick={openCreateModal}
                      >
                        + 新建群聊
                      </button>
                    </div>
                  )}

                  {filteredGroups.map((g) => {
                    const active =
                      activeConversation?.kind === 'group' && activeConversation.groupId === g.id
                    const relTime = formatRelativeTime(g.updatedAt || g.createdAt)
                    const groupSub = relTime
                      ? `${g.memberBotIds.length} 成员 · ${relTime}活跃`
                      : `${g.memberBotIds.length} 成员`
                    return (
                      <div
                        key={`group:${g.id}`}
                        className={`bot-gc-item is-group-item orca-conv-row is-group ${active ? 'is-active' : ''}`}
                        role="button"
                        tabIndex={0}
                        aria-current={active ? 'true' : undefined}
                        onClick={() => {
                          setActiveConversation({ kind: 'group', groupId: g.id })
                          setGroupListOpen(false)
                        }}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault()
                            setActiveConversation({ kind: 'group', groupId: g.id })
                            setGroupListOpen(false)
                          }
                        }}
                      >
                        <div className="orca-conv-avatar-wrap">
                          <span className="orca-conv-group-icon" aria-hidden="true">
                            <MessagesSquare size={14} />
                          </span>
                        </div>
                        <div className="orca-conv-info">
                          <div className="orca-conv-top">
                            <span className="orca-conv-name">{g.name}</span>
                          </div>
                          <div className="orca-conv-sub">
                            <span className="orca-conv-summary">{groupSub}</span>
                          </div>
                        </div>
                        <div className="orca-conv-trailing">
                          {relTime && (
                            <span className="orca-conv-time bp2-mono">{relTime}</span>
                          )}
                          <button
                            type="button"
                            className="orca-conv-del-btn"
                            title={`删除群聊「${g.name}」`}
                            aria-label={`删除群聊 ${g.name}`}
                            onClick={(e) => {
                              e.stopPropagation()
                              setDeleteGroupError('')
                              setDeleteGroupTarget(g)
                            }}
                          >
                            <Trash2 size={13} />
                          </button>
                        </div>
                      </div>
                    )
                  })}

              {filteredBotSessions.length === 0 && !normalizedSidebarQuery && (
                    <div className="orca-conv-empty">暂无可用机器人</div>
                  )}

                  {filteredBotSessions.map((b) => {
                    const active =
                      activeConversation?.kind === 'bot' && activeConversation.botId === b.id
                    const stats = memberSessionsByBotId[b.id]
                    const activity: GroupBotActivity = activityByBotId[b.id] || {
                      botId: b.id,
                      kind: busyBotIds.includes(b.id) ? 'streaming' : 'idle',
                      label: busyBotIds.includes(b.id) ? '群聊思考中' : '空闲',
                      detail: busyBotIds.includes(b.id) ? '群聊思考中' : '空闲',
                    }
                    const sessionCount = stats?.sessionCount ?? 0
                    const isWorking =
                      activity.kind === 'streaming' || activity.kind === 'background'
                    const subText =
                      activity.kind !== 'idle'
                        ? activity.detail
                        : stats?.summary ||
                          (loadingMemberSessions && !stats
                            ? '正在同步会话…'
                            : sessionCount > 0
                              ? `${sessionCount} 条会话`
                              : b.description || '点击打开 1v1 私聊')
                    const relTime = stats?.lastActiveAt ? formatRelativeTime(stats.lastActiveAt) : ''
                    const trailingLabel = relTime || (sessionCount > 0 ? `${sessionCount}` : '')
                    const isStartingDm = startingDmBotId === b.id
                    return (
                      <div
                        key={`bot:${b.id}`}
                        role="button"
                        tabIndex={0}
                        className={`bot-gc-item is-bot-item orca-conv-row is-bot is-act-${activity.kind} ${active ? 'is-active' : ''}`}
                        aria-current={active ? 'true' : undefined}
                        title={`打开「${b.name}」的 1v1 私聊与全部会话`}
                        onClick={() => {
                          setActiveConversation({ kind: 'bot', botId: b.id })
                          setGroupListOpen(false)
                        }}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault()
                            setActiveConversation({ kind: 'bot', botId: b.id })
                            setGroupListOpen(false)
                          }
                        }}
                      >
                        <BotAvatar
                          bot={b}
                          size={28}
                          status={activity.kind}
                          className="orca-conv-avatar-wrap"
                        />
                        <div className="orca-conv-info">
                          <div className="orca-conv-top">
                            <span className="orca-conv-name">{b.name}</span>
                          </div>
                          <div
                            className={`orca-conv-sub is-${activity.kind} ${isWorking ? 'is-working' : ''}`}
                          >
                            <span className="orca-conv-summary">{subText}</span>
                          </div>
                        </div>
                        <div className="orca-conv-trailing">
                          {trailingLabel && (
                            <span className="orca-conv-time bp2-mono">{trailingLabel}</span>
                          )}
                          <button
                            type="button"
                            className="orca-conv-quick-dm-btn"
                            title="与该 Bot 新建私聊"
                            aria-label={`与 ${b.name} 新建私聊`}
                            disabled={isStartingDm}
                            onClick={(e) => {
                              e.stopPropagation()
                              void handleStartNewBotDm(b.id)
                            }}
                          >
                            {isStartingDm ? (
                              <Loader2 size={12} className="bp2-spin" />
                            ) : (
                              <Plus size={13} />
                            )}
                          </button>
                        </div>
                      </div>
                    )
                  })}
            </>
          )}
        </div>
      </aside>

      {/* 中间主聊天区：按统一选中态动态切换为「群聊视图」或「Bot 会话主视图」 */}
      <section className="bot-gc-main">
        {isBotMode && activeBotProfile ? (
          <BotSessionView
            key={`${activeBotProfile.id}:${activeConversation?.kind === 'bot' ? activeConversation.sessionNonce || 0 : 0}`}
            bot={activeBotProfile}
            initialSessionId={activeConversation?.kind === 'bot' ? activeConversation.initialSessionId : undefined}
            mode="inline"
            onOpenArtifact={onOpenArtifact}
            onToggleSidebar={() => setGroupListOpen((v) => !v)}
          />
        ) : (
          <>
        <header className="bot-gc-header">
          <div className="bot-gc-header-left">
            <button
              type="button"
              className="bot-gc-mobile-toggle"
              onClick={() => setGroupListOpen((v) => !v)}
              aria-label="切换群聊列表"
            >
              群列表
            </button>
            <h2 className="bot-gc-title">{activeGroup ? activeGroup.name : '多 Bot 群聊'}</h2>
            {activeGroup && (
              <span className="bot-gc-status-summary">
                <span className="bot-mono">{activeGroup.members.length}</span> 位成员 ·{' '}
                {busyBotIds.length > 0 ? (
                  <span className="is-busy">
                    <span className="bot-mono">{busyBotIds.length}</span> 位思考中
                  </span>
                ) : (
                  <span>全部空闲</span>
                )}
              </span>
            )}
          </div>
          <div className="bot-gc-header-right">
            {activeGroup && (
              <>
                <div className="bot-gc-task-capsule-wrap" ref={tasksPopoverRef}>
                  <button
                    type="button"
                    className={`bot-gc-task-capsule ${
                      needsYouCount > 0
                        ? 'has-needs-you'
                        : workingCount > 0
                          ? 'is-working'
                          : 'is-idle'
                    }`}
                    aria-expanded={tasksPopoverOpen}
                    aria-haspopup="dialog"
                    onClick={() => setTasksPopoverOpen((v) => !v)}
                    title="查看本群活跃任务"
                  >
                    <span
                      className={`bot-gc-act-dot ${
                        needsYouCount > 0
                          ? 'is-needs_you'
                          : workingCount > 0
                            ? 'is-background'
                            : 'is-idle'
                      }`}
                      aria-hidden="true"
                    />
                    <Activity size={13} aria-hidden="true" />
                    {workingCount > 0 || needsYouCount > 0 ? (
                      <span className="bot-gc-task-capsule-text">
                        <span className="bot-mono">{workingCount}</span> 进行中 ·{' '}
                        <span className="bot-mono">{needsYouCount}</span> 待决策
                      </span>
                    ) : (
                      <span className="bot-gc-task-capsule-text">无活跃任务</span>
                    )}
                    <ChevronDown
                      size={13}
                      className={`bot-gc-task-capsule-caret ${tasksPopoverOpen ? 'is-open' : ''}`}
                      aria-hidden="true"
                    />
                  </button>

                  {tasksPopoverOpen && (
                    <div
                      className="bot-gc-task-popover"
                      role="dialog"
                      aria-label="本群活跃任务列表"
                    >
                      <div className="bot-gc-task-popover-head">
                        <span className="bot-gc-task-popover-title">本群活跃任务</span>
                        <span className="bot-gc-task-popover-meta bot-mono">
                          {groupItems.length + runningGroupJobs.length} 项
                        </span>
                      </div>
                      {groupItems.length === 0 && runningGroupJobs.length === 0 ? (
                        <div className="bot-gc-task-popover-empty">
                          当前群聊暂无进行中或待决策的任务
                        </div>
                      ) : (
                        <div className="bot-gc-task-popover-list">
                          {runningGroupJobs.length > 0 && (
                            <>
                              <div className="bot-gc-task-popover-subhead">
                                <span>运行中的委派</span>
                                <span className="bot-mono">{runningGroupJobs.length}</span>
                              </div>
                              {runningGroupJobs.map((job) => {
                                const botMember = activeGroup?.members?.find((m) => m.id === job.botId)
                                const botLabel = botMember?.name || job.botId || 'Worker'
                                return (
                                  <button
                                    key={job.jobId}
                                    type="button"
                                    className="bot-gc-task-popover-item"
                                    onClick={() => {
                                      setTasksPopoverOpen(false)
                                      setLiveJobId(job.jobId)
                                    }}
                                    title="点击打开 Worker 实时执行直播"
                                  >
                                    <div className="bot-gc-task-popover-item-top">
                                      <span className="it-badge tone-accent status-in_progress">
                                        <span className="it-badge-ico is-spin" aria-hidden="true">
                                          ◌
                                        </span>
                                        <span>执行中</span>
                                      </span>
                                      <span className="bot-gc-task-popover-owner">@{botLabel}</span>
                                      <span className="bot-gc-task-popover-live-tag">
                                        <Radio size={11} aria-hidden="true" />
                                        <span>直播</span>
                                      </span>
                                    </div>
                                    <div
                                      className="bot-gc-task-popover-item-title"
                                      title={job.task || job.jobId}
                                    >
                                      {job.task || job.jobId}
                                    </div>
                                  </button>
                                )
                              })}
                            </>
                          )}
                          {groupItems.map((entry) => {
                            const meta =
                              ITEM_STATUS_META[entry.item.status] || ITEM_STATUS_META.in_progress
                            return (
                              <button
                                key={entry.item.id}
                                type="button"
                                className="bot-gc-task-popover-item"
                                onClick={() => {
                                  setTasksPopoverOpen(false)
                                  openItemDetail(entry.item.id)
                                }}
                              >
                                <div className="bot-gc-task-popover-item-top">
                                  <span
                                    className={`it-badge tone-${meta.tone} status-${entry.item.status}`}
                                    data-status={entry.item.status}
                                  >
                                    <span
                                      className={`it-badge-ico ${
                                        entry.item.status === 'in_progress' ? 'is-spin' : ''
                                      }`}
                                      aria-hidden="true"
                                    >
                                      {meta.icon}
                                    </span>
                                    <span>{meta.label}</span>
                                  </span>
                                  <span className="bot-gc-task-popover-owner">
                                    @{entry.ownerBotName}
                                  </span>
                                  <ArrowUpRight
                                    size={13}
                                    className="bot-gc-task-popover-arrow"
                                    aria-hidden="true"
                                  />
                                </div>
                                <div
                                  className="bot-gc-task-popover-item-title"
                                  title={entry.item.title}
                                >
                                  {entry.item.title}
                                </div>
                              </button>
                            )
                          })}
                        </div>
                      )}
                    </div>
                  )}
                </div>
                <button
                  type="button"
                  className="bot-gc-clear-btn"
                  onClick={() => {
                    setClearGroupError('')
                    setClearGroupTarget(activeGroup)
                  }}
                  title="清空当前群聊的全部历史消息"
                >
                  <Eraser size={14} />
                  <span>清空消息</span>
                </button>
                <button
                  type="button"
                  className="bot-gc-delete-btn"
                  onClick={() => {
                    setDeleteGroupError('')
                    setDeleteGroupTarget(activeGroup)
                  }}
                  title="删除当前群聊"
                >
                  <Trash2 size={14} />
                  <span>删除群聊</span>
                </button>
                <button
                  type="button"
                  className={`bot-gc-members-toggle ${!membersCollapsed ? 'is-panel-open' : ''}`}
                  onClick={handleToggleMembersPanel}
                  aria-expanded={!membersCollapsed}
                  title={membersCollapsed ? '展开右侧成员栏' : '收起右侧成员栏'}
                >
                  {membersCollapsed ? <PanelRightOpen size={15} /> : <PanelRightClose size={15} />}
                  <span>{membersCollapsed ? '展开成员' : '收起成员'}</span>
                </button>
              </>
            )}
          </div>
        </header>

        {error && (
          <div className="bot-gc-banner is-error" role="alert">
            <span>{error}</span>
            <button type="button" onClick={() => setError('')} aria-label="关闭提示">
              <X size={14} />
            </button>
          </div>
        )}

        {relayWarningBanner && (
          <div className="bot-gc-banner is-warn" role="alert">
            <span className="bot-gc-banner-warn-text">
              <AlertTriangle size={14} />
              <span>{relayWarningBanner}</span>
            </span>
            <button type="button" onClick={() => setRelayWarningBanner('')} aria-label="关闭告警">
              <X size={14} />
            </button>
          </div>
        )}

        {interruptBanner && (
          <div className="bot-gc-banner is-info" role="status">
            <span>{interruptBanner}</span>
          </div>
        )}

        <div className="bot-gc-stream">
          <div className="bot-gc-stream-inner">
            {!activeGroup ? (
              <div className="bot-gc-placeholder">
                <p>选择一个群聊开始多 Bot 协作，或创建一个新群聊。</p>
                <button type="button" className="bot-btn-accent" onClick={openCreateModal}>
                  + 新建群聊
                </button>
              </div>
            ) : loadingMessages && messages.length === 0 ? (
              <div className="bot-gc-placeholder">正在加载消息…</div>
            ) : enrichedMessages.length === 0 && activeStreamingDrafts.length === 0 ? (
              <div className="bot-gc-placeholder">
                输入 <span className="bot-mention-pill">@Bot</span> 显式点名协作，或直接发言由默认主 Bot 响应。
              </div>
            ) : (
              <>
                {enrichedMessages.map((msg, msgIdx) => {
                  const eventKind = msg.metadata?.eventKind
                  const normalizedKind = normalizeGroupSenderKind(msg.senderKind)
                  if (eventKind === 'dispatch' || eventKind === 'followup' || normalizedKind === 'system') {
                    if (eventKind === 'dispatch') {
                      const targets = Array.isArray(msg.metadata?.targets) ? msg.metadata.targets : []
                      const fromBotName = resolveMemberDisplayName(
                        msg.metadata?.fromBotId || msg.senderId,
                        msg.metadata?.fromBotName || msg.senderName,
                      )
                      return (
                        <div key={msg.id} className="bot-gc-activity-row" role="status">
                          <div className="bot-gc-activity-pill is-dispatch">
                            <span className="bot-gc-activity-icon" aria-hidden="true">⚡</span>
                            {targets.length > 0 ? (
                              <>
                                <span className="bot-gc-activity-text">
                                  <strong>{fromBotName}</strong> 派活给
                                </span>
                                <span className="bot-gc-activity-targets">
                                  {targets.map((t, idx) => {
                                    const targetLabel = resolveMemberDisplayName(t.botId, t.botName)
                                    return (
                                      <button
                                        key={`${t.botId}-${t.sessionId || idx}`}
                                        type="button"
                                        className="bot-gc-activity-target-btn"
                                        onClick={() =>
                                          handleOpenActivitySession(t.botId, targetLabel, t.sessionId)
                                        }
                                        title={
                                          t.sessionId
                                            ? `查看 ${targetLabel} 的委派会话 (${t.sessionId})`
                                            : `查看 ${targetLabel} 的会话`
                                        }
                                      >
                                        {targetLabel}
                                      </button>
                                    )
                                  })}
                                </span>
                              </>
                            ) : (
                              <span className="bot-gc-activity-text">{msg.content}</span>
                            )}
                            {msg.createdAt && (
                              <span className="bot-gc-activity-time bp2-mono">
                                {formatShortTime(msg.createdAt)}
                              </span>
                            )}
                          </div>
                        </div>
                      )
                    }

                    if (eventKind === 'followup') {
                      const followupBotId = msg.metadata?.botId
                      const followupBotName = followupBotId
                        ? resolveMemberDisplayName(followupBotId, msg.metadata?.botName)
                        : msg.metadata?.botName
                      const followupSessionId = msg.metadata?.sessionId
                      return (
                        <div key={msg.id} className="bot-gc-activity-row" role="status">
                          <div className="bot-gc-activity-pill is-followup">
                            <span className="bot-gc-activity-icon is-ok" aria-hidden="true">✓</span>
                            <span className="bot-gc-activity-text">
                              {followupBotName ? (
                                <>
                                  <strong>{followupBotName}</strong> 已完成交付
                                </>
                              ) : (
                                msg.content
                              )}
                            </span>
                            {followupBotId && (
                              <button
                                type="button"
                                className="bot-gc-activity-link-btn"
                                onClick={() =>
                                  handleOpenActivitySession(
                                    followupBotId,
                                    followupBotName,
                                    followupSessionId,
                                  )
                                }
                                title={
                                  followupSessionId
                                    ? `查看交付会话 (${followupSessionId})`
                                    : '查看交付会话'
                                }
                              >
                                <span>查看会话</span>
                                <ArrowUpRight size={11} />
                              </button>
                            )}
                            {msg.createdAt && (
                              <span className="bot-gc-activity-time bp2-mono">
                                {formatShortTime(msg.createdAt)}
                              </span>
                            )}
                          </div>
                        </div>
                      )
                    }

                    return (
                      <div key={msg.id} className="bot-gc-activity-row" role="status">
                        <div className="bot-gc-activity-pill is-system">
                          <span className="bot-gc-activity-text">{msg.content}</span>
                          {msg.createdAt && (
                            <span className="bot-gc-activity-time bp2-mono">
                              {formatShortTime(msg.createdAt)}
                            </span>
                          )}
                        </div>
                      </div>
                    )
                  }

                  const isOwner = isOwnerSenderKind(normalizedKind)
                  const prevMsg = msgIdx > 0 ? enrichedMessages[msgIdx - 1] : null
                  const prevKind = prevMsg ? normalizeGroupSenderKind(prevMsg.senderKind) : null
                  const prevEventKind = prevMsg?.metadata?.eventKind
                  const prevIsSystem =
                    !prevMsg ||
                    prevEventKind === 'dispatch' ||
                    prevEventKind === 'followup' ||
                    prevKind === 'system'
                  const prevIsOwner = prevKind ? isOwnerSenderKind(prevKind) : false
                  const isGrouped =
                    !prevIsSystem &&
                    prevIsOwner === isOwner &&
                    (isOwner ||
                      (prevMsg!.senderId === msg.senderId &&
                        prevMsg!.senderName === msg.senderName))
                  const isFailed = !isOwner && isFailedBotMessage(msg)
                  const isRetrying = Boolean(retryingMsgIds[msg.id])
                  const isHubBot =
                    !isOwner &&
                    Boolean(msg.senderId) &&
                    msg.senderId === (activeGroup.defaultBotId || activeGroup.memberBotIds[0])
                  const linkedTitle =
                    msg.linkedItemTitle ||
                    (msg.linkedItemId ? linkedItemTitles[msg.linkedItemId] : '') ||
                    (msg.linkedItemId ? `#${msg.linkedItemId}` : '')
                  const resolvedReplyPreview: BotGroupReplyPreview | null = (() => {
                    if (msg.replyToPreview) return msg.replyToPreview
                    if (msg.replyToMessageId !== undefined && msg.replyToMessageId !== null) {
                      const target = messages.find((m) => String(m.id) === String(msg.replyToMessageId))
                      if (target) {
                        return {
                          id: target.id,
                          senderName:
                            target.senderName ||
                            (isOwnerSenderKind(target.senderKind) ? '我' : 'Bot'),
                          snippet: buildReplySnippet(target.content),
                        }
                      }
                    }
                    return null
                  })()
                  const isJumpHighlighted =
                    highlightedMsgId !== null && String(highlightedMsgId) === String(msg.id)
                  return (
                    <article
                      key={msg.id}
                      data-group-message-id={String(msg.id)}
                      className={`bot-gc-msg ${isOwner ? 'is-owner' : 'is-bot'}${
                        isGrouped ? ' is-grouped' : ''
                      }${
                        isFailed ? ' is-failed' : ''
                      }${isJumpHighlighted ? ' is-jump-highlight' : ''}`}
                    >
                      {isOwner ? (
                        <div className="bot-gc-msg-avatar" aria-hidden="true" />
                      ) : (
                        <BotAvatar
                          bot={botById.get(msg.senderId)}
                          id={msg.senderId}
                          name={msg.senderName}
                          size={28}
                          className="bot-gc-msg-avatar"
                        />
                      )}
                      <div className="bot-gc-msg-body">
                        <div className="bot-gc-msg-head">
                          <span className="bot-gc-msg-name">{msg.senderName}</span>
                          {isOwner ? (
                            <span className="bot-gc-role-badge is-owner">发送人</span>
                          ) : (
                            <span className={`bot-gc-role-badge ${isHubBot ? 'is-hub' : 'is-bot'}`}>
                              {isHubBot ? '群主' : 'Bot'}
                            </span>
                          )}
                          {!isOwner && msg.relayDepth > 0 && (
                            <span className="bot-gc-relay-pill">
                              ↳ 接力自 @{msg.relayFromName || 'Bot'} · 深度{' '}
                              <span className="bot-mono">
                                {msg.relayDepth}/{MAX_RELAY_DEPTH}
                              </span>
                            </span>
                          )}
                          <span className="bot-gc-msg-time">{formatShortTime(msg.createdAt)}</span>
                        </div>

                        {resolvedReplyPreview && (
                          <button
                            type="button"
                            className="bot-gc-reply-quote"
                            onClick={() => scrollToMessage(resolvedReplyPreview.id)}
                            title="点击定位到原消息"
                          >
                            <Reply size={12} className="bot-gc-reply-quote-icon" />
                            <span className="bot-gc-reply-quote-sender">
                              {resolvedReplyPreview.senderName || '消息'}
                            </span>
                            <span className="bot-gc-reply-quote-snippet">
                              {resolvedReplyPreview.snippet || '查看原消息'}
                            </span>
                          </button>
                        )}

                        {!isOwner && (msg.metadata?.reasoning || (msg.metadata?.toolCalls && msg.metadata.toolCalls.length > 0)) && (
                          <BotTrajectoryBlock
                            reasoning={msg.metadata?.reasoning}
                            toolCalls={msg.metadata?.toolCalls}
                            isStreaming={false}
                          />
                        )}

                        {isFailed ? (
                          <div className="bot-gc-error-bar" role="alert">
                            <span className="bot-gc-error-bar-main">
                              <AlertCircle size={15} className="bot-gc-error-bar-icon" aria-hidden="true" />
                              <span className="bot-gc-error-bar-text">{msg.content}</span>
                            </span>
                            {msg.id > 0 && (
                              <button
                                type="button"
                                className="bot-gc-retry-btn"
                                disabled={isRetrying}
                                onClick={() => void handleRetryMessage(msg)}
                                title="重新执行该 Bot 回复"
                              >
                                {isRetrying ? (
                                  <Loader2 size={12} className="bp2-spin" />
                                ) : (
                                  <RotateCw size={12} />
                                )}
                                <span>{isRetrying ? '重试中…' : '重试'}</span>
                              </button>
                            )}
                          </div>
                        ) : (
                          <div className="bot-gc-msg-text">
                            <BotMessageRichContent
                              content={msg.content}
                              members={activeGroup.members}
                              artifactId={msg.artifactId}
                              attachments={msg.metadata?.attachments}
                              onOpenArtifact={onOpenArtifact}
                              onPreviewImage={setLightboxImage}
                            />
                          </div>
                        )}

                      {msg.relayWarning && (
                        <div className="bot-gc-relay-warn" role="status">
                          <AlertTriangle size={13} />
                          <span>{msg.relayWarning}</span>
                        </div>
                      )}

                      {msg.linkedItemId || msg.artifactId ? (
                        <div className="bot-gc-msg-footer">
                          {msg.linkedItemId ? (
                            <button
                              type="button"
                              className="bot-gc-item-badge"
                              onClick={() => openItemDetail(msg.linkedItemId!)}
                            >
                              <span>已关联 Item: {linkedTitle}</span>
                              <ArrowUpRight size={13} />
                            </button>
                          ) : null}
                          {msg.artifactId ? (
                            <button
                              type="button"
                              className="bot-gc-artifact-badge"
                              onClick={() => onOpenArtifact?.(msg.artifactId!)}
                              title="打开 Artifact 交付物预览"
                            >
                              <FolderOpen size={12} />
                              <span>Artifact 交付物</span>
                              <ArrowUpRight size={13} />
                            </button>
                          ) : null}
                        </div>
                      ) : null}

                      {/* 悬浮操作条 */}
                      <div className="bot-gc-hover-bar" role="toolbar" aria-label="消息操作">
                        <button
                          type="button"
                          className="bot-gc-hover-btn"
                          onClick={() => handleStartReply(msg)}
                          title="引用回复此消息"
                        >
                          <Reply size={13} />
                          <span>回复</span>
                        </button>
                        <button
                          type="button"
                          className="bot-gc-hover-btn"
                          onClick={() => void handleCopyMessage(msg)}
                          title="复制消息"
                        >
                          {copiedMsgId === msg.id ? <Check size={13} /> : <Copy size={13} />}
                          <span>{copiedMsgId === msg.id ? '已复制' : '复制'}</span>
                        </button>
                        {msg.id > 0 && (
                          <button
                            type="button"
                            className="bot-gc-hover-btn"
                            disabled={savingArtifactMsgId === msg.id}
                            onClick={() => void handleSaveToArtifact(msg)}
                            title={msg.artifactId ? '查看交付物' : '将本条消息存为交付物'}
                          >
                            {msg.artifactId ? <FolderOpen size={13} /> : <FileText size={13} />}
                            <span>
                              {msg.artifactId
                                ? '查看交付物'
                                : savingArtifactMsgId === msg.id
                                  ? '保存中…'
                                  : '存为交付物'}
                            </span>
                          </button>
                        )}
                        {msg.id > 0 && (
                          <button
                            type="button"
                            className="bot-gc-hover-btn"
                            onClick={() => openPromoteModal(msg)}
                            title="转为 Item 追踪"
                          >
                            <ListPlus size={13} />
                            <span>转 Item</span>
                          </button>
                        )}
                      </div>
                    </div>
                  </article>
                  )
                })}

                {activeStreamingDrafts.map((d) => (
                  <article
                    key={d.key}
                    data-streaming-bot-id={d.botId}
                    data-streaming-turn-key={d.key}
                    className={`bot-gc-msg is-bot is-streaming ${
                      highlightedStreamingBotId === d.botId ? 'is-drill-highlight' : ''
                    }`}
                    aria-live="polite"
                  >
                    <BotAvatar
                      bot={botById.get(d.botId)}
                      id={d.botId}
                      name={d.botName}
                      size={28}
                      className="bot-gc-msg-avatar"
                    />
                    <div className="bot-gc-msg-body">
                      <div className="bot-gc-msg-head">
                        <span className="bot-gc-msg-name">{d.botName}</span>
                        <span className="bot-gc-streaming-pill">
                          <Loader2 size={11} className="bp2-spin" />
                          <span>生成中</span>
                        </span>
                        <span className="bot-gc-msg-time">{formatShortTime(d.startedAt)}</span>
                      </div>

                      {(d.reasoning || d.toolCalls.length > 0) && (
                        <BotTrajectoryBlock
                          reasoning={d.reasoning}
                          toolCalls={d.toolCalls}
                          isStreaming
                        />
                      )}

                      <div className="bot-gc-msg-text is-streaming">
                        {d.content ? (
                          <BotMessageRichContent
                            content={d.content}
                            members={activeGroup.members}
                            onOpenArtifact={onOpenArtifact}
                            onPreviewImage={setLightboxImage}
                          />
                        ) : (
                          <span className="bot-gc-stream-placeholder">正在组织回复…</span>
                        )}
                        <span className="bot-gc-stream-cursor" aria-hidden="true" />
                      </div>
                    </div>
                  </article>
                ))}
              </>
            )}
            <div ref={streamEndRef} />
          </div>
        </div>

        {/* 底部吸底输入区：流式输出期间始终保持可用，支持拖拽/粘贴/选择附件 */}
        <div
          className={`bot-gc-composer-wrap ${isDraggingFiles ? 'is-dragging' : ''}`}
          onDragEnter={handleComposerDragEnter}
          onDragOver={handleComposerDragOver}
          onDragLeave={handleComposerDragLeave}
          onDrop={handleComposerDrop}
        >
          {isDraggingFiles && (
            <div className="bot-gc-drop-overlay" aria-hidden="true">
              <Upload size={22} />
              <span>松开鼠标上传附件到当前群聊</span>
            </div>
          )}

          {mentionOpen && mentionCandidates.length > 0 && (
            <div className="bot-mention-popover" role="listbox" aria-label="@Bot 补全列表">
              {mentionCandidates.map((m, idx) => (
                <button
                  key={m.id}
                  type="button"
                  role="option"
                  aria-selected={idx === mentionIndex}
                  className={`bot-mention-option ${idx === mentionIndex ? 'is-selected' : ''}`}
                  onMouseDown={(e) => {
                    e.preventDefault()
                    insertMention(m)
                  }}
                >
                  <BotAvatar
                    bot={botById.get(m.id) || m}
                    id={m.id}
                    name={m.name}
                    size={22}
                    className="bot-mention-avatar"
                  />
                  <span className="bot-mention-info">
                    <span className="bot-mention-name">{m.name}</span>
                    {m.description && <span className="bot-mention-desc">{m.description}</span>}
                  </span>
                </button>
              ))}
            </div>
          )}

          <input
            ref={fileInputRef}
            type="file"
            multiple
            style={{ display: 'none' }}
            onChange={(e) => {
              if (e.target.files && e.target.files.length > 0) {
                void uploadFiles(e.target.files)
              }
              e.target.value = ''
            }}
          />

          <div className="orca-composer bot-gc-composer">
            {replyingTo && (
              <div className="bot-gc-reply-bar orca-composer-reply" role="status" aria-label="引用回复预览">
                <Reply size={13} className="bot-gc-reply-bar-icon" />
                <span className="bot-gc-reply-bar-sender">
                  回复 {replyingTo.senderName || (isOwnerSenderKind(replyingTo.senderKind) ? '我' : 'Bot')}：
                </span>
                <span className="bot-gc-reply-bar-snippet" title={replyingTo.content}>
                  {buildReplySnippet(replyingTo.content, 100)}
                </span>
                <button
                  type="button"
                  className="bot-gc-reply-bar-close"
                  onClick={() => setReplyingTo(null)}
                  aria-label="取消引用回复"
                  title="取消引用"
                >
                  <X size={13} />
                </button>
              </div>
            )}

            {pendingAttachments.length > 0 && (
              <div className="bot-gc-attach-chips orca-composer-chips" aria-label="待发送附件">
                {pendingAttachments.map((att) => (
                  <div
                    key={att.localId}
                    className={`bot-gc-attach-chip ${att.status === 'error' ? 'is-error' : ''} ${att.status === 'uploading' ? 'is-uploading' : ''}`}
                  >
                    {att.previewUrl ? (
                      <img
                        className="bot-gc-attach-chip-thumb"
                        src={att.previewUrl}
                        alt={att.filename}
                      />
                    ) : (
                      <span className="bot-gc-attach-chip-icon">
                        <FileText size={14} />
                      </span>
                    )}
                    <div className="bot-gc-attach-chip-meta">
                      <span className="bot-gc-attach-chip-name" title={att.filename}>
                        {att.filename}
                      </span>
                      <span className="bot-gc-attach-chip-sub bp2-mono">
                        {att.status === 'uploading' ? (
                          <>
                            <Loader2 size={10} className="bp2-spin" />
                            <span>上传中…</span>
                          </>
                        ) : att.status === 'error' ? (
                          <span>{att.error || '上传失败'}</span>
                        ) : (
                          <span>{formatFileSize(att.sizeBytes) || '已就绪'}</span>
                        )}
                      </span>
                    </div>
                    <button
                      type="button"
                      className="bot-gc-attach-chip-remove"
                      onClick={() => removePendingAttachment(att.localId)}
                      aria-label={`移除附件 ${att.filename}`}
                      title="移除附件"
                    >
                      <X size={12} />
                    </button>
                  </div>
                ))}
              </div>
            )}

            <textarea
              ref={inputRef}
              className="orca-composer-textarea bot-gc-input"
              rows={2}
              value={draft}
              disabled={!activeGroup}
              placeholder={
                isGenerating
                  ? 'Bot 正在生成中，可直接输入并发送插话纠偏…（输入 @ 点名，支持拖拽/粘贴附件）'
                  : '给群聊发消息，输入 @ 点名特定机器人，或拖拽/粘贴附件…'
              }
              onChange={(e) => {
                handleDraftChange(e.target.value, e.target.selectionStart ?? e.target.value.length)
                e.currentTarget.style.height = 'auto'
                e.currentTarget.style.height = `${Math.min(e.currentTarget.scrollHeight, 180)}px`
              }}
              onKeyDown={handleInputKeyDown}
              onPaste={handleInputPaste}
            />

            <div className="orca-composer-toolbar">
              <div className="orca-composer-tools-left">
                <button
                  type="button"
                  className="orca-composer-icon-btn bot-gc-attach-trigger"
                  disabled={!activeGroup}
                  onClick={() => fileInputRef.current?.click()}
                  title="上传附件（也支持拖拽或 Ctrl/Cmd+V 粘贴）"
                  aria-label="上传附件"
                >
                  <Paperclip size={16} />
                </button>
                <BotModelSelect
                  variant="composer"
                  placement="up"
                  prefixLabel="模型"
                  defaultLabel="跟随 Bot 默认"
                  defaultDescription="按群内各机器人配置的默认模型回复"
                  options={modelOptions}
                  value={selectedModelOverride}
                  onChange={setSelectedModelOverride}
                  disabled={!activeGroup}
                  ariaLabel="群聊模型选择"
                  title="临时覆盖本次群聊回复所使用的模型"
                />
              </div>

              <div className="orca-composer-tools-right">
                {isGenerating && (
                  <button
                    type="button"
                    className="orca-stop-btn"
                    disabled={stopping}
                    onClick={() => void handleStopGeneration()}
                    title={stopping ? '停止中…' : '停止生成'}
                    aria-label={stopping ? '停止中…' : '停止生成'}
                  >
                    {stopping ? <Loader2 size={13} className="bp2-spin" /> : <Square size={12} fill="currentColor" />}
                    <span>{stopping ? '停止中…' : '停止'}</span>
                  </button>
                )}
                <button
                  type="button"
                  className="orca-send-btn"
                  disabled={
                    !activeGroup ||
                    hasUploadingAttachments ||
                    (!draft.trim() && readyAttachments.length === 0)
                  }
                  onClick={() => void handleSend()}
                  title="发送 (Enter)"
                  aria-label="发送消息"
                >
                  <ArrowUp size={16} strokeWidth={2.4} />
                </button>
              </div>
            </div>
          </div>
        </div>
          </>
        )}
      </section>

      {/* 右侧群成员栏 256px（Orca 极简扁平列表，仅群聊视图展示） */}
      {!isBotMode && (
      <aside
        className={`bot-gc-members orca-members-panel ${membersDrawerOpen ? 'is-open' : ''} ${membersCollapsed ? 'is-collapsed' : ''}`}
        aria-label="群成员"
      >
        <div className="bot-gc-members-head orca-members-head">
          <div className="orca-members-head-title">
            <span className="orca-members-heading">群成员</span>
            {activeGroup && (
              <span className="orca-members-count">· {activeGroup.members.length}</span>
            )}
            {activeGroup && (() => {
              const workingCount = activeGroup.members.filter((m) => {
                const k = activityByBotId[m.id]?.kind
                return k === 'streaming' || k === 'background' || busyBotIds.includes(m.id)
              }).length
              return workingCount > 0 ? (
                <span className="orca-members-working">· {workingCount} 工作中</span>
              ) : null
            })()}
          </div>
          <div className="bot-gc-members-head-actions orca-members-head-actions">
            {activeGroup && (
              <button
                type="button"
                className="orca-members-head-btn"
                onClick={openEditModal}
                title="管理群成员"
                aria-label="管理群成员"
              >
                <Plus size={14} aria-hidden="true" />
              </button>
            )}
            <button
              type="button"
              className="orca-members-head-btn"
              onClick={handleToggleMembersPanel}
              title="收起成员栏"
              aria-label="收起成员栏"
            >
              <ChevronsRight size={14} aria-hidden="true" />
            </button>
          </div>
        </div>
        <div className="bot-gc-members-list orca-members-list">
          {!activeGroup ? (
            <div className="bot-gc-empty">未选择群聊</div>
          ) : (
            activeGroup.members.map((m) => {
              const isDefault = activeGroup.defaultBotId === m.id
              const isPaused = (activeGroup.pausedBotIds || []).includes(m.id)
              const isStoppingThis = Boolean(stoppingBotIds[m.id])
              const isTogglingPause = Boolean(togglingPauseBotIds[m.id])
              const canRemove = !isDefault && activeGroup.members.length > 1
              const removeDisabledReason = isDefault
                ? '默认主 Bot 不可直接移出，请先在成员管理中更换主 Bot'
                : activeGroup.members.length <= 1
                  ? '群聊至少需保留 1 名成员'
                  : `将 ${m.name} 移出本群`
              const activity: GroupBotActivity = activityByBotId[m.id] || {
                botId: m.id,
                kind: busyBotIds.includes(m.id) ? 'streaming' : isPaused ? 'paused' : 'idle',
                label: busyBotIds.includes(m.id) ? '群聊思考中' : isPaused ? '已暂停' : '空闲',
                detail: busyBotIds.includes(m.id) ? '群聊思考中' : isPaused ? '已暂停' : '空闲',
              }
              const canDrill =
                activity.kind === 'streaming' ||
                ((activity.kind === 'background' || activity.kind === 'needs_you') &&
                  activity.activeItemId != null)
              const handleDrill = () => {
                if (!canDrill) return
                if (activity.kind === 'streaming') {
                  scrollToStreamingBot(m.id)
                  setMembersDrawerOpen(false)
                } else if (activity.activeItemId != null) {
                  openItemDetail(activity.activeItemId)
                  setMembersDrawerOpen(false)
                }
              }
              return (
                <div
                  key={m.id}
                  className={`bot-gc-member-row orca-member-row is-act-${activity.kind} ${isPaused ? 'is-paused' : ''} ${canDrill ? 'is-clickable' : ''}`}
                  role={canDrill ? 'button' : undefined}
                  tabIndex={canDrill ? 0 : undefined}
                  title={
                    canDrill
                      ? activity.kind === 'streaming'
                        ? '点击定位到当前流式气泡'
                        : '点击查看任务详情'
                      : activity.detail
                  }
                  onClick={handleDrill}
                  onKeyDown={(e) => {
                    if (canDrill && (e.key === 'Enter' || e.key === ' ')) {
                      e.preventDefault()
                      handleDrill()
                    }
                  }}
                >
                  <BotAvatar
                    bot={botById.get(m.id) || m}
                    id={m.id}
                    name={m.name}
                    size={28}
                    status={activity.kind}
                    className="orca-member-avatar-wrap"
                  />
                  <div className="bot-gc-member-info orca-member-info">
                    <div className="bot-gc-member-top orca-member-top">
                      <span className="bot-gc-member-name orca-member-name">{m.name}</span>
                      {isDefault && <span className="orca-member-badge is-owner">群主</span>}
                      {isPaused && (
                        <span className="orca-member-badge is-paused" title="该成员已暂停自动响应">
                          已暂停
                        </span>
                      )}
                    </div>
                    <div
                      className={`orca-member-activity is-${activity.kind}`}
                      title={activity.detail}
                    >
                      <span className="orca-member-activity-text">{activity.detail}</span>
                    </div>
                  </div>
                  <div
                    className="orca-member-actions"
                    onClick={(e) => e.stopPropagation()}
                  >
                    <div className="orca-member-hover-actions">
                      <button
                        type="button"
                        className="orca-member-icon-btn"
                        title={`@${m.name}`}
                        aria-label={`@${m.name}`}
                        onClick={(e) => {
                          e.stopPropagation()
                          handleMentionMember(m)
                        }}
                      >
                        <AtSign size={12} aria-hidden="true" />
                      </button>
                      <button
                        type="button"
                        className={`orca-member-icon-btn ${isPaused ? 'is-resume' : ''}`}
                        disabled={isTogglingPause}
                        title={isPaused ? `恢复 ${m.name} 参与群聊` : `暂停 ${m.name} 参与群聊`}
                        aria-label={isPaused ? `恢复 ${m.name}` : `暂停 ${m.name}`}
                        onClick={(e) => {
                          e.stopPropagation()
                          void handleTogglePauseMember(m, isPaused)
                        }}
                      >
                        {isTogglingPause ? (
                          <Loader2 size={12} className="bp2-spin" aria-hidden="true" />
                        ) : isPaused ? (
                          <Play size={11} aria-hidden="true" />
                        ) : (
                          <Pause size={11} aria-hidden="true" />
                        )}
                      </button>
                      <button
                        type="button"
                        className="orca-member-icon-btn is-remove"
                        disabled={!canRemove}
                        title={removeDisabledReason}
                        aria-label={removeDisabledReason}
                        onClick={(e) => {
                          e.stopPropagation()
                          if (!canRemove) return
                          setRemoveMemberError('')
                          setRemoveMemberTarget(m)
                        }}
                      >
                        <X size={12} aria-hidden="true" />
                      </button>
                    </div>
                    {activity.kind === 'streaming' && (
                      <button
                        type="button"
                        className="orca-member-icon-btn is-stop"
                        disabled={isStoppingThis}
                        title={`停止 ${m.name} 当前发言`}
                        aria-label={`停止 ${m.name} 当前发言`}
                        onClick={(e) => {
                          e.stopPropagation()
                          void handleStopMember(m)
                        }}
                      >
                        {isStoppingThis ? (
                          <Loader2 size={12} className="bp2-spin" aria-hidden="true" />
                        ) : (
                          <Square size={10} fill="currentColor" aria-hidden="true" />
                        )}
                      </button>
                    )}
                  </div>
                </div>
              )
            })
          )}
        </div>
      </aside>
      )}

      {/* 拉群 / 成员管理弹窗 */}
      {groupModalMode && (
        <div className="bot-modal-backdrop" role="presentation" onClick={() => setGroupModalMode(null)}>
          <div
            className="bot-modal"
            style={{ width: 460 }}
            role="dialog"
            aria-modal="true"
            aria-label={groupModalMode === 'create' ? '新建多 Bot 群聊' : '管理群成员'}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="bot-modal-head">
              <h3>{groupModalMode === 'create' ? '新建多 Bot 群聊' : '管理群成员'}</h3>
              <button type="button" className="bot-icon-btn" onClick={() => setGroupModalMode(null)} aria-label="关闭">
                <X size={16} />
              </button>
            </div>
            <div className="bot-modal-body">
              <label className="bot-field">
                <span>群聊名称 *</span>
                <input
                  type="text"
                  value={modalName}
                  onChange={(e) => setModalName(e.target.value)}
                  placeholder="例如：分镜评审协作群"
                />
              </label>

              <label className="bot-field">
                <span>默认主 Bot（未 @ 时响应）</span>
                <select
                  value={modalDefaultBotId}
                  onChange={(e) => setModalDefaultBotId(e.target.value)}
                >
                  {modalMemberIds.map((id) => {
                    const ex = experts.find((e) => e.id === id)
                    return (
                      <option key={id} value={id}>
                        {ex ? ex.name : id}
                      </option>
                    )
                  })}
                </select>
              </label>

              <div className="bot-field">
                <div className="bot-field-head-row">
                  <span>
                    选择成员 Bot（已选 <span className="bot-mono">{modalMemberIds.length}</span>
                    {groupModalMode === 'create' ? '，至少 2 个' : ''}）
                  </span>
                  <div className="bot-field-head-actions">
                    <button
                      type="button"
                      className="bot-inline-link-btn"
                      onClick={() => {
                        setQuickBotError('')
                        setQuickBotOpen(true)
                      }}
                    >
                      <Plus size={12} />
                      <span>新建机器人</span>
                    </button>
                    {onOpenRoster && (
                      <button
                        type="button"
                        className="bot-inline-link-btn is-muted"
                        onClick={() => {
                          setGroupModalMode(null)
                          onOpenRoster()
                        }}
                      >
                        <Bot size={12} />
                        <span>管理全部</span>
                      </button>
                    )}
                  </div>
                </div>
                <div className="bot-member-checklist">
                  {experts.map((ex) => {
                    const checked = modalMemberIds.includes(ex.id)
                    return (
                      <label key={ex.id} className={`bot-member-check-item ${checked ? 'is-checked' : ''}`}>
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => toggleModalMember(ex.id)}
                        />
                        <BotAvatar
                          bot={ex as BotProfile}
                          size={26}
                          className="bot-member-check-avatar"
                        />
                        <span className="bot-member-check-info">
                          <span className="bot-member-check-name">{ex.name}</span>
                          <span className="bot-member-check-desc">{ex.description || ex.id}</span>
                        </span>
                      </label>
                    )
                  })}
                </div>
              </div>

              {modalError && <div className="bot-form-error">{modalError}</div>}
            </div>
            <div className="bot-modal-foot">
              <button type="button" className="bot-btn-ghost" onClick={() => setGroupModalMode(null)}>
                取消
              </button>
              <button
                type="button"
                className="bot-btn-accent"
                disabled={modalSaving || (groupModalMode === 'create' && modalMemberIds.length < 2)}
                onClick={() => void handleSaveGroup()}
              >
                {modalSaving ? '保存中…' : groupModalMode === 'create' ? '创建群聊' : '保存变更'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 转为 Item 轻量确认弹窗 */}
      {promoteTarget && (
        <div className="bot-modal-backdrop" role="presentation" onClick={() => setPromoteTarget(null)}>
          <div
            className="bot-modal"
            style={{ width: 460 }}
            role="dialog"
            aria-modal="true"
            aria-label="转为 Item 追踪"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="bot-modal-head">
              <h3>转为 Item 追踪</h3>
              <button type="button" className="bot-icon-btn" onClick={() => setPromoteTarget(null)} aria-label="关闭">
                <X size={16} />
              </button>
            </div>
            <div className="bot-modal-body">
              <label className="bot-field">
                <span>Item 标题 *</span>
                <input
                  type="text"
                  value={promoteTitle}
                  onChange={(e) => setPromoteTitle(e.target.value)}
                />
              </label>
              <label className="bot-field">
                <span>完成标准（Done Means）</span>
                <input
                  type="text"
                  value={promoteDoneMeans}
                  onChange={(e) => setPromoteDoneMeans(e.target.value)}
                />
              </label>
              <div className="bot-field">
                <span>消息内容预览（将作为描述写入）</span>
                <div className="bot-promote-preview">{promoteTarget.content}</div>
              </div>
              {promoteError && <div className="bot-form-error">{promoteError}</div>}
            </div>
            <div className="bot-modal-foot">
              <button type="button" className="bot-btn-ghost" onClick={() => setPromoteTarget(null)}>
                取消
              </button>
              <button
                type="button"
                className="bot-btn-accent"
                disabled={promoteSaving}
                onClick={() => void handleConfirmPromote()}
              >
                {promoteSaving ? '创建中…' : '确认创建 Item'}
              </button>
            </div>
          </div>
        </div>
      )}
      {/* 拉群内快捷新建机器人弹窗 */}
      {quickBotOpen && (
        <div
          className="bot-modal-backdrop"
          role="presentation"
          onClick={() => {
            if (!quickBotSaving) setQuickBotOpen(false)
          }}
        >
          <div
            className="bot-modal"
            style={{ width: 440 }}
            role="dialog"
            aria-modal="true"
            aria-label="快捷新建机器人"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="bot-modal-head">
              <h3>快捷新建机器人</h3>
              <button
                type="button"
                className="bot-icon-btn"
                disabled={quickBotSaving}
                onClick={() => setQuickBotOpen(false)}
                aria-label="关闭"
              >
                <X size={16} />
              </button>
            </div>
            <div className="bot-modal-body">
              <label className="bot-field">
                <span>机器人名称 *</span>
                <input
                  type="text"
                  value={quickBotName}
                  onChange={(e) => setQuickBotName(e.target.value)}
                  placeholder="例如：剧情节奏顾问"
                />
              </label>
              <label className="bot-field">
                <span>角色定位 / 简介</span>
                <input
                  type="text"
                  value={quickBotDesc}
                  onChange={(e) => setQuickBotDesc(e.target.value)}
                  placeholder="简述该机器人的核心职责"
                />
              </label>
              <label className="bot-field">
                <span>SOUL 提示词（可选）</span>
                <textarea
                  rows={3}
                  value={quickBotSoul}
                  onChange={(e) => setQuickBotSoul(e.target.value)}
                  placeholder="可先简写人设，后续可在「机器人管理」中完善模型与技能"
                />
              </label>
              {quickBotError && <div className="bot-form-error">{quickBotError}</div>}
            </div>
            <div className="bot-modal-foot">
              <button
                type="button"
                className="bot-btn-ghost"
                disabled={quickBotSaving}
                onClick={() => setQuickBotOpen(false)}
              >
                取消
              </button>
              <button
                type="button"
                className="bot-btn-accent"
                disabled={quickBotSaving}
                onClick={() => void handleQuickCreateBot()}
              >
                {quickBotSaving ? '创建中…' : '创建并加入候选'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 移出群成员二次确认弹窗（禁止 window.confirm） */}
      {removeMemberTarget && activeGroup && (
        <div
          className="bot-modal-backdrop is-confirm"
          role="presentation"
          onClick={() => {
            if (!removingMember) setRemoveMemberTarget(null)
          }}
        >
          <div
            className="bot-modal"
            style={{ width: 420 }}
            role="dialog"
            aria-modal="true"
            aria-label="确认移出群成员"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="bot-modal-head">
              <h3>确认移出群成员</h3>
              <button
                type="button"
                className="bot-icon-btn"
                disabled={removingMember}
                onClick={() => setRemoveMemberTarget(null)}
                aria-label="关闭"
              >
                <X size={16} />
              </button>
            </div>
            <div className="bot-modal-body">
              <p className="bot-confirm-text">
                确定要将 <strong>{removeMemberTarget.name}</strong> 从群聊{' '}
                <strong>{activeGroup.name}</strong> 中移出吗？移出后可随时通过「添加/移除」重新邀请。
              </p>
              {removeMemberError && <div className="bot-form-error">{removeMemberError}</div>}
            </div>
            <div className="bot-modal-foot">
              <button
                type="button"
                className="bot-btn-ghost"
                disabled={removingMember}
                onClick={() => setRemoveMemberTarget(null)}
              >
                取消
              </button>
              <button
                type="button"
                className="bp2-btn bp2-btn-danger"
                disabled={removingMember}
                onClick={() => void handleConfirmRemoveMember()}
              >
                {removingMember ? (
                  <Loader2 size={13} className="bp2-spin" />
                ) : (
                  <UserMinus size={13} />
                )}
                <span>{removingMember ? '移出中…' : '确认移出'}</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 清空群消息确认弹窗 */}
      {clearGroupTarget && (
        <div
          className="bot-modal-backdrop is-confirm"
          role="presentation"
          onClick={() => {
            if (!clearingGroup) setClearGroupTarget(null)
          }}
        >
          <div
            className="bot-modal"
            style={{ width: 420 }}
            role="dialog"
            aria-modal="true"
            aria-label="确认清空群消息"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="bot-modal-head">
              <h3>确认清空群消息</h3>
              <button
                type="button"
                className="bot-icon-btn"
                disabled={clearingGroup}
                onClick={() => setClearGroupTarget(null)}
                aria-label="关闭"
              >
                <X size={16} />
              </button>
            </div>
            <div className="bot-modal-body">
              <p className="bot-confirm-text">
                将清空当前群聊 <strong>{clearGroupTarget.name}</strong> 的全部历史消息并重置群上下文，保留群与成员配置。此操作不可撤销。
              </p>
              {clearGroupError && <div className="bot-form-error">{clearGroupError}</div>}
            </div>
            <div className="bot-modal-foot">
              <button
                type="button"
                className="bot-btn-ghost"
                disabled={clearingGroup}
                onClick={() => setClearGroupTarget(null)}
              >
                取消
              </button>
              <button
                type="button"
                className="bp2-btn bp2-btn-danger"
                disabled={clearingGroup}
                onClick={() => void handleConfirmClearGroup()}
              >
                {clearingGroup ? <Loader2 size={13} className="bp2-spin" /> : <Eraser size={13} />}
                <span>{clearingGroup ? '清空中…' : '确认清空'}</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 删除群聊确认弹窗 */}
      {deleteGroupTarget && (
        <div
          className="bot-modal-backdrop is-confirm"
          role="presentation"
          onClick={() => {
            if (!deletingGroup) setDeleteGroupTarget(null)
          }}
        >
          <div
            className="bot-modal"
            style={{ width: 420 }}
            role="dialog"
            aria-modal="true"
            aria-label="确认删除群聊"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="bot-modal-head">
              <h3>确认删除群聊</h3>
              <button
                type="button"
                className="bot-icon-btn"
                disabled={deletingGroup}
                onClick={() => setDeleteGroupTarget(null)}
                aria-label="关闭"
              >
                <X size={16} />
              </button>
            </div>
            <div className="bot-modal-body">
              <p className="bot-confirm-text">
                确定要删除群聊 <strong>{deleteGroupTarget.name}</strong> 及其历史消息吗？此操作不可撤销。
              </p>
              {deleteGroupError && <div className="bot-form-error">{deleteGroupError}</div>}
            </div>
            <div className="bot-modal-foot">
              <button
                type="button"
                className="bot-btn-ghost"
                disabled={deletingGroup}
                onClick={() => setDeleteGroupTarget(null)}
              >
                取消
              </button>
              <button
                type="button"
                className="bp2-btn bp2-btn-danger"
                disabled={deletingGroup}
                onClick={() => void handleConfirmDeleteGroup()}
              >
                <Trash2 size={13} />
                <span>{deletingGroup ? '删除中…' : '确认删除'}</span>
              </button>
            </div>
          </div>
        </div>
      )}
      {/* 图片放大灯箱预览 */}
      {lightboxImage && (
        <div
          className="bot-gc-lightbox-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label={lightboxImage.alt || '图片预览'}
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
            alt={lightboxImage.alt || '图片预览'}
            onClick={(e) => e.stopPropagation()}
          />
          {lightboxImage.alt && (
            <div className="bot-gc-lightbox-caption" onClick={(e) => e.stopPropagation()}>
              {lightboxImage.alt}
            </div>
          )}
        </div>
      )}

      {/* 若外部未传入 onOpenItem，则在群聊内直接挂载 ItemDetailDrawer */}
      {!onOpenItem && (
        <ItemDetailDrawer
          itemId={localItemId}
          streamingByJobId={streamingByJobId}
          onClose={() => setLocalItemId(null)}
        />
      )}

      {/* Worker 实时执行直播抽屉（z-index: 85） */}
      <DispatchLiveDrawer jobId={liveJobId} onClose={() => setLiveJobId(null)} />
    </div>
  )
}
