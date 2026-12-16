import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  AlertTriangle,
  ArrowUpRight,
  Bot,
  Check,
  Copy,
  FileText,
  FolderOpen,
  ListPlus,
  MessageSquarePlus,
  Plus,
  Send,
  Square,
  Trash2,
  UserPlus,
  Users,
  X,
} from 'lucide-react'
import type { CreativeExpert } from '../creative/expertTypes'
import {
  createBotApi,
  createBotGroupApi,
  deleteBotGroupApi,
  listBotGroupMessagesApi,
  listBotGroupsApi,
  promoteGroupMessageToItemApi,
  saveGroupMessageToArtifactApi,
  sendBotGroupMessageApi,
  updateBotGroupApi,
} from './botP1Api'
import type { BotGroup, BotGroupMember, BotGroupMessage, BotGroupRelayWarningEvent } from './botP1Types'

const MAX_RELAY_DEPTH = 3

function formatShortTime(iso?: string): string {
  if (!iso) return ''
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  const hh = String(d.getHours()).padStart(2, '0')
  const mm = String(d.getMinutes()).padStart(2, '0')
  return `${hh}:${mm}`
}

function avatarChar(name?: string, id?: string): string {
  const s = String(name || id || '?').trim()
  return s ? s.slice(0, 1).toUpperCase() : '?'
}

/** 渲染消息文本，将 @Bot 渲染为高亮胶囊 */
function renderMessageContent(content: string, members: BotGroupMember[]) {
  if (!content) return null
  const tokens = members
    .flatMap((m) => [m.name, m.id])
    .filter(Boolean)
    .sort((a, b) => b.length - a.length)
  if (tokens.length === 0) return content

  const escaped = tokens.map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
  const re = new RegExp(`(@(?:${escaped.join('|')}))`, 'g')
  const parts = content.split(re)
  return parts.map((part, idx) =>
    part.startsWith('@') && re.test(part) ? (
      <span key={idx} className="bot-mention-pill">
        {part}
      </span>
    ) : (
      <span key={idx}>{part}</span>
    ),
  )
}

export interface BotGroupChatProps {
  experts: CreativeExpert[]
  onOpenItem?: (itemId: number) => void
  onOpenArtifact?: (artifactId: string) => void
  onArtifactCreated?: (artifactId: string) => void
  onBotsChanged?: () => void | Promise<void>
  onOpenRoster?: () => void
}

