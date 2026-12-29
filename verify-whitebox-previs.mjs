#!/usr/bin/env node
/**
 * 专项回归脚本：分镜白模动作预演（Whitebox Previs）
 *
 * 覆盖断言：
 * 1. Previs JSON 归一化 & 规则兜底解析（景别/运镜/双人对峙动作/时长夹取）
 * 2. 真实本机 Blender 4.5 无头渲染 1 段 720p / 24fps / H.264 yuv420p 测试 MP4 + 首帧缩略图
 * 3. P0 单镜 0 积分参数微调重渲（跳过 LLM，校验新 MP4 落盘与持久化写入 SQLite）
 * 4. P1 整集 FFmpeg Animatic 连续拼接（自动补齐缺失镜 + 拼接输出连续 MP4 与 segments 时间轴）
 * 5. 前端样式合规性（src/whiteboxPrevis.css 零硬编码色值，100% 走语义 Token）
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { createProject, openDatabase, readProject, writeProject } from './server/db.mjs'
import { localFileForRef } from './server/media.mjs'
import { resolveFfmpeg } from './server/blender.mjs'
import {
  buildFallbackPrevisJson,
  generatePrevisJson,
  handleBuildEpisodeWhiteboxAnimatic,
  handleGenerateShotWhiteboxPrevis,
  handleRerenderShotWhiteboxPrevis,
  normalizePrevisJson,
  resolveWhiteboxBlenderBin,
} from './server/whitebox-previs.mjs'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const appRoot = __dirname

function probeVideo(filePath) {
  const ffmpeg = resolveFfmpeg()
  const ffprobe = ffmpeg.replace(/ffmpeg$/, 'ffprobe')
  const out = execFileSync(
    ffprobe,
    [
      '-v',
      'error',
      '-select_streams',
      'v:0',
      '-show_entries',
      'stream=codec_name,pix_fmt,width,height,r_frame_rate,duration',
      '-of',
      'json',
      filePath,
    ],
    { encoding: 'utf8', timeout: 20_000 },
  )
  const parsed = JSON.parse(out)
  const s = parsed.streams?.[0]
  assert.ok(s, `ffprobe 未解析到视频流：${filePath}`)
  return s
}

async function main() {
  console.log('=== 1. 纯函数：Previs JSON 语义兜底与归一化 ===')
  const fallback = buildFallbackPrevisJson(
    {
      no: 'S02',
      size: '中景',
      move: '推',
      seconds: 5,
      cast: ['林小橘', '神秘人'],
      video_prompt: '雨夜猫咖吧台前，林小橘转身与神秘人对峙，缓缓抬手展示怀表，镜头推进环绕。',
    },
    { aspect: '16:9' },
  )
  assert.equal(fallback.version, '1.0')
  assert.equal(fallback.aspect, '16:9')
  assert.equal(fallback.fps, 24)
  assert.equal(fallback.scene.preset, 'interior_rain')
  assert.equal(fallback.camera.moveType, 'dolly_orbit')
  assert.equal(fallback.characters.length, 2)
  assert.ok(
    fallback.characters[0].actions.some((a) => a.pose === 'turn_around'),
    '应识别转身动作',
  )

  const clamped = normalizePrevisJson({ duration: 99, fps: 120, aspect: 'bad', scene: { preset: '天台' } })
  assert.equal(clamped.duration, 12, '时长应夹取到上限 12s')
  assert.equal(clamped.fps, 30, 'fps 应夹取到上限 30')
  assert.equal(clamped.aspect, '16:9', '非法画幅应回落 16:9')
  assert.equal(clamped.scene.preset, 'rooftop', '中文场景词应归一化为 rooftop')

  // 验证 modelKey / skillId / customPrompt 透传与技能注入控制
  let capturedCall = null
  await generatePrevisJson({
    appRoot,
    shot: { no: 'S09', size: '中景', move: '推', seconds: 5, video_prompt: '旧提示词' },
    aspect: '16:9',
    modelKey: 'apimart:deepseek-v3',
    skillId: 'scenario-blender-blockout',
    customPrompt: '天台狂风暴雨，主角疾步冲刺后骤停回头',
    completeText: async (opts) => {
      capturedCall = opts
      return JSON.stringify(clamped)
    },
  })
  assert.equal(capturedCall?.modelKey, 'apimart:deepseek-v3', '应透传用户自选 modelKey')
  assert.match(capturedCall?.system || '', /Skill:\s*scenario-blender-blockout/, '应注入指定 skillId 的 SKILL.md')
  assert.match(capturedCall?.prompt || '', /天台狂风暴雨，主角疾步冲刺后骤停回头/, '应优先注入 customPrompt')

  let noSkillSystem = ''
  await generatePrevisJson({
    appRoot,
    shot: { no: 'S10', size: '中景', move: '推', seconds: 5, video_prompt: '走廊行走' },
    aspect: '16:9',
    skillId: '',
    completeText: async (opts) => {
      noSkillSystem = opts.system || ''
      return JSON.stringify(clamped)
    },
  })
  assert.doesNotMatch(noSkillSystem, /### Skill:/, 'skillId 为空字符串时不应注入任何技能')
  console.log('✓ Previs JSON 归一化与 modelKey/skillId/customPrompt 透传断言通过')

  console.log('=== 2. 样式零硬编码色值检查 ===')
  const css = fs.readFileSync(path.join(appRoot, 'src', 'whiteboxPrevis.css'), 'utf8')
  const strippedCss = css.replace(/\/\*[\s\S]*?\*\//g, '')
  const badHex = strippedCss.match(/#[0-9a-fA-F]{3,8}\b/g) || []
  const badRgb = strippedCss.match(/\brgba?\s*\(/gi) || []
  assert.equal(badHex.length, 0, `whiteboxPrevis.css 存在硬编码十六进制色值：${badHex.join(', ')}`)
  assert.equal(badRgb.length, 0, `whiteboxPrevis.css 存在硬编码 rgb/rgba 色值：${badRgb.join(', ')}`)
  console.log('✓ src/whiteboxPrevis.css 100% 语义 Token，零硬编码色值')

  console.log('=== 3. 检查本机 Blender 4.5 可执行文件 ===')
  const blenderBin = resolveWhiteboxBlenderBin(appRoot)
  assert.ok(blenderBin, '未检测到本机 Blender 4.5，可执行路径为空')
  const verText = execFileSync(blenderBin, ['--version'], { encoding: 'utf8', timeout: 20_000 })
  assert.match(verText, /Blender\s+4\.5/i, `预期 Blender 4.5，实际输出：${verText.slice(0, 120)}`)
  console.log(`✓ 检测到 ${verText.split(/\r?\n/)[0].trim()} (${blenderBin})`)

  // 隔离临时项目库与状态根，避免污染真实工作区项目
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'verify-wb-previs-'))
  const projectsDir = path.join(tmpRoot, 'projects')
  const stateDir = path.join(tmpRoot, 'state')
  fs.mkdirSync(projectsDir, { recursive: true })
  fs.mkdirSync(stateDir, { recursive: true })
  process.env.SB_PROJECTS_DIR = projectsDir
  process.env.SB_STATE_ROOT = stateDir

  try {
    openDatabase(projectsDir)
    const projectName = 'wb-previs-verify'
    createProject(projectsDir, projectName, { title: '白模预演验证项目', aspect: '16:9' })
    writeProject(projectsDir, projectName, {
      episodes: [{ no: 1, title: '雨夜猫咖' }],
      shots: [
        {
          id: 'E01-S01',
          episode: 1,
          no: 'S01',
          seconds: 2,
          size: '中景',
          move: '推',
          cast: ['林小橘', '神秘人'],
          dialogue: [{ speaker: '林小橘', text: '你终于来了……' }],
          video_prompt: '雨夜猫咖吧台前，林小橘缓缓转身与神秘人对峙并抬手展示怀表。',
        },
        {
          id: 'E01-S02',
          episode: 1,
          no: 'S02',
          seconds: 2,
          size: '近景',
          move: '固定',
          cast: ['林小橘'],
          dialogue: [{ speaker: '林小橘', text: '这块怀表，你认识吗？' }],
          video_prompt: '走廊灯光下林小橘站立抬手展示黄铜怀表。',
        },
      ],
    })

    console.log('=== 4. P0 首次生成（模拟 LLM + 白模技能 → Blender 4.5 渲染 720p/24fps MP4）===')
    let llmCalls = 0
    const mockCompleteText = async ({ system, prompt }) => {
      llmCalls++
      assert.match(system, /scenario-blender-previs-storyboard|Previs/i, '应加载白模技能上下文')
      assert.match(prompt, /S01|林小橘/, '应传入当前分镜语义')
      return JSON.stringify({
        version: '1.0',
        aspect: '16:9',
        duration: 2,
        fps: 24,
        scene: { preset: 'interior_rain', props: ['counter', 'doorway'] },
        characters: [
          {
            id: 'char_1',
            name: '林小橘',
            startPos: [-0.4, 0, 0],
            endPos: [-0.2, 0.7, 0],
            startYawDeg: 180,
            endYawDeg: -20,
            actions: [
              { t: 0, pose: 'stand_back' },
              { t: 0.7, pose: 'turn_around' },
              { t: 1.4, pose: 'raise_right_hand' },
            ],
          },
          {
            id: 'char_2',
            name: '神秘人',
            startPos: [0.9, 1.35, 0],
            endPos: [0.85, 1.3, 0],
            startYawDeg: 160,
            endYawDeg: 165,
            actions: [{ t: 0, pose: 'confront' }],
          },
        ],
        camera: {
          shotSize: 'medium_shot',
          moveType: 'dolly_orbit',
          focalLengthMm: 35,
          startPos: [0, -4.0, 1.5],
          endPos: [1.3, -2.5, 1.55],
          lookAt: [0.2, 0.6, 1.32],
        },
      })
    }

    const genRes = await handleGenerateShotWhiteboxPrevis({
      appRoot,
      projectName,
      shotId: 'E01-S01',
      body: { aspect: '16:9' },
      completeText: mockCompleteText,
    })
    assert.equal(genRes.ok, true)
    assert.equal(genRes.source, 'llm')
    assert.equal(genRes.creditsCost, 0)
    assert.equal(llmCalls, 1)
    assert.match(genRes.videoUrl, /^\/project-assets\//)
    assert.match(genRes.thumbUrl, /^\/project-assets\//)

    const genFile = localFileForRef(genRes.videoUrl, appRoot)
    assert.ok(genFile && fs.existsSync(genFile), '生成的 MP4 必须真实落盘')
    const genStream = probeVideo(genFile)
    assert.equal(genStream.codec_name, 'h264', '视频编码必须为 h264')
    assert.equal(genStream.pix_fmt, 'yuv420p', '像素格式必须为 yuv420p')
    assert.equal(Number(genStream.width), 1280, '宽应为 1280')
    assert.equal(Number(genStream.height), 720, '高应为 720')
    assert.equal(genStream.r_frame_rate, '24/1', '帧率应为 24fps')
    console.log(
      `✓ P0 首次生成通过：${genRes.videoUrl} (${genStream.width}x${genStream.height} @ ${genStream.r_frame_rate}, ${genRes.elapsedMs}ms)`,
    )

    console.log('=== 5. P0 0 积分参数微调重渲（跳过 LLM，修改运镜与场景）===')
    const tweaked = JSON.parse(JSON.stringify(genRes.previsJson))
    tweaked.scene.preset = 'corridor'
    tweaked.camera.moveType = 'dolly_in'
    delete tweaked.camera.startPos
    delete tweaked.camera.endPos
    const rerenderRes = await handleRerenderShotWhiteboxPrevis({
      appRoot,
      projectName,
      shotId: 'E01-S01',
      body: { previsJson: tweaked },
    })
    assert.equal(rerenderRes.ok, true)
    assert.equal(rerenderRes.source, 'rerender')
    assert.equal(rerenderRes.creditsCost, 0)
    assert.equal(llmCalls, 1, '重渲不得调用 LLM')
    assert.equal(rerenderRes.previsJson.scene.preset, 'corridor')
    assert.equal(rerenderRes.previsJson.camera.moveType, 'dolly_in')
    assert.notEqual(rerenderRes.videoUrl, genRes.videoUrl, '重渲应产出新版 MP4')

    const reloaded = readProject(projectsDir, projectName)
    const persistedS01 = reloaded.shots.find((s) => s.id === 'E01-S01')
    assert.equal(
      persistedS01?.whitebox_previs?.videoUrl,
      rerenderRes.videoUrl,
      '重渲结果应已持久化至项目 SQLite',
    )
    console.log(`✓ P0 0 积分重渲通过：${rerenderRes.videoUrl} (${rerenderRes.elapsedMs}ms)`)

    console.log('=== 6. P1 整集 FFmpeg Animatic 连续拼接（自动补齐缺失 S02 + 合并 2 镜）===')
    const animaticRes = await handleBuildEpisodeWhiteboxAnimatic({
      appRoot,
      projectName,
      epId: '1',
      body: { fillMissing: true, includeAudio: false, aspect: '16:9' },
    })
    assert.equal(animaticRes.ok, true)
    assert.equal(animaticRes.episode, 1)
    assert.equal(animaticRes.totalShots, 2)
    assert.equal(animaticRes.readyCount, 2)
    assert.deepEqual(animaticRes.generatedShotIds, ['E01-S02'], '应只补齐缺失的 E01-S02')
    assert.equal(animaticRes.segments.length, 2)
    assert.ok(animaticRes.duration >= 3.5, `拼接总时长应接近 4s，实际 ${animaticRes.duration}s`)

    const animaticFile = localFileForRef(animaticRes.videoUrl, appRoot)
    assert.ok(animaticFile && fs.existsSync(animaticFile), '整集 Animatic MP4 必须落盘')
    const animStream = probeVideo(animaticFile)
    assert.equal(animStream.codec_name, 'h264')
    assert.equal(animStream.pix_fmt, 'yuv420p')
    assert.equal(Number(animStream.width), 1280)
    assert.equal(Number(animStream.height), 720)
    assert.equal(animStream.r_frame_rate, '24/1')
    assert.ok(Number(animStream.duration) >= 3.5, `ffprobe 整集时长异常：${animStream.duration}`)
    console.log(
      `✓ P1 整集 Animatic 拼接通过：${animaticRes.videoUrl} (${animStream.width}x${animStream.height}, ${Number(animStream.duration).toFixed(2)}s)`,
    )

    console.log('\nALL WHITEBOX PREVIS VERIFICATIONS PASSED!')
  } finally {
    try {
      fs.rmSync(tmpRoot, { recursive: true, force: true })
    } catch {
      /* ignore */
    }
  }
}

main().catch((err) => {
  console.error('verify-whitebox-previs FAILED:', err)
  process.exit(1)
})
