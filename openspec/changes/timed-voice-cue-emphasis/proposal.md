# Proposal

## Why

画布音频卡的「逐句情绪导演」目前只支持单行「导演说明」输入和 4 个粗粒度枚举（`emotion / intensity / pace / volume`），用户无法直接粘贴多行 `[台词与情绪指令]` 脚本，也无法保留并传递像「低沉傲慢，“彪哥”二字重音上扬」「压低嗓音厉声威慑」这类细腻语气/重音指令给支持自然语言指令的 TTS 渠道。将「导演说明」升级为多行输入并补齐逐句 `emphasis` 语气指令提取、编辑与透传，可让配音导演能力真正承接精细剧本表演要求。

## What Changes

- **多行导演说明**：在 `src/AudioAssetPanel.tsx` 中将「导演说明」从单行 `<input>` 升级为多行 `<textarea>`，支持直接粘贴多行 `[台词与情绪指令]` 脚本。
- **AI 提取逐句 `emphasis` 语气指令**：
  - 在 `src/timedVoiceEmotion.ts` 中扩展 `CueVoicePerformance` 增加可选 `emphasis?: string`（上限 60 字，与后端 `server/voice-timeline.mjs` 一致）；
  - 更新 `cueEmotionDirectorSystemPrompt()` 与 `parseCuePerformancesFromLlm()`，让文本模型同时输出结构化枚举（`emotion / intensity / pace / volume`）和每句细腻语气/重音说明（`emphasis`），并更新 `hasNonDefaultCuePerformance()` 识别非空 `emphasis`。
- **逐句语气/重音微调输入**：在 `src/AudioAssetPanel.tsx` 的逐句表演列表中，每句增加一行紧凑的「语气/重音指令（可选）」输入框，支持查看与微调 AI 提取的 `emphasis`；重置时一并清空。
- **前端透传 `emphasis`**：在 `src/App.tsx`（`hasPerf` 判断）与 `src/data.ts` 中放行 `emphasis`，确保仅有 `emphasis` 时的 cue 也会把 `performance` 传给 `POST /api/voice-timeline`（后端 `server/voice-timeline.mjs` 已支持归一化并透传 `emphasis`）。
- **单元测试**：扩展 `verify-srt-timed-voice.mjs` 覆盖 `emphasis` 提取、60 字截断、`hasNonDefaultCuePerformance` 判定与后端归一化透传。

## Capabilities

### New Capabilities
- `timed-voice-cue-emphasis`: 音频卡逐句情绪导演支持多行脚本/情绪指令输入，以及逐句细腻语气/重音说明（`emphasis`）的 AI 提取、手动微调与 TTS 透传。

### Modified Capabilities

## Impact

- 前端：`src/timedVoiceEmotion.ts`、`src/AudioAssetPanel.tsx`、`src/App.tsx`、`src/data.ts`
- 后端：无新路由（`server/voice-timeline.mjs` 已支持 `emphasis` 字段校验与透传）
- 验证：`verify-srt-timed-voice.mjs`、`npm run build`
