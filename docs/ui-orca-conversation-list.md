# Bots 群聊左侧会话列表对标 Orca 样式规范

- **文档版本**：v1.0
- **负责人**：a 美工
- **更新日期**：2026-12-17
- **涉及文件**：[BotGroupChat.tsx](file:///Users/mjy/ai-comic-drama/src/bots/BotGroupChat.tsx)、[botP2.css](file:///Users/mjy/ai-comic-drama/src/bots/botP2.css)
- **主题基线**：100% 沿用 [ui-chatgpt-theme-system.md](file:///Users/mjy/ai-comic-drama/docs/ui-chatgpt-theme-system.md) 的 ChatGPT Dark / Light 语义 Token（零硬编码颜色），与中间 [ui-orca-chat-frame.md](file:///Users/mjy/ai-comic-drama/docs/ui-orca-chat-frame.md) 和右侧 [ui-orca-group-members.md](file:///Users/mjy/ai-comic-drama/docs/ui-orca-group-members.md) 实现三栏完全统一，改动后通过 `node verify-style.mjs`。

---

## 1. 三栏齐平的外壳与极简顶栏

```text
┌──────────────────────────┐
│ 会话             [＋]    │  ← 顶栏 (48px，与中/右栏严丝合缝齐平)
├──────────────────────────┤
│ ▌ [群] 实验局 1 号群  2m  │  ← 选中态：柔和底色 + 2px 左强调
│        5 成员 · 刚刚活跃  │
│                          │
│   [A]● a 项目经理    5m  │  ← 成员会话：28px 头像 + 状态微点
│        3 条会话           │
│                          │
│   [B]● a 后端工程师  [🗑] │  ← hover 态：轻底色 + 浮现删除微钮
│        正在调用工具…      │
└──────────────────────────┘
```

- **容器外壳**：宽度 `248px`（与右侧 `256px` 视觉对称平衡），背景 `var(--bg-2)`（暗色 `#171717` / 亮色 `#f9f9f9`），右侧极细分隔线 `1px solid var(--line)`。
- **顶部栏（高 `48px`，严丝合缝对齐中间群聊顶栏与右侧成员栏顶栏，下描边 `1px solid var(--line)`，内边距 `0 12px 0 16px`）**：
  - **左侧**：极简标题 `会话`（`13.5px` 加粗 `var(--text)`）+ 可选等宽总数（`--font-mono` `11.5px` `var(--muted)`）。
  - **右侧**：`28px × 28px` 幽灵图标按钮 `+`（`Plus`，`title="新建群聊"`，`aria-label="新建群聊"`），默认透明底、hover 切 `var(--panel-2)`，去掉厚重带文字边框按钮，释放顶栏呼吸感。

---

## 2. 去重卡片化：极简扁平会话列表行

- **列表容器**：`padding: 8px; display: flex; flex-direction: column; gap: 2px; overflow-y: auto;`。
- **单行基础样式（`.orca-conv-row`）**：
  - `position: relative; display: flex; align-items: center; gap: 10px; min-height: 48px; padding: 7px 10px; border-radius: 8px; background: transparent; border: none; cursor: pointer; transition: background var(--dur-fast) var(--ease);`
  - **悬停态（`:hover`）**：`background: var(--panel-2)`（极轻底色反馈，无外框）。
  - **选中态（`.is-active` / `aria-current="true"`）**：
    - 底色 `var(--panel-2)`（或极轻 `var(--accent-dim)`），文字提亮至 `var(--text)` 加粗；
    - 左侧 `::before` 极细圆角强调条（宽 `2.5px`，高 `20px`，垂直居中，`left: 2px`，`border-radius: 999px`，`background: var(--accent)`），克制优雅不突兀。

---

## 3. 群聊 vs 成员会话辨识与双行信息层级

每条会话行采用统一三列排版，彻底消除“两种点击/两种样式”的割裂感：

1. **左侧视觉锚点（`28px × 28px`）**：
   - **群聊会话**：`28px × 28px` 圆角 `8px` 轻容器（底 `var(--panel)`，内嵌 `MessagesSquare` `14px` 图标或双色微叠层圆点，右下角可带活跃绿/蓝微点）。
   - **成员会话（单 Bot）**：`28px × 28px` 角色哈希色标头像（与右侧成员栏完全同源），右下角叠加 `8px` 状态微点（带 `2px solid var(--bg-2)` 镂空描边：干活中 `var(--accent)` 脉冲 / 待决策 `var(--warn)` / 暂停 `var(--muted)` / 空闲 `var(--ok)`）。
2. **中间双行信息（`flex: 1; min-width: 0`）**：
   - **第一行**：会话名称（`13px` `font-weight: 500` `var(--text)`，单行截断 `ellipsis`）+ 极轻类型标识（仅在需要区分时，群聊可省略冗余“群”大胶囊、靠图标自然区分，或保留 `10px` 极淡微标）。
   - **第二行（单行轻量摘要）**：`11.5px` `var(--muted)` 单行截断：
     - 群聊：`{N} 成员 · {最近摘要或相对时间}`；
     - 成员会话：干活中用 `var(--accent)` 显示当前活动摘要，空闲显示 `{N} 条会话`（`--font-mono`）或最近活跃摘要。
3. **右侧时间与悬停删除微钮**：
   - **默认态**：右上对齐显示极简相对时间（如 `2m`、`1h`，`--font-mono` `11px` `var(--muted)`）。
   - **悬停态（群聊行）**：相对时间平滑淡出，原位浮现 `24px × 24px` 极简删除图标按钮（`Trash2`，默认 `var(--muted)`，hover 切 `var(--danger)` + 轻红底，点击弹出站内二次确认弹窗）；成员会话不显示删除群按钮，保持纯粹。

---

## 4. 空态与无障碍细节

- **空态**：无任何群聊时，在列表顶部留白区展示极简虚线引导块（`暂无群聊` + 轻量 `+ 新建群聊` 链接按钮），不喧宾夺主。
- **键盘与无障碍**：列表行支持 `Tab` / `Enter` 切换，聚焦严格显示 `var(--focus-ring)`；所有呼吸动画包裹 `prefers-reduced-motion: reduce`。

---

## 5. 前端落地检查清单

- [ ] 左侧栏顶栏严格对齐 `48px` 高（极简 `会话` 标题 + `28px` `+` 图标微按钮），与中/右栏三栏齐平。
- [ ] 彻底去掉会话项厚重外框，改为 `var(--bg-2)` 上的 `48px` 极简扁平圆角行 + 选中态左侧 `2.5px` 细强调条。
- [ ] 统一 `28px` 群图标 / Bot 角色头像（带状态微点）、双行名称与单行摘要、默认显示等宽相对时间、群聊悬停原位浮现删除微钮。
- [ ] 100% 语义 Token 兼容 ChatGPT Dark / Light 双主题，通过 `npx tsc --noEmit`、`npx vite build` 与 `node verify-style.mjs`。
