import { useEffect, useMemo, useRef } from 'react'
import type { BotGroup, BotGroupMessage, GroupToolCallRecord } from './botP1Types'
import {
  refreshBotTaskData,
  subscribeBotEventFrames,
  useBotTaskStore,
} from './botTaskApi'
import type { BotDelegation, BotItem, BotJob } from './botTaskTypes'

export type GroupBotActivityKind = 'streaming' | 'background' | 'needs_you' | 'paused' | 'idle'
export type BotActivityKind = GroupBotActivityKind

export interface GroupBotActivity {
  botId: string
  kind: GroupBotActivityKind
  label: string
  detail: string
  activeItemId?: number
  streamingTurnKey?: string
}

export interface StreamingDraftSnapshot {
  key: string
  botId: string
  content: string
  reasoning: string
  toolCalls: GroupToolCallRecord[]
}

export interface GroupActiveItemEntry {
  item: BotItem
  ownerBotName: string
  pendingDelegationCount: number
  runningJobCount: number
}

export interface UseGroupBotActivityResult {
  activityByBotId: Record<string, GroupBotActivity>
  groupItems: GroupActiveItemEntry[]
  workingCount: number
  needsYouCount: number
  streamingByJobId: Record<string, string>
  loading: boolean
}

const ACTIVE_ITEM_STATUSES = new Set<BotItem['status']>(['planned', 'in_progress', 'needs_you', 'waiting'])
const ACTIVE_JOB_STATUSES = new Set(['running', 'queued', 'pending', 'needs_input'])

function itemPriority(status: BotItem['status']): number {
  if (status === 'needs_you') return 0
  if (status === 'in_progress') return 1
  if (status === 'waiting') return 2
  if (status === 'planned') return 3
  return 4
}

function truncateText(text: string, maxLen = 28): string {
  const clean = text.replace(/\s+/g, ' ').trim()
  if (clean.length <= maxLen) return clean
  return `${clean.slice(0, maxLen)}…`
}

