export function hotspotStatus(
  root: string,
  dtkOverride?: { baseUrl?: string; apiKey?: string; enabled?: boolean } | null,
  userId?: string,
): {
  ok: boolean
  crawlerDir: string
  hasEntry: boolean
  hasVenv: boolean
  desktopQrSupported?: boolean
  python: string
  platforms: { id: string; label: string }[]
  savedPlatforms?: string[]
  cookieStatus?: Record<string, { hasCookie: boolean; status: 'none' | 'valid' | 'expired'; updatedAt: string | null }>
  dtk?: {
    configured: boolean
    baseUrl: string
    hasKey: boolean
    platforms: { id: string; label: string }[]
  }
}

export function proxyHotspotCover(rawUrl: string, res: unknown): Promise<void>

export function startHotspotQrLogin(
  root: string,
  opts?: { platform?: string; userId?: string },
): Promise<{
  ok: boolean
  sessionId?: string
  mode?: string
  platform?: string
  qrUrl?: string
  status?: string
  degraded?: boolean
  code?: string
  message?: string
}>

export function pollHotspotQrLogin(
  root: string,
  opts?: { sessionId?: string; userId?: string },
): Promise<{ ok: boolean; status: string; message?: string }>

export function cancelHotspotQrLogin(opts?: { sessionId?: string; userId?: string }): { ok: boolean }

export function deleteHotspotCookie(
  root: string,
  platform: string,
  userId?: string,
): { ok: boolean; platform: string }

export function runHotspotSearch(
  root: string,
  opts?: { platform?: string; keyword?: string; cookie?: string; userId?: string; timeoutMs?: number },
): Promise<{ ok: boolean; cookieExpired?: boolean; error?: string; items: unknown[]; count?: number }>

export function runDtkHotspotSearch(
  root: string,
  opts?: {
    platform?: string
    keyword?: string
    mode?: 'search' | 'popular' | 'trending'
    dtkConfig?: { baseUrl?: string; apiKey?: string; enabled?: boolean } | null
  },
): Promise<{ ok: boolean; source?: string; error?: string; items: unknown[]; count?: number }>
