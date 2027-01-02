/**
 * 分镜白模动作预演（Whitebox Previs）前端模型、选项表与 API 客户端。
 */

export type PrevisActionPose =
  | 'stand_idle'
  | 'stand_back'
  | 'walk_forward'
  | 'run_sprint'
  | 'turn_around'
  | 'raise_right_hand'
  | 'sit_talk'
  | 'confront'

export type PrevisScenePreset =
  | 'corridor'
  | 'interior_rain'
  | 'interior'
  | 'street'
  | 'rooftop'
  | 'stage'

export type PrevisCameraMove =
  | 'static'
  | 'dolly_in'
  | 'dolly_out'
  | 'pan_left'
  | 'pan_right'
  | 'track_side'
  | 'dolly_orbit'

export type PrevisLightingPreset = 'three_point' | 'backlight_rim' | 'side_dramatic'

export type PrevisShotSize =
  | 'extreme_wide'
  | 'wide_shot'
  | 'full_shot'
  | 'medium_shot'
  | 'medium_close_up'
  | 'close_up'
  | 'extreme_close_up'

export type PrevisAnglePreset = 'eye_level' | 'low_angle' | 'high_angle' | 'top_down' | 'ots'

export type PrevisEasing = 'smoothstep' | 'linear' | 'ease_out_stop'

export type PrevisPropKey = 'counter' | 'doorway' | 'table' | 'chair' | 'desk'

export type PrevisCharacter = {
  id: string
  name: string
  startPos: [number, number, number]
  endPos: [number, number, number]
  startYawDeg: number
  endYawDeg: number
  height?: number
  actionSpeed?: number
  actions: { t: number; pose: PrevisActionPose }[]
}

export type PrevisJson = {
  version: string
  aspect: string
  duration: number
  fps: number
  scene: {
    preset: PrevisScenePreset
    props: string[]
    lightingPreset?: PrevisLightingPreset
  }
  characters: PrevisCharacter[]
  camera: {
    shotSize: string
    moveType: PrevisCameraMove
    focalLengthMm: number
    anglePreset?: PrevisAnglePreset
    rollDeg?: number
    easing?: PrevisEasing
    moveScale?: number
    startPos?: [number, number, number]
    endPos?: [number, number, number]
    lookAt?: [number, number, number]
  }
}

export type ShotWhiteboxPrevis = {
  previsJson: PrevisJson
  videoUrl: string
  thumbUrl?: string
  duration: number
  width: number
  height: number
  fps: number
  source?: string
  updatedAt?: string
}

export type WhiteboxAnimaticSegment = {
  shotId: string
  no: string
  size: string
  move: string
  dialogue: string
  duration: number
  startSec: number | null
  endSec: number | null
  videoUrl: string
  thumbUrl: string
  voiceUrl: string
  ready: boolean
}

export type WhiteboxAnimaticResult = {
  ok: true
  episode: number
  videoUrl: string
  duration: number
  width: number
  height: number
  fps: number
  includeAudio: boolean
  totalShots: number
  readyCount: number
  generatedShotIds: string[]
  segments: WhiteboxAnimaticSegment[]
  creditsCost: number
  updatedAt: string
}

export const PREVIS_SCENE_OPTIONS: { value: PrevisScenePreset; label: string }[] = [
  { value: 'interior_rain', label: '雨夜室内' },
  { value: 'corridor', label: '长廊空间' },
  { value: 'interior', label: '室内房间' },
  { value: 'street', label: '街头巷道' },
  { value: 'rooftop', label: '天台露台' },
  { value: 'stage', label: '标准白模棚' },
]

export const PREVIS_ACTION_OPTIONS: { value: PrevisActionPose; label: string }[] = [
  { value: 'stand_idle', label: '站立待机' },
  { value: 'walk_forward', label: '向前行走' },
  { value: 'run_sprint', label: '快速奔跑' },
  { value: 'turn_around', label: '转身回头' },
  { value: 'raise_right_hand', label: '抬手展示' },
  { value: 'sit_talk', label: '坐姿交谈' },
  { value: 'confront', label: '双人对峙' },
]

