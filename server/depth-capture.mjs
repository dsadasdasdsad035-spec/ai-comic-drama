/**
 * 素材深度捕捉模块（Gradio Video Depth Anything / Depth Anything V2）：
 * - 纯 Node.js 实现，零 Python 依赖；
 * - 严格对齐真实 Gradio 5.x `/gradio_api/info` 中 `/infer_video_depth` 的入参顺序与结构：
 *   [VideoData({ video: FileData, subtitles: null }), max_len, target_fps, max_res, grayscale]
 *   返回：[Preprocessed video (VideoData), Generated Depth Video (VideoData)]
 * - 作业记录内存缓存 + 原子落盘 `<mediaRoot>/depth-capture/jobs.json`，重启不丢失历史；
 * - 输入视频与输出深度视频均持久化至本地可访问媒体目录（`/project-assets/<projectId>/...` 或 `/generated/depth/...`），
 *   由服务端 `serveFile` 提供 HTTP Range 分片播放。
 */
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { Agent, ProxyAgent, fetch as undiciFetch } from 'undici'
import { resolveSystemHttpsProxy } from './apimart-network.mjs'
import { ensureMediaDir, mediaPath } from './paths.mjs'
import { readProject, safeProjectName, writeProject } from './db.mjs'
import {
  canonicalProjectMediaRef,
  localFileForRef,
  projectMediaUrl,
  resolveProjectMediaPath,
  saveProjectMedia,
  saveProjectMediaStream,
} from './media.mjs'
import {
  BUILTIN_DEPTH_GRADIO_URL,
  DEPTH_MODEL_SPECS,
  getDepthModelsStatus,
  inferVideoDepthLocal,
  normalizeDepthModelId,
  resolveBundledDepthRuntime,
  startDepthModelDownload,
} from './depth-local-onnx.mjs'
import {
  getDwposeModelsStatus,
  inferVideoDwposeLocal,
  startDwposeModelDownload,
} from './dwpose-local-onnx.mjs'

export {
  getDepthModelsStatus,
  startDepthModelDownload,
  getDwposeModelsStatus,
  startDwposeModelDownload,
}

export const DEFAULT_DEPTH_GRADIO_URL = 'https://depth-anything-video-depth-anything.hf.space'
export const LOCAL_DEPTH_GRADIO_URL = 'http://127.0.0.1:7869'
export const DEPTH_GRADIO_ENDPOINT = '/infer_video_depth'

export const DEPTH_PARAM_LIMITS = {
  max_len: { min: -1, max: 100000, default: 0 },
  target_fps: { min: -1, max: 120, default: -1 },
  max_res: { min: 480, max: 1920, default: 1280 },
  grayscale: { default: false },
}

export const MAX_VIDEO_UPLOAD_BYTES = 200 * 1024 * 1024
export const MAX_VIDEO_DOWNLOAD_BYTES = 500 * 1024 * 1024
const MAX_STORED_JOBS = 500

const LOCAL_PROBE_TIMEOUT_MS = 1_200
const PROBE_TIMEOUT_MS = 20_000
const UPLOAD_TIMEOUT_MS = 5 * 60_000
const CALL_TIMEOUT_MS = 60_000
const SSE_TIMEOUT_MS = 20 * 60_000
const DOWNLOAD_TIMEOUT_MS = 5 * 60_000

const IN_FLIGHT_STATUSES = new Set(['queued', 'uploading', 'processing', 'downloading'])

export class DepthCaptureError extends Error {
  /**
   * @param {string} message
   * @param {number} [status=400]
   * @param {string} [code='DEPTH_CAPTURE_ERROR']
   */
  constructor(message, status = 400, code = 'DEPTH_CAPTURE_ERROR') {
    super(message)
    this.name = 'DepthCaptureError'
    this.status = status
    this.code = code
  }
}

// ---- 网络层（支持系统代理、loopback 自动直连、长连接 SSE 不被 bodyTimeout 误杀） ----

const directAgent = new Agent({
  connect: { autoSelectFamily: true, timeout: 45_000 },
  headersTimeout: 120_000,
  bodyTimeout: 0,
})

/** @type {Map<string, ProxyAgent>} */
const proxyAgentCache = new Map()

function isLoopbackUrl(url) {
  try {
    const h = new URL(String(url)).hostname.toLowerCase()
    return h === '127.0.0.1' || h === 'localhost' || h === '::1' || h === '[::1]'
  } catch {
    return false
  }
}

function getProxyAgent(proxyUrl) {
  let agent = proxyAgentCache.get(proxyUrl)
  if (!agent) {
    agent = new ProxyAgent({
      uri: proxyUrl,
      headersTimeout: 120_000,
      bodyTimeout: 0,
    })
    proxyAgentCache.set(proxyUrl, agent)
  }
  return agent
}

function createGradioFetch(overrideProxy = '') {
  const proxy = String(overrideProxy || resolveSystemHttpsProxy() || '').trim()
  return (url, init = {}) => {
    const dispatcher = proxy && !isLoopbackUrl(url) ? getProxyAgent(proxy) : directAgent
    return undiciFetch(url, { ...init, dispatcher })
  }
}

export function resolveGradioUrl(overrideUrl = '') {
  const raw = String(overrideUrl || process.env.DEPTH_GRADIO_URL || DEFAULT_DEPTH_GRADIO_URL).trim()
  if (!raw) return DEFAULT_DEPTH_GRADIO_URL
  if (raw === BUILTIN_DEPTH_GRADIO_URL) return BUILTIN_DEPTH_GRADIO_URL
  let parsed
  try {
    parsed = new URL(raw)
  } catch {
    throw new DepthCaptureError(`无效的 Gradio 服务地址：${raw}`, 400, 'INVALID_GRADIO_URL')
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new DepthCaptureError(`Gradio 服务地址仅支持 http/https：${raw}`, 400, 'INVALID_GRADIO_URL')
  }
  return parsed.toString().replace(/\/+$/, '')
}

function buildBuiltinProbe(runtime) {
  const activeSpec = DEPTH_MODEL_SPECS[runtime.modelId || 'small'] || DEPTH_MODEL_SPECS.small
  return {
    ok: runtime.ready,
    reachable: runtime.ready,
    status: runtime.ready ? 200 : 503,
    latencyMs: 0,
    endpointFound: runtime.ready,
    parameters: [],
    returns: [],
    model: activeSpec.label,
    runtimeDir: runtime.runtimeDir,
    error: runtime.ready ? null : runtime.reason,
  }
}

/**
 * 解析最终生效的深度推理服务地址：
 * 1) 显式传入 overrideUrl（支持 builtin://local 强制走内置离线推理）；
 * 2) 环境变量 DEPTH_GRADIO_URL；
 * 3) 优先检测随包内置 ONNX 深度推理运行时（零配置开箱即用离线推理）；
 * 4) 自动探测本机 http://127.0.0.1:7869/gradio_api/info（兼容原有本地 Python/PyTorch 环境）；
 * 5) 回退官方 HF Space。
 */
export async function resolveEffectiveGradioUrl(options = {}) {
  const appRoot = options?.appRoot || process.cwd()
  const explicitOverride = String(options?.gradioUrl || '').trim()
  if (explicitOverride === BUILTIN_DEPTH_GRADIO_URL) {
    const runtime = resolveBundledDepthRuntime(appRoot)
    return {
      gradioUrl: BUILTIN_DEPTH_GRADIO_URL,
      source: 'builtin',
      localOnline: runtime.ready,
      localProbe: buildBuiltinProbe(runtime),
    }
  }
  if (explicitOverride) {
    return {
      gradioUrl: resolveGradioUrl(explicitOverride),
      source: 'override',
      localOnline: false,
      localProbe: null,
    }
  }

  const envUrl = String(process.env.DEPTH_GRADIO_URL || '').trim()
  if (envUrl) {
    return {
      gradioUrl: resolveGradioUrl(envUrl),
      source: 'env',
      localOnline: false,
      localProbe: null,
    }
  }

  // 优先检测随包内置离线深度捕捉运行时
  if (!options?.skipBuiltin) {
    const runtime = resolveBundledDepthRuntime(appRoot)
    if (runtime.ready) {
      return {
        gradioUrl: BUILTIN_DEPTH_GRADIO_URL,
        source: 'builtin',
        localOnline: true,
        localProbe: buildBuiltinProbe(runtime),
      }
    }
  }

  const localCandidate = resolveGradioUrl(options?.localGradioUrl || LOCAL_DEPTH_GRADIO_URL)
  const timeoutMs = Number(options?.localProbeTimeoutMs) || LOCAL_PROBE_TIMEOUT_MS
  const fetchFn = options?.fetchImpl || createGradioFetch(options?.proxy || '')
  const infoUrl = `${localCandidate}/gradio_api/info`
  const t0 = Date.now()
  try {
    const res = await fetchFn(infoUrl, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(timeoutMs),
    })
    const latencyMs = Date.now() - t0
    if (res.ok) {
      const info = await res.json()
      const parsed = parseGradioInfo(info)
      if (parsed.endpointFound) {
        return {
          gradioUrl: localCandidate,
          source: 'local',
          localOnline: true,
          localProbe: {
            ok: true,
            reachable: true,
            status: res.status,
            latencyMs,
            endpointFound: true,
            parameters: parsed.parameters,
            returns: parsed.returns,
            error: null,
          },
        }
      }
    }
  } catch {
    /* 本机服务未启动或探测超时，静默回退官方 HF Space */
  }

  return {
    gradioUrl: DEFAULT_DEPTH_GRADIO_URL,
    source: 'default',
    localOnline: false,
    localProbe: null,
  }
}

