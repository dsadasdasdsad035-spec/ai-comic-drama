export type CostumeCategory = 'top' | 'bottom' | 'dress' | 'outerwear' | 'set' | 'accessory'
export type CostumeFormat = 'ghost_mannequin' | 'turnaround' | 'flat_lay' | 'detail'
export type TryOnScope = 'upper' | 'lower' | 'full' | 'accessory'
export type TryOnPoseMode = 'keep_pose' | 'full_body' | 'half_body'

export type CostumeTryOnRecord = {
  id: string
  characterId: string
  characterName?: string
  scope: TryOnScope | string
  poseMode: TryOnPoseMode | string
  imageUrl: string
  createdAt: string
}

export type CostumeAssetItem = {
  id: string
  projectId: string
  name: string
  category: CostumeCategory
  style: string
  format: CostumeFormat
  prompt: string
  skillId: string
  imageUrl: string
  /** 历史生成图片版本（v1/v2/v3...），旧资产自动迁为 v1 */
  imageTakes?: Array<{ id: string; url: string; createdAt?: string; label?: string }>
  resolution: string
  tuning: Record<string, unknown>
  tryOnRecords: CostumeTryOnRecord[]
  createdAt: string
  updatedAt: string
}

export const COSTUME_CATEGORY_OPTIONS: Array<{
  id: CostumeCategory
  label: string
  defaultScope: TryOnScope
}> = [
  { id: 'top', label: '上衣', defaultScope: 'upper' },
  { id: 'bottom', label: '裤子', defaultScope: 'lower' },
  { id: 'dress', label: '连衣裙', defaultScope: 'full' },
  { id: 'outerwear', label: '外套', defaultScope: 'upper' },
  { id: 'set', label: '套装 / 制服', defaultScope: 'full' },
  { id: 'accessory', label: '配饰', defaultScope: 'accessory' },
]

export const COSTUME_STYLE_OPTIONS = [
  '现代日常',
  '古风汉服',
  '赛博机能',
  '奇幻礼服',
  '学院制服',
  '废土工装',
  '职场正装',
] as const

export const COSTUME_FORMAT_OPTIONS: Array<{
  id: CostumeFormat
  label: string
  shortLabel: string
  desc: string
}> = [
  { id: 'ghost_mannequin', label: '隐形人台（推荐）', shortLabel: '隐形人台', desc: '立体剪裁与垂坠感，最利于试穿' },
  { id: 'turnaround', label: '三视图', shortLabel: '三视图', desc: '正/侧/背三视正交展开' },
  { id: 'flat_lay', label: '平铺设定', shortLabel: '平铺', desc: '俯拍拆解与配饰搭配展示' },
  { id: 'detail', label: '工艺细节', shortLabel: '细节', desc: '刺绣、扣件与面料纹理特写' },
]

export const TRYON_SCOPE_OPTIONS: Array<{ id: TryOnScope; label: string }> = [
  { id: 'upper', label: '仅换上衣' },
  { id: 'lower', label: '仅换下装' },
  { id: 'full', label: '全身套装' },
  { id: 'accessory', label: '叠加配饰' },
]

export const TRYON_POSE_OPTIONS: Array<{ id: TryOnPoseMode; label: string }> = [
  { id: 'keep_pose', label: '保持原图姿态（推荐）' },
  { id: 'full_body', label: '全身定妆' },
  { id: 'half_body', label: '半身中景' },
]

export function defaultTryOnScopeForCategory(category: CostumeCategory): TryOnScope {
  const hit = COSTUME_CATEGORY_OPTIONS.find((c) => c.id === category)
  return hit ? hit.defaultScope : 'full'
}

export function categoryLabel(category: CostumeCategory | string): string {
  return COSTUME_CATEGORY_OPTIONS.find((c) => c.id === category)?.label || category
}

export function formatShortLabel(format: CostumeFormat | string): string {
  return COSTUME_FORMAT_OPTIONS.find((f) => f.id === format)?.shortLabel || format
}

