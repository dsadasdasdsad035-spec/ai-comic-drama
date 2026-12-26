import type {
  BotGroup,
  BotGroupMessage,
  BotGroupReplyPreview,
  BotKnowledgeBaseOption,
  BotMcpServerOption,
  BotMemoryOverview,
  BotMemorySearchHit,
  BotModelOption,
  BotModelPricingInfo,
  BotOptionsResponse,
  BotProfile,
  BotProviderOption,
  BotSessionMessage,
  BotSessionSummary,
  BotSkillOption,
  BotToolOption,
  BotTrigger,
  BotTriggerRun,
  BotUpsertPayload,
  BotWorkspaceModeOption,
  GroupMessageAttachment,
  PromoteGroupMessageResult,
  ResetBotHomeChatResult,
  RetryGroupMessageResult,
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
    providers: [],
    skills: [],
    mcpServers: [],
    knowledgeBases: [],
    workspaceModes: DEFAULT_BOT_WORKSPACE_MODES,
    tools: [],
  }
}

export interface ResolvedBotModelProvider {
  providerId: string
  providerLabel: string
  providerKind?: string
}

interface KnownProviderPreset {
  id: string
  label: string
  kind?: string
  aliases: string[]
  prefixes: string[]
}

const KNOWN_PROVIDER_PRESETS: KnownProviderPreset[] = [
  {
    id: 'ark-plan',
    label: '字节 · Agent Plan',
    kind: 'ark-plan',
    aliases: ['ark-plan', 'ark_plan', 'agent plan', '字节 · agent plan', '字节·agent plan', 'volc-plan'],
    prefixes: ['sb/ark-plan-', 'sb/ark-plan/', 'ark-plan-', 'ark-plan/'],
  },
  {
    id: 'ark',
    label: '字节 · 火山方舟',
    kind: 'ark',
    aliases: ['ark', 'volcengine', 'volces', 'doubao', '字节 · 火山方舟', '字节·火山方舟', '火山方舟'],
    prefixes: ['sb/ark-', 'sb/ark/', 'ark-', 'ark/', 'doubao-', 'doubao/', 'volcengine/'],
  },
  {
    id: 'apimart',
    label: 'APIMart',
    kind: 'apimart',
    aliases: ['apimart', 'apib', 'apimart（apib）', 'apimart(apib)'],
    prefixes: ['sb/apimart-', 'sb/apimart/', 'apimart-', 'apimart/', 'apib-', 'apib/'],
  },
  {
    id: 'minimax',
    label: 'MiniMax',
    kind: 'minimax',
    aliases: ['minimax', 'minimaxi'],
    prefixes: ['sb/minimax-', 'sb/minimax/', 'minimax-', 'minimax/', 'abab'],
  },
  {
    id: 'deepseek',
    label: 'DeepSeek',
    kind: 'openai',
    aliases: ['deepseek', '深度求索'],
    prefixes: ['sb/deepseek-', 'sb/deepseek/', 'deepseek/', 'deepseek-'],
  },
  {
    id: 'anthropic',
    label: 'Anthropic',
    kind: 'anthropic',
    aliases: ['anthropic', 'claude'],
    prefixes: ['sb/anthropic-', 'sb/anthropic/', 'anthropic/', 'anthropic-', 'claude-', 'claude/'],
  },
  {
    id: 'openai',
    label: 'OpenAI',
    kind: 'openai',
    aliases: ['openai', '第三方 · openai 兼容', '第三方·openai兼容', 'openai 兼容'],
    prefixes: ['sb/openai-', 'sb/openai/', 'openai/', 'openai-', 'gpt-', 'o1-', 'o3-', 'o4-'],
  },
  {
    id: 'google',
    label: 'Google Gemini',
    kind: 'google',
    aliases: ['google', 'gemini', 'google gemini', 'vertex', 'google-ai'],
    prefixes: ['sb/google-', 'sb/google/', 'sb/gemini-', 'google/', 'google-', 'gemini/', 'gemini-'],
  },
  {
    id: 'qwen',
    label: '通义千问',
    kind: 'openai',
    aliases: ['qwen', 'dashscope', 'aliyun', '通义千问', '阿里百炼'],
    prefixes: ['sb/qwen-', 'sb/qwen/', 'qwen/', 'qwen-', 'dashscope/'],
  },
  {
    id: 'zhipu',
    label: '智谱 GLM',
    kind: 'openai',
    aliases: ['zhipu', 'bigmodel', 'glm', '智谱', '智谱 glm'],
    prefixes: ['sb/zhipu-', 'sb/zhipu/', 'zhipu/', 'zhipu-', 'glm/', 'glm-'],
  },
  {
    id: 'moonshot',
    label: 'Moonshot / Kimi',
    kind: 'openai',
    aliases: ['moonshot', 'kimi', '月之暗面', 'moonshot / kimi'],
    prefixes: ['sb/moonshot-', 'sb/moonshot/', 'sb/kimi-', 'moonshot/', 'moonshot-', 'kimi/', 'kimi-'],
  },
  {
    id: 'openrouter',
    label: 'OpenRouter',
    kind: 'openai',
    aliases: ['openrouter'],
    prefixes: ['sb/openrouter-', 'sb/openrouter/', 'openrouter/', 'openrouter-'],
  },
  {
    id: 'volc-tts',
    label: '火山语音',
    kind: 'volc-tts',
    aliases: ['volc-tts', '火山语音 · seed tts', '火山语音'],
    prefixes: ['sb/volc-tts-', 'volc-tts-'],
  },
  {
    id: 'elevenlabs',
    label: 'ElevenLabs',
    kind: 'elevenlabs',
    aliases: ['elevenlabs'],
    prefixes: ['sb/elevenlabs-', 'elevenlabs-', 'elevenlabs/'],
  },
]

