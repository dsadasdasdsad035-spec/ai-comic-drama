import type {
  BotGroup,
  BotGroupMessage,
  BotKnowledgeBaseOption,
  BotMcpServerOption,
  BotMemoryOverview,
  BotMemorySearchHit,
  BotModelOption,
  BotOptionsResponse,
  BotProfile,
  BotSessionMessage,
  BotSessionSummary,
  BotSkillOption,
  BotTrigger,
  BotTriggerRun,
  BotUpsertPayload,
  BotWorkspaceModeOption,
  GroupMessageAttachment,
  PromoteGroupMessageResult,
  ResetBotHomeChatResult,
  SaveGroupMessageToArtifactResult,
  SendBotGroupMessageResult,
  SendBotHomeMessageResult,
} from './botP1Types'
import type { BotArtifact } from './botP2Types'

async function readJson(res: Response): Promise<Record<string, unknown>> {
  const j = (await res.json().catch(() => ({}))) as Record<string, unknown>
  if (!res.ok || j.ok === false) {
    throw new Error(String(j.message || j.error || `HTTP ${res.status}`))
  }
  return j
}

// ============================================================================
// 机器人花名册（Bots CRUD & 表单选项）
// ============================================================================

export const DEFAULT_BOT_WORKSPACE_MODES: BotWorkspaceModeOption[] = [
  { id: 'inherit', label: '跟随主工作区 (inherit)' },
  { id: 'sandbox_dir', label: '独立沙箱目录 (sandbox_dir)' },
  { id: 'git_worktree', label: '独立 Git Worktree (git_worktree)' },
]

export function getFallbackBotOptions(): BotOptionsResponse {
  return {
    models: [],
    skills: [],
    mcpServers: [],
    knowledgeBases: [],
    workspaceModes: DEFAULT_BOT_WORKSPACE_MODES,
  }
}

export async function fetchBotOptionsApi(): Promise<BotOptionsResponse> {
  try {
    const res = await fetch('/api/bots/options')
    const j = (await res.json().catch(() => ({}))) as Record<string, unknown>
    if (!res.ok || j.ok === false) {
      return getFallbackBotOptions()
    }
    const models = Array.isArray(j.models) ? (j.models as BotModelOption[]) : []
    const skills = Array.isArray(j.skills) ? (j.skills as BotSkillOption[]) : []
    const mcpServers = Array.isArray(j.mcpServers) ? (j.mcpServers as BotMcpServerOption[]) : []
    const knowledgeBases = Array.isArray(j.knowledgeBases)
      ? (j.knowledgeBases as BotKnowledgeBaseOption[])
      : []
    const rawModes = Array.isArray(j.workspaceModes)
      ? (j.workspaceModes as BotWorkspaceModeOption[]).filter(
          (m) => m && (m.id === 'inherit' || m.id === 'sandbox_dir' || m.id === 'git_worktree'),
        )
      : []
    return {
      models,
      skills,
      mcpServers,
      knowledgeBases,
      workspaceModes: rawModes.length > 0 ? rawModes : DEFAULT_BOT_WORKSPACE_MODES,
    }
  } catch {
    return getFallbackBotOptions()
  }
}

export async function listBotsApi(): Promise<BotProfile[]> {
  const j = await readJson(await fetch('/api/bots'))
  return Array.isArray(j.bots) ? (j.bots as BotProfile[]) : []
}

export async function createBotApi(payload: BotUpsertPayload): Promise<BotProfile> {
  const j = await readJson(
    await fetch('/api/bots', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    }),
  )
  return j.bot as BotProfile
}

export async function updateBotApi(botId: string, payload: Partial<BotUpsertPayload>): Promise<BotProfile> {
  const j = await readJson(
    await fetch(`/api/bots/${encodeURIComponent(botId)}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    }),
  )
  return j.bot as BotProfile
}

export async function deleteBotApi(botId: string): Promise<{ ok: boolean; deleted?: boolean; id?: string }> {
  const j = await readJson(
    await fetch(`/api/bots/${encodeURIComponent(botId)}`, {
      method: 'DELETE',
    }),
  )
  return {
    ok: true,
    deleted: Boolean(j.deleted ?? true),
    id: typeof j.id === 'string' ? j.id : botId,
  }
}

// ============================================================================
// 多 Bot 群聊（Groups）
// ============================================================================

export async function listBotGroupsApi(): Promise<BotGroup[]> {
  const j = await readJson(await fetch('/api/bots/groups'))
  return Array.isArray(j.groups) ? (j.groups as BotGroup[]) : []
}

export async function createBotGroupApi(payload: {
  name: string
  memberBotIds: string[]
  defaultBotId?: string
  sessionId?: string
}): Promise<BotGroup> {
  const j = await readJson(
    await fetch('/api/bots/groups', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    }),
  )
  return j.group as BotGroup
}

export async function updateBotGroupApi(
  groupId: string,
  payload: { name?: string; memberBotIds?: string[]; defaultBotId?: string },
): Promise<BotGroup> {
  const j = await readJson(
    await fetch(`/api/bots/groups/${encodeURIComponent(groupId)}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    }),
  )
  return j.group as BotGroup
}

