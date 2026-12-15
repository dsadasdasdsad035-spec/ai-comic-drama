/**
 * DshBotRunner：在 deepseek-harness（dsh）宿主内通过原生 ctx.agents / dsh-agent-loop /
 * dsh-session / dsh-tools 管线执行子 Bot，并将执行轨迹映射为标准 NDJSON 事件流。
 */
import crypto from 'node:crypto'

const DEFAULT_MAX_STEPS = 12

/** 从 botConfig 与执行上下文拼装 Bot 专属系统提示词（soul + 分层 memory + 上下文） */
function buildBotSystemSections(botId, botConfig = {}, context = null) {
  const parts = []
  const displayName = String(botConfig?.name || botId || 'Bot')
  const role = String(botConfig?.role || '').trim()
  parts.push(`你是 ${displayName}${role ? `（${role}）` : ''}。`)

  const soul = String(botConfig?.soul || botConfig?.systemPrompt || botConfig?.prompt || '').trim()
  if (soul) parts.push(`## 角色设定\n${soul}`)

  const memory = String(botConfig?.memory || botConfig?.memoryText || '').trim()
  if (memory) parts.push(`## 记忆上下文\n${memory}`)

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
  if (chunk.type === 'text-delta' || chunk.type === 'text' || chunk.type === 'content') {
    const text = String(chunk.delta ?? chunk.text ?? chunk.content ?? '')
    return { text, reasoning: '' }
  }
  if (chunk.type === 'reasoning-delta' || chunk.type === 'reasoning') {
    const reasoning = String(chunk.delta ?? chunk.text ?? chunk.reasoning ?? '')
    return { text: '', reasoning }
  }
  if (typeof chunk.delta === 'string') return { text: chunk.delta, reasoning: '' }
  if (typeof chunk.text === 'string') return { text: chunk.text, reasoning: '' }
  return { text: '', reasoning: '' }
}

