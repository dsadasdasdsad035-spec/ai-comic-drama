# Bots 群聊与编排接入 deepseek-harness（dsh）插件化改造方案

- **文档版本**：v1.0
- **编写角色**：架构师（a 架构师）
- **关联追踪项**：Item 306（架构重构：Bots 群聊与编排全面接入 deepseek-harness (dsh) 插件体系）
- **目标**：彻底消除 `server/` 旁路裸调 `/v1/chat/completions` 的反模式，将 Bots 群聊、多 Bot 编排与子 Bot 执行全面收口至 **`deepseek-harness`（`dsh` / Cordis）插件体系**，同时保持前端 `/api/bots/*` 与 SSE 契约零破坏。

---

## 1. 现状诊断与架构边界

### 1.1 当前架构问题
此前实现的 `server/bot-agent-loop.mjs` 与 `server/bot-group-chat.mjs` 运行在主应用进程（`server/app.ts`）中，通过 `fetch(${base}/v1/chat/completions)` 旁路直连网关，完全绕过了项目已引入的 `@deepseek-ai/dsh` 宿主框架，导致：
1. **重复造轮子**：`dsh` 原生已内置 `dsh-agent-loop`、`dsh-session`、`dsh-subagent`、`dsh-tools`、`dsh-compaction`、`dsh-mcp-manager`、`dsh-user-questions` 等完整能力，旁路实现无法复用；
2. **工具与权限割裂**：子 Bot 无法直接复用 `dsh` 宿主内的工具生态（`creative-tools`、`bash`、`fs`、`creative-expert` 闸门、审批流）；
3. **会话与观测断层**：群聊中子 Bot 的执行轨迹无法沉淀为 `dsh` 标准会话（JSONL / Trajectory）。

### 1.2 `dsh`（Cordis）插件机制与通信边界
经调研 `dsh/profiles/web` 与 `server/dsh-bundle.mjs`，`dsh` 宿主的核心扩展机制如下：
- **Bundle 注入机制**：`dsh/profiles/web/package.json` 的 `dsh.profile.bundles` 声明全量插件包列表；每个本地插件包通过 `dsh.bundle.patch` 指向自身的 `cordis.patch.yml`（使用 `- insert:` 将插件节点挂入 Cordis 插件树）。`server/dsh-bundle.mjs` 负责幂等同步插件包到 `<profile>/node_modules/` 并登记依赖。
- **Service 依赖注入**：插件导出 `export const name`、`export const inject = [...]` 与 `export function apply(ctx, config)`，通过 Cordis `ctx` 注入宿主服务（如 `ctx.webServer`、`ctx.tools`、`ctx.session`、`ctx.agent` / `ctx.subagent`、`ctx.logger` 等）。
- **双进程职责边界**：
  - **`dsh` 宿主进程（插件层）**：负责模型循环（`dsh-agent-loop`）、会话管理（`dsh-session`）、子 Agent 调度、工具执行与权限闸门（`dsh-tools` / `creative-expert`）、以及 `bots-runtime` 内部控制面。
  - **主应用进程（`server/app.ts`）**：负责面向前端的统一门面 `/api/bots/*`、SSE 推送（`bot-event-bus.mjs`）、持久化状态库（`bot-db.mjs`，`node:sqlite`）、项目资产/账本读写，并将所有**模型推理与 Bot 执行请求**转发给 `dsh` 插件执行。

---

## 2. 插件化总体架构与执行链路收口

```mermaid
flowchart LR
    subgraph FE["前端 (React / Vite)"]
        UI["BotGroupChat / TaskCenter / NeedsYou"]
    end

    subgraph App["主应用进程 (server/app.ts)"]
        API["/api/bots/* 门面 & SSE 流"]
        DB[("bot-db.mjs (node:sqlite)<br/>Items / Jobs / Delegations / Events")]
        Proxy["dsh-bots-client.mjs<br/>(内部 RPC/HTTP 客户端)"]
    end

    subgraph DSH["deepseek-harness 宿主进程 (dsh/profiles/web)"]
        subgraph Plugin["新增本地 Bundle: dsh-plugin-bots-runtime"]
            WebRoute["ctx.webServer 内部路由<br/>/internal/dsh-bots/*"]
            Runner["DshBotRunner<br/>封装 dsh-session / dsh-agent-loop"]
            GroupOrch["群聊 @Bot 路由 & DAG 编排器"]
            BotTools["注册编排工具至 ctx.tools<br/>(delegate_to_bot / ask_owner / run_bot_dag)"]
        end
        Core["dsh 原生服务<br/>dsh-agent-loop / dsh-session / dsh-tools / dsh-mcp-manager"]
        Existing["已有插件<br/>creative-tools / creative-expert / bots-ui"]
    end

    UI <-->|"REST + SSE (契约不变)"| API
    API <--> DB
    API -->|"x-studio-internal 鉴权"| Proxy
    Proxy <-->|"HTTP / NDJSON Stream"| WebRoute
    WebRoute --> GroupOrch --> Runner
    Runner <--> Core
    BotTools --> Core
    Core <--> Existing
```

