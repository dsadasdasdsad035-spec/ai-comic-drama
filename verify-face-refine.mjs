/**
 * 专项回归测试：素材-角色面部真实感微调（P0 + P1）
 *
 * 覆盖范围：
 * 1. P0 结构化参数与 customPrompt 提示词拼装、summaryTraits 中文特征摘要生成；
 * 2. 参数校验（缺底图/SVG/路径穿越/非法 mode/inpaint 缺蒙版或空白蒙版等）；
 * 3. P1 局部蒙版向内羽化像素融合真实像素级断言（蒙版外 100% 保留原图、蒙版内核心区采用新图、边缘平滑过渡，兼容透明底与黑底白涂蒙版、不同分辨率自动对齐）；
 * 4. POST /api/character/face-refine 端到端路由测试（独立隔离临时库 + 本地 mock 上游，不花任何真实额度）：
 *    - HTTP 方法校验 / 参数校验 / 模型能力校验；
 *    - 平台托管模式权限与计费守卫（未登录 401 → 未验邮箱 403 → 余额不足 402 → 充值成功 200 扣费落账单 → 上游失败自动释放预扣冻结）；
 *    - BYOK 模式下 APIMart 与方舟通道 P0 global & P1 inpaint 端到端落盘与真实落盘 PNG 像素校验。
 *
 * 运行方式：node verify-face-refine.mjs
 */

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import http from 'node:http'
import { DatabaseSync } from 'node:sqlite'
import {
  FACE_REFINE_MAKEUP_STYLES,
  FaceRefineParamError,
  buildFaceRefinePrompt,
  collectFaceRefineReferenceImages,
  formatMaskRegionHint,
  sanitizeCharacterPrefix,
  validateFaceRefineInput,
} from './server/face-refine.mjs'
import {
  blendFaceRefineInpaint,
  decodePngRgba,
  encodePngRgba,
  extractMaskAlpha,
  featherBlendRgba,
  inferNearestRatio,
  inspectMaskDataUrl,
  probeImageSize,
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
    check(name, false, '预期抛 FaceRefineParamError，实际未抛出')
  } catch (e) {
    const ok =
      e instanceof FaceRefineParamError &&
      e.status === 400 &&
      (!expectedSubstr || String(e.message || '').includes(expectedSubstr))
    check(name, ok, ok ? e.message : `实际抛出 ${e?.name}: ${e?.message}`)
  }
}

/** 构造带独特像素梯度的测试图，防止纯色掩盖任何位移或失真 */
function makeGradientRgba(width, height, variant = 'orig') {
  const rgba = new Uint8Array(width * height * 4)
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const o = (y * width + x) * 4
      if (variant === 'orig') {
        rgba[o] = (20 + x * 2) & 0xff
        rgba[o + 1] = (40 + y * 2) & 0xff
        rgba[o + 2] = 60
        rgba[o + 3] = 255
      } else {
        rgba[o] = 240
        rgba[o + 1] = 220
        rgba[o + 2] = 210
        rgba[o + 3] = 255
      }
    }
  }
  return rgba
}

