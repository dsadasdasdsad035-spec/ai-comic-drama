/**
 * 本地离线 DWPose 骨骼姿态提取推理模块（Node + onnxruntime-node + YOLOX-L + dw-ll_ucoco_384）
 *
 * 特点：
 * - 零 Python 依赖、0 积分，直接复用 depth-runtime 的 onnxruntime-node 与 ffmpeg/ffprobe；
 * - 两阶段推理：
 *   1) yolox_l.onnx（640×640）：人体目标框检测 + NMS
 *   2) dw-ll_ucoco_384.onnx（288×384）：COCO-WholeBody 133 关键点 SimCC 估计（身体+脚+面部68+双手21×2）
 * - 模型权重按需自动下载至本地缓存目录 `<mediaRoot>/dwpose/models/`（已 gitignore）；
 * - 纯 JS 高速光栅化标准黑底彩色 OpenPose/DWPose 骨架，支持独立开关身体/手部/面部层；
 * - 通过 ffmpeg 管道流式输出 H.264 (+faststart) MP4。
 */
import fs from 'node:fs'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { createRequire } from 'node:module'
import { Agent, ProxyAgent, fetch as undiciFetch } from 'undici'
import { resolveSystemHttpsProxy } from './apimart-network.mjs'
import { assertFfmpeg, assertFfprobe, run as runCmd } from './ffmpeg-host.mjs'
import { ensureMediaDir, mediaPath } from './paths.mjs'
import { resolveOrtRuntime } from './depth-local-onnx.mjs'

export const DWPOSE_MODEL_SPECS = {
  det: {
    id: 'det',
    label: 'YOLOX-L 人体检测',
    repo: 'yzd-v/DWPose',
    remotePath: 'yolox_l.onnx',
    filename: 'yolox_l.onnx',
    minBytes: 180_000_000,
    approxBytes: 217_000_000,
  },
  pose: {
    id: 'pose',
    label: 'DWPose 133点骨骼',
    repo: 'yzd-v/DWPose',
    remotePath: 'dw-ll_ucoco_384.onnx',
    filename: 'dw-ll_ucoco_384.onnx',
    minBytes: 110_000_000,
    approxBytes: 134_000_000,
  },
}

const DET_INPUT_SIZE = 640
const POSE_INPUT_W = 288
const POSE_INPUT_H = 384
const SIMCC_SPLIT_RATIO = 2.0
// RTMPose / DWPose 标准 BGR 归一化参数（原始 RGB mean=[123.675,116.28,103.53], std=[58.395,57.12,57.375]）
const POSE_MEAN_BGR = [103.53, 116.28, 123.675]
const POSE_STD_BGR = [57.375, 57.12, 58.395]

// OpenPose COCO-18 肢体连接表（0-indexed）
const BODY_LIMBS = [
  [1, 2], [1, 5], [2, 3], [3, 4], [5, 6], [6, 7],
  [1, 8], [8, 9], [9, 10], [1, 11], [11, 12], [12, 13],
  [1, 0], [0, 14], [14, 16], [0, 15], [15, 17],
]

// 标准 OpenPose 18 色调色板（RGB）
const BODY_COLORS = [
  [255, 0, 0], [255, 85, 0], [255, 170, 0], [255, 255, 0],
  [170, 255, 0], [85, 255, 0], [0, 255, 0], [0, 255, 85],
  [0, 255, 170], [0, 255, 255], [0, 170, 255], [0, 85, 255],
  [0, 0, 255], [85, 0, 255], [170, 0, 255], [255, 0, 255],
  [255, 0, 170], [255, 0, 85],
]

// 手部 21 点指骨连接表
const HAND_EDGES = [
  [0, 1], [1, 2], [2, 3], [3, 4],
  [0, 5], [5, 6], [6, 7], [7, 8],
  [0, 9], [9, 10], [10, 11], [11, 12],
  [0, 13], [13, 14], [14, 15], [15, 16],
  [0, 17], [17, 18], [18, 19], [19, 20],
]

/** @type {Map<string, { ort: any, session: any, provider: string, inputName: string, outputNames: string[] }>} */
const sessionCache = new Map()

/** @type {{ downloading: boolean, progress: number, downloadedBytes: number, totalBytes: number, currentModel: string | null, error: string | null }} */
const bundleDownloadState = {
  downloading: false,
  progress: 0,
  downloadedBytes: 0,
  totalBytes: DWPOSE_MODEL_SPECS.det.approxBytes + DWPOSE_MODEL_SPECS.pose.approxBytes,
  currentModel: null,
  error: null,
}

/** @type {Promise<void> | null} */
let activeDownloadPromise = null

const downloadDirectAgent = new Agent({
  connect: { autoSelectFamily: true, timeout: 45_000 },
  headersTimeout: 120_000,
  bodyTimeout: 0,
})

