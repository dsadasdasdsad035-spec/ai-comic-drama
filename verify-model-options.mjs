/**
 * 轨道 1 后端回归脚本：
 * 1. server/model-meta.mjs 纯函数单元测试（providerLabel/providerKind/caps/isAvailable/stripDerivedModelMeta）
 * 2. GET /api/settings（含普通会员脱敏只读返回）与 GET /api/models 标准化模型元数据 & 零明文密钥校验
 * 3. GET /api/bots/options 返回 models[] 标准化元数据与向下兼容字段校验
 * 4. 4 类核心功能接口显式 modelKey / model 覆盖与默认回落校验（全本地 mock 上游，零外部费用）：
 *    - VLM 视觉理解：/api/vision、/api/video-vision、/api/video/analyze、/api/prompt-cases/vlm-proxy
 *    - 剧本导入与画布 Agent：/api/text、openai-gateway
 *    - 时间轴配音：/api/voice-timeline（顶层 modelKey / voiceKey + 单句 cues[]/lines[].modelKey + 计费守卫一致性）
 *
 * 跑法：node verify-model-options.mjs
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-model-options-'))
const tmpProjects = path.join(tmpRoot, 'projects')
const tmpMedia = path.join(tmpRoot, 'media')
const tmpState = path.join(tmpRoot, 'state')
fs.mkdirSync(tmpProjects, { recursive: true })
fs.mkdirSync(tmpMedia, { recursive: true })
fs.mkdirSync(tmpState, { recursive: true })

process.env.SB_PROJECTS_DIR = tmpProjects
process.env.SB_MEDIA_ROOT = tmpMedia
process.env.SB_STATE_ROOT = tmpState
process.env.SB_IGNORE_DOTENV = '1'
process.env.SB_STUDIO_INTERNAL_TOKEN = 'test-internal-vlm-token-9988'
// 清除可能干扰测试断言的环境 Key（保留测试显式注入）
const SAVED_ENV = {}
for (const k of [
  'ARK_API_KEY',
  'VOLC_ARK_API_KEY',
  'ARK_AGENT_PLAN_API_KEY',
  'ARK_PLAN_API_KEY',
  'VOLC_API_KEY',
  'APIMART_API_KEY',
  'APIB_API_KEY',
  'OPENAI_API_KEY',
  'DEEPSEEK_API_KEY',
  'MINIMAX_API_KEY',
  'ELEVENLABS_API_KEY',
  'VOLC_TTS_API_KEY',
  'VOLC_TTS_TOKEN',
  'VOLC_TTS_ACCESS_TOKEN',
  'SB_BILLING_BASE',
  'BILLING_ADMIN_EMAIL',
  'SB_IGNORE_DOTENV',
  'SB_MODEL_CATALOG_CACHE_PATH',
]) {
  SAVED_ENV[k] = process.env[k]
  if (k !== 'SB_IGNORE_DOTENV') delete process.env[k]
}
const ADMIN_EMAIL = 'admin-pricing@example.com'
process.env.BILLING_ADMIN_EMAIL = ADMIN_EMAIL

const {
  buildStandardModelMeta,
  normalizeStandardModelCaps,
  resolveModelPricing,
  resolveProviderKind,
  resolveProviderLabel,
  stripDerivedModelMeta,
} = await import('./server/model-meta.mjs')
const {
  createProviderCatalogCache,
  mapProviderCatalogEntry,
  mergePersistedAndCatalogModels,
} = await import('./server/provider-catalog-cache.mjs')
const { normalizeTimedCues } = await import('./server/voice-timeline.mjs')
const { resolveModelId } = await import('./server/openai-gateway.mjs')
const { createAppHandler } = await import('./server-build/app.mjs')
const { dbPath, getSetting, setSetting } = await import('./server/db.mjs')

let passed = 0
function pass(label) {
  passed += 1
  console.log(`  [PASS] ${label}`)
}

// ---------------------------------------------------------------- 1. 纯函数断言
console.log('=== verify-model-options.mjs 开始验收 ===')

{
  assert.equal(resolveProviderLabel({ id: 'p1', name: '自定义名称', label: '旧标签', kind: 'apimart' }), '自定义名称')
  assert.equal(resolveProviderLabel({ id: 'p1', label: 'APIMart（APIB）', kind: 'apimart' }), 'APIMart（APIB）')
  assert.equal(resolveProviderLabel({ id: 'p1', kind: 'apimart' }), 'APIMart (apib.ai)')
  assert.equal(resolveProviderLabel({ id: 'p2', kind: 'ark' }), '火山方舟')
  assert.equal(resolveProviderLabel({ id: 'p3', kind: 'minimax' }), 'MiniMax')
  assert.equal(resolveProviderLabel({ id: 'p4', kind: 'openai' }), 'OpenAI 兼容')
  assert.equal(resolveProviderLabel({ id: 'p5', kind: 'elevenlabs' }), 'ElevenLabs')
  assert.equal(resolveProviderLabel({ id: 'p6', kind: 'volc-tts' }), '火山语音')
  assert.equal(resolveProviderKind(undefined, 'deepseek'), 'openai')
  assert.equal(resolveProviderKind(undefined, 'apimart'), 'apimart')

  assert.deepEqual(normalizeStandardModelCaps({ cap: 'audio', model: 'speech-2.8-hd' }), ['audio', 'voice'])
  assert.deepEqual(
    normalizeStandardModelCaps({ cap: 'audio', caps: ['audio'], model: 'flowmusic', features: { music: true } }),
    ['audio', 'music'],
  )
  assert.deepEqual(
    normalizeStandardModelCaps({
      cap: 'text',
      caps: ['text', 'textPro'],
      features: { vision: true, videoInput: true },
    }),
    ['text', 'textPro', 'vision', 'videoVision'],
  )

  const enabledMeta = buildStandardModelMeta(
    { key: 'm1', cap: 'text', provider: 'p1', model: 'gpt-5' },
    { id: 'p1', kind: 'openai', label: 'OpenAI 兼容', enabled: true },
    { isRunnable: true, hasCredential: true },
  )
  assert.equal(enabledMeta.isAvailable, true)
  const disabledMeta = buildStandardModelMeta(
    { key: 'm1', cap: 'text', provider: 'p1', model: 'gpt-5' },
    { id: 'p1', kind: 'openai', label: 'OpenAI 兼容', enabled: false },
    { isRunnable: true, hasCredential: true },
  )
  assert.equal(disabledMeta.isAvailable, false)
  const catalogOnlyMeta = buildStandardModelMeta(
    { key: 'm2', cap: 'text', provider: 'p1', model: 'gpt-5', runtime: 'catalog-only' },
    { id: 'p1', kind: 'openai', label: 'OpenAI 兼容' },
    { hasCredential: true },
  )
  assert.equal(catalogOnlyMeta.isAvailable, false)

  const stripped = stripDerivedModelMeta({
    key: 'tts-1',
    label: 'TTS',
    cap: 'audio',
    caps: ['audio', 'voice'],
    provider: 'minimax',
    model: 'speech-2.8-hd',
    providerId: 'minimax',
    providerLabel: 'MiniMax',
    providerKind: 'minimax',
    isAvailable: true,
    pricing: { label: '0.06 积分/千字', unitPriceCredits: 0.06, unit: '千字', billingMode: 'platform', providerKind: 'minimax' },
    pricingByCap: {
      voice: { label: '0.06 积分/千字', unitPriceCredits: 0.06, unit: '千字', billingMode: 'platform', providerKind: 'minimax' },
    },
  })
  assert.equal('providerId' in stripped, false)
  assert.equal('providerLabel' in stripped, false)
  assert.equal('providerKind' in stripped, false)
  assert.equal('isAvailable' in stripped, false)
  assert.equal('pricing' in stripped, false)
  assert.equal('pricingByCap' in stripped, false)
  assert.deepEqual(stripped.caps, ['audio'])

  // pricing / pricingByCap 纯函数费率断言（含种子兜底、BYOK、音乐/视频/语音单位）
  const seedanceMeta = buildStandardModelMeta(
    { key: 'vid-25', cap: 'video', caps: ['video'], provider: 'apimart', model: 'seedance-2.5' },
    { id: 'apimart', kind: 'apimart', apiKey: '' },
    { isRunnable: true, hasCredential: true },
  )
  assert.equal(seedanceMeta.pricing?.billingMode, 'platform')
  assert.equal(seedanceMeta.pricing?.unit, '秒')
  assert.equal(seedanceMeta.pricing?.unitPriceCredits, 4.056)
  assert.equal(seedanceMeta.pricing?.label, '4.06 积分/秒')
  assert.equal(seedanceMeta.pricingByCap?.video?.label, '4.06 积分/秒')

  const ttsMeta = buildStandardModelMeta(
    { key: 'tts-gpt', cap: 'audio', provider: 'apimart', model: 'gpt-4o-mini-tts' },
    { id: 'apimart', kind: 'apimart', apiKey: '' },
    { isRunnable: true, hasCredential: true },
  )
  assert.equal(ttsMeta.pricing?.label, '0.06 积分/千字')
  assert.equal(ttsMeta.pricingByCap?.voice?.label, '0.06 积分/千字')
  assert.equal(ttsMeta.pricingByCap?.audio?.label, '0.06 积分/千字')

  const musicMeta = buildStandardModelMeta(
    { key: 'music-1', cap: 'audio', caps: ['audio'], provider: 'apimart', model: 'flowmusic', features: { music: true } },
    { id: 'apimart', kind: 'apimart', apiKey: '' },
    { isRunnable: true, hasCredential: true },
  )
  assert.equal(musicMeta.pricing?.unit, '首')
  assert.equal(musicMeta.pricing?.label, '0.24 积分/首')
  assert.equal(musicMeta.pricingByCap?.music?.label, '0.24 积分/首')

  const byokMeta = buildStandardModelMeta(
    { key: 'txt-byok', cap: 'text', caps: ['text'], provider: 'openai', model: 'nano-banana-2-lite' },
    { id: 'openai', kind: 'openai', apiKey: 'sk-user-byok' },
    { isRunnable: true, hasCredential: true },
  )
  assert.equal(byokMeta.pricing?.billingMode, 'byok')
  assert.match(byokMeta.pricing?.label || '', /^BYOK/)
  assert.equal(byokMeta.pricing?.unitPriceCredits, 0.0144)

  const multiPure = resolveModelPricing(
    { key: 'mm-1', cap: 'text', caps: ['text', 'vision', 'image'], provider: 'apimart', model: 'gpt-5.1' },
    { id: 'apimart', kind: 'apimart', apiKey: '' },
  )
  assert.ok(multiPure && multiPure.pricingByCap.text && multiPure.pricingByCap.vision && multiPure.pricingByCap.image)
  assert.equal(multiPure.pricingByCap.text.unit, '1K tok')
  assert.equal(multiPure.pricingByCap.image.unit, '张')
  assert.notEqual(multiPure.pricingByCap.text.label, multiPure.pricingByCap.image.label)

  // voice-timeline normalizeTimedCues 保留单句 modelKey / voiceKey / model
  const cuesNorm = normalizeTimedCues([
    { startMs: 0, endMs: 1000, text: '第一句', modelKey: 'tts-a' },
    { startMs: 1000, endMs: 2000, text: '第二句', voiceKey: 'tts-b' },
    { startMs: 2000, endMs: 3000, text: '第三句', model: 'tts-c' },
  ])
  assert.equal(cuesNorm.ok, true)
  assert.equal(cuesNorm.cues[0].modelKey, 'tts-a')
  assert.equal(cuesNorm.cues[1].modelKey, 'tts-b')
  assert.equal(cuesNorm.cues[2].modelKey, 'tts-c')

  // openai-gateway resolveModelId
  const gwModels = [
    { id: 'sb/txt-default', key: 'txt-default', label: 'Default Text' },
    { id: 'sb/txt-alt', key: 'txt-alt', label: 'Alt Text' },
  ]
  assert.equal(resolveModelId('sb/txt-alt', gwModels).modelKey, 'txt-alt')
  assert.equal(resolveModelId('txt-alt', gwModels).modelKey, 'txt-alt')
  assert.equal(resolveModelId('pro', gwModels).tier, 'pro')
  pass('纯函数单元测试（model-meta / voice-timeline / openai-gateway）通过')
}

// ---------------------------------------------------------------- 2. 本地 mock 上游（Chat / VLM / MiniMax TTS）
const recordedUpstreamCalls = []
// 生成 1.5KB 合法静音 MP3（MPEG1 Layer3 帧重复），让 MiniMax TTS 分支与 ffmpeg 顺利合成
const FAKE_MP3_FRAME = Buffer.from('fffb9064' + '00'.repeat(413), 'hex')
const FAKE_MP3_BUF = Buffer.concat(Array.from({ length: 6 }, () => FAKE_MP3_FRAME))
const FAKE_MP3_HEX = FAKE_MP3_BUF.toString('hex')

const mockUpstream = http.createServer(async (req, res) => {
  const chunks = []
  for await (const c of req) chunks.push(c)
  const raw = Buffer.concat(chunks).toString('utf8')
  let json = {}
  try {
    json = JSON.parse(raw || '{}')
  } catch {
    json = {}
  }
  recordedUpstreamCalls.push({
    url: req.url,
    auth: req.headers.authorization || '',
    model: json.model || '',
    body: json,
  })
  res.setHeader('Content-Type', 'application/json; charset=utf-8')
  if (req.url?.endsWith('/t2a_v2')) {
    res.end(
      JSON.stringify({
        base_resp: { status_code: 0, status_msg: 'success' },
        data: { audio: FAKE_MP3_HEX },
      }),
    )
    return
  }
  if (req.url?.endsWith('/chat/completions')) {
    const isSculta = Array.isArray(json.messages) && json.messages.some((m) => String(m?.content || '').includes('Sculta'))
    const content = isSculta
      ? `模型：${json.model}\n\`\`\`sculta\nbox1 = box(1, 1, 1)\n\`\`\``
      : `ECHO:${json.model}`
    res.end(
      JSON.stringify({
        id: 'mock-cmpl-1',
        object: 'chat.completion',
        model: json.model || 'unknown',
        choices: [
          {
            index: 0,
            message: { role: 'assistant', content },
            finish_reason: 'stop',
          },
        ],
        usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
      }),
    )
    return
  }
  res.statusCode = 404
  res.end(JSON.stringify({ error: 'not found' }))
})
await new Promise((resolve) => mockUpstream.listen(0, '127.0.0.1', resolve))
const mockPort = mockUpstream.address().port
const mockBase = `http://127.0.0.1:${mockPort}/v1`

// ---------------------------------------------------------------- 3. 启动本地应用处理器并写入测试设置
const SECRET_PRIMARY = 'sk-secret-primary-do-not-leak-987654'
const SECRET_SECONDARY = 'sk-secret-secondary-do-not-leak-123456'
const SECRET_MINIMAX_A = 'sk-minimax-secret-a-never-expose'
const SECRET_MINIMAX_B = 'sk-minimax-secret-b-never-expose'
const SECRET_TOP_LEVEL = 'sk-top-level-secret-never-expose'

dbPath(tmpProjects)
setSetting('app', {
  presetsVersion: 99,
  apiKey: SECRET_TOP_LEVEL,
  rules: {},
  providers: [
    {
      id: 'openai-primary',
      name: '主 OpenAI 渠道',
      label: 'OpenAI 兼容（旧）',
      kind: 'openai',
      baseUrl: mockBase,
      apiKey: SECRET_PRIMARY,
      caps: ['text', 'image'],
    },
    {
      id: 'openai-alt',
      label: '',
      kind: 'openai',
      baseUrl: mockBase,
      apiKey: SECRET_SECONDARY,
      caps: ['text', 'image'],
    },
    {
      id: 'ark-disabled',
      label: '已禁用方舟',
      kind: 'ark',
      baseUrl: mockBase,
      apiKey: 'sk-disabled-provider-secret',
      enabled: false,
      caps: ['text', 'image', 'video'],
    },
    {
      id: 'eleven-nokey',
      label: '',
      kind: 'elevenlabs',
      baseUrl: mockBase,
      apiKey: '',
      caps: ['audio'],
    },
    {
      id: 'minimax-a',
      label: 'MiniMax A',
      kind: 'minimax',
      baseUrl: mockBase,
      apiKey: SECRET_MINIMAX_A,
      caps: ['text', 'audio'],
    },
    {
      id: 'minimax-b',
      label: 'MiniMax B',
      kind: 'minimax',
      baseUrl: mockBase,
      apiKey: SECRET_MINIMAX_B,
      caps: ['audio'],
    },
    {
      id: 'apimart-hosted',
      label: '',
      kind: 'apimart',
      baseUrl: mockBase,
      apiKey: '',
      caps: ['text', 'image', 'video', 'audio'],
    },
    {
      id: 'ark-hosted',
      label: '火山方舟托管',
      kind: 'ark',
      baseUrl: mockBase,
      apiKey: '',
      caps: ['text', 'image', 'video'],
    },
  ],
  models: [
    { key: 'txt-default', label: '默认文本', cap: 'text', caps: ['text'], provider: 'openai-primary', model: 'mock-text-default' },
    { key: 'txt-pro', label: '高质量文本', cap: 'textPro', caps: ['textPro'], provider: 'openai-alt', model: 'mock-text-pro' },
    { key: 'txt-alt', label: '备用文本', cap: 'text', caps: ['text'], provider: 'openai-alt', model: 'mock-text-alt' },
    { key: 'txt-disabled', label: '禁用渠道文本', cap: 'text', caps: ['text'], provider: 'ark-disabled', model: 'mock-disabled' },
    {
      key: 'txt-catalog-only',
      label: '未接入文本',
      cap: 'text',
      caps: ['text'],
      provider: 'openai-primary',
      model: 'mock-catalog-only',
      runtime: 'catalog-only',
    },
    { key: 'gpt51-apimart', label: 'GPT-5.1 (APIMart)', cap: 'text', caps: ['text', 'vision', 'image'], provider: 'apimart-hosted', model: 'gpt-5.1' },
    { key: 'gpt51-ark', label: 'GPT-5.1 (方舟)', cap: 'text', caps: ['text', 'vision', 'image'], provider: 'ark-hosted', model: 'gpt-5.1' },
    { key: 'vis-default', label: '默认视觉', cap: 'vision', caps: ['vision'], provider: 'openai-primary', model: 'mock-vision-default' },
    { key: 'vis-alt', label: '备用视觉', cap: 'vision', caps: ['vision'], provider: 'openai-alt', model: 'mock-vision-alt' },
    { key: 'vvis-default', label: '默认视频理解', cap: 'videoVision', caps: ['videoVision'], provider: 'openai-primary', model: 'mock-vvis-default' },
    { key: 'vvis-alt', label: '备用视频理解', cap: 'videoVision', caps: ['videoVision'], provider: 'openai-alt', model: 'mock-vvis-alt' },
    { key: 'img-1', label: '生图模型', cap: 'image', caps: ['image', 'view'], provider: 'openai-primary', model: 'mock-image-1' },
    { key: 'vid-1', label: '视频模型', cap: 'video', caps: ['video'], provider: 'ark-disabled', model: 'mock-video-1' },
    { key: 'tts-a', label: '配音 A', cap: 'audio', provider: 'minimax-a', model: 'speech-mock-a' },
    { key: 'tts-b', label: '配音 B', cap: 'audio', provider: 'minimax-b', model: 'speech-mock-b' },
    { key: 'tts-nokey', label: '无 Key 配音', cap: 'audio', provider: 'eleven-nokey', model: 'eleven-mock' },
    { key: 'tts-apimart-hosted', label: '平台托管配音', cap: 'audio', provider: 'apimart-hosted', model: 'gpt-4o-mini-tts' },
  ],
  defaults: {
    text: 'txt-default',
    textPro: 'txt-pro',
    vision: 'vis-default',
    videoVision: 'vvis-default',
    image: 'img-1',
    view: 'img-1',
    video: 'vid-1',
    audio: 'tts-a',
  },
})

const app = createAppHandler({ root: process.cwd() })
const server = http.createServer(app)
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
const appPort = server.address().port
const base = `http://127.0.0.1:${appPort}`

async function reqJson(method, urlPath, body, headers = {}) {
  const res = await fetch(`${base}${urlPath}`, {
    method,
    headers: {
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...headers,
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  })
  const text = await res.text()
  let data = {}
  try {
    data = JSON.parse(text)
  } catch {
    data = { raw: text }
  }
  return { status: res.status, text, data, headers: res.headers }
}

const ALL_SECRETS = [
  SECRET_PRIMARY,
  SECRET_SECONDARY,
  SECRET_MINIMAX_A,
  SECRET_MINIMAX_B,
  SECRET_TOP_LEVEL,
  'sk-disabled-provider-secret',
]

try {
  // ---------------------------------------------------------------- 4. GET /api/settings & GET /api/models 元数据与脱敏校验
  const settingsRes = await reqJson('GET', '/api/settings')
  assert.equal(settingsRes.status, 200)
  assert.equal(settingsRes.data.ok, true)
  assert.equal(settingsRes.data.redacted, true)
  for (const secret of ALL_SECRETS) {
    assert.equal(settingsRes.text.includes(secret), false, `GET /api/settings 绝不可泄露明文密钥: ${secret}`)
  }
  const sModels = settingsRes.data.settings.models
  assert.ok(Array.isArray(sModels) && sModels.length >= 15)
  const seenCaps = new Set()
  for (const m of sModels) {
    assert.ok(typeof m.providerId === 'string' && m.providerId.length > 0, `缺少 providerId: ${m.key}`)
    assert.ok(typeof m.providerLabel === 'string' && m.providerLabel.length > 0, `缺少 providerLabel: ${m.key}`)
    assert.ok(typeof m.providerKind === 'string' && m.providerKind.length > 0, `缺少 providerKind: ${m.key}`)
    assert.ok(Array.isArray(m.caps) && m.caps.length > 0, `缺少 caps: ${m.key}`)
    assert.equal(typeof m.isAvailable, 'boolean', `缺少 isAvailable: ${m.key}`)
    assert.ok(m.pricing && typeof m.pricing.label === 'string' && m.pricing.label.length > 0, `缺少 pricing.label: ${m.key}`)
    assert.equal(typeof m.pricing.unitPriceCredits, 'number', `缺少 pricing.unitPriceCredits: ${m.key}`)
    assert.ok(typeof m.pricing.unit === 'string' && m.pricing.unit.length > 0, `缺少 pricing.unit: ${m.key}`)
    assert.ok(typeof m.pricing.billingMode === 'string' && m.pricing.billingMode.length > 0, `缺少 pricing.billingMode: ${m.key}`)
    assert.ok(m.pricingByCap && typeof m.pricingByCap === 'object', `缺少 pricingByCap: ${m.key}`)
    for (const c of m.caps) {
      seenCaps.add(c)
      assert.ok(m.pricingByCap[c] && typeof m.pricingByCap[c].label === 'string', `缺少 pricingByCap[${c}]: ${m.key}`)
    }
  }
  for (const requiredCap of ['text', 'textPro', 'image', 'view', 'video', 'voice', 'vision', 'videoVision']) {
    assert.ok(seenCaps.has(requiredCap), `settings.models caps 应覆盖标准能力: ${requiredCap}`)
  }
  const byKey = new Map(sModels.map((m) => [m.key, m]))
  assert.equal(byKey.get('txt-default').providerId, 'openai-primary')
  assert.equal(byKey.get('txt-default').providerLabel, '主 OpenAI 渠道', '应优先取 provider.name')
  assert.equal(byKey.get('txt-default').providerKind, 'openai')
  assert.equal(byKey.get('txt-default').isAvailable, true)
  assert.equal(byKey.get('txt-alt').providerLabel, 'OpenAI 兼容', 'label 缺失时按 kind 映射友好中文名')
  assert.equal(byKey.get('txt-alt').isAvailable, true)
  assert.equal(byKey.get('txt-disabled').isAvailable, false, '禁用渠道的模型 isAvailable 必须为 false')
  assert.equal(byKey.get('txt-catalog-only').isAvailable, false, 'catalog-only 模型 isAvailable 必须为 false')
  assert.equal(byKey.get('tts-nokey').providerLabel, 'ElevenLabs')
  assert.equal(byKey.get('tts-nokey').isAvailable, false, '无凭据渠道的模型 isAvailable 必须为 false')
  assert.ok(byKey.get('tts-a').caps.includes('voice') && byKey.get('tts-a').caps.includes('audio'))
  assert.equal(byKey.get('tts-a').isAvailable, true)
  assert.equal(byKey.get('tts-apimart-hosted').providerLabel, 'APIMart (apib.ai)')

  // 注入服务端托管 Key 后，原本无 Key 的渠道 isAvailable 应自动变为 true 且依然零明文泄露
  process.env.ELEVENLABS_API_KEY = 'sk-platform-hosted-eleven-secret-xyz'
  process.env.APIMART_API_KEY = 'sk-platform-hosted-apimart-secret-xyz'
  const settingsWithHosted = await reqJson('GET', '/api/settings')
  assert.equal(settingsWithHosted.text.includes('sk-platform-hosted-eleven-secret-xyz'), false, '绝不可泄露平台托管 ElevenLabs Key')
  assert.equal(settingsWithHosted.text.includes('sk-platform-hosted-apimart-secret-xyz'), false, '绝不可泄露平台托管 APIMart Key')
  const hostedEleven = settingsWithHosted.data.settings.models.find((m) => m.key === 'tts-nokey')
  assert.equal(hostedEleven.isAvailable, true, '配置服务端托管 Key 后原本无 Key 渠道的 isAvailable 应变为 true')
  const hostedModel = settingsWithHosted.data.settings.models.find((m) => m.key === 'tts-apimart-hosted')
  assert.equal(hostedModel.isAvailable, true, '配置服务端托管 Key 后 APIMart isAvailable 应为 true')

  const modelsRes = await reqJson('GET', '/api/models')
  assert.equal(modelsRes.status, 200)
  assert.equal(modelsRes.text.includes('sk-platform-hosted-apimart-secret-xyz'), false)
  assert.ok(modelsRes.data.models.every((m) => typeof m.providerId === 'string' && Array.isArray(m.caps) && typeof m.isAvailable === 'boolean'))
  pass('GET /api/settings 与 GET /api/models 标准化元数据、可用性判定及零明文 Key 校验通过')

  // ---------------------------------------------------------------- 5. GET /api/bots/options 元数据校验
  const botOptsRes = await reqJson('GET', '/api/bots/options')
  assert.equal(botOptsRes.status, 200)
  assert.equal(botOptsRes.data.ok, true)
  for (const secret of [...ALL_SECRETS, 'sk-platform-hosted-apimart-secret-xyz']) {
    assert.equal(botOptsRes.text.includes(secret), false, `GET /api/bots/options 绝不可泄露明文密钥`)
  }
  assert.ok(Array.isArray(botOptsRes.data.models) && botOptsRes.data.models.length >= 3)
  const botModelMap = new Map(botOptsRes.data.models.map((m) => [m.id, m]))
  assert.equal(botModelMap.get('txt-default').providerId, 'openai-primary')
  assert.equal(botModelMap.get('txt-default').providerLabel, '主 OpenAI 渠道')
  assert.equal(botModelMap.get('txt-default').providerKind, 'openai')
  assert.deepEqual(botModelMap.get('txt-default').caps, ['text'])
  assert.equal(botModelMap.get('txt-default').isAvailable, true)
  assert.equal(botModelMap.get('txt-default').isDefault, true)
  assert.ok(botModelMap.get('txt-default').pricing && typeof botModelMap.get('txt-default').pricing.label === 'string')
  assert.ok(botModelMap.get('txt-default').pricingByCap?.text?.label)
  assert.equal(botModelMap.get('txt-disabled').isAvailable, false)
  pass('GET /api/bots/options models[] 标准化元数据、费率字段与向下兼容校验通过')

  // ---------------------------------------------------------------- 5b. 按渠道 4 级费率差异化、pricingByCap 多能力区分与落库剥离校验
  {
    const reg = await reqJson('POST', '/api/auth/register', { email: ADMIN_EMAIL, password: 'Password123!' })
    assert.ok(reg.status === 200 || reg.status === 201, `注册管理员账号应成功，实际: ${reg.status} ${reg.text}`)
    const login = await reqJson('POST', '/api/auth/login', { email: ADMIN_EMAIL, password: 'Password123!' })
    assert.equal(login.status, 200, `登录管理员账号应成功，实际: ${login.status} ${login.text}`)
    const setCookie = login.headers.get('set-cookie') || ''
    const cookieMatch = setCookie.match(/sb_session=[^;]+/)
    assert.ok(cookieMatch, `管理员登录应返回 sb_session cookie，实际: ${setCookie}`)
    const adminHdr = { Cookie: cookieMatch[0] }

    // 同一模型 gpt-5.1 在 apimart 与 ark 下配置不同的渠道费率，同时为 vision / image 配差异化费率
    const rApimartText = await reqJson(
      'POST',
      '/api/billing/admin/prices',
      {
        provider_kind: 'apimart',
        capability: 'text',
        model_key: 'gpt-5.1',
        metric: 'text_out',
        spec_key: 'default',
        upstream_unit_credits: 0.00001,
        markup_mode: 'rate_add',
        markup_rate: 0.2,
        note: 'verify apimart gpt-5.1 text_out',
      },
      adminHdr,
    )
    assert.equal(rApimartText.status, 201, `新增 apimart text 费率失败: ${rApimartText.text}`)

    const rArkText = await reqJson(
      'POST',
      '/api/billing/admin/prices',
      {
        provider_kind: 'ark',
        capability: 'text',
        model_key: 'gpt-5.1',
        metric: 'text_out',
        spec_key: 'default',
        upstream_unit_credits: 0.00002,
        markup_mode: 'rate_add',
        markup_rate: 0.2,
        note: 'verify ark gpt-5.1 text_out',
      },
      adminHdr,
    )
    assert.equal(rArkText.status, 201, `新增 ark text 费率失败: ${rArkText.text}`)

    const rApimartVision = await reqJson(
      'POST',
      '/api/billing/admin/prices',
      {
        provider_kind: 'apimart',
        capability: 'vision',
        model_key: 'gpt-5.1',
        metric: 'text_out',
        spec_key: 'default',
        upstream_unit_credits: 0.00003,
        markup_mode: 'rate_add',
        markup_rate: 0.2,
        note: 'verify apimart gpt-5.1 vision',
      },
      adminHdr,
    )
    assert.equal(rApimartVision.status, 201, `新增 apimart vision 费率失败: ${rApimartVision.text}`)

    const rApimartImage = await reqJson(
      'POST',
      '/api/billing/admin/prices',
      {
        provider_kind: 'apimart',
        capability: 'image',
        model_key: 'gpt-5.1',
        metric: 'image',
        spec_key: 'default',
        upstream_unit_credits: 0.2,
        markup_mode: 'rate_add',
        markup_rate: 0.2,
        note: 'verify apimart gpt-5.1 image',
      },
      adminHdr,
    )
    assert.equal(rApimartImage.status, 201, `新增 apimart image 费率失败: ${rApimartImage.text}`)

    // 校验 GET /api/settings（普通会员脱敏只读）、GET /api/models、GET /api/bots/options 三入口热生效且一致
    const memberSettings = await reqJson('GET', '/api/settings')
    assert.equal(memberSettings.status, 200)
    assert.equal(memberSettings.data.redacted, true)
    const msMap = new Map(memberSettings.data.settings.models.map((m) => [m.key, m]))
    const mApimart = msMap.get('gpt51-apimart')
    const mArk = msMap.get('gpt51-ark')
    assert.equal(mApimart.pricing.billingMode, 'platform')
    assert.equal(mApimart.pricing.providerKind, 'apimart')
    assert.equal(mApimart.pricing.unitPriceCredits, 0.012)
    assert.equal(mApimart.pricing.label, '0.012 积分/1K tok')
    assert.equal(mArk.pricing.billingMode, 'platform')
    assert.equal(mArk.pricing.providerKind, 'ark')
    assert.equal(mArk.pricing.unitPriceCredits, 0.024)
    assert.equal(mArk.pricing.label, '0.024 积分/1K tok')
    assert.notEqual(mApimart.pricing.unitPriceCredits, mArk.pricing.unitPriceCredits, '同一模型在不同 providerKind 下必须返回不同渠道费率')

    // pricingByCap 多能力精准区分（text / vision / image 各自不同单价与单位）
    assert.equal(mApimart.pricingByCap.text.label, '0.012 积分/1K tok')
    assert.equal(mApimart.pricingByCap.vision.label, '0.036 积分/1K tok')
    assert.equal(mApimart.pricingByCap.image.label, '0.24 积分/张')
    assert.equal(mApimart.pricingByCap.image.unit, '张')
    assert.equal(msMap.get('txt-default').pricing.billingMode, 'byok', '自填 apiKey 的渠道应标注 billingMode=byok')

    const modelsLive = await reqJson('GET', '/api/models')
    assert.equal(modelsLive.status, 200)
    const mlMap = new Map(modelsLive.data.models.map((m) => [m.key, m]))
    assert.equal(mlMap.get('gpt51-apimart').pricing.label, '0.012 积分/1K tok')
    assert.equal(mlMap.get('gpt51-ark').pricing.label, '0.024 积分/1K tok')
    assert.equal(mlMap.get('gpt51-apimart').pricingByCap.image.label, '0.24 积分/张')

    const botsLive = await reqJson('GET', '/api/bots/options')
    assert.equal(botsLive.status, 200)
    const blMap = new Map(botsLive.data.models.map((m) => [m.id, m]))
    assert.equal(blMap.get('gpt51-apimart').pricing.label, '0.012 积分/1K tok')
    assert.equal(blMap.get('gpt51-ark').pricing.label, '0.024 积分/1K tok')
    assert.equal(blMap.get('gpt51-apimart').pricingByCap.vision.label, '0.036 积分/1K tok')

    // 落库保存 settings（把带 pricing / pricingByCap 的 models 原样 PUT 回去），验证 SQLite 原始记录已彻底剥离派生字段
    const adminSettings = await reqJson('GET', '/api/settings', undefined, adminHdr)
    assert.equal(adminSettings.status, 200)
    assert.ok(adminSettings.data.settings.models.every((m) => m.pricing && m.pricingByCap))
    const putRes = await reqJson(
      'PUT',
      '/api/settings',
      { models: adminSettings.data.settings.models },
      adminHdr,
    )
    assert.equal(putRes.status, 200, `PUT /api/settings 保存应成功，实际: ${putRes.text}`)
    // 返回值仍实时注入 pricing / pricingByCap
    assert.ok(putRes.data.settings.models.every((m) => m.pricing && m.pricingByCap))
    // 读取 SQLite 原始持久化数据，确认 pricing / pricingByCap 等派生字段均已被剥离
    const persisted = getSetting('app')
    assert.ok(Array.isArray(persisted?.models) && persisted.models.length > 0)
    for (const pm of persisted.models) {
      assert.equal('pricing' in pm, false, `落库模型不得包含 pricing: ${pm.key}`)
      assert.equal('pricingByCap' in pm, false, `落库模型不得包含 pricingByCap: ${pm.key}`)
      assert.equal('providerId' in pm, false, `落库模型不得包含 providerId: ${pm.key}`)
      assert.equal('providerLabel' in pm, false, `落库模型不得包含 providerLabel: ${pm.key}`)
      assert.equal('providerKind' in pm, false, `落库模型不得包含 providerKind: ${pm.key}`)
      assert.equal('isAvailable' in pm, false, `落库模型不得包含 isAvailable: ${pm.key}`)
    }
  }
  pass('按渠道 4 级费率差异化、pricingByCap 多能力区分及落库自动剥离 pricing/pricingByCap 校验通过')

  // ---------------------------------------------------------------- 6. VLM 视觉理解显式 modelKey / model 覆盖
  const TINY_PNG =
    'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='

  // 6a) /api/vision: modelKey 覆盖 -> model 覆盖 -> 默认回落 -> 非法 key 报错
  {
    const r1 = await reqJson('POST', '/api/vision', { prompt: '看图', image: TINY_PNG, modelKey: 'vis-alt' })
    assert.equal(r1.status, 200)
    assert.equal(r1.data.modelKey, 'vis-alt')
    assert.equal(r1.data.model, 'mock-vision-alt')
    assert.equal(r1.data.text, 'ECHO:mock-vision-alt')

    const r2 = await reqJson('POST', '/api/vision', { prompt: '看图', image: TINY_PNG, model: 'mock-vision-alt' })
    assert.equal(r2.status, 200)
    assert.equal(r2.data.modelKey, 'vis-alt')
    assert.equal(r2.data.model, 'mock-vision-alt')

    const r3 = await reqJson('POST', '/api/vision', { prompt: '看图', image: TINY_PNG })
    assert.equal(r3.status, 200)
    assert.equal(r3.data.modelKey, 'vis-default')
    assert.equal(r3.data.model, 'mock-vision-default')

    const rBad = await reqJson('POST', '/api/vision', { prompt: '看图', image: TINY_PNG, modelKey: 'vis-missing' })
    assert.equal(rBad.status, 400)
    assert.equal(rBad.data.kind, 'model-key-not-found')
  }

  // 6b) /api/video-vision: modelKey 覆盖 -> model 覆盖 -> 默认回落 -> 非法 key 报错
  {
    const r1 = await reqJson('POST', '/api/video-vision', {
      prompt: '看视频',
      video: 'https://example.com/a.mp4',
      modelKey: 'vvis-alt',
    })
    assert.equal(r1.status, 200)
    assert.equal(r1.data.modelKey, 'vvis-alt')
    assert.equal(r1.data.model, 'mock-vvis-alt')

    const r2 = await reqJson('POST', '/api/video-vision', {
      prompt: '看视频',
      video: 'https://example.com/a.mp4',
      model: 'mock-vvis-alt',
    })
    assert.equal(r2.status, 200)
    assert.equal(r2.data.modelKey, 'vvis-alt')

    const r3 = await reqJson('POST', '/api/video-vision', {
      prompt: '看视频',
      video: 'https://example.com/a.mp4',
    })
    assert.equal(r3.status, 200)
    assert.equal(r3.data.modelKey, 'vvis-default')

    const rBad = await reqJson('POST', '/api/video-vision', {
      prompt: '看视频',
      video: 'https://example.com/a.mp4',
      modelKey: 'vvis-missing',
    })
    assert.equal(rBad.status, 400)
    assert.equal(rBad.data.kind, 'model-key-not-found')
  }

  // 6c) /api/video/analyze: 显式指定 vision / text modelKey 时不被 videoVision 默认吞掉
  {
    const rVis = await reqJson('POST', '/api/video/analyze', { prompt: '分析镜头', modelKey: 'vis-alt' })
    assert.equal(rVis.status, 200)
    assert.equal(rVis.data.modelKey, 'vis-alt')
    assert.equal(rVis.data.model, 'mock-vision-alt')

    const rTxt = await reqJson('POST', '/api/video/analyze', { prompt: '分析镜头', modelKey: 'txt-alt' })
    assert.equal(rTxt.status, 200)
    assert.equal(rTxt.data.modelKey, 'txt-alt')
    assert.equal(rTxt.data.model, 'mock-text-alt')

    const rByModel = await reqJson('POST', '/api/video/analyze', { prompt: '分析镜头', model: 'mock-vvis-alt' })
    assert.equal(rByModel.status, 200)
    assert.equal(rByModel.data.modelKey, 'vvis-alt')

    const rDefault = await reqJson('POST', '/api/video/analyze', { prompt: '分析镜头' })
    assert.equal(rDefault.status, 200)
    assert.equal(rDefault.data.modelKey, 'vvis-default')

    const rBad = await reqJson('POST', '/api/video/analyze', { prompt: '分析镜头', modelKey: 'non-existent-key' })
    assert.equal(rBad.status, 400)
    assert.equal(rBad.data.kind, 'model-key-not-found')
  }

  // 6d) /api/prompt-cases/vlm-proxy: modelKey 优先于 model，其次 model，最后默认
  {
    const authHdr = { Authorization: `Bearer ${process.env.SB_STUDIO_INTERNAL_TOKEN}` }
    const rKeyPriority = await reqJson(
      'POST',
      '/api/prompt-cases/vlm-proxy/v1/chat/completions',
      {
        modelKey: 'vis-alt',
        model: 'mock-vision-default',
        messages: [{ role: 'user', content: '复核画面' }],
      },
      authHdr,
    )
    assert.equal(rKeyPriority.status, 200)
    assert.equal(rKeyPriority.data.choices?.[0]?.message?.content, 'ECHO:mock-vision-alt', 'vlm-proxy 必须让 modelKey 优先于 model')

    const rModelOnly = await reqJson(
      'POST',
      '/api/prompt-cases/vlm-proxy',
      {
        model: 'mock-vision-alt',
        messages: [{ role: 'user', content: '复核画面' }],
      },
      authHdr,
    )
    assert.equal(rModelOnly.status, 200)
    assert.equal(rModelOnly.data.choices?.[0]?.message?.content, 'ECHO:mock-vision-alt')

    const rDefault = await reqJson(
      'POST',
      '/api/prompt-cases/vlm-proxy',
      {
        messages: [{ role: 'user', content: '复核画面' }],
      },
      authHdr,
    )
    assert.equal(rDefault.status, 200)
    assert.equal(rDefault.data.choices?.[0]?.message?.content, 'ECHO:mock-vision-default')
  }
  pass('VLM 视觉理解（/api/vision、/api/video-vision、/api/video/analyze、/api/prompt-cases/vlm-proxy）显式覆盖与默认回落通过')

  // ---------------------------------------------------------------- 7. 剧本导入与画布 Agent（/api/text）显式 modelKey / model 覆盖
  {
    const rKey = await reqJson('POST', '/api/text', { prompt: '拆解剧本', modelKey: 'txt-alt' })
    assert.equal(rKey.status, 200)
    assert.equal(rKey.data.modelKey, 'txt-alt')
    assert.equal(rKey.data.model, 'mock-text-alt')
    assert.equal(rKey.data.text, 'ECHO:mock-text-alt')

    const rModelName = await reqJson('POST', '/api/text', { prompt: '拆解剧本', model: 'mock-text-alt' })
    assert.equal(rModelName.status, 200)
    assert.equal(rModelName.data.modelKey, 'txt-alt')
    assert.equal(rModelName.data.model, 'mock-text-alt')

    const rModelKeyInModel = await reqJson('POST', '/api/text', { prompt: '拆解剧本', model: 'sb/txt-pro' })
    assert.equal(rModelKeyInModel.status, 200)
    assert.equal(rModelKeyInModel.data.modelKey, 'txt-pro')
    assert.equal(rModelKeyInModel.data.model, 'mock-text-pro')

    const rTierPro = await reqJson('POST', '/api/text', { prompt: '拆解剧本', model: 'pro' })
    assert.equal(rTierPro.status, 200)
    assert.equal(rTierPro.data.modelKey, 'txt-pro')

    const rDefault = await reqJson('POST', '/api/text', { prompt: '拆解剧本' })
    assert.equal(rDefault.status, 200)
    assert.equal(rDefault.data.modelKey, 'txt-default')

    const rBad = await reqJson('POST', '/api/text', { prompt: '拆解剧本', modelKey: 'txt-not-found' })
    assert.equal(rBad.status, 400)
    assert.equal(rBad.data.kind, 'model-key-not-found')
  }
  pass('/api/text 显式 modelKey / model / tier 覆盖与默认回落通过')

  // ---------------------------------------------------------------- 8. 时间轴配音（/api/voice-timeline）显式覆盖与计费守卫一致性
  {
    // 8a) 计费守卫一致性：顶层走 BYOK(tts-a)，单句 lines[1] 偷切平台托管(tts-apimart-hosted) -> 未登录必须被 401 拦截
    const guardRes = await reqJson('POST', '/api/voice-timeline', {
      voiceKey: 'tts-a',
      lines: [
        { startMs: 0, endMs: 1000, text: '第一句走自有 Key' },
        { startMs: 1200, endMs: 2200, text: '第二句切平台托管', modelKey: 'tts-apimart-hosted' },
      ],
    })
    assert.equal(guardRes.status, 401, '单句 lines[].modelKey 切到平台托管渠道时，未登录必须被计费守卫 401 拦截')
    assert.equal(guardRes.data.code, 'login_required')

    // 8b) 顶层 voiceKey=tts-b 与单句 lines[].modelKey=tts-a 混合覆盖，逐句实际命中对应上游模型与 Key
    const beforeCount = recordedUpstreamCalls.length
    const mixRes = await reqJson('POST', '/api/voice-timeline', {
      voiceKey: 'tts-b',
      lines: [
        { startMs: 0, endMs: 1000, text: '第一句沿用顶层 voiceKey' },
        { startMs: 1200, endMs: 2200, text: '第二句单句覆盖为 tts-a', modelKey: 'tts-a' },
      ],
    })
    assert.equal(mixRes.status, 200, `混合配音应返回 200，实际: ${mixRes.text}`)
    assert.equal(mixRes.data.ok, true)
    assert.equal(mixRes.data.modelKey, 'tts-b')
    assert.deepEqual(mixRes.data.cueModelKeys, ['tts-b', 'tts-a'])
    const ttsCalls = recordedUpstreamCalls.slice(beforeCount).filter((c) => c.url?.endsWith('/t2a_v2'))
    assert.equal(ttsCalls.length, 2, '应分别向两条台词的上游 TTS 发请求')
    assert.equal(ttsCalls[0].model, 'speech-mock-b')
    assert.equal(ttsCalls[0].auth, `Bearer ${SECRET_MINIMAX_B}`)
    assert.equal(ttsCalls[1].model, 'speech-mock-a')
    assert.equal(ttsCalls[1].auth, `Bearer ${SECRET_MINIMAX_A}`)

    // 8c) 不传顶层与单句 modelKey -> 优雅回落全局默认 defaults.audio (tts-a)
    const beforeDefault = recordedUpstreamCalls.length
    const defRes = await reqJson('POST', '/api/voice-timeline', {
      cues: [{ startMs: 0, endMs: 1000, text: '默认配音回落测试' }],
    })
    assert.equal(defRes.status, 200, `默认配音应返回 200，实际: ${defRes.text}`)
    assert.equal(defRes.data.modelKey, 'tts-a')
    assert.deepEqual(defRes.data.cueModelKeys, ['tts-a'])
    const defCalls = recordedUpstreamCalls.slice(beforeDefault).filter((c) => c.url?.endsWith('/t2a_v2'))
    assert.equal(defCalls.length, 1)
    assert.equal(defCalls[0].model, 'speech-mock-a')
  }
  pass('/api/voice-timeline 顶层 modelKey/voiceKey、单句 lines[].modelKey 覆盖与计费守卫一致性通过')

  // ---------------------------------------------------------------- 9. /api/sculta/generate 显式 modelKey 覆盖与默认回落校验
  {
    const rAlt = await reqJson('POST', '/api/sculta/generate', {
      modelKey: 'txt-alt',
      engine: 'wasm',
      messages: [{ role: 'user', content: '生成一个 1 米立方体' }],
    })
    assert.equal(rAlt.status, 200, `/api/sculta/generate 显式 modelKey 应返回 200，实际: ${rAlt.text}`)
    assert.equal(rAlt.data.ok, true)
    assert.equal(rAlt.data.modelKey, 'txt-alt')
    assert.equal(rAlt.data.model, 'mock-text-alt')
    assert.match(rAlt.data.explanation || '', /mock-text-alt/)

    const rDef = await reqJson('POST', '/api/sculta/generate', {
      engine: 'wasm',
      messages: [{ role: 'user', content: '生成一个默认模型立方体' }],
    })
    assert.equal(rDef.status, 200, `/api/sculta/generate 默认回落应返回 200，实际: ${rDef.text}`)
    assert.equal(rDef.data.ok, true)
    assert.equal(rDef.data.modelKey, 'txt-default')
    assert.equal(rDef.data.model, 'mock-text-default')

    const rBad = await reqJson('POST', '/api/sculta/generate', {
      modelKey: 'sculta-nonexistent-key',
      engine: 'wasm',
      messages: [{ role: 'user', content: '无效模型测试' }],
    })
    assert.equal(rBad.status, 400)
    assert.equal(rBad.data.kind, 'model-key-not-found')
  }
  pass('/api/sculta/generate 显式 modelKey 覆盖、默认回落与非法 key 拦截通过')

  // ---------------------------------------------------------------- 10. provider-catalog-cache 单元测试（映射、去重、内存+磁盘TTL、SWR后台刷新与失败回落）
  {
    // 10a) 多渠道条目映射
    const mappedOpenAi = mapProviderCatalogEntry(
      { id: 'gpt-4o-mini', capabilities: { vision: true } },
      { id: 'openai', kind: 'openai', caps: ['text', 'image'] },
    )
    assert.equal(mappedOpenAi.runtime, 'ready')
    assert.ok(mappedOpenAi.suggestedCaps.includes('text') && mappedOpenAi.suggestedCaps.includes('vision'))

    const mappedArkPlan = mapProviderCatalogEntry(
      { id: 'doubao-seed-2-1-pro' },
      { id: 'ark-plan', kind: 'ark-plan', caps: ['text', 'image'] },
    )
    assert.equal(mappedArkPlan.runtime, 'ready')
    assert.equal(mappedArkPlan.suggestedCaps.includes('vision'), false, 'ark-plan 不应误标 vision')

    const mappedArkVideo25 = mapProviderCatalogEntry(
      { id: 'doubao-seedance-2-5-260628' },
      { id: 'ark', kind: 'ark', caps: ['text', 'image', 'video'] },
    )
    assert.equal(mappedArkVideo25.runtime, 'ready')
    assert.equal(mappedArkVideo25.supportsVideoRef, true)
    assert.equal(mappedArkVideo25.videoRefTaskType, 'reference')

    const mappedEmbed = mapProviderCatalogEntry(
      { id: 'text-embedding-3-large' },
      { id: 'openai', kind: 'openai', caps: ['text'] },
    )
    assert.equal(mappedEmbed.runtime, 'catalog-only')

    // 10b) 合并去重：手动模型优先保留自定义 key 与 label
    const merged = mergePersistedAndCatalogModels(
      [{ key: 'my-gpt4o', label: '我定制的 GPT-4o', cap: 'text', caps: ['text'], provider: 'openai', model: 'gpt-4o', source: 'manual' }],
      [
        { key: 'catalog-openai-gpt-4o', label: 'gpt-4o', cap: 'text', caps: ['text', 'vision'], provider: 'openai', model: 'gpt-4o', source: 'catalog', runtime: 'ready', features: { vision: true } },
        { key: 'catalog-openai-o3-mini', label: 'o3-mini', cap: 'text', caps: ['text', 'textPro'], provider: 'openai', model: 'o3-mini', source: 'catalog', runtime: 'ready' },
      ],
    )
    assert.equal(merged.length, 2, '同一 (provider, model) 必须合并去重')
    assert.equal(merged[0].key, 'my-gpt4o')
    assert.equal(merged[0].label, '我定制的 GPT-4o')
    assert.equal(merged[0].features?.vision, true, '手动模型缺 features 时应补齐目录特征')
    assert.equal(merged[1].model, 'o3-mini')

    // 10c) 内存 + 磁盘持久化 + TTL 命中 + 过期后台异步刷新(SWR) + 上游失败/超时回落上次成功缓存
    const unitCacheFile = path.join(tmpState, 'unit-provider-cache.json')
    let fakeNow = 1_000_000
    let fetchCalls = 0
    let upstreamMode = 'v1'
    let releaseSlowFetch = null
    const unitProvider = {
      id: 'unit-openai',
      kind: 'openai',
      baseUrl: 'http://127.0.0.1:9999/v1',
      apiKey: 'sk-unit-cache-secret-never-on-disk',
      caps: ['text'],
    }
    const unitFetch = async () => {
      fetchCalls += 1
      if (upstreamMode === 'v1') {
        return new Response(JSON.stringify({ data: [{ id: 'model-v1-a' }, { id: 'model-v1-b' }, { id: 'text-embedding-3-small' }] }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      }
      if (upstreamMode === 'v2-slow') {
        await new Promise((resolve) => {
          releaseSlowFetch = resolve
        })
        return new Response(JSON.stringify({ data: [{ id: 'model-v2-a' }, { id: 'model-v2-b' }, { id: 'model-v2-c' }] }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      }
      return new Response(JSON.stringify({ error: { message: 'upstream down' } }), { status: 503 })
    }

    const cache1 = createProviderCatalogCache({
      getCacheFilePath: () => unitCacheFile,
      resolveApiKey: (p) => p.apiKey || '',
      fetchImpl: unitFetch,
      ttlMs: 1000,
      firstFetchWaitMs: 300,
      failureBackoffMs: 500,
      nowFn: () => fakeNow,
    })

    // 首次拉取成功并落盘（且过滤 catalog-only，零明文 Key）
    const first = await cache1.syncProviders([unitProvider])
    assert.equal(fetchCalls, 1)
    assert.deepEqual(first.map((m) => m.model), ['model-v1-a', 'model-v1-b'])
    assert.equal(fs.existsSync(unitCacheFile), true, '缓存必须落盘到磁盘文件')
    const diskRaw = fs.readFileSync(unitCacheFile, 'utf8')
    assert.equal(diskRaw.includes('sk-unit-cache-secret-never-on-disk'), false, '磁盘缓存文件绝不可包含明文 apiKey')

    // TTL 内再次读取：直接命中内存缓存，0 上游请求
    fakeNow += 500
    const hit = await cache1.syncProviders([unitProvider])
    assert.equal(fetchCalls, 1, 'TTL 命中时不应再请求上游')
    assert.deepEqual(hit.map((m) => m.model), ['model-v1-a', 'model-v1-b'])

    // TTL 过期 + 慢上游（SWR）：立即返回上次成功缓存不阻塞首屏，后台刷新完成后拿到 v2
    fakeNow += 1500
    upstreamMode = 'v2-slow'
    const t0 = Date.now()
    const stale = await cache1.syncProviders([unitProvider])
    const elapsed = Date.now() - t0
    assert.ok(elapsed < 200, `过期命中应走 SWR 立即返回不阻塞首屏，实际耗时 ${elapsed}ms`)
    assert.deepEqual(stale.map((m) => m.model), ['model-v1-a', 'model-v1-b'])
    assert.equal(fetchCalls, 2, '应在后台发起一次异步刷新')
    releaseSlowFetch()
    await new Promise((r) => setTimeout(r, 30))
    const refreshed = await cache1.syncProviders([unitProvider])
    assert.deepEqual(refreshed.map((m) => m.model), ['model-v2-a', 'model-v2-b', 'model-v2-c'])

    // 上游失败时安全回落上次成功缓存（不清空、不报错）
    fakeNow += 2000
    upstreamMode = 'fail'
    const fallbackOnError = await cache1.syncProviders([unitProvider])
    await new Promise((r) => setTimeout(r, 30))
    assert.deepEqual(fallbackOnError.map((m) => m.model), ['model-v2-a', 'model-v2-b', 'model-v2-c'])
    assert.deepEqual(cache1.getCachedModelsSync([unitProvider]).map((m) => m.model), ['model-v2-a', 'model-v2-b', 'model-v2-c'])

    // 新实例冷启动：直接从磁盘恢复上次成功缓存，0 上游请求（在 TTL 内）
    const cache2 = createProviderCatalogCache({
      getCacheFilePath: () => unitCacheFile,
      resolveApiKey: (p) => p.apiKey || '',
      fetchImpl: unitFetch,
      ttlMs: 10000,
      nowFn: () => fakeNow,
    })
    const callsBeforeReload = fetchCalls
    const fromDisk = await cache2.syncProviders([unitProvider])
    assert.equal(fetchCalls, callsBeforeReload, '新实例冷启动应直接加载未过期磁盘缓存')
    assert.deepEqual(fromDisk.map((m) => m.model), ['model-v2-a', 'model-v2-b', 'model-v2-c'])
  }
  pass('provider-catalog-cache 单元测试（多渠道映射、合并去重、内存+磁盘TTL、SWR异步刷新与失败回落）通过')

  // ---------------------------------------------------------------- 11. 端到端动态全量同步验收（无 DEFAULT_MODELS、按已配 Key 拉全量、未配 Key 零假模型、保存/手动刷新即时生效）
  {
    let apimartCatalogCalls = 0
    let openaiCatalogCalls = 0
    let arkCatalogCalls = 0
    let minimaxCatalogCalls = 0
    let openaiIncludeExtra = false

    const catalogMock = http.createServer(async (req, res) => {
      const reqUrl = new URL(req.url || '/', 'http://127.0.0.1')
      const chunks = []
      for await (const c of req) chunks.push(c)
      const rawBody = Buffer.concat(chunks).toString('utf8')
      res.setHeader('Content-Type', 'application/json; charset=utf-8')

      if (req.method === 'GET' && reqUrl.pathname === '/apimart/v1/models') {
        apimartCatalogCalls += 1
        res.end(
          JSON.stringify({
            data: [
              { id: 'gpt-5.2', category: 'chat', capability_tags: ['Text', 'Vision'] },
              { id: 'claude-sonnet-4-6', category: 'chat', capability_tags: ['Text'] },
              { id: 'seedream-5-0-pro', category: 'image', capability_tags: ['Text to Image', 'Image to Image'] },
              { id: 'seedance-2.5', category: 'video', capability_tags: ['Text to Video'] },
              { id: 'gpt-4o-mini-tts', category: 'audio', capability_tags: ['Audio'] },
              { id: 'flowmusic', category: 'audio', capability_tags: ['Music'] },
              { id: 'text-embedding-3-large', category: 'chat', capability_tags: ['Embedding'] },
              { id: 'whisper-1', category: 'audio', capability_tags: ['ASR'] },
            ],
          }),
        )
        return
      }
      if (req.method === 'GET' && reqUrl.pathname === '/openai/v1/models') {
        openaiCatalogCalls += 1
        const items = [
          { id: 'gpt-4o-custom', capabilities: { vision: true } },
          { id: 'o3-mini' },
          { id: 'text-embedding-ada-002' },
        ]
        if (openaiIncludeExtra) items.push({ id: 'gpt-5.3-new', capabilities: { vision: true } })
        res.end(JSON.stringify({ data: items }))
        return
      }
      if (req.method === 'GET' && reqUrl.pathname === '/ark/v3/models') {
        arkCatalogCalls += 1
        res.end(
          JSON.stringify({
            data: [
              { id: 'doubao-seed-2-1-pro' },
              { id: 'doubao-seedance-2-5-260628' },
            ],
          }),
        )
        return
      }
      if (req.method === 'GET' && reqUrl.pathname === '/minimax/v1/models') {
        minimaxCatalogCalls += 1
        res.end(
          JSON.stringify({
            data: [
              { id: 'MiniMax-M3' },
              { id: 'speech-2.8-hd' },
            ],
          }),
        )
        return
      }
      if (req.method === 'POST' && reqUrl.pathname.endsWith('/chat/completions')) {
        const j = JSON.parse(rawBody || '{}')
        res.end(
          JSON.stringify({
            id: 'cmpl-dyn-1',
            object: 'chat.completion',
            model: j.model || '',
            choices: [{ index: 0, message: { role: 'assistant', content: `DYN:${j.model}` }, finish_reason: 'stop' }],
            usage: { prompt_tokens: 4, completion_tokens: 4, total_tokens: 8 },
          }),
        )
        return
      }
      res.statusCode = 404
      res.end(JSON.stringify({ error: { message: `unexpected ${req.method} ${reqUrl.pathname}` } }))
    })
    await new Promise((resolve) => catalogMock.listen(0, '127.0.0.1', resolve))
    const cPort = catalogMock.address().port
    const cBase = `http://127.0.0.1:${cPort}`

    try {
      // 清掉前面测试注入的托管 Key，模拟全新零 Key 环境
      delete process.env.ELEVENLABS_API_KEY
      delete process.env.APIMART_API_KEY
      delete process.env.APIB_API_KEY

      // 重新获取管理员 cookie（沿用已注册的 ADMIN_EMAIL）
      const adminLogin = await reqJson('POST', '/api/auth/login', { email: ADMIN_EMAIL, password: 'Password123!' })
      assert.equal(adminLogin.status, 200)
      const adminCookie = (adminLogin.headers.get('set-cookie') || '').match(/sb_session=[^;]+/)?.[0]
      assert.ok(adminCookie)
      const adminHdr = { Cookie: adminCookie }

      // 11a) 全新空库 + 无任何 Key：三入口均安全返回空列表，绝无 DEFAULT_MODELS 硬编码假模型
      setSetting('app', null)
      const emptySettings = await reqJson('GET', '/api/settings')
      assert.equal(emptySettings.status, 200)
      assert.deepEqual(emptySettings.data.settings.models, [], '零 Key 全新库 GET /api/settings 不得输出任何硬编码 DEFAULT_MODELS')
      assert.deepEqual(emptySettings.data.settings.defaults, {})

      const emptyModels = await reqJson('GET', '/api/models')
      assert.equal(emptyModels.status, 200)
      assert.deepEqual(emptyModels.data.models, [], '零 Key 全新库 GET /api/models 必须返回空数组')

      const emptyBots = await reqJson('GET', '/api/bots/options')
      assert.equal(emptyBots.status, 200)
      assert.deepEqual(emptyBots.data.models, [], '零 Key 全新库 GET /api/bots/options 必须返回空数组且不崩溃')

      // 11b) 历史老库（presetsVersion: 12）升级 v13：清理旧预设假模型，保留用户手工模型
      setSetting('app', {
        presetsVersion: 12,
        apiKey: '',
        rules: {},
        providers: [
          { id: 'ark', label: '字节 · 火山方舟', kind: 'ark', baseUrl: `${cBase}/ark/v3`, apiKey: '', caps: ['text', 'image', 'video'] },
          { id: 'apimart', label: 'APIMart', kind: 'apimart', baseUrl: `${cBase}/apimart/v1`, apiKey: '', caps: ['text', 'image', 'video', 'audio'] },
        ],
        models: [
          { key: 'ark-text-lite', label: '豆包 · lite', cap: 'text', provider: 'ark', model: 'doubao-old' },
          { key: 'apimart-text-gpt-5-1', label: 'GPT-5.1', cap: 'text', provider: 'apimart', model: 'gpt-5.1', source: 'preset' },
          { key: 'user-custom-1', label: '用户手工模型', cap: 'text', caps: ['text'], provider: 'ark', model: 'ep-user-1', source: 'manual' },
        ],
        defaults: { text: 'ark-text-lite' },
      })
      const migratedRes = await reqJson('GET', '/api/models')
      assert.equal(migratedRes.status, 200)
      assert.deepEqual(
        migratedRes.data.models.map((m) => m.key),
        ['user-custom-1'],
        'v13 迁移必须清理历史硬编码预设模型且保留用户手工模型',
      )
      assert.equal(migratedRes.data.defaults.text, undefined, '指向已删预设键的悬空默认路由应被清理')

      // 11c) 多渠道配置 Key（APIMart 走平台托管环境变量 Key；OpenAI/Ark/MiniMax 走用户 Key；ElevenLabs/DeepSeek 无 Key）
      process.env.APIMART_API_KEY = 'sk-platform-apimart-sync-secret'
      const putSyncRes = await reqJson(
        'PUT',
        '/api/settings',
        {
          apiKey: '',
          providers: [
            { id: 'apimart', label: 'APIMart 托管', kind: 'apimart', baseUrl: `${cBase}/apimart/v1`, apiKey: '', caps: ['text', 'image', 'video', 'audio'] },
            { id: 'openai-sync', label: '自建 OpenAI', kind: 'openai', baseUrl: `${cBase}/openai/v1`, apiKey: 'sk-openai-sync-secret', caps: ['text', 'image'] },
            { id: 'ark-sync', label: '方舟渠道', kind: 'ark', baseUrl: `${cBase}/ark/v3`, apiKey: 'sk-ark-sync-secret', caps: ['text', 'image', 'video'] },
            { id: 'minimax-sync', label: 'MiniMax 渠道', kind: 'minimax', baseUrl: `${cBase}/minimax/v1`, apiKey: 'sk-minimax-sync-secret', caps: ['text', 'audio'] },
            { id: 'elevenlabs', label: 'ElevenLabs 未配', kind: 'elevenlabs', baseUrl: `${cBase}/eleven`, apiKey: '', caps: ['audio'] },
            { id: 'deepseek', label: 'DeepSeek 未配', kind: 'openai', baseUrl: `${cBase}/deepseek/v1`, apiKey: '', caps: ['text'] },
          ],
          models: [
            { key: 'manual-gpt4o', label: '手工定制 GPT-4o', cap: 'text', caps: ['text'], provider: 'openai-sync', model: 'gpt-4o-custom', source: 'manual' },
            { key: 'manual-only', label: '仅手动私有模型', cap: 'text', caps: ['text'], provider: 'openai-sync', model: 'private-llm-v1', source: 'manual' },
          ],
          defaults: {},
        },
        adminHdr,
      )
      assert.equal(putSyncRes.status, 200, `PUT /api/settings 应成功，实际: ${putSyncRes.text}`)

      const syncedModels = putSyncRes.data.settings.models
      const syncedIds = syncedModels.map((m) => `${m.provider}:${m.model}`)
      // 断言全部已配 Key 渠道的 ready 模型均已动态输出，且无 catalog-only 杂项
      for (const expected of [
        'apimart:gpt-5.2',
        'apimart:claude-sonnet-4-6',
        'apimart:seedream-5-0-pro',
        'apimart:seedance-2.5',
        'apimart:gpt-4o-mini-tts',
        'apimart:flowmusic',
        'openai-sync:gpt-4o-custom',
        'openai-sync:o3-mini',
        'openai-sync:private-llm-v1',
        'ark-sync:doubao-seed-2-1-pro',
        'ark-sync:doubao-seedance-2-5-260628',
        'minimax-sync:MiniMax-M3',
        'minimax-sync:speech-2.8-hd',
      ]) {
        assert.ok(syncedIds.includes(expected), `应包含动态同步或手动模型 ${expected}，实际: ${syncedIds.join(', ')}`)
      }
      // catalog-only 绝不出现
      for (const forbidden of ['text-embedding-3-large', 'whisper-1', 'text-embedding-ada-002']) {
        assert.equal(syncedModels.some((m) => m.model === forbidden), false, `catalog-only 模型不应进入下拉: ${forbidden}`)
      }
      // 未配 Key 渠道绝不输出假模型
      assert.equal(syncedModels.some((m) => m.provider === 'elevenlabs' || m.provider === 'deepseek'), false, '未配 Key 渠道绝不可输出假模型')
      // 手动与目录重合模型已去重且保留手动 key/label
      const gpt4oMatches = syncedModels.filter((m) => m.provider === 'openai-sync' && m.model === 'gpt-4o-custom')
      assert.equal(gpt4oMatches.length, 1, '手动与目录重复的 (provider, model) 必须去重')
      assert.equal(gpt4oMatches[0].key, 'manual-gpt4o')
      assert.equal(gpt4oMatches[0].label, '手工定制 GPT-4o')

      // 三入口统一输出与完整元数据校验 + TTL 命中 0 重复请求
      const callsBeforeReads = {
        apimart: apimartCatalogCalls,
        openai: openaiCatalogCalls,
        ark: arkCatalogCalls,
        minimax: minimaxCatalogCalls,
      }
      const [rSet, rMod, rBot] = await Promise.all([
        reqJson('GET', '/api/settings'),
        reqJson('GET', '/api/models'),
        reqJson('GET', '/api/bots/options'),
      ])
      assert.equal(rSet.status, 200)
      assert.equal(rMod.status, 200)
      assert.equal(rBot.status, 200)
      assert.equal(apimartCatalogCalls, callsBeforeReads.apimart, 'TTL 命中后不应重复拉取 APIMart 目录')
      assert.equal(openaiCatalogCalls, callsBeforeReads.openai, 'TTL 命中后不应重复拉取 OpenAI 目录')
      assert.equal(arkCatalogCalls, callsBeforeReads.ark, 'TTL 命中后不应重复拉取 Ark 目录')
      assert.equal(minimaxCatalogCalls, callsBeforeReads.minimax, 'TTL 命中后不应重复拉取 MiniMax 目录')

      for (const resp of [rSet, rMod, rBot]) {
        for (const sec of ['sk-platform-apimart-sync-secret', 'sk-openai-sync-secret', 'sk-ark-sync-secret', 'sk-minimax-sync-secret']) {
          assert.equal(resp.text.includes(sec), false, `响应绝不可泄露明文密钥 ${sec}`)
        }
      }
      assert.deepEqual(
        rSet.data.settings.models.map((m) => m.key),
        rMod.data.models.map((m) => m.key),
        'GET /api/settings 与 GET /api/models 输出模型清单应完全一致',
      )
      for (const m of rMod.data.models) {
        assert.ok(m.providerId && m.providerLabel && m.providerKind && Array.isArray(m.caps) && m.caps.length > 0)
        assert.equal(m.isAvailable, true, `已配 Key 渠道的 ready 模型应全部可用: ${m.key}`)
        assert.ok(m.pricing?.label && m.pricingByCap && Object.keys(m.pricingByCap).length > 0, `缺少费率字段: ${m.key}`)
      }
      const botIds = new Set(rBot.data.models.map((m) => m.id))
      assert.ok(botIds.has('catalog-apimart-gpt-5-2') && botIds.has('catalog-openai-sync-o3-mini') && botIds.has('manual-gpt4o') && botIds.has('catalog-ark-sync-doubao-seed-2-1-pro') && botIds.has('catalog-minimax-sync-minimax-m3'))

      // 动态同步来的模型可直接被 /api/text 按 modelKey 调用执行
      const dynTextCall = await reqJson('POST', '/api/text', { prompt: '测试动态模型', modelKey: 'catalog-openai-sync-o3-mini' })
      assert.equal(dynTextCall.status, 200, `动态同步模型应可直接被 /api/text 执行，实际: ${dynTextCall.text}`)
      assert.equal(dynTextCall.data.model, 'o3-mini')
      assert.equal(dynTextCall.data.text, 'DYN:o3-mini')

      // 11d) 手动刷新 POST /api/provider-catalog 立即更新该渠道缓存
      openaiIncludeExtra = true
      const manualCatRes = await reqJson('POST', '/api/provider-catalog', { id: 'openai-sync' }, adminHdr)
      assert.equal(manualCatRes.status, 200, `POST /api/provider-catalog 应支持兼容渠道刷新，实际: ${manualCatRes.text}`)
      assert.ok(manualCatRes.data.entries.some((e) => e.id === 'gpt-5.3-new'))
      const afterManualRefresh = await reqJson('GET', '/api/models')
      assert.ok(
        afterManualRefresh.data.models.some((m) => m.provider === 'openai-sync' && m.model === 'gpt-5.3-new'),
        '手动刷新渠道目录后 GET /api/models 应立即可见新增模型',
      )

      // 11e) 清空某渠道 Key 并原样回传 GET /api/settings 的全量 models：该渠道动态模型应立刻消失，不留僵尸
      const beforeClearAdmin = await reqJson('GET', '/api/settings', undefined, adminHdr)
      const clearedProviders = beforeClearAdmin.data.settings.providers.map((p) =>
        p.id === 'openai-sync' ? { ...p, apiKey: '' } : p,
      )
      const clearKeyRes = await reqJson(
        'PUT',
        '/api/settings',
        {
          providers: clearedProviders,
          models: beforeClearAdmin.data.settings.models,
        },
        adminHdr,
      )
      assert.equal(clearKeyRes.status, 200)
      assert.equal(
        clearKeyRes.data.settings.models.some((m) => m.provider === 'openai-sync' && m.model === 'o3-mini'),
        false,
        '清空 Key 后该渠道的动态同步模型必须立即消失',
      )
      assert.equal(
        clearKeyRes.data.settings.models.some((m) => m.key === 'manual-gpt4o'),
        true,
        '清空 Key 不应误删用户手动模型',
      )
      const persistedAfterClear = getSetting('app')
      assert.equal(
        persistedAfterClear.models.some((m) => m.model === 'o3-mini' || m.model === 'gpt-5.2'),
        false,
        '未修改的动态同步模型不应固化进 SQLite',
      )
    } finally {
      catalogMock.close()
    }
  }
  pass('无 DEFAULT_MODELS、多渠道动态全量同步、未配 Key 零假模型、手动刷新与清空 Key 清理验收全部通过')

  console.log(`\n=== verify-model-options.mjs 全部通过（${passed} 项）===`)
} finally {
  server.close()
  mockUpstream.close()
  for (const [k, v] of Object.entries(SAVED_ENV)) {
    if (v === undefined) delete process.env[k]
    else process.env[k] = v
  }
  fs.rmSync(tmpRoot, { recursive: true, force: true })
}
