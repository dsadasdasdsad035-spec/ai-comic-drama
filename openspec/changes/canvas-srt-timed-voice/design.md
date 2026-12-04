# Design

## Context

参见 `proposal.md` — Why。塑造本设计的三条现状约束：

```
字幕卡  srtBody 文本  ──parseSrtBlocks()──>  {startMs,endMs,text}[]   （只用于校验与导 SRT）
音频卡  prompt + sourceShotIds ──buildAssetAudioPrompt()──> 一整段字符串 ──> 单次 TTS
成片音轨  镜头 voiceUrl（adelay 到镜头起点）+ 原生音轨 —— 与素材卡无关
```

- 时间码目前**没有任何消费方**：`parseSrtBlocks` 的产出只进入 `isValidSubtitleSrt`。
- 音频卡没有独立主规格；它的行为散落在已归档的 `asset-card-image-audio` / `canvas-music-asset-card` 里。
- 音频卡的「参考音色」下拉（`Inspector.tsx` 的 `AudioVoiceRefSelect`）写的是 `voiceRefKey`，而 `generateAssetAudio` 从不读它，永远用 `catalog.voices[0]`。
- 成片音轨只有两个来源（镜头配音 / 视频原生音轨），`EditItem` / `Preview` / `/api/assemble` 里没有全局音轨的位置。本变更不碰这条链。

## Goals / Non-Goals

**Goals:**

- 让 SRT 时间码成为音轨摆放的唯一权威：句子落在 `startMs`，空档由 `startMs - 前一句 endMs` 自然决定。
- 复用既有 TTS 分发（MiniMax / 火山 / APIMart / ElevenLabs / say），不新增渠道、不改 voice-synthesis 协议。
- 复用既有 ffmpeg 能力：`adelay` / `amix` / `apad` / `atrim`（`buildAnimatic` 已在用）与多格式转码（`/api/voice-library/export` 已在用）。
- 让音频卡的音色选择真正生效，两条生成路径共用同一套解析。

**Non-Goals:**

- 不把该音轨并入本项目成片音轨，不改 `EditItem` / `buildEditList` / `Preview` / `buildAnimatic`。
- 不做 SRT 时间轴与成片编辑轴的对齐（字幕卡仍按镜头名义时长累加时间窗；转场重叠造成的漂移不在本变更修）。
- 不做「按 cue 分角色」的自动说话人推断：只用 cue 文本里的 `角色：` 前缀。
- 不做句内停顿标记（`[pause 0.8]` 一类语法）。
- 不做变速贴合窗口，只报告溢出。
- 不修字幕卡时间窗忽略转场重叠的问题。

## Decisions

### D1. 新增独立路由，而不是扩展 `/api/voice`

**决策**：新增 `POST /api/voice-timeline`，入参 `{ project, srt, modelKey, voice, format?, lines? }`，返回 `{ ok, url, seconds, cueCount, voices, overflow[], elapsed }`。

**理由**：
- `/api/voice` 的契约是「一次文本 → 一条音频」，多行模式的做法是 concat（零间隔）。往它上面塞时间码会让两个语义挤在一个路由里，且 `lines[]` 的 12 条上限会错误地限制 cue 数。
- 新路由可以原样复用 `synthesize()` 分发，只是把「循环 + 混音」放在路由这一层。

**备选**：给 `/api/voice` 的 `lines[]` 加 `startMs` 字段。放弃原因：单句模式和整卡生成语义会互相污染，且 12 条上限要另开例外。

### D2. 摆放用「绝对时间 adelay + amix」，不用拼接

**决策**：每条 cue 的音频独立输入，滤镜链为

```
[0:a]aresample=48000,aformat=fltp:stereo,volume=1.0,adelay=<startMs>:all=1[a0]
[1:a]...adelay=<startMs>:all=1[a1]
...
[a0][a1]...amix=inputs=N:normalize=0:dropout_transition=0,
apad=whole_dur=<max(endMs)>,atrim=0:<max(endMs)>[aout]
```

`normalize=0` 是关键：默认 `amix` 会按输入数衰减音量，N 越大越轻。

**理由**：间隔不需要「插入」，它是不摆放的空白。同一条滤镜链已经在 `buildAnimatic` 里验证过（`server/app.ts` 的 `aInputs` 段）。

**备选**：
- 逐句 `apad` 后再 `concat`：需要为每句算精确补零长度，且任何一句短了都要重算；`adelay` 直接给出绝对位置，天然正确。
- 用 `-itsoffset` 摆放后 concat：ffmpeg 对它的时间戳语义在不同容器上不稳，且 `-shortest` 会截断。

### D3. 溢出：保留原速 + 报告，不变速不裁剪

**决策**：合成后拿 `probeDuration` 的实际时长与窗口 `endMs - startMs` 比较；`dur > window + 0.05` 记入 `overflow[]`：`{ index, text, startMs, windowSec, audioSec, overSec }`。音频原速摆放，若与下一句重叠就重叠。

**理由**：用户举的例子「呃……」0.5 秒窗口必然装不下。变速到 2 倍会明显失真；裁剪会断字。让结果可听、让问题可见，是这一版最诚实的做法。

**备选**：自动 atempo 0.9–1.15 微调。放弃原因：只在极端窗口才有意义，而极端窗口恰恰是微调救不了的；留作后续可选开关。

### D4. 字幕卡 → 音频卡用 `srtSourceIds`，与 `sourceShotIds` 并列

