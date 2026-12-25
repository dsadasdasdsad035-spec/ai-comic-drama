/**
 * 桌面端安装包下载直链服务：
 * - GET /api/downloads/manifest：扫描下载目录，按版本号与修改时间挑选最新 macOS / Windows 安装包，并从请求自动推导 Web 根地址；
 * - GET / HEAD /downloads/:filename：严格防路径穿越，正确 Content-Type / Content-Disposition / Accept-Ranges，完整支持 HTTP 206 Range 流式输出。
 */
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'

const MACOS_EXTS = new Set(['.dmg', '.pkg'])
const WINDOWS_EXTS = new Set(['.exe', '.msi'])
const ALL_INSTALLER_EXTS = new Set([...MACOS_EXTS, ...WINDOWS_EXTS])

const DOWNLOAD_MIME = {
  '.dmg': 'application/x-apple-diskimage',
  '.pkg': 'application/octet-stream',
  '.exe': 'application/vnd.microsoft.portable-executable',
  '.msi': 'application/x-msi',
  '.zip': 'application/zip',
  '.gz': 'application/gzip',
  '.tgz': 'application/gzip',
  '.tar': 'application/x-tar',
  '.appimage': 'application/octet-stream',
  '.deb': 'application/vnd.debian.binary-package',
  '.rpm': 'application/x-rpm',
}

function isExistingDir(dir) {
  try {
    return fs.statSync(dir).isDirectory()
  } catch {
    return false
  }
}

function isCandidateInstallerName(name) {
  if (!name || name.startsWith('.')) return false
  const lower = name.toLowerCase()
  if (lower.endsWith('.tmp') || lower.endsWith('.part') || lower.endsWith('.crdownload')) return false
  return ALL_INSTALLER_EXTS.has(path.extname(lower))
}

function isFileInsideDir(realDir, fullPath) {
  try {
    const realFile = fs.realpathSync(fullPath)
    const rel = path.relative(realDir, realFile)
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel) || rel.includes(path.sep)) return false
    return fs.statSync(realFile).isFile()
  } catch {
    return false
  }
}

function hasInstallerFiles(dir) {
  try {
    const realDir = fs.realpathSync(dir)
    const entries = fs.readdirSync(realDir, { withFileTypes: true })
    for (const entry of entries) {
      if (!isCandidateInstallerName(entry.name)) continue
      if (isFileInsideDir(realDir, path.join(realDir, entry.name))) return true
    }
  } catch {
    return false
  }
  return false
}

/**
 * 解析持久化下载目录：
 * 1. process.env.DOWNLOADS_DIR（显式指定时无条件生效）
 * 2. 与容器卷 / 数据目录约定对齐（SB_PROJECTS_DIR / SB_MEDIA_ROOT / BILLING_DB_PATH 同级或上级 data/downloads）
 * 3. /data/downloads、/app/data/downloads、<appRoot>/data/downloads、<cwd>/data/downloads
 */
export function resolveDownloadsDir(appRoot) {
  const explicit = String(process.env.DOWNLOADS_DIR || '').trim()
  if (explicit) return path.resolve(explicit)

  const root = path.resolve(appRoot || process.cwd())
  const candidates = []
  const push = (dir) => {
    if (!dir) return
    const resolved = path.resolve(dir)
    if (!candidates.includes(resolved)) candidates.push(resolved)
  }

  const projectsDir = String(process.env.SB_PROJECTS_DIR || '').trim()
  if (projectsDir) {
    push(path.join(path.dirname(path.resolve(projectsDir)), 'downloads'))
  }

  const mediaRoot = String(process.env.SB_MEDIA_ROOT || '').trim()
  if (mediaRoot) {
    push(path.join(path.dirname(path.resolve(mediaRoot)), 'downloads'))
  }

  const billingDb = String(process.env.BILLING_DB_PATH || '').trim()
  if (billingDb) {
    const billingDir = path.dirname(path.resolve(billingDb))
    push(path.join(billingDir, 'downloads'))
    if (path.basename(billingDir) === 'projects') {
      push(path.join(path.dirname(billingDir), 'downloads'))
    }
  }

  push('/data/downloads')
  push('/app/data/downloads')
  push(path.join(root, 'data', 'downloads'))
  push(path.join(process.cwd(), 'data', 'downloads'))

  let firstExisting = ''
  for (const dir of candidates) {
    if (!isExistingDir(dir)) continue
    if (!firstExisting) firstExisting = dir
    if (hasInstallerFiles(dir)) return dir
  }
  if (firstExisting) return firstExisting

  if (isExistingDir('/data')) return '/data/downloads'
  return path.join(root, 'data', 'downloads')
}

