# Bots 群聊/私聊、过滤筛选与新建私聊布局优化规范（v2，对标 Orca）

- **文档版本**：v2.0
- **负责人**：a 美工
- **更新日期**：2026-12-17
- **关联追踪项**：item:479（Bots 群聊/私聊、过滤筛选与新建私聊布局对标 Orca 优化）
- **涉及文件**：[BotGroupChat.tsx](file:///Users/mjy/ai-comic-drama/src/bots/BotGroupChat.tsx)、[BotSessionDrawer.tsx](file:///Users/mjy/ai-comic-drama/src/bots/BotSessionDrawer.tsx)、[botP2.css](file:///Users/mjy/ai-comic-drama/src/bots/botP2.css)
- **主题基线**：100% 沿用 [ui-chatgpt-theme-system.md](file:///Users/mjy/ai-comic-drama/docs/ui-chatgpt-theme-system.md) 的 ChatGPT Dark / Light 语义 Token（零硬编码颜色），改动后通过 `node verify-style.mjs`。

---

## 1. 消除私聊“双层侧栏套娃” & 统一 `48px` 顶栏

### 1.1 整体视口架构
- **彻底移除私聊内联模式下的 `260px` 二级左侧会话目录**：点击左侧 `248px` 统一栏中的任意群聊或 Bot 后，右侧主区域**仅保留单一通透主聊天视口**（群聊按需展开右侧 `256px` 成员栏，私聊全宽居中），群聊与私聊共享完全一致的 `max-width: 780px` 居中阅读流与 `OrcaComposer` 底部悬浮大输入框。

### 1.2 私聊单行 `48px` 极简顶栏规范
```text
┌────────────────────────────────────────────────────────────────────────────┐
│ [A] a 架构师  /  [ 当前 1v1 私聊 · 12 条 ▾ ]                  [＋] [🗑]     │  ← 48px
└────────────────────────────────────────────────────────────────────────────┘
```
- **外壳**：高 `48px`，背景 `var(--bg)`（或 `var(--chrome-2)`），下描边 `1px solid var(--line)`，内边距 `0 20px`，与左侧 `248px` 栏顶栏严丝合缝齐平。
- **左侧**：
  - `26px` Bot 角色色标头像 + Bot 名称（`14px` 加粗 `var(--text)`）+ 极淡斜杠 `/`（`var(--muted)`）。
  - **紧凑历史会话切换按钮（`.orca-session-picker-btn`）**：高 `28px`，`padding: 0 10px`，圆角 `8px`，默认透明底、hover 切 `var(--panel-2)`，展示当前会话标题 + 等宽条数（`--font-mono` `11.5px` `var(--muted)`）+ 下拉箭头 `▾`。
- **右侧**：仅保留 2–3 个 `28px × 28px` 幽灵图标微按钮（`+` 新建私聊、`Trash2` 清空全部会话，`title` + `aria-label` 完备），彻底移除此前挤占顶栏的 4 个过滤胶囊与文字大按钮。

---

## 2. 过滤筛选区精简重构

### 2.1 左侧 `248px` 统一栏紧凑筛选区
位于左侧 `48px` 顶栏正下方，整体占用高度控制在 `68px` 内（padding `8px 10px 6px`，`gap: 6px`），下描边 `1px solid var(--line)`：
1. **极简搜索框（高 `28px`）**：底色 `var(--panel)`，描边 `1px solid var(--line)`，圆角 `7px`，左侧 `13px` `Search` 图标，右侧输入时显露 `✕` 清除按钮；实时按群名/Bot 名/简介过滤。
2. **3 态分段胶囊（Segmented Control，高 `26px`）**：
   - 选项：`全部` | `群聊` | `私聊`（等宽三等分 `grid-template-columns: repeat(3, 1fr)`）。
   - 外壳底色 `var(--panel)`，圆角 `7px`，内边距 `2px`；激活项底色 `var(--panel-2)` + 文字 `var(--text)` 加粗 + 极轻描边 `1px solid var(--line-2)`，未激活项文字 `var(--muted)`。

### 2.2 私聊历史会话切换下拉（`BotSessionPickerPopover`）
点击私聊顶栏的「历史会话切换按钮」弹出（紧贴按钮下方左对齐，`z-index: 40`）：
- **尺寸**：宽 `320px`，最大高 `420px`，背景 `var(--panel)`，描边 `1px solid var(--line-2)`，圆角 `10px`，投影 `var(--shadow-md)`，支持 `Esc` 与点击外部关闭。
- **顶部筛选行（收口原顶栏 4 胶囊）**：极简 4 态小胶囊 `全部 / 私聊 / 群聊 / 委派`（高 `24px`，`padding: 6px 8px`，下描边 `1px solid var(--line)`）。
- **历史会话列表**：复用三类双通道微标（`私聊 / 群聊 / 委派`）+ 标题 + 单行摘要 + 等宽条数/相对时间，行尾悬停显现 `22px` 删除图标微按钮（站内二次确认）；点选任意项立即切换主聊天区内容并收起弹层。

---

## 3. 统一新建入口与左侧清晰分组（对标 `BotSidebarNewMenu`）

### 3.1 左侧顶栏 `+` 统一新建下拉菜单
点击左侧 `48px` 顶栏右侧的 `28px × 28px` `+` 按钮，弹出极简菜单（宽 `200px`，`z-index: 40`，底 `var(--panel)`，描边 `1px solid var(--line-2)`，圆角 `10px`，投影 `var(--shadow-md)`，`padding: 4px`）：
- **菜单项 1**：`MessagesSquare` 图标 + **`新建群聊`**（点击打开新建群聊弹窗）。
- **菜单项 2**：`MessageSquarePlus` 图标 + **`新建私聊`**（展开二级轻量 Bot 选择列表，或点击后切换菜单内容为「选择要私聊的机器人」搜索列表，点选某 Bot 立即归档/新建 1v1 私聊并选中进入）。

### 3.2 左侧列表 `11px` 分组标题与 Bot 行悬停快速 `+`
- **分组标题**：在 `全部` 筛选态下，使用极简 `11px` 分组头区分 **`群聊`** 与 **`私聊 / 机器人`**（`padding: 10px 10px 4px`，`font-weight: 600`，`color: var(--muted)`，无背景无边框，清晰隔开两类会话）。
- **Bot 行悬停原位浮现 `+`（快速新建私聊）**：
  - 默认态行尾显示相对时间或会话数（`--font-mono` `11px` `var(--muted)`）；
  - 行 `:hover` / `:focus-within` 时原位淡出时间，浮现 `24px × 24px` 幽灵图标微按钮 **`+`**（`title="与该 Bot 新建私聊"`，点击直接创建新 1v1 私聊并切换主视口），与群聊行悬停浮现删除微按钮保持完全一致的交互语言。

---

## 4. 前端落地检查清单

- [ ] 私聊内联模式彻底移除 `260px` 二级侧栏，改为单行 `48px` 顶栏 + 历史会话切换 Popover（内含 4 态筛选与历史列表）。
- [ ] 左侧 `248px` 栏顶栏下方新增紧凑搜索框 + `26px` 高 `全部 / 群聊 / 私聊` 3 态分段胶囊，列表使用 `11px` 分组标题。
- [ ] 左侧顶栏 `+` 升级为统一新建下拉菜单（新建群聊 + 新建私聊选 Bot），Bot 行悬停原位浮现 `+` 快速新建私聊。
- [ ] 100% 沿用 ChatGPT Dark / Light 语义 Token，通过 `npx tsc --noEmit`、`npx vite build` 与 `node verify-style.mjs`。
