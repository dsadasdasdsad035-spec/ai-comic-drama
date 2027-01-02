/**
 * 热点发现宿主：托管内置 MediaCrawler（vendor/MediaCrawler）子进程与结果解析。
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import { spawn } from 'node:child_process'
import { resolveStateRoot } from './paths.mjs'
import { dtkBaseCandidates } from './ingest.mjs'
import { getSetting, openDb, resolveRoot } from './db.mjs'

export const DTK_PLATFORMS = [
  { id: 'bilibili', label: 'B站 (DTK · 搜索/热门/热榜)' },
  { id: 'tiktok', label: 'TikTok (DTK · 搜索)' },
  { id: 'douyin', label: '抖音 (DTK · 仅热搜榜)' },
]

export const HOTSPOT_PLATFORMS = [
  { id: 'bili', label: 'B站' },
  { id: 'dy', label: '抖音' },
  { id: 'xhs', label: '小红书' },
  { id: 'ks', label: '快手' },
  { id: 'wb', label: '微博' },
  { id: 'zhihu', label: '知乎' },
  { id: 'tieba', label: '贴吧' },
]

export function mediaCrawlerDir(root) {
  return path.join(root, 'vendor', 'MediaCrawler')
}

export function resolveCrawlerPython(root) {
  const dir = mediaCrawlerDir(root)
  const venvPy = path.join(dir, '.venv', 'bin', 'python')
  if (fs.existsSync(venvPy)) return venvPy
  return 'python3'
}

export function hotspotCookiesPath(root) {
  return path.join(resolveStateRoot(root), 'hotspot-cookies.json')
}

function normalizeUserId(userId) {
  const u = String(userId ?? '').trim()
  return u || 'local'
}

function resolveCookieCipherKey(root) {
  const envSecret = String(process.env.HOTSPOT_COOKIE_SECRET || process.env.SB_SESSION_SECRET || '').trim()
  if (envSecret) {
    return crypto.createHash('sha256').update(envSecret).digest()
  }
  const keyFile = path.join(resolveStateRoot(root), '.hotspot-cookie-key')
  try {
    if (fs.existsSync(keyFile)) {
      const existing = fs.readFileSync(keyFile, 'utf8').trim()
      if (existing) return crypto.createHash('sha256').update(existing).digest()
    }
    fs.mkdirSync(path.dirname(keyFile), { recursive: true })
    const generated = crypto.randomBytes(32).toString('hex')
    fs.writeFileSync(keyFile, generated, { encoding: 'utf8', mode: 0o600 })
    try { fs.chmodSync(keyFile, 0o600) } catch { /* ignore */ }
    return crypto.createHash('sha256').update(generated).digest()
  } catch {
    return crypto.createHash('sha256').update(`hotspot-fallback-${os.hostname()}`).digest()
  }
}

function encryptCookieValue(root, plain) {
  const key = resolveCookieCipherKey(root)
  const iv = crypto.randomBytes(12)
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv)
  const enc = Buffer.concat([cipher.update(String(plain), 'utf8'), cipher.final()])
  const tag = cipher.getAuthTag()
  return `v1:${iv.toString('hex')}:${tag.toString('hex')}:${enc.toString('hex')}`
}

function decryptCookieValue(root, payload) {
  const s = String(payload || '').trim()
  if (!s.startsWith('v1:')) return ''
  const parts = s.split(':')
  if (parts.length !== 4) return ''
  try {
    const key = resolveCookieCipherKey(root)
    const iv = Buffer.from(parts[1], 'hex')
    const tag = Buffer.from(parts[2], 'hex')
    const enc = Buffer.from(parts[3], 'hex')
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv)
    decipher.setAuthTag(tag)
    return Buffer.concat([decipher.update(enc), decipher.final()]).toString('utf8')
  } catch {
    return ''
  }
}

function ensureHotspotCookiesTable(root) {
  try {
    const db = openDb(resolveRoot(root))
    db.exec(`
      CREATE TABLE IF NOT EXISTS hotspot_cookies (
        user_id    TEXT NOT NULL,
        platform   TEXT NOT NULL,
        cookie_enc TEXT NOT NULL,
        status     TEXT NOT NULL DEFAULT 'valid',
        updated_at TEXT NOT NULL,
        PRIMARY KEY (user_id, platform)
      );
    `)
    return db
  } catch {
    return null
  }
}

export function readHotspotCookies(root) {
  try {
    const p = hotspotCookiesPath(root)
    if (!fs.existsSync(p)) return {}
    const j = JSON.parse(fs.readFileSync(p, 'utf8'))
    return j && typeof j === 'object' ? j : {}
  } catch {
    return {}
  }
}