### 核心链路收口原则
1. **彻底移除 `server/` 旁路推理**：`server/bot-agent-loop.mjs` 不再直接请求 `/v1/chat/completions`，改为调用 `dsh-bots-client.mjs` 向 `dsh` 宿主的 `/internal/dsh-bots/execute` 发起执行请求。
2. **真实经由 `dsh` 运行**：`dsh-plugin-bots-runtime` 在收到执行请求后，在 `dsh` 宿主内创建/复用对应 `botId` 的 `dsh` 会话与 `agent` 上下文（注入该 Bot 的 `soul`、分层 `MEMORY.md`、模型配置及 `creative-expert` 权限闸门），由 `dsh` 原生 `agent-loop` 驱动多轮 Tool-Calling 并以 NDJSON 流式回传 `delta` / `tool_call` / `needs_input` / `done` 事件。
3. **统一鉴权与降级保护**：`App <-> dsh` 内部通信复用现有 `x-studio-internal` 密钥头；若 `dsh` 宿主尚未就绪，返回明确的 `503 DSH_NOT_READY` 错误（不再静默回退到旁路裸调）。

---

## 3. 插件化目录结构与模块拆分

### 3.1 新增本地 Bundle：`server/dsh-plugins/bots-runtime/`

```text
server/dsh-plugins/bots-runtime/
├── package.json            # 声明 name: "dsh-plugin-bots-runtime", dsh.bundle.patch: "./cordis.patch.yml"
├── cordis.patch.yml        # - insert: [{ id: bots-runtime, name: dsh-plugin-bots-runtime }]
├── index.js                # Cordis 插件入口：inject = ['webServer', 'tools'] (+ 可选 session/agent 服务)
├── dsh-runner.mjs          # 封装 dsh 原生会话/AgentLoop 执行、流式事件回调与 AbortSignal 取消
├── internal-routes.mjs     # 挂载 /internal/dsh-bots/* 内部 HTTP + NDJSON 流式接口
└── tool-registrations.mjs  # 向 ctx.tools 注册 delegate_to_bot / run_bot_dag / ask_owner 等编排工具
```

### 3.2 `server/dsh-bundle.mjs` 注册接入
- 在 `server/dsh-bundle.mjs` 中新增常量 `BOTS_RUNTIME_BUNDLE = 'dsh-plugin-bots-runtime'`；
- 在 `ensureCreativeBundle`（或统一 bundle 同步流程）中将其幂等复制至 `<profile>/node_modules/dsh-plugin-bots-runtime/`，并写入 `dsh/profiles/web/package.json` 的 `dependencies` 与 `dsh.profile.bundles`；
- 与现有插件的分工：
  - `dsh-plugin-bots-runtime`（新增）：Bots 群聊、编排、子 Bot 真执行引擎（Node 宿主侧）；
  - `dsh-plugin-bots-ui`（保留）：`dsh` 原生会话头部的 Bot 切换 UI（浏览器侧）；
  - `dsh-plugin-creative-tools`（保留）：主应用漫剧/平台工具桥；
  - `dsh-plugin-creative-expert`（保留）：Bot 工具与技能白名单闸门。

### 3.3 内部控制面协议（`/internal/dsh-bots/*`）

| 接口 | 方法 | 请求 / 响应说明 |
| :--- | :--- | :--- |
| `/internal/dsh-bots/health` | `GET` | 返回插件就绪状态、已加载的 `dsh` 原生服务列表（`tools`/`session`/`agent`） |
| `/internal/dsh-bots/execute` | `POST` | 请求体：`{ jobId, botId, botConfig, task, context, messages, sessionId, maxSteps }`；响应：`application/x-ndjson` 流，逐行输出 `{ type: 'delta' \| 'tool_call' \| 'tool_result' \| 'needs_input' \| 'done' \| 'error', ... }` |
| `/internal/dsh-bots/cancel` | `POST` | 请求体：`{ jobId }`；中止宿主内对应 `AbortController` 与活跃子会话 |

