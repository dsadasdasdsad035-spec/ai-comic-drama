#!/usr/bin/env node
/**
 * 首批 100% 真实、合法开源/免版税「预制特效与武术动作参考视频包」采集与渲染脚本（item 1034）。
 *
 * 严格遵守：
 * - 零绕过反爬/验证码原则：仅访问公开 GitHub raw、Wikimedia Commons 官方 MediaWiki API、
 *   以及直连 200 的公开免版税资源页；遇 403/429/反爬拦截立即跳过并如实记录。
 * - 不触碰 src/ 与 server/ 代码。
 * - 所有媒体产物落盘至 data/case-media/action-presets/ 与 data/case-media/vfx-presets/，
 *   统一索引落盘至 data/case-media/seed-vfx-action-packs.json。
 *
 * 用法：
 *   node scripts/collect-vfx-action-packs.mjs [--only=all|bvh|stock] [--limit=N] [--force]
 */

import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { execFileSync, spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const CASE_MEDIA_DIR = path.join(ROOT, 'data', 'case-media')
const ACTION_DIR = path.join(CASE_MEDIA_DIR, 'action-presets')
const VFX_DIR = path.join(CASE_MEDIA_DIR, 'vfx-presets')
const MANIFEST_PATH = path.join(CASE_MEDIA_DIR, 'seed-vfx-action-packs.json')

const BLENDER_BIN = fs.existsSync(
  path.join(ROOT, 'desktop', 'bin', 'blender', 'Blender.app', 'Contents', 'MacOS', 'Blender'),
)
  ? path.join(ROOT, 'desktop', 'bin', 'blender', 'Blender.app', 'Contents', 'MacOS', 'Blender')
  : 'blender'

const RENDER_SCRIPT = path.join(ROOT, 'scripts', 'render-bvh-blender.py')
const FFMPEG_BIN = 'ffmpeg'
const FFPROBE_BIN = 'ffprobe'

const PROXY_URL =
  process.env.HTTPS_PROXY ||
  process.env.https_proxy ||
  process.env.HTTP_PROXY ||
  process.env.http_proxy ||
  'http://127.0.0.1:7897'

const args = process.argv.slice(2)
const onlyArg = (args.find((a) => a.startsWith('--only=')) || '--only=all').split('=')[1]
const limitArg = Number((args.find((a) => a.startsWith('--limit=')) || '--limit=0').split('=')[1]) || 0
const forceRebuild = args.includes('--force')

// 第一批：CMU Graphics Lab Motion Capture Database (una-dinosauria/cmu-mocap BVH 镜像)
// 许可：CMU Graphics Lab Motion Capture Database Free Use License（允许免费使用、复制与发布）
const CMU_BVH_SPECS = [
  {
    id: 'cmu-punch-combo',
    bvhPath: '002/02_05.bvh',
    name: '白模・直拳组合出击',
    category: '格斗拳法',
    martialStyle: '现代搏击',
    tags: ['直拳', '组合拳', '格斗', '出击', '白模', '3D动捕'],
    prompt: '武术白模3D动捕参考：标准格斗站姿连续直拳与摆拳组合出击，发力迅猛，重心前移清晰',
    description: '来源 CMU Mocap Subject 02 (02_05.bvh)，Blender 4.5 16:9 棚拍三点光白模渲染，适合格斗近景/中景动作参考。',
    maxSeconds: 4.5,
  },
  {
    id: 'cmu-sprint-run',
    bvhPath: '002/02_03.bvh',
    name: '白模・高速冲刺奔跑',
    category: '跑酷追逐',
    martialStyle: '跑酷特技',
    tags: ['冲刺', '奔跑', '追逐', '步态', '白模', '3D动捕'],
    prompt: '武术白模3D动捕参考：低重心爆发式高速冲刺奔跑，摆臂幅度大，适合追逐与突进镜头',
    description: '来源 CMU Mocap Subject 02 (02_03.bvh)，高速冲刺步态白模参考视频。',
    maxSeconds: 4.0,
  },
  {
    id: 'cmu-running-jump',
    bvhPath: '002/02_04.bvh',
    name: '白模・助跑腾空飞跃',
    category: '跑酷特技',
    martialStyle: '跑酷特技',
    tags: ['跳跃', '飞跃', '滞空', '跑酷', '白模', '3D动捕'],
    prompt: '武术白模3D动捕参考：助跑起跳并腾空飞跃，空中收腿姿态舒展，落地缓冲稳健',
    description: '来源 CMU Mocap Subject 02 (02_04.bvh)，助跑腾空跳跃白模参考视频。',
    maxSeconds: 4.5,
  },
  {
    id: 'cmu-boxing-dodge',
    bvhPath: '013/13_08.bvh',
    name: '白模・拳击闪避与反击',
    category: '格斗拳法',
    martialStyle: '拳击格斗',
    tags: ['闪避', '格挡', '拳击', '反击', '白模', '3D动捕'],
    prompt: '武术白模3D动捕参考：拳击架势下潜摇闪躲避攻击，顺势转胯反击出拳',
    description: '来源 CMU Mocap Subject 13 (13_08.bvh)，拳击闪避与反击白模参考视频。',
    maxSeconds: 4.5,
  },
  {
    id: 'cmu-acrobatic-roll',
    bvhPath: '085/85_02.bvh',
    name: '白模・跑酷前滚翻受身',
    category: '翻滚受身',
    martialStyle: '跑酷特技',
    tags: ['翻滚', '前滚翻', '受身', '闪避', '白模', '3D动捕'],
    prompt: '武术白模3D动捕参考：高速前冲接肩部着地翻滚受身，顺势起身进入战斗姿态',
    description: '来源 CMU Mocap Subject 85 (85_02.bvh)，翻滚受身白模参考视频。',
    maxSeconds: 4.5,
  },
  {
    id: 'cmu-side-roll',
    bvhPath: '085/85_06.bvh',
    name: '白模・侧身翻滚腾挪',
    category: '翻滚受身',
    martialStyle: '跑酷特技',
    tags: ['侧翻', '翻滚', '腾挪', '闪避', '白模', '3D动捕'],
    prompt: '武术白模3D动捕参考：连续侧身翻滚与低姿腾挪，规避正面冲击后快速复位',
    description: '来源 CMU Mocap Subject 85 (85_06.bvh)，侧身翻滚腾挪白模参考视频。',
    maxSeconds: 4.5,
  },
  {
    id: 'cmu-vault-flip',
    bvhPath: '088/88_01.bvh',
    name: '白模・凌空翻转特技',
    category: '空中特技',
    martialStyle: '跑酷特技',
    tags: ['空翻', '特技', '腾空', '武打', '白模', '3D动捕'],
    prompt: '武术白模3D动捕参考：爆发式蹬地起跳完成空中翻转，肢体伸展极具视觉张力',
    description: '来源 CMU Mocap Subject 88 (88_01.bvh)，凌空翻转特技白模参考视频。',
    maxSeconds: 4.5,
  },
  {
    id: 'cmu-karate-strike',
    bvhPath: '135/135_01.bvh',
    name: '白模・空手道直拳格挡',
    category: '传统武术',
    martialStyle: '空手道',
    tags: ['空手道', '直拳', '格挡', '寸劲', '白模', '3D动捕'],
    prompt: '武术白模3D动捕参考：传统空手道弓步下格挡接刚猛直拳突刺，动作干脆利落',
    description: '来源 CMU Mocap Subject 135 Martial Arts (135_01.bvh)，空手道直拳格挡白模参考视频。',
    maxSeconds: 4.5,
  },
  {
    id: 'cmu-high-kick',
    bvhPath: '135/135_02.bvh',
    name: '白模・旋风高踢腿',
    category: '腿法攻击',
    martialStyle: '跆拳道・武术',
    tags: ['踢腿', '高踢', '旋风腿', '腿法', '白模', '3D动捕'],
    prompt: '武术白模3D动捕参考：转胯拧腰爆发高扫踢腿，支撑脚稳固，出腿轨迹凌厉',
    description: '来源 CMU Mocap Subject 135 Martial Arts (135_02.bvh)，高踢腿白模参考视频。',
    maxSeconds: 4.5,
  },
  {
    id: 'cmu-sword-slash',
    bvhPath: '135/135_04.bvh',
    name: '白模・拔剑挥砍斩击',
    category: '冷兵器剑术',
    martialStyle: '古风剑术',
    tags: ['拔剑', '挥砍', '斩击', '剑术', '白模', '3D动捕'],
    prompt: '武术白模3D动捕参考：沉肩蓄力拔剑顺势斜劈挥砍，收势稳健，适合冷兵器打斗镜头',
    description: '来源 CMU Mocap Subject 135 Martial Arts (135_04.bvh)，挥砍斩击白模参考视频。',
    maxSeconds: 4.5,
  },
]

// 第二批：免版税高清实拍 VFX 特效与真人武术视频检索规格
// 主源：Mixkit 公开免版税视频库（Mixkit Stock Video Free License）
// 备源：Wikimedia Commons（CC0 / CC-BY / Public Domain）
const STOCK_SPECS = [
  // VFX 特效 6 类
  {
    id: 'vfx-fluid-splash',
    kind: 'vfx',
    name: '流体墨水泼溅冲击',
    category: '流体泼溅',
    martialStyle: null,
    tags: ['流体', '泼溅', '水花', '墨水', '慢动作', 'VFX'],
    mixkitQuery: 'water-splash',
    wikimediaQuery: 'ink water splash slow motion',
    prompt: '高速慢动作流体泼溅特效：液体在暗色背景中炸裂扩散，适合转场与冲击叠加',
    description: '免版税高清实拍流体泼溅素材，已轻量化转码为 720p H.264 faststart，适合 Range 206 在线预览与特效参考。',
  },
  {
    id: 'vfx-neon-particles',
    kind: 'vfx',
    name: '霓虹光粒流光粒子',
    category: '霓虹粒子',
    martialStyle: null,
    tags: ['霓虹', '粒子', '光效', '赛博', '星尘', 'VFX'],
    mixkitQuery: 'neon-lights',
    wikimediaQuery: 'neon particles bokeh light',
    prompt: '暗场霓虹光粒与流动粒子特效：高对比赛博朋克光斑漂浮扩散，适合科幻氛围与能量叠加',
    description: '免版税高清霓虹粒子光效素材，已轻量化转码为 720p H.264 faststart。',
  },
  {
    id: 'vfx-fire-explosion',
    kind: 'vfx',
    name: '烈焰火焰爆破升腾',
    category: '火焰爆破',
    martialStyle: null,
    tags: ['火焰', '爆破', '烈焰', '火花', '燃烧', 'VFX'],
    mixkitQuery: 'fire-flames',
    wikimediaQuery: 'fire flames explosion slow motion',
    prompt: '黑底烈焰火焰爆破特效：炽热火舌翻涌升腾伴随火星飞溅，适合战斗爆破与燃向镜头',
    description: '免版税高清实拍火焰爆破素材，已轻量化转码为 720p H.264 faststart。',
  },
  {
    id: 'vfx-lightning-energy',
    kind: 'vfx',
    name: '雷电电弧能量闪烁',
    category: '雷电能量',
    martialStyle: null,
    tags: ['雷电', '闪电', '电弧', '能量', '风暴', 'VFX'],
    mixkitQuery: 'lightning',
    wikimediaQuery: 'lightning storm thunderbolt',
    prompt: '高能雷电闪电划破夜空：刺眼蓝白电弧瞬间爆发，适合雷系技能与高潮转场',
    description: '免版税高清实拍雷电特效素材，已轻量化转码为 720p H.264 faststart。',
  },
  {
    id: 'vfx-smoke-mist',
    kind: 'vfx',
    name: '暗场烟雾气浪翻涌',
    category: '烟雾气浪',
    martialStyle: null,
    tags: ['烟雾', '雾气', '气浪', '氛围', '暗场', 'VFX'],
    mixkitQuery: 'smoke',
    wikimediaQuery: 'smoke cloud dark background',
    prompt: '暗场浓密烟雾缓慢翻涌扩散：层次分明的体积烟雾质感，适合武侠气场与废墟氛围',
    description: '免版税高清实拍烟雾特效素材，已轻量化转码为 720p H.264 faststart。',
  },
  {
    id: 'vfx-shatter-sparks',
    kind: 'vfx',
    name: '火花飞溅破碎冲击',
    category: '破碎冲击',
    martialStyle: null,
    tags: ['破碎', '火花', '金属撞击', '飞溅', '冲击', 'VFX'],
    mixkitQuery: 'sparks',
    wikimediaQuery: 'sparks welding fire shower',
    prompt: '高能金属火花飞溅与破碎冲击特效：炽热火星四射，适合兵器碰撞与爆裂瞬间',
    description: '免版税高清实拍火花破碎冲击素材，已轻量化转码为 720p H.264 faststart。',
  },
  // 真人武术 / 跑酷实拍 4 条
  {
    id: 'live-boxing-punch',
    kind: 'action',
    name: '真人・拳击重拳连击',
    category: '格斗拳法',
    martialStyle: '拳击格斗',
    tags: ['真人实拍', '拳击', '直拳', '勾拳', '格斗', '动作参考'],
    mixkitQuery: 'boxing',
    wikimediaQuery: 'boxing training punch',
    prompt: '真人实拍拳击连击动作参考：步伐灵活移动，连续直拳与勾拳爆发力十足',
    description: '免版税真人拳击实拍动作参考视频，已轻量化转码为 720p H.264 faststart。',
  },
  {
    id: 'live-martial-arts-kick',
    kind: 'action',
    name: '真人・武术凌厉踢腿',
    category: '腿法攻击',
    martialStyle: '传统武术・格斗',
    tags: ['真人实拍', '武术', '踢腿', '格斗', '训练', '动作参考'],
    mixkitQuery: 'martial-arts',
    wikimediaQuery: 'martial arts karate kick',
    prompt: '真人实拍武术踢腿动作参考：腾空转体与高抬腿踢击，身法矫健连贯',
    description: '免版税真人武术实拍动作参考视频，已轻量化转码为 720p H.264 faststart。',
  },
  {
    id: 'live-sword-katana',
    kind: 'action',
    name: '真人・剑道挥剑演武',
    category: '冷兵器剑术',
    martialStyle: '剑道・古风剑术',
    tags: ['真人实拍', '剑术', '挥剑', '冷兵器', '武侠', '动作参考'],
    mixkitQuery: 'karate',
    wikimediaQuery: 'kendo sword martial arts',
    prompt: '真人实拍武道演武与劈砍动作参考：起势沉稳、出招凌厉，适合古风武侠与格斗镜头',
    description: '免版税真人武道实拍动作参考视频，已轻量化转码为 720p H.264 faststart。',
  },
  {
    id: 'live-parkour-jump',
    kind: 'action',
    name: '真人・城市跑酷飞跃',
    category: '跑酷特技',
    martialStyle: '跑酷特技',
    tags: ['真人实拍', '跑酷', '跳跃', '翻越', '追逐', '动作参考'],
    mixkitQuery: 'parkour',
    wikimediaQuery: 'parkour jump freerun',
    prompt: '真人实拍跑酷飞跃动作参考：高速助跑翻越障碍并凌空跳跃落地，镜头动感强烈',
    description: '免版税真人跑酷实拍动作参考视频，已轻量化转码为 720p H.264 faststart。',
  },
]

function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true })
}

