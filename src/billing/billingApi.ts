import {
  BillingLedgerItem,
  BillingLedgerQuery,
  BillingLedgerResponse,
  BillingMeResponse,
  computeFinalUnitMicro,
  DEFAULT_METRIC_BY_CAPABILITY,
  PriceAuditAction,
  PriceAuditLog,
  PriceAuditSnapshot,
  PriceCapability,
  PriceMetric,
  PriceRule,
  PriceRulePayload,
  PriceSimulateRequest,
  PriceSimulateResponse,
  PricingMode,
  yuanToMicro,
} from './billingTypes';

export class BillingApiError extends Error {
  status: number;
  code: string;

  constructor(message: string, status: number, code = 'BILLING_API_ERROR') {
    super(message);
    this.name = 'BillingApiError';
    this.status = status;
    this.code = code;
  }
}

type JsonRecord = Record<string, unknown>;

async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  const headers: Record<string, string> = {
    Accept: 'application/json',
    ...(init?.headers as Record<string, string> | undefined),
  };
  if (init?.body && !headers['Content-Type']) {
    headers['Content-Type'] = 'application/json';
  }

  const res = await fetch(url, {
    credentials: 'include',
    ...init,
    headers,
  });

  const text = await res.text();
  let data: unknown = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = { message: text };
    }
  }

  if (!res.ok) {
    const rec = (data && typeof data === 'object' ? data : {}) as JsonRecord;
    const msg =
      (typeof rec.error === 'string' && rec.error) ||
      (typeof rec.message === 'string' && rec.message) ||
      `请求失败 (${res.status})`;
    const code = typeof rec.code === 'string' ? rec.code : `HTTP_${res.status}`;
    throw new BillingApiError(msg, res.status, code);
  }

  return data as T;
}

function asNumber(v: unknown, fallback = 0): number {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (typeof v === 'string' && v.trim() !== '') {
    const n = Number(v);
    if (Number.isFinite(n)) return n;
  }
  return fallback;
}

function asString(v: unknown, fallback = ''): string {
  return typeof v === 'string' ? v : v != null ? String(v) : fallback;
}

function asBool(v: unknown, fallback = true): boolean {
  if (typeof v === 'boolean') return v;
  if (typeof v === 'number') return v !== 0;
  if (typeof v === 'string') return v === '1' || v.toLowerCase() === 'true';
  return fallback;
}

function normalizeCapability(v: unknown): PriceCapability {
  const s = asString(v, 'text').toLowerCase();
  if (s === 'text' || s === 'image' || s === 'video' || s === 'audio' || s === 'vision') {
    return s;
  }
  return 'text';
}

function normalizePricingMode(v: unknown): PricingMode {
  const s = asString(v, 'rate_add').toLowerCase();
  if (s === 'fixed_add' || s === 'rate_add' || s === 'hybrid') {
    return s;
  }
  return 'rate_add';
}

function normalizeMetric(v: unknown, capability: PriceCapability): PriceMetric {
  const s = asString(v, '').toLowerCase();
  if (
    s === 'text_in' ||
    s === 'text_out' ||
    s === 'image' ||
    s === 'video_second' ||
    s === 'audio_kchar' ||
    s === 'request'
  ) {
    return s;
  }
  return DEFAULT_METRIC_BY_CAPABILITY[capability];
}

