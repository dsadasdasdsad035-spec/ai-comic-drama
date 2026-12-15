# 知识库 & Bots 工作台 UI/UX 优化方案

- **文档版本**：v1.0
- **负责人**：a 美工
- **更新日期**：2026-12-15
- **关联追踪项**：item:298（UI/UX 优化：知识库与 Bots 工作台视觉交互升级）
- **设计基线**：严格遵循 [STYLE-GUIDE.md](file:///Users/mjy/ai-comic-drama/STYLE-GUIDE.md) 的 **Cinema Dark（OLED 影院暗 × IDE 高对比）** Token 体系，所有改动完成后必须通过 `node verify-style.mjs`。

---

## 一、知识库模块（Knowledge Base）改造清单

> **涉及文件**：[KnowledgeView.tsx](file:///Users/mjy/ai-comic-drama/src/knowledge/KnowledgeView.tsx)、[theme.css](file:///Users/mjy/ai-comic-drama/src/theme.css)（知识库样式段）

### 1.1 顶部上下文带与信息层级重构
- **现状问题**：页面头部与内容区层级偏平，缺少统一视图上下文带与连接状态一目了然的反馈。
- **改造方案**：
  - 顶部新增标准视图上下文带（高度 `48px`，背景 `--chrome-2`，下描边 `1px solid var(--chrome-line)`，内边距 `0 20px`）：
    - **左侧**：标题 `知识库`（`15px` 加粗 `--text`）+ 连接状态双通道徽章（正常：`● 已连接` `--ok`；异常：`! 连接异常` `--danger`；未配置：`○ 未配置` `--muted`）。
    - **右侧**：全局统计摘要（`{N} 个库 · {M} 份文档`，`--font-mono` `--muted`）+ `+ 新建知识库` 主按钮（`--accent` 底色，深色字 `#070b11`）。
  - 连接失败横幅（`connError`）紧贴上下文带下方：背景 `rgba(248,113,113,0.10)`，下描边 `rgba(248,113,113,0.35)`，左侧图标 + 报错说明，右侧 `重新连接` 轻量按钮，保留下方已有列表不白屏。

### 1.2 左右分栏密度与卡片质感升级
- **左侧库列表（宽 `260px`，背景 `--bg-2`，右描边 `1px solid var(--line)`）**：
  - 顶部加轻量筛选框（当库数量 ≥ 5 时显露，快速按名称过滤）。
  - 单个库列表项（高 `48px`，圆角 `8px`，内边距 `8px 12px`，间距 `4px`）：
    - 激活态：背景 `--accent-dim`，左侧 `2px solid var(--accent)` 强调边条，设置 `aria-current="true"`。
    - 信息排布：库名（`13.5px` `--text` 单行截断）+ 右侧文档数胶囊（`--font-mono` `11px` `--muted`）；悬浮时右侧平滑浮现 `重命名` / `删除` 图标按钮（避免常驻按钮造成视觉噪音）。
- **右侧文档工作区（`flex: 1`，背景 `--bg`，内边距 `16px 24px`）**：
  - **当前库操作栏**：库名（`16px` 加粗）+ 文档搜索框（前端即时按文件名过滤）+ 类型筛选胶囊（`全部 / PDF / MD / TXT / 其他`）+ 右侧 `上传文档` 主按钮与 `清空文档` 危险幽灵按钮。
  - **拖拽上传区（Dropzone）**：
    - 支持将文件直接拖入右侧文档区触发全区高亮虚线框（`2px dashed var(--accent)`，背景 `rgba(56,189,248,0.06)`，居中提示 `松开即可上传至「{库名}」`）。
    - 库内文档为空时，展示精致空态上传卡片（居中图标 + 引导文案 + 支持格式等宽标签如 `.pdf .md .txt` + `选择文件上传` 按钮）。
  - **文档清单行（紧凑 IDE 列表风格）**：
    - 每行高 `44px`，底色 `--panel`，描边 `1px solid var(--line)`，圆角 `6px`，间距 `6px`，hover 描边切 `--line-2`。
    - 列对齐：文件扩展名徽标（`PDF` / `MD` / `TXT`，`--font-mono` `10.5px`）+ 文件名（`13px` `--text`，`flex: 1` 截断）+ 文件大小/时间（`--font-mono` `11.5px` `--muted` 右对齐）+ 悬浮显露 `移除` 按钮（移除中显示旋转环防重）。

### 1.3 交互与状态细节打磨
- **替换原生 `window.confirm`**：
  - 将 `deleteBase`、`removeDoc`、`purgeDocs` 的原生弹窗全部替换为站内暗色确认弹窗（宽 `420px`，背景 `--panel`，描边 `1px solid var(--line-2)`，圆角 `10px`，`z-index: 80`，支持 `Esc` 关闭）；保留“删库不删文档池”的清晰说明文案，主确认按钮为 `--danger` 实心按钮。
- **骨架屏加载态**：
  - `loading` 与 `loadingDocs` 状态以 4 行暗色骨架条（`--panel-2` 轻脉冲，适配 `prefers-reduced-motion`）替代生硬的“加载中…”纯文字。
- **未配置引导页**：
  - 居中卡片（最大宽 `460px`，`--panel` 底 + `--line-2` 边，内边距 `28px`），清晰展示“尚未配置知识库服务”说明 + 主按钮 `前往设置配置`。

---

## 二、Bots 工作台（`#/bots`）改造清单

> **涉及文件**：[BotWorkspaceView.tsx](file:///Users/mjy/ai-comic-drama/src/bots/BotWorkspaceView.tsx)、[botP2.css](file:///Users/mjy/ai-comic-drama/src/bots/botP2.css)、[theme.css](file:///Users/mjy/ai-comic-drama/src/theme.css)（Bot 相关样式段），以及 [BotGroupChat.tsx](file:///Users/mjy/ai-comic-drama/src/bots/BotGroupChat.tsx)、[TriggerManagerPanel.tsx](file:///Users/mjy/ai-comic-drama/src/bots/TriggerManagerPanel.tsx)、[MemoryManagerPanel.tsx](file:///Users/mjy/ai-comic-drama/src/bots/MemoryManagerPanel.tsx)、[ConnectorManagerPanel.tsx](file:///Users/mjy/ai-comic-drama/src/bots/ConnectorManagerPanel.tsx)、[LookAroundPanel.tsx](file:///Users/mjy/ai-comic-drama/src/bots/LookAroundPanel.tsx)、[InlineArtifactCard.tsx](file:///Users/mjy/ai-comic-drama/src/bots/InlineArtifactCard.tsx)

### 2.1 顶栏上下文带与导航语义统一（`BotWorkspaceView.tsx`）
- **现状问题**：`.bot-ws-subbar` 视觉质感偏轻，`Artifact 交付物` 抽屉触发按钮混在 `role="tablist"` 内，视觉与语义均未区分。
- **改造方案**：
  - **上下文带外壳**：高度 `46px`，背景 `--chrome-2`，下描边 `1px solid var(--chrome-line)`，内边距 `0 16px`，`display: flex; align-items: center; justify-content: space-between`。
  - **左侧 `role="tablist"`**：仅放 5 个业务 Tab（`多 Bot 群聊` / `自动化触发器` / `分层记忆` / `外部连接器` / `主动巡检`）。
    - Tab 高度 `46px`（贴底），字号 `13px`，图标 `15px`；激活态文字 `--accent` + 底部 `2px solid var(--accent)` 指示条（带 `--dur-fast` 过渡），hover 文字提亮至 `--text`。
  - **右侧独立工具区**（移出 `tablist`）：`Artifact 交付物` 改为次级轮廓按钮（高 `28px`，`--panel-2` 底，`--line-2` 边，圆角 `6px`，图标 + 文案，有产物时附 `--font-mono` 计数徽章）。

### 2.2 统一五大子模块的按钮、卡片、间距与徽章规范
- **现状问题**：P1 模块复用 `theme.css` 样式，P2 模块使用 `botP2.css` 的 `.bp2-*` 独立样式，按钮高度、圆角、卡片留白和徽章风格存在细微不一致。
- **统一收敛标准**：
  - **页面容器留白**：除 `BotGroupChat`（全高三栏铺满）外，其余 4 个管理面板（触发器 / 记忆 / 连接器 / 主动巡检）统一内边距 `20px 24px`，内容最大宽 `1120px`（宽屏左对齐或居中一致），顶部标题栏统一高 `40px` + 下边距 `16px`。
  - **卡片统一规格**：背景 `--bg-2`，描边 `1px solid var(--line)`，圆角 `8px`，内边距 `14px 16px`，网格/列表间距 `10px`；hover 描边统一升至 `--line-2`，底色微提至 `--panel-2`。
  - **按钮高度三档统一**：常规按钮 `height: 30px`（圆角 `6px`，字号 `12.5px`）、紧凑/行内操作按钮 `height: 24px`（字号 `11.5px`）、主按钮统一 `--accent` 底 + 深色字 `#070b11`（`font-weight: 600`）。
  - **状态徽章双通道统一**：所有运行/连接/巡检/记忆状态胶囊统一高度 `20px`、`padding: 0 7px`、圆角 `999px`、字号 `11px`，前置 `6px` 圆点或 `12px` 图标，底色严格使用语义色 `0.12` 透明度。

### 2.3 各子模块关键体验打磨
1. **多 Bot 群聊（`BotGroupChat.tsx`）**：
   - 消息气泡最大宽 `760px`，Bot 消息与用户消息通过背景微差（用户 `--panel-2` / Bot `--bg-2`）与头像对齐清晰区分；`@Bot` 补全浮层增加轻微投影 `0 8px 24px rgba(0,0,0,0.45)`，选中项左缘加 `2px solid var(--accent)`。
   - 接力深度胶囊与“转为 Item”悬浮条保持低干扰，仅在 hover 或 focus-within 时显露操作条。
2. **触发器 & 分层记忆（`TriggerManagerPanel.tsx` / `MemoryManagerPanel.tsx`）**：
   - 触发器列表中的 Cron 表达式与 Webhook URL 统一包裹在 `--bg` 等宽代码胶囊内（`padding: 2px 6px`，圆角 `4px`），提升扫读效率。
   - 分层记忆的 `MEMORY.md` 8KB 容量条增加视觉进度条（高 `4px`，宽 `72px`，正常 `--accent`，≥ 80% 切 `--warn`）。
3. **外部连接器 & 主动巡检（`ConnectorManagerPanel.tsx` / `LookAroundPanel.tsx`）**：
   - 连接器卡片头部图标容器统一 `32px × 32px` 圆角 `8px`；底部操作栏固定贴底（`margin-top: auto`），确保同一行卡片高度齐平。
   - 主动巡检顶部控制条与下方筛选 Tab 间距收紧至 `12px`，高优先级建议卡片保留左侧 `3px solid var(--warn)` 边条。
4. **Artifact 全屏 `Esc` 交互修复（`InlineArtifactCard.tsx`）**：
   - 全屏预览态监听 `Escape` 时调用 `e.stopPropagation()`，确保按 `Esc` 仅退出全屏，不连带关闭外层 `ArtifactDrawer`。

---

## 三、并行落地分工与验收标准

| 轨道 | 负责范围 | 验收标准 |
| :--- | :--- | :--- |
| **轨道 1：知识库优化** | `src/knowledge/KnowledgeView.tsx` + `src/theme.css`（知识库段） | 上下文带、拖拽上传、本地搜索/筛选、暗色确认弹窗替代 `window.confirm`、骨架屏加载态全部生效；`tsc --noEmit`、`vite build`、`verify-style.mjs` 通过 |
| **轨道 2：Bots 工作台统一优化** | `src/bots/BotWorkspaceView.tsx`、`botP2.css`、`theme.css`（Bot 段）及各 Bot 子组件 | 顶栏 Tab 与 Artifact 按钮语义分离、五大模块卡片/按钮/徽章/间距完全统一、Artifact 全屏 `Esc` 不误关抽屉；`tsc --noEmit`、`vite build`、`verify-style.mjs` 通过 |