**决策**：`ProjectAsset` 增加 `srtSourceIds?: string[]`（画布 shot 节点 id 同构的 canvas id 形态），派生边 id 前缀 `srt-ref-`，与 `ref-`（参考）、`ref-shot-`（分镜文案）并列。

**理由**：
- `sourceShotIds` 的语义是「取哪个分镜的文案」，时间轴来源是另一类输入，共用字段会让「引用分镜文案 + 引用字幕时间轴」互相覆盖。
- 派生边（不落 `edges` 状态）是画布里所有素材卡关系的既有做法：`refEdges` 从节点数据反推边，删除走 Delete 键清字段。

**备选**：
- 复用 `refIds`（参考连线）：语义是「出片参考」，且 `refIds` 会被 `collectAudioReferences` 消费成 Seedance 音色参考，混用会误发。
- 落真实 `edges` 状态：要新增边类型、序列化兼容、删除逻辑，收益为零。

### D5. 音色解析统一走「模型音色目录 + 卡上保存的音色」

**决策**：音频卡保存 `voiceId`（真音色 id）。生成前 `listVoicesCached(modelKey)` 校验：命中则用，未选则取目录第一条并记录实际使用值，不在目录则拒绝并提示。既有的 `voiceRefKey`（项目音色库样本地址）保留但不再作为合成音色来源——它是「音色参考样本」，与「用哪个音色说话」不是一回事。

**理由**：现在的 bug 本质是把「音色目录」当成了「音色参考样本」的替代。两条生成路径（提示词生成 / 按字幕生成）必须共用同一个解析函数，否则修一处漏一处。

**备选**：把 `voiceRefKey` 的样本音频作为 `audio_url` 送上游做音色克隆。放弃原因：只有部分渠道支持克隆，且与本变更目标无关。

### D6. 前端解析 SRT、后端只接收 cue 列表

**决策**：`parseSrtBlocks` 在前端执行，请求体带 `cues: [{ startMs, endMs, text, speaker? }]`，服务端不做 SRT 解析。

**理由**：字幕卡已有解析，且前端能立刻给出「第几条 cue 超长/为空」的即时反馈。服务端只做「cue → 音频 → 混音」，职责单一。

**备选**：后端解析 SRT 字符串。放弃原因：同一份解析要在两处维护；且前端已需要它来显示条数与校验。

### D7. 输出落在项目媒体，卡上地址即项目内路径

**决策**：混音输出先写 `mediaPath(root,'voices')` 临时文件，再由 `saveProjectMedia(root, project, bytes, { ext, prefix: 'voice-timeline' })` 落到项目媒体，卡上写返回的 `/project-assets/<项目>/...` 地址。

**理由**：与现有音频卡生成（`generateVoice` 带 `project` 参数时复制到项目媒体）保持一致；项目媒体地址可被素材选择器与预览直接使用。

### D8. 导出格式走前端下载既有转码模式

**决策**：卡片提供 mp3 / wav / m4a / ogg / flac 选择，导出调 `GET /api/voice-timeline/export?project=&url=&format=`；服务端 `runFfmpeg` 转码后以 attachment 返回。

**理由**：`/api/voice-library/export` 已验证这套（`execFileSync` + `Content-Disposition`），照搬其形状即可。

## Risks / Trade-offs

- **[TTS 成本随 cue 数线性增长]** → 逐句调用是时间码摆放的必然代价。生成前在按钮旁显示「将合成 N 句」，让成本可见；无缓存，重复生成会重复计费。
- **[溢出句会压到下一句]** → 在结果里逐句列出，并在卡片上以警示色标出这些 cue；不静默。
- **[SRT 不含说话人，多角色配音退化]** → 只有 cue 文本写 `角色：` 才分角色；否则整条用一个音色。文档与 UI 提示写明。
- **[时间码与实际镜头轴不一致]** → 字幕卡按名义镜头时长累加时间窗，转场重叠会造成累计漂移。本变更明确以 SRT 为权威，用户若要精确对齐需自己在字幕卡改时间。
- **[`voiceRefKey` 语义可能被误用]** → 本变更保留字段但明确它不参与音色选择；UI 文案改为「音色参考样本」以免误解。
- **[`amix normalize=0` 在句间重叠时会削峰]** → `amix` 求和可能超过 0 dBFS；输出统一过一次 `loudnorm` 或 `alimiter` 兜底，避免破音。
- **[生成音轨长度可能超 Seedance 参考音频 2–30 秒上限]** → 若用户把该卡连到出片镜做音色参考，长音轨会被上游拒绝。UI 在连到出片镜时提示长度，不自动截断。

## Migration Plan

1. 数据：`ProjectAsset` 新增 `srtSourceIds`，旧项目缺字段即为空，无需迁移脚本。
2. 行为：音频卡原有的「按提示词生成配音」保留；只把音色解析从「目录第一条」改为「卡上选择 → 校验 → 目录第一条兜底」。已生成的卡不受影响（`voiceMeta.voice` 记录的是实际值）。
3. 回滚：新路由与卡片入口独立于既有链路，回滚只需移除入口；已生成的项目媒体文件留在磁盘上不影响打开项目。
4. 服务端改动必须 `npm run build:server` 后重启才生效（见 AGENTS.md 第 2 节）。

## Open Questions

- 分角色是否需要「音频卡绑定角色卡」的显式映射（而不是靠 `角色：` 前缀）？留待实际使用后再定；当前前缀方案不改数据模型，可随时扩展。
