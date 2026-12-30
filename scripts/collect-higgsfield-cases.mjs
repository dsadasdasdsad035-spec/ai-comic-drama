#!/usr/bin/env node
/**
 * 公开案例全量采集脚本：
 * 1. 自动发现 https://higgsfield.ai/apps 公开展示页下的全部分类与全部公开视频案例；
 * 2. 提取每条案例的视频、参考封面图、提示词、中文分类名与高频中文检索标签；
 * 3. 结合本地学院精选图片/音乐/音频素材，生成 data/case-media/seed-cases.json；
 * 4. 支持礼貌请求节流、URL 去重、已有文件跳过复用；
 * 5. 合规红线：严禁绕过反爬/验证码/登录拦截，如遇拦截立刻停止并保存已采集结果。
 *
 * 用法：
 *   node scripts/collect-higgsfield-cases.mjs
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const OUT_DIR = path.join(ROOT, 'data', 'case-media')
const VIDEOS_DIR = path.join(OUT_DIR, 'videos')
const REFS_DIR = path.join(OUT_DIR, 'refs')
const IMAGES_DIR = path.join(OUT_DIR, 'images')
const MUSIC_DIR = path.join(OUT_DIR, 'music')
const AUDIO_DIR = path.join(OUT_DIR, 'audio')
const SEED_JSON_PATH = path.join(OUT_DIR, 'seed-cases.json')

const BASE_URL = 'https://higgsfield.ai'
const APPS_INDEX_URL = `${BASE_URL}/apps`
const REQUEST_DELAY_MS = 250

const USER_AGENT =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'

/**
 * 分类目录元信息（中文化分类名、slug、默认标签与排序）
 */
const CATEGORY_META = {
  'fluid-particle': {
    name: '流体粒子',
    sortOrder: 10,
    tags: ['流体粒子', '流体', '粒子', '高速水花', '广告特效'],
  },
  'action-vfx': {
    name: '动作特效',
    sortOrder: 20,
    tags: ['动作特效', '环绕运镜', '子弹时间', '视觉冲击', '慢动作'],
  },
  'director-transition': {
    name: '导演转场',
    sortOrder: 30,
    tags: ['导演转场', '转场', '无缝衔接', '剪辑节奏', '多镜联动'],
  },
  'camera-movement': {
    name: '景别运镜',
    sortOrder: 40,
    tags: ['景别运镜', '运镜', '机位切换', '空间透视', '分镜设计'],
  },
  'relight-lighting': {
    name: '光影重塑',
    sortOrder: 45,
    tags: ['光影重塑', '打光', '氛围光影', '色温调节', '电影布光'],
  },
  'enhance-style': {
    name: '风格增强',
    sortOrder: 50,
    tags: ['风格增强', '画质提升', '造型风格', '视觉质感', '换装'],
  },
  'face-identity': {
    name: '人脸与角色',
    sortOrder: 55,
    tags: ['人脸与角色', '角色一致', '换脸', '肖像', '人物重塑'],
  },
  'video-editing': {
    name: '视频剪辑特效',
    sortOrder: 60,
    tags: ['视频剪辑特效', '后期剪辑', '节奏卡点', '转场', '去背景'],
  },
  'ads-products': {
    name: '商业广告与产品',
    sortOrder: 65,
    tags: ['商业广告与产品', '广告大片', '产品展示', '品牌视觉', '运镜'],
  },
  'games-characters': {
    name: '游戏与二次元角色',
    sortOrder: 70,
    tags: ['游戏与二次元角色', '游戏风格', '二次元', '3D手办', '变形'],
  },
  'creative-extras': {
    name: '创意脑洞特效',
    sortOrder: 75,
    tags: ['创意脑洞特效', '脑洞视觉', '微距', '微缩世界', '变形'],
  },
  'trending-templates': {
    name: '热门病毒模板',
    sortOrder: 80,
    tags: ['热门病毒模板', '爆款特效', '社媒短片', '趣味变形', '视觉冲击'],
  },
  'cinematic-video': {
    name: '电影级视频生成',
    sortOrder: 82,
    tags: ['电影级视频生成', 'Cinema Studio', '真实提示词', '电影运镜', '多图参考'],
  },
  'soul-photo': {
    name: '时尚摄影人像',
    sortOrder: 83,
    tags: ['时尚摄影人像', 'Higgsfield Soul', '真实提示词', '写实人像', '摄影风格'],
  },
  'character-design': {
    name: '角色定妆',
    sortOrder: 85,
    tags: ['角色定妆', '三视图', '一致性设定', '学院精选'],
  },
  'scene-visual': {
    name: '场景视觉',
    sortOrder: 90,
    tags: ['场景视觉', '全景构图', '光影氛围', '学院精选'],
  },
  'music-bgm': {
    name: '配乐',
    sortOrder: 95,
    tags: ['配乐', 'BGM', '氛围音乐', '学院精选'],
  },
  'audio-sfx': {
    name: '音效',
    sortOrder: 100,
    tags: ['音效', '环境音', '动作音效', '学院精选'],
  },
}

/**
 * higgsfield.ai/apps 分类路径 -> 本地 categoryKey 映射
 */
