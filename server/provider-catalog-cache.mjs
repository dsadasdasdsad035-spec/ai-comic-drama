/**
 * 渠道全量模型动态拉取、内存 + 磁盘 TTL 缓存、后台异步刷新（SWR）与合并去重。
 *
 * 设计要点：
 * 1. 仅对「已启用且配置了有效 Key」的渠道拉取真实上游全量模型，未配 Key 渠道绝不输出假模型。
 * 2. 复用 server/apimart.mjs 的 fetchCatalog / mapCatalogEntry；同时支持 openai / deepseek /
 *    ark / ark-plan / minimax / elevenlabs 等兼容渠道的目录拉取与能力推断。
 * 3. 仅将 runtime === 'ready' 且具备有效能力的模型纳入下拉候选；并自动补齐合并所需字段。
 * 4. 内存 + 磁盘持久化（不落任何明文 apiKey，仅保存单向哈希指纹）：
 *    - 缓存命中未过期：0ms 直接返回，不发上游请求；
 *    - 缓存过期：立即返回上次成功缓存不阻塞首屏，同时后台异步刷新（inFlight 去重）；
 *    - 首次冷启动无缓存：短超时等待（默认 2500ms），超时立即安全返回空/已有缓存，后台继续拉取；
 *    - 上游失败或超时：安全回落上次成功缓存，记录短退避防止雪崩。
 */
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import {
  fetchCatalog as fetchApimartCatalog,
  mapCatalogEntry as mapApimartCatalogEntry,
  resolveBaseUrl as resolveApimartBaseUrl,
  videoFamilyFor,
} from './apimart.mjs'
import { getApimartFetch, getExternalFetch } from './apimart-network.mjs'
import { isProviderEnabled } from './model-meta.mjs'

const DEFAULT_TTL_MS = 10 * 60 * 1000
const DEFAULT_FIRST_FETCH_WAIT_MS = 2_500
const DEFAULT_FORCE_REFRESH_WAIT_MS = 3_500
const DEFAULT_UPSTREAM_TIMEOUT_MS = 15_000
const DEFAULT_FAILURE_BACKOFF_MS = 30_000
const CACHE_SCHEMA_VERSION = 1

const SUPPORTED_CATALOG_KINDS = new Set([
  'apimart',
  'openai',
  'ark',
  'ark-plan',
  'minimax',
  'elevenlabs',
  'volc-tts',
])

const VALID_CAPS = new Set([
  'text',
  'textPro',
  'vision',
  'videoVision',
  'image',
  'view',
  'video',
  'videoRef',
  'audio',
  'music',
])

function readPositiveIntEnv(name, fallback) {
  const raw = Number(process.env[name])
  return Number.isFinite(raw) && raw > 0 ? Math.floor(raw) : fallback
}

function isLoopbackUrl(url) {
  try {
    const h = new URL(String(url)).hostname.toLowerCase()
    return h === '127.0.0.1' || h === 'localhost' || h === '::1' || h === '[::1]'
  } catch {
    return false
  }
}

function selectFetchForUrl(url, kind, customFetch) {
  if (typeof customFetch === 'function') return customFetch
  // 回环地址（如本地 mock / 自建本地服务）直连，不走系统代理
  if (isLoopbackUrl(url)) return globalThis.fetch
  if (kind === 'apimart') return getApimartFetch()
  return getExternalFetch()
}

function hashFingerprint(provider, apiKey) {
  const kind = String(provider?.kind || '').trim().toLowerCase()
  const baseUrl =
    kind === 'apimart'
      ? resolveApimartBaseUrl(provider?.baseUrl)
      : String(provider?.baseUrl || '').trim().replace(/\/+$/, '')
  const keyHash = crypto.createHash('sha256').update(String(apiKey || '')).digest('hex').slice(0, 16)
  return crypto
    .createHash('sha256')
    .update(`${kind}|${baseUrl}|${keyHash}`)
    .digest('hex')
    .slice(0, 24)
}

function normalizeTags(raw) {
  const list = Array.isArray(raw?.capability_tags)
    ? raw.capability_tags
    : Array.isArray(raw?.tags)
      ? raw.tags
      : Array.isArray(raw?.capabilities)
        ? raw.capabilities
        : Array.isArray(raw?.modalities)
          ? raw.modalities
          : []
  return list
    .map((t) => (typeof t === 'string' ? t : String(t?.name ?? t?.id ?? '')))
    .map((t) => t.trim())
    .filter(Boolean)
}

function providerAllowsCapGroup(provider, group) {
  const caps = Array.isArray(provider?.caps) && provider.caps.length ? provider.caps : null
  if (!caps) return true
  if (group === 'chat') return caps.includes('text')
  if (group === 'image') return caps.includes('image')
  if (group === 'video') return caps.includes('video')
  if (group === 'audio') return caps.includes('audio')
  return true
}

