/**
 * 内置知识库引擎（零外部进程、零原生依赖）。
 *
 * 基于 Node 24 内置 `node:sqlite`（WAL 模式）+ 应用数据目录下的本地文档存储，
 * 完整实现 `KnowledgeClient` 契约，替代外部 AnythingLLM 服务与 Docker 依赖。
 */
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { assertDocLocations, MAX_KB_UPLOAD_BYTES } from './knowledge.mjs'

export const EMBEDDED_KB_BASE_URL = 'embedded://local'

/** 支持的文本/结构化及办公文档类型 */
const ACCEPTED_TYPES = {
  'text/markdown': ['.md', '.markdown', '.mdx'],
  'text/plain': ['.txt', '.log', '.srt', '.vtt', '.sql', '.yaml', '.yml'],
  'application/json': ['.json'],
  'text/csv': ['.csv', '.tsv'],
  'text/html': ['.html', '.htm', '.xml'],
  'text/javascript': ['.js', '.jsx', '.mjs', '.cjs'],
  'text/typescript': ['.ts', '.tsx'],
  'text/x-python': ['.py'],
  'text/css': ['.css'],
  'application/pdf': ['.pdf'],
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': ['.docx'],
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': ['.xlsx'],
  'application/vnd.ms-excel': ['.xls'],
}

const ACCEPTED_EXTENSIONS = Array.from(
  new Set(Object.values(ACCEPTED_TYPES).flat()),
)

/** 二进制办公文档后缀：正文存 SQLite，在线编辑时不以纯文本覆写原二进制文件 */
const BINARY_DOC_EXTENSIONS = new Set(['.pdf', '.docx', '.xlsx', '.xls'])

/** 明确不支持直接入库的二进制后缀（避免以 UTF-8 解码成乱码） */
const UNSUPPORTED_BINARY_EXTENSIONS = new Set([
  '.ppt',
  '.pptx',
  '.exe',
  '.dll',
  '.so',
  '.dylib',
  '.bin',
  '.dmg',
  '.pkg',
  '.app',
  '.zip',
  '.rar',
  '.7z',
  '.tar',
  '.gz',
  '.bz2',
  '.xz',
  '.png',
  '.jpg',
  '.jpeg',
  '.gif',
  '.webp',
  '.bmp',
  '.ico',
  '.tif',
  '.tiff',
  '.mp3',
  '.wav',
  '.flac',
  '.aac',
  '.ogg',
  '.m4a',
  '.mp4',
  '.mov',
  '.avi',
  '.mkv',
  '.webm',
  '.woff',
  '.woff2',
  '.ttf',
  '.otf',
  '.sqlite',
  '.db',
  '.wasm',
])

const OLE2_MAGIC = Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1])
const PDF_MAGIC = Buffer.from('%PDF-', 'ascii')
const ZIP_MAGICS = [
  Buffer.from([0x50, 0x4b, 0x03, 0x04]),
  Buffer.from([0x50, 0x4b, 0x05, 0x06]),
  Buffer.from([0x50, 0x4b, 0x07, 0x08]),
]

/** 懒加载缓存：避免服务冷启动时提前加载 PDF/Office 解析器 */
let unpdfPromise = null
let mammothPromise = null
let xlsxPromise = null

function loadUnpdf() {
  if (!unpdfPromise) unpdfPromise = import('unpdf')
  return unpdfPromise
}

function loadMammoth() {
  if (!mammothPromise) {
    mammothPromise = import('mammoth').then((m) => m.default || m)
  }
  return mammothPromise
}

function loadXlsx() {
  if (!xlsxPromise) {
    xlsxPromise = import('xlsx').then((m) => m.default || m)
  }
  return xlsxPromise
}

function isOle2Buffer(buf) {
  return buf.length >= OLE2_MAGIC.length && buf.subarray(0, OLE2_MAGIC.length).equals(OLE2_MAGIC)
}

function isZipBuffer(buf) {
  return buf.length >= 4 && ZIP_MAGICS.some((magic) => buf.subarray(0, 4).equals(magic))
}

function isLegacyBiffBuffer(buf) {
  return (
    buf.length >= 4 &&
    buf[0] === 0x09 &&
    (buf[1] === 0x00 || buf[1] === 0x02 || buf[1] === 0x04 || buf[1] === 0x08)
  )
}

/**
 * 判断字节流是否像无法直接按纯文本解读的二进制/乱码内容。
 * 规则：前 8KB 含 NUL 字节、过多不可打印控制字符、或出现明显非法 UTF-8 替换符。
 */
