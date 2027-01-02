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
  cowboy_shot: { id: 'cowboy_shot', label: '牛仔镜七分身', prompt: '切换为牛仔镜七分身景别（Cowboy Shot / Medium Full Shot），大腿中部以上构图，兼顾人物神态、手部动作与腰间装备姿态张力' },
  wide_shot: { id: 'wide_shot', label: '全景', prompt: '切换为全景景别（Wide Shot），完整展现人物全身站位与周围环境空间纵深关系' },
  extreme_wide_shot: { id: 'extreme_wide_shot', label: '大远景', prompt: '切换为电影级大远景景别（Extreme Wide Shot / Establishing Shot），主体在宏大环境中占比缩小，突出空间尺度、地理氛围与环境压迫感' },
  // 向后兼容旧版景别/机位 ID
  low_angle: { id: 'low_angle', label: '低角仰拍', prompt: '切换为低机位仰拍视角（Low-Angle Shot），增强主体压迫感、气场与空间张力' },
  over_shoulder: { id: 'over_shoulder', label: '过肩镜头', prompt: '切换为过肩镜头构图（Over-the-Shoulder Shot），前景虚化带入对手肩部轮廓，聚焦主体反应与对话关系' },
  high_angle: { id: 'high_angle', label: '俯拍', prompt: '切换为高机位俯拍视角（High-Angle / Top-Down Shot），清晰交代人物空间站位与环境格局' },
}