function inferGenericCategory(id, raw, provider) {
  const explicit = String(raw?.category || raw?.type || '').trim().toLowerCase()
  if (['chat', 'text', 'llm', 'completion'].includes(explicit)) return 'chat'
  if (['image', 'img', 'image_generation'].includes(explicit)) return 'image'
  if (['video', 'video_generation'].includes(explicit)) return 'video'
  if (['audio', 'tts', 'speech', 'music'].includes(explicit)) return 'audio'

  const s = String(id || '').toLowerCase()
  if (/seedream|imagen|flux|gpt-image|dall-e|nano-banana|qwen-image|midjourney|z-image|mai-image|hy-image|ideogram|sdxl|grok-imagine.*image|wan[\d.]*-image/.test(s)) {
    return 'image'
  }
  if (/seedance|(^|-)veo|kling|hailuo|pixverse|vidu|skyreels|happyhorse|wan[\d.]*-?(t2v|i2v|video)|sora|runway|luma|video-01|minimax-video|grok-imagine.*video|flux.*video/.test(s)) {
    return 'video'
  }
  if (/tts|whisper|suno|lyria|flowmusic|flow-music|music|speech-|audio|eleven_/.test(s)) {
    return 'audio'
  }
  if (/gpt|claude|gemini|deepseek|qwen|kimi|glm|llama|mistral|doubao|moonshot|minimax|abab|yi-|o1|o3|o4|grok/.test(s)) {
    return 'chat'
  }

  // 无法从模型 ID 推断时，按渠道本身声明的能力兜底，保证中转站自定义模型与方舟 ep- 接入点可见
  const kind = String(provider?.kind || '').toLowerCase()
  if (kind === 'elevenlabs' || kind === 'volc-tts') return 'audio'
  const pCaps = Array.isArray(provider?.caps) ? provider.caps : []
  if (pCaps.includes('text') || !pCaps.length) return 'chat'
  if (pCaps.includes('image')) return 'image'
  if (pCaps.includes('video')) return 'video'
  if (pCaps.includes('audio')) return 'audio'
  return 'unknown'
}

/**
 * 将通用 OpenAI / Ark / MiniMax / ElevenLabs 等渠道的单条目录对象映射为标准 CatalogEntry。
 */