const APPS_CATEGORY_PATH_MAP = {
  '/apps/camera-motion': 'camera-movement',
  '/apps/enhance-style': 'enhance-style',
  '/apps/face-identity': 'face-identity',
  '/apps/video-editing': 'video-editing',
  '/apps/ads-products': 'ads-products',
  '/apps/games-characters': 'games-characters',
  '/apps/extras': 'creative-extras',
  '/apps/trending-templates': 'trending-templates',
  '/apps/relight': 'relight-lighting',
}

/**
 * 保留已有 4 条历史案例的固定 ID、分类与文件名，确保向后兼容与幂等复用
 */
const LEGACY_APP_OVERRIDES = {
  'bullet-time-splash': {
    id: 'hf-fluid-bullet-time-splash',
    categoryKey: 'fluid-particle',
    fileSlug: 'bullet-time-splash',
    tags: ['流体粒子', '流体', '粒子', '子弹时间', '高速水花', '慢动作', '广告特效'],
    promptTemplate: (desc) =>
      `Cinematic 360-degree bullet-time freeze frame with dramatic high-speed water splash droplets suspended mid-air around the subject, crisp rim lighting, ultra-detailed fluid dynamics, 4K commercial VFX shot. (${desc})`,
  },
  'bullet-time-scene': {
    id: 'hf-action-bullet-time-scene',
    categoryKey: 'action-vfx',
    fileSlug: 'bullet-time-scene',
    tags: ['动作特效', '环绕运镜', '运镜', '子弹时间', '慢动作', '视觉冲击'],
    promptTemplate: (desc) =>
      `Dynamic 360-degree orbital bullet-time action shot spinning smoothly around the central subject while the adaptive background shifts with high-energy motion blur, dramatic studio contrast, cinematic VFX. (${desc})`,
  },
  transitions: {
    id: 'hf-transition-seamless',
    categoryKey: 'director-transition',
    fileSlug: 'transitions',
    tags: ['导演转场', '转场', '无缝衔接', '剪辑节奏', '多镜联动'],
    promptTemplate: (desc) =>
      `Seamless cinematic camera transition morphing smoothly between two distinct scenes with matched motion momentum, natural lighting continuity, and fluid director-grade pacing. (${desc})`,
  },
  angles: {
    id: 'hf-camera-angles',
    categoryKey: 'camera-movement',
    fileSlug: 'camera-motion-angles',
    tags: ['景别运镜', '运镜', '机位切换', '空间透视', '分镜设计'],
    promptTemplate: (desc) =>
      `Consistent subject filmed across multiple cinematic camera angles and shot scales—from wide establishing view to dramatic low-angle close-up—preserving lighting, wardrobe, and spatial geometry. (${desc})`,
  },
}

/**
 * 独立详情页补充目标（不在 8 个合集分类页卡片中但属于公开展示页）
 */
const EXTRA_DETAIL_TARGETS = [
  {
    slug: 'bullet-time-splash',
    pageUrl: 'https://higgsfield.ai/apps/bullet-time-splash',
    categoryKey: 'fluid-particle',
    fallbackTitle: 'Bullet Time Splash — 360° 水花定格流体特效',
  },
  {
    slug: 'relight',
    pageUrl: 'https://higgsfield.ai/apps/relight',
    categoryKey: 'relight-lighting',
    fallbackTitle: 'AI Image Relighter — 电影级光影重塑',
  },
]

/**
 * 关键词自动补标规则：让用户搜索高频中文特效词能秒命中
 */
const KEYWORD_TAG_RULES = [
  { re: /splash|water|liquid|fluid|wave|droplet|cloud|smoke|particle|dust|spark/i, tags: ['流体', '粒子'] },
  { re: /fire|flame|explod|blast|burn|on fire|lava|boom|impact|strike/i, tags: ['爆炸', '火焰'] },
  { re: /morph|transform|swap|recast|melt|shift|turn into|plush|figure|stylist|outfit/i, tags: ['变形', '风格转换'] },
  { re: /angle|camera|orbit|zoom|pan|360|rotation|shot|cinematic|bullet time|spin/i, tags: ['运镜', '环绕'] },
  { re: /transition|matchcut|cut|reel|beat|sync|seamless/i, tags: ['转场', '卡点'] },
  { re: /micro|macro|miniature|tiny|close-?up|skin|detail/i, tags: ['微距', '细节质感'] },
  { re: /slow|freeze|bullet|time|suspend/i, tags: ['慢动作', '定格'] },
  { re: /relight|light|shadow|glow|neon|atmosphere/i, tags: ['光影', '打光'] },
  { re: /3d|render|figure|game|character|anime|plushie/i, tags: ['3D', '角色'] },
  { re: /ad|product|billboard|truck|brand|commercial|ugc/i, tags: ['商业广告', '产品'] },
]

/**
 * 本地学院精选图片、音乐、音频代表案例
 */
