import {
  AdminOrderItem,
  AdminOrderReconcileResult,
  AdminOrdersQuery,
  AdminOrdersResponse,
  AdminOrderStatus,
  AdminUsageItem,
  AdminUsageQuery,
  AdminUsageResponse,
  AdminUserItem,
  AdminUsersQuery,
  AdminUsersResponse,
  BillingLedgerItem,
  BillingLedgerQuery,
  BillingLedgerResponse,
  BillingMeResponse,
  BillingUserRole,
  BulkMarkupRequest,
  BulkMarkupResponse,
  centsToMicro,
  computeFinalUnitMicro,
  creditsToMicro,
  DEFAULT_METRIC_BY_CAPABILITY,
  getProviderKindLabel,
  normalizeProviderKind,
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
  ResetRecommendedRequest,
  ResetRecommendedResponse,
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
    s === 'audio_char' ||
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
      : creditsToMicro(
          asNumber(
            raw.upstreamUnitCredits ??
              raw.upstream_unit_credits ??
              raw.upstreamUnitPrice ??
              raw.upstream_unit_price,
            0,
          ),
        );

  const markupRate = asNumber(raw.markupRate ?? raw.markup_rate, 0);

  const markupFixedMicro =
    raw.markupFixedMicro != null || raw.markup_fixed_micro != null
      ? Math.round(asNumber(raw.markupFixedMicro ?? raw.markup_fixed_micro, 0))
      : creditsToMicro(
          asNumber(
            raw.markupFixedCredits ??
              raw.markup_fixed_credits ??
              raw.markupFixed ??
              raw.markup_fixed,
            0,
          ),
        );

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
  const providerKind = normalizeProviderKind(asString(raw.providerKind ?? raw.provider_kind, ''), '*');

  return {
    id: asString(raw.id, ''),
    capability,
    providerKind,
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
    providerKind:
      rec.providerKind != null || rec.provider_kind != null
        ? normalizeProviderKind(asString(rec.providerKind ?? rec.provider_kind, ''), '*')
        : undefined,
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
  if (payload.providerKind !== undefined) {
    const normalizedProvider = normalizeProviderKind(payload.providerKind, '*');
    body.providerKind = normalizedProvider;
    body.provider_kind = normalizedProvider;
  }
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
  providerKind?: string;
  enabled?: 'all' | 'enabled' | 'disabled';
  search?: string;
}

export async function listAdminPriceRules(query?: AdminPriceListQuery): Promise<PriceRule[]> {
  const params = new URLSearchParams();
  if (query?.capability && query.capability !== 'all') {
    params.set('capability', query.capability);
  }
  const providerKind = query?.providerKind?.trim();
  if (providerKind && providerKind !== 'all') {
    params.set('providerKind', providerKind);
    params.set('provider_kind', providerKind);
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
  const normalizedPayload: PriceRulePayload = {
    ...payload,
    providerKind: normalizeProviderKind(payload.providerKind, '*'),
  };
  const res = await requestJson<JsonRecord>('/api/billing/admin/prices', {
    method: 'POST',
    body: JSON.stringify(serializeRulePayload(normalizedPayload)),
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

  const normalizedProvider = req.providerKind?.trim()
    ? normalizeProviderKind(req.providerKind, '*')
    : undefined;

  const ruleOverride: JsonRecord = {
    upstream_unit_micro: Math.round(req.upstreamUnitMicro),
    markup_mode: req.pricingMode,
    markup_rate: req.markupRate,
    markup_fixed_micro: Math.round(req.markupFixedMicro),
  };
  if (normalizedProvider) {
    ruleOverride.providerKind = normalizedProvider;
    ruleOverride.provider_kind = normalizedProvider;
  }

  const payload: JsonRecord = {
    capability: req.capability,
    model_key: req.upstreamModelId,
    metric: req.metric,
    spec_key: req.specKey ?? 'default',
    qty,
    prompt_tokens: req.inputTokens,
    completion_tokens: req.outputTokens,
    rule_override: ruleOverride,
  };
  if (normalizedProvider) {
    payload.providerKind = normalizedProvider;
    payload.provider_kind = normalizedProvider;
  }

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

export async function bulkUpdateAdminPricingMarkup(
  req: BulkMarkupRequest,
): Promise<BulkMarkupResponse> {
  const safeMult = Number(req.multiplier);
  if (!Number.isFinite(safeMult) || safeMult <= 0) {
    throw new BillingApiError('请输入有效的倍率数值', 400, 'INVALID_MULTIPLIER');
  }
  const markupRate = Math.max(0, Math.round((safeMult - 1) * 1_000_000) / 1_000_000);
  const markupPct =
    req.markupPct !== undefined && Number.isFinite(req.markupPct)
      ? Math.round(req.markupPct * 100) / 100
      : Math.round((safeMult - 1) * 10000) / 100;

  const payload: JsonRecord = {
    multiplier: safeMult,
    markup_multiplier: safeMult,
    markupPct,
    markup_pct: markupPct,
    markupRate,
    markup_rate: markupRate,
  };
  const providerKind = req.providerKind?.trim();
  if (providerKind && providerKind !== 'all') {
    const normalizedProvider = normalizeProviderKind(providerKind, '*');
    payload.providerKind = normalizedProvider;
    payload.provider_kind = normalizedProvider;
  }
  if (req.reason?.trim()) {
    payload.reason = req.reason.trim();
  }

  const res = await requestJson<JsonRecord>('/api/billing/admin/pricing/bulk-markup', {
    method: 'POST',
    body: JSON.stringify(payload),
  });

  const rawRules = Array.isArray(res?.rules)
    ? (res.rules as unknown[])
    : Array.isArray(res?.items)
      ? (res.items as unknown[])
      : undefined;
  const rules = rawRules
    ? rawRules.map((item) => normalizePriceRule((item ?? {}) as JsonRecord))
    : undefined;

  const updatedCount = Math.round(
    asNumber(
      res?.updatedCount ??
        res?.updated_count ??
        res?.updated ??
        res?.affected ??
        res?.changes ??
        res?.count,
      rules ? rules.length : 0,
    ),
  );
  const finalMult = asNumber(res?.multiplier ?? res?.markup_multiplier, safeMult);
  const finalPct = asNumber(
    res?.markupPct ?? res?.markup_pct,
    Math.round((finalMult - 1) * 10000) / 100,
  );
  const finalRate = asNumber(res?.markupRate ?? res?.markup_rate, Math.max(0, finalMult - 1));
  const scopeLabel =
    providerKind && providerKind !== 'all'
      ? `渠道「${getProviderKindLabel(providerKind)}」`
      : '全局';
  const defaultMsg =
    updatedCount > 0
      ? `${scopeLabel}倍率已调整为 ${finalMult.toFixed(2)}x（+${finalPct}%），共更新 ${updatedCount} 条规则，免重启热生效`
      : `${scopeLabel}倍率已调整为 ${finalMult.toFixed(2)}x（+${finalPct}%），免重启热生效`;

  return {
    ok: asBool(res?.ok, true),
    updatedCount,
    multiplier: finalMult,
    markupPct: finalPct,
    markupRate: finalRate,
    message: asString(res?.message ?? res?.detail, defaultMsg),
    rules,
  };
}

export const bulkUpdateMarkup = bulkUpdateAdminPricingMarkup;

export async function resetRecommendedAdminPricing(
  req?: ResetRecommendedRequest,
): Promise<ResetRecommendedResponse> {
  const payload: JsonRecord = {
    reason: req?.reason?.trim() || '一键恢复推荐 1.20x 费率模板',
  };

  const res = await requestJson<JsonRecord>('/api/billing/admin/pricing/reset-recommended', {
    method: 'POST',
    body: JSON.stringify(payload),
  });

  const rawRules = Array.isArray(res?.rules)
    ? (res.rules as unknown[])
    : Array.isArray(res?.items)
      ? (res.items as unknown[])
      : undefined;
  const rules = rawRules
    ? rawRules.map((item) => normalizePriceRule((item ?? {}) as JsonRecord))
    : undefined;

  const updatedCount = Math.round(
    asNumber(
      res?.updatedCount ??
        res?.updated_count ??
        res?.resetCount ??
        res?.reset_count ??
        res?.totalCount ??
        res?.total_count ??
        res?.updated ??
        res?.count,
      rules ? rules.length : 0,
    ),
  );
  const createdCount =
    res?.createdCount != null || res?.created_count != null || res?.insertedCount != null || res?.inserted_count != null
      ? Math.round(
          asNumber(
            res?.createdCount ?? res?.created_count ?? res?.insertedCount ?? res?.inserted_count,
            0,
          ),
        )
      : undefined;
  const multiplier = asNumber(res?.multiplier ?? res?.markup_multiplier, 1.2);
  const defaultMsg =
    updatedCount > 0
      ? `已恢复推荐 ${multiplier.toFixed(2)}x 费率模板（共生效 ${updatedCount} 条规则），免重启热生效`
      : `已恢复推荐 ${multiplier.toFixed(2)}x 费率模板，免重启热生效`;

  return {
    ok: asBool(res?.ok, true),
    updatedCount,
    createdCount,
    multiplier,
    message: asString(res?.message ?? res?.detail, defaultMsg),
    rules,
  };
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

function resolveAdminFlag(userRaw?: JsonRecord | null, topRaw?: JsonRecord | null): boolean {
  const inspect = (obj?: JsonRecord | null): boolean | undefined => {
    if (!obj) return undefined;
    if (typeof obj.role === 'string' && obj.role.trim()) {
      const r = obj.role.trim().toLowerCase();
      if (r === 'admin') return true;
      if (r === 'member' || r === 'user') {
        if (obj.isAdmin === true || obj.is_admin === true || obj.is_admin === 1) return true;
        return false;
      }
    }
    if (typeof obj.isAdmin === 'boolean') return obj.isAdmin;
    if (typeof obj.is_admin === 'boolean') return obj.is_admin;
    if (typeof obj.is_admin === 'number') return obj.is_admin !== 0;
    return undefined;
  };
  const fromUser = inspect(userRaw);
  if (fromUser !== undefined) return fromUser;
  const fromTop = inspect(topRaw);
  if (fromTop !== undefined) return fromTop;
  return false;
}

export async function getBillingMe(): Promise<BillingMeResponse> {
  const res = await requestJson<JsonRecord>('/api/auth/me');
  const userRaw = (res.user ?? null) as JsonRecord | null;
  const walletRaw = (res.wallet ?? res) as JsonRecord;
  const isAdmin = resolveAdminFlag(userRaw, res);
  const role: BillingUserRole = isAdmin ? 'admin' : 'member';

  return {
    authenticated: asBool(res.authenticated, Boolean(userRaw)),
    user: userRaw
      ? {
          id: asString(userRaw.id),
          email: userRaw.email ? asString(userRaw.email) : undefined,
          name: userRaw.name ? asString(userRaw.name) : undefined,
          role,
          isAdmin,
          is_admin: isAdmin,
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

  const rawProvider = asString(
    raw.providerKind ?? raw.provider_kind ?? raw.provider,
    '',
  ).trim();

  return {
    id: asString(raw.id),
    createdAt: asString(raw.createdAt ?? raw.created_at),
    capability,
    providerKind: rawProvider || undefined,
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

/* ===== 管理员全平台消费账单 / 支付订单 / 会员余额 API（P1） ===== */

function extractMoneyMicro(
  raw: JsonRecord,
  microKeys: string[],
  centsKeys: string[],
  yuanKeys: string[],
  fallback = 0,
): number {
  for (const k of microKeys) {
    if (raw[k] != null && raw[k] !== '') return Math.round(asNumber(raw[k], fallback));
  }
  for (const k of centsKeys) {
    if (raw[k] != null && raw[k] !== '') return centsToMicro(asNumber(raw[k], 0));
  }
  for (const k of yuanKeys) {
    if (raw[k] != null && raw[k] !== '') return yuanToMicro(asNumber(raw[k], 0));
  }
  return fallback;
}

function formatUsageFallback(raw: JsonRecord, capability: PriceCapability): string {
  const metaRaw = raw.meta ?? raw.meta_json;
  let meta: JsonRecord = {};
  if (metaRaw && typeof metaRaw === 'object') {
    meta = metaRaw as JsonRecord;
  } else if (typeof metaRaw === 'string' && metaRaw.trim()) {
    try {
      const parsed = JSON.parse(metaRaw);
      if (parsed && typeof parsed === 'object') meta = parsed as JsonRecord;
    } catch {
      /* ignore */
    }
  }
  const inTok = asNumber(raw.prompt_tokens ?? raw.input_tokens ?? meta.prompt_tokens ?? meta.input_tokens, 0);
  const outTok = asNumber(raw.completion_tokens ?? raw.output_tokens ?? meta.completion_tokens ?? meta.output_tokens, 0);
  if (inTok > 0 || outTok > 0) {
    return `${Math.round(inTok).toLocaleString()} in / ${Math.round(outTok).toLocaleString()} out`;
  }
  const qty = asNumber(raw.qty ?? raw.quantity ?? meta.qty ?? meta.quantity, 0);
  const specKey = asString(raw.specKey ?? raw.spec_key ?? meta.spec_key, '');
  const specSuffix = specKey && specKey !== 'default' ? ` (${specKey})` : '';
  if (qty > 0) {
    if (capability === 'image') return `${qty} 张${specSuffix}`;
    if (capability === 'video') return `${qty} 秒${specSuffix}`;
    if (capability === 'audio') {
      const metric = asString(raw.metric ?? meta.metric, '').toLowerCase();
      if (metric === 'audio_char') return `${qty} 字符${specSuffix}`;
      if (metric === 'request') return `${qty} 次${specSuffix}`;
      return `${qty} 千字${specSuffix}`;
    }
    return `${qty}${specSuffix}`;
  }
  return '-';
}

function normalizeAdminUsageItem(raw: JsonRecord): AdminUsageItem {
  const statusRaw = asString(raw.status, 'charged').toLowerCase();
  const status: AdminUsageItem['status'] =
    statusRaw === 'charged' || statusRaw === 'refunded' || statusRaw === 'held' || statusRaw === 'failed'
      ? statusRaw
      : statusRaw === 'refund' || statusRaw === 'released'
        ? 'refunded'
        : 'charged';
  const clientRaw = asString(raw.clientType ?? raw.client_type, 'web').toLowerCase();
  const clientType: AdminUsageItem['clientType'] = clientRaw === 'desktop' ? 'desktop' : 'web';
  const capability = normalizeCapability(raw.capability ?? raw.cap);

  const upstreamCostMicro = extractMoneyMicro(
    raw,
    ['upstreamCostMicro', 'upstream_cost_micro', 'costMicro', 'cost_micro'],
    ['upstreamCostCents', 'upstream_cost_cents', 'costCents', 'cost_cents'],
    ['upstreamCostYuan', 'upstream_cost_yuan', 'costYuan', 'cost_yuan'],
    0,
  );
  const totalChargeMicro = extractMoneyMicro(
    raw,
    ['totalChargeMicro', 'total_charge_micro', 'revenueMicro', 'revenue_micro', 'chargeMicro', 'charge_micro', 'amountMicro', 'amount_micro'],
    ['totalChargeCents', 'total_charge_cents', 'revenueCents', 'revenue_cents'],
    ['totalChargeYuan', 'total_charge_yuan', 'revenueYuan', 'revenue_yuan'],
    0,
  );
  const platformProfitMicro = extractMoneyMicro(
    raw,
    ['platformProfitMicro', 'platform_profit_micro', 'platformMarkupMicro', 'platform_markup_micro', 'profitMicro', 'profit_micro', 'marginMicro', 'margin_micro'],
    ['platformProfitCents', 'platform_profit_cents', 'profitCents', 'profit_cents'],
    ['platformProfitYuan', 'platform_profit_yuan', 'profitYuan', 'profit_yuan'],
    totalChargeMicro - upstreamCostMicro,
  );

  const rawProvider = asString(
    raw.providerKind ?? raw.provider_kind ?? raw.provider,
    '',
  ).trim();

  return {
    id: asString(raw.id, ''),
    createdAt: asString(raw.createdAt ?? raw.created_at, ''),
    userId: asString(raw.userId ?? raw.user_id, ''),
    userEmail: asString(raw.userEmail ?? raw.user_email ?? raw.email, '-'),
    capability,
    providerKind: rawProvider || undefined,
    model: asString(raw.model ?? raw.modelName ?? raw.model_name ?? raw.model_key ?? raw.modelKey, '-'),
    upstreamModelId:
      raw.upstreamModelId || raw.upstream_model_id
        ? asString(raw.upstreamModelId ?? raw.upstream_model_id)
        : undefined,
    usageText: asString(
      raw.usageText ?? raw.usage_text ?? raw.usageSummary ?? raw.usage_summary,
      formatUsageFallback(raw, capability),
    ),
    upstreamCostMicro,
    platformProfitMicro,
    totalChargeMicro,
    status,
    clientType,
    projectName:
      raw.projectName || raw.project_name || raw.projectId || raw.project_id
        ? asString(raw.projectName ?? raw.project_name ?? raw.projectId ?? raw.project_id)
        : undefined,
    traceId:
      raw.traceId || raw.trace_id || raw.requestId || raw.request_id
        ? asString(raw.traceId ?? raw.trace_id ?? raw.requestId ?? raw.request_id)
        : undefined,
  };
}

export async function listAdminUsage(query?: AdminUsageQuery): Promise<AdminUsageResponse> {
  const params = new URLSearchParams();
  if (query?.keyword?.trim()) params.set('keyword', query.keyword.trim());
  if (query?.userId?.trim()) params.set('userId', query.userId.trim());
  if (query?.model?.trim()) params.set('model', query.model.trim());
  const providerKind = query?.providerKind?.trim();
  if (providerKind && providerKind !== 'all') {
    params.set('providerKind', providerKind);
    params.set('provider_kind', providerKind);
  }
  if (query?.capability && query.capability !== 'all') params.set('capability', query.capability);
  if (query?.status && query.status !== 'all') params.set('status', query.status);
  if (query?.from?.trim()) params.set('from', query.from.trim());
  if (query?.to?.trim()) params.set('to', query.to.trim());
  if (query?.limit != null) params.set('limit', String(query.limit));
  if (query?.offset != null) params.set('offset', String(query.offset));

  const qs = params.toString();
  const res = await requestJson<JsonRecord>(`/api/billing/admin/usage${qs ? `?${qs}` : ''}`);
  const rawList = Array.isArray(res.items)
    ? (res.items as JsonRecord[])
    : Array.isArray(res.rows)
      ? (res.rows as JsonRecord[])
      : [];
  const items = rawList.map(normalizeAdminUsageItem);
  const summaryRaw = (res.summary ?? {}) as JsonRecord;

  const fallbackRevenue = items
    .filter((i) => i.status === 'charged')
    .reduce((acc, i) => acc + i.totalChargeMicro, 0);
  const fallbackCost = items
    .filter((i) => i.status === 'charged')
    .reduce((acc, i) => acc + i.upstreamCostMicro, 0);
  const fallbackProfit = items
    .filter((i) => i.status === 'charged')
    .reduce((acc, i) => acc + i.platformProfitMicro, 0);

  const totalRevenueMicro = extractMoneyMicro(
    summaryRaw,
    ['totalRevenueMicro', 'total_revenue_micro', 'totalChargeMicro', 'total_charge_micro', 'totalSpentMicro', 'total_spent_micro'],
    ['totalRevenueCents', 'total_revenue_cents'],
    ['totalRevenueYuan', 'total_revenue_yuan'],
    fallbackRevenue,
  );
  const totalCostMicro = extractMoneyMicro(
    summaryRaw,
    ['totalCostMicro', 'total_cost_micro', 'totalUpstreamCostMicro', 'total_upstream_cost_micro'],
    ['totalCostCents', 'total_cost_cents'],
    ['totalCostYuan', 'total_cost_yuan'],
    fallbackCost,
  );
  const totalProfitMicro = extractMoneyMicro(
    summaryRaw,
    ['totalProfitMicro', 'total_profit_micro', 'totalMarkupMicro', 'total_markup_micro', 'totalMarginMicro', 'total_margin_micro'],
    ['totalProfitCents', 'total_profit_cents'],
    ['totalProfitYuan', 'total_profit_yuan'],
    totalRevenueMicro - totalCostMicro || fallbackProfit,
  );

  const total = Math.round(
    asNumber(res.total ?? summaryRaw.totalCalls ?? summaryRaw.total_calls ?? summaryRaw.totalCount ?? summaryRaw.total_count, items.length),
  );
  const totalCalls = Math.round(
    asNumber(summaryRaw.totalCalls ?? summaryRaw.total_calls ?? summaryRaw.totalCount ?? summaryRaw.total_count, total),
  );
  const refundedCount = Math.round(
    asNumber(
      summaryRaw.refundedCount ?? summaryRaw.refunded_count,
      items.filter((i) => i.status === 'refunded').length,
    ),
  );
  const chargedCount = Math.round(
    asNumber(
      summaryRaw.chargedCount ?? summaryRaw.charged_count ?? summaryRaw.successCount ?? summaryRaw.success_count,
      items.filter((i) => i.status === 'charged').length,
    ),
  );
  const heldCount = Math.round(
    asNumber(
      summaryRaw.heldCount ?? summaryRaw.held_count,
      items.filter((i) => i.status === 'held').length,
    ),
  );

  return {
    items,
    total,
    summary: {
      totalCostMicro,
      totalProfitMicro,
      totalRevenueMicro,
      totalCalls,
      chargedCount,
      refundedCount,
      heldCount,
    },
  };
}

function normalizeAdminOrderItem(raw: JsonRecord): AdminOrderItem {
  const tradeOrderId = asString(
    raw.tradeOrderId ?? raw.trade_order_id ?? raw.orderNo ?? raw.order_no ?? raw.outTradeNo ?? raw.out_trade_no ?? raw.id,
    '-',
  );
  const id = asString(raw.id ?? raw.orderId ?? raw.order_id, tradeOrderId);
  const providerOrderId = asString(
    raw.providerOrderId ??
      raw.provider_order_id ??
      raw.openOrderId ??
      raw.open_order_id ??
      raw.transactionId ??
      raw.transaction_id ??
      raw.xunhupayOrderId ??
      raw.xunhupay_order_id ??
      raw.channelTradeNo ??
      raw.channel_trade_no,
    '',
  );

  const amountMicro = extractMoneyMicro(
    raw,
    ['amountMicro', 'amount_micro', 'paidMicro', 'paid_micro', 'totalFeeMicro', 'total_fee_micro'],
    ['amountCents', 'amount_cents', 'totalFeeCents', 'total_fee_cents', 'priceCents', 'price_cents'],
    ['amountYuan', 'amount_yuan', 'amountCny', 'amount_cny', 'priceCny', 'price_cny', 'totalFee', 'total_fee', 'amount'],
    0,
  );
  const creditsMicro = extractMoneyMicro(
    raw,
    ['creditsMicro', 'credits_micro', 'grantedMicro', 'granted_micro', 'creditMicro', 'credit_micro'],
    [],
    ['credits', 'creditsTotal', 'credits_total', 'grantedCredits', 'granted_credits'],
    amountMicro,
  );

  const statusRaw = asString(raw.status, 'pending').toLowerCase();
  const status: AdminOrderStatus = statusRaw || 'pending';

  return {
    id,
    tradeOrderId,
    providerOrderId,
    userId: asString(raw.userId ?? raw.user_id, ''),
    userEmail: asString(raw.userEmail ?? raw.user_email ?? raw.email, '-'),
    packId: raw.packId || raw.pack_id ? asString(raw.packId ?? raw.pack_id) : undefined,
    packTitle: asString(raw.packTitle ?? raw.pack_title ?? raw.packName ?? raw.pack_name ?? raw.title, '余额充值'),
    amountMicro,
    creditsMicro,
    status,
    channel: asString(raw.channel ?? raw.provider ?? raw.payChannel ?? raw.pay_channel, '虎皮椒'),
    createdAt: asString(raw.createdAt ?? raw.created_at, ''),
    paidAt: asString(raw.paidAt ?? raw.paid_at ?? raw.callbackAt ?? raw.callback_at, ''),
    note:
      raw.note || raw.errorMessage || raw.error_message || raw.failReason || raw.fail_reason
        ? asString(raw.note ?? raw.errorMessage ?? raw.error_message ?? raw.failReason ?? raw.fail_reason)
        : undefined,
  };
}

export async function listAdminOrders(query?: AdminOrdersQuery): Promise<AdminOrdersResponse> {
  const params = new URLSearchParams();
  if (query?.keyword?.trim()) params.set('keyword', query.keyword.trim());
  if (query?.status && query.status !== 'all') params.set('status', query.status);
  if (query?.from?.trim()) params.set('from', query.from.trim());
  if (query?.to?.trim()) params.set('to', query.to.trim());
  if (query?.limit != null) params.set('limit', String(query.limit));
  if (query?.offset != null) params.set('offset', String(query.offset));

  const qs = params.toString();
  const res = await requestJson<JsonRecord>(`/api/billing/admin/orders${qs ? `?${qs}` : ''}`);
  const rawList = Array.isArray(res.items)
    ? (res.items as JsonRecord[])
    : Array.isArray(res.orders)
      ? (res.orders as JsonRecord[])
      : Array.isArray(res.rows)
        ? (res.rows as JsonRecord[])
        : [];
  const items = rawList.map(normalizeAdminOrderItem);
  const summaryRaw = (res.summary ?? {}) as JsonRecord;

  const fallbackPaidMicro = items
    .filter((o) => o.status === 'paid')
    .reduce((acc, o) => acc + o.amountMicro, 0);

  const totalPaidMicro = extractMoneyMicro(
    summaryRaw,
    ['totalPaidMicro', 'total_paid_micro', 'paidAmountMicro', 'paid_amount_micro'],
    ['totalPaidCents', 'total_paid_cents', 'paidAmountCents', 'paid_amount_cents'],
    ['totalPaidYuan', 'total_paid_yuan', 'totalPaidCny', 'total_paid_cny'],
    fallbackPaidMicro,
  );
  const total = Math.round(
    asNumber(res.total ?? summaryRaw.totalCount ?? summaryRaw.total_count, items.length),
  );
  const paidCount = Math.round(
    asNumber(summaryRaw.paidCount ?? summaryRaw.paid_count, items.filter((o) => o.status === 'paid').length),
  );
  const pendingCount = Math.round(
    asNumber(summaryRaw.pendingCount ?? summaryRaw.pending_count, items.filter((o) => o.status === 'pending').length),
  );
  const failedCount = Math.round(
    asNumber(
      summaryRaw.failedCount ?? summaryRaw.failed_count,
      items.filter((o) => o.status === 'failed' || o.status === 'error').length,
    ),
  );
  const closedCount = Math.round(
    asNumber(summaryRaw.closedCount ?? summaryRaw.closed_count, items.filter((o) => o.status === 'closed').length),
  );

  return {
    items,
    total,
    summary: {
      totalPaidMicro,
      paidCount,
      pendingCount,
      failedCount,
      closedCount,
      totalCount: total,
    },
  };
}

export async function reconcileAdminOrder(orderId: string): Promise<AdminOrderReconcileResult> {
  const res = await requestJson<JsonRecord>(
    `/api/billing/admin/orders/${encodeURIComponent(orderId)}/reconcile`,
    { method: 'POST' },
  );
  const orderRaw = (res.order && typeof res.order === 'object' ? res.order : null) as JsonRecord | null;
  const order = orderRaw ? normalizeAdminOrderItem(orderRaw) : undefined;
  const status = asString(res.status ?? order?.status, 'pending').toLowerCase();
  const message = asString(
    res.message ?? res.detail,
    status === 'paid' ? '已核验支付成功并完成补账' : `查单完成，当前状态：${status}`,
  );
  return {
    ok: asBool(res.ok, true),
    orderId: asString(res.orderId ?? res.order_id ?? order?.id, orderId),
    status,
    message,
    credited: res.credited != null ? asBool(res.credited, false) : undefined,
    order,
  };
}

function normalizeAdminUserItem(raw: JsonRecord): AdminUserItem {
  const isAdmin = resolveAdminFlag(raw);
  const role: BillingUserRole = isAdmin ? 'admin' : 'member';
  const balanceMicro = extractMoneyMicro(
    raw,
    ['balanceMicro', 'balance_micro', 'availableMicro', 'available_micro', 'walletBalanceMicro', 'wallet_balance_micro'],
    ['balanceCents', 'balance_cents'],
    ['availableCredits', 'available_credits', 'credits', 'balanceYuan', 'balance_yuan'],
    0,
  );
  const heldMicro = extractMoneyMicro(
    raw,
    ['heldMicro', 'held_micro', 'holdMicro', 'hold_micro'],
    [],
    ['holdCredits', 'hold_credits'],
    0,
  );
  const totalRechargedMicro = extractMoneyMicro(
    raw,
    ['totalRechargedMicro', 'total_recharged_micro', 'rechargedMicro', 'recharged_micro', 'totalTopupMicro', 'total_topup_micro'],
    ['totalRechargedCents', 'total_recharged_cents'],
    ['rechargedCredits', 'recharged_credits', 'totalRechargedYuan', 'total_recharged_yuan'],
    0,
  );
  const totalSpentMicro = extractMoneyMicro(
    raw,
    ['totalSpentMicro', 'total_spent_micro', 'consumedMicro', 'consumed_micro', 'totalConsumedMicro', 'total_consumed_micro'],
    ['totalSpentCents', 'total_spent_cents'],
    ['consumedCredits', 'consumed_credits', 'totalSpentYuan', 'total_spent_yuan'],
    0,
  );

  return {
    id: asString(raw.id ?? raw.userId ?? raw.user_id, ''),
    email: asString(raw.email, '-'),
    role,
    isAdmin,
    emailVerified: asBool(raw.emailVerified ?? raw.email_verified, false),
    balanceMicro,
    heldMicro,
    totalRechargedMicro,
    totalSpentMicro,
    createdAt: asString(raw.createdAt ?? raw.created_at, ''),
    lastActiveAt: asString(
      raw.lastActiveAt ?? raw.last_active_at ?? raw.lastLoginAt ?? raw.last_login_at ?? raw.updatedAt ?? raw.updated_at,
      '',
    ),
  };
}

export async function listAdminUsers(query?: AdminUsersQuery): Promise<AdminUsersResponse> {
  const params = new URLSearchParams();
  if (query?.keyword?.trim()) params.set('keyword', query.keyword.trim());
  if (query?.role && query.role !== 'all') params.set('role', query.role);
  if (query?.limit != null) params.set('limit', String(query.limit));
  if (query?.offset != null) params.set('offset', String(query.offset));

  const qs = params.toString();
  const res = await requestJson<JsonRecord>(`/api/billing/admin/users${qs ? `?${qs}` : ''}`);
  const rawList = Array.isArray(res.items)
    ? (res.items as JsonRecord[])
    : Array.isArray(res.users)
      ? (res.users as JsonRecord[])
      : Array.isArray(res.rows)
        ? (res.rows as JsonRecord[])
        : [];
  const items = rawList.map(normalizeAdminUserItem);
  const summaryRaw = (res.summary ?? {}) as JsonRecord;

  const total = Math.round(
    asNumber(res.total ?? summaryRaw.totalUsers ?? summaryRaw.total_users, items.length),
  );
  const totalUsers = Math.round(
    asNumber(summaryRaw.totalUsers ?? summaryRaw.total_users, total),
  );
  const adminCount = Math.round(
    asNumber(summaryRaw.adminCount ?? summaryRaw.admin_count, items.filter((u) => u.isAdmin).length),
  );
  const memberCount = Math.round(
    asNumber(summaryRaw.memberCount ?? summaryRaw.member_count, Math.max(0, totalUsers - adminCount)),
  );
  const totalBalanceMicro = extractMoneyMicro(
    summaryRaw,
    ['totalBalanceMicro', 'total_balance_micro'],
    ['totalBalanceCents', 'total_balance_cents'],
    ['totalBalanceYuan', 'total_balance_yuan', 'totalCredits', 'total_credits'],
    items.reduce((acc, u) => acc + u.balanceMicro, 0),
  );
  const totalRechargedMicro = extractMoneyMicro(
    summaryRaw,
    ['totalRechargedMicro', 'total_recharged_micro'],
    ['totalRechargedCents', 'total_recharged_cents'],
    ['totalRechargedYuan', 'total_recharged_yuan'],
    items.reduce((acc, u) => acc + u.totalRechargedMicro, 0),
  );
  const totalSpentMicro = extractMoneyMicro(
    summaryRaw,
    ['totalSpentMicro', 'total_spent_micro'],
    ['totalSpentCents', 'total_spent_cents'],
    ['totalSpentYuan', 'total_spent_yuan'],
    items.reduce((acc, u) => acc + u.totalSpentMicro, 0),
  );

  return {
    items,
    total,
    summary: {
      totalUsers,
      adminCount,
      memberCount,
      totalBalanceMicro,
      totalRechargedMicro,
      totalSpentMicro,
    },
  };
}
