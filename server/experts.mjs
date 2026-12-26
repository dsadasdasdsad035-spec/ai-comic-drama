/**
 * 创意专家：仓库 experts/<id>/（内置）+ 宿主配置目录（自定义）。
 *
 * 自定义专家的权威来源是 `<状态根>/dsh/experts/<id>/manifest.json + soul.md`：
 * 宿主配置目录就是专家真正的「家」，本应用与 dsh 读的是同一份文件。
 * 早期版本把自定义专家存在设置库的 `creativeExperts` 里，首次读取时自动搬迁，
 * 搬迁后设置里的那份只当备份，不再回写。
 */
import fs from 'node:fs'
import path from 'node:path'
import { getSetting, listSkillInstalls, setSetting } from './db.mjs'
import { statePath } from './paths.mjs'
import { listAvailableSkillIds, skillsDir } from './skills.mjs'

const ID_RE = /^[a-z][a-z0-9-]{0,47}$/
const BUILTIN_ICON_NAMES = ['icon.svg', 'icon.png', 'icon.webp', 'icon.jpg', 'icon.jpeg']
/** 迁移完成标记：搬迁只做一次 */
const MIGRATED_KEY = 'creativeExpertsMigrated'

/**
 * 已知已下线/删除的旧内置技能 ID 集合：
 * 用于存量专家配置对账与迁移时精准清除悬空死链，不误伤用户自建或有效安装的技能。
 */
export const DEPRECATED_BUILTIN_SKILL_IDS = new Set([
  'byted-sol-seedance-prompt',
  'short-drama',
  'short-drama-assets',
  'short-drama-breakdown',
  'short-drama-develop',
  'short-drama-edit',
  'short-drama-image-prompts',
  'short-drama-novel-analyze',
  'short-drama-produce',
  'short-drama-review',
  'short-drama-storyboard',
  'short-drama-video-prompts',
  'short-drama-write',
  'seedance-prompt-render',
  'seedance-prompt-refine',
  'shotlist-intake',
  'transition-director',
  'script',
  'shotlist',
  'joins',
])

function collectRealAvailableSkillIds(appRoot = process.cwd()) {
  const available = new Set(listAvailableSkillIds(appRoot))
  try {
    for (const inst of listSkillInstalls() || []) {
      const id = String(inst?.id || '').trim()
      if (id) available.add(id)
    }
  } catch {
    /* DB 未打开时只看磁盘真实技能清单 */
  }
  return available
}

/**
 * 清理技能 ID 列表中的无效/已删引用（保持去重与原有顺序，恒保留 `*` 与所有真实存在的技能）。
 * - `onlyDeprecated: false`（默认）：移除所有不在 `availableIds` 中的技能 ID；
 * - `onlyDeprecated: true`：仅移除属于 `DEPRECATED_BUILTIN_SKILL_IDS` 且不在 `availableIds` 中的技能 ID。
 */
export function pruneStaleSkillIds(skillIds, availableIds, { onlyDeprecated = false } = {}) {
  const availableSet = availableIds instanceof Set
    ? availableIds
    : new Set((Array.isArray(availableIds) ? availableIds : []).map((s) => String(s || '').trim()).filter(Boolean))
  const raw = Array.isArray(skillIds) ? skillIds : []
  const next = []
  const removed = []
  const seen = new Set()
  for (const item of raw) {
    const id = String(item || '').trim()
    if (!id || seen.has(id)) continue
    seen.add(id)
    if (id === '*' || availableSet.has(id)) {
      next.push(id)
      continue
    }
    if (onlyDeprecated && !DEPRECATED_BUILTIN_SKILL_IDS.has(id)) {
      next.push(id)
      continue
    }
    removed.push(id)
  }
  const changed =
    removed.length > 0 ||
    next.length !== raw.length ||
    next.some((v, idx) => String(raw[idx] || '').trim() !== v)
  return { skillIds: next, removed, changed }
}

/** 自定义专家根：宿主配置目录下的 experts/ */
function customExpertsDir() {
  return statePath(process.cwd(), 'dsh', 'experts')
}

/** 快照/技能等派生目录不能当专家读，否则会被当成一个「没有 soul 的专家」 */
const RESERVED_DIRS = new Set(['compiled', 'skills'])

function builtinIconPath(dir) {
  for (const name of BUILTIN_ICON_NAMES) {
    const p = path.join(dir, name)
    if (fs.existsSync(p)) return p
  }
  return null
}

