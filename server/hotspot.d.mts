export function hotspotStatus(
  root: string,
  dtkOverride?: { baseUrl?: string; apiKey?: string; enabled?: boolean } | null,
): {
  ok: boolean
  crawlerDir: string
  hasEntry: boolean
  hasVenv: boolean
  python: string
  platforms: { id: string; label: string }[]
  savedPlatforms?: string[]
  dtk?: {
    configured: boolean
    baseUrl: string
    hasKey: boolean
    platforms: { id: string; label: string }[]
  }
}

export function proxyHotspotCover(rawUrl: string, res: unknown): Promise<void>

export function runHotspotSearch(
  root: string,
  opts?: { platform?: string; keyword?: string; cookie?: string; timeoutMs?: number },
): Promise<{ ok: boolean; error?: string; items: unknown[]; count?: number }>

export function runDtkHotspotSearch(
  root: string,
  opts?: {
    platform?: string
    keyword?: string
    mode?: 'search' | 'popular' | 'trending'
    dtkConfig?: { baseUrl?: string; apiKey?: string; enabled?: boolean } | null
  },
): Promise<{ ok: boolean; source?: string; error?: string; items: unknown[]; count?: number }>
