# 项目概览页（Overview）高端视觉与交互精修规范

- **文档版本**：v1.0
- **负责人**：a 美工
- **更新日期**：2026-12-27
- **涉及文件**：[OverviewPage.tsx](file:///Users/mjy/ai-comic-drama/src/shell/OverviewPage.tsx)、[overviewPage.css](file:///Users/mjy/ai-comic-drama/src/shell/overviewPage.css)
- **主题基线**：100% 复用全站 ChatGPT Dark / Light 语义 CSS Token（`--bg / --bg-2 / --panel / --panel-2 / --line / --line-2 / --text / --text-2 / --muted / --accent / --btn-primary-bg / --ok / --warn / --danger`），**严禁硬编码色值**，改动后通过 `node verify-style.mjs`。

---

## 1. 视觉定调与空间呼吸感

彻底摆脱「普通后台表单 + 边框堆砌卡片」感，向 **AI 影视创作指挥台（Linear / Vercel / Cinema Studio 级极简秩序）** 靠拢：
- **画布与留白**：居中内容列 `max-width: 1120px; margin: 0 auto; padding: 28px 32px 56px;`；4 大区块间采用宽裕纵向节律 `gap: 28px`（区块内部紧、区块之间松）。
- **降噪减框**：减少多余的双层嵌套边框；靠**表面层级对比**（`--bg` 主画布 vs `--panel` 轻卡片）与**字号/字重反差**建立视觉重心，而非到处画 `1px` 格子线。
- **数字张力**：所有镜头数、完成率、分集号、时长、步骤编号一律 `--font-mono` + `font-variant-numeric: tabular-nums`。

---

## 2. 四大区块精修细节

### 2.1 顶部 Hero 指挥台（视觉焦点第一层）
```text
┌────────────────────────────────────────────────────────────────────────────┐
│ [进行中]  项目名称（24px 加粗）               [ 导入剧本 ]  [ ▶ 进入第 1 集画布 ] │
│ 共 3 集 · 48 镜 · 预计总时长 02:40                                          │
│                                                                            │
│ 制作总进度  62%                                    出图 38/48 · 出视频 22/48 │
│ ██████████████████████░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░ │
└────────────────────────────────────────────────────────────────────────────┘
```
- **容器**：无厚重背景框或仅用极轻底色 `var(--panel)` + `border-radius: 14px` + `padding: 22px 26px` + `1px solid var(--line)`，视觉沉稳不喧宾夺主。
- **标题与元数据**：项目名提升至 `22px–24px`（`font-weight: 650`，`letter-spacing: -0.02em`），前置状态轻徽标；副行用 `12.5px` `--font-mono` `var(--muted)` 单行汇总集数、镜数、总时长。
- **主次 CTA 鲜明对比**：
  - 主按钮 **`进入第 {N} 集画布`** 采用高对比 `var(--btn-primary-bg)` + `var(--btn-primary-ink)`（高 `36px`，圆角 `9px`，`padding: 0 16px`）；
  - 次按钮 **`导入剧本`** 采用极简轮廓按钮（`var(--panel-2)` 底 + `1px solid var(--line-2)`），不与主按钮争抢焦点。
- **双层制作进度条**：轨道高 `6px`（`border-radius: 999px`，底 `var(--panel-2)`），底层 `var(--accent-dim)` / `var(--accent)` 表示出图进度，上层叠加 `var(--ok)` 表示成片视频进度，右侧以等宽数字标注 `出图 X/Y · 视频 Z/Y`。

### 2.2 6 张核心资产进度卡（数字张力 + 轻交互）
- **栅格**：`repeat(6, minmax(0, 1fr))`（`< 1100px` 切 3 列，`< 680px` 切 2 列），`gap: 12px`。
- **卡片精修**：
  - 底色 `var(--panel)`，圆角 `10px`，内边距 `14px 16px`，描边 `1px solid var(--line)`；
  - **数字视觉张力**：大号指标数字提升至 `24px`（`--font-mono` 加粗 `var(--text)`，`line-height: 1.1`），上方配 `12px` 图标 + 指标名（`var(--muted)`），下方 1 行轻进度/缺项提示（如 `缺 2 角色三视图` 用 `var(--warn)`，已齐用 `var(--ok)`）。
  - **Hover 微交互**：描边轻提至 `var(--line-2)` + 极轻微上浮 `transform: translateY(-1px)`，右上角隐现 `13px` `ArrowUpRight` 箭头提示可点击直达。

### 2.3 6 步漫剧制作工作流（优雅动线 + 去杂乱边框）
- **栅格**：`3 × 2` 网格（`< 900px` 切 2 列），`gap: 14px`。
- **去重框化与编号质感**：
  - 每步卡片底色 `var(--bg-2)`（与主画布形成细腻层次），圆角 `12px`，内边距 `16px 18px`，描边 `1px solid var(--line)`；
  - **当前活跃步（`status === 'active'`）**：描边切换为 `rgba(16,163,127,0.45)`（或 `var(--accent)`）+ 左上角步骤序号 `01`–`06`（`--font-mono` `12px` 加粗 `var(--accent)`），视觉上自然引导下一步该做什么；
  - **已完成步（`done`）**：序号旁带 `✓`（`var(--ok)`），整体保持低饱和克制；
  - **底部入口**：去掉厚重按钮框，改为极简文字链 `进入角色库 →`（默认 `var(--text-2)`，卡片 hover 时提亮至 `var(--accent)` 且箭头右移 `2px`）。

### 2.4 底部双栏（分集进度列表 + 智能下一步 & 学院速查）
- **比例**：`grid-template-columns: minmax(0, 1.35fr) minmax(0, 1fr)`（`< 960px` 折单列），`gap: 20px`。
- **左栏（分集进度行，极简扁平列表）**：
  - 外层统一单张 `var(--panel)` 容器（圆角 `12px`），内部每集为 `52px` 扁平行（行间 `1px solid var(--line)` 细线分隔，hover 切 `var(--panel-2)`）：
  - 左侧 `EP 01` 等宽徽标 + 分集标题 + 镜数；右侧 `84px` 迷你进度条 + 百分比（`--font-mono`）+ `→` 箭头，点击直达该集画布。
- **右栏（智能下一步 + 学院速查，上下双卡统一风格）**：
  - **智能下一步卡**：顶部 `2px solid var(--accent)` 极细强调边，突出 1 句核心建议 + 1 个主行动按钮，避免信息过载；
  - **学院实战速查卡**：与左栏同源 `var(--panel)` 容器，内部 2–3 条紧凑推荐教程行（课程标签胶囊 + 标题 + `↗` 图标），点击直达对应学院章节。

---

## 3. 前端落地检查清单

- [ ] 容器统一 `max-width: 1120px` + `gap: 28px` 区块留白，4 大区块视觉层次分明、无双层嵌套杂乱边框。
- [ ] Hero 指挥台升级 `24px` 标题、双层进度条与高对比主次 CTA；6 张指标卡升级 `24px` 等宽数字与 hover 微浮 + 箭头显露。
- [ ] 6 步工作流卡片去按钮重框，强化 `active` 步引导与文字链箭头微动效；底部双栏统一 `var(--panel)` 扁平列表与强调卡风格。
- [ ] 100% 复用 ChatGPT Dark / Light 语义 Token（零硬编码色值），通过 `npx tsc --noEmit`、`npx vite build` 与 `node verify-style.mjs`。
