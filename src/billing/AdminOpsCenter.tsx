import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Download,
  RefreshCw,
  SlidersHorizontal,
  X,
} from 'lucide-react';
import {
  adjustAdminBalance,
  buildAdminOpsLedgerCsvUrl,
  fetchAdminOpsAlertConfig,
  fetchAdminOpsOverview,
  fetchAdminOpsReconcile,
  fetchAdminOpsUsers,
  sendAdminOpsAlertTest,
  updateAdminOpsAlertConfig,
  updateAdminOpsAlertThreshold,
  type AdjustBalanceDirection,
  type AdminOpsAlertConfig,
  type AdminOpsOverviewResponse,
  type AdminOpsRange,
  type AdminOpsReconcileResponse,
  type AdminOpsTopUser,
  type AdminOpsUsersResponse,
} from '../billingApi';
import './adminOps.css';

interface AdminOpsCenterProps {
  mode?: 'dashboard' | 'reconcile' | 'all';
  onToast?: (type: 'ok' | 'danger', message: string) => void;
}

const RANGE_OPTIONS: Array<{ id: AdminOpsRange; label: string }> = [
  { id: 'today', label: '今日' },
  { id: '7d', label: '近 7 天' },
  { id: '30d', label: '近 30 天' },
  { id: 'all', label: '全部' },
];

