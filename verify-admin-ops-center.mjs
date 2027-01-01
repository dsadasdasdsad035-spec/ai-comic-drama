/**
 * 验证脚本：管理员专属「运营与对账中心」
 *
 * 覆盖：
 * 1. 401 / 403 / 200 权限隔离（未登录 401，普通会员 403，管理员 200）
 * 2. 零 API Key 泄露检查
 * 3. overview / reconcile / users 汇总数据与异常高亮标记
 * 4. UTF-8 BOM CSV 对账单导出
 * 5. src/billing/adminOps.css 零硬编码色值检查
 */
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'

// 使用隔离的临时状态目录，避免污染本地真实计费库
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-admin-ops-test-'))
process.env.SB_STATE_ROOT = tmpDir
const FAKE_SECRET_KEY = 'sk-test-secret-do-not-leak-987654321'
process.env.APIMART_API_KEY = FAKE_SECRET_KEY

const { openBillingDb, getBillingDb } = await import('./server/billing/db.mjs')
const { handleBillingHttp } = await import('./server/billing/http.mjs')

openBillingDb(tmpDir)
const db = getBillingDb()

function createSession(userId, rawToken) {
  const hash = crypto.createHash('sha256').update(rawToken).digest('hex')
  const expiresAt = new Date(Date.now() + 86_400_000).toISOString().slice(0, 19).replace('T', ' ')
  db.prepare('INSERT INTO user_sessions (user_id, token_hash, expires_at) VALUES (?, ?, ?)').run(
    userId,
    hash,
    expiresAt,
  )
}

// 构造测试用户：1 个 admin + 1 个 member
const adminRes = db
  .prepare("INSERT INTO users (email, password_hash, role, email_verified_at) VALUES (?, ?, 'admin', datetime('now'))")
  .run('admin@ops.test', 'hash')
const adminId = Number(adminRes.lastInsertRowid)
const memberRes = db
  .prepare("INSERT INTO users (email, password_hash, role, email_verified_at) VALUES (?, ?, 'member', datetime('now'))")
  .run('member@ops.test', 'hash')
const memberId = Number(memberRes.lastInsertRowid)

const adminToken = 'tok-admin-ops-verify'
const memberToken = 'tok-member-ops-verify'
createSession(adminId, adminToken)
createSession(memberId, memberToken)

// 构造测试钱包、充值单、消耗与流水（含大额单与冲正单）
db.prepare('INSERT INTO wallets (user_id, balance_micro, hold_micro) VALUES (?, ?, 0)').run(adminId, 100_000_000)
db.prepare('INSERT INTO wallets (user_id, balance_micro, hold_micro) VALUES (?, ?, 0)').run(memberId, 50_000_000)

db.prepare(
  "INSERT INTO payment_orders (user_id, trade_order_id, pack_id, amount_cny, credits_micro, status, paid_at) VALUES (?, ?, ?, ?, ?, 'paid', datetime('now'))",
).run(memberId, 'ORD-OPS-001', 'starter', 70, 100_000_000)

db.prepare(
  "INSERT INTO usage_events (user_id, cap, model, spec_key, qty, total_micro, meta_json) VALUES (?, 'video', 'seedance-2.5', '720p', 5, 60_000_000, ?)",
).run(memberId, JSON.stringify({ upstream_cost_micro: 30_000_000 }))

db.prepare(
  "INSERT INTO usage_events (user_id, cap, model, spec_key, qty, total_micro, meta_json) VALUES (?, 'image', 'flux-pro', 'default', 1, 5_000_000, ?)",
).run(memberId, JSON.stringify({ upstream_cost_micro: 2_000_000 }))

