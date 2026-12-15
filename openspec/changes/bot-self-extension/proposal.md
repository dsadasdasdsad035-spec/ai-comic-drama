# Proposal

## Why

在 `dsh-custom-bots` 完成自定义 Bots、MCP Client Hub 与免重启权限闸门后，用户仍需手动切到设置页或弹窗去配置 MCP Server 与技能包。为了让用户在对话过程中就能让 Bot「自我扩展」（例如在聊天里直接让 Bot 接入一个 MCP 服务，或把刚讨论出的规范沉淀为 `SKILL.md` 并绑定到自己身上），需要提供受人工审批保护的对话式自扩展元工具。

## What Changes

- **新增对话式绑定 MCP 工具（`bot_attach_mcp`）**：允许自定义 Bot 在聊天中注册新自定义 MCP Server（先做连通性测试）或引用已有 MCP Server，并将其 `serverId` 绑定到当前 Bot 的 `mcpServerIds`，免重启在下一轮立即可用。
- **新增对话式创建/绑定技能工具（`bot_attach_skill`）**：允许自定义 Bot 在聊天中绑定已有技能 id，或写入新的 `SKILL.md` 技能包并自动追加到当前 Bot 的 `skillIds`，免重启在下一轮立即可读。
- **强制人工审批红线（`ask`）**：在 `server/dsh-plugins/creative-tools/index.js` 中把 `bot_attach_mcp` 与 `bot_attach_skill` 纳入审批确认集，执行前必须在 `/studio/` 弹出中文确认框（展示 MCP 的 `command/url` 或技能 id 与摘要），用户拒绝则不落盘。
- **内置模板保护与自动派生**：若当前会话绑定的是内置模板 Bot，禁止直接修改内置模板；工具明确拒绝或按参数自动派生一份自定义 Bot 副本并将当前会话切换至该副本后再绑定。

## Capabilities

### New Capabilities
- `bot-self-extension`: 对话式 Bot 自扩展能力，允许自定义 Bot 在获得操作员明确审批确认后，为自身接入自定义 MCP Server 或创建/绑定 `SKILL.md` 技能包，且免重启即时生效。

### Modified Capabilities
<!-- 无既有 capability 需求变更 -->

## Impact

- **服务端**：`server/bot-self-extend.mjs`（新建核心实现）、`server/studio-tool-bridge.mjs`（注册 `bot_attach_mcp` 与 `bot_attach_skill`）。
- **dsh 插件**：`server/dsh-plugins/creative-tools/index.js`（将两个自扩展工具加入审批确认与卡片标题展示）。
- **验证**：`verify-bot-self-extend.mjs`（覆盖 MCP 绑定、技能创建/绑定、内置模板保护与失败回滚）。
