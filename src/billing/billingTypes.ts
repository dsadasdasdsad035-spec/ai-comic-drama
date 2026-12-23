export type PriceCapability = 'text' | 'image' | 'video' | 'audio' | 'vision';

export type PriceMetric =
  | 'text_in'
  | 'text_out'
  | 'image'
  | 'video_second'
  | 'audio_kchar'
  | 'request';

export type PricingMode = 'fixed_add' | 'rate_add' | 'hybrid';

export type PriceAuditAction = 'create' | 'update' | 'toggle' | 'delete';

export interface PriceRule {
  id: string;
  capability: PriceCapability;
  /** 用户侧展示名称 */
  model: string;
  /** 上游 apib.ai Model ID（或 '*' 表示兜底默认规则） */
  upstreamModelId: string;
  metric: PriceMetric;
  specKey: string;
  pricingMode: PricingMode;
  /** 上游三方单价（微元，1 元 = 1,000,000 微元） */
  upstreamUnitMicro: number;
  /** 费率加成（例如 0.1 表示 +10%） */
  markupRate: number;
  /** 固定加价（微元，例如 100000 表示 +¥0.10） */
  markupFixedMicro: number;
  /** 用户最终单价（微元） */
  finalUnitMicro: number;
  /** 平台单次/单位参考毛利（微元） */
  marginUnitMicro: number;
  enabled: boolean;
  note: string;
  updatedBy: string;
  updatedAt: string;
}

export interface PriceRulePayload {
  capability: PriceCapability;
  model: string;
  upstreamModelId: string;
  metric: PriceMetric;
  specKey?: string;
  pricingMode: PricingMode;
  upstreamUnitMicro: number;
  markupRate: number;
  markupFixedMicro: number;
  enabled?: boolean;
  note?: string;
  reason?: string;
}

export interface PriceSimulateRequest {
  capability: PriceCapability;
  upstreamModelId?: string;
  metric: PriceMetric;
  specKey?: string;
  pricingMode: PricingMode;
  upstreamUnitMicro: number;
  markupRate: number;
  markupFixedMicro: number;
  /** 通用用量（生图张数 / 视频秒数 / 语音千字数 / 请求次数） */
  quantity?: number;
  /** 文本输入 tokens（用于文本能力试算） */
  inputTokens?: number;
  /** 文本输出 tokens（用于文本能力试算） */
  outputTokens?: number;
}

export interface PriceSimulateResponse {
  /** 上游三方成本（微元） */
  upstreamCostMicro: number;
  /** 平台加价毛利（微元） */
  platformMarkupMicro: number;
  /** 用户实付总额（微元） */
  totalChargeMicro: number;
  /** 折算后平台最终单价（微元） */
  finalUnitMicro: number;
  /** 来源：服务端试算或本地实时预览 */
  source: 'server' | 'local';
}

export interface PriceAuditSnapshot {
  capability?: PriceCapability;
  model?: string;
  upstreamModelId?: string;
  metric?: PriceMetric;
  specKey?: string;
  pricingMode?: PricingMode;
  upstreamUnitMicro?: number;
  markupRate?: number;
  markupFixedMicro?: number;
  enabled?: boolean;
  note?: string;
}

export interface PriceAuditLog {
  id: string;
  ruleId: string;
  modelName: string;
  upstreamModelId: string;
  operator: string;
  action: PriceAuditAction;
  before: PriceAuditSnapshot | null;
  after: PriceAuditSnapshot | null;
  reason: string;
  createdAt: string;
}

/* ===== 用户余额与账单明细类型（供轨道 B / 双端统一复用） ===== */

export type BillingClientType = 'web' | 'desktop';

export type BillingLedgerStatus = 'charged' | 'refunded' | 'held' | 'failed';

export type BillingUserRole = 'admin' | 'member';

export interface BillingUserSummary {
  id: string;
  email?: string;
  name?: string;
  role: BillingUserRole;
  isAdmin: boolean;
  is_admin?: boolean;
}

export interface BillingMeResponse {
  authenticated: boolean;
  user: BillingUserSummary | null;
  /** 可用余额（微元） */
  balanceMicro: number;
  /** 预扣冻结余额（微元） */
  heldMicro: number;
  /** 今日消费（微元） */
  todaySpentMicro: number;
  /** 低余额提醒阈值（微元，默认 ¥2.00） */
  lowBalanceThresholdMicro: number;
}

export interface BillingLedgerItem {
  id: string;
  createdAt: string;
  capability: PriceCapability;
  model: string;
  upstreamModelId?: string;
  projectName?: string;
  taskName?: string;
  clientType: BillingClientType;
  usageText: string;
  upstreamCostMicro: number;
  platformMarkupMicro: number;
  totalChargeMicro: number;
  status: BillingLedgerStatus;
  traceId?: string;
}

