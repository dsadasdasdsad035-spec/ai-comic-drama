import { useEffect, useMemo, useRef, useState } from 'react'
import { AlertCircle, Blocks, BookOpen, Check, Search, Server, Wrench, X } from 'lucide-react'
import type {
  BotKnowledgeBaseOption,
  BotMcpServerOption,
  BotSkillOption,
  BotToolOption,
} from './botP1Types'

function highlightText(text: string, keyword: string) {
  const q = keyword.trim()
  if (!q || !text) return text
  const escaped = q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const re = new RegExp(`(${escaped})`, 'gi')
  const parts = text.split(re)
  if (parts.length <= 1) return text
  return parts.map((part, idx) =>
    part.toLowerCase() === q.toLowerCase() ? (
      <mark key={idx} className="bot-picker-highlight">
        {part}
      </mark>
    ) : (
      part
    ),
  )
}

function mcpStatusMeta(status?: string): {
  label: string
  tone: 'ok' | 'danger' | 'muted'
  symbol: string
} {
  const s = String(status || '').trim().toLowerCase()
  if (s === 'connected' || s === 'online' || s === 'ready' || s === 'active' || s === 'healthy') {
    return { label: '在线', tone: 'ok', symbol: '●' }
  }
  if (s === 'error' || s === 'failed' || s === 'unhealthy' || s === 'degraded') {
    return { label: '异常', tone: 'danger', symbol: '!' }
  }
  return { label: '离线', tone: 'muted', symbol: '○' }
}

function transportLabel(transport?: string): string {
  const t = String(transport || '').trim().toUpperCase()
  if (t === 'STDIO' || t === 'SSE' || t === 'HTTP') return t
  if (t.includes('HTTP')) return 'HTTP'
  if (t.includes('SSE')) return 'SSE'
  return t || 'STDIO'
}

// ============================================================================
// 1. 技能弹窗选择器（600px，z-index: 80）
// ============================================================================

export interface SkillPickerModalProps {
  open: boolean
  skills: BotSkillOption[]
  selectedIds: string[]
  loading?: boolean
  onConfirm: (nextIds: string[]) => void
  onClose: () => void
}