function isFile(p) {
  try {
    return Boolean(p) && fs.existsSync(p) && fs.statSync(p).isFile()
  } catch {
    return false
  }
}

export function dwposeModelsDir(appRoot = process.cwd()) {
  return mediaPath(appRoot, 'dwpose', 'models')
}

function locateDwposeModelFile(appRoot, runtimeDir, modelKey) {
  const spec = DWPOSE_MODEL_SPECS[modelKey]
  if (!spec) return { ready: false, path: null, sizeBytes: 0, source: null }

  const bundledPath = runtimeDir ? path.join(runtimeDir, 'models', spec.filename) : ''
  if (bundledPath && isFile(bundledPath)) {
    const size = fs.statSync(bundledPath).size
    if (size >= spec.minBytes) {
      return { ready: true, path: bundledPath, sizeBytes: size, source: 'bundled' }
    }
  }

  const userPath = path.join(dwposeModelsDir(appRoot), spec.filename)
  if (isFile(userPath)) {
    const size = fs.statSync(userPath).size
    if (size >= spec.minBytes) {
      return { ready: true, path: userPath, sizeBytes: size, source: 'downloaded' }
    }
  }

  return { ready: false, path: null, sizeBytes: 0, source: null }
}

/**
 * 返回 DWPose 双模型（yolox_l + dw-ll_ucoco_384）就绪状态与下载进度。
 */
export function getDwposeModelsStatus(appRoot = process.cwd()) {
  const ort = resolveOrtRuntime(appRoot)
  const detLoc = locateDwposeModelFile(appRoot, ort.runtimeDir, 'det')
  const poseLoc = locateDwposeModelFile(appRoot, ort.runtimeDir, 'pose')
  const ready = ort.ready && detLoc.ready && poseLoc.ready

  const models = {
    det: {
      id: 'det',
      label: DWPOSE_MODEL_SPECS.det.label,
      filename: DWPOSE_MODEL_SPECS.det.filename,
      ready: detLoc.ready,
      sizeBytes: detLoc.sizeBytes || DWPOSE_MODEL_SPECS.det.approxBytes,
      source: detLoc.source,
    },
    pose: {
      id: 'pose',
      label: DWPOSE_MODEL_SPECS.pose.label,
      filename: DWPOSE_MODEL_SPECS.pose.filename,
      ready: poseLoc.ready,
      sizeBytes: poseLoc.sizeBytes || DWPOSE_MODEL_SPECS.pose.approxBytes,
      source: poseLoc.source,
    },
  }

  return {
    ortReady: ort.ready,
    runtimeDir: ort.runtimeDir,
    modelsDir: dwposeModelsDir(appRoot),
    ready,
    downloading: bundleDownloadState.downloading,
    progress: ready ? 100 : bundleDownloadState.progress,
    downloadedBytes: ready
      ? (detLoc.sizeBytes + poseLoc.sizeBytes)
      : bundleDownloadState.downloadedBytes,
    totalBytes: ready
      ? (detLoc.sizeBytes + poseLoc.sizeBytes)
      : bundleDownloadState.totalBytes,
    currentModel: ready ? null : bundleDownloadState.currentModel,
    error: ready ? null : bundleDownloadState.error,
    models,
  }
}

async function downloadSingleModel(appRoot, spec, onBytes) {
  const dir = ensureMediaDir(appRoot, 'dwpose', 'models')
  const dest = path.join(dir, spec.filename)
  const part = `${dest}.part`
  const explicitEndpoint = String(process.env.HF_ENDPOINT || '').trim().replace(/\/+$/, '')
  const endpoints = explicitEndpoint
    ? [explicitEndpoint]
    : ['https://hf-mirror.com', 'https://huggingface.co']
  const proxy = String(resolveSystemHttpsProxy() || '').trim()

  let lastErr = null
  for (const endpoint of endpoints) {
    const url = `${endpoint}/${spec.repo}/resolve/main/${spec.remotePath}`
    const useProxy = Boolean(proxy && !endpoint.includes('hf-mirror.com'))
    const dispatcher = useProxy
      ? new ProxyAgent({ uri: proxy, headersTimeout: 120_000, bodyTimeout: 0 })
      : downloadDirectAgent

    let fd = null
    try {
      const res = await undiciFetch(url, { redirect: 'follow', dispatcher })
      if (!res.ok || !res.body) {
        throw new Error(`下载 ${spec.filename} 失败（HTTP ${res.status}）`)
      }
      const contentLength = Number(res.headers.get('content-length') || 0) || spec.approxBytes
      fd = fs.openSync(part, 'w')
      const reader = res.body.getReader()
      let written = 0
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        fs.writeSync(fd, Buffer.from(value))
        written += value.length
        if (onBytes) onBytes(written, contentLength)
      }
      fs.closeSync(fd)
      fd = null

      if (written < spec.minBytes) {
        throw new Error(`下载 ${spec.filename} 不完整（仅 ${written} 字节）`)
      }
      fs.renameSync(part, dest)
      return written
    } catch (err) {
      lastErr = err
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
    }
  }
  throw lastErr || new Error(`下载 ${spec.filename} 失败`)
}

