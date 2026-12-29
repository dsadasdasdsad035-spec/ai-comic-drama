# APIMart (`docs.apib.ai/cn`) 全量 API 清单与平台对接覆盖度审计报告

> **审计日期**：2026-12-29  
> **官方数据源**：全量抓取 `https://docs.apib.ai/cn` 全部 **191 篇** API 参考手册（合并 `sitemap.xml` 与 `/_llms/en/api-manual.txt` 索引，逐篇提取 HTTP 端点、模型清单与参数契约，并通过全站搜索确认 3D / Embeddings / MiniMax Music 上架状态），辅以公开报价接口 `GET https://apib.ai/api/pricing/model` 核对音频/音乐子动作黄金折后单价。  
> **平台对标源码**：[`server/apimart.mjs`](file:///Users/mjy/ai-comic-drama/server/apimart.mjs)、[`server/app.ts`](file:///Users/mjy/ai-comic-drama/server/app.ts)、[`server/asset-refine.mjs`](file:///Users/mjy/ai-comic-drama/server/asset-refine.mjs)、[`server/provider-catalog-cache.mjs`](file:///Users/mjy/ai-comic-drama/server/provider-catalog-cache.mjs)、[`server/model-meta.mjs`](file:///Users/mjy/ai-comic-drama/server/model-meta.mjs)、[`server/billing/guard.mjs`](file:///Users/mjy/ai-comic-drama/server/billing/guard.mjs)、[`src/api.ts`](file:///Users/mjy/ai-comic-drama/src/api.ts)、[`src/App.tsx`](file:///Users/mjy/ai-comic-drama/src/App.tsx)。

---

## 一、执行摘要（管理层速览）

### 1.1 全局覆盖度总览

`docs.apib.ai/cn` 当前覆盖 **8 大实装业务域**（共 **191 篇** API 手册、**96 项** 独立能力端点；经全站检索确认 **3D 生成 API** 与 **MiniMax Music** 当前均**未在渠道上架**）。平台当前仅聚焦「基础文本对话 + 单图生成 + 通用视频生成 + 单模型 TTS + Flow Music 单一文生音乐」五条主干链路，**整体端点级对接覆盖率仅约 11.5%（11/96，其中仅 3 项完整对接、8 项部分对接、85 项未对接）**。

| 业务分类 | 官方手册页数 | 独立能力端点/项 | 已完整对接 | 部分对接 | 未对接 | 当前平台对接核心现状与主要短板 |
| --- | ---: | ---: | ---: | ---: | ---: | --- |
| **1. 音乐生成（重点专项）** | **53** | **44** *(42 唯一路径)* | **1** *(仅查询)* | **1** *(FlowMusic 主生成)* | **42** | 仅接 `flowmusic` 文生音乐（且前端未传 `version`/`bpm`/`seed`、时长硬截 240s、丢弃 `clip_id`）；**Flow Music 8 项编辑/分轨/翻唱与 Suno 全套 34 项（含 $0.0096 音效、$0.05 作曲、$0.0008 歌词对轴/BPM）全部未接** |
| **2. 语音 / TTS / ASR / 音频** | 4 | 7 | 0 | 1 | 6 | 仅接 `gpt-4o-mini-tts`（6 音色、硬编码 mp3）；**Whisper-1 转录、Seed Audio 1.5（生音频/6轨分轨/30语种视频译配+字幕/自有音色管理）全未接** |
| **3. 视频生成与编辑** | 55 | 3 | 0 | 1 | 2 | 仅接 `/v1/videos/generations` 基础生片；**`seedance-2-5-flash`/`2-6`/`2-6-flash` 漏匹配导致禁原生音频且拒参考视频**；除 2.5 外全锁静音；缺 `draft` 二步、私域虚拟人像、动作控制/视频编辑；`veo3.1-lite` 被误屏蔽 |
| **4. 图像生成与编辑** | 58 | 19 | 0 | 1 | 18 | `/v1/images/generations` **未传 `resolution`（1K/2K/4K/8K）**、未传 `mask_url`/透明背景/图层选区编辑/SVG；**Midjourney 全套 17 个专用端点未接** |
| **5. 文本 / LLM & 模型目录** | 11 | 9 | 1 | 2 | 6 | `chat/completions` 已完整对接；`responses` 仅推理+工具非流式；**Claude `/v1/messages`、Gemini 原生、三家 Context Cache（省 50%~90% 长剧本成本）、Embeddings、Model Schema 均未接** |
| **6. 文件上传（Uploads）** | 3 | 3 | 1 | 1 | 1 | 图/视频上传已接（但大小限制与官方最新 30MB/50MB 不一致）；**`POST /v1/uploads/audios` 未接**（目前把本地音频转 base64 data URL） |
| **7. 任务管理（Tasks）** | 2 | 2 | 1 | 0 | 1 | `GET /v1/tasks/{task_id}` 已完整对接；**Webhook 异步回调与签名校验未接** |
| **8. 内容审核（Moderations）** | 1 | 1 | 0 | 0 | 1 | `POST /v1/moderations`（`omni-moderation-latest` 图文审核）未接 |
| **9. 账户与对账（Account）** | 4 | 8 | 0 | 0 | 8 | **余额查询、消费统计、单笔实扣对账（`/v1/logs/requests/{id}`）、账户适用价（`/v1/pricing/model`）全部未接** |
| **10. 3D 生成** | 0 | 0 | — | — | — | **渠道当前未提供任何 3D 生成 API**（已核查 sitemap、llms 索引及全站检索） |
| **合计** | **191** | **96** | **3** | **8** | **85** | **端点覆盖率 11.5%（完整 3.1% + 部分 8.3%）；未对接 88.5%** |

### 1.2 最紧迫的 5 项高价值发现（可直接拍板）

1. **音乐与音效是最大性价比洼地（且已具备复用的 `/v1/music/*` 基础设施）**：
   - 渠道已提供 **Flow Music（Google Lyria 3 Pro / 3.5 / 4）** 与 **AI Music API（Suno V6 / V6.1）** 双引擎共 44 项能力，平台目前仅开了 Flow Music 1 个最基础入口。
   - **Suno 音效生成（`sounds`）仅 $0.0096/次、歌词时间轴（`alignedLyrics`）和 BPM 分析仅 $0.0008/次、Suno 主生成仅 $0.05/次（比 Flow Music $0.06 还便宜且支持纯音乐/负向标签/10–360s）**，对漫剧配乐、拟音 SFX、卡点剪辑与 MV 字幕对轴价值极大，且复用同一套 `POST /v1/music/generations` + `GET /v1/music/tasks/{task_id}` 机制，改造成本极低。
2. **现有已对接链路存在 4 处“零成本修 Bug 即可释放新能力”的断层**：
   - **Flow Music**：前后端把 `length` 写死截断到 `240s`（Lyria 4 支持 `300s`），前端没传 `version`（无法用 Lyria 4）、`bpm`、`seed`，后端丢弃了 `clip_id` 与 `lyrics_timing_markers`。
   - **Seedance 2.6 / 2.5 Flash**：`server/apimart.mjs` 的 `videoFamilyFor()` 正则仅匹配 `seedance-2.5`，导致 `seedance-2-5-flash`、`seedance-2-6`、`seedance-2-6-flash` 全部掉进 `generic` 族——既无法开启原生音频，带参考视频时还会被防呆误拒。
   - **图像 `resolution` 缺失**：`buildImagePayload()` 从未发送 `resolution` 字段，导致 2K/4K/8K 画幅档位在 APIMart 侧全部失效（默认回退最低档）。
   - **音频上传与视频上传大小校验偏差**：`POST /v1/uploads/audios` 未接；视频上传本地放行 200MB 但官方上限是 50MB，图片本地截断 20MB 但官方已放宽至 30MB。
3. **Seed Audio 1.5 是漫剧「一键出海译配 + 音轨拆解 + 角色配音」的隐藏王牌**：
   - 单一端点 `POST /v1/audios/generations` 同时支持多参考音色合成、**6 轨智能分轨（人声/音效/BGM 分离，$0.05/分钟）**、**30 语种视频翻配并直出双语 SRT 字幕（$0.60/分钟）**，配套自有音色 CRUD（`/v1/audios/voices`）。
4. **三家 Context Caching（提示词缓存）+ Account 单笔实扣对账可直接省成本、堵漏损**：
   - 创意会话/长剧本反复喂给 Claude/Gemini/OpenAI 时，接入 `cache_control` / Responses 缓存可直降长前缀输入成本 50%~90%；接入 `GET /v1/logs/requests/{id}` + `GET /v1/pricing/model` 可闭环解决昨日《价目表审计报告》暴露的计费对账与自动同步问题。
5. **明确澄清两项无须投入的方向**：
   - `docs.apib.ai/cn` **没有 3D 生成 API**，也 **没有 MiniMax Music API**，无需围绕 APIMart 规划这两类能力。

---

## 二、全量渠道 API 对照清单（按 9 大分类）

> **对接状态定义**：
> - **已完整对接**：端点已接入且核心参数、响应解析、错误处理与计费闭环完整；
> - **部分对接**：端点已打通，但仅覆盖部分模型/模式，或关键请求/响应参数缺失、存在截断/误拦截；
> - **未对接**：代码库未调用该端点（或在目录映射中被标记为 `catalog-only` 屏蔽）。

### 2.1 文本 / LLM 与模型元数据（Texts & Models · 11 篇手册 / 9 项能力）

| 分类 | 渠道 API 端点 | 支持模型 | 平台是否已对接 | 缺失能力与参数说明（代码定位） |
| --- | --- | --- | --- | --- |
| 模型目录 | `GET /v1/models`（支持 `?expand=category,capabilities,schema`） | 全站 260+ 模型 | **部分对接** | `server/apimart.mjs:429` 仅使用 `?expand=category`；未利用 `expand=schema` 动态获取各模型参数契约（分辨率/时长/音频能力），导致代码硬编码正则与白名单易过期 |
| 模型契约 | `GET /v1/models/{id}/schema`（别名 `/v1/model-schema`） | 全站支持契约的模型 | **未对接** | 可返回模型支持的参数范围与校验规则，用于前端动态表单与提交前预校验 |
| 通用对话（流式/非流式） | `POST /v1/chat/completions`（另含 `/api/v1/chat/completions` 默认非流式入口） | GPT-4o/5/6、Claude 4/5、Gemini 2.5/3/4、DeepSeek V3/V4、Qwen 3.x、GLM、Kimi、MiniMax M2/M3 等 120+ 模型 | **已完整对接** | `server/app.ts`（`/api/text`、`/api/vision`、`/api/video-vision`、`/api/video/analyze`）与 `server/apimart.mjs` 已完整兼容 `{code,data}` 与裸 OpenAI 响应、SSE 流式及工具调用；**小缺口**：未透传 Claude/Gemini 的 `cache_control` 缓存参数，且对 APIMart 过滤了 `thinking` 字段（`app.ts:8707`） |
| OpenAI Responses | `POST /v1/responses` | GPT-5 / GPT-6 / `gpt-*-sol` / `o*` 推理系列、`qwen3.8-max` | **部分对接** | `server/apimart.mjs:942` 仅在 `toolMode && (gpt-*-sol \| o*)` 时触发非流式调用；**缺失**：① 非推理/普通对话未启用；② 未支持流式 SSE；③ 未支持内置工具（`web_search`、`file_search`、远程 MCP）；④ 未支持 OpenAI 30min/12h Context Cache（`ttl`/`mode`） |
| Claude 原生消息 | `POST /v1/messages` | Claude Opus / Sonnet / Haiku / Fable 全系 | **未对接** | 平台调用 Claude 均走 `/v1/chat/completions` 兼容层；缺失原生 `thinking`（Extended Thinking 精细预算）、`system` 块级 `cache_control`、原生 PDF/文档块与上游无包装透传 |
| Claude Token 计数 | `POST /v1/messages/count_tokens` | Claude 全系 | **未对接** | 无法在调用前精确计算 Claude 上下文 Token 数（当前依赖字符数粗估） |
| Gemini 原生协议 | `POST /v1beta/models/{model}:generateContent` / `:streamGenerateContent` | Gemini 2.5 / 3 / 3.5 / 4 全系 | **未对接** | 缺失原生 `fileData`（大视频/音频 URI 直传）、原生 `cachedContent` 显式缓存及原生 `generationConfig` 精细控制 |
| 上下文缓存指南 | OpenAI（`/v1/responses`）/ Claude（`/v1/messages` & `/chat/completions`）/ Gemini（`/v1beta` & `/chat/completions`） | GPT-5+/6、Claude 4/5、Gemini 3/4、Qwen 3.8 Max | **未对接** | 平台所有长剧本/知识库/多轮创意会话均未携带 `cache_control` 或缓存 TTL 参数，无法享受上游 50%~90% 重复前缀折扣 |
| 文本嵌入 | `POST /v1/embeddings` *(手册未单列，`/v1/models` 与定价表在列)* | `text-embedding-3-large`、`text-embedding-3-small`、`text-embedding-ada-002` | **未对接** | `server/apimart.mjs:276` 显式标 `catalog-only`（知识库检索未复用 APIMart Embedding） |

---

### 2.2 图像生成与编辑（Images · 58 篇手册 / 19 个端点）

> 全站共 **39 篇** 通用图像模型手册（覆盖 55+ 款模型，统一走 `POST /v1/images/generations`）+ **19 篇** Midjourney 专用手册（17 个独立端点 + 2 篇最佳实践/工作流）。

| 分类 | 渠道 API 端点 | 支持模型 | 平台是否已对接 | 缺失能力与参数说明（代码定位） |
| --- | --- | --- | --- | --- |
| 通用图像生成与编辑 | `POST /v1/images/generations` | **Seedream**：4.0 / 4.5 / 5.0-lite / 5.0-pro / 5.0-flash / 5.5<br/>**Nano Banana (Gemini)**：2.5-flash / 3-pro / 3.1-flash / 3.1-flash-lite / 2.1(-ext) / 3(-ext)<br/>**GPT-Image**：2 / 2-official / 2.5-(flare/sunburst/ext) / 2.6-(flare/sunburst/ext)<br/>**FLUX**：2-(pro/max/flex) / kontext-(pro/max) / 3-image / 3-image-klein / 3.1-image<br/>**Kling**：v4-image / v4-long-image<br/>**Grok Imagine**：1.5 / image / image-quality / 2.0-ext / 2.0-official<br/>**其他**：`wan2.7-image(-pro)`、`qwen-image-2.0/3.0(-pro)`、`minimax-h3-image(-highspeed)`、`mai-image-2.6/2.7(-flash)`、`hy-image-v3.5-preview`、`muse-image-2-ext`、`z-image-turbo` | **部分对接** | `server/apimart.mjs:575` `buildImagePayload()` 仅提交 `model/prompt/size/n/image_urls/watermark`。<br/>**核心缺失参数**：<br/>1. **`resolution` 未发送**：`app.ts:13972` 未传 `resolution`，`buildImagePayload` 也无该字段，导致 `1K/2K/4K/8K` 高清档位全部失效；<br/>2. **局部重绘 `mask_url` / `bounding_boxes` 未接**（GPT-Image 2/2.5/2.6、Nano Banana 3、FLUX 3/3.1、Kling V4、MAI 2.6/2.7、MiniMax H3 Image）；<br/>3. **透明背景 `background` / 分层 OCR**（Seedream 5.0/5.5、Nano Banana 3、GPT-Image 2.5/2.6、MAI 2.7）；<br/>4. **Grok 2.0 Ext 图层分割与选区编辑**（`operation: "segment"` / `"region_edit"`、`selection_regions`、`boxes`）；<br/>5. **联网搜索增强**（`google_search` / `google_image_search` / `grounding`）；<br/>6. **SVG / GIF 输出**（GPT-Image 2.6 `svg` / `output_format`）、`quality`、`seed`、`output_format`、`nsfw_check`、`webhook`、`official_fallback`、Kling V4 电商长图排版参数 |
| 图像编辑专用入口 | `POST /v1/images/edits` | 支持编辑的模型 *(Webhook 文档提及)* | **未对接** | 平台所有图生图/精修（`/api/generate`、`/api/character/face-refine`、`/api/asset/refine`）均走 `/v1/images/generations` + `image_urls` |
| Midjourney 文生图/图引导 | `POST /v1/midjourney/generations` / `.../imagine` | `midjourney`（v6/v6.1/v7/v8.1/v8.2/niji 6/8） | **未对接** | 目录虽把 `midjourney` 归入 `image`，但平台未实现 MJ 专用端点、原生参数（`--ar/--s/--cref/--sref`）与四宫格交互 |
| Midjourney 多图融合 | `POST /v1/midjourney/generations/blend` | `midjourney` | **未对接** | 2–4 张图无提示词融合 |
| Midjourney 图生文 | `POST /v1/midjourney/generations/describe` | `midjourney` | **未对接** | 同步 1–3s 从图片反推 4 组 MJ 提示词 |
| Midjourney 整图重绘 | `POST /v1/midjourney/generations/edits` | `midjourney` | **未对接** | 原图 + 提示词整体改背景/转风格 |
| Midjourney 放大选图 | `POST /v1/midjourney/generations/upscale` | `midjourney` | **未对接** | 从四宫格选 U1–U4 出单图 |
| Midjourney 变体（普通/强/弱） | `POST /v1/midjourney/generations/variation` / `high-variation` / `low-variation` | `midjourney` | **未对接** | 四宫格 V1–V4 与单图强/弱变体（3 个端点） |
| Midjourney 重摇/重塑 | `POST /v1/midjourney/generations/reroll` / `remix-subtle` / `remix-strong` | `midjourney` | **未对接** | 原提示词整格重摇与单图重塑（2 类端点） |
| Midjourney 扩图/平移 | `POST /v1/midjourney/generations/zoom` / `pan` | `midjourney` | **未对接** | 单图四周 Zoom Out 扩画幅与上下左右 Pan 拼接全景（2 个端点） |
| Midjourney 局部重绘 | `POST /v1/midjourney/generations/inpaint` + `.../modal` | `midjourney` | **未对接** | Vary (Region) 两步式局部蒙版重绘（2 个端点） |
| Midjourney 图生视频 | `POST /v1/midjourney/generations/video` | `midjourney` | **未对接** | MJ i2v ~5s 固定 FAST 视频生成 |
| Midjourney 任务查询 | `GET /v1/midjourney/{task_id}` | `midjourney` | **未对接** | MJ 风格查询端点（也可回退 `/v1/tasks/{task_id}`） |

---

### 2.3 视频生成与编辑（Videos · 55 篇手册 / 3 个端点）

> 全站共 **54 篇** 视频模型手册走 `POST /v1/videos/generations` + **1 篇** 虚拟人像资产库 `POST /v1/seedance2/private-avatar`。

| 分类 | 渠道 API 端点 | 支持模型 | 平台是否已对接 | 缺失能力与参数说明（代码定位） |
| --- | --- | --- | --- | --- |
| 统一视频生成/参考/编辑 | `POST /v1/videos/generations` | **Seedance**：1.0-pro-(fast/quality) / 2.0(-fast) / 2.5 / 2.5-flash / 2.6 / 2.6-flash<br/>**Kling**：v2.6 / v2.6-motion-control / v3 / v3-omni / 3.0-turbo / v3-motion-control / v4 / v4-flash / v4.5-preview / video-o1<br/>**Wan**：2.5-preview / 2.6 / 2.6-i2v-flash / 2.7 / 2.7-r2v / 2.7-videoedit / 3.0-video(-prime)<br/>**MiniMax**：Hailuo-02 / Hailuo-2.3(-Fast) / H3 / H3-Lite / H3-Max / H3-Context-IR / H3-Regeneration<br/>**VEO3**：veo3.1-lite / veo3.1-(fast/quality)-official<br/>**Vidu**：Q3 / Q3-mix / Q3-pro / Q4-preview<br/>**Gemini Omni**：flash-preview / 1.1-flash(-ext) / 1.2-flash(-ext)<br/>**PixVerse**：v6 / v6-max / v7<br/>**其他**：`apimart-zoe`、`Bach-1.0-Pro-(Film/Ads)`、`flux-3-video`、`flux-3.1-video`、`grok-imagine-video(-1.5/ext)`、`happyhorse-1.0/1.1`、`happywan(-prime)`、`magi-2`、`muse-video-2-ext`、`skyreels-v4-(fast/std)` | **部分对接** | `server/apimart.mjs:620` 仅对 `seedance-2.5` 与 `kling-v3` 做了专用适配，其余全部走 `generic` 兜底。<br/>**7 大核心缺口**：<br/>1. **`seedance-2-5-flash` / `2-6` / `2-6-flash` 漏匹配（Bug）**：`videoFamilyFor()` 正则未覆盖这三款，掉入 `generic` 后**无法开原生音频**，且带参考视频触发 `apimart.mjs:721` 防呆直接报错；<br/>2. **多模型原生音频与音频参考被锁死**：除 `seedance-2.5` 外，`kling-v3/v4/v4.5`、`veo3.1`、`viduq3/q4`、`wan2.6/2.7/3.0`、`flux-3/3.1`、`magi-2`、`MiniMax-H3`、`HappyWan`、`PixVerse V7`、`apimart-zoe`、`Bach-1.0` 均已支持原生音画同出或音频参考，平台一律锁死 `generate_audio: false` / `audio: false`；<br/>3. **非 Seedance 的 `omni_reference_task_type` 缺失**：`kling-v4(-flash)`、`magi-2`、`happywan`、`apimart-zoe`、`gemini-omni-1.2-flash` 均支持该参数（参考/编辑/延长），`generic` 未传；<br/>4. **草稿二步出片 `draft` / `draft_task_id` 未接**（Seedance 2.5/2.6、apimart-zoe、FLUX 3/3.1）；<br/>5. **多参考视频与多参考音频截断**：Seedance 2.5/2.6 支持最多 10 视频 + 10 音频（`audio_urls`），平台仅取 1 视频 + 1 `audio_url`；<br/>6. **6 个工具模型被屏蔽**：`MiniMax-H3-Context-IR`、`MiniMax-H3-Regeneration`、`wan2.7-videoedit`、`kling-v2-6-motion-control`、`kling-v3-motion-control` 未接入；**且 `veo3.1-lite`（实为 4K 文生视频模型）被误列入 `VIDEO_UTILITY_MODELS` 屏蔽**；<br/>7. **高级参数未透传**：`output_format`（MOV）、`seed`、`negative_prompt`、`prompt_extend`、`shot_type`（多镜头）、`mid_frame_images`（SkyReels 中间关键帧）、`return_last_frame`、客户端时长被 `SHOT_SECONDS_MAX=12` 截断（多款模型已支持 30s~60s） |
| Seedance 私域虚拟人像资产 | `POST /v1/seedance2/private-avatar`（及 `/v1/seedance2/private-avatar/assets`） | `seedance-2.0` / `2.5(-flash)` / `2.6(-flash)` | **未对接** | 批量提交最多 20 个虚拟人像素材并创建/复用资产组，过审后可在 Seedance 2.x 中稳定调用角色人像（避免实人风控拦截），对漫剧固定主角一致性价值高 |
| 视频任务专用查询别名 | `GET /v1/videos/generations/{task_id}` | Kling V4 / PixVerse V6 Max / Wan 3.0 文档提及 | **已通过统一接口覆盖** | 平台统一通过 `GET /v1/tasks/{task_id}?language=zh` 轮询，兼容全部视频任务 |

---

### 2.4 语音 / TTS / ASR / 多模态音频（Audios 非音乐部分 · 4 篇手册 / 7 项端点）

| 分类 | 渠道 API 端点 | 支持模型 | 平台是否已对接 | 缺失能力与参数说明（代码定位） |
| --- | --- | --- | --- | --- |
| TTS 文字转语音 | `POST /v1/audio/speech` | `gpt-4o-mini-tts` | **部分对接** | `server/apimart.mjs:1214` 已接，支持 `instructions` 表演指令与语速；**缺口**：输出格式硬编码默认 `mp3`（文档重点支持 `wav`/`opus`/`aac`/`flac`/`pcm` 无损/流式格式），音色固定 6 个；另计费端 `price-catalog.mjs` 按字符计价存在 ~9.7x 倒挂 |
| ASR 语音转录 | `POST /v1/audio/transcriptions` | `whisper-1` *(目录另含 `gpt-4o-transcribe` / `gpt-4o-mini-transcribe`)* | **未对接** | `server/apimart.mjs:341` 显式标 `catalog-only`；支持 99 语言、25MB 文件，直出 `json`/`text`/`srt`/`vtt`（$0.0048/分钟），可直接用于参考视频抽字幕、配音校准与剧本文案反推 |
| Seed Audio 1.5 多模态音频 | `POST /v1/audios/generations` | `seed-audio-1.5` | **未对接** | **全能音频旗舰**（异步走 `/v1/tasks/{task_id}`）：<br/>• `task_type="generate"`：文字/参考音频（最多 6 条）/参考图/参考视频生成带时间轴标记 `[0.5s:6s]` 与 `@音频1` 克隆音色的音频，支持 `speech_rate`/`loudness_rate`/`pitch_rate` 及直出 `subtitles.srt`（$0.15/分；带视频 $0.90/分）；<br/>• `task_type="separate"`：按自然语言将混音拆成最多 6 条音轨（`speaker`/`sfx`/`bgm`/`composite`，**$0.05/分**）；<br/>• `task_type="dubbing"`：**30 语种视频翻配**（支持术语表 `glossaries`、自定义译文 SRT、对白增强，直出配好音视频 + 双语 SRT 字幕，**$0.60/分**） |
| Seed Audio 1.5 自有音色管理 | `POST /v1/audios/voices`<br/>`GET /v1/audios/voices`<br/>`GET /v1/audios/voices/{id}`<br/>`DELETE /v1/audios/voices/{id}` | `seed-audio-1.5` | **未对接** | 4 个完整 CRUD 端点：上传人声样本注册自有音色，换取 `file://voice-...` 供 Seed Audio 1.5 跨分镜复用固定角色声线 |

---

### 2.5 音乐生成 API（Music · 53 篇手册 / 44 项端点 —— 详见第三章专项核查）

> 本节仅列汇总锚点，**44 项音乐端点的全量逐条对照、已接/未接核查与优先接入路线图见第三章**。

| 引擎体系 | 官方手册页数 | 独立端点/能力数 | 支持模型与版本 | 平台是否已对接 | 简要现状 |
| --- | ---: | ---: | --- | --- | --- |
| **Flow Music** *(Google Lyria 底座)* | 18 | 10 | `flowmusic`（`lyria-3-pro` / `lyria-3.5` / `lyria-4`） | **部分对接（2/10）** | 仅接主生成 + 任务查询；前端未传 `version`/`bpm`/`seed`、截断 240s、丢弃 `clip_id`；其余 8 项编辑/分轨/翻唱/歌词/上传/下载/MV 全未接 |
| **AI Music API** *(Suno 底座)* | 35 | 34 | `ai-music` / `suno`（`v6.1` / `v6.1-wild` / `v6` / `v6-wild` / `v6-mini` / 自定义模型） | **未对接（0/34）** | `apimart.mjs:370` 显式标 `catalog-only` 屏蔽；全套 34 项能力（含 $0.05 作曲、$0.0096 音效、$0.0008 歌词对轴/BPM、分轨、翻唱、续写、Persona）全部未接 |
| **MiniMax Music** | 0 | 0 | — | **渠道未上架** | 经核查 `docs.apib.ai/cn` 与 `/v1/models` 均未提供 MiniMax Music API |

---

### 2.6 内容审核（Moderations · 1 篇手册 / 1 个端点）

| 分类 | 渠道 API 端点 | 支持模型 | 平台是否已对接 | 缺失能力与参数说明 |
| --- | --- | --- | --- | --- |
| 图文内容审核 | `POST /v1/moderations` | `omni-moderation-latest` | **未对接** | `server/apimart.mjs:276` 标 `catalog-only`；支持单文本、文本数组及图文混合（公网 URL / base64）审核，可用于面向 C 端/多租户出图出片前置风控（$0.16/1M tok） |

---

### 2.7 文件上传管理（Uploads · 3 篇手册 / 3 个端点）

| 分类 | 渠道 API 端点 | 支持格式与官方上限 | 平台是否已对接 | 缺失能力与参数说明（代码定位） |
| --- | --- | --- | --- | --- |
| 上传图片 | `POST /v1/uploads/images` | JPEG/PNG/GIF/WebP，默认上限 **30MB**；支持 `?retention_days=3\|7\|15\|30` | **已完整对接** | `server/apimart.mjs:449` & `app.ts:10926` 已对接；**偏差**：本地校验仍写死 `20MB`（保守于官方最新 30MB），未暴露 `retention_days` 参数 |
| 上传视频 | `POST /v1/uploads/videos` | MP4/MOV/WebM，默认上限 **50MB**；支持 `?retention_days=3\|7\|15\|30` | **部分对接** | `server/apimart.mjs:517` & `app.ts:10926` 已对接；**风险偏差**：本地 `MAX_VIDEO_UPLOAD_BYTES` 设了 **200MB**，而官方文档明确上限 **50MB**（超 50MB 会被上游直接 413 拒绝）；未透传 `retention_days` |
| 上传音频 | `POST /v1/uploads/audios` | MP3/WAV/M4A，默认上限 **15MB**；支持 `?retention_days=3\|7\|15\|30` | **未对接** | `server/app.ts:2739` `resolveApimartAudioRef()` 把本地音频转成 `data:audio/...;base64,...` 塞进 JSON，未走 `/v1/uploads/audios`；接入该端点是后续 Suno `uploadTask`/`inspo`/`createVoice`、Flow Music `uploadAudioFlowMusic`、Seed Audio 1.5 与 Seedance 多音频参考的共同基础设施 |

---

### 2.8 任务管理（Tasks · 2 篇手册 / 2 项能力）

| 分类 | 渠道 API 端点 | 适用范围 | 平台是否已对接 | 缺失能力与参数说明（代码定位） |
| --- | --- | --- | --- | --- |
| 异步任务查询 | `GET /v1/tasks/{task_id}?language=zh` | 图像 / 视频 / Seed Audio / 虚拟人像等统一异步任务 | **已完整对接** | `server/apimart.mjs:776,804` 已实现 `getTask`、`pollTask`（含 40 次瞬断退避重试）及 `/api/seedance/recover` 断点捞回 |
| 任务完成回调（Webhook） | 提交任务时携带 `webhook` + 签名校验（覆盖 `/v1/images/generations`、`/v1/videos/generations`、`/v1/images/edits` 等） | 全部支持回调的异步任务 | **未对接** | 目前全靠后端常驻轮询（最长 12 分钟）；在云端多用户部署下，接入 Webhook 可大幅减少空轮询连接占用、避免服务端重启导致任务失联 |

---

### 2.9 账户与账单对账管理（Account · 4 篇手册 / 8 个端点）

| 分类 | 渠道 API 端点 | 功能说明 | 平台是否已对接 | 缺失能力与参数说明 |
| --- | --- | --- | --- | --- |
| 令牌余额 | `GET /v1/balance` | 查询当前 API Key 剩余/已用额度（支持 CORS） | **未对接** | 管理后台无法主动监控上游池余额水位并提前告警（目前只能等业务请求炸 402 才发现） |
| 用户总余额 | `GET /v1/user/balance` | 查询账号级总余额与已用额度 | **未对接** | 同上，缺失运营资金池水位看板与低余额告警 |
| 消费用量查询 | `GET /v1/usage`（兼容 `GET /v1/dashboard/billing/usage`） | 按时间范围、模型、日维度聚合 USD 消费、Credits、请求数与 Token 量 | **未对接** | 无法做上游真实账单 vs 平台账本的日级对账 |
| 消费日志导出 | `POST /v1/logs/export` | 导出指定时间范围消费日志 | **未对接** | 缺失财务对账原始凭证导出 |
| 单笔请求实扣查询 | `GET /v1/logs/requests/{id}` | 按 `request_id` 或 `task_id` 精确查单笔调用实扣金额 | **未对接** | **高价值**：可作为异步任务/流式对话未返回 `cost` 字段时的权威兜底结算来源，彻底堵住价目表误差导致的穿仓 |
| 分页同步消费/错误日志 | `GET /v1/logs/requests` | 按时间范围 + cursor 分页拉取每笔消费与失败记录 | **未对接** | 支持平台后台定时自动对账与异常失败率监控 |
| 账户适用价查询 | `GET /v1/pricing/model`（公开版 `GET /api/pricing/model`） | 按模型 + 分辨率/时长/质量/数量查当前账户实际折后价 | **未对接** | 可驱动平台 `price_rules` 自动同步官价，替代手工维护 260+ 模型价目表 |

---

### 2.10 3D 生成（核查结论）

- 经全面核查 `https://docs.apib.ai/cn`（`sitemap.xml` 全量 URL、`_llms/en/api-manual.txt` 192 页总索引及站点语义检索 `q=3d`），**APIMart / apib.ai 渠道当前无任何 3D 生成（文生 3D / 图生 3D / 贴图 / 绑定）API**。
- 平台当前 3D 道具与参考摄入链路（`/api/itch-props`、`/api/cc0-props`、`/api/shot-3d/ingest-reference`）均独立于 APIMart，无对应缺失项。

---

## 三、重点专项核查：音乐生成 API 全景对比与接入路线图

### 3.1 渠道音乐 API 体系全景

`docs.apib.ai/cn` 的音乐生成能力共占 **53 篇** 文档（占全站文档 **27.7%**），由两大完全独立的上游引擎构成，共用统一入口前缀 `/v1/music/*` 与异步任务查询 `GET /v1/music/tasks/{task_id}`：

1. **Flow Music（底层 Google Lyria 3 Pro / Lyria 3.5 / Lyria 4）**：共 **18 篇手册 / 10 个独立端点**。以 `clip_id` 串联生成与后续编辑，支持时长精准控制（Lyria 4 达 300s）与 BPM 控制，单次生成 1 首，统一 $0.06/次。
2. **AI Music API（底层 Suno，模型标识 `ai-music` / 兼容旧标识 `suno`）**：共 **35 篇手册 / 34 个独立端点**。支持 `v6.1` / `v6.1-wild` / `v6` / `v6-wild` / `v6-mini` 及自定义微调模型（`custom_model_id`），以 `task_id + audio_index` 串联工作流，覆盖作曲、作词、**音效生成**、灵感参考、翻唱、续写、换段、人声/伴奏叠加、双轨/全量多轨分离、母带、歌手 Persona、裁剪/淡入淡出/变速、**歌词逐句时间轴**、**BPM 分析**、MIDI、MV 渲染等全链路音频制作工具。
3. **关联音频引擎（Seed Audio 1.5）**：虽归类于通用音频（`/v1/audios/generations`），但提供 **按自然语言 6 轨音频分离（拆 `speaker`/`sfx`/`bgm`，仅 $0.05/分）** 与 **多模态音画/配乐生成**，与音乐工作流高度互补。
4. **未上架说明**：`docs.apib.ai/cn` 当前 **没有 MiniMax Music API**。

---

### 3.2 平台当前音乐生成实际实现深度拆解

平台当前涉及音乐生成的全部代码集中在 4 处：
- [`server/apimart.mjs:352-371`](file:///Users/mjy/ai-comic-drama/server/apimart.mjs#L352-L371)：目录映射仅放行 `lowerId === 'flowmusic'`（`runtime: 'ready'`），将其余所有音乐模型（包括 `suno` / `ai-music`）硬编码标为 `catalog-only`（原因：`"音乐生成，当前版本未验证（画布请用 flowmusic）"`）。
- [`server/apimart.mjs:758-803`](file:///Users/mjy/ai-comic-drama/server/apimart.mjs#L758-L803)：实现了 `submitMusic`（`POST /v1/music/generations`）、`pollMusicTask`（`GET /v1/music/tasks/{task_id}?language=zh`）和 `musicUrlFromTask`（仅取 `result.music[0]` 的 `audio_url` / `wav_url` / `file_url`）。
- [`server/app.ts:11618-11748`](file:///Users/mjy/ai-comic-drama/server/app.ts#L11618-L11748)：暴露 `POST /api/music`，硬性校验 `provider.kind === 'apimart'` 且模型固定写死 `"model": "flowmusic"`；接收 `title`、`length`（**硬截断 `1–240` 秒**）、`sound_prompt`、`lyrics`、`bpm`、`version`，轮询后只下载音频文件返回 `{ ok, url, engine, seconds, taskId, elapsed }`。
- [`src/App.tsx:4024-4035`](file:///Users/mjy/ai-comic-drama/src/App.tsx#L4024-L4035) & [`src/api.ts:584-615`](file:///Users/mjy/ai-comic-drama/src/api.ts#L584-L615)：画布音频卡调用 `generateMusic`，但 **只传了 `soundPrompt`、`lyrics`、`title`、`length`（上限 240s）**——连后端已经预留的 `version`（切 `lyria-3.5`/`lyria-4`）和 `bpm` 都**没有传**！同时卡片只保存 `url`，完全丢弃了 `taskId`、`clip_id`、`lyrics`、`lyrics_timing_markers`、`wav_url`、`image_url`（封面），导致一切二次编辑动作无从谈起。

> [!WARNING]
> **计费倒挂提醒**：`server/billing/price-catalog.mjs` 中 `flowmusic` 当前按 `0.20 Credits/次`（售 `0.24`）计费，而官方黄金实付价为 `$0.06/次`（`0.60 Credits`），存在 **2.5x 倒挂**；接入更多音乐子能力时务必同步接入分动作计费或优先走上游返回的 `credits_cost` 实扣结算。

---

### 3.3 全部音乐生成 API 逐条对照总表（共 44 项）

#### A. Flow Music 系列（10 个独立端点，对应 18 篇手册）

| # | 子能力 | 渠道 API 端点 | 支持版本/模型 | 官方黄金价 (USD) | 核心参数 / 产物 | 平台对接状态 | 缺失细节说明 |
| ---: | --- | --- | --- | ---: | --- | --- | --- |
| 1 | **文生音乐（主生成）** | `POST /v1/music/generations` | `flowmusic` (`lyria-3-pro` / `lyria-3.5` / `lyria-4`) | **$0.06/次** | `sound_prompt`/`lyrics`/`title`/`bpm`/`length`(1–300s)/`version`/`seed`；返回 `clip_id`/`audio_url`/`wav_url`/`lyrics_timing_markers`/`image_url` | **部分对接** | 后端未传 `seed`、时长硬截 `240s`（损失 Lyria 4 的 300s）、丢弃 `clip_id`/`lyrics_timing_markers`/`wav_url`/`image_url`；**前端未暴露 `version` 切换与 `bpm` 输入** |
| 2 | **音乐任务查询** | `GET /v1/music/tasks/{task_id}` | `flowmusic` / `ai-music` 通用 | 免费 | 查询状态/进度/费用/产物数组 | **已完整对接** | `pollMusicTask` 已对接；但未把 `clip_id`/`music[]` 多首结构透传给上层 |
| 3 | **生成歌词** | `POST /v1/music/generations/lyricsFlowMusic` | `flowmusic` | **$0.02/次** | `prompt` → 返回带段落标记歌词，可回填作曲 | **未对接** | 缺失前端「一键生成歌词」能力 |
| 4 | **音乐延伸（续写）** | `POST /v1/music/generations/extendFlowMusic` | `flowmusic` (`lyria-3-pro` / `3.5` / `4`) | **$0.06/次** | `clip_id` + `extend_from_s` + 编辑指令 | **未对接** | 需先落盘保存 `clip_id`；用于把 30s BGM 拉长匹配整集时长 |
| 5 | **片段替换（局部重作）** | `POST /v1/music/generations/replaceFlowMusic` | `flowmusic` (`lyria-3-pro` / `3.5` / `4`) | **$0.06/次** | `clip_id` + `start_s` + `end_s` + 编辑指令 | **未对接** | 局部修改副歌/间奏而不整首重抽 |
| 6 | **Cover 风格改编（翻唱）** | `POST /v1/music/generations/coverFlowMusic` | `flowmusic` (`lyria-3-pro` / `3.5` / `4`) | **$0.06/次** | `clip_id` + `instruction` + `strength` | **未对接** | 同一主题旋律改编为悲伤/燃向/古风等不同情绪变奏 |
| 7 | **词曲分离（人声/伴奏）** | `POST /v1/music/generations/stemsFlowMusic` | `flowmusic` | **$0.06/次** | `clip_id` → 返回 zip 分轨包（人声 + 伴奏） | **未对接** | 性价比最高的人声/伴奏分离（比 Suno $0.10 便宜 40%），极适合漫剧消人声留纯 BGM |
| 8 | **上传外部音频换 `clip_id`** | `POST /v1/music/generations/uploadAudioFlowMusic` | `flowmusic` | **$0.01/次** | `audio_url` → 返回 `clip_id` | **未对接** | 让本地导入的参考音乐也能进 Flow Music 做续写/改编/分轨 |
| 9 | **无损音频导出** | `POST /v1/music/generations/downloadAudioFlowMusic` | `flowmusic` | **$0.02/次** | `clip_id` + `format`(`wav`/`mp3`) | **未对接** | 导出母带级无损 WAV 供成片混音 |
| 10 | **音乐视频渲染** | `POST /v1/music/generations/videoClipFlowMusic` | `flowmusic` | **$0.02/次** | `clip_id` + `preset`(`simple`/`modern`/`player`) → MP4 | **未对接** | 一键渲染带播放器动效的歌曲展示短视频 |

#### B. AI Music API / Suno 系列（34 个独立端点，对应 35 篇手册）

> 注：Suno 主生成与 Flow Music 共用 `POST /v1/music/generations`（传 `model: "ai-music"` 或 `"suno"`），查询共用 `GET /v1/music/tasks/{task_id}`。下表按业务能力分组完整列出全部 34 个端点（当前平台 **0/34 全部未对接**）。

| # | 能力分组 | 子能力 | 渠道 API 端点 | 支持版本 | 官方黄金价 (USD) | 核心参数 / 特色价值 | 平台状态 |
| ---: | --- | --- | --- | --- | ---: | --- | --- |
| 11 | **核心生成** | **生成音乐（主生成）** | `POST /v1/music/generations` (`model: "ai-music"`) | `v6.1` / `v6.1-wild` / `v6` / `v6-wild` / `v6-mini` / 自定义模型 | **$0.05/次** *(Max 模式 2x)* | `custom`(灵感/歌词模式)、**`instrumental`(纯音乐)**、`style`、`negative_tags`、`vocal_gender`、`style_weight`、`weirdness_constraint`、`audio_weight`、`variety`、`max_mode`、`audio_format`、`duration`(10–360s)、`persona_id`；每次常出 2 首供挑选 | **未对接** |
| 12 | 核心生成 | **音乐任务查询** | `GET /v1/music/tasks/{task_id}` | 通用 | 免费 | 与 Flow Music 同路径；Suno 返回 `data.result.music[]` 多首数组及 `audio_id`/`duration`/`lyrics`/`image_url` | **未对接** *(仅 FlowMusic 消费单首)* |
| 13 | 核心生成 | **音效生成（SFX）** | `POST /v1/music/generations/sounds` | `v6` / `v6.1` 全系 | **$0.0096/次** | 文字描述直出环境音/拟音/转场音效（雷雨、刀剑、脚步、悬疑低音等），**成本不到 1 美分** | **未对接** |
| 14 | 核心生成 | **生成歌词** | `POST /v1/music/generations/lyrics` | 无版本维度 | **$0.008/次** | 按主题生成完整结构化歌词，比 Flow Music 便宜 60% | **未对接** |
| 15 | 核心生成 | **灵感参考生曲（Inspo）** | `POST /v1/music/generations/inspo` | `v6` / `v6.1` / 自定义 | **$0.068/次** | 直接传 1–4 段公网 `audio_urls` 作风格灵感参考生成新歌（无需先走 uploadTask） | **未对接** |
| 16 | 核心生成 | **标签增强** | `POST /v1/music/generations/upsampleTags` | 无版本维度 | **$0.004/次** | 自动扩写优化简短风格提示词，提升出曲命中率 | **未对接** |
| 17 | 核心生成 | **样本转歌曲（Sample）** | `POST /v1/music/generations/sample` | `v6` / `v6.1` / 自定义 | **$0.05/次** | 截取源轨 `start_s~end_s` 样本采样再创作成完整新歌 | **未对接** |
| 18 | **导入与再创作** | **上传音频换源任务** | `POST /v1/music/generations/uploadTask` | 无版本维度 | **$0.004/次** | 导入公网音频 `audioFilePath`，产出 `task_id` 供翻唱/续写/加人声/加伴奏引用 | **未对接** |
| 19 | 导入与再创作 | **上传音频并翻唱** | `POST /v1/music/generations/uploadCover` | `v6` / `v6.1` / 自定义 | **$0.05/次** | 一步到位：直接传 `audio_url` + `tags` + `instrumental` 完成翻唱/纯音乐改编 | **未对接** |
| 20 | 导入与再创作 | **上传音频并延伸** | `POST /v1/music/generations/uploadExtend` | `v6` / `v6.1` / 自定义 | **$0.05/次** | 一步到位：直接传 `audio_url` + `continue_at` 续写拉长外部 BGM | **未对接** |
| 21 | 导入与再创作 | **续写延长（Extend）** | `POST /v1/music/generations/extend` | `v6` / `v6.1` / 自定义 | **$0.05/次** | 基于已有 `task_id + audio_index` 从 `continue_at` 续写延长 | **未对接** |
| 22 | 导入与再创作 | **风格翻唱（Cover）** | `POST /v1/music/generations/coverSong` | `v6` / `v6.1` / 自定义 | **$0.05/次** | 用新风格 `tags` 翻唱已有生成歌曲（保留旋律改情绪/编曲） | **未对接** |
| 23 | 导入与再创作 | **混搭再创作（Mashup）** | `POST /v1/music/generations/mashup` | `v6` / `v6.1` / 自定义 | **$0.05/次** | 传入 2 个 `task_ids` 融合混搭两首歌 | **未对接** |
| 24 | **分轨与编曲叠加** | **分轨提取（Stems）** | `POST /v1/music/generations/stems` | 无版本维度 | **$0.10/次** | 分离指定音轨（如 `stem_type` 提取纯人声或纯伴奏） | **未对接** |
| 25 | 分轨与编曲叠加 | **全量多轨分离（Stems All）** | `POST /v1/music/generations/stemsAll` | 无版本维度 | **$0.24/次** | 一次拆出鼓/贝斯/人声/和声/吉他/键盘等全部独立分轨 | **未对接** |
| 26 | 分轨与编曲叠加 | **添加人声（Add Vocals）** | `POST /v1/music/generations/addVocals` | `v6` / `v6.1` / 自定义 | **$0.05/次** | 给上传的纯伴奏叠加指定歌词与风格人声 | **未对接** |
| 27 | 分轨与编曲叠加 | **添加伴奏（Add Instrumental）** | `POST /v1/music/generations/addInstrumental` | `v6` / `v6.1` / 自定义 | **$0.05/次** | 给上传的干声人声自动编配完整伴奏 | **未对接** |
| 28 | 分轨与编曲叠加 | **添加音轨（Add Stem）** | `POST /v1/music/generations/addStem` | `v6` / `v6.1` / 自定义 | **$0.05/次** | 在已有音轨上叠加单条新乐器/和声轨 | **未对接** |
| 29 | **精修与后期剪辑** | **段落替换（Infill）** | `POST /v1/music/generations/replaceMusic` | `v6` / `v6.1` / 自定义 | **$0.05/次** | 仅重写 `start_s~end_s` 之间的旋律与 `infill_lyrics` | **未对接** |
| 30 | 精修与后期剪辑 | **母带优化（Remaster）** | `POST /v1/music/generations/remaster` | 无版本维度 | **$0.05/次** | 提升已生成成曲音质、响度与清晰度 | **未对接** |
| 31 | 精修与后期剪辑 | **删除片段** | `POST /v1/music/generations/removeSection` | 无版本维度 | **$0.008/次** | 无缝裁掉歌曲中不满意的 `start_s~end_s` 区间 | **未对接** |
| 32 | 精修与后期剪辑 | **裁剪音频（Crop）** | `POST /v1/music/generations/crop` | 无版本维度 | **$0.008/次** | 精确保留 `start_s~end_s` 高潮片段作为短视频卡点配乐 | **未对接** |
| 33 | 精修与后期剪辑 | **淡入（Fade In）** | `POST /v1/music/generations/fadeIn` | 无版本维度 | **$0.008/次** | 开头 `duration_s` 毫秒级平滑淡入 | **未对接** |
| 34 | 精修与后期剪辑 | **淡出（Fade Out）** | `POST /v1/music/generations/fadeOut` | 无版本维度 | **$0.008/次** | 结尾 `duration_s` 平滑淡出（适配镜头转场收尾） | **未对接** |
| 35 | 精修与后期剪辑 | **变速不变调** | `POST /v1/music/generations/adjustSpeed` | 无版本维度 | **$0.024/次** | 调整播放速率 `speed` 而不改变音高 | **未对接** |
| 36 | 精修与后期剪辑 | **全曲拼接（Concat）** | `POST /v1/music/generations/concat` | 无版本维度 | **$0.004/次** | 把多次 extend 续写的片段无缝合成为完整歌曲 | **未对接** |
| 37 | **角色与风格资产** | **歌手 Persona** | `POST /v1/music/generations/persona` | 无版本维度 | **$0.004/次** | 从已有歌曲提取可复用歌手音色/风格 ID，保持整部剧插曲同一歌手声线 | **未对接** |
| 38 | 角色与风格资产 | **创建音色（Create Voice）** | `POST /v1/music/generations/createVoice` | 无版本维度 | **$0.016/次** | 直接传公网 `audio_url` 创建可复用歌唱音色 | **未对接** |
| 39 | 角色与风格资产 | **创建自定义模型** | `POST /v1/music/generations/createModel` | 训练 V6 自定义模型 | **$0.96/次** | 用 6–24 条参考音频训练专属厂牌/剧集风格音乐模型 | **未对接** |
| 40 | 角色与风格资产 | **提取 Vox（已弃用）** | `POST /v1/music/generations/vox` | 已弃用 | $0.004/次 | 官方标注已弃用，新接入直接用 `persona` | **未对接（不建议）** |
| 41 | **分析与交付产物** | **歌词时间轴（Aligned Lyrics）** | `POST /v1/music/generations/alignedLyrics` | 无版本维度 | **$0.0008/次** | 生成逐句/逐字对齐时间戳，**直接驱动漫剧 MV / 歌词字幕卡点渲染** | **未对接** |
| 42 | 分析与交付产物 | **BPM 节拍分析** | `POST /v1/music/generations/bpm` | 无版本维度 | **$0.0008/次** | 精确检测歌曲 BPM 节拍，**驱动分镜剪辑与转场自动踩点** | **未对接** |
| 43 | 分析与交付产物 | **多格式无损下载** | `POST /v1/music/generations/download` *(兼容 `/wav`)* | 无版本维度 | **$0.0016/次** | 一次请求导出 MP3 / M4A / WAV 多格式直链 | **未对接** |
| 44 | 分析与交付产物 | **生成音乐视频（MV）** | `POST /v1/music/generations/generateMp4` | 无版本维度 | **$0.004/次** | 一键生成带封面与歌词的 MV MP4 | **未对接** |
| 45 | 分析与交付产物 | **生成 MIDI** | `POST /v1/music/generations/midi` | 无版本维度 | **$0.05/次** | 从歌曲导出 MIDI 乐谱（偏专业 DAW 编曲场景） | **未对接** |

*(注：上表 Suno 部分编号 #11–#45 共 35 行，其中 #12 查询与 #11 共用体系、实际为 34 个独立 POST/GET 操作；与 Flow Music 10 项合计 44 项端点能力。)*

---

### 3.4 音乐生成 API 优先接入建议（ROI × 漫剧业务匹配度评估）

结合本平台核心场景（**AI 漫剧 / 短剧分镜制作、配乐 BGM、角色主题曲/插曲、环境拟音 SFX、成片混音与卡点剪辑**），建议按以下 **四档优先级** 推进：

| 优先级 | 推荐接入能力 | 核心业务价值（为什么最值得接） | 官方单次成本 | 预估改造工作量 | 主要改动范围 |
| :---: | --- | --- | :---: | :---: | --- |
| **P0（立即可做）** | **1. 补齐 Flow Music 现有缺口**<br/>（开放 `lyria-3.5`/`lyria-4` 切换、`bpm`/`seed`、放宽时长至 `300s`、落盘保存 `clip_id`/`lyrics_timing_markers`/`wav_url` + 修正 `flowmusic` 计费倒挂） | **零新端点、立竿见影**：立即解锁 Lyria 4 旗舰音质与 5 分钟整集长配乐，并为后续续写/分轨打好 `clip_id` 数据底座；同时止住 2.5x 计费亏损 | $0.06/次 | **0.5–1 人日** | `server/app.ts`（`/api/music`）、`server/apimart.mjs`、`src/App.tsx`、`src/api.ts`、`server/billing/price-catalog.mjs` |
| **P0（最高 ROI）** | **2. 接入 Suno 主生成（`ai-music` V6.1/V6）+ 音效生成（`sounds`）+ 歌词生成（`lyrics`）** | **漫剧音频体验跃升**：<br/>• Suno V6.1 支持 **`instrumental: true` 纯配乐**、`negative_tags` 避雷、人声性别、10–360s，一次出 2 首挑择且比 Flow Music 便宜；<br/>• **`sounds` 音效生成仅 $0.0096/次**，直接补齐漫剧最缺的环境音/动作拟音（雨声/刀剑/爆炸/心跳）；<br/>• 复用现有 `submitMusic` + `pollMusicTask` + `/api/music` 路由框架 | 主生成 $0.05<br/>音效 $0.0096<br/>歌词 $0.008 | **2–3 人日** | `server/apimart.mjs`（放行 `suno`/`ai-music` 目录 + 封装 `buildSunoPayload` / `submitSunoAction`）、`server/app.ts`（扩展 `/api/music` 与 `/api/sfx`）、`server/billing/price-catalog.mjs`、画布音频卡 UI |
| **P1（核心编辑闭环）** | **3. 接入「续写（Extend）+ 词曲分离（Stems）+ 风格改编（Cover）+ 音频上传（`/v1/uploads/audios`）」** | **解决 BGM 制作三大高频痛点**：<br/>• 音频不够长 → 一键 **Extend** 续写对齐视频时长；<br/>• 人声压台词 → **Flow Music `stemsFlowMusic`（$0.06）** 或 **Seed Audio 1.5 分轨（$0.05/分）** 一键抽纯伴奏；<br/>• 同主题多情绪变奏 → **Cover** 把主旋律改为悬疑/悲情/热血版；<br/>• 同步补齐 `POST /v1/uploads/audios`，让本地/外部音频可直接进工作流 | Upload $0.004–$0.01<br/>Extend/Cover $0.05–$0.06<br/>Stems $0.06 | **3–4 人日** | `server/apimart.mjs`（新增 `uploadAudio` + 音乐动作路由）、`server/app.ts`（`/api/uploads/audios`、`/api/music/action`）、音频卡右键/Inspector 编辑面板 |
| **P1（剪辑与成片赋能）** | **4. 接入 Suno 歌词时间轴（`alignedLyrics`）+ BPM 分析（`bpm`）+ 歌手 Persona（`persona`）** | **极低成本换高阶剪辑卖点**：<br/>• `alignedLyrics` 与 `bpm` 均仅 **$0.0008/次（近乎免费）**，可直接喂给时间轴做自动踩点切镜与歌词卡点字幕；<br/>• `persona`（$0.004/次）可绑定到角色/剧集资产库，让整部剧主题曲/插曲保持统一歌手声线 | $0.0008–$0.004/次 | **1.5–2 人日** | `server/apimart.mjs`、`server/app.ts`、时间轴/字幕与角色资产关联字段 |
| **P2（锦上添花）** | **5. 接入段落替换（Replace）、母带优化（Remaster）、无损 WAV 下载、灵感生曲（Inspo）、叠加人声/伴奏** | 面向专业创作者的精细打磨与广播级交付；其中裁剪/淡入淡出/变速（`crop`/`fadeIn`/`fadeOut`/`adjustSpeed`）平台已有本地 `ffmpeg` 合成能力（`/api/assemble`），无需花钱调上游 | $0.0016–$0.068/次 | **2–3 人日** | 后端按动作表透传 + 前端高阶面板 |
| **暂不建议** | **6. `createModel`（$0.96/次）、`midi`、`mashup`、`vox`（已弃用）、`videoClipFlowMusic`/`generateMp4`（简易模板 MV）** | 漫剧平台自有更强的视频出片与成片合成链路，模板 MV 与专业 DAW MIDI 非核心刚需；`createModel` 需 6–24 首素材门槛高；`vox` 官方已弃用 | $0.004–$0.96/次 | — | 暂不排期 |

---

## 四、跨品类高优先级补齐建议（非音乐领域附带路线）

除音乐生成专项外，本次全量审计同时识别出以下 **投入产出比极高的跨品类补齐项**，建议一并纳入迭代评估：

1. **【P0 · 修复现有代码 Bug，约 1 人日】**：
   - 修复 `server/apimart.mjs` `videoFamilyFor()` 漏匹配 `seedance-2-5-flash` / `seedance-2-6` / `seedance-2-6-flash`，并放开 `veo3.1-lite` 误屏蔽；
   - 在 `buildImagePayload()` 补传 `resolution`（`1K`/`2K`/`4K`/`8K`），对齐 `uploadImage`（30MB）与 `uploadVideo`（50MB）大小校验；
   - 开放 `kling-v4`/`veo3.1`/`wan2.7`/`wan3.0`/`viduq4` 等已支持原生音频的视频模型的 `generate_audio` 开关。
2. **【P1 · 音频/出海与风控闭环，约 3–5 人日】**：
   - 接入 **Seed Audio 1.5**（`POST /v1/audios/generations` + `/v1/audios/voices`）：一次性获得 **30 语种漫剧一键译配+双语字幕**、**6 轨混音分离** 与 **多角色自有音色库**；
   - 接入 **Whisper-1**（`POST /v1/audio/transcriptions`）：低成本自动生成视频/配音 SRT 字幕；
   - 接入 **Account 单笔对账与定价查询**（`GET /v1/logs/requests/{id}`、`GET /v1/balance`、`GET /v1/pricing/model`）：解决平台计费实扣兜底、余额水位监控与官价自动同步。
3. **【P2 · 降本与高阶创作，按需推进】**：
   - 为 Claude / Gemini / OpenAI 接入 **Context Caching**，大幅压降长剧本多轮对话 Token 成本；
   - 为图像精修链路接入 **`mask_url` 局部重绘** 与 **Seedream 5.5 透明背景/分层**（角色立绘抠图与局部修脸极实用）；
   - 为云端部署接入 **Task Webhook 回调**，降低长视频/音乐任务轮询压力；
   - 为 Seedance 2.x 接入 **私域虚拟人像资产库（`/v1/seedance2/private-avatar`）**，提升主角人脸一致性并规避实人风控。

---

## 五、附录：本次核查的原始证据与代码映射

| 维度 | 核查来源 |
| --- | --- |
| 渠道文档索引 | `https://docs.apib.ai/llms.txt`、`https://docs.apib.ai/_llms/en/api-manual.txt`（192 页总索引）、`https://docs.apib.ai/sitemap.xml`（全量 191 篇 `/cn/api-reference/*` 页面逐篇下载解析） |
| 渠道实时报价 | `GET https://apib.ai/api/pricing/model?model={flowmusic,suno,ai-music,seed-audio-1.5,whisper-1,gpt-4o-mini-tts}`（公开只读接口，未触发任何付费调用） |
| 平台服务端对接 | `server/apimart.mjs`（全部 11 个已调上游端点：`/models`、`/uploads/images`、`/uploads/videos`、`/images/generations`、`/videos/generations`、`/music/generations`、`/tasks/{id}`、`/music/tasks/{id}`、`/chat/completions`、`/responses`、`/audio/speech`）、`server/app.ts`（`/api/music`、`/api/seedance`、`/api/generate`、`/api/voice`、`/api/text`、`/api/vision`、`/api/uploads/*`）、`server/asset-refine.mjs`、`server/provider-catalog-cache.mjs` |
| 平台前端调用 | `src/api.ts:584`（`generateMusic`）、`src/App.tsx:4024`（画布音频卡生成调用） |