export function SkillPickerModal({
  open,
  skills,
  selectedIds,
  loading,
  onConfirm,
  onClose,
}: SkillPickerModalProps) {
  const [search, setSearch] = useState('')
  const [draftIds, setDraftIds] = useState<string[]>([])
  const inputRef = useRef<HTMLInputElement | null>(null)

  useEffect(() => {
    if (!open) return
    setSearch('')
    if (selectedIds.includes('*')) {
      setDraftIds(skills.map((s) => s.id))
    } else {
      setDraftIds([...selectedIds])
    }
    const timer = window.setTimeout(() => {
      inputRef.current?.focus()
    }, 30)
    return () => window.clearTimeout(timer)
  }, [open, selectedIds, skills])

  const skillMap = useMemo(() => {
    const map = new Map<string, BotSkillOption>()
    for (const s of skills) map.set(s.id, s)
    return map
  }, [skills])

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase()
    if (!q) return skills
    return skills.filter(
      (s) =>
        s.name.toLowerCase().includes(q) ||
        s.id.toLowerCase().includes(q) ||
        (s.description || '').toLowerCase().includes(q),
    )
  }, [skills, search])

  if (!open) return null

  const toggle = (id: string) => {
    setDraftIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]))
  }

  const selectAllFiltered = () => {
    setDraftIds((prev) => {
      const set = new Set(prev)
      for (const s of filtered) set.add(s.id)
      return Array.from(set)
    })
  }

  const clearAll = () => setDraftIds([])

  return (
    <div
      className="bot-picker-backdrop"
      role="presentation"
      onClick={onClose}
    >
      <div
        className="bot-picker-modal"
        style={{ width: 600 }}
        role="dialog"
        aria-modal="true"
        aria-label="选择技能（Skills）"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="bot-picker-head">
          <div className="bot-picker-title-row">
            <Wrench size={15} className="bot-picker-title-icon" />
            <h3>选择技能（Skills）</h3>
          </div>
          <button
            type="button"
            className="bot-icon-btn"
            onClick={onClose}
            aria-label="关闭技能选择器"
          >
            <X size={16} />
          </button>
        </div>

        {/* 顶部搜索与快捷栏 */}
        <div className="bot-picker-search-bar">
          <div className="bot-picker-search-input">
            <Search size={14} />
            <input
              ref={inputRef}
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="按技能名称、ID 或简介实时搜索…"
            />
            {search && (
              <button
                type="button"
                className="bot-roster-search-clear"
                onClick={() => {
                  setSearch('')
                  inputRef.current?.focus()
                }}
                aria-label="清空搜索"
              >
                <X size={13} />
              </button>
            )}
          </div>
          <div className="bot-picker-quick-ops">
            <button
              type="button"
              className="bot-picker-quick-btn"
              disabled={filtered.length === 0}
              onClick={selectAllFiltered}
            >
              全选当前结果
            </button>
            <button
              type="button"
              className="bot-picker-quick-btn"
              disabled={draftIds.length === 0}
              onClick={clearAll}
            >
              清空已选
            </button>
          </div>
        </div>

        {/* 已选标签栏（条件展示） */}
        {draftIds.length > 0 && (
          <div className="bot-picker-selected-bar" aria-label="已选技能">
            {draftIds.map((id) => {
              const item = skillMap.get(id)
              return (
                <span key={id} className="bot-cap-chip">
                  <span className="bot-cap-chip-label">{item?.name || id}</span>
                  <button
                    type="button"
                    className="bot-cap-chip-remove"
                    onClick={() => toggle(id)}
                    aria-label={`移除 ${item?.name || id}`}
                  >
                    <X size={11} />
                  </button>
                </span>
              )
            })}
          </div>
        )}

        {/* 技能列表区 */}
        <div className="bot-picker-list">
          {loading && skills.length === 0 ? (
            <div className="bot-picker-empty">正在加载可用技能…</div>
          ) : skills.length === 0 ? (
            <div className="bot-picker-empty">暂无可用技能</div>
          ) : filtered.length === 0 ? (
            <div className="bot-picker-empty">未找到包含「{search.trim()}」的技能</div>
          ) : (
            filtered.map((skill) => {
              const checked = draftIds.includes(skill.id)
              return (
                <button
                  key={skill.id}
                  type="button"
                  role="checkbox"
                  aria-checked={checked}
                  className={`bot-picker-skill-card ${checked ? 'is-checked' : ''}`}
                  onClick={() => toggle(skill.id)}
                >
                  <span className={`bot-roster-check-box ${checked ? 'is-checked' : ''}`}>
                    {checked && <Check size={11} />}
                  </span>
                  <span className="bot-picker-skill-main">
                    <span className="bot-picker-skill-top">
                      <span className="bot-picker-skill-name">
                        {highlightText(skill.name, search)}
                      </span>
                      <span className="bot-picker-skill-tag bp2-mono">
                        {highlightText(skill.id, search)}
                      </span>
                    </span>
                    {skill.description && (
                      <span className="bot-picker-skill-desc">
                        {highlightText(skill.description, search)}
                      </span>
                    )}
                  </span>
                </button>
              )
            })
          )}
        </div>

        {/* 底部确认栏 */}
        <div className="bot-picker-foot">
          <span className="bot-picker-count bp2-mono">
            已选 {draftIds.length} / 共 {skills.length} 项
          </span>
          <div className="bot-picker-foot-actions">
            <button type="button" className="bp2-btn bp2-btn-ghost" onClick={onClose}>
              取消
            </button>
            <button
              type="button"
              className="bp2-btn bp2-btn-primary"
              onClick={() => onConfirm(draftIds)}
            >
              确认选择
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}

// ============================================================================
// 2. MCP 服务选择器（560px，z-index: 80）
// ============================================================================

export interface McpPickerModalProps {
  open: boolean
  servers: BotMcpServerOption[]
  selectedIds: string[]
  loading?: boolean
  onConfirm: (nextIds: string[]) => void
  onClose: () => void
}

