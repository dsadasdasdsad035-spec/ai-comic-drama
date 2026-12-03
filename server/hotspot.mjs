/**
 * 热点发现宿主：托管内置 MediaCrawler（vendor/MediaCrawler）子进程与结果解析。
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { resolveStateRoot } from './paths.mjs'
import { dtkBaseCandidates } from './ingest.mjs'
import { getSetting } from './db.mjs'

export const DTK_PLATFORMS = [
  { id: 'douyin', label: '抖音 (DTK)' },
  { id: 'tiktok', label: 'TikTok (DTK)' },
  { id: 'bilibili', label: 'B站 (DTK)' },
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

export function saveHotspotCookie(root, platform, cookie) {
  const val = String(cookie || '').trim()
  if (!val) return
  const p = hotspotCookiesPath(root)
  fs.mkdirSync(path.dirname(p), { recursive: true })
  const cur = readHotspotCookies(root)
  cur[String(platform || 'bili')] = val
  fs.writeFileSync(p, JSON.stringify(cur, null, 2), 'utf8')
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

export function resolveHotspotCookie(root, platform) {
  const plat = String(platform || 'bili').trim()
  const saved = String(readHotspotCookies(root)[plat] || '').trim()
  if (saved) return saved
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

export function resolveDtkConfig(root) {
  let cfg = {}
  try {
    const app = getSetting('app') || {}
    cfg = app.ingest?.dtk || {}
  } catch {
    /* ignore */
  }
  const baseUrl = String(cfg.baseUrl || process.env.DTK_BASE_URL || 'http://127.0.0.1:8000').trim()
  let apiKey = String(cfg.apiKey || '').trim()
  if (!apiKey) {
    const envFiles = [
      path.join(os.homedir(), '.canghe-skills', '.env'),
      path.join(root, '.canghe-skills', '.env'),
      path.join(root, '.env'),
    ]
    for (const f of envFiles) {
      const v = parseEnvCookie(f, 'DTK_API_KEY')
      if (v) {
        apiKey = v
        break
      }
    }
  }
  if (!apiKey) apiKey = String(process.env.DTK_API_KEY || '').trim()
  return { baseUrl, apiKey, configured: Boolean(baseUrl) }
}

export function hotspotStatus(root) {
  const dir = mediaCrawlerDir(root)
  const entry = path.join(dir, 'main.py')
  const venvPy = path.join(dir, '.venv', 'bin', 'python')
  const savedPlatforms = HOTSPOT_PLATFORMS.map((p) => p.id).filter((id) => Boolean(resolveHotspotCookie(root, id)))
  const dtk = resolveDtkConfig(root)
  return {
    ok: fs.existsSync(entry) || dtk.configured,
    crawlerDir: dir,
    hasEntry: fs.existsSync(entry),
    hasVenv: fs.existsSync(venvPy),
    python: resolveCrawlerPython(root),
    platforms: HOTSPOT_PLATFORMS,
    savedPlatforms,
    dtk: {
      configured: dtk.configured,
      baseUrl: dtk.baseUrl,
      hasKey: Boolean(dtk.apiKey),
      platforms: DTK_PLATFORMS,
    },
  }
}

function mapDtkPlatform(platform) {
  const p = String(platform || '').toLowerCase()
  if (p === 'dy' || p === 'douyin') return 'douyin'
  if (p === 'bili' || p === 'bilibili') return 'bilibili'
  if (p === 'tiktok') return 'tiktok'
  return ''
}

