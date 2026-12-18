/**
 * DshBotRunner：在 deepseek-harness（dsh）宿主内通过原生 ctx.agents / dsh-agent-loop /
 * dsh-session / dsh-tools 管线执行子 Bot，并将执行轨迹映射为标准 NDJSON 事件流。
 */
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'

const DEFAULT_MAX_STEPS = 50
const DEFAULT_GENERIC_PRESET = 'standard'
const BLENDER_EXPERT_PRESET = 'expert-expert-blender'
const DEFAULT_TOOL_EXECUTOR_MODE = 'ptc'
const KNOWN_BLENDER_TOOL_NAMES = [
  'blender_run',
  'blender_py',
  'blender_inspect',
  'blender_op',
  'blender_see',
  'blender_session',
]

function isBlenderBot(botId = '', botConfig = {}) {
  return resolveBotPreset(botId, botConfig) === BLENDER_EXPERT_PRESET
}

/**
 * 动态检测当前 agentCtx.systemPrompt 中是否已注册 complete: true 的 section（例如专家 preset 自带的 deployment:persona-prefix），
 * 避免在 assemble() 阶段触发 "multiple complete prompt sections are active" 冲突。
 */
function hasExistingCompletePromptSection(agentCtx) {
  try {
    const sp = agentCtx?.systemPrompt
    if (!sp || typeof sp !== 'object') return false
    if (typeof sp.hasCompleteSection === 'function' && sp.hasCompleteSection()) return true
    const checkEntries = (entries) => {
      if (!entries) return false
      const iter =
        typeof entries.values === 'function'
          ? entries.values()
          : Array.isArray(entries)
            ? entries
            : null
      if (!iter) return false
      for (const entry of iter) {
        if (entry && entry.complete === true) return true
      }
      return false
    }
    if (Array.isArray(sp.sections) && checkEntries(sp.sections)) return true
    const layers = sp.layers
    if (!layers || typeof layers !== 'object') return false
    if (checkEntries(layers.global?.sections)) return true
    if (typeof layers.chainLayers === 'function') {
      const scope = agentCtx?.scope ?? agentCtx?.session?.id
      for (const layer of layers.chainLayers(scope) || []) {
        if (checkEntries(layer?.sections)) return true
      }
    }
    if (layers.scoped && typeof layers.scoped.values === 'function') {
      for (const layer of layers.scoped.values()) {
        if (checkEntries(layer?.sections)) return true
      }
    }
  } catch {
    /* ignore */
  }
  return false
}

/** 收集当前 agentCtx.tools 中已注册的 blender_* 工具名，避免 tools.restrict({ deny }) 因未知工具名抛错 */
function collectRegisteredBlenderTools(tools) {
  if (!tools || typeof tools !== 'object') return []
  const found = new Set()
  if (typeof tools.schemas === 'function') {
    try {
      const schemas = tools.schemas()
      if (Array.isArray(schemas)) {
        for (const s of schemas) {
          const name = String(s?.name || '').trim()
          if (name.startsWith('blender_')) found.add(name)
        }
      }
    } catch {
      /* ignore */
    }
  }
  if (typeof tools.get === 'function') {
    for (const name of KNOWN_BLENDER_TOOL_NAMES) {
      try {
        if (tools.get(name)) found.add(name)
      } catch {
        /* ignore */
      }
    }
  } else if (found.size === 0) {
    // 兼容无 get/schemas 方法的测试 mock：直接返回已知 blender_* 列表
    for (const name of KNOWN_BLENDER_TOOL_NAMES) found.add(name)
  }
  return [...found]
}

/**
 * 解析 Bot 在 dsh 宿主中使用的 preset：
 * - 若 botConfig.preset 显式配置了专属 preset，则使用该值；
 * - 若 botId / botConfig.botId 明确为 Blender 专家，则使用 expert-expert-blender；
 * - 其余所有通用/自定义 Bot 统一显式使用 "standard"，彻底隔绝工作台 UI selectedDefault 污染。
 */
export function resolveBotPreset(botId = '', botConfig = {}) {
  const explicitPreset = String(botConfig?.preset || '').trim()
  if (explicitPreset) return explicitPreset

  const rawId = String(botId || botConfig?.botId || botConfig?.id || '').trim().toLowerCase()
  if (
    rawId === 'expert-blender' ||
    rawId === 'expert-expert-blender' ||
    rawId === 'blender'
  ) {
    return BLENDER_EXPERT_PRESET
  }
  return DEFAULT_GENERIC_PRESET
}

/** 从 dsh 宿主服务或 studio-default.json 解析默认模型选择（provider + model） */
function resolveDefaultModelSelection(ctx) {
  try {
    const sel = ctx?.agentDefaultModel?.currentSelection?.()
    if (sel?.provider && sel?.model) {
      return {
        provider: String(sel.provider),
        model: String(sel.model),
        ...(sel.reasoningEffort ? { reasoningEffort: sel.reasoningEffort } : {}),
      }
    }
  } catch {
    /* ignore */
  }
  const dshHome = String(process.env.DSH_HOME || '').trim()
  if (dshHome) {
    try {
      const parsed = JSON.parse(fs.readFileSync(path.join(dshHome, 'studio-default.json'), 'utf8'))
      if (parsed?.provider && parsed?.model) {
        return {
          provider: String(parsed.provider),
          model: String(parsed.model),
        }
      }
    } catch {
      /* ignore */
    }
  }
  return null
}

function normalizeConfigList(val) {
  if (!Array.isArray(val)) return []
  return [...new Set(val.map((v) => String(v || '').trim()).filter(Boolean))]
}

function resolveConfiguredModel(botConfig = {}) {
  const override = String(botConfig?.modelOverride || '').trim()
  if (override && override !== 'default') return override
  const raw = String(botConfig?.model || '').trim()
  if (raw && raw !== 'default') return raw
  const modelId = String(botConfig?.modelId || '').trim()
  if (modelId && modelId !== 'default') return modelId
  return ''
}

/**
 * 零依赖解析 $DSH_HOME/profiles/web/cordis.patch.yml 中 llm-pi-ai.config.providers 下的模型列表。
 * 返回 Array<{ provider: string, model: string }>
 */
function parseCordisPatchModels(yamlText) {
  const results = []
  if (!yamlText || typeof yamlText !== 'string') return results
  const lines = yamlText.split(/\r?\n/)
  let inLlmPiAi = false
  let llmIndent = -1
  let inProviders = false
  let providersIndent = -1
  let currentProvider = ''
  let providerIndent = -1
  let inModels = false
  let modelsIndent = -1

  for (const rawLine of lines) {
    if (!rawLine.trim() || rawLine.trim().startsWith('#')) continue
    const indent = rawLine.length - rawLine.trimStart().length
    const trimmed = rawLine.trim()

    if (/^-\s+id:\s*llm-pi-ai\b/.test(trimmed)) {
      inLlmPiAi = true
      llmIndent = indent
      inProviders = false
      currentProvider = ''
      inModels = false
      continue
    }
    if (inLlmPiAi && indent <= llmIndent && trimmed.startsWith('- ')) {
      inLlmPiAi = false
      inProviders = false
      currentProvider = ''
      inModels = false
      continue
    }
    if (!inLlmPiAi) continue

    if (!inProviders) {
      if (/^providers\s*:/.test(trimmed)) {
        inProviders = true
        providersIndent = indent
      }
      continue
    }
    if (indent <= providersIndent) {
      inProviders = false
      currentProvider = ''
      inModels = false
      continue
    }

    if (currentProvider && indent <= providerIndent) {
      currentProvider = ''
      inModels = false
    }

    if (!currentProvider) {
      const m = trimmed.match(/^([A-Za-z0-9_.-]+)\s*:\s*$/)
      if (m) {
        currentProvider = m[1]
        providerIndent = indent
        inModels = false
      }
      continue
    }

    if (!inModels) {
      if (/^models\s*:/.test(trimmed)) {
        inModels = true
        modelsIndent = indent
      }
      continue
    }

    if (indent <= modelsIndent) {
      inModels = false
      continue
    }

    const idMatch = trimmed.match(/^(?:-\s+)?id\s*:\s*["']?([^"'\s#]+)["']?/)
    if (idMatch && idMatch[1]) {
      results.push({ provider: currentProvider, model: idMatch[1] })
    }
  }
  return results
}