const LOCAL_SEED_ASSETS = [
  {
    id: 'academy-image-char-turnaround',
    title: '角色三视图定妆设定',
    mediaType: 'image',
    category: '角色定妆',
    categoryKey: 'character-design',
    tags: ['角色定妆', '三视图', '一致性设定', '学院精选'],
    source: 'academy-local',
    sourceUrl: '/academy',
    license: 'internal-academy',
    prompt:
      'Character turnaround sheet showing front, side, and back views of the protagonist in consistent costume, neutral studio lighting, clean silhouette, crisp facial features and fabric details for animation production.',
    srcFile: path.join(ROOT, 'public', 'academy-media', 'ch1-1-char-turnaround.png'),
    destSubdir: 'images',
    destName: 'ch1-1-char-turnaround.png',
  },
  {
    id: 'academy-image-scene-panorama',
    title: '电影级场景全景视觉设定',
    mediaType: 'image',
    category: '场景视觉',
    categoryKey: 'scene-visual',
    tags: ['场景视觉', '全景构图', '光影氛围', '学院精选'],
    source: 'academy-local',
    sourceUrl: '/academy',
    license: 'internal-academy',
    prompt:
      'Wide panoramic cinematic environment concept art establishing spatial depth, atmospheric volumetric lighting, architectural storytelling, and cohesive color palette for multi-shot scene consistency.',
    srcFile: path.join(ROOT, 'public', 'academy-media', 'ch1-2-scene-panorama.png'),
    destSubdir: 'images',
    destName: 'ch1-2-scene-panorama.png',
  },
  {
    id: 'academy-music-bgm-suspense',
    title: '悬疑紧张氛围配乐',
    mediaType: 'music',
    category: '配乐',
    categoryKey: 'music-bgm',
    tags: ['配乐', '悬疑氛围', '低频铺底', '学院精选'],
    source: 'academy-local',
    sourceUrl: '/academy',
    license: 'internal-academy',
    prompt:
      'Dark cinematic suspense underscore with low pulsing synth bass, subtle ticking percussion, tense string harmonics, slow build-up suitable for mystery and thriller dialogue scenes.',
    srcFile: path.join(ROOT, 'public', 'academy-media', 'ch2-4-bgm-suspense.mp3'),
    destSubdir: 'music',
    destName: 'ch2-4-bgm-suspense.mp3',
  },
  {
    id: 'academy-music-bgm-chase',
    title: '高能追逐动作配乐',
    mediaType: 'music',
    category: '配乐',
    categoryKey: 'music-bgm',
    tags: ['配乐', '动作追逐', '强节奏鼓点', '学院精选'],
    source: 'academy-local',
    sourceUrl: '/academy',
    license: 'internal-academy',
    prompt:
      'High-octane action chase score featuring driving taiko percussion, urgent brass stabs, fast rhythmic ostinato strings, and punchy cinematic risers for fast-cut sequences.',
    srcFile: path.join(ROOT, 'public', 'academy-media', 'ch2-4-bgm-chase.mp3'),
    destSubdir: 'music',
    destName: 'ch2-4-bgm-chase.mp3',
  },
  {
    id: 'academy-audio-ambience-rain-cafe',
    title: '雨夜咖啡馆环境氛围音',
    mediaType: 'audio',
    category: '音效',
    categoryKey: 'audio-sfx',
    tags: ['音效', '环境氛围', '雨声', '学院精选'],
    source: 'academy-local',
    sourceUrl: '/academy',
    license: 'internal-academy',
    prompt:
      'Cozy rainy night cafe ambience with gentle rain tapping on window glass, distant soft ceramic cup clinks, and warm low-level indoor room tone.',
    srcFile: path.join(ROOT, 'public', 'academy-media', 'ch2-5-ambience-rain-cafe.mp3'),
    destSubdir: 'audio',
    destName: 'ch2-5-ambience-rain-cafe.mp3',
  },
  {
    id: 'academy-audio-sfx-sprint-energy',
    title: '疾跑能量冲击音效',
    mediaType: 'audio',
    category: '音效',
    categoryKey: 'audio-sfx',
    tags: ['音效', '动作冲击', '能量爆发', '学院精选'],
    source: 'academy-local',
    sourceUrl: '/academy',
    license: 'internal-academy',
    prompt:
      'Punchy kinetic sprint whoosh transitioning into an energetic sub-bass impact and crisp high-frequency shimmer, designed for anime/VFX dash and speed-burst moments.',
    srcFile: path.join(ROOT, 'public', 'academy-media', 'ch2-5-sfx-sprint-energy.mp3'),
    destSubdir: 'audio',
    destName: 'ch2-5-sfx-sprint-energy.mp3',
  },
]

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

function detectBlockers(status, html, finalUrl) {
  if (status === 403 || status === 429) {
    return `HTTP ${status} 访问受限`
  }
  if (/\/login|\/sign-in|\/auth/i.test(finalUrl || '')) {
    return `被重定向至登录页: ${finalUrl}`
  }
  if (/cf-turnstile|challenges\.cloudflare\.com|Just a moment\.\.\.|g-recaptcha|hcaptcha/i.test(html)) {
    return '检测到 CAPTCHA / Cloudflare Turnstile 验证拦截'
  }
  return null
}

function decodeHtmlEntities(str = '') {
  return str
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#x27;|&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .trim()
}

