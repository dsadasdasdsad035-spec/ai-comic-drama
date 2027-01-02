/**
 * 分镜白模动作预演（Whitebox Previs）服务端核心模块。
 *
 * 覆盖：
 * - P0 单镜 0 积分彩排：分镜文本 → Previs JSON（LLM + 白模技能，规则模板兜底）→ Blender 4.5 720p/24fps MP4
 * - P0 0 积分参数微调重渲：跳过 LLM，直接消费修改后的 Previs JSON 跑 Blender 重渲
 * - P1 整集 Animatic 连续拼接：可选补齐缺失单镜白模，再用 ffmpeg 拼接为整集连续预演 MP4
 */
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { execFile, spawn } from 'node:child_process'
import { resolveBlenderBin, resolveFfmpeg } from './blender.mjs'
import { blenderProcessEnv } from './blender-bridge.mjs'
import { readProject, writeProject, mergeShots, resolveRoot } from './db.mjs'
import { localFileForRef, saveProjectMedia } from './media.mjs'
import { statePath } from './paths.mjs'
import { readSkillFile } from './skills.mjs'

export const PREVIS_SCENE_PRESETS = [
  'corridor',
  'interior_rain',
  'interior',
  'street',
  'rooftop',
  'stage',
]

export const PREVIS_ACTIONS = [
  'stand_idle',
  'stand_back',
  'walk_forward',
  'run_sprint',
  'turn_around',
  'raise_right_hand',
  'sit_talk',
  'confront',
]

export const PREVIS_CAMERA_MOVES = [
  'static',
  'dolly_in',
  'dolly_out',
  'pan_left',
  'pan_right',
  'track_side',
  'dolly_orbit',
]

export const PREVIS_LIGHTING_PRESETS = ['three_point', 'backlight_rim', 'side_dramatic']
export const PREVIS_ANGLE_PRESETS = ['eye_level', 'low_angle', 'high_angle', 'top_down', 'ots']
export const PREVIS_EASINGS = ['smoothstep', 'linear', 'ease_out_stop']

const ASPECT_DIMS = {
  '16:9': { width: 1280, height: 720 },
  '9:16': { width: 720, height: 1280 },
  '4:3': { width: 960, height: 720 },
  '3:4': { width: 720, height: 960 },
  '1:1': { width: 720, height: 720 },
  '21:9': { width: 1344, height: 576 },
}

const SIZE_ZH_TO_EN = [
  [/大特写/, 'extreme_close_up'],
  [/特写/, 'close_up'],
  [/近景|中近/, 'medium_close_up'],
  [/中景/, 'medium_shot'],
  [/全景/, 'full_shot'],
  [/远景/, 'wide_shot'],
]

const MOVE_ZH_TO_EN = [
  [/环绕|围绕|弧线/, 'dolly_orbit'],
  [/推进|推镜|推/, 'dolly_in'],
  [/拉远|拉镜|拉/, 'dolly_out'],
  [/左摇/, 'pan_left'],
  [/右摇|摇镜|摇/, 'pan_right'],
  [/横移|跟拍|移|跟/, 'track_side'],
  [/固定|静止/, 'static'],
]

function clamp(v, lo, hi) {
  const n = Number(v)
  if (!Number.isFinite(n)) return lo
  return Math.max(lo, Math.min(hi, n))
}

function safeSlug(raw, fallback = 'shot') {
  const s = String(raw || '')
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 36)
  return s || fallback
}

function stamp() {
  return `${Date.now()}-${crypto.randomBytes(3).toString('hex')}`
}

function runExec(bin, args, opts = {}) {
  return new Promise((resolve, reject) => {
    execFile(
      bin,
      args,
      { timeout: opts.timeoutMs || 180_000, maxBuffer: 16 * 1024 * 1024, env: opts.env },
      (err, stdout, stderr) => {
        if (err) {
          reject(new Error(String(stderr || stdout || err.message).trim().slice(0, 1200)))
          return
        }
        resolve({ stdout: String(stdout || ''), stderr: String(stderr || '') })
      },
    )
  })
}

function shotOrderNumber(no) {
  const m = String(no || '').match(/(\d+)(?!.*\d)/)
  if (!m) return Number.MAX_SAFE_INTEGER
  const n = Number(m[1])
  return Number.isFinite(n) ? n : Number.MAX_SAFE_INTEGER
}

function dialogueToPlainText(dialogue) {
  if (!dialogue) return ''
  if (typeof dialogue === 'string') return dialogue.trim()
  if (Array.isArray(dialogue)) {
    return dialogue
      .map((line) => {
        if (typeof line === 'string') return line.trim()
        if (line && typeof line === 'object') {
          const sp = String(line.speaker || '').trim()
          const tx = String(line.text || line.line || '').trim()
          return sp && tx ? `${sp}：${tx}` : tx
        }
        return ''
      })
      .filter(Boolean)
      .join(' ')
  }
  return ''
}

// ---------------------------------------------------------------- Blender 路径解析

/**
 * 解析本机 Blender 4.5 可执行路径：
 * 1. 复用 server/blender.mjs 的 resolveBlenderBin()（支持 BLENDER_BIN / 随包 / /Applications / PATH）
 * 2. 检查当前仓库与 git worktree 主仓库下的 desktop/bin/blender/Blender.app
 */
