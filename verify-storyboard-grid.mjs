/**
 * 分镜多宫格生成与智能切格全链路专项回归测试：
 *
 * 覆盖：
 * 1. 纯函数：强约束 Prompt 拼装（2×2 / 2×3 横竖 / 3×3）、像素级黑/白边框与内部网格线识别、无残留干净切格；
 * 2. 后端 HTTP 方案库 CRUD（/api/projects/:id/grid-plans）与项目间严格隔离；
 * 3. 多宫格出图（/api/storyboard-grid/generate）：接入本地 mock 上游（0 真实 API 费用）+ 计费守卫验证
 *    （余额不足 402 拦截、成功仅扣 1 次生图费用、上游失败自动冲正释放冻结）；
 * 4. 0 积分无损重切（/api/storyboard-grid/reslice）：拖动网格线与收边参数重新裁切、不扣费；
 * 5. 一键应用到画布（/api/storyboard-grid/apply）：新建连续分镜卡片 & 回填已有分镜首帧，且互不污染原方案；
 * 6. 创意会话 & Bots 3 个内置工具（list / save / update_grid_prompt_plan）在 studio-tools.mjs 与 bot-tools-catalog.mjs 的注册与真实调用；
 * 7. 主题样式审计：src/storyboardGrid.css 零硬编码色值（100% 语义 Token）。
 *
 * 跑法：node verify-storyboard-grid.mjs
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const ROOT = process.cwd()
const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-grid-verify-'))
const tmpProjects = path.join(tmpBase, 'projects')
const tmpMedia = path.join(tmpBase, 'media')
const tmpState = path.join(tmpBase, 'state')
fs.mkdirSync(tmpProjects, { recursive: true })
fs.mkdirSync(tmpMedia, { recursive: true })
fs.mkdirSync(tmpState, { recursive: true })

process.env.SB_PROJECTS_DIR = tmpProjects
process.env.SB_MEDIA_ROOT = tmpMedia
process.env.SB_STATE_ROOT = tmpState
process.env.SB_BILLING_REQUIRED = '0'

const {
  buildStoryboardGridPrompt,
  computeCellCrops,
  decodePngToRgb,
  detectAndSliceGridImage,
  detectGridSplitsFromRgb,
  encodePngRgb,
  gridDimensions,
} = await import('./server/storyboard-grid.mjs')
const { createProject, readProject } = await import('./server/db.mjs')
const { saveProjectImage } = await import('./server/media.mjs')

let passed = 0
function ok(label) {
  passed++
  console.log(`  ✓ ${label}`)
}

/** 构造带外边框与内部网格线的合成多宫格 PNG（每格纯色便于精确断言零边框残留） */
function makeSyntheticGridPng({
  cols,
  rows,
  cellW = 120,
  cellH = 80,
  outerBorder = 10,
  gutter = 8,
  borderRgb = [0, 0, 0],
  palette,
}) {
  const width = outerBorder * 2 + cols * cellW + (cols - 1) * gutter
  const height = outerBorder * 2 + rows * cellH + (rows - 1) * gutter
  const rgb = Buffer.alloc(width * height * 3)
  // 先全部填边框色
  for (let i = 0; i < width * height; i++) {
    rgb[i * 3] = borderRgb[0]
    rgb[i * 3 + 1] = borderRgb[1]
    rgb[i * 3 + 2] = borderRgb[2]
  }
  const colors =
    palette ||
    [
      [220, 40, 40],
      [40, 195, 60],
      [40, 90, 230],
      [230, 190, 30],
      [195, 50, 210],
      [35, 195, 200],
      [235, 115, 35],
      [130, 190, 50],
      [180, 90, 150],
    ]
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const [cr, cg, cb] = colors[(r * cols + c) % colors.length]
      const x0 = outerBorder + c * (cellW + gutter)
      const y0 = outerBorder + r * (cellH + gutter)
      for (let y = y0; y < y0 + cellH; y++) {
        for (let x = x0; x < x0 + cellW; x++) {
          const off = (y * width + x) * 3
          // 加入轻微纹理渐变，模拟真实画面避免被误判为纯色带
          const jitter = ((x + y) % 5) * 2
          rgb[off] = Math.min(255, cr + jitter)
          rgb[off + 1] = Math.min(255, cg + jitter)
          rgb[off + 2] = Math.min(255, cb + jitter)
        }
      }
    }
  }
  return { width, height, rgb, png: encodePngRgb(width, height, rgb), colors }
}

