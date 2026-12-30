/**
 * 专项回归测试：素材-场景/道具「标注精修」（任务 4 / item 949）
 *
 * 覆盖范围（全程离线本地 mock，不触发任何真实上游 API 费用）：
 * 1. 参数校验与防呆（缺底图、SVG 拒绝、路径穿越、非法 assetKind/mode、越界标注坐标、空指令、inpaint 缺蒙版/空白蒙版）；
 * 2. 图钉/框选多处标注（① ② ③）批量精修提示词与空间定位、场景 5 预设 + 道具 4 预设提示词与摘要生成；
 * 3. 画笔局部重绘复用 server/face-refine-blend.mjs 向内羽化像素融合，像素级断言未涂区 100% 保留原像素；
 * 4. registerAssetRefineRoutes(app, deps) 双模式路由挂载（Express/Connect + 中间件 handler）端到端测试：
 *    - GET /api/asset/refine/presets
 *    - POST /api/asset/refine（annotate / inpaint / preset、鉴权 401、计费 402 预扣结算与失败自动释放冻结、APIMart 与 Ark 双通道 mock、真实落盘 PNG 像素核验）；
 * 5. 前端语义 Token 静态合规检查：src/assetRefine/assetRefine.css 零硬编码色值。
 *
 * 运行方式：node verify-asset-refine.mjs
 */

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import http from 'node:http'
import {
  ASSET_REFINE_PROP_PRESETS,
  ASSET_REFINE_SCENE_PRESETS,
  AssetRefineParamError,
  buildAssetRefinePrompt,
  formatAnnotationLocation,
  getAssetRefinePresets,
  registerAssetRefineRoutes,
  sanitizeAssetPrefix,
  validateAssetRefineInput,
} from './server/asset-refine.mjs'
import {
  decodePngRgba,
  encodePngRgba,
} from './server/face-refine-blend.mjs'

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

function expectThrowsParamError(name, fn, expectedSubstr = '') {
  try {
    fn()
    check(name, false, '预期抛 AssetRefineParamError，实际未抛出')
  } catch (e) {
    const ok =
      e instanceof AssetRefineParamError &&
      e.status === 400 &&
      (!expectedSubstr || String(e.message || '').includes(expectedSubstr))
    check(name, ok, ok ? e.message : `实际抛出 ${e?.name}: ${e?.message}`)
  }
}

function makeGradientRgba(width, height, variant = 'orig') {
  const rgba = new Uint8Array(width * height * 4)
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const o = (y * width + x) * 4
      if (variant === 'orig') {
        rgba[o] = (18 + x * 3) & 0xff
        rgba[o + 1] = (32 + y * 3) & 0xff
        rgba[o + 2] = 72
        rgba[o + 3] = 255
      } else {
        rgba[o] = 238
        rgba[o + 1] = 196
        rgba[o + 2] = 140
        rgba[o + 3] = 255
      }
    }
  }
  return rgba
}

function makeRectMaskPng(width, height, rect, { type = 'opaque' } = {}) {
  const rgba = new Uint8Array(width * height * 4)
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const o = (y * width + x) * 4
      const inside = x >= rect.x0 && x <= rect.x1 && y >= rect.y0 && y <= rect.y1
      if (type === 'transparent') {
        rgba[o] = inside ? 255 : 0
        rgba[o + 1] = inside ? 255 : 0
        rgba[o + 2] = inside ? 255 : 0
        rgba[o + 3] = inside ? 255 : 0
      } else {
        const v = inside ? 255 : 0
        rgba[o] = v
        rgba[o + 1] = v
        rgba[o + 2] = v
        rgba[o + 3] = 255
      }
    }
  }
  return encodePngRgba(rgba, width, height)
}

function pngToDataUrl(buf) {
  return `data:image/png;base64,${buf.toString('base64')}`
}

