# Tasks

## 1. 自扩展核心模块与工具桥注册

- [x] 1.1 新建 `server/bot-self-extend.mjs`，实现 `attachMcpToBot`（含 `testMcpServer` 预校验、写入 MCP Hub、追加 `mcpServerIds`）与 `attachSkillToBot`（含安全 `skillId` 校验、写入 `SKILL.md`、追加 `skillIds`）及内置模板 `autoFork` 保护，并通过 `verify-bot-self-extend.mjs` 验证全部正常与失败路径。
- [x] 1.2 在 `server/studio-tool-bridge.mjs` 注册 `bot_attach_mcp` 与 `bot_attach_skill` 工具声明与执行入口，按当前 `sessionId -> botId` 自动定位目标 Bot 并免重启即时生效。

## 2. dsh 审批确认与卡片展示

- [x] 2.1 在 `server/dsh-plugins/creative-tools/index.js` 将 `bot_attach_mcp` 与 `bot_attach_skill` 纳入审批确认集（`ask`）并补充 `callView()` 中文标题摘要，验证用户拒绝时不触发服务端落盘。

## 3. 构建与回归验证

- [x] 3.1 运行 `node verify-bot-self-extend.mjs` 及全部既有 `verify-bot*.mjs` / `verify-mcp-hub.mjs` 回归脚本，并在依赖就绪后执行 `npm run build:server` 重建服务端产物。