export const PREVIS_MOVE_OPTIONS: { value: PrevisCameraMove; label: string }[] = [
  { value: 'static', label: '固定机位' },
  { value: 'dolly_in', label: '平滑推镜' },
  { value: 'dolly_out', label: '平滑拉镜' },
  { value: 'pan_left', label: '向左摇镜' },
  { value: 'pan_right', label: '向右摇镜' },
  { value: 'track_side', label: '横向跟拍' },
  { value: 'dolly_orbit', label: '推进环绕' },
]

export const PREVIS_DURATION_OPTIONS = [3, 5, 8] as const

export const PREVIS_SHOT_SIZE_OPTIONS: { value: PrevisShotSize; label: string; short: string; defaultLens: number }[] = [
  { value: 'extreme_wide', label: 'ELS 大远景', short: 'ELS', defaultLens: 24 },
  { value: 'full_shot', label: 'LS 全景', short: 'LS', defaultLens: 35 },
  { value: 'medium_shot', label: 'MS 中景', short: 'MS', defaultLens: 35 },
  { value: 'medium_close_up', label: 'MCU 中近景', short: 'MCU', defaultLens: 50 },
  { value: 'close_up', label: 'CU 特写', short: 'CU', defaultLens: 85 },
]

export const PREVIS_FOCAL_QUICK_STOPS = [24, 35, 50, 85] as const

export const PREVIS_ANGLE_OPTIONS: { value: PrevisAnglePreset; label: string }[] = [
  { value: 'eye_level', label: '眼平' },
  { value: 'low_angle', label: '低角度仰拍' },
  { value: 'high_angle', label: '高角度俯拍' },
  { value: 'top_down', label: '顶拍' },
  { value: 'ots', label: '过肩 OTS' },
]

export const PREVIS_EASING_OPTIONS: { value: PrevisEasing; label: string }[] = [
  { value: 'smoothstep', label: '缓起缓停' },
  { value: 'linear', label: '匀速' },
  { value: 'ease_out_stop', label: '急停定格' },
]

export const PREVIS_LIGHTING_OPTIONS: { value: PrevisLightingPreset; label: string }[] = [
  { value: 'three_point', label: '三点布光' },
  { value: 'backlight_rim', label: '逆光轮廓' },
  { value: 'side_dramatic', label: '侧逆戏剧光' },
]

export const PREVIS_PROP_OPTIONS: { value: PrevisPropKey; label: string }[] = [
  { value: 'counter', label: '吧台' },
  { value: 'doorway', label: '门框' },
  { value: 'table', label: '餐桌' },
  { value: 'chair', label: '座椅' },
  { value: 'desk', label: '书桌' },
]

export type DirectorCueGroup = {
  id: string
  label: string
  cues: string[]
}

export const PREVIS_DIRECTOR_CUE_GROUPS: DirectorCueGroup[] = [
  {
    id: 'framing',
    label: '机位构图',
    cues: ['低角度仰拍', '过肩镜头 OTS', '荷兰斜角', '前景遮挡', '守 180° 轴线'],
  },
  {
    id: 'motion',
    label: '运镜节奏',
    cues: ['希区柯克变焦', '纵深调度', '急停定格', '慢推压迫', '环绕拉升'],
  },
  {
    id: 'lighting',
    label: '光影剪影',
    cues: ['逆光轮廓', '侧逆戏剧光', '剪影对峙', '背身转身'],
  },
]

export function createDefaultPrevisJson(aspect = '16:9', duration = 5): PrevisJson {
  return {
    version: '1.1',
    aspect: aspect || '16:9',
    duration: Math.max(2, Math.min(12, Math.round(duration || 5))),
    fps: 24,
    scene: {
      preset: 'interior_rain',
      props: ['counter', 'doorway'],
      lightingPreset: 'three_point',
    },
    characters: [
      {
        id: 'char_1',
        name: '主角',
        startPos: [0, 0, 0],
        endPos: [0, 0.8, 0],
        startYawDeg: 0,
        endYawDeg: 0,
        height: 1.72,
        actionSpeed: 1,
        actions: [{ t: 0, pose: 'stand_idle' }],
      },
    ],
    camera: {
      shotSize: 'medium_shot',
      moveType: 'dolly_in',
      focalLengthMm: 35,
      anglePreset: 'eye_level',
      rollDeg: 0,
      easing: 'smoothstep',
      moveScale: 1,
    },
  }
}

