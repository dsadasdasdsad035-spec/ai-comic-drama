/**
 * 验证 15 个素材库扩展内置工具在 Studio 与 Bot 目录中的注册完整性、
 * JSON Schema 合法性与桥接路由/身份透传映射（0 费用，本地 mock HTTP server）。
 */
import assert from 'node:assert/strict'
import http from 'node:http'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { StudioToolBridge } from './server/studio-tool-bridge.mjs'
import { listBotPlatformTools } from './server/bot-tools-catalog.mjs'

const ROOT = path.dirname(fileURLToPath(import.meta.url))

const EXPECTED_15_TOOLS = [
  'list_costume_assets',
  'generate_costume_asset',
  'try_on_costume',
  'list_music_assets',
  'generate_music',
  'generate_sfx',
  'extract_depth_or_dwpose',
  'search_vfx_action_packs',
  'search_prompt_cases',
  'analyze_video_prompt_lens',
  'list_project_voices',
  'bind_character_voice',
  'render_whitebox_previs',
  'generate_sculta_3d',
  'fetch_hot_trends',
]

const seenRequests = []

const server = http.createServer((req, res) => {
  let rawBody = ''
  req.on('data', (chunk) => {
    rawBody += chunk
  })
  req.on('end', () => {
    let body = null
    if (rawBody) {
      try {
        body = JSON.parse(rawBody)
      } catch {
        body = rawBody
      }
    }
    seenRequests.push({
      method: req.method,
      url: req.url,
      cookie: req.headers.cookie || '',
      body,
    })
    res.setHeader('Content-Type', 'application/json; charset=utf-8')
    if (req.url?.startsWith('/api/projects/demo/costume-assets') && req.method === 'GET') {
      res.end(JSON.stringify({ ok: true, assets: [{ id: 'c1', name: '古风长袍' }] }))
      return
    }
    if (req.url === '/api/music' && req.method === 'POST') {
      res.end(JSON.stringify({ ok: true, url: '/videos/demo-bgm.mp3', title: '测试配乐' }))
      return
    }
    if (req.url === '/api/sfx' && req.method === 'POST') {
      res.end(JSON.stringify({ ok: true, url: '/videos/demo-sfx.mp3', title: '测试音效' }))
      return
    }
    if (req.url === '/api/depth-capture/jobs' && req.method === 'POST') {
      res.end(JSON.stringify({ ok: true, job: { id: 'job1', status: 'queued', mode: body?.mode } }))
      return
    }
    if (req.url?.startsWith('/api/vfx-action-packs')) {
      res.end(JSON.stringify({ ok: true, items: [{ id: 'vfx1', name: '雷电特效', kind: 'vfx' }] }))
      return
    }
    if (req.url?.startsWith('/api/prompt-cases')) {
      res.end(JSON.stringify({ ok: true, items: [{ id: 'pc1', title: '赛博雨夜' }], total: 1 }))
      return
    }
    if (req.url === '/api/video/analyze' && req.method === 'POST') {
      res.end(JSON.stringify({ ok: true, text: '中景推镜头' }))
      return
    }
    if (req.url === '/api/projects/demo/shots/S01/whitebox-previs' && req.method === 'POST') {
      res.end(JSON.stringify({ ok: true, imageUrl: '/generated/previs.png' }))
      return
    }
    if (req.url === '/api/sculta/generate' && req.method === 'POST') {
      res.end(JSON.stringify({ ok: true, assetId: 'sc1', url: '/project-assets/demo/sculta-sc1.glb' }))
      return
    }
    if (req.url === '/api/hotspot/search' && req.method === 'POST') {
      res.end(JSON.stringify({ ok: true, items: [{ title: '爆款短剧' }] }))
      return
    }
    res.end(JSON.stringify({ ok: true }))
  })
})

await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
const addr = server.address()
const baseUrl = `http://127.0.0.1:${addr.port}`

