/**
 * Item 970 端到端专项回归测试：
 * 全平台生图 1K / 2K / 4K 规格选择 + 后端透传 + 渠道分档计费三方 100% 一一对齐。
 *
 * 覆盖清单（全程零付费调用，本地隔离 SQLite + Mock APIMart/Ark 上游 HTTP 服务）：
 * 1. server/image-resolution.mjs：分辨率归一化、非法值拦截、全画幅（含 21:9）像素表、Ark Seedream 4.5 最低 2K 夹取；
 * 2. server/apimart.mjs：buildImagePayload 严格透传 resolution / quality；
 * 3. server/billing/apib-pricing-sync.mjs：1MP~16MP / 1K@low|medium / flare@1K|2K|4K / 1K-LONG / 无 default_price 复合分档解析；
 * 4. server/billing/price-catalog.mjs：lookupPriceRule & estimateImageBreakdown 禁止高规格缺失时静默回退 1K/default；
 * 5. server/model-meta.mjs：pricingByCap.image.bySpec / supportedSpecs / defaultSpec 精确输出；
 * 6. 全 4 条后端生图路由（/api/seedream、/api/storyboard-grid/generate、/api/character/face-refine、/api/asset/refine）
 *    APIMart & Ark 双渠道端到端三方对齐断言：
 *    「前端所选规格 === 上游实际请求规格（resolution / WxH 像素）=== 计费预扣/实扣 usage_events.spec_key & 积分金额」；
 * 7. 前端 src/pricing.ts（esbuild 打包实跑）：resolveImageModelSpecs / coerceImageResolution / estimateImageCreditsFromSettings 与后端 100% 对齐；
 * 8. src/imageResolutionSelect.css 语义 Token 零硬编码色值静态审计。
 *
 * 运行方式：node verify-image-resolution-item970.mjs
 */

import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import http from 'node:http'
import { execFileSync } from 'node:child_process'
import { DatabaseSync } from 'node:sqlite'

import {
  RATIO_SIZE_BY_RESOLUTION,
  normalizeImageResolution,
  parseImageResolutionInput,
  pixelSizeForRatioAndResolution,
  resolveImageRequestSpec,
} from './server/image-resolution.mjs'
import { buildImagePayload } from './server/apimart.mjs'
import {
  normalizeImageSpecFromApibKey,
  parseApibPricingPayload,
  applyApibPricingRules,
} from './server/billing/apib-pricing-sync.mjs'
import { openBillingDbFile } from './server/billing/db.mjs'
import {
  seedPriceCatalogIfEmpty,
  lookupPriceRule,
  estimateImageBreakdown,
  listPriceRules,
} from './server/billing/price-catalog.mjs'
import { resolveModelPricing } from './server/model-meta.mjs'
import { encodePngRgba } from './server/face-refine-blend.mjs'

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

function makeSolidPng(w, h, r = 90, g = 140, b = 210) {
  const rgba = new Uint8Array(w * h * 4)
  for (let i = 0; i < w * h; i++) {
    rgba[i * 4] = r
    rgba[i * 4 + 1] = g
    rgba[i * 4 + 2] = b
    rgba[i * 4 + 3] = 255
  }
  return encodePngRgba(rgba, w, h)
}

// =========================================================================
// 1. 统一规格协议与像素表断言
// =========================================================================
console.log('\n--- [1/7] server/image-resolution.mjs 统一协议断言 ---')
{
  check('normalizeImageResolution 识别 1k/2K/4k 与像素尺寸',
    normalizeImageResolution('1k') === '1K' &&
    normalizeImageResolution('2K') === '2K' &&
    normalizeImageResolution('4k') === '4K' &&
    normalizeImageResolution('1280x720') === '1K' &&
    normalizeImageResolution('2560x1440') === '2K' &&
    normalizeImageResolution('3840x2160') === '4K' &&
    normalizeImageResolution('default') === '',
  )
  const badRes = parseImageResolutionInput('3K')
  check('parseImageResolutionInput 拒绝非法分辨率 3K', badRes.ok === false && /3K/.test(badRes.error || ''))
  check('全画幅 21:9 像素统一无漂移',
    RATIO_SIZE_BY_RESOLUTION['1K']['21:9'] === '1512x648' &&
    RATIO_SIZE_BY_RESOLUTION['2K']['21:9'] === '3024x1296' &&
    RATIO_SIZE_BY_RESOLUTION['4K']['21:9'] === '4032x1728',
  )
  check('pixelSizeForRatioAndResolution 1K/2K/4K 动态映射',
    pixelSizeForRatioAndResolution('16:9', '1K') === '1280x720' &&
    pixelSizeForRatioAndResolution('16:9', '2K') === '2560x1440' &&
    pixelSizeForRatioAndResolution('16:9', '4K') === '3840x2160',
  )

  const api2k = resolveImageRequestSpec({ providerKind: 'apimart', model: 'seedream-5-0-pro', ratio: '16:9', resolution: '2K' })
  check('APIMart 2K 单一事实源', api2k.apimartResolution === '2K' && api2k.billingSpecKey === '2K')

  const ark1k = resolveImageRequestSpec({ providerKind: 'ark', model: 'seedream-5-0-pro', ratio: '16:9', resolution: '1K' })
  check('Ark 1K 像素与计费 specKey 严格一致', ark1k.pixelSize === '1280x720' && ark1k.billingSpecKey === '1K')

  const ark4k = resolveImageRequestSpec({ providerKind: 'ark', model: 'seedream-5-0-pro', ratio: '16:9', resolution: '4K' })
  check('Ark 4K 像素与计费 specKey 严格一致', ark4k.pixelSize === '3840x2160' && ark4k.billingSpecKey === '4K')

  const ark45Clamp = resolveImageRequestSpec({ providerKind: 'ark', model: 'doubao-seedream-4-5', ratio: '16:9', resolution: '1K' })
  check(
    'Ark Seedream 4.5 最低 2K 夹取同步作用到像素与计费 specKey',
    ark45Clamp.clamped === true &&
      ark45Clamp.effectiveResolution === '2K' &&
      ark45Clamp.pixelSize === '2560x1440' &&
      ark45Clamp.billingSpecKey === '2K',
  )

  const p = buildImagePayload({ model: 'seedream-5-5', prompt: 'neon city', ratio: '9:16', resolution: '4K', quality: 'medium' })
  check('buildImagePayload 透传 resolution=4K & quality=medium', p.size === '9:16' && p.resolution === '4K' && p.quality === 'medium')
}