function looksLikeBinary(buf) {
  if (!buf || buf.byteLength === 0) return false
  const sampleLen = Math.min(buf.byteLength, 8192)
  let suspiciousCtrl = 0
  for (let i = 0; i < sampleLen; i++) {
    const b = buf[i]
    if (b === 0x00) return true
    if (b < 0x09 || (b > 0x0d && b < 0x20 && b !== 0x1b)) {
      suspiciousCtrl += 1
    }
  }
  if (suspiciousCtrl / sampleLen > 0.05) return true

  const sampleText = buf.subarray(0, sampleLen).toString('utf8')
  const replacementCount = (sampleText.match(/\uFFFD/g) || []).length
  if (replacementCount > 0 && (replacementCount >= 8 || replacementCount / sampleText.length > 0.02)) {
    return true
  }
  return false
}

async function extractPdfText(buf) {
  const head = buf.subarray(0, Math.min(buf.length, 1024))
  if (head.indexOf(PDF_MAGIC) === -1) {
    throw makeError('无效的 PDF 文件（缺少 PDF 文件头），请确认文件未损坏', {
      status: 422,
      code: 'kb_parse_failed',
    })
  }
  const { extractText: extractPdfPages } = await loadUnpdf()
  let result
  try {
    // 拷贝为独立 Uint8Array，避免 Buffer 视图兼容差异
    result = await extractPdfPages(new Uint8Array(buf), { mergePages: false })
  } catch (err) {
    const msg = String(err?.message || err || '')
    if (/password/i.test(msg)) {
      throw makeError('该 PDF 已加密受密码保护，无法提取正文，请先解除密码后再上传', {
        status: 422,
        code: 'kb_parse_failed',
      })
    }
    throw makeError(`PDF 文件解析失败（文件可能已损坏或格式不受支持）：${msg || '未知错误'}`, {
      status: 422,
      code: 'kb_parse_failed',
    })
  }

  const rawPages = Array.isArray(result?.text)
    ? result.text
    : typeof result?.text === 'string'
      ? [result.text]
      : []

  const cleanedPages = rawPages
    .map((pageText, idx) => ({
      page: idx + 1,
      text: String(pageText || '')
        .replace(/\u0000+/g, '')
        .replace(/\r\n?/g, '\n')
        .replace(/[ \t]+\n/g, '\n')
        .replace(/\n{3,}/g, '\n\n')
        .trim(),
    }))
    .filter((p) => p.text.length > 0)

  if (cleanedPages.length === 0) {
    throw makeError(
      '未能从 PDF 中提取到可检索文本（可能是纯图片扫描件或空白文档），请先进行 OCR 文字识别后再上传',
      { status: 422, code: 'kb_empty_document' },
    )
  }

  if (rawPages.length <= 1) {
    return cleanedPages[0].text
  }
  return cleanedPages.map((p) => `--- 第 ${p.page} 页 ---\n${p.text}`).join('\n\n')
}

async function extractDocxText(buf) {
  if (isOle2Buffer(buf)) {
    throw makeError(
      '检测到该文件实为旧版 Word 二进制格式（.doc），暂不支持直接解析，请使用 Word 或 WPS 另存为标准 .docx 后再上传',
      { status: 415, code: 'kb_unsupported_format' },
    )
  }
  if (!isZipBuffer(buf)) {
    throw makeError('无效的 Word (.docx) 文件（文件结构损坏或非标准 .docx 格式）', {
      status: 422,
      code: 'kb_parse_failed',
    })
  }
  const mammoth = await loadMammoth()
  let result
  try {
    result = await mammoth.extractRawText({ buffer: buf })
  } catch (err) {
    const msg = String(err?.message || err || '')
    throw makeError(`Word (.docx) 文件解析失败（文件可能已损坏或非标准 .docx 格式）：${msg || '未知错误'}`, {
      status: 422,
      code: 'kb_parse_failed',
    })
  }

  const text = String(result?.value || '')
    .replace(/\u0000+/g, '')
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()

  if (!text) {
    throw makeError(
      '未能从 Word (.docx) 文档中提取到有效正文文本（文档可能为空或仅包含图片），无法入库',
      { status: 422, code: 'kb_empty_document' },
    )
  }
  return text
}

