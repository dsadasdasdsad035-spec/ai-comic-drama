/**
 * deepseek-harness (dsh) Bots 插件内部控制面客户端。
 *
 * 对齐架构设计书（docs/dsh-plugin-refactor-architecture.md）契约：
 * - GET  /internal/dsh-bots/health
 * - POST /internal/dsh-bots/execute  (application/x-ndjson 流式事件)
 * - POST /internal/dsh-bots/cancel
 *
 * 鉴权：统一携带 x-studio-internal 密钥头。
 * 降级保护：当 dsh 宿主尚未就绪时明确抛出 503 DSH_NOT_READY，绝不静默回退旁路裸调。
 */

export class DshBotsClientError extends Error {
  constructor(message, { code = 'DSH_REQUEST_FAILED', statusCode = 500, details = null, cause = null } = {}) {
    super(message, cause ? { cause } : undefined)
    this.name = 'DshBotsClientError'
    this.code = code
    this.statusCode = statusCode
    if (details != null) this.details = details
  }
}

const HOST_RESOLVER_KEY = Symbol.for('storyboard.dshBotsHostResolver')

/** @returns {((opts?: { ensureReady?: boolean }) => Promise<string | { baseUrl?: string, internalToken?: string } | null> | string | { baseUrl?: string, internalToken?: string } | null) | null} */
function getHostResolver() {
  const fn = globalThis[HOST_RESOLVER_KEY]
  return typeof fn === 'function' ? fn : null
}

/**
 * 由主应用（server/index.mjs）注入 dsh 宿主动态地址解析器。
 *
 * 注意：server-build/app.mjs 由 esbuild 打包生成，会内联一份 dsh-bots-client.mjs，
 * 而 server/index.mjs 直接 import 源码 ./dsh-bots-client.mjs。
 * 挂在 globalThis[Symbol.for(...)] 上可确保源码与 bundle 共享同一解析器实例。
 */
export function setDshBotsHostResolver(resolver) {
  globalThis[HOST_RESOLVER_KEY] = typeof resolver === 'function' ? resolver : null
}

export function clearDshBotsHostResolver() {
  globalThis[HOST_RESOLVER_KEY] = null
}

function normalizeBaseUrl(raw) {
  const s = String(raw || '').trim()
  if (!s) return ''
  return s.replace(/\/+$/, '')
}

const DEFAULT_READY_WAIT_MS = 10_000
const DEFAULT_READY_POLL_MS = 350

function isTransientConnectionError(err) {
  const msg = String(err?.message || '').toLowerCase()
  const causeMsg = String(err?.cause?.message || '').toLowerCase()
  const code = String(err?.code || err?.cause?.code || err?.cause?.cause?.code || '').toUpperCase()
  return (
    code === 'ECONNREFUSED' ||
    code === 'ECONNRESET' ||
    code === 'ENOTFOUND' ||
    code === 'EHOSTUNREACH' ||
    code === 'EPIPE' ||
    code === 'ETIMEDOUT' ||
    code === 'UND_ERR_SOCKET' ||
    code === 'UND_ERR_CONNECT_TIMEOUT' ||
    code === 'UND_ERR_HEADERS_TIMEOUT' ||
    code === 'UND_ERR_BODY_TIMEOUT' ||
    msg.includes('econnrefused') ||
    msg.includes('econnreset') ||
    msg.includes('fetch failed') ||
    msg.includes('socket hang up') ||
    msg.includes('other side closed') ||
    msg.includes('und_err_socket') ||
    msg.includes('und_err_connect_timeout') ||
    causeMsg.includes('econnrefused') ||
    causeMsg.includes('econnreset') ||
    causeMsg.includes('socket hang up') ||
    causeMsg.includes('other side closed')
  )
}

function isRetryableHttpStatus(status) {
  return status === 502 || status === 503 || status === 504
}

function hasEndpointSource({ dshBaseUrl = '' } = {}) {
  return Boolean(
    normalizeBaseUrl(dshBaseUrl || process.env.SB_DSH_BOTS_URL || process.env.SB_DSH_BASE_URL || '') ||
      getHostResolver(),
  )
}