db.prepare(
  "INSERT INTO ledger_entries (user_id, type, amount_micro, balance_after_micro, ref_type, ref_id, meta_json) VALUES (?, 'recharge', 100_000_000, 100_000_000, 'order', 'ORD-OPS-001', '{}')",
).run(memberId)
db.prepare(
  "INSERT INTO ledger_entries (user_id, type, amount_micro, balance_after_micro, ref_type, ref_id, meta_json) VALUES (?, 'usage', -60_000_000, 40_000_000, 'usage', 'U-LARGE', ?)",
).run(memberId, JSON.stringify({ model: 'seedance-2.5', upstream_cost_micro: 30_000_000 }))
db.prepare(
  "INSERT INTO ledger_entries (user_id, type, amount_micro, balance_after_micro, ref_type, ref_id, meta_json) VALUES (?, 'refund', 10_000_000, 50_000_000, 'usage', 'U-REFUND', ?)",
).run(memberId, JSON.stringify({ model: 'seedance-2.5', reason: '任务失败自动冲正' }))
db.prepare(
  "INSERT INTO ledger_entries (user_id, type, amount_micro, balance_after_micro, ref_type, ref_id, meta_json) VALUES (?, 'admin_adjust', 100_000_000, 100_000_000, 'admin', 'ADJ-1', ?)",
).run(adminId, JSON.stringify({ reason: '初始测试调账' }))

function readJson(req) {
  return new Promise((resolve, reject) => {
    const chunks = []
    req.on('data', (c) => chunks.push(c))
    req.on('end', () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'))
      } catch (e) {
        reject(e)
      }
    })
    req.on('error', reject)
  })
}

const server = http.createServer(async (req, res) => {
  const handled = await handleBillingHttp(req, res, req.url || '/', readJson, tmpDir)
  if (!handled) {
    res.statusCode = 404
    res.end('Not Found')
  }
})

await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
const port = server.address().port
const base = `http://127.0.0.1:${port}`

async function reqRaw(pathname, token = null, opts = {}) {
  const headers = { ...(opts.headers || {}) }
  if (token) headers.Authorization = `Bearer ${token}`
  const r = await fetch(`${base}${pathname}`, { ...opts, headers })
  const buf = Buffer.from(await r.arrayBuffer())
  const text = buf.toString('utf8')
  return { status: r.status, headers: r.headers, buf, text }
}

