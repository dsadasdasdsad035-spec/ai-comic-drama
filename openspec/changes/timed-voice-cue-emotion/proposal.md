# Proposal

## Why

画布音频卡已支持连线字幕卡并按 SRT 时间码逐句合成配音（`POST /api/voice-timeline`），但当前服务端逐句调用 `synthesize()` 时硬编码传入 `performance = undefined`，前端也没有逐句情绪/语速/音量控制入口，导致整条配音平铺直叙、缺乏表演起伏。引入「逐句情绪导演」能力，既能让 AI 按台词上下文自动分配每句表演参数，又支持用户单句微调，同时保持字幕卡的标准 `.srt` 正文纯净不被污染。

## What Changes

- **音频卡逐句表演数据**：在音频卡节点数据上新增可选 `cuePerformances` 与可选 `directorNote`（导演说明），独立存储在音频卡上，不修改来源字幕卡的 `srtBody`。
- **AI 分析逐句情绪**：在音频卡 `TimedVoicePanel` 中新增可选的「导演说明」输入与「AI 分析逐句情绪」按钮，调用当前文本模型（`callText`）结合字幕卡全部台词与导演说明，一次性输出每条 cue 的 `{ emotion, intensity, pace, volume }`。
- **逐句表演微调列表**：在 `TimedVoicePanel` 展示紧凑的逐句列表，支持用户查看并手动修改任意一句的情绪（`neutral/happy/sad/angry/fearful/disgusted/surprised/calm`）、强度（`1–5`）、语速（`slow/normal/fast`）、音量（`whisper/soft/normal/loud/shout`），以及一键重置。
- **后端逐句透传 `performance`**：
  - `server/voice-timeline.mjs` 的 `normalizeTimedCues()` 校验并透传每条 cue 的可选 `performance` 字段；
  - `server/app.ts` 的 `POST /api/voice-timeline` 将 `cue.performance` 传入 `synthesize()`（替代原有的 `undefined`），自动复用已有的 MiniMax `speech-2.8-hd`、火山 Seed TTS 2.0、APIMart Speech、ElevenLabs 多渠道映射。
- **向后兼容**：未分析或未设置逐句情绪时，按字幕生成配音仍以默认中性参数合成，行为与现有完全一致。

## Capabilities

### New Capabilities
- `timed-voice-cue-emotion`: 画布音频卡参考字幕卡生成时间码配音时的逐句情绪导演能力——AI 按台词上下文与可选导演说明自动分配逐句表演参数、面板逐句微调、以及后端 `/api/voice-timeline` 逐句透传 `performance` 至 TTS 引擎。

### Modified Capabilities

## Impact

- 前端：`src/TimedVoicePanel.tsx`、`src/App.tsx`、`src/api.ts`、`src/data.ts`、新增纯函数模块 `src/timedVoiceEmotion.ts`（提示词拼装与 JSON 响应归一化）
- 后端：`server/voice-timeline.mjs`、`server/app.ts`（改后需 `npm run build:server`）
- 验证：扩展 `verify-srt-timed-voice.mjs` 覆盖 cue `performance` 归一化与逐句透传断言，新增纯函数断言覆盖 AI 情绪分析提示词与解析
- 不修改字幕卡 `.srt` 格式，不新增服务端路由，不触达任何付费视频模型
