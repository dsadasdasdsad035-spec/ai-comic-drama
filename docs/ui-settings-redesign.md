# 设置页面（SettingsPage）信息架构扁平化与视觉统一重设计规范

- **文档版本**：v1.0
- **负责人**：a 美工
- **更新日期**：2026-12-22
- **关联追踪项**：item:609（设置页面信息架构扁平化与视觉样式统一重设计）
- **涉及文件**：[SettingsPage.tsx](file:///Users/mjy/ai-comic-drama/src/settings/SettingsPage.tsx)、[settingsNav.ts](file:///Users/mjy/ai-comic-drama/src/settings/settingsNav.ts)、`src/settings/hubs/*`、`src/settings/*Panel.tsx`、[theme.css](file:///Users/mjy/ai-comic-drama/src/theme.css)
- **主题基线**：100% 沿用 [ui-chatgpt-theme-system.md](file:///Users/mjy/ai-comic-drama/docs/ui-chatgpt-theme-system.md) 的 ChatGPT Dark / Light 语义 Token（零硬编码色值），改动后通过 `node verify-style.mjs`。

---

## 1. 现状痛点诊断

1. **三层导航套娃**：左侧 5 个 Hub + 右侧顶部二级 Tab（`extensions` 下塞了 7 个子 Tab，且含冗余 `overview` 跳转页），层级过深。
2. **顶部横带堆叠杂乱**：`st-topbar` + `st-subnav` + `st-statusbar` 三条横带叠加，压缩正文阅读空间。
3. **无全局检索**：15 个旧模块分散在二级 Tab 内，用户想改「音色 / 知识库 / 模型路由 / MCP」全靠盲猜。
4. **表单与控件风格割裂**：各子面板的卡片边距、输入框高度、密钥掩码、开关与按钮样式不统一。

---

## 2. 信息架构（IA）彻底扁平化

**核心原则：彻底取消二级 Tab（`st-subnav`）与冗余 `overview` 页，收敛为 5 个清晰一级分组；同分组内以分节卡片单列垂直平铺，支持全局搜索跨分组直达与锚点高亮。**

### 2.1 旧入口 → 新归属完整映射表（100% 兼容 `LEGACY_SECTION_TO_NAV` 深链）

| 新一级分组（左侧导航） | 图标 | 包含的旧模块（`legacySection`） | 区块平铺顺序（锚点 ID） |
| :--- | :--- | :--- | :--- |
| **1. 模型与渠道** | `Cpu` | `providers`、`models`、`routing` | `#providers`（渠道与 API Key）→ `#routing`（各环节默认模型路由）→ `#models`（模型库同步） |
| **2. 创作与媒体** | `Clapperboard` | `voices`、`lipsync`、`stock` | `#voices`（配音音色）→ `#lipsync`（口型同步）→ `#stock`（素材库接入） |
| **3. AI 与扩展** | `Blocks` | `agent`、`creative`、`skills`、`mcp`、`experts` | `#agent`（Agent 限制）→ `#creative`（创意助手）→ `#skills`（技能管理）→ `#mcp`（MCP 服务）→ `#experts`（创意专家） |
| **4. 知识库连接** | `Database` | `knowledge` | `#knowledge`（知识库服务地址、开关与连通性检测） |
| **5. 费用与数据** | `HardDrive` | `pricing`、`billing`、`data` | `#pricing`（本地估算单价）→ `#data`（数据库路径与项目清理危险区） |

---

## 3. 整体布局与全局搜索设计

```text
┌─────────────────────────┬──────────────────────────────────────────────────┐
│ 设置                     │ [🔍 搜索设置项（如：模型、Key、音色、MCP…） ⌘K] │ ← 顶部栏 (52px)
│ ─────────────────────── │ ──────────────────────────────────────────────── │
│ ▌ [Cpu] 模型与渠道  2·14 │  [⚠ 缺 Key 1] [失效默认 1]  (仅异常时显露)        │ ← 轻量异常条
│   [Clap] 创作与媒体      │                                                  │
│   [Blks] AI 与扩展       │   ┌──────────────────────────────────────────┐   │
│   [Db]   知识库连接      │   │ 渠道与 API Key            [+ 新增渠道]    │   │ ← 居中表单流
│   [Disk] 费用与数据      │   │ ──────────────────────────────────────── │   │   max-w: 720px
│                         │   │ 渠道 Key              [ •••••••• 👁 ]     │   │
│                         │   │ 默认文本模型          [ sb/minimax ▾ ]    │   │
│                         │   └──────────────────────────────────────────┘   │
│                         │ ──────────────────────────────────────────────── │
│                         │     ● 有未保存的更改      [重置]  [保存设置]      │ ← 吸底保存条
└─────────────────────────┴──────────────────────────────────────────────────┘
```

### 3.1 左侧极简一级导航（宽 `220px`，底 `var(--bg-2)`，右描边 `1px solid var(--line)`）
- 顶部标题 `设置`（高 `52px`，`15px` 加粗 `var(--text)`，与右侧顶栏齐平）。
- 5 个一级分组项（高 `38px`，圆角 `8px`，`padding: 0 10px`，间距 `2px`）：图标 `15px` + 中文名 `13.5px` + 可选右侧等宽轻计数（如 `2·14`）；激活态底色 `var(--panel-2)` + 左侧 `2.5px` `var(--accent)` 细强调条 + `aria-current="page"`。

### 3.2 顶部全局设置搜索框（彻底解决“找不到东西”）
- 位于右侧顶栏（高 `52px`，底 `var(--bg)`，下描边 `1px solid var(--line)`），居中对齐表单列宽（`max-width: 720px`）。
- 输入关键词（如 `Key`、`音色`、`MCP`、`清理`、`口型`、`路由`）即时匹配所有分组标题、区块名、配置项标签与副标题，下方弹出轻量匹配下拉列表（`z-index: 40`，每项显示 `所属分组 › 设置项名`）；点击任意结果立即切换至对应一级分组、平滑滚动至目标 `SettingRow` 并触发 `1.5s` `var(--accent-dim)` 柔和定位高亮。
- **状态条收敛**：正常态（无缺 Key / 无余额不足 / 无失效默认）**彻底隐藏 `st-statusbar`**，仅在存在异常项时于表单顶部展示单行紧凑警示胶囊条，点击直达对应区块。

---

## 4. 统一表单组件与视觉规范

### 4.1 分组卡片（`SettingsSectionCard`）
- 容器：`max-width: 720px; width: 100%; margin: 0 auto 20px;`；底色 `var(--panel)`，描边 `1px solid var(--line)`，圆角 `10px`，`overflow: hidden`。
- 区块头：`padding: 14px 18px`，底边 `1px solid var(--line)`，左侧区块标题（`14px` 加粗 `var(--text)`）+ 1 行副说明（`12px` `var(--muted)`），右侧可选轻量操作按钮（如 `+ 新增` / `同步模型`）。

### 4.2 标准设置行（`SettingRow`）
- 采用 **「左信息（标题 + 副说明） / 右紧凑控件」** 水平两栏结构：
  - `display: flex; align-items: center; justify-content: space-between; gap: 20px; padding: 14px 18px;`
  - 行间以 `1px solid var(--line)` 细线分隔（最后一行无底边）；多行长表单（如密钥列表、表格）自动切为上下结构。
  - 左侧标题 `13.5px` `font-weight: 500` `var(--text)`；副说明 `12px` `var(--muted)`，最多 2 行。

### 4.3 全站统一控件规格
- **文本输入框 / 下拉框**：高 `32px`，圆角 `7px`，底色 `var(--bg)`，描边 `1px solid var(--line-2)`，字号 `13px`，聚焦态 `var(--accent)` + `var(--focus-ring)`。
- **密钥掩码框（API Key）**：等宽字体 `--font-mono`，默认 `type="password"`，右侧内嵌 `显示/隐藏` 图标按钮与 `复制` 图标按钮。
- **开关（Toggle）**：宽 `36px` 高 `20px`，开启 `var(--accent)`，关闭 `var(--line-2)`，`role="switch"` + `aria-checked`。
- **按钮**：常规高 `30px`、紧凑高 `26px`，圆角 `7px`；主按钮 `var(--accent)` + `var(--accent-ink)`，次按钮 `var(--panel-2)` + `1px solid var(--line-2)`，危险操作区（如项目清理）独立置于底部卡片，左侧 `3px solid var(--danger)` + 红色描边按钮 + 站内二次确认弹窗。
- **统一吸底保存条（Dirty Bar）**：仅当 `wb.dirty === true` 时在右侧底部平滑浮现（高 `52px`，底 `var(--panel)`，上描边 `1px solid var(--line-2)`，投影 `var(--shadow-md)`）：左侧 `var(--warn)` 圆点 + `有未保存的更改`，右侧 `放弃更改` + **`保存设置`** 主按钮；保存成功后收起并弹出轻 Toast `设置已保存`。

---

## 5. 前端落地检查清单

- [ ] 彻底移除 `st-subnav` 二级 Tab 与冗余 `ExtensionsOverview`，收敛为 5 个一级分组并保持 `LEGACY_SECTION_TO_NAV` 深链 100% 兼容。
- [ ] 顶部接入全局设置搜索框，支持跨分组检索、直达滚动与 `1.5s` 高亮定位；正常态隐藏 `st-statusbar`。
- [ ] 右侧统一为 `max-width: 720px` 单列居中表单流 + `SettingsSectionCard` / `SettingRow` 标准行 + 吸底 `Dirty Bar`。
- [ ] 100% 沿用 ChatGPT Dark / Light 双主题语义 Token（零硬编码色值），通过 `npx tsc --noEmit`、`npx vite build` 与 `node verify-style.mjs`。
