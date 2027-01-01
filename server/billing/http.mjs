import crypto from 'node:crypto'
import { ensureBillingDb, openBillingDb } from './db.mjs'
import {
  registerAndNotify,
  resendVerification,
  loginUser,
  logoutToken,
  verifyEmail,
  sessionFromToken,
  parseSessionCookie,
  parseBearer,
  requireAdmin,
  resolveUserRole,
  grantSignupBonusOnce,
} from './auth.mjs'
import {
  getBillingSettings,
  patchBillingSettings,
  publicBillingSettings,
  isBillingEnabled,
} from './settings.mjs'
import { getWalletSummary, listLedger, settlePaymentOrderPaid } from './wallet.mjs'
import { microFromCredits, testPackEnabled, TEST_RECHARGE_PACK } from './constants.mjs'
import { createPayment, verifyNotify, xunhuConfigured, queryPayment } from './xunhupay.mjs'
import { getBillingDb, withBillingTxn } from './db.mjs'
import {
  seedPriceCatalogIfEmpty,
  estimateTextBreakdown,
  estimateVisionBreakdown,
  estimateImageBreakdown,
  estimateVideoBreakdown,
  estimateAudioBreakdown,
  estimateMusicBreakdown,
} from './price-catalog.mjs'
import { buildReconciliationReport, simulatePaymentPaid } from './reconcile.mjs'
import { sendTestEmail, resolveEmailConfig, resetEmailTransport } from './email.mjs'
import { handleBillingAdminHttp, registerBillingAdminRoutes } from './admin-routes.mjs'
import { handleAdminOpsHttp, startChannelBalanceAlertMonitor } from './admin-ops-routes.mjs'

export { handleBillingAdminHttp, registerBillingAdminRoutes, handleAdminOpsHttp }

let billingRoot = ''

export function initBilling(appRoot) {
  billingRoot = appRoot
  openBillingDb(appRoot)
  seedPriceCatalogIfEmpty()
  startChannelBalanceAlertMonitor()
}

export function ensureBillingInit(appRoot) {
  billingRoot = appRoot || billingRoot || process.cwd()
  ensureBillingDb(billingRoot)
  seedPriceCatalogIfEmpty()
}

function json(res, status, body) {
  res.statusCode = status
  res.setHeader('Content-Type', 'application/json; charset=utf-8')
  res.end(JSON.stringify(body))
}

function setSessionCookie(res, token) {
  res.setHeader(
    'Set-Cookie',
    `sb_session=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${30 * 86400}`,
  )
}

function clearSessionCookie(res) {
  res.setHeader('Set-Cookie', 'sb_session=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0')
}

function requireSession(req) {
  const raw = parseBearer(req.headers?.authorization) || parseSessionCookie(req.headers?.cookie)
  const s = sessionFromToken(raw)
  if (!s) throw Object.assign(new Error('未登录'), { status: 401, kind: 'auth' })
  return { ...s, rawToken: raw }
}

/** 虎皮椒异步通知是 form-urlencoded（部分网关调试会发 JSON），两种都要吃 */
async function readNotifyParams(req, readJson) {
  const ct = String(req.headers?.['content-type'] || '').toLowerCase()
  if (ct.includes('application/json')) return await readJson(req)
  const raw = await new Promise((resolve, reject) => {
    const chunks = []
    let size = 0
    req.on('data', (c) => {
      size += c.length
      if (size > 256 * 1024) {
        reject(new Error('回调内容过大'))
        req.destroy()
        return
      }
      chunks.push(c)
    })
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
    req.on('error', reject)
  })
  const text = String(raw || '').trim()
  if (!text) return {}
  if (ct.includes('x-www-form-urlencoded') || text.includes('=')) {
    return Object.fromEntries(new URLSearchParams(text))
  }
  try {
    return JSON.parse(text)
  } catch {
    return Object.fromEntries(new URLSearchParams(text))
  }
}

function plainText(res, status, body) {
  res.statusCode = status
  res.setHeader('Content-Type', 'text/plain; charset=utf-8')
  res.end(body)
}

