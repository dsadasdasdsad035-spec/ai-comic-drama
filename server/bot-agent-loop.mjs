/**
 * 子 Bot 真 Agent Loop（多轮 Tool-Calling 执行引擎）。
 *
 * 特性：
 * - 多轮 /v1/chat/completions（stream: true + tools），实时广播 job.step.delta；
 * - Bot 级工具与 MCP 白名单校验（bot.toolIds / bot.mcpServerIds）；
 * - 内置 ask_owner 系统工具触发 needs_input 断点挂起并返回完整 messages 快照；
 * - 上下文 Token/字符预算压缩（默认 48K chars，截断早期冗长 tool 返回并保留首尾摘要）；
 * - 全程透传 AbortSignal 实现取消与超时熔断。
 */
import { readBotMemory } from './bot-memory.mjs'
import { listMcpToolsForBot, callMcpTool } from './mcp-hub.mjs'
import { publishBotEvent } from './bot-event-bus.mjs'

export const DEFAULT_MAX_STEPS = 12
export const DEFAULT_TOOL_TIMEOUT_MS = 30_000
export const DEFAULT_MAX_CONTEXT_CHARS = 48_000

export const ASK_OWNER_TOOL_SCHEMA = {
  type: 'function',
  function: {
    name: 'ask_owner',
    description:
      '当缺少关键业务信息、需要用户拍板方案或确认高风险操作时调用此工具挂起当前任务并向用户发起结构化追问。',
    parameters: {
      type: 'object',
      properties: {
        question: { type: 'string', description: '向用户提出的清晰问题（单行，建议 <= 140 字）' },
        options: {
          type: 'array',
          items: { type: 'string' },
          description: '可选的快捷选项列表（2~5 项）',
        },
        recommendedIndex: {
          type: 'integer',
          description: '推荐选项在 options 中的 0-based 索引（可选）',
        },
        contextSummary: {
          type: 'string',
          description: '当前进展与需要用户决策的背景摘要（可选）',
        },
      },
      required: ['question'],
    },
  },
}

export function buildBotSystemPrompt(bot) {
  const base = bot?.soul || `你是 ${bot?.name || bot?.id || 'Bot'}。`
  const parts = [base]
  const memory = bot?.id ? readBotMemory(bot.id).trim() : ''
  if (memory) {
    parts.push(`## 长期记忆（Memory Journal）\n${memory}`)
  }
  if (Array.isArray(bot?.skillIds) && bot.skillIds.length > 0 && !bot.skillIds.includes('*')) {
    parts.push(`## 绑定技能\n${bot.skillIds.join(', ')}`)
  }
  return parts.join('\n\n')
}

function estimateMessagesChars(messages) {
  let total = 0
  for (const m of messages) {
    if (typeof m?.content === 'string') total += m.content.length
    else if (m?.content) total += JSON.stringify(m.content).length
    if (Array.isArray(m?.tool_calls)) total += JSON.stringify(m.tool_calls).length
  }
  return total
}

/**
 * 上下文预算压缩：当总字符数超出 maxContextChars 时，
 * 优先截断较早的冗长 tool 消息，保留首尾摘要。
 */
export function compactMessagesIfNeeded(messages, maxContextChars = DEFAULT_MAX_CONTEXT_CHARS) {
  if (estimateMessagesChars(messages) <= maxContextChars) return messages
  const next = messages.map((m) => ({ ...m }))
  // 保留 system(0) 与最近 2 条消息，压缩中间较长的 tool 输出
  const protectTail = Math.max(1, next.length - 2)
  for (let i = 1; i < protectTail; i += 1) {
    if (estimateMessagesChars(next) <= maxContextChars) break
    const msg = next[i]
    if (msg.role === 'tool' && typeof msg.content === 'string' && msg.content.length > 600) {
      const head = msg.content.slice(0, 220)
      const tail = msg.content.slice(-180)
      msg.content = `${head}\n...[上下文压缩：已省略 ${msg.content.length - 400} 字符]...\n${tail}`
    }
  }
  return next
}

function isToolAllowedForBot(bot, toolName) {
  if (toolName === 'ask_owner') return true
  if (toolName.startsWith('mcp:')) {
    const parts = toolName.split(':')
    const serverId = parts[1] || ''
    const allowedMcp = Array.isArray(bot?.mcpServerIds) ? bot.mcpServerIds : []
    return Boolean(serverId && (allowedMcp.includes('*') || allowedMcp.includes(serverId)))
  }
  const allowedTools = Array.isArray(bot?.toolIds) ? bot.toolIds : []
  if (allowedTools.includes('*')) return true
  return allowedTools.includes(toolName)
}

