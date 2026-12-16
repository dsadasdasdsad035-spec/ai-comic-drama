import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  BookOpen,
  Bot,
  Brain,
  Cpu,
  FolderGit2,
  MessageSquare,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  Server,
  Shield,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  Wrench,
  X,
} from 'lucide-react'
import {
  createBotApi,
  deleteBotApi,
  fetchBotOptionsApi,
  getFallbackBotOptions,
  listBotsApi,
  updateBotApi,
} from './botP1Api'
import type {
  BotKnowledgeBaseOption,
  BotMcpServerOption,
  BotOptionsResponse,
  BotProfile,
  BotSkillOption,
  BotUpsertPayload,
  BotWorkspaceMode,
} from './botP1Types'
import {
  KnowledgeBasePickerModal,
  McpPickerModal,
  SkillPickerModal,
} from './BotCapabilityPickers'
import { BotEditorMemoryTab } from './BotEditorMemoryTab'

const CUSTOM_MODEL_SENTINEL = '__custom_model__'

type EditTabKey = 'basic' | 'capabilities' | 'memory'
type ActivePicker = 'skills' | 'mcps' | 'kbs' | null

function avatarChar(name?: string, id?: string): string {
  const s = String(name || id || '?').trim()
  return s ? s.slice(0, 1).toUpperCase() : '?'
}

function workspaceModeShortLabel(mode?: BotWorkspaceMode): string {
  if (mode === 'sandbox_dir') return '沙箱目录'
  if (mode === 'git_worktree') return 'Git Worktree'
  return '主工作区'
}

function workspaceModeDescription(mode: BotWorkspaceMode): string {
  if (mode === 'sandbox_dir') return '在独立沙箱目录中执行文件操作，与主工作区隔离。'
  if (mode === 'git_worktree') return '使用独立 Git Worktree 分支工作区，适合并行代码修改。'
  return '继承项目默认主工作区，直接读写当前项目文件。'
}

export interface BotRosterPanelProps {
  /** 父级传入的 Bot 列表（可选，传入时同步展示并支持主动刷新） */
  bots?: BotProfile[]
  /** 增删改保存后通知父级刷新全局 Bot 列表 */
  onBotsChanged?: () => void | Promise<void>
  /** 点击卡片或编辑态「分层记忆」快捷按钮时跳转至分层记忆面板并选中该 Bot */
  onOpenMemory?: (botId: string) => void
  /** 点击「会话 / 私聊」按钮时打开该 Bot 的专属会话抽屉 */
  onOpenBotSession?: (bot: BotProfile) => void
}

interface BotFormState {
  name: string
  description: string
  soul: string
  modelId: string
  customModelMode: boolean
  skillIds: string[]
  mcpServerIds: string[]
  knowledgeBaseIds: string[]
  workspaceMode: BotWorkspaceMode
  memoryEnabled: boolean
}

const EMPTY_FORM: BotFormState = {
  name: '',
  description: '',
  soul: '',
  modelId: '',
  customModelMode: false,
  skillIds: [],
  mcpServerIds: [],
  knowledgeBaseIds: [],
  workspaceMode: 'inherit',
  memoryEnabled: true,
}

function serializeComparableForm(f: BotFormState): string {
  return JSON.stringify({
    name: f.name.trim(),
    description: f.description.trim(),
    soul: f.soul.trim(),
    modelId: f.modelId.trim(),
    skillIds: [...f.skillIds].sort(),
    mcpServerIds: [...f.mcpServerIds].sort(),
    knowledgeBaseIds: [...f.knowledgeBaseIds].sort(),
    workspaceMode: f.workspaceMode,
    memoryEnabled: f.memoryEnabled,
  })
}

