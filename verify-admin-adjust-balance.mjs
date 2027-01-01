import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-admin-adjust-balance-'))
process.env.SB_STATE_ROOT = tmpRoot
process.env.SB_IGNORE_DOTENV = '1'
process.env.BILLING_ADMIN_EMAIL = 'admin@example.com'

const { openBillingDb, getBillingDb } = await import('./server/billing/db.mjs')
const { registerUser, loginUser } = await import('./server/billing/auth.mjs')
const { creditWallet, getWalletSummary, listLedger } = await import('./server/billing/wallet.mjs')
const { handleBillingAdminHttp } = await import('./server/billing/admin-routes.mjs')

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

async function callAdjust(token, payload) {
  const req = {
    method: 'POST',
    url: '/api/billing/admin/adjust-balance',
    headers: token ? { authorization: `Bearer ${token}` } : {},
  }
  const res = createMockRes()
  const handled = await handleBillingAdminHttp(
    req,
    res,
    '/api/billing/admin/adjust-balance',
    async () => payload,
  )
  assert.equal(handled, true, '路由必须被 handleBillingAdminHttp 接管')
  return res
}

try {
  openBillingDb(tmpRoot)
  const db = getBillingDb()

  const member = registerUser('member@example.com', 'MemberPass123!')
  const admin = registerUser('admin@example.com', 'AdminPass123!')
  db.prepare("UPDATE users SET email_verified_at = datetime('now') WHERE id IN (?, ?)").run(
    member.userId,
    admin.userId,
  )
  db.prepare("UPDATE users SET role = 'admin' WHERE id = ?").run(admin.userId)

  creditWallet(member.userId, 10, 'gift', 'test', 'init_member', { reason: '测试初始积分' })
  creditWallet(admin.userId, 20, 'gift', 'test', 'init_admin', { reason: '测试初始积分' })

  const memberLogin = loginUser('member@example.com', 'MemberPass123!')
  const adminLogin = loginUser('admin@example.com', 'AdminPass123!')

  // 1. 未登录 -> 401
  const res401 = await callAdjust('', { direction: 'increase', amount: 10 })
  assert.equal(res401.statusCode, 401)
  assert.equal(res401.json().code, 'login_required')

  // 2. 普通用户 -> 403
  const res403 = await callAdjust(memberLogin.token, { direction: 'increase', amount: 10 })
  assert.equal(res403.statusCode, 403)
  assert.equal(res403.json().code, 'admin_required')

  // 3. 管理员增加积分 -> 200
  const resInc = await callAdjust(adminLogin.token, {
    direction: 'increase',
    amount: 50,
    reason: '测试全链路充入',
  })
  assert.equal(resInc.statusCode, 200, resInc.raw())
  const incData = resInc.json()
  assert.equal(incData.ok, true)
  assert.equal(incData.direction, 'increase')
  assert.equal(incData.delta_credits, 50)
  assert.equal(incData.previous_credits, 20)
  assert.equal(incData.balance_after_credits, 70)
  assert.equal(incData.reason, '测试全链路充入')
  assert.equal(getWalletSummary(admin.userId).available_credits, 70)

  const incEntries = listLedger(admin.userId, 5, 0)
  assert.equal(incEntries[0].type, 'admin_adjust')
  assert.equal(incEntries[0].ref_type, 'admin_manual_adjust')
  assert.equal(incEntries[0].amount_micro, 50_000_000)

  // 4. 管理员减少积分（默认备注）-> 200
  const resDec = await callAdjust(adminLogin.token, {
    direction: 'decrease',
    amount: 30,
  })
  assert.equal(resDec.statusCode, 200, resDec.raw())
  const decData = resDec.json()
  assert.equal(decData.direction, 'decrease')
  assert.equal(decData.delta_credits, -30)
  assert.equal(decData.balance_after_credits, 40)
  assert.equal(decData.reason, '管理员手工调账')
  assert.equal(getWalletSummary(admin.userId).available_credits, 40)

  const decEntries = listLedger(admin.userId, 5, 0)
  assert.equal(decEntries[0].type, 'admin_adjust')
  assert.equal(decEntries[0].amount_micro, -30_000_000)

  // 5. 扣减后余额防负校验 -> 400
  const resNeg = await callAdjust(adminLogin.token, {
    direction: 'decrease',
    amount: 100,
  })
  assert.equal(resNeg.statusCode, 400)
  assert.equal(resNeg.json().code, 'insufficient_balance_for_adjust')
  assert.equal(getWalletSummary(admin.userId).available_credits, 40)

  // 6. 非法金额 -> 400
  const resZero = await callAdjust(adminLogin.token, { direction: 'increase', amount: 0 })
  assert.equal(resZero.statusCode, 400)

  // 7. 指定 userId 调账 -> 200，不影响管理员自身余额
  const resUser = await callAdjust(adminLogin.token, {
    userId: member.userId,
    direction: 'increase',
    amount: 25,
    reason: '补偿测试积分',
  })
  assert.equal(resUser.statusCode, 200)
  assert.equal(getWalletSummary(member.userId).available_credits, 35)
  assert.equal(getWalletSummary(admin.userId).available_credits, 40)

  console.log('✅ verify-admin-adjust-balance: all assertions passed')
} finally {
  fs.rmSync(tmpRoot, { recursive: true, force: true })
}