export function resolveWhiteboxBlenderBin(appRoot = process.cwd()) {
  const base = resolveBlenderBin()
  if (base) return base

  const root = path.resolve(appRoot || process.cwd())
  const extra = [
    path.join(root, 'desktop', 'bin', 'blender', 'Blender.app', 'Contents', 'MacOS', 'Blender'),
    path.join(root, 'desktop', 'bin', 'blender', 'blender'),
  ]

  // 兼容 git worktree：.git 是文件时反推主仓库根
  try {
    const dotGit = path.join(root, '.git')
    if (fs.existsSync(dotGit) && fs.statSync(dotGit).isFile()) {
      const text = fs.readFileSync(dotGit, 'utf8')
      const m = text.match(/gitdir:\s*(.+)/i)
      if (m) {
        const gitDir = path.resolve(root, m[1].trim())
        const mainGit = gitDir.replace(/[/\\]worktrees[/\\][^/\\]+$/, '')
        const mainRoot = path.dirname(mainGit)
        extra.push(
          path.join(mainRoot, 'desktop', 'bin', 'blender', 'Blender.app', 'Contents', 'MacOS', 'Blender'),
          path.join(mainRoot, 'desktop', 'bin', 'blender', 'blender'),
        )
      }
    }
  } catch {
    /* ignore */
  }

  for (const cand of extra) {
    try {
      if (cand && fs.existsSync(cand) && fs.statSync(cand).isFile()) return cand
    } catch {
      /* ignore */
    }
  }
  return null
}

// ---------------------------------------------------------------- Previs JSON 归一化与规则兜底

function vec3(raw, fallback) {
  if (Array.isArray(raw) && raw.length >= 3) {
    const out = [Number(raw[0]), Number(raw[1]), Number(raw[2])]
    if (out.every((v) => Number.isFinite(v))) return out.map((v) => Math.round(v * 100) / 100)
  }
  return [...fallback]
}

function normalizeScenePreset(raw) {
  const s = String(raw || '').trim().toLowerCase()
  if (PREVIS_SCENE_PRESETS.includes(s)) return s
  if (/雨|猫咖|咖啡|吧台|cafe|rain/.test(s)) return 'interior_rain'
  if (/室|房|屋|厅|room|interior/.test(s)) return 'interior'
  if (/街|巷|路|外|street|alley/.test(s)) return 'street'
  if (/天台|屋顶|露台|roof/.test(s)) return 'rooftop'
  if (/棚|空|白模|stage|studio/.test(s)) return 'stage'
  return 'corridor'
}

function normalizeActionPose(raw) {
  const s = String(raw || '').trim().toLowerCase()
  if (PREVIS_ACTIONS.includes(s)) return s
  if (/奔|跑|冲|run|sprint/.test(s)) return 'run_sprint'
  if (/走|行|迈|walk/.test(s)) return 'walk_forward'
  if (/转身|回头|turn/.test(s)) return 'turn_around'
  if (/抬手|举手|指向|拿出|展示|raise|hand|point/.test(s)) return 'raise_right_hand'
  if (/坐|交谈|聊|sit/.test(s)) return 'sit_talk'
  if (/对峙|逼近|对视|争执|confront/.test(s)) return 'confront'
  if (/背影|背对|back/.test(s)) return 'stand_back'
  return 'stand_idle'
}

function normalizeCameraMove(raw) {
  const s = String(raw || '').trim().toLowerCase()
  if (PREVIS_CAMERA_MOVES.includes(s)) return s
  for (const [re, code] of MOVE_ZH_TO_EN) {
    if (re.test(s)) return code
  }
  return 'dolly_in'
}

function normalizeShotSize(raw) {
  const s = String(raw || '').trim().toLowerCase()
  const valid = ['extreme_wide', 'wide_shot', 'full_shot', 'medium_shot', 'medium_close_up', 'close_up', 'extreme_close_up']
  if (valid.includes(s)) return s
  for (const [re, code] of SIZE_ZH_TO_EN) {
    if (re.test(s)) return code
  }
  return 'medium_shot'
}