function normalizeDtkItems(raw, dtkPlatform) {
  const list = Array.isArray(raw?.data?.items)
    ? raw.data.items
    : Array.isArray(raw?.data?.posts)
      ? raw.data.posts
      : Array.isArray(raw?.data?.list)
        ? raw.data.list
        : Array.isArray(raw?.data)
          ? raw.data
          : []
  return list.slice(0, 30).map((it, idx) => {
    const id = String(it.aweme_id || it.bvid || it.id || it.word || idx)
    const title = String(it.desc || it.title || it.word || it.sentence || '未命名热点').slice(0, 120)
    const author = String(it.author?.nickname || it.author?.name || it.nickname || it.owner?.name || '')
    const likes = Number(it.statistics?.digg_count || it.stat?.like || it.hot_value || it.likes || 0)
    const comments = Number(it.statistics?.comment_count || it.stat?.reply || it.comments || 0)
    const shareUrl = String(
      it.share_url ||
        it.url ||
        (dtkPlatform === 'douyin' && it.aweme_id ? `https://www.douyin.com/video/${it.aweme_id}` : '') ||
        (dtkPlatform === 'bilibili' && it.bvid ? `https://www.bilibili.com/video/${it.bvid}` : ''),
    )
    const coverUrl = String(it.cover || it.pic || it.video?.cover?.url_list?.[0] || '')
    return { id, title, author, likes, comments, url: shareUrl, coverUrl }
  })
}

export async function runDtkHotspotSearch(root, { platform = 'douyin', keyword = '', mode = 'search' }) {
  const dtkPlat = mapDtkPlatform(platform)
  if (!dtkPlat) {
    return { ok: false, error: `DTK 仅支持抖音 / TikTok / B站（不支持 ${platform}）`, items: [] }
  }
  const { baseUrl, apiKey } = resolveDtkConfig(root)
  const candidates = dtkBaseCandidates(baseUrl)
  if (!candidates.length) {
    return { ok: false, error: '未配置 DTK 服务地址', items: [] }
  }
  const kw = String(keyword || '').trim()
  let apiPath = ''
  if (mode === 'trending') {
    apiPath = `/api/v1/${dtkPlat}/trending`
  } else if (mode === 'popular' || !kw) {
    apiPath = `/api/v1/${dtkPlat}/popular`
  } else {
    apiPath = `/api/v1/${dtkPlat}/search/posts?keyword=${encodeURIComponent(kw)}&count=20`
  }
  const headers = { Accept: 'application/json' }
  if (apiKey) {
    headers['X-API-Key'] = apiKey
    headers['Authorization'] = `Bearer ${apiKey}`
  }

  let lastErr = ''
  for (const base of candidates) {
    try {
      const r = await fetch(`${base}${apiPath}`, { headers, signal: AbortSignal.timeout(25_000) })
      const text = await r.text()
      let j = null
      try { j = JSON.parse(text) } catch { /* ignore */ }
      if (!r.ok || j?.success === false) {
        const msg = j?.error?.message || j?.detail || `HTTP ${r.status}`
        lastErr = `DTK ${apiPath} 失败：${msg}`
        if (r.status === 401 || r.status === 403) break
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
export function runHotspotSearch(root, { platform = 'bili', keyword = '', cookie = '', timeoutMs = 90_000 }) {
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
  const explicitCookie = String(cookie || '').trim()
  if (explicitCookie) saveHotspotCookie(root, plat, explicitCookie)
  const effectiveCookie = explicitCookie || resolveHotspotCookie(root, plat)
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
      if (code !== 0 && !items.length) {
        resolve({
          ok: false,
          error: `MediaCrawler 退出码 ${code}：${(stderr || stdout).trim().slice(-400) || '请先在 vendor/MediaCrawler/.venv 安装依赖并配置 Cookie'}`,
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
    return arr.slice(0, 30).map((it, idx) => ({
      id: String(it.note_id || it.aweme_id || it.video_id || it.id || idx),
      title: String(it.title || it.desc || it.content || '未命名热点').slice(0, 120),
      author: String(it.nickname || it.author || it.user_name || ''),
      likes: Number(it.liked_count || it.digg_count || it.like_count || 0),
      comments: Number(it.comment_count || it.comments_count || 0),
      url: String(it.note_url || it.video_url || it.aweme_url || it.url || ''),
      coverUrl: String(it.cover_url || it.cover || ''),
    }))
  } catch {
    return []
  }
}
