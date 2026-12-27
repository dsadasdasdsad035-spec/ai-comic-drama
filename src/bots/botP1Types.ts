import type { BotItem } from './botTaskTypes'
import type { BotArtifact } from './botP2Types'
import type { CreativeExpert } from '../creative/expertTypes'

export type BotWorkspaceMode = 'inherit' | 'sandbox_dir' | 'git_worktree'

export interface BotProviderOption {
  id: string
  label: string
  kind?: string
  caps?: string[]
  isAvailable?: boolean
}

export interface BotModelPricingInfo {
  label: string
  unitPriceCredits?: number
  unit?: string
  billingMode?: string
}

export interface BotModelOption {
  id: string
  value?: string
  label: string
  model?: string
  provider?: string
  providerId?: string
  providerLabel?: string
  providerKind?: string
  caps?: string[]
  isAvailable?: boolean
  isDefault?: boolean
  pricing?: BotModelPricingInfo
  pricingByCap?: Record<string, BotModelPricingInfo>
}

export interface BotToolOption {
  id: string
  name: string
  description?: string
  category?: string
}

export interface BotSkillOption {
  id: string
  name: string
  description?: string
}

export interface BotMcpServerOption {
  id: string
  name: string
  transport?: string
  status?: string
}

export interface BotKnowledgeBaseOption {
  id: string
  name: string
  docCount?: number
}

export interface BotWorkspaceModeOption {
  id: BotWorkspaceMode
  label: string
}

export interface BotOptionsResponse {
  models: BotModelOption[]
  providers?: BotProviderOption[]
  skills: BotSkillOption[]
  mcpServers: BotMcpServerOption[]
  knowledgeBases: BotKnowledgeBaseOption[]
  workspaceModes: BotWorkspaceModeOption[]
  tools?: BotToolOption[]
}

export type BotProfile = CreativeExpert & {
  memoryEnabled?: boolean
  knowledgeBaseIds?: string[]
  workspaceMode?: BotWorkspaceMode
  toolIds?: string[]
  /** 预置专家卡通形象 ID（10 套之一） */
  avatarId?: string
  /** 兼容别名：部分后端/旧数据可能复用 avatar 字段 */
  avatar?: string
  /** 自定义头像地址 */
  avatarUrl?: string
}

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
  knowledgeBaseIds?: string[]
  memoryEnabled?: boolean
  workspaceMode?: BotWorkspaceMode
  initialMemory?: string
  iconUrl?: string
  avatarId?: string
  avatar?: string
  avatarUrl?: string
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
  avatarId?: string
  avatar?: string
  avatarUrl?: string
}

export interface BotGroup {
  id: string
  name: string
  memberBotIds: string[]
  pausedBotIds?: string[]
  defaultBotId: string
  sessionId: string
  createdAt?: string
  updatedAt?: string
  members: BotGroupMember[]
}

export interface GroupMessageAttachment {
  id: string
  filename: string
  mimeType?: string
  sizeBytes?: number
  url: string
  textPreview?: string
}

export interface GroupToolSubCallRecord {
  id?: string
  callId?: string
  toolCallId?: string
  name?: string
  toolName?: string
  args?: unknown
  input?: unknown
  arguments?: unknown
  result?: unknown
  output?: unknown
  ok?: boolean
  status?: 'running' | 'success' | 'error' | string
  durationMs?: number
  error?: string
}

export interface GroupToolCallRecord {
  id?: string
  callId?: string
  toolCallId?: string
  name?: string
  toolName?: string
  description?: string
  status: 'running' | 'success' | 'error'
  args?: unknown
  input?: unknown
  arguments?: unknown
  result?: unknown
  output?: unknown
  error?: string
  durationMs?: number
  startedAt?: string
  finishedAt?: string
  subCalls?: GroupToolSubCallRecord[]
}

export interface BotGroupDispatchTarget {
  botId: string
  botName?: string
  sessionId?: string
}

export interface BotGroupMessageMetadata {
  reasoning?: string
  toolCalls?: GroupToolCallRecord[]
  attachments?: GroupMessageAttachment[]
  turnId?: string
  eventKind?: 'dispatch' | 'followup' | string
  fromBotId?: string
  fromBotName?: string
  targets?: BotGroupDispatchTarget[]
  botId?: string
  botName?: string
  sessionId?: string
  failed?: boolean
  [key: string]: unknown
}

export interface BotGroupReplyPreview {
  id: number | string
  senderName?: string
  snippet?: string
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
  replyToMessageId?: number | string | null
  replyToPreview?: BotGroupReplyPreview | null
  createdAt: string
  metadata?: BotGroupMessageMetadata
  /** 前端展示态：若本条消息触发了深度/循环拦截提示 */
  relayWarning?: string
  /** 前端展示态：关联的 Item 标题缓存 */
  linkedItemTitle?: string
  /** 前端展示态：接力来源 Bot 名称 */
  relayFromName?: string
}

export interface RetryGroupMessageResult {
  ok: boolean
  groupId?: string
  message?: BotGroupMessage
  error?: string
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

// ============================================================================
// Bot 专属会话与 1v1 私聊（Home Chat + Sessions）
// ============================================================================

export type BotSessionKind = 'home' | 'group' | 'delegation' | string

export interface BotSessionSummary {
  sessionId: string
  kind: BotSessionKind
  title: string
  lastAsk?: string
  lastReply?: string
  messageCount: number
  updatedAt: string
  active?: boolean
}

export interface BotSessionMessage {
  id: string | number
  role: 'user' | 'assistant' | 'system' | string
  content: string
  createdAt: string
  senderName?: string
  senderId?: string
  senderKind?: string
  reasoning?: string
  toolCalls?: GroupToolCallRecord[]
  attachments?: GroupMessageAttachment[]
  metadata?: BotGroupMessageMetadata
}

export interface SendBotHomeMessageResult {
  ok: boolean
  sessionId?: string
  message?: BotSessionMessage
  reply?: BotSessionMessage
  userMessage?: BotSessionMessage
  assistantMessage?: BotSessionMessage
  raw?: Record<string, unknown>
}

export interface ResetBotHomeChatResult {
  ok: boolean
  sessionId?: string
  session?: BotSessionSummary
  raw?: Record<string, unknown>
}