export interface BillingLedgerQuery {
  range?: 'today' | '7d' | '30d' | 'all';
  capability?: PriceCapability | 'all';
  clientType?: BillingClientType | 'all';
  status?: BillingLedgerStatus | 'all';
  search?: string;
  limit?: number;
  offset?: number;
}

export interface BillingLedgerResponse {
  items: BillingLedgerItem[];
  total: number;
  summary: {
    totalSpentMicro: number;
    successCount: number;
    refundedCount: number;
  };
}

/* ===== 管理员全平台账单 / 支付订单 / 会员余额类型（P1） ===== */

export interface AdminUsageQuery {
  keyword?: string;
  userId?: string;
  model?: string;
  capability?: PriceCapability | 'all';
  status?: BillingLedgerStatus | 'all';
  from?: string;
  to?: string;
  limit?: number;
  offset?: number;
}

export interface AdminUsageItem {
  id: string;
  createdAt: string;
  userId: string;
  userEmail: string;
  capability: PriceCapability;
  model: string;
  upstreamModelId?: string;
  usageText: string;
  upstreamCostMicro: number;
  platformProfitMicro: number;
  totalChargeMicro: number;
  status: BillingLedgerStatus;
  clientType: BillingClientType;
  projectName?: string;
  traceId?: string;
}

export interface AdminUsageSummary {
  totalCostMicro: number;
  totalProfitMicro: number;
  totalRevenueMicro: number;
  totalCalls: number;
  chargedCount: number;
  refundedCount: number;
  heldCount: number;
}

export interface AdminUsageResponse {
  items: AdminUsageItem[];
  total: number;
  summary: AdminUsageSummary;
}

export type AdminOrderStatus = 'pending' | 'paid' | 'failed' | 'closed' | 'error' | string;

export interface AdminOrdersQuery {
  keyword?: string;
  status?: AdminOrderStatus | 'all';
  from?: string;
  to?: string;
  limit?: number;
  offset?: number;
}

export interface AdminOrderItem {
  id: string;
  tradeOrderId: string;
  providerOrderId: string;
  userId: string;
  userEmail: string;
  packId?: string;
  packTitle: string;
  amountMicro: number;
  creditsMicro: number;
  status: AdminOrderStatus;
  channel: string;
  createdAt: string;
  paidAt: string;
  note?: string;
}

export interface AdminOrdersSummary {
  totalPaidMicro: number;
  paidCount: number;
  pendingCount: number;
  failedCount: number;
  closedCount: number;
  totalCount: number;
}

export interface AdminOrdersResponse {
  items: AdminOrderItem[];
  total: number;
  summary: AdminOrdersSummary;
}

export interface AdminOrderReconcileResult {
  ok: boolean;
  orderId: string;
  status: AdminOrderStatus;
  message: string;
  credited?: boolean;
  order?: AdminOrderItem;
}

export interface AdminUsersQuery {
  keyword?: string;
  role?: BillingUserRole | 'all';
  limit?: number;
  offset?: number;
}

export interface AdminUserItem {
  id: string;
  email: string;
  role: BillingUserRole;
  isAdmin: boolean;
  emailVerified: boolean;
  balanceMicro: number;
  heldMicro: number;
  totalRechargedMicro: number;
  totalSpentMicro: number;
  createdAt: string;
  lastActiveAt: string;
}

export interface AdminUsersSummary {
  totalUsers: number;
  adminCount: number;
  memberCount: number;
  totalBalanceMicro: number;
  totalRechargedMicro: number;
  totalSpentMicro: number;
}

export interface AdminUsersResponse {
  items: AdminUserItem[];
  total: number;
  summary: AdminUsersSummary;
}

/* ===== 常量与枚举文案 ===== */

export const MICRO_PER_YUAN = 1_000_000;
export const TINY_AMOUNT_THRESHOLD_MICRO = 100; // ¥0.0001 = 100 微元

export const CAPABILITY_LABELS: Record<PriceCapability, string> = {
  text: '文本',
  image: '图像',
  video: '视频',
  audio: '语音',
  vision: '视觉',
};

export const CAPABILITY_TAB_LABELS: Record<'all' | 'text' | 'image' | 'video' | 'audio', string> = {
  all: '全部',
  text: '文本 (LLM)',
  image: '图像 (Image)',
  video: '视频 (Video)',
  audio: '语音 (Audio)',
};

export const PRICING_MODE_LABELS: Record<PricingMode, string> = {
  fixed_add: '按次固定加价',
  rate_add: '按用量费率加成',
  hybrid: '混合加价',
};

export const METRIC_UNIT_LABELS: Record<PriceMetric, string> = {
  text_in: '1M tokens',
  text_out: '1M tokens',
  image: '张',
  video_second: '秒',
  audio_kchar: '千字',
  request: '次',
};

export const DEFAULT_METRIC_BY_CAPABILITY: Record<PriceCapability, PriceMetric> = {
  text: 'text_in',
  image: 'image',
  video: 'video_second',
  audio: 'audio_kchar',
  vision: 'text_in',
};

/* ===== 微元 / 元 转换与格式化辅助函数 ===== */

