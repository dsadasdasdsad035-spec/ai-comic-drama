# Proposal

## Why

画布中的「字幕素材卡」目前硬性要求必须先从分镜卡连线才能点击「生成 SRT」，即使用户已经在「SRT 正文」框里直接粘贴了台词草稿或手写 SRT 也无法触发生成，且下载校验失败的提示也误导用户必须先连线分镜。放开分镜连线的强制前置，可让字幕卡既支持连线分镜自动生成，也支持无分镜直接按手填正文/台词生成或润色标准 SRT。

## What Changes

- 保留单框交互（方案 A）：复用现有「SRT 正文」框，将分镜连线由必选改为可选。
- 在 `src/subtitleCard.ts` 中新增无分镜场景的用户提示拼装函数（如 `subtitleLlmStandaloneUserPrompt`）及对应系统提示约束：支持将手填纯台词/草稿或已有 SRT + 生成说明直接交给文本模型生成标准 SubRip SRT，按自然口播语速（约 4–5 字/秒）从 `00:00:00,000` 起排布时间轴（若生成说明中指定了总时长则按其排布）。
- 在 `src/SubtitleAssetPanel.tsx` 中放宽 `generateSrt` 入口条件：
  - 已连线有效分镜 → 沿用既有分镜文案生成逻辑；
  - 未连线分镜但 `srtBody` 或 `promptNote` 非空 → 走独立文本生成 SRT 逻辑；
  - 两者皆空 → 提示「请先在 SRT 正文输入台词/草稿，或从分镜连线到本卡」。
- 修正面板顶部说明、输入框 placeholder 以及 `downloadSrt` 校验失败提示文案（不再硬编码要求「请先连线分镜并生成」）。
- 扩展 `verify-subtitle-card.mjs` 覆盖无分镜独立提示词拼装与边界校验。

## Capabilities

### New Capabilities
- `subtitle-card-standalone-srt`: 允许画布字幕素材卡在不连线分镜的情况下，直接依据用户输入的台词草稿、已有 SRT 正文与生成说明调用文本模型生成标准 SRT，并保持连线分镜场景的既有行为不变。

### Modified Capabilities

## Impact

- 前端：`src/subtitleCard.ts`、`src/SubtitleAssetPanel.tsx`
- 验证：`verify-subtitle-card.mjs`
- 不新增服务端路由，不改动项目数据结构或画布边协议