async function discoverBotTools(bot, extraTools = []) {
  const tools = [ASK_OWNER_TOOL_SCHEMA]
  for (const t of Array.isArray(extraTools) ? extraTools : []) {
    const name = t?.function?.name || t?.name
    if (!name || name === 'ask_owner') continue
    if (!isToolAllowedForBot(bot, name)) continue
    tools.push(
      t.type === 'function'
        ? t
        : {
            type: 'function',
            function: {
              name,
              description: String(t.description || ''),
              parameters: t.parameters || { type: 'object', properties: {} },
            },
          },
    )
  }

  if (Array.isArray(bot?.mcpServerIds) && bot.mcpServerIds.length > 0) {
    try {
      const mcpRes = await listMcpToolsForBot(bot.mcpServerIds)
      for (const mt of mcpRes?.tools || []) {
        tools.push({
          type: 'function',
          function: {
            name: mt.qualifiedName,
            description: mt.description || `MCP 工具 ${mt.qualifiedName}`,
            parameters: mt.inputSchema && Object.keys(mt.inputSchema).length > 0 ? mt.inputSchema : { type: 'object', properties: {} },
          },
        })
      }
    } catch {
      // MCP 发现失败不阻断主循环
    }
  }
  return tools
}

async function parseCompletionResponse(res, { onDelta }) {
  const ct = String(res.headers?.get?.('content-type') || '').toLowerCase()
  if (!ct.includes('text/event-stream') || !res.body) {
    const payload = await res.json().catch(() => ({}))
    const choice = payload?.choices?.[0] || {}
    const msg = choice?.message || {}
    const content = String(msg?.content || '')
    if (content && onDelta) onDelta(content)
    return {
      content,
      toolCalls: Array.isArray(msg?.tool_calls) ? msg.tool_calls : [],
      finishReason: choice?.finish_reason || 'stop',
      modelUsed: payload?.model || '',
    }
  }

  // 流式 SSE 解析
  const reader = res.body.getReader()
  const decoder = new TextDecoder()
  let buf = ''
  let content = ''
  let finishReason = 'stop'
  let modelUsed = ''
  const toolCallsByIndex = new Map()

  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    buf += decoder.decode(value, { stream: true })
    const lines = buf.split('\n')
    buf = lines.pop() || ''
    for (const rawLine of lines) {
      const line = rawLine.trim()
      if (!line.startsWith('data:')) continue
      const dataStr = line.slice(5).trim()
      if (!dataStr || dataStr === '[DONE]') continue
      let chunk
      try {
        chunk = JSON.parse(dataStr)
      } catch {
        continue
      }
      if (chunk?.model) modelUsed = chunk.model
      const choice = chunk?.choices?.[0]
      if (!choice) continue
      if (choice.finish_reason) finishReason = choice.finish_reason
      const delta = choice.delta || {}
      if (typeof delta.content === 'string' && delta.content) {
        content += delta.content
        if (onDelta) onDelta(delta.content)
      }
      if (Array.isArray(delta.tool_calls)) {
        for (const tc of delta.tool_calls) {
          const idx = Number(tc.index ?? 0)
          const cur = toolCallsByIndex.get(idx) || {
            id: tc.id || `call_${idx}_${Date.now().toString(36)}`,
            type: 'function',
            function: { name: '', arguments: '' },
          }
          if (tc.id) cur.id = tc.id
          if (tc.function?.name) cur.function.name += tc.function.name
          if (tc.function?.arguments) cur.function.arguments += tc.function.arguments
          toolCallsByIndex.set(idx, cur)
        }
      }
    }
  }

  const toolCalls = [...toolCallsByIndex.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([, v]) => v)

  return { content, toolCalls, finishReason, modelUsed }
}

async function runWithTimeout(fn, timeoutMs, signal) {
  if (signal?.aborted) throw new Error('任务已取消')
  const controller = new AbortController()
  const onAbort = () => controller.abort()
  signal?.addEventListener?.('abort', onAbort, { once: true })
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    return await fn(controller.signal)
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener?.('abort', onAbort)
  }
}

