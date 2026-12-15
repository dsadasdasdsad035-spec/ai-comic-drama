# Spec Delta

## Purpose

在主应用服务端托管自定义 MCP Server（stdio / HTTP / SSE），通过统一客户端连接池发现与调用 MCP 工具，并将其桥接至创意工作室工具层，按 Bot 的 `mcpServerIds` 白名单动态暴露与隔离。

## ADDED Requirements

### Requirement: 自定义 MCP Server 配置管理

系统 SHALL 允许操作员在设置与 Bots 管理流程中新增、编辑、启停与删除自定义 MCP Server 配置，支持 `stdio`、`sse` 与 `streamable-http` 传输方式，并支持连通性测试与工具列表预览。

#### Scenario: 添加并测试 MCP Server

- **WHEN** 操作员填写一个 MCP Server 配置并触发连接测试
- **THEN** 系统连接该服务并返回其可用工具清单或可读的中文失败原因

### Requirement: MCP 工具桥接与 Bot 白名单隔离

系统 SHALL 将已启用 MCP Server 的工具通过统一命名空间（如 `mcp:<serverId>:<toolName>`）桥接至创意工具层，并在执行前按当前会话 Bot 的 `mcpServerIds` 白名单校验。新增或启停 MCP Server 后，运行中的创意会话 MUST 无需重启宿主即可使用或撤销对应工具。

#### Scenario: Bot 仅可调用归属 MCP 的工具

- **WHEN** Bot A 绑定了 `mcpServerIds: ["s1"]` 而未绑定 `"s2"`，模型尝试调用 `"s2"` 的工具
- **THEN** 工具桥拒绝执行并返回可读提示，指出当前 Bot 未授权访问该 MCP 服务

#### Scenario: MCP 服务不可用时失败隔离

- **WHEN** 某已绑定的 MCP Server 进程退出或连接超时
- **THEN** 该工具调用返回可读失败原因与可重试提示，MUST NOT 导致主应用或创意宿主崩溃，也不影响其他工具调用
