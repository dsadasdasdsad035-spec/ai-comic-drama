export function hotspotStatus(root: string): {
  ok: boolean
  crawlerDir: string
  hasEntry: boolean
  hasVenv: boolean
  python: string
  platforms: { id: string; label: string }[]
}

export function runHotspotSearch(
  root: string,
  opts?: { platform?: string; keyword?: string; cookie?: string; timeoutMs?: number },
): Promise<{ ok: boolean; error?: string; items: unknown[]; count?: number }>