export function McpPickerModal({
  open,
  servers,
  selectedIds,
  loading,
  onConfirm,
  onClose,
}: McpPickerModalProps) {
  const [search, setSearch] = useState('')
  const [draftIds, setDraftIds] = useState<string[]>([])
  const inputRef = useRef<HTMLInputElement | null>(null)

  useEffect(() => {
    if (!open) return
    setSearch('')
    setDraftIds([...selectedIds])
    const timer = window.setTimeout(() => {
      inputRef.current?.focus()
    }, 30)
    return () => window.clearTimeout(timer)
  }, [open, selectedIds])

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase()
    if (!q) return servers
    return servers.filter(
      (m) =>
        m.name.toLowerCase().includes(q) ||
        m.id.toLowerCase().includes(q) ||
        (m.transport || '').toLowerCase().includes(q),
    )
  }, [servers, search])

  if (!open) return null

  const toggle = (id: string) => {
    setDraftIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]))
  }

  const selectAllFiltered = () => {
    setDraftIds((prev) => {
      const set = new Set(prev)
      for (const m of filtered) set.add(m.id)
      return Array.from(set)
    })
  }

  return (
    <div className="bot-picker-backdrop" role="presentation" onClick={onClose}>
      <div
        className="bot-picker-modal"
        style={{ width: 560 }}
        role="dialog"
        aria-modal="true"
        aria-label="选择 MCP 服务"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="bot-picker-head">
          <div className="bot-picker-title-row">
            <Server size={15} className="bot-picker-title-icon" />
            <h3>选择 MCP 服务</h3>
          </div>
          <button
            type="button"
            className="bot-icon-btn"
            onClick={onClose}
            aria-label="关闭 MCP 选择器"
          >
            <X size={16} />
          </button>
        </div>

        <div className="bot-picker-search-bar">
          <div className="bot-picker-search-input">
            <Search size={14} />
            <input
              ref={inputRef}
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="搜索 MCP 服务名称或传输协议…"
            />
            {search && (
              <button
                type="button"
                className="bot-roster-search-clear"
                onClick={() => {
                  setSearch('')
                  inputRef.current?.focus()
                }}
                aria-label="清空搜索"
              >
                <X size={13} />
              </button>
            )}
          </div>
          <div className="bot-picker-quick-ops">
            <button
              type="button"
              className="bot-picker-quick-btn"
              disabled={filtered.length === 0}
              onClick={selectAllFiltered}
            >
              全选当前结果
            </button>
            <button
              type="button"
              className="bot-picker-quick-btn"
              disabled={draftIds.length === 0}
              onClick={() => setDraftIds([])}
            >
              清空已选
            </button>
          </div>
        </div>

        <div className="bot-picker-list">
          {loading && servers.length === 0 ? (
            <div className="bot-picker-empty">正在加载 MCP 服务…</div>
          ) : servers.length === 0 ? (
            <div className="bot-picker-empty">
              <AlertCircle size={15} />
              <span>当前 MCP Hub 暂无已配置服务，请先在系统设置中添加</span>
            </div>
          ) : filtered.length === 0 ? (
            <div className="bot-picker-empty">未找到包含「{search.trim()}」的 MCP 服务</div>
          ) : (
            filtered.map((mcp) => {
              const checked = draftIds.includes(mcp.id)
              const st = mcpStatusMeta(mcp.status)
              return (
                <button
                  key={mcp.id}
                  type="button"
                  role="checkbox"
                  aria-checked={checked}
                  className={`bot-picker-row ${checked ? 'is-checked' : ''}`}
                  onClick={() => toggle(mcp.id)}
                >
                  <span className={`bot-roster-check-box ${checked ? 'is-checked' : ''}`}>
                    {checked && <Check size={11} />}
                  </span>
                  <span className="bot-picker-row-name">
                    {highlightText(mcp.name, search)}
                  </span>
                  <span className="bot-picker-transport bp2-mono">
                    {transportLabel(mcp.transport)}
                  </span>
                  <span className={`bot-picker-status is-${st.tone}`}>
                    <span aria-hidden="true">{st.symbol}</span>
                    <span>{st.label}</span>
                  </span>
                </button>
              )
            })
          )}
        </div>

        <div className="bot-picker-foot">
          <span className="bot-picker-count bp2-mono">
            已选 {draftIds.length} / 共 {servers.length} 项
          </span>
          <div className="bot-picker-foot-actions">
            <button type="button" className="bp2-btn bp2-btn-ghost" onClick={onClose}>
              取消
            </button>
            <button
              type="button"
              className="bp2-btn bp2-btn-primary"
              onClick={() => onConfirm(draftIds)}
            >
              确认选择
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}