function resolveHfToken(overrideToken = '') {
  return String(
    overrideToken ||
      process.env.HF_TOKEN ||
      process.env.HUGGINGFACE_TOKEN ||
      process.env.HUGGING_FACE_HUB_TOKEN ||
      '',
  ).trim()
}

function authHeadersFor(targetUrl, gradioUrl, hfToken) {
  if (!hfToken) return {}
  try {
    const targetOrigin = new URL(targetUrl).origin
    const gradioOrigin = new URL(gradioUrl).origin
    if (targetOrigin === gradioOrigin) {
      return { Authorization: `Bearer ${hfToken}` }
    }
  } catch {
    /* ignore */
  }
  return {}
}

function combineSignals(signals) {
  const valid = signals.filter(Boolean)
  if (valid.length === 0) return undefined
  if (valid.length === 1) return valid[0]
  return AbortSignal.any(valid)
}

// ---- 参数校验与规范化 ----

function parseBooleanInput(value, defaultVal) {
  if (value === undefined || value === null || value === '') return defaultVal
  if (typeof value === 'boolean') return value
  if (typeof value === 'number') {
    if (value === 1) return true
    if (value === 0) return false
  }
  const s = String(value).trim().toLowerCase()
  if (s === 'true' || s === '1' || s === 'yes' || s === 'on') return true
  if (s === 'false' || s === '0' || s === 'no' || s === 'off') return false
  throw new DepthCaptureError(`grayscale 参数必须为布尔值，收到：${value}`, 400, 'INVALID_PARAM')
}

function parseNumberRange(value, name, { min, max, default: def }) {
  if (value === undefined || value === null || value === '') return def
  const n = typeof value === 'number' ? value : Number(String(value).trim())
  if (!Number.isFinite(n)) {
    throw new DepthCaptureError(`${name} 参数必须为有效数字，收到：${value}`, 400, 'INVALID_PARAM')
  }
  if (n < min || n > max) {
    throw new DepthCaptureError(`${name} 参数超出范围 [${min}, ${max}]，收到：${n}`, 400, 'INVALID_PARAM')
  }
  return n
}

/**
 * 规范化深度捕捉推理参数（同时兼容 snake_case 与 camelCase）。
 */
export function normalizeDepthParams(raw = {}) {
  const nested = raw && typeof raw.params === 'object' && raw.params !== null ? raw.params : {}
  const merged = { ...nested, ...raw }

  const rawMaxLen = merged.max_len !== undefined ? merged.max_len : merged.maxLen
  const rawTargetFps = merged.target_fps !== undefined ? merged.target_fps : merged.targetFps
  const rawMaxRes = merged.max_res !== undefined ? merged.max_res : merged.maxRes
  const rawGrayscale = merged.grayscale !== undefined ? merged.grayscale : merged.grayScale
  const rawEngine = String(merged.engine || merged.mode || 'depth').trim().toLowerCase()
  const engine = rawEngine === 'dwpose' || rawEngine === 'pose' ? 'dwpose' : 'depth'
  const rawDrawBody = merged.draw_body !== undefined ? merged.draw_body : merged.drawBody
  const rawDrawHands = merged.draw_hands !== undefined ? merged.draw_hands : merged.drawHands
  const rawDrawFace = merged.draw_face !== undefined ? merged.draw_face : merged.drawFace

  return {
    engine,
    max_len: parseNumberRange(rawMaxLen, 'max_len', DEPTH_PARAM_LIMITS.max_len),
    target_fps: parseNumberRange(rawTargetFps, 'target_fps', DEPTH_PARAM_LIMITS.target_fps),
    max_res: parseNumberRange(rawMaxRes, 'max_res', DEPTH_PARAM_LIMITS.max_res),
    grayscale: parseBooleanInput(rawGrayscale, DEPTH_PARAM_LIMITS.grayscale.default),
    model: normalizeDepthModelId(merged.model),
    draw_body: parseBooleanInput(rawDrawBody, true),
    draw_hands: parseBooleanInput(rawDrawHands, true),
    draw_face: parseBooleanInput(rawDrawFace, true),
  }
}

// ---- Gradio /gradio_api/info 解析与输出路径提取 ----

/**
 * 解析 Gradio `/gradio_api/info` 响应，提取 `/infer_video_depth` 端点元信息。
 */
export function parseGradioInfo(info) {
  const named = info && typeof info === 'object' ? info.named_endpoints : null
  const ep =
    (named && (named[DEPTH_GRADIO_ENDPOINT] || named.infer_video_depth)) || null
  if (!ep || typeof ep !== 'object') {
    return {
      endpointFound: false,
      endpoint: DEPTH_GRADIO_ENDPOINT,
      parameters: [],
      returns: [],
    }
  }
  const parameters = Array.isArray(ep.parameters)
    ? ep.parameters.map((p, index) => ({
        index,
        name: String(p?.parameter_name || p?.label || `param_${index}`),
        label: String(p?.label || ''),
        component: String(p?.component || ''),
        hasDefault: Boolean(p?.parameter_has_default),
        default: p?.parameter_default ?? null,
        typeTitle: String(p?.type?.title || p?.type?.type || ''),
        pythonType: String(p?.python_type?.type || ''),
      }))
    : []
  const returns = Array.isArray(ep.returns)
    ? ep.returns.map((r, index) => ({
        index,
        label: String(r?.label || `return_${index}`),
        component: String(r?.component || ''),
        typeTitle: String(r?.type?.title || r?.type?.type || ''),
        pythonType: String(r?.python_type?.type || ''),
      }))
    : []
  return {
    endpointFound: true,
    endpoint: DEPTH_GRADIO_ENDPOINT,
    parameters,
    returns,
  }
}

/**
 * 将 Gradio 返回的单个 VideoData / FileData / 字符串解析为可下载的绝对 URL。
 */
