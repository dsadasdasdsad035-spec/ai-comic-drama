# DeepSeek Harness 对标 Orca 架构详细设计书

- **文档版本**：v1.0
- **编写角色**：架构师（a 架构师）
- **关联追踪项**：Item 272（产出 deepseek-harness 对标 Orca 的产品设计书与架构设计书）
- **适用代码库**：`ai-comic-drama`（`server/bot-*.mjs`、`server/dsh-*.mjs`、`server/mcp-hub.mjs`、`server/app.ts`）
- **运行环境基线**：Node.js `>=24.9.0`（支持原生 `node:sqlite`）、Electron 桌面端与独立 Web 服务双形态

---

## 1. 设计目标与架构原则

### 1.1 背景与目标
当前 `deepseek-harness`（`dsh` + `server/bot-*.mjs`）已具备多 Bot 委派、DAG 编排、内存态 `ask/reply` 追问、单文件 Memory 与基础 Trigger 配置原型，但与 Orca 相比存在四大核心架构断层：
1. **执行层**：子 Bot 仅为单轮无状态文本补全（`stream: false`），无法自主调用工具/MCP；
2. **状态层**：`botJobs` 与 `pendingDelegations` 存于内存 `Map`，进程重启即丢失，缺乏面向交付物的 `Item` 工单模型与乐观锁；
3. **调度与隔离层**：缺乏常驻 Cron/Webhook 引擎、异步事件回调唤醒（Reactive Wakeup）与工作区物理隔离；
4. **记忆与生态层**：Memory 仅支持 64KB 单文件全量注入，外部连接器缺乏 OAuth 与事件总线。

本设计书聚焦 **P0（编排与人机闭环）** 与 **P1（工程化与自动化）** 的落地架构，并为 **P2（生态与高阶扩展）** 预留清晰扩展点。

### 1.2 核心架构原则
- **零原生编译依赖**：基于 Node.js 24 内置 `node:sqlite`（`DatabaseSync` + WAL 模式）实现持久化，避免 `better-sqlite3` 在 Electron 跨平台打包中的 ABI 兼容问题。
- **平滑向后兼容**：保留现有 `server/bot-orchestrator.mjs`、`server/bot-memory.mjs`、`server/bot-triggers.mjs` 的公共函数签名，确保 `verify-orca-parity.mjs` 等现有验收脚本零破坏通过。
- **事件驱动优先**：用内部 `EventBus` + SSE 推送取代客户端与父会话的轮询（Polling）。
- **默认安全与幂等**：所有状态写操作支持乐观锁（`version`），Webhook 强制签名校验，Cron 调度强制防重入。

---

## 2. 总体系统架构

```mermaid
flowchart TB
    subgraph Client["前端与交互层 (Web / Electron / dsh-plugins)"]
        UI_Chat["多 Bot 群聊 & Home Chat"]
        UI_Items["任务中心 (Items / DAG 看板)"]
        UI_Needs["Needs You 决策卡片"]
        UI_Admin["Triggers / Memory / MCP 管理面板"]
    end

    subgraph Gateway["HTTP / SSE 网关层 (server/app.ts)"]
        API["REST API (/api/bots/*)"]
        SSE["实时事件流 (/api/bots/events/stream)"]
        WH["Webhook 接收网关 (/api/bots/webhooks/:id)"]
    end

    subgraph Core["编排与运行时核心层 (server/bot-*)"]
        EB["内部 EventBus (bot-event-bus.mjs)"]
        Orch["编排引擎 (bot-orchestrator.mjs)<br/>DAG 调度 / 并发信号量 / 超时熔断"]
        Loop["子 Bot 真 Agent Loop (bot-agent-loop.mjs)<br/>多轮 Tool-Calling / 流式上报"]
        Cron["常驻调度与 Wait 引擎 (bot-scheduler.mjs)"]
        ItemSvc["工单与决策服务 (bot-items.mjs)"]
        MemSvc["分层记忆服务 (bot-memory.mjs)"]
        WS["工作区隔离管理器 (bot-workspace.mjs)"]
    end

    subgraph Storage["持久化与隔离层"]
        SQLite[("SQLite WAL<br/>dsh/bot-state.db")]
        MemFS["分层记忆文件系统<br/>MEMORY.md + memory/*.md + journal/"]
        Worktree["Git Worktree / 隔离沙箱目录"]
    end

    subgraph Ecosystem["工具与外部生态层"]
        MCP["MCP Client Hub (mcp-hub.mjs)"]
        Skills["Skills & Studio Tools Bridge"]
        Conn["P2 外部连接器网关 (OAuth / GitHub / Slack)"]
    end

    Client <--> API
    SSE --> Client
    API --> ItemSvc & Orch & Cron & MemSvc
    WH --> Cron

    Orch --> Loop & WS & EB
    Loop --> MCP & Skills & MemSvc & EB
    Cron --> Orch & EB
    ItemSvc --> EB
    EB --> SSE

    ItemSvc & Orch & Cron & EB --> SQLite
    MemSvc --> MemFS
    WS --> Worktree
    MCP -.-> Conn
```

