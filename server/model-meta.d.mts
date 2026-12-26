export declare const PROVIDER_KIND_LABELS: Readonly<Record<string, string>>

export type StandardModelMeta = {
  providerId: string
  providerLabel: string
  providerKind: string
  caps: string[]
  isAvailable: boolean
}

export type ModelAvailabilityOpts = {
  isRunnable?: boolean
  hasCredential?: boolean
  isRemoteHosted?: boolean
  isLocalFree?: boolean
}

export declare function isMusicOnlyModel(model: any): boolean
export declare function resolveProviderKind(provider: any, fallbackProviderId?: string): string
export declare function resolveProviderLabel(provider: any, fallbackProviderId?: string): string
export declare function isProviderEnabled(provider: any): boolean
export declare function normalizeStandardModelCaps(model: any): string[]
export declare function buildStandardModelMeta(
  model: any,
  provider: any,
  opts?: ModelAvailabilityOpts,
): StandardModelMeta
export declare function stripDerivedModelMeta<T>(model: T): T
