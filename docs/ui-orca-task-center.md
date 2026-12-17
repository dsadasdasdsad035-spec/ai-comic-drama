# 任务中心（TaskCenter + ItemDetailDrawer + NeedsYouCard）对标 Orca 升级规范

- **文档版本**：v1.0
- **负责人**：a 美工
- **更新日期**：2026-12-17
- **关联追踪项**：item:471（任务中心全面对标 Orca：P0 + P1 + P2 全量落地）
- **涉及文件**：[TaskCenter.tsx](file:///Users/mjy/ai-comic-drama/src/TaskCenter.tsx)、[ItemDetailDrawer.tsx](file:///Users/mjy/ai-comic-drama/src/bots/ItemDetailDrawer.tsx)、[NeedsYouCard.tsx](file:///Users/mjy/ai-comic-drama/src/bots/NeedsYouCard.tsx)、[botP2.css](file:///Users/mjy/ai-comic-drama/src/bots/botP2.css)
- **主题基线**：100% 沿用 [ui-chatgpt-theme-system.md](file:///Users/mjy/ai-comic-drama/docs/ui-chatgpt-theme-system.md) 的 ChatGPT Dark / Light 语义 Token（零硬编码颜色），改动后通过 `node verify-style.mjs`。

---

## 1. `TaskCenter` 列表面板升级（作用域筛选 + 未读 + 分页）

### 1.1 面板尺寸与双层筛选栏
- **展开面板（`.tc-panel`）**：宽度放宽至 `480px`（最大 `calc(100vw - 24px)`），最大高度 `76vh`，背景 `var(--panel)`，描边 `1px solid var(--line-2)`，圆角 `12px`，投影 `var(--shadow-md)`，`z-index: 40`。
- **第一层（状态筛选 Tab）**：保持 6 态（`待我决策 / 全部 / 进行中 / 等待外部 / 已完成 / 已取消`），高 `36px`，激活态底部 `2px solid var(--accent)`（待决策为 `var(--warn)`），带 `--font-mono` 计数。
- **第二层（作用域与检索微工具条，高 `40px`，底 `var(--bg-2)`，下描边 `1px solid var(--line)`，内边距 `6px 12px`，`gap: 6px`）**：
  - **群聊筛选下拉**：`全部群聊 ▾`（宽 `118px`，高 `26px`，圆角 `6px`）
  - **负责人 Bot 筛选下拉**：`全部 Bot ▾`（宽 `112px`，高 `26px`，圆角 `6px`）
  - **关键词搜索框**：`flex: 1`，高 `26px`，带 `Search` 图标与清除 `✕` 按钮；有任意筛选生效时右侧显示极简 `重置` 文本按钮。

### 1.2 列表行未读标识与分页「加载更多」
- **未读蓝点（`hasUnread`）**：当 `item.hasUnread === true` 时，在 Item 卡片标题左侧展示 `6px` 实心圆点（`background: var(--accent)`），点击打开详情抽屉时自动调用 `POST /api/bots/items/:id/seen` 消红并平滑淡出圆点。
- **分页加载**：列表底部当 `hasMore === true` 时展示居中轻量 **`加载更多`** 按钮（高 `30px`，圆角 `8px`，底 `var(--bg-2)`，加载中显示旋转环并禁用防重）；全部加载完毕显示 `已显示全部 {N} 项`（`11.5px` `var(--muted)`）。

---

## 2. `ItemDetailDrawer` 详情抽屉升级

右侧滑出，宽 `560px`（窄屏 `100vw`），底色 `var(--panel)`，左描边 `1px solid var(--line)`，`z-index: 60`，支持 `Esc` 分层关闭。

### 2.1 头部概览增强（直达原会话 + 负责人转派）
- **标题行**：状态双通道徽章 + Item 标题（`15.5px` 加粗 `var(--text)`）+ 关闭按钮 `✕`。
- **元信息与协作行（`display: flex; flex-wrap: wrap; align-items: center; gap: 8px; margin-top: 8px`）**：
  - **负责人转派下拉（`BotItemAssigneeMenu`）**：紧凑胶囊下拉（`高 26px`，头像 + `负责人: {BotName} ▾`），点击可选择其他 Bot 调用 `POST /api/bots/items/:id/reassign` 一键转派，切换后 Toast 提示并在下方时间线追加系统记录。
  - **一键跳回原会话（`BotItemChatLink`）**：当存在 `sourceGroupId` 或 `sourceSessionId` 时，展示轻量胶囊按钮 **`前往原群聊 ↗`** / **`前往原私聊 ↗`**（`var(--accent-dim)` 底 + `var(--accent)` 字），点击关闭抽屉并导航定位至对应会话。
  - **操作按钮**：`标记完成`、`取消任务`（右对齐）。

### 2.2 防误关强制关闭二次确认弹窗（`item_has_open_work`）
- 点击 `标记完成` 或 `取消任务` 时，若后端返回 `409 { error: 'item_has_open_work', openJobs, openDelegations }`：
  - 弹出站内确认弹窗（宽 `420px`，`z-index: 80`，背景 `var(--panel)`，描边 `1px solid var(--line-2)`，圆角 `10px`）：
  - 顶部 `var(--warn)` 警示图标 + 标题 `该任务仍有进行中的工作`；
  - 摘要列表清晰列出当前 `openJobs` 数量（如 `2 个运行中的子任务`）与 `openDelegations` 数量（`1 个待回复决策`）；
  - 必填/推荐单行输入 `强制关闭原因`；
  - 底部按钮：`继续等待`（次级按钮）+ **`强制关闭`**（`var(--danger)` 实心按钮，传 `force: true` + `reason`）。

### 2.3 结构化关联胶囊区（`BotItemLinkChips`）
- 位于头部下方、DAG 看板上方（仅当 `item.links.length > 0` 时展示），`display: flex; flex-wrap: wrap; gap: 6px`。
- 按类型统一视觉图标与语义色（高 `24px`，圆角 `6px`，底 `var(--bg-2)`，描边 `1px solid var(--line)`，字号 `11.5px`）：
  - `dispatch`（Worker）：`Cpu` 图标 + 任务名 + 实时状态圆点（运行中 `var(--accent)` / 完成 `var(--ok)` / 失败 `var(--danger)`）
  - `artifact`（交付物）：`FileCode` 图标 + 文件名（点击直接打开 Artifact 预览）
  - `file`（本地文件）：`Paperclip` 图标 + 文件名
  - `url`（外部链接）：`ExternalLink` 图标 + 标题（新窗口打开）
  - `automation`（定时/等待）：`Clock` 图标 + 触发器名称

### 2.4 评论时间线与附件预览/上传
- **评论流**：按时间正序交错展示系统事件（如 `已转派给 a 前端工程师`、`状态变更`）与用户/Bot 评论。
- **评论附件展示（`BotItemCommentFiles / Images`）**：
  - 图片附件：横向缩略图条（高 `64px`，圆角 `6px`，点击灯箱放大预览）。
  - 非图片文件：紧凑下载/打开胶囊（图标 + 文件名 + 等宽大小）。
- **底部评论输入区**：精简单行/多行输入框 + 左侧回形针附件上传按钮（支持多文件与待发送芯片移除）+ 右侧发送按钮。

---

## 3. `NeedsYouCard` 多问题并行与已答折叠归档

当同一 Item 下存在多条 `Needs you` 决策（含 `pending` 与 `answered`）：
- **待答问题区（`pending`）**：纵向排布所有未回答问题（间距 `10px`），每条问题带独立题号（`#1 / #2`）、快捷选项（含推荐态高亮）、自由输入框与独立 **`提交回复`** 按钮，互不阻塞。
- **已答问题折叠归档条（`BotItemFoldedAnswer`）**：
  - 所有已回答（`answered`）的决策自动收拢至待答区下方（或无待答时置顶），默认折叠为极简单行胶囊（高 `32px`，底 `var(--bg-2)`，圆角 `8px`，左侧 `✓` `var(--ok)` + `已回答：{问题标题截断}` + 右侧回答摘要与展开箭头 `▾`）。
  - 点击展开查看完整上下文、所选选项/自定义回复内容与回答时间（`--font-mono`），保持抽屉清爽不冗长。

---

## 4. 前端落地检查清单

- [ ] `TaskCenter` 面板补齐群聊/Bot 下拉筛选、搜索框、未读蓝点（打开即 `seen` 消红）与分页「加载更多」。
- [ ] `ItemDetailDrawer` 补齐「前往原会话」、负责人一键转派、`409 item_has_open_work` 强制关闭确认弹窗、结构化 `links` 胶囊区及评论附件上传/预览。
- [ ] `NeedsYouCard` 支持同 Item 多问题并行独立作答 + `BotItemFoldedAnswer` 已答折叠归档条。
- [ ] 100% 沿用 ChatGPT Dark / Light 语义 Token，通过 `npx tsc --noEmit`、`npx vite build` 与 `node verify-style.mjs`。