/**
 * 启动按需下载 DWPose 所需权重（yolox_l.onnx + dw-ll_ucoco_384.onnx）。
 */
export function startDwposeModelDownload(appRoot = process.cwd()) {
  const status = getDwposeModelsStatus(appRoot)
  if (status.ready || bundleDownloadState.downloading) {
    return status
  }

  bundleDownloadState.downloading = true
  bundleDownloadState.progress = 0
  bundleDownloadState.downloadedBytes = 0
  bundleDownloadState.totalBytes =
    DWPOSE_MODEL_SPECS.det.approxBytes + DWPOSE_MODEL_SPECS.pose.approxBytes
  bundleDownloadState.currentModel = null
  bundleDownloadState.error = null

  activeDownloadPromise = (async () => {
    try {
      const ort = resolveOrtRuntime(appRoot)
      const keys = ['det', 'pose']
      const totals = {
        det: DWPOSE_MODEL_SPECS.det.approxBytes,
        pose: DWPOSE_MODEL_SPECS.pose.approxBytes,
      }
      const doneBytes = { det: 0, pose: 0 }

      for (const key of keys) {
        const loc = locateDwposeModelFile(appRoot, ort.runtimeDir, key)
        if (loc.ready) {
          totals[key] = loc.sizeBytes
          doneBytes[key] = loc.sizeBytes
        }
      }

      const updateAgg = () => {
        const total = totals.det + totals.pose
        const downloaded = doneBytes.det + doneBytes.pose
        bundleDownloadState.totalBytes = total
        bundleDownloadState.downloadedBytes = downloaded
        bundleDownloadState.progress =
          total > 0 ? Math.min(99, Math.round((downloaded / total) * 100)) : 0
      }

      updateAgg()

      for (const key of keys) {
        const loc = locateDwposeModelFile(appRoot, ort.runtimeDir, key)
        if (loc.ready) continue
        const spec = DWPOSE_MODEL_SPECS[key]
        bundleDownloadState.currentModel = spec.label
        const written = await downloadSingleModel(appRoot, spec, (w, cl) => {
          doneBytes[key] = w
          totals[key] = Math.max(cl, w)
          updateAgg()
        })
        doneBytes[key] = written
        totals[key] = written
        updateAgg()
      }

      bundleDownloadState.downloading = false
      bundleDownloadState.progress = 100
      bundleDownloadState.currentModel = null
      bundleDownloadState.error = null
    } catch (err) {
      bundleDownloadState.downloading = false
      bundleDownloadState.currentModel = null
      bundleDownloadState.error = err instanceof Error ? err.message : String(err)
      throw err
    } finally {
      activeDownloadPromise = null
    }
  })()

  // 防止未捕获的 rejection
  activeDownloadPromise.catch(() => {})
  return getDwposeModelsStatus(appRoot)
}

/**
 * 确保 DWPose 模型已就绪；若尚未下载则自动按需下载并等待完成。
 */
export async function ensureDwposeModels(appRoot = process.cwd(), onDownloadProgress) {
  const initial = getDwposeModelsStatus(appRoot)
  if (!initial.ortReady) {
    throw new Error('未检测到本地 onnxruntime-node 运行时（desktop/bin/depth-runtime）')
  }
  if (initial.ready) return initial

  if (!bundleDownloadState.downloading) {
    startDwposeModelDownload(appRoot)
  }

  let timer = null
  if (typeof onDownloadProgress === 'function') {
    timer = setInterval(() => {
      onDownloadProgress(getDwposeModelsStatus(appRoot))
    }, 600)
  }

  try {
    if (activeDownloadPromise) {
      await activeDownloadPromise
    }
  } finally {
    if (timer) clearInterval(timer)
  }

  const after = getDwposeModelsStatus(appRoot)
  if (!after.ready) {
    throw new Error(after.error || 'DWPose 模型下载未完成')
  }
  return after
}

async function getOrCreateSession(ortPkg, modelPath) {
  const cached = sessionCache.get(modelPath)
  if (cached) return cached

  const req = createRequire(ortPkg)
  const ort = req('onnxruntime-node')

  // YOLOX / RTMPose 在 CoreML 上偶发动态形状或算子回退，优先尝试硬件加速，失败无缝回退 CPU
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
    throw new Error(`加载 ONNX 模型失败（${path.basename(modelPath)}）：${lastErr instanceof Error ? lastErr.message : String(lastErr)}`)
  }

  const entry = {
    ort,
    session,
    provider: chosenProvider,
    inputName: session.inputNames[0],
    outputNames: [...session.outputNames],
  }
  sessionCache.set(modelPath, entry)
  return entry
}

