# 统一 API 中转计费平台架构方案

- **文档版本**：v1.0
- **编写角色**：架构师（a 架构师）
- **关联追踪项**：Item 357（调研与方案设计：统一 API 中转计费平台 — 对接 apib.ai + 动态加价 + Web/桌面双端）
- **上游目标平台**：`https://apib.ai/`（APIMart / APIB OpenAI 兼容网关 `https://api.apimart.ai/v1`）

---

## 1. 现状盘点与核心缺口分析

### 1.1 现有第三方 API 调用出口全量盘点

经盘点 `/Users/mjy/ai-comic-drama/server/`，当前项目对 `apib.ai`（`apimart` 渠道）及其他 AI 能力的调用出口如下：

| 能力类别 | 现有入口 / 模块 | 上游协议（`api.apimart.ai/v1`） | 当前计费/远程中转现状 | 存在缺口 |
| :--- | :--- | :--- | :--- | :--- |
| **文本 / 视觉对话** | `/api/text`（`app.ts` / `apimart.mjs`） | `POST /chat/completions` | 已接入 `guardApimartText` 与 `remote-billing.mjs` | 仅支持全局单一百分比加价，不支持按模型独立费率 |
| **Bots 群聊 / DSH 推理** | `/v1/chat/completions`（`openai-gateway.mjs` → `dsh`） | `POST /chat/completions` | **未纳入 `REMOTE_MODEL_ROUTES`**，桌面端本地直连 | 桌面端未透传用户登录态至线上计费，存在计费旁路 |
| **图像 / 三视图生成** | `/api/seedream`（`app.ts` / `apimart.mjs`） | `POST /images/generations` → `GET /tasks/{id}` | 已接入 `guardApimartImage` 与 `remote-billing.mjs` | 不支持「三方价 + 固定金额（如 ¥0.10/张）」加价 |
| **视频生成** | `/api/seedance`（`app.ts` / `video.mjs` / `rea-video.mjs`） | `POST /videos/generations` → `GET /tasks/{id}` | 已接入 `guardApimartVideo` 与 `remote-billing.mjs` | 仅 480p/720p 硬编码样例，缺动态模型价目 |
| **语音 / 配音（TTS）** | `/api/voice` / `voice-timeline.mjs` / `apimart.mjs` | `POST /audio/speech` | **未纳入 `REMOTE_MODEL_ROUTES` 与计费守卫** | 配音调用未计费、桌面端未走线上中转 |
| **视频分析 / 媒体上传** | `video-analyze.mjs` / `/uploads/images` / `/uploads/videos` | `POST /uploads/*` + 视觉模型 | **未统一收口至中转网关** | 桌面端无平台 Key 时无法直接上传参考图/视频 |