export function mapProviderCatalogEntry(raw, provider) {
  const kind = String(provider?.kind || '').trim().toLowerCase()
  if (kind === 'apimart') {
    const mapped = mapApimartCatalogEntry(raw)
    if (!mapped) return null
    if (mapped.category === 'video' && mapped.runtime === 'ready') {
      const family = videoFamilyFor(mapped.id)
      const features = {
        ...(mapped.features || {}),
        firstFrame: true,
        lastFrame: true,
        textToVideo: true,
        ...(family === 'seedance-2.5' ? { videoRef: true, audioOut: true } : {}),
      }
      return { ...mapped, features }
    }
    return mapped
  }

  const id = String(raw?.id ?? raw?.model_id ?? raw?.model ?? '').trim()
  if (!id) return null
  const label = String(raw?.name || raw?.label || '').trim() || id
  const tags = normalizeTags(raw)
  const lowerId = id.toLowerCase()
  const lowerTags = tags.join(' ').toLowerCase()

  // 嵌入/审核/重排/语音转写等非创作生成运行时模型，标记 catalog-only
  if (
    /embedding|moderation|rerank|bge-|whisper|transcri|asr|realtime/.test(lowerId) ||
    /embedding|moderation|rerank|whisper|transcri|asr/.test(lowerTags)
  ) {
    return {
      id,
      label,
      category: 'unknown',
      tags,
      suggestedCaps: [],
      runtime: 'catalog-only',
      reason: '嵌入/审核/转写模型，当前版本未接入',
    }
  }

  // ElevenLabs 专有模型结构
  if (kind === 'elevenlabs') {
    if (raw?.can_do_text_to_speech === false) {
      return {
        id,
        label,
        category: 'audio',
        tags,
        suggestedCaps: [],
        runtime: 'catalog-only',
        reason: '不支持文本转语音',
      }
    }
    return {
      id,
      label,
      category: 'audio',
      tags,
      suggestedCaps: ['audio'],
      runtime: 'ready',
      features: { audioOut: true },
    }
  }

  const category = inferGenericCategory(id, raw, provider)

  if (category === 'chat') {
    if (!providerAllowsCapGroup(provider, 'chat')) {
      return {
        id,
        label,
        category,
        tags,
        suggestedCaps: [],
        runtime: 'catalog-only',
        reason: '当前渠道未开启文本能力',
      }
    }
    const caps = ['text', 'textPro']
    // Agent Plan (/api/plan/v3) 不解析 image_url，不自动标记 vision
    const visionFromMeta =
      kind !== 'ark-plan' &&
      (raw?.vision === true ||
        raw?.capabilities?.vision === true ||
        /vision|image|multimodal|多模态|图像|vl\b|-vl-/.test(`${lowerId} ${lowerTags}`) ||
        /gpt-4o|gpt-4\.1|gpt-5|claude-3|claude-4|claude-sonnet-4|claude-opus-4|gemini|doubao-1\.5-vision|doubao-seed-1\.6|doubao-seed-2/.test(lowerId))
    const videoInput =
      kind !== 'ark-plan' &&
      (raw?.videoInput === true ||
        raw?.capabilities?.video === true ||
        /video.?vision|video.?input|gemini/.test(`${lowerId} ${lowerTags}`))
    if (visionFromMeta) caps.push('vision')
    if (videoInput) caps.push('videoVision')
    const features = {}
    if (visionFromMeta) features.vision = true
    if (videoInput) features.videoInput = true
    return {
      id,
      label,
      category,
      tags,
      suggestedCaps: caps,
      runtime: 'ready',
      ...(Object.keys(features).length ? { features } : {}),
    }
  }

  if (category === 'image') {
    if (!providerAllowsCapGroup(provider, 'image')) {
      return {
        id,
        label,
        category,
        tags,
        suggestedCaps: [],
        runtime: 'catalog-only',
        reason: '当前渠道未开启图像能力',
      }
    }
    const multiRef =
      kind === 'ark' ||
      kind === 'ark-plan' ||
      /seedream|edit|i2i|image to image|reference|图生图|参考|编辑/.test(`${lowerId} ${lowerTags}`)
    return {
      id,
      label,
      category,
      tags,
      suggestedCaps: ['image', 'view'],
      runtime: 'ready',
      features: { imageRef: multiRef ? 'multi' : 'none' },
    }
  }

  if (category === 'video') {
    if (!providerAllowsCapGroup(provider, 'video')) {
      return {
        id,
        label,
        category,
        tags,
        suggestedCaps: [],
        runtime: 'catalog-only',
        reason: '当前渠道未开启视频能力',
      }
    }
    const isSeedance25 = /seedance[-_ ]?v?2[.\-_ ]?5/.test(lowerId)
    const isSeedance20 = /seedance[-_ ]?v?2[.\-_ ]?0/.test(lowerId)
    const isLiteI2v = /seedance.*lite.*i2v|i2v/.test(lowerId)
    const suggestedCaps = isLiteI2v ? ['video', 'videoRef'] : ['video']
    const features = {
      firstFrame: true,
      textToVideo: true,
      ...(isSeedance25 ? { lastFrame: true, videoRef: true, audioOut: true } : {}),
    }
    return {
      id,
      label,
      category,
      tags,
      suggestedCaps,
      runtime: 'ready',
      ...(isSeedance25 || isSeedance20 ? { supportsVideoRef: true } : {}),
      ...(isSeedance25 && kind === 'ark' ? { videoRefTaskType: 'reference' } : {}),
      features,
    }
  }

  if (category === 'audio') {
    if (!providerAllowsCapGroup(provider, 'audio')) {
      return {
        id,
        label,
        category,
        tags,
        suggestedCaps: [],
        runtime: 'catalog-only',
        reason: '当前渠道未开启音频能力',
      }
    }
    if (/flowmusic|flow-music/.test(lowerId)) {
      return {
        id,
        label,
        category,
        tags,
        suggestedCaps: ['audio', 'music'],
        runtime: 'ready',
        features: { music: true },
      }
    }
    if (/^(?:suno|ai-music)(?:[-_. ]v?6(?:\.1|-1)?(?:[-_. ](?:wild|mini))?)?$/i.test(lowerId)) {
      return {
        id,
        label,
        category,
        tags,
        suggestedCaps: ['audio', 'music'],
        runtime: 'ready',
        features: { music: true, sfx: true, lyrics: true },
      }
    }
    if (/music|suno|lyria/.test(lowerId)) {
      return {
        id,
        label,
        category,
        tags,
        suggestedCaps: ['audio'],
        runtime: 'catalog-only',
        reason: '音乐模型，当前版本未接入',
      }
    }
    return {
      id,
      label,
      category,
      tags,
      suggestedCaps: ['audio'],
      runtime: 'ready',
      features: { audioOut: true },
    }
  }

  return {
    id,
    label,
    category: 'unknown',
    tags,
    suggestedCaps: [],
    runtime: 'catalog-only',
    reason: '无法映射到当前能力',
  }
}

/**
 * 拉取单个渠道的上游模型目录（返回标准 CatalogEntry[]，含 ready 与 catalog-only）。
 */
