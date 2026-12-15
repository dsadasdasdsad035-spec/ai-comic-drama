# Design

## Context

`dsh-custom-bots` 已建立 `server/experts.mjs`（Bot 定义持久化）、`server/bot-sessions.mjs`（`sessionId -> botId` 动态绑定）与 `server/mcp-hub.mjs`（自定义 MCP Client Hub）。本变更在其上增加两个受人工审批保护的元工具，实现对话式自扩展。动机见 `proposal.md`。

## Goals / Non-Goals

**Goals:**
- 允许自定义 Bot 通过 `bot_attach_mcp` 与 `bot_attach_skill` 在聊天中扩展自身 MCP 与技能，免重启即时生效。
- 强制经 `dsh` 审批弹窗（`ask`）确认，防止未经授权的本地命令执行或配置污染。
- 严格保护内置模板，支持 `autoFork` 自动派生自定义 Bot。

**Non-Goals:**
- 本期不支持 Bot 自动修改自己的 `soul` 或放开任意高危内置工具（`toolIds`），保持最小权限面。

## Decisions

1. **核心模块 `server/bot-self-extend.mjs`**：
   - `attachMcpToBot({ sessionId, botId, server, serverId, autoFork = true })`：若传入新 `server` 配置，先调 `testMcpServer(server)` 验通，再 `upsertMcpServer(server)`，最后将 `serverId` 去重追加到目标自定义 Bot 的 `mcpServerIds` 并调用 `mergeCustomExperts([updated])`。
   - `attachSkillToBot({ sessionId, botId, skillId, content, autoFork = true, skillsRoot })`：校验 `skillId` 合法（防路径穿越），若提供 `content` 则写入 `<skillsRoot>/<skillId>/SKILL.md`，再将 `skillId` 追加到目标自定义 Bot 的 `skillIds`。
   - 内置模板保护：若目标 Bot `source === 'builtin'`，`autoFork` 为 true 时调用 `deriveBotFromTemplate(bot.id)` 生成自定义副本并调用 `setSessionBotId(sessionId, forked.id)`；否则返回可读错误拒绝修改。
2. **审批确认接线**：
   - 在 `server/dsh-plugins/creative-tools/index.js` 中把 `bot_attach_mcp` 与 `bot_attach_skill` 加入需审批工具集合，确保 `dsh` 在执行前向用户弹出确认卡片，并在 `callView()` 中展示清晰的中文操作摘要。

## Risks / Trade-offs

- **[Risk] 恶意或错误 `stdio` MCP 命令带来本机安全风险** → Mitigation：强制走 `dsh` 人工审批弹窗展示完整 `command/args/url`，用户拒绝即终止。
- **[Risk] 技能 id 路径穿越覆盖非技能文件** → Mitigation：严格正则校验 `skillId`（`/^[a-z0-9][a-z0-9-_]{0,63}$/`）并验证解析路径位于技能根目录内。