async function startServer(handler) {
  const server = http.createServer((req, res) => {
    Promise.resolve(handler(req, res)).catch((err) => {
      if (!res.writableEnded) {
        res.statusCode = 500
        res.end(JSON.stringify({ ok: false, message: err?.message || String(err) }))
      }
    })
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const addr = server.address()
  return {
    server,
    baseUrl: `http://127.0.0.1:${addr.port}`,
    close: () => new Promise((resolve) => server.close(resolve)),
  }
}

// =========================================================================
// 1. 预设清单与参数校验
// =========================================================================
console.log('\n--- [1/5] 预设清单与参数校验断言 ---')

{
  const scenePresets = getAssetRefinePresets('scene')
  const propPresets = getAssetRefinePresets('prop')
  check(
    '场景预设完整覆盖 5 项（雨夜霓虹/黄昏逆光/清冷阴天/清理杂物/增强光影）',
    scenePresets.length === 5 &&
      ['雨夜霓虹', '黄昏逆光', '清冷阴天', '清理杂物', '增强光影'].every((label) =>
        scenePresets.some((p) => p.label === label),
      ),
    scenePresets.map((p) => p.label).join(' / '),
  )
  check(
    '道具预设完整覆盖 4 项（做旧战损/发光特效/材质强化/纯白底规范化）',
    propPresets.length === 4 &&
      ['做旧战损', '发光特效', '材质强化', '纯白底规范化'].every((label) =>
        propPresets.some((p) => p.label === label),
      ),
    propPresets.map((p) => p.label).join(' / '),
  )

  expectThrowsParamError('缺少 sourceImageUrl 报错', () => validateAssetRefineInput({ mode: 'preset', preset: 'rain_neon' }), 'sourceImageUrl')
  expectThrowsParamError(
    '拒绝 SVG 占位图底图',
    () => validateAssetRefineInput({ sourceImageUrl: 'data:image/svg+xml;base64,PHN2Zz4=', mode: 'preset', preset: 'rain_neon' }),
    'SVG',
  )
  expectThrowsParamError(
    '拒绝路径穿越 projectId',
    () => validateAssetRefineInput({ projectId: '../escape', sourceImageUrl: '/generated/a.png', mode: 'preset', preset: 'rain_neon' }),
    '非法路径',
  )
  expectThrowsParamError(
    '拒绝非法 assetKind',
    () => validateAssetRefineInput({ assetKind: 'character', sourceImageUrl: '/generated/a.png', mode: 'preset', preset: 'rain_neon' }),
    '不支持的素材类型',
  )
  expectThrowsParamError(
    '拒绝非法 mode',
    () => validateAssetRefineInput({ mode: 'crop', sourceImageUrl: '/generated/a.png' }),
    '不支持的精修模式',
  )
  expectThrowsParamError(
    'annotate 无标注且无指令/预设时报错',
    () => validateAssetRefineInput({ mode: 'annotate', sourceImageUrl: '/generated/a.png', annotations: [] }),
    '至少',
  )
  expectThrowsParamError(
    'annotate 标注指令为空时报错',
    () =>
      validateAssetRefineInput({
        mode: 'annotate',
        sourceImageUrl: '/generated/a.png',
        annotations: [{ kind: 'pin', x: 0.2, y: 0.3, instruction: '   ' }],
      }),
    '缺少修改指令',
  )
  expectThrowsParamError(
    'annotate 越界坐标报错',
    () =>
      validateAssetRefineInput({
        mode: 'annotate',
        sourceImageUrl: '/generated/a.png',
        annotations: [{ kind: 'pin', x: 1.5, y: 0.2, instruction: '改色' }],
      }),
    '0~1',
  )
  expectThrowsParamError(
    'box 标注宽高为 0 时报错',
    () =>
      validateAssetRefineInput({
        mode: 'annotate',
        sourceImageUrl: '/generated/a.png',
        annotations: [{ kind: 'box', x: 0.2, y: 0.2, w: 0, h: 0.2, instruction: '清理杂物' }],
      }),
    '大于 0',
  )
  expectThrowsParamError(
    'inpaint 缺少 maskDataUrl 报错',
    () =>
      validateAssetRefineInput({
        mode: 'inpaint',
        sourceImageUrl: '/generated/a.png',
        customPrompt: '加发光纹路',
      }),
    'maskDataUrl',
  )
  expectThrowsParamError(
    'preset 模式无预设且无指令报错',
    () => validateAssetRefineInput({ mode: 'preset', sourceImageUrl: '/generated/a.png' }),
    '预设',
  )
  check('sanitizeAssetPrefix 生成安全文件前缀', sanitizeAssetPrefix('design_01/../../x', 'prop') === 'asset-refine-prop-design01x')
}

// =========================================================================
// 2. 多处图钉/框选提示词与预设提示词拼装断言
// =========================================================================
console.log('\n--- [2/5] 图钉/框选多处标注与一键预设提示词断言 ---')

{
  const res = buildAssetRefinePrompt({
    projectId: 'demo-proj',
    assetId: 'scene-alley-01',
    assetName: '老城雨巷',
    assetKind: 'scene',
    sourceImageUrl: '/project-assets/demo-proj/alley.png',
    mode: 'annotate',
    annotations: [
      { id: 'a1', kind: 'pin', x: 0.18, y: 0.22, instruction: '把招牌改成暖红色中文霓虹灯' },
      { id: 'a2', kind: 'box', x: 0.36, y: 0.62, w: 0.34, h: 0.26, instruction: '清理地面纸箱并加上雨后积水倒影' },
      { id: 'a3', kind: 'pin', x: 0.82, y: 0.45, instruction: '给二楼窗户补暖黄色室内灯光' },
    ],
    preset: '雨夜霓虹',
    strength: 75,
    customPrompt: '保持青砖墙面年代感',
  })

  check(
    '多处标注生成 ① ② ③ 编号与精确空间定位',
    res.appliedPrompt.includes('①') &&
      res.appliedPrompt.includes('②') &&
      res.appliedPrompt.includes('③') &&
      res.appliedPrompt.includes('横向 18%') &&
      res.appliedPrompt.includes('横向约 36%~70%') &&
      res.appliedPrompt.includes('把招牌改成暖红色中文霓虹灯'),
  )
  check(
    '多处标注提示词禁止把编号圆圈/选框画进成图',
    res.appliedPrompt.includes('数字编号') && res.appliedPrompt.includes('未标注区域与原图一致'),
  )
  check(
    '叠加场景预设与补充说明写入提示词及摘要',
    res.appliedPrompt.includes('雨夜霓虹') &&
      res.appliedPrompt.includes('保持青砖墙面年代感') &&
      res.summaryNotes.includes('标注修改 3 处') &&
      res.summaryNotes.includes('雨夜霓虹氛围'),
    res.summaryNotes,
  )

  const locPin = formatAnnotationLocation(res.normalized.annotations[0])
  const locBox = formatAnnotationLocation(res.normalized.annotations[1])
  check('空间定位可读性校验', locPin.includes('左侧上方') && locBox.includes('框选范围'), `${locPin} | ${locBox}`)
}

{
  // 验证全部场景 5 预设与道具 4 预设都能正确解析
  for (const preset of Object.values(ASSET_REFINE_SCENE_PRESETS)) {
    const out = buildAssetRefinePrompt({
      assetKind: 'scene',
      sourceImageUrl: '/generated/s.png',
      mode: 'preset',
      preset: preset.id,
    })
    check(`场景预设 ${preset.id} (${preset.label}) 拼装正确`, out.appliedPrompt.includes(preset.label) && out.summaryNotes.includes(preset.summary))
  }
  for (const preset of Object.values(ASSET_REFINE_PROP_PRESETS)) {
    const out = buildAssetRefinePrompt({
      assetKind: 'prop',
      sourceImageUrl: '/generated/p.png',
      mode: 'preset',
      preset: preset.id,
    })
    check(`道具预设 ${preset.id} (${preset.label}) 拼装正确`, out.appliedPrompt.includes(preset.label) && out.summaryNotes.includes(preset.summary))
  }
}

// =========================================================================
// 3. registerAssetRefineRoutes 路由端到端测试（标注/预设/画笔像素融合/鉴权计费）
// =========================================================================
console.log('\n--- [3/5] 路由端到端测试（标注修改 / 画笔无损羽化融合 / 预设 / 计费守卫）---')

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-asset-refine-verify-'))
try {
  const projectId = 'demo-scene-proj'
  const assetsDir = path.join(tmpRoot, 'projects', projectId, 'assets')
  fs.mkdirSync(assetsDir, { recursive: true })

  const W = 64
  const H = 64
  const origRgba = makeGradientRgba(W, H, 'orig')
  const editedRgba = makeGradientRgba(W, H, 'edited')
  const origPng = encodePngRgba(origRgba, W, H)
  const editedPng = encodePngRgba(editedRgba, W, H)
  const sourceFile = path.join(assetsDir, 'alley-main.png')
  fs.writeFileSync(sourceFile, origPng)

  // 3A: 通过模拟 Express-like app.get / app.post 注册，验证自动挂载与自定义 generateEditedImage
  const expressRoutes = new Map()
  const mockExpressApp = {
    get(routePath, fn) {
      expressRoutes.set(`GET ${routePath}`, fn)
    },
    post(routePath, fn) {
      expressRoutes.set(`POST ${routePath}`, fn)
    },
  }

  let capturedPrompts = []
  let finalizedCount = 0
  let releasedReasons = []
  let billingMode = 'ok' // 'ok' | 'unauth' | 'no-credits' | 'upstream-fail'

  const handleAssetRefine = registerAssetRefineRoutes(mockExpressApp, {
    root: tmpRoot,
    outDir: path.join(tmpRoot, 'public', 'generated'),
    localFileForRef: (ref) => {
      if (ref === `/project-assets/${projectId}/alley-main.png`) return sourceFile
      return null
    },
    saveProjectImage: (_root, proj, bytes, ext, prefix) => {
      const dir = path.join(tmpRoot, 'projects', proj, 'assets')
      fs.mkdirSync(dir, { recursive: true })
      const name = `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}.${ext}`
      const file = path.join(dir, name)
      fs.writeFileSync(file, bytes)
      return { url: `/project-assets/${proj}/${name}`, file }
    },
    pickModel: (key) => ({
      entry: { key: key || 'mock-img', model: 'mock-edit-v1', label: 'Mock Editor' },
      provider: { id: 'mock-prov', kind: 'ark', label: 'Mock Provider' },
    }),
    billingDecision: () => {
      if (billingMode === 'unauth') {
        return { error: { status: 401, kind: 'auth', code: 'login_required', message: '请先登录' } }
      }
      return null
    },
    guardImage: () => {
      if (billingMode === 'no-credits') {
        return { error: { status: 402, kind: 'billing', code: 'user_insufficient_credits', message: '积分不足' } }
      }
      return { holdId: 'hold-1', skipBilling: false }
    },
    finalizeImage: () => {
      finalizedCount += 1
    },
    releaseHold: (_ctx, reason) => {
      releasedReasons.push(reason)
    },
    generateEditedImage: async ({ prompt }) => {
      capturedPrompts.push(prompt)
      if (billingMode === 'upstream-fail') {
        const err = new Error('模拟上游超时失败')
        err.status = 502
        err.kind = 'api'
        throw err
      }
      return { bytes: editedPng, ext: 'png', taskData: { ok: true } }
    },
  })

  check(
    'registerAssetRefineRoutes 自动挂载 GET /presets 与 POST /refine',
    expressRoutes.has('GET /api/asset/refine/presets') && expressRoutes.has('POST /api/asset/refine'),
  )

  const apiServer = await startServer(async (req, res) => {
    const handled = await handleAssetRefine(req, res)
    if (!handled) {
      res.statusCode = 404
      res.end(JSON.stringify({ ok: false, message: 'not found' }))
    }
  })

  try {
    // GET 预设接口
    const presetRes = await fetch(`${apiServer.baseUrl}/api/asset/refine/presets?kind=prop`)
    const presetJson = await presetRes.json()
    check(
      'GET /api/asset/refine/presets?kind=prop 返回 4 项道具预设',
      presetRes.status === 200 && presetJson.ok === true && presetJson.presets.length === 4 && presetJson.scene.length === 5,
    )

    // 鉴权 401
    billingMode = 'unauth'
    const unauthRes = await fetch(`${apiServer.baseUrl}/api/asset/refine`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        projectId,
        assetKind: 'scene',
        sourceImageUrl: `/project-assets/${projectId}/alley-main.png`,
        mode: 'preset',
        preset: 'rain_neon',
      }),
    })
    check('未登录拦截返回 401', unauthRes.status === 401)

    // 余额不足 402
    billingMode = 'no-credits'
    const noCreditRes = await fetch(`${apiServer.baseUrl}/api/asset/refine`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        projectId,
        assetKind: 'scene',
        sourceImageUrl: `/project-assets/${projectId}/alley-main.png`,
        mode: 'preset',
        preset: 'rain_neon',
      }),
    })
    check('余额不足拦截返回 402', noCreditRes.status === 402)

    // 上游失败自动释放预扣冻结
    billingMode = 'upstream-fail'
    const failRes = await fetch(`${apiServer.baseUrl}/api/asset/refine`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        projectId,
        assetKind: 'scene',
        sourceImageUrl: `/project-assets/${projectId}/alley-main.png`,
        mode: 'preset',
        preset: 'dusk_backlight',
      }),
    })
    check(
      '上游失败返回 502 并自动释放预扣冻结',
      failRes.status === 502 && releasedReasons.includes('asset_refine_failed'),
      releasedReasons.join(','),
    )

    // 正常模式：annotate 多处图钉+框选批量精修
    billingMode = 'ok'
    const annRes = await fetch(`${apiServer.baseUrl}/api/asset/refine`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        projectId,
        assetId: 'scene-01',
        assetName: '老街雨巷',
        assetKind: 'scene',
        sourceImageUrl: `/project-assets/${projectId}/alley-main.png`,
        mode: 'annotate',
        annotations: [
          { id: 'p1', kind: 'pin', x: 0.25, y: 0.3, instruction: '换霓虹招牌' },
          { id: 'b1', kind: 'box', x: 0.5, y: 0.5, w: 0.3, h: 0.3, instruction: '清理垃圾桶' },
        ],
        preset: 'enhance_lighting',
      }),
    })
    const annJson = await annRes.json()
    check(
      'POST /api/asset/refine (annotate) 成功落盘并结算积分',
      annRes.status === 200 &&
        annJson.ok === true &&
        annJson.mode === 'annotate' &&
        annJson.annotationCount === 2 &&
        annJson.imageUrl.startsWith(`/project-assets/${projectId}/asset-refine-scene-scene-01`) &&
        finalizedCount === 1,
      annJson.imageUrl,
    )

    // 正常模式：inpaint 画笔局部重绘 —— 校验落盘无损 PNG 未涂区 100% 保留原像素！
    const maskRect = { x0: 20, y0: 20, x1: 44, y1: 44 }
    const maskDataUrl = pngToDataUrl(makeRectMaskPng(W, H, maskRect, { type: 'opaque' }))
    const inpRes = await fetch(`${apiServer.baseUrl}/api/asset/refine`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        projectId,
        assetId: 'prop-sword-01',
        assetKind: 'prop',
        sourceImageUrl: `/project-assets/${projectId}/alley-main.png`,
        mode: 'inpaint',
        maskDataUrl,
        customPrompt: '剑身中部增加发光符文与战损划痕',
        featherRadius: 4,
      }),
    })
    const inpJson = await inpRes.json()
    const savedName = inpJson.imageUrl.split('/').pop()
    const savedFile = path.join(assetsDir, savedName)
    const savedBytes = fs.readFileSync(savedFile)
    const decoded = decodePngRgba(savedBytes)

    let outsideDiffPixels = 0
    let insideCoreMatchedEdited = 0
    let insideCoreTotal = 0
    if (decoded) {
      for (let y = 0; y < H; y++) {
        for (let x = 0; x < W; x++) {
          const o = (y * W + x) * 4
          const inside = x >= maskRect.x0 && x <= maskRect.x1 && y >= maskRect.y0 && y <= maskRect.y1
          if (!inside) {
            if (
              decoded.rgba[o] !== origRgba[o] ||
              decoded.rgba[o + 1] !== origRgba[o + 1] ||
              decoded.rgba[o + 2] !== origRgba[o + 2] ||
              decoded.rgba[o + 3] !== origRgba[o + 3]
            ) {
              outsideDiffPixels++
            }
          } else if (x >= maskRect.x0 + 6 && x <= maskRect.x1 - 6 && y >= maskRect.y0 + 6 && y <= maskRect.y1 - 6) {
            insideCoreTotal++
            if (
              decoded.rgba[o] === editedRgba[o] &&
              decoded.rgba[o + 1] === editedRgba[o + 1] &&
              decoded.rgba[o + 2] === editedRgba[o + 2]
            ) {
              insideCoreMatchedEdited++
            }
          }
        }
      }
    }

    check(
      'POST /api/asset/refine (inpaint) 未涂抹区 100% 逐字节保留原像素，核心区采纳新图',
      inpRes.status === 200 &&
        inpJson.ok === true &&
        Boolean(decoded) &&
        decoded.width === W &&
        decoded.height === H &&
        outsideDiffPixels === 0 &&
        insideCoreTotal > 0 &&
        insideCoreMatchedEdited === insideCoreTotal,
      `outsideDiff=${outsideDiffPixels}, coreMatched=${insideCoreMatchedEdited}/${insideCoreTotal}`,
    )

    // 空白蒙版预检拦截（避免白扣费）
    const emptyMaskUrl = pngToDataUrl(makeRectMaskPng(W, H, { x0: 99, y0: 99, x1: 99, y1: 99 }, { type: 'opaque' }))
    const emptyMaskRes = await fetch(`${apiServer.baseUrl}/api/asset/refine`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        projectId,
        assetKind: 'prop',
        sourceImageUrl: `/project-assets/${projectId}/alley-main.png`,
        mode: 'inpaint',
        maskDataUrl: emptyMaskUrl,
        customPrompt: '加发光',
      }),
    })
    check('inpaint 空白蒙版前置拦截返回 400 且不扣费', emptyMaskRes.status === 400 && finalizedCount === 2)
  } finally {
    await apiServer.close()
  }

  // =========================================================================
  // 4. 默认 Ark 上游通道端到端 mock 测试
  // =========================================================================
  console.log('\n--- [4/5] 默认 Ark 通道上游联调（本地 Mock 上游）---')

  const upstreamServer = await startServer(async (req, res) => {
    if (req.url === '/v3/images/generations' && req.method === 'POST') {
      res.setHeader('Content-Type', 'application/json')
      res.end(JSON.stringify({ data: [{ b64_json: editedPng.toString('base64') }] }))
      return
    }
    res.statusCode = 404
    res.end('not found')
  })

  try {
    const arkHandler = registerAssetRefineRoutes(null, {
      root: tmpRoot,
      outDir: path.join(tmpRoot, 'public', 'generated'),
      localFileForRef: (ref) =>
        ref === `/project-assets/${projectId}/alley-main.png` ? sourceFile : null,
      saveProjectImage: (_root, proj, bytes, ext, prefix) => {
        const dir = path.join(tmpRoot, 'projects', proj, 'assets')
        fs.mkdirSync(dir, { recursive: true })
        const name = `${prefix}-ark-${Date.now()}.${ext}`
        fs.writeFileSync(path.join(dir, name), bytes)
        return { url: `/project-assets/${proj}/${name}` }
      },
      pickModel: () => ({
        entry: { key: 'ark-img', model: 'doubao-seedream-mock', label: 'Ark Mock' },
        provider: { id: 'ark', kind: 'ark', baseUrl: `${upstreamServer.baseUrl}/v3`, label: 'Ark' },
      }),
      providerKey: () => 'test-ark-key',
    })

    const arkApi = await startServer(async (req, res) => {
      await arkHandler(req, res)
    })
    try {
      const r = await fetch(`${arkApi.baseUrl}/api/asset/refine`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          projectId,
          assetId: 'prop-lamp',
          assetKind: 'prop',
          sourceImageUrl: `/project-assets/${projectId}/alley-main.png`,
          mode: 'preset',
          preset: 'white_bg_standard',
        }),
      })
      const j = await r.json()
      check(
        '默认 Ark 上游通道端到端生成并落盘成功',
        r.status === 200 && j.ok === true && j.presetId === 'white_bg_standard' && j.imageUrl.includes('asset-refine-prop-prop-lamp'),
        j.imageUrl,
      )
    } finally {
      await arkApi.close()
    }
  } finally {
    await upstreamServer.close()
  }
} finally {
  fs.rmSync(tmpRoot, { recursive: true, force: true })
}

