import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Edit3, Plus, Search, Trash2, X } from 'lucide-react'
import type { CreativeExpert } from '../creative/expertTypes'
import {
  appendBotMemoryApi,
  clearBotMemoryApi,
  forgetBotMemoryApi,
  getBotMemoryOverviewApi,
  readBotJournalApi,
  readBotMemoryTopicApi,
  searchBotMemoryApi,
  writeBotMemoryApi,
  writeBotMemoryTopicApi,
} from './botP1Api'
import type { BotMemoryOverview, BotMemorySearchHit } from './botP1Types'
import { ensureBotTaskStreamStarted, subscribeBotEventFrames } from './botTaskApi'

type LayerTab = 'core' | 'topic' | 'journal'

interface ParsedEntry {
  key: string
  layer: LayerTab
  sourceLabel: string
  topic: string
  date: string
  rawLine: string
  body: string
  lineIndex: number
}

function parseMarkdownLines(text: string, layer: LayerTab, sourceLabel: string, topic: string): ParsedEntry[] {
  if (!text) return []
  const lines = text.split('\n')
  const out: ParsedEntry[] = []
  for (let i = 0; i < lines.length; i += 1) {
    const raw = lines[i].trim()
    if (!raw) continue
    const m = raw.match(/^-?\s*\[(\d{4}-\d{2}-\d{2}(?:\s+\d{2}:\d{2})?)\]\s*(?:\(([^)]+)\)\s*)?(.*)$/)
    const date = m ? m[1] : ''
    const body = m ? m[3] : raw.replace(/^[-*]\s+/, '')
    out.push({
      key: `${layer}:${topic}:${i}:${raw.slice(0, 24)}`,
      layer,
      sourceLabel,
      topic,
      date,
      rawLine: raw,
      body: body || raw,
      lineIndex: i,
    })
  }
  return out
}

function highlightMatches(text: string, query: string) {
  const q = query.trim()
  if (!q) return text
  const escaped = q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const re = new RegExp(`(${escaped})`, 'gi')
  const parts = text.split(re)
  return parts.map((p, idx) =>
    p.toLowerCase() === q.toLowerCase() ? (
      <mark key={idx} className="bot-mem-mark">
        {p}
      </mark>
    ) : (
      <span key={idx}>{p}</span>
    ),
  )
}

function formatKb(bytes: number): string {
  return `${(bytes / 1024).toFixed(1)}KB`
}

export interface MemoryManagerPanelProps {
  experts: CreativeExpert[]
  /** 外部跳转传入的初始选中 Bot ID */
  initialBotId?: string
}

