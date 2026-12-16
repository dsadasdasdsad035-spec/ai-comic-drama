import {
  sessionFromToken,
  parseSessionCookie,
  parseBearer,
  isBillingAdmin,
} from './auth.mjs'
import {
  listPriceRules,
  getPriceRuleById,
  createPriceRule,
  updatePriceRule,
  deletePriceRule,
  listPriceAuditLogs,
  simulatePrice,
  seedPriceCatalogIfEmpty,
} from './price-catalog.mjs'
import { queryUserBillingDetails } from './wallet.mjs'

function json(res, status, body) {
  res.statusCode = status
  res.setHeader('Content-Type', 'application/json; charset=utf-8')
  res.end(JSON.stringify(body))
}

function requireSession(req) {
  const raw = parseBearer(req.headers?.authorization) || parseSessionCookie(req.headers?.cookie)
  const s = sessionFromToken(raw)
  if (!s) throw Object.assign(new Error('未登录'), { status: 401, kind: 'auth' })
  return { ...s, rawToken: raw }
}

function requireAdmin(req) {
  const s = requireSession(req)
  if (!isBillingAdmin(s.email)) {
    throw Object.assign(new Error('需要计费管理员权限'), { status: 403, kind: 'auth' })
  }
  return s
}

/**
 * 管理员费率管理 + 用户账单明细 HTTP 路由处理函数。
 *
 * 覆盖端点：
 * - GET    /api/billing/admin/prices            （按 capability/model_key/enabled/keyword 筛选）
 * - POST   /api/billing/admin/prices            （新增规则 + 自动写审计日志 + 热生效）
 * - PATCH  /api/billing/admin/prices/:id        （编辑/启停规则 + 审计日志 + 热生效）
 * - PUT    /api/billing/admin/prices/:id        （同 PATCH，兼容 REST PUT）
 * - DELETE /api/billing/admin/prices/:id        （删除/停用规则 + 审计日志 + 热生效）
 * - POST   /api/billing/admin/prices/simulate   （实时试算：返回上游成本、平台毛利、用户实付）
 * - POST   /api/billing/admin/prices/preview    （同 simulate，兼容架构文档路径）
 * - GET    /api/billing/admin/prices/audit      （调价审计日志查询）
 * - GET    /api/billing/details                 （用户账单明细查询：成本/毛利/实付、多维筛选）
 */
export async function handleBillingAdminHttp(req, res, url, readJson) {
  const pathname = String(url || '').split('?')[0]
  const isAdminPriceRoute = pathname === '/api/billing/admin/prices' || pathname.startsWith('/api/billing/admin/prices/')
  const isUserDetailsRoute = pathname === '/api/billing/details'
  if (!isAdminPriceRoute && !isUserDetailsRoute) return false

  try {
    seedPriceCatalogIfEmpty()

    // ---------- 用户账单明细查询 ----------
    if (isUserDetailsRoute && req.method === 'GET') {
      const s = requireSession(req)
      const q = new URL(req.url || pathname, 'http://x')
      const out = queryUserBillingDetails(s.userId, {
        capability: q.searchParams.get('capability') || q.searchParams.get('cap') || '',
        model: q.searchParams.get('model') || '',
        client_type: q.searchParams.get('client_type') || '',
        project_id: q.searchParams.get('project_id') || '',
        status: q.searchParams.get('status') || '',
        from: q.searchParams.get('from') || '',
        to: q.searchParams.get('to') || '',
        limit: q.searchParams.get('limit') || 50,
        offset: q.searchParams.get('offset') || 0,
      })
      json(res, 200, { ok: true, ...out })
      return true
    }

    // ---------- 以下全部为管理员接口，严格校验管理员权限 ----------
    if (pathname === '/api/billing/admin/prices/audit' && req.method === 'GET') {
      requireAdmin(req)
      const q = new URL(req.url || pathname, 'http://x')
      const logs = listPriceAuditLogs({
        rule_id: q.searchParams.get('rule_id'),
        limit: q.searchParams.get('limit') || 50,
        offset: q.searchParams.get('offset') || 0,
      })
      json(res, 200, { ok: true, logs })
      return true
    }

    if (
      (pathname === '/api/billing/admin/prices/simulate' || pathname === '/api/billing/admin/prices/preview') &&
      req.method === 'POST'
    ) {
      requireAdmin(req)
      const body = await readJson(req)
      const result = simulatePrice(body || {})
      json(res, 200, { ok: true, result })
      return true
    }

    if (pathname === '/api/billing/admin/prices' && req.method === 'GET') {
      requireAdmin(req)
      const q = new URL(req.url || pathname, 'http://x')
      const rules = listPriceRules({
        capability: q.searchParams.get('capability') || '',
        model_key: q.searchParams.get('model_key') || '',
        metric: q.searchParams.get('metric') || '',
        enabled: q.searchParams.get('enabled'),
        keyword: q.searchParams.get('keyword') || '',
      })
      json(res, 200, { ok: true, rules })
      return true
    }

    if (pathname === '/api/billing/admin/prices' && req.method === 'POST') {
      const admin = requireAdmin(req)
      const body = await readJson(req)
      const rule = createPriceRule(body || {}, String(admin.userId), body?.reason || '')
      json(res, 201, { ok: true, rule })
      return true
    }

    const idMatch = pathname.match(/^\/api\/billing\/admin\/prices\/(\d+)$/)
    if (idMatch) {
      const ruleId = Number(idMatch[1])
      const admin = requireAdmin(req)

      if (req.method === 'GET') {
        const rule = getPriceRuleById(ruleId)
        if (!rule) {
          json(res, 404, { ok: false, message: '计费规则不存在' })
          return true
        }
        json(res, 200, { ok: true, rule })
        return true
      }

      if (req.method === 'PATCH' || req.method === 'PUT') {
        const body = await readJson(req)
        const rule = updatePriceRule(ruleId, body || {}, String(admin.userId), body?.reason || '')
        json(res, 200, { ok: true, rule })
        return true
      }

      if (req.method === 'DELETE') {
        const q = new URL(req.url || pathname, 'http://x')
        const hard = q.searchParams.get('hard') === '1' || q.searchParams.get('hard') === 'true'
        const reason = q.searchParams.get('reason') || ''
        const out = deletePriceRule(ruleId, String(admin.userId), reason, { hard })
        json(res, 200, { ok: true, ...out })
        return true
      }
    }

    json(res, 404, { ok: false, message: '未知计费管理接口' })
    return true
  } catch (e) {
    const status = e?.status || 500
    json(res, status, { ok: false, kind: e?.kind || 'api', message: e?.message || String(e) })
    return true
  }
}

/**
 * 供 server/app.ts 等入口一行挂载的工厂函数。
 * 返回标准异步处理函数 `(req, res, url, readJson) => Promise<boolean>`。
 */
export function registerBillingAdminRoutes() {
  return handleBillingAdminHttp
}
