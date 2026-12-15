import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  Check,
  CheckCircle2,
  Circle,
  Clock,
  Copy,
  Edit3,
  FileText,
  Play,
  Plus,
  Trash2,
  Webhook,
  X,
  XCircle,
} from 'lucide-react'
import type { CreativeExpert } from '../creative/expertTypes'
import {
  deleteBotTriggerApi,
  listBotTriggerRunsApi,
  listBotTriggersApi,
  runBotTriggerNowApi,
  toggleBotTriggerApi,
  upsertBotTriggerApi,
} from './botP1Api'
import type { BotTrigger, BotTriggerRun } from './botP1Types'

type FilterKind = 'all' | 'cron' | 'webhook'

const CRON_PRESETS = [
  { id: 'hourly', label: '每小时', expr: '0 * * * *', desc: '每小时整点' },
  { id: 'daily9', label: '每天早 9 点', expr: '0 9 * * *', desc: '每天 09:00' },
  { id: 'mon9', label: '每周一早 9 点', expr: '0 9 * * 1', desc: '每周一 09:00' },
]

function parseCronField(field: string, min: number, max: number): Set<number> | null {
  const out = new Set<number>()
  for (const rawPart of field.split(',')) {
    const part = rawPart.trim()
    if (!part) return null
    const [rangePart, stepPart] = part.split('/')
    const step = stepPart !== undefined ? Number(stepPart) : 1
    if (!Number.isInteger(step) || step <= 0) return null
    if (rangePart === '*') {
      for (let v = min; v <= max; v += step) out.add(v)
    } else if (rangePart.includes('-')) {
      const [aStr, bStr] = rangePart.split('-')
      const a = Number(aStr)
      const b = Number(bStr)
      if (!Number.isInteger(a) || !Number.isInteger(b) || a < min || b > max || a > b) return null
      for (let v = a; v <= b; v += step) out.add(v)
    } else {
      const v = Number(rangePart)
      if (!Number.isInteger(v) || v < min || v > max) return null
      if (stepPart !== undefined) {
        for (let cur = v; cur <= max; cur += step) out.add(cur)
      } else {
        out.add(v)
      }
    }
  }
  return out.size > 0 ? out : null
}

/** 前端 5 段标准 Cron 解析与下次执行时间预览 */
function previewNextCron(expr: string): { valid: boolean; nextText: string; humanText: string; error?: string } {
  const trimmed = String(expr || '').trim()
  const parts = trimmed.split(/\s+/)
  if (parts.length !== 5) {
    return { valid: false, nextText: '', humanText: '', error: 'Cron 表达式需为 5 段（分 时 日 月 周）' }
  }
  const mins = parseCronField(parts[0], 0, 59)
  const hours = parseCronField(parts[1], 0, 23)
  const doms = parseCronField(parts[2], 1, 31)
  const months = parseCronField(parts[3], 1, 12)
  const dows = parseCronField(parts[4], 0, 7)
  if (!mins || !hours || !doms || !months || !dows) {
    return { valid: false, nextText: '', humanText: '', error: 'Cron 字段取值越界或语法不合法' }
  }
  if (dows.has(7)) dows.add(0)

  const preset = CRON_PRESETS.find((p) => p.expr === trimmed)
  const humanText = preset ? preset.desc : `定时 ${trimmed}`

  const probe = new Date()
  probe.setSeconds(0, 0)
  probe.setMinutes(probe.getMinutes() + 1)
  const limit = 60 * 24 * 31
  for (let i = 0; i < limit; i += 1) {
    if (
      months.has(probe.getMonth() + 1) &&
      doms.has(probe.getDate()) &&
      dows.has(probe.getDay()) &&
      hours.has(probe.getHours()) &&
      mins.has(probe.getMinutes())
    ) {
      const y = probe.getFullYear()
      const mo = String(probe.getMonth() + 1).padStart(2, '0')
      const d = String(probe.getDate()).padStart(2, '0')
      const h = String(probe.getHours()).padStart(2, '0')
      const mi = String(probe.getMinutes()).padStart(2, '0')
      return { valid: true, nextText: `${y}-${mo}-${d} ${h}:${mi}:00`, humanText }
    }
    probe.setMinutes(probe.getMinutes() + 1)
  }
  return { valid: true, nextText: '31 天内无触发', humanText }
}

