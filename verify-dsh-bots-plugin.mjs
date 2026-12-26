/**
 * verify-dsh-bots-plugin.mjs
 *
 * 轨道 B 端到端验收脚本：
 * 1. 静态检查：确认 server/bot-agent-loop.mjs 已彻底清除 /v1/chat/completions 旁路裸调；
 * 2. 降级保护：确认 dsh 宿主未就绪时明确返回 503 DSH_NOT_READY（绝不静默回退）；
 * 3. 契约与流式闭环（默认起本地 mock dsh-plugin-bots-runtime；也可通过 --base <url> 联调真实 dsh）：
 *    - GET  /internal/dsh-bots/health + x-studio-internal 鉴权校验
 *    - POST /internal/dsh-bots/execute NDJSON 流式帧（delta / tool_call / tool_result / done）
 *    - 群聊 @Bot 回复（sendBotGroupMessage -> delegateToBot -> runBotAgentLoop -> dsh-bots-client）
 *    - needs_input 断点挂起 + replyToDelegatedTask 续跑闭环
 *    - cancelBotJob 取消并触发 POST /internal/dsh-bots/cancel
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'

// 使用独立临时状态目录，避免污染本机真实 bot-db
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'verify-dsh-bots-'))
process.env.SB_STATE_ROOT = tmpRoot

const {
  DshBotsClientError,
  checkDshBotsHealth,
  executeDshBot,
  cancelDshBot,
  setDshBotsHostResolver,
  clearDshBotsHostResolver,
} = await import('./server/dsh-bots-client.mjs')
const { runBotAgentLoop, buildBotSystemPrompt } = await import('./server/bot-agent-loop.mjs')
const {
  delegateToBot,
  replyToDelegatedTask,
  startBotJob,
  cancelBotJob,
  getBotJob,
} = await import('./server/bot-orchestrator.mjs')
const { createBotGroup, sendBotGroupMessage } = await import('./server/bot-group-chat.mjs')
const { subscribeBotEvents } = await import('./server/bot-event-bus.mjs')
const {
  listAllExperts,
  listBuiltinExperts,
  createCustomExpert,
  updateCustomExpert,
  deleteCustomExpert,
  reconcileStoredExpertSkillRefs,
} = await import('./server/experts.mjs')
const { listAvailableSkillIds } = await import('./server/skills.mjs')
const { resolveExpertSkillAllowlist } = await import('./server/dsh-experts.mjs')
const { writeBotMemory } = await import('./server/bot-memory.mjs')
const {
  DshBotRunner,
  resolveBotModelSelection,
  resolveBotPreset,
  computeBotConfigHash,
  buildBotSystemSections,
  SKILL_INDEX_GUIDANCE,
} = await import('./server/dsh-plugins/bots-runtime/dsh-runner.mjs')
const { registerInternalBotRoutes } = await import('./server/dsh-plugins/bots-runtime/internal-routes.mjs')
const { registerOrchestrationTools } = await import('./server/dsh-plugins/bots-runtime/tool-registrations.mjs')
const { readSkillForBridge, BRIDGE_EXTRA_BOT_TOOLS } = await import('./server/studio-tool-bridge.mjs')
const {
  writeStudioProfile,
  readProfilePatch,
  profilePatchPath,
  PTC_TOOLS_ENTRY_ID,
  PTC_RUNTIME_ENTRY_ID,
  PTC_EXECUTOR_ENTRY_ID,
  NATIVE_EXECUTOR_ENTRY_ID,
  AGENT_PRESET_REGISTRY_ENTRY_ID,
  DEFAULT_AGENT_PRESET_ID,
  LEGACY_BLENDER_AGENT_PRESET_ID,
} = await import('./server/studio-profile.mjs')

const TEST_BOT_ID = listAllExperts()[0]?.id || 'expert-omni'

const INTERNAL_TOKEN = 'test-dsh-internal-token-2026'

let passed = 0
function ok(label) {
  passed += 1
  console.log(`  [PASS] ${label}`)
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = []
    req.on('data', (c) => chunks.push(c))
    req.on('end', () => {
      try {
        const raw = Buffer.concat(chunks).toString('utf8').trim()
        resolve(raw ? JSON.parse(raw) : {})
      } catch (e) {
        reject(e)
      }
    })
    req.on('error', reject)
  })
}

async function startMockDshRuntime() {
  const cancelledJobIds = []
  const executedRequests = []

  const server = http.createServer(async (req, res) => {
    const url = String(req.url || '').split('?')[0]
    const token = String(req.headers['x-studio-internal'] || '')
    if (token !== INTERNAL_TOKEN) {
      res.writeHead(403, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ ok: false, code: 'DSH_AUTH_FAILED', error: 'invalid x-studio-internal token' }))
      return
    }

    if (req.method === 'GET' && url === '/internal/dsh-bots/health') {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(
        JSON.stringify({
          ok: true,
          plugin: 'dsh-plugin-bots-runtime',
          services: ['webServer', 'tools', 'session', 'agent'],
        }),
      )
      return
    }

    if (req.method === 'POST' && url === '/internal/dsh-bots/cancel') {
      const body = await readJsonBody(req)
      if (body.jobId) cancelledJobIds.push(String(body.jobId))
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ ok: true, jobId: body.jobId || '', cancelled: true }))
      return
    }

    if (req.method === 'POST' && url === '/internal/dsh-bots/execute') {
      const body = await readJsonBody(req)
      executedRequests.push(body)

      res.writeHead(200, {
        'Content-Type': 'application/x-ndjson; charset=utf-8',
        'Cache-Control': 'no-cache',
      })

      const writeFrame = (obj) => {
        if (!res.writableEnded) res.write(`${JSON.stringify(obj)}\n`)
      }

      // 场景：流式响应提前断开且未发 done 帧（验证不会静默返回半截文本）
      if (String(body.task || '').includes('__INCOMPLETE_STREAM__')) {
        writeFrame({ type: 'delta', step: 1, delta: '这是一段尚未完成的半截回复' })
        res.end()
        return
      }

      // 场景：done 帧携带 truncated / maxStepsReached / finishReason 字段
      if (String(body.task || '').includes('__TRUNCATED_DONE__')) {
        writeFrame({ type: 'delta', step: 1, delta: '达到长度或步数上限的输出' })
        writeFrame({
          type: 'done',
          output: '达到长度或步数上限的输出',
          modelUsed: 'dsh-mock-model',
          steps: 3,
          truncated: true,
          maxStepsReached: true,
          finishReason: 'length',
        })
        res.end()
        return
      }

      // 场景：长耗时任务，用于测试 cancel
      if (String(body.task || '').includes('__SLOW_CANCEL__')) {
        writeFrame({ type: 'delta', step: 1, delta: '开始执行长任务...' })
        const timer = setTimeout(() => {
          writeFrame({ type: 'done', output: '不应到达这里', steps: 1 })
          res.end()
        }, 10_000)
        req.on('close', () => clearTimeout(timer))
        return
      }

      // 场景：needs_input 挂起与续跑
      if (String(body.task || '').includes('__ASK_OWNER__')) {
        const hasAnswer =
          Array.isArray(body.messages) &&
          body.messages.some((m) => m.role === 'tool' && m.name === 'ask_owner')
        if (!hasAnswer) {
          writeFrame({ type: 'delta', step: 1, delta: '需要确认方案。' })
          writeFrame({
            type: 'needs_input',
            step: 1,
            question: '请选择画面风格？',
            options: ['赛博朋克', '水墨国风'],
            recommendedIndex: 1,
            contextSummary: '分镜准备就绪，待确认画风',
            askToolCallId: 'call_ask_1',
            messages: [
              { role: 'user', content: body.task },
              {
                role: 'assistant',
                content: '',
                tool_calls: [
                  {
                    id: 'call_ask_1',
                    type: 'function',
                    function: { name: 'ask_owner', arguments: '{"question":"请选择画面风格？"}' },
                  },
                ],
              },
            ],
          })
          res.end()
          return
        }
        writeFrame({ type: 'delta', step: 2, delta: '已收到风格选择，' })
        writeFrame({ type: 'delta', step: 2, delta: '继续完成分镜输出。' })
        writeFrame({
          type: 'done',
          output: '已收到风格选择，继续完成分镜输出。',
          modelUsed: 'dsh-mock-model',
          steps: 2,
        })
        res.end()
        return
      }

      // 默认场景：模拟工具调用 + 流式 delta + done
      writeFrame({ type: 'tool_call', step: 1, name: 'read_project_script', toolCallId: 'tc_1' })
      writeFrame({ type: 'tool_result', step: 1, name: 'read_project_script', ok: true })
      writeFrame({ type: 'delta', step: 1, delta: `[dsh:${body.botId}] ` })
      writeFrame({ type: 'delta', step: 1, delta: `已处理：${body.task}` })
      writeFrame({
        type: 'done',
        output: `[dsh:${body.botId}] 已处理：${body.task}`,
        modelUsed: 'dsh-mock-model',
        steps: 1,
      })
      res.end()
      return
    }

    res.writeHead(404, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify({ ok: false, error: 'not found' }))
  })

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const addr = server.address()
  return {
    baseUrl: `http://127.0.0.1:${addr.port}`,
    cancelledJobIds,
    executedRequests,
    close: () => new Promise((resolve) => server.close(resolve)),
  }
}

try {
  console.log('=== verify-dsh-bots-plugin.mjs 开始验收 ===')

  // 1. 静态检查：彻底清理旁路裸调 /v1/chat/completions
  const loopSrc = fs.readFileSync(path.resolve('./server/bot-agent-loop.mjs'), 'utf8')
  const nonCommentLines = loopSrc
    .split('\n')
    .filter((l) => !l.trim().startsWith('*') && !l.trim().startsWith('//'))
    .join('\n')
  assert.ok(
    !nonCommentLines.includes('/v1/chat/completions'),
    'server/bot-agent-loop.mjs 代码逻辑中不得再出现 /v1/chat/completions 旁路调用',
  )
  assert.ok(
    nonCommentLines.includes('executeDshBot'),
    'server/bot-agent-loop.mjs 必须收口至 executeDshBot',
  )
  ok('静态检查：已彻底移除 /v1/chat/completions 旁路裸调，全面收口至 executeDshBot')

  // 2. 降级保护：dsh 宿主未就绪时明确抛出 503 DSH_NOT_READY
  clearDshBotsHostResolver()
  delete process.env.SB_DSH_BOTS_URL
  delete process.env.SB_DSH_BASE_URL
  let notReadyErr = null
  try {
    await runBotAgentLoop({ bot: { id: 'director', name: '导演' }, task: '测试未就绪' })
  } catch (e) {
    notReadyErr = e
  }
  assert.ok(notReadyErr instanceof DshBotsClientError, '未就绪时应抛出 DshBotsClientError')
  assert.equal(notReadyErr.code, 'DSH_NOT_READY')
  assert.equal(notReadyErr.statusCode, 503)
  ok('降级保护：dsh 宿主未就绪时明确返回 503 DSH_NOT_READY，无静默回退')

  // 2b. 模型解析回归：minimax-text / sb/minimax-text / sb-minimax/minimax-text / apimart-text-* 前缀补齐与 provider 推导
  {
    const mockModelCtx = {
      agentDefaultModel: {
        currentSelection: () => ({ provider: 'sb-minimax', model: 'sb/minimax-text' }),
      },
      models: {
        listModels: () => [
          { provider: 'sb-minimax', id: 'sb/minimax-text' },
          { provider: 'sb-apimart', id: 'sb/apimart-text-gpt-5-1' },
          { provider: 'sb-ark', id: 'sb/ark-text-pro' },
        ],
      },
    }
    const m1 = resolveBotModelSelection(mockModelCtx, { modelOverride: 'minimax-text' })
    assert.deepEqual(m1, { provider: 'sb-minimax', model: 'sb/minimax-text' })

    const m2 = resolveBotModelSelection(mockModelCtx, { modelOverride: 'sb/minimax-text' })
    assert.deepEqual(m2, { provider: 'sb-minimax', model: 'sb/minimax-text' })

    const m3 = resolveBotModelSelection(mockModelCtx, { modelOverride: 'sb-minimax/minimax-text' })
    assert.deepEqual(m3, { provider: 'sb-minimax', model: 'sb/minimax-text' })

    const m4 = resolveBotModelSelection(mockModelCtx, { modelOverride: 'sb-minimax/sb/minimax-text' })
    assert.deepEqual(m4, { provider: 'sb-minimax', model: 'sb/minimax-text' })

    // 跨 provider 自动推导：默认是 sb-minimax，但 modelOverride 为 apimart-text-gpt-5-1
    const m5 = resolveBotModelSelection(mockModelCtx, { modelOverride: 'apimart-text-gpt-5-1' })
    assert.deepEqual(m5, { provider: 'sb-apimart', model: 'sb/apimart-text-gpt-5-1' })

    const m6 = resolveBotModelSelection(mockModelCtx, { model: 'sb/apimart-text-gpt-5-1' })
    assert.deepEqual(m6, { provider: 'sb-apimart', model: 'sb/apimart-text-gpt-5-1' })

    // 无注册表兜底：provider 为 sb-* 时自动补齐 sb/ 前缀
    const fallbackCtx = {
      agentDefaultModel: {
        currentSelection: () => ({ provider: 'sb-minimax', model: 'sb/minimax-text' }),
      },
    }
    const m7 = resolveBotModelSelection(fallbackCtx, { modelOverride: 'minimax-text' })
    assert.deepEqual(m7, { provider: 'sb-minimax', model: 'sb/minimax-text' })

    const m8 = resolveBotModelSelection(fallbackCtx, { modelOverride: 'custom-unregistered-key' })
    assert.deepEqual(m8, { provider: 'sb-minimax', model: 'sb/custom-unregistered-key' })

    // Cordis Proxy 模拟：访问未 inject 的 models/llm/llmPiAi 属性直接抛错，应安全跳过并走兜底
    const cordisProxyCtx = new Proxy(
      {
        agentDefaultModel: {
          currentSelection: () => ({ provider: 'sb-minimax', model: 'sb/minimax-text' }),
        },
      },
      {
        get(target, prop) {
          if (prop === 'models' || prop === 'llm' || prop === 'llmPiAi') {
            throw new Error(`cannot get property "${String(prop)}" without inject`)
          }
          return target[prop]
        },
      },
    )
    const m9 = resolveBotModelSelection(cordisProxyCtx, { modelOverride: 'minimax-text' })
    assert.deepEqual(m9, { provider: 'sb-minimax', model: 'sb/minimax-text' })

    ok('模型解析回归：minimax-text / sb/* / <provider>/<model> / 跨 provider 推导与 sb/ 自动补齐全部通过')
  }

  // 3. 启动 mock dsh-plugin-bots-runtime 验证完整契约与流式链路
  const mock = await startMockDshRuntime()
  try {
    setDshBotsHostResolver(() => ({ baseUrl: mock.baseUrl, internalToken: INTERNAL_TOKEN }))

    // 3a. 鉴权失败校验
    let authErr = null
    try {
      await checkDshBotsHealth({ dshBaseUrl: mock.baseUrl, internalToken: 'wrong-token' })
    } catch (e) {
      authErr = e
    }
    assert.equal(authErr?.statusCode, 403)
    assert.equal(authErr?.code, 'DSH_AUTH_FAILED')
    ok('内部鉴权：错误 x-studio-internal 返回 403 DSH_AUTH_FAILED')

    // 3b. health 检查
    const health = await checkDshBotsHealth()
    assert.equal(health.ok, true)
    assert.equal(health.plugin, 'dsh-plugin-bots-runtime')
    ok('健康检查：GET /internal/dsh-bots/health 返回 200 OK')

    // 3b-2. NDJSON 流提前断开未发 done 帧：必须抛出 DSH_STREAM_INCOMPLETE，不得静默返回半截文本
    let incompleteErr = null
    try {
      await executeDshBot({
        botId: TEST_BOT_ID,
        task: '__INCOMPLETE_STREAM__',
        sessionId: 'sess-incomplete-stream',
      })
    } catch (e) {
      incompleteErr = e
    }
    assert.ok(incompleteErr instanceof DshBotsClientError, '流提前断开应抛出 DshBotsClientError')
    assert.equal(incompleteErr.code, 'DSH_STREAM_INCOMPLETE')
    assert.ok(incompleteErr.details?.accumulatedLength > 0, '错误上下文应包含已收集文本长度')
    assert.ok(
      String(incompleteErr.details?.accumulatedPreview || '').includes('半截回复'),
      '错误上下文应包含已收集文本摘要',
    )

    // 3b-3. done 帧透传 truncated / maxStepsReached / finishReason
    const truncatedRes = await executeDshBot({
      botId: TEST_BOT_ID,
      task: '__TRUNCATED_DONE__',
      sessionId: 'sess-truncated-done',
    })
    assert.equal(truncatedRes.truncated, true)
    assert.equal(truncatedRes.maxStepsReached, true)
    assert.equal(truncatedRes.finishReason, 'length')
    ok('流式收口保护：提前断流抛 DSH_STREAM_INCOMPLETE，done 帧 truncated/maxStepsReached/finishReason 完整透传')

    // 3c. 流式事件映射 + 群聊 @Bot 回复
    const receivedEvents = []
    const unsub = subscribeBotEvents((ev) => receivedEvents.push(ev))
    try {
      const group = createBotGroup({
        name: 'dsh 联调测试群',
        memberBotIds: [TEST_BOT_ID],
        defaultBotId: TEST_BOT_ID,
        sessionId: 'sess-dsh-test',
      })
      const chatRes = await sendBotGroupMessage({
        groupId: group.id,
        content: `@${TEST_BOT_ID} 请输出第一场镜头概要`,
      })
      assert.equal(chatRes.ok, true)
      assert.equal(chatRes.replies.length, 1)
      assert.ok(chatRes.replies[0].content.includes(`[dsh:${TEST_BOT_ID}]`))
      assert.ok(receivedEvents.some((e) => e.eventType === 'job.step.delta'))
      assert.ok(receivedEvents.some((e) => e.eventType === 'job.tool_call'))
      assert.ok(receivedEvents.some((e) => e.eventType === 'job.tool_result'))
      assert.ok(receivedEvents.some((e) => e.eventType === 'group.message'))
    } finally {
      unsub()
    }
    ok('群聊 @Bot + NDJSON 流式链路：delta/tool_call/tool_result 实时广播至 bot-event-bus')

    // 3d. needs_input 断点挂起与 replyToDelegatedTask 续跑
    const askRes = await delegateToBot({
      botId: TEST_BOT_ID,
      task: '__ASK_OWNER__ 准备分镜',
      sessionId: 'sess-dsh-ask',
    })
    assert.equal(askRes.ok, true)
    assert.equal(askRes.status, 'needs_input')
    assert.equal(askRes.question, '请选择画面风格？')
    assert.ok(askRes.taskId)

    const resumeRes = await replyToDelegatedTask({
      taskId: askRes.taskId,
      reply: '水墨国风',
    })
    assert.equal(resumeRes.ok, true)
    assert.ok(resumeRes.card?.output?.includes('继续完成分镜输出'))
    ok('断点续跑：needs_input 挂起与 replyToDelegatedTask 续跑闭环通过')

    // 3e. cancelBotJob 中断取消并触发 /internal/dsh-bots/cancel
    const started = startBotJob({
      botId: TEST_BOT_ID,
      task: '__SLOW_CANCEL__ 长耗时任务',
      sessionId: 'sess-dsh-cancel',
    })
    assert.equal(started.ok, true)
    await new Promise((r) => setTimeout(r, 80))
    const cancelRes = cancelBotJob(started.jobId)
    assert.equal(cancelRes.ok, true)
    assert.equal(getBotJob(started.jobId).job.status, 'cancelled')
    await new Promise((r) => setTimeout(r, 120))
    assert.ok(
      mock.cancelledJobIds.includes(started.jobId),
      `应调用 POST /internal/dsh-bots/cancel 取消 ${started.jobId}`,
    )
    ok('取消语义：cancelBotJob 同步中止本地与 dsh 宿主侧活跃任务')
  } finally {
    clearDshBotsHostResolver()
    await mock.close()
  }

  // 4. 对接真实轨道 A 插件（server/dsh-plugins/bots-runtime/）端到端联调
  const realRoutes = new Map()
  const eventListeners = new Map()
  const emitCtxEvent = (name, ...args) => {
    for (const fn of eventListeners.get(name) || []) fn(...args)
  }
  const createdAgents = []
  const registeredSessions = new Set()
  const deletedSessionIds = []
  let disposedAgentsCount = 0
  const fakeCordisCtx = {
    webServer: {
      register(route) {
        realRoutes.set(route.path, route.handler)
        return () => realRoutes.delete(route.path)
      },
    },
    on(name, fn) {
      if (!eventListeners.has(name)) eventListeners.set(name, new Set())
      eventListeners.get(name).add(fn)
      return () => eventListeners.get(name)?.delete(fn)
    },
    tools: {},
    sessions: {
      delete(id) {
        deletedSessionIds.push(String(id))
        // 模拟真实 dsh 即使调用 delete 仍可能保留历史 session 记录（或异步清理）的情况：
        // 只要不从 registeredSessions 中移除，复用相同 sessionId 依然会抛出 already exists
      },
    },
    agentLoop: {},
    systemPrompt: {},
    agents: {
      async create(opts) {
        const agentId = opts?.sessionId || opts?.session?.id || 'agent-real-1'
        if (registeredSessions.has(agentId)) {
          throw new Error(`session "${agentId}" already exists`)
        }
        registeredSessions.add(agentId)
        let capturedSystemPromptFn = null
        let capturedAllowedTools = null
        if (typeof opts?.setup === 'function') {
          opts.setup({
            systemPrompt: {
              section(def) {
                capturedSystemPromptFn = def?.text || null
              },
            },
            tools: {
              restrict(def) {
                capturedAllowedTools = def?.allow || null
              },
            },
          })
        }
        const record = {
          sessionId: agentId,
          preset: opts?.preset,
          agentOptions: { ...(opts?.agentOptions || {}) },
          meta: { ...(opts?.meta || {}) },
          getSystemPrompt: () => (typeof capturedSystemPromptFn === 'function' ? capturedSystemPromptFn() : ''),
          allowedTools: capturedAllowedTools,
        }
        createdAgents.push(record)
        let idleResolve = null
        let cancelled = false
        let pendingTimer = null
        const agent = {
          id: agentId,
          ctx: fakeCordisCtx,
          session: { id: agentId, messages: [] },
          cancel() {
            cancelled = true
            if (pendingTimer) {
              clearTimeout(pendingTimer)
              pendingTimer = null
            }
            if (idleResolve) {
              const r = idleResolve
              idleResolve = null
              r()
            }
          },
          followup(userMessage) {
            const text = userMessage?.content?.[0]?.text || ''
            if (text.includes('__REAL_SLOW__')) {
              pendingTimer = setTimeout(() => {
                if (idleResolve) {
                  const r = idleResolve
                  idleResolve = null
                  r()
                }
              }, 10_000)
              return
            }
            queueMicrotask(() => {
              if (cancelled) return
              emitCtxEvent('session/event', agent.session, { type: 'step/start' })
              if (text.includes('__REAL_STEP_ERROR__')) {
                // 第 1 步先产出正常文本，第 2 步发生错误，验证不被第 1 步旧文本掩盖
                emitCtxEvent('session/event', agent.session, {
                  type: 'assistant/message',
                  data: { message: { role: 'assistant', content: [{ type: 'text', text: '第一步旧文本' }] } },
                })
                emitCtxEvent('session/event', agent.session, { type: 'step/start' })
                emitCtxEvent('session/event', agent.session, {
                  type: 'turn/end',
                  data: { reason: { kind: 'error', error: { code: 'STEP2_FAIL', message: '第二步执行失败' } } },
                })
                if (idleResolve) {
                  const r = idleResolve
                  idleResolve = null
                  r()
                }
                return
              }
              if (text.includes('__REAL_MAX_STEPS__')) {
                // 第 1 步产出文本，随后触发第 2 步超过 maxSteps=1
                emitCtxEvent('agent/stream', {
                  agent,
                  frame: { type: 'chunk', chunk: { type: 'text-delta', delta: '达到步数上限前的输出' } },
                })
                emitCtxEvent('session/event', agent.session, { type: 'step/start' })
                if (idleResolve) {
                  const r = idleResolve
                  idleResolve = null
                  r()
                }
                return
              }
              if (text.includes('__REAL_DSH_TOOL_SHAPE__')) {
                emitCtxEvent('session/event', agent.session, {
                  type: 'tool/call',
                  data: {
                    toolCallId: 'dsh_call_42',
                    toolName: 'read_project_script',
                    arguments: '{"episode":1,"detail":true}',
                  },
                })
                emitCtxEvent('session/event', agent.session, {
                  type: 'tool/result',
                  data: {
                    message: {
                      toolCallId: 'dsh_call_42',
                      content: '第1集剧本内容',
                      isError: false,
                    },
                  },
                })
                emitCtxEvent('agent/stream', {
                  agent,
                  frame: { type: 'chunk', chunk: { type: 'text-delta', delta: '[real-dsh-shape] ok' } },
                })
                if (idleResolve) {
                  const r = idleResolve
                  idleResolve = null
                  r()
                }
                return
              }
              if (text.includes('__REAL_ASK__')) {
                realRunner.signalNeedsInput(agentId, {
                  question: '真实插件追问：确认发布？',
                  options: ['确认', '取消'],
                  recommendedIndex: 0,
                  reason: '高风险操作确认',
                  callId: 'real_ask_1',
                })
                if (idleResolve) {
                  const r = idleResolve
                  idleResolve = null
                  r()
                }
                return
              }
              emitCtxEvent('session/event', agent.session, {
                type: 'tool/call',
                data: { callId: 'real_tc_1', name: 'read_project_script', args: {} },
              })
              emitCtxEvent('session/event', agent.session, {
                type: 'tool/result',
                data: { callId: 'real_tc_1', name: 'read_project_script', failed: false, result: 'ok' },
              })
              emitCtxEvent('agent/stream', {
                agent,
                frame: { type: 'chunk', chunk: { type: 'text-delta', delta: '[real-track-a] 联调成功' } },
              })
              if (idleResolve) {
                const r = idleResolve
                idleResolve = null
                r()
              }
            })
          },
          whenIdle() {
            return new Promise((resolve) => {
              if (cancelled) return resolve()
              idleResolve = resolve
            })
          },
        }
        return {
          agent,
          dispose: async () => {
            disposedAgentsCount += 1
          },
        }
      },
    },
  }

  const realRunner = new DshBotRunner(fakeCordisCtx)
  const disposeRealRoutes = registerInternalBotRoutes(fakeCordisCtx, realRunner, {
    internalToken: INTERNAL_TOKEN,
  })
  const realServer = http.createServer((req, res) => {
    const pathname = String(req.url || '').split('?')[0]
    const handler = realRoutes.get(pathname)
    if (!handler) {
      res.writeHead(404, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ ok: false, error: 'not found' }))
      return
    }
    Promise.resolve(handler(req, res)).catch((err) => {
      if (!res.writableEnded) {
        res.writeHead(500, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ ok: false, error: err?.message || String(err) }))
      }
    })
  })
  await new Promise((resolve) => realServer.listen(0, '127.0.0.1', resolve))
  const realBaseUrl = `http://127.0.0.1:${realServer.address().port}`

  try {
    setDshBotsHostResolver(() => ({ baseUrl: realBaseUrl, internalToken: INTERNAL_TOKEN }))

    // 4a. 真实插件鉴权校验（401 UNAUTHORIZED）
    let realAuthErr = null
    try {
      await checkDshBotsHealth({ dshBaseUrl: realBaseUrl, internalToken: 'bad-token' })
    } catch (e) {
      realAuthErr = e
    }
    assert.equal(realAuthErr?.statusCode, 401)
    assert.equal(realAuthErr?.code, 'UNAUTHORIZED')

    // 4b. 真实插件健康检查
    const realHealth = await checkDshBotsHealth()
    assert.equal(realHealth.ok, true)
    assert.equal(realHealth.plugin, 'dsh-plugin-bots-runtime')
    assert.equal(realHealth.agentReady, true)

    // 4c. 真实插件 execute 流式执行 + 事件映射
    const realLoop = await runBotAgentLoop({
      bot: { id: TEST_BOT_ID, name: '联调 Bot' },
      task: '执行真实轨道 A 联调',
      sessionId: 'sess-real-track-a',
      jobId: 'job-real-1',
    })
    assert.equal(realLoop.output, '[real-track-a] 联调成功')
    assert.equal(realLoop.toolLogs.length, 1)
    assert.equal(realLoop.toolLogs[0].ok, true)

    // 4d. 真实插件 needs_input 挂起
    const realAsk = await runBotAgentLoop({
      bot: { id: TEST_BOT_ID, name: '联调 Bot' },
      task: '__REAL_ASK__',
      sessionId: 'sess-real-ask',
      jobId: 'job-real-ask',
    })
    assert.equal(realAsk.needsInput, true)
    assert.equal(realAsk.question, '真实插件追问：确认发布？')
    assert.equal(realAsk.recommendedIndex, 0)
    assert.equal(realAsk.contextSummary, '高风险操作确认')
    assert.equal(realAsk.askToolCallId, 'real_ask_1')

    // 4e. 真实插件 cancel 语义
    const cancelResReal = await cancelDshBot({ jobId: 'non-existent-job' })
    assert.equal(cancelResReal.ok, true)
    assert.equal(cancelResReal.cancelled, false)

    // 4e-2. dsh-runner 后续步骤出错时不被旧步骤文本掩盖，稳定发出 error 帧
    let stepErr = null
    try {
      await executeDshBot({
        botId: TEST_BOT_ID,
        task: '__REAL_STEP_ERROR__',
        sessionId: 'sess-real-step-error',
        jobId: 'job-real-step-error',
      })
    } catch (e) {
      stepErr = e
    }
    assert.ok(stepErr instanceof DshBotsClientError, '后续步骤出错应抛出 DshBotsClientError 而非返回旧步骤文本')
    assert.equal(stepErr.code, 'STEP2_FAIL')

    // 4e-3. dsh-runner 触发 maxSteps 上限时，done 帧透传 maxStepsReached: true 与 truncated: true
    const maxStepsRes = await executeDshBot({
      botId: TEST_BOT_ID,
      task: '__REAL_MAX_STEPS__',
      sessionId: 'sess-real-max-steps',
      jobId: 'job-real-max-steps',
      maxSteps: 1,
    })
    assert.equal(maxStepsRes.maxStepsReached, true)
    assert.equal(maxStepsRes.truncated, true)
    assert.ok(maxStepsRes.output.includes('达到步数上限前的输出'))

    // 4e-4. 真实 dsh 事件结构回归：tool/call 传 arguments JSON 字符串，tool/result 传 message.{toolCallId, content, isError}
    const capturedToolCalls = []
    const capturedToolResults = []
    const realShapeRes = await executeDshBot({
      botId: TEST_BOT_ID,
      task: '__REAL_DSH_TOOL_SHAPE__',
      sessionId: 'sess-real-dsh-tool-shape',
      jobId: 'job-real-dsh-tool-shape',
      onToolCall: (frame) => capturedToolCalls.push(frame),
      onToolResult: (frame) => capturedToolResults.push(frame),
    })
    assert.equal(realShapeRes.output, '[real-dsh-shape] ok')
    assert.equal(capturedToolCalls.length, 1, '应收到 1 条 tool_call 帧')
    assert.equal(capturedToolCalls[0].callId, 'dsh_call_42')
    assert.equal(capturedToolCalls[0].toolCallId, 'dsh_call_42')
    assert.equal(capturedToolCalls[0].toolName, 'read_project_script')
    assert.deepEqual(capturedToolCalls[0].args, { episode: 1, detail: true })
    assert.equal(capturedToolResults.length, 1, '应收到 1 条 tool_result 帧')
    assert.equal(capturedToolResults[0].callId, 'dsh_call_42')
    assert.equal(capturedToolResults[0].toolCallId, 'dsh_call_42')
    assert.equal(capturedToolResults[0].toolName, 'read_project_script', 'tool_result 应按 callId 回查到原 toolName')
    assert.equal(capturedToolResults[0].result, '第1集剧本内容')
    assert.equal(capturedToolResults[0].ok, true)
    assert.equal(capturedToolResults[0].failed, false)
    assert.equal(realShapeRes.toolLogs.length, 1, '下游收集的 toolCalls/toolLogs 数组长度应严格为 1（不翻倍）')
    assert.equal(realShapeRes.toolLogs[0].name, 'read_project_script')
    assert.equal(realShapeRes.toolLogs[0].ok, true)

    ok('真实轨道 A 插件联调：health / 401 鉴权 / execute NDJSON / needs_input / cancel / 后续步骤报错与 maxSteps / dsh 工具事件配对全部通过')

    // 4f. 动态生效（免重启）：修改 SOUL / model / memoryEnabled / knowledgeBaseIds / skills / mcpServers / workspaceMode
    const dynBotId = 'dyn-hot-reload-bot'
    createCustomExpert({
      id: dynBotId,
      name: '动态配置测试员V1',
      soul: '你是初版审核员 SOUL_V1。',
      model: 'model-v1',
      skills: ['skill-v1'],
      mcpServers: ['mcp-v1'],
      allowedTools: ['read_file'],
      knowledgeBaseIds: ['kb-v1'],
      workspaceMode: 'sandbox_dir',
      memoryEnabled: true,
    })
    writeBotMemory(dynBotId, 'SECRET_MEMORY_TOKEN_2026')
    try {
      const baseCreatedLen = createdAgents.length
      const baseDisposed = disposedAgentsCount
      const dynSessionId = 'sess-dyn-hot-reload'

      // 第 1 次调用：创建 session 并缓存
      const r1 = await delegateToBot({
        botId: dynBotId,
        task: '第一次任务',
        sessionId: dynSessionId,
      })
      assert.equal(r1.ok, true)
      assert.equal(createdAgents.length, baseCreatedLen + 1, '首次调用应创建 1 个 agent/session')
      assert.equal(disposedAgentsCount, baseDisposed)
      const rec1 = createdAgents[createdAgents.length - 1]
      assert.ok(rec1.sessionId.startsWith(`${dynSessionId}::`), '底层 dshSessionId 应拼接 configHash 短前缀')
      assert.equal(rec1.agentOptions.model, 'model-v1')
      assert.equal(rec1.meta.workspaceMode, 'sandbox_dir')
      assert.deepEqual(rec1.meta.knowledgeBaseIds, ['kb-v1'])
      assert.deepEqual(rec1.meta.skillIds, ['skill-v1'])
      assert.deepEqual(rec1.meta.mcpServerIds, ['mcp-v1'])
      assert.deepEqual(rec1.allowedTools, ['read_file'])
      const sp1 = rec1.getSystemPrompt()
      assert.ok(sp1.includes('动态配置测试员V1'))
      assert.ok(sp1.includes('SOUL_V1'))
      assert.ok(sp1.includes('SECRET_MEMORY_TOKEN_2026'), 'memoryEnabled=true 时应注入 MEMORY.md')
      assert.ok(sp1.includes('kb-v1'))
      assert.ok(sp1.includes('skill-v1'))
      assert.ok(sp1.includes('mcp-v1'))

      // 第 2 次调用：配置未变，应命中缓存
      const r2 = await delegateToBot({
        botId: dynBotId,
        task: '第二次任务（配置未变）',
        sessionId: dynSessionId,
      })
      assert.equal(r2.ok, true)
      assert.equal(createdAgents.length, baseCreatedLen + 1, '配置未变时应复用 session 缓存')
      assert.equal(disposedAgentsCount, baseDisposed)

      // 修改全部关键字段（含 memoryEnabled=false），不重启，立即执行第 3 次
      updateCustomExpert(dynBotId, {
        name: '动态配置测试员V2',
        soul: '你是新版审核员 SOUL_V2。',
        model: 'model-v2',
        skills: ['skill-v2'],
        mcpServers: ['mcp-v2'],
        allowedTools: ['read_file', 'run_command'],
        knowledgeBaseIds: ['kb-v2'],
        workspaceMode: 'git_worktree',
        memoryEnabled: false,
      })

      const r3 = await delegateToBot({
        botId: dynBotId,
        task: '第三次任务（全量修改后）',
        sessionId: dynSessionId,
      })
      assert.equal(r3.ok, true)
      assert.equal(createdAgents.length, baseCreatedLen + 2, '配置变更后应自动失效旧缓存并重建 agent/session')
      assert.equal(disposedAgentsCount, baseDisposed + 1, '旧缓存 handle 应被 dispose')
      const rec3 = createdAgents[createdAgents.length - 1]
      assert.ok(rec3.sessionId.startsWith(`${dynSessionId}::`), '重建后的底层 dshSessionId 应拼接新 configHash 短前缀')
      assert.notEqual(rec3.sessionId, rec1.sessionId, '配置变更后底层 dshSessionId 应变化以避免 already exists')
      assert.ok(deletedSessionIds.includes(rec1.sessionId), '配置变更后应尝试清理/释放旧 dsh session')
      assert.equal(rec3.agentOptions.model, 'model-v2')
      assert.equal(rec3.meta.workspaceMode, 'git_worktree')
      assert.deepEqual(rec3.meta.knowledgeBaseIds, ['kb-v2'])
      assert.deepEqual(rec3.meta.skillIds, ['skill-v2'])
      assert.deepEqual(rec3.meta.mcpServerIds, ['mcp-v2'])
      assert.deepEqual(rec3.allowedTools, ['read_file', 'run_command'])
      const sp3 = rec3.getSystemPrompt()
      assert.ok(sp3.includes('动态配置测试员V2'))
      assert.ok(sp3.includes('SOUL_V2'))
      assert.ok(!sp3.includes('SOUL_V1'), '不应残留旧 SOUL')
      assert.ok(!sp3.includes('SECRET_MEMORY_TOKEN_2026'), 'memoryEnabled=false 时不得注入 MEMORY.md')
      assert.ok(sp3.includes('kb-v2'))
      assert.ok(sp3.includes('skill-v2'))
      assert.ok(sp3.includes('mcp-v2'))

      // 重新开启 memoryEnabled=true，确认缓存再次刷新并恢复注入记忆
      updateCustomExpert(dynBotId, { memoryEnabled: true })
      const r4 = await delegateToBot({
        botId: dynBotId,
        task: '第四次任务（恢复记忆）',
        sessionId: dynSessionId,
      })
      assert.equal(r4.ok, true)
      assert.equal(createdAgents.length, baseCreatedLen + 3)
      assert.equal(disposedAgentsCount, baseDisposed + 2)
      const sp4 = createdAgents[createdAgents.length - 1].getSystemPrompt()
      assert.ok(sp4.includes('SECRET_MEMORY_TOKEN_2026'), 'memoryEnabled 恢复为 true 后应重新注入最新记忆')

      ok('动态生效（免重启）：SOUL/model/memoryEnabled/knowledgeBaseIds/skills/mcpServers/workspaceMode 实时生效且缓存自动刷新')

      // 4g. session already exists 根治回归：
      // (a) 同一逻辑 sessionId 按 模型 A -> 模型 B -> 切回模型 A 连续 3 轮调用均成功
      // (b) 模拟进程重启（新建 runner 实例清空内存 Map，但底层 registeredSessions 仍有同名 session）后继续调用仍成功，0 报错
      const switchSessionId = 'sess-aba-switch-and-restart'
      const roundA1 = await executeDshBot({
        botId: dynBotId,
        botConfig: { name: '切模测试员', modelOverride: 'model-A' },
        task: '第1轮 模型A',
        sessionId: switchSessionId,
      })
      assert.ok(roundA1.output.includes('联调成功'), 'A->B->A 第1轮(模型A)应成功')

      const roundB = await executeDshBot({
        botId: dynBotId,
        botConfig: { name: '切模测试员', modelOverride: 'model-B' },
        task: '第2轮 模型B',
        sessionId: switchSessionId,
      })
      assert.ok(roundB.output.includes('联调成功'), 'A->B->A 第2轮(模型B)应成功')

      const roundA2 = await executeDshBot({
        botId: dynBotId,
        botConfig: { name: '切模测试员', modelOverride: 'model-A' },
        task: '第3轮 切回模型A',
        sessionId: switchSessionId,
      })
      assert.ok(roundA2.output.includes('联调成功'), 'A->B->A 第3轮(切回模型A)应成功且不报 already exists')
      const recA2 = createdAgents[createdAgents.length - 1]
      assert.ok(
        recA2.sessionId.startsWith(`${switchSessionId}::`),
        '切回模型A后兜底创建的 dshSessionId 应保留原前缀并追加唯一后缀',
      )

      // (b) 模拟进程重启：新建 DshBotRunner 实例（内存 sessionHandles 为空），但底层 fakeCordisCtx 的 registeredSessions 仍保留历史同名 session
      const restartedRunner = new DshBotRunner(fakeCordisCtx)
      const restartEvents = []
      await restartedRunner.execute(
        {
          botId: dynBotId,
          botConfig: { name: '切模测试员', modelOverride: 'model-A' },
          task: '重启后继续发消息（底层持久化库已有同名 session）',
          sessionId: switchSessionId,
        },
        (ev) => restartEvents.push(ev),
      )
      assert.ok(
        !restartEvents.some((ev) => ev.type === 'error'),
        `重启后继续发消息不应出现 error 事件，实际: ${JSON.stringify(restartEvents)}`,
      )
      const restartDone = restartEvents.find((ev) => ev.type === 'done')
      assert.ok(restartDone && String(restartDone.output || '').includes('联调成功'), '重启后应拿到正常 done 回复')
      await restartedRunner.dispose()

      ok('session 冲突根治回归：A->B->A 切回模型与模拟重启后复用/兜底后缀均 0 报错通过')

      // (c) 分层记忆工具注册与 Orca 安全铁律提示词回归
      const registeredToolDefs = new Map()
      const disposeMemTools = registerOrchestrationTools(
        {
          tools: {
            register: (def) => {
              registeredToolDefs.set(def.name, def)
              return () => registeredToolDefs.delete(def.name)
            },
          },
          logger: { warn: () => {} },
        },
        realRunner,
        { baseUrl: 'http://127.0.0.1:1', internalToken: INTERNAL_TOKEN },
      )
      try {
        for (const toolName of ['save_memory', 'search_memory', 'read_memory_topic', 'forget_memory']) {
          assert.ok(registeredToolDefs.has(toolName), `bots-runtime 应注册记忆工具 ${toolName}`)
        }
      } finally {
        disposeMemTools()
      }

      const memPromptOn = buildBotSystemPrompt({ id: dynBotId, name: '测试Bot', soul: '基础设定', memoryEnabled: true })
      assert.ok(memPromptOn.includes('save_memory'), 'memoryEnabled=true 时提示词应包含 save_memory')
      assert.ok(memPromptOn.includes('search_memory'), 'memoryEnabled=true 时提示词应包含 search_memory')
      assert.ok(memPromptOn.includes('read_memory_topic'), 'memoryEnabled=true 时提示词应包含 read_memory_topic')
      assert.ok(memPromptOn.includes('forget_memory'), 'memoryEnabled=true 时提示词应包含 forget_memory')
      assert.ok(memPromptOn.includes('绝不存储任何密钥'), 'memoryEnabled=true 时提示词应包含密钥安全铁律')
      assert.ok(memPromptOn.includes('只记学到的客观事实'), 'memoryEnabled=true 时提示词应包含防提示注入铁律')

      const memPromptOff = buildBotSystemPrompt({ id: dynBotId, name: '测试Bot', soul: '基础设定', memoryEnabled: false })
      assert.ok(!memPromptOff.includes('save_memory'), 'memoryEnabled=false 时提示词不应注入记忆工具说明')
      ok('分层记忆 4 工具注册与 Orca 安全铁律提示词门控验证通过')

      // (d) ask_owner 专项回归：
      // 校验 ask_owner 正常返回 ok: true（不 throw、不在 execute 内提前 cancel 导致 isError）、
      // tool_result 帧 ok === true 且无 failed/error、toolCalls 仅 1 条、needs_input 帧正常发出 1 次
      const askToolDefs = new Map()
      let askCancelCount = 0
      const askListeners = new Map()
      const askFakeCtx = {
        tools: {
          register: (def) => {
            askToolDefs.set(def.name, def)
            return () => askToolDefs.delete(def.name)
          },
        },
        logger: { warn: () => {} },
        on: (eventName, fn) => {
          if (!askListeners.has(eventName)) askListeners.set(eventName, new Set())
          askListeners.get(eventName).add(fn)
          return () => askListeners.get(eventName)?.delete(fn)
        },
        emit: (eventName, ...args) => {
          for (const fn of askListeners.get(eventName) || []) fn(...args)
        },
        agents: {
          create: async ({ sessionId }) => {
            const session = { id: sessionId }
            let idleResolve = null
            const agent = {
              id: sessionId,
              session,
              ctx: askFakeCtx,
              cancel: () => {
                askCancelCount += 1
              },
              followup: () => {
                queueMicrotask(async () => {
                  askFakeCtx.emit('session/event', session, { type: 'step/start' })
                  askFakeCtx.emit('session/event', session, {
                    type: 'tool/call',
                    data: {
                      toolCallId: 'call_ask_real_1',
                      toolName: 'ask_owner',
                      args: { question: '请确认镜头风格？', options: ['赛博朋克', '水墨国风'] },
                    },
                  })
                  const askTool = askToolDefs.get('ask_owner')
                  assert.ok(askTool, 'ask_owner 工具应已注册')
                  const toolRet = await askTool.execute(
                    { question: '请确认镜头风格？', options: ['赛博朋克', '水墨国风'], recommendedIndex: 0 },
                    { agent, rootCallId: 'call_ask_real_1' },
                  )
                  // 关键断言：execute 执行完时不应提前 cancel 导致 dsh 标为 isError
                  assert.equal(askCancelCount, 0, 'ask_owner.execute 返回前不得提前调用 agent.cancel')
                  assert.equal(toolRet.failed, false, 'ask_owner.execute 应返回 failed: false')
                  assert.equal(toolRet.summary?.ok, true, 'ask_owner.execute 应返回 summary.ok === true')
                  assert.equal(toolRet.summary?.status, 'needs_input', 'ask_owner.execute 应返回 status: needs_input')

                  // dsh 发出正常 tool/result 后，runner 才发出 needs_input 并 cancel
                  askFakeCtx.emit('session/event', session, {
                    type: 'tool/result',
                    data: {
                      toolCallId: 'call_ask_real_1',
                      toolName: 'ask_owner',
                      result: toolRet.summary,
                      failed: toolRet.failed,
                    },
                  })
                  // 模拟极端竞态：若底层试图开启第 2 步或重复调用 ask_owner，应被拦截
                  askFakeCtx.emit('session/event', session, { type: 'step/start' })
                  askFakeCtx.emit('session/event', session, {
                    type: 'tool/call',
                    data: {
                      toolCallId: 'call_ask_real_2',
                      toolName: 'ask_owner',
                      args: { question: '重复追问' },
                    },
                  })
                  if (idleResolve) idleResolve()
                })
              },
              whenIdle: () => new Promise((resolve) => { idleResolve = resolve }),
            }
            return { agent, dispose: async () => {} }
          },
        },
      }
      const askRunner = new DshBotRunner(askFakeCtx)
      const disposeAskTools = registerOrchestrationTools(askFakeCtx, askRunner, {
        baseUrl: 'http://127.0.0.1:1',
        internalToken: INTERNAL_TOKEN,
      })
      try {
        const askEvents = []
        await askRunner.execute(
          { botId: dynBotId, task: '请帮我确认镜头风格', sessionId: 'sess-ask-owner-regression' },
          (ev) => askEvents.push(ev),
        )
        const toolCallFrames = askEvents.filter((e) => e.type === 'tool_call')
        const toolResultFrames = askEvents.filter((e) => e.type === 'tool_result')
        const needsInputFrames = askEvents.filter((e) => e.type === 'needs_input')
        const errorFrames = askEvents.filter((e) => e.type === 'error')
        const doneFrames = askEvents.filter((e) => e.type === 'done')

        assert.equal(toolCallFrames.length, 1, `ask_owner tool_call 应仅 1 条，实际 ${toolCallFrames.length}`)
        assert.equal(toolResultFrames.length, 1, `ask_owner tool_result 应仅 1 条，实际 ${toolResultFrames.length}`)
        assert.equal(toolResultFrames[0].ok, true, 'ask_owner tool_result 帧 ok 必须为 true')
        assert.equal(toolResultFrames[0].failed, false, 'ask_owner tool_result 帧 failed 必须为 false')
        assert.equal(toolResultFrames[0].status, 'done', 'ask_owner tool_result 帧 status 必须为 done')
        assert.equal(toolResultFrames[0].error, undefined, 'ask_owner tool_result 帧不应有 error')
        assert.equal(needsInputFrames.length, 1, 'needs_input 帧应正常发出 1 次')
        assert.equal(needsInputFrames[0].question, '请确认镜头风格？')
        assert.equal(errorFrames.length, 0, '不应发出 error 帧')
        assert.equal(doneFrames.length, 0, 'needs_input 挂起后不应再发 done 帧')
        assert.ok(askCancelCount >= 1, 'tool_result 落帧后应优雅调用 agent.cancel 结束当前轮')
      } finally {
        disposeAskTools()
        await askRunner.dispose()
      }
      ok('ask_owner 专项回归：tool_result ok===true 无失败、toolCalls 仅 1 条、needs_input 正常发出')

      // 8. 跨会话只读查询工具（list_bot_chats / read_bot_chat）注册与转发回归
      const chatRegistered = new Map()
      const chatFakeCtx = {
        logger: { info() {}, warn() {}, error() {} },
        tools: {
          register(def) {
            chatRegistered.set(def.name, def)
            return () => chatRegistered.delete(def.name)
          },
        },
      }
      const chatForwarded = []
      const chatMockServer = http.createServer((req, res) => {
        let body = ''
        req.on('data', (c) => { body += c })
        req.on('end', () => {
          const parsed = JSON.parse(body || '{}')
          chatForwarded.push(parsed)
          res.writeHead(200, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ ok: true, summary: { ok: true, tool: parsed.name, args: parsed.args } }))
        })
      })
      await new Promise((resolve) => chatMockServer.listen(0, '127.0.0.1', resolve))
      const chatMockPort = chatMockServer.address().port
      const disposeChatTools = registerOrchestrationTools(chatFakeCtx, realRunner, {
        baseUrl: `http://127.0.0.1:${chatMockPort}`,
        internalToken: INTERNAL_TOKEN,
      })
      try {
        assert.ok(chatRegistered.has('list_bot_chats'), '应注册 list_bot_chats 工具')
        assert.ok(chatRegistered.has('read_bot_chat'), '应注册 read_bot_chat 工具')

        const listDef = chatRegistered.get('list_bot_chats')
        const readDef = chatRegistered.get('read_bot_chat')

        // 默认未传 botId/botName 时自动补 exec.agent.botId
        const r1 = await listDef.execute({ kind: 'direct', limit: 10 }, { agent: { botId: dynBotId, session: { id: 'home:x' } } })
        assert.equal(r1.failed, false)
        assert.equal(chatForwarded[0].name, 'list_bot_chats')
        assert.equal(chatForwarded[0].args.botId, dynBotId)
        assert.equal(chatForwarded[0].args.kind, 'direct')

        // 显式传 botName 时不应用当前 exec.agent.botId 覆盖
        const r2 = await listDef.execute({ botName: '编剧' }, { agent: { botId: dynBotId, session: { id: 'home:x' } } })
        assert.equal(r2.failed, false)
        assert.equal(chatForwarded[1].args.botName, '编剧')
        assert.equal(chatForwarded[1].args.botId, undefined)

        // read_bot_chat 转发 groupId 与 limit
        const r3 = await readDef.execute({ groupId: 'grp-1', limit: 15 }, { agent: { botId: dynBotId, session: { id: 'home:x' } } })
        assert.equal(r3.failed, false)
        assert.equal(chatForwarded[2].name, 'read_bot_chat')
        assert.equal(chatForwarded[2].args.groupId, 'grp-1')
        assert.equal(chatForwarded[2].args.botId, dynBotId)
        assert.equal(chatForwarded[2].args.limit, 15)
      } finally {
        disposeChatTools()
        await new Promise((resolve) => chatMockServer.close(resolve))
      }
      ok('list_bot_chats / read_bot_chat 注册与工具桥转发回归通过')

      // 8b. Bot 自主管单工具（list_my_items / create_item / update_item_status / comment_item）注册与转发回归
      {
        const itemForwarded = []
        const itemRegistered = new Map()
        const mockItemCtx = {
          tools: {
            register(def) {
              itemRegistered.set(def.name, def)
              return () => itemRegistered.delete(def.name)
            },
          },
          logger: { warn() {} },
        }
        const itemBridgeServer = http.createServer(async (req, res) => {
          const chunks = []
          for await (const c of req) chunks.push(c)
          const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'))
          itemForwarded.push(parsed)
          res.setHeader('Content-Type', 'application/json')
          res.end(JSON.stringify({ ok: true, summary: { ok: true, tool: parsed.name } }))
        })
        await new Promise((resolve) => itemBridgeServer.listen(0, '127.0.0.1', resolve))
        const itemPort = itemBridgeServer.address().port
        const disposeItems = registerOrchestrationTools(mockItemCtx, realRunner, {
          baseUrl: `http://127.0.0.1:${itemPort}`,
          internalToken: 'tok-item',
        })
        try {
          for (const tName of ['list_my_items', 'create_item', 'update_item_status', 'comment_item']) {
            assert.ok(itemRegistered.has(tName), `应注册 ${tName} 工具`)
          }
          const execCtx = { agent: { botId: 'bot-item-owner', session: { id: 'group:g-99:bot:bot-item-owner' } } }
          await itemRegistered.get('create_item').execute({ title: '测试单', status: 'planned', doneMeans: '完成' }, execCtx)
          await itemRegistered.get('list_my_items').execute({ status: 'active' }, execCtx)
          await itemRegistered.get('update_item_status').execute({ itemId: 1, status: 'waiting', waitingNote: '等确认' }, execCtx)
          await itemRegistered.get('comment_item').execute({ itemId: 1, content: '进度更新' }, execCtx)
          assert.deepEqual(
            itemForwarded.map((x) => x.name),
            ['create_item', 'list_my_items', 'update_item_status', 'comment_item'],
          )
          assert.equal(itemForwarded[0].sessionId, 'group:g-99:bot:bot-item-owner')
          assert.equal(itemForwarded[0].args.botId, 'bot-item-owner')
        } finally {
          disposeItems()
          await new Promise((resolve) => itemBridgeServer.close(resolve))
        }
      }
      ok('list_my_items / create_item / update_item_status / comment_item 注册与工具桥转发回归通过')

      // 9. Preset 显式传递回归：普通 Bot 显式传 "standard" 隔绝 selectedDefault，显式 preset 与 Blender 专家保留专属 preset
      assert.equal(resolveBotPreset('expert-omni', {}), 'standard')
      assert.equal(resolveBotPreset('custom-bot-1', {}), 'standard')
      assert.equal(resolveBotPreset('expert-blender', {}), 'expert-expert-blender')
      assert.equal(resolveBotPreset('custom-bot-1', { preset: 'expert-custom-3d' }), 'expert-custom-3d')
      assert.notEqual(
        computeBotConfigHash({ name: 'A' }, 'sys', 'custom-bot-1'),
        computeBotConfigHash({ name: 'A', preset: 'expert-custom-3d' }, 'sys', 'custom-bot-1'),
        'preset 变更应触发 computeBotConfigHash 变化',
      )

      const presetBeforeCount = createdAgents.length
      await executeDshBot({
        botId: 'general-bot-preset-check',
        botConfig: { name: '通用助手' },
        task: '检查默认 preset',
        sessionId: 'sess-preset-general',
        jobId: 'job-preset-general',
      })
      const generalAgentRecord = createdAgents[presetBeforeCount]
      assert.equal(
        generalAgentRecord?.preset,
        'standard',
        `普通 Bot 应显式传入通用 preset "standard"，实际: ${String(generalAgentRecord?.preset)}`,
      )

      await executeDshBot({
        botId: 'custom-preset-bot',
        botConfig: { name: '专属预设助手', preset: 'expert-custom-special' },
        task: '检查显式 preset',
        sessionId: 'sess-preset-custom',
        jobId: 'job-preset-custom',
      })
      const customPresetRecord = createdAgents[presetBeforeCount + 1]
      assert.equal(
        customPresetRecord?.preset,
        'expert-custom-special',
        `显式配置 preset 的 Bot 应保留其专属 preset，实际: ${String(customPresetRecord?.preset)}`,
      )

      await executeDshBot({
        botId: 'expert-blender',
        botConfig: { name: 'Blender 专家' },
        task: '检查 Blender 专家 preset',
        sessionId: 'sess-preset-blender',
        jobId: 'job-preset-blender',
      })
      const blenderPresetRecord = createdAgents[presetBeforeCount + 2]
      assert.equal(
        blenderPresetRecord?.preset,
        'expert-expert-blender',
        `Blender 专家 Bot 应使用 expert-expert-blender，实际: ${String(blenderPresetRecord?.preset)}`,
      )
      ok('Preset 隔离回归：普通 Bot 显式传 standard，显式 preset 与 Blender 专家保留专属 preset，且纳入 configHash')

      // 10. PTC 原生能力与非 Blender Bot 隔离回归
      {
        // 10a. studio-profile.mjs 幂等写入新 PTC 开关（禁用 tool-executor-native、启用 tool-executor-ptc 与 ptc-runtime，且清理遗留 tools.config.mode）
        const ptcDshHome = path.join(tmpRoot, 'ptc-dsh-home')
        const patchFile = profilePatchPath(ptcDshHome)
        fs.mkdirSync(path.dirname(patchFile), { recursive: true })
        fs.writeFileSync(patchFile, `- id: ${PTC_TOOLS_ENTRY_ID}\n  config:\n    mode: ptc\n`, 'utf8')
        writeStudioProfile({
          dshHome: ptcDshHome,
          gatewayBaseUrl: 'http://127.0.0.1:4199/v1',
          routes: [
            {
              id: 'sb-minimax',
              provider: 'minimax',
              label: 'MiniMax',
              models: [{ id: 'sb/minimax-text', key: 'minimax-text', label: 'MiniMax Text' }],
            },
          ],
          defaultModelId: 'sb/minimax-text',
        })
        const patchEntries = readProfilePatch(patchFile)
        const toolsEntry = patchEntries.find((e) => e?.id === PTC_TOOLS_ENTRY_ID)
        const nativeExecutorEntry = patchEntries.find((e) => e?.id === NATIVE_EXECUTOR_ENTRY_ID)
        const ptcExecutorEntry = patchEntries.find((e) => e?.id === PTC_EXECUTOR_ENTRY_ID)
        const ptcRuntimeEntry = patchEntries.find((e) => e?.id === PTC_RUNTIME_ENTRY_ID)
        assert.equal(nativeExecutorEntry?.disabled, true, 'cordis.patch.yml 必须禁用 tool-executor-native (disabled: true)')
        assert.equal(ptcExecutorEntry?.disabled, false, 'cordis.patch.yml 必须启用 tool-executor-ptc (disabled: false)')
        assert.equal(ptcRuntimeEntry?.disabled, false, 'cordis.patch.yml 必须显式启用 ptc-runtime (disabled: false)')
        assert.equal(toolsEntry?.config?.mode, undefined, 'cordis.patch.yml 必须清理遗留的 tools.config.mode 字段')
        assert.equal(toolsEntry, undefined, '仅含遗留 mode 的 tools 条目应在清理后移除')
        const defaultPresetEntry = patchEntries.find((e) => e?.id === AGENT_PRESET_REGISTRY_ENTRY_ID)
        assert.equal(
          defaultPresetEntry?.config?.selectedDefault,
          DEFAULT_AGENT_PRESET_ID,
          `首次写入时 agent-preset-registry.selectedDefault 应默认为 ${DEFAULT_AGENT_PRESET_ID}`,
        )
        assert.equal(
          defaultPresetEntry?.config?.default,
          DEFAULT_AGENT_PRESET_ID,
          `首次写入时 agent-preset-registry.default 应补齐为 ${DEFAULT_AGENT_PRESET_ID}`,
        )

        // 10a-2. 历史残留 selectedDefault: expert-expert-blender 幂等迁移为 ptc，保留既有 default
        const blenderLegacyHome = path.join(tmpRoot, 'ptc-blender-legacy-home')
        const blenderPatchFile = profilePatchPath(blenderLegacyHome)
        fs.mkdirSync(path.dirname(blenderPatchFile), { recursive: true })
        fs.writeFileSync(
          blenderPatchFile,
          `- id: ${AGENT_PRESET_REGISTRY_ENTRY_ID}\n  name: "@deepseek-ai/dsh-agent-preset-registry"\n  config:\n    default: standard\n    selectedDefault: ${LEGACY_BLENDER_AGENT_PRESET_ID}\n`,
          'utf8',
        )
        const baseRoutes = [
          {
            id: 'sb-minimax',
            provider: 'minimax',
            label: 'MiniMax',
            models: [{ id: 'sb/minimax-text', key: 'minimax-text', label: 'MiniMax Text' }],
          },
        ]
        writeStudioProfile({
          dshHome: blenderLegacyHome,
          gatewayBaseUrl: 'http://127.0.0.1:4199/v1',
          routes: baseRoutes,
          defaultModelId: 'sb/minimax-text',
        })
        const migratedEntries = readProfilePatch(blenderPatchFile)
        const migratedPresetEntry = migratedEntries.find((e) => e?.id === AGENT_PRESET_REGISTRY_ENTRY_ID)
        assert.equal(
          migratedPresetEntry?.config?.selectedDefault,
          DEFAULT_AGENT_PRESET_ID,
          `历史残留 ${LEGACY_BLENDER_AGENT_PRESET_ID} 应迁移为 ${DEFAULT_AGENT_PRESET_ID}`,
        )
        assert.equal(
          migratedPresetEntry?.config?.default,
          'standard',
          '迁移时应保留原有的 default 字段',
        )

        // 10a-3. 用户已显式选择其他非 Blender 预设时，保留不覆盖
        const customPresetHome = path.join(tmpRoot, 'ptc-custom-preset-home')
        const customPatchFile = profilePatchPath(customPresetHome)
        fs.mkdirSync(path.dirname(customPatchFile), { recursive: true })
        fs.writeFileSync(
          customPatchFile,
          `- id: ${AGENT_PRESET_REGISTRY_ENTRY_ID}\n  name: "@deepseek-ai/dsh-agent-preset-registry"\n  config:\n    default: standard\n    selectedDefault: expert-expert-omni\n`,
          'utf8',
        )
        writeStudioProfile({
          dshHome: customPresetHome,
          gatewayBaseUrl: 'http://127.0.0.1:4199/v1',
          routes: baseRoutes,
          defaultModelId: 'sb/minimax-text',
        })
        const customEntries = readProfilePatch(customPatchFile)
        const customPresetEntry = customEntries.find((e) => e?.id === AGENT_PRESET_REGISTRY_ENTRY_ID)
        assert.equal(
          customPresetEntry?.config?.selectedDefault,
          'expert-expert-omni',
          '用户显式选择的非 Blender 预设应保留不被覆盖',
        )
        ok('studio-profile.mjs 幂等写入新 PTC 开关（禁用 tool-executor-native、启用 tool-executor-ptc & ptc-runtime，清理遗留 tools.config.mode）与默认预设 ptc 及 expert-expert-blender 迁移')

        // 10b. DshBotRunner: agentPresets.mount('standard') + 非 Blender Bot 隔离 blender_* + run_code 轨迹透传 + PTC ask_owner 挂起
        const mountedPresets = []
        const restrictCalls = []
        const createdMetas = []
        const cancelledReasons = []

        const makePtcMockCtx = (scenario) => {
          const eventHandlers = new Map()
          const emitBus = (evName, ...args) => {
            for (const fn of eventHandlers.get(evName) || []) fn(...args)
          }
          const mockTools = {
            schemas: () => [
              { name: 'bash' },
              { name: 'fs_read' },
              { name: 'blender_run' },
              { name: 'blender_py' },
            ],
            get: (name) =>
              ['bash', 'fs_read', 'blender_run', 'blender_py', 'blender_session'].includes(name)
                ? { name }
                : undefined,
            restrict: (filter) => {
              restrictCalls.push(filter)
              return () => {}
            },
          }
          return {
            get: (key) => {
              if (key === 'agentPresets') {
                return {
                  resolve: async (id) => ({ id: id || 'standard' }),
                  mount: async (_agentCtx, id) => {
                    mountedPresets.push(id)
                  },
                }
              }
              return undefined
            },
            on: (evName, fn) => {
              if (!eventHandlers.has(evName)) eventHandlers.set(evName, new Set())
              eventHandlers.get(evName).add(fn)
              return () => eventHandlers.get(evName)?.delete(fn)
            },
            agents: {
              create: async (opts) => {
                createdMetas.push(opts.meta)
                if (typeof opts.setup === 'function') {
                  await opts.setup({ tools: mockTools, systemPrompt: { section: () => {} } })
                }
                const sess = { id: opts.sessionId || 'sess-ptc-1', events: [] }
                let runnerRef = null
                const agent = {
                  id: sess.id,
                  session: sess,
                  cancel: (reason) => {
                    cancelledReasons.push(reason)
                  },
                  followup: () => {},
                  whenIdle: async () => {
                    emitBus('session/event', sess, { type: 'step/start' })
                    if (scenario === 'run_code_trajectory') {
                      emitBus('session/event', sess, {
                        type: 'tool/call',
                        data: {
                          toolCallId: 'tc_ptc_1',
                          toolName: 'run_code',
                          args: {
                            description: '列出目录并读取 README',
                            code: 'const out = await tools.bash({ command: "ls -la" }); return out;',
                          },
                        },
                      })
                      emitBus('session/event', sess, {
                        type: 'tool/result',
                        data: {
                          toolCallId: 'tc_ptc_1',
                          toolName: 'run_code',
                          result: { stdout: 'README.md\npackage.json' },
                          ok: true,
                        },
                      })
                      emitBus('session/event', sess, {
                        type: 'assistant/message',
                        data: {
                          message: {
                            role: 'assistant',
                            content: [{ type: 'text', text: '已通过 run_code 完成读取。' }],
                          },
                        },
                      })
                    } else if (scenario === 'run_code_ask_owner') {
                      emitBus('session/event', sess, {
                        type: 'tool/call',
                        data: {
                          toolCallId: 'tc_ptc_ask',
                          toolName: 'run_code',
                          args: {
                            description: '向主人确认方案',
                            code: 'await tools.ask_owner({ question: "确认使用水墨风吗？", options: ["水墨风", "赛博风"] });',
                          },
                        },
                      })
                      // 模拟 run_code 内部调用 ask_owner 触发 signalNeedsInput
                      ptcRunnerAsk.signalNeedsInput(sess.id, {
                        question: '确认使用水墨风吗？',
                        options: ['水墨风', '赛博风'],
                        callId: 'inner_ask_1',
                      })
                      emitBus('session/event', sess, {
                        type: 'tool/result',
                        data: {
                          toolCallId: 'tc_ptc_ask',
                          toolName: 'run_code',
                          result: { status: 'waiting_owner' },
                          ok: true,
                        },
                      })
                    }
                  },
                }
                return { agent, dispose: async () => {} }
              },
            },
          }
        }

        // 10b-1. 普通 Bot：挂载 standard preset + 隔离 blender_* + run_code 轨迹透传 + toolExecutorMode=ptc
        const ptcFrames1 = []
        const ptcRunner1 = new DshBotRunner(makePtcMockCtx('run_code_trajectory'))
        await ptcRunner1.execute(
          {
            botId: 'general-ptc-bot',
            botConfig: { name: '通用PTC助手' },
            task: '读取目录',
            sessionId: 'sess-ptc-traj',
          },
          (ev) => ptcFrames1.push(ev),
        )
        assert.equal(mountedPresets[0], 'standard', '普通 Bot 应通过 agentPresets.mount 挂载 standard preset')
        assert.equal(createdMetas[0]?.toolExecutorMode, 'ptc', 'Bot 运行元信息应记录 toolExecutorMode: ptc')
        const denyCall = restrictCalls.find((f) => Array.isArray(f?.deny))
        assert.ok(denyCall, '普通 Bot 应调用 tools.restrict({ deny: [...] }) 隔离 blender_* 工具')
        assert.ok(denyCall.deny.includes('blender_run') && denyCall.deny.includes('blender_py'), 'deny 列表应包含 blender_run / blender_py')
        const tcFrame = ptcFrames1.find((f) => f.type === 'tool_call' && f.toolName === 'run_code')
        const trFrame = ptcFrames1.find((f) => f.type === 'tool_result' && f.toolName === 'run_code')
        const doneFrame = ptcFrames1.find((f) => f.type === 'done')
        assert.equal(tcFrame?.args?.description, '列出目录并读取 README', 'run_code tool_call 应透传 description')
        assert.ok(String(tcFrame?.args?.code || '').includes('tools.bash'), 'run_code tool_call 应透传 code')
        assert.deepEqual(trFrame?.result, { stdout: 'README.md\npackage.json' }, 'run_code tool_result 应透传 result')
        assert.equal(doneFrame?.toolExecutorMode, 'ptc', 'done 帧应携带 toolExecutorMode: ptc')

        // 10b-2. Blender 专家 Bot：不得隔离 blender_* 工具
        const restrictCountBeforeBlender = restrictCalls.length
        const ptcRunnerBlender = new DshBotRunner(makePtcMockCtx('run_code_trajectory'))
        await ptcRunnerBlender.execute(
          {
            botId: 'expert-blender',
            botConfig: { name: 'Blender 专家' },
            task: '检查 blender 工具可用性',
            sessionId: 'sess-ptc-blender',
          },
          () => {},
        )
        const blenderDenyCall = restrictCalls.slice(restrictCountBeforeBlender).find((f) => Array.isArray(f?.deny))
        assert.equal(blenderDenyCall, undefined, 'Blender 专家 Bot 不得被 deny blender_* 工具')

        // 10b-3. PTC run_code 内部调用 ask_owner 触发 needs_input 挂起并优雅 cancel
        const ptcFramesAsk = []
        const cancelCountBeforeAsk = cancelledReasons.length
        const ptcRunnerAsk = new DshBotRunner(makePtcMockCtx('run_code_ask_owner'))
        await ptcRunnerAsk.execute(
          {
            botId: 'general-ptc-ask',
            botConfig: { name: 'PTC提问助手' },
            task: '确认画风',
            sessionId: 'sess-ptc-ask',
          },
          (ev) => ptcFramesAsk.push(ev),
        )
        const askTrFrame = ptcFramesAsk.find((f) => f.type === 'tool_result' && f.toolName === 'run_code')
        const needsInputFrame = ptcFramesAsk.find((f) => f.type === 'needs_input')
        assert.equal(askTrFrame?.failed, false, 'run_code 内触发 ask_owner 时 tool_result 不应标记为 failed')
        assert.equal(needsInputFrame?.question, '确认使用水墨风吗？', 'run_code 结束后应正常发出 needs_input 帧')
        assert.ok(cancelledReasons.length > cancelCountBeforeAsk, '发出 needs_input 后应优雅 cancel 结束当前轮')
        ok('PTC 回归：standard preset 挂载、非 Blender Bot 隔离 blender_*、run_code 轨迹透传与 ask_owner 挂起全部通过')

        // 10c. complete prompt section 冲突回归：expert-expert-blender 自带 deployment:persona-prefix (complete: true) 不冲突，普通 standard Bot 保持 complete: true
        {
          const runPromptSectionScenario = async ({ botId, botConfig, presetHasPersonaPrefixComplete = false }) => {
            const sectionsMap = new Map()
            const eventHandlers = new Map()
            const emitBus = (evName, ...args) => {
              for (const fn of eventHandlers.get(evName) || []) fn(...args)
            }
            const mockSystemPrompt = {
              layers: {
                global: { sections: sectionsMap },
                chainLayers: () => [],
              },
              section(def) {
                sectionsMap.set(def.name, def)
              },
              assemble() {
                const defs = [...sectionsMap.values()]
                const completes = defs.filter((s) => s.complete === true)
                if (completes.length > 1) {
                  throw new Error(
                    `multiple complete prompt sections are active: ${completes.map((s) => JSON.stringify(s.name)).join(', ')}`,
                  )
                }
                return defs.map((s) => ({
                  name: s.name,
                  complete: s.complete === true,
                  text: typeof s.text === 'function' ? s.text({}) : String(s.text || ''),
                }))
              },
            }
            const ctx = {
              get: (key) => {
                if (key === 'agentPresets') {
                  return {
                    resolve: async (id) => ({ id: id || 'standard' }),
                    mount: async (agentCtx, id) => {
                      if (id === 'expert-expert-blender' || presetHasPersonaPrefixComplete) {
                        agentCtx.systemPrompt.section({
                          name: 'deployment:persona-prefix',
                          order: 0,
                          text: () => 'Blender Expert Persona Prefix',
                          complete: true,
                        })
                      }
                    },
                  }
                }
                return undefined
              },
              on: (evName, fn) => {
                if (!eventHandlers.has(evName)) eventHandlers.set(evName, new Set())
                eventHandlers.get(evName).add(fn)
                return () => eventHandlers.get(evName)?.delete(fn)
              },
              agents: {
                create: async (opts) => {
                  if (typeof opts.setup === 'function') {
                    await opts.setup({ tools: {}, systemPrompt: mockSystemPrompt })
                  }
                  const sess = { id: opts.sessionId || `sess-${botId}`, events: [] }
                  let assembled = null
                  const agent = {
                    id: sess.id,
                    session: sess,
                    cancel: () => {},
                    followup: () => {},
                    whenIdle: async () => {
                      // 模拟真实 dsh 在 turn 执行时调用 systemPrompt.assemble()
                      assembled = mockSystemPrompt.assemble()
                      emitBus('session/event', sess, { type: 'step/start' })
                      emitBus('session/event', sess, {
                        type: 'assistant/message',
                        data: {
                          message: {
                            role: 'assistant',
                            content: [{ type: 'text', text: `[ok:${botId}]` }],
                          },
                        },
                      })
                    },
                  }
                  return { agent, dispose: async () => {}, getAssembled: () => assembled }
                },
              },
            }
            const frames = []
            const runner = new DshBotRunner(ctx)
            await runner.execute(
              {
                botId,
                botConfig,
                task: '测试 systemPrompt section 合并',
                sessionId: `sess-sp-${botId}`,
              },
              (ev) => frames.push(ev),
            )
            return { frames, sectionsMap }
          }

          // 场景 1：expert-expert-blender preset 已存在 deployment:persona-prefix (complete: true)
          const blenderRes = await runPromptSectionScenario({
            botId: 'expert-blender',
            botConfig: { name: 'Blender 三维', soul: '你是专业三维建模专家。' },
            presetHasPersonaPrefixComplete: true,
          })
          const blenderErr = blenderRes.frames.find((f) => f.type === 'error')
          const blenderDone = blenderRes.frames.find((f) => f.type === 'done')
          assert.equal(blenderErr, undefined, `expert-blender 不应触发 complete section 冲突，实际错误: ${blenderErr?.message}`)
          assert.equal(blenderDone?.output, '[ok:expert-blender]')
          assert.equal(
            blenderRes.sectionsMap.get('bots-runtime:expert-blender')?.complete,
            false,
            'expert-blender 应以 complete: false 非冲突模式注册 section',
          )
          assert.equal(
            blenderRes.sectionsMap.get('deployment:persona-prefix')?.complete,
            true,
            'deployment:persona-prefix 应保持原有 complete: true',
          )

          // 场景 2：普通自定义 Bot（standard preset，无已有 complete section）保持 complete: true 且 SOUL 生效
          const stdRes = await runPromptSectionScenario({
            botId: 'custom-std-bot',
            botConfig: { name: '普通自定义助手', soul: 'CUSTOM_STD_SOUL_TOKEN' },
            presetHasPersonaPrefixComplete: false,
          })
          const stdErr = stdRes.frames.find((f) => f.type === 'error')
          const stdDone = stdRes.frames.find((f) => f.type === 'done')
          assert.equal(stdErr, undefined, `普通 Bot 不应报错，实际错误: ${stdErr?.message}`)
          assert.equal(stdDone?.output, '[ok:custom-std-bot]')
          const stdSection = stdRes.sectionsMap.get('bots-runtime:custom-std-bot')
          assert.equal(stdSection?.complete, true, '普通 standard preset Bot 应保持 complete: true')
          assert.ok(
            String(stdSection?.text?.() || '').includes('CUSTOM_STD_SOUL_TOKEN'),
            '普通 Bot 的 SOUL/systemPrompt 内容应完整注入',
          )

          // 场景 3：standard preset 但宿主动态存在 complete section 时自动降级为 complete: false
          const stdFallbackRes = await runPromptSectionScenario({
            botId: 'custom-std-fallback',
            botConfig: { name: '降级测试助手', soul: 'FALLBACK_SOUL' },
            presetHasPersonaPrefixComplete: true,
          })
          assert.equal(stdFallbackRes.frames.find((f) => f.type === 'error'), undefined)
          assert.equal(
            stdFallbackRes.sectionsMap.get('bots-runtime:custom-std-fallback')?.complete,
            false,
            '宿主已存在 complete section 时，standard Bot 亦应动态降级为 complete: false',
          )
          ok('complete section 冲突回归：expert-blender 与 deployment:persona-prefix 无冲突，普通 Bot 保持 complete: true 且动态降级生效')

          // ── 回归：PTC description 提取透传 + 对象类型 error 安全序列化 ──
          {
            const eventHandlers = new Map()
            const emitBus = (evName, ...args) => {
              const list = eventHandlers.get(evName)
              if (!list) return
              for (const fn of [...list]) fn(...args)
            }
            const ctx = {
              get: () => undefined,
              on: (evName, fn) => {
                if (!eventHandlers.has(evName)) eventHandlers.set(evName, new Set())
                eventHandlers.get(evName).add(fn)
                return () => eventHandlers.get(evName)?.delete(fn)
              },
              agents: {
                create: async (opts) => {
                  const sess = { id: opts.sessionId || 'sess-ptc-err', events: [] }
                  const agent = {
                    id: sess.id,
                    session: sess,
                    cancel: () => {},
                    followup: () => {},
                    whenIdle: async () => {
                      emitBus('session/event', sess, { type: 'step/start' })
                      emitBus('session/event', sess, {
                        type: 'tool/call',
                        data: {
                          toolCallId: 'tc_desc_1',
                          toolName: 'run_code',
                          args: { code: 'print(1)', description: '执行渲染脚本' },
                        },
                      })
                      emitBus('session/event', sess, {
                        type: 'tool/ptc-dispatch-start',
                        time: 1000,
                        data: {
                          rootCallId: 'tc_desc_1',
                          parentCallId: 'tc_desc_1',
                          subCallId: 'tc_desc_1:ptc:1',
                          name: 'read_file',
                          arguments: { path: '/tmp/a.txt' },
                        },
                      })
                      emitBus('session/event', sess, {
                        type: 'tool/ptc-dispatch',
                        time: 1045,
                        data: {
                          rootCallId: 'tc_desc_1',
                          parentCallId: 'tc_desc_1',
                          subCallId: 'tc_desc_1:ptc:1',
                          name: 'read_file',
                          arguments: { path: '/tmp/a.txt' },
                          isError: false,
                          content: [{ type: 'text', text: 'file content ok' }],
                        },
                      })
                      emitBus('session/event', sess, {
                        type: 'tool/ptc-dispatch-start',
                        time: 1050,
                        data: {
                          rootCallId: 'tc_desc_1',
                          parentCallId: 'tc_desc_1',
                          subCallId: 'tc_desc_1:ptc:2',
                          name: 'write_file',
                          arguments: { path: '/tmp/b.txt' },
                        },
                      })
                      emitBus('session/event', sess, {
                        type: 'tool/ptc-dispatch',
                        time: 1070,
                        data: {
                          rootCallId: 'tc_desc_1',
                          parentCallId: 'tc_desc_1',
                          subCallId: 'tc_desc_1:ptc:2',
                          name: 'write_file',
                          arguments: { path: '/tmp/b.txt' },
                          isError: true,
                          content: [{ type: 'text', text: 'permission denied' }],
                          error: { name: 'ToolError', code: 'EACCES', reason: 'no write access' },
                        },
                      })
                      emitBus('session/event', sess, {
                        type: 'tool/result',
                        data: {
                          toolCallId: 'tc_desc_1',
                          toolName: 'run_code',
                          failed: true,
                          error: { code: 'E_SYNTAX', line: 4 },
                        },
                      })
                      emitBus('session/event', sess, {
                        type: 'tool/result',
                        data: {
                          toolCallId: 'tc_err_msg',
                          toolName: 'run_code',
                          failed: true,
                          error: { message: 'exec timeout' },
                        },
                      })
                      emitBus('session/event', sess, {
                        type: 'tool/result',
                        data: {
                          toolCallId: 'tc_err_blocks',
                          toolName: 'run_code',
                          failed: true,
                          error: { content: [{ type: 'text', text: 'line 1' }, { type: 'text', text: 'line 2' }] },
                        },
                      })
                      emitBus('session/event', sess, {
                        type: 'tool/result',
                        data: {
                          message: {
                            role: 'tool',
                            source: { kind: 'tool', callId: 'tc_source_callid' },
                            content: [{ type: 'text', text: 'block error detail', isError: true }],
                          },
                        },
                      })
                      emitBus('session/event', sess, {
                        type: 'assistant/message',
                        data: {
                          message: {
                            role: 'assistant',
                            content: [{ type: 'text', text: 'done' }],
                          },
                        },
                      })
                    },
                  }
                  return { agent, dispose: async () => {} }
                },
              },
            }
            const frames = []
            const runner = new DshBotRunner(ctx)
            await runner.execute(
              {
                botId: 'ptc-err-bot',
                botConfig: { name: 'PTC 回归测试' },
                task: '测试 error 序列化与 description 提取',
                sessionId: 'sess-ptc-err',
              },
              (ev) => frames.push(ev),
            )
            const tcFrame = frames.find((f) => f.type === 'tool_call' && f.callId === 'tc_desc_1')
            assert.equal(tcFrame?.description, '执行渲染脚本', 'dsh-runner 应从 args.description 提取顶层 description')

            const trObj = frames.find((f) => f.type === 'tool_result' && f.callId === 'tc_desc_1')
            const trMsg = frames.find((f) => f.type === 'tool_result' && f.callId === 'tc_err_msg')
            const trBlocks = frames.find((f) => f.type === 'tool_result' && f.callId === 'tc_err_blocks')
            const trSource = frames.find((f) => f.type === 'tool_result' && f.callId === 'tc_source_callid')
            assert.ok(trObj?.error && !trObj.error.includes('[object Object]'), `对象 error 不应变成 [object Object]，实际: ${trObj?.error}`)
            assert.equal(trObj.error, JSON.stringify({ code: 'E_SYNTAX', line: 4 }))
            assert.equal(trMsg?.error, 'exec timeout')
            assert.equal(trBlocks?.error, 'line 1\nline 2')
            assert.equal(trSource?.ok, false, 'msg.content[0].isError 应判定为失败')
            assert.equal(trSource?.result, 'block error detail', 'ContentBlock[] 应展平为文本')
            assert.equal(trSource?.error, 'block error detail', '无 data.error 时应从展平内容兜底 error')
            assert.equal(trObj?.subCalls?.length, 2, 'run_code tool_result 应聚合 2 条 subCalls')
            assert.equal(trObj.subCalls[0].callId, 'tc_desc_1:ptc:1')
            assert.equal(trObj.subCalls[0].toolName, 'read_file')
            assert.equal(trObj.subCalls[0].ok, true)
            assert.equal(trObj.subCalls[0].status, 'done')
            assert.equal(trObj.subCalls[0].result, 'file content ok')
            assert.equal(trObj.subCalls[0].durationMs, 45)
            assert.equal(trObj.subCalls[1].callId, 'tc_desc_1:ptc:2')
            assert.equal(trObj.subCalls[1].ok, false)
            assert.equal(trObj.subCalls[1].status, 'error')
            assert.equal(trObj.subCalls[1].error, 'no write access')
            assert.equal(trObj.subCalls[1].durationMs, 20)

            // 验证 dsh-bots-client 透传顶层 description、回填 args.description 以及聚合 tool_subcall 到外层 subCalls
            const ptcServer = http.createServer((req, res) => {
              if (req.method === 'POST' && req.url === '/internal/dsh-bots/execute') {
                res.writeHead(200, { 'Content-Type': 'application/x-ndjson; charset=utf-8' })
                res.write(
                  `${JSON.stringify({
                    type: 'tool_call',
                    callId: 'tc_top_desc',
                    toolName: 'run_code',
                    description: '顶层描述透传',
                    args: { code: '1+1' },
                  })}\n`,
                )
                res.write(
                  `${JSON.stringify({
                    type: 'tool_subcall',
                    phase: 'done',
                    parentCallId: 'tc_top_desc',
                    callId: 'tc_top_desc:ptc:1',
                    toolName: 'list_files',
                    args: { dir: '.' },
                    result: 'a.txt',
                    ok: true,
                    status: 'done',
                    durationMs: 12,
                  })}\n`,
                )
                res.write(
                  `${JSON.stringify({
                    type: 'tool_call',
                    callId: 'tc_args_desc',
                    toolName: 'run_code',
                    args: { code: '2+2', description: '从 args 回填描述' },
                  })}\n`,
                )
                res.write(`${JSON.stringify({ type: 'done', output: 'ok', steps: 1 })}\n`)
                res.end()
                return
              }
              res.writeHead(404)
              res.end()
            })
            await new Promise((resolve) => ptcServer.listen(0, '127.0.0.1', resolve))
            try {
              const { port } = ptcServer.address()
              setDshBotsHostResolver(() => ({ baseUrl: `http://127.0.0.1:${port}`, token: INTERNAL_TOKEN }))
              const seenCallbacks = []
              const execRes = await executeDshBot({
                botId: 'ptc-err-bot',
                task: 'test description passthrough',
                sessionId: 'sess-ptc-client',
                onToolCall: (frame) => seenCallbacks.push(frame),
              })
              assert.equal(seenCallbacks.length, 3)
              assert.equal(seenCallbacks[0].description, '顶层描述透传')
              assert.equal(seenCallbacks[1].subCalls?.[0]?.toolName, 'list_files')
              assert.equal(seenCallbacks[2].description, '从 args 回填描述')
              assert.equal(execRes.toolCalls?.[0]?.description, '顶层描述透传')
              assert.equal(execRes.toolCalls?.[0]?.subCalls?.[0]?.callId, 'tc_top_desc:ptc:1')
              assert.equal(execRes.toolCalls?.[0]?.subCalls?.[0]?.result, 'a.txt')
              assert.equal(execRes.toolCalls?.[1]?.description, '从 args 回填描述')
            } finally {
              await new Promise((resolve) => ptcServer.close(resolve))
            }
            ok('PTC description 提取透传、subCalls 聚合与对象类型 error/ContentBlock 安全序列化回归通过')

            // 22. dsh-runner toolIds 过滤与热生效回归：空数组默认标准工具+隔离 blender_*、非空白名单精准 allow、显式勾选 blender_* 不被误杀
            {
              const restrictLog = []
              const registeredTools = new Map([
                ['read_shots', { name: 'read_shots' }],
                ['generate_keyframe', { name: 'generate_keyframe' }],
                ['blender_run', { name: 'blender_run' }],
                ['blender_py', { name: 'blender_py' }],
              ])
              const fakeToolIdsCtx = {
                agents: {
                  async create(spec) {
                    const agentCtx = {
                      systemPrompt: { register() {} },
                      tools: {
                        get(name) {
                          return registeredTools.get(name) || null
                        },
                        schemas() {
                          return [...registeredTools.values()]
                        },
                        restrict(rule) {
                          restrictLog.push(rule)
                        },
                      },
                    }
                    if (typeof spec.setup === 'function') await spec.setup(agentCtx)
                    return {
                      id: `sess_${restrictLog.length}`,
                      async prompt() {
                        return { text: 'ok', steps: 1, finishReason: 'stop' }
                      },
                      async dispose() {},
                    }
                  },
                },
                llm: { resolveModel: () => ({ id: 'sb/gpt-4.1' }) },
              }
              const toolIdsRunner = new DshBotRunner(fakeToolIdsCtx, {
                studioBaseUrl: 'http://127.0.0.1:1',
                internalToken: INTERNAL_TOKEN,
              })
              try {
                // (a) 留空 []：默认全部标准工具可用，仅隔离 blender_*
                await toolIdsRunner.execute(
                  {
                    botId: 'normal-tool-bot',
                    sessionId: 'sess-toolids-hot',
                    task: 'run default',
                    botConfig: { id: 'normal-tool-bot', name: '普通 Bot', toolIds: [] },
                  },
                  () => {},
                )
                assert.equal(restrictLog.length, 1)
                assert.ok(Array.isArray(restrictLog[0].deny) && restrictLog[0].deny.includes('blender_run'), '空 toolIds 应默认隔离 blender_*')
                assert.equal(restrictLog[0].allow, undefined, '空 toolIds 不应设置 allow 白名单')

                // (b) 同一 sessionId 热切换为非空白名单：精准 allow
                await toolIdsRunner.execute(
                  {
                    botId: 'normal-tool-bot',
                    sessionId: 'sess-toolids-hot',
                    task: 'run allowlist',
                    botConfig: { id: 'normal-tool-bot', name: '普通 Bot', toolIds: ['read_shots', 'generate_keyframe'] },
                  },
                  () => {},
                )
                assert.equal(restrictLog.length, 2, 'toolIds 变更后应触发 configHash 刷新并重建 session')
                assert.deepEqual(restrictLog[1], { allow: ['read_shots', 'generate_keyframe'] })

                // (c) 非 Blender Bot 显式勾选 blender_run：精准 allow 且不被非 Blender 隔离误杀
                await toolIdsRunner.execute(
                  {
                    botId: 'normal-tool-bot',
                    sessionId: 'sess-toolids-hot',
                    task: 'run with blender',
                    botConfig: { id: 'normal-tool-bot', name: '普通 Bot', toolIds: ['read_shots', 'blender_run'] },
                  },
                  () => {},
                )
                assert.equal(restrictLog.length, 3)
                assert.deepEqual(restrictLog[2], { allow: ['read_shots', 'blender_run'] })
                assert.equal(restrictLog[2].deny, undefined, '显式勾选 blender_run 时不应触发 deny 误杀')
              } finally {
                await toolIdsRunner.dispose()
              }
              ok('dsh-runner toolIds 过滤与热生效回归通过（空数组默认隔离 blender_* / 白名单精准 allow / 显式 blender_* 不误杀）')
            }
          }
        }
      }
    } finally {
      try {
        deleteCustomExpert(dynBotId)
      } catch {}
    }
  } finally {
    clearDshBotsHostResolver()
    disposeRealRoutes()
    await realRunner.dispose()
    await new Promise((resolve) => realServer.close(resolve))
  }

  // 5. 轨道 2：技能「元信息索引 + 按需读全文」两段式懒加载回归
  {
    const installedDir = path.join(tmpRoot, 'installed-skills')
    const demoSkillDir = path.join(installedDir, 'demo-lazy-skill')
    const hugeSkillDir = path.join(installedDir, 'huge-lazy-skill')
    fs.mkdirSync(demoSkillDir, { recursive: true })
    fs.mkdirSync(hugeSkillDir, { recursive: true })

    const bodyMarker = 'SECRET_FULL_SKILL_BODY_NEVER_IN_SYSTEM_PROMPT_9981'
    fs.writeFileSync(
      path.join(demoSkillDir, 'SKILL.md'),
      [
        '---',
        'name: 懒加载分镜审片',
        'description: 当需要审查镜头节奏、构图与剪辑连贯性时使用',
        '---',
        '# 懒加载分镜审片操作手册',
        '',
        `完整正文标记：${bodyMarker}`,
      ].join('\n'),
      'utf8',
    )

    const hugeContent = `---\nname: 超大技能手册\ndescription: 超长内容截断测试\n---\n${'A'.repeat(70 * 1024)}`
    fs.writeFileSync(path.join(hugeSkillDir, 'SKILL.md'), hugeContent, 'utf8')

    // 5a. System Prompt 仅含技能元信息索引与 read_skill 引导，不含 SKILL.md 正文全文
    const sysPrompt = buildBotSystemSections('bot-lazy-check', {
      name: '懒加载测试 Bot',
      skillIds: ['demo-lazy-skill'],
    })
    assert.ok(sysPrompt.includes('## 可用技能索引'), 'System Prompt 应包含「## 可用技能索引」段')
    assert.ok(sysPrompt.includes(SKILL_INDEX_GUIDANCE), 'System Prompt 应包含 read_skill 按需加载引导')
    assert.ok(sysPrompt.includes('demo-lazy-skill'), '索引应包含技能 id')
    assert.ok(sysPrompt.includes('懒加载分镜审片'), '索引应包含技能名称')
    assert.ok(sysPrompt.includes('当需要审查镜头节奏、构图与剪辑连贯性时使用'), '索引应包含一句话触发描述')
    assert.ok(sysPrompt.includes('SKILL.md'), '索引应包含技能路径')
    assert.ok(!sysPrompt.includes(bodyMarker), 'System Prompt 绝不可塞入 SKILL.md 正文全文')

    // 5b. read_skill 工具注册与桥接转发校验
    const registeredTools = new Map()
    const bridgeCalls = []
    const bridgeServer = http.createServer(async (req, res) => {
      const pathname = String(req.url || '').split('?')[0]
      if (req.method === 'POST' && pathname === '/api/studio/tools/execute') {
        const body = await readJsonBody(req)
        bridgeCalls.push(body)
        const result = readSkillForBridge({
          appRoot: process.cwd(),
          skillId: body?.args?.skillId || '',
          name: body?.args?.name || '',
        })
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify(result))
        return
      }
      res.writeHead(404, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ ok: false }))
    })
    await new Promise((resolve) => bridgeServer.listen(0, '127.0.0.1', resolve))
    const bridgeBaseUrl = `http://127.0.0.1:${bridgeServer.address().port}`
    try {
      const disposeTools = registerOrchestrationTools(
        {
          tools: {
            register(def) {
              registeredTools.set(def.name, def)
              return () => registeredTools.delete(def.name)
            },
          },
        },
        null,
        { baseUrl: bridgeBaseUrl, internalToken: INTERNAL_TOKEN },
      )
      try {
        assert.ok(registeredTools.has('read_skill'), 'bots-runtime 应已注册 read_skill 工具')
        assert.ok(
          BRIDGE_EXTRA_BOT_TOOLS.some((t) => t.name === 'read_skill'),
          'BRIDGE_EXTRA_BOT_TOOLS 应包含 read_skill 定义',
        )

        const readSkillTool = registeredTools.get('read_skill')
        const viaBridgeById = await readSkillTool.execute({ skillId: 'demo-lazy-skill' }, { botId: 'bot-lazy-check' })
        assert.equal(viaBridgeById.failed, false)
        assert.equal(bridgeCalls.length, 1)
        assert.equal(bridgeCalls[0].name, 'read_skill')
        assert.ok(String(viaBridgeById.details?.content || '').includes(bodyMarker), '按 skillId 应返回完整 SKILL.md 正文')

        const viaBridgeByName = await readSkillTool.execute({ name: '懒加载分镜审片' }, { botId: 'bot-lazy-check' })
        assert.equal(viaBridgeByName.failed, false)
        assert.equal(viaBridgeByName.details?.skillId, 'demo-lazy-skill')
        assert.ok(String(viaBridgeByName.details?.content || '').includes(bodyMarker), '按 name 应返回完整 SKILL.md 正文')

        const hugeRes = readSkillForBridge({ appRoot: process.cwd(), skillId: 'huge-lazy-skill' })
        assert.equal(hugeRes.ok, true)
        assert.equal(hugeRes.truncated, true, '超过 64KB 的 SKILL.md 应触发截断保护')
        assert.equal(hugeRes.returnedBytes, 64 * 1024)
        assert.ok(String(hugeRes.content || '').includes('已截断显示前'), '截断后应附带明确截断提示')

        const traversalRes = readSkillForBridge({ appRoot: process.cwd(), skillId: '../etc/passwd' })
        assert.equal(traversalRes.ok, false, '路径穿越入参必须被拦截')
        assert.ok(String(traversalRes.error || '').includes('非法路径字符'))

        const missingRes = readSkillForBridge({ appRoot: process.cwd(), skillId: 'non-existent-skill-xyz' })
        assert.equal(missingRes.ok, false, '未找到技能应返回 ok: false')
        assert.ok(String(missingRes.error || '').includes('未找到技能'))
        assert.ok(Array.isArray(missingRes.availableSkills) && missingRes.availableSkills.some((s) => s.id === 'demo-lazy-skill'))
      } finally {
        disposeTools()
      }
    } finally {
      await new Promise((resolve) => bridgeServer.close(resolve))
    }
    ok('轨道 2 技能两段式懒加载回归通过（System Prompt 仅含元信息索引 + read_skill 桥接/按 id 与 name 读取/64KB 截断/防穿越/未找到提示）')
  }

  // 24. P0 回归：readSkillForBridge 复用 listSkillInstalls + listSkillFiles + mergeSkillCatalog，支持纯 SQLite 安装技能（无磁盘目录）
  {
    const { dbPath: initAppDbPath, upsertSkillInstall, deleteSkillInstall } = await import('./server/db.mjs')
    const { readSkillForBridge } = await import('./server/studio-tool-bridge.mjs')
    const dbAppRoot = path.join(tmpRoot, 'p0-skill-install-root')
    fs.mkdirSync(path.join(dbAppRoot, 'projects'), { recursive: true })
    const prevProjectsDir = process.env.SB_PROJECTS_DIR
    process.env.SB_PROJECTS_DIR = path.join(dbAppRoot, 'projects')
    try {
      initAppDbPath(path.join(dbAppRoot, 'projects'))
      const sampleSkillMd = '---\nname: Seedance Prompt Expert\ndescription: Seedance 2.5 提示词专家\n---\n\n# Seedance Prompt Expert\n核心规范正文。'
      upsertSkillInstall({
        id: 'seedance-prompt-expert',
        provider: 'skillhub',
        slug: 'seedance-prompt-expert',
        namespace: 'official',
        version: '1.0.0',
        text: sampleSkillMd,
        meta: { name: 'Seedance Prompt Expert' },
      })
      const hitById = readSkillForBridge({
        appRoot: dbAppRoot,
        skillId: 'seedance-prompt-expert',
        allowedSkillIds: ['seedance-prompt-expert'],
      })
      assert.equal(hitById.ok, true, `SQLite skill_installs 技能应可被 read_skill 读到，实际：${hitById.error}`)
      assert.equal(hitById.skillId, 'seedance-prompt-expert')
      assert.equal(hitById.name, 'Seedance Prompt Expert')
      assert.ok(hitById.content.includes('核心规范正文'), '应返回 SQLite 中保存的 SKILL.md 完整正文')

      const hitByName = readSkillForBridge({
        appRoot: dbAppRoot,
        name: 'Seedance Prompt Expert',
        allowedSkillIds: ['seedance-prompt-expert'],
      })
      assert.equal(hitByName.ok, true, '按 frontmatter name 也应匹配 SQLite 安装技能')
      deleteSkillInstall('seedance-prompt-expert')
    } finally {
      if (prevProjectsDir === undefined) delete process.env.SB_PROJECTS_DIR
      else process.env.SB_PROJECTS_DIR = prevProjectsDir
    }
    ok('P0 回归：read_skill 复用 listSkillInstalls + mergeSkillCatalog，纯 SQLite 安装技能读取通过')
  }

  // 25. P1 回归：done 帧带 toolCalls: [] 不覆盖流式收集的 run_code（含 description 与 subCalls），1v1 私聊落库完整
  {
    const { sendBotHomeMessage } = await import('./server/bot-direct-chat.mjs')
    const mockFetch = async () => {
      const frames = [
        {
          type: 'tool_call',
          callId: 'tc_p1_run_1',
          toolCallId: 'tc_p1_run_1',
          toolName: 'run_code',
          name: 'run_code',
          args: { description: '检查项目脚本', code: 'await tools.read_project_script()' },
          description: '检查项目脚本',
          step: 1,
        },
        {
          type: 'tool_subcall',
          phase: 'done',
          parentCallId: 'tc_p1_run_1',
          callId: 'tc_p1_run_1:ptc:1',
          toolName: 'read_project_script',
          args: { project: 'demo' },
          result: 'script ok',
          ok: true,
          status: 'done',
          durationMs: 12,
          subCalls: [
            {
              callId: 'tc_p1_run_1:ptc:1',
              toolName: 'read_project_script',
              args: { project: 'demo' },
              result: 'script ok',
              ok: true,
              status: 'done',
              durationMs: 12,
            },
          ],
          step: 1,
        },
        {
          type: 'tool_result',
          callId: 'tc_p1_run_1',
          toolCallId: 'tc_p1_run_1',
          toolName: 'run_code',
          name: 'run_code',
          result: 'done',
          ok: true,
          status: 'done',
          durationMs: 35,
          subCalls: [
            {
              callId: 'tc_p1_run_1:ptc:1',
              toolName: 'read_project_script',
              args: { project: 'demo' },
              result: 'script ok',
              ok: true,
              status: 'done',
              durationMs: 12,
            },
          ],
          step: 1,
        },
        {
          type: 'done',
          output: '已完成检查',
          toolCalls: [],
          steps: 1,
        },
      ]
      const ndjson = frames.map((f) => JSON.stringify(f)).join('\n') + '\n'
      return new Response(ndjson, {
        status: 200,
        headers: { 'content-type': 'application/x-ndjson' },
      })
    }

    const dshRes = await executeDshBot({
      jobId: 'job_p1_tc',
      botId: 'expert-director',
      botConfig: { id: 'expert-director', name: '总导演', modelId: 'default' },
      task: '检查项目',
      dshBaseUrl: 'http://127.0.0.1:19999',
      internalToken: 'tok_p1',
      fetchImpl: mockFetch,
    })
    assert.equal(dshRes.toolCalls.length, 1, 'done.toolCalls=[] 不应覆盖流式收集的 toolCalls')
    assert.equal(dshRes.toolCalls[0].toolName, 'run_code')
    assert.equal(dshRes.toolCalls[0].description, '检查项目脚本')
    assert.equal(dshRes.toolCalls[0].subCalls?.length, 1)

    const homeRes = await sendBotHomeMessage('expert-omni', {
      content: '请帮我检查项目脚本',
      dshBaseUrl: 'http://127.0.0.1:19999',
      internalToken: 'tok_p1',
      fetchImpl: mockFetch,
    })
    const storedCalls = homeRes?.assistantMessage?.metadata?.toolCalls || []
    assert.equal(storedCalls.length, 1, '1v1 私聊落库 assistant.metadata.toolCalls 不应为空')
    assert.equal(storedCalls[0].toolName, 'run_code')
    assert.equal(storedCalls[0].description, '检查项目脚本')
    assert.equal(storedCalls[0].subCalls?.length, 1)
    assert.equal(storedCalls[0].subCalls[0].toolName, 'read_project_script')
    ok('P1 回归：done 帧空 toolCalls 防覆盖与 1v1 私聊 run_code（含 description/subCalls）落库验证通过')
  }

  // 21. 轨道 2 回归：open_decision_gate 与 post_orch_message 注册、Schema 与主应用工具桥转发
  {
    const extraNames = new Set((BRIDGE_EXTRA_BOT_TOOLS || []).map((t) => t.name))
    assert.ok(extraNames.has('open_decision_gate'), 'BRIDGE_EXTRA_BOT_TOOLS 应包含 open_decision_gate')
    assert.ok(extraNames.has('post_orch_message'), 'BRIDGE_EXTRA_BOT_TOOLS 应包含 post_orch_message')

    const forwardedCalls = []
    const mockBridgeServer = http.createServer(async (req, res) => {
      if (req.method === 'POST' && req.url === '/api/studio/tools/execute') {
        const body = await readJsonBody(req)
        forwardedCalls.push(body)
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(
          JSON.stringify({
            ok: true,
            summary: { ok: true, tool: body.name, runId: body.args?.runId || '' },
          }),
        )
        return
      }
      res.writeHead(404, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ ok: false }))
    })
    await new Promise((resolve) => mockBridgeServer.listen(0, '127.0.0.1', resolve))
    const bridgeBaseUrl = `http://127.0.0.1:${mockBridgeServer.address().port}`
    try {
      const registeredTools = new Map()
      const disposeOrchTools = registerOrchestrationTools(
        {
          tools: {
            register(def) {
              registeredTools.set(def.name, def)
              return () => registeredTools.delete(def.name)
            },
          },
          logger: { warn() {} },
        },
        {},
        { baseUrl: bridgeBaseUrl, internalToken: INTERNAL_TOKEN },
      )
      assert.ok(registeredTools.has('open_decision_gate'), 'registerOrchestrationTools 应注册 open_decision_gate')
      assert.ok(registeredTools.has('post_orch_message'), 'registerOrchestrationTools 应注册 post_orch_message')

      const gateToolRes = await registeredTools.get('open_decision_gate').execute(
        {
          runId: 'orun_demo',
          taskId: 'otask_demo',
          title: '确认分镜节奏',
          question: '选快节奏还是慢镜头？',
          options: ['快节奏', '慢镜头'],
          deadlineMs: 60_000,
        },
        { agent: { botId: 'bot-director', session: { id: 'sess-orch-1' } } },
      )
      assert.equal(gateToolRes.failed, false)

      const msgToolRes = await registeredTools.get('post_orch_message').execute(
        {
          runId: 'orun_demo',
          taskId: 'otask_demo',
          type: 'status',
          priority: 'high',
          content: '第一阶段已完成 80%',
        },
        { agent: { botId: 'bot-director', session: { id: 'sess-orch-1' } } },
      )
      assert.equal(msgToolRes.failed, false)

      assert.equal(forwardedCalls.length, 2)
      assert.equal(forwardedCalls[0].name, 'open_decision_gate')
      assert.equal(forwardedCalls[0].args.runId, 'orun_demo')
      assert.equal(forwardedCalls[0].args.senderBotId, 'bot-director')
      assert.equal(forwardedCalls[1].name, 'post_orch_message')
      assert.equal(forwardedCalls[1].args.type, 'status')
      assert.equal(forwardedCalls[1].args.content, '第一阶段已完成 80%')
      assert.equal(forwardedCalls[1].args.senderBotId, 'bot-director')

      disposeOrchTools()
    } finally {
      await new Promise((resolve) => mockBridgeServer.close(resolve))
    }
    ok('轨道 2 回归：open_decision_gate 与 post_orch_message 工具注册、Schema 与工具桥转发通过')
  }

  // 22. 内置专家技能引用防回归：全部内置专家 0 悬空技能死链 + 存量无效技能幂等清理
  {
    const availableSkillSet = new Set(listAvailableSkillIds(process.cwd()))
    const builtins = listBuiltinExperts(process.cwd())
    assert.ok(builtins.length >= 2, '内置专家清单不应为空')
    for (const expert of builtins) {
      const allow = resolveExpertSkillAllowlist(expert.id, process.cwd())
      assert.ok(allow.ids.length > 0, `内置专家「${expert.id}」应至少解析出 1 个可用技能`)
      for (const sid of expert.skillIds) {
        if (sid === '*') continue
        assert.ok(
          availableSkillSet.has(sid),
          `内置专家「${expert.id}」引用了不存在的技能「${sid}」`,
        )
        assert.ok(
          allow.ids.includes(sid),
          `内置专家「${expert.id}」白名单未包含绑定技能「${sid}」`,
        )
      }
    }

    const legacyBotId = 'bot-stale-skill-cleanup'
    createCustomExpert({
      id: legacyBotId,
      name: '存量死链回归测试 Bot',
      soul: '保留原 SOUL',
      skillIds: ['short-drama', 'byted-sol-seedance-prompt', 'addictive-story-hooks'],
      toolIds: ['read_skill'],
    })
    const pass1 = reconcileStoredExpertSkillRefs({ appRoot: process.cwd(), removeAllMissing: true })
    assert.equal(pass1.changed, true, '首次对账应清理已删旧技能引用')
    const after1 = listAllExperts().find((e) => e.id === legacyBotId)
    assert.deepEqual(after1?.skillIds, ['addictive-story-hooks'], '应仅保留真实存在的技能')
    const pass2 = reconcileStoredExpertSkillRefs({ appRoot: process.cwd(), removeAllMissing: true })
    assert.equal(pass2.changed, false, '二次对账必须幂等无变更')
    deleteCustomExpert(legacyBotId)
    ok('内置专家技能引用回归：全部内置专家 0 悬空死链，存量无效技能引用可幂等清理')
  }

  console.log(`=== verify-dsh-bots-plugin.mjs 全部通过（${passed} 项断言）===`)
} finally {
  fs.rmSync(tmpRoot, { recursive: true, force: true })
}