function matchKnownProviderByToken(raw: string): KnownProviderPreset | null {
  const norm = raw.trim().toLowerCase()
  if (!norm) return null
  for (const preset of KNOWN_PROVIDER_PRESETS) {
    if (preset.id === norm || preset.label.toLowerCase() === norm || preset.aliases.includes(norm)) {
      return preset
    }
  }
  return null
}

function matchKnownProviderByModelKey(rawKey: string): KnownProviderPreset | null {
  const norm = rawKey.trim().toLowerCase()
  if (!norm) return null
  for (const preset of KNOWN_PROVIDER_PRESETS) {
    if (preset.prefixes.some((p) => norm.startsWith(p))) {
      return preset
    }
  }
  return null
}

function prettifyProviderSlug(slug: string): string {
  const cleaned = slug.trim()
  if (!cleaned) return '其他渠道'
  const matched = matchKnownProviderByToken(cleaned)
  if (matched) return matched.label
  return cleaned
    .split(/[-_]+/)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ')
}

function inferProviderFromModelId(id: string, model?: string): ResolvedBotModelProvider | null {
  const candidates = [id, model || ''].map((s) => s.trim()).filter(Boolean)
  for (const candidate of candidates) {
    const preset = matchKnownProviderByModelKey(candidate)
    if (preset) {
      return {
        providerId: preset.id,
        providerLabel: preset.label,
        ...(preset.kind ? { providerKind: preset.kind } : {}),
      }
    }
  }
  for (const candidate of candidates) {
    const low = candidate.toLowerCase()
    if (low.startsWith('sb/')) {
      const rest = candidate.slice(3)
      const seg = rest.split(/[-/]/)[0]?.trim()
      if (seg) {
        const preset = matchKnownProviderByToken(seg)
        if (preset) {
          return {
            providerId: preset.id,
            providerLabel: preset.label,
            ...(preset.kind ? { providerKind: preset.kind } : {}),
          }
        }
        return {
          providerId: seg.toLowerCase(),
          providerLabel: prettifyProviderSlug(seg),
        }
      }
    }
    const slashIdx = candidate.indexOf('/')
    if (slashIdx > 0) {
      const prefix = candidate.slice(0, slashIdx).trim()
      if (prefix && prefix.toLowerCase() !== 'sb') {
        const preset = matchKnownProviderByToken(prefix)
        if (preset) {
          return {
            providerId: preset.id,
            providerLabel: preset.label,
            ...(preset.kind ? { providerKind: preset.kind } : {}),
          }
        }
        return {
          providerId: prefix.toLowerCase(),
          providerLabel: prettifyProviderSlug(prefix),
        }
      }
    }
  }
  return null
}

/**
 * 稳定解析模型的渠道归属：
 * 1) 优先保留后端返回的 providerId / providerLabel / providerKind
 * 2) 缺失时按 provider 字段匹配已知预设或规范化
 * 3) 仍缺失时按模型 id / model 前缀（sb/minimax-*、sb/apimart-*、anthropic/* 等）兜底
 */
export function resolveBotModelProvider(
  option: Partial<BotModelOption> & { id?: string; value?: string; model?: string },
): ResolvedBotModelProvider {
  const rawProviderId = typeof option.providerId === 'string' ? option.providerId.trim() : ''
  const rawProviderLabel = typeof option.providerLabel === 'string' ? option.providerLabel.trim() : ''
  const rawProviderKind = typeof option.providerKind === 'string' ? option.providerKind.trim() : ''
  const rawLegacyProvider = typeof option.provider === 'string' ? option.provider.trim() : ''
  const modelKey = String(option.id || option.value || '').trim()
  const modelName = typeof option.model === 'string' ? option.model.trim() : ''

  if (rawProviderId && rawProviderLabel) {
    const preset = matchKnownProviderByToken(rawProviderId) || matchKnownProviderByToken(rawProviderLabel)
    return {
      providerId: rawProviderId,
      providerLabel: rawProviderLabel,
      ...(rawProviderKind || preset?.kind ? { providerKind: rawProviderKind || preset?.kind } : {}),
    }
  }

  if (rawProviderId) {
    const preset = matchKnownProviderByToken(rawProviderId)
    return {
      providerId: rawProviderId,
      providerLabel: rawLegacyProvider || preset?.label || prettifyProviderSlug(rawProviderId),
      ...(rawProviderKind || preset?.kind ? { providerKind: rawProviderKind || preset?.kind } : {}),
    }
  }

  if (rawProviderLabel) {
    const preset = matchKnownProviderByToken(rawProviderLabel)
    return {
      providerId: preset?.id || `provider:${rawProviderLabel.toLowerCase()}`,
      providerLabel: rawProviderLabel,
      ...(rawProviderKind || preset?.kind ? { providerKind: rawProviderKind || preset?.kind } : {}),
    }
  }

  if (rawLegacyProvider) {
    const preset = matchKnownProviderByToken(rawLegacyProvider)
    if (preset) {
      return {
        providerId: preset.id,
        providerLabel: rawLegacyProvider.toLowerCase() === preset.id ? preset.label : rawLegacyProvider,
        ...(rawProviderKind || preset.kind ? { providerKind: rawProviderKind || preset.kind } : {}),
      }
    }
    return {
      providerId: `provider:${rawLegacyProvider.toLowerCase()}`,
      providerLabel: rawLegacyProvider,
      ...(rawProviderKind ? { providerKind: rawProviderKind } : {}),
    }
  }

  const inferred = inferProviderFromModelId(modelKey, modelName)
  if (inferred) {
    return {
      ...inferred,
      ...(rawProviderKind && !inferred.providerKind ? { providerKind: rawProviderKind } : {}),
    }
  }

  return {
    providerId: 'other',
    providerLabel: '其他渠道',
    ...(rawProviderKind ? { providerKind: rawProviderKind } : {}),
  }
}

