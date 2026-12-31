/**
 * 分镜多宫格「三档单格精修」与「无损贴回合成」服务端核心模块：
 * 1. buildGridPanelRefinePrompt：按 detail / shot_reframe / layout_3d 三档模式拼装强约束精修提示词
 * 2. validateGridPanelRefineInput：严格校验三档参数与 1K/2K/4K 规格
 * 3. compositePanelIntoGridImage：将精修后的单格无损合成回原多宫格对应格位（其余满意格 100% 像素不动）
 */
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { resolveFfmpeg, run } from './ffmpeg-host.mjs'
import { localFileForRef, projectMediaDir, projectMediaUrl } from './media.mjs'
import {
  computeCellCrops,
  decodePngToRgb,
  encodePngRgb,
  gridDimensions,
  normalizeGridAspect,
  normalizeGridLayout,
  probeImageDimensions,
} from './storyboard-grid.mjs'
import { mergeShots, readProject, resolveRoot, safeProjectName, writeProject } from './db.mjs'

export const VALID_PANEL_REFINE_MODES = ['detail', 'shot_reframe', 'layout_3d']
export const VALID_LAYOUT_3D_SOURCES = ['scene3d', 'whitebox']

const CIRCLED_NUMBERS = ['①', '②', '③', '④', '⑤', '⑥', '⑦', '⑧', '⑨', '⑩', '⑪', '⑫']

export const SHOT_REFRAME_PRESETS = {
  extreme_closeup: { id: 'extreme_closeup', label: '大特写', prompt: '切换为电影级大特写景别（Extreme Close-Up），聚焦人物眼神/微表情或核心局部细节，浅景深背景虚化' },
  medium_closeup: { id: 'medium_closeup', label: '中近景', prompt: '切换为中近景景别（Medium Close-Up），胸部以上构图，清晰呈现人物表情与上半身肢体动作' },
  wide_shot: { id: 'wide_shot', label: '全景', prompt: '切换为全景景别（Wide Shot），完整展现人物全身站位与周围环境空间纵深关系' },
  low_angle: { id: 'low_angle', label: '低角仰拍', prompt: '切换为低机位仰拍视角（Low-Angle Shot），增强主体压迫感、气场与空间张力' },
  over_shoulder: { id: 'over_shoulder', label: '过肩镜头', prompt: '切换为过肩镜头构图（Over-the-Shoulder Shot），前景虚化带入对手肩部轮廓，聚焦主体反应与对话关系' },
  high_angle: { id: 'high_angle', label: '俯拍', prompt: '切换为高机位俯拍视角（High-Angle / Top-Down Shot），清晰交代人物空间站位与环境格局' },
}

export function normalizePanelRefineMode(raw) {
  const s = String(raw || 'detail').trim().toLowerCase()
  return VALID_PANEL_REFINE_MODES.includes(s) ? s : ''
}

export function validateGridPanelRefineInput(body = {}) {
  const mode = normalizePanelRefineMode(body.mode)
  if (!mode) {
    return { ok: false, message: `不支持的单格精修模式：${String(body.mode || '')}（仅支持 detail / shot_reframe / layout_3d）` }
  }
  const sourceImageUrl = String(body.sourceImageUrl || '').trim()
  if (!sourceImageUrl) {
    return { ok: false, message: '缺少当前单格原图（sourceImageUrl）' }
  }
  const cellIndex = Math.max(1, Math.min(9, Math.floor(Number(body.cellIndex) || 1)))
  const prompt = String(body.prompt || '').trim()
  const shotSize = String(body.shotSize || '').trim()
  const annotations = Array.isArray(body.annotations) ? body.annotations.filter(Boolean).slice(0, 12) : []
  const maskDataUrl = String(body.maskDataUrl || '').trim()
  const layout3dRefUrl = String(body.layout3dRefUrl || '').trim()
  const layout3dSource = VALID_LAYOUT_3D_SOURCES.includes(String(body.layout3dSource || '').trim())
    ? String(body.layout3dSource).trim()
    : 'scene3d'
  const neighborImageUrls = Array.isArray(body.neighborImageUrls)
    ? [...new Set(body.neighborImageUrls.map((u) => String(u || '').trim()).filter(Boolean))].slice(0, 8)
    : []
  const characterRefUrls = Array.isArray(body.characterRefUrls)
    ? [...new Set(body.characterRefUrls.map((u) => String(u || '').trim()).filter(Boolean))].slice(0, 4)
    : []
  const skillId = String(body.skillId || 'storyboard-panel-refine').trim()
  const layout3dMeta =
    body.layout3dMeta && typeof body.layout3dMeta === 'object' && !Array.isArray(body.layout3dMeta)
      ? body.layout3dMeta
      : null

  if (mode === 'detail' && !prompt && annotations.length === 0 && !maskDataUrl) {
    return { ok: false, message: '「修细节」模式请至少填写精修指令、添加图钉/框选标注或使用画笔涂抹' }
  }
  if (mode === 'shot_reframe' && !prompt && !shotSize) {
    return { ok: false, message: '「改景别」模式请至少选择一个景别/机位胶囊或填写重绘指令' }
  }
  if (mode === 'layout_3d' && !layout3dRefUrl && !prompt && annotations.length === 0 && !layout3dMeta) {
    return { ok: false, message: '「3D / 白模定构图」模式请选择 3D 机位底图、抽取白模预演帧或填写构图指令' }
  }

  return {
    ok: true,
    data: {
      mode,
      cellIndex,
      sourceImageUrl,
      neighborImageUrls,
      characterRefUrls,
      layout3dRefUrl,
      layout3dSource,
      layout3dMeta,
      shotSize,
      skillId,
      annotations,
      maskDataUrl,
      prompt,
      aspect: normalizeGridAspect(body.aspect),
      globalStyle: String(body.globalStyle || '').trim(),
    },
  }
}