/** 构造矩形涂抹蒙版：type='transparent'（透明底画笔）或 'opaque'（黑底白涂） */
function makeRectMaskPng(width, height, rect, { type = 'transparent', paintAlpha = 255 } = {}) {
  const rgba = new Uint8Array(width * height * 4)
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const o = (y * width + x) * 4
      const inside = x >= rect.x0 && x <= rect.x1 && y >= rect.y0 && y <= rect.y1
      if (type === 'transparent') {
        if (inside) {
          rgba[o] = 255
          rgba[o + 1] = 64
          rgba[o + 2] = 64
          rgba[o + 3] = paintAlpha
        } else {
          rgba[o] = 0
          rgba[o + 1] = 0
          rgba[o + 2] = 0
          rgba[o + 3] = 0
        }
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

// =========================================================================
// 1. P0 参数校验、提示词拼装与 summaryTraits 单元测试
// =========================================================================
console.log('\n--- [1/3] P0 参数校验、提示词拼装与 summaryTraits 断言 ---')

{
  const r1 = buildFaceRefinePrompt({
    projectId: 'demo-proj',
    characterId: 'char_lin_01',
    sourceImageUrl: '/project-assets/demo-proj/lin.png',
    mode: 'global',
    preset: '电影纪实感',
    skinTexture: 70,
    blemishes: ['雀斑', 'freckles', '毛孔', 'fine_lines', '眼下小泪痣'],
    boneAsymmetry: 55,
    lighting: '电影侧逆光',
    identityLock: 95,
    customPrompt: '保留眉峰凌厉感，鼻梁微弱自然反光',
  })

  check('P0 电影纪实感 appliedPrompt 包含去塑料感与锁身份约束', /去.*塑料|磨皮/.test(r1.appliedPrompt) && /严格锁定参考图人物身份/.test(r1.appliedPrompt))
  check('P0 电影纪实感 appliedPrompt 包含预设与光影描述', r1.appliedPrompt.includes('电影纪实感') && r1.appliedPrompt.includes('电影侧逆光'))
  check('P0 瑕疵去重且保留自定义项', r1.normalized.blemishes.length === 4 && r1.appliedPrompt.includes('雀斑') && r1.appliedPrompt.includes('眼下小泪痣'))
  check('P0 骨相与自然不对称写入提示词', r1.appliedPrompt.includes('骨相') && r1.appliedPrompt.includes('不对称'))
  check('P0 customPrompt 原样融入 appliedPrompt', r1.appliedPrompt.includes('保留眉峰凌厉感，鼻梁微弱自然反光'))
  check(
    'P0 summaryTraits 简短可读且涵盖关键中文特征',
    r1.summaryTraits.includes('电影纪实感') &&
      r1.summaryTraits.includes('细微雀斑') &&
      r1.summaryTraits.includes('眼下小泪痣') &&
      r1.summaryTraits.includes('电影侧逆光') &&
      r1.summaryTraits.length <= 180,
    r1.summaryTraits,
  )
}

{
  // 验证英文别名与不同预设
  for (const [alias, expectedLabel] of [
    ['natural', '自然素颜肌'],
    ['cinematic', '电影纪实感'],
    ['mature', '轻熟岁月感'],
    ['gritty', '硬朗写实风'],
  ]) {
    const res = buildFaceRefinePrompt({
      sourceImageUrl: '/generated/test.png',
      preset: alias,
      skinTexture: 0.6, // 0..1 小数自动归一化为 60
      identityLock: true,
    })
    check(
      `预设别名 ${alias} -> ${expectedLabel}`,
      res.normalized.preset?.label === expectedLabel &&
        res.normalized.skinTexture === 60 &&
        res.normalized.identityLock === 95 &&
        res.appliedPrompt.includes(expectedLabel),
    )
  }
  // 前端典型参数形态兼容断言（含 skinTexture=0 关闭、自定义光影与骨相文本、数组标签兼容）
  const rFe = buildFaceRefinePrompt({
    sourceImageUrl: '/generated/fe-test.png',
    preset: 'natural',
    skinTexture: 0,
    blemishes: ['freckles', 'lip_lines'],
    boneAsymmetry: '去网红脸骨相，立体自然骨骼转折',
    lighting: '去影楼磨皮高光，自然环境散射光',
    identityLock: 85,
  })
  check(
    '前端精确参数形态兼容：skinTexture=0 不强加毛孔、骨相/光影文本准确入词',
    !rFe.appliedPrompt.includes('轻度去塑料感微调') &&
      rFe.appliedPrompt.includes('去网红脸骨相，立体自然骨骼转折') &&
      rFe.appliedPrompt.includes('去影楼磨皮高光，自然环境散射光') &&
      rFe.summaryTraits.includes('自然唇纹'),
  )
}

{
  // P1 inpaint 区域提示拼装
  const hint = formatMaskRegionHint({ minX: 25, minY: 15, maxX: 74, maxY: 59 }, 100, 100)
  const sampleMask = pngToDataUrl(makeRectMaskPng(16, 16, { x0: 4, y0: 4, x1: 11, y1: 11 }))
  const rInpaint = buildFaceRefinePrompt(
    {
      sourceImageUrl: '/generated/test.png',
      mode: 'inpaint',
      preset: '自然素颜肌',
      maskDataUrl: sampleMask,
    },
    { maskRegionHint: hint },
  )
  check(
    'P1 inpaint 提示词包含局部对齐约束与区域方位提示',
    rInpaint.appliedPrompt.includes('局部精准微调模式') &&
      rInpaint.appliedPrompt.includes('横向约 25%~75%') &&
      rInpaint.appliedPrompt.includes('未涂抹区域的五官'),
    hint,
  )
}

{
  // 参数校验防呆断言
  expectThrowsParamError('缺少 sourceImageUrl 报错', () => validateFaceRefineInput({ mode: 'global' }), 'sourceImageUrl')
  expectThrowsParamError(
    '拒绝 SVG 占位图底图',
    () => validateFaceRefineInput({ sourceImageUrl: 'data:image/svg+xml;base64,PHN2Zz4=' }),
    'SVG',
  )
  expectThrowsParamError(
    '拒绝路径穿越 projectId',
    () => validateFaceRefineInput({ projectId: '../escape', sourceImageUrl: '/generated/a.png' }),
    '非法路径',
  )
  expectThrowsParamError(
    '拒绝路径穿越 sourceImageUrl',
    () => validateFaceRefineInput({ sourceImageUrl: '/project-assets/demo/../../etc/passwd' }),
    '非法路径',
  )
  expectThrowsParamError(
    '拒绝非法 mode',
    () => validateFaceRefineInput({ sourceImageUrl: '/generated/a.png', mode: 'crop' }),
    '不支持的微调模式',
  )
  expectThrowsParamError(
    'inpaint 缺 maskDataUrl 报错',
    () => validateFaceRefineInput({ sourceImageUrl: '/generated/a.png', mode: 'inpaint' }),
    'maskDataUrl',
  )
  expectThrowsParamError(
    'inpaint 非法 maskDataUrl 格式报错',
    () => validateFaceRefineInput({ sourceImageUrl: '/generated/a.png', mode: 'inpaint', maskDataUrl: 'https://x/m.png' }),
    'maskDataUrl',
  )
  expectThrowsParamError(
    'blemishes 非数组报错',
    () => validateFaceRefineInput({ sourceImageUrl: '/generated/a.png', blemishes: { a: 1 } }),
    'blemishes',
  )
  expectThrowsParamError(
    'customPrompt 超长报错',
    () => validateFaceRefineInput({ sourceImageUrl: '/generated/a.png', customPrompt: '测'.repeat(2001) }),
    '过长',
  )
  check('characterId 安全文件名前缀清理', sanitizeCharacterPrefix('char/01?bad*name') === 'face-refine-char01badname')
}

{
  // 1b. 妆容 / 美妆扩展：5 套风格预设、4 类局部精调、可选参考妆容图与向后兼容断言
  check('妆容风格预设完整覆盖 5 套', Object.keys(FACE_REFINE_MAKEUP_STYLES).length === 5)

  for (const [id, expectedLabel, alias] of [
    ['bare_makeup', '伪素颜', '伪素颜妆'],
    ['hongkong_retro', '港风复古', '港风'],
    ['ancient_huadian', '古风花钿', '花钿妆'],
    ['cyber_neon', '赛博霓虹', '赛博妆'],
    ['battle_damaged', '战损妆', '废土战损'],
  ]) {
    const rId = buildFaceRefinePrompt({
      sourceImageUrl: '/generated/makeup-base.png',
      makeup: { style: id },
    })
    const rAlias = buildFaceRefinePrompt({
      sourceImageUrl: '/generated/makeup-base.png',
      makeup: { style: alias },
    })
    check(
      `妆容预设 ${id} (${expectedLabel}) 与别名 ${alias} 正常解析入词`,
      rId.normalized.makeup?.style?.id === id &&
        rId.normalized.makeup?.style?.label === expectedLabel &&
        rAlias.normalized.makeup?.style?.id === id &&
        rId.appliedPrompt.includes(expectedLabel) &&
        rId.summaryTraits.includes(rId.normalized.makeup.style.summary),
    )
  }

  const refPngDataUrl = pngToDataUrl(makeRectMaskPng(16, 16, { x0: 2, y0: 2, x1: 12, y1: 12 }))
  const rMakeupFull = buildFaceRefinePrompt({
    sourceImageUrl: '/project-assets/demo-proj/lin.png',
    preset: '电影纪实感',
    makeup: {
      style: 'hongkong_retro',
      lipColor: 'classic_red',
      lipFinish: 'velvet_matte',
      eyeMakeup: 'smoky_brown',
      blush: 'sculpt_contour',
      eyebrow: 'arched_sword',
      intensity: 75,
      referenceImage: refPngDataUrl,
    },
  })
  check(
    '结构化局部妆容精调（口红色号与质地、眼妆、腮红、眉形）准确写入 appliedPrompt 与 summaryTraits',
    rMakeupFull.appliedPrompt.includes('复古正红') &&
      rMakeupFull.appliedPrompt.includes('丝绒哑光') &&
      rMakeupFull.appliedPrompt.includes('大地色微烟熏') &&
      rMakeupFull.appliedPrompt.includes('颧骨') &&
      rMakeupFull.appliedPrompt.includes('剑眉') &&
      rMakeupFull.appliedPrompt.includes('参考妆容图迁移约束') &&
      rMakeupFull.summaryTraits.includes('港风复古妆') &&
      rMakeupFull.summaryTraits.includes('复古正红丝绒哑光唇妆') &&
      rMakeupFull.summaryTraits.includes('大地烟熏眼妆') &&
      rMakeupFull.summaryTraits.includes('含参考妆容图迁移'),
    rMakeupFull.summaryTraits,
  )

  const collectedWithRef = collectFaceRefineReferenceImages(rMakeupFull.normalized)
  check(
    'collectFaceRefineReferenceImages 按 [原图, 参考妆容图] 顺序透传',
    collectedWithRef.length === 2 &&
      collectedWithRef[0] === '/project-assets/demo-proj/lin.png' &&
      collectedWithRef[1] === refPngDataUrl &&
      rMakeupFull.normalized.makeupRefImageUrl === refPngDataUrl,
  )

  const rNoMakeup = buildFaceRefinePrompt({
    sourceImageUrl: '/project-assets/demo-proj/lin.png',
    preset: '自然素颜肌',
  })
  check(
    '未传妆容参数时完全向后兼容且不污染提示词',
    rNoMakeup.normalized.makeup === null &&
      rNoMakeup.normalized.makeupRefImageUrl === '' &&
      collectFaceRefineReferenceImages(rNoMakeup.normalized).length === 1 &&
      !rNoMakeup.appliedPrompt.includes('妆容风格基调') &&
      !rNoMakeup.appliedPrompt.includes('参考妆容图迁移约束'),
  )

  const rTopRef = validateFaceRefineInput({
    sourceImageUrl: '/generated/base.png',
    makeupRefImageUrl: 'https://cdn.example.com/makeup-ref.webp',
  })
  check(
    '支持顶层 makeupRefImageUrl 独立透传 HTTP(S) 参考妆容图',
    rTopRef.makeupRefImageUrl === 'https://cdn.example.com/makeup-ref.webp' &&
      rTopRef.makeup?.referenceImage === 'https://cdn.example.com/makeup-ref.webp',
  )

  expectThrowsParamError(
    'makeup 非对象报错',
    () => validateFaceRefineInput({ sourceImageUrl: '/generated/a.png', makeup: ['bare_makeup'] }),
    'makeup 必须是 JSON 对象',
  )
  expectThrowsParamError(
    'makeup.lipColor 非字符串报错',
    () => validateFaceRefineInput({ sourceImageUrl: '/generated/a.png', makeup: { lipColor: 123 } }),
    'makeup.lipColor',
  )
  expectThrowsParamError(
    '参考妆容图拒绝 SVG',
    () =>
      validateFaceRefineInput({
        sourceImageUrl: '/generated/a.png',
        makeupRefImageUrl: 'data:image/svg+xml;base64,PHN2Zz4=',
      }),
    'SVG',
  )
  expectThrowsParamError(
    '参考妆容图拒绝路径穿越',
    () =>
      validateFaceRefineInput({
        sourceImageUrl: '/generated/a.png',
        makeup: { referenceImage: '/project-assets/demo/../../secret.png' },
      }),
    '非法路径',
  )
  expectThrowsParamError(
    '参考妆容图拒绝非法协议',
    () =>
      validateFaceRefineInput({
        sourceImageUrl: '/generated/a.png',
        makeupRefImageUrl: 'javascript:alert(1)',
      }),
    '非法协议',
  )
}

// =========================================================================
// 2. P1 局部蒙版向内羽化像素融合真实像素级断言
// =========================================================================
console.log('\n--- [2/3] P1 局部蒙版向内羽化融合真实像素断言 ---')

{
  const W = 80
  const H = 80
  const rect = { x0: 20, y0: 20, x1: 59, y1: 59 } // 40×40 涂抹区，中心在 (40, 40)
  const origRgba = makeGradientRgba(W, H, 'orig')
  const editedRgba = makeGradientRgba(W, H, 'edited')
  const origPng = encodePngRgba(origRgba, W, H)
  const editedPng = encodePngRgba(editedRgba, W, H)

  // 2a. 透明底画笔蒙版（含半透明画笔 alpha=128 测试归一化）
  for (const [label, maskOpts] of [
    ['透明底实色画笔', { type: 'transparent', paintAlpha: 255 }],
    ['透明底半透明画笔(alpha=128)', { type: 'transparent', paintAlpha: 128 }],
    ['黑底白涂不透明蒙版', { type: 'opaque' }],
  ]) {
    const maskPng = makeRectMaskPng(W, H, rect, maskOpts)
    const blended = await blendFaceRefineInpaint({
      sourceBytes: origPng,
      generatedBytes: editedPng,
      maskDataUrl: pngToDataUrl(maskPng),
      featherRadius: 8,
    })

    const outDecoded = decodePngRgba(blended.pngBytes)
    check(`${label}: 输出尺寸精确等于原图 ${W}x${H}`, outDecoded?.width === W && outDecoded?.height === H)

    let outsideCount = 0
    let outsideMismatch = 0
    let coreCount = 0
    let coreMismatch = 0
    let transitionPixels = 0

    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const o = (y * W + x) * 4
        const inside = x >= rect.x0 && x <= rect.x1 && y >= rect.y0 && y <= rect.y1
        if (!inside) {
          outsideCount++
          if (
            outDecoded.rgba[o] !== origRgba[o] ||
            outDecoded.rgba[o + 1] !== origRgba[o + 1] ||
            outDecoded.rgba[o + 2] !== origRgba[o + 2] ||
            outDecoded.rgba[o + 3] !== origRgba[o + 3]
          ) {
            outsideMismatch++
          }
        } else {
          // 距矩形四边最小距离
          const dEdge = Math.min(x - rect.x0 + 1, rect.x1 - x + 1, y - rect.y0 + 1, rect.y1 - y + 1)
          if (dEdge >= 9) {
            coreCount++
            if (
              outDecoded.rgba[o] !== editedRgba[o] ||
              outDecoded.rgba[o + 1] !== editedRgba[o + 1] ||
              outDecoded.rgba[o + 2] !== editedRgba[o + 2]
            ) {
              coreMismatch++
            }
          } else if (dEdge >= 2 && dEdge <= 6) {
            // 过渡带：应严格介于原图与新图之间（不等于原图也不等于新图）
            const rVal = outDecoded.rgba[o]
            if (rVal > origRgba[o] && rVal < editedRgba[o]) {
              transitionPixels++
            }
          }
        }
      }
    }

    // 校验沿 y=40 横向进入蒙版时权重单调递增（边缘平滑过渡）
    const profile = []
    for (let x = rect.x0 - 1; x <= rect.x0 + 9; x++) {
      const o = (40 * W + x) * 4
      profile.push(outDecoded.rgba[o])
    }
    let monotonic = true
    for (let i = 1; i < profile.length; i++) {
      if (profile[i] < profile[i - 1]) monotonic = false
    }

    check(
      `${label}: 蒙版外 ${outsideCount} 像素 100% 严格保留原图（误差=0）`,
      outsideCount === 4800 && outsideMismatch === 0,
      `mismatch=${outsideMismatch}`,
    )
    check(
      `${label}: 蒙版内核心区 ${coreCount} 像素 100% 采用新图`,
      coreCount > 0 && coreMismatch === 0,
      `mismatch=${coreMismatch}`,
    )
    check(
      `${label}: 边缘羽化带平滑单调过渡`,
      transitionPixels > 100 && monotonic && profile[0] === origRgba[(40 * W + rect.x0 - 1) * 4] && profile[profile.length - 1] === editedRgba[(40 * W + rect.x0 + 9) * 4],
      `R曲线=[${profile.join(',')}]`,
    )
  }

  // 2b. 不同分辨率生成图(120x120) + 不同分辨率黑白蒙版(40x40)自动对齐原图(80x80)
  const biggerEditedPng = encodePngRgba(makeGradientRgba(120, 120, 'edited'), 120, 120)
  const smallerMaskPng = makeRectMaskPng(40, 40, { x0: 10, y0: 10, x1: 29, y1: 29 }, { type: 'opaque' })
  const maskPng = makeRectMaskPng(W, H, rect, { type: 'transparent' })
  const resizedBlend = await blendFaceRefineInpaint({
    sourceBytes: origPng,
    generatedBytes: biggerEditedPng,
    maskDataUrl: pngToDataUrl(smallerMaskPng),
    featherRadius: 6,
  })
  const resizedDec = decodePngRgba(resizedBlend.pngBytes)
  const cornerDiff = Math.abs(resizedDec.rgba[0] - origRgba[0]) + Math.abs(resizedDec.rgba[1] - origRgba[1])
  const centerIdx = (40 * W + 40) * 4
  check(
    '不同分辨率新图(120x120)与黑白蒙版(40x40)自动对齐原图(80x80)且蒙版外原样保留',
    resizedDec.width === W && resizedDec.height === H && cornerDiff === 0 && resizedDec.rgba[centerIdx] === 240,
  )

  // 2c. 空白蒙版拦截
  const emptyMaskPng = encodePngRgba(new Uint8Array(32 * 32 * 4), 32, 32)
  let emptyCaught = false
  try {
    await inspectMaskDataUrl(pngToDataUrl(emptyMaskPng))
  } catch (e) {
    emptyCaught = e instanceof FaceRefineParamError && e.message.includes('为空')
  }
  check('空白蒙版被 inspectMaskDataUrl 拦截', emptyCaught)

  // 2d. 尺寸探测与画幅推断
  const probed = probeImageSize(origPng)
  check('probeImageSize 精确探测 PNG 宽高', probed?.width === 80 && probed?.height === 80 && probed?.format === 'png')
  check(
    'inferNearestRatio 准确映射人像与横屏比例',
    inferNearestRatio(768, 1024) === '3:4' &&
      inferNearestRatio(1024, 1024) === '1:1' &&
      inferNearestRatio(1920, 1080) === '16:9' &&
      inferNearestRatio(1080, 1920) === '9:16',
  )

  // 2e. 纯函数 featherBlendRgba 直接测试
  const pureMask = extractMaskAlpha(decodePngRgba(maskPng).rgba, W, H)
  const pureRes = featherBlendRgba(origRgba, editedRgba, pureMask.mask, W, H, { featherRadius: 0 })
  check(
    'featherRadius=0 硬切模式：蒙版外原图且蒙版内第1像素即新图',
    pureRes.rgba[(40 * W + rect.x0 - 1) * 4] === origRgba[(40 * W + rect.x0 - 1) * 4] &&
      pureRes.rgba[(40 * W + rect.x0) * 4] === editedRgba[(40 * W + rect.x0) * 4],
  )
}

