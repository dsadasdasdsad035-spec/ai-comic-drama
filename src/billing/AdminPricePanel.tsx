import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Calculator,
  History,
  Plus,
  RefreshCw,
  Search,
  ShieldAlert,
  Trash2,
  X,
} from 'lucide-react';
import {
  BillingApiError,
  createAdminPriceRule,
  deleteAdminPriceRule,
  listAdminPriceAuditLogs,
  listAdminPriceRules,
  simulateAdminPrice,
  toggleAdminPriceRule,
  updateAdminPriceRule,
} from './billingApi';
import {
  CAPABILITY_LABELS,
  CAPABILITY_TAB_LABELS,
  computeFinalUnitMicro,
  computeLocalSimulation,
  DEFAULT_METRIC_BY_CAPABILITY,
  formatCurrencyMicro,
  formatMarkupRate,
  METRIC_UNIT_LABELS,
  microToYuan,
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
  yuanToMicro,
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
  metric: PriceMetric;
  specKey: string;
  upstreamModelId: string;
  model: string;
  pricingMode: PricingMode;
  upstreamYuan: string;
  markupFixedYuan: string;
  markupRate: string;
  enabled: boolean;
  note: string;
}

const CAPABILITY_TABS: CapabilityTab[] = ['all', 'text', 'image', 'video', 'audio'];

const METRIC_OPTIONS_BY_CAPABILITY: Record<PriceCapability, PriceMetric[]> = {
  text: ['text_in', 'text_out', 'request'],
  image: ['image', 'request'],
  video: ['video_second', 'request'],
  audio: ['audio_kchar', 'request'],
  vision: ['text_in', 'image', 'request'],
};

const AUDIT_ACTION_LABELS: Record<PriceAuditAction, string> = {
  create: '新建规则',
  update: '调整费率',
  toggle: '切换状态',
  delete: '删除规则',
};

function createEmptyForm(): EditorFormState {
  return {
    id: null,
    capability: 'image',
    metric: 'image',
    specKey: 'default',
    upstreamModelId: '',
    model: '',
    pricingMode: 'fixed_add',
    upstreamYuan: '0.20',
    markupFixedYuan: '0.10',
    markupRate: '0.10',
    enabled: true,
    note: '',
  };
}