// =========================================================================
// 4.5 v2.0 结构化 sceneTuning / propTuning / structureStrength 编译与 1K/2K/4K 对齐
// =========================================================================
console.log('\n--- [4.5/5] v2.0 结构化微调编译与 1K/2K/4K 规格对齐 ---')

{
  const sceneRes = buildAssetRefinePrompt({
    assetKind: 'scene',
    assetName: '雨夜霓虹巷口',
    sourceImageUrl: '/project-assets/demo/alley.png',
    mode: 'preset',
    structureStrength: 'strong',
    sceneTuning: {
      view: 'pano_360',
      timeWeather: ['rain_neon', 'tyndall_rays'],
      colorTempK: 7200,
      lightQuality: 'rim_backlight',
      surfaceMaterial: 'wet_reflection',
      artStyle: 'cinematic_real',
      dofLens: 'deep_focus',
    },
  })
  check(
    'sceneTuning 编译包含 360° 环景 + 雨夜霓虹 + 7200K 色温 + 强锁定',
    sceneRes.appliedPrompt.includes('360°') &&
      sceneRes.appliedPrompt.includes('雨夜霓虹') &&
      sceneRes.appliedPrompt.includes('7200K') &&
      sceneRes.appliedPrompt.includes('强锁定') &&
      sceneRes.summaryNotes.includes('360° 环景') &&
      sceneRes.summaryNotes.includes('7200K'),
    sceneRes.summaryNotes,
  )

  const propRes = buildAssetRefinePrompt({
    assetKind: 'prop',
    assetName: '青铜罗盘',
    sourceImageUrl: '/project-assets/demo/compass.png',
    mode: 'annotate',
    structureStrength: 'creative',
    annotations: [{ kind: 'pin', x: 0.5, y: 0.5, instruction: '中心刻纹发出微弱青光' }],
    propTuning: {
      materials: ['aged_brass', 'emissive_energy'],
      wearLevel: 'battle_worn',
      lightingBg: 'dark_rim',
      craftDetail: 'antique_patina',
      viewStyle: 'three_view',
    },
  })
  check(
    'propTuning + 局部标注叠加编译包含做旧黄铜 + 战损划痕 + 暗黑轮廓光 + 三视图 + 标注①',
    propRes.appliedPrompt.includes('做旧古铜/黄铜') &&
      propRes.appliedPrompt.includes('战损划痕') &&
      propRes.appliedPrompt.includes('暗黑') &&
      propRes.appliedPrompt.includes('三视图') &&
      propRes.appliedPrompt.includes('①') &&
      propRes.appliedPrompt.includes('大幅重塑'),
    propRes.summaryNotes,
  )

  // 验证 1K / 2K / 4K 规格透传与 billing guard specKey 对齐
  const tmpResRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'asset-refine-v2-res-'))
  try {
    const projectId = 'v2-res-proj'
    const assetsDir = path.join(tmpResRoot, 'projects', projectId, 'assets')
    fs.mkdirSync(assetsDir, { recursive: true })
    const pngBuf = encodePngRgba(makeGradientRgba(16, 16, 'orig'), 16, 16)
    fs.writeFileSync(path.join(assetsDir, 'scene.png'), pngBuf)

    const recordedSpecs = []
    const resHandler = registerAssetRefineRoutes(null, {
      root: tmpResRoot,
      pickModel: () => ({
        entry: { key: 'apimart-img', model: 'gemini-2.5-flash-image-preview', label: 'Gemini Image' },
        provider: { id: 'apimart', kind: 'apimart', label: 'APIMart' },
      }),
      guardImage: ({ specKey }) => {
        recordedSpecs.push({ stage: 'guard', specKey })
        return { holdId: 'hold-v2', skipBilling: false }
      },
      finalizeImage: () => {},
      generateEditedImage: async ({ resolution, specKey }) => {
        recordedSpecs.push({ stage: 'upstream', resolution, specKey })
        return { bytes: pngBuf, ext: 'png' }
      },
    })
    const resApi = await startServer(async (req, res) => {
      await resHandler(req, res)
    })
    try {
      for (const targetRes of ['1K', '2K', '4K']) {
        const r = await fetch(`${resApi.baseUrl}/api/asset/refine`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            projectId,
            assetId: 'scene-v2',
            assetKind: 'scene',
            sourceImageUrl: `/project-assets/${projectId}/scene.png`,
            mode: 'preset',
            resolution: targetRes,
            structureStrength: 'balanced',
            sceneTuning: { colorTempK: 3200, timeWeather: ['golden_hour'] },
          }),
        })
        const j = await r.json()
        check(
          `v2.0 ${targetRes} 规格透传与 billing specKey 对齐`,
          r.status === 200 && j.ok === true && j.resolution === targetRes && j.specKey === targetRes,
          `res=${j.resolution}, specKey=${j.specKey}`,
        )
      }
      const guardSpecs = recordedSpecs.filter((x) => x.stage === 'guard').map((x) => x.specKey)
      check(
        'guardImage 收到完整的 1K/2K/4K specKey',
        guardSpecs.join(',') === '1K,2K,4K',
        guardSpecs.join(','),
      )
    } finally {
      await resApi.close()
    }
  } finally {
    fs.rmSync(tmpResRoot, { recursive: true, force: true })
  }
}

