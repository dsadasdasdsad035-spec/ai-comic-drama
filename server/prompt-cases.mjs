import crypto from 'node:crypto'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { ensureBillingDb } from './billing/db.mjs'
import { requireAdmin } from './billing/auth.mjs'

export const MAX_CASE_UPLOAD_BYTES = 100 * 1024 * 1024

export const VALID_MEDIA_TYPES = new Set(['video', 'image', 'music', 'audio'])
export const VALID_REF_KINDS = new Set(['image_ref', 'video_ref_image', 'ref_audio', 'ref_video'])

export const DEFAULT_PROMPT_CASE_CATEGORIES = [
  { id: 'cat-fluid-particle', slug: 'fluid-particle', name: '流体粒子', sort_order: 10 },
  { id: 'cat-action-vfx', slug: 'action-vfx', name: '动作特效', sort_order: 20 },
  { id: 'cat-director-transition', slug: 'director-transition', name: '导演转场', sort_order: 30 },
  { id: 'cat-shot-camera', slug: 'shot-camera', name: '景别运镜', sort_order: 40 },
  { id: 'cat-character-look', slug: 'character-look', name: '角色定妆', sort_order: 50 },
  { id: 'cat-scene-visual', slug: 'scene-visual', name: '场景视觉', sort_order: 60 },
  { id: 'cat-music-sfx', slug: 'music-sfx', name: '配乐与音效', sort_order: 70 },
  { id: 'cat-camera-combo', slug: 'camera-combo', name: '运镜综合', sort_order: 80 },
]

const CASE_MEDIA_MIME = {
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.mov': 'video/quicktime',
  '.m4v': 'video/mp4',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.avif': 'image/avif',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.ogg': 'audio/ogg',
  '.m4a': 'audio/mp4',
  '.aac': 'audio/aac',
  '.flac': 'audio/flac',
}

const MIME_TO_EXT = {
  'video/mp4': '.mp4',
  'video/webm': '.webm',
  'video/quicktime': '.mov',
  'image/png': '.png',
  'image/jpeg': '.jpg',
  'image/jpg': '.jpg',
  'image/webp': '.webp',
  'image/gif': '.gif',
  'image/avif': '.avif',
  'audio/mpeg': '.mp3',
  'audio/mp3': '.mp3',
  'audio/wav': '.wav',
  'audio/x-wav': '.wav',
  'audio/ogg': '.ogg',
  'audio/mp4': '.m4a',
  'audio/aac': '.aac',
  'audio/flac': '.flac',
}

/** 按 DatabaseSync 实例记忆已完成建表与预置 */
const initializedDbs = new WeakSet()

export function getCaseMediaDir(root) {
  const custom = String(process.env.CASE_MEDIA_DIR || '').trim()
  if (custom) return path.resolve(custom)
  return path.resolve(root || process.cwd(), 'data', 'case-media')
}

export function getCaseMediaBaseUrl() {
  const raw = String(process.env.CASE_MEDIA_BASE_URL || '').trim()
  return raw ? raw.replace(/\/+$/, '') : ''
}

