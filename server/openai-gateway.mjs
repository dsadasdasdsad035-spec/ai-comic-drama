/**
 * OpenAI 兼容模型门面：给创意会话宿主（dsh）用的 `/v1/chat/completions`。
 *
 * 为什么不让宿主直连上游渠道：
 * - 宿主直连就绕过了应用的预扣/结算与渠道能力判定，计费会直接漏掉；
 * - 渠道选择、Key、模型表都在应用侧，宿主没有理由知道这些。
 *
 * 实现方式是薄适配，而不是第二套模型循环：请求翻译成应用既有的 `/api/text`
 * （它已经支持 messages / tools / 流式，并且自带账本守卫），再把它的 SSE 事件
 * 翻译回 OpenAI 的 chunk 形状。
 */
const STREAM_DONE = '[DONE]'

/** 把宿主侧的模型标识还原成应用的模型键。`sb/<key>` 是推荐的写法。 */
export function resolveModelId(raw, models) {
  const id = String(raw || '').trim()
  const ids = models.map((m) => m.id)
  if (!id || id === 'default' || id === 'sb/default') return { modelKey: '', id: ids[0] || 'sb/default' }
  if (id.startsWith('sb/')) {
    const key = id.slice(3)
    if (models.some((m) => m.key === key)) return { modelKey: key, id }
    return { error: `模型标识「${id}」没有对应的应用模型键，可用：${ids.join(', ') || '（无）'}` }
  }
  const byId = models.find((m) => m.id === id)
  if (byId) return { modelKey: byId.key, id }
  // 兼容直接写模型键或档位
  if (models.some((m) => m.key === id)) return { modelKey: id, id: `sb/${id}` }
  if (id === 'lite' || id === 'pro') return { modelKey: '', id: `sb/${id}`, tier: id }
  return { error: `模型标识「${id}」没有对应的应用模型键，可用：${ids.join(', ') || '（无）'}` }
}

function sseFrame(payload) {
  return `data: ${typeof payload === 'string' ? payload : JSON.stringify(payload)}\n\n`
}

function errorBody(message, type = 'invalid_request_error', code = '') {
  return { error: { message: String(message || '请求失败'), type, ...(code ? { code } : {}) } }
}

