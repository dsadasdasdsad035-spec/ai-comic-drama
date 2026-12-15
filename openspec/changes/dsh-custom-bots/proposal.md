# Proposal

## Why

当前创意工作室（`/studio/`）基于 DeepSeek Harness (`dsh`) 的「创意专家」仅支持静态 `--patch` 编译：修改配置需要重启宿主进程，管理入口割裂在主应用设置页，且专家能力局限于 `soul`、技能与内置工具，无法绑定专属模型、默认知识库或自定义 MCP，也不支持多 Bot 协作。通过路线 A（增强外围控制面与 `dsh` 插件，不改动 `deepseek-harness` 核心源码），将现有「创意专家」平滑升级为自定义 Bots 模式，可在保持存量数据完全兼容的前提下，实现模板库派生、全能力绑定、免重启生效与多 Bot 协同。

## What Changes

- **平滑升级「创意专家」为 Bots**：沿用并扩展现有 `experts` 数据结构与存储，不维护两套并行概念；现有内置专家转为内置 Bots 模板库，用户创建新 Bot 时可从模板库一键派生或从空白新建，存量自定义专家自动兼容为自定义 Bots。
- **扩展 Bot 归属能力**：每个 Bot 除 `soul`、`skillIds`、`toolIds` 外，新增可选绑定 `modelId`（专属模型）、`defaultKbId`（默认知识库）与 `mcpServerIds`（归属自定义 MCP Server）。
- **`/studio/` 内置 `bots-ui` 插件与免重启生效**：新增 `server/dsh-plugins/bots-ui/`（复用 `knowledge-ui` 的 `dsh.client` 插槽机制），在会话头部提供 Bot 切换、新建与编辑入口；改造 `creative-expert` 插件与工具桥为按 `sessionId -> botId` 动态鉴权与过滤，修改 Bot 归属技能、工具、MCP 与知识库无需重启 `dsh`。
- **主应用 MCP Client Hub**：在主应用服务端新增自定义 MCP Server 管理（stdio / HTTP / SSE）与客户端连接池，将 MCP 工具统一桥接进 `studio-tool-bridge.mjs`，并按当前 Bot 的 `mcpServerIds` 白名单放行。
- **多 Bot 协作模式**：支持同一会话内通过 `@Bot` 切换当前轮次的执行 Bot（共享会话上下文），并新增平台工具 `delegate_to_bot`，允许主 Bot 调度一个或多个子 Bot 按各自完整配置（专属模型、soul、技能、工具、MCP、知识库）独立执行并返回模型摘要与界面卡片。

## Capabilities

### New Capabilities
- `studio-mcp-hub`: 主应用托管的自定义 MCP Server 配置管理、客户端连接与工具桥接中心，支持按 Bot 白名单动态暴露与调用 MCP 工具。
- `multi-bot-orchestration`: 创意会话内的多 Bot 协作能力，包括同会话 `@Bot` 角色切换与主 Bot 通过 `delegate_to_bot` 委派子 Bot 执行并回传双视图结果。

### Modified Capabilities
- `creative-experts`: 将「创意专家」平滑升级为 Bots 模型与模板库派生流程，新增专属模型、默认知识库、自定义 MCP 绑定，并将权限闸门与会话切换升级为免重启的动态模式。

## Impact

- **服务端**：`server/experts.mjs`、`server/dsh-experts.mjs`、`server/studio-tool-bridge.mjs`、`server/dsh-bundle.mjs`、`server/app.ts`（新增 Bots / MCP / session-bot API 与 `delegate_to_bot` 执行器）。
- **dsh 插件**：`server/dsh-plugins/creative-expert/`（动态按 `sessionId` 鉴权）、新增 `server/dsh-plugins/bots-ui/`（`/studio/` 会话头部 Bot 切换与管理）。
- **前端**：`src/settings/ExpertSettingsPanel.tsx` 与 `src/creative/expert*.ts`（升级为 Bots 模板库 + 全能力配置，同时在 `/studio/` 内复用）。
- **兼容性**：存量自定义专家 JSON、导入导出包与 `experts/<id>/` 内置目录保持向后兼容；所有子 Bot 与专属模型调用继续强制经主应用代理与计费账本。