---

## 3. P0 核心架构设计

### 3.1 子 Bot 真 Agent Loop（`server/bot-agent-loop.mjs`）

将当前 `bot-orchestrator.mjs` 中的单轮 `defaultRunTurn` 升级为独立的多轮 Agent 执行引擎：

1. **执行循环流程**：
   - **初始化上下文**：加载目标 Bot 的 `soul`、分层记忆索引（`MEMORY.md`）、绑定的 `skillIds` 摘要、以及白名单内的 `toolIds` + `mcpServerIds` 工具定义（OpenAI `tools` JSON Schema）。
   - **多轮迭代（`maxSteps`，默认 `12`）**：
     1. 调用网关 `/v1/chat/completions`（启用 `stream: true` + `tools`）；
     2. 实时解析流式 delta，通过 `EventBus` 广播 `job.step.delta`（供前端实时展示思考与输出进度）；
     3. 若返回 `tool_calls`：
        - 校验工具是否在当前 Bot 的权限白名单内（含 `mcpServerIds` 校验）；
        - 识别特殊系统工具 `ask_owner`（触发 `needs_input` 挂起，写入 `bot_delegations` 并暂停循环，不消耗剩余步数）；
        - 并行执行普通工具调用（带单次调用超时，默认 30s），将结果封装为 `role: 'tool'` 消息追加至上下文；
     4. 若无 `tool_calls`（`finish_reason === 'stop'`）：结束循环，产出结构化 `output` 与 `summary`。
2. **上下文与安全护栏**：
   - **Token 预算压缩**：当子循环消息总字符数超过阈值（如 48K chars）时，自动截断早期冗长 `tool` 返回值并保留首尾摘要。
   - **取消传播**：全程透传 `AbortSignal`，当上层 Job 被取消或超时时，立即中止正在进行的 LLM 流与子工具调用。
   - **降级兼容**：若调用方传入自定义 `runTurn`（如单元测试 `verify-orca-parity.mjs`），优先使用注入的 `runTurn`，保持 100% 兼容。

### 3.2 持久化存储与数据表设计（`server/bot-db.mjs`）

使用 Node 24 原生 `node:sqlite`（`DatabaseSync`），数据库文件位于 `<状态根>/dsh/bot-state.db`，启动时开启 `PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;`。

#### 核心表结构（DDL）

