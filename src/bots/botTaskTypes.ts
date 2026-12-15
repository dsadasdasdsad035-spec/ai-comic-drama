export type BotItemStatus = 'in_progress' | 'needs_you' | 'waiting' | 'done' | 'cancelled'

export type BotJobStatus = 'queued' | 'pending' | 'running' | 'needs_input' | 'done' | 'completed' | 'failed' | 'cancelled' | 'blocked'

export type BotDelegationStatus = 'pending' | 'answered' | 'cancelled'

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
  attachments: unknown[]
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
