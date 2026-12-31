/**
 * 「场景三维 & 白模预演」交互式微调模式纯函数模块：
 * 1. 自动继承当前分镜卡信息（场景/角色/道具/景别/动作/运镜），智能预填 3D 与白模微调面板
 * 2. 0 积分实时生成 3D 构图底图快照（Canvas DataURL），供单格重绘与画布实时预览
 * 3. 白模预演微调参数 → PrevisJson 映射（支持 2s/3s 极速时长、动作节奏、走位与运镜曲线）
 */
import type { ProjectShot } from './api'
import type { PrevisActionPose, PrevisCameraMove, PrevisJson, PrevisScenePreset } from './whiteboxPrevis'

export type Scene3dFocalId = '24mm' | '35mm' | '50mm' | '85mm' | 'medium' | 'wide'
export type Scene3dPositionId = 'left' | 'center' | 'right'
export type Scene3dFacingId = 'front' | 'angle45' | 'back'

export type WhiteboxPaceId = 'slow' | 'normal' | 'burst'
export type WhiteboxMotionDirId = 'turn_around' | 'walk_forward'
export type WhiteboxCameraCurveId = 'dolly_in' | 'dolly_orbit'
export type WhiteboxFastDuration = 2 | 3

export type Scene3dRefineState = {
  focalId: Scene3dFocalId
  pitchDeg: number
  position: Scene3dPositionId
  facing: Scene3dFacingId
  localInstruction: string
}

export type WhiteboxRefineState = {
  pace: WhiteboxPaceId
  motionDir: WhiteboxMotionDirId
  cameraCurve: WhiteboxCameraCurveId
  duration: WhiteboxFastDuration
  localInstruction: string
}

export type InheritedShotSummary = {
  shotLabel: string
  subjectName: string
  sceneName: string
  scenePreset: PrevisScenePreset
  scene3d: Scene3dRefineState
  whitebox: WhiteboxRefineState
}

export const SCENE3D_FOCAL_OPTIONS: Array<{
  id: Scene3dFocalId
  label: string
  mm: number
  shotLabel: string
}> = [
  { id: '24mm', label: '24mm 广角', mm: 24, shotLabel: '24mm 广角' },
  { id: '35mm', label: '35mm 标准', mm: 35, shotLabel: '35mm 标准' },
  { id: '50mm', label: '50mm 人像', mm: 50, shotLabel: '50mm 人像' },
  { id: '85mm', label: '85mm 特写', mm: 85, shotLabel: '85mm 特写' },
  { id: 'medium', label: '中景', mm: 35, shotLabel: '35mm 中景' },
  { id: 'wide', label: '全景', mm: 24, shotLabel: '24mm 全景' },
]

export const SCENE3D_POSITION_OPTIONS: Array<{ id: Scene3dPositionId; label: string }> = [
  { id: 'left', label: '偏左' },
  { id: 'center', label: '居中' },
  { id: 'right', label: '偏右' },
]

export const SCENE3D_FACING_OPTIONS: Array<{ id: Scene3dFacingId; label: string }> = [
  { id: 'front', label: '正对镜头' },
  { id: 'angle45', label: '侧身 45°' },
  { id: 'back', label: '背影' },
]

export const WHITEBOX_PACE_OPTIONS: Array<{ id: WhiteboxPaceId; label: string }> = [
  { id: 'slow', label: '慢动作' },
  { id: 'normal', label: '常规节奏' },
  { id: 'burst', label: '爆发快打' },
]

export const WHITEBOX_MOTION_OPTIONS: Array<{ id: WhiteboxMotionDirId; label: string }> = [
  { id: 'turn_around', label: '原地转身' },
  { id: 'walk_forward', label: '向前逼近' },
]

export const WHITEBOX_CURVE_OPTIONS: Array<{ id: WhiteboxCameraCurveId; label: string }> = [
  { id: 'dolly_in', label: '缓推近景' },
  { id: 'dolly_orbit', label: '环绕推进' },
]