export default function MemoryManagerPanel({ experts, initialBotId }: MemoryManagerPanelProps) {
  const [botId, setBotId] = useState<string>(() => initialBotId || experts[0]?.id || 'director')
  const [overview, setOverview] = useState<BotMemoryOverview | null>(null)
  const [activeTab, setActiveTab] = useState<LayerTab>('core')
  const [selectedTopic, setSelectedTopic] = useState('')
  const [topicContent, setTopicContent] = useState('')
  const [selectedMonth, setSelectedMonth] = useState('')
  const [journalContent, setJournalContent] = useState('')
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [toast, setToast] = useState('')

  // 关键词检索
  const [searchQuery, setSearchQuery] = useState('')
  const [searchHits, setSearchHits] = useState<BotMemorySearchHit[] | null>(null)
  const [searching, setSearching] = useState(false)

  // 单条原地二次确认遗忘
  const [confirmForgetKey, setConfirmForgetKey] = useState<string | null>(null)

  // 新增 / 编辑弹窗
  const [editorMode, setEditorMode] = useState<'create' | 'edit' | null>(null)
  const [editorTargetLayer, setEditorTargetLayer] = useState<'core' | 'topic'>('core')
  const [editorTopicName, setEditorTopicName] = useState('')
  const [editorContent, setEditorContent] = useState('')
  const [editingEntry, setEditingEntry] = useState<ParsedEntry | null>(null)
  const [editorSaving, setEditorSaving] = useState(false)
  const [editorError, setEditorError] = useState('')

  // 清空全部高危确认弹窗
  const [clearModalOpen, setClearModalOpen] = useState(false)
  const [clearing, setClearing] = useState(false)

  const currentBotName = useMemo(
    () => experts.find((e) => e.id === botId)?.name || botId,
    [experts, botId],
  )

  const showToast = (msg: string) => {
    setToast(msg)
    window.setTimeout(() => setToast(''), 3000)
  }

  const botIdRef = useRef(botId)
  const selectedTopicRef = useRef(selectedTopic)
  const selectedMonthRef = useRef(selectedMonth)
  const searchQueryRef = useRef(searchQuery)
  const silentRefreshSeqRef = useRef(0)

  useEffect(() => {
    botIdRef.current = botId
  }, [botId])

  useEffect(() => {
    selectedTopicRef.current = selectedTopic
  }, [selectedTopic])

  useEffect(() => {
    selectedMonthRef.current = selectedMonth
  }, [selectedMonth])

  useEffect(() => {
    searchQueryRef.current = searchQuery
  }, [searchQuery])

  const [expandedKey, setExpandedKey] = useState<string | null>(null)

  const loadOverview = useCallback(async (targetBotId: string, options?: { silent?: boolean }) => {
    if (!targetBotId) return
    const silent = Boolean(options?.silent)
    if (!silent) {
      setLoading(true)
      setError('')
    }
    try {
      const ov = await getBotMemoryOverviewApi(targetBotId)
      if (botIdRef.current !== targetBotId) return
      setOverview(ov)
      setSelectedTopic((prev) => (prev && ov.topics.includes(prev) ? prev : ov.topics[0] || ''))
      setSelectedMonth((prev) => (prev && ov.journals.includes(prev) ? prev : ov.journals[0] || ''))
    } catch (e: unknown) {
      if (!silent) {
        setError(e instanceof Error ? e.message : String(e))
      }
    } finally {
      if (!silent) {
        setLoading(false)
      }
    }
  }, [])

  const silentRefreshMemory = useCallback(async (targetBotId: string) => {
    if (!targetBotId) return
    const seq = ++silentRefreshSeqRef.current
    try {
      const ov = await getBotMemoryOverviewApi(targetBotId)
      if (silentRefreshSeqRef.current !== seq || botIdRef.current !== targetBotId) return
      setOverview(ov)
      const prevTopic = selectedTopicRef.current
      const nextTopic = prevTopic && ov.topics.includes(prevTopic) ? prevTopic : ov.topics[0] || ''
      const prevMonth = selectedMonthRef.current
      const nextMonth = prevMonth && ov.journals.includes(prevMonth) ? prevMonth : ov.journals[0] || ''
      setSelectedTopic(nextTopic)
      setSelectedMonth(nextMonth)

      const q = searchQueryRef.current.trim()
      const [topicRes, journalRes, searchRes] = await Promise.allSettled([
        nextTopic ? readBotMemoryTopicApi(targetBotId, nextTopic) : Promise.resolve(''),
        nextMonth ? readBotJournalApi(targetBotId, nextMonth) : Promise.resolve(''),
        q ? searchBotMemoryApi(targetBotId, q) : Promise.resolve(null),
      ])
      if (silentRefreshSeqRef.current !== seq || botIdRef.current !== targetBotId) return
      if (topicRes.status === 'fulfilled') {
        setTopicContent(topicRes.value)
      }
      if (journalRes.status === 'fulfilled') {
        setJournalContent(journalRes.value)
      }
      if (searchRes.status === 'fulfilled' && searchRes.value !== null && searchQueryRef.current.trim() === q) {
        setSearchHits(searchRes.value)
      }
    } catch {
      // 静默刷新失败时不打断当前视图
    }
  }, [])

  // 订阅 SSE memory.updated 事件，防抖后自动无感刷新当前 Bot 三层记忆与 8KB 容量条
  useEffect(() => {
    ensureBotTaskStreamStarted()
    let debounceTimer: number | null = null

    const unsubscribe = subscribeBotEventFrames((frame) => {
      const frameRec = frame as unknown as Record<string, unknown>
      const eventType = String(frame.eventType || frameRec.type || '')
      if (eventType !== 'memory.updated') return

      const payload = (
        frame.payload && typeof frame.payload === 'object'
          ? frame.payload
          : frameRec.data && typeof frameRec.data === 'object'
            ? frameRec.data
            : {}
      ) as Record<string, unknown>

      const evBotId =
        typeof payload.botId === 'string'
          ? payload.botId.trim()
          : typeof frameRec.botId === 'string'
            ? frameRec.botId.trim()
            : ''

      const currentBotId = botIdRef.current
      if (evBotId && evBotId !== currentBotId) return

      if (debounceTimer !== null) {
        window.clearTimeout(debounceTimer)
      }
      debounceTimer = window.setTimeout(() => {
        debounceTimer = null
        void silentRefreshMemory(botIdRef.current)
      }, 300)
    })

    return () => {
      if (debounceTimer !== null) {
        window.clearTimeout(debounceTimer)
        debounceTimer = null
      }
      unsubscribe()
    }
  }, [silentRefreshMemory])

  useEffect(() => {
    if (initialBotId && initialBotId !== botId) {
      setBotId(initialBotId)
      setSearchQuery('')
      setSearchHits(null)
    }
  }, [initialBotId])

  useEffect(() => {
    void loadOverview(botId)
  }, [botId, loadOverview])

  useEffect(() => {
    if (!botId || !selectedTopic) {
      setTopicContent('')
      return
    }
    void readBotMemoryTopicApi(botId, selectedTopic)
      .then(setTopicContent)
      .catch((e: unknown) => setError(e instanceof Error ? e.message : String(e)))
  }, [botId, selectedTopic])

  useEffect(() => {
    if (!botId || !selectedMonth) {
      setJournalContent('')
      return
    }
    void readBotJournalApi(botId, selectedMonth)
      .then(setJournalContent)
      .catch((e: unknown) => setError(e instanceof Error ? e.message : String(e)))
  }, [botId, selectedMonth])

  // 防抖关键词检索
  useEffect(() => {
    const q = searchQuery.trim()
    if (!q) {
      setSearchHits(null)
      setSearching(false)
      return
    }
    setSearching(true)
    const timer = window.setTimeout(() => {
      void searchBotMemoryApi(botId, q)
        .then((hits) => setSearchHits(hits))
        .catch((e: unknown) => setError(e instanceof Error ? e.message : String(e)))
        .finally(() => setSearching(false))
    }, 260)
    return () => window.clearTimeout(timer)
  }, [botId, searchQuery])

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      if (clearModalOpen) {
        setClearModalOpen(false)
        return
      }
      if (editorMode) {
        setEditorMode(null)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [clearModalOpen, editorMode])

  const coreEntries = useMemo(
    () => parseMarkdownLines(overview?.core || '', 'core', 'index', ''),
    [overview?.core],
  )
  const topicEntries = useMemo(
    () =>
      selectedTopic
        ? parseMarkdownLines(topicContent, 'topic', `topic: ${selectedTopic}`, selectedTopic)
        : [],
    [topicContent, selectedTopic],
  )
  const journalEntries = useMemo(
    () =>
      selectedMonth
        ? parseMarkdownLines(journalContent, 'journal', `journal: ${selectedMonth}`, selectedMonth)
        : [],
    [journalContent, selectedMonth],
  )

  const displayedEntries: ParsedEntry[] = useMemo(() => {
    if (searchHits !== null) {
      return searchHits.map((h, idx) => ({
        key: `hit:${h.layer}:${h.topic}:${h.lineNo}:${idx}`,
        layer: h.layer,
        sourceLabel:
          h.layer === 'core'
            ? 'index'
            : h.layer === 'topic'
              ? `topic: ${h.topic}`
              : `journal: ${h.topic}`,
        topic: h.topic,
        date: (h.text.match(/\[(\d{4}-\d{2}-\d{2})/) || [])[1] || '',
        rawLine: h.text,
        body: h.text.replace(/^-?\s*\[\d{4}-\d{2}-\d{2}(?:\s+\d{2}:\d{2})?\]\s*(?:\([^)]+\)\s*)?/, ''),
        lineIndex: h.lineNo - 1,
      }))
    }
    if (activeTab === 'core') return coreEntries
    if (activeTab === 'topic') return topicEntries
    return journalEntries
  }, [searchHits, activeTab, coreEntries, topicEntries, journalEntries])

  const coreBytes = overview?.coreBytes || 0
  const maxCoreBytes = overview?.maxCoreBytes || 8192
  const capacityRatio = Math.min(1, coreBytes / Math.max(1, maxCoreBytes))
  const capacityWarn = capacityRatio >= 0.8

  const openCreateModal = () => {
    setEditorMode('create')
    setEditingEntry(null)
    setEditorTargetLayer(activeTab === 'topic' ? 'topic' : 'core')
    setEditorTopicName(activeTab === 'topic' ? selectedTopic : '')
    setEditorContent('')
    setEditorError('')
  }

  const openEditModal = (entry: ParsedEntry) => {
    if (entry.layer === 'journal') return
    setEditorMode('edit')
    setEditingEntry(entry)
    setEditorTargetLayer(entry.layer === 'topic' ? 'topic' : 'core')
    setEditorTopicName(entry.topic)
    setEditorContent(entry.body)
    setEditorError('')
  }

  const handleSaveEditor = async () => {
    const text = editorContent.trim()
    if (!text) {
      setEditorError('请输入记忆内容')
      return
    }
    if (editorTargetLayer === 'topic' && !editorTopicName.trim()) {
      setEditorError('请填写主题名称（如 ui-style）')
      return
    }
    setEditorSaving(true)
    setEditorError('')
    try {
      if (editorMode === 'create') {
        await appendBotMemoryApi(botId, text, {
          topic: editorTargetLayer === 'topic' ? editorTopicName.trim() : '',
        })
      } else if (editingEntry) {
        const isTopic = editingEntry.layer === 'topic'
        const rawSource = isTopic
          ? await readBotMemoryTopicApi(botId, editingEntry.topic)
          : overview?.core || ''
        const lines = rawSource.split('\n')
        const prefix = editingEntry.date ? `- [${editingEntry.date}] ` : '- '
        if (editingEntry.lineIndex >= 0 && editingEntry.lineIndex < lines.length) {
          lines[editingEntry.lineIndex] = `${prefix}${text}`
        } else {
          lines.push(`${prefix}${text}`)
        }
        const nextContent = lines.join('\n')
        if (isTopic) {
          await writeBotMemoryTopicApi(botId, editingEntry.topic, nextContent)
        } else {
          await writeBotMemoryApi(botId, nextContent)
        }
      }
      setEditorMode(null)
      await loadOverview(botId)
      if (editorTargetLayer === 'topic' && editorTopicName.trim()) {
        setSelectedTopic(editorTopicName.trim())
        const nextTopicText = await readBotMemoryTopicApi(botId, editorTopicName.trim())
        setTopicContent(nextTopicText)
      }
      showToast('已保存，将在下次对话生效')
    } catch (e: unknown) {
      setEditorError(e instanceof Error ? e.message : String(e))
    } finally {
      setEditorSaving(false)
    }
  }

  const handleConfirmForget = async (entry: ParsedEntry) => {
    try {
      await forgetBotMemoryApi(botId, entry.body, entry.layer === 'topic' ? entry.topic : '')
      setConfirmForgetKey(null)
      await loadOverview(botId)
      if (entry.layer === 'topic' && entry.topic) {
        const nextTopicText = await readBotMemoryTopicApi(botId, entry.topic)
        setTopicContent(nextTopicText)
      }
      if (searchQuery.trim()) {
        const hits = await searchBotMemoryApi(botId, searchQuery.trim())
        setSearchHits(hits)
      }
      showToast('已精准遗忘该条记忆')
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : String(e))
    }
  }

  const handleClearAll = async () => {
    setClearing(true)
    try {
      await clearBotMemoryApi(botId, true, true)
      setClearModalOpen(false)
      setTopicContent('')
      setJournalContent('')
      setSearchQuery('')
      setSearchHits(null)
      await loadOverview(botId)
      showToast(`已清空「${currentBotName}」的全部记忆`)
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setClearing(false)
    }
  }

  return (
    <div className="bot-memory-panel">
      {/* 顶部栏 */}
      <div className="bot-mem-topbar">
        <div className="bot-mem-topbar-left">
          <select
            className="bot-mem-bot-select"
            aria-label="选择 Bot"
            value={botId}
            onChange={(e) => setBotId(e.target.value)}
          >
            {experts.map((ex) => (
              <option key={ex.id} value={ex.id}>
                {ex.name} ({ex.id})
              </option>
            ))}
          </select>

          <div className={`bot-mem-capacity ${capacityWarn ? 'is-warn' : ''}`} title="MEMORY.md 核心索引容量">
            <span className="bot-mono">
              MEMORY.md {formatKb(coreBytes)} / {formatKb(maxCoreBytes)}
            </span>
            <div
              className="bot-mem-capacity-bar"
              role="progressbar"
              aria-label="MEMORY.md 容量使用率"
              aria-valuenow={Math.round(capacityRatio * 100)}
              aria-valuemin={0}
              aria-valuemax={100}
            >
              <div
                className="bot-mem-capacity-fill"
                style={{ width: `${Math.round(capacityRatio * 100)}%` }}
              />
            </div>
          </div>
        </div>

        <div className="bot-mem-search-box">
          <Search size={14} className="bot-mem-search-icon" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="关键词检索三层记忆…"
            aria-label="关键词检索记忆"
          />
          {searchQuery && (
            <button
              type="button"
              className="bot-mem-search-clear"
              onClick={() => setSearchQuery('')}
              aria-label="清除搜索"
            >
              <X size={13} />
            </button>
          )}
        </div>

        <div className="bot-mem-topbar-right">
          <button type="button" className="bot-btn-accent" onClick={openCreateModal}>
            <Plus size={14} />
            <span>新增记忆</span>
          </button>
          <button
            type="button"
            className="bot-btn-danger-outline"
            onClick={() => setClearModalOpen(true)}
          >
            <Trash2 size={14} />
            <span>清空全部</span>
          </button>
        </div>
      </div>

      {toast && (
        <div className="bot-gc-banner is-ok" role="status">
          <span>{toast}</span>
        </div>
      )}

      {error && (
        <div className="bot-gc-banner is-error" role="alert">
          <span>{error}</span>
          <button type="button" onClick={() => setError('')} aria-label="关闭提示">
            <X size={14} />
          </button>
        </div>
      )}

      {/* 三层 Tab 切换 */}
      {searchHits === null ? (
        <div className="bot-mem-tabs" role="tablist" aria-label="记忆层级">
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'core'}
            className={`bot-mem-tab ${activeTab === 'core' ? 'is-active' : ''}`}
            onClick={() => setActiveTab('core')}
          >
            <span>核心索引（MEMORY.md）</span>
            <span className="bot-mono bot-mem-tab-count">{coreEntries.length}</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'topic'}
            className={`bot-mem-tab ${activeTab === 'topic' ? 'is-active' : ''}`}
            onClick={() => setActiveTab('topic')}
          >
            <span>主题笔记（memory/）</span>
            <span className="bot-mono bot-mem-tab-count">{overview?.topics.length || 0}</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'journal'}
            className={`bot-mem-tab ${activeTab === 'journal' ? 'is-active' : ''}`}
            onClick={() => setActiveTab('journal')}
          >
            <span>月度归档（journal/）</span>
            <span className="bot-mono bot-mem-tab-count">{overview?.journals.length || 0}</span>
          </button>
        </div>
      ) : (
        <div className="bot-mem-search-banner">
          <span>
            关键词「{searchQuery}」检索结果：共 <span className="bot-mono">{searchHits.length}</span> 条命中
            {searching ? '（检索中…）' : ''}
          </span>
          <button type="button" className="bot-btn-ghost-sm" onClick={() => setSearchQuery('')}>
            返回分层浏览
          </button>
        </div>
      )}

      {/* 主题 / 月份二级选择器 */}
      {searchHits === null && activeTab === 'topic' && (overview?.topics.length || 0) > 0 && (
        <div className="bot-mem-subbar">
          {overview!.topics.map((tp) => (
            <button
              key={tp}
              type="button"
              className={`bot-preset-pill ${selectedTopic === tp ? 'is-active' : ''}`}
              onClick={() => setSelectedTopic(tp)}
            >
              {tp}
            </button>
          ))}
        </div>
      )}

      {searchHits === null && activeTab === 'journal' && (overview?.journals.length || 0) > 0 && (
        <div className="bot-mem-subbar">
          {overview!.journals.map((m) => (
            <button
              key={m}
              type="button"
              className={`bot-preset-pill bot-mono ${selectedMonth === m ? 'is-active' : ''}`}
              onClick={() => setSelectedMonth(m)}
            >
              {m}
            </button>
          ))}
        </div>
      )}

      {/* 记忆条目列表 */}
      <div className="bot-mem-list">
        {loading && !overview ? (
          <div className="bot-gc-placeholder">正在加载记忆…</div>
        ) : displayedEntries.length === 0 ? (
          <div className="bot-gc-placeholder">
            {searchHits !== null
              ? '未找到匹配的记忆条目。'
              : activeTab === 'journal'
                ? '暂无月度归档记录。'
                : '当前层级暂无记忆条目，可点击右上角「+ 新增记忆」沉淀偏好或约束。'}
          </div>
        ) : (
          displayedEntries.map((entry) => {
            const confirming = confirmForgetKey === entry.key
            const canMutate = entry.layer !== 'journal'
            const isExpanded = expandedKey === entry.key
            return (
              <div
                key={entry.key}
                className={`bot-mem-card ${isExpanded ? 'is-expanded' : ''} ${confirming ? 'is-confirming' : ''}`}
                onClick={(e) => {
                  if ((e.target as HTMLElement).closest('button')) return
                  setExpandedKey((prev) => (prev === entry.key ? null : entry.key))
                }}
              >
                <div className="bot-mem-card-head">
                  <div className="bot-mem-card-meta">
                    {entry.date && <span className="bot-mem-date bot-mono">{entry.date}</span>}
                    <span className="bot-mem-source-pill">{entry.sourceLabel}</span>
                  </div>
                  {canMutate && (
                    <div className="bot-mem-card-actions">
                      {confirming ? (
                        <span className="bot-inline-confirm">
                          <span className="bot-muted-sm">确认遗忘？</span>
                          <button
                            type="button"
                            className="bot-btn-danger-sm"
                            onClick={() => void handleConfirmForget(entry)}
                          >
                            确定
                          </button>
                          <button
                            type="button"
                            className="bot-btn-ghost-sm"
                            onClick={() => setConfirmForgetKey(null)}
                          >
                            取消
                          </button>
                        </span>
                      ) : (
                        <>
                          <button
                            type="button"
                            className="bot-btn-ghost-sm"
                            onClick={() => openEditModal(entry)}
                          >
                            <Edit3 size={12} />
                            <span>编辑</span>
                          </button>
                          <button
                            type="button"
                            className="bot-btn-ghost-sm is-danger-hover"
                            onClick={() => setConfirmForgetKey(entry.key)}
                          >
                            <Trash2 size={12} />
                            <span>遗忘</span>
                          </button>
                        </>
                      )}
                    </div>
                  )}
                </div>
                <div className="bot-mem-card-body">
                  {highlightMatches(entry.body, searchQuery)}
                </div>
              </div>
            )
          })
        )}
      </div>

      {/* 新增 / 编辑记忆弹窗 */}
      {editorMode && (
        <div className="bot-modal-backdrop" role="presentation" onClick={() => setEditorMode(null)}>
          <div
            className="bot-modal"
            style={{ width: 480 }}
            role="dialog"
            aria-modal="true"
            aria-label={editorMode === 'create' ? '新增记忆' : '编辑记忆'}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="bot-modal-head">
              <h3>{editorMode === 'create' ? '新增记忆' : '编辑记忆'}</h3>
              <button type="button" className="bot-icon-btn" onClick={() => setEditorMode(null)} aria-label="关闭">
                <X size={16} />
              </button>
            </div>
            <div className="bot-modal-body">
              {editorMode === 'create' && (
                <>
                  <div className="bot-field">
                    <span>写入层级</span>
                    <div className="bot-segmented">
                      <button
                        type="button"
                        className={`bot-seg-btn ${editorTargetLayer === 'core' ? 'is-active' : ''}`}
                        onClick={() => setEditorTargetLayer('core')}
                      >
                        核心索引（MEMORY.md）
                      </button>
                      <button
                        type="button"
                        className={`bot-seg-btn ${editorTargetLayer === 'topic' ? 'is-active' : ''}`}
                        onClick={() => setEditorTargetLayer('topic')}
                      >
                        主题笔记（memory/）
                      </button>
                    </div>
                  </div>
                  {editorTargetLayer === 'topic' && (
                    <label className="bot-field">
                      <span>主题名称 *</span>
                      <input
                        type="text"
                        value={editorTopicName}
                        onChange={(e) => setEditorTopicName(e.target.value)}
                        placeholder="例如：ui-style 或 project-rules"
                      />
                    </label>
                  )}
                </>
              )}
              <label className="bot-field">
                <span>事实内容 *</span>
                <textarea
                  rows={4}
                  value={editorContent}
                  onChange={(e) => setEditorContent(e.target.value)}
                  placeholder="例如：用户偏好深色影院界面，所有时间码必须使用等宽字体"
                />
              </label>
              {editorError && <div className="bot-form-error">{editorError}</div>}
            </div>
            <div className="bot-modal-foot">
              <button type="button" className="bot-btn-ghost" onClick={() => setEditorMode(null)}>
                取消
              </button>
              <button
                type="button"
                className="bot-btn-accent"
                disabled={editorSaving}
                onClick={() => void handleSaveEditor()}
              >
                {editorSaving ? '保存中…' : '保存'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 清空全部高危二次确认弹窗 (z-index: 80) */}
      {clearModalOpen && (
        <div
          className="bot-modal-backdrop is-danger-modal"
          role="presentation"
          onClick={() => setClearModalOpen(false)}
        >
          <div
            className="bot-modal is-danger"
            style={{ width: 440 }}
            role="alertdialog"
            aria-modal="true"
            aria-label="确认清空全部记忆"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="bot-modal-head">
              <h3 className="is-danger-title">确认清空全部记忆</h3>
              <button type="button" className="bot-icon-btn" onClick={() => setClearModalOpen(false)} aria-label="关闭">
                <X size={16} />
              </button>
            </div>
            <div className="bot-modal-body">
              <p className="bot-danger-desc">
                将永久清空「{currentBotName}」的全部索引与记忆条目，此操作不可恢复。
              </p>
            </div>
            <div className="bot-modal-foot">
              <button type="button" className="bot-btn-ghost" onClick={() => setClearModalOpen(false)}>
                取消
              </button>
              <button
                type="button"
                className="bot-btn-danger-solid"
                disabled={clearing}
                onClick={() => void handleClearAll()}
              >
                {clearing ? '清空中…' : '确认清空'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