function resolveExpertIconUrl(id, manifestIconUrl, dir, source) {
  const explicit = String(manifestIconUrl || '').trim()
  if (explicit) return explicit.slice(0, 2000)
  if (source === 'builtin' && dir && builtinIconPath(dir)) {
    return `/api/experts/${id}/icon`
  }
  return ''
}

export function safeExpertId(id) {
  const v = String(id ?? '').trim()
  if (!ID_RE.test(v)) throw new Error(`专家 id 不合法：${v || '(空)'}`)
  return v
}

function repoExpertsDir() {
  return path.join(process.cwd(), 'experts')
}

function normalizeStringList(val) {
  if (!Array.isArray(val)) return []
  return [...new Set(val.map((v) => String(v || '').trim()).filter(Boolean))]
}

function normalizeOptionalId(val, maxLen = 120) {
  const s = String(val || '').trim()
  return s ? s.slice(0, maxLen) : ''
}

const WORKSPACE_MODES = new Set(['inherit', 'sandbox_dir', 'git_worktree'])

function normalizeWorkspaceMode(val) {
  const s = String(val || '').trim()
  return WORKSPACE_MODES.has(s) ? s : 'inherit'
}

function normalizeMemoryEnabled(val) {
  if (val === undefined || val === null) return true
  return Boolean(val)
}

function readBuiltinExpert(dir, id) {
  const manifestPath = path.join(dir, 'manifest.json')
  const soulPath = path.join(dir, 'soul.md')
  if (!fs.existsSync(manifestPath) || !fs.existsSync(soulPath)) return null
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'))
  const soul = fs.readFileSync(soulPath, 'utf8')
  const expertId = String(manifest.id || id).trim()
  if (expertId !== id) return null
  const modelId = normalizeOptionalId(manifest.modelId, 160)
  const defaultKbId = normalizeOptionalId(manifest.defaultKbId, 160)
  const mcpServerIds = normalizeStringList(manifest.mcpServerIds)
  const canDelegateTo = normalizeStringList(manifest.canDelegateTo)
  const memoryEnabled = normalizeMemoryEnabled(manifest.memoryEnabled)
  const knowledgeBaseIds = normalizeStringList(manifest.knowledgeBaseIds)
  const workspaceMode = normalizeWorkspaceMode(manifest.workspaceMode)
  return {
    id: expertId,
    name: String(manifest.name || expertId),
    description: String(manifest.description || ''),
    iconUrl: resolveExpertIconUrl(expertId, manifest.iconUrl, dir, 'builtin'),
    imageDescription: String(manifest.imageDescription || '').slice(0, 500),
    soul,
    skillIds: Array.isArray(manifest.skillIds) ? manifest.skillIds.map(String) : [],
    toolIds: Array.isArray(manifest.toolIds) ? manifest.toolIds.map(String) : [],
    ...(modelId ? { modelId } : {}),
    ...(defaultKbId ? { defaultKbId } : {}),
    ...(mcpServerIds.length ? { mcpServerIds } : {}),
    ...(canDelegateTo.length ? { canDelegateTo } : {}),
    memoryEnabled,
    knowledgeBaseIds,
    workspaceMode,
    source: 'builtin',
  }
}

export function listBuiltinExperts(appRoot = process.cwd()) {
  const root = path.join(appRoot, 'experts')
  if (!fs.existsSync(root)) return []
  const hasSkillsRoot = fs.existsSync(skillsDir(appRoot))
  const available = hasSkillsRoot ? collectRealAvailableSkillIds(appRoot) : null
  const out = []
  for (const ent of fs.readdirSync(root, { withFileTypes: true })) {
    if (!ent.isDirectory()) continue
    if (!ID_RE.test(ent.name)) continue
    const row = readBuiltinExpert(path.join(root, ent.name), ent.name)
    if (!row) continue
    if (available) {
      const pruned = pruneStaleSkillIds(row.skillIds, available, { onlyDeprecated: false })
      row.skillIds = pruned.skillIds
    }
    out.push(row)
  }
  return out.sort((a, b) => a.name.localeCompare(b.name, 'zh'))
}