function sleepWithAbort(ms, signal) {
  if (signal?.aborted) {
    return Promise.reject(new DshBotsClientError('任务已取消', { code: 'DSH_CANCELLED', statusCode: 499 }))
  }
  if (ms <= 0) return Promise.resolve()
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer)
      reject(new DshBotsClientError('任务已取消', { code: 'DSH_CANCELLED', statusCode: 499 }))
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener?.('abort', onAbort)
      resolve()
    }, ms)
    signal?.addEventListener?.('abort', onAbort, { once: true })
  })
}

/**
 * 解析 dsh 宿主内部地址与 x-studio-internal 密钥。
 */
export async function resolveDshBotsEndpoint({
  dshBaseUrl = '',
  internalToken = '',
  ensureReady = true,
} = {}) {
  let baseUrl = normalizeBaseUrl(dshBaseUrl || process.env.SB_DSH_BOTS_URL || process.env.SB_DSH_BASE_URL || '')
  let token = String(internalToken || process.env.SB_STUDIO_INTERNAL_TOKEN || '').trim()

  const hostResolver = getHostResolver()
  if (!baseUrl && hostResolver) {
    try {
      const resolved = await hostResolver({ ensureReady })
      if (typeof resolved === 'string') {
        baseUrl = normalizeBaseUrl(resolved)
      } else if (resolved && typeof resolved === 'object') {
        baseUrl = normalizeBaseUrl(resolved.baseUrl || resolved.url || '')
        if (!token && resolved.internalToken) {
          token = String(resolved.internalToken).trim()
        }
      }
    } catch (err) {
      if (err instanceof DshBotsClientError) throw err
      throw new DshBotsClientError(
        `dsh 宿主尚未就绪：${err?.message || String(err)}`,
        { code: 'DSH_NOT_READY', statusCode: 503, cause: err },
      )
    }
  }

  if (!baseUrl) {
    throw new DshBotsClientError(
      'dsh 宿主尚未就绪（未解析到内部控制面地址），请确认创意宿主已启动',
      { code: 'DSH_NOT_READY', statusCode: 503 },
    )
  }

  return { baseUrl, internalToken: token }
}

function buildInternalHeaders(internalToken, extra = {}) {
  const headers = { ...extra }
  if (internalToken) {
    headers['x-studio-internal'] = internalToken
  }
  return headers
}

async function parseErrorResponse(res, fallbackMessage) {
  const status = Number(res?.status || 500)
  const rawText = await res.text().catch(() => '')
  let payload = {}
  try {
    payload = rawText ? JSON.parse(rawText) : {}
  } catch {
    payload = {}
  }
  const msg =
    String(payload?.error?.message || payload?.error || payload?.message || '').trim() ||
    (rawText.trim() ? rawText.trim().slice(0, 300) : '') ||
    fallbackMessage
  const code =
    String(payload?.code || payload?.error?.code || '').trim() ||
    (status === 503
      ? 'DSH_NOT_READY'
      : status === 401 || status === 403
        ? 'DSH_AUTH_FAILED'
        : 'DSH_REQUEST_FAILED')
  return new DshBotsClientError(`${msg} [HTTP ${status}]`, {
    code,
    statusCode: status,
    details: payload,
  })
}

function createTimeoutSignal(timeoutMs, parentSignal) {
  const controller = new AbortController()
  const onParentAbort = () => controller.abort(parentSignal?.reason || new Error('任务已取消'))
  if (parentSignal) {
    if (parentSignal.aborted) {
      controller.abort(parentSignal.reason || new Error('任务已取消'))
    } else {
      parentSignal.addEventListener('abort', onParentAbort, { once: true })
    }
  }
  const timer = timeoutMs > 0 ? setTimeout(() => controller.abort(new Error(`请求超时（${timeoutMs}ms）`)), timeoutMs) : null
  return {
    signal: controller.signal,
    cleanup: () => {
      if (timer) clearTimeout(timer)
      if (parentSignal) parentSignal.removeEventListener('abort', onParentAbort)
    },
  }
}

