import React, { useCallback, useEffect, useMemo, useState } from 'react'
import {
  Check,
  Monitor,
  RefreshCw,
  RotateCcw,
  Search,
  Sparkles,
  X,
  Globe,
} from 'lucide-react'
import {
  formatBillingAmount,
  formatBillingExact,
  microToAmount,
  type UserWalletSummary,
} from './BalanceBadge'
import './userBilling.css'

export type BillingCapability = 'text' | 'image' | 'video' | 'audio' | 'vision' | 'other'
export type BillingClientType = 'web' | 'desktop'
export type BillingLedgerStatus = 'charged' | 'refunded' | 'recharge'
export type BillingTimeRange = 'today' | '7d' | '30d' | 'all'

export interface UserLedgerEntry {
  id: number | string
  type: string
  amount_micro: number
  balance_after_micro?: number
  ref_type?: string
  ref_id?: string
  meta_json?: string | Record<string, unknown>
  created_at: string
  /* Phase 1/2 扩展字段（可选，向后兼容现有 ledger_entries） */
  capability?: BillingCapability
  model_key?: string
  project_name?: string
  task_label?: string
  client_type?: BillingClientType
  total_charge_micro?: number
  upstream_cost_micro?: number
  platform_markup_micro?: number
  status?: BillingLedgerStatus
  usage_summary?: string
  trace_id?: string
}

interface NormalizedLedgerRow {
  id: string
  createdAt: string
  timestamp: number
  capability: BillingCapability
  modelName: string
  projectLabel: string
  clientType: BillingClientType
  usageDetail: string
  amount: number
  status: BillingLedgerStatus
  searchText: string
}