export async function deleteBotGroupApi(
  groupId: string,
): Promise<{ ok: boolean; deleted: boolean; id: string }> {
  const j = await readJson(
    await fetch(`/api/bots/groups/${encodeURIComponent(groupId)}`, {
      method: 'DELETE',
    }),
  )
  return {
    ok: true,
    deleted: Boolean(j.deleted ?? true),
    id: typeof j.id === 'string' ? j.id : groupId,
  }
}

export async function listBotGroupMessagesApi(groupId: string, limit = 200): Promise<BotGroupMessage[]> {
  const j = await readJson(
    await fetch(`/api/bots/groups/${encodeURIComponent(groupId)}/messages?limit=${encodeURIComponent(String(limit))}`),
  )
  return Array.isArray(j.messages) ? (j.messages as BotGroupMessage[]) : []
}

export async function sendBotGroupMessageApi(
  groupId: string,
  payload: {
    content: string
    senderName?: string
    maxRelayDepth?: number
    attachments?: GroupMessageAttachment[]
  },
  signal?: AbortSignal,
): Promise<SendBotGroupMessageResult> {
  const j = await readJson(
    await fetch(`/api/bots/groups/${encodeURIComponent(groupId)}/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal,
    }),
  )
  const relayWarnings = Array.isArray(j.relayWarnings)
    ? j.relayWarnings.map((w) => String(w)).filter(Boolean)
    : undefined
  const relayWarning =
    typeof j.relayWarning === 'string' && j.relayWarning.trim()
      ? j.relayWarning.trim()
      : relayWarnings && relayWarnings.length > 0
        ? relayWarnings.join('；')
        : undefined
  return {
    ok: true,
    groupId: String(j.groupId || groupId),
    message: j.message as BotGroupMessage,
    replies: Array.isArray(j.replies) ? (j.replies as BotGroupMessage[]) : [],
    ...(relayWarning ? { relayWarning } : {}),
    ...(relayWarnings && relayWarnings.length > 0 ? { relayWarnings } : {}),
  }
}

export const sendGroupMessageApi = sendBotGroupMessageApi

export async function stopGroupChatApi(
  groupId: string,
): Promise<{ ok: boolean; stopped?: boolean; groupId?: string }> {
  const j = await readJson(
    await fetch(`/api/bots/groups/${encodeURIComponent(groupId)}/stop`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    }),
  )
  return {
    ok: true,
    stopped: Boolean(j.stopped ?? true),
    groupId: typeof j.groupId === 'string' ? j.groupId : groupId,
  }
}

export async function uploadGroupAttachmentApi(
  groupId: string,
  file: File,
): Promise<GroupMessageAttachment> {
  const form = new FormData()
  form.append('file', file, file.name)
  const j = await readJson(
    await fetch(`/api/bots/groups/${encodeURIComponent(groupId)}/attachments`, {
      method: 'POST',
      body: form,
    }),
  )
  const raw = (j.attachment && typeof j.attachment === 'object' ? j.attachment : j) as Record<string, unknown>
  return {
    id: String(raw.id || `att-${Date.now()}`),
    filename: String(raw.filename || raw.name || file.name),
    mimeType: typeof raw.mimeType === 'string' ? raw.mimeType : file.type || undefined,
    sizeBytes: typeof raw.sizeBytes === 'number' ? raw.sizeBytes : file.size,
    url: String(raw.url || ''),
    ...(typeof raw.textPreview === 'string' ? { textPreview: raw.textPreview } : {}),
  }
}

export async function promoteGroupMessageToItemApi(
  groupId: string,
  messageId: number,
  payload: { title?: string; doneMeans?: string; ownerBotId?: string },
): Promise<PromoteGroupMessageResult> {
  const j = await readJson(
    await fetch(`/api/bots/groups/${encodeURIComponent(groupId)}/messages/${encodeURIComponent(String(messageId))}/to-item`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    }),
  )
  return j as unknown as PromoteGroupMessageResult
}

export async function saveGroupMessageToArtifactApi(
  groupId: string,
  messageId: string | number,
): Promise<SaveGroupMessageToArtifactResult> {
  const j = await readJson(
    await fetch(
      `/api/bots/groups/${encodeURIComponent(groupId)}/messages/${encodeURIComponent(String(messageId))}/to-artifact`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      },
    ),
  )
  const artifact =
    j.artifact && typeof j.artifact === 'object' ? (j.artifact as BotArtifact) : undefined
  const rawMessage =
    j.message && typeof j.message === 'object' ? (j.message as BotGroupMessage) : undefined
  const artifactId =
    (typeof artifact?.id === 'string' && artifact.id.trim()) ||
    (typeof j.artifactId === 'string' && j.artifactId.trim()) ||
    (typeof rawMessage?.artifactId === 'string' && rawMessage.artifactId.trim()) ||
    undefined
  const message = rawMessage
    ? { ...rawMessage, ...(artifactId && !rawMessage.artifactId ? { artifactId } : {}) }
    : undefined
  return {
    ok: true,
    ...(artifact ? { artifact } : {}),
    ...(message ? { message } : {}),
    ...(artifactId ? { artifactId } : {}),
  }
}

// ============================================================================
// 触发器（Triggers & Webhooks）
// ============================================================================

export async function listBotTriggersApi(filter?: { kind?: string; botId?: string }): Promise<BotTrigger[]> {
  const qs = new URLSearchParams()
  if (filter?.kind) qs.set('kind', filter.kind)
  if (filter?.botId) qs.set('botId', filter.botId)
  const suffix = qs.toString() ? `?${qs.toString()}` : ''
  const j = await readJson(await fetch(`/api/bots/triggers${suffix}`))
  return Array.isArray(j.triggers) ? (j.triggers as BotTrigger[]) : []
}

export async function upsertBotTriggerApi(trigger: Partial<BotTrigger> & { id: string; botId: string; prompt: string }): Promise<BotTrigger[]> {
  const j = await readJson(
    await fetch('/api/bots/triggers', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ trigger }),
    }),
  )
  return Array.isArray(j.triggers) ? (j.triggers as BotTrigger[]) : []
}

export async function toggleBotTriggerApi(id: string, enabled: boolean): Promise<BotTrigger> {
  const j = await readJson(
    await fetch(`/api/bots/triggers/${encodeURIComponent(id)}/toggle`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled }),
    }),
  )
  return j.trigger as BotTrigger
}

export async function deleteBotTriggerApi(id: string): Promise<BotTrigger[]> {
  const j = await readJson(
    await fetch(`/api/bots/triggers/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),
  )
  return Array.isArray(j.triggers) ? (j.triggers as BotTrigger[]) : []
}

