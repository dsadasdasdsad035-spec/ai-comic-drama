#!/usr/bin/env node
/**
 * 临时冷启动采集脚本：从 higgsfield.ai 公开展示页按类型每类提取 1 条代表性视频、
 * 对应提示词与参考素材，并结合本地学院精选图片/音乐/音频素材，整理生成可导入数据包
 * data/case-media/seed-cases.json。
 *
 * 合规红线：
 * 1. 仅访问公开展示页，不做全站抓取；
 * 2. 如遇任何 CAPTCHA / Cloudflare Turnstile / 登录拦截，立即中止并回报，不做绕过。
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

const USER_AGENT =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'

/**
 * 严格按类型每类仅配置 1 条代表性公开展示页目标
 */
const VIDEO_TARGETS = [
  {
    id: 'hf-fluid-bullet-time-splash',
    category: '流体粒子',
    categoryKey: 'fluid-particle',
    slug: 'bullet-time-splash',
    pageUrl: 'https://higgsfield.ai/apps/bullet-time-splash',
    mode: 'detail',
    fallbackTitle: 'Bullet Time Splash — 360° 水花定格流体特效',
    tags: ['流体粒子', '子弹时间', '高速水花', '广告特效'],
    promptTemplate: (desc) =>
      `Cinematic 360-degree bullet-time freeze frame with dramatic high-speed water splash droplets suspended mid-air around the subject, crisp rim lighting, ultra-detailed fluid dynamics, 4K commercial VFX shot. (${desc})`,
  },
  {
    id: 'hf-action-bullet-time-scene',
    category: '动作特效',
    categoryKey: 'action-vfx',
    slug: 'bullet-time-scene',
    pageUrl: 'https://higgsfield.ai/apps/bullet-time-scene',
    mode: 'detail',
    fallbackTitle: 'Bullet Time Scene — 动态环绕动作特效',
    tags: ['动作特效', '环绕运镜', '子弹时间', '视觉冲击'],
    promptTemplate: (desc) =>
      `Dynamic 360-degree orbital bullet-time action shot spinning smoothly around the central subject while the adaptive background shifts with high-energy motion blur, dramatic studio contrast, cinematic VFX. (${desc})`,
  },
  {
    id: 'hf-transition-seamless',
    category: '导演转场',
    categoryKey: 'director-transition',
    slug: 'transitions',
    pageUrl: 'https://higgsfield.ai/apps/transitions',
    mode: 'detail',
    fallbackTitle: 'Seamless Video Transitions — 电影级无缝转场',
    tags: ['导演转场', '无缝衔接', '剪辑节奏', '多镜联动'],
    promptTemplate: (desc) =>
      `Seamless cinematic camera transition morphing smoothly between two distinct scenes with matched motion momentum, natural lighting continuity, and fluid director-grade pacing. (${desc})`,
  },
  {
    id: 'hf-camera-angles',
    category: '景别运镜',
    categoryKey: 'camera-movement',
    slug: 'camera-motion-angles',
    pageUrl: 'https://higgsfield.ai/apps/camera-motion',
    mode: 'collection-card',
    matchAriaPrefix: 'Angles 2.0',
    fallbackTitle: 'Angles 2.0 — 多景别与多角度运镜',
    tags: ['景别运镜', '机位切换', '空间透视', '分镜设计'],
    promptTemplate: (desc) =>
      `Consistent subject filmed across multiple cinematic camera angles and shot scales—from wide establishing view to dramatic low-angle close-up—preserving lighting, wardrobe, and spatial geometry. (${desc})`,
  },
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

async function fetchHtml(url) {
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
}

async function downloadBinary(url, destPath) {
  const res = await fetch(url, {
    headers: { 'user-agent': USER_AGENT },
    redirect: 'follow',
  })
  if (!res.ok) {
    throw new Error(`下载失败 HTTP ${res.status}: ${url}`)
  }
  const buf = Buffer.from(await res.arrayBuffer())
  fs.mkdirSync(path.dirname(destPath), { recursive: true })
  fs.writeFileSync(destPath, buf)
  return buf.length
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
    title,
    desc,
    videoUrl: mp4s[0],
    refImageUrl: imgs[0] || null,
  }
}