// =========================================================================
// 2. apib-pricing-sync.mjs 复合分档键解析断言
// =========================================================================
console.log('\n--- [2/7] apib-pricing-sync.mjs 复合分档键解析断言 ---')
{
  check('normalizeImageSpecFromApibKey 解析 1MP/2MP/4MP/16MP',
    normalizeImageSpecFromApibKey('1MP') === '1K' &&
    normalizeImageSpecFromApibKey('2MP') === '2K' &&
    normalizeImageSpecFromApibKey('3MP') === '2K' &&
    normalizeImageSpecFromApibKey('4MP') === '4K' &&
    normalizeImageSpecFromApibKey('16MP') === '4K',
  )
  check('normalizeImageSpecFromApibKey 解析复合键 @low/@medium/flare@/-LONG/0.5K',
    normalizeImageSpecFromApibKey('1K@low') === '1K' &&
    normalizeImageSpecFromApibKey('1K@medium') === '1K' &&
    normalizeImageSpecFromApibKey('2K@medium') === '2K' &&
    normalizeImageSpecFromApibKey('flare@1K') === '1K' &&
    normalizeImageSpecFromApibKey('flare@2K') === '2K' &&
    normalizeImageSpecFromApibKey('flare@4K') === '4K' &&
    normalizeImageSpecFromApibKey('1K-LONG') === '1K' &&
    normalizeImageSpecFromApibKey('2K-LONG') === '2K' &&
    normalizeImageSpecFromApibKey('0.5K') === '0.5K',
  )

  const mockApibPayload = {
    data: {
      models: {
        image: [
          {
            id: 'grok-imagine-image-2.0',
            default_price: { after_discount: 0.057 },
            fixed_prices: {
              unit: 'usd_per_image',
              items: [
                { key: '1K@low', after_discount: 0.038 },
                { key: '1K@medium', after_discount: 0.057 },
                { key: '2K@low', after_discount: 0.057 },
                { key: '2K@medium', after_discount: 0.076 },
              ],
            },
          },
          {
            id: 'gpt-image-2.5-ext',
            default_price: { after_discount: 0.02 },
            fixed_prices: {
              unit: 'usd_per_image',
              items: [
                { key: 'flare@1K', after_discount: 0.02 },
                { key: 'flare@2K', after_discount: 0.04 },
                { key: 'flare@4K', after_discount: 0.08 },
              ],
            },
          },
          {
            id: 'flux-2-flex',
            // 故意无 default_price，验证自动补齐 default 防掉入通配符 '*'
            fixed_prices: {
              unit: 'usd_per_image',
              items: [
                { key: '1MP', after_discount: 0.06 },
                { key: '2MP', after_discount: 0.12 },
                { key: '4MP', after_discount: 0.24 },
              ],
            },
          },
          {
            id: 'kling-v4-image',
            default_price: { after_discount: 0.0571 },
            fixed_prices: {
              unit: 'usd_per_image',
              items: [
                { key: '2K', after_discount: 0.0571 },
                { key: '4K', after_discount: 0.0857 },
              ],
            },
          },
        ],
      },
    },
  }

  const parsed = parseApibPricingPayload(mockApibPayload)
  const findRule = (mk, sp) => parsed.find((r) => r.model_key === mk && r.spec_key === sp)

  check('grok-imagine-image-2.0 同档取高价防倒挂（1K=0.57, 2K=0.76 Credits）',
    findRule('grok-imagine-image-2.0', '1K')?.upstream_unit_micro === 570_000 &&
    findRule('grok-imagine-image-2.0', '2K')?.upstream_unit_micro === 760_000,
    JSON.stringify([findRule('grok-imagine-image-2.0', '1K')?.upstream_unit_micro, findRule('grok-imagine-image-2.0', '2K')?.upstream_unit_micro]),
  )
  check('gpt-image-2.5-ext flare@1K/2K/4K 完整入库',
    findRule('gpt-image-2.5-ext', '1K')?.upstream_unit_micro === 200_000 &&
    findRule('gpt-image-2.5-ext', '2K')?.upstream_unit_micro === 400_000 &&
    findRule('gpt-image-2.5-ext', '4K')?.upstream_unit_micro === 800_000,
  )
  check('flux-2-flex 无 default_price 时自动补齐 default 与 1K/2K/4K',
    findRule('flux-2-flex', '1K')?.upstream_unit_micro === 600_000 &&
    findRule('flux-2-flex', '2K')?.upstream_unit_micro === 1_200_000 &&
    findRule('flux-2-flex', '4K')?.upstream_unit_micro === 2_400_000 &&
    findRule('flux-2-flex', 'default')?.upstream_unit_micro === 600_000,
  )

  // =========================================================================
  // 3. price-catalog.mjs 高规格防倒挂回退 & model-meta.mjs bySpec 输出
  // =========================================================================
  console.log('\n--- [3/7] price-catalog.mjs 防倒挂回退 & model-meta.mjs 图像 bySpec 断言 ---')
  const unitTmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-item970-unit-'))
  try {
    const unitDb = path.join(unitTmp, 'billing.sqlite')
    process.env.BILLING_DB_PATH = unitDb
    process.env.SB_IGNORE_DOTENV = '1'
    openBillingDbFile(unitDb)
    seedPriceCatalogIfEmpty()
    applyApibPricingRules(parsed)

    // seedream-5-0-pro 只有 default/1K (0.36) 和 2K (0.72)，没有 4K
    const s1k = estimateImageBreakdown('seedream-5-0-pro', 1, '1K', { providerKind: 'apimart' })
    const s2k = estimateImageBreakdown('seedream-5-0-pro', 1, '2K', { providerKind: 'apimart' })
    const s4k = estimateImageBreakdown('seedream-5-0-pro', 1, '4K', { providerKind: 'apimart' })
    check(
      'seedream-5-0-pro 缺失 4K 规则时禁止静默回退 1K（必须严格高于 2K）',
      Math.abs(s1k.total_charged - 0.432) < 1e-6 &&
        Math.abs(s2k.total_charged - 0.864) < 1e-6 &&
        s4k.total_charged > s2k.total_charged &&
        s4k.total_charged >= 1.25,
      `1K=${s1k.total_charged}, 2K=${s2k.total_charged}, 4K=${s4k.total_charged}`,
    )

    // lookupPriceRule 直接查询 4K 也不得回落到本模型 default (0.36)
    const rule4k = lookupPriceRule('image', 'seedream-5-0-pro', 'image', '4K', { providerKind: 'apimart' })
    check(
      'lookupPriceRule 查询缺失高规格 4K 时跳过本模型 default，命中 4K 保底规则',
      Boolean(rule4k) && rule4k.spec_key === '4K' && rule4k.upstream_unit_micro >= 1_000_000,
      JSON.stringify(rule4k && { model: rule4k.model_key, spec: rule4k.spec_key, micro: rule4k.upstream_unit_micro }),
    )

    // gpt-image-1 仅有 default (0.80)，请求 2K 不得低于 default (0.96)
    const gptDef = estimateImageBreakdown('gpt-image-1', 1, 'default', { providerKind: 'openai' })
    const gpt2k = estimateImageBreakdown('gpt-image-1', 1, '2K', { providerKind: 'openai' })
    check(
      '高价单档模型 gpt-image-1 请求 2K 不得倒挂低于 default',
      gpt2k.total_charged > gptDef.total_charged,
      `default=${gptDef.total_charged}, 2K=${gpt2k.total_charged}`,
    )

    // 显式通配符 */1K 已补齐
    const wild1k = lookupPriceRule('image', 'brand-new-model-z', 'image', '1K')
    check('SEED_ROWS 已补齐 image/*/1K 通配符规则', wild1k?.model_key === '*' && wild1k?.spec_key === '1K')

    // model-meta.mjs 输出图像 bySpec 与 supportedSpecs
    const rules = listPriceRules({ enabled: true })
    const metaSeedream = resolveModelPricing(
      { key: 'apimart-img-s5', model: 'seedream-5-0-pro', cap: 'image', caps: ['image', 'view'] },
      { id: 'apimart', kind: 'apimart', apiKey: '' },
      { priceRules: rules },
    )
    check(
      'model-meta.mjs 为 seedream-5-0-pro 输出精确 supportedSpecs=[1K,2K] 与 bySpec',
      JSON.stringify(metaSeedream?.pricingByCap?.image?.supportedSpecs) === '["1K","2K"]' &&
        Math.abs(metaSeedream?.pricingByCap?.image?.bySpec?.['1K'] - 0.432) < 1e-6 &&
        Math.abs(metaSeedream?.pricingByCap?.image?.bySpec?.['2K'] - 0.864) < 1e-6 &&
        metaSeedream?.pricingByCap?.image?.bySpec?.['4K'] === undefined,
      JSON.stringify(metaSeedream?.pricingByCap?.image),
    )

    const metaKling = resolveModelPricing(
      { key: 'apimart-kling-img', model: 'kling-v4-image', cap: 'image', caps: ['image'] },
      { id: 'apimart', kind: 'apimart', apiKey: '' },
      { priceRules: rules },
    )
    check(
      'model-meta.mjs 为无 1K 档的 kling-v4-image 输出 supportedSpecs=[2K,4K] 且 defaultSpec=2K',
      JSON.stringify(metaKling?.pricingByCap?.image?.supportedSpecs) === '["2K","4K"]' &&
        metaKling?.pricingByCap?.image?.defaultSpec === '2K',
      JSON.stringify(metaKling?.pricingByCap?.image),
    )

    const metaArk45 = resolveModelPricing(
      { key: 'ark-s45', model: 'doubao-seedream-4-5', cap: 'image', caps: ['image'] },
      { id: 'ark', kind: 'ark', apiKey: '' },
      { priceRules: rules },
    )
    check(
      'model-meta.mjs 为 Ark Seedream 4.5 输出 supportedSpecs=[2K,4K]（过滤 1K）',
      JSON.stringify(metaArk45?.pricingByCap?.image?.supportedSpecs) === '["2K","4K"]',
      JSON.stringify(metaArk45?.pricingByCap?.image),
    )

    // =========================================================================
    // 4. 前端 src/pricing.ts 与后端分档价格一致性（esbuild 实跑）
    // =========================================================================
    console.log('\n--- [4/7] 前端 src/pricing.ts 分档估算与模型收敛断言 ---')
    const feOut = path.join(unitTmp, 'fe-pricing.mjs')
    execFileSync(
      'npx',
      [
        'esbuild',
        'src/pricing.ts',
        '--bundle',
        '--platform=node',
        '--format=esm',
        `--outfile=${feOut}`,
      ],
      { cwd: process.cwd(), stdio: 'pipe' },
    )
    const fePricing = await import(feOut)
    const mockSettings = {
      providers: [{ id: 'apimart', label: 'APIMart', kind: 'apimart' }],
      defaults: { image: 'apimart-img-s5', view: 'apimart-img-s5' },
      models: [
        {
          key: 'apimart-img-s5',
          label: 'Seedream 5.0 Pro',
          cap: 'image',
          caps: ['image', 'view'],
          provider: 'apimart',
          model: 'seedream-5-0-pro',
          pricingByCap: metaSeedream.pricingByCap,
          pricing: metaSeedream.pricing,
        },
        {
          key: 'apimart-kling-img',
          label: 'Kling v4 Image',
          cap: 'image',
          caps: ['image'],
          provider: 'apimart',
          model: 'kling-v4-image',
          pricingByCap: metaKling.pricingByCap,
          pricing: metaKling.pricing,
        },
      ],
    }

    const fe1k = fePricing.estimateImageCreditsFromSettings(mockSettings, 1, { modelKey: 'apimart-img-s5', resolution: '1K' })
    const fe2k = fePricing.estimateImageCreditsFromSettings(mockSettings, 1, { modelKey: 'apimart-img-s5', resolution: '2K' })
    const fe2kTwo = fePricing.estimateImageCreditsFromSettings(mockSettings, 2, { modelKey: 'apimart-img-s5', resolution: '2K' })
    check(
      '前端 estimateImageCreditsFromSettings 与后端 1K/2K 分档精确一致',
      Math.abs(fe1k.credits - 0.432) < 1e-6 &&
        Math.abs(fe2k.credits - 0.864) < 1e-6 &&
        Math.abs(fe2kTwo.credits - 1.728) < 1e-6,
      `1K=${fe1k.credits}, 2K=${fe2k.credits}, 2Kx2=${fe2kTwo.credits}`,
    )

    const feSpecsKling = fePricing.resolveImageModelSpecs(mockSettings, { modelKey: 'apimart-kling-img' })
    check(
      '前端 resolveImageModelSpecs 动态识别 kling-v4-image 仅支持 2K/4K 且 1K 自动收敛至 2K',
      JSON.stringify(feSpecsKling.supportedSpecs) === '["2K","4K"]' &&
        fePricing.coerceImageResolution('1K', feSpecsKling.supportedSpecs, feSpecsKling.defaultSpec) === '2K',
      JSON.stringify(feSpecsKling.supportedSpecs),
    )

    const feSpecsS5 = fePricing.resolveImageModelSpecs(mockSettings, { modelKey: 'apimart-img-s5' })
    check(
      '前端 coerceImageResolution 切回 seedream-5-0-pro 时 4K 自动收敛至 2K',
      fePricing.coerceImageResolution('4K', feSpecsS5.supportedSpecs, feSpecsS5.defaultSpec) === '2K',
    )
  } finally {
    fs.rmSync(unitTmp, { recursive: true, force: true })
  }
}