export const COMPOSITION_ANGLE_PRESETS = {
  // 1. 构图几何
  frame_in_frame: { id: 'frame_in_frame', label: '框式构图 (Frame in Frame)', prompt: '采用框式构图（Frame in Frame Composition），利用门框、窗格、走廊拱门或前景结构自然框住主体人物，强化窥视感、聚焦度与画中画空间层次' },
  leading_lines: { id: 'leading_lines', label: '引导线构图 (Leading Lines)', prompt: '采用引导线构图（Leading Lines Composition），利用道路、走廊透视线、栏杆、光束或建筑线条将视觉焦点强力汇聚至主体人物，增强纵深动势' },
  diagonal_tension: { id: 'diagonal_tension', label: '对角线张力 (Diagonal Tension)', prompt: '采用对角线张力构图（Diagonal Dynamic Composition），让主体姿态、武器/动作轨迹或环境主结构沿画面对角线展开，制造强烈戏剧冲突与不稳定动感' },
  negative_space: { id: 'negative_space', label: '负空间留白 (Negative Space)', prompt: '采用大面积负空间留白构图（Negative Space Composition），将主体置于画面一侧并保留大块干净克制的环境留白，凸显孤独感、压抑氛围与电影级呼吸感' },
  looking_room: { id: 'looking_room', label: '视线留白 (Looking Room)', prompt: '采用视线留白构图（Looking Room / Lead Room），在主体人物面朝与视线延伸的方向预留充足画面空间，自然引导观众视线并暗示画外对手或目标' },
  triangular: { id: 'triangular', label: '三角构图 (Triangular)', prompt: '采用稳定三角构图（Triangular Composition），将主体头肩、肢体或多名人物/道具排布为清晰几何三角形关系，赋予画面稳固权威或古典戏剧平衡感' },
  rule_of_thirds: { id: 'rule_of_thirds', label: '三分法构图', prompt: '采用经典三分法构图（Rule of Thirds），将主体人物眼睛与核心视觉焦点精准落于黄金三分线交点，留出呼吸空间与视线引导' },
  center_symmetry: { id: 'center_symmetry', label: '中心对称', prompt: '采用强仪式感中心对称构图（Centered Symmetrical Composition），主体居中对齐建筑或场景中轴线，左右构图平衡庄重' },

  // 2. 景深层次
  blurred_foreground: { id: 'blurred_foreground', label: '前景虚焦偷窥 (Blurred Foreground)', prompt: '采用前景虚焦偷窥构图（Blurred Foreground / Voyeuristic Framing），在镜头极近处加入大幅虚化的物体、门缝、枝叶或人群肩影遮挡边缘，营造隐蔽窥视感与前中后三层纵深' },
  shallow_dof: { id: 'shallow_dof', label: '极浅景深 (Shallow DOF / Bokeh)', prompt: '采用极浅景深大光圈虚化（Ultra-Shallow Depth of Field, f/1.4 Creamy Bokeh），仅精准合焦于主体人物眼部与面部细节，前景与背景化为柔和电影级光斑虚化' },
  deep_focus: { id: 'deep_focus', label: '深焦全景深 (Deep Focus)', prompt: '采用深焦全景深构图（Deep Focus Cinematography），前景人物、中景动作与远景环境细节全部锐利清晰，同一画面内同时承载多层叙事信息' },
  selective_focus: { id: 'selective_focus', label: '局部聚焦 (Selective Focus)', prompt: '采用局部选择性聚焦（Selective Rack Focus），将焦平面精准锁定在关键局部元素（如眼神、手部道具或关键线索），其余区域自然虚化以强化叙事指向' },

  // 3. 戏剧机位
  worms_eye: { id: 'worms_eye', label: "贴地虫眼 (Worm's-Eye)", prompt: "采用极端贴地虫眼仰拍视角（Extreme Worm's-Eye View），机位紧贴地面大幅向上仰视，建筑与主体产生强烈垂直汇聚透视，赋予压倒性威严与震撼尺度" },
  ultra_wide_16mm: { id: 'ultra_wide_16mm', label: '极广角强透视 (16mm Ultra-Wide)', prompt: '采用 16mm 极广角强透视镜头（16mm Ultra-Wide Lens Perspective），强化近大远小的空间夸张畸变与边缘张力，让前景主体贴近镜头且环境纵深极具冲击力' },
  telephoto_135mm: { id: 'telephoto_135mm', label: '长焦压缩 (135mm Telephoto)', prompt: '采用 135mm 长焦空间压缩镜头（135mm Telephoto Lens Compression），大幅压缩前景与背景的视觉距离，使远景建筑/人群紧贴主体身后，营造紧凑压迫感与电影级质感' },
  following_shot: { id: 'following_shot', label: '背影入画 (Following Shot)', prompt: '采用背影跟随入画视角（Following Shot from Behind），机位位于主体人物后方略偏侧，展现其背影、衣摆与前方展开的场景空间，增强代入感与前行悬念' },
  low_angle_up: { id: 'low_angle_up', label: '低角度仰拍', prompt: '采用低角度仰拍视角（Low-Angle Upward Shot），机位下沉向上仰视主体，强化压迫感、气场与空间纵深张力' },
  high_angle_down: { id: 'high_angle_down', label: '高角度俯拍', prompt: '采用高角度俯拍视角（High-Angle Downward Shot），机位抬高向下俯视主体与地面格局，清晰交代空间站位关系' },
  ots: { id: 'ots', label: '过肩镜头 (OTS)', prompt: '采用标准过肩镜头（Over-the-Shoulder Shot），前景虚化保留对手肩部与后脑轮廓，精准锁定主体表情与双人对话关系' },
  dutch_angle: { id: 'dutch_angle', label: '荷兰斜角 (Dutch Angle)', prompt: '采用荷兰斜角倾斜构图（Dutch Angle / Tilted Horizon），地平线适度倾斜 12°–18°，强化悬疑不安、冲突爆发或情绪失衡张力' },

  // 4. 光影构图
  chiaroscuro: { id: 'chiaroscuro', label: '明暗分割 (Chiaroscuro)', prompt: '采用强明暗分割光影构图（Chiaroscuro High-Contrast Lighting），硬质侧光将人物面部与场景清晰切割为明亮高光区与深邃阴影区，凸显内心挣扎与黑色电影质感' },
  silhouette_backlight: { id: 'silhouette_backlight', label: '逆光剪影 (Silhouette Backlight)', prompt: '采用强烈逆光剪影构图（Dramatic Silhouette Backlight），主体背对强光源形成高对比度暗部剪影与清晰轮廓光（Rim Light），营造神秘史诗感与视觉冲击' },
  warm_cool_split: { id: 'warm_cool_split', label: '冷暖撞色纵深 (Warm-Cool Split)', prompt: '采用冷暖撞色纵深布光构图（Warm-Cool Color Contrast Split），前景与背景或左右两侧形成鲜明暖琥珀光与冷青蓝光对撞，显著拉开空间层次与情绪张力' },
  spotlight_key: { id: 'spotlight_key', label: '主光聚焦 (Spotlight Key)', prompt: '采用舞台感主光聚焦构图（Focused Spotlight Key Light），一束集中顶光或侧主光精准打亮主体人物，周围环境自然压暗衰减，形成绝对视觉中心' },

  // 5. 叙事反差
  scale_contrast: { id: 'scale_contrast', label: '巨物反差 (Scale Contrast)', prompt: '采用巨物尺度反差构图（Monumental Scale Contrast），将渺小的主体人物与巍峨巨型建筑、怪兽、机械或自然奇观并置，形成强烈体量对比与史诗压迫感' },
  tight_headroom: { id: 'tight_headroom', label: '压迫顶框 (Tight Headroom)', prompt: '采用压迫顶框构图（Tight Headroom / Claustrophobic Framing），画幅上缘紧贴甚至微切主体头顶，大幅压缩顶部呼吸空间，制造窒息感、紧张压迫与情绪逼近' },

  // 向后兼容旧版构图 ID
  foreground_depth: { id: 'foreground_depth', label: '前景遮挡纵深', prompt: '采用前景遮挡纵深构图（Foreground Framing & Depth），前景加入适度虚化的门框/物体/肩影形成前中后三层空间纵深' },
}