```sql
-- 1. 交付物工单表（对标 Orca Items）
CREATE TABLE IF NOT EXISTS bot_items (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  title           TEXT NOT NULL,
  description     TEXT NOT NULL DEFAULT '',
  done_means      TEXT NOT NULL DEFAULT '',
  owner_bot_id    TEXT NOT NULL,
  session_id      TEXT NOT NULL DEFAULT '',
  status          TEXT NOT NULL DEFAULT 'in_progress'
                  CHECK (status IN ('in_progress', 'needs_you', 'waiting', 'done', 'cancelled')),
  waiting_note    TEXT NOT NULL DEFAULT '',
  version         INTEGER NOT NULL DEFAULT 1, -- 乐观锁版本号
  created_at      TEXT NOT NULL,
  updated_at      TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_bot_items_status ON bot_items(status, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_bot_items_session ON bot_items(session_id);

-- 2. 工单评论与 Needs You 决策表
CREATE TABLE IF NOT EXISTS bot_item_comments (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  item_id         INTEGER NOT NULL REFERENCES bot_items(id) ON DELETE CASCADE,
  author_kind     TEXT NOT NULL CHECK (author_kind IN ('owner', 'bot', 'system')),
  author_id       TEXT NOT NULL,
  body            TEXT NOT NULL,
  -- Needs You 结构化决策字段（JSON 数组，含 question, options[], recommendedIndex, answer）
  asks_json       TEXT NOT NULL DEFAULT '[]',
  attachments_json TEXT NOT NULL DEFAULT '[]',
  created_at      TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_bot_item_comments_item ON bot_item_comments(item_id, id ASC);

-- 3. 后台异步任务与 DAG 运行表（取代内存 botJobs Map）
CREATE TABLE IF NOT EXISTS bot_jobs (
  job_id          TEXT PRIMARY KEY,
  item_id         INTEGER REFERENCES bot_items(id) ON DELETE SET NULL,
  parent_job_id   TEXT NOT NULL DEFAULT '',
  session_id      TEXT NOT NULL DEFAULT '',
  kind            TEXT NOT NULL CHECK (kind IN ('single', 'dag', 'dag_node')),
  bot_id          TEXT NOT NULL DEFAULT '',
  task            TEXT NOT NULL DEFAULT '',
  status          TEXT NOT NULL DEFAULT 'queued'
                  CHECK (status IN ('queued', 'running', 'needs_input', 'done', 'failed', 'cancelled')),
  dag_spec_json   TEXT NOT NULL DEFAULT '{}',
  result_json     TEXT NOT NULL DEFAULT '{}',
  error           TEXT NOT NULL DEFAULT '',
  workspace_path  TEXT NOT NULL DEFAULT '',
  started_at      TEXT NOT NULL,
  finished_at     TEXT NOT NULL DEFAULT '',
  updated_at      TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_bot_jobs_item ON bot_jobs(item_id);
CREATE INDEX IF NOT EXISTS idx_bot_jobs_status ON bot_jobs(status);

-- 4. 挂起追问 / 断点恢复表（取代内存 pendingDelegations Map）
CREATE TABLE IF NOT EXISTS bot_delegations (
  task_id         TEXT PRIMARY KEY,
  job_id          TEXT NOT NULL DEFAULT '',
  item_id         INTEGER REFERENCES bot_items(id) ON DELETE SET NULL,
  bot_id          TEXT NOT NULL,
  task            TEXT NOT NULL,
  context         TEXT NOT NULL DEFAULT '',
  messages_json   TEXT NOT NULL DEFAULT '[]', -- 保存多轮 Agent Loop 中断时的消息快照
  question        TEXT NOT NULL,
  options_json    TEXT NOT NULL DEFAULT '[]',
  recommended_idx INTEGER DEFAULT NULL,
  depth           INTEGER NOT NULL DEFAULT 0,
  call_chain_json TEXT NOT NULL DEFAULT '[]',
  status          TEXT NOT NULL DEFAULT 'pending'
                  CHECK (status IN ('pending', 'answered', 'cancelled')),
  answer          TEXT NOT NULL DEFAULT '',
  created_at      TEXT NOT NULL,
  answered_at     TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_bot_delegations_status ON bot_delegations(status);

-- 5. 触发器与一次性 Wait 规则表（升级 bot-triggers.json）
CREATE TABLE IF NOT EXISTS bot_triggers (
  id              TEXT PRIMARY KEY,
  bot_id          TEXT NOT NULL,
  item_id         INTEGER REFERENCES bot_items(id) ON DELETE SET NULL,
  name            TEXT NOT NULL,
  kind            TEXT NOT NULL CHECK (kind IN ('cron', 'webhook', 'wait')),
  schedule        TEXT NOT NULL DEFAULT '',       -- cron 表达式
  event_filter    TEXT NOT NULL DEFAULT '',       -- wait 监听的事件规则
  deadline_at     TEXT NOT NULL DEFAULT '',       -- wait 截止时间（ISO8601）
  once            INTEGER NOT NULL DEFAULT 0,     -- 1 表示触发一次后自动禁用
  webhook_secret  TEXT NOT NULL DEFAULT '',       -- HMAC 校验密钥
  prompt          TEXT NOT NULL,
  enabled         INTEGER NOT NULL DEFAULT 1,
  last_run_at     TEXT NOT NULL DEFAULT '',
  last_status     TEXT NOT NULL DEFAULT '',
  last_summary    TEXT NOT NULL DEFAULT '',
  next_run_at     TEXT NOT NULL DEFAULT '',
  updated_at      TEXT NOT NULL
);

-- 6. 事件审计与离线补发表
CREATE TABLE IF NOT EXISTS bot_events (
  seq             INTEGER PRIMARY KEY AUTOINCREMENT,
  event_type      TEXT NOT NULL,
  item_id         INTEGER DEFAULT NULL,
  job_id          TEXT NOT NULL DEFAULT '',
  session_id      TEXT NOT NULL DEFAULT '',
  payload_json    TEXT NOT NULL,
  created_at      TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_bot_events_session_seq ON bot_events(session_id, seq);
```

