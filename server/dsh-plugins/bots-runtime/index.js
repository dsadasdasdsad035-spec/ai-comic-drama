/**
 * dsh-plugin-bots-runtime：Cordis 插件入口。
 *
 * 职责：
 * 1. 通过 ctx.webServer 挂载内部控制面 /internal/dsh-bots/{health,execute,cancel}；
 * 2. 通过 DshBotRunner 对接 dsh 原生 ctx.agents / dsh-agent-loop / dsh-session / dsh-tools 管线；
 * 3. 向 ctx.tools 注册 ask_owner / delegate_to_bot / run_bot_dag 等编排工具。
 */
import { DshBotRunner } from './dsh-runner.mjs'
import { registerInternalBotRoutes } from './internal-routes.mjs'
import { registerOrchestrationTools } from './tool-registrations.mjs'

export const name = 'bots-runtime'

/**
 * webServer 为必选服务（dsh-web-app 宿主提供）；
 * tools / agents / sessions / agentLoop / systemPrompt 声明为可选，避免因不同 profile 裁剪导致 waiting for service 挂起。
 */
export const inject = {
  webServer: { required: true },
  tools: { required: false },
  agents: { required: false },
  sessions: { required: false },
  agentLoop: { required: false },
  systemPrompt: { required: false },
}

/**
 * Cordis 插件生命周期入口。
 * @param {any} ctx
 * @param {Record<string, any>} [config]
 */
export function apply(ctx, config = {}) {
  const baseUrl = String(config?.baseUrl || process.env.SB_STUDIO_BASE_URL || '').replace(/\/+$/, '')
  const internalToken = String(config?.internalToken || process.env.SB_STUDIO_INTERNAL_TOKEN || '')

  const runner = new DshBotRunner(ctx, { ...config, baseUrl, internalToken })
  const disposeRoutes = registerInternalBotRoutes(ctx, runner, { internalToken })
  const disposeTools = registerOrchestrationTools(ctx, runner, { baseUrl, internalToken })

  const health = runner.getHealth()
  ctx?.logger?.info?.(
    `[bots-runtime] 插件已就绪（services: ${health.loadedServices.join(', ') || 'none'}）`,
  )

  ctx.on('dispose', () => {
    try {
      disposeRoutes()
    } catch {
      /* ignore */
    }
    try {
      disposeTools()
    } catch {
      /* ignore */
    }
    void runner.dispose()
  })
}