// ---- YOLOX-L 前处理与后处理 ----

const YOLOX_GRIDS = (() => {
  const strides = [8, 16, 32]
  const total = strides.reduce((acc, s) => acc + (DET_INPUT_SIZE / s) * (DET_INPUT_SIZE / s), 0)
  const gx = new Float32Array(total)
  const gy = new Float32Array(total)
  const gs = new Float32Array(total)
  let idx = 0
  for (const stride of strides) {
    const h = DET_INPUT_SIZE / stride
    const w = DET_INPUT_SIZE / stride
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        gx[idx] = x
        gy[idx] = y
        gs[idx] = stride
        idx++
      }
    }
  }
  return { gx, gy, gs, total }
})()

/**
 * 将 RGB24 原始帧 letterbox 缩放到 640×640 BGR CHW Float32Array（0..255，pad=114）
 */
function preprocessYolox(rgbBuf, srcW, srcH, outFloat) {
  const ratio = Math.min(DET_INPUT_SIZE / srcH, DET_INPUT_SIZE / srcW)
  const resizedW = Math.max(1, Math.round(srcW * ratio))
  const resizedH = Math.max(1, Math.round(srcH * ratio))
  const planeSize = DET_INPUT_SIZE * DET_INPUT_SIZE

  outFloat.fill(114.0)

  const scaleX = srcW / resizedW
  const scaleY = srcH / resizedH

  for (let y = 0; y < resizedH; y++) {
    const sy = Math.min(srcH - 1, Math.floor(y * scaleY))
    const srcRowOffset = sy * srcW
    const dstRowOffset = y * DET_INPUT_SIZE
    for (let x = 0; x < resizedW; x++) {
      const sx = Math.min(srcW - 1, Math.floor(x * scaleX))
      const sIdx = (srcRowOffset + sx) * 3
      const dIdx = dstRowOffset + x
      // YOLOX 期望 BGR 顺序，数值范围 0..255
      outFloat[dIdx] = rgbBuf[sIdx + 2]
      outFloat[planeSize + dIdx] = rgbBuf[sIdx + 1]
      outFloat[2 * planeSize + dIdx] = rgbBuf[sIdx]
    }
  }

  return ratio
}

function iouBox(a, b) {
  const x1 = Math.max(a.x1, b.x1)
  const y1 = Math.max(a.y1, b.y1)
  const x2 = Math.min(a.x2, b.x2)
  const y2 = Math.min(a.y2, b.y2)
  const inter = Math.max(0, x2 - x1) * Math.max(0, y2 - y1)
  if (inter <= 0) return 0
  const areaA = Math.max(0, a.x2 - a.x1) * Math.max(0, a.y2 - a.y1)
  const areaB = Math.max(0, b.x2 - b.x1) * Math.max(0, b.y2 - b.y1)
  return inter / (areaA + areaB - inter + 1e-6)
}

/**
 * 解析 YOLOX 输出 [1, 8400, 85]，仅保留 person (class 0)，执行 NMS
 */
function postprocessYolox(outputData, numAnchors, numCols, ratio, srcW, srcH, scoreThr = 0.3, nmsThr = 0.45) {
  const candidates = []
  const count = Math.min(numAnchors, YOLOX_GRIDS.total)
  const { gx, gy, gs } = YOLOX_GRIDS

  for (let i = 0; i < count; i++) {
    const base = i * numCols
    const objConf = outputData[base + 4]
    if (objConf < scoreThr) continue
    const personScore = outputData[base + 5] * objConf
    if (personScore < scoreThr) continue

    const stride = gs[i]
    const cx = (outputData[base] + gx[i]) * stride / ratio
    const cy = (outputData[base + 1] + gy[i]) * stride / ratio
    const w = Math.exp(outputData[base + 2]) * stride / ratio
    const h = Math.exp(outputData[base + 3]) * stride / ratio

    const x1 = Math.max(0, Math.min(srcW - 1, cx - w * 0.5))
    const y1 = Math.max(0, Math.min(srcH - 1, cy - h * 0.5))
    const x2 = Math.max(0, Math.min(srcW - 1, cx + w * 0.5))
    const y2 = Math.max(0, Math.min(srcH - 1, cy + h * 0.5))

    if (x2 - x1 >= 8 && y2 - y1 >= 8) {
      candidates.push({ x1, y1, x2, y2, score: personScore })
    }
  }

  candidates.sort((a, b) => b.score - a.score)
  const kept = []
  for (const box of candidates) {
    let suppressed = false
    for (const k of kept) {
      if (iouBox(box, k) > nmsThr) {
        suppressed = true
        break
      }
    }
    if (!suppressed) {
      kept.push(box)
      if (kept.length >= 12) break
    }
  }
  return kept
}