export function readPackageVersion(appRoot) {
  const roots = [path.resolve(appRoot || process.cwd()), process.cwd()]
  for (const base of roots) {
    try {
      const raw = fs.readFileSync(path.join(base, 'package.json'), 'utf8')
      const pkg = JSON.parse(raw)
      if (pkg && typeof pkg.version === 'string' && pkg.version.trim()) {
        return pkg.version.trim()
      }
    } catch {
      // 尝试下一个候选路径
    }
  }
  return '0.0.0'
}

/** 从文件名提取语义化版本号，例如 StoryboardCanvas-0.1.0-arm64.dmg → [0, 1, 0] */
export function parseSemverFromFilename(filename) {
  const m = String(filename || '').match(/(?:^|[-_vV])(\d+)\.(\d+)\.(\d+)(?:[-_.+]|$)/)
  if (!m) return null
  return [Number(m[1]), Number(m[2]), Number(m[3])]
}

function compareSemver(a, b) {
  for (let i = 0; i < 3; i++) {
    if (a[i] !== b[i]) return a[i] - b[i]
  }
  return 0
}

/** 从文件名推断目标架构 */
export function detectArchFromFilename(filename) {
  const lower = String(filename || '').toLowerCase()
  if (/(?:^|[-_.])(universal)(?:[-_.]|$)/.test(lower)) return 'universal'
  if (/(?:^|[-_.])(arm64|aarch64|apple[-_]?silicon)(?:[-_.]|$)/.test(lower)) return 'arm64'
  if (/(?:^|[-_.])(x64|x86_64|amd64|win64)(?:[-_.]|$)/.test(lower)) return 'x64'
  if (/(?:^|[-_.])(ia32|x86|win32)(?:[-_.]|$)/.test(lower)) return 'x86'
  return null
}

export function downloadMimeFor(filename) {
  const ext = path.extname(String(filename || '')).toLowerCase()
  return DOWNLOAD_MIME[ext] || 'application/octet-stream'
}

