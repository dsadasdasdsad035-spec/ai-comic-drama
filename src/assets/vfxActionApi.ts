export type VfxActionKind = 'vfx' | 'action'
export type VfxActionSourceType = 'case_library' | 'upload' | 'depth_capture' | 'whitebox_previs' | 'public_pack'
export type VfxIntensity = 'subtle' | 'normal' | 'explosive'

export interface ChoreoPhases {
  setup: string
  action: string
  follow: string
}

export interface VfxActionAsset {
  id: string
  projectId: string
  kind: VfxActionKind
  name: string
  category: string
  mediaType: 'video' | 'image'
  mediaUrl: string
  posterUrl: string
  prompt: string
  sourceType: VfxActionSourceType
  sourceCaseId: string
  colorHex: string
  intensity: VfxIntensity
  martialStyle: string
  tempo: string
  choreoPhases: ChoreoPhases
  tags: string[]
  durationSec: number
  meta: Record<string, unknown>
  createdAt: string
  updatedAt: string
  isPublic?: boolean
}

export interface ImportableActionSource {
  id: string
  shotId?: string
  shotNo?: string
  sourceType: 'depth_capture' | 'whitebox_previs'
  name: string
  mediaUrl: string
  posterUrl?: string
  createdAt?: string
}

export const VFX_CATEGORIES = [
  '流体模拟',
  '粒子光效',
  '火焰爆破',
  '雷电能场',
  '烟雾云气',
  '破碎解体',
  '子弹时间',
  '威亚特技',
  '赛博全息',
] as const

export const MARTIAL_STYLE_OPTIONS = [
  '咏春近身快打',
  '传统剑术',
  '现代军警格斗',
  '跑酷追逐',
  '枪斗术',
  '仙侠轻功',
  '摔投地面技',
] as const

export const INTENSITY_LABELS: Record<VfxIntensity, string> = {
  subtle: '轻微点缀',
  normal: '标准',
  explosive: '全屏爆裂',
}

export const SOURCE_TYPE_LABELS: Record<VfxActionSourceType, string> = {
  case_library: '案例库',
  upload: '实拍参考',
  depth_capture: '深度捕捉',
  whitebox_previs: '白模预演',
  public_pack: '公共参考',
}

async function reqJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, init)
  const data = await res.json().catch(() => ({}))
  if (!res.ok || data?.ok === false) {
    throw new Error(data?.message || `请求失败 (${res.status})`)
  }
  return data as T
}

export async function listVfxActionAssetsApi(
  projectName: string,
  params?: { kind?: VfxActionKind; category?: string; q?: string },
): Promise<{
  assets: VfxActionAsset[]
  counts: { vfx: number; action: number }
  martialStyles: string[]
}> {
  const qs = new URLSearchParams()
  if (params?.kind) qs.set('kind', params.kind)
  if (params?.category) qs.set('category', params.category)
  if (params?.q) qs.set('q', params.q)
  const suffix = qs.toString() ? `?${qs.toString()}` : ''
  return reqJson(`/api/projects/${encodeURIComponent(projectName)}/vfx-action-assets${suffix}`)
}

export async function createVfxActionAssetApi(
  projectName: string,
  payload: Partial<VfxActionAsset> & { kind: VfxActionKind; name: string },
): Promise<{ asset: VfxActionAsset }> {
  return reqJson(`/api/projects/${encodeURIComponent(projectName)}/vfx-action-assets`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  })
}

export async function updateVfxActionAssetApi(
  projectName: string,
  assetId: string,
  patch: Partial<VfxActionAsset>,
): Promise<{ asset: VfxActionAsset }> {
  return reqJson(
    `/api/projects/${encodeURIComponent(projectName)}/vfx-action-assets/${encodeURIComponent(assetId)}`,
    {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(patch),
    },
  )
}

export async function deleteVfxActionAssetApi(
  projectName: string,
  assetId: string,
): Promise<{ ok: true }> {
  return reqJson(
    `/api/projects/${encodeURIComponent(projectName)}/vfx-action-assets/${encodeURIComponent(assetId)}`,
    { method: 'DELETE' },
  )
}

export async function setProjectMartialStylesApi(
  projectName: string,
  styles: string[],
): Promise<{ styles: string[] }> {
  return reqJson(`/api/projects/${encodeURIComponent(projectName)}/martial-arts-styles`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ styles }),
  })
}