export async function listCostumeAssets(
  projectId: string,
  params?: { category?: string; format?: string; style?: string; q?: string },
): Promise<CostumeAssetItem[]> {
  const qs = new URLSearchParams()
  if (params?.category && params.category !== 'all') qs.set('category', params.category)
  if (params?.format && params.format !== 'all') qs.set('format', params.format)
  if (params?.style && params.style !== 'all') qs.set('style', params.style)
  if (params?.q?.trim()) qs.set('q', params.q.trim())
  const suffix = qs.toString() ? `?${qs.toString()}` : ''
  const res = await fetch(`/api/projects/${encodeURIComponent(projectId)}/costume-assets${suffix}`, {
    credentials: 'include',
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok || data.ok === false) {
    throw new Error(data.message || `加载服装资产失败（HTTP ${res.status}）`)
  }
  return Array.isArray(data.assets) ? data.assets : []
}

export async function createOrGenerateCostumeAsset(
  projectId: string,
  payload: {
    name?: string
    category: CostumeCategory
    style: string
    format: CostumeFormat
    prompt: string
    skillId?: string
    modelKey?: string
    resolution?: string
    imageUrl?: string
    generate?: boolean
  },
): Promise<CostumeAssetItem> {
  const res = await fetch(`/api/projects/${encodeURIComponent(projectId)}/costume-assets`, {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok || data.ok === false) {
    throw new Error(data.message || `生成服装失败（HTTP ${res.status}）`)
  }
  return data.asset
}

export async function updateCostumeAsset(
  projectId: string,
  assetId: string,
  patch: Partial<Pick<CostumeAssetItem, 'name' | 'category' | 'style' | 'format' | 'prompt' | 'imageUrl' | 'resolution' | 'tuning'>>,
): Promise<CostumeAssetItem> {
  const res = await fetch(
    `/api/projects/${encodeURIComponent(projectId)}/costume-assets/${encodeURIComponent(assetId)}`,
    {
      method: 'PUT',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(patch),
    },
  )
  const data = await res.json().catch(() => ({}))
  if (!res.ok || data.ok === false) {
    throw new Error(data.message || `更新服装失败（HTTP ${res.status}）`)
  }
  return data.asset
}

export async function deleteCostumeAsset(projectId: string, assetId: string): Promise<void> {
  const res = await fetch(
    `/api/projects/${encodeURIComponent(projectId)}/costume-assets/${encodeURIComponent(assetId)}`,
    {
      method: 'DELETE',
      credentials: 'include',
    },
  )
  const data = await res.json().catch(() => ({}))
  if (!res.ok || data.ok === false) {
    throw new Error(data.message || `删除服装失败（HTTP ${res.status}）`)
  }
}

export async function runCostumeTryOn(
  projectId: string,
  assetId: string,
  payload: {
    characterId: string
    characterImageUrl?: string
    scope: TryOnScope
    poseMode: TryOnPoseMode
    modelKey?: string
    resolution?: string
    skillId?: string
  },
): Promise<{ imageUrl: string; record: CostumeTryOnRecord; asset: CostumeAssetItem }> {
  const res = await fetch(
    `/api/projects/${encodeURIComponent(projectId)}/costume-assets/${encodeURIComponent(assetId)}/try-on`,
    {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    },
  )
  const data = await res.json().catch(() => ({}))
  if (!res.ok || data.ok === false) {
    throw new Error(data.message || `角色虚拟试穿失败（HTTP ${res.status}）`)
  }
  return { imageUrl: data.imageUrl, record: data.record, asset: data.asset }
}

export async function saveCharacterOutfitLook(
  projectId: string,
  charId: string,
  payload: { name: string; costumeId: string; imageUrl: string; scope?: string },
): Promise<{ outfit: { id: string; name: string; imageUrl: string } }> {
  const res = await fetch(
    `/api/projects/${encodeURIComponent(projectId)}/characters/${encodeURIComponent(charId)}/outfits`,
    {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    },
  )
  const data = await res.json().catch(() => ({}))
  if (!res.ok || data.ok === false) {
    throw new Error(data.message || `保存角色换装造型失败（HTTP ${res.status}）`)
  }
  return { outfit: data.outfit }
}