/** 从 dsh 宿主服务或 cordis.patch.yml 收集已注册的 { provider, model } 列表 */
function collectRegisteredModels(ctx, defaultSelection = null) {
  const list = []
  const seen = new Set()
  const add = (provider, model) => {
    const p = String(provider || '').trim()
    const m = String(model || '').trim()
    if (!p || !m) return
    const key = `${p}\0${m}`
    if (seen.has(key)) return
    seen.add(key)
    list.push({ provider: p, model: m })
  }

  // 1. 尝试从 ctx 上的模型/LLM 服务读取（Cordis ctx 访问未 inject 属性会抛错，需逐个 try/catch）
  for (const key of ['models', 'llm', 'llmPiAi', 'agentDefaultModel']) {
    let src = null
    try {
      src = ctx?.[key]
    } catch {
      continue
    }
    if (!src || typeof src !== 'object') continue
    try {
      const rawList =
        typeof src.listModels === 'function'
          ? src.listModels()
          : typeof src.getModels === 'function'
            ? src.getModels()
            : typeof src.list === 'function'
              ? src.list()
              : Array.isArray(src.models)
                ? src.models
                : null
      if (Array.isArray(rawList)) {
        for (const item of rawList) {
          if (!item || typeof item !== 'object') continue
          const p = item.provider || item.providerId || item.routeId
          const m = item.model || item.id || item.modelId
          if (p && m) add(p, m)
        }
      }
      if (src.providers && typeof src.providers === 'object') {
        const entries =
          src.providers instanceof Map ? [...src.providers.entries()] : Object.entries(src.providers)
        for (const [provId, provVal] of entries) {
          const models = Array.isArray(provVal?.models) ? provVal.models : []
          for (const item of models) {
            const m = typeof item === 'string' ? item : item?.id || item?.model
            if (m) add(provId, m)
          }
        }
      }
    } catch {
      /* ignore */
    }
  }

  // 2. 尝试从 $DSH_HOME/profiles/web/cordis.patch.yml 读取
  const dshHome = String(process.env.DSH_HOME || '').trim()
  if (dshHome) {
    try {
      const patchFile = path.join(dshHome, 'profiles', 'web', 'cordis.patch.yml')
      const yamlText = fs.readFileSync(patchFile, 'utf8')
      for (const item of parseCordisPatchModels(yamlText)) {
        add(item.provider, item.model)
      }
    } catch {
      /* ignore */
    }
  }

  // 3. 补入 defaultSelection 作为兜底候选
  if (defaultSelection?.provider && defaultSelection?.model) {
    add(defaultSelection.provider, defaultSelection.model)
  }

  return list
}

/**
 * 将 botConfig 中的 provider / model / modelOverride 解析为 dsh（pi-ai）实际注册的 { provider, model }。
 * 支持格式：
 * - "minimax-text" -> { provider: "sb-minimax", model: "sb/minimax-text" }
 * - "sb/minimax-text" -> { provider: "sb-minimax", model: "sb/minimax-text" }
 * - "sb-minimax/minimax-text" -> { provider: "sb-minimax", model: "sb/minimax-text" }
 * - "sb-minimax/sb/minimax-text" -> { provider: "sb-minimax", model: "sb/minimax-text" }
 * - "apimart-text-gpt-5-1" -> { provider: "sb-apimart", model: "sb/apimart-text-gpt-5-1" }
 */
export function resolveBotModelSelection(ctx, botConfig = {}, defaultSelection = null) {
  const def = defaultSelection ?? resolveDefaultModelSelection(ctx)
  const rawConfigured = resolveConfiguredModel(botConfig)
  let explicitProvider = String(botConfig?.provider || '').trim()
  let rawModel = rawConfigured

  // 支持 "<provider>/<model>" 格式（例如 "sb-minimax/minimax-text" 或 "sb-minimax/sb/minimax-text"），
  // 但不要把 "sb/minimax-text" 误判为 provider="sb"
  if (rawModel && rawModel.includes('/') && !rawModel.startsWith('sb/')) {
    const slashIdx = rawModel.indexOf('/')
    const head = rawModel.slice(0, slashIdx).trim()
    const tail = rawModel.slice(slashIdx + 1).trim()
    if (head && tail) {
      if (!explicitProvider) explicitProvider = head
      rawModel = tail
    }
  }

  if (!rawModel) {
    if (explicitProvider && def?.model) {
      return {
        provider: explicitProvider,
        model: def.model,
        ...(def.reasoningEffort ? { reasoningEffort: def.reasoningEffort } : {}),
      }
    }
    return def ? { ...def } : null
  }

  const normalizedKey = rawModel.startsWith('sb/') ? rawModel.slice(3) : rawModel
  const candidateModels = rawModel.startsWith('sb/')
    ? [rawModel, normalizedKey]
    : [rawModel, `sb/${rawModel}`]

  const registered = collectRegisteredModels(ctx, def)
  const matchIn = (pool) => {
    for (const cand of candidateModels) {
      const hit = pool.find((entry) => entry.model === cand)
      if (hit) return hit
    }
    return null
  }

  if (registered.length > 0) {
    // 1. 若指定了 provider，优先在该 provider 下匹配
    if (explicitProvider) {
      const hit = matchIn(registered.filter((e) => e.provider === explicitProvider))
      if (hit) {
        return {
          provider: hit.provider,
          model: hit.model,
          ...(def?.reasoningEffort ? { reasoningEffort: def.reasoningEffort } : {}),
        }
      }
    }
    // 2. 优先在默认 provider 下匹配
    if (def?.provider) {
      const hit = matchIn(registered.filter((e) => e.provider === def.provider))
      if (hit) {
        return {
          provider: hit.provider,
          model: hit.model,
          ...(def.reasoningEffort ? { reasoningEffort: def.reasoningEffort } : {}),
        }
      }
    }
    // 3. 在全部已注册模型中全局匹配（自动推导正确 provider）
    const globalHit = matchIn(registered)
    if (globalHit) {
      return {
        provider: globalHit.provider,
        model: globalHit.model,
        ...(def?.reasoningEffort ? { reasoningEffort: def.reasoningEffort } : {}),
      }
    }
  }

  // 兜底：若目标 provider 属于 studio 路由（sb-* / storyboard），且模型未带 sb/ 前缀，自动补齐
  const finalProvider = explicitProvider || def?.provider || ''
  const isStudioRoute = finalProvider.startsWith('sb-') || finalProvider === 'storyboard'
  const finalModel =
    isStudioRoute && !rawModel.startsWith('sb/') && !rawModel.includes('/')
      ? `sb/${rawModel}`
      : rawModel

  return {
    ...(finalProvider ? { provider: finalProvider } : {}),
    model: finalModel,
    ...(def?.reasoningEffort ? { reasoningEffort: def.reasoningEffort } : {}),
  }
}

function resolveConfiguredKnowledgeBaseIds(botConfig = {}) {
  const list = normalizeConfigList(botConfig?.knowledgeBaseIds)
  const defaultKb = String(botConfig?.defaultKbId || '').trim()
  if (defaultKb && !list.includes(defaultKb)) {
    list.unshift(defaultKb)
  }
  return list
}

function resolveConfiguredWorkspaceMode(botConfig = {}) {
  const mode = String(botConfig?.workspaceMode || 'inherit').trim()
  return mode || 'inherit'
}

/** 计算 Bot 运行时配置指纹，任一关键字段变更时触发 session 缓存失效并重建 */
export function computeBotConfigHash(botConfig = {}, systemSectionText = '', botId = '') {
  const payload = {
    name: String(botConfig?.name || ''),
    preset: resolveBotPreset(botId || botConfig?.botId || botConfig?.id || '', botConfig),
    provider: String(botConfig?.provider || ''),
    model: resolveConfiguredModel(botConfig),
    maxTokens: Number.isFinite(Number(botConfig?.maxTokens)) ? Number(botConfig.maxTokens) : null,
    reasoningEffort: String(botConfig?.reasoningEffort || ''),
    toolIds: normalizeConfigList(botConfig?.toolIds ?? botConfig?.allowedTools),
    skillIds: normalizeConfigList(botConfig?.skillIds ?? botConfig?.skills),
    mcpServerIds: normalizeConfigList(botConfig?.mcpServerIds ?? botConfig?.mcpServers),
    knowledgeBaseIds: resolveConfiguredKnowledgeBaseIds(botConfig),
    workspaceMode: resolveConfiguredWorkspaceMode(botConfig),
    memoryEnabled: botConfig?.memoryEnabled !== false,
    systemPrompt: String(botConfig?.systemPrompt || botConfig?.soul || botConfig?.prompt || ''),
    systemSectionText: String(systemSectionText || ''),
  }
  return crypto.createHash('sha256').update(JSON.stringify(payload)).digest('hex')
}

