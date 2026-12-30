export type PromptCaseMediaType = 'video' | 'image' | 'music' | 'audio'

export type PromptCaseRefKind = 'image_ref' | 'video_ref_image' | 'ref_audio' | 'ref_video'

export type PromptCaseRefAsset = {
  kind: PromptCaseRefKind
  label: string
  url: string
  raw_url?: string
}

export type PromptCaseCategory = {
  id: string
  slug: string
  name: string
  sort_order: number
  case_count: number
  created_at?: number
  updated_at?: number
}

export type PromptCaseItem = {
  id: string
  category_id: string | null
  category_name: string
  category_slug: string
  title: string
  media_type: PromptCaseMediaType
  media_url: string
  raw_media_url?: string
  cover_url: string
  raw_cover_url?: string
  duration_sec: number | null
  aspect_ratio: string
  resolution: string
  tags: string[]
  video_prompt: string
  image_prompt: string
  ref_assets: PromptCaseRefAsset[]
  source_url: string
  model_hint: string
  created_at: number
  updated_at: number
}

export type PromptCaseListResponse = {
  ok: boolean
  items: PromptCaseItem[]
  total: number
  page: number
  pageSize: number
  mediaBaseUrl?: string
}

export type PromptCaseInput = {
  category_id?: string | null
  title: string
  media_type: PromptCaseMediaType
  media_url: string
  cover_url?: string
  duration_sec?: number | null
  aspect_ratio?: string
  resolution?: string
  tags?: string[]
  video_prompt?: string
  image_prompt?: string
  ref_assets?: Array<{ kind: PromptCaseRefKind; label: string; url: string }>
  source_url?: string
  model_hint?: string
}

async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    credentials: 'include',
    ...init,
    headers: {
      ...(init?.body && typeof init.body === 'string' ? { 'Content-Type': 'application/json' } : {}),
      ...(init?.headers || {}),
    },
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok || data?.ok === false) {
    throw new Error(data?.error || data?.message || `请求失败 (${res.status})`)
  }
  return data as T
}

export async function fetchPromptCaseCategories(type?: PromptCaseMediaType | ''): Promise<{
  categories: PromptCaseCategory[]
  totalCount: number
}> {
  const qs = type ? `?mediaType=${encodeURIComponent(type)}` : ''
  const data = await requestJson<{
    ok: boolean
    categories: PromptCaseCategory[]
    totalCount: number
  }>(`/api/prompt-cases/categories${qs}`)
  return {
    categories: data.categories || [],
    totalCount: Number(data.totalCount || 0),
  }
}

export async function fetchPromptCases(params: {
  q?: string
  type?: PromptCaseMediaType | ''
  categoryId?: string
  page?: number
  pageSize?: number
}): Promise<PromptCaseListResponse> {
  const sp = new URLSearchParams()
  if (params.q?.trim()) sp.set('q', params.q.trim())
  if (params.type) sp.set('type', params.type)
  if (params.categoryId) sp.set('categoryId', params.categoryId)
  if (params.page) sp.set('page', String(params.page))
  if (params.pageSize) sp.set('pageSize', String(params.pageSize))
  const qs = sp.toString()
  return requestJson<PromptCaseListResponse>(`/api/prompt-cases${qs ? `?${qs}` : ''}`)
}

export async function fetchPromptCaseDetail(id: string): Promise<PromptCaseItem> {
  const data = await requestJson<{ ok: boolean; item: PromptCaseItem }>(
    `/api/prompt-cases/${encodeURIComponent(id)}`,
  )
  return data.item
}

export async function createPromptCaseCategory(input: {
  name: string
  slug?: string
  sort_order?: number
}): Promise<PromptCaseCategory> {
  const data = await requestJson<{ ok: boolean; category: PromptCaseCategory }>(
    '/api/admin/prompt-cases/categories',
    {
      method: 'POST',
      body: JSON.stringify(input),
    },
  )
  return data.category
}

export async function updatePromptCaseCategory(
  id: string,
  input: { name?: string; slug?: string; sort_order?: number },
): Promise<PromptCaseCategory> {
  const data = await requestJson<{ ok: boolean; category: PromptCaseCategory }>(
    `/api/admin/prompt-cases/categories/${encodeURIComponent(id)}`,
    {
      method: 'PUT',
      body: JSON.stringify(input),
    },
  )
  return data.category
}

export async function reorderPromptCaseCategories(ids: string[]): Promise<void> {
  await requestJson('/api/admin/prompt-cases/categories/reorder', {
    method: 'PUT',
    body: JSON.stringify({ ids }),
  })
}

export async function deletePromptCaseCategory(id: string, moveToCategoryId?: string): Promise<void> {
  const qs = moveToCategoryId ? `?moveToCategoryId=${encodeURIComponent(moveToCategoryId)}` : ''
  await requestJson(`/api/admin/prompt-cases/categories/${encodeURIComponent(id)}${qs}`, {
    method: 'DELETE',
  })
}

export async function createPromptCase(input: PromptCaseInput): Promise<PromptCaseItem> {
  const data = await requestJson<{ ok: boolean; item: PromptCaseItem }>('/api/admin/prompt-cases', {
    method: 'POST',
    body: JSON.stringify(input),
  })
  return data.item
}

export async function updatePromptCase(id: string, input: Partial<PromptCaseInput>): Promise<PromptCaseItem> {
  const data = await requestJson<{ ok: boolean; item: PromptCaseItem }>(
    `/api/admin/prompt-cases/${encodeURIComponent(id)}`,
    {
      method: 'PUT',
      body: JSON.stringify(input),
    },
  )
  return data.item
}

export async function deletePromptCase(id: string): Promise<void> {
  await requestJson(`/api/admin/prompt-cases/${encodeURIComponent(id)}`, {
    method: 'DELETE',
  })
}

export async function uploadPromptCaseMedia(file: File): Promise<{
  url: string
  raw_url: string
  size: number
  mimeType: string
}> {
  const res = await fetch('/api/admin/prompt-cases/upload', {
    method: 'POST',
    credentials: 'include',
    headers: {
      'Content-Type': file.type || 'application/octet-stream',
      'X-File-Name': encodeURIComponent(file.name || 'upload.bin'),
    },
    body: file,
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok || data?.ok === false) {
    throw new Error(data?.error || `上传失败 (${res.status})`)
  }
  return {
    url: data.url,
    raw_url: data.raw_url || data.url,
    size: Number(data.size || 0),
    mimeType: String(data.mimeType || ''),
  }
}