// ---- DWPose (dw-ll_ucoco_384) 前处理与后处理 ----

/**
 * 将人体 bbox 扩展 1.25 倍并保持 288:384 宽高比，双线性采样到 288×384 BGR 归一化张量
 */
function preprocessPoseCrop(rgbBuf, srcW, srcH, box, outFloat) {
  const cx = (box.x1 + box.x2) * 0.5
  const cy = (box.y1 + box.y2) * 0.5
  let bw = Math.max(1, (box.x2 - box.x1) * 1.25)
  let bh = Math.max(1, (box.y2 - box.y1) * 1.25)

  const aspect = POSE_INPUT_W / POSE_INPUT_H
  if (bw > bh * aspect) {
    bh = bw / aspect
  } else {
    bw = bh * aspect
  }

  const x0 = cx - bw * 0.5
  const y0 = cy - bh * 0.5
  const stepX = bw / POSE_INPUT_W
  const stepY = bh / POSE_INPUT_H
  const planeSize = POSE_INPUT_W * POSE_INPUT_H

  for (let y = 0; y < POSE_INPUT_H; y++) {
    const sy = y0 + (y + 0.5) * stepY
    const dstRow = y * POSE_INPUT_W
    const y0i = Math.floor(sy)
    const y1i = y0i + 1
    const fy = sy - y0i

    for (let x = 0; x < POSE_INPUT_W; x++) {
      const sx = x0 + (x + 0.5) * stepX
      const dIdx = dstRow + x

      if (sx < 0 || sy < 0 || sx >= srcW || sy >= srcH) {
        outFloat[dIdx] = (0 - POSE_MEAN_BGR[0]) / POSE_STD_BGR[0]
        outFloat[planeSize + dIdx] = (0 - POSE_MEAN_BGR[1]) / POSE_STD_BGR[1]
        outFloat[2 * planeSize + dIdx] = (0 - POSE_MEAN_BGR[2]) / POSE_STD_BGR[2]
        continue
      }

      const x0i = Math.floor(sx)
      const x1i = Math.min(srcW - 1, x0i + 1)
      const y1c = Math.min(srcH - 1, Math.max(0, y1i))
      const y0c = Math.min(srcH - 1, Math.max(0, y0i))
      const x0c = Math.min(srcW - 1, Math.max(0, x0i))
      const fx = sx - x0i

      const i00 = (y0c * srcW + x0c) * 3
      const i01 = (y0c * srcW + x1i) * 3
      const i10 = (y1c * srcW + x0c) * 3
      const i11 = (y1c * srcW + x1i) * 3

      const w00 = (1 - fx) * (1 - fy)
      const w01 = fx * (1 - fy)
      const w10 = (1 - fx) * fy
      const w11 = fx * fy

      const r = rgbBuf[i00] * w00 + rgbBuf[i01] * w01 + rgbBuf[i10] * w10 + rgbBuf[i11] * w11
      const g = rgbBuf[i00 + 1] * w00 + rgbBuf[i01 + 1] * w01 + rgbBuf[i10 + 1] * w10 + rgbBuf[i11 + 1] * w11
      const b = rgbBuf[i00 + 2] * w00 + rgbBuf[i01 + 2] * w01 + rgbBuf[i10 + 2] * w10 + rgbBuf[i11 + 2] * w11

      outFloat[dIdx] = (b - POSE_MEAN_BGR[0]) / POSE_STD_BGR[0]
      outFloat[planeSize + dIdx] = (g - POSE_MEAN_BGR[1]) / POSE_STD_BGR[1]
      outFloat[2 * planeSize + dIdx] = (r - POSE_MEAN_BGR[2]) / POSE_STD_BGR[2]
    }
  }

  return { x0, y0, bw, bh }
}

/**
 * 解码 SimCC 输出（simcc_x: [1, 133, 576], simcc_y: [1, 133, 768]），还原到原图坐标
 */