export function yuanToMicro(yuan: number): number {
  if (!Number.isFinite(yuan)) return 0;
  return Math.round(yuan * MICRO_PER_YUAN);
}

export function centsToMicro(cents: number): number {
  if (!Number.isFinite(cents)) return 0;
  return Math.round(cents * 10_000);
}

export function microToYuan(micro: number): number {
  if (!Number.isFinite(micro)) return 0;
  return micro / MICRO_PER_YUAN;
}

export interface FormattedCurrency {
  /** 主展示文案（满足常规 2 位 / 小额 4 位 / < ¥0.0001 规则） */
  text: string;
  /** 悬浮 title 展示的 6 位小数精确值 */
  exactTitle: string;
  /** 是否触发极小额 < ¥0.0001 规则 */
  isTiny: boolean;
}

/**
 * 财务金额格式化：
 * - 常规保留 2 位小数；
 * - 小额（如 Token 费用）可指定 decimals=4，或绝对值 < ¥0.01 时自动保留 4 位小数；
 * - 非 0 且绝对值 < ¥0.0001（100 微元）时显示 `< ¥0.0001`，exactTitle 为 6 位小数精确值。
 */
export function formatCurrencyMicro(
  micro: number,
  opts?: {
    decimals?: 2 | 4;
    showSign?: boolean;
    prefix?: string;
    spaceAfterSymbol?: boolean;
  },
): FormattedCurrency {
  const safeMicro = Number.isFinite(micro) ? Math.round(micro) : 0;
  const absMicro = Math.abs(safeMicro);
  const yuan = safeMicro / MICRO_PER_YUAN;
  const absYuan = absMicro / MICRO_PER_YUAN;
  const symbol = opts?.prefix ?? '¥';
  const sp = opts?.spaceAfterSymbol ? ' ' : '';
  const sign = safeMicro < 0 ? '-' : opts?.showSign && safeMicro > 0 ? '+' : '';
  const exactTitle = `${sign}${symbol}${absYuan.toFixed(6)}`;

  if (absMicro > 0 && absMicro < TINY_AMOUNT_THRESHOLD_MICRO) {
    return {
      text: `${sign}< ${symbol}${sp}0.0001`,
      exactTitle,
      isTiny: true,
    };
  }

  const autoDecimals = opts?.decimals ?? (absMicro > 0 && absMicro < 10_000 ? 4 : 2);
  return {
    text: `${sign}${symbol}${sp}${absYuan.toFixed(autoDecimals)}`,
    exactTitle,
    isTiny: false,
  };
}

/**
 * 格式化费率加成展示，例如 0.1 -> "+0.10 费率 (+10%)"
 */
export function formatMarkupRate(rate: number): string {
  const safe = Number.isFinite(rate) ? rate : 0;
  const pct = Math.round(safe * 10000) / 100;
  return `+${safe.toFixed(2)} 费率 (${pct}%)`;
}

/**
 * 按统一计费公式计算平台最终单价（微元整数运算）：
 * final = upstream * (1 + rate) + fixed
 */
export function computeFinalUnitMicro(
  upstreamUnitMicro: number,
  pricingMode: PricingMode,
  markupRate: number,
  markupFixedMicro: number,
): number {
  const upstream = Math.max(0, Math.round(Number.isFinite(upstreamUnitMicro) ? upstreamUnitMicro : 0));
  const rate = pricingMode === 'fixed_add' ? 0 : Math.max(0, Number.isFinite(markupRate) ? markupRate : 0);
  const fixed =
    pricingMode === 'rate_add'
      ? 0
      : Math.max(0, Math.round(Number.isFinite(markupFixedMicro) ? markupFixedMicro : 0));
  return Math.round(upstream * (1 + rate)) + fixed;
}

/**
 * 本地实时试算（与后端微元公式保持完全一致，用于零延迟预览与离线降级）
 */
export function computeLocalSimulation(req: PriceSimulateRequest): PriceSimulateResponse {
  const upstreamUnit = Math.max(0, Math.round(req.upstreamUnitMicro || 0));
  const finalUnit = computeFinalUnitMicro(
    upstreamUnit,
    req.pricingMode,
    req.markupRate,
    req.markupFixedMicro,
  );

  let units = 1;
  if (req.metric === 'text_in' || req.metric === 'text_out') {
    const totalTokens = Math.max(0, (req.inputTokens ?? 0) + (req.outputTokens ?? 0));
    units = totalTokens / 1_000_000;
  } else {
    units = Math.max(0, req.quantity ?? 1);
  }

  const upstreamCostMicro = Math.round(upstreamUnit * units);
  const totalChargeMicro = Math.round(finalUnit * units);
  const platformMarkupMicro = totalChargeMicro - upstreamCostMicro;

  return {
    upstreamCostMicro,
    platformMarkupMicro,
    totalChargeMicro,
    finalUnitMicro: finalUnit,
    source: 'local',
  };
}
