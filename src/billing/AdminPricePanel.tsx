import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Calculator,
  History,
  Loader2,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  ShieldAlert,
  SlidersHorizontal,
  Trash2,
  X,
} from 'lucide-react';
import {
  BillingApiError,
  bulkUpdateAdminPricingMarkup,
  createAdminPriceRule,
  deleteAdminPriceRule,
  listAdminPriceAuditLogs,
  listAdminPriceRules,
  resetRecommendedAdminPricing,
  simulateAdminPrice,
  toggleAdminPriceRule,
  updateAdminPriceRule,
} from './billingApi';
import {
  CAPABILITY_LABELS,
  CAPABILITY_TAB_LABELS,
  CNY_PER_CREDIT,
  computeEffectiveMultiplier,
  computeFinalUnitMicro,
  computeLocalSimulation,
  creditsToMicro,
  DEFAULT_METRIC_BY_CAPABILITY,
  formatCreditsMicro,
  formatMarkupRate,
  formatMultiplier,
  getProviderKindBadgeTone,
  getProviderKindLabel,
  isBelowLossRedline,
  LOSS_REDLINE_WARNING_TEXT,
  METRIC_UNIT_LABELS,
  microToCreditsInput,
  normalizeProviderKind,
  PriceAuditAction,
  PriceAuditLog,
  PriceAuditSnapshot,
  PriceCapability,
  PriceMetric,
  PriceRule,
  PriceRulePayload,
  PriceSimulateResponse,
  PRICING_MODE_LABELS,
  PricingMode,
  PROVIDER_KIND_OPTIONS,
} from './billingTypes';
import './billing.css';

type CapabilityTab = 'all' | 'text' | 'image' | 'video' | 'audio';
type StatusFilter = 'all' | 'enabled' | 'disabled';

interface ToastState {
  type: 'ok' | 'danger';
  message: string;
}

interface EditorFormState {
  id: string | null;
  capability: PriceCapability;
  providerKind: string;
  metric: PriceMetric;
  specKey: string;
  upstreamModelId: string;
  model: string;
  pricingMode: PricingMode;
  upstreamCredits: string;
  markupFixedCredits: string;
  markupRate: string;
  enabled: boolean;
  note: string;
}

type ConfirmModalState =
  | { kind: 'reset_recommended' }
  | { kind: 'delete_rule'; rule: PriceRule }
  | null;

const CAPABILITY_TABS: CapabilityTab[] = ['all', 'text', 'image', 'video', 'audio'];

const BULK_PRESETS: Array<{ multiplier: number; label: string; recommended?: boolean }> = [
  { multiplier: 1.15, label: '1.15x' },
  { multiplier: 1.2, label: '1.20x（推荐）', recommended: true },
  { multiplier: 1.3, label: '1.30x' },
];

const METRIC_OPTIONS_BY_CAPABILITY: Record<PriceCapability, PriceMetric[]> = {
  text: ['text_in', 'text_out', 'request'],
  image: ['image', 'request'],
  video: ['video_second', 'request'],
  audio: ['audio_char', 'audio_kchar', 'request'],
  vision: ['text_in', 'image', 'request'],
};

const AUDIT_ACTION_LABELS: Record<PriceAuditAction, string> = {
  create: '新建规则',
  update: '调整费率',
  toggle: '切换状态',
  delete: '删除规则',
};

function defaultSimQuantityForMetric(metric: PriceMetric, capability: PriceCapability): string {
  if (metric === 'audio_char') return '1000';
  if (metric === 'video_second' || capability === 'video') return '5';
  return '1';
}

function createEmptyForm(): EditorFormState {
  return {
    id: null,
    capability: 'image',
    providerKind: '*',
    metric: 'image',
    specKey: 'default',
    upstreamModelId: '',
    model: '',
    pricingMode: 'rate_add',
    upstreamCredits: '0.36',
    markupFixedCredits: '0',
    markupRate: '0.20',
    enabled: true,
    note: '',
  };
}

function formFromRule(rule: PriceRule): EditorFormState {
  return {
    id: rule.id,
    capability: rule.capability,
    providerKind: normalizeProviderKind(rule.providerKind, '*'),
    metric: rule.metric,
    specKey: rule.specKey || 'default',
    upstreamModelId: rule.upstreamModelId,
    model: rule.model,
    pricingMode: rule.pricingMode,
    upstreamCredits: microToCreditsInput(rule.upstreamUnitMicro),
    markupFixedCredits: microToCreditsInput(rule.markupFixedMicro),
    markupRate: rule.markupRate.toString(),
    enabled: rule.enabled,
    note: rule.note || '',
  };
}

