export type CredentialSource =
  | 'byok'
  | 'platform_dotenv'
  | 'platform_env'
  | 'platform_legacy_setting'
  | 'none'

export type ResolvedCredential = {
  apiKey: string
  source: CredentialSource
  envName: string
  providerKind: string
}

export type CredentialProviderLike = {
  id?: string
  kind?: string
  apiKey?: string
  local?: boolean
  free?: boolean
  isFree?: boolean
}

export const LOCAL_FREE_PROVIDER_KINDS: Set<string>
export const PROVIDER_MANAGED_ENV_KEYS: Record<string, string[]>

export function registerLegacyArkKeyReader(fn: (() => string) | null): void
export function envKeyFiles(cwd?: string): string[]
export function readEnvKey(name: string, cwd?: string): string | null
export function effectiveProviderKind(provider: CredentialProviderLike | undefined): string
export function isLocalFreeProvider(provider: CredentialProviderLike | undefined): boolean
export function providerEnvNames(provider: CredentialProviderLike | undefined): string[]
export function resolveProviderCredential(
  provider: CredentialProviderLike | undefined,
  opts?: { cwd?: string; legacyArkApiKey?: string; blockRemoteApimartEnv?: boolean },
): ResolvedCredential
