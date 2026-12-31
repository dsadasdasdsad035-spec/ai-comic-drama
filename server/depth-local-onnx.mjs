/**
 * 本地离线深度捕捉推理模块（Node + onnxruntime-node + Depth Anything V2 Small/Large ONNX）
 *
 * 特点：
 * - 零 Python 依赖，直接复用桌面端随包的 Node 24 与 ffmpeg/ffprobe；
 * - 支持双模型切换：
 *   - small：Depth Anything V2 Small（~99 MB，默认随包内置，装完即刻离线可用）
 *   - large：Depth Anything V2 Large（~1.28 GB，支持一键按需下载到用户数据目录，下完即可离线切换）
 * - macOS 优先 CoreML、Windows 优先 DirectML，不可用时自动无缝回退 CPU；
 * - 帧间 EMA 平滑归一化 + Inferno 伪彩/灰度映射，通过 ffmpeg 管道流式输出 H.264 MP4。
 */
import fs from 'node:fs'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { createRequire } from 'node:module'
import { Agent, ProxyAgent, fetch as undiciFetch } from 'undici'
import { resolveSystemHttpsProxy } from './apimart-network.mjs'
import { assertFfmpeg, assertFfprobe, run as runCmd } from './ffmpeg-host.mjs'
import { ensureMediaDir, mediaPath } from './paths.mjs'

export const BUILTIN_DEPTH_GRADIO_URL = 'builtin://local'
export const DEFAULT_DEPTH_MODEL_ID = 'small'
const MODEL_INPUT_SIZE = 518

export const DEPTH_MODEL_SPECS = {
  small: {
    id: 'small',
    label: 'V2 Small（内置极速）',
    repo: 'onnx-community/depth-anything-v2-small',
    filename: 'depth-anything-v2-small.onnx',
    minBytes: 90_000_000,
    approxBytes: 99_000_000,
  },
  large: {
    id: 'large',
    label: 'V2 Large（高精度）',
    repo: 'onnx-community/depth-anything-v2-large',
    filename: 'depth-anything-v2-large.onnx',
    minBytes: 1_200_000_000,
    approxBytes: 1_336_922_232,
  },
}

// ImageNet 归一化参数（Depth Anything V2 标准预处理）
const IMAGENET_MEAN = [0.485, 0.456, 0.406]
const IMAGENET_STD = [0.229, 0.224, 0.225]

// 256 级 Inferno 伪彩查表（按 9 个锚点线性插值生成，零外部依赖）
const INFERNO_STOPS = [
  [0.0, 0, 0, 4],
  [0.13, 27, 12, 65],
  [0.25, 74, 12, 107],
  [0.38, 120, 28, 109],
  [0.5, 165, 44, 96],
  [0.63, 207, 68, 70],
  [0.75, 237, 105, 37],
  [0.88, 251, 155, 6],
  [1.0, 252, 255, 164],
]

const INFERNO_LUT = (() => {
  const lut = new Uint8Array(256 * 3)
  for (let i = 0; i < 256; i++) {
    const t = i / 255
    let s0 = INFERNO_STOPS[0]
    let s1 = INFERNO_STOPS[INFERNO_STOPS.length - 1]
    for (let k = 0; k < INFERNO_STOPS.length - 1; k++) {
      if (t >= INFERNO_STOPS[k][0] && t <= INFERNO_STOPS[k + 1][0]) {
        s0 = INFERNO_STOPS[k]
        s1 = INFERNO_STOPS[k + 1]
        break
      }
    }
    const span = s1[0] - s0[0] || 1
    const f = Math.max(0, Math.min(1, (t - s0[0]) / span))
    lut[i * 3] = Math.round(s0[1] + (s1[1] - s0[1]) * f)
    lut[i * 3 + 1] = Math.round(s0[2] + (s1[2] - s0[2]) * f)
    lut[i * 3 + 2] = Math.round(s0[3] + (s1[3] - s0[3]) * f)
  }
  return lut
})()

/** @type {Map<string, { ort: any, session: any, provider: string, inputName: string, outputName: string }>} */
const sessionCache = new Map()

/** @type {Map<string, { downloading: boolean, progress: number, downloadedBytes: number, totalBytes: number, error: string | null }>} */
const downloadStates = new Map()