// =========================================================================
// 5. CSS 语义 Token 静态合规审计（零硬编码色值）
// =========================================================================
console.log('\n--- [5/5] 语义 Token 零硬编码色值静态审计 ---')

{
  const cssPath = path.resolve(process.cwd(), 'src/assetRefine/assetRefine.css')
  const cssRaw = fs.readFileSync(cssPath, 'utf8')
  const cssNoComments = cssRaw.replace(/\/\*[\s\S]*?\*\//g, '')
  const hexMatches = cssNoComments.match(/#[0-9a-fA-F]{3,8}\b/g) || []
  const funcColorMatches = cssNoComments.match(/\b(?:rgba?|hsla?|oklch|lab)\s*\(/gi) || []
  check(
    'src/assetRefine/assetRefine.css 零硬编码十六进制色值',
    hexMatches.length === 0,
    hexMatches.length ? `发现: ${hexMatches.join(', ')}` : '0 matches',
  )
  check(
    'src/assetRefine/assetRefine.css 零硬编码 rgb/rgba/hsl 色值',
    funcColorMatches.length === 0,
    funcColorMatches.length ? `发现: ${funcColorMatches.join(', ')}` : '0 matches',
  )
  check(
    'src/assetRefine/assetRefine.css 全面使用 var(--...) 语义 Token',
    cssNoComments.includes('var(--bg)') &&
      cssNoComments.includes('var(--panel)') &&
      cssNoComments.includes('var(--accent)') &&
      cssNoComments.includes('var(--text)') &&
      cssNoComments.includes('var(--line)'),
  )
}

console.log(`\n验收汇总：通过 ${passed} 项，失败 ${failed} 项`)
if (failed > 0) process.exit(1)
