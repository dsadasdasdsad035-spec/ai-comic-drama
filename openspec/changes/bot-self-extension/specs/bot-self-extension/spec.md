# Spec Delta

## Purpose

提供受人工审批保护的对话式 Bot 自扩展能力，让自定义 Bot 能在聊天中为自身接入自定义 MCP Server 或创建/绑定 `SKILL.md` 技能包，并免重启在下一轮对话中立即生效。

## ADDED Requirements

### Requirement: 对话中为当前 Bot 接入并绑定自定义 MCP

系统 SHALL 在创意工具桥中提供 `bot_attach_mcp` 工具，允许自定义 Bot 注册或引用自定义 MCP Server 并将其 `serverId` 追加到当前 Bot 的 `mcpServerIds`。新增 MCP Server 时系统 MUST 先做连通性校验，失败时 MUST 拒绝落盘并返回可读中文原因；成功后无需重启宿主，下一轮即可通过 `list_mcp_tools` 与 `call_mcp_tool` 使用。

#### Scenario: 对话中接入新 MCP 并立即生效

- **WHEN** 操作员在聊天中要求自定义 Bot 接入一个新的 HTTP/stdio MCP Server，且操作员批准了确认弹窗
- **THEN** 系统验证连接成功后保存该 MCP 配置、将其加入当前 Bot 的 `mcpServerIds`，下一轮工具调用可立即发现并调用该 MCP 的工具

#### Scenario: MCP 连通性测试失败不落盘

- **WHEN** Bot 尝试接入不可达的 MCP Server
- **THEN** `bot_attach_mcp` 返回失败与可读原因，且不修改现有 MCP 列表与 Bot 配置

### Requirement: 对话中为当前 Bot 创建或绑定技能

系统 SHALL 在创意工具桥中提供 `bot_attach_skill` 工具，允许自定义 Bot 绑定已有技能 id，或提供 `SKILL.md` 正文创建新技能包并自动追加到当前 Bot 的 `skillIds`。落盘后无需重启宿主，下一轮即可通过技能读工具读取。

#### Scenario: 沉淀新技能并绑定到当前 Bot

- **WHEN** 操作员要求 Bot 将讨论出的规则保存为新技能并挂到自己身上，且操作员批准了确认弹窗
- **THEN** 系统写入合法路径下的 `SKILL.md` 并将该技能 id 加入当前 Bot 的 `skillIds`，下一轮可直接读取该技能

### Requirement: 自扩展操作强制人工审批确认

`bot_attach_mcp` 与 `bot_attach_skill` MUST 纳入 `dsh` 工具审批流程，执行前 MUST 向操作员展示目标 MCP 的传输方式与地址/命令，或目标技能 id 与内容摘要。操作员拒绝时工具 MUST NOT 执行，MUST NOT 写入任何文件或修改 Bot 配置。

#### Scenario: 操作员拒绝自扩展请求

- **WHEN** Bot 发起 `bot_attach_mcp` 或 `bot_attach_skill` 调用，操作员在确认弹窗中点击拒绝
- **THEN** 系统不落盘任何 MCP、技能或 Bot 变更，并向模型返回可读的拒绝说明

### Requirement: 内置模板不可被对话直接修改

当当前会话绑定的是内置模板 Bot 时，自扩展工具 MUST NOT 覆盖仓库内置模板定义。系统 SHALL 拒绝直接修改内置模板，或在操作员同意派生（`autoFork: true`）时自动派生为新的自定义 Bot 并将当前会话切换至该新 Bot 后再完成绑定。

#### Scenario: 内置模板触发自动派生保护

- **WHEN** 当前会话使用内置模板 Bot，调用 `bot_attach_skill` 且允许自动派生
- **THEN** 原内置模板保持不变，系统派生新自定义 Bot、将新技能绑定到该自定义 Bot 并切换当前会话绑定
