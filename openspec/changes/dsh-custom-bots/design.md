# Design

## Context

当前创意工作室将 `deepseek-harness (dsh)` 作为子进程托管并通过 `/studio/` 反代接入（见 `creative-dsh-host`）。现有 `creative-experts` 体系把每个专家静态编译成 `creative-experts.patch.yml` 中的 `@deepseek-ai/dsh-agent-preset`，导致修改配置必须重启宿主、无法在 `/studio/` 对话现场管理、能力仅限 `soul / skillIds / toolIds`，且不支持多 Bot 协作。动机与范围见 `proposal.md`。

## Goals / Non-Goals

**Goals:**
- **路线 A（零/极小侵入 `deepseek-harness` 源码）**：全部核心能力落在主应用 `server/`、前端设置/抽屉与 `server/dsh-plugins/` 插件层。
- **平滑兼容存量专家**：复用 `experts/<id>/` 作为内置 Bots 模板库，兼容现有自定义专家存储与导入导出格式。
- **免重启即时生效**：增删改 Bot、切换归属技能/工具/MCP/知识库无需重启 `dsh`。
- **全能力与多 Bot 闭环**：支持 Bot 级 `modelId`、`defaultKbId`、`mcpServerIds`，以及同会话 `@Bot` 切换和 `delegate_to_bot` 子 Bot 编排。

**Non-Goals:**
- 不替换 `deepseek-harness` 宿主框架（不引入 `stablyai/orca` 等外部 ADE/PTY 编排器）。
- 不修改 `deepseek-harness` 核心源码来重写其 Cordis preset 引擎。
- 不绕过主应用 LLM 代理与计费账本。

## Decisions

### 1. 数据模型：复用 `CreativeExpert` 扩展为 `CreativeBot`
- **决策**：在 `server/experts.mjs` 与 `src/creative/expertTypes.ts` 中直接扩展字段，新增可选属性：`modelId?: string`、`defaultKbId?: string`、`mcpServerIds?: string[]`、`templateId?: string`、`canDelegateTo?: string[]`。
- **理由**：与存量自定义专家 JSON 及 zip 导入导出包 100% 向后兼容；内置 `experts/<id>/` 自动作为「内置 Bots 模板库」供创建新 Bot 时派生。
- **替代方案**：新建独立 `bots` 表与 API —— 否决，会产生两套平行概念与迁移负担。

### 2. 免重启机制：按 `sessionId -> botId` 动态鉴权与过滤
- **决策**：
  - 服务端维护 `sessionId -> botId` 持久化映射（API：`GET/POST /api/bots/session`）。
  - `server/dsh-plugins/creative-expert/index.js` 在 `tools/pre-execute` 中按当前 `sessionId` 实时查询（带短 TTL 缓存 + 变更失效）对应 Bot 的 `toolIds`、`skillIds`、`mcpServerIds`，不再仅依赖启动期静态注入的 config。
  - `studio-tool-bridge.mjs` 的 `list_installed_skills` 与工具执行入口同步按 `sessionId -> botId` 过滤技能与工具。
  - 保留 `creative-experts.patch.yml` 的基础兼容（或仅用于初始默认 preset），但常规增删改 Bot 的技能/工具/MCP/知识库不再触发宿主重启。
- **替代方案**：修改 `dsh` 核心增加动态 preset CRUD API —— 否决，违反路线 A 且增加上游同步冲突。

### 3. `/studio/` 内置 `bots-ui` 插件（复用 `knowledge-ui` 插槽）
- **决策**：新增 `server/dsh-plugins/bots-ui/`（注册在 `dsh-bundle.mjs`），仿照 `dsh-plugin-knowledge-ui` 使用 `dsh.client` 在 `conversation.session.header.actions` 插槽渲染：
  - Bot 切换下拉（选择后写 `/api/bots/session`，并自动把 `bot.defaultKbId` 同步到 `/api/knowledge/session-kb`）。
  - 「新建 / 管理 Bot」按钮：打开抽屉/弹窗，支持从「内置模板库」一键派生或空白新建，勾选归属技能、内置工具、自定义 MCP、专属模型与默认知识库。
  - 输入区/头部支持 `@Bot` 快速点名切换当前轮次 Bot。

