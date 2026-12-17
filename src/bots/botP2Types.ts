/**
 * P2 前端独立模块类型定义：
 * - 通用 Artifact（HTML / Markdown / 表格 / 图表 / JSON / 文本）
 * - 外部连接器（GitHub / 飞书 / Slack 等）
 * - 主动巡检（Look-around 配置与建议）
 */

// ============================================================================
// 1. Artifact 通用交付物
// ============================================================================

export type BotArtifactKind =
  | 'html'
  | 'markdown'
  | 'json_table'
  | 'table'
  | 'csv'
  | 'chart'
  | 'json'
  | 'text'
  | 'image'
  | 'video'
  | 'audio'
  | 'pdf'
  | 'file'
  | (string & {})

export interface BotArtifactVersion {
  version: number
  content: string
  updatedAt: string
  sizeBytes?: number
  note?: string
}

export interface BotArtifact {
  id: string
  title: string
  kind: BotArtifactKind
  type?: string
  filePath?: string
  filename?: string
  mimeType?: string
  content: string
  summary?: string
  metadata?: Record<string, unknown>
  version?: number
  versions?: BotArtifactVersion[]
  sizeBytes?: number
  itemId?: number | null
  sessionId?: string
  groupId?: string
  createdBy?: string
  botId?: string
  sourceLabel?: string
  createdAt?: string
  updatedAt?: string
}

export interface BotArtifactPreview {
  id: string
  title: string
  kind: BotArtifactKind
  type?: string
  filePath?: string
  filename?: string
  mimeType: string
  content: string
  sizeBytes: number
  summary?: string
  parsed?: unknown
  sandbox?: string
  updatedAt?: string
  version?: number
}

export interface CreateBotArtifactPayload {
  title: string
  kind: BotArtifactKind
  content: string | Record<string, unknown> | unknown[]
  mimeType?: string
  summary?: string
  metadata?: Record<string, unknown>
  itemId?: number | null
  sessionId?: string
  groupId?: string
  createdBy?: string
  botId?: string
}

export interface UpdateBotArtifactPayload {
  title?: string
  kind?: BotArtifactKind
  content?: string | Record<string, unknown> | unknown[]
  mimeType?: string
  summary?: string
  metadata?: Record<string, unknown>
  itemId?: number | null
  sessionId?: string
  groupId?: string
}

// ============================================================================
// 2. Connectors 外部连接器
// ============================================================================

export type ConnectorProviderId = 'github' | 'feishu' | 'slack' | (string & {})

export type ConnectorAuthMode = 'token' | 'oauth'

export type ConnectorStatus = 'connected' | 'configured' | 'unconfigured' | 'disabled' | 'disconnected' | 'error'

export type FeishuWsStatus = 'connected' | 'connecting' | 'disconnected' | 'error'

export interface ConnectorProviderInfo {
  id: ConnectorProviderId
  displayName: string
  name?: string
  description?: string
  capabilities?: string[]
  supportedAuthModes?: ConnectorAuthMode[]
  authModes?: ConnectorAuthMode[]
}

export interface BotConnector {
  id: string
  provider: ConnectorProviderId
  name: string
  authMode: ConnectorAuthMode
  enabled: boolean
  status?: ConnectorStatus
  workspace?: string
  account?: string
  capabilities?: string[]
  config?: Record<string, unknown>
  hasCredentials?: boolean
  credentialsMasked?: Record<string, string>
  oauthConnected?: boolean
  authorizedUserName?: string
  authorizedOpenId?: string
  tokenExpiresAt?: string
  wsStatus?: FeishuWsStatus
  wsLastError?: string | null
  targetGroupId?: string | null
  wsReceivedCount?: number
  lastTestedAt?: string
  lastError?: string
  lastTestAt?: string
  lastTestOk?: boolean | null
  lastTestMessage?: string
  lastTestLatencyMs?: number
  createdAt?: string
  updatedAt?: string
}

export interface FeishuWsReconnectResult {
  ok: boolean
  wsStatus?: FeishuWsStatus
  wsLastError?: string | null
  wsReceivedCount?: number
  message?: string
  error?: string
  connector?: BotConnector
}

export interface BotConnectorOAuthUrlResponse {
  oauthUrl: string
  redirectUri: string
  state: string
  appId?: string
  hasCredentials: boolean
}

export interface UpsertConnectorPayload {
  id?: string
  provider: ConnectorProviderId
  name?: string
  authMode: ConnectorAuthMode
  enabled?: boolean
  targetGroupId?: string | null
  config?: Record<string, unknown>
  credentials?: Record<string, string>
}

export interface ConnectorTestResult {
  ok: boolean
  statusCode?: number
  latencyMs?: number
  message?: string
  error?: string
  detail?: Record<string, unknown> | null
  connector?: BotConnector
  account?: string
  workspace?: string
}

// ============================================================================
// 3. Look-around 主动巡检
// ============================================================================

export type LookAroundSuggestionSource =
  | 'item'
  | 'job'
  | 'connector_event'
  | 'failed_job'
  | 'stale_item'
  | 'external_event'
  | (string & {})

export type LookAroundSuggestionSeverity = 'high' | 'warn' | 'info' | 'medium' | 'low'

export type LookAroundSuggestionStatus = 'pending' | 'accepted' | 'dismissed'

export interface LookAroundConfig {
  enabled: boolean
  intervalMinutes: number
  staleItemMinutes?: number
  defaultOwnerBotId?: string
  lastRunAt: string
  lastSummary?: string
}

export interface LookAroundSuggestion {
  id: string
  source: LookAroundSuggestionSource
  severity: LookAroundSuggestionSeverity
  status: LookAroundSuggestionStatus
  title: string
  description?: string
  summary?: string
  recommendedAction?: string
  ownerBotId?: string
  relatedItemId?: number | null
  relatedJobId?: string
  relatedEventSeq?: number | null
  relatedConnectorId?: string
  payload?: Record<string, unknown>
  acceptedItemId?: number | null
  fingerprint?: string
  createdAt: string
  updatedAt?: string
}

export interface LookAroundRunResult {
  ok: boolean
  runAt?: string
  scannedAt?: string
  createdCount?: number
  suggestions?: LookAroundSuggestion[]
  summary?: string
  message?: string
}

export interface AcceptSuggestionResult {
  ok: boolean
  suggestion?: LookAroundSuggestion
  item?: {
    id: number
    title: string
    status?: string
  }
  itemId?: number
  message?: string
}