function curlFetchText(url) {
  const res = spawnSync(
    'curl',
    [
      '-sL',
      '--max-time',
      '20',
      '-x',
      PROXY_URL,
      '-A',
      'StoryboardCanvasAssetCollector/1.0 (+https://github.com/local)',
      '-w',
      '\n__HTTP_STATUS__:%{http_code}',
      url,
    ],
    { encoding: 'utf8', maxBuffer: 20 * 1024 * 1024 },
  )
  if (res.status !== 0) {
    return { ok: false, status: 0, text: '', error: res.stderr || `curl exit ${res.status}` }
  }
  const out = res.stdout || ''
  const marker = '\n__HTTP_STATUS__:'
  const idx = out.lastIndexOf(marker)
  const status = idx >= 0 ? Number(out.slice(idx + marker.length).trim()) : 0
  const text = idx >= 0 ? out.slice(0, idx) : out
  return { ok: status >= 200 && status < 300, status, text, error: status >= 400 ? `HTTP ${status}` : null }
}

function curlDownloadFile(url, destPath) {
  ensureDir(path.dirname(destPath))
  const res = spawnSync(
    'curl',
    [
      '-sL',
      '--fail',
      '--max-time',
      '60',
      '-x',
      PROXY_URL,
      '-A',
      'StoryboardCanvasAssetCollector/1.0 (+https://github.com/local)',
      '-o',
      destPath,
      url,
    ],
    { encoding: 'utf8' },
  )
  if (res.status !== 0 || !fs.existsSync(destPath) || fs.statSync(destPath).size < 1024) {
    try {
      fs.unlinkSync(destPath)
    } catch {}
    return { ok: false, error: res.stderr || `curl exit ${res.status}` }
  }
  return { ok: true }
}

