/**
 * 自定义金额充值回归：
 * 1) 校验非法金额（0 / -1 / 0.05 / 50001 / 1.234 / NaN 等）均返回 HTTP 400
 * 2) 校验合法自定义金额（0.1 / 70 / 67 / 50000 元，含 customAmountCny / amountCny / amount_cny 别名与省略 packId）按 ¥7=10 Credits 精确换算与落库
 * 3) 校验异步回调 settleOrderPaid 与 GET /api/billing/order 主动查单对账对 pack_id = 'custom' 完全兼容
 * 4) 确认不影响原有固定套餐下单
 */
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { Readable } from 'node:stream'
import { openBillingDbFile, getBillingDb } from './server/billing/db.mjs'
import { registerUser, loginUser, createVerifyToken, verifyEmail } from './server/billing/auth.mjs'
import { getBillingSettings } from './server/billing/settings.mjs'
import { getWalletSummary } from './server/billing/wallet.mjs'
import { makeSign, verifyNotify } from './server/billing/xunhupay.mjs'
import { handleBillingHttp } from './server/billing/http.mjs'

let bad = 0
const check = (name, cond, extra = '') => {
  console.log(`${cond ? '✅' : '❌'} ${name}${cond ? '' : ' ' + extra}`)
  if (!cond) bad++
}

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-bill-custom-recharge-'))
const dbFile = path.join(root, 'billing.sqlite')
process.env.BILLING_DB_PATH = dbFile
process.env.XUNHUPAY_APPID = '201906181960'
process.env.XUNHUPAY_SECRET = 'custom-recharge-secret'

// 启动本地 mock 虎皮椒网关
const gatewayCalls = []
const queryStatusByTradeId = new Map()
let mockSeq = 0

const mockGateway = http.createServer(async (req, res) => {
  const chunks = []
  for await (const c of req) chunks.push(c)
  const payload = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')
  gatewayCalls.push({ url: req.url, payload })
  res.setHeader('Content-Type', 'application/json; charset=utf-8')

  if (req.url === '/payment/do.html') {
    const signOk = verifyNotify(payload, process.env.XUNHUPAY_SECRET)
    if (!signOk) {
      res.end(JSON.stringify({ errcode: 1, errmsg: 'bad sign' }))
      return
    }
    mockSeq += 1
    const openOrderId = `HPJ_MOCK_${mockSeq}`
    res.end(
      JSON.stringify({
        errcode: 0,
        open_order_id: openOrderId,
        url: `https://mock.xunhupay.local/pay/${openOrderId}`,
        url_qrcode: `https://mock.xunhupay.local/qr/${openOrderId}`,
      }),
    )
    return
  }

  if (req.url === '/payment/query.html') {
    const tradeId = String(payload.out_trade_order || '')
    const status = queryStatusByTradeId.get(tradeId) || 'WP'
    res.end(
      JSON.stringify({
        errcode: 0,
        data: {
          status,
          out_trade_order: tradeId,
          open_order_id: `HPJ_Q_${tradeId}`,
        },
      }),
    )
    return
  }

  res.statusCode = 404
  res.end(JSON.stringify({ errcode: 404, errmsg: 'not found' }))
})

await new Promise((resolve) => mockGateway.listen(0, '127.0.0.1', resolve))
const addr = mockGateway.address()
process.env.XUNHUPAY_GATEWAY = `http://127.0.0.1:${addr.port}`

function mockRes() {
  return {
    statusCode: 200,
    headers: {},
    body: '',
    setHeader(k, v) {
      this.headers[String(k).toLowerCase()] = v
    },
    end(chunk) {
      if (chunk) this.body += String(chunk)
    },
    json() {
      return JSON.parse(this.body || '{}')
    },
  }
}

function makeReq(method, url, headers = {}, rawBody = '') {
  const req = Readable.from(rawBody ? [Buffer.from(rawBody, 'utf8')] : [])
  req.method = method
  req.url = url
  req.headers = { host: '127.0.0.1:5273', ...headers }
  return req
}

