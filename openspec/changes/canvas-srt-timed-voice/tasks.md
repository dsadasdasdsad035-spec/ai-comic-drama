# Tasks

## 1. 数据模型与时间轴引用

- [x] 1.1 `ProjectAsset` 增加 `srtSourceIds?: string[]`（`src/api.ts`），并在 `assetsPayloadOf`（`src/App.tsx`）与 `assetNodesFromAssets`（`src/canvasShots.ts`）两处读写；验证：新建一条带 `srtSourceIds` 的素材卡，`POST /api/project` 后 `GET /api/project` 能原样读回。
- [x] 1.2 新增派生边 id 助手 `srtTimedVoiceEdgeId(assetNodeId, subtitleNodeId)` 与解析函数（放 `src/assetShotPromptRef.ts`，前缀 `srt-ref-`），并接入 `refEdges` 的派生循环与 `isDerivedEdgeId`；验证：给音频卡写 `srtSourceIds` 后画布出现一条虚线「字幕时间轴」，`isDerivedEdgeId` 返回 true（不触发关系菜单）。
- [x] 1.3 `onConnect` 增加「字幕卡 → 音频卡」分支：只接受 target 为 `kind=audio` 且 source 为 `kind=subtitle`，写入 target 的 `srtSourceIds`（去重）；反方向或其它组合仍走既有规则；验证：拖字幕卡到音频卡后 toast 提示并出现连线，拖音频卡到字幕卡不写入。
- [x] 1.4 Delete/Backspace 删除该派生边时清除对应 `srtSourceIds` 项，不影响 `sourceShotIds` 与 `refIds`；验证：选中「字幕时间轴」虚线按 Delete，音频卡的分镜文案引用数量不变。

## 2. 服务端时间码混音路由

- [x] 2.1 新增 `POST /api/voice-timeline`：接收 `{ project, cues[], modelKey, voice, format? }`，校验 cue 非空、单条 ≤ 400 字、`endMs > startMs`；验证：`node verify-srt-timed-voice.mjs` 覆盖空 cues、超长 cue、非法时间三种拒绝路径（stub TTS，不联网）。
- [x] 2.2 逐条 cue 调既有 `synthesize()` 分发合成，产出临时音频文件并 `probeDuration` 记录实际时长；任一句失败即整体失败且不写输出；验证：mock `synthesize` 在第 3 条抛错，断言返回 4xx/500 且 `mediaPath` 下无新文件。
- [x] 2.3 用单条 ffmpeg 命令按绝对时间摆放（`adelay=<startMs>:all=1` + `amix=inputs=N:normalize=0` + `apad=whole_dur=<末句end>`），末尾接 `alimiter` 防 `normalize=0` 求和削波；验证：纯函数断言滤镜字符串对 3 条 cue 的 `adelay` 值与 `whole_dur` 等于末句结束时间（`verify-srt-timed-voice.mjs`）。
- [x] 2.4 计算溢出列表 `overflow[{index,text,startMs,windowSec,audioSec,overSec}]`（`audioSec > windowSec + 0.05` 才算）；验证：断言 0.5 秒窗口 + 1.1 秒音频产出 `overSec≈0.6`，正常窗口不产出条目。
- [x] 2.5 输出经 `saveProjectMedia(root, project, bytes, { ext, prefix: 'voice-timeline' })` 落到项目媒体，返回 `{ ok, url, seconds, cueCount, overflow, elapsed }`；验证：`verify-apimart-routes.mjs` 风格的路由测试断言返回地址以 `/project-assets/` 开头且文件存在。
- [x] 2.6 新增 `GET /api/voice-timeline/export?project=&url=&format=`：校验格式白名单（mp3/wav/m4a/ogg/flac），`runFfmpeg` 转码后以 attachment 返回；验证：逐个格式断言响应头与文件可被 `probeDuration` 读出正时长。

## 3. 音频卡面板与音色真实生效

- [x] 3.1 抽出统一音色解析函数（`resolveAudioCardVoice`）：`voiceId` 命中当前模型目录则用、未选则取目录第一条并回填、不命中则报错；`generateAssetAudio` 与新的时间码生成共用；验证：`node verify-asset-card-generation.mjs` 扩展三条断言（命中/未选/不命中）。
- [x] 3.2 音频卡 Inspector 增加音色下拉（按当前配音模型目录加载，值写 `voiceId`），并把旧 `voiceRefKey` 文案改为「音色参考样本（不参与音色选择）」；验证：切换模型后下拉项随之变化，选择后刷新项目仍保留。
- [x] 3.3 音频卡 Inspector 增加「时间轴来源」区块：显示已引用的字幕卡标题与 cue 条数，无来源时提示连线；验证：连线后区块显示条数，断开后恢复提示。
- [x] 3.4 增加「按字幕生成配音」按钮：前端用 `parseSrtBlocks` 解析来源字幕卡 `srtBody`，逐条带出 `startMs/endMs/text` 与可选的 `角色：` 前缀，调 `/api/voice-timeline`；无 SRT、无有效 cue、单条超 400 字均在前端直接拦下并给出行号；验证：字幕卡为空时按钮不提交请求并提示。
- [x] 3.5 生成成功写回卡地址（`url`）与结果元数据（cue 数、总时长、音色、溢出数组），卡片显示逐句溢出清单；验证：用含 0.5 秒窗口的样例 SRT 生成后，卡片列出「第 N 句 … 超出 … 秒」。
- [x] 3.6 导出格式下拉（mp3/wav/m4a/ogg/flac）接 `GET /api/voice-timeline/export`，文件名含卡标题；验证：浏览器点选每格式都能下载且时长与试听一致（无 dev server 时该步跳过并记录）。

## 4. 字幕卡徽标修正

- [x] 4.1 `AssetNode` 的字幕卡徽标改为解析 `srtBody` 显示条数（`parseSrtBlocks(...).length`），仅在没有 `srtBody` 时回退遗留 `cues`；验证：只存 `srtBody` 的卡显示「N 条 cue」，不再显示「尚未编辑字幕」。

## 5. 集成验证

- [x] 5.1 `npm run build:server` 后用 `verify-srt-timed-voice.mjs` 跑通纯函数与路由两段（stub TTS，不产生真实合成费用），记录 bundle 时间戳晚于源码改动。
- [x] 5.2 端到端手动验收：字幕卡生成 SRT → 连线到音频卡 → 按字幕生成 → 试听确认空档与时间码一致 → 导出 mp3；记录实测总时长与末句结束时间的偏差。
- [x] 5.3 回归既有路径：音频卡「按提示词生成配音」、分镜「台词配音」（含多说话人 concat）、`verify-asset-shot-prompt-ref.mjs` 全部仍通过。

## Workflow follow-up

- 归档前运行 `openspec validate canvas-srt-timed-voice --strict` 并确认无 warning。
- 归档后验证 `openspec/specs/srt-timed-voice-track/spec.md` 的 Purpose 已从增量复制成功。