const SKILL_ID_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/i
const SKILL_DESC_MAX_LEN = 120
export const SKILL_INDEX_GUIDANCE = '仅当任务匹配某技能时调用 read_skill 读取完整操作手册。'

function resolveSkillIndexRoots(context = null) {
  const roots = []
  const seen = new Set()
  const addRoot = (dir) => {
    const raw = String(dir || '').trim()
    if (!raw) return
    const resolved = path.resolve(raw)
    if (seen.has(resolved)) return
    seen.add(resolved)
    roots.push(resolved)
  }

  if (Array.isArray(context?.skillRoots)) {
    for (const r of context.skillRoots) addRoot(r)
  }

  const appRoot = path.resolve(
    String(context?.appRoot || process.env.SB_APP_ROOT || process.cwd()),
  )
  const stateRoot = String(process.env.SB_STATE_ROOT || '').trim()
  if (stateRoot) {
    addRoot(path.join(stateRoot, 'installed-skills'))
  }
  addRoot(path.join(appRoot, 'skills'))
  addRoot(path.join(appRoot, 'node_modules', 'dsh-blender-plugin', 'skills'))
  addRoot(path.join(appRoot, '.agents', 'skills'))

  const cwd = typeof context?.cwd === 'string' && context.cwd.trim() ? path.resolve(context.cwd.trim()) : ''
  if (cwd && cwd !== appRoot) {
    addRoot(path.join(cwd, 'skills'))
    addRoot(path.join(cwd, '.agents', 'skills'))
  }

  return { roots, appRoot }
}

function unquoteYamlScalar(raw) {
  const s = String(raw || '').trim()
  if (!s) return ''
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
    return s.slice(1, -1).trim()
  }
  return s
}

function extractSkillMetaFromMarkdown(skillId, rawText) {
  const text = String(rawText || '')
  let name = ''
  let description = ''
  let body = text

  const fmMatch = text.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/)
  if (fmMatch) {
    const fmBlock = fmMatch[1]
    body = fmMatch[2] || ''
    for (const line of fmBlock.split(/\r?\n/)) {
      const m = line.match(/^([A-Za-z0-9_-]+)\s*:\s*(.+)$/)
      if (!m) continue
      const key = m[1].toLowerCase()
      const val = unquoteYamlScalar(m[2])
      if (!val) continue
      if (key === 'name' && !name) name = val
      if ((key === 'description' || key === 'summary' || key === 'trigger') && !description) {
        description = val
      }
    }
  }

  if (!description) {
    for (const rawLine of body.split(/\r?\n/)) {
      const line = rawLine.trim()
      if (!line || line.startsWith('#') || line.startsWith('---') || line.startsWith('```')) continue
      description = line.replace(/^[-*>\s]+/, '').trim()
      if (description) break
    }
  }

  if (description.length > SKILL_DESC_MAX_LEN) {
    description = `${description.slice(0, SKILL_DESC_MAX_LEN - 1)}…`
  }

  return {
    name: name || skillId,
    description: description || '按需读取该技能操作手册',
  }
}

function formatSkillDisplayPath(filePath, appRoot) {
  if (!filePath) return ''
  try {
    const rel = path.relative(appRoot, filePath)
    if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) {
      return rel.replace(/\\/g, '/')
    }
  } catch {
    /* ignore */
  }
  return String(filePath).replace(/\\/g, '/')
}

function readSkillMetaFromDisk(skillId, roots, appRoot) {
  if (!SKILL_ID_RE.test(skillId)) return null
  for (const root of roots) {
    const candidate = path.join(root, skillId, 'SKILL.md')
    try {
      const st = fs.statSync(candidate)
      if (!st.isFile()) continue
      // 仅读取前 4KB 用于提取元信息，绝不加载大文件全文
      const fd = fs.openSync(candidate, 'r')
      try {
        const buf = Buffer.alloc(Math.min(st.size, 4096))
        const bytesRead = fs.readSync(fd, buf, 0, buf.length, 0)
        const headText = buf.subarray(0, bytesRead).toString('utf8')
        const meta = extractSkillMetaFromMarkdown(skillId, headText)
        return {
          id: skillId,
          name: meta.name,
          description: meta.description,
          path: formatSkillDisplayPath(candidate, appRoot),
        }
      } finally {
        fs.closeSync(fd)
      }
    } catch {
      /* ignore */
    }
  }
  return null
}

/**
 * 解析 Bot 绑定技能的极简元信息索引（id / 名称 + 一句话触发描述 + 路径）。
 * 绝不将 SKILL.md 正文全文塞入 System Prompt。
 */
export function resolveSkillIndexEntries(botConfig = {}, context = null) {
  const rawList = Array.isArray(botConfig?.skillIds)
    ? botConfig.skillIds
    : Array.isArray(botConfig?.skills)
      ? botConfig.skills
      : []
  if (rawList.length === 0) return []

  const { roots, appRoot } = resolveSkillIndexRoots(context)
  const hasWildcard = rawList.some((item) => String(typeof item === 'string' ? item : item?.id || '').trim() === '*')

  const entries = []
  const seen = new Set()

  if (hasWildcard) {
    const discoveredIds = []
    for (const root of roots) {
      let dirEntries = []
      try {
        dirEntries = fs.readdirSync(root, { withFileTypes: true })
      } catch {
        continue
      }
      for (const de of dirEntries) {
        if (!de.isDirectory() || !SKILL_ID_RE.test(de.name)) continue
        if (seen.has(de.name)) continue
        const meta = readSkillMetaFromDisk(de.name, [root], appRoot)
        if (meta) {
          seen.add(de.name)
          discoveredIds.push(meta)
        }
      }
    }
    discoveredIds.sort((a, b) => a.id.localeCompare(b.id))
    return discoveredIds
  }

  for (const item of rawList) {
    if (!item) continue
    if (typeof item === 'string') {
      const id = item.trim()
      if (!id || seen.has(id)) continue
      seen.add(id)
      const fromDisk = readSkillMetaFromDisk(id, roots, appRoot)
      if (fromDisk) {
        entries.push(fromDisk)
      } else {
        entries.push({
          id,
          name: id,
          description: '按需读取该技能操作手册',
          path: `skills/${id}/SKILL.md`,
        })
      }
    } else if (typeof item === 'object') {
      const id = String(item.id || item.skillId || item.name || '').trim()
      if (!id || seen.has(id)) continue
      seen.add(id)
      const fromDisk = readSkillMetaFromDisk(id, roots, appRoot)
      const name = String(item.name || fromDisk?.name || id).trim() || id
      let description = String(item.description || item.summary || fromDisk?.description || '').trim()
      if (description.length > SKILL_DESC_MAX_LEN) {
        description = `${description.slice(0, SKILL_DESC_MAX_LEN - 1)}…`
      }
      const displayPath = String(item.path || fromDisk?.path || `skills/${id}/SKILL.md`).trim()
      entries.push({
        id,
        name,
        description: description || '按需读取该技能操作手册',
        path: displayPath,
      })
    }
  }

  return entries
}

/** 拼装技能元信息索引段（含 read_skill 按需加载引导） */
export function buildSkillIndexSection(botConfig = {}, context = null) {
  const entries = resolveSkillIndexEntries(botConfig, context)
  if (entries.length === 0) return ''
  const lines = ['## 可用技能索引', SKILL_INDEX_GUIDANCE]
  for (const entry of entries) {
    const label = entry.name && entry.name !== entry.id ? `${entry.id}（${entry.name}）` : entry.id
    lines.push(`- **${label}**：${entry.description}（路径：\`${entry.path}\`）`)
  }
  return lines.join('\n')
}

/** 从 botConfig 与执行上下文拼装 Bot 专属系统提示词（soul + 分层 memory + 知识库 + 技能索引 + 上下文） */
export function buildBotSystemSections(botId, botConfig = {}, context = null) {
  const parts = []
  const displayName = String(botConfig?.name || botId || 'Bot')
  const role = String(botConfig?.role || '').trim()
  parts.push(`你是 ${displayName}${role ? `（${role}）` : ''}。`)

  const soul = String(botConfig?.systemPrompt || botConfig?.soul || botConfig?.prompt || '').trim()
  if (soul) parts.push(`## 角色设定\n${soul}`)

  if (botConfig?.memoryEnabled !== false) {
    const memory = String(botConfig?.memory || botConfig?.memoryText || '').trim()
    if (memory) parts.push(`## 记忆上下文\n${memory}`)
  }

  const kbIds = resolveConfiguredKnowledgeBaseIds(botConfig)
  if (kbIds.length > 0 && !soul.includes('## 绑定知识库')) {
    parts.push(`## 绑定知识库\n${kbIds.join(', ')}`)
  }

  const skillIndexSection = buildSkillIndexSection(botConfig, context)
  if (skillIndexSection && !soul.includes('## 可用技能索引')) {
    parts.push(skillIndexSection)
  }

  if (context && typeof context === 'object') {
    const summary = String(context.summary || context.groupContext || context.extraSystemPrompt || '').trim()
    if (summary) parts.push(`## 当前任务上下文\n${summary}`)
  } else if (typeof context === 'string' && context.trim()) {
    parts.push(`## 当前任务上下文\n${context.trim()}`)
  }

  return parts.join('\n\n')
}

