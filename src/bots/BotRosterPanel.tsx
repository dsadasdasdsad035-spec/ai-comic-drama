import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  Bot,
  Cpu,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  Server,
  Shield,
  Sparkles,
  Trash2,
  Wrench,
  X,
} from 'lucide-react'
import { createBotApi, deleteBotApi, listBotsApi, updateBotApi } from './botP1Api'
import type { BotProfile, BotUpsertPayload } from './botP1Types'

function parseListInput(raw: string): string[] {
  return raw
    .split(/[\n,，]+/)
    .map((s) => s.trim())
    .filter(Boolean)
}

function formatListInput(list?: string[]): string {
  if (!Array.isArray(list) || list.length === 0) return ''
  return list.join(', ')
}

function avatarChar(name?: string, id?: string): string {
  const s = String(name || id || '?').trim()
  return s ? s.slice(0, 1).toUpperCase() : '?'
}

export interface BotRosterPanelProps {
  /** 父级传入的 Bot 列表（可选，传入时同步展示并支持主动刷新） */
  bots?: BotProfile[]
  /** 增删改保存后通知父级刷新全局 Bot 列表 */
  onBotsChanged?: () => void | Promise<void>
}

interface BotFormState {
  name: string
  description: string
  soul: string
  modelId: string
  skillIdsText: string
  mcpServerIdsText: string
}

const EMPTY_FORM: BotFormState = {
  name: '',
  description: '',
  soul: '',
  modelId: '',
  skillIdsText: '',
  mcpServerIdsText: '',
}