function decodeSimCC(simccX, simccY, numKpts, xBins, yBins, cropMeta) {
  const kpts = new Float32Array(numKpts * 3)
  const scaleX = cropMeta.bw / POSE_INPUT_W
  const scaleY = cropMeta.bh / POSE_INPUT_H

  for (let k = 0; k < numKpts; k++) {
    const xOff = k * xBins
    let maxX = -Infinity
    let argX = 0
    for (let i = 0; i < xBins; i++) {
      const v = simccX[xOff + i]
      if (v > maxX) {
        maxX = v
        argX = i
      }
    }

    const yOff = k * yBins
    let maxY = -Infinity
    let argY = 0
    for (let i = 0; i < yBins; i++) {
      const v = simccY[yOff + i]
      if (v > maxY) {
        maxY = v
        argY = i
      }
    }

    const score = Math.min(maxX, maxY)
    const px = cropMeta.x0 + (argX / SIMCC_SPLIT_RATIO) * scaleX
    const py = cropMeta.y0 + (argY / SIMCC_SPLIT_RATIO) * scaleY

    kpts[k * 3] = px
    kpts[k * 3 + 1] = py
    kpts[k * 3 + 2] = score
  }

  return kpts
}

// ---- 纯 JS 高速骨架光栅化（RGB24 黑底彩色 OpenPose/DWPose 风格） ----

function hsvToRgb(h, s, v) {
  const i = Math.floor(h * 6)
  const f = h * 6 - i
  const p = v * (1 - s)
  const q = v * (1 - f * s)
  const t = v * (1 - (1 - f) * s)
  let r = 0, g = 0, b = 0
  switch (i % 6) {
    case 0: r = v; g = t; b = p; break
    case 1: r = q; g = v; b = p; break
    case 2: r = p; g = v; b = t; break
    case 3: r = p; g = q; b = v; break
    case 4: r = t; g = p; b = v; break
    case 5: r = v; g = p; b = q; break
  }
  return [Math.round(r * 255), Math.round(g * 255), Math.round(b * 255)]
}

function drawCircle(buf, w, h, cx, cy, radius, r, g, b) {
  const r2 = radius * radius
  const xMin = Math.max(0, Math.floor(cx - radius))
  const xMax = Math.min(w - 1, Math.ceil(cx + radius))
  const yMin = Math.max(0, Math.floor(cy - radius))
  const yMax = Math.min(h - 1, Math.ceil(cy + radius))
  for (let y = yMin; y <= yMax; y++) {
    const dy = y - cy
    const dy2 = dy * dy
    const rowOff = y * w
    for (let x = xMin; x <= xMax; x++) {
      const dx = x - cx
      if (dx * dx + dy2 <= r2) {
        const idx = (rowOff + x) * 3
        buf[idx] = r
        buf[idx + 1] = g
        buf[idx + 2] = b
      }
    }
  }
}

function drawThickLine(buf, w, h, x1, y1, x2, y2, thickness, r, g, b, alpha = 1) {
  const dx = x2 - x1
  const dy = y2 - y1
  const len = Math.hypot(dx, dy)
  if (len < 0.5) {
    drawCircle(buf, w, h, x1, y1, thickness * 0.5, r, g, b)
    return
  }
  const rad = Math.max(1, thickness * 0.5)
  const rad2 = rad * rad
  const xMin = Math.max(0, Math.floor(Math.min(x1, x2) - rad))
  const xMax = Math.min(w - 1, Math.ceil(Math.max(x1, x2) + rad))
  const yMin = Math.max(0, Math.floor(Math.min(y1, y2) - rad))
  const yMax = Math.min(h - 1, Math.ceil(Math.max(y1, y2) + rad))
  const invLen2 = 1 / (len * len)

  for (let y = yMin; y <= yMax; y++) {
    const rowOff = y * w
    for (let x = xMin; x <= xMax; x++) {
      let t = ((x - x1) * dx + (y - y1) * dy) * invLen2
      if (t < 0) t = 0
      else if (t > 1) t = 1
      const px = x1 + t * dx
      const py = y1 + t * dy
      const dist2 = (x - px) * (x - px) + (y - py) * (y - py)
      if (dist2 <= rad2) {
        const idx = (rowOff + x) * 3
        if (alpha >= 0.99) {
          buf[idx] = r
          buf[idx + 1] = g
          buf[idx + 2] = b
        } else {
          buf[idx] = Math.round(buf[idx] * (1 - alpha) + r * alpha)
          buf[idx + 1] = Math.round(buf[idx + 1] * (1 - alpha) + g * alpha)
          buf[idx + 2] = Math.round(buf[idx + 2] * (1 - alpha) + b * alpha)
        }
      }
    }
  }
}

/**
 * 将单人 133 点 COCO-WholeBody 关键点绘制到黑底 RGB24 canvas 上
 */
