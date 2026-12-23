export type PriceCapability = 'text' | 'image' | 'video' | 'audio' | 'vision';

export type PriceMetric =
  | 'text_in'
  | 'text_out'
  | 'image'
  | 'video_second'
  | 'audio_char'
  | 'audio_kchar'
  | 'request';

export type PricingMode = 'fixed_add' | 'rate_add' | 'hybrid';

export type PriceAuditAction = 'create' | 'update' | 'toggle' | 'delete';

export type KnownProviderKind =
  | '*'
  | 'apimart'
  | 'ark'
  | 'openai'
  | 'minimax'
  | 'elevenlabs'
  | 'volc-tts';

export interface ProviderKindOption {
  value: KnownProviderKind;
  /** 完整选项文案（用于下拉选择器与 tooltip） */
  label: string;
  /** 紧凑徽标文案（用于表格列与账单标签） */
  shortLabel: string;
}

export type ProviderKindBadgeTone =
  | 'wildcard'
  | 'apimart'
  | 'ark'
  | 'openai'
  | 'minimax'
  | 'elevenlabs'
  | 'volc-tts'
  | 'custom'
  | 'empty';

export interface PriceRule {
  id: string;
  capability: PriceCapability;
  /** 适用渠道标识（默认 '*' 表示全局通用，如 apimart / ark / openai 等） */
  providerKind?: string;
  /** 用户侧展示名称 */
  model: string;
  /** 上游 Model ID（或 '*' 表示兜底默认规则） */
  upstreamModelId: string;
  metric: PriceMetric;
  specKey: string;
  pricingMode: PricingMode;
  /** 上游三方单价（微积分，1 Credit = 1,000,000 微积分） */
  upstreamUnitMicro: number;
  /** 费率加成（例如 0.20 表示 +20%，即 1.20x） */
  markupRate: number;
  /** 固定加价（微积分，例如 100000 表示 +0.10 Credits） */
  markupFixedMicro: number;
  /** 用户最终单价（微积分） */
  finalUnitMicro: number;
  /** 平台单次/单位参考毛利（微积分） */
  marginUnitMicro: number;
  enabled: boolean;
  note: string;
  updatedBy: string;
  updatedAt: string;
}