export function saveHotspotCookie(root, platform, cookie, userId = 'local') {
  const val = String(cookie || '').trim()
  if (!val) return
  const plat = String(platform || 'bili').trim()
  const uid = normalizeUserId(userId)
  const now = new Date().toISOString()
  const enc = encryptCookieValue(root, val)
  const db = ensureHotspotCookiesTable(root)
  if (db) {
    db.prepare(
      `INSERT INTO hotspot_cookies (user_id, platform, cookie_enc, status, updated_at)
       VALUES (?, ?, ?, 'valid', ?)
       ON CONFLICT(user_id, platform) DO UPDATE SET
         cookie_enc = excluded.cookie_enc,
         status = 'valid',
         updated_at = excluded.updated_at`,
    ).run(uid, plat, enc, now)
  }
  if (uid === 'local') {
    try {
      const p = hotspotCookiesPath(root)
      fs.mkdirSync(path.dirname(p), { recursive: true })
      const cur = readHotspotCookies(root)
      cur[plat] = enc
      fs.writeFileSync(p, JSON.stringify(cur, null, 2), { encoding: 'utf8', mode: 0o600 })
      try { fs.chmodSync(p, 0o600) } catch { /* ignore */ }
    } catch {
      /* ignore */
    }
  }
}

export function markHotspotCookieExpired(root, platform, userId = 'local') {
  const plat = String(platform || 'bili').trim()
  const uid = normalizeUserId(userId)
  const db = ensureHotspotCookiesTable(root)
  if (!db) return
  db.prepare(
    `UPDATE hotspot_cookies SET status = 'expired', updated_at = ? WHERE user_id = ? AND platform = ?`,
  ).run(new Date().toISOString(), uid, plat)
}

export function deleteHotspotCookie(root, platform, userId = 'local') {
  const plat = String(platform || 'bili').trim()
  const uid = normalizeUserId(userId)
  const db = ensureHotspotCookiesTable(root)
  if (db) {
    db.prepare(`DELETE FROM hotspot_cookies WHERE user_id = ? AND platform = ?`).run(uid, plat)
  }
  if (uid === 'local') {
    try {
      const p = hotspotCookiesPath(root)
      if (fs.existsSync(p)) {
        const cur = readHotspotCookies(root)
        if (plat in cur) {
          delete cur[plat]
          fs.writeFileSync(p, JSON.stringify(cur, null, 2), { encoding: 'utf8', mode: 0o600 })
          try { fs.chmodSync(p, 0o600) } catch { /* ignore */ }
        }
      }
    } catch {
      /* ignore */
    }
  }
  return { ok: true, platform: plat }
}

export function getHotspotCookieStatus(root, userId = 'local') {
  const uid = normalizeUserId(userId)
  const map = {}
  for (const p of HOTSPOT_PLATFORMS) {
    map[p.id] = { hasCookie: false, status: 'none', updatedAt: null }
  }
  const db = ensureHotspotCookiesTable(root)
  if (db) {
    const rows = db
      .prepare(`SELECT platform, status, updated_at FROM hotspot_cookies WHERE user_id = ?`)
      .all(uid)
    for (const r of rows) {
      const plat = String(r.platform || '')
      if (!plat) continue
      map[plat] = {
        hasCookie: true,
        status: r.status === 'expired' ? 'expired' : 'valid',
        updatedAt: r.updated_at || null,
      }
    }
  }
  for (const p of HOTSPOT_PLATFORMS) {
    if (!map[p.id].hasCookie && resolveHotspotCookie(root, p.id, uid)) {
      map[p.id] = { hasCookie: true, status: 'valid', updatedAt: null }
    }
  }
  return map
}