async function extractSpreadsheetText(buf, ext) {
  const isXlsx = ext === '.xlsx'
  if (isXlsx) {
    // .xlsx 为 OOXML ZIP；加密 .xlsx 为 OLE2 容器（交给 xlsx 报密码错误）
    if (!isZipBuffer(buf) && !isOle2Buffer(buf)) {
      throw makeError('无效的 Excel (.xlsx) 文件（文件结构损坏或非标准 .xlsx 格式）', {
        status: 422,
        code: 'kb_parse_failed',
      })
    }
  } else {
    // .xls 允许 OLE2 BIFF8 / 旧版 BIFF / 改名 ZIP / 非二进制 XML/HTML 表格，拒绝未知二进制乱码
    if (!isOle2Buffer(buf) && !isLegacyBiffBuffer(buf) && !isZipBuffer(buf) && looksLikeBinary(buf)) {
      throw makeError('无效的 Excel (.xls) 文件（检测到无法识别的二进制内容，请确认文件未损坏）', {
        status: 422,
        code: 'kb_parse_failed',
      })
    }
  }

  const XLSX = await loadXlsx()
  let workbook
  try {
    workbook = XLSX.read(buf, { type: 'buffer' })
  } catch (err) {
    const msg = String(err?.message || err || '')
    if (/password/i.test(msg)) {
      throw makeError('该 Excel 文件已加密受密码保护，无法提取数据，请先解除密码后再上传', {
        status: 422,
        code: 'kb_parse_failed',
      })
    }
    throw makeError(`Excel 文件解析失败（文件可能已损坏或格式不受支持）：${msg || '未知错误'}`, {
      status: 422,
      code: 'kb_parse_failed',
    })
  }

  const sheetNames = Array.isArray(workbook?.SheetNames) ? workbook.SheetNames : []
  const sections = []
  for (const name of sheetNames) {
    const sheet = workbook.Sheets?.[name]
    if (!sheet) continue
    const csv = String(XLSX.utils.sheet_to_csv(sheet, { blankrows: false }) || '')
      .replace(/\u0000+/g, '')
      .replace(/\r\n?/g, '\n')
    const rows = csv
      .split('\n')
      .map((line) => line.replace(/,+\s*$/, '').trimEnd())
      .filter((line) => line.trim().length > 0 && !/^[\s,]+$/.test(line))
    if (rows.length === 0) continue
    sections.push(`## Sheet: ${name}\n${rows.join('\n')}`)
  }

  if (sections.length === 0) {
    throw makeError('未能从 Excel 表格中提取到有效数据（所有工作表均为空），无法入库', {
      status: 422,
      code: 'kb_empty_document',
    })
  }
  return sections.join('\n\n')
}

const CHUNK_SIZE = 600
const CHUNK_OVERLAP = 100

function defaultDataDir() {
  const fromEnv = String(process.env.SB_KNOWLEDGE_DATA_DIR || '').trim()
  if (fromEnv) return path.resolve(fromEnv)
  const stateRoot = String(process.env.SB_STATE_ROOT || '').trim()
  if (stateRoot) return path.join(path.resolve(stateRoot), 'knowledge')
  return path.join(os.homedir(), 'Library', 'Application Support', 'storyboard-canvas', 'state', 'knowledge')
}

function makeError(message, { status = 500, code = '' } = {}) {
  const err = new Error(message)
  err.status = status
  if (code) err.code = code
  return err
}

function slugifyName(name) {
  const ascii = String(name || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 32)
  const suffix = crypto.randomBytes(4).toString('hex')
  return `kb-${ascii || 'ws'}-${suffix}`
}

