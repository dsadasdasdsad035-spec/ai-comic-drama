export type ApibPricingSyncStats = {
  total: number
  inserted: number
  updated: number
  unchanged: number
  skippedManual: number
}

export type ApibPricingSyncResult = {
  ok: boolean
  error?: string
  stats: ApibPricingSyncStats | null
  syncedAt?: string
}

export const DEFAULT_APIB_PRICING_URL: string
export const DEFAULT_SYNC_INTERVAL_MS: number
export const DEFAULT_SYNC_TIMEOUT_MS: number

export function parseApibPricingPayload(payload: unknown, opts?: { markupRate?: number }): Record<string, unknown>[]
export function applyApibPricingRules(rules: Record<string, unknown>[]): ApibPricingSyncStats
export function syncApibPricingNow(opts?: {
  url?: string
  timeoutMs?: number
  fetchImpl?: typeof fetch | null
  markupRate?: number
  log?: (msg: string) => void
}): Promise<ApibPricingSyncResult>
export function startApibPricingSyncScheduler(opts?: {
  intervalMs?: number
  immediate?: boolean
  log?: (msg: string) => void
}): () => void
export function stopApibPricingSyncScheduler(): void
export function getApibPricingSyncStatus(): {
  lastAttemptAt: string | null
  lastSuccessAt: string | null
  ok: boolean
  error: string | null
  sourceUrl: string
  stats: ApibPricingSyncStats | null
}