function normalizeBotModelPricingInfo(raw: unknown): BotModelPricingInfo | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const obj = raw as Record<string, unknown>

  const label = typeof obj.label === 'string' ? obj.label.trim() : ''

  const rawPrice = obj.unitPriceCredits ?? obj.unit_price_credits
  let unitPriceCredits: number | undefined
  if (typeof rawPrice === 'number' && Number.isFinite(rawPrice) && rawPrice >= 0) {
    unitPriceCredits = rawPrice
  } else if (typeof rawPrice === 'string' && rawPrice.trim() !== '') {
    const parsed = Number(rawPrice.trim())
    if (Number.isFinite(parsed) && parsed >= 0) {
      unitPriceCredits = parsed
    }
  }

  const unit = typeof obj.unit === 'string' && obj.unit.trim() ? obj.unit.trim() : undefined

  const rawBillingMode = obj.billingMode ?? obj.billing_mode
  const billingMode =
    typeof rawBillingMode === 'string' && rawBillingMode.trim() ? rawBillingMode.trim() : undefined

  if (!label && (unitPriceCredits === undefined || !unit)) {
    return undefined
  }

  return {
    label,
    ...(unitPriceCredits !== undefined ? { unitPriceCredits } : {}),
    ...(unit ? { unit } : {}),
    ...(billingMode ? { billingMode } : {}),
  }
}

function normalizeBotModelPricingByCap(
  raw: unknown,
): Record<string, BotModelPricingInfo> | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const entries = Object.entries(raw as Record<string, unknown>)
  const out: Record<string, BotModelPricingInfo> = {}
  let count = 0
  for (const [rawCap, rawInfo] of entries) {
    const cap = rawCap.trim()
    if (!cap) continue
    const normalized = normalizeBotModelPricingInfo(rawInfo)
    if (!normalized) continue
    out[cap] = normalized
    count += 1
  }
  return count > 0 ? out : undefined
}