function formatDateTime(iso?: string): string {
  if (!iso) return '—'
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return iso
  const mo = String(d.getMonth() + 1).padStart(2, '0')
  const da = String(d.getDate()).padStart(2, '0')
  const hh = String(d.getHours()).padStart(2, '0')
  const mm = String(d.getMinutes()).padStart(2, '0')
  const ss = String(d.getSeconds()).padStart(2, '0')
  return `${mo}-${da} ${hh}:${mm}:${ss}`
}

function formatDurationMs(startedAt?: string, finishedAt?: string): string {
  if (!startedAt || !finishedAt) return '—'
  const ms = new Date(finishedAt).getTime() - new Date(startedAt).getTime()
  if (!Number.isFinite(ms) || ms < 0) return '—'
  if (ms < 1000) return `${ms}ms`
  return `${(ms / 1000).toFixed(1)}s`
}

function reasonLabel(reason?: string): string {
  if (reason === 'manual') return '手动试跑'
  if (reason === 'webhook') return 'Webhook'
  return '定时'
}

function maskWebhookUrl(id: string): string {
  const short = id.length > 10 ? `${id.slice(0, 8)}…` : id
  return `POST /api/bots/webhooks/${short}`
}

function fullWebhookUrl(id: string): string {
  const origin = typeof window !== 'undefined' ? window.location.origin : ''
  return `${origin}/api/bots/webhooks/${encodeURIComponent(id)}`
}

export interface TriggerManagerPanelProps {
  experts: CreativeExpert[]
}

