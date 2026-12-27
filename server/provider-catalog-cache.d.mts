export interface CatalogEntryLike {
  id: string
  label?: string
  category: 'chat' | 'image' | 'video' | 'audio' | 'unknown'
  tags: string[]
  suggestedCaps: string[]
  runtime: 'ready' | 'catalog-only'
  reason?: string
  supportsVideoRef?: boolean
  videoRefTaskType?: 'reference'
  features?: Record<string, unknown>
}

export interface ProviderLike {
  id: string
  label?: string
  name?: string
  kind?: string
  baseUrl?: string
  apiKey?: string
  caps?: string[]
  enabled?: boolean
  disabled?: boolean
}

export interface DynamicModelEntryLike {
  key: string
  label: string
  cap: string
  caps?: string[]
  provider: string
  model: string
  source?: 'preset' | 'catalog' | 'manual'
  runtime?: 'ready' | 'catalog-only'
  supportsVideoRef?: boolean
  videoRefTaskType?: 'reference'
  thinking?: 'auto' | 'enabled' | 'disabled'
  note?: string
  features?: Record<string, unknown>
  catalogSynced?: boolean
}

export declare function mapProviderCatalogEntry(raw: any, provider?: ProviderLike): CatalogEntryLike | null

export declare function fetchProviderCatalogEntries(
  provider: ProviderLike,
  opts?: {
    apiKey?: string
    timeoutMs?: number
    fetchImpl?: typeof fetch
    signal?: AbortSignal
  },
): Promise<CatalogEntryLike[]>

export declare function makeCatalogModelKey(providerId: string, modelId: string): string

export declare function catalogEntriesToModelEntries(
  provider: ProviderLike,
  entries: CatalogEntryLike[],
): DynamicModelEntryLike[]

export declare function mergePersistedAndCatalogModels<T extends Record<string, any>>(
  persistedModels: T[],
  catalogModels: DynamicModelEntryLike[],
): T[]

export interface ProviderCatalogCache {
  getCachedModelsSync(providers: ProviderLike[]): DynamicModelEntryLike[]
  syncProviders(
    providers: ProviderLike[],
    opts?: { force?: boolean; waitMs?: number },
  ): Promise<DynamicModelEntryLike[]>
  setProviderEntries(
    provider: ProviderLike,
    apiKey: string,
    entries: CatalogEntryLike[],
  ): DynamicModelEntryLike[]
  refreshAfterSettingsSave(
    prevProviders: ProviderLike[],
    nextProviders: ProviderLike[],
    opts?: { waitMs?: number },
  ): Promise<DynamicModelEntryLike[]>
  isUnmodifiedDynamicModel(model: any): boolean
  clear(): void
  getStats(): {
    cacheFile: string
    cachedProviders: string[]
    inFlightProviders: string[]
    failedProviders: string[]
  }
}

export declare function createProviderCatalogCache(opts?: {
  getRootDir?: () => string
  getCacheFilePath?: () => string
  resolveApiKey?: (provider: ProviderLike) => string
  fetchImpl?: typeof fetch
  ttlMs?: number
  firstFetchWaitMs?: number
  forceRefreshWaitMs?: number
  upstreamTimeoutMs?: number
  failureBackoffMs?: number
  nowFn?: () => number
}): ProviderCatalogCache