export function normalizePrevisJson(input, defaults = {}) {
  const src = input && typeof input === 'object' ? input : {}
  const aspectRaw = String(src.aspect || defaults.aspect || '16:9').trim()
  const aspect = ASPECT_DIMS[aspectRaw] ? aspectRaw : '16:9'
  const duration = Math.round(clamp(src.duration ?? defaults.duration ?? 5, 2, 12) * 10) / 10
  const fps = Math.round(clamp(src.fps ?? defaults.fps ?? 24, 12, 30))

  const rawScene = src.scene && typeof src.scene === 'object' ? src.scene : {}
  const preset = normalizeScenePreset(rawScene.preset ?? defaults.scenePreset ?? 'corridor')
  const props = Array.isArray(rawScene.props)
    ? rawScene.props.map((p) => String(p || '').trim().toLowerCase()).filter(Boolean).slice(0, 6)
    : preset === 'interior_rain'
      ? ['counter', 'doorway']
      : preset === 'corridor'
        ? ['doorway']
        : []
  const rawLighting = String(rawScene.lightingPreset || '').trim().toLowerCase()
  const lightingPreset = PREVIS_LIGHTING_PRESETS.includes(rawLighting) ? rawLighting : 'three_point'

  const rawChars = Array.isArray(src.characters) && src.characters.length ? src.characters : null
  const characters = (rawChars || [
    {
      id: 'char_1',
      name: '主角',
      startPos: [0, 0, 0],
      endPos: [0, 0.8, 0],
      startYawDeg: 180,
      endYawDeg: 0,
      actions: [{ t: 0, pose: 'stand_idle' }],
    },
  ])
    .slice(0, 4)
    .map((c, idx) => {
      const startPos = vec3(c?.startPos, [idx === 0 ? 0 : idx * 1.1, 0, 0])
      const endPos = vec3(c?.endPos, startPos)
      const startYawDeg = Number.isFinite(Number(c?.startYawDeg)) ? Number(c.startYawDeg) : 0
      const endYawDeg = Number.isFinite(Number(c?.endYawDeg)) ? Number(c.endYawDeg) : startYawDeg
      const rawActs = Array.isArray(c?.actions) && c.actions.length ? c.actions : [{ t: 0, pose: 'stand_idle' }]
      const actions = rawActs
        .slice(0, 6)
        .map((a) => ({
          t: Math.round(clamp(a?.t ?? 0, 0, duration) * 100) / 100,
          pose: normalizeActionPose(a?.pose),
        }))
        .sort((a, b) => a.t - b.t)
      const height = Number.isFinite(Number(c?.height))
        ? Math.round(clamp(Number(c.height), 1.35, 2.05) * 100) / 100
        : undefined
      const actionSpeed = Number.isFinite(Number(c?.actionSpeed))
        ? Math.round(clamp(Number(c.actionSpeed), 0.4, 2.2) * 100) / 100
        : undefined
      return {
        id: String(c?.id || `char_${idx + 1}`),
        name: String(c?.name || `角色${idx + 1}`).slice(0, 32),
        startPos,
        endPos,
        startYawDeg,
        endYawDeg,
        ...(height !== undefined ? { height } : {}),
        ...(actionSpeed !== undefined ? { actionSpeed } : {}),
        actions,
      }
    })

  const rawCam = src.camera && typeof src.camera === 'object' ? src.camera : {}
  const shotSize = normalizeShotSize(rawCam.shotSize ?? defaults.shotSize ?? 'medium_shot')
  const moveType = normalizeCameraMove(rawCam.moveType ?? defaults.moveType ?? 'dolly_in')
  const focalLengthMm = Math.round(clamp(rawCam.focalLengthMm ?? 35, 18, 135))
  const rawAngle = String(rawCam.anglePreset || '').trim().toLowerCase()
  const anglePreset = PREVIS_ANGLE_PRESETS.includes(rawAngle) ? rawAngle : 'eye_level'
  const rawEasing = String(rawCam.easing || '').trim().toLowerCase()
  const easing = PREVIS_EASINGS.includes(rawEasing) ? rawEasing : 'smoothstep'
  const moveScale = Number.isFinite(Number(rawCam.moveScale))
    ? Math.round(clamp(Number(rawCam.moveScale), 0.3, 2.0) * 100) / 100
    : 1
  const rollDeg = Number.isFinite(Number(rawCam.rollDeg))
    ? Math.round(clamp(Number(rawCam.rollDeg), -30, 30) * 10) / 10
    : 0
  const cam = {
    shotSize,
    moveType,
    focalLengthMm,
    anglePreset,
    easing,
    moveScale,
    rollDeg,
    ...(Array.isArray(rawCam.startPos) && rawCam.startPos.length >= 3 ? { startPos: vec3(rawCam.startPos, [0, -4, 1.5]) } : {}),
    ...(Array.isArray(rawCam.endPos) && rawCam.endPos.length >= 3 ? { endPos: vec3(rawCam.endPos, [0, -2.5, 1.5]) } : {}),
    ...(Array.isArray(rawCam.lookAt) && rawCam.lookAt.length >= 3 ? { lookAt: vec3(rawCam.lookAt, [0, 0.4, 1.35]) } : {}),
  }

  return {
    version: '1.0',
    aspect,
    duration,
    fps,
    scene: { preset, props, lightingPreset },
    characters,
    camera: cam,
  }
}