export default function TriggerManagerPanel({ experts }: TriggerManagerPanelProps) {
  const [triggers, setTriggers] = useState<BotTrigger[]>([])
  const [loading, setLoading] = useState(true)
  const [filterKind, setFilterKind] = useState<FilterKind>('all')
  const [error, setError] = useState('')
  const [copiedId, setCopiedId] = useState<string | null>(null)
  const [copiedSecret, setCopiedSecret] = useState(false)
  const [runningIds, setRunningIds] = useState<Record<string, boolean>>({})
  const [deleteConfirmId, setDeleteConfirmId] = useState<string | null>(null)

  // 新建 / 编辑弹窗
  const [editorOpen, setEditorOpen] = useState(false)
  const [editingId, setEditingId] = useState<string | null>(null)
  const [formKind, setFormKind] = useState<'cron' | 'webhook'>('cron')
  const [formName, setFormName] = useState('')
  const [formBotId, setFormBotId] = useState('')
  const [formSchedule, setFormSchedule] = useState('0 9 * * *')
  const [formPrompt, setFormPrompt] = useState('')
  const [formWebhookSecret, setFormWebhookSecret] = useState('')
  const [saving, setSaving] = useState(false)
  const [formError, setFormError] = useState('')

  // 运行日志抽屉
  const [logsTrigger, setLogsTrigger] = useState<BotTrigger | null>(null)
  const [runs, setRuns] = useState<BotTriggerRun[]>([])
  const [loadingRuns, setLoadingRuns] = useState(false)
  const [expandedRunIds, setExpandedRunIds] = useState<Record<number, boolean>>({})

  const loadTriggers = useCallback(async () => {
    setLoading(true)
    try {
      const list = await listBotTriggersApi()
      setTriggers(list)
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void loadTriggers()
  }, [loadTriggers])

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      if (editorOpen) {
        setEditorOpen(false)
        return
      }
      if (logsTrigger) {
        setLogsTrigger(null)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [editorOpen, logsTrigger])

  const filteredTriggers = useMemo(() => {
    if (filterKind === 'all') return triggers
    return triggers.filter((t) => t.kind === filterKind)
  }, [triggers, filterKind])

  const expertNameMap = useMemo(() => {
    const map = new Map<string, string>()
    for (const ex of experts) map.set(ex.id, ex.name)
    return map
  }, [experts])

  const cronPreview = useMemo(() => previewNextCron(formSchedule), [formSchedule])

  const openCreateModal = () => {
    setEditingId(null)
    setFormKind('cron')
    setFormName('')
    setFormBotId(experts[0]?.id || 'director')
    setFormSchedule('0 9 * * *')
    setFormPrompt('')
    setFormWebhookSecret('')
    setFormError('')
    setEditorOpen(true)
  }

  const openEditModal = (t: BotTrigger) => {
    setEditingId(t.id)
    setFormKind(t.kind === 'webhook' ? 'webhook' : 'cron')
    setFormName(t.name)
    setFormBotId(t.botId)
    setFormSchedule(t.schedule || '0 9 * * *')
    setFormPrompt(t.prompt)
    setFormWebhookSecret(t.webhookSecret || '')
    setFormError('')
    setEditorOpen(true)
  }

  const handleSave = async () => {
    const name = formName.trim()
    const prompt = formPrompt.trim()
    if (!name) {
      setFormError('请填写触发器名称')
      return
    }
    if (!prompt) {
      setFormError('请填写任务提示词（Prompt）')
      return
    }
    if (formKind === 'cron' && !cronPreview.valid) {
      setFormError(cronPreview.error || 'Cron 表达式不合法')
      return
    }

    setSaving(true)
    setFormError('')
    try {
      const id = editingId || `trg_${Date.now().toString(36)}`
      const list = await upsertBotTriggerApi({
        id,
        name,
        botId: formBotId || experts[0]?.id || 'director',
        kind: formKind,
        schedule: formKind === 'cron' ? formSchedule.trim() : '',
        prompt,
        enabled: true,
      })
      setTriggers(list)
      setEditorOpen(false)
    } catch (e: unknown) {
      setFormError(e instanceof Error ? e.message : String(e))
    } finally {
      setSaving(false)
    }
  }

  const handleToggle = async (t: BotTrigger) => {
    try {
      const updated = await toggleBotTriggerApi(t.id, !t.enabled)
      setTriggers((prev) => prev.map((x) => (x.id === updated.id ? updated : x)))
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : String(e))
    }
  }

  const handleDelete = async (id: string) => {
    try {
      const list = await deleteBotTriggerApi(id)
      setTriggers(list)
      setDeleteConfirmId(null)
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : String(e))
    }
  }

  const handleRunNow = async (t: BotTrigger) => {
    if (runningIds[t.id]) return
    setRunningIds((prev) => ({ ...prev, [t.id]: true }))
    setError('')
    try {
      const res = await runBotTriggerNowApi(t.id)
      if (res.trigger) {
        setTriggers((prev) => prev.map((x) => (x.id === res.trigger!.id ? res.trigger! : x)))
      } else {
        await loadTriggers()
      }
      if (logsTrigger && logsTrigger.id === t.id) {
        const nextRuns = await listBotTriggerRunsApi(t.id, 50)
        setRuns(nextRuns)
      }
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setRunningIds((prev) => {
        const next = { ...prev }
        delete next[t.id]
        return next
      })
    }
  }

  const openLogsDrawer = async (t: BotTrigger) => {
    setLogsTrigger(t)
    setLoadingRuns(true)
    setExpandedRunIds({})
    try {
      const list = await listBotTriggerRunsApi(t.id, 50)
      setRuns(list)
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setLoadingRuns(false)
    }
  }

  const handleCopyWebhook = async (id: string) => {
    try {
      await navigator.clipboard.writeText(fullWebhookUrl(id))
      setCopiedId(id)
      window.setTimeout(() => setCopiedId((cur) => (cur === id ? null : cur)), 1500)
    } catch {
      /* 忽略 */
    }
  }

  const handleCopySecret = async (secret: string) => {
    try {
      await navigator.clipboard.writeText(secret)
      setCopiedSecret(true)
      window.setTimeout(() => setCopiedSecret(false), 1500)
    } catch {
      /* 忽略 */
    }
  }

  return (
    <div className="bot-trigger-panel">
      {/* 顶部工具栏 */}
      <div className="bot-panel-toolbar">
        <div className="bot-panel-toolbar-left">
          <h2 className="bot-panel-title">自动化触发器</h2>
          <div className="bot-segmented" role="tablist" aria-label="触发器类型筛选">
            {(
              [
                { key: 'all', label: '全部' },
                { key: 'cron', label: 'Cron 定时' },
                { key: 'webhook', label: 'Webhook 事件' },
              ] as { key: FilterKind; label: string }[]
            ).map((tab) => (
              <button
                key={tab.key}
                type="button"
                role="tab"
                aria-selected={filterKind === tab.key}
                className={`bot-seg-btn ${filterKind === tab.key ? 'is-active' : ''}`}
                onClick={() => setFilterKind(tab.key)}
              >
                {tab.label}
              </button>
            ))}
          </div>
        </div>
        <button type="button" className="bot-btn-accent" onClick={openCreateModal}>
          <Plus size={15} />
          <span>新建触发器</span>
        </button>
      </div>

      {error && (
        <div className="bot-gc-banner is-error" role="alert">
          <span>{error}</span>
          <button type="button" onClick={() => setError('')} aria-label="关闭错误提示">
            <X size={14} />
          </button>
        </div>
      )}

      {/* 列表 */}
      <div className="bot-trigger-list">
        {loading && triggers.length === 0 ? (
          <div className="bot-gc-placeholder">正在加载触发器…</div>
        ) : filteredTriggers.length === 0 ? (
          <div className="bot-gc-placeholder">
            <p>暂无自动化触发器，点击右上角「+ 新建触发器」配置定时巡检或 Webhook 回调。</p>
          </div>
        ) : (
          filteredTriggers.map((t) => {
            const isRunning = Boolean(runningIds[t.id])
            const isWebhook = t.kind === 'webhook'
            const cronInfo = !isWebhook && t.schedule ? previewNextCron(t.schedule) : null
            return (
              <div key={t.id} className="bot-trigger-card">
                {/* 左侧：类型徽标 + 名称 + Bot */}
                <div className="bot-trigger-left">
                  <div className="bot-trigger-title-row">
                    <span className={`bot-kind-pill ${isWebhook ? 'is-webhook' : 'is-cron'}`}>
                      {isWebhook ? <Webhook size={11} /> : <Clock size={11} />}
                      <span>{isWebhook ? 'WEBHOOK' : 'CRON'}</span>
                    </span>
                    <span className="bot-trigger-name">{t.name}</span>
                  </div>
                  <div className="bot-trigger-bot">
                    绑定 Bot：{expertNameMap.get(t.botId) || t.botId}
                  </div>
                </div>

                {/* 中部：Cron 表达式或 Webhook URL */}
                <div className="bot-trigger-mid">
                  {isWebhook ? (
                    <div className="bot-webhook-row">
                      <code className="bot-mono bot-webhook-url">{maskWebhookUrl(t.id)}</code>
                      <button
                        type="button"
                        className={`bot-copy-url-btn ${copiedId === t.id ? 'is-copied' : ''}`}
                        onClick={() => void handleCopyWebhook(t.id)}
                      >
                        {copiedId === t.id ? <Check size={13} /> : <Copy size={13} />}
                        <span>{copiedId === t.id ? '✓ 已复制' : '一键复制 URL'}</span>
                      </button>
                    </div>
                  ) : (
                    <div className="bot-cron-info">
                      <code className="bot-mono bot-cron-expr">{t.schedule}</code>
                      <span className="bot-cron-human">{cronInfo?.humanText || ''}</span>
                      {t.nextRunAt && (
                        <span className="bot-cron-next bot-mono">
                          下次：{formatDateTime(t.nextRunAt)}
                        </span>
                      )}
                    </div>
                  )}
                </div>

                {/* 右侧：状态 + 开关 + 操作组 */}
                <div className="bot-trigger-right">
                  <div className="bot-trigger-status-wrap">
                    {t.lastStatus === 'done' ? (
                      <span className="bot-status-badge is-ok">
                        <CheckCircle2 size={12} />
                        <span>✓ 成功</span>
                      </span>
                    ) : t.lastStatus === 'failed' ? (
                      <span className="bot-status-badge is-danger">
                        <XCircle size={12} />
                        <span>✕ 失败</span>
                      </span>
                    ) : (
                      <span className="bot-status-badge is-muted">
                        <Circle size={11} />
                        <span>○ 未运行</span>
                      </span>
                    )}
                    <span className="bot-trigger-last-time bot-mono">
                      {formatDateTime(t.lastRunAt)}
                    </span>
                  </div>

                  <button
                    type="button"
                    role="switch"
                    aria-checked={t.enabled}
                    aria-label={t.enabled ? '禁用触发器' : '启用触发器'}
                    className={`bot-switch ${t.enabled ? 'is-on' : ''}`}
                    onClick={() => void handleToggle(t)}
                  >
                    <span className="bot-switch-thumb" />
                  </button>

                  <div className="bot-trigger-actions">
                    <button
                      type="button"
                      className="bot-btn-ghost-sm"
                      disabled={isRunning}
                      onClick={() => void handleRunNow(t)}
                    >
                      {isRunning ? <span className="bot-spinner" /> : <Play size={12} />}
                      <span>{isRunning ? '试跑中' : '立即试跑'}</span>
                    </button>
                    <button
                      type="button"
                      className="bot-btn-ghost-sm"
                      onClick={() => void openLogsDrawer(t)}
                    >
                      <FileText size={12} />
                      <span>日志</span>
                    </button>
                    <button
                      type="button"
                      className="bot-btn-ghost-sm"
                      onClick={() => openEditModal(t)}
                      aria-label="编辑"
                    >
                      <Edit3 size={12} />
                      <span>编辑</span>
                    </button>
                    {deleteConfirmId === t.id ? (
                      <span className="bot-inline-confirm">
                        <button
                          type="button"
                          className="bot-btn-danger-sm"
                          onClick={() => void handleDelete(t.id)}
                        >
                          确定删除
                        </button>
                        <button
                          type="button"
                          className="bot-btn-ghost-sm"
                          onClick={() => setDeleteConfirmId(null)}
                        >
                          取消
                        </button>
                      </span>
                    ) : (
                      <button
                        type="button"
                        className="bot-btn-ghost-sm is-danger-hover"
                        onClick={() => setDeleteConfirmId(t.id)}
                        aria-label="删除"
                      >
                        <Trash2 size={12} />
                        <span>删除</span>
                      </button>
                    )}
                  </div>
                </div>
              </div>
            )
          })
        )}
      </div>

      {/* 新建 / 编辑弹窗 */}
      {editorOpen && (
        <div className="bot-modal-backdrop" role="presentation" onClick={() => setEditorOpen(false)}>
          <div
            className="bot-modal"
            style={{ width: 520 }}
            role="dialog"
            aria-modal="true"
            aria-label={editingId ? '编辑触发器' : '新建触发器'}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="bot-modal-head">
              <h3>{editingId ? '编辑触发器' : '新建触发器'}</h3>
              <button type="button" className="bot-icon-btn" onClick={() => setEditorOpen(false)} aria-label="关闭">
                <X size={16} />
              </button>
            </div>
            <div className="bot-modal-body">
              <div className="bot-field">
                <span>触发类型</span>
                <div className="bot-segmented" role="tablist">
                  <button
                    type="button"
                    role="tab"
                    aria-selected={formKind === 'cron'}
                    className={`bot-seg-btn ${formKind === 'cron' ? 'is-active' : ''}`}
                    onClick={() => setFormKind('cron')}
                  >
                    定时（Cron）
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={formKind === 'webhook'}
                    className={`bot-seg-btn ${formKind === 'webhook' ? 'is-active' : ''}`}
                    onClick={() => setFormKind('webhook')}
                  >
                    事件（Webhook）
                  </button>
                </div>
              </div>

              <label className="bot-field">
                <span>触发器名称 *</span>
                <input
                  type="text"
                  value={formName}
                  onChange={(e) => setFormName(e.target.value)}
                  placeholder="例如：每日晨间进度巡检"
                />
              </label>

              <label className="bot-field">
                <span>绑定 Bot</span>
                <select value={formBotId} onChange={(e) => setFormBotId(e.target.value)}>
                  {experts.map((ex) => (
                    <option key={ex.id} value={ex.id}>
                      {ex.name} ({ex.id})
                    </option>
                  ))}
                </select>
              </label>

              {formKind === 'cron' ? (
                <div className="bot-field">
                  <span>Cron 定时表达式</span>
                  <div className="bot-preset-pills">
                    {CRON_PRESETS.map((p) => (
                      <button
                        key={p.id}
                        type="button"
                        className={`bot-preset-pill ${formSchedule.trim() === p.expr ? 'is-active' : ''}`}
                        onClick={() => setFormSchedule(p.expr)}
                      >
                        {p.label}
                      </button>
                    ))}
                  </div>
                  <input
                    type="text"
                    className={`bot-mono ${!cronPreview.valid ? 'is-invalid' : ''}`}
                    value={formSchedule}
                    onChange={(e) => setFormSchedule(e.target.value)}
                    placeholder="0 9 * * *"
                  />
                  {cronPreview.valid ? (
                    <div className="bot-field-hint bot-mono">
                      下次预计执行：{cronPreview.nextText}
                    </div>
                  ) : (
                    <div className="bot-form-error">{cronPreview.error}</div>
                  )}
                </div>
              ) : (
                <div className="bot-webhook-spec-box">
                  <div className="bot-webhook-spec-title">Webhook 回调与 HMAC-SHA256 签名说明</div>
                  {editingId ? (
                    <>
                      <div className="bot-webhook-row">
                        <code className="bot-mono bot-webhook-url">{fullWebhookUrl(editingId)}</code>
                        <button
                          type="button"
                          className={`bot-copy-url-btn ${copiedId === editingId ? 'is-copied' : ''}`}
                          onClick={() => void handleCopyWebhook(editingId)}
                        >
                          {copiedId === editingId ? <Check size={13} /> : <Copy size={13} />}
                          <span>{copiedId === editingId ? '✓ 已复制' : '一键复制 URL'}</span>
                        </button>
                      </div>
                      {formWebhookSecret && (
                        <div className="bot-webhook-row">
                          <span className="bot-muted-sm">Secret：</span>
                          <code className="bot-mono">{formWebhookSecret}</code>
                          <button
                            type="button"
                            className="bot-copy-url-btn"
                            onClick={() => void handleCopySecret(formWebhookSecret)}
                          >
                            {copiedSecret ? <Check size={13} /> : <Copy size={13} />}
                            <span>{copiedSecret ? '已复制' : '复制'}</span>
                          </button>
                        </div>
                      )}
                    </>
                  ) : (
                    <div className="bot-muted-sm">
                      保存后将自动生成专属 Webhook URL 与 HMAC-SHA256 Secret。
                    </div>
                  )}
                  <div className="bot-muted-sm">
                    请求头需携带 <code className="bot-mono">X-DSH-Signature-256: sha256=&lt;hex&gt;</code>（使用 Secret 对原始请求体做 HMAC-SHA256 签名）。
                  </div>
                </div>
              )}

              <label className="bot-field">
                <span>任务提示词（Prompt）*</span>
                <textarea
                  rows={4}
                  value={formPrompt}
                  onChange={(e) => setFormPrompt(e.target.value)}
                  placeholder="描述触发后 Bot 需要执行的任务与输出要求…"
                />
              </label>

              <div className="bot-field-hint">
                结果去向：执行完成后默认回传至对应 Bot 对话或关联 Item 追踪。
              </div>

              {formError && <div className="bot-form-error">{formError}</div>}
            </div>
            <div className="bot-modal-foot">
              <button type="button" className="bot-btn-ghost" onClick={() => setEditorOpen(false)}>
                取消
              </button>
              <button
                type="button"
                className="bot-btn-accent"
                disabled={saving}
                onClick={() => void handleSave()}
              >
                {saving ? '保存中…' : '保存触发器'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 右侧运行日志抽屉 460px */}
      {logsTrigger && (
        <div className="bot-drawer-backdrop" role="presentation" onClick={() => setLogsTrigger(null)}>
          <aside
            className="bot-drawer"
            style={{ width: 460 }}
            role="dialog"
            aria-modal="true"
            aria-label={`运行日志：${logsTrigger.name}`}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="bot-modal-head">
              <div>
                <h3>运行日志 · {logsTrigger.name}</h3>
                <div className="bot-muted-sm bot-mono">{logsTrigger.id}</div>
              </div>
              <button type="button" className="bot-icon-btn" onClick={() => setLogsTrigger(null)} aria-label="关闭日志抽屉">
                <X size={16} />
              </button>
            </div>
            <div className="bot-drawer-body">
              {loadingRuns ? (
                <div className="bot-gc-placeholder">正在加载运行记录…</div>
              ) : runs.length === 0 ? (
                <div className="bot-gc-placeholder">暂无历史运行记录，可点击「立即试跑」验证。</div>
              ) : (
                runs.map((r) => {
                  const ok = r.status === 'done'
                  const expanded = Boolean(expandedRunIds[r.id])
                  return (
                    <div key={r.id} className="bot-run-item">
                      <div className="bot-run-head">
                        <span className={`bot-status-badge ${ok ? 'is-ok' : 'is-danger'}`}>
                          {ok ? <CheckCircle2 size={12} /> : <XCircle size={12} />}
                          <span>{ok ? '成功' : '失败'}</span>
                        </span>
                        <span className="bot-run-reason">{reasonLabel(r.reason)}</span>
                        <span className="bot-run-time bot-mono">
                          {formatDateTime(r.startedAt)} · {formatDurationMs(r.startedAt, r.finishedAt)}
                        </span>
                      </div>
                      <button
                        type="button"
                        className={`bot-run-summary ${expanded ? 'is-expanded' : ''}`}
                        onClick={() =>
                          setExpandedRunIds((prev) => ({ ...prev, [r.id]: !prev[r.id] }))
                        }
                        title={expanded ? '点击收起' : '点击展开完整输出'}
                      >
                        {r.summary || '（无输出摘要）'}
                      </button>
                    </div>
                  )
                })
              )}
            </div>
          </aside>
        </div>
      )}
    </div>
  )
}