export const WHITEBOX_DURATION_OPTIONS: Array<{ value: WhiteboxFastDuration; label: string }> = [
  { value: 2, label: '2s（极速）' },
  { value: 3, label: '3s（推荐）' },
]

function inferScenePreset(text: string): PrevisScenePreset {
  if (/雨|夜|霓虹/.test(text)) return 'interior_rain'
  if (/走廊|长廊|通道/.test(text)) return 'corridor'
  if (/天台|屋顶|露台/.test(text)) return 'rooftop'
  if (/街|巷|马路|广场|室外/.test(text)) return 'street'
  if (/室|房|厅|桌|窗/.test(text)) return 'interior'
  return 'stage'
}

/**
 * 自动继承当前分镜卡信息（场景/角色/道具/景别/动作/运镜），智能预填 3D & 白模微调参数
 */
export function inherit3dRefineFromShot(
  shot: ProjectShot | null | undefined,
  cellIndex: number,
  fallbackPrompt = '',
): InheritedShotSummary {
  const shotNoRaw = String(shot?.no || '').trim()
  const shotLabel = shotNoRaw || `分镜 ${String(cellIndex).padStart(2, '0')}`
  const castArr = Array.isArray(shot?.cast) ? shot.cast.map((c) => String(c || '').trim()).filter(Boolean) : []
  const subjectName = castArr[0] || '主体角色'
  const sceneName = String(shot?.scene_slug || '').trim()
  const sizeText = String(shot?.size || '').trim()
  const moveText = String(shot?.move || '').trim()
  const promptText = String(shot?.video_prompt || shot?.keyframe_prompt || fallbackPrompt || '').trim()
  const combined = `${sizeText} ${moveText} ${sceneName} ${promptText}`

  // 1. 景别与焦段
  let focalId: Scene3dFocalId = '35mm'
  if (/大特写|特写|85mm/.test(combined)) focalId = '85mm'
  else if (/近景|人像|50mm/.test(combined)) focalId = '50mm'
  else if (/全景|远景/.test(combined)) focalId = 'wide'
  else if (/广角|24mm/.test(combined)) focalId = '24mm'
  else if (/中景/.test(combined)) focalId = 'medium'

  // 2. 仰俯角
  let pitchDeg = 0
  if (/仰拍|低机位|低角/.test(combined)) pitchDeg = 15
  else if (/俯拍|高机位|鸟瞰/.test(combined)) pitchDeg = -15

  // 3. 人物站位与朝向
  let position: Scene3dPositionId = 'center'
  if (/偏右|右侧|右移/.test(combined)) position = 'right'
  else if (/偏左|左侧|左移/.test(combined)) position = 'left'

  let facing: Scene3dFacingId = 'front'
  if (/背影|背面|背对/.test(combined)) facing = 'back'
  else if (/侧身|侧面|45/.test(combined)) facing = 'angle45'

  // 4. 白模动作节奏、走位、运镜曲线与极速时长
  let pace: WhiteboxPaceId = 'normal'
  if (/慢动作|缓|轻柔|停顿/.test(combined)) pace = 'slow'
  else if (/爆发|快打|冲刺|急|突袭|奔跑/.test(combined)) pace = 'burst'

  let motionDir: WhiteboxMotionDirId = /转身|回头|举|抬手/.test(combined) ? 'turn_around' : 'walk_forward'
  let cameraCurve: WhiteboxCameraCurveId = /环绕|围绕|弧线/.test(combined) ? 'dolly_orbit' : 'dolly_in'
  const rawSec = Number(shot?.seconds) || 3
  const duration: WhiteboxFastDuration = rawSec <= 2 ? 2 : 3

  const scene3dNote = promptText
    ? promptText.slice(0, 80)
    : `${subjectName}${position === 'right' ? '站位偏右' : position === 'left' ? '站位偏左' : '居中站位'}${sceneName ? `，突出${sceneName}空间纵深` : ''}`
  const whiteboxNote = promptText
    ? promptText.slice(0, 80)
    : `${subjectName}${motionDir === 'turn_around' ? '原地转身并强调上肢动作幅度' : '向前逼近'}，镜头${cameraCurve === 'dolly_orbit' ? '环绕推进' : '缓推近景'}`

  return {
    shotLabel,
    subjectName,
    sceneName,
    scenePreset: inferScenePreset(combined),
    scene3d: {
      focalId,
      pitchDeg,
      position,
      facing,
      localInstruction: scene3dNote,
    },
    whitebox: {
      pace,
      motionDir,
      cameraCurve,
      duration,
      localInstruction: whiteboxNote,
    },
  }
}

