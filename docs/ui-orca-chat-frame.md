# 对标 Orca 聊天框架样式重设计规范（Bots 群聊 + 1v1 私聊）

- **文档版本**：v1.0
- **负责人**：a 美工
- **更新日期**：2026-12-16
- **涉及文件**：[BotGroupChat.tsx](file:///Users/mjy/ai-comic-drama/src/bots/BotGroupChat.tsx)、[BotSessionDrawer.tsx](file:///Users/mjy/ai-comic-drama/src/bots/BotSessionDrawer.tsx)、[botP2.css](file:///Users/mjy/ai-comic-drama/src/bots/botP2.css)
- **主题基线**：严格沿用 [ui-chatgpt-theme-system.md](file:///Users/mjy/ai-comic-drama/docs/ui-chatgpt-theme-system.md) 的 ChatGPT Dark / Light 双主题语义 Token（**零硬编码颜色**），改动后需通过 `node verify-style.mjs`。

---

## 1. 设计理念：从“气泡堆叠”升级为“Orca 通透文档流”

- **去重框化（No Heavy Box）**：Bot 的长篇回复不再套在厚重边框气泡内，而是直接落在 `--bg` 主画布上，降低视觉噪点，提升代码、表格与 Markdown 的长文阅读舒适度。
- **双端统一容器**：群聊主区与 1v1 私聊内联主区共享同一套阅读流宽度、顶栏高度、排版节律与底部悬浮圆角大输入框（`OrcaComposer`）。
- **克制留白**：以间距而非硬线条划分轮次，所有辅助操作（回复 / 复制 / 存为交付物 / 转 Item）默认隐藏，悬停或聚焦时轻柔浮现。

---

## 2. 整体画布与顶栏结构

- **主画布背景**：统一 `var(--bg)`（暗色 `#212121` / 亮色 `#ffffff`）。
- **极简清爽顶栏（高 `48px`，底 `var(--bg)` 或 `var(--chrome-2)`，下描边 `1px solid var(--line)`，内边距 `0 20px`）**：
  - **左侧**：群名 / Bot 名称（`14.5px` 加粗 `var(--text)`）+ 轻量副信息（成员数或角色简介，`12px` `var(--muted)`）。
  - **右侧**：极简幽灵图标/文字按钮（`height: 28px`，`gap: 4px`，如 `清空消息` / `群成员` 开关 / `新建私聊`），避免厚重描边按钮堆满顶栏。
- **居中阅读列（`.orca-chat-stream`）**：
  - `max-width: 780px; width: 100%; margin: 0 auto; padding: 20px 24px 28px;`
  - 轮次间距：`gap: 20px`（同发言人连续补充可收紧至 `8px`）。

---

## 3. 四类消息元素的 Orca 排版规范

### 3.1 Bot 回复（通透无框文档流）
```text
 [A]  a 架构师 · 14:22                       [回复] [复制] [转Item] [存交付物]  ← hover 浮现
      ▸ 已思考 4s · 调用 2 个工具                                             ← 极简折叠条
      已完成对最新代码的核查，核心结论如下：                                     ← 直接落在 --bg
      - 列表、表格、代码块自然铺开，无外层气泡边框
      [Artifact: 架构报告.md ↗]                                               ← 底部轻徽章
```
- **背景与边框**：`background: transparent; border: none; padding: 0;`（彻底去掉外层卡片框）。
- **头部行**：`26px × 26px` 圆角角色色标头像 + Bot 名称（`13.5px` 加粗 `var(--text)`）+ 相对时间（`11.5px` `var(--font-mono)` `var(--muted)`）+ 可选接力轻胶囊（`↳ 接力自 @Bot`）。
- **正文缩进对齐**：正文左侧可与头像左对齐（全宽 `780px` 更利于宽表格与代码块）或与名称左对齐（`padding-left: 36px`）；**推荐正文左缩进 `36px`**，视觉层次最接近 Orca。
- **思考 / 工具轨迹折叠条（`BotTrajectoryBlock`）**：默认收起为单行极简胶囊（`height: 26px`，底 `var(--panel)`，无重边框，文字 `12px` `var(--muted)`），展开后左侧 `2px solid var(--line-2)` 细竖线承托。
- **悬浮操作条**：定位在消息右上角（`z-index: 10`，高于头部行避免遮挡），底色 `var(--panel)`，描边 `1px solid var(--line)`，圆角 `8px`，默认 `opacity: 0`，消息 `:hover` / `:focus-within` 时 `opacity: 1`；失败消息直接在正文下方常驻 `重试` 按钮。

### 3.2 用户消息（右侧柔和圆角胶囊）
- 右对齐，最大宽度 `76%`，底色 `var(--panel-2)`（暗色 `#2f2f2f` / 亮色 `#ececec`），**无重描边**（或极轻 `1px solid var(--line)`），圆角 `18px 18px 4px 18px`，内边距 `10px 16px`。
- 字号 `14px`，行高 `1.6`，文字 `var(--text)`；底部或头部弱化展示时间戳（`11px` `var(--muted)`，仅 hover 显露更清爽）。
- 若带引用回复（`replyToPreview`），在胶囊顶部内嵌 `border-left: 2px solid var(--accent)` 的紧凑引用条（点击定位高亮原消息）。

### 3.3 派活 / 系统活动条（对标 Orca `asked / followed up`）
- 居中或左缩进 `36px` 的极简事件行，高度 `24px`，字号 `12px`，文字 `var(--muted)`：
  - 示例：`a 项目经理 派发给了 a 前端工程师` / `a 后端工程师 提交了跟进`
  - 左侧配 `6px` 柔和圆点或极细左右分隔线（`var(--line)`），不抢占正文视觉焦点。

### 3.4 流式输出占位与静默收槽
- Bot 正在流式输出时，直接复用无框 Bot 布局，尾部附柔和脉动光标；收到 `group.bot_silent` 时平滑淡出移除，不留空白占位。

---

## 4. 底部悬浮圆角大输入框（`OrcaComposer`，群聊 & 私聊完全统一）

```text
          ┌────────────────────────────────────────────────────────────┐
          │ ↩ 回复 a 架构师：最新剩余差异清单已梳理完毕…             ✕ │  ← 条件：引用预览条
          │ [📎 需求.pdf ×]  [🖼 截图.png ×]                           │  ← 条件：附件芯片
          │ 给群聊发消息，输入 @ 点名特定机器人…                        │  ← 多行 textarea
          │                                                            │
          │ [📎]  [模型: 跟随 Bot 默认 ▾]                      [ ● ↑ ] │  ← 底部工具栏
          └────────────────────────────────────────────────────────────┘
```

- **外层定位**：吸底居中，`max-width: 780px; width: 100%; margin: 0 auto; padding: 0 24px 18px;`（底部留 `18px` 呼吸感，上方可叠加极轻透明渐变防正文硬切）。
- **大容器样式**：
  - 底色 `var(--panel)`（暗色 `#2a2a2a` / 亮色 `#f4f4f4`），描边 `1px solid var(--line-2)`，圆角 `20px`，内边距 `10px 14px 10px 16px`，轻投影 `var(--shadow-md)`。
  - **聚焦态（`:focus-within`）**：描边提亮至 `var(--accent)` 并叠加柔和外环 `var(--focus-ring)`，过渡 `var(--dur-fast)`。
- **内部区块**：
  1. **顶部条件区**：引用回复条（左侧 `2px solid var(--accent)` + 原句截断 + `✕`）与附件芯片横排（`height: 28px`，底 `var(--panel-2)`，圆角 `8px`）。
  2. **多行输入区（`textarea`）**：透明背景无边框，最小高 `40px`、最大高 `180px` 自动撑高，字号 `14px`，行高 `1.55`，文字 `var(--text)`，占位符 `var(--muted)`。
  3. **底部工具栏（`display: flex; align-items: center; justify-content: space-between; margin-top: 8px`）**：
     - **左侧**：回形针附件按钮（`30px × 30px` 圆形幽灵按钮）+ 紧凑模型下拉胶囊（`height: 28px`，圆角 `999px`，透明底 hover 切 `var(--panel-2)`，文字 `12px` `var(--text-2)`）。
     - **右侧**：**`32px × 32px` 圆形发送按钮**（有内容时使用 `var(--btn-primary-bg)` + `var(--btn-primary-ink)` 高对比黑白圆钮，无内容时 `opacity: 0.35` 禁用）；Bot 运行中右侧额外提供圆形/胶囊 **`停止` 按钮**（`var(--danger)` 图标或实心方块）。
- **只读历史态（私聊历史/群聊记录）**：在相同居中宽度内展示圆角 `14px` 轻量只读提示条 + 一键 `回到当前 1v1 私聊` 按钮。

---

## 5. 前端落地检查清单

- [ ] 群聊（`BotGroupChat.tsx`）与 1v1 私聊（`BotSessionDrawer.tsx`）共享 `780px` 居中阅读流与同一套 `OrcaComposer` 底部悬浮圆角大输入框（`border-radius: 20px`）。
- [ ] Bot 消息彻底去厚重边框，改为通透文档流 + `36px` 左缩进 + 悬浮操作条（高 `z-index` 不被头部遮挡）；用户消息改为右侧柔和圆角胶囊（`18px`）。
- [ ] 全量使用 ChatGPT Dark / Light 语义 Token，零硬编码颜色；暗色与亮色双模式实测通透一致，并通过 `npx tsc --noEmit`、`npx vite build` 与 `node verify-style.mjs`。
