/**
 * P2 前端独立 API 封装：
 * - /api/bots/artifacts
 * - /api/bots/connectors
 * - /api/bots/look-around
 */
import type {
  AcceptSuggestionResult,
  BotArtifact,
  BotArtifactPreview,
  BotConnector,
  BotConnectorOAuthUrlResponse,
  ConnectorProviderInfo,
  ConnectorTestResult,
  CreateBotArtifactPayload,
  FeishuWsReconnectResult,
  FeishuWsStatus,
  LookAroundConfig,
  LookAroundRunResult,
  LookAroundSuggestion,
  UpdateBotArtifactPayload,
  UpsertConnectorPayload,
} from './botP2Types'

async function readJson(res: Response): Promise<Record<string, unknown>> {
  const j = (await res.json().catch(() => ({}))) as Record<string, unknown>
  if (!res.ok || j.ok === false) {
    throw new Error(String(j.message || j.error || `HTTP ${res.status}`))
  }
  return j
}

// ============================================================================
// 1. Artifacts 通用交付物
// ============================================================================

export async function listBotArtifactsApi(filter?: {
  kind?: string
  itemId?: number | null
  sessionId?: string
  groupId?: string
  includeContent?: boolean
  limit?: number
  offset?: number
}): Promise<BotArtifact[]> {
  const qs = new URLSearchParams()
  if (filter?.kind) qs.set('kind', filter.kind)
  if (filter?.itemId != null) qs.set('itemId', String(filter.itemId))
  if (filter?.sessionId) qs.set('sessionId', filter.sessionId)
  if (filter?.groupId) qs.set('groupId', filter.groupId)
  if (filter?.includeContent) qs.set('includeContent', '1')
  if (filter?.limit != null) qs.set('limit', String(filter.limit))
  if (filter?.offset != null) qs.set('offset', String(filter.offset))
  const suffix = qs.toString() ? `?${qs.toString()}` : ''
  const j = await readJson(await fetch(`/api/bots/artifacts${suffix}`))
  return Array.isArray(j.artifacts) ? (j.artifacts as BotArtifact[]) : []
}

export async function getBotArtifactApi(id: string): Promise<BotArtifact> {
  const j = await readJson(await fetch(`/api/bots/artifacts/${encodeURIComponent(id)}`))
  return j.artifact as BotArtifact
}

export async function createBotArtifactApi(payload: CreateBotArtifactPayload): Promise<BotArtifact> {
  const { botId, createdBy, ...rest } = payload
  const j = await readJson(
    await fetch('/api/bots/artifacts', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ...rest,
        createdBy: createdBy ?? botId,
      }),
    }),
  )
  return j.artifact as BotArtifact
}

export async function updateBotArtifactApi(id: string, payload: UpdateBotArtifactPayload): Promise<BotArtifact> {
  const j = await readJson(
    await fetch(`/api/bots/artifacts/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    }),
  )
  return j.artifact as BotArtifact
}

export async function deleteBotArtifactApi(id: string): Promise<void> {
  await readJson(
    await fetch(`/api/bots/artifacts/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),
  )
}

export async function clearBotArtifactsApi(): Promise<{ cleared: number }> {
  const j = await readJson(
    await fetch('/api/bots/artifacts', {
      method: 'DELETE',
    }),
  )
  return {
    cleared: typeof j.cleared === 'number' ? j.cleared : 0,
  }
}

export async function getBotArtifactPreviewApi(id: string): Promise<BotArtifactPreview> {
  const j = await readJson(await fetch(`/api/bots/artifacts/${encodeURIComponent(id)}/preview`))
  return j.preview as BotArtifactPreview
}

export function getBotArtifactRawUrl(id: string): string {
  return `/api/bots/artifacts/${encodeURIComponent(id)}/raw`
}

