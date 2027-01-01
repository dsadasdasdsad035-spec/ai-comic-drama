import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-admin-sync-balance-'))
process.env.SB_STATE_ROOT = tmpRoot
process.env.SB_IGNORE_DOTENV = '1'
process.env.BILLING_ADMIN_EMAIL = 'admin@example.com'

const SECRET_KEY = 'sk-test-secret-apimart-key-never-leak-999'

// 起一个本地 mock 上游服务模拟 APIMart /v1/user/balance
let lastAuthHeader = ''
let mockBalancePayload = {
  success: true,
  remain_balance: 42.5,
  remain_credits: 425,
  used_balance: 7.5,
  used_credits: 75,
}

const mockUpstream = http.createServer((req, res) => {
  if (req.url === '/v1/user/balance' && req.method === 'GET') {
    lastAuthHeader = String(req.headers.authorization || '')
    res.statusCode = 200
    res.setHeader('Content-Type', 'application/json')
    res.end(JSON.stringify(mockBalancePayload))
    return
  }
  res.statusCode = 404
  res.end('not found')
})

await new Promise((resolve) => mockUpstream.listen(0, '127.0.0.1', resolve))
const upstreamPort = mockUpstream.address().port
process.env.APIB_BASE_URL = `http://127.0.0.1:${upstreamPort}/v1`
process.env.APIMART_API_KEY = SECRET_KEY

const { openBillingDb, getBillingDb } = await import('./server/billing/db.mjs')
const { registerUser, loginUser } = await import('./server/billing/auth.mjs')
const { creditWallet, getWalletSummary, listLedger } = await import('./server/billing/wallet.mjs')
const { handleBillingAdminHttp } = await import('./server/billing/admin-routes.mjs')
const { parseApimartBalancePayload } = await import('./server/billing/channel-balance-sync.mjs')

function createMockRes() {
  let body = ''
  return {
    statusCode: 200,
    headers: {},
    setHeader(k, v) {
      this.headers[k.toLowerCase()] = v
    },
    end(chunk = '') {
      body += String(chunk)
    },
    json() {
      return JSON.parse(body || '{}')
    },
    raw() {
      return body
    },
  }
}

async function callAdminSync(token = '') {
  const req = {
    method: 'POST',
    url: '/api/billing/admin/sync-channel-balance',
    headers: token ? { authorization: `Bearer ${token}` } : {},
  }
  const res = createMockRes()
  const handled = await handleBillingAdminHttp(
    req,
    res,
    '/api/billing/admin/sync-channel-balance',
    async () => ({}),
  )
  assert.equal(handled, true, '路由必须被 handleBillingAdminHttp 接管')
  return res
}

try {
  openBillingDb(tmpRoot)
  const db = getBillingDb()

  // 1. 纯函数解析校验
  const parsed = parseApimartBalancePayload(mockBalancePayload)
  assert.equal(parsed.channel_balance_usd, 42.5)
  assert.equal(parsed.target_credits, 425)

  // 2. 创建普通用户与管理员账号并激活邮箱
  const member = registerUser('member@example.com', 'MemberPass123!')
  const admin = registerUser('admin@example.com', 'AdminPass123!')
  db.prepare("UPDATE users SET email_verified_at = datetime('now') WHERE id IN (?, ?)").run(
    member.userId,
    admin.userId,
  )
  db.prepare("UPDATE users SET role = 'admin' WHERE id = ?").run(admin.userId)

  creditWallet(member.userId, 15, 'gift', 'test', 'init_member', { reason: '测试初始积分' })
  creditWallet(admin.userId, 20, 'gift', 'test', 'init_admin', { reason: '测试初始积分' })

  const memberLogin = loginUser('member@example.com', 'MemberPass123!')
  const adminLogin = loginUser('admin@example.com', 'AdminPass123!')

  // 3. 未登录调用 -> 401
  const res401 = await callAdminSync('')
  assert.equal(res401.statusCode, 401, '未登录必须返回 401')
  assert.equal(res401.json().code, 'login_required')

  // 4. 普通用户调用 -> 403
  const res403 = await callAdminSync(memberLogin.token)
  assert.equal(res403.statusCode, 403, '普通用户必须返回 403')
  assert.equal(res403.json().code, 'admin_required')

  // 5. 管理员调用 -> 200 且余额对齐、流水落库、不泄露 Key
  const res200 = await callAdminSync(adminLogin.token)
  assert.equal(res200.statusCode, 200, `管理员应返回 200，实际 ${res200.statusCode}: ${res200.raw()}`)
  assert.equal(lastAuthHeader, `Bearer ${SECRET_KEY}`, '上游请求应携带 APIMart Bearer 凭据')
  assert.equal(res200.raw().includes(SECRET_KEY), false, '响应绝不能泄露任何上游 API Key')

  const data = res200.json()
  assert.equal(data.ok, true)
  assert.equal(data.channel, 'apimart')
  assert.equal(data.channel_balance_usd, 42.5)
  assert.equal(data.previous_credits, 20)
  assert.equal(data.synced_credits, 425)
  assert.equal(data.delta_credits, 405)
  assert.equal(data.wallet.available_credits, 425)

  // 验证数据库钱包与流水
  const adminWallet = getWalletSummary(admin.userId)
  assert.equal(adminWallet.available_credits, 425)
  const memberWallet = getWalletSummary(member.userId)
  assert.equal(memberWallet.available_credits, 15, '普通用户余额绝不能受影响')

  const entries = listLedger(admin.userId, 5, 0)
  assert.equal(entries[0].type, 'admin_channel_sync')
  assert.equal(entries[0].ref_type, 'channel_balance_sync')
  assert.equal(entries[0].amount_micro, 405_000_000)

  // 6. 再次同步更低的渠道余额（验证向下对齐也正常）
  mockBalancePayload = { success: true, data: { remain_balance: 12.34 } }
  const res200Down = await callAdminSync(adminLogin.token)
  assert.equal(res200Down.statusCode, 200)
  assert.equal(res200Down.json().synced_credits, 123.4)
  assert.equal(getWalletSummary(admin.userId).available_credits, 123.4)

  console.log('✅ verify-admin-channel-balance-sync: all assertions passed')
} finally {
  mockUpstream.close()
  fs.rmSync(tmpRoot, { recursive: true, force: true })
}