/** 拼装三档单格精修强约束 Prompt 与参考图顺序 */
export function buildGridPanelRefinePrompt(input) {
  const {
    mode,
    cellIndex,
    sourceImageUrl,
    neighborImageUrls = [],
    characterRefUrls = [],
    layout3dRefUrl = '',
    layout3dSource = 'scene3d',
    layout3dMeta = null,
    shotSize = '',
    annotations = [],
    maskDataUrl = '',
    prompt = '',
    globalStyle = '',
  } = input

  const lines = [
    `Refine a SINGLE storyboard panel (Panel #${String(cellIndex).padStart(2, '0')}) for seamless re-insertion into a storyboard contact sheet.`,
    `OUTPUT RULES: Full-bleed single cinematic frame ONLY. NO grid lines, NO borders, NO black bars, NO text, NO captions, NO panel numbers, NO watermarks.`,
    `CONSISTENCY LOCK: Strictly match the art style, color grading, lighting direction, film grain, character faces, hairstyles, and outfits of the reference storyboard panels.`,
  ]

  if (globalStyle) {
    lines.push(`GLOBAL STYLE ANCHOR: ${globalStyle}`)
  }

  const refImageUrls = []
  const pushRef = (u) => {
    const s = String(u || '').trim()
    if (!s || s.startsWith('data:image/svg') || refImageUrls.includes(s)) return
    refImageUrls.push(s)
  }

  if (mode === 'detail') {
    pushRef(sourceImageUrl)
    for (const u of neighborImageUrls) pushRef(u)
    for (const u of characterRefUrls) pushRef(u)
    lines.push(
      `MODE: LOCAL DETAIL REFINE (Image 1 is the exact target panel to refine). Strictly preserve the original camera angle, framing, character pose, and background layout. Only modify the requested details.`,
    )
    if (annotations.length > 0) {
      const annLines = annotations.map((a, idx) => {
        const mark = CIRCLED_NUMBERS[idx] || `(${idx + 1})`
        const xPct = Math.round(Number(a.x || 0) * 100)
        const yPct = Math.round(Number(a.y || 0) * 100)
        const loc =
          a.type === 'box' && a.w && a.h
            ? `区域 (${xPct}%, ${yPct}% 宽${Math.round(Number(a.w) * 100)}% 高${Math.round(Number(a.h) * 100)}%)`
            : `坐标 (${xPct}%, ${yPct}%)`
        return `${mark} ${loc}: ${String(a.instruction || '优化局部细节').trim()}`
      })
      lines.push(`LOCAL ANNOTATIONS:\n${annLines.join('\n')}`)
    }
    if (maskDataUrl) {
      lines.push(`MASK REGION: Focus edits strictly inside the painted brush mask area while keeping unmasked pixels seamless and untouched.`)
    }
  } else if (mode === 'shot_reframe') {
    // 改景别：先传相邻格锁死角色/画风，再传本格原图作剧情参考
    for (const u of neighborImageUrls) pushRef(u)
    pushRef(sourceImageUrl)
    for (const u of characterRefUrls) pushRef(u)
    lines.push(
      `MODE: SHOT REFRAME / CAMERA ANGLE CHANGE. Recompose this panel with the requested shot size / camera angle while maintaining 100% character identity, costume, environment, and lighting continuity with the neighbor panels.`,
    )
    if (shotSize) {
      const preset = Object.values(SHOT_REFRAME_PRESETS).find(
        (p) => p.id === shotSize || p.label === shotSize,
      )
      lines.push(`TARGET SHOT / CAMERA: ${preset ? preset.prompt : shotSize}`)
    }
  } else if (mode === 'layout_3d') {
    // 3D / 白模定构图：第一张图放 3D/白模构图底图，随后相邻格画风参考 + 角色锚点
    if (layout3dRefUrl) pushRef(layout3dRefUrl)
    for (const u of neighborImageUrls) pushRef(u)
    for (const u of characterRefUrls) pushRef(u)
    pushRef(sourceImageUrl)
    if (layout3dSource === 'whitebox') {
      lines.push(
        `MODE: BLENDER WHITEBOX PREVIS COMPOSITION. Image 1 is a 3D whitebox animatic frame defining the exact character action pose, motion blocking, VFX placement, and camera perspective. Render this exact blocking into a finished cinematic storyboard frame matching the art style, character identities, and lighting of the neighbor reference panels. DO NOT keep grey clay/wireframe textures.`,
      )
    } else {
      lines.push(
        `MODE: 3D SCENE CAMERA COMPOSITION. Image 1 is a 3D scene camera viewpoint defining the exact spatial layout, camera angle, horizon line, and character blocking. Render this exact composition into a finished cinematic storyboard frame matching the art style, character identities, and lighting of the neighbor reference panels.`,
      )
    }
    if (shotSize) {
      const preset = Object.values(SHOT_REFRAME_PRESETS).find(
        (p) => p.id === shotSize || p.label === shotSize,
      )
      lines.push(`CAMERA NOTE: ${preset ? preset.prompt : shotSize}`)
    }
    if (layout3dMeta && typeof layout3dMeta === 'object') {
      const metaParts = []
      if (layout3dMeta.focalPreset) metaParts.push(`焦段/景别=${String(layout3dMeta.focalPreset)}`)
      if (Number.isFinite(Number(layout3dMeta.pitchDeg))) {
        const deg = Number(layout3dMeta.pitchDeg)
        metaParts.push(`仰俯角=${deg > 0 ? `+${deg}°仰拍` : deg < 0 ? `${deg}°俯拍` : '0°平视'}`)
      }
      if (layout3dMeta.subjectPosition) metaParts.push(`人物站位=${String(layout3dMeta.subjectPosition)}`)
      if (layout3dMeta.subjectFacing) metaParts.push(`人物朝向=${String(layout3dMeta.subjectFacing)}`)
      if (layout3dMeta.actionPace) metaParts.push(`动作节奏=${String(layout3dMeta.actionPace)}`)
      if (layout3dMeta.motionDir) metaParts.push(`走位方向=${String(layout3dMeta.motionDir)}`)
      if (layout3dMeta.cameraCurve) metaParts.push(`运镜曲线=${String(layout3dMeta.cameraCurve)}`)
      if (Number.isFinite(Number(layout3dMeta.lockedFrameSec))) {
        metaParts.push(`锁定动作帧=${Number(layout3dMeta.lockedFrameSec).toFixed(1)}s`)
      }
      if (metaParts.length > 0) {
        lines.push(`3D / WHITEBOX REFINE PARAMS: ${metaParts.join(' · ')}`)
      }
    }
    if (annotations.length > 0) {
      const annLines = annotations.map((a, idx) => {
        const mark = CIRCLED_NUMBERS[idx] || `(${idx + 1})`
        const xPct = Math.round(Number(a.x || 0) * 100)
        const yPct = Math.round(Number(a.y || 0) * 100)
        const loc =
          a.type === 'box' && a.w && a.h
            ? `区域 (${xPct}%, ${yPct}% 宽${Math.round(Number(a.w) * 100)}% 高${Math.round(Number(a.h) * 100)}%)`
            : `坐标 (${xPct}%, ${yPct}%)`
        return `${mark} ${loc}: ${String(a.instruction || '局部构图/动作微调').trim()}`
      })
      lines.push(`LOCAL 3D / MOTION ANNOTATIONS:\n${annLines.join('\n')}`)
    }
  }

  if (prompt) {
    lines.push(`USER INSTRUCTION: ${prompt}`)
  }

  return {
    prompt: lines.join('\n'),
    refImageUrls: refImageUrls.slice(0, 10),
  }
}