export type PrevisTweakControls = {
  scenePreset: PrevisScenePreset
  actionPose: PrevisActionPose
  cameraMove: PrevisCameraMove
  duration: number
}

export function extractPrevisControls(previs?: PrevisJson | null): PrevisTweakControls {
  const preset = (previs?.scene?.preset || 'interior_rain') as PrevisScenePreset
  const firstActs = previs?.characters?.[0]?.actions ?? []
  const lastPose = firstActs[firstActs.length - 1]?.pose || 'stand_idle'
  const normalizedPose: PrevisActionPose = lastPose === 'stand_back' ? 'turn_around' : lastPose
  const cameraMove = (previs?.camera?.moveType || 'dolly_in') as PrevisCameraMove
  const rawDur = Number(previs?.duration) || 5
  const duration = PREVIS_DURATION_OPTIONS.reduce((best, cand) =>
    Math.abs(cand - rawDur) < Math.abs(best - rawDur) ? cand : best,
  )
  return {
    scenePreset: PREVIS_SCENE_OPTIONS.some((o) => o.value === preset) ? preset : 'interior_rain',
    actionPose: PREVIS_ACTION_OPTIONS.some((o) => o.value === normalizedPose) ? normalizedPose : 'stand_idle',
    cameraMove: PREVIS_MOVE_OPTIONS.some((o) => o.value === cameraMove) ? cameraMove : 'dolly_in',
    duration,
  }
}

export function applyPrevisControls(base: PrevisJson, next: PrevisTweakControls): PrevisJson {
  const clone: PrevisJson = JSON.parse(JSON.stringify(base))
  clone.duration = next.duration
  clone.scene = {
    ...(clone.scene || { preset: next.scenePreset, props: [] }),
    preset: next.scenePreset,
  }
  clone.camera = {
    ...(clone.camera || { shotSize: 'medium_shot', moveType: next.cameraMove, focalLengthMm: 35 }),
    moveType: next.cameraMove,
  }
  // 切换运镜方式时清空旧的固定 startPos/endPos，让 Blender 按新运镜模板推导自然轨迹
  if (base.camera?.moveType !== next.cameraMove) {
    delete clone.camera.startPos
    delete clone.camera.endPos
  }

  const chars = Array.isArray(clone.characters) && clone.characters.length
    ? clone.characters
    : [
        {
          id: 'char_1',
          name: '主角',
          startPos: [0, 0, 0] as [number, number, number],
          endPos: [0, 0.8, 0] as [number, number, number],
          startYawDeg: 0,
          endYawDeg: 0,
          actions: [{ t: 0, pose: next.actionPose }],
        },
      ]

  const c0 = chars[0]
  if (next.actionPose === 'turn_around') {
    c0.startYawDeg = 180
    c0.endYawDeg = 0
    c0.actions = [
      { t: 0, pose: 'stand_back' },
      { t: Math.round(next.duration * 0.35 * 10) / 10, pose: 'turn_around' },
    ]
  } else if (next.actionPose === 'walk_forward' || next.actionPose === 'run_sprint') {
    const dist = next.actionPose === 'run_sprint' ? 2.4 : 1.5
    c0.startPos = [c0.startPos[0], 0, 0]
    c0.endPos = [c0.startPos[0], dist, 0]
    c0.startYawDeg = 0
    c0.endYawDeg = 0
    c0.actions = [{ t: 0, pose: next.actionPose }]
  } else if (next.actionPose === 'confront') {
    c0.startPos = [-0.55, 0, 0]
    c0.endPos = [-0.35, 0.4, 0]
    c0.startYawDeg = -30
    c0.endYawDeg = -20
    c0.actions = [{ t: 0, pose: 'confront' }]
    if (chars.length < 2) {
      chars.push({
        id: 'char_2',
        name: '对手',
        startPos: [0.85, 1.35, 0],
        endPos: [0.75, 1.25, 0],
        startYawDeg: 155,
        endYawDeg: 165,
        actions: [{ t: 0, pose: 'confront' }],
      })
    }
  } else {
    c0.actions = [{ t: 0, pose: next.actionPose }]
  }
  clone.characters = chars
  return clone
}

export function previsMoveLabel(move?: string): string {
  const hit = PREVIS_MOVE_OPTIONS.find((o) => o.value === move)
  return hit ? hit.label : move || '推进'
}