function normalizePriceRule(raw: JsonRecord): PriceRule {
  const capability = normalizeCapability(raw.capability);
  const pricingMode = normalizePricingMode(raw.pricingMode ?? raw.markup_mode ?? raw.pricing_mode);
  const metric = normalizeMetric(raw.metric, capability);

  const upstreamUnitMicro =
    raw.upstreamUnitMicro != null || raw.upstream_unit_micro != null
      ? Math.round(asNumber(raw.upstreamUnitMicro ?? raw.upstream_unit_micro, 0))
      : yuanToMicro(asNumber(raw.upstreamUnitPrice ?? raw.upstream_unit_price, 0));

  const markupRate = asNumber(raw.markupRate ?? raw.markup_rate, 0);

  const markupFixedMicro =
    raw.markupFixedMicro != null || raw.markup_fixed_micro != null
      ? Math.round(asNumber(raw.markupFixedMicro ?? raw.markup_fixed_micro, 0))
      : yuanToMicro(asNumber(raw.markupFixed ?? raw.markup_fixed, 0));

  const computedFinal = computeFinalUnitMicro(
    upstreamUnitMicro,
    pricingMode,
    markupRate,
    markupFixedMicro,
  );
  const finalUnitMicro =
    raw.finalUnitMicro != null || raw.final_unit_micro != null || raw.platform_unit_micro != null
      ? Math.round(
          asNumber(
            raw.finalUnitMicro ?? raw.final_unit_micro ?? raw.platform_unit_micro,
            computedFinal,
          ),
        )
      : computedFinal;

  const marginUnitMicro =
    raw.marginUnitMicro != null || raw.margin_unit_micro != null
      ? Math.round(asNumber(raw.marginUnitMicro ?? raw.margin_unit_micro, finalUnitMicro - upstreamUnitMicro))
      : finalUnitMicro - upstreamUnitMicro;

  const upstreamModelId = asString(
    raw.upstreamModelId ?? raw.upstream_model_id ?? raw.model_key ?? raw.modelKey,
    '*',
  );
  const model = asString(raw.model ?? raw.modelName ?? raw.display_name ?? raw.displayName, upstreamModelId);

  return {
    id: asString(raw.id, ''),
    capability,
    model,
    upstreamModelId,
    metric,
    specKey: asString(raw.specKey ?? raw.spec_key, 'default'),
    pricingMode,
    upstreamUnitMicro,
    markupRate,
    markupFixedMicro,
    finalUnitMicro,
    marginUnitMicro,
    enabled: asBool(raw.enabled, true),
    note: asString(raw.note, ''),
    updatedBy: asString(raw.updatedBy ?? raw.updated_by, 'system'),
    updatedAt: asString(raw.updatedAt ?? raw.updated_at, ''),
  };
}

function parseSnapshot(raw: unknown): PriceAuditSnapshot | null {
  if (!raw) return null;
  let obj: unknown = raw;
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed || trimmed === '{}') return null;
    try {
      obj = JSON.parse(trimmed);
    } catch {
      return null;
    }
  }
  if (!obj || typeof obj !== 'object') return null;
  const rec = obj as JsonRecord;
  if (Object.keys(rec).length === 0) return null;

  const cap = rec.capability != null ? normalizeCapability(rec.capability) : undefined;
  return {
    capability: cap,
    model: rec.model != null || rec.display_name != null ? asString(rec.model ?? rec.display_name) : undefined,
    upstreamModelId:
      rec.upstreamModelId != null || rec.model_key != null
        ? asString(rec.upstreamModelId ?? rec.model_key)
        : undefined,
    metric: rec.metric != null ? normalizeMetric(rec.metric, cap ?? 'text') : undefined,
    specKey: rec.specKey != null || rec.spec_key != null ? asString(rec.specKey ?? rec.spec_key) : undefined,
    pricingMode:
      rec.pricingMode != null || rec.markup_mode != null
        ? normalizePricingMode(rec.pricingMode ?? rec.markup_mode)
        : undefined,
    upstreamUnitMicro:
      rec.upstreamUnitMicro != null || rec.upstream_unit_micro != null
        ? Math.round(asNumber(rec.upstreamUnitMicro ?? rec.upstream_unit_micro))
        : undefined,
    markupRate:
      rec.markupRate != null || rec.markup_rate != null
        ? asNumber(rec.markupRate ?? rec.markup_rate)
        : undefined,
    markupFixedMicro:
      rec.markupFixedMicro != null || rec.markup_fixed_micro != null
        ? Math.round(asNumber(rec.markupFixedMicro ?? rec.markup_fixed_micro))
        : undefined,
    enabled: rec.enabled != null ? asBool(rec.enabled) : undefined,
    note: rec.note != null ? asString(rec.note) : undefined,
  };
}

