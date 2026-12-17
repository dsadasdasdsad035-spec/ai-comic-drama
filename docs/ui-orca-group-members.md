# Bots 群聊右侧群成员栏对标 Orca 样式规范

- **文档版本**：v1.0
- **负责人**：a 美工
- **更新日期**：2026-12-17
- **涉及文件**：[BotGroupChat.tsx](file:///Users/mjy/ai-comic-drama/src/bots/BotGroupChat.tsx)、[botP2.css](file:///Users/mjy/ai-comic-drama/src/bots/botP2.css)
- **主题基线**：100% 沿用 [ui-chatgpt-theme-system.md](file:///Users/mjy/ai-comic-drama/docs/ui-chatgpt-theme-system.md) 的 ChatGPT Dark / Light 语义 Token（零硬编码颜色），改动后通过 `node verify-style.mjs`。

---

## 1. 设计目标：从“卡片堆叠”收敛为“Orca 极简通透列表”

- **去掉厚重卡片外框**：右侧成员栏不再给每个成员套独立背景卡片和圆角边框，改为紧贴 `var(--bg-2)` 侧栏底色的极简扁平行列表，与左侧统一会话列表、中间 Orca 无框阅读流保持视觉节奏高度一致。
- **操作零常驻噪音**：`@Ta`、暂停/恢复、移出按钮默认隐藏，仅在行悬停（`:hover` / `:focus-within`）时优雅浮现；唯独**正在干活中的单 Bot `停止` 按钮**常驻轻显，确保随时可一键急停。

---

## 2. 侧栏外壳与克制头部

```text
┌──────────────────────────────┐
│ 群成员 · 5          [＋] [»] │  ← 头部 (48px，对齐群聊顶栏)
├──────────────────────────────┤
│  [A]● a 项目经理  群主        │  ← 极简行 (高 48px，无卡片边框)
│       空闲                    │
│                              │
│  [B]● a 后端工程师      [■]  │  ← 运行态：常驻极简停止按钮
│       正在调用 tool_exec…     │
│                              │
│  [C]○ a 美工    [@][⏸][×]    │  ← hover 态：浮现微图标操作组
│       已暂停                  │
└──────────────────────────────┘
```

- **容器外壳**：宽度 `256px`（与左侧 `240px` 呼应），背景 `var(--bg-2)`（暗色 `#171717` / 亮色 `#f9f9f9`），左侧极细分隔线 `1px solid var(--line)`，展开/收起过渡 `var(--dur-base) var(--ease)`。
- **头部（高 `48px`，与中间群聊顶栏严丝合缝对齐，下描边 `1px solid var(--line)`，内边距 `0 12px 0 14px`）**：
  - **左侧**：标题 `群成员`（`13px` 加粗 `var(--text)`）+ 等宽计数 `· {N}`（`--font-mono` `11.5px` `var(--muted)`），若有人干活可附极简 `· {M} 工作中`（`var(--accent)`）。
  - **右侧**：两个 `26px × 26px` 幽灵图标按钮（`+` 打开管理成员弹窗、`»` 收起右侧栏），无边框，hover 切 `var(--panel-2)`。

---

## 3. 极简成员行规范（对标 Orca `BotRowActivityLine`）

- **列表容器**：`padding: 8px 8px; display: flex; flex-direction: column; gap: 2px;`（紧凑呼吸，无冗余外边距）。
- **单行结构（`.orca-member-row`）**：
  - `display: flex; align-items: center; gap: 10px; min-height: 46px; padding: 6px 8px; border-radius: 8px; background: transparent; border: none; transition: background var(--dur-fast) var(--ease);`
  - **悬停态**：`background: var(--panel-2)`（极轻底色反馈，无硬边框）。
  - **暂停态**：整行头像与名称微降不透明度（`opacity: 0.62`），悬停恢复 `1.0` 便于点击恢复。
- **三列排布**：
  1. **左侧头像 + 底部状态微点（`28px × 28px`）**：
     - 圆形或 `8px` 圆角角色色标头像（`font-size: 12px` 加粗）。
     - 右下角叠加 `8px` 状态圆点（带 `2px solid var(--bg-2)` 镂空描边防粘连）：
       - 干活中：`var(--accent)` + 轻呼吸脉冲（适配 `prefers-reduced-motion`）
       - 待决策：`var(--warn)`
       - 已暂停：`var(--muted)` 空心/斜杠点
       - 空闲：`var(--ok)` 或极淡 `var(--line-2)`
  2. **中间双行信息（`flex: 1; min-width: 0`）**：
     - **第一行**：成员名（`13px` `font-weight: 500` `var(--text)`，单行截断）+ 条件徽标：
       - 群主：极轻胶囊 `群主`（`10px`，`var(--accent-dim)` 底 + `var(--accent)` 字，高 `16px`）
       - 已暂停：极轻胶囊 `已暂停`（`10px`，`var(--panel)` 底 + `var(--muted)` 字）
     - **第二行（单行 `BotRowActivityLine` 活动摘要）**：
       - `11.5px`，单行截断 `ellipsis`；干活中用 `var(--accent)` 显示当前工具/步骤摘要（可点击钻取流式气泡或 Item 详情），待决策用 `var(--warn)`，空闲/暂停用 `var(--muted)`。
  3. **右侧微操作组（默认隐藏、悬停显现）**：
     - 平时 `opacity: 0; pointer-events: none;`，行 `:hover` 或 `:focus-within` 时切 `opacity: 1; pointer-events: auto;`（过渡 `var(--dur-fast)`）。
     - 仅使用 `24px × 24px` 极简图标按钮（带 `title` / `aria-label`，圆角 `6px`，透明底，hover 切 `var(--panel)`）：
       - **`@`（`@Ta`）**：点击填入 `@成员名 ` 到输入框并聚焦
       - **`⏸ / ▶`（暂停 / 恢复）**：切换成员暂停态
       - **`×`（移出）**：hover 切 `var(--danger)`，触发站内暗色二次确认
     - **例外（常驻）**：当该成员正在干活中，右侧**常驻** `24px × 24px` 红色极简停止按钮（`Square` 实心小方块，`var(--danger)`），不依赖 hover，确保随时一键单 Bot 急停。

---

## 4. 前端落地检查清单

- [ ] 去掉右侧群成员的独立卡片外框与重圆角嵌套，改为 `var(--bg-2)` 底色 + `46px` 极简扁平行列表。
- [ ] 左侧 `28px` 头像叠加右下角 `8px` 状态微点；中间名称/群主微标 + 单行 `BotRowActivityLine` 摘要。
- [ ] `@Ta` / 暂停恢复 / 移出按钮收敛为 `24px` 微图标按钮并默认隐藏、hover 浮现；运行中单 Bot `停止` 按钮常驻。
- [ ] 头部 `48px` 对齐中间群聊顶栏，100% 语义 Token 兼容 ChatGPT Dark / Light 双主题，通过 `npx tsc --noEmit`、`npx vite build` 与 `node verify-style.mjs`。