function parseEnvCookie(filePath, keyName) {
  try {
    if (!fs.existsSync(filePath)) return ''
    const lines = fs.readFileSync(filePath, 'utf8').split(/\r?\n/)
    for (const line of lines) {
      const m = line.match(/^\s*([A-Za-z0-9_]+)\s*=\s*(.*)\s*$/)
      if (!m || m[1] !== keyName) continue
      return m[2].replace(/^['"]|['"]$/g, '').trim()
    }
  } catch {
    /* ignore */
  }
  return ''
}

export function resolveHotspotCookie(root, platform, userId = 'local') {
  const plat = String(platform || 'bili').trim()
  const uid = normalizeUserId(userId)
  const db = ensureHotspotCookiesTable(root)
  if (db) {
    const row = db
      .prepare(`SELECT cookie_enc FROM hotspot_cookies WHERE user_id = ? AND platform = ?`)
      .get(uid, plat)
    if (row?.cookie_enc) {
      const dec = decryptCookieValue(root, row.cookie_enc)
      if (dec) return dec
    }
  }
  if (uid === 'local') {
    const saved = String(readHotspotCookies(root)[plat] || '').trim()
    if (saved) {
      if (saved.startsWith('v1:')) {
        const dec = decryptCookieValue(root, saved)
        if (dec) return dec
      } else {
        return saved
      }
    }
  }
  const envKey = `HOTSPOT_COOKIE_${plat.toUpperCase()}`
  const envFiles = [
    path.join(os.homedir(), '.canghe-skills', '.env'),
    path.join(root, '.canghe-skills', '.env'),
    path.join(root, '.env'),
  ]
  for (const f of envFiles) {
    const v = parseEnvCookie(f, envKey)
    if (v) return v
  }
  return String(process.env[envKey] || '').trim()
}

export function resolveDtkConfig(root, overrideCfg = null) {
  let cfg = overrideCfg && typeof overrideCfg === 'object' ? overrideCfg : null
  if (!cfg) {
    try {
      const app = getSetting('app') || {}
      cfg = app.creative?.ingest?.dtk || app.ingest?.dtk || {}
    } catch {
      cfg = {}
    }
  }
  const baseUrl = String(
    cfg.baseUrl || process.env.DTK_BASE_URL || process.env.SB_DTK_URL || 'http://127.0.0.1:8000',
  )
    .trim()
    .replace(/\/+$/, '')
  let apiKey = String(cfg.apiKey || '').trim()
  if (!apiKey) {
    const envFiles = [
      path.join(os.homedir(), '.canghe-skills', '.env'),
      path.join(root, '.canghe-skills', '.env'),
      path.join(root, '.env'),
    ]
    for (const f of envFiles) {
      const v = parseEnvCookie(f, 'DTK_API_KEY') || parseEnvCookie(f, 'SB_DTK_API_KEY')
      if (v) {
        apiKey = v
        break
      }
    }
  }
  if (!apiKey) apiKey = String(process.env.DTK_API_KEY || process.env.SB_DTK_API_KEY || '').trim()
  return { baseUrl, apiKey, configured: Boolean(baseUrl) }
}

function isHeadlessDockerEnv() {
  if (fs.existsSync('/.dockerenv')) return true
  if (process.platform === 'linux' && !process.env.DISPLAY && !process.env.WAYLAND_DISPLAY) {
    return true
  }
  return false
}

export function canUseDesktopQrLogin(root) {
  if (isHeadlessDockerEnv()) return false
  const dir = mediaCrawlerDir(root)
  const venvPy = path.join(dir, '.venv', 'bin', 'python')
  const scriptPath = path.join(root, 'scripts', 'hotspot_qr_login.py')
  return fs.existsSync(venvPy) && fs.existsSync(scriptPath)
}

export function hotspotStatus(root, dtkOverride = null, userId = 'local') {
  const dir = mediaCrawlerDir(root)
  const entry = path.join(dir, 'main.py')
  const venvPy = path.join(dir, '.venv', 'bin', 'python')
  const cookieStatus = getHotspotCookieStatus(root, userId)
  const savedPlatforms = HOTSPOT_PLATFORMS.map((p) => p.id).filter(
    (id) => Boolean(cookieStatus[id]?.hasCookie),
  )
  const dtk = resolveDtkConfig(root, dtkOverride)
  return {
    ok: fs.existsSync(entry) || dtk.configured,
    crawlerDir: dir,
    hasEntry: fs.existsSync(entry),
    hasVenv: fs.existsSync(venvPy),
    desktopQrSupported: canUseDesktopQrLogin(root),
    python: resolveCrawlerPython(root),
    platforms: HOTSPOT_PLATFORMS,
    savedPlatforms,
    cookieStatus,
    dtk: {
      configured: dtk.configured,
      baseUrl: dtk.baseUrl,
      hasKey: Boolean(dtk.apiKey),
      platforms: DTK_PLATFORMS,
    },
  }
}

const qrSessions = new Map()
const QR_SESSION_TTL_MS = 5 * 60_000
const BILI_UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36'

function cleanupExpiredQrSessions() {
  const now = Date.now()
  for (const [id, sess] of qrSessions.entries()) {
    if (now - sess.createdAt > QR_SESSION_TTL_MS) {
      if (sess.child) {
        try { sess.child.kill('SIGTERM') } catch { /* ignore */ }
      }
      qrSessions.delete(id)
    }
  }
}

function extractBiliCookieFromResponse(res, fallbackUrl = '') {
  const pairs = new Map()
  const setCookies = typeof res.headers.getSetCookie === 'function' ? res.headers.getSetCookie() : []
  for (const raw of setCookies) {
    const first = String(raw || '').split(';')[0].trim()
    const eq = first.indexOf('=')
    if (eq > 0) {
      const k = first.slice(0, eq).trim()
      const v = first.slice(eq + 1).trim()
      if (k && v) pairs.set(k, v)
    }
  }
  if (fallbackUrl) {
    try {
      const u = new URL(fallbackUrl)
      for (const key of ['DedeUserID', 'DedeUserID__ckMd5', 'SESSDATA', 'bili_jct', 'sid']) {
        const val = u.searchParams.get(key)
        if (val && !pairs.has(key)) pairs.set(key, val)
      }
    } catch {
      /* ignore */
    }
  }
  return Array.from(pairs.entries())
    .map(([k, v]) => `${k}=${v}`)
    .join('; ')
}

export async function startHotspotQrLogin(root, { platform = 'bili', userId = 'local' } = {}) {
  cleanupExpiredQrSessions()
  const plat = String(platform || 'bili').trim().toLowerCase()
  const uid = normalizeUserId(userId)

  if (plat === 'bili') {
    try {
      const r = await fetch('https://passport.bilibili.com/x/passport-login/web/qrcode/generate', {
        headers: {
          'User-Agent': BILI_UA,
          Referer: 'https://www.bilibili.com/',
          Accept: 'application/json',
        },
        signal: AbortSignal.timeout(12_000),
      })
      const j = await r.json()
      const qrUrl = String(j?.data?.url || '').trim()
      const qrcodeKey = String(j?.data?.qrcode_key || '').trim()
      if (j?.code !== 0 || !qrUrl || !qrcodeKey) {
        return {
          ok: false,
          status: 'error',
          message: j?.message || '获取 B站官方登录二维码失败',
        }
      }
      const sessionId = `qr_${crypto.randomBytes(12).toString('hex')}`
      qrSessions.set(sessionId, {
        sessionId,
        mode: 'bili_http',
        platform: 'bili',
        userId: uid,
        qrcodeKey,
        qrUrl,
        status: 'pending',
        message: '请使用哔哩哔哩 App 扫描二维码登录',
        createdAt: Date.now(),
      })
      return {
        ok: true,
        sessionId,
        mode: 'bili_http',
        platform: 'bili',
        qrUrl,
        status: 'pending',
        message: '请使用哔哩哔哩 App 扫描二维码登录',
      }
    } catch (e) {
      return {
        ok: false,
        status: 'error',
        message: `请求 B站二维码接口失败：${e?.message || String(e)}`,
      }
    }
  }

  const desktopSupported = ['dy', 'xhs', 'ks', 'wb', 'zhihu', 'tieba']
  if (!desktopSupported.includes(plat)) {
    return {
      ok: false,
      status: 'error',
      message: `暂不支持平台 ${plat} 的扫码登录`,
    }
  }

  if (!canUseDesktopQrLogin(root)) {
    return {
      ok: false,
      degraded: true,
      code: 'HEADLESS_UNSUPPORTED',
      status: 'error',
      message: '该平台在线上版受机房风控限制，请展开下方手动粘贴 Cookie 或使用本地桌面端扫码',
    }
  }

  const py = resolveCrawlerPython(root)
  const scriptPath = path.join(root, 'scripts', 'hotspot_qr_login.py')
  const sessionId = `qr_${crypto.randomBytes(12).toString('hex')}`
  const child = spawn(py, [scriptPath, '--platform', plat, '--timeout', '180'], {
    cwd: root,
    env: { ...process.env, PYTHONIOENCODING: 'utf-8' },
    stdio: ['ignore', 'pipe', 'pipe'],
  })

  const sess = {
    sessionId,
    mode: 'desktop_browser',
    platform: plat,
    userId: uid,
    status: 'pending',
    message: '已在本地打开登录窗口，请扫码（如有滑块请顺手完成验证），登录成功后将自动保存并关闭窗口',
    createdAt: Date.now(),
    child,
  }
  qrSessions.set(sessionId, sess)

  let buf = ''
  child.stdout.on('data', (chunk) => {
    buf += chunk.toString()
    const lines = buf.split(/\r?\n/)
    buf = lines.pop() || ''
    for (const line of lines) {
      const s = line.trim()
      if (!s) continue
      try {
        const evt = JSON.parse(s)
        if (evt.event === 'confirmed' && evt.cookie) {
          saveHotspotCookie(root, plat, String(evt.cookie), uid)
          sess.status = 'confirmed'
          sess.message = '登录成功，Cookie 已加密保存'
        } else if (evt.event === 'expired') {
          sess.status = 'expired'
          sess.message = '登录超时，请重新发起扫码'
        } else if (evt.event === 'cancelled') {
          sess.status = 'expired'
          sess.message = '登录窗口已关闭'
        } else if (evt.event === 'error') {
          sess.status = 'error'
          sess.message = String(evt.message || '桌面端扫码异常')
        }
      } catch {
        /* ignore non-json stdout */
      }
    }
  })

  child.on('error', (err) => {
    sess.status = 'error'
    sess.message = `无法启动桌面端扫码进程：${err.message}`
  })

  child.on('close', () => {
    sess.child = null
    if (sess.status === 'pending') {
      sess.status = 'expired'
      sess.message = '登录窗口已关闭，未检测到有效登录态'
    }
  })

  return {
    ok: true,
    sessionId,
    mode: 'desktop_browser',
    platform: plat,
    status: 'pending',
    message: sess.message,
  }
}

export async function pollHotspotQrLogin(root, { sessionId = '', userId = 'local' } = {}) {
  cleanupExpiredQrSessions()
  const sid = String(sessionId || '').trim()
  const uid = normalizeUserId(userId)
  const sess = qrSessions.get(sid)
  if (!sess || sess.userId !== uid) {
    return { ok: false, status: 'expired', message: '扫码会话不存在或已过期，请重新刷新二维码' }
  }

  if (sess.mode === 'bili_http') {
    if (sess.status === 'confirmed' || sess.status === 'expired' || sess.status === 'error') {
      return { ok: sess.status === 'confirmed', status: sess.status, message: sess.message }
    }
    try {
      const r = await fetch(
        `https://passport.bilibili.com/x/passport-login/web/qrcode/poll?qrcode_key=${encodeURIComponent(sess.qrcodeKey)}`,
        {
          headers: {
            'User-Agent': BILI_UA,
            Referer: 'https://www.bilibili.com/',
            Accept: 'application/json',
          },
          signal: AbortSignal.timeout(12_000),
        },
      )
      const j = await r.json()
      const code = Number(j?.data?.code ?? -1)
      if (code === 86101) {
        sess.status = 'pending'
        sess.message = '等待扫描二维码…'
      } else if (code === 86090) {
        sess.status = 'scanned'
        sess.message = '已扫码，请在哔哩哔哩 App 中点击确认登录'
      } else if (code === 86038) {
        sess.status = 'expired'
        sess.message = '二维码已过期，请点击刷新'
        qrSessions.delete(sid)
      } else if (code === 0) {
        const cookieStr = extractBiliCookieFromResponse(r, String(j?.data?.url || ''))
        if (!cookieStr) {
          sess.status = 'error'
          sess.message = '登录已确认，但未提取到有效登录 Cookie'
          qrSessions.delete(sid)
        } else {
          saveHotspotCookie(root, 'bili', cookieStr, uid)
          sess.status = 'confirmed'
          sess.message = '登录成功，Cookie 已加密保存'
          qrSessions.delete(sid)
        }
      } else {
        sess.status = 'error'
        sess.message = j?.data?.message || j?.message || `B站扫码返回异常状态 (${code})`
      }
      return { ok: sess.status !== 'error', status: sess.status, message: sess.message }
    } catch (e) {
      return { ok: false, status: 'error', message: `轮询 B站扫码状态失败：${e?.message || String(e)}` }
    }
  }

  const out = {
    ok: sess.status !== 'error',
    status: sess.status,
    message: sess.message,
  }
  if (sess.status === 'confirmed' || sess.status === 'expired' || sess.status === 'error') {
    qrSessions.delete(sid)
  }
  return out
}

export function cancelHotspotQrLogin({ sessionId = '', userId = 'local' } = {}) {
  const sid = String(sessionId || '').trim()
  const uid = normalizeUserId(userId)
  const sess = qrSessions.get(sid)
  if (sess && sess.userId === uid) {
    if (sess.child) {
      try { sess.child.kill('SIGTERM') } catch { /* ignore */ }
    }
    qrSessions.delete(sid)
  }
  return { ok: true }
}

function mapDtkPlatform(platform) {
  const p = String(platform || '').toLowerCase()
  if (p === 'dy' || p === 'douyin') return 'douyin'
  if (p === 'bili' || p === 'bilibili') return 'bilibili'
  if (p === 'tiktok') return 'tiktok'
  return ''
}

const ALLOWED_COVER_DOMAINS = [
  'hdslb.com',
  'biliimg.com',
  'bilivideo.com',
  'douyinpic.com',
  'douyinvod.com',
  'byteimg.com',
  'bytedance.com',
  'ibytedtos.com',
  'snssdk.com',
  'pstatp.com',
  'zjcdn.com',
  'tiktokcdn.com',
  'tiktokcdn-us.com',
  'tiktokcdn-eu.com',
  'tiktokv.com',
  'muscdn.com',
  'xhscdn.com',
  'kwimgs.com',
  'yximgs.com',
  'sinaimg.cn',
  'zhimg.com',
  'bdstatic.com',
  'baidu.com',
]

export function normalizeMediaUrl(raw) {
  const s = String(raw || '').trim()
  if (!s) return ''
  if (s.startsWith('//')) return `https:${s}`
  if (s.startsWith('http://')) {
    try {
      const u = new URL(s)
      if (u.hostname.endsWith('.hdslb.com') || u.hostname === 'hdslb.com') {
        u.protocol = 'https:'
        return u.toString()
      }
    } catch {
      /* ignore */
    }
  }
  return s
}

export function isAllowedCoverUrl(raw) {
  try {
    const u = new URL(normalizeMediaUrl(raw))
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return false
    if (u.username || u.password) return false
    const host = u.hostname.toLowerCase()
    if (!host || /^[\d.]+$/.test(host) || host.includes(':')) return false
    return ALLOWED_COVER_DOMAINS.some((d) => host === d || host.endsWith(`.${d}`))
  } catch {
    return false
  }
}

export async function proxyHotspotCover(rawUrl, res) {
  const target = normalizeMediaUrl(rawUrl)
  if (!target || !isAllowedCoverUrl(target)) {
    res.statusCode = 400
    res.setHeader('Content-Type', 'application/json; charset=utf-8')
    res.end(JSON.stringify({ ok: false, error: '不支持的封面地址' }))
    return
  }
  try {
    const upstream = await fetch(target, {
      redirect: 'follow',
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
        Accept: 'image/avif,image/webp,image/apng,image/*,*/*;q=0.8',
      },
      signal: AbortSignal.timeout(12_000),
    })
    if (!upstream.ok) {
      res.statusCode = upstream.status === 404 ? 404 : 502
      res.setHeader('Content-Type', 'application/json; charset=utf-8')
      res.end(JSON.stringify({ ok: false, error: `上游封面返回 HTTP ${upstream.status}` }))
      return
    }
    const contentType = String(upstream.headers.get('content-type') || 'image/jpeg').split(';')[0].trim()
    if (!contentType.startsWith('image/')) {
      res.statusCode = 415
      res.setHeader('Content-Type', 'application/json; charset=utf-8')
      res.end(JSON.stringify({ ok: false, error: '上游返回的不是图片' }))
      return
    }
    const buf = Buffer.from(await upstream.arrayBuffer())
    if (buf.length > 10 * 1024 * 1024) {
      res.statusCode = 413
      res.setHeader('Content-Type', 'application/json; charset=utf-8')
      res.end(JSON.stringify({ ok: false, error: '封面体积超限' }))
      return
    }
    res.statusCode = 200
    res.setHeader('Content-Type', contentType)
    res.setHeader('Cache-Control', 'public, max-age=3600')
    res.setHeader('Content-Length', String(buf.length))
    res.end(buf)
  } catch (e) {
    res.statusCode = 502
    res.setHeader('Content-Type', 'application/json; charset=utf-8')
    res.end(JSON.stringify({ ok: false, error: e?.message || '封面代理失败' }))
  }
}

function parseDurationSec(it) {
  const ms = Number(it?.duration_ms ?? it?.video?.duration_ms ?? 0)
  if (Number.isFinite(ms) && ms > 0) return Math.round(ms / 1000)
  const raw = it?.duration ?? it?.video?.duration ?? it?.length ?? 0
  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) {
    return raw > 36000 ? Math.round(raw / 1000) : Math.round(raw)
  }
  const str = String(raw || '').trim()
  if (/^\d+(?::\d{1,2}){1,2}$/.test(str)) {
    const parts = str.split(':').map((n) => Number(n))
    if (parts.length === 2) return parts[0] * 60 + parts[1]
    if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2]
  }
  const n = Number(str)
  if (Number.isFinite(n) && n > 0) return n > 36000 ? Math.round(n / 1000) : Math.round(n)
  return 0
}

