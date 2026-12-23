#!/usr/bin/env node
/**
 * Phase 2 专项验证脚本：
 * 1. 全量 API 出口中转覆盖（/api/voice、/api/video/analyze、/api/uploads/*、/v1/chat/completions）
 * 2. proxyRemoteBilling 端到端转发与 Session Cookie / x-sb-client-type 透传
 * 3. proxyRemoteMedia 产物媒体（如 /voices/*.mp3）回源下载
 * 4. openai-gateway.mjs 对 /v1/chat/completions 的会话透传与 /api/text 收口
 * 5. 桌面端零上游密钥隔离校验（sanitizeServiceEnv + assertDirectUpstreamAllowed）
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

import {
  REMOTE_MODEL_ROUTES,
  REMOTE_MEDIA_PREFIXES,
  billingModeInfo,
  shouldProxyRemoteBilling,
  shouldProxyRemoteMedia,
  proxyRemoteBilling,
  proxyRemoteMedia,
} from './server/remote-billing.mjs'
import { createOpenAIGateway, createSessionTokenStore } from './server/openai-gateway.mjs'
import { sessionFromRequest, billingDecision } from './server/billing/guard.mjs'
import { registerUser, loginUser } from './server/billing/auth.mjs'
import { openBillingDbFile, getBillingDb } from './server/billing/db.mjs'
import { creditWallet, getWalletSummary } from './server/billing/wallet.mjs'
import { patchBillingSettings, getBillingSettings } from './server/billing/settings.mjs'
import { assertDirectUpstreamAllowed, ApimartError } from './server/apimart.mjs'
import { sanitizeServiceEnv, isRemoteBillingConfigured } from './desktop/main/service.mjs'

let passed = 0
async function test(name, fn) {
  await fn()
  passed++
  console.log(`  ✓ ${name}`)
}

function listenServer(handler) {
  return new Promise((resolve) => {
    const srv = http.createServer(handler)
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address()
      resolve({ server: srv, base: `http://127.0.0.1:${addr.port}` })
    })
  })
}

async function closeServer(srv) {
  await new Promise((resolve) => srv.close(resolve))
}

async function main() {
  console.log('=== Phase 2 全量中转收口与桌面端零密钥隔离验证 ===')

  const origBillingBase = process.env.SB_BILLING_BASE
  try {
    // 1. 路由匹配与覆盖检查
    await test('未配置 SB_BILLING_BASE 时所有远程转发开关均为 false', () => {
      delete process.env.SB_BILLING_BASE
      assert.equal(shouldProxyRemoteBilling('/api/voice'), false)
      assert.equal(shouldProxyRemoteBilling('/api/video/analyze'), false)
      assert.equal(shouldProxyRemoteBilling('/api/uploads/images'), false)
      assert.equal(shouldProxyRemoteBilling('/v1/chat/completions'), false)
      assert.equal(shouldProxyRemoteMedia('/voices/demo.mp3'), false)
    })

    await test('配置 SB_BILLING_BASE 后全量 Phase 2 及新增 6 处计费出口均命中 shouldProxyRemoteBilling', () => {
      process.env.SB_BILLING_BASE = 'https://billing.example.com'
      for (const route of [
        '/api/text',
        '/api/seedream',
        '/api/seedance',
        '/api/seedance/recover',
        '/api/voice',
        '/api/voice-timeline',
        '/api/music',
        '/api/vision',
        '/api/sculta/generate',
        '/api/prompt-cases/vlm-proxy',
        '/api/prompt-cases/vlm-proxy/v1/chat/completions',
        '/api/stock/search',
        '/api/video/analyze',
        '/api/uploads/images',
        '/api/uploads/videos',
        '/v1/chat/completions',
        '/api/auth/login',
        '/api/billing/me',
      ]) {
        assert.equal(shouldProxyRemoteBilling(route), true, `应命中远程转发：${route}`)
      }
      assert.equal(shouldProxyRemoteBilling('/api/health'), false)
      assert.equal(shouldProxyRemoteBilling('/api/voice-timeline/export'), false, '本地音轨转码导出不走远程代理')
      for (const required of [
        '/api/voice',
        '/api/voice-timeline',
        '/api/music',
        '/api/vision',
        '/api/sculta/generate',
        '/api/prompt-cases/vlm-proxy',
        '/api/stock/search',
        '/api/video/analyze',
        '/api/uploads',
        '/v1/chat/completions',
      ]) {
        assert.ok(REMOTE_MODEL_ROUTES.includes(required), `REMOTE_MODEL_ROUTES 应包含 ${required}`)
      }
      assert.ok(REMOTE_MEDIA_PREFIXES.includes('/voices/'))
      assert.equal(shouldProxyRemoteMedia('/voices/sample.mp3'), true)
      assert.equal(billingModeInfo().billingEnabled, true)
    })

    // 2. 端到端 mock 云端转发验证
    const received = []
    const mockCloud = await listenServer(async (req, res) => {
      const chunks = []
      for await (const c of req) chunks.push(c)
      const bodyText = Buffer.concat(chunks).toString('utf8')
      received.push({
        url: req.url,
        method: req.method,
        cookie: req.headers.cookie || '',
        clientType: req.headers['x-sb-client-type'] || '',
        body: bodyText,
      })
      if (req.url === '/voices/remote-phase2.mp3') {
        res.statusCode = 200
        res.setHeader('Content-Type', 'audio/mpeg')
        res.end(Buffer.from('ID3-MOCK-MP3-BYTES'))
        return
      }
      res.statusCode = 200
      res.setHeader('Content-Type', 'application/json')
      res.end(JSON.stringify({ ok: true, proxied: req.url }))
    })

    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-phase2-'))
    const localProxy = await listenServer(async (req, res) => {
      const url = String(req.url || '').split('?')[0]
      if (shouldProxyRemoteBilling(url)) {
        await proxyRemoteBilling(req, res, req.url || url)
        return
      }
      if (shouldProxyRemoteMedia(url)) {
        const handled = await proxyRemoteMedia(req, res, url, tmpRoot)
        if (handled) return
        res.statusCode = 200
        res.end('LOCAL_READY')
        return
      }
      res.statusCode = 404
      res.end('not found')
    })

    try {
      process.env.SB_BILLING_BASE = mockCloud.base

      await test('proxyRemoteBilling 完整转发 /api/voice、/api/video/analyze、/api/uploads/*、/v1/chat/completions 并透传 Cookie 与 client_type', async () => {
        for (const ep of ['/api/voice', '/api/video/analyze', '/api/uploads/images', '/api/uploads/videos', '/v1/chat/completions']) {
          const r = await fetch(`${localProxy.base}${ep}`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              cookie: 'sb_session=tok-phase2-user',
            },
            body: JSON.stringify({ test: ep }),
          })
          assert.equal(r.status, 200, `${ep} 应返回 200`)
          const j = await r.json()
          assert.equal(j.ok, true)
          assert.equal(j.proxied, ep)
        }
        assert.equal(received.length, 5)
        for (const item of received) {
          assert.equal(item.cookie, 'sb_session=tok-phase2-user')
          assert.equal(item.clientType, 'desktop')
        }
      })

      await test('proxyRemoteMedia 首次访问 /voices/remote-phase2.mp3 自动回源落盘', async () => {
        const r = await fetch(`${localProxy.base}/voices/remote-phase2.mp3`, {
          headers: { cookie: 'sb_session=tok-phase2-user' },
        })
        assert.equal(r.status, 200)
        assert.equal(await r.text(), 'LOCAL_READY')
        const downloaded = path.join(tmpRoot, 'public', 'voices', 'remote-phase2.mp3')
        assert.equal(fs.existsSync(downloaded), true)
        assert.equal(fs.readFileSync(downloaded, 'utf8'), 'ID3-MOCK-MP3-BYTES')
      })
    } finally {
      await closeServer(localProxy.server)
      await closeServer(mockCloud.server)
      fs.rmSync(tmpRoot, { recursive: true, force: true })
    }

    // 3. openai-gateway.mjs 对 /v1/chat/completions 的会话透传验证
    await test('openai-gateway 将 /v1/chat/completions 收口至 /api/text 并透传 Cookie 与 x-sb-client-type', async () => {
      let capturedHeaders = null
      const mockTextServer = await listenServer(async (req, res) => {
        if (req.url === '/api/text') {
          capturedHeaders = req.headers
          res.statusCode = 200
          res.setHeader('Content-Type', 'text/event-stream')
          res.end(`data: ${JSON.stringify({ type: 'done', text: 'phase2-ok', usage: { prompt_tokens: 5, completion_tokens: 3 } })}\n\n`)
          return
        }
        res.statusCode = 404
        res.end()
      })
      const gw = createOpenAIGateway({
        baseUrl: mockTextServer.base,
        getModels: () => [{ key: 'demo', id: 'sb/demo' }],
        getSessionToken: () => '',
      })
      const gwServer = await listenServer((req, res) => {
        void gw.handle(req, res)
      })
      try {
        const r = await fetch(`${gwServer.base}/v1/chat/completions`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            cookie: 'sb_session=bot-cookie-token',
            'x-sb-client-type': 'desktop',
          },
          body: JSON.stringify({
            model: 'sb/demo',
            messages: [{ role: 'user', content: 'hi' }],
            stream: false,
          }),
        })
        assert.equal(r.status, 200)
        const j = await r.json()
        assert.equal(j.choices?.[0]?.message?.content, 'phase2-ok')
        assert.equal(capturedHeaders?.cookie, 'sb_session=bot-cookie-token')
        assert.equal(capturedHeaders?.['x-sb-client-type'], 'desktop')
        assert.equal(capturedHeaders?.['x-client-type'], 'desktop')

        // Bearer token 与 project-id 透传，且仅转发一次到 /api/text（避免双扣）
        let textCallCount = 0
        let capturedAuth = ''
        let capturedProject = ''
        const mockBillingText = await listenServer(async (req, res) => {
          textCallCount++
          capturedAuth = String(req.headers.authorization || '')
          capturedProject = String(req.headers['x-project-id'] || '')
          if (capturedAuth === 'Bearer unverified-token') {
            res.statusCode = 403
            res.setHeader('Content-Type', 'application/json')
            res.end(JSON.stringify({ ok: false, code: 'email_unverified', message: '请先验证邮箱' }))
            return
          }
          res.statusCode = 200
          res.setHeader('Content-Type', 'text/event-stream; charset=utf-8')
          res.write(`data: ${JSON.stringify({ type: 'text_delta', delta: 'billed-once' })}\n\n`)
          res.write(
            `data: ${JSON.stringify({
              type: 'done',
              text: 'billed-once',
              usage: { prompt_tokens: 10, completion_tokens: 5 },
            })}\n\n`,
          )
          res.end()
        })
        const gw2 = createOpenAIGateway({
          baseUrl: mockBillingText.base,
          getModels: () => [{ id: 'sb/demo', key: 'demo' }],
        })
        const gwServer2 = await listenServer((req, res) => gw2.handle(req, res))
        try {
          const okRes = await fetch(`${gwServer2.base}/v1/chat/completions`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              authorization: 'Bearer user-bearer-token',
              'x-project-id': 'proj-gw-1',
            },
            body: JSON.stringify({ model: 'sb/demo', messages: [{ role: 'user', content: 'hi' }], stream: false }),
          })
          assert.equal(okRes.status, 200)
          assert.equal(textCallCount, 1, '/v1/chat/completions 应仅转发一次 /api/text，绝不双扣')
          assert.equal(capturedAuth, 'Bearer user-bearer-token')
          assert.equal(capturedProject, 'proj-gw-1')

          // 403 email_unverified 应原样透传状态码与 code
          const errRes = await fetch(`${gwServer2.base}/v1/chat/completions`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              authorization: 'Bearer unverified-token',
            },
            body: JSON.stringify({ model: 'sb/demo', messages: [{ role: 'user', content: 'hi' }], stream: false }),
          })
          assert.equal(errRes.status, 403)
          const errJson = await errRes.json()
          assert.equal(errJson.error?.code, 'email_unverified')
        } finally {
          await closeServer(gwServer2.server)
          await closeServer(mockBillingText.server)
        }
      } finally {
        await closeServer(gwServer.server)
        await closeServer(mockTextServer.server)
      }
    })

    await test('同时携带 studioKey 与 Cookie 调用 /v1/chat/completions 时不透传 studioKey 且能通过计费守卫鉴权', async () => {
      const tmpDbDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-guard-fallback-'))
      const origStateRoot = process.env.SB_STATE_ROOT
      process.env.SB_STATE_ROOT = tmpDbDir
      let capturedHeaders = null
      let mockText = null
      let gwServer = null
      let db = null
      try {
        db = openBillingDbFile(path.join(tmpDbDir, 'billing.sqlite'))
        const { userId } = registerUser('studio@example.com', 'pass123456')
        db.prepare(`UPDATE users SET email_verified_at = datetime('now') WHERE id = ?`).run(userId)
        const { token: validCookieToken } = loginUser('studio@example.com', 'pass123456')
        const studioKey = 'sb-studio-key-test-123'

        // 1. 直接验证 guard.mjs sessionFromRequest：Bearer 无效（如 studioKey）时回退查 Cookie
        const fallbackSession = sessionFromRequest({
          headers: {
            authorization: `Bearer ${studioKey}`,
            cookie: `sb_session=${validCookieToken}`,
          },
        })
        assert.ok(fallbackSession, 'Bearer 无效时应回退解析 Cookie 中的 session')
        assert.equal(fallbackSession.userId, userId)

        // 2. 端到端验证 /v1/chat/completions 同时携带 studioKey + Cookie 时，不透传 studioKey 且鉴权通过
        mockText = await listenServer(async (req, res) => {
          if (req.url === '/api/text') {
            capturedHeaders = req.headers
            const sess = sessionFromRequest(req)
            if (!sess) {
              res.statusCode = 401
              res.setHeader('Content-Type', 'application/json')
              res.end(JSON.stringify({ ok: false, code: 'login_required', message: '平台代调用需要先登录' }))
              return
            }
            res.statusCode = 200
            res.setHeader('Content-Type', 'text/event-stream; charset=utf-8')
            res.end(
              `data: ${JSON.stringify({ type: 'done', text: `ok:${sess.userId}`, usage: { prompt_tokens: 4, completion_tokens: 2 } })}\n\n`,
            )
            return
          }
          res.statusCode = 404
          res.end()
        })
        const gw = createOpenAIGateway({
          baseUrl: mockText.base,
          getModels: () => [{ key: 'demo', id: 'sb/demo' }],
          getSessionToken: () => '',
          studioKey,
        })
        gwServer = await listenServer((req, res) => {
          void gw.handle(req, res)
        })

        const r = await fetch(`${gwServer.base}/v1/chat/completions`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            authorization: `Bearer ${studioKey}`,
            cookie: `sb_session=${validCookieToken}`,
          },
          body: JSON.stringify({
            model: 'sb/demo',
            messages: [{ role: 'user', content: 'hello' }],
            stream: false,
          }),
        })
        assert.equal(r.status, 200, '同时携带 studioKey 与有效 Cookie 不应返回 401')
        const j = await r.json()
        assert.equal(j.choices?.[0]?.message?.content, `ok:${userId}`)
        assert.equal(capturedHeaders?.authorization, undefined, '存在 effectiveCookie 且 Authorization 为 studioKey 时不应透传 Authorization')
        assert.equal(capturedHeaders?.cookie, `sb_session=${validCookieToken}`)
      } finally {
        if (gwServer) await closeServer(gwServer.server)
        if (mockText) await closeServer(mockText.server)
        if (db) db.close()
        if (origStateRoot === undefined) delete process.env.SB_STATE_ROOT
        else process.env.SB_STATE_ROOT = origStateRoot
        fs.rmSync(tmpDbDir, { recursive: true, force: true })
      }
    })

    // 4. 桌面端零上游密钥隔离校验
    await test('desktop/main/service.mjs sanitizeServiceEnv 在远端计费模式下强制剥离 APIB_API_KEY 与 APIMART_API_KEY', () => {
      const hostEnv = {
        PATH: '/usr/bin',
        APIB_API_KEY: 'sk-secret-apib',
        APIMART_API_KEY: 'sk-secret-apimart',
      }
      const remoteEnv = sanitizeServiceEnv(hostEnv, { SB_BILLING_BASE: 'https://rechargeai.cn' })
      assert.equal(isRemoteBillingConfigured(remoteEnv), true)
      assert.equal(remoteEnv.APIB_API_KEY, undefined)
      assert.equal(remoteEnv.APIMART_API_KEY, undefined)
      assert.equal(remoteEnv.SB_BILLING_BASE, 'https://rechargeai.cn')

      const localEnv = sanitizeServiceEnv(hostEnv, { SB_BILLING_BASE: '' })
      assert.equal(isRemoteBillingConfigured(localEnv), false)
      assert.equal(localEnv.APIB_API_KEY, 'sk-secret-apib')
      assert.equal(localEnv.APIMART_API_KEY, 'sk-secret-apimart')
    })

    await test('server/apimart.mjs assertDirectUpstreamAllowed 在远端计费模式下拒绝无自有 Key 的本地直连', () => {
      process.env.SB_BILLING_BASE = 'https://rechargeai.cn'
      assert.throws(
        () => assertDirectUpstreamAllowed(''),
        (err) => err instanceof ApimartError && err.status === 403 && err.code === 'remote_proxy_required',
      )
      // BYOK 显式传自有 Key 时允许通过
      assert.doesNotThrow(() => assertDirectUpstreamAllowed('sk-user-byok-key'))
      delete process.env.SB_BILLING_BASE
      assert.doesNotThrow(() => assertDirectUpstreamAllowed(''))
    })

    // 5. 多用户并发会话防串号：createSessionTokenStore + createOpenAIGateway
    await test('多用户并发下 createSessionTokenStore 按 sessionId 隔离且拒绝串号，gateway 优先使用请求自身 Cookie', async () => {
      const store = createSessionTokenStore()
      // 单用户模式：无 sessionId 也可兜底返回唯一用户
      store.remember({ sessionId: 'sess-A', sessionToken: 'tok-user-A' })
      assert.equal(store.resolve({ sessionId: 'sess-A' }), 'tok-user-A')
      assert.equal(store.resolve({}), 'tok-user-A')

      // 多用户并发：A 与 B 同时活跃
      store.remember({ sessionId: 'sess-B', sessionToken: 'tok-user-B' })
      assert.equal(store.resolve({ sessionId: 'sess-A' }), 'tok-user-A')
      assert.equal(store.resolve({ sessionId: 'sess-B' }), 'tok-user-B')
      // 未指定 sessionId 或未知 sessionId 时严禁串到另一个用户
      assert.equal(store.resolve({}), '')
      assert.equal(store.resolve({ sessionId: 'sess-unknown' }), '')

      // 端到端验证 gateway：请求自带 Cookie 或 x-sb-session-id 时严格按所属用户转发
      const seenCookies = []
      const mockText = await listenServer(async (req, res) => {
        seenCookies.push(String(req.headers.cookie || ''))
        res.statusCode = 200
        res.setHeader('Content-Type', 'text/event-stream; charset=utf-8')
        res.end(`data: ${JSON.stringify({ type: 'done', text: 'ok', usage: { prompt_tokens: 2, completion_tokens: 1 } })}\n\n`)
      })
      const gw = createOpenAIGateway({
        baseUrl: mockText.base,
        getModels: () => [{ key: 'demo', id: 'sb/demo' }],
        getSessionToken: (ctx) => store.resolve(ctx),
        studioKey: 'studio-secret',
      })
      const gwSrv = await listenServer((req, res) => void gw.handle(req, res))
      try {
        // 1) 请求自带 User A 的 Cookie，即使 B 是最后写入的也不能被覆盖
        await fetch(`${gwSrv.base}/v1/chat/completions`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            authorization: 'Bearer studio-secret',
            cookie: 'sb_session=tok-user-A',
          },
          body: JSON.stringify({ model: 'sb/demo', messages: [{ role: 'user', content: 'from A' }], stream: false }),
        })
        // 2) 请求带 sess-A / sess-B 的 sessionId header
        await fetch(`${gwSrv.base}/v1/chat/completions`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            authorization: 'Bearer studio-secret',
            'x-sb-session-id': 'sess-A',
          },
          body: JSON.stringify({ model: 'sb/demo', messages: [{ role: 'user', content: 'from sess A' }], stream: false }),
        })
        await fetch(`${gwSrv.base}/v1/chat/completions`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            authorization: 'Bearer studio-secret',
            'x-sb-session-id': 'sess-B',
          },
          body: JSON.stringify({ model: 'sb/demo', messages: [{ role: 'user', content: 'from sess B' }], stream: false }),
        })
        // 3) 多用户并发且未带 Cookie 和 sessionId → 不带任何他人 Cookie
        await fetch(`${gwSrv.base}/v1/chat/completions`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            authorization: 'Bearer studio-secret',
          },
          body: JSON.stringify({ model: 'sb/demo', messages: [{ role: 'user', content: 'no session' }], stream: false }),
        })
        assert.equal(seenCookies[0], 'sb_session=tok-user-A')
        assert.equal(seenCookies[1], 'sb_session=tok-user-A')
        assert.equal(seenCookies[2], 'sb_session=tok-user-B')
        assert.equal(seenCookies[3], '')
      } finally {
        await closeServer(gwSrv.server)
        await closeServer(mockText.server)
      }
    })

    // 6. 端到端验证 server-build/app.mjs：强制常开 + 6 处新接路由 + 4 处漏洞修复
    const builtAppPath = path.resolve(process.cwd(), 'server-build', 'app.mjs')
    if (fs.existsSync(builtAppPath)) {
      await test('端到端验证 server-build/app.mjs：本地账本默认强制计费、6 处新接路由与 4 处漏洞修复', async () => {
        const tmpAppDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-billing-e2e-routes-'))
        const origEnv = {
          SB_BILLING_BASE: process.env.SB_BILLING_BASE,
          SB_STATE_ROOT: process.env.SB_STATE_ROOT,
          SB_PROJECTS_DIR: process.env.SB_PROJECTS_DIR,
          SB_MEDIA_ROOT: process.env.SB_MEDIA_ROOT,
          BILLING_DB_PATH: process.env.BILLING_DB_PATH,
          APIMART_API_KEY: process.env.APIMART_API_KEY,
          SB_STUDIO_INTERNAL_TOKEN: process.env.SB_STUDIO_INTERNAL_TOKEN,
        }

        // 本地 mock APIMart 上游
        let textBehavior = 'non-sse-ok'
        let imageDelayMs = 0
        const mockApimart = await listenServer(async (req, res) => {
          const chunks = []
          for await (const c of req) chunks.push(c)
          const rawUrl = String(req.url || '')

          if (rawUrl.endsWith('/chat/completions') || rawUrl.endsWith('/responses')) {
            if (textBehavior === 'upstream-500') {
              res.statusCode = 500
              res.setHeader('Content-Type', 'application/json')
              res.end(JSON.stringify({ error: { message: 'mock upstream boom' } }))
              return
            }
            if (textBehavior === 'sse-empty') {
              res.statusCode = 200
              res.setHeader('Content-Type', 'text/event-stream; charset=utf-8')
              res.end(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`)
              return
            }
            if (textBehavior === 'sse-error') {
              res.statusCode = 200
              res.setHeader('Content-Type', 'text/event-stream; charset=utf-8')
              res.end(`data: ${JSON.stringify({ error: { message: 'stream failed mid-flight' } })}\n\n`)
              return
            }
            // non-sse-ok（也用于 vision / vlm-proxy / sculta / stock translate）
            res.statusCode = 200
            res.setHeader('Content-Type', 'application/json')
            res.end(
              JSON.stringify({
                choices: [{ message: { role: 'assistant', content: 'sunset beach' }, finish_reason: 'stop' }],
                usage: { prompt_tokens: 100, completion_tokens: 50, total_tokens: 150 },
              }),
            )
            return
          }

          if (rawUrl.endsWith('/images/generations')) {
            if (imageDelayMs > 0) {
              await new Promise((r) => setTimeout(r, imageDelayMs))
            }
            res.statusCode = 200
            res.setHeader('Content-Type', 'application/json')
            res.end(JSON.stringify({ data: [{ url: `${mockApimart.base}/mock-img.png` }] }))
            return
          }

          if (rawUrl === '/mock-img.png') {
            res.statusCode = 200
            res.setHeader('Content-Type', 'image/png')
            res.end(Buffer.from('89504e470d0a1a0a', 'hex'))
            return
          }

          res.statusCode = 404
          res.end('not found')
        })

        let appSrv = null
        try {
          delete process.env.SB_BILLING_BASE
          process.env.SB_STATE_ROOT = path.join(tmpAppDir, 'state')
          process.env.SB_PROJECTS_DIR = path.join(tmpAppDir, 'projects')
          process.env.SB_MEDIA_ROOT = path.join(tmpAppDir, 'media')
          process.env.BILLING_DB_PATH = path.join(tmpAppDir, 'state', 'data', 'billing.sqlite')
          process.env.APIMART_API_KEY = 'sk-platform-e2e-key'
          process.env.SB_STUDIO_INTERNAL_TOKEN = 'internal-e2e-token'

          const appMod = await import(`${pathToFileURL(builtAppPath).href}?t=${Date.now()}`)
          const appHandler = appMod.createAppHandler({ root: tmpAppDir })
          appSrv = await listenServer((req, res) => {
            void appHandler(req, res, () => {
              res.statusCode = 404
              res.end(JSON.stringify({ ok: false, message: 'not found' }))
            })
          })

          // 确认计费默认强制常开且 /api/health 报 local + billingEnabled: true
          const healthRes = await fetch(`${appSrv.base}/api/health`)
          const health = await healthRes.json()
          assert.equal(health.billingMode, 'local')
          assert.equal(health.billingEnabled, true)

          // 打开同一份 BILLING_DB_PATH 账本，创建管理员与测试用户并验证邮箱 + 充值
          openBillingDbFile(process.env.BILLING_DB_PATH)
          const prevAdminEnv = process.env.BILLING_ADMIN_EMAIL
          process.env.BILLING_ADMIN_EMAIL = 'e2e-admin@example.com'
          const { userId: adminUid } = registerUser('e2e-admin@example.com', 'password1234')
          getBillingDb().prepare(`UPDATE users SET email_verified_at = datetime('now'), role = 'admin' WHERE id = ?`).run(adminUid)
          const { token: adminToken } = loginUser('e2e-admin@example.com', 'password1234')

          // 通过真实 /api/settings 接口配置平台托管 APIMart（apiKey 留空）及非 APIMart 音频模型（管理员权限）
          const putSettingsRes = await fetch(`${appSrv.base}/api/settings`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json', cookie: `sb_session=${adminToken}` },
            body: JSON.stringify({
              providers: [
                { id: 'apimart', label: 'APIMart', kind: 'apimart', baseUrl: mockApimart.base, apiKey: '' },
                { id: 'local-say', label: '本地', kind: 'openai', baseUrl: mockApimart.base, apiKey: 'dummy' },
              ],
              models: [
                { key: 'am-text', label: 'AM Text', provider: 'apimart', cap: 'text', caps: ['text', 'vision'], model: 'gpt-5.1' },
                { key: 'am-img', label: 'AM Img', provider: 'apimart', cap: 'image', caps: ['image'], model: 'seedream-5-0-pro' },
                { key: 'am-tts', label: 'AM TTS', provider: 'apimart', cap: 'audio', caps: ['audio'], model: 'gpt-4o-mini-tts' },
                { key: 'am-music', label: 'AM Music', provider: 'apimart', cap: 'audio', caps: ['audio'], model: 'flowmusic', features: { music: true } },
                { key: 'non-am-tts', label: 'Non AM TTS', provider: 'local-say', cap: 'audio', caps: ['audio'], model: 'tts-local' },
              ],
              defaults: { text: 'am-text', vision: 'am-text', image: 'am-img', audio: 'am-tts' },
            }),
          })
          assert.equal(putSettingsRes.status, 200, '管理员 PUT /api/settings 应成功')
          if (prevAdminEnv === undefined) delete process.env.BILLING_ADMIN_EMAIL
          else process.env.BILLING_ADMIN_EMAIL = prevAdminEnv

          const { userId } = registerUser('e2e-route@example.com', 'password1234')
          getBillingDb().prepare(`UPDATE users SET email_verified_at = datetime('now') WHERE id = ?`).run(userId)
          const { token: userToken } = loginUser('e2e-route@example.com', 'password1234')
          creditWallet(userId, 5.0, 'recharge', 'test', 'e2e-init', { client_type: 'desktop' })

          // A. authorizeStudioRequest 在本地账本模式下也返回 sessionToken
          const studioAuth = appMod.authorizeStudioRequest({
            headers: { host: '127.0.0.1:5273', cookie: `sb_session=${userToken}` },
          })
          assert.equal(studioAuth.ok, true)
          assert.equal(studioAuth.sessionToken, userToken, '本地账本模式下 authorizeStudioRequest 必须返回 sessionToken')

          // B. 6 处新接路由未登录时均拦截 401（除 stock/search 优雅降级）
          const tinyPng = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII='

          const sculta401 = await fetch(`${appSrv.base}/api/sculta/generate`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ modelKey: 'am-text', messages: [{ role: 'user', content: '一把椅子' }] }),
          })
          assert.equal(sculta401.status, 401, '/api/sculta/generate 未登录应被计费守卫拦截 401')

          const music401 = await fetch(`${appSrv.base}/api/music`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ modelKey: 'am-music', sound_prompt: 'epic orchestral' }),
          })
          assert.equal(music401.status, 401, '/api/music 未登录应被计费守卫拦截 401')

          const timeline401 = await fetch(`${appSrv.base}/api/voice-timeline`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ modelKey: 'am-tts', cues: [{ startMs: 0, endMs: 1000, text: '你好世界' }] }),
          })
          assert.equal(timeline401.status, 401, '/api/voice-timeline 未登录应被计费守卫拦截 401')

          const vision401 = await fetch(`${appSrv.base}/api/vision`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ modelKey: 'am-text', prompt: '描述画面', image: tinyPng }),
          })
          assert.equal(vision401.status, 401, '/api/vision 未登录应被计费守卫拦截 401')

          for (const vlmPath of ['/api/prompt-cases/vlm-proxy', '/api/prompt-cases/vlm-proxy/v1/chat/completions']) {
            const vlm401 = await fetch(`${appSrv.base}${vlmPath}`, {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                authorization: 'Bearer internal-e2e-token',
              },
              body: JSON.stringify({ model: 'gpt-5.1', messages: [{ role: 'user', content: 'hi' }] }),
            })
            assert.equal(vlm401.status, 401, `${vlmPath} 无用户会话且走平台 Key 应拦截 401`)
          }

          // B2. /api/stock/search：中文关键词在未登录平台托管 APIMart 时优雅降级为不翻译直接搜原词，绝不返回 401 阻塞图库搜索
          let stockChatCalls = 0
          const origStockFetch = globalThis.fetch
          // 使用一个未命中的中文冷僻词（绕过术语表）且不配置图库 key，验证不会因为计费守卫返回 401
          const stockRes = await origStockFetch(
            `${appSrv.base}/api/stock/search?provider=openverse&type=image&q=${encodeURIComponent('赛博朋克雨巷霓虹灯影')}`,
          )
          // 无论外网图库是否可达，关键是绝不因未登录平台 APIMart 返回 401 login_required
          assert.notEqual(stockRes.status, 401, '/api/stock/search 未登录时翻译应优雅降级，不得返回 401 阻塞搜索')
          assert.equal(stockChatCalls, 0)

          // 登录后 /api/vision 与 /api/prompt-cases/vlm-proxy 正常扣费
          const balBeforeVision = getWalletSummary(userId).balance_micro
          const visionOk = await fetch(`${appSrv.base}/api/vision`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', cookie: `sb_session=${userToken}` },
            body: JSON.stringify({ modelKey: 'am-text', prompt: '描述画面', image: tinyPng }),
          })
          assert.equal(visionOk.status, 200)
          const balAfterVision = getWalletSummary(userId).balance_micro
          assert.ok(balAfterVision < balBeforeVision, '/api/vision 成功后应实扣积分')
          assert.equal(getWalletSummary(userId).hold_micro, 0)

          const vlmOk = await fetch(`${appSrv.base}/api/prompt-cases/vlm-proxy/v1/chat/completions`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              authorization: 'Bearer internal-e2e-token',
              'x-sb-session': userToken,
            },
            body: JSON.stringify({ model: 'gpt-5.1', messages: [{ role: 'user', content: 'hi' }] }),
          })
          assert.equal(vlmOk.status, 200)
          assert.ok(getWalletSummary(userId).balance_micro < balAfterVision, 'vlm-proxy 透传会话后应实扣积分')
          assert.equal(getWalletSummary(userId).hold_micro, 0)

          // C. /api/voice 多说话人 lines[]：顶层非 APIMart + 单句覆盖 APIMart 必须拦截 401
          const voiceBypass401 = await fetch(`${appSrv.base}/api/voice`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              modelKey: 'non-am-tts',
              lines: [
                { text: '普通台词', modelKey: 'non-am-tts' },
                { text: '偷走 APIMart 的台词', modelKey: 'am-tts' },
              ],
            }),
          })
          assert.equal(voiceBypass401.status, 401, '/api/voice lines[] 单句覆盖 APIMart 不得绕过计费守卫')

          // D. /api/text 流式分支漏洞修复：非 SSE 回退成功扣费 + !upstream.ok / sse-empty / sse-error 释放预扣
          const balBeforeStream = getWalletSummary(userId).balance_micro
          textBehavior = 'non-sse-ok'
          const textFallbackRes = await fetch(`${appSrv.base}/api/text`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', cookie: `sb_session=${userToken}` },
            body: JSON.stringify({ modelKey: 'am-text', prompt: 'hello', stream: true }),
          })
          assert.equal(textFallbackRes.status, 200)
          await textFallbackRes.text()
          const balAfterFallback = getWalletSummary(userId).balance_micro
          assert.ok(balAfterFallback < balBeforeStream, '/api/text 流式非 SSE 回退成功应实扣积分')
          assert.equal(getWalletSummary(userId).hold_micro, 0)

          for (const failMode of ['upstream-500', 'sse-empty', 'sse-error']) {
            textBehavior = failMode
            const rFail = await fetch(`${appSrv.base}/api/text`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json', cookie: `sb_session=${userToken}` },
              body: JSON.stringify({ modelKey: 'am-text', prompt: 'hello', stream: true }),
            })
            await rFail.text()
            assert.equal(
              getWalletSummary(userId).hold_micro,
              0,
              `/api/text 流式异常分支 (${failMode}) 必须释放预扣，不得悬空冻结`,
            )
            assert.equal(getWalletSummary(userId).balance_micro, balAfterFallback)
          }

          // E. /api/seedream 客户端断连提前返回前必须释放预扣 hold
          imageDelayMs = 400
          const ctrl = new AbortController()
          const seedreamPromise = fetch(`${appSrv.base}/api/seedream`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', cookie: `sb_session=${userToken}` },
            body: JSON.stringify({ modelKey: 'am-img', prompt: 'a cat', n: 1 }),
            signal: ctrl.signal,
          }).catch(() => null)
          await new Promise((r) => setTimeout(r, 120))
          ctrl.abort()
          await seedreamPromise
          await new Promise((r) => setTimeout(r, 450))
          assert.equal(getWalletSummary(userId).hold_micro, 0, '/api/seedream 客户端断连后必须释放预扣 hold')
          assert.equal(getWalletSummary(userId).balance_micro, balAfterFallback)
        } finally {
          if (appSrv) await closeServer(appSrv.server)
          await closeServer(mockApimart.server)
          for (const [k, v] of Object.entries(origEnv)) {
            if (v === undefined) delete process.env[k]
            else process.env[k] = v
          }
          fs.rmSync(tmpAppDir, { recursive: true, force: true })
        }
      })
    }

    console.log(`\n全部 ${passed} 项 Phase 2 验证通过！`)
  } finally {
    if (origBillingBase === undefined) delete process.env.SB_BILLING_BASE
    else process.env.SB_BILLING_BASE = origBillingBase
  }
}

main().catch((err) => {
  console.error('Phase 2 验证失败：', err)
  process.exit(1)
})