function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`
}

async function fetchHtml(url, maxAttempts = 3) {
  let lastErr = null
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      const res = await fetch(url, {
        headers: { 'user-agent': USER_AGENT, accept: 'text/html,application/xhtml+xml' },
        redirect: 'follow',
      })
      const html = await res.text()
      const blocker = detectBlockers(res.status, html, res.url)
      if (blocker) {
        throw new Error(`BLOCKED: ${blocker} (${url})`)
      }
      if (!res.ok) {
        throw new Error(`HTTP ${res.status} (${url})`)
      }
      return html
    } catch (err) {
      const msg = String(err?.message || err)
      if (msg.startsWith('BLOCKED:') || msg.startsWith('HTTP ')) throw err
      lastErr = err
      if (attempt < maxAttempts) {
        await sleep(600 * attempt)
      }
    }
  }
  throw lastErr
}

async function downloadBinaryWithReuse(url, destPath) {
  if (fs.existsSync(destPath)) {
    const stat = fs.statSync(destPath)
    if (stat.size > 0) {
      return { bytes: stat.size, reused: true }
    }
  }
  const res = await fetch(url, {
    headers: { 'user-agent': USER_AGENT },
    redirect: 'follow',
  })
  if (res.status === 403 || res.status === 429) {
    throw new Error(`BLOCKED: 媒体下载返回 HTTP ${res.status} (${url})`)
  }
  if (!res.ok) {
    throw new Error(`下载失败 HTTP ${res.status}: ${url}`)
  }
  const buf = Buffer.from(await res.arrayBuffer())
  fs.mkdirSync(path.dirname(destPath), { recursive: true })
  fs.writeFileSync(destPath, buf)
  return { bytes: buf.length, reused: false }
}

/**
 * 从 /apps 首页自动发现分类页链接（结合已知分类映射）
 */
function discoverCategoryPages(indexHtml) {
  const discovered = []
  const seen = new Set()
  const knownPaths = Object.keys(APPS_CATEGORY_PATH_MAP).filter((p) => p !== '/apps/relight')

  // 优先按页面出现顺序收录已知分类页
  for (const p of knownPaths) {
    if (indexHtml.includes(`href="${p}"`) && !seen.has(p)) {
      seen.add(p)
      discovered.push({
        path: p,
        url: `${BASE_URL}${p}`,
        categoryKey: APPS_CATEGORY_PATH_MAP[p],
      })
    }
  }
  // 兜底确保不漏
  for (const p of knownPaths) {
    if (!seen.has(p)) {
      seen.add(p)
      discovered.push({
        path: p,
        url: `${BASE_URL}${p}`,
        categoryKey: APPS_CATEGORY_PATH_MAP[p],
      })
    }
  }
  return discovered
}

/**
 * 从分类页提取所有公开视频卡片
 */
function extractCardsFromCategoryPage(html, defaultCategoryKey) {
  const results = []
  const re =
    /<a[^>]+href="(\/apps\/[a-z0-9-]+)"[^>]*>(?:(?!<\/a>)[\s\S])*?<video[^>]*?poster="([^"]*)"[^>]*?src="(https:\/\/cdn\.higgsfield\.ai\/[^"]+\.mp4)"[^>]*?aria-label="([^"]*)"/gi
  for (const m of html.matchAll(re)) {
    const [, href, rawPoster, videoUrl, ariaRaw] = m
    const slug = href.replace(/^\/apps\//, '').trim()
    const aria = decodeHtmlEntities(ariaRaw)
    const [namePart, ...rest] = aria.split(/\s+[—-]\s+/)
    const title = (namePart || slug).trim()
    const desc = (rest.join(' — ') || aria).trim()
    const posterMatch = rawPoster.match(/https:\/\/cdn\.higgsfield\.ai\/[^"'\\\s<>]+\.(?:webp|jpg|jpeg|png)/i)
    const refImageUrl = posterMatch ? posterMatch[0] : null
    results.push({
      slug,
      pageUrl: `${BASE_URL}${href}`,
      categoryKey: defaultCategoryKey,
      title,
      desc,
      videoUrl,
      refImageUrl,
    })
  }
  return results
}

function extractFromDetailPage(html, target) {
  const titleMatch = html.match(/<title[^>]*>([^<]+)<\/title>/i)
  const descMatch = html.match(/<meta[^>]+name="description"[^>]+content="([^"]+)"/i)
  const title = decodeHtmlEntities(titleMatch?.[1] || target.fallbackTitle).replace(/\s*\|\s*Higgsfield$/i, '')
  const desc = decodeHtmlEntities(descMatch?.[1] || '')
  const mp4s = [...new Set(html.match(/https:\/\/cdn\.higgsfield\.ai\/[^"'\\\s<>]+\.mp4/g) || [])]
  const imgs = [...new Set(html.match(/https:\/\/cdn\.higgsfield\.ai\/[^"'\\\s<>]+\.(?:webp|jpg|jpeg|png)/g) || [])]

  if (!mp4s.length) {
    throw new Error(`未在页面提取到公开 mp4: ${target.pageUrl}`)
  }
  return {
    slug: target.slug,
    pageUrl: target.pageUrl,
    categoryKey: target.categoryKey,
    title,
    desc,
    videoUrl: mp4s[0],
    refImageUrl: imgs[0] || null,
  }
}

function buildTags(categoryKey, slug, title, desc, overrideTags) {
  const meta = CATEGORY_META[categoryKey] || { name: categoryKey, tags: [categoryKey] }
  const tags = new Set([...(overrideTags || []), ...(meta.tags || [])])
  const text = `${slug} ${title} ${desc}`
  for (const rule of KEYWORD_TAG_RULES) {
    if (rule.re.test(text)) {
      for (const t of rule.tags) tags.add(t)
    }
  }
  return [...tags].slice(0, 12)
}

function buildPrompt(categoryName, title, desc, override) {
  if (override?.promptTemplate) {
    return override.promptTemplate(desc || title)
  }
  const cleanDesc = desc || title
  return `Cinematic AI video effect inspired by "${title}" (${categoryName}): ${cleanDesc}. High production value, smooth camera motion, cohesive lighting and crisp visual details.`
}

function unescapeJsString(raw = '') {
  try {
    return JSON.parse(`"${raw.replace(/\\x([0-9a-fA-F]{2})/g, '\\u00$1')}"`)
  } catch {
    return raw
      .replace(/\\x3C/gi, '<')
      .replace(/\\x3E/gi, '>')
      .replace(/\\n/g, '\n')
      .replace(/\\t/g, ' ')
      .replace(/\\"/g, '"')
      .replace(/\\\\/g, '\\')
      .trim()
  }
}

function deriveShortTitleFromPrompt(prompt, fallback) {
  const cleaned = prompt
    .replace(/<<<image_\d+>>>/g, '')
    .replace(/^\s*\d+\.\s*/, '')
    .replace(/\s+/g, ' ')
    .trim()
  if (!cleaned) return fallback
  const firstClause = cleaned.split(/[.,;!?—]/)[0].trim()
  const base = firstClause.length >= 12 ? firstClause : cleaned
  return base.length > 64 ? `${base.slice(0, 61).trim()}...` : base
}

/**
 * 从 /cinematic-video-generator 公开页提取真实带 prompt 的视频案例（严禁编造提示词）
 */
function extractCinematicVideoEntries(html) {
  const entries = []
  let skippedNoPrompt = 0
  const chunks = html.split(/job_set_type:"/)
  for (let i = 1; i < chunks.length; i += 1) {
    const chunk = chunks[i].slice(0, 4500)
    const idMatch = chunk.match(/job_set_id:"([0-9a-f-]{36})"/)
    const promptMatch = chunk.match(/prompt:"((?:[^"\\]|\\.)*)"/)
    const rawPrompt = promptMatch ? unescapeJsString(promptMatch[1]).trim() : ''
    if (!rawPrompt || rawPrompt.length < 15) {
      skippedNoPrompt += 1
      continue
    }
    const minVideoMatch = chunk.match(/min:\$R\[\d+\]=\{type:"video",url:"(https:\/\/[^"]+\.mp4)"/)
    const rawVideoMatch = chunk.match(/raw:\$R\[\d+\]=\{type:"video",url:"(https:\/\/[^"]+\.mp4)"/)
    const videoUrl = minVideoMatch?.[1] || rawVideoMatch?.[1]
    if (!videoUrl) continue

    const thumbMatch = chunk.match(/thumbnail_url:"(https:\/\/[^"]+\.(?:webp|jpg|jpeg|png))"/)
    const inputImgs = [
      ...new Set(
        [...chunk.matchAll(/url:"(https:\/\/[^"]+\.(?:jpg|jpeg|png|webp))",type:"media_input"/g)].map((m) => m[1]),
      ),
    ].slice(0, 2)

    const jobId = idMatch?.[1] || `cvg-${i}`
    entries.push({
      id: `hf-cinematic-${jobId.slice(0, 8)}`,
      slug: `cinematic-${jobId.slice(0, 8)}`,
      title: deriveShortTitleFromPrompt(rawPrompt, `Cinema Studio #${i}`),
      prompt: rawPrompt,
      videoUrl,
      posterUrl: thumbMatch?.[1] || inputImgs[0] || null,
      inputImageUrls: inputImgs,
      pageUrl: `${BASE_URL}/cinematic-video-generator`,
      categoryKey: 'cinematic-video',
    })
  }
  return { entries, skippedNoPrompt }
}

