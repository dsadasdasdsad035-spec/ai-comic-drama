# 全局 ChatGPT 风格双主题（Dark / Light）Token 与切换规范

- **文档版本**：v1.0
- **负责人**：a 美工
- **更新日期**：2026-12-16
- **关联追踪项**：item:436（全局主题系统升级：对标 ChatGPT 暗色/亮色双主题 + 全局一键主题切换）
- **涉及文件**：[theme.tsx](file:///Users/mjy/ai-comic-drama/src/theme.tsx)、[ThemeToggle.tsx](file:///Users/mjy/ai-comic-drama/src/ThemeToggle.tsx)、[theme.css](file:///Users/mjy/ai-comic-drama/src/theme.css)、[botP2.css](file:///Users/mjy/ai-comic-drama/src/bots/botP2.css)、[knowledge.css](file:///Users/mjy/ai-comic-drama/src/knowledge/knowledge.css)、[billing.css](file:///Users/mjy/ai-comic-drama/src/billing/billing.css)、[userBilling.css](file:///Users/mjy/ai-comic-drama/src/billing/userBilling.css)、[index.html](file:///Users/mjy/ai-comic-drama/index.html)

---

## 1. 升级目标与兼容策略

将全站视觉语言从冷蓝深黑（Cinema Dark）升级为 **ChatGPT 现代中性灰（Neutral Charcoal & Pure White）** 双主题体系：
- **属性兼容**：无缝沿用既有 `document.documentElement.dataset.theme`（`night` = 暗色 / `day` = 亮色），选择器同时兼容 `:root, [data-theme="night"], [data-theme="dark"]` 与 `[data-theme="day"], [data-theme="light"]`，不破坏既有代码与测试脚本。
- **硬性红线**：所有 Token 必须写**字面值**，严禁 `--x: var(--x)` 自引用；全站所有文字对所在背景对比度 ≥ WCAG AA（`≥ 4.5:1`），改动完成后通过 `node verify-style.mjs` 复验。

---

## 2. ChatGPT 暗色 & 亮色完整 Token 映射表

### 2.1 核心表面、上沿、描边与文字 Token（`src/theme.css`）

| Token | 暗色（`night` / 默认，对标 ChatGPT Dark） | 亮色（`day`，对标 ChatGPT Light） | 用途 |
| :--- | :--- | :--- | :--- |
| `--bg` | `#212121` | `#ffffff` | 主画布 / 聊天流主背景 |
| `--bg-2` | `#171717` | `#f9f9f9` | 侧边栏 / 左侧会话列表 / 次级底 |
| `--panel` | `#2a2a2a` | `#f4f4f4` | 卡片 / 面板 / 抽屉表面 |
| `--panel-2` | `#2f2f2f` | `#ececec` | 输入框 / 浮层顶栏 / 悬浮强调面 |
| `--chrome-1` | `#171717` | `#f9f9f9` | 顶部全局导航带 |
| `--chrome-2` | `#212121` | `#ffffff` | 视图上下文带（Bots / 知识库 / 计费顶栏） |
| `--chrome-line` | `#2f2f2f` | `#e5e5e5` | 顶栏下边界与带内分隔线 |
| `--line` | `#303030` | `#e5e5e5` | 静态柔和微边框 |
| `--line-2` | `#424242` | `#d1d5db` | 悬浮 / 激活 / 输入框边框 |
| `--text` | `#ececec` | `#0d0d0d` | 主文字（对比度 > 13:1） |
| `--text-2` | `#b4b4b4` | `#5d5d5d` | 次级文字 / 正文说明 |
| `--muted` | `#8e8e8e` | `#6e6e80` | 辅助文字 / 时间戳（下限 ≥ 4.8:1） |

### 2.2 品牌强调色、主按钮与语义色 Token

| Token | 暗色（`night`） | 亮色（`day`） | 用途 |
| :--- | :--- | :--- | :--- |
| `--accent` | `#10a37f` | `#10a37f` | 品牌强调色（ChatGPT 标志性克制绿） |
| `--accent-hover` | `#1ab38c` | `#0d8f6f` | 强调色悬浮态 |
| `--accent-dim` | `rgba(16, 163, 127, 0.14)` | `rgba(16, 163, 127, 0.10)` | 激活态胶囊 / 选中背景 |
| `--accent-ink` | `#ffffff` | `#ffffff` | `--accent` 主按钮上的文字 |
| `--btn-primary-bg` | `#ececec` | `#0d0d0d` | ChatGPT 标志性高对比黑白主按钮（发送/创建） |
| `--btn-primary-ink` | `#0d0d0d` | `#ffffff` | 黑白主按钮文字 |
| `--ok` | `#22c55e` | `#15803d` | 成功 / 在线 / 记忆开 / 正毛利 |
| `--warn` | `#f59e0b` | `#b45309` | Needs You / 低余额 / 警告 |
| `--danger` | `#ef4444` | `#dc2626` | 失败 / 删除 / 余额不足 |
| `--code-bg` | `#171717` | `#f4f4f4` | 代码块 / 等宽胶囊背景 |
| `--code-fg` | `#ececec` | `#1f2937` | 代码块文字 |
| `--overlay-bg` | `rgba(0, 0, 0, 0.65)` | `rgba(0, 0, 0, 0.38)` | 弹窗 / 抽屉遮罩层 |
| `--shadow-md` | `0 8px 28px rgba(0, 0, 0, 0.45)` | `0 8px 24px rgba(0, 0, 0, 0.08)` | 下拉浮层 / 弹窗投影 |
| `--focus-ring` | `0 0 0 2px rgba(16, 163, 127, 0.45)` | `0 0 0 2px rgba(16, 163, 127, 0.35)` | 键盘聚焦环 |

### 2.3 画布 JS 色板同步（`src/theme.tsx` → `THEME_COLORS`）
React Flow / Konva 不读 CSS 变量，同步更新 `THEME_COLORS` 为中性灰：
- `night`：`canvasDot: '#333333'`、`minimapBg: '#171717'`、`minimapNode: '#3a3a3a'`、`minimapMask: 'rgba(15,15,15,0.72)'`、`konvaBlank: '#171717'`、`edgeCut: '#10a37f'`。
- `day`：`canvasDot: '#d4d4d8'`、`minimapBg: '#f9f9f9'`、`minimapNode: '#d1d5db'`、`minimapMask: 'rgba(255,255,255,0.72)'`、`konvaBlank: '#f4f4f4'`、`edgeCut: '#0d8f6f'`。

---

## 3. 全站硬编码颜色清查与替换规则

前端工程师按以下清单逐文件扫除硬编码色，确保切换亮色模式后**零黑块、零白底白字**：

| 文件 | 典型硬编码问题 | 统一替换规则 |
| :--- | :--- | :--- |
| [botP2.css](file:///Users/mjy/ai-comic-drama/src/bots/botP2.css) | `#04121b` / `#070b11` 主按钮深字、`#56c9fb` 悬浮蓝、`rgba(7,11,17,0.6)` 遮罩、`rgba(56,189,248,...)` 冷蓝边框 | 主按钮改用 `var(--accent)` + `var(--accent-ink)`（悬浮 `var(--accent-hover)`）；遮罩改 `var(--overlay-bg)`；高亮框改 `var(--accent-dim)` / `var(--accent)` |
| [theme.css](file:///Users/mjy/ai-comic-drama/src/theme.css) | 局部写死的 `#0e1620` / `#070b11` / `rgba(255,255,255,0.06)` 暗色半透底与 `rgba(0,0,0,0.55)` 重阴影 | 背景统一改 `var(--panel)` / `var(--panel-2)` / `var(--bg-2)`；阴影统一改 `var(--shadow-md)` |
| [knowledge.css](file:///Users/mjy/ai-comic-drama/src/knowledge/knowledge.css) | 拖拽上传高亮蓝、骨架屏暗色底、确认弹窗遮罩 | 拖拽高亮改 `var(--accent)` + `var(--accent-dim)`；骨架屏改 `var(--panel-2)`；遮罩改 `var(--overlay-bg)` |
| [billing.css](file:///Users/mjy/ai-comic-drama/src/billing/billing.css) & [userBilling.css](file:///Users/mjy/ai-comic-drama/src/billing/userBilling.css) | 表格行悬停底、试算卡蓝边、余额不足弹窗背景 | 表格/卡片底统一 `var(--panel)` / `var(--panel-2)`；强调与状态色严格走 `--accent / --ok / --warn / --danger` |

---

## 4. 全局主题切换入口设计（`ThemeToggle.tsx` + `theme.tsx`）

1. **三态切换支持**：扩展 `ThemePreference = 'night' | 'day' | 'system'`（`localStorage` 持久化至 `storyboard-theme`，兼容旧值 `'night' | 'day'`；默认 `'night'`，即 ChatGPT 暗色）。
2. **首屏防闪烁（FOUC 防护）**：在 [index.html](file:///Users/mjy/ai-comic-drama/index.html) `<head>` 内联同步脚本，在 React 挂载前即读取 `localStorage('storyboard-theme')`（若为 `system` 则读 `matchMedia('(prefers-color-scheme: light)')`）并立即写入 `document.documentElement.dataset.theme` 与 `colorScheme`。
3. **顶栏常驻控件**：
   - 升级 [ThemeToggle.tsx](file:///Users/mjy/ai-comic-drama/src/ThemeToggle.tsx) 为紧凑三态分段胶囊（`暗色` / `亮色` / `系统`，带 `Moon` / `Sun` / `Monitor` `13px` 图标，高 `28px`，圆角 `8px`，底色 `--bg-2`，描边 `1px solid var(--line)`；激活项底 `--panel-2` + 字 `--text` + 轻描边 `--line-2`，设置 `aria-pressed`）。
   - 跟随系统态（`system`）监听 `prefers-color-scheme` `change` 事件，系统深浅切换时应用实时同步响应。

---

## 5. 前端落地检查清单

- [ ] `src/theme.css` 完成 ChatGPT 暗色（默认）与亮色完整 Token 映射，零自引用。
- [ ] `src/theme.tsx` 与 `src/ThemeToggle.tsx` 升级支持 `暗色 / 亮色 / 跟随系统` 三态切换 + `index.html` 首屏防闪烁 + `THEME_COLORS` 画布色同步。
- [ ] 全量清理 `botP2.css`、`knowledge.css`、`billing.css`、`userBilling.css` 与 `theme.css` 中的硬编码深色/冷蓝色值。
- [ ] 暗色与亮色双模式下逐页核验（画布、Bots 工作台、知识库、计费后台、弹窗/抽屉），确认零黑块、零白底白字，并通过 `npx tsc --noEmit`、`npx vite build` 与 `node verify-style.mjs`。