#### 乐观锁与崩溃恢复策略
- **乐观锁**：更新 `bot_items` 时强制执行 `UPDATE bot_items SET ..., version = version + 1 WHERE id = ? AND version = ?`，若影响行数为 `0`，返回 HTTP `409 Conflict` 及最新版本号，防止多 Bot 并发覆盖状态。
- **启动崩溃恢复**：服务启动时扫描 `bot_jobs` 中 `status = 'running'` 的孤儿任务，自动标记为 `failed`（`error = '服务重启导致任务中断，可点击重试'`）并向关联 `Item` 写入系统评论。

### 3.3 核心状态机流转

```mermaid
stateDiagram-v2
    [*] --> in_progress: 创建 Item / 启动 Worker
    in_progress --> needs_you: 子 Bot 触发 ask_owner / 需人工拍板
    needs_you --> in_progress: 用户回复决策卡片 (自动续跑)
    in_progress --> waiting: 仅等待外部事件/Webhook/定时
    waiting --> in_progress: Wait 事件触发或 Deadline 唤醒
    in_progress --> done: 满足 done_means 且无活跃 Job
    in_progress --> cancelled: 用户主动取消
    needs_you --> cancelled: 用户主动取消
    waiting --> cancelled: 用户主动取消
    done --> [*]
    cancelled --> [*]
```

**联动约束**：
- 任意关联 `Delegation` 进入 `pending` → 自动将关联 `Item` 置为 `needs_you` 并生成带 `asks_json` 的决策评论。
- 用户提交 `replyToDelegatedTask` → 恢复 `messages_json` 快照继续执行 Agent Loop，同时将 `Item` 切回 `in_progress`。
- 关闭 `Item`（`done`）前校验是否存在 `running` 或 `pending` 的关联任务，除非显式传 `force: true`。

### 3.4 内部 EventBus 与异步回调唤醒（`server/bot-event-bus.mjs`）

- **架构机制**：单例 `EventEmitter` + SQLite `bot_events` 持久化写穿（Write-through）。
- **核心事件类型**：
  - `item.updated` / `item.needs_you` / `item.commented`
  - `job.started` / `job.step.delta` / `job.completed` / `job.failed` / `job.cancelled`
  - `delegation.needs_input` / `delegation.resumed`
  - `trigger.fired`
- **双通道消费**：
  1. **前端实时推送**：通过 `GET /api/bots/events/stream?sessionId=...&lastEventId=<seq>` 建立 SSE 长连接，断线重连时依据 `lastEventId` 从 `bot_events` 补发漏掉的事件，零丢失。
  2. **父会话反应式唤醒**：当子 Job 进入终态（`done` / `failed`）或 `needs_input` 时，`EventBus` 自动通知父会话调度器写入系统回调消息，彻底消除主对话轮询 `get_bot_job` 的需求。

---

## 4. P1 工程化与协作体验架构设计

### 4.1 常驻 Cron 调度器与 Webhook 网关（`server/bot-scheduler.mjs`）