const downloadDirectAgent = new Agent({
  connect: { autoSelectFamily: true, timeout: 45_000 },
  headersTimeout: 120_000,
  bodyTimeout: 0,
})

function isDir(p) {
  try {
    return Boolean(p) && fs.existsSync(p) && fs.statSync(p).isDirectory()
  } catch {
    return false
  }
}

function isFile(p) {
  try {
    return Boolean(p) && fs.existsSync(p) && fs.statSync(p).isFile()
  } catch {
    return false
  }
}

export function normalizeDepthModelId(raw) {
  const s = String(raw || '').trim().toLowerCase()
  if (s === 'large' || s === 'vitl' || s === 'v2-large') return 'large'
  return 'small'
}

export function resolveOrtRuntime(appRoot = process.cwd()) {
  const execDir = (() => {
    try {
      return path.dirname(process.execPath)
    } catch {
      return ''
    }
  })()

  const candidates = [
    process.env.DEPTH_RUNTIME_DIR,
    execDir ? path.join(execDir, '..', 'depth-runtime') : '',
    execDir ? path.join(execDir, 'depth-runtime') : '',
    appRoot ? path.join(appRoot, 'desktop', 'bin', 'depth-runtime') : '',
  ].filter(Boolean)

  const tried = []
  for (const dir of candidates) {
    const absDir = path.resolve(dir)
    if (tried.includes(absDir)) continue
    tried.push(absDir)
    if (!isDir(absDir)) continue
    const ortPkg = path.join(absDir, 'node_modules', 'onnxruntime-node', 'package.json')
    if (isFile(ortPkg)) {
      return { ready: true, runtimeDir: absDir, ortPkg, tried }
    }
  }
  return { ready: false, runtimeDir: null, ortPkg: null, tried }
}

function userModelsDir(appRoot) {
  return mediaPath(appRoot, 'depth-capture', 'models')
}

function locateModelFile(appRoot, runtimeDir, modelId) {
  const spec = DEPTH_MODEL_SPECS[normalizeDepthModelId(modelId)]
  const bundledPath = runtimeDir ? path.join(runtimeDir, 'models', spec.filename) : ''
  if (bundledPath && isFile(bundledPath)) {
    const size = fs.statSync(bundledPath).size
    if (size >= spec.minBytes) {
      return { ready: true, path: bundledPath, sizeBytes: size, source: 'bundled' }
    }
  }
  const userPath = path.join(userModelsDir(appRoot), spec.filename)
  if (isFile(userPath)) {
    const size = fs.statSync(userPath).size
    if (size >= spec.minBytes) {
      return { ready: true, path: userPath, sizeBytes: size, source: 'downloaded' }
    }
  }
  return { ready: false, path: null, sizeBytes: 0, source: null }
}

/**
 * 返回双模型（small + large）的就绪状态、体积与下载进度。
 */
export function getDepthModelsStatus(appRoot = process.cwd()) {
  const ort = resolveOrtRuntime(appRoot)
  /** @type {Record<string, any>} */
  const models = {}
  for (const id of ['small', 'large']) {
    const spec = DEPTH_MODEL_SPECS[id]
    const loc = locateModelFile(appRoot, ort.runtimeDir, id)
    const dl = downloadStates.get(id) || {
      downloading: false,
      progress: loc.ready ? 100 : 0,
      downloadedBytes: loc.ready ? loc.sizeBytes : 0,
      totalBytes: loc.ready ? loc.sizeBytes : spec.approxBytes,
      error: null,
    }
    models[id] = {
      id: spec.id,
      label: spec.label,
      ready: loc.ready,
      sizeBytes: loc.sizeBytes || spec.approxBytes,
      source: loc.source,
      downloading: dl.downloading,
      progress: loc.ready ? 100 : dl.progress,
      downloadedBytes: loc.ready ? loc.sizeBytes : dl.downloadedBytes,
      totalBytes: loc.ready ? loc.sizeBytes : dl.totalBytes,
      error: dl.error,
    }
  }
  return {
    ortReady: ort.ready,
    runtimeDir: ort.runtimeDir,
    models,
  }
}

/**
 * 探测随包内置的深度捕捉运行时与可用模型（任一模型就绪即视为内置离线可用）。
 */