function renderPersonPose(canvas, w, h, kpts133, { drawBody, drawHands, drawFace }) {
  const minDim = Math.min(w, h)
  const stickWidth = Math.max(2, Math.round(minDim / 180))
  const jointRadius = Math.max(2, Math.round(minDim / 170))
  const handLineW = Math.max(1.5, Math.round(minDim / 320))
  const handRadius = Math.max(1.5, Math.round(minDim / 280))
  const faceRadius = Math.max(1.2, Math.round(minDim / 360))
  const thr = 0.3

  // 1) 身体 18 点（COCO-17 -> OpenPose-18）
  if (drawBody) {
    const getK = (idx) => [kpts133[idx * 3], kpts133[idx * 3 + 1], kpts133[idx * 3 + 2]]
    const lSh = getK(5)
    const rSh = getK(6)
    const neck = [(lSh[0] + rSh[0]) * 0.5, (lSh[1] + rSh[1]) * 0.5, Math.min(lSh[2], rSh[2])]

    const body18 = [
      getK(0), // 0 Nose
      neck, // 1 Neck
      rSh, // 2 RShoulder
      getK(8), // 3 RElbow
      getK(10), // 4 RWrist
      lSh, // 5 LShoulder
      getK(7), // 6 LElbow
      getK(9), // 7 LWrist
      getK(12), // 8 RHip
      getK(14), // 9 RKnee
      getK(16), // 10 RAnkle
      getK(11), // 11 LHip
      getK(13), // 12 LKnee
      getK(15), // 13 LAnkle
      getK(2), // 14 REye
      getK(1), // 15 LEye
      getK(4), // 16 REar
      getK(3), // 17 LEar
    ]

    for (let i = 0; i < BODY_LIMBS.length; i++) {
      const [a, b] = BODY_LIMBS[i]
      const pa = body18[a]
      const pb = body18[b]
      if (pa[2] > thr && pb[2] > thr) {
        const [r, g, bCol] = BODY_COLORS[i % BODY_COLORS.length]
        drawThickLine(canvas, w, h, pa[0], pa[1], pb[0], pb[1], stickWidth * 1.4, r, g, bCol, 0.78)
      }
    }

    for (let i = 0; i < body18.length; i++) {
      const p = body18[i]
      if (p[2] > thr) {
        const [r, g, bCol] = BODY_COLORS[i % BODY_COLORS.length]
        drawCircle(canvas, w, h, p[0], p[1], jointRadius, r, g, bCol)
      }
    }
  }

  // 2) 双手 21×2 点（左手 91..111，右手 112..132）
  if (drawHands) {
    for (const startIdx of [91, 112]) {
      for (let e = 0; e < HAND_EDGES.length; e++) {
        const [a, b] = HAND_EDGES[e]
        const ia = (startIdx + a) * 3
        const ib = (startIdx + b) * 3
        if (kpts133[ia + 2] > thr && kpts133[ib + 2] > thr) {
          const [r, g, bCol] = hsvToRgb(e / HAND_EDGES.length, 1, 1)
          drawThickLine(
            canvas,
            w,
            h,
            kpts133[ia],
            kpts133[ia + 1],
            kpts133[ib],
            kpts133[ib + 1],
            handLineW,
            r,
            g,
            bCol,
            0.9,
          )
        }
      }
      for (let i = 0; i < 21; i++) {
        const idx = (startIdx + i) * 3
        if (kpts133[idx + 2] > thr) {
          drawCircle(canvas, w, h, kpts133[idx], kpts133[idx + 1], handRadius, 0, 0, 255)
        }
      }
    }
  }

  // 3) 面部 68 点（23..90）
  if (drawFace) {
    for (let i = 0; i < 68; i++) {
      const idx = (23 + i) * 3
      if (kpts133[idx + 2] > thr) {
        drawCircle(canvas, w, h, kpts133[idx], kpts133[idx + 1], faceRadius, 255, 255, 255)
      }
    }
  }
}

// ---- 视频元信息与管道辅助 ----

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
 * 使用本地离线 DWPose ONNX 引擎提取视频骨骼姿态，输出标准黑底彩色 H.264 MP4。
 */
