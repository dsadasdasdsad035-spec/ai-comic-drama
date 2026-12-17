/**
 * 通用 Artifact 存储与管理（P2 核心 + 交付物同步落盘与元信息增强）。
 *
 * 支持 HTML / Markdown / JSON 表格 / 图表配置（chart）/ 纯文本 / JSON / 外部文件（file）等交付物，
 * 支持关联 Item / Session / Group，提供大小与 MIME/格式安全校验、同步/懒落盘、CRUD、筛选与预览读取。
 */
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import {
  clearBotArtifactRows,
  deleteBotArtifactRow,
  getBotArtifactRow,
  insertBotArtifactRow,
  listBotArtifactRows,
  updateBotArtifactRow,
} from './bot-db.mjs'
import { publishBotEvent } from './bot-event-bus.mjs'
import { resolveStateRoot } from './paths.mjs'

export const MAX_ARTIFACT_BYTES = 2 * 1024 * 1024 // 2 MiB
export const MAX_DISK_TEXT_PREVIEW_BYTES = 512 * 1024 // 512 KiB
export const DISK_TEXT_TRUNCATED_NOTICE =
  '\n\n...（文件超过 512KB，已截断预览，请点击下载或打开原文件查看完整内容）'

const TEXT_ARTIFACT_TYPES = new Set([
  'markdown',
  'html',
  'json',
  'json_table',
  'chart',
  'code',
  'text',
  'csv',
  'table',
])

const TEXT_FILE_EXTS = new Set([
  'md',
  'markdown',
  'html',
  'htm',
  'json',
  'txt',
  'log',
  'csv',
  'tsv',
  'ts',
  'tsx',
  'js',
  'jsx',
  'mjs',
  'cjs',
  'py',
  'css',
  'scss',
  'less',
  'yml',
  'yaml',
  'xml',
  'sh',
  'bash',
  'zsh',
  'sql',
  'ini',
  'toml',
  'env',
  'conf',
  'cfg',
  'vue',
  'svelte',
  'go',
  'rs',
  'java',
  'kt',
  'swift',
  'c',
  'cc',
  'cpp',
  'h',
  'hpp',
  'rb',
  'php',
])

const TEXT_MIME_BASES = new Set([
  'application/json',
  'text/json',
  'application/xml',
  'application/xhtml+xml',
  'application/javascript',
  'application/x-javascript',
  'application/typescript',
  'application/x-yaml',
  'application/yaml',
  'application/sql',
  'application/x-sh',
])

export const MIME_BY_EXT = {
  md: 'text/markdown; charset=utf-8',
  markdown: 'text/markdown; charset=utf-8',
  html: 'text/html; charset=utf-8',
  htm: 'text/html; charset=utf-8',
  json: 'application/json; charset=utf-8',
  csv: 'text/csv; charset=utf-8',
  tsv: 'text/tab-separated-values; charset=utf-8',
  txt: 'text/plain; charset=utf-8',
  log: 'text/plain; charset=utf-8',
  mp4: 'video/mp4',
  webm: 'video/webm',
  mov: 'video/quicktime',
  mp3: 'audio/mpeg',
  wav: 'audio/wav',
  m4a: 'audio/mp4',
  aac: 'audio/aac',
  ogg: 'audio/ogg',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  gif: 'image/gif',
  svg: 'image/svg+xml',
  pdf: 'application/pdf',
  doc: 'application/msword',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xls: 'application/vnd.ms-excel',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  ppt: 'application/vnd.ms-powerpoint',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
}

export const ARTIFACT_KIND_SPECS = {
  html: {
    defaultMime: 'text/html; charset=utf-8',
    defaultExt: 'html',
    allowedMimes: ['text/html', 'application/xhtml+xml'],
  },
  markdown: {
    defaultMime: 'text/markdown; charset=utf-8',
    defaultExt: 'md',
    allowedMimes: ['text/markdown', 'text/x-markdown', 'text/plain'],
  },
  json_table: {
    defaultMime: 'application/json; charset=utf-8',
    defaultExt: 'json',
    allowedMimes: ['application/json', 'text/json'],
  },
  chart: {
    defaultMime: 'application/json; charset=utf-8',
    defaultExt: 'json',
    allowedMimes: ['application/json', 'text/json'],
  },
  json: {
    defaultMime: 'application/json; charset=utf-8',
    defaultExt: 'json',
    allowedMimes: ['application/json', 'text/json'],
  },
  text: {
    defaultMime: 'text/plain; charset=utf-8',
    defaultExt: 'txt',
    allowedMimes: ['text/plain', 'text/csv', 'text/tab-separated-values'],
  },
  file: {
    defaultMime: 'application/octet-stream',
    defaultExt: 'bin',
    allowedMimes: null, // 任意 MIME
  },
}