export const SPATIAL_AXIS_PRESETS = {
  keep_180_axis: { id: 'keep_180_axis', label: '严守 180° 轴线不越轴', prompt: '严格遵守 180° 关系轴线规则（180-Degree Rule），机位与相邻格保持在轴线同一侧，严禁左右站位互换或越轴跳向' },
  subject_face_left: { id: 'subject_face_left', label: '主体朝左', prompt: '严格锁定主体人物位于画面偏右并面向画面左侧（Subject Facing Left），视线与身体朝向明确向左' },
  subject_face_right: { id: 'subject_face_right', label: '主体朝右', prompt: '严格锁定主体人物位于画面偏左并面向画面右侧（Subject Facing Right），视线与身体朝向明确向右' },
  eyeline_match: { id: 'eyeline_match', label: '正反打视线对齐', prompt: '严格执行正反打视线匹配（Eyeline Match），根据相邻格对手位置精准对齐眼神落点与仰俯角度，确保双人对话视线严丝合缝' },
}

export const SCALE_RATIO_PRESETS = {
  fix_height_diff: { id: 'fix_height_diff', label: '修正双人身高差', prompt: '严格修正并统一双人真实身高差比例（Consistent Height Difference），保持角色头顶与肩部相对高度与相邻格设定一致，绝不忽高忽矮' },
  align_eyeline_height: { id: 'align_eyeline_height', label: '拉齐视线高度', prompt: '精准拉齐人物视线水平高度（Aligned Eye-Level Height），确保同景别正反打镜头中人物眼线高度自然衔接无落差跳变' },
  fix_head_body_ratio: { id: 'fix_head_body_ratio', label: '修正头身比', prompt: '严格修正人物解剖结构与头身比例（Consistent Head-to-Body Ratio），消除大头/短腿/肩宽失调，与角色设定图和相邻格 100% 一致' },
  pull_depth_shrink_side: { id: 'pull_depth_shrink_side', label: '拉远景深缩小配角', prompt: '拉远透视景深并按近大远小自然缩小背景配角比例（Pull Depth & Scale Down Secondary Characters），突出前景主角视觉主次关系' },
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
  const compositionPreset = String(body.compositionPreset || '').trim()
  const axisPreset = String(body.axisPreset || '').trim()
  const scalePreset = String(body.scalePreset || '').trim()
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
  const extraRefImages = Array.isArray(body.extraRefImages)
    ? [...new Set(body.extraRefImages.map((u) => String(u || '').trim()).filter(Boolean))].slice(0, 6)
    : []
  const skillId = String(body.skillId || 'storyboard-panel-refine').trim()
  const layout3dMeta =
    body.layout3dMeta && typeof body.layout3dMeta === 'object' && !Array.isArray(body.layout3dMeta)
      ? body.layout3dMeta
      : null

  if (mode === 'detail' && !prompt && annotations.length === 0 && !maskDataUrl) {
    return { ok: false, message: '「修细节」模式请至少填写精修指令、添加图钉/框选标注或使用画笔涂抹' }
  }
  if (mode === 'shot_reframe' && !prompt && !shotSize && !compositionPreset && !axisPreset && !scalePreset) {
    return { ok: false, message: '「改景别」模式请至少选择一个景别/构图/轴线/身高比例胶囊或填写重绘指令' }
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
      extraRefImages,
      layout3dRefUrl,
      layout3dSource,
      layout3dMeta,
      shotSize,
      compositionPreset,
      axisPreset,
      scalePreset,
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
    extraRefImages = [],
    layout3dRefUrl = '',
    layout3dSource = 'scene3d',
    layout3dMeta = null,
    shotSize = '',
    compositionPreset = '',
    axisPreset = '',
    scalePreset = '',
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

  const mergedExtraRefs = [...new Set([...characterRefUrls, ...extraRefImages])].slice(0, 8)

  if (mode === 'detail') {
    pushRef(sourceImageUrl)
    for (const u of neighborImageUrls) pushRef(u)
    for (const u of mergedExtraRefs) pushRef(u)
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
    for (const u of mergedExtraRefs) pushRef(u)
    lines.push(
      `MODE: SHOT REFRAME / CAMERA ANGLE CHANGE. Recompose this panel with the requested shot size / camera angle while maintaining 100% character identity, costume, environment, and lighting continuity with the neighbor panels.`,
    )
    if (shotSize) {
      const preset = Object.values(SHOT_REFRAME_PRESETS).find(
        (p) => p.id === shotSize || p.label === shotSize,
      )
      lines.push(`TARGET SHOT / CAMERA: ${preset ? preset.prompt : shotSize}`)
    }
    if (compositionPreset) {
      const comp = Object.values(COMPOSITION_ANGLE_PRESETS).find(
        (p) => p.id === compositionPreset || p.label === compositionPreset,
      )
      lines.push(`COMPOSITION & ANGLE: ${comp ? comp.prompt : compositionPreset}`)
    }
    if (axisPreset) {
      const axis = Object.values(SPATIAL_AXIS_PRESETS).find(
        (p) => p.id === axisPreset || p.label === axisPreset,
      )
      lines.push(`SPATIAL AXIS LOCK: ${axis ? axis.prompt : axisPreset}`)
    }
    if (scalePreset) {
      const scale = Object.values(SCALE_RATIO_PRESETS).find(
        (p) => p.id === scalePreset || p.label === scalePreset,
      )
      lines.push(`HEIGHT & SCALE CORRECTION: ${scale ? scale.prompt : scalePreset}`)
    }
  } else if (mode === 'layout_3d') {
    // 3D / 白模定构图：第一张图放 3D/白模构图底图，随后相邻格画风参考 + 角色/补充参考锚点
    if (layout3dRefUrl) pushRef(layout3dRefUrl)
    for (const u of neighborImageUrls) pushRef(u)
    for (const u of mergedExtraRefs) pushRef(u)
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