export function resolveGradioFileUrl(item, gradioUrl) {
  if (!item) return null
  const base = resolveGradioUrl(gradioUrl)
  const baseWithSlash = `${base}/`

  let fileObj = item
  if (typeof item === 'object' && item !== null && 'video' in item && item.video) {
    fileObj = item.video
  }

  let candidateUrl = ''
  let candidatePath = ''
  if (typeof fileObj === 'string') {
    if (/^https?:\/\//i.test(fileObj) || fileObj.startsWith('/gradio_api/') || fileObj.startsWith('/file=')) {
      candidateUrl = fileObj
    } else {
      candidatePath = fileObj
    }
  } else if (fileObj && typeof fileObj === 'object') {
    if (typeof fileObj.url === 'string' && fileObj.url.trim()) {
      candidateUrl = fileObj.url.trim()
    }
    if (typeof fileObj.path === 'string' && fileObj.path.trim()) {
      candidatePath = fileObj.path.trim()
    }
  }

  if (candidateUrl) {
    if (/^https?:\/\//i.test(candidateUrl)) return candidateUrl
    try {
      return new URL(candidateUrl, baseWithSlash).toString()
    } catch {
      /* fallback to path */
    }
  }

  if (candidatePath) {
    if (/^https?:\/\//i.test(candidatePath)) return candidatePath
    if (candidatePath.startsWith('/gradio_api/file=') || candidatePath.startsWith('/file=')) {
      return new URL(candidatePath, baseWithSlash).toString()
    }
    return `${base}/gradio_api/file=${encodeURI(candidatePath)}`
  }

  return null
}

/**
 * 从 `/infer_video_depth` 的 `complete` 输出数组提取深度视频与可选灰度视频远端 URL。
 * 真实 Gradio Space 返回 2 项：[Preprocessed video, Generated Depth Video]。
 */
export function extractGradioVideoOutputs(outputs, gradioUrl, params = {}) {
  const arr = Array.isArray(outputs) ? outputs : []
  let depthRemoteUrl = null
  let grayRemoteUrl = null

  if (arr.length >= 2) {
    depthRemoteUrl = resolveGradioFileUrl(arr[1], gradioUrl)
    if (arr.length >= 3) {
      grayRemoteUrl = resolveGradioFileUrl(arr[2], gradioUrl)
    }
  } else if (arr.length === 1) {
    depthRemoteUrl = resolveGradioFileUrl(arr[0], gradioUrl)
  }

  return {
    depthRemoteUrl,
    grayRemoteUrl,
    isGrayscaleOutput: Boolean(params?.grayscale),
  }
}

// ---- Multipart 表单解析（供 POST /api/depth-capture/jobs 使用） ----

/**
 * 解析 `multipart/form-data` 请求体，同时提取文本字段与视频文件。
 */
export function parseMultipartFormData(rawBuf, contentType) {
  const ct = String(contentType || '')
  const boundaryMatch = ct.match(/boundary=(?:"([^"]+)"|([^;\s]+))/i)
  const boundary = boundaryMatch ? boundaryMatch[1] || boundaryMatch[2] : ''
  if (!boundary) {
    throw new DepthCaptureError('multipart/form-data 缺少 boundary', 400, 'INVALID_MULTIPART')
  }

  const delimBuf = Buffer.from(`--${boundary}`)
  const headerSep = Buffer.from('\r\n\r\n')
  /** @type {Record<string, string>} */
  const fields = {}
  /** @type {Array<{ fieldName: string, fileName: string, mimeType: string, buffer: Buffer }>} */
  const files = []

  let offset = rawBuf.indexOf(delimBuf)
  while (offset >= 0) {
    let partStart = offset + delimBuf.length
    if (rawBuf[partStart] === 0x2d && rawBuf[partStart + 1] === 0x2d) break // 结束分隔符 --
    if (rawBuf[partStart] === 0x0d && rawBuf[partStart + 1] === 0x0a) partStart += 2
    const nextDelim = rawBuf.indexOf(delimBuf, partStart)
    if (nextDelim < 0) break

    let partEnd = nextDelim
    if (partEnd >= 2 && rawBuf[partEnd - 2] === 0x0d && rawBuf[partEnd - 1] === 0x0a) {
      partEnd -= 2
    }

    const sepIdx = rawBuf.indexOf(headerSep, partStart)
    if (sepIdx >= 0 && sepIdx < partEnd) {
      const headerText = rawBuf.subarray(partStart, sepIdx).toString('utf8')
      const bodySlice = rawBuf.subarray(sepIdx + 4, partEnd)
      const dispMatch = headerText.match(/content-disposition:[^\r\n]*/i)
      const disp = dispMatch ? dispMatch[0] : ''
      const nameMatch = disp.match(/\bname="([^"]*)"/i) || disp.match(/\bname=([^;\r\n]+)/i)
      const fieldName = nameMatch ? nameMatch[1].trim() : ''
      const fnStarMatch = disp.match(/filename\*=UTF-8''([^;\r\n]+)/i)
      const fnMatch = disp.match(/filename="([^"]*)"/i) || disp.match(/filename=([^;\r\n]+)/i)

      if (fnStarMatch || fnMatch) {
        let fileName = 'video.mp4'
        if (fnStarMatch) {
          try {
            fileName = decodeURIComponent(fnStarMatch[1].trim())
          } catch {
            fileName = fnStarMatch[1].trim()
          }
        } else if (fnMatch) {
          fileName = fnMatch[1].trim() || 'video.mp4'
        }
        const ctMatch = headerText.match(/content-type:\s*([^\r\n;]+)/i)
        const mimeType = ctMatch ? ctMatch[1].trim() : 'video/mp4'
        files.push({
          fieldName,
          fileName,
          mimeType,
          buffer: Buffer.from(bodySlice),
        })
      } else if (fieldName) {
        fields[fieldName] = bodySlice.toString('utf8')
      }
    }
    offset = nextDelim
  }

  return { fields, files }
}

// ---- 作业持久化存储（<mediaRoot>/depth-capture/jobs.json） ----

/** @type {Map<string, Array<any>>} */
const storeCache = new Map()
/** @type {Map<string, AbortController>} */
const activeControllers = new Map()

function jobsFilePathFor(appRoot) {
  return mediaPath(appRoot, 'depth-capture', 'jobs.json')
}

function publicJobView(job) {
  const engine = job.engine || job.params?.engine || 'depth'
  return {
    id: job.id,
    title: job.title ?? null,
    engine,
    projectId: job.projectId ?? null,
    status: job.status,
    progress: job.progress,
    message: job.message ?? null,
    gradioUrl: job.gradioUrl,
    params: { ...job.params },
    sourceVideoUrl: job.sourceVideoUrl,
    depthVideoUrl: job.depthVideoUrl ?? null,
    poseVideoUrl: job.poseVideoUrl ?? (engine === 'dwpose' ? job.depthVideoUrl ?? null : null),
    grayVideoUrl: job.grayVideoUrl ?? null,
    durationMs: job.durationMs ?? null,
    error: job.error ?? null,
    createdAt: job.createdAt,
    updatedAt: job.updatedAt,
    finishedAt: job.finishedAt ?? null,
  }
}

