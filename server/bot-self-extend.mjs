/**
 * 对话式 Bot 自扩展核心实现（bot_attach_mcp / bot_attach_skill）。
 *
 * 规则：
 * 1. 内置模板不可直接改写：若当前会话是内置模板且 autoFork=true，自动派生自定义 Bot
 *    并将当前会话切换至新自定义 Bot；否则拒绝并返回可读说明。
 * 2. 新增 MCP 必须先通过 testMcpServer 连通性测试，失败不落盘。
 * 3. 新增技能必须严格校验 skillId（防路径穿越），写入 <skillsRoot>/<skillId>/SKILL.md。
 * 4. 全部落盘均免重启 dsh，下一轮立即生效。
 */
import fs from 'node:fs'
import path from 'node:path'
import { deriveBotFromTemplate, getExpert, mergeCustomExperts } from './experts.mjs'
import { getSessionBotId, setSessionBotId } from './bot-sessions.mjs'
import { listMcpServers, safeMcpServerId, testMcpServer, upsertMcpServer } from './mcp-hub.mjs'

const SKILL_ID_RE = /^[a-z0-9][a-z0-9-_]{0,63}$/

export function safeSkillId(id) {
  const v = String(id || '').trim()
  if (!SKILL_ID_RE.test(v)) throw new Error(`技能 id 不合法（仅支持小写字母、数字、-、_）：${v || '(空)'}`)
  return v
}

function resolveEditableBot({ sessionId, botId, autoFork = true }) {
  const targetId = String(botId || '').trim() || getSessionBotId(sessionId)
  if (!targetId) {
    throw new Error('当前会话未绑定 Bot，请先在头部选择一个自定义 Bot 或从模板创建 Bot。')
  }
  const bot = getExpert(targetId)
  if (bot.source === 'builtin') {
    if (!autoFork) {
      throw new Error(`内置模板「${bot.name}」不可直接修改，请先派生为自定义 Bot。`)
    }
    const forked = deriveBotFromTemplate(bot.id)
    mergeCustomExperts([forked])
    if (sessionId) setSessionBotId(sessionId, forked.id)
    return { bot: getExpert(forked.id), forkedFrom: bot.id }
  }
  return { bot, forkedFrom: '' }
}

export async function attachMcpToBot({
  sessionId = '',
  botId = '',
  serverId = '',
  server = null,
  autoFork = true,
  timeoutMs,
} = {}) {
  let targetServerId = String(serverId || server?.id || '').trim()
  if (!targetServerId) return { ok: false, error: '缺少 serverId 或 server.id' }
  try {
    targetServerId = safeMcpServerId(targetServerId)
  } catch (e) {
    return { ok: false, error: e.message }
  }

  // 如果传入了新 MCP Server 定义，先做连通性测试，失败不落盘
  let registeredNew = false
  let discoveredTools = []
  if (server && typeof server === 'object') {
    const candidate = { ...server, id: targetServerId }
    const probe = await testMcpServer(candidate, { timeoutMs })
    if (!probe.ok) {
      return {
        ok: false,
        error: `MCP 服务「${targetServerId}」连通性测试失败，未保存：${probe.error}`,
        retryable: true,
      }
    }
    upsertMcpServer(candidate)
    registeredNew = true
    discoveredTools = probe.tools || []
  } else {
    const exists = listMcpServers().find((s) => s.id === targetServerId)
    if (!exists) {
      return { ok: false, error: `MCP 服务「${targetServerId}」尚未配置，请提供完整 server 配置（transport / url 或 command）` }
    }
  }

  let resolved
  try {
    resolved = resolveEditableBot({ sessionId, botId, autoFork })
  } catch (e) {
    return { ok: false, error: e?.message || String(e) }
  }

  const { bot, forkedFrom } = resolved
  const nextMcpIds = [...new Set([...(bot.mcpServerIds || []), targetServerId])]
  mergeCustomExperts([{ ...bot, mcpServerIds: nextMcpIds }])

  return {
    ok: true,
    botId: bot.id,
    botName: bot.name,
    forkedFrom,
    serverId: targetServerId,
    registeredNew,
    mcpServerIds: nextMcpIds,
    toolsCount: discoveredTools.length,
    summary: `已为 Bot「${bot.name}」绑定 MCP 服务「${targetServerId}」${forkedFrom ? `（已从内置模板 ${forkedFrom} 自动派生）` : ''}，下一轮可直接调用。`,
  }
}

export async function attachSkillToBot({
  sessionId = '',
  botId = '',
  skillId = '',
  content = '',
  autoFork = true,
  skillsRoot = path.join(process.cwd(), 'skills'),
} = {}) {
  let safeId
  try {
    safeId = safeSkillId(skillId)
  } catch (e) {
    return { ok: false, error: e.message }
  }

  let wroteSkillFile = ''
  if (typeof content === 'string' && content.trim()) {
    const rootResolved = path.resolve(skillsRoot)
    const dir = path.resolve(rootResolved, safeId)
    if (!dir.startsWith(`${rootResolved}${path.sep}`)) {
      return { ok: false, error: '非法技能路径' }
    }
    fs.mkdirSync(dir, { recursive: true })
    const file = path.join(dir, 'SKILL.md')
    fs.writeFileSync(file, `${content.trimEnd()}\n`, 'utf8')
    wroteSkillFile = file
  }

  let resolved
  try {
    resolved = resolveEditableBot({ sessionId, botId, autoFork })
  } catch (e) {
    return { ok: false, error: e?.message || String(e) }
  }

  const { bot, forkedFrom } = resolved
  const hasWildcard = Array.isArray(bot.skillIds) && bot.skillIds.includes('*')
  const nextSkillIds = hasWildcard ? [...bot.skillIds] : [...new Set([...(bot.skillIds || []), safeId])]
  mergeCustomExperts([{ ...bot, skillIds: nextSkillIds }])

  return {
    ok: true,
    botId: bot.id,
    botName: bot.name,
    forkedFrom,
    skillId: safeId,
    wroteSkillFile,
    skillIds: nextSkillIds,
    summary: `已为 Bot「${bot.name}」${wroteSkillFile ? '创建并' : ''}绑定技能「${safeId}」${forkedFrom ? `（已从内置模板 ${forkedFrom} 自动派生）` : ''}，下一轮可直接读取。`,
  }
}