// =========================================================================
// 3. POST /api/character/face-refine 端到端路由、权限/计费与 P1 融合断言
// =========================================================================
console.log('\n--- [3/3] POST /api/character/face-refine 端到端路由、权限与计费守卫断言 ---')

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-face-refine-test-'))
const tmpProjects = path.join(tmpRoot, 'projects')
const tmpMedia = path.join(tmpRoot, 'media')
const tmpState = path.join(tmpRoot, 'state')
fs.mkdirSync(tmpProjects, { recursive: true })
fs.mkdirSync(tmpMedia, { recursive: true })
fs.mkdirSync(tmpState, { recursive: true })

// 隔离全部运行时目录，确保不触碰用户真实库，也不走云端中转
process.env.SB_PROJECTS_DIR = tmpProjects
process.env.SB_MEDIA_ROOT = tmpMedia
process.env.SB_STATE_ROOT = tmpState
process.env.SB_BILLING_BASE = 'local'
process.env.APIB_API_KEY = 'platform-managed-mock-key'

const W_E2E = 64
const H_E2E = 64
const RECT_E2E = { x0: 16, y0: 16, x1: 47, y1: 47 }
const ORIG_E2E_RGBA = makeGradientRgba(W_E2E, H_E2E, 'orig')
const EDITED_E2E_RGBA = makeGradientRgba(W_E2E, H_E2E, 'edited')
const ORIG_E2E_PNG = encodePngRgba(ORIG_E2E_RGBA, W_E2E, H_E2E)
const EDITED_E2E_PNG = encodePngRgba(EDITED_E2E_RGBA, W_E2E, H_E2E)
const MASK_E2E_DATAURL = pngToDataUrl(makeRectMaskPng(W_E2E, H_E2E, RECT_E2E, { type: 'transparent', paintAlpha: 255 }))