export function resolveMediaUrl(rawUrl) {
  const u = String(rawUrl || '').trim()
  if (!u) return ''
  if (/^https?:\/\//i.test(u) || u.startsWith('data:')) return u
  const base = getCaseMediaBaseUrl()
  if (!base) return u
  if (u.startsWith('/case-media/')) {
    return `${base}${u.slice('/case-media'.length)}`
  }
  return u
}

export function ensurePromptCasesSchema(db) {
  if (!db) throw new Error('Database instance is required')
  if (initializedDbs.has(db)) return

  db.exec(`
    CREATE TABLE IF NOT EXISTS prompt_case_categories (
      id TEXT PRIMARY KEY,
      slug TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      sort_order INTEGER NOT NULL DEFAULT 100,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS prompt_cases (
      id TEXT PRIMARY KEY,
      category_id TEXT,
      title TEXT NOT NULL,
      media_type TEXT NOT NULL DEFAULT 'video',
      media_url TEXT NOT NULL DEFAULT '',
      cover_url TEXT NOT NULL DEFAULT '',
      duration_sec REAL,
      aspect_ratio TEXT NOT NULL DEFAULT '',
      resolution TEXT NOT NULL DEFAULT '',
      tags_json TEXT NOT NULL DEFAULT '[]',
      video_prompt TEXT NOT NULL DEFAULT '',
      image_prompt TEXT NOT NULL DEFAULT '',
      ref_assets_json TEXT NOT NULL DEFAULT '[]',
      source_url TEXT NOT NULL DEFAULT '',
      model_hint TEXT NOT NULL DEFAULT '',
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      FOREIGN KEY (category_id) REFERENCES prompt_case_categories(id) ON DELETE SET NULL
    );

    CREATE INDEX IF NOT EXISTS idx_prompt_cases_category ON prompt_cases(category_id);
    CREATE INDEX IF NOT EXISTS idx_prompt_cases_media_type ON prompt_cases(media_type);
    CREATE INDEX IF NOT EXISTS idx_prompt_cases_updated ON prompt_cases(updated_at DESC);
  `)

  const countRow = db.prepare('SELECT COUNT(*) AS cnt FROM prompt_case_categories').get()
  if (!countRow || Number(countRow.cnt) === 0) {
    const now = Date.now()
    const ins = db.prepare(`
      INSERT OR IGNORE INTO prompt_case_categories (id, slug, name, sort_order, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `)
    for (const cat of DEFAULT_PROMPT_CASE_CATEGORIES) {
      ins.run(cat.id, cat.slug, cat.name, cat.sort_order, now, now)
    }
  }

  initializedDbs.add(db)
}

function getDbReady(root) {
  const db = ensureBillingDb(root || process.cwd())
  ensurePromptCasesSchema(db)
  return db
}

function sendJson(res, status, data) {
  res.statusCode = status
  res.setHeader('Content-Type', 'application/json; charset=utf-8')
  res.end(JSON.stringify(data))
}

function slugify(input) {
  const s = String(input || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9\u4e00-\u9fa5]+/g, '-')
    .replace(/^-+|-+$/g, '')
  return s || `cat-${crypto.randomBytes(4).toString('hex')}`
}

function safeJsonParse(raw, fallback) {
  try {
    const parsed = JSON.parse(String(raw || ''))
    return parsed ?? fallback
  } catch {
    return fallback
  }
}