export function normalizeBotModelOption(
  raw: unknown,
  providerCatalog?: Map<string, BotProviderOption>,
): BotModelOption | null {
  if (!raw || typeof raw !== 'object') return null
  const obj = raw as Record<string, unknown>
  const id = String(obj.id ?? obj.value ?? obj.key ?? '').trim()
  if (!id) return null

  const value = typeof obj.value === 'string' && obj.value.trim() ? obj.value.trim() : undefined
  const model = typeof obj.model === 'string' && obj.model.trim() ? obj.model.trim() : undefined
  const label = String(obj.label ?? obj.name ?? model ?? id).trim() || id
  const rawProvider = typeof obj.provider === 'string' && obj.provider.trim() ? obj.provider.trim() : undefined
  const rawProviderId =
    typeof obj.providerId === 'string' && obj.providerId.trim()
      ? obj.providerId.trim()
      : typeof obj.provider_id === 'string' && obj.provider_id.trim()
        ? obj.provider_id.trim()
        : undefined
  const catalogHit = rawProviderId ? providerCatalog?.get(rawProviderId) : undefined
  const rawProviderLabel =
    typeof obj.providerLabel === 'string' && obj.providerLabel.trim()
      ? obj.providerLabel.trim()
      : typeof obj.provider_label === 'string' && obj.provider_label.trim()
        ? obj.provider_label.trim()
        : catalogHit?.label
  const rawProviderKind =
    typeof obj.providerKind === 'string' && obj.providerKind.trim()
      ? obj.providerKind.trim()
      : typeof obj.provider_kind === 'string' && obj.provider_kind.trim()
        ? obj.provider_kind.trim()
        : catalogHit?.kind

  const resolvedProvider = resolveBotModelProvider({
    id,
    value,
    model,
    provider: rawProvider,
    providerId: rawProviderId,
    providerLabel: rawProviderLabel,
    providerKind: rawProviderKind,
  })

  const rawCaps = Array.isArray(obj.caps)
    ? obj.caps.map((c) => String(c || '').trim()).filter(Boolean)
    : typeof obj.cap === 'string' && obj.cap.trim()
      ? [obj.cap.trim()]
      : undefined
  const caps = rawCaps && rawCaps.length > 0 ? Array.from(new Set(rawCaps)) : undefined

  const rawAvailable =
    typeof obj.isAvailable === 'boolean'
      ? obj.isAvailable
      : typeof obj.is_available === 'boolean'
        ? obj.is_available
        : typeof obj.available === 'boolean'
          ? obj.available
          : undefined

  const rawDefault =
    typeof obj.isDefault === 'boolean'
      ? obj.isDefault
      : typeof obj.is_default === 'boolean'
        ? obj.is_default
        : undefined

  const pricing = normalizeBotModelPricingInfo(obj.pricing)
  const pricingByCap = normalizeBotModelPricingByCap(obj.pricingByCap ?? obj.pricing_by_cap)

  return {
    id,
    ...(value && value !== id ? { value } : {}),
    label,
    ...(model ? { model } : {}),
    provider: rawProvider || resolvedProvider.providerLabel,
    providerId: resolvedProvider.providerId,
    providerLabel: resolvedProvider.providerLabel,
    ...(resolvedProvider.providerKind ? { providerKind: resolvedProvider.providerKind } : {}),
    ...(caps ? { caps } : {}),
    ...(rawAvailable !== undefined ? { isAvailable: rawAvailable } : {}),
    ...(rawDefault !== undefined ? { isDefault: rawDefault } : {}),
    ...(pricing ? { pricing } : {}),
    ...(pricingByCap ? { pricingByCap } : {}),
  }
}

