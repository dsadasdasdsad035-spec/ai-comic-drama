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

export function hotspotStatus(root, dtkOverride = null) {
  const dir = mediaCrawlerDir(root)
  const entry = path.join(dir, 'main.py')
  const venvPy = path.join(dir, '.venv', 'bin', 'python')
  const savedPlatforms = HOTSPOT_PLATFORMS.map((p) => p.id).filter((id) => Boolean(resolveHotspotCookie(root, id)))
  const dtk = resolveDtkConfig(root, dtkOverride)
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