/** 订单入账（原子幂等）：已 paid 直接返回 */
function settleOrderPaid(order, payload = {}) {
  const out = settlePaymentOrderPaid(order.trade_order_id, payload)
  return out.settled
}

const CUSTOM_RECHARGE_MIN_CNY = 0.1
const CUSTOM_RECHARGE_MAX_CNY = 50000
const CUSTOM_RECHARGE_CNY_PER_TEN_CREDITS = 7
const CUSTOM_RECHARGE_INVALID_MSG = '自定义充值金额须在 0.1 ~ 50000 元之间，且最多 2 位小数'

/** 校验并换算自定义充值金额（¥7.00 = 10 Credits，零赠送） */
function parseCustomRecharge(rawAmount) {
  if (
    rawAmount === null ||
    rawAmount === undefined ||
    typeof rawAmount === 'boolean' ||
    typeof rawAmount === 'object'
  ) {
    return { ok: false, message: CUSTOM_RECHARGE_INVALID_MSG }
  }
  if (typeof rawAmount === 'string' && rawAmount.trim() === '') {
    return { ok: false, message: CUSTOM_RECHARGE_INVALID_MSG }
  }
  const amount = Number(rawAmount)
  if (
    !Number.isFinite(amount) ||
    amount < CUSTOM_RECHARGE_MIN_CNY ||
    amount > CUSTOM_RECHARGE_MAX_CNY ||
    Math.abs(Math.round(amount * 100) - amount * 100) >= 1e-6
  ) {
    return { ok: false, message: CUSTOM_RECHARGE_INVALID_MSG }
  }
  const amountFen = Math.round(amount * 100)
  const amountCny = amountFen / 100
  const credits = Math.round((amountCny / CUSTOM_RECHARGE_CNY_PER_TEN_CREDITS) * 10 * 100) / 100
  const creditsMicro = Math.round(credits * 1_000_000)
  return {
    ok: true,
    amountCny,
    amountFen,
    credits,
    creditsMicro,
    title: `自定义充值 ¥${amountCny.toFixed(2)}（${credits} 积分）`,
  }
}

function publicBase(req) {
  const host = req.headers?.host || '127.0.0.1:5273'
  const proto = String(req.headers['x-forwarded-proto'] || 'http')
  return `${proto}://${host}`
}