export async function fetchBotOptionsApi(): Promise<BotOptionsResponse> {
  try {
    const res = await fetch('/api/bots/options')
    const j = (await res.json().catch(() => ({}))) as Record<string, unknown>
    if (!res.ok || j.ok === false) {
      return getFallbackBotOptions()
    }
    const rawProviders = Array.isArray(j.providers) ? j.providers : []
    const providers: BotProviderOption[] = rawProviders
      .filter((p): p is Record<string, unknown> => Boolean(p && typeof p === 'object'))
      .map((p) => {
        const id = String(p.id ?? p.providerId ?? '').trim()
        if (!id) return null
        const label = String(p.label ?? p.providerLabel ?? p.name ?? id).trim() || id
        const kind = typeof p.kind === 'string' ? p.kind.trim() : typeof p.providerKind === 'string' ? p.providerKind.trim() : ''
        const caps = Array.isArray(p.caps) ? p.caps.map((c) => String(c || '').trim()).filter(Boolean) : undefined
        const isAvailable =
          typeof p.isAvailable === 'boolean'
            ? p.isAvailable
            : typeof p.available === 'boolean'
              ? p.available
              : undefined
        return {
          id,
          label,
          ...(kind ? { kind } : {}),
          ...(caps && caps.length > 0 ? { caps } : {}),
          ...(isAvailable !== undefined ? { isAvailable } : {}),
        }
      })
      .filter((p): p is BotProviderOption => p !== null)
    const providerCatalog = new Map(providers.map((p) => [p.id, p]))

    const rawModels = Array.isArray(j.models) ? j.models : []
    const seenModelIds = new Set<string>()
    const models: BotModelOption[] = []
    for (const item of rawModels) {
      const normalized = normalizeBotModelOption(item, providerCatalog)
      if (!normalized || seenModelIds.has(normalized.id)) continue
      seenModelIds.add(normalized.id)
      models.push(normalized)
    }

    const skills = Array.isArray(j.skills) ? (j.skills as BotSkillOption[]) : []
    const mcpServers = Array.isArray(j.mcpServers) ? (j.mcpServers as BotMcpServerOption[]) : []
    const knowledgeBases = Array.isArray(j.knowledgeBases)
      ? (j.knowledgeBases as BotKnowledgeBaseOption[])
      : []
    const rawTools = Array.isArray(j.tools) ? j.tools : []
    const tools: BotToolOption[] = rawTools
      .filter((t): t is Record<string, unknown> => Boolean(t && typeof t === 'object'))
      .map((t) => {
        const id = String(t.id ?? '').trim()
        if (!id) return null
        const name = String(t.name ?? id).trim() || id
        const description = typeof t.description === 'string' ? t.description.trim() : ''
        const category = typeof t.category === 'string' ? t.category.trim() : ''
        return {
          id,
          name,
          ...(description ? { description } : {}),
          ...(category ? { category } : {}),
        }
      })
      .filter((t): t is BotToolOption => t !== null)
    const rawModes = Array.isArray(j.workspaceModes)
      ? (j.workspaceModes as BotWorkspaceModeOption[]).filter(
          (m) => m && (m.id === 'inherit' || m.id === 'sandbox_dir' || m.id === 'git_worktree'),
        )
      : []
    return {
      models,
      ...(providers.length > 0 ? { providers } : {}),
      skills,
      mcpServers,
      knowledgeBases,
      workspaceModes: rawModes.length > 0 ? rawModes : DEFAULT_BOT_WORKSPACE_MODES,
      tools,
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

export async function clearGroupMessagesApi(
  groupId: string,
): Promise<{ ok: boolean; cleared?: boolean; deletedCount?: number; groupId?: string }> {
  const j = await readJson(
    await fetch(`/api/bots/groups/${encodeURIComponent(groupId)}/messages`, {
      method: 'DELETE',
    }),
  )
  return {
    ok: true,
    cleared: Boolean(j.cleared ?? true),
    ...(typeof j.deletedCount === 'number' ? { deletedCount: j.deletedCount } : {}),
    groupId: typeof j.groupId === 'string' ? j.groupId : groupId,
  }
}

function safeParseJson<T>(raw: unknown, fallback: T): T {
  if (typeof raw !== 'string') return fallback
  const trimmed = raw.trim()
  if (!trimmed) return fallback
  try {
    return JSON.parse(trimmed) as T
  } catch {
    return fallback
  }
}

export function normalizeGroupSenderKind(raw: unknown): 'owner' | 'bot' | 'system' {
  const s = String(raw || '').trim().toLowerCase()
  if (s === 'owner' || s === 'user' || s === 'human' || s === 'me') return 'owner'
  if (s === 'system' || s === 'sys' || s === 'activity') return 'system'
  if (s === 'bot' || s === 'assistant' || s === 'agent' || s === 'expert') return 'bot'
  return 'bot'
}

export function isOwnerSenderKind(raw: unknown): boolean {
  return normalizeGroupSenderKind(raw) === 'owner'
}

export function normalizeBotGroupMessage(
  raw: unknown,
  fallbackGroupId = '',
): BotGroupMessage | null {
  if (!raw || typeof raw !== 'object') return null
  const obj = raw as Record<string, unknown>

  const rawId = obj.id ?? obj.messageId ?? obj.message_id
  const numId = typeof rawId === 'number' ? rawId : Number(rawId)
  if (!Number.isFinite(numId) || numId === 0) return null

  const groupId = String(obj.groupId ?? obj.group_id ?? fallbackGroupId ?? '').trim()
  const rawSenderKind = obj.senderKind ?? obj.sender_kind ?? obj.senderType ?? obj.sender_type ?? obj.role
  const senderKind = normalizeGroupSenderKind(rawSenderKind)

  const senderId = String(
    obj.senderId ??
      obj.sender_id ??
      obj.botId ??
      obj.bot_id ??
      (senderKind === 'owner' ? 'owner' : senderKind === 'system' ? 'system' : ''),
  ).trim()

  const senderName = String(
    obj.senderName ??
      obj.sender_name ??
      obj.botName ??
      obj.bot_name ??
      '',
  ).trim()

  const content = String(obj.content ?? obj.text ?? obj.body ?? '')

  const rawMentions = obj.mentions ?? obj.mentions_json
  const parsedMentions = Array.isArray(rawMentions)
    ? rawMentions
    : safeParseJson<unknown[]>(rawMentions, [])
  const mentions = parsedMentions.map((x) => String(x || '').trim()).filter(Boolean)

  const rawRelayDepth = obj.relayDepth ?? obj.relay_depth ?? 0
  const relayDepth = Number.isFinite(Number(rawRelayDepth)) ? Number(rawRelayDepth) : 0

  const rawLinkedItemId = obj.linkedItemId ?? obj.linked_item_id ?? obj.itemId ?? obj.item_id
  const parsedLinkedItemId =
    rawLinkedItemId !== undefined && rawLinkedItemId !== null && rawLinkedItemId !== ''
      ? Number(rawLinkedItemId)
      : null
  const linkedItemId =
    parsedLinkedItemId !== null && Number.isFinite(parsedLinkedItemId) && parsedLinkedItemId > 0
      ? parsedLinkedItemId
      : null

  const artifactId = String(obj.artifactId ?? obj.artifact_id ?? '').trim()
  const createdAt = String(obj.createdAt ?? obj.created_at ?? '')

  const rawReplyToId = obj.replyToMessageId ?? obj.reply_to_message_id
  const replyToMessageId: number | string | null =
    typeof rawReplyToId === 'number' && Number.isFinite(rawReplyToId)
      ? rawReplyToId
      : typeof rawReplyToId === 'string' && rawReplyToId.trim()
        ? rawReplyToId.trim()
        : null

  const rawReplyPreview = obj.replyToPreview ?? obj.reply_to_preview
  const parsedReplyPreviewObj =
    rawReplyPreview && typeof rawReplyPreview === 'object' && !Array.isArray(rawReplyPreview)
      ? (rawReplyPreview as Record<string, unknown>)
      : safeParseJson<Record<string, unknown> | null>(rawReplyPreview, null)
  let replyToPreview: BotGroupReplyPreview | null = null
  if (parsedReplyPreviewObj) {
    const previewId = parsedReplyPreviewObj.id ?? replyToMessageId
    if (
      (typeof previewId === 'number' && Number.isFinite(previewId)) ||
      (typeof previewId === 'string' && previewId.trim())
    ) {
      const previewSender = String(
        parsedReplyPreviewObj.senderName ?? parsedReplyPreviewObj.sender_name ?? '',
      ).trim()
      const previewSnippet = String(
        parsedReplyPreviewObj.snippet ?? parsedReplyPreviewObj.content ?? '',
      ).trim()
      replyToPreview = {
        id: previewId,
        ...(previewSender ? { senderName: previewSender } : {}),
        ...(previewSnippet ? { snippet: previewSnippet } : {}),
      }
    }
  }

  const rawMeta = obj.metadata ?? obj.metadata_json
  const parsedMeta =
    rawMeta && typeof rawMeta === 'object' && !Array.isArray(rawMeta)
      ? ({ ...(rawMeta as Record<string, unknown>) } as BotGroupMessage['metadata'])
      : safeParseJson<BotGroupMessage['metadata']>(rawMeta, undefined)
  const metadata =
    typeof obj.failed === 'boolean'
      ? { ...(parsedMeta || {}), failed: parsedMeta?.failed ?? obj.failed }
      : parsedMeta

  const msg: BotGroupMessage = {
    id: numId,
    groupId,
    senderKind,
    senderId,
    senderName,
    content,
    mentions,
    relayDepth,
    ...(linkedItemId !== null ? { linkedItemId } : {}),
    ...(artifactId ? { artifactId } : {}),
    ...(replyToMessageId !== null ? { replyToMessageId } : {}),
    ...(replyToPreview ? { replyToPreview } : {}),
    createdAt,
    ...(metadata && Object.keys(metadata).length > 0 ? { metadata } : {}),
  }

  if (typeof obj.relayWarning === 'string' && obj.relayWarning.trim()) {
    msg.relayWarning = obj.relayWarning.trim()
  }
  if (typeof obj.linkedItemTitle === 'string' && obj.linkedItemTitle.trim()) {
    msg.linkedItemTitle = obj.linkedItemTitle.trim()
  }
  if (typeof obj.relayFromName === 'string' && obj.relayFromName.trim()) {
    msg.relayFromName = obj.relayFromName.trim()
  }
  return msg
}

function isPersistedMessageId(id: number): boolean {
  return Number.isInteger(id) && id > 0
}

export function compareBotGroupMessages(a: BotGroupMessage, b: BotGroupMessage): number {
  const aPersisted = isPersistedMessageId(a.id)
  const bPersisted = isPersistedMessageId(b.id)
  if (aPersisted && bPersisted) {
    return Number(a.id) - Number(b.id)
  }
  if (aPersisted !== bPersisted) {
    // 已落库消息始终排在临时乐观消息之前
    return aPersisted ? -1 : 1
  }
  // 两者均为临时乐观消息：按创建时间升序，再按负 id 绝对值升序（越早发送越靠前）
  const aTs = a.createdAt ? Date.parse(a.createdAt) : Number.NaN
  const bTs = b.createdAt ? Date.parse(b.createdAt) : Number.NaN
  if (Number.isFinite(aTs) && Number.isFinite(bTs) && aTs !== bTs) {
    return aTs - bTs
  }
  return Math.abs(Number(a.id)) - Math.abs(Number(b.id))
}

function mergeSingleMessage(existing: BotGroupMessage, incoming: BotGroupMessage): BotGroupMessage {
  let mergedMetadata = incoming.metadata !== undefined ? incoming.metadata : existing.metadata
  if (
    incoming.metadata === undefined &&
    existing.metadata?.failed === true &&
    !incoming.content.startsWith('执行失败：')
  ) {
    const rest = { ...existing.metadata }
    delete rest.failed
    mergedMetadata = Object.keys(rest).length > 0 ? rest : undefined
  }
  return {
    ...existing,
    ...incoming,
    senderName: incoming.senderName || existing.senderName,
    linkedItemId: incoming.linkedItemId ?? existing.linkedItemId,
    artifactId: incoming.artifactId || existing.artifactId,
    replyToMessageId:
      incoming.replyToMessageId !== undefined ? incoming.replyToMessageId : existing.replyToMessageId,
    replyToPreview:
      incoming.replyToPreview !== undefined ? incoming.replyToPreview : existing.replyToPreview,
    metadata: mergedMetadata,
    relayWarning: incoming.relayWarning || existing.relayWarning,
    linkedItemTitle: incoming.linkedItemTitle || existing.linkedItemTitle,
    relayFromName: incoming.relayFromName || existing.relayFromName,
  }
}

export function mergeBotGroupMessages(
  prev: BotGroupMessage[],
  incoming: BotGroupMessage[],
  options?: { replaceTempId?: number },
): BotGroupMessage[] {
  const byId = new Map<number, BotGroupMessage>()
  const replaceTempId = options?.replaceTempId

  for (const m of prev) {
    if (!m || !Number.isFinite(m.id)) continue
    if (replaceTempId !== undefined && m.id === replaceTempId) continue
    byId.set(m.id, m)
  }

  for (const rawItem of incoming) {
    if (!rawItem || !Number.isFinite(rawItem.id)) continue
    const item = normalizeBotGroupMessage(rawItem, rawItem.groupId) || rawItem

    // 当服务端正式用户消息到达时，精准移除对应的临时乐观用户消息，避免重复气泡
    if (isPersistedMessageId(item.id) && isOwnerSenderKind(item.senderKind)) {
      const normalizedContent = item.content.trim()
      let matchedTempId: number | null = null
      for (const [id, existing] of byId.entries()) {
        if (isPersistedMessageId(id)) continue
        if (!isOwnerSenderKind(existing.senderKind)) continue
        if (item.groupId && existing.groupId && item.groupId !== existing.groupId) continue
        const existingContent = existing.content.trim()
        const sameContent =
          existingContent === normalizedContent ||
          (!existingContent && normalizedContent.startsWith('[上传了'))
        if (sameContent) {
          if (matchedTempId === null || Math.abs(id) < Math.abs(matchedTempId)) {
            matchedTempId = id
          }
        }
      }
      if (matchedTempId !== null) {
        byId.delete(matchedTempId)
      }
    }

    const existing = byId.get(item.id)
    byId.set(item.id, existing ? mergeSingleMessage(existing, item) : item)
  }

  return Array.from(byId.values()).sort(compareBotGroupMessages)
}

export async function listBotGroupMessagesApi(groupId: string, limit = 200): Promise<BotGroupMessage[]> {
  const j = await readJson(
    await fetch(`/api/bots/groups/${encodeURIComponent(groupId)}/messages?limit=${encodeURIComponent(String(limit))}`),
  )
  const rawList = Array.isArray(j.messages) ? j.messages : []
  const normalized = rawList
    .map((item) => normalizeBotGroupMessage(item, groupId))
    .filter((item): item is BotGroupMessage => item !== null)
  return normalized.sort(compareBotGroupMessages)
}

export async function sendBotGroupMessageApi(
  groupId: string,
  payload: {
    content: string
    senderName?: string
    maxRelayDepth?: number
    attachments?: GroupMessageAttachment[]
    modelOverride?: string
    replyToMessageId?: number | string | null
  },
  signal?: AbortSignal,
): Promise<SendBotGroupMessageResult> {
  const { modelOverride, replyToMessageId, ...restPayload } = payload
  const trimmedModelOverride = typeof modelOverride === 'string' ? modelOverride.trim() : ''
  const hasReplyTo =
    replyToMessageId !== undefined && replyToMessageId !== null && String(replyToMessageId).trim() !== ''
  const requestBody = {
    ...restPayload,
    ...(trimmedModelOverride ? { modelOverride: trimmedModelOverride } : {}),
    ...(hasReplyTo ? { replyToMessageId } : {}),
  }
  const j = await readJson(
    await fetch(`/api/bots/groups/${encodeURIComponent(groupId)}/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(requestBody),
      signal,
    }),
  )
  const resolvedGroupId = String(j.groupId || groupId)
  const relayWarnings = Array.isArray(j.relayWarnings)
    ? j.relayWarnings.map((w) => String(w)).filter(Boolean)
    : undefined
  const relayWarning =
    typeof j.relayWarning === 'string' && j.relayWarning.trim()
      ? j.relayWarning.trim()
      : relayWarnings && relayWarnings.length > 0
        ? relayWarnings.join('；')
        : undefined
  const normalizedMessage =
    normalizeBotGroupMessage(j.message, resolvedGroupId) || (j.message as BotGroupMessage)
  const normalizedReplies = (Array.isArray(j.replies) ? j.replies : [])
    .map((r) => normalizeBotGroupMessage(r, resolvedGroupId))
    .filter((r): r is BotGroupMessage => r !== null)
    .sort(compareBotGroupMessages)
  return {
    ok: true,
    groupId: resolvedGroupId,
    message: normalizedMessage,
    replies: normalizedReplies,
    ...(relayWarning ? { relayWarning } : {}),
    ...(relayWarnings && relayWarnings.length > 0 ? { relayWarnings } : {}),
  }
}

export const sendGroupMessageApi = sendBotGroupMessageApi

export async function retryGroupMessageApi(
  groupId: string,
  messageId: number | string,
): Promise<RetryGroupMessageResult> {
  const j = await readJson(
    await fetch(
      `/api/bots/groups/${encodeURIComponent(groupId)}/messages/${encodeURIComponent(String(messageId))}/retry`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      },
    ),
  )
  const resolvedGroupId = String(j.groupId || groupId)
  const normalizedMsg =
    j.message && typeof j.message === 'object'
      ? normalizeBotGroupMessage(j.message, resolvedGroupId) || undefined
      : undefined
  return {
    ok: true,
    groupId: resolvedGroupId,
    ...(normalizedMsg ? { message: normalizedMsg } : {}),
  }
}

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

export async function stopGroupMemberApi(
  groupId: string,
  botId: string,
): Promise<{ ok: boolean; stopped?: boolean; groupId?: string; botId?: string }> {
  const j = await readJson(
    await fetch(
      `/api/bots/groups/${encodeURIComponent(groupId)}/members/${encodeURIComponent(botId)}/stop`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      },
    ),
  )
  return {
    ok: true,
    stopped: Boolean(j.stopped ?? true),
    groupId: typeof j.groupId === 'string' ? j.groupId : groupId,
    botId: typeof j.botId === 'string' ? j.botId : botId,
  }
}

export async function pauseGroupMemberApi(groupId: string, botId: string): Promise<BotGroup> {
  const j = await readJson(
    await fetch(
      `/api/bots/groups/${encodeURIComponent(groupId)}/members/${encodeURIComponent(botId)}/pause`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      },
    ),
  )
  return j.group as BotGroup
}

export async function resumeGroupMemberApi(groupId: string, botId: string): Promise<BotGroup> {
  const j = await readJson(
    await fetch(
      `/api/bots/groups/${encodeURIComponent(groupId)}/members/${encodeURIComponent(botId)}/resume`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      },
    ),
  )
  return j.group as BotGroup
}

export async function removeGroupMemberApi(groupId: string, botId: string): Promise<BotGroup> {
  const j = await readJson(
    await fetch(
      `/api/bots/groups/${encodeURIComponent(groupId)}/members/${encodeURIComponent(botId)}`,
      {
        method: 'DELETE',
      },
    ),
  )
  return j.group as BotGroup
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
  const normalizedMsg =
    j.message && typeof j.message === 'object'
      ? normalizeBotGroupMessage(j.message, groupId) || undefined
      : undefined
  return {
    ...(j as unknown as PromoteGroupMessageResult),
    ...(normalizedMsg ? { message: normalizedMsg } : {}),
  }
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
    j.message && typeof j.message === 'object'
      ? normalizeBotGroupMessage(j.message, groupId) || undefined
      : undefined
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
  const senderKindRaw = String(
    r.senderKind ?? r.sender_kind ?? r.senderType ?? r.sender_type ?? '',
  ).trim()
  const senderIdRaw = String(
    r.senderId ?? r.sender_id ?? r.botId ?? r.bot_id ?? '',
  ).trim()
  const senderNameRaw = String(
    r.senderName ?? r.sender_name ?? r.botName ?? r.bot_name ?? '',
  ).trim()
  const roleRaw = String(r.role || senderKindRaw || 'assistant').toLowerCase()
  const role =
    roleRaw === 'owner' || roleRaw === 'user' || roleRaw === 'human' || roleRaw === 'me'
      ? 'user'
      : roleRaw === 'system' || roleRaw === 'sys' || roleRaw === 'activity'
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
    ...(senderNameRaw ? { senderName: senderNameRaw } : {}),
    ...(senderIdRaw ? { senderId: senderIdRaw } : {}),
    ...(senderKindRaw ? { senderKind: senderKindRaw } : {}),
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
  options?: AbortSignal | { signal?: AbortSignal; modelOverride?: string },
): Promise<SendBotHomeMessageResult> {
  const signal = options && 'aborted' in options ? options : options?.signal
  const rawModelOverride = options && !('aborted' in options) ? options.modelOverride : undefined
  const trimmedModelOverride = typeof rawModelOverride === 'string' ? rawModelOverride.trim() : ''
  const requestBody: Record<string, unknown> = {
    text,
    content: text,
    ...(trimmedModelOverride ? { modelOverride: trimmedModelOverride } : {}),
  }
  const j = await readJson(
    await fetch(`/api/bots/${encodeURIComponent(botId)}/home/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(requestBody),
      signal,
    }),
  )
  const sessionId =
    typeof j.sessionId === 'string'
      ? j.sessionId
      : typeof j.session_id === 'string'
        ? j.session_id
        : undefined
  const userMessage = normalizeSessionMessage(j.userMessage ?? j.message) || undefined
  const assistantMessage = normalizeSessionMessage(j.assistantMessage ?? j.reply) || undefined
  return {
    ok: true,
    ...(sessionId ? { sessionId } : {}),
    ...(userMessage ? { message: userMessage, userMessage } : {}),
    ...(assistantMessage ? { reply: assistantMessage, assistantMessage } : {}),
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

export async function deleteBotSessionApi(
  botId: string,
  sessionId: string,
): Promise<{ ok: boolean; deleted?: boolean; sessionId?: string }> {
  const j = await readJson(
    await fetch(
      `/api/bots/${encodeURIComponent(botId)}/sessions/${encodeURIComponent(sessionId)}`,
      {
        method: 'DELETE',
      },
    ),
  )
  return {
    ok: true,
    deleted: Boolean(j.deleted ?? true),
    sessionId: typeof j.sessionId === 'string' ? j.sessionId : sessionId,
  }
}

export async function clearBotSessionsApi(
  botId: string,
): Promise<{ ok: boolean; cleared?: boolean; deletedCount?: number; sessionId?: string; session?: BotSessionSummary }> {
  const j = await readJson(
    await fetch(`/api/bots/${encodeURIComponent(botId)}/sessions`, {
      method: 'DELETE',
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
    cleared: Boolean(j.cleared ?? true),
    ...(typeof j.deletedCount === 'number' ? { deletedCount: j.deletedCount } : {}),
    ...(sessionId ? { sessionId } : {}),
    ...(session ? { session } : {}),
  }
}