function formatDateTime(iso: string): string {
  if (!iso) return '-';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

function parseNonNegativeNumber(raw: string): number | null {
  const trimmed = raw.trim();
  if (trimmed === '') return 0;
  const n = Number(trimmed);
  if (!Number.isFinite(n) || n < 0) return null;
  return n;
}

function parseStrictPositiveNumber(raw: string): number | null {
  const trimmed = raw.trim();
  if (trimmed === '') return null;
  const n = Number(trimmed);
  if (!Number.isFinite(n) || n <= 0) return null;
  return n;
}

function formatPctFromMultiplier(mult: number): string {
  if (!Number.isFinite(mult)) return '+∞%';
  const pct = Math.round((mult - 1) * 10000) / 100;
  return `${pct >= 0 ? '+' : ''}${pct}%`;
}

function renderPricingModePill(mode: PricingMode) {
  const cls =
    mode === 'fixed_add'
      ? 'bp-pill bp-pill-fixed'
      : mode === 'rate_add'
        ? 'bp-pill bp-pill-rate'
        : 'bp-pill bp-pill-hybrid';
  return <span className={cls}>{PRICING_MODE_LABELS[mode]}</span>;
}

function renderRuleMarkupCell(rule: PriceRule, effectiveMultiplier: number, belowRedline: boolean) {
  const unit = METRIC_UNIT_LABELS[rule.metric] || '次';
  const cls = belowRedline ? 'bp-price-markup is-danger' : 'bp-price-markup';

  if (rule.pricingMode === 'fixed_add') {
    const fmt = formatCreditsMicro(rule.markupFixedMicro, { showSign: true });
    return (
      <div className="bp-markup-cell">
        <span className={cls} title={fmt.exactTitle}>
          {fmt.text}
          <span className="bp-unit-sub">/ {unit}</span>
        </span>
        <span className={`bp-mult-tag ${belowRedline ? 'is-danger' : ''}`}>
          {formatMultiplier(effectiveMultiplier)}
        </span>
      </div>
    );
  }
  if (rule.pricingMode === 'rate_add') {
    return (
      <div className="bp-markup-cell">
        <span className={cls}>{formatMarkupRate(rule.markupRate)}</span>
      </div>
    );
  }
  const fixedFmt = formatCreditsMicro(rule.markupFixedMicro, { showSign: true });
  return (
    <div className="bp-markup-cell">
      <span
        className={cls}
        title={`${formatMarkupRate(rule.markupRate)} / ${fixedFmt.exactTitle}`}
      >
        {formatMultiplier(1 + rule.markupRate)} / {fixedFmt.text}
      </span>
      <span className={`bp-mult-tag ${belowRedline ? 'is-danger' : ''}`}>
        等效 {formatMultiplier(effectiveMultiplier)}
      </span>
    </div>
  );
}

function renderRuleFinalCell(rule: PriceRule) {
  const unit = METRIC_UNIT_LABELS[rule.metric] || '次';
  const fmt = formatCreditsMicro(rule.finalUnitMicro);
  return (
    <span className="bp-price-final" title={fmt.exactTitle}>
      {fmt.text}
      <span className="bp-unit-sub">/ {unit}</span>
    </span>
  );
}

interface DiffEntry {
  label: string;
  oldText: string;
  newText: string;
}

function buildAuditDiffs(before: PriceAuditSnapshot | null, after: PriceAuditSnapshot | null): DiffEntry[] {
  const diffs: DiffEntry[] = [];
  const pushIfChanged = (label: string, oldVal: string, newVal: string) => {
    if (oldVal !== newVal) {
      diffs.push({ label, oldText: oldVal, newText: newVal });
    }
  };

  const oldProvider = before?.providerKind ? getProviderKindLabel(before.providerKind) : '-';
  const newProvider = after?.providerKind ? getProviderKindLabel(after.providerKind) : '-';
  pushIfChanged('适用渠道', oldProvider, newProvider);

  const oldMetric = before?.metric
    ? `${before.metric} (${METRIC_UNIT_LABELS[before.metric] ?? before.metric})`
    : '-';
  const newMetric = after?.metric
    ? `${after.metric} (${METRIC_UNIT_LABELS[after.metric] ?? after.metric})`
    : '-';
  pushIfChanged('计费维度', oldMetric, newMetric);

  const oldMode = before?.pricingMode ? PRICING_MODE_LABELS[before.pricingMode] : '-';
  const newMode = after?.pricingMode ? PRICING_MODE_LABELS[after.pricingMode] : '-';
  pushIfChanged('加价模式', oldMode, newMode);

  const oldUpstream =
    before?.upstreamUnitMicro != null ? formatCreditsMicro(before.upstreamUnitMicro).text : '-';
  const newUpstream =
    after?.upstreamUnitMicro != null ? formatCreditsMicro(after.upstreamUnitMicro).text : '-';
  pushIfChanged('上游单价', oldUpstream, newUpstream);

  const oldRate = before?.markupRate != null ? formatMarkupRate(before.markupRate) : '-';
  const newRate = after?.markupRate != null ? formatMarkupRate(after.markupRate) : '-';
  pushIfChanged('倍率 / 费率', oldRate, newRate);

  const oldFixed =
    before?.markupFixedMicro != null
      ? formatCreditsMicro(before.markupFixedMicro, { showSign: true }).text
      : '-';
  const newFixed =
    after?.markupFixedMicro != null
      ? formatCreditsMicro(after.markupFixedMicro, { showSign: true }).text
      : '-';
  pushIfChanged('固定加价', oldFixed, newFixed);

  const oldEnabled = before?.enabled != null ? (before.enabled ? '已启用' : '已停用') : '-';
  const newEnabled = after?.enabled != null ? (after.enabled ? '已启用' : '已停用') : '-';
  pushIfChanged('启用状态', oldEnabled, newEnabled);

  return diffs;
}

export interface AdminPricePanelProps {
  className?: string;
  /** 嵌入计费与账单控制台 Tab 内时隐藏重复的主标题，仅保留热生效标记与操作条 */
  embedded?: boolean;
}

export const AdminPricePanel: React.FC<AdminPricePanelProps> = ({ className, embedded = false }) => {
  const [rules, setRules] = useState<PriceRule[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [forbidden, setForbidden] = useState(false);

  const [capTab, setCapTab] = useState<CapabilityTab>('all');
  const [providerFilter, setProviderFilter] = useState<string>('all');
  const [customProviderKinds, setCustomProviderKinds] = useState<string[]>([]);
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [search, setSearch] = useState('');

  const [togglingIds, setTogglingIds] = useState<Record<string, boolean>>({});
  const [toast, setToast] = useState<ToastState | null>(null);
  const toastTimerRef = useRef<number | null>(null);

  // 顶部全局一键倍率调节状态
  const [bulkInput, setBulkInput] = useState('1.20');
  const [bulkScopeCurrentProvider, setBulkScopeCurrentProvider] = useState(false);
  const [bulkActionKey, setBulkActionKey] = useState<string | null>(null);
  const [confirmModal, setConfirmModal] = useState<ConfirmModalState>(null);
  const [confirmPending, setConfirmPending] = useState(false);

  // 编辑/新建弹窗状态
  const [editorOpen, setEditorOpen] = useState(false);
  const [form, setForm] = useState<EditorFormState>(createEmptyForm);
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  // 试算示例用量
  const [simQuantity, setSimQuantity] = useState('1');
  const [simInputTokens, setSimInputTokens] = useState('10000');
  const [simOutputTokens, setSimOutputTokens] = useState('2000');
  const [simResult, setSimResult] = useState<PriceSimulateResponse | null>(null);

  // 审计日志抽屉状态
  const [auditOpen, setAuditOpen] = useState(false);
  const [auditRuleFilter, setAuditRuleFilter] = useState<PriceRule | null>(null);
  const [auditLogs, setAuditLogs] = useState<PriceAuditLog[]>([]);
  const [auditLoading, setAuditLoading] = useState(false);
  const [auditError, setAuditError] = useState<string | null>(null);

  const bulkPending = bulkActionKey !== null || confirmPending;

  const showToast = useCallback((type: 'ok' | 'danger', message: string) => {
    setToast({ type, message });
    if (toastTimerRef.current != null) {
      window.clearTimeout(toastTimerRef.current);
    }
    toastTimerRef.current = window.setTimeout(() => {
      setToast(null);
    }, 3600);
  }, []);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current != null) {
        window.clearTimeout(toastTimerRef.current);
      }
    };
  }, []);

  const fetchRules = useCallback(async () => {
    setLoading(true);
    setError(null);
    setForbidden(false);
    try {
      const list = await listAdminPriceRules(
        providerFilter !== 'all' ? { providerKind: providerFilter } : undefined,
      );
      setRules(list);
      const presetValues = new Set<string>(PROVIDER_KIND_OPTIONS.map((o) => o.value));
      const extras = new Set<string>();
      for (const item of list) {
        const pk = normalizeProviderKind(item.providerKind, '*');
        if (!presetValues.has(pk)) {
          extras.add(pk);
        }
      }
      if (extras.size > 0) {
        setCustomProviderKinds((prev) => {
          const merged = new Set(prev);
          let changed = false;
          for (const extra of extras) {
            if (!merged.has(extra)) {
              merged.add(extra);
              changed = true;
            }
          }
          return changed ? Array.from(merged) : prev;
        });
      }
    } catch (err) {
      if (err instanceof BillingApiError && (err.status === 401 || err.status === 403)) {
        setForbidden(true);
      } else {
        setError(err instanceof Error ? err.message : '加载费率规则失败');
      }
    } finally {
      setLoading(false);
    }
  }, [providerFilter]);

  useEffect(() => {
    void fetchRules();
  }, [fetchRules]);

  // Esc 关闭抽屉、确认弹窗或编辑弹窗
  useEffect(() => {
    if (!auditOpen && !editorOpen && !confirmModal) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (confirmModal && !confirmPending) {
          setConfirmModal(null);
        } else if (auditOpen) {
          setAuditOpen(false);
        } else if (editorOpen && !saving) {
          setEditorOpen(false);
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [auditOpen, editorOpen, saving, confirmModal, confirmPending]);

  const filteredRules = useMemo(() => {
    const q = search.trim().toLowerCase();
    return rules.filter((r) => {
      if (capTab !== 'all' && r.capability !== capTab) return false;
      const pk = normalizeProviderKind(r.providerKind, '*');
      if (providerFilter !== 'all' && pk !== providerFilter) return false;
      if (statusFilter === 'enabled' && !r.enabled) return false;
      if (statusFilter === 'disabled' && r.enabled) return false;
      if (q) {
        const providerLabel = getProviderKindLabel(pk);
        const hay =
          `${r.model} ${r.upstreamModelId} ${pk} ${providerLabel} ${r.metric} ${r.specKey} ${r.note}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [rules, capTab, providerFilter, statusFilter, search]);

  const redlineEnabledCount = useMemo(() => {
    return rules.filter((r) => {
      if (!r.enabled) return false;
      const mult = computeEffectiveMultiplier(
        r.upstreamUnitMicro,
        r.pricingMode,
        r.markupRate,
        r.markupFixedMicro,
      );
      return isBelowLossRedline(mult);
    }).length;
  }, [rules]);

  // 确保当前编辑的 metric 永远保留在下拉选项中（防止 audio_char 等被静默切换）
  const metricOptions = useMemo(() => {
    const base = METRIC_OPTIONS_BY_CAPABILITY[form.capability] ?? ['request'];
    return base.includes(form.metric) ? base : [form.metric, ...base];
  }, [form.capability, form.metric]);

  // 确保编辑已有规则时，若 providerKind 不在预设列表中，自动保留兜底选项
  const editorProviderOptions = useMemo(() => {
    const current = normalizeProviderKind(form.providerKind, '*');
    const hasPreset = PROVIDER_KIND_OPTIONS.some((o) => o.value === current);
    if (hasPreset) return PROVIDER_KIND_OPTIONS;
    return [
      ...PROVIDER_KIND_OPTIONS,
      { value: current, label: `${current}（当前值）`, shortLabel: current },
    ];
  }, [form.providerKind]);

  const parsedBulkMultiplier = useMemo(() => parseStrictPositiveNumber(bulkInput), [bulkInput]);
  const bulkBelowRedline =
    parsedBulkMultiplier !== null && isBelowLossRedline(parsedBulkMultiplier);
  const bulkBelowCost = parsedBulkMultiplier !== null && parsedBulkMultiplier < 1;

  const handleApplyBulkMultiplier = async (
    targetMultiplier: number,
    actionKey: string,
    reason?: string,
  ) => {
    if (bulkPending) return;
    if (!Number.isFinite(targetMultiplier) || targetMultiplier < 1) {
      showToast('danger', '全局倍率不能小于 1.00x（不可低于上游成本）');
      return;
    }

    const roundedMult = Math.round(targetMultiplier * 10000) / 10000;
    const markupPct = Math.round((roundedMult - 1) * 10000) / 100;
    const scopedProvider =
      providerFilter !== 'all' && bulkScopeCurrentProvider ? providerFilter : undefined;
    const scopePrefix = scopedProvider
      ? `按渠道「${getProviderKindLabel(scopedProvider)}」`
      : '全局';
    setBulkInput(roundedMult.toFixed(2));
    setBulkActionKey(actionKey);
    try {
      const res = await bulkUpdateAdminPricingMarkup({
        multiplier: roundedMult,
        markupPct,
        providerKind: scopedProvider,
        reason: reason
          ? `${scopePrefix}${reason}`
          : `后台${scopePrefix}一键调整倍率为 ${roundedMult.toFixed(2)}x`,
      });
      await fetchRules();
      showToast('ok', res.message);
    } catch (err) {
      showToast('danger', err instanceof Error ? err.message : '全局调价失败，请重试');
    } finally {
      setBulkActionKey(null);
    }
  };

  const handleCustomBulkSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (parsedBulkMultiplier === null) {
      showToast('danger', '请输入有效的自定义倍率（例如 1.25）');
      return;
    }
    void handleApplyBulkMultiplier(
      parsedBulkMultiplier,
      'custom',
      `自定义调整倍率为 ${parsedBulkMultiplier.toFixed(2)}x`,
    );
  };

  const handleConfirmModalSubmit = async () => {
    if (!confirmModal || confirmPending) return;
    setConfirmPending(true);
    try {
      if (confirmModal.kind === 'reset_recommended') {
        const res = await resetRecommendedAdminPricing({
          reason: '一键恢复推荐 1.20x 费率模板',
        });
        setBulkInput('1.20');
        setConfirmModal(null);
        await fetchRules();
        showToast('ok', res.message);
      } else if (confirmModal.kind === 'delete_rule') {
        const target = confirmModal.rule;
        await deleteAdminPriceRule(target.id);
        setRules((prev) => prev.filter((item) => item.id !== target.id));
        setConfirmModal(null);
        showToast('ok', `已删除 ${target.model}，费率缓存已热更新`);
      }
    } catch (err) {
      const fallbackMsg =
        confirmModal.kind === 'reset_recommended'
          ? '恢复推荐 1.20x 模板失败，请重试'
          : '删除失败，请重试';
      showToast('danger', err instanceof Error ? err.message : fallbackMsg);
    } finally {
      setConfirmPending(false);
    }
  };

  const openCreateModal = () => {
    const next = createEmptyForm();
    if (capTab !== 'all') {
      next.capability = capTab;
      next.metric = DEFAULT_METRIC_BY_CAPABILITY[capTab];
    }
    if (providerFilter !== 'all') {
      next.providerKind = providerFilter;
    }
    setForm(next);
    setFormError(null);
    setSimQuantity(defaultSimQuantityForMetric(next.metric, next.capability));
    setSimInputTokens('10000');
    setSimOutputTokens('2000');
    setEditorOpen(true);
  };

  const openEditModal = (rule: PriceRule) => {
    setForm(formFromRule(rule));
    setFormError(null);
    setSimQuantity(defaultSimQuantityForMetric(rule.metric, rule.capability));
    setSimInputTokens('10000');
    setSimOutputTokens('2000');
    setEditorOpen(true);
  };

  // 实时试算：先做零延迟本地预览，再防抖调用服务端 simulate 接口校准
  useEffect(() => {
    if (!editorOpen) return;
    const upCredits = parseNonNegativeNumber(form.upstreamCredits) ?? 0;
    const fixedCredits = parseNonNegativeNumber(form.markupFixedCredits) ?? 0;
    const rate = parseNonNegativeNumber(form.markupRate) ?? 0;
    const qty = parseNonNegativeNumber(simQuantity) ?? 1;
    const inTok = parseNonNegativeNumber(simInputTokens) ?? 10000;
    const outTok = parseNonNegativeNumber(simOutputTokens) ?? 2000;

    const req = {
      capability: form.capability,
      providerKind: normalizeProviderKind(form.providerKind, '*'),
      upstreamModelId: form.upstreamModelId.trim() || '*',
      metric: form.metric,
      specKey: form.specKey.trim() || 'default',
      pricingMode: form.pricingMode,
      upstreamUnitMicro: creditsToMicro(upCredits),
      markupRate: rate,
      markupFixedMicro: creditsToMicro(fixedCredits),
      quantity: qty,
      inputTokens: inTok,
      outputTokens: outTok,
    };

    const local = computeLocalSimulation(req);
    setSimResult(local);

    let cancelled = false;
    const timer = window.setTimeout(async () => {
      try {
        const remote = await simulateAdminPrice(req);
        if (!cancelled) {
          setSimResult(remote);
        }
      } catch {
        // 服务端暂不可用或未就绪时保持本地实时试算结果
      }
    }, 260);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [
    editorOpen,
    form.capability,
    form.providerKind,
    form.metric,
    form.specKey,
    form.upstreamModelId,
    form.pricingMode,
    form.upstreamCredits,
    form.markupFixedCredits,
    form.markupRate,
    simQuantity,
    simInputTokens,
    simOutputTokens,
  ]);

  const handleSaveRule = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);

    const upstreamModelId = form.upstreamModelId.trim();
    const model = form.model.trim() || upstreamModelId;
    if (!upstreamModelId) {
      setFormError('请填写上游 Model ID（例如 gpt-5.1 或 *）');
      return;
    }

    const upCredits = parseNonNegativeNumber(form.upstreamCredits);
    const fixedCredits = parseNonNegativeNumber(form.markupFixedCredits);
    const rate = parseNonNegativeNumber(form.markupRate);

    if (upCredits === null) {
      setFormError('上游成本价不能为负数');
      return;
    }
    if (form.pricingMode !== 'rate_add' && fixedCredits === null) {
      setFormError('固定加价不能为负数（支持填 0 表示原价透传）');
      return;
    }
    if (form.pricingMode !== 'fixed_add' && rate === null) {
      setFormError('费率加成不能为负数（支持填 0 表示原价透传）');
      return;
    }

    const payload: PriceRulePayload = {
      capability: form.capability,
      providerKind: normalizeProviderKind(form.providerKind, '*'),
      model,
      upstreamModelId,
      metric: form.metric,
      specKey: form.specKey.trim() || 'default',
      pricingMode: form.pricingMode,
      upstreamUnitMicro: creditsToMicro(upCredits),
      markupRate: form.pricingMode === 'fixed_add' ? 0 : (rate ?? 0),
      markupFixedMicro: form.pricingMode === 'rate_add' ? 0 : creditsToMicro(fixedCredits ?? 0),
      enabled: form.enabled,
      note: form.note.trim(),
      reason: form.note.trim() || (form.id ? '更新费率规则' : '新建费率规则'),
    };

    setSaving(true);
    try {
      if (form.id) {
        const updated = await updateAdminPriceRule(form.id, payload);
        setRules((prev) => prev.map((item) => (item.id === updated.id ? updated : item)));
      } else {
        const created = await createAdminPriceRule(payload);
        setRules((prev) => [created, ...prev]);
      }
      setEditorOpen(false);
      showToast('ok', '费率已热更新，保存即免重启热生效');
    } catch (err) {
      setFormError(err instanceof Error ? err.message : '保存失败，请重试');
    } finally {
      setSaving(false);
    }
  };

  const handleToggleRule = async (rule: PriceRule) => {
    const nextEnabled = !rule.enabled;
    setTogglingIds((prev) => ({ ...prev, [rule.id]: true }));
    setRules((prev) =>
      prev.map((item) => (item.id === rule.id ? { ...item, enabled: nextEnabled } : item)),
    );
    try {
      const updated = await toggleAdminPriceRule(rule.id, nextEnabled);
      setRules((prev) => prev.map((item) => (item.id === rule.id ? updated : item)));
      showToast('ok', `${rule.model} 已${nextEnabled ? '启用' : '停用'}，免重启热生效`);
    } catch (err) {
      setRules((prev) =>
        prev.map((item) => (item.id === rule.id ? { ...item, enabled: rule.enabled } : item)),
      );
      showToast('danger', err instanceof Error ? err.message : '状态切换失败');
    } finally {
      setTogglingIds((prev) => {
        const next = { ...prev };
        delete next[rule.id];
        return next;
      });
    }
  };

  const openAuditDrawer = async (rule: PriceRule | null) => {
    setAuditRuleFilter(rule);
    setAuditOpen(true);
    setAuditLoading(true);
    setAuditError(null);
    try {
      const logs = await listAdminPriceAuditLogs({
        ruleId: rule?.id,
        limit: 100,
      });
      setAuditLogs(logs);
    } catch (err) {
      setAuditError(err instanceof Error ? err.message : '加载调价审计日志失败');
    } finally {
      setAuditLoading(false);
    }
  };

  if (forbidden) {
    return (
      <div className={`bp-root ${embedded ? 'is-embedded' : ''} ${className ?? ''}`.trim()}>
        <div className="bp-state-box">
          <ShieldAlert size={36} color="var(--danger)" />
          <div className="bp-state-title">无权访问计费与定价设置</div>
          <div className="bp-state-desc">
            计费定价规则管理仅对平台管理员开放，请使用管理员账号登录后重试。
          </div>
        </div>
      </div>
    );
  }

  const isTextMetric = form.metric === 'text_in' || form.metric === 'text_out';
  const simUpstreamFmt = formatCreditsMicro(simResult?.upstreamCostMicro ?? 0);
  const simMarkupFmt = formatCreditsMicro(simResult?.platformMarkupMicro ?? 0, {
    showSign: true,
  });
  const simTotalFmt = formatCreditsMicro(simResult?.totalChargeMicro ?? 0);

  const draftUpstreamMicro = creditsToMicro(parseNonNegativeNumber(form.upstreamCredits) ?? 0);
  const draftFixedMicro = creditsToMicro(parseNonNegativeNumber(form.markupFixedCredits) ?? 0);
  const draftRate = parseNonNegativeNumber(form.markupRate) ?? 0;

  const previewFinalUnit = computeFinalUnitMicro(
    draftUpstreamMicro,
    form.pricingMode,
    draftRate,
    draftFixedMicro,
  );
  const previewFinalFmt = formatCreditsMicro(previewFinalUnit);

  const draftMultiplier = computeEffectiveMultiplier(
    draftUpstreamMicro,
    form.pricingMode,
    draftRate,
    draftFixedMicro,
  );
  const draftBelowRedline = isBelowLossRedline(draftMultiplier);

  return (
    <div className={`bp-root ${embedded ? 'is-embedded' : ''} ${className ?? ''}`.trim()}>
      {/* 顶部上下文带 */}
      <header className="bp-header">
        <div className="bp-header-left">
          {!embedded && <h1 className="bp-title">费率与计费管理</h1>}
          <span className="bp-hot-badge">
            <span className="bp-hot-dot" />
            保存即免重启热生效
          </span>
          <span className="bp-unit-badge" title="计费单价与微积分体系均以 Credits（积分）结算">
            计费单位：Credits（积分）· 参考 <span className="bp-mono">1 Cr ≈ ¥{CNY_PER_CREDIT.toFixed(2)}</span>
          </span>
        </div>
        <div className="bp-header-actions">
          <button
            type="button"
            className="bp-btn"
            onClick={() => void openAuditDrawer(null)}
          >
            <History size={14} />
            全局调价日志
          </button>
          <button
            type="button"
            className="bp-btn bp-btn-primary"
            onClick={openCreateModal}
          >
            <Plus size={14} />
            新增费率规则
          </button>
        </div>
      </header>

      {/* 顶部全局一键倍率调节工具条 */}
      <section className="bp-bulk-bar" aria-label="全局一键倍率调节">
        <div className="bp-bulk-row">
          <div className="bp-bulk-main">
            <div className="bp-bulk-label">
              <SlidersHorizontal size={14} />
              <span>全局一键倍率</span>
            </div>

            <div className="bp-bulk-presets" role="group" aria-label="快捷倍率预设">
              {BULK_PRESETS.map((preset) => {
                const key = `preset:${preset.multiplier}`;
                const isBusy = bulkActionKey === key;
                return (
                  <button
                    key={preset.multiplier}
                    type="button"
                    className={`bp-btn bp-bulk-preset-btn ${preset.recommended ? 'is-recommended' : ''}`}
                    disabled={bulkPending}
                    onClick={() =>
                      void handleApplyBulkMultiplier(
                        preset.multiplier,
                        key,
                        `一键调整为 ${preset.label}`,
                      )
                    }
                  >
                    {isBusy && <Loader2 size={12} className="bp-spin" />}
                    <span className="bp-mono">{preset.label}</span>
                  </button>
                );
              })}
            </div>

            <span className="bp-bulk-divider" aria-hidden="true" />

            <form className="bp-bulk-custom" onSubmit={handleCustomBulkSubmit}>
              <label className="bp-bulk-custom-label" htmlFor="bp-bulk-multiplier-input">
                自定义
              </label>
              <div
                className={`bp-input-group bp-bulk-input-group ${bulkBelowRedline || bulkBelowCost ? 'is-danger' : ''}`}
              >
                <input
                  id="bp-bulk-multiplier-input"
                  type="number"
                  min="0"
                  step="0.01"
                  className="bp-input-bare"
                  placeholder="1.25"
                  value={bulkInput}
                  disabled={bulkPending}
                  onChange={(e) => setBulkInput(e.target.value)}
                />
                <span className="bp-input-suffix">x</span>
              </div>
              {parsedBulkMultiplier !== null && (
                <span
                  className={`bp-bulk-pct bp-mono ${bulkBelowRedline || bulkBelowCost ? 'is-danger' : ''}`}
                >
                  {formatPctFromMultiplier(parsedBulkMultiplier)}
                </span>
              )}
              <button
                type="submit"
                className="bp-btn bp-btn-primary"
                disabled={bulkPending || parsedBulkMultiplier === null || bulkBelowCost}
              >
                {bulkActionKey === 'custom' && <Loader2 size={12} className="bp-spin" />}
                {bulkActionKey === 'custom' ? '应用中…' : '应用'}
              </button>
            </form>

            {providerFilter !== 'all' && (
              <label
                className="bp-bulk-scope-toggle"
                title={`勾选后，一键调价仅作用于「${getProviderKindLabel(providerFilter)}」渠道；未勾选时默认作用于全部渠道`}
              >
                <input
                  type="checkbox"
                  checked={bulkScopeCurrentProvider}
                  disabled={bulkPending}
                  onChange={(e) => setBulkScopeCurrentProvider(e.target.checked)}
                />
                <span>
                  仅作用于当前渠道（{getProviderKindLabel(providerFilter, { compact: true })}）
                </span>
              </label>
            )}
          </div>

          <div className="bp-bulk-right">
            {redlineEnabledCount > 0 && (
              <span className="bp-redline-count-pill">
                <AlertTriangle size={12} />
                <span className="bp-mono">{redlineEnabledCount}</span> 条启用规则低于 1.05x
              </span>
            )}
            <button
              type="button"
              className="bp-btn bp-bulk-reset-btn"
              disabled={bulkPending}
              onClick={() => setConfirmModal({ kind: 'reset_recommended' })}
            >
              <RotateCcw size={13} />
              一键恢复推荐 1.20x 模板
            </button>
          </div>
        </div>

        {(bulkBelowRedline || bulkBelowCost) && parsedBulkMultiplier !== null && (
          <div className="bp-redline-alert" role="alert">
            <AlertTriangle size={14} className="bp-redline-icon" />
            <span>
              <strong>{LOSS_REDLINE_WARNING_TEXT}</strong>
              {' · 当前输入倍率 '}
              <span className="bp-mono">{formatMultiplier(parsedBulkMultiplier)}</span>
              （<span className="bp-mono">{formatPctFromMultiplier(parsedBulkMultiplier)}</span>）
              {bulkBelowCost ? '，倍率不能小于 1.00x（不可低于成本价）' : ''}
            </span>
          </div>
        )}
      </section>

      {/* 筛选工具栏 */}
      <div className="bp-toolbar">
        <div className="bp-tabs" role="tablist" aria-label="能力类型筛选">
          {CAPABILITY_TABS.map((tab) => (
            <button
              key={tab}
              type="button"
              role="tab"
              className="bp-tab"
              aria-selected={capTab === tab}
              onClick={() => setCapTab(tab)}
            >
              {CAPABILITY_TAB_LABELS[tab]}
            </button>
          ))}
        </div>

        <div className="bp-filters">
          <select
            className="bp-select"
            aria-label="渠道筛选"
            value={providerFilter}
            onChange={(e) => setProviderFilter(e.target.value)}
          >
            <option value="all">全部渠道</option>
            {PROVIDER_KIND_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
            {customProviderKinds.map((pk) => (
              <option key={pk} value={pk}>
                {pk}
              </option>
            ))}
          </select>

          <select
            className="bp-select"
            aria-label="状态筛选"
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value as StatusFilter)}
          >
            <option value="all">全部状态</option>
            <option value="enabled">已启用</option>
            <option value="disabled">已停用</option>
          </select>

          <div className="bp-search-wrap">
            <Search size={13} className="bp-search-icon" />
            <input
              type="text"
              className="bp-input bp-search-input"
              placeholder="搜索模型名称、维度或上游 ID…"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </div>

          <button
            type="button"
            className="bp-btn"
            title="刷新列表"
            onClick={() => void fetchRules()}
            disabled={loading}
          >
            <RefreshCw size={13} className={loading ? 'bp-spin' : ''} />
          </button>
        </div>
      </div>

      {/* 费率配置表 */}
      <main className="bp-content">
        <div className="bp-table-card">
          {loading ? (
            <div className="bp-state-box">正在加载费率配置…</div>
          ) : error ? (
            <div className="bp-state-box">
              <div className="bp-state-title">加载失败</div>
              <div className="bp-state-desc">{error}</div>
              <button type="button" className="bp-btn" onClick={() => void fetchRules()}>
                重新加载
              </button>
            </div>
          ) : filteredRules.length === 0 ? (
            <div className="bp-state-box">
              <div className="bp-state-title">暂无匹配的费率规则</div>
              <div className="bp-state-desc">
                可调整筛选条件，或点击右上角「+ 新增费率规则」添加新的模型加价策略。
              </div>
            </div>
          ) : (
            <table className="bp-table">
              <thead>
                <tr>
                  <th>模型名称 &amp; 上游 ID</th>
                  <th>渠道</th>
                  <th>能力类型</th>
                  <th>加价模式</th>
                  <th className="bp-th-right">上游成本价 (Credits)</th>
                  <th className="bp-th-right">平台加价 / 倍率</th>
                  <th className="bp-th-right">用户最终售价 (Credits)</th>
                  <th className="bp-th-right">单位参考毛利 (Credits)</th>
                  <th className="bp-th-center">状态</th>
                  <th className="bp-th-right">操作</th>
                </tr>
              </thead>
              <tbody>
                {filteredRules.map((rule) => {
                  const unit = METRIC_UNIT_LABELS[rule.metric] || '次';
                  const providerKind = normalizeProviderKind(rule.providerKind, '*');
                  const upstreamFmt = formatCreditsMicro(rule.upstreamUnitMicro);
                  const marginFmt = formatCreditsMicro(rule.marginUnitMicro, { showSign: true });
                  const effectiveMultiplier = computeEffectiveMultiplier(
                    rule.upstreamUnitMicro,
                    rule.pricingMode,
                    rule.markupRate,
                    rule.markupFixedMicro,
                  );
                  const belowRedline = isBelowLossRedline(effectiveMultiplier);
                  const marginCls =
                    rule.marginUnitMicro < 0 || belowRedline
                      ? 'bp-price-margin-neg'
                      : rule.marginUnitMicro === 0
                        ? 'bp-price-margin-zero'
                        : 'bp-price-margin';

                  const rowClasses = [
                    rule.enabled ? '' : 'bp-row-disabled',
                    belowRedline ? 'bp-row-redline' : '',
                  ]
                    .filter(Boolean)
                    .join(' ');

                  return (
                    <tr key={rule.id} className={rowClasses}>
                      <td>
                        <div className="bp-model-cell">
                          <span className="bp-model-name">
                            {rule.model}
                            {rule.specKey && rule.specKey !== 'default' ? ` · ${rule.specKey}` : ''}
                          </span>
                          <div className="bp-model-subline">
                            <span className="bp-model-id">{rule.upstreamModelId}</span>
                            <span className="bp-metric-tag bp-mono">
                              {rule.metric} ({unit})
                            </span>
                          </div>
                          {belowRedline && (
                            <div className="bp-redline-inline">
                              <AlertTriangle size={12} className="bp-redline-icon" />
                              <span>{LOSS_REDLINE_WARNING_TEXT}</span>
                            </div>
                          )}
                        </div>
                      </td>
                      <td>
                        <span
                          className={`bp-provider-badge is-${getProviderKindBadgeTone(providerKind)}`}
                          title={getProviderKindLabel(providerKind)}
                        >
                          {getProviderKindLabel(providerKind, { compact: true })}
                        </span>
                      </td>
                      <td>
                        <span className="bp-pill bp-pill-cap">
                          {CAPABILITY_LABELS[rule.capability] ?? rule.capability}
                        </span>
                      </td>
                      <td>{renderPricingModePill(rule.pricingMode)}</td>
                      <td className="bp-num">
                        <span className="bp-price-upstream" title={upstreamFmt.exactTitle}>
                          {upstreamFmt.text}
                          <span className="bp-unit-sub">/ {unit}</span>
                        </span>
                      </td>
                      <td className="bp-num">
                        {renderRuleMarkupCell(rule, effectiveMultiplier, belowRedline)}
                      </td>
                      <td className="bp-num">{renderRuleFinalCell(rule)}</td>
                      <td className="bp-num">
                        <span className={marginCls} title={marginFmt.exactTitle}>
                          {marginFmt.text}
                          <span className="bp-unit-sub">/ {unit}</span>
                        </span>
                      </td>
                      <td>
                        <div className="bp-switch-wrap">
                          <button
                            type="button"
                            role="switch"
                            aria-checked={rule.enabled}
                            aria-label={`${rule.enabled ? '停用' : '启用'} ${rule.model}`}
                            className="bp-switch"
                            disabled={Boolean(togglingIds[rule.id])}
                            onClick={() => void handleToggleRule(rule)}
                          >
                            <span className="bp-switch-thumb" />
                          </button>
                        </div>
                      </td>
                      <td>
                        <div className="bp-row-actions">
                          <button
                            type="button"
                            className="bp-btn bp-btn-sm"
                            onClick={() => openEditModal(rule)}
                          >
                            编辑
                          </button>
                          <button
                            type="button"
                            className="bp-btn bp-btn-sm"
                            onClick={() => void openAuditDrawer(rule)}
                          >
                            调价记录
                          </button>
                          <button
                            type="button"
                            className="bp-btn bp-btn-sm bp-btn-danger"
                            title="删除规则"
                            onClick={() => setConfirmModal({ kind: 'delete_rule', rule })}
                          >
                            <Trash2 size={12} />
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>
      </main>

      {/* 620px 新增 / 编辑费率弹窗（带实时试算区） */}
      {editorOpen && (
        <div
          className="bp-overlay"
          role="dialog"
          aria-modal="true"
          aria-labelledby="bp-editor-title"
          onClick={(e) => {
            if (e.target === e.currentTarget && !saving) setEditorOpen(false);
          }}
        >
          <form className="bp-modal" onSubmit={handleSaveRule}>
            <div className="bp-modal-header">
              <h2 id="bp-editor-title" className="bp-modal-title">
                {form.id ? '编辑费率规则' : '新增费率规则'}
              </h2>
              <button
                type="button"
                className="bp-icon-btn"
                aria-label="关闭弹窗"
                onClick={() => !saving && setEditorOpen(false)}
              >
                <X size={16} />
              </button>
            </div>

            <div className="bp-modal-body">
              <div className="bp-form-grid">
                <div className="bp-field">
                  <label className="bp-label" htmlFor="bp-cap">
                    能力类型
                  </label>
                  <select
                    id="bp-cap"
                    className="bp-select"
                    value={form.capability}
                    onChange={(e) => {
                      const nextCap = e.target.value as PriceCapability;
                      const nextMetric = DEFAULT_METRIC_BY_CAPABILITY[nextCap];
                      setForm((prev) => ({
                        ...prev,
                        capability: nextCap,
                        metric: nextMetric,
                      }));
                      setSimQuantity(defaultSimQuantityForMetric(nextMetric, nextCap));
                    }}
                  >
                    <option value="text">文本 (LLM)</option>
                    <option value="image">图像 (Image)</option>
                    <option value="video">视频 (Video)</option>
                    <option value="audio">语音 (Audio)</option>
                    <option value="vision">视觉 (Vision)</option>
                  </select>
                </div>

                <div className="bp-field">
                  <label className="bp-label" htmlFor="bp-metric">
                    计费维度 / 规格
                  </label>
                  <div className="bp-metric-row">
                    <select
                      id="bp-metric"
                      className="bp-select bp-metric-select"
                      value={form.metric}
                      onChange={(e) => {
                        const nextMetric = e.target.value as PriceMetric;
                        setForm((prev) => ({ ...prev, metric: nextMetric }));
                        setSimQuantity(defaultSimQuantityForMetric(nextMetric, form.capability));
                      }}
                    >
                      {metricOptions.map((m) => (
                        <option key={m} value={m}>
                          {m} ({METRIC_UNIT_LABELS[m] ?? m})
                        </option>
                      ))}
                    </select>
                    <input
                      type="text"
                      className="bp-input bp-mono bp-spec-input"
                      placeholder="default"
                      value={form.specKey}
                      onChange={(e) => setForm((prev) => ({ ...prev, specKey: e.target.value }))}
                    />
                  </div>
                  {(form.metric === 'audio_char' || form.metric === 'audio_kchar') && (
                    <span className="bp-field-hint">
                      {form.metric === 'audio_char'
                        ? '按单字符计费（Credits / 字符），保存时严格保留 audio_char 量纲'
                        : '按千字计费（Credits / 千字，1 千字 = 1000 字符），请核对单价量纲'}
                    </span>
                  )}
                </div>

                <div className="bp-field bp-field-full">
                  <label className="bp-label" htmlFor="bp-provider-kind">
                    适用渠道（providerKind）
                  </label>
                  <select
                    id="bp-provider-kind"
                    className="bp-select"
                    value={form.providerKind}
                    onChange={(e) =>
                      setForm((prev) => ({ ...prev, providerKind: e.target.value }))
                    }
                  >
                    {editorProviderOptions.map((opt) => (
                      <option key={opt.value} value={opt.value}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="bp-field">
                  <label className="bp-label" htmlFor="bp-upstream-id">
                    上游 Model ID
                  </label>
                  <input
                    id="bp-upstream-id"
                    type="text"
                    className="bp-input bp-mono"
                    placeholder="如 seedream-5-0-pro 或 *"
                    value={form.upstreamModelId}
                    onChange={(e) =>
                      setForm((prev) => ({ ...prev, upstreamModelId: e.target.value }))
                    }
                  />
                </div>

                <div className="bp-field">
                  <label className="bp-label" htmlFor="bp-display-name">
                    用户侧展示名
                  </label>
                  <input
                    id="bp-display-name"
                    type="text"
                    className="bp-input"
                    placeholder="如 Seedream 5.0 Pro 图像生成"
                    value={form.model}
                    onChange={(e) => setForm((prev) => ({ ...prev, model: e.target.value }))}
                  />
                </div>

                {/* 计费模式切换 Segmented Control */}
                <div className="bp-field bp-field-full">
                  <span className="bp-label">加价模式</span>
                  <div className="bp-segmented" role="group" aria-label="加价模式">
                    {(['fixed_add', 'rate_add', 'hybrid'] as PricingMode[]).map((mode) => (
                      <button
                        key={mode}
                        type="button"
                        className="bp-seg-btn"
                        aria-pressed={form.pricingMode === mode}
                        onClick={() => setForm((prev) => ({ ...prev, pricingMode: mode }))}
                      >
                        {PRICING_MODE_LABELS[mode]}
                      </button>
                    ))}
                  </div>
                </div>

                {/* 上游成本价（Credits） */}
                <div className="bp-field">
                  <label className="bp-label" htmlFor="bp-upstream-price">
                    上游成本价（Credits / {METRIC_UNIT_LABELS[form.metric]}）
                  </label>
                  <div className="bp-input-group">
                    <span className="bp-input-prefix">Cr</span>
                    <input
                      id="bp-upstream-price"
                      type="number"
                      min="0"
                      step="any"
                      className="bp-input-bare"
                      value={form.upstreamCredits}
                      onChange={(e) =>
                        setForm((prev) => ({ ...prev, upstreamCredits: e.target.value }))
                      }
                    />
                  </div>
                </div>

                {/* 平台加价输入 */}
                {form.pricingMode === 'fixed_add' && (
                  <div className="bp-field">
                    <label className="bp-label" htmlFor="bp-fixed-add">
                      平台固定加价（Credits / {METRIC_UNIT_LABELS[form.metric]}，0 = 原价透传）
                    </label>
                    <div className={`bp-input-group ${draftBelowRedline ? 'is-danger' : ''}`}>
                      <span className="bp-input-prefix">+Cr</span>
                      <input
                        id="bp-fixed-add"
                        type="number"
                        min="0"
                        step="any"
                        className="bp-input-bare"
                        value={form.markupFixedCredits}
                        onChange={(e) =>
                          setForm((prev) => ({ ...prev, markupFixedCredits: e.target.value }))
                        }
                      />
                    </div>
                  </div>
                )}

                {form.pricingMode === 'rate_add' && (
                  <div className="bp-field">
                    <label className="bp-label" htmlFor="bp-rate-add">
                      平台费率加成（0.20 = +20%，即 1.20x）
                    </label>
                    <div className={`bp-input-group ${draftBelowRedline ? 'is-danger' : ''}`}>
                      <span className="bp-input-prefix">+</span>
                      <input
                        id="bp-rate-add"
                        type="number"
                        min="0"
                        step="any"
                        className="bp-input-bare"
                        value={form.markupRate}
                        onChange={(e) =>
                          setForm((prev) => ({ ...prev, markupRate: e.target.value }))
                        }
                      />
                      <span className="bp-input-suffix">费率</span>
                    </div>
                  </div>
                )}

                {form.pricingMode === 'hybrid' && (
                  <>
                    <div className="bp-field">
                      <label className="bp-label" htmlFor="bp-hybrid-rate">
                        费率加成（0.20 = +20%，即 1.20x）
                      </label>
                      <div className={`bp-input-group ${draftBelowRedline ? 'is-danger' : ''}`}>
                        <span className="bp-input-prefix">+</span>
                        <input
                          id="bp-hybrid-rate"
                          type="number"
                          min="0"
                          step="any"
                          className="bp-input-bare"
                          value={form.markupRate}
                          onChange={(e) =>
                            setForm((prev) => ({ ...prev, markupRate: e.target.value }))
                          }
                        />
                      </div>
                    </div>
                    <div className="bp-field">
                      <label className="bp-label" htmlFor="bp-hybrid-fixed">
                        固定加价（Credits / {METRIC_UNIT_LABELS[form.metric]}）
                      </label>
                      <div className={`bp-input-group ${draftBelowRedline ? 'is-danger' : ''}`}>
                        <span className="bp-input-prefix">+Cr</span>
                        <input
                          id="bp-hybrid-fixed"
                          type="number"
                          min="0"
                          step="any"
                          className="bp-input-bare"
                          value={form.markupFixedCredits}
                          onChange={(e) =>
                            setForm((prev) => ({ ...prev, markupFixedCredits: e.target.value }))
                          }
                        />
                      </div>
                    </div>
                  </>
                )}

                {/* 实时等效倍率与亏损红线预警 */}
                <div className="bp-field bp-field-full">
                  {draftBelowRedline ? (
                    <div className="bp-redline-alert" role="alert">
                      <AlertTriangle size={14} className="bp-redline-icon" />
                      <span>
                        <strong>{LOSS_REDLINE_WARNING_TEXT}</strong>
                        {' · 当前等效倍率 '}
                        <span className="bp-mono">{formatMultiplier(draftMultiplier)}</span>
                        （<span className="bp-mono">{formatPctFromMultiplier(draftMultiplier)}</span>）
                      </span>
                    </div>
                  ) : (
                    <div className="bp-mult-ok-bar">
                      <span>当前等效倍率</span>
                      <span className="bp-mono bp-mult-ok-val">
                        {formatMultiplier(draftMultiplier)}（{formatPctFromMultiplier(draftMultiplier)}）
                      </span>
                    </div>
                  )}
                </div>

                <div className="bp-field bp-field-full">
                  <label className="bp-label" htmlFor="bp-note">
                    调价备注（选填，将写入审计日志）
                  </label>
                  <input
                    id="bp-note"
                    type="text"
                    className="bp-input"
                    placeholder="例如：对齐 apib.ai 基准价 / 调整为 1.20x 倍率（+0.10 Credits）"
                    value={form.note}
                    onChange={(e) => setForm((prev) => ({ ...prev, note: e.target.value }))}
                  />
                </div>
              </div>

              {/* 下半区：实时试算卡片 */}
              <section className="bp-sim-card" aria-label="实时计费试算">
                <div className="bp-sim-head">
                  <div className="bp-sim-title">
                    <Calculator size={14} color="var(--accent)" />
                    <span>实时计费试算（Credits）</span>
                    <span className="bp-sim-source">
                      {simResult?.source === 'server' ? '服务端校准' : '实时预览'}
                    </span>
                  </div>

                  <div className="bp-sim-inputs">
                    {isTextMetric ? (
                      <>
                        <label className="bp-sim-input-item">
                          <span>输入</span>
                          <input
                            type="number"
                            min="0"
                            step="1000"
                            className="bp-sim-mini-input"
                            value={simInputTokens}
                            onChange={(e) => setSimInputTokens(e.target.value)}
                          />
                          <span>tok</span>
                        </label>
                        <label className="bp-sim-input-item">
                          <span>输出</span>
                          <input
                            type="number"
                            min="0"
                            step="1000"
                            className="bp-sim-mini-input"
                            value={simOutputTokens}
                            onChange={(e) => setSimOutputTokens(e.target.value)}
                          />
                          <span>tok</span>
                        </label>
                      </>
                    ) : (
                      <label className="bp-sim-input-item">
                        <span>示例用量</span>
                        <input
                          type="number"
                          min="0"
                          step="1"
                          className="bp-sim-mini-input"
                          value={simQuantity}
                          onChange={(e) => setSimQuantity(e.target.value)}
                        />
                        <span>{METRIC_UNIT_LABELS[form.metric]}</span>
                      </label>
                    )}
                  </div>
                </div>

                <div className="bp-sim-metrics">
                  <div className="bp-sim-metric">
                    <span className="bp-sim-metric-label">上游三方成本</span>
                    <span
                      className="bp-sim-metric-val is-upstream"
                      title={simUpstreamFmt.exactTitle}
                    >
                      {simUpstreamFmt.text}
                    </span>
                  </div>
                  <div className="bp-sim-metric">
                    <span className="bp-sim-metric-label">平台加价毛利</span>
                    <span
                      className={`bp-sim-metric-val ${draftBelowRedline ? 'is-danger' : 'is-markup'}`}
                      title={simMarkupFmt.exactTitle}
                    >
                      {simMarkupFmt.text}
                    </span>
                  </div>
                  <div className="bp-sim-metric">
                    <span className="bp-sim-metric-label">
                      用户实付总额（单价 <span className="bp-mono">{previewFinalFmt.text}</span>）
                    </span>
                    <span className="bp-sim-metric-val is-total" title={simTotalFmt.exactTitle}>
                      {simTotalFmt.text}
                    </span>
                  </div>
                </div>

                <div className="bp-sim-footnote">
                  计费体系按 Credits（积分）结算，参考换算{' '}
                  <span className="bp-mono">1 Credit ≈ ¥{CNY_PER_CREDIT.toFixed(2)}</span>
                  （<span className="bp-mono">$1 = 10 Credits</span>）
                </div>
              </section>
            </div>

            <div className="bp-modal-footer">
              {formError && <span className="bp-form-error">{formError}</span>}
              <div className="bp-modal-footer-btns">
                <button
                  type="button"
                  className="bp-btn"
                  disabled={saving}
                  onClick={() => setEditorOpen(false)}
                >
                  取消
                </button>
                <button type="submit" className="bp-btn bp-btn-primary" disabled={saving}>
                  {saving ? '保存中…' : '保存并立即生效'}
                </button>
              </div>
            </div>
          </form>
        </div>
      )}

      {/* 站内二次确认弹窗（恢复推荐 1.20x 模板 / 删除规则，禁止使用 window.confirm） */}
      {confirmModal && (
        <div
          className="bp-overlay"
          role="dialog"
          aria-modal="true"
          aria-labelledby="bp-confirm-title"
          onClick={(e) => {
            if (e.target === e.currentTarget && !confirmPending) setConfirmModal(null);
          }}
        >
          <div className="bp-modal bp-confirm-modal">
            <div className="bp-modal-header">
              <h2 id="bp-confirm-title" className="bp-modal-title">
                {confirmModal.kind === 'reset_recommended'
                  ? '确认恢复推荐 1.20x 费率模板？'
                  : '确认删除该费率规则？'}
              </h2>
              <button
                type="button"
                className="bp-icon-btn"
                aria-label="关闭确认弹窗"
                disabled={confirmPending}
                onClick={() => setConfirmModal(null)}
              >
                <X size={16} />
              </button>
            </div>

            <div className="bp-modal-body bp-confirm-body">
              {confirmModal.kind === 'reset_recommended' ? (
                <>
                  <p className="bp-confirm-desc">
                    此操作将把平台费率规则重置为对齐 apib.ai 的推荐{' '}
                    <strong className="bp-mono">1.20x（+20%）</strong>{' '}
                    基准模板，所有变更将写入调价审计日志并免重启热生效。
                  </p>
                  <div className="bp-confirm-tip">
                    <RotateCcw size={14} />
                    <span>如需保留个别自定义模型的特殊加价，请在恢复后单独微调对应规则。</span>
                  </div>
                </>
              ) : (
                <p className="bp-confirm-desc">
                  确定删除费率规则「<strong>{confirmModal.rule.model}</strong>（
                  <span className="bp-mono">{confirmModal.rule.upstreamModelId}</span>
                  ）」吗？删除后费率缓存将立即热更新。
                </p>
              )}
            </div>

            <div className="bp-modal-footer">
              <div className="bp-modal-footer-btns">
                <button
                  type="button"
                  className="bp-btn"
                  disabled={confirmPending}
                  onClick={() => setConfirmModal(null)}
                >
                  取消
                </button>
                <button
                  type="button"
                  className={`bp-btn ${confirmModal.kind === 'delete_rule' ? 'bp-btn-danger-solid' : 'bp-btn-primary'}`}
                  disabled={confirmPending}
                  onClick={() => void handleConfirmModalSubmit()}
                >
                  {confirmPending && <Loader2 size={12} className="bp-spin" />}
                  {confirmModal.kind === 'reset_recommended'
                    ? confirmPending
                      ? '恢复中…'
                      : '确认恢复 1.20x 模板'
                    : confirmPending
                      ? '删除中…'
                      : '确认删除'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* 500px 调价审计日志抽屉 */}
      {auditOpen && (
        <div
          className="bp-drawer-overlay"
          role="dialog"
          aria-modal="true"
          aria-labelledby="bp-audit-title"
          onClick={(e) => {
            if (e.target === e.currentTarget) setAuditOpen(false);
          }}
        >
          <aside className="bp-drawer">
            <div className="bp-modal-header">
              <div>
                <h2 id="bp-audit-title" className="bp-modal-title">
                  {auditRuleFilter ? `调价审计 · ${auditRuleFilter.model}` : '全局调价审计日志'}
                </h2>
                {auditRuleFilter && (
                  <div className="bp-model-id">{auditRuleFilter.upstreamModelId}</div>
                )}
              </div>
              <button
                type="button"
                className="bp-icon-btn"
                aria-label="关闭审计抽屉"
                onClick={() => setAuditOpen(false)}
              >
                <X size={16} />
              </button>
            </div>

            <div className="bp-drawer-body">
              {auditLoading ? (
                <div className="bp-state-box">正在加载调价记录…</div>
              ) : auditError ? (
                <div className="bp-state-box">
                  <div className="bp-state-title">加载失败</div>
                  <div className="bp-state-desc">{auditError}</div>
                </div>
              ) : auditLogs.length === 0 ? (
                <div className="bp-state-box">暂无调价审计记录</div>
              ) : (
                auditLogs.map((log) => {
                  const diffs = buildAuditDiffs(log.before, log.after);
                  return (
                    <article key={log.id} className="bp-audit-card">
                      <div className="bp-audit-meta">
                        <span className="bp-mono">{formatDateTime(log.createdAt)}</span>
                        <span>
                          {log.operator} · {AUDIT_ACTION_LABELS[log.action] ?? log.action}
                        </span>
                      </div>
                      <div className="bp-audit-model">
                        <span>{log.modelName}</span>
                        <span className="bp-model-id">{log.upstreamModelId}</span>
                      </div>

                      {diffs.length > 0 && (
                        <div className="bp-audit-diff">
                          {diffs.map((d) => (
                            <div key={d.label} className="bp-audit-diff-row">
                              <span className="bp-audit-diff-label">{d.label}</span>
                              <span className="bp-mono">
                                <span className="bp-audit-old">{d.oldText}</span>
                                <span className="bp-audit-arrow">→</span>
                                <span className="bp-audit-new">{d.newText}</span>
                              </span>
                            </div>
                          ))}
                        </div>
                      )}

                      {log.reason && <div className="bp-audit-reason">备注：{log.reason}</div>}
                    </article>
                  );
                })
              )}
            </div>
          </aside>
        </div>
      )}

      {/* Toast 轻提示 */}
      {toast && (
        <div
          className={`bp-toast ${toast.type === 'ok' ? 'is-ok' : 'is-danger'}`}
          role="status"
          aria-live="polite"
        >
          {toast.message}
        </div>
      )}
    </div>
  );
};

export default AdminPricePanel;