### 4. 主应用 MCP Client Hub（`server/mcp-hub.mjs`）
- **决策**：在主应用服务端实现轻量 MCP Client Hub，支持 `stdio`、`sse`、`streamable-http` 三种传输，配置持久化在应用 settings 中（`/api/mcp/servers` CRUD + 测试连接）。
- **工具桥接与免重启**：为避免每次新增 MCP Server 都重启 `dsh` 重新拉取 `/api/studio/tools`，在 `studio-tool-bridge.mjs` 中提供两个通用桥接工具：`list_mcp_tools`（按当前 Bot 的 `mcpServerIds` 返回可用 MCP 工具及 schema）与 `call_mcp_tool`（校验当前 Bot 拥有该 `serverId` 权限后转发调用并返回双视图结果）。
- **理由**：彻底免除新增/修改 MCP 时的 `dsh` 重启，同时保证权限隔离与超时/崩溃隔离。

### 5. 多 Bot 编排：`@Bot` 切换 + `delegate_to_bot` 独立子循环
- **决策**：
  - **`@Bot` 切换**：前端/插件识别 `@<Bot名>` 或下拉点选，在发送前更新 `sessionId -> activeBotId` 并同步专属模型/默认知识库；共享同一份会话上下文。
  - **`delegate_to_bot` 工具**：在 `studio-tool-bridge.mjs` 注册平台工具 `delegate_to_bot({ botId, task, context })`。主应用服务端收到调用后，直接调用主应用自身 LLM 代理循环（走现有计费账本），注入子 Bot 的 `soul`、`modelId`、受限工具集（含其 `skillIds` 与 `mcpServerIds`）和 `defaultKbId`，限制最大委派深度（默认 2 层）与循环检测，结束后返回模型可见摘要 + 界面可见的子 Bot 执行详情卡片。
- **理由**：探针确认 `dsh` 的 `llm-pi-ai` 请求默认不带 `sessionId`，因此由主应用服务端执行 `delegate_to_bot` 子循环既能 100% 精准切换子 Bot 的 `soul` 与 `modelId`，又天然支持并发委派、费用确认与错误隔离。

## Risks / Trade-offs

- **[Risk] 单 Bot 会话在 `dsh` 内中途切换后，dsh 自身持有的旧 system prompt 未即时刷新** → Mitigation：Phase 1 中 `bots-ui` 切换 Bot 时优先更新 `sessionId -> botId`（工具/技能/MCP/知识库立即生效），对新会话直接应用对应 `soul`；对于已有会话的 `@Bot` 跨角色执行，如目标 Bot 与当前会话 `soul` 不同，可经由 `delegate_to_bot` 或专用 Bot 执行通道保证 `soul` 与 `modelId` 严格隔离。
- **[Risk] 用户配置的 `stdio` MCP Server 进程泄漏或挂死** → Mitigation：MCP Hub 统一管理子进程生命周期（空闲回收、单次调用超时、主进程退出时清理），单服务异常仅返回工具错误，不影响主应用与宿主。
- **[Risk] 子 Bot 递归委派导致费用失控** → Mitigation：强制最大委派深度（默认 2）+ 调用链去重检测；生成类高费用工具仍走既有确认与账本预扣逻辑。

## Migration Plan

1. **零停机兼容**：存量自定义专家数据无破坏性变更，缺省新字段（`modelId`、`defaultKbId`、`mcpServerIds`）按「继承默认 / 空列表」处理。
2. **分期交付**：
   - Phase 1：Bots 模型升级 + 模板库 + 专属模型/知识库 + 动态闸门 + `bots-ui` 插件；
   - Phase 2：MCP Client Hub + 设置页与 Bot 绑定；
   - Phase 3：`@Bot` 切换 + `delegate_to_bot` 多 Bot 编排引擎。
3. **构建提醒**：改动 `server/` 后必须执行 `npm run build:server` 重建 `server-build/app.mjs`。