export function formatPitchLabel(pitchDeg: number): string {
  if (pitchDeg > 0) return `+${pitchDeg}° 仰拍`
  if (pitchDeg < 0) return `${pitchDeg}° 俯拍`
  return '0° 平视'
}

export function formatTimecode(sec: number): string {
  const s = Math.max(0, Number.isFinite(sec) ? sec : 0)
  const mins = Math.floor(s / 60)
  const rem = s - mins * 60
  return `${String(mins).padStart(2, '0')}:${rem.toFixed(1).padStart(4, '0')}s`
}

/**
 * 构建 0 积分重渲白模所需的 PrevisJson
 */
export function buildWhiteboxPrevisJsonForRefine(opts: {
  base?: PrevisJson | null
  aspect: string
  scenePreset: PrevisScenePreset
  subjectName: string
  state: WhiteboxRefineState
}): PrevisJson {
  const base = opts.base
  const actionPose: PrevisActionPose =
    opts.state.motionDir === 'turn_around'
      ? /举|抬|表|剑|枪|杯/.test(opts.state.localInstruction)
        ? 'raise_right_hand'
        : 'turn_around'
      : opts.state.pace === 'burst'
        ? 'run_sprint'
        : 'walk_forward'

  const cameraMove: PrevisCameraMove = opts.state.cameraCurve
  const dur = opts.state.duration
  const yawStart = opts.state.motionDir === 'turn_around' ? 160 : 0
  const yawEnd = 0
  const endY = opts.state.motionDir === 'walk_forward' ? (opts.state.pace === 'burst' ? 2.2 : 1.4) : 0.3

  const actions: Array<{ t: number; pose: PrevisActionPose }> =
    opts.state.motionDir === 'turn_around'
      ? [
          { t: 0, pose: 'stand_back' },
          { t: Math.round(dur * 0.35 * 10) / 10, pose: 'turn_around' },
          ...(actionPose === 'raise_right_hand'
            ? [{ t: Math.round(dur * 0.65 * 10) / 10, pose: 'raise_right_hand' as PrevisActionPose }]
            : []),
        ]
      : [{ t: 0, pose: actionPose }]

  return {
    version: base?.version || '1.0',
    aspect: opts.aspect || base?.aspect || '16:9',
    duration: dur,
    fps: base?.fps || 24,
    scene: {
      preset: base?.scene?.preset || opts.scenePreset,
      props: Array.isArray(base?.scene?.props) ? base.scene.props : [],
    },
    characters: [
      {
        id: base?.characters?.[0]?.id || 'char_1',
        name: opts.subjectName || base?.characters?.[0]?.name || '主角',
        startPos: [0, 0, 0],
        endPos: [0, endY, 0],
        startYawDeg: yawStart,
        endYawDeg: yawEnd,
        actions,
      },
    ],
    camera: {
      shotSize: base?.camera?.shotSize || 'medium_shot',
      moveType: cameraMove,
      focalLengthMm: base?.camera?.focalLengthMm || 35,
    },
  }
}

/**
 * 0 积分实时生成 3D 机位构图底图快照（Canvas DataURL），供单格重绘作为 layout3dRefUrl 提交
 */
