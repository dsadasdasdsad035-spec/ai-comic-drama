import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Activity,
  ChevronLeft,
  ChevronRight,
  CreditCard,
  ReceiptText,
  RefreshCw,
  Scale,
  Search,
  ShieldAlert,
  ShieldCheck,
  SlidersHorizontal,
  Users,
  X,
  type LucideIcon,
} from 'lucide-react';
import { AdminPricePanel } from './AdminPricePanel';
import { AdminOpsCenter } from './AdminOpsCenter';
import { adjustAdminBalance, type AdjustBalanceDirection } from '../billingApi';
import {
  BillingApiError,
  listAdminOrders,
  listAdminUsage,
  listAdminUsers,
  reconcileAdminOrder,
} from './billingApi';
import {
  AdminOrderItem,
  AdminOrdersSummary,
  AdminUsageItem,
  AdminUsageSummary,
  AdminUserItem,
  AdminUsersSummary,
  BillingLedgerStatus,
  BillingUserRole,
  CAPABILITY_LABELS,
  formatCurrencyMicro,
  getProviderKindBadgeTone,
  getProviderKindLabel,
  PriceCapability,
} from './billingTypes';
import './billing.css';

type ConsoleTab = 'ops_dashboard' | 'ops_reconcile' | 'pricing' | 'usage' | 'orders' | 'users';
type TimeRange = 'all' | 'today' | '7d' | '30d';

interface ToastState {
  type: 'ok' | 'danger';
  message: string;
}

const PAGE_SIZE = 20;

const CONSOLE_TABS: Array<{ id: ConsoleTab; label: string; icon: LucideIcon }> = [
  { id: 'ops_dashboard', label: '运营大屏', icon: Activity },
  { id: 'ops_reconcile', label: '财务对账', icon: Scale },
  { id: 'pricing', label: '计费定价设置', icon: SlidersHorizontal },
  { id: 'usage', label: '全平台消费账单', icon: ReceiptText },
  { id: 'orders', label: '全平台支付订单', icon: CreditCard },
  { id: 'users', label: '会员与余额概览', icon: Users },
];

const EMPTY_USAGE_SUMMARY: AdminUsageSummary = {
  totalCostMicro: 0,
  totalProfitMicro: 0,
  totalRevenueMicro: 0,
  totalCalls: 0,
  chargedCount: 0,
  refundedCount: 0,
  heldCount: 0,
};

const EMPTY_ORDERS_SUMMARY: AdminOrdersSummary = {
  totalPaidMicro: 0,
  paidCount: 0,
  pendingCount: 0,
  failedCount: 0,
  closedCount: 0,
  totalCount: 0,
};

const EMPTY_USERS_SUMMARY: AdminUsersSummary = {
  totalUsers: 0,
  adminCount: 0,
  memberCount: 0,
  totalBalanceMicro: 0,
  totalRechargedMicro: 0,
  totalSpentMicro: 0,
};

function formatDateTime(iso: string): string {
  if (!iso) return '-';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

function timeRangeToFrom(range: TimeRange): string | undefined {
  if (range === 'all') return undefined;
  const now = new Date();
  let start: Date;
  if (range === 'today') {
    start = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0, 0);
  } else if (range === '7d') {
    start = new Date(now.getTime() - 7 * 86_400_000);
  } else {
    start = new Date(now.getTime() - 30 * 86_400_000);
  }
  return start.toISOString();
}

function renderUsageStatus(status: BillingLedgerStatus) {
  switch (status) {
    case 'charged':
      return <span className="bp-status-pill is-ok">已扣费</span>;
    case 'refunded':
      return <span className="bp-status-pill is-warn">失败退还</span>;
    case 'held':
      return <span className="bp-status-pill is-accent">预扣中</span>;
    case 'failed':
      return <span className="bp-status-pill is-danger">扣费失败</span>;
    default:
      return <span className="bp-status-pill is-muted">{status}</span>;
  }
}

function renderOrderStatus(status: string) {
  switch (status) {
    case 'paid':
      return <span className="bp-status-pill is-ok">已支付</span>;
    case 'pending':
      return <span className="bp-status-pill is-warn">待支付</span>;
    case 'closed':
      return <span className="bp-status-pill is-muted">已关闭</span>;
    case 'failed':
    case 'error':
      return <span className="bp-status-pill is-danger">支付异常</span>;
    default:
      return <span className="bp-status-pill is-muted">{status || '-'}</span>;
  }
}

function canReconcileOrder(status: string): boolean {
  return status !== 'paid';
}

export interface BillingAdminConsoleProps {
  initialTab?: ConsoleTab;
}