export async function runBotTriggerNowApi(id: string, context = ''): Promise<{ ok: boolean; trigger?: BotTrigger; summary?: string; error?: string }> {
  const j = await readJson(
    await fetch(`/api/bots/triggers/${encodeURIComponent(id)}/run`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ context }),
    }),
  )
  return j as unknown as { ok: boolean; trigger?: BotTrigger; summary?: string; error?: string }
}

export async function listBotTriggerRunsApi(triggerId: string, limit = 50): Promise<BotTriggerRun[]> {
  const j = await readJson(
    await fetch(`/api/bots/triggers/${encodeURIComponent(triggerId)}/runs?limit=${encodeURIComponent(String(limit))}`),
  )
  return Array.isArray(j.runs) ? (j.runs as BotTriggerRun[]) : []
}

// ============================================================================
// 分层记忆（Memory）
// ============================================================================

export async function getBotMemoryOverviewApi(botId: string): Promise<BotMemoryOverview> {
  const j = await readJson(await fetch(`/api/bots/memory/overview?botId=${encodeURIComponent(botId)}`))
  return j as unknown as BotMemoryOverview
}

export async function searchBotMemoryApi(botId: string, q: string, tag = '', limit = 80): Promise<BotMemorySearchHit[]> {
  const qs = new URLSearchParams({ botId, q, limit: String(limit) })
  if (tag) qs.set('tag', tag)
  const j = await readJson(await fetch(`/api/bots/memory/search?${qs.toString()}`))
  return Array.isArray(j.hits) ? (j.hits as BotMemorySearchHit[]) : []
}