function fmtCny(v: number | null | undefined): string {
  if (v == null || !Number.isFinite(v)) return '--';
  return `¥${v.toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function fmtUsd(v: number | null | undefined, maxDigits = 2): string {
  if (v == null || !Number.isFinite(v)) return '--';
  return `$${v.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: maxDigits })}`;
}

function fmtCredits(v: number | null | undefined): string {
  if (v == null || !Number.isFinite(v)) return '--';
  return v.toLocaleString('zh-CN', { maximumFractionDigits: 3 });
}

function fmtShortDate(iso: string): string {
  if (!iso) return '';
  return iso.length >= 10 ? iso.slice(5, 10) : iso;
}

function fmtTypeLabel(type: string): string {
  const t = String(type || '').toLowerCase();
  if (['recharge', 'topup', 'payment'].includes(t)) return '充值';
  if (['usage', 'consume', 'charge', 'debit'].includes(t)) return '消费';
  if (['refund', 'usage_refund', 'release', 'reversal'].includes(t)) return '冲正';
  if (['admin_adjust', 'admin_grant', 'admin_sync'].includes(t)) return '手工调账';
  if (t === 'signup_bonus') return '新人赠金';
  return type || '-';
}

/** 图表 1：每日营收 / 上游成本 / 毛利折线面积图（纯 SVG + Tooltip） */
const RevenueTrendChart: React.FC<{
  data: AdminOpsOverviewResponse['daily_trend'];
}> = ({ data }) => {
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  const w = 620;
  const h = 210;
  const padL = 46;
  const padR = 14;
  const padT = 14;
  const padB = 26;
  const innerW = w - padL - padR;
  const innerH = h - padT - padB;

  const maxVal = useMemo(() => {
    let m = 10;
    for (const d of data) {
      m = Math.max(m, d.revenue_cny, d.cost_cny, d.profit_cny);
    }
    return m * 1.15;
  }, [data]);

  const xOf = (i: number) =>
    data.length <= 1 ? padL + innerW / 2 : padL + (i / (data.length - 1)) * innerW;
  const yOf = (v: number) => padT + innerH - (Math.max(0, v) / maxVal) * innerH;

  const buildPath = (getter: (d: AdminOpsOverviewResponse['daily_trend'][number]) => number) =>
    data.map((d, i) => `${i === 0 ? 'M' : 'L'} ${xOf(i).toFixed(1)} ${yOf(getter(d)).toFixed(1)}`).join(' ');

  const profitArea = useMemo(() => {
    if (!data.length) return '';
    const line = buildPath((d) => d.profit_cny);
    return `${line} L ${xOf(data.length - 1).toFixed(1)} ${(padT + innerH).toFixed(1)} L ${xOf(0).toFixed(1)} ${(padT + innerH).toFixed(1)} Z`;
  }, [data, maxVal]);

  const hovered = hoverIdx != null ? data[hoverIdx] : null;
  const ticks = [0, 0.33, 0.66, 1];

  return (
    <div className="ops-chart-card">
      <div className="ops-chart-head">
        <h4 className="ops-chart-title">每日营收 / 上游成本 / 毛利趋势</h4>
        <div className="ops-legend">
          <span className="ops-legend-item">
            <span className="ops-legend-dot is-revenue" /> 消耗营收
          </span>
          <span className="ops-legend-item">
            <span className="ops-legend-dot is-profit" /> 毛利
          </span>
          <span className="ops-legend-item">
            <span className="ops-legend-dot is-cost" /> 上游成本
          </span>
        </div>
      </div>

      {hovered && (
        <div className="ops-tooltip ops-mono">
          <div className="ops-tooltip-title">{hovered.date}</div>
          <div className="ops-tooltip-row">
            <span>消耗营收</span>
            <span>{fmtCny(hovered.revenue_cny)}</span>
          </div>
          <div className="ops-tooltip-row">
            <span>上游成本</span>
            <span>{fmtCny(hovered.cost_cny)}</span>
          </div>
          <div className="ops-tooltip-row">
            <span>实时毛利</span>
            <span>{fmtCny(hovered.profit_cny)}</span>
          </div>
        </div>
      )}

      <div className="ops-svg-wrap">
        <svg viewBox={`0 0 ${w} ${h}`} className="ops-svg" role="img" aria-label="每日营收成本毛利折线面积图">
          {ticks.map((t) => {
            const y = padT + innerH * (1 - t);
            return (
              <g key={t}>
                <line x1={padL} y1={y} x2={w - padR} y2={y} className="ops-grid-line" />
                <text x={padL - 6} y={y + 3} textAnchor="end" className="ops-axis-text">
                  ¥{Math.round(maxVal * t)}
                </text>
              </g>
            );
          })}

          {profitArea && <path d={profitArea} className="ops-area-profit" />}
          {data.length > 0 && <path d={buildPath((d) => d.revenue_cny)} className="ops-line-revenue" />}
          {data.length > 0 && <path d={buildPath((d) => d.profit_cny)} className="ops-line-profit" />}
          {data.length > 0 && <path d={buildPath((d) => d.cost_cny)} className="ops-line-cost" />}

          {data.map((d, i) => {
            const x = xOf(i);
            const showLabel =
              data.length <= 7 || i === 0 || i === data.length - 1 || i % Math.ceil(data.length / 6) === 0;
            return (
              <g key={d.date}>
                {showLabel && (
                  <text x={x} y={h - 6} textAnchor="middle" className="ops-axis-text">
                    {fmtShortDate(d.date)}
                  </text>
                )}
                <rect
                  x={x - Math.max(8, innerW / Math.max(data.length, 1) / 2)}
                  y={padT}
                  width={Math.max(16, innerW / Math.max(data.length, 1))}
                  height={innerH}
                  fill="transparent"
                  onMouseEnter={() => setHoverIdx(i)}
                  onMouseLeave={() => setHoverIdx(null)}
                />
              </g>
            );
          })}
        </svg>
      </div>
    </div>
  );
};

/** 图表 2：5 大能力消耗占比环形图（纯 SVG + Tooltip） */
const CapabilityDonutChart: React.FC<{
  data: AdminOpsOverviewResponse['capability_breakdown'];
}> = ({ data }) => {
  const [hoverKey, setHoverKey] = useState<string | null>(null);
  const totalCredits = useMemo(() => data.reduce((s, d) => s + d.credits, 0), [data]);
  const r = 56;
  const c = 2 * Math.PI * r;

  let accOffset = 0;
  const segments = data.map((item) => {
    const ratio = totalCredits > 0 ? item.credits / totalCredits : 0;
    const len = ratio * c;
    const seg = { ...item, len, offset: accOffset };
    accOffset += len;
    return seg;
  });

  const active = segments.find((s) => s.key === hoverKey);

  return (
    <div className="ops-chart-card">
      <div className="ops-chart-head">
        <h4 className="ops-chart-title">5 大能力消耗占比</h4>
        <span className="ops-section-sub ops-mono">共 {fmtCredits(totalCredits)} 积分</span>
      </div>

      <div className="ops-donut-layout">
        <svg viewBox="0 0 160 160" className="ops-donut-svg" role="img" aria-label="五大能力消耗占比环形图">
          <circle cx="80" cy="80" r={r} fill="none" stroke="var(--panel-2)" strokeWidth="16" />
          {segments.map((seg) =>
            seg.len > 0 ? (
              <circle
                key={seg.key}
                cx="80"
                cy="80"
                r={r}
                fill="none"
                strokeWidth={hoverKey === seg.key ? 19 : 16}
                strokeDasharray={`${seg.len} ${c - seg.len}`}
                strokeDashoffset={-seg.offset}
                transform="rotate(-90 80 80)"
                className={`ops-cap-${seg.key}`}
                onMouseEnter={() => setHoverKey(seg.key)}
                onMouseLeave={() => setHoverKey(null)}
              />
            ) : null,
          )}
          <text x="80" y="76" textAnchor="middle" fill="var(--text)" fontSize="14" fontWeight="600" className="ops-mono">
            {active ? `${active.share_pct}%` : fmtCredits(totalCredits)}
          </text>
          <text x="80" y="94" textAnchor="middle" fill="var(--muted)" fontSize="10">
            {active ? active.label : '总消耗积分'}
          </text>
        </svg>

        <div className="ops-donut-list">
          {data.map((item) => (
            <div
              key={item.key}
              className="ops-donut-row"
              onMouseEnter={() => setHoverKey(item.key)}
              onMouseLeave={() => setHoverKey(null)}
            >
              <span className="ops-donut-row-left">
                <span className={`ops-legend-dot ops-cap-${item.key}`} />
                <span>{item.label}</span>
              </span>
              <span className="ops-mono">
                {item.share_pct}% · {fmtCredits(item.credits)}
              </span>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
};

/** 图表 3：每日新增注册 vs 活跃创作用户双柱趋势图（纯 SVG + Tooltip） */
const DailyUsersBarChart: React.FC<{
  data: AdminOpsOverviewResponse['daily_users'];
}> = ({ data }) => {
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  const w = 520;
  const h = 195;
  const padL = 36;
  const padR = 12;
  const padT = 14;
  const padB = 26;
  const innerW = w - padL - padR;
  const innerH = h - padT - padB;

  const maxVal = useMemo(() => {
    let m = 4;
    for (const d of data) m = Math.max(m, d.new_users, d.active_users);
    return Math.ceil(m * 1.2);
  }, [data]);

  const slotW = innerW / Math.max(data.length, 1);
  const barW = Math.max(4, Math.min(14, slotW * 0.34));
  const hovered = hoverIdx != null ? data[hoverIdx] : null;

  return (
    <div className="ops-chart-card">
      <div className="ops-chart-head">
        <h4 className="ops-chart-title">每日新增注册 vs 活跃创作用户</h4>
        <div className="ops-legend">
          <span className="ops-legend-item">
            <span className="ops-legend-dot is-new" /> 新增注册
          </span>
          <span className="ops-legend-item">
            <span className="ops-legend-dot is-active" /> 活跃创作
          </span>
        </div>
      </div>

      {hovered && (
        <div className="ops-tooltip ops-mono">
          <div className="ops-tooltip-title">{hovered.date}</div>
          <div className="ops-tooltip-row">
            <span>新增注册</span>
            <span>{hovered.new_users} 人</span>
          </div>
          <div className="ops-tooltip-row">
            <span>活跃创作</span>
            <span>{hovered.active_users} 人</span>
          </div>
        </div>
      )}

      <div className="ops-svg-wrap">
        <svg viewBox={`0 0 ${w} ${h}`} className="ops-svg" role="img" aria-label="每日新增与活跃用户双柱图">
          {[0, 0.5, 1].map((t) => {
            const y = padT + innerH * (1 - t);
            return (
              <g key={t}>
                <line x1={padL} y1={y} x2={w - padR} y2={y} className="ops-grid-line" />
                <text x={padL - 6} y={y + 3} textAnchor="end" className="ops-axis-text">
                  {Math.round(maxVal * t)}
                </text>
              </g>
            );
          })}

          {data.map((d, i) => {
            const cx = padL + i * slotW + slotW / 2;
            const hNew = (d.new_users / maxVal) * innerH;
            const hAct = (d.active_users / maxVal) * innerH;
            const showLabel =
              data.length <= 7 || i === 0 || i === data.length - 1 || i % Math.ceil(data.length / 6) === 0;
            return (
              <g
                key={d.date}
                onMouseEnter={() => setHoverIdx(i)}
                onMouseLeave={() => setHoverIdx(null)}
              >
                <rect x={cx - barW - 1.5} y={padT + innerH - hNew} width={barW} height={Math.max(1, hNew)} className="ops-bar-new" />
                <rect x={cx + 1.5} y={padT + innerH - hAct} width={barW} height={Math.max(1, hAct)} className="ops-bar-active" />
                {showLabel && (
                  <text x={cx} y={h - 6} textAnchor="middle" className="ops-axis-text">
                    {fmtShortDate(d.date)}
                  </text>
                )}
              </g>
            );
          })}
        </svg>
      </div>
    </div>
  );
};

/** 图表 4：热门模型消耗 Top 排行横向条形图 */
const TopModelsBarChart: React.FC<{
  data: AdminOpsOverviewResponse['top_models'];
}> = ({ data }) => {
  const maxCredits = useMemo(() => Math.max(1, ...data.map((d) => d.credits)), [data]);

  return (
    <div className="ops-chart-card">
      <div className="ops-chart-head">
        <h4 className="ops-chart-title">热门模型消耗 Top 排行</h4>
        <span className="ops-section-sub">按积分消耗降序</span>
      </div>

      {data.length === 0 ? (
        <div className="ops-empty">所选周期暂无模型调用记录</div>
      ) : (
        <div className="ops-hbar-list">
          {data.map((m) => (
            <div key={m.model} className="ops-hbar-item">
              <div className="ops-hbar-head">
                <span className="ops-hbar-name" title={m.model}>
                  {m.model} <span className="ops-section-sub">({m.capability_label})</span>
                </span>
                <span className="ops-mono">
                  {fmtCredits(m.credits)} 积分 · {m.calls} 次
                </span>
              </div>
              <div className="ops-hbar-track">
                <div
                  className="ops-hbar-fill"
                  style={{ width: `${Math.max(4, Math.round((m.credits / maxCredits) * 100))}%` }}
                />
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
};

export const AdminOpsCenter: React.FC<AdminOpsCenterProps> = ({
  mode = 'all',
  onToast,
}) => {
  const showDashboard = mode === 'all' || mode === 'dashboard';
  const showReconcile = mode === 'all' || mode === 'reconcile';
  const [range, setRange] = useState<AdminOpsRange>('7d');
  const [loading, setLoading] = useState(false);
  const [refreshingChannel, setRefreshingChannel] = useState(false);

  const [overview, setOverview] = useState<AdminOpsOverviewResponse | null>(null);
  const [reconcile, setReconcile] = useState<AdminOpsReconcileResponse | null>(null);
  const [usersData, setUsersData] = useState<AdminOpsUsersResponse | null>(null);

  // 流水筛选
  const [ledgerQ, setLedgerQ] = useState('');
  const [ledgerType, setLedgerType] = useState('all');
  const [ledgerAnomaly, setLedgerAnomaly] = useState('');
  const [ledgerPage, setLedgerPage] = useState(1);

  // 预警阈值弹窗与邮箱告警配置
  const [thresholdOpen, setThresholdOpen] = useState(false);
  const [thresholdInput, setThresholdInput] = useState('200');
  const [savingThreshold, setSavingThreshold] = useState(false);
  const [alertConfig, setAlertConfig] = useState<AdminOpsAlertConfig | null>(null);
  const [alertEnabled, setAlertEnabled] = useState(false);
  const [alertEmailInput, setAlertEmailInput] = useState('');
  const [savingAlertCfg, setSavingAlertCfg] = useState(false);
  const [sendingAlertTest, setSendingAlertTest] = useState(false);

  // 行内手工调账弹窗
  const [adjustTarget, setAdjustTarget] = useState<AdminOpsTopUser | null>(null);
  const [adjustDirection, setAdjustDirection] = useState<AdjustBalanceDirection>('increase');
  const [adjustAmount, setAdjustAmount] = useState('');
  const [adjustReason, setAdjustReason] = useState('');
  const [submittingAdjust, setSubmittingAdjust] = useState(false);

  const loadAll = useCallback(
    async (opts?: { refreshChannel?: boolean }) => {
      setLoading(true);
      try {
        const [ov, rec, usr, alertRes] = await Promise.all([
          fetchAdminOpsOverview(range, Boolean(opts?.refreshChannel)),
          fetchAdminOpsReconcile({
            q: ledgerQ.trim() || undefined,
            type: ledgerType,
            onlyAnomaly: ledgerAnomaly || undefined,
            page: ledgerPage,
            pageSize: 15,
          }),
          fetchAdminOpsUsers({ range, limit: 20 }),
          fetchAdminOpsAlertConfig().catch(() => null),
        ]);
        setOverview(ov);
        setReconcile(rec);
        setUsersData(usr);
        setThresholdInput(String(ov.channel.alert_threshold_usd));
        if (alertRes?.config) {
          setAlertConfig(alertRes.config);
          setAlertEnabled(alertRes.config.enabled);
          setAlertEmailInput(alertRes.config.alert_email || '');
        }
      } catch (err) {
        onToast?.('danger', err instanceof Error ? err.message : '加载运营数据失败');
      } finally {
        setLoading(false);
        setRefreshingChannel(false);
      }
    },
    [range, ledgerQ, ledgerType, ledgerAnomaly, ledgerPage, onToast],
  );

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const handleRefreshChannel = () => {
    setRefreshingChannel(true);
    void loadAll({ refreshChannel: true });
  };

  const handleSaveThreshold = async () => {
    const val = Number(thresholdInput);
    if (!Number.isFinite(val) || val < 0) {
      onToast?.('danger', '请输入有效的预警阈值（USD）');
      return;
    }
    setSavingThreshold(true);
    try {
      await updateAdminOpsAlertThreshold(val);
      setThresholdOpen(false);
      onToast?.('ok', `已更新渠道低水位预警阈值为 $${val}`);
      void loadAll();
    } catch (err) {
      onToast?.('danger', err instanceof Error ? err.message : '更新阈值失败');
    } finally {
      setSavingThreshold(false);
    }
  };

  const handleSaveAlertConfig = async () => {
    const val = Number(thresholdInput);
    if (!Number.isFinite(val) || val < 0) {
      onToast?.('danger', '请输入有效的预警阈值（USD）');
      return;
    }
    setSavingAlertCfg(true);
    try {
      const res = await updateAdminOpsAlertConfig({
        enabled: alertEnabled,
        threshold_usd: val,
        alert_email: alertEmailInput.trim(),
      });
      setAlertConfig(res.config);
      onToast?.('ok', '已保存低水位邮箱告警配置');
      void loadAll();
    } catch (err) {
      onToast?.('danger', err instanceof Error ? err.message : '保存告警配置失败');
    } finally {
      setSavingAlertCfg(false);
    }
  };

  const handleSendAlertTest = async () => {
    setSendingAlertTest(true);
    try {
      const res = await sendAdminOpsAlertTest(alertEmailInput.trim() || undefined);
      onToast?.('ok', `测试告警邮件已发送至 ${res.to}（驱动：${res.driver}）`);
    } catch (err) {
      onToast?.('danger', err instanceof Error ? err.message : '发送测试告警邮件失败');
    } finally {
      setSendingAlertTest(false);
    }
  };

  const handleSubmitAdjust = async () => {
    if (!adjustTarget) return;
    const amt = Number(adjustAmount);
    if (!Number.isFinite(amt) || amt <= 0) {
      onToast?.('danger', '请输入大于 0 的调账积分');
      return;
    }
    if (!adjustReason.trim()) {
      onToast?.('danger', '请填写调账原因');
      return;
    }
    setSubmittingAdjust(true);
    try {
      await adjustAdminBalance({
        userId: adjustTarget.user_id,
        direction: adjustDirection,
        amount: amt,
        reason: adjustReason.trim(),
      });
      onToast?.(
        'ok',
        `已为 ${adjustTarget.email} ${adjustDirection === 'increase' ? '增加' : '扣减'} ${amt} 积分`,
      );
      setAdjustTarget(null);
      setAdjustAmount('');
      setAdjustReason('');
      void loadAll();
    } catch (err) {
      onToast?.('danger', err instanceof Error ? err.message : '手工调账失败');
    } finally {
      setSubmittingAdjust(false);
    }
  };

  const ch = overview?.channel;
  const kpis = overview?.kpis;
  const rec = reconcile?.reconciliation;
  const ledger = reconcile?.ledger;
  const growth = usersData?.growth;
  const totalPages = ledger ? Math.max(1, Math.ceil(ledger.total / ledger.pageSize)) : 1;

  return (
    <div className="ops-root">
      {/* 顶栏：标题 + 时间范围胶囊 + 刷新 */}
      <div className="ops-toolbar">
        <div className="ops-toolbar-left">
          <h3 className="ops-section-title">
            {mode === 'dashboard' ? '运营大屏' : mode === 'reconcile' ? '财务对账' : '运营与对账中心'}
          </h3>
          <span className="ops-section-sub">
            {mode === 'dashboard'
              ? '管理员专属 · 营收毛利 / 4 类可视化图表 / 用户增长与大客户运营'
              : mode === 'reconcile'
                ? '管理员专属 · 渠道资金水位 / 三方账本对账 / 全站流水审计'
                : '管理员专属 · 渠道水位 / 实时毛利 / 三方对账'}
          </span>
        </div>
        <div className="ops-toolbar-right">
          {showDashboard && (
            <div className="ops-range-group" role="tablist" aria-label="统计时间范围">
              {RANGE_OPTIONS.map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  className={`ops-range-btn ${range === opt.id ? 'is-active' : ''}`}
                  onClick={() => setRange(opt.id)}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          )}
          <button type="button" className="ops-btn" onClick={() => void loadAll()} disabled={loading}>
            <RefreshCw size={13} />
            {loading ? '刷新中...' : '刷新'}
          </button>
        </div>
      </div>

      {/* 财务对账 · 渠道资金水位卡 */}
      {showReconcile && (
      <section className={`ops-card ${ch?.is_low_balance ? 'is-warn' : ''}`}>
        <div className="ops-channel-bar">
          <div className="ops-channel-main">
            <div>
              <div className="ops-channel-label">
                {ch?.channel_name || 'APIMart 主渠道'} · 实时可用余额（原币种 {ch?.currency || 'USD'}）
              </div>
              <div className="ops-channel-balance ops-mono">
                {fmtUsd(ch?.balance_usd, 4)} <span className="ops-channel-cny">USD</span>
                <span className="ops-channel-cny">
                  ≈ {fmtCny(ch?.balance_cny)} CNY
                  {ch?.remain_credits != null ? ` · ${fmtCredits(ch.remain_credits)} Credits` : ''}
                </span>
              </div>
              {ch?.used_balance_usd != null && (
                <div className="ops-section-sub ops-mono" style={{ marginTop: 4 }}>
                  渠道累计已消耗：{fmtUsd(ch.used_balance_usd, 4)} USD
                  {ch.used_credits != null ? ` (${fmtCredits(ch.used_credits)} Credits)` : ''}
                </div>
              )}
            </div>
            {ch?.status === 'low' ? (
              <span className="ops-pill is-warn">
                <AlertTriangle size={12} /> 低于预警线，请及时充值
              </span>
            ) : ch?.status === 'healthy' ? (
              <span className="ops-pill is-ok">
                <CheckCircle2 size={12} /> 水位健康
              </span>
            ) : (
              <span className="ops-pill is-muted">
                {ch?.error ? `暂不可用：${ch.error}` : '等待同步'}
              </span>
            )}
          </div>

          <div className="ops-channel-metrics">
            <div className="ops-channel-metric-item">
              <span className="ops-channel-label">今日消耗估算</span>
              <span className="ops-channel-metric-val ops-mono">
                {fmtUsd(ch?.today_cost_usd)} ({fmtCny(ch?.today_cost_cny)})
              </span>
            </div>
            <div className="ops-channel-metric-item">
              <span className="ops-channel-label">预计可支撑天数</span>
              <span className="ops-channel-metric-val ops-mono">
                {ch?.estimated_days_left == null
                  ? '--'
                  : ch.estimated_days_left >= 999
                    ? '99+ 天'
                    : `${ch.estimated_days_left} 天`}
              </span>
            </div>
            <div className="ops-channel-metric-item">
              <span className="ops-channel-label">低水位预警阈值</span>
              <span className="ops-channel-metric-val ops-mono">
                &lt; {fmtUsd(ch?.alert_threshold_usd)}
              </span>
            </div>
          </div>

          <div className="ops-channel-actions">
            <button type="button" className="ops-btn" onClick={() => setThresholdOpen(true)}>
              <SlidersHorizontal size={13} /> 预警阈值
            </button>
            <button
              type="button"
              className="ops-btn"
              onClick={handleRefreshChannel}
              disabled={refreshingChannel}
            >
              <RefreshCw size={13} /> {refreshingChannel ? '同步中...' : '刷新余额'}
            </button>
          </div>
        </div>

        {/* 邮箱告警精简配置条 */}
        <div className="ops-alert-bar">
          <div className="ops-alert-controls">
            <label className="ops-alert-toggle">
              <input
                type="checkbox"
                checked={alertEnabled}
                onChange={(e) => setAlertEnabled(e.target.checked)}
              />
              <span>低水位邮箱告警</span>
            </label>
            <span>预警线 (USD)</span>
            <input
              type="number"
              min="0"
              step="10"
              className="ops-input ops-mono ops-alert-input-sm"
              value={thresholdInput}
              onChange={(e) => setThresholdInput(e.target.value)}
            />
            <span>接收邮箱</span>
            <input
              type="email"
              className="ops-input ops-alert-input-email"
              placeholder="admin@example.com"
              value={alertEmailInput}
              onChange={(e) => setAlertEmailInput(e.target.value)}
            />
            <button
              type="button"
              className="ops-btn ops-btn-primary"
              onClick={() => void handleSaveAlertConfig()}
              disabled={savingAlertCfg}
            >
              {savingAlertCfg ? '保存中...' : '保存'}
            </button>
            <button
              type="button"
              className="ops-btn"
              onClick={() => void handleSendAlertTest()}
              disabled={sendingAlertTest}
            >
              {sendingAlertTest ? '发送中...' : '发送测试邮件'}
            </button>
          </div>
          <span className="ops-section-sub ops-mono">
            {alertConfig?.last_alert_at
              ? `上次告警：${alertConfig.last_alert_at.replace('T', ' ').slice(0, 19)}`
              : `尚未触发告警（冷却 ${alertConfig?.cooldown_hours ?? 12}h）`}
          </span>
        </div>
      </section>
      )}

      {/* 运营大屏 · 4 项毛利 KPI 卡片 + 4 类可视化图表 */}
      {showDashboard && (
      <>
      <section className="ops-kpi-grid">
        <div className="ops-kpi-card">
          <div className="ops-kpi-label">
            <span>用户充值总营收</span>
            {kpis?.recharge_growth_pct != null && (
              <span className={`ops-pill ${kpis.recharge_growth_pct >= 0 ? 'is-ok' : 'is-warn'} ops-mono`}>
                {kpis.recharge_growth_pct >= 0 ? '+' : ''}
                {kpis.recharge_growth_pct}%
              </span>
            )}
          </div>
          <div className="ops-kpi-value ops-mono">{fmtCny(kpis?.recharge_revenue_cny)}</div>
          <div className="ops-kpi-sub ops-mono">已支付订单 {kpis?.recharge_orders_count ?? 0} 笔</div>
        </div>

        <div className="ops-kpi-card">
          <div className="ops-kpi-label">积分消耗折算收入</div>
          <div className="ops-kpi-value ops-mono">{fmtCny(kpis?.usage_revenue_cny)}</div>
          <div className="ops-kpi-sub ops-mono">净消耗 {fmtCredits(kpis?.usage_credits)} 积分</div>
        </div>

        <div className="ops-kpi-card">
          <div className="ops-kpi-label">
            <span>上游实际成本</span>
            <span
              className={`ops-pill ${overview?.cost_source === 'channel_usage' ? 'is-ok' : 'is-warn'}`}
              title={overview?.cost_source_error || undefined}
            >
              {overview?.cost_source === 'channel_usage' ? '渠道真实账单' : '本地估算'}
            </span>
          </div>
          <div className="ops-kpi-value ops-mono">{fmtCny(kpis?.upstream_cost_cny)}</div>
          <div className="ops-kpi-sub ops-mono">
            折合 {fmtUsd(kpis?.upstream_cost_usd, 4)} USD
          </div>
        </div>

        <div className="ops-kpi-card">
          <div className="ops-kpi-label">
            <span>实时毛利与毛利率</span>
            <span className={`ops-pill ${(kpis?.gross_margin_pct ?? 0) < 10 ? 'is-warn' : 'is-ok'} ops-mono`}>
              毛利率 {kpis?.gross_margin_pct ?? 0}%
            </span>
          </div>
          <div className="ops-kpi-value ops-mono">{fmtCny(kpis?.gross_profit_cny)}</div>
          <div className="ops-kpi-sub">
            {overview?.cost_source === 'channel_usage'
              ? '消耗折算收入 - 渠道真实账单成本'
              : '消耗折算收入 - 本地估算成本（降级）'}
          </div>
        </div>
      </section>

      {/* 4 类暗黑可视化运营图表 */}
      <section className="ops-charts-row-main">
        <RevenueTrendChart data={overview?.daily_trend || []} />
        <CapabilityDonutChart data={overview?.capability_breakdown || []} />
      </section>

      <section className="ops-charts-row-sub">
        <DailyUsersBarChart data={overview?.daily_users || []} />
        <TopModelsBarChart data={overview?.top_models || []} />
      </section>
      </>
      )}

      {/* 财务对账 · 三方对账平衡卡片 + 全站流水表 */}
      {showReconcile && (
      <section className="ops-card">
        <div className="ops-chart-head">
          <div>
            <h4 className="ops-chart-title">三方对账平衡与全站流水</h4>
            <span className="ops-section-sub">平台总流入 vs 全站用户剩余积分总负债 vs 上游渠道实盘余额</span>
          </div>
          {rec?.status === 'balanced' ? (
            <span className="ops-pill is-ok">
              <CheckCircle2 size={12} /> 账目平衡
            </span>
          ) : (
            <span className="ops-pill is-warn ops-mono">
              <AlertTriangle size={12} /> 存在差额 {fmtCredits(rec?.diff_credits)} 积分
            </span>
          )}
        </div>

        <div className="ops-reconcile-grid">
          <div className="ops-reconcile-item">
            <span className="ops-channel-label">用户充值与调账总流入</span>
            <span className="ops-growth-val ops-mono">{fmtCny(rec?.total_inflow_cny)}</span>
            <span className="ops-section-sub ops-mono">
              累计 {fmtCredits(rec?.total_inflow_credits)} 积分（充值 {fmtCny(rec?.total_recharge_cny)}）
            </span>
          </div>
          <div className="ops-reconcile-item">
            <span className="ops-channel-label">全站用户剩余积分总负债</span>
            <span className="ops-growth-val ops-mono">{fmtCredits(rec?.total_liability_credits)} 积分</span>
            <span className="ops-section-sub ops-mono">
              折合 {fmtCny(rec?.total_liability_cny)}（冻结 {fmtCredits(rec?.total_held_credits)}）
            </span>
          </div>
          <div className="ops-reconcile-item">
            <span className="ops-channel-label">
              上游渠道真实余额 ·{' '}
              <span className={`ops-pill ${rec?.cost_source === 'channel_usage' ? 'is-ok' : 'is-warn'}`}>
                {rec?.cost_source === 'channel_usage' ? '渠道真实账单' : '本地估算'}
              </span>
            </span>
            <span className="ops-growth-val ops-mono">{fmtUsd(rec?.upstream_balance_usd, 4)} USD</span>
            <span className="ops-section-sub ops-mono">
              折合 {fmtCny(rec?.upstream_balance_cny)}
              {rec?.channel_usage_30d_cny != null
                ? ` · 30日实扣 ${fmtCny(rec.channel_usage_30d_cny)} vs 本地记账 ${fmtCny(rec.local_usage_30d_cny)}（差额 ${
                    (rec.usage_diff_30d_cny ?? 0) >= 0 ? '+' : ''
                  }${fmtCny(rec.usage_diff_30d_cny)}）`
                : ' · 渠道账单降级中'}
            </span>
          </div>
        </div>

        <div className="ops-filter-bar" style={{ marginTop: 18 }}>
          <div className="ops-filter-left">
            <input
              type="text"
              className="ops-input"
              placeholder="搜索用户邮箱 / ID / 备注..."
              value={ledgerQ}
              onChange={(e) => {
                setLedgerQ(e.target.value);
                setLedgerPage(1);
              }}
            />
            <select
              className="ops-select"
              value={ledgerType}
              onChange={(e) => {
                setLedgerType(e.target.value);
                setLedgerPage(1);
              }}
            >
              <option value="all">全部类型</option>
              <option value="usage">消费</option>
              <option value="recharge">充值</option>
              <option value="refund">失败冲正</option>
              <option value="admin_adjust">手工调账</option>
            </select>
            <select
              className="ops-select"
              value={ledgerAnomaly}
              onChange={(e) => {
                setLedgerAnomaly(e.target.value);
                setLedgerPage(1);
              }}
            >
              <option value="">全部流水</option>
              <option value="large">仅看大额单 (≥50积分)</option>
              <option value="refund">仅看冲正单</option>
              <option value="all">仅看异常/冲正</option>
            </select>
          </div>
          <a
            className="ops-btn ops-btn-primary"
            href={buildAdminOpsLedgerCsvUrl({
              q: ledgerQ.trim() || undefined,
              type: ledgerType,
              onlyAnomaly: ledgerAnomaly || undefined,
            })}
            download="ledger-reconcile.csv"
          >
            <Download size={13} /> 导出 CSV 对账单
          </a>
        </div>

        <div className="ops-table-wrap">
          <table className="ops-table">
            <thead>
              <tr>
                <th>时间</th>
                <th>用户邮箱</th>
                <th>类型</th>
                <th>模型</th>
                <th className="is-right">变动积分</th>
                <th className="is-right">余额快照</th>
                <th>备注 / 单号</th>
              </tr>
            </thead>
            <tbody>
              {!ledger?.items?.length ? (
                <tr>
                  <td colSpan={7} className="ops-empty">
                    暂无匹配的流水记录
                  </td>
                </tr>
              ) : (
                ledger.items.map((item) => {
                  const rowCls = item.is_refund
                    ? 'is-anomaly-refund'
                    : item.is_large
                      ? 'is-anomaly-large'
                      : '';
                  return (
                    <tr key={item.id} className={rowCls}>
                      <td className="ops-mono">{item.created_at}</td>
                      <td>{item.user_email}</td>
                      <td>
                        <span className="ops-pill is-muted">{fmtTypeLabel(item.type)}</span>{' '}
                        {item.is_large && <span className="ops-pill is-warn">大额</span>}{' '}
                        {item.is_refund && <span className="ops-pill is-danger">已冲正</span>}
                      </td>
                      <td className="ops-mono">{item.model || '-'}</td>
                      <td
                        className={`is-right ops-mono ${
                          item.amount_credits >= 0 ? 'ops-amount-pos' : 'ops-amount-neg'
                        }`}
                      >
                        {item.amount_credits >= 0 ? '+' : ''}
                        {fmtCredits(item.amount_credits)}
                      </td>
                      <td className="is-right ops-mono">{fmtCredits(item.balance_after_credits)}</td>
                      <td>{item.reason || item.ref_id || '-'}</td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>

        <div className="ops-pagination ops-mono">
          <span>
            共 {ledger?.total ?? 0} 条 · 第 {ledgerPage} / {totalPages} 页
          </span>
          <div className="ops-channel-actions">
            <button
              type="button"
              className="ops-btn"
              disabled={ledgerPage <= 1}
              onClick={() => setLedgerPage((p) => Math.max(1, p - 1))}
            >
              上一页
            </button>
            <button
              type="button"
              className="ops-btn"
              disabled={ledgerPage >= totalPages}
              onClick={() => setLedgerPage((p) => Math.min(totalPages, p + 1))}
            >
              下一页
            </button>
          </div>
        </div>
      </section>
      )}

      {/* 运营大屏 · 用户增长指标 + Top 消耗大客户榜 */}
      {showDashboard && (
      <section className="ops-card">
        <div className="ops-chart-head" style={{ marginBottom: 12 }}>
          <h4 className="ops-chart-title">用户增长与 Top 消耗大客户榜</h4>
          <span className="ops-section-sub">支持行内快捷手工调账</span>
        </div>

        <div className="ops-growth-strip">
          <div className="ops-growth-cell">
            <span className="ops-channel-label">累计注册用户</span>
            <span className="ops-growth-val ops-mono">{growth?.total_users ?? 0}</span>
            <span className="ops-section-sub ops-mono">今日新增 +{growth?.today_new_users ?? 0}</span>
          </div>
          <div className="ops-growth-cell">
            <span className="ops-channel-label">活跃创作人数</span>
            <span className="ops-growth-val ops-mono">{growth?.active_creators ?? 0}</span>
            <span className="ops-section-sub">所选周期内有 AI 调用</span>
          </div>
          <div className="ops-growth-cell">
            <span className="ops-channel-label">付费转化率</span>
            <span className="ops-growth-val ops-mono">{growth?.paid_conversion_pct ?? 0}%</span>
            <span className="ops-section-sub ops-mono">付费人数 {growth?.paying_users ?? 0}</span>
          </div>
          <div className="ops-growth-cell">
            <span className="ops-channel-label">付费用户均充 (ARPPU)</span>
            <span className="ops-growth-val ops-mono">{fmtCny(growth?.arppu_cny)}</span>
            <span className="ops-section-sub">累计实付 ÷ 付费人数</span>
          </div>
        </div>

        <div className="ops-table-wrap">
          <table className="ops-table">
            <thead>
              <tr>
                <th>用户邮箱</th>
                <th>角色</th>
                <th className="is-right">当前剩余积分</th>
                <th className="is-right">累计充值</th>
                <th className="is-right">周期消耗积分</th>
                <th>最近活跃</th>
                <th className="is-right">操作</th>
              </tr>
            </thead>
            <tbody>
              {!usersData?.top_users?.length ? (
                <tr>
                  <td colSpan={7} className="ops-empty">
                    暂无用户数据
                  </td>
                </tr>
              ) : (
                usersData.top_users.map((u) => (
                  <tr key={u.user_id}>
                    <td>{u.email}</td>
                    <td>
                      <span className={`ops-pill ${u.role === 'admin' ? 'is-accent' : 'is-muted'}`}>
                        {u.role === 'admin' ? '管理员' : '会员'}
                      </span>
                    </td>
                    <td className="is-right ops-mono">{fmtCredits(u.balance_credits)}</td>
                    <td className="is-right ops-mono">{fmtCny(u.total_recharged_cny)}</td>
                    <td className="is-right ops-mono">{fmtCredits(u.period_spent_credits)}</td>
                    <td className="ops-mono">{u.last_active_at || '-'}</td>
                    <td className="is-right">
                      <button
                        type="button"
                        className="ops-btn"
                        onClick={() => {
                          setAdjustTarget(u);
                          setAdjustDirection('increase');
                          setAdjustAmount('');
                          setAdjustReason('');
                        }}
                      >
                        手工调账
                      </button>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </section>
      )}

      {/* 预警阈值弹窗 */}
      {thresholdOpen && (
        <>
          <div className="ops-modal-backdrop" onClick={() => setThresholdOpen(false)} />
          <div className="ops-modal" role="dialog" aria-label="设置渠道低水位预警阈值">
            <div className="ops-modal-head">
              <h4 className="ops-modal-title">设置渠道低水位预警阈值</h4>
              <button type="button" className="ops-btn" onClick={() => setThresholdOpen(false)}>
                <X size={13} />
              </button>
            </div>
            <label className="ops-field">
              <span>预警阈值（USD，低于此值触发琥珀预警态）</span>
              <input
                type="number"
                min="0"
                step="10"
                className="ops-input ops-mono"
                value={thresholdInput}
                onChange={(e) => setThresholdInput(e.target.value)}
              />
            </label>
            <div className="ops-modal-actions">
              <button type="button" className="ops-btn" onClick={() => setThresholdOpen(false)}>
                取消
              </button>
              <button
                type="button"
                className="ops-btn ops-btn-primary"
                onClick={handleSaveThreshold}
                disabled={savingThreshold}
              >
                {savingThreshold ? '保存中...' : '保存阈值'}
              </button>
            </div>
          </div>
        </>
      )}

      {/* 行内手工调账弹窗 */}
      {adjustTarget && (
        <>
          <div className="ops-modal-backdrop" onClick={() => setAdjustTarget(null)} />
          <div className="ops-modal" role="dialog" aria-label="管理员手工调账">
            <div className="ops-modal-head">
              <h4 className="ops-modal-title">手工调账 · {adjustTarget.email}</h4>
              <button type="button" className="ops-btn" onClick={() => setAdjustTarget(null)}>
                <X size={13} />
              </button>
            </div>
            <div className="ops-section-sub ops-mono">
              当前可用余额：{fmtCredits(adjustTarget.balance_credits)} 积分
            </div>
            <label className="ops-field">
              <span>调账方向</span>
              <select
                className="ops-select"
                value={adjustDirection}
                onChange={(e) => setAdjustDirection(e.target.value as AdjustBalanceDirection)}
              >
                <option value="increase">增加积分（赠金 / 补账）</option>
                <option value="decrease">扣减积分（纠正误发）</option>
              </select>
            </label>
            <label className="ops-field">
              <span>调账积分数量</span>
              <input
                type="number"
                min="0.01"
                step="1"
                className="ops-input ops-mono"
                placeholder="例如：100"
                value={adjustAmount}
                onChange={(e) => setAdjustAmount(e.target.value)}
              />
            </label>
            <label className="ops-field">
              <span>调账原因（必填）</span>
              <input
                type="text"
                className="ops-input"
                placeholder="例如：活动赠金 / 线上故障补偿"
                value={adjustReason}
                onChange={(e) => setAdjustReason(e.target.value)}
              />
            </label>
            <div className="ops-modal-actions">
              <button type="button" className="ops-btn" onClick={() => setAdjustTarget(null)}>
                取消
              </button>
              <button
                type="button"
                className="ops-btn ops-btn-primary"
                onClick={handleSubmitAdjust}
                disabled={submittingAdjust}
              >
                {submittingAdjust ? '提交中...' : '确认调账'}
              </button>
            </div>
          </div>
        </>
      )}
    </div>
  );
};

export default AdminOpsCenter;
