export declare const PROVIDER_KIND_LABELS: Readonly<Record<string, string>>

export type ModelPricingInfo = {
  label: string
  unitPriceCredits: number
  unit: string
  billingMode: string
  providerKind?: string
  bySpec?: Record<string, number>
}

export type StandardModelMeta = {
  providerId: string
  providerLabel: string
  providerKind: string
  caps: string[]
  isAvailable: boolean
  pricing?: ModelPricingInfo
  pricingByCap?: Record<string, ModelPricingInfo>
}

export type ModelAvailabilityOpts = {
  isRunnable?: boolean
  hasCredential?: boolean
  isRemoteHosted?: boolean
  isLocalFree?: boolean
  isByok?: boolean
  billingMode?: string
  providerKind?: string
  caps?: string[]
  priceRules?: any[]
}

export declare function isMusicOnlyModel(model: any): boolean
export declare function resolveProviderKind(provider: any, fallbackProviderId?: string): string
export declare function resolveProviderLabel(provider: any, fallbackProviderId?: string): string
export declare function isProviderEnabled(provider: any): boolean
export declare function normalizeStandardModelCaps(model: any): string[]
export declare function resolveModelBillingMode(model: any, provider: any, opts?: ModelAvailabilityOpts): string
export declare function resolveModelPricing(
  model: any,
  provider: any,
  opts?: ModelAvailabilityOpts,
): { pricing: ModelPricingInfo; pricingByCap: Record<string, ModelPricingInfo> } | null
export declare function buildStandardModelMeta(
  model: any,
  provider: any,
  opts?: ModelAvailabilityOpts,
): StandardModelMeta
export declare function stripDerivedModelMeta<T>(model: T): T