// ============================================================================
// 3. 绑定知识库选择器（540px，z-index: 80）
// ============================================================================

export interface KnowledgeBasePickerModalProps {
  open: boolean
  knowledgeBases: BotKnowledgeBaseOption[]
  selectedIds: string[]
  loading?: boolean
  onConfirm: (nextIds: string[]) => void
  onClose: () => void
}

export function KnowledgeBasePickerModal({
  open,
  knowledgeBases,
  selectedIds,
  loading,
  onConfirm,
  onClose,
}: KnowledgeBasePickerModalProps) {
  const [search, setSearch] = useState('')
  const [draftIds, setDraftIds] = useState<string[]>([])
  const inputRef = useRef<HTMLInputElement | null>(null)

  useEffect(() => {
    if (!open) return
    setSearch('')
    setDraftIds([...selectedIds])
    const timer = window.setTimeout(() => {
      inputRef.current?.focus()
    }, 30)
    return () => window.clearTimeout(timer)
  }, [open, selectedIds])

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase()
    if (!q) return knowledgeBases
    return knowledgeBases.filter(
      (kb) => kb.name.toLowerCase().includes(q) || kb.id.toLowerCase().includes(q),
    )
  }, [knowledgeBases, search])

  if (!open) return null

  const toggle = (id: string) => {
    setDraftIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]))
  }

  return (
    <div className="bot-picker-backdrop" role="presentation" onClick={onClose}>
      <div
        className="bot-picker-modal"
        style={{ width: 540 }}
        role="dialog"
        aria-modal="true"
        aria-label="选择绑定知识库"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="bot-picker-head">
          <div className="bot-picker-title-row">
            <BookOpen size={15} className="bot-picker-title-icon" />
            <h3>选择绑定知识库</h3>
          </div>
          <button
            type="button"
            className="bot-icon-btn"
            onClick={onClose}
            aria-label="关闭知识库选择器"
          >
            <X size={16} />
          </button>
        </div>

        <div className="bot-picker-search-bar">
          <div className="bot-picker-search-input">
            <Search size={14} />
            <input
              ref={inputRef}
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="搜索知识库名称…"
            />
            {search && (
              <button
                type="button"
                className="bot-roster-search-clear"
                onClick={() => {
                  setSearch('')
                  inputRef.current?.focus()
                }}
                aria-label="清空搜索"
              >
                <X size={13} />
              </button>
            )}
          </div>
        </div>

        <div className="bot-picker-list">
          {loading && knowledgeBases.length === 0 ? (
            <div className="bot-picker-empty">正在加载知识库…</div>
          ) : knowledgeBases.length === 0 ? (
            <div className="bot-picker-empty">
              <AlertCircle size={15} />
              <span>暂无可用知识库，请先前往「知识库」页面创建</span>
            </div>
          ) : filtered.length === 0 ? (
            <div className="bot-picker-empty">未找到包含「{search.trim()}」的知识库</div>
          ) : (
            filtered.map((kb) => {
              const checked = draftIds.includes(kb.id)
              const docCount = typeof kb.docCount === 'number' ? kb.docCount : 0
              return (
                <button
                  key={kb.id}
                  type="button"
                  role="checkbox"
                  aria-checked={checked}
                  className={`bot-picker-row ${checked ? 'is-checked' : ''}`}
                  onClick={() => toggle(kb.id)}
                >
                  <span className={`bot-roster-check-box ${checked ? 'is-checked' : ''}`}>
                    {checked && <Check size={11} />}
                  </span>
                  <span className="bot-picker-row-name">
                    {highlightText(kb.name, search)}
                  </span>
                  <span className="bot-picker-doc-badge bp2-mono">{docCount} 份文档</span>
                </button>
              )
            })
          )}
        </div>

        <div className="bot-picker-foot">
          <span className="bot-picker-count bp2-mono">
            已选 {draftIds.length} / 共 {knowledgeBases.length} 项
          </span>
          <div className="bot-picker-foot-actions">
            <button type="button" className="bp2-btn bp2-btn-ghost" onClick={onClose}>
              取消
            </button>
            <button
              type="button"
              className="bp2-btn bp2-btn-primary"
              onClick={() => onConfirm(draftIds)}
            >
              确认选择
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}