function probeMedia(filePath) {
  try {
    const out = execFileSync(
      FFPROBE_BIN,
      [
        '-v',
        'error',
        '-select_streams',
        'v:0',
        '-show_entries',
        'stream=width,height:format=duration,size',
        '-of',
        'json',
        filePath,
      ],
      { encoding: 'utf8' },
    )
    const data = JSON.parse(out)
    const stream = (data.streams && data.streams[0]) || {}
    const format = data.format || {}
    return {
      width: Number(stream.width) || 1280,
      height: Number(stream.height) || 720,
      duration: Number(Number(format.duration || 0).toFixed(2)),
      size: Number(format.size) || fs.statSync(filePath).size,
    }
  } catch {
    return {
      width: 1280,
      height: 720,
      duration: 0,
      size: fs.existsSync(filePath) ? fs.statSync(filePath).size : 0,
    }
  }
}

function transcodeToWebMp4(rawPath, outMp4, outPoster, maxSeconds = 6) {
  ensureDir(path.dirname(outMp4))
  ensureDir(path.dirname(outPoster))
  // 统一轻量化转码：1280x720 以内保持宽高比（16:9 居中裁切填充保证画幅整齐）、24fps、H.264、faststart
  execFileSync(
    FFMPEG_BIN,
    [
      '-y',
      '-i',
      rawPath,
      '-t',
      String(maxSeconds),
      '-vf',
      'scale=1280:720:force_original_aspect_ratio=increase,crop=1280:720,fps=24',
      '-an',
      '-c:v',
      'libx264',
      '-pix_fmt',
      'yuv420p',
      '-preset',
      'fast',
      '-crf',
      '25',
      '-movflags',
      '+faststart',
      outMp4,
    ],
    { stdio: 'ignore' },
  )
  // 提取第 0.8 秒（或首帧）作为封面图
  execFileSync(
    FFMPEG_BIN,
    ['-y', '-ss', '0.8', '-i', outMp4, '-vframes', '1', '-q:v', '3', outPoster],
    { stdio: 'ignore' },
  )
  if (!fs.existsSync(outPoster) || fs.statSync(outPoster).size < 512) {
    execFileSync(FFMPEG_BIN, ['-y', '-i', outMp4, '-vframes', '1', '-q:v', '3', outPoster], {
      stdio: 'ignore',
    })
  }
}

