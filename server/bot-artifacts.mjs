/**
 * 通用 Artifact 存储与管理（P2 核心）。
 *
 * 支持 HTML / Markdown / JSON 表格 / 图表配置（chart）/ 纯文本 / JSON 等交付物，
 * 支持关联 Item / Session / Group，提供大小与 MIME/格式安全校验、CRUD、筛选与预览读取。
 */
import crypto from 'node:crypto'
import {
  deleteBotArtifactRow,
  getBotArtifactRow,
  insertBotArtifactRow,
  listBotArtifactRows,
  updateBotArtifactRow,
} from './bot-db.mjs'
import { publishBotEvent } from './bot-event-bus.mjs'

export const MAX_ARTIFACT_BYTES = 2 * 1024 * 1024 // 2 MiB

export const ARTIFACT_KIND_SPECS = {
  html: {
    defaultMime: 'text/html; charset=utf-8',
    allowedMimes: ['text/html', 'application/xhtml+xml'],
  },
  markdown: {
    defaultMime: 'text/markdown; charset=utf-8',
    allowedMimes: ['text/markdown', 'text/x-markdown', 'text/plain'],
  },
  json_table: {
    defaultMime: 'application/json; charset=utf-8',
    allowedMimes: ['application/json', 'text/json'],
  },
  chart: {
    defaultMime: 'application/json; charset=utf-8',
    allowedMimes: ['application/json', 'text/json'],
  },
  json: {
    defaultMime: 'application/json; charset=utf-8',
    allowedMimes: ['application/json', 'text/json'],
  },
  text: {
    defaultMime: 'text/plain; charset=utf-8',
    allowedMimes: ['text/plain', 'text/csv'],
  },
}

const VALID_KINDS = new Set(Object.keys(ARTIFACT_KIND_SPECS))

function normalizeMimeBase(mime) {
  return String(mime || '')
    .split(';')[0]
    .trim()
    .toLowerCase()
}

function genArtifactId() {
  return `art-${Date.now().toString(36)}-${crypto.randomBytes(3).toString('hex')}`
}

function normalizeAndValidateArtifact({ kind, mimeType, content, maxBytes = MAX_ARTIFACT_BYTES }) {
  const k = String(kind || 'markdown').trim().toLowerCase()
  if (!VALID_KINDS.has(k)) {
    throw new Error(`不支持的 Artifact 类型：${kind}（允许：${Array.from(VALID_KINDS).join(', ')}）`)
  }
  const spec = ARTIFACT_KIND_SPECS[k]

  let finalMime = String(mimeType || '').trim() || spec.defaultMime
  const mimeBase = normalizeMimeBase(finalMime)
  if (!spec.allowedMimes.includes(mimeBase)) {
    throw new Error(`MIME 类型 ${finalMime} 与 Artifact 类型 ${k} 不匹配`)
  }

  let textContent = ''
  if (content === null || content === undefined) {
    textContent = ''
  } else if (typeof content === 'string') {
    textContent = content
  } else if (typeof content === 'object') {
    textContent = JSON.stringify(content, null, 2)
  } else {
    textContent = String(content)
  }

  const sizeBytes = Buffer.byteLength(textContent, 'utf8')
  if (sizeBytes > maxBytes) {
    throw new Error(`Artifact 内容超过大小限制（${sizeBytes} > ${maxBytes} bytes）`)
  }

  if (k === 'json_table' || k === 'chart' || k === 'json') {
    if (!textContent.trim()) {
      throw new Error(`Artifact 类型 ${k} 内容不能为空`)
    }
    let parsed
    try {
      parsed = JSON.parse(textContent)
    } catch (err) {
      throw new Error(`Artifact 类型 ${k} 必须是合法 JSON：${err instanceof Error ? err.message : String(err)}`)
    }
    if (k === 'json_table') {
      const isValidTable =
        Array.isArray(parsed) ||
        (parsed && typeof parsed === 'object' && (Array.isArray(parsed.rows) || Array.isArray(parsed.columns)))
      if (!isValidTable) {
        throw new Error('json_table Artifact 必须是数组或包含 columns/rows 的对象')
      }
    }
    if (k === 'chart') {
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new Error('chart Artifact 必须是图表配置 JSON 对象')
      }
    }
  }

  return {
    kind: k,
    mimeType: finalMime,
    content: textContent,
    sizeBytes,
  }
}