export function resolveBundledDepthRuntime(appRoot = process.cwd(), modelId = DEFAULT_DEPTH_MODEL_ID) {
  const ort = resolveOrtRuntime(appRoot)
  if (!ort.ready) {
    return {
      ready: false,
      runtimeDir: null,
      ortPkg: null,
      modelId: normalizeDepthModelId(modelId),
      modelPath: null,
      modelSize: 0,
      models: getDepthModelsStatus(appRoot).models,
      reason: `未检测到随包深度推理运行时（已探测：${ort.tried.join(', ')}）`,
    }
  }

  const wanted = normalizeDepthModelId(modelId)
  const wantedLoc = locateModelFile(appRoot, ort.runtimeDir, wanted)
  const fallbackId = wanted === 'small' ? 'large' : 'small'
  const fallbackLoc = wantedLoc.ready ? null : locateModelFile(appRoot, ort.runtimeDir, fallbackId)

  const activeId = wantedLoc.ready ? wanted : fallbackLoc?.ready ? fallbackId : wanted
  const activeLoc = wantedLoc.ready ? wantedLoc : fallbackLoc?.ready ? fallbackLoc : wantedLoc

  return {
    ready: activeLoc.ready,
    runtimeDir: ort.runtimeDir,
    ortPkg: ort.ortPkg,
    modelId: activeId,
    modelPath: activeLoc.path,
    modelSize: activeLoc.sizeBytes,
    models: getDepthModelsStatus(appRoot).models,
    reason: activeLoc.ready ? null : `未找到深度模型权重（${DEPTH_MODEL_SPECS[wanted].filename}）`,
  }
}

/**
 * 启动按需下载指定模型（默认 large）到本地用户数据目录（`<mediaRoot>/depth-capture/models/`）。
 */
export function startDepthModelDownload(appRoot = process.cwd(), rawModelId = 'large') {
  const modelId = normalizeDepthModelId(rawModelId)
  const spec = DEPTH_MODEL_SPECS[modelId]
  const ort = resolveOrtRuntime(appRoot)
  const existing = locateModelFile(appRoot, ort.runtimeDir, modelId)
  if (existing.ready) {
    return getDepthModelsStatus(appRoot).models[modelId]
  }

  const cur = downloadStates.get(modelId)
  if (cur?.downloading) {
    return getDepthModelsStatus(appRoot).models[modelId]
  }

  const state = {
    downloading: true,
    progress: 0,
    downloadedBytes: 0,
    totalBytes: spec.approxBytes,
    error: null,
  }
  downloadStates.set(modelId, state)

  void (async () => {
    const dir = ensureMediaDir(appRoot, 'depth-capture', 'models')
    const dest = path.join(dir, spec.filename)
    const part = `${dest}.part`
    const endpoint = String(process.env.HF_ENDPOINT || 'https://huggingface.co').trim().replace(/\/+$/, '')
    const url = `${endpoint}/${spec.repo}/resolve/main/onnx/model.onnx`
    const proxy = String(resolveSystemHttpsProxy() || '').trim()
    const dispatcher = proxy ? new ProxyAgent({ uri: proxy, headersTimeout: 120_000, bodyTimeout: 0 }) : downloadDirectAgent

    let fd = null
    try {
      const res = await undiciFetch(url, { redirect: 'follow', dispatcher })
      if (!res.ok || !res.body) {
        throw new Error(`下载失败（HTTP ${res.status}）`)
      }
      const cl = Number(res.headers.get('content-length') || 0)
      if (cl > 0) state.totalBytes = cl

      fd = fs.openSync(part, 'w')
      const reader = res.body.getReader()
      let written = 0
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        fs.writeSync(fd, Buffer.from(value))
        written += value.length
        state.downloadedBytes = written
        if (state.totalBytes > 0) {
          state.progress = Math.min(99, Math.round((written / state.totalBytes) * 100))
        }
      }
      fs.closeSync(fd)
      fd = null

      if (written < spec.minBytes) {
        throw new Error(`下载文件不完整（仅 ${written} 字节）`)
      }
      fs.renameSync(part, dest)
      state.downloading = false
      state.progress = 100
      state.downloadedBytes = written
      state.totalBytes = written
      state.error = null
    } catch (err) {
      if (fd !== null) {
        try {
          fs.closeSync(fd)
        } catch {
          /* ignore */
        }
      }
      try {
        fs.rmSync(part, { force: true })
      } catch {
        /* ignore */
      }
      state.downloading = false
      state.error = err instanceof Error ? err.message : String(err)
    }
  })()

  return getDepthModelsStatus(appRoot).models[modelId]
}