// =========================================================================
// 5-6. 全 4 条后端路由端到端 HTTP 三方对齐测试（APIMart + Ark 双渠道）
// =========================================================================
console.log('\n--- [5/7] 全部 4 条后端生图路由端到端三方对齐测试（本地 Mock 上游）---')
{
  const e2eTmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-item970-e2e-'))
  const tmpProjects = path.join(e2eTmp, 'projects')
  const tmpMedia = path.join(e2eTmp, 'media')
  const tmpState = path.join(e2eTmp, 'state')
  fs.mkdirSync(tmpProjects, { recursive: true })
  fs.mkdirSync(tmpMedia, { recursive: true })
  fs.mkdirSync(tmpState, { recursive: true })

  // 准备项目底图（供 face-refine 与 asset-refine 使用）
  const projName = 'item970-demo'
  const projAssets = path.join(tmpProjects, projName, 'assets')
  fs.mkdirSync(projAssets, { recursive: true })
  const srcPng = makeSolidPng(96, 96, 60, 110, 180)
  fs.writeFileSync(path.join(projAssets, 'source.png'), srcPng)
  // 项目 project.json（供 storyboard-grid 使用）
  fs.writeFileSync(
    path.join(tmpProjects, projName, 'project.json'),
    JSON.stringify({ name: projName, aspect: '16:9', shots: [], characters: [], designs: [] }),
  )

  const outPng1k = makeSolidPng(128, 72, 120, 180, 90)
  const outPng2k = makeSolidPng(256, 144, 180, 120, 90)

  const capturedApimart = []
  const capturedArk = []

  const mockUpstream = http.createServer(async (req, res) => {
    const chunks = []
    for await (const c of req) chunks.push(c)
    const raw = Buffer.concat(chunks).toString('utf8')
    const urlPath = String(req.url || '').split('?')[0]

    if (urlPath === '/apimart/v1/uploads/images' && req.method === 'POST') {
      res.setHeader('Content-Type', 'application/json')
      res.end(JSON.stringify({ url: `http://127.0.0.1:${mockPort}/cdn/uploaded.png` }))
      return
    }
    if (urlPath === '/apimart/v1/images/generations' && req.method === 'POST') {
      const body = JSON.parse(raw)
      capturedApimart.push(body)
      res.setHeader('Content-Type', 'application/json')
      res.end(JSON.stringify({ code: 200, data: [{ status: 'submitted', task_id: `task_${capturedApimart.length}` }] }))
      return
    }
    if (urlPath.startsWith('/apimart/v1/tasks/') && req.method === 'GET') {
      res.setHeader('Content-Type', 'application/json')
      // 故意不返回 upstream actual cost，迫使后端走第 2 层目录结算，以严格验证 spec_key 与分档单价！
      res.end(
        JSON.stringify({
          code: 200,
          data: {
            status: 'completed',
            progress: 100,
            result: { images: [{ url: [`http://127.0.0.1:${mockPort}/cdn/out-2k.png`] }] },
          },
        }),
      )
      return
    }
    if (urlPath === '/ark/v3/images/generations' && req.method === 'POST') {
      const body = JSON.parse(raw)
      capturedArk.push(body)
      res.setHeader('Content-Type', 'application/json')
      res.end(JSON.stringify({ data: [{ b64_json: outPng1k.toString('base64') }] }))
      return
    }
    if (urlPath.startsWith('/cdn/') && req.method === 'GET') {
      res.setHeader('Content-Type', 'image/png')
      res.end(outPng2k)
      return
    }
    res.statusCode = 404
    res.end('not found')
  })

  await new Promise((resolve) => mockUpstream.listen(0, '127.0.0.1', resolve))
  const mockPort = mockUpstream.address().port
  const mockBase = `http://127.0.0.1:${mockPort}`

  // 切换到隔离环境变量
  const envBackup = {
    SB_PROJECTS_DIR: process.env.SB_PROJECTS_DIR,
    SB_MEDIA_ROOT: process.env.SB_MEDIA_ROOT,
    SB_STATE_ROOT: process.env.SB_STATE_ROOT,
    BILLING_DB_PATH: process.env.BILLING_DB_PATH,
    SB_IGNORE_DOTENV: process.env.SB_IGNORE_DOTENV,
    APIMART_API_KEY: process.env.APIMART_API_KEY,
    ARK_API_KEY: process.env.ARK_API_KEY,
  }
  const e2eBillingDb = path.join(tmpState, 'data', 'billing.sqlite')
  process.env.SB_PROJECTS_DIR = tmpProjects
  process.env.SB_MEDIA_ROOT = tmpMedia
  process.env.SB_STATE_ROOT = tmpState
  process.env.BILLING_DB_PATH = e2eBillingDb
  process.env.SB_IGNORE_DOTENV = '1'
  process.env.APIMART_API_KEY = 'platform-apimart-secret'
  process.env.ARK_API_KEY = 'platform-ark-secret'

  let appServer = null
  try {
    const { createAppHandler } = await import('./server-build/app.mjs')
    const handler = createAppHandler({ root: e2eTmp })
    appServer = http.createServer((req, res) => {
      handler(req, res, () => {
        res.statusCode = 404
        res.end('Not found')
      })
    })
    await new Promise((resolve) => appServer.listen(0, '127.0.0.1', resolve))
    const appBase = `http://127.0.0.1:${appServer.address().port}`

    const api = async (p, { method = 'GET', body, headers = {} } = {}) => {
      const r = await fetch(`${appBase}${p}`, {
        method,
        headers: { ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...headers },
        body: body !== undefined ? JSON.stringify(body) : undefined,
      })
      const txt = await r.text()
      let json
      try { json = JSON.parse(txt) } catch { json = txt }
      return { status: r.status, body: json, headers: r.headers }
    }

    // 注册管理员 + 普通用户并充值
    await api('/api/auth/register', { method: 'POST', body: { email: 'admin-970@example.com', password: 'Password123!' } })
    await api('/api/auth/register', { method: 'POST', body: { email: 'user-970@example.com', password: 'Password123!' } })
    const bdb = new DatabaseSync(e2eBillingDb)
    bdb.prepare("UPDATE users SET role = 'admin', email_verified_at = datetime('now') WHERE email = 'admin-970@example.com'").run()
    bdb.prepare("UPDATE users SET email_verified_at = datetime('now') WHERE email = 'user-970@example.com'").run()
    bdb.prepare('UPDATE wallets SET balance_micro = 500000000').run() // 500 Credits

    const adminCookie = String((await api('/api/auth/login', { method: 'POST', body: { email: 'admin-970@example.com', password: 'Password123!' } })).headers.get('set-cookie') || '').split(';')[0]
    const userCookie = String((await api('/api/auth/login', { method: 'POST', body: { email: 'user-970@example.com', password: 'Password123!' } })).headers.get('set-cookie') || '').split(';')[0]

    // 配置托管 APIMart 与托管 Ark 模型
    const putSettings = await api('/api/settings', {
      method: 'PUT',
      headers: { Cookie: adminCookie },
      body: {
        providers: [
          { id: 'apimart-plat', label: 'APIMart托管', kind: 'apimart', baseUrl: `${mockBase}/apimart/v1`, apiKey: '' },
          { id: 'ark-plat', label: 'Ark托管', kind: 'ark', baseUrl: `${mockBase}/ark/v3`, apiKey: '' },
        ],
        models: [
          { key: 'm-api-s5', label: 'APIMart S5', provider: 'apimart-plat', model: 'seedream-5-0-pro', cap: 'image', caps: ['image', 'view'], runtime: 'ready', features: { imageRef: 'multi' } },
          { key: 'm-ark-s5', label: 'Ark S5', provider: 'ark-plat', model: 'seedream-5-0-pro', cap: 'image', caps: ['image', 'view'], runtime: 'ready', features: { imageRef: 'multi' } },
          { key: 'm-ark-s45', label: 'Ark S45', provider: 'ark-plat', model: 'doubao-seedream-4-5', cap: 'image', caps: ['image', 'view'], runtime: 'ready', features: { imageRef: 'multi' } },
        ],
        defaults: { image: 'm-api-s5', view: 'm-api-s5' },
      },
    })
    check('E2E 测试环境模型配置成功', putSettings.status === 200 && putSettings.body?.ok === true)

    const latestUsage = () =>
      bdb.prepare('SELECT id, cap, model, spec_key, qty, total_micro, meta_json FROM usage_events ORDER BY id DESC LIMIT 1').get()

    // --- 路由 1: POST /api/seedream ---
    // 1a. 非法 resolution 拦截
    const badSeedream = await api('/api/seedream', {
      method: 'POST',
      headers: { Cookie: userCookie },
      body: { prompt: '测试', ratio: '16:9', resolution: '3K', modelKey: 'm-api-s5' },
    })
    check('POST /api/seedream 非法 resolution=3K 返回 400', badSeedream.status === 400)

    // 1b. APIMart 2K
    const srApi2k = await api('/api/seedream', {
      method: 'POST',
      headers: { Cookie: userCookie },
      body: { prompt: '赛博街景', ratio: '16:9', resolution: '2K', modelKey: 'm-api-s5', project: projName },
    })
    const upApi1 = capturedApimart.at(-1)
    const evApi1 = latestUsage()
    check(
      'POST /api/seedream [APIMart 2K] 三方对齐：请求=2K / 上游resolution=2K / 计费spec_key=2K (0.864积分)',
      srApi2k.status === 200 &&
        srApi2k.body?.resolution === '2K' &&
        srApi2k.body?.specKey === '2K' &&
        upApi1?.resolution === '2K' &&
        upApi1?.size === '16:9' &&
        evApi1?.spec_key === '2K' &&
        evApi1?.total_micro === 864_000,
      JSON.stringify({ resp: srApi2k.body?.specKey, up: upApi1?.resolution, ev: evApi1 }),
    )

    // 1c. Ark 1K -> 1280x720 + spec_key=1K (0.432)
    const srArk1k = await api('/api/seedream', {
      method: 'POST',
      headers: { Cookie: userCookie },
      body: { prompt: '雨夜霓虹', ratio: '16:9', resolution: '1K', modelKey: 'm-ark-s5', project: projName },
    })
    const upArk1 = capturedArk.at(-1)
    const evArk1 = latestUsage()
    check(
      'POST /api/seedream [Ark 1K] 三方对齐：请求=1K / 上游size=1280x720 / 计费spec_key=1K (0.432积分)',
      srArk1k.status === 200 &&
        srArk1k.body?.size === '1280x720' &&
        upArk1?.size === '1280x720' &&
        evArk1?.spec_key === '1K' &&
        evArk1?.total_micro === 432_000,
      JSON.stringify({ up: upArk1?.size, ev: evArk1 }),
    )

    // 1d. Ark 2K -> 2560x1440 + spec_key=2K (0.864) —— 彻底消除 2K 像素按 1K 扣费 1.67x 倒挂！
    const srArk2k = await api('/api/seedream', {
      method: 'POST',
      headers: { Cookie: userCookie },
      body: { prompt: '雨夜霓虹2K', ratio: '16:9', resolution: '2K', modelKey: 'm-ark-s5', project: projName },
    })
    const upArk2 = capturedArk.at(-1)
    const evArk2 = latestUsage()
    check(
      'POST /api/seedream [Ark 2K] 三方对齐：请求=2K / 上游size=2560x1440 / 计费spec_key=2K (0.864积分)',
      srArk2k.status === 200 &&
        upArk2?.size === '2560x1440' &&
        evArk2?.spec_key === '2K' &&
        evArk2?.total_micro === 864_000,
      JSON.stringify({ up: upArk2?.size, ev: evArk2 }),
    )

    // 1e. Ark 4K -> 3840x2160 + spec_key=4K (严禁倒挂回 1K!)
    const srArk4k = await api('/api/seedream', {
      method: 'POST',
      headers: { Cookie: userCookie },
      body: { prompt: '雨夜霓虹4K', ratio: '16:9', resolution: '4K', modelKey: 'm-ark-s5', project: projName },
    })
    const upArk3 = capturedArk.at(-1)
    const evArk3 = latestUsage()
    check(
      'POST /api/seedream [Ark 4K] 三方对齐：请求=4K / 上游size=3840x2160 / 计费spec_key=4K 且高于 2K',
      srArk4k.status === 200 &&
        upArk3?.size === '3840x2160' &&
        evArk3?.spec_key === '4K' &&
        evArk3?.total_micro > 864_000,
      JSON.stringify({ up: upArk3?.size, ev: evArk3 }),
    )

    // 1f. Ark Seedream 4.5 选 1K -> 自动夹取 2K，上游像素与计费 specKey 同步为 2K
    const srArk45 = await api('/api/seedream', {
      method: 'POST',
      headers: { Cookie: userCookie },
      body: { prompt: '古风角色', ratio: '1:1', resolution: '1K', modelKey: 'm-ark-s45', project: projName },
    })
    const upArk45 = capturedArk.at(-1)
    const evArk45 = latestUsage()
    check(
      'POST /api/seedream [Ark Seedream 4.5 1K->2K 夹取] 上游size=2048x2048 与计费 spec_key=2K 完全同步',
      srArk45.status === 200 &&
        srArk45.body?.resolution === '2K' &&
        upArk45?.size === '2048x2048' &&
        evArk45?.spec_key === '2K',
      JSON.stringify({ resp: srArk45.body?.resolution, up: upArk45?.size, ev: evArk45 }),
    )

    // --- 路由 2: POST /api/storyboard-grid/generate ---
    const gridDry = await api('/api/storyboard-grid/generate', {
      method: 'POST',
      headers: { Cookie: userCookie },
      body: {
        projectId: projName,
        layout: '2x2',
        aspect: '16:9',
        resolution: '4K',
        modelKey: 'm-ark-s5',
        dryRun: true,
        cells: [{ index: 1, prompt: '特写镜头' }],
      },
    })
    check(
      'POST /api/storyboard-grid/generate dryRun 准确回显 resolution=4K / size=3840x2160 / specKey=4K',
      gridDry.status === 200 &&
        gridDry.body?.resolution === '4K' &&
        gridDry.body?.size === '3840x2160' &&
        gridDry.body?.specKey === '4K',
      JSON.stringify(gridDry.body),
    )

    const gridApi2k = await api('/api/storyboard-grid/generate', {
      method: 'POST',
      headers: { Cookie: userCookie },
      body: {
        projectId: projName,
        layout: '2x2',
        aspect: '16:9',
        resolution: '2K',
        modelKey: 'm-api-s5',
        cells: [{ index: 1, prompt: '镜头1' }, { index: 2, prompt: '镜头2' }],
      },
    })
    const upGridApi = capturedApimart.at(-1)
    const evGridApi = latestUsage()
    check(
      'POST /api/storyboard-grid/generate [APIMart 2K] 三方对齐：上游resolution=2K / 计费spec_key=2K (0.864积分)',
      gridApi2k.status === 200 &&
        upGridApi?.resolution === '2K' &&
        evGridApi?.spec_key === '2K' &&
        evGridApi?.total_micro === 864_000,
      JSON.stringify({ status: gridApi2k.status, up: upGridApi?.resolution, ev: evGridApi }),
    )

    const gridArk2k = await api('/api/storyboard-grid/generate', {
      method: 'POST',
      headers: { Cookie: userCookie },
      body: {
        projectId: projName,
        layout: '2x2',
        aspect: '9:16',
        resolution: '2K',
        modelKey: 'm-ark-s5',
        cells: [{ index: 1, prompt: '竖屏镜头1' }],
      },
    })
    const upGridArk = capturedArk.at(-1)
    const evGridArk = latestUsage()
    check(
      'POST /api/storyboard-grid/generate [Ark 2K 9:16] 三方对齐：上游size=1440x2560 / 计费spec_key=2K (0.864积分)',
      gridArk2k.status === 200 &&
        upGridArk?.size === '1440x2560' &&
        evGridArk?.spec_key === '2K' &&
        evGridArk?.total_micro === 864_000,
      JSON.stringify({ up: upGridArk?.size, ev: evGridArk }),
    )

    // --- 路由 3: POST /api/character/face-refine ---
    const faceApi2k = await api('/api/character/face-refine', {
      method: 'POST',
      headers: { Cookie: userCookie },
      body: {
        projectId: projName,
        characterId: 'hero-1',
        sourceImageUrl: `/project-assets/${projName}/source.png`,
        modelKey: 'm-api-s5',
        resolution: '2K',
        mode: 'global',
        preset: '自然素颜肌',
      },
    })
    const upFaceApi = capturedApimart.at(-1)
    const evFaceApi = latestUsage()
    check(
      'POST /api/character/face-refine [APIMart 2K] 三方对齐：上游resolution=2K / 计费spec_key=2K (0.864积分)',
      faceApi2k.status === 200 &&
        faceApi2k.body?.resolution === '2K' &&
        upFaceApi?.resolution === '2K' &&
        evFaceApi?.spec_key === '2K' &&
        evFaceApi?.total_micro === 864_000,
      JSON.stringify({ status: faceApi2k.status, up: upFaceApi?.resolution, ev: evFaceApi }),
    )

    const faceArk1k = await api('/api/character/face-refine', {
      method: 'POST',
      headers: { Cookie: userCookie },
      body: {
        projectId: projName,
        characterId: 'hero-1',
        sourceImageUrl: `/project-assets/${projName}/source.png`,
        modelKey: 'm-ark-s5',
        ratio: '3:4',
        resolution: '1K',
        mode: 'global',
        preset: '电影纪实感',
      },
    })
    const upFaceArk = capturedArk.at(-1)
    const evFaceArk = latestUsage()
    check(
      'POST /api/character/face-refine [Ark 1K 3:4] 三方对齐：上游size=864x1152 / 计费spec_key=1K (0.432积分)',
      faceArk1k.status === 200 &&
        upFaceArk?.size === '864x1152' &&
        evFaceArk?.spec_key === '1K' &&
        evFaceArk?.total_micro === 432_000,
      JSON.stringify({ up: upFaceArk?.size, ev: evFaceArk }),
    )

    // --- 路由 4: POST /api/asset/refine ---
    const assetApi2k = await api('/api/asset/refine', {
      method: 'POST',
      headers: { Cookie: userCookie },
      body: {
        projectId: projName,
        assetId: 'scene-01',
        assetKind: 'scene',
        sourceImageUrl: `/project-assets/${projName}/source.png`,
        modelKey: 'm-api-s5',
        resolution: '2K',
        mode: 'preset',
        preset: 'rain_neon',
      },
    })
    const upAssetApi = capturedApimart.at(-1)
    const evAssetApi = latestUsage()
    check(
      'POST /api/asset/refine [APIMart 2K] 三方对齐：上游resolution=2K / 计费spec_key=2K (0.864积分)',
      assetApi2k.status === 200 &&
        assetApi2k.body?.resolution === '2K' &&
        upAssetApi?.resolution === '2K' &&
        evAssetApi?.spec_key === '2K' &&
        evAssetApi?.total_micro === 864_000,
      JSON.stringify({ status: assetApi2k.status, up: upAssetApi?.resolution, ev: evAssetApi }),
    )

    const assetArk4k = await api('/api/asset/refine', {
      method: 'POST',
      headers: { Cookie: userCookie },
      body: {
        projectId: projName,
        assetId: 'scene-01',
        assetKind: 'scene',
        sourceImageUrl: `/project-assets/${projName}/source.png`,
        modelKey: 'm-ark-s5',
        ratio: '21:9',
        resolution: '4K',
        mode: 'preset',
        preset: 'dusk_backlight',
      },
    })
    const upAssetArk = capturedArk.at(-1)
    const evAssetArk = latestUsage()
    check(
      'POST /api/asset/refine [Ark 4K 21:9] 三方对齐：上游size=4032x1728 / 计费spec_key=4K 且高于 2K',
      assetArk4k.status === 200 &&
        upAssetArk?.size === '4032x1728' &&
        evAssetArk?.spec_key === '4K' &&
        evAssetArk?.total_micro > 864_000,
      JSON.stringify({ up: upAssetArk?.size, ev: evAssetArk }),
    )

    bdb.close()
  } finally {
    if (appServer) await new Promise((resolve) => appServer.close(resolve))
    await new Promise((resolve) => mockUpstream.close(resolve))
    for (const [k, v] of Object.entries(envBackup)) {
      if (v === undefined) delete process.env[k]
      else process.env[k] = v
    }
    fs.rmSync(e2eTmp, { recursive: true, force: true })
  }
}