export function getBuiltinExpert(id, appRoot = process.cwd()) {
  const safe = safeExpertId(id)
  const row = readBuiltinExpert(path.join(appRoot, 'experts', safe), safe)
  if (!row) throw new Error(`内置专家「${safe}」不存在`)
  if (fs.existsSync(skillsDir(appRoot))) {
    const pruned = pruneStaleSkillIds(row.skillIds, collectRealAvailableSkillIds(appRoot), { onlyDeprecated: false })
    row.skillIds = pruned.skillIds
  }
  return row
}

/**
 * 幂等对账存量专家的技能引用：
 * 1. 清理 `<stateRoot>/dsh/experts/<builtinId>/` 下历史残留的内置专家 `manifest.json`/`soul.md` 副本（不碰 `skills/` 软链目录），
 *    确保存量内置专家严格对齐最新默认技能；
 * 2. 清理存量自定义专家 `manifest.json` 中已删除/无效的技能引用，同时完整保留自定义 Bot 本体及用户手工勾选的全部有效技能（含 `*` 与已安装技能）。
 * 3. 无变化时不写盘，重复执行严格幂等。
 */
export function reconcileStoredExpertSkillRefs({
  appRoot = process.cwd(),
  removeAllMissing = false,
  log = () => {},
} = {}) {
  const root = customExpertsDir()
  const builtinIds = new Set(listBuiltinExperts(appRoot).map((b) => b.id))
  const available = collectRealAvailableSkillIds(appRoot)
  const cleanedBuiltins = []
  const updatedExperts = []

  let entries = []
  try {
    entries = fs.readdirSync(root, { withFileTypes: true })
  } catch {
    return { changed: false, cleanedBuiltins, updatedExperts, availableCount: available.size }
  }

  for (const entry of entries) {
    if (!entry.isDirectory() || RESERVED_DIRS.has(entry.name)) continue
    const id = entry.name
    if (!ID_RE.test(id)) continue
    const dir = path.join(root, id)

    if (builtinIds.has(id)) {
      // 内置专家权威来源是仓库 experts/<id>/：若状态目录误留旧 manifest.json / soul.md 副本则清除（保留 skills/ 软链目录）
      let removedAny = false
      for (const staleFile of ['manifest.json', 'soul.md']) {
        const full = path.join(dir, staleFile)
        if (fs.existsSync(full)) {
          fs.rmSync(full, { force: true })
          removedAny = true
        }
      }
      if (removedAny) {
        cleanedBuiltins.push(id)
        log(`[experts] 已清理内置专家「${id}」的过期本地覆盖，恢复对齐最新默认技能`)
      }
      continue
    }

    const manifestPath = path.join(dir, 'manifest.json')
    if (!fs.existsSync(manifestPath)) continue
    let manifest
    try {
      manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'))
    } catch {
      continue
    }
    if (!manifest || typeof manifest !== 'object') continue
    const rawSkillIds = Array.isArray(manifest.skillIds)
      ? manifest.skillIds
      : Array.isArray(manifest.skills)
        ? manifest.skills
        : []
    const pruned = pruneStaleSkillIds(rawSkillIds, available, { onlyDeprecated: !removeAllMissing })
    if (!pruned.changed && !('skills' in manifest)) continue
    const nextManifest = { ...manifest, skillIds: pruned.skillIds }
    delete nextManifest.skills
    const nextText = `${JSON.stringify(nextManifest, null, 2)}\n`
    const prevText = fs.readFileSync(manifestPath, 'utf8')
    if (prevText !== nextText) {
      fs.writeFileSync(manifestPath, nextText, 'utf8')
      updatedExperts.push({ id, removed: pruned.removed, skillIds: pruned.skillIds })
      if (pruned.removed.length > 0) {
        log(`[experts] 已从自定义 Bot「${id}」清理无效技能引用：${pruned.removed.join('、')}`)
      }
    }
  }

  return {
    changed: cleanedBuiltins.length > 0 || updatedExperts.length > 0,
    cleanedBuiltins,
    updatedExperts,
    availableCount: available.size,
  }
}