export default function BotRosterPanel({ bots: externalBots, onBotsChanged }: BotRosterPanelProps) {
  const [bots, setBots] = useState<BotProfile[]>(externalBots || [])
  const [loading, setLoading] = useState(!externalBots || externalBots.length === 0)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')

  // 搜索与来源过滤
  const [query, setQuery] = useState('')
  const [sourceFilter, setSourceFilter] = useState<'all' | 'custom' | 'builtin'>('all')

  // 新增 / 编辑弹窗
  const [editorOpen, setEditorOpen] = useState(false)
  const [editingBot, setEditingBot] = useState<BotProfile | null>(null)
  const [form, setForm] = useState<BotFormState>(EMPTY_FORM)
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

  useEffect(() => {
    if (!externalBots || externalBots.length === 0) {
      void loadBots()
    }
  }, [externalBots, loadBots])

  // Esc 关闭弹窗
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      if (deleteTarget && !deleting) {
        setDeleteTarget(null)
        return
      }
      if (editorOpen && !saving) {
        setEditorOpen(false)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [deleteTarget, deleting, editorOpen, saving])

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

  const openCreateModal = () => {
    setEditingBot(null)
    setForm(EMPTY_FORM)
    setFormError('')
    setEditorOpen(true)
  }

  const openEditModal = (bot: BotProfile) => {
    setEditingBot(bot)
    setForm({
      name: bot.name || '',
      description: bot.description || '',
      soul: bot.soul || '',
      modelId: bot.modelId || '',
      skillIdsText: formatListInput(bot.skillIds),
      mcpServerIdsText: formatListInput(bot.mcpServerIds),
    })
    setFormError('')
    setEditorOpen(true)
  }

  const handleSave = async () => {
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
        skillIds: parseListInput(form.skillIdsText),
        mcpServerIds: parseListInput(form.mcpServerIdsText),
      }
      if (editingBot) {
        await updateBotApi(editingBot.id, payload)
        flashNotice(`已更新机器人「${name}」`)
      } else {
        await createBotApi(payload)
        flashNotice(`已新建机器人「${name}」`)
      }
      setEditorOpen(false)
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
            管理全部协作机器人的人设（SOUL）、默认模型、技能与 MCP 白名单；保存后实时同步至群聊与自动化触发器。
          </p>
        </div>

        <div className="bot-roster-actions">
          <button
            type="button"
            className="bp2-btn bp2-btn-ghost"
            onClick={() => {
              void loadBots()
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
            <button type="button" className="bot-roster-search-clear" onClick={() => setQuery('')} aria-label="清空搜索">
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
            <p>{query || sourceFilter !== 'all' ? '没有匹配的机器人' : '暂无机器人，点击右上角「新建机器人」开始创建'}</p>
          </div>
        ) : (
          <div className="bot-roster-grid">
            {filteredBots.map((bot) => {
              const isBuiltin = bot.source === 'builtin'
              const skills = Array.isArray(bot.skillIds) ? bot.skillIds : []
              const mcps = Array.isArray(bot.mcpServerIds) ? bot.mcpServerIds : []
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
                  </div>
                </article>
              )
            })}
          </div>
        )}
      </div>

      {/* 新增 / 编辑机器人弹窗 */}
      {editorOpen && (
        <div
          className="bot-modal-backdrop"
          role="presentation"
          onClick={() => {
            if (!saving) setEditorOpen(false)
          }}
        >
          <div
            className="bot-modal"
            style={{ width: 560 }}
            role="dialog"
            aria-modal="true"
            aria-label={editingBot ? `编辑机器人：${editingBot.name}` : '新建机器人'}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="bot-modal-head">
              <h3>{editingBot ? `编辑机器人 · ${editingBot.name}` : '新建自定义机器人'}</h3>
              <button
                type="button"
                className="bot-icon-btn"
                disabled={saving}
                onClick={() => setEditorOpen(false)}
                aria-label="关闭"
              >
                <X size={16} />
              </button>
            </div>

            <div className="bot-modal-body">
              {editingBot?.source === 'builtin' && (
                <div className="bot-roster-builtin-hint">
                  <Shield size={13} />
                  <span>当前为内置机器人，部分底层标识不可删除；如需完全定制建议新建自定义机器人。</span>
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
                <span>角色定位 / 简介</span>
                <input
                  type="text"
                  value={form.description}
                  onChange={(e) => setForm((f) => ({ ...f, description: e.target.value }))}
                  placeholder="一句话说明该机器人负责的职责与擅长领域"
                />
              </label>

              <label className="bot-field">
                <span>SOUL 提示词（人设与行为准则）</span>
                <textarea
                  rows={5}
                  value={form.soul}
                  onChange={(e) => setForm((f) => ({ ...f, soul: e.target.value }))}
                  placeholder="定义机器人的身份、思考框架、输出风格与边界约束…"
                />
              </label>

              <label className="bot-field">
                <span>默认模型 ID（留空沿用全局默认）</span>
                <input
                  type="text"
                  value={form.modelId}
                  onChange={(e) => setForm((f) => ({ ...f, modelId: e.target.value }))}
                  placeholder="例如：gemini-2.5-pro / claude-sonnet-4"
                />
              </label>

              <div className="bot-roster-form-row">
                <label className="bot-field">
                  <span>技能列表（逗号分隔，填 * 表示全部）</span>
                  <input
                    type="text"
                    value={form.skillIdsText}
                    onChange={(e) => setForm((f) => ({ ...f, skillIdsText: e.target.value }))}
                    placeholder="例如：* 或 script-review, storyboard"
                  />
                </label>

                <label className="bot-field">
                  <span>MCP 白名单（逗号分隔 Server ID）</span>
                  <input
                    type="text"
                    value={form.mcpServerIdsText}
                    onChange={(e) => setForm((f) => ({ ...f, mcpServerIdsText: e.target.value }))}
                    placeholder="例如：mcp-filesystem, mcp-notion"
                  />
                </label>
              </div>

              {formError && <div className="bot-form-error">{formError}</div>}
            </div>

            <div className="bot-modal-foot">
              <button
                type="button"
                className="bot-btn-ghost"
                disabled={saving}
                onClick={() => setEditorOpen(false)}
              >
                取消
              </button>
              <button
                type="button"
                className="bot-btn-accent"
                disabled={saving}
                onClick={() => void handleSave()}
              >
                {saving ? '保存中…' : editingBot ? '保存修改' : '创建机器人'}
              </button>
            </div>
          </div>
        </div>
      )}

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
                className="bot-btn-ghost"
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