export default function BotGroupChat({
  experts,
  onOpenItem,
  onOpenArtifact,
  onArtifactCreated,
  onBotsChanged,
  onOpenRoster,
}: BotGroupChatProps) {
  const [groups, setGroups] = useState<BotGroup[]>([])
  const [loadingGroups, setLoadingGroups] = useState(true)
  const [activeGroupId, setActiveGroupId] = useState<string>('')
  const [messages, setMessages] = useState<BotGroupMessage[]>([])
  const [loadingMessages, setLoadingMessages] = useState(false)
  const [error, setError] = useState('')

  // 窄屏成员抽屉
  const [membersDrawerOpen, setMembersDrawerOpen] = useState(false)
  const [groupListOpen, setGroupListOpen] = useState(false)

  // 发送与流式/插话控制
  const [draft, setDraft] = useState('')
  const [inFlightCount, setInFlightCount] = useState(0)
  const [busyBotIds, setBusyBotIds] = useState<string[]>([])
  const [interruptBanner, setInterruptBanner] = useState('')
  const [relayWarningBanner, setRelayWarningBanner] = useState('')
  const [relayWarningsByMsgId, setRelayWarningsByMsgId] = useState<Record<number, string>>({})
  const abortRef = useRef<AbortController | null>(null)
  const inputRef = useRef<HTMLTextAreaElement | null>(null)
  const streamEndRef = useRef<HTMLDivElement | null>(null)
  const activeGroupIdRef = useRef<string>('')

  // @Bot 补全浮层
  const [mentionOpen, setMentionOpen] = useState(false)
  const [mentionQuery, setMentionQuery] = useState('')
  const [mentionStart, setMentionStart] = useState(-1)
  const [mentionIndex, setMentionIndex] = useState(0)

  // 复制反馈
  const [copiedMsgId, setCopiedMsgId] = useState<number | null>(null)
  // 存为交付物防重态
  const [savingArtifactMsgId, setSavingArtifactMsgId] = useState<number | null>(null)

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

  // 转为 Item 轻量确认弹窗
  const [promoteTarget, setPromoteTarget] = useState<BotGroupMessage | null>(null)
  const [promoteTitle, setPromoteTitle] = useState('')
  const [promoteDoneMeans, setPromoteDoneMeans] = useState('')
  const [promoteSaving, setPromoteSaving] = useState(false)
  const [promoteError, setPromoteError] = useState('')
  const [linkedItemTitles, setLinkedItemTitles] = useState<Record<number, string>>({})

  const activeGroup = useMemo(
    () => groups.find((g) => g.id === activeGroupId) || null,
    [groups, activeGroupId],
  )

  const loadGroups = useCallback(async () => {
    setLoadingGroups(true)
    try {
      const list = await listBotGroupsApi()
      setGroups(list)
      setActiveGroupId((prev) => (prev && list.some((g) => g.id === prev) ? prev : list[0]?.id || ''))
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
      setMessages(list)
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setLoadingMessages(false)
    }
  }, [])

  useEffect(() => {
    void loadGroups()
  }, [loadGroups])

  useEffect(() => {
    activeGroupIdRef.current = activeGroupId
    setRelayWarningBanner('')
    if (activeGroupId) {
      void loadMessages(activeGroupId)
    } else {
      setMessages([])
    }
  }, [activeGroupId, loadMessages])

  // 订阅 SSE：接收 group.relay_warning 与 group.deleted
  useEffect(() => {
    if (typeof EventSource === 'undefined') return
    const es = new EventSource('/api/bots/events/stream')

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
          setActiveGroupId(next[0]?.id || '')
        }
        return next
      })
    }

    const onRelayWarning = (ev: Event) => {
      try {
        const raw = JSON.parse((ev as MessageEvent).data)
        const payload = (raw?.payload || raw) as BotGroupRelayWarningEvent
        handleRelayWarningPayload(payload)
      } catch {
        /* 忽略畸形事件 */
      }
    }

    const onGroupDeleted = (ev: Event) => {
      try {
        const raw = JSON.parse((ev as MessageEvent).data)
        const payload = (raw?.payload || raw) as { groupId?: string }
        handleGroupDeletedPayload(payload)
      } catch {
        /* 忽略畸形事件 */
      }
    }

    const onMessage = (ev: MessageEvent) => {
      try {
        const raw = JSON.parse(ev.data)
        const eventType = raw?.eventType || raw?.type
        if (eventType === 'group.relay_warning') {
          handleRelayWarningPayload((raw?.payload || raw) as BotGroupRelayWarningEvent)
        } else if (eventType === 'group.deleted') {
          handleGroupDeletedPayload((raw?.payload || raw) as { groupId?: string })
        }
      } catch {
        /* 忽略非 JSON 心跳 */
      }
    }

    es.addEventListener('group.relay_warning', onRelayWarning)
    es.addEventListener('group.deleted', onGroupDeleted)
    es.onmessage = onMessage

    return () => {
      es.removeEventListener('group.relay_warning', onRelayWarning)
      es.removeEventListener('group.deleted', onGroupDeleted)
      es.close()
    }
  }, [])

  useEffect(() => {
    streamEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' })
  }, [messages.length])

  // 全局 Esc 关闭弹窗/抽屉
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      if (mentionOpen) {
        setMentionOpen(false)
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
  }, [mentionOpen, deleteGroupTarget, deletingGroup, quickBotOpen, quickBotSaving, promoteTarget, groupModalMode, membersDrawerOpen])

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

  const handleStopGeneration = () => {
    if (abortRef.current) {
      abortRef.current.abort()
      abortRef.current = null
    }
    setInFlightCount(0)
    setBusyBotIds([])
    setInterruptBanner('已停止当前生成')
    window.setTimeout(() => setInterruptBanner(''), 2500)
  }

  const handleSend = async () => {
    if (!activeGroup) return
    const text = draft.trim()
    if (!text) return

    const wasBusy = inFlightCount > 0
    if (wasBusy) {
      setInterruptBanner('已插话，当前轮次将按最新指令调整')
      window.setTimeout(() => setInterruptBanner(''), 3500)
    }

    setDraft('')
    setMentionOpen(false)
    setError('')

    // 乐观插入用户消息
    const tempId = -Date.now()
    const optimistic: BotGroupMessage = {
      id: tempId,
      groupId: activeGroup.id,
      senderKind: 'owner',
      senderId: 'owner',
      senderName: '我',
      content: text,
      mentions: [],
      relayDepth: 0,
      createdAt: new Date().toISOString(),
    }
    setMessages((prev) => [...prev, optimistic])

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
      const res = await sendBotGroupMessageApi(
        activeGroup.id,
        { content: text, senderName: '我', maxRelayDepth: MAX_RELAY_DEPTH },
        ctrl.signal,
      )
      if (res.relayWarning) {
        setRelayWarningBanner(res.relayWarning)
      }
      setMessages((prev) => {
        const withoutTemp = prev.filter((m) => m.id !== tempId)
        const existingIds = new Set(withoutTemp.map((m) => m.id))
        const toAdd: BotGroupMessage[] = []
        if (res.message && !existingIds.has(res.message.id)) toAdd.push(res.message)
        const replies = res.replies || []
        const hasMsgLevelWarn = replies.some((r) => Boolean(r.relayWarning))
        for (let i = 0; i < replies.length; i += 1) {
          const r = replies[i]
          if (!existingIds.has(r.id)) {
            const attachedWarn =
              !r.relayWarning && !hasMsgLevelWarn && res.relayWarning && i === replies.length - 1
                ? res.relayWarning
                : r.relayWarning
            toAdd.push(attachedWarn ? { ...r, relayWarning: attachedWarn } : r)
          }
        }
        return [...withoutTemp, ...toAdd]
      })
    } catch (e: unknown) {
      if ((e as { name?: string })?.name !== 'AbortError') {
        setError(e instanceof Error ? e.message : String(e))
      }
    } finally {
      setInFlightCount((c) => Math.max(0, c - 1))
      setBusyBotIds((prev) => prev.filter((id) => !targetIds.includes(id)))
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
        setActiveGroupId(created.id)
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
          setActiveGroupId(next[0]?.id || '')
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

  // 计算每条 Bot 消息的接力来源与是否触发超深/循环警告
  const enrichedMessages = useMemo(() => {
    return messages.map((msg, idx) => {
      let relayFromName = msg.relayFromName || ''
      let relayWarning = msg.relayWarning || relayWarningsByMsgId[msg.id] || ''
      if (msg.senderKind === 'bot' && msg.relayDepth > 0 && !relayFromName) {
        for (let j = idx - 1; j >= 0; j -= 1) {
          if (messages[j].senderKind === 'bot' && messages[j].relayDepth === msg.relayDepth - 1) {
            relayFromName = messages[j].senderName || messages[j].senderId
            break
          }
        }
      }
      if (msg.senderKind === 'bot' && !relayWarning) {
        const hasMentions = Array.isArray(msg.mentions) && msg.mentions.length > 0
        if (hasMentions && msg.relayDepth >= MAX_RELAY_DEPTH) {
          relayWarning = '⊘ 已停止继续接力（达到最大深度 / 循环委派）'
        } else if (hasMentions && msg.mentions.includes(msg.senderId)) {
          relayWarning = '⊘ 已停止继续接力（达到最大深度 / 循环委派）'
        }
      }
      return { ...msg, relayFromName, relayWarning }
    })
  }, [messages, relayWarningsByMsgId])

  return (
    <div className="bot-group-chat">
      {/* 左侧群列表 240px */}
      <aside className={`bot-gc-sidebar ${groupListOpen ? 'is-open' : ''}`} aria-label="群聊列表">
        <div className="bot-gc-sidebar-head">
          <button type="button" className="bot-gc-new-btn" onClick={openCreateModal}>
            <MessageSquarePlus size={15} />
            <span>+ 新建群聊</span>
          </button>
        </div>
        <div className="bot-gc-list">
          {loadingGroups && groups.length === 0 ? (
            <div className="bot-gc-empty">正在加载群聊…</div>
          ) : groups.length === 0 ? (
            <div className="bot-gc-empty">暂无多 Bot 群聊，点击上方按钮新建</div>
          ) : (
            groups.map((g) => {
              const active = g.id === activeGroupId
              return (
                <div
                  key={g.id}
                  className={`bot-gc-item ${active ? 'is-active' : ''}`}
                  role="button"
                  tabIndex={0}
                  aria-current={active ? 'page' : undefined}
                  onClick={() => {
                    setActiveGroupId(g.id)
                    setGroupListOpen(false)
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault()
                      setActiveGroupId(g.id)
                      setGroupListOpen(false)
                    }
                  }}
                >
                  <div className="bot-gc-item-top">
                    <span className="bot-gc-item-name">{g.name}</span>
                    <span className="bot-gc-item-time">{formatShortTime(g.updatedAt || g.createdAt)}</span>
                  </div>
                  <div className="bot-gc-item-meta">
                    <span className="bot-gc-count-pill">{g.memberBotIds.length} Bots</span>
                    <button
                      type="button"
                      className="bot-gc-item-del"
                      title={`删除群聊「${g.name}」`}
                      aria-label={`删除群聊 ${g.name}`}
                      onClick={(e) => {
                        e.stopPropagation()
                        setDeleteGroupError('')
                        setDeleteGroupTarget(g)
                      }}
                    >
                      <Trash2 size={12} />
                    </button>
                  </div>
                </div>
              )
            })
          )}
        </div>
      </aside>

      {/* 中间主聊天区 */}
      <section className="bot-gc-main">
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
                  className="bot-gc-members-toggle"
                  onClick={() => setMembersDrawerOpen((v) => !v)}
                >
                  <Users size={15} />
                  <span>群成员</span>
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
            ) : enrichedMessages.length === 0 ? (
              <div className="bot-gc-placeholder">
                输入 <span className="bot-mention-pill">@Bot</span> 显式点名协作，或直接发言由默认主 Bot 响应。
              </div>
            ) : (
              enrichedMessages.map((msg) => {
                const isOwner = msg.senderKind === 'owner'
                const linkedTitle =
                  msg.linkedItemTitle ||
                  (msg.linkedItemId ? linkedItemTitles[msg.linkedItemId] : '') ||
                  (msg.linkedItemId ? `#${msg.linkedItemId}` : '')
                return (
                  <article
                    key={msg.id}
                    className={`bot-gc-msg ${isOwner ? 'is-owner' : 'is-bot'}`}
                  >
                    <div className="bot-gc-msg-avatar" aria-hidden="true">
                      {avatarChar(msg.senderName, msg.senderId)}
                    </div>
                    <div className="bot-gc-msg-body">
                      <div className="bot-gc-msg-head">
                        <span className="bot-gc-msg-name">{msg.senderName || msg.senderId}</span>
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

                      <div className="bot-gc-msg-text">
                        {renderMessageContent(msg.content, activeGroup.members)}
                      </div>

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
                              onClick={() => onOpenItem?.(msg.linkedItemId!)}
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
                            <span>转为 Item 追踪</span>
                          </button>
                        )}
                      </div>
                    </div>
                  </article>
                )
              })
            )}
            <div ref={streamEndRef} />
          </div>
        </div>

        {/* 底部吸底输入区：流式输出期间始终保持可用 */}
        <div className="bot-gc-composer-wrap">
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
                  <span className="bot-gc-member-avatar">{avatarChar(m.name, m.id)}</span>
                  <span className="bot-mention-info">
                    <span className="bot-mention-name">{m.name}</span>
                    {m.description && <span className="bot-mention-desc">{m.description}</span>}
                  </span>
                </button>
              ))}
            </div>
          )}

          <div className="bot-gc-composer">
            <textarea
              ref={inputRef}
              className="bot-gc-input"
              rows={2}
              value={draft}
              disabled={!activeGroup}
              placeholder={
                inFlightCount > 0
                  ? 'Bot 正在生成中，可直接输入并发送插话纠偏…（输入 @ 点名）'
                  : '输入消息，输入 @ 点名特定 Bot（Enter 发送，Shift+Enter 换行）'
              }
              onChange={(e) => handleDraftChange(e.target.value, e.target.selectionStart ?? e.target.value.length)}
              onKeyDown={handleInputKeyDown}
            />
            <div className="bot-gc-composer-actions">
              {inFlightCount > 0 && (
                <button
                  type="button"
                  className="bot-btn-danger-outline"
                  onClick={handleStopGeneration}
                >
                  <Square size={12} />
                  <span>停止生成</span>
                </button>
              )}
              <button
                type="button"
                className="bot-btn-accent"
                disabled={!activeGroup || !draft.trim()}
                onClick={() => void handleSend()}
              >
                <Send size={14} />
                <span>发送</span>
              </button>
            </div>
          </div>
        </div>
      </section>

      {/* 右侧成员与职责栏 260px（窄屏收为抽屉） */}
      <aside className={`bot-gc-members ${membersDrawerOpen ? 'is-open' : ''}`} aria-label="群成员与职责">
        <div className="bot-gc-members-head">
          <span>群成员与职责</span>
          <div className="bot-gc-members-head-actions">
            {activeGroup && (
              <button type="button" className="bot-gc-add-member-btn" onClick={openEditModal}>
                <UserPlus size={13} />
                <span>+ 添加/移除</span>
              </button>
            )}
            <button
              type="button"
              className="bot-gc-drawer-close"
              onClick={() => setMembersDrawerOpen(false)}
              aria-label="关闭成员栏"
            >
              <X size={15} />
            </button>
          </div>
        </div>
        <div className="bot-gc-members-list">
          {!activeGroup ? (
            <div className="bot-gc-empty">未选择群聊</div>
          ) : (
            activeGroup.members.map((m) => {
              const busy = busyBotIds.includes(m.id)
              const isDefault = activeGroup.defaultBotId === m.id
              return (
                <div key={m.id} className="bot-gc-member-row">
                  <span className="bot-gc-member-avatar">{avatarChar(m.name, m.id)}</span>
                  <div className="bot-gc-member-info">
                    <div className="bot-gc-member-top">
                      <span className="bot-gc-member-name">{m.name}</span>
                      {isDefault && <span className="bot-gc-default-tag">主</span>}
                      <span
                        className={`bot-gc-status-dot ${busy ? 'is-busy' : ''}`}
                        title={busy ? '思考中' : '空闲'}
                      />
                    </div>
                    <div className="bot-gc-member-desc">{m.description || m.id}</div>
                  </div>
                </div>
              )
            })
          )}
        </div>
      </aside>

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
                        <span className="bot-gc-member-avatar">{avatarChar(ex.name, ex.id)}</span>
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

      {/* 删除群聊确认弹窗 */}
      {deleteGroupTarget && (
        <div
          className="bot-modal-backdrop"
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
    </div>
  )
}