function timeRangeToFrom(timeRange?: BillingTimeRange): string | null {
  if (!timeRange || timeRange === 'all') return null
  const now = new Date()
  let start: Date
  if (timeRange === 'today') {
    start = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0, 0)
  } else if (timeRange === '7d') {
    start = new Date(now.getTime() - 7 * 86_400_000)
  } else {
    start = new Date(now.getTime() - 30 * 86_400_000)
  }
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${start.getUTCFullYear()}-${pad(start.getUTCMonth() + 1)}-${pad(start.getUTCDate())} ${pad(start.getUTCHours())}:${pad(start.getUTCMinutes())}:${pad(start.getUTCSeconds())}`
}

export async function fetchUserLedger(params?: {
  limit?: number
  offset?: number
  timeRange?: BillingTimeRange
  capability?: BillingCapability | 'all'
  clientType?: BillingClientType | 'all'
  status?: BillingLedgerStatus | 'all'
  q?: string
}): Promise<{ entries: UserLedgerEntry[]; hasMore: boolean }> {
  const limit = params?.limit ?? 30
  const offset = params?.offset ?? 0

  // 充值记录来自 /api/billing/ledger，消费/退款明细来自 /api/billing/details
  if (params?.status === 'recharge') {
    const qs = new URLSearchParams()
    qs.set('limit', String(limit))
    qs.set('offset', String(offset))
    const res = await fetch(`/api/billing/ledger?${qs.toString()}`, { credentials: 'include' })
    if (!res.ok) {
      throw new Error(`加载充值记录失败 (${res.status})`)
    }
    const data = (await res.json()) as {
      ok?: boolean
      entries?: UserLedgerEntry[]
      has_more?: boolean
    }
    const entries = Array.isArray(data.entries) ? data.entries : []
    return {
      entries,
      hasMore: data.has_more ?? entries.length >= limit,
    }
  }

  const qs = new URLSearchParams()
  qs.set('limit', String(limit))
  qs.set('offset', String(offset))
  const from = timeRangeToFrom(params?.timeRange)
  if (from) qs.set('from', from)
  if (params?.capability && params.capability !== 'all' && params.capability !== 'other') {
    qs.set('capability', params.capability)
  }
  if (params?.clientType && params.clientType !== 'all') {
    qs.set('client_type', params.clientType)
  }
  if (params?.status && (params.status === 'charged' || params.status === 'refunded')) {
    qs.set('status', params.status)
  }

  const res = await fetch(`/api/billing/details?${qs.toString()}`, { credentials: 'include' })
  if (!res.ok) {
    throw new Error(`加载消费明细失败 (${res.status})`)
  }
  const data = (await res.json()) as {
    ok?: boolean
    items?: Array<Record<string, unknown>>
    summary?: { total_count?: number }
  }
  const rawItems = Array.isArray(data.items) ? data.items : []
  const entries: UserLedgerEntry[] = rawItems.map((it) => {
    const cap = String(it.capability ?? it.cap ?? 'other') as BillingCapability
    const totalChargeMicro = Number(it.total_charge_micro ?? 0)
    const status = String(it.status ?? 'charged') as BillingLedgerStatus
    const qty = Number(it.qty ?? 1)
    const specKey = String(it.spec_key ?? '')
    const usageSummary =
      cap === 'image'
        ? `${qty} 张${specKey && specKey !== 'default' ? ` (${specKey})` : ''}`
        : cap === 'video'
          ? `${qty} 秒${specKey && specKey !== 'default' ? ` (${specKey})` : ''}`
          : `${qty}${specKey && specKey !== 'default' ? ` (${specKey})` : ''}`
    return {
      id: (it.id as number | string) ?? '',
      type: status === 'refunded' ? 'refund' : 'usage',
      amount_micro: status === 'refunded' ? totalChargeMicro : -totalChargeMicro,
      created_at: String(it.created_at ?? ''),
      capability: cap,
      model_key: String(it.model ?? ''),
      project_name: it.project_id ? String(it.project_id) : undefined,
      client_type: (String(it.client_type ?? 'web') === 'desktop' ? 'desktop' : 'web') as BillingClientType,
      total_charge_micro: totalChargeMicro,
      upstream_cost_micro: Number(it.upstream_cost_micro ?? 0),
      platform_markup_micro: Number(it.platform_markup_micro ?? 0),
      status,
      usage_summary: usageSummary,
      trace_id: it.trace_id ? String(it.trace_id) : undefined,
      meta_json: (it.meta as Record<string, unknown>) ?? undefined,
    }
  })
  const totalCount = Number(data.summary?.total_count ?? 0)
  return {
    entries,
    hasMore: totalCount > 0 ? offset + entries.length < totalCount : entries.length >= limit,
  }
}

function parseMeta(raw?: string | Record<string, unknown>): Record<string, unknown> {
  if (!raw) return {}
  if (typeof raw === 'object') return raw
  try {
    const parsed = JSON.parse(raw) as unknown
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {}
  } catch {
    return {}
  }
}

function inferCapability(entry: UserLedgerEntry, meta: Record<string, unknown>): BillingCapability {
  const raw = String(entry.capability || meta.capability || meta.kind || '').toLowerCase()
  if (raw.includes('image') || raw.includes('seedream')) return 'image'
  if (raw.includes('video') || raw.includes('seedance')) return 'video'
  if (raw.includes('audio') || raw.includes('voice') || raw.includes('tts')) return 'audio'
  if (raw.includes('vision')) return 'vision'
  if (raw.includes('text') || raw.includes('llm') || raw.includes('chat')) return 'text'
  return 'other'
}

function inferStatus(entry: UserLedgerEntry, meta: Record<string, unknown>): BillingLedgerStatus {
  if (entry.status) return entry.status
  const t = String(entry.type || '').toLowerCase()
  if (t === 'recharge' || t === 'topup' || t === 'bonus' || t === 'admin_adjust' || t === 'gift') return 'recharge'
  if (t === 'refund' || t === 'release' || meta.refunded === true || meta.status === 'refunded') {
    return 'refunded'
  }
  return 'charged'
}

function formatUsageDetail(entry: UserLedgerEntry, meta: Record<string, unknown>): string {
  if (entry.usage_summary) return entry.usage_summary
  if (String(entry.type || '').toLowerCase() === 'admin_adjust') {
    const dir = Number(entry.amount_micro || 0) < 0 ? '扣减' : '增加'
    const reason = String(meta.reason || '管理员手工调账')
    return `${dir} · ${reason}`
  }
  const promptTokens = Number(meta.prompt_tokens ?? meta.input_tokens ?? 0)
  const completionTokens = Number(meta.completion_tokens ?? meta.output_tokens ?? 0)
  if (promptTokens > 0 || completionTokens > 0) {
    return `${promptTokens.toLocaleString()} in / ${completionTokens.toLocaleString()} out`
  }
  const images = Number(meta.images ?? meta.image_count ?? meta.count ?? 0)
  if (images > 0) return `${images} 张`
  const seconds = Number(meta.seconds ?? meta.duration ?? 0)
  if (seconds > 0) return `${seconds} 秒`
  const chars = Number(meta.chars ?? meta.characters ?? 0)
  if (chars > 0) return `${chars.toLocaleString()} 字`
  return entry.type === 'recharge' ? '余额充值' : '1 次调用'
}

function normalizeEntry(entry: UserLedgerEntry): NormalizedLedgerRow {
  const meta = parseMeta(entry.meta_json)
  const capability = inferCapability(entry, meta)
  const status = inferStatus(entry, meta)
  const modelName = String(
    entry.model_key ||
      meta.model ||
      meta.model_key ||
      (String(entry.type || '').toLowerCase() === 'admin_adjust'
        ? '管理员手工调账'
        : status === 'recharge'
          ? '账户充值'
          : '未知模型'),
  )
  const projectLabel = String(
    entry.project_name || entry.task_label || meta.project || meta.project_name || entry.ref_id || '默认工作区',
  )
  const clientRaw = String(entry.client_type || meta.client_type || meta.source || 'web').toLowerCase()
  const clientType: BillingClientType = clientRaw.includes('desk') || clientRaw.includes('electron') ? 'desktop' : 'web'
  const micro =
    entry.total_charge_micro !== undefined && entry.total_charge_micro > 0
      ? entry.total_charge_micro
      : Math.abs(Number(entry.amount_micro || 0))
  const amount = microToAmount(micro)
  const parsedTime = Date.parse(entry.created_at)

  return {
    id: String(entry.id),
    createdAt: entry.created_at,
    timestamp: Number.isFinite(parsedTime) ? parsedTime : 0,
    capability,
    modelName,
    projectLabel,
    clientType,
    usageDetail: formatUsageDetail(entry, meta),
    amount,
    status,
    searchText: `${modelName} ${projectLabel} ${entry.trace_id || ''} ${entry.ref_id || ''}`.toLowerCase(),
  }
}

const CAPABILITY_LABELS: Record<BillingCapability, string> = {
  text: '文本',
  image: '图像',
  video: '视频',
  audio: '语音',
  vision: '视觉',
  other: '其他',
}

function formatDateTime(iso: string): string {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return iso
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}

export interface UserBillingDrawerProps {
  open: boolean
  onClose: () => void
  /** 可选：当前钱包汇总，用于在顶部第一张卡展示实时余额 */
  wallet?: UserWalletSummary | null
  /** 可选：受控传入明细列表（不传则自动请求 /api/billing/ledger） */
  entries?: UserLedgerEntry[]
  /** 点击「立即充值」回调 */
  onRecharge?: () => void
  currencySymbol?: string
}

export const UserBillingDrawer: React.FC<UserBillingDrawerProps> = ({
  open,
  onClose,
  wallet,
  entries: controlledEntries,
  onRecharge,
  currencySymbol = '¥',
}) => {
  const [timeRange, setTimeRange] = useState<BillingTimeRange>('7d')
  const [capability, setCapability] = useState<BillingCapability | 'all'>('all')
  const [clientType, setClientType] = useState<BillingClientType | 'all'>('all')
  const [statusFilter, setStatusFilter] = useState<BillingLedgerStatus | 'all'>('all')
  const [keyword, setKeyword] = useState('')

  const [items, setItems] = useState<UserLedgerEntry[]>(controlledEntries ?? [])
  const [loading, setLoading] = useState(false)
  const [loadingMore, setLoadingMore] = useState(false)
  const [hasMore, setHasMore] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const pageSize = 30

  const loadPage = useCallback(
    async (offset: number, append: boolean) => {
      if (controlledEntries !== undefined) {
        setItems(controlledEntries)
        setHasMore(false)
        return
      }
      if (append) setLoadingMore(true)
      else setLoading(true)
      setError(null)
      try {
        const res = await fetchUserLedger({
          limit: pageSize,
          offset,
          timeRange,
          capability,
          clientType,
          status: statusFilter,
          q: keyword,
        })
        setItems((prev) => (append ? [...prev, ...res.entries] : res.entries))
        setHasMore(res.hasMore)
      } catch (err) {
        setError(err instanceof Error ? err.message : '加载账单失败')
      } finally {
        setLoading(false)
        setLoadingMore(false)
      }
    },
    [controlledEntries, timeRange, capability, clientType, statusFilter, keyword],
  )

  useEffect(() => {
    if (!open) return
    void loadPage(0, false)
  }, [open, loadPage])

  useEffect(() => {
    if (!open) return
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    document.addEventListener('keydown', handleKeyDown)
    return () => document.removeEventListener('keydown', handleKeyDown)
  }, [open, onClose])

  const normalizedRows = useMemo(() => {
    const now = Date.now()
    const startOfToday = new Date()
    startOfToday.setHours(0, 0, 0, 0)
    const minTs =
      timeRange === 'today'
        ? startOfToday.getTime()
        : timeRange === '7d'
          ? now - 7 * 86_400_000
          : timeRange === '30d'
            ? now - 30 * 86_400_000
            : 0
    const kw = keyword.trim().toLowerCase()

    return items
      .map(normalizeEntry)
      .filter((row) => {
        if (minTs > 0 && row.timestamp > 0 && row.timestamp < minTs) return false
        if (capability !== 'all' && row.capability !== capability) return false
        if (clientType !== 'all' && row.clientType !== clientType) return false
        if (statusFilter !== 'all' && row.status !== statusFilter) return false
        if (kw && !row.searchText.includes(kw)) return false
        return true
      })
  }, [items, timeRange, capability, clientType, statusFilter, keyword])

  const summary = useMemo(() => {
    let totalSpent = 0
    let chargedCount = 0
    let refundedCount = 0
    for (const row of normalizedRows) {
      if (row.status === 'charged') {
        totalSpent += row.amount
        chargedCount += 1
      } else if (row.status === 'refunded') {
        refundedCount += 1
      }
    }
    return { totalSpent, chargedCount, refundedCount }
  }, [normalizedRows])

  if (!open) return null

  const availableBalance =
    wallet?.available_credits !== undefined
      ? wallet.available_credits
      : wallet
        ? microToAmount(wallet.available_micro ?? wallet.balance_micro)
        : null

  return (
    <div
      className="ub-drawer-backdrop"
      role="presentation"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <aside className="ub-drawer" role="dialog" aria-modal="true" aria-label="消费明细账单">
        <header className="ub-drawer-header">
          <div className="ub-drawer-title-group">
            <h2 className="ub-drawer-title">消费明细账单</h2>
            <span className="ub-drawer-subtitle">Web / Desktop 统一流水</span>
          </div>
          <div className="ub-drawer-header-actions">
            <button
              type="button"
              className="ub-btn ub-btn-icon"
              onClick={() => void loadPage(0, false)}
              disabled={loading}
              title="刷新账单"
              aria-label="刷新账单"
            >
              <RefreshCw size={13} className={loading ? 'ub-spin' : ''} aria-hidden="true" />
            </button>
            <button
              type="button"
              className="ub-btn ub-btn-ghost ub-btn-icon"
              onClick={onClose}
              title="关闭 (Esc)"
              aria-label="关闭"
            >
              <X size={15} aria-hidden="true" />
            </button>
          </div>
        </header>

        {/* 顶部 52px 紧凑概览条（可用积分 + 本期消耗 + 立即充值） */}
        <section className="ub-overview-bar" aria-label="账单汇总">
          <div className="ub-overview-metrics">
            <div className="ub-overview-item is-primary">
              <span className="ub-overview-label">
                {availableBalance !== null ? '可用积分' : '本期实付'}
              </span>
              <strong
                className={`ub-overview-val is-lg ${
                  availableBalance !== null && availableBalance < 2 ? 'is-warn' : ''
                }`}
                title={
                  availableBalance !== null
                    ? formatBillingExact(availableBalance, currencySymbol)
                    : formatBillingExact(summary.totalSpent, currencySymbol)
                }
              >
                {availableBalance !== null
                  ? formatBillingAmount(availableBalance, { symbol: currencySymbol })
                  : formatBillingAmount(summary.totalSpent, { symbol: currencySymbol })}
              </strong>
            </div>

            <span className="ub-overview-sep" aria-hidden="true" />

            <div className="ub-overview-item">
              <span className="ub-overview-label">本期消耗</span>
              <strong
                className="ub-overview-val"
                title={formatBillingExact(summary.totalSpent, currencySymbol)}
              >
                {formatBillingAmount(summary.totalSpent, { symbol: currencySymbol })}
              </strong>
              <span className="ub-overview-meta ub-mono">{summary.chargedCount} 笔</span>
            </div>

            <span className="ub-overview-sep" aria-hidden="true" />

            <div className="ub-overview-item" title="上游异常自动全额退还预扣">
              <span className="ub-overview-label">免扣/已退</span>
              <strong className="ub-overview-val is-muted">{summary.refundedCount}</strong>
            </div>
          </div>

          {onRecharge && (
            <button type="button" className="ub-btn ub-btn-primary ub-overview-cta" onClick={onRecharge}>
              <Sparkles size={12} aria-hidden="true" />
              <span>立即充值</span>
            </button>
          )}
        </section>

        {/* 单行 36px 多维筛选工具条 */}
        <section className="ub-filter-bar" aria-label="账单筛选">
          <div className="ub-filter-row">
            <div className="ub-seg-group" role="group" aria-label="时间范围">
              {(
                [
                  ['today', '今天'],
                  ['7d', '7天'],
                  ['30d', '30天'],
                  ['all', '全部'],
                ] as const
              ).map(([val, label]) => (
                <button
                  key={val}
                  type="button"
                  className={`ub-seg-btn ${timeRange === val ? 'is-active' : ''}`}
                  onClick={() => setTimeRange(val)}
                >
                  {label}
                </button>
              ))}
            </div>

            <div className="ub-seg-group" role="group" aria-label="能力类型">
              {(
                [
                  ['all', '全部'],
                  ['text', '文本'],
                  ['image', '图像'],
                  ['video', '视频'],
                  ['audio', '语音'],
                ] as const
              ).map(([val, label]) => (
                <button
                  key={val}
                  type="button"
                  className={`ub-seg-btn ${capability === val ? 'is-active' : ''}`}
                  onClick={() => setCapability(val)}
                >
                  {label}
                </button>
              ))}
            </div>

            <select
              className="ub-select"
              aria-label="来源端筛选"
              value={clientType}
              onChange={(e) => setClientType(e.target.value as BillingClientType | 'all')}
            >
              <option value="all">全部端</option>
              <option value="web">Web</option>
              <option value="desktop">Desktop</option>
            </select>

            <select
              className="ub-select"
              aria-label="扣费状态筛选"
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value as BillingLedgerStatus | 'all')}
            >
              <option value="all">全部状态</option>
              <option value="charged">✓ 已扣费</option>
              <option value="refunded">↺ 失败免扣</option>
            </select>

            <div className="ub-search-wrap">
              <Search size={12} className="ub-search-icon" aria-hidden="true" />
              <input
                type="search"
                className="ub-input ub-search-input"
                placeholder="搜索项目 / 模型..."
                value={keyword}
                onChange={(e) => setKeyword(e.target.value)}
              />
            </div>
          </div>
        </section>

        {/* 明细列表 */}
        <div className="ub-drawer-body">
          {loading ? (
            <div className="ub-state-box" role="status">
              <RefreshCw size={18} className="ub-spin" aria-hidden="true" />
              <span>正在加载消费明细...</span>
            </div>
          ) : error ? (
            <div className="ub-state-box" role="alert">
              <span style={{ color: 'var(--danger)' }}>{error}</span>
              <button type="button" className="ub-btn" onClick={() => void loadPage(0, false)}>
                重新加载
              </button>
            </div>
          ) : normalizedRows.length === 0 ? (
            <div className="ub-state-box">
              <span>当前筛选条件下暂无消费记录</span>
            </div>
          ) : (
            <div className="ub-table-wrap">
              <table className="ub-table">
                <thead>
                  <tr>
                    <th>时间</th>
                    <th>能力与模型</th>
                    <th>关联项目</th>
                    <th>来源端</th>
                    <th>用量详情</th>
                    <th className="is-right">实付金额</th>
                    <th>状态</th>
                  </tr>
                </thead>
                <tbody>
                  {normalizedRows.map((row) => {
                    const isRefunded = row.status === 'refunded'
                    const isRecharge = row.status === 'recharge'
                    const displayAmount = isRecharge
                      ? formatBillingAmount(row.amount, { symbol: currencySymbol, showSign: true })
                      : formatBillingAmount(row.amount, { symbol: currencySymbol })
                    const exactTitle = formatBillingExact(row.amount, currencySymbol)

                    return (
                      <tr key={row.id}>
                        <td className="ub-cell-time">{formatDateTime(row.createdAt)}</td>
                        <td>
                          <div className="ub-cell-primary">
                            <span className="ub-pill ub-pill-cap">
                              {CAPABILITY_LABELS[row.capability]}
                            </span>
                          </div>
                          <div className="ub-cell-sub ub-mono">{row.modelName}</div>
                        </td>
                        <td>
                          <div className="ub-cell-primary">{row.projectLabel}</div>
                        </td>
                        <td>
                          <span className="ub-pill">
                            {row.clientType === 'desktop' ? (
                              <>
                                <Monitor size={11} aria-hidden="true" />
                                <span>Desktop</span>
                              </>
                            ) : (
                              <>
                                <Globe size={11} aria-hidden="true" />
                                <span>Web</span>
                              </>
                            )}
                          </span>
                        </td>
                        <td className="ub-mono" style={{ fontSize: 11, color: 'var(--text-2)' }}>
                          {row.usageDetail}
                        </td>
                        <td
                          className={`is-right ub-cell-amount ${
                            isRecharge ? 'is-credit' : isRefunded ? 'is-refunded' : ''
                          }`}
                          title={`精确金额：${exactTitle}`}
                        >
                          {displayAmount}
                        </td>
                        <td>
                          {isRecharge ? (
                            <span className="ub-status-badge is-recharge">
                              <Check size={11} aria-hidden="true" />
                              <span>充值到账</span>
                            </span>
                          ) : isRefunded ? (
                            <span className="ub-status-badge is-refunded">
                              <RotateCcw size={11} aria-hidden="true" />
                              <span>↺ 失败免扣</span>
                            </span>
                          ) : (
                            <span className="ub-status-badge is-charged">
                              <Check size={11} aria-hidden="true" />
                              <span>✓ 已扣费</span>
                            </span>
                          )}
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          )}

          <div className="ub-drawer-footer">
            <span>
              当前显示 <strong className="ub-mono">{normalizedRows.length}</strong> 条记录
            </span>
            {hasMore && (
              <button
                type="button"
                className="ub-btn"
                disabled={loadingMore}
                onClick={() => void loadPage(items.length, true)}
              >
                {loadingMore ? (
                  <>
                    <RefreshCw size={12} className="ub-spin" aria-hidden="true" />
                    <span>加载中...</span>
                  </>
                ) : (
                  <span>加载更多</span>
                )}
              </button>
            )}
          </div>
        </div>
      </aside>
    </div>
  )
}

export default UserBillingDrawer