async function probeHealthOnce({ baseUrl, internalToken, timeoutMs = 2500, signal, fetchImpl = fetch }) {
  const endpoint = `${baseUrl}/internal/dsh-bots/health`
  const { signal: reqSignal, cleanup } = createTimeoutSignal(timeoutMs, signal)
  try {
    const res = await fetchImpl(endpoint, {
      method: 'GET',
      headers: buildInternalHeaders(internalToken, { Accept: 'application/json' }),
      signal: reqSignal,
    })
    if (!res.ok) {
      throw await parseErrorResponse(res, `dsh-bots 健康检查失败（HTTP ${res.status}）`)
    }
    const data = await res.json().catch(() => ({}))
    return {
      ok: data?.ok !== false,
      status: res.status,
      ...data,
    }
  } catch (err) {
    if (err instanceof DshBotsClientError) throw err
    if (signal?.aborted) {
      throw new DshBotsClientError('任务已取消', {
        code: 'DSH_CANCELLED',
        statusCode: 499,
        cause: err,
      })
    }
    if (err?.name === 'AbortError') {
      throw new DshBotsClientError('健康检查超时', {
        code: 'DSH_NOT_READY',
        statusCode: 503,
        cause: err,
      })
    }
    if (isTransientConnectionError(err)) {
      throw new DshBotsClientError(`无法连接 dsh 宿主（${endpoint}）：${err?.message || String(err)}`, {
        code: 'DSH_NOT_READY',
        statusCode: 503,
        cause: err,
      })
    }
    throw new DshBotsClientError(`dsh-bots 健康检查异常：${err?.message || String(err)}`, {
      code: 'DSH_REQUEST_FAILED',
      statusCode: 500,
      cause: err,
    })
  } finally {
    cleanup()
  }
}

/**
 * 轮询等待 dsh 宿主就绪：hostResolver 返回可用地址且 GET /internal/dsh-bots/health 返回 200。
 */
export async function waitForDshBotsReady({
  dshBaseUrl = '',
  internalToken = '',
  ensureReady = true,
  maxWaitMs = DEFAULT_READY_WAIT_MS,
  pollIntervalMs = DEFAULT_READY_POLL_MS,
  timeoutMs = 2500,
  signal,
  fetchImpl = fetch,
} = {}) {
  if (signal?.aborted) {
    throw new DshBotsClientError('任务已取消', { code: 'DSH_CANCELLED', statusCode: 499 })
  }
  if (!hasEndpointSource({ dshBaseUrl })) {
    throw new DshBotsClientError(
      'dsh 宿主尚未就绪（未解析到内部控制面地址），请确认创意宿主已启动',
      { code: 'DSH_NOT_READY', statusCode: 503 },
    )
  }

  const deadline = Date.now() + Math.max(0, Number(maxWaitMs) || DEFAULT_READY_WAIT_MS)
  const interval = Math.max(50, Number(pollIntervalMs) || DEFAULT_READY_POLL_MS)
  let lastErr = null

  while (true) {
    if (signal?.aborted) {
      throw new DshBotsClientError('任务已取消', { code: 'DSH_CANCELLED', statusCode: 499 })
    }

    const remainingBefore = deadline - Date.now()
    const probeTimeout = Math.max(200, Math.min(timeoutMs, remainingBefore > 0 ? remainingBefore : timeoutMs))

    try {
      const endpointInfo = await resolveDshBotsEndpoint({
        dshBaseUrl,
        internalToken,
        ensureReady,
      })
      const health = await probeHealthOnce({
        baseUrl: endpointInfo.baseUrl,
        internalToken: endpointInfo.internalToken,
        timeoutMs: probeTimeout,
        signal,
        fetchImpl,
      })
      return {
        ...endpointInfo,
        health,
      }
    } catch (err) {
      if (signal?.aborted || err?.code === 'DSH_CANCELLED') {
        throw new DshBotsClientError('任务已取消', { code: 'DSH_CANCELLED', statusCode: 499, cause: err })
      }
      // 鉴权失败等确定性错误立即抛出，不继续轮询
      if (err instanceof DshBotsClientError && (err.statusCode === 401 || err.statusCode === 403 || err.code === 'DSH_AUTH_FAILED' || err.code === 'UNAUTHORIZED')) {
        throw err
      }
      lastErr = err
    }

    const remainingAfter = deadline - Date.now()
    if (remainingAfter <= 0) {
      if (lastErr instanceof DshBotsClientError) throw lastErr
      throw new DshBotsClientError(
        `等待 dsh 宿主就绪超时（${maxWaitMs}ms）：${lastErr?.message || '宿主未响应'}`,
        { code: 'DSH_NOT_READY', statusCode: 503, cause: lastErr },
      )
    }

    await sleepWithAbort(Math.min(interval, remainingAfter), signal)
  }
}

/**
 * GET /internal/dsh-bots/health
 */
