/**
 * 阶段一（item 977）音乐与音效工坊 P0 全链路专项回归脚本
 * 覆盖：
 * 1. Flow Music 参数补齐（version / bpm / seed / 解除 240s 硬截断至 300s / 完整保留 clip_id）
 * 2. Suno V6/V6.1 主生成（纯音乐 Instrumental / 带词演唱）、Suno sounds（环境音 Ambience / 动作 SFX）、AI 歌词生成
 * 3. 统一 billing guard（未登录 401、0 余额 402、上游失败全额冲正、精准 specKey 与 apib.ai 价目同步）
 * 4. 桌面端 REMOTE_MODEL_ROUTES 远程代理覆盖（/api/music、/api/music/lyrics、/api/sfx）
 * 5. 项目音轨库持久化 CRUD + 设为分集 BGM + 挂载/解绑到指定分镜卡（同步落库 shots.extra.sfx_tracks）
 * 6. UI 样式规范（src/music/musicStudio.css 零硬编码色值）
 *
 * 跑法：./desktop/bin/node verify-music-studio.mjs  （或 Node >= 24.9: node verify-music-studio.mjs）
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import {
  buildFlowMusicPayload,
  buildSunoLyricsPayload,
  buildSunoMusicPayload,
  buildSunoSoundsPayload,
  lyricsFromTask,
  mapCatalogEntry,
  musicEngineFor,
  musicTracksFromTask,
} from './server/apimart.mjs'
import { REMOTE_MODEL_ROUTES, shouldProxyRemoteBilling } from './server/remote-billing.mjs'
import { parseApibPricingPayload, syncApibPricingNow } from './server/billing/apib-pricing-sync.mjs'
import { getBillingDb, openBillingDbFile } from './server/billing/db.mjs'
import { estimateMusicBreakdown, modelKeyFromId, seedPriceCatalogIfEmpty } from './server/billing/price-catalog.mjs'
import { resolveModelPricing } from './server/model-meta.mjs'
import { registerUser, loginUser } from './server/billing/auth.mjs'
import { creditWallet, getWalletSummary } from './server/billing/wallet.mjs'
import { createProject, readProject, writeProject } from './server/db.mjs'

const root = path.dirname(fileURLToPath(import.meta.url))
let passed = 0
let failed = 0

function check(name, cond, detail = '') {
  if (cond) {
    passed++
    console.log(`✅ ${name}${detail ? ` | ${detail}` : ''}`)
  } else {
    failed++
    console.error(`❌ ${name}${detail ? ` | ${detail}` : ''}`)
  }
}

// ---------------------------------------------------------------- 1. 纯函数与契约断言
console.log('\n=== 1. APIMart 音乐/音效/歌词 Payload 与目录映射 ===')

const flowPayload = buildFlowMusicPayload({
  soundPrompt: 'cyberpunk suspense synthwave',
  title: '雨夜潜行',
  length: 280,
  bpm: '118',
  version: 'lyria-4',
  seed: 4242,
})
check(
  'Flow Music 透传 version / bpm / seed 并解除 240s 硬截断（280s 合法）',
  flowPayload.model === 'flowmusic' &&
    flowPayload.version === 'lyria-4' &&
    flowPayload.bpm === '118' &&
    flowPayload.seed === 4242 &&
    flowPayload.length === 280,
  JSON.stringify(flowPayload),
)

const flowClamped = buildFlowMusicPayload({ soundPrompt: 'epic', length: 999, version: 'lyria-4' })
check('Flow Music 时长上限保护为 300s', flowClamped.length === 300, `length=${flowClamped.length}`)

const sunoInst = buildSunoMusicPayload({
  prompt: '暗黑悬疑铺垫，低沉贝斯',
  title: '潜行垫底',
  instrumental: true,
  version: 'v6.1',
  duration: 120,
})
check(
  'Suno 纯音乐模式构造正确（model=ai-music, version=v6.1, instrumental=true）',
  sunoInst.model === 'ai-music' &&
    sunoInst.version === 'v6.1' &&
    sunoInst.instrumental === true &&
    sunoInst.custom === true &&
    sunoInst.duration === 120 &&
    Boolean(sunoInst.style),
  JSON.stringify(sunoInst),
)

const sunoVocal = buildSunoMusicPayload({
  style: 'cyberpunk pop, female vocal',
  lyrics: '[Verse]\n雨夜霓虹\n[Chorus]\n冲破迷雾',
  title: '霓虹心跳',
  instrumental: false,
  version: 'v6.1',
  vocalGender: 'female',
})
check(
  'Suno 带词演唱模式构造正确（custom=true, instrumental=false, prompt=lyrics）',
  sunoVocal.custom === true &&
    sunoVocal.instrumental === false &&
    sunoVocal.prompt === '[Verse]\n雨夜霓虹\n[Chorus]\n冲破迷雾' &&
    sunoVocal.vocal_gender === 'Female' &&
    sunoVocal.auto_lyrics === false,
  JSON.stringify(sunoVocal),
)

const sfxAmb = buildSunoSoundsPayload({
  prompt: '雨夜霓虹街道环境音',
  category: 'ambience',
  loopHint: true,
  version: 'v6.1',
})
const sfxAct = buildSunoSoundsPayload({
  prompt: '金属拔刀出鞘',
  category: 'sfx',
  version: 'v6.1',
})
check(
  'Suno sounds 区分环境音 loop 与动作音效 one-shot',
  sfxAmb.model === 'suno' &&
    sfxAmb.type === 'loop' &&
    /loop/i.test(String(sfxAmb.prompt)) &&
    sfxAct.type === 'one-shot',
  `amb=${sfxAmb.type}, sfx=${sfxAct.type}`,
)

const lyrPayload = buildSunoLyricsPayload({ prompt: '赛博少女雨夜寻表' })
check(
  'Suno lyrics 不传 version 字段',
  lyrPayload.model === 'suno' && !('version' in lyrPayload) && lyrPayload.prompt === '赛博少女雨夜寻表',
  JSON.stringify(lyrPayload),
)

const catSuno = mapCatalogEntry({ id: 'suno', category: 'audio' })
const catAiMusic = mapCatalogEntry({ id: 'ai-music', category: 'audio' })
const catFlow = mapCatalogEntry({ id: 'flowmusic', category: 'audio' })
check(
  '目录映射放行 suno / ai-music / flowmusic 为 ready',
  catSuno?.runtime === 'ready' &&
    catSuno.features?.music === true &&
    catSuno.features?.sfx === true &&
    catAiMusic?.runtime === 'ready' &&
    catFlow?.runtime === 'ready' &&
    musicEngineFor('ai-music') === 'suno' &&
    musicEngineFor('flowmusic') === 'flowmusic',
)

const parsedTracks = musicTracksFromTask({
  result: {
    music: [
      {
        clip_id: 'clip-flow-001',
        title: 'Flow Track',
        duration_seconds: '142.5',
        audio_url: 'https://mock/flow.m4a',
        wav_url: 'https://mock/flow.wav',
        lyrics_timing_markers: [[0, 10]],
      },
    ],
  },
})
const parsedLyrics = lyricsFromTask({
  result: {
    lyrics: [{ title: '雨夜之光', text: '[Verse]\n霓虹闪烁\n[Chorus]\n永不言弃', tags: 'cyberpunk' }],
  },
})
check(
  '解析任务结果完整保留 clip_id / duration / lyricsTimingMarkers / 结构化歌词',
  parsedTracks.length === 1 &&
    parsedTracks[0].clipId === 'clip-flow-001' &&
    parsedTracks[0].duration === 142.5 &&
    Array.isArray(parsedTracks[0].lyricsTimingMarkers) &&
    parsedLyrics.title === '雨夜之光' &&
    parsedLyrics.lyrics.includes('[Chorus]'),
)

// ---------------------------------------------------------------- 2. 计费、apib 同步与远程代理路由
console.log('\n=== 2. 计费价目、apib.ai 同步与桌面端远程代理 ===')

const prevBillingBase = process.env.SB_BILLING_BASE
process.env.SB_BILLING_BASE = 'https://rechargeai.cn'
check(
  'REMOTE_MODEL_ROUTES 覆盖 /api/music、/api/music/lyrics 与 /api/sfx',
  REMOTE_MODEL_ROUTES.includes('/api/music') &&
    REMOTE_MODEL_ROUTES.includes('/api/sfx') &&
    shouldProxyRemoteBilling('/api/music') &&
    shouldProxyRemoteBilling('/api/music/lyrics') &&
    shouldProxyRemoteBilling('/api/sfx'),
)
if (prevBillingBase === undefined) delete process.env.SB_BILLING_BASE
else process.env.SB_BILLING_BASE = prevBillingBase

const tmpState = fs.mkdtempSync(path.join(os.tmpdir(), 'verify-music-billing-'))
const billingDbPath = path.join(tmpState, 'billing.sqlite')
process.env.SB_STATE_ROOT = tmpState
process.env.BILLING_DB_PATH = billingDbPath
process.env.SB_DISABLE_APIB_PRICING_SYNC = '1'
openBillingDbFile(billingDbPath)
seedPriceCatalogIfEmpty()

check('modelKeyFromId 精准识别 suno/ai-music 且不吞 suno-v4-unpriced',
  modelKeyFromId('suno') === 'suno' &&
  modelKeyFromId('ai-music') === 'suno' &&
  modelKeyFromId('suno-v6.1') === 'suno' &&
  modelKeyFromId('flowmusic') === 'flowmusic' &&
  modelKeyFromId('suno-v4-unpriced') === 'suno-v4-unpriced',
)

const bFlow = estimateMusicBreakdown('flowmusic', 1, 'default')
const bSunoMusic = estimateMusicBreakdown('suno', 1, 'music')
const bSunoSounds = estimateMusicBreakdown('suno', 1, 'sounds')
const bSunoLyrics = estimateMusicBreakdown('suno', 1, 'lyrics')
const bUnpriced = estimateMusicBreakdown('suno-v4-unpriced', 1, 'default')
check(
  '本地默认价目表精准匹配 flowmusic / suno(music/sounds/lyrics) 且保留 unpriced 兜底',
  bFlow.total_charge_micro === 720_000 &&
    bSunoMusic.total_charge_micro === 600_000 &&
    bSunoSounds.total_charge_micro === 115_200 &&
    bSunoLyrics.total_charge_micro === 96_000 &&
    bUnpriced.total_charge_micro === 850_000,
  `flow=${bFlow.total_charged}, music=${bSunoMusic.total_charged}, sounds=${bSunoSounds.total_charged}, lyrics=${bSunoLyrics.total_charged}`,
)

const mockApibPayload = {
  data: {
    models: {
      audio: [
        {
          id: 'suno',
          alias: 'ai-music',
          fixed_prices: {
            unit: 'usd_per_call',
            dimension: 'action',
            items: [
              { key: 'default', after_discount: 0.068 },
              { key: 'music', after_discount: 0.05 },
              { key: 'music-v6.1', after_discount: 0.05 },
              { key: 'sounds', after_discount: 0.0096 },
              { key: 'sounds-v6.1', after_discount: 0.0096 },
              { key: 'lyrics', after_discount: 0.008 },
            ],
          },
        },
        {
          id: 'flowmusic',
          fixed_prices: {
            unit: 'usd_per_call',
            dimension: 'action',
            items: [
              { key: 'default', after_discount: 0.06 },
              { key: 'generate-lyria-4', after_discount: 0.06 },
              { key: 'lyrics', after_discount: 0.02 },
            ],
          },
        },
      ],
    },
  },
}
const parsedApibRules = parseApibPricingPayload(mockApibPayload)
const syncRes = await syncApibPricingNow({
  fetchImpl: async () => ({ ok: true, status: 200, json: async () => mockApibPayload }),
  log: () => {},
})
const sunoPricingMeta = resolveModelPricing(
  { key: 'am-suno', provider: 'apimart', cap: 'audio', caps: ['audio', 'music'], model: 'suno', features: { music: true } },
  { id: 'apimart', kind: 'apimart', apiKey: '' },
  { providerKind: 'apimart' },
)
check(
  'apib.ai 价目同步解析 Suno/Flow 子动作并注入 pricingByCap.music.bySpec',
  syncRes.ok === true &&
    parsedApibRules.some((r) => r.model_key === 'suno' && r.spec_key === 'sounds' && r.upstream_unit_micro === 96_000) &&
    parsedApibRules.some((r) => r.model_key === 'suno' && r.spec_key === 'lyrics' && r.upstream_unit_micro === 80_000) &&
    sunoPricingMeta?.pricingByCap?.music?.unitPriceCredits === 0.6 &&
    sunoPricingMeta?.pricingByCap?.music?.bySpec?.sounds === 0.1152 &&
    sunoPricingMeta?.pricingByCap?.music?.bySpec?.lyrics === 0.096,
  JSON.stringify(sunoPricingMeta?.pricingByCap?.music),
)

// ---------------------------------------------------------------- 3. UI CSS 零硬编码色值断言
console.log('\n=== 3. UI CSS 语义 Token 规范断言 ===')
const cssText = fs.readFileSync(path.join(root, 'src/music/musicStudio.css'), 'utf8')
const hasHardcodedColor = /#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\(/.test(cssText)
check('src/music/musicStudio.css 零硬编码色值（100% 语义 Token）', !hasHardcodedColor)

// ---------------------------------------------------------------- 4. 端到端 HTTP 路由 + 计费守卫 + 失败冲正 + 音轨库与画布联动
console.log('\n=== 4. 端到端 HTTP 全链路测试（Mock APIMart + 真实服务端路由） ===')

const tmpProjRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'verify-music-proj-'))
const tmpMediaRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'verify-music-media-'))
process.env.SB_PROJECTS_DIR = tmpProjRoot
process.env.SB_MEDIA_ROOT = tmpMediaRoot

// 构造合法 WAV 小字节流用于 mock 下载
const fakeWav = Buffer.from('RIFF$\x00\x00\x00WAVEfmt \x10\x00\x00\x00\x01\x00\x01\x00D\xac\x00\x00\x88X\x01\x00\x02\x00\x10\x00data\x00\x00\x00\x00', 'binary')
const receivedUpstream = []
let failNextTask = false

const mockUpstream = http.createServer(async (req, res) => {
  const u = new URL(req.url || '/', 'http://127.0.0.1')
  const chunks = []
  for await (const c of req) chunks.push(c)
  const rawBody = Buffer.concat(chunks).toString('utf8')
  const jsonBody = rawBody ? JSON.parse(rawBody) : null

  if (req.method === 'POST' && u.pathname === '/v1/music/generations') {
    receivedUpstream.push({ endpoint: 'music', body: jsonBody })
    const tid = failNextTask
      ? 'task_fail_music'
      : jsonBody.model === 'flowmusic'
        ? 'task_flow_01'
        : 'task_suno_01'
    failNextTask = false
    res.setHeader('Content-Type', 'application/json')
    res.end(JSON.stringify({ code: 200, data: [{ status: 'submitted', task_id: tid }] }))
    return
  }
  if (req.method === 'POST' && u.pathname === '/v1/music/generations/sounds') {
    receivedUpstream.push({ endpoint: 'sounds', body: jsonBody })
    const tid = jsonBody.type === 'loop' ? 'task_sfx_amb' : 'task_sfx_act'
    res.setHeader('Content-Type', 'application/json')
    res.end(JSON.stringify({ code: 200, data: [{ status: 'submitted', task_id: tid }] }))
    return
  }
  if (req.method === 'POST' && u.pathname === '/v1/music/generations/lyrics') {
    receivedUpstream.push({ endpoint: 'lyrics', body: jsonBody })
    res.setHeader('Content-Type', 'application/json')
    res.end(JSON.stringify({ code: 200, data: [{ status: 'submitted', task_id: 'task_lyrics_01' }] }))
    return
  }
  if (req.method === 'GET' && u.pathname.startsWith('/v1/music/tasks/')) {
    const tid = decodeURIComponent(u.pathname.split('/').pop() || '')
    const base = `http://127.0.0.1:${mockUpstream.address().port}`
    res.setHeader('Content-Type', 'application/json')
    if (tid === 'task_fail_music') {
      res.end(JSON.stringify({ code: 200, data: { id: tid, status: 'failed', error: { message: '模拟上游超时失败' } } }))
      return
    }
    if (tid === 'task_flow_01') {
      res.end(
        JSON.stringify({
          code: 200,
          data: {
            id: tid,
            status: 'completed',
            progress: 100,
            result: {
              music: [
                {
                  clip_id: 'flow-clip-uuid-977',
                  title: '雨夜潜行 Lyria4',
                  duration_seconds: '280',
                  audio_url: `${base}/audio/flow.wav`,
                  wav_url: `${base}/audio/flow.wav`,
                  lyrics_timing_markers: [[0, 5]],
                },
              ],
            },
          },
        }),
      )
      return
    }
    if (tid === 'task_suno_01') {
      res.end(
        JSON.stringify({
          code: 200,
          data: {
            id: tid,
            status: 'completed',
            progress: 100,
            result: {
              music: [
                {
                  audio_id: 'suno-clip-a1',
                  title: '霓虹心跳',
                  duration: 92.4,
                  audio_url: `${base}/audio/suno1.wav`,
                  lyrics: '[Verse]\n雨夜\n[Chorus]\n心跳',
                },
                {
                  audio_id: 'suno-clip-a2',
                  title: '霓虹心跳',
                  duration: 88.0,
                  audio_url: `${base}/audio/suno2.wav`,
                  lyrics: '[Verse]\n雨夜\n[Chorus]\n心跳',
                },
              ],
            },
          },
        }),
      )
      return
    }
    if (tid === 'task_sfx_amb' || tid === 'task_sfx_act') {
      res.end(
        JSON.stringify({
          code: 200,
          data: {
            id: tid,
            status: 'completed',
            progress: 100,
            result: {
              music: [
                {
                  audio_id: tid === 'task_sfx_amb' ? 'sfx-clip-amb' : 'sfx-clip-act',
                  title: tid === 'task_sfx_amb' ? '雨夜霓虹街道' : '金属拔刀出鞘',
                  duration: tid === 'task_sfx_amb' ? 15 : 4.2,
                  audio_url: `${base}/audio/${tid}.wav`,
                },
              ],
            },
          },
        }),
      )
      return
    }
    if (tid === 'task_lyrics_01') {
      res.end(
        JSON.stringify({
          code: 200,
          data: {
            id: tid,
            status: 'completed',
            progress: 100,
            result: {
              lyrics: [
                {
                  title: '赛博雨夜怀表',
                  text: '[Verse]\n霓虹雨幕映出少女身影\n[Chorus]\n夺回失窃怀表逆转时空',
                  tags: 'cyberpunk, anime op',
                },
              ],
            },
          },
        }),
      )
      return
    }
  }
  if (req.method === 'GET' && u.pathname.startsWith('/audio/')) {
    res.setHeader('Content-Type', 'audio/wav')
    res.end(fakeWav)
    return
  }
  res.statusCode = 404
  res.end('not found')
})

await new Promise((resolve) => mockUpstream.listen(0, '127.0.0.1', resolve))
const upstreamBase = `http://127.0.0.1:${mockUpstream.address().port}/v1`
process.env.APIMART_API_KEY = 'sk-mock-platform-apimart-key'
process.env.APIB_BASE_URL = upstreamBase

// 加载构建后的 server-build/app.mjs 中间件
const { createAppHandler } = await import('./server-build/app.mjs')
const appMw = createAppHandler({ root })
const appServer = http.createServer((req, res) => {
  appMw(req, res, () => {
    res.statusCode = 404
    res.end('not found')
  })
})
await new Promise((resolve) => appServer.listen(0, '127.0.0.1', resolve))
const appBase = `http://127.0.0.1:${appServer.address().port}`

try {
  // 初始化一个带分集与分镜的测试项目
  const projName = 'music-studio-e2e'
  createProject(tmpProjRoot, projName, { title: '赛博猫咖大劫案', style: '赛博霓虹国漫' })
  writeProject(tmpProjRoot, projName, {
    logline: '赛博少女在雨夜霓虹猫咖追查失窃怀表。',
    episodes: [
      { no: 1, title: '雨夜潜行' },
      { no: 2, title: '霓虹追击' },
    ],
    shots: [
      { id: 'E01-S01', no: 'S01', episode: 1, seconds: 5, desc: '雨夜街道霓虹闪烁' },
      { id: 'E01-S02', no: 'S02', episode: 1, seconds: 4, desc: '主角拔刀迎战' },
    ],
  })

  // 4a. 注册管理员账号（验证邮箱 + admin 角色）以便写入托管 APIMart 设置
  const adminReg = registerUser('music-admin@example.com', 'Password123!')
  getBillingDb().prepare(`UPDATE users SET email_verified_at = datetime('now'), role = 'admin' WHERE id = ?`).run(adminReg.userId)
  const adminLogin = loginUser('music-admin@example.com', 'Password123!')
  const adminCookie = `sb_session=${adminLogin.token}`

  // 配置托管 APIMart 渠道（apiKey 留空由 env 平台 Key 提供，触发统一计费守卫）
  const putSettings = await fetch(`${appBase}/api/settings`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
    body: JSON.stringify({
      providers: [
        { id: 'apimart', label: 'APIMart', kind: 'apimart', baseUrl: upstreamBase, apiKey: '' },
      ],
      models: [
        {
          key: 'am-flow',
          label: 'Flow Music',
          provider: 'apimart',
          cap: 'audio',
          caps: ['audio', 'music'],
          model: 'flowmusic',
          runtime: 'ready',
          features: { music: true },
        },
        {
          key: 'am-suno',
          label: 'Suno AI Music',
          provider: 'apimart',
          cap: 'audio',
          caps: ['audio', 'music'],
          model: 'suno',
          runtime: 'ready',
          features: { music: true, sfx: true, lyrics: true },
        },
      ],
      defaults: { music: 'am-suno' },
    }),
  })
  check('测试环境写入托管 APIMart 设置成功', putSettings.ok, `status=${putSettings.status}`)

  // 4b. 未登录 401 拦截
  const unauthMusic = await fetch(`${appBase}/api/music`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ engine: 'flowmusic', sound_prompt: 'epic', projectId: projName }),
  })
  const unauthSfx = await fetch(`${appBase}/api/sfx`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ category: 'sfx', prompt: 'sword', projectId: projName }),
  })
  const unauthLyrics = await fetch(`${appBase}/api/music/lyrics`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ prompt: '赛博少女', projectId: projName }),
  })
  check(
    '三大生成接口未登录统一返回 401（billing guard 防绕过）',
    unauthMusic.status === 401 && unauthSfx.status === 401 && unauthLyrics.status === 401,
    `music=${unauthMusic.status}, sfx=${unauthSfx.status}, lyrics=${unauthLyrics.status}`,
  )

  // 4c. 注册 0 余额普通用户（已验证邮箱）→ 402 拦截
  const reg = registerUser('music-tester@example.com', 'Password123!')
  getBillingDb().prepare(`UPDATE users SET email_verified_at = datetime('now') WHERE id = ?`).run(reg.userId)
  const login = loginUser('music-tester@example.com', 'Password123!')
  const cookie = `sb_session=${login.token}`
  const lowMusic = await fetch(`${appBase}/api/music`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: cookie },
    body: JSON.stringify({ engine: 'suno', sound_prompt: 'cyberpunk', projectId: projName }),
  })
  const lowSfx = await fetch(`${appBase}/api/sfx`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: cookie },
    body: JSON.stringify({ category: 'sfx', prompt: 'rain', projectId: projName }),
  })
  const lowLyrics = await fetch(`${appBase}/api/music/lyrics`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: cookie },
    body: JSON.stringify({ prompt: '赛博少女', projectId: projName }),
  })
  check(
    '三大生成接口 0 余额统一返回 402',
    lowMusic.status === 402 && lowSfx.status === 402 && lowLyrics.status === 402,
    `music=${lowMusic.status}, sfx=${lowSfx.status}, lyrics=${lowLyrics.status}`,
  )

  // 4c. 充值 10 积分后跑通 Flow Music / Suno 主生成 / Suno sounds / AI 歌词
  creditWallet(reg.userId, 10, 'recharge', 'test', 'music-studio-init', { client_type: 'web' })
  const w0 = getWalletSummary(reg.userId)

  // (1) Flow Music: version + bpm + seed + length=280 + clip_id 持久化
  const flowRes = await fetch(`${appBase}/api/music`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: cookie },
    body: JSON.stringify({
      projectId: projName,
      engine: 'flowmusic',
      version: 'lyria-4',
      bpm: '124',
      seed: 99,
      length: 280,
      title: '雨夜潜行',
      sound_prompt: 'dark cyberpunk suspense',
    }),
  }).then((r) => r.json())
  const flowReq = receivedUpstream.find((x) => x.endpoint === 'music' && x.body?.model === 'flowmusic')
  check(
    'POST /api/music (Flow Music) 透传 version/bpm/seed/length=280 且落盘保存 clip_id',
    flowRes.ok === true &&
      flowRes.clipId === 'flow-clip-uuid-977' &&
      flowRes.asset?.clipId === 'flow-clip-uuid-977' &&
      flowReq?.body?.version === 'lyria-4' &&
      flowReq?.body?.bpm === '124' &&
      flowReq?.body?.seed === 99 &&
      flowReq?.body?.length === 280,
    `clipId=${flowRes.clipId}, url=${flowRes.audioUrl}`,
  )
  const w1 = getWalletSummary(reg.userId)
  check('Flow Music 精确扣费 0.72 积分', w0.balance_micro - w1.balance_micro === 720_000, `diff=${w0.balance_micro - w1.balance_micro}`)

  // (2) Suno V6.1 带词主题曲（双轨入库）
  const sunoRes = await fetch(`${appBase}/api/music`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: cookie },
    body: JSON.stringify({
      projectId: projName,
      engine: 'suno',
      version: 'v6.1',
      instrumental: false,
      title: '霓虹心跳',
      style: 'cyberpunk synthpop',
      lyrics: '[Verse]\n雨夜\n[Chorus]\n心跳',
    }),
  }).then((r) => r.json())
  const w2 = getWalletSummary(reg.userId)
  check(
    'POST /api/music (Suno V6.1 带词模式) 双轨自动入库并按 music 档扣费 0.60 积分',
    sunoRes.ok === true &&
      sunoRes.category === 'song' &&
      Array.isArray(sunoRes.assets) &&
      sunoRes.assets.length === 2 &&
      sunoRes.assets[0].clipId === 'suno-clip-a1' &&
      w1.balance_micro - w2.balance_micro === 600_000,
    `tracks=${sunoRes.assets?.length}, diff=${w1.balance_micro - w2.balance_micro}`,
  )

  // (3) Suno sounds（环境音 loop + 动作 SFX one-shot）
  const ambRes = await fetch(`${appBase}/api/sfx`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: cookie },
    body: JSON.stringify({
      projectId: projName,
      category: 'ambience',
      loopHint: true,
      prompt: '雨夜霓虹街道',
      duration: 15,
    }),
  }).then((r) => r.json())
  const actRes = await fetch(`${appBase}/api/sfx`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: cookie },
    body: JSON.stringify({
      projectId: projName,
      category: 'sfx',
      prompt: '金属拔刀出鞘',
      duration: 5,
    }),
  }).then((r) => r.json())
  const w3 = getWalletSummary(reg.userId)
  check(
    'POST /api/sfx 环境音/动作音效均入库且按 sounds 档扣费（2×0.1152 = 0.2304 积分）',
    ambRes.ok === true &&
      ambRes.category === 'ambience' &&
      ambRes.asset?.loopHint === true &&
      actRes.ok === true &&
      actRes.category === 'sfx' &&
      w2.balance_micro - w3.balance_micro === 230_400,
    `diff=${w2.balance_micro - w3.balance_micro}`,
  )

  // (4) AI 歌词生成
  const lyrRes = await fetch(`${appBase}/api/music/lyrics`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: cookie },
    body: JSON.stringify({ projectId: projName, prompt: '赛博少女雨夜寻表' }),
  }).then((r) => r.json())
  const w4 = getWalletSummary(reg.userId)
  check(
    'POST /api/music/lyrics 返回结构化歌词并按 lyrics 档扣费 0.096 积分',
    lyrRes.ok === true &&
      lyrRes.title === '赛博雨夜怀表' &&
      lyrRes.lyrics.includes('[Chorus]') &&
      w3.balance_micro - w4.balance_micro === 96_000,
    `title=${lyrRes.title}, diff=${w3.balance_micro - w4.balance_micro}`,
  )

  // (5) 上游失败自动全额冲正（余额不变、冻结清零）
  failNextTask = true
  const failRes = await fetch(`${appBase}/api/music`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: cookie },
    body: JSON.stringify({
      projectId: projName,
      engine: 'suno',
      sound_prompt: 'will fail upstream',
    }),
  }).then((r) => r.json())
  const w5 = getWalletSummary(reg.userId)
  check(
    '上游失败自动全额退还积分（refunded=true, 余额不变, hold=0）',
    failRes.ok === false &&
      failRes.refunded === true &&
      w5.balance_micro === w4.balance_micro &&
      w5.hold_micro === 0,
    `balance=${w5.balance_micro}, hold=${w5.hold_micro}`,
  )

  // (6) 项目音轨库查询、分类筛选、设为分集 BGM、挂载/解绑分镜卡、删除
  const listAll = await fetch(`${appBase}/api/projects/${encodeURIComponent(projName)}/audio-assets`).then((r) => r.json())
  const listSfx = await fetch(`${appBase}/api/projects/${encodeURIComponent(projName)}/audio-assets?category=sfx`).then((r) => r.json())
  check(
    'GET /api/projects/:id/audio-assets 返回全量 5 条与分类筛选计数准确',
    listAll.ok === true &&
      listAll.assets.length === 5 &&
      listAll.counts.bgm === 1 &&
      listAll.counts.song === 2 &&
      listAll.counts.ambience === 1 &&
      listAll.counts.sfx === 1 &&
      listSfx.assets.length === 1,
    JSON.stringify(listAll.counts),
  )

  const bgmAssetId = flowRes.asset.id
  const sfxAssetId = actRes.asset.id
  const setBgm = await fetch(
    `${appBase}/api/projects/${encodeURIComponent(projName)}/audio-assets/${encodeURIComponent(bgmAssetId)}/bind`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'set-episode-bgm', episodeNo: 1, volume: 0.3 }),
    },
  ).then((r) => r.json())
  check(
    '设为第 1 集 BGM 持久化成功且默认音量 30%',
    setBgm.ok === true &&
      setBgm.episodeBgmMap?.['1']?.assetId === bgmAssetId &&
      setBgm.episodeBgmMap?.['1']?.volume === 0.3,
  )

  const attachShot = await fetch(
    `${appBase}/api/projects/${encodeURIComponent(projName)}/audio-assets/${encodeURIComponent(sfxAssetId)}/bind`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'attach-shot', shotId: 'E01-S02', shotNo: 'S02', volume: 0.7 }),
    },
  ).then((r) => r.json())
  const projAfterAttach = readProject(tmpProjRoot, projName)
  const shot2 = projAfterAttach?.shots?.find((s) => s.id === 'E01-S02')
  check(
    '动作音效挂载到指定分镜 S02 并同步写入 shots.extra.sfx_tracks',
    attachShot.ok === true &&
      attachShot.asset?.boundShots?.some((b) => b.shotId === 'E01-S02') &&
      Array.isArray(shot2?.sfx_tracks) &&
      shot2.sfx_tracks.some((t) => t.assetId === sfxAssetId && t.volume === 0.7),
  )

  const delRes = await fetch(
    `${appBase}/api/projects/${encodeURIComponent(projName)}/audio-assets/${encodeURIComponent(sfxAssetId)}`,
    { method: 'DELETE' },
  ).then((r) => r.json())
  const projAfterDel = readProject(tmpProjRoot, projName)
  const shot2AfterDel = projAfterDel?.shots?.find((s) => s.id === 'E01-S02')
  check(
    'DELETE 音轨同步清理分镜 sfx_tracks 引用',
    delRes.ok === true &&
      delRes.assets.length === 4 &&
      (!shot2AfterDel?.sfx_tracks || shot2AfterDel.sfx_tracks.length === 0),
  )
} finally {
  appServer.close()
  mockUpstream.close()
  fs.rmSync(tmpState, { recursive: true, force: true })
  fs.rmSync(tmpProjRoot, { recursive: true, force: true })
  fs.rmSync(tmpMediaRoot, { recursive: true, force: true })
}

console.log(`\n汇总：通过 ${passed} 项，失败 ${failed} 项`)
process.exit(failed ? 1 : 0)