// ============================================================================
// 4. 内置分镜平台能力 / 工具选择器（640px，z-index: 80，按 category 分类多选）
// ============================================================================

export interface ToolPickerModalProps {
  open: boolean
  tools: BotToolOption[]
  selectedIds: string[]
  loading?: boolean
  onConfirm: (nextIds: string[]) => void
  onClose: () => void
}

export function ToolPickerModal({
  open,
  tools,
  selectedIds,
  loading,
  onConfirm,
  onClose,
}: ToolPickerModalProps) {
  const [search, setSearch] = useState('')
  const [draftIds, setDraftIds] = useState<string[]>([])
  const inputRef = useRef<HTMLInputElement | null>(null)

  useEffect(() => {
    if (!open) return
    setSearch('')
    setDraftIds([...selectedIds])
    const timer = window.setTimeout(() => {
      inputRef.current?.focus()
    }, 30)
    return () => window.clearTimeout(timer)
  }, [open, selectedIds])

  const toolMap = useMemo(() => {
    const map = new Map<string, BotToolOption>()
    for (const t of tools) map.set(t.id, t)
    return map
  }, [tools])

  const draftSet = useMemo(() => new Set(draftIds), [draftIds])

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase()
    if (!q) return tools
    return tools.filter(
      (t) =>
        t.name.toLowerCase().includes(q) ||
        t.id.toLowerCase().includes(q) ||
        (t.description || '').toLowerCase().includes(q) ||
        (t.category || '').toLowerCase().includes(q),
    )
  }, [tools, search])

  const grouped = useMemo(() => {
    const map = new Map<string, BotToolOption[]>()
    for (const t of filtered) {
      const cat = (t.category || '').trim() || '其他'
      const list = map.get(cat)
      if (list) list.push(t)
      else map.set(cat, [t])
    }
    return Array.from(map.entries()).map(([category, items]) => ({ category, items }))
  }, [filtered])

  if (!open) return null

  const toggle = (id: string) => {
    setDraftIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]))
  }

  const selectAllFiltered = () => {
    setDraftIds((prev) => {
      const set = new Set(prev)
      for (const t of filtered) set.add(t.id)
      return Array.from(set)
    })
  }

  const clearAll = () => setDraftIds([])

  const selectGroup = (items: BotToolOption[]) => {
    setDraftIds((prev) => {
      const set = new Set(prev)
      for (const t of items) set.add(t.id)
      return Array.from(set)
    })
  }

  const clearGroup = (items: BotToolOption[]) => {
    const removeSet = new Set(items.map((t) => t.id))
    setDraftIds((prev) => prev.filter((id) => !removeSet.has(id)))
  }

  return (
    <div className="bot-picker-backdrop" role="presentation" onClick={onClose}>
      <div
        className="bot-picker-modal"
        style={{ width: 640 }}
        role="dialog"
        aria-modal="true"
        aria-label="选择内置分镜平台能力 / 工具"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="bot-picker-head">
          <div className="bot-picker-title-row">
            <Blocks size={15} className="bot-picker-title-icon" />
            <h3>选择内置分镜平台能力 / 工具</h3>
          </div>
          <button
            type="button"
            className="bot-icon-btn"
            onClick={onClose}
            aria-label="关闭内置工具选择器"
          >
            <X size={16} />
          </button>
        </div>

        {/* 顶部搜索与全局快捷栏 */}
        <div className="bot-picker-search-bar">
          <div className="bot-picker-search-input">
            <Search size={14} />
            <input
              ref={inputRef}
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="按工具名称、ID、分类或简介实时搜索…"
            />
            {search && (
              <button
                type="button"
                className="bot-roster-search-clear"
                onClick={() => {
                  setSearch('')
                  inputRef.current?.focus()
                }}
                aria-label="清空搜索"
              >
                <X size={13} />
              </button>
            )}
          </div>
          <div className="bot-picker-quick-ops">
            <button
              type="button"
              className="bot-picker-quick-btn"
              disabled={filtered.length === 0}
              onClick={selectAllFiltered}
            >
              全选当前结果
            </button>
            <button
              type="button"
              className="bot-picker-quick-btn"
              disabled={draftIds.length === 0}
              onClick={clearAll}
            >
              清空已选
            </button>
          </div>
        </div>

        {/* 已选标签栏（条件展示） */}
        {draftIds.length > 0 && (
          <div className="bot-picker-selected-bar" aria-label="已选内置工具">
            {draftIds.map((id) => {
              const item = toolMap.get(id)
              return (
                <span key={id} className="bot-cap-chip">
                  <span className="bot-cap-chip-label">{item?.name || id}</span>
                  <button
                    type="button"
                    className="bot-cap-chip-remove"
                    onClick={() => toggle(id)}
                    aria-label={`移除 ${item?.name || id}`}
                  >
                    <X size={11} />
                  </button>
                </span>
              )
            })}
          </div>
        )}

        {/* 按分类分组的工具列表区 */}
        <div className="bot-picker-list">
          {loading && tools.length === 0 ? (
            <div className="bot-picker-empty">正在加载内置平台工具…</div>
          ) : tools.length === 0 ? (
            <div className="bot-picker-empty">
              <AlertCircle size={15} />
              <span>暂无可选内置工具</span>
            </div>
          ) : grouped.length === 0 ? (
            <div className="bot-picker-empty">未找到包含「{search.trim()}」的内置工具</div>
          ) : (
            grouped.map(({ category, items }) => {
              const groupSelectedCount = items.reduce(
                (acc, item) => (draftSet.has(item.id) ? acc + 1 : acc),
                0,
              )
              const allGroupSelected = groupSelectedCount === items.length && items.length > 0
              return (
                <section key={category} className="bot-picker-group">
                  <div className="bot-picker-group-head">
                    <div className="bot-picker-group-title">
                      <span>{highlightText(category, search)}</span>
                      <span className="bot-picker-group-count bp2-mono">
                        {groupSelectedCount} / {items.length}
                      </span>
                    </div>
                    <div className="bot-picker-group-ops">
                      <button
                        type="button"
                        className="bot-picker-quick-btn"
                        disabled={allGroupSelected}
                        onClick={() => selectGroup(items)}
                      >
                        全选
                      </button>
                      <button
                        type="button"
                        className="bot-picker-quick-btn"
                        disabled={groupSelectedCount === 0}
                        onClick={() => clearGroup(items)}
                      >
                        清空
                      </button>
                    </div>
                  </div>
                  <div className="bot-picker-group-items">
                    {items.map((tool) => {
                      const checked = draftSet.has(tool.id)
                      return (
                        <button
                          key={tool.id}
                          type="button"
                          role="checkbox"
                          aria-checked={checked}
                          className={`bot-picker-skill-card ${checked ? 'is-checked' : ''}`}
                          onClick={() => toggle(tool.id)}
                        >
                          <span className={`bot-roster-check-box ${checked ? 'is-checked' : ''}`}>
                            {checked && <Check size={11} />}
                          </span>
                          <span className="bot-picker-skill-main">
                            <span className="bot-picker-skill-top">
                              <span className="bot-picker-skill-name">
                                {highlightText(tool.name, search)}
                              </span>
                              <span className="bot-picker-skill-tag bp2-mono">
                                {highlightText(tool.id, search)}
                              </span>
                            </span>
                            {tool.description && (
                              <span className="bot-picker-skill-desc">
                                {highlightText(tool.description, search)}
                              </span>
                            )}
                          </span>
                        </button>
                      )
                    })}
                  </div>
                </section>
              )
            })
          )}
        </div>

        {/* 底部确认栏 */}
        <div className="bot-picker-foot">
          <div className="bot-picker-foot-meta">
            <span className="bot-picker-count bp2-mono">
              已选 {draftIds.length} / 共 {tools.length} 项
            </span>
            <span className="bot-picker-foot-hint">留空则默认启用全部标准内置工具</span>
          </div>
          <div className="bot-picker-foot-actions">
            <button type="button" className="bp2-btn bp2-btn-ghost" onClick={onClose}>
              取消
            </button>
            <button
              type="button"
              className="bp2-btn bp2-btn-primary"
              onClick={() => onConfirm(draftIds)}
            >
              确认选择
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}
