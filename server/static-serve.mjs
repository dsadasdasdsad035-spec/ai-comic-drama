/**
 * 生产/桌面端静态资源托管层：
 * - 按 Accept-Encoding 优先使用 Brotli (br)，其次 Gzip 实时压缩可压缩文本/WASM 资源；
 * - 按 (filePath, mtimeMs, size, encoding) 维护有界 LRU 内存缓存并做并发去重，避免重复压缩消耗 CPU；
 * - 为 /assets/* 带 hash 产物下发 immutable 强缓存，为 index.html / SPA fallback 下发 no-cache；
 * - 支持 ETag / If-None-Match 304 协商缓存、HEAD 与未压缩资源的 Range 分片传输；
 * - 支持 dist/ 优先、public/ 兜底查找 favicon.ico / favicon.png 与只读目录，且缺失的静态资源绝不落入 SPA HTML fallback。
 */
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import zlib from 'node:zlib'
import { promisify } from 'node:util'

const brotliCompressAsync = promisify(zlib.brotliCompress)
const gzipAsync = promisify(zlib.gzip)

/** 静态资源的 Content-Type 映射（与媒体直出 mimeOf 隔离，避免未知类型误判为 image/png） */
export const STATIC_MIME = {
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
  '.wasm': 'application/wasm',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.avif': 'image/avif',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.vtt': 'text/vtt; charset=utf-8',
  '.glb': 'model/gltf-binary',
  '.vrm': 'model/gltf-binary',
  '.gltf': 'model/gltf+json',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
}

/** 允许实时压缩的扩展名白名单（排除 png/jpg/webp/woff2/mp4/glb 等已压缩格式） */
export const COMPRESSIBLE_EXTS = new Set([
  '.js',
  '.mjs',
  '.css',
  '.html',
  '.htm',
  '.svg',
  '.json',
  '.wasm',
  '.map',
  '.txt',
  '.xml',
  '.vtt',
  '.gltf',
  '.webmanifest',
])

/** 明确属于静态资源而非前端 SPA 路由的扩展名：缺失时应返回 404，绝不回退 index.html */
const NO_SPA_FALLBACK_EXTS = new Set([
  '.ico',
  '.png',
  '.jpg',
  '.jpeg',
  '.webp',
  '.gif',
  '.avif',
  '.svg',
  '.js',
  '.mjs',
  '.css',
  '.map',
  '.wasm',
  '.json',
  '.xml',
  '.txt',
  '.woff',
  '.woff2',
  '.ttf',
  '.otf',
  '.mp4',
  '.webm',
  '.mp3',
  '.wav',
  '.vtt',
  '.glb',
  '.vrm',
  '.gltf',
  '.webmanifest',
])

/** 小于该字节数的文件不压缩（避免压缩头开销大于收益） */
export const MIN_COMPRESS_BYTES = 1024

/** 默认压缩缓存上限：最多 64 条且总计不超过 64 MiB */
export const DEFAULT_LRU_MAX_ENTRIES = 64
export const DEFAULT_LRU_MAX_BYTES = 64 * 1024 * 1024

/** 默认兜底从 public/ 提供的只读子目录（无论调用方传入什么 publicDirs，academy-media 与 bot-avatars 均始终允许兜底直出） */
export const DEFAULT_PUBLIC_DIRS = ['presets', 'academy-media', 'bot-avatars']
const ALWAYS_PUBLIC_DIRS = ['academy-media', 'bot-avatars']

/** 默认兜底从 public/ 提供的根级只读静态文件（vite copyPublicDir:false 时 dist/ 下可能没有） */
export const DEFAULT_PUBLIC_FILES = [
  'favicon.ico',
  'favicon.png',
  'apple-touch-icon.png',
  'robots.txt',
  'site.webmanifest',
  'manifest.webmanifest',
]

/** 匹配 Vite /assets/ 下带内容 hash 的构建产物（含可选 .map 后缀） */
const HASHED_ASSET_RE = /^\/assets\/.+[.-][A-Za-z0-9_-]{6,}\.[a-z0-9]+(?:\.map)?$/i

export function staticMime(file) {
  return STATIC_MIME[path.extname(file).toLowerCase()] || 'application/octet-stream'
}

export function isCompressibleFile(file) {
  return COMPRESSIBLE_EXTS.has(path.extname(file).toLowerCase())
}

export function isHashedAssetPath(urlPath) {
  return HASHED_ASSET_RE.test(urlPath)
}

/**
 * 解析 Accept-Encoding，优先选择 br，其次 gzip（遵守 q-value，忽略 q=0）。
 * @param {string | string[] | undefined} header
 * @returns {'br' | 'gzip' | null}
 */