function normalizeAuditLog(raw: JsonRecord): PriceAuditLog {
  const before = parseSnapshot(raw.before ?? raw.before_json);
  const after = parseSnapshot(raw.after ?? raw.after_json);
  const actionRaw = asString(raw.action, 'update').toLowerCase();
  const action: PriceAuditAction =
    actionRaw === 'create' || actionRaw === 'update' || actionRaw === 'toggle' || actionRaw === 'delete'
      ? actionRaw
      : 'update';

  const upstreamModelId = asString(
    raw.upstreamModelId ?? raw.model_key ?? after?.upstreamModelId ?? before?.upstreamModelId,
    '-',
  );
  const modelName = asString(
    raw.modelName ?? raw.model ?? after?.model ?? before?.model,
    upstreamModelId,
  );

  return {
    id: asString(raw.id, ''),
    ruleId: asString(raw.ruleId ?? raw.rule_id, ''),
    modelName,
    upstreamModelId,
    operator: asString(raw.operator ?? raw.operator_user_id ?? raw.operatorEmail, 'admin'),
    action,
    before,
    after,
    reason: asString(raw.reason ?? raw.note, ''),
    createdAt: asString(raw.createdAt ?? raw.created_at, ''),
  };
}

function serializeRulePayload(payload: Partial<PriceRulePayload>): JsonRecord {
  const body: JsonRecord = {};
  if (payload.capability !== undefined) body.capability = payload.capability;
  if (payload.model !== undefined) {
    body.model = payload.model;
    body.display_name = payload.model;
  }
  if (payload.upstreamModelId !== undefined) {
    body.upstreamModelId = payload.upstreamModelId;
    body.model_key = payload.upstreamModelId;
  }
  if (payload.metric !== undefined) body.metric = payload.metric;
  if (payload.specKey !== undefined) {
    body.specKey = payload.specKey;
    body.spec_key = payload.specKey;
  }
  if (payload.pricingMode !== undefined) {
    body.pricingMode = payload.pricingMode;
    body.markup_mode = payload.pricingMode;
  }
  if (payload.upstreamUnitMicro !== undefined) {
    body.upstreamUnitMicro = Math.round(payload.upstreamUnitMicro);
    body.upstream_unit_micro = Math.round(payload.upstreamUnitMicro);
  }
  if (payload.markupRate !== undefined) {
    body.markupRate = payload.markupRate;
    body.markup_rate = payload.markupRate;
  }
  if (payload.markupFixedMicro !== undefined) {
    body.markupFixedMicro = Math.round(payload.markupFixedMicro);
    body.markup_fixed_micro = Math.round(payload.markupFixedMicro);
  }
  if (payload.enabled !== undefined) body.enabled = payload.enabled;
  if (payload.note !== undefined) body.note = payload.note;
  if (payload.reason !== undefined) body.reason = payload.reason;
  return body;
}

/* ===== 管理员费率管理 API ===== */

export interface AdminPriceListQuery {
  capability?: PriceCapability | 'all';
  enabled?: 'all' | 'enabled' | 'disabled';
  search?: string;
}

export async function listAdminPriceRules(query?: AdminPriceListQuery): Promise<PriceRule[]> {
  const params = new URLSearchParams();
  if (query?.capability && query.capability !== 'all') {
    params.set('capability', query.capability);
  }
  if (query?.enabled === 'enabled') {
    params.set('enabled', '1');
  } else if (query?.enabled === 'disabled') {
    params.set('enabled', '0');
  }
  if (query?.search?.trim()) {
    params.set('keyword', query.search.trim());
  }
  const qs = params.toString();
  const res = await requestJson<unknown>(`/api/billing/admin/prices${qs ? `?${qs}` : ''}`);
  const arr = Array.isArray(res)
    ? res
    : Array.isArray((res as JsonRecord)?.rules)
      ? ((res as JsonRecord).rules as unknown[])
      : Array.isArray((res as JsonRecord)?.items)
        ? ((res as JsonRecord).items as unknown[])
        : [];
  return arr.map((item) => normalizePriceRule((item ?? {}) as JsonRecord));
}