try {
  openBillingDbFile(dbFile)
  const reg = registerUser('custom-recharge@example.com', 'password12345')
  verifyEmail(createVerifyToken(reg.userId))
  const { token, user } = loginUser('custom-recharge@example.com', 'password12345')
  const userId = user.id

  const initialCredits = getWalletSummary(userId).credits
  const initialBalanceMicro = getWalletSummary(userId).balance_micro

  async function postRecharge(payload) {
    const req = makeReq('POST', '/api/billing/recharge', {
      authorization: `Bearer ${token}`,
      'content-type': 'application/json',
    })
    const res = mockRes()
    await handleBillingHttp(req, res, '/api/billing/recharge', async () => payload, root)
    return { status: res.statusCode, data: res.json() }
  }

  async function getOrder(tradeOrderId) {
    const url = `/api/billing/order?trade_order_id=${encodeURIComponent(tradeOrderId)}`
    const req = makeReq('GET', url, { authorization: `Bearer ${token}` })
    const res = mockRes()
    await handleBillingHttp(req, res, url, async () => ({}), root)
    return { status: res.statusCode, data: res.json() }
  }

  async function postNotify(tradeOrderId, totalFeeCny) {
    const params = {
      trade_order_id: tradeOrderId,
      total_fee: Number(totalFeeCny).toFixed(2),
      transaction_id: `tx_${tradeOrderId}`,
      open_order_id: `HPJ_N_${tradeOrderId}`,
      status: 'OD',
      appid: process.env.XUNHUPAY_APPID,
      time: String(Math.floor(Date.now() / 1000)),
      nonce_str: 'custom-notify-nonce',
    }
    params.hash = makeSign(params, process.env.XUNHUPAY_SECRET)
    const form = new URLSearchParams(params).toString()
    const req = makeReq(
      'POST',
      '/api/billing/xunhupay/notify',
      { 'content-type': 'application/x-www-form-urlencoded' },
      form,
    )
    const res = mockRes()
    await handleBillingHttp(req, res, '/api/billing/xunhupay/notify', async () => ({}), root)
    return { status: res.statusCode, text: res.body }
  }

  // 1. 非法金额校验：全部返回 HTTP 400 且不调虎皮椒、不落库
  const invalidCases = [
    ['0 元', { packId: 'custom', customAmountCny: 0 }],
    ['-1 元', { packId: 'custom', customAmountCny: -1 }],
    ['0.05 元', { packId: 'custom', customAmountCny: 0.05 }],
    ['50001 元', { packId: 'custom', customAmountCny: 50001 }],
    ['1.234 元（超 2 位小数）', { packId: 'custom', customAmountCny: 1.234 }],
    ['NaN（数字）', { packId: 'custom', customAmountCny: Number.NaN }],
    ['NaN（字符串）', { packId: 'custom', customAmountCny: 'NaN' }],
    ['未传 packId 且 amountCny=0', { amountCny: 0 }],
    ['未传 packId 且 amount_cny=-5', { amount_cny: -5 }],
    ['packId=custom 但缺金额', { packId: 'custom' }],
    ['布尔值 true', { packId: 'custom', customAmountCny: true }],
    ['空字符串', { packId: 'custom', customAmountCny: '   ' }],
  ]

  for (const [label, body] of invalidCases) {
    const r = await postRecharge(body)
    check(
      `非法金额 ${label} 返回 400`,
      r.status === 400 && r.data.ok === false && String(r.data.message || '').includes('0.1 ~ 50000'),
      `got status=${r.status} body=${JSON.stringify(r.data)}`,
    )
  }

  const invalidOrderCount = getBillingDb().prepare('SELECT COUNT(*) AS c FROM payment_orders').get().c
  check('非法金额未落库且未请求虎皮椒', invalidOrderCount === 0 && gatewayCalls.length === 0)

  // 2. 合法自定义金额：0.1 / 70 / 67 / 50000 元
  const validCases = [
    {
      label: '0.1 元 -> 0.14 积分（packId=custom + customAmountCny）',
      body: { packId: 'custom', customAmountCny: 0.1 },
      amountCny: 0.1,
      credits: 0.14,
      creditsMicro: 140_000,
      feeStr: '0.10',
      title: '自定义充值 ¥0.10（0.14 积分）',
    },
    {
      label: '70 元 -> 100 积分（未传 packId + customAmountCny）',
      body: { customAmountCny: 70 },
      amountCny: 70,
      credits: 100,
      creditsMicro: 100_000_000,
      feeStr: '70.00',
      title: '自定义充值 ¥70.00（100 积分）',
    },
    {
      label: '67 元 -> 95.71 积分（packId=custom + amountCny 别名）',
      body: { packId: 'custom', amountCny: 67 },
      amountCny: 67,
      credits: 95.71,
      creditsMicro: 95_710_000,
      feeStr: '67.00',
      title: '自定义充值 ¥67.00（95.71 积分）',
    },
    {
      label: '50000 元 -> 71428.57 积分（未传 packId + amount_cny 别名）',
      body: { amount_cny: '50000' },
      amountCny: 50000,
      credits: 71428.57,
      creditsMicro: 71_428_570_000,
      feeStr: '50000.00',
      title: '自定义充值 ¥50000.00（71428.57 积分）',
    },
  ]

  const createdOrders = {}
  for (const tc of validCases) {
    const beforeCalls = gatewayCalls.length
    const r = await postRecharge(tc.body)
    const call = gatewayCalls[beforeCalls]
    const row = r.data.trade_order_id
      ? getBillingDb().prepare('SELECT * FROM payment_orders WHERE trade_order_id = ?').get(r.data.trade_order_id)
      : null

    check(
      `${tc.label} 下单响应正确`,
      r.status === 200 &&
        r.data.ok === true &&
        Boolean(r.data.trade_order_id) &&
        Boolean(r.data.url) &&
        Boolean(r.data.url_qrcode) &&
        r.data.pack_id === 'custom' &&
        r.data.amount_cny === tc.amountCny &&
        r.data.credits === tc.credits,
      `got status=${r.status} body=${JSON.stringify(r.data)}`,
    )
    check(
      `${tc.label} 落库与虎皮椒参数正确`,
      Boolean(row) &&
        row.pack_id === 'custom' &&
        Number(row.amount_cny) === tc.amountCny &&
        Number(row.credits_micro) === tc.creditsMicro &&
        row.status === 'pending' &&
        Boolean(row.xunhu_open_order_id) &&
        call?.url === '/payment/do.html' &&
        call?.payload?.total_fee === tc.feeStr &&
        call?.payload?.title === tc.title,
      `row=${JSON.stringify(row)} call=${JSON.stringify(call?.payload)}`,
    )
    createdOrders[tc.amountCny] = { tradeOrderId: r.data.trade_order_id, tc }
  }

  // 3. 异步回调 settleOrderPaid 对 pack_id='custom' 精确入账且幂等（67 元 -> 95.71 积分）
  const order67 = createdOrders[67]
  const n1 = await postNotify(order67.tradeOrderId, 67)
  check('自定义订单异步回调返回 success', n1.status === 200 && n1.text.trim() === 'success', `${n1.status} ${n1.text}`)

  const walletAfter67 = getWalletSummary(userId)
  check(
    '67 元回调后按 credits_micro 精确入账 95.71 积分',
    walletAfter67.balance_micro === initialBalanceMicro + 95_710_000,
    `expected ${initialBalanceMicro + 95_710_000}, got ${walletAfter67.balance_micro} (credits=${walletAfter67.credits})`,
  )

  const orderQuery67 = await getOrder(order67.tradeOrderId)
  check(
    'GET /api/billing/order 查询已支付自定义订单返回正确字段',
    orderQuery67.status === 200 &&
      orderQuery67.data.status === 'paid' &&
      orderQuery67.data.pack_id === 'custom' &&
      orderQuery67.data.amount_cny === 67 &&
      orderQuery67.data.credits === 95.71 &&
      Boolean(orderQuery67.data.paid_at),
    JSON.stringify(orderQuery67.data),
  )

  // 重复回调幂等
  const n2 = await postNotify(order67.tradeOrderId, 67)
  check(
    '自定义订单重复回调幂等不重复入账',
    n2.status === 200 &&
      n2.text.trim() === 'success' &&
      getWalletSummary(userId).balance_micro === initialBalanceMicro + 95_710_000,
  )

  // 4. GET /api/billing/order 主动查单补单对 pack_id='custom' 兼容（0.1 元 -> 0.14 积分）
  const order01 = createdOrders[0.1]
  queryStatusByTradeId.set(order01.tradeOrderId, 'OD')
  const q01 = await getOrder(order01.tradeOrderId)
  check(
    'GET /api/billing/order 主动查单补单精确入账 0.14 积分',
    q01.status === 200 &&
      q01.data.status === 'paid' &&
      q01.data.pack_id === 'custom' &&
      q01.data.amount_cny === 0.1 &&
      q01.data.credits === 0.14 &&
      getWalletSummary(userId).balance_micro === initialBalanceMicro + 95_710_000 + 140_000,
    `res=${JSON.stringify(q01.data)} bal=${getWalletSummary(userId).balance_micro}`,
  )

  // 5. 确认原有固定套餐下单不受影响
  const starterPack = getBillingSettings().recharge_packs.find((p) => p.id === 'starter' && p.enabled !== false)
  check('存在固定套餐 starter', Boolean(starterPack))
  const beforeFixed = gatewayCalls.length
  const fixedRes = await postRecharge({ packId: 'starter' })
  const fixedCall = gatewayCalls[beforeFixed]
  const fixedRow = fixedRes.data.trade_order_id
    ? getBillingDb().prepare('SELECT * FROM payment_orders WHERE trade_order_id = ?').get(fixedRes.data.trade_order_id)
    : null
  check(
    '原有固定套餐 starter 下单正常',
    fixedRes.status === 200 &&
      fixedRes.data.ok === true &&
      fixedRes.data.pack_id === 'starter' &&
      fixedRes.data.amount_cny === Number(starterPack.price_cny) &&
      fixedRes.data.credits === starterPack.credits_total &&
      Boolean(fixedRes.data.url) &&
      Boolean(fixedRes.data.url_qrcode) &&
      fixedRow?.pack_id === 'starter' &&
      Number(fixedRow?.credits_micro) === Math.round(starterPack.credits_total * 1_000_000) &&
      fixedCall?.payload?.title === `积分充值-${starterPack.title}`,
    `res=${JSON.stringify(fixedRes.data)} row=${JSON.stringify(fixedRow)}`,
  )

  const unknownPackRes = await postRecharge({ packId: 'no-such-pack' })
  check(
    '无效固定档位仍返回 400 无效的充值档位',
    unknownPackRes.status === 400 && unknownPackRes.data.message === '无效的充值档位',
    JSON.stringify(unknownPackRes),
  )

  console.log(`初始余额 ${initialCredits} -> 最终余额 ${getWalletSummary(userId).credits}`)
} finally {
  mockGateway.close()
  fs.rmSync(root, { recursive: true, force: true })
}

process.exit(bad ? 1 : 0)