function collectBatch1Bvh(skippedSources) {
  const items = []
  const specs = limitArg > 0 ? CMU_BVH_SPECS.slice(0, limitArg) : CMU_BVH_SPECS
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cmu-bvh-'))

  try {
    for (const spec of specs) {
      const mp4Name = `${spec.id}.mp4`
      const jpgName = `${spec.id}.jpg`
      const outMp4 = path.join(ACTION_DIR, mp4Name)
      const outPoster = path.join(ACTION_DIR, jpgName)
      const rawUrl = `https://raw.githubusercontent.com/una-dinosauria/cmu-mocap/master/data/${spec.bvhPath}`

      const alreadyExists =
        !forceRebuild &&
        fs.existsSync(outMp4) &&
        fs.statSync(outMp4).size > 10_000 &&
        fs.existsSync(outPoster) &&
        fs.statSync(outPoster).size > 1_000

      if (!alreadyExists) {
        console.log(`[BVH] 下载并渲染 ${spec.id} (${spec.bvhPath}) ...`)
        const localBvh = path.join(tmpDir, path.basename(spec.bvhPath))
        const dl = curlDownloadFile(rawUrl, localBvh)
        if (!dl.ok) {
          console.warn(`[BVH] 下载失败跳过 ${spec.id}: ${dl.error}`)
          skippedSources.push({ id: spec.id, source: rawUrl, reason: dl.error })
          continue
        }
        const renderRes = spawnSync(
          BLENDER_BIN,
          [
            '--background',
            '--factory-startup',
            '--python-exit-code',
            '1',
            '--python',
            RENDER_SCRIPT,
            '--',
            '--bvh',
            localBvh,
            '--output',
            outMp4,
            '--poster',
            outPoster,
            '--max-seconds',
            String(spec.maxSeconds),
            '--fps',
            '24',
            '--ffmpeg',
            FFMPEG_BIN,
          ],
          { encoding: 'utf8', maxBuffer: 10 * 1024 * 1024 },
        )
        if (renderRes.status !== 0 || !fs.existsSync(outMp4)) {
          const errMsg = (renderRes.stderr || renderRes.stdout || '').slice(-400)
          console.warn(`[BVH] Blender 渲染失败 ${spec.id}: ${errMsg}`)
          skippedSources.push({ id: spec.id, source: rawUrl, reason: `Blender render failed: ${errMsg}` })
          continue
        }
      } else {
        console.log(`[BVH] 复用已有白模视频 ${spec.id}`)
      }

      const meta = probeMedia(outMp4)
      items.push({
        id: spec.id,
        kind: 'action',
        name: spec.name,
        category: spec.category,
        tags: spec.tags,
        martialStyle: spec.martialStyle,
        sourceType: 'cmu-mocap-bvh-blender',
        license: 'CMU Graphics Lab Motion Capture Database (Free for all uses with attribution)',
        mediaUrl: `/case-media/action-presets/${mp4Name}`,
        posterUrl: `/case-media/action-presets/${jpgName}`,
        prompt: spec.prompt,
        description: spec.description,
        duration: meta.duration,
        width: meta.width,
        height: meta.height,
        fileSizeBytes: meta.size,
        sourceUrl: rawUrl,
      })
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
  return items
}

function searchMixkitMp4(query, usedUrls) {
  const pageUrl = `https://mixkit.co/free-stock-video/${encodeURIComponent(query)}/`
  const res = curlFetchText(pageUrl)
  if (!res.ok) {
    return { ok: false, reason: `Mixkit ${pageUrl} -> ${res.error || res.status}` }
  }
  if (/cf-browser-verification|captcha|Just a moment/i.test(res.text)) {
    return { ok: false, reason: `Mixkit anti-bot/challenge page detected (${pageUrl})` }
  }
  // 提取页面中公开的 assets.mixkit.co MP4 预览直链
  const matches = res.text.match(/https:\/\/assets\.mixkit\.co\/videos\/[0-9]+\/[0-9]+-(?:720|360|medium|large)\.mp4/g) || []
  const unique = [...new Set(matches)]
  // 优先选 720 / medium 版本
  unique.sort((a, b) => {
    const score = (u) => (u.includes('-720.mp4') ? 0 : u.includes('-medium.mp4') ? 1 : 2)
    return score(a) - score(b)
  })
  const picked = unique.find((u) => !usedUrls.has(u))
  if (!picked) {
    return { ok: false, reason: `Mixkit 未匹配到可用 MP4 直链 (${pageUrl})` }
  }
  return {
    ok: true,
    videoUrl: picked,
    sourceUrl: pageUrl,
    sourceType: 'mixkit-royalty-free',
    license: 'Mixkit Stock Video Free License (Royalty-Free, Commercial Use Allowed)',
  }
}

function searchWikimediaVideo(query, usedUrls) {
  const apiUrl =
    `https://commons.wikimedia.org/w/api.php?action=query&generator=search` +
    `&gsrsearch=${encodeURIComponent(`filetype:video ${query}`)}` +
    `&gsrnamespace=6&gsrlimit=6&prop=imageinfo&iiprop=url|mime|size|extmetadata&format=json`
  const res = curlFetchText(apiUrl)
  if (!res.ok) {
    return { ok: false, reason: `Wikimedia API error: ${res.error || res.status}` }
  }
  let data
  try {
    data = JSON.parse(res.text)
  } catch {
    return { ok: false, reason: 'Wikimedia API returned non-JSON' }
  }
  const pages = Object.values(data?.query?.pages || {})
  for (const p of pages) {
    const info = p?.imageinfo?.[0]
    if (!info || !info.url) continue
    if (usedUrls.has(info.url)) continue
    if (info.size && info.size > 40 * 1024 * 1024) continue // 避免超大原始视频
    const lic =
      info.extmetadata?.LicenseShortName?.value ||
      info.extmetadata?.License?.value ||
      'Wikimedia Commons Open License (CC / Public Domain)'
    return {
      ok: true,
      videoUrl: info.url,
      sourceUrl: info.descriptionurl || info.url,
      sourceType: 'wikimedia-commons',
      license: `Wikimedia Commons (${lic})`,
    }
  }
  return { ok: false, reason: `Wikimedia Commons 未找到合适视频 (${query})` }
}

function collectBatch2Stock(skippedSources) {
  const items = []
  const specs = limitArg > 0 ? STOCK_SPECS.slice(0, limitArg) : STOCK_SPECS
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stock-vfx-'))
  const usedUrls = new Set()

  try {
    for (const spec of specs) {
      const targetDir = spec.kind === 'vfx' ? VFX_DIR : ACTION_DIR
      const urlFolder = spec.kind === 'vfx' ? 'vfx-presets' : 'action-presets'
      const mp4Name = `${spec.id}.mp4`
      const jpgName = `${spec.id}.jpg`
      const outMp4 = path.join(targetDir, mp4Name)
      const outPoster = path.join(targetDir, jpgName)

      let candidate = null
      const alreadyExists =
        !forceRebuild &&
        fs.existsSync(outMp4) &&
        fs.statSync(outMp4).size > 10_000 &&
        fs.existsSync(outPoster) &&
        fs.statSync(outPoster).size > 1_000

      if (!alreadyExists) {
        console.log(`[STOCK] 检索 ${spec.id} (${spec.name}) ...`)
        const mRes = searchMixkitMp4(spec.mixkitQuery, usedUrls)
        if (mRes.ok) {
          candidate = mRes
        } else {
          skippedSources.push({ id: spec.id, source: 'mixkit', reason: mRes.reason })
          const wRes = searchWikimediaVideo(spec.wikimediaQuery, usedUrls)
          if (wRes.ok) {
            candidate = wRes
          } else {
            skippedSources.push({ id: spec.id, source: 'wikimedia', reason: wRes.reason })
            console.warn(`[STOCK] 跳过 ${spec.id}: Mixkit 与 Wikimedia 均未命中`)
            continue
          }
        }

        const rawFile = path.join(tmpDir, `${spec.id}.raw`)
        const dl = curlDownloadFile(candidate.videoUrl, rawFile)
        if (!dl.ok) {
          console.warn(`[STOCK] 下载失败 ${spec.id}: ${dl.error}`)
          skippedSources.push({ id: spec.id, source: candidate.videoUrl, reason: dl.error })
          continue
        }
        usedUrls.add(candidate.videoUrl)

        try {
          transcodeToWebMp4(rawFile, outMp4, outPoster, 6)
        } catch (err) {
          console.warn(`[STOCK] 转码失败 ${spec.id}: ${err.message}`)
          skippedSources.push({ id: spec.id, source: candidate.videoUrl, reason: `ffmpeg failed: ${err.message}` })
          continue
        }
      } else {
        console.log(`[STOCK] 复用已有免版税视频 ${spec.id}`)
        candidate = {
          sourceType: 'mixkit-royalty-free',
          license: 'Mixkit Stock Video Free License (Royalty-Free, Commercial Use Allowed)',
          sourceUrl: `https://mixkit.co/free-stock-video/${spec.mixkitQuery}/`,
        }
      }

      const meta = probeMedia(outMp4)
      items.push({
        id: spec.id,
        kind: spec.kind,
        name: spec.name,
        category: spec.category,
        tags: spec.tags,
        martialStyle: spec.martialStyle,
        sourceType: candidate.sourceType,
        license: candidate.license,
        mediaUrl: `/case-media/${urlFolder}/${mp4Name}`,
        posterUrl: `/case-media/${urlFolder}/${jpgName}`,
        prompt: spec.prompt,
        description: spec.description,
        duration: meta.duration,
        width: meta.width,
        height: meta.height,
        fileSizeBytes: meta.size,
        sourceUrl: candidate.sourceUrl,
      })
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
  return items
}

function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`
}

function main() {
  ensureDir(ACTION_DIR)
  ensureDir(VFX_DIR)

  const skippedSources = []
  let bvhItems = []
  let stockItems = []

  if (onlyArg === 'all' || onlyArg === 'bvh') {
    bvhItems = collectBatch1Bvh(skippedSources)
  }
  if (onlyArg === 'all' || onlyArg === 'stock') {
    stockItems = collectBatch2Stock(skippedSources)
  }

  const allItems = [...bvhItems, ...stockItems]
  const totalVideoBytes = allItems.reduce((sum, x) => sum + (x.fileSizeBytes || 0), 0)

  // 统计 action-presets 与 vfx-presets 总磁盘占用（含封面图）
  let totalDiskBytes = 0
  for (const dir of [ACTION_DIR, VFX_DIR]) {
    if (!fs.existsSync(dir)) continue
    for (const f of fs.readdirSync(dir)) {
      const st = fs.statSync(path.join(dir, f))
      if (st.isFile()) totalDiskBytes += st.size
    }
  }

  const manifest = {
    schemaVersion: 1,
    generatedAt: new Date().toISOString(),
    syncBasePath: '/case-media',
    summary: {
      total: allItems.length,
      bvhActionCount: bvhItems.length,
      liveActionCount: stockItems.filter((x) => x.kind === 'action').length,
      vfxCount: stockItems.filter((x) => x.kind === 'vfx').length,
      totalVideoBytes,
      totalDiskBytes,
      totalDiskHuman: formatBytes(totalDiskBytes),
    },
    licenses: [
      {
        sourceType: 'cmu-mocap-bvh-blender',
        name: 'CMU Graphics Lab Motion Capture Database (BVH via una-dinosauria/cmu-mocap)',
        license: 'Free for all uses with attribution (http://mocap.cs.cmu.edu/)',
      },
      {
        sourceType: 'mixkit-royalty-free',
        name: 'Mixkit Free Stock Video',
        license: 'Mixkit Stock Video Free License (Royalty-Free, Commercial & Non-Commercial Use)',
      },
      {
        sourceType: 'wikimedia-commons',
        name: 'Wikimedia Commons',
        license: 'Creative Commons (CC0 / CC-BY / CC-BY-SA) or Public Domain (per-file attribution in item.license)',
      },
    ],
    skippedSources,
    items: allItems,
  }

  if (onlyArg === 'all' || !fs.existsSync(MANIFEST_PATH)) {
    fs.writeFileSync(MANIFEST_PATH, JSON.stringify(manifest, null, 2) + '\n', 'utf8')
  }

  console.log('\n=== COLLECT SUMMARY ===')
  console.log(JSON.stringify(manifest.summary, null, 2))
  if (skippedSources.length > 0) {
    console.log(`Skipped sources (${skippedSources.length}):`)
    for (const s of skippedSources) console.log(` - ${s.id} [${s.source}]: ${s.reason}`)
  }
  console.log(`Manifest: ${MANIFEST_PATH}`)
}

main()