function extractBvid(it, shareUrl) {
  const direct = String(it?.bvid || it?.content_id || '').trim()
  const m1 = direct.match(/BV[0-9A-Za-z]{10}/i)
  if (m1) return m1[0]
  const m2 = String(shareUrl || '').match(/BV[0-9A-Za-z]{10}/i)
  return m2 ? m2[0] : ''
}

function extractCoverUrl(it) {
  return normalizeMediaUrl(
    it?.media?.covers?.[0]?.url ||
      it?.media?.covers?.[0]?.urls?.[0] ||
      it?.media?.images?.[0]?.url ||
      it?.cover_url ||
      it?.cover ||
      it?.pic ||
      it?.thumbnail_url ||
      it?.thumbnail ||
      it?.video?.cover?.url_list?.[0] ||
      it?.video?.origin_cover?.url_list?.[0] ||
      it?.video?.dynamic_cover?.url_list?.[0] ||
      '',
  )
}

function extractVideoUrl(it) {
  return normalizeMediaUrl(
    it?.media?.video?.url ||
      it?.media?.video?.urls?.[0] ||
      it?.media?.streams?.[0]?.url ||
      it?.media?.streams?.[0]?.urls?.[0] ||
      it?.video_url ||
      it?.play_url ||
      it?.video?.play_addr?.url_list?.[0] ||
      '',
  )
}