/** 构造送入 dsh agent.followup 的 UserMessage 文本 */
function buildUserPrompt({ task, messages, context }) {
  const blocks = []
  if (Array.isArray(messages) && messages.length > 0) {
    const historyLines = []
    for (const msg of messages) {
      if (!msg || typeof msg !== 'object') continue
      const role = String(msg.role || 'user')
      const sender = msg.name || msg.senderName || role
      const text = typeof msg.content === 'string'
        ? msg.content
        : Array.isArray(msg.content)
          ? msg.content.map((p) => (typeof p === 'string' ? p : p?.text || '')).join('')
          : ''
      if (text.trim()) historyLines.push(`[${sender}]: ${text.trim()}`)
    }
    if (historyLines.length > 0) {
      blocks.push(`以下是最近的对话记录：\n${historyLines.join('\n')}`)
    }
  }

  if (context && typeof context === 'object' && context.project) {
    blocks.push(`当前项目：${context.project}${context.episode ? `（第 ${context.episode} 集）` : ''}`)
  }

  const taskText = String(task || '').trim()
  if (taskText) {
    blocks.push(taskText)
  }

  return blocks.join('\n\n') || '请根据当前上下文继续处理。'
}

/** 从 dsh StreamChunk 中提取文本增量与思考增量 */
function extractChunkDelta(chunk) {
  if (!chunk || typeof chunk !== 'object') return { text: '', reasoning: '' }
  const chunkType = typeof chunk.type === 'string' ? chunk.type : ''
  if (chunkType === 'text-delta' || chunkType === 'text' || chunkType === 'content') {
    const text = String(chunk.delta ?? chunk.text ?? chunk.content ?? '')
    return { text, reasoning: '' }
  }
  if (
    chunkType === 'reasoning-delta' ||
    chunkType === 'reasoning' ||
    chunkType === 'thinking-delta' ||
    chunkType === 'thinking'
  ) {
    const reasoning = String(chunk.delta ?? chunk.text ?? chunk.reasoning ?? chunk.thinking ?? '')
    return { text: '', reasoning }
  }
  // 显式忽略工具调用参数增量、错误、结束与统计等非正文 chunk，避免污染回复文本
  if (
    chunkType &&
    (chunkType.includes('tool') ||
      chunkType.includes('error') ||
      chunkType.includes('finish') ||
      chunkType.includes('usage') ||
      chunkType.includes('meta') ||
      chunkType.includes('start') ||
      chunkType.includes('end'))
  ) {
    return { text: '', reasoning: '' }
  }
  if (typeof chunk.delta === 'string') return { text: chunk.delta, reasoning: '' }
  if (typeof chunk.text === 'string') return { text: chunk.text, reasoning: '' }
  return { text: '', reasoning: '' }
}

/** 从 assistant 消息对象中提取纯文本内容及是否包含工具调用 */
function inspectAssistantMessage(msg) {
  if (!msg || typeof msg !== 'object') return { text: '', hasToolCalls: false }
  let text = ''
  let hasToolCalls = Array.isArray(msg.tool_calls) && msg.tool_calls.length > 0
  if (typeof msg.content === 'string') {
    text = msg.content
  } else if (Array.isArray(msg.content)) {
    const textParts = []
    for (const p of msg.content) {
      if (!p) continue
      if (typeof p === 'string') {
        textParts.push(p)
      } else if (p.type === 'text') {
        textParts.push(p.text || '')
      } else if (p.type === 'tool-call' || p.type === 'tool_call') {
        hasToolCalls = true
      }
    }
    text = textParts.join('')
  }
  return { text, hasToolCalls }
}

/** 从 session 历史消息/事件中提取最后一条 assistant 文本回复（优先无 tool-call 的最终回复） */
function extractLastAssistantText(session) {
  try {
    const surface = session?.surface
    const snapshot = typeof surface?.snapshot === 'function' ? surface.snapshot() : null
    const messages = surface?.messages || snapshot?.messages || session?.messages
    let fallbackText = ''
    if (Array.isArray(messages)) {
      for (let i = messages.length - 1; i >= 0; i -= 1) {
        const m = messages[i]
        if (m?.role !== 'assistant') continue
        const { text, hasToolCalls } = inspectAssistantMessage(m)
        if (!text.trim()) continue
        if (!hasToolCalls) return text
        if (!fallbackText) fallbackText = text
      }
    }
    const events = session?.events || session?.log
    if (Array.isArray(events)) {
      for (let i = events.length - 1; i >= 0; i -= 1) {
        const ev = events[i]
        if (ev?.type !== 'assistant/message') continue
        const { text, hasToolCalls } = inspectAssistantMessage(ev?.data?.message || ev?.message)
        if (!text.trim()) continue
        if (!hasToolCalls) return text
        if (!fallbackText) fallbackText = text
      }
    }
    if (fallbackText) return fallbackText
  } catch {
    /* ignore */
  }
  return ''
}

export class DshBotRunner {
  /**
   * @param {any} ctx Cordis Context
   * @param {Record<string, any>} config 插件配置
   */
  constructor(ctx, config = {}) {
    this.ctx = ctx
    this.config = config
    /** @type {Map<string, { jobId: string, botId: string, sessionId: string, abortController: AbortController, cancelAgent: () => void, emit: (ev: any) => void, needsInputTriggered: boolean }>} */
    this.activeJobs = new Map()
    /** @type {Map<string, { handle: any, botId: string, configHash: string, dshSessionId: string, state: any, lastUsedAt: number }>} */
    this.sessionHandles = new Map()
    /** @type {Map<string, (payload: any) => void>} sessionId -> needsInput handler */
    this.sessionNeedsInputHandlers = new Map()
    /** @type {number} 用于 session 冲突兜底后缀的自增序号 */
    this._sessionSeq = 0
  }

  /** 返回插件就绪状态与已加载的 dsh 原生服务列表 */
  getHealth() {
    const serviceNames = ['webServer', 'tools', 'agents', 'sessions', 'agentLoop', 'systemPrompt']
    const services = {}
    const loaded = []
    for (const key of serviceNames) {
      const present = Boolean(this.ctx?.[key])
      services[key] = present
      if (present) loaded.push(key)
    }
    return {
      ok: true,
      plugin: 'dsh-plugin-bots-runtime',
      ready: Boolean(this.ctx?.webServer),
      agentReady: Boolean(this.ctx?.agents && typeof this.ctx.agents.create === 'function'),
      services,
      loadedServices: loaded,
      activeJobs: this.activeJobs.size,
      cachedSessions: this.sessionHandles.size,
    }
  }

  /**
   * 安全尝试从底层 dsh sessions 获取已有 session 对象。
   * @param {string} dshSessionId
   */
  async tryGetDshSession(dshSessionId) {
    const id = String(dshSessionId || '').trim()
    if (!id) return null
    const sessions = this.ctx?.sessions
    if (!sessions || typeof sessions.get !== 'function') return null
    try {
      const existing = await sessions.get(id)
      return existing || null
    } catch {
      return null
    }
  }