export async function runBotAgentLoop({
  bot,
  task,
  context = '',
  messages: initialMessages = null,
  maxSteps = DEFAULT_MAX_STEPS,
  toolTimeoutMs = DEFAULT_TOOL_TIMEOUT_MS,
  maxContextChars = DEFAULT_MAX_CONTEXT_CHARS,
  gatewayUrl,
  internalToken,
  signal,
  jobId = '',
  itemId = null,
  sessionId = '',
  extraTools = [],
  toolExecutor = null,
  fetchImpl = fetch,
} = {}) {
  if (signal?.aborted) throw new Error('任务已取消')

  const base = String(gatewayUrl || process.env.SB_STUDIO_BASE_URL || 'http://127.0.0.1:5273').replace(/\/+$/, '')
  const model = bot?.modelId || 'default'
  const tools = await discoverBotTools(bot, extraTools)

  let messages =
    Array.isArray(initialMessages) && initialMessages.length > 0
      ? initialMessages.map((m) => ({ ...m }))
      : [
          { role: 'system', content: buildBotSystemPrompt(bot) },
          {
            role: 'user',
            content: context ? `【背景上下文】\n${context}\n\n【委派任务】\n${task}` : String(task || ''),
          },
        ]

  let lastModelUsed = model
  const toolLogs = []

  for (let step = 1; step <= maxSteps; step += 1) {
    if (signal?.aborted) throw new Error('任务已取消')
    messages = compactMessagesIfNeeded(messages, maxContextChars)

    const headers = { 'Content-Type': 'application/json' }
    if (internalToken) headers['x-studio-internal'] = internalToken

    const res = await fetchImpl(`${base}/v1/chat/completions`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        model,
        messages,
        tools,
        stream: true,
      }),
      signal,
    })

    if (!res.ok) {
      const errPayload = await res.json().catch(() => ({}))
      throw new Error(errPayload?.error?.message || errPayload?.message || `子 Bot 模型请求失败（HTTP ${res.status}）`)
    }

    const turn = await parseCompletionResponse(res, {
      onDelta: (delta) => {
        if (jobId || sessionId || itemId != null) {
          publishBotEvent({
            eventType: 'job.step.delta',
            itemId,
            jobId,
            sessionId,
            persist: false,
            payload: { botId: bot?.id || '', step, delta },
          })
        }
      },
    })

    if (turn.modelUsed) lastModelUsed = turn.modelUsed

    // 无 tool_calls：正常结束循环
    if (!turn.toolCalls || turn.toolCalls.length === 0) {
      const output = String(turn.content || '').trim()
      if (!output) throw new Error('子 Bot 未返回有效内容')
      messages.push({ role: 'assistant', content: output })
      return {
        output,
        modelUsed: lastModelUsed,
        steps: step,
        toolLogs,
        messages,
      }
    }

    // 记录 assistant 的 tool_calls 消息
    messages.push({
      role: 'assistant',
      content: turn.content || '',
      tool_calls: turn.toolCalls,
    })

    // 检查是否触发内置 ask_owner 断点挂起（不消耗剩余步数）
    const askCall = turn.toolCalls.find((tc) => tc?.function?.name === 'ask_owner')
    if (askCall) {
      let args = {}
      try {
        args = JSON.parse(askCall.function.arguments || '{}')
      } catch {}
      const question = String(args?.question || '').trim() || '请补充关键信息以继续执行任务'
      const options = Array.isArray(args?.options) ? args.options.map(String) : []
      const recommendedIndex =
        Number.isInteger(args?.recommendedIndex) && args.recommendedIndex >= 0 ? args.recommendedIndex : null
      const contextSummary = String(args?.contextSummary || '').trim()
      // 预留 tool_call_id，待用户回复后作为 role:'tool' 续跑
      return {
        needsInput: true,
        question,
        options,
        recommendedIndex,
        contextSummary,
        askToolCallId: askCall.id,
        messages,
        modelUsed: lastModelUsed,
        steps: step,
        toolLogs,
      }
    }

    // 并行执行普通工具调用（带白名单校验与超时控制）
    const toolResults = await Promise.all(
      turn.toolCalls.map(async (tc) => {
        const name = String(tc?.function?.name || '').trim()
        let parsedArgs = {}
        try {
          parsedArgs = tc?.function?.arguments ? JSON.parse(tc.function.arguments) : {}
        } catch {
          return {
            toolCallId: tc.id,
            name,
            result: { ok: false, error: `工具参数 JSON 解析失败：${tc?.function?.arguments}` },
          }
        }

        if (!isToolAllowedForBot(bot, name)) {
          return {
            toolCallId: tc.id,
            name,
            result: { ok: false, error: `权限拒绝：Bot「${bot?.id}」未授权调用工具「${name}」` },
          }
        }

        try {
          const result = await runWithTimeout(
            async (toolSignal) => {
              if (name.startsWith('mcp:')) {
                const [, serverId, ...rest] = name.split(':')
                const toolName = rest.join(':')
                return callMcpTool({
                  serverId,
                  toolName,
                  args: parsedArgs,
                  allowedServerIds: Array.isArray(bot?.mcpServerIds) ? bot.mcpServerIds : [],
                  timeoutMs: toolTimeoutMs,
                })
              }
              if (typeof toolExecutor === 'function') {
                return toolExecutor({ name, args: parsedArgs, bot, signal: toolSignal })
              }
              return { ok: false, error: `未找到工具执行器：${name}` }
            },
            toolTimeoutMs,
            signal,
          )
          return { toolCallId: tc.id, name, result }
        } catch (e) {
          return {
            toolCallId: tc.id,
            name,
            result: { ok: false, error: e?.message || String(e) },
          }
        }
      }),
    )

    for (const tr of toolResults) {
      const contentStr = typeof tr.result === 'string' ? tr.result : JSON.stringify(tr.result)
      toolLogs.push({ step, name: tr.name, ok: tr.result?.ok !== false })
      messages.push({
        role: 'tool',
        tool_call_id: tr.toolCallId,
        name: tr.name,
        content: contentStr,
      })
    }
  }

  throw new Error(`子 Bot「${bot?.name || bot?.id}」超过最大执行步数（${maxSteps} 步）仍未完成`)
}