export async function readBotMemoryTopicApi(botId: string, topic: string): Promise<string> {
  const j = await readJson(
    await fetch(`/api/bots/memory/topic?botId=${encodeURIComponent(botId)}&topic=${encodeURIComponent(topic)}`),
  )
  return String(j.content || '')
}

export async function writeBotMemoryApi(botId: string, content: string): Promise<{ ok: boolean; bytes: number; truncated: boolean }> {
  const j = await readJson(
    await fetch('/api/bots/memory', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ botId, content }),
    }),
  )
  return j as unknown as { ok: boolean; bytes: number; truncated: boolean }
}

export async function writeBotMemoryTopicApi(botId: string, topic: string, content: string): Promise<{ ok: boolean; bytes: number }> {
  const j = await readJson(
    await fetch('/api/bots/memory/topic', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ botId, topic, content }),
    }),
  )
  return j as unknown as { ok: boolean; bytes: number }
}

export async function appendBotMemoryApi(botId: string, entry: string, opts?: { tag?: string; topic?: string }): Promise<{ ok: boolean }> {
  const j = await readJson(
    await fetch('/api/bots/memory', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ botId, entry, tag: opts?.tag || '', topic: opts?.topic || '' }),
    }),
  )
  return j as unknown as { ok: boolean }
}

export async function readBotJournalApi(botId: string, month: string): Promise<string> {
  const j = await readJson(
    await fetch(`/api/bots/memory/journal?botId=${encodeURIComponent(botId)}&month=${encodeURIComponent(month)}`),
  )
  return String(j.content || '')
}

export async function forgetBotMemoryApi(botId: string, fact: string, topic = ''): Promise<{ ok: boolean; removedCount: number }> {
  const j = await readJson(
    await fetch('/api/bots/memory/forget', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ botId, fact, topic }),
    }),
  )
  return j as unknown as { ok: boolean; removedCount: number }
}

export async function clearBotMemoryApi(botId: string, includeTopics = true, includeJournals = true): Promise<{ ok: boolean }> {
  const qs = new URLSearchParams({
    botId,
    includeTopics: includeTopics ? '1' : '0',
    includeJournals: includeJournals ? '1' : '0',
  })
  const j = await readJson(await fetch(`/api/bots/memory?${qs.toString()}`, { method: 'DELETE' }))
  return j as unknown as { ok: boolean }
}

// ============================================================================
// Bot 专属会话与 1v1 私聊（Home Chat + Sessions）
// ============================================================================

function normalizeSessionSummary(raw: unknown): BotSessionSummary | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  const sessionId = String(r.sessionId || r.session_id || r.id || '').trim()
  if (!sessionId) return null
  const kindRaw = String(r.kind || r.type || 'home').trim()
  const title = String(r.title || r.name || (kindRaw === 'home' ? '1v1 私聊' : sessionId)).trim()
  const messageCount =
    typeof r.messageCount === 'number'
      ? r.messageCount
      : typeof r.message_count === 'number'
        ? r.message_count
        : 0
  return {
    sessionId,
    kind: kindRaw,
    title,
    ...(typeof r.lastAsk === 'string'
      ? { lastAsk: r.lastAsk }
      : typeof r.last_ask === 'string'
        ? { lastAsk: r.last_ask }
        : {}),
    ...(typeof r.lastReply === 'string'
      ? { lastReply: r.lastReply }
      : typeof r.last_reply === 'string'
        ? { lastReply: r.last_reply }
        : {}),
    messageCount,
    updatedAt: String(r.updatedAt || r.updated_at || r.createdAt || r.created_at || ''),
    ...(typeof r.active === 'boolean' ? { active: r.active } : {}),
  }
}