function persistJobs(filePath, jobs) {
  const dir = path.dirname(filePath)
  fs.mkdirSync(dir, { recursive: true })
  const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`
  try {
    fs.writeFileSync(tmp, JSON.stringify({ version: 1, jobs }, null, 2), 'utf8')
    fs.renameSync(tmp, filePath)
  } catch (err) {
    try {
      fs.rmSync(tmp, { force: true })
    } catch {
      /* ignore */
    }
    throw err
  }
}

function loadJobsStore(appRoot) {
  const filePath = jobsFilePathFor(appRoot)
  let jobs = storeCache.get(filePath)
  if (jobs) return { filePath, jobs }

  jobs = []
  let dirty = false
  if (fs.existsSync(filePath)) {
    try {
      const raw = JSON.parse(fs.readFileSync(filePath, 'utf8'))
      const list = Array.isArray(raw) ? raw : Array.isArray(raw?.jobs) ? raw.jobs : []
      const now = new Date().toISOString()
      for (const item of list) {
        if (!item || typeof item !== 'object' || !item.id) continue
        const entry = { ...item }
        if (IN_FLIGHT_STATUSES.has(entry.status) && !activeControllers.has(entry.id)) {
          entry.status = 'failed'
          entry.error = entry.error || '服务重启导致深度捕捉任务中断，请重新提交'
          entry.updatedAt = now
          entry.finishedAt = now
          if (entry.createdAt && entry.durationMs == null) {
            const ms = Date.parse(now) - Date.parse(entry.createdAt)
            entry.durationMs = Number.isFinite(ms) && ms >= 0 ? ms : 0
          }
          dirty = true
        }
        jobs.push(entry)
      }
    } catch {
      jobs = []
    }
  }

  storeCache.set(filePath, jobs)
  if (dirty) {
    try {
      persistJobs(filePath, jobs)
    } catch {
      /* ignore write error on cold recovery */
    }
  }
  return { filePath, jobs }
}

/** 仅用于测试重置内存缓存（模拟服务重启后从磁盘冷加载） */
export function _resetDepthCaptureCacheForTest() {
  storeCache.clear()
}

function updateJob(appRoot, jobId, patch) {
  const { filePath, jobs } = loadJobsStore(appRoot)
  const idx = jobs.findIndex((j) => j.id === jobId)
  if (idx < 0) return null
  const updated = {
    ...jobs[idx],
    ...patch,
    updatedAt: new Date().toISOString(),
  }
  jobs[idx] = updated
  persistJobs(filePath, jobs)
  return updated
}

// ---- 本地媒体写入工具 ----

function inferVideoExt(fileName = '', mimeType = '', fallback = 'mp4') {
  const extFromName = path.extname(String(fileName || '').split('?')[0]).slice(1).toLowerCase()
  if (/^(mp4|mov|webm|mkv|avi|m4v)$/.test(extFromName)) return extFromName
  const mt = String(mimeType || '').toLowerCase()
  if (mt.includes('webm')) return 'webm'
  if (mt.includes('quicktime')) return 'mov'
  if (mt.includes('mp4')) return 'mp4'
  return fallback
}

function mimeForVideoExt(ext) {
  const e = String(ext || 'mp4').toLowerCase()
  if (e === 'webm') return 'video/webm'
  if (e === 'mov') return 'video/quicktime'
  return 'video/mp4'
}

function saveVideoBufferLocal(appRoot, projectId, buffer, fileName, mimeType, fileBase) {
  const ext = inferVideoExt(fileName, mimeType, 'mp4')
  const targetFile = `${fileBase}.${ext}`
  if (projectId) {
    const saved = saveProjectMedia(appRoot, projectId, buffer, {
      ext,
      prefix: 'depth',
      file: targetFile,
    })
    return {
      url: saved.url,
      filePath: resolveProjectMediaPath(appRoot, projectId, saved.file),
      fileName: saved.file,
      mimeType: mimeForVideoExt(ext),
      owned: true,
    }
  }
  const dir = ensureMediaDir(appRoot, 'generated', 'depth')
  const filePath = path.join(dir, targetFile)
  const part = `${filePath}.part`
  try {
    fs.writeFileSync(part, buffer)
    fs.renameSync(part, filePath)
  } catch (err) {
    try {
      fs.rmSync(part, { force: true })
    } catch {
      /* ignore */
    }
    throw err
  }
  return {
    url: `/generated/depth/${encodeURIComponent(targetFile)}`,
    filePath,
    fileName: targetFile,
    mimeType: mimeForVideoExt(ext),
    owned: true,
  }
}

async function saveVideoStreamLocal(appRoot, projectId, stream, ext, fileBase, maxBytes = MAX_VIDEO_DOWNLOAD_BYTES) {
  const cleanExt = inferVideoExt(`x.${ext}`, '', 'mp4')
  const targetFile = `${fileBase}.${cleanExt}`

  if (projectId) {
    const saved = await saveProjectMediaStream(appRoot, projectId, stream, {
      ext: cleanExt,
      prefix: 'depth',
      file: targetFile,
      maxBytes,
    })
    return {
      url: saved.url,
      filePath: resolveProjectMediaPath(appRoot, projectId, saved.file),
      bytes: saved.bytes,
    }
  }

  const dir = ensureMediaDir(appRoot, 'generated', 'depth')
  const filePath = path.join(dir, targetFile)
  const part = `${filePath}.part`
  let written = 0
  const fd = fs.openSync(part, 'w')
  try {
    const reader = stream.getReader()
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      written += value.length
      if (maxBytes > 0 && written > maxBytes) {
        throw new DepthCaptureError('下载的视频超过大小上限', 413, 'FILE_TOO_LARGE')
      }
      fs.writeSync(fd, Buffer.from(value))
    }
    fs.closeSync(fd)
    if (written === 0) throw new DepthCaptureError('下载的视频内容为空', 502, 'EMPTY_DOWNLOAD')
    fs.renameSync(part, filePath)
  } catch (err) {
    try {
      fs.closeSync(fd)
    } catch {
      /* ignore */
    }
    try {
      fs.rmSync(part, { force: true })
    } catch {
      /* ignore */
    }
    throw err
  }

  return {
    url: `/generated/depth/${encodeURIComponent(targetFile)}`,
    filePath,
    bytes: written,
  }
}

function decodeBase64Video(rawBase64, explicitMime = '') {
  const trimmed = String(rawBase64 || '').trim()
  if (!trimmed) {
    throw new DepthCaptureError('videoBase64 不能为空', 400, 'EMPTY_VIDEO')
  }
  let mimeType = String(explicitMime || '').trim()
  let payload = trimmed
  if (trimmed.startsWith('data:')) {
    const commaIdx = trimmed.indexOf(',')
    if (commaIdx < 0) {
      throw new DepthCaptureError('videoBase64 的 data URL 格式不合法', 400, 'INVALID_BASE64')
    }
    const meta = trimmed.slice(5, commaIdx)
    payload = trimmed.slice(commaIdx + 1)
    if (!mimeType) {
      const inferred = meta.split(';')[0]?.trim()
      if (inferred) mimeType = inferred
    }
    if (!meta.includes(';base64')) {
      throw new DepthCaptureError('videoBase64 data URL 必须使用 base64 编码', 400, 'INVALID_BASE64')
    }
  }
  const clean = payload.replace(/\s+/g, '')
  const buf = Buffer.from(clean, 'base64')
  if (buf.length === 0) {
    throw new DepthCaptureError('videoBase64 解码结果为空', 400, 'EMPTY_VIDEO')
  }
  if (buf.length > MAX_VIDEO_UPLOAD_BYTES) {
    throw new DepthCaptureError(
      `视频体积超过上限（最大 ${Math.round(MAX_VIDEO_UPLOAD_BYTES / 1024 / 1024)}MB）`,
      413,
      'FILE_TOO_LARGE',
    )
  }
  return { buffer: buf, mimeType: mimeType || 'video/mp4' }
}

/**
 * 解析并落盘输入视频（支持 Buffer、base64、站内 URL、外部 http(s) URL）。
 */
async function prepareSourceVideo(appRoot, projectId, jobId, input, fetchFn) {
  const fileName = String(input?.fileName || input?.filename || 'input.mp4').trim() || 'input.mp4'
  const mimeType = String(input?.mimeType || input?.type || '').trim()

  if (Buffer.isBuffer(input?.videoBuffer) || input?.videoBuffer instanceof Uint8Array) {
    const buf = Buffer.isBuffer(input.videoBuffer) ? input.videoBuffer : Buffer.from(input.videoBuffer)
    if (buf.length === 0) {
      throw new DepthCaptureError('上传的视频文件为空', 400, 'EMPTY_VIDEO')
    }
    if (buf.length > MAX_VIDEO_UPLOAD_BYTES) {
      throw new DepthCaptureError(
        `上传视频超过大小上限（最大 ${Math.round(MAX_VIDEO_UPLOAD_BYTES / 1024 / 1024)}MB）`,
        413,
        'FILE_TOO_LARGE',
      )
    }
    return saveVideoBufferLocal(appRoot, projectId, buf, fileName, mimeType, `depth-src-${jobId}`)
  }

  if (typeof input?.videoBase64 === 'string' && input.videoBase64.trim()) {
    const decoded = decodeBase64Video(input.videoBase64, mimeType)
    return saveVideoBufferLocal(appRoot, projectId, decoded.buffer, fileName, decoded.mimeType, `depth-src-${jobId}`)
  }

  const rawSourceUrl = String(input?.sourceVideoUrl || '').trim()
  if (!rawSourceUrl) {
    throw new DepthCaptureError(
      '缺少输入视频：请通过 multipart/form-data 上传视频，或提供 videoBase64 / sourceVideoUrl',
      400,
      'MISSING_VIDEO',
    )
  }

  // 1) 外部 http(s) 视频 URL：下载并持久化到本地媒体目录
  if (/^https?:\/\//i.test(rawSourceUrl)) {
    const canon = canonicalProjectMediaRef(rawSourceUrl)
    if (!/^https?:\/\//i.test(canon)) {
      // 同域绝对地址已被归一成 /project-assets/...
      const localFile = localFileForRef(canon, appRoot)
      if (!localFile) {
        throw new DepthCaptureError(`源视频不存在：${canon}`, 400, 'SOURCE_VIDEO_NOT_FOUND')
      }
      const stat = fs.statSync(localFile)
      if (stat.size === 0) throw new DepthCaptureError(`源视频为空文件：${canon}`, 400, 'EMPTY_VIDEO')
      if (stat.size > MAX_VIDEO_UPLOAD_BYTES) {
        throw new DepthCaptureError('源视频超过大小上限', 413, 'FILE_TOO_LARGE')
      }
      const ext = inferVideoExt(localFile, mimeType, 'mp4')
      return {
        url: canon,
        filePath: localFile,
        fileName: path.basename(localFile),
        mimeType: mimeForVideoExt(ext),
        owned: false,
      }
    }

    const res = await fetchFn(rawSourceUrl, { signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS) })
    if (!res.ok || !res.body) {
      throw new DepthCaptureError(`下载源视频失败（HTTP ${res.status}）`, 400, 'SOURCE_DOWNLOAD_FAILED')
    }
    const ct = res.headers.get('content-type') || mimeType
    const ext = inferVideoExt(new URL(rawSourceUrl).pathname, ct, 'mp4')
    const saved = await saveVideoStreamLocal(
      appRoot,
      projectId,
      res.body,
      ext,
      `depth-src-${jobId}`,
      MAX_VIDEO_UPLOAD_BYTES,
    )
    return {
      url: saved.url,
      filePath: saved.filePath,
      fileName: path.basename(saved.filePath),
      mimeType: mimeForVideoExt(ext),
      owned: true,
    }
  }

  // 2) 站内已有视频 URL（/project-assets/...、/generated/...、/videos/... 等）
  if (!rawSourceUrl.startsWith('/')) {
    throw new DepthCaptureError(
      `不支持的 sourceVideoUrl（仅允许 /project-assets/...、/generated/...、/videos/... 或 http(s) URL）：${rawSourceUrl}`,
      400,
      'INVALID_SOURCE_URL',
    )
  }

  const canon = canonicalProjectMediaRef(rawSourceUrl)
  const localFile = localFileForRef(canon, appRoot)
  if (!localFile) {
    throw new DepthCaptureError(`源视频不存在或路径非法：${canon}`, 400, 'SOURCE_VIDEO_NOT_FOUND')
  }
  const stat = fs.statSync(localFile)
  if (!stat.isFile() || stat.size === 0) {
    throw new DepthCaptureError(`源视频文件无效或为空：${canon}`, 400, 'EMPTY_VIDEO')
  }
  if (stat.size > MAX_VIDEO_UPLOAD_BYTES) {
    throw new DepthCaptureError(
      `源视频超过大小上限（最大 ${Math.round(MAX_VIDEO_UPLOAD_BYTES / 1024 / 1024)}MB）`,
      413,
      'FILE_TOO_LARGE',
    )
  }
  const ext = inferVideoExt(localFile, mimeType, 'mp4')
  return {
    url: canon,
    filePath: localFile,
    fileName: path.basename(localFile),
    mimeType: mimeForVideoExt(ext),
    owned: false,
  }
}

// ---- Gradio 5.x 调用链：upload -> call -> SSE -> download ----

async function readErrorSnippet(res) {
  try {
    const text = (await res.text()).trim()
    return text.length > 400 ? `${text.slice(0, 400)}…` : text
  } catch {
    return ''
  }
}

function buildMultipartFileBody(fieldName, fileName, mimeType, bytes) {
  const boundary = `----DepthCapture${crypto.randomBytes(12).toString('hex')}`
  const safeName = String(fileName || 'input.mp4').replace(/["\r\n\\]/g, '_')
  const header = Buffer.from(
    `--${boundary}\r\n` +
      `Content-Disposition: form-data; name="${fieldName}"; filename="${safeName}"\r\n` +
      `Content-Type: ${mimeType || 'video/mp4'}\r\n\r\n`,
    'utf8',
  )
  const footer = Buffer.from(`\r\n--${boundary}--\r\n`, 'utf8')
  return {
    body: Buffer.concat([header, bytes, footer]),
    contentType: `multipart/form-data; boundary=${boundary}`,
  }
}

async function uploadToGradio(gradioUrl, filePath, fileName, mimeType, hfToken, fetchFn, signal) {
  const bytes = await fs.promises.readFile(filePath)
  const multipart = buildMultipartFileBody(
    'files',
    fileName || path.basename(filePath) || 'input.mp4',
    mimeType || 'video/mp4',
    bytes,
  )

  const uploadUrl = `${gradioUrl}/gradio_api/upload`
  const res = await fetchFn(uploadUrl, {
    method: 'POST',
    headers: {
      'Content-Type': multipart.contentType,
      ...authHeadersFor(uploadUrl, gradioUrl, hfToken),
    },
    body: multipart.body,
    signal: combineSignals([signal, AbortSignal.timeout(UPLOAD_TIMEOUT_MS)]),
  })

  if (!res.ok) {
    const snippet = await readErrorSnippet(res)
    throw new DepthCaptureError(
      `上传视频到 Gradio 失败（HTTP ${res.status}）${snippet ? `：${snippet}` : ''}`,
      502,
      'GRADIO_UPLOAD_FAILED',
    )
  }

  let data
  try {
    data = await res.json()
  } catch {
    throw new DepthCaptureError('Gradio 上传接口未返回有效 JSON', 502, 'GRADIO_UPLOAD_INVALID')
  }

  const remotePath = Array.isArray(data)
    ? data[0]
    : typeof data === 'string'
      ? data
      : data?.path || data?.files?.[0] || ''

  if (!remotePath || typeof remotePath !== 'string') {
    throw new DepthCaptureError(`Gradio 上传返回缺少远端路径：${JSON.stringify(data)}`, 502, 'GRADIO_UPLOAD_INVALID')
  }
  return remotePath
}

/**
 * 组装发送给目标 Gradio 的最终推理参数：
 * - 本地 Gradio（loopback）：原样透传 max_len=0 与 target_fps=-1，不被钳制回旧默认值；
 * - 远程 HF Space：兼容官方 Video-Depth-Anything 约定（-1 表示不限制帧数/跟随原帧率，正数落在远端 Slider 范围）。
 */
export function buildGradioInferenceParams(gradioUrl, params) {
  if (isLoopbackUrl(gradioUrl)) {
    return {
      max_len: params.max_len,
      target_fps: params.target_fps,
      max_res: params.max_res,
      grayscale: params.grayscale,
    }
  }
  const remoteMaxLen = params.max_len <= 0 ? -1 : Math.min(1000, params.max_len)
  const remoteTargetFps = params.target_fps <= 0 ? -1 : Math.min(30, params.target_fps)
  return {
    max_len: remoteMaxLen,
    target_fps: remoteTargetFps,
    max_res: params.max_res,
    grayscale: params.grayscale,
  }
}

async function startGradioInference(gradioUrl, remotePath, fileName, mimeType, params, hfToken, fetchFn, signal) {
  const callUrl = `${gradioUrl}/gradio_api/call${DEPTH_GRADIO_ENDPOINT}`
  const effectiveParams = buildGradioInferenceParams(gradioUrl, params)
  // 严格对齐真实 Space `/gradio_api/info` 的 5 个入参顺序：
  // [input_video (VideoData), max_len, target_fps, max_res, grayscale]
  const payload = {
    data: [
      {
        video: {
          path: remotePath,
          orig_name: fileName || 'input.mp4',
          mime_type: mimeType || 'video/mp4',
          meta: { _type: 'gradio.FileData' },
        },
        subtitles: null,
      },
      effectiveParams.max_len,
      effectiveParams.target_fps,
      effectiveParams.max_res,
      effectiveParams.grayscale,
    ],
  }

  const res = await fetchFn(callUrl, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...authHeadersFor(callUrl, gradioUrl, hfToken),
    },
    body: JSON.stringify(payload),
    signal: combineSignals([signal, AbortSignal.timeout(CALL_TIMEOUT_MS)]),
  })

  if (!res.ok) {
    const snippet = await readErrorSnippet(res)
    const readable = extractGradioErrorText(snippet) || snippet
    throw new DepthCaptureError(
      `发起 Gradio 深度推理失败（HTTP ${res.status}）${readable ? `：${readable}` : ''}`,
      502,
      'GRADIO_CALL_FAILED',
    )
  }

  let body
  try {
    body = await res.json()
  } catch {
    throw new DepthCaptureError('Gradio 推理提交未返回有效 JSON', 502, 'GRADIO_CALL_INVALID')
  }

  const eventId = typeof body?.event_id === 'string' ? body.event_id.trim() : ''
  if (!eventId) {
    throw new DepthCaptureError(`Gradio 推理提交未返回 event_id：${JSON.stringify(body)}`, 502, 'GRADIO_CALL_INVALID')
  }
  return eventId
}

function extractGradioErrorText(value, depth = 0) {
  if (value === undefined || value === null || depth > 5) return ''
  if (typeof value === 'string') {
    const trimmed = value.trim()
    if (!trimmed || trimmed === 'null' || trimmed === 'undefined') return ''
    if ((trimmed.startsWith('{') && trimmed.endsWith('}')) || (trimmed.startsWith('[') && trimmed.endsWith(']')) || (trimmed.startsWith('"') && trimmed.endsWith('"'))) {
      try {
        const parsed = JSON.parse(trimmed)
        const extracted = extractGradioErrorText(parsed, depth + 1)
        if (extracted) return extracted
      } catch {
        /* 保留原始文本 */
      }
    }
    return trimmed
  }
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  if (Array.isArray(value)) {
    const parts = value.map((item) => extractGradioErrorText(item, depth + 1)).filter(Boolean)
    return parts.join('；')
  }
  if (typeof value === 'object') {
    if (value.loc && value.msg) {
      const loc = Array.isArray(value.loc) ? value.loc.join('.') : String(value.loc)
      return `${loc}: ${String(value.msg).trim()}`
    }
    const title = typeof value.title === 'string' ? value.title.trim() : ''
    const candidates = [
      value.output?.error,
      value.output?.message,
      value.data?.error,
      value.data?.message,
      value.error,
      value.message,
      value.detail,
      value.reason,
      value.msg,
      value.log,
    ]
    for (const cand of candidates) {
      const text = extractGradioErrorText(cand, depth + 1)
      if (text) {
        if (title && title.toLowerCase() !== 'error' && !text.startsWith(title)) {
          return `${title}: ${text}`
        }
        return text
      }
    }
    if (typeof value.traceback === 'string' && value.traceback.trim()) {
      const lines = value.traceback
        .trim()
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter(Boolean)
      if (lines.length > 0) return lines[lines.length - 1]
    }
    if (title) return title
    try {
      const serialized = JSON.stringify(value)
      if (serialized && serialized !== '{}' && serialized !== '[]') {
        return serialized.length > 360 ? `${serialized.slice(0, 360)}…` : serialized
      }
    } catch {
      /* ignore */
    }
  }
  return ''
}

function clipErrorMessage(text, maxLen = 600) {
  const normalized = String(text || '').replace(/\r\n/g, '\n').trim()
  if (normalized.length <= maxLen) return normalized
  return `${normalized.slice(0, maxLen)}…`
}

export function formatGradioSseError(rawData, context = {}) {
  const detail = extractGradioErrorText(rawData)
  if (detail) {
    return `Gradio 深度推理失败：${clipErrorMessage(detail)}`
  }

  const fallbackDetail = extractGradioErrorText(context?.lastErrorDetail || context?.lastLogMessage || '')
  if (fallbackDetail) {
    return `Gradio 深度推理失败：${clipErrorMessage(fallbackDetail)}`
  }

  const gradioUrl = String(context?.gradioUrl || '').trim()
  if (gradioUrl && isLoopbackUrl(gradioUrl)) {
    return `本地 Gradio 深度推理服务（${gradioUrl}）返回 error 事件但未附带错误详情（data: null），请检查本地 Gradio 日志（常见原因：输入视频无法解码、MPS/内存不足或未捕获异常）`
  }

  return `Gradio 深度推理返回 error 事件（上游未提供详情 data: null${gradioUrl ? `，服务：${gradioUrl}` : ''}；常见原因：ZeroGPU 配额不足、Space 休眠或输入视频格式不受支持，可启动本地 Gradio 深度服务 ${LOCAL_DEPTH_GRADIO_URL}）`
}

function extractGradioLogEvent(rawData) {
  const trimmed = String(rawData ?? '').trim()
  if (!trimmed || trimmed === 'null' || trimmed === 'undefined') return null
  try {
    const parsed = JSON.parse(trimmed)
    if (Array.isArray(parsed) && parsed.length > 0) {
      const msg = extractGradioErrorText(parsed[0])
      const level = typeof parsed[1] === 'string' ? parsed[1].trim().toLowerCase() : 'info'
      return msg ? { message: msg, level } : null
    }
    if (parsed && typeof parsed === 'object') {
      const msg = extractGradioErrorText(parsed.log ?? parsed.message ?? parsed.error ?? parsed.detail)
      const level = String(parsed.level || (parsed.error ? 'error' : 'info')).trim().toLowerCase()
      return msg ? { message: msg, level } : null
    }
    if (typeof parsed === 'string' && parsed.trim()) {
      return { message: parsed.trim(), level: 'info' }
    }
  } catch {
    return { message: trimmed, level: 'info' }
  }
  return null
}

async function consumeGradioSse(gradioUrl, eventId, hfToken, fetchFn, signal, onHeartbeat) {
  const sseUrl = `${gradioUrl}/gradio_api/call${DEPTH_GRADIO_ENDPOINT}/${encodeURIComponent(eventId)}`
  const res = await fetchFn(sseUrl, {
    method: 'GET',
    headers: {
      Accept: 'text/event-stream',
      ...authHeadersFor(sseUrl, gradioUrl, hfToken),
    },
    signal: combineSignals([signal, AbortSignal.timeout(SSE_TIMEOUT_MS)]),
  })

  if (!res.ok || !res.body) {
    const snippet = await readErrorSnippet(res)
    const readable = extractGradioErrorText(snippet) || snippet
    throw new DepthCaptureError(
      `监听 Gradio SSE 流失败（HTTP ${res.status}）${readable ? `：${readable}` : ''}`,
      502,
      'GRADIO_SSE_FAILED',
    )
  }

  const reader = res.body.getReader()
  const decoder = new TextDecoder('utf-8')
  let buffer = ''
  let lastErrorDetail = ''
  let lastLogMessage = ''

  const processFrame = (frameText) => {
    const lines = frameText.split(/\r?\n/)
    let eventName = 'message'
    const dataLines = []
    for (const line of lines) {
      if (!line || line.startsWith(':')) continue
      if (line.startsWith('event:')) {
        eventName = line.slice(6).trim()
      } else if (line.startsWith('data:')) {
        dataLines.push(line.slice(5).replace(/^ /, ''))
      }
    }
    if (!eventName && dataLines.length === 0) return null
    const dataStr = dataLines.join('\n')

    if (eventName === 'heartbeat') {
      onHeartbeat?.('heartbeat')
      return null
    }
    if (eventName === 'generating') {
      onHeartbeat?.('generating')
      return null
    }
    if (eventName === 'log' || eventName === 'status') {
      const logEntry = extractGradioLogEvent(dataStr)
      if (logEntry?.message) {
        lastLogMessage = logEntry.message
        if (logEntry.level === 'error' || logEntry.level === 'warning') {
          lastErrorDetail = logEntry.message
        }
      }
      return null
    }
    if (eventName === 'error') {
      throw new DepthCaptureError(
        formatGradioSseError(dataStr, { gradioUrl, lastErrorDetail, lastLogMessage }),
        502,
        'GRADIO_INFERENCE_ERROR',
      )
    }
    if (eventName === 'complete') {
      const trimmed = dataStr.trim()
      if (!trimmed || trimmed === 'null' || trimmed === 'undefined') {
        throw new DepthCaptureError(
          formatGradioSseError(dataStr, { gradioUrl, lastErrorDetail, lastLogMessage }),
          502,
          'GRADIO_INFERENCE_ERROR',
        )
      }
      let parsed
      try {
        parsed = JSON.parse(trimmed)
      } catch {
        throw new DepthCaptureError(`Gradio complete 事件 JSON 解析失败：${trimmed.slice(0, 200)}`, 502, 'GRADIO_SSE_PARSE')
      }
      if (parsed === null || (!Array.isArray(parsed) && typeof parsed === 'object' && (parsed.error || parsed.detail))) {
        throw new DepthCaptureError(
          formatGradioSseError(parsed, { gradioUrl, lastErrorDetail, lastLogMessage }),
          502,
          'GRADIO_INFERENCE_ERROR',
        )
      }
      return { done: true, outputs: parsed }
    }
    return null
  }

  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      buffer += decoder.decode(value, { stream: true })

      for (;;) {
        const match = buffer.match(/\r?\n\r?\n/)
        if (!match || match.index === undefined) break
        const frame = buffer.slice(0, match.index)
        buffer = buffer.slice(match.index + match[0].length)
        const result = processFrame(frame)
        if (result?.done) return result.outputs
      }
    }

    buffer += decoder.decode()
    if (buffer.trim()) {
      const result = processFrame(buffer)
      if (result?.done) return result.outputs
    }
  } finally {
    try {
      await reader.cancel()
    } catch {
      /* ignore */
    }
  }

  throw new DepthCaptureError('Gradio SSE 流提前结束，未收到 complete 事件', 502, 'GRADIO_SSE_EOF')
}

async function downloadGradioOutput(remoteUrl, gradioUrl, appRoot, projectId, fileBase, hfToken, fetchFn, signal) {
  const res = await fetchFn(remoteUrl, {
    method: 'GET',
    headers: {
      ...authHeadersFor(remoteUrl, gradioUrl, hfToken),
    },
    signal: combineSignals([signal, AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS)]),
  })

  if (!res.ok || !res.body) {
    const snippet = await readErrorSnippet(res)
    throw new DepthCaptureError(
      `下载 Gradio 深度视频失败（HTTP ${res.status}）${snippet ? `：${snippet}` : ''}`,
      502,
      'GRADIO_DOWNLOAD_FAILED',
    )
  }

  const ct = res.headers.get('content-type') || ''
  let pathHint = ''
  try {
    pathHint = decodeURIComponent(new URL(remoteUrl).pathname)
  } catch {
    pathHint = remoteUrl
  }
  const ext = inferVideoExt(pathHint, ct, 'mp4')
  return saveVideoStreamLocal(appRoot, projectId, res.body, ext, fileBase, MAX_VIDEO_DOWNLOAD_BYTES)
}

async function runDepthCaptureJob(appRoot, jobId, sourceInfo, { gradioUrl, hfToken, fetchFn, params, projectId, startedAtMs }) {
  const controller = new AbortController()
  activeControllers.set(jobId, controller)
  const signal = controller.signal

  const isStillAlive = () => {
    const { jobs } = loadJobsStore(appRoot)
    return jobs.some((j) => j.id === jobId)
  }

  try {
    // 离线 DWPose ONNX 骨骼提取分支（零 Python 依赖、0 积分）
    if (params.engine === 'dwpose') {
      if (!isStillAlive()) return
      updateJob(appRoot, jobId, { status: 'processing', progress: 10, message: '准备离线 DWPose 模型…' })

      const targetFile = `dwpose-out-${jobId}.mp4`
      let outFilePath = ''
      let outUrl = ''
      if (projectId) {
        outFilePath = resolveProjectMediaPath(appRoot, projectId, targetFile)
        outUrl = projectMediaUrl(projectId, targetFile)
      } else {
        const dir = ensureMediaDir(appRoot, 'generated', 'dwpose')
        outFilePath = path.join(dir, targetFile)
        outUrl = `/generated/dwpose/${encodeURIComponent(targetFile)}`
      }

      await inferVideoDwposeLocal({
        appRoot,
        inputPath: sourceInfo.filePath,
        outputPath: outFilePath,
        maxLen: params.max_len,
        targetFps: params.target_fps,
        maxRes: params.max_res,
        drawBody: params.draw_body !== false,
        drawHands: params.draw_hands !== false,
        drawFace: params.draw_face !== false,
        signal,
        onDownloadProgress: (dl) => {
          if (!isStillAlive()) return
          const dlPct = Math.min(18, Math.max(5, Math.round(5 + (dl.progress / 100) * 13)))
          updateJob(appRoot, jobId, {
            status: 'processing',
            progress: dlPct,
            message: dl.currentModel ? `下载模型 ${dl.currentModel} (${dl.progress}%)…` : `下载模型 (${dl.progress}%)…`,
          })
        },
        onProgress: (doneFrames, totalFrames) => {
          if (!isStillAlive()) return
          const ratio = totalFrames > 0 ? Math.min(1, doneFrames / totalFrames) : 0
          const pct = Math.min(95, Math.max(20, Math.round(20 + ratio * 75)))
          updateJob(appRoot, jobId, {
            status: 'processing',
            progress: pct,
            message: `提取骨骼 ${doneFrames}/${totalFrames} 帧`,
          })
        },
      })

      if (!isStillAlive()) return
      const finishedAt = new Date().toISOString()
      const { jobs } = loadJobsStore(appRoot)
      const cur = jobs.find((j) => j.id === jobId)
      const prevOwned = Array.isArray(cur?._ownedFiles) ? cur._ownedFiles : []
      updateJob(appRoot, jobId, {
        status: 'done',
        progress: 100,
        message: null,
        depthVideoUrl: outUrl,
        poseVideoUrl: outUrl,
        grayVideoUrl: null,
        durationMs: Math.max(0, Date.now() - startedAtMs),
        error: null,
        finishedAt,
        _ownedFiles: [...new Set([...prevOwned, outFilePath])],
      })
      return
    }

    // 内置离线 ONNX 深度推理分支（零配置开箱即用，无需网络与外部 Python）
    if (gradioUrl === BUILTIN_DEPTH_GRADIO_URL) {
      if (!isStillAlive()) return
      updateJob(appRoot, jobId, { status: 'processing', progress: 15 })

      const targetFile = `depth-out-${jobId}.mp4`
      let outFilePath = ''
      let outUrl = ''
      if (projectId) {
        outFilePath = resolveProjectMediaPath(appRoot, projectId, targetFile)
        outUrl = projectMediaUrl(projectId, targetFile)
      } else {
        const dir = ensureMediaDir(appRoot, 'generated', 'depth')
        outFilePath = path.join(dir, targetFile)
        outUrl = `/generated/depth/${encodeURIComponent(targetFile)}`
      }

      await inferVideoDepthLocal({
        appRoot,
        inputPath: sourceInfo.filePath,
        outputPath: outFilePath,
        model: params.model,
        maxLen: params.max_len,
        targetFps: params.target_fps,
        maxRes: params.max_res,
        grayscale: params.grayscale,
        signal,
        onProgress: (doneFrames, totalFrames) => {
          if (!isStillAlive()) return
          const ratio = totalFrames > 0 ? Math.min(1, doneFrames / totalFrames) : 0
          const pct = Math.min(95, Math.max(20, Math.round(20 + ratio * 75)))
          updateJob(appRoot, jobId, { status: 'processing', progress: pct })
        },
      })

      if (!isStillAlive()) return
      const finishedAt = new Date().toISOString()
      const { jobs } = loadJobsStore(appRoot)
      const cur = jobs.find((j) => j.id === jobId)
      const prevOwned = Array.isArray(cur?._ownedFiles) ? cur._ownedFiles : []
      updateJob(appRoot, jobId, {
        status: 'done',
        progress: 100,
        depthVideoUrl: outUrl,
        grayVideoUrl: params.grayscale ? outUrl : null,
        durationMs: Math.max(0, Date.now() - startedAtMs),
        error: null,
        finishedAt,
        _ownedFiles: [...new Set([...prevOwned, outFilePath])],
      })
      return
    }

    // a) uploading
    if (!isStillAlive()) return
    updateJob(appRoot, jobId, { status: 'uploading', progress: 15 })
    const remotePath = await uploadToGradio(
      gradioUrl,
      sourceInfo.filePath,
      sourceInfo.fileName,
      sourceInfo.mimeType,
      hfToken,
      fetchFn,
      signal,
    )

    // b) processing (call + SSE)
    if (!isStillAlive()) return
    updateJob(appRoot, jobId, { status: 'processing', progress: 35 })
    const eventId = await startGradioInference(
      gradioUrl,
      remotePath,
      sourceInfo.fileName,
      sourceInfo.mimeType,
      params,
      hfToken,
      fetchFn,
      signal,
    )

    let currentProgress = 40
    updateJob(appRoot, jobId, { status: 'processing', progress: currentProgress })

    const outputs = await consumeGradioSse(gradioUrl, eventId, hfToken, fetchFn, signal, (kind) => {
      if (!isStillAlive()) return
      currentProgress =
        kind === 'generating'
          ? Math.min(82, Math.max(currentProgress + 4, 55))
          : Math.min(80, currentProgress + 2)
      updateJob(appRoot, jobId, { status: 'processing', progress: currentProgress })
    })

    // c) downloading
    if (!isStillAlive()) return
    updateJob(appRoot, jobId, { status: 'downloading', progress: 85 })

    const { depthRemoteUrl, grayRemoteUrl, isGrayscaleOutput } = extractGradioVideoOutputs(
      outputs,
      gradioUrl,
      params,
    )
    if (!depthRemoteUrl) {
      throw new DepthCaptureError('Gradio complete 返回中未找到深度视频文件地址', 502, 'GRADIO_OUTPUT_EMPTY')
    }

    const savedDepth = await downloadGradioOutput(
      depthRemoteUrl,
      gradioUrl,
      appRoot,
      projectId,
      `depth-out-${jobId}`,
      hfToken,
      fetchFn,
      signal,
    )

    let grayVideoUrl = null
    const extraOwned = [savedDepth.filePath]
    if (grayRemoteUrl && grayRemoteUrl !== depthRemoteUrl) {
      const savedGray = await downloadGradioOutput(
        grayRemoteUrl,
        gradioUrl,
        appRoot,
        projectId,
        `depth-gray-${jobId}`,
        hfToken,
        fetchFn,
        signal,
      )
      grayVideoUrl = savedGray.url
      extraOwned.push(savedGray.filePath)
    } else if (isGrayscaleOutput) {
      grayVideoUrl = savedDepth.url
    }

    // d) done
    if (!isStillAlive()) return
    const finishedAt = new Date().toISOString()
    const { jobs } = loadJobsStore(appRoot)
    const cur = jobs.find((j) => j.id === jobId)
    const prevOwned = Array.isArray(cur?._ownedFiles) ? cur._ownedFiles : []
    updateJob(appRoot, jobId, {
      status: 'done',
      progress: 100,
      depthVideoUrl: savedDepth.url,
      grayVideoUrl,
      durationMs: Math.max(0, Date.now() - startedAtMs),
      error: null,
      finishedAt,
      _ownedFiles: [...new Set([...prevOwned, ...extraOwned])],
    })
  } catch (err) {
    if (!isStillAlive() || signal.aborted) return
    const finishedAt = new Date().toISOString()
    const message = err instanceof Error ? err.message : String(err)
    updateJob(appRoot, jobId, {
      status: 'failed',
      durationMs: Math.max(0, Date.now() - startedAtMs),
      error: message,
      finishedAt,
    })
  } finally {
    activeControllers.delete(jobId)
  }
}

// ---- 对外导出 API ----

/**
 * 获取深度捕捉配置；当 `probe=true` 时探测目标 Gradio Space 的 `/gradio_api/info`。
 */
export async function getDepthCaptureConfig(options = {}) {
  const hfToken = resolveHfToken(options?.hfToken || '')
  const shouldProbe = Boolean(options?.probe)
  const fetchFn = options?.fetchImpl || createGradioFetch(options?.proxy || '')
  const resolved = await resolveEffectiveGradioUrl({
    appRoot: options?.appRoot || process.cwd(),
    gradioUrl: options?.gradioUrl || '',
    localGradioUrl: options?.localGradioUrl || '',
    localProbeTimeoutMs: options?.localProbeTimeoutMs,
    fetchImpl: fetchFn,
  })
  const gradioUrl = resolved.gradioUrl

  const appRoot = options?.appRoot || process.cwd()
  const modelsStatus = getDepthModelsStatus(appRoot)
  const dwposeStatus = getDwposeModelsStatus(appRoot)
  const config = {
    gradioUrl,
    defaultGradioUrl: DEFAULT_DEPTH_GRADIO_URL,
    localGradioUrl: LOCAL_DEPTH_GRADIO_URL,
    gradioSource: resolved.source,
    localOnline: resolved.localOnline,
    endpoint: DEPTH_GRADIO_ENDPOINT,
    hasHfToken: Boolean(hfToken),
    models: modelsStatus.models,
    dwpose: dwposeStatus,
    defaults: {
      max_len: DEPTH_PARAM_LIMITS.max_len.default,
      target_fps: DEPTH_PARAM_LIMITS.target_fps.default,
      max_res: DEPTH_PARAM_LIMITS.max_res.default,
      grayscale: DEPTH_PARAM_LIMITS.grayscale.default,
      model: 'small',
    },
    limits: {
      max_len: { min: DEPTH_PARAM_LIMITS.max_len.min, max: DEPTH_PARAM_LIMITS.max_len.max },
      target_fps: { min: DEPTH_PARAM_LIMITS.target_fps.min, max: DEPTH_PARAM_LIMITS.target_fps.max },
      max_res: { min: DEPTH_PARAM_LIMITS.max_res.min, max: DEPTH_PARAM_LIMITS.max_res.max },
      maxUploadBytes: MAX_VIDEO_UPLOAD_BYTES,
    },
  }

  if (!shouldProbe) return config

  if ((resolved.source === 'local' || resolved.source === 'builtin') && resolved.localProbe) {
    return {
      ...config,
      probe: resolved.localProbe,
    }
  }

  const infoUrl = `${gradioUrl}/gradio_api/info`
  const t0 = Date.now()
  try {
    const res = await fetchFn(infoUrl, {
      method: 'GET',
      headers: {
        Accept: 'application/json',
        ...authHeadersFor(infoUrl, gradioUrl, hfToken),
      },
      signal: AbortSignal.timeout(Number(options?.timeoutMs) || PROBE_TIMEOUT_MS),
    })
    const latencyMs = Date.now() - t0
    if (!res.ok) {
      const snippet = await readErrorSnippet(res)
      return {
        ...config,
        probe: {
          ok: false,
          reachable: false,
          status: res.status,
          latencyMs,
          endpointFound: false,
          parameters: [],
          returns: [],
          error: `Gradio /gradio_api/info 返回 HTTP ${res.status}${snippet ? `：${snippet}` : ''}`,
        },
      }
    }
    const info = await res.json()
    const parsed = parseGradioInfo(info)
    return {
      ...config,
      probe: {
        ok: parsed.endpointFound,
        reachable: true,
        status: res.status,
        latencyMs,
        endpointFound: parsed.endpointFound,
        parameters: parsed.parameters,
        returns: parsed.returns,
        error: parsed.endpointFound ? null : `目标 Gradio 未暴露 ${DEPTH_GRADIO_ENDPOINT} 接口`,
      },
    }
  } catch (err) {
    return {
      ...config,
      probe: {
        ok: false,
        reachable: false,
        status: 0,
        latencyMs: Date.now() - t0,
        endpointFound: false,
        parameters: [],
        returns: [],
        error: err instanceof Error ? err.message : String(err),
      },
    }
  }
}

/**
 * 列出深度捕捉作业（默认按创建时间倒序；支持按 projectId 过滤）。
 */
export function listDepthCaptureJobs(appRoot, filter = {}) {
  const { jobs } = loadJobsStore(appRoot)
  const rawProjectId = filter?.projectId !== undefined ? String(filter.projectId || '').trim() : ''
  const filtered = rawProjectId ? jobs.filter((j) => j.projectId === rawProjectId) : jobs
  return filtered
    .slice()
    .sort((a, b) => Date.parse(b.createdAt || '') - Date.parse(a.createdAt || ''))
    .map(publicJobView)
}

/**
 * 查询单个深度捕捉作业详情；不存在返回 null。
 */
export function getDepthCaptureJob(appRoot, jobId) {
  const id = String(jobId || '').trim()
  if (!id) return null
  const { jobs } = loadJobsStore(appRoot)
  const found = jobs.find((j) => j.id === id)
  return found ? publicJobView(found) : null
}

/**
 * 创建深度捕捉作业并异步启动 Gradio 执行链路。
 */
export async function createDepthCaptureJob(appRoot, input = {}, options = {}) {
  const rawProjectId = String(input?.projectId || '').trim()
  let projectId = null
  if (rawProjectId) {
    try {
      projectId = safeProjectName(rawProjectId)
    } catch (err) {
      throw new DepthCaptureError(err instanceof Error ? err.message : `项目名不合法：${rawProjectId}`, 400, 'INVALID_PROJECT_ID')
    }
  }

  const hfToken = resolveHfToken(input?.hfToken || options?.hfToken || '')
  const params = normalizeDepthParams(input)
  const fetchFn = options?.fetchImpl || createGradioFetch(options?.proxy || '')
  let gradioUrl = BUILTIN_DEPTH_GRADIO_URL
  if (params.engine !== 'dwpose') {
    const resolved = await resolveEffectiveGradioUrl({
      appRoot,
      gradioUrl: input?.gradioUrl || options?.gradioUrl || '',
      localGradioUrl: options?.localGradioUrl || '',
      localProbeTimeoutMs: options?.localProbeTimeoutMs,
      fetchImpl: fetchFn,
    })
    gradioUrl = resolved.gradioUrl
  }

  const jobPrefix = params.engine === 'dwpose' ? 'pose' : 'dc'
  const jobId = `${jobPrefix}_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}`
  const sourceInfo = await prepareSourceVideo(appRoot, projectId, jobId, input, fetchFn)

  const startedAtMs = Date.now()
  const now = new Date(startedAtMs).toISOString()
  const record = {
    id: jobId,
    title: String(input?.title || '').trim() || null,
    engine: params.engine,
    projectId,
    status: 'queued',
    progress: 0,
    message: null,
    gradioUrl,
    params,
    sourceVideoUrl: sourceInfo.url,
    depthVideoUrl: null,
    poseVideoUrl: null,
    grayVideoUrl: null,
    durationMs: null,
    error: null,
    createdAt: now,
    updatedAt: now,
    finishedAt: null,
    _ownedFiles: sourceInfo.owned ? [sourceInfo.filePath] : [],
  }

  const { filePath, jobs } = loadJobsStore(appRoot)
  jobs.unshift(record)
  if (jobs.length > MAX_STORED_JOBS) {
    // 优先淘汰最旧的已结束任务
    for (let i = jobs.length - 1; i >= 0 && jobs.length > MAX_STORED_JOBS; i--) {
      if (!IN_FLIGHT_STATUSES.has(jobs[i].status)) {
        jobs.splice(i, 1)
      }
    }
  }
  persistJobs(filePath, jobs)

  // 异步执行，不阻塞创建响应；单测可通过 options.waitForCompletion 等待完成
  const runPromise = runDepthCaptureJob(appRoot, jobId, sourceInfo, {
    gradioUrl,
    hfToken,
    fetchFn,
    params,
    projectId,
    startedAtMs,
  })

  if (options?.waitForCompletion) {
    await runPromise
    return getDepthCaptureJob(appRoot, jobId)
  }

  return publicJobView(record)
}

/**
 * 删除深度捕捉作业（若仍在执行则中止请求；可选 deleteFiles 清理本次作业生成文件）。
 */
export function deleteDepthCaptureJob(appRoot, jobId, options = {}) {
  const id = String(jobId || '').trim()
  if (!id) return null
  const { filePath, jobs } = loadJobsStore(appRoot)
  const idx = jobs.findIndex((j) => j.id === id)
  if (idx < 0) return null

  const [removed] = jobs.splice(idx, 1)
  const ctrl = activeControllers.get(id)
  if (ctrl) {
    try {
      ctrl.abort()
    } catch {
      /* ignore */
    }
    activeControllers.delete(id)
  }
  persistJobs(filePath, jobs)

  if (options?.deleteFiles && Array.isArray(removed._ownedFiles)) {
    for (const f of removed._ownedFiles) {
      try {
        if (f && fs.existsSync(f)) fs.rmSync(f, { force: true })
      } catch {
        /* 清理单个文件失败不影响删除记录 */
      }
    }
  }

  return publicJobView(removed)
}

/**
 * 一键将已完成的深度/骨骼捕捉输出视频存入指定项目的视频素材库（`project.assets`），
 * 供画布分镜视频生成直接引用。
 */
export function saveDepthCaptureJobToProjectLibrary(appRoot, jobId, options = {}) {
  const id = String(jobId || '').trim()
  if (!id) throw new DepthCaptureError('缺少作业 ID', 400, 'MISSING_JOB_ID')

  const { jobs } = loadJobsStore(appRoot)
  const job = jobs.find((j) => j.id === id)
  if (!job) throw new DepthCaptureError('作业不存在', 404, 'JOB_NOT_FOUND')
  if (job.status !== 'done' || !job.depthVideoUrl) {
    throw new DepthCaptureError('作业尚未完成或缺少输出视频', 400, 'JOB_NOT_READY')
  }

  const rawProjectId = String(options?.projectId || job.projectId || '').trim()
  if (!rawProjectId) {
    throw new DepthCaptureError('请先打开一个项目再存入项目视频库', 400, 'MISSING_PROJECT_ID')
  }
  let projectId = ''
  try {
    projectId = safeProjectName(rawProjectId)
  } catch (err) {
    throw new DepthCaptureError(err instanceof Error ? err.message : `项目名不合法：${rawProjectId}`, 400, 'INVALID_PROJECT_ID')
  }

  const engine = job.engine || job.params?.engine || 'depth'
  const engineLabel = engine === 'dwpose' ? '骨骼姿态' : '深度视频'
  const baseTitle = String(options?.title || job.title || id).trim()
  const finalTitle = baseTitle.includes(engineLabel) ? baseTitle : `${baseTitle} · ${engineLabel}`

  let targetUrl = job.depthVideoUrl
  const srcFile = localFileForRef(appRoot, job.depthVideoUrl)
  if (!srcFile || !fs.existsSync(srcFile)) {
    throw new DepthCaptureError(`输出视频文件不存在：${job.depthVideoUrl}`, 404, 'OUTPUT_FILE_NOT_FOUND')
  }

  // 若产物尚未在目标项目目录中，则复制一份持久化到项目 assets/
  const expectedPrefix = `/project-assets/${encodeURIComponent(projectId)}/`
  if (!String(targetUrl).startsWith(expectedPrefix)) {
    const buf = fs.readFileSync(srcFile)
    const saved = saveProjectMedia(appRoot, projectId, buf, {
      ext: 'mp4',
      prefix: engine === 'dwpose' ? 'dwpose' : 'depth',
    })
    targetUrl = saved.url
  }

  const asset = {
    kind: 'video',
    title: finalTitle,
    url: targetUrl,
    note: engine === 'dwpose' ? '离线 DWPose 骨骼姿态视频（可直接拖入分镜视频参考）' : '离线深度捕捉视频（可直接拖入分镜视频参考）',
  }

  // 同步写入项目数据库 assets（若项目存在且未重复）
  try {
    const proj = readProject(appRoot, projectId)
    if (proj && typeof proj === 'object') {
      const assets = Array.isArray(proj.assets) ? [...proj.assets] : []
      if (!assets.some((a) => a && a.url === targetUrl)) {
        assets.unshift(asset)
        writeProject(appRoot, projectId, { ...proj, assets })
      }
    }
  } catch {
    /* 写入项目库失败时不阻断返回 asset，前端仍可通过 onAddAssetCard 同步 */
  }

  return {
    projectId,
    engine,
    asset,
  }
}
