import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  buildGridPanelRefinePrompt,
  compositePanelIntoGridImage,
  validateGridPanelRefineInput,
} from './server/storyboard-grid-refine.mjs'
import { decodePngToRgb, encodePngRgb } from './server/storyboard-grid.mjs'

let passed = 0
function check(name, fn) {
  fn()
  passed++
  console.log(`  [PASS] ${name}`)
}

async function checkAsync(name, fn) {
  await fn()
  passed++
  console.log(`  [PASS] ${name}`)
}

console.log('=== verify-grid-panel-refine.mjs ===')

// 1. 三档参数校验
check('detail 模式缺指令/标注/蒙版时拒绝', () => {
  const r = validateGridPanelRefineInput({ mode: 'detail', sourceImageUrl: '/a.png', cellIndex: 1 })
  assert.equal(r.ok, false)
})

check('detail 模式带指令通过', () => {
  const r = validateGridPanelRefineInput({
    mode: 'detail',
    sourceImageUrl: '/a.png',
    cellIndex: 3,
    prompt: '眼神更凌厉',
  })
  assert.equal(r.ok, true)
  assert.equal(r.data.cellIndex, 3)
})

check('shot_reframe 模式带景别胶囊通过', () => {
  const r = validateGridPanelRefineInput({
    mode: 'shot_reframe',
    sourceImageUrl: '/a.png',
    shotSize: 'low_angle',
    neighborImageUrls: ['/n1.png', '/n2.png'],
  })
  assert.equal(r.ok, true)
  const built = buildGridPanelRefinePrompt(r.data)
  assert.match(built.prompt, /SHOT REFRAME/)
  assert.equal(built.refImageUrls[0], '/n1.png')
})

check('layout_3d 模式带 Blender 白模帧与局部标注/微调参数通过且白模帧置顶', () => {
  const r = validateGridPanelRefineInput({
    mode: 'layout_3d',
    sourceImageUrl: '/a.png',
    layout3dSource: 'whitebox',
    layout3dRefUrl: 'data:image/jpeg;base64,AAAA',
    neighborImageUrls: ['/n1.png'],
    layout3dMeta: {
      focalPreset: '35mm 中景',
      pitchDeg: 15,
      subjectPosition: '偏右',
      actionPace: '常规节奏',
      motionDir: '原地转身',
      cameraCurve: '环绕推进',
      lockedFrameSec: 1.4,
    },
    annotations: [
      { type: 'box', x: 0.54, y: 0.32, w: 0.16, h: 0.24, instruction: '右手举起怀表幅度加大' },
    ],
  })
  assert.equal(r.ok, true)
  const built = buildGridPanelRefinePrompt(r.data)
  assert.match(built.prompt, /BLENDER WHITEBOX PREVIS/)
  assert.match(built.prompt, /3D \/ WHITEBOX REFINE PARAMS:.*35mm 中景.*\+15°仰拍.*锁定动作帧=1\.4s/)
  assert.match(built.prompt, /LOCAL 3D \/ MOTION ANNOTATIONS:[\s\S]*右手举起怀表幅度加大/)
  assert.equal(built.refImageUrls[0], 'data:image/jpeg;base64,AAAA')
  assert.equal(built.refImageUrls[1], '/n1.png')
})

