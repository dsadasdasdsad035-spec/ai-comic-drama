import type { IncomingMessage } from 'node:http'

export type BillingGuardError = {
  status: number
  kind: string
  code: string
  message: string
}

export type BillingProviderLike = {
  id?: string
  apiKey?: string
  kind?: string
  local?: boolean
  free?: boolean
  isFree?: boolean
}

export type ApimartBillingCtx = {
  skipBilling?: boolean
  providerKind?: string
  session?: { userId: number; email: string; emailVerified: boolean; role?: string }
  error?: BillingGuardError
  cap?: string
  model?: string
  specKey?: string
  promptEst?: number
  holdCredits?: number
  estimateCredits?: number
  traceId?: string
  clientType?: string
  projectId?: string
  qty?: number
  seconds?: number
}

export const PROVIDER_MANAGED_ENV_KEYS: Record<string, string[]>
export function isPlatformManagedProvider(provider: BillingProviderLike | undefined): boolean
export function isPlatformApimartKey(provider: BillingProviderLike | undefined): boolean
export function sessionFromRequest(req: IncomingMessage): { userId: number; email: string; emailVerified: boolean; role?: string } | null
export function billingDecision(
  provider: BillingProviderLike | undefined,
  req: IncomingMessage,
): ApimartBillingCtx & { reason?: string }

export type UpstreamSettlementMeta = {
  response?: unknown
  upstream?: unknown
  taskData?: unknown
  taskDatas?: unknown[]
  costMeta?: unknown
  usage?: unknown
  headers?: unknown
  outputText?: string
  fallbackOutputChars?: number
  fallbackPromptTokens?: number
  reasoningChars?: number
  toolCalls?: unknown[]
}

export function guardApimartText(args: {
  provider?: BillingProviderLike
  providerKind?: string
  req: IncomingMessage
  model: string
  body: Record<string, unknown>
}): ApimartBillingCtx
export function finalizeApimartText(
  ctx: ApimartBillingCtx | null | undefined,
  usage: unknown,
  upstreamMeta?: UpstreamSettlementMeta | null,
): void

export function guardApimartVision(args: {
  provider?: BillingProviderLike
  providerKind?: string
  req: IncomingMessage
  model: string
  body: Record<string, unknown>
}): ApimartBillingCtx
export function finalizeApimartVision(
  ctx: ApimartBillingCtx | null | undefined,
  usage: unknown,
  upstreamMeta?: UpstreamSettlementMeta | null,
): void

export function guardApimartImage(args: {
  provider?: BillingProviderLike
  providerKind?: string
  req: IncomingMessage
  model: string
  n?: number
  specKey?: string
  projectId?: string
}): ApimartBillingCtx
export function finalizeApimartImage(
  ctx: ApimartBillingCtx | null | undefined,
  actualCreditsOrOpts?:
    | number
    | ({ produced?: number; actualCredits?: number | null } & UpstreamSettlementMeta)
    | null,
): void

export function guardApimartVideo(args: {
  provider?: BillingProviderLike
  providerKind?: string
  req: IncomingMessage
  model: string
  seconds: number
  res?: string
  hasVideoRef?: boolean
  projectId?: string
}): ApimartBillingCtx
export function finalizeApimartVideo(
  ctx: ApimartBillingCtx | null | undefined,
  actualCreditsOrOpts?:
    | number
    | ({ actualCredits?: number | null } & UpstreamSettlementMeta)
    | null,
): void

export function prepareRecoverVideoBilling(args: {
  provider?: BillingProviderLike
  req: IncomingMessage
  upstreamTaskId: string
}): ApimartBillingCtx & { upstreamTaskId?: string; job?: Record<string, unknown> | null }
export function settleRecoverVideoBilling(
  prep: (ApimartBillingCtx & { upstreamTaskId?: string; job?: Record<string, unknown> | null }) | null | undefined,
  opts?: {
    model?: string
    seconds?: number
    res?: string
    hasVideoRef?: boolean
    taskData?: unknown
    headers?: unknown
  },
): { charged?: boolean; alreadySettled?: boolean; totalCharged?: number; error?: BillingGuardError }

export function recordAsyncBillingJob(args: {
  upstreamTaskId: string
  localJobId?: string
  userId: number
  providerKind?: string
  model?: string
  seconds?: number
  res?: string
  holdCreditsVal?: number
  status?: 'held' | 'settled' | 'released'
  traceId?: string
  clientType?: string
  projectId?: string
}): Record<string, unknown> | null
export function getAsyncBillingJob(upstreamTaskId: string): Record<string, unknown> | null
export function markAsyncBillingJobStatus(
  upstreamTaskId: string,
  status: 'held' | 'settled' | 'released',
  extra?: { resultUrl?: string; resultMeta?: Record<string, unknown>; errorMessage?: string } | null,
): boolean

export function guardApimartLipsync(args: {
  provider?: BillingProviderLike
  providerKind?: string
  req: IncomingMessage
  model?: string
  seconds?: number
  projectId?: string
}): ApimartBillingCtx
export function finalizeApimartLipsync(
  ctx: ApimartBillingCtx | null | undefined,
  actualCreditsOrOpts?:
    | number
    | ({ actualCredits?: number | null } & UpstreamSettlementMeta)
    | null,
): void

export function guardApimartAudio(args: {
  provider?: BillingProviderLike
  providerKind?: string
  req: IncomingMessage
  model?: string
  chars?: number
  text?: string
  specKey?: string
  projectId?: string
}): ApimartBillingCtx
export function finalizeApimartAudio(
  ctx: ApimartBillingCtx | null | undefined,
  usageOrChars?: number | ({ chars?: number } & UpstreamSettlementMeta) | null,
): void

export function guardApimartMusic(args: {
  provider?: BillingProviderLike
  providerKind?: string
  req: IncomingMessage
  model?: string
  count?: number
  specKey?: string
  projectId?: string
}): ApimartBillingCtx
export function finalizeApimartMusic(
  ctx: ApimartBillingCtx | null | undefined,
  actualCreditsOrOpts?:
    | number
    | ({ count?: number; qty?: number; actualCredits?: number | null } & UpstreamSettlementMeta)
    | null,
): void

export function releaseApimartHold(ctx: ApimartBillingCtx | null | undefined, reason?: string): void
export function upstreamApimartBillingMessage(err: Error): BillingGuardError & { kind: string }
export function isRecoverablePollingError(err: unknown, aborted?: boolean): boolean
export function recordPendingAsyncTask(
  ctx: ApimartBillingCtx | null | undefined,
  opts: {
    upstreamTaskId: string
    localJobId?: string
    kind?: string
    pollEndpoint?: string
    model?: string
    seconds?: number
    res?: string
    projectId?: string
    targetMeta?: Record<string, unknown> | null
  },
): unknown
export function prepareRecoverTaskBilling(args: { req: IncomingMessage; upstreamTaskId: string }): any
export function settleRecoverTaskBilling(job: any, opts?: any): any
export function releaseRecoverTaskHold(job: any, reason?: string): { released: boolean; status?: string }