function extractFromCollectionCard(html, target) {
  // 匹配 <video ... poster=".../https://cdn.higgsfield.ai/...webp" src="https://cdn.higgsfield.ai/...mp4" ... aria-label="Angles 2.0 — ...">
  const re =
    /poster="[^"]*?(https:\/\/cdn\.higgsfield\.ai\/[^"]+\.(?:webp|jpg|jpeg|png))"[^>]*?src="(https:\/\/cdn\.higgsfield\.ai\/[^"]+\.mp4)"[^>]*?aria-label="([^"]+)"/g
  for (const m of html.matchAll(re)) {
    const [, refImageUrl, videoUrl, ariaRaw] = m
    const aria = decodeHtmlEntities(ariaRaw)
    if (aria.startsWith(target.matchAriaPrefix)) {
      const [namePart, ...rest] = aria.split(/\s+[—-]\s+/)
      return {
        title: namePart ? `${namePart} — ${target.category}` : target.fallbackTitle,
        desc: rest.join(' — ') || aria,
        videoUrl,
        refImageUrl,
      }
    }
  }
  throw new Error(`未在合集页匹配到代表性卡片 (${target.matchAriaPrefix}): ${target.pageUrl}`)
}

function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`
}

async function main() {
  for (const dir of [OUT_DIR, VIDEOS_DIR, REFS_DIR, IMAGES_DIR, MUSIC_DIR, AUDIO_DIR]) {
    fs.mkdirSync(dir, { recursive: true })
  }

  const cases = []
  let blocked = false
  let blockReason = null

  console.log('[collect] 开始采集 higgsfield.ai 公开展示页代表性视频案例（每类仅 1 条）...')

  for (const target of VIDEO_TARGETS) {
    try {
      const html = await fetchHtml(target.pageUrl)
      const extracted =
        target.mode === 'collection-card'
          ? extractFromCollectionCard(html, target)
          : extractFromDetailPage(html, target)

      const videoExt = path.extname(new URL(extracted.videoUrl).pathname) || '.mp4'
      const videoFileName = `${target.slug}${videoExt}`
      const videoDest = path.join(VIDEOS_DIR, videoFileName)
      const videoBytes = await downloadBinary(extracted.videoUrl, videoDest)

      let posterPath = null
      let refLocalFile = null
      let refBytes = 0
      const referenceAssets = []

      if (extracted.refImageUrl) {
        const refExt = path.extname(new URL(extracted.refImageUrl).pathname) || '.webp'
        const refFileName = `${target.slug}-ref${refExt}`
        const refDest = path.join(REFS_DIR, refFileName)
        refBytes = await downloadBinary(extracted.refImageUrl, refDest)
        posterPath = `/case-media/refs/${refFileName}`
        refLocalFile = path.relative(ROOT, refDest)
        referenceAssets.push({
          type: 'image',
          role: 'poster-reference',
          path: posterPath,
          localFile: refLocalFile,
          sourceUrl: extracted.refImageUrl,
          bytes: refBytes,
        })
      }

      const item = {
        id: target.id,
        title: extracted.title,
        mediaType: 'video',
        category: target.category,
        categoryKey: target.categoryKey,
        tags: target.tags,
        source: 'higgsfield',
        sourceUrl: target.pageUrl,
        license: 'reference-only',
        description: extracted.desc,
        prompt: target.promptTemplate(extracted.desc || extracted.title),
        mediaPath: `/case-media/videos/${videoFileName}`,
        localFile: path.relative(ROOT, videoDest),
        bytes: videoBytes,
        posterPath,
        referenceAssets,
      }
      cases.push(item)
      console.log(
        `  [OK] [${target.category}] ${item.title} | video=${item.localFile} (${formatBytes(videoBytes)}) | ref=${refLocalFile || 'none'} (${formatBytes(refBytes)})`,
      )
    } catch (err) {
      const msg = String(err?.message || err)
      if (msg.startsWith('BLOCKED:')) {
        blocked = true
        blockReason = msg
        console.error(`[collect] 触发合规红线立即停止: ${msg}`)
        break
      }
      console.error(`  [ERR] [${target.category}] ${target.pageUrl}: ${msg}`)
    }
  }

  if (blocked) {
    process.exitCode = 2
    return
  }

  console.log('[collect] 整理本地学院精选图片/音乐/音频代表案例...')
  for (const asset of LOCAL_SEED_ASSETS) {
    if (!fs.existsSync(asset.srcFile)) {
      console.warn(`  [SKIP] 本地文件不存在: ${path.relative(ROOT, asset.srcFile)}`)
      continue
    }
    const destPath = path.join(OUT_DIR, asset.destSubdir, asset.destName)
    fs.copyFileSync(asset.srcFile, destPath)
    const stat = fs.statSync(destPath)
    const mediaPath = `/case-media/${asset.destSubdir}/${asset.destName}`
    const item = {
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
    }
    cases.push(item)
    console.log(
      `  [OK] [${asset.mediaType}/${asset.category}] ${item.title} | file=${item.localFile} (${formatBytes(stat.size)})`,
    )
  }

  const byMediaType = {}
  const byCategory = {}
  for (const c of cases) {
    byMediaType[c.mediaType] = (byMediaType[c.mediaType] || 0) + 1
    byCategory[c.category] = (byCategory[c.category] || 0) + 1
  }

  const seedPackage = {
    schemaVersion: 1,
    generatedAt: new Date().toISOString(),
    syncBasePath: '/case-media',
    remoteTarget: '134.175.142.203:/case-media/*',
    blocked,
    blockReason,
    summary: {
      total: cases.length,
      byMediaType,
      byCategory,
    },
    cases,
  }

  fs.writeFileSync(SEED_JSON_PATH, JSON.stringify(seedPackage, null, 2) + '\n', 'utf8')
  console.log(`\n[collect] 完成！已写入 ${path.relative(ROOT, SEED_JSON_PATH)}（共 ${cases.length} 条案例）`)
  console.log('[collect] 按媒体类型统计:', JSON.stringify(byMediaType))
  console.log('[collect] 按分类统计:', JSON.stringify(byCategory))
}

await main()
