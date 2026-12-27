# Bots 群聊与机器人管理：专家卡通人物形象卡片设计规范

- **文档版本**：v1.0
- **负责人**：a 美工
- **更新日期**：2026-12-27
- **涉及文件**：`public/bot-avatars/*.png`、[BotRosterPanel.tsx](file:///Users/mjy/ai-comic-drama/src/bots/BotRosterPanel.tsx)、[BotGroupChat.tsx](file:///Users/mjy/ai-comic-drama/src/bots/BotGroupChat.tsx)、[BotSessionDrawer.tsx](file:///Users/mjy/ai-comic-drama/src/bots/BotSessionDrawer.tsx)、[botP2.css](file:///Users/mjy/ai-comic-drama/src/bots/botP2.css)
- **主题基线**：100% 复用全站 ChatGPT Dark / Light 语义 CSS Token（零硬编码色值），改动后通过 `node verify-style.mjs`。

---

## 1. 统一画风的专家卡通人物形象体系（10 套预置资产）

- **画风定调**：现代 2.5D / 柔和矢量潮玩插画风（类似 Notion / Linear / Apple Memoji 高级质感）——干净圆润线条、柔和柔光背景、人物半身正面微侧构图（头部居中偏上，便于小尺寸圆形/圆角裁切不裁脸），**禁止廉价写实或杂乱背景**。
- **资产规格**：`public/bot-avatars/<id>.png`（`512×512px` 1:1 正方形，`object-fit: cover; object-position: center 20%;`）。

| 形象 ID | 文件名 | 角色定位 | 视觉记忆点 | 默认绑定 / 关键词自动匹配 |
| :--- | :--- | :--- | :--- | :--- |
| `director` | `director.png` | 全能漫剧导演 | 场记板 + 导演鸭舌帽 + 耳机 | `expert-omni` / 导演 / 总控 |
| `blender3d` | `blender3d.png` | 3D / Blender 导演 | 3D 线框立方体 + 护目镜 | `expert-blender` / 3D / 场景三维 |
| `writer` | `writer.png` | 资深编剧 | 钢笔 + 剧本折页 + 复古眼镜 | 编剧 / 剧本 / 文案 |
| `storyboard` | `storyboard.png` | 分镜导演 | 数位笔 + 分镜取景框手势 | 分镜 / 镜头 / 画面 |
| `voice` | `voice.png` | 配音与音效师 | 电容麦 + 监听大耳机 | 配音 / 音色 / 音频 |
| `pm` | `pm.png` | 产品 / 项目经理 | 看板平板 + 干练衬衫 | 产品 / 项目经理 / PM |
| `dev` | `dev.png` | 开发工程师 | 连帽卫衣 + 代码镜片反光 | 开发 / 前端 / 后端 / 架构 |
| `qa` | `qa.png` | 测试验收专家 | 放大镜 + 绿色通过徽章 | 测试 / QA / 验收 |
| `designer` | `designer.png` | 美工 / UI 设计师 | 调色板 + 贝雷帽 / 触控笔 | 美工 / 设计 / UI |
| `ops` | `ops.png` | 运维 / 审批专家 | 终端护盾 + 工具徽章 | 运维 / 审批 / 部署 |

- **匹配与兜底规则（`resolveBotAvatar(bot)`）**：
  1. 优先读取 `bot.avatarId`（对应 `/bot-avatars/${avatarId}.png`）或自定义 `bot.avatarUrl`；
  2. 未显式设置时，按内置 `bot.id` 映射 → 按 `name / description` 关键词匹配 → 最后按 `bot.id` 哈希稳定落入 10 套形象之一，确保**每个 Bot 都有精致卡通形象，永不退回干瘪首字**；仅在图片加载失败 `onError` 时优雅降级为首字圆标。
- **新建 / 编辑机器人可视化挑选器**：
  - 在新建与编辑弹窗顶部新增 **「专家形象」横向 10 格头像网格**（`44px × 44px` 圆角 `10px`，选中态 `2px solid var(--accent)` + 外环 `var(--focus-ring)`），点击即刻预览并保存 `avatarId`。

---

## 2. 机器人管理卡片重构（`BotRosterPanel.tsx`）

从「纯文字列表卡」升级为 **人物主导的创作专家卡**（3 / 2 / 1 响应式栅格，间距 `16px`，圆角 `12px`，底色 `var(--panel)`，描边 `1px solid var(--line)`）：

```text
┌──────────────────────────────────────────────┐
│  ┌────────┐  a 导演                   [内置] │  ← 1. 人物形象视觉头部
│  │  卡通   │  全能漫剧总控与分镜调度专家       │     (64×64px 大立绘框)
│  │  半身像 │  [Cpu 默认模型] [主工作区]        │
│  └────────┘                                  │
│  擅长统筹剧本拆解、角色一致性与全流程编排...   │  ← 2. SOUL 简介 (2行截断)
│                                              │
│  [技能 4] [MCP 2] [知识库 1]   [● 记忆开]     │  ← 3. 能力等宽微徽标行
├──────────────────────────────────────────────┤
│  [ 编辑 ]   [ 分层记忆 ]               [🗑]   │  ← 4. 底部齐平操作栏
└──────────────────────────────────────────────┘
```

- **人物形象视觉区（核心升级）**：
  - 左侧 `64px × 64px` 圆角 `14px` 卡通人物画框（底色 `var(--bg-2)`，描边 `1px solid var(--line-2)`，`overflow: hidden`），hover 卡片时人物图极轻微放大 `transform: scale(1.04)`（`--dur-base` + `--ease`，适配 `prefers-reduced-motion`），赋予鲜活生命力；
  - 右侧自然承接角色名（`15px` 加粗 `var(--text)`）、来源徽标（`内置 / 自定义`）、单行定位简介与运行基座徽标（模型 + 工作区）。
- **克制留白与高信息密度**：
  - 卡片内边距 `16px`，SOUL 简介保持 2 行截断（`12.5px` `var(--text-2)`），能力计数胶囊与记忆状态维持单行等宽排版；
  - 底部操作栏 `margin-top: auto` 贴底齐平（`编辑`、`分层记忆`、右侧 `删除`），保留既有全部交互无损。

---

## 3. 群聊 & 1v1 私聊全链路头像联动

抽取共享 `<BotAvatar bot={...} size={22 | 26 | 28 | 64} status={...} />` 组件，一处统一驱动全站 5 个触点：
1. **机器人管理卡片**：`64px`（圆角 `14px`）大尺寸卡通形象画框；
2. **左侧统一会话列表（成员会话行）**：`28px`（圆角 `8px`）+ 右下角 `8px` 状态微点；
3. **群聊 / 私聊消息流（Bot 回复头部）**：`28px`（圆角 `8px`）卡通头像，替代单调纯色首字块；
4. **右侧群成员栏（极简行）**：`28px`（圆角 `8px`）+ 右下角 `8px` 状态微点（干活中呼吸脉冲 / 待决策 / 暂停 / 空闲）；
5. **私聊顶栏 & `@Bot` 提及候选弹层**：`26px` / `22px`（圆角 `6px`）紧凑卡通头像，点名辨识度大幅提升。

---

## 4. 前端落地检查清单

- [ ] 生成/落盘 10 套统一画风卡通专家形象至 `public/bot-avatars/*.png`（512×512 1:1），建立 `resolveBotAvatar` 映射与 `onError` 首字兜底。
- [ ] 新增共享 `<BotAvatar />` 组件，同步接入 `BotRosterPanel`（64px 人物卡 + 新建/编辑 10 格可视化形象挑选器）、`BotGroupChat`（左侧列表/消息流/右侧成员栏/`@` 候选）与 `BotSessionDrawer`（顶栏/消息流）。
- [ ] 100% 沿用 ChatGPT Dark / Light 语义 Token（零硬编码色值），适配 `prefers-reduced-motion`，通过 `npx tsc --noEmit`、`npx vite build` 与 `node verify-style.mjs`。