export async function importCaseToVfxActionApi(
  projectName: string,
  payload: {
    caseId?: string
    kind: VfxActionKind
    name?: string
    category?: string
    mediaType?: 'video' | 'image'
    mediaUrl?: string
    posterUrl?: string
    prompt?: string
    durationSec?: number
    martialStyle?: string
  },
): Promise<{ asset: VfxActionAsset }> {
  return reqJson(`/api/projects/${encodeURIComponent(projectName)}/vfx-action-assets/import-case`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  })
}

export async function listImportableActionSourcesApi(projectName: string): Promise<{
  depthCaptures: ImportableActionSource[]
  whiteboxPrevis: ImportableActionSource[]
}> {
  return reqJson(`/api/projects/${encodeURIComponent(projectName)}/vfx-action-assets/import-sources`)
}

export async function importDepthCaptureToActionApi(
  projectName: string,
  payload: {
    jobId?: string
    mediaUrl?: string
    name?: string
    martialStyle?: string
    tempo?: string
    prompt?: string
  },
): Promise<{ asset: VfxActionAsset }> {
  return reqJson(`/api/projects/${encodeURIComponent(projectName)}/vfx-action-assets/import-depth`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  })
}

export async function importWhiteboxToActionApi(
  projectName: string,
  payload: {
    shotId?: string
    shotNo?: string
    mediaUrl: string
    posterUrl?: string
    name?: string
    martialStyle?: string
    tempo?: string
    prompt?: string
  },
): Promise<{ asset: VfxActionAsset }> {
  return reqJson(`/api/projects/${encodeURIComponent(projectName)}/vfx-action-assets/import-whitebox`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  })
}

export async function uploadVfxActionMediaApi(
  projectName: string,
  file: File,
): Promise<{ mediaType: 'video' | 'image'; mediaUrl: string; filename: string }> {
  const fd = new FormData()
  fd.append('file', file)
  return reqJson(`/api/projects/${encodeURIComponent(projectName)}/vfx-action-assets/upload`, {
    method: 'POST',
    body: fd,
  })
}

export interface PublicVfxActionPackItem {
  id: string
  kind: VfxActionKind
  name: string
  category: string
  tags: string[]
  martialStyle?: string
  sourceType: string
  license?: string
  mediaUrl: string
  posterUrl?: string
  prompt: string
  description?: string
  duration?: number
}

export async function listPublicVfxActionPacksApi(params?: {
  kind?: VfxActionKind
  category?: string
  q?: string
}): Promise<{
  summary: Record<string, unknown>
  categories: string[]
  items: PublicVfxActionPackItem[]
}> {
  const qs = new URLSearchParams()
  if (params?.kind) qs.set('kind', params.kind)
  if (params?.category) qs.set('category', params.category)
  if (params?.q) qs.set('q', params.q)
  const suffix = qs.toString() ? `?${qs.toString()}` : ''
  return reqJson(`/api/vfx-action-packs${suffix}`)
}

export async function importPackItemToVfxActionApi(
  projectName: string,
  payload: { packId: string; kind?: VfxActionKind },
): Promise<{ asset: VfxActionAsset }> {
  return reqJson(`/api/projects/${encodeURIComponent(projectName)}/vfx-action-assets/import-pack`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  })
}

export function publicPackToVfxActionAsset(item: PublicVfxActionPackItem): VfxActionAsset {
  return {
    id: `public:${item.id}`,
    projectId: '__public__',
    kind: item.kind,
    name: item.name,
    category: item.category || '',
    mediaType: 'video',
    mediaUrl: item.mediaUrl || '',
    posterUrl: item.posterUrl || '',
    prompt: item.prompt || item.description || '',
    sourceType: 'public_pack',
    sourceCaseId: item.id,
    colorHex: '',
    intensity: 'normal',
    martialStyle: item.martialStyle || '',
    tempo: '',
    choreoPhases: { setup: '', action: '', follow: '' },
    tags: Array.isArray(item.tags) ? item.tags : [],
    durationSec: typeof item.duration === 'number' ? item.duration : 0,
    meta: {
      license: item.license || '',
      description: item.description || '',
    },
    createdAt: '',
    updatedAt: '',
    isPublic: true,
  }
}