function assertSliceHasNoBorderAndMatchesColor(pngBuffer, expectedRgb, borderRgb) {
  const { width, height, rgb } = decodePngToRgb(pngBuffer)
  assert.ok(width >= 40 && height >= 30, `切片尺寸过小：${width}x${height}`)
  let borderHits = 0
  let matchHits = 0
  const total = width * height
  for (let i = 0; i < total; i++) {
    const r = rgb[i * 3]
    const g = rgb[i * 3 + 1]
    const b = rgb[i * 3 + 2]
    if (
      Math.abs(r - borderRgb[0]) <= 12 &&
      Math.abs(g - borderRgb[1]) <= 12 &&
      Math.abs(b - borderRgb[2]) <= 12
    ) {
      borderHits++
    }
    if (
      Math.abs(r - expectedRgb[0]) <= 24 &&
      Math.abs(g - expectedRgb[1]) <= 24 &&
      Math.abs(b - expectedRgb[2]) <= 24
    ) {
      matchHits++
    }
  }
  assert.equal(borderHits, 0, `切出单图残留了 ${borderHits} 个黑/白边框像素`)
  assert.ok(matchHits / total > 0.95, `切出单图色彩与目标格不符（匹配率 ${(matchHits / total).toFixed(2)}）`)
}

async function runTests() {
  console.log('\n[1/7] 纯函数：Prompt 拼装与智能像素切格（黑边 2×2 + 白边 2×3）')
  assert.deepEqual(gridDimensions('2x2', '16:9'), { layout: '2x2', aspect: '16:9', cols: 2, rows: 2, count: 4 })
  assert.deepEqual(gridDimensions('2×3', '16:9'), { layout: '2x3', aspect: '16:9', cols: 3, rows: 2, count: 6 })
  assert.deepEqual(gridDimensions('2x3', '9:16'), { layout: '2x3', aspect: '9:16', cols: 2, rows: 3, count: 6 })
  assert.deepEqual(gridDimensions('3x3', '16:9'), { layout: '3x3', aspect: '16:9', cols: 3, rows: 3, count: 9 })

  const prompt = buildStoryboardGridPrompt({
    layout: '2x2',
    aspect: '16:9',
    globalStyle: '赛博雨夜霓虹电影感',
    refAssets: [{ label: '林小橘' }, { label: '雨夜猫咖' }],
    cells: [
      { index: 1, shotSize: '远景', prompt: '霓虹雨夜街头猫咖外景' },
      { index: 2, shotSize: '中景', prompt: '女孩推门走入吧台', dialogue: '这里还营业吗？' },
    ],
  })
  assert.match(prompt, /2x2 storyboard grid/)
  assert.match(prompt, /NO text.*NO speech bubbles.*NO panel numbers/i)
  assert.match(prompt, /赛博雨夜霓虹电影感/)
  assert.match(prompt, /林小橘/)
  assert.match(prompt, /Panel 1 \(Row 1, Col 1\): \[远景\] 霓虹雨夜街头猫咖外景/)
  assert.match(prompt, /DO NOT draw text/)
  ok('强约束多宫格总 Prompt 拼装准确')

  createProject(tmpProjects, 'proj_grid_a', { title: '测试项目A', aspect: '16:9' })
  createProject(tmpProjects, 'proj_grid_b', { title: '测试项目B', aspect: '9:16' })

  // 2×2 黑边测试
  const synth2x2 = makeSyntheticGridPng({ cols: 2, rows: 2, outerBorder: 12, gutter: 10, borderRgb: [0, 0, 0] })
  const det2x2 = detectGridSplitsFromRgb({
    rgb: synth2x2.rgb,
    width: synth2x2.width,
    height: synth2x2.height,
    cols: 2,
    rows: 2,
  })
  assert.ok(det2x2.outerTrim.left >= 10 && det2x2.outerTrim.top >= 10, '应识别到四周黑色外边框')
  assert.ok(Math.abs(det2x2.x[0] - 0.5) < 0.02, `竖向分割线偏移过大：${det2x2.x[0]}`)
  assert.ok(Math.abs(det2x2.y[0] - 0.5) < 0.02, `横向分割线偏移过大：${det2x2.y[0]}`)
  assert.ok(det2x2.gutterPx >= 4, `应检测到内部黑色分割带半宽：${det2x2.gutterPx}`)

  const saved2x2 = saveProjectImage(ROOT, 'proj_grid_a', synth2x2.png, 'png', 'test-grid-2x2')
  const sliced2x2 = await detectAndSliceGridImage({
    appRoot: ROOT,
    projectId: 'proj_grid_a',
    fullImageUrl: saved2x2.url,
    layout: '2x2',
    aspect: '16:9',
    jobTag: 't2x2',
  })
  assert.equal(sliced2x2.slices.length, 4)
  for (let i = 0; i < 4; i++) {
    const filePath = path.join(tmpProjects, 'proj_grid_a', 'assets', path.basename(sliced2x2.slices[i].url))
    assertSliceHasNoBorderAndMatchesColor(fs.readFileSync(filePath), synth2x2.colors[i], [0, 0, 0])
  }
  ok('2×2 黑框多宫格自动去边切格，4 张单图零黑边残留')

  // 2×3 白边测试
  const synth2x3 = makeSyntheticGridPng({ cols: 3, rows: 2, outerBorder: 10, gutter: 8, borderRgb: [255, 255, 255] })
  const saved2x3 = saveProjectImage(ROOT, 'proj_grid_a', synth2x3.png, 'png', 'test-grid-2x3')
  const sliced2x3 = await detectAndSliceGridImage({
    appRoot: ROOT,
    projectId: 'proj_grid_a',
    fullImageUrl: saved2x3.url,
    layout: '2x3',
    aspect: '16:9',
    jobTag: 't2x3',
  })
  assert.equal(sliced2x3.slices.length, 6)
  for (let i = 0; i < 6; i++) {
    const filePath = path.join(tmpProjects, 'proj_grid_a', 'assets', path.basename(sliced2x3.slices[i].url))
    assertSliceHasNoBorderAndMatchesColor(fs.readFileSync(filePath), synth2x3.colors[i], [255, 255, 255])
  }
  ok('2×3 白框多宫格自动去边切格，6 张单图零白边残留')

  // computeCellCrops 越界防护
  const clamped = computeCellCrops({
    width: 400,
    height: 300,
    cols: 3,
    rows: 2,
    xSplits: [0.33, 0.335], // 故意靠得极近
    ySplits: [0.5],
    trimBorderPx: 4,
  })
  assert.equal(clamped.crops.length, 6)
  assert.ok(clamped.crops.every((c) => c.width >= 4 && c.height >= 4))
  ok('切格坐标越界与最小宽度保护正常')

  console.log('\n[2/7] 启动本地 mock 图像上游与真实服务端路由（server-build/app.mjs）')
  const appEntry = path.join(ROOT, 'server-build', 'app.mjs')
  assert.ok(fs.existsSync(appEntry), '缺少 server-build/app.mjs，请先运行 npm run build:server')
  const { createAppHandler } = await import(pathToFileURL(appEntry).href)

  let mockMode = 'ok'
  let mockCalls = 0
  const mockUpstream = http.createServer((req, res) => {
    if (req.url === '/v1/images/generations' && req.method === 'POST') {
      mockCalls++
      let raw = ''
      req.on('data', (c) => (raw += c))
      req.on('end', () => {
        res.setHeader('Content-Type', 'application/json')
        if (mockMode === 'fail') {
          res.statusCode = 500
          res.end(JSON.stringify({ error: { message: 'mock upstream boom' } }))
          return
        }
        res.end(
          JSON.stringify({
            data: [{ b64_json: synth2x2.png.toString('base64') }],
          }),
        )
      })
      return
    }
    res.statusCode = 404
    res.end()
  })
  await new Promise((r) => mockUpstream.listen(0, '127.0.0.1', r))
  const mockPort = mockUpstream.address().port

  const handler = createAppHandler({ root: ROOT })
  const appServer = http.createServer((req, res) => {
    handler(req, res, () => {
      res.statusCode = 404
      res.end('not found')
    })
  })
  await new Promise((r) => appServer.listen(0, '127.0.0.1', r))
  const baseUrl = `http://127.0.0.1:${appServer.address().port}`
  ok(`本地测试服务就绪（${baseUrl}，mock 上游端口 ${mockPort}）`)

  const api = async (method, urlPath, body, headers = {}) => {
    const r = await fetch(`${baseUrl}${urlPath}`, {
      method,
      headers: { ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...headers },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    })
    const json = await r.json().catch(() => ({}))
    return { status: r.status, json }
  }

  try {
    console.log('\n[3/7] 方案库 CRUD & 项目间严格隔离')
    const created = await api('POST', '/api/projects/proj_grid_a/grid-plans', {
      title: 'E01-猫咖潜入 4宫格',
      layout: '2x2',
      aspect: '16:9',
      source: 'creative',
      globalStyle: '赛博雨夜暗调霓虹',
      cells: [
        { index: 1, shotSize: '远景', prompt: '霓虹雨夜猫咖外景' },
        { index: 2, shotSize: '中景', prompt: '推门进入温暖吧台' },
        { index: 3, shotSize: '近景', prompt: '微皱眉头环顾四周' },
        { index: 4, shotSize: '特写', prompt: '高举怀表光线折射' },
      ],
    })
    assert.equal(created.status, 201)
    assert.equal(created.json.ok, true)
    const planId = created.json.plan.id
    assert.equal(created.json.plan.cells.length, 4)
    assert.equal(created.json.plan.source, 'creative')

    const listA = await api('GET', '/api/projects/proj_grid_a/grid-plans')
    assert.equal(listA.json.plans.length, 1)
    const listB = await api('GET', '/api/projects/proj_grid_b/grid-plans')
    assert.equal(listB.json.plans.length, 0, '项目 B 不应看到项目 A 的方案')

    // 增量更新第 3 格（不破坏其他格）
    const updated = await api('PUT', `/api/projects/proj_grid_a/grid-plans/${planId}`, {
      cells: [{ index: 3, shotSize: '特写', prompt: '窗边雨滴滑落特写' }],
      mergeCells: true,
    })
    assert.equal(updated.status, 200)
    assert.equal(updated.json.plan.cells[0].prompt, '霓虹雨夜猫咖外景')
    assert.equal(updated.json.plan.cells[2].shotSize, '特写')
    assert.equal(updated.json.plan.cells[2].prompt, '窗边雨滴滑落特写')
    ok('方案库 CRUD、局部单格更新与项目隔离验证通过')

    console.log('\n[4/7] 配置 mock 渠道 + 多宫格出图 / dryRun / 计费守卫 / 0 积分重切')
    process.env.BILLING_ADMIN_EMAIL = 'admin@grid-verify.local'
    process.env.ARK_API_KEY = 'mock-platform-ark-key-1234'
    const billingDb = await import('./server/billing/db.mjs')
    const billingWallet = await import('./server/billing/wallet.mjs')
    const billingAuth = await import('./server/billing/auth.mjs')
    billingDb.ensureBillingDb(ROOT)

    const adminReg = billingAuth.registerUser('admin@grid-verify.local', 'AdminPass123!')
    billingDb.getBillingDb()
      .prepare("UPDATE users SET email_verified_at = datetime('now'), role = 'admin' WHERE id = ?")
      .run(adminReg.userId)
    const adminLogin = billingAuth.loginUser('admin@grid-verify.local', 'AdminPass123!')
    const adminHeaders = { Cookie: `sb_session=${adminLogin.token}` }

    const memberReg = billingAuth.registerUser('member@grid-verify.local', 'MemberPass123!')
    billingDb.getBillingDb()
      .prepare("UPDATE users SET email_verified_at = datetime('now') WHERE id = ?")
      .run(memberReg.userId)
    const memberLogin = billingAuth.loginUser('member@grid-verify.local', 'MemberPass123!')
    const memberHeaders = { Cookie: `sb_session=${memberLogin.token}` }

    // 写入测试模型渠道：BYOK 渠道用于免费基础测试，平台托管渠道（apiKey 为空）用于真实计费守卫验证
    const putSettings = await api(
      'PUT',
      '/api/settings',
      {
        providers: [
          {
            id: 'mock-grid-byok',
            label: 'MockGridBYOK',
            kind: 'ark',
            baseUrl: `http://127.0.0.1:${mockPort}/v1`,
            apiKey: 'mock-byok-key-1234',
          },
          {
            id: 'mock-grid-managed',
            label: 'MockGridManaged',
            kind: 'ark',
            baseUrl: `http://127.0.0.1:${mockPort}/v1`,
            apiKey: '',
          },
        ],
        models: [
          {
            key: 'mock-grid-image',
            label: 'Mock Seedream BYOK',
            provider: 'mock-grid-byok',
            model: 'doubao-seedream-5-0-260128',
            cap: 'image',
            caps: ['image'],
          },
          {
            key: 'mock-grid-managed-image',
            label: 'Mock Seedream Platform',
            provider: 'mock-grid-managed',
            model: 'doubao-seedream-5-0-260128',
            cap: 'image',
            caps: ['image'],
          },
        ],
        defaults: { image: 'mock-grid-image' },
      },
      adminHeaders,
    )
    assert.equal(putSettings.status, 200, `写入测试设置失败：${JSON.stringify(putSettings.json)}`)

    const dry = await api('POST', '/api/storyboard-grid/generate', {
      projectId: 'proj_grid_a',
      planId,
      layout: '2x2',
      aspect: '16:9',
      modelKey: 'mock-grid-image',
      globalStyle: '赛博雨夜暗调霓虹',
      cells: updated.json.plan.cells,
      dryRun: true,
    })
    assert.equal(dry.status, 200)
    assert.equal(dry.json.dryRun, true)
    assert.equal(mockCalls, 0, 'dryRun 不应发起上游请求')

    // 真实走 mock 上游一次出图 + 智能切格
    const gen = await api('POST', '/api/storyboard-grid/generate', {
      projectId: 'proj_grid_a',
      planId,
      layout: '2x2',
      aspect: '16:9',
      modelKey: 'mock-grid-image',
      globalStyle: '赛博雨夜暗调霓虹',
      cells: updated.json.plan.cells,
      refImageUrls: [saved2x2.url],
    })
    assert.equal(gen.status, 200, `出图失败：${JSON.stringify(gen.json)}`)
    assert.equal(gen.json.ok, true)
    assert.equal(mockCalls, 1, '一次多宫格出图只应请求 1 次上游生图')
    assert.equal(gen.json.slices.length, 4)
    assert.ok(gen.json.gridJobId)
    assert.ok(gen.json.fullImageUrl.startsWith('/project-assets/proj_grid_a/'))
    ok('POST /api/storyboard-grid/generate 一次出图 + 智能切格成功')

    // 0 积分无损重切
    const callsBeforeReslice = mockCalls
    const reslice = await api('POST', '/api/storyboard-grid/reslice', {
      projectId: 'proj_grid_a',
      gridJobId: gen.json.gridJobId,
      xSplits: [0.48],
      ySplits: [0.52],
      trimBorderPx: 6,
    })
    assert.equal(reslice.status, 200)
    assert.equal(reslice.json.ok, true)
    assert.equal(reslice.json.creditsCharged, 0)
    assert.equal(reslice.json.detectedSplits.x[0], 0.48)
    assert.equal(reslice.json.detectedSplits.y[0], 0.52)
    assert.equal(reslice.json.slices.length, 4)
    assert.equal(mockCalls, callsBeforeReslice, '重切不应再次调用生图模型')
    ok('POST /api/storyboard-grid/reslice 0 积分无损重切通过')

    // 计费守卫验证：平台托管渠道（mock-grid-managed-image）下，余额为 0 被 402 拦截，充值后扣 1 次，失败自动冲正
    const blocked = await api(
      'POST',
      '/api/storyboard-grid/generate',
      {
        projectId: 'proj_grid_a',
        layout: '2x2',
        aspect: '16:9',
        modelKey: 'mock-grid-managed-image',
        cells: updated.json.plan.cells,
      },
      memberHeaders,
    )
    assert.equal(blocked.status, 402, `余额不足应返回 402，实际 ${blocked.status}: ${JSON.stringify(blocked.json)}`)

    // 充值 50 积分 → 正常出图并只扣 1 次
    billingWallet.creditWallet(memberReg.userId, 50, 'gift', 'verify', `grant_${memberReg.userId}`, {
      reason: 'verify_grid',
    })
    const balBefore = billingWallet.getWalletSummary(memberReg.userId).credits
    const paidGen = await api(
      'POST',
      '/api/storyboard-grid/generate',
      {
        projectId: 'proj_grid_a',
        layout: '2x2',
        aspect: '16:9',
        modelKey: 'mock-grid-managed-image',
        cells: updated.json.plan.cells,
      },
      memberHeaders,
    )
    assert.equal(paidGen.status, 200, `充值后出图应成功：${JSON.stringify(paidGen.json)}`)
    const balAfter = billingWallet.getWalletSummary(memberReg.userId).credits
    assert.ok(balAfter < balBefore, `出图成功后应扣减积分（before=${balBefore}, after=${balAfter}）`)

    // 重切不扣会员积分
    const reslicePaid = await api(
      'POST',
      '/api/storyboard-grid/reslice',
      {
        projectId: 'proj_grid_a',
        gridJobId: paidGen.json.gridJobId,
        xSplits: [0.5],
        ySplits: [0.5],
        trimBorderPx: 4,
      },
      memberHeaders,
    )
    assert.equal(reslicePaid.status, 200)
    assert.equal(billingWallet.getWalletSummary(memberReg.userId).credits, balAfter, '无损重切必须 0 积分消耗')

    // 上游失败 → 自动冲正，余额不变且冻结为 0
    mockMode = 'fail'
    const balBeforeFail = billingWallet.getWalletSummary(memberReg.userId).credits
    const failedGen = await api(
      'POST',
      '/api/storyboard-grid/generate',
      {
        projectId: 'proj_grid_a',
        layout: '2x2',
        aspect: '16:9',
        modelKey: 'mock-grid-managed-image',
        cells: updated.json.plan.cells,
      },
      memberHeaders,
    )
    assert.ok(failedGen.status >= 500)
    const walletAfterFail = billingWallet.getWalletSummary(memberReg.userId)
    assert.equal(walletAfterFail.credits, balBeforeFail, '上游生图失败后应自动释放冻结余额')
    assert.equal(walletAfterFail.hold_micro, 0, '失败后冻结余额应归零')
    mockMode = 'ok'
    ok('计费守卫全覆盖（余额不足 402 / 成功扣 1 次 / 0 积分重切 / 失败自动冲正）')

    console.log('\n[5/7] 一键应用到画布（新建连续分镜 & 回填已有分镜首帧，不污染原方案）')
    const applyNew = await api('POST', '/api/storyboard-grid/apply', {
      projectId: 'proj_grid_a',
      episode: 1,
      mode: 'create_new',
      mappings: reslice.json.slices.map((sl, i) => ({
        cellIndex: sl.index,
        imageUrl: sl.url,
        prompt: updated.json.plan.cells[i].prompt,
        shotSize: updated.json.plan.cells[i].shotSize,
      })),
    })
    assert.equal(applyNew.status, 200)
    assert.equal(applyNew.json.appliedCount, 4)
    assert.deepEqual(applyNew.json.shotIds, ['E01-S01', 'E01-S02', 'E01-S03', 'E01-S04'])

    const projAfterNew = readProject(tmpProjects, 'proj_grid_a')
    assert.equal(projAfterNew.shots.length, 4)
    assert.equal(projAfterNew.shots[0].keyframe, reslice.json.slices[0].url)
    assert.equal(projAfterNew.shots[2].size, '特写')

    // 回填已有分镜首帧（不覆盖原提示词）
    const applyFill = await api('POST', '/api/storyboard-grid/apply', {
      projectId: 'proj_grid_a',
      episode: 1,
      mode: 'fill_existing',
      mappings: [
        {
          cellIndex: 1,
          shotId: 'E01-S01',
          imageUrl: gen.json.slices[0].url,
          prompt: '不应覆盖的提示词',
          updatePrompt: false,
        },
      ],
    })
    assert.equal(applyFill.status, 200)
    assert.equal(applyFill.json.appliedCount, 1)
    const projAfterFill = readProject(tmpProjects, 'proj_grid_a')
    const s1 = projAfterFill.shots.find((s) => s.id === 'E01-S01')
    assert.equal(s1.keyframe, gen.json.slices[0].url)
    assert.equal(s1.keyframe_prompt, '霓虹雨夜猫咖外景', 'updatePrompt=false 时应保留原分镜提示词')
    // 原方案库不受影响
    const planStillIntact = await api('GET', `/api/projects/proj_grid_a/grid-plans/${planId}`)
    assert.equal(planStillIntact.json.plan.cells[0].prompt, '霓虹雨夜猫咖外景')
    ok('新建连续分镜 & 回填首帧落盘正确且与原方案互不污染')

    console.log('\n[6/7] 创意会话 & Bots 3 个内置工具注册与端到端调用')
    const studioToolsPath = path.join(ROOT, 'server-build', 'studio-tools.mjs')
    assert.ok(fs.existsSync(studioToolsPath), '缺少 server-build/studio-tools.mjs')
    const studioToolsMod = await import(pathToFileURL(studioToolsPath).href)
    const origFetch = globalThis.fetch
    globalThis.fetch = (input, init) => {
      const target = typeof input === 'string' && input.startsWith('/') ? `${baseUrl}${input}` : input
      return origFetch(target, init)
    }
    try {
      const platformTools = studioToolsMod.createBuiltinPlatformTools({
        projectName: 'proj_grid_b',
        epNo: 1,
        sessionId: 'group:g1:bot:director',
      })
      const byName = new Map(platformTools.map((t) => [t.name, t]))
      for (const reqName of ['list_grid_prompt_plans', 'save_grid_prompt_plan', 'update_grid_prompt_plan']) {
        assert.ok(byName.has(reqName), `createBuiltinPlatformTools 缺少工具：${reqName}`)
      }

      const saveRes = await byName.get('save_grid_prompt_plan').run({
        title: 'Bots 屋顶追逐 6宫格',
        layout: '2x3',
        aspect: '9:16',
        globalStyle: '港风霓虹高对比',
        cells: [
          { index: 1, shotSize: '远景', prompt: '高楼天台俯拍雨夜' },
          { index: 2, shotSize: '中景', prompt: '主角跃过霓虹灯牌' },
        ],
      })
      assert.equal(saveRes.ok, true)
      assert.equal(saveRes.source, 'bots', 'Bots 会话调用应自动标记 source=bots')
      assert.equal(saveRes.cellCount, 6)

      const updRes = await byName.get('update_grid_prompt_plan').run({
        planId: saveRes.planId,
        cells: [{ index: 2, shotSize: '特写', prompt: '雨水溅在霓虹灯牌上特写' }],
      })
      assert.equal(updRes.ok, true)
      assert.equal(updRes.plan.cells[1].shotSize, '特写')
      assert.equal(updRes.plan.cells[0].prompt, '高楼天台俯拍雨夜')

      const listRes = await byName.get('list_grid_prompt_plans').run({})
      assert.equal(listRes.ok, true)
      assert.equal(listRes.total, 1)
      assert.equal(listRes.plans[0].title, 'Bots 屋顶追逐 6宫格')
    } finally {
      globalThis.fetch = origFetch
    }

    const { listBotPlatformTools } = await import('./server/bot-tools-catalog.mjs')
    const botCatalog = await listBotPlatformTools(ROOT)
    const botIds = new Set(botCatalog.map((t) => t.id))
    for (const reqName of ['list_grid_prompt_plans', 'save_grid_prompt_plan', 'update_grid_prompt_plan']) {
      assert.ok(botIds.has(reqName), `Bot 工具目录缺少：${reqName}`)
    }

    // 删除方案收尾
    const delRes = await api('DELETE', `/api/projects/proj_grid_a/grid-plans/${planId}`)
    assert.equal(delRes.status, 200)
    assert.equal((await api('GET', '/api/projects/proj_grid_a/grid-plans')).json.plans.length, 0)
    ok('创意会话 & Bots 3 个内置工具注册与全流程调用通过')

    console.log('\n[7/7] UI 样式审计：零硬编码色值（100% ChatGPT Dark / Light 语义 Token）')
    const cssText = fs.readFileSync(path.join(ROOT, 'src', 'storyboardGrid.css'), 'utf8')
    const hardcodedColors = cssText.match(/(#[0-9a-fA-F]{3,8}\b|rgba?\s*\([^)]+\)|hsla?\s*\([^)]+\))/g) || []
    assert.deepEqual(hardcodedColors, [], `src/storyboardGrid.css 存在硬编码色值：${hardcodedColors.join(', ')}`)
    ok('src/storyboardGrid.css 零硬编码色值，100% 遵循语义 Token')
  } finally {
    await new Promise((r) => appServer.close(r))
    await new Promise((r) => mockUpstream.close(r))
    fs.rmSync(tmpBase, { recursive: true, force: true })
  }

  console.log(`\n✅ verify-storyboard-grid 全部通过（${passed} 项断言组）`)
}

runTests().catch((err) => {
  console.error('\n❌ verify-storyboard-grid 失败：', err)
  try {
    fs.rmSync(tmpBase, { recursive: true, force: true })
  } catch {
    /* ignore */
  }
  process.exit(1)
})
