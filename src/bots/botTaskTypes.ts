import type { GroupToolCallRecord } from './botP1Types'

export type BotItemStatus = 'planned' | 'in_progress' | 'needs_you' | 'waiting' | 'done' | 'cancelled'

export type BotJobStatus = 'queued' | 'pending' | 'running' | 'needs_input' | 'done' | 'completed' | 'failed' | 'cancelled' | 'blocked'

export type BotDelegationStatus = 'pending' | 'answered' | 'cancelled'

export type BotItemLinkKind = 'dispatch' | 'artifact' | 'file' | 'url' | 'automation'

export interface BotItemLink {
  kind: BotItemLinkKind
  label: string
  target: string
  status?: string
}

export interface BotItemCommentAttachment {
  id?: string
  name: string
  url: string
  mimeType?: string
  size?: number
  kind?: 'image' | 'file'
}

export interface BotItem {
  id: number
  title: string
  description: string
  doneMeans: string
  ownerBotId: string
  sessionId: string
  status: BotItemStatus
  waitingNote: string
  version: number
  createdAt: string
  updatedAt: string
  sourceGroupId?: string | null
  sourceSessionId?: string | null
  hasUnread?: boolean
  seenAt?: string | null
  links?: BotItemLink[]
}

export interface BotItemListParams {
  status?: BotItemStatus | 'all' | string
  sessionId?: string
  groupId?: string
  botId?: string
  keyword?: string
  cursor?: string | null
  limit?: number
  offset?: number
}

export interface BotItemListPage {
  items: BotItem[]
  nextCursor: string | null
  total: number
}

export interface OpenWorkConflictDetail {
  error: string
  message: string
  openJobs: number
  openDelegations: number
  openJobIds?: string[]
  openDelegationIds?: string[]
}

export interface BotAskItem {
  taskId?: string
  question: string
  options?: string[]
  recommendedIndex?: number | null
  answer?: string
}

export interface BotItemComment {
  id: number
  itemId: number
  authorKind: 'owner' | 'bot' | 'system'
  authorId: string
  body: string
  asks: BotAskItem[]
  attachments?: BotItemCommentAttachment[]
  createdAt: string
}

export interface BotToolCallRecord {
  name: string
  argsSummary?: string
  status?: 'ok' | 'error' | 'running'
  durationMs?: number
}

export interface BotJobResult {
  summary?: string
  output?: string
  text?: string
  toolCalls?: BotToolCallRecord[]
  nodes?: BotDagNodeSpec[]
  blockedReason?: string
  intercepted?: boolean
  [key: string]: unknown
}

export interface BotDagNodeSpec {
  id: string
  botId: string
  task: string
  dependsOn?: string[]
  status?: BotJobStatus
  summary?: string
  output?: string
  error?: string
  startedAt?: string
  finishedAt?: string
  durationMs?: number
  toolCalls?: BotToolCallRecord[]
  intercepted?: boolean
  interceptReason?: string
}

export interface BotJob {
  jobId: string
  itemId: number | null
  parentJobId: string
  sessionId: string
  kind: 'single' | 'dag' | 'dag_node'
  botId: string
  task: string
  status: BotJobStatus
  dagSpec: { nodes?: BotDagNodeSpec[]; dependsOn?: string[]; nodeId?: string; [key: string]: unknown } | null
  result: BotJobResult | null
  summary: string
  error: string
  workspacePath: string
  startedAt: string
  finishedAt: string
  updatedAt: string
}

export interface BotJobDetail {
  id?: string
  jobId: string
  botId?: string
  botName?: string
  botAvatar?: string
  groupId?: string | null
  sessionId?: string
  itemId?: number | null
  parentJobId?: string
  kind?: 'single' | 'dag' | 'dag_node' | string
  status: BotJobStatus | string
  prompt?: string
  task?: string
  spec?: string
  result?: BotJobResult | string | null
  summary?: string
  error?: string | null
  startedAt?: string
  finishedAt?: string
  updatedAt?: string
  durationMs?: number
  streamText?: string
  reasoning?: string
  toolCalls?: GroupToolCallRecord[]
  [key: string]: unknown
}

export interface BotDelegation {
  taskId: string
  jobId: string
  itemId: number | null
  botId: string
  task: string
  context: string
  messages: unknown[]
  question: string
  options: string[]
  recommendedIdx: number | null
  depth: number
  callChain: string[]
  status: BotDelegationStatus
  answer: string
  createdAt: string
  answeredAt: string
}

export interface BotItemDetail {
  item: BotItem
  comments: BotItemComment[]
  jobs: BotJob[]
  delegations: BotDelegation[]
}

export interface BotEventFrame {
  seq: number
  eventType: string
  itemId: number | null
  jobId: string
  sessionId: string
  timestamp: string
  payload: Record<string, unknown>
}

export type SseConnectionState = 'connected' | 'reconnecting' | 'disconnected'
