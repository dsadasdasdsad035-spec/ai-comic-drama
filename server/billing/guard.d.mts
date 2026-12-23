import type { IncomingMessage } from 'node:http'

export type BillingGuardError = {
  status: number
  kind: string
  code: string
  message: string
}

export type BillingProviderLike = {
  apiKey?: string
  kind?: string
  local?: boolean
  free?: boolean
  isFree?: boolean
}

export type ApimartBillingCtx = {
  skipBilling?: boolean
  providerKind?: string
  session?: { userId: number; email: string; emailVerified: boolean }
  error?: BillingGuardError
  cap?: string
  model?: string
  holdCredits?: number
  estimateCredits?: number
  traceId?: string
  qty?: number
  seconds?: number
}

export const PROVIDER_MANAGED_ENV_KEYS: Record<string, string[]>
export function isPlatformManagedProvider(provider: BillingProviderLike | undefined): boolean
export function isPlatformApimartKey(provider: BillingProviderLike | undefined): boolean
export function billingDecision(
  provider: BillingProviderLike | undefined,
  req: IncomingMessage,
): ApimartBillingCtx & { reason?: string }
export function guardApimartText(args: {
  provider?: BillingProviderLike
  providerKind?: string
  req: IncomingMessage
  model: string
  body: Record<string, unknown>
}): ApimartBillingCtx
export type UpstreamSettlementMeta = {
  response?: unknown
  upstream?: unknown
  taskData?: unknown
  taskDatas?: unknown[]
  costMeta?: unknown
  usage?: unknown
  headers?: unknown
}

export function finalizeApimartText(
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
  projectId?: string
}): ApimartBillingCtx
export function finalizeApimartVideo(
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