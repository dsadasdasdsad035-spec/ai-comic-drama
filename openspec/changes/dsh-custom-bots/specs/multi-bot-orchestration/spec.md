# Spec Delta

## Purpose

在创意工作室会话中提供多 Bot 协作能力：支持用户在单会话内通过 `@Bot` 点名切换执行角色，以及支持主 Bot 通过 `delegate_to_bot` 工具调度一个或多个子 Bot 按各自完整配置独立执行任务并回传双视图结果。

## ADDED Requirements

### Requirement: 单会话内 `@Bot` 点名切换

系统 SHALL 支持操作员在创意会话中通过 `@<Bot名>`（或在输入框/头部点选）指定本轮消息的执行 Bot。点名切换后，该轮执行 MUST 使用被点名 Bot 的配置（技能、工具、MCP、默认知识库与模型），同时保留当前会话上下文，且无需重启宿主。

#### Scenario: `@Bot` 切换执行角色

- **WHEN** 操作员在当前会话输入 `@分镜导演 帮我拆解第三集分镜` 并发送
- **THEN** 当前会话切换至「分镜导演」Bot 执行本轮任务，并按「分镜导演」的工具与技能白名单约束运行

### Requirement: 主 Bot 通过 `delegate_to_bot` 调度子 Bot

系统 SHALL 在创意工具桥中提供 `delegate_to_bot` 工具，允许主 Bot 向指定 `botId` 委派子任务（含任务说明与上下文摘要）。服务端 MUST 使用该子 Bot 自身的 `soul`、专属模型（经应用代理与计费账本）、`skillIds`、`toolIds`、`mcpServerIds` 与 `defaultKbId` 独立执行子轮次，并同时返回模型可见摘要与界面可见的子 Bot 执行卡片。

#### Scenario: 主 Bot 委派子 Bot 完成专业子任务

- **WHEN** 主 Bot 调用 `delegate_to_bot` 将任务委派给自定义 Bot B
- **THEN** 服务端按 Bot B 的独立配置运行子轮次，计费走现有账本，最终向主 Bot 返回简洁摘要并在界面渲染 Bot B 的执行详情卡片

#### Scenario: 防止无限递归委派

- **WHEN** 子 Bot 尝试再次递归委派导致超过最大委派深度（默认 2 层）或出现循环委派
- **THEN** 系统拒绝该次委派并返回可读错误说明，防止死循环与失控计费

#### Scenario: 子 Bot 失败不伪造成功

- **WHEN** 被委派的子 Bot 因模型不可用、余额不足或工具异常而失败
- **THEN** `delegate_to_bot` 返回明确的失败状态与可读原因，MUST NOT 返回伪造成功摘要