export async function fetchProviderCatalogEntries(
  provider,
  { apiKey, timeoutMs = DEFAULT_UPSTREAM_TIMEOUT_MS, fetchImpl, signal } = {},
) {
  const kind = String(provider?.kind || '').trim().toLowerCase()
  const key = String(apiKey || '').trim()
  if (!key) {
    const err = new Error('这个渠道还没有配置 API Key')
    err.kind = 'no-key'
    err.status = 400
    throw err
  }
  if (!SUPPORTED_CATALOG_KINDS.has(kind)) {
    const err = new Error(`渠道协议 ${kind || 'unknown'} 暂不支持模型目录同步`)
    err.kind = 'unsupported'
    err.status = 400
    throw err
  }

  if (kind === 'apimart') {
    const baseUrl = resolveApimartBaseUrl(provider?.baseUrl)
    const rawEntries = await fetchApimartCatalog({
      baseUrl,
      apiKey: key,
      timeoutMs,
      signal,
      fetchImpl: selectFetchForUrl(`${baseUrl}/models?expand=category`, 'apimart', fetchImpl),
    })
    return rawEntries.map((entry) => {
      if (entry.category === 'video' && entry.runtime === 'ready') {
        const family = videoFamilyFor(entry.id)
        return {
          ...entry,
          features: {
            ...(entry.features || {}),
            firstFrame: true,
            lastFrame: true,
            textToVideo: true,
            ...(family === 'seedance-2.5' ? { videoRef: true, audioOut: true } : {}),
          },
        }
      }
      return entry
    })
  }

  const base = String(provider?.baseUrl || '').trim().replace(/\/+$/, '')
  if (!/^https?:\/\//i.test(base)) {
    const err = new Error('渠道 Base URL 无效，必须以 http(s):// 开头')
    err.kind = 'config'
    err.status = 400
    throw err
  }

  const endpoint = kind === 'elevenlabs' ? `${base}/v1/models` : `${base}/models`
  const headers =
    kind === 'elevenlabs'
      ? { 'xi-api-key': key }
      : { Authorization: `Bearer ${key}` }

  const ctrl = new AbortController()
  let timedOut = false
  const onParentAbort = () => ctrl.abort()
  if (signal?.aborted) ctrl.abort()
  else signal?.addEventListener('abort', onParentAbort, { once: true })
  const timer = setTimeout(() => {
    timedOut = true
    ctrl.abort()
  }, timeoutMs)
  timer.unref?.()

  try {
    const doFetch = selectFetchForUrl(endpoint, kind, fetchImpl)
    const res = await doFetch(endpoint, {
      method: 'GET',
      headers,
      signal: ctrl.signal,
    })
    const text = await res.text()
    if (!res.ok) {
      const err = new Error(`目录拉取失败（HTTP ${res.status}）${text ? `: ${text.slice(0, 200)}` : ''}`)
      err.status = res.status
      err.kind = res.status === 401 || res.status === 403 ? 'auth' : res.status === 402 ? 'billing' : 'api'
      throw err
    }
    let parsed
    try {
      parsed = JSON.parse(text || '{}')
    } catch {
      const err = new Error('渠道返回了非 JSON 目录响应')
      err.kind = 'api'
      err.status = res.status
      throw err
    }
    const list = Array.isArray(parsed)
      ? parsed
      : Array.isArray(parsed?.data)
        ? parsed.data
        : Array.isArray(parsed?.models)
          ? parsed.models
          : Array.isArray(parsed?.data?.models)
            ? parsed.data.models
            : null
    if (!list) {
      const err = new Error('目录响应缺少模型数组')
      err.kind = 'api'
      err.status = res.status
      throw err
    }
    const seenIds = new Set()
    const out = []
    for (const item of list) {
      const mapped = mapProviderCatalogEntry(item, provider)
      if (!mapped) continue
      const dedupKey = mapped.id.toLowerCase()
      if (seenIds.has(dedupKey)) continue
      seenIds.add(dedupKey)
      out.push(mapped)
    }
    return out
  } catch (e) {
    if (e?.name === 'AbortError') {
      const err = new Error(timedOut ? '目录拉取超时' : '目录拉取已取消')
      err.kind = timedOut ? 'timeout' : 'cancelled'
      throw err
    }
    throw e
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', onParentAbort)
  }
}

export function makeCatalogModelKey(providerId, modelId) {
  const pid = String(providerId || '').trim().toLowerCase()
  const mid = String(modelId || '').trim().toLowerCase()
  return `catalog-${pid}-${mid}`.replace(/[^a-z0-9_-]+/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '')
}

/**
 * 将标准 CatalogEntry[] 中 runtime === 'ready' 的条目转换为应用内 ModelEntry[]。
 */
