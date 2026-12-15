window.__ModuleLoader__.load({id:`dsh-plugin-bots-ui`,factory:require=>{var module={exports:{}};var exports=module.exports;Object.defineProperty(exports,Symbol.toStringTag,{value:`Module`});const React=require("react");

const SLOT_NAMES = [`conversation.session.header.actions`, `conversation.hero.options`]
const PLUGIN_ID = `dsh-plugin-bots-ui`

const CSS = `
.bot-pick{display:inline-flex;align-items:center;gap:6px;max-width:340px}
.bot-pick-select{appearance:none;border:1px solid var(--dsw-alias-border, rgba(128,128,128,.28));background:transparent;color:inherit;font:inherit;font-size:12px;line-height:20px;border-radius:6px;padding:2px 22px 2px 8px;max-width:180px;cursor:pointer;background-image:linear-gradient(45deg,transparent 50%,currentColor 50%),linear-gradient(135deg,currentColor 50%,transparent 50%);background-position:calc(100% - 13px) 9px,calc(100% - 8px) 9px;background-size:5px 5px,5px 5px;background-repeat:no-repeat}
.bot-pick-btn{border:1px solid var(--dsw-alias-border, rgba(128,128,128,.28));background:transparent;color:inherit;font:inherit;font-size:12px;line-height:20px;border-radius:6px;padding:2px 8px;cursor:pointer;white-space:nowrap}
.bot-pick-btn:hover{background:rgba(128,128,128,.12)}
.bot-modal-mask{position:fixed;inset:0;background:rgba(0,0,0,.45);z-index:9999;display:flex;align-items:center;justify-content:center}
.bot-modal{width:560px;max-width:92vw;max-height:84vh;overflow:auto;background:var(--dsw-alias-bg-primary, #18181b);color:var(--dsw-alias-label-primary, #f4f4f5);border:1px solid var(--dsw-alias-border, rgba(128,128,128,.28));border-radius:12px;padding:16px;display:flex;flex-direction:column;gap:10px;font-size:13px}
.bot-modal h3{margin:0;font-size:15px}
.bot-modal label{display:flex;flex-direction:column;gap:4px;font-size:12px}
.bot-modal input,.bot-modal textarea,.bot-modal select{border:1px solid var(--dsw-alias-border, rgba(128,128,128,.32));background:transparent;color:inherit;border-radius:6px;padding:6px 8px;font:inherit}
.bot-modal-row{display:flex;gap:8px;align-items:center;flex-wrap:wrap}
.bot-modal-actions{display:flex;justify-content:flex-end;gap:8px;margin-top:6px}
.bot-chip{display:inline-flex;align-items:center;gap:4px;padding:2px 6px;border-radius:6px;border:1px solid var(--dsw-alias-border, rgba(128,128,128,.28));font-size:11px;cursor:pointer}
`

if (typeof document !== `undefined`) {
  const tagId = `${PLUGIN_ID}/bots.css`
  if (document.querySelector(`style[data-plugin-css=${JSON.stringify(tagId)}]`) === null) {
    const tag = document.createElement(`style`)
    tag.dataset.plugin = PLUGIN_ID
    tag.dataset.pluginCss = tagId
    tag.textContent = CSS
    document.head.append(tag)
  }
}

async function callApi(path, init) {
  const res = await fetch(path, { credentials: `include`, ...(init || {}) })
  let body = null
  try {
    body = await res.json()
  } catch (_e) {
    body = null
  }
  return { ok: res.ok, status: res.status, body }
}

function BotPicker({ sessionId }) {
  const [bots, setBots] = React.useState([])
  const [templates, setTemplates] = React.useState([])
  const [mcpServers, setMcpServers] = React.useState([])
  const [picked, setPicked] = React.useState(``)
  const [busy, setBusy] = React.useState(false)
  const [open, setOpen] = React.useState(false)
  const [draft, setDraft] = React.useState(null)
  const [statusMsg, setStatusMsg] = React.useState(``)

  const hasSession = typeof sessionId === `string` && sessionId !== ``

  const load = React.useCallback(async () => {
    if (!hasSession) return
    const [listRes, tplRes, sessRes, mcpRes] = await Promise.all([
      callApi(`/api/experts`),
      callApi(`/api/bots/templates`),
      callApi(`/api/bots/session?sessionId=${encodeURIComponent(sessionId)}`),
      callApi(`/api/bots/mcp/servers`),
    ])
    if (listRes.ok && Array.isArray(listRes.body?.experts)) setBots(listRes.body.experts)
    if (tplRes.ok && Array.isArray(tplRes.body?.templates)) setTemplates(tplRes.body.templates)
    if (sessRes.ok && sessRes.body?.ok) setPicked(String(sessRes.body.botId || ``))
    if (mcpRes.ok && Array.isArray(mcpRes.body?.servers)) setMcpServers(mcpRes.body.servers)
  }, [hasSession, sessionId])

  React.useEffect(() => {
    load()
  }, [load])

  // 监听输入区 @Bot名 快速点名切换（当用户在输入框键入 "@Bot名 " 时自动切到对应 Bot）
  React.useEffect(() => {
    if (!hasSession || !bots.length || typeof document === `undefined`) return
    const onInput = (ev) => {
      const el = ev.target
      if (!el || (el.tagName !== `TEXTAREA` && !el.isContentEditable)) return
      const text = String(el.value ?? el.textContent ?? ``)
      const m = text.match(/^@([^\s@]+)\s/)
      if (!m) return
      const targetName = m[1].trim().toLowerCase()
      const hit = bots.find(
        (b) => String(b.name || ``).toLowerCase() === targetName || String(b.id || ``).toLowerCase() === targetName,
      )
      if (hit && hit.id !== picked) {
        setPicked(hit.id)
        callApi(`/api/bots/session`, {
          method: `POST`,
          headers: { 'Content-Type': `application/json` },
          body: JSON.stringify({ sessionId, botId: hit.id }),
        })
      }
    }
    document.addEventListener(`input`, onInput, true)
    return () => document.removeEventListener(`input`, onInput, true)
  }, [hasSession, sessionId, bots, picked])

  const onSelect = React.useCallback(
    async (e) => {
      const nextId = String(e.target.value || ``)
      setBusy(true)
      setStatusMsg(``)
      try {
        const res = await callApi(`/api/bots/session`, {
          method: `POST`,
          headers: { 'Content-Type': `application/json` },
          body: JSON.stringify({ sessionId, botId: nextId }),
        })
        if (res.ok && res.body?.ok) {
          setPicked(nextId)
        }
      } finally {
        setBusy(false)
      }
    },
    [sessionId],
  )

  const openCreateFromTemplate = async (templateId) => {
    setStatusMsg(``)
    if (!templateId) {
      setDraft({
        id: `bot-${Date.now().toString(36).slice(-5)}`,
        name: `新自定义 Bot`,
        description: ``,
        soul: `你是创意工作室自定义 Bot。`,
        skillIds: [`*`],
        toolIds: [`list_installed_skills`, `read_project_context`],
        modelId: ``,
        defaultKbId: ``,
        mcpServerIds: [],
        source: `custom`,
      })
      setOpen(true)
      return
    }
    const res = await callApi(`/api/bots/derive`, {
      method: `POST`,
      headers: { 'Content-Type': `application/json` },
      body: JSON.stringify({ templateId }),
    })
    if (res.ok && res.body?.bot) {
      setDraft(res.body.bot)
      setOpen(true)
    }
  }

  const saveDraft = async () => {
    if (!draft) return
    setBusy(true)
    setStatusMsg(``)
    try {
      const customOnly = bots.filter((b) => b.source === `custom` && b.id !== draft.id)
      const nextList = [...customOnly, { ...draft, source: `custom` }]
      const res = await callApi(`/api/experts`, {
        method: `PUT`,
        headers: { 'Content-Type': `application/json` },
        body: JSON.stringify({ experts: nextList }),
      })
      if (!res.ok || res.body?.ok === false) {
        setStatusMsg(String(res.body?.message || `保存失败`))
        return
      }
      if (Array.isArray(res.body?.experts)) setBots(res.body.experts)
      await callApi(`/api/bots/session`, {
        method: `POST`,
        headers: { 'Content-Type': `application/json` },
        body: JSON.stringify({ sessionId, botId: draft.id }),
      })
      setPicked(draft.id)
      setOpen(false)
    } finally {
      setBusy(false)
    }
  }

  if (!hasSession) return null

  return React.createElement(
    React.Fragment,
    null,
    React.createElement(
      `div`,
      { className: `bot-pick`, title: `当前会话 Bot（支持 @Bot名 切换）` },
      React.createElement(
        `select`,
        {
          className: `bot-pick-select`,
          value: picked,
          disabled: busy,
          onChange: onSelect,
          'aria-label': `选择会话 Bot`,
        },
        React.createElement(`option`, { value: `` }, `默认模式 (无 Bot)`),
        bots.map((b) =>
          React.createElement(
            `option`,
            { key: b.id, value: b.id },
            `${b.name}${b.source === `builtin` ? ` [模板]` : ``}`,
          ),
        ),
      ),
      React.createElement(
        `button`,
        {
          type: `button`,
          className: `bot-pick-btn`,
          onClick: () => openCreateFromTemplate(templates[0]?.id || ``),
        },
        `+ Bot`,
      ),
    ),
    open && draft
      ? React.createElement(
          `div`,
          { className: `bot-modal-mask`, onClick: () => setOpen(false) },
          React.createElement(
            `div`,
            { className: `bot-modal`, onClick: (e) => e.stopPropagation() },
            React.createElement(`h3`, null, `创建自定义 Bot（免重启即时生效）`),
            React.createElement(
              `label`,
              null,
              `从内置模板库派生`,
              React.createElement(
                `select`,
                {
                  value: draft.templateId || ``,
                  onChange: (e) => openCreateFromTemplate(e.target.value),
                },
                React.createElement(`option`, { value: `` }, `空白新建`),
                templates.map((t) => React.createElement(`option`, { key: t.id, value: t.id }, `${t.name} (${t.id})`)),
              ),
            ),
            React.createElement(
              `div`,
              { className: `bot-modal-row` },
              React.createElement(
                `label`,
                { style: { flex: 1 } },
                `Bot ID`,
                React.createElement(`input`, {
                  value: draft.id,
                  onChange: (e) => setDraft({ ...draft, id: e.target.value }),
                }),
              ),
              React.createElement(
                `label`,
                { style: { flex: 1 } },
                `显示名称`,
                React.createElement(`input`, {
                  value: draft.name,
                  onChange: (e) => setDraft({ ...draft, name: e.target.value }),
                }),
              ),
            ),
            React.createElement(
              `div`,
              { className: `bot-modal-row` },
              React.createElement(
                `label`,
                { style: { flex: 1 } },
                `专属模型 ID（留空沿用默认）`,
                React.createElement(`input`, {
                  value: draft.modelId || ``,
                  placeholder: `如 deepseek-chat`,
                  onChange: (e) => setDraft({ ...draft, modelId: e.target.value }),
                }),
              ),
              React.createElement(
                `label`,
                { style: { flex: 1 } },
                `默认知识库 ID（留空不绑定）`,
                React.createElement(`input`, {
                  value: draft.defaultKbId || ``,
                  placeholder: `如 kb-xxx`,
                  onChange: (e) => setDraft({ ...draft, defaultKbId: e.target.value }),
                }),
              ),
            ),
            React.createElement(
              `label`,
              null,
              `系统提示词 (Soul)`,
              React.createElement(`textarea`, {
                rows: 4,
                value: draft.soul || ``,
                onChange: (e) => setDraft({ ...draft, soul: e.target.value }),
              }),
            ),
            mcpServers.length
              ? React.createElement(
                  `div`,
                  null,
                  React.createElement(`div`, { style: { fontSize: `12px`, marginBottom: `4px` } }, `归属自定义 MCP`),
                  React.createElement(
                    `div`,
                    { className: `bot-modal-row` },
                    mcpServers.map((srv) => {
                      const list = Array.isArray(draft.mcpServerIds) ? draft.mcpServerIds : []
                      const checked = list.includes(srv.id)
                      return React.createElement(
                        `label`,
                        { key: srv.id, className: `bot-chip` },
                        React.createElement(`input`, {
                          type: `checkbox`,
                          checked,
                          onChange: () => {
                            const next = checked ? list.filter((x) => x !== srv.id) : [...list, srv.id]
                            setDraft({ ...draft, mcpServerIds: next })
                          },
                        }),
                        srv.name || srv.id,
                      )
                    }),
                  ),
                )
              : null,
            statusMsg ? React.createElement(`div`, { style: { color: `#f87171`, fontSize: `12px` } }, statusMsg) : null,
            React.createElement(
              `div`,
              { className: `bot-modal-actions` },
              React.createElement(
                `button`,
                { type: `button`, className: `bot-pick-btn`, onClick: () => setOpen(false) },
                `取消`,
              ),
              React.createElement(
                `button`,
                { type: `button`, className: `bot-pick-btn`, disabled: busy, onClick: saveDraft },
                busy ? `保存中...` : `保存并切换`,
              ),
            ),
          ),
        )
      : null,
  )
}

export const name = PLUGIN_ID
export const inject = [`ui`]

export function apply(ctx) {
  for (const slot of SLOT_NAMES) {
    ctx.ui.registerSlot(slot, {
      id: `${PLUGIN_ID}:${slot}`,
      component: BotPicker,
    })
  }
}

export default { name, inject, apply }
module.exports = { name, inject, apply, default: { name, inject, apply } };
return module.exports;}});
