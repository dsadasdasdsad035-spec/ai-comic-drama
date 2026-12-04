# Proposal

## Why

画布已有的字幕卡能产出带绝对时间码的 SRT（例如 `00:00:10,600 --> 00:00:12,800`），但这份时间码没有任何消费方：音频卡只能把提示词与引用分镜拼成一整段文本、一次性 TTS，句与句之间零间隔，也无法把配音摆到指定时刻。用户拿到剪映/Pr 字幕文件后，需要一条「句子落在字幕时间点上、空档自然形成」的配音音轨，用于在外部剪辑软件里合成，而系统目前做不到。

## What Changes

- 音频卡新增 **「按字幕生成配音」** 路径：从字幕卡取得 SRT 时间轴，解析为带起止时间码的 cue 列表。
- 新增画布连线 **字幕卡 → 音频卡**（写入音频卡的 `srtSourceIds`，随素材卡落库，可删除）；不改变「分镜 → 音频卡」引用文案的既有连线语义。
- 新增服务端路由 `POST /api/voice-timeline`：逐条 cue 合成音频，按各自绝对时间码 `adelay` 后混成一条音轨，输出到项目媒体并返回站内地址、总时长与逐句报告。
- **间隔不是参数，而是结果**：相邻 cue 的静音长度 = 后一句 `startMs` − 前一句 `endMs`；不再提供任何「间隔秒数」输入。
- 溢出策略：某句合成时长超出自己的窗口或压到下一句时，**不裁剪、不变速**，保留并逐句回报，由人决定改词或接受重叠。
- 输出一条独立音频文件，支持 mp3 / wav / m4a / ogg / flac 导出；不进入本项目成片音轨，也不改变时间线模型。
- 音频卡 Inspector 补齐**真实音色选择**（当前「参考音色」下拉实际未被生成逻辑读取，永远取目录第一条），既有「按提示词生成配音」一并修正。
- 字幕卡节点徽标改为显示已存的 SRT 条数，而不是只看遗留 `cues` 字段。

**BREAKING**：无。既有「按提示词/引用分镜生成配音」路径与音轨模型保持不变。

## Capabilities

### New Capabilities

- `srt-timed-voice-track`: 从字幕卡的 SRT 时间轴生成一条按绝对时间码摆放的配音音轨——cue 解析、逐句合成、时间码混音、溢出报告、多格式导出，以及音频卡与字幕卡的引用关系与音色选择。

### Modified Capabilities

<!-- 无。新路由复用已有 TTS 渠道分发，不改变 voice-synthesis 的任何既有要求；
     音频卡音色选择的行为归入新能力，因为音频卡此前没有独立的主规格。 -->

## Impact

- 前端：`src/data.ts` / `src/api.ts`（素材卡 `srtSourceIds`、`ProjectAsset` 字段）、`src/App.tsx`（连线规则、`assetsPayloadOf`、新的生成动作）、`src/Inspector.tsx`（音频卡面板：来源字幕卡、音色、格式、生成、报告）、`src/AssetNode.tsx`（字幕卡徽标）、`src/canvasShots.ts`（水合字段）、`src/assetShotPromptRef.ts`（新的派生边 id 模式）。
- 后端：`server/app.ts` 新增 `/api/voice-timeline`，复用 `synthesize` 分发、`ensureFf` / `runFfmpeg` / `probeDuration` 与 `saveProjectMedia`；不新增 TTS 渠道。
- 数据：素材卡 `ProjectAsset` 增加 `srtSourceIds?: string[]`；无数据库迁移，旧数据缺字段即为空。
- 成本：逐句 TTS 调用量与 cue 数线性相关，均为既有 TTS 计费；不涉及 Seedance 视频生成。
- 验证：新增纯函数断言（时间码摆放与溢出判定）+ 服务端 mock 合成测试；不触达任何付费视频模型。
