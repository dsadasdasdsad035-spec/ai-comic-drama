export type ReaHealth = {
  ok: boolean
  path: string | null
  reason: string
  message: string
  version: string
}

export type ReverseTier = {
  id: string
  label: string
  desc: string
  default?: boolean
}

export type VisionModelOption = {
  key: string
  label: string
  provider: string
  isDefault: boolean
}

async function readJson(res: Response): Promise<Record<string, unknown>> {
  const j = (await res.json().catch(() => ({}))) as Record<string, unknown>
  if (!res.ok) {
    throw new Error(String(j.error || `请求失败 (${res.status})`))
  }
  return j
}

export async function getReverseHealth(opts: { bin?: string; force?: boolean } = {}): Promise<{
  health: ReaHealth
  tiers: ReverseTier[]
  visionModels: VisionModelOption[]
}> {
  const params = new URLSearchParams()
  if (opts.bin) params.set('bin', opts.bin)
  if (opts.force) params.set('force', '1')
  const res = await fetch(`/api/prompt-cases/reverse/health?${params.toString()}`)
  const j = await readJson(res)
  return {
    health: j.health as ReaHealth,
    tiers: Array.isArray(j.tiers) ? (j.tiers as ReverseTier[]) : [],
    visionModels: Array.isArray(j.visionModels) ? (j.visionModels as VisionModelOption[]) : [],
  }
}