### 1.2 现有计费与双端基础设施评估
项目已具备良好的演进底座：
- **账号与钱包**：[server/billing/](file:///Users/mjy/ai-comic-drama/server/billing/) 已实现注册/登录/邮箱验证、微积分账本（`wallet.mjs`：`holdCredits` / `settleFromHold` / `releaseHold`）、虎皮椒充值回调（`xunhupay.mjs`）与基础对账（`reconcile.mjs`）。
- **桌面端远程转发雏形**：[server/remote-billing.mjs](file:///Users/mjy/ai-comic-drama/server/remote-billing.mjs) 已实现通过 `SB_BILLING_BASE` 将 `/api/auth/*`、`/api/billing/*` 及部分模型接口转发至线上，并支持产出媒体首次访问回源下载。
- **核心架构缺口（5 项）**：
  1. **中转覆盖不全**：`dsh`/Bots 群聊（`/v1/chat/completions`）、配音（`/api/voice`）、视频分析与参考媒体上传尚未纳入统一中转；
  2. **加价模型单一**：`price-catalog.mjs` 仅有全局 `usage_markup_percent`，不支持**按次固定加价**（如 +¥0.10/张）与**按模型/能力独立费率加成**（如 +0.1 倍率/费率）；
  3. **缺少管理员 Web 端费率 CRUD 与调价审计**：`price_catalog` 仅靠代码内 `SEED_ROWS` 初始化，无管理接口、无热生效缓存刷新、无变更审计；
  4. **成本与毛利未拆分记账**：流水仅记用户扣费总额，未拆分「上游成本」与「平台加价收益」；
  5. **双端部署边界需固化**：需明确线上独立计费中转网关形态，确保桌面端零暴露 `APIB_API_KEY`。

---

## 2. 总体架构：Web 版与桌面版双端统一中转

```mermaid
flowchart TB
    subgraph Desktop["桌面版 (Electron 本地运行)"]
        D_UI["桌面端 React UI"]
        D_Local["本地服务 (server/desktop-entry.mjs)<br/>项目文件 / Blender / 知识库 / DSH 宿主"]
        D_Proxy["统一中转代理层 (remote-billing.mjs)<br/>自动透传用户 Session Cookie / Bearer<br/>零存储 APIB_API_KEY"]
        D_UI --> D_Local --> D_Proxy
    end

    subgraph Web["Web 版 (浏览器访问)"]
        W_UI["Web 前端 (工作台 + 管理员费率后台)"]
    end

    subgraph Cloud["线上云端平台 (Nginx + 统一中转计费网关)"]
        NGX["Nginx HTTPS 入口 (docker-compose.auth.yml)"]
        Auth["账号与鉴权模块 (/api/auth/*)"]
        Admin["管理员费率后台 (/api/billing/admin/prices/*)"]
        Gateway["统一 AI 中转网关 (/api/proxy/v1/* + /api/text|seedream|seedance|voice)"]
        Pricing["动态加价计费引擎 (Pricing Engine)<br/>固定加价 + 费率加成 + 预扣/实扣/冲正"]
        DB[("billing.sqlite / PostgreSQL<br/>钱包 / 价目表 / 审计日志 / 流水")]
    end

    subgraph Upstream["第三方上游平台"]
        APIB["https://api.apimart.ai/v1 (apib.ai)<br/>仅云端持有 APIB_API_KEY"]
    end

    D_Proxy -->|"HTTPS (携带用户 Session/Token)"| NGX
    W_UI -->|"同域 HTTPS"| NGX
    NGX --> Auth & Admin & Gateway
    Admin --> DB
    Gateway --> Auth & Pricing
    Pricing <--> DB
    Gateway -->|"云端注入 APIB_API_KEY"| APIB
```

### 双端部署与运行模式说明
1. **Web 版（纯线上部署）**：
   - 前端、业务后端、账号钱包、管理员费率后台与 AI 中转网关全部部署在线上环境（单实例或容器化部署，复用 `docker-compose.yml` + `docker-compose.auth.yml`）；
   - 用户在 Web 端登录、充值、调用所有 AI 接口，管理员直接通过 Web 端管理费率。
2. **桌面版（本地工作流 + 线上计费中转）**：
   - 本地保留项目文件、内置知识库（`node:sqlite`）、Blender 3D 与 `dsh` 宿主进程，保证本地文件操作与低延迟体验；
   - **桌面端打包配置默认内置 `SB_BILLING_BASE=https://<线上域名>`**，且**严禁打包 `APIB_API_KEY` / `APIMART_API_KEY`**；
   - 所有外部 AI 请求（含 `/api/text`、`/api/seedream`、`/api/seedance`、`/api/voice`、`/api/video/analyze` 以及 `dsh` 发起的 `/v1/chat/completions`）均经本地 `remote-billing.mjs` 统一转发至线上中转网关，由线上完成鉴权、预扣费、注入 `APIB_API_KEY` 转发 `apib.ai`、实扣结算与媒体回源。

---

## 3. 动态加价计费引擎与数据表设计

### 3.1 计费公式抽象（覆盖固定加价与费率加成）

为同时满足「生图三方价 + ¥0.10/张」与「文本三方费率 + 0.1 费率」以及未来视频/配音扩展，将单条计费规则统一抽象为：

$$\text{单价}_{\text{平台}} = \text{单价}_{\text{上游}} \times (1 + \text{markup\_rate}) + \text{markup\_fixed}$$

$$\text{总费用} = \text{用量} \times \text{单价}_{\text{平台}}$$

| 业务场景示例 | `metric`（计费维度） | `upstream_unit_price`（上游成本） | `markup_mode` | `markup_rate` | `markup_fixed` | 实际平台计费效果 |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **生图固定加一毛** | `image`（张） | `¥0.36 / 张` | `fixed_add` | `0` | `0.10`（元/张） | `0.36 + 0.10 = ¥0.46 / 张` |
| **文本加 0.1 费率（+10%）** | `text_in` / `text_out`（1M tokens） | `¥4.00 / 1M` | `rate_add` | `0.10` | `0` | `4.00 × 1.10 = ¥4.40 / 1M` |
| **视频按秒混合加价** | `video_second`（秒） | `¥0.15 / 秒` | `hybrid` | `0.10` | `0.02` | `0.15 × 1.10 + 0.02 = ¥0.185 / 秒` |
| **配音按千字符加价** | `audio_kchar`（千字） | `¥0.05 / 千字` | `rate_add` | `0.10` | `0` | `0.05 × 1.10 = ¥0.055 / 千字` |

> **精度约定**：数据库内部全部采用**微元 / 微积分（`micro_units`，`1 元 = 1,000,000 micro`）整数存储与运算**，彻底避免 JS 浮点数精度误差（如 `0.1 + 0.2 !== 0.3`）。

### 3.2 核心数据表升级（`billing.sqlite`）

在现有 `billing.sqlite` 基础上升级/新增以下表结构（向下兼容现有 `users`、`wallets`、`orders` 表）：

```sql
-- 1. 升级后的动态价目与加价规则表（支持按能力/模型/规格独立配置）
CREATE TABLE IF NOT EXISTS price_rules (
  id                  INTEGER PRIMARY KEY AUTOINCREMENT,
  capability          TEXT NOT NULL CHECK (capability IN ('text', 'image', 'video', 'audio', 'vision')),
  model_key           TEXT NOT NULL,          -- 具体模型名，或 '*' 表示该能力兜底默认规则
  metric              TEXT NOT NULL CHECK (metric IN ('text_in', 'text_out', 'image', 'video_second', 'audio_kchar', 'request')),
  spec_key            TEXT NOT NULL DEFAULT 'default', -- 如 '1K' / '2K' / '480p' / '720p' / 'default'
  upstream_unit_micro INTEGER NOT NULL,       -- 上游三方单价（微元/微积分）
  markup_mode         TEXT NOT NULL DEFAULT 'rate_add'
                      CHECK (markup_mode IN ('fixed_add', 'rate_add', 'hybrid')),
  markup_rate         REAL NOT NULL DEFAULT 0.0,       -- 费率加成（如 0.1 表示 +10%）
  markup_fixed_micro  INTEGER NOT NULL DEFAULT 0,      -- 固定加价（如 100000 表示 +¥0.10）
  enabled             INTEGER NOT NULL DEFAULT 1,
  note                TEXT NOT NULL DEFAULT '',
  updated_by          TEXT NOT NULL DEFAULT 'system',
  updated_at          TEXT NOT NULL,
  UNIQUE(capability, model_key, metric, spec_key)
);
CREATE INDEX IF NOT EXISTS idx_price_rules_lookup ON price_rules(capability, model_key, enabled);

-- 2. 管理员调价审计日志表
CREATE TABLE IF NOT EXISTS price_audit_logs (
  id                  INTEGER PRIMARY KEY AUTOINCREMENT,
  rule_id             INTEGER NOT NULL,
  operator_user_id    TEXT NOT NULL,
  action              TEXT NOT NULL CHECK (action IN ('create', 'update', 'toggle', 'delete')),
  before_json         TEXT NOT NULL DEFAULT '{}',
  after_json          TEXT NOT NULL DEFAULT '{}',
  reason              TEXT NOT NULL DEFAULT '',
  created_at          TEXT NOT NULL
);

-- 3. 消费流水表扩展字段（在现有 wallet_ledger 上 ALTER TABLE 增加成本与毛利拆分）
-- upstream_cost_micro   INTEGER NOT NULL DEFAULT 0   -- 上游三方成本
-- platform_markup_micro INTEGER NOT NULL DEFAULT 0   -- 平台加价毛利
-- total_charge_micro    INTEGER NOT NULL DEFAULT 0   -- 用户实付总额 (= upstream + markup)
-- client_type           TEXT NOT NULL DEFAULT 'web'  -- 来源端：'web' | 'desktop'
-- trace_id              TEXT NOT NULL DEFAULT ''     -- 全链路追踪 ID（幂等键）
```

### 3.3 并发安全、预扣实扣与失败冲正流程

1. **规则匹配优先级**：`精确 model_key + 精确 spec_key` → `精确 model_key + default` → `通配符 '*' + default`；规则加载至内存缓存，管理员修改后立即主动失效缓存（热生效，零重启）。
2. **原子预扣（防并发超卖）**：
   - 请求进入中转网关时，在 SQLite 事务内执行原子条件更新：
     `UPDATE wallets SET balance_micro = balance_micro - ?, held_micro = held_micro + ? WHERE user_id = ? AND balance_micro >= ?`
   - 影响行数为 `0` 时直接返回 `HTTP 402 Insufficient Credits`。
3. **上游调用与实扣结算**：
   - **调用成功**：按上游真实返回的 `usage`（文本 `prompt_tokens` / `completion_tokens`、生图张数、视频秒数）计算 `upstream_cost_micro`、`platform_markup_micro` 与 `total_charge_micro`；原子释放多预扣部分并写入拆分流水（以 `trace_id` 做幂等约束）。
   - **调用失败 / 上游 5xx / 网络超时**：`finally` 块自动执行 `releaseHold(userId, holdMicro, traceId)` 全额退还冻结余额；并配合后台定时巡检（每 5 分钟）自动冲正超过 15 分钟未结算的悬空冻结单。

---

## 4. 关键 API 与路由收口清单

### 4.1 管理员 Web 端费率管理 API（需 `role === 'admin'`）
- `GET /api/billing/admin/prices`：查询全部价目与加价规则（支持按 `capability` / `model_key` / `enabled` 筛选）
- `POST /api/billing/admin/prices`：新增模型/能力加价规则
- `PUT /api/billing/admin/prices/:id`：修改上游成本价、加价模式（固定加价 / 费率加成 / 混合）、加价数值并**热生效**
- `DELETE /api/billing/admin/prices/:id`：删除或停用规则
- `GET /api/billing/admin/prices/audit`：查询调价历史审计记录
- `POST /api/billing/admin/prices/preview`：费率试算接口（输入模型与模拟用量，实时返回上游成本、平台加价与用户应付）
- `GET /api/billing/reconcile`（增强）：新增按 `web / desktop` 维度与「上游成本 / 平台毛利 / 用户实付」三列汇总对账

### 4.2 桌面端 `remote-billing.mjs` 路由收口扩展
将 `REMOTE_MODEL_ROUTES` 从 3 条扩展为全量 AI 出口：
- 既有：`/api/text`、`/api/seedream`、`/api/seedance`
- 新增：`/api/voice`、`/api/video/analyze`、`/api/uploads/`、以及 **`/v1/chat/completions`**（当 `dsh` / Bots 群聊走平台渠道时，携带当前用户 Session 转发至线上计费中转，彻底堵死桌面端旁路）。

---

## 5. 分阶段落地拆解建议

1. **Phase 1（后端计费引擎与管理员 API）**：
   - 在 `server/billing/` 落地 `price_rules` 与 `price_audit_logs` 表、支持 `fixed_add / rate_add / hybrid` 的动态加价引擎、成本/毛利拆分流水、管理员 CRUD + 试算 API。
2. **Phase 2（全量接口收口与桌面端中转加固）**：
   - 补齐 `/api/voice`、`/api/video/analyze`、`/v1/chat/completions`（DSH/Bots）的计费守卫与 `remote-billing.mjs` 转发覆盖；确认桌面端构建产物零包含 `APIB_API_KEY`。
3. **Phase 3（管理员 Web 后台与线上部署）**：
   - 前端落地管理员费率管理页面与用户消费明细（对齐产品 PRD）；
   - 线上环境基于 `docker-compose.yml` + `docker-compose.auth.yml` 部署统一中转计费服务，桌面端配置 `SB_BILLING_BASE` 指向线上完成双端联调验收。