export async function createAdminPriceRule(payload: PriceRulePayload): Promise<PriceRule> {
  const res = await requestJson<JsonRecord>('/api/billing/admin/prices', {
    method: 'POST',
    body: JSON.stringify(serializeRulePayload(payload)),
  });
  const item = (res?.rule ?? res?.item ?? res) as JsonRecord;
  return normalizePriceRule(item);
}

export async function updateAdminPriceRule(
  id: string,
  payload: Partial<PriceRulePayload>,
): Promise<PriceRule> {
  const res = await requestJson<JsonRecord>(`/api/billing/admin/prices/${encodeURIComponent(id)}`, {
    method: 'PUT',
    body: JSON.stringify(serializeRulePayload(payload)),
  });
  const item = (res?.rule ?? res?.item ?? res) as JsonRecord;
  return normalizePriceRule(item);
}

export async function patchAdminPriceRule(
  id: string,
  payload: Partial<PriceRulePayload>,
): Promise<PriceRule> {
  try {
    const res = await requestJson<JsonRecord>(`/api/billing/admin/prices/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(serializeRulePayload(payload)),
    });
    const item = (res?.rule ?? res?.item ?? res) as JsonRecord;
    return normalizePriceRule(item);
  } catch (err) {
    if (err instanceof BillingApiError && (err.status === 404 || err.status === 405)) {
      return updateAdminPriceRule(id, payload);
    }
    throw err;
  }
}

export async function toggleAdminPriceRule(
  id: string,
  enabled: boolean,
  reason?: string,
): Promise<PriceRule> {
  return patchAdminPriceRule(id, { enabled, reason: reason ?? (enabled ? '启用费率规则' : '停用费率规则') });
}

export async function deleteAdminPriceRule(id: string): Promise<void> {
  await requestJson<unknown>(`/api/billing/admin/prices/${encodeURIComponent(id)}`, {
    method: 'DELETE',
  });
}

export async function simulateAdminPrice(req: PriceSimulateRequest): Promise<PriceSimulateResponse> {
  const qty =
    req.metric === 'text_in'
      ? req.inputTokens ?? req.quantity ?? 1
      : req.metric === 'text_out'
        ? req.outputTokens ?? req.quantity ?? 1
        : req.quantity ?? 1;

  const ruleOverride = {
    upstream_unit_micro: Math.round(req.upstreamUnitMicro),
    markup_mode: req.pricingMode,
    markup_rate: req.markupRate,
    markup_fixed_micro: Math.round(req.markupFixedMicro),
  };

  const payload = {
    capability: req.capability,
    model_key: req.upstreamModelId,
    metric: req.metric,
    spec_key: req.specKey ?? 'default',
    qty,
    prompt_tokens: req.inputTokens,
    completion_tokens: req.outputTokens,
    rule_override: ruleOverride,
  };

  let res: JsonRecord;
  try {
    res = await requestJson<JsonRecord>('/api/billing/admin/prices/simulate', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  } catch (err) {
    if (err instanceof BillingApiError && err.status === 404) {
      res = await requestJson<JsonRecord>('/api/billing/admin/prices/preview', {
        method: 'POST',
        body: JSON.stringify(payload),
      });
    } else {
      throw err;
    }
  }

  const body = ((res.result && typeof res.result === 'object' ? res.result : res) ?? {}) as JsonRecord;

  const upstreamCostMicro = Math.round(
    asNumber(body.upstreamCostMicro ?? body.upstream_cost_micro, 0),
  );
  const platformMarkupMicro = Math.round(
    asNumber(body.platformMarkupMicro ?? body.platform_markup_micro ?? body.platform_margin_micro, 0),
  );
  const totalChargeMicro = Math.round(
    asNumber(
      body.totalChargeMicro ?? body.total_charge_micro,
      upstreamCostMicro + platformMarkupMicro,
    ),
  );
  const finalUnitMicro = Math.round(
    asNumber(
      body.finalUnitMicro ?? body.final_unit_micro ?? body.unit_platform_micro,
      computeFinalUnitMicro(
        req.upstreamUnitMicro,
        req.pricingMode,
        req.markupRate,
        req.markupFixedMicro,
      ),
    ),
  );

  return {
    upstreamCostMicro,
    platformMarkupMicro,
    totalChargeMicro,
    finalUnitMicro,
    source: 'server',
  };
}

export async function listAdminPriceAuditLogs(query?: {
  ruleId?: string;
  limit?: number;
}): Promise<PriceAuditLog[]> {
  const params = new URLSearchParams();
  if (query?.ruleId) params.set('rule_id', query.ruleId);
  if (query?.limit) params.set('limit', String(query.limit));
  const qs = params.toString();
  const res = await requestJson<unknown>(`/api/billing/admin/prices/audit${qs ? `?${qs}` : ''}`);
  const arr = Array.isArray(res)
    ? res
    : Array.isArray((res as JsonRecord)?.logs)
      ? ((res as JsonRecord).logs as unknown[])
      : Array.isArray((res as JsonRecord)?.items)
        ? ((res as JsonRecord).items as unknown[])
        : [];
  return arr.map((item) => normalizeAuditLog((item ?? {}) as JsonRecord));
}

/* ===== 用户余额与账单明细 API（供双端统一复用） ===== */

function rangeToFromIso(range?: BillingLedgerQuery['range']): string | null {
  if (!range || range === 'all') return null;
  const now = new Date();
  let start: Date;
  if (range === 'today') {
    start = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0, 0);
  } else if (range === '7d') {
    start = new Date(now.getTime() - 7 * 86_400_000);
  } else {
    start = new Date(now.getTime() - 30 * 86_400_000);
  }
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${start.getUTCFullYear()}-${pad(start.getUTCMonth() + 1)}-${pad(start.getUTCDate())} ${pad(start.getUTCHours())}:${pad(start.getUTCMinutes())}:${pad(start.getUTCSeconds())}`;
}

export async function getBillingMe(): Promise<BillingMeResponse> {
  const res = await requestJson<JsonRecord>('/api/auth/me');
  const userRaw = (res.user ?? null) as JsonRecord | null;
  const walletRaw = (res.wallet ?? res) as JsonRecord;

  return {
    authenticated: asBool(res.authenticated, Boolean(userRaw)),
    user: userRaw
      ? {
          id: asString(userRaw.id),
          email: userRaw.email ? asString(userRaw.email) : undefined,
          name: userRaw.name ? asString(userRaw.name) : undefined,
          role: userRaw.role
            ? asString(userRaw.role)
            : asBool(userRaw.is_admin, false)
              ? 'admin'
              : 'user',
        }
      : null,
    balanceMicro: Math.round(
      asNumber(walletRaw.balanceMicro ?? walletRaw.balance_micro, 0),
    ),
    heldMicro: Math.round(
      asNumber(walletRaw.heldMicro ?? walletRaw.held_micro ?? walletRaw.hold_micro, 0),
    ),
    todaySpentMicro: Math.round(
      asNumber(res.todaySpentMicro ?? res.today_spent_micro, 0),
    ),
    lowBalanceThresholdMicro: Math.round(
      asNumber(res.lowBalanceThresholdMicro ?? res.low_balance_threshold_micro, 2_000_000),
    ),
  };
}

function normalizeLedgerItem(raw: JsonRecord): BillingLedgerItem {
  const statusRaw = asString(raw.status, 'charged').toLowerCase();
  const status: BillingLedgerItem['status'] =
    statusRaw === 'charged' || statusRaw === 'refunded' || statusRaw === 'held' || statusRaw === 'failed'
      ? statusRaw
      : 'charged';
  const clientRaw = asString(raw.clientType ?? raw.client_type, 'web').toLowerCase();
  const clientType: BillingLedgerItem['clientType'] = clientRaw === 'desktop' ? 'desktop' : 'web';
  const capability = normalizeCapability(raw.capability ?? raw.cap);
  const qty = asNumber(raw.qty, 0);
  const specKey = asString(raw.spec_key ?? raw.specKey, '');
  const fallbackUsage =
    qty > 0
      ? capability === 'image'
        ? `${qty} 张${specKey && specKey !== 'default' ? ` (${specKey})` : ''}`
        : capability === 'video'
          ? `${qty} 秒${specKey && specKey !== 'default' ? ` (${specKey})` : ''}`
          : `${qty}${specKey && specKey !== 'default' ? ` (${specKey})` : ''}`
      : '-';

  return {
    id: asString(raw.id),
    createdAt: asString(raw.createdAt ?? raw.created_at),
    capability,
    model: asString(raw.model ?? raw.model_key, '-'),
    upstreamModelId: raw.upstreamModelId ? asString(raw.upstreamModelId) : undefined,
    projectName:
      raw.projectName || raw.project_name || raw.project_id
        ? asString(raw.projectName ?? raw.project_name ?? raw.project_id)
        : undefined,
    taskName: raw.taskName || raw.task_name ? asString(raw.taskName ?? raw.task_name) : undefined,
    clientType,
    usageText: asString(raw.usageText ?? raw.usage_text, fallbackUsage),
    upstreamCostMicro: Math.round(asNumber(raw.upstreamCostMicro ?? raw.upstream_cost_micro, 0)),
    platformMarkupMicro: Math.round(
      asNumber(raw.platformMarkupMicro ?? raw.platform_markup_micro, 0),
    ),
    totalChargeMicro: Math.round(asNumber(raw.totalChargeMicro ?? raw.total_charge_micro, 0)),
    status,
    traceId: raw.traceId || raw.trace_id ? asString(raw.traceId ?? raw.trace_id) : undefined,
  };
}

export async function getBillingLedger(query?: BillingLedgerQuery): Promise<BillingLedgerResponse> {
  const params = new URLSearchParams();
  const from = rangeToFromIso(query?.range);
  if (from) params.set('from', from);
  if (query?.capability && query.capability !== 'all') params.set('capability', query.capability);
  if (query?.clientType && query.clientType !== 'all') params.set('client_type', query.clientType);
  if (query?.status && query.status !== 'all') params.set('status', query.status);
  if (query?.search?.trim()) params.set('model', query.search.trim());
  if (query?.limit != null) params.set('limit', String(query.limit));
  if (query?.offset != null) params.set('offset', String(query.offset));

  const qs = params.toString();
  const res = await requestJson<JsonRecord>(`/api/billing/details${qs ? `?${qs}` : ''}`);
  const itemsRaw = Array.isArray(res.items) ? (res.items as JsonRecord[]) : [];
  const items = itemsRaw.map(normalizeLedgerItem);
  const summaryRaw = (res.summary ?? {}) as JsonRecord;
  const refundedCount = items.filter((i) => i.status === 'refunded').length;
  const successCount = items.filter((i) => i.status === 'charged').length;

  return {
    items,
    total: Math.round(asNumber(res.total ?? summaryRaw.total_count, items.length)),
    summary: {
      totalSpentMicro: Math.round(
        asNumber(summaryRaw.totalSpentMicro ?? summaryRaw.total_spent_micro ?? summaryRaw.total_charge_micro, 0),
      ),
      successCount: Math.round(asNumber(summaryRaw.successCount ?? summaryRaw.success_count, successCount)),
      refundedCount: Math.round(asNumber(summaryRaw.refundedCount ?? summaryRaw.refunded_count, refundedCount)),
    },
  };
}
