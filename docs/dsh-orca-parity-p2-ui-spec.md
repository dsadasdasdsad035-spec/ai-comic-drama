# DeepSeek Harness 对标 Orca — P2 前端视觉与交互设计规范

- **文档版本**：v1.0
- **负责人**：a 美工
- **更新日期**：2026-12-15
- **依据文档**：[dsh-orca-parity-prd.md](file:///Users/mjy/ai-comic-drama/docs/dsh-orca-parity-prd.md) / [STYLE-GUIDE.md](file:///Users/mjy/ai-comic-drama/STYLE-GUIDE.md) / [dsh-orca-parity-ui-spec.md](file:///Users/mjy/ai-comic-drama/docs/dsh-orca-parity-ui-spec.md)
- **适用范围**：P2 阶段 **通用 Artifact 与内联可视化**、**外部连接器管理面板**、**主动巡检（Suggestions）建议列表**

---

## 1. 延续 P0/P1 的视觉与 Token 基线

- **表面与描边**：`--bg (#070b11)` → `--bg-2 (#0c131c)` → `--panel (#0e1620)` → `--panel-2 (#111c28)`；描边 `--line` / `--line-2`。
- **文字与语义色**：`--text` / `--text-2` / `--muted`（下限 ≥ 5.7:1）；语义色 `--accent` / `--warn` / `--danger` / `--ok`（dim 底色 `rgba(x, 0.12)`），状态严格采用 **“颜色 + 图标 + 文案”双通道**。
- **等宽数据**：版本号（`v2`）、文件大小、耗时、时间戳、巡检频率、建议计数一律 `--font-mono` + `tabular-nums`。
- **无障碍与红线**：键盘焦点 `--focus-ring`，所有弹窗/全屏/抽屉支持 `Esc` 关闭，`z-index` 严格对齐 `30 / 40 / 60 / 80`；禁止自引用 Token，改动后必须通过 `node verify-style.mjs`。

---

## 2. 通用 Artifact 与内联可视化组件

### 2.1 对话内联沙箱渲染卡片（`InlineArtifactCard`）

嵌入在 Bot 消息流与 Item 详情时间线中，用于渲染 HTML 可视化、Markdown 报告、对比表与图表配置。

```text
┌─────────────────────────────────────────────────────────────┐
│ [HTML] 竞品功能对比报告 · v2    [渲染 | 源码] [复制][下载][全屏] │  ← 卡片顶栏 (40px)
├─────────────────────────────────────────────────────────────┤
│                                                             │
│              iframe sandbox="allow-scripts"                  │  ← 沙箱内容区
│           (默认高度 320px，支持底部拖拽或自适应)               │
│                                                             │
└─────────────────────────────────────────────────────────────┘
```

#### 视觉与交互参数
- **容器**：底色 `--panel`，描边 `1px solid var(--line-2)`，圆角 `10px`，最大宽 `100%`，`overflow: hidden`。
- **卡片顶栏（高 `40px`，底 `--panel-2`，下描边 `1px solid var(--line)`，内边距 `0 12px`）**：
  - 左侧：类型徽标（`HTML` / `MD` / `TABLE` / `CHART`，`--font-mono` `10.5px`，`--accent` dim 底色）+ 标题（`13px` 加粗 `--text`，单行截断）+ 版本号（如 `v2`，`--font-mono` `--muted`）。
  - 右侧操作组（间距 `6px`）：
    - **模式切换 Segmented Control**：`渲染` | `源码`（高 `24px`，激活态 `--panel` 底 + `--text` 字）。
    - **图标/轻量按钮**（`height: 24px`）：`复制`（成功切 `✓ 已复制` `--ok` 1.5s）、`下载`（导出 `.html` / `.md` / `.json`）、`全屏展开`（进入全屏预览 Modal，`z-index: 80`，背景 `rgba(7,11,17,0.88)`，右上角固定 `Esc 退出全屏`）。
- **内容区**：
  - **渲染态**：HTML 类型使用隔离 `iframe`（`sandbox="allow-scripts"`，严禁 `allow-same-origin`），默认高度 `320px`（上限 `560px`），内联加载时显示骨架屏脉冲；Markdown / Table 类型直接复用站内暗色排版样式（表头 `--panel-2`，斑马纹 `--bg-2`）。
  - **源码态**：底色 `--bg`，内边距 `12px 14px`，`--font-mono` `12px`，行高 `1.55`，支持横向/纵向滚动。
  - **安全/渲染失败态**：展示 `--danger` 提示条 `渲染失败或触发安全拦截`，提供一键切至 `源码` 查看。

### 2.2 Artifact 列表抽屉（`ArtifactDrawer`）

- 从顶栏或 Item 详情入口触发，右侧滑出，宽 `480px`，`z-index: 60`。
- **顶部筛选**：按类型（`全部 / HTML / Markdown / 表格 / 图表`）+ 关键词搜索。
- **列表项**：类型徽标 + 标题 + 来源（关联 Item / 群聊 / Bot）+ 更新时间（`--font-mono`）；点击直接在抽屉内切换至详情预览或打开全屏，并支持查看历史版本（`v1 / v2` 切换）。

---

## 3. 外部连接器管理面板（`ConnectorManagerPanel`）

### 3.1 连接器卡片网格

- **布局**：自适应网格 `grid-template-columns: repeat(auto-fill, minmax(280px, 1fr))`，间距 `14px`。
- **首批内置适配器**：**GitHub**、**飞书（Feishu）**、**Slack**（预留扩展卡片位）。
- **单张卡片结构**：
  - 容器：底色 `--bg-2`，描边 `1px solid var(--line)`，圆角 `10px`，内边距 `16px`；已连接态顶部可选 `2px solid var(--ok)` 微弱强调或状态徽章。
  - **头部**：平台图标（`32px × 32px` 圆角容器 `--panel-2`）+ 平台名称（`14.5px` 加粗 `--text`）+ 右上角**双通道连接状态徽章**：
    - 已连接：`● 已连接`（`--ok`）
    - 未配置：`○ 未连接`（`--muted`）
    - 异常/凭据过期：`! 连接异常`（`--danger`）
  - **中部说明**：能力标签胶囊（如 `事件入站`、`消息通知`、`远程审批`，`11px`，`--muted` 描边）+ 账号/工作区摘要（如 `org/ai-comic-drama` 或 `未绑定`，`12px`，`--text-2`）。
  - **底部操作栏（上描边 `1px solid var(--line)`，`padding-top: 12px`）**：
    - 未连接：`配置连接`（`--accent` 主按钮）。
    - 已连接：**`测试连通`**（点击进入 `测试中…` 旋转态，结果内联反馈 `✓ 连通正常 (128ms)` `--ok` 或 `✕ 鉴权失败` `--danger`）、`配置`、`断开`（需二次确认）。

### 3.2 授权配置弹窗（`ConnectorConfigModal`）

- 宽 `480px`，背景 `--panel`，圆角 `10px`，`z-index: 60`。
- **认证模式切换**：`Token / Webhook 密钥` | `OAuth 应用配置`。
- **安全表单规范**：
  - 敏感字段（Access Token / App Secret / Signing Secret）默认 `type="password"`，右侧带 `显示/隐藏` 切换；已保存的凭据再次编辑时以脱敏占位（`••••••••`）展示，留空表示不修改。
  - 底部提供 `测试连通`（不保存即可预检）与 `保存配置` 主按钮。

---

## 4. 主动巡检（Suggestions）建议列表（`LookAroundPanel`）

### 4.1 顶部巡检控制条

- 位于建议列表上方，底色 `--panel-2`，描边 `1px solid var(--line)`，圆角 `8px`，内边距 `12px 16px`，`display: flex; align-items: center; gap: 12px`。
- **左侧**：标题 `主动巡检（Look-around）` + **总开关 Toggle**（`role="switch"`）。
- **中部**：巡检频率选择器（`每 30 分钟` / `每 1 小时` / `每 4 小时` / `每天`）+ 上次巡检时间（`--font-mono`，如 `上次扫描: 14m 前`）。
- **右侧**：**`立即巡检`** 按钮（扫描中显示旋转环并禁用防重）。

### 4.2 建议卡片列表（`SuggestionCard`）

- **筛选 Tab**：`待处理`（带 `--accent` 数字计数） / `已采纳` / `已忽略`。
- **卡片结构**：底色 `--bg-2`，描边 `1px solid var(--line)`，圆角 `8px`，内边距 `14px 16px`，间距 `10px`；高优先级建议左侧加 `3px solid var(--warn)` 边条。
  - **第一行（来源与类型）**：来源徽标（`失败任务` `--danger` / `滞留 Item` `--warn` / `外部事件` `--accent`）+ 建议标题（`14px` 加粗 `--text`）+ 发现时间（`--font-mono` `--muted`）。
  - **第二行（摘要与依据）**：2～3 行可读摘要说明问题背景与建议动作（`12.5px`，`--text-2`），附带可点击的关联对象链接（如 `关联: Item #281 ↗`）。
  - **第三行（操作区）**：
    - **`采纳并转为 Item`**（`--accent` 主按钮；点击后自动创建 Item，卡片状态切为 `✓ 已采纳 · 查看 Item ↗` `--ok`，并在 `待处理` Tab 中延迟 `1s` 平滑移出）。
    - **`忽略`**（幽灵按钮，点击直接标记忽略并支持 5 秒内轻量 `撤销` Toast）。
- **空状态**：`暂无待处理建议，系统将在下次巡检时自动扫描`。

---

## 5. P2 前端落地检查清单

- [ ] **视觉与 Token**：严格复用 `src/theme.css` Cinema Dark 变量，无自引用 Token，通过 `node verify-style.mjs`。
- [ ] **Artifact 安全与体验**：HTML 沙箱 `iframe` 严格启用 `sandbox="allow-scripts"`（无 `allow-same-origin`），支持渲染/源码切换、复制、下载、全屏 `Esc` 退出及列表抽屉。
- [ ] **连接器闭环**：支持 GitHub / 飞书 / Slack 卡片展示、配置弹窗、凭据脱敏、测试连通实时耗时/错误反馈与断开二次确认。
- [ ] **主动巡检闭环**：支持巡检开关、频率调整、立即巡检防重、建议卡片一键采纳转 Item 与忽略。