function normalizeDtkItems(raw, dtkPlatform) {
  const payload = raw?.data?.data || raw?.data
  const list = Array.isArray(payload?.items)
    ? payload.items
    : Array.isArray(payload?.posts)
      ? payload.posts
      : Array.isArray(payload?.list)
        ? payload.list
        : Array.isArray(payload)
          ? payload
          : []
  return list.slice(0, 30).map((it, idx) => {
    const id = String(it.content_id || it.aweme_id || it.bvid || it.id || it.word || idx)
    const title = String(it.title || it.desc || it.description || it.word || it.sentence || '未命名热点').slice(0, 120)
    const author = String(it.author?.nickname || it.author?.name || it.nickname || it.owner?.name || '')
    const likes = Number(
      it.stats?.digg_count ?? it.statistics?.digg_count ?? it.stat?.like ?? it.hot_value ?? it.likes ?? 0,
    )
    const comments = Number(
      it.stats?.comment_count ?? it.statistics?.comment_count ?? it.stat?.reply ?? it.comments ?? 0,
    )
    const plays = Number(
      it.stats?.play_count ?? it.statistics?.play_count ?? it.stat?.view ?? it.play_count ?? 0,
    )
    const shareUrl = String(
      it.web_url ||
        it.share_url ||
        it.url ||
        (dtkPlatform === 'douyin' && (it.content_id || it.aweme_id)
          ? `https://www.douyin.com/video/${it.content_id || it.aweme_id}`
          : '') ||
        (dtkPlatform === 'bilibili' && (it.content_id || it.bvid)
          ? `https://www.bilibili.com/video/${it.content_id || it.bvid}`
          : ''),
    )
    const coverUrl = extractCoverUrl(it)
    const durationSec = parseDurationSec(it)
    const bvid = extractBvid(it, shareUrl)
    const videoUrl = extractVideoUrl(it)
    const platform = String(it.platform || dtkPlatform || '')
    return { id, title, author, likes, comments, plays, url: shareUrl, coverUrl, durationSec, bvid, videoUrl, platform }
  })
}