async function getOrCreateSession(ortPkg, modelPath) {
  const cached = sessionCache.get(modelPath)
  if (cached) return cached

  const req = createRequire(ortPkg)
  const ort = req('onnxruntime-node')

  const preferredProviders =
    process.platform === 'darwin'
      ? [['coreml', 'cpu'], ['cpu']]
      : process.platform === 'win32'
        ? [['dml', 'cpu'], ['cpu']]
        : [['cpu']]

  let session = null
  let chosenProvider = 'cpu'
  let lastErr = null

  for (const providers of preferredProviders) {
    try {
      session = await ort.InferenceSession.create(modelPath, {
        executionProviders: providers,
        graphOptimizationLevel: 'all',
      })
      chosenProvider = providers[0]
      break
    } catch (err) {
      lastErr = err
    }
  }

  if (!session) {
    throw new Error(`加载 ONNX 深度模型失败：${lastErr instanceof Error ? lastErr.message : String(lastErr)}`)
  }

  const entry = {
    ort,
    session,
    provider: chosenProvider,
    inputName: session.inputNames[0] || 'pixel_values',
    outputName: session.outputNames[0] || 'predicted_depth',
  }
  sessionCache.set(modelPath, entry)
  return entry
}

async function probeVideoMeta(ffprobeBin, inputPath) {
  const raw = await runCmd(ffprobeBin, [
    '-v',
    'error',
    '-select_streams',
    'v:0',
    '-show_entries',
    'stream=width,height,r_frame_rate,avg_frame_rate,nb_frames,duration',
    '-show_entries',
    'format=duration',
    '-of',
    'json',
    inputPath,
  ])
  const parsed = JSON.parse(raw || '{}')
  const stream = Array.isArray(parsed.streams) ? parsed.streams[0] || {} : {}
  const width = Math.max(2, Number(stream.width) || 640)
  const height = Math.max(2, Number(stream.height) || 360)

  const parseRate = (r) => {
    if (!r || typeof r !== 'string') return 0
    const parts = r.split('/')
    if (parts.length === 2) {
      const a = Number(parts[0])
      const b = Number(parts[1])
      return b > 0 && Number.isFinite(a / b) ? a / b : 0
    }
    const n = Number(r)
    return Number.isFinite(n) ? n : 0
  }

  const fps = parseRate(stream.avg_frame_rate) || parseRate(stream.r_frame_rate) || 24
  const durationSec = Number(stream.duration) || Number(parsed?.format?.duration) || 0
  const nbFrames = Number(stream.nb_frames) || (durationSec > 0 ? Math.round(durationSec * fps) : 0)

  return { width, height, fps, durationSec, nbFrames }
}

function computeEvenOutputSize(srcW, srcH, maxRes) {
  const limit = Math.max(128, Number(maxRes) || 1280)
  const longer = Math.max(srcW, srcH)
  const scale = longer > limit ? limit / longer : 1
  const even = (n) => Math.max(2, Math.round(n / 2) * 2)
  return {
    outW: even(srcW * scale),
    outH: even(srcH * scale),
  }
}

function writeBufferWithBackpressure(stream, buf) {
  return new Promise((resolve, reject) => {
    if (stream.destroyed || stream.writableEnded) {
      reject(new Error('ffmpeg 编码管道已关闭'))
      return
    }
    const ok = stream.write(buf, (err) => {
      if (err) reject(err)
    })
    if (ok) {
      resolve()
    } else {
      const onDrain = () => {
        cleanup()
        resolve()
      }
      const onErr = (err) => {
        cleanup()
        reject(err)
      }
      const cleanup = () => {
        stream.off('drain', onDrain)
        stream.off('error', onErr)
      }
      stream.once('drain', onDrain)
      stream.once('error', onErr)
    }
  })
}

/**
 * 使用随包内置/已下载的 ONNX 模型对视频执行本地离线深度捕捉，输出 H.264 MP4。
 */