export function createBotArtifact({
  title,
  kind = 'markdown',
  mimeType = '',
  content = '',
  summary = '',
  metadata = {},
  itemId = null,
  sessionId = '',
  groupId = '',
  createdBy = 'system',
} = {}) {
  const cleanTitle = String(title || '').trim()
  if (!cleanTitle) {
    throw new Error('Artifact 标题（title）不能为空')
  }
  const validated = normalizeAndValidateArtifact({ kind, mimeType, content })
  const id = genArtifactId()
  const artifact = insertBotArtifactRow({
    id,
    title: cleanTitle,
    kind: validated.kind,
    mimeType: validated.mimeType,
    content: validated.content,
    sizeBytes: validated.sizeBytes,
    summary: String(summary || ''),
    metadata: metadata && typeof metadata === 'object' ? metadata : {},
    itemId: itemId != null && itemId !== '' ? Number(itemId) : null,
    sessionId: String(sessionId || ''),
    groupId: String(groupId || ''),
    createdBy: String(createdBy || 'system'),
  })

  publishBotEvent({
    eventType: 'artifact.created',
    itemId: artifact.itemId,
    sessionId: artifact.sessionId,
    payload: {
      artifactId: artifact.id,
      title: artifact.title,
      kind: artifact.kind,
      groupId: artifact.groupId,
      sizeBytes: artifact.sizeBytes,
    },
  })

  return artifact
}

export function getBotArtifact(id, { includeContent = true } = {}) {
  return getBotArtifactRow(id, { includeContent })
}

export function listBotArtifacts({
  kind = '',
  itemId = null,
  sessionId = '',
  groupId = '',
  includeContent = false,
  limit = 100,
  offset = 0,
} = {}) {
  return listBotArtifactRows({ kind, itemId, sessionId, groupId, includeContent, limit, offset })
}

export function updateBotArtifact(id, patch = {}) {
  const existing = getBotArtifactRow(id, { includeContent: true })
  if (!existing) return null

  const nextKind = patch.kind !== undefined ? patch.kind : existing.kind
  const nextMime = patch.mimeType !== undefined ? patch.mimeType : patch.kind !== undefined ? '' : existing.mimeType
  const nextContent = patch.content !== undefined ? patch.content : existing.content
  const validated = normalizeAndValidateArtifact({
    kind: nextKind,
    mimeType: nextMime,
    content: nextContent,
  })

  const nextTitle = patch.title !== undefined ? String(patch.title).trim() : existing.title
  if (!nextTitle) throw new Error('Artifact 标题（title）不能为空')

  const updated = updateBotArtifactRow(id, {
    title: nextTitle,
    kind: validated.kind,
    mimeType: validated.mimeType,
    content: validated.content,
    sizeBytes: validated.sizeBytes,
    summary: patch.summary !== undefined ? String(patch.summary) : existing.summary,
    metadata: patch.metadata !== undefined ? patch.metadata : existing.metadata,
    itemId: patch.itemId !== undefined ? patch.itemId : existing.itemId,
    sessionId: patch.sessionId !== undefined ? patch.sessionId : existing.sessionId,
    groupId: patch.groupId !== undefined ? patch.groupId : existing.groupId,
  })

  publishBotEvent({
    eventType: 'artifact.updated',
    itemId: updated.itemId,
    sessionId: updated.sessionId,
    payload: {
      artifactId: updated.id,
      title: updated.title,
      kind: updated.kind,
      sizeBytes: updated.sizeBytes,
    },
  })

  return updated
}

export function deleteBotArtifact(id) {
  const existing = getBotArtifactRow(id, { includeContent: false })
  if (!existing) return false
  const ok = deleteBotArtifactRow(id)
  if (ok) {
    publishBotEvent({
      eventType: 'artifact.deleted',
      itemId: existing.itemId,
      sessionId: existing.sessionId,
      payload: { artifactId: existing.id, title: existing.title },
    })
  }
  return ok
}

/**
 * 读取 Artifact 预览内容与渲染元信息（对 JSON 表格/图表自动解析 parsed 字段，对 HTML 提供沙箱建议）。
 */
export function getBotArtifactPreview(id) {
  const artifact = getBotArtifactRow(id, { includeContent: true })
  if (!artifact) return null

  const preview = {
    id: artifact.id,
    title: artifact.title,
    kind: artifact.kind,
    mimeType: artifact.mimeType,
    sizeBytes: artifact.sizeBytes,
    summary: artifact.summary,
    content: artifact.content,
    parsed: null,
    sandbox: artifact.kind === 'html' ? 'allow-scripts' : '',
    updatedAt: artifact.updatedAt,
  }

  if (artifact.kind === 'json_table' || artifact.kind === 'chart' || artifact.kind === 'json') {
    try {
      preview.parsed = JSON.parse(artifact.content)
    } catch {
      preview.parsed = null
    }
  }
  return preview
}
