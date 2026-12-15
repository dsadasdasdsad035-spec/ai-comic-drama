import { useEffect, useMemo, useRef, useState } from 'react'
import GenErrorNote from './GenErrorNote'
import { KIND_LABEL, clearFinished, totalCost, useTasks } from './tasks'
import {
  createBotItemApi,
  formatRelativeTime,
  isConflictError,
  patchBotItemApi,
  refreshBotTaskData,
  useBotTaskStore,
} from './bots/botTaskApi'
import type { BotItem, BotItemStatus } from './bots/botTaskTypes'
import ItemDetailDrawer, { ITEM_STATUS_META } from './bots/ItemDetailDrawer'
import NeedsYouCard from './bots/NeedsYouCard'

type TabKey = 'needs_you' | 'all' | 'in_progress' | 'waiting' | 'done' | 'cancelled'

const TABS: { key: TabKey; label: string }[] = [
  { key: 'needs_you', label: '待我决策' },
  { key: 'all', label: '全部' },
  { key: 'in_progress', label: '进行中' },
  { key: 'waiting', label: '等待外部' },
  { key: 'done', label: '已完成' },
  { key: 'cancelled', label: '已取消' },
]

/** 顶栏任务中心：全局 Needs You 角标 + Items/DAG 交付物看板 + 本地生成队列 */
export default function TaskCenter() {
  const localTasks = useTasks()
  const botStore = useBotTaskStore()

  const [open, setOpen] = useState(false)
  const [activeTab, setActiveTab] = useState<TabKey>('all')
  const [tabInitialized, setTabInitialized] = useState(false)
  const [selectedItemId, setSelectedItemId] = useState<number | null>(null)
  const [dismissedTaskIds, setDismissedTaskIds] = useState<Record<string, boolean>>({})
  const [cancelConfirmItemId, setCancelConfirmItemId] = useState<number | null>(null)
  const [mutatingItemId, setMutatingItemId] = useState<number | null>(null)
  const [actionError, setActionError] = useState('')
  const [localQueueOpen, setLocalQueueOpen] = useState(false)

  // 新建 Item 轻量表单
  const [createOpen, setCreateOpen] = useState(false)
  const [newTitle, setNewTitle] = useState('')
  const [newOwnerBot, setNewOwnerBot] = useState('director')
  const [newDoneMeans, setNewDoneMeans] = useState('')
  const [creating, setCreating] = useState(false)
  const [createErr, setCreateErr] = useState('')

  const boxRef = useRef<HTMLDivElement | null>(null)

  const pendingDelegations = useMemo(
    () =>
      botStore.delegations.filter(
        (d) => d.status === 'pending' && !dismissedTaskIds[d.taskId],
      ),
    [botStore.delegations, dismissedTaskIds],
  )

  const needsYouItems = useMemo(
    () => botStore.items.filter((it) => it.status === 'needs_you'),
    [botStore.items],
  )

  const needsYouCount = Math.max(pendingDelegations.length, needsYouItems.length)

  const botRunningCount = useMemo(
    () =>
      botStore.jobs.filter((j) => j.status === 'running' || j.status === 'queued').length +
      botStore.items.filter((it) => it.status === 'in_progress').length,
    [botStore.jobs, botStore.items],
  )
  const botFailedCount = useMemo(
    () => botStore.jobs.filter((j) => j.status === 'failed').length,
    [botStore.jobs],
  )

  const localRunning = localTasks.filter((t) => t.state === 'running').length
  const localFailed = localTasks.filter((t) => t.state === 'error').length
  const totalRunning = localRunning + (botRunningCount > 0 ? botStore.items.filter((i) => i.status === 'in_progress').length || 1 : 0)
  const totalFailed = localFailed + botFailedCount
  const cost = totalCost(localTasks)

  // 有未处理决策时首次打开默认选中“待我决策”
  useEffect(() => {
    if (open && !tabInitialized) {
      setActiveTab(needsYouCount > 0 ? 'needs_you' : 'all')
      setTabInitialized(true)
    }
  }, [open, tabInitialized, needsYouCount])

  useEffect(() => {
    if (!open) return
    const onDoc = (e: MouseEvent) => {
      if (selectedItemId != null) return
      if (boxRef.current && !boxRef.current.contains(e.target as Node)) setOpen(false)
    }
    document.addEventListener('mousedown', onDoc)
    return () => document.removeEventListener('mousedown', onDoc)
  }, [open, selectedItemId])

  const countsByTab = useMemo(() => {
    const counts: Record<TabKey, number> = {
      needs_you: needsYouCount,
      all: botStore.items.length,
      in_progress: 0,
      waiting: 0,
      done: 0,
      cancelled: 0,
    }
    for (const it of botStore.items) {
      if (it.status === 'in_progress') counts.in_progress += 1
      else if (it.status === 'waiting') counts.waiting += 1
      else if (it.status === 'done') counts.done += 1
      else if (it.status === 'cancelled') counts.cancelled += 1
    }
    return counts
  }, [botStore.items, needsYouCount])

  const filteredItems = useMemo(() => {
    if (activeTab === 'all') return botStore.items
    return botStore.items.filter((it) => it.status === activeTab)
  }, [botStore.items, activeTab])

  const itemTitleMap = useMemo(() => {
    const m = new Map<number, string>()
    for (const it of botStore.items) m.set(it.id, it.title)
    return m
  }, [botStore.items])

  const jobsByItemId = useMemo(() => {
    const m = new Map<number, { total: number; done: number }>()
    for (const j of botStore.jobs) {
      if (j.itemId == null) continue
      const cur = m.get(j.itemId) || { total: 0, done: 0 }
      cur.total += 1
      if (j.status === 'done' || j.status === 'completed') cur.done += 1
      m.set(j.itemId, cur)
    }
    return m
  }, [botStore.jobs])

  const handleCreateItem = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!newTitle.trim() || creating) return
    setCreating(true)
    setCreateErr('')
    try {
      await createBotItemApi({
        title: newTitle.trim(),
        ownerBotId: newOwnerBot.trim() || 'director',
        doneMeans: newDoneMeans.trim(),
      })
      setNewTitle('')
      setNewDoneMeans('')
      setCreateOpen(false)
      await refreshBotTaskData()
    } catch (err) {
      setCreateErr(err instanceof Error ? err.message : String(err))
    } finally {
      setCreating(false)
    }
  }

  const handleQuickStatus = async (item: BotItem, nextStatus: BotItemStatus) => {
    if (mutatingItemId === item.id) return
    setMutatingItemId(item.id)
    setActionError('')
    try {
      await patchBotItemApi(item.id, { status: nextStatus, expectedVersion: item.version })
      setCancelConfirmItemId(null)
      await refreshBotTaskData()
    } catch (err) {
      if (isConflictError(err)) {
        setCancelConfirmItemId(null)
        setActionError(`「${item.title}」已被他人或 Bot 更新（版本冲突），已自动刷新最新状态`)
        await refreshBotTaskData()
      } else {
        setActionError(err instanceof Error ? err.message : String(err))
      }
    } finally {
      setMutatingItemId(null)
    }
  }

  const sseLabel =
    botStore.sseState === 'connected'
      ? '实时连接正常'
      : botStore.sseState === 'reconnecting'
        ? '实时连接重连中…'
        : '实时连接已断开'

  const btnToneClass =
    needsYouCount > 0
      ? 'needs-you'
      : totalFailed > 0
        ? 'bad'
        : totalRunning > 0
          ? 'run'
          : ''

  return (
    <>
      <div className="tc" ref={boxRef}>
        <button
          type="button"
          className={`tc-btn ${btnToneClass}`}
          onClick={() => setOpen((v) => !v)}
          aria-expanded={open}
          aria-label={`任务中心，有 ${needsYouCount} 项待你决策，${totalRunning} 项运行中`}
          title="任务中心"
        >
          {needsYouCount > 0 && (
            <span className="tc-pill warn">
              <span className="tc-warn-dot" aria-hidden="true" />
              <span className="tc-num">{needsYouCount}</span> 待决策
            </span>
          )}
          {totalFailed > 0 && (
            <span className="tc-pill bad">
              <span className="tc-num">{totalFailed}</span> 失败
            </span>
          )}
          {totalRunning > 0 && (
            <span className="tc-pill run">
              <span className="tc-num">{totalRunning}</span> 运行中
            </span>
          )}
          {needsYouCount === 0 && totalFailed === 0 && totalRunning === 0 && (
            <span className="tc-pill">任务中心</span>
          )}
          {cost > 0 && <span className="tc-cost">¥{cost.toFixed(2)}</span>}
        </button>

        {open && (
          <div className="tc-panel tc-panel-v2" role="region" aria-label="任务中心面板">
            {/* 顶部栏 */}
            <div className="tc-v2-head">
              <div className="tc-v2-head-left">
                <span className="tc-v2-title">任务中心</span>
                <span
                  className={`tc-sse-dot is-${botStore.sseState}`}
                  title={sseLabel}
                  aria-label={sseLabel}
                />
              </div>
              <div className="tc-v2-head-right">
                <button
                  type="button"
                  className="btn-mini"
                  onClick={() => setCreateOpen((v) => !v)}
                >
                  + 新建 Item
                </button>
                <button
                  type="button"
                  className="btn-mini"
                  onClick={() => setOpen(false)}
                >
                  收起
                </button>
              </div>
            </div>

            {/* 轻量新建 Item 表单 */}
            {createOpen && (
              <form className="tc-create-form" onSubmit={(e) => void handleCreateItem(e)}>
                <input
                  type="text"
                  className="tc-create-input"
                  placeholder="交付物标题（必填）…"
                  value={newTitle}
                  onChange={(e) => setNewTitle(e.target.value)}
                  required
                />
                <div className="tc-create-row">
                  <input
                    type="text"
                    className="tc-create-input"
                    placeholder="负责 Bot ID（如 director）"
                    value={newOwnerBot}
                    onChange={(e) => setNewOwnerBot(e.target.value)}
                  />
                  <input
                    type="text"
                    className="tc-create-input"
                    placeholder="完成标准 Done means（可选）"
                    value={newDoneMeans}
                    onChange={(e) => setNewDoneMeans(e.target.value)}
                  />
                </div>
                {createErr && <div className="tc-create-err">{createErr}</div>}
                <div className="tc-create-actions">
                  <button
                    type="button"
                    className="btn-mini"
                    onClick={() => setCreateOpen(false)}
                  >
                    取消
                  </button>
                  <button
                    type="submit"
                    className="ny-submit-btn"
                    disabled={creating || !newTitle.trim()}
                  >
                    {creating ? '创建中…' : '创建 Item'}
                  </button>
                </div>
              </form>
            )}

            {/* 6 态筛选栏 */}
            <div className="tc-tabs" role="tablist" aria-label="任务状态筛选">
              {TABS.map((tab) => {
                const active = activeTab === tab.key
                const count = countsByTab[tab.key]
                return (
                  <button
                    key={tab.key}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    className={`tc-tab ${active ? 'is-active' : ''} ${tab.key === 'needs_you' ? 'is-warn' : ''}`}
                    onClick={() => setActiveTab(tab.key)}
                  >
                    <span>{tab.label}</span>
                    {count > 0 && <span className="tc-tab-count">{count}</span>}
                  </button>
                )
              })}
            </div>

            {/* 主体列表区 */}
            <div className="tc-v2-body">
              {actionError && (
                <div className="ny-banner danger" role="alert">
                  <span aria-hidden="true">✕</span>
                  <span style={{ flex: 1 }}>{actionError}</span>
                  <button
                    type="button"
                    className="ny-text-btn"
                    onClick={() => setActionError('')}
                    aria-label="关闭提示"
                  >
                    知道了
                  </button>
                </div>
              )}
              {activeTab === 'needs_you' && pendingDelegations.length > 0 && (
                <div className="tc-ny-list">
                  {pendingDelegations.map((d) => (
                    <NeedsYouCard
                      key={d.taskId}
                      delegation={d}
                      itemTitle={d.itemId != null ? itemTitleMap.get(d.itemId) : undefined}
                      autoDismissOnSubmit
                      onOpenItem={(id) => setSelectedItemId(id)}
                      onSubmitted={() => void refreshBotTaskData()}
                      onDismissed={(taskId) =>
                        setDismissedTaskIds((prev) => ({ ...prev, [taskId]: true }))
                      }
                      onConflictRefresh={() => void refreshBotTaskData()}
                    />
                  ))}
                </div>
              )}

              {filteredItems.length > 0 ? (
                <div className="tc-items-list">
                  {filteredItems.map((it) => {
                    const meta = ITEM_STATUS_META[it.status] || ITEM_STATUS_META.in_progress
                    const progress = jobsByItemId.get(it.id)
                    const pct =
                      progress && progress.total > 0
                        ? Math.round((progress.done / progress.total) * 100)
                        : 0
                    const itemPendingCount = pendingDelegations.filter((d) => d.itemId === it.id).length

                    return (
                      <div
                        key={it.id}
                        className={`item-row-card ${it.status === 'needs_you' ? 'is-needs-you' : ''} ${it.status === 'cancelled' ? 'is-cancelled' : ''}`}
                        onClick={() => setSelectedItemId(it.id)}
                        role="button"
                        tabIndex={0}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault()
                            setSelectedItemId(it.id)
                          }
                        }}
                      >
                        {/* 第一行：状态徽章 + 标题 + 更新时间 */}
                        <div className="irc-row-1">
                          <span className={`it-badge tone-${meta.tone}`}>
                            <span
                              className={`it-badge-ico ${it.status === 'in_progress' ? 'is-spin' : ''}`}
                              aria-hidden="true"
                            >
                              {meta.icon}
                            </span>
                            <span>{meta.label}</span>
                          </span>
                          <span className="irc-title" title={it.title}>
                            {it.title}
                          </span>
                          <span className="irc-time" title={it.updatedAt}>
                            {formatRelativeTime(it.updatedAt)}
                          </span>
                        </div>

                        {/* 第二行：负责 Bot + 进度摘要 */}
                        <div className="irc-row-2">
                          <span className="irc-bot">{it.ownerBotId || 'Bot'}</span>
                          {it.status === 'needs_you' ? (
                            <span className="irc-warn-hint">
                              等待你的回复（{Math.max(1, itemPendingCount)} 项决策）
                            </span>
                          ) : it.status === 'in_progress' && progress && progress.total > 0 ? (
                            <span className="irc-dag-prog">
                              <span className="irc-prog-track" aria-hidden="true">
                                <span className="irc-prog-fill" style={{ width: `${pct}%` }} />
                              </span>
                              <span className="irc-dag-num">
                                DAG {progress.done}/{progress.total}
                              </span>
                            </span>
                          ) : it.status === 'waiting' ? (
                            <span className="irc-wait-note">
                              {it.waitingNote || '等待定时触发 / Webhook'}
                            </span>
                          ) : null}
                        </div>

                        {/* 第三行：轻操作 */}
                        <div
                          className="irc-row-3"
                          onClick={(e) => e.stopPropagation()}
                        >
                          <button
                            type="button"
                            className="irc-act-btn"
                            onClick={() => setSelectedItemId(it.id)}
                          >
                            查看详情
                          </button>
                          {it.status !== 'done' && it.status !== 'cancelled' && (
                            <>
                              <button
                                type="button"
                                className="irc-act-btn"
                                disabled={mutatingItemId === it.id}
                                onClick={() => void handleQuickStatus(it, 'done')}
                              >
                                {mutatingItemId === it.id ? '处理中…' : '标记完成'}
                              </button>
                              {cancelConfirmItemId === it.id ? (
                                <span className="irc-cancel-inline">
                                  <button
                                    type="button"
                                    className="irc-act-btn is-danger"
                                    disabled={mutatingItemId === it.id}
                                    onClick={() => void handleQuickStatus(it, 'cancelled')}
                                  >
                                    {mutatingItemId === it.id ? '处理中…' : '确认取消'}
                                  </button>
                                  <button
                                    type="button"
                                    className="irc-act-btn"
                                    onClick={() => setCancelConfirmItemId(null)}
                                  >
                                    放弃
                                  </button>
                                </span>
                              ) : (
                                <button
                                  type="button"
                                  className="irc-act-btn"
                                  onClick={() => setCancelConfirmItemId(it.id)}
                                >
                                  取消
                                </button>
                              )}
                            </>
                          )}
                        </div>
                      </div>
                    )
                  })}
                </div>
              ) : (
                !(activeTab === 'needs_you' && pendingDelegations.length > 0) && (
                  <div className="tc-empty">
                    <span className="tc-empty-ico" aria-hidden="true">
                      ○
                    </span>
                    <span>
                      {activeTab === 'needs_you'
                        ? '当前没有待你决策的事项'
                        : '当前筛选下暂无任务项'}
                    </span>
                  </div>
                )
              )}

              {/* 原有本地生成队列（折叠辅助区，不破坏既有体验） */}
              {localTasks.length > 0 && (
                <div className="tc-local-wrap">
                  <button
                    type="button"
                    className="tc-local-toggle"
                    onClick={() => setLocalQueueOpen((v) => !v)}
                    aria-expanded={localQueueOpen}
                  >
                    <span>
                      本地生成队列（<span className="tc-num">{localTasks.length}</span>）
                    </span>
                    <span aria-hidden="true">{localQueueOpen ? '▴' : '▾'}</span>
                  </button>
                  {localQueueOpen && (
                    <div className="tc-local-body">
                      <div className="tc-head">
                        <span>{localTasks.length} 条</span>
                        <div className="spacer" />
                        {localRunning > 0 && localTasks.some((t) => t.state === 'running' && t.cancel) && (
                          <button
                            type="button"
                            className="btn-mini"
                            onClick={() =>
                              localTasks
                                .filter((t) => t.state === 'running' && t.cancel)
                                .forEach((t) => t.cancel?.())
                            }
                          >
                            取消全部
                          </button>
                        )}
                        <button type="button" className="btn-mini" onClick={clearFinished}>
                          清完成
                        </button>
                      </div>
                      <div className="tc-list">
                        {localTasks.map((t) => {
                          const dur = t.endedAt ? ((t.endedAt - t.startedAt) / 1000).toFixed(0) : null
                          return (
                            <div key={t.id} className={`tc-row ${t.state}`}>
                              <span className="tc-kind">{KIND_LABEL[t.kind]}</span>
                              <span className="tc-label" title={t.label}>
                                {t.label}
                              </span>
                              <span className="tc-meta">
                                {t.state === 'running' ? '…' : dur ? `${dur}s` : ''}
                              </span>
                              {t.state === 'running' && t.cancel && (
                                <button type="button" className="btn-mini" onClick={() => t.cancel?.()}>
                                  取消
                                </button>
                              )}
                              {t.state === 'error' && t.retry && (
                                <button type="button" className="btn-mini" onClick={() => t.retry?.()}>
                                  重试
                                </button>
                              )}
                              {t.state === 'cancelled' && <span className="tc-meta">已取消</span>}
                              {t.state === 'error' && t.error ? (
                                <div className="tc-err-wrap">
                                  <GenErrorNote message={t.error} summary="查看错误" />
                                </div>
                              ) : null}
                            </div>
                          )
                        })}
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>
        )}
      </div>

      {/* 右侧 540px Item 详情抽屉 */}
      <ItemDetailDrawer
        itemId={selectedItemId}
        streamingByJobId={botStore.streamingByJobId}
        onClose={() => setSelectedItemId(null)}
      />
    </>
  )
}