export function buildContentDisposition(filename) {
  const clean = String(filename || '').replace(/[\r\n]/g, '')
  const isPureAsciiSafe = /^[\x20-\x7e]+$/.test(clean) && !clean.includes('"') && !clean.includes('\\')
  if (isPureAsciiSafe) {
    return `attachment; filename="${clean}"`
  }
  const fallback = clean.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_') || 'download'
  const encoded = encodeURIComponent(clean).replace(/['()*]/g, (ch) =>
    `%${ch.charCodeAt(0).toString(16).toUpperCase()}`,
  )
  return `attachment; filename="${fallback}"; filename*=UTF-8''${encoded}`
}

function pickLatestForPlatform(items, preferredExt) {
  if (!items.length) {
    return {
      available: false,
      filename: null,
      size: 0,
      url: null,
      updatedAt: null,
      arch: null,
    }
  }
  const sorted = [...items].sort((a, b) => {
    if (a.semver && b.semver) {
      const cmp = compareSemver(b.semver, a.semver)
      if (cmp !== 0) return cmp
    }
    if (b.mtimeMs !== a.mtimeMs) return b.mtimeMs - a.mtimeMs
    const aPref = a.ext === preferredExt ? 1 : 0
    const bPref = b.ext === preferredExt ? 1 : 0
    if (bPref !== aPref) return bPref - aPref
    return b.filename.localeCompare(a.filename)
  })
  const best = sorted[0]
  return {
    available: true,
    filename: best.filename,
    size: best.size,
    url: `/downloads/${encodeURIComponent(best.filename)}`,
    updatedAt: new Date(best.mtimeMs).toISOString(),
    arch: best.arch,
  }
}

/** 从请求头推导当前访问根地址（兼容反向代理的 X-Forwarded-Proto / X-Forwarded-Host） */
export function resolveWebOrigin(req) {
  const pickFirst = (val) => {
    const raw = Array.isArray(val) ? val[0] : String(val || '')
    return raw.split(',')[0].trim()
  }

  const forwardedProto = pickFirst(req?.headers?.['x-forwarded-proto']).toLowerCase()
  const proto =
    forwardedProto === 'https' || forwardedProto === 'http'
      ? forwardedProto
      : req?.socket?.encrypted
        ? 'https'
        : 'http'

  const forwardedHost = pickFirst(req?.headers?.['x-forwarded-host'])
  const rawHost = forwardedHost || pickFirst(req?.headers?.host)
  const safeHost = rawHost.replace(/[\r\n/\s]/g, '')
  if (safeHost) {
    return `${proto}://${safeHost}`
  }

  const envPublic = String(process.env.SB_PUBLIC_URL || '').trim().replace(/\/+$/, '')
  if (envPublic) return envPublic

  return 'http://127.0.0.1:5273'
}

export async function buildDownloadsManifest(req, appRoot) {
  const dir = resolveDownloadsDir(appRoot)
  const macosItems = []
  const windowsItems = []

  try {
    const realDir = await fsp.realpath(dir)
    const entries = await fsp.readdir(realDir, { withFileTypes: true })
    for (const entry of entries) {
      const name = entry.name
      if (!isCandidateInstallerName(name)) continue
      const fullPath = path.join(realDir, name)
      let realFile
      let stat
      try {
        realFile = await fsp.realpath(fullPath)
        const rel = path.relative(realDir, realFile)
        if (!rel || rel.startsWith('..') || path.isAbsolute(rel) || rel.includes(path.sep)) continue
        stat = await fsp.stat(realFile)
      } catch {
        continue
      }
      if (!stat.isFile()) continue
      const ext = path.extname(name).toLowerCase()
      const item = {
        filename: name,
        ext,
        size: stat.size,
        mtimeMs: stat.mtimeMs,
        semver: parseSemverFromFilename(name),
        arch: detectArchFromFilename(name),
      }
      if (MACOS_EXTS.has(ext)) macosItems.push(item)
      else if (WINDOWS_EXTS.has(ext)) windowsItems.push(item)
    }
  } catch {
    // 目录不存在或不可读时按空清单返回，不抛 500
  }

  return {
    ok: true,
    version: readPackageVersion(appRoot),
    macos: pickLatestForPlatform(macosItems, '.dmg'),
    windows: pickLatestForPlatform(windowsItems, '.exe'),
    web: {
      available: true,
      url: resolveWebOrigin(req),
    },
  }
}

/**
 * 校验 /downloads/:filename 的原始路径段，仅允许单个安全文件名（basename）。
 * 返回合法文件名，非法时返回 null。
 */
export function parseSafeDownloadFilename(rawSegment) {
  if (!rawSegment || typeof rawSegment !== 'string') return null
  // 解码前即拦截斜杠、反斜杠、编码分隔符与空字节
  if (/[/\\\0]/.test(rawSegment) || /%(?:2f|5c|00)/i.test(rawSegment)) return null

  let decoded
  try {
    decoded = decodeURIComponent(rawSegment)
  } catch {
    return null
  }

  if (!decoded || decoded === '.' || decoded === '..') return null
  if (decoded.includes('..') || /[/\\\0\r\n]/.test(decoded)) return null
  if (path.basename(decoded) !== decoded) return null
  return decoded
}

function sendJson(res, statusCode, payload, isHead = false) {
  res.statusCode = statusCode
  res.setHeader('Content-Type', 'application/json; charset=utf-8')
  res.setHeader('Cache-Control', 'no-store')
  if (isHead) {
    res.end()
    return
  }
  res.end(JSON.stringify(payload))
}

function parseSingleByteRange(rangeHeader, totalSize) {
  const raw = String(rangeHeader || '').trim()
  if (!raw) return null
  const m = raw.match(/^bytes=(\d*)-(\d*)$/i)
  if (!m || (!m[1] && !m[2])) return { invalid: true }
  if (totalSize <= 0) return { invalid: true }

  let start
  let end
  if (!m[1] && m[2]) {
    const suffixLen = Number(m[2])
    if (!Number.isSafeInteger(suffixLen) || suffixLen <= 0) return { invalid: true }
    start = Math.max(0, totalSize - suffixLen)
    end = totalSize - 1
  } else {
    start = Number(m[1])
    end = m[2] ? Math.min(Number(m[2]), totalSize - 1) : totalSize - 1
  }

  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || start >= totalSize || start > end) {
    return { invalid: true }
  }
  return { start, end }
}