export default function BotRosterPanel({
  bots: externalBots,
  onBotsChanged,
  onOpenMemory,
  onOpenBotSession,
}: BotRosterPanelProps) {
  const [bots, setBots] = useState<BotProfile[]>(externalBots || [])
  const [loading, setLoading] = useState(!externalBots || externalBots.length === 0)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')

  // 表单选项（GET /api/bots/options）
  const [options, setOptions] = useState<BotOptionsResponse>(() => getFallbackBotOptions())
  const [optionsLoading, setOptionsLoading] = useState(false)

  // 搜索与来源过滤
  const [query, setQuery] = useState('')
  const [sourceFilter, setSourceFilter] = useState<'all' | 'custom' | 'builtin'>('all')

  // 新建弹窗（500px 轻量化）与编辑弹窗（680px 3-Tab）
  const [createOpen, setCreateOpen] = useState(false)
  const [editorOpen, setEditorOpen] = useState(false)
  const [editingBot, setEditingBot] = useState<BotProfile | null>(null)
  const [editTab, setEditTab] = useState<EditTabKey>('basic')
  const [activePicker, setActivePicker] = useState<ActivePicker>(null)
  const [form, setForm] = useState<BotFormState>(EMPTY_FORM)
  const [initialFormSnapshot, setInitialFormSnapshot] = useState<string>('')
  const [saving, setSaving] = useState(false)
  const [formError, setFormError] = useState('')

  // 删除确认弹窗（禁止 window.confirm）
  const [deleteTarget, setDeleteTarget] = useState<BotProfile | null>(null)
  const [deleting, setDeleting] = useState(false)
  const [deleteError, setDeleteError] = useState('')

  useEffect(() => {
    if (externalBots) {
      setBots(externalBots)
      setLoading(false)
    }
  }, [externalBots])

  const loadBots = useCallback(async () => {
    setLoading(true)
    setError('')
    try {
      const list = await listBotsApi()
      setBots(list)
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setLoading(false)
    }
  }, [])

  const loadOptions = useCallback(async () => {
    setOptionsLoading(true)
    try {
      const next = await fetchBotOptionsApi()
      setOptions(next)
    } finally {
      setOptionsLoading(false)
    }
  }, [])

  useEffect(() => {
    if (!externalBots || externalBots.length === 0) {
      void loadBots()
    }
  }, [externalBots, loadBots])

  useEffect(() => {
    void loadOptions()
  }, [loadOptions])

  // 当异步拉取到 models 列表后，若当前编辑的 modelId 不在列表中且非空，自动保持自定义模式
  useEffect(() => {
    if (!editorOpen && !createOpen) return
    setForm((prev) => {
      if (!prev.modelId) return prev
      const inList = options.models.some((m) => m.id === prev.modelId)
      if (!inList && !prev.customModelMode) {
        return { ...prev, customModelMode: true }
      }
      return prev
    })
  }, [editorOpen, createOpen, options.models])

  // Esc 分层关闭：子选择器弹窗 > 删除确认弹窗 > 编辑/新建主弹窗
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      if (activePicker) {
        e.preventDefault()
        setActivePicker(null)
        return
      }
      if (deleteTarget && !deleting) {
        e.preventDefault()
        setDeleteTarget(null)
        return
      }
      if (editorOpen && !saving) {
        e.preventDefault()
        setEditorOpen(false)
        return
      }
      if (createOpen && !saving) {
        e.preventDefault()
        setCreateOpen(false)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [activePicker, deleteTarget, deleting, editorOpen, createOpen, saving])

  const flashNotice = (msg: string) => {
    setNotice(msg)
    window.setTimeout(() => {
      setNotice((cur) => (cur === msg ? '' : cur))
    }, 3200)
  }

  const filteredBots = useMemo(() => {
    const q = query.trim().toLowerCase()
    return bots.filter((b) => {
      if (sourceFilter !== 'all' && b.source !== sourceFilter) return false
      if (!q) return true
      return (
        b.name.toLowerCase().includes(q) ||
        b.id.toLowerCase().includes(q) ||
        (b.description || '').toLowerCase().includes(q) ||
        (b.soul || '').toLowerCase().includes(q) ||
        (b.modelId || '').toLowerCase().includes(q)
      )
    })
  }, [bots, query, sourceFilter])

  const counts = useMemo(() => {
    let builtin = 0
    let custom = 0
    for (const b of bots) {
      if (b.source === 'builtin') builtin += 1
      else custom += 1
    }
    return { total: bots.length, builtin, custom }
  }, [bots])

  // 合并可用技能与存量自定义技能（兼容旧数据，防止编辑时丢失）
  const mergedSkills = useMemo<BotSkillOption[]>(() => {
    const map = new Map<string, BotSkillOption>()
    for (const s of options.skills) {
      map.set(s.id, s)
    }
    for (const id of form.skillIds) {
      if (id && id !== '*' && !map.has(id)) {
        map.set(id, { id, name: id, description: '已配置的自定义技能 ID' })
      }
    }
    return Array.from(map.values())
  }, [options.skills, form.skillIds])

  const mergedMcps = useMemo<BotMcpServerOption[]>(() => {
    const map = new Map<string, BotMcpServerOption>()
    for (const m of options.mcpServers) {
      map.set(m.id, m)
    }
    for (const id of form.mcpServerIds) {
      if (id && !map.has(id)) {
        map.set(id, { id, name: id, status: 'offline' })
      }
    }
    return Array.from(map.values())
  }, [options.mcpServers, form.mcpServerIds])

  const mergedKbs = useMemo<BotKnowledgeBaseOption[]>(() => {
    const map = new Map<string, BotKnowledgeBaseOption>()
    for (const kb of options.knowledgeBases) {
      map.set(kb.id, kb)
    }
    for (const id of form.knowledgeBaseIds) {
      if (id && !map.has(id)) {
        map.set(id, { id, name: id })
      }
    }
    return Array.from(map.values())
  }, [options.knowledgeBases, form.knowledgeBaseIds])

  const skillMap = useMemo(() => new Map(mergedSkills.map((s) => [s.id, s])), [mergedSkills])
  const mcpMap = useMemo(() => new Map(mergedMcps.map((m) => [m.id, m])), [mergedMcps])
  const kbMap = useMemo(() => new Map(mergedKbs.map((k) => [k.id, k])), [mergedKbs])

  const openCreateModal = () => {
    setEditingBot(null)
    setForm(EMPTY_FORM)
    setFormError('')
    setEditorOpen(false)
    setActivePicker(null)
    setCreateOpen(true)
    void loadOptions()
  }

  const openEditModal = (bot: BotProfile, initialTab: EditTabKey = 'basic') => {
    const modelId = bot.modelId || ''
    const hasCustomModel = Boolean(modelId && !options.models.some((m) => m.id === modelId))
    const kbIds = Array.isArray(bot.knowledgeBaseIds)
      ? [...bot.knowledgeBaseIds]
      : bot.defaultKbId
        ? [bot.defaultKbId]
        : []
    const nextForm: BotFormState = {
      name: bot.name || '',
      description: bot.description || '',
      soul: bot.soul || '',
      modelId,
      customModelMode: hasCustomModel,
      skillIds: Array.isArray(bot.skillIds) ? [...bot.skillIds] : [],
      mcpServerIds: Array.isArray(bot.mcpServerIds) ? [...bot.mcpServerIds] : [],
      knowledgeBaseIds: kbIds,
      workspaceMode: bot.workspaceMode || 'inherit',
      memoryEnabled: bot.memoryEnabled !== false,
    }
    setEditingBot(bot)
    setForm(nextForm)
    setInitialFormSnapshot(serializeComparableForm(nextForm))
    setEditTab(initialTab)
    setActivePicker(null)
    setFormError('')
    setCreateOpen(false)
    setEditorOpen(true)
    void loadOptions()
  }

  const handleCreate = async (openCapabilitiesAfter: boolean) => {
    const name = form.name.trim()
    if (!name) {
      setFormError('请填写机器人名称')
      return
    }
    setSaving(true)
    setFormError('')
    try {
      const payload: BotUpsertPayload = {
        name,
        description: form.description.trim(),
        soul: form.soul.trim(),
        modelId: form.modelId.trim() || undefined,
        workspaceMode: form.workspaceMode,
      }
      const created = await createBotApi(payload)
      setCreateOpen(false)
      await loadBots()
      await onBotsChanged?.()
      if (openCapabilitiesAfter && created) {
        flashNotice(`已创建机器人「${name}」，请继续配置能力`)
        openEditModal(created, 'capabilities')
      } else {
        flashNotice(`已新建机器人「${name}」`)
      }
    } catch (e: unknown) {
      setFormError(e instanceof Error ? e.message : String(e))
    } finally {
      setSaving(false)
    }
  }

  const handleSaveEdit = async () => {
    if (!editingBot) return
    const name = form.name.trim()
    if (!name) {
      setFormError('请填写机器人名称')
      setEditTab('basic')
      return
    }
    setSaving(true)
    setFormError('')
    try {
      const payload: BotUpsertPayload = {
        name,
        description: form.description.trim(),
        soul: form.soul.trim(),
        modelId: form.modelId.trim() || undefined,
        skillIds: form.skillIds,
        mcpServerIds: form.mcpServerIds,
        knowledgeBaseIds: form.knowledgeBaseIds,
        workspaceMode: form.workspaceMode,
        memoryEnabled: form.memoryEnabled,
      }
      await updateBotApi(editingBot.id, payload)
      setEditorOpen(false)
      setActivePicker(null)
      flashNotice('配置已保存并立即生效')
      await loadBots()
      await onBotsChanged?.()
    } catch (e: unknown) {
      setFormError(e instanceof Error ? e.message : String(e))
    } finally {
      setSaving(false)
    }
  }

  const handleConfirmDelete = async () => {
    if (!deleteTarget) return
    setDeleting(true)
    setDeleteError('')
    try {
      await deleteBotApi(deleteTarget.id)
      const removedName = deleteTarget.name
      setDeleteTarget(null)
      flashNotice(`已删除机器人「${removedName}」`)
      await loadBots()
      await onBotsChanged?.()
    } catch (e: unknown) {
      setDeleteError(e instanceof Error ? e.message : String(e))
    } finally {
      setDeleting(false)
    }
  }

  const hasWildcardSkill = form.skillIds.includes('*')
  const selectedSkillIds = hasWildcardSkill
    ? mergedSkills.map((s) => s.id)
    : form.skillIds
  const selectedSkillCount = hasWildcardSkill
    ? mergedSkills.length || 1
    : form.skillIds.length
  const totalCapabilitiesCount =
    selectedSkillCount + form.mcpServerIds.length + form.knowledgeBaseIds.length
  const isEditDirty =
    editorOpen && serializeComparableForm(form) !== initialFormSnapshot

  const renderModelAndWorkspaceFields = () => (
    <>
      <div className="bot-field">
        <div className="bot-field-head-row">
          <span>默认模型</span>
          <button
            type="button"
            className="bot-inline-link-btn"
            onClick={() =>
              setForm((f) => ({
                ...f,
                customModelMode: !f.customModelMode,
                modelId:
                  f.customModelMode && !options.models.some((m) => m.id === f.modelId)
                    ? ''
                    : f.modelId,
              }))
            }
          >
            {form.customModelMode ? '切换为下拉选择' : '自定义模型 ID'}
          </button>
        </div>
        {form.customModelMode ? (
          <input
            type="text"
            value={form.modelId}
            onChange={(e) => setForm((f) => ({ ...f, modelId: e.target.value }))}
            placeholder="输入自定义模型 ID，留空跟随系统默认"
          />
        ) : (
          <select
            className="bot-roster-select"
            value={form.modelId}
            onChange={(e) => {
              const val = e.target.value
              if (val === CUSTOM_MODEL_SENTINEL) {
                setForm((f) => ({ ...f, customModelMode: true }))
              } else {
                setForm((f) => ({ ...f, modelId: val }))
              }
            }}
          >
            <option value="">跟随系统默认模型</option>
            {options.models.map((m) => (
              <option key={m.id} value={m.id}>
                {m.label}
                {m.provider ? ` [${m.provider}]` : ''}
                {m.isDefault ? '（系统默认）' : ''}
              </option>
            ))}
            <option value={CUSTOM_MODEL_SENTINEL}>+ 自定义模型 ID…</option>
          </select>
        )}
      </div>

      <label className="bot-field">
        <span>工作区模式</span>
        <select
          className="bot-roster-select"
          value={form.workspaceMode}
          onChange={(e) =>
            setForm((f) => ({
              ...f,
              workspaceMode: e.target.value as BotWorkspaceMode,
            }))
          }
        >
          {options.workspaceModes.map((mode) => (
            <option key={mode.id} value={mode.id}>
              {mode.label}
            </option>
          ))}
        </select>
        <span className="bot-field-hint">{workspaceModeDescription(form.workspaceMode)}</span>
      </label>
    </>
  )

  return (
    <div className="bot-roster-panel">
      <header className="bot-roster-header">
        <div className="bot-roster-title-wrap">
          <div className="bot-roster-title-row">
            <Bot size={18} className="bot-roster-title-icon" />
            <h2 className="bot-roster-title">机器人管理</h2>
            <span className="bot-roster-count bp2-mono">
              共 {counts.total}（自定义 {counts.custom} · 内置 {counts.builtin}）
            </span>
          </div>
          <p className="bot-roster-subtitle">
            管理全部协作机器人的人设（SOUL）、默认模型、技能、MCP 白名单、知识库、工作区与分层记忆配置；保存后实时同步至群聊与自动化触发器。
          </p>
        </div>

        <div className="bot-roster-actions">
          <button
            type="button"
            className="bp2-btn bp2-btn-ghost"
            onClick={() => {
              void loadBots()
              void loadOptions()
              void onBotsChanged?.()
            }}
            disabled={loading}
            title="刷新机器人列表"
          >
            <RefreshCw size={14} className={loading ? 'bp2-spin' : ''} />
            <span>刷新</span>
          </button>
          <button type="button" className="bp2-btn bp2-btn-primary" onClick={openCreateModal}>
            <Plus size={14} />
            <span>新建机器人</span>
          </button>
        </div>
      </header>

      <div className="bot-roster-toolbar">
        <div className="bot-roster-search">
          <Search size={14} />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="搜索名称、ID、角色定位、SOUL 或模型…"
          />
          {query && (
            <button
              type="button"
              className="bot-roster-search-clear"
              onClick={() => setQuery('')}
              aria-label="清空搜索"
            >
              <X size={13} />
            </button>
          )}
        </div>

        <div className="bot-roster-filter-group" role="group" aria-label="按来源筛选">
          <button
            type="button"
            className={`bot-roster-filter-btn ${sourceFilter === 'all' ? 'is-active' : ''}`}
            onClick={() => setSourceFilter('all')}
          >
            全部 ({counts.total})
          </button>
          <button
            type="button"
            className={`bot-roster-filter-btn ${sourceFilter === 'custom' ? 'is-active' : ''}`}
            onClick={() => setSourceFilter('custom')}
          >
            自定义 ({counts.custom})
          </button>
          <button
            type="button"
            className={`bot-roster-filter-btn ${sourceFilter === 'builtin' ? 'is-active' : ''}`}
            onClick={() => setSourceFilter('builtin')}
          >
            内置 ({counts.builtin})
          </button>
        </div>
      </div>

      {error && (
        <div className="bot-gc-banner is-error" role="alert">
          <span>{error}</span>
          <button type="button" onClick={() => setError('')} aria-label="关闭提示">
            <X size={14} />
          </button>
        </div>
      )}

      {notice && (
        <div className="bot-gc-banner is-info" role="status">
          <span>{notice}</span>
        </div>
      )}

      <div className="bot-roster-body">
        {loading && bots.length === 0 ? (
          <div className="bot-roster-empty">正在加载机器人列表…</div>
        ) : filteredBots.length === 0 ? (
          <div className="bot-roster-empty">
            <p>
              {query || sourceFilter !== 'all'
                ? '没有匹配的机器人'
                : '暂无机器人，点击右上角「新建机器人」开始创建'}
            </p>
          </div>
        ) : (
          <div className="bot-roster-grid">
            {filteredBots.map((bot) => {
              const isBuiltin = bot.source === 'builtin'
              const skills = Array.isArray(bot.skillIds) ? bot.skillIds : []
              const mcps = Array.isArray(bot.mcpServerIds) ? bot.mcpServerIds : []
              const kbCount = Array.isArray(bot.knowledgeBaseIds)
                ? bot.knowledgeBaseIds.length
                : bot.defaultKbId
                  ? 1
                  : 0
              const memEnabled = bot.memoryEnabled !== false
              const wsMode = bot.workspaceMode || 'inherit'
              return (
                <article key={bot.id} className="bot-roster-card">
                  <div className="bot-roster-card-head">
                    <div className="bot-roster-card-id">
                      <span className="bot-roster-avatar" aria-hidden="true">
                        {bot.iconUrl ? (
                          <img src={bot.iconUrl} alt={bot.name} />
                        ) : (
                          avatarChar(bot.name, bot.id)
                        )}
                      </span>
                      <div className="bot-roster-card-titles">
                        <div className="bot-roster-card-name-row">
                          <h3 className="bot-roster-card-name">{bot.name}</h3>
                          <span
                            className={`bot-roster-source-badge ${isBuiltin ? 'is-builtin' : 'is-custom'}`}
                          >
                            {isBuiltin ? <Shield size={11} /> : <Sparkles size={11} />}
                            <span>{isBuiltin ? '内置' : '自定义'}</span>
                          </span>
                        </div>
                        <span className="bot-roster-card-code bp2-mono">{bot.id}</span>
                      </div>
                    </div>

                    <div className="bot-roster-card-ops">
                      {onOpenBotSession && (
                        <button
                          type="button"
                          className="bp2-btn bp2-btn-sm bp2-btn-ghost"
                          onClick={() => onOpenBotSession(bot)}
                          title={`打开「${bot.name}」的 1v1 私聊与全部会话`}
                        >
                          <MessageSquare size={12} />
                          <span>会话 / 私聊</span>
                        </button>
                      )}
                      {onOpenMemory && (
                        <button
                          type="button"
                          className="bp2-btn bp2-btn-sm bp2-btn-ghost"
                          onClick={() => onOpenMemory(bot.id)}
                          title={`打开「${bot.name}」的分层记忆`}
                        >
                          <Brain size={12} />
                          <span>分层记忆</span>
                        </button>
                      )}
                      <button
                        type="button"
                        className="bp2-btn bp2-btn-sm bp2-btn-ghost"
                        onClick={() => openEditModal(bot)}
                        title={isBuiltin ? '查看 / 编辑机器人配置' : '编辑机器人'}
                      >
                        <Pencil size={12} />
                        <span>编辑</span>
                      </button>
                      <button
                        type="button"
                        className="bp2-btn bp2-btn-sm bp2-btn-danger"
                        disabled={isBuiltin}
                        onClick={() => {
                          if (!isBuiltin) {
                            setDeleteError('')
                            setDeleteTarget(bot)
                          }
                        }}
                        title={isBuiltin ? '内置机器人不可删除' : `删除机器人「${bot.name}」`}
                      >
                        <Trash2 size={12} />
                        <span>删除</span>
                      </button>
                    </div>
                  </div>

                  <p className="bot-roster-card-desc">
                    {bot.description || '暂无角色定位描述'}
                  </p>

                  {bot.soul && (
                    <div className="bot-roster-soul-preview" title={bot.soul}>
                      {bot.soul}
                    </div>
                  )}

                  <div className="bot-roster-meta">
                    <span className="bot-roster-meta-chip" title="默认模型">
                      <Cpu size={11} />
                      <span className="bp2-mono">{bot.modelId || '沿用全局默认模型'}</span>
                    </span>
                    <span className="bot-roster-meta-chip" title="技能列表">
                      <Wrench size={11} />
                      <span>
                        {skills.length === 0
                          ? '无指定技能'
                          : skills.includes('*')
                            ? '全部已安装技能 (*)'
                            : `${skills.length} 项技能`}
                      </span>
                    </span>
                    <span className="bot-roster-meta-chip" title="MCP 白名单">
                      <Server size={11} />
                      <span>{mcps.length === 0 ? '未限定 MCP' : `${mcps.length} 个 MCP`}</span>
                    </span>
                    <span className="bot-roster-meta-chip" title="绑定知识库">
                      <BookOpen size={11} />
                      <span>{kbCount === 0 ? '未绑定知识库' : `${kbCount} 个知识库`}</span>
                    </span>
                    <span className="bot-roster-meta-chip" title={`工作区模式：${wsMode}`}>
                      <FolderGit2 size={11} />
                      <span>{workspaceModeShortLabel(wsMode)}</span>
                    </span>
                    <span
                      className={`bot-roster-meta-chip ${memEnabled ? 'is-ok' : 'is-muted'}`}
                      title="分层记忆状态"
                    >
                      <Brain size={11} />
                      <span>{memEnabled ? '记忆已开启' : '记忆已关闭'}</span>
                    </span>
                  </div>
                </article>
              )
            })}
          </div>
        )}
      </div>

      {/* ====================================================================
       * 1. 新建机器人弹窗（500px 居中轻量化，仅基础信息 + 模型 + 工作区 + SOUL）
       * ==================================================================== */}
      {createOpen && (
        <div
          className="bot-modal-backdrop"
          role="presentation"
          onClick={() => {
            if (!saving) setCreateOpen(false)
          }}
        >
          <div
            className="bot-modal bot-create-modal"
            style={{ width: 500 }}
            role="dialog"
            aria-modal="true"
            aria-label="新建机器人"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="bot-modal-head">
              <h3>新建机器人</h3>
              <button
                type="button"
                className="bot-icon-btn"
                disabled={saving}
                onClick={() => setCreateOpen(false)}
                aria-label="关闭"
              >
                <X size={16} />
              </button>
            </div>

            <div className="bot-create-modal-body">
              <label className="bot-field">
                <span>机器人名称 *</span>
                <input
                  type="text"
                  value={form.name}
                  onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))}
                  placeholder="例如：分镜质检官"
                  autoFocus
                />
              </label>

              <label className="bot-field">
                <span>角色简介（Description）</span>
                <input
                  type="text"
                  value={form.description}
                  onChange={(e) => setForm((f) => ({ ...f, description: e.target.value }))}
                  placeholder="一句话说明职责，用于群聊成员栏展示"
                />
              </label>

              {renderModelAndWorkspaceFields()}

              <label className="bot-field">
                <span>角色设定（SOUL）</span>
                <textarea
                  rows={5}
                  value={form.soul}
                  onChange={(e) => setForm((f) => ({ ...f, soul: e.target.value }))}
                  placeholder="定义机器人的身份、思考框架、输出风格与边界约束…"
                />
              </label>

              {formError && <div className="bot-form-error">{formError}</div>}
            </div>

            <div className="bot-create-modal-foot">
              <span className="bot-create-hint">
                技能、MCP、知识库与记忆可在创建后编辑维护
              </span>
              <div className="bot-create-foot-actions">
                <button
                  type="button"
                  className="bp2-btn bp2-btn-ghost"
                  disabled={saving}
                  onClick={() => setCreateOpen(false)}
                >
                  取消
                </button>
                <button
                  type="button"
                  className="bp2-btn"
                  disabled={saving}
                  onClick={() => void handleCreate(false)}
                >
                  {saving ? '创建中…' : '创建'}
                </button>
                <button
                  type="button"
                  className="bp2-btn bp2-btn-primary"
                  disabled={saving}
                  onClick={() => void handleCreate(true)}
                >
                  {saving ? '创建中…' : '创建并配置能力'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ====================================================================
       * 2. 编辑机器人弹窗（680px，最大高 86vh，3-Tab 分组）
       * ==================================================================== */}
      {editorOpen && editingBot && (
        <div
          className="bot-modal-backdrop"
          role="presentation"
          onClick={() => {
            if (!saving && !activePicker) setEditorOpen(false)
          }}
        >
          <div
            className="bot-modal bot-editor-modal"
            style={{ width: 680 }}
            role="dialog"
            aria-modal="true"
            aria-label={`编辑机器人：${editingBot.name}`}
            onClick={(e) => e.stopPropagation()}
          >
            {/* 头部 52px */}
            <div className="bot-editor-head">
              <div className="bot-editor-head-left">
                <span className="bot-editor-avatar" aria-hidden="true">
                  {editingBot.iconUrl ? (
                    <img src={editingBot.iconUrl} alt={editingBot.name} />
                  ) : (
                    avatarChar(editingBot.name, editingBot.id)
                  )}
                </span>
                <h3 className="bot-editor-title">编辑机器人：{editingBot.name}</h3>
                <span className="bot-editor-live-badge">保存即动态生效</span>
              </div>
              <button
                type="button"
                className="bot-icon-btn"
                disabled={saving}
                onClick={() => setEditorOpen(false)}
                aria-label="关闭编辑弹窗"
              >
                <X size={16} />
              </button>
            </div>

            {/* 顶部 3-Tab 导航 40px */}
            <div className="bot-editor-tabs" role="tablist" aria-label="机器人配置分组">
              <button
                type="button"
                role="tab"
                aria-selected={editTab === 'basic'}
                className={`bot-editor-tab ${editTab === 'basic' ? 'is-active' : ''}`}
                onClick={() => setEditTab('basic')}
              >
                <span>基础与运行</span>
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={editTab === 'capabilities'}
                className={`bot-editor-tab ${editTab === 'capabilities' ? 'is-active' : ''}`}
                onClick={() => setEditTab('capabilities')}
              >
                <span>能力扩展</span>
                <span className="bot-editor-tab-count bp2-mono">{totalCapabilitiesCount}</span>
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={editTab === 'memory'}
                className={`bot-editor-tab ${editTab === 'memory' ? 'is-active' : ''}`}
                onClick={() => setEditTab('memory')}
              >
                <span>分层记忆</span>
                <span
                  className={`bot-editor-mem-dot ${form.memoryEnabled ? 'is-on' : 'is-off'}`}
                  aria-label={form.memoryEnabled ? '记忆已开启' : '记忆已关闭'}
                />
              </button>
            </div>

            {/* 主体内容区 */}
            <div className="bot-editor-body">
              {editTab === 'basic' && (
                <div className="bot-editor-pane">
                  {editingBot.source === 'builtin' && (
                    <div className="bot-roster-builtin-hint">
                      <Shield size={13} />
                      <span>
                        当前为内置机器人，部分底层标识不可删除；如需完全定制建议新建自定义机器人。
                      </span>
                    </div>
                  )}

                  <label className="bot-field">
                    <span>机器人名称 *</span>
                    <input
                      type="text"
                      value={form.name}
                      onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))}
                      placeholder="例如：分镜质检官"
                    />
                  </label>

                  <label className="bot-field">
                    <span>角色简介（Description）</span>
                    <input
                      type="text"
                      value={form.description}
                      onChange={(e) => setForm((f) => ({ ...f, description: e.target.value }))}
                      placeholder="一句话说明该机器人负责的职责与擅长领域"
                    />
                  </label>

                  {renderModelAndWorkspaceFields()}

                  <label className="bot-field">
                    <span>角色设定（SOUL）</span>
                    <textarea
                      rows={5}
                      value={form.soul}
                      onChange={(e) => setForm((f) => ({ ...f, soul: e.target.value }))}
                      placeholder="定义机器人的身份、思考框架、输出风格与边界约束…"
                    />
                  </label>
                </div>
              )}

              {editTab === 'capabilities' && (
                <div className="bot-editor-pane bot-cap-cards">
                  {/* 卡片 1：技能 Skills */}
                  <section className="bot-cap-card">
                    <div className="bot-cap-card-head">
                      <div className="bot-cap-card-title-row">
                        <Wrench size={14} className="bot-cap-card-icon" />
                        <h4>技能 Skills</h4>
                        <span className="bot-cap-count bp2-mono">
                          {hasWildcardSkill ? '已选全部 (*)' : `已选 ${selectedSkillCount}`}
                        </span>
                      </div>
                      <button
                        type="button"
                        className="bp2-btn bp2-btn-sm"
                        onClick={() => setActivePicker('skills')}
                      >
                        <SlidersHorizontal size={12} />
                        <span>选择 / 管理</span>
                      </button>
                    </div>
                    <div className="bot-cap-card-body">
                      {selectedSkillIds.length === 0 ? (
                        <span className="bot-cap-empty">暂未绑定技能，点击右侧按钮添加</span>
                      ) : (
                        <div className="bot-cap-chip-list">
                          {selectedSkillIds.map((id) => {
                            const item = skillMap.get(id)
                            return (
                              <span key={id} className="bot-cap-chip">
                                <span className="bot-cap-chip-label">{item?.name || id}</span>
                                <button
                                  type="button"
                                  className="bot-cap-chip-remove"
                                  onClick={() =>
                                    setForm((f) => {
                                      if (f.skillIds.includes('*')) {
                                        return {
                                          ...f,
                                          skillIds: mergedSkills
                                            .map((s) => s.id)
                                            .filter((x) => x !== id),
                                        }
                                      }
                                      return {
                                        ...f,
                                        skillIds: f.skillIds.filter((x) => x !== id),
                                      }
                                    })
                                  }
                                  aria-label={`移除技能 ${item?.name || id}`}
                                >
                                  <X size={11} />
                                </button>
                              </span>
                            )
                          })}
                        </div>
                      )}
                    </div>
                  </section>

                  {/* 卡片 2：MCP 服务 */}
                  <section className="bot-cap-card">
                    <div className="bot-cap-card-head">
                      <div className="bot-cap-card-title-row">
                        <Server size={14} className="bot-cap-card-icon" />
                        <h4>MCP 服务</h4>
                        <span className="bot-cap-count bp2-mono">
                          已选 {form.mcpServerIds.length}
                        </span>
                      </div>
                      <button
                        type="button"
                        className="bp2-btn bp2-btn-sm"
                        onClick={() => setActivePicker('mcps')}
                      >
                        <SlidersHorizontal size={12} />
                        <span>选择 / 管理</span>
                      </button>
                    </div>
                    <div className="bot-cap-card-body">
                      {form.mcpServerIds.length === 0 ? (
                        <span className="bot-cap-empty">暂未绑定 MCP 服务，点击右侧按钮添加</span>
                      ) : (
                        <div className="bot-cap-chip-list">
                          {form.mcpServerIds.map((id) => {
                            const item = mcpMap.get(id)
                            return (
                              <span key={id} className="bot-cap-chip">
                                <span className="bot-cap-chip-label">{item?.name || id}</span>
                                <button
                                  type="button"
                                  className="bot-cap-chip-remove"
                                  onClick={() =>
                                    setForm((f) => ({
                                      ...f,
                                      mcpServerIds: f.mcpServerIds.filter((x) => x !== id),
                                    }))
                                  }
                                  aria-label={`移除 MCP ${item?.name || id}`}
                                >
                                  <X size={11} />
                                </button>
                              </span>
                            )
                          })}
                        </div>
                      )}
                    </div>
                  </section>

                  {/* 卡片 3：绑定知识库 */}
                  <section className="bot-cap-card">
                    <div className="bot-cap-card-head">
                      <div className="bot-cap-card-title-row">
                        <BookOpen size={14} className="bot-cap-card-icon" />
                        <h4>绑定知识库</h4>
                        <span className="bot-cap-count bp2-mono">
                          已选 {form.knowledgeBaseIds.length}
                        </span>
                      </div>
                      <button
                        type="button"
                        className="bp2-btn bp2-btn-sm"
                        onClick={() => setActivePicker('kbs')}
                      >
                        <SlidersHorizontal size={12} />
                        <span>选择 / 管理</span>
                      </button>
                    </div>
                    <div className="bot-cap-card-body">
                      {form.knowledgeBaseIds.length === 0 ? (
                        <span className="bot-cap-empty">暂未绑定知识库，点击右侧按钮添加</span>
                      ) : (
                        <div className="bot-cap-chip-list">
                          {form.knowledgeBaseIds.map((id) => {
                            const item = kbMap.get(id)
                            return (
                              <span key={id} className="bot-cap-chip">
                                <span className="bot-cap-chip-label">{item?.name || id}</span>
                                <button
                                  type="button"
                                  className="bot-cap-chip-remove"
                                  onClick={() =>
                                    setForm((f) => ({
                                      ...f,
                                      knowledgeBaseIds: f.knowledgeBaseIds.filter((x) => x !== id),
                                    }))
                                  }
                                  aria-label={`移除知识库 ${item?.name || id}`}
                                >
                                  <X size={11} />
                                </button>
                              </span>
                            )
                          })}
                        </div>
                      )}
                    </div>
                  </section>
                </div>
              )}

              {editTab === 'memory' && (
                <BotEditorMemoryTab
                  botId={editingBot.id}
                  memoryEnabled={form.memoryEnabled}
                  onToggleMemoryEnabled={(enabled) =>
                    setForm((f) => ({ ...f, memoryEnabled: enabled }))
                  }
                  onOpenMemory={
                    onOpenMemory
                      ? (id) => {
                          setEditorOpen(false)
                          onOpenMemory(id)
                        }
                      : undefined
                  }
                />
              )}

              {formError && <div className="bot-form-error">{formError}</div>}
            </div>

            {/* 底部吸底操作栏 54px */}
            <div className="bot-editor-foot">
              <div className="bot-editor-dirty-hint">
                {isEditDirty && (
                  <>
                    <span className="bot-editor-dirty-dot" aria-hidden="true" />
                    <span>有未保存的更改</span>
                  </>
                )}
              </div>
              <div className="bot-editor-foot-actions">
                <button
                  type="button"
                  className="bp2-btn bp2-btn-ghost"
                  disabled={saving}
                  onClick={() => setEditorOpen(false)}
                >
                  取消
                </button>
                <button
                  type="button"
                  className="bp2-btn bp2-btn-primary"
                  disabled={saving}
                  onClick={() => void handleSaveEdit()}
                >
                  {saving ? '保存中…' : '保存配置'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* 三大能力选择器子弹窗（z-index: 80） */}
      <SkillPickerModal
        open={activePicker === 'skills'}
        skills={mergedSkills}
        selectedIds={form.skillIds}
        loading={optionsLoading}
        onConfirm={(nextIds) => {
          setForm((f) => ({ ...f, skillIds: nextIds }))
          setActivePicker(null)
        }}
        onClose={() => setActivePicker(null)}
      />
      <McpPickerModal
        open={activePicker === 'mcps'}
        servers={mergedMcps}
        selectedIds={form.mcpServerIds}
        loading={optionsLoading}
        onConfirm={(nextIds) => {
          setForm((f) => ({ ...f, mcpServerIds: nextIds }))
          setActivePicker(null)
        }}
        onClose={() => setActivePicker(null)}
      />
      <KnowledgeBasePickerModal
        open={activePicker === 'kbs'}
        knowledgeBases={mergedKbs}
        selectedIds={form.knowledgeBaseIds}
        loading={optionsLoading}
        onConfirm={(nextIds) => {
          setForm((f) => ({ ...f, knowledgeBaseIds: nextIds }))
          setActivePicker(null)
        }}
        onClose={() => setActivePicker(null)}
      />

      {/* 删除自定义机器人确认弹窗 */}
      {deleteTarget && (
        <div
          className="bot-modal-backdrop"
          role="presentation"
          onClick={() => {
            if (!deleting) setDeleteTarget(null)
          }}
        >
          <div
            className="bot-modal"
            style={{ width: 420 }}
            role="dialog"
            aria-modal="true"
            aria-label="确认删除机器人"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="bot-modal-head">
              <h3>确认删除机器人</h3>
              <button
                type="button"
                className="bot-icon-btn"
                disabled={deleting}
                onClick={() => setDeleteTarget(null)}
                aria-label="关闭"
              >
                <X size={16} />
              </button>
            </div>
            <div className="bot-modal-body">
              <p className="bot-confirm-text">
                确定要删除自定义机器人 <strong>{deleteTarget.name}</strong>（
                <span className="bp2-mono">{deleteTarget.id}</span>）吗？此操作不可撤销。
              </p>
              {deleteError && <div className="bot-form-error">{deleteError}</div>}
            </div>
            <div className="bot-modal-foot">
              <button
                type="button"
                className="bp2-btn bp2-btn-ghost"
                disabled={deleting}
                onClick={() => setDeleteTarget(null)}
              >
                取消
              </button>
              <button
                type="button"
                className="bp2-btn bp2-btn-danger"
                disabled={deleting}
                onClick={() => void handleConfirmDelete()}
              >
                <Trash2 size={13} />
                <span>{deleting ? '删除中…' : '确认删除'}</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