try {
  // 1. 验证 StudioToolBridge.catalog() 中的注册完整性与 JSON Schema 合法性
  const bridge = new StudioToolBridge({
    root: ROOT,
    baseUrl,
    internalToken: 'test-internal-token',
    log: () => {},
  })
  const studioCatalog = await bridge.catalog('demo', 1)
  const studioByName = new Map(studioCatalog.map((t) => [t.name, t]))

  for (const name of EXPECTED_15_TOOLS) {
    const def = studioByName.get(name)
    assert.ok(def, `Studio catalog 缺少工具: ${name}`)
    assert.ok(typeof def.description === 'string' && def.description.trim().length >= 8, `${name} 缺少清晰中文 description`)
    assert.equal(def.parameters?.type, 'object', `${name} JSON Schema 顶层必须为 object`)
    assert.equal(typeof def.parameters?.properties, 'object', `${name} JSON Schema 缺少 properties`)
  }
  console.log(`✓ Studio catalog 全部 ${EXPECTED_15_TOOLS.length} 个素材库工具注册完整且 Schema 合法`)

  // 2. 验证 Bot 平台工具目录（listBotPlatformTools）中的注册完整性与分类
  const botTools = await listBotPlatformTools(ROOT)
  const botById = new Map(botTools.map((t) => [t.id, t]))
  for (const name of EXPECTED_15_TOOLS) {
    const entry = botById.get(name)
    assert.ok(entry, `Bot catalog 缺少工具: ${name}`)
    assert.equal(entry.category, '素材库', `Bot catalog 中 ${name} 分类应为 素材库，实际为 ${entry.category}`)
    assert.ok(entry.description.trim().length >= 8, `Bot catalog 中 ${name} description 过短`)
  }
  console.log(`✓ Bot catalog 全部 ${EXPECTED_15_TOOLS.length} 个素材库工具注册完整且归类为「素材库」`)

  // 3. 验证桥接调用路由映射与用户会话 Cookie 透传
  const invokeCtx = { projectName: 'demo', epNo: 1, sessionToken: 'tok_user_abc123' }
  const checks = [
    ['list_costume_assets', {}, '/api/projects/demo/costume-assets'],
    ['generate_music', { prompt: '史诗管弦乐' }, '/api/music'],
    ['generate_sfx', { prompt: '暴雨雷声', category: 'ambience' }, '/api/sfx'],
    ['extract_depth_or_dwpose', { videoUrl: '/videos/a.mp4', mode: 'dwpose' }, '/api/depth-capture/jobs'],
    ['search_vfx_action_packs', { kind: 'vfx', q: '雷电' }, '/api/vfx-action-packs'],
    ['search_prompt_cases', { q: '赛博' }, '/api/prompt-cases'],
    ['analyze_video_prompt_lens', { prompt: '拆解运镜', frames: ['/generated/f1.png'] }, '/api/video/analyze'],
    ['render_whitebox_previs', { shotId: 'S01' }, '/api/projects/demo/shots/S01/whitebox-previs'],
    ['generate_sculta_3d', { prompt: '中式古亭' }, '/api/sculta/generate'],
    ['fetch_hot_trends', { keyword: '古风短剧', platform: 'dy' }, '/api/hotspot/search'],
  ]

  for (const [toolName, args, expectedPrefix] of checks) {
    const before = seenRequests.length
    const res = await bridge.invoke(toolName, args, invokeCtx)
    assert.equal(res?.ok, true, `调用 ${toolName} 失败: ${JSON.stringify(res)}`)
    const req = seenRequests[before]
    assert.ok(req, `${toolName} 未发起后端 HTTP 请求`)
    assert.ok(req.url.startsWith(expectedPrefix), `${toolName} 路由不匹配: 期望 ${expectedPrefix}，实际 ${req.url}`)
    assert.ok(
      req.cookie.includes('sb_session=tok_user_abc123'),
      `${toolName} 未透传当前用户 sb_session Cookie: ${req.cookie}`,
    )
  }
  console.log(`✓ 桥接路由映射与用户身份 Cookie 透传全部通过 (${checks.length} 条链路)`)
} finally {
  server.close()
}