export async function inferVideoDepthLocal({
  appRoot = process.cwd(),
  inputPath,
  outputPath,
  model = DEFAULT_DEPTH_MODEL_ID,
  maxLen = 0,
  targetFps = -1,
  maxRes = 1280,
  grayscale = false,
  onProgress,
  signal,
}) {
  const ortInfo = resolveOrtRuntime(appRoot)
  if (!ortInfo.ready) {
    throw new Error(`未检测到随包深度推理运行时（已探测：${ortInfo.tried.join(', ')}）`)
  }
  const modelId = normalizeDepthModelId(model)
  const loc = locateModelFile(appRoot, ortInfo.runtimeDir, modelId)
  if (!loc.ready || !loc.path) {
    throw new Error(
      modelId === 'large'
        ? 'Depth Anything V2 Large 模型尚未下载，请先在参数设置中点击下载 Large 模型，或切换为 V2 Small（内置极速）'
        : 'Depth Anything V2 Small 内置模型缺失，请重新安装或拉取随包运行时',
    )
  }

  const ffmpegBin = assertFfmpeg()
  const ffprobeBin = assertFfprobe()

  const meta = await probeVideoMeta(ffprobeBin, inputPath)
  const effectiveFps = targetFps > 0 ? Math.min(60, targetFps) : Math.max(1, Math.min(60, meta.fps))
  const { outW, outH } = computeEvenOutputSize(meta.width, meta.height, maxRes)
  const estimatedTotal =
    maxLen > 0
      ? Math.min(maxLen, meta.nbFrames > 0 ? meta.nbFrames : maxLen)
      : meta.durationSec > 0
        ? Math.max(1, Math.round(meta.durationSec * effectiveFps))
        : Math.max(1, meta.nbFrames)

  const { ort, session, provider, inputName, outputName } = await getOrCreateSession(ortInfo.ortPkg, loc.path)

  fs.mkdirSync(path.dirname(outputPath), { recursive: true })
  const partOutput = `${outputPath}.part.mp4`

  // 1) 解码进程：输出 518x518 rgb24 原始帧
  const decArgs = ['-v', 'error', '-i', inputPath]
  const vfParts = []
  if (targetFps > 0) vfParts.push(`fps=${effectiveFps}`)
  vfParts.push(`scale=${MODEL_INPUT_SIZE}:${MODEL_INPUT_SIZE}:flags=bicubic`)
  decArgs.push('-vf', vfParts.join(','))
  if (maxLen > 0) decArgs.push('-frames:v', String(Math.round(maxLen)))
  decArgs.push('-f', 'rawvideo', '-pix_fmt', 'rgb24', 'pipe:1')

  // 2) 编码进程：接收 518x518 rgb24 深度帧，还原到目标尺寸并编码 H.264 MP4
  const encArgs = [
    '-y',
    '-v',
    'error',
    '-f',
    'rawvideo',
    '-pix_fmt',
    'rgb24',
    '-s',
    `${MODEL_INPUT_SIZE}x${MODEL_INPUT_SIZE}`,
    '-r',
    String(effectiveFps),
    '-i',
    'pipe:0',
    '-vf',
    `scale=${outW}:${outH}:flags=bilinear`,
    '-c:v',
    'libx264',
    '-preset',
    'veryfast',
    '-crf',
    '20',
    '-pix_fmt',
    'yuv420p',
    '-movflags',
    '+faststart',
    partOutput,
  ]

  const decProc = spawn(ffmpegBin, decArgs, { stdio: ['ignore', 'pipe', 'pipe'] })
  const encProc = spawn(ffmpegBin, encArgs, { stdio: ['pipe', 'ignore', 'pipe'] })

  let decStderr = ''
  let encStderr = ''
  decProc.stderr.on('data', (c) => {
    decStderr += c.toString()
  })
  encProc.stderr.on('data', (c) => {
    encStderr += c.toString()
  })

  const killBoth = () => {
    try {
      decProc.kill('SIGKILL')
    } catch {
      /* ignore */
    }
    try {
      encProc.kill('SIGKILL')
    } catch {
      /* ignore */
    }
  }

  const onAbort = () => killBoth()
  if (signal) {
    if (signal.aborted) {
      killBoth()
      throw new Error('深度捕捉任务已取消')
    }
    signal.addEventListener('abort', onAbort, { once: true })
  }

  const decExit = new Promise((resolve) => decProc.once('close', (code) => resolve(code)))
  const encExit = new Promise((resolve) => encProc.once('close', (code) => resolve(code)))

  const pixels = MODEL_INPUT_SIZE * MODEL_INPUT_SIZE
  const frameBytes = pixels * 3
  const inputFloat = new Float32Array(3 * pixels)
  const outRgb = Buffer.allocUnsafe(frameBytes)

  let smoothMin = NaN
  let smoothMax = NaN
  let frameCount = 0

  try {
    let pending = Buffer.alloc(0)

    for await (const chunk of decProc.stdout) {
      if (signal?.aborted) throw new Error('深度捕捉任务已取消')
      pending = pending.length === 0 ? chunk : Buffer.concat([pending, chunk])

      while (pending.length >= frameBytes) {
        const frameBuf = pending.subarray(0, frameBytes)
        pending = pending.subarray(frameBytes)

        for (let i = 0; i < pixels; i++) {
          const base = i * 3
          inputFloat[i] = (frameBuf[base] / 255 - IMAGENET_MEAN[0]) / IMAGENET_STD[0]
          inputFloat[pixels + i] = (frameBuf[base + 1] / 255 - IMAGENET_MEAN[1]) / IMAGENET_STD[1]
          inputFloat[2 * pixels + i] = (frameBuf[base + 2] / 255 - IMAGENET_MEAN[2]) / IMAGENET_STD[2]
        }

        const tensor = new ort.Tensor('float32', inputFloat, [1, 3, MODEL_INPUT_SIZE, MODEL_INPUT_SIZE])
        const results = await session.run({ [inputName]: tensor })
        const depthTensor = results[outputName] || Object.values(results)[0]
        const depthData = depthTensor.data

        let minVal = Infinity
        let maxVal = -Infinity
        for (let i = 0; i < depthData.length; i++) {
          const v = depthData[i]
          if (v < minVal) minVal = v
          if (v > maxVal) maxVal = v
        }

        if (!Number.isFinite(smoothMin)) {
          smoothMin = minVal
          smoothMax = maxVal
        } else {
          smoothMin = smoothMin * 0.75 + minVal * 0.25
          smoothMax = smoothMax * 0.75 + maxVal * 0.25
        }
        const range = smoothMax - smoothMin || 1e-6

        if (grayscale) {
          for (let i = 0; i < pixels; i++) {
            const g = Math.max(0, Math.min(255, Math.round(((depthData[i] - smoothMin) / range) * 255)))
            const base = i * 3
            outRgb[base] = g
            outRgb[base + 1] = g
            outRgb[base + 2] = g
          }
        } else {
          for (let i = 0; i < pixels; i++) {
            const idx = Math.max(0, Math.min(255, Math.round(((depthData[i] - smoothMin) / range) * 255))) * 3
            const base = i * 3
            outRgb[base] = INFERNO_LUT[idx]
            outRgb[base + 1] = INFERNO_LUT[idx + 1]
            outRgb[base + 2] = INFERNO_LUT[idx + 2]
          }
        }

        await writeBufferWithBackpressure(encProc.stdin, outRgb)
        frameCount++
        if (onProgress && (frameCount === 1 || frameCount % 2 === 0)) {
          onProgress(frameCount, Math.max(frameCount, estimatedTotal))
        }
      }
    }

    encProc.stdin.end()
    const [decCode, encCode] = await Promise.all([decExit, encExit])

    if (decCode !== 0) {
      throw new Error(`ffmpeg 解码失败（exit=${decCode}）：${decStderr.trim().slice(0, 300)}`)
    }
    if (encCode !== 0) {
      throw new Error(`ffmpeg 编码失败（exit=${encCode}）：${encStderr.trim().slice(0, 300)}`)
    }
    if (frameCount === 0) {
      throw new Error('输入视频未能解码出任何视频帧')
    }
    if (!isFile(partOutput) || fs.statSync(partOutput).size === 0) {
      throw new Error('深度视频输出文件为空')
    }

    fs.renameSync(partOutput, outputPath)
    return {
      outputPath,
      modelId,
      frameCount,
      width: outW,
      height: outH,
      fps: effectiveFps,
      provider,
      bytes: fs.statSync(outputPath).size,
    }
  } catch (err) {
    killBoth()
    try {
      fs.rmSync(partOutput, { force: true })
    } catch {
      /* ignore */
    }
    throw err
  } finally {
    if (signal) signal.removeEventListener('abort', onAbort)
  }
}