try {
  const endpoints = [
    '/api/admin/ops/overview?range=7d',
    '/api/admin/ops/reconcile',
    '/api/admin/ops/ledger.csv',
    '/api/admin/ops/users?range=7d',
  ]

  // 1. 权限隔离：未登录 401，普通会员 403
  for (const ep of endpoints) {
    const r401 = await reqRaw(ep)
    assert.equal(r401.status, 401, `${ep} 未登录应返回 401，实际 ${r401.status}`)
    const r403 = await reqRaw(ep, memberToken)
    assert.equal(r403.status, 403, `${ep} 普通会员应返回 403，实际 ${r403.status}`)
  }

  // 2. 管理员 200 + 零密钥泄露 + 数据结构校验
  const ovRes = await reqRaw('/api/admin/ops/overview?range=7d', adminToken)
  assert.equal(ovRes.status, 200, 'overview 管理员应返回 200')
  assert.ok(!ovRes.text.includes(FAKE_SECRET_KEY) && !ovRes.text.includes('sk-test-'), 'overview 不得泄露 API Key')
  const ov = JSON.parse(ovRes.text)
  assert.equal(ov.ok, true)
  assert.equal(ov.kpis.recharge_revenue_cny, 70)
  assert.equal(ov.kpis.usage_credits, 65)
  assert.equal(ov.daily_trend.length, 7)
  assert.equal(ov.capability_breakdown.length, 5)
  assert.equal(ov.daily_users.length, 7)
  assert.ok(ov.top_models.length >= 2 && ov.top_models[0].model === 'seedance-2.5')

  const recRes = await reqRaw('/api/admin/ops/reconcile', adminToken)
  assert.equal(recRes.status, 200, 'reconcile 管理员应返回 200')
  assert.ok(!recRes.text.includes(FAKE_SECRET_KEY), 'reconcile 不得泄露 API Key')
  const rec = JSON.parse(recRes.text)
  assert.equal(rec.reconciliation.status, 'balanced', '三方对账应平衡')
  assert.equal(rec.reconciliation.total_liability_credits, 150)
  assert.ok(rec.ledger.items.some((i) => i.is_large), '应标记大额单')
  assert.ok(rec.ledger.items.some((i) => i.is_refund), '应标记冲正单')

  // 3. UTF-8 BOM CSV 导出（校验原始字节 0xEF 0xBB 0xBF）
  const csvRes = await reqRaw('/api/admin/ops/ledger.csv', adminToken)
  assert.equal(csvRes.status, 200, 'ledger.csv 管理员应返回 200')
  assert.deepEqual(
    [csvRes.buf[0], csvRes.buf[1], csvRes.buf[2]],
    [0xef, 0xbb, 0xbf],
    'CSV 必须以 UTF-8 BOM (EF BB BF) 开头',
  )
  assert.ok(csvRes.text.includes('流水ID,时间,用户邮箱'), 'CSV 应包含标准中文表头')
  assert.ok(csvRes.text.includes('member@ops.test'), 'CSV 应包含测试用户流水')
  assert.ok(!csvRes.text.includes(FAKE_SECRET_KEY), 'CSV 不得泄露 API Key')

  // 4. 用户增长与 Top 大客户榜
  const usrRes = await reqRaw('/api/admin/ops/users?range=7d', adminToken)
  assert.equal(usrRes.status, 200, 'users 管理员应返回 200')
  const usr = JSON.parse(usrRes.text)
  assert.equal(usr.growth.total_users, 2)
  assert.equal(usr.growth.active_creators, 1)
  assert.equal(usr.growth.paying_users, 1)
  assert.equal(usr.growth.arppu_cny, 70)
  assert.equal(usr.top_users[0].email, 'member@ops.test')

  // 5. 预警阈值与邮箱告警配置（401/403 权限隔离、持久化、触发与冷却防重复）
  const alert401 = await reqRaw('/api/admin/ops/alert-config')
  assert.equal(alert401.status, 401)
  const alert403 = await reqRaw('/api/admin/ops/alert-config', memberToken)
  assert.equal(alert403.status, 403)
  const test403 = await reqRaw('/api/admin/ops/alert-test', memberToken, { method: 'POST' })
  assert.equal(test403.status, 403)

  const putRes = await reqRaw('/api/admin/ops/alert-threshold', adminToken, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ alert_threshold_usd: 350 }),
  })
  assert.equal(putRes.status, 200)
  assert.equal(JSON.parse(putRes.text).alert_threshold_usd, 350)

  const saveCfgRes = await reqRaw('/api/admin/ops/alert-config', adminToken, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      enabled: true,
      threshold_usd: 100,
      alert_email: 'boss@ops.test',
      cooldown_hours: 12,
    }),
  })
  assert.equal(saveCfgRes.status, 200)
  const savedCfg = JSON.parse(saveCfgRes.text).config
  assert.equal(savedCfg.enabled, true)
  assert.equal(savedCfg.threshold_usd, 100)
  assert.equal(savedCfg.alert_email, 'boss@ops.test')

  const getCfgRes = await reqRaw('/api/admin/ops/alert-config', adminToken)
  assert.equal(getCfgRes.status, 200)
  assert.equal(JSON.parse(getCfgRes.text).config.alert_email, 'boss@ops.test')

  const testMailRes = await reqRaw('/api/admin/ops/alert-test', adminToken, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ alert_email: 'boss@ops.test' }),
  })
  assert.equal(testMailRes.status, 200)
  assert.equal(JSON.parse(testMailRes.text).to, 'boss@ops.test')

  // 验证低于阈值触发 + 12h 冷却期内不重复触发
  const { evaluateChannelBalanceAlert } = await import('./server/billing/admin-ops-routes.mjs')
  const sentMails = []
  const fakeSend = async (mail) => {
    sentMails.push(mail)
    return { ok: true, driver: 'console' }
  }
  const t0 = Date.now()
  const trig1 = await evaluateChannelBalanceAlert(
    { channel_name: 'APIMart 主渠道', balance_usd: 12.5, balance_cny: 87.5, today_cost_usd: 3.2, today_cost_cny: 22.4 },
    { nowMs: t0, sendEmailImpl: fakeSend },
  )
  assert.equal(trig1.triggered, true)
  assert.equal(sentMails.length, 1)
  assert.ok(sentMails[0].subject.includes('蓝豆芽告警'))
  assert.ok(!sentMails[0].text.includes(FAKE_SECRET_KEY), '告警邮件不得泄露 API Key')

  const trig2 = await evaluateChannelBalanceAlert(
    { channel_name: 'APIMart 主渠道', balance_usd: 12.5, balance_cny: 87.5, today_cost_usd: 3.2, today_cost_cny: 22.4 },
    { nowMs: t0 + 3600_000, sendEmailImpl: fakeSend },
  )
  assert.equal(trig2.triggered, false)
  assert.equal(trig2.reason, 'cooldown')
  assert.equal(sentMails.length, 1)

  // 6. APIMart 真实余额与 account/usage 账单响应解析断言
  const { parseApimartBalancePayload, parseApimartUsagePayload } = await import(
    './server/billing/channel-balance-sync.mjs'
  )
  const parsedReal = parseApimartBalancePayload({
    remain_balance: 2.972728,
    remain_credits: 29.72728,
    success: true,
    used_balance: 35.027272,
    used_credits: 350.27272,
  })
  assert.equal(parsedReal.currency, 'USD')
  assert.equal(parsedReal.channel_balance_usd, 2.9727)
  assert.equal(parsedReal.channel_balance_cny, 20.81)
  assert.equal(parsedReal.upstream_remain_credits, 29.7273)
  assert.equal(parsedReal.used_balance_usd, 35.0273)

  const parsedCny = parseApimartBalancePayload({
    remain_balance: 70,
    currency: 'CNY',
    success: true,
  })
  assert.equal(parsedCny.currency, 'CNY')
  assert.equal(parsedCny.channel_balance_cny, 70)
  assert.equal(parsedCny.channel_balance_usd, 10)

  const parsedUsage = parseApimartUsagePayload(
    {
      success: true,
      data: {
        scope: 'account',
        tz: 'Asia/Shanghai',
        group_by: 'model,date',
        total: { amount_usd: 7.414076, credits: 74.14076, requests: 95, prompt_tokens: 14635, completion_tokens: 32191 },
        items: [
          { model: 'seedance-1-0-pro-fast', date: '2026-12-26', amount_usd: 2.4, credits: 24, requests: 24 },
          { model: 'kling-v3', date: '2026-12-28', amount_usd: 1.6576, credits: 16.576, requests: 4 },
          { model: 'seedance-1-0-pro-fast', date: '2026-12-28', amount_usd: 0.8, credits: 8, requests: 8 },
        ],
      },
    },
    7,
  )
  assert.equal(parsedUsage.total.amount_usd, 7.4141)
  assert.equal(parsedUsage.total.amount_cny, 51.9)
  assert.equal(parsedUsage.by_date['2026-12-28'].amount_usd, 2.4576)
  assert.equal(parsedUsage.by_model[0].model, 'seedance-1-0-pro-fast')
  assert.equal(parsedUsage.by_model[0].amount_usd, 3.2)

  // 验证降级回退与对账差额字段完整性
  assert.ok(ov.cost_source === 'channel_usage' || ov.cost_source === 'local_estimate')
  assert.ok(ov.usage_reconcile && ov.usage_reconcile.local_usage_credits === 65)
  assert.ok(rec.reconciliation.cost_source === 'channel_usage' || rec.reconciliation.cost_source === 'local_estimate')

  // 7. 零硬编码 CSS 色值检查
  const cssContent = fs.readFileSync(path.resolve('src/billing/adminOps.css'), 'utf8')
  const hardcodedHex = cssContent.match(/#[0-9a-fA-F]{3,8}\b/g) || []
  const hardcodedFunc = cssContent.match(/\b(?:rgb|rgba|hsl|hsla)\s*\(/gi) || []
  assert.equal(hardcodedHex.length, 0, `adminOps.css 存在硬编码十六进制色值: ${hardcodedHex.join(', ')}`)
  assert.equal(hardcodedFunc.length, 0, `adminOps.css 存在硬编码 rgb/hsl 色值: ${hardcodedFunc.join(', ')}`)

  console.log('✅ verify-admin-ops-center 全部断言通过（401/403/200 权限隔离、零密钥泄露、对账汇总、UTF-8 BOM CSV、零硬编码 CSS）')
} finally {
  server.close()
  fs.rmSync(tmpDir, { recursive: true, force: true })
}