// 写入测试项目素材底图
const projectAssetsDir = path.join(tmpProjects, 'face-demo', 'assets')
fs.mkdirSync(projectAssetsDir, { recursive: true })
fs.writeFileSync(path.join(projectAssetsDir, 'hero-orig.png'), ORIG_E2E_PNG)

let upstreamFailMode = false
const upstreamCalls = []

const readReqBody = async (req) => {
  const chunks = []
  for await (const c of req) chunks.push(c)
  return Buffer.concat(chunks)
}

const mockUpstream = http.createServer(async (req, res) => {
  const u = new URL(req.url || '/', 'http://127.0.0.1')
  const base = `http://127.0.0.1:${mockUpstream.address().port}`
  if (req.method === 'POST' && u.pathname === '/v1/uploads/images') {
    const raw = await readReqBody(req)
    upstreamCalls.push({ kind: 'apimart-upload', bytes: raw.length })
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ url: `${base}/uploaded-source.png`, filename: 'face-source.png', content_type: 'image/png' }))
    return
  }
  if (req.method === 'POST' && u.pathname === '/v1/images/generations') {
    const body = JSON.parse((await readReqBody(req)).toString('utf8') || '{}')
    upstreamCalls.push({ kind: 'apimart-image', body })
    if (upstreamFailMode) {
      res.writeHead(500, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ error: { code: 'upstream_boom', message: '模拟上游临时故障' } }))
      return
    }
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ code: 200, data: [{ status: 'submitted', task_id: 'fr-task-1' }] }))
    return
  }
  if (req.method === 'GET' && u.pathname === '/v1/tasks/fr-task-1') {
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(
      JSON.stringify({
        code: 200,
        data: {
          status: 'completed',
          progress: 100,
          result: { images: [{ url: [`${base}/refined-out.png`] }] },
        },
      }),
    )
    return
  }
  if (req.method === 'POST' && u.pathname === '/v3/images/generations') {
    const body = JSON.parse((await readReqBody(req)).toString('utf8') || '{}')
    upstreamCalls.push({ kind: 'ark-image', body })
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ data: [{ url: `${base}/refined-out.png` }] }))
    return
  }
  if (req.method === 'GET' && u.pathname === '/refined-out.png') {
    res.writeHead(200, { 'content-type': 'image/png' })
    res.end(EDITED_E2E_PNG)
    return
  }
  res.writeHead(404, { 'content-type': 'application/json' })
  res.end(JSON.stringify({ error: { message: `unexpected ${req.method} ${u.pathname}` } }))
})

