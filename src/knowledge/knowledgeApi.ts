import type { KnowledgeDoc } from '../api'

/**
 * 知识库文档在线预览 / 在线编辑接口封装。
 *
 * 复用与主站一致的同源 Cookie 鉴权（`credentials: 'include'`），
 * 兼容服务端返回 `{ ok, doc: {...} }` 或顶层直接铺平文档字段两种格式。
 */

export type KnowledgeDocListItem = KnowledgeDoc & {
  id?: string
  docId?: string
  size?: number
  updatedAt?: string
  mimeType?: string
}

export interface KnowledgeDocDetail {
  id: string
  title: string
  content: string
  size?: number
  wordCount?: number
  updatedAt?: string
  location?: string
  mimeType?: string
  editable?: boolean
}

export interface UpdateKnowledgeDocBody {
  content: string
  title?: string
}

export class KnowledgeDocApiError extends Error {
  status: number
  code: string

  constructor(message: string, status = 0, code = '') {
    super(message)
    this.name = 'KnowledgeDocApiError'
    this.status = status
    this.code = code
  }
}

type RawDocPayload = Record<string, unknown>

function isRecord(value: unknown): value is RawDocPayload {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function pickString(...candidates: unknown[]): string {
  for (const item of candidates) {
    if (typeof item === 'string' && item.trim()) return item
  }
  return ''
}

function pickContent(...candidates: unknown[]): string {
  for (const item of candidates) {
    if (typeof item === 'string') return item
  }
  return ''
}

function pickNumber(...candidates: unknown[]): number | undefined {
  for (const item of candidates) {
    if (typeof item === 'number' && Number.isFinite(item) && item >= 0) {
      return item
    }
    if (typeof item === 'string' && item.trim() !== '') {
      const n = Number(item)
      if (Number.isFinite(n) && n >= 0) return n
    }
  }
  return undefined
}

function pickUpdatedAt(...candidates: unknown[]): string | undefined {
  for (const item of candidates) {
    if (typeof item === 'string' && item.trim()) return item.trim()
    if (typeof item === 'number' && Number.isFinite(item) && item > 0) {
      const ms = item < 1e12 ? item * 1000 : item
      return new Date(ms).toISOString()
    }
  }
  return undefined
}

function normalizeDocResponse(
  raw: RawDocPayload,
  fallback: { id: string; title?: string; content?: string },
): KnowledgeDocDetail {
  const nested = isRecord(raw.doc)
    ? raw.doc
    : isRecord(raw.document)
      ? raw.document
      : isRecord(raw.data)
        ? raw.data
        : null
  const src = nested ?? raw

  const id = pickString(src.id, src.docId, src.location, raw.id, raw.docId, raw.location, fallback.id)
  const title = pickString(src.title, src.name, raw.title, raw.name, fallback.title, id)
  const content = pickContent(
    src.content,
    src.text,
    src.pageContent,
    raw.content,
    raw.text,
    raw.pageContent,
    fallback.content,
  )
  const size = pickNumber(src.size, src.sizeBytes, src.bytes, raw.size, raw.sizeBytes)
  const wordCount = pickNumber(src.wordCount, raw.wordCount)
  const updatedAt = pickUpdatedAt(
    src.updatedAt,
    src.updated_at,
    src.modifiedAt,
    src.published,
    raw.updatedAt,
    raw.updated_at,
  )
  const location = pickString(src.location, src.docpath, raw.location, raw.docpath) || undefined
  const mimeType = pickString(src.mimeType, src.mime, raw.mimeType) || undefined
  const editable =
    typeof src.editable === 'boolean'
      ? src.editable
      : typeof raw.editable === 'boolean'
        ? raw.editable
        : undefined

  return {
    id,
    title,
    content,
    size,
    wordCount,
    updatedAt,
    location,
    mimeType,
    editable,
  }
}

async function fetchKnowledgeDocJson(
  path: string,
  init?: RequestInit,
  fallbackMessage = '知识库文档请求失败',
): Promise<RawDocPayload> {
  let res: Response
  try {
    res = await fetch(path, { ...init, credentials: 'include' })
  } catch {
    throw new KnowledgeDocApiError('无法连接到本地服务，请检查服务是否正在运行', 0, 'network_error')
  }

  let parsed: unknown = null
  try {
    parsed = await res.json()
  } catch {
    parsed = null
  }

  const obj = isRecord(parsed) ? parsed : {}
  if (!res.ok || obj.ok === false) {
    const msg =
      pickString(obj.message, obj.error) || `${fallbackMessage}（HTTP ${res.status}）`
    const code = pickString(obj.code)
    throw new KnowledgeDocApiError(msg, res.status, code)
  }

  if (!isRecord(parsed)) {
    throw new KnowledgeDocApiError(`服务返回了非预期响应（HTTP ${res.status}）`, res.status)
  }

  return parsed
}

/**
 * 从文档列表项提取候选文档标识（优先 location，其次 docId / id）。
 */
export function resolveKnowledgeDocIds(doc: KnowledgeDocListItem): {
  primaryId: string
  fallbackId: string
} {
  const candidates = [doc.location, doc.docId, doc.id, doc.title]
    .map((v) => String(v || '').trim())
    .filter(Boolean)
  const unique = Array.from(new Set(candidates))
  return {
    primaryId: unique[0] || '',
    fallbackId: unique[1] && unique[1] !== doc.title ? unique[1] : '',
  }
}

/**
 * 读取知识库单个文档的正文与元信息。
 * GET /api/knowledge/workspaces/:slug/docs/:docId
 */
export async function getKnowledgeDocApi(
  slug: string,
  docId: string,
): Promise<KnowledgeDocDetail> {
  const safeSlug = String(slug || '').trim()
  const safeDocId = String(docId || '').trim()
  if (!safeSlug) throw new KnowledgeDocApiError('缺少知识库标识（slug）', 400)
  if (!safeDocId) throw new KnowledgeDocApiError('缺少文档标识（docId）', 400)

  const path = `/api/knowledge/workspaces/${encodeURIComponent(safeSlug)}/docs/${encodeURIComponent(safeDocId)}`
  const raw = await fetchKnowledgeDocJson(path, { method: 'GET' }, '读取文档内容失败')
  return normalizeDocResponse(raw, { id: safeDocId })
}

/**
 * 更新知识库单个文档内容并触发服务端重建索引。
 * PUT /api/knowledge/workspaces/:slug/docs/:docId
 */
export async function updateKnowledgeDocApi(
  slug: string,
  docId: string,
  body: UpdateKnowledgeDocBody,
): Promise<KnowledgeDocDetail> {
  const safeSlug = String(slug || '').trim()
  const safeDocId = String(docId || '').trim()
  if (!safeSlug) throw new KnowledgeDocApiError('缺少知识库标识（slug）', 400)
  if (!safeDocId) throw new KnowledgeDocApiError('缺少文档标识（docId）', 400)

  const payload: UpdateKnowledgeDocBody = { content: body.content }
  if (body.title !== undefined) payload.title = body.title

  const path = `/api/knowledge/workspaces/${encodeURIComponent(safeSlug)}/docs/${encodeURIComponent(safeDocId)}`
  const raw = await fetchKnowledgeDocJson(
    path,
    {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    },
    '保存文档失败',
  )
  return normalizeDocResponse(raw, {
    id: safeDocId,
    title: body.title,
    content: body.content,
  })
}