// =========================================================================
// 7. 语义 Token 零硬编码色值静态审计
// =========================================================================
console.log('\n--- [6/7] src/imageResolutionSelect.css 语义 Token 零硬编码色值审计 ---')
{
  const cssPath = path.resolve(process.cwd(), 'src/imageResolutionSelect.css')
  const raw = fs.readFileSync(cssPath, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
  const hexes = raw.match(/#[0-9a-fA-F]{3,8}\b/g) || []
  const funcs = raw.match(/\b(?:rgba?|hsla?|oklch|lab)\s*\(/gi) || []
  const vars = raw.match(/var\(--[a-z0-9-]+\)/gi) || []
  check('imageResolutionSelect.css 零硬编码十六进制色值', hexes.length === 0, `${hexes.length} matches`)
  check('imageResolutionSelect.css 零硬编码 rgb/rgba/hsl 色值', funcs.length === 0, `${funcs.length} matches`)
  check('imageResolutionSelect.css 全面使用 var(--...) 语义 Token', vars.length >= 15, `${vars.length} token refs`)
}

console.log('\n--- [7/7] 前端 8 大生图入口覆盖静态核验 ---')
{
  const mustHaveRes = [
    ['src/Inspector.tsx', /ImageResolutionSelect/],
    ['src/App.tsx', /resolution:\s*imgRes/],
    ['src/CharacterBoard.tsx', /ImageResolutionSelect/],
    ['src/CharacterCard.tsx', /resolution:\s*viewRes/],
    ['src/AssetBoard.tsx', /ImageResolutionSelect/],
    ['src/StoryboardGridModal.tsx', /ImageResolutionSelect/],
    ['src/character/FaceRefineModal.tsx', /ImageResolutionSelect/],
    ['src/assetRefine/AssetRefineModal.tsx', /ImageResolutionSelect/],
    ['src/agent/materialTools.ts', /resolution:\s*z\.enum\(\['1K',\s*'2K',\s*'4K'\]\)/],
    ['src/agent/builtinPlatformTools.ts', /resolution:\s*z\.enum\(\['1K',\s*'2K',\s*'4K'\]\)/],
  ]
  for (const [rel, re] of mustHaveRes) {
    const content = fs.readFileSync(path.resolve(process.cwd(), rel), 'utf8')
    check(`入口覆盖 ${rel}`, re.test(content))
  }
}

console.log(`\n验收汇总：通过 ${passed} 项，失败 ${failed} 项`)
process.exit(failed ? 1 : 0)