export async function openBotArtifactFolderApi(
  id?: string,
): Promise<{ ok: boolean; path?: string; message?: string }> {
  const url = id
    ? `/api/bots/artifacts/${encodeURIComponent(id)}/open-folder`
    : '/api/bots/artifacts/open-folder'
  const j = await readJson(
    await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
    }),
  )
  return {
    ok: true,
    path: typeof j.path === 'string' ? j.path : undefined,
    message: typeof j.message === 'string' ? j.message : undefined,
  }
}

export async function openBotArtifactFileApi(
  id: string,
): Promise<{ ok: boolean; path?: string; message?: string }> {
  const j = await readJson(
    await fetch(`/api/bots/artifacts/${encodeURIComponent(id)}/open-file`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
    }),
  )
  return {
    ok: true,
    path: typeof j.path === 'string' ? j.path : undefined,
    message: typeof j.message === 'string' ? j.message : undefined,
  }
}

// ============================================================================
// 2. Connectors 外部连接器
// ============================================================================

export async function listConnectorProvidersApi(): Promise<ConnectorProviderInfo[]> {
  const j = await readJson(await fetch('/api/bots/connectors/providers'))
  return Array.isArray(j.providers) ? (j.providers as ConnectorProviderInfo[]) : []
}

export async function listBotConnectorsApi(filter?: {
  provider?: string
  enabled?: boolean
}): Promise<BotConnector[]> {
  const qs = new URLSearchParams()
  if (filter?.provider) qs.set('provider', filter.provider)
  if (filter?.enabled !== undefined) qs.set('enabled', filter.enabled ? '1' : '0')
  const suffix = qs.toString() ? `?${qs.toString()}` : ''
  const j = await readJson(await fetch(`/api/bots/connectors${suffix}`))
  return Array.isArray(j.connectors) ? (j.connectors as BotConnector[]) : []
}

export async function getBotConnectorApi(id: string): Promise<BotConnector> {
  const j = await readJson(await fetch(`/api/bots/connectors/${encodeURIComponent(id)}`))
  return j.connector as BotConnector
}

export async function upsertBotConnectorApi(payload: UpsertConnectorPayload): Promise<BotConnector> {
  const j = await readJson(
    await fetch('/api/bots/connectors', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    }),
  )
  return j.connector as BotConnector
}