async function pollDtkTask(base, taskId, headers, deadlineMs) {
  while (Date.now() < deadlineMs) {
    await new Promise((r) => setTimeout(r, 800))
    const r = await fetch(`${base}/api/v1/tasks/${encodeURIComponent(taskId)}`, {
      headers,
      signal: AbortSignal.timeout(15_000),
    })
    const j = await r.json().catch(() => null)
    const state = j?.data?.state
    if (state === 'completed' || state === 'succeeded') return { ok: true, json: j }
    if (state === 'failed' || state === 'cancelled') {
      return {
        ok: false,
        error: j?.data?.error?.message || j?.error?.message || `DTK 任务失败 (${state})`,
      }
    }
  }
  return { ok: false, error: '等待 DTK 任务超时' }
}

export async function runDtkHotspotSearch(
  root,
  { platform = 'bilibili', keyword = '', mode = 'search', dtkConfig = null },
) {
  const dtkPlat = mapDtkPlatform(platform)
  if (!dtkPlat) {
    return { ok: false, error: `DTK 仅支持 B站 / TikTok / 抖音（不支持 ${platform}）`, items: [] }
  }
  const { baseUrl, apiKey } = resolveDtkConfig(root, dtkConfig)
  const candidates = dtkBaseCandidates(baseUrl)
  if (!candidates.length) {
    return { ok: false, error: '未配置 DTK 服务地址', items: [] }
  }
  const kw = String(keyword || '').trim()
  let apiPath = ''
  if (mode === 'trending') {
    if (dtkPlat === 'tiktok') {
      return { ok: false, error: 'DTK 暂不支持 TikTok 热搜榜，请改用关键词搜索', items: [] }
    }
    apiPath = `/api/v1/${dtkPlat}/trending?wait=30`
  } else if (mode === 'popular' || !kw) {
    if (dtkPlat !== 'bilibili') {
      return { ok: false, error: `DTK 热门视频仅支持 B站（${dtkPlat} 请改用热搜榜或搜索）`, items: [] }
    }
    apiPath = `/api/v1/${dtkPlat}/popular?count=20&wait=30`
  } else {
    if (dtkPlat === 'douyin') {
      return {
        ok: false,
        error: 'DTK 服务端当前不支持抖音关键词搜索（仅支持 B站 / TikTok 搜索；抖音支持热搜榜，或切换到 MediaCrawler）',
        items: [],
      }
    }
    const maxCount = dtkPlat === 'bilibili' ? 20 : 20
    apiPath = `/api/v1/${dtkPlat}/search/posts?keyword=${encodeURIComponent(kw)}&count=${maxCount}&wait=30`
  }
  const headers = { Accept: 'application/json' }
  if (apiKey) {
    headers['X-API-Key'] = apiKey
    headers['Authorization'] = `Bearer ${apiKey}`
  }

  let lastErr = ''
  for (const base of candidates) {
    try {
      const r = await fetch(`${base}${apiPath}`, { headers, signal: AbortSignal.timeout(35_000) })
      const text = await r.text()
      let j = null
      try { j = JSON.parse(text) } catch { /* ignore */ }
      if (r.status === 202 && j?.data?.task_id) {
        const polled = await pollDtkTask(base, j.data.task_id, headers, Date.now() + 30_000)
        if (!polled.ok) {
          lastErr = `DTK ${apiPath} 失败：${polled.error}`
          continue
        }
        j = polled.json
      } else if (!r.ok || j?.success === false) {
        const code = j?.error?.code ? `[${j.error.code}] ` : ''
        const msg = j?.error?.message || j?.detail || `HTTP ${r.status}`
        lastErr = `DTK ${apiPath} 失败：${code}${msg}`
        if (r.status === 400 || r.status === 401 || r.status === 403) break
        continue
      }
      const items = normalizeDtkItems(j, dtkPlat)
      return { ok: true, source: 'dtk', items, count: items.length }
    } catch (e) {
      lastErr = e?.message || String(e)
    }
  }
  return { ok: false, error: lastErr || '连不上 DTK 服务', items: [] }
}