export function render3dCompositionSnapshot(opts: {
  width?: number
  height?: number
  state: Scene3dRefineState
  subjectName: string
  yawOffsetDeg?: number
  annotationLabel?: string
  annotationPos?: { x: number; y: number }
}): string {
  if (typeof document === 'undefined') return ''
  const w = opts.width || 1280
  const h = opts.height || 720
  const canvas = document.createElement('canvas')
  canvas.width = w
  canvas.height = h
  const ctx = canvas.getContext('2d')
  if (!ctx) return ''

  // 深黑舞台底色 + 中心微光
  ctx.fillStyle = '#09090b'
  ctx.fillRect(0, 0, w, h)
  const rad = ctx.createRadialGradient(w * 0.5, h * 0.45, 20, w * 0.5, h * 0.5, w * 0.55)
  rad.addColorStop(0, 'rgba(38, 62, 82, 0.32)')
  rad.addColorStop(1, 'rgba(9, 9, 11, 0)')
  ctx.fillStyle = rad
  ctx.fillRect(0, 0, w, h)

  // 地平线随仰俯角上下偏移
  const pitchNorm = opts.state.pitchDeg / 30 // -1..1
  const horizonY = h * (0.58 + pitchNorm * 0.14)
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.08)'
  ctx.lineWidth = 1

  // 透视网格
  for (let i = 1; i <= 7; i++) {
    const t = i / 7
    const y = horizonY + (h - horizonY) * (t * t)
    ctx.beginPath()
    ctx.moveTo(0, y)
    ctx.lineTo(w, y)
    ctx.stroke()
  }
  const vpX = w * 0.5 + (opts.yawOffsetDeg || 0) * 3
  for (let i = -8; i <= 8; i++) {
    ctx.beginPath()
    ctx.moveTo(vpX + i * 28, horizonY)
    ctx.lineTo(vpX + i * 165, h)
    ctx.stroke()
  }

  // 角色立板缩放（随焦段）与水平位置（随站位）
  const scaleMap: Record<Scene3dFocalId, number> = {
    '24mm': 0.72,
    wide: 0.68,
    '35mm': 0.92,
    medium: 0.96,
    '50mm': 1.12,
    '85mm': 1.32,
  }
  const posMap: Record<Scene3dPositionId, number> = {
    left: 0.34,
    center: 0.5,
    right: 0.64,
  }
  const sc = scaleMap[opts.state.focalId] || 1
  const cx = w * (posMap[opts.state.position] || 0.5) + (opts.yawOffsetDeg || 0) * 1.4
  const cardW = 148 * sc
  const cardH = 290 * sc
  const cy = horizonY - cardH * 0.12 - pitchNorm * 26

  // 立板外框
  ctx.save()
  ctx.translate(cx, cy)
  const skew = opts.state.facing === 'angle45' ? -0.14 : 0
  ctx.transform(1, 0, skew, 1, 0, 0)
  ctx.fillStyle = 'rgba(56, 189, 248, 0.10)'
  ctx.strokeStyle = 'rgba(56, 189, 248, 0.65)'
  ctx.lineWidth = 2
  ctx.beginPath()
  ctx.roundRect(-cardW / 2, -cardH / 2, cardW, cardH, 16)
  ctx.fill()
  ctx.stroke()

  // 剪影头部 + 躯干
  ctx.fillStyle = opts.state.facing === 'back' ? 'rgba(148, 163, 184, 0.55)' : 'rgba(203, 213, 225, 0.85)'
  ctx.beginPath()
  ctx.arc(0, -cardH * 0.24, cardW * 0.19, 0, Math.PI * 2)
  ctx.fill()
  ctx.beginPath()
  ctx.roundRect(-cardW * 0.27, -cardH * 0.04, cardW * 0.54, cardH * 0.44, 18)
  ctx.fill()
  ctx.restore()

  // 底部安全框角标
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.22)'
  ctx.lineWidth = 1.5
  const pad = 36
  const corner = 22
  const corners = [
    [pad, pad, 1, 1],
    [w - pad, pad, -1, 1],
    [pad, h - pad, 1, -1],
    [w - pad, h - pad, -1, -1],
  ]
  for (const [x, y, dx, dy] of corners) {
    ctx.beginPath()
    ctx.moveTo(x, y + dy * corner)
    ctx.lineTo(x, y)
    ctx.lineTo(x + dx * corner, y)
    ctx.stroke()
  }

  return canvas.toDataURL('image/jpeg', 0.9)
}