const VALID_KINDS = new Set(Object.keys(ARTIFACT_KIND_SPECS))

function normalizeMimeBase(mime) {
  return String(mime || '')
    .split(';')[0]
    .trim()
    .toLowerCase()
}

export const DELIVERABLE_FILE_EXTS = new Set(Object.keys(MIME_BY_EXT))

export function isDeliverableFileExt(extOrPath) {
  const raw = String(extOrPath || '').trim()
  if (!raw) return false
  const ext = raw.includes('.') ? path.extname(raw).slice(1).toLowerCase() : raw.replace(/^\./, '').toLowerCase()
  return Boolean(ext && DELIVERABLE_FILE_EXTS.has(ext))
}

export function inferArtifactKindForFile(filePath) {
  const ext = path.extname(String(filePath || '')).slice(1).toLowerCase()
  if (ext === 'html' || ext === 'htm') return 'html'
  if (ext === 'md' || ext === 'markdown') return 'markdown'
  if (ext === 'json') return 'json'
  return 'file'
}

export function findBotArtifactByFilePath({ groupId = '', filePath = '' } = {}) {
  const target = String(filePath || '').trim()
  if (!target) return null
  const normalizedTarget = path.resolve(target)
  const rows = listBotArtifacts({ groupId, includeContent: false, limit: 500 })
  return (
    rows.find((a) => {
      const candidate = String(a?.metadata?.filePath || a?.filePath || '').trim()
      return candidate && path.resolve(candidate) === normalizedTarget
    }) || null
  )
}

export function mimeTypeForExt(extOrPath, fallback = 'application/octet-stream') {
  const raw = String(extOrPath || '').trim()
  if (!raw) return fallback
  const ext = raw.includes('.') ? path.extname(raw).slice(1).toLowerCase() : raw.replace(/^\./, '').toLowerCase()
  return MIME_BY_EXT[ext] || fallback
}

function defaultExtForArtifact(kind, mimeType) {
  const mimeBase = normalizeMimeBase(mimeType)
  if (mimeBase === 'text/csv') return 'csv'
  if (mimeBase === 'text/tab-separated-values') return 'tsv'
  if (mimeBase === 'text/html') return 'html'
  if (mimeBase === 'text/markdown' || mimeBase === 'text/x-markdown') return 'md'
  if (mimeBase === 'application/json' || mimeBase === 'text/json') return 'json'
  const spec = ARTIFACT_KIND_SPECS[kind]
  return spec?.defaultExt || 'txt'
}

/** 获取交付物总落盘目录：<stateRoot>/artifacts */
export function getBotArtifactsRoot(appRoot) {
  return path.join(resolveStateRoot(appRoot), 'artifacts')
}

/** 清理非法文件名字符，避免路径穿越 */
export function sanitizeArtifactFilename(rawName, { kind = 'markdown', mimeType = '' } = {}) {
  const fallbackExt = defaultExtForArtifact(kind, mimeType)
  const base = path.basename(String(rawName || '').replace(/\\/g, '/'))
  const cleaned = base
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .replace(/[<>:"/\\|?*]/g, '_')
    .replace(/\.\.+/g, '_')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^\.+|\.+$/g, '')

  let name = cleaned || 'artifact'
  const parsed = path.parse(name)
  let stem = (parsed.name || 'artifact').trim().slice(0, 80)
  let ext = (parsed.ext || '').replace(/[^a-zA-Z0-9.]/g, '').toLowerCase()
  if (!ext || ext === '.') {
    ext = `.${fallbackExt}`
  }
  if (!stem) stem = 'artifact'
  return `${stem}${ext}`
}

function safeArtifactIdSegment(id) {
  const clean = String(id || '')
    .trim()
    .replace(/[^a-zA-Z0-9._-]/g, '_')
    .replace(/^\.+|\.+$/g, '')
  if (!clean || clean === '.' || clean === '..') {
    throw new Error(`非法 Artifact ID：${id}`)
  }
  return clean
}

function managedArtifactPath(id, filename) {
  const root = getBotArtifactsRoot()
  const safeId = safeArtifactIdSegment(id)
  const safeName = path.basename(String(filename || 'artifact.txt'))
  const full = path.resolve(root, safeId, safeName)
  const rel = path.relative(root, full)
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new Error(`Artifact 落盘路径越界：${id}/${filename}`)
  }
  return full
}

