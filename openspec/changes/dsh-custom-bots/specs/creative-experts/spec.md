# Spec Delta

## MODIFIED Requirements

### Requirement: 专家目录与持久化

系统 SHALL 将创意专家平滑升级为 Bots 目录，兼容存量字段 `id`、`name`、`description`、`soul`、`skillIds`、`toolIds`，并新增可选能力绑定字段 `modelId`（专属模型）、`defaultKbId`（默认知识库）与 `mcpServerIds`（归属自定义 MCP Server）。仓库 `experts/<id>/` 下的内置定义 SHALL 作为内置 Bots 模板库提供；自定义 Bots SHALL 持久化在应用配置存储中并向后兼容存量自定义专家数据。同一 `id` 时自定义 Bot MUST NOT 覆盖内置模板 id。

#### Scenario: 列举 Bots 与模板

- **WHEN** 操作员打开 Bots 管理界面或 `/studio/` 会话头部的 Bot 选择器
- **THEN** 显示内置与自定义合并后的 Bots 列表，且存量自定义专家无需迁移即可直接出现

#### Scenario: 从内置模板库创建自定义 Bot

- **WHEN** 操作员点击「创建 Bot」并从内置 Bots 模板库选择一个模板
- **THEN** 系统以该模板的 `soul`、`skillIds`、`toolIds` 及能力配置预填新 Bot 草稿，保存后生成独立的自定义 Bot 且不影响原内置模板

#### Scenario: 内置 id 不可覆盖

- **WHEN** 尝试写入与内置模板同 `id` 的自定义 Bot 定义
- **THEN** 写入被拒绝，内置模板定义保持不变

### Requirement: 专家模式运行时约束

当创意会话选中某 Bot 时，系统 MUST 按该 Bot 当前最新配置约束运行：工具 MUST 为该 Bot `toolIds` 与创意工具的交集加始终可用工具，技能读取 MUST 仅允许该 Bot `skillIds` 内的 id（含 `*` 通配时放行全部），MCP 工具 MUST 仅允许该 Bot `mcpServerIds` 内的服务。修改 Bot 的技能、工具、MCP 或默认知识库配置后，运行中的创意会话 MUST 无需重启宿主进程即可在下一轮生效。

#### Scenario: 修改 Bot 归属能力免重启生效

- **WHEN** 操作员在运行中修改某自定义 Bot 的 `skillIds` 或 `toolIds` 并保存
- **THEN** 宿主进程不重启，下一轮工具调用与技能读取立即按新白名单执行

#### Scenario: 非白名单技能的子文件被拒绝

- **WHEN** Bot `skillIds` 不含某 id 且模型对该 id 读取子文件
- **THEN** 返回 `ok:false`，不读取该技能任何文件

#### Scenario: 绑定专属模型与默认知识库

- **WHEN** 操作员在会话中选择一个配置了 `modelId` 与 `defaultKbId` 的 Bot
- **THEN** 该会话默认知识库自动同步为 `defaultKbId`（仍允许手动覆盖），且该 Bot 的模型调用经应用代理路由至 `modelId` 并计入账本

### Requirement: 会话绑定专家

系统 SHALL 在会话记录中保存可选的 Bot 标识（兼容旧字段）。打开会话时 MUST 优先恢复该会话绑定的 Bot；在 `/studio/` 会话头部切换 Bot MUST 写回当前会话绑定，且允许在已有会话中切换 Bot。会话列表 SHOULD 显示 Bot 显示名。

#### Scenario: 在 `/studio/` 头部切换 Bot

- **WHEN** 操作员在 `/studio/` 会话头部下拉中切换当前会话的 Bot
- **THEN** 绑定关系立即写回服务端，后续轮次按新 Bot 生效，再次打开该会话时保持上次选择

#### Scenario: 会话列表标注

- **WHEN** 会话列表中某会话绑定了 Bot
- **THEN** 该行显示对应 Bot 的显示名

## ADDED Requirements

### Requirement: `/studio/` 内置 Bots 管理与切换插件

系统 SHALL 通过 `dsh` 客户端插槽在 `/studio/` 会话头部提供 Bot 选择器与快捷管理入口，允许操作员在不离开创意工作室的情况下切换 Bot、从模板库新建 Bot 或编辑自定义 Bot 的归属技能、工具、模型、知识库与 MCP。

#### Scenario: 对话现场创建并选用 Bot

- **WHEN** 操作员在 `/studio/` 头部点击新建 Bot，选择模板并勾选技能与工具后保存
- **THEN** 新 Bot 立即出现在当前会话的 Bot 选择器中且可直接切换使用，无需刷新页面或重启宿主