export async function checkDshBotsHealth({
  dshBaseUrl = '',
  internalToken = '',
  ensureReady = false,
  timeoutMs = 5000,
  waitForReady = true,
  maxWaitMs = DEFAULT_READY_WAIT_MS,
  pollIntervalMs = DEFAULT_READY_POLL_MS,
  signal,
  fetchImpl = fetch,
} = {}) {
  const canWait = waitForReady && hasEndpointSource({ dshBaseUrl })
  let endpointInfo
  try {
    endpointInfo = await resolveDshBotsEndpoint({
      dshBaseUrl,
      internalToken,
      ensureReady,
    })
  } catch (err) {
    if (!canWait || signal?.aborted) throw err
    const ready = await waitForDshBotsReady({
      dshBaseUrl,
      internalToken,
      ensureReady,
      maxWaitMs,
      pollIntervalMs,
      timeoutMs,
      signal,
      fetchImpl,
    })
    return ready.health
  }

  try {
    return await probeHealthOnce({
      baseUrl: endpointInfo.baseUrl,
      internalToken: endpointInfo.internalToken,
      timeoutMs,
      signal,
      fetchImpl,
    })
  } catch (err) {
    if (
      canWait &&
      !signal?.aborted &&
      (err?.code === 'DSH_NOT_READY' || isRetryableHttpStatus(err?.statusCode) || isTransientConnectionError(err))
    ) {
      const ready = await waitForDshBotsReady({
        dshBaseUrl,
        internalToken,
        ensureReady,
        maxWaitMs,
        pollIntervalMs,
        timeoutMs,
        signal,
        fetchImpl,
      })
      return ready.health
    }
    throw err
  }
}

/**
 * POST /internal/dsh-bots/cancel
 */
export async function cancelDshBot({
  jobId,
  dshBaseUrl = '',
  internalToken = '',
  timeoutMs = 5000,
  fetchImpl = fetch,
} = {}) {
  const jid = String(jobId || '').trim()
  if (!jid) return { ok: false, error: '缺少 jobId' }

  let endpointInfo
  try {
    endpointInfo = await resolveDshBotsEndpoint({
      dshBaseUrl,
      internalToken,
      ensureReady: false,
    })
  } catch (err) {
    return {
      ok: false,
      code: err?.code || 'DSH_NOT_READY',
      statusCode: err?.statusCode || 503,
      error: err?.message || String(err),
    }
  }

  const endpoint = `${endpointInfo.baseUrl}/internal/dsh-bots/cancel`
  const { signal: reqSignal, cleanup } = createTimeoutSignal(timeoutMs, null)
  try {
    const res = await fetchImpl(endpoint, {
      method: 'POST',
      headers: buildInternalHeaders(endpointInfo.internalToken, {
        'Content-Type': 'application/json',
        Accept: 'application/json',
      }),
      body: JSON.stringify({ jobId: jid }),
      signal: reqSignal,
    })
    if (!res.ok) {
      const err = await parseErrorResponse(res, `取消 dsh 任务失败（HTTP ${res.status}）`)
      return { ok: false, code: err.code, statusCode: err.statusCode, error: err.message }
    }
    const data = await res.json().catch(() => ({}))
    return { ok: data?.ok !== false, jobId: jid, ...data }
  } catch (err) {
    return {
      ok: false,
      code: isTransientConnectionError(err) ? 'DSH_NOT_READY' : 'DSH_REQUEST_FAILED',
      statusCode: isTransientConnectionError(err) ? 503 : 500,
      error: err?.message || String(err),
    }
  } finally {
    cleanup()
  }
}

/**
 * POST /internal/dsh-bots/execute
 * 消费 application/x-ndjson 流式帧并返回最终执行结果或 needs_input 断点载荷。
 */