let appServer = null
try {
  await new Promise((resolve) => mockUpstream.listen(0, '127.0.0.1', resolve))
  const mockBase = `http://127.0.0.1:${mockUpstream.address().port}`

  const { createAppHandler } = await import('./server-build/app.mjs')
  const handler = createAppHandler({ root: tmpRoot })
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
      headers: {
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        ...headers,
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    })
    const text = await r.text()
    let json
    try {
      json = JSON.parse(text)
    } catch {
      json = text
    }
    return { status: r.status, body: json, headers: r.headers }
  }

  // 注册一个临时管理员账号，通过 PUT /api/settings 写入隔离模型配置
  await api('/api/auth/register', {
    method: 'POST',
    body: { email: 'admin-tester@example.com', password: 'AdminPassword123!' },
  })
  const billingDbFile = path.join(tmpState, 'data', 'billing.sqlite')
  const adminDb = new DatabaseSync(billingDbFile)
  adminDb
    .prepare("UPDATE users SET role = 'admin', email_verified_at = datetime('now') WHERE email = ?")
    .run('admin-tester@example.com')
  adminDb.close()

  const adminLogin = await api('/api/auth/login', {
    method: 'POST',
    body: { email: 'admin-tester@example.com', password: 'AdminPassword123!' },
  })
  const adminCookie = String(adminLogin.headers.get('set-cookie') || '').split(';')[0]

  // 写入测试用模型设置：
  // 1) 平台托管 APIMart 模型（apiKey 留空 -> 走环境变量 APIB_API_KEY + 强制登录与计费守卫）
  // 2) BYOK APIMart 模型（自带 apiKey -> 跳过平台登录计费）
  // 3) 不支持参考图的模型（imageRef: 'none'）
  // 4) BYOK 方舟模型（测试方舟编辑通道）
  const saveSettingsRes = await api('/api/settings', {
    method: 'PUT',
    headers: { Cookie: adminCookie },
    body: {
      providers: [
        { id: 'apimart-platform', label: 'APIMart平台托管', kind: 'apimart', baseUrl: `${mockBase}/v1`, apiKey: '' },
        { id: 'apimart-byok', label: 'APIMart自备Key', kind: 'apimart', baseUrl: `${mockBase}/v1`, apiKey: 'byok-test-key' },
        { id: 'ark-byok', label: '方舟自备Key', kind: 'ark', baseUrl: `${mockBase}/v3`, apiKey: 'ark-byok-key' },
      ],
      models: [
        {
          key: 'face-platform-model',
          label: '托管精修模型',
          provider: 'apimart-platform',
          model: 'seedream-5-0-pro',
          cap: 'image',
          caps: ['image', 'view'],
          runtime: 'ready',
          features: { imageRef: 'multi' },
        },
        {
          key: 'face-byok-model',
          label: '自备精修模型',
          provider: 'apimart-byok',
          model: 'seedream-5-0-pro',
          cap: 'image',
          caps: ['image', 'view'],
          runtime: 'ready',
          features: { imageRef: 'multi' },
        },
        {
          key: 'face-no-ref-model',
          label: '纯文生图模型',
          provider: 'apimart-byok',
          model: 't2i-only',
          cap: 'image',
          caps: ['image'],
          runtime: 'ready',
          features: { imageRef: 'none' },
        },
        {
          key: 'face-ark-model',
          label: '方舟Seedream',
          provider: 'ark-byok',
          model: 'doubao-seedream-4-5',
          cap: 'view',
          caps: ['image', 'view'],
          runtime: 'ready',
        },
      ],
      defaults: {
        image: 'face-platform-model',
        view: 'face-platform-model',
      },
    },
  })
  check(
    '测试隔离模型配置写入成功',
    saveSettingsRes.status === 200 && saveSettingsRes.body?.ok === true,
    saveSettingsRes.status !== 200 ? JSON.stringify(saveSettingsRes.body) : '',
  )

  // 3a. HTTP 方法与参数校验
  const getRes = await api('/api/character/face-refine', { method: 'GET' })
  check('GET /api/character/face-refine 返回 405', getRes.status === 405 && getRes.body?.ok === false)

  const missingSrcRes = await api('/api/character/face-refine', {
    method: 'POST',
    body: { projectId: 'face-demo', mode: 'global' },
  })
  check('缺 sourceImageUrl 返回 400 bad-request', missingSrcRes.status === 400 && missingSrcRes.body?.kind === 'bad-request')

  const badModelRes = await api('/api/character/face-refine', {
    method: 'POST',
    body: {
      projectId: 'face-demo',
      sourceImageUrl: '/project-assets/face-demo/hero-orig.png',
      modelKey: 'not-exist-model',
    },
  })
  check('不存在的 modelKey 返回 400 model-not-found', badModelRes.status === 400 && badModelRes.body?.kind === 'model-not-found')

  const noRefRes = await api('/api/character/face-refine', {
    method: 'POST',
    body: {
      projectId: 'face-demo',
      sourceImageUrl: '/project-assets/face-demo/hero-orig.png',
      modelKey: 'face-no-ref-model',
    },
  })
  check('不支持参考图的模型返回 400 unsupported', noRefRes.status === 400 && noRefRes.body?.kind === 'unsupported')

  // 3b. 平台托管权限与计费守卫校验
  const unauthRes = await api('/api/character/face-refine', {
    method: 'POST',
    body: {
      projectId: 'face-demo',
      characterId: 'hero_01',
      sourceImageUrl: '/project-assets/face-demo/hero-orig.png',
      modelKey: 'face-platform-model',
      mode: 'global',
      preset: '自然素颜肌',
    },
  })
  check(
    '平台托管未登录返回 401 login_required',
    unauthRes.status === 401 && unauthRes.body?.kind === 'auth' && unauthRes.body?.code === 'login_required',
    JSON.stringify(unauthRes.body),
  )

  // 注册并登录测试账号（未验邮箱）
  const regRes = await api('/api/auth/register', {
    method: 'POST',
    body: { email: 'refine-tester@example.com', password: 'Password123!' },
  })
  check('测试账号注册成功', regRes.status === 200 && regRes.body?.ok === true)

  const loginRes = await api('/api/auth/login', {
    method: 'POST',
    body: { email: 'refine-tester@example.com', password: 'Password123!' },
  })
  const cookieHeader = String(loginRes.headers.get('set-cookie') || '').split(';')[0]
  check('测试账号登录拿到会话 Cookie', loginRes.status === 200 && cookieHeader.startsWith('sb_session='))

  const unverifiedRes = await api('/api/character/face-refine', {
    method: 'POST',
    headers: { Cookie: cookieHeader },
    body: {
      projectId: 'face-demo',
      sourceImageUrl: '/project-assets/face-demo/hero-orig.png',
      modelKey: 'face-platform-model',
      mode: 'global',
    },
  })
  check(
    '平台托管未验证邮箱返回 403 email_unverified',
    unverifiedRes.status === 403 && unverifiedRes.body?.code === 'email_unverified',
  )

  // 直接在隔离 billing.sqlite 标记邮箱已验证且余额置 0，验证 402 余额不足
  const bdb = new DatabaseSync(billingDbFile)
  const userRow = bdb.prepare('SELECT id FROM users WHERE email = ?').get('refine-tester@example.com')
  bdb.prepare("UPDATE users SET email_verified_at = datetime('now') WHERE id = ?").run(userRow.id)
  bdb.prepare('UPDATE wallets SET balance_micro = 0, hold_micro = 0 WHERE user_id = ?').run(userRow.id)

  const lowBalanceRes = await api('/api/character/face-refine', {
    method: 'POST',
    headers: { Cookie: cookieHeader },
    body: {
      projectId: 'face-demo',
      sourceImageUrl: '/project-assets/face-demo/hero-orig.png',
      modelKey: 'face-platform-model',
      mode: 'global',
      preset: '电影纪实感',
    },
  })
  check(
    '平台托管余额不足返回 402 user_insufficient_credits',
    lowBalanceRes.status === 402 && lowBalanceRes.body?.code === 'user_insufficient_credits',
  )

  // 充值 50 credits（50_000_000 micro）后发起 P0 全局微调
  const INITIAL_MICRO = 50_000_000
  bdb.prepare('UPDATE wallets SET balance_micro = ?, hold_micro = 0 WHERE user_id = ?').run(INITIAL_MICRO, userRow.id)

  const globalRes = await api('/api/character/face-refine', {
    method: 'POST',
    headers: { Cookie: cookieHeader },
    body: {
      projectId: 'face-demo',
      characterId: 'hero_01',
      sourceImageUrl: '/project-assets/face-demo/hero-orig.png',
      modelKey: 'face-platform-model',
      mode: 'global',
      preset: '电影纪实感',
      skinTexture: 75,
      blemishes: ['毛孔', '细纹'],
      boneAsymmetry: 45,
      lighting: '自然窗光',
      identityLock: 92,
      customPrompt: '眼角微弱光斑',
    },
  })
  const walletAfterSuccess = bdb.prepare('SELECT balance_micro, hold_micro FROM wallets WHERE user_id = ?').get(userRow.id)
  const usageCount = bdb.prepare('SELECT COUNT(*) AS cnt FROM usage_events WHERE user_id = ?').get(userRow.id)?.cnt || 0
  check(
    '平台托管 P0 global 调用成功返回 { imageUrl, appliedPrompt, summaryTraits }',
    globalRes.status === 200 &&
      globalRes.body?.ok === true &&
      String(globalRes.body?.imageUrl || '').startsWith('/project-assets/face-demo/face-refine-hero01-') &&
      String(globalRes.body?.appliedPrompt || '').includes('电影纪实感') &&
      String(globalRes.body?.summaryTraits || '').includes('眼角微弱光斑'),
    globalRes.body?.imageUrl,
  )
  check(
    '平台托管结算扣费并写入消费账单，无残留冻结',
    walletAfterSuccess.balance_micro < INITIAL_MICRO && walletAfterSuccess.hold_micro === 0 && usageCount >= 1,
    `balance_micro=${walletAfterSuccess.balance_micro}, hold=${walletAfterSuccess.hold_micro}, usage=${usageCount}`,
  )

  // 上游失败时验证预扣冻结 100% 释放
  const balanceBeforeFail = walletAfterSuccess.balance_micro
  upstreamFailMode = true
  const failRes = await api('/api/character/face-refine', {
    method: 'POST',
    headers: { Cookie: cookieHeader },
    body: {
      projectId: 'face-demo',
      sourceImageUrl: '/project-assets/face-demo/hero-orig.png',
      modelKey: 'face-platform-model',
      mode: 'global',
      preset: '自然素颜肌',
    },
  })
  upstreamFailMode = false
  const walletAfterFail = bdb.prepare('SELECT balance_micro, hold_micro FROM wallets WHERE user_id = ?').get(userRow.id)
  check(
    '上游失败返回 500 且预扣冻结积分 100% 回滚释放',
    failRes.status === 500 &&
      walletAfterFail.balance_micro === balanceBeforeFail &&
      walletAfterFail.hold_micro === 0,
  )
  bdb.close()

  // 3c. BYOK 模式 P1 inpaint 端到端路由 + 落盘 PNG 像素断言
  const inpaintRes = await api('/api/character/face-refine', {
    method: 'POST',
    body: {
      projectId: 'face-demo',
      characterId: 'hero_inpaint',
      sourceImageUrl: '/project-assets/face-demo/hero-orig.png',
      modelKey: 'face-byok-model',
      mode: 'inpaint',
      preset: '轻熟岁月感',
      skinTexture: 65,
      blemishes: ['雀斑'],
      maskDataUrl: MASK_E2E_DATAURL,
      featherRadius: 6,
    },
  })
  check(
    'P1 inpaint 路由调用成功且落盘为无损 PNG',
    inpaintRes.status === 200 &&
      inpaintRes.body?.ok === true &&
      String(inpaintRes.body?.imageUrl || '').endsWith('.png') &&
      String(inpaintRes.body?.appliedPrompt || '').includes('局部精准微调模式'),
    inpaintRes.body?.imageUrl,
  )

  const savedFileName = decodeURIComponent(String(inpaintRes.body?.imageUrl || '').split('/').pop() || '')
  const savedDiskPath = savedFileName ? path.join(projectAssetsDir, savedFileName) : ''
  const savedDecoded =
    savedDiskPath && fs.existsSync(savedDiskPath) && fs.statSync(savedDiskPath).isFile()
      ? decodePngRgba(fs.readFileSync(savedDiskPath))
      : null

  let e2eOutsideMismatch = savedDecoded ? 0 : -1
  let e2eCoreMismatch = savedDecoded ? 0 : -1
  if (savedDecoded) {
    for (let y = 0; y < H_E2E; y++) {
      for (let x = 0; x < W_E2E; x++) {
        const o = (y * W_E2E + x) * 4
        const inside = x >= RECT_E2E.x0 && x <= RECT_E2E.x1 && y >= RECT_E2E.y0 && y <= RECT_E2E.y1
        if (!inside) {
          if (
            savedDecoded.rgba[o] !== ORIG_E2E_RGBA[o] ||
            savedDecoded.rgba[o + 1] !== ORIG_E2E_RGBA[o + 1] ||
            savedDecoded.rgba[o + 2] !== ORIG_E2E_RGBA[o + 2]
          ) {
            e2eOutsideMismatch++
          }
        } else {
          const dEdge = Math.min(x - RECT_E2E.x0 + 1, RECT_E2E.x1 - x + 1, y - RECT_E2E.y0 + 1, RECT_E2E.y1 - y + 1)
          if (dEdge >= 7) {
            if (savedDecoded.rgba[o] !== EDITED_E2E_RGBA[o]) e2eCoreMismatch++
          }
        }
      }
    }
  }
  const edgePixelR = savedDecoded ? savedDecoded.rgba[(32 * W_E2E + RECT_E2E.x0 + 2) * 4] : -1
  check(
    'P1 端到端落盘 PNG 像素断言：蒙版外 100% 原图、核心区新图、边缘平滑过渡',
    Boolean(savedDecoded) &&
      savedDecoded.width === W_E2E &&
      savedDecoded.height === H_E2E &&
      e2eOutsideMismatch === 0 &&
      e2eCoreMismatch === 0 &&
      edgePixelR > ORIG_E2E_RGBA[(32 * W_E2E + RECT_E2E.x0 + 2) * 4] &&
      edgePixelR < EDITED_E2E_RGBA[(32 * W_E2E + RECT_E2E.x0 + 2) * 4],
    `outsideMismatch=${e2eOutsideMismatch}, coreMismatch=${e2eCoreMismatch}, edgeR=${edgePixelR}`,
  )

  // 3d. 验证方舟 BYOK 通道同样携带原图 dataURL 与 appliedPrompt
  const arkRes = await api('/api/character/face-refine', {
    method: 'POST',
    body: {
      projectId: 'face-demo',
      sourceImageUrl: '/project-assets/face-demo/hero-orig.png',
      modelKey: 'face-ark-model',
      mode: 'global',
      preset: '硬朗写实风',
    },
  })
  const lastArkCall = [...upstreamCalls].reverse().find((c) => c.kind === 'ark-image')
  check(
    '方舟渠道成功调用并传入原图 dataURL 与去塑料感提示词',
    arkRes.status === 200 &&
      arkRes.body?.ok === true &&
      String(lastArkCall?.body?.image || '').startsWith('data:image/png;base64,') &&
      String(lastArkCall?.body?.prompt || '').includes('硬朗写实风'),
  )

  // 3e. 端到端验证结构化妆容预设、局部精调与参考妆容图经 /api/character/face-refine 正常执行
  const makeupRefDataUrl = pngToDataUrl(ORIG_E2E_PNG)
  const makeupE2eRes = await api('/api/character/face-refine', {
    method: 'POST',
    body: {
      projectId: 'face-demo',
      characterId: 'hero_makeup',
      sourceImageUrl: '/project-assets/face-demo/hero-orig.png',
      modelKey: 'face-byok-model',
      mode: 'global',
      preset: '自然素颜肌',
      makeup: {
        style: 'ancient_huadian',
        lipColor: 'classic_red',
        lipFinish: 'sheer_mist',
        eyeMakeup: 'red_tail',
        blush: 'under_eye',
        eyebrow: 'distant_willow',
        referenceImage: makeupRefDataUrl,
      },
      makeupRefImageUrl: makeupRefDataUrl,
    },
  })
  check(
    '端到端路由支持结构化妆容预设 + 局部精调 + 参考妆容图并产出中文特征摘要',
    makeupE2eRes.status === 200 &&
      makeupE2eRes.body?.ok === true &&
      String(makeupE2eRes.body?.appliedPrompt || '').includes('古风花钿') &&
      String(makeupE2eRes.body?.appliedPrompt || '').includes('复古正红') &&
      String(makeupE2eRes.body?.appliedPrompt || '').includes('参考妆容图迁移约束') &&
      String(makeupE2eRes.body?.summaryTraits || '').includes('古风花钿妆') &&
      String(makeupE2eRes.body?.summaryTraits || '').includes('含参考妆容图迁移'),
    makeupE2eRes.body?.summaryTraits,
  )
} finally {
  if (appServer) await new Promise((r) => appServer.close(r))
  await new Promise((r) => mockUpstream.close(r))
  try {
    fs.rmSync(tmpRoot, { recursive: true, force: true })
  } catch {
    /* ignore */
  }
}

console.log(`\n汇总：通过 ${passed} 项，失败 ${failed} 项`)
if (failed > 0) process.exit(1)