export const BillingAdminConsole: React.FC<BillingAdminConsoleProps> = ({
  initialTab = 'ops_dashboard',
}) => {
  const [activeTab, setActiveTab] = useState<ConsoleTab>(initialTab);
  const [forbidden, setForbidden] = useState(false);
  const [toast, setToast] = useState<ToastState | null>(null);
  const toastTimerRef = useRef<number | null>(null);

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

  /* ===== Tab 2: 全平台消费账单 ===== */
  const [usageItems, setUsageItems] = useState<AdminUsageItem[]>([]);
  const [usageTotal, setUsageTotal] = useState(0);
  const [usageSummary, setUsageSummary] = useState<AdminUsageSummary>(EMPTY_USAGE_SUMMARY);
  const [usageLoading, setUsageLoading] = useState(false);
  const [usageError, setUsageError] = useState<string | null>(null);
  const [usageKeywordInput, setUsageKeywordInput] = useState('');
  const [usageKeyword, setUsageKeyword] = useState('');
  const [usageUserId, setUsageUserId] = useState('');
  const [usageUserEmail, setUsageUserEmail] = useState('');
  const [usageCap, setUsageCap] = useState<PriceCapability | 'all'>('all');
  const [usageStatus, setUsageStatus] = useState<BillingLedgerStatus | 'all'>('all');
  const [usageRange, setUsageRange] = useState<TimeRange>('all');
  const [usagePage, setUsagePage] = useState(0);

  useEffect(() => {
    const t = window.setTimeout(() => {
      setUsageKeyword(usageKeywordInput.trim());
      setUsagePage(0);
    }, 260);
    return () => window.clearTimeout(t);
  }, [usageKeywordInput]);

  const fetchUsage = useCallback(async () => {
    setUsageLoading(true);
    setUsageError(null);
    try {
      const res = await listAdminUsage({
        keyword: usageKeyword || undefined,
        userId: usageUserId || undefined,
        capability: usageCap,
        status: usageStatus,
        from: timeRangeToFrom(usageRange),
        limit: PAGE_SIZE,
        offset: usagePage * PAGE_SIZE,
      });
      setUsageItems(res.items);
      setUsageTotal(res.total);
      setUsageSummary(res.summary);
    } catch (err) {
      if (err instanceof BillingApiError && (err.status === 401 || err.status === 403)) {
        setForbidden(true);
      } else {
        setUsageError(err instanceof Error ? err.message : '加载全平台消费账单失败');
      }
    } finally {
      setUsageLoading(false);
    }
  }, [usageKeyword, usageUserId, usageCap, usageStatus, usageRange, usagePage]);

  useEffect(() => {
    if (activeTab === 'usage') {
      void fetchUsage();
    }
  }, [activeTab, fetchUsage]);

  /* ===== Tab 3: 全平台支付订单 ===== */
  const [orderItems, setOrderItems] = useState<AdminOrderItem[]>([]);
  const [orderTotal, setOrderTotal] = useState(0);
  const [orderSummary, setOrderSummary] = useState<AdminOrdersSummary>(EMPTY_ORDERS_SUMMARY);
  const [orderLoading, setOrderLoading] = useState(false);
  const [orderError, setOrderError] = useState<string | null>(null);
  const [orderKeywordInput, setOrderKeywordInput] = useState('');
  const [orderKeyword, setOrderKeyword] = useState('');
  const [orderStatus, setOrderStatus] = useState<string>('all');
  const [orderRange, setOrderRange] = useState<TimeRange>('all');
  const [orderPage, setOrderPage] = useState(0);
  const [reconcilingIds, setReconcilingIds] = useState<Record<string, boolean>>({});

  useEffect(() => {
    const t = window.setTimeout(() => {
      setOrderKeyword(orderKeywordInput.trim());
      setOrderPage(0);
    }, 260);
    return () => window.clearTimeout(t);
  }, [orderKeywordInput]);

  const fetchOrders = useCallback(async () => {
    setOrderLoading(true);
    setOrderError(null);
    try {
      const res = await listAdminOrders({
        keyword: orderKeyword || undefined,
        status: orderStatus === 'all' ? 'all' : orderStatus,
        from: timeRangeToFrom(orderRange),
        limit: PAGE_SIZE,
        offset: orderPage * PAGE_SIZE,
      });
      setOrderItems(res.items);
      setOrderTotal(res.total);
      setOrderSummary(res.summary);
    } catch (err) {
      if (err instanceof BillingApiError && (err.status === 401 || err.status === 403)) {
        setForbidden(true);
      } else {
        setOrderError(err instanceof Error ? err.message : '加载全平台支付订单失败');
      }
    } finally {
      setOrderLoading(false);
    }
  }, [orderKeyword, orderStatus, orderRange, orderPage]);

  useEffect(() => {
    if (activeTab === 'orders') {
      void fetchOrders();
    }
  }, [activeTab, fetchOrders]);

  const handleReconcile = async (order: AdminOrderItem) => {
    const orderKey = order.id || order.tradeOrderId;
    if (!orderKey || reconcilingIds[orderKey]) return;
    setReconcilingIds((prev) => ({ ...prev, [orderKey]: true }));
    try {
      const result = await reconcileAdminOrder(orderKey);
      showToast('ok', result.message || `查单完成，当前状态：${result.status}`);
      await fetchOrders();
    } catch (err) {
      showToast('danger', err instanceof Error ? err.message : '主动查单对账失败');
    } finally {
      setReconcilingIds((prev) => {
        const next = { ...prev };
        delete next[orderKey];
        return next;
      });
    }
  };

  /* ===== Tab 4: 会员与余额概览 ===== */
  const [userItems, setUserItems] = useState<AdminUserItem[]>([]);
  const [userTotal, setUserTotal] = useState(0);
  const [userSummary, setUserSummary] = useState<AdminUsersSummary>(EMPTY_USERS_SUMMARY);
  const [userLoading, setUserLoading] = useState(false);
  const [userError, setUserError] = useState<string | null>(null);
  const [userKeywordInput, setUserKeywordInput] = useState('');
  const [userKeyword, setUserKeyword] = useState('');
  const [userRoleFilter, setUserRoleFilter] = useState<BillingUserRole | 'all'>('all');
  const [userPage, setUserPage] = useState(0);
  const [adjustModalOpen, setAdjustModalOpen] = useState(false);
  const [adjustDirection, setAdjustDirection] = useState<AdjustBalanceDirection>('increase');
  const [adjustAmount, setAdjustAmount] = useState('');
  const [adjustReason, setAdjustReason] = useState('');
  const [adjustingBalance, setAdjustingBalance] = useState(false);

  const handleAdjustBalance = useCallback(async () => {
    if (adjustingBalance) return;
    const parsed = Number(adjustAmount);
    if (!Number.isFinite(parsed) || parsed <= 0) {
      showToast('danger', '请输入大于 0 的调账积分');
      return;
    }
    setAdjustingBalance(true);
    try {
      const res = await adjustAdminBalance({
        direction: adjustDirection,
        amount: parsed,
        reason: adjustReason.trim() || '管理员手工调账',
      });
      const sign = res.direction === 'decrease' ? '-' : '+';
      showToast(
        'ok',
        `手工调账成功：${sign}${res.amount_credits.toFixed(2)} 积分（${res.reason}），当前可用 ${res.balance_after_credits.toFixed(2)} 积分`,
      );
      setAdjustAmount('');
      setAdjustReason('');
      setAdjustModalOpen(false);
      window.dispatchEvent(new CustomEvent('sb:billing-wallet-updated', { detail: res.wallet }));
      if (activeTab === 'users') {
        const fresh = await listAdminUsers({
          keyword: userKeyword.trim() || undefined,
          role: userRoleFilter === 'all' ? undefined : userRoleFilter,
          limit: PAGE_SIZE,
          offset: userPage * PAGE_SIZE,
        });
        setUserItems(fresh.items);
        setUserTotal(fresh.total);
        setUserSummary(fresh.summary);
      }
    } catch (err) {
      showToast('danger', err instanceof Error ? err.message : '管理员手工调账失败');
    } finally {
      setAdjustingBalance(false);
    }
  }, [adjustingBalance, adjustAmount, adjustDirection, adjustReason, showToast, activeTab, userKeyword, userRoleFilter, userPage]);

  useEffect(() => {
    const t = window.setTimeout(() => {
      setUserKeyword(userKeywordInput.trim());
      setUserPage(0);
    }, 260);
    return () => window.clearTimeout(t);
  }, [userKeywordInput]);

  const fetchUsers = useCallback(async () => {
    setUserLoading(true);
    setUserError(null);
    try {
      const res = await listAdminUsers({
        keyword: userKeyword || undefined,
        role: userRoleFilter,
        limit: PAGE_SIZE,
        offset: userPage * PAGE_SIZE,
      });
      setUserItems(res.items);
      setUserTotal(res.total);
      setUserSummary(res.summary);
    } catch (err) {
      if (err instanceof BillingApiError && (err.status === 401 || err.status === 403)) {
        setForbidden(true);
      } else {
        setUserError(err instanceof Error ? err.message : '加载会员与余额列表失败');
      }
    } finally {
      setUserLoading(false);
    }
  }, [userKeyword, userRoleFilter, userPage]);

  useEffect(() => {
    if (activeTab === 'users') {
      void fetchUsers();
    }
  }, [activeTab, fetchUsers]);

  const openUserUsage = (user: AdminUserItem) => {
    setUsageUserId(user.id);
    setUsageUserEmail(user.email);
    setUsagePage(0);
    setActiveTab('usage');
  };

  if (forbidden) {
    return (
      <div className="bp-guard-page" data-billing-admin-forbidden>
        <section className="bp-guard-card" role="region" aria-labelledby="billing-admin-forbidden-title">
          <div className="bp-guard-icon" aria-hidden="true">
            <ShieldAlert size={24} />
          </div>
          <h2 id="billing-admin-forbidden-title" className="bp-guard-title">
            仅管理员可访问计费与账单管理
          </h2>
          <p className="bp-guard-desc">
            全平台计费定价、消费账单、支付订单对账与会员余额数据仅对平台管理员开放，请使用管理员账号登录后重试。
          </p>
        </section>
      </div>
    );
  }

  const usageTotalPages = Math.max(1, Math.ceil(usageTotal / PAGE_SIZE));
  const orderTotalPages = Math.max(1, Math.ceil(orderTotal / PAGE_SIZE));
  const userTotalPages = Math.max(1, Math.ceil(userTotal / PAGE_SIZE));

  const usageRevFmt = formatCurrencyMicro(usageSummary.totalRevenueMicro);
  const usageCostFmt = formatCurrencyMicro(usageSummary.totalCostMicro);
  const usageProfitFmt = formatCurrencyMicro(usageSummary.totalProfitMicro, { showSign: true });
  const ordersPaidFmt = formatCurrencyMicro(orderSummary.totalPaidMicro);
  const usersBalanceFmt = formatCurrencyMicro(userSummary.totalBalanceMicro);
  const usersRechargedFmt = formatCurrencyMicro(userSummary.totalRechargedMicro);
  const usersSpentFmt = formatCurrencyMicro(userSummary.totalSpentMicro);

  return (
    <div className="bp-console" data-billing-admin-console>
      {/* 顶部控制台栏 + 4 个核心 Tab */}
      <header className="bp-console-head">
        <div className="bp-console-head-left">
          <h1 className="bp-console-title">计费与账单管理</h1>
          <div className="bp-console-tabs" role="tablist" aria-label="计费管理功能区">
            {CONSOLE_TABS.map((tab) => {
              const Icon = tab.icon;
              return (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  className="bp-console-tab"
                  data-billing-tab={tab.id}
                  aria-selected={activeTab === tab.id}
                  onClick={() => setActiveTab(tab.id)}
                >
                  <Icon size={14} />
                  <span>{tab.label}</span>
                </button>
              );
            })}
          </div>
        </div>
        <div className="bp-console-head-right">
          <button
            type="button"
            className="bp-btn"
            onClick={() => setAdjustModalOpen((prev) => !prev)}
            disabled={adjustingBalance}
            title="管理员手工增加或减少积分（记入账单流水）"
          >
            <SlidersHorizontal size={13} aria-hidden="true" />
            <span>手工调账</span>
          </button>
        </div>
      </header>

      {adjustModalOpen && (
        <div className="bp-filter-bar" role="region" aria-label="管理员手工调账">
          <div className="bp-filter-group">
            <select
              className="bp-input"
              aria-label="调账方向"
              value={adjustDirection}
              onChange={(e) => setAdjustDirection(e.target.value as AdjustBalanceDirection)}
              disabled={adjustingBalance}
            >
              <option value="increase">增加 (+)</option>
              <option value="decrease">减少 (-)</option>
            </select>
            <input
              type="number"
              className="bp-input"
              min="0.01"
              step="any"
              placeholder="积分数量（如 100）"
              value={adjustAmount}
              onChange={(e) => setAdjustAmount(e.target.value)}
              disabled={adjustingBalance}
            />
            <input
              type="text"
              className="bp-input"
              placeholder="备注（默认：管理员手工调账）"
              value={adjustReason}
              onChange={(e) => setAdjustReason(e.target.value)}
              disabled={adjustingBalance}
            />
            <button
              type="button"
              className="bp-btn bp-btn-primary"
              onClick={() => void handleAdjustBalance()}
              disabled={adjustingBalance}
            >
              {adjustingBalance ? '提交中…' : '确认调账'}
            </button>
            <button
              type="button"
              className="bp-btn"
              onClick={() => setAdjustModalOpen(false)}
              disabled={adjustingBalance}
            >
              取消
            </button>
          </div>
        </div>
      )}

      <div className="bp-console-body">
        {/* Tab 1: 计费定价设置（复用现有 AdminPricePanel） */}
        {activeTab === 'ops_dashboard' && <AdminOpsCenter mode="dashboard" onToast={showToast} />}
        {activeTab === 'ops_reconcile' && <AdminOpsCenter mode="reconcile" onToast={showToast} />}
        {activeTab === 'pricing' && <AdminPricePanel embedded />}

        {/* Tab 2: 全平台消费账单 */}
        {activeTab === 'usage' && (
          <div className="bp-root" data-billing-pane="usage">
            <section className="bp-kpi-grid" aria-label="消费账单汇总">
              <div className="bp-kpi-card">
                <span className="bp-kpi-label">实付总额（营收）</span>
                <strong className="bp-kpi-value is-accent" title={usageRevFmt.exactTitle}>
                  {usageRevFmt.text}
                </strong>
                <span className="bp-kpi-sub">已扣费 {usageSummary.chargedCount} 笔</span>
              </div>
              <div className="bp-kpi-card">
                <span className="bp-kpi-label">上游三方成本</span>
                <strong className="bp-kpi-value" title={usageCostFmt.exactTitle}>
                  {usageCostFmt.text}
                </strong>
                <span className="bp-kpi-sub">按实际模型用量折算</span>
              </div>
              <div className="bp-kpi-card">
                <span className="bp-kpi-label">平台毛利</span>
                <strong
                  className={`bp-kpi-value ${usageSummary.totalProfitMicro < 0 ? 'is-danger' : 'is-ok'}`}
                  title={usageProfitFmt.exactTitle}
                >
                  {usageProfitFmt.text}
                </strong>
                <span className="bp-kpi-sub">实付总额 − 上游成本</span>
              </div>
              <div className="bp-kpi-card">
                <span className="bp-kpi-label">调用与退还</span>
                <strong className="bp-kpi-value">{usageSummary.totalCalls.toLocaleString()} 笔</strong>
                <span className="bp-kpi-sub">
                  退还 {usageSummary.refundedCount} 笔 · 预扣 {usageSummary.heldCount} 笔
                </span>
              </div>
            </section>

            <div className="bp-filter-bar">
              <div className="bp-filter-group">
                <div className="bp-search-wrap">
                  <Search size={13} className="bp-search-icon" />
                  <input
                    type="text"
                    className="bp-input bp-search-input"
                    placeholder="搜索用户邮箱 / 模型 / 追踪 ID…"
                    value={usageKeywordInput}
                    onChange={(e) => setUsageKeywordInput(e.target.value)}
                  />
                </div>

                {usageUserId && (
                  <span className="bp-filter-chip" title={`按用户 ID 筛选：${usageUserId}`}>
                    <span>用户：{usageUserEmail || usageUserId}</span>
                    <button
                      type="button"
                      className="bp-filter-chip-close"
                      aria-label="清除用户筛选"
                      onClick={() => {
                        setUsageUserId('');
                        setUsageUserEmail('');
                        setUsagePage(0);
                      }}
                    >
                      <X size={12} />
                    </button>
                  </span>
                )}

                <select
                  className="bp-select"
                  aria-label="能力类型筛选"
                  value={usageCap}
                  onChange={(e) => {
                    setUsageCap(e.target.value as PriceCapability | 'all');
                    setUsagePage(0);
                  }}
                >
                  <option value="all">全部能力</option>
                  <option value="text">文本</option>
                  <option value="image">图像</option>
                  <option value="video">视频</option>
                  <option value="audio">语音</option>
                  <option value="vision">视觉</option>
                </select>

                <select
                  className="bp-select"
                  aria-label="扣费状态筛选"
                  value={usageStatus}
                  onChange={(e) => {
                    setUsageStatus(e.target.value as BillingLedgerStatus | 'all');
                    setUsagePage(0);
                  }}
                >
                  <option value="all">全部状态</option>
                  <option value="charged">已扣费</option>
                  <option value="refunded">失败退还</option>
                  <option value="held">预扣中</option>
                  <option value="failed">扣费失败</option>
                </select>

                <select
                  className="bp-select"
                  aria-label="时间范围筛选"
                  value={usageRange}
                  onChange={(e) => {
                    setUsageRange(e.target.value as TimeRange);
                    setUsagePage(0);
                  }}
                >
                  <option value="all">全部时间</option>
                  <option value="today">今日</option>
                  <option value="7d">近 7 天</option>
                  <option value="30d">近 30 天</option>
                </select>
              </div>

              <button
                type="button"
                className="bp-btn"
                onClick={() => void fetchUsage()}
                disabled={usageLoading}
              >
                <RefreshCw size={13} className={usageLoading ? 'bp-spin' : ''} />
                刷新
              </button>
            </div>

            <main className="bp-content">
              <div className="bp-table-card">
                {usageLoading && usageItems.length === 0 ? (
                  <div className="bp-state-box">正在加载全平台消费账单…</div>
                ) : usageError ? (
                  <div className="bp-state-box">
                    <div className="bp-state-title">加载失败</div>
                    <div className="bp-state-desc">{usageError}</div>
                    <button type="button" className="bp-btn" onClick={() => void fetchUsage()}>
                      重新加载
                    </button>
                  </div>
                ) : usageItems.length === 0 ? (
                  <div className="bp-state-box">
                    <div className="bp-state-title">暂无匹配的消费账单</div>
                    <div className="bp-state-desc">可调整时间范围或筛选条件后重试。</div>
                  </div>
                ) : (
                  <>
                    <table className="bp-table">
                      <thead>
                        <tr>
                          <th>时间</th>
                          <th>用户</th>
                          <th>能力 &amp; 模型</th>
                          <th>渠道</th>
                          <th>用量详情</th>
                          <th className="bp-th-right">上游成本</th>
                          <th className="bp-th-right">平台毛利</th>
                          <th className="bp-th-right">实付总额</th>
                          <th className="bp-th-center">状态</th>
                          <th>来源 / 追踪 ID</th>
                        </tr>
                      </thead>
                      <tbody>
                        {usageItems.map((row) => {
                          const isRefunded = row.status === 'refunded';
                          const costFmt = formatCurrencyMicro(row.upstreamCostMicro);
                          const profitFmt = formatCurrencyMicro(row.platformProfitMicro, {
                            showSign: true,
                          });
                          const chargeFmt = formatCurrencyMicro(row.totalChargeMicro);
                          const profitCls =
                            row.platformProfitMicro < 0
                              ? 'bp-price-margin-neg'
                              : row.platformProfitMicro === 0
                                ? 'bp-price-margin-zero'
                                : 'bp-price-margin';

                          return (
                            <tr key={row.id} className={isRefunded ? 'bp-row-disabled' : ''}>
                              <td className="bp-cell-mono bp-cell-nowrap">
                                {formatDateTime(row.createdAt)}
                              </td>
                              <td>
                                <div className="bp-cell-stack">
                                  <span className="bp-cell-primary bp-cell-ellipsis" title={row.userEmail}>
                                    {row.userEmail}
                                  </span>
                                  {row.userId && (
                                    <span className="bp-cell-sub bp-mono">ID: {row.userId}</span>
                                  )}
                                </div>
                              </td>
                              <td>
                                <div className="bp-cell-stack">
                                  <span className="bp-cell-primary">
                                    <span className="bp-pill bp-pill-cap">
                                      {CAPABILITY_LABELS[row.capability] ?? row.capability}
                                    </span>{' '}
                                    {row.model}
                                  </span>
                                  {row.upstreamModelId && row.upstreamModelId !== row.model && (
                                    <span className="bp-cell-sub bp-mono">{row.upstreamModelId}</span>
                                  )}
                                </div>
                              </td>
                              <td>
                                {row.providerKind ? (
                                  <span
                                    className={`bp-provider-badge is-${getProviderKindBadgeTone(row.providerKind)}`}
                                    title={getProviderKindLabel(row.providerKind)}
                                  >
                                    {getProviderKindLabel(row.providerKind, { compact: true })}
                                  </span>
                                ) : (
                                  <span className="bp-provider-empty" title="历史记录未记录渠道">
                                    —
                                  </span>
                                )}
                              </td>
                              <td className="bp-cell-mono bp-cell-nowrap">{row.usageText}</td>
                              <td className="bp-num">
                                <span className="bp-price-upstream" title={costFmt.exactTitle}>
                                  {costFmt.text}
                                </span>
                              </td>
                              <td className="bp-num">
                                <span className={profitCls} title={profitFmt.exactTitle}>
                                  {isRefunded ? '¥0.00' : profitFmt.text}
                                </span>
                              </td>
                              <td className="bp-num">
                                <span
                                  className={isRefunded ? 'bp-price-upstream' : 'bp-price-final'}
                                  title={chargeFmt.exactTitle}
                                >
                                  {isRefunded ? `退 ${chargeFmt.text}` : chargeFmt.text}
                                </span>
                              </td>
                              <td style={{ textAlign: 'center' }}>{renderUsageStatus(row.status)}</td>
                              <td>
                                <div className="bp-cell-stack">
                                  <span className="bp-cell-sub">
                                    {row.clientType === 'desktop' ? '桌面端' : '网页端'}
                                    {row.projectName ? ` · ${row.projectName}` : ''}
                                  </span>
                                  {row.traceId && (
                                    <span
                                      className="bp-cell-mono bp-cell-ellipsis"
                                      title={row.traceId}
                                    >
                                      {row.traceId}
                                    </span>
                                  )}
                                </div>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>

                    <div className="bp-pagination">
                      <span className="bp-pagination-info">
                        共 {usageTotal.toLocaleString()} 条 · 第 {usagePage + 1} / {usageTotalPages} 页
                      </span>
                      <div className="bp-pagination-btns">
                        <button
                          type="button"
                          className="bp-btn bp-btn-sm"
                          disabled={usagePage <= 0 || usageLoading}
                          onClick={() => setUsagePage((p) => Math.max(0, p - 1))}
                        >
                          <ChevronLeft size={13} />
                          上一页
                        </button>
                        <button
                          type="button"
                          className="bp-btn bp-btn-sm"
                          disabled={usagePage + 1 >= usageTotalPages || usageLoading}
                          onClick={() => setUsagePage((p) => p + 1)}
                        >
                          下一页
                          <ChevronRight size={13} />
                        </button>
                      </div>
                    </div>
                  </>
                )}
              </div>
            </main>
          </div>
        )}

        {/* Tab 3: 全平台支付订单 */}
        {activeTab === 'orders' && (
          <div className="bp-root" data-billing-pane="orders">
            <section className="bp-kpi-grid" aria-label="支付订单汇总">
              <div className="bp-kpi-card">
                <span className="bp-kpi-label">总实收金额</span>
                <strong className="bp-kpi-value is-accent" title={ordersPaidFmt.exactTitle}>
                  {ordersPaidFmt.text}
                </strong>
                <span className="bp-kpi-sub">共 {orderSummary.totalCount} 笔订单</span>
              </div>
              <div className="bp-kpi-card">
                <span className="bp-kpi-label">已支付订单</span>
                <strong className="bp-kpi-value is-ok">
                  {orderSummary.paidCount.toLocaleString()} 笔
                </strong>
                <span className="bp-kpi-sub">已入账可用余额</span>
              </div>
              <div className="bp-kpi-card">
                <span className="bp-kpi-label">待支付订单</span>
                <strong className="bp-kpi-value is-warn">
                  {orderSummary.pendingCount.toLocaleString()} 笔
                </strong>
                <span className="bp-kpi-sub">可主动向虎皮椒查单对账</span>
              </div>
              <div className="bp-kpi-card">
                <span className="bp-kpi-label">失败 / 已关闭</span>
                <strong
                  className={`bp-kpi-value ${orderSummary.failedCount > 0 ? 'is-danger' : ''}`}
                >
                  {(orderSummary.failedCount + orderSummary.closedCount).toLocaleString()} 笔
                </strong>
                <span className="bp-kpi-sub">
                  异常 {orderSummary.failedCount} · 关闭 {orderSummary.closedCount}
                </span>
              </div>
            </section>

            <div className="bp-filter-bar">
              <div className="bp-filter-group">
                <div className="bp-search-wrap">
                  <Search size={13} className="bp-search-icon" />
                  <input
                    type="text"
                    className="bp-input bp-search-input"
                    placeholder="搜索用户邮箱 / 平台单号 / 虎皮椒单号…"
                    value={orderKeywordInput}
                    onChange={(e) => setOrderKeywordInput(e.target.value)}
                  />
                </div>

                <select
                  className="bp-select"
                  aria-label="订单状态筛选"
                  value={orderStatus}
                  onChange={(e) => {
                    setOrderStatus(e.target.value);
                    setOrderPage(0);
                  }}
                >
                  <option value="all">全部状态</option>
                  <option value="pending">待支付</option>
                  <option value="paid">已支付</option>
                  <option value="closed">已关闭</option>
                  <option value="failed">支付异常</option>
                </select>

                <select
                  className="bp-select"
                  aria-label="订单时间筛选"
                  value={orderRange}
                  onChange={(e) => {
                    setOrderRange(e.target.value as TimeRange);
                    setOrderPage(0);
                  }}
                >
                  <option value="all">全部时间</option>
                  <option value="today">今日</option>
                  <option value="7d">近 7 天</option>
                  <option value="30d">近 30 天</option>
                </select>
              </div>

              <button
                type="button"
                className="bp-btn"
                onClick={() => void fetchOrders()}
                disabled={orderLoading}
              >
                <RefreshCw size={13} className={orderLoading ? 'bp-spin' : ''} />
                刷新
              </button>
            </div>

            <main className="bp-content">
              <div className="bp-table-card">
                {orderLoading && orderItems.length === 0 ? (
                  <div className="bp-state-box">正在加载全平台支付订单…</div>
                ) : orderError ? (
                  <div className="bp-state-box">
                    <div className="bp-state-title">加载失败</div>
                    <div className="bp-state-desc">{orderError}</div>
                    <button type="button" className="bp-btn" onClick={() => void fetchOrders()}>
                      重新加载
                    </button>
                  </div>
                ) : orderItems.length === 0 ? (
                  <div className="bp-state-box">
                    <div className="bp-state-title">暂无匹配的支付订单</div>
                    <div className="bp-state-desc">可调整筛选条件或稍后刷新查看最新充值记录。</div>
                  </div>
                ) : (
                  <>
                    <table className="bp-table">
                      <thead>
                        <tr>
                          <th>创建时间</th>
                          <th>用户</th>
                          <th>平台订单号</th>
                          <th>虎皮椒交易号</th>
                          <th>套餐 / 渠道</th>
                          <th className="bp-th-right">支付金额</th>
                          <th className="bp-th-right">到账余额</th>
                          <th className="bp-th-center">状态</th>
                          <th>到账 / 回调时间</th>
                          <th className="bp-th-right">对账操作</th>
                        </tr>
                      </thead>
                      <tbody>
                        {orderItems.map((order) => {
                          const orderKey = order.id || order.tradeOrderId;
                          const amtFmt = formatCurrencyMicro(order.amountMicro);
                          const creditsFmt = formatCurrencyMicro(order.creditsMicro);
                          const reconciling = Boolean(reconcilingIds[orderKey]);
                          const showReconcile = canReconcileOrder(order.status);

                          return (
                            <tr key={orderKey}>
                              <td className="bp-cell-mono bp-cell-nowrap">
                                {formatDateTime(order.createdAt)}
                              </td>
                              <td>
                                <div className="bp-cell-stack">
                                  <span className="bp-cell-primary bp-cell-ellipsis" title={order.userEmail}>
                                    {order.userEmail}
                                  </span>
                                  {order.userId && (
                                    <span className="bp-cell-sub bp-mono">ID: {order.userId}</span>
                                  )}
                                </div>
                              </td>
                              <td className="bp-cell-mono" title={order.tradeOrderId}>
                                {order.tradeOrderId}
                              </td>
                              <td className="bp-cell-mono" title={order.providerOrderId || '-'}>
                                {order.providerOrderId || '-'}
                              </td>
                              <td>
                                <div className="bp-cell-stack">
                                  <span className="bp-cell-primary">{order.packTitle}</span>
                                  <span className="bp-cell-sub">{order.channel}</span>
                                </div>
                              </td>
                              <td className="bp-num">
                                <span className="bp-price-final" title={amtFmt.exactTitle}>
                                  {amtFmt.text}
                                </span>
                              </td>
                              <td className="bp-num">
                                <span className="bp-price-markup" title={creditsFmt.exactTitle}>
                                  {creditsFmt.text}
                                </span>
                              </td>
                              <td style={{ textAlign: 'center' }}>
                                {renderOrderStatus(order.status)}
                              </td>
                              <td className="bp-cell-mono bp-cell-nowrap">
                                {formatDateTime(order.paidAt)}
                              </td>
                              <td>
                                <div className="bp-row-actions">
                                  {showReconcile ? (
                                    <button
                                      type="button"
                                      className="bp-btn bp-btn-sm"
                                      disabled={reconciling}
                                      onClick={() => void handleReconcile(order)}
                                      title="主动向虎皮椒查询订单状态并在已支付时自动补账"
                                    >
                                      <RefreshCw
                                        size={12}
                                        className={reconciling ? 'bp-spin' : ''}
                                      />
                                      {reconciling ? '查单中…' : '主动查单对账'}
                                    </button>
                                  ) : (
                                    <span className="bp-cell-sub">已入账</span>
                                  )}
                                </div>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>

                    <div className="bp-pagination">
                      <span className="bp-pagination-info">
                        共 {orderTotal.toLocaleString()} 条 · 第 {orderPage + 1} / {orderTotalPages} 页
                      </span>
                      <div className="bp-pagination-btns">
                        <button
                          type="button"
                          className="bp-btn bp-btn-sm"
                          disabled={orderPage <= 0 || orderLoading}
                          onClick={() => setOrderPage((p) => Math.max(0, p - 1))}
                        >
                          <ChevronLeft size={13} />
                          上一页
                        </button>
                        <button
                          type="button"
                          className="bp-btn bp-btn-sm"
                          disabled={orderPage + 1 >= orderTotalPages || orderLoading}
                          onClick={() => setOrderPage((p) => p + 1)}
                        >
                          下一页
                          <ChevronRight size={13} />
                        </button>
                      </div>
                    </div>
                  </>
                )}
              </div>
            </main>
          </div>
        )}

        {/* Tab 4: 会员与余额概览 */}
        {activeTab === 'users' && (
          <div className="bp-root" data-billing-pane="users">
            <section className="bp-kpi-grid" aria-label="会员与余额汇总">
              <div className="bp-kpi-card">
                <span className="bp-kpi-label">全平台用户数</span>
                <strong className="bp-kpi-value">
                  {userSummary.totalUsers.toLocaleString()}
                </strong>
                <span className="bp-kpi-sub">含管理员与普通会员</span>
              </div>
              <div className="bp-kpi-card">
                <span className="bp-kpi-label">管理员账号</span>
                <strong className="bp-kpi-value is-accent">
                  {userSummary.adminCount.toLocaleString()}
                </strong>
                <span className="bp-kpi-sub">拥有系统设置与计费权限</span>
              </div>
              <div className="bp-kpi-card">
                <span className="bp-kpi-label">普通会员</span>
                <strong className="bp-kpi-value">
                  {userSummary.memberCount.toLocaleString()}
                </strong>
                <span className="bp-kpi-sub">默认创作与个人账单权限</span>
              </div>
              <div className="bp-kpi-card">
                <span className="bp-kpi-label">平台总可用余额</span>
                <strong className="bp-kpi-value is-ok" title={usersBalanceFmt.exactTitle}>
                  {usersBalanceFmt.text}
                </strong>
                <span className="bp-kpi-sub">
                  累计充 {usersRechargedFmt.text} · 累计消 {usersSpentFmt.text}
                </span>
              </div>
            </section>

            <div className="bp-filter-bar">
              <div className="bp-filter-group">
                <div className="bp-search-wrap">
                  <Search size={13} className="bp-search-icon" />
                  <input
                    type="text"
                    className="bp-input bp-search-input"
                    placeholder="搜索用户邮箱或 ID…"
                    value={userKeywordInput}
                    onChange={(e) => setUserKeywordInput(e.target.value)}
                  />
                </div>

                <select
                  className="bp-select"
                  aria-label="角色筛选"
                  value={userRoleFilter}
                  onChange={(e) => {
                    setUserRoleFilter(e.target.value as BillingUserRole | 'all');
                    setUserPage(0);
                  }}
                >
                  <option value="all">全部角色</option>
                  <option value="admin">管理员</option>
                  <option value="member">普通会员</option>
                </select>
              </div>

              <button
                type="button"
                className="bp-btn"
                onClick={() => void fetchUsers()}
                disabled={userLoading}
              >
                <RefreshCw size={13} className={userLoading ? 'bp-spin' : ''} />
                刷新
              </button>
            </div>

            <main className="bp-content">
              <div className="bp-table-card">
                {userLoading && userItems.length === 0 ? (
                  <div className="bp-state-box">正在加载会员与余额概览…</div>
                ) : userError ? (
                  <div className="bp-state-box">
                    <div className="bp-state-title">加载失败</div>
                    <div className="bp-state-desc">{userError}</div>
                    <button type="button" className="bp-btn" onClick={() => void fetchUsers()}>
                      重新加载
                    </button>
                  </div>
                ) : userItems.length === 0 ? (
                  <div className="bp-state-box">
                    <div className="bp-state-title">暂无匹配的会员记录</div>
                    <div className="bp-state-desc">可清空搜索词或切换角色筛选后重试。</div>
                  </div>
                ) : (
                  <>
                    <table className="bp-table">
                      <thead>
                        <tr>
                          <th>邮箱 &amp; 用户 ID</th>
                          <th>角色 / 认证</th>
                          <th className="bp-th-right">当前可用余额</th>
                          <th className="bp-th-right">累计充值</th>
                          <th className="bp-th-right">累计消费</th>
                          <th>注册时间</th>
                          <th>最近活跃</th>
                          <th className="bp-th-right">操作</th>
                        </tr>
                      </thead>
                      <tbody>
                        {userItems.map((u) => {
                          const balFmt = formatCurrencyMicro(u.balanceMicro);
                          const heldFmt = formatCurrencyMicro(u.heldMicro);
                          const rechFmt = formatCurrencyMicro(u.totalRechargedMicro);
                          const spentFmt = formatCurrencyMicro(u.totalSpentMicro);

                          return (
                            <tr key={u.id || u.email}>
                              <td>
                                <div className="bp-cell-stack">
                                  <span className="bp-cell-primary" title={u.email}>
                                    {u.email}
                                  </span>
                                  <span className="bp-cell-sub bp-mono">ID: {u.id || '-'}</span>
                                </div>
                              </td>
                              <td>
                                <div className="bp-filter-group">
                                  <span
                                    className={`bp-role-pill ${u.isAdmin ? 'is-admin' : 'is-member'}`}
                                  >
                                    {u.isAdmin ? (
                                      <>
                                        <ShieldCheck size={12} />
                                        管理员
                                      </>
                                    ) : (
                                      '普通会员'
                                    )}
                                  </span>
                                  <span
                                    className={`bp-status-pill ${u.emailVerified ? 'is-ok' : 'is-warn'}`}
                                  >
                                    {u.emailVerified ? '已验证' : '未验证'}
                                  </span>
                                </div>
                              </td>
                              <td className="bp-num">
                                <div className="bp-cell-stack" style={{ alignItems: 'flex-end' }}>
                                  <span className="bp-price-final" title={balFmt.exactTitle}>
                                    {balFmt.text}
                                  </span>
                                  {u.heldMicro > 0 && (
                                    <span className="bp-cell-sub bp-mono" title={heldFmt.exactTitle}>
                                      冻结 {heldFmt.text}
                                    </span>
                                  )}
                                </div>
                              </td>
                              <td className="bp-num">
                                <span className="bp-price-markup" title={rechFmt.exactTitle}>
                                  {rechFmt.text}
                                </span>
                              </td>
                              <td className="bp-num">
                                <span className="bp-cell-mono" title={spentFmt.exactTitle}>
                                  {spentFmt.text}
                                </span>
                              </td>
                              <td className="bp-cell-mono bp-cell-nowrap">
                                {formatDateTime(u.createdAt)}
                              </td>
                              <td className="bp-cell-mono bp-cell-nowrap">
                                {formatDateTime(u.lastActiveAt)}
                              </td>
                              <td>
                                <div className="bp-row-actions">
                                  <button
                                    type="button"
                                    className="bp-btn bp-btn-sm"
                                    onClick={() => openUserUsage(u)}
                                  >
                                    查看账单
                                  </button>
                                </div>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>

                    <div className="bp-pagination">
                      <span className="bp-pagination-info">
                        共 {userTotal.toLocaleString()} 位用户 · 第 {userPage + 1} / {userTotalPages} 页
                      </span>
                      <div className="bp-pagination-btns">
                        <button
                          type="button"
                          className="bp-btn bp-btn-sm"
                          disabled={userPage <= 0 || userLoading}
                          onClick={() => setUserPage((p) => Math.max(0, p - 1))}
                        >
                          <ChevronLeft size={13} />
                          上一页
                        </button>
                        <button
                          type="button"
                          className="bp-btn bp-btn-sm"
                          disabled={userPage + 1 >= userTotalPages || userLoading}
                          onClick={() => setUserPage((p) => p + 1)}
                        >
                          下一页
                          <ChevronRight size={13} />
                        </button>
                      </div>
                    </div>
                  </>
                )}
              </div>
            </main>
          </div>
        )}
      </div>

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

export default BillingAdminConsole;