export interface PriceRulePayload {
  capability: PriceCapability;
  providerKind?: string;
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

export type PriceRuleInput = PriceRulePayload;

export interface PriceSimulateRequest {
  capability: PriceCapability;
  providerKind?: string;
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
  providerKind?: string;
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

/* ===== 管理员全局一键调价 / 恢复推荐模板类型 ===== */

export interface BulkMarkupRequest {
  /** 目标倍率（例如 1.20 表示 1.20x，即加价 20%） */
  multiplier: number;
  /** 可选加价百分比（例如 20 表示 +20%，未传时按 (multiplier - 1) * 100 推导） */
  markupPct?: number;
  /** 可选：仅针对指定渠道调价（留空或 'all' 表示全部渠道） */
  providerKind?: string;
  /** 调价原因（选填，写入审计日志） */
  reason?: string;
}

export interface BulkMarkupResponse {
  ok: boolean;
  updatedCount: number;
  multiplier: number;
  markupPct: number;
  markupRate: number;
  message: string;
  rules?: PriceRule[];
}

export interface ResetRecommendedRequest {
  reason?: string;
}

export interface ResetRecommendedResponse {
  ok: boolean;
  updatedCount: number;
  createdCount?: number;
  multiplier: number;
  message: string;
  rules?: PriceRule[];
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
  providerKind?: string;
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
  providerKind?: string;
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
  providerKind?: string;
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
export const MICRO_PER_CREDIT = 1_000_000;
export const TINY_AMOUNT_THRESHOLD_MICRO = 100; // 0.0001 Credits / 元 = 100 微单位
/** 参考换算：1 Credit ≈ ¥0.70（$1 = ¥7.00 = 10 Credits） */
export const CNY_PER_CREDIT = 0.7;
/** 亏损红线倍率：< 1.05x（加价率 < 5%）未覆盖支付手续费 */
export const LOSS_REDLINE_MULTIPLIER = 1.05;
export const LOSS_REDLINE_WARNING_TEXT = '低于 1.05x 亏损红线（未覆盖支付手续费）';

export const PROVIDER_KIND_OPTIONS: readonly ProviderKindOption[] = [
  { value: '*', label: '通用 (*)', shortLabel: '通用 *' },
  { value: 'apimart', label: 'apib.ai (apimart)', shortLabel: 'apib.ai' },
  { value: 'ark', label: '火山方舟 (ark)', shortLabel: '火山方舟' },
  { value: 'openai', label: 'OpenAI 兼容 (openai)', shortLabel: 'OpenAI 兼容' },
  { value: 'minimax', label: 'MiniMax (minimax)', shortLabel: 'MiniMax' },
  { value: 'elevenlabs', label: 'ElevenLabs (elevenlabs)', shortLabel: 'ElevenLabs' },
  { value: 'volc-tts', label: '火山语音 (volc-tts)', shortLabel: '火山语音' },
] as const;

export const PROVIDER_KIND_LABELS: Record<KnownProviderKind, string> = {
  '*': '通用 (*)',
  apimart: 'apib.ai (apimart)',
  ark: '火山方舟 (ark)',
  openai: 'OpenAI 兼容 (openai)',
  minimax: 'MiniMax (minimax)',
  elevenlabs: 'ElevenLabs (elevenlabs)',
  'volc-tts': '火山语音 (volc-tts)',
};

export const PROVIDER_KIND_SHORT_LABELS: Record<KnownProviderKind, string> = {
  '*': '通用 *',
  apimart: 'apib.ai',
  ark: '火山方舟',
  openai: 'OpenAI 兼容',
  minimax: 'MiniMax',
  elevenlabs: 'ElevenLabs',
  'volc-tts': '火山语音',
};

const KNOWN_PROVIDER_KIND_SET = new Set<string>(PROVIDER_KIND_OPTIONS.map((o) => o.value));

/** 规范化渠道标识：空值回退为 fallback（定价规则默认 '*'），已知预设统一小写 */
export function normalizeProviderKind(raw?: string | null, fallback = '*'): string {
  const trimmed = (raw ?? '').trim();
  if (!trimmed) return fallback;
  const lower = trimmed.toLowerCase();
  return KNOWN_PROVIDER_KIND_SET.has(lower) ? lower : trimmed;
}

/** 将渠道标识映射为展示文案（未命中预设时直接展示原值） */
export function getProviderKindLabel(
  providerKind?: string | null,
  opts?: { compact?: boolean; emptyLabel?: string },
): string {
  const trimmed = (providerKind ?? '').trim();
  if (!trimmed) return opts?.emptyLabel ?? '—';
  const lower = trimmed.toLowerCase();
  if (KNOWN_PROVIDER_KIND_SET.has(lower)) {
    const key = lower as KnownProviderKind;
    return opts?.compact ? PROVIDER_KIND_SHORT_LABELS[key] : PROVIDER_KIND_LABELS[key];
  }
  return trimmed;
}

/** 获取渠道语义徽标色系 modifier */
export function getProviderKindBadgeTone(providerKind?: string | null): ProviderKindBadgeTone {
  const trimmed = (providerKind ?? '').trim();
  if (!trimmed) return 'empty';
  const lower = trimmed.toLowerCase();
  if (lower === '*') return 'wildcard';
  if (
    lower === 'apimart' ||
    lower === 'ark' ||
    lower === 'openai' ||
    lower === 'minimax' ||
    lower === 'elevenlabs' ||
    lower === 'volc-tts'
  ) {
    return lower;
  }
  return 'custom';
}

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
  audio_char: '字符',
  audio_kchar: '千字',
  request: '次',
};

export const DEFAULT_METRIC_BY_CAPABILITY: Record<PriceCapability, PriceMetric> = {
  text: 'text_in',
  image: 'image',
  video: 'video_second',
  audio: 'audio_char',
  vision: 'text_in',
};

/* ===== 微积分 / Credits 与微元转换与格式化辅助函数 ===== */

export function creditsToMicro(credits: number): number {
  if (!Number.isFinite(credits)) return 0;
  return Math.round(credits * MICRO_PER_CREDIT);
}

export function microToCredits(micro: number): number {
  if (!Number.isFinite(micro)) return 0;
  return micro / MICRO_PER_CREDIT;
}

/** 将微积分转为不带科学计数法的表单输入字符串（支持最小 0.000001 Credits） */
export function microToCreditsInput(micro: number): string {
  if (!Number.isFinite(micro) || micro === 0) return '0';
  const credits = micro / MICRO_PER_CREDIT;
  const fixed = credits.toFixed(6);
  return fixed.replace(/(\.\d*?[1-9])0+$/, '$1').replace(/\.0+$/, '');
}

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
  /** 主展示文案（满足常规 2 位 / 小额 4 位 / < 0.0001 规则） */
  text: string;
  /** 悬浮 title 展示的 6 位小数精确值 */
  exactTitle: string;
  /** 是否触发极小额 < 0.0001 规则 */
  isTiny: boolean;
}

/**
 * Credits（积分）金额格式化：
 * - 常规 2 位小数；存在更细精度（如 0.2925 / 0.00005）时自动保留 4 位或 6 位，避免单价失真；
 * - 悬浮 title 提供 6 位小数精确 Credits 与人民币参考换算（1 Credit ≈ ¥0.70）。
 */
export function formatCreditsMicro(
  micro: number,
  opts?: {
    decimals?: 2 | 4 | 6;
    showSign?: boolean;
    compactTiny?: boolean;
    unitLabel?: string;
  },
): FormattedCurrency {
  const safeMicro = Number.isFinite(micro) ? Math.round(micro) : 0;
  const absMicro = Math.abs(safeMicro);
  const absCredits = absMicro / MICRO_PER_CREDIT;
  const sign = safeMicro < 0 ? '-' : opts?.showSign && safeMicro > 0 ? '+' : '';
  const unitLabel = opts?.unitLabel ?? 'Credits';
  const unitSuffix = unitLabel ? ` ${unitLabel}` : '';
  const refCny = absCredits * CNY_PER_CREDIT;
  const exactTitle = `${sign}${absCredits.toFixed(6)} Credits（参考 ≈ ¥${refCny.toFixed(4)}）`;

  if (absMicro > 0 && absMicro < TINY_AMOUNT_THRESHOLD_MICRO) {
    if (opts?.compactTiny) {
      return {
        text: `${sign}< 0.0001${unitSuffix}`,
        exactTitle,
        isTiny: true,
      };
    }
    return {
      text: `${sign}${absCredits.toFixed(6)}${unitSuffix}`,
      exactTitle,
      isTiny: true,
    };
  }

  let decimals: number;
  if (opts?.decimals != null) {
    decimals = opts.decimals;
  } else if (absMicro === 0) {
    decimals = 2;
  } else if (absMicro % 100 !== 0) {
    decimals = 6;
  } else if (absMicro % 10_000 !== 0) {
    decimals = 4;
  } else {
    decimals = 2;
  }

  return {
    text: `${sign}${absCredits.toFixed(decimals)}${unitSuffix}`,
    exactTitle,
    isTiny: false,
  };
}

/**
 * 财务金额格式化（人民币 ¥，供订单/既有控制台复用）：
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
 * 计算规则的等效加价倍率（不受极小单价取整误差影响）：
 * - rate_add: 1 + markupRate
 * - fixed_add: upstream > 0 ? 1 + fixed / upstream : (fixed > 0 ? Infinity : 1)
 * - hybrid: upstream > 0 ? 1 + markupRate + fixed / upstream : (fixed > 0 ? Infinity : 1 + markupRate)
 */
export function computeEffectiveMultiplier(
  upstreamUnitMicro: number,
  pricingMode: PricingMode,
  markupRate: number,
  markupFixedMicro: number,
): number {
  const upstream = Math.max(0, Number.isFinite(upstreamUnitMicro) ? upstreamUnitMicro : 0);
  const rate = pricingMode === 'fixed_add' ? 0 : Math.max(0, Number.isFinite(markupRate) ? markupRate : 0);
  const fixed = pricingMode === 'rate_add' ? 0 : Math.max(0, Number.isFinite(markupFixedMicro) ? markupFixedMicro : 0);

  if (pricingMode === 'rate_add') {
    return 1 + rate;
  }
  if (upstream <= 0) {
    return fixed > 0 ? Number.POSITIVE_INFINITY : 1 + rate;
  }
  return 1 + rate + fixed / upstream;
}

/** 判断倍率是否低于 1.05x 亏损红线（保留 1e-9 容差避免浮点 1.0499999998 误报） */
export function isBelowLossRedline(multiplier: number): boolean {
  if (!Number.isFinite(multiplier)) return false;
  return multiplier < LOSS_REDLINE_MULTIPLIER - 1e-9;
}

/** 格式化倍率展示，例如 1.2 -> "1.20x" */
export function formatMultiplier(multiplier: number): string {
  if (!Number.isFinite(multiplier)) return '∞';
  return `${multiplier.toFixed(2)}x`;
}

/**
 * 格式化费率加成展示，例如 0.2 -> "1.20x (+20%)"
 */
export function formatMarkupRate(rate: number): string {
  const safe = Number.isFinite(rate) ? rate : 0;
  const pct = Math.round(safe * 10000) / 100;
  return `${(1 + safe).toFixed(2)}x (+${pct}%)`;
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
