# Tasks

## 1. Phase 1 — Bots 模型升级、模板库与会话动态绑定

- [x] 1.1 扩展 `src/creative/expertTypes.ts` 与 `server/experts.mjs` 支持 Bot 新字段（`modelId`、`defaultKbId`、`mcpServerIds`、`templateId`、`canDelegateTo`），保持存量自定义专家数据与导入导出 100% 兼容，并通过 `verify-bots-model.mjs` 验证读写与模板派生。
- [x] 1.2 在 `server/app.ts` 新增 Bots 与会话绑定 API（`GET/POST /api/bots/session`、`GET /api/bots/templates`），支持按 `sessionId` 读写当前 `botId` 并自动同步 `defaultKbId` 至会话知识库绑定；通过路由单测验证。
- [x] 1.3 改造 `server/dsh-plugins/creative-expert/index.js` 与 `server/studio-tool-bridge.mjs` 为按 `sessionId -> botId` 动态校验 `toolIds`、`skillIds` 与 `list_installed_skills` 过滤，实现修改 Bot 归属能力免重启 `dsh` 生效，并通过 `verify-bots-dynamic-gate.mjs` 验证。
- [x] 1.4 升级 `src/settings/ExpertSettingsPanel.tsx` 为 Bots 管理与模板库派生 UI（支持「从模板库新建」或「空白新建」，配置专属模型、默认知识库、技能与工具），验证保存后免重启生效且内置模板不可被覆盖。
- [x] 1.5 新增 `server/dsh-plugins/bots-ui/`（仿照 `knowledge-ui` 注册至 `server/dsh-bundle.mjs`），在 `/studio/` 会话头部提供 Bot 下拉切换与快捷新建/编辑抽屉，验证切 Bot 时同步知识库与模型且无需刷新页面。

## 2. Phase 2 — 自定义 MCP Client Hub 与 Bot 绑定

- [x] 2.1 新建 `server/mcp-hub.mjs` 实现自定义 MCP Server 配置持久化、连接池管理（支持 `stdio` / `sse` / `streamable-http`）、超时与进程清理及连通性测试 API（`/api/mcp/servers`），并通过 `verify-mcp-hub.mjs` 验证 mock MCP 服务连接与异常隔离。
- [x] 2.2 在 `server/studio-tool-bridge.mjs` 注册 `list_mcp_tools` 与 `call_mcp_tool` 通用桥接工具，按当前会话 Bot 的 `mcpServerIds` 白名单过滤与执行，验证未授权 MCP 调用被拒绝且新增 MCP 无需重启 `dsh`。
- [x] 2.3 在 Bots 配置界面（设置页与 `/studio/` `bots-ui` 抽屉）增加自定义 MCP Server 管理与 Bot `mcpServerIds` 勾选能力，验证勾选后会话内可立即发现并调用对应 MCP 工具。

## 3. Phase 3 — 多 Bot 协作（`@Bot` 切换与 `delegate_to_bot` 编排）

- [x] 3.1 在 `server/dsh-plugins/bots-ui/` 实现会话内 `@Bot` 点名切换（识别 `@<Bot名>` 或快捷点选），发送前切换当前轮次 `activeBotId` 并保留会话上下文，验证不同 Bot 在同一会话内按各自白名单执行。
- [x] 3.2 新建 `server/bot-orchestrator.mjs` 并在 `server/studio-tool-bridge.mjs` 注册 `delegate_to_bot` 平台工具：按目标子 Bot 的 `soul`、`modelId`（经主应用代理与账本）、`skillIds`、`toolIds`、`mcpServerIds`、`defaultKbId` 独立执行子轮次，强制最大委派深度（默认 2）与循环检测，返回模型摘要与界面执行卡片；通过 `verify-bot-orchestrator.mjs` 验证正常委派、防递归与失败不伪造成功。
- [x] 3.3 在 `src/agent/stageToolUis.tsx` / `creative-tools` 补充 `delegate_to_bot` 的界面卡片展示（显示子 Bot 名称、模型、状态与结果摘要），验证多 Bot 委派过程在界面清晰可见。

## 4. 构建与端到端回归验证

- [x] 4.1 执行 `npm run build:server` 重建 `server-build/app.mjs`，运行全部新增与既有 `verify-*.mjs` 回归脚本并确认全部通过。