function sanitizeFilename(name) {
  const base = path.basename(String(name || 'document.txt').trim() || 'document.txt')
  return base.replace(/[/\\:*?"<>|\x00-\x1f]/g, '_').slice(0, 180) || 'document.txt'
}

/** 统计字数：中文按单字、英文/数字按词 */
export function countWords(text) {
  const s = String(text || '').trim()
  if (!s) return 0
  const cjk = (s.match(/[\u4e00-\u9fff\u3400-\u4dbf\uf900-\ufaff]/g) || []).length
  const nonCjk = s
    .replace(/[\u4e00-\u9fff\u3400-\u4dbf\uf900-\ufaff]/g, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean).length
  return cjk + nonCjk
}

/** 从上传字节中异步提取纯文本（支持文本/代码/HTML/JSON/PDF/DOCX/XLSX/XLS） */
export async function extractText(bytes, filename = '', mime = '') {
  const buf = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes || '')
  const ext = path.extname(String(filename || '')).toLowerCase()
  const lowerMime = String(mime || '').toLowerCase()

  if (buf.byteLength === 0) {
    throw makeError('上传文件内容为空，无法入库', {
      status: 400,
      code: 'kb_empty_document',
    })
  }

  if (ext === '.doc' || lowerMime === 'application/msword') {
    throw makeError(
      '暂不支持旧版 Word 二进制格式（.doc），请使用 Word 或 WPS 将文件另存为 .docx 后再上传',
      { status: 415, code: 'kb_unsupported_format' },
    )
  }

  if (ext === '.pdf' || lowerMime.includes('application/pdf')) {
    return extractPdfText(buf)
  }

  if (
    ext === '.docx' ||
    lowerMime.includes('officedocument.wordprocessingml.document')
  ) {
    return extractDocxText(buf)
  }

  if (
    ext === '.xlsx' ||
    ext === '.xls' ||
    lowerMime.includes('spreadsheetml.sheet') ||
    lowerMime === 'application/vnd.ms-excel'
  ) {
    const sheetExt =
      ext === '.xlsx' || lowerMime.includes('spreadsheetml.sheet') ? '.xlsx' : '.xls'
    return extractSpreadsheetText(buf, sheetExt)
  }

  if (UNSUPPORTED_BINARY_EXTENSIONS.has(ext)) {
    throw makeError(
      `暂不支持解析 ${ext} 格式文件，请上传 Markdown / TXT / PDF / Word (.docx) / Excel (.xlsx/.xls) / HTML / JSON / CSV 等文档`,
      { status: 415, code: 'kb_unsupported_format' },
    )
  }

  if (isOle2Buffer(buf)) {
    throw makeError(
      '检测到旧版 Office 二进制文件（如 .doc），暂不支持直接解析，请另存为 .docx 或 .xlsx 后再上传',
      { status: 415, code: 'kb_unsupported_format' },
    )
  }

  if (looksLikeBinary(buf)) {
    throw makeError(
      '检测到无法解析的二进制文件或包含乱码字节，已拒绝入库；请上传有效的文本、PDF、Word (.docx) 或 Excel (.xlsx/.xls) 文档',
      { status: 415, code: 'kb_binary_rejected' },
    )
  }

  const raw = buf.toString('utf8').replace(/\r\n?/g, '\n')

  if (ext === '.html' || ext === '.htm' || lowerMime.includes('text/html')) {
    return raw
      .replace(/<script[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/<[^>]+>/g, ' ')
      .replace(/&nbsp;/gi, ' ')
      .replace(/&amp;/gi, '&')
      .replace(/&lt;/gi, '<')
      .replace(/&gt;/gi, '>')
      .replace(/&quot;/gi, '"')
      .replace(/&#39;/gi, "'")
      .replace(/[ \t]+\n/g, '\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim()
  }

  if (ext === '.json' || lowerMime.includes('application/json')) {
    try {
      const parsed = JSON.parse(raw)
      return JSON.stringify(parsed, null, 2)
    } catch {
      return raw.trim()
    }
  }

  return raw.trim()
}

/** 将长文本按段落/句边界切分为带重叠的索引分块 */
export function chunkText(text, chunkSize = CHUNK_SIZE, overlap = CHUNK_OVERLAP) {
  const clean = String(text || '').trim()
  if (!clean) return []
  if (clean.length <= chunkSize) return [clean]

  const chunks = []
  let start = 0
  while (start < clean.length) {
    let end = Math.min(start + chunkSize, clean.length)
    if (end < clean.length) {
      // 尽量在换行或句号处断开
      const windowStart = Math.max(start + Math.floor(chunkSize * 0.5), start)
      const slice = clean.slice(windowStart, end)
      const breakIdx = Math.max(
        slice.lastIndexOf('\n\n'),
        slice.lastIndexOf('\n'),
        slice.lastIndexOf('。'),
        slice.lastIndexOf('. '),
        slice.lastIndexOf('！'),
        slice.lastIndexOf('？'),
      )
      if (breakIdx > 0) {
        end = windowStart + breakIdx + 1
      }
    }
    const piece = clean.slice(start, end).trim()
    if (piece) chunks.push(piece)
    if (end >= clean.length) break
    start = Math.max(end - overlap, start + 1)
  }
  return chunks
}

/** 提取检索词：英文/数字词 + 中文二元组与单字 */
function tokenizeQuery(query) {
  const q = String(query || '').trim().toLowerCase()
  if (!q) return { phrase: '', tokens: [] }

  const tokens = new Set()
  // 英文/数字词
  for (const m of q.matchAll(/[a-z0-9_]+/g)) {
    if (m[0].length >= 1) tokens.add(m[0])
  }
  // 中文连续段：提取二元组（优先）和单字
  for (const m of q.matchAll(/[\u4e00-\u9fff]+/g)) {
    const seg = m[0]
    if (seg.length === 1) {
      tokens.add(seg)
    } else {
      for (let i = 0; i < seg.length - 1; i++) {
        tokens.add(seg.slice(i, i + 2))
      }
      if (seg.length <= 4) tokens.add(seg)
    }
  }
  return { phrase: q, tokens: Array.from(tokens) }
}

function scoreChunk(chunkTextLower, titleLower, { phrase, tokens }) {
  if (!phrase && tokens.length === 0) return 0
  let hits = 0
  let totalMatches = 0

  for (const tok of tokens) {
    if (chunkTextLower.includes(tok)) {
      hits += 1
      let idx = 0
      let count = 0
      while ((idx = chunkTextLower.indexOf(tok, idx)) !== -1 && count < 5) {
        count += 1
        idx += tok.length
      }
      totalMatches += count
    } else if (titleLower.includes(tok)) {
      hits += 0.5
      totalMatches += 1
    }
  }

  const phraseInChunk = phrase.length >= 2 && chunkTextLower.includes(phrase)
  const phraseInTitle = phrase.length >= 2 && titleLower.includes(phrase)

  if (hits === 0 && !phraseInChunk && !phraseInTitle) return 0

  const coverage = tokens.length > 0 ? Math.min(1, hits / tokens.length) : 0
  const freqBoost = Math.min(0.25, totalMatches * 0.04)
  const phraseBoost = (phraseInChunk ? 0.25 : 0) + (phraseInTitle ? 0.1 : 0)
  return Math.min(1, Number((coverage * 0.65 + freqBoost + phraseBoost).toFixed(4)))
}

function initSchema(db) {
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;
    PRAGMA busy_timeout = 5000;

    CREATE TABLE IF NOT EXISTS kb_workspaces (
      slug TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS kb_documents (
      location TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      mime TEXT NOT NULL DEFAULT '',
      ext TEXT NOT NULL DEFAULT '',
      file_path TEXT NOT NULL,
      content TEXT NOT NULL,
      word_count INTEGER NOT NULL DEFAULT 0,
      size_bytes INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS kb_workspace_docs (
      workspace_slug TEXT NOT NULL,
      doc_location TEXT NOT NULL,
      added_at INTEGER NOT NULL,
      PRIMARY KEY (workspace_slug, doc_location),
      FOREIGN KEY (workspace_slug) REFERENCES kb_workspaces(slug) ON DELETE CASCADE,
      FOREIGN KEY (doc_location) REFERENCES kb_documents(location) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS kb_chunks (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      doc_location TEXT NOT NULL,
      chunk_index INTEGER NOT NULL,
      content TEXT NOT NULL,
      FOREIGN KEY (doc_location) REFERENCES kb_documents(location) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS idx_kb_ws_docs_ws ON kb_workspace_docs(workspace_slug);
    CREATE INDEX IF NOT EXISTS idx_kb_chunks_doc ON kb_chunks(doc_location);
  `)

  // 存量库迁移：补齐 updated_at 列，并用 created_at 回填
  const docCols = db.prepare('PRAGMA table_info(kb_documents)').all()
  if (!docCols.some((c) => c.name === 'updated_at')) {
    db.exec('ALTER TABLE kb_documents ADD COLUMN updated_at INTEGER NOT NULL DEFAULT 0')
    db.exec('UPDATE kb_documents SET updated_at = created_at WHERE updated_at = 0')
  }
}

/**
 * 创建内置知识库客户端（实现 KnowledgeClient 接口）。
 *
 * @param {{
 *   dataDir?: string,
 *   getDataDir?: () => string,
 *   log?: (line: string) => void,
 * }} [deps]
 */
export function createEmbeddedKnowledgeClient(deps = {}) {
  const resolveDir = () => {
    const dir = deps.getDataDir ? deps.getDataDir() : deps.dataDir || defaultDataDir()
    return path.resolve(dir || defaultDataDir())
  }

  /** @type {Map<string, DatabaseSync>} */
  const dbCache = new Map()

  function getDb() {
    const dir = resolveDir()
    let db = dbCache.get(dir)
    if (db) return { db, dir }
    fs.mkdirSync(path.join(dir, 'files'), { recursive: true })
    const dbFile = path.join(dir, 'knowledge.sqlite')
    db = new DatabaseSync(dbFile)
    initSchema(db)
    dbCache.set(dir, db)
    return { db, dir }
  }

  function close() {
    for (const db of dbCache.values()) {
      try {
        db.close()
      } catch {
        /* ignore */
      }
    }
    dbCache.clear()
  }

  function requireWorkspace(db, slug) {
    const clean = String(slug || '').trim()
    if (!clean) throw makeError('缺少知识库标识', { status: 400 })
    const row = db.prepare('SELECT slug, name FROM kb_workspaces WHERE slug = ?').get(clean)
    if (!row) throw makeError(`知识库不存在：${clean}`, { status: 404, code: 'kb_not_found' })
    return row
  }

  function toIsoTime(ms) {
    const n = Number(ms) || 0
    return n > 0 ? new Date(n).toISOString() : ''
  }

  function findWorkspaceDocRow(db, slug, docId) {
    const raw = String(docId || '').trim()
    if (!raw) throw makeError('缺少文档标识', { status: 400 })
    const base = raw.includes('/') ? raw.slice(raw.lastIndexOf('/') + 1) : raw
    const row = db
      .prepare(
        `SELECT d.location, d.title, d.mime, d.ext, d.file_path AS filePath, d.content,
                d.word_count AS wordCount, d.size_bytes AS sizeBytes,
                d.created_at AS createdAt, d.updated_at AS updatedAt
         FROM kb_workspace_docs wd
         JOIN kb_documents d ON d.location = wd.doc_location
         WHERE wd.workspace_slug = ?
           AND (d.location = ? OR d.file_path = ? OR d.title = ?)
         ORDER BY
           CASE
             WHEN d.location = ? THEN 0
             WHEN d.file_path = ? THEN 1
             ELSE 2
           END,
           wd.added_at DESC
         LIMIT 1`,
      )
      .get(slug, raw, base, raw, raw, base)
    if (!row) {
      throw makeError(`文档不存在或不属于当前知识库：${raw}`, {
        status: 404,
        code: 'kb_doc_not_found',
      })
    }
    return row
  }

  function formatWorkspaceDoc(slug, row) {
    const content = String(row.content ?? '')
    const createdAtMs = Number(row.createdAt) || 0
    const updatedAtMs = Number(row.updatedAt) || createdAtMs
    const size =
      row.sizeBytes != null && Number.isFinite(Number(row.sizeBytes))
        ? Number(row.sizeBytes)
        : Buffer.byteLength(content, 'utf8')
    const location = String(row.location)
    return {
      id: location,
      docId: location,
      location,
      slug: String(slug),
      title: String(row.title),
      filename: String(row.filePath || ''),
      mime: String(row.mime || ''),
      ext: String(row.ext || ''),
      content,
      text: content,
      size,
      wordCount: Number(row.wordCount) || 0,
      createdAt: toIsoTime(createdAtMs),
      updatedAt: toIsoTime(updatedAtMs),
    }
  }

  async function workspaceDetail(slug) {
    const { db } = getDb()
    const ws = requireWorkspace(db, slug)
    const rows = db
      .prepare(
        `SELECT d.location, d.title, d.word_count AS wordCount,
                d.size_bytes AS sizeBytes, d.created_at AS createdAt, d.updated_at AS updatedAt
         FROM kb_workspace_docs wd
         JOIN kb_documents d ON d.location = wd.doc_location
         WHERE wd.workspace_slug = ?
         ORDER BY wd.added_at DESC`,
      )
      .all(ws.slug)
    const documents = rows.map((r) => {
      const createdAtMs = Number(r.createdAt) || 0
      const updatedAtMs = Number(r.updatedAt) || createdAtMs
      return {
        id: String(r.location),
        location: String(r.location),
        title: String(r.title),
        wordCount: Number(r.wordCount) || 0,
        size: Number(r.sizeBytes) || 0,
        updatedAt: toIsoTime(updatedAtMs),
      }
    })
    return {
      slug: String(ws.slug),
      name: String(ws.name),
      docCount: documents.length,
      documents,
    }
  }

  return {
    config() {
      return {
        baseUrl: EMBEDDED_KB_BASE_URL,
        apiKey: '',
        enabled: true,
        mode: 'embedded',
      }
    },

    async test() {
      const { db } = getDb()
      const row = db.prepare('SELECT COUNT(*) AS cnt FROM kb_workspaces').get()
      return {
        ok: true,
        mode: 'embedded',
        baseUrl: EMBEDDED_KB_BASE_URL,
        authenticated: true,
        workspaceCount: Number(row?.cnt) || 0,
      }
    },

    async createUpstreamWorkspace(name) {
      const cleanName = String(name || '').trim()
      if (!cleanName) throw makeError('知识库名称不能为空', { status: 400 })
      const { db } = getDb()
      const slug = slugifyName(cleanName)
      db.prepare('INSERT INTO kb_workspaces (slug, name, created_at) VALUES (?, ?, ?)').run(
        slug,
        cleanName,
        Date.now(),
      )
      return slug
    },

    workspaceDetail,
    listDocs: workspaceDetail,

    async uploadDoc(input) {
      const { slug, filename, bytes, mime = 'application/octet-stream' } = input || {}
      const buf = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes || '')
      if (buf.byteLength > MAX_KB_UPLOAD_BYTES) {
        throw makeError(
          `文件超过上限 ${Math.round(MAX_KB_UPLOAD_BYTES / 1024 / 1024)}MB`,
          { status: 413 },
        )
      }
      const { db, dir } = getDb()
      const ws = requireWorkspace(db, slug)

      const safeName = sanitizeFilename(filename)
      const ext = path.extname(safeName).toLowerCase()
      const content = await extractText(buf, safeName, mime)
      if (!content || !content.trim()) {
        throw makeError('未能从文档中提取到有效文本内容，无法入库', {
          status: 422,
          code: 'kb_empty_document',
        })
      }

      const docId = crypto.randomUUID()
      const relPath = `${docId}-${safeName}`
      const absPath = path.join(dir, 'files', relPath)
      fs.writeFileSync(absPath, buf)

      const wordCount = countWords(content)
      const location = `embedded-docs/${relPath}`
      const now = Date.now()
      const chunks = chunkText(content)

      db.exec('BEGIN')
      try {
        db.prepare(
          `INSERT INTO kb_documents
            (location, title, mime, ext, file_path, content, word_count, size_bytes, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        ).run(
          location,
          safeName,
          String(mime || ''),
          ext,
          relPath,
          content,
          wordCount,
          buf.byteLength,
          now,
          now,
        )

        const insertChunk = db.prepare(
          'INSERT INTO kb_chunks (doc_location, chunk_index, content) VALUES (?, ?, ?)',
        )
        chunks.forEach((c, idx) => insertChunk.run(location, idx, c))

        db.prepare(
          'INSERT OR IGNORE INTO kb_workspace_docs (workspace_slug, doc_location, added_at) VALUES (?, ?, ?)',
        ).run(ws.slug, location, now)
        db.exec('COMMIT')
      } catch (e) {
        db.exec('ROLLBACK')
        try {
          fs.unlinkSync(absPath)
        } catch {
          /* ignore */
        }
        throw e
      }

      return [{ location, title: safeName, wordCount }]
    },

    async removeDocs(slug, locations) {
      const list = assertDocLocations(locations)
      const { db } = getDb()
      const ws = requireWorkspace(db, slug)
      const stmt = db.prepare(
        'DELETE FROM kb_workspace_docs WHERE workspace_slug = ? AND doc_location = ?',
      )
      let removed = 0
      for (const loc of list) {
        const info = stmt.run(ws.slug, loc)
        removed += Number(info.changes) || 0
      }
      return { removed }
    },

    async purgeDocs(locations) {
      const list = assertDocLocations(locations)
      const { db, dir } = getDb()
      const selectFile = db.prepare('SELECT file_path FROM kb_documents WHERE location = ?')
      const delDoc = db.prepare('DELETE FROM kb_documents WHERE location = ?')
      let purged = 0
      for (const loc of list) {
        const row = selectFile.get(loc)
        const info = delDoc.run(loc)
        if (Number(info.changes) > 0) {
          purged += 1
          if (row?.file_path) {
            try {
              fs.unlinkSync(path.join(dir, 'files', String(row.file_path)))
            } catch {
              /* ignore missing file */
            }
          }
        }
      }
      return { purged }
    },

    async search(slug, query, opts = {}) {
      const q = String(query || '').trim()
      if (!q) return []
      const topN = Math.max(1, Math.min(50, Number(opts.topN) || 6))
      const scoreThreshold = Math.max(0, Math.min(1, Number(opts.scoreThreshold) || 0))
      const { db } = getDb()
      const ws = requireWorkspace(db, slug)

      const parsed = tokenizeQuery(q)
      const rows = db
        .prepare(
          `SELECT c.content AS chunkText, d.title, d.location
           FROM kb_workspace_docs wd
           JOIN kb_documents d ON d.location = wd.doc_location
           JOIN kb_chunks c ON c.doc_location = d.location
           WHERE wd.workspace_slug = ?`,
        )
        .all(ws.slug)

      const scored = []
      for (const row of rows) {
        const text = String(row.chunkText || '')
        const title = String(row.title || '')
        const score = scoreChunk(text.toLowerCase(), title.toLowerCase(), parsed)
        if (score > 0 && score >= scoreThreshold) {
          scored.push({
            text,
            title,
            score,
            location: String(row.location),
          })
        }
      }

      scored.sort((a, b) => b.score - a.score)
      return scored.slice(0, topN)
    },

    async readDoc(docName) {
      const raw = String(docName || '').trim()
      if (!raw) throw makeError('缺少文档标识', { status: 400 })
      const { db } = getDb()
      const base = raw.includes('/') ? raw.slice(raw.lastIndexOf('/') + 1) : raw
      const row = db
        .prepare(
          `SELECT location, title, mime, ext, file_path AS filePath, content,
                  word_count AS wordCount, size_bytes AS sizeBytes,
                  created_at AS createdAt, updated_at AS updatedAt
           FROM kb_documents
           WHERE location = ? OR file_path = ? OR title = ?
           ORDER BY created_at DESC
           LIMIT 1`,
        )
        .get(raw, base, raw)
      if (!row) throw makeError(`文档不存在：${raw}`, { status: 404, code: 'kb_doc_not_found' })
      const formatted = formatWorkspaceDoc('', row)
      return {
        id: formatted.id,
        docId: formatted.docId,
        location: formatted.location,
        title: formatted.title,
        filename: formatted.filename,
        mime: formatted.mime,
        ext: formatted.ext,
        text: formatted.text,
        content: formatted.content,
        size: formatted.size,
        wordCount: formatted.wordCount,
        createdAt: formatted.createdAt,
        updatedAt: formatted.updatedAt,
      }
    },

    async getWorkspaceDoc(slug, docId) {
      const { db } = getDb()
      const ws = requireWorkspace(db, slug)
      const row = findWorkspaceDocRow(db, ws.slug, docId)
      return formatWorkspaceDoc(ws.slug, row)
    },

    async updateWorkspaceDoc(slug, docId, input = {}) {
      if (!input || typeof input !== 'object' || Array.isArray(input)) {
        throw makeError('请求体必须是 JSON 对象', { status: 400 })
      }
      if (typeof input.content !== 'string') {
        throw makeError('content 必须是字符串', { status: 400 })
      }
      if (input.title !== undefined && input.title !== null && typeof input.title !== 'string') {
        throw makeError('title 必须是字符串', { status: 400 })
      }

      const normalizedContent = input.content.replace(/\r\n?/g, '\n')
      const contentBuf = Buffer.from(normalizedContent, 'utf8')
      if (contentBuf.byteLength > MAX_KB_UPLOAD_BYTES) {
        throw makeError(
          `文档内容超过上限 ${Math.round(MAX_KB_UPLOAD_BYTES / 1024 / 1024)}MB`,
          { status: 413 },
        )
      }

      const { db, dir } = getDb()
      const ws = requireWorkspace(db, slug)
      const existing = findWorkspaceDocRow(db, ws.slug, docId)

      let nextTitle = String(existing.title)
      if (typeof input.title === 'string') {
        const cleanedTitle = input.title.replace(/[\x00-\x1f]/g, '').trim()
        if (cleanedTitle.length > 200) {
          throw makeError('文档标题不能超过 200 个字符', { status: 400 })
        }
        if (cleanedTitle) {
          nextTitle = cleanedTitle
        }
      }

      const nextExt = path.extname(nextTitle).toLowerCase() || String(existing.ext || '')
      const wordCount = countWords(normalizedContent)
      const sizeBytes = contentBuf.byteLength
      const prevUpdatedAt = Number(existing.updatedAt) || Number(existing.createdAt) || 0
      const now = Date.now()
      const updatedAtMs =
        now <= prevUpdatedAt && prevUpdatedAt - now < 1000 ? prevUpdatedAt + 1 : now
      const chunks = chunkText(normalizedContent)

      const filesDir = path.join(dir, 'files')
      fs.mkdirSync(filesDir, { recursive: true })
      const safeFileName = path.basename(String(existing.filePath || ''))
      const origFileExt = path.extname(safeFileName).toLowerCase()
      const shouldSyncDiskFile = Boolean(safeFileName) && !BINARY_DOC_EXTENSIONS.has(origFileExt)
      const absPath = shouldSyncDiskFile ? path.join(filesDir, safeFileName) : ''
      const tmpPath = absPath
        ? path.join(filesDir, `.${safeFileName}.${process.pid}.${now}.tmp`)
        : ''

      if (tmpPath) {
        fs.writeFileSync(tmpPath, contentBuf)
      }

      db.exec('BEGIN')
      try {
        db.prepare(
          `UPDATE kb_documents
           SET title = ?, ext = ?, content = ?, word_count = ?, size_bytes = ?, updated_at = ?
           WHERE location = ?`,
        ).run(nextTitle, nextExt, normalizedContent, wordCount, sizeBytes, updatedAtMs, existing.location)

        db.prepare('DELETE FROM kb_chunks WHERE doc_location = ?').run(existing.location)
        const insertChunk = db.prepare(
          'INSERT INTO kb_chunks (doc_location, chunk_index, content) VALUES (?, ?, ?)',
        )
        chunks.forEach((c, idx) => insertChunk.run(existing.location, idx, c))
        db.exec('COMMIT')
      } catch (e) {
        db.exec('ROLLBACK')
        if (tmpPath) {
          try {
            fs.unlinkSync(tmpPath)
          } catch {
            /* ignore */
          }
        }
        throw e
      }

      if (tmpPath && absPath) {
        try {
          fs.renameSync(tmpPath, absPath)
        } catch {
          try {
            fs.writeFileSync(absPath, contentBuf)
          } finally {
            try {
              fs.unlinkSync(tmpPath)
            } catch {
              /* ignore */
            }
          }
        }
      }

      return formatWorkspaceDoc(ws.slug, {
        ...existing,
        title: nextTitle,
        ext: nextExt,
        content: normalizedContent,
        wordCount,
        sizeBytes,
        updatedAt: updatedAtMs,
      })
    },

    async acceptedTypes() {
      return {
        types: ACCEPTED_TYPES,
        extensions: ACCEPTED_EXTENSIONS,
      }
    },

    async deleteWorkspace(slug) {
      const clean = String(slug || '').trim()
      if (!clean) return { deleted: false, reason: 'invalid-slug' }
      const { db } = getDb()
      const info = db.prepare('DELETE FROM kb_workspaces WHERE slug = ?').run(clean)
      if (Number(info.changes) === 0) {
        return { deleted: false, reason: 'not-found' }
      }
      return { deleted: true }
    },

    async applyLlmConfig() {
      return { ok: true, written: [] }
    },

    close,
  }
}