/** 规则模板兜底：根据分镜文本、景别、运镜、表演与角色自动合成高可读 Previs JSON */
export function buildFallbackPrevisJson(shot = {}, opts = {}) {
  const text = [
    shot.video_prompt,
    shot.videoPrompt,
    shot.keyframe_prompt,
    shot.prompt,
    shot.desc,
    shot.motion_note,
    shot.motionNote,
    shot.scene_slug,
    shot.sceneSlug,
    dialogueToPlainText(shot.dialogue),
    ...(Array.isArray(shot.performance) ? shot.performance.map((p) => p?.action || '') : []),
  ]
    .filter(Boolean)
    .join(' ')

  const aspect = String(opts.aspect || '16:9')
  const duration = Math.round(clamp(Number(shot.seconds) || 5, 2, 12) * 10) / 10
  const shotSize = normalizeShotSize(shot.size || '中景')
  const moveType = normalizeCameraMove(
    /环绕/.test(text) ? 'dolly_orbit' : shot.move || (/推进|推镜/.test(text) ? 'dolly_in' : 'dolly_in'),
  )

  let preset = 'corridor'
  if (/雨夜|猫咖|咖啡|吧台|室内|店内|房间|卧室|书房|客厅/.test(text)) preset = 'interior_rain'
  else if (/街|巷|马路|广场|霓虹|街面/.test(text)) preset = 'street'
  else if (/天台|楼顶|露台/.test(text)) preset = 'rooftop'
  else if (/走廊|长廊|通道|过道/.test(text)) preset = 'corridor'

  const props = []
  if (/吧台|柜台/.test(text)) props.push('counter')
  if (/门|玻璃门|门口/.test(text)) props.push('doorway')
  if (/桌|餐桌/.test(text)) props.push('table')
  if (/椅|坐/.test(text)) props.push('chair')
  if (!props.length && preset === 'interior_rain') props.push('counter', 'doorway')

  // 角色与动作推断
  const cast = Array.isArray(shot.cast) ? shot.cast.filter(Boolean).map(String) : []
  const perfChars = Array.isArray(shot.performance)
    ? shot.performance.map((p) => String(p?.character || '').trim()).filter(Boolean)
    : []
  const names = [...new Set([...cast, ...perfChars])]
  const wantTwo = names.length >= 2 || /对峙|两人|双人|对方|神秘人|面对面/.test(text)

  let primaryPose = 'stand_idle'
  if (/奔跑|冲刺|狂奔|逃跑/.test(text)) primaryPose = 'run_sprint'
  else if (/对峙|逼近|争执/.test(text)) primaryPose = 'confront'
  else if (/坐|交谈|对坐/.test(text)) primaryPose = 'sit_talk'
  else if (/抬手|举起|指向|递出|怀表|伸手/.test(text)) primaryPose = 'raise_right_hand'
  else if (/转身|回头|回眸/.test(text)) primaryPose = 'turn_around'
  else if (/走|推开|迈步|走近|前行/.test(text)) primaryPose = 'walk_forward'

  const hasTurn = /转身|回头/.test(text)
  const hasRaise = /抬手|举起|指向|伸手|怀表/.test(text)
  const c1Actions = []
  if (hasTurn && hasRaise) {
    c1Actions.push(
      { t: 0, pose: 'stand_back' },
      { t: Math.round(duration * 0.35 * 10) / 10, pose: 'turn_around' },
      { t: Math.round(duration * 0.65 * 10) / 10, pose: 'raise_right_hand' },
    )
  } else if (hasTurn) {
    c1Actions.push(
      { t: 0, pose: 'stand_back' },
      { t: Math.round(duration * 0.4 * 10) / 10, pose: 'turn_around' },
    )
  } else {
    c1Actions.push({ t: 0, pose: primaryPose })
  }

  const moveDist =
    primaryPose === 'run_sprint' ? 2.4 : primaryPose === 'walk_forward' ? 1.4 : primaryPose === 'confront' ? 0.5 : 0.3

  const characters = [
    {
      id: 'char_1',
      name: names[0] || '主角',
      startPos: wantTwo ? [-0.55, 0.0, 0] : [0, 0, 0],
      endPos: wantTwo ? [-0.35, moveDist * 0.6, 0] : [0, moveDist, 0],
      startYawDeg: hasTurn ? 180 : wantTwo ? -35 : 0,
      endYawDeg: wantTwo ? -20 : 0,
      actions: c1Actions,
    },
  ]

  if (wantTwo) {
    characters.push({
      id: 'char_2',
      name: names[1] || '对手',
      startPos: [0.85, 1.35, 0],
      endPos: [0.75, 1.25, 0],
      startYawDeg: 155,
      endYawDeg: 165,
      actions: [{ t: 0, pose: primaryPose === 'sit_talk' ? 'sit_talk' : 'confront' }],
    })
  }

  const focalLengthMm =
    shotSize === 'close_up' || shotSize === 'extreme_close_up'
      ? 65
      : shotSize === 'medium_close_up'
        ? 50
        : shotSize === 'wide_shot'
          ? 28
          : 35

  const camera = {
    shotSize,
    moveType,
    focalLengthMm,
    lookAt: wantTwo ? [0.15, 0.65, 1.32] : [0, moveDist * 0.5, 1.32],
  }

  return normalizePrevisJson(
    {
      version: '1.0',
      aspect,
      duration,
      fps: 24,
      scene: { preset, props },
      characters,
      camera,
    },
    { aspect, duration },
  )
}

function extractFirstJson(text) {
  const raw = String(text || '').trim()
  if (!raw) return null
  const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)```/i)
  const candidate = fenced ? fenced[1].trim() : raw
  try {
    return JSON.parse(candidate)
  } catch {
    const start = candidate.indexOf('{')
    const end = candidate.lastIndexOf('}')
    if (start >= 0 && end > start) {
      try {
        return JSON.parse(candidate.slice(start, end + 1))
      } catch {
        return null
      }
    }
    return null
  }
}

function loadWhiteboxSkillSnippet(appRoot, skillId) {
  // 显式传空字符串表示用户选择「不使用技能」
  if (skillId === '') return ''
  const targetIds =
    typeof skillId === 'string' && skillId.trim()
      ? [skillId.trim()]
      : ['scenario-blender-previs-storyboard', 'scenario-blender-blockout']
  const maxLen = targetIds.length === 1 ? 2800 : 1400
  const parts = []
  for (const id of targetIds) {
    try {
      const txt = readSkillFile(appRoot, id)
      if (txt) parts.push(`### Skill: ${id}\n${txt.slice(0, maxLen)}`)
    } catch {
      /* ignore missing skill */
    }
  }
  return parts.join('\n\n')
}

