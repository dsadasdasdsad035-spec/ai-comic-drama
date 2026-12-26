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
  'MINIMAX_API_KEY',
  'ELEVENLABS_API_KEY',
  'VOLC_TTS_API_KEY',
  'VOLC_TTS_TOKEN',
  'VOLC_TTS_ACCESS_TOKEN',
  'SB_BILLING_BASE',
]) {
  SAVED_ENV[k] = process.env[k]
  delete process.env[k]
}

const {
  buildStandardModelMeta,
  normalizeStandardModelCaps,
  resolveProviderKind,
  resolveProviderLabel,
  stripDerivedModelMeta,
} = await import('./server/model-meta.mjs')
const { normalizeTimedCues } = await import('./server/voice-timeline.mjs')
const { resolveModelId } = await import('./server/openai-gateway.mjs')
const { createAppHandler } = await import('./server-build/app.mjs')
const { dbPath, setSetting } = await import('./server/db.mjs')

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
  })
  assert.equal('providerId' in stripped, false)
  assert.equal('providerLabel' in stripped, false)
  assert.equal('providerKind' in stripped, false)
  assert.equal('isAvailable' in stripped, false)
  assert.deepEqual(stripped.caps, ['audio'])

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
    res.end(
      JSON.stringify({
        id: 'mock-cmpl-1',
        object: 'chat.completion',
        model: json.model || 'unknown',
        choices: [
          {
            index: 0,
            message: { role: 'assistant', content: `ECHO:${json.model}` },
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
  return { status: res.status, text, data }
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
    for (const c of m.caps) seenCaps.add(c)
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
  assert.equal(botModelMap.get('txt-disabled').isAvailable, false)
  pass('GET /api/bots/options models[] 标准化元数据与向下兼容校验通过')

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