1. **Cron 常驻调度器**：
   - 进程启动时加载 `bot_triggers` 中 `enabled = 1` 的记录，计算 `next_run_at`，通过轻量级分钟级时间轮（每 15s 扫描一次 `next_run_at <= now`）触发执行。
   - **防重入机制**：内存中维护 `runningTriggerIds: Set<string>`，同一触发器上一次尚未结束时跳过本次触发并记录日志。
2. **Webhook 网关（`POST /api/bots/webhooks/:id`）**：
   - 校验 `X-Dsh-Signature-256`（基于 `webhook_secret` 的 HMAC-SHA256 摘要，常量时间比对 `crypto.timingSafeEqual`）。
   - 将请求体摘要作为 `extraContext` 异步投入 `startBotJob`，立即返回 `202 Accepted` + `jobId`，避免上游 Webhook 超时重试。
3. **一次性 Wait + Deadline 机制**：
   - `kind = 'wait'` 的触发器同时订阅 `EventBus`（匹配 `event_filter`）和定时器（监控 `deadline_at`）；
   - 先到者胜出：触发后原子更新 `enabled = 0`，并在 `extraContext` 中注明是“事件到达”还是“截止时间超时”。

### 4.2 工作区隔离与 DAG 并发控制（`server/bot-workspace.mjs`）

1. **工作区隔离**：
   - 为需要写文件的 Bot/Worker 提供两种隔离模式：
     - `git_worktree`（代码仓场景）：在 `<状态根>/dsh/worktrees/<jobId>` 下自动创建独立分支与 Git Worktree，任务结束后按策略保留供 Review 或自动清理。
     - `sandbox_dir`（非 Git 创作场景）：创建独立临时目录作为子 Worker 的 `cwd`。
   - 只读调研类 Bot 默认 `inherit`（共享工作区，零拷贝开销）。
2. **DAG 并发限流与超时熔断**：
   - 在 `runBotDag` 中引入计数信号量（`maxConcurrency`，默认 `3`），取代无限制的 `Promise.all`，防止瞬时并发打爆 LLM 网关或本地资源。
   - 支持单节点超时（`nodeTimeoutMs`，默认 `120_000`）与全局 DAG 超时，超时后触发对应节点 `AbortController` 熔断，下游依赖节点自动标记 `skipped`。

### 4.3 分层记忆架构升级（`server/bot-memory.mjs`）

将当前单一 `memory.md`（64KB 截断）演进为三层结构，目录位于 `<状态根>/dsh/experts/<botId>/`：
- `MEMORY.md`：**核心索引层**（上限 8KB），每条事实一行、带日期与标签（`- [2026-12-15] (style) 偏好赛博朋克画风`），每次会话启动必注入。
- `memory/<topic>.md`：**主题详情层**，按需通过内置工具 `read_bot_memory_topic(topic)` 检索，不默认占用 System Prompt。
- `journal/YYYY-MM.md`：**归档日志层**，记录已关闭 Item 的经验沉淀，支持关键词检索（`search_bot_memory(query)`）。
- **精准遗忘**：新增 `forgetBotMemory(botId, factSubstring)`，按行匹配移除指定事实并保留其余记忆，解决“只能清空不能单条删除”的痛点。

---

## 5. P2 生态与扩展架构预留

1. **外部连接器 OAuth 托管（`server/bot-connectors.mjs`）**：
   - 抽象 `ConnectorProvider` 接口（`getAuthUrl` / `handleCallback` / `refreshToken` / `verifyWebhook`），统一托管 GitHub、Slack、飞书、Linear 的 OAuth Token（本地加密存储于系统 Keychain 或 AES-256-GCM 凭据文件）。
   - 为 `mcp-hub.mjs` 注入动态 Token 刷新钩子，补齐 MCP 浏览器 OAuth 登录流。
2. **外部事件总线与 Look-around 巡检**：
   - 外部 Webhook 经 `ConnectorProvider` 归一化为标准内部事件（如 `github.pr.updated`、`slack.mention`），直接接入 `EventBus` 与 `wait` 触发器。
   - 预留低频只读 `Look-around` 定时任务，定期扫描未关闭 Item 与外部连接器状态，生成待办建议卡片推送至任务中心。