export function pickEncoding(header) {
  const raw = Array.isArray(header) ? header.join(',') : String(header || '')
  if (!raw.trim()) return null

  let brQ = null
  let gzipQ = null
  let starQ = null

  for (const part of raw.split(',')) {
    const segs = part
      .trim()
      .toLowerCase()
      .split(';')
      .map((s) => s.trim())
      .filter(Boolean)
    if (segs.length === 0) continue

    const enc = segs[0]
    let q = 1
    for (let i = 1; i < segs.length; i++) {
      if (segs[i].startsWith('q=')) {
        const parsed = Number(segs[i].slice(2))
        q = Number.isFinite(parsed) ? Math.max(0, Math.min(1, parsed)) : 0
      }
    }

    if (enc === 'br') brQ = q
    else if (enc === 'gzip' || enc === 'x-gzip') gzipQ = q
    else if (enc === '*') starQ = q
  }

  const effBr = brQ !== null ? brQ : starQ !== null ? starQ : 0
  const effGzip = gzipQ !== null ? gzipQ : starQ !== null ? starQ : 0

  if (effBr <= 0 && effGzip <= 0) return null
  if (effBr > 0 && effBr >= effGzip) return 'br'
  if (effGzip > 0) return 'gzip'
  return null
}

/** 生成包含编码维度的弱 ETag（RFC 9110：不同 Content-Encoding 需区分 ETag） */
export function buildWeakEtag(stat, encoding) {
  const sizeHex = stat.size.toString(16)
  const mtimeHex = Math.trunc(stat.mtimeMs).toString(16)
  return encoding ? `W/"${sizeHex}-${mtimeHex}-${encoding}"` : `W/"${sizeHex}-${mtimeHex}"`
}

