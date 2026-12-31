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

export type PrevisCharacter = {
  id: string
  name: string
  startPos: [number, number, number]
  endPos: [number, number, number]
  startYawDeg: number
  endYawDeg: number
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
  }
  characters: PrevisCharacter[]
  camera: {
    shotSize: string
    moveType: PrevisCameraMove
    focalLengthMm: number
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
