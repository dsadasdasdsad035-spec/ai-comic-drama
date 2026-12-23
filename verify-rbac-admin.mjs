#!/usr/bin/env node
/**
 * 双角色 RBAC（member/admin）强拦截 + 管理员计费与全平台账单 API 端到端验证脚本。
 *
 * 覆盖：
 * 1. billing.sqlite users.role 幂等迁移（含老库补列）
 * 2. 注册接口严格写死 role = 'member'，绝不允许通过请求体传 role 提权
 * 3. isAdminUser 同时兼容 DB role='admin' 与 BILLING_ADMIN_EMAIL（逗号分隔、大小写不敏感）
 * 4. /api/auth/login 与 /api/auth/me 统一返回 role 与 isAdmin
 * 5. 普通会员调全部敏感系统设置/渠道/MCP/技能/知识库/专家/计费管理接口强返 403 admin_required；
 *    未登录强返 401 login_required
 * 6. 普通会员调只读创作接口（/api/settings、/api/models、/api/voices、/api/project、/api/experts、/api/skills、个人钱包/流水）
 *    正常放行，且零明文 apiKey / secret 泄露
 * 7. 管理员调 /api/billing/admin/usage、/orders、/orders/:orderId/reconcile（含虎皮椒查单补账幂等）、/users、/prices*、/billing/settings 全绿
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { pathToFileURL } from 'node:url'

import { openBillingDbFile, getBillingDb } from './server/billing/db.mjs'
import { isAdminUser, loginUser, registerUser, requireAdmin } from './server/billing/auth.mjs'
import { creditWallet, getWalletSummary, holdCredits, releaseHold, settleFromHold } from './server/billing/wallet.mjs'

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

function extractCookie(res) {
  const setCookie = res.headers.get('set-cookie') || ''
  const m = setCookie.match(/sb_session=([^;]+)/)
  return m ? `sb_session=${m[1]}` : ''
}

async function main() {
  console.log('=== 双角色 RBAC 与管理员计费账单 API 验证 ===')

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-rbac-admin-'))
  const origEnv = {
    SB_BILLING_BASE: process.env.SB_BILLING_BASE,
    SB_STATE_ROOT: process.env.SB_STATE_ROOT,
    SB_PROJECTS_DIR: process.env.SB_PROJECTS_DIR,
    SB_MEDIA_ROOT: process.env.SB_MEDIA_ROOT,
    BILLING_DB_PATH: process.env.BILLING_DB_PATH,
    BILLING_ADMIN_EMAIL: process.env.BILLING_ADMIN_EMAIL,
    XUNHUPAY_APPID: process.env.XUNHUPAY_APPID,
    XUNHUPAY_SECRET: process.env.XUNHUPAY_SECRET,
    XUNHUPAY_GATEWAY: process.env.XUNHUPAY_GATEWAY,
    EMAIL_DRIVER: process.env.EMAIL_DRIVER,
  }

  let appSrv = null
  let mockXunhu = null

  try {
    // 1. 老库幂等迁移补齐 users.role
    await test('billing.sqlite 老库缺少 role 列时自动幂等迁移为 member', () => {
      const legacyDbPath = path.join(tmpDir, 'legacy.sqlite')
      const raw = new DatabaseSync(legacyDbPath)
      raw.exec(`
        CREATE TABLE users (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          email TEXT NOT NULL UNIQUE COLLATE NOCASE,
          password_hash TEXT NOT NULL,
          email_verified_at TEXT,
          disabled INTEGER DEFAULT 0,
          created_at TEXT NOT NULL DEFAULT (datetime('now'))
        );
        INSERT INTO users (email, password_hash) VALUES ('legacy@example.com', 'hash');
      `)
      raw.close()

      const migrated = openBillingDbFile(legacyDbPath)
      const cols = migrated.prepare('PRAGMA table_info(users)').all().map((r) => r.name)
      assert.ok(cols.includes('role'), '迁移后 users 表应存在 role 列')
      const row = migrated.prepare('SELECT role FROM users WHERE email = ?').get('legacy@example.com')
      assert.equal(row.role, 'member')
      migrated.close()
    })

    // 2. 启动 mock 虎皮椒网关（用于 /orders/:id/reconcile 验证）
    const xunhuOrderStatus = new Map()
    let xunhuQueryCalls = 0
    mockXunhu = await listenServer(async (req, res) => {
      const chunks = []
      for await (const c of req) chunks.push(c)
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')
      if (req.url === '/payment/query.html') {
        xunhuQueryCalls++
        const tradeId = String(body.out_trade_order || '')
        const status = xunhuOrderStatus.get(tradeId) || 'WP'
        res.statusCode = 200
        res.setHeader('Content-Type', 'application/json')
        res.end(
          JSON.stringify({
            errcode: 0,
            errmsg: 'success',
            data: {
              status,
              open_order_id: `xh_${tradeId}`,
              out_trade_order: tradeId,
            },
          }),
        )
        return
      }
      res.statusCode = 404
      res.end('{}')
    })

    // 3. 准备应用运行时环境并启动 server-build/app.mjs
    delete process.env.SB_BILLING_BASE
    process.env.SB_STATE_ROOT = path.join(tmpDir, 'state')
    process.env.SB_PROJECTS_DIR = path.join(tmpDir, 'projects')
    process.env.SB_MEDIA_ROOT = path.join(tmpDir, 'media')
    process.env.BILLING_DB_PATH = path.join(tmpDir, 'state', 'data', 'billing.sqlite')
    process.env.BILLING_ADMIN_EMAIL = 'EnvAdmin@Example.com, second-admin@example.com '
    process.env.XUNHUPAY_APPID = 'test-appid'
    process.env.XUNHUPAY_SECRET = 'test-secret'
    process.env.XUNHUPAY_GATEWAY = mockXunhu.base
    process.env.EMAIL_DRIVER = 'console'

    const builtAppPath = path.resolve(process.cwd(), 'server-build', 'app.mjs')
    assert.ok(fs.existsSync(builtAppPath), '需先运行 npm run build:server 生成 server-build/app.mjs')
    const appMod = await import(`${pathToFileURL(builtAppPath).href}?t=${Date.now()}`)
    const appHandler = appMod.createAppHandler({ root: tmpDir })
    appSrv = await listenServer((req, res) => {
      void appHandler(req, res, () => {
        res.statusCode = 404
        res.end(JSON.stringify({ ok: false, message: 'not found' }))
      })
    })

    // 4. 注册严格写死 role = 'member'，拒绝提权
    let memberCookie = ''
    let envAdminCookie = ''
    let dbAdminCookie = ''
    let memberId = 0
    let envAdminId = 0
    let dbAdminId = 0

    await test('POST /api/auth/register 忽略外部 role/isAdmin 提权参数，严格落库为 member', async () => {
      const regRes = await fetch(`${appSrv.base}/api/auth/register`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: 'member@example.com',
          password: 'password1234',
          role: 'admin',
          isAdmin: true,
        }),
      })
      assert.equal(regRes.status, 200)
      const regJson = await regRes.json()
      assert.equal(regJson.ok, true)

      openBillingDbFile(process.env.BILLING_DB_PATH)
      const dbRow = getBillingDb().prepare('SELECT id, email, role FROM users WHERE email = ?').get('member@example.com')
      assert.equal(dbRow.role, 'member', '数据库 role 必须强制为 member')
      memberId = dbRow.id

      const loginRes = await fetch(`${appSrv.base}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'member@example.com', password: 'password1234' }),
      })
      assert.equal(loginRes.status, 200)
      memberCookie = extractCookie(loginRes)
      assert.ok(memberCookie)
      const loginJson = await loginRes.json()
      assert.equal(loginJson.user.role, 'member')
      assert.equal(loginJson.user.isAdmin, false)

      const meRes = await fetch(`${appSrv.base}/api/auth/me`, { headers: { cookie: memberCookie } })
      assert.equal(meRes.status, 200)
      const meJson = await meRes.json()
      assert.equal(meJson.user.role, 'member')
      assert.equal(meJson.user.isAdmin, false)
      assert.equal(meJson.user.is_admin, false)
    })

    // 5. BILLING_ADMIN_EMAIL（逗号分隔 + 大小写不敏感）与 DB role='admin' 识别
    await test('isAdminUser 与 /api/auth/me 同时兼容 BILLING_ADMIN_EMAIL（逗号分隔、大小写不敏感）与 DB role=admin', async () => {
      assert.equal(isAdminUser({ email: 'envadmin@example.com', role: 'member' }), true)
      assert.equal(isAdminUser({ email: 'SECOND-ADMIN@example.com', role: 'member' }), true)
      assert.equal(isAdminUser({ email: 'other@example.com', role: 'admin' }), true)
      assert.equal(isAdminUser({ email: 'other@example.com', role: 'member' }), false)

      // 命中 BILLING_ADMIN_EMAIL 的账号（DB 中仍是 member）
      await fetch(`${appSrv.base}/api/auth/register`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'second-admin@example.com', password: 'password1234' }),
      })
      const envLoginRes = await fetch(`${appSrv.base}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'SECOND-ADMIN@EXAMPLE.COM', password: 'password1234' }),
      })
      assert.equal(envLoginRes.status, 200)
      envAdminCookie = extractCookie(envLoginRes)
      const envLoginJson = await envLoginRes.json()
      assert.equal(envLoginJson.user.role, 'admin')
      assert.equal(envLoginJson.user.isAdmin, true)
      envAdminId = envLoginJson.user.id

      const envMe = await (await fetch(`${appSrv.base}/api/auth/me`, { headers: { cookie: envAdminCookie } })).json()
      assert.equal(envMe.user.role, 'admin')
      assert.equal(envMe.user.isAdmin, true)

      // DB role = 'admin'（不在 BILLING_ADMIN_EMAIL 中）
      const regDbAdmin = registerUser('db-admin@example.com', 'password1234')
      dbAdminId = regDbAdmin.userId
      getBillingDb().prepare("UPDATE users SET role = 'admin', email_verified_at = datetime('now') WHERE id = ?").run(dbAdminId)
      const dbLoginRes = await fetch(`${appSrv.base}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'db-admin@example.com', password: 'password1234' }),
      })
      dbAdminCookie = extractCookie(dbLoginRes)
      const dbLoginJson = await dbLoginRes.json()
      assert.equal(dbLoginJson.user.role, 'admin')
      assert.equal(dbLoginJson.user.isAdmin, true)

      const dbMe = await (await fetch(`${appSrv.base}/api/auth/me`, { headers: { cookie: dbAdminCookie } })).json()
      assert.equal(dbMe.user.role, 'admin')
      assert.equal(dbMe.user.isAdmin, true)
    })

    // 6. requireAdmin helper 单元行为校验
    await test('requireAdmin(req, res) 守卫对未登录返 401 login_required，对普通会员返 403 admin_required', () => {
      const mockRes = () => {
        const state = { status: 200, body: '' }
        return {
          state,
          setHeader() {},
          end(chunk) {
            state.body = String(chunk || '')
          },
          set statusCode(code) {
            state.status = code
          },
        }
      }
      const r401 = mockRes()
      assert.equal(requireAdmin({ headers: {} }, r401), null)
      assert.equal(r401.state.status, 401)
      assert.equal(JSON.parse(r401.state.body).code, 'login_required')

      const memberTok = loginUser('member@example.com', 'password1234').token
      const r403 = mockRes()
      assert.equal(requireAdmin({ headers: { authorization: `Bearer ${memberTok}` } }, r403), null)
      assert.equal(r403.state.status, 403)
      const j403 = JSON.parse(r403.state.body)
      assert.equal(j403.code, 'admin_required')
      assert.equal(j403.message, '仅管理员可访问此功能')

      const adminTok = loginUser('db-admin@example.com', 'password1234').token
      const r200 = mockRes()
      const admin = requireAdmin({ headers: { authorization: `Bearer ${adminTok}` } }, r200)
      assert.ok(admin && admin.isAdmin === true && admin.role === 'admin')
    })

    // 7. 管理员写入含明文 API Key 的系统设置，随后验证普通会员强拦截 & 只读接口零明文泄露
    const SECRET_PROVIDER_KEY = 'sk-super-secret-provider-987654321'
    const SECRET_TOP_KEY = 'sk-super-secret-top-ark-123456'
    const SECRET_LIPSYNC_KEY = 'sk-super-secret-lipsync-key'
    const SECRET_DTK_KEY = 'sk-super-secret-dtk-key'

    await test('管理员可写入系统设置与渠道配置，并读取完整管理视图', async () => {
      const putRes = await fetch(`${appSrv.base}/api/settings`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', cookie: dbAdminCookie },
        body: JSON.stringify({
          apiKey: SECRET_TOP_KEY,
          providers: [
            {
              id: 'apimart',
              label: 'APIMart',
              kind: 'apimart',
              baseUrl: 'https://internal-gateway.secret.local/v1',
              apiKey: SECRET_PROVIDER_KEY,
            },
          ],
          models: [
            { key: 'am-text', label: 'AM Text', provider: 'apimart', cap: 'text', caps: ['text'], model: 'gpt-5.1' },
            { key: 'am-img', label: 'AM Img', provider: 'apimart', cap: 'image', caps: ['image'], model: 'seedream-5-0-pro' },
          ],
          defaults: { text: 'am-text', image: 'am-img' },
          lipSync: { provider: 'sync-labs', baseUrl: 'https://sync.secret.local', apiKey: SECRET_LIPSYNC_KEY, pricePerSecond: 0.1 },
          creative: { ingest: { dtk: { baseUrl: 'https://dtk.secret.local', apiKey: SECRET_DTK_KEY } } },
        }),
      })
      assert.equal(putRes.status, 200)
      const putJson = await putRes.json()
      assert.equal(putJson.ok, true)

      const adminGet = await fetch(`${appSrv.base}/api/settings/admin`, { headers: { cookie: envAdminCookie } })
      assert.equal(adminGet.status, 200)
      const adminGetJson = await adminGet.json()
      assert.equal(adminGetJson.ok, true)
      assert.ok(adminGetJson.db, '管理员视图包含设置库路径')
    })

    await test('普通会员调用全部敏感设置/渠道/MCP/技能/专家/知识库/计费管理接口强返 403 admin_required（未登录强返 401）', async () => {
      const protectedEndpoints = [
        ['PUT', '/api/settings', { defaults: { text: 'hijack' } }],
        ['GET', '/api/settings/admin', null],
        ['GET', '/api/settings?admin=1', null],
        ['POST', '/api/provider-catalog', { id: 'apimart' }],
        ['POST', '/api/test-provider', { id: 'apimart' }],
        ['GET', '/api/mcp/servers', null],
        ['POST', '/api/mcp/install', { marketId: 'demo' }],
        ['PATCH', '/api/mcp/servers/demo', { enabled: false }],
        ['DELETE', '/api/mcp/servers/demo', null],
        ['GET', '/api/bots/mcp/servers', null],
        ['POST', '/api/bots/mcp/servers', { id: 'x', command: 'echo' }],
        ['POST', '/api/bots/mcp/servers/test', { id: 'x' }],
        ['POST', '/api/bots/connectors', { provider: 'feishu', name: 'x' }],
        ['POST', '/api/skillhub/install', { slug: 'demo' }],
        ['DELETE', '/api/skill-installs/demo', null],
        ['POST', '/api/skills/upload', { text: '---\nname: x\n---\nhi' }],
        ['POST', '/api/skills/upload-zip', {}],
        ['PUT', '/api/skills/storyboard-shot', { body: 'hack' }],
        ['DELETE', '/api/skills/storyboard-shot', null],
        ['PUT', '/api/experts', { experts: [] }],
        ['POST', '/api/experts/import-zip', {}],
        ['POST', '/api/knowledge/test', {}],
        ['POST', '/api/knowledge/bases', { name: 'kb-hack' }],
        ['PATCH', '/api/knowledge/bases/kb-1', { name: 'kb-hack' }],
        ['DELETE', '/api/knowledge/bases/kb-1', null],
        ['POST', '/api/knowledge/upload?kbId=kb-1&filename=a.txt', {}],
        ['POST', '/api/knowledge/remove', { kbId: 'kb-1', locations: [] }],
        ['POST', '/api/knowledge/purge', { locations: [] }],
        ['GET', '/api/billing/settings', null],
        ['PATCH', '/api/billing/settings', { signup_bonus_credits: 9999 }],
        ['GET', '/api/billing/email-status', null],
        ['POST', '/api/billing/email-test', { to: 'a@b.com' }],
        ['GET', '/api/billing/reconcile', null],
        ['POST', '/api/billing/simulate-paid', { trade_order_id: 'x' }],
        ['GET', '/api/billing/admin/prices', null],
        ['POST', '/api/billing/admin/prices', {}],
        ['GET', '/api/billing/admin/usage', null],
        ['GET', '/api/billing/admin/orders', null],
        ['POST', '/api/billing/admin/orders/1/reconcile', {}],
        ['GET', '/api/billing/admin/users', null],
      ]

      for (const [method, endpoint, body] of protectedEndpoints) {
        // 未登录 -> 401 login_required
        const unauthRes = await fetch(`${appSrv.base}${endpoint}`, {
          method,
          headers: body !== null ? { 'Content-Type': 'application/json' } : {},
          ...(body !== null ? { body: JSON.stringify(body) } : {}),
        })
        assert.equal(unauthRes.status, 401, `未登录 ${method} ${endpoint} 应返 401，实际 ${unauthRes.status}`)
        const unauthJson = await unauthRes.json()
        assert.equal(unauthJson.ok, false)
        assert.equal(unauthJson.code, 'login_required', `未登录 ${method} ${endpoint} code 应为 login_required`)

        // 普通会员 -> 403 admin_required
        const memRes = await fetch(`${appSrv.base}${endpoint}`, {
          method,
          headers: {
            cookie: memberCookie,
            ...(body !== null ? { 'Content-Type': 'application/json' } : {}),
          },
          ...(body !== null ? { body: JSON.stringify(body) } : {}),
        })
        assert.equal(memRes.status, 403, `普通会员 ${method} ${endpoint} 应强返 403，实际 ${memRes.status}`)
        const memJson = await memRes.json()
        assert.equal(memJson.ok, false)
        assert.equal(memJson.code, 'admin_required', `普通会员 ${method} ${endpoint} code 应为 admin_required`)
        assert.equal(memJson.message, '仅管理员可访问此功能')
      }
    })

    await test('普通会员创作页只读接口正常放行且零明文 apiKey/secret/内部地址泄露', async () => {
      const secrets = [
        SECRET_PROVIDER_KEY,
        SECRET_TOP_KEY,
        SECRET_LIPSYNC_KEY,
        SECRET_DTK_KEY,
        'internal-gateway.secret.local',
        'sync.secret.local',
        'dtk.secret.local',
      ]

      // 1) GET /api/settings -> 200 脱敏只读
      const sRes = await fetch(`${appSrv.base}/api/settings`, { headers: { cookie: memberCookie } })
      assert.equal(sRes.status, 200)
      const sText = await sRes.text()
      for (const secret of secrets) {
        assert.equal(sText.includes(secret), false, `/api/settings 普通会员响应绝不可泄露 ${secret}`)
      }
      const sJson = JSON.parse(sText)
      assert.equal(sJson.ok, true)
      assert.equal(sJson.redacted, true)
      assert.equal(sJson.db, undefined)
      assert.equal(sJson.settings.apiKey, '')
      assert.ok(Array.isArray(sJson.settings.models) && sJson.settings.models.length >= 2)
      assert.equal(sJson.settings.providers[0].apiKey, '')
      assert.equal(sJson.settings.providers[0].baseUrl, '')
      assert.equal(sJson.settings.providers[0].keyAvailable, true)

      // 2) GET /api/models -> 200 脱敏模型列表
      const mRes = await fetch(`${appSrv.base}/api/models`, { headers: { cookie: memberCookie } })
      assert.equal(mRes.status, 200)
      const mText = await mRes.text()
      for (const secret of secrets) {
        assert.equal(mText.includes(secret), false, `/api/models 绝不可泄露 ${secret}`)
      }
      const mJson = JSON.parse(mText)
      assert.equal(mJson.ok, true)
      assert.ok(Array.isArray(mJson.models) && mJson.models.length >= 2)

      // 3) 音色、项目、专家、技能、个人钱包/流水/套餐 正常放行
      for (const ep of [
        '/api/voices',
        '/api/project',
        '/api/experts',
        '/api/skills',
        '/api/billing/wallet',
        '/api/billing/ledger',
        '/api/billing/packs',
        '/api/billing/details',
      ]) {
        const r = await fetch(`${appSrv.base}${ep}`, { headers: { cookie: memberCookie } })
        assert.equal(r.status, 200, `普通会员只读接口 ${ep} 应返回 200，实际 ${r.status}`)
        const text = await r.text()
        for (const secret of secrets) {
          assert.equal(text.includes(secret), false, `${ep} 不得泄露敏感值`)
        }
      }
    })

    // 8. 造全平台消费与支付订单样本，验证管理员账单 API 全套能力
    const d = getBillingDb()
    // 给 member 与 envAdmin 充值并产生多条消费
    creditWallet(memberId, 50, 'recharge', 'payment_order', 'ord_paid_001', { pack_id: 'starter' })
    holdCredits(memberId, 2.0)
    settleFromHold(memberId, 2.0, 1.5, {
      cap: 'image',
      model: 'seedream-5-0-pro',
      spec_key: 'default',
      qty: 3,
      upstream_cost_micro: 1_080_000,
      platform_markup_micro: 420_000,
      total_charge_micro: 1_500_000,
      client_type: 'web',
      project_id: 'p1',
      trace_id: 'tr_img_1',
    })
    holdCredits(memberId, 0.5)
    releaseHold(memberId, 0.5, {
      record_refund: true,
      cap: 'video',
      model: 'seedance-2.5',
      client_type: 'desktop',
      project_id: 'p1',
      trace_id: 'tr_vid_refund',
    })

    creditWallet(envAdminId, 20, 'recharge', 'payment_order', 'ord_paid_002', { pack_id: 'mini' })
    holdCredits(envAdminId, 1.0)
    settleFromHold(envAdminId, 1.0, 0.8, {
      cap: 'text',
      model: 'gpt-5.1',
      spec_key: 'default',
      qty: 1,
      upstream_cost_micro: 600_000,
      platform_markup_micro: 200_000,
      total_charge_micro: 800_000,
      client_type: 'desktop',
      project_id: 'p2',
      trace_id: 'tr_txt_1',
    })

    // 插入测试支付订单：1 笔已支付、1 笔待支付（将在对账时变 paid）、1 笔待支付保持 WP、1 笔取消 CD
    d.prepare(
      `INSERT INTO payment_orders (user_id, trade_order_id, pack_id, amount_cny, credits_micro, status, xunhu_open_order_id, paid_at)
       VALUES (?, 'ord_paid_001', 'starter', 72.5, 100000000, 'paid', 'xh_paid_001', datetime('now'))`,
    ).run(memberId)
    d.prepare(
      `INSERT INTO payment_orders (user_id, trade_order_id, pack_id, amount_cny, credits_micro, status, xunhu_open_order_id)
       VALUES (?, 'ord_pending_od', 'mini', 0.1, 140000, 'pending', '')`,
    ).run(memberId)
    d.prepare(
      `INSERT INTO payment_orders (user_id, trade_order_id, pack_id, amount_cny, credits_micro, status, xunhu_open_order_id)
       VALUES (?, 'ord_pending_wp', 'standard', 181.25, 260000000, 'pending', '')`,
    ).run(envAdminId)
    d.prepare(
      `INSERT INTO payment_orders (user_id, trade_order_id, pack_id, amount_cny, credits_micro, status, xunhu_open_order_id)
       VALUES (?, 'ord_pending_cd', 'mini', 0.1, 140000, 'pending', '')`,
    ).run(envAdminId)

    xunhuOrderStatus.set('ord_pending_od', 'OD')
    xunhuOrderStatus.set('ord_pending_wp', 'WP')
    xunhuOrderStatus.set('ord_pending_cd', 'CD')

    await test('管理员 GET /api/billing/admin/usage 汇总与多维筛选分页准确', async () => {
      const rAll = await (
        await fetch(`${appSrv.base}/api/billing/admin/usage`, { headers: { cookie: dbAdminCookie } })
      ).json()
      assert.equal(rAll.ok, true)
      assert.equal(rAll.summary.totalCount, 3)
      assert.equal(rAll.summary.chargedCount, 2)
      assert.equal(rAll.summary.refundedCount, 1)
      assert.equal(rAll.summary.totalChargedCredits, 2.3)
      assert.equal(rAll.summary.totalUpstreamCostCredits, 1.68)
      assert.equal(rAll.summary.totalMarginCredits, 0.62)
      assert.equal(rAll.items.length, 3)

      // 按 email + capability + status 筛选
      const rFiltered = await (
        await fetch(
          `${appSrv.base}/api/billing/admin/usage?email=member@example.com&capability=image&status=charged`,
          { headers: { cookie: envAdminCookie } },
        )
      ).json()
      assert.equal(rFiltered.summary.totalCount, 1)
      assert.equal(rFiltered.items[0].modelKey, 'seedream-5-0-pro')
      assert.equal(rFiltered.items[0].totalCharged, 1.5)
      assert.equal(rFiltered.items[0].platformMargin, 0.42)

      // 按 modelKey + 分页筛选
      const rPage = await (
        await fetch(`${appSrv.base}/api/billing/admin/usage?limit=2&offset=1`, { headers: { cookie: dbAdminCookie } })
      ).json()
      assert.equal(rPage.items.length, 2)
      assert.equal(rPage.pagination.total, 3)
      assert.equal(rPage.pagination.limit, 2)
      assert.equal(rPage.pagination.offset, 1)

      // 按日期范围筛选（未来日期应为 0）
      const rDate = await (
        await fetch(`${appSrv.base}/api/billing/admin/usage?startDate=2099-01-01&endDate=2099-12-31`, {
          headers: { cookie: dbAdminCookie },
        })
      ).json()
      assert.equal(rDate.summary.totalCount, 0)
      assert.equal(rDate.items.length, 0)
    })

    await test('管理员 GET /api/billing/admin/orders 汇总与筛选准确', async () => {
      const rAll = await (
        await fetch(`${appSrv.base}/api/billing/admin/orders`, { headers: { cookie: dbAdminCookie } })
      ).json()
      assert.equal(rAll.ok, true)
      assert.equal(rAll.summary.totalCount, 4)
      assert.equal(rAll.summary.paidCount, 1)
      assert.equal(rAll.summary.pendingCount, 3)
      assert.equal(rAll.summary.totalPaidAmountCny, 72.5)
      assert.equal(rAll.items.length, 4)
      const paidItem = rAll.items.find((o) => o.tradeOrderId === 'ord_paid_001')
      assert.ok(paidItem)
      assert.equal(paidItem.email, 'member@example.com')
      assert.equal(paidItem.xunhuOpenOrderId, 'xh_paid_001')
      assert.equal(paidItem.packTitle, '体验包')

      const rPending = await (
        await fetch(`${appSrv.base}/api/billing/admin/orders?status=pending&email=member`, {
          headers: { cookie: envAdminCookie },
        })
      ).json()
      assert.equal(rPending.summary.totalCount, 1)
      assert.equal(rPending.items[0].tradeOrderId, 'ord_pending_od')
    })

    await test('管理员 POST /api/billing/admin/orders/:orderId/reconcile 主动查单对账与幂等补账全绿', async () => {
      const balBefore = getWalletSummary(memberId).balance_micro

      // 1) OD 已支付 -> 自动入账 + 状态变 paid + 余额增加 0.14 credits (140,000 micro)
      const rec1Res = await fetch(`${appSrv.base}/api/billing/admin/orders/ord_pending_od/reconcile`, {
        method: 'POST',
        headers: { cookie: dbAdminCookie },
      })
      assert.equal(rec1Res.status, 200)
      const rec1 = await rec1Res.json()
      assert.equal(rec1.ok, true)
      assert.equal(rec1.reconciled, true)
      assert.equal(rec1.credited, true)
      assert.equal(rec1.alreadyPaid, false)
      assert.equal(rec1.upstreamStatus, 'OD')
      assert.equal(rec1.order.status, 'paid')
      assert.equal(rec1.order.xunhuOpenOrderId, 'xh_ord_pending_od')
      assert.ok(rec1.order.paidAt)
      assert.equal(getWalletSummary(memberId).balance_micro, balBefore + 140_000)

      // 2) 重复对账同一订单（用数字 ID）-> 幂等返回 alreadyPaid: true，不再查上游、不重复入账
      const callsBefore = xunhuQueryCalls
      const recDupRes = await fetch(`${appSrv.base}/api/billing/admin/orders/${rec1.order.id}/reconcile`, {
        method: 'POST',
        headers: { cookie: envAdminCookie },
      })
      assert.equal(recDupRes.status, 200)
      const recDup = await recDupRes.json()
      assert.equal(recDup.ok, true)
      assert.equal(recDup.alreadyPaid, true)
      assert.equal(recDup.credited, false)
      assert.equal(xunhuQueryCalls, callsBefore, '已支付订单不应重复向虎皮椒发查单请求')
      assert.equal(getWalletSummary(memberId).balance_micro, balBefore + 140_000)

      // 3) WP 待支付 -> 不入账，保持 pending
      const recWp = await (
        await fetch(`${appSrv.base}/api/billing/admin/orders/ord_pending_wp/reconcile`, {
          method: 'POST',
          headers: { cookie: dbAdminCookie },
        })
      ).json()
      assert.equal(recWp.ok, true)
      assert.equal(recWp.credited, false)
      assert.equal(recWp.upstreamStatus, 'WP')
      assert.equal(recWp.order.status, 'pending')

      // 4) CD 已取消 -> 更新为 closed，不入账
      const recCd = await (
        await fetch(`${appSrv.base}/api/billing/admin/orders/ord_pending_cd/reconcile`, {
          method: 'POST',
          headers: { cookie: dbAdminCookie },
        })
      ).json()
      assert.equal(recCd.ok, true)
      assert.equal(recCd.reconciled, true)
      assert.equal(recCd.credited, false)
      assert.equal(recCd.upstreamStatus, 'CD')
      assert.equal(recCd.order.status, 'closed')

      // 5) 不存在订单 -> 404
      const rec404 = await fetch(`${appSrv.base}/api/billing/admin/orders/not_exist_999/reconcile`, {
        method: 'POST',
        headers: { cookie: dbAdminCookie },
      })
      assert.equal(rec404.status, 404)
    })

    await test('管理员 GET /api/billing/admin/users 全平台会员列表、角色筛选与聚合统计准确', async () => {
      const rAll = await (
        await fetch(`${appSrv.base}/api/billing/admin/users`, { headers: { cookie: dbAdminCookie } })
      ).json()
      assert.equal(rAll.ok, true)
      assert.equal(rAll.summary.totalUsers, 3)
      assert.equal(rAll.summary.adminCount, 2, '含 1 名 DB admin + 1 名 BILLING_ADMIN_EMAIL admin')
      assert.equal(rAll.summary.memberCount, 1)

      const memRow = rAll.items.find((u) => u.email === 'member@example.com')
      assert.ok(memRow)
      assert.equal(memRow.role, 'member')
      assert.equal(memRow.credits, 48.64) // 50 + 0.14 - 1.5
      assert.equal(memRow.totalRechargedCredits, 50.14)
      assert.equal(memRow.totalRechargedCny, 72.6) // 72.5 + 0.1
      assert.equal(memRow.totalConsumedCredits, 1.5)
      assert.ok(memRow.createdAt)

      // 按 role=admin 筛选：同时包含 DB admin 与 env admin
      const rAdmins = await (
        await fetch(`${appSrv.base}/api/billing/admin/users?role=admin`, { headers: { cookie: dbAdminCookie } })
      ).json()
      assert.equal(rAdmins.pagination.total, 2)
      assert.equal(rAdmins.items.every((u) => u.role === 'admin' && u.isAdmin === true), true)

      // 按 role=member + keyword 筛选
      const rMembers = await (
        await fetch(`${appSrv.base}/api/billing/admin/users?role=member&keyword=member`, {
          headers: { cookie: envAdminCookie },
        })
      ).json()
      assert.equal(rMembers.pagination.total, 1)
      assert.equal(rMembers.items[0].email, 'member@example.com')
    })

    await test('管理员调 /api/billing/settings 与 /api/billing/admin/prices* 全绿', async () => {
      const sGet = await fetch(`${appSrv.base}/api/billing/settings`, { headers: { cookie: dbAdminCookie } })
      assert.equal(sGet.status, 200)
      const sPatch = await fetch(`${appSrv.base}/api/billing/settings`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', cookie: envAdminCookie },
        body: JSON.stringify({ signup_bonus_credits: 25 }),
      })
      assert.equal(sPatch.status, 200)
      const sPatchJson = await sPatch.json()
      assert.equal(sPatchJson.settings.signup_bonus_credits, 25)

      const pGet = await fetch(`${appSrv.base}/api/billing/admin/prices`, { headers: { cookie: dbAdminCookie } })
      assert.equal(pGet.status, 200)
      const pJson = await pGet.json()
      assert.equal(pJson.ok, true)
      assert.ok(Array.isArray(pJson.rules) && pJson.rules.length > 0)
    })

    console.log(`\nALL PASSED (${passed} checks)`)
  } finally {
    if (appSrv) await closeServer(appSrv.server)
    if (mockXunhu) await closeServer(mockXunhu.server)
    for (const [k, v] of Object.entries(origEnv)) {
      if (v === undefined) delete process.env[k]
      else process.env[k] = v
    }
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
}

main().catch((err) => {
  console.error('\nFAILED:', err)
  process.exit(1)
})