export async function generateShotWhiteboxPrevis(opts: {
  projectName: string
  shotId: string
  aspect?: string
  shot?: Record<string, unknown>
  previsJson?: Partial<PrevisJson>
  modelKey?: string
  skillId?: string
  customPrompt?: string
}): Promise<ShotWhiteboxPrevis & { elapsedMs?: number; llmNote?: string }> {
  const url = `/api/projects/${encodeURIComponent(opts.projectName)}/shots/${encodeURIComponent(opts.shotId)}/whitebox-previs`
  const res = await fetch(url, {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      aspect: opts.aspect || '16:9',
      ...(opts.shot ? { shot: opts.shot } : {}),
      ...(opts.previsJson ? { previsJson: opts.previsJson } : {}),
      ...(opts.modelKey ? { modelKey: opts.modelKey } : {}),
      ...(opts.skillId !== undefined ? { skillId: opts.skillId } : {}),
      ...(opts.customPrompt !== undefined ? { customPrompt: opts.customPrompt } : {}),
    }),
  })
  const j = await res.json().catch(() => ({ ok: false, message: `HTTP ${res.status}` }))
  if (!res.ok || !j?.ok) throw new Error(j?.message || '白模动作预演生成失败')
  return {
    previsJson: j.previsJson,
    videoUrl: String(j.videoUrl || ''),
    thumbUrl: String(j.thumbUrl || ''),
    duration: Number(j.duration) || 5,
    width: Number(j.width) || 1280,
    height: Number(j.height) || 720,
    fps: Number(j.fps) || 24,
    source: j.source,
    updatedAt: j.updatedAt,
    elapsedMs: j.elapsedMs,
    llmNote: j.llmNote,
  }
}

export async function rerenderShotWhiteboxPrevis(opts: {
  projectName: string
  shotId: string
  aspect?: string
  previsJson: PrevisJson
  modelKey?: string
  skillId?: string
}): Promise<ShotWhiteboxPrevis & { elapsedMs?: number }> {
  const url = `/api/projects/${encodeURIComponent(opts.projectName)}/shots/${encodeURIComponent(opts.shotId)}/whitebox-previs/rerender`
  const res = await fetch(url, {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      aspect: opts.aspect || opts.previsJson.aspect || '16:9',
      previsJson: opts.previsJson,
      ...(opts.modelKey ? { modelKey: opts.modelKey } : {}),
      ...(opts.skillId !== undefined ? { skillId: opts.skillId } : {}),
    }),
  })
  const j = await res.json().catch(() => ({ ok: false, message: `HTTP ${res.status}` }))
  if (!res.ok || !j?.ok) throw new Error(j?.message || '白模预演重渲失败')
  return {
    previsJson: j.previsJson,
    videoUrl: String(j.videoUrl || ''),
    thumbUrl: String(j.thumbUrl || ''),
    duration: Number(j.duration) || 5,
    width: Number(j.width) || 1280,
    height: Number(j.height) || 720,
    fps: Number(j.fps) || 24,
    source: j.source,
    updatedAt: j.updatedAt,
    elapsedMs: j.elapsedMs,
  }
}

export async function buildEpisodeWhiteboxAnimatic(opts: {
  projectName: string
  epNo: number
  fillMissing?: boolean
  includeAudio?: boolean
  aspect?: string
  modelKey?: string
  skillId?: string
}): Promise<WhiteboxAnimaticResult> {
  const url = `/api/projects/${encodeURIComponent(opts.projectName)}/episodes/${encodeURIComponent(String(opts.epNo))}/whitebox-animatic`
  const res = await fetch(url, {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      fillMissing: opts.fillMissing !== false,
      includeAudio: Boolean(opts.includeAudio),
      aspect: opts.aspect || '16:9',
      ...(opts.modelKey ? { modelKey: opts.modelKey } : {}),
      ...(opts.skillId !== undefined ? { skillId: opts.skillId } : {}),
    }),
  })
  const j = await res.json().catch(() => ({ ok: false, message: `HTTP ${res.status}` }))
  if (!res.ok || !j?.ok) throw new Error(j?.message || '整集白模预演拼接失败')
  return j as WhiteboxAnimaticResult
}