  /**
   * 创建或复用 dsh agent handle，彻底避免 `session "..." already exists` 冲突：
   * 1. 先尝试 `sessions.get(dshSessionId)`，若命中则直接复用该 session 对象；
   * 2. 否则调用 `agents.create({ sessionId, ... })`；
   * 3. 若仍抛出 `/already exists/i`（并发创建或持久化残留），先重试 `sessions.get`，
   *    仍不可复用则追加短唯一后缀 `${dshSessionId}::${Date.now().toString(36)}-${seq++}` 创建新 session，
   *    并返回实际生效的 `dshSessionId`。
   */
  async createAgentHandleSafely({ dshSessionId, preset, agentOptions, signal, meta, setup }) {
    const isAlreadyExistsError = (err) => /already exists/i.test(String(err?.message || err || ''))
    const resolvedPreset = String(preset || '').trim() || DEFAULT_GENERIC_PRESET
    const baseOpts = { preset: resolvedPreset, agentOptions, signal, meta, setup }

    // 1. 先尝试复用已有 session
    const existingSession = await this.tryGetDshSession(dshSessionId)
    if (existingSession) {
      try {
        const handle = await this.ctx.agents.create({
          ...baseOpts,
          session: existingSession,
        })
        const resolvedId = String(handle?.agent?.session?.id || existingSession?.id || dshSessionId)
        return { handle, dshSessionId: resolvedId }
      } catch (err) {
        if (!isAlreadyExistsError(err)) throw err
      }
    }

    // 2. 常规按 dshSessionId 创建
    try {
      const handle = await this.ctx.agents.create({
        ...baseOpts,
        sessionId: dshSessionId,
      })
      const resolvedId = String(handle?.agent?.session?.id || dshSessionId)
      return { handle, dshSessionId: resolvedId }
    } catch (err) {
      if (!isAlreadyExistsError(err)) throw err

      // 3. 捕获 already exists：先重试 sessions.get
      const retrySession = await this.tryGetDshSession(dshSessionId)
      if (retrySession) {
        try {
          const handle = await this.ctx.agents.create({
            ...baseOpts,
            session: retrySession,
          })
          const resolvedId = String(handle?.agent?.session?.id || retrySession?.id || dshSessionId)
          return { handle, dshSessionId: resolvedId }
        } catch (retryErr) {
          if (!isAlreadyExistsError(retryErr)) throw retryErr
        }
      }

      // 4. 仍不可复用：追加短唯一后缀创建新 session
      this._sessionSeq += 1
      const fallbackSessionId = `${dshSessionId}::${Date.now().toString(36)}-${this._sessionSeq}-${crypto.randomBytes(2).toString('hex')}`
      const handle = await this.ctx.agents.create({
        ...baseOpts,
        sessionId: fallbackSessionId,
      })
      const resolvedId = String(handle?.agent?.session?.id || fallbackSessionId)
      return { handle, dshSessionId: resolvedId }
    }
  }

  /**
   * 尝试释放底层 dsh session（兼容 delete / remove / close 等不同宿主实现）。
   * @param {string} dshSessionId
   */
  async releaseDshSession(dshSessionId) {
    const id = String(dshSessionId || '').trim()
    if (!id) return
    const sessions = this.ctx?.sessions
    if (!sessions || typeof sessions !== 'object') return
    for (const method of ['delete', 'remove', 'close']) {
      if (typeof sessions[method] === 'function') {
        try {
          await sessions[method](id)
          return
        } catch {
          /* ignore */
        }
      }
    }
  }

  /**
   * 供编排工具（如 ask_owner）在执行期间触发 needs_input 挂起事件。
   * @param {string} sessionId
   * @param {{ question: string, options?: string[], fields?: any[], reason?: string, callId?: string }} payload
   * @returns {boolean} 是否命中了活跃的 bots-runtime 任务
   */
  signalNeedsInput(sessionId, payload) {
    const key = String(sessionId || '')
    let handler = key ? this.sessionNeedsInputHandlers.get(key) : null
    if (!handler && this.sessionNeedsInputHandlers.size > 0) {
      const uniqueHandlers = new Set(this.sessionNeedsInputHandlers.values())
      if (uniqueHandlers.size === 1) {
        handler = [...uniqueHandlers][0]
      }
    }
    if (!handler) return false
    handler(payload)
    return true
  }

  /**
   * 中止指定 jobId 的执行。
   * @param {string} jobId
   */
  cancel(jobId) {
    const key = String(jobId || '')
    const entry = this.activeJobs.get(key)
    if (!entry) {
      return { ok: true, cancelled: false, jobId: key }
    }
    try {
      entry.abortController.abort(new Error('cancelled_by_request'))
    } catch {
      /* ignore */
    }
    try {
      entry.cancelAgent()
    } catch {
      /* ignore */
    }
    return { ok: true, cancelled: true, jobId: key }
  }