function resolveLinkedFile(metadata) {
  const raw = metadata && typeof metadata === 'object' ? String(metadata.filePath || '').trim() : ''
  if (!raw) return null
  const resolved = path.isAbsolute(raw) ? path.resolve(raw) : path.resolve(process.cwd(), raw)
  try {
    const stat = fs.statSync(resolved)
    if (stat.isFile()) {
      return {
        filePath: resolved,
        filename: path.basename(resolved),
        sizeBytes: stat.size,
        mimeType: mimeTypeForExt(resolved, ''),
      }
    }
  } catch {
    // 文件不存在时回退托管落盘
  }
  return null
}

function resolveArtifactFileMeta(artifact) {
  if (!artifact) return null
  const linked = resolveLinkedFile(artifact.metadata)
  if (linked) {
    return {
      filePath: linked.filePath,
      filename: linked.filename,
      mimeType: linked.mimeType || artifact.mimeType || 'application/octet-stream',
      sizeBytes: linked.sizeBytes,
      isExternal: true,
    }
  }
  const preferredName =
    (artifact.metadata && typeof artifact.metadata === 'object' && artifact.metadata.filename) ||
    artifact.title ||
    artifact.id
  const filename = sanitizeArtifactFilename(preferredName, {
    kind: artifact.kind,
    mimeType: artifact.mimeType,
  })
  const filePath = managedArtifactPath(artifact.id, filename)
  let sizeBytes = Number(artifact.sizeBytes || 0)
  try {
    const stat = fs.statSync(filePath)
    if (stat.isFile()) {
      sizeBytes = stat.size
    }
  } catch {
    // 尚未落盘，保留数据库中的 sizeBytes
  }
  const mimeType = artifact.mimeType || mimeTypeForExt(filename, 'application/octet-stream')
  return {
    filePath,
    filename,
    mimeType,
    sizeBytes,
    isExternal: false,
  }
}

function enrichArtifact(artifact) {
  if (!artifact) return null
  const meta = resolveArtifactFileMeta(artifact)
  return {
    ...artifact,
    filePath: meta.filePath,
    filename: meta.filename,
    mimeType: meta.mimeType,
    sizeBytes: meta.sizeBytes,
  }
}

function writeManagedArtifactFile(artifact) {
  const meta = resolveArtifactFileMeta(artifact)
  if (!meta || meta.isExternal) return meta
  fs.mkdirSync(path.dirname(meta.filePath), { recursive: true })
  fs.writeFileSync(meta.filePath, String(artifact.content ?? ''), 'utf8')
  try {
    meta.sizeBytes = fs.statSync(meta.filePath).size
  } catch {
    // ignore
  }
  return meta
}

function genArtifactId() {
  return `art-${Date.now().toString(36)}-${crypto.randomBytes(3).toString('hex')}`
}

