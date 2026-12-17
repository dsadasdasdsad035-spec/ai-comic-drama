# Bots 群聊 / 私聊聊天记录、气泡与弹窗浮层样式精修规范

- **文档版本**：v1.0
- **负责人**：a 美工
- **更新日期**：2026-12-17
- **关联追踪项**：item:481（Bots 群聊/私聊聊天记录、气泡与弹窗浮层样式精修）
- **涉及文件**：[BotGroupChat.tsx](file:///Users/mjy/ai-comic-drama/src/bots/BotGroupChat.tsx)、[BotSessionDrawer.tsx](file:///Users/mjy/ai-comic-drama/src/bots/BotSessionDrawer.tsx)、[BotTrajectoryBlock.tsx](file:///Users/mjy/ai-comic-drama/src/bots/BotTrajectoryBlock.tsx)、[botP2.css](file:///Users/mjy/ai-comic-drama/src/bots/botP2.css)
- **主题基线**：100% 沿用 [ui-chatgpt-theme-system.md](file:///Users/mjy/ai-comic-drama/docs/ui-chatgpt-theme-system.md) 的 ChatGPT Dark / Light 语义 Token（零硬编码颜色），改动后通过 `node verify-style.mjs`。

---

## 1. 聊天记录与消息流排版精修

### 1.1 阅读列留白与轮次节奏
- **居中容器**：群聊与私聊消息流统一 `max-width: 780px; margin: 0 auto; padding: 20px 24px 32px;`；底部留足 `32px` 缓冲，避免最后一条消息紧贴悬浮大输入框。
- **轮次间距**：不同发言人之间 `gap: 20px`；同一发言人连续追加消息 `gap: 8px`（隐藏重复头像与名称，保持左缩进 `36px` 对齐）。
- **元信息层级**：发言人名称 `13.5px` `font-weight: 600` `var(--text)`；时间戳 `11px` `--font-mono` `var(--muted)`，与名称间距 `8px`；彻底去掉冗余边框或底色装饰。

### 1.2 长文本与 Markdown 排版舒适度
- **正文基准**：`font-size: 14px; line-height: 1.65; color: var(--text); word-break: break-word;`。
- **标题层次**：`h1/h2` 上边距 `16px`、下边距 `8px`，`h3/h4` 上边距 `12px`、下边距 `6px`；禁用超大营销字号（`h1 ≤ 18px`、`h2 ≤ 16px`、`h3 ≤ 14.5px`）。
- **列表与引用块**：`ul/ol` 左缩进 `20px`，项间距 `4px`；`blockquote` 采用左侧 `3px solid var(--line-2)` + `padding: 4px 12px` + `color: var(--text-2)`，无厚重背景块。
- **表格**：`width: 100%; border-collapse: collapse; margin: 10px 0; font-size: 13px;`，外层包 `overflow-x: auto` 防撑破阅读列；表头底 `var(--panel)`，单元格底边 `1px solid var(--line)`，`padding: 7px 10px`。
- **代码块**：底色 `var(--code-bg)`，文字 `var(--code-fg)`，描边 `1px solid var(--line)`，圆角 `8px`，`--font-mono` `12.5px`，行高 `1.55`；行内 `code` 使用 `var(--panel-2)` 底 + `padding: 1px 5px` + 圆角 `4px`。

### 1.3 失败消息与重试条精修
- 失败回复不再以刺眼大红框整块包裹，改为柔和警示条：背景 `rgba(239,68,68,0.08)`，左侧 `3px solid var(--danger)`，圆角 `8px`，内边距 `10px 12px`，左侧 `AlertCircle` 图标 + 可读错误摘要，右侧紧凑 **`重试`** 按钮（`height: 26px`，带防重加载态）。

---

## 2. 气泡与消息区样式统一

### 2.1 用户消息气泡（右对齐柔和胶囊）
- **形态**：右对齐，`max-width: 75%`，底色 `var(--panel-2)`（暗色 `#2f2f2f` / 亮色 `#ececec`），圆角 `18px 18px 4px 18px`，内边距 `10px 16px`，**无硬描边**（亮色模式下靠 `#ececec` 对 `#ffffff` 的自然层次区分，暗色模式下靠 `#2f2f2f` 对 `#212121` 区分）。
- **文字与时间戳**：正文 `14px` `var(--text)`；时间戳与悬浮操作条位于气泡上方或左侧，默认隐藏、hover 轻柔显露。

### 2.2 Bot 消息区（通透文档流 + 轨迹条 + 引用高亮）
- **无框文档流**：`background: transparent; border: none;`，正文左缩进 `36px` 对齐名称，长文阅读零压迫感。
- **流式思考与光标**：流式输出末尾使用 `2px × 14px` 柔和垂直光标（`var(--accent)` 脉冲，适配 `prefers-reduced-motion`）；思考中未出正文前显示单行极简提示 `正在思考…`（`12.5px` `var(--muted)`）。
- **工具调用折叠条（`BotTrajectoryBlock`）**：
  - 收起态：紧凑单行胶囊（高 `26px`，`padding: 0 10px`，圆角 `7px`，底 `var(--panel)`，无重边框，文字 `12px` `var(--muted)`，hover 提亮至 `var(--text)`）。
  - 展开态：左侧 `2px solid var(--line-2)` 细竖线引导，每条工具调用单行展示 `工具名`（`--font-mono`）+ 双通道状态微标（成功 `var(--ok)` / 进行中 `var(--accent)` / 失败 `var(--danger)`）+ 耗时（`--font-mono`）。
- **引用回复（Reply-to）与跳转定位高亮**：
  - 气泡顶部引用块：左侧 `2px solid var(--accent)`，底色 `var(--panel)`，圆角 `6px`，内边距 `5px 10px`，单行截断 `发送人：原句摘要`（`12px` `var(--text-2)`），`cursor: pointer`。
  - 点击跳转定位到原消息时，原消息触发 `1.5s` 柔和背景高亮脉冲（`var(--accent-dim)` → `transparent`），不产生生硬边框闪烁。
- **悬浮操作条防遮挡**：固定定位在消息行右上角，`z-index: 12`（高于消息头），底色 `var(--panel)`，描边 `1px solid var(--line)`，圆角 `8px`，投影 `var(--shadow-md)`，按钮 `24px × 24px` 紧凑排列。

---

## 3. 全量弹窗与浮层（Modal / Popover / Dropdown）统一精修

将 Bots 模块内所有浮层收敛为 **3 级标准壳体**，彻底消除圆角、阴影、层级与按钮风格割裂：

| 浮层级别 | 适用组件 | 圆角 | 边框与底色 | 阴影与层级 | 关闭交互 |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **L1：轻量下拉 / 候选弹层** | 统一新建菜单、`@` 提及候选、模型选择下拉 | `10px` | `var(--panel)` + `1px solid var(--line-2)` | `var(--shadow-md)`，`z-index: 40` | 点击外部 / `Esc` / 选中即关 |
| **L2：功能 Popover** | 历史会话切换 Popover（`320px`） | `12px` | `var(--panel)` + `1px solid var(--line-2)` | `var(--shadow-md)`，`z-index: 40` | 点击外部 / `Esc` |
| **L3：居中 Modal** | 新建群聊弹窗、管理成员弹窗、删除/清空二次确认弹窗 | `12px` | `var(--panel)` + `1px solid var(--line-2)`，遮罩 `var(--overlay-bg)` | `0 16px 48px rgba(0,0,0,0.45)`（亮色 `0.14`），`z-index: 60`（确认窗 `80`） | `Esc` 分层关闭 + 点击遮罩关闭 |

### 关键细节精修点
1. **防溢出与防截断**：所有下拉菜单与 Popover 必须设置 `max-height` + `overflow-y: auto` + 细滚动条，且贴近视口边缘时自动限制在容器安全区内，避免底部按钮被裁切。
2. **`@` 提及候选弹层**：宽 `260px`，每项高 `36px`，左侧 `22px` 头像 + 名称 + 右侧极简角色简介截断；键盘 `↑/↓` 选中项使用 `var(--panel-2)` 底 + 左侧 `2px solid var(--accent)`。
3. **弹窗头部与底部操作栏统一**：
   - 头部高 `48px`，内边距 `0 20px`，标题 `15px` 加粗 `var(--text)` + 右侧 `28px` 幽灵 `✕` 按钮；
   - 底部高 `56px`，内边距 `0 20px`，右对齐按钮组（`gap: 8px`）：次按钮为幽灵/描边态，主按钮统一使用 `var(--accent)` + `var(--accent-ink)`（危险确认弹窗使用 `var(--danger)` 实心底 + `#ffffff` 白字，高对比无刺眼荧光）。
4. **双主题对比度兜底**：所有浮层禁用半透明深黑硬编码背景，100% 走 `var(--panel)` / `var(--panel-2)` / `var(--overlay-bg)`；亮色模式下柔和投影与 `1px solid var(--line-2)` 清晰界定浮层边界。

---

## 4. 前端落地检查清单

- [ ] 群聊与私聊消息流统一 `780px` 居中留白、轮次间距与 Markdown（标题/列表/表格/代码块/引用）排版。
- [ ] 用户气泡统一右侧 `18px` 柔和圆角胶囊；Bot 消息区统一无框文档流、`BotTrajectoryBlock` 极简折叠条、引用定位脉冲高亮与 `z-index: 12` 悬浮操作条。
- [ ] 全量弹窗/Popover/下拉菜单按 L1 / L2 / L3 标准统一圆角、边框、阴影、按钮主次色与防溢出滚动。
- [ ] 暗色与亮色双主题实测对比度达标，通过 `npx tsc --noEmit`、`npx vite build` 与 `node verify-style.mjs`。