export function useGroupBotActivity(
  group: BotGroup | null,
  messages: BotGroupMessage[],
  streamingDrafts: StreamingDraftSnapshot[],
  busyBotIds: string[],
  pausedBotIds?: string[],
): UseGroupBotActivityResult {
  const store = useBotTaskStore()
  const refreshTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  // 切换群聊时触发一次任务数据刷新
  useEffect(() => {
    if (!group?.id) return
    void refreshBotTaskData()
  }, [group?.id])

  // 订阅 SSE 事件（item.* / job.* / delegation.*），防抖刷新
  useEffect(() => {
    if (!group?.id) return
    const scheduleRefresh = () => {
      if (refreshTimerRef.current) return
      refreshTimerRef.current = setTimeout(() => {
        refreshTimerRef.current = null
        void refreshBotTaskData()
      }, 240)
    }

    const unsubscribe = subscribeBotEventFrames((frame) => {
      const type = frame.eventType || ''
      if (
        type === 'item.created' ||
        type === 'item.updated' ||
        type === 'item.deleted' ||
        type === 'item.needs_you' ||
        type.startsWith('delegation.') ||
        (type.startsWith('job.') && type !== 'job.step.delta')
      ) {
        scheduleRefresh()
      }
    })

    return () => {
      unsubscribe()
      if (refreshTimerRef.current) {
        clearTimeout(refreshTimerRef.current)
        refreshTimerRef.current = null
      }
    }
  }, [group?.id])

  const { activityByBotId, groupItems, workingCount, needsYouCount } = useMemo(() => {
    if (!group) {
      return {
        activityByBotId: {} as Record<string, GroupBotActivity>,
        groupItems: [] as GroupActiveItemEntry[],
        workingCount: 0,
        needsYouCount: 0,
      }
    }

    const memberIds = new Set(group.members.map((m) => m.id))
    const memberNameById = new Map<string, string>(
      group.members.map((m) => [m.id, m.name || m.id]),
    )
    const linkedMessageItemIds = new Set<number>()
    for (const msg of messages) {
      if (typeof msg.linkedItemId === 'number' && msg.linkedItemId > 0) {
        linkedMessageItemIds.add(msg.linkedItemId)
      }
    }

    const itemById = new Map<number, BotItem>(store.items.map((it) => [it.id, it]))
    const activeItems = store.items.filter((it) => ACTIVE_ITEM_STATUSES.has(it.status))
    const activeJobs = store.jobs.filter((j) => ACTIVE_JOB_STATUSES.has(j.status))
    const pendingDelegations = store.delegations.filter((d) => d.status === 'pending')

    // 建立 item -> 活跃 jobs / pending delegations 的索引
    const runningJobsByItemId = new Map<number, BotJob[]>()
    const pendingDelegationsByItemId = new Map<number, BotDelegation[]>()
    const memberRelatedItemIds = new Set<number>()

    for (const job of activeJobs) {
      if (job.itemId != null) {
        const list = runningJobsByItemId.get(job.itemId) || []
        list.push(job)
        runningJobsByItemId.set(job.itemId, list)
        if (memberIds.has(job.botId)) {
          memberRelatedItemIds.add(job.itemId)
        }
      }
    }

    for (const del of pendingDelegations) {
      if (del.itemId != null) {
        const list = pendingDelegationsByItemId.get(del.itemId) || []
        list.push(del)
        pendingDelegationsByItemId.set(del.itemId, list)
        if (memberIds.has(del.botId)) {
          memberRelatedItemIds.add(del.itemId)
        }
      }
    }

    // 聚合本群活跃 Items
    const filteredGroupItems: GroupActiveItemEntry[] = activeItems
      .filter(
        (it) =>
          memberIds.has(it.ownerBotId) ||
          linkedMessageItemIds.has(it.id) ||
          memberRelatedItemIds.has(it.id),
      )
      .sort((a, b) => {
        const pa = itemPriority(a.status)
        const pb = itemPriority(b.status)
        if (pa !== pb) return pa - pb
        return Date.parse(b.updatedAt || b.createdAt || '') - Date.parse(a.updatedAt || a.createdAt || '')
      })
      .map((item) => ({
        item,
        ownerBotName: memberNameById.get(item.ownerBotId) || item.ownerBotId || '未分配',
        pendingDelegationCount: (pendingDelegationsByItemId.get(item.id) || []).length,
        runningJobCount: (runningJobsByItemId.get(item.id) || []).length,
      }))

    let needsYouCnt = 0
    let workingCnt = 0
    for (const entry of filteredGroupItems) {
      if (entry.item.status === 'needs_you' || entry.pendingDelegationCount > 0) {
        needsYouCnt += 1
      } else if (entry.item.status === 'in_progress' || entry.item.status === 'waiting') {
        workingCnt += 1
      }
    }

    // 按群成员 botId 聚合实时状态
    // 优先级：needs_you > streaming > paused > background > idle
    const pausedSet = new Set(pausedBotIds ?? group.pausedBotIds ?? [])
    const byBot: Record<string, GroupBotActivity> = {}
    for (const member of group.members) {
      const botId = member.id

      // 1. needs_you：待我决策
      const botPendingDel = pendingDelegations.find((d) => d.botId === botId)
      const botNeedsInputJob = activeJobs.find(
        (j) => j.botId === botId && j.status === 'needs_input',
      )
      const botNeedsYouItem = activeItems.find(
        (it) => it.ownerBotId === botId && it.status === 'needs_you',
      )

      if (botPendingDel || botNeedsInputJob || botNeedsYouItem) {
        const linkedItemId =
          botPendingDel?.itemId ??
          botNeedsInputJob?.itemId ??
          botNeedsYouItem?.id ??
          undefined
        const linkedItem = linkedItemId != null ? itemById.get(linkedItemId) : undefined
        const title =
          linkedItem?.title ||
          botPendingDel?.question ||
          botNeedsInputJob?.task ||
          botNeedsYouItem?.title ||
          '需要你的确认'
        byBot[botId] = {
          botId,
          kind: 'needs_you',
          label: '待我决策',
          detail: `待我决策: ${truncateText(title)}`,
          activeItemId: linkedItemId,
        }
        continue
      }

      // 2. streaming：群聊发言 / 调用工具中
      const draft = streamingDrafts.find((d) => d.botId === botId)
      const isBusyInChat = busyBotIds.includes(botId)
      if (draft || isBusyInChat) {
        const runningTool = draft?.toolCalls.find((tc) => tc.status === 'running')
        const lastTool =
          runningTool ||
          (draft && draft.toolCalls.length > 0
            ? draft.toolCalls[draft.toolCalls.length - 1]
            : undefined)

        if (runningTool || (lastTool && !draft?.content)) {
          const toolName = (runningTool || lastTool)!.name || 'tool'
          byBot[botId] = {
            botId,
            kind: 'streaming',
            label: '调用工具中',
            detail: `调用工具: ${truncateText(toolName, 24)}`,
            streamingTurnKey: draft?.key,
          }
        } else {
          byBot[botId] = {
            botId,
            kind: 'streaming',
            label: draft?.content ? '群聊发言中' : '群聊思考中',
            detail: draft?.content ? '群聊回复生成中' : '群聊思考中',
            streamingTurnKey: draft?.key,
          }
        }
        continue
      }

      // 3. paused：已暂停（未处于 needs_you / streaming 时）
      if (pausedSet.has(botId)) {
        byBot[botId] = {
          botId,
          kind: 'paused',
          label: '已暂停',
          detail: '已暂停',
        }
        continue
      }

      // 4. background：后台任务中
      const botActiveJob = activeJobs.find(
        (j) =>
          j.botId === botId &&
          (j.status === 'running' || j.status === 'queued' || j.status === 'pending'),
      )
      const botActiveItem = activeItems.find(
        (it) =>
          it.ownerBotId === botId &&
          (it.status === 'in_progress' || it.status === 'waiting'),
      )

      if (botActiveJob || botActiveItem) {
        const linkedItemId = botActiveJob?.itemId ?? botActiveItem?.id ?? undefined
        const linkedItem = linkedItemId != null ? itemById.get(linkedItemId) : undefined
        const title =
          linkedItem?.title ||
          botActiveJob?.task ||
          botActiveItem?.title ||
          '后台执行中'
        byBot[botId] = {
          botId,
          kind: 'background',
          label: '后台任务中',
          detail: `后台任务中: ${truncateText(title)}`,
          activeItemId: linkedItemId,
        }
        continue
      }

      // 4. idle：空闲
      byBot[botId] = {
        botId,
        kind: 'idle',
        label: '空闲',
        detail: '空闲',
      }
    }

    return {
      activityByBotId: byBot,
      groupItems: filteredGroupItems,
      workingCount: workingCnt,
      needsYouCount: needsYouCnt,
    }
  }, [group, messages, streamingDrafts, busyBotIds, pausedBotIds, store.items, store.jobs, store.delegations])

  return {
    activityByBotId,
    groupItems,
    workingCount,
    needsYouCount,
    streamingByJobId: store.streamingByJobId,
    loading: store.loading,
  }
}