/** 从 session 事件 log 中尽力提取最后一条 assistant 文本回复 */
function extractLastAssistantText(session) {
  try {
    const surface = session?.surface
    const messages = surface?.messages || session?.messages
    if (Array.isArray(messages)) {
      for (let i = messages.length - 1; i >= 0; i -= 1) {
        const m = messages[i]
        if (m?.role !== 'assistant') continue
        if (typeof m.content === 'string' && m.content.trim()) return m.content
        if (Array.isArray(m.content)) {
          const joined = m.content
            .filter((p) => p && (p.type === 'text' || typeof p === 'string'))
            .map((p) => (typeof p === 'string' ? p : p.text || ''))
            .join('')
          if (joined.trim()) return joined
        }
      }
    }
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
    /** @type {Map<string, { handle: any, botId: string, lastUsedAt: number }>} */
    this.sessionHandles = new Map()
    /** @type {Map<string, (payload: any) => void>} sessionId -> needsInput handler */
    this.sessionNeedsInputHandlers = new Map()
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
   * 供编排工具（如 ask_owner）在执行期间触发 needs_input 挂起事件。
   * @param {string} sessionId
   * @param {{ question: string, options?: string[], fields?: any[], reason?: string, callId?: string }} payload
   * @returns {boolean} 是否命中了活跃的 bots-runtime 任务
   */
  signalNeedsInput(sessionId, payload) {
    const handler = this.sessionNeedsInputHandlers.get(String(sessionId || ''))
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
      ? Math.min(Number(params.maxSteps), 40)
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
    let accumulatedText = ''
    let needsInputTriggered = false
    const listeners = []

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

    try {
      const existing = this.sessionHandles.get(sessionId)
      if (existing && existing.handle?.agent) {
        handle = existing.handle
        existing.lastUsedAt = Date.now()
      } else {
        const agentOptions = {}
        if (botConfig.provider) agentOptions.provider = String(botConfig.provider)
        if (botConfig.model) agentOptions.model = String(botConfig.model)
        if (Number.isFinite(Number(botConfig.maxTokens)) && Number(botConfig.maxTokens) > 0) {
          agentOptions.maxTokens = Number(botConfig.maxTokens)
        }
        if (botConfig.reasoningEffort) {
          agentOptions.reasoningEffort = botConfig.reasoningEffort
        }

        handle = await this.ctx.agents.create({
          sessionId,
          agentOptions,
          signal: abortController.signal,
          meta: {
            origin: 'subagent',
            cwd: typeof params?.context?.cwd === 'string' ? params.context.cwd : undefined,
          },
          setup: (agentCtx) => {
            if (systemSectionText && agentCtx?.systemPrompt && typeof agentCtx.systemPrompt.register === 'function') {
              try {
                agentCtx.systemPrompt.register({
                  id: `bots-runtime:${botId}`,
                  priority: 50,
                  render: () => systemSectionText,
                })
              } catch {
                /* 某些版本 systemPrompt.register 签名不同时降级跳过，不阻断启动 */
              }
            }
          },
        })

        // 有显式 sessionId 时缓存以便多轮复用，临时会话执行后释放
        if (params?.sessionId) {
          this.sessionHandles.set(sessionId, { handle, botId, lastUsedAt: Date.now() })
        } else {
          ownedTemporaryHandle = true
        }
      }

      const agent = handle.agent
      const scopeCtx = agent?.ctx || this.ctx

      // 注册 ask_owner 挂起回调
      this.sessionNeedsInputHandlers.set(sessionId, (payload) => {
        if (needsInputTriggered) return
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
      })

      // 订阅流式文本增量
      if (typeof scopeCtx?.on === 'function') {
        listeners.push(
          scopeCtx.on('agent/stream', (payload) => {
            if (payload?.agent && payload.agent.id !== agent.id) return
            const frame = payload?.frame || payload
            if (frame?.type === 'chunk') {
              const { text, reasoning } = extractChunkDelta(frame.chunk)
              if (text || reasoning) {
                if (text) accumulatedText += text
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
            }
          }),
        )

        // 订阅 session 事件（工具调用、工具结果与步数上限控制）
        listeners.push(
          scopeCtx.on('session/event', (session, event) => {
            if (session?.id && session.id !== agent.id) return
            const type = String(event?.type || '')
            if (type === 'step/start') {
              stepCount += 1
              if (stepCount > maxSteps) {
                try {
                  agent.cancel?.('user')
                } catch {
                  /* ignore */
                }
              }
            } else if (type === 'tool/call' || type === 'tool_call') {
              const data = event?.data || event
              const callId = String(data?.callId || data?.toolCallId || data?.id || '')
              emit({
                type: 'tool_call',
                callId,
                toolCallId: callId,
                name: String(data?.name || data?.toolName || ''),
                args: data?.args ?? data?.input ?? {},
                jobId,
                botId,
                sessionId,
              })
            } else if (type === 'tool/result' || type === 'tool_result') {
              const data = event?.data || event
              const callId = String(data?.callId || data?.toolCallId || data?.id || '')
              const failed = Boolean(data?.failed || data?.isError || data?.ok === false)
              emit({
                type: 'tool_result',
                callId,
                toolCallId: callId,
                name: String(data?.name || data?.toolName || ''),
                result: data?.result ?? data?.output ?? data?.summary,
                failed,
                ok: !failed,
                jobId,
                botId,
                sessionId,
              })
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

      if (!needsInputTriggered) {
        const finalReply = accumulatedText || extractLastAssistantText(agent.session)
        emit({
          type: 'done',
          output: finalReply,
          reply: finalReply,
          text: finalReply,
          steps: stepCount,
          aborted: abortController.signal.aborted,
          jobId,
          botId,
          sessionId,
        })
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
      this.sessionNeedsInputHandlers.delete(sessionId)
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
    }
  }
}