/** 从请求头、URL 或请求体中提取创意会话 ID（用于多用户并发隔离会话令牌） */
export function extractStudioSessionId(req, body = null) {
  const headers = req?.headers || {}
  const fromHeader = String(
    headers['x-sb-session-id'] || headers['x-studio-session-id'] || headers['x-session-id'] || '',
  ).trim()
  if (fromHeader) return fromHeader

  const fromBody = String(
    body?.sessionId || body?.session_id || body?.metadata?.session_id || body?.metadata?.sessionId || body?.user || '',
  ).trim()
  if (fromBody) return fromBody

  const rawUrl = String(req?.url || '')
  if (rawUrl) {
    try {
      const u = new URL(rawUrl, 'http://placeholder.invalid')
      const fromQuery = String(u.searchParams.get('sessionId') || u.searchParams.get('session_id') || '').trim()
      if (fromQuery) return fromQuery
      const m = u.pathname.match(/\/sessions\/([^/?#]+)/i)
      if (m && m[1]) return decodeURIComponent(m[1]).trim()
    } catch {
      /* 忽略非法 URL */
    }
  }
  return ''
}

/**
 * 基于 sessionId 的会话令牌映射表（替代单槽位全局变量 studioSessionToken）。
 *
 * 规则：
 * 1. 指定 sessionId 且有绑定 → 精确返回该会话对应的用户令牌；
 * 2. 未指定 sessionId 或未绑定 → 仅当近期活跃的不同令牌唯一（单用户/单机模式）时才兜底返回；
 *    若存在多个不同用户的并发活跃令牌，拒绝猜测并返回空串，防止把 A 用户的扣费记到 B 头上。
 */
export function createSessionTokenStore({ ttlMs = 30 * 60_000, maxEntries = 500 } = {}) {
  /** @type {Map<string, { token: string, updatedAt: number }>} */
  const bySessionId = new Map()
  /** @type {Map<string, number>} */
  const activeTokens = new Map()

  function prune(now = Date.now()) {
    for (const [sid, entry] of bySessionId.entries()) {
      if (now - entry.updatedAt > ttlMs) bySessionId.delete(sid)
    }
    for (const [tok, at] of activeTokens.entries()) {
      if (now - at > ttlMs) activeTokens.delete(tok)
    }
    while (bySessionId.size > maxEntries) {
      const oldestKey = bySessionId.keys().next().value
      if (oldestKey === undefined) break
      bySessionId.delete(oldestKey)
    }
  }

  function remember({ req = null, body = null, sessionId = '', sessionToken = '' } = {}) {
    const token = String(sessionToken || '').trim()
    if (!token) return
    const now = Date.now()
    prune(now)
    activeTokens.set(token, now)
    const sid = String(sessionId || extractStudioSessionId(req, body) || '').trim()
    if (sid) {
      bySessionId.delete(sid)
      bySessionId.set(sid, { token, updatedAt: now })
    }
  }

  function resolve({ req = null, body = null, sessionId = '' } = {}) {
    const now = Date.now()
    prune(now)
    const sid = String(sessionId || extractStudioSessionId(req, body) || '').trim()
    if (sid) {
      const hit = bySessionId.get(sid)
      if (hit && now - hit.updatedAt <= ttlMs) return hit.token
      // 指定了 sessionId 但未绑定：多用户并发下严禁回退到其他用户的令牌
      return activeTokens.size === 1 ? activeTokens.keys().next().value || '' : ''
    }
    // 未携带 sessionId：仅单用户唯一活跃令牌时兜底，多用户并发返回空串防串号
    return activeTokens.size === 1 ? activeTokens.keys().next().value || '' : ''
  }

  function forgetToken(sessionToken) {
    const token = String(sessionToken || '').trim()
    if (!token) return
    activeTokens.delete(token)
    for (const [sid, entry] of bySessionId.entries()) {
      if (entry.token === token) bySessionId.delete(sid)
    }
  }

  return { remember, resolve, forgetToken, size: () => bySessionId.size, activeCount: () => activeTokens.size }
}

function hasSessionCookie(cookieHeader) {
  return /(?:^|;\s*)sb_session=[^;\s]+/.test(String(cookieHeader || ''))
}

/**
 * 创建门面。`baseUrl` 指向应用自身（回环），`getModels` 返回当前可用文本模型，
 * `getSessionToken` 返回当前操作员的会话令牌（账号模式下用于把账记到人头上），
 * `getCreativeMaxTokens` 返回本轮输出上限（`undefined` = 不带 `max_tokens`）。
 */
export function createOpenAIGateway({ baseUrl, getModels, getCreativeMaxTokens, getSessionToken, studioKey = '', log = () => {} }) {
  function models() {
    try {
      return getModels() || []
    } catch (e) {
      log(`[gateway] 读取模型表失败：${e?.message || String(e)}`)
      return []
    }
  }

  function isGatewayPath(url) {
    const pathname = String(url || '').split('?')[0]
    return pathname === '/v1/models' || pathname === '/v1/chat/completions'
  }

  function sendJson(res, status, payload) {
    if (res.writableEnded || res.destroyed) return
    res.statusCode = status
    res.setHeader('Content-Type', 'application/json; charset=utf-8')
    res.setHeader('Cache-Control', 'no-store')
    res.end(JSON.stringify(payload))
  }

  function handleModels(req, res) {
    const list = models()
    sendJson(res, 200, {
      object: 'list',
      data: list.map((m) => ({ id: m.id, object: 'model', created: 0, owned_by: 'storyboard-canvas' })),
    })
  }

  async function handleChat(req, res) {
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    let body
    try {
      body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')
    } catch (e) {
      sendJson(res, 400, errorBody(`请求体不是合法 JSON：${e?.message || String(e)}`))
      return
    }

    const list = models()
    // 模型表为空时给「去设置页绑定」的可读提示：
    // 此时 sb/default 只是占位，让它走到 resolveModelId 只会得到「没有对应的应用模型键」
    if (!list.length) {
      sendJson(
        res,
        400,
        errorBody(
          '设置页还没有可用的文本模型，请到设置页的「生成环节默认」绑定「创意（对话助手）」模型',
          'invalid_request_error',
          'no_text_model',
        ),
      )
      return
    }
    const resolved = resolveModelId(body.modelKey || body.model, list)
    if (resolved.error) {
      sendJson(res, 404, errorBody(resolved.error, 'invalid_request_error', 'model_not_found'))
      return
    }

    const stream = Boolean(body.stream)
    const parsePositiveInt = (v) => {
      if (typeof v === 'number' && Number.isInteger(v) && v > 0) return v
      if (typeof v === 'string' && /^[1-9]\d*$/.test(v.trim())) return Number(v.trim())
      return NaN
    }
    const clientMaxTokens = parsePositiveInt(body.max_tokens ?? body.max_completion_tokens)
    const creativeMaxTokens = typeof getCreativeMaxTokens === 'function' ? Number(getCreativeMaxTokens()) : NaN
    const effectiveMaxTokens = Number.isFinite(clientMaxTokens)
      ? clientMaxTokens
      : Number.isFinite(creativeMaxTokens) && creativeMaxTokens > 0
        ? Math.floor(creativeMaxTokens)
        : 16384
    const upstreamBody = {
      messages: body.messages,
      tools: body.tools,
      modelKey: resolved.modelKey,
      ...(resolved.tier ? { model: resolved.tier, tier: resolved.tier } : {}),
      maxTokens: effectiveMaxTokens,
      stream: true,
    }

    const incomingCookie = String(req.headers?.cookie || '').trim()
    const headerSession = String(req.headers?.['x-sb-session'] || '').trim()
    const incomingAuth = String(req.headers?.authorization || '').trim()
    const incomingBearer = incomingAuth.replace(/^Bearer\s+/i, '').trim()
    const isStudioKeyAuth = Boolean(studioKey && incomingBearer === studioKey)
    const hasIncomingUserAuth = Boolean(headerSession || hasSessionCookie(incomingCookie) || (incomingBearer && !isStudioKeyAuth))
    const sessionId = extractStudioSessionId(req, body)
    // 请求自带用户凭据优先；仅当请求未自带用户凭据时，才按会话上下文从回调解析令牌，避免多用户并发串号
    const fallbackSessionToken =
      !hasIncomingUserAuth && typeof getSessionToken === 'function'
        ? String(getSessionToken({ req, body, sessionId }) || '')
        : ''
    const effectiveCookie = headerSession
      ? `sb_session=${encodeURIComponent(headerSession)}`
      : hasSessionCookie(incomingCookie)
        ? incomingCookie
        : fallbackSessionToken
          ? `sb_session=${encodeURIComponent(fallbackSessionToken)}`
          : incomingCookie
    const shouldForwardAuth = Boolean(!headerSession && !fallbackSessionToken && incomingAuth && !isStudioKeyAuth)
    const clientType = String(
      req.headers?.['x-client-type'] || req.headers?.['x-sb-client-type'] || req.headers?.['x-sb-client'] || '',
    ).trim()
    const projectId = String(req.headers?.['x-project-id'] || body?.projectId || body?.project_id || '').trim()
    const ctrl = new AbortController()
    res.on('close', () => ctrl.abort())

    let upstream
    try {
      // 统一转发给 /api/text（由 /api/text 的 guardApimartText 执行唯一一次预扣/实扣/冲正，避免双扣）
      upstream = await fetch(`${baseUrl}/api/text`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(effectiveCookie ? { cookie: effectiveCookie } : {}),
          ...(shouldForwardAuth ? { authorization: incomingAuth } : {}),
          ...(clientType ? { 'x-client-type': clientType, 'x-sb-client-type': clientType } : {}),
          ...(projectId ? { 'x-project-id': projectId } : {}),
        },
        body: JSON.stringify(upstreamBody),
        signal: ctrl.signal,
      })
    } catch (e) {
      sendJson(res, 502, errorBody(`应用模型代理不可用：${e?.message || String(e)}`, 'api_error', 'upstream_unavailable'))
      return
    }

    if (!upstream.ok) {
      let detail = ''
      try {
        detail = await upstream.text()
      } catch {
        /* 忽略 */
      }
      let message = detail.slice(0, 400)
      let code = 'upstream_error'
      try {
        const parsed = JSON.parse(detail)
        message = String(parsed?.message || message)
        if (parsed?.code) code = String(parsed.code)
      } catch {
        /* 保留原文 */
      }
      const passthroughStatus =
        upstream.status === 401 || upstream.status === 402 || upstream.status === 403 ? upstream.status : 502
      sendJson(res, passthroughStatus, errorBody(message, 'api_error', code))
      return
    }

    const id = `chatcmpl-${Date.now().toString(36)}`
    const created = Math.floor(Date.now() / 1000)
    const modelId = resolved.id

    if (!stream) {
      let result
      try {
        result = await collect(upstream)
      } catch (e) {
        const status = Number(e?.statusCode) || 502
        const code = e?.code || 'upstream_error'
        sendJson(res, status, errorBody(e?.message || '上游流中途异常断开', 'api_error', code))
        return
      }
      sendJson(res, 200, {
        id,
        object: 'chat.completion',
        created,
        model: modelId,
        choices: [
          {
            index: 0,
            message: {
              role: 'assistant',
              content: result.text || '',
              ...(result.toolCalls.length
                ? {
                    tool_calls: result.toolCalls.map((call, index) => ({
                      id: call.id,
                      type: 'function',
                      index,
                      function: { name: call.name, arguments: call.arguments },
                    })),
                  }
                : {}),
            },
            finish_reason: result.finishReason || (result.toolCalls.length ? 'tool_calls' : 'stop'),
          },
        ],
        ...(result.usage ? { usage: result.usage } : {}),
      })
      return
    }

    // ---- 流式：把应用的 SSE 事件翻译成 OpenAI chunk ----
    res.statusCode = 200
    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8')
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader('X-Accel-Buffering', 'no')
    res.flushHeaders?.()

    const write = (payload) => {
      if (res.writableEnded || res.destroyed) return
      res.write(sseFrame(payload))
    }
    write({
      id,
      object: 'chat.completion.chunk',
      created,
      model: modelId,
      choices: [{ index: 0, delta: { role: 'assistant' }, finish_reason: null }],
    })

    /** 已经通过 delta 流出去的工具调用下标：done 里不要再整段重发 */
    const streamedToolIndexes = new Set()
    let text = ''
    let finishReason = ''
    let receivedDone = false
    let errored = false

    const reader = upstream.body?.getReader()
    if (reader) {
      const decoder = new TextDecoder()
      let buffer = ''
      let finished = false
      const processFrame = (frame) => {
        for (const line of frame.split('\n')) {
          const trimmed = line.replace(/\r$/, '')
          if (!trimmed.startsWith('data:')) continue
          const raw = trimmed.slice(5).trim()
          if (!raw) continue
          let event
          try {
            event = JSON.parse(raw)
          } catch {
            continue
          }
          if (event.type === 'text_delta' && event.delta) {
            text += String(event.delta)
            write({ id, object: 'chat.completion.chunk', created, model: modelId, choices: [{ index: 0, delta: { content: String(event.delta) }, finish_reason: null }] })
          } else if (event.type === 'tool_call_delta') {
            streamedToolIndexes.add(Number(event.index ?? 0))
            write({
              id,
              object: 'chat.completion.chunk',
              created,
              model: modelId,
              choices: [
                {
                  index: 0,
                  delta: {
                    tool_calls: [
                      {
                        index: Number(event.index ?? 0),
                        ...(event.id ? { id: String(event.id) } : {}),
                        type: 'function',
                        function: {
                          ...(event.name ? { name: String(event.name) } : {}),
                          ...(event.delta ? { arguments: String(event.delta) } : {}),
                        },
                      },
                    ],
                  },
                  finish_reason: null,
                },
              ],
            })
          } else if (event.type === 'done') {
            const toolCalls = Array.isArray(event.toolCalls) ? event.toolCalls : []
            // 渠道可能不发增量、只在 done 里给完整文本（例如非流式上游或本地 Mock）：
            // 这种情况必须补一次 content，否则宿主收到的是一条空回复
            const finalText = typeof event.text === 'string' ? event.text : ''
            if (finalText.length > text.length) {
              const rest = finalText.slice(text.length)
              write({ id, object: 'chat.completion.chunk', created, model: modelId, choices: [{ index: 0, delta: { content: rest }, finish_reason: null }] })
              text = finalText
            }
            if (toolCalls.length && streamedToolIndexes.size === 0) {
              // 渠道没有流式工具增量：在收尾时整段补一次，否则宿主永远收不到工具调用
              write({
                id,
                object: 'chat.completion.chunk',
                created,
                model: modelId,
                choices: [
                  {
                    index: 0,
                    delta: {
                      tool_calls: toolCalls.map((call, index) => ({
                        index,
                        id: call.id,
                        type: 'function',
                        function: { name: call.name, arguments: call.arguments },
                      })),
                    },
                    finish_reason: null,
                  },
                ],
              })
            }
            const rawFinishReason = typeof event.finishReason === 'string' ? event.finishReason.trim() : ''
            finishReason = rawFinishReason || (toolCalls.length ? 'tool_calls' : 'stop')
            if (event.usage && body.stream_options?.include_usage) {
              write({ id, object: 'chat.completion.chunk', created, model: modelId, choices: [], usage: event.usage })
            }
            receivedDone = true
            finished = true
          } else if (event.type === 'error') {
            errored = true
            log(`[gateway] 上游流式错误：${event.message || '模型调用失败'}`)
            write(errorBody(event.message || '模型调用失败', 'api_error', event.kind || 'upstream_error'))
            finished = true
          }
        }
      }
      try {
        while (!finished) {
          const { value, done } = await reader.read()
          if (done) break
          buffer += decoder.decode(value, { stream: true }).replace(/\r\n/g, '\n')
          let at
          while ((at = buffer.indexOf('\n\n')) >= 0) {
            const frame = buffer.slice(0, at)
            buffer = buffer.slice(at + 2)
            processFrame(frame)
            if (finished) break
          }
        }
        if (!finished) {
          buffer += decoder.decode().replace(/\r\n/g, '\n')
          if (buffer.trim()) processFrame(buffer)
        }
      } catch (e) {
        if (!errored && !receivedDone) {
          errored = true
          const msg = e?.message ? `上游流中途异常断开：${e.message}` : '上游流中途异常断开'
          log(`[gateway] ${msg}`)
          write(errorBody(msg, 'api_error', 'upstream_stream_interrupted'))
        }
      }
    }

    if (!errored && !receivedDone) {
      errored = true
      log('[gateway] 上游流在收到 done 事件前异常断开')
      write(errorBody('上游流中途异常断开，未收到完成信号', 'api_error', 'upstream_stream_interrupted'))
    }

    if (!errored) {
      write({
        id,
        object: 'chat.completion.chunk',
        created,
        model: modelId,
        choices: [{ index: 0, delta: {}, finish_reason: finishReason || 'stop' }],
      })
      if (res.writableEnded || res.destroyed) return
      res.write(sseFrame(STREAM_DONE))
    }
    if (res.writableEnded || res.destroyed) return
    res.end()
  }

  /** 非流式：把 SSE 读完拼成一次完整结果 */
  async function collect(upstream) {
    const out = { text: '', toolCalls: [], usage: undefined, finishReason: '' }
    const reader = upstream.body?.getReader()
    if (!reader) {
      const err = new Error('上游响应流为空')
      err.statusCode = 502
      err.code = 'upstream_stream_interrupted'
      throw err
    }
    const decoder = new TextDecoder()
    let buffer = ''
    let receivedDone = false
    const processFrame = (frame) => {
      for (const line of frame.split('\n')) {
        const trimmed = line.replace(/\r$/, '')
        if (!trimmed.startsWith('data:')) continue
        const raw = trimmed.slice(5).trim()
        if (!raw) continue
        let event
        try {
          event = JSON.parse(raw)
        } catch {
          continue
        }
        if (event.type === 'text_delta' && event.delta) out.text += String(event.delta)
        else if (event.type === 'done') {
          if (typeof event.text === 'string' && event.text.length >= out.text.length) out.text = event.text
          if (Array.isArray(event.toolCalls)) out.toolCalls = event.toolCalls
          if (typeof event.finishReason === 'string' && event.finishReason.trim()) {
            out.finishReason = event.finishReason.trim()
          }
          if (event.usage) out.usage = event.usage
          receivedDone = true
        } else if (event.type === 'error') {
          const err = new Error(event.message || '模型调用失败')
          err.statusCode = 502
          err.code = event.kind || 'upstream_error'
          throw err
        }
      }
    }
    for (;;) {
      const { value, done } = await reader.read()
      if (done) break
      buffer += decoder.decode(value, { stream: true }).replace(/\r\n/g, '\n')
      let at
      while ((at = buffer.indexOf('\n\n')) >= 0) {
        const frame = buffer.slice(0, at)
        buffer = buffer.slice(at + 2)
        processFrame(frame)
      }
    }
    buffer += decoder.decode().replace(/\r\n/g, '\n')
    if (buffer.trim()) processFrame(buffer)
    if (!receivedDone) {
      const err = new Error('上游流中途异常断开，未收到完成信号')
      err.statusCode = 502
      err.code = 'upstream_stream_interrupted'
      throw err
    }
    return out
  }

  async function handle(req, res) {
    const pathname = String(req.url || '').split('?')[0]
    if (pathname === '/v1/models') {
      handleModels(req, res)
      return true
    }
    if (pathname === '/v1/chat/completions') {
      if (req.method !== 'POST') {
        sendJson(res, 405, errorBody('只支持 POST'))
        return true
      }
      try {
        await handleChat(req, res)
      } catch (e) {
        log(`[gateway] 请求失败：${e?.message || String(e)}`)
        if (!res.headersSent) sendJson(res, 500, errorBody(e?.message || String(e), 'api_error', 'internal_error'))
        else if (!res.writableEnded) res.end()
      }
      return true
    }
    return false
  }

  return { handle, isGatewayPath }
}