/** 把旧设置里的自定义专家搬到宿主配置目录；只做一次，失败不阻断读取 */
function migrateLegacyCustomExperts(log = () => {}, appRoot = process.cwd()) {
  try {
    if (getSetting(MIGRATED_KEY)) return
    const legacy = getSetting('creativeExperts')
    if (Array.isArray(legacy) && legacy.length) {
      const builtinIds = new Set(listBuiltinExperts(appRoot).map((b) => b.id))
      const available = collectRealAvailableSkillIds(appRoot)
      for (const row of legacy) {
        if (!row || typeof row !== 'object') continue
        const id = String(row.id || '').trim()
        if (!ID_RE.test(id) || builtinIds.has(id)) continue
        const rawSkillIds = Array.isArray(row.skillIds ?? row.skills) ? (row.skillIds ?? row.skills) : []
        const pruned = pruneStaleSkillIds(rawSkillIds, available, { onlyDeprecated: true })
        writeExpertFiles({
          id,
          name: row.name,
          description: row.description,
          skillIds: pruned.skillIds,
          toolIds: row.toolIds,
          soul: row.soul,
        })
      }
      log(`[experts] 已把 ${legacy.length} 个旧自定义专家搬迁到宿主配置目录`)
    }
    setSetting(MIGRATED_KEY, true)
  } catch (e) {
    const message = e?.message || String(e)
    // 读设置不需要库（例如纯编译器测试）时静默跳过，不当成故障
    if (!/DB 未打开/.test(message)) {
      log(`[experts] 旧自定义专家搬迁失败（保留设置库原值）：${message}`)
    }
  }
}

