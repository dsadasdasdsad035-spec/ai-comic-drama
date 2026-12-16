import type { BotItem } from './botTaskTypes'
import type { BotArtifact } from './botP2Types'
import type { CreativeExpert } from '../creative/expertTypes'

export type BotProfile = CreativeExpert

export interface BotUpsertPayload {
  id?: string
  name: string
  description?: string
  soul?: string
  modelId?: string
  skillIds?: string[]
  mcpServerIds?: string[]
  toolIds?: string[]
  defaultKbId?: string
  iconUrl?: string
  imageDescription?: string
  canDelegateTo?: string[]
}

export interface SendBotGroupMessageResult {
  ok: boolean
  groupId: string
  message: BotGroupMessage
  replies: BotGroupMessage[]
  relayWarning?: string
  relayWarnings?: string[]
}

export interface BotGroupRelayWarningEvent {
  groupId: string
  messageId?: number
  fromBotId?: string
  targetBotId?: string
  depth?: number
  relayWarning: string
}

export interface BotGroupMember {
  id: string
  name: string
  description?: string
  iconUrl?: string
}

export interface BotGroup {
  id: string
  name: string
  memberBotIds: string[]
  defaultBotId: string
  sessionId: string
  createdAt?: string
  updatedAt?: string
  members: BotGroupMember[]
}

export interface BotGroupMessage {
  id: number
  groupId: string
  senderKind: 'owner' | 'bot' | 'system' | string
  senderId: string
  senderName: string
  content: string
  mentions: string[]
  relayDepth: number
  linkedItemId?: number | null
  artifactId?: string
  createdAt: string
  /** 前端展示态：若本条消息触发了深度/循环拦截提示 */
  relayWarning?: string
  /** 前端展示态：关联的 Item 标题缓存 */
  linkedItemTitle?: string
  /** 前端展示态：接力来源 Bot 名称 */
  relayFromName?: string
}

export type BotTriggerKind = 'cron' | 'webhook' | 'wait'

export interface BotTrigger {
  id: string
  botId: string
  itemId: number | null
  name: string
  kind: BotTriggerKind
  schedule: string
  timezone: string
  eventFilter: string
  deadlineAt: string
  once: boolean
  webhookSecret: string
  prompt: string
  enabled: boolean
  lastRunAt: string
  lastStatus: string
  lastSummary: string
  nextRunAt: string
}

export interface BotTriggerRun {
  id: number
  triggerId: string
  status: string
  reason: string
  summary: string
  startedAt: string
  finishedAt: string
  createdAt?: string
}

export interface BotMemoryOverview {
  ok: boolean
  botId: string
  core: string
  coreBytes: number
  maxCoreBytes: number
  topics: string[]
  journals: string[]
}

export interface BotMemorySearchHit {
  layer: 'core' | 'topic' | 'journal'
  file: string
  topic: string
  lineNo: number
  text: string
}

export interface PromoteGroupMessageResult {
  ok: boolean
  item?: BotItem
  message?: BotGroupMessage
  error?: string
}

export interface SaveGroupMessageToArtifactResult {
  ok: boolean
  artifact?: BotArtifact
  message?: BotGroupMessage
  artifactId?: string
  error?: string
}