  /**
   * 通过 dsh 原生 Agent 管线执行一次 Bot 轮次，并流式回调 NDJSON 事件。
   * @param {{
   *   jobId?: string,
   *   botId: string,
   *   botConfig?: Record<string, any>,
   *   task?: string,
   *   context?: any,
   *   messages?: any[],
   *   sessionId?: string,
   *   maxSteps?: number,
   *   signal?: AbortSignal,
   * }} params
   * @param {(event: Record<string, any>) => void} emit
   */
  async execute(params, emit) {
    const jobId = String(params?.jobId || `job_${crypto.randomUUID()}`)
    const botId = String(params?.botId || 'bot')
    const botConfig = params?.botConfig && typeof params.botConfig === 'object' ? params.botConfig : {}
    const sessionId = String(params?.sessionId || `bot-${botId}-${crypto.randomUUID().slice(0, 8)}`)
    const maxSteps = Number.isFinite(Number(params?.maxSteps)) && Number(params.maxSteps) > 0
      ? Math.min(Number(params.maxSteps), 50)
      : DEFAULT_MAX_STEPS

    if (!this.ctx?.agents || typeof this.ctx.agents.create !== 'function') {
      emit({
        type: 'error',
        code: 'DSH_NOT_READY',
        message: 'dsh 宿主尚未就绪：缺少 ctx.agents 服务',
        jobId,
        botId,
        sessionId,
      })
      return
    }

    const abortController = new AbortController()
    const externalSignal = params?.signal
    const onExternalAbort = () => {
      try {
        abortController.abort(externalSignal?.reason || new Error('client_disconnected'))
      } catch {
        /* ignore */
      }
    }
    if (externalSignal) {
      if (externalSignal.aborted) {
        onExternalAbort()
      } else {
        externalSignal.addEventListener('abort', onExternalAbort, { once: true })
      }
    }

    let handle = null
    let ownedTemporaryHandle = false
    let stepCount = 0
    let currentStepText = ''
    let lastNonEmptyStepText = ''
    let finalAssistantText = ''
    let lastAssistantText = ''
    let pendingNeedsInput = null
    let needsInputTriggered = false
    let lastTurnError = null
    let maxStepsReached = false
    let lastFinishReason = undefined
    const listeners = []
    const pendingToolCalls = new Map()

    const jobEntry = {
      jobId,
      botId,
      sessionId,
      abortController,
      cancelAgent: () => {
        try {
          handle?.agent?.cancel?.('user')
        } catch {
          /* ignore */
        }
      },
      emit,
      needsInputTriggered: false,
    }
    this.activeJobs.set(jobId, jobEntry)

    const systemSectionText = buildBotSystemSections(botId, botConfig, params?.context)
    const resolvedPreset = resolveBotPreset(botId, botConfig)
    const configHash = computeBotConfigHash(botConfig, systemSectionText, botId)
    const dshSessionId = `${sessionId}::${configHash.slice(0, 8)}`
    let activeDshSessionId = dshSessionId
    const sessionCacheKey = `${botId}::${sessionId}`
    let registeredNeedsInputKeys = []

    try {
      const existing = this.sessionHandles.get(sessionCacheKey)
      if (existing && existing.handle?.agent && existing.configHash === configHash) {
        handle = existing.handle
        activeDshSessionId = existing.dshSessionId || dshSessionId
        if (existing.state) {
          existing.state.systemSectionText = systemSectionText
        }
        existing.lastUsedAt = Date.now()
      } else {
        if (existing) {
          this.sessionHandles.delete(sessionCacheKey)
          try {
            await existing.handle?.dispose?.()
          } catch {
            /* ignore */
          }
          if (existing.dshSessionId) {
            await this.releaseDshSession(existing.dshSessionId)
          }
        }
        const sessionState = { systemSectionText }
        const agentOptions = {}
        const defaultSelection = resolveDefaultModelSelection(this.ctx)
        const resolvedModel = resolveBotModelSelection(this.ctx, botConfig, defaultSelection)
        if (resolvedModel?.provider) agentOptions.provider = resolvedModel.provider
        if (resolvedModel?.model) agentOptions.model = resolvedModel.model
        if (resolvedModel?.reasoningEffort) agentOptions.reasoningEffort = resolvedModel.reasoningEffort
        if (Number.isFinite(Number(botConfig.maxTokens)) && Number(botConfig.maxTokens) > 0) {
          agentOptions.maxTokens = Number(botConfig.maxTokens)
        }
        if (botConfig.reasoningEffort) {
          agentOptions.reasoningEffort = botConfig.reasoningEffort
        }

        const workspaceMode = resolveConfiguredWorkspaceMode(botConfig)
        const knowledgeBaseIds = resolveConfiguredKnowledgeBaseIds(botConfig)
        const skillIds = normalizeConfigList(botConfig?.skillIds ?? botConfig?.skills)
        const mcpServerIds = normalizeConfigList(botConfig?.mcpServerIds ?? botConfig?.mcpServers)
        const toolExecutorMode = String(botConfig?.toolExecutorMode || DEFAULT_TOOL_EXECUTOR_MODE).trim() || DEFAULT_TOOL_EXECUTOR_MODE

        const created = await this.createAgentHandleSafely({
          dshSessionId,
          preset: resolvedPreset,
          agentOptions,
          signal: abortController.signal,
          meta: {
            origin: 'subagent',
            agentPreset: resolvedPreset,
            toolExecutorMode,
            cwd: typeof params?.context?.cwd === 'string' ? params.context.cwd : undefined,
            workspaceMode,
            knowledgeBaseIds,
            skillIds,
            mcpServerIds,
          },
          setup: async (agentCtx) => {
            // 挂载 agentPresets（如 standard），确保 tool-bash / tool-fs / tool-fs-search 等标准工具进入当前 agent 作用域
            let presets = null
            try {
              presets = typeof this.ctx?.get === 'function' ? this.ctx.get('agentPresets') : this.ctx?.agentPresets
            } catch {
              presets = null
            }
            if (presets && typeof presets.mount === 'function') {
              try {
                let targetPresetId = resolvedPreset
                if (typeof presets.resolve === 'function') {
                  const resolved = await presets.resolve(resolvedPreset)
                  if (resolved?.id) targetPresetId = resolved.id
                }
                await presets.mount(agentCtx, targetPresetId)
              } catch {
                /* 容错：preset 不可用时不阻断基础执行 */
              }
            }

            if (sessionState.systemSectionText && agentCtx?.systemPrompt) {
              if (typeof agentCtx.systemPrompt.section === 'function') {
                const isStandardPreset = resolvedPreset === DEFAULT_GENERIC_PRESET
                const hasCompleteAlready = hasExistingCompletePromptSection(agentCtx)
                const useCompleteMode = isStandardPreset && !hasCompleteAlready
                if (useCompleteMode) {
                  try {
                    agentCtx.systemPrompt.section({
                      name: `bots-runtime:${botId}`,
                      order: 0,
                      text: () => sessionState.systemSectionText,
                      interpolate: false,
                      complete: true,
                    })
                  } catch {
                    /* 若宿主已存在其他 complete section，降级为普通高优先级 section */
                    try {
                      agentCtx.systemPrompt.section({
                        name: `bots-runtime:${botId}`,
                        order: -100,
                        text: () => sessionState.systemSectionText,
                        interpolate: false,
                        complete: false,
                      })
                    } catch {
                      /* ignore */
                    }
                  }
                } else {
                  /* 非 standard 专家 preset（如 expert-expert-blender）或已存在 complete section 时，改用非冲突追加模式 */
                  try {
                    agentCtx.systemPrompt.section({
                      name: `bots-runtime:${botId}`,
                      order: -100,
                      text: () => sessionState.systemSectionText,
                      interpolate: false,
                      complete: false,
                    })
                  } catch {
                    /* ignore */
                  }
                }
              } else if (typeof agentCtx.systemPrompt.register === 'function') {
                try {
                  agentCtx.systemPrompt.register({
                    id: `bots-runtime:${botId}`,
                    priority: 50,
                    render: () => sessionState.systemSectionText,
                  })
                } catch {
                  /* 兼容测试 mock 或旧版 register 签名 */
                }
              }
            }
            const rawAllowedTools = botConfig?.toolIds ?? botConfig?.allowedTools
            const allowedTools = Array.isArray(rawAllowedTools)
              ? [...new Set(rawAllowedTools.map((t) => String(t || '').trim()).filter(Boolean))]
              : []
            if (agentCtx?.tools && typeof agentCtx.tools.restrict === 'function') {
              const hasExplicitAllowList = allowedTools.length > 0 && !allowedTools.includes('*')
              if (hasExplicitAllowList) {
                try {
                  agentCtx.tools.restrict({ allow: allowedTools })
                } catch {
                  // 若 dsh restrict 对未注册工具名抛错，降级为已注册子集，避免整个白名单静默失效
                  const registeredAllowed = allowedTools.filter((name) => {
                    try {
                      if (typeof agentCtx.tools.get === 'function') return Boolean(agentCtx.tools.get(name))
                      if (typeof agentCtx.tools.schemas === 'function') {
                        const schemas = agentCtx.tools.schemas()
                        return Array.isArray(schemas) && schemas.some((s) => String(s?.name || '').trim() === name)
                      }
                    } catch {
                      /* ignore */
                    }
                    return false
                  })
                  if (registeredAllowed.length > 0) {
                    try {
                      agentCtx.tools.restrict({ allow: registeredAllowed })
                    } catch {
                      /* ignore */
                    }
                  }
                }
              } else {
                // 非 Blender Bot 且未显式指定白名单（或白名单为 *）时，默认隔离所有 blender_* 工具
                const explicitlyAllowsBlender = allowedTools.some((name) => name.startsWith('blender_'))
                if (!isBlenderBot(botId, botConfig) && !explicitlyAllowsBlender) {
                  const blenderTools = collectRegisteredBlenderTools(agentCtx.tools)
                  if (blenderTools.length > 0) {
                    try {
                      agentCtx.tools.restrict({ deny: blenderTools })
                    } catch {
                      /* ignore */
                    }
                  }
                }
              }
            }
          },
        })
        handle = created.handle
        activeDshSessionId = created.dshSessionId

        // 有显式 sessionId 时按 botId::sessionId 缓存以便多轮复用，配置指纹变化时自动重建
        if (params?.sessionId) {
          this.sessionHandles.set(sessionCacheKey, {
            handle,
            botId,
            configHash,
            dshSessionId: activeDshSessionId,
            state: sessionState,
            lastUsedAt: Date.now(),
          })
        } else {
          ownedTemporaryHandle = true
        }
      }

      const agent = handle.agent
      const scopeCtx = agent?.ctx || this.ctx
      const targetSessionId = String(agent?.session?.id || activeDshSessionId)
      const targetAgentId = String(agent?.id || targetSessionId)

      /** 严格校验流式事件是否属于当前 session/agent，防止并发执行时串台 */
      const isOwnStreamEvent = (payload) => {
        if (!payload || typeof payload !== 'object') return false
        const frame = payload.frame || payload
        const evSessionId = frame?.sessionId || payload.sessionId || payload.agent?.session?.id
        const evAgentId = payload.agent?.id
        if (evSessionId) {
          return String(evSessionId) === targetSessionId || String(evSessionId) === targetAgentId
        }
        if (evAgentId) {
          return String(evAgentId) === targetAgentId || String(evAgentId) === targetSessionId
        }
        // 全局 ctx 总线上无标识事件一律丢弃，避免并发串台
        return scopeCtx !== this.ctx
      }

      /** 严格校验 session/event 是否属于当前 session，防止并发执行时串台 */
      const isOwnSessionEvent = (session) => {
        if (!session) return false
        if (agent?.session && session === agent.session) return true
        const evSessionId = typeof session === 'string' ? session : session?.id
        if (!evSessionId) return false
        return String(evSessionId) === targetSessionId || String(evSessionId) === targetAgentId
      }

      const handleStreamEvent = (payload) => {
        if (!isOwnStreamEvent(payload)) return
        const frame = payload?.frame || payload
        if (frame?.type === 'start') {
          currentStepText = ''
          return
        }
        if (frame?.type === 'chunk') {
          const chunk = frame.chunk
          if (chunk?.type === 'error') {
            const errObj = chunk.error || chunk.failure || chunk
            lastTurnError = {
              code: String(errObj?.code || 'LLM_STREAM_ERROR'),
              message: String(errObj?.message || 'LLM 流式调用失败'),
            }
            return
          }
          const { text, reasoning } = extractChunkDelta(chunk)
          if (text || reasoning) {
            if (text) {
              currentStepText += text
              if (currentStepText.trim()) lastNonEmptyStepText = currentStepText
            }
            emit({
              type: 'delta',
              text,
              content: text,
              ...(reasoning ? { reasoning } : {}),
              jobId,
              botId,
              sessionId,
            })
          }
        } else if (frame?.type === 'end') {
          const fr = frame?.outcome?.finishReason ?? frame?.finishReason
          if (fr != null && String(fr).trim()) {
            lastFinishReason = String(fr).trim()
          }
          if (frame?.outcome?.kind === 'error' || frame?.outcome?.kind === 'abandoned') {
            const errObj = frame.outcome.error || frame.outcome.failure || frame.outcome
            if (frame.outcome.kind === 'error' || !abortController.signal.aborted) {
              lastTurnError = {
                code: String(errObj?.code || 'LLM_STREAM_ERROR'),
                message: String(errObj?.message || 'LLM 流式调用失败'),
              }
            }
          }
        }
      }

      // 优雅结束当前轮并发出 needs_input 帧（必须在 ask_owner 的 tool/result 正常落帧后调用，避免 tool 被 cancel 标为 isError）
      const finalizeNeedsInput = (fallbackPayload = null) => {
        if (needsInputTriggered) return
        const payload = pendingNeedsInput || fallbackPayload
        if (!payload) return
        needsInputTriggered = true
        jobEntry.needsInputTriggered = true
        emit({
          type: 'needs_input',
          question: String(payload?.question || '需要你的确认或补充信息'),
          options: Array.isArray(payload?.options) ? payload.options : undefined,
          recommendedIndex: Number.isInteger(payload?.recommendedIndex) ? payload.recommendedIndex : undefined,
          fields: Array.isArray(payload?.fields) ? payload.fields : undefined,
          reason: payload?.reason ? String(payload.reason) : undefined,
          contextSummary: payload?.contextSummary ? String(payload.contextSummary) : payload?.reason ? String(payload.reason) : undefined,
          callId: payload?.callId ? String(payload.callId) : undefined,
          askToolCallId: payload?.askToolCallId ? String(payload.askToolCallId) : payload?.callId ? String(payload.callId) : undefined,
          jobId,
          botId,
          sessionId,
        })
        try {
          agent.cancel?.('user', { keepInbox: false })
        } catch {
          /* ignore */
        }
      }

      // 注册 ask_owner 挂起回调（仅记录待挂起载荷，不立即 cancel，待 ask_owner 正常返回并产生 tool/result 后再优雅结束）
      const needsInputHandler = (payload) => {
        if (needsInputTriggered || pendingNeedsInput) return
        pendingNeedsInput = payload || { question: '需要你的确认或补充信息' }
      }
      registeredNeedsInputKeys = [...new Set([sessionId, targetSessionId, activeDshSessionId].filter(Boolean))]
      for (const key of registeredNeedsInputKeys) {
        this.sessionNeedsInputHandlers.set(key, needsInputHandler)
      }

      // 订阅流式文本增量（同时兼容 dsh 原生 agent/assistant-stream 与旧版/测试 agent/stream）
      if (typeof scopeCtx?.on === 'function') {
        listeners.push(scopeCtx.on('agent/assistant-stream', handleStreamEvent))
        listeners.push(scopeCtx.on('agent/stream', handleStreamEvent))

        const pendingPtcSubCalls = new Map()
        const ptcSubCallsByParent = new Map()

        const flattenContentBlocks = (val) => {
          if (!Array.isArray(val)) return val
          const textParts = []
          let allTextLike = true
          for (const block of val) {
            if (typeof block === 'string') {
              textParts.push(block)
            } else if (block && typeof block === 'object') {
              if (typeof block.text === 'string') {
                textParts.push(block.text)
              } else if (typeof block.content === 'string') {
                textParts.push(block.content)
              } else if (Array.isArray(block.content)) {
                const nested = flattenContentBlocks(block.content)
                if (typeof nested === 'string') {
                  textParts.push(nested)
                } else {
                  allTextLike = false
                }
              } else {
                allTextLike = false
              }
            } else {
              allTextLike = false
            }
          }
          if (allTextLike && textParts.length > 0) return textParts.join('\n')
          if (textParts.length > 0 && val.every((b) => typeof b === 'string' || (b && typeof b === 'object' && ('text' in b || 'content' in b)))) {
            return textParts.join('\n')
          }
          return val
        }

        const formatToolError = (err) => {
          if (err == null) return ''
          if (typeof err === 'string') return err
          if (typeof err === 'object') {
            if (typeof err.message === 'string' && err.message.trim()) return err.message
            if (typeof err.reason === 'string' && err.reason.trim()) return err.reason
            if (typeof err.text === 'string' && err.text.trim()) return err.text
            if (typeof err.error === 'string' && err.error.trim()) return err.error
            if (Array.isArray(err.content)) {
              const flattened = flattenContentBlocks(err.content)
              if (typeof flattened === 'string' && flattened.trim()) return flattened
            }
            try {
              return JSON.stringify(err)
            } catch {
              return String(err)
            }
          }
          return String(err)
        }

        const upsertPtcSubCall = (parentCallId, subEntry) => {
          if (!parentCallId) return []
          let list = ptcSubCallsByParent.get(parentCallId)
          if (!list) {
            list = []
            ptcSubCallsByParent.set(parentCallId, list)
          }
          const idx = list.findIndex((item) => item.callId && item.callId === subEntry.callId)
          if (idx >= 0) {
            list[idx] = { ...list[idx], ...subEntry }
          } else {
            list.push(subEntry)
          }
          return list.map((item) => ({ ...item }))
        }

        // 订阅 session 事件（工具调用、PTC 子调用、工具结果与步数上限控制）
        listeners.push(
          scopeCtx.on('session/event', (session, event) => {
            if (!isOwnSessionEvent(session)) return
            const type = String(event?.type || '')
            if (type === 'step/start') {
              if (pendingNeedsInput || needsInputTriggered) {
                finalizeNeedsInput()
                return
              }
              stepCount += 1
              currentStepText = ''
              finalAssistantText = ''
              lastTurnError = null
              if (stepCount > maxSteps) {
                maxStepsReached = true
                try {
                  agent.cancel?.('user')
                } catch {
                  /* ignore */
                }
              }
            } else if (type === 'tool/call' || type === 'tool_call') {
              if (needsInputTriggered) return
              const data = event?.data || event
              const callId = String(data?.toolCallId || data?.callId || data?.id || '')
              const toolName = String(data?.toolName || data?.name || data?.tool || '')
              const rawArgs = data?.args ?? data?.input ?? data?.arguments
              let args = {}
              if (rawArgs !== undefined && rawArgs !== null) {
                if (typeof rawArgs === 'string') {
                  try {
                    args = JSON.parse(rawArgs)
                  } catch {
                    args = rawArgs
                  }
                } else {
                  args = rawArgs
                }
              }
              if (callId) pendingToolCalls.set(callId, { toolName, startedAt: Date.now() })
              const description =
                args && typeof args === 'object' && typeof args.description === 'string'
                  ? args.description
                  : undefined
              emit({
                type: 'tool_call',
                callId,
                toolCallId: callId,
                name: toolName,
                toolName,
                args,
                ...(description ? { description } : {}),
                step: stepCount || 1,
                jobId,
                botId,
                sessionId,
              })
            } else if (type === 'tool/ptc-dispatch-start') {
              if (needsInputTriggered) return
              const data = event?.data || event
              const parentCallId = String(data?.parentCallId || data?.rootCallId || '')
              const callId = String(data?.subCallId || data?.callId || data?.id || '')
              const toolName = String(data?.name || data?.toolName || '')
              const args = data?.arguments ?? data?.args ?? {}
              const startedAt = Number.isFinite(Number(event?.time)) ? Number(event.time) : Date.now()
              if (callId) pendingPtcSubCalls.set(callId, { parentCallId, startedAt, toolName })
              const subEntry = {
                callId,
                toolName,
                args,
                result: undefined,
                ok: null,
                status: 'running',
                durationMs: null,
              }
              const subCalls = upsertPtcSubCall(parentCallId, subEntry)
              emit({
                type: 'tool_subcall',
                phase: 'start',
                parentCallId,
                ...subEntry,
                subCalls,
                step: stepCount || 1,
                jobId,
                botId,
                sessionId,
              })
            } else if (type === 'tool/ptc-dispatch') {
              if (needsInputTriggered) return
              const data = event?.data || event
              const callId = String(data?.subCallId || data?.callId || data?.id || '')
              const pendingSub = callId ? pendingPtcSubCalls.get(callId) : undefined
              if (callId) pendingPtcSubCalls.delete(callId)
              const parentCallId = String(data?.parentCallId || data?.rootCallId || pendingSub?.parentCallId || '')
              const toolName = String(data?.name || data?.toolName || pendingSub?.toolName || '')
              const args = data?.arguments ?? data?.args ?? {}
              const contentBlocks = data?.content
              const hasContentError = Array.isArray(contentBlocks) && contentBlocks.some((b) => Boolean(b?.isError))
              const failed = Boolean(data?.isError || hasContentError || data?.error || data?.ok === false)
              const endTime = Number.isFinite(Number(event?.time)) ? Number(event.time) : Date.now()
              const durationMs = Number.isFinite(Number(data?.durationMs))
                ? Number(data.durationMs)
                : pendingSub?.startedAt != null
                  ? Math.max(0, endTime - pendingSub.startedAt)
                  : null
              const rawResult = contentBlocks ?? data?.result ?? data?.output ?? data?.summary
              const result = flattenContentBlocks(rawResult)
              const errorText = failed
                ? formatToolError(data?.error) ||
                  (typeof result === 'string' && result.trim() ? result : '') ||
                  ''
                : undefined
              const subEntry = {
                callId,
                toolName,
                args,
                result,
                ok: !failed,
                status: failed ? 'error' : 'done',
                durationMs,
                ...(errorText ? { error: errorText } : {}),
              }
              const subCalls = upsertPtcSubCall(parentCallId, subEntry)
              emit({
                type: 'tool_subcall',
                phase: 'done',
                parentCallId,
                ...subEntry,
                subCalls,
                step: stepCount || 1,
                jobId,
                botId,
                sessionId,
              })
            } else if (type === 'tool/result' || type === 'tool_result') {
              if (needsInputTriggered) return
              const data = event?.data || event
              const msg = data?.message && typeof data.message === 'object' ? data.message : null
              const callId = String(
                msg?.toolCallId || msg?.source?.callId || data?.toolCallId || data?.callId || data?.id || '',
              )
              const pending = callId ? pendingToolCalls.get(callId) : undefined
              if (callId) pendingToolCalls.delete(callId)
              const toolName = String(msg?.toolName || data?.toolName || data?.name || pending?.toolName || '')
              const isNeedsInputCompletion =
                Boolean(pendingNeedsInput) && (toolName === 'ask_owner' || toolName === 'run_code')
              const msgContent = msg?.content
              const hasContentError =
                Boolean(msgContent?.[0]?.isError) ||
                (Array.isArray(msgContent) && msgContent.some((b) => Boolean(b?.isError)))
              const failed = isNeedsInputCompletion
                ? false
                : Boolean(
                    msg?.isError ||
                    hasContentError ||
                    data?.isError ||
                    data?.failed ||
                    data?.error ||
                    data?.ok === false,
                  )
              const startedAt = pending?.startedAt
              const durationMs = Number.isFinite(Number(data?.durationMs))
                ? Number(data.durationMs)
                : startedAt != null
                  ? Math.max(0, Date.now() - startedAt)
                  : undefined
              const rawResult = msgContent ?? data?.result ?? data?.output ?? data?.summary
              const result = flattenContentBlocks(rawResult)
              const errorText = failed
                ? formatToolError(data?.error) ||
                  (typeof result === 'string' && result.trim() ? result : '') ||
                  (typeof data?.message === 'string' ? data.message : '') ||
                  ''
                : undefined
              const subCalls = callId ? ptcSubCallsByParent.get(callId) : undefined
              if (callId && subCalls) ptcSubCallsByParent.delete(callId)
              emit({
                type: 'tool_result',
                callId,
                toolCallId: callId,
                name: toolName,
                toolName,
                result,
                ...(errorText ? { error: errorText } : {}),
                ...(Array.isArray(subCalls) && subCalls.length > 0 ? { subCalls } : {}),
                failed,
                ok: !failed,
                status: failed ? 'error' : 'done',
                ...(durationMs !== undefined ? { durationMs } : {}),
                step: stepCount || 1,
                jobId,
                botId,
                sessionId,
              })
              if (isNeedsInputCompletion) {
                finalizeNeedsInput()
              }
            } else if (type === 'assistant/message') {
              const msg = event?.data?.message || event?.message
              if (msg?.finishReason != null && String(msg.finishReason).trim()) {
                lastFinishReason = String(msg.finishReason).trim()
              }
              const { text, hasToolCalls } = inspectAssistantMessage(msg)
              if (text.trim()) {
                lastAssistantText = text
                if (!hasToolCalls) {
                  finalAssistantText = text
                }
              }
            } else if (type === 'turn/end') {
              const reason = event?.data?.reason
              if (reason?.kind === 'error') {
                const errObj = reason.error || reason
                lastTurnError = {
                  code: String(errObj?.code || 'BOT_TURN_ERROR'),
                  message: String(errObj?.message || 'dsh turn 执行失败'),
                }
              }
            }
          }),
        )
      }

      // 绑定外部/cancel 中止信号到 agent.cancel
      const onJobAbort = () => {
        try {
          agent.cancel?.('user')
        } catch {
          /* ignore */
        }
      }
      abortController.signal.addEventListener('abort', onJobAbort, { once: true })

      // 唤醒 dsh 原生 agent-loop
      const promptText = buildUserPrompt({
        task: params?.task,
        messages: params?.messages,
        context: params?.context,
      })

      const userMessage = {
        id: `msg_${crypto.randomUUID()}`,
        role: 'user',
        content: [{ type: 'text', text: promptText }],
        source: { kind: 'user' },
      }

      if (typeof agent.followup === 'function') {
        agent.followup(userMessage)
      } else if (typeof agent.send === 'function') {
        agent.send(userMessage, 'next-turn', true)
      } else {
        throw new Error('dsh agent 缺少 followup/send 驱动接口')
      }

      if (typeof agent.whenIdle === 'function') {
        await agent.whenIdle()
      }

      if (pendingNeedsInput && !needsInputTriggered) {
        finalizeNeedsInput()
      }

      if (!needsInputTriggered) {
        const finalReply =
          finalAssistantText ||
          (currentStepText.trim() ? currentStepText : '') ||
          lastAssistantText ||
          extractLastAssistantText(agent.session) ||
          lastNonEmptyStepText
        if (lastTurnError) {
          emit({
            type: 'error',
            code: lastTurnError.code || 'BOT_EXECUTION_FAILED',
            message: lastTurnError.message || 'dsh 执行失败',
            jobId,
            botId,
            sessionId,
          })
        } else {
          const truncated = Boolean(maxStepsReached || lastFinishReason === 'length')
          emit({
            type: 'done',
            output: finalReply,
            reply: finalReply,
            text: finalReply,
            steps: stepCount,
            toolExecutorMode: String(botConfig?.toolExecutorMode || DEFAULT_TOOL_EXECUTOR_MODE).trim() || DEFAULT_TOOL_EXECUTOR_MODE,
            aborted: abortController.signal.aborted,
            ...(maxStepsReached ? { maxStepsReached: true } : {}),
            ...(truncated ? { truncated: true } : {}),
            ...(lastFinishReason ? { finishReason: lastFinishReason } : {}),
            jobId,
            botId,
            sessionId,
          })
        }
      }
    } catch (err) {
      if (!needsInputTriggered) {
        emit({
          type: 'error',
          code: abortController.signal.aborted ? 'JOB_CANCELLED' : 'BOT_EXECUTION_FAILED',
          message: err?.message || String(err),
          jobId,
          botId,
          sessionId,
        })
      }
    } finally {
      for (const key of registeredNeedsInputKeys) {
        this.sessionNeedsInputHandlers.delete(key)
      }
      this.activeJobs.delete(jobId)
      if (externalSignal) {
        externalSignal.removeEventListener('abort', onExternalAbort)
      }
      for (const disposeListener of listeners) {
        try {
          if (typeof disposeListener === 'function') disposeListener()
        } catch {
          /* ignore */
        }
      }
      if (ownedTemporaryHandle && handle && typeof handle.dispose === 'function') {
        try {
          await handle.dispose()
        } catch {
          /* ignore */
        }
        await this.releaseDshSession(activeDshSessionId)
      }
    }
  }

  /** 插件卸载时清理所有活跃任务与缓存会话 */
  async dispose() {
    for (const [jobId] of this.activeJobs) {
      this.cancel(jobId)
    }
    this.activeJobs.clear()
    this.sessionNeedsInputHandlers.clear()
    const handles = [...this.sessionHandles.values()]
    this.sessionHandles.clear()
    for (const item of handles) {
      try {
        await item.handle?.dispose?.()
      } catch {
        /* ignore */
      }
      if (item.dshSessionId) {
        await this.releaseDshSession(item.dshSessionId)
      }
    }
  }
}