function normalizeSessionMessage(raw: unknown, fallbackIndex = 0): BotSessionMessage | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  const meta =
    r.metadata && typeof r.metadata === 'object'
      ? (r.metadata as BotSessionMessage['metadata'])
      : undefined
  const roleRaw = String(r.role || r.senderKind || 'assistant').toLowerCase()
  const role =
    roleRaw === 'owner' || roleRaw === 'user'
      ? 'user'
      : roleRaw === 'system'
        ? 'system'
        : 'assistant'
  const reasoning =
    typeof r.reasoning === 'string'
      ? r.reasoning
      : typeof meta?.reasoning === 'string'
        ? meta.reasoning
        : undefined
  const toolCalls = Array.isArray(r.toolCalls)
    ? (r.toolCalls as BotSessionMessage['toolCalls'])
    : Array.isArray(meta?.toolCalls)
      ? meta.toolCalls
      : undefined
  const attachments = Array.isArray(r.attachments)
    ? (r.attachments as BotSessionMessage['attachments'])
    : Array.isArray(meta?.attachments)
      ? meta.attachments
      : undefined

  return {
    id: (r.id as string | number) ?? `msg-${fallbackIndex}`,
    role,
    content: String(r.content ?? r.text ?? ''),
    createdAt: String(r.createdAt || r.created_at || ''),
    ...(reasoning ? { reasoning } : {}),
    ...(toolCalls && toolCalls.length > 0 ? { toolCalls } : {}),
    ...(attachments && attachments.length > 0 ? { attachments } : {}),
    ...(meta ? { metadata: meta } : {}),
  }
}

export async function fetchBotSessionsApi(botId: string): Promise<BotSessionSummary[]> {
  const res = await fetch(`/api/bots/${encodeURIComponent(botId)}/sessions`)
  const data = (await res.json().catch(() => null)) as unknown
  if (!res.ok || (data && typeof data === 'object' && !Array.isArray(data) && (data as Record<string, unknown>).ok === false)) {
    const rec = (data && typeof data === 'object' ? data : {}) as Record<string, unknown>
    throw new Error(String(rec.message || rec.error || `HTTP ${res.status}`))
  }
  const rawList = Array.isArray(data)
    ? data
    : data && typeof data === 'object' && Array.isArray((data as Record<string, unknown>).sessions)
      ? ((data as Record<string, unknown>).sessions as unknown[])
      : []
  return rawList
    .map(normalizeSessionSummary)
    .filter((item): item is BotSessionSummary => item !== null)
}

export async function fetchBotSessionMessagesApi(
  botId: string,
  sessionId: string,
): Promise<BotSessionMessage[]> {
  const res = await fetch(
    `/api/bots/${encodeURIComponent(botId)}/sessions/${encodeURIComponent(sessionId)}/messages`,
  )
  const data = (await res.json().catch(() => null)) as unknown
  if (!res.ok || (data && typeof data === 'object' && !Array.isArray(data) && (data as Record<string, unknown>).ok === false)) {
    const rec = (data && typeof data === 'object' ? data : {}) as Record<string, unknown>
    throw new Error(String(rec.message || rec.error || `HTTP ${res.status}`))
  }
  const rawList = Array.isArray(data)
    ? data
    : data && typeof data === 'object' && Array.isArray((data as Record<string, unknown>).messages)
      ? ((data as Record<string, unknown>).messages as unknown[])
      : []
  return rawList
    .map((item, idx) => normalizeSessionMessage(item, idx))
    .filter((item): item is BotSessionMessage => item !== null)
}

export async function sendBotHomeMessageApi(
  botId: string,
  text: string,
  signal?: AbortSignal,
): Promise<SendBotHomeMessageResult> {
  const j = await readJson(
    await fetch(`/api/bots/${encodeURIComponent(botId)}/home/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text, content: text }),
      signal,
    }),
  )
  const sessionId =
    typeof j.sessionId === 'string'
      ? j.sessionId
      : typeof j.session_id === 'string'
        ? j.session_id
        : undefined
  const message = normalizeSessionMessage(j.message) || undefined
  const reply = normalizeSessionMessage(j.reply) || undefined
  return {
    ok: true,
    ...(sessionId ? { sessionId } : {}),
    ...(message ? { message } : {}),
    ...(reply ? { reply } : {}),
    raw: j,
  }
}

export async function resetBotHomeChatApi(botId: string): Promise<ResetBotHomeChatResult> {
  const j = await readJson(
    await fetch(`/api/bots/${encodeURIComponent(botId)}/home/new-chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    }),
  )
  const session = normalizeSessionSummary(j.session) || undefined
  const sessionId =
    (typeof j.sessionId === 'string' && j.sessionId) ||
    (typeof j.session_id === 'string' && j.session_id) ||
    session?.sessionId ||
    undefined
  return {
    ok: true,
    ...(sessionId ? { sessionId } : {}),
    ...(session ? { session } : {}),
    raw: j,
  }
}