export async function inferVideoDwposeLocal({
  appRoot = process.cwd(),
  inputPath,
  outputPath,
  maxLen = 0,
  targetFps = -1,
  maxRes = 1280,
  drawBody = true,
  drawHands = true,
  drawFace = true,
  onProgress,
  onDownloadProgress,
  signal,
}) {
  const ortInfo = resolveOrtRuntime(appRoot)
  if (!ortInfo.ready) {
    throw new Error(`未检测到随包 ONNX 运行时（已探测：${ortInfo.tried.join(', ')}）`)
  }

  // 若本地权重尚未下载，按需自动下载
  await ensureDwposeModels(appRoot, onDownloadProgress)
  if (signal?.aborted) throw new Error('骨骼提取任务已取消')

  const detLoc = locateDwposeModelFile(appRoot, ortInfo.runtimeDir, 'det')
  const poseLoc = locateDwposeModelFile(appRoot, ortInfo.runtimeDir, 'pose')
  if (!detLoc.ready || !poseLoc.ready) {
    throw new Error('DWPose 模型权重缺失，请重新下载')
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

  const detEntry = await getOrCreateSession(ortInfo.ortPkg, detLoc.path)
  const poseEntry = await getOrCreateSession(ortInfo.ortPkg, poseLoc.path)

  fs.mkdirSync(path.dirname(outputPath), { recursive: true })
  const partOutput = `${outputPath}.part.mp4`

  // 1) 解码进程：按目标尺寸输出 rgb24 原始帧
  const decArgs = ['-v', 'error', '-i', inputPath]
  const vfParts = []
  if (targetFps > 0) vfParts.push(`fps=${effectiveFps}`)
  vfParts.push(`scale=${outW}:${outH}:flags=bilinear`)
  decArgs.push('-vf', vfParts.join(','))
  if (maxLen > 0) decArgs.push('-frames:v', String(Math.round(maxLen)))
  decArgs.push('-f', 'rawvideo', '-pix_fmt', 'rgb24', 'pipe:1')

  // 2) 编码进程：接收黑底彩色骨骼帧并编码为 H.264 (+faststart) MP4
  const encArgs = [
    '-y',
    '-v',
    'error',
    '-f',
    'rawvideo',
    '-pix_fmt',
    'rgb24',
    '-s',
    `${outW}x${outH}`,
    '-r',
    String(effectiveFps),
    '-i',
    'pipe:0',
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
      throw new Error('骨骼提取任务已取消')
    }
    signal.addEventListener('abort', onAbort, { once: true })
  }

  const decExit = new Promise((resolve) => decProc.once('close', (code) => resolve(code)))
  const encExit = new Promise((resolve) => encProc.once('close', (code) => resolve(code)))

  const frameBytes = outW * outH * 3
  const detInputBuf = new Float32Array(3 * DET_INPUT_SIZE * DET_INPUT_SIZE)
  const poseInputBuf = new Float32Array(3 * POSE_INPUT_W * POSE_INPUT_H)
  const outRgb = Buffer.alloc(frameBytes)

  let frameCount = 0
  let totalPersons = 0

  try {
    let pending = Buffer.alloc(0)

    for await (const chunk of decProc.stdout) {
      if (signal?.aborted) throw new Error('骨骼提取任务已取消')
      pending = pending.length === 0 ? chunk : Buffer.concat([pending, chunk])

      while (pending.length >= frameBytes) {
        const frameBuf = pending.subarray(0, frameBytes)
        pending = pending.subarray(frameBytes)

        // 清空为纯黑底
        outRgb.fill(0)

        // 阶段 1：YOLOX-L 人体检测
        const detRatio = preprocessYolox(frameBuf, outW, outH, detInputBuf)
        const detTensor = new detEntry.ort.Tensor('float32', detInputBuf, [1, 3, DET_INPUT_SIZE, DET_INPUT_SIZE])
        const detResults = await detEntry.session.run({ [detEntry.inputName]: detTensor })
        const detOut = detResults[detEntry.outputNames[0]] || Object.values(detResults)[0]
        const detDims = detOut.dims || [1, 8400, 85]
        const numAnchors = detDims[detDims.length - 2] || 8400
        const numCols = detDims[detDims.length - 1] || 85

        const boxes = postprocessYolox(detOut.data, numAnchors, numCols, detRatio, outW, outH)
        totalPersons += boxes.length

        // 阶段 2：对每个检测到的人体框执行 DWPose 133 点推理
        for (const box of boxes) {
          if (signal?.aborted) throw new Error('骨骼提取任务已取消')
          const cropMeta = preprocessPoseCrop(frameBuf, outW, outH, box, poseInputBuf)
          const poseTensor = new poseEntry.ort.Tensor('float32', poseInputBuf, [1, 3, POSE_INPUT_H, POSE_INPUT_W])
          const poseResults = await poseEntry.session.run({ [poseEntry.inputName]: poseTensor })

          const simccXTensor = poseResults.simcc_x || poseResults[poseEntry.outputNames[0]]
          const simccYTensor = poseResults.simcc_y || poseResults[poseEntry.outputNames[1]]
          const xDims = simccXTensor.dims || [1, 133, 576]
          const yDims = simccYTensor.dims || [1, 133, 768]
          const numKpts = xDims[1] || 133
          const xBins = xDims[2] || 576
          const yBins = yDims[2] || 768

          const kpts = decodeSimCC(simccXTensor.data, simccYTensor.data, numKpts, xBins, yBins, cropMeta)
          renderPersonPose(outRgb, outW, outH, kpts, { drawBody, drawHands, drawFace })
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
      throw new Error('骨骼视频输出文件为空')
    }

    fs.renameSync(partOutput, outputPath)
    return {
      outputPath,
      frameCount,
      totalPersons,
      width: outW,
      height: outH,
      fps: effectiveFps,
      provider: `${detEntry.provider}/${poseEntry.provider}`,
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