function normalizeTags(input) {
  if (Array.isArray(input)) {
    return [...new Set(input.map((x) => String(x || '').trim()).filter(Boolean))].slice(0, 30)
  }
  if (typeof input === 'string') {
    return [...new Set(input.split(/[,，\n#]+/).map((x) => x.trim()).filter(Boolean))].slice(0, 30)
  }
  return []
}

function normalizeRefAssets(input) {
  if (!Array.isArray(input)) return []
  const out = []
  for (const item of input) {
    if (!item || typeof item !== 'object') continue
    const kind = VALID_REF_KINDS.has(item.kind) ? item.kind : 'image_ref'
    const url = String(item.url || '').trim()
    if (!url) continue
    const label = String(item.label || '').trim() || (
      kind === 'image_ref' ? '生图参考图'
        : kind === 'video_ref_image' ? '视频参考图'
          : kind === 'ref_audio' ? '参考音频'
            : '参考视频'
    )
    out.push({ kind, label, url })
  }
  return out
}

function formatCaseRow(row) {
  if (!row) return null
  const tags = safeJsonParse(row.tags_json, [])
  const rawRefs = safeJsonParse(row.ref_assets_json, [])
  const refAssets = Array.isArray(rawRefs)
    ? rawRefs.map((r) => ({
        kind: r.kind || 'image_ref',
        label: r.label || '',
        url: resolveMediaUrl(r.url),
        raw_url: r.url || '',
      }))
    : []
  return {
    id: row.id,
    category_id: row.category_id || null,
    category_name: row.category_name || '',
    category_slug: row.category_slug || '',
    title: row.title,
    media_type: row.media_type,
    media_url: resolveMediaUrl(row.media_url),
    raw_media_url: row.media_url || '',
    cover_url: resolveMediaUrl(row.cover_url),
    raw_cover_url: row.cover_url || '',
    duration_sec: row.duration_sec != null ? Number(row.duration_sec) : null,
    aspect_ratio: row.aspect_ratio || '',
    resolution: row.resolution || '',
    tags: Array.isArray(tags) ? tags : [],
    video_prompt: row.video_prompt || '',
    image_prompt: row.image_prompt || '',
    ref_assets: refAssets,
    source_url: row.source_url || '',
    model_hint: row.model_hint || '',
    created_at: row.created_at,
    updated_at: row.updated_at,
  }
}

function readRawBody(req, maxBytes = MAX_CASE_UPLOAD_BYTES) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let total = 0
    req.on('data', (chunk) => {
      total += chunk.length
      if (total > maxBytes) {
        reject(Object.assign(new Error(`文件超过大小限制（最大 ${Math.round(maxBytes / 1024 / 1024)}MB）`), { status: 413 }))
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => resolve(Buffer.concat(chunks)))
    req.on('error', reject)
  })
}

function safeExtFromNameOrMime(filename, mimeType) {
  const ext = path.extname(String(filename || '')).toLowerCase()
  if (ext && CASE_MEDIA_MIME[ext]) return ext
  const cleanMime = String(mimeType || '').split(';')[0].trim().toLowerCase()
  if (cleanMime && MIME_TO_EXT[cleanMime]) return MIME_TO_EXT[cleanMime]
  return '.bin'
}

/**
 * 静态媒体映射：/case-media/*（支持 Range 206 视频拖动播放）
 */
export async function handleCaseMediaHttp(req, res, url, root) {
  if (!url.startsWith('/case-media/')) return false
  const method = (req.method || 'GET').toUpperCase()
  if (method !== 'GET' && method !== 'HEAD') {
    res.statusCode = 405
    res.end('Method Not Allowed')
    return true
  }

  const parsed = new URL(url, 'http://localhost')
  let relPath = ''
  try {
    relPath = decodeURIComponent(parsed.pathname.slice('/case-media/'.length))
  } catch {
    res.statusCode = 400
    res.end('Bad Request')
    return true
  }

  if (!relPath || relPath.includes('\0')) {
    res.statusCode = 400
    res.end('Bad Request')
    return true
  }

  const mediaRoot = getCaseMediaDir(root)
  const filePath = path.resolve(mediaRoot, relPath)
  if (!filePath.startsWith(mediaRoot + path.sep) && filePath !== mediaRoot) {
    res.statusCode = 403
    res.end('Forbidden')
    return true
  }

  let stat
  try {
    stat = await fsp.stat(filePath)
    if (!stat.isFile()) {
      res.statusCode = 404
      res.end('Not Found')
      return true
    }
  } catch {
    res.statusCode = 404
    res.end('Not Found')
    return true
  }

  const totalSize = stat.size
  const ext = path.extname(filePath).toLowerCase()
  const contentType = CASE_MEDIA_MIME[ext] || 'application/octet-stream'
  const etag = `W/"${stat.size.toString(16)}-${Math.floor(stat.mtimeMs).toString(16)}"`

  res.setHeader('Content-Type', contentType)
  res.setHeader('Accept-Ranges', 'bytes')
  res.setHeader('Cache-Control', 'public, max-age=604800')
  res.setHeader('ETag', etag)

  if (req.headers['if-none-match'] === etag) {
    res.statusCode = 304
    res.end()
    return true
  }

  const rangeHeader = req.headers.range
  if (rangeHeader && typeof rangeHeader === 'string' && rangeHeader.startsWith('bytes=')) {
    const spec = rangeHeader.slice('bytes='.length).split(',')[0].trim()
    const [startStr, endStr] = spec.split('-')
    let start
    let end
    if (startStr === '' && endStr !== '') {
      const suffix = parseInt(endStr, 10)
      if (!Number.isFinite(suffix) || suffix <= 0) {
        res.statusCode = 416
        res.setHeader('Content-Range', `bytes */${totalSize}`)
        res.end()
        return true
      }
      start = Math.max(0, totalSize - suffix)
      end = totalSize - 1
    } else {
      start = parseInt(startStr, 10)
      end = endStr ? parseInt(endStr, 10) : totalSize - 1
    }

    if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || start >= totalSize || start > end) {
      res.statusCode = 416
      res.setHeader('Content-Range', `bytes */${totalSize}`)
      res.end()
      return true
    }
    if (end >= totalSize) end = totalSize - 1
    const chunkSize = end - start + 1

    res.statusCode = 206
    res.setHeader('Content-Range', `bytes ${start}-${end}/${totalSize}`)
    res.setHeader('Content-Length', String(chunkSize))
    if (method === 'HEAD') {
      res.end()
      return true
    }
    const stream = fs.createReadStream(filePath, { start, end })
    stream.on('error', () => {
      if (!res.headersSent) res.statusCode = 500
      res.end()
    })
    stream.pipe(res)
    return true
  }

  res.statusCode = 200
  res.setHeader('Content-Length', String(totalSize))
  if (method === 'HEAD') {
    res.end()
    return true
  }
  const stream = fs.createReadStream(filePath)
  stream.on('error', () => {
    if (!res.headersSent) res.statusCode = 500
    res.end()
  })
  stream.pipe(res)
  return true
}

/**
 * 提示词案例库 HTTP 路由处理器
 */
export async function handlePromptCasesHttp(req, res, url, readJson, root) {
  const parsed = new URL(url, 'http://localhost')
  const pathname = parsed.pathname
  const method = (req.method || 'GET').toUpperCase()

  const isPublic = pathname === '/api/prompt-cases' || pathname.startsWith('/api/prompt-cases/')
  const isAdmin = pathname === '/api/admin/prompt-cases' || pathname.startsWith('/api/admin/prompt-cases/')
  if (!isPublic && !isAdmin) return false

  try {
    const db = getDbReady(root)

    // ==================== 公开接口 ====================
    if (isPublic) {
      // GET /api/prompt-cases/categories（支持按 mediaType / type 动态统计各分类 case_count）
      if (method === 'GET' && pathname === '/api/prompt-cases/categories') {
        const type = String(
          parsed.searchParams.get('mediaType') || parsed.searchParams.get('type') || '',
        ).trim().toLowerCase()
        const hasType = Boolean(type && VALID_MEDIA_TYPES.has(type))

        const categories = hasType
          ? db.prepare(`
              SELECT c.id, c.slug, c.name, c.sort_order, c.created_at, c.updated_at,
                     COUNT(p.id) AS case_count
              FROM prompt_case_categories c
              LEFT JOIN prompt_cases p ON p.category_id = c.id AND p.media_type = ?
              GROUP BY c.id
              ORDER BY c.sort_order ASC, c.created_at ASC
            `).all(type)
          : db.prepare(`
              SELECT c.id, c.slug, c.name, c.sort_order, c.created_at, c.updated_at,
                     COUNT(p.id) AS case_count
              FROM prompt_case_categories c
              LEFT JOIN prompt_cases p ON p.category_id = c.id
              GROUP BY c.id
              ORDER BY c.sort_order ASC, c.created_at ASC
            `).all()

        const totalRow = hasType
          ? db.prepare('SELECT COUNT(*) AS cnt FROM prompt_cases WHERE media_type = ?').get(type)
          : db.prepare('SELECT COUNT(*) AS cnt FROM prompt_cases').get()

        sendJson(res, 200, {
          ok: true,
          categories: categories.map((c) => ({
            ...c,
            case_count: Number(c.case_count || 0),
          })),
          totalCount: Number(totalRow?.cnt || 0),
        })
        return true
      }

      // GET /api/prompt-cases
      if (method === 'GET' && pathname === '/api/prompt-cases') {
        const q = String(parsed.searchParams.get('q') || '').trim()
        const type = String(
          parsed.searchParams.get('mediaType') || parsed.searchParams.get('type') || '',
        ).trim().toLowerCase()
        const categoryId = String(
          parsed.searchParams.get('categoryId')
            || parsed.searchParams.get('category_id')
            || parsed.searchParams.get('category')
            || '',
        ).trim()
        const page = Math.max(1, parseInt(parsed.searchParams.get('page') || '1', 10) || 1)
        const pageSize = Math.min(100, Math.max(1, parseInt(parsed.searchParams.get('pageSize') || '24', 10) || 24))

        const where = []
        const params = []

        if (type && VALID_MEDIA_TYPES.has(type)) {
          where.push('p.media_type = ?')
          params.push(type)
        }
        if (categoryId) {
          if (categoryId === 'uncategorized') {
            where.push('(p.category_id IS NULL OR p.category_id = \'\')')
          } else {
            where.push('p.category_id = ?')
            params.push(categoryId)
          }
        }
        if (q) {
          const tokens = q.split(/\s+/).filter(Boolean).slice(0, 6)
          for (const tok of tokens) {
            const like = `%${tok}%`
            where.push(`(
              p.title LIKE ? OR
              p.tags_json LIKE ? OR
              p.video_prompt LIKE ? OR
              p.image_prompt LIKE ? OR
              p.model_hint LIKE ? OR
              COALESCE(c.name, '') LIKE ?
            )`)
            params.push(like, like, like, like, like, like)
          }
        }

        const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : ''
        const totalRow = db.prepare(`
          SELECT COUNT(*) AS cnt
          FROM prompt_cases p
          LEFT JOIN prompt_case_categories c ON c.id = p.category_id
          ${whereSql}
        `).get(...params)

        const offset = (page - 1) * pageSize
        const rows = db.prepare(`
          SELECT p.*, c.name AS category_name, c.slug AS category_slug
          FROM prompt_cases p
          LEFT JOIN prompt_case_categories c ON c.id = p.category_id
          ${whereSql}
          ORDER BY p.updated_at DESC, p.created_at DESC
          LIMIT ? OFFSET ?
        `).all(...params, pageSize, offset)

        sendJson(res, 200, {
          ok: true,
          items: rows.map(formatCaseRow),
          total: Number(totalRow?.cnt || 0),
          page,
          pageSize,
          mediaBaseUrl: getCaseMediaBaseUrl(),
        })
        return true
      }

      // GET /api/prompt-cases/:id
      const detailMatch = pathname.match(/^\/api\/prompt-cases\/([^/]+)$/)
      if (method === 'GET' && detailMatch) {
        const id = decodeURIComponent(detailMatch[1])
        const row = db.prepare(`
          SELECT p.*, c.name AS category_name, c.slug AS category_slug
          FROM prompt_cases p
          LEFT JOIN prompt_case_categories c ON c.id = p.category_id
          WHERE p.id = ?
        `).get(id)
        if (!row) {
          sendJson(res, 404, { ok: false, error: '案例不存在' })
          return true
        }
        sendJson(res, 200, { ok: true, item: formatCaseRow(row) })
        return true
      }

      sendJson(res, 404, { ok: false, error: 'Not Found' })
      return true
    }

    // ==================== 管理员接口（严格 requireAdmin 保护） ====================
    const admin = requireAdmin(req, res)
    if (!admin) return true

    // POST /api/admin/prompt-cases/categories
    if (method === 'POST' && pathname === '/api/admin/prompt-cases/categories') {
      const body = (await readJson(req)) || {}
      const name = String(body.name || '').trim()
      if (!name) {
        sendJson(res, 400, { ok: false, error: '分类名称不能为空' })
        return true
      }
      const id = String(body.id || '').trim() || `cat-${crypto.randomBytes(6).toString('hex')}`
      let slug = slugify(body.slug || name)
      const existsSlug = db.prepare('SELECT id FROM prompt_case_categories WHERE slug = ?').get(slug)
      if (existsSlug) slug = `${slug}-${crypto.randomBytes(2).toString('hex')}`
      const maxOrderRow = db.prepare('SELECT COALESCE(MAX(sort_order), 0) AS m FROM prompt_case_categories').get()
      const sortOrder = Number.isFinite(Number(body.sort_order)) ? Number(body.sort_order) : Number(maxOrderRow?.m || 0) + 10
      const now = Date.now()

      db.prepare(`
        INSERT INTO prompt_case_categories (id, slug, name, sort_order, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?)
      `).run(id, slug, name, sortOrder, now, now)

      const created = db.prepare('SELECT * FROM prompt_case_categories WHERE id = ?').get(id)
      sendJson(res, 201, { ok: true, category: { ...created, case_count: 0 } })
      return true
    }

    // PUT /api/admin/prompt-cases/categories/reorder
    if (method === 'PUT' && pathname === '/api/admin/prompt-cases/categories/reorder') {
      const body = (await readJson(req)) || {}
      const ids = Array.isArray(body.ids) ? body.ids.map((x) => String(x || '').trim()).filter(Boolean) : []
      if (!ids.length) {
        sendJson(res, 400, { ok: false, error: '缺少排序列表 ids' })
        return true
      }
      const now = Date.now()
      const stmt = db.prepare('UPDATE prompt_case_categories SET sort_order = ?, updated_at = ? WHERE id = ?')
      ids.forEach((id, idx) => {
        stmt.run((idx + 1) * 10, now, id)
      })
      sendJson(res, 200, { ok: true })
      return true
    }

    // PUT / DELETE /api/admin/prompt-cases/categories/:id
    const catMatch = pathname.match(/^\/api\/admin\/prompt-cases\/categories\/([^/]+)$/)
    if (catMatch) {
      const id = decodeURIComponent(catMatch[1])
      const existing = db.prepare('SELECT * FROM prompt_case_categories WHERE id = ?').get(id)
      if (!existing) {
        sendJson(res, 404, { ok: false, error: '分类不存在' })
        return true
      }
      if (method === 'PUT') {
        const body = (await readJson(req)) || {}
        const name = body.name !== undefined ? String(body.name || '').trim() : existing.name
        if (!name) {
          sendJson(res, 400, { ok: false, error: '分类名称不能为空' })
          return true
        }
        const slug = body.slug !== undefined ? slugify(body.slug) : existing.slug
        const sortOrder = body.sort_order !== undefined && Number.isFinite(Number(body.sort_order))
          ? Number(body.sort_order)
          : existing.sort_order
        const now = Date.now()
        db.prepare(`
          UPDATE prompt_case_categories
          SET name = ?, slug = ?, sort_order = ?, updated_at = ?
          WHERE id = ?
        `).run(name, slug, sortOrder, now, id)
        const updated = db.prepare('SELECT * FROM prompt_case_categories WHERE id = ?').get(id)
        sendJson(res, 200, { ok: true, category: updated })
        return true
      }
      if (method === 'DELETE') {
        const moveTo = String(parsed.searchParams.get('moveToCategoryId') || '').trim()
        if (moveTo && moveTo !== id) {
          const target = db.prepare('SELECT id FROM prompt_case_categories WHERE id = ?').get(moveTo)
          if (!target) {
            sendJson(res, 400, { ok: false, error: '目标迁移分类不存在' })
            return true
          }
          db.prepare('UPDATE prompt_cases SET category_id = ?, updated_at = ? WHERE category_id = ?')
            .run(moveTo, Date.now(), id)
        } else {
          db.prepare('UPDATE prompt_cases SET category_id = NULL, updated_at = ? WHERE category_id = ?')
            .run(Date.now(), id)
        }
        db.prepare('DELETE FROM prompt_case_categories WHERE id = ?').run(id)
        sendJson(res, 200, { ok: true, deletedId: id })
        return true
      }
    }

    // POST /api/admin/prompt-cases/upload
    if (method === 'POST' && pathname === '/api/admin/prompt-cases/upload') {
      const ct = String(req.headers['content-type'] || '').toLowerCase()
      let buffer
      let filename = ''
      let mimeType = ''

      if (ct.includes('application/json')) {
        const body = (await readJson(req)) || {}
        const b64 = String(body.dataBase64 || '').replace(/^data:[^;]+;base64,/, '')
        if (!b64) {
          sendJson(res, 400, { ok: false, error: '缺少 dataBase64' })
          return true
        }
        buffer = Buffer.from(b64, 'base64')
        if (buffer.length > MAX_CASE_UPLOAD_BYTES) {
          sendJson(res, 413, { ok: false, error: '文件过大' })
          return true
        }
        filename = String(body.filename || 'upload.bin')
        mimeType = String(body.mimeType || '')
      } else {
        buffer = await readRawBody(req, MAX_CASE_UPLOAD_BYTES)
        if (!buffer.length) {
          sendJson(res, 400, { ok: false, error: '上传文件为空' })
          return true
        }
        const rawHeaderName = req.headers['x-file-name'] || parsed.searchParams.get('filename') || 'upload.bin'
        try {
          filename = decodeURIComponent(String(rawHeaderName))
        } catch {
          filename = String(rawHeaderName)
        }
        mimeType = ct.split(';')[0].trim()
      }

      const ext = safeExtFromNameOrMime(filename, mimeType)
      const now = new Date()
      const ym = `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, '0')}`
      const relFile = `${ym}/${crypto.randomUUID()}${ext}`
      const mediaRoot = getCaseMediaDir(root)
      const absFile = path.join(mediaRoot, relFile)
      await fsp.mkdir(path.dirname(absFile), { recursive: true })
      await fsp.writeFile(absFile, buffer)

      const urlPath = `/case-media/${relFile}`
      sendJson(res, 201, {
        ok: true,
        url: resolveMediaUrl(urlPath),
        raw_url: urlPath,
        size: buffer.length,
        mimeType: CASE_MEDIA_MIME[ext] || mimeType || 'application/octet-stream',
      })
      return true
    }

    // POST /api/admin/prompt-cases/import
    if (method === 'POST' && pathname === '/api/admin/prompt-cases/import') {
      const body = (await readJson(req)) || {}
      const items = Array.isArray(body.items) ? body.items : Array.isArray(body) ? body : []
      if (!items.length) {
        sendJson(res, 400, { ok: false, error: '导入数据 items 不能为空' })
        return true
      }
      const createMissingCategories = body.createMissingCategories !== false
      const now = Date.now()
      const results = { inserted: 0, updated: 0, ids: [] }

      const findCatByIdOrName = db.prepare('SELECT id FROM prompt_case_categories WHERE id = ? OR slug = ? OR name = ?')
      const insertCat = db.prepare(`
        INSERT INTO prompt_case_categories (id, slug, name, sort_order, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?)
      `)

      for (const raw of items) {
        if (!raw || typeof raw !== 'object') continue
        const title = String(raw.title || '').trim()
        if (!title) continue

        let categoryId = null
        const catHint = String(raw.category_id || raw.categoryId || raw.category || '').trim()
        if (catHint) {
          const found = findCatByIdOrName.get(catHint, catHint, catHint)
          if (found) {
            categoryId = found.id
          } else if (createMissingCategories) {
            const newCatId = `cat-${crypto.randomBytes(6).toString('hex')}`
            const slug = `${slugify(catHint)}-${crypto.randomBytes(2).toString('hex')}`
            insertCat.run(newCatId, slug, catHint, 100, now, now)
            categoryId = newCatId
          }
        }

        const mediaType = VALID_MEDIA_TYPES.has(String(raw.media_type || raw.mediaType || '').toLowerCase())
          ? String(raw.media_type || raw.mediaType).toLowerCase()
          : 'video'
        const tagsJson = JSON.stringify(normalizeTags(raw.tags))
        const refAssetsJson = JSON.stringify(normalizeRefAssets(raw.ref_assets || raw.refAssets || raw.reference_assets))
        const sourceUrl = String(raw.source_url || raw.sourceUrl || '').trim()
        const existingId = raw.id
          ? db.prepare('SELECT id FROM prompt_cases WHERE id = ?').get(String(raw.id))?.id
          : sourceUrl
            ? db.prepare('SELECT id FROM prompt_cases WHERE source_url = ?').get(sourceUrl)?.id
            : null

        if (existingId) {
          db.prepare(`
            UPDATE prompt_cases SET
              category_id = ?, title = ?, media_type = ?, media_url = ?, cover_url = ?,
              duration_sec = ?, aspect_ratio = ?, resolution = ?, tags_json = ?,
              video_prompt = ?, image_prompt = ?, ref_assets_json = ?,
              source_url = ?, model_hint = ?, updated_at = ?
            WHERE id = ?
          `).run(
            categoryId,
            title,
            mediaType,
            String(raw.media_url || raw.mediaUrl || '').trim(),
            String(raw.cover_url || raw.coverUrl || '').trim(),
            raw.duration_sec != null ? Number(raw.duration_sec) : (raw.durationSec != null ? Number(raw.durationSec) : null),
            String(raw.aspect_ratio || raw.aspectRatio || '').trim(),
            String(raw.resolution || '').trim(),
            tagsJson,
            String(raw.video_prompt || raw.videoPrompt || '').trim(),
            String(raw.image_prompt || raw.imagePrompt || '').trim(),
            refAssetsJson,
            sourceUrl,
            String(raw.model_hint || raw.modelHint || '').trim(),
            now,
            existingId,
          )
          results.updated += 1
          results.ids.push(existingId)
        } else {
          const id = String(raw.id || '').trim() || `case-${crypto.randomBytes(6).toString('hex')}`
          db.prepare(`
            INSERT INTO prompt_cases (
              id, category_id, title, media_type, media_url, cover_url,
              duration_sec, aspect_ratio, resolution, tags_json,
              video_prompt, image_prompt, ref_assets_json,
              source_url, model_hint, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          `).run(
            id,
            categoryId,
            title,
            mediaType,
            String(raw.media_url || raw.mediaUrl || '').trim(),
            String(raw.cover_url || raw.coverUrl || '').trim(),
            raw.duration_sec != null ? Number(raw.duration_sec) : (raw.durationSec != null ? Number(raw.durationSec) : null),
            String(raw.aspect_ratio || raw.aspectRatio || '').trim(),
            String(raw.resolution || '').trim(),
            tagsJson,
            String(raw.video_prompt || raw.videoPrompt || '').trim(),
            String(raw.image_prompt || raw.imagePrompt || '').trim(),
            refAssetsJson,
            sourceUrl,
            String(raw.model_hint || raw.modelHint || '').trim(),
            now,
            now,
          )
          results.inserted += 1
          results.ids.push(id)
        }
      }

      sendJson(res, 200, { ok: true, ...results })
      return true
    }

    // POST /api/admin/prompt-cases
    if (method === 'POST' && pathname === '/api/admin/prompt-cases') {
      const body = (await readJson(req)) || {}
      const title = String(body.title || '').trim()
      if (!title) {
        sendJson(res, 400, { ok: false, error: '案例标题不能为空' })
        return true
      }
      const mediaType = VALID_MEDIA_TYPES.has(String(body.media_type || '').toLowerCase())
        ? String(body.media_type).toLowerCase()
        : 'video'
      const categoryId = body.category_id ? String(body.category_id).trim() : null
      const id = String(body.id || '').trim() || `case-${crypto.randomBytes(6).toString('hex')}`
      const now = Date.now()

      db.prepare(`
        INSERT INTO prompt_cases (
          id, category_id, title, media_type, media_url, cover_url,
          duration_sec, aspect_ratio, resolution, tags_json,
          video_prompt, image_prompt, ref_assets_json,
          source_url, model_hint, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        id,
        categoryId,
        title,
        mediaType,
        String(body.media_url || '').trim(),
        String(body.cover_url || '').trim(),
        body.duration_sec != null && body.duration_sec !== '' ? Number(body.duration_sec) : null,
        String(body.aspect_ratio || '').trim(),
        String(body.resolution || '').trim(),
        JSON.stringify(normalizeTags(body.tags)),
        String(body.video_prompt || '').trim(),
        String(body.image_prompt || '').trim(),
        JSON.stringify(normalizeRefAssets(body.ref_assets)),
        String(body.source_url || '').trim(),
        String(body.model_hint || '').trim(),
        now,
        now,
      )

      const row = db.prepare(`
        SELECT p.*, c.name AS category_name, c.slug AS category_slug
        FROM prompt_cases p
        LEFT JOIN prompt_case_categories c ON c.id = p.category_id
        WHERE p.id = ?
      `).get(id)
      sendJson(res, 201, { ok: true, item: formatCaseRow(row) })
      return true
    }

    // PUT / DELETE /api/admin/prompt-cases/:id
    const caseMatch = pathname.match(/^\/api\/admin\/prompt-cases\/([^/]+)$/)
    if (caseMatch) {
      const id = decodeURIComponent(caseMatch[1])
      const existing = db.prepare('SELECT * FROM prompt_cases WHERE id = ?').get(id)
      if (!existing) {
        sendJson(res, 404, { ok: false, error: '案例不存在' })
        return true
      }

      if (method === 'PUT') {
        const body = (await readJson(req)) || {}
        const title = body.title !== undefined ? String(body.title || '').trim() : existing.title
        if (!title) {
          sendJson(res, 400, { ok: false, error: '案例标题不能为空' })
          return true
        }
        const mediaType = body.media_type !== undefined && VALID_MEDIA_TYPES.has(String(body.media_type).toLowerCase())
          ? String(body.media_type).toLowerCase()
          : existing.media_type
        const categoryId = body.category_id !== undefined
          ? (body.category_id ? String(body.category_id).trim() : null)
          : existing.category_id
        const now = Date.now()

        db.prepare(`
          UPDATE prompt_cases SET
            category_id = ?,
            title = ?,
            media_type = ?,
            media_url = ?,
            cover_url = ?,
            duration_sec = ?,
            aspect_ratio = ?,
            resolution = ?,
            tags_json = ?,
            video_prompt = ?,
            image_prompt = ?,
            ref_assets_json = ?,
            source_url = ?,
            model_hint = ?,
            updated_at = ?
          WHERE id = ?
        `).run(
          categoryId,
          title,
          mediaType,
          body.media_url !== undefined ? String(body.media_url || '').trim() : existing.media_url,
          body.cover_url !== undefined ? String(body.cover_url || '').trim() : existing.cover_url,
          body.duration_sec !== undefined
            ? (body.duration_sec !== null && body.duration_sec !== '' ? Number(body.duration_sec) : null)
            : existing.duration_sec,
          body.aspect_ratio !== undefined ? String(body.aspect_ratio || '').trim() : existing.aspect_ratio,
          body.resolution !== undefined ? String(body.resolution || '').trim() : existing.resolution,
          body.tags !== undefined ? JSON.stringify(normalizeTags(body.tags)) : existing.tags_json,
          body.video_prompt !== undefined ? String(body.video_prompt || '').trim() : existing.video_prompt,
          body.image_prompt !== undefined ? String(body.image_prompt || '').trim() : existing.image_prompt,
          body.ref_assets !== undefined ? JSON.stringify(normalizeRefAssets(body.ref_assets)) : existing.ref_assets_json,
          body.source_url !== undefined ? String(body.source_url || '').trim() : existing.source_url,
          body.model_hint !== undefined ? String(body.model_hint || '').trim() : existing.model_hint,
          now,
          id,
        )

        const row = db.prepare(`
          SELECT p.*, c.name AS category_name, c.slug AS category_slug
          FROM prompt_cases p
          LEFT JOIN prompt_case_categories c ON c.id = p.category_id
          WHERE p.id = ?
        `).get(id)
        sendJson(res, 200, { ok: true, item: formatCaseRow(row) })
        return true
      }

      if (method === 'DELETE') {
        db.prepare('DELETE FROM prompt_cases WHERE id = ?').run(id)
        sendJson(res, 200, { ok: true, deletedId: id })
        return true
      }
    }

    sendJson(res, 404, { ok: false, error: 'Not Found' })
    return true
  } catch (err) {
    const status = Number(err?.status) || 500
    sendJson(res, status, { ok: false, error: err?.message || String(err) })
    return true
  }
}
