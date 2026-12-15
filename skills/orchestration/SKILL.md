---
name: orchestration
description: >-
  多 Bot 协作与任务 DAG 编排指南。当用户要求拆分复杂任务、并行调度多个专业 Bot
  （如编剧、分镜导演、美术设定、质检审稿等）、按依赖图（DAG）流水线执行、
  或处理子 Bot 反向追问（ask/reply）与决策门时使用本技能。
---

# 多 Bot 编排（Orchestration）

本技能定义主 Bot（协调者）如何通过 `list_experts`、`delegate_to_bot`、`run_bot_dag` 与 `reply_to_bot` 协调多个专业子 Bot 完成复杂创意与生产任务。

---

## 1. 何时启用编排

- **单步简单问题**：直接自己回答，不要强行拆子 Bot。
- **单一专业子任务**：用 `delegate_to_bot({ botId, task, context })` 交给最对口的子 Bot。
- **多阶段或多分支任务**（如「先写大纲 → 并行拆角色设定与分镜 → 汇总质检」）：用 `run_bot_dag({ tasks })` 一次性声明依赖图，让无依赖节点并发执行、下游自动继承上游输出。
- **耗时较长、不希望阻塞主对话的任务**：优先用 `start_bot_job({ botId, task }` 或 `{ tasks })` 后台异步派发（立刻返回 `jobId`），主对话可继续进行；随时用 `get_bot_job({ jobId })` 查进度，必要时用 `cancel_bot_job({ jobId })` 取消。

---

## 2. 协调者标准循环（Coordinator Loop）

1. **发现可用 Bot**：先调用 `list_experts` 确认当前可用的 `botId`、专长与能力边界，**不要凭空猜测不存在的 `botId`**。
2. **拆分任务与依赖（DAG）**：
   - 每个节点给清晰的 `id`、`botId`、`task` 和 `dependsOn`（上游节点 id 数组）。
   - 无依赖或相互独立的节点不要人为串行，放进同一张 DAG 让系统自动并发。
   - 每个节点的 `task` 必须写明**输入背景、明确目标与验收标准**。
3. **处理反向追问（`ask/reply`）**：
   - 当子 Bot 返回 `status: "needs_input"`、`taskId` 与 `question` 时：
     - 如果信息已在当前上下文里，直接调用 `reply_to_bot({ taskId, reply })` 恢复子 Bot 执行；
     - 如果需要用户拍板（偏好、风格、预算、方向决策），把子 Bot 的问题原样转述给用户，拿到用户回复后再调用 `reply_to_bot`。
4. **决策门（Decision Gate）与失败处理**：
   - 任何高费用生成或自扩展操作（`bot_attach_mcp` / `bot_attach_skill`）必须尊重用户的审批结果；用户拒绝即停止，不得绕过。
   - 子 Bot 返回 `ok: false` 时，**严禁伪造成功或跳过汇报**；向用户说明失败节点与原因，再决定重试、换 Bot 或调整任务。
   - 最大委派深度默认为 2 层且禁止循环委派；不要让子 Bot 互相循环踢皮球。
5. **汇总交付与记忆沉淀**：
   - 整合各子 Bot 产出，给出清晰结论与产物清单。
   - 若用户确认了新的长期偏好或项目规范，可调用 `bot_memory_append` 写入当前 Bot 的 `memory.md`，供后续会话复用。

---

## 3. DAG 调用示例

```json
{
  "tasks": [
    {
      "id": "outline",
      "botId": "script-writer",
      "task": "根据用户创意写出第 1 集三幕式大纲与核心冲突"
    },
    {
      "id": "characters",
      "botId": "character-designer",
      "task": "根据大纲提炼主要角色外貌与服装设定",
      "dependsOn": ["outline"]
    },
    {
      "id": "shots",
      "botId": "storyboard-director",
      "task": "根据大纲拆解前 8 个分镜与景别运镜",
      "dependsOn": ["outline"]
    },
    {
      "id": "review",
      "botId": "qa-reviewer",
      "task": "核对角色设定与分镜连贯性，输出修改清单",
      "dependsOn": ["characters", "shots"]
    }
  ]
}
```