export async function handleBillingHttp(req, res, url, readJson, appRoot) {
  if (
    !url.startsWith('/api/auth/') &&
    !url.startsWith('/api/billing/') &&
    !url.startsWith('/api/admin/ops')
  ) {
    return false
  }

  try {
    initBilling(appRoot || billingRoot || process.cwd())

    // 管理员专属「运营与对账中心」路由
    if (await handleAdminOpsHttp(req, res, url, readJson)) {
      return true
    }

    // 管理员费率管理与用户账单明细路由
    if (await handleBillingAdminHttp(req, res, url, readJson)) {
      return true
    }

    if (url === '/api/auth/register' && req.method === 'POST') {
      const body = await readJson(req)
      const out = await registerAndNotify(body.email, body.password, publicBase(req))
      // 邮件没发出去时不谎报：注册仍然成功，但要明确告知并用 resend 重试
      if (!out.emailSent) {
        json(res, 200, {
          ok: true,
          email: out.email,
          email_sent: false,
          message: `账户已创建，但验证邮件发送失败：${out.emailError || '未知原因'}。请检查邮件服务配置后点击「重发验证邮件」。`,
        })
        return true
      }
      json(res, 200, {
        ok: true,
        email: out.email,
        email_sent: true,
        message:
          out.driver === 'console'
            ? '账户已创建。当前为 console 邮件驱动，验证链接已打印到服务端日志。'
            : '验证邮件已发送，请查收后在邮箱中完成验证。',
      })
      return true
    }

    if (url === '/api/auth/resend-verify' && req.method === 'POST') {
      const body = await readJson(req)
      const out = await resendVerification(body.email, publicBase(req))
      // 成功与「已存在/已跳过」用同一句话，避免通过响应差异探测邮箱是否注册过。
      // 仅当确实尝试发信且发信失败时才明确报错，否则运维无法发现邮件服务故障。
      json(res, 200, {
        ok: true,
        message:
          out.skipped || out.emailSent
            ? '如果该邮箱已注册且未验证，验证邮件会很快送达。'
            : '验证邮件发送失败，请稍后重试或联系管理员。',
      })
      return true
    }

    if (url.startsWith('/api/auth/verify') && req.method === 'GET') {
      const q = new URL(req.url || '', 'http://x')
      const token = q.searchParams.get('token') || ''
      verifyEmail(token)
      json(res, 200, { ok: true, message: '邮箱已验证，可以登录' })
      return true
    }

    if (url === '/api/auth/login' && req.method === 'POST') {
      const body = await readJson(req)
      const out = loginUser(body.email, body.password)
      setSessionCookie(res, out.token)
      json(res, 200, { ok: true, user: out.user })
      return true
    }

    if (url === '/api/auth/logout' && req.method === 'POST') {
      const raw = parseBearer(req.headers?.authorization) || parseSessionCookie(req.headers?.cookie)
      logoutToken(raw)
      clearSessionCookie(res)
      json(res, 200, { ok: true })
      return true
    }

    if (url === '/api/auth/me' && req.method === 'GET') {
      const raw = parseBearer(req.headers?.authorization) || parseSessionCookie(req.headers?.cookie)
      const s = sessionFromToken(raw)
      // 计费开关随会话一起返回：前端闸门要与服务端 guard 用同一个边界判断
      // 是否要求登录，分两次请求会出现「user 已更新但开关还是旧值」的竞态。
      // 未登录也带该字段——它只表示部署形态，不含敏感信息。
      const billingEnabled = isBillingEnabled()
      if (!s) {
        json(res, 200, { ok: true, user: null, billingEnabled })
        return true
      }
      const role = resolveUserRole(s)
      const isAdmin = role === 'admin'
      json(res, 200, {
        ok: true,
        user: {
          id: s.userId,
          email: s.email,
          role,
          isAdmin,
          is_admin: isAdmin,
          email_verified: s.emailVerified,
        },
        wallet: getWalletSummary(s.userId),
        billingEnabled,
      })
      return true
    }

      // 会话探测：只回答「有没有有效登录态」，供 nginx auth_request 给静态媒体放行。
      // 不用 /api/auth/me，因为它对未登录也返回 200，auth_request 无法据此区分。
    if (url === '/api/auth/session-check' && req.method === 'GET') {
      const raw = parseBearer(req.headers?.authorization) || parseSessionCookie(req.headers?.cookie)
      const s = sessionFromToken(raw)
      if (!s) {
        json(res, 401, { ok: false, kind: 'auth', code: 'login_required', message: '未登录' })
        return true
      }
      json(res, 200, { ok: true, user_id: s.userId })
      return true
    }

    if (url === '/api/billing/wallet' && req.method === 'GET') {
      const s = requireSession(req)
      json(res, 200, { ok: true, wallet: getWalletSummary(s.userId) })
      return true
    }

    if (url === '/api/billing/ledger' && req.method === 'GET') {
      const s = requireSession(req)
      const q = new URL(req.url || '', 'http://x')
      const limit = Math.min(100, Math.max(1, Number(q.searchParams.get('limit')) || 50))
      const offset = Math.max(0, Number(q.searchParams.get('offset')) || 0)
      const providerKind = q.searchParams.get('providerKind') || q.searchParams.get('provider_kind') || ''
      json(res, 200, { ok: true, entries: listLedger(s.userId, limit, offset, { providerKind }) })
      return true
    }

    if (url === '/api/billing/packs' && req.method === 'GET') {
      const packs = getBillingSettings().recharge_packs.filter((p) => p.enabled !== false)
      json(res, 200, { ok: true, packs })
      return true
    }

    // 公开只读积分试算接口：供前端消费前预估直接与后端 price_rules 对齐
    if (url === '/api/billing/estimate' && req.method === 'POST') {
      const body = (await readJson(req)) || {}
      const cap = String(body.capability || body.cap || 'image').trim().toLowerCase()
      const model = String(body.model || '').trim()
      const providerKind = String(body.providerKind || body.provider_kind || '*').trim().toLowerCase() || '*'
      const specKey = String(body.specKey || body.spec_key || body.resolution || body.res || 'default').trim() || 'default'
      let breakdown
      if (cap === 'image' || cap === 'view') {
        const n = Math.max(1, Number(body.n ?? body.qty ?? body.count ?? 1) || 1)
        breakdown = estimateImageBreakdown(model, n, specKey, { providerKind })
      } else if (cap === 'video' || cap === 'videoref' || cap === 'lipsync') {
        const seconds = Math.max(1, Number(body.seconds ?? body.qty ?? 5) || 5)
        const resKey = cap === 'lipsync' ? 'default' : specKey === 'default' ? '720p' : specKey
        const hasVideoRef = Boolean(body.hasVideoRef || body.videoRefMode || cap === 'videoref')
        breakdown = estimateVideoBreakdown(model || (cap === 'lipsync' ? 'lipsync-2' : ''), seconds, resKey, {
          providerKind: cap === 'lipsync' && providerKind === '*' ? 'sync-labs' : providerKind,
          hasVideoRef: cap === 'lipsync' ? false : hasVideoRef,
        })
      } else if (cap === 'music') {
        const count = Math.max(1, Number(body.count ?? body.qty ?? 1) || 1)
        breakdown = estimateMusicBreakdown(model || 'flowmusic', count, specKey, { providerKind })
      } else if (cap === 'audio' || cap === 'voice') {
        const chars = Math.max(1, Number(body.chars ?? body.qty ?? String(body.text || '').length ?? 100) || 100)
        breakdown = estimateAudioBreakdown(model || 'gpt-4o-mini-tts', chars, specKey, { providerKind })
      } else if (cap === 'vision' || cap === 'videovision') {
        const inTok = Math.max(1, Number(body.inputTokens ?? body.inTokens ?? 1500) || 1500)
        const outTok = Math.max(1, Number(body.outputTokens ?? body.outTokens ?? 1800) || 1800)
        breakdown = estimateVisionBreakdown(model, inTok, outTok, { providerKind })
      } else {
        const inTok = Math.max(1, Number(body.inputTokens ?? body.inTokens ?? 1000) || 1000)
        const outTok = Math.max(1, Number(body.outputTokens ?? body.outTokens ?? 1000) || 1000)
        breakdown = estimateTextBreakdown(model, inTok, outTok, { providerKind })
      }
      json(res, 200, {
        ok: true,
        capability: cap,
        model,
        providerKind: breakdown.providerKind,
        credits: breakdown.total_charged,
        total_charge_micro: breakdown.total_charge_micro,
        breakdown,
      })
      return true
    }

    if (url.startsWith('/api/billing/order') && req.method === 'GET') {
      const s = requireSession(req)
      const q = new URL(req.url || '', 'http://x')
      const tradeId = String(q.searchParams.get('trade_order_id') || '').trim()
      if (!tradeId) {
        json(res, 400, { ok: false, message: '缺少 trade_order_id' })
        return true
      }
      const order = getBillingDb()
        .prepare('SELECT * FROM payment_orders WHERE trade_order_id = ? AND user_id = ?')
        .get(tradeId, s.userId)
      if (!order) {
        json(res, 404, { ok: false, message: '订单不存在' })
        return true
      }
      // 回调可能丢失（被反代拦截、网络抖动），待支付时主动查上游补单
      if (order.status === 'pending' && xunhuConfigured()) {
        try {
          const up = await queryPayment(tradeId)
          if (up.paid) {
            settleOrderPaid(order, { source: 'xunhupay_query', ...up.data })
            const fresh = getBillingDb()
              .prepare('SELECT status, paid_at FROM payment_orders WHERE trade_order_id = ?')
              .get(tradeId)
            order.status = fresh?.status || 'paid'
            order.paid_at = fresh?.paid_at || null
          }
        } catch (e) {
          console.warn('[billing] 主动查单失败', tradeId, (e && e.message) || e)
        }
      }
      json(res, 200, {
        ok: true,
        status: order.status,
        pack_id: order.pack_id,
        amount_cny: order.amount_cny,
        credits: order.credits_micro / 1_000_000,
        paid_at: order.paid_at,
      })
      return true
    }

    if (url === '/api/billing/settings' && req.method === 'GET') {
      if (!requireAdmin(req, res)) return true
      json(res, 200, { ok: true, settings: publicBillingSettings() })
      return true
    }

    if (url === '/api/billing/settings' && req.method === 'PATCH') {
      if (!requireAdmin(req, res)) return true
      const body = await readJson(req)
      const next = patchBillingSettings(body || {})
      // 邮件配置可能变了，丢弃缓存的 transporter，否则要用旧账号才生效
      resetEmailTransport()
      json(res, 200, { ok: true, settings: publicBillingSettings(next) })
      return true
    }

    if (url === '/api/billing/email-status' && req.method === 'GET') {
      if (!requireAdmin(req, res)) return true
      const cfg = resolveEmailConfig()
      json(res, 200, {
        ok: true,
        driver: cfg.driver,
        host: cfg.host,
        port: cfg.port,
        secure: cfg.secure,
        user: cfg.user,
        from: cfg.from,
        pass_set: Boolean(cfg.pass),
      })
      return true
    }

    if (url === '/api/billing/email-test' && req.method === 'POST') {
      const admin = requireAdmin(req, res)
      if (!admin) return true
      const body = await readJson(req)
      const to = String(body.to || admin.email).trim()
      if (!to) {
        json(res, 400, { ok: false, message: '请填写收件邮箱' })
        return true
      }
      try {
        await sendTestEmail(to)
        json(res, 200, { ok: true, message: `测试邮件已发送至 ${to}` })
      } catch (e) {
        json(res, 400, { ok: false, message: `发送失败：${e?.message || String(e)}` })
      }
      return true
    }

    if (url === '/api/billing/recharge' && req.method === 'POST') {
      const s = requireSession(req)
      if (!xunhuConfigured()) {
        json(res, 503, { ok: false, kind: 'config', message: '虎皮椒未配置：请设置 XUNHUPAY_APPID 与 XUNHUPAY_SECRET' })
        return true
      }
      const body = (await readJson(req)) || {}
      const rawPackId = String(body.packId ?? body.pack_id ?? '').trim()
      const rawCustomAmount =
        body.customAmountCny !== undefined
          ? body.customAmountCny
          : body.amountCny !== undefined
            ? body.amountCny
            : body.amount_cny
      const isCustom = rawPackId === 'custom' || (!rawPackId && rawCustomAmount !== undefined)

      let orderPackId = ''
      let amountCny = 0
      let amountFen = 0
      let credits = 0
      let creditsMicro = 0
      let orderTitle = ''

      if (isCustom) {
        const parsed = parseCustomRecharge(rawCustomAmount)
        if (!parsed.ok) {
          json(res, 400, { ok: false, message: parsed.message })
          return true
        }
        orderPackId = 'custom'
        amountCny = parsed.amountCny
        amountFen = parsed.amountFen
        credits = parsed.credits
        creditsMicro = parsed.creditsMicro
        orderTitle = parsed.title
      } else {
        const pack = getBillingSettings().recharge_packs.find((p) => p.id === rawPackId && p.enabled !== false)
        if (!pack) {
          json(res, 400, { ok: false, message: '无效的充值档位' })
          return true
        }
        // 低于 0.1 元的测试档位（如 1 分钱）只允许在测试开关下购买，避免测试档被公开薅积分
        if ((pack.id === TEST_RECHARGE_PACK.id || Number(pack.price_cny) < 0.1) && !testPackEnabled()) {
          json(res, 403, { ok: false, message: '该测试档位未启用（需 BILLING_TEST_PACK=1）' })
          return true
        }
        orderPackId = rawPackId
        amountCny = Number(pack.price_cny)
        amountFen = Math.round(amountCny * 100)
        credits = pack.credits_total
        creditsMicro = microFromCredits(pack.credits_total)
        orderTitle = `积分充值-${pack.title}`
      }

      const tradeOrderId = `sb_${s.userId}_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`
      const d = getBillingDb()
      d.prepare(
        `INSERT INTO payment_orders (user_id, trade_order_id, pack_id, amount_cny, credits_micro, status)
         VALUES (?, ?, ?, ?, ?, 'pending')`,
      ).run(s.userId, tradeOrderId, orderPackId, amountCny, creditsMicro)
      const notifyUrl = String(process.env.XUNHUPAY_NOTIFY_URL || `${publicBase(req)}/api/billing/xunhupay/notify`)
      const returnUrl = String(body.returnUrl || process.env.XUNHUPAY_RETURN_URL || `${publicBase(req)}/#/account`)
      const pay = await createPayment({
        tradeOrderId,
        totalFeeCny: amountCny,
        title: orderTitle,
        notifyUrl,
        returnUrl,
      })
      d.prepare('UPDATE payment_orders SET xunhu_open_order_id = ? WHERE trade_order_id = ?').run(
        String(pay.open_order_id || ''),
        tradeOrderId,
      )
      json(res, 200, {
        ok: true,
        trade_order_id: tradeOrderId,
        pack_id: orderPackId,
        amount_cny: amountCny,
        amount_fen: amountFen,
        url: pay.url,
        url_qrcode: pay.url_qrcode,
        credits,
      })
      return true
    }

    if (url === '/api/billing/reconcile' && req.method === 'GET') {
      if (!requireAdmin(req, res)) return true
      json(res, 200, { ok: true, report: buildReconciliationReport() })
      return true
    }

    if (url === '/api/billing/simulate-paid' && req.method === 'POST') {
      if (!requireAdmin(req, res)) return true
      const body = await readJson(req)
      const out = simulatePaymentPaid(String(body.trade_order_id || ''))
      json(res, 200, { ok: true, ...out })
      return true
    }

    if (url === '/api/billing/xunhupay/notify' && req.method === 'POST') {
      // 虎皮椒要求：处理成功返回纯文本 success，否则会重复通知
      const body = await readNotifyParams(req, readJson)
      const secret = process.env.XUNHUPAY_SECRET
      if (!secret || !verifyNotify(body, secret)) {
        plainText(res, 400, 'fail: sign')
        return true
      }
      const tradeId = String(body.trade_order_id || '')
      const d = getBillingDb()
      const order = d.prepare('SELECT * FROM payment_orders WHERE trade_order_id = ?').get(tradeId)
      if (!order) {
        plainText(res, 404, 'fail: order not found')
        return true
      }
      const openOrderId = String(body.open_order_id || body.transaction_id || order.xunhu_open_order_id || '').trim()
      const status = String(body.status || 'OD')
      if (order.status === 'paid') {
        console.info(
          '[billing] xunhupay notify',
          JSON.stringify({ tradeOrderId: tradeId, openOrderId, status, credited: false }),
        )
        plainText(res, 200, 'success')
        return true
      }
      if (status !== 'OD') {
        console.info(
          '[billing] xunhupay notify',
          JSON.stringify({ tradeOrderId: tradeId, openOrderId, status, credited: false }),
        )
        plainText(res, 200, 'success')
        return true
      }
      const paidFee = Number(body.total_fee)
      if (!Number.isFinite(paidFee) || Math.abs(paidFee - Number(order.amount_cny)) > 0.01) {
        plainText(res, 400, 'fail: amount mismatch')
        return true
      }
      const credited = Boolean(settleOrderPaid(order, body))
      console.info(
        '[billing] xunhupay notify',
        JSON.stringify({ tradeOrderId: tradeId, openOrderId, status, credited }),
      )
      plainText(res, 200, 'success')
      return true
    }

    json(res, 404, { ok: false, message: '未知计费接口' })
    return true
  } catch (e) {
    const status = e.status || 500
    json(res, status, {
      ok: false,
      kind: e.kind || 'api',
      ...(e.code ? { code: e.code } : {}),
      message: e.message || String(e),
    })
    return true
  }
}