/**
 * 调用 MediaCrawler 执行关键词搜索。
 * 注意：MediaCrawler 需要对应平台的登录态（cookie）及 Playwright 浏览器。
 */
const LOGIN_EXPIRED_RE =
  /未登录|请先登录|请登录|登录已过期|登录失效|cookie.*?(过期|失效|无效)|need\s*login|not\s*logged\s*in|account\s*not\s*login/i

export function runHotspotSearch(
  root,
  { platform = 'bili', keyword = '', cookie = '', userId = 'local', timeoutMs = 90_000 },
) {
  const dir = mediaCrawlerDir(root)
  const entry = path.join(dir, 'main.py')
  if (!fs.existsSync(entry)) {
    return Promise.resolve({ ok: false, error: '未找到 vendor/MediaCrawler/main.py', items: [] })
  }
  const kw = String(keyword || '').trim()
  if (!kw) {
    return Promise.resolve({ ok: false, error: '关键词不能为空', items: [] })
  }
  const plat = String(platform || 'bili')
  const uid = normalizeUserId(userId)
  const explicitCookie = String(cookie || '').trim()
  if (explicitCookie) saveHotspotCookie(root, plat, explicitCookie, uid)
  const effectiveCookie = explicitCookie || resolveHotspotCookie(root, plat, uid)
  const py = resolveCrawlerPython(root)
  const outDir = path.join(resolveStateRoot(root), 'hotspot', `${plat}-${Date.now()}`)
  fs.mkdirSync(outDir, { recursive: true })

  const args = [
    entry,
    '--platform', plat,
    '--lt', effectiveCookie ? 'cookie' : 'qrcode',
    '--type', 'search',
    '--keywords', kw,
    '--save_data_option', 'json',
  ]
  const env = {
    ...process.env,
    PYTHONIOENCODING: 'utf-8',
    ...(effectiveCookie ? { COOKIES: effectiveCookie } : {}),
  }

  return new Promise((resolve) => {
    const child = spawn(py, args, { cwd: dir, env, stdio: ['ignore', 'pipe', 'pipe'] })
    let stdout = ''
    let stderr = ''
    const timer = setTimeout(() => {
      try { child.kill('SIGTERM') } catch { /* ignore */ }
      resolve({
        ok: false,
        error: `抓取超时（>${Math.round(timeoutMs / 1000)}s），请确认已安装 Playwright 且提供了有效 Cookie`,
        stdout: stdout.slice(-800),
        stderr: stderr.slice(-800),
        items: [],
      })
    }, timeoutMs)

    child.stdout.on('data', (d) => { stdout += d.toString() })
    child.stderr.on('data', (d) => { stderr += d.toString() })
    child.on('error', (err) => {
      clearTimeout(timer)
      resolve({ ok: false, error: `无法启动 Python 子进程：${err.message}`, items: [] })
    })
    child.on('close', (code) => {
      clearTimeout(timer)
      const items = collectLatestJsonItems(dir, platform)
      const combined = `${stderr}\n${stdout}`
      if (code !== 0 && !items.length) {
        const cookieExpired = Boolean(effectiveCookie) && LOGIN_EXPIRED_RE.test(combined)
        if (cookieExpired) {
          markHotspotCookieExpired(root, plat, uid)
        }
        resolve({
          ok: false,
          cookieExpired,
          error: cookieExpired
            ? '登录已过期，请重新扫码'
            : `MediaCrawler 退出码 ${code}：${(stderr || stdout).trim().slice(-400) || '请先在 vendor/MediaCrawler/.venv 安装依赖并配置 Cookie'}`,
          items: [],
        })
        return
      }
      resolve({ ok: true, items, count: items.length })
    })
  })
}