export async function generatePrevisJson({
  appRoot,
  shot,
  aspect = '16:9',
  overridePrevisJson,
  completeText,
  modelKey,
  skillId,
  customPrompt,
}) {
  const directorPrompt = typeof customPrompt === 'string' ? customPrompt.trim() : ''
  const effectiveShot = directorPrompt
    ? { ...shot, video_prompt: directorPrompt, videoPrompt: directorPrompt }
    : shot
  const fallback = buildFallbackPrevisJson(effectiveShot, { aspect })
  if (overridePrevisJson && typeof overridePrevisJson === 'object') {
    return {
      previsJson: normalizePrevisJson(overridePrevisJson, { aspect, duration: fallback.duration }),
      source: 'override',
    }
  }

  if (typeof completeText !== 'function') {
    return { previsJson: fallback, source: 'rule' }
  }

  const skillGuide = loadWhiteboxSkillSnippet(appRoot, skillId)
  const system = [
    '你是资深 3D 分镜预演（Previs）导演，负责把单镜分镜文本翻译成标准化 Blender 4.5 白模预演 JSON。',
    '只输出严格 JSON，不要包含 Markdown 解释。',
    `可用 scene.preset：${PREVIS_SCENE_PRESETS.join(' / ')}`,
    `可用 characters[].actions[].pose：${PREVIS_ACTIONS.join(' / ')}`,
    `可用 camera.moveType：${PREVIS_CAMERA_MOVES.join(' / ')}`,
    '可用 camera.shotSize：wide_shot / full_shot / medium_shot / medium_close_up / close_up / extreme_close_up',
    '坐标系：米制 Z-up，角色脚底在 Z=0，相机默认位于 -Y 看向 +Y（人物身高约 1.72m，眼高约 1.55m）。',
    skillGuide ? `\n参考内置白模技能要点：\n${skillGuide}` : '',
  ]
    .filter(Boolean)
    .join('\n')

  const shotSummary = {
    no: shot.no || '',
    size: shot.size || '中景',
    move: shot.move || '推',
    seconds: Number(shot.seconds) || 5,
    aspect,
    sceneSlug: shot.scene_slug || shot.sceneSlug || '',
    cast: shot.cast || [],
    prompt:
      directorPrompt ||
      shot.video_prompt ||
      shot.videoPrompt ||
      shot.keyframe_prompt ||
      shot.prompt ||
      shot.desc ||
      '',
    ...(directorPrompt ? { directorInstruction: directorPrompt } : {}),
    dialogue: dialogueToPlainText(shot.dialogue),
    performance: shot.performance || [],
  }

  const prompt = [
    directorPrompt
      ? '请优先按照 directorInstruction 中的导演走位/动作指令，把下面这条分镜转成标准 Previs JSON（schema 含 version, aspect, duration, fps, scene, characters, camera）：'
      : '请把下面这条分镜转成标准 Previs JSON（schema 含 version, aspect, duration, fps, scene, characters, camera）：',
    JSON.stringify(shotSummary, null, 2),
    '\n参考格式示例：',
    JSON.stringify(fallback, null, 2),
  ].join('\n')

  try {
    const rawText = await completeText({
      system,
      prompt,
      json: true,
      maxTokens: 1200,
      temperature: 0.25,
      ...(typeof modelKey === 'string' && modelKey.trim() ? { modelKey: modelKey.trim() } : {}),
    })
    const parsed = extractFirstJson(rawText)
    if (parsed && typeof parsed === 'object') {
      return {
        previsJson: normalizePrevisJson(parsed, { aspect, duration: fallback.duration }),
        source: 'llm',
      }
    }
    return { previsJson: fallback, source: 'rule', llmNote: '模型输出非合法 JSON，已使用规则模板兜底' }
  } catch (err) {
    // 鉴权与计费拦截必须向上透传，严禁吞掉错误静默降级或绕过计费守卫
    const status = Number(err?.statusCode || err?.status || 0)
    if (
      err?.kind === 'auth' ||
      err?.kind === 'billing' ||
      status === 401 ||
      status === 402 ||
      status === 403
    ) {
      throw err
    }
    return {
      previsJson: fallback,
      source: 'rule',
      llmNote: `文本模型调用回退规则模板：${(err && err.message) || String(err)}`.slice(0, 180),
    }
  }
}

// ---------------------------------------------------------------- Blender 渲染与编码

async function probeVideoMeta(ffprobeBin, filePath) {
  try {
    const { stdout } = await runExec(
      ffprobeBin,
      [
        '-v',
        'error',
        '-select_streams',
        'v:0',
        '-show_entries',
        'stream=width,height,r_frame_rate,duration,codec_name,pix_fmt',
        '-of',
        'json',
        filePath,
      ],
      { timeoutMs: 20_000 },
    )
    const parsed = JSON.parse(stdout || '{}')
    const s = parsed?.streams?.[0]
    if (!s) return null
    let fps = 24
    if (typeof s.r_frame_rate === 'string' && s.r_frame_rate.includes('/')) {
      const [num, den] = s.r_frame_rate.split('/').map(Number)
      if (num > 0 && den > 0) fps = Math.round(num / den)
    }
    return {
      width: Number(s.width) || 1280,
      height: Number(s.height) || 720,
      fps,
      duration: Number(s.duration) || 0,
      codec: String(s.codec_name || ''),
      pixFmt: String(s.pix_fmt || ''),
    }
  } catch {
    return null
  }
}

/**
 * 调用本机 Blender 4.5 运行 scripts/blender_whitebox_previs.py 渲染白模 MP4 + 首帧缩略图。
 */
