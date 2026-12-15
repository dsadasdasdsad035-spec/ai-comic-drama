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

/** 支持的文本/结构化文档类型 */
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
}

const ACCEPTED_EXTENSIONS = Array.from(
  new Set(Object.values(ACCEPTED_TYPES).flat()),
)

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

/** 从上传字节中提取纯文本 */
export function extractText(bytes, filename = '', mime = '') {
  const buf = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes || '')
  const ext = path.extname(String(filename || '')).toLowerCase()
  const raw = buf.toString('utf8').replace(/\r\n?/g, '\n')

  if (ext === '.html' || ext === '.htm' || String(mime).includes('text/html')) {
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

  if (ext === '.json' || String(mime).includes('application/json')) {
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
      created_at INTEGER NOT NULL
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

  async function workspaceDetail(slug) {
    const { db } = getDb()
    const ws = requireWorkspace(db, slug)
    const rows = db
      .prepare(
        `SELECT d.location, d.title, d.word_count AS wordCount
         FROM kb_workspace_docs wd
         JOIN kb_documents d ON d.location = wd.doc_location
         WHERE wd.workspace_slug = ?
         ORDER BY wd.added_at DESC`,
      )
      .all(ws.slug)
    const documents = rows.map((r) => ({
      location: String(r.location),
      title: String(r.title),
      wordCount: Number(r.wordCount) || 0,
    }))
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
      const docId = crypto.randomUUID()
      const relPath = `${docId}-${safeName}`
      const absPath = path.join(dir, 'files', relPath)
      fs.writeFileSync(absPath, buf)

      const content = extractText(buf, safeName, mime)
      const wordCount = countWords(content)
      const location = `embedded-docs/${relPath}`
      const now = Date.now()
      const chunks = chunkText(content)

      db.exec('BEGIN')
      try {
        db.prepare(
          `INSERT INTO kb_documents
            (location, title, mime, ext, file_path, content, word_count, size_bytes, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        ).run(location, safeName, String(mime || ''), ext, relPath, content, wordCount, buf.byteLength, now)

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
          `SELECT title, content, word_count AS wordCount
           FROM kb_documents
           WHERE location = ? OR file_path = ? OR title = ?
           ORDER BY created_at DESC
           LIMIT 1`,
        )
        .get(raw, base, raw)
      if (!row) throw makeError(`文档不存在：${raw}`, { status: 404 })
      return {
        title: String(row.title),
        text: String(row.content),
        wordCount: Number(row.wordCount) || 0,
      }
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