function collectLatestJsonItems(crawlerDir, platform) {
  const dataDir = path.join(crawlerDir, 'data', platform, 'json')
  if (!fs.existsSync(dataDir)) return []
  try {
    const files = fs
      .readdirSync(dataDir)
      .filter((f) => f.endsWith('.json'))
      .map((f) => ({ f, mtime: fs.statSync(path.join(dataDir, f)).mtimeMs }))
      .sort((a, b) => b.mtime - a.mtime)
    if (!files.length) return []
    const raw = JSON.parse(fs.readFileSync(path.join(dataDir, files[0].f), 'utf8'))
    const arr = Array.isArray(raw) ? raw : []
    return arr.slice(0, 30).map((it, idx) => {
      const shareUrl = String(it.note_url || it.video_url || it.aweme_url || it.url || '')
      return {
        id: String(it.note_id || it.aweme_id || it.video_id || it.bvid || it.id || idx),
        title: String(it.title || it.desc || it.content || '未命名热点').slice(0, 120),
        author: String(it.nickname || it.author || it.user_name || ''),
        likes: Number(it.liked_count || it.digg_count || it.like_count || 0),
        comments: Number(it.comment_count || it.comments_count || 0),
        plays: Number(it.play_count || it.view_count || 0),
        url: shareUrl,
        coverUrl: extractCoverUrl(it),
        durationSec: parseDurationSec(it),
        bvid: extractBvid(it, shareUrl),
        videoUrl: extractVideoUrl(it),
        platform: String(platform || ''),
      }
    })
  } catch {
    return []
  }
}
