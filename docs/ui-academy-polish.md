# 「学院（Academy）」高端创作学院视觉与交互精修规范

- **文档版本**：v1.0
- **负责人**：a 美工
- **更新日期**：2026-12-25
- **涉及文件**：[AcademyPage.tsx](file:///Users/mjy/ai-comic-drama/src/academy/AcademyPage.tsx)、[AcademyChapterDetail.tsx](file:///Users/mjy/ai-comic-drama/src/academy/AcademyChapterDetail.tsx)、[AcademyAdminModals.tsx](file:///Users/mjy/ai-comic-drama/src/academy/AcademyAdminModals.tsx)、[academy.css](file:///Users/mjy/ai-comic-drama/src/academy/academy.css)
- **主题基线**：100% 沿用 [ui-chatgpt-theme-system.md](file:///Users/mjy/ai-comic-drama/docs/ui-chatgpt-theme-system.md) 的 ChatGPT Dark / Light 语义 Token（零硬编码色值），改动后通过 `node verify-style.mjs`。

---

## 1. 顶部课程激励横幅（Hero Banner）精修

将顶部从“普通工具条”升级为克制、有呼吸感的**创作学院头图横幅**（底色 `var(--panel)`，下描边 `1px solid var(--line)`，内边距 `18px 24px`）：

```text
┌────────────────────────────────────────────────────────────────────────────┐
│ [免费学习]  AI 漫剧创作全流程实战课  [切换课程 ▾]   ┌───────────────────────┐ │
│ 从视觉一致性、配音台词到深度动作与 3D 导演台         │ 进度 3/7  [████░░░░] │ │
│                                                    │ ⏱ 剩余 28 天 · 🏆+1积分 │ │
│                                                    └───────────────────────┘ │
└────────────────────────────────────────────────────────────────────────────┘
```

- **左侧（课程身份区）**：
  - 顶部轻胶囊：`0 费用免费学`（`var(--accent-dim)` 底 + `var(--accent)` 字，`11px`）+ 多课程切换下拉（仅 ≥2 门课时展示）+ 管理员专属轻量 `编辑课程` 按钮。
  - 主标题：`18px` 加粗 `var(--text)`，副描述：`12.5px` `var(--text-2)` 单行/双行克制呈现。
- **右侧（一体化激励进度卡，宽 `300px`，底 `var(--bg-2)`，描边 `1px solid var(--line)`，圆角 `10px`，内边距 `10px 14px`）**：
  - **未报名态**：展示 `学完全部 7 章 · 奖励 1 积分`（`var(--warn)` 勋章图标）+ 全宽 `var(--btn-primary-bg)` 高对比主按钮 **`免费报名开始学习`**。
  - **学习中态**：上行展示 `学习进度 3 / 7`（`--font-mono`）+ `4px` 圆角细进度条（填充 `var(--accent)`）；下行展示 `⏱ 剩余 28 天`（`< 5 天` 切 `var(--warn)`）+ `🏆 完课奖 1 积分` 勋章。
  - **已领奖态**：进度条切 `var(--ok)`，勋章变为 `✓ 已完课 · +1 积分已入账`（`var(--ok)` dim 底）。
  - **超时退订态**：柔和 `var(--warn)` 提示条 `30 天学习期已结束，进度已重置` + **`重新免费报名`** 按钮。

---

## 2. 左右双栏阅读体验精修

### 2.1 左侧 7 大章节目录（宽 `272px`，底 `var(--bg-2)`，右描边 `1px solid var(--line)`）
- **去卡片化扁平行**：去掉每章厚重边框，改为 `padding: 10px 12px`、圆角 `8px`、间距 `4px` 的紧凑列表行。
- **三列信息结构**：
  1. **章节序号**：`01`–`07`（`--font-mono` `11.5px` `var(--muted)`，选中态提亮至 `var(--accent)`）。
  2. **章节标题**：`13px` `font-weight: 500` `var(--text)`，最多 2 行截断。
  3. **右侧完成打勾圆章（`20px × 20px`）**：未完成为空心细圆环 `1px solid var(--line-2)`；已完成切 `var(--ok)` 实心圆 + 白色 `✓`（带 `200ms` 轻弹缩放微动效，适配 `prefers-reduced-motion`）。
- **选中态**：底色 `var(--panel-2)` + 左侧 `2.5px` `var(--accent)` 细强调条（`aria-current="true"`）。

### 2.2 右侧 6 区块详情（杂志级阅读流，`max-width: 820px` 居中，`padding: 24px 32px 48px`）
区块间统一 `gap: 24px`，形成清晰舒适的阅读节律：

1. **头部打卡栏**：
   - 左侧：`第 {N} 章`（`--font-mono` `12px` `var(--accent)`）+ 章节主标题（`20px` 加粗 `var(--text)`）。
   - 右侧：**`标记本节完成`** 主按钮（已打卡切为 `✓ 本节已完成` `var(--ok)` 柔和徽章）；管理员额外展示 `编辑本节` 轻量按钮。
   - **防刷校验引导条（条件展示）**：触发 `400 creation_required` 时，在头部下方平滑展开柔和提示条（底 `var(--panel)`，左 `3px solid var(--warn)`）：`完成打勾需先在平台真实生成至少 1 张图片或 1 个视频`，右侧附 **`前往创作 ↗`** 快捷按钮。
2. **课程正文介绍**：`14.5px`、`line-height: 1.75`、`color: var(--text)`，段落间距 `12px`，自然通透无外框压迫。
3. **可复制 Prompt 代码块**：
   - 容器底色 `var(--code-bg)`，描边 `1px solid var(--line)`，圆角 `10px`，`overflow: hidden`。
   - 顶栏（高 `34px`，底 `var(--panel)`，下描边 `1px solid var(--line)`）：左侧 `PROMPT` 等宽标签 + 右侧 **`一键复制`** 按钮（复制后切 `✓ 已复制` `var(--ok)` 保持 `1.5s`）。
   - 正文：`--font-mono` `13px`，`line-height: 1.6`，`padding: 14px 16px`，`color: var(--code-fg)`。
4. **成品展示区（图 / 音 / 视频）**：
   - 媒体容器统一 `border-radius: 10px`，底色 `var(--panel)`，描边 `1px solid var(--line)`；图片支持点击灯箱放大，音频/视频使用圆角原生控件并附简短说明标题。
5. **正例 vs 反例双栏对比卡片**：
   - 等宽双列 `grid-template-columns: repeat(2, minmax(0, 1fr))`（`< 760px` 折单列），间距 `14px`。
   - **正例卡**：底色 `var(--panel)`，圆角 `10px`，顶部 `2px solid var(--ok)` 强调边，左上 `✓ 正例示范`（`var(--ok)` dim 胶囊），下方清晰展示对比要点与媒体。
   - **反例卡**：顶部 `2px solid var(--danger)` 强调边，左上 `✕ 反例避坑`（`var(--danger)` dim 胶囊），一眼形成强烈教学对照。
6. **底部实战案例画廊**：
   - 区块标题 `实战案例参考` + 卡片列表（每张案例卡底色 `var(--panel)`，圆角 `10px`，描边 `1px solid var(--line)`，内边距 `16px`）：
   - 清晰分区展示 **成品视频/图** + **参考图缩略条**（`56px` 圆角缩略图）+ **参考音频条** + **可折叠/一键复制的案例 Prompt**。

---

## 3. 管理员编辑弹窗对齐（`AcademyAdminModals.tsx`）

- 严格对齐全站 **L3 标准 Modal 壳体**：圆角 `12px`、底色 `var(--panel)`、描边 `1px solid var(--line-2)`、遮罩 `var(--overlay-bg)`、`z-index: 60`（删除二次确认弹窗 `z-index: 80`）、支持 `Esc` 关闭。
- 头部高 `48px`、底部操作栏高 `56px`（右对齐次按钮 + `var(--accent)` 主按钮）；表单输入框统一高 `32px`、圆角 `7px`、聚焦 `var(--focus-ring)`。

---

## 4. 前端落地检查清单

- [ ] 顶部升级为「左课程身份 + 右一体化激励进度卡」Hero Banner（含 0 费用徽标、倒计时、进度条与 `+1 积分` 勋章）。
- [ ] 左侧 `272px` 章节目录去重卡片化，补齐 `01–07` 等宽序号、左侧 `2.5px` 选中强调条与完成打勾微动效。
- [ ] 右侧 `820px` 杂志级 6 区块详情：Prompt 代码块顶栏复制、正例(`--ok`) vs 反例(`--danger`)顶边双栏对比卡、实战案例画廊与防刷校验引导条。
- [ ] 管理员弹窗对齐全站 L3 标准壳体，100% 语义 Token 兼容暗/亮双主题，通过 `npx tsc --noEmit`、`npx vite build` 与 `node verify-style.mjs`。