/** 写一个自定义专家 / Bot 到宿主配置目录 */
function writeExpertFiles(expert) {
  const id = safeExpertId(expert.id)
  const dir = path.join(customExpertsDir(), id)
  fs.mkdirSync(dir, { recursive: true })
  const modelId = normalizeOptionalId(expert.modelId, 160)
  const defaultKbId = normalizeOptionalId(expert.defaultKbId, 160)
  const templateId = normalizeOptionalId(expert.templateId, 80)
  const mcpServerIds = normalizeStringList(expert.mcpServerIds)
  const canDelegateTo = normalizeStringList(expert.canDelegateTo)
  const memoryEnabled = normalizeMemoryEnabled(expert.memoryEnabled)
  const knowledgeBaseIds = normalizeStringList(expert.knowledgeBaseIds)
  const workspaceMode = normalizeWorkspaceMode(expert.workspaceMode)
  const iconUrl = String(expert.iconUrl || '').trim().slice(0, 2000)
  const imageDescription = String(expert.imageDescription || '').slice(0, 500)
  const manifest = {
    id,
    name: String(expert.name || id).slice(0, 120),
    description: String(expert.description || '').slice(0, 500),
    ...(iconUrl ? { iconUrl } : {}),
    ...(imageDescription ? { imageDescription } : {}),
    skillIds: Array.isArray(expert.skillIds) ? expert.skillIds.map(String) : [],
    toolIds: Array.isArray(expert.toolIds) ? expert.toolIds.map(String) : [],
    ...(modelId ? { modelId } : {}),
    ...(defaultKbId ? { defaultKbId } : {}),
    ...(mcpServerIds.length ? { mcpServerIds } : {}),
    ...(templateId ? { templateId } : {}),
    ...(canDelegateTo.length ? { canDelegateTo } : {}),
    memoryEnabled,
    knowledgeBaseIds,
    workspaceMode,
    source: 'custom',
  }
  fs.writeFileSync(path.join(dir, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`, 'utf8')
  fs.writeFileSync(path.join(dir, 'soul.md'), String(expert.soul || ''), 'utf8')
  return { id, dir }
}

function readCustomExperts() {
  const root = customExpertsDir()
  let entries = []
  try {
    entries = fs.readdirSync(root, { withFileTypes: true })
  } catch {
    return []
  }
  const builtinIds = new Set(listBuiltinExperts().map((b) => b.id))
  const out = []
  for (const entry of entries) {
    if (!entry.isDirectory() || RESERVED_DIRS.has(entry.name)) continue
    const id = entry.name
    if (!ID_RE.test(id) || builtinIds.has(id)) continue
    const dir = path.join(root, id)
    const manifestPath = path.join(dir, 'manifest.json')
    const soulPath = path.join(dir, 'soul.md')
    // 只有半套文件说明是写坏的目录：跳过而不是抛错，避免一个坏专家拖垮整个列表
    if (!fs.existsSync(manifestPath) || !fs.existsSync(soulPath)) continue
    let manifest = {}
    try {
      manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'))
    } catch {
      continue
    }
    const modelId = normalizeOptionalId(manifest.modelId, 160)
    const defaultKbId = normalizeOptionalId(manifest.defaultKbId, 160)
    const templateId = normalizeOptionalId(manifest.templateId, 80)
    const mcpServerIds = normalizeStringList(manifest.mcpServerIds)
    const canDelegateTo = normalizeStringList(manifest.canDelegateTo)
    const memoryEnabled = normalizeMemoryEnabled(manifest.memoryEnabled)
    const knowledgeBaseIds = normalizeStringList(manifest.knowledgeBaseIds)
    const workspaceMode = normalizeWorkspaceMode(manifest.workspaceMode)
    out.push({
      id,
      name: String(manifest.name || id),
      description: String(manifest.description || ''),
      iconUrl: String(manifest.iconUrl || '').trim().slice(0, 2000),
      imageDescription: String(manifest.imageDescription || '').slice(0, 500),
      soul: fs.readFileSync(soulPath, 'utf8'),
      skillIds: Array.isArray(manifest.skillIds) ? manifest.skillIds.map(String) : [],
      toolIds: Array.isArray(manifest.toolIds) ? manifest.toolIds.map(String) : [],
      ...(modelId ? { modelId } : {}),
      ...(defaultKbId ? { defaultKbId } : {}),
      ...(mcpServerIds.length ? { mcpServerIds } : {}),
      ...(templateId ? { templateId } : {}),
      ...(canDelegateTo.length ? { canDelegateTo } : {}),
      memoryEnabled,
      knowledgeBaseIds,
      workspaceMode,
      source: 'custom',
    })
  }
  return out.sort((a, b) => a.name.localeCompare(b.name, 'zh'))
}

/** 内置 + 自定义；同 id 时自定义覆盖内置（不推荐，内置 id 应唯一） */
export function listAllExperts() {
  // 先搬迁再读：老用户第一次打开时设置库里的专家就出现在宿主配置目录里
  migrateLegacyCustomExperts((line) => console.log(line))
  const byId = new Map(listBuiltinExperts().map((e) => [e.id, e]))
  for (const c of readCustomExperts()) byId.set(c.id, c)
  return [...byId.values()].sort((a, b) => a.name.localeCompare(b.name, 'zh'))
}

export function getExpert(id) {
  const safe = safeExpertId(id)
  const custom = readCustomExperts().find((e) => e.id === safe)
  if (custom) return custom
  return getBuiltinExpert(safe)
}

function normalizeCustomRow(row, builtinIds) {
  const id = safeExpertId(row.id)
  if (builtinIds.has(id)) throw new Error(`不能覆盖内置模板「${id}」`)
  const modelId = normalizeOptionalId(row.modelId ?? row.model, 160)
  const defaultKbId = normalizeOptionalId(row.defaultKbId, 160)
  const templateId = normalizeOptionalId(row.templateId, 80)
  const mcpServerIds = normalizeStringList(row.mcpServerIds ?? row.mcpServers)
  const canDelegateTo = normalizeStringList(row.canDelegateTo)
  const memoryEnabled = normalizeMemoryEnabled(row.memoryEnabled)
  const knowledgeBaseIds = normalizeStringList(row.knowledgeBaseIds)
  const workspaceMode = normalizeWorkspaceMode(row.workspaceMode)
  const skillIds = Array.isArray(row.skillIds ?? row.skills) ? (row.skillIds ?? row.skills).map(String) : []
  const toolIds = Array.isArray(row.toolIds ?? row.allowedTools) ? (row.toolIds ?? row.allowedTools).map(String) : []
  const soul = String(row.soul ?? row.systemPrompt ?? '')
  return {
    id,
    name: String(row.name || id).slice(0, 120),
    description: String(row.description || '').slice(0, 500),
    iconUrl: String(row.iconUrl || '').trim().slice(0, 2000),
    imageDescription: String(row.imageDescription || '').slice(0, 500),
    soul,
    skillIds,
    toolIds,
    ...(modelId ? { modelId } : {}),
    ...(defaultKbId ? { defaultKbId } : {}),
    ...(mcpServerIds.length ? { mcpServerIds } : {}),
    ...(templateId ? { templateId } : {}),
    ...(canDelegateTo.length ? { canDelegateTo } : {}),
    memoryEnabled,
    knowledgeBaseIds,
    workspaceMode,
  }
}

function httpError(message, statusCode) {
  const err = new Error(message)
  err.statusCode = statusCode
  return err
}

function generateCustomExpertId() {
  const existing = new Set(listAllExperts().map((e) => e.id))
  for (let i = 0; i < 20; i += 1) {
    const candidate = `bot-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`
    if (ID_RE.test(candidate) && !existing.has(candidate)) return candidate
  }
  return `bot-${Date.now().toString(36)}`
}

/** 创建单个自定义 Bot / 专家 */
export function createCustomExpert(input = {}) {
  if (!input || typeof input !== 'object') throw httpError('请求体须为对象', 400)
  const builtinIds = new Set(listBuiltinExperts().map((e) => e.id))
  const rawId = String(input.id || '').trim()
  const id = rawId ? safeExpertId(rawId) : generateCustomExpertId()
  if (builtinIds.has(id)) {
    throw httpError(`不能使用内置系统 Bot ID「${id}」`, 403)
  }
  const existingCustom = readCustomExperts().find((e) => e.id === id)
  if (existingCustom) {
    throw httpError(`Bot「${id}」已存在`, 409)
  }
  const next = normalizeCustomRow({ ...input, id }, builtinIds)
  writeExpertFiles(next)
  return getExpert(id)
}

/** 更新单个自定义 Bot / 专家（支持部分字段 PATCH 与全量 PUT） */
export function updateCustomExpert(id, patch = {}) {
  const safe = safeExpertId(id)
  if (!patch || typeof patch !== 'object') throw httpError('请求体须为对象', 400)
  const builtinIds = new Set(listBuiltinExperts().map((e) => e.id))
  const existing = readCustomExperts().find((e) => e.id === safe)
  if (!existing) {
    if (builtinIds.has(safe)) {
      throw httpError(`内置系统 Bot「${safe}」不允许直接修改，请先派生为自定义 Bot`, 403)
    }
    throw httpError(`Bot「${safe}」不存在`, 404)
  }
  const merged = {
    ...existing,
    ...(patch.name !== undefined ? { name: patch.name } : {}),
    ...(patch.description !== undefined ? { description: patch.description } : {}),
    ...(patch.iconUrl !== undefined ? { iconUrl: patch.iconUrl } : {}),
    ...(patch.imageDescription !== undefined ? { imageDescription: patch.imageDescription } : {}),
    ...(patch.soul !== undefined || patch.systemPrompt !== undefined
      ? { soul: patch.soul ?? patch.systemPrompt ?? '' }
      : {}),
    ...(patch.skillIds !== undefined || patch.skills !== undefined
      ? { skillIds: patch.skillIds ?? patch.skills ?? [] }
      : {}),
    ...(patch.toolIds !== undefined || patch.allowedTools !== undefined
      ? { toolIds: patch.toolIds ?? patch.allowedTools ?? [] }
      : {}),
    ...(patch.modelId !== undefined || patch.model !== undefined
      ? { modelId: patch.modelId ?? patch.model ?? '' }
      : {}),
    ...(patch.defaultKbId !== undefined ? { defaultKbId: patch.defaultKbId } : {}),
    ...(patch.mcpServerIds !== undefined || patch.mcpServers !== undefined
      ? { mcpServerIds: patch.mcpServerIds ?? patch.mcpServers ?? [] }
      : {}),
    ...(patch.templateId !== undefined ? { templateId: patch.templateId } : {}),
    ...(patch.canDelegateTo !== undefined ? { canDelegateTo: patch.canDelegateTo } : {}),
    ...(patch.memoryEnabled !== undefined ? { memoryEnabled: patch.memoryEnabled } : {}),
    ...(patch.knowledgeBaseIds !== undefined ? { knowledgeBaseIds: patch.knowledgeBaseIds } : {}),
    ...(patch.workspaceMode !== undefined ? { workspaceMode: patch.workspaceMode } : {}),
    id: safe,
  }
  const next = normalizeCustomRow(merged, builtinIds)
  writeExpertFiles(next)
  return getExpert(safe)
}

/** 删除单个自定义 Bot / 专家（内置系统 Bot 禁止删除） */
export function deleteCustomExpert(id) {
  const safe = safeExpertId(id)
  const builtinIds = new Set(listBuiltinExperts().map((e) => e.id))
  if (builtinIds.has(safe)) {
    throw httpError(`内置系统 Bot「${safe}」禁止删除`, 403)
  }
  const dir = path.join(customExpertsDir(), safe)
  if (!fs.existsSync(dir)) {
    throw httpError(`Bot「${safe}」不存在`, 404)
  }
  fs.rmSync(dir, { recursive: true, force: true })
  return { id: safe, deleted: true }
}

export function mergeCustomExperts(incoming, { replace = false } = {}) {
  const builtinIds = new Set(listBuiltinExperts().map((e) => e.id))
  const base = replace ? [] : readCustomExperts()
  const byId = new Map(base.map((e) => [e.id, e]))
  if (!Array.isArray(incoming)) throw new Error('experts 须为数组')
  for (const row of incoming) {
    if (!row || typeof row !== 'object') continue
    const next = normalizeCustomRow(row, builtinIds)
    byId.set(next.id, next)
  }
  // 合并结果同样落盘：调用方不该关心「是新增还是覆盖」
  for (const row of byId.values()) writeExpertFiles(row)
  if (replace) removeExpertsNotIn(new Set(byId.keys()))
  return listAllExperts()
}

/** 删掉不在保留集合里的自定义专家目录（只动顶层 id 目录） */
function removeExpertsNotIn(keep) {
  const root = customExpertsDir()
  let entries = []
  try {
    entries = fs.readdirSync(root, { withFileTypes: true })
  } catch {
    return
  }
  for (const entry of entries) {
    if (!entry.isDirectory() || RESERVED_DIRS.has(entry.name) || keep.has(entry.name)) continue
    if (!ID_RE.test(entry.name)) continue
    fs.rmSync(path.join(root, entry.name), { recursive: true, force: true })
  }
}

export function saveCustomExperts(experts) {
  if (!Array.isArray(experts)) throw new Error('experts 须为数组')
  const builtinIds = new Set(listBuiltinExperts().map((e) => e.id))
  const normalized = []
  for (const row of experts) {
    if (!row || typeof row !== 'object') continue
    const next = normalizeCustomRow(row, builtinIds)
    writeExpertFiles(next)
    normalized.push(next)
  }
  removeExpertsNotIn(new Set(normalized.map((e) => e.id)))
  return normalized
}

/** 从内置模板库派生一份自定义 Bot 草稿（不落盘，由调用方保存） */
export function deriveBotFromTemplate(templateId, { id, name } = {}) {
  const tpl = getBuiltinExpert(templateId)
  const existingIds = new Set(listAllExperts().map((e) => e.id))
  let nextId = String(id || '').trim()
  if (!nextId) {
    let n = 1
    while (existingIds.has(`${tpl.id}-custom-${n}`)) n += 1
    nextId = `${tpl.id}-custom-${n}`
  }
  safeExpertId(nextId)
  return {
    id: nextId,
    name: String(name || `${tpl.name}（自定义）`).slice(0, 120),
    description: tpl.description,
    iconUrl: tpl.iconUrl || '',
    imageDescription: tpl.imageDescription || '',
    soul: tpl.soul,
    skillIds: [...tpl.skillIds],
    toolIds: [...tpl.toolIds],
    ...(tpl.modelId ? { modelId: tpl.modelId } : {}),
    ...(tpl.defaultKbId ? { defaultKbId: tpl.defaultKbId } : {}),
    ...(tpl.mcpServerIds?.length ? { mcpServerIds: [...tpl.mcpServerIds] } : {}),
    ...(tpl.canDelegateTo?.length ? { canDelegateTo: [...tpl.canDelegateTo] } : {}),
    memoryEnabled: normalizeMemoryEnabled(tpl.memoryEnabled),
    knowledgeBaseIds: normalizeStringList(tpl.knowledgeBaseIds),
    workspaceMode: normalizeWorkspaceMode(tpl.workspaceMode),
    templateId: tpl.id,
    source: 'custom',
  }
}

const ICON_MIME = {
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
}

/** @param {import('node:http').ServerResponse} res */
export function serveBuiltinExpertIcon(id, res) {
  const safe = safeExpertId(id)
  const dir = path.join(repoExpertsDir(), safe)
  const file = builtinIconPath(dir)
  if (!file) {
    res.statusCode = 404
    res.end()
    return
  }
  const ext = path.extname(file).toLowerCase()
  res.statusCode = 200
  res.setHeader('Content-Type', ICON_MIME[ext] || 'application/octet-stream')
  res.setHeader('Cache-Control', 'public, max-age=3600')
  fs.createReadStream(file).pipe(res)
}