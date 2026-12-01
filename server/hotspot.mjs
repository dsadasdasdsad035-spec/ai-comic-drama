/**
 * 热点发现宿主：托管内置 MediaCrawler（vendor/MediaCrawler）子进程与结果解析。
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { resolveStateRoot } from './paths.mjs'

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

export function hotspotStatus(root) {
  const dir = mediaCrawlerDir(root)
  const entry = path.join(dir, 'main.py')
  const venvPy = path.join(dir, '.venv', 'bin', 'python')
  const savedPlatforms = HOTSPOT_PLATFORMS.map((p) => p.id).filter((id) => Boolean(resolveHotspotCookie(root, id)))
  return {
    ok: fs.existsSync(entry),
    crawlerDir: dir,
    hasEntry: fs.existsSync(entry),
    hasVenv: fs.existsSync(venvPy),
    python: resolveCrawlerPython(root),
    platforms: HOTSPOT_PLATFORMS,
    savedPlatforms,
  }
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