function streamFileRange(res, filePath, options) {
  const stream = fs.createReadStream(filePath, options)
  const cleanup = () => {
    if (!stream.destroyed) stream.destroy()
  }
  res.on('close', cleanup)
  stream.on('error', () => {
    res.off('close', cleanup)
    if (!res.headersSent) {
      res.statusCode = 500
      res.end()
    } else if (!res.writableEnded) {
      res.destroy()
    }
  })
  stream.pipe(res)
}

/**
 * 统一挂载入口：处理 GET/HEAD /api/downloads/manifest 与 GET/HEAD /downloads/:filename。
 * 命中返回 true，未命中返回 false。
 */
export async function handleDownloadsHttp(req, res, url, appRoot) {
  const urlPath = String(url || req?.url || '').split('?')[0]
  const method = String(req?.method || 'GET').toUpperCase()
  const isHead = method === 'HEAD'

  if (urlPath === '/api/downloads/manifest') {
    if (method !== 'GET' && method !== 'HEAD') {
      res.setHeader('Allow', 'GET, HEAD')
      sendJson(res, 405, { ok: false, message: '只支持 GET / HEAD' })
      return true
    }
    const manifest = await buildDownloadsManifest(req, appRoot)
    sendJson(res, 200, manifest, isHead)
    return true
  }

  if (urlPath === '/downloads' || urlPath.startsWith('/downloads/')) {
    if (method !== 'GET' && method !== 'HEAD') {
      res.setHeader('Allow', 'GET, HEAD')
      sendJson(res, 405, { ok: false, message: '只支持 GET / HEAD' })
      return true
    }

    const rawSegment = urlPath.startsWith('/downloads/') ? urlPath.slice('/downloads/'.length) : ''
    const filename = parseSafeDownloadFilename(rawSegment)
    if (!filename) {
      sendJson(res, 400, { ok: false, message: '非法文件名' }, isHead)
      return true
    }

    const dir = resolveDownloadsDir(appRoot)
    const candidatePath = path.resolve(dir, filename)
    const rel = path.relative(dir, candidatePath)
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel) || rel.includes(path.sep)) {
      sendJson(res, 400, { ok: false, message: '非法文件名' }, isHead)
      return true
    }

    let realDir
    let realFile
    let stat
    try {
      realDir = await fsp.realpath(dir)
      realFile = await fsp.realpath(candidatePath)
      const realRel = path.relative(realDir, realFile)
      if (!realRel || realRel.startsWith('..') || path.isAbsolute(realRel) || realRel.includes(path.sep)) {
        sendJson(res, 400, { ok: false, message: '非法文件名' }, isHead)
        return true
      }
      stat = await fsp.stat(realFile)
      if (!stat.isFile()) {
        sendJson(res, 404, { ok: false, message: '文件不存在' }, isHead)
        return true
      }
    } catch {
      sendJson(res, 404, { ok: false, message: '文件不存在' }, isHead)
      return true
    }

    const size = stat.size
    const etag = `W/"${size.toString(16)}-${Math.trunc(stat.mtimeMs).toString(16)}"`
    res.setHeader('Content-Type', downloadMimeFor(filename))
    res.setHeader('Content-Disposition', buildContentDisposition(filename))
    res.setHeader('Accept-Ranges', 'bytes')
    res.setHeader('Last-Modified', stat.mtime.toUTCString())
    res.setHeader('ETag', etag)
    res.setHeader('Cache-Control', 'no-cache')

    const rangeHeader = req?.headers?.range
    if (rangeHeader) {
      const parsed = parseSingleByteRange(rangeHeader, size)
      if (!parsed || parsed.invalid) {
        res.statusCode = 416
        res.setHeader('Content-Range', `bytes */${size}`)
        res.setHeader('Content-Length', '0')
        res.end()
        return true
      }
      const { start, end } = parsed
      res.statusCode = 206
      res.setHeader('Content-Range', `bytes ${start}-${end}/${size}`)
      res.setHeader('Content-Length', String(end - start + 1))
      if (isHead) {
        res.end()
        return true
      }
      streamFileRange(res, realFile, { start, end })
      return true
    }

    res.statusCode = 200
    res.setHeader('Content-Length', String(size))
    if (isHead) {
      res.end()
      return true
    }
    streamFileRange(res, realFile)
    return true
  }

  return false
}