/** 按弱比较规则判断 If-None-Match 是否命中 */
export function matchesIfNoneMatch(ifNoneMatchHeader, etag) {
  const raw = Array.isArray(ifNoneMatchHeader) ? ifNoneMatchHeader.join(',') : String(ifNoneMatchHeader || '')
  if (!raw.trim() || !etag) return false
  if (raw.trim() === '*') return true

  const stripWeak = (v) => v.trim().replace(/^W\//i, '')
  const target = stripWeak(etag)
  for (const token of raw.split(',')) {
    if (stripWeak(token) === target) return true
  }
  return false
}

/** 计算静态响应的 Cache-Control 头 */
export function resolveCacheControl(urlPath, file, isSpaFallback = false) {
  if (isSpaFallback) return 'no-cache'
  const ext = path.extname(file).toLowerCase()
  const base = path.basename(file).toLowerCase()
  if (base === 'index.html' || ext === '.html' || ext === '.htm') {
    return 'no-cache'
  }
  if (isHashedAssetPath(urlPath)) {
    return 'public, max-age=31536000, immutable'
  }
  if (urlPath.startsWith('/academy-media/') || urlPath.startsWith('/bot-avatars/')) {
    return 'public, max-age=604800, stale-while-revalidate=86400'
  }
  return 'public, max-age=3600'
}

/** 判断 file 是否在 dir 内（挡掉 ../ 与绝对路径） */
function insideDir(dir, file) {
  const rel = path.relative(dir, file)
  return Boolean(rel) && !rel.startsWith('..') && !path.isAbsolute(rel)
}

function shouldSkipSpaFallback(urlPath, rel) {
  if (
    urlPath.startsWith('/assets/') ||
    urlPath.startsWith('/academy-media/') ||
    urlPath.startsWith('/bot-avatars/')
  ) {
    return true
  }
  const ext = path.extname(rel).toLowerCase()
  return Boolean(ext && NO_SPA_FALLBACK_EXTS.has(ext))
}

function json404(res, message) {
  res.statusCode = 404
  res.setHeader('Content-Type', 'application/json; charset=utf-8')
  res.end(JSON.stringify({ ok: false, message }))
}

/** 有界 LRU 压缩缓存（按条数与总字节双上限淘汰） */
export class CompressedLruCache {
  constructor({ maxEntries = DEFAULT_LRU_MAX_ENTRIES, maxBytes = DEFAULT_LRU_MAX_BYTES } = {}) {
    this.maxEntries = Math.max(1, maxEntries)
    this.maxBytes = Math.max(1024, maxBytes)
    /** @type {Map<string, Buffer>} */
    this.map = new Map()
    /** @type {Map<string, Promise<Buffer>>} */
    this.inflight = new Map()
    this.totalBytes = 0
    this.hits = 0
    this.misses = 0
  }

  get(key) {
    const hit = this.map.get(key)
    if (!hit) return undefined
    // 刷新 LRU 顺序（移到尾部）
    this.map.delete(key)
    this.map.set(key, hit)
    this.hits += 1
    return hit
  }

  set(key, buf) {
    if (!Buffer.isBuffer(buf)) return
    if (buf.length > this.maxBytes) return

    const existing = this.map.get(key)
    if (existing) {
      this.totalBytes -= existing.length
      this.map.delete(key)
    }

    this.map.set(key, buf)
    this.totalBytes += buf.length

    while (this.map.size > this.maxEntries || this.totalBytes > this.maxBytes) {
      const oldestKey = this.map.keys().next().value
      if (oldestKey === undefined) break
      const oldest = this.map.get(oldestKey)
      this.map.delete(oldestKey)
      if (oldest) this.totalBytes -= oldest.length
    }
  }

  async getOrCompress(key, producer) {
    const cached = this.get(key)
    if (cached) return cached

    const pending = this.inflight.get(key)
    if (pending) return pending

    this.misses += 1
    const promise = (async () => {
      try {
        const buf = await producer()
        this.set(key, buf)
        return buf
      } finally {
        this.inflight.delete(key)
      }
    })()

    this.inflight.set(key, promise)
    return promise
  }

  stats() {
    return {
      entries: this.map.size,
      totalBytes: this.totalBytes,
      maxEntries: this.maxEntries,
      maxBytes: this.maxBytes,
      hits: this.hits,
      misses: this.misses,
    }
  }
}

async function compressBuffer(raw, encoding, file) {
  if (encoding === 'br') {
    const ext = path.extname(file).toLowerCase()
    const mode = ext === '.wasm' ? zlib.constants.BROTLI_MODE_GENERIC : zlib.constants.BROTLI_MODE_TEXT
    return brotliCompressAsync(raw, {
      params: {
        // 实时压缩用 quality=4：压缩 10MB JS 仅数百 ms，压缩率接近最高档
        [zlib.constants.BROTLI_PARAM_QUALITY]: 4,
        [zlib.constants.BROTLI_PARAM_MODE]: mode,
        [zlib.constants.BROTLI_PARAM_SIZE_HINT]: raw.length,
      },
    })
  }
  return gzipAsync(raw, { level: 6 })
}

function sendUncompressedFile(req, res, file, stat, mime, cacheControl, etag, lastModified, isHead) {
  res.setHeader('Content-Type', mime)
  res.setHeader('Cache-Control', cacheControl)
  res.setHeader('ETag', etag)
  if (lastModified) res.setHeader('Last-Modified', lastModified)
  res.setHeader('Accept-Ranges', 'bytes')

  const range = String(req.headers?.range || '')
  const m = range.match(/bytes=(\d*)-(\d*)/)
  if (m && (m[1] || m[2])) {
    const size = stat.size
    let start
    let end
    if (!m[1] && m[2]) {
      const suffixLen = Number(m[2])
      if (!Number.isFinite(suffixLen) || suffixLen <= 0) {
        res.statusCode = 416
        res.setHeader('Content-Range', `bytes */${size}`)
        res.end()
        return
      }
      start = Math.max(0, size - suffixLen)
      end = size - 1
    } else {
      start = Number(m[1])
      end = m[2] ? Math.min(Number(m[2]), size - 1) : size - 1
    }
    if (size === 0 || !Number.isFinite(start) || !Number.isFinite(end) || start >= size || start > end) {
      res.statusCode = 416
      res.setHeader('Content-Range', `bytes */${size}`)
      res.end()
      return
    }
    res.statusCode = 206
    res.setHeader('Content-Range', `bytes ${start}-${end}/${size}`)
    res.setHeader('Content-Length', String(end - start + 1))
    if (isHead) {
      res.end()
      return
    }
    fs.createReadStream(file, { start, end }).pipe(res)
    return
  }

  res.setHeader('Content-Length', String(stat.size))
  if (isHead) {
    res.end()
    return
  }
  fs.createReadStream(file).pipe(res)
}

/**
 * 创建静态资源托管处理器：dist 真实文件 > public 只读目录/根级图标兜底 > 入口 HTML（SPA 回退）
 */
export function createStaticHandler({
  distDir,
  staticRoot,
  publicDirs = DEFAULT_PUBLIC_DIRS,
  publicFiles = DEFAULT_PUBLIC_FILES,
  lruMaxEntries = DEFAULT_LRU_MAX_ENTRIES,
  lruMaxBytes = DEFAULT_LRU_MAX_BYTES,
  minCompressBytes = MIN_COMPRESS_BYTES,
}) {
  const resolvedDist = path.resolve(distDir)
  const resolvedStaticRoot = staticRoot ? path.resolve(staticRoot) : ''
  const publicDirSet = new Set([...ALWAYS_PUBLIC_DIRS, ...(Array.isArray(publicDirs) ? publicDirs : DEFAULT_PUBLIC_DIRS)])
  const publicFileSet = new Set(publicFiles)
  const cache = new CompressedLruCache({ maxEntries: lruMaxEntries, maxBytes: lruMaxBytes })

  async function sendStaticFile(req, res, file, urlPath, isSpaFallback) {
    let stat
    try {
      stat = await fsp.stat(file)
      if (!stat.isFile()) {
        res.statusCode = 404
        res.end()
        return
      }
    } catch {
      res.statusCode = 404
      res.end()
      return
    }

    const isHead = (req.method || 'GET') === 'HEAD'
    const mime = isSpaFallback ? 'text/html; charset=utf-8' : staticMime(file)
    const cacheControl = resolveCacheControl(urlPath, file, isSpaFallback)
    const hasRange = Boolean(req.headers?.range)
    const canCompress = !hasRange && isCompressibleFile(file) && stat.size >= minCompressBytes
    const encoding = canCompress ? pickEncoding(req.headers?.['accept-encoding']) : null

    if (canCompress) {
      res.setHeader('Vary', 'Accept-Encoding')
    }

    const etag = buildWeakEtag(stat, encoding)
    const lastModified = stat.mtime.toUTCString()
    if (matchesIfNoneMatch(req.headers?.['if-none-match'], etag)) {
      res.statusCode = 304
      res.setHeader('Cache-Control', cacheControl)
      res.setHeader('ETag', etag)
      res.setHeader('Last-Modified', lastModified)
      res.end()
      return
    }

    if (!encoding) {
      sendUncompressedFile(req, res, file, stat, mime, cacheControl, etag, lastModified, isHead)
      return
    }

    const cacheKey = `${file}\0${stat.mtimeMs}\0${stat.size}\0${encoding}`
    const compressed = await cache.getOrCompress(cacheKey, async () => {
      const raw = await fsp.readFile(file)
      return compressBuffer(raw, encoding, file)
    })

    if (res.writableEnded || res.destroyed) return
    res.setHeader('Content-Type', mime)
    res.setHeader('Cache-Control', cacheControl)
    res.setHeader('ETag', etag)
    res.setHeader('Last-Modified', lastModified)
    res.setHeader('Content-Encoding', encoding)
    res.setHeader('Content-Length', String(compressed.length))
    if (isHead) {
      res.end()
      return
    }
    res.end(compressed)
  }

  async function serveStatic(req, res) {
    const method = req.method || 'GET'
    const urlPath = (req.url || '').split('?')[0]

    if (method !== 'GET' && method !== 'HEAD') {
      res.statusCode = 405
      res.end()
      return
    }
    // 未实现的接口不能回退成 HTML，否则前端拿到 200 的页面当 JSON 解析
    if (urlPath.startsWith('/api/')) {
      json404(res, `接口不存在：${urlPath}`)
      return
    }

    let rel = ''
    try {
      rel = decodeURIComponent(urlPath).replace(/^\/+/, '')
    } catch {
      res.statusCode = 400
      res.end()
      return
    }

    if (rel) {
      const candidates = [{ base: resolvedDist, file: path.join(resolvedDist, rel) }]
      if (resolvedStaticRoot) {
        const top = rel.split('/')[0]
        if (publicDirSet.has(top) || publicFileSet.has(rel)) {
          candidates.push({ base: resolvedStaticRoot, file: path.join(resolvedStaticRoot, rel) })
        }
      }
      for (const c of candidates) {
        if (!insideDir(c.base, c.file)) continue
        try {
          const st = await fsp.stat(c.file)
          if (st.isFile()) {
            await sendStaticFile(req, res, c.file, urlPath, false)
            return
          }
        } catch {
          // 尝试下一个候选路径
        }
      }

      // 静态资源（/favicon.ico、/favicon.png、/assets/*、图片/脚本/样式等）缺失直接 404，绝不回退 HTML
      if (shouldSkipSpaFallback(urlPath, rel)) {
        res.statusCode = 404
        res.setHeader('Content-Type', 'text/plain; charset=utf-8')
        res.end('Not Found')
        return
      }
    }

    const indexFile = path.join(resolvedDist, 'index.html')
    if (fs.existsSync(indexFile)) {
      await sendStaticFile(req, res, indexFile, urlPath, true)
      return
    }
    res.statusCode = 404
    res.setHeader('Content-Type', 'text/plain; charset=utf-8')
    res.end('未找到前端产物：请先运行 npm run build')
  }

  serveStatic.cache = cache
  return serveStatic
}