export async function deleteBotConnectorApi(id: string): Promise<void> {
  await readJson(
    await fetch(`/api/bots/connectors/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),
  )
}

export async function testBotConnectorApi(id: string): Promise<ConnectorTestResult> {
  const started = performance.now()
  const res = await fetch(`/api/bots/connectors/${encodeURIComponent(id)}/test`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
  })
  const elapsed = Math.max(1, Math.round(performance.now() - started))
  const j = (await res.json().catch(() => ({}))) as Record<string, unknown>
  const ok = res.ok && j.ok !== false
  const detail = j.detail && typeof j.detail === 'object' ? (j.detail as Record<string, unknown>) : null
  return {
    ok,
    statusCode: res.status,
    latencyMs: typeof j.latencyMs === 'number' ? j.latencyMs : elapsed,
    message: typeof j.message === 'string' ? j.message : undefined,
    error: !ok ? String(j.error || j.message || `HTTP ${res.status}`) : undefined,
    detail,
    connector: j.connector && typeof j.connector === 'object' ? (j.connector as BotConnector) : undefined,
    account: typeof j.account === 'string' ? j.account : typeof detail?.login === 'string' ? detail.login : undefined,
    workspace: typeof j.workspace === 'string' ? j.workspace : undefined,
  }
}

export async function getConnectorOAuthUrlApi(id: string, state = ''): Promise<string> {
  const qs = state ? `?state=${encodeURIComponent(state)}` : ''
  const j = await readJson(await fetch(`/api/bots/connectors/${encodeURIComponent(id)}/oauth-url${qs}`))
  return String(j.oauthUrl || j.url || '')
}

export async function getBotConnectorOAuthUrlApi(id: string): Promise<BotConnectorOAuthUrlResponse> {
  const j = await readJson(await fetch(`/api/bots/connectors/${encodeURIComponent(id)}/oauth-url`))
  const oauthUrl = String(j.oauthUrl || j.url || '')
  return {
    oauthUrl,
    redirectUri: String(j.redirectUri || ''),
    state: String(j.state || ''),
    appId: typeof j.appId === 'string' ? j.appId : undefined,
    hasCredentials: typeof j.hasCredentials === 'boolean' ? j.hasCredentials : Boolean(oauthUrl),
  }
}

export async function reconnectFeishuWsApi(id: string): Promise<FeishuWsReconnectResult> {
  const j = await readJson(
    await fetch(`/api/bots/connectors/${encodeURIComponent(id)}/ws/reconnect`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
    }),
  )
  const rawStatus = j.wsStatus
  const wsStatus: FeishuWsStatus | undefined =
    rawStatus === 'connected' ||
    rawStatus === 'connecting' ||
    rawStatus === 'disconnected' ||
    rawStatus === 'error'
      ? rawStatus
      : undefined
  return {
    ok: true,
    wsStatus,
    wsLastError: typeof j.wsLastError === 'string' || j.wsLastError === null ? j.wsLastError : undefined,
    wsReceivedCount: typeof j.wsReceivedCount === 'number' ? j.wsReceivedCount : undefined,
    message: typeof j.message === 'string' ? j.message : undefined,
    connector: j.connector && typeof j.connector === 'object' ? (j.connector as BotConnector) : undefined,
  }
}

// ============================================================================
// 3. Look-around 主动巡检
// ============================================================================

export async function getLookAroundConfigApi(): Promise<LookAroundConfig> {
  const j = await readJson(await fetch('/api/bots/look-around/config'))
  return j.config as LookAroundConfig
}

export async function updateLookAroundConfigApi(
  patch: Partial<Pick<LookAroundConfig, 'enabled' | 'intervalMinutes' | 'staleItemMinutes' | 'defaultOwnerBotId'>>,
): Promise<LookAroundConfig> {
  const j = await readJson(
    await fetch('/api/bots/look-around/config', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(patch),
    }),
  )
  return j.config as LookAroundConfig
}

export async function runLookAroundNowApi(): Promise<LookAroundRunResult> {
  const j = await readJson(
    await fetch('/api/bots/look-around/run', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
    }),
  )
  return j as unknown as LookAroundRunResult
}

export async function listLookAroundSuggestionsApi(filter?: {
  status?: string
  source?: string
  limit?: number
}): Promise<LookAroundSuggestion[]> {
  const qs = new URLSearchParams()
  if (filter?.status) qs.set('status', filter.status)
  if (filter?.source) qs.set('source', filter.source)
  if (filter?.limit != null) qs.set('limit', String(filter.limit))
  const suffix = qs.toString() ? `?${qs.toString()}` : ''
  const j = await readJson(await fetch(`/api/bots/look-around/suggestions${suffix}`))
  return Array.isArray(j.suggestions) ? (j.suggestions as LookAroundSuggestion[]) : []
}

export async function acceptLookAroundSuggestionApi(
  id: string,
  payload?: { title?: string; description?: string; doneMeans?: string; ownerBotId?: string; sessionId?: string },
): Promise<AcceptSuggestionResult> {
  const j = await readJson(
    await fetch(`/api/bots/look-around/suggestions/${encodeURIComponent(id)}/accept`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload || {}),
    }),
  )
  return j as unknown as AcceptSuggestionResult
}

export async function dismissLookAroundSuggestionApi(
  id: string,
): Promise<{ ok: boolean; suggestion?: LookAroundSuggestion }> {
  const j = await readJson(
    await fetch(`/api/bots/look-around/suggestions/${encodeURIComponent(id)}/dismiss`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
    }),
  )
  return { ok: true, suggestion: j.suggestion as LookAroundSuggestion | undefined }
}