export async function executeDshBot({
  jobId = '',
  botId = '',
  botConfig = null,
  task = '',
  context = '',
  messages = null,
  sessionId = '',
  maxSteps,
  extraTools,
  dshBaseUrl = '',
  internalToken = '',
  maxWaitMs = DEFAULT_READY_WAIT_MS,
  pollIntervalMs = DEFAULT_READY_POLL_MS,
  maxRetries = 2,
  signal,
  onEvent = null,
  onDelta = null,
  onReasoning = null,
  onToolCall = null,
  onToolResult = null,
  onNeedsInput = null,
  fetchImpl = fetch,
} = {}) {
  if (signal?.aborted) {
    throw new DshBotsClientError('任务已取消', { code: 'DSH_CANCELLED', statusCode: 499 })
  }

  const deadline = Date.now() + Math.max(0, Number(maxWaitMs) || DEFAULT_READY_WAIT_MS)
  const canWait = hasEndpointSource({ dshBaseUrl })

  let endpointInfo
  try {
    endpointInfo = await resolveDshBotsEndpoint({
      dshBaseUrl,
      internalToken,
      ensureReady: true,
    })
  } catch (err) {
    if (!canWait || signal?.aborted) throw err
    const remaining = deadline - Date.now()
    if (remaining <= 0) throw err
    endpointInfo = await waitForDshBotsReady({
      dshBaseUrl,
      internalToken,
      ensureReady: true,
      maxWaitMs: remaining,
      pollIntervalMs,
      signal,
      fetchImpl,
    })
  }

  const payload = {
    jobId: String(jobId || ''),
    botId: String(botId || botConfig?.id || ''),
    botConfig: botConfig || null,
    task: String(task || ''),
    context: String(context || ''),
    messages: Array.isArray(messages) ? messages : null,
    sessionId: String(sessionId || ''),
    ...(maxSteps != null ? { maxSteps: Number(maxSteps) } : {}),
    ...(Array.isArray(extraTools) && extraTools.length > 0 ? { extraTools } : {}),
  }

  let cancelNotified = false
  const notifyRemoteCancel = () => {
    if (cancelNotified || !payload.jobId) return
    cancelNotified = true
    void cancelDshBot({
      jobId: payload.jobId,
      dshBaseUrl: endpointInfo.baseUrl,
      internalToken: endpointInfo.internalToken,
      fetchImpl,
    })
  }
  const onAbort = () => notifyRemoteCancel()
  signal?.addEventListener?.('abort', onAbort, { once: true })

  let res
  let attempt = 0
  const retryLimit = Math.max(0, Number(maxRetries) || 0)

  while (true) {
    const endpoint = `${endpointInfo.baseUrl}/internal/dsh-bots/execute`
    let transientErr = null
    try {
      res = await fetchImpl(endpoint, {
        method: 'POST',
        headers: buildInternalHeaders(endpointInfo.internalToken, {
          'Content-Type': 'application/json',
          Accept: 'application/x-ndjson, application/json',
        }),
        body: JSON.stringify(payload),
        signal,
      })
    } catch (err) {
      if (signal?.aborted || err?.name === 'AbortError') {
        signal?.removeEventListener?.('abort', onAbort)
        notifyRemoteCancel()
        throw new DshBotsClientError('任务已取消', { code: 'DSH_CANCELLED', statusCode: 499, cause: err })
      }
      if (isTransientConnectionError(err)) {
        transientErr = new DshBotsClientError(
          `dsh 宿主尚未就绪或连接失败（${endpoint}）：${err?.message || String(err)}`,
          { code: 'DSH_NOT_READY', statusCode: 503, cause: err },
        )
      } else {
        signal?.removeEventListener?.('abort', onAbort)
        throw new DshBotsClientError(
          `调用 dsh-bots 执行接口失败（${endpoint}）：${err?.message || String(err)}`,
          { code: 'DSH_REQUEST_FAILED', statusCode: 500, cause: err },
        )
      }
    }

    if (!transientErr && !res.ok) {
      const httpErr = await parseErrorResponse(res, `dsh-bots 执行请求失败（HTTP ${res.status}）`)
      if (isRetryableHttpStatus(res.status)) {
        transientErr = httpErr
      } else {
        signal?.removeEventListener?.('abort', onAbort)
        throw httpErr
      }
    }

    if (!transientErr) {
      break
    }

    const remaining = deadline - Date.now()
    if (!canWait || signal?.aborted || attempt >= retryLimit || remaining <= 0) {
      signal?.removeEventListener?.('abort', onAbort)
      throw transientErr
    }

    attempt += 1
    try {
      endpointInfo = await waitForDshBotsReady({
        dshBaseUrl,
        internalToken,
        ensureReady: true,
        maxWaitMs: remaining,
        pollIntervalMs,
        signal,
        fetchImpl,
      })
    } catch (waitErr) {
      signal?.removeEventListener?.('abort', onAbort)
      if (signal?.aborted || waitErr?.code === 'DSH_CANCELLED') {
        notifyRemoteCancel()
        throw new DshBotsClientError('任务已取消', { code: 'DSH_CANCELLED', statusCode: 499, cause: waitErr })
      }
      throw waitErr
    }
  }

  const ct = String(res.headers?.get?.('content-type') || '').toLowerCase()
  let accumulatedText = ''
  let accumulatedReasoning = ''
  let modelUsed = String(botConfig?.modelId || 'default')
  let steps = 1
  const toolLogs = []
  const toolCalls = []
  const toolCallById = new Map()
  let finalMessages = Array.isArray(messages) ? messages.map((m) => ({ ...m })) : []
  let doneResult = null
  let needsInputResult = null

  const handleFrame = (frame) => {
    if (!frame || typeof frame !== 'object') return
    if (onEvent) onEvent(frame)

    const type = String(frame.type || '').trim()
    if (frame.modelUsed || frame.model) {
      modelUsed = String(frame.modelUsed || frame.model)
    }
    if (Number.isFinite(Number(frame.step)) && Number(frame.step) > 0) {
      steps = Math.max(steps, Number(frame.step))
    }
    if (Number.isFinite(Number(frame.steps)) && Number(frame.steps) > 0) {
      steps = Math.max(steps, Number(frame.steps))
    }

    if (type === 'reasoning' || type === 'thinking') {
      const reasoning = String(frame.reasoning ?? frame.thinking ?? frame.delta ?? frame.text ?? '')
      if (reasoning) {
        accumulatedReasoning += reasoning
        if (onReasoning) onReasoning(reasoning, frame)
      }
      return
    }

    if (type === 'delta') {
      const reasoning = String(frame.reasoning ?? frame.thinking ?? '')
      if (reasoning) {
        accumulatedReasoning += reasoning
        if (onReasoning) onReasoning(reasoning, frame)
      }
      const delta = String(frame.delta ?? frame.text ?? frame.content ?? '')
      if (delta) {
        accumulatedText += delta
        if (onDelta) onDelta(delta, frame)
      }
      return
    }

    if (type === 'tool_call') {
      const callId = String(frame.callId || frame.toolCallId || frame.id || `tc_${toolCalls.length + 1}`)
      const toolName = String(frame.toolName || frame.name || '')
      const args = frame.args ?? frame.input ?? {}
      const description =
        typeof frame.description === 'string' && frame.description.trim()
          ? frame.description.trim()
          : args && typeof args === 'object' && typeof args.description === 'string' && args.description.trim()
            ? args.description.trim()
            : ''
      const entry = {
        callId,
        toolName,
        args,
        ...(description ? { description } : {}),
        result: undefined,
        ok: null,
        durationMs: null,
        status: 'running',
        _startedAt: Date.now(),
      }
      toolCalls.push(entry)
      toolCallById.set(callId, entry)
      if (onToolCall) onToolCall(description && !frame.description ? { ...frame, description } : frame)
      return
    }

    if (type === 'tool_subcall') {
      const parentCallId = String(frame.parentCallId || frame.rootCallId || '')
      const parentEntry = parentCallId ? toolCallById.get(parentCallId) : null
      if (parentEntry) {
        if (Array.isArray(frame.subCalls) && frame.subCalls.length > 0) {
          parentEntry.subCalls = frame.subCalls.map((sc) => ({
            callId: String(sc.callId || ''),
            toolName: String(sc.toolName || ''),
            args: sc.args ?? {},
            result: sc.result,
            ok: sc.ok ?? null,
            status: String(sc.status || (sc.ok === false ? 'error' : sc.ok === true ? 'done' : 'running')),
            durationMs: Number.isFinite(Number(sc.durationMs)) ? Number(sc.durationMs) : null,
            ...(sc.error ? { error: String(sc.error) } : {}),
          }))
        } else if (frame.callId) {
          const list = Array.isArray(parentEntry.subCalls) ? parentEntry.subCalls : []
          const sub = {
            callId: String(frame.callId || ''),
            toolName: String(frame.toolName || ''),
            args: frame.args ?? {},
            result: frame.result,
            ok: frame.ok ?? null,
            status: String(frame.status || (frame.ok === false ? 'error' : frame.ok === true ? 'done' : 'running')),
            durationMs: Number.isFinite(Number(frame.durationMs)) ? Number(frame.durationMs) : null,
            ...(frame.error ? { error: String(frame.error) } : {}),
          }
          const idx = list.findIndex((item) => item.callId === sub.callId)
          if (idx >= 0) list[idx] = { ...list[idx], ...sub }
          else list.push(sub)
          parentEntry.subCalls = list
        }
        if (onToolCall) {
          onToolCall({
            type: 'tool_call',
            callId: parentEntry.callId,
            toolCallId: parentEntry.callId,
            toolName: parentEntry.toolName,
            name: parentEntry.toolName,
            args: parentEntry.args,
            ...(parentEntry.description ? { description: parentEntry.description } : {}),
            subCalls: parentEntry.subCalls.map((s) => ({ ...s })),
          })
        }
      }
      return
    }

    if (type === 'tool_result') {
      const callId = String(frame.callId || frame.toolCallId || frame.id || '')
      const toolName = String(frame.toolName || frame.name || '')
      const ok = frame.ok === false || frame.failed === true ? false : true
      const status = frame.status ? String(frame.status) : ok ? 'done' : 'error'
      let entry = callId ? toolCallById.get(callId) : null
      if (!entry) {
        entry = {
          callId: callId || `tc_${toolCalls.length + 1}`,
          toolName,
          args: {},
          result: undefined,
          ok,
          durationMs: null,
          status,
          _startedAt: Date.now(),
        }
        toolCalls.push(entry)
        if (callId) toolCallById.set(callId, entry)
      }
      if (toolName && !entry.toolName) entry.toolName = toolName
      entry.ok = ok
      entry.status = status
      entry.result = frame.result ?? frame.output ?? frame.summary
      if (frame.error) entry.error = String(frame.error)
      if (Array.isArray(frame.subCalls) && frame.subCalls.length > 0) {
        entry.subCalls = frame.subCalls.map((sc) => ({
          callId: String(sc.callId || ''),
          toolName: String(sc.toolName || ''),
          args: sc.args ?? {},
          result: sc.result,
          ok: sc.ok ?? null,
          status: String(sc.status || (sc.ok === false ? 'error' : sc.ok === true ? 'done' : 'running')),
          durationMs: Number.isFinite(Number(sc.durationMs)) ? Number(sc.durationMs) : null,
          ...(sc.error ? { error: String(sc.error) } : {}),
        }))
      }
      entry.durationMs = Number.isFinite(Number(frame.durationMs))
        ? Number(frame.durationMs)
        : Math.max(0, Date.now() - (entry._startedAt || Date.now()))

      toolLogs.push({
        step: Number(frame.step || steps || 1),
        name: toolName,
        ok,
      })
      if (onToolResult) onToolResult(frame)
      return
    }

    if (type === 'needs_input') {
      const options = Array.isArray(frame.options) ? frame.options.map(String) : []
      const recommendedIndex =
        Number.isInteger(frame.recommendedIndex) && frame.recommendedIndex >= 0
          ? frame.recommendedIndex
          : null
      if (Array.isArray(frame.messages)) finalMessages = frame.messages
      needsInputResult = {
        needsInput: true,
        question: String(frame.question || '').trim() || '请补充关键信息以继续执行任务',
        options,
        recommendedIndex,
        contextSummary: String(frame.contextSummary || frame.reason || '').trim(),
        askToolCallId: String(frame.askToolCallId || frame.toolCallId || frame.callId || ''),
        messages: finalMessages,
        modelUsed,
        steps,
        toolLogs: Array.isArray(frame.toolLogs) ? frame.toolLogs : toolLogs,
        toolCalls: Array.isArray(frame.toolCalls) && frame.toolCalls.length > 0
          ? frame.toolCalls
          : toolCalls.map(({ _startedAt, ...rest }) => rest),
      }
      if (onNeedsInput) onNeedsInput(needsInputResult, frame)
      return
    }

    if (type === 'done') {
      const output = String(frame.output ?? frame.reply ?? frame.text ?? frame.content ?? accumulatedText).trim()
      if (Array.isArray(frame.messages)) finalMessages = frame.messages
      const cleanToolCalls = Array.isArray(frame.toolCalls) && frame.toolCalls.length > 0
        ? frame.toolCalls
        : toolCalls.map(({ _startedAt, ...rest }) => rest)
      const finishReason = frame.finishReason != null ? String(frame.finishReason) : undefined
      const maxStepsReached = Boolean(frame.maxStepsReached)
      const truncated = Boolean(frame.truncated || maxStepsReached || finishReason === 'length')
      doneResult = {
        output,
        reasoning: String(frame.reasoning ?? accumulatedReasoning),
        modelUsed: String(frame.modelUsed || frame.model || modelUsed),
        steps: Number(frame.steps || steps || 1),
        toolLogs: Array.isArray(frame.toolLogs) ? frame.toolLogs : toolLogs,
        toolCalls: cleanToolCalls,
        messages: finalMessages,
        sessionId: String(frame.sessionId || sessionId || ''),
        ...(frame.truncated !== undefined || truncated ? { truncated } : {}),
        ...(frame.maxStepsReached !== undefined || maxStepsReached ? { maxStepsReached } : {}),
        ...(finishReason !== undefined ? { finishReason } : {}),
      }
      return
    }

    if (type === 'error') {
      const errMsg = String(frame.error || frame.message || 'dsh-bots 执行发生错误').trim()
      const errCode = String(frame.code || 'DSH_STREAM_ERROR').trim()
      const statusCode = Number(frame.statusCode || (errCode === 'DSH_NOT_READY' ? 503 : 500))
      throw new DshBotsClientError(errMsg, {
        code: errCode,
        statusCode,
        details: frame,
      })
    }
  }

  try {
    // 兼容非流式 JSON 响应
    if (!res.body || (ct.includes('application/json') && !ct.includes('ndjson'))) {
      const rawText = await res.text().catch(() => '')
      const parsed = rawText ? JSON.parse(rawText) : {}
      if (Array.isArray(parsed)) {
        for (const item of parsed) handleFrame(item)
      } else if (parsed?.type) {
        handleFrame(parsed)
      } else if (parsed?.needsInput) {
        handleFrame({ type: 'needs_input', ...parsed })
      } else {
        handleFrame({ type: 'done', ...parsed })
      }
    } else {
      // 标准 application/x-ndjson 流式逐行解析
      const reader = res.body.getReader()
      const decoder = new TextDecoder()
      let buf = ''
      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        buf += decoder.decode(value, { stream: true })
        const lines = buf.split('\n')
        buf = lines.pop() || ''
        for (const rawLine of lines) {
          const line = rawLine.trim()
          if (!line) continue
          let frame
          try {
            frame = JSON.parse(line)
          } catch {
            continue
          }
          handleFrame(frame)
        }
      }
      buf += decoder.decode()
      if (buf.trim()) {
        for (const rawLine of buf.split('\n')) {
          const line = rawLine.trim()
          if (!line) continue
          try {
            handleFrame(JSON.parse(line))
          } catch {}
        }
      }
    }
  } catch (err) {
    if (err instanceof DshBotsClientError) throw err
    if (signal?.aborted || err?.name === 'AbortError') {
      notifyRemoteCancel()
      throw new DshBotsClientError('任务已取消', { code: 'DSH_CANCELLED', statusCode: 499, cause: err })
    }
    throw new DshBotsClientError(`解析 dsh-bots NDJSON 流失败：${err?.message || String(err)}`, {
      code: 'DSH_STREAM_ERROR',
      statusCode: 500,
      cause: err,
    })
  } finally {
    signal?.removeEventListener?.('abort', onAbort)
  }

  if (needsInputResult) return needsInputResult
  if (doneResult) {
    if (!doneResult.output) {
      throw new DshBotsClientError('dsh-bots 返回空输出', {
        code: 'DSH_EMPTY_OUTPUT',
        statusCode: 502,
      })
    }
    return doneResult
  }

  const partialText = accumulatedText.trim()
  const preview = partialText.length > 160 ? `${partialText.slice(0, 160)}…` : partialText
  const incompleteMsg = partialText
    ? `dsh-bots 流式响应提前结束且未收到 done 帧（已收到 ${partialText.length} 字符：${preview}）`
    : 'dsh-bots 流式响应提前结束且未返回 done 或有效输出'

  throw new DshBotsClientError(incompleteMsg, {
    code: 'DSH_STREAM_INCOMPLETE',
    statusCode: 502,
    details: {
      accumulatedLength: partialText.length,
      accumulatedPreview: preview,
      steps,
      sessionId: String(sessionId || ''),
    },
  })
}