/**
 * 从 /soul 公开页提取真实带 prompt 的时尚摄影图片案例（严禁编造提示词）
 */
function extractSoulPhotoEntries(html) {
  const entries = []
  let skippedNoPrompt = 0
  const marker = 'paramsFor:"soul",params:$R['
  let pos = 0
  while ((pos = html.indexOf(marker, pos)) !== -1) {
    const windowStr = html.slice(Math.max(0, pos - 120), pos + 3000)
    pos += marker.length
    const idMatch = windowStr.match(/id:"([0-9a-f-]{36})"/)
    const promptMatch = windowStr.match(/prompt:"((?:[^"\\]|\\.)*)"/)
    const rawPrompt = promptMatch ? unescapeJsString(promptMatch[1]).replace(/^\s*\d+\.\s*/, '').trim() : ''
    if (!rawPrompt || rawPrompt.length < 15) {
      skippedNoPrompt += 1
      continue
    }
    const styleNameMatch = windowStr.match(/style:\$R\[\d+\]=\{id:"[^"]+",name:"([^"]+)"/)
    const previewMatch = windowStr.match(/preview:\$R\[\d+\]=\{type:"static"[^}]*?source:"(https:\/\/[^"]+)"/)
    if (!previewMatch?.[1]) continue

    const itemId = idMatch?.[1] || `soul-${entries.length + 1}`
    const styleName = styleNameMatch?.[1] || 'Soul'
    entries.push({
      id: `hf-soul-${itemId.slice(0, 8)}`,
      slug: `soul-${itemId.slice(0, 8)}`,
      title: `${styleName} — ${deriveShortTitleFromPrompt(rawPrompt, styleName)}`,
      styleName,
      prompt: rawPrompt,
      imageUrl: previewMatch[1],
      pageUrl: `${BASE_URL}/soul/job/${itemId}`,
      categoryKey: 'soul-photo',
    })
  }
  return { entries, skippedNoPrompt }
}