export async function renderWhiteboxPrevis({ appRoot, previsJson, projectName, shotId }) {
  const root = path.resolve(appRoot || process.cwd())
  const blenderBin = resolveWhiteboxBlenderBin(root)
  if (!blenderBin) {
    throw new Error('未找到本机 Blender 4.5 可执行文件，请检查 desktop/bin/blender 或配置 BLENDER_BIN')
  }
  const scriptPath = path.join(root, 'scripts', 'blender_whitebox_previs.py')
  if (!fs.existsSync(scriptPath)) {
    throw new Error(`缺少 Blender 白模预演脚本：${scriptPath}`)
  }

  const normalized = normalizePrevisJson(previsJson)
  const ffmpegBin = resolveFfmpeg()
  const ffprobeBin = ffmpegBin.replace(/ffmpeg$/, 'ffprobe')

  const jobId = `wbp-${safeSlug(shotId, 'shot')}-${stamp()}`
  const jobDir = statePath(root, '.whitebox-previs-jobs', jobId)
  fs.mkdirSync(jobDir, { recursive: true })

  const inputJsonPath = path.join(jobDir, 'previs.json')
  const framesDir = path.join(jobDir, 'frames')
  const tmpMp4 = path.join(jobDir, 'out.mp4')
  const tmpThumb = path.join(jobDir, 'thumb.jpg')
  fs.writeFileSync(inputJsonPath, JSON.stringify(normalized, null, 2), 'utf8')

  const startedAt = Date.now()
  try {
    const args = [
      '--background',
      '--factory-startup',
      '--python-exit-code',
      '1',
      '--python',
      scriptPath,
      '--',
      '--input',
      inputJsonPath,
      '--frames-dir',
      framesDir,
      '--output',
      tmpMp4,
      '--thumb',
      tmpThumb,
      '--ffmpeg',
      ffmpegBin,
    ]

    await new Promise((resolve, reject) => {
      const child = spawn(blenderBin, args, {
        env: blenderProcessEnv(),
        stdio: ['ignore', 'pipe', 'pipe'],
      })
      let stderrTail = ''
      let lastError = ''
      const timer = setTimeout(() => {
        try {
          child.kill('SIGKILL')
        } catch {
          /* ignore */
        }
        reject(new Error('Blender 白模预演渲染超时（超过 180 秒）'))
      }, 180_000)

      child.stdout.on('data', (buf) => {
        const lines = buf.toString('utf8').split(/\r?\n/)
        for (const line of lines) {
          if (line.startsWith('WHITEBOX_PREVIS ')) {
            try {
              const ev = JSON.parse(line.slice('WHITEBOX_PREVIS '.length))
              if (ev.type === 'error' && ev.message) lastError = ev.message
            } catch {
              /* ignore */
            }
          }
        }
      })
      child.stderr.on('data', (buf) => {
        stderrTail = (stderrTail + buf.toString('utf8')).slice(-2000)
      })
      child.on('error', (err) => {
        clearTimeout(timer)
        reject(err)
      })
      child.on('close', (code) => {
        clearTimeout(timer)
        if (code === 0) resolve()
        else reject(new Error(lastError || `Blender 退出码 ${code}：${stderrTail.trim().slice(-400)}`))
      })
    })

    if (!fs.existsSync(tmpMp4) || fs.statSync(tmpMp4).size < 1024) {
      throw new Error('Blender 白模渲染未产出有效 MP4 文件')
    }

    const meta = (await probeVideoMeta(ffprobeBin, tmpMp4)) || {
      ...ASPECT_DIMS[normalized.aspect],
      fps: normalized.fps,
      duration: normalized.duration,
      codec: 'h264',
      pixFmt: 'yuv420p',
    }

    const filePrefix = `whitebox-previs-${safeSlug(shotId, 'shot')}`
    const mp4Saved = saveProjectMedia(root, projectName, fs.readFileSync(tmpMp4), {
      ext: 'mp4',
      prefix: filePrefix,
    })

    let thumbUrl = ''
    if (fs.existsSync(tmpThumb) && fs.statSync(tmpThumb).size > 256) {
      const thumbSaved = saveProjectMedia(root, projectName, fs.readFileSync(tmpThumb), {
        ext: 'jpg',
        prefix: `${filePrefix}-thumb`,
      })
      thumbUrl = thumbSaved.url
    }

    return {
      previsJson: normalized,
      videoUrl: mp4Saved.url,
      thumbUrl,
      duration: Math.round((meta.duration || normalized.duration) * 100) / 100,
      width: meta.width,
      height: meta.height,
      fps: meta.fps || normalized.fps,
      codec: meta.codec || 'h264',
      pixFmt: meta.pixFmt || 'yuv420p',
      elapsedMs: Date.now() - startedAt,
      updatedAt: new Date().toISOString(),
    }
  } finally {
    try {
      fs.rmSync(jobDir, { recursive: true, force: true })
    } catch {
      /* ignore */
    }
  }
}

// ---------------------------------------------------------------- 项目镜头读写辅助

function findShotInProject(project, shotId) {
  const shots = Array.isArray(project?.shots) ? project.shots : []
  const target = String(shotId || '').trim()
  if (!target) return null
  return (
    shots.find((s) => String(s?.id || '') === target) ||
    shots.find((s) => String(s?.no || '') === target) ||
    null
  )
}

function persistShotWhiteboxPrevis(root, projectName, shotId, record) {
  const rootDir = resolveRoot(root)
  const project = readProject(rootDir, projectName)
  const hit = findShotInProject(project, shotId)
  if (!hit) return null
  const merged = mergeShots(project.shots, [{ id: hit.id, whitebox_previs: record }], 'partial')
  writeProject(rootDir, projectName, { shots: merged })
  return hit.id
}

// ---------------------------------------------------------------- 3 个业务入口