export function catalogEntriesToModelEntries(provider, entries) {
  const providerId = String(provider?.id || '').trim()
  if (!providerId || !Array.isArray(entries)) return []
  const kind = String(provider?.kind || '').trim().toLowerCase()
  const out = []
  const seenKeys = new Set()
  const seenModels = new Set()

  for (const e of entries) {
    if (!e || e.runtime !== 'ready') continue
    const modelId = String(e.id || '').trim()
    if (!modelId) continue
    const modelNorm = modelId.toLowerCase()
    if (seenModels.has(modelNorm)) continue
    const caps = Array.isArray(e.suggestedCaps)
      ? [...new Set(e.suggestedCaps.filter((c) => VALID_CAPS.has(c)))]
      : []
    if (!caps.length) continue
    seenModels.add(modelNorm)

    const baseKey = makeCatalogModelKey(providerId, modelId)
    let key = baseKey
    let seq = 2
    while (seenKeys.has(key)) key = `${baseKey}-${seq++}`
    seenKeys.add(key)

    const lowerId = modelNorm
    const isSeedance25 =
      caps.includes('video') &&
      (videoFamilyFor(modelId) === 'seedance-2.5' || /seedance[-_ ]?v?2[.\-_ ]?5/.test(lowerId))
    const isSeedance20 = caps.includes('video') && /seedance[-_ ]?v?2[.\-_ ]?0/.test(lowerId)
    const supportsVideoRef = Boolean(e.supportsVideoRef || e.features?.videoRef || isSeedance25 || isSeedance20)
    const videoRefTaskType =
      e.videoRefTaskType === 'reference' || (isSeedance25 && kind === 'ark') ? 'reference' : undefined

    const features = e.features && typeof e.features === 'object' ? { ...e.features } : undefined
    if (isSeedance25) {
      const f = features ? { ...features } : {}
      f.firstFrame = true
      f.lastFrame = true
      f.videoRef = true
      f.audioOut = true
      f.textToVideo = true
      out.push({
        key,
        label: String(e.label || modelId),
        cap: caps[0],
        caps,
        provider: providerId,
        model: modelId,
        source: 'catalog',
        runtime: 'ready',
        supportsVideoRef: true,
        ...(videoRefTaskType ? { videoRefTaskType } : {}),
        features: f,
        catalogSynced: true,
      })
      continue
    }

    out.push({
      key,
      label: String(e.label || modelId),
      cap: caps[0],
      caps,
      provider: providerId,
      model: modelId,
      source: 'catalog',
      runtime: 'ready',
      ...(supportsVideoRef ? { supportsVideoRef: true } : {}),
      ...(videoRefTaskType ? { videoRefTaskType } : {}),
      ...(features && Object.keys(features).length ? { features } : {}),
      catalogSynced: true,
    })
  }
  return out
}

/**
 * 将用户持久化模型与渠道动态同步全量模型合并去重：
 * - 用户手动/显式持久化模型优先保留其 key / label / note / thinking 等配置；
 * - 同一 (provider, model) 不重复输出；
 * - 动态模型若存在 key 冲突自动追加数字后缀。
 */
export function mergePersistedAndCatalogModels(persistedModels, catalogModels) {
  const persisted = Array.isArray(persistedModels) ? persistedModels : []
  const synced = Array.isArray(catalogModels) ? catalogModels : []

  const syncedByPair = new Map()
  for (const cm of synced) {
    const pair = `${String(cm.provider || '').trim()}::${String(cm.model || '').trim().toLowerCase()}`
    if (!syncedByPair.has(pair)) syncedByPair.set(pair, cm)
  }

  const out = []
  const seenKeys = new Set()
  const seenPairs = new Set()

  for (const pm of persisted) {
    if (!pm || typeof pm !== 'object') continue
    const key = String(pm.key || '').trim()
    const provider = String(pm.provider || '').trim()
    const model = String(pm.model || '').trim()
    if (!key) continue
    const pair = provider && model ? `${provider}::${model.toLowerCase()}` : ''
    if (seenKeys.has(key)) continue
    seenKeys.add(key)
    if (pair) seenPairs.add(pair)

    const matchedCatalog = pair ? syncedByPair.get(pair) : undefined
    if (matchedCatalog && !pm.features && matchedCatalog.features) {
      out.push({ ...pm, features: { ...matchedCatalog.features } })
    } else {
      out.push({ ...pm })
    }
  }

  for (const cm of synced) {
    if (!cm || typeof cm !== 'object') continue
    const provider = String(cm.provider || '').trim()
    const model = String(cm.model || '').trim()
    if (!provider || !model) continue
    const pair = `${provider}::${model.toLowerCase()}`
    if (seenPairs.has(pair)) continue
    seenPairs.add(pair)

    let key = String(cm.key || makeCatalogModelKey(provider, model))
    const baseKey = key
    let seq = 2
    while (seenKeys.has(key)) key = `${baseKey}-${seq++}`
    seenKeys.add(key)
    out.push({ ...cm, key })
  }

  return out
}