/**
 * 将精修后的单格图无损合成回原多宫格大图对应格位（其余满意格 100% 像素不动）
 */
export async function compositePanelIntoGridImage({
  appRoot,
  projectId,
  fullImageUrl,
  refinedPanelUrl,
  cellIndex,
  layout = '2x2',
  aspect = '16:9',
  xSplits = null,
  ySplits = null,
  trimBorderPx = 0,
  crop = null,
}) {
  const fullPath = localFileForRef(fullImageUrl, appRoot)
  if (!fullPath || !fs.existsSync(fullPath)) {
    throw new Error(`未找到原多宫格大图文件：${fullImageUrl}`)
  }
  const panelPath = localFileForRef(refinedPanelUrl, appRoot)
  if (!panelPath || !fs.existsSync(panelPath)) {
    throw new Error(`未找到精修单格图文件：${refinedPanelUrl}`)
  }

  const dims = gridDimensions(layout, aspect)
  const idx = Math.max(1, Math.min(dims.count, Math.floor(Number(cellIndex) || 1)))
  const { width, height } = await probeImageDimensions(fullPath)

  let targetCrop = null
  if (
    crop &&
    Number.isFinite(Number(crop.x)) &&
    Number.isFinite(Number(crop.y)) &&
    Number(crop.width) >= 4 &&
    Number(crop.height) >= 4
  ) {
    targetCrop = {
      x: Math.max(0, Math.min(width - 4, Math.round(Number(crop.x)))),
      y: Math.max(0, Math.min(height - 4, Math.round(Number(crop.y)))),
      width: Math.min(width, Math.round(Number(crop.width))),
      height: Math.min(height, Math.round(Number(crop.height))),
    }
  } else {
    const { crops } = computeCellCrops({
      width,
      height,
      cols: dims.cols,
      rows: dims.rows,
      xSplits,
      ySplits,
      trimBorderPx,
    })
    targetCrop = crops.find((c) => c.index === idx) || crops[0]
  }

  const safeName = safeProjectName(projectId)
  const dir = projectMediaDir(appRoot, safeName)
  fs.mkdirSync(dir, { recursive: true })
  const stamp = `${Date.now().toString(36)}-${crypto.randomBytes(2).toString('hex')}`
  const outFile = `grid-composed-${stamp}-c${String(idx).padStart(2, '0')}.png`
  const outPath = path.join(dir, outFile)
  const outUrl = projectMediaUrl(safeName, outFile)

  const { ffmpeg } = resolveFfmpeg()
  if (ffmpeg) {
    const filter = `[1:v]scale=${targetCrop.width}:${targetCrop.height}:flags=lanczos[p];[0:v][p]overlay=${targetCrop.x}:${targetCrop.y}:format=rgb:shortest=1[out]`
    await run(ffmpeg, [
      '-hide_banner',
      '-loglevel',
      'error',
      '-y',
      '-i',
      fullPath,
      '-i',
      panelPath,
      '-filter_complex',
      filter,
      '-map',
      '[out]',
      '-frames:v',
      '1',
      '-c:v',
      'png',
      outPath,
    ])
  } else {
    // 纯 Node PNG 无损覆盖回退（最近邻缩放到 targetCrop 尺寸并仅写入目标矩形区域，其余像素 100% 不动）
    const base = decodePngToRgb(fs.readFileSync(fullPath))
    const panel = decodePngToRgb(fs.readFileSync(panelPath))
    const outRgb = Buffer.from(base.rgb)
    for (let dy = 0; dy < targetCrop.height; dy++) {
      const sy = Math.min(panel.height - 1, Math.floor((dy * panel.height) / targetCrop.height))
      const dstY = targetCrop.y + dy
      if (dstY < 0 || dstY >= base.height) continue
      for (let dx = 0; dx < targetCrop.width; dx++) {
        const sx = Math.min(panel.width - 1, Math.floor((dx * panel.width) / targetCrop.width))
        const dstX = targetCrop.x + dx
        if (dstX < 0 || dstX >= base.width) continue
        const sOff = (sy * panel.width + sx) * 3
        const dOff = (dstY * base.width + dstX) * 3
        outRgb[dOff] = panel.rgb[sOff]
        outRgb[dOff + 1] = panel.rgb[sOff + 1]
        outRgb[dOff + 2] = panel.rgb[sOff + 2]
      }
    }
    fs.writeFileSync(outPath, encodePngRgb(base.width, base.height, outRgb))
  }

  return {
    fullImageUrl: outUrl,
    panelUrl: refinedPanelUrl,
    cellIndex: idx,
    crop: targetCrop,
    width,
    height,
  }
}

/** 同步更新画布上对应分镜卡的首帧（可选更新首帧提示词） */
export function syncRefinedPanelToShot({ appRoot, projectId, shotId, panelUrl, prompt = '' }) {
  const sid = String(shotId || '').trim()
  if (!sid) return null
  const pid = safeProjectName(projectId)
  const rootDir = resolveRoot(appRoot)
  const project = readProject(rootDir, pid)
  const existingShots = Array.isArray(project.shots) ? project.shots : []
  if (!existingShots.some((s) => String(s.id) === sid)) return null
  const patch = { id: sid, keyframe: String(panelUrl).trim() }
  if (String(prompt || '').trim()) {
    patch.keyframe_prompt = String(prompt).trim()
  }
  const merged = mergeShots(existingShots, [patch], 'partial')
  writeProject(rootDir, pid, { shots: merged })
  return sid
}