/** P0：首次生成（LLM 加载白模技能生成 Previs JSON → Blender 渲染落盘） */
export async function handleGenerateShotWhiteboxPrevis({
  appRoot,
  projectName,
  shotId,
  body = {},
  completeText,
}) {
  const rootDir = resolveRoot(appRoot)
  const project = readProject(rootDir, projectName)
  const storedShot = findShotInProject(project, shotId)
  const fallbackShot = body.shot && typeof body.shot === 'object' ? body.shot : null
  if (!storedShot && !fallbackShot) {
    const err = new Error(`找不到镜头「${shotId}」`)
    err.statusCode = 404
    throw err
  }
  const shot = { ...(storedShot || {}), ...(fallbackShot || {}), id: storedShot?.id || String(shotId) }
  const aspect = String(body.aspect || project?.aspect || '16:9')

  const { previsJson, source, llmNote } = await generatePrevisJson({
    appRoot,
    shot,
    aspect,
    overridePrevisJson: body.previsJson,
    completeText,
    modelKey: typeof body.modelKey === 'string' ? body.modelKey : undefined,
    skillId: typeof body.skillId === 'string' ? body.skillId : undefined,
    customPrompt: typeof body.customPrompt === 'string' ? body.customPrompt : undefined,
  })

  const rendered = await renderWhiteboxPrevis({
    appRoot,
    previsJson,
    projectName,
    shotId: shot.id || shotId,
  })

  const record = {
    previsJson: rendered.previsJson,
    videoUrl: rendered.videoUrl,
    thumbUrl: rendered.thumbUrl,
    duration: rendered.duration,
    width: rendered.width,
    height: rendered.height,
    fps: rendered.fps,
    source,
    updatedAt: rendered.updatedAt,
  }
  if (storedShot) {
    persistShotWhiteboxPrevis(appRoot, projectName, storedShot.id, record)
  }

  return {
    ok: true,
    shotId: shot.id || shotId,
    ...record,
    elapsedMs: rendered.elapsedMs,
    creditsCost: 0,
    ...(llmNote ? { llmNote } : {}),
  }
}

/** P0：0 积分参数微调重渲（跳过 LLM，直接消费修改后的 Previs JSON 跑 Blender） */
export async function handleRerenderShotWhiteboxPrevis({
  appRoot,
  projectName,
  shotId,
  body = {},
}) {
  const rootDir = resolveRoot(appRoot)
  const project = readProject(rootDir, projectName)
  const storedShot = findShotInProject(project, shotId)
  const existingPrevis = storedShot?.whitebox_previs?.previsJson || null
  const incoming = body.previsJson && typeof body.previsJson === 'object' ? body.previsJson : null
  if (!incoming && !existingPrevis) {
    const err = new Error('缺少 previsJson 参数，请先生成白模预演或传入 previsJson')
    err.statusCode = 400
    throw err
  }

  const aspect = String(body.aspect || incoming?.aspect || existingPrevis?.aspect || project?.aspect || '16:9')
  const mergedInput = incoming
    ? {
        ...(existingPrevis || {}),
        ...incoming,
        scene: { ...(existingPrevis?.scene || {}), ...(incoming.scene || {}) },
        camera: { ...(existingPrevis?.camera || {}), ...(incoming.camera || {}) },
      }
    : existingPrevis

  const previsJson = normalizePrevisJson(mergedInput, { aspect })
  const rendered = await renderWhiteboxPrevis({
    appRoot,
    previsJson,
    projectName,
    shotId: storedShot?.id || shotId,
  })

  const record = {
    previsJson: rendered.previsJson,
    videoUrl: rendered.videoUrl,
    thumbUrl: rendered.thumbUrl,
    duration: rendered.duration,
    width: rendered.width,
    height: rendered.height,
    fps: rendered.fps,
    source: 'rerender',
    updatedAt: rendered.updatedAt,
  }
  if (storedShot) {
    persistShotWhiteboxPrevis(appRoot, projectName, storedShot.id, record)
  }

  return {
    ok: true,
    shotId: storedShot?.id || shotId,
    ...record,
    elapsedMs: rendered.elapsedMs,
    creditsCost: 0,
  }
}

function resolveExistingLocalMedia(appRoot, refUrl) {
  if (!refUrl) return null
  try {
    const full = localFileForRef(refUrl, appRoot)
    if (full && fs.existsSync(full) && fs.statSync(full).size > 256) return full
  } catch {
    /* ignore */
  }
  return null
}

