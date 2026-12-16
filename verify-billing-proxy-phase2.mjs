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

import {
  REMOTE_MODEL_ROUTES,
  REMOTE_MEDIA_PREFIXES,
  shouldProxyRemoteBilling,
  shouldProxyRemoteMedia,
  proxyRemoteBilling,
  proxyRemoteMedia,
} from './server/remote-billing.mjs'
import { createOpenAIGateway } from './server/openai-gateway.mjs'
import { sessionFromRequest } from './server/billing/guard.mjs'
import { registerUser, loginUser } from './server/billing/auth.mjs'
import { openBillingDbFile } from './server/billing/db.mjs'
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

    await test('配置 SB_BILLING_BASE 后全量 Phase 2 出口均命中 shouldProxyRemoteBilling', () => {
      process.env.SB_BILLING_BASE = 'https://billing.example.com'
      for (const route of [
        '/api/text',
        '/api/seedream',
        '/api/seedance',
        '/api/seedance/recover',
        '/api/voice',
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
      assert.ok(REMOTE_MODEL_ROUTES.includes('/api/voice'))
      assert.ok(REMOTE_MODEL_ROUTES.includes('/api/video/analyze'))
      assert.ok(REMOTE_MODEL_ROUTES.includes('/api/uploads'))
      assert.ok(REMOTE_MODEL_ROUTES.includes('/v1/chat/completions'))
      assert.ok(REMOTE_MEDIA_PREFIXES.includes('/voices/'))
      assert.equal(shouldProxyRemoteMedia('/voices/sample.mp3'), true)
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