async function main() {
  for (const dir of [OUT_DIR, VIDEOS_DIR, REFS_DIR, IMAGES_DIR, MUSIC_DIR, AUDIO_DIR]) {
    fs.mkdirSync(dir, { recursive: true })
  }

  const cases = []
  const seenSlugs = new Set()
  const seenVideoUrls = new Set()
  let blocked = false
  let blockReason = null
  let downloadedVideos = 0
  let reusedVideos = 0
  let downloadedImages = 0
  let reusedImages = 0
  let skippedNoPrompt = 0
  const seenImageUrls = new Set()

  console.log('[collect] 1/4 访问 higgsfield.ai/apps 自动发现公开分类页...')
  let discoveredEntries = []
  try {
    const indexHtml = await fetchHtml(APPS_INDEX_URL)
    const categoryPages = discoverCategoryPages(indexHtml)
    console.log(`[collect] 发现 ${categoryPages.length} 个分类页:`, categoryPages.map((c) => c.path).join(', '))

    for (const catPage of categoryPages) {
      await sleep(REQUEST_DELAY_MS)
      const html = await fetchHtml(catPage.url)
      const cards = extractCardsFromCategoryPage(html, catPage.categoryKey)
      console.log(`  [scan] ${catPage.path} (${CATEGORY_META[catPage.categoryKey]?.name || catPage.categoryKey}): 提取到 ${cards.length} 条公开视频`)
      for (const card of cards) {
        if (seenSlugs.has(card.slug)) continue
        seenSlugs.add(card.slug)
        discoveredEntries.push(card)
      }
    }

    // 补充独立详情页（bullet-time-splash / relight）
    for (const extra of EXTRA_DETAIL_TARGETS) {
      if (seenSlugs.has(extra.slug)) continue
      await sleep(REQUEST_DELAY_MS)
      const html = await fetchHtml(extra.pageUrl)
      const item = extractFromDetailPage(html, extra)
      seenSlugs.add(item.slug)
      discoveredEntries.push(item)
      console.log(`  [scan] ${extra.pageUrl} (${CATEGORY_META[extra.categoryKey]?.name || extra.categoryKey}): 提取到 1 条独立展示视频`)
    }
  } catch (err) {
    const msg = String(err?.message || err)
    if (msg.startsWith('BLOCKED:')) {
      blocked = true
      blockReason = msg
      console.error(`[collect] 触发合规红线立即停止: ${msg}`)
    } else {
      throw err
    }
  }

  console.log(`[collect] 2/4 开始节流下载视频与参考封面（共 ${discoveredEntries.length} 条去重候选）...`)
  for (const entry of discoveredEntries) {
    if (blocked) break
    if (seenVideoUrls.has(entry.videoUrl)) {
      console.log(`  [DEDUP] 跳过重复视频 URL: ${entry.slug}`)
      continue
    }
    seenVideoUrls.add(entry.videoUrl)

    const override = LEGACY_APP_OVERRIDES[entry.slug]
    const categoryKey = override?.categoryKey || entry.categoryKey
    const categoryMeta = CATEGORY_META[categoryKey] || { name: categoryKey, sortOrder: 100, tags: [categoryKey] }
    const fileSlug = override?.fileSlug || entry.slug
    const caseId = override?.id || `hf-${categoryKey}-${entry.slug}`

    try {
      const videoExt = path.extname(new URL(entry.videoUrl).pathname) || '.mp4'
      const videoFileName = `${fileSlug}${videoExt}`
      const videoDest = path.join(VIDEOS_DIR, videoFileName)
      const videoRes = await downloadBinaryWithReuse(entry.videoUrl, videoDest)
      if (videoRes.reused) reusedVideos += 1
      else {
        downloadedVideos += 1
        await sleep(REQUEST_DELAY_MS)
      }

      let posterPath = null
      let refLocalFile = null
      let refBytes = 0
      const referenceAssets = []

      if (entry.refImageUrl) {
        const refExt = path.extname(new URL(entry.refImageUrl).pathname) || '.webp'
        const refFileName = `${fileSlug}-ref${refExt}`
        const refDest = path.join(REFS_DIR, refFileName)
        const refRes = await downloadBinaryWithReuse(entry.refImageUrl, refDest)
        refBytes = refRes.bytes
        if (!refRes.reused) await sleep(120)
        posterPath = `/case-media/refs/${refFileName}`
        refLocalFile = path.relative(ROOT, refDest)
        referenceAssets.push({
          type: 'image',
          role: 'poster-reference',
          path: posterPath,
          localFile: refLocalFile,
          sourceUrl: entry.refImageUrl,
          bytes: refBytes,
        })
      }

      const displayTitle =
        override?.id === 'hf-camera-angles'
          ? `${entry.title} — ${categoryMeta.name}`
          : entry.title

      const item = {
        id: caseId,
        title: displayTitle,
        mediaType: 'video',
        category: categoryMeta.name,
        categoryKey,
        tags: buildTags(categoryKey, entry.slug, entry.title, entry.desc, override?.tags),
        source: 'higgsfield',
        sourceUrl: entry.pageUrl,
        license: 'reference-only',
        description: entry.desc,
        prompt: buildPrompt(categoryMeta.name, entry.title, entry.desc, override),
        mediaPath: `/case-media/videos/${videoFileName}`,
        localFile: path.relative(ROOT, videoDest),
        bytes: videoRes.bytes,
        posterPath,
        referenceAssets,
      }
      cases.push(item)
      console.log(
        `  [${videoRes.reused ? 'REUSE' : 'OK'}] [${categoryMeta.name}] ${item.title} (${formatBytes(videoRes.bytes)})`,
      )
    } catch (err) {
      const msg = String(err?.message || err)
      if (msg.startsWith('BLOCKED:')) {
        blocked = true
        blockReason = msg
        console.error(`[collect] 触发合规红线立即停止: ${msg}`)
        break
      }
      console.error(`  [ERR] [${categoryMeta.name}] ${entry.slug}: ${msg}`)
    }
  }

  console.log('[collect] 2.5/4 增量采集其余带真实提示词的公开板块（/cinematic-video-generator, /soul）...')
  if (!blocked) {
    try {
      await sleep(REQUEST_DELAY_MS)
      const cvgHtml = await fetchHtml(`${BASE_URL}/cinematic-video-generator`)
      const { entries: cvgEntries, skippedNoPrompt: cvgSkipped } = extractCinematicVideoEntries(cvgHtml)
      skippedNoPrompt += cvgSkipped
      console.log(`  [scan] /cinematic-video-generator: 发现 ${cvgEntries.length} 条带真实提示词视频（跳过无提示词 ${cvgSkipped} 条）`)

      const cvgMeta = CATEGORY_META['cinematic-video']
      for (const entry of cvgEntries) {
        if (blocked) break
        if (seenVideoUrls.has(entry.videoUrl)) continue
        seenVideoUrls.add(entry.videoUrl)

        try {
          const videoFileName = `${entry.slug}.mp4`
          const videoDest = path.join(VIDEOS_DIR, videoFileName)
          const videoRes = await downloadBinaryWithReuse(entry.videoUrl, videoDest)
          if (videoRes.reused) reusedVideos += 1
          else {
            downloadedVideos += 1
            await sleep(REQUEST_DELAY_MS)
          }

          let posterPath = null
          const referenceAssets = []

          if (entry.posterUrl) {
            const pExt = path.extname(new URL(entry.posterUrl).pathname) || '.webp'
            const pName = `${entry.slug}-poster${pExt}`
            const pDest = path.join(REFS_DIR, pName)
            const pRes = await downloadBinaryWithReuse(entry.posterUrl, pDest)
            if (!pRes.reused) await sleep(100)
            posterPath = `/case-media/refs/${pName}`
            referenceAssets.push({
              type: 'image',
              role: 'poster-reference',
              path: posterPath,
              localFile: path.relative(ROOT, pDest),
              sourceUrl: entry.posterUrl,
              bytes: pRes.bytes,
            })
          }

          for (let idx = 0; idx < entry.inputImageUrls.length; idx += 1) {
            const imgUrl = entry.inputImageUrls[idx]
            const rExt = path.extname(new URL(imgUrl).pathname) || '.jpg'
            const rName = `${entry.slug}-input-${idx + 1}${rExt}`
            const rDest = path.join(REFS_DIR, rName)
            const rRes = await downloadBinaryWithReuse(imgUrl, rDest)
            if (!rRes.reused) await sleep(100)
            referenceAssets.push({
              type: 'image',
              role: 'input-reference',
              path: `/case-media/refs/${rName}`,
              localFile: path.relative(ROOT, rDest),
              sourceUrl: imgUrl,
              bytes: rRes.bytes,
            })
          }

          cases.push({
            id: entry.id,
            title: entry.title,
            mediaType: 'video',
            category: cvgMeta.name,
            categoryKey: 'cinematic-video',
            tags: buildTags('cinematic-video', entry.slug, entry.title, entry.prompt),
            source: 'higgsfield-cinematic',
            sourceUrl: entry.pageUrl,
            license: 'reference-only',
            hasRealPrompt: true,
            description: entry.title,
            prompt: entry.prompt,
            mediaPath: `/case-media/videos/${videoFileName}`,
            localFile: path.relative(ROOT, videoDest),
            bytes: videoRes.bytes,
            posterPath,
            referenceAssets,
          })
          console.log(`  [${videoRes.reused ? 'REUSE' : 'OK'}] [${cvgMeta.name}] ${entry.title} (${formatBytes(videoRes.bytes)})`)
        } catch (err) {
          const msg = String(err?.message || err)
          if (msg.startsWith('BLOCKED:')) {
            blocked = true
            blockReason = msg
            break
          }
          console.error(`  [ERR] [cinematic-video] ${entry.slug}: ${msg}`)
        }
      }

      if (!blocked) {
        await sleep(REQUEST_DELAY_MS)
        const soulHtml = await fetchHtml(`${BASE_URL}/soul`)
        const { entries: soulEntries, skippedNoPrompt: soulSkipped } = extractSoulPhotoEntries(soulHtml)
        skippedNoPrompt += soulSkipped
        console.log(`  [scan] /soul: 发现 ${soulEntries.length} 条带真实提示词图片（跳过无提示词 ${soulSkipped} 条）`)

        const soulMeta = CATEGORY_META['soul-photo']
        for (const entry of soulEntries) {
          if (blocked) break
          if (seenImageUrls.has(entry.imageUrl)) continue
          seenImageUrls.add(entry.imageUrl)

          try {
            const imgExt = path.extname(new URL(entry.imageUrl).pathname) || '.jpg'
            const imgName = `${entry.slug}${imgExt}`
            const imgDest = path.join(IMAGES_DIR, imgName)
            const imgRes = await downloadBinaryWithReuse(entry.imageUrl, imgDest)
            if (imgRes.reused) reusedImages += 1
            else {
              downloadedImages += 1
              await sleep(150)
            }
            const mediaPath = `/case-media/images/${imgName}`
            cases.push({
              id: entry.id,
              title: entry.title,
              mediaType: 'image',
              category: soulMeta.name,
              categoryKey: 'soul-photo',
              tags: buildTags('soul-photo', entry.slug, entry.styleName, entry.prompt, [entry.styleName]),
              source: 'higgsfield-soul',
              sourceUrl: entry.pageUrl,
              license: 'reference-only',
              hasRealPrompt: true,
              description: `${entry.styleName} — Higgsfield Soul`,
              prompt: entry.prompt,
              mediaPath,
              localFile: path.relative(ROOT, imgDest),
              bytes: imgRes.bytes,
              posterPath: mediaPath,
              referenceAssets: [],
            })
            console.log(`  [${imgRes.reused ? 'REUSE' : 'OK'}] [${soulMeta.name}] ${entry.title} (${formatBytes(imgRes.bytes)})`)
          } catch (err) {
            const msg = String(err?.message || err)
            if (msg.startsWith('BLOCKED:')) {
              blocked = true
              blockReason = msg
              break
            }
            console.error(`  [ERR] [soul-photo] ${entry.slug}: ${msg}`)
          }
        }
      }
    } catch (err) {
      const msg = String(err?.message || err)
      if (msg.startsWith('BLOCKED:')) {
        blocked = true
        blockReason = msg
        console.error(`[collect] 触发合规红线立即停止: ${msg}`)
      } else {
        throw err
      }
    }
  }

  console.log('[collect] 3/4 整理本地学院精选图片/音乐/音频代表案例...')
  for (const asset of LOCAL_SEED_ASSETS) {
    if (!fs.existsSync(asset.srcFile)) {
      console.warn(`  [SKIP] 本地文件不存在: ${path.relative(ROOT, asset.srcFile)}`)
      continue
    }
    const destPath = path.join(OUT_DIR, asset.destSubdir, asset.destName)
    if (!fs.existsSync(destPath)) {
      fs.copyFileSync(asset.srcFile, destPath)
    }
    const stat = fs.statSync(destPath)
    const mediaPath = `/case-media/${asset.destSubdir}/${asset.destName}`
    cases.push({
      id: asset.id,
      title: asset.title,
      mediaType: asset.mediaType,
      category: asset.category,
      categoryKey: asset.categoryKey,
      tags: asset.tags,
      source: asset.source,
      sourceUrl: asset.sourceUrl,
      license: asset.license,
      description: asset.title,
      prompt: asset.prompt,
      mediaPath,
      localFile: path.relative(ROOT, destPath),
      bytes: stat.size,
      posterPath: asset.mediaType === 'image' ? mediaPath : null,
      referenceAssets: [],
    })
  }

  const byMediaType = {}
  const byCategory = {}
  const categoryMap = new Map()
  let totalBytes = 0

  for (const c of cases) {
    byMediaType[c.mediaType] = (byMediaType[c.mediaType] || 0) + 1
    byCategory[c.category] = (byCategory[c.category] || 0) + 1
    totalBytes += Number(c.bytes || 0)
    for (const ref of c.referenceAssets || []) {
      totalBytes += Number(ref.bytes || 0)
    }
    if (!categoryMap.has(c.categoryKey)) {
      const meta = CATEGORY_META[c.categoryKey] || { name: c.category, sortOrder: 100 }
      categoryMap.set(c.categoryKey, {
        slug: c.categoryKey,
        name: meta.name || c.category,
        sortOrder: meta.sortOrder ?? 100,
        count: 0,
      })
    }
    categoryMap.get(c.categoryKey).count += 1
  }

  const categories = [...categoryMap.values()].sort((a, b) => a.sortOrder - b.sortOrder)

  const seedPackage = {
    schemaVersion: 2,
    generatedAt: new Date().toISOString(),
    syncBasePath: '/case-media',
    remoteTarget: '134.175.142.203:/case-media/*',
    blocked,
    blockReason,
    summary: {
      total: cases.length,
      totalCategories: categories.length,
      totalBytes,
      totalSizeHuman: formatBytes(totalBytes),
      downloadedVideos,
      reusedVideos,
      downloadedImages,
      reusedImages,
      skippedNoPrompt,
      byMediaType,
      byCategory,
    },
    categories,
    cases,
  }

  fs.writeFileSync(SEED_JSON_PATH, JSON.stringify(seedPackage, null, 2) + '\n', 'utf8')
  console.log(`\n[collect] 4/4 完成！已写入 ${path.relative(ROOT, SEED_JSON_PATH)}`)
  console.log(`[collect] 总案例: ${cases.length} | 总分类: ${categories.length} | 视频: ${byMediaType.video || 0} (新下 ${downloadedVideos}, 复用 ${reusedVideos}) | 总体积: ${formatBytes(totalBytes)}`)
  console.log('[collect] 各分类明细:', JSON.stringify(byCategory))

  if (blocked) {
    process.exitCode = 2
  }
}

await main()