/** P1：整集白模 Animatic 拼接（批量补齐缺失单镜 + ffmpeg 音画连续拼接） */
export async function handleBuildEpisodeWhiteboxAnimatic({
  appRoot,
  projectName,
  epId,
  body = {},
  completeText,
}) {
  const epMatch = String(epId || '1').match(/(\d+)/)
  const episode = Math.max(1, Number(epMatch ? epMatch[1] : epId) || 1)
  const fillMissing = body.fillMissing !== false
  const includeAudio = Boolean(body.includeAudio)
  const modelKey = typeof body.modelKey === 'string' && body.modelKey.trim() ? body.modelKey.trim() : undefined
  const skillId = typeof body.skillId === 'string' ? body.skillId : undefined

  const rootDir = resolveRoot(appRoot)
  let project = readProject(rootDir, projectName)
  const aspectRaw = String(body.aspect || project?.aspect || '16:9')
  const aspect = ASPECT_DIMS[aspectRaw] ? aspectRaw : '16:9'
  const { width, height } = ASPECT_DIMS[aspect]
  const fps = 24

  const epShots = (Array.isArray(project.shots) ? project.shots : [])
    .filter((s) => (Number(s?.episode) || 1) === episode)
    .slice()
    .sort((a, b) => shotOrderNumber(a.no) - shotOrderNumber(b.no) || String(a.id).localeCompare(String(b.id)))

  if (!epShots.length) {
    const err = new Error(`第 ${episode} 集没有分镜，无法生成整集白模预演`)
    err.statusCode = 400
    throw err
  }

  const generatedShotIds = []
  const updatedMap = new Map()

  for (const shot of epShots) {
    const cur = shot.whitebox_previs
    const existingFile = resolveExistingLocalMedia(appRoot, cur?.videoUrl)
    if (existingFile) {
      updatedMap.set(shot.id, { record: cur, filePath: existingFile })
      continue
    }
    if (!fillMissing) {
      updatedMap.set(shot.id, { record: cur || null, filePath: null })
      continue
    }
    const gen = await handleGenerateShotWhiteboxPrevis({
      appRoot,
      projectName,
      shotId: shot.id,
      body: {
        aspect,
        ...(modelKey ? { modelKey } : {}),
        ...(skillId !== undefined ? { skillId } : {}),
      },
      completeText,
    })
    generatedShotIds.push(shot.id)
    updatedMap.set(shot.id, {
      record: {
        previsJson: gen.previsJson,
        videoUrl: gen.videoUrl,
        thumbUrl: gen.thumbUrl,
        duration: gen.duration,
        width: gen.width,
        height: gen.height,
        fps: gen.fps,
        source: gen.source,
        updatedAt: gen.updatedAt,
      },
      filePath: resolveExistingLocalMedia(appRoot, gen.videoUrl),
    })
  }

  const readyItems = []
  let cursor = 0
  const segments = []
  for (const shot of epShots) {
    const entry = updatedMap.get(shot.id)
    const rec = entry?.record
    const filePath = entry?.filePath
    const segDur = Math.round(clamp(rec?.duration || shot.seconds || 4, 1, 30) * 100) / 100
    const voiceUrl = shot.voice_meta?.url || ''
    const voiceFile = includeAudio ? resolveExistingLocalMedia(appRoot, voiceUrl) : null
    const ready = Boolean(filePath)
    const seg = {
      shotId: shot.id,
      no: shot.no || shot.id,
      size: shot.size || '',
      move: shot.move || '',
      dialogue: dialogueToPlainText(shot.dialogue),
      duration: segDur,
      startSec: ready ? Math.round(cursor * 100) / 100 : null,
      endSec: ready ? Math.round((cursor + segDur) * 100) / 100 : null,
      videoUrl: rec?.videoUrl || '',
      thumbUrl: rec?.thumbUrl || '',
      voiceUrl,
      ready,
    }
    segments.push(seg)
    if (ready) {
      cursor += segDur
      readyItems.push({ shot, filePath, voiceFile, duration: segDur })
    }
  }

  if (!readyItems.length) {
    const err = new Error('当前集尚无已渲染的白模预演分镜，请先开启补齐或生成单镜预演')
    err.statusCode = 400
    throw err
  }

  const ffmpegBin = resolveFfmpeg()
  const jobId = `wb-animatic-e${episode}-${stamp()}`
  const jobDir = statePath(appRoot, '.whitebox-previs-jobs', jobId)
  fs.mkdirSync(jobDir, { recursive: true })
  const outMp4 = path.join(jobDir, 'animatic.mp4')

  try {
    const args = ['-y']
    const filterParts = []
    let inputIdx = 0
    const concatRefs = []

    for (let i = 0; i < readyItems.length; i++) {
      const item = readyItems[i]
      const vIdx = inputIdx++
      args.push('-i', item.filePath)
      filterParts.push(
        `[${vIdx}:v]scale=${width}:${height}:force_original_aspect_ratio=decrease,pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2:color=#171717,fps=${fps},setsar=1,format=yuv420p[v${i}]`,
      )

      if (item.voiceFile) {
        const aIdx = inputIdx++
        args.push('-i', item.voiceFile)
        filterParts.push(
          `[${aIdx}:a]aformat=sample_fmts=fltp:sample_rates=44100:channel_layouts=stereo,apad=whole_dur=${item.duration.toFixed(3)},atrim=0:${item.duration.toFixed(3)},asetpts=PTS-STARTPTS[a${i}]`,
        )
      } else {
        filterParts.push(
          `anullsrc=r=44100:cl=stereo,atrim=0:${item.duration.toFixed(3)},asetpts=PTS-STARTPTS[a${i}]`,
        )
      }
      concatRefs.push(`[v${i}][a${i}]`)
    }

    filterParts.push(`${concatRefs.join('')}concat=n=${readyItems.length}:v=1:a=1[outv][outa]`)
    args.push(
      '-filter_complex',
      filterParts.join(';'),
      '-map',
      '[outv]',
      '-map',
      '[outa]',
      '-c:v',
      'libx264',
      '-preset',
      'veryfast',
      '-crf',
      '22',
      '-pix_fmt',
      'yuv420p',
      '-c:a',
      'aac',
      '-b:a',
      '128k',
      '-movflags',
      '+faststart',
      outMp4,
    )

    await runExec(ffmpegBin, args, { timeoutMs: 240_000 })
    if (!fs.existsSync(outMp4) || fs.statSync(outMp4).size < 1024) {
      throw new Error('整集白模 Animatic 拼接失败')
    }

    const saved = saveProjectMedia(appRoot, projectName, fs.readFileSync(outMp4), {
      ext: 'mp4',
      prefix: `whitebox-animatic-e${String(episode).padStart(2, '0')}`,
    })

    return {
      ok: true,
      episode,
      videoUrl: saved.url,
      duration: Math.round(cursor * 100) / 100,
      width,
      height,
      fps,
      includeAudio,
      totalShots: epShots.length,
      readyCount: readyItems.length,
      generatedShotIds,
      segments,
      creditsCost: 0,
      updatedAt: new Date().toISOString(),
    }
  } finally {
    try {
      fs.rmSync(jobDir, { recursive: true, force: true })
    } catch {
      /* ignore */
    }
  }
}