function formFromRule(rule: PriceRule): EditorFormState {
  return {
    id: rule.id,
    capability: rule.capability,
    metric: rule.metric,
    specKey: rule.specKey || 'default',
    upstreamModelId: rule.upstreamModelId,
    model: rule.model,
    pricingMode: rule.pricingMode,
    upstreamYuan: microToYuan(rule.upstreamUnitMicro).toString(),
    markupFixedYuan: microToYuan(rule.markupFixedMicro).toString(),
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

function renderPricingModePill(mode: PricingMode) {
  const cls =
    mode === 'fixed_add'
      ? 'bp-pill bp-pill-fixed'
      : mode === 'rate_add'
        ? 'bp-pill bp-pill-rate'
        : 'bp-pill bp-pill-hybrid';
  return <span className={cls}>{PRICING_MODE_LABELS[mode]}</span>;
}

function renderRuleMarkupCell(rule: PriceRule) {
  const unit = METRIC_UNIT_LABELS[rule.metric] || '次';
  if (rule.pricingMode === 'fixed_add') {
    const fmt = formatCurrencyMicro(rule.markupFixedMicro, { showSign: true });
    return (
      <span className="bp-price-markup" title={fmt.exactTitle}>
        {fmt.text}
        <span className="bp-unit-sub">/ {unit}</span>
      </span>
    );
  }
  if (rule.pricingMode === 'rate_add') {
    return <span className="bp-price-markup">{formatMarkupRate(rule.markupRate)}</span>;
  }
  const fixedFmt = formatCurrencyMicro(rule.markupFixedMicro, { showSign: true });
  return (
    <span className="bp-price-markup" title={`${formatMarkupRate(rule.markupRate)} ${fixedFmt.exactTitle}`}>
      +{rule.markupRate.toFixed(2)} 费率 / {fixedFmt.text}
    </span>
  );
}

function renderRuleFinalCell(rule: PriceRule) {
  const unit = METRIC_UNIT_LABELS[rule.metric] || '次';
  const fmt = formatCurrencyMicro(rule.finalUnitMicro);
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

  const oldMode = before?.pricingMode ? PRICING_MODE_LABELS[before.pricingMode] : '-';
  const newMode = after?.pricingMode ? PRICING_MODE_LABELS[after.pricingMode] : '-';
  pushIfChanged('加价模式', oldMode, newMode);

  const oldUpstream =
    before?.upstreamUnitMicro != null ? formatCurrencyMicro(before.upstreamUnitMicro).text : '-';
  const newUpstream =
    after?.upstreamUnitMicro != null ? formatCurrencyMicro(after.upstreamUnitMicro).text : '-';
  pushIfChanged('上游单价', oldUpstream, newUpstream);

  const oldRate = before?.markupRate != null ? `+${before.markupRate.toFixed(2)}` : '-';
  const newRate = after?.markupRate != null ? `+${after.markupRate.toFixed(2)}` : '-';
  pushIfChanged('费率加成', oldRate, newRate);

  const oldFixed =
    before?.markupFixedMicro != null ? formatCurrencyMicro(before.markupFixedMicro, { showSign: true }).text : '-';
  const newFixed =
    after?.markupFixedMicro != null ? formatCurrencyMicro(after.markupFixedMicro, { showSign: true }).text : '-';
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
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [search, setSearch] = useState('');

  const [togglingIds, setTogglingIds] = useState<Record<string, boolean>>({});
  const [toast, setToast] = useState<ToastState | null>(null);
  const toastTimerRef = useRef<number | null>(null);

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

  const showToast = useCallback((type: 'ok' | 'danger', message: string) => {
    setToast({ type, message });
    if (toastTimerRef.current != null) {
      window.clearTimeout(toastTimerRef.current);
    }
    toastTimerRef.current = window.setTimeout(() => {
      setToast(null);
    }, 3200);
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
      const list = await listAdminPriceRules();
      setRules(list);
    } catch (err) {
      if (err instanceof BillingApiError && (err.status === 401 || err.status === 403)) {
        setForbidden(true);
      } else {
        setError(err instanceof Error ? err.message : '加载费率规则失败');
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void fetchRules();
  }, [fetchRules]);

  // Esc 关闭抽屉或弹窗
  useEffect(() => {
    if (!auditOpen && !editorOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (auditOpen) {
          setAuditOpen(false);
        } else if (editorOpen && !saving) {
          setEditorOpen(false);
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [auditOpen, editorOpen, saving]);

  const filteredRules = useMemo(() => {
    const q = search.trim().toLowerCase();
    return rules.filter((r) => {
      if (capTab !== 'all' && r.capability !== capTab) return false;
      if (statusFilter === 'enabled' && !r.enabled) return false;
      if (statusFilter === 'disabled' && r.enabled) return false;
      if (q) {
        const hay = `${r.model} ${r.upstreamModelId} ${r.specKey} ${r.note}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [rules, capTab, statusFilter, search]);

  const openCreateModal = () => {
    const next = createEmptyForm();
    if (capTab !== 'all') {
      next.capability = capTab;
      next.metric = DEFAULT_METRIC_BY_CAPABILITY[capTab];
    }
    setForm(next);
    setFormError(null);
    setSimQuantity(next.capability === 'video' ? '5' : '1');
    setSimInputTokens('10000');
    setSimOutputTokens('2000');
    setEditorOpen(true);
  };

  const openEditModal = (rule: PriceRule) => {
    setForm(formFromRule(rule));
    setFormError(null);
    setSimQuantity(rule.capability === 'video' ? '5' : '1');
    setSimInputTokens('10000');
    setSimOutputTokens('2000');
    setEditorOpen(true);
  };

  // 实时试算：先做零延迟本地预览，再防抖调用服务端 simulate 接口校准
  useEffect(() => {
    if (!editorOpen) return;
    const upYuan = parseNonNegativeNumber(form.upstreamYuan) ?? 0;
    const fixedYuan = parseNonNegativeNumber(form.markupFixedYuan) ?? 0;
    const rate = parseNonNegativeNumber(form.markupRate) ?? 0;
    const qty = parseNonNegativeNumber(simQuantity) ?? 1;
    const inTok = parseNonNegativeNumber(simInputTokens) ?? 10000;
    const outTok = parseNonNegativeNumber(simOutputTokens) ?? 2000;

    const req = {
      capability: form.capability,
      upstreamModelId: form.upstreamModelId.trim() || '*',
      metric: form.metric,
      specKey: form.specKey.trim() || 'default',
      pricingMode: form.pricingMode,
      upstreamUnitMicro: yuanToMicro(upYuan),
      markupRate: rate,
      markupFixedMicro: yuanToMicro(fixedYuan),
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
    form.metric,
    form.specKey,
    form.upstreamModelId,
    form.pricingMode,
    form.upstreamYuan,
    form.markupFixedYuan,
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
      setFormError('请填写上游 Model ID（例如 gpt-4o 或 *）');
      return;
    }

    const upYuan = parseNonNegativeNumber(form.upstreamYuan);
    const fixedYuan = parseNonNegativeNumber(form.markupFixedYuan);
    const rate = parseNonNegativeNumber(form.markupRate);

    if (upYuan === null) {
      setFormError('上游成本价不能为负数');
      return;
    }
    if (form.pricingMode !== 'rate_add' && fixedYuan === null) {
      setFormError('固定加价不能为负数（支持填 0 表示原价透传）');
      return;
    }
    if (form.pricingMode !== 'fixed_add' && rate === null) {
      setFormError('费率加成不能为负数（支持填 0 表示原价透传）');
      return;
    }

    const payload: PriceRulePayload = {
      capability: form.capability,
      model,
      upstreamModelId,
      metric: form.metric,
      specKey: form.specKey.trim() || 'default',
      pricingMode: form.pricingMode,
      upstreamUnitMicro: yuanToMicro(upYuan),
      markupRate: form.pricingMode === 'fixed_add' ? 0 : (rate ?? 0),
      markupFixedMicro: form.pricingMode === 'rate_add' ? 0 : yuanToMicro(fixedYuan ?? 0),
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

  const handleDeleteRule = async (rule: PriceRule) => {
    if (!window.confirm(`确定删除费率规则「${rule.model} (${rule.upstreamModelId})」吗？`)) {
      return;
    }
    try {
      await deleteAdminPriceRule(rule.id);
      setRules((prev) => prev.filter((item) => item.id !== rule.id));
      showToast('ok', `已删除 ${rule.model}，费率缓存已热更新`);
    } catch (err) {
      showToast('danger', err instanceof Error ? err.message : '删除失败');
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
  const simUpstreamFmt = formatCurrencyMicro(simResult?.upstreamCostMicro ?? 0, {
    decimals: isTextMetric ? 4 : 2,
  });
  const simMarkupFmt = formatCurrencyMicro(simResult?.platformMarkupMicro ?? 0, {
    decimals: isTextMetric ? 4 : 2,
    showSign: true,
  });
  const simTotalFmt = formatCurrencyMicro(simResult?.totalChargeMicro ?? 0, {
    decimals: isTextMetric ? 4 : 2,
  });

  const previewFinalUnit = computeFinalUnitMicro(
    yuanToMicro(parseNonNegativeNumber(form.upstreamYuan) ?? 0),
    form.pricingMode,
    parseNonNegativeNumber(form.markupRate) ?? 0,
    yuanToMicro(parseNonNegativeNumber(form.markupFixedYuan) ?? 0),
  );
  const previewFinalFmt = formatCurrencyMicro(previewFinalUnit);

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
              placeholder="搜索模型名称或上游 ID…"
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
            <RefreshCw size={13} />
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
                  <th>能力类型</th>
                  <th>加价模式</th>
                  <th className="bp-th-right">上游成本价</th>
                  <th className="bp-th-right">平台加价</th>
                  <th className="bp-th-right">用户最终售价</th>
                  <th className="bp-th-right">单次/参考毛利</th>
                  <th className="bp-th-center">状态</th>
                  <th className="bp-th-right">操作</th>
                </tr>
              </thead>
              <tbody>
                {filteredRules.map((rule) => {
                  const unit = METRIC_UNIT_LABELS[rule.metric] || '次';
                  const upstreamFmt = formatCurrencyMicro(rule.upstreamUnitMicro);
                  const marginFmt = formatCurrencyMicro(rule.marginUnitMicro, { showSign: true });
                  const marginCls =
                    rule.marginUnitMicro < 0
                      ? 'bp-price-margin-neg'
                      : rule.marginUnitMicro === 0
                        ? 'bp-price-margin-zero'
                        : 'bp-price-margin';

                  return (
                    <tr key={rule.id} className={rule.enabled ? '' : 'bp-row-disabled'}>
                      <td>
                        <div className="bp-model-cell">
                          <span className="bp-model-name">
                            {rule.model}
                            {rule.specKey && rule.specKey !== 'default' ? ` · ${rule.specKey}` : ''}
                          </span>
                          <span className="bp-model-id">{rule.upstreamModelId}</span>
                        </div>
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
                      <td className="bp-num">{renderRuleMarkupCell(rule)}</td>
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
                            onClick={() => void handleDeleteRule(rule)}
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
                      setForm((prev) => ({
                        ...prev,
                        capability: nextCap,
                        metric: DEFAULT_METRIC_BY_CAPABILITY[nextCap],
                      }));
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
                  <div style={{ display: 'flex', gap: 6 }}>
                    <select
                      id="bp-metric"
                      className="bp-select"
                      style={{ flex: 1 }}
                      value={form.metric}
                      onChange={(e) =>
                        setForm((prev) => ({ ...prev, metric: e.target.value as PriceMetric }))
                      }
                    >
                      {METRIC_OPTIONS_BY_CAPABILITY[form.capability].map((m) => (
                        <option key={m} value={m}>
                          {m} ({METRIC_UNIT_LABELS[m]})
                        </option>
                      ))}
                    </select>
                    <input
                      type="text"
                      className="bp-input bp-mono"
                      style={{ width: 92 }}
                      placeholder="default"
                      value={form.specKey}
                      onChange={(e) => setForm((prev) => ({ ...prev, specKey: e.target.value }))}
                    />
                  </div>
                </div>

                <div className="bp-field">
                  <label className="bp-label" htmlFor="bp-upstream-id">
                    上游 Model ID（apib.ai）
                  </label>
                  <input
                    id="bp-upstream-id"
                    type="text"
                    className="bp-input bp-mono"
                    placeholder="如 seedream-3.0 或 *"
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
                    placeholder="如 Seedream 3.0 图像生成"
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

                {/* 上游成本价 */}
                <div className="bp-field">
                  <label className="bp-label" htmlFor="bp-upstream-price">
                    上游成本价（元 / {METRIC_UNIT_LABELS[form.metric]}）
                  </label>
                  <div className="bp-input-group">
                    <span className="bp-input-prefix">¥</span>
                    <input
                      id="bp-upstream-price"
                      type="number"
                      min="0"
                      step="0.0001"
                      className="bp-input-bare"
                      value={form.upstreamYuan}
                      onChange={(e) =>
                        setForm((prev) => ({ ...prev, upstreamYuan: e.target.value }))
                      }
                    />
                  </div>
                </div>

                {/* 平台加价输入 */}
                {form.pricingMode === 'fixed_add' && (
                  <div className="bp-field">
                    <label className="bp-label" htmlFor="bp-fixed-add">
                      平台固定加价（0 = 原价透传）
                    </label>
                    <div className="bp-input-group">
                      <span className="bp-input-prefix">+¥</span>
                      <input
                        id="bp-fixed-add"
                        type="number"
                        min="0"
                        step="0.0001"
                        className="bp-input-bare"
                        value={form.markupFixedYuan}
                        onChange={(e) =>
                          setForm((prev) => ({ ...prev, markupFixedYuan: e.target.value }))
                        }
                      />
                    </div>
                  </div>
                )}

                {form.pricingMode === 'rate_add' && (
                  <div className="bp-field">
                    <label className="bp-label" htmlFor="bp-rate-add">
                      平台费率加成（0.10 = +10%）
                    </label>
                    <div className="bp-input-group">
                      <span className="bp-input-prefix">+</span>
                      <input
                        id="bp-rate-add"
                        type="number"
                        min="0"
                        step="0.01"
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
                        费率加成（0.10 = +10%）
                      </label>
                      <div className="bp-input-group">
                        <span className="bp-input-prefix">+</span>
                        <input
                          id="bp-hybrid-rate"
                          type="number"
                          min="0"
                          step="0.01"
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
                        固定加价（元 / {METRIC_UNIT_LABELS[form.metric]}）
                      </label>
                      <div className="bp-input-group">
                        <span className="bp-input-prefix">+¥</span>
                        <input
                          id="bp-hybrid-fixed"
                          type="number"
                          min="0"
                          step="0.0001"
                          className="bp-input-bare"
                          value={form.markupFixedYuan}
                          onChange={(e) =>
                            setForm((prev) => ({ ...prev, markupFixedYuan: e.target.value }))
                          }
                        />
                      </div>
                    </div>
                  </>
                )}

                <div className="bp-field bp-field-full">
                  <label className="bp-label" htmlFor="bp-note">
                    调价备注（选填，将写入审计日志）
                  </label>
                  <input
                    id="bp-note"
                    type="text"
                    className="bp-input"
                    placeholder="例如：上游降价同步调整 / 生图统一加价 ¥0.10"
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
                    <span>实时计费试算</span>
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
                    <span className="bp-sim-metric-val is-markup" title={simMarkupFmt.exactTitle}>
                      {simMarkupFmt.text}
                    </span>
                  </div>
                  <div className="bp-sim-metric">
                    <span className="bp-sim-metric-label">
                      用户实付总额（单价 {previewFinalFmt.text}）
                    </span>
                    <span className="bp-sim-metric-val is-total" title={simTotalFmt.exactTitle}>
                      {simTotalFmt.text}
                    </span>
                  </div>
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
                              <span style={{ color: 'var(--muted)' }}>{d.label}</span>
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