// 2. 无损贴回合成校验（其余 3 格像素 100% 不动）
await checkAsync('无损贴回合成：仅替换第 3 格，其余 3 格像素 100% 保持原样', async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'grid-panel-refine-'))
  try {
    const projId = 'demo-proj'
    const assetsDir = path.join(tmpRoot, 'projects', projId, 'assets')
    fs.mkdirSync(assetsDir, { recursive: true })

    // 构造 40x40 2x2 四色测试大图：左上红、右上绿、左下蓝、右下黄
    const W = 40
    const H = 40
    const rgb = Buffer.alloc(W * H * 3)
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const off = (y * W + x) * 3
        if (y < 20 && x < 20) {
          rgb[off] = 220; rgb[off + 1] = 20; rgb[off + 2] = 20
        } else if (y < 20 && x >= 20) {
          rgb[off] = 20; rgb[off + 1] = 200; rgb[off + 2] = 20
        } else if (y >= 20 && x < 20) {
          rgb[off] = 20; rgb[off + 1] = 40; rgb[off + 2] = 220
        } else {
          rgb[off] = 230; rgb[off + 1] = 210; rgb[off + 2] = 20
        }
      }
    }
    fs.writeFileSync(path.join(assetsDir, 'full.png'), encodePngRgb(W, H, rgb))

    // 构造 20x20 纯白单格精修图（替换第 3 格 = 左下角）
    const pRgb = Buffer.alloc(20 * 20 * 3, 250)
    fs.writeFileSync(path.join(assetsDir, 'panel3.png'), encodePngRgb(20, 20, pRgb))

    const res = await compositePanelIntoGridImage({
      appRoot: tmpRoot,
      projectId: projId,
      fullImageUrl: `/project-assets/${projId}/full.png`,
      refinedPanelUrl: `/project-assets/${projId}/panel3.png`,
      cellIndex: 3,
      layout: '2x2',
      aspect: '16:9',
      xSplits: [0.5],
      ySplits: [0.5],
      trimBorderPx: 0,
    })

    const outName = path.basename(res.fullImageUrl)
    const outDecoded = decodePngToRgb(fs.readFileSync(path.join(assetsDir, outName)))
    const px = (x, y) => {
      const o = (y * outDecoded.width + x) * 3
      return [outDecoded.rgb[o], outDecoded.rgb[o + 1], outDecoded.rgb[o + 2]]
    }
    // 第 1、2、4 格完全不动
    assert.deepEqual(px(5, 5), [220, 20, 20], '第 1 格应保持原样')
    assert.deepEqual(px(30, 5), [20, 200, 20], '第 2 格应保持原样')
    assert.deepEqual(px(30, 30), [230, 210, 20], '第 4 格应保持原样')
    // 第 3 格已替换为纯白
    assert.deepEqual(px(5, 30), [250, 250, 250], '第 3 格应替换为精修图')
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true })
  }
})

// 3. 技能包与 SkillSelect 白名单检查
check('storyboard-panel-refine 技能包存在且已接入 SkillSelect 白名单', () => {
  const skillMd = fs.readFileSync('skills/storyboard-panel-refine/SKILL.md', 'utf8')
  assert.match(skillMd, /name:\s*storyboard-panel-refine/)
  const skillSelect = fs.readFileSync('src/SkillSelect.tsx', 'utf8')
  assert.match(skillSelect, /grid_panel_refine/)
  assert.match(skillSelect, /storyboard-panel-refine/)
})

// 4. 零硬编码色值与 billing guard 检查
check('gridPanelRefine.css 零硬编码色值', () => {
  const css = fs.readFileSync('src/gridPanelRefine.css', 'utf8')
  assert.equal(/#[0-9a-fA-F]{3,8}\b/.test(css), false, '不应包含十六进制硬编码色值')
  assert.equal(/\brgba?\s*\(/.test(css), false, '不应包含 rgb/rgba 硬编码色值')
})

check('server/app.ts 单格精修路由走统一 billing guard 与 1K/2K/4K 规格', () => {
  const appTs = fs.readFileSync('server/app.ts', 'utf8')
  assert.match(appTs, /\/api\/storyboard-grid\/panel-refine/)
  assert.match(appTs, /\/api\/storyboard-grid\/panel-composite/)
  const slice = appTs.slice(appTs.indexOf('/api/storyboard-grid/panel-refine'))
  assert.match(slice, /guardApimartImage/)
  assert.match(slice, /parseImageResolutionInput/)
})

console.log(`ALL ${passed} CHECKS PASSED`)