---

## 4. 现有模块改造与零破坏契约

1. **前端与 REST/SSE 契约零破坏**：
   - `/api/bots/groups/*`、`/api/bots/items/*`、`/api/bots/jobs/*`、`/api/bots/delegations/*`、`/api/bots/triggers/*`、`/api/bots/memory/*`、`/api/bots/events/stream` 全部保持原有 URL、入参与出参格式不变。
2. **持久化与事件流保留在主应用**：
   - `bot-db.mjs`（`node:sqlite`）、`bot-items.mjs`、`bot-event-bus.mjs`、`bot-memory.mjs`、`bot-scheduler.mjs` 继续作为单一事实源运行在主应用进程；
   - `dsh-bots-client.mjs` 消费 `/internal/dsh-bots/execute` 返回的 NDJSON 流，实时写入 `bot-event-bus.mjs`（驱动前端 SSE）并在 `needs_input` / `done` / `error` 时更新 `bot-db.mjs`。
3. **测试兼容**：
   - `bot-orchestrator.mjs` 与 `bot-group-chat.mjs` 仍支持单元测试注入 `runTurn` mock，确保 `verify-orca-parity.mjs`、`verify-bot-p0-core.mjs`、`verify-bot-p1-core.mjs` 持续绿灯。

---

## 5. 并行实施拆单与验收标准

本次改造可拆分为两条**零文件冲突**的后端并行轨道：

### 轨道 A（建议分配给：a 后端工程师）—— `dsh` 插件本体与 Bundle 注入
- **负责目录/文件**：
  - 新增 `server/dsh-plugins/bots-runtime/`（`package.json`、`cordis.patch.yml`、`index.js`、`dsh-runner.mjs`、`internal-routes.mjs`、`tool-registrations.mjs`）
  - 修改 `server/dsh-bundle.mjs`（登记并同步 `dsh-plugin-bots-runtime` 至 `dsh/profiles/web`）
- **核心任务**：
  1. 在 `dsh` 宿主内通过 Cordis `apply(ctx)` 挂载 `/internal/dsh-bots/health`、`execute`、`cancel`；
  2. 在 `dsh-runner.mjs` 中真实对接 `dsh` 原生 `agent` / `session` / `tools` 管线，支持 NDJSON 流式输出、`ask_owner` 挂起与 `AbortSignal` 取消；
  3. 确保 `dsh` 启动日志显示 `bots-runtime` 插件加载成功，无 `waiting for service` 挂起。

### 轨道 B（建议分配给：a 后端开发工程师 2）—— 主应用接入层与旁路清理
- **负责目录/文件**：
  - 新增 `server/dsh-bots-client.mjs`（封装带 `x-studio-internal` 鉴权的 NDJSON 流式客户端）
  - 修改 `server/bot-agent-loop.mjs`、`server/bot-orchestrator.mjs`、`server/bot-group-chat.mjs`、`server/index.mjs`（透传 `dsh` 内部地址）
  - 新增端到端验收脚本 `verify-dsh-bots-plugin.mjs`
- **核心任务**：
  1. 将 `bot-agent-loop.mjs` 默认执行链路切换为调用 `dsh-bots-client.mjs -> /internal/dsh-bots/execute`，移除旁路直连 `/v1/chat/completions` 的逻辑；
  2. 将 NDJSON 流式帧映射为 `bot-event-bus.mjs` 事件与 `bot-db.mjs` 状态更新（含 `needs_input` 断点恢复）；
  3. 编写 `verify-dsh-bots-plugin.mjs`，验证真实经由 `dsh` 插件完成群聊 `@Bot` 回复、工具调用、中断取消与 `needs_input` 续跑。

### 联合验收标准
- [ ] `dsh/profiles/web/package.json` 的 `dsh.profile.bundles` 包含 `dsh-plugin-bots-runtime`，且 `dsh` 启动后 `GET /internal/dsh-bots/health` 返回 `200 OK`。
- [ ] 在桌面端 Bots 群聊中 `@全能专家` 或其他 Bot，服务端日志与 `dsh` 宿主日志均可确认请求**真实经由 `dsh-plugin-bots-runtime` 执行**，不再存在 `server/` 旁路裸调 `/v1/chat/completions`。
- [ ] `npx tsc --noEmit`、`npm run build:server`、`verify-dsh-bots-plugin.mjs` 及既有 `verify-bot-p0-core.mjs` / `verify-bot-p1-core.mjs` 全部通过。
