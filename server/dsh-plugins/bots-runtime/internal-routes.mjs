/**
 * 内部控制面路由：通过 ctx.webServer 挂载 /internal/dsh-bots/*。
 *
 * 鉴权：所有路由均要求携带与宿主一致的 `x-studio-internal` 请求头。
 * 协议：
 * - GET  /internal/dsh-bots/health  -> JSON
 * - POST /internal/dsh-bots/execute -> application/x-ndjson 流式事件帧
 * - POST /internal/dsh-bots/cancel  -> JSON
 */
import crypto from 'node:crypto'

export const INTERNAL_TOKEN_HEADER = 'x-studio-internal'

export const ROUTE_HEALTH = '/internal/dsh-bots/health'
export const ROUTE_EXECUTE = '/internal/dsh-bots/execute'
export const ROUTE_CANCEL = '/internal/dsh-bots/cancel'

function safeEqual(a, b) {
  const bufA = Buffer.from(String(a || ''), 'utf8')
  const bufB = Buffer.from(String(b || ''), 'utf8')
  if (bufA.length !== bufB.length || bufA.length === 0) return false
  return crypto.timingSafeEqual(bufA, bufB)
}

function sendJson(res, status, payload) {
  if (res.writableEnded) return
  const body = JSON.stringify(payload)
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  })
  res.end(body)
}

async function readJsonBody(req, maxBytes = 4 * 1024 * 1024) {
  const chunks = []
  let total = 0
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    total += buf.length
    if (total > maxBytes) {
      throw new Error('请求体超过大小限制')
    }
    chunks.push(buf)
  }
  const raw = Buffer.concat(chunks).toString('utf8').trim()
  if (!raw) return {}
  return JSON.parse(raw)
}

/**
 * 在 ctx.webServer 上注册 /internal/dsh-bots/* 内部路由。
 * @param {any} ctx Cordis Context（需包含 ctx.webServer）
 * @param {import('./dsh-runner.mjs').DshBotRunner} runner
 * @param {{ internalToken?: string }} options
 * @returns {() => void} 注销所有已挂载路由的 disposer
 */
export function registerInternalBotRoutes(ctx, runner, options = {}) {
  if (!ctx?.webServer || typeof ctx.webServer.register !== 'function') {
    ctx?.logger?.warn?.('[bots-runtime] ctx.webServer 不可用，跳过内部路由挂载')
    return () => {}
  }

  const expectedToken = String(options?.internalToken || process.env.SB_STUDIO_INTERNAL_TOKEN || '')

  function authorize(req, res) {
    if (!expectedToken) {
      sendJson(res, 503, { ok: false, code: 'INTERNAL_TOKEN_UNCONFIGURED', message: '未配置内部通信令牌' })
      return false
    }
    const provided = req.headers?.[INTERNAL_TOKEN_HEADER]
    const token = Array.isArray(provided) ? provided[0] : provided
    if (!safeEqual(token, expectedToken)) {
      sendJson(res, 401, { ok: false, code: 'UNAUTHORIZED', message: '无效的内部鉴权头' })
      return false
    }
    return true
  }

  const disposers = []

  // 1. GET /internal/dsh-bots/health
  disposers.push(
    ctx.webServer.register({
      kind: 'exact',
      path: ROUTE_HEALTH,
      handler: (req, res) => {
        if (req.method !== 'GET') {
          sendJson(res, 405, { ok: false, code: 'METHOD_NOT_ALLOWED', message: '仅支持 GET' })
          return
        }
        if (!authorize(req, res)) return
        sendJson(res, 200, runner.getHealth())
      },
    }),
  )

  // 2. POST /internal/dsh-bots/execute (NDJSON Stream)
  disposers.push(
    ctx.webServer.register({
      kind: 'exact',
      path: ROUTE_EXECUTE,
      handler: async (req, res) => {
        if (req.method !== 'POST') {
          sendJson(res, 405, { ok: false, code: 'METHOD_NOT_ALLOWED', message: '仅支持 POST' })
          return
        }
        if (!authorize(req, res)) return

        let body
        try {
          body = await readJsonBody(req)
        } catch (err) {
          sendJson(res, 400, { ok: false, code: 'INVALID_JSON', message: err?.message || '无效的 JSON 请求体' })
          return
        }

        const health = runner.getHealth()
        if (!health.agentReady) {
          sendJson(res, 503, {
            ok: false,
            code: 'DSH_NOT_READY',
            message: 'dsh 宿主尚未就绪：ctx.agents 服务未加载',
          })
          return
        }

        res.writeHead(200, {
          'Content-Type': 'application/x-ndjson; charset=utf-8',
          'Cache-Control': 'no-cache, no-transform',
          Connection: 'keep-alive',
          'X-Accel-Buffering': 'no',
        })

        const reqAbort = new AbortController()
        const onClose = () => {
          if (!res.writableEnded) {
            reqAbort.abort(new Error('client_closed'))
          }
        }
        req.on('close', onClose)

        const writeFrame = (event) => {
          if (res.writableEnded || res.destroyed) return
          try {
            res.write(`${JSON.stringify(event)}\n`)
          } catch {
            /* ignore broken pipe */
          }
        }

        try {
          await runner.execute(
            {
              jobId: body.jobId,
              botId: body.botId,
              botConfig: body.botConfig,
              task: body.task,
              context: body.context,
              messages: body.messages,
              sessionId: body.sessionId,
              maxSteps: body.maxSteps,
              signal: reqAbort.signal,
            },
            writeFrame,
          )
        } catch (err) {
          writeFrame({
            type: 'error',
            code: 'EXECUTE_UNHANDLED_ERROR',
            message: err?.message || String(err),
            jobId: body?.jobId,
            botId: body?.botId,
          })
        } finally {
          req.off('close', onClose)
          if (!res.writableEnded) {
            res.end()
          }
        }
      },
    }),
  )

  // 3. POST /internal/dsh-bots/cancel
  disposers.push(
    ctx.webServer.register({
      kind: 'exact',
      path: ROUTE_CANCEL,
      handler: async (req, res) => {
        if (req.method !== 'POST') {
          sendJson(res, 405, { ok: false, code: 'METHOD_NOT_ALLOWED', message: '仅支持 POST' })
          return
        }
        if (!authorize(req, res)) return

        let body
        try {
          body = await readJsonBody(req)
        } catch (err) {
          sendJson(res, 400, { ok: false, code: 'INVALID_JSON', message: err?.message || '无效的 JSON 请求体' })
          return
        }

        const jobId = String(body?.jobId || '').trim()
        if (!jobId) {
          sendJson(res, 400, { ok: false, code: 'MISSING_JOB_ID', message: '缺少 jobId' })
          return
        }

        const result = runner.cancel(jobId)
        sendJson(res, 200, result)
      },
    }),
  )

  return () => {
    for (const dispose of disposers) {
      try {
        if (typeof dispose === 'function') dispose()
      } catch {
        /* ignore */
      }
    }
  }
}
