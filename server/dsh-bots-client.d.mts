export class DshBotsClientError extends Error {
  code: string
  statusCode: number
  details?: unknown
  constructor(
    message: string,
    opts?: { code?: string; statusCode?: number; details?: unknown; cause?: unknown },
  )
}

export type DshBotsHostResolver = (opts?: {
  ensureReady?: boolean
}) =>
  | Promise<string | { baseUrl?: string; url?: string; internalToken?: string } | null>
  | string
  | { baseUrl?: string; url?: string; internalToken?: string }
  | null

export function setDshBotsHostResolver(resolver: DshBotsHostResolver | null): void
export function clearDshBotsHostResolver(): void

export function resolveDshBotsEndpoint(opts?: {
  dshBaseUrl?: string
  internalToken?: string
  ensureReady?: boolean
}): Promise<{ baseUrl: string; internalToken: string }>

export function checkDshBotsHealth(opts?: {
  dshBaseUrl?: string
  internalToken?: string
  ensureReady?: boolean
  timeoutMs?: number
  signal?: AbortSignal
  fetchImpl?: typeof fetch
}): Promise<{ ok: boolean; status: number; [key: string]: unknown }>

export function cancelDshBot(opts?: {
  jobId: string
  dshBaseUrl?: string
  internalToken?: string
  timeoutMs?: number
  fetchImpl?: typeof fetch
}): Promise<{ ok: boolean; jobId?: string; code?: string; statusCode?: number; error?: string }>

export function executeDshBot(opts?: {
  jobId?: string
  botId?: string
  botConfig?: Record<string, unknown> | null
  task?: string
  context?: string
  messages?: Array<Record<string, unknown>> | null
  sessionId?: string
  maxSteps?: number
  extraTools?: Array<Record<string, unknown>>
  dshBaseUrl?: string
  internalToken?: string
  signal?: AbortSignal
  onEvent?: (frame: Record<string, unknown>) => void
  onDelta?: (delta: string, frame: Record<string, unknown>) => void
  onToolCall?: (frame: Record<string, unknown>) => void
  onToolResult?: (frame: Record<string, unknown>) => void
  onNeedsInput?: (result: Record<string, unknown>, frame: Record<string, unknown>) => void
  fetchImpl?: typeof fetch
}): Promise<Record<string, unknown>>