function resolveDefaultCacheFile(getRootDir) {
  const explicit = String(process.env.SB_MODEL_CATALOG_CACHE_PATH || '').trim()
  if (explicit) return explicit
  const stateRoot = String(process.env.SB_STATE_ROOT || '').trim()
  if (stateRoot) return path.join(stateRoot, 'provider-models-cache.json')
  const rootDir = typeof getRootDir === 'function' ? String(getRootDir() || '').trim() : ''
  return path.join(rootDir || process.cwd(), 'data', 'provider-models-cache.json')
}

function waitWithTimeout(promise, ms) {
  if (!Number.isFinite(ms) || ms <= 0) return Promise.resolve('timeout')
  return new Promise((resolve) => {
    let settled = false
    const timer = setTimeout(() => {
      if (settled) return
      settled = true
      resolve('timeout')
    }, ms)
    timer.unref?.()
    promise.then(
      () => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        resolve('done')
      },
      () => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        resolve('error')
      },
    )
  })
}

/**
 * 创建多渠道模型目录缓存管理器（内存 + 磁盘 JSON 持久化 + SWR 后台刷新）。
 */
export function createProviderCatalogCache({
  getRootDir,
  getCacheFilePath,
  resolveApiKey,
  fetchImpl,
  ttlMs,
  firstFetchWaitMs,
  forceRefreshWaitMs,
  upstreamTimeoutMs,
  failureBackoffMs,
  nowFn = () => Date.now(),
} = {}) {
  /** @type {Map<string, { providerId: string, fingerprint: string, fetchedAt: number, entries: any[], models: any[] }>} */
  const memory = new Map()
  /** @type {Map<string, { at: number, fingerprint: string, message: string }>} */
  const failures = new Map()
  /** @type {Map<string, { fingerprint: string, promise: Promise<void> }>} */
  const inFlight = new Map()
  let loadedPath = ''

  const currentCachePath = () => {
    if (typeof getCacheFilePath === 'function') {
      const p = String(getCacheFilePath() || '').trim()
      if (p) return p
    }
    return resolveDefaultCacheFile(getRootDir)
  }

  const effectiveTtlMs = () =>
    ttlMs ?? readPositiveIntEnv('SB_MODEL_CATALOG_TTL_MS', DEFAULT_TTL_MS)
  const effectiveFirstWaitMs = () =>
    firstFetchWaitMs ?? readPositiveIntEnv('SB_MODEL_CATALOG_FIRST_TIMEOUT_MS', DEFAULT_FIRST_FETCH_WAIT_MS)
  const effectiveForceWaitMs = () =>
    forceRefreshWaitMs ?? readPositiveIntEnv('SB_MODEL_CATALOG_FORCE_TIMEOUT_MS', DEFAULT_FORCE_REFRESH_WAIT_MS)
  const effectiveUpstreamTimeoutMs = () =>
    upstreamTimeoutMs ?? readPositiveIntEnv('SB_MODEL_CATALOG_UPSTREAM_TIMEOUT_MS', DEFAULT_UPSTREAM_TIMEOUT_MS)
  const effectiveBackoffMs = () =>
    failureBackoffMs ?? readPositiveIntEnv('SB_MODEL_CATALOG_FAILURE_BACKOFF_MS', DEFAULT_FAILURE_BACKOFF_MS)

  function ensureDiskLoaded() {
    const file = currentCachePath()
    if (loadedPath === file) return
    loadedPath = file
    memory.clear()
    failures.clear()
    try {
      if (!fs.existsSync(file)) return
      const raw = fs.readFileSync(file, 'utf8')
      const parsed = JSON.parse(raw || '{}')
      const providersObj = parsed?.providers && typeof parsed.providers === 'object' ? parsed.providers : {}
      for (const [providerId, rec] of Object.entries(providersObj)) {
        if (!rec || typeof rec !== 'object') continue
        const fetchedAt = Number(rec.fetchedAt) || 0
        const fingerprint = String(rec.fingerprint || '')
        const entries = Array.isArray(rec.entries) ? rec.entries : []
        const models = Array.isArray(rec.models) ? rec.models : []
        if (!fingerprint || !models.length) continue
        memory.set(providerId, {
          providerId,
          fingerprint,
          fetchedAt,
          entries,
          models: models.map((m) => ({ ...m, catalogSynced: true })),
        })
      }
    } catch {
      /* 磁盘缓存损坏或不可读时安全忽略，等待下一次拉取重建 */
    }
  }

  function persistDiskSafe() {
    const file = currentCachePath()
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true })
      const providersObj = {}
      for (const [providerId, rec] of memory.entries()) {
        providersObj[providerId] = {
          providerId,
          fingerprint: rec.fingerprint,
          fetchedAt: rec.fetchedAt,
          entries: rec.entries,
          models: rec.models.map(({ catalogSynced: _ignored, ...rest }) => rest),
        }
      }
      const payload = JSON.stringify(
        {
          version: CACHE_SCHEMA_VERSION,
          updatedAt: nowFn(),
          providers: providersObj,
        },
        null,
        2,
      )
      const tmp = `${file}.${process.pid}.${Math.random().toString(36).slice(2, 8)}.tmp`
      fs.writeFileSync(tmp, payload, 'utf8')
      fs.renameSync(tmp, file)
    } catch {
      /* 只读磁盘或无写权限时忽略，仍保留内存缓存 */
    }
  }

  function startRefresh(provider, apiKey, fingerprint) {
    const providerId = String(provider?.id || '').trim()
    if (!providerId) return Promise.resolve()
    const existing = inFlight.get(providerId)
    if (existing && existing.fingerprint === fingerprint) {
      return existing.promise
    }
    const task = (async () => {
      try {
        const entries = await fetchProviderCatalogEntries(provider, {
          apiKey,
          timeoutMs: effectiveUpstreamTimeoutMs(),
          fetchImpl,
        })
        const models = catalogEntriesToModelEntries(provider, entries)
        memory.set(providerId, {
          providerId,
          fingerprint,
          fetchedAt: nowFn(),
          entries,
          models,
        })
        failures.delete(providerId)
        persistDiskSafe()
      } catch (e) {
        failures.set(providerId, {
          at: nowFn(),
          fingerprint,
          message: String(e?.message || e || '目录刷新失败'),
        })
      } finally {
        const cur = inFlight.get(providerId)
        if (cur && cur.promise === task) {
          inFlight.delete(providerId)
        }
      }
    })()
    inFlight.set(providerId, { fingerprint, promise: task })
    return task
  }

  function getActiveProviderCredential(provider) {
    if (!provider || typeof provider !== 'object') return ''
    if (!isProviderEnabled(provider)) return ''
    const kind = String(provider.kind || '').trim().toLowerCase()
    if (!SUPPORTED_CATALOG_KINDS.has(kind)) return ''
    const key = typeof resolveApiKey === 'function' ? String(resolveApiKey(provider) || '').trim() : String(provider.apiKey || '').trim()
    return key
  }

  /**
   * 同步读取所有已配有效 Key 渠道当前缓存的可用模型（不发网络请求；首次调用会懒加载磁盘缓存）。
   */
  function getCachedModelsSync(providers) {
    ensureDiskLoaded()
    const list = Array.isArray(providers) ? providers : []
    const out = []
    for (const p of list) {
      const key = getActiveProviderCredential(p)
      if (!key) continue
      const rec = memory.get(p.id)
      if (!rec || !Array.isArray(rec.models) || !rec.models.length) continue
      const fp = hashFingerprint(p, key)
      // 同一渠道即使正在刷新新指纹，若尚未拉回新数据，允许仅在指纹一致时输出（换 Key 时不串号）
      if (rec.fingerprint !== fp) continue
      for (const m of rec.models) {
        out.push({ ...m, catalogSynced: true })
      }
    }
    return out
  }

  /**
   * 同步渠道目录（供 GET /api/settings、GET /api/models、GET /api/bots/options 调用）：
   * - 未过期命中：0 网络开销直接返回；
   * - 过期命中（SWR）：立即返回上次成功缓存，同时后台异步刷新；
   * - 首次冷启动（无缓存）：并发拉取并等待短超时（默认 2500ms），超时不阻塞首屏，后台继续完成。
   */
  async function syncProviders(providers, { force = false, waitMs } = {}) {
    ensureDiskLoaded()
    const list = Array.isArray(providers) ? providers : []
    const now = nowFn()
    const ttl = effectiveTtlMs()
    const backoff = effectiveBackoffMs()
    const blockingTasks = []

    for (const p of list) {
      const key = getActiveProviderCredential(p)
      if (!key) continue
      const fp = hashFingerprint(p, key)
      const rec = memory.get(p.id)
      const matched = Boolean(rec && rec.fingerprint === fp)

      if (!force && matched && now - rec.fetchedAt < ttl) {
        continue
      }

      if (!force) {
        const fail = failures.get(p.id)
        if (fail && fail.fingerprint === fp && now - fail.at < backoff) {
          continue
        }
      }

      const task = startRefresh(p, key, fp)
      // 1) 强制刷新：等待短超时让保存/刷新后立即看到最新全量模型
      // 2) 首次冷启动（无匹配缓存）：等待短超时；有过期缓存时完全不阻塞首屏（SWR 后台刷新）
      if (force || !matched) {
        blockingTasks.push(task)
      }
    }

    if (blockingTasks.length > 0) {
      const timeout = waitMs !== undefined ? waitMs : force ? effectiveForceWaitMs() : effectiveFirstWaitMs()
      await waitWithTimeout(Promise.allSettled(blockingTasks), timeout)
    }

    return getCachedModelsSync(list)
  }

  /**
   * 手动刷新单个渠道目录成功后写入内存 + 磁盘缓存。
   */
  function setProviderEntries(provider, apiKey, entries) {
    ensureDiskLoaded()
    const providerId = String(provider?.id || '').trim()
    const key = String(apiKey || '').trim()
    if (!providerId || !key) return []
    const fp = hashFingerprint(provider, key)
    const models = catalogEntriesToModelEntries(provider, entries)
    memory.set(providerId, {
      providerId,
      fingerprint: fp,
      fetchedAt: nowFn(),
      entries: Array.isArray(entries) ? entries : [],
      models,
    })
    failures.delete(providerId)
    persistDiskSafe()
    return models
  }

  /**
   * 渠道配置保存后：清理已删除/禁用/清空 Key 渠道的缓存，并对新增或配置变更的有 Key 渠道立即刷新。
   */
  async function refreshAfterSettingsSave(prevProviders, nextProviders, { waitMs } = {}) {
    ensureDiskLoaded()
    const nextList = Array.isArray(nextProviders) ? nextProviders : []
    const prevMap = new Map((Array.isArray(prevProviders) ? prevProviders : []).map((p) => [p.id, p]))
    const activeIds = new Set()
    const toForceRefresh = []
    let removedAny = false

    for (const p of nextList) {
      const key = getActiveProviderCredential(p)
      if (!key) {
        if (memory.delete(p.id)) removedAny = true
        failures.delete(p.id)
        continue
      }
      activeIds.add(p.id)
      const nextFp = hashFingerprint(p, key)
      const prev = prevMap.get(p.id)
      const prevKey = prev ? getActiveProviderCredential(prev) : ''
      const prevFp = prev && prevKey ? hashFingerprint(prev, prevKey) : ''
      const rec = memory.get(p.id)
      // 新增渠道、Key/baseUrl 变化、或尚无匹配缓存时立即强制刷新
      if (!prev || prevFp !== nextFp || !rec || rec.fingerprint !== nextFp) {
        toForceRefresh.push(p)
      }
    }

    for (const id of [...memory.keys()]) {
      if (!activeIds.has(id)) {
        memory.delete(id)
        failures.delete(id)
        removedAny = true
      }
    }
    if (removedAny) persistDiskSafe()

    if (toForceRefresh.length > 0) {
      await syncProviders(toForceRefresh, {
        force: true,
        waitMs: waitMs !== undefined ? waitMs : effectiveForceWaitMs(),
      })
    }
    return getCachedModelsSync(nextList)
  }

  /** 检查某条前端回传的 model 是否与当前动态缓存条目完全一致（未被用户手动修改） */
  function isUnmodifiedDynamicModel(model) {
    if (!model || typeof model !== 'object') return false
    ensureDiskLoaded()
    const pid = String(model.provider || '').trim()
    const rec = memory.get(pid)
    if (!rec || !Array.isArray(rec.models)) return false
    const hit = rec.models.find(
      (cm) => cm.key === model.key && String(cm.model || '').toLowerCase() === String(model.model || '').toLowerCase(),
    )
    if (!hit) return false
    const normCaps = (arr, fallback) => {
      const src = Array.isArray(arr) && arr.length ? arr : fallback ? [fallback] : []
      return [...new Set(src.map((c) => (c === 'voice' ? 'audio' : String(c))))].sort().join(',')
    }
    return (
      String(model.label || '') === String(hit.label || '') &&
      String(model.cap || '') === String(hit.cap || '') &&
      normCaps(model.caps, model.cap) === normCaps(hit.caps, hit.cap) &&
      String(model.note || '') === String(hit.note || '') &&
      String(model.thinking || '') === String(hit.thinking || '')
    )
  }

  function clear() {
    memory.clear()
    failures.clear()
    inFlight.clear()
    loadedPath = ''
  }

  function getStats() {
    ensureDiskLoaded()
    return {
      cacheFile: currentCachePath(),
      cachedProviders: [...memory.keys()],
      inFlightProviders: [...inFlight.keys()],
      failedProviders: [...failures.keys()],
    }
  }

  return {
    getCachedModelsSync,
    syncProviders,
    setProviderEntries,
    refreshAfterSettingsSave,
    isUnmodifiedDynamicModel,
    clear,
    getStats,
  }
}