---

## 6. 关键 API 与事件协议定义

保持现有 `/api/bots/*` 路由前缀，新增/扩展如下端点：

| 类别 | 方法与路径 | 说明 |
| :--- | :--- | :--- |
| **Items 工单** | `GET /api/bots/items` | 分页查询工单（支持 `?status=needs_you&sessionId=...`） |
| | `POST /api/bots/items` | 创建工单（`title`, `doneMeans`, `ownerBotId`） |
| | `PATCH /api/bots/items/:id` | 更新状态/内容（强制校验 `expectedVersion`，冲突返回 409） |
| | `POST /api/bots/items/:id/comments` | 追加评论或提交 `Needs You` 决策卡片 |
| **Delegation 追问** | `GET /api/bots/delegations?status=pending` | 查询所有挂起待回复的子 Bot 追问 |
| | `POST /api/bots/delegations/:taskId/reply` | 提交用户回复并自动唤醒子 Bot 续跑 |
| **Jobs 异步任务** | `POST /api/bots/jobs` | 启动单 Bot 或 DAG 后台任务（关联 `itemId`） |
| | `GET /api/bots/jobs` / `GET /api/bots/jobs/:id` | 查询持久化任务列表与 DAG 节点状态 |
| | `POST /api/bots/jobs/:id/retry` | 对失败/中断的任务一键重试 |
| **实时事件流** | `GET /api/bots/events/stream` | SSE 推送（支持 `Last-Event-ID` 断点续传） |
| **Webhook 入口** | `POST /api/bots/webhooks/:id` | 外部 Webhook 触发端点（HMAC 校验） |
| **分层记忆** | `GET /api/bots/memory/search?botId=...&q=...` | 检索索引、主题与归档记忆 |
| | `POST /api/bots/memory/forget` | 按关键词/行精准遗忘单条记忆 |

#### SSE 事件帧标准格式
```json
{
  "seq": 1042,
  "eventType": "item.needs_you",
  "itemId": 272,
  "jobId": "bjob-m1x9k-ab12",
  "sessionId": "session-4a36ef97",
  "timestamp": "2026-12-15T15:45:00.000Z",
  "payload": {
    "taskId": "bt-m1x9k-cd34",
    "botId": "writer-bot",
    "question": "请问主角年龄设定为多少岁？",
    "options": ["16岁（少年感）", "18岁（成年热血）", "22岁（成熟向）"],
    "recommendedIndex": 1
  }
}
```

---

## 7. 平滑迁移与兼容方案

1. **函数签名零破坏**：
   - `bot-orchestrator.mjs` 保留 `delegateToBot`、`replyToDelegatedTask`、`runBotDag`、`startBotJob`、`getBotJob`、`listBotJobs`、`cancelBotJob` 全部导出；底层存储从内存 `Map` 切换为 `bot-db.mjs`（若测试环境未初始化 DB，则自动在 `SB_STATE_ROOT` 下懒加载初始化）。
2. **存量 JSON 自动迁移**：
   - 首次初始化 `bot-state.db` 时，自动检测 `<状态根>/dsh/bot-triggers.json`，若存在且 `bot_triggers` 表为空，则一次性导入并保留原文件备份（`.bak`）。
   - `bot-memory.mjs` 兼容旧版 `memory.md`（存在时自动映射或迁移至 `MEMORY.md`），旧 API `readBotMemory/appendBotMemory/clearBotMemory` 继续可用。
3. **分阶段交付建议**：
   - **Phase 1（P0 后端底座）**：落地 `bot-db.mjs`、`bot-event-bus.mjs`、`bot-items.mjs`、`bot-agent-loop.mjs` 及对应 API，跑通 `verify-orca-parity.mjs` + 新增持久化/断点续跑测试。
   - **Phase 2（P0 前端闭环）**：接入 SSE 事件流、Needs You 决策卡片与任务中心 DAG 进度视图。
   - **Phase 3（P1 工程化）**：落地 `bot-scheduler.mjs`（Cron/Webhook/Wait）、`bot-workspace.mjs`（Worktree 隔离）与分层记忆面板。