function normalizeAndValidateArtifact({ kind, mimeType, content, metadata = {}, maxBytes = MAX_ARTIFACT_BYTES }) {
  const rawKind = String(kind || 'markdown').trim().toLowerCase()
  const linked = resolveLinkedFile(metadata)
  const k = rawKind === 'file' && linked ? 'text' : rawKind
  if (!VALID_KINDS.has(k) || k === 'file') {
    throw new Error(`不支持的 Artifact 类型：${kind}（允许：html, markdown, json_table, chart, json, text）`)
  }
  const spec = ARTIFACT_KIND_SPECS[k]

  let finalMime = String(mimeType || '').trim()
  if (!finalMime) {
    finalMime = (linked && linked.mimeType) || spec.defaultMime
  }
  const mimeBase = normalizeMimeBase(finalMime)
  if (spec.allowedMimes && !linked && !spec.allowedMimes.includes(mimeBase)) {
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

  const sizeBytes = linked ? linked.sizeBytes : Buffer.byteLength(textContent, 'utf8')
  if (!linked && sizeBytes > maxBytes) {
    throw new Error(`Artifact 内容超过大小限制（${sizeBytes} > ${maxBytes} bytes）`)
  }

  if (!linked && (k === 'json_table' || k === 'chart' || k === 'json')) {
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
  const cleanMeta = metadata && typeof metadata === 'object' ? { ...metadata } : {}
  const validated = normalizeAndValidateArtifact({ kind, mimeType, content, metadata: cleanMeta })
  const id = genArtifactId()
  const inserted = insertBotArtifactRow({
    id,
    title: cleanTitle,
    kind: validated.kind,
    mimeType: validated.mimeType,
    content: validated.content,
    sizeBytes: validated.sizeBytes,
    summary: String(summary || ''),
    metadata: cleanMeta,
    itemId: itemId != null && itemId !== '' ? Number(itemId) : null,
    sessionId: String(sessionId || ''),
    groupId: String(groupId || ''),
    createdBy: String(createdBy || 'system'),
  })

  writeManagedArtifactFile(inserted)
  const artifact = enrichArtifact(inserted)

  publishBotEvent({
    eventType: 'artifact.created',
    itemId: artifact.itemId,
    sessionId: artifact.sessionId,
    payload: {
      artifactId: artifact.id,
      title: artifact.title,
      kind: artifact.kind,
      groupId: artifact.groupId,
      ...(artifact.metadata?.messageId != null ? { messageId: artifact.metadata.messageId } : {}),
      createdBy: artifact.createdBy,
      sizeBytes: artifact.sizeBytes,
      filename: artifact.filename,
      filePath: artifact.filePath,
    },
  })

  return artifact
}

function isTextDeliverableArtifact(artifact, rawFilePath = '') {
  if (!artifact) return false
  const filePath = String(rawFilePath || artifact.metadata?.filePath || artifact.filePath || '').trim()
  const ext = filePath ? path.extname(filePath).slice(1).toLowerCase() : ''
  if (ext && TEXT_FILE_EXTS.has(ext)) return true

  const mimeBase = normalizeMimeBase(artifact.mimeType || (filePath ? mimeTypeForExt(filePath, '') : ''))
  if (mimeBase.startsWith('text/') || TEXT_MIME_BASES.has(mimeBase)) return true

  // 已有明确的非文本扩展名或二进制 MIME（如 .pdf / .mp4 / .png），绝不按文本读取
  if (ext || (mimeBase && mimeBase !== 'application/octet-stream')) return false

  const kind = String(artifact.kind || artifact.type || '').trim().toLowerCase()
  return TEXT_ARTIFACT_TYPES.has(kind)
}

function readDiskTextContent(filePath, maxBytes = MAX_DISK_TEXT_PREVIEW_BYTES) {
  const raw = String(filePath || '').trim()
  if (!raw) return null
  const resolved = path.isAbsolute(raw) ? path.resolve(raw) : path.resolve(process.cwd(), raw)
  try {
    const stat = fs.statSync(resolved)
    if (!stat.isFile()) return null
    if (stat.size <= maxBytes) {
      return {
        content: fs.readFileSync(resolved, 'utf8'),
        truncated: false,
      }
    }
    const buf = Buffer.alloc(maxBytes)
    const fd = fs.openSync(resolved, 'r')
    let bytesRead = 0
    try {
      bytesRead = fs.readSync(fd, buf, 0, maxBytes, 0)
    } finally {
      fs.closeSync(fd)
    }
    const text = buf.subarray(0, bytesRead).toString('utf8').replace(/\uFFFD+$/, '')
    return {
      content: `${text}${DISK_TEXT_TRUNCATED_NOTICE}`,
      truncated: true,
    }
  } catch {
    return null
  }
}

function hydrateArtifactTextContentFromDisk(artifact) {
  if (!artifact) return null
  if (String(artifact.content ?? '').trim() !== '') return artifact
  const rawFilePath =
    artifact.metadata && typeof artifact.metadata === 'object' ? String(artifact.metadata.filePath || '').trim() : ''
  if (!rawFilePath) return artifact
  if (!isTextDeliverableArtifact(artifact, rawFilePath)) return artifact

  const disk = readDiskTextContent(rawFilePath)
  if (!disk) return artifact

  const nextMeta =
    disk.truncated && artifact.metadata && typeof artifact.metadata === 'object'
      ? { ...artifact.metadata, contentTruncated: true }
      : disk.truncated
        ? { contentTruncated: true }
        : artifact.metadata

  return {
    ...artifact,
    content: disk.content,
    ...(nextMeta !== artifact.metadata ? { metadata: nextMeta } : {}),
  }
}

export function getBotArtifact(id, { includeContent = true } = {}) {
  const row = getBotArtifactRow(id, { includeContent })
  const artifact = enrichArtifact(row)
  if (!artifact || !includeContent) return artifact
  return hydrateArtifactTextContentFromDisk(artifact)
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
  const rows = listBotArtifactRows({ kind, itemId, sessionId, groupId, includeContent, limit, offset })
  return rows.map((r) => enrichArtifact(r))
}

export function updateBotArtifact(id, patch = {}) {
  const existing = getBotArtifactRow(id, { includeContent: true })
  if (!existing) return null

  const nextKind = patch.kind !== undefined ? patch.kind : existing.kind
  const nextMime = patch.mimeType !== undefined ? patch.mimeType : patch.kind !== undefined ? '' : existing.mimeType
  const nextContent = patch.content !== undefined ? patch.content : existing.content
  const nextMetadata = patch.metadata !== undefined ? patch.metadata : existing.metadata
  const validated = normalizeAndValidateArtifact({
    kind: nextKind,
    mimeType: nextMime,
    content: nextContent,
    metadata: nextMetadata,
  })

  const nextTitle = patch.title !== undefined ? String(patch.title).trim() : existing.title
  if (!nextTitle) throw new Error('Artifact 标题（title）不能为空')

  const updatedRow = updateBotArtifactRow(id, {
    title: nextTitle,
    kind: validated.kind,
    mimeType: validated.mimeType,
    content: validated.content,
    sizeBytes: validated.sizeBytes,
    summary: patch.summary !== undefined ? String(patch.summary) : existing.summary,
    metadata: nextMetadata,
    itemId: patch.itemId !== undefined ? patch.itemId : existing.itemId,
    sessionId: patch.sessionId !== undefined ? patch.sessionId : existing.sessionId,
    groupId: patch.groupId !== undefined ? patch.groupId : existing.groupId,
  })

  writeManagedArtifactFile(updatedRow)
  const updated = enrichArtifact(updatedRow)

  publishBotEvent({
    eventType: 'artifact.updated',
    itemId: updated.itemId,
    sessionId: updated.sessionId,
    payload: {
      artifactId: updated.id,
      title: updated.title,
      kind: updated.kind,
      sizeBytes: updated.sizeBytes,
      filename: updated.filename,
      filePath: updated.filePath,
    },
  })

  return updated
}

export function deleteBotArtifact(id) {
  const existing = getBotArtifactRow(id, { includeContent: false })
  if (!existing) return false
  const ok = deleteBotArtifactRow(id)
  if (ok) {
    try {
      const root = path.resolve(getBotArtifactsRoot())
      const dir = path.resolve(root, safeArtifactIdSegment(existing.id))
      const rel = path.relative(root, dir)
      if (
        rel &&
        !rel.startsWith('..') &&
        !path.isAbsolute(rel) &&
        dir.startsWith(`${root}${path.sep}`) &&
        fs.existsSync(dir)
      ) {
        fs.rmSync(dir, { recursive: true, force: true })
      }
    } catch {
      // 忽略清理失败
    }
    publishBotEvent({
      eventType: 'artifact.deleted',
      itemId: existing.itemId,
      sessionId: existing.sessionId,
      payload: { artifactId: existing.id, title: existing.title },
    })
  }
  return ok
}

export function clearBotArtifacts() {
  const clearedCount = clearBotArtifactRows()
  try {
    const root = path.resolve(getBotArtifactsRoot())
    if (fs.existsSync(root)) {
      for (const entry of fs.readdirSync(root)) {
        const target = path.resolve(root, entry)
        const rel = path.relative(root, target)
        if (rel && !rel.startsWith('..') && !path.isAbsolute(rel) && target.startsWith(`${root}${path.sep}`)) {
          fs.rmSync(target, { recursive: true, force: true })
        }
      }
    }
  } catch {
    // 忽略清理失败
  }
  publishBotEvent({
    eventType: 'artifact.cleared',
    payload: { clearedCount },
  })
  return { ok: true, clearedCount }
}

/**
 * 确保 Artifact 在磁盘上有真实文件（若为历史存量尚未落盘的数据则按需懒落盘）。
 */
export function ensureBotArtifactFile(id) {
  const row = getBotArtifactRow(id, { includeContent: true })
  if (!row) return null
  const meta = resolveArtifactFileMeta(row)
  if (!meta.isExternal && !fs.existsSync(meta.filePath)) {
    writeManagedArtifactFile(row)
  }
  const artifact = enrichArtifact(row)
  return {
    artifact,
    filePath: artifact.filePath,
    filename: artifact.filename,
    mimeType: artifact.mimeType,
    sizeBytes: artifact.sizeBytes,
    isExternal: meta.isExternal,
  }
}

/**
 * 读取 Artifact 预览内容与渲染元信息（对 JSON 表格/图表自动解析 parsed 字段，对 HTML 提供沙箱建议）。
 */
export function getBotArtifactPreview(id) {
  const row = getBotArtifactRow(id, { includeContent: true })
  if (!row) return null
  const artifact = hydrateArtifactTextContentFromDisk(enrichArtifact(row))

  const preview = {
    id: artifact.id,
    title: artifact.title,
    kind: artifact.kind,
    mimeType: artifact.mimeType,
    sizeBytes: artifact.sizeBytes,
    filePath: artifact.filePath,
    filename: artifact.filename,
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
