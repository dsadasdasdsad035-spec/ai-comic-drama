import crypto from 'node:crypto'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { billingDbPath, getBillingDb, withBillingTxn } from './billing/db.mjs'
import { ensureBillingInit } from './billing/http.mjs'
import { getSessionFromRequest, requireAdmin, resolveUserRole } from './billing/auth.mjs'
import { creditWallet, getWalletSummary } from './billing/wallet.mjs'

export const DEFAULT_ACADEMY_COURSE_ID = 'course-ai-comic-mastery'
export const DEFAULT_DURATION_DAYS = 30
export const DEFAULT_REWARD_CREDITS = 1
export const MAX_ACADEMY_UPLOAD_BYTES = 50 * 1024 * 1024
const DAY_MS = 86_400_000

const EXPIRED_NOTICE = '您上次报名已超过 30 天未完成，系统已自动退订并清空学习进度，可免费重新报名学习'
const CREATION_REQUIRED_MSG = '请先在平台真实生成至少 1 张图片或 1 个视频后再标记完成'

/** 按 DatabaseSync 实例记忆已执行过幂等预置，避免管理端手动删库后同进程意外复活 */
const seededDbs = new WeakSet()

export const DEFAULT_ACADEMY_COURSE = {
  id: DEFAULT_ACADEMY_COURSE_ID,
  title: 'AI 漫剧创作全流程实战课',
  subtitle: '7 大核心模块：一致性规范、台词音频、多模态视频、导演运镜、剧本打磨、深度捕捉与场景三维',
  description:
    '专为 AI 漫剧创作者打造的免费体系化实战课程。涵盖角色/场景/道具/音色四维一致性、台词与字幕时间轴对齐、文生图/图生视频/多模态参考全链路、导演级转场与运镜、喜剧与强钩子剧本创作、DKT/yt-dlp 下载加深度捕捉动作参考、以及场景三维导演台站位出片。完全免费报名，30 天内动手完成平台真实创作并打勾全章节即可自动领取 1 积分奖励。',
  cover_url: '/academy-media/ch1-assets-consistency.png',
  reward_credits: DEFAULT_REWARD_CREDITS,
  duration_days: DEFAULT_DURATION_DAYS,
  sort_order: 1,
  published: 1,
}

export const DEFAULT_ACADEMY_CHAPTERS = [
  {
    id: "ch-01-visual-consistency",
    course_id: DEFAULT_ACADEMY_COURSE_ID,
    sort_order: 1,
    title: "1. 视觉一致性",
    summary: "角色四视图、场景全景、道具三视图与音色统一",
    content_md: `> **核心目标**：在正式进入分镜出片前，先用**标准设定图 + 固定音色样本**把全剧最容易漂移的 4 个维度彻底锁死——角色、场景、道具、音色，为后续连续剧集打下工业化资产地基。

## 1.1 角色一致性（四视图与锚点）

- **先产标准角色四视图**：为每位核心角色先生成一张白底或浅灰无缝背景的**角色四视图（正面、左侧面、右侧面、背面）**，采用柔和棚拍平光、全身比例一致、无强透视变形。
- **建立固定外貌与服装锚点词**：将角色最具辨识度的 4–6 个特征固化为标准词组（如「橘棕齐耳短发、琥珀色眼眸、青光猫耳耳机与护目镜、明黄机能冲锋衣配深灰工装短裤」），全剧每个分镜复用同一组锚点词，切忌临时改写称呼或更换服装关键词。
- **画布连线锁脸锁装**：在分镜画布将角色节点直接连线到对应出片镜的**图片槽位**（平台对参考图不截断张数），让视频模型跨镜持续读取同一角色母本。
- **避坑提醒**：不要直接拿强逆光、大俯仰角或情绪极度扭曲的剧照当角色母本，否则容易导致侧脸和背面细节漂移。

![1.1 角色一致性：素材库角色与三视图模型配置](/academy-media/ch1-assets-consistency.png)

> **说明**：配置拆角色模型与三视图模型，锁定外貌锚点（lookEn）实现跨镜头锁脸锁装

### 实战案例：主角「林小橘」角色四视图成品与跨镜锁脸锁装

使用 Seedream 5.0 Pro 生成浅灰无缝背景棚拍平光四视图（正面、左侧面、右侧面、背面），固化「橘棕齐耳短发、琥珀色眼眸、青光猫耳耳机与护目镜、明黄机能冲锋衣配深灰工装短裤与马丁靴」锚点词，再连线至连续分镜的图片槽位，验证侧脸与背影零漂移。

![1.1 角色四视图成品：主角「林小橘」正面 / 左侧面 / 右侧面 / 背面](/academy-media/ch1-1-char-turnaround.png)

\`\`\`text
二次元新国风电影质感，角色四视图设定图（正面、左侧面、右侧面、背面），18岁赛博少女侦探林小橘，橘棕齐耳短发、琥珀色眼眸、头戴青色发光猫耳耳机与橙色护目镜、明黄机能冲锋衣配深灰多袋工装短裤与黑色高帮马丁靴，柔和棚拍平光，浅灰无缝背景，全身比例统一
\`\`\`

> **实操提示**：切忌用强逆光或大仰角剧照当角色母本，标准平光四视图是跨镜锁脸最稳的母本。

## 1.2 场景一致性（场景图 / 全局图 / 全景图）

- **先定无人物全局图 / 360° 全景图**：在拍室内或固定外景前，先生成 1 张高信息量的**无人物场景全局图或广角全景设定图**，一次性锁死门窗方位、核心家具摆位、建筑结构、主光源方向与冷暖色温基调。
- **同景多角度拍摄法**：拍摄中景、特写或反打镜头时，同时将「场景全局图 + 角色四视图」连线至图片槽位，并在提示词中明确当前机位朝向（例如「镜头面向左侧雨夜落地玻璃窗，窗外蓝紫霓虹光洒在角色右肩，右侧木质吧台与吊灯处于背景虚化区」）。
- **日夜与天气变体复用**：同一场景需要拍白天/雨夜/黄昏版本时，以原全局图为参考底图做局部光影重绘，保持房间拓扑与陈设不动，只改天光与氛围灯。

![1.2 场景一致性：素材库空镜全局图与设定图管理](/academy-media/ch1-2-scene-assets.png)

> **说明**：先建无人物场景空镜全局图，锁定门窗方位、家具拓扑与主光源色温

### 实战案例：「霓虹雨夜猫咖」无人物全景图成品与同景反打

以 1 张无人物室内全景图锁定左侧雨夜落地玻璃窗、中央猫爬架、红砖墙发光猫爪霓虹招牌与右侧暖黄吊灯木质吧台方位，拍摄中景与反打特写时仅切换机位朝向词。

![1.2 场景全景图成品：「霓虹雨夜猫咖」无人物室内全景设定](/academy-media/ch1-2-scene-panorama.png)

\`\`\`text
参考图1霓虹雨夜猫咖无人物全景图与图2林小橘角色四视图，中景镜头面向左侧雨夜落地玻璃窗，窗外蓝紫街景霓虹光洒在角色肩头，右侧暖黄复古吊灯照亮木质吧台与意式咖啡机，背景红砖墙发光全息猫爪霓虹灯牌清晰可辨，房间拓扑与陈设严格保持一致
\`\`\`

> **实操提示**：场景设定图务必保持空镜无人物，日夜变体只需在原全局图基础上重绘天光与氛围灯。

## 1.3 道具一致性（道具三视图）

- **关键道具单独建三视图**：对全剧反复出镜或推动剧情的核心道具（佩剑、信物、怀表、手机、载具等），单独生成**道具三视图（正面、侧面、45° 立体细节）**，纯白棚拍无阴影布光，明确材质纹理（金属拉丝、做旧包浆、雕刻纹路）。
- **提示词补足物理尺寸参照**：生成道具分镜时，务必在提示词中附带人体或环境尺寸参照（如「掌心大小」「齐膝高度」「单手可握」），避免道具在特写与全景之间忽大忽小。
- **交互手势清晰化**：连线「角色四视图 + 道具三视图 + 场景图」时，明确谁的哪只手以什么方式接触道具（如「右手拇指按开表盖」），显著降低穿模与多指概率。

![1.3 道具一致性：素材库纯净道具卡与三视图设定](/academy-media/ch1-3-prop-assets.png)

> **说明**：道具设定图不带手和人物，纯白棚拍无阴影布光防止跨镜变形与参考污染

### 实战案例：「发光猫爪怀表」道具三视图成品与特写开表防变形

为剧情关键信物单独建立纯白棚拍三视图（正面表盘、侧面厚度、45° 开盖立体细节），在特写镜头中附带「掌心大小」尺寸参照与明确手指交互动作，避免穿模与忽大忽小。

![1.3 道具三视图成品：「发光猫爪怀表」正面 / 侧面 / 45° 立体细节](/academy-media/ch1-3-prop-turnaround.png)

\`\`\`text
参考图1发光猫爪怀表三视图、图2林小橘角色四视图与图3霓虹雨夜猫咖全景图，近景特写，少女右手握住掌心大小的做旧黄铜机械怀表，右手拇指按开雕刻云纹的表盖露出蓝光全息猫爪表盘，金属拉丝与精密齿轮细节清晰，冷暖双色光影自洽
\`\`\`

> **实操提示**：道具卡画面不要出现人手或人物，生成交互镜头时用明确手部动词（如「右手拇指按开表盖」）降低多指概率。

## 1.4 角色音色一致性

- **沉淀 2–30 秒高质量干声母本**：为每位主要角色准备一段 **2–30 秒、单人、无 BGM、无明显混响、情绪贴近角色主性格** 的参考音频文件。
- **角色资产绑定与槽位复用**：在角色设定中绑定该音色样本，出片时在分镜**音频槽位**显式选择或由台词说话人自动带入，确保从第 1 集到第 20 集同一角色声线稳定不跳戏。
- **声线区分度设计**：主要对手戏角色在选音色时刻意拉开音高、共鸣与语速差（例如「中低音冷静女声」搭配「清亮跳脱少年音」），让观众闭眼也能瞬间分辨谁在说话。

![1.4 角色音色一致性：项目音色库绑定与复用界面](/academy-media/ch2-voice-timeline.png)

> **说明**：在项目音色库沉淀并绑定角色专属音色，为对手戏拉开音高与语速区分度

### 实战案例：角色干声母本绑定与跨集声线一致性校验

为林小橘与怪盗黑猫分别沉淀 5 秒无 BGM 干声母本并拉开音高与语速区分度，连续出片 3 镜验证音色零漂移。

\`\`\`text
参考图1林小橘四视图并绑定角色固定音色槽位，中近景，她合上发光猫爪怀表平静开口：“表针停在十一点零七分，凶手还在猫咖里。” 清亮自信少女声线，语速干脆，微弱雨声环境音，跨镜声线高度统一
\`\`\`

> **实操提示**：参考音频严格控制在 2–30 秒、单人无混响干声；对手戏角色刻意拉开音色与语速差异更易分辨。`,
    prompt_text: '',
    prompts: [],
    prompt_templates: [],
    showcase_media: [],
    positive_example: null,
    negative_example: null,
    positive_examples: [],
    negative_examples: [],
    cases: [],
  },
  {
    id: "ch-02-dialogue-audio",
    course_id: DEFAULT_ACADEMY_COURSE_ID,
    sort_order: 2,
    title: "2. 配音与字幕",
    summary: "角色音色绑定、批量配音与字幕口型同步",
    content_md: `> **核心目标**：让观众「听得清、对得上嘴型、分得清谁在说话」，彻底解决跨镜变声、台词腔调割裂、字幕错拍与尾音被腰斩的问题。

## 2.1 台词风格与角色对齐

- **建立角色语言画像**：动笔前给每个角色定 3 个语言标签——**句长习惯、标志性口癖、情绪表达方式**（如冷静侦探善用短促陈述与反问，急躁助手偏爱连珠炮式吐槽与夸张比喻）。
- **口语化去书面腔**：把说明书式台词改写成真人脱口而出的话，删掉多余书面连接词（如把「我认为此事非常可疑」改为「这事儿不对劲」）。
- **规避生僻字与多音字陷阱**：关键推理或人名尽量避免容易误读的生僻同音字；必要时用常见同音口语词替代，降低模型念错字概率。
- **副语言指令显性化**：在分镜提示词中同时写明**说话人、语气、情绪与语速变化**（如「语速放缓、压低声线带一丝嘲讽」），让表演与声调统一。

![2.1 台词风格与角色对齐：创意工作室口语化对白打磨](/academy-media/ch5-1-creative-studio.png)

> **说明**：按角色语言画像（句长、口癖、情绪）去书面腔，把说明书台词改成真人脱口而出的短句

[audio:2.1 台词风格示范：冷静短句与副语言停顿效果](/academy-media/ch2-pos.mp3)

> **说明**：显性化语气与语速指令，让表演神态与声调腔调高度统一

### 实战案例：推理台词去书面腔与副语言指令改写

把生硬的书面台词「我认为此事非常可疑」拆解为带角色口癖与压低声线副语言的自然短句，规避生僻多音字。

[audio:案例音频：推理台词去书面腔与副语言指令改写](/academy-media/ch2-pos.mp3)

\`\`\`text
中近景，银灰短发女侦探微抬眼皮斜视桌面档案，压低声线带一丝冷峻嘲讽清晰说出中文台词：“这事儿不对劲——门锁明明是从里面反锁的。” 语速放缓，破折号处自然微顿，室内微弱雨声，人声清晰饱满
\`\`\`

> **实操提示**：把说话人语气、情绪与语速直接写进提示词，口型神态和声调才能一次贴合。

## 2.2 角色音色批量配音一致性

- **一角一音色母本**：为每个角色绑定固定 1 条 **2–30 秒干净无噪音干声**（无 BGM、无混响、人声饱满），批量出片时始终复用同一音色母本，不要按集随意更换样本。
- **单镜单主说话人铁律**：Seedance 2.5 默认开启原生音轨且单次请求仅接收一条 \`audio_url\`。凡是双人或多人交替对话，务必拆成**正反打或过肩独立镜头**，每镜只让对应说话人开口并绑定其专属音色，彻底杜绝男女声互串。
- **环境音克制原则**：提示词中写清「人声清晰突出，环境雨声/街声微弱克制」，切忌同时要求「震撼宏大交响乐」，避免 BGM 掩盖台词导致后期无法配平音量。

![2.2 音色批量一致性：项目音色库固定样本管理界面](/academy-media/ch2-voice-timeline.png)

> **说明**：一角一音色母本，支持 TTS 生成、干声上传与全剧批量复用

[audio:2.2 稳定音色示范：同一角色连续台词](/academy-media/ch2-pos.mp3)

> **说明**：坚持单镜单说话人绑定固定干声母本，跨镜声线高度统一

[audio:2.2 未绑音色对照：跨镜声线拼接漂移听感](/academy-media/ch2-neg.mp3)

> **说明**：相邻镜头音色突变、声调与语速割裂，观众瞬间出戏

### 实战案例：侦探与助手雨夜交锋正反打双镜分轨绑音

遵守单镜单说话人铁律，把双人对话拆为镜 1（女侦探 5 秒）与镜 2（男助手 5 秒），分别绑定各自固定干声母本，彻底消灭串声。

![案例示意图：侦探与助手雨夜交锋正反打双镜分轨绑音](/academy-media/ch2-voice-timeline.png)

\`\`\`text
镜1（5秒，绑定女侦探音色）：中近景，女侦探推开档案夹平静说道：“线索指向码头三号仓。”；镜2（5秒，绑定男助手音色）：反打近景，男助手挠头苦笑回道：“我就知道今晚又睡不成了。” 环境雨声克制不抢人声
\`\`\`

> **实操提示**：Seedance 2.5 单次请求只接收一条 audio_url，多人交替台词务必拆镜各自绑定音色。

## 2.3 字幕时间轴与口型同步

- **镜头时长与字数黄金配比**：正常中文语速约 **4–5 字/秒**（激昂吐槽约 6 字/秒，低沉独白约 3 字/秒），原生音轨镜头下限 **4 秒**、常规 **4–12 秒**：
  - **5 秒镜头**：建议 **12–20 字**（前后各留约 0.5 秒起幅与情绪收尾）；
  - **8 秒镜头**：建议 **24–35 字**；
  - **超过 40 字长台词**：必须拆为 2 镜并插入反打反应镜，绝不硬塞单镜。
- **用标点精确控停顿与口型**：在提示词中用双引号写死逐字台词（\`清晰说出中文台词：“……”\`），善用逗号/顿号制造自然换气，用破折号或省略号表达迟疑，帮助口型与呼吸节奏自然对齐。
- **字幕校对规范**：导出前核对每镜字幕起止毫秒与人声落点，单屏字幕尽量不超过 **16 字**，长句按语义气口分行，确保手机竖屏与横屏观感都清爽易读。

![2.3 字幕时间轴与口型同步：音频波形与节拍分析面板](/academy-media/ch2-3-audio-analysis.png)

> **说明**：通过波形能量分布核对人声落点与停顿气口，精准校对单屏 16 字内字幕时间轴

### 实战案例：5 秒 18 字黄金配比、MiniMax 配音与 LipSync 口型字幕同步示范

将 18 字台词（「别急着否认，你的袖口，还沾着猫咖的咖啡渍。」）用 **MiniMax speech-2.8-hd** 合成 4.13 秒干声（前后各留约 0.4–0.5 秒呼吸起收幅），结合角色正面中近景生成自然开口说话画面，并按音频波形落点把单屏字幕拆分为 ≤16 字双拍精准卡点。

[video:2.3 LipSync 口型同步与字幕时间轴示范：5 秒 18 字黄金配比（MiniMax speech-2.8-hd 配音）](/academy-media/ch2-3-lipsync.mp4)

**视频与口型同步提示词（Seedance 1.0 Pro Fast · 5s · 16:9 + MiniMax speech-2.8-hd）**：

\`\`\`text
中近景固定微推，画面中的短发橘发少女侦探林小橘正对镜头清晰开口说出中文台词：“别急着否认，你的袖口，还沾着猫咖的咖啡渍。” 嘴唇随语调自然开合吐字清晰，伴随轻眨琥珀色眼眸、微微颔首与右手食指轻触猫耳耳机的自信表演，背景霓虹雨夜猫咖与发光猫爪招牌保持柔和浅景深虚化，面部光影稳定无畸变，24fps 电影级二次元动画质感
\`\`\`

> **操作步骤与口型校对要点**：
> 1. **先配干声测时长**：在项目音色库用 **MiniMax \`speech-2.8-hd\`** 合成目标台词，确认 5 秒镜头配音落在 **3.8–4.3 秒** 黄金区间，前后留足 0.4–0.5 秒呼吸缓冲；
> 2. **中近景正脸出片 + 对口型**：优先用正面/微侧中近景清晰面部首帧生成开口说话动态（或接入 LipSync 对口型服务驱动嘴部开合），避免强侧逆光遮挡嘴唇；
> 3. **按气口切分 ≤16 字字幕**：对照音频波形停顿点将台词拆成两拍字幕（\`0.35s–2.35s\` / \`2.35s–4.55s\`），超过 40 字的长台词务必拆成 2 镜并插入反打反应镜。`,
    prompt_text: '',
    prompts: [],
    prompt_templates: [],
    showcase_media: [],
    positive_example: null,
    negative_example: null,
    positive_examples: [],
    negative_examples: [],
    cases: [],
  },
  {
    id: "ch-03-video-pipeline",
    course_id: DEFAULT_ACADEMY_COURSE_ID,
    sort_order: 3,
    title: "3. 视频生成",
    summary: "文生图、文生视频、首尾帧图生视频与多模态参考",
    content_md: `> **核心目标**：不同镜头用对生成链路，既省积分又稳画质——**定美术用文生图、探氛围用文生视频、保构图用图生视频、保角色/动作/音色用多模态参考**。

## 3.1 文生图（定调首帧）

- **为什么先跑文生图**：图片抽卡成本远低于视频。先用文生图快速验证**画风、构图比例、光影色温与角色关键姿势**，选出最满意的定稿静帧后再进入动态生成，能成倍降低废片率。
- **定调首帧四要素**：写清**美术风格 + 主体姿态与表情 + 场景纵深与主辅光 + 镜头景别与焦段**，避免混搭互相冲突的画风词（如同时写「水墨平涂」和「虚幻5写实 3D」）。
- **服务后续动态的构图预留**：若首帧准备用于图生视频，记得给人物动作方向留出**运动空间（视线前方或迈步方向留白）**，不要把人物紧紧贴在画框边缘。

![3.1 画布文生图实战：素材卡填入四要素提示词并用 Seedream 5.0 Pro 生成首帧](/academy-media/ch3-1-canvas-t2i.png)

> **画布案例说明**：在画布点击「+ 素材」新建参考图素材卡，填入四要素画面描述并用默认生图模型 Seedream 5.0 Pro 生成定稿首帧，右侧实时预览画风、三分线构图与右侧迈步留白。

### 实战案例：文生图四要素定调雨夜首帧与三分线留白示范

[video:3.1 文生图首帧示范：三分线构图、冷暖光影与留白要点（带语音解说）](/academy-media/ch3-1-t2i.mp4)

**视频生成提示词（Seedance 1.0 Pro Fast · 5s · 16:9）**：

\`\`\`text
文生图定调首帧展示：锁定三分线构图与冷暖双色光影，赛博机能风少女立于雨夜猫咖左侧门框，右侧吧台方向预留充裕迈步留白，镜头微缓呼吸推近，窗外雨丝滑落、暖黄吊灯与霓虹猫爪柔和闪烁，画面清透锐利，24fps 电影级关键帧质感
\`\`\`

> **参考输入与画布实操步骤**：
> 1. **参考内容与参数**：纯文生图定调无需预先挂载参考图（或可拖拽角色四视图辅助锁脸），生图模型选用 **Seedream 5.0 Pro**，画幅与项目保持 **16:9**。
> 2. **画布实操**：画布顶部点「+ 素材」→ 类型选「参考图/场景图」→ 填入「美术风格 + 主体姿态 + 冷暖主辅光 + 三分线留白」提示词 → 点「生成图片」抽卡定稿 → 右击该素材卡连线至目标出片镜即可直接用作首帧或外观参考。

## 3.2 文生视频

- **最佳适用场景**：无固定主角外观约束的**环境空镜、天气变化、城市车流延时、氛围过场、抽象转场与创意前期摸底**。
- **提示词四要素万能公式**：
  > **【主体与状态】+【具体可视动作与过程】+【环境光影与氛围】+【镜头语言与画质】**
- **动词必须可视觉化**：用「猛然转身拔剑，风衣下摆扬起」替代「感到非常愤怒」；明确动作起止状态（从何姿势起 → 做什么动作 → 停在哪里），单镜聚焦 **1–2 个连续事件**，常规选 **4–8 秒**，避免 4 秒塞入多个跨场景动作导致画面融化。

![3.2 画布文生视频实战：空镜出片镜填写四要素提示词与 720p/5s/16:9 生成设置](/academy-media/ch3-2-canvas-t2v.png)

> **画布案例说明**：在画布选中无参考图挂载的出片镜（图片 0 / 视频 0），直接填写四要素正文提示词并配置 720p、5s、16:9 参数，一键点击底部「生成视频」输出流畅空镜成片。

### 实战案例：文生视频四要素公式生成 5 秒雨夜猫咖空镜示范

[video:3.2 文生视频示范：四要素公式驱动雨夜猫咖空镜动态（带语音解说）](/academy-media/ch3-2-t2v.mp4)

**视频生成提示词（Seedance 1.0 Pro Fast · 5s · 16:9）**：

\`\`\`text
文生视频四要素空镜示范：雨夜赛博猫咖无人物广角空镜，细密雨滴沿左侧落地玻璃窗蜿蜒滑落，窗外蓝紫霓虹光斑与湿润地面倒影缓缓流动，暖黄复古吊灯轻晃，咖啡机升起缕缕热雾，镜头平稳匀速缓慢前推，单镜聚焦一件事无画面融化，24fps 电影质感
\`\`\`

> **参考输入与画布实操步骤**：
> 1. **参考内容与参数**：纯文生视频保持**图片槽位 0 项、视频槽位 0 项**，选择支持文生视频的模型，分辨率 **720p**、时长 **5 秒**（常规 4–8 秒）、画幅 **16:9**。
> 2. **画布实操**：画布右上角点「插入」新建空镜出片镜 → 点「写正文」按「主体状态 + 可视动作 + 环境光影 + 镜头语言」四要素写清单一连续动态 → 点「保存正文」确认字数与参数 → 点击「生成视频」即可直出氛围空镜。

## 3.3 图生视频（首尾帧锁定）

- **核心价值**：以已定稿的首帧（或首帧 + 尾帧）锁死开场与收尾构图，精准控制转场落点、情绪定格或固定机位下的细腻微动（眨眼、发丝飘动、热气升腾、镜头缓推）。
- **关键参数红线**：带首帧或尾帧时，**输出比例必须选择 \`adaptive\`（自适应跟随首帧画幅）**，强传显式比例会被上游拒绝；同时**首尾帧与参考图模式互斥**，启用参考图连线时不要同时提交首帧。
- **I2V 写词技巧**：画面外观与场景已经在首帧里定死，提示词应把 80% 篇幅用来写**「谁在动、怎么动、镜头往哪走、光影怎么变化」**，切忌重写与首帧矛盾的服饰或背景描述。

![3.3 画布图生视频实战：引用上一镜尾帧连线锁图与抽首帧/抽尾帧成片控制](/academy-media/ch3-3-canvas-i2v.png)

> **画布案例说明**：在画布点击「引用上一镜尾帧」自动将 S01 成片尾帧连线到 S02 锁死连贯起幅，右侧可随时执行「抽首帧 → 素材卡」「抽尾帧 → 素材卡」实现跨镜无缝咬合。

### 实战案例：首尾帧锁定图生视频与 adaptive 比例运镜防崩示范

[video:3.3 图生视频示范：首尾帧锁定入场与平滑推镜防崩（带语音解说）](/academy-media/ch3-3-i2v.mp4)

**视频生成提示词（Seedance 1.0 Pro Fast · 5s · 16:9 · 首尾帧锁定）**：

\`\`\`text
首尾帧锁定图生视频示范：严格保持首帧与尾帧构图、服装及猫咖空间拓扑一致，机能风少女推开玻璃门从容步入室内走向吧台，右手自然抬起轻触青色发光猫耳耳机并露出一抹自信微笑，镜头顺滑前推落幅至尾帧中景，动作连贯稳定无变形，24fps 电影质感
\`\`\`

> **参考输入与画布实操步骤**：
> 1. **参考内容与参数**：挂载**首帧定稿图**（及可选**尾帧落幅图**，支持点击「引用上一镜尾帧」自动建卡连线），带首尾帧时输出比例严格选 **\`adaptive\`**，时长 **5 秒**，且**不要同时挂载参考图集合**（二者互斥）。
> 2. **画布实操**：将首帧/上一镜尾帧素材卡连线到目标出片镜 → 提示词 80% 篇幅写清人物移动轨迹、抬手微动作与平滑推镜过渡 → 出片后在右侧成片区点「抽尾帧 → 素材卡」即可无缝衔接下一镜。

## 3.4 多模态参考（图 / 音 / 视频协同）

- **连续漫剧的主力出片模式**：利用画布出片镜的**四槽位**协同驱动——
  1. **图片槽位**：连线角色四视图、场景全局图、道具三视图（固定外观与空间）；
  2. **视频槽位**：连线 **2–30 秒**动作或运镜参考视频（系统自动注入 \`omni_reference_task_type: "reference"\`，防止被上游误判为视频编辑）；
  3. **音频槽位**：连线 **2–30 秒**角色音色干声（Seedance 2.5 默认开启原生音轨，且**原生音频与视频参考可以同请求并存**）；
  4. **提示词槽位（唯一必填）**：用清晰句式给每个参考源分工——「外观与场景严格遵循图 1/图 2，动作节奏与运镜参考视频，清晰说出中文台词……」。
- **出片前自检清单**：核对所有连线媒体有效、参考视频时长在 2–30 秒、参考音频时长在 2–30 秒、单镜时长 4–12 秒与动作/台词体量匹配，再一键提交生成。

![3.4 画布多模态参考实战：图片 3 张 + 运镜参考视频 + 角色音色 + 提示词四槽位联动](/academy-media/ch3-4-canvas-multimodal.png)

> **画布案例说明**：S03 出片镜右侧同时挂载角色/场景/道具参考图、勾选「作为运镜 reference_video」的视频槽位、林小橘角色音色音频槽位以及分工明确的提示词正文，一键协同出片。

### 实战案例：四槽位多模态参考（角色+道具+场景+音频）协同出片示范

[video:3.4 多模态参考示范：角色、道具、场景与音频四槽位联动（带语音解说）](/academy-media/ch3-4-multimodal.mp4)

**视频生成提示词（Seedance 1.0 Pro Fast · 5s · 16:9）**：

\`\`\`text
多模态四槽位协同出片示范：角色外貌严格遵循林小橘四视图，道具锁定掌心大小古铜机械怀表三视图，场景衔接雨夜猫咖暖黄光斑虚化背景，镜头缓慢推近，少女轻眨琥珀眼眸微扬嘴角，右手稳托怀表绽放旋转青蓝全息猫爪粒子，动作节奏自然、角色道具零漂移，24fps 电影质感
\`\`\`

> **参考输入与画布实操步骤**：
> 1. **参考内容与参数**：图片槽位同时挂载**角色四视图 + 场景全局图 + 道具三视图**（不截断张数）；视频槽位挂载 **2–30 秒**动作/运镜参考视频（自动注入 \`omni_reference_task_type: "reference"\`）；音频槽位挂载 **2–30 秒**角色干声样本；单镜时长 **4–12 秒**。
> 2. **画布实操**：选中目标出片镜 → 依次配齐右侧「图片 / 视频 / 音频 / 提示词」四个槽位 → 在提示词正文显式写清「图 1/图 2/图 3 各锁什么、参考视频控哪段运镜、角色台词与语气」→ 自检所有媒体有效后点底部「重出视频 / 生成视频」。`,
    prompt_text: '',
    prompts: [],
    prompt_templates: [],
    showcase_media: [],
    positive_example: null,
    negative_example: null,
    positive_examples: [],
    negative_examples: [],
    cases: [],
  },
  {
    id: "ch-04-director-camera",
    course_id: DEFAULT_ACADEMY_COURSE_ID,
    sort_order: 4,
    title: "4. 运镜与转场",
    summary: "景别、推拉摇移运镜、导演转场与特效融合",
    content_md: `> **核心目标**：把「能动起来的静帧」升级为「有导演思维的影视段落」，用景别阶梯、运镜语法、无缝转场和克制特效讲好每一个情绪节拍。

## 4.1 景别体系

- **大远景 / 全景（EWS / WS）**：用于开场建立世界观、交代地理空间、时间天气与人物处境；全景可完整展示角色站位关系与大幅度武打走位。
- **中景 / 中近景（MS / MCU）**：双人对话、情绪交流与手部道具互动的主力景别，兼顾面部神态与上半身肢体语言。
- **特写 / 大特写（CU / ECU）**：留给情绪爆点与关键叙事线索（瞳孔骤缩、嘴角微颤、指尖轻敲、怀表停摆），切忌滥用导致观众丢失空间感。
- **景别剪辑组接法则**：相邻两镜尽量形成明确景别落差（如「全景建立 → 中近景对话 → 眼部特写」），避免两个近似中景硬切造成「跳轴/跳帧」不适感。

### 实战案例：全景推门 → 中景入场 → 全息怀表大特写景别递进示范

[video:4.1 景别体系示范：全景 → 中景 → 怀表大特写（带语音解说）](/academy-media/ch4-1-shot-sizes.mp4)

**视频生成提示词（Seedance 1.0 Pro Fast · 5s · 16:9）**：

\`\`\`text
电影级景别阶梯连续推镜示范：从全景起幅交代雨夜赛博猫咖空间与机能风少女推门入场，镜头平稳向前推近过渡至中景捕捉她迈步抬手取出怀表的连贯动作，最终顺滑落幅至眼部与掌心古铜全息猫爪怀表的大特写，冷蓝霓虹雨景与暖黄吊灯光影自然过渡，景别落差清晰无跳帧，24fps 电影质感
\`\`\`

> **技法拆解与解说要点**：开场先用全景确立雨夜猫咖地理空间与人物入口关系，再顺滑过渡至中景交代主体行动，最后把大特写留给关键道具「全息猫爪怀表」，形成完整的 WS → MS → ECU 视觉递进，避免同景别平推造成的视觉疲劳。

## 4.2 镜头运动（推拉摇移跟）

- **推（Dolly In）**：机位缓慢向前逼近主体，持续收紧注意力，制造压迫感、顿悟时刻或高能台词前戏。
- **拉（Dolly Out）**：由局部细节缓缓后撤露出宏大环境，常用于表现孤独无助、危机浮现或喜剧反转揭晓。
- **摇（Pan / Tilt）**：机位原地水平横摇或垂直上下摇镜，用于顺着角色视线揭示画外目标、扫视宏伟建筑或切换同一空间内的两个人物。
- **移（Truck / Crab）**：摄影机沿轨道横向平行移动，借助前景遮挡物形成强视差纵深感，极具电影大片呼吸感。
- **跟（Tracking）+ 环绕（Orbit）**：跟拍与主角同速穿行增强临场代入感；90°/180° 环绕运镜配合低角度仰拍，适合拔剑、变身与终极对峙。
- **单镜主运镜铁律**：每条镜头**只保留 1 种主运镜方向与速度**，切忌同时堆叠「推近+拉远+360° 狂转+俯冲」导致摄影机抽搐晕眩。

### 实战案例：低角度 90° 单主环绕推近与背景霓虹视差示范

[video:4.2 镜头运动示范：低角度 90° 单主环绕推近（带语音解说）](/academy-media/ch4-2-camera-movement.mp4)

**视频生成提示词（Seedance 1.0 Pro Fast · 5s · 16:9）**：

\`\`\`text
单一主运镜示范：低角度中景起幅，摄影机以明黄冲锋衣猫耳少女为圆心匀速向右执行缓慢90度弧形环绕并轻微前推，她指尖轻触发光猫耳耳机嘴角自信上扬，背景红砖墙霓虹猫爪招牌与左侧雨夜霓虹窗景产生鲜明空间视差流动，镜头轨迹唯一稳定顺滑，无多余抖动与冲突运镜，24fps 电影级景深
\`\`\`

> **技法拆解与解说要点**：单镜严格锁定「向右缓慢 90° 弧形环绕」一种主运镜方向与匀速节奏，主体居中稳定，背景霓虹招牌与雨窗形成明显空间视差，彻底杜绝多指令冲突导致的画面抽搐与果冻感。

## 4.3 经典导演转场技法

1. **遮挡转场（Wipe）**：利用前景人物、疾驰列车、立柱、飞鸟或挥剑剑身高速擦过镜头形成瞬间全黑/虚焦，顺滑切入下一时空。
2. **甩镜转场（Whip Pan）**：镜 A 尾段向右侧高速横甩带出强烈水平动态模糊，镜 B 开头从左侧高速甩入并稳稳急停定格，极适合快节奏喜剧与都市切场。
3. **匹配剪辑（Match Cut）**：利用几何形状或运动方向延续做诗意衔接——例如上一镜圆形古铜怀表特写旋转，下一镜无缝接高空满月或飞驰车轮。
4. **光影 / 粒子转场**：镜头推入刺眼逆光白场、燃起火焰或飘散花瓣雨，自然过渡至回忆片段、梦境或新章节。

### 实战案例：前景立柱遮挡 Wipe + 动势甩入急停定格转场示范

[video:4.3 导演转场示范：前景立柱遮挡 Wipe 与动势急停（带语音解说）](/academy-media/ch4-3-transitions.mp4)

**视频生成提示词（Seedance 1.0 Pro Fast · 5s · 16:9）**：

\`\`\`text
导演级前景遮挡与动势转场示范：从雨夜赛博猫咖空镜起幅，摄影机向右平滑加速横移并贴近擦过画面中央的深色立柱，利用前景立柱瞬间全黑虚焦遮挡完成丝滑 Wipe 转场，紧接着带出短暂水平动势模糊并稳稳急停定格在霓虹猫爪前的猫耳少女中景上，转场衔接干脆利落，电影宽银幕质感
\`\`\`

> **技法拆解与解说要点**：主动利用场景里的深色立柱作为天然前景遮罩，通过横向加速位移制造遮挡黑场与短暂动势模糊，再稳稳急停落幅在目标主体上；后期剪辑时也可将入出点裁在遮挡最暗帧或模糊峰值处实现两镜无缝咬合。

## 4.4 动作与特效融合

- **先立动作骨架，再加特效点缀**：先用清晰的预备—发力—缓冲三段式动词写准人物动作（如「屈膝蓄力 → 踏碎积水腾空 → 挥剑斩落」），再叠加速度线、刀光与环境粒子反馈。
- **明确物理媒介与层级**：优先选用具象电影视觉元素——**丁达尔体积光、慢动作升格水滴、冷冽剑锋残影、漂浮火星、衣袂风动与浅景深虚化**，单镜只突出 **1–2 个主导特效**，防止全屏光污染淹没主角表情。
- **时长与卡点预留**：高燃动作 + 升格特效镜头建议给足 **5–8 秒**，剪辑时将起跳、发力或落地定格瞬间精准落在背景音乐重拍与音效点上。

### 实战案例：高速撑桌飞跃滑行 + 升格全息与火星粒子融合示范

[video:4.4 动作与特效示范：高速撑桌飞跃 + 升格全息与火星粒子（带语音解说）](/academy-media/ch4-4-action-vfx.mp4)

**视频生成提示词（Seedance 1.0 Pro Fast · 5s · 16:9）**：

\`\`\`text
高速动作与克制物理特效融合示范：低角度动态跟拍，明黄机能冲锋衣猫耳少女单手撑住反光木质吧台高速飞跃滑行并顺势翻身稳健落地，冲锋衣下摆与飘带随惯性剧烈翻飞，动作高点轻微升格慢放，掌心古铜怀表绽放清透青蓝全息猫爪光晕，四周点缀细密飞溅雨滴与悬浮金橙火星粒子，逆光勾边锐利突出角色专注神情，绝无全屏光污染，24fps 电影质感
\`\`\`

> **技法拆解与解说要点**：先用「单手撑桌 → 高速飞跃滑行 → 翻身稳健落地」确立清晰的三段式物理动作骨架，在动作最高点加入轻微升格留白，仅围绕怀表与人物边缘点缀青蓝全息光晕与金橙火星两种克制粒子，让视觉焦点始终牢牢锁在人物动作与神情上。`,
    prompt_text: '',
    prompts: [],
    prompt_templates: [],
    showcase_media: [],
    positive_example: null,
    negative_example: null,
    positive_examples: [],
    negative_examples: [],
    cases: [],
  },
  {
    id: "ch-05-scriptwriting",
    course_id: DEFAULT_ACADEMY_COURSE_ID,
    sort_order: 5,
    title: "5. 剧本创作",
    summary: "强钩子大纲、搞笑台词与分集分镜拆解",
    content_md: `> **核心目标**：技术决定制作下限，剧本决定爆款上限。掌握**黄金 3 秒强钩子 + 反差喜剧台词 + 紧凑单集节拍**，写出天然适配 AI 漫剧视听化的高完播好剧本。

## 5.1 创意结构与强钩子

- **黄金 3 秒强钩子公式**：短视频与漫剧观众只有 2–3 秒耐心，绝对不要从「很久很久以前」讲背景，直接把人物扔进正在发生的**荒诞切片、极端反差或生死危机现场**（例：「满级仙尊周身金光结印，拉远一看竟在奶茶店用意念同时摇十二杯芋泥波波」）。
- **自带冲突的反差人设**：用「身份/外貌 × 行为/性格」的错位制造天然张力——高冷外形 × 抠门灵魂、绝世高手 × 职场菜鸟、硬核侦探 × 重度路痴，不用硬挠痒也能笑点频出。
- **一句话故事核检验**：动笔前用一句 30 字以内的话说清「**谁 + 迫切目标 + 荒诞阻碍 + 立刻要付出的代价**」，核不稳不进分镜。

![5.1 创意结构与强钩子：创意工作室对话孵化黄金 3 秒开局](/academy-media/ch5-1-creative-studio.png)

> **说明**：在创意会话中快速打磨一句话故事核与反差人设，把主角直接扔进荒诞或危机现场

### 实战案例：《仙尊的试用期》黄金 3 秒视觉反差钩子开局

摒弃「很久很久以前」旁白铺垫，用 30 字一句话故事核立住「满级仙尊 × 奶茶店试用期」错位反差，第 1 镜 3 秒内抓牢完播。

\`\`\`text
【镜1·5s】特写起幅：白衣仙尊双目微闭周身金光万丈、双手结印悬空，史诗配乐骤起——镜头快速拉远，原来他正用意念同时摇十二杯芋泥波波，店长探头怒喊：“新来的，少放冰，别超灵力指标！”
\`\`\`

> **实操提示**：动笔前先用一句话验证「谁 + 迫切目标 + 荒诞阻碍 + 立刻代价」，核心立不住绝不进分镜。

## 5.2 流畅搞笑台词写法

1. **短句口语化（去 AI 味 / 去翻译腔）**：删掉说教与书面解释词，把「我对此结果深感震惊并无法理解」改成「不是，这合理吗？！」，每句尽量压在 **18 字以内**，方便 5 秒镜头配音。
2. **预期违背（正经铺垫 → 突然拐弯）**：前两拍一本正经渲染史诗、悲壮或深情氛围，第三拍瞬间落回柴米油盐、扣工资或精准吐槽，反差越大越好笑。
3. **三拍喜剧法（Rule of Three）**：第一拍立规矩、第二拍强化预期、第三拍彻底打破规律抖包袱，是最稳的喜剧节奏公式。
4. **画面替台词说话**：能用角色瞪大眼睛、悄悄后退半步、偷藏零食演出来的戏，绝不写成旁白念出来；写完后务必出声通读一遍，拗口句子立刻重写。

![5.2 流畅搞笑台词：Bot 协作多智能体去 AI 味台词润色](/academy-media/ch5-script-bots.png)

> **说明**：调用全能专家与自定义编剧 Bot，按三拍喜剧法与预期违背把书面初稿改写成鲜活短句

### 实战案例：三拍喜剧法与预期违背神吐槽台词润色

在 Bot 协作的「全能专家」1v1 私聊中，直接把生硬的书面初稿按「去 AI 味短句（≤16 字）+ 三拍喜剧法 + 预期违背」一键批量改写为对比表，并逐句拆解「起·转·收」节拍与 5 秒配音气口。

![5.2 搞笑台词改写实战：《仙尊的试用期》全能专家 Bot 三拍喜剧法与预期违背对比表](/academy-media/ch5-2-funny-dialogue.png)

> **说明**：真实调用全能专家 Bot 把 5 句书面初稿改写成 ≤16 字爆笑短句（如「不转正？我渡劫都没这么狠。」），并逐句输出三拍喜剧与预期违背拆解

\`\`\`text
中景，仙尊面无表情单指轻点封口机，机器瞬间发出佛光嗡鸣自动封好二十杯奶茶；店长瞪大眼睛手中扫把啪嗒落地，急促吐槽：“它、它自己动了！谁、谁在按啊？” 喜剧夸张光效与清脆音效卡点
\`\`\`

> **实操提示**：写完台词一定大声念一遍，凡是像作文或说明书的句子立刻砍掉连接词重写。

## 5.3 情节完善与分集节拍

- **60–90 秒爆款单集四段式节奏表**：
  - **0–5 秒（视觉钩子）**：抛出核心矛盾或爆笑反差画面，第一时间锁住完播；
  - **5–25 秒（误会 / 冲突升级）**：主角尝试化解危机，结果弄巧成拙或被新角色打断，局势雪上加霜；
  - **25–50 秒（反转 / 高潮爆发）**：亮出底牌、奇招破局或身份意外曝光，把爽感或笑点推到峰值；
  - **50–65 秒（尾钩 / 回调卡点）**：回调开头埋下的伏笔或笑点，并在最后 2 秒抛出下一集新悬念。
- **落地为可拍摄分镜表**：按「**镜号 ｜ 时长（4–8s）｜ 景别与画面动作 ｜ 逐字台词 ｜ 音效/笑点备注**」拆解全集，在平台创意会话打磨完成后，一键提交落入分镜画布即可直接进入出片阶段。

![5.3 情节完善与分集节拍：项目概览集数、镜数与总时长管控](/academy-media/ch5-3-project-overview.png)

> **说明**：按 60–90 秒四段式节奏管控全集镜数与时长，一键核对缺首帧镜头并落入画布

### 实战案例：60 秒四段式爆款单集拆解为 8 镜可拍分镜表

按「0–5s 钩子 → 5–25s 误会升级 → 25–50s 奇招破局 → 50–65s 回调尾钩」拆出 8 镜时长与台词表，在项目概览追踪进度并提交画布。

![参考图：60 秒四段式爆款单集拆解为 8 镜可拍分镜表](/academy-media/ch3-1-storyboard-hub.png)

\`\`\`text
按【镜号｜时长(4-8s)｜景别与画面动作｜逐字台词(10-20字)｜音效/笑点备注】输出 8 镜 60 秒完整单集分镜表，结尾第 8 镜回调开篇「灵力指标」伏笔并在最后 2 秒抛出暗访宗门长老推门进店的新悬念
\`\`\`

> **实操提示**：在创意会话确认四段式节奏表后，通过分镜提交把镜号、时长和逐字台词一次性落入画布。`,
    prompt_text: '',
    prompts: [],
    prompt_templates: [],
    showcase_media: [],
    positive_example: null,
    negative_example: null,
    positive_examples: [],
    negative_examples: [],
    cases: [],
  },
  {
    id: "ch-06-depth-motion-ref",
    course_id: DEFAULT_ACADEMY_COURSE_ID,
    sort_order: 6,
    title: "6. 深度动作参考",
    summary: "参考视频采集、Depth Anything V2 深度捕捉与动作复现",
    content_md: `> **核心目标**：纯靠文字很难精确控制武术连招、街舞卡点或复杂表演走位。通过**「原视频采集 → 深度捕捉抽离纯动作骨架 → 多模态反哺驱动原创角色」**，实现零穿模复刻真人级流畅动态。

## 6.1 线上 / 抖音参考视频采集（DKT / yt-dlp）

- **平台一键采集入库**：在素材库「导入/下载视频」入口粘贴抖音或主流线上视频链接，平台内置 **DKT / \`yt-dlp\`** 自动解析并拉取高清无水印原视频存入项目素材库。
- **参考原片 3 大选片红线**：
  1. **时长严格 2–30 秒**（最佳 **4–12 秒**，对应单镜完整连招或一段舞步；短于 2 秒或超 30 秒会触发本地与上游时长拦截）；
  2. **一镜到底、无频繁快切**（混剪 MV 频繁跳切会导致深度场剧烈闪烁崩坏）；
  3. **单主体轮廓清晰、无前景路人大幅遮挡**，机位稳定且肢体动作舒展。
- **网络异常兜底方案**：抓取抖音 CDN 若偶遇网络层 SNI 阻断，可切换网络（如热点）或直接将本地录制/下载的动作原片上传至素材库，无缝衔接后续深度捕捉流程。

![6.1 参考视频采集：素材库视频导入与 DKT / yt-dlp 下载入口](/academy-media/ch6-1-video-import.png)

> **说明**：粘贴抖音/线上链接一键下载或本地上传 2–30 秒一镜到底动作原片进入视频库

[video:6.1 选片示范：符合 2–30 秒单主体标准的动作参考原视频](/academy-media/ch6-origin.mp4)

> **说明**：镜头稳定、无频繁跳切、主体轮廓清晰，为高质量深度捕捉打下基础

### 实战案例：抖音动作原片 DKT / yt-dlp 一键采集与 3 红线选片

演示如何在素材库「视频」Tab 通过链接解析或本地上传动作原片，按 2–30 秒、一镜到底、无前景遮挡 3 条红线筛选优质参考源。

\`\`\`text
从素材库导入 5 秒一镜到底单人武术收剑原视频（机位平稳、主体完整居中、无混剪跳切），校验时长在 2–30 秒区间内准备进入深度捕捉阶段
\`\`\`

> **实操提示**：下载抖音外链若偶遇网络 SNI 干扰，可切换热点或直接上传本地录制原片走同一流水线。

## 6.2 深度捕捉（Depth Anything V2 保留动作）

- **一键提取深度 / 白模动作视频**：在素材库选中已入库的原视频，点击 **「深度捕捉」**，系统调用 **Depth Anything V2** 逐帧估算场景与人物深度，生成纯净的灰度/白模深度参考视频。
- **为什么要做深度剥离**：直接拿真人原视频做参考，极易把原片里的真人脸、现实服装和杂乱背景「串色」带进漫剧成片；经过深度捕捉后，**原片外观纹理被彻底剥离**，只保留精准的三维空间层次、肢体运动轨迹与真实摄影机呼吸感。
- **质检与裁切技巧**：若原片超过 12 秒，先截取动作最精彩的 5–8 秒核心片段再跑深度捕捉；预览生成的深度视频，确认主角剪影边界锐利、前后景深层次分明即可进入下一步。

![6.2 深度捕捉：Depth Anything V2 双屏逐帧对比面板](/academy-media/ch6-depth-capture.png)

> **说明**：本地 Gradio 实时连通，支持上传 MP4 一键推理并同步播放原片与深度视频对比

[video:6.2 深度捕捉产物：Depth Anything V2 纯净深度动作视频](/academy-media/ch6-depth.mp4)

> **说明**：彻底剥离原片真人脸、现实服装与背景纹理，只保留三维空间层次与肢体轨迹

### 实战案例：原片裁切 5 秒核心段跑 Depth Anything V2 双屏质检

将入库原片裁出最精彩的 5 秒动作段送入素材库「深度捕捉」，通过双屏同步播放核对主体剪影边缘锐度与前后景深层次。

\`\`\`text
使用 Depth Anything V2 对 5 秒核心动作原片执行逐帧深度估计，双屏同步检查主角转身肢体轮廓清晰无闪烁，彻底剥离原片人物长相与杂乱现实背景
\`\`\`

> **实操提示**：原片超过 12 秒时先截取核心 5–8 秒动作段再跑深度捕捉，推理更快且单镜动作精度最高。

## 6.3 深度动作视频反哺生成

- **画布四槽位协同连线**：
  - **视频槽位**：连线刚生成的**深度动作参考视频**（平台自动为 Seedance 2.5 声明 \`omni_reference_task_type: "reference"\`，确保走参考模式而非视频编辑模式）；
  - **图片槽位**：连线目标原创角色的**四视图** + 目标**场景全局图**；
  - **音频槽位（可选）**：如本镜带角色台词，同步连线该角色的音色干声样本。
- **反哺提示词必写分工声明**：明确告知模型「**严格复刻参考视频中的肢体动作轨迹、节奏与运镜，将主体完全替换为图 1 角色，置于图 2 场景中，去除灰白深度图质感，渲染为真实光影与布料物理动态**」。
- **动作适配要点**：若角色服装有长裙、披风或长发，在提示词中补充「衣摆与发丝随转身动作自然飘动」，让二次元/古风服饰的次级物理动态与深度骨架自然融为一体。

[video:6.3 深度动作反哺最终成品：深度骨架驱动原创银发剑客雨夜廊道挥剑前冲（带语音解说）](/academy-media/ch6-3-driven-result.mp4)

> **三联闭环对比说明**：对照 6.1 动作参考原视频（\`ch6-origin.mp4\`）→ 6.2 Depth Anything V2 深度动作视频（\`ch6-depth.mp4\`）→ 6.3 最终角色动作成品（\`ch6-3-driven-result.mp4\`），可以看到廊道纵深透视、举剑前冲轨迹与镜头跟拍节奏 100% 沿袭深度骨架，同时原片外观被彻底替换为全新银发青衣剑客与电影级霓虹雨夜光影。

### 实战案例：原视频 → 深度视频 → 最终角色动作视频三联闭环落地

将 6.2 提取的深度动作参考与角色/场景视觉锚点协同输入，声明彻底去除灰白深度质感并补足风衣下摆、银发与水花倒影物理动态，生成最终角色动作大片。

**深度反哺驱动提示词（Seedance 1.0 Pro Fast · 5s · 16:9）**：

\`\`\`text
严格复刻深度动作参考的走廊前冲与举剑轨迹：暗夜细雨赛博长廊中，左右冷蓝与暖橙垂直霓虹立柱形成强烈空间纵深，银白短发深青立领风衣剑客稳健踏步向前移动，手臂高举发光冷蓝长剑顺势轻挥带出清透剑光残影，风衣下摆与银发随前冲惯性自然飘动，地面水花倒影流动，彻底去除灰白深度图质感，摄影机平稳低角度同步跟随，动作连贯流畅零穿模，24fps 电影级二次元质感
\`\`\`

> **实操提示**：反哺提示词必写「彻底去除灰白深度图质感」及「风衣下摆/长发随动作自然飘动」，防止把深度灰模画进成片；同时配合 MiniMax 语音解说或角色台词音轨完成视听闭环。`,
    prompt_text: '',
    prompts: [],
    prompt_templates: [],
    showcase_media: [],
    positive_example: null,
    negative_example: null,
    positive_examples: [],
    negative_examples: [],
    cases: [],
  },
  {
    id: "ch-07-scene-3d-director",
    course_id: DEFAULT_ACADEMY_COURSE_ID,
    sort_order: 7,
    title: "7. 三维导演台",
    summary: "室内装修 3D 素材选件、空间布局搭配与多机位出图参考",
    content_md: `> **核心目标**：用「场景三维」内置的 **113 件真实 PBR 室内家具与硬装建筑面**，像专业室内设计师一样快速搭建完整、比例精准的 3D 样板间，再通过导演台多机位取景驱动高精出图与连贯视频——彻底消灭**房间陈设瞬移、家具比例失调与正反打越轴**。

## 7.1 室内装修素材库选件与复用

- **善用内置 113 件布景家具库**：打开项目「素材 → 场景三维 → 新建三维场景」，在左侧「素材库 → 三维素材」切到 **「布景家具」**，内置 Poly Haven 写实 PBR 模型与 Grab3D 轻量家具补库，支持关键词搜索和 **12 大室内功能分组筛选**（沙发椅凳、床与卧室、桌、柜与收纳、软装、装饰、绿植、灯具、厨房、卫浴、洗衣等）。
- **按主次清单先选件、后细化**：做客厅/卧室/书房室内装修时，先用「加入」或「存素材」收齐三大层级资产，避免一开始就堆砌零碎小摆件：
  1. **核心锚点大件（定风格与动线）**：如经典真皮三人主沙发、大理石圆形茶几、现代原木电视柜；
  2. **功能围合与收纳件（补层次与实用性）**：如中古真皮休闲单人椅 + 真皮脚凳坐墩、现代实木扶手单椅、实木沙发边几、原木展示书架、钢木抽屉收纳高柜；
  3. **生活氛围软装件（提高级感）**：如窗边复古手冲咖啡推车、落地灯与陶瓷台灯、极简装饰挂画与羊毛地毯。
- **跨集与跨镜头资产复用**：点击「存素材」将选好的高精家具沉淀到项目 GLB 素材库，后续在同一套住宅里扩建餐厅、卧室或拍摄不同集数时，直接从「项目」标签秒级复用，整季家装风格与真实米制尺寸（1:1 真实人机比例）始终统一。

![7.1 室内装修素材库选件：布景家具 113 件与 12 大室内分类筛选](/academy-media/ch7-1-studio3d-assets.png)

> **说明**：在「布景家具 113」中按沙发椅凳、桌、柜与收纳、软装、灯具等 12 个分类快速筛选，一键「加入」场景或「存素材」长期复用

### 实战案例：现代原木客厅 10 件核心 PBR 家具选件与风格统一

以「现代原木轻奢客厅」为例，在布景家具库中按「沙发椅凳 / 桌 / 柜与收纳」筛选并依次导入三人主沙发、大理石圆茶几、中古休闲单椅配脚凳、现代实木扶手椅、原木电视柜、展示书架、钢木高斗柜与手冲咖啡车，锁定胡桃木 + 真皮 + 暖灰奶油统一材质基调。

\`\`\`text
室内装修 3D 选件规范：以现代原木轻奢风为基调，优先选用同色系实木/胡桃木与深棕/黑色真皮 PBR 家具（三人沙发、大理石圆茶几、中古单人椅配脚凳、实木扶手椅、原木电视柜、展示书架、钢木高斗柜、手冲咖啡车），全套保持 1:1 真实米制尺寸存入项目复用
\`\`\`

> **实操提示**：选件时先定「主色调 + 两种核心材质（如胡桃木 + 深色真皮）」，切忌把中式红木、赛博霓虹和欧式雕花混装在同一间房里。

## 7.2 室内空间布局与家具软装摆放

- **先搭硬装空间骨架（墙、地、窗、护墙）**：在「② 编排」中先用硬装面确立房间长宽高与采光方向——例如搭建 **6.8m × 5.4m 温润橡木实木地板**、**奶油白沙发背景墙**与**西侧极窄大落地窗**，在背景墙加设浅胡桃木护墙板、5 根原木格栅竖条与双幅莫兰迪装饰画，底部配深胡桃踢脚线；同时**留出南侧与东侧敞开不封墙**，方便后续导演机位自由取景不被遮挡。
- **遵循「围合会客 + 清晰动线」家具摆放法则**：
  - **视觉中心锚定**：以 **3.7m × 2.6m 暖灰卡其羊毛地毯**圈定客厅核心会客区，三人主沙发背靠北侧格栅墙，正前方居中摆大理石圆形茶几（留出 45–55cm 舒适通行间距）；
  - **三角围合构图**：西侧落地窗前斜角摆放中古真皮休闲单人椅 + 软包脚凳，东侧对称放现代实木扶手单椅，形成自然交流的半围合会客区；
  - **靠墙收纳与功能分区**：北墙左右两端分别贴墙摆钢木抽屉高柜与原木展示书架，南侧对向置入现代原木电视柜，落地窗南角放置复古手冲咖啡推车，形成「会客 + 影音 + 窗边咖啡角」三区动线。
- **用 Gizmo 与软装灯光收尾**：在「编排」对象列表点选任意家具即可调出 3D 位移/旋转 Gizmo 精细贴地防穿模，最后补上沙发左侧黄铜落地灯、右侧边几陶瓷台灯与茶几胡桃木托盘/精装画册，让空间既有建筑秩序又有真实生活烟火气。

![7.2 室内空间布局与软装搭配：硬装墙地窗与真实 PBR 家具 Gizmo 编排](/academy-media/ch7-studio3d.png)

> **说明**：在「② 编排」中组合硬装墙地窗与 10 件真实 PBR 家具，选中核心家具（如主沙发）用 Gizmo 精调位置朝向与围合间距，零穿模零漂浮

### 实战案例：6.8m × 5.4m 现代原木客厅硬装围合与软装层次编排

采用 L 型双面敞开硬装（北侧胡桃木格栅护墙 + 西侧大落地窗），在暖灰羊毛地毯上以「主沙发 + 圆茶几 + 中古单椅/脚凳 + 实木扶手椅」构建三角围合会客区，并用落地灯、台灯与茶几托盘画册点亮软装层次。

![参考图：6.8m × 5.4m 现代原木客厅硬装围合与软装层次编排](/academy-media/ch7-1-studio3d-assets.png)

\`\`\`text
严格遵循图1场景三维编排视图的室内装修布局：北墙为奶油白乳胶漆配浅胡桃木护墙板、右侧竖向木格栅与双幅莫兰迪装饰画，西墙为极窄深灰框晴日大落地窗；暖灰羊毛地毯居中摆放经典真皮三人主沙发、大理石圆茶几、中古休闲单椅与脚凳、现代实木扶手椅，两侧配实木边几台灯、落地灯、原木书架、钢木高斗柜、现代原木电视柜与窗边手冲咖啡车，全部家具严格贴地无穿模
\`\`\`

> **实操提示**：拍室内 3D 场景务必只封相机面向的 2 面背景墙，留出背后 2 面敞开，这样广角拉远取景时绝不会被墙体挡住镜头。

## 7.3 室内多机位导演台取景与出图参考

- **预调预览环境与多机位书签**：切到 **「③ 分镜」**，先调节**环境光与主光强度**预演室内明暗层次（建议环境光 0.9–1.05、主光 0.85–0.95 防止浅色墙面过曝），再通过方位、仰角、距离与目标点滑杆（或鼠标拖曳）一次存好 **4 组室内标准机位书签**：
  1. **机位 1 · 客厅 24mm 广角全景**：交代整体硬装拓扑、落地窗采光与全部功能分区；
  2. **机位 2 · 沙发会客区 50mm 平视中景**：模拟真人坐姿/站姿视线高度（约 0.85–1.1m），左右单椅做自然前景纵深，适合双人对话或家居展示主图；
  3. **机位 3 · 落地窗休闲单椅 85mm 特写**：聚焦窗边单椅、脚凳与复古咖啡车局部光影，拍氛围感特写与慢推空镜；
  4. **机位 4 · 室内空间动线俯视全景**：鸟瞰核对家具间距、通行走廊与动线合理性。
- **纯净视口截图 → 参考生图（照片级精装效果图）**：截图前先在「编排」里点击**「取消选中」**消除 Gizmo 坐标轴，再点右上角 **「视口截图」**导出多张机位参考图；接入生图模型时明确声明「**严格忠于图 1 三维机位的室内空间结构、门窗方位与每件家具位置比例，完全去除三维预览平光感，渲染为自然窗光漫反射、真实木纹皮革纹理与温暖柔和室内氛围光的建筑摄影级实拍效果图**」。
- **多机位参考生视频（零穿帮室内漫游与剧情戏）**：既可将定稿的高精装修效果图走图生视频（\`ratio: adaptive\`）生成缓慢推轨的室内空镜漫游，也可在分镜画布将「室内 3D 机位图 + 角色四视图 + 角色音色」连入四槽位，无论切全景、平视中景还是窗边反打，落地窗、挂画、书架与沙发位置 100% 严丝合缝。

![7.3 室内多机位导演台取景：灯光预览、视角滑杆与 4 机位书签参考](/academy-media/ch7-3-studio3d-camera.png)

> **参考图说明**：基于 \`ch7-3-studio3d-camera.png\` 中的 **机位 2 · 沙发会客区 50mm 平视中景** 机位图（取消选中隐藏 Gizmo 并导出纯净 3D 视口图作为图生视频参考输入），锁定北墙浅胡桃木护墙板、左绿右暖棕双幅莫兰迪装饰画与右侧原木竖格栅、黑色真皮拉扣三人主沙发、大理石圆茶几配木托盘画册、实木扶手黑皮单椅、边几台灯、原木展示书架、布艺落地灯、黑钢原木高斗柜与中古休闲单椅/脚凳的空间透视和真实比例。

### 实战案例：现代原木客厅 50mm 机位图 → 建筑摄影级精装实景慢推成片

以 \`ch7-3-studio3d-camera.png\` 的现代原木客厅 50mm 平视中景机位图作为参考输入，真实调用 **Seedance 1.0 Pro Fast**（5s · 720p · 16:9）完成图生视频渲染，并搭配 **MiniMax \`speech-2.8-hd\`** 中文解说音轨合成为室内装修成片示例。

[video:室内三维机位参考生成成片示例](/academy-media/ch7-3-interior-ref-video.mp4)

**该视频真实使用的生成提示词（Seedance 1.0 Pro Fast · 5s · 720p · 16:9，一键可复制）**：

\`\`\`text
严格遵循图1现代原木客厅 50mm 平视中景三维机位图的房间结构、家具摆位与遮挡比例，将画面细腻渲染为《安邸 AD》建筑摄影级现代原木轻奢客厅实景：保留北墙浅胡桃木护墙板、左绿右暖棕双幅莫兰迪装饰画与右侧原木竖格栅，黑色真皮拉扣三人沙发、大理石圆茶几配木托盘与画册、左下实木扶手黑皮单椅、左后实木边几暖光台灯与原木展示书架、右后布艺落地灯与黑钢原木高斗柜、右侧深棕中古单椅及脚凳全部位置稳固零漂移；右侧大落地窗透入柔和温暖的午后自然斜阳，在浅奶油羊毛地毯与橡木地板上铺开细腻柔影，台灯与落地灯亮起温润暖光，真皮肌理与胡桃木纹真实自然，镜头极为平稳缓慢向前平推（slow dolly-in），24fps 电影级室内实拍质感
\`\`\`

> **运镜与光影实操要点**：
> 1. **导出纯净视口去 Gizmo**：在「③ 分镜」导出机位参考图前，务必先点「取消选中」隐藏红绿蓝坐标轴，只保留干净的 3D 视口构图，避免把软件按钮或辅助线带进参考图；
> 2. **50mm 平视单主慢推（slow dolly-in）**：5 秒建筑空间展示镜头只安排单一平稳的缓慢前推运镜，既能体现前景单椅、茶几与背景格栅墙之间的立体纵深，又能让所有家具与硬装结构 100% 稳固零漂移；
> 3. **自然斜阳主光 + 局部暖灯辅光**：提示词里明确写出右侧落地窗投下的柔和午后斜影，并用边几台灯与落地灯的温润暖光提亮真皮拉扣和胡桃木纹细节，彻底褪去三维预览的平光塑料感。`,
    prompt_text: '',
    prompts: [],
    prompt_templates: [],
    showcase_media: [],
    positive_example: null,
    negative_example: null,
    positive_examples: [],
    negative_examples: [],
    cases: [],
  },
]

function json(res, status, body) {
  res.statusCode = status
  res.setHeader('Content-Type', 'application/json; charset=utf-8')
  res.end(JSON.stringify(body))
}

function academyError(message, status = 400, code = 'academy_error', extra = {}) {
  return Object.assign(new Error(message), { status, kind: 'academy', code, extra })
}

function safeJsonParse(raw, fallback) {
  if (raw === null || raw === undefined || raw === '') return fallback
  if (typeof raw === 'object') return raw
  try {
    const parsed = JSON.parse(String(raw))
    return parsed === null || parsed === undefined ? fallback : parsed
  } catch {
    return fallback
  }
}

/**
 * 兼容 ISO-8601（带 Z/时区）、SQLite datetime('now')（无时区按 UTC）以及 epoch 秒/毫秒。
 */
export function parseTimestampMs(raw) {
  if (raw === null || raw === undefined || raw === '') return NaN
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw)) return NaN
    return raw > 1e12 ? raw : raw * 1000
  }
  const s = String(raw).trim()
  if (!s) return NaN
  if (/^\d+(\.\d+)?$/.test(s)) {
    const num = Number(s)
    return num > 1e12 ? num : num * 1000
  }
  if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(\.\d+)?$/.test(s)) {
    return Date.parse(`${s.replace(' ', 'T')}Z`)
  }
  return Date.parse(s)
}

function nowIso(nowMs = Date.now()) {
  return new Date(nowMs).toISOString()
}

function slugId(prefix) {
  return `${prefix}_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}`
}

function toBoolInt(val, defaultVal = 1) {
  if (val === undefined || val === null) return defaultVal
  if (typeof val === 'boolean') return val ? 1 : 0
  if (typeof val === 'number') return val ? 1 : 0
  const s = String(val).trim().toLowerCase()
  if (['0', 'false', 'no', 'off'].includes(s)) return 0
  if (['1', 'true', 'yes', 'on'].includes(s)) return 1
  return defaultVal
}

function firstDefined(...vals) {
  for (const v of vals) {
    if (v !== undefined) return v
  }
  return undefined
}

function normalizeArrayInput(raw, fallback = []) {
  if (raw === undefined) return fallback
  if (Array.isArray(raw)) return raw
  if (typeof raw === 'string') {
    const parsed = safeJsonParse(raw, null)
    if (Array.isArray(parsed)) return parsed
    return fallback
  }
  if (raw && typeof raw === 'object') return [raw]
  return fallback
}

function normalizeObjectInput(raw, fallback = {}) {
  if (raw === undefined) return fallback
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) return raw
  if (Array.isArray(raw)) return raw[0] && typeof raw[0] === 'object' ? raw[0] : fallback
  if (typeof raw === 'string') {
    const parsed = safeJsonParse(raw, null)
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed
    if (Array.isArray(parsed) && parsed[0] && typeof parsed[0] === 'object') return parsed[0]
  }
  return fallback
}

function inferMediaTypeFromUrl(url, fallback = 'image') {
  const clean = String(url || '').split('#')[0].split('?')[0].trim().toLowerCase()
  if (/\.(mp4|webm|mov|m4v|ogv)$/.test(clean)) return 'video'
  if (/\.(mp3|wav|m4a|aac|ogg|opus|flac)$/.test(clean)) return 'audio'
  if (/\.(png|jpe?g|webp|gif|avif|bmp|svg)$/.test(clean)) return 'image'
  return fallback
}

function normalizeMediaTypeValue(rawType, url = '') {
  const s = String(rawType || '').trim().toLowerCase()
  if (s === 'image' || s === 'img' || s === 'photo') return 'image'
  if (s === 'audio' || s === 'voice' || s === 'sound') return 'audio'
  if (s === 'video' || s === 'clip' || s === 'movie') return 'video'
  return inferMediaTypeFromUrl(url, 'image')
}

export function normalizeSectionKey(raw) {
  if (raw === null || raw === undefined) return ''
  if (typeof raw === 'object' && !Array.isArray(raw)) {
    const val = firstDefined(raw.sectionKey, raw.section_key)
    return val === null || val === undefined ? '' : String(val).trim()
  }
  return String(raw).trim()
}

export function normalizeMediaList(raw, fallback = []) {
  if (raw === undefined) return fallback
  const parsed = typeof raw === 'string' ? safeJsonParse(raw, null) : raw
  let arr = []
  if (Array.isArray(parsed)) {
    arr = parsed
  } else if (parsed && typeof parsed === 'object') {
    arr = Array.isArray(parsed.items) ? parsed.items : [parsed]
  } else if (typeof raw === 'string' && raw.trim()) {
    arr = [raw.trim()]
  } else {
    return fallback
  }

  const out = []
  for (const item of arr) {
    if (typeof item === 'string') {
      const url = item.trim()
      if (!url) continue
      out.push({ type: inferMediaTypeFromUrl(url), url })
      continue
    }
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue
    const {
      section_key: _legacySectionKey,
      media_url: _legacyMediaUrl,
      mediaType: _legacyMediaType,
      media_type: _legacyMediaTypeSnake,
      cover_url: _legacyCoverUrl,
      ...rest
    } = item
    const url = String(firstDefined(item.url, item.src, item.mediaUrl, item.media_url, '') ?? '').trim()
    const title = String(firstDefined(item.title, item.name, item.label, '') ?? '').trim()
    const caption = String(firstDefined(item.caption, item.description, item.desc, '') ?? '').trim()
    const poster = String(firstDefined(item.poster, item.coverUrl, item.cover_url, '') ?? '').trim()
    const id = item.id !== undefined && item.id !== null ? String(item.id).trim() : ''
    const sectionKey = normalizeSectionKey(item)
    if (!url && !title && !id) continue
    const type = normalizeMediaTypeValue(
      firstDefined(item.type, item.kind, item.mediaType, item.media_type),
      url,
    )
    const normalized = {
      ...rest,
      ...(id ? { id } : {}),
      ...(sectionKey ? { sectionKey } : {}),
      type,
      url,
      ...(title ? { title } : {}),
      ...(caption ? { caption } : {}),
      ...(poster ? { poster } : {}),
    }
    if (!sectionKey) delete normalized.sectionKey
    out.push(normalized)
  }
  return out
}

export function normalizeCaseList(raw, fallback = []) {
  if (raw === undefined) return fallback
  const arr = normalizeArrayInput(raw, null)
  if (!Array.isArray(arr)) return fallback

  const out = []
  for (let i = 0; i < arr.length; i++) {
    const item = arr[i]
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue
    const {
      section_key: _legacySectionKey,
      video_url: _legacyVideoUrl,
      ref_images: _legacyRefImages,
      reference_images: _legacyReferenceImages,
      ref_audio_url: _legacyRefAudioUrl,
      audio_url: _legacyAudioUrl,
      prompt_text: _legacyPromptText,
      ...rest
    } = item
    const id = item.id !== undefined && item.id !== null ? String(item.id).trim() : ''
    const sectionKey = normalizeSectionKey(item)
    const title = String(firstDefined(item.title, item.name, '') ?? '').trim()
    const description = String(firstDefined(item.description, item.desc, item.summary, '') ?? '').trim()
    const videoUrl = String(firstDefined(item.videoUrl, item.video_url, item.video, '') ?? '').trim()
    const prompt = String(firstDefined(item.prompt, item.promptText, item.prompt_text, '') ?? '').trim()
    const refAudioUrl = String(
      firstDefined(item.refAudioUrl, item.ref_audio_url, item.audioUrl, item.audio_url, item.audio, '') ?? '',
    ).trim()
    const rawRefs = firstDefined(
      item.refImages,
      item.ref_images,
      item.referenceImages,
      item.reference_images,
      item.images,
    )
    const refImages = Array.isArray(rawRefs)
      ? rawRefs
          .map((img) => {
            if (typeof img === 'string') return img.trim()
            if (img && typeof img === 'object') return String(firstDefined(img.url, img.src, '') ?? '').trim()
            return ''
          })
          .filter(Boolean)
      : typeof rawRefs === 'string' && rawRefs.trim()
        ? [rawRefs.trim()]
        : []
    const tips = item.tips !== undefined && item.tips !== null ? String(item.tips).trim() : ''

    if (!title && !videoUrl && !prompt && refImages.length === 0 && !refAudioUrl && !id) continue
    const normalized = {
      ...rest,
      ...(id ? { id } : {}),
      ...(sectionKey ? { sectionKey } : {}),
      ...(title ? { title } : {}),
      ...(description ? { description } : {}),
      ...(videoUrl !== '' || item.videoUrl !== undefined || item.video_url !== undefined ? { videoUrl } : {}),
      ...(prompt ? { prompt } : {}),
      refImages,
      ...(refAudioUrl !== '' || item.refAudioUrl !== undefined || item.ref_audio_url !== undefined ? { refAudioUrl } : {}),
      ...(tips ? { tips } : {}),
    }
    if (!sectionKey) delete normalized.sectionKey
    out.push(normalized)
  }
  return out
}

function normalizeExampleOrNull(raw, fallback = null) {
  if (raw === undefined) return fallback
  if (raw === null || raw === '') return null
  const obj = normalizeObjectInput(raw, null)
  if (!obj || typeof obj !== 'object' || Array.isArray(obj) || Object.keys(obj).length === 0) return null
  return obj
}

function normalizeChapterWriteFields(body = {}, existing = null) {
  const existingPrompts = existing ? safeJsonParse(existing.prompts_json, []) : []
  const existingMedia = existing ? normalizeMediaList(safeJsonParse(existing.showcase_media_json || existing.media_json, []), []) : []
  const existingPos = existing ? safeJsonParse(existing.positive_examples_json, []) : []
  const existingNeg = existing ? safeJsonParse(existing.negative_examples_json, []) : []
  const existingGood = existing ? normalizeExampleOrNull(safeJsonParse(existing.good_example_json, existingPos[0] || null), null) : null
  const existingBad = existing ? normalizeExampleOrNull(safeJsonParse(existing.bad_example_json, existingNeg[0] || null), null) : null
  const existingCases = existing ? normalizeCaseList(safeJsonParse(existing.cases_json, []), []) : []

  const rawPromptText = firstDefined(body.promptText, body.prompt_text)
  const rawPrompts = firstDefined(
    body.prompts,
    body.promptTemplates,
    body.prompt_templates,
    body.promptsJson,
    body.prompts_json,
  )
  let prompts = rawPrompts !== undefined ? normalizeArrayInput(rawPrompts, []) : existingPrompts
  let promptText =
    rawPromptText !== undefined
      ? String(rawPromptText ?? '')
      : existing
        ? String(existing.prompt_text || '')
        : ''

  if (rawPromptText !== undefined && rawPrompts === undefined && promptText.trim() && prompts.length === 0) {
    prompts = [{ id: 'prompt-default', title: '标准提示词', prompt: promptText }]
  } else if (rawPrompts !== undefined && rawPromptText === undefined) {
    const first = prompts[0]
    promptText =
      typeof first === 'string'
        ? first
        : String(first?.prompt || first?.text || first?.content || (prompts.length === 0 ? '' : promptText) || '')
  }

  const rawMedia = firstDefined(
    body.showcaseMedia,
    body.showcase_media,
    body.showcaseMediaJson,
    body.showcase_media_json,
    body.media,
    body.mediaJson,
    body.media_json,
  )
  const media = rawMedia !== undefined ? normalizeMediaList(rawMedia, []) : existingMedia

  const rawPos = firstDefined(
    body.positiveExamples,
    body.positive_examples,
    body.positiveExamplesJson,
    body.positive_examples_json,
  )
  const rawGood = firstDefined(
    body.goodExample,
    body.good_example,
    body.positiveExample,
    body.positive_example,
    body.goodExampleJson,
    body.good_example_json,
  )
  let positiveExamples = rawPos !== undefined ? normalizeArrayInput(rawPos, []) : existingPos
  let goodExample = rawGood !== undefined ? normalizeExampleOrNull(rawGood, null) : existingGood
  if (rawGood !== undefined && rawPos === undefined) {
    positiveExamples = goodExample ? [goodExample] : []
  } else if (rawPos !== undefined && rawGood === undefined) {
    goodExample = normalizeExampleOrNull(positiveExamples[0], null)
  }

  const rawNeg = firstDefined(
    body.negativeExamples,
    body.negative_examples,
    body.negativeExamplesJson,
    body.negative_examples_json,
  )
  const rawBad = firstDefined(
    body.badExample,
    body.bad_example,
    body.negativeExample,
    body.negative_example,
    body.badExampleJson,
    body.bad_example_json,
  )
  let negativeExamples = rawNeg !== undefined ? normalizeArrayInput(rawNeg, []) : existingNeg
  let badExample = rawBad !== undefined ? normalizeExampleOrNull(rawBad, null) : existingBad
  if (rawBad !== undefined && rawNeg === undefined) {
    negativeExamples = badExample ? [badExample] : []
  } else if (rawNeg !== undefined && rawBad === undefined) {
    badExample = normalizeExampleOrNull(negativeExamples[0], null)
  }

  const rawCases = firstDefined(body.cases, body.casesJson, body.cases_json)
  const cases = rawCases !== undefined ? normalizeCaseList(rawCases, []) : existingCases

  return {
    title:
      body.title !== undefined
        ? String(body.title || '').trim()
        : existing
          ? String(existing.title || '')
          : '',
    summary:
      body.summary !== undefined
        ? String(body.summary ?? '')
        : existing
          ? String(existing.summary || '')
          : '',
    content_md:
      firstDefined(body.contentMd, body.content_md, body.content) !== undefined
        ? String(firstDefined(body.contentMd, body.content_md, body.content) ?? '')
        : existing
          ? String(existing.content_md || '')
          : '',
    prompt_text: promptText,
    prompts_json: JSON.stringify(prompts),
    media_json: JSON.stringify(media),
    showcase_media_json: JSON.stringify(media),
    good_example_json: JSON.stringify(goodExample),
    bad_example_json: JSON.stringify(badExample),
    positive_examples_json: JSON.stringify(positiveExamples),
    negative_examples_json: JSON.stringify(negativeExamples),
    cases_json: JSON.stringify(cases),
    sort_order:
      firstDefined(body.sortOrder, body.sort_order) !== undefined
        ? Math.max(0, Math.round(Number(firstDefined(body.sortOrder, body.sort_order)) || 0))
        : existing
          ? Number(existing.sort_order || 0)
          : 0,
    published:
      body.published !== undefined
        ? toBoolInt(body.published, 1)
        : existing
          ? Number(existing.published ?? 1)
          : 1,
  }
}

/** 旧版预置 7 大章节正文（用于精准识别未手工改过的存量默认章节并幂等升级） */
const LEGACY_DEFAULT_CHAPTER_CONTENT_MD = {
  'ch-01-visual-consistency': `## 核心目标
在正式进入分镜出片前，先用**标准设定图 + 固定音色样本**把全剧最容易漂移的 4 个维度锁死：角色、场景、道具、音色。

## 1. 角色一致性与角色四视图
- **必做资产**：为每位核心角色先生成一张白底/浅灰底的**角色四视图（正面、左侧面、右侧面、背面）**，固定发型、五官特征、瞳色、服装纹理与配色锚点。
- **命名锚点**：在提示词中使用稳定的服装与外貌关键词（如「银灰齐肩短发、左耳银色耳扣、深青立领风衣配暗金盘扣」），不要在不同镜头临时改称呼。
- **画布连线**：在分镜画布将角色节点直接连线到对应出片镜的图片槽位，让模型持续读取同一视觉锚点。

## 2. 场景一致性、全局图与全景图
- **先全局后分镜**：先出 1 张高信息量的**场景全局图 / 360° 全景设定图**，明确主光源方向、建筑结构、门窗方位与主色调。
- **同景多角度**：拍摄特写或反打镜头时，同时连线「场景全局图 + 角色四视图」，并在提示词声明当前机位朝向（如「背靠落地窗，窗外霓虹冷光洒在右肩」）。

## 3. 道具一致性与道具三视图
- 对反复出现的关键道具（佩剑、手机、信物、载具）单独生成**道具三视图（正视、侧视、俯视/细节）**，材质与尺寸在提示词中保持一致描述。

## 4. 角色音色一致性绑定
- 在角色资产中绑定一段 **2–30 秒清晰无背景噪音的音色参考音频**，并在全剧保持同一角色对应同一音色文件，确保跨集跨镜声线统一。`,
  'ch-02-dialogue-audio': `## 核心目标
让观众「听得清、对得上嘴型、分得清谁在说话」，避免跨镜变声、字幕错拍与台词念不完被腰斩。

## 1. 镜头时长与台词字数黄金配比
- 正常中文语速约 **4–5 字/秒**，情绪激昂可达 6 字/秒，低沉独白约 3 字/秒。
- 平台分镜默认时长为 **4–12 秒**（原生音轨下限 4 秒）：
  - 5 秒镜头：建议 **12–20 字**（留出 0.5 秒起幅与 0.5 秒情绪收尾）；
  - 8 秒镜头：建议 **24–35 字**；
  - 超过 40 字的长台词务必拆成 2 个正反打或过肩镜，切忌硬塞进单镜。

## 2. 严格按角色绑定音色念台词
- 每个角色固定绑定 1 条 2–30 秒高质量参考干声（无 BGM、无混响、情绪贴近角色主性格）。
- 开启原生音轨（Seedance 2.5 默认开启）时，在提示词中明确写清**说话人、语气、情绪与逐字台词**，并将该角色的音色样本放入音频槽位。
- **单镜单主说话人原则**：上游单请求只接一条 \`audio_url\`，双人交替对话请拆成正反打镜头，每镜只让对应说话人开口并绑定其音色，彻底避免串声。

## 3. 字幕时间轴与情绪标点控制
- 用逗号/顿号控制换气停顿，用破折号或省略号表达犹豫，让模型自然停顿以便后期字幕精确贴合。
- 关键台词避免生僻同音字，必要时用口语化改写确保发音准确。`,
  'ch-03-video-pipeline': `## 核心目标
不同镜头用对生成链路，既省积分又稳画质：**定美术用文生图、探氛围用文生视频、保构图用图生视频、保角色/动作/音色用多模态参考**。

## 1. 四大核心工作流选型
1. **文生图（T2I）**：先低成本反复抽卡定下关键帧构图、光影与角色姿势，满意后再转动态，避免直接抽视频浪费积分。
2. **文生视频（T2V）**：适合无固定角色的空镜、气象变化、城市延时、抽象转场与概念探索。
3. **图生视频（I2V / 首尾帧）**：锁定首帧构图直接动起来。注意：**带首帧或尾帧时比例需用 \`adaptive\` 跟随首帧画幅**，且与参考图模式互斥。
4. **多模态参考生成（Omni Reference）**：同时传入**参考图（角色/场景/道具）+ 参考视频（动作/运镜）+ 参考音频（角色音色）+ 提示词**，是连续漫剧的核心主力模式。

## 2. 提示词四要素万能公式
> **【主体与状态】+【具体动作与变化过程】+【环境光影与氛围】+【镜头语言与画质】**

- 动词要**可视觉化**（用「猛然转身拔剑，衣摆扬起」替代「感到十分愤怒」）。
- 明确动作起止状态（从什么姿势 → 做到什么动作 → 停在哪里），防止模型自由发挥变形。

## 3. 参数避坑清单
- **时长**：分镜常规选 **4–8 秒**；复杂动作给足 6–10 秒，避免 4 秒内塞入 3 个大动作导致加速鬼畜。
- **参考视频**：单段严格控制在 **2–30 秒**，系统自动注入 \`omni_reference_task_type: "reference"\` 防止被误判为视频编辑。`,
  'ch-04-director-camera': `## 核心目标
把「能动起来的图」升级成「有导演思维的影视镜头」，用景别、运镜、转场和特效讲故事。

## 1. 景别阶梯与情绪对应
- **大远景 / 全景（EWS / WS）**：开场建立世界观与空间关系，交代时间、天气与人物所处位置。
- **中景 / 中近景（MS / MCU）**：推进对话与肢体互动的主力景别，兼顾表情与手部动作。
- **特写 / 大特写（CU / ECU）**：情绪爆发、关键线索（眼神骤缩、指尖轻敲、怀表停摆）的强强调镜头。

## 2. 常见影视运镜语言（单镜只选 1 种主运镜）
- **推轨（Dolly In）**：缓慢靠近主体，制造压迫感、顿悟或情绪聚焦。
- **拉远（Dolly Out）**：由局部揭示宏大环境，常用于孤独感或反转揭晓。
- **跟拍（Tracking）**：镜头与角色同速平行或后退移动，强化临场代入感。
- **环绕（Orbit 90°/180°）**：围绕英雄或对峙双人旋转，瞬间拉满史诗/决战气场。
- **低角度仰拍 / 俯拍**：仰拍赋予威严与力量，俯拍表现弱小、宿命或监控视角。

## 3. 四大导演级无缝转场
1. **遮挡转场（Wipe）**：前景人物、柱子或飞鸟擦过镜头全黑瞬间，切入下一场景。
2. **甩镜转场（Whip Pan）**：镜尾高速向右横甩带动态模糊，下一镜从左侧高速甩入定格。
3. **匹配剪辑（Match Cut）**：上一镜圆形怀表特写旋转 → 下一镜无缝接满月或车轮。
4. **光影/粒子转场**：镜头推入刺眼白光、火焰或飘落花瓣，顺滑过渡至回忆或新时空。

## 4. 电影特效叠加原则
- 明确物理媒介：**丁达尔体积光、慢动作升格雨滴、刀锋残影、漂浮火星、镜头呼吸感浅景深**，每次只突出 1–2 个主导视觉元素。`,
  'ch-05-scriptwriting': `## 核心目标
技术决定下限，剧本决定爆款上限。学会用**强钩子开场 + 密集反差笑点 + 严密起承转合**写出适合 AI 漫剧视听化的高留存剧本。

## 1. 剧情创意：黄金 3 秒强钩子公式
- **反常识开局**：先抛出最荒诞或最危险的切片画面（例：「刚穿越成反派大魔头，系统却提示我明天要交房租」）。
- **错位反差人设**：高冷外形 × 抠门灵魂、绝世高手 × 社恐怕生，人设自带喜剧冲突，不用硬挠痒。

## 2. 让台词流畅搞笑的 4 个心法
1. **短句口语化（去翻译腔/去作文味）**：把「我对此感到非常震惊且无法接受」改成「不是，这合理吗？！」
2. **预期违背（铺垫 → 顺理成章 → 突然拐弯）**：前两句一本正经铺垫悲壮气氛，第三句落回柴米油盐或精准吐槽。
3. **三拍喜剧法（Rule of Three）**：前两次正常递进建立规律，第三次打破规律抖包袱。
4. **画面替台词说话**：能用角色瞪眼、偷藏零食、悄悄后退半步演出来的，绝不让旁白念出来。

## 3. 情节完善与单集 60–90 秒节奏表
- **0–5 秒（钩子）**：抛出核心矛盾或爆笑反差，立刻留住观众。
- **5–25 秒（升级）**：主角尝试解决，结果弄巧成拙，局势进一步失控。
- **25–50 秒（反转/高潮）**：出人意料的奇招破局或身份曝光，情绪拉满。
- **50–65 秒（尾钩/回调）**：呼应开头笑点，并在最后一秒抛出下一集新悬念。`,
  'ch-06-depth-motion-ref': `## 核心目标
纯靠提示词很难写出精准的武术连招、街舞卡点或复杂表演走位。通过 **「原视频抓取 → 深度捕捉转白模/深度参考 → 连线驱动自家角色」**，可以零穿模复刻真人级流畅动作！

## 1. 第一步：使用平台内置下载器（DKT / yt-dlp）获取动作参考原片
- 在素材库「导入/下载视频」入口粘贴抖音或线上动作参考链接，平台内置 **DKT / \`yt-dlp\`** 自动解析并拉取高清无水印原视频入库。
- **选片 3 大黄金标准**：
  1. **时长 2–30 秒**（最佳 4–12 秒，对应单镜完整连招或一段舞步）；
  2. **主体占比清晰、无频繁快切**（一镜到底或机位稳定最佳）；
  3. **无大片遮挡物**，避免背景路人抢占主体深度层次。

## 2. 第二步：在素材库运行「深度捕捉（Depth Anything V2）」
- 选中已入库的原视频，点击 **「深度捕捉」** 一键生成对应的**深度/白模参考视频**。
- 深度参考视频剥离了原片的人物长相、服装与杂乱背景，只保留**纯净的三维空间透视、肢体运动轨迹与镜头运动节奏**，既避免原片外观串扰，又能精准迁移动作。

## 3. 第三步：连线驱动目标角色出片
- 将生成的**深度动作参考视频**连线到分镜出片镜的**视频槽位**；
- 同时在**图片槽位**连线目标角色的四视图 + 场景设定图；
- 在**提示词槽位**清晰声明：「严格参考视频中的人物肢体动作轨迹与运镜节奏，将主体替换为图 1 角色，置于图 2 场景中」。`,
  'ch-07-scene-3d-director': `## 核心目标
用 **3D 导演台思维**彻底根治多机位戏的三大顽疾：**正反打越轴、房间家具移位、人物身高比例失调**。

## 1. 自建与导入 3D 场景与道具素材
- 进入平台 **「场景三维」**，从内置 CC0 道具库/本地 GLB 模型拖入墙体、桌椅、灯具、门窗与核心道具，快速搭出可反复复用的「数字片场」。
- 空间一旦搭好，全剧只要回到同一房间，就从同一个 3D 场景里切机位，再也不会出现「上个镜头门在左边、下个镜头门跑右边」的穿帮。

## 2. 规划人物站位与调度动线
- 在 3D 场景中放置角色占位人偶，确定角色 A、角色 B 的**距离、朝向、身高差与视线交汇轴线**。
- 严格遵守影视 **180° 轴线规则**：所有正反打机位保持在对话轴线同侧，确保剪辑时两人始终面对面交流而非同向看空气。

## 3. 导演台布光与多机位拍摄参考图
- 在场景三维内自由调整**焦段（广角 24mm / 标准 50mm / 长焦 85mm）、机位高度（平视/仰拍/过肩 OTS）与景深构图**。
- 一键截取/导出每个镜头的 **3D 机位布局参考图**，连线到分镜出片镜的图片槽位（与角色四视图、材质风格图并列），在提示词里指示模型「严格遵循图 1 的空间透视、机位构图与人物站位关系，渲染为电影级写实/二次元画面」。`,
}

/** 兜底旧版结构特征正则（仅在 created_at === updated_at 未人工编辑时辅助识别早期旧版默认正文） */
const LEGACY_DEFAULT_CHAPTER_MARKERS = {
  'ch-01-visual-consistency': /^##\s+核心目标[\s\S]*^##\s+1\.\s+角色一致性/m,
  'ch-02-dialogue-audio': /^##\s+核心目标[\s\S]*^##\s+1\.\s+镜头时长与台词字数/m,
  'ch-03-video-pipeline': /^##\s+核心目标[\s\S]*^##\s+1\.\s+四大核心工作流/m,
  'ch-04-director-camera': /^##\s+核心目标[\s\S]*^##\s+1\.\s+景别阶梯/m,
  'ch-05-scriptwriting': /^##\s+核心目标[\s\S]*^##\s+1\.\s+剧情创意/m,
  'ch-06-depth-motion-ref': /^##\s+核心目标[\s\S]*^##\s+1\.\s+第一步：使用平台内置下载器/m,
  'ch-07-scene-3d-director': /^##\s+核心目标[\s\S]*^##\s+1\.\s+自建与导入\s*3D/m,
}

/** v2–v5 历史默认 7 大章节正文（已含 ## <n>.1 但尚未使用单源富媒体 Markdown，用于存量幂等升级识别） */
export const LEGACY_V2_TO_V5_CHAPTER_CONTENT_MD = {
  "ch-01-visual-consistency": `> **核心目标**：在正式进入分镜出片前，先用**标准设定图 + 固定音色样本**把全剧最容易漂移的 4 个维度彻底锁死——角色、场景、道具、音色，为后续连续剧集打下工业化资产地基。

## 1.1 角色一致性（四视图与锚点）
- **先产标准角色四视图**：为每位核心角色先生成一张白底或浅灰无缝背景的**角色四视图（正面、左侧面、右侧面、背面）**，采用柔和棚拍平光、全身比例一致、无强透视变形。
- **建立固定外貌与服装锚点词**：将角色最具辨识度的 4–6 个特征固化为标准词组（如「银灰齐肩短发、琥珀色眼眸、左耳银色耳扣、深青修身立领风衣配暗金盘扣」），全剧每个分镜复用同一组锚点词，切忌临时改写称呼或更换服装关键词。
- **画布连线锁脸锁装**：在分镜画布将角色节点直接连线到对应出片镜的**图片槽位**（平台对参考图不截断张数），让视频模型跨镜持续读取同一角色母本。
- **避坑提醒**：不要直接拿强逆光、大俯仰角或情绪极度扭曲的剧照当角色母本，否则容易导致侧脸和背面细节漂移。

## 1.2 场景一致性（场景图 / 全局图 / 全景图）
- **先定无人物全局图 / 360° 全景图**：在拍室内或固定外景前，先生成 1 张高信息量的**无人物场景全局图或广角全景设定图**，一次性锁死门窗方位、核心家具摆位、建筑结构、主光源方向与冷暖色温基调。
- **同景多角度拍摄法**：拍摄中景、特写或反打镜头时，同时将「场景全局图 + 角色四视图」连线至图片槽位，并在提示词中明确当前机位朝向（例如「镜头面向左侧百叶窗，窗外雨夜冷蓝霓虹光洒在角色右肩，右侧书架处于背景虚化区」）。
- **日夜与天气变体复用**：同一场景需要拍白天/雨夜/黄昏版本时，以原全局图为参考底图做局部光影重绘，保持房间拓扑与陈设不动，只改天光与氛围灯。

## 1.3 道具一致性（道具三视图）
- **关键道具单独建三视图**：对全剧反复出镜或推动剧情的核心道具（佩剑、信物、怀表、手机、载具等），单独生成**道具三视图（正面、侧面、45° 立体细节）**，纯白棚拍无阴影布光，明确材质纹理（金属拉丝、做旧包浆、雕刻纹路）。
- **提示词补足物理尺寸参照**：生成道具分镜时，务必在提示词中附带人体或环境尺寸参照（如「掌心大小」「齐膝高度」「单手可握」），避免道具在特写与全景之间忽大忽小。
- **交互手势清晰化**：连线「角色四视图 + 道具三视图 + 场景图」时，明确谁的哪只手以什么方式接触道具（如「右手拇指按开表盖」），显著降低穿模与多指概率。

## 1.4 角色音色一致性
- **沉淀 2–30 秒高质量干声母本**：为每位主要角色准备一段 **2–30 秒、单人、无 BGM、无明显混响、情绪贴近角色主性格** 的参考音频文件。
- **角色资产绑定与槽位复用**：在角色设定中绑定该音色样本，出片时在分镜**音频槽位**显式选择或由台词说话人自动带入，确保从第 1 集到第 20 集同一角色声线稳定不跳戏。
- **声线区分度设计**：主要对手戏角色在选音色时刻意拉开音高、共鸣与语速差（例如「中低音冷静女声」搭配「清亮跳脱少年音」），让观众闭眼也能瞬间分辨谁在说话。`,
  "ch-02-dialogue-audio": `> **核心目标**：让观众「听得清、对得上嘴型、分得清谁在说话」，彻底解决跨镜变声、台词腔调割裂、字幕错拍与尾音被腰斩的问题。

## 2.1 台词风格与角色对齐
- **建立角色语言画像**：动笔前给每个角色定 3 个语言标签——**句长习惯、标志性口癖、情绪表达方式**（如冷静侦探善用短促陈述与反问，急躁助手偏爱连珠炮式吐槽与夸张比喻）。
- **口语化去书面腔**：把说明书式台词改写成真人脱口而出的话，删掉多余书面连接词（如把「我认为此事非常可疑」改为「这事儿不对劲」）。
- **规避生僻字与多音字陷阱**：关键推理或人名尽量避免容易误读的生僻同音字；必要时用常见同音口语词替代，降低模型念错字概率。
- **副语言指令显性化**：在分镜提示词中同时写明**说话人、语气、情绪与语速变化**（如「语速放缓、压低声线带一丝嘲讽」），让表演与声调统一。

## 2.2 角色音色批量配音一致性
- **一角一音色母本**：为每个角色绑定固定 1 条 **2–30 秒干净无噪音干声**（无 BGM、无混响、人声饱满），批量出片时始终复用同一音色母本，不要按集随意更换样本。
- **单镜单主说话人铁律**：Seedance 2.5 默认开启原生音轨且单次请求仅接收一条 \`audio_url\`。凡是双人或多人交替对话，务必拆成**正反打或过肩独立镜头**，每镜只让对应说话人开口并绑定其专属音色，彻底杜绝男女声互串。
- **环境音克制原则**：提示词中写清「人声清晰突出，环境雨声/街声微弱克制」，切忌同时要求「震撼宏大交响乐」，避免 BGM 掩盖台词导致后期无法配平音量。

## 2.3 字幕时间轴与口型同步
- **镜头时长与字数黄金配比**：正常中文语速约 **4–5 字/秒**（激昂吐槽约 6 字/秒，低沉独白约 3 字/秒），原生音轨镜头下限 **4 秒**、常规 **4–12 秒**：
  - **5 秒镜头**：建议 **12–20 字**（前后各留约 0.5 秒起幅与情绪收尾）；
  - **8 秒镜头**：建议 **24–35 字**；
  - **超过 40 字长台词**：必须拆为 2 镜并插入反打反应镜，绝不硬塞单镜。
- **用标点精确控停顿与口型**：在提示词中用双引号写死逐字台词（\`清晰说出中文台词：“……”\`），善用逗号/顿号制造自然换气，用破折号或省略号表达迟疑，帮助口型与呼吸节奏自然对齐。
- **字幕校对规范**：导出前核对每镜字幕起止毫秒与人声落点，单屏字幕尽量不超过 **16 字**，长句按语义气口分行，确保手机竖屏与横屏观感都清爽易读。`,
  "ch-03-video-pipeline": `> **核心目标**：不同镜头用对生成链路，既省积分又稳画质——**定美术用文生图、探氛围用文生视频、保构图用图生视频、保角色/动作/音色用多模态参考**。

## 3.1 文生图（定调首帧）
- **为什么先跑文生图**：图片抽卡成本远低于视频。先用文生图快速验证**画风、构图比例、光影色温与角色关键姿势**，选出最满意的定稿静帧后再进入动态生成，能成倍降低废片率。
- **定调首帧四要素**：写清**美术风格 + 主体姿态与表情 + 场景纵深与主辅光 + 镜头景别与焦段**，避免混搭互相冲突的画风词（如同时写「水墨平涂」和「虚幻5写实 3D」）。
- **服务后续动态的构图预留**：若首帧准备用于图生视频，记得给人物动作方向留出**运动空间（视线前方或迈步方向留白）**，不要把人物紧紧贴在画框边缘。

## 3.2 文生视频
- **最佳适用场景**：无固定主角外观约束的**环境空镜、天气变化、城市车流延时、氛围过场、抽象转场与创意前期摸底**。
- **提示词四要素万能公式**：
  > **【主体与状态】+【具体可视动作与过程】+【环境光影与氛围】+【镜头语言与画质】**
- **动词必须可视觉化**：用「猛然转身拔剑，风衣下摆扬起」替代「感到非常愤怒」；明确动作起止状态（从何姿势起 → 做什么动作 → 停在哪里），单镜聚焦 **1–2 个连续事件**，常规选 **4–8 秒**，避免 4 秒塞入多个跨场景动作导致画面融化。

## 3.3 图生视频（首尾帧锁定）
- **核心价值**：以已定稿的首帧（或首帧 + 尾帧）锁死开场与收尾构图，精准控制转场落点、情绪定格或固定机位下的细腻微动（眨眼、发丝飘动、热气升腾、镜头缓推）。
- **关键参数红线**：带首帧或尾帧时，**输出比例必须选择 \`adaptive\`（自适应跟随首帧画幅）**，强传显式比例会被上游拒绝；同时**首尾帧与参考图模式互斥**，启用参考图连线时不要同时提交首帧。
- **I2V 写词技巧**：画面外观与场景已经在首帧里定死，提示词应把 80% 篇幅用来写**「谁在动、怎么动、镜头往哪走、光影怎么变化」**，切忌重写与首帧矛盾的服饰或背景描述。

## 3.4 多模态参考（图 / 音 / 视频协同）
- **连续漫剧的主力出片模式**：利用画布出片镜的**四槽位**协同驱动——
  1. **图片槽位**：连线角色四视图、场景全局图、道具三视图（固定外观与空间）；
  2. **视频槽位**：连线 **2–30 秒**动作或运镜参考视频（系统自动注入 \`omni_reference_task_type: "reference"\`，防止被上游误判为视频编辑）；
  3. **音频槽位**：连线 **2–30 秒**角色音色干声（Seedance 2.5 默认开启原生音轨，且**原生音频与视频参考可以同请求并存**）；
  4. **提示词槽位（唯一必填）**：用清晰句式给每个参考源分工——「外观与场景严格遵循图 1/图 2，动作节奏与运镜参考视频，清晰说出中文台词……」。
- **出片前自检清单**：核对所有连线媒体有效、参考视频时长在 2–30 秒、参考音频时长在 2–30 秒、单镜时长 4–12 秒与动作/台词体量匹配，再一键提交生成。`,
  "ch-04-director-camera": `> **核心目标**：把「能动起来的静帧」升级为「有导演思维的影视段落」，用景别阶梯、运镜语法、无缝转场和克制特效讲好每一个情绪节拍。

## 4.1 景别体系
- **大远景 / 全景（EWS / WS）**：用于开场建立世界观、交代地理空间、时间天气与人物处境；全景可完整展示角色站位关系与大幅度武打走位。
- **中景 / 中近景（MS / MCU）**：双人对话、情绪交流与手部道具互动的主力景别，兼顾面部神态与上半身肢体语言。
- **特写 / 大特写（CU / ECU）**：留给情绪爆点与关键叙事线索（瞳孔骤缩、嘴角微颤、指尖轻敲、怀表停摆），切忌滥用导致观众丢失空间感。
- **景别剪辑组接法则**：相邻两镜尽量形成明确景别落差（如「全景建立 → 中近景对话 → 眼部特写」），避免两个近似中景硬切造成「跳轴/跳帧」不适感。

## 4.2 镜头运动（推拉摇移跟）
- **推（Dolly In）**：机位缓慢向前逼近主体，持续收紧注意力，制造压迫感、顿悟时刻或高能台词前戏。
- **拉（Dolly Out）**：由局部细节缓缓后撤露出宏大环境，常用于表现孤独无助、危机浮现或喜剧反转揭晓。
- **摇（Pan / Tilt）**：机位原地水平横摇或垂直上下摇镜，用于顺着角色视线揭示画外目标、扫视宏伟建筑或切换同一空间内的两个人物。
- **移（Truck / Crab）**：摄影机沿轨道横向平行移动，借助前景遮挡物形成强视差纵深感，极具电影大片呼吸感。
- **跟（Tracking）+ 环绕（Orbit）**：跟拍与主角同速穿行增强临场代入感；90°/180° 环绕运镜配合低角度仰拍，适合拔剑、变身与终极对峙。
- **单镜主运镜铁律**：每条镜头**只保留 1 种主运镜方向与速度**，切忌同时堆叠「推近+拉远+360° 狂转+俯冲」导致摄影机抽搐晕眩。

## 4.3 经典导演转场技法
1. **遮挡转场（Wipe）**：利用前景人物、疾驰列车、立柱、飞鸟或挥剑剑身高速擦过镜头形成瞬间全黑/虚焦，顺滑切入下一时空。
2. **甩镜转场（Whip Pan）**：镜 A 尾段向右侧高速横甩带出强烈水平动态模糊，镜 B 开头从左侧高速甩入并稳稳急停定格，极适合快节奏喜剧与都市切场。
3. **匹配剪辑（Match Cut）**：利用几何形状或运动方向延续做诗意衔接——例如上一镜圆形古铜怀表特写旋转，下一镜无缝接高空满月或飞驰车轮。
4. **光影 / 粒子转场**：镜头推入刺眼逆光白场、燃起火焰或飘散花瓣雨，自然过渡至回忆片段、梦境或新章节。

## 4.4 动作与特效融合
- **先立动作骨架，再加特效点缀**：先用清晰的预备—发力—缓冲三段式动词写准人物动作（如「屈膝蓄力 → 踏碎积水腾空 → 挥剑斩落」），再叠加速度线、刀光与环境粒子反馈。
- **明确物理媒介与层级**：优先选用具象电影视觉元素——**丁达尔体积光、慢动作升格水滴、冷冽剑锋残影、漂浮火星、衣袂风动与浅景深虚化**，单镜只突出 **1–2 个主导特效**，防止全屏光污染淹没主角表情。
- **时长与卡点预留**：高燃动作 + 升格特效镜头建议给足 **6–8 秒**，剪辑时将拔剑出鞘、击中或遮挡瞬间精准落在背景音乐重拍与音效点上。`,
  "ch-05-scriptwriting": `> **核心目标**：技术决定制作下限，剧本决定爆款上限。掌握**黄金 3 秒强钩子 + 反差喜剧台词 + 紧凑单集节拍**，写出天然适配 AI 漫剧视听化的高完播好剧本。

## 5.1 创意结构与强钩子
- **黄金 3 秒强钩子公式**：短视频与漫剧观众只有 2–3 秒耐心，绝对不要从「很久很久以前」讲背景，直接把人物扔进正在发生的**荒诞切片、极端反差或生死危机现场**（例：「满级仙尊周身金光结印，拉远一看竟在奶茶店用意念同时摇十二杯芋泥波波」）。
- **自带冲突的反差人设**：用「身份/外貌 × 行为/性格」的错位制造天然张力——高冷外形 × 抠门灵魂、绝世高手 × 职场菜鸟、硬核侦探 × 重度路痴，不用硬挠痒也能笑点频出。
- **一句话故事核检验**：动笔前用一句 30 字以内的话说清「**谁 + 迫切目标 + 荒诞阻碍 + 立刻要付出的代价**」，核不稳不进分镜。

## 5.2 流畅搞笑台词写法
1. **短句口语化（去 AI 味 / 去翻译腔）**：删掉说教与书面解释词，把「我对此结果深感震惊并无法理解」改成「不是，这合理吗？！」，每句尽量压在 **18 字以内**，方便 5 秒镜头配音。
2. **预期违背（正经铺垫 → 突然拐弯）**：前两拍一本正经渲染史诗、悲壮或深情氛围，第三拍瞬间落回柴米油盐、扣工资或精准吐槽，反差越大越好笑。
3. **三拍喜剧法（Rule of Three）**：第一拍立规矩、第二拍强化预期、第三拍彻底打破规律抖包袱，是最稳的喜剧节奏公式。
4. **画面替台词说话**：能用角色瞪大眼睛、悄悄后退半步、偷藏零食演出来的戏，绝不写成旁白念出来；写完后务必出声通读一遍，拗口句子立刻重写。

## 5.3 情节完善与分集节拍
- **60–90 秒爆款单集四段式节奏表**：
  - **0–5 秒（视觉钩子）**：抛出核心矛盾或爆笑反差画面，第一时间锁住完播；
  - **5–25 秒（误会 / 冲突升级）**：主角尝试化解危机，结果弄巧成拙或被新角色打断，局势雪上加霜；
  - **25–50 秒（反转 / 高潮爆发）**：亮出底牌、奇招破局或身份意外曝光，把爽感或笑点推到峰值；
  - **50–65 秒（尾钩 / 回调卡点）**：回调开头埋下的伏笔或笑点，并在最后 2 秒抛出下一集新悬念。
- **落地为可拍摄分镜表**：按「**镜号 ｜ 时长（4–8s）｜ 景别与画面动作 ｜ 逐字台词 ｜ 音效/笑点备注**」拆解全集，在平台创意会话打磨完成后，一键提交落入分镜画布即可直接进入出片阶段。`,
  "ch-06-depth-motion-ref": `> **核心目标**：纯靠文字很难精确控制武术连招、街舞卡点或复杂表演走位。通过**「原视频采集 → 深度捕捉抽离纯动作骨架 → 多模态反哺驱动原创角色」**，实现零穿模复刻真人级流畅动态。

## 6.1 线上 / 抖音参考视频采集（DKT / yt-dlp）
- **平台一键采集入库**：在素材库「导入/下载视频」入口粘贴抖音或主流线上视频链接，平台内置 **DKT / \`yt-dlp\`** 自动解析并拉取高清无水印原视频存入项目素材库。
- **参考原片 3 大选片红线**：
  1. **时长严格 2–30 秒**（最佳 **4–12 秒**，对应单镜完整连招或一段舞步；短于 2 秒或超 30 秒会触发本地与上游时长拦截）；
  2. **一镜到底、无频繁快切**（混剪 MV 频繁跳切会导致深度场剧烈闪烁崩坏）；
  3. **单主体轮廓清晰、无前景路人大幅遮挡**，机位稳定且肢体动作舒展。
- **网络异常兜底方案**：抓取抖音 CDN 若偶遇网络层 SNI 阻断，可切换网络（如热点）或直接将本地录制/下载的动作原片上传至素材库，无缝衔接后续深度捕捉流程。

## 6.2 深度捕捉（Depth Anything V2 保留动作）
- **一键提取深度 / 白模动作视频**：在素材库选中已入库的原视频，点击 **「深度捕捉」**，系统调用 **Depth Anything V2** 逐帧估算场景与人物深度，生成纯净的灰度/白模深度参考视频。
- **为什么要做深度剥离**：直接拿真人原视频做参考，极易把原片里的真人脸、现实服装和杂乱背景「串色」带进漫剧成片；经过深度捕捉后，**原片外观纹理被彻底剥离**，只保留精准的三维空间层次、肢体运动轨迹与真实摄影机呼吸感。
- **质检与裁切技巧**：若原片超过 12 秒，先截取动作最精彩的 5–8 秒核心片段再跑深度捕捉；预览生成的深度视频，确认主角剪影边界锐利、前后景深层次分明即可进入下一步。

## 6.3 深度动作视频反哺生成
- **画布四槽位协同连线**：
  - **视频槽位**：连线刚生成的**深度动作参考视频**（平台自动为 Seedance 2.5 声明 \`omni_reference_task_type: "reference"\`，确保走参考模式而非视频编辑模式）；
  - **图片槽位**：连线目标原创角色的**四视图** + 目标**场景全局图**；
  - **音频槽位（可选）**：如本镜带角色台词，同步连线该角色的音色干声样本。
- **反哺提示词必写分工声明**：明确告知模型「**严格复刻参考视频中的肢体动作轨迹、节奏与运镜，将主体完全替换为图 1 角色，置于图 2 场景中，去除灰白深度图质感，渲染为真实光影与布料物理动态**」。
- **动作适配要点**：若角色服装有长裙、披风或长发，在提示词中补充「衣摆与发丝随转身动作自然飘动」，让二次元/古风服饰的次级物理动态与深度骨架自然融为一体。`,
  "ch-07-scene-3d-director": `> **核心目标**：用 **3D 导演台工作流**彻底根治多机位剧情戏的三大顽疾——**正反打越轴、房间陈设瞬移、人物身高比例失调**，把「靠文字猜透视」升级为可控的「数字片场实拍」。

## 7.1 自建 3D 素材（Sculta / Blender）
- **快速获取专属 3D 资产**：除了使用平台「场景三维」内置 CC0 道具库，还可通过 **Sculta**（AI 快速生成白模与风格化 3D 道具）或 **Blender**（精准建模、整理场景尺寸比例与规范坐标原点）自建核心建筑、家具与专属道具，统一导出为标准 **GLB / GLTF** 格式导入平台。
- **轻量化建模规范**：导演台的核心职责是提供**精准透视、遮挡关系与空间比例**，不追求百万面影视级贴图；保持网格干净、单位比例统一（以 1.7m 人高为基准），单场景一次搭好即可作为全季复用的「数字片场模板」。

## 7.2 场景布局与人物站位
- **搭建固定空间拓扑**：在「场景三维」中摆好墙体、门窗、主光方向（如左侧百叶窗、顶部吊灯）与核心家具（红木桌、书架、证物柜），整场戏无论切多少个机位都从同一 3D 空间取景，彻底消灭「上镜门在左、下镜门跑右」的穿帮。
- **放置角色占位人偶**：在场景中摆入角色 A、角色 B 占位模型，精确锁定**双人距离、身高差、身体朝向与视线交汇轴线**，复杂走位可按关键拍设置多组站位方案。
- **严守影视 180° 轴线规则**：以对话双方的视线连线为轴，所有建立镜、过肩镜（OTS）与特写机位必须摆在**轴线同一侧**，保证剪辑后两人始终面对面交锋而非朝同一方向看空气。

## 7.3 导演台机位取景与参考生图 / 生视频
- **多焦段导演台一键取景**：在场景三维中自由设置机位高度（平视/仰拍/过肩）与镜头焦段——**24mm 广角拍全景建立空间、50mm 标准镜头拍自然中景、85mm 长焦拍浅景深过肩特写**，一次导出「全景 + A 过肩 + B 过肩 + 特写」全套 3D 机位参考图。
- **参考生图（定稿高精关键帧）**：将 3D 机位参考图与角色四视图、场景材质参考图一起接入生图，提示词明确**空间映射关系**（如「图 1 中桌前左侧占位人为图 2 女侦探，右侧坐姿占位人为图 3 男助手」）并要求**完全去除白模/低模塑料感，替换为电影级真实布料与光影材质**。
- **参考生视频（多机位连贯出片）**：既可将上一步定稿的高精关键帧走图生视频（\`ratio: adaptive\`）稳帧出片，也可直接在分镜画布将「3D 机位图 + 角色四视图 + 角色音色」接入多模态槽位，让整场多机位谈判、审讯或动作戏保持 100% 空间自洽。`,
}

/** v4–v5 历史默认 7 大章节独立 JSON 字段指纹（用于检测未人工修改的存量默认章节并迁移为单源 Markdown） */
export const LEGACY_V5_DEFAULT_SNAPSHOTS = {
  "ch-01-visual-consistency": {
    "prompt_text": "二次元新国风电影质感，角色四视图设定图（正面、左侧面、右侧面、背面），同一名22岁女侦探，银灰齐肩短发，琥珀色眼眸，身穿深青色修身立领风衣配暗金盘扣与棕色皮质斜挎包，站姿自然，全身比例统一，柔和棚拍平光，纯浅灰无缝背景，线条清晰锐利，色彩锚点高度一致，无文字水印，8K 高清设定稿",
    "prompts": [
      {
        "title": "角色四视图标准设定词",
        "prompt": "二次元新国风电影质感，角色四视图设定图（正面、左侧面、右侧面、背面），同一名22岁女侦探，银灰齐肩短发，琥珀色眼眸，身穿深青色修身立领风衣配暗金盘扣与棕色皮质斜挎包，站姿自然，全身比例统一，柔和棚拍平光，纯浅灰无缝背景，线条清晰锐利，色彩锚点高度一致，无文字水印，8K 高清设定稿"
      },
      {
        "title": "场景全局图 / 全景图设定词",
        "prompt": "赛博新中式侦探事务所室内全局广角全景图，木质百叶窗位于画面左侧透入雨夜冷蓝霓虹光，中央红木办公桌摆放暖黄台灯与卷宗，右侧整面旧书架与玻璃证物柜，空间纵深清晰，家具布局固定，电影级美术概念图，无人物，超高细节"
      },
      {
        "title": "关键道具三视图设定词",
        "prompt": "关键道具三视图设定图（正面、侧面、45度立体细节），古铜色机械怀表，表盖雕刻云纹与微型蓝宝石指针，金属拉丝与做旧包浆质感，纯白棚拍背景，均匀无阴影布光，比例严格一致，产品工业设计渲染"
      }
    ],
    "showcase_media": [
      {
        "sectionKey": "1.1",
        "title": "1.1 角色一致性：素材库角色与三视图模型配置",
        "url": "/academy-media/ch1-assets-consistency.png"
      },
      {
        "sectionKey": "1.2",
        "title": "1.2 场景一致性：素材库空镜全局图与设定图管理",
        "url": "/academy-media/ch1-2-scene-assets.png"
      },
      {
        "sectionKey": "1.3",
        "title": "1.3 道具一致性：素材库纯净道具卡与三视图设定",
        "url": "/academy-media/ch1-3-prop-assets.png"
      },
      {
        "sectionKey": "1.4",
        "title": "1.4 角色音色一致性：固定干声母本示范（2–30 秒）",
        "url": "/academy-media/ch2-pos.mp3"
      },
      {
        "sectionKey": "1.4",
        "title": "1.4 角色音色一致性：项目音色库绑定与复用界面",
        "url": "/academy-media/ch2-voice-timeline.png"
      }
    ],
    "cases": [
      {
        "sectionKey": "1.1",
        "title": "1.1 实战案例：女侦探角色四视图定妆与跨镜锁脸锁装",
        "videoUrl": "/academy-media/ch1-assets-consistency.png",
        "prompt": "二次元新国风电影质感，角色四视图设定图（正面、左侧面、右侧面、背面），22岁女侦探，银灰齐肩短发、琥珀色眼眸、左耳银色耳扣、深青修身立领风衣配暗金盘扣，柔和棚拍平光，浅灰无缝背景，全身比例统一"
      },
      {
        "sectionKey": "1.2",
        "title": "1.2 实战案例：雨夜侦探事务所无人物全局图与同景反打",
        "videoUrl": "/academy-media/ch1-2-scene-assets.png",
        "prompt": "参考图1侦探事务所无人物全局图与图2女侦探四视图，中景镜头面向左侧百叶窗，雨夜冷蓝霓虹光洒在角色右肩，中央红木桌暖黄台灯照亮卷宗，右侧书架处于浅景深虚化区，房间拓扑与陈设严格保持一致"
      },
      {
        "sectionKey": "1.3",
        "title": "1.3 实战案例：古铜机械怀表三视图建卡与特写开表防变形",
        "videoUrl": "/academy-media/ch1-3-prop-assets.png",
        "prompt": "参考图1古铜怀表三视图、图2女侦探四视图与图3事务所全局图，近景特写，女侦探右手握住掌心大小的古铜机械怀表，右手拇指按开表盖露出蓝宝石指针，金属拉丝与云纹雕刻细节清晰，冷暖双色光影自洽"
      },
      {
        "sectionKey": "1.4",
        "title": "1.4 实战案例：角色干声母本绑定与跨集声线一致性校验",
        "videoUrl": "/academy-media/ch2-pos.mp3",
        "prompt": "参考图1女侦探四视图并绑定角色固定音色槽位，中近景，她合上古铜怀表平静开口：“表针停在十一点零七分，凶手还在楼里。” 中低音冷静女声，语速沉稳，微弱雨声环境音，跨镜声线高度统一"
      }
    ],
    "positive_examples": [
      {
        "title": "正例：四视图 + 场景全局图 + 绑定音色联合约束",
        "mediaUrl": "/academy-media/ch1-assets-consistency.png",
        "prompt": "参考角色四视图与侦探事务所全局图，中景，女侦探站在红木桌前翻阅卷宗，左侧百叶窗透入冷蓝霓虹光，表情冷静专注"
      }
    ],
    "negative_examples": [
      {
        "title": "反例：每镜重新纯文字描述，导致脸崩换装与场景瞬移",
        "mediaUrl": "/academy-media/ch1-assets-consistency.png",
        "prompt": "一个酷酷的短发女生在昏暗房间里看文件，赛博朋克风格"
      }
    ]
  },
  "ch-02-dialogue-audio": {
    "prompt_text": "中近景，银灰短发女侦探微抬下巴直视前方，嘴角带一丝冷静笑意，自然口型清晰说出中文台词：“证据从来不会撒谎，撒谎的，只有不敢看表的人。” 语气沉稳克制，语速适中，停顿分明，室内微弱雨声环境音，人声清晰突出，电影同期声质感",
    "prompts": [
      {
        "title": "单人台词 + 原生音频精准提示词",
        "prompt": "中近景，银灰短发女侦探微抬下巴直视前方，嘴角带一丝冷静笑意，自然口型清晰说出中文台词：“证据从来不会撒谎，撒谎的，只有不敢看表的人。” 语气沉稳克制，语速适中，停顿分明，室内微弱雨声环境音，人声清晰突出，电影同期声质感"
      },
      {
        "title": "情绪爆发/反差台词提示词",
        "prompt": "近景微仰拍，青年男助手瞪大眼睛手忙脚乱抱住一摞卷宗，语速加快带委屈吐槽口吻清晰说出中文台词：“老大，这已经是今晚第三起失踪案了，我加班费能翻倍吗？” 口型同步自然，情绪鲜活，环境音克制，人声饱满"
      }
    ],
    "showcase_media": [
      {
        "sectionKey": "2.1",
        "title": "2.1 台词风格与角色对齐：创意工作室口语化对白打磨",
        "url": "/academy-media/ch5-1-creative-studio.png"
      },
      {
        "sectionKey": "2.1",
        "title": "2.1 台词风格示范：冷静短句与副语言停顿效果",
        "url": "/academy-media/ch2-pos.mp3"
      },
      {
        "sectionKey": "2.2",
        "title": "2.2 音色批量一致性：项目音色库固定样本管理界面",
        "url": "/academy-media/ch2-voice-timeline.png"
      },
      {
        "sectionKey": "2.2",
        "title": "2.2 正例示范：同一角色稳定音色连续台词",
        "url": "/academy-media/ch2-pos.mp3"
      },
      {
        "sectionKey": "2.2",
        "title": "2.2 反例对比：未绑音色导致的声线拼接漂移",
        "url": "/academy-media/ch2-neg.mp3"
      },
      {
        "sectionKey": "2.3",
        "title": "2.3 字幕时间轴与口型同步：音频波形与节拍分析面板",
        "url": "/academy-media/ch2-3-audio-analysis.png"
      }
    ],
    "cases": [
      {
        "sectionKey": "2.1",
        "title": "2.1 实战案例：推理台词去书面腔与副语言指令改写",
        "videoUrl": "/academy-media/ch2-pos.mp3",
        "prompt": "中近景，银灰短发女侦探微抬眼皮斜视桌面档案，压低声线带一丝冷峻嘲讽清晰说出中文台词：“这事儿不对劲——门锁明明是从里面反锁的。” 语速放缓，破折号处自然微顿，室内微弱雨声，人声清晰饱满"
      },
      {
        "sectionKey": "2.2",
        "title": "2.2 实战案例：侦探与助手雨夜交锋正反打双镜分轨绑音",
        "videoUrl": "/academy-media/ch2-voice-timeline.png",
        "prompt": "镜1（5秒，绑定女侦探音色）：中近景，女侦探推开档案夹平静说道：“线索指向码头三号仓。”；镜2（5秒，绑定男助手音色）：反打近景，男助手挠头苦笑回道：“我就知道今晚又睡不成了。” 环境雨声克制不抢人声"
      },
      {
        "sectionKey": "2.3",
        "title": "2.3 实战案例：5 秒 18 字黄金配比与音频波形字幕对齐",
        "videoUrl": "/academy-media/ch2-3-audio-analysis.png",
        "prompt": "中近景，女侦探微微颔首，自然口型清晰说出中文台词：“别急着否认，你的袖口，还沾着港口的盐霜。” 标点停顿分明，5 秒完整收尾不截断尾音，同期人声干净突出"
      }
    ],
    "positive_examples": [
      {
        "title": "正例：单镜单说话人 + 角色音色槽位 + 18 字配 5 秒镜",
        "mediaUrl": "/academy-media/ch2-pos.mp3",
        "prompt": "中近景，女侦探清晰说出：“别急着否认，你的袖口还沾着港口的盐霜。” 冷静低沉语气，自然停顿"
      }
    ],
    "negative_examples": [
      {
        "title": "反例：单镜塞入两人 60 字对白且未绑音色",
        "mediaUrl": "/academy-media/ch2-neg.mp3",
        "prompt": "两人在房间里吵架，女生说了一大堆推理然后男生反驳说不是自己干的，背景音乐很燃很震撼"
      }
    ]
  },
  "ch-03-video-pipeline": {
    "prompt_text": "参考图1角色与图2雨夜街头场景，中景跟拍，银灰短发女侦探撑着透明雨伞快步穿过霓虹闪烁的积水石板路，突然停下脚步微侧过头看向画外右侧，发丝与风衣下摆被夜风吹起，地面水洼倒映青红霓虹光斑，细密雨丝飘落，镜头平稳跟随随后缓慢推近至半身，24fps 电影级光影质感",
    "prompts": [
      {
        "title": "图生视频（I2V）稳帧驱动提示词",
        "prompt": "保持首帧构图与人物外观不变，镜头极缓慢向前推进，人物轻眨双眼后微微勾起嘴角，手中咖啡杯升起袅袅热气，窗外车流光斑缓慢流动，自然微风拂动发梢，画面稳定无抖动，电影级写实动态"
      },
      {
        "title": "多模态参考（图+视频+音+文）全链路提示词",
        "prompt": "参考图1角色四视图、图2古旧地铁站场景图，复刻参考视频的转身回眸节奏与运镜速度，中景镜头随女侦探脚步平推后突然定格，她停步转身望向镜头低声说道：“你跟了我三站路了。” 顶灯冷白光微闪，空气浮尘可见，角色五官与风衣细节严格保持一致"
      }
    ],
    "showcase_media": [
      {
        "sectionKey": "3.1",
        "title": "3.1 文生图定调首帧：分集工作台缺首帧定位与定妆入口",
        "url": "/academy-media/ch3-1-storyboard-hub.png"
      },
      {
        "sectionKey": "3.2",
        "title": "3.2 文生视频示范：四要素公式驱动单镜连贯动态",
        "url": "/academy-media/ch6-origin.mp4"
      },
      {
        "sectionKey": "3.3",
        "title": "3.3 图生视频（I2V）：画布出片镜首尾帧与微动参数控制",
        "url": "/academy-media/ch3-video-gen.png"
      },
      {
        "sectionKey": "3.4",
        "title": "3.4 多模态参考：画布四槽位（图/视频/音/提示词）协同面板",
        "url": "/academy-media/ch3-video-gen.png"
      },
      {
        "sectionKey": "3.4",
        "title": "3.4 多模态参考成品动态示范（雨夜廊道跟拍）",
        "url": "/academy-media/ch6-origin.mp4"
      }
    ],
    "cases": [
      {
        "sectionKey": "3.1",
        "title": "3.1 实战案例：文生图四要素定调雨夜首帧并预留迈步空间",
        "videoUrl": "/academy-media/ch3-1-storyboard-hub.png",
        "prompt": "新国风电影写实摄影，35mm 镜头中景构图，银灰短发女侦探立于雨夜积水巷口左侧三分线处，撑透明雨伞微侧身望向右侧留白方向，深青风衣泛湿润微光，远处暖黄霓虹招牌散景虚化，无冲突画风词，8K 关键帧"
      },
      {
        "sectionKey": "3.2",
        "title": "3.2 实战案例：文生视频四要素公式生成 6 秒雨夜空镜与走位",
        "videoUrl": "/academy-media/ch6-origin.mp4",
        "prompt": "空镜转中景平推，雨夜湿漉漉的青石板老街灯笼轻晃，积水洼倒映青红霓虹光斑，细密雨丝斜落并激起一圈圈涟漪，一辆复古电车缓缓驶过远处街口后渐隐于雨雾中，镜头平稳缓慢向前推进，24fps 电影质感"
      },
      {
        "sectionKey": "3.3",
        "title": "3.3 实战案例：定稿首帧 adaptive 比例图生视频（细腻微动）",
        "videoUrl": "/academy-media/ch3-video-gen.png",
        "prompt": "保持首帧构图与人物服装完全不变，镜头极缓慢向前推进，女侦探轻眨双眼后微微勾起嘴角，桌面热茶升起袅袅白雾，窗外雨夜车流光斑缓慢掠过，微风轻拂发梢，画面稳定无抖动"
      },
      {
        "sectionKey": "3.4",
        "title": "3.4 实战案例：四槽位多模态参考（图+视频+音+文）协同出片",
        "videoUrl": "/academy-media/ch6-origin.mp4",
        "prompt": "外观与场景严格遵循图1角色四视图与图2雨夜街头全局图，动作节奏与运镜速度参考视频，中景跟拍后缓慢推近，银灰短发女侦探停步侧眸低语：“游戏开始了。” 原生人声清晰突出，霓虹倒影随水波晃动"
      }
    ],
    "positive_examples": [
      {
        "title": "正例：四要素齐备 + 明确动作起止 + 参考素材分工清晰",
        "mediaUrl": "/academy-media/ch3-video-gen.png",
        "prompt": "参考图1女侦探与图2雨巷，中景跟拍，她收起雨伞甩落水珠后推开木门走进暖光小店，镜头平滑跟进，细节稳定"
      }
    ],
    "negative_examples": [
      {
        "title": "反例：5 秒塞入 5 个大场景切换与互相打架的形容词",
        "mediaUrl": "/academy-media/ch3-video-gen.png",
        "prompt": "女孩在雨夜先跑步然后飞上屋顶打架接着瞬移到海边看日出最后大笑，唯美赛博古风水墨3D写实混合，超快节奏"
      }
    ]
  },
  "ch-04-director-camera": {
    "prompt_text": "电影级动作分镜，低角度跟拍接 120 度环绕运镜，青年剑客踏碎积水飞身跃起，深色大氅猎猎翻飞，长剑出鞘瞬间划出冷冽青蓝弧光，慢动作升格展现四周飞溅的晶莹水珠与火星粒子，镜尾剑身高速擦过镜头前景形成自然遮挡转场，戏剧性逆光勾边，浅景深电影质感",
    "prompts": [
      {
        "title": "决战环绕运镜 + 升格特效提示词",
        "prompt": "电影级动作分镜，低角度跟拍接 120 度环绕运镜，青年剑客踏碎积水飞身跃起，深色大氅猎猎翻飞，长剑出鞘瞬间划出冷冽青蓝弧光，慢动作升格展现四周飞溅的晶莹水珠与火星粒子，镜尾剑身高速擦过镜头前景形成自然遮挡转场，戏剧性逆光勾边，浅景深电影质感"
      },
      {
        "title": "甩镜无缝转场双镜模板",
        "prompt": "中景固定起幅，角色猛然抬头望向右侧，随后摄影机极速向右高速横甩产生强烈水平动态模糊，画面顺势切入霓虹喧嚣的夜市街道并稳稳急停定格在摊位前的另一名角色身上，节奏干脆利落"
      }
    ],
    "showcase_media": [
      {
        "sectionKey": "4.1",
        "title": "4.1 景别体系：提示词透视样例画廊（全景/中景/特写模板）",
        "url": "/academy-media/ch4-camera-lens.png"
      },
      {
        "sectionKey": "4.2",
        "title": "4.2 镜头运动：提示词透视参考视频运镜拆解面板",
        "url": "/academy-media/ch4-2-video-breakdown.png"
      },
      {
        "sectionKey": "4.2",
        "title": "4.2 镜头运动动态示范：单主运镜纵深推轨视差",
        "url": "/academy-media/ch6-origin.mp4"
      },
      {
        "sectionKey": "4.3",
        "title": "4.3 经典导演转场：视频剪辑入出点裁切与卡点拼接面板",
        "url": "/academy-media/ch4-3-video-edit.png"
      },
      {
        "sectionKey": "4.4",
        "title": "4.4 动作与特效融合：预备-发力-缓冲骨架与克制视觉特效示范",
        "url": "/academy-media/ch6-origin.mp4"
      }
    ],
    "cases": [
      {
        "sectionKey": "4.1",
        "title": "4.1 实战案例：全景建立 → 中近景对峙 → 瞳孔大特写三段景别组接",
        "videoUrl": "/academy-media/ch4-camera-lens.png",
        "prompt": "镜1大远景俯拍雨夜青瓦屋脊确立双人对峙站位；镜2中近景展现青衣剑客按剑蓄势与衣袂风动；镜3眼部大特写捕捉听见异响瞬间瞳孔骤缩与雨水滑落睫毛，景别阶梯分明无跳帧"
      },
      {
        "sectionKey": "4.2",
        "title": "4.2 实战案例：参考片运镜拆解 + 低角度 90° 单主环绕运镜",
        "videoUrl": "/academy-media/ch6-origin.mp4",
        "prompt": "低角度仰拍，摄影机以主角为圆心匀速执行 90 度缓慢环绕运镜，青衣剑客稳立雨夜屋脊中心，前景飞檐形成强烈视差掠过，镜头路线唯一平滑无多余推拉晃动，电影宽银幕构图"
      },
      {
        "sectionKey": "4.3",
        "title": "4.3 实战案例：前景遮挡 Wipe 与甩镜 Whip Pan 双镜无缝转场",
        "videoUrl": "/academy-media/ch4-3-video-edit.png",
        "prompt": "中景固定起幅，角色猛然抬头望向右侧，随后摄影机极速向右高速横甩产生强烈水平动态模糊，镜尾顺势借前景立柱瞬间全黑遮挡切入霓虹夜市并稳稳急停定格，转场干脆利落"
      },
      {
        "sectionKey": "4.4",
        "title": "4.4 实战案例：雨夜拔剑 6 秒升格水滴、剑锋残影与重拍卡点",
        "videoUrl": "/academy-media/ch6-origin.mp4",
        "prompt": "低角度跟拍，青年剑客屈膝蓄力后踏碎积水腾空跃起，长剑出鞘瞬间划出冷冽青蓝弧光残影，慢动作升格展现悬浮水滴反射远处灯火，戏剧性逆光勾边突出角色坚毅神情，绝无全屏光污染"
      }
    ],
    "positive_examples": [
      {
        "title": "正例：明确景别 + 单一主运镜 + 前景遮挡自然转场",
        "mediaUrl": "/academy-media/ch4-camera-lens.png",
        "prompt": "中景缓慢推轨至眼部特写，角色听见异响瞳孔微缩，随后一列地铁呼啸擦过前景完成黑场遮挡转场，逆光轮廓清晰"
      }
    ],
    "negative_examples": [
      {
        "title": "反例：同时堆叠 4 种冲突运镜 + 光污染特效",
        "mediaUrl": "/academy-media/ch4-camera-lens.png",
        "prompt": "镜头一边推近一边拉远一边360度疯狂旋转同时俯冲航拍，满屏雷电火焰爆炸彩虹光效全开"
      }
    ]
  },
  "ch-05-scriptwriting": {
    "prompt_text": "你是一名拥有多部千万播放作品的 AI 漫剧金牌编剧。请围绕【高冷满级仙尊下山打工却被奶茶店店长当成实习生狂催摇奶茶】的设定，创作一集 60 秒喜剧漫剧剧本。要求：1）前 3 秒必须有强视觉反差钩子；2）台词高度口语化、短句有力、拒绝说教和 AI 翻译腔，至少埋入 3 个预期违背笑点；3）按【镜号｜时长(4-8s)｜景别与画面动作｜角色台词｜音效/笑点备注】输出，确保每镜台词 10-22 字可直接投入分镜出片；4）结尾留下一集强悬念卡点。",
    "prompts": [
      {
        "title": "爆款反差喜剧短剧剧本生成提示词",
        "prompt": "你是一名拥有多部千万播放作品的 AI 漫剧金牌编剧。请围绕【高冷满级仙尊下山打工却被奶茶店店长当成实习生狂催摇奶茶】的设定，创作一集 60 秒喜剧漫剧剧本。要求：1）前 3 秒必须有强视觉反差钩子；2）台词高度口语化、短句有力、拒绝说教和 AI 翻译腔，至少埋入 3 个预期违背笑点；3）按【镜号｜时长(4-8s)｜景别与画面动作｜角色台词｜音效/笑点备注】输出，确保每镜台词 10-22 字可直接投入分镜出片；4）结尾留下一集强悬念卡点。"
      },
      {
        "title": "台词「去 AI 味 + 喜剧润色」专用提示词",
        "prompt": "请扮演资深喜剧台词导演，把下面这段初稿台词改写得更口语、更像真人脱口而出且更有节奏感：1）删掉所有解释性废话和书面连接词；2）每个角色保持鲜明口癖；3）把平淡陈述句改为带情绪潜台词的反问或神吐槽；4）每句严格控制在 18 字以内，方便 5 秒镜头配音。初稿如下：【粘贴原台词】"
      }
    ],
    "showcase_media": [
      {
        "sectionKey": "5.1",
        "title": "5.1 创意结构与强钩子：创意工作室对话孵化黄金 3 秒开局",
        "url": "/academy-media/ch5-1-creative-studio.png"
      },
      {
        "sectionKey": "5.2",
        "title": "5.2 流畅搞笑台词：Bot 协作多智能体去 AI 味台词润色",
        "url": "/academy-media/ch5-script-bots.png"
      },
      {
        "sectionKey": "5.2",
        "title": "5.2 搞笑台词口语节奏示范（18 字内短句试听）",
        "url": "/academy-media/ch2-pos.mp3"
      },
      {
        "sectionKey": "5.3",
        "title": "5.3 情节完善与分集节拍：项目概览集数、镜数与总时长管控",
        "url": "/academy-media/ch5-3-project-overview.png"
      }
    ],
    "cases": [
      {
        "sectionKey": "5.1",
        "title": "5.1 实战案例：《仙尊的试用期》黄金 3 秒视觉反差钩子开局",
        "videoUrl": "/academy-media/ch5-1-creative-studio.png",
        "prompt": "【镜1·5s】特写起幅：白衣仙尊双目微闭周身金光万丈、双手结印悬空，史诗配乐骤起——镜头快速拉远，原来他正用意念同时摇十二杯芋泥波波，店长探头怒喊：“新来的，少放冰，别超灵力指标！”"
      },
      {
        "sectionKey": "5.2",
        "title": "5.2 实战案例：三拍喜剧法与预期违背神吐槽台词润色",
        "videoUrl": "/academy-media/ch5-script-bots.png",
        "prompt": "中景，仙尊面无表情单指轻点封口机，机器瞬间发出佛光嗡鸣自动封好二十杯奶茶；店长瞪大眼睛手中扫把啪嗒落地，急促吐槽：“不是，这合理吗？我电费刚交完啊！” 喜剧夸张光效与清脆音效卡点"
      },
      {
        "sectionKey": "5.3",
        "title": "5.3 实战案例：60 秒四段式爆款单集拆解为 8 镜可拍分镜表",
        "videoUrl": "/academy-media/ch5-3-project-overview.png",
        "prompt": "按【镜号｜时长(4-8s)｜景别与画面动作｜逐字台词(10-20字)｜音效/笑点备注】输出 8 镜 60 秒完整单集分镜表，结尾第 8 镜回调开篇「灵力指标」伏笔并在最后 2 秒抛出暗访宗门长老推门进店的新悬念"
      }
    ],
    "positive_examples": [
      {
        "title": "正例：视觉先行 + 预期违背神吐槽 + 精准卡点",
        "mediaUrl": "/academy-media/ch5-script-bots.png",
        "prompt": "【镜1·5s】特写：白衣仙尊周身金光万丈，双手结印悬空——镜头拉远，原来他在用意念同时摇十二杯芋泥波波。店长探头：“新来的，少放冰，别超灵力指标！”"
      }
    ],
    "negative_examples": [
      {
        "title": "反例：全篇旁白流水账 + 书面说教台词",
        "mediaUrl": "/academy-media/ch5-script-bots.png",
        "prompt": "旁白：“在一个古老的大陆上，仙尊修为达到了顶峰，因为缺少盘缠，他决定去一家名为甜蜜时光的饮品店寻找工作，他心里感到非常无奈和有趣……”"
      }
    ]
  },
  "ch-06-depth-motion-ref": {
    "prompt_text": "严格参考视频中的人物动作节奏、肢体轨迹与摄影机运镜，将画面主体替换为图1银灰短发穿深青立领风衣的女侦探，置身于图2雨夜霓虹天台场景中；动作流畅自然、衣摆随转身踢腿动作真实飘动，人物五官与服装细节严格保持图1一致，电影级雨夜逆光与湿润反光地面质感",
    "prompts": [
      {
        "title": "深度/白模动作参考驱动角色出片提示词",
        "prompt": "严格参考视频中的人物动作节奏、肢体轨迹与摄影机运镜，将画面主体替换为图1银灰短发穿深青立领风衣的女侦探，置身于图2雨夜霓虹天台场景中；动作流畅自然、衣摆随转身踢腿动作真实飘动，人物五官与服装细节严格保持图1一致，电影级雨夜逆光与湿润反光地面质感"
      },
      {
        "title": "节奏舞蹈 / 偶像演出动作迁移提示词",
        "prompt": "完全遵循参考视频的舞蹈节拍、手势细节与镜头推进节奏，主角为图1活力少女角色，身处图2赛博荧光舞台中央，舞台追光随动作扫过，裙摆与双马尾自然随舞姿甩动，表情自信灵动，全程不崩脸不丢手"
      }
    ],
    "showcase_media": [
      {
        "sectionKey": "6.1",
        "title": "6.1 参考视频采集：素材库视频导入与 DKT / yt-dlp 下载入口",
        "url": "/academy-media/ch6-1-video-import.png"
      },
      {
        "sectionKey": "6.1",
        "title": "6.1 选片示范：符合 2–30 秒单主体标准的动作参考原视频",
        "url": "/academy-media/ch6-origin.mp4"
      },
      {
        "sectionKey": "6.2",
        "title": "6.2 深度捕捉：Depth Anything V2 双屏逐帧对比面板",
        "url": "/academy-media/ch6-depth-capture.png"
      },
      {
        "sectionKey": "6.2",
        "title": "6.2 深度捕捉产物：Depth Anything V2 纯净深度动作视频",
        "url": "/academy-media/ch6-depth.mp4"
      },
      {
        "sectionKey": "6.3",
        "title": "6.3 深度视频反哺生成：保留动作骨架驱动原创角色动态",
        "url": "/academy-media/ch6-depth.mp4"
      },
      {
        "sectionKey": "6.3",
        "title": "6.3 深度反哺连线：画布四槽位视频+图片+音频协同出片界面",
        "url": "/academy-media/ch3-video-gen.png"
      }
    ],
    "cases": [
      {
        "sectionKey": "6.1",
        "title": "6.1 实战案例：抖音动作原片 DKT / yt-dlp 一键采集与 3 红线选片",
        "videoUrl": "/academy-media/ch6-origin.mp4",
        "prompt": "从素材库导入 5 秒一镜到底单人武术收剑原视频（机位平稳、主体完整居中、无混剪跳切），校验时长在 2–30 秒区间内准备进入深度捕捉阶段"
      },
      {
        "sectionKey": "6.2",
        "title": "6.2 实战案例：原片裁切 5 秒核心段跑 Depth Anything V2 双屏质检",
        "videoUrl": "/academy-media/ch6-depth.mp4",
        "prompt": "使用 Depth Anything V2 对 5 秒核心动作原片执行逐帧深度估计，双屏同步检查主角转身肢体轮廓清晰无闪烁，彻底剥离原片人物长相与杂乱现实背景"
      },
      {
        "sectionKey": "6.3",
        "title": "6.3 实战案例：深度动作视频 + 角色四视图 + 竹林图反哺高燃出片",
        "videoUrl": "/academy-media/ch6-depth.mp4",
        "prompt": "严格复刻参考深度视频的拔剑转身与收势轨迹、节奏和运镜，将主体完全替换为图1青衣剑客并置于图2薄雾晨光竹林中，彻底去除灰白深度图质感，渲染为真实布料物理动态与竹叶随剑气飘落的电影光影"
      }
    ],
    "positive_examples": [
      {
        "title": "正例：单人一镜到底原片 → 深度捕捉 → 精准替换二次元主角",
        "mediaUrl": "/academy-media/ch6-depth.mp4",
        "prompt": "参考深度视频的回旋踢轨迹与运镜，替换为图1武侠主角在图2竹林雨夜中施展凌厉招式，衣袂翻飞"
      }
    ],
    "negative_examples": [
      {
        "title": "反例：直接用含原片纹理或快剪杂乱视频做参考，导致外观串色与深度闪烁",
        "mediaUrl": "/academy-media/ch6-origin.mp4",
        "prompt": "参考视频动作让角色跳舞"
      }
    ]
  },
  "ch-07-scene-3d-director": {
    "prompt_text": "严格遵循图1三维导演台机位参考图的透视关系、室内家具布局与两位人物站位朝向，将占位模型替换为图2女侦探（站在桌前左侧）与图3男助手（坐在桌对面右侧），渲染为高细节新国风赛博侦探事务所电影画面；保留左侧百叶窗冷蓝逆光与桌面台灯暖光对比，过肩中景构图自然，空间结构与人物比例精准无误，无白模塑料感",
    "prompts": [
      {
        "title": "3D 导演台站位图 → 电影成品图/视频提示词",
        "prompt": "严格遵循图1三维导演台机位参考图的透视关系、室内家具布局与两位人物站位朝向，将占位模型替换为图2女侦探（站在桌前左侧）与图3男助手（坐在桌对面右侧），渲染为高细节新国风赛博侦探事务所电影画面；保留左侧百叶窗冷蓝逆光与桌面台灯暖光对比，过肩中景构图自然，空间结构与人物比例精准无误，无白模塑料感"
      },
      {
        "title": "多机位正反打（OTS 过肩镜）空间统一提示词",
        "prompt": "严格依据图1三维过肩机位参考图的构图与前景遮挡比例，前景右侧虚化为男助手深色肩背轮廓，焦点清晰落在桌子对面左侧的图2女侦探脸上，背景书架与门窗位置完全忠于三维场景布局，微推镜头配合人物抬眼直视对方说话，电影级浅景深与真实皮肤光影"
      }
    ],
    "showcase_media": [
      {
        "sectionKey": "7.1",
        "title": "7.1 自建 3D 素材：场景三维 Sculta / 人形 / 家具 GLB 素材库",
        "url": "/academy-media/ch7-1-studio3d-assets.png"
      },
      {
        "sectionKey": "7.2",
        "title": "7.2 场景布局与人物站位：场景三维对象编排与空间拓扑视图",
        "url": "/academy-media/ch7-studio3d.png"
      },
      {
        "sectionKey": "7.3",
        "title": "7.3 导演台机位取景：场景三维分镜视角（方位/俯角/距离）与视口截图",
        "url": "/academy-media/ch7-3-studio3d-camera.png"
      },
      {
        "sectionKey": "7.3",
        "title": "7.3 参考生视频示范：锁定空间纵深层次驱动多机位零越轴成片",
        "url": "/academy-media/ch6-depth.mp4"
      }
    ],
    "cases": [
      {
        "sectionKey": "7.1",
        "title": "7.1 实战案例：Sculta / Blender 导出轻量化 GLB 道具并统一 1.7m 人高比例",
        "videoUrl": "/academy-media/ch7-1-studio3d-assets.png",
        "prompt": "轻量化导演台 3D 资产规范：以 1.7m 站姿人偶为比例基准校准红木桌、书架与吊灯尺寸，导出干净网格 GLB 模型并存入场景三维素材库作为全季数字片场模板"
      },
      {
        "sectionKey": "7.2",
        "title": "7.2 实战案例：侦探事务所空间拓扑锁定与双人 180° 轴线站位编排",
        "videoUrl": "/academy-media/ch7-studio3d.png",
        "prompt": "严格遵循图1场景三维编排视图的室内家具拓扑与双人站位朝向，左侧站姿占位人为图2女侦探，右侧坐姿占位人为图3嫌疑人，门窗与书架位置全程锁死，180度对话轴线清晰自洽"
      },
      {
        "sectionKey": "7.3",
        "title": "7.3 实战案例：导演台 24mm/50mm/85mm 多机位取景驱动零越轴审讯成片",
        "videoUrl": "/academy-media/ch7-3-studio3d-camera.png",
        "prompt": "严格依据图1三维过肩机位参考图的透视与前景遮挡比例，将占位模型替换为图2银灰短发女侦探与图3嫌疑人，完全去除白模低模塑料感，渲染为顶部暖白吊灯与左侧冷蓝逆光交织的电影级暗调悬疑画面，镜头缓推"
      }
    ],
    "positive_examples": [
      {
        "title": "正例：先搭 3D 片场定 4 个机位，再批量渲染电影成片",
        "mediaUrl": "/academy-media/ch7-studio3d.png",
        "prompt": "严格遵循图1 3D 机位布局，渲染为电影级雨夜侦探事务所，双人隔桌对峙，空间透视与光影真实"
      }
    ],
    "negative_examples": [
      {
        "title": "反例：直接把粗糙 3D 截图喂给模型却不声明材质替换",
        "mediaUrl": "/academy-media/ch7-studio3d.png",
        "prompt": "按这张图生成一个动画视频，两个人在说话"
      }
    ]
  }
}

function normalizeMarkdownText(s) {
  return String(s || '').replace(/\r\n/g, '\n').trim()
}

function hasChapterSubheading(contentMd, chapterOrder) {
  const re = new RegExp(`^##\\s+${chapterOrder}\\.1(?:\\s|$)`, 'm')
  return re.test(String(contentMd || ''))
}

function isUneditedV1ChapterContent(row, defaultChapter) {
  const current = normalizeMarkdownText(row?.content_md)
  if (hasChapterSubheading(current, defaultChapter.sort_order)) return false

  const legacyMd = LEGACY_DEFAULT_CHAPTER_CONTENT_MD[defaultChapter.id]
  if (legacyMd && current === normalizeMarkdownText(legacyMd)) return true

  const createdAt = String(row?.created_at || '').trim()
  const updatedAt = String(row?.updated_at || '').trim()
  const untouchedTimestamp = Boolean(createdAt && updatedAt && createdAt === updatedAt)
  if (untouchedTimestamp) {
    if (!current) return true
    const marker = LEGACY_DEFAULT_CHAPTER_MARKERS[defaultChapter.id]
    if (marker && marker.test(current)) return true
  }
  return false
}

/** 上一版（v6 单源 Markdown）默认章节正文指纹（用于自动将未人工改动的旧版单源章节幂等升级为最新版本） */
export const LEGACY_V6_SINGLE_SOURCE_CHAPTER_CONTENT_MD = {
  'ch-07-scene-3d-director': `> **核心目标**：用 **3D 导演台工作流**彻底根治多机位剧情戏的三大顽疾——**正反打越轴、房间陈设瞬移、人物身高比例失调**，把「靠文字猜透视」升级为可控的「数字片场实拍」。

## 7.1 自建 3D 素材（Sculta / Blender）

- **快速获取专属 3D 资产**：除了使用平台「场景三维」内置 CC0 道具库，还可通过 **Sculta**（AI 快速生成白模与风格化 3D 道具）或 **Blender**（精准建模、整理场景尺寸比例与规范坐标原点）自建核心建筑、家具与专属道具，统一导出为标准 **GLB / GLTF** 格式导入平台。
- **轻量化建模规范**：导演台的核心职责是提供**精准透视、遮挡关系与空间比例**，不追求百万面影视级贴图；保持网格干净、单位比例统一（以 1.7m 人高为基准），单场景一次搭好即可作为全季复用的「数字片场模板」。

![7.1 自建 3D 素材：场景三维 Sculta / 人形 / 家具 GLB 素材库](/academy-media/ch7-1-studio3d-assets.png)

> **说明**：支持 Sculta AI 生成、Blender 导出 GLB/GLTF 与内置 113 件家具/人形快速搭建轻量化片场

### 实战案例：Sculta / Blender 导出轻量化 GLB 道具并统一 1.7m 人高比例

通过 Sculta 快速生成红木审讯桌白模并在 Blender 校准坐标原点与 1.7m 人高基准，导出轻量化 GLB 拖入场景三维素材库。

[audio:参考音频：Sculta / Blender 导出轻量化 GLB 道具并统一 1.7m 人高比例](/academy-media/ch2-pos.mp3)

\`\`\`text
轻量化导演台 3D 资产规范：以 1.7m 站姿人偶为比例基准校准红木桌、书架与吊灯尺寸，导出干净网格 GLB 模型并存入场景三维素材库作为全季数字片场模板
\`\`\`

> **实操提示**：导演台 3D 资产重在精准透视与比例，无需追求百万面复杂贴图，轻量化更利于流畅调机位。

## 7.2 场景布局与人物站位

- **搭建固定空间拓扑**：在「场景三维」中摆好墙体、门窗、主光方向（如左侧百叶窗、顶部吊灯）与核心家具（红木桌、书架、证物柜），整场戏无论切多少个机位都从同一 3D 空间取景，彻底消灭「上镜门在左、下镜门跑右」的穿帮。
- **放置角色占位人偶**：在场景中摆入角色 A、角色 B 占位模型，精确锁定**双人距离、身高差、身体朝向与视线交汇轴线**，复杂走位可按关键拍设置多组站位方案。
- **严守影视 180° 轴线规则**：以对话双方的视线连线为轴，所有建立镜、过肩镜（OTS）与特写机位必须摆在**轴线同一侧**，保证剪辑后两人始终面对面交锋而非朝同一方向看空气。

![7.2 场景布局与人物站位：场景三维对象编排与空间拓扑视图](/academy-media/ch7-studio3d.png)

> **说明**：用 Gizmo 固定墙体、家具与角色占位人偶的身高差和视线 180° 轴线，整场戏零穿帮

### 实战案例：侦探事务所空间拓扑锁定与双人 180° 轴线站位编排

在场景三维「编排」中固定门窗、桌椅与双人占位人偶距离和朝向，所有建立镜与过肩机位均置于视线轴线同侧，根治正反打越轴。

![参考图：侦探事务所空间拓扑锁定与双人 180° 轴线站位编排](/academy-media/ch7-1-studio3d-assets.png)

[audio:参考音频：侦探事务所空间拓扑锁定与双人 180° 轴线站位编排](/academy-media/ch2-pos.mp3)

\`\`\`text
严格遵循图1场景三维编排视图的室内家具拓扑与双人站位朝向，左侧站姿占位人为图2女侦探，右侧坐姿占位人为图3嫌疑人，门窗与书架位置全程锁死，180度对话轴线清晰自洽
\`\`\`

> **实操提示**：整场对话无论切多少个机位，全部从同一个 3D 场景取景，彻底告别「上镜门在左、下镜门跑右」。

## 7.3 导演台机位取景与参考生图 / 生视频

- **多焦段导演台一键取景**：在场景三维中自由设置机位高度（平视/仰拍/过肩）与镜头焦段——**24mm 广角拍全景建立空间、50mm 标准镜头拍自然中景、85mm 长焦拍浅景深过肩特写**，一次导出「全景 + A 过肩 + B 过肩 + 特写」全套 3D 机位参考图。
- **参考生图（定稿高精关键帧）**：将 3D 机位参考图与角色四视图、场景材质参考图一起接入生图，提示词明确**空间映射关系**（如「图 1 中桌前左侧占位人为图 2 女侦探，右侧坐姿占位人为图 3 男助手」）并要求**完全去除白模/低模塑料感，替换为电影级真实布料与光影材质**。
- **参考生视频（多机位连贯出片）**：既可将上一步定稿的高精关键帧走图生视频（\`ratio: adaptive\`）稳帧出片，也可直接在分镜画布将「3D 机位图 + 角色四视图 + 角色音色」接入多模态槽位，让整场多机位谈判、审讯或动作戏保持 100% 空间自洽。

![7.3 导演台机位取景：场景三维分镜视角（方位/俯角/距离）与视口截图](/academy-media/ch7-3-studio3d-camera.png)

> **说明**：精确调节相机方位角、俯仰角、距离与环境主光，一键导出 24mm/50mm/85mm 机位参考图

[video:7.3 参考生视频示范：锁定空间纵深层次驱动多机位零越轴成片](/academy-media/ch6-depth.mp4)

> **说明**：将 3D 机位图连线角色四视图与音色槽位，输出透视与空间完全自洽的多机位剧情视频

### 实战案例：导演台 24mm/50mm/85mm 多机位取景驱动零越轴审讯成片

在场景三维「分镜」调节方位/俯角/距离一次导出全景 + 双过肩 3 张机位图，连线角色四视图明确空间映射并去除白模塑料感，稳定生图/生视频。

![参考图：导演台 24mm/50mm/85mm 多机位取景驱动零越轴审讯成片](/academy-media/ch7-studio3d.png)

[audio:参考音频：导演台 24mm/50mm/85mm 多机位取景驱动零越轴审讯成片](/academy-media/ch2-pos.mp3)

\`\`\`text
严格依据图1三维过肩机位参考图的透视与前景遮挡比例，将占位模型替换为图2银灰短发女侦探与图3嫌疑人，完全去除白模低模塑料感，渲染为顶部暖白吊灯与左侧冷蓝逆光交织的电影级暗调悬疑画面，镜头缓推
\`\`\`

> **实操提示**：提示词务必写清「左/右占位人分别对应哪张角色图」以及「完全去除白模塑料感」，材质和人物才不会错位。

## 标准提示词示范

### 3D 导演台站位图 → 电影成品图/视频提示词（用 3D 空间参考图锁定机位与人物站位）

\`\`\`text
严格遵循图1三维导演台机位参考图的透视关系、室内家具布局与两位人物站位朝向，将占位模型替换为图2女侦探（站在桌前左侧）与图3男助手（坐在桌对面右侧），渲染为高细节新国风赛博侦探事务所电影画面；保留左侧百叶窗冷蓝逆光与桌面台灯暖光对比，过肩中景构图自然，空间结构与人物比例精准无误，无白模塑料感
\`\`\`

> **使用建议**：一定要加上「去除白模塑料感、替换为真实材质与图2/图3角色外观」，避免画面保留 3D 灰模质感。

### 多机位正反打（OTS 过肩镜）空间统一提示词（双人谈判/审讯多机位零越轴）

\`\`\`text
严格依据图1三维过肩机位参考图的构图与前景遮挡比例，前景右侧虚化为男助手深色肩背轮廓，焦点清晰落在桌子对面左侧的图2女侦探脸上，背景书架与门窗位置完全忠于三维场景布局，微推镜头配合人物抬眼直视对方说话，电影级浅景深与真实皮肤光影
\`\`\`

> **使用建议**：同一场对话在场景三维里一次拍出「全景建立 + A过肩 + B过肩 + 特写」4 张机位图，整场戏空间 100% 严丝合缝。

## 正例 vs 反例对比

### 正例：先搭 3D 片场定 4 个机位，再批量渲染电影成片

![正例示意：先搭 3D 片场定 4 个机位，再批量渲染电影成片](/academy-media/ch7-studio3d.png)

\`\`\`text
严格遵循图1 3D 机位布局，渲染为电影级雨夜侦探事务所，双人隔桌对峙，空间透视与光影真实
\`\`\`

- **亮点**：4 个机位切换时门窗、书架、台灯方位毫厘不差
- **亮点**：人物身高差、桌椅比例与眼神视线方向 100% 匹配
- **亮点**：改机位只需在 3D 里拖一下相机，不再靠文字碰运气抽卡

> **正例解析**：场景三维把不可控的「文字猜透视」变成了可控的「数字片场实拍」。

### 反例：直接把粗糙 3D 截图喂给模型却不声明材质替换

![反例对比：直接把粗糙 3D 截图喂给模型却不声明材质替换](/academy-media/ch7-studio3d.png)

\`\`\`text
按这张图生成一个动画视频，两个人在说话
\`\`\`

- **问题**：未要求去除白模/低模材质，结果成片像僵硬的早期 3D 塑料游戏过场
- **问题**：未在提示词指明「哪个占位人对应哪张角色四视图」，双人外貌互换
- **问题**：机位越过 180° 轴线，剪辑后两人像是朝着同一方向自言自语

> **反例剖析**：3D 截图提供的是「空间骨架与机位构图」，仍需在提示词中明确角色映射与最终美术渲染质感。
>
> **改进建议**：写清左右站位与角色图对应关系，并明确目标画风材质（如电影光影、真实布料、无白模感）。`,
}

/** 上一版（v7 单源 Markdown：含旧「标准提示词示范」「正例 vs 反例对比」区块及第 4 章旧版正文）默认章节正文指纹 */
export const LEGACY_V7_SINGLE_SOURCE_CHAPTER_CONTENT_MD = {
  "ch-01-visual-consistency": `> **核心目标**：在正式进入分镜出片前，先用**标准设定图 + 固定音色样本**把全剧最容易漂移的 4 个维度彻底锁死——角色、场景、道具、音色，为后续连续剧集打下工业化资产地基。

## 1.1 角色一致性（四视图与锚点）

- **先产标准角色四视图**：为每位核心角色先生成一张白底或浅灰无缝背景的**角色四视图（正面、左侧面、右侧面、背面）**，采用柔和棚拍平光、全身比例一致、无强透视变形。
- **建立固定外貌与服装锚点词**：将角色最具辨识度的 4–6 个特征固化为标准词组（如「银灰齐肩短发、琥珀色眼眸、左耳银色耳扣、深青修身立领风衣配暗金盘扣」），全剧每个分镜复用同一组锚点词，切忌临时改写称呼或更换服装关键词。
- **画布连线锁脸锁装**：在分镜画布将角色节点直接连线到对应出片镜的**图片槽位**（平台对参考图不截断张数），让视频模型跨镜持续读取同一角色母本。
- **避坑提醒**：不要直接拿强逆光、大俯仰角或情绪极度扭曲的剧照当角色母本，否则容易导致侧脸和背面细节漂移。

![1.1 角色一致性：素材库角色与三视图模型配置](/academy-media/ch1-assets-consistency.png)

> **说明**：配置拆角色模型与三视图模型，锁定外貌锚点（lookEn）实现跨镜头锁脸锁装

### 实战案例：女侦探角色四视图定妆与跨镜锁脸锁装

先生成白底棚拍平光四视图并固化 5 个外貌服装锚点词，再连线至连续 3 个出片镜的图片槽位，验证侧脸与背影零漂移。

[audio:参考音频：女侦探角色四视图定妆与跨镜锁脸锁装](/academy-media/ch2-pos.mp3)

\`\`\`text
二次元新国风电影质感，角色四视图设定图（正面、左侧面、右侧面、背面），22岁女侦探，银灰齐肩短发、琥珀色眼眸、左耳银色耳扣、深青修身立领风衣配暗金盘扣，柔和棚拍平光，浅灰无缝背景，全身比例统一
\`\`\`

> **实操提示**：切忌用强逆光或大仰角剧照当角色母本，标准平光四视图是跨镜锁脸最稳的母本。

## 1.2 场景一致性（场景图 / 全局图 / 全景图）

- **先定无人物全局图 / 360° 全景图**：在拍室内或固定外景前，先生成 1 张高信息量的**无人物场景全局图或广角全景设定图**，一次性锁死门窗方位、核心家具摆位、建筑结构、主光源方向与冷暖色温基调。
- **同景多角度拍摄法**：拍摄中景、特写或反打镜头时，同时将「场景全局图 + 角色四视图」连线至图片槽位，并在提示词中明确当前机位朝向（例如「镜头面向左侧百叶窗，窗外雨夜冷蓝霓虹光洒在角色右肩，右侧书架处于背景虚化区」）。
- **日夜与天气变体复用**：同一场景需要拍白天/雨夜/黄昏版本时，以原全局图为参考底图做局部光影重绘，保持房间拓扑与陈设不动，只改天光与氛围灯。

![1.2 场景一致性：素材库空镜全局图与设定图管理](/academy-media/ch1-2-scene-assets.png)

> **说明**：先建无人物场景空镜全局图，锁定门窗方位、家具拓扑与主光源色温

### 实战案例：雨夜侦探事务所无人物全局图与同景反打

以 1 张无人物室内全局图锁定左侧百叶窗、中央红木桌与右侧书架方位，拍摄中景与反打特写时仅切换机位朝向词。

![参考图：雨夜侦探事务所无人物全局图与同景反打](/academy-media/ch1-assets-consistency.png)

[audio:参考音频：雨夜侦探事务所无人物全局图与同景反打](/academy-media/ch2-pos.mp3)

\`\`\`text
参考图1侦探事务所无人物全局图与图2女侦探四视图，中景镜头面向左侧百叶窗，雨夜冷蓝霓虹光洒在角色右肩，中央红木桌暖黄台灯照亮卷宗，右侧书架处于浅景深虚化区，房间拓扑与陈设严格保持一致
\`\`\`

> **实操提示**：场景设定图务必保持空镜无人物，日夜变体只需在原全局图基础上重绘天光与氛围灯。

## 1.3 道具一致性（道具三视图）

- **关键道具单独建三视图**：对全剧反复出镜或推动剧情的核心道具（佩剑、信物、怀表、手机、载具等），单独生成**道具三视图（正面、侧面、45° 立体细节）**，纯白棚拍无阴影布光，明确材质纹理（金属拉丝、做旧包浆、雕刻纹路）。
- **提示词补足物理尺寸参照**：生成道具分镜时，务必在提示词中附带人体或环境尺寸参照（如「掌心大小」「齐膝高度」「单手可握」），避免道具在特写与全景之间忽大忽小。
- **交互手势清晰化**：连线「角色四视图 + 道具三视图 + 场景图」时，明确谁的哪只手以什么方式接触道具（如「右手拇指按开表盖」），显著降低穿模与多指概率。

![1.3 道具一致性：素材库纯净道具卡与三视图设定](/academy-media/ch1-3-prop-assets.png)

> **说明**：道具设定图不带手和人物，纯白棚拍无阴影布光防止跨镜变形与参考污染

### 实战案例：古铜机械怀表三视图建卡与特写开表防变形

为剧情关键信物单独建立纯白棚拍三视图，在特写镜头中附带「掌心大小」尺寸参照与明确手指交互动作，避免穿模与忽大忽小。

![参考图：古铜机械怀表三视图建卡与特写开表防变形](/academy-media/ch1-assets-consistency.png)

[audio:参考音频：古铜机械怀表三视图建卡与特写开表防变形](/academy-media/ch2-pos.mp3)

\`\`\`text
参考图1古铜怀表三视图、图2女侦探四视图与图3事务所全局图，近景特写，女侦探右手握住掌心大小的古铜机械怀表，右手拇指按开表盖露出蓝宝石指针，金属拉丝与云纹雕刻细节清晰，冷暖双色光影自洽
\`\`\`

> **实操提示**：道具卡画面不要出现人手或人物，生成交互镜头时用明确手部动词（如「右手拇指按开表盖」）降低多指概率。

## 1.4 角色音色一致性

- **沉淀 2–30 秒高质量干声母本**：为每位主要角色准备一段 **2–30 秒、单人、无 BGM、无明显混响、情绪贴近角色主性格** 的参考音频文件。
- **角色资产绑定与槽位复用**：在角色设定中绑定该音色样本，出片时在分镜**音频槽位**显式选择或由台词说话人自动带入，确保从第 1 集到第 20 集同一角色声线稳定不跳戏。
- **声线区分度设计**：主要对手戏角色在选音色时刻意拉开音高、共鸣与语速差（例如「中低音冷静女声」搭配「清亮跳脱少年音」），让观众闭眼也能瞬间分辨谁在说话。

[audio:1.4 角色音色一致性：固定干声母本示范（2–30 秒）](/academy-media/ch2-pos.mp3)

> **说明**：干净单人干声样本，连线音频槽位保证跨集跨镜声线稳定不跳戏

![1.4 角色音色一致性：项目音色库绑定与复用界面](/academy-media/ch2-voice-timeline.png)

> **说明**：在项目音色库沉淀并绑定角色专属音色，为对手戏拉开音高与语速区分度

### 实战案例：角色干声母本绑定与跨集声线一致性校验

为女侦探与助手分别沉淀 5 秒无 BGM 干声母本并拉开音高与语速区分度，连续出片 3 镜验证音色零漂移。

![参考图：角色干声母本绑定与跨集声线一致性校验](/academy-media/ch1-assets-consistency.png)

\`\`\`text
参考图1女侦探四视图并绑定角色固定音色槽位，中近景，她合上古铜怀表平静开口：“表针停在十一点零七分，凶手还在楼里。” 中低音冷静女声，语速沉稳，微弱雨声环境音，跨镜声线高度统一
\`\`\`

> **实操提示**：参考音频严格控制在 2–30 秒、单人无混响干声；对手戏角色刻意拉开音色与语速差异更易分辨。

## 标准提示词示范

### 角色四视图标准设定词（角色定妆 / 锁脸锁服装）

\`\`\`text
二次元新国风电影质感，角色四视图设定图（正面、左侧面、右侧面、背面），同一名22岁女侦探，银灰齐肩短发，琥珀色眼眸，身穿深青色修身立领风衣配暗金盘扣与棕色皮质斜挎包，站姿自然，全身比例统一，柔和棚拍平光，纯浅灰无缝背景，线条清晰锐利，色彩锚点高度一致，无文字水印，8K 高清设定稿
\`\`\`

> **使用建议**：生成后裁切或直接整张连线到所有出场镜头；避免在设定图里叠加复杂光影或强透视。

### 场景全局图 / 全景图设定词（固定房间结构与光影基调）

\`\`\`text
赛博新中式侦探事务所室内全局广角全景图，木质百叶窗位于画面左侧透入雨夜冷蓝霓虹光，中央红木办公桌摆放暖黄台灯与卷宗，右侧整面旧书架与玻璃证物柜，空间纵深清晰，家具布局固定，电影级美术概念图，无人物，超高细节
\`\`\`

> **使用建议**：先定无人物全局图，再用该图作为所有室内镜头的背景参考，可大幅减少家具位置乱跳。

### 关键道具三视图设定词（关键道具跨镜头防变形）

\`\`\`text
关键道具三视图设定图（正面、侧面、45度立体细节），古铜色机械怀表，表盖雕刻云纹与微型蓝宝石指针，金属拉丝与做旧包浆质感，纯白棚拍背景，均匀无阴影布光，比例严格一致，产品工业设计渲染
\`\`\`

> **使用建议**：道具尺寸需在分镜提示词里附带参照（如「掌心大小」）防止出片时变大或缩小。

## 正例 vs 反例对比

### 正例：四视图 + 场景全局图 + 绑定音色联合约束

![正例示意：四视图 + 场景全局图 + 绑定音色联合约束](/academy-media/ch1-assets-consistency.png)

\`\`\`text
参考角色四视图与侦探事务所全局图，中景，女侦探站在红木桌前翻阅卷宗，左侧百叶窗透入冷蓝霓虹光，表情冷静专注
\`\`\`

- **亮点**：角色五官、耳扣、风衣盘扣在连续 10 个镜头中零漂移
- **亮点**：办公桌、百叶窗冷光与台灯暖光方位始终自洽
- **亮点**：出片时角色开口声线与音色设定完全一致

> **正例解析**：先沉淀无透视干扰的标准化设定图，再在出片镜用多图连线统一约束，是漫剧工业化最稳的一步。

### 反例：每镜重新纯文字描述，导致脸崩换装与场景瞬移

![反例对比：每镜重新纯文字描述，导致脸崩换装与场景瞬移](/academy-media/ch1-assets-consistency.png)

\`\`\`text
一个酷酷的短发女生在昏暗房间里看文件，赛博朋克风格
\`\`\`

- **问题**：未连线四视图：第 1 镜是银发风衣，第 2 镜变成黑发皮夹克
- **问题**：未定场景全局图：窗户与书架左右互换，光影色温前后割裂
- **问题**：未绑定角色音色：同一角色前后镜头声音像换了两个人

> **反例剖析**：纯文字泛化描述每次采样随机性极高，根本无法支撑连续剧集。
>
> **改进建议**：先建角色四视图、场景全局图、道具三视图与角色音色样本，再通过画布连线进每一镜。`,
  "ch-02-dialogue-audio": `> **核心目标**：让观众「听得清、对得上嘴型、分得清谁在说话」，彻底解决跨镜变声、台词腔调割裂、字幕错拍与尾音被腰斩的问题。

## 2.1 台词风格与角色对齐

- **建立角色语言画像**：动笔前给每个角色定 3 个语言标签——**句长习惯、标志性口癖、情绪表达方式**（如冷静侦探善用短促陈述与反问，急躁助手偏爱连珠炮式吐槽与夸张比喻）。
- **口语化去书面腔**：把说明书式台词改写成真人脱口而出的话，删掉多余书面连接词（如把「我认为此事非常可疑」改为「这事儿不对劲」）。
- **规避生僻字与多音字陷阱**：关键推理或人名尽量避免容易误读的生僻同音字；必要时用常见同音口语词替代，降低模型念错字概率。
- **副语言指令显性化**：在分镜提示词中同时写明**说话人、语气、情绪与语速变化**（如「语速放缓、压低声线带一丝嘲讽」），让表演与声调统一。

![2.1 台词风格与角色对齐：创意工作室口语化对白打磨](/academy-media/ch5-1-creative-studio.png)

> **说明**：按角色语言画像（句长、口癖、情绪）去书面腔，把说明书台词改成真人脱口而出的短句

[audio:2.1 台词风格示范：冷静短句与副语言停顿效果](/academy-media/ch2-pos.mp3)

> **说明**：显性化语气与语速指令，让表演神态与声调腔调高度统一

### 实战案例：推理台词去书面腔与副语言指令改写

把生硬的书面台词「我认为此事非常可疑」拆解为带角色口癖与压低声线副语言的自然短句，规避生僻多音字。

[audio:案例音频：推理台词去书面腔与副语言指令改写](/academy-media/ch2-pos.mp3)

\`\`\`text
中近景，银灰短发女侦探微抬眼皮斜视桌面档案，压低声线带一丝冷峻嘲讽清晰说出中文台词：“这事儿不对劲——门锁明明是从里面反锁的。” 语速放缓，破折号处自然微顿，室内微弱雨声，人声清晰饱满
\`\`\`

> **实操提示**：把说话人语气、情绪与语速直接写进提示词，口型神态和声调才能一次贴合。

## 2.2 角色音色批量配音一致性

- **一角一音色母本**：为每个角色绑定固定 1 条 **2–30 秒干净无噪音干声**（无 BGM、无混响、人声饱满），批量出片时始终复用同一音色母本，不要按集随意更换样本。
- **单镜单主说话人铁律**：Seedance 2.5 默认开启原生音轨且单次请求仅接收一条 \`audio_url\`。凡是双人或多人交替对话，务必拆成**正反打或过肩独立镜头**，每镜只让对应说话人开口并绑定其专属音色，彻底杜绝男女声互串。
- **环境音克制原则**：提示词中写清「人声清晰突出，环境雨声/街声微弱克制」，切忌同时要求「震撼宏大交响乐」，避免 BGM 掩盖台词导致后期无法配平音量。

![2.2 音色批量一致性：项目音色库固定样本管理界面](/academy-media/ch2-voice-timeline.png)

> **说明**：一角一音色母本，支持 TTS 生成、干声上传与全剧批量复用

[audio:2.2 正例示范：同一角色稳定音色连续台词](/academy-media/ch2-pos.mp3)

> **说明**：坚持单镜单说话人绑定固定干声母本，跨镜声线高度统一

[audio:2.2 反例对比：未绑音色导致的声线拼接漂移](/academy-media/ch2-neg.mp3)

> **说明**：相邻镜头音色突变、声调与语速割裂，观众瞬间出戏

### 实战案例：侦探与助手雨夜交锋正反打双镜分轨绑音

遵守单镜单说话人铁律，把双人对话拆为镜 1（女侦探 5 秒）与镜 2（男助手 5 秒），分别绑定各自固定干声母本，彻底消灭串声。

![案例示意图：侦探与助手雨夜交锋正反打双镜分轨绑音](/academy-media/ch2-voice-timeline.png)

\`\`\`text
镜1（5秒，绑定女侦探音色）：中近景，女侦探推开档案夹平静说道：“线索指向码头三号仓。”；镜2（5秒，绑定男助手音色）：反打近景，男助手挠头苦笑回道：“我就知道今晚又睡不成了。” 环境雨声克制不抢人声
\`\`\`

> **实操提示**：Seedance 2.5 单次请求只接收一条 audio_url，多人交替台词务必拆镜各自绑定音色。

## 2.3 字幕时间轴与口型同步

- **镜头时长与字数黄金配比**：正常中文语速约 **4–5 字/秒**（激昂吐槽约 6 字/秒，低沉独白约 3 字/秒），原生音轨镜头下限 **4 秒**、常规 **4–12 秒**：
  - **5 秒镜头**：建议 **12–20 字**（前后各留约 0.5 秒起幅与情绪收尾）；
  - **8 秒镜头**：建议 **24–35 字**；
  - **超过 40 字长台词**：必须拆为 2 镜并插入反打反应镜，绝不硬塞单镜。
- **用标点精确控停顿与口型**：在提示词中用双引号写死逐字台词（\`清晰说出中文台词：“……”\`），善用逗号/顿号制造自然换气，用破折号或省略号表达迟疑，帮助口型与呼吸节奏自然对齐。
- **字幕校对规范**：导出前核对每镜字幕起止毫秒与人声落点，单屏字幕尽量不超过 **16 字**，长句按语义气口分行，确保手机竖屏与横屏观感都清爽易读。

![2.3 字幕时间轴与口型同步：音频波形与节拍分析面板](/academy-media/ch2-3-audio-analysis.png)

> **说明**：通过波形能量分布核对人声落点与停顿气口，精准校对单屏 16 字内字幕时间轴

### 实战案例：5 秒 18 字黄金配比与音频波形字幕对齐

将 18 字台词精准配入 5 秒镜头（前后各留 0.5 秒呼吸起收幅），利用音频波形能量落点完成单屏不超过 16 字的字幕校对。

![参考图：5 秒 18 字黄金配比与音频波形字幕对齐](/academy-media/ch3-video-gen.png)

[audio:参考音频：5 秒 18 字黄金配比与音频波形字幕对齐](/academy-media/ch2-pos.mp3)

\`\`\`text
中近景，女侦探微微颔首，自然口型清晰说出中文台词：“别急着否认，你的袖口，还沾着港口的盐霜。” 标点停顿分明，5 秒完整收尾不截断尾音，同期人声干净突出
\`\`\`

> **实操提示**：超过 40 字的长台词务必拆成 2 镜并插入反打反应镜，单屏字幕按语义气口分行且不超过 16 字。

## 标准提示词示范

### 单人台词 + 原生音频精准提示词（角色特写/中近景念台词）

\`\`\`text
中近景，银灰短发女侦探微抬下巴直视前方，嘴角带一丝冷静笑意，自然口型清晰说出中文台词：“证据从来不会撒谎，撒谎的，只有不敢看表的人。” 语气沉稳克制，语速适中，停顿分明，室内微弱雨声环境音，人声清晰突出，电影同期声质感
\`\`\`

> **使用建议**：连线该角色专属音色参考音频；把镜头时长设为 5–6 秒，给台词前后留出呼吸空间。

### 情绪爆发/反差台词提示词（喜剧吐槽或冲突爆发镜头）

\`\`\`text
近景微仰拍，青年男助手瞪大眼睛手忙脚乱抱住一摞卷宗，语速加快带委屈吐槽口吻清晰说出中文台词：“老大，这已经是今晚第三起失踪案了，我加班费能翻倍吗？” 口型同步自然，情绪鲜活，环境音克制，人声饱满
\`\`\`

> **使用建议**：明确标出「语速加快」「委屈吐槽口吻」等副语言提示，音色样本仍保持同一男声母本。

## 正例 vs 反例对比

### 正例：单镜单说话人 + 角色音色槽位 + 18 字配 5 秒镜

[audio:正例试听：单镜单说话人 + 角色音色槽位 + 18 字配 5 秒镜](/academy-media/ch2-pos.mp3)

\`\`\`text
中近景，女侦探清晰说出：“别急着否认，你的袖口还沾着港口的盐霜。” 冷静低沉语气，自然停顿
\`\`\`

- **亮点**：台词字数与 5 秒镜头严丝合缝，尾音完整不截断
- **亮点**：人声与音色样本一致，口型动作与字幕时间轴精准贴合
- **亮点**：环境雨声轻柔不抢人声，字幕可读性极佳

> **正例解析**：控制每镜字数并坚持单镜单角色绑定音色，就能稳定产出播音级同步对白。

### 反例：单镜塞入两人 60 字对白且未绑音色

[audio:反例试听：单镜塞入两人 60 字对白且未绑音色](/academy-media/ch2-neg.mp3)

\`\`\`text
两人在房间里吵架，女生说了一大堆推理然后男生反驳说不是自己干的，背景音乐很燃很震撼
\`\`\`

- **问题**：没写逐字台词导致模型胡乱含糊念词，字幕完全对不上
- **问题**：5 秒塞 60 字导致语速像快进或后半句被直接切掉
- **问题**：同镜双人说话且未绑音色，出现男女声互串和 BGM 盖过人声

> **反例剖析**：原生音频模型需要明确的逐字台词、单一参考音色和克制的背景音指示。
>
> **改进建议**：拆成正反打两镜，每镜写死逐字台词（15–25 字），分别连线各自角色音色样本。`,
  "ch-03-video-pipeline": `> **核心目标**：不同镜头用对生成链路，既省积分又稳画质——**定美术用文生图、探氛围用文生视频、保构图用图生视频、保角色/动作/音色用多模态参考**。

## 3.1 文生图（定调首帧）

- **为什么先跑文生图**：图片抽卡成本远低于视频。先用文生图快速验证**画风、构图比例、光影色温与角色关键姿势**，选出最满意的定稿静帧后再进入动态生成，能成倍降低废片率。
- **定调首帧四要素**：写清**美术风格 + 主体姿态与表情 + 场景纵深与主辅光 + 镜头景别与焦段**，避免混搭互相冲突的画风词（如同时写「水墨平涂」和「虚幻5写实 3D」）。
- **服务后续动态的构图预留**：若首帧准备用于图生视频，记得给人物动作方向留出**运动空间（视线前方或迈步方向留白）**，不要把人物紧紧贴在画框边缘。

![3.1 文生图定调首帧：分集工作台缺首帧定位与定妆入口](/academy-media/ch3-1-storyboard-hub.png)

> **说明**：先在分集工作台识别缺首帧镜头，低成本文生图抽卡锁死画风、光影与运动留白空间

### 实战案例：文生图四要素定调雨夜首帧并预留迈步空间

先用文生图抽卡确定新国风赛博画风与雨夜冷暖布光，特意在人物视线右侧留出 1/3 运动空间，为后续图生视频打好构图基础。

![参考图：文生图四要素定调雨夜首帧并预留迈步空间](/academy-media/ch1-2-scene-assets.png)

[audio:参考音频：文生图四要素定调雨夜首帧并预留迈步空间](/academy-media/ch2-pos.mp3)

\`\`\`text
新国风电影写实摄影，35mm 镜头中景构图，银灰短发女侦探立于雨夜积水巷口左侧三分线处，撑透明雨伞微侧身望向右侧留白方向，深青风衣泛湿润微光，远处暖黄霓虹招牌散景虚化，无冲突画风词，8K 关键帧
\`\`\`

> **实操提示**：图片抽卡成本远低于视频，务必先用文生图敲定画风和构图留白，再进入视频阶段。

## 3.2 文生视频

- **最佳适用场景**：无固定主角外观约束的**环境空镜、天气变化、城市车流延时、氛围过场、抽象转场与创意前期摸底**。
- **提示词四要素万能公式**：
  > **【主体与状态】+【具体可视动作与过程】+【环境光影与氛围】+【镜头语言与画质】**
- **动词必须可视觉化**：用「猛然转身拔剑，风衣下摆扬起」替代「感到非常愤怒」；明确动作起止状态（从何姿势起 → 做什么动作 → 停在哪里），单镜聚焦 **1–2 个连续事件**，常规选 **4–8 秒**，避免 4 秒塞入多个跨场景动作导致画面融化。

[video:3.2 文生视频示范：四要素公式驱动单镜连贯动态](/academy-media/ch6-origin.mp4)

> **说明**：用「主体+可视动作+环境光影+镜头语言」生成流畅无融化的环境空镜与氛围动态

### 实战案例：文生视频四要素公式生成 6 秒雨夜空镜与走位

使用「主体与状态 + 可视化起止动作 + 环境光影 + 镜头语言」四要素结构，单镜只做 1 个连续事件，避免画面融化。

![参考图：文生视频四要素公式生成 6 秒雨夜空镜与走位](/academy-media/ch3-video-gen.png)

[audio:参考音频：文生视频四要素公式生成 6 秒雨夜空镜与走位](/academy-media/ch2-pos.mp3)

\`\`\`text
空镜转中景平推，雨夜湿漉漉的青石板老街灯笼轻晃，积水洼倒映青红霓虹光斑，细密雨丝斜落并激起一圈圈涟漪，一辆复古电车缓缓驶过远处街口后渐隐于雨雾中，镜头平稳缓慢向前推进，24fps 电影质感
\`\`\`

> **实操提示**：文生视频最适合空镜、天气延时与概念探索；把心理词全换成可视觉化的具体动词。

## 3.3 图生视频（首尾帧锁定）

- **核心价值**：以已定稿的首帧（或首帧 + 尾帧）锁死开场与收尾构图，精准控制转场落点、情绪定格或固定机位下的细腻微动（眨眼、发丝飘动、热气升腾、镜头缓推）。
- **关键参数红线**：带首帧或尾帧时，**输出比例必须选择 \`adaptive\`（自适应跟随首帧画幅）**，强传显式比例会被上游拒绝；同时**首尾帧与参考图模式互斥**，启用参考图连线时不要同时提交首帧。
- **I2V 写词技巧**：画面外观与场景已经在首帧里定死，提示词应把 80% 篇幅用来写**「谁在动、怎么动、镜头往哪走、光影怎么变化」**，切忌重写与首帧矛盾的服饰或背景描述。

![3.3 图生视频（I2V）：画布出片镜首尾帧与微动参数控制](/academy-media/ch3-video-gen.png)

> **说明**：首尾帧模式严格搭配 adaptive 自适应比例，提示词 80% 篇幅聚焦动态与运镜变化

### 实战案例：定稿首帧 adaptive 比例图生视频（细腻微动）

锁死已定稿关键帧构图，将输出比例设为 adaptive 跟随首帧画幅，提示词专注描述微风拂发、咖啡热气升腾与镜头极缓推近。

![参考图：定稿首帧 adaptive 比例图生视频（细腻微动）](/academy-media/ch3-1-storyboard-hub.png)

[audio:参考音频：定稿首帧 adaptive 比例图生视频（细腻微动）](/academy-media/ch2-pos.mp3)

\`\`\`text
保持首帧构图与人物服装完全不变，镜头极缓慢向前推进，女侦探轻眨双眼后微微勾起嘴角，桌面热茶升起袅袅白雾，窗外雨夜车流光斑缓慢掠过，微风轻拂发梢，画面稳定无抖动
\`\`\`

> **实操提示**：带首帧/尾帧时必须使用 adaptive 比例，且不要与参考图连线同时提交（二者互斥）。

## 3.4 多模态参考（图 / 音 / 视频协同）

- **连续漫剧的主力出片模式**：利用画布出片镜的**四槽位**协同驱动——
  1. **图片槽位**：连线角色四视图、场景全局图、道具三视图（固定外观与空间）；
  2. **视频槽位**：连线 **2–30 秒**动作或运镜参考视频（系统自动注入 \`omni_reference_task_type: "reference"\`，防止被上游误判为视频编辑）；
  3. **音频槽位**：连线 **2–30 秒**角色音色干声（Seedance 2.5 默认开启原生音轨，且**原生音频与视频参考可以同请求并存**）；
  4. **提示词槽位（唯一必填）**：用清晰句式给每个参考源分工——「外观与场景严格遵循图 1/图 2，动作节奏与运镜参考视频，清晰说出中文台词……」。
- **出片前自检清单**：核对所有连线媒体有效、参考视频时长在 2–30 秒、参考音频时长在 2–30 秒、单镜时长 4–12 秒与动作/台词体量匹配，再一键提交生成。

![3.4 多模态参考：画布四槽位（图/视频/音/提示词）协同面板](/academy-media/ch3-video-gen.png)

> **说明**：一次接入角色场景参考图、2–30 秒动作视频与角色干声，自动声明 reference 模式

[video:3.4 多模态参考成品动态示范（雨夜廊道跟拍）](/academy-media/ch6-origin.mp4)

> **说明**：参考图锁外观、参考视频控轨迹、参考音频锁音色，稳定输出连续剧集主力成片

### 实战案例：四槽位多模态参考（图+视频+音+文）协同出片

同时在画布四槽位连线角色四视图、雨夜场景图、3.5 秒动作参考视频与角色干声样本，一键生成声画同步的连续剧情主力镜。

![参考图：四槽位多模态参考（图+视频+音+文）协同出片](/academy-media/ch1-assets-consistency.png)

[audio:参考音频：四槽位多模态参考（图+视频+音+文）协同出片](/academy-media/ch2-pos.mp3)

\`\`\`text
外观与场景严格遵循图1角色四视图与图2雨夜街头全局图，动作节奏与运镜速度参考视频，中景跟拍后缓慢推近，银灰短发女侦探停步侧眸低语：“游戏开始了。” 原生人声清晰突出，霓虹倒影随水波晃动
\`\`\`

> **实操提示**：提交前自检：参考视频 2–30 秒、参考音频 2–30 秒、单镜时长 4–12 秒，且提示词写清各参考源分工。

## 标准提示词示范

### 多模态雨夜街头综合示范提示词（角色 + 场景协同动态出片）

\`\`\`text
参考图1角色与图2雨夜街头场景，中景跟拍，银灰短发女侦探撑着透明雨伞快步穿过霓虹闪烁的积水石板路，突然停下脚步微侧过头看向画外右侧，发丝与风衣下摆被夜风吹起，地面水洼倒映青红霓虹光斑，细密雨丝飘落，镜头平稳跟随随后缓慢推近至半身，24fps 电影级光影质感
\`\`\`

> **使用建议**：作为本章综合范例，可直接复制到画布提示词槽位并连线对应角色与场景设定图。

### 图生视频（I2V）稳帧驱动提示词（基于已定稿关键帧让画面自然流动）

\`\`\`text
保持首帧构图与人物外观不变，镜头极缓慢向前推进，人物轻眨双眼后微微勾起嘴角，手中咖啡杯升起袅袅热气，窗外车流光斑缓慢流动，自然微风拂动发梢，画面稳定无抖动，电影级写实动态
\`\`\`

> **使用建议**：I2V 提示词重点写「动什么、怎么动」，不要重新描述与首帧冲突的外貌和背景。

### 多模态参考（图+视频+音+文）全链路提示词（跨镜连续剧情主力出片）

\`\`\`text
参考图1角色四视图、图2古旧地铁站场景图，复刻参考视频的转身回眸节奏与运镜速度，中景镜头随女侦探脚步平推后突然定格，她停步转身望向镜头低声说道：“你跟了我三站路了。” 顶灯冷白光微闪，空气浮尘可见，角色五官与风衣细节严格保持一致
\`\`\`

> **使用建议**：在画布四槽位分别接入：参考图（角色+场景）、参考视频（动作/运镜）、参考音频（音色）、本条提示词。

## 正例 vs 反例对比

### 正例：四要素齐备 + 明确动作起止 + 参考素材分工清晰

![正例示意：四要素齐备 + 明确动作起止 + 参考素材分工清晰](/academy-media/ch3-video-gen.png)

\`\`\`text
参考图1女侦探与图2雨巷，中景跟拍，她收起雨伞甩落水珠后推开木门走进暖光小店，镜头平滑跟进，细节稳定
\`\`\`

- **亮点**：起止动作连贯（收伞 → 甩水 → 推门），物理逻辑合理
- **亮点**：冷蓝雨夜到室内暖光的色温过渡自然电影感强
- **亮点**：参考图、参考音与提示词各司其职无冲突

> **正例解析**：单镜聚焦 1–2 个清晰连续动作，模型生成成功率最高。

### 反例：5 秒塞入 5 个大场景切换与互相打架的形容词

![反例对比：5 秒塞入 5 个大场景切换与互相打架的形容词](/academy-media/ch3-video-gen.png)

\`\`\`text
女孩在雨夜先跑步然后飞上屋顶打架接着瞬移到海边看日出最后大笑，唯美赛博古风水墨3D写实混合，超快节奏
\`\`\`

- **问题**：跨场景跳切导致画面融化、人物肢体扭曲
- **问题**：多种互相冲突的美术风格词导致画风闪烁崩坏
- **问题**：动作密度严重超载，5 秒内每个动作都只演了半截

> **反例剖析**：AI 视频擅长「单镜单一连续事件」，不适合在单条提示词里写整集剧情。
>
> **改进建议**：拆成多个独立分镜，每镜只保留 1 个场景、1 套画风和 1–2 个连贯动作。`,
  "ch-04-director-camera": `> **核心目标**：把「能动起来的静帧」升级为「有导演思维的影视段落」，用景别阶梯、运镜语法、无缝转场和克制特效讲好每一个情绪节拍。

## 4.1 景别体系

- **大远景 / 全景（EWS / WS）**：用于开场建立世界观、交代地理空间、时间天气与人物处境；全景可完整展示角色站位关系与大幅度武打走位。
- **中景 / 中近景（MS / MCU）**：双人对话、情绪交流与手部道具互动的主力景别，兼顾面部神态与上半身肢体语言。
- **特写 / 大特写（CU / ECU）**：留给情绪爆点与关键叙事线索（瞳孔骤缩、嘴角微颤、指尖轻敲、怀表停摆），切忌滥用导致观众丢失空间感。
- **景别剪辑组接法则**：相邻两镜尽量形成明确景别落差（如「全景建立 → 中近景对话 → 眼部特写」），避免两个近似中景硬切造成「跳轴/跳帧」不适感。

![4.1 景别体系：提示词透视样例画廊（全景/中景/特写模板）](/academy-media/ch4-camera-lens.png)

> **说明**：对比动作追逐、微距特写与国风航拍等不同景别模板，建立清晰景别落差防止跳轴

### 实战案例：全景建立 → 中近景对峙 → 瞳孔大特写三段景别组接

利用明确景别阶梯（WS → MCU → ECU）替代平庸中景硬切，先交代雨夜屋脊空间，再拉近情绪交锋并落点眼部微表情。

[audio:参考音频：全景建立 → 中近景对峙 → 瞳孔大特写三段景别组接](/academy-media/ch2-pos.mp3)

\`\`\`text
镜1大远景俯拍雨夜青瓦屋脊确立双人对峙站位；镜2中近景展现青衣剑客按剑蓄势与衣袂风动；镜3眼部大特写捕捉听见异响瞬间瞳孔骤缩与雨水滑落睫毛，景别阶梯分明无跳帧
\`\`\`

> **实操提示**：相邻两镜尽量跨越至少一个景别梯度，特写留给关键线索与情绪爆点。

## 4.2 镜头运动（推拉摇移跟）

- **推（Dolly In）**：机位缓慢向前逼近主体，持续收紧注意力，制造压迫感、顿悟时刻或高能台词前戏。
- **拉（Dolly Out）**：由局部细节缓缓后撤露出宏大环境，常用于表现孤独无助、危机浮现或喜剧反转揭晓。
- **摇（Pan / Tilt）**：机位原地水平横摇或垂直上下摇镜，用于顺着角色视线揭示画外目标、扫视宏伟建筑或切换同一空间内的两个人物。
- **移（Truck / Crab）**：摄影机沿轨道横向平行移动，借助前景遮挡物形成强视差纵深感，极具电影大片呼吸感。
- **跟（Tracking）+ 环绕（Orbit）**：跟拍与主角同速穿行增强临场代入感；90°/180° 环绕运镜配合低角度仰拍，适合拔剑、变身与终极对峙。
- **单镜主运镜铁律**：每条镜头**只保留 1 种主运镜方向与速度**，切忌同时堆叠「推近+拉远+360° 狂转+俯冲」导致摄影机抽搐晕眩。

![4.2 镜头运动：提示词透视参考视频运镜拆解面板](/academy-media/ch4-2-video-breakdown.png)

> **说明**：导入参考片一键拆解推拉摇移跟与环绕运镜节奏，确保每镜只守住 1 种主运镜方向

[video:4.2 镜头运动动态示范：单主运镜纵深推轨视差](/academy-media/ch6-origin.mp4)

> **说明**：展示单一稳定推轨/跟拍路线配合前景立柱产生的电影空间纵深张力

### 实战案例：参考片运镜拆解 + 低角度 90° 单主环绕运镜

先在提示词透视中拆解标杆动作片的摄影机路线，再在分镜中严格限定「低角度 90° 缓慢环绕」单一主运镜，彻底消除果冻抽搐感。

![参考图：参考片运镜拆解 + 低角度 90° 单主环绕运镜](/academy-media/ch4-camera-lens.png)

[audio:参考音频：参考片运镜拆解 + 低角度 90° 单主环绕运镜](/academy-media/ch2-pos.mp3)

\`\`\`text
低角度仰拍，摄影机以主角为圆心匀速执行 90 度缓慢环绕运镜，青衣剑客稳立雨夜屋脊中心，前景飞檐形成强烈视差掠过，镜头路线唯一平滑无多余推拉晃动，电影宽银幕构图
\`\`\`

> **实操提示**：每镜只保留 1 种主运镜方向与明确速度（缓慢/匀速/急停），切忌堆叠冲突运镜词。

## 4.3 经典导演转场技法

1. **遮挡转场（Wipe）**：利用前景人物、疾驰列车、立柱、飞鸟或挥剑剑身高速擦过镜头形成瞬间全黑/虚焦，顺滑切入下一时空。
2. **甩镜转场（Whip Pan）**：镜 A 尾段向右侧高速横甩带出强烈水平动态模糊，镜 B 开头从左侧高速甩入并稳稳急停定格，极适合快节奏喜剧与都市切场。
3. **匹配剪辑（Match Cut）**：利用几何形状或运动方向延续做诗意衔接——例如上一镜圆形古铜怀表特写旋转，下一镜无缝接高空满月或飞驰车轮。
4. **光影 / 粒子转场**：镜头推入刺眼逆光白场、燃起火焰或飘散花瓣雨，自然过渡至回忆片段、梦境或新章节。

![4.3 经典导演转场：视频剪辑入出点裁切与卡点拼接面板](/academy-media/ch4-3-video-edit.png)

> **说明**：精确设置镜尾入出点与倍速曲线，无缝衔接前景遮挡 Wipe、甩镜与匹配剪辑

### 实战案例：前景遮挡 Wipe 与甩镜 Whip Pan 双镜无缝转场

结合视频剪辑入出点精确截取镜尾高动态模糊帧，分别演示列车前景遮挡黑场切场与右甩接左甩急停转场。

![参考图：前景遮挡 Wipe 与甩镜 Whip Pan 双镜无缝转场](/academy-media/ch4-camera-lens.png)

[audio:参考音频：前景遮挡 Wipe 与甩镜 Whip Pan 双镜无缝转场](/academy-media/ch2-pos.mp3)

\`\`\`text
中景固定起幅，角色猛然抬头望向右侧，随后摄影机极速向右高速横甩产生强烈水平动态模糊，镜尾顺势借前景立柱瞬间全黑遮挡切入霓虹夜市并稳稳急停定格，转场干脆利落
\`\`\`

> **实操提示**：在提示词透视「视频剪辑」里把入出点裁在动态模糊峰值处，两镜拼接丝滑如院线大片。

## 4.4 动作与特效融合

- **先立动作骨架，再加特效点缀**：先用清晰的预备—发力—缓冲三段式动词写准人物动作（如「屈膝蓄力 → 踏碎积水腾空 → 挥剑斩落」），再叠加速度线、刀光与环境粒子反馈。
- **明确物理媒介与层级**：优先选用具象电影视觉元素——**丁达尔体积光、慢动作升格水滴、冷冽剑锋残影、漂浮火星、衣袂风动与浅景深虚化**，单镜只突出 **1–2 个主导特效**，防止全屏光污染淹没主角表情。
- **时长与卡点预留**：高燃动作 + 升格特效镜头建议给足 **6–8 秒**，剪辑时将拔剑出鞘、击中或遮挡瞬间精准落在背景音乐重拍与音效点上。

[video:4.4 动作与特效融合：预备-发力-缓冲骨架与克制视觉特效示范](/academy-media/ch6-origin.mp4)

> **说明**：先立清晰物理动作三段式骨架，再点缀 1–2 种主导电影粒子与逆光勾边

### 实战案例：雨夜拔剑 6 秒升格水滴、剑锋残影与重拍卡点

用「屈膝蓄力 → 踏水腾空 → 挥剑斩落」立住动作骨架，再克制叠加升格水珠与冷蓝剑锋残影，留足 6–8 秒配合音乐重拍。

![参考图 1：雨夜拔剑 6 秒升格水滴、剑锋残影与重拍卡点](/academy-media/ch4-camera-lens.png)

![参考图 2：雨夜拔剑 6 秒升格水滴、剑锋残影与重拍卡点](/academy-media/ch3-video-gen.png)

[audio:参考音频：雨夜拔剑 6 秒升格水滴、剑锋残影与重拍卡点](/academy-media/ch2-pos.mp3)

\`\`\`text
低角度跟拍，青年剑客屈膝蓄力后踏碎积水腾空跃起，长剑出鞘瞬间划出冷冽青蓝弧光残影，慢动作升格展现悬浮水滴反射远处灯火，戏剧性逆光勾边突出角色坚毅神情，绝无全屏光污染
\`\`\`

> **实操提示**：单镜只突出 1–2 个主导物理特效，确保主角表情与肢体动作始终是画面视觉中心。

## 标准提示词示范

### 决战环绕运镜 + 升格特效提示词（高燃打斗 / 高潮定格）

\`\`\`text
电影级动作分镜，低角度跟拍接 120 度环绕运镜，青年剑客踏碎积水飞身跃起，深色大氅猎猎翻飞，长剑出鞘瞬间划出冷冽青蓝弧光，慢动作升格展现四周飞溅的晶莹水珠与火星粒子，镜尾剑身高速擦过镜头前景形成自然遮挡转场，戏剧性逆光勾边，浅景深电影质感
\`\`\`

> **使用建议**：高燃镜头建议给 6–8 秒，给升格慢放与尾帧遮挡留足动作缓冲。

### 甩镜无缝转场双镜模板（快节奏场景切换 / 喜剧节奏）

\`\`\`text
中景固定起幅，角色猛然抬头望向右侧，随后摄影机极速向右高速横甩产生强烈水平动态模糊，画面顺势切入霓虹喧嚣的夜市街道并稳稳急停定格在摊位前的另一名角色身上，节奏干脆利落
\`\`\`

> **使用建议**：甩镜转场也可以拆成两镜（镜A尾右甩模糊 + 镜B头左甩急停），在时间线拼接更可控。

## 正例 vs 反例对比

### 正例：明确景别 + 单一主运镜 + 前景遮挡自然转场

![正例示意：明确景别 + 单一主运镜 + 前景遮挡自然转场](/academy-media/ch4-camera-lens.png)

\`\`\`text
中景缓慢推轨至眼部特写，角色听见异响瞳孔微缩，随后一列地铁呼啸擦过前景完成黑场遮挡转场，逆光轮廓清晰
\`\`\`

- **亮点**：景别从 MS 平滑过渡到 ECU，情绪递进精准
- **亮点**：运镜路线唯一且速度可控，画面无晕眩果冻效应
- **亮点**：前景列车天然充当转场遮罩，剪辑丝滑如院线大片

> **正例解析**：好导演用运镜服务情绪，用前景与动线自然衔接上下镜。

### 反例：同时堆叠 4 种冲突运镜 + 光污染特效

![反例对比：同时堆叠 4 种冲突运镜 + 光污染特效](/academy-media/ch4-camera-lens.png)

\`\`\`text
镜头一边推近一边拉远一边360度疯狂旋转同时俯冲航拍，满屏雷电火焰爆炸彩虹光效全开
\`\`\`

- **问题**：冲突运镜指令导致摄影机抽搐抖动，观众直接看晕
- **问题**：全屏光污染彻底淹没角色表情与主体动作
- **问题**：镜尾缺乏动线承接，切到下一镜生硬跳切

> **反例剖析**：运镜不是越多越高级，每镜守住「一个核心视觉动机」才能出大片质感。
>
> **改进建议**：每镜只保留 1 个主运镜方向，特效控制在主体周围作为视觉点缀。`,
  "ch-05-scriptwriting": `> **核心目标**：技术决定制作下限，剧本决定爆款上限。掌握**黄金 3 秒强钩子 + 反差喜剧台词 + 紧凑单集节拍**，写出天然适配 AI 漫剧视听化的高完播好剧本。

## 5.1 创意结构与强钩子

- **黄金 3 秒强钩子公式**：短视频与漫剧观众只有 2–3 秒耐心，绝对不要从「很久很久以前」讲背景，直接把人物扔进正在发生的**荒诞切片、极端反差或生死危机现场**（例：「满级仙尊周身金光结印，拉远一看竟在奶茶店用意念同时摇十二杯芋泥波波」）。
- **自带冲突的反差人设**：用「身份/外貌 × 行为/性格」的错位制造天然张力——高冷外形 × 抠门灵魂、绝世高手 × 职场菜鸟、硬核侦探 × 重度路痴，不用硬挠痒也能笑点频出。
- **一句话故事核检验**：动笔前用一句 30 字以内的话说清「**谁 + 迫切目标 + 荒诞阻碍 + 立刻要付出的代价**」，核不稳不进分镜。

![5.1 创意结构与强钩子：创意工作室对话孵化黄金 3 秒开局](/academy-media/ch5-1-creative-studio.png)

> **说明**：在创意会话中快速打磨一句话故事核与反差人设，把主角直接扔进荒诞或危机现场

### 实战案例：《仙尊的试用期》黄金 3 秒视觉反差钩子开局

摒弃「很久很久以前」旁白铺垫，用 30 字一句话故事核立住「满级仙尊 × 奶茶店试用期」错位反差，第 1 镜 3 秒内抓牢完播。

[audio:参考音频：《仙尊的试用期》黄金 3 秒视觉反差钩子开局](/academy-media/ch2-pos.mp3)

\`\`\`text
【镜1·5s】特写起幅：白衣仙尊双目微闭周身金光万丈、双手结印悬空，史诗配乐骤起——镜头快速拉远，原来他正用意念同时摇十二杯芋泥波波，店长探头怒喊：“新来的，少放冰，别超灵力指标！”
\`\`\`

> **实操提示**：动笔前先用一句话验证「谁 + 迫切目标 + 荒诞阻碍 + 立刻代价」，核心立不住绝不进分镜。

## 5.2 流畅搞笑台词写法

1. **短句口语化（去 AI 味 / 去翻译腔）**：删掉说教与书面解释词，把「我对此结果深感震惊并无法理解」改成「不是，这合理吗？！」，每句尽量压在 **18 字以内**，方便 5 秒镜头配音。
2. **预期违背（正经铺垫 → 突然拐弯）**：前两拍一本正经渲染史诗、悲壮或深情氛围，第三拍瞬间落回柴米油盐、扣工资或精准吐槽，反差越大越好笑。
3. **三拍喜剧法（Rule of Three）**：第一拍立规矩、第二拍强化预期、第三拍彻底打破规律抖包袱，是最稳的喜剧节奏公式。
4. **画面替台词说话**：能用角色瞪大眼睛、悄悄后退半步、偷藏零食演出来的戏，绝不写成旁白念出来；写完后务必出声通读一遍，拗口句子立刻重写。

![5.2 流畅搞笑台词：Bot 协作多智能体去 AI 味台词润色](/academy-media/ch5-script-bots.png)

> **说明**：调用全能专家与自定义编剧 Bot，按三拍喜剧法与预期违背把书面初稿改写成鲜活短句

[audio:5.2 搞笑台词口语节奏示范（18 字内短句试听）](/academy-media/ch2-pos.mp3)

> **说明**：出声通读检验停顿与包袱落点，确保每句台词自然顺口且贴合 5 秒镜头配音

### 实战案例：三拍喜剧法与预期违背神吐槽台词润色

利用全能专家与多 Bot 协作把 45 字书面说教改写成 3 拍节奏短句，每句严控 18 字以内并由表情动作替旁白说话。

![案例示意图：三拍喜剧法与预期违背神吐槽台词润色](/academy-media/ch5-script-bots.png)

\`\`\`text
中景，仙尊面无表情单指轻点封口机，机器瞬间发出佛光嗡鸣自动封好二十杯奶茶；店长瞪大眼睛手中扫把啪嗒落地，急促吐槽：“不是，这合理吗？我电费刚交完啊！” 喜剧夸张光效与清脆音效卡点
\`\`\`

> **实操提示**：写完台词一定大声念一遍，凡是像作文或说明书的句子立刻砍掉连接词重写。

## 5.3 情节完善与分集节拍

- **60–90 秒爆款单集四段式节奏表**：
  - **0–5 秒（视觉钩子）**：抛出核心矛盾或爆笑反差画面，第一时间锁住完播；
  - **5–25 秒（误会 / 冲突升级）**：主角尝试化解危机，结果弄巧成拙或被新角色打断，局势雪上加霜；
  - **25–50 秒（反转 / 高潮爆发）**：亮出底牌、奇招破局或身份意外曝光，把爽感或笑点推到峰值；
  - **50–65 秒（尾钩 / 回调卡点）**：回调开头埋下的伏笔或笑点，并在最后 2 秒抛出下一集新悬念。
- **落地为可拍摄分镜表**：按「**镜号 ｜ 时长（4–8s）｜ 景别与画面动作 ｜ 逐字台词 ｜ 音效/笑点备注**」拆解全集，在平台创意会话打磨完成后，一键提交落入分镜画布即可直接进入出片阶段。

![5.3 情节完善与分集节拍：项目概览集数、镜数与总时长管控](/academy-media/ch5-3-project-overview.png)

> **说明**：按 60–90 秒四段式节奏管控全集镜数与时长，一键核对缺首帧镜头并落入画布

### 实战案例：60 秒四段式爆款单集拆解为 8 镜可拍分镜表

按「0–5s 钩子 → 5–25s 误会升级 → 25–50s 奇招破局 → 50–65s 回调尾钩」拆出 8 镜时长与台词表，在项目概览追踪进度并提交画布。

![参考图：60 秒四段式爆款单集拆解为 8 镜可拍分镜表](/academy-media/ch3-1-storyboard-hub.png)

[audio:参考音频：60 秒四段式爆款单集拆解为 8 镜可拍分镜表](/academy-media/ch2-pos.mp3)

\`\`\`text
按【镜号｜时长(4-8s)｜景别与画面动作｜逐字台词(10-20字)｜音效/笑点备注】输出 8 镜 60 秒完整单集分镜表，结尾第 8 镜回调开篇「灵力指标」伏笔并在最后 2 秒抛出暗访宗门长老推门进店的新悬念
\`\`\`

> **实操提示**：在创意会话确认四段式节奏表后，通过分镜提交把镜号、时长和逐字台词一次性落入画布。

## 标准提示词示范

### 爆款反差喜剧短剧剧本生成提示词（从脑洞创意直接生成可拍摄分镜剧本）

\`\`\`text
你是一名拥有多部千万播放作品的 AI 漫剧金牌编剧。请围绕【高冷满级仙尊下山打工却被奶茶店店长当成实习生狂催摇奶茶】的设定，创作一集 60 秒喜剧漫剧剧本。要求：1）前 3 秒必须有强视觉反差钩子；2）台词高度口语化、短句有力、拒绝说教和 AI 翻译腔，至少埋入 3 个预期违背笑点；3）按【镜号｜时长(4-8s)｜景别与画面动作｜角色台词｜音效/笑点备注】输出，确保每镜台词 10-22 字可直接投入分镜出片；4）结尾留下一集强悬念卡点。
\`\`\`

> **使用建议**：把【】里的核心反差设定替换成你的题材，即可快速批量孵化高质量单集大纲与镜表。

### 台词「去 AI 味 + 喜剧润色」专用提示词（把生硬书面初稿改造成鲜活对白）

\`\`\`text
请扮演资深喜剧台词导演，把下面这段初稿台词改写得更口语、更像真人脱口而出且更有节奏感：1）删掉所有解释性废话和书面连接词；2）每个角色保持鲜明口癖；3）把平淡陈述句改为带情绪潜台词的反问或神吐槽；4）每句严格控制在 18 字以内，方便 5 秒镜头配音。初稿如下：【粘贴原台词】
\`\`\`

> **使用建议**：写完分镜台词后务必大声读一遍，凡是念着拗口或像说明书的句子立刻用此词重修。

## 正例 vs 反例对比

### 正例：视觉先行 + 预期违背神吐槽 + 精准卡点

![正例示意：视觉先行 + 预期违背神吐槽 + 精准卡点](/academy-media/ch5-script-bots.png)

\`\`\`text
【镜1·5s】特写：白衣仙尊周身金光万丈，双手结印悬空——镜头拉远，原来他在用意念同时摇十二杯芋泥波波。店长探头：“新来的，少放冰，别超灵力指标！”
\`\`\`

- **亮点**：开篇 3 秒用「金光结印 vs 摇奶茶」极强画面反差抓住注意力
- **亮点**：台词仅 14 字，一句「别超灵力指标」把世界观和笑点一次立住
- **亮点**：画面动作清晰可见，直接就能转成 AI 分镜提示词

> **正例解析**：好漫剧剧本天然为镜头服务：字少、梗密、画面感强。

### 反例：全篇旁白流水账 + 书面说教台词

![反例对比：全篇旁白流水账 + 书面说教台词](/academy-media/ch5-script-bots.png)

\`\`\`text
旁白：“在一个古老的大陆上，仙尊修为达到了顶峰，因为缺少盘缠，他决定去一家名为甜蜜时光的饮品店寻找工作，他心里感到非常无奈和有趣……”
\`\`\`

- **问题**：前 10 秒全是枯燥背景介绍，观众 2 秒内直接划走
- **问题**：全靠旁白总结心理活动，画面完全不知道该拍什么
- **问题**：台词像小学生作文，毫无喜剧节奏和角色个性

> **反例剖析**：漫剧不是有声小说，切忌用长篇旁白代替冲突与表演。
>
> **改进建议**：直接把人物扔进正在发生的尴尬/危机现场，用动作和短平快对白带出背景。`,
  "ch-06-depth-motion-ref": `> **核心目标**：纯靠文字很难精确控制武术连招、街舞卡点或复杂表演走位。通过**「原视频采集 → 深度捕捉抽离纯动作骨架 → 多模态反哺驱动原创角色」**，实现零穿模复刻真人级流畅动态。

## 6.1 线上 / 抖音参考视频采集（DKT / yt-dlp）

- **平台一键采集入库**：在素材库「导入/下载视频」入口粘贴抖音或主流线上视频链接，平台内置 **DKT / \`yt-dlp\`** 自动解析并拉取高清无水印原视频存入项目素材库。
- **参考原片 3 大选片红线**：
  1. **时长严格 2–30 秒**（最佳 **4–12 秒**，对应单镜完整连招或一段舞步；短于 2 秒或超 30 秒会触发本地与上游时长拦截）；
  2. **一镜到底、无频繁快切**（混剪 MV 频繁跳切会导致深度场剧烈闪烁崩坏）；
  3. **单主体轮廓清晰、无前景路人大幅遮挡**，机位稳定且肢体动作舒展。
- **网络异常兜底方案**：抓取抖音 CDN 若偶遇网络层 SNI 阻断，可切换网络（如热点）或直接将本地录制/下载的动作原片上传至素材库，无缝衔接后续深度捕捉流程。

![6.1 参考视频采集：素材库视频导入与 DKT / yt-dlp 下载入口](/academy-media/ch6-1-video-import.png)

> **说明**：粘贴抖音/线上链接一键下载或本地上传 2–30 秒一镜到底动作原片进入视频库

[video:6.1 选片示范：符合 2–30 秒单主体标准的动作参考原视频](/academy-media/ch6-origin.mp4)

> **说明**：镜头稳定、无频繁跳切、主体轮廓清晰，为高质量深度捕捉打下基础

### 实战案例：抖音动作原片 DKT / yt-dlp 一键采集与 3 红线选片

演示如何在素材库「视频」Tab 通过链接解析或本地上传动作原片，按 2–30 秒、一镜到底、无前景遮挡 3 条红线筛选优质参考源。

[audio:参考音频：抖音动作原片 DKT / yt-dlp 一键采集与 3 红线选片](/academy-media/ch2-pos.mp3)

\`\`\`text
从素材库导入 5 秒一镜到底单人武术收剑原视频（机位平稳、主体完整居中、无混剪跳切），校验时长在 2–30 秒区间内准备进入深度捕捉阶段
\`\`\`

> **实操提示**：下载抖音外链若偶遇网络 SNI 干扰，可切换热点或直接上传本地录制原片走同一流水线。

## 6.2 深度捕捉（Depth Anything V2 保留动作）

- **一键提取深度 / 白模动作视频**：在素材库选中已入库的原视频，点击 **「深度捕捉」**，系统调用 **Depth Anything V2** 逐帧估算场景与人物深度，生成纯净的灰度/白模深度参考视频。
- **为什么要做深度剥离**：直接拿真人原视频做参考，极易把原片里的真人脸、现实服装和杂乱背景「串色」带进漫剧成片；经过深度捕捉后，**原片外观纹理被彻底剥离**，只保留精准的三维空间层次、肢体运动轨迹与真实摄影机呼吸感。
- **质检与裁切技巧**：若原片超过 12 秒，先截取动作最精彩的 5–8 秒核心片段再跑深度捕捉；预览生成的深度视频，确认主角剪影边界锐利、前后景深层次分明即可进入下一步。

![6.2 深度捕捉：Depth Anything V2 双屏逐帧对比面板](/academy-media/ch6-depth-capture.png)

> **说明**：本地 Gradio 实时连通，支持上传 MP4 一键推理并同步播放原片与深度视频对比

[video:6.2 深度捕捉产物：Depth Anything V2 纯净深度动作视频](/academy-media/ch6-depth.mp4)

> **说明**：彻底剥离原片真人脸、现实服装与背景纹理，只保留三维空间层次与肢体轨迹

### 实战案例：原片裁切 5 秒核心段跑 Depth Anything V2 双屏质检

将入库原片裁出最精彩的 5 秒动作段送入素材库「深度捕捉」，通过双屏同步播放核对主体剪影边缘锐度与前后景深层次。

[audio:参考音频：原片裁切 5 秒核心段跑 Depth Anything V2 双屏质检](/academy-media/ch2-pos.mp3)

\`\`\`text
使用 Depth Anything V2 对 5 秒核心动作原片执行逐帧深度估计，双屏同步检查主角转身肢体轮廓清晰无闪烁，彻底剥离原片人物长相与杂乱现实背景
\`\`\`

> **实操提示**：原片超过 12 秒时先截取核心 5–8 秒动作段再跑深度捕捉，推理更快且单镜动作精度最高。

## 6.3 深度动作视频反哺生成

- **画布四槽位协同连线**：
  - **视频槽位**：连线刚生成的**深度动作参考视频**（平台自动为 Seedance 2.5 声明 \`omni_reference_task_type: "reference"\`，确保走参考模式而非视频编辑模式）；
  - **图片槽位**：连线目标原创角色的**四视图** + 目标**场景全局图**；
  - **音频槽位（可选）**：如本镜带角色台词，同步连线该角色的音色干声样本。
- **反哺提示词必写分工声明**：明确告知模型「**严格复刻参考视频中的肢体动作轨迹、节奏与运镜，将主体完全替换为图 1 角色，置于图 2 场景中，去除灰白深度图质感，渲染为真实光影与布料物理动态**」。
- **动作适配要点**：若角色服装有长裙、披风或长发，在提示词中补充「衣摆与发丝随转身动作自然飘动」，让二次元/古风服饰的次级物理动态与深度骨架自然融为一体。

[video:6.3 深度视频反哺生成：保留动作骨架驱动原创角色动态](/academy-media/ch6-depth.mp4)

> **说明**：将深度视频连线画布视频槽位，自动声明 reference 模式并结合角色四视图渲染成片

![6.3 深度反哺连线：画布四槽位视频+图片+音频协同出片界面](/academy-media/ch3-video-gen.png)

> **说明**：视频槽位放深度动作参考、图片槽位连角色与场景图、提示词明确去除灰白深度质感

### 实战案例：深度动作视频 + 角色四视图 + 竹林图反哺高燃出片

画布视频槽位连线深度视频（自动注入 omni_reference_task_type: reference），图片槽位连角色与竹林图，提示词声明彻底去除灰白深度感并补足衣摆物理动态。

![参考图 1：深度动作视频 + 角色四视图 + 竹林图反哺高燃出片](/academy-media/ch6-depth-capture.png)

![参考图 2：深度动作视频 + 角色四视图 + 竹林图反哺高燃出片](/academy-media/ch1-assets-consistency.png)

[audio:参考音频：深度动作视频 + 角色四视图 + 竹林图反哺高燃出片](/academy-media/ch2-pos.mp3)

\`\`\`text
严格复刻参考深度视频的拔剑转身与收势轨迹、节奏和运镜，将主体完全替换为图1青衣剑客并置于图2薄雾晨光竹林中，彻底去除灰白深度图质感，渲染为真实布料物理动态与竹叶随剑气飘落的电影光影
\`\`\`

> **实操提示**：反哺提示词必写「去除灰白深度图质感」及「长发/衣摆随动作自然飘动」，防止把深度灰模画进成片。

## 标准提示词示范

### 深度/白模动作参考驱动角色出片提示词（复刻武打 / 舞蹈 / 复杂表演走位）

\`\`\`text
严格参考视频中的人物动作节奏、肢体轨迹与摄影机运镜，将画面主体替换为图1银灰短发穿深青立领风衣的女侦探，置身于图2雨夜霓虹天台场景中；动作流畅自然、衣摆随转身踢腿动作真实飘动，人物五官与服装细节严格保持图1一致，电影级雨夜逆光与湿润反光地面质感
\`\`\`

> **使用建议**：一定要写清「参考动作与运镜，外观与场景以参考图为准」，避免模型把灰白深度质感画进成片。

### 节奏舞蹈 / 偶像演出动作迁移提示词（抖音热门舞步迁移到原创二次元角色）

\`\`\`text
完全遵循参考视频的舞蹈节拍、手势细节与镜头推进节奏，主角为图1活力少女角色，身处图2赛博荧光舞台中央，舞台追光随动作扫过，裙摆与双马尾自然随舞姿甩动，表情自信灵动，全程不崩脸不丢手
\`\`\`

> **使用建议**：如原视频超过 12 秒，先裁切出核心 5–8 秒动作段再做深度捕捉，单镜精度最高。

## 正例 vs 反例对比

### 正例：单人一镜到底原片 → 深度捕捉 → 精准替换二次元主角

[video:正例演示：单人一镜到底原片 → 深度捕捉 → 精准替换二次元主角](/academy-media/ch6-depth.mp4)

\`\`\`text
参考深度视频的回旋踢轨迹与运镜，替换为图1武侠主角在图2竹林雨夜中施展凌厉招式，衣袂翻飞
\`\`\`

- **亮点**：复杂转身与重心转移零扭曲，手脚数量与透视完全正确
- **亮点**：完全保留图 1 角色颜值与服装，不被原视频真人长相污染
- **亮点**：镜头运动与动作节奏天然带实拍呼吸感

> **正例解析**：好的深度参考源（稳镜头 + 清晰单主体 + 合适时长）是高难度动作戏成功的 80%。

### 反例：直接用含原片纹理或快剪杂乱视频做参考，导致外观串色与深度闪烁

[video:反例演示：直接用含原片纹理或快剪杂乱视频做参考，导致外观串色与深度闪烁](/academy-media/ch6-origin.mp4)

\`\`\`text
参考视频动作让角色跳舞
\`\`\`

- **问题**：原视频频繁跳切导致深度图剧烈闪烁，成片画面崩坏闪屏
- **问题**：前景多人穿梭遮挡主角，模型无法分辨该跟随谁的动作
- **问题**：视频短于 2 秒或超 30 秒直接触发上游参考视频时长校验拦截

> **反例剖析**：快剪混剪、多人重叠或未做深度剥离会干扰目标角色外观与连续深度场。
>
> **改进建议**：选用 2–30 秒无剪辑跳切、主体突出的干净单镜头原片再执行深度捕捉。`,
  "ch-07-scene-3d-director": `> **核心目标**：用「场景三维」内置的 **113 件真实 PBR 室内家具与硬装建筑面**，像专业室内设计师一样快速搭建完整、比例精准的 3D 样板间，再通过导演台多机位取景驱动高精出图与连贯视频——彻底消灭**房间陈设瞬移、家具比例失调与正反打越轴**。

## 7.1 室内装修素材库选件与复用

- **善用内置 113 件布景家具库**：打开项目「素材 → 场景三维 → 新建三维场景」，在左侧「素材库 → 三维素材」切到 **「布景家具」**，内置 Poly Haven 写实 PBR 模型与 Grab3D 轻量家具补库，支持关键词搜索和 **12 大室内功能分组筛选**（沙发椅凳、床与卧室、桌、柜与收纳、软装、装饰、绿植、灯具、厨房、卫浴、洗衣等）。
- **按主次清单先选件、后细化**：做客厅/卧室/书房室内装修时，先用「加入」或「存素材」收齐三大层级资产，避免一开始就堆砌零碎小摆件：
  1. **核心锚点大件（定风格与动线）**：如经典真皮三人主沙发、大理石圆形茶几、现代原木电视柜；
  2. **功能围合与收纳件（补层次与实用性）**：如中古真皮休闲单人椅 + 真皮脚凳坐墩、现代实木扶手单椅、实木沙发边几、原木展示书架、钢木抽屉收纳高柜；
  3. **生活氛围软装件（提高级感）**：如窗边复古手冲咖啡推车、落地灯与陶瓷台灯、极简装饰挂画与羊毛地毯。
- **跨集与跨镜头资产复用**：点击「存素材」将选好的高精家具沉淀到项目 GLB 素材库，后续在同一套住宅里扩建餐厅、卧室或拍摄不同集数时，直接从「项目」标签秒级复用，整季家装风格与真实米制尺寸（1:1 真实人机比例）始终统一。

![7.1 室内装修素材库选件：布景家具 113 件与 12 大室内分类筛选](/academy-media/ch7-1-studio3d-assets.png)

> **说明**：在「布景家具 113」中按沙发椅凳、桌、柜与收纳、软装、灯具等 12 个分类快速筛选，一键「加入」场景或「存素材」长期复用

### 实战案例：现代原木客厅 10 件核心 PBR 家具选件与风格统一

以「现代原木轻奢客厅」为例，在布景家具库中按「沙发椅凳 / 桌 / 柜与收纳」筛选并依次导入三人主沙发、大理石圆茶几、中古休闲单椅配脚凳、现代实木扶手椅、原木电视柜、展示书架、钢木高斗柜与手冲咖啡车，锁定胡桃木 + 真皮 + 暖灰奶油统一材质基调。

[audio:参考音频：现代原木客厅 10 件核心 PBR 家具选件与风格统一](/academy-media/ch2-pos.mp3)

\`\`\`text
室内装修 3D 选件规范：以现代原木轻奢风为基调，优先选用同色系实木/胡桃木与深棕/黑色真皮 PBR 家具（三人沙发、大理石圆茶几、中古单人椅配脚凳、实木扶手椅、原木电视柜、展示书架、钢木高斗柜、手冲咖啡车），全套保持 1:1 真实米制尺寸存入项目复用
\`\`\`

> **实操提示**：选件时先定「主色调 + 两种核心材质（如胡桃木 + 深色真皮）」，切忌把中式红木、赛博霓虹和欧式雕花混装在同一间房里。

## 7.2 室内空间布局与家具软装摆放

- **先搭硬装空间骨架（墙、地、窗、护墙）**：在「② 编排」中先用硬装面确立房间长宽高与采光方向——例如搭建 **6.8m × 5.4m 温润橡木实木地板**、**奶油白沙发背景墙**与**西侧极窄大落地窗**，在背景墙加设浅胡桃木护墙板、5 根原木格栅竖条与双幅莫兰迪装饰画，底部配深胡桃踢脚线；同时**留出南侧与东侧敞开不封墙**，方便后续导演机位自由取景不被遮挡。
- **遵循「围合会客 + 清晰动线」家具摆放法则**：
  - **视觉中心锚定**：以 **3.7m × 2.6m 暖灰卡其羊毛地毯**圈定客厅核心会客区，三人主沙发背靠北侧格栅墙，正前方居中摆大理石圆形茶几（留出 45–55cm 舒适通行间距）；
  - **三角围合构图**：西侧落地窗前斜角摆放中古真皮休闲单人椅 + 软包脚凳，东侧对称放现代实木扶手单椅，形成自然交流的半围合会客区；
  - **靠墙收纳与功能分区**：北墙左右两端分别贴墙摆钢木抽屉高柜与原木展示书架，南侧对向置入现代原木电视柜，落地窗南角放置复古手冲咖啡推车，形成「会客 + 影音 + 窗边咖啡角」三区动线。
- **用 Gizmo 与软装灯光收尾**：在「编排」对象列表点选任意家具即可调出 3D 位移/旋转 Gizmo 精细贴地防穿模，最后补上沙发左侧黄铜落地灯、右侧边几陶瓷台灯与茶几胡桃木托盘/精装画册，让空间既有建筑秩序又有真实生活烟火气。

![7.2 室内空间布局与软装搭配：硬装墙地窗与真实 PBR 家具 Gizmo 编排](/academy-media/ch7-studio3d.png)

> **说明**：在「② 编排」中组合硬装墙地窗与 10 件真实 PBR 家具，选中核心家具（如主沙发）用 Gizmo 精调位置朝向与围合间距，零穿模零漂浮

### 实战案例：6.8m × 5.4m 现代原木客厅硬装围合与软装层次编排

采用 L 型双面敞开硬装（北侧胡桃木格栅护墙 + 西侧大落地窗），在暖灰羊毛地毯上以「主沙发 + 圆茶几 + 中古单椅/脚凳 + 实木扶手椅」构建三角围合会客区，并用落地灯、台灯与茶几托盘画册点亮软装层次。

![参考图：6.8m × 5.4m 现代原木客厅硬装围合与软装层次编排](/academy-media/ch7-1-studio3d-assets.png)

[audio:参考音频：6.8m × 5.4m 现代原木客厅硬装围合与软装层次编排](/academy-media/ch2-pos.mp3)

\`\`\`text
严格遵循图1场景三维编排视图的室内装修布局：北墙为奶油白乳胶漆配浅胡桃木护墙板、右侧竖向木格栅与双幅莫兰迪装饰画，西墙为极窄深灰框晴日大落地窗；暖灰羊毛地毯居中摆放经典真皮三人主沙发、大理石圆茶几、中古休闲单椅与脚凳、现代实木扶手椅，两侧配实木边几台灯、落地灯、原木书架、钢木高斗柜、现代原木电视柜与窗边手冲咖啡车，全部家具严格贴地无穿模
\`\`\`

> **实操提示**：拍室内 3D 场景务必只封相机面向的 2 面背景墙，留出背后 2 面敞开，这样广角拉远取景时绝不会被墙体挡住镜头。

## 7.3 室内多机位导演台取景与出图参考

- **预调预览环境与多机位书签**：切到 **「③ 分镜」**，先调节**环境光与主光强度**预演室内明暗层次（建议环境光 0.9–1.05、主光 0.85–0.95 防止浅色墙面过曝），再通过方位、仰角、距离与目标点滑杆（或鼠标拖曳）一次存好 **4 组室内标准机位书签**：
  1. **机位 1 · 客厅 24mm 广角全景**：交代整体硬装拓扑、落地窗采光与全部功能分区；
  2. **机位 2 · 沙发会客区 50mm 平视中景**：模拟真人坐姿/站姿视线高度（约 0.85–1.1m），左右单椅做自然前景纵深，适合双人对话或家居展示主图；
  3. **机位 3 · 落地窗休闲单椅 85mm 特写**：聚焦窗边单椅、脚凳与复古咖啡车局部光影，拍氛围感特写与慢推空镜；
  4. **机位 4 · 室内空间动线俯视全景**：鸟瞰核对家具间距、通行走廊与动线合理性。
- **纯净视口截图 → 参考生图（照片级精装效果图）**：截图前先在「编排」里点击**「取消选中」**消除 Gizmo 坐标轴，再点右上角 **「视口截图」**导出多张机位参考图；接入生图模型时明确声明「**严格忠于图 1 三维机位的室内空间结构、门窗方位与每件家具位置比例，完全去除三维预览平光感，渲染为自然窗光漫反射、真实木纹皮革纹理与温暖柔和室内氛围光的建筑摄影级实拍效果图**」。
- **多机位参考生视频（零穿帮室内漫游与剧情戏）**：既可将定稿的高精装修效果图走图生视频（\`ratio: adaptive\`）生成缓慢推轨的室内空镜漫游，也可在分镜画布将「室内 3D 机位图 + 角色四视图 + 角色音色」连入四槽位，无论切全景、平视中景还是窗边反打，落地窗、挂画、书架与沙发位置 100% 严丝合缝。

![7.3 室内多机位导演台取景：灯光预览、视角滑杆与 4 机位书签参考](/academy-media/ch7-3-studio3d-camera.png)

> **说明**：在「③ 分镜」中消除 Gizmo 后切换 4 组已保存室内机位书签（全景 / 50mm 平视中景 / 85mm 窗边特写 / 动线俯视），一键「视口截图」或导出分镜说明驱动出图与出片

[video:7.3 室内空间纵深参考生视频示范：多机位零穿帮连贯出片](/academy-media/ch6-depth.mp4)

> **说明**：基于同一套室内 3D 场景的空间纵深与多机位参考图驱动动态出片，跨镜头门窗与家具拓扑 100% 稳定自洽

### 实战案例：现代原木客厅 4 机位书签一键取景 → 建筑摄影级效果图与慢推视频

在「③ 分镜」保存 24mm 广角全景、50mm 沙发会客平视中景、85mm 落地窗特写与俯视动线 4 个书签，取消选中 Gizmo 后导出纯净机位图，接入参考生图与图生视频产出整套风格统一的室内装修成片。

![参考图：现代原木客厅 4 机位书签一键取景 → 建筑摄影级效果图与慢推视频](/academy-media/ch7-studio3d.png)

[audio:参考音频：现代原木客厅 4 机位书签一键取景 → 建筑摄影级效果图与慢推视频](/academy-media/ch2-pos.mp3)

\`\`\`text
严格依据图1场景三维 50mm 平视中景机位图的室内透视、家具摆位与遮挡比例，将画面渲染为《安邸 AD》杂志级现代原木轻奢客厅实景摄影：保留北墙浅胡桃木护墙板、木格栅与双幅莫兰迪装饰画，右侧落地窗透入柔和午后自然斜阳在羊毛地毯与橡木地板投下细腻柔影，深棕真皮三人沙发、大理石圆茶几、中古单人椅与边几暖光台灯材质真实细腻，完全去除 3D 预览平光与塑料感，镜头极缓慢向前平推
\`\`\`

> **实操提示**：导出导演台参考图前务必先点「取消选中」隐藏 Gizmo 坐标轴，避免把红绿蓝三色箭头带进生图/生视频参考里。

## 标准提示词示范

### 3D 室内装修机位图 → 建筑摄影级实拍效果图提示词（锁定户型与全部家具位置）

\`\`\`text
严格遵循图1场景三维室内装修机位参考图的空间透视、硬装结构与每一件家具的准确位置比例，完全去除 3D 预览软件平光感，渲染为高端建筑室内实景摄影作品：温润人字拼橡木地板搭配细腻纹理暖灰羊毛地毯，北侧奶油白墙面配浅胡桃木护墙板、竖向木格栅与两幅极简抽象挂画，深色真皮切斯特菲尔德三人沙发居中，前方大理石圆形茶几摆放胡桃木托盘与画册，左侧现代实木扶手椅、右侧中古棕色真皮休闲椅与脚凳围合自然，右侧大落地窗洒入柔和晴日自然光并与落地灯、台灯暖光交织，全局光照与接触阴影真实细腻，35mm 移轴建筑镜头，8K 超清
\`\`\`

> **使用建议**：同一客厅导出 4 张不同机位截图，共用这段核心材质词、仅微调镜头焦段（24mm 广角 / 50mm 平视 / 85mm 局部），即可一次性生成整套零穿帮样板间实景组图。

### 室内样板间 + 角色多机位剧情视频提示词（把装修好的 3D 房间变成漫剧实拍片场）

\`\`\`text
严格依据图1现代原木客厅三维 50mm 平视机位图的家具布局与纵深比例，将图2银灰短发女侦探置于经典真皮三人沙发中央坐姿倾身翻阅茶几上的卷宗，窗外午后自然光线斜照在羊毛地毯与大理石茶几表面，背景木格栅、双幅莫兰迪挂画、原木展示书架与钢木高斗柜方位严格保持一致，镜头平稳极缓推轨靠近人物，真实布料皮革质感与电影级浅景深，无任何三维软件渲染痕迹
\`\`\`

> **使用建议**：先搭好 3D 室内装修场景再放角色演戏，后续所有正反打与过肩镜头都在同一间房里取景，观众代入感瞬间拉满。

## 正例 vs 反例对比

### 正例：先用内置 113 件家具搭完整 3D 客厅，再导出纯净多机位参考图渲染

![正例示意：先用内置 113 件家具搭完整 3D 客厅，再导出纯净多机位参考图渲染](/academy-media/ch7-3-studio3d-camera.png)

\`\`\`text
严格遵循图1 50mm 平视室内机位布局与家具比例，去除 3D 平光感，渲染为午后自然窗光与暖光台灯交织的现代原木客厅实景大片
\`\`\`

- **亮点**：4 个机位切换时落地窗、木格栅、挂画、沙发、茶几与咖啡车位置毫厘不差
- **亮点**：家具全部源自内置 1:1 真实米制 PBR 资产，沙发座高、茶几高度与书架比例天然协调
- **亮点**：截图前已隐藏 Gizmo 坐标轴，且提示词明确声明材质升级与自然光影，成片媲美实景摄影

> **正例解析**：用现有 3D 家具先锁死「户型硬装 + 家具动线 + 机位透视」，再交给 AI 模型渲染材质与光影，是效率最高、可控性最强的室内出片法。

### 反例：单凭纯文字描述整间客厅，或带着 Gizmo 与杂乱比例直接喂图

![反例对比：单凭纯文字描述整间客厅，或带着 Gizmo 与杂乱比例直接喂图](/academy-media/ch7-studio3d.png)

\`\`\`text
帮我生成一个好看的客厅装修图，有沙发茶几书架落地窗，按这张 3D 截图原样做个视频
\`\`\`

- **问题**：纯文字无法锁死多视角拓扑：第一镜落地窗在右边，切到反打镜头落地窗消失变成书柜
- **问题**：带 Gizmo 三色坐标轴截图且未声明「去除 3D 预览平光感」，成片出现漂浮彩环或廉价塑料建模感
- **问题**：随意混搭不同风格与失调缩放比例的家具，茶几比沙发高、门窗撞进衣柜里

> **反例剖析**：3D 场景的核心价值在于「真实尺度、清晰动线与纯净多机位参考」，切忌跳过选件统一与材质光影声明。
>
> **改进建议**：在「布景家具 113」按同风格筛选核心家具，L 型敞开布硬装并存好 4 组机位，隐藏 Gizmo 截图后配合材质光影词出图出片。`,
}

/** 上一版（v8 单源 Markdown：已去除标准提示词/正反例区块，第 3 章尚无 4 段 ch3-*.mp4、第 4 章仍含静态截图）默认章节正文指纹 */
export const LEGACY_V8_SINGLE_SOURCE_CHAPTER_CONTENT_MD = {
  "ch-03-video-pipeline": `> **核心目标**：不同镜头用对生成链路，既省积分又稳画质——**定美术用文生图、探氛围用文生视频、保构图用图生视频、保角色/动作/音色用多模态参考**。

## 3.1 文生图（定调首帧）

- **为什么先跑文生图**：图片抽卡成本远低于视频。先用文生图快速验证**画风、构图比例、光影色温与角色关键姿势**，选出最满意的定稿静帧后再进入动态生成，能成倍降低废片率。
- **定调首帧四要素**：写清**美术风格 + 主体姿态与表情 + 场景纵深与主辅光 + 镜头景别与焦段**，避免混搭互相冲突的画风词（如同时写「水墨平涂」和「虚幻5写实 3D」）。
- **服务后续动态的构图预留**：若首帧准备用于图生视频，记得给人物动作方向留出**运动空间（视线前方或迈步方向留白）**，不要把人物紧紧贴在画框边缘。

![3.1 文生图定调首帧：分集工作台缺首帧定位与定妆入口](/academy-media/ch3-1-storyboard-hub.png)

> **说明**：先在分集工作台识别缺首帧镜头，低成本文生图抽卡锁死画风、光影与运动留白空间

### 实战案例：文生图四要素定调雨夜首帧并预留迈步空间

先用文生图抽卡确定新国风赛博画风与雨夜冷暖布光，特意在人物视线右侧留出 1/3 运动空间，为后续图生视频打好构图基础。

![参考图：文生图四要素定调雨夜首帧并预留迈步空间](/academy-media/ch1-2-scene-assets.png)

[audio:参考音频：文生图四要素定调雨夜首帧并预留迈步空间](/academy-media/ch2-pos.mp3)

\`\`\`text
新国风电影写实摄影，35mm 镜头中景构图，银灰短发女侦探立于雨夜积水巷口左侧三分线处，撑透明雨伞微侧身望向右侧留白方向，深青风衣泛湿润微光，远处暖黄霓虹招牌散景虚化，无冲突画风词，8K 关键帧
\`\`\`

> **实操提示**：图片抽卡成本远低于视频，务必先用文生图敲定画风和构图留白，再进入视频阶段。

## 3.2 文生视频

- **最佳适用场景**：无固定主角外观约束的**环境空镜、天气变化、城市车流延时、氛围过场、抽象转场与创意前期摸底**。
- **提示词四要素万能公式**：
  > **【主体与状态】+【具体可视动作与过程】+【环境光影与氛围】+【镜头语言与画质】**
- **动词必须可视觉化**：用「猛然转身拔剑，风衣下摆扬起」替代「感到非常愤怒」；明确动作起止状态（从何姿势起 → 做什么动作 → 停在哪里），单镜聚焦 **1–2 个连续事件**，常规选 **4–8 秒**，避免 4 秒塞入多个跨场景动作导致画面融化。

[video:3.2 文生视频示范：四要素公式驱动单镜连贯动态](/academy-media/ch6-origin.mp4)

> **说明**：用「主体+可视动作+环境光影+镜头语言」生成流畅无融化的环境空镜与氛围动态

### 实战案例：文生视频四要素公式生成 6 秒雨夜空镜与走位

使用「主体与状态 + 可视化起止动作 + 环境光影 + 镜头语言」四要素结构，单镜只做 1 个连续事件，避免画面融化。

![参考图：文生视频四要素公式生成 6 秒雨夜空镜与走位](/academy-media/ch3-video-gen.png)

[audio:参考音频：文生视频四要素公式生成 6 秒雨夜空镜与走位](/academy-media/ch2-pos.mp3)

\`\`\`text
空镜转中景平推，雨夜湿漉漉的青石板老街灯笼轻晃，积水洼倒映青红霓虹光斑，细密雨丝斜落并激起一圈圈涟漪，一辆复古电车缓缓驶过远处街口后渐隐于雨雾中，镜头平稳缓慢向前推进，24fps 电影质感
\`\`\`

> **实操提示**：文生视频最适合空镜、天气延时与概念探索；把心理词全换成可视觉化的具体动词。

## 3.3 图生视频（首尾帧锁定）

- **核心价值**：以已定稿的首帧（或首帧 + 尾帧）锁死开场与收尾构图，精准控制转场落点、情绪定格或固定机位下的细腻微动（眨眼、发丝飘动、热气升腾、镜头缓推）。
- **关键参数红线**：带首帧或尾帧时，**输出比例必须选择 \`adaptive\`（自适应跟随首帧画幅）**，强传显式比例会被上游拒绝；同时**首尾帧与参考图模式互斥**，启用参考图连线时不要同时提交首帧。
- **I2V 写词技巧**：画面外观与场景已经在首帧里定死，提示词应把 80% 篇幅用来写**「谁在动、怎么动、镜头往哪走、光影怎么变化」**，切忌重写与首帧矛盾的服饰或背景描述。

![3.3 图生视频（I2V）：画布出片镜首尾帧与微动参数控制](/academy-media/ch3-video-gen.png)

> **说明**：首尾帧模式严格搭配 adaptive 自适应比例，提示词 80% 篇幅聚焦动态与运镜变化

### 实战案例：定稿首帧 adaptive 比例图生视频（细腻微动）

锁死已定稿关键帧构图，将输出比例设为 adaptive 跟随首帧画幅，提示词专注描述微风拂发、咖啡热气升腾与镜头极缓推近。

![参考图：定稿首帧 adaptive 比例图生视频（细腻微动）](/academy-media/ch3-1-storyboard-hub.png)

[audio:参考音频：定稿首帧 adaptive 比例图生视频（细腻微动）](/academy-media/ch2-pos.mp3)

\`\`\`text
保持首帧构图与人物服装完全不变，镜头极缓慢向前推进，女侦探轻眨双眼后微微勾起嘴角，桌面热茶升起袅袅白雾，窗外雨夜车流光斑缓慢掠过，微风轻拂发梢，画面稳定无抖动
\`\`\`

> **实操提示**：带首帧/尾帧时必须使用 adaptive 比例，且不要与参考图连线同时提交（二者互斥）。

## 3.4 多模态参考（图 / 音 / 视频协同）

- **连续漫剧的主力出片模式**：利用画布出片镜的**四槽位**协同驱动——
  1. **图片槽位**：连线角色四视图、场景全局图、道具三视图（固定外观与空间）；
  2. **视频槽位**：连线 **2–30 秒**动作或运镜参考视频（系统自动注入 \`omni_reference_task_type: "reference"\`，防止被上游误判为视频编辑）；
  3. **音频槽位**：连线 **2–30 秒**角色音色干声（Seedance 2.5 默认开启原生音轨，且**原生音频与视频参考可以同请求并存**）；
  4. **提示词槽位（唯一必填）**：用清晰句式给每个参考源分工——「外观与场景严格遵循图 1/图 2，动作节奏与运镜参考视频，清晰说出中文台词……」。
- **出片前自检清单**：核对所有连线媒体有效、参考视频时长在 2–30 秒、参考音频时长在 2–30 秒、单镜时长 4–12 秒与动作/台词体量匹配，再一键提交生成。

![3.4 多模态参考：画布四槽位（图/视频/音/提示词）协同面板](/academy-media/ch3-video-gen.png)

> **说明**：一次接入角色场景参考图、2–30 秒动作视频与角色干声，自动声明 reference 模式

[video:3.4 多模态参考成品动态示范（雨夜廊道跟拍）](/academy-media/ch6-origin.mp4)

> **说明**：参考图锁外观、参考视频控轨迹、参考音频锁音色，稳定输出连续剧集主力成片

### 实战案例：四槽位多模态参考（图+视频+音+文）协同出片

同时在画布四槽位连线角色四视图、雨夜场景图、3.5 秒动作参考视频与角色干声样本，一键生成声画同步的连续剧情主力镜。

![参考图：四槽位多模态参考（图+视频+音+文）协同出片](/academy-media/ch1-assets-consistency.png)

[audio:参考音频：四槽位多模态参考（图+视频+音+文）协同出片](/academy-media/ch2-pos.mp3)

\`\`\`text
外观与场景严格遵循图1角色四视图与图2雨夜街头全局图，动作节奏与运镜速度参考视频，中景跟拍后缓慢推近，银灰短发女侦探停步侧眸低语：“游戏开始了。” 原生人声清晰突出，霓虹倒影随水波晃动
\`\`\`

> **实操提示**：提交前自检：参考视频 2–30 秒、参考音频 2–30 秒、单镜时长 4–12 秒，且提示词写清各参考源分工。`,
  "ch-04-director-camera": `> **核心目标**：把「能动起来的静帧」升级为「有导演思维的影视段落」，用景别阶梯、运镜语法、无缝转场和克制特效讲好每一个情绪节拍。

## 4.1 景别体系

- **大远景 / 全景（EWS / WS）**：用于开场建立世界观、交代地理空间、时间天气与人物处境；全景可完整展示角色站位关系与大幅度武打走位。
- **中景 / 中近景（MS / MCU）**：双人对话、情绪交流与手部道具互动的主力景别，兼顾面部神态与上半身肢体语言。
- **特写 / 大特写（CU / ECU）**：留给情绪爆点与关键叙事线索（瞳孔骤缩、嘴角微颤、指尖轻敲、怀表停摆），切忌滥用导致观众丢失空间感。
- **景别剪辑组接法则**：相邻两镜尽量形成明确景别落差（如「全景建立 → 中近景对话 → 眼部特写」），避免两个近似中景硬切造成「跳轴/跳帧」不适感。

![4.1 景别体系：提示词透视样例画廊（全景/中景/特写模板）](/academy-media/ch4-camera-lens.png)

> **说明**：对比动作追逐、微距特写与国风航拍等不同景别模板，建立清晰景别落差防止跳轴

### 实战案例：全景推门 → 中景入场 → 全息怀表大特写景别递进示范

[video:4.1 景别体系示范：全景 → 中景 → 怀表大特写（带语音解说）](/academy-media/ch4-1-shot-sizes.mp4)

**视频生成提示词（Seedance 1.0 Pro Fast · 5s · 16:9）**：

\`\`\`text
电影级景别阶梯连续推镜示范：从全景起幅交代雨夜赛博猫咖空间与机能风少女推门入场，镜头平稳向前推近过渡至中景捕捉她迈步抬手取出怀表的连贯动作，最终顺滑落幅至眼部与掌心古铜全息猫爪怀表的大特写，冷蓝霓虹雨景与暖黄吊灯光影自然过渡，景别落差清晰无跳帧，24fps 电影质感
\`\`\`

> **技法拆解与解说要点**：开场先用全景确立雨夜猫咖地理空间与人物入口关系，再顺滑过渡至中景交代主体行动，最后把大特写留给关键道具「全息猫爪怀表」，形成完整的 WS → MS → ECU 视觉递进，避免同景别平推造成的视觉疲劳。

## 4.2 镜头运动（推拉摇移跟）

- **推（Dolly In）**：机位缓慢向前逼近主体，持续收紧注意力，制造压迫感、顿悟时刻或高能台词前戏。
- **拉（Dolly Out）**：由局部细节缓缓后撤露出宏大环境，常用于表现孤独无助、危机浮现或喜剧反转揭晓。
- **摇（Pan / Tilt）**：机位原地水平横摇或垂直上下摇镜，用于顺着角色视线揭示画外目标、扫视宏伟建筑或切换同一空间内的两个人物。
- **移（Truck / Crab）**：摄影机沿轨道横向平行移动，借助前景遮挡物形成强视差纵深感，极具电影大片呼吸感。
- **跟（Tracking）+ 环绕（Orbit）**：跟拍与主角同速穿行增强临场代入感；90°/180° 环绕运镜配合低角度仰拍，适合拔剑、变身与终极对峙。
- **单镜主运镜铁律**：每条镜头**只保留 1 种主运镜方向与速度**，切忌同时堆叠「推近+拉远+360° 狂转+俯冲」导致摄影机抽搐晕眩。

![4.2 镜头运动：提示词透视参考视频运镜拆解面板](/academy-media/ch4-2-video-breakdown.png)

> **说明**：导入参考片一键拆解推拉摇移跟与环绕运镜节奏，确保每镜只守住 1 种主运镜方向

### 实战案例：低角度 90° 单主环绕推近与背景霓虹视差示范

[video:4.2 镜头运动示范：低角度 90° 单主环绕推近（带语音解说）](/academy-media/ch4-2-camera-movement.mp4)

**视频生成提示词（Seedance 1.0 Pro Fast · 5s · 16:9）**：

\`\`\`text
单一主运镜示范：低角度中景起幅，摄影机以明黄冲锋衣猫耳少女为圆心匀速向右执行缓慢90度弧形环绕并轻微前推，她指尖轻触发光猫耳耳机嘴角自信上扬，背景红砖墙霓虹猫爪招牌与左侧雨夜霓虹窗景产生鲜明空间视差流动，镜头轨迹唯一稳定顺滑，无多余抖动与冲突运镜，24fps 电影级景深
\`\`\`

> **技法拆解与解说要点**：单镜严格锁定「向右缓慢 90° 弧形环绕」一种主运镜方向与匀速节奏，主体居中稳定，背景霓虹招牌与雨窗形成明显空间视差，彻底杜绝多指令冲突导致的画面抽搐与果冻感。

## 4.3 经典导演转场技法

1. **遮挡转场（Wipe）**：利用前景人物、疾驰列车、立柱、飞鸟或挥剑剑身高速擦过镜头形成瞬间全黑/虚焦，顺滑切入下一时空。
2. **甩镜转场（Whip Pan）**：镜 A 尾段向右侧高速横甩带出强烈水平动态模糊，镜 B 开头从左侧高速甩入并稳稳急停定格，极适合快节奏喜剧与都市切场。
3. **匹配剪辑（Match Cut）**：利用几何形状或运动方向延续做诗意衔接——例如上一镜圆形古铜怀表特写旋转，下一镜无缝接高空满月或飞驰车轮。
4. **光影 / 粒子转场**：镜头推入刺眼逆光白场、燃起火焰或飘散花瓣雨，自然过渡至回忆片段、梦境或新章节。

![4.3 经典导演转场：视频剪辑入出点裁切与卡点拼接面板](/academy-media/ch4-3-video-edit.png)

> **说明**：精确设置镜尾入出点与倍速曲线，无缝衔接前景遮挡 Wipe、甩镜与匹配剪辑

### 实战案例：前景立柱遮挡 Wipe + 动势甩入急停定格转场示范

[video:4.3 导演转场示范：前景立柱遮挡 Wipe 与动势急停（带语音解说）](/academy-media/ch4-3-transitions.mp4)

**视频生成提示词（Seedance 1.0 Pro Fast · 5s · 16:9）**：

\`\`\`text
导演级前景遮挡与动势转场示范：从雨夜赛博猫咖空镜起幅，摄影机向右平滑加速横移并贴近擦过画面中央的深色立柱，利用前景立柱瞬间全黑虚焦遮挡完成丝滑 Wipe 转场，紧接着带出短暂水平动势模糊并稳稳急停定格在霓虹猫爪前的猫耳少女中景上，转场衔接干脆利落，电影宽银幕质感
\`\`\`

> **技法拆解与解说要点**：主动利用场景里的深色立柱作为天然前景遮罩，通过横向加速位移制造遮挡黑场与短暂动势模糊，再稳稳急停落幅在目标主体上；后期剪辑时也可将入出点裁在遮挡最暗帧或模糊峰值处实现两镜无缝咬合。

## 4.4 动作与特效融合

- **先立动作骨架，再加特效点缀**：先用清晰的预备—发力—缓冲三段式动词写准人物动作（如「屈膝蓄力 → 踏碎积水腾空 → 挥剑斩落」），再叠加速度线、刀光与环境粒子反馈。
- **明确物理媒介与层级**：优先选用具象电影视觉元素——**丁达尔体积光、慢动作升格水滴、冷冽剑锋残影、漂浮火星、衣袂风动与浅景深虚化**，单镜只突出 **1–2 个主导特效**，防止全屏光污染淹没主角表情。
- **时长与卡点预留**：高燃动作 + 升格特效镜头建议给足 **5–8 秒**，剪辑时将起跳、发力或落地定格瞬间精准落在背景音乐重拍与音效点上。

### 实战案例：高速撑桌飞跃滑行 + 升格全息与火星粒子融合示范

[video:4.4 动作与特效示范：高速撑桌飞跃 + 升格全息与火星粒子（带语音解说）](/academy-media/ch4-4-action-vfx.mp4)

**视频生成提示词（Seedance 1.0 Pro Fast · 5s · 16:9）**：

\`\`\`text
高速动作与克制物理特效融合示范：低角度动态跟拍，明黄机能冲锋衣猫耳少女单手撑住反光木质吧台高速飞跃滑行并顺势翻身稳健落地，冲锋衣下摆与飘带随惯性剧烈翻飞，动作高点轻微升格慢放，掌心古铜怀表绽放清透青蓝全息猫爪光晕，四周点缀细密飞溅雨滴与悬浮金橙火星粒子，逆光勾边锐利突出角色专注神情，绝无全屏光污染，24fps 电影质感
\`\`\`

> **技法拆解与解说要点**：先用「单手撑桌 → 高速飞跃滑行 → 翻身稳健落地」确立清晰的三段式物理动作骨架，在动作最高点加入轻微升格留白，仅围绕怀表与人物边缘点缀青蓝全息光晕与金橙火星两种克制粒子，让视觉焦点始终牢牢锁在人物动作与神情上。`,
}

function isUneditedV2ToV5ChapterContent(row, defaultChapter) {
  const current = normalizeMarkdownText(row?.content_md)
  const legacyV2ToV5 = LEGACY_V2_TO_V5_CHAPTER_CONTENT_MD[defaultChapter.id]
  return Boolean(legacyV2ToV5 && current === normalizeMarkdownText(legacyV2ToV5))
}

function isUneditedV6SingleSourceChapterContent(row, defaultChapter) {
  const current = normalizeMarkdownText(row?.content_md)
  const legacyV6 = LEGACY_V6_SINGLE_SOURCE_CHAPTER_CONTENT_MD[defaultChapter.id]
  return Boolean(legacyV6 && current === normalizeMarkdownText(legacyV6))
}

function isUneditedV7SingleSourceChapterContent(row, defaultChapter) {
  const current = normalizeMarkdownText(row?.content_md)
  const legacyV7 = LEGACY_V7_SINGLE_SOURCE_CHAPTER_CONTENT_MD[defaultChapter.id]
  return Boolean(legacyV7 && current === normalizeMarkdownText(legacyV7))
}

function isUneditedV8SingleSourceChapterContent(row, defaultChapter) {
  const current = normalizeMarkdownText(row?.content_md)
  const legacyV8 = LEGACY_V8_SINGLE_SOURCE_CHAPTER_CONTENT_MD[defaultChapter.id]
  return Boolean(legacyV8 && current === normalizeMarkdownText(legacyV8))
}

/** 上一版（v9 单源 Markdown：第 3/4 章已升级完毕，第 1/2/5/6 章尚未补齐 P0 成品图/LipSync/搞笑台词截图/深度驱动成品视频）默认章节正文指纹 */
export const LEGACY_V9_SINGLE_SOURCE_CHAPTER_CONTENT_MD = {
  "ch-01-visual-consistency": `> **核心目标**：在正式进入分镜出片前，先用**标准设定图 + 固定音色样本**把全剧最容易漂移的 4 个维度彻底锁死——角色、场景、道具、音色，为后续连续剧集打下工业化资产地基。

## 1.1 角色一致性（四视图与锚点）

- **先产标准角色四视图**：为每位核心角色先生成一张白底或浅灰无缝背景的**角色四视图（正面、左侧面、右侧面、背面）**，采用柔和棚拍平光、全身比例一致、无强透视变形。
- **建立固定外貌与服装锚点词**：将角色最具辨识度的 4–6 个特征固化为标准词组（如「银灰齐肩短发、琥珀色眼眸、左耳银色耳扣、深青修身立领风衣配暗金盘扣」），全剧每个分镜复用同一组锚点词，切忌临时改写称呼或更换服装关键词。
- **画布连线锁脸锁装**：在分镜画布将角色节点直接连线到对应出片镜的**图片槽位**（平台对参考图不截断张数），让视频模型跨镜持续读取同一角色母本。
- **避坑提醒**：不要直接拿强逆光、大俯仰角或情绪极度扭曲的剧照当角色母本，否则容易导致侧脸和背面细节漂移。

![1.1 角色一致性：素材库角色与三视图模型配置](/academy-media/ch1-assets-consistency.png)

> **说明**：配置拆角色模型与三视图模型，锁定外貌锚点（lookEn）实现跨镜头锁脸锁装

### 实战案例：女侦探角色四视图定妆与跨镜锁脸锁装

先生成白底棚拍平光四视图并固化 5 个外貌服装锚点词，再连线至连续 3 个出片镜的图片槽位，验证侧脸与背影零漂移。

[audio:参考音频：女侦探角色四视图定妆与跨镜锁脸锁装](/academy-media/ch2-pos.mp3)

\`\`\`text
二次元新国风电影质感，角色四视图设定图（正面、左侧面、右侧面、背面），22岁女侦探，银灰齐肩短发、琥珀色眼眸、左耳银色耳扣、深青修身立领风衣配暗金盘扣，柔和棚拍平光，浅灰无缝背景，全身比例统一
\`\`\`

> **实操提示**：切忌用强逆光或大仰角剧照当角色母本，标准平光四视图是跨镜锁脸最稳的母本。

## 1.2 场景一致性（场景图 / 全局图 / 全景图）

- **先定无人物全局图 / 360° 全景图**：在拍室内或固定外景前，先生成 1 张高信息量的**无人物场景全局图或广角全景设定图**，一次性锁死门窗方位、核心家具摆位、建筑结构、主光源方向与冷暖色温基调。
- **同景多角度拍摄法**：拍摄中景、特写或反打镜头时，同时将「场景全局图 + 角色四视图」连线至图片槽位，并在提示词中明确当前机位朝向（例如「镜头面向左侧百叶窗，窗外雨夜冷蓝霓虹光洒在角色右肩，右侧书架处于背景虚化区」）。
- **日夜与天气变体复用**：同一场景需要拍白天/雨夜/黄昏版本时，以原全局图为参考底图做局部光影重绘，保持房间拓扑与陈设不动，只改天光与氛围灯。

![1.2 场景一致性：素材库空镜全局图与设定图管理](/academy-media/ch1-2-scene-assets.png)

> **说明**：先建无人物场景空镜全局图，锁定门窗方位、家具拓扑与主光源色温

### 实战案例：雨夜侦探事务所无人物全局图与同景反打

以 1 张无人物室内全局图锁定左侧百叶窗、中央红木桌与右侧书架方位，拍摄中景与反打特写时仅切换机位朝向词。

![参考图：雨夜侦探事务所无人物全局图与同景反打](/academy-media/ch1-assets-consistency.png)

[audio:参考音频：雨夜侦探事务所无人物全局图与同景反打](/academy-media/ch2-pos.mp3)

\`\`\`text
参考图1侦探事务所无人物全局图与图2女侦探四视图，中景镜头面向左侧百叶窗，雨夜冷蓝霓虹光洒在角色右肩，中央红木桌暖黄台灯照亮卷宗，右侧书架处于浅景深虚化区，房间拓扑与陈设严格保持一致
\`\`\`

> **实操提示**：场景设定图务必保持空镜无人物，日夜变体只需在原全局图基础上重绘天光与氛围灯。

## 1.3 道具一致性（道具三视图）

- **关键道具单独建三视图**：对全剧反复出镜或推动剧情的核心道具（佩剑、信物、怀表、手机、载具等），单独生成**道具三视图（正面、侧面、45° 立体细节）**，纯白棚拍无阴影布光，明确材质纹理（金属拉丝、做旧包浆、雕刻纹路）。
- **提示词补足物理尺寸参照**：生成道具分镜时，务必在提示词中附带人体或环境尺寸参照（如「掌心大小」「齐膝高度」「单手可握」），避免道具在特写与全景之间忽大忽小。
- **交互手势清晰化**：连线「角色四视图 + 道具三视图 + 场景图」时，明确谁的哪只手以什么方式接触道具（如「右手拇指按开表盖」），显著降低穿模与多指概率。

![1.3 道具一致性：素材库纯净道具卡与三视图设定](/academy-media/ch1-3-prop-assets.png)

> **说明**：道具设定图不带手和人物，纯白棚拍无阴影布光防止跨镜变形与参考污染

### 实战案例：古铜机械怀表三视图建卡与特写开表防变形

为剧情关键信物单独建立纯白棚拍三视图，在特写镜头中附带「掌心大小」尺寸参照与明确手指交互动作，避免穿模与忽大忽小。

![参考图：古铜机械怀表三视图建卡与特写开表防变形](/academy-media/ch1-assets-consistency.png)

[audio:参考音频：古铜机械怀表三视图建卡与特写开表防变形](/academy-media/ch2-pos.mp3)

\`\`\`text
参考图1古铜怀表三视图、图2女侦探四视图与图3事务所全局图，近景特写，女侦探右手握住掌心大小的古铜机械怀表，右手拇指按开表盖露出蓝宝石指针，金属拉丝与云纹雕刻细节清晰，冷暖双色光影自洽
\`\`\`

> **实操提示**：道具卡画面不要出现人手或人物，生成交互镜头时用明确手部动词（如「右手拇指按开表盖」）降低多指概率。

## 1.4 角色音色一致性

- **沉淀 2–30 秒高质量干声母本**：为每位主要角色准备一段 **2–30 秒、单人、无 BGM、无明显混响、情绪贴近角色主性格** 的参考音频文件。
- **角色资产绑定与槽位复用**：在角色设定中绑定该音色样本，出片时在分镜**音频槽位**显式选择或由台词说话人自动带入，确保从第 1 集到第 20 集同一角色声线稳定不跳戏。
- **声线区分度设计**：主要对手戏角色在选音色时刻意拉开音高、共鸣与语速差（例如「中低音冷静女声」搭配「清亮跳脱少年音」），让观众闭眼也能瞬间分辨谁在说话。

[audio:1.4 角色音色一致性：固定干声母本示范（2–30 秒）](/academy-media/ch2-pos.mp3)

> **说明**：干净单人干声样本，连线音频槽位保证跨集跨镜声线稳定不跳戏

![1.4 角色音色一致性：项目音色库绑定与复用界面](/academy-media/ch2-voice-timeline.png)

> **说明**：在项目音色库沉淀并绑定角色专属音色，为对手戏拉开音高与语速区分度

### 实战案例：角色干声母本绑定与跨集声线一致性校验

为女侦探与助手分别沉淀 5 秒无 BGM 干声母本并拉开音高与语速区分度，连续出片 3 镜验证音色零漂移。

![参考图：角色干声母本绑定与跨集声线一致性校验](/academy-media/ch1-assets-consistency.png)

\`\`\`text
参考图1女侦探四视图并绑定角色固定音色槽位，中近景，她合上古铜怀表平静开口：“表针停在十一点零七分，凶手还在楼里。” 中低音冷静女声，语速沉稳，微弱雨声环境音，跨镜声线高度统一
\`\`\`

> **实操提示**：参考音频严格控制在 2–30 秒、单人无混响干声；对手戏角色刻意拉开音色与语速差异更易分辨。`,
  "ch-02-dialogue-audio": `> **核心目标**：让观众「听得清、对得上嘴型、分得清谁在说话」，彻底解决跨镜变声、台词腔调割裂、字幕错拍与尾音被腰斩的问题。

## 2.1 台词风格与角色对齐

- **建立角色语言画像**：动笔前给每个角色定 3 个语言标签——**句长习惯、标志性口癖、情绪表达方式**（如冷静侦探善用短促陈述与反问，急躁助手偏爱连珠炮式吐槽与夸张比喻）。
- **口语化去书面腔**：把说明书式台词改写成真人脱口而出的话，删掉多余书面连接词（如把「我认为此事非常可疑」改为「这事儿不对劲」）。
- **规避生僻字与多音字陷阱**：关键推理或人名尽量避免容易误读的生僻同音字；必要时用常见同音口语词替代，降低模型念错字概率。
- **副语言指令显性化**：在分镜提示词中同时写明**说话人、语气、情绪与语速变化**（如「语速放缓、压低声线带一丝嘲讽」），让表演与声调统一。

![2.1 台词风格与角色对齐：创意工作室口语化对白打磨](/academy-media/ch5-1-creative-studio.png)

> **说明**：按角色语言画像（句长、口癖、情绪）去书面腔，把说明书台词改成真人脱口而出的短句

[audio:2.1 台词风格示范：冷静短句与副语言停顿效果](/academy-media/ch2-pos.mp3)

> **说明**：显性化语气与语速指令，让表演神态与声调腔调高度统一

### 实战案例：推理台词去书面腔与副语言指令改写

把生硬的书面台词「我认为此事非常可疑」拆解为带角色口癖与压低声线副语言的自然短句，规避生僻多音字。

[audio:案例音频：推理台词去书面腔与副语言指令改写](/academy-media/ch2-pos.mp3)

\`\`\`text
中近景，银灰短发女侦探微抬眼皮斜视桌面档案，压低声线带一丝冷峻嘲讽清晰说出中文台词：“这事儿不对劲——门锁明明是从里面反锁的。” 语速放缓，破折号处自然微顿，室内微弱雨声，人声清晰饱满
\`\`\`

> **实操提示**：把说话人语气、情绪与语速直接写进提示词，口型神态和声调才能一次贴合。

## 2.2 角色音色批量配音一致性

- **一角一音色母本**：为每个角色绑定固定 1 条 **2–30 秒干净无噪音干声**（无 BGM、无混响、人声饱满），批量出片时始终复用同一音色母本，不要按集随意更换样本。
- **单镜单主说话人铁律**：Seedance 2.5 默认开启原生音轨且单次请求仅接收一条 \`audio_url\`。凡是双人或多人交替对话，务必拆成**正反打或过肩独立镜头**，每镜只让对应说话人开口并绑定其专属音色，彻底杜绝男女声互串。
- **环境音克制原则**：提示词中写清「人声清晰突出，环境雨声/街声微弱克制」，切忌同时要求「震撼宏大交响乐」，避免 BGM 掩盖台词导致后期无法配平音量。

![2.2 音色批量一致性：项目音色库固定样本管理界面](/academy-media/ch2-voice-timeline.png)

> **说明**：一角一音色母本，支持 TTS 生成、干声上传与全剧批量复用

[audio:2.2 稳定音色示范：同一角色连续台词](/academy-media/ch2-pos.mp3)

> **说明**：坚持单镜单说话人绑定固定干声母本，跨镜声线高度统一

[audio:2.2 未绑音色对照：跨镜声线拼接漂移听感](/academy-media/ch2-neg.mp3)

> **说明**：相邻镜头音色突变、声调与语速割裂，观众瞬间出戏

### 实战案例：侦探与助手雨夜交锋正反打双镜分轨绑音

遵守单镜单说话人铁律，把双人对话拆为镜 1（女侦探 5 秒）与镜 2（男助手 5 秒），分别绑定各自固定干声母本，彻底消灭串声。

![案例示意图：侦探与助手雨夜交锋正反打双镜分轨绑音](/academy-media/ch2-voice-timeline.png)

\`\`\`text
镜1（5秒，绑定女侦探音色）：中近景，女侦探推开档案夹平静说道：“线索指向码头三号仓。”；镜2（5秒，绑定男助手音色）：反打近景，男助手挠头苦笑回道：“我就知道今晚又睡不成了。” 环境雨声克制不抢人声
\`\`\`

> **实操提示**：Seedance 2.5 单次请求只接收一条 audio_url，多人交替台词务必拆镜各自绑定音色。

## 2.3 字幕时间轴与口型同步

- **镜头时长与字数黄金配比**：正常中文语速约 **4–5 字/秒**（激昂吐槽约 6 字/秒，低沉独白约 3 字/秒），原生音轨镜头下限 **4 秒**、常规 **4–12 秒**：
  - **5 秒镜头**：建议 **12–20 字**（前后各留约 0.5 秒起幅与情绪收尾）；
  - **8 秒镜头**：建议 **24–35 字**；
  - **超过 40 字长台词**：必须拆为 2 镜并插入反打反应镜，绝不硬塞单镜。
- **用标点精确控停顿与口型**：在提示词中用双引号写死逐字台词（\`清晰说出中文台词：“……”\`），善用逗号/顿号制造自然换气，用破折号或省略号表达迟疑，帮助口型与呼吸节奏自然对齐。
- **字幕校对规范**：导出前核对每镜字幕起止毫秒与人声落点，单屏字幕尽量不超过 **16 字**，长句按语义气口分行，确保手机竖屏与横屏观感都清爽易读。

![2.3 字幕时间轴与口型同步：音频波形与节拍分析面板](/academy-media/ch2-3-audio-analysis.png)

> **说明**：通过波形能量分布核对人声落点与停顿气口，精准校对单屏 16 字内字幕时间轴

### 实战案例：5 秒 18 字黄金配比与音频波形字幕对齐

将 18 字台词精准配入 5 秒镜头（前后各留 0.5 秒呼吸起收幅），利用音频波形能量落点完成单屏不超过 16 字的字幕校对。

![参考图：5 秒 18 字黄金配比与音频波形字幕对齐](/academy-media/ch3-video-gen.png)

[audio:参考音频：5 秒 18 字黄金配比与音频波形字幕对齐](/academy-media/ch2-pos.mp3)

\`\`\`text
中近景，女侦探微微颔首，自然口型清晰说出中文台词：“别急着否认，你的袖口，还沾着港口的盐霜。” 标点停顿分明，5 秒完整收尾不截断尾音，同期人声干净突出
\`\`\`

> **实操提示**：超过 40 字的长台词务必拆成 2 镜并插入反打反应镜，单屏字幕按语义气口分行且不超过 16 字。`,
  "ch-05-scriptwriting": `> **核心目标**：技术决定制作下限，剧本决定爆款上限。掌握**黄金 3 秒强钩子 + 反差喜剧台词 + 紧凑单集节拍**，写出天然适配 AI 漫剧视听化的高完播好剧本。

## 5.1 创意结构与强钩子

- **黄金 3 秒强钩子公式**：短视频与漫剧观众只有 2–3 秒耐心，绝对不要从「很久很久以前」讲背景，直接把人物扔进正在发生的**荒诞切片、极端反差或生死危机现场**（例：「满级仙尊周身金光结印，拉远一看竟在奶茶店用意念同时摇十二杯芋泥波波」）。
- **自带冲突的反差人设**：用「身份/外貌 × 行为/性格」的错位制造天然张力——高冷外形 × 抠门灵魂、绝世高手 × 职场菜鸟、硬核侦探 × 重度路痴，不用硬挠痒也能笑点频出。
- **一句话故事核检验**：动笔前用一句 30 字以内的话说清「**谁 + 迫切目标 + 荒诞阻碍 + 立刻要付出的代价**」，核不稳不进分镜。

![5.1 创意结构与强钩子：创意工作室对话孵化黄金 3 秒开局](/academy-media/ch5-1-creative-studio.png)

> **说明**：在创意会话中快速打磨一句话故事核与反差人设，把主角直接扔进荒诞或危机现场

### 实战案例：《仙尊的试用期》黄金 3 秒视觉反差钩子开局

摒弃「很久很久以前」旁白铺垫，用 30 字一句话故事核立住「满级仙尊 × 奶茶店试用期」错位反差，第 1 镜 3 秒内抓牢完播。

[audio:参考音频：《仙尊的试用期》黄金 3 秒视觉反差钩子开局](/academy-media/ch2-pos.mp3)

\`\`\`text
【镜1·5s】特写起幅：白衣仙尊双目微闭周身金光万丈、双手结印悬空，史诗配乐骤起——镜头快速拉远，原来他正用意念同时摇十二杯芋泥波波，店长探头怒喊：“新来的，少放冰，别超灵力指标！”
\`\`\`

> **实操提示**：动笔前先用一句话验证「谁 + 迫切目标 + 荒诞阻碍 + 立刻代价」，核心立不住绝不进分镜。

## 5.2 流畅搞笑台词写法

1. **短句口语化（去 AI 味 / 去翻译腔）**：删掉说教与书面解释词，把「我对此结果深感震惊并无法理解」改成「不是，这合理吗？！」，每句尽量压在 **18 字以内**，方便 5 秒镜头配音。
2. **预期违背（正经铺垫 → 突然拐弯）**：前两拍一本正经渲染史诗、悲壮或深情氛围，第三拍瞬间落回柴米油盐、扣工资或精准吐槽，反差越大越好笑。
3. **三拍喜剧法（Rule of Three）**：第一拍立规矩、第二拍强化预期、第三拍彻底打破规律抖包袱，是最稳的喜剧节奏公式。
4. **画面替台词说话**：能用角色瞪大眼睛、悄悄后退半步、偷藏零食演出来的戏，绝不写成旁白念出来；写完后务必出声通读一遍，拗口句子立刻重写。

![5.2 流畅搞笑台词：Bot 协作多智能体去 AI 味台词润色](/academy-media/ch5-script-bots.png)

> **说明**：调用全能专家与自定义编剧 Bot，按三拍喜剧法与预期违背把书面初稿改写成鲜活短句

[audio:5.2 搞笑台词口语节奏示范（18 字内短句试听）](/academy-media/ch2-pos.mp3)

> **说明**：出声通读检验停顿与包袱落点，确保每句台词自然顺口且贴合 5 秒镜头配音

### 实战案例：三拍喜剧法与预期违背神吐槽台词润色

利用全能专家与多 Bot 协作把 45 字书面说教改写成 3 拍节奏短句，每句严控 18 字以内并由表情动作替旁白说话。

![案例示意图：三拍喜剧法与预期违背神吐槽台词润色](/academy-media/ch5-script-bots.png)

\`\`\`text
中景，仙尊面无表情单指轻点封口机，机器瞬间发出佛光嗡鸣自动封好二十杯奶茶；店长瞪大眼睛手中扫把啪嗒落地，急促吐槽：“不是，这合理吗？我电费刚交完啊！” 喜剧夸张光效与清脆音效卡点
\`\`\`

> **实操提示**：写完台词一定大声念一遍，凡是像作文或说明书的句子立刻砍掉连接词重写。

## 5.3 情节完善与分集节拍

- **60–90 秒爆款单集四段式节奏表**：
  - **0–5 秒（视觉钩子）**：抛出核心矛盾或爆笑反差画面，第一时间锁住完播；
  - **5–25 秒（误会 / 冲突升级）**：主角尝试化解危机，结果弄巧成拙或被新角色打断，局势雪上加霜；
  - **25–50 秒（反转 / 高潮爆发）**：亮出底牌、奇招破局或身份意外曝光，把爽感或笑点推到峰值；
  - **50–65 秒（尾钩 / 回调卡点）**：回调开头埋下的伏笔或笑点，并在最后 2 秒抛出下一集新悬念。
- **落地为可拍摄分镜表**：按「**镜号 ｜ 时长（4–8s）｜ 景别与画面动作 ｜ 逐字台词 ｜ 音效/笑点备注**」拆解全集，在平台创意会话打磨完成后，一键提交落入分镜画布即可直接进入出片阶段。

![5.3 情节完善与分集节拍：项目概览集数、镜数与总时长管控](/academy-media/ch5-3-project-overview.png)

> **说明**：按 60–90 秒四段式节奏管控全集镜数与时长，一键核对缺首帧镜头并落入画布

### 实战案例：60 秒四段式爆款单集拆解为 8 镜可拍分镜表

按「0–5s 钩子 → 5–25s 误会升级 → 25–50s 奇招破局 → 50–65s 回调尾钩」拆出 8 镜时长与台词表，在项目概览追踪进度并提交画布。

![参考图：60 秒四段式爆款单集拆解为 8 镜可拍分镜表](/academy-media/ch3-1-storyboard-hub.png)

[audio:参考音频：60 秒四段式爆款单集拆解为 8 镜可拍分镜表](/academy-media/ch2-pos.mp3)

\`\`\`text
按【镜号｜时长(4-8s)｜景别与画面动作｜逐字台词(10-20字)｜音效/笑点备注】输出 8 镜 60 秒完整单集分镜表，结尾第 8 镜回调开篇「灵力指标」伏笔并在最后 2 秒抛出暗访宗门长老推门进店的新悬念
\`\`\`

> **实操提示**：在创意会话确认四段式节奏表后，通过分镜提交把镜号、时长和逐字台词一次性落入画布。`,
  "ch-06-depth-motion-ref": `> **核心目标**：纯靠文字很难精确控制武术连招、街舞卡点或复杂表演走位。通过**「原视频采集 → 深度捕捉抽离纯动作骨架 → 多模态反哺驱动原创角色」**，实现零穿模复刻真人级流畅动态。

## 6.1 线上 / 抖音参考视频采集（DKT / yt-dlp）

- **平台一键采集入库**：在素材库「导入/下载视频」入口粘贴抖音或主流线上视频链接，平台内置 **DKT / \`yt-dlp\`** 自动解析并拉取高清无水印原视频存入项目素材库。
- **参考原片 3 大选片红线**：
  1. **时长严格 2–30 秒**（最佳 **4–12 秒**，对应单镜完整连招或一段舞步；短于 2 秒或超 30 秒会触发本地与上游时长拦截）；
  2. **一镜到底、无频繁快切**（混剪 MV 频繁跳切会导致深度场剧烈闪烁崩坏）；
  3. **单主体轮廓清晰、无前景路人大幅遮挡**，机位稳定且肢体动作舒展。
- **网络异常兜底方案**：抓取抖音 CDN 若偶遇网络层 SNI 阻断，可切换网络（如热点）或直接将本地录制/下载的动作原片上传至素材库，无缝衔接后续深度捕捉流程。

![6.1 参考视频采集：素材库视频导入与 DKT / yt-dlp 下载入口](/academy-media/ch6-1-video-import.png)

> **说明**：粘贴抖音/线上链接一键下载或本地上传 2–30 秒一镜到底动作原片进入视频库

[video:6.1 选片示范：符合 2–30 秒单主体标准的动作参考原视频](/academy-media/ch6-origin.mp4)

> **说明**：镜头稳定、无频繁跳切、主体轮廓清晰，为高质量深度捕捉打下基础

### 实战案例：抖音动作原片 DKT / yt-dlp 一键采集与 3 红线选片

演示如何在素材库「视频」Tab 通过链接解析或本地上传动作原片，按 2–30 秒、一镜到底、无前景遮挡 3 条红线筛选优质参考源。

[audio:参考音频：抖音动作原片 DKT / yt-dlp 一键采集与 3 红线选片](/academy-media/ch2-pos.mp3)

\`\`\`text
从素材库导入 5 秒一镜到底单人武术收剑原视频（机位平稳、主体完整居中、无混剪跳切），校验时长在 2–30 秒区间内准备进入深度捕捉阶段
\`\`\`

> **实操提示**：下载抖音外链若偶遇网络 SNI 干扰，可切换热点或直接上传本地录制原片走同一流水线。

## 6.2 深度捕捉（Depth Anything V2 保留动作）

- **一键提取深度 / 白模动作视频**：在素材库选中已入库的原视频，点击 **「深度捕捉」**，系统调用 **Depth Anything V2** 逐帧估算场景与人物深度，生成纯净的灰度/白模深度参考视频。
- **为什么要做深度剥离**：直接拿真人原视频做参考，极易把原片里的真人脸、现实服装和杂乱背景「串色」带进漫剧成片；经过深度捕捉后，**原片外观纹理被彻底剥离**，只保留精准的三维空间层次、肢体运动轨迹与真实摄影机呼吸感。
- **质检与裁切技巧**：若原片超过 12 秒，先截取动作最精彩的 5–8 秒核心片段再跑深度捕捉；预览生成的深度视频，确认主角剪影边界锐利、前后景深层次分明即可进入下一步。

![6.2 深度捕捉：Depth Anything V2 双屏逐帧对比面板](/academy-media/ch6-depth-capture.png)

> **说明**：本地 Gradio 实时连通，支持上传 MP4 一键推理并同步播放原片与深度视频对比

[video:6.2 深度捕捉产物：Depth Anything V2 纯净深度动作视频](/academy-media/ch6-depth.mp4)

> **说明**：彻底剥离原片真人脸、现实服装与背景纹理，只保留三维空间层次与肢体轨迹

### 实战案例：原片裁切 5 秒核心段跑 Depth Anything V2 双屏质检

将入库原片裁出最精彩的 5 秒动作段送入素材库「深度捕捉」，通过双屏同步播放核对主体剪影边缘锐度与前后景深层次。

[audio:参考音频：原片裁切 5 秒核心段跑 Depth Anything V2 双屏质检](/academy-media/ch2-pos.mp3)

\`\`\`text
使用 Depth Anything V2 对 5 秒核心动作原片执行逐帧深度估计，双屏同步检查主角转身肢体轮廓清晰无闪烁，彻底剥离原片人物长相与杂乱现实背景
\`\`\`

> **实操提示**：原片超过 12 秒时先截取核心 5–8 秒动作段再跑深度捕捉，推理更快且单镜动作精度最高。

## 6.3 深度动作视频反哺生成

- **画布四槽位协同连线**：
  - **视频槽位**：连线刚生成的**深度动作参考视频**（平台自动为 Seedance 2.5 声明 \`omni_reference_task_type: "reference"\`，确保走参考模式而非视频编辑模式）；
  - **图片槽位**：连线目标原创角色的**四视图** + 目标**场景全局图**；
  - **音频槽位（可选）**：如本镜带角色台词，同步连线该角色的音色干声样本。
- **反哺提示词必写分工声明**：明确告知模型「**严格复刻参考视频中的肢体动作轨迹、节奏与运镜，将主体完全替换为图 1 角色，置于图 2 场景中，去除灰白深度图质感，渲染为真实光影与布料物理动态**」。
- **动作适配要点**：若角色服装有长裙、披风或长发，在提示词中补充「衣摆与发丝随转身动作自然飘动」，让二次元/古风服饰的次级物理动态与深度骨架自然融为一体。

[video:6.3 深度视频反哺生成：保留动作骨架驱动原创角色动态](/academy-media/ch6-depth.mp4)

> **说明**：将深度视频连线画布视频槽位，自动声明 reference 模式并结合角色四视图渲染成片

![6.3 深度反哺连线：画布四槽位视频+图片+音频协同出片界面](/academy-media/ch3-video-gen.png)

> **说明**：视频槽位放深度动作参考、图片槽位连角色与场景图、提示词明确去除灰白深度质感

### 实战案例：深度动作视频 + 角色四视图 + 竹林图反哺高燃出片

画布视频槽位连线深度视频（自动注入 omni_reference_task_type: reference），图片槽位连角色与竹林图，提示词声明彻底去除灰白深度感并补足衣摆物理动态。

![参考图 1：深度动作视频 + 角色四视图 + 竹林图反哺高燃出片](/academy-media/ch6-depth-capture.png)

![参考图 2：深度动作视频 + 角色四视图 + 竹林图反哺高燃出片](/academy-media/ch1-assets-consistency.png)

[audio:参考音频：深度动作视频 + 角色四视图 + 竹林图反哺高燃出片](/academy-media/ch2-pos.mp3)

\`\`\`text
严格复刻参考深度视频的拔剑转身与收势轨迹、节奏和运镜，将主体完全替换为图1青衣剑客并置于图2薄雾晨光竹林中，彻底去除灰白深度图质感，渲染为真实布料物理动态与竹叶随剑气飘落的电影光影
\`\`\`

> **实操提示**：反哺提示词必写「去除灰白深度图质感」及「长发/衣摆随动作自然飘动」，防止把深度灰模画进成片。`,
}

function isUneditedV9SingleSourceChapterContent(row, defaultChapter) {
  const current = normalizeMarkdownText(row?.content_md)
  const legacyV9 = LEGACY_V9_SINGLE_SOURCE_CHAPTER_CONTENT_MD[defaultChapter.id]
  return Boolean(legacyV9 && current === normalizeMarkdownText(legacyV9))
}

/**
 * 存量 v10 默认单源 Markdown 指纹（v11 升级前：第 1/5/6/7 章仍含无关音频引用且第 7 章仍使用 ch6-depth.mp4 占位视频，尚未嵌入真实室内参考成片 ch7-3-interior-ref-video.mp4）。
 * 用于精准识别未人工改写过的 v10 默认章节（第 1/5/6/7 章），并在启动时幂等升级为 v11；若管理员已手改正文，严格保护绝不覆盖。
 */
export const LEGACY_V10_SINGLE_SOURCE_CHAPTER_CONTENT_MD = {
  'ch-01-visual-consistency': `> **核心目标**：在正式进入分镜出片前，先用**标准设定图 + 固定音色样本**把全剧最容易漂移的 4 个维度彻底锁死——角色、场景、道具、音色，为后续连续剧集打下工业化资产地基。

## 1.1 角色一致性（四视图与锚点）

- **先产标准角色四视图**：为每位核心角色先生成一张白底或浅灰无缝背景的**角色四视图（正面、左侧面、右侧面、背面）**，采用柔和棚拍平光、全身比例一致、无强透视变形。
- **建立固定外貌与服装锚点词**：将角色最具辨识度的 4–6 个特征固化为标准词组（如「橘棕齐耳短发、琥珀色眼眸、青光猫耳耳机与护目镜、明黄机能冲锋衣配深灰工装短裤」），全剧每个分镜复用同一组锚点词，切忌临时改写称呼或更换服装关键词。
- **画布连线锁脸锁装**：在分镜画布将角色节点直接连线到对应出片镜的**图片槽位**（平台对参考图不截断张数），让视频模型跨镜持续读取同一角色母本。
- **避坑提醒**：不要直接拿强逆光、大俯仰角或情绪极度扭曲的剧照当角色母本，否则容易导致侧脸和背面细节漂移。

![1.1 角色一致性：素材库角色与三视图模型配置](/academy-media/ch1-assets-consistency.png)

> **说明**：配置拆角色模型与三视图模型，锁定外貌锚点（lookEn）实现跨镜头锁脸锁装

### 实战案例：主角「林小橘」角色四视图成品与跨镜锁脸锁装

使用 Seedream 5.0 Pro 生成浅灰无缝背景棚拍平光四视图（正面、左侧面、右侧面、背面），固化「橘棕齐耳短发、琥珀色眼眸、青光猫耳耳机与护目镜、明黄机能冲锋衣配深灰工装短裤与马丁靴」锚点词，再连线至连续分镜的图片槽位，验证侧脸与背影零漂移。

![1.1 角色四视图成品：主角「林小橘」正面 / 左侧面 / 右侧面 / 背面](/academy-media/ch1-1-char-turnaround.png)

[audio:参考音频：主角「林小橘」角色四视图定妆与跨镜锁脸锁装](/academy-media/ch2-pos.mp3)

\`\`\`text
二次元新国风电影质感，角色四视图设定图（正面、左侧面、右侧面、背面），18岁赛博少女侦探林小橘，橘棕齐耳短发、琥珀色眼眸、头戴青色发光猫耳耳机与橙色护目镜、明黄机能冲锋衣配深灰多袋工装短裤与黑色高帮马丁靴，柔和棚拍平光，浅灰无缝背景，全身比例统一
\`\`\`

> **实操提示**：切忌用强逆光或大仰角剧照当角色母本，标准平光四视图是跨镜锁脸最稳的母本。

## 1.2 场景一致性（场景图 / 全局图 / 全景图）

- **先定无人物全局图 / 360° 全景图**：在拍室内或固定外景前，先生成 1 张高信息量的**无人物场景全局图或广角全景设定图**，一次性锁死门窗方位、核心家具摆位、建筑结构、主光源方向与冷暖色温基调。
- **同景多角度拍摄法**：拍摄中景、特写或反打镜头时，同时将「场景全局图 + 角色四视图」连线至图片槽位，并在提示词中明确当前机位朝向（例如「镜头面向左侧雨夜落地玻璃窗，窗外蓝紫霓虹光洒在角色右肩，右侧木质吧台与吊灯处于背景虚化区」）。
- **日夜与天气变体复用**：同一场景需要拍白天/雨夜/黄昏版本时，以原全局图为参考底图做局部光影重绘，保持房间拓扑与陈设不动，只改天光与氛围灯。

![1.2 场景一致性：素材库空镜全局图与设定图管理](/academy-media/ch1-2-scene-assets.png)

> **说明**：先建无人物场景空镜全局图，锁定门窗方位、家具拓扑与主光源色温

### 实战案例：「霓虹雨夜猫咖」无人物全景图成品与同景反打

以 1 张无人物室内全景图锁定左侧雨夜落地玻璃窗、中央猫爬架、红砖墙发光猫爪霓虹招牌与右侧暖黄吊灯木质吧台方位，拍摄中景与反打特写时仅切换机位朝向词。

![1.2 场景全景图成品：「霓虹雨夜猫咖」无人物室内全景设定](/academy-media/ch1-2-scene-panorama.png)

[audio:参考音频：「霓虹雨夜猫咖」无人物全景图与同景反打](/academy-media/ch2-pos.mp3)

\`\`\`text
参考图1霓虹雨夜猫咖无人物全景图与图2林小橘角色四视图，中景镜头面向左侧雨夜落地玻璃窗，窗外蓝紫街景霓虹光洒在角色肩头，右侧暖黄复古吊灯照亮木质吧台与意式咖啡机，背景红砖墙发光全息猫爪霓虹灯牌清晰可辨，房间拓扑与陈设严格保持一致
\`\`\`

> **实操提示**：场景设定图务必保持空镜无人物，日夜变体只需在原全局图基础上重绘天光与氛围灯。

## 1.3 道具一致性（道具三视图）

- **关键道具单独建三视图**：对全剧反复出镜或推动剧情的核心道具（佩剑、信物、怀表、手机、载具等），单独生成**道具三视图（正面、侧面、45° 立体细节）**，纯白棚拍无阴影布光，明确材质纹理（金属拉丝、做旧包浆、雕刻纹路）。
- **提示词补足物理尺寸参照**：生成道具分镜时，务必在提示词中附带人体或环境尺寸参照（如「掌心大小」「齐膝高度」「单手可握」），避免道具在特写与全景之间忽大忽小。
- **交互手势清晰化**：连线「角色四视图 + 道具三视图 + 场景图」时，明确谁的哪只手以什么方式接触道具（如「右手拇指按开表盖」），显著降低穿模与多指概率。

![1.3 道具一致性：素材库纯净道具卡与三视图设定](/academy-media/ch1-3-prop-assets.png)

> **说明**：道具设定图不带手和人物，纯白棚拍无阴影布光防止跨镜变形与参考污染

### 实战案例：「发光猫爪怀表」道具三视图成品与特写开表防变形

为剧情关键信物单独建立纯白棚拍三视图（正面表盘、侧面厚度、45° 开盖立体细节），在特写镜头中附带「掌心大小」尺寸参照与明确手指交互动作，避免穿模与忽大忽小。

![1.3 道具三视图成品：「发光猫爪怀表」正面 / 侧面 / 45° 立体细节](/academy-media/ch1-3-prop-turnaround.png)

[audio:参考音频：「发光猫爪怀表」三视图建卡与特写开表防变形](/academy-media/ch2-pos.mp3)

\`\`\`text
参考图1发光猫爪怀表三视图、图2林小橘角色四视图与图3霓虹雨夜猫咖全景图，近景特写，少女右手握住掌心大小的做旧黄铜机械怀表，右手拇指按开雕刻云纹的表盖露出蓝光全息猫爪表盘，金属拉丝与精密齿轮细节清晰，冷暖双色光影自洽
\`\`\`

> **实操提示**：道具卡画面不要出现人手或人物，生成交互镜头时用明确手部动词（如「右手拇指按开表盖」）降低多指概率。

## 1.4 角色音色一致性

- **沉淀 2–30 秒高质量干声母本**：为每位主要角色准备一段 **2–30 秒、单人、无 BGM、无明显混响、情绪贴近角色主性格** 的参考音频文件。
- **角色资产绑定与槽位复用**：在角色设定中绑定该音色样本，出片时在分镜**音频槽位**显式选择或由台词说话人自动带入，确保从第 1 集到第 20 集同一角色声线稳定不跳戏。
- **声线区分度设计**：主要对手戏角色在选音色时刻意拉开音高、共鸣与语速差（例如「中低音冷静女声」搭配「清亮跳脱少年音」），让观众闭眼也能瞬间分辨谁在说话。

[audio:1.4 角色音色一致性：固定干声母本示范（2–30 秒）](/academy-media/ch2-pos.mp3)

> **说明**：干净单人干声样本，连线音频槽位保证跨集跨镜声线稳定不跳戏

![1.4 角色音色一致性：项目音色库绑定与复用界面](/academy-media/ch2-voice-timeline.png)

> **说明**：在项目音色库沉淀并绑定角色专属音色，为对手戏拉开音高与语速区分度

### 实战案例：角色干声母本绑定与跨集声线一致性校验

为林小橘与怪盗黑猫分别沉淀 5 秒无 BGM 干声母本并拉开音高与语速区分度，连续出片 3 镜验证音色零漂移。

\`\`\`text
参考图1林小橘四视图并绑定角色固定音色槽位，中近景，她合上发光猫爪怀表平静开口：“表针停在十一点零七分，凶手还在猫咖里。” 清亮自信少女声线，语速干脆，微弱雨声环境音，跨镜声线高度统一
\`\`\`

> **实操提示**：参考音频严格控制在 2–30 秒、单人无混响干声；对手戏角色刻意拉开音色与语速差异更易分辨。`,
  'ch-05-scriptwriting': `> **核心目标**：技术决定制作下限，剧本决定爆款上限。掌握**黄金 3 秒强钩子 + 反差喜剧台词 + 紧凑单集节拍**，写出天然适配 AI 漫剧视听化的高完播好剧本。

## 5.1 创意结构与强钩子

- **黄金 3 秒强钩子公式**：短视频与漫剧观众只有 2–3 秒耐心，绝对不要从「很久很久以前」讲背景，直接把人物扔进正在发生的**荒诞切片、极端反差或生死危机现场**（例：「满级仙尊周身金光结印，拉远一看竟在奶茶店用意念同时摇十二杯芋泥波波」）。
- **自带冲突的反差人设**：用「身份/外貌 × 行为/性格」的错位制造天然张力——高冷外形 × 抠门灵魂、绝世高手 × 职场菜鸟、硬核侦探 × 重度路痴，不用硬挠痒也能笑点频出。
- **一句话故事核检验**：动笔前用一句 30 字以内的话说清「**谁 + 迫切目标 + 荒诞阻碍 + 立刻要付出的代价**」，核不稳不进分镜。

![5.1 创意结构与强钩子：创意工作室对话孵化黄金 3 秒开局](/academy-media/ch5-1-creative-studio.png)

> **说明**：在创意会话中快速打磨一句话故事核与反差人设，把主角直接扔进荒诞或危机现场

### 实战案例：《仙尊的试用期》黄金 3 秒视觉反差钩子开局

摒弃「很久很久以前」旁白铺垫，用 30 字一句话故事核立住「满级仙尊 × 奶茶店试用期」错位反差，第 1 镜 3 秒内抓牢完播。

[audio:参考音频：《仙尊的试用期》黄金 3 秒视觉反差钩子开局](/academy-media/ch2-pos.mp3)

\`\`\`text
【镜1·5s】特写起幅：白衣仙尊双目微闭周身金光万丈、双手结印悬空，史诗配乐骤起——镜头快速拉远，原来他正用意念同时摇十二杯芋泥波波，店长探头怒喊：“新来的，少放冰，别超灵力指标！”
\`\`\`

> **实操提示**：动笔前先用一句话验证「谁 + 迫切目标 + 荒诞阻碍 + 立刻代价」，核心立不住绝不进分镜。

## 5.2 流畅搞笑台词写法

1. **短句口语化（去 AI 味 / 去翻译腔）**：删掉说教与书面解释词，把「我对此结果深感震惊并无法理解」改成「不是，这合理吗？！」，每句尽量压在 **18 字以内**，方便 5 秒镜头配音。
2. **预期违背（正经铺垫 → 突然拐弯）**：前两拍一本正经渲染史诗、悲壮或深情氛围，第三拍瞬间落回柴米油盐、扣工资或精准吐槽，反差越大越好笑。
3. **三拍喜剧法（Rule of Three）**：第一拍立规矩、第二拍强化预期、第三拍彻底打破规律抖包袱，是最稳的喜剧节奏公式。
4. **画面替台词说话**：能用角色瞪大眼睛、悄悄后退半步、偷藏零食演出来的戏，绝不写成旁白念出来；写完后务必出声通读一遍，拗口句子立刻重写。

![5.2 流畅搞笑台词：Bot 协作多智能体去 AI 味台词润色](/academy-media/ch5-script-bots.png)

> **说明**：调用全能专家与自定义编剧 Bot，按三拍喜剧法与预期违背把书面初稿改写成鲜活短句

[audio:5.2 搞笑台词口语节奏示范（18 字内短句试听）](/academy-media/ch2-pos.mp3)

> **说明**：出声通读检验停顿与包袱落点，确保每句台词自然顺口且贴合 5 秒镜头配音

### 实战案例：三拍喜剧法与预期违背神吐槽台词润色

在 Bot 协作的「全能专家」1v1 私聊中，直接把生硬的书面初稿按「去 AI 味短句（≤16 字）+ 三拍喜剧法 + 预期违背」一键批量改写为对比表，并逐句拆解「起·转·收」节拍与 5 秒配音气口。

![5.2 搞笑台词改写实战：《仙尊的试用期》全能专家 Bot 三拍喜剧法与预期违背对比表](/academy-media/ch5-2-funny-dialogue.png)

> **说明**：真实调用全能专家 Bot 把 5 句书面初稿改写成 ≤16 字爆笑短句（如「不转正？我渡劫都没这么狠。」），并逐句输出三拍喜剧与预期违背拆解

\`\`\`text
中景，仙尊面无表情单指轻点封口机，机器瞬间发出佛光嗡鸣自动封好二十杯奶茶；店长瞪大眼睛手中扫把啪嗒落地，急促吐槽：“它、它自己动了！谁、谁在按啊？” 喜剧夸张光效与清脆音效卡点
\`\`\`

> **实操提示**：写完台词一定大声念一遍，凡是像作文或说明书的句子立刻砍掉连接词重写。

## 5.3 情节完善与分集节拍

- **60–90 秒爆款单集四段式节奏表**：
  - **0–5 秒（视觉钩子）**：抛出核心矛盾或爆笑反差画面，第一时间锁住完播；
  - **5–25 秒（误会 / 冲突升级）**：主角尝试化解危机，结果弄巧成拙或被新角色打断，局势雪上加霜；
  - **25–50 秒（反转 / 高潮爆发）**：亮出底牌、奇招破局或身份意外曝光，把爽感或笑点推到峰值；
  - **50–65 秒（尾钩 / 回调卡点）**：回调开头埋下的伏笔或笑点，并在最后 2 秒抛出下一集新悬念。
- **落地为可拍摄分镜表**：按「**镜号 ｜ 时长（4–8s）｜ 景别与画面动作 ｜ 逐字台词 ｜ 音效/笑点备注**」拆解全集，在平台创意会话打磨完成后，一键提交落入分镜画布即可直接进入出片阶段。

![5.3 情节完善与分集节拍：项目概览集数、镜数与总时长管控](/academy-media/ch5-3-project-overview.png)

> **说明**：按 60–90 秒四段式节奏管控全集镜数与时长，一键核对缺首帧镜头并落入画布

### 实战案例：60 秒四段式爆款单集拆解为 8 镜可拍分镜表

按「0–5s 钩子 → 5–25s 误会升级 → 25–50s 奇招破局 → 50–65s 回调尾钩」拆出 8 镜时长与台词表，在项目概览追踪进度并提交画布。

![参考图：60 秒四段式爆款单集拆解为 8 镜可拍分镜表](/academy-media/ch3-1-storyboard-hub.png)

[audio:参考音频：60 秒四段式爆款单集拆解为 8 镜可拍分镜表](/academy-media/ch2-pos.mp3)

\`\`\`text
按【镜号｜时长(4-8s)｜景别与画面动作｜逐字台词(10-20字)｜音效/笑点备注】输出 8 镜 60 秒完整单集分镜表，结尾第 8 镜回调开篇「灵力指标」伏笔并在最后 2 秒抛出暗访宗门长老推门进店的新悬念
\`\`\`

> **实操提示**：在创意会话确认四段式节奏表后，通过分镜提交把镜号、时长和逐字台词一次性落入画布。`,
  'ch-06-depth-motion-ref': `> **核心目标**：纯靠文字很难精确控制武术连招、街舞卡点或复杂表演走位。通过**「原视频采集 → 深度捕捉抽离纯动作骨架 → 多模态反哺驱动原创角色」**，实现零穿模复刻真人级流畅动态。

## 6.1 线上 / 抖音参考视频采集（DKT / yt-dlp）

- **平台一键采集入库**：在素材库「导入/下载视频」入口粘贴抖音或主流线上视频链接，平台内置 **DKT / \`yt-dlp\`** 自动解析并拉取高清无水印原视频存入项目素材库。
- **参考原片 3 大选片红线**：
  1. **时长严格 2–30 秒**（最佳 **4–12 秒**，对应单镜完整连招或一段舞步；短于 2 秒或超 30 秒会触发本地与上游时长拦截）；
  2. **一镜到底、无频繁快切**（混剪 MV 频繁跳切会导致深度场剧烈闪烁崩坏）；
  3. **单主体轮廓清晰、无前景路人大幅遮挡**，机位稳定且肢体动作舒展。
- **网络异常兜底方案**：抓取抖音 CDN 若偶遇网络层 SNI 阻断，可切换网络（如热点）或直接将本地录制/下载的动作原片上传至素材库，无缝衔接后续深度捕捉流程。

![6.1 参考视频采集：素材库视频导入与 DKT / yt-dlp 下载入口](/academy-media/ch6-1-video-import.png)

> **说明**：粘贴抖音/线上链接一键下载或本地上传 2–30 秒一镜到底动作原片进入视频库

[video:6.1 选片示范：符合 2–30 秒单主体标准的动作参考原视频](/academy-media/ch6-origin.mp4)

> **说明**：镜头稳定、无频繁跳切、主体轮廓清晰，为高质量深度捕捉打下基础

### 实战案例：抖音动作原片 DKT / yt-dlp 一键采集与 3 红线选片

演示如何在素材库「视频」Tab 通过链接解析或本地上传动作原片，按 2–30 秒、一镜到底、无前景遮挡 3 条红线筛选优质参考源。

[audio:参考音频：抖音动作原片 DKT / yt-dlp 一键采集与 3 红线选片](/academy-media/ch2-pos.mp3)

\`\`\`text
从素材库导入 5 秒一镜到底单人武术收剑原视频（机位平稳、主体完整居中、无混剪跳切），校验时长在 2–30 秒区间内准备进入深度捕捉阶段
\`\`\`

> **实操提示**：下载抖音外链若偶遇网络 SNI 干扰，可切换热点或直接上传本地录制原片走同一流水线。

## 6.2 深度捕捉（Depth Anything V2 保留动作）

- **一键提取深度 / 白模动作视频**：在素材库选中已入库的原视频，点击 **「深度捕捉」**，系统调用 **Depth Anything V2** 逐帧估算场景与人物深度，生成纯净的灰度/白模深度参考视频。
- **为什么要做深度剥离**：直接拿真人原视频做参考，极易把原片里的真人脸、现实服装和杂乱背景「串色」带进漫剧成片；经过深度捕捉后，**原片外观纹理被彻底剥离**，只保留精准的三维空间层次、肢体运动轨迹与真实摄影机呼吸感。
- **质检与裁切技巧**：若原片超过 12 秒，先截取动作最精彩的 5–8 秒核心片段再跑深度捕捉；预览生成的深度视频，确认主角剪影边界锐利、前后景深层次分明即可进入下一步。

![6.2 深度捕捉：Depth Anything V2 双屏逐帧对比面板](/academy-media/ch6-depth-capture.png)

> **说明**：本地 Gradio 实时连通，支持上传 MP4 一键推理并同步播放原片与深度视频对比

[video:6.2 深度捕捉产物：Depth Anything V2 纯净深度动作视频](/academy-media/ch6-depth.mp4)

> **说明**：彻底剥离原片真人脸、现实服装与背景纹理，只保留三维空间层次与肢体轨迹

### 实战案例：原片裁切 5 秒核心段跑 Depth Anything V2 双屏质检

将入库原片裁出最精彩的 5 秒动作段送入素材库「深度捕捉」，通过双屏同步播放核对主体剪影边缘锐度与前后景深层次。

[audio:参考音频：原片裁切 5 秒核心段跑 Depth Anything V2 双屏质检](/academy-media/ch2-pos.mp3)

\`\`\`text
使用 Depth Anything V2 对 5 秒核心动作原片执行逐帧深度估计，双屏同步检查主角转身肢体轮廓清晰无闪烁，彻底剥离原片人物长相与杂乱现实背景
\`\`\`

> **实操提示**：原片超过 12 秒时先截取核心 5–8 秒动作段再跑深度捕捉，推理更快且单镜动作精度最高。

## 6.3 深度动作视频反哺生成

- **画布四槽位协同连线**：
  - **视频槽位**：连线刚生成的**深度动作参考视频**（平台自动为 Seedance 2.5 声明 \`omni_reference_task_type: "reference"\`，确保走参考模式而非视频编辑模式）；
  - **图片槽位**：连线目标原创角色的**四视图** + 目标**场景全局图**；
  - **音频槽位（可选）**：如本镜带角色台词，同步连线该角色的音色干声样本。
- **反哺提示词必写分工声明**：明确告知模型「**严格复刻参考视频中的肢体动作轨迹、节奏与运镜，将主体完全替换为图 1 角色，置于图 2 场景中，去除灰白深度图质感，渲染为真实光影与布料物理动态**」。
- **动作适配要点**：若角色服装有长裙、披风或长发，在提示词中补充「衣摆与发丝随转身动作自然飘动」，让二次元/古风服饰的次级物理动态与深度骨架自然融为一体。

[video:6.3 深度动作反哺最终成品：深度骨架驱动原创银发剑客雨夜廊道挥剑前冲（带语音解说）](/academy-media/ch6-3-driven-result.mp4)

> **三联闭环对比说明**：对照 6.1 动作参考原视频（\`ch6-origin.mp4\`）→ 6.2 Depth Anything V2 深度动作视频（\`ch6-depth.mp4\`）→ 6.3 最终角色动作成品（\`ch6-3-driven-result.mp4\`），可以看到廊道纵深透视、举剑前冲轨迹与镜头跟拍节奏 100% 沿袭深度骨架，同时原片外观被彻底替换为全新银发青衣剑客与电影级霓虹雨夜光影。

### 实战案例：原视频 → 深度视频 → 最终角色动作视频三联闭环落地

将 6.2 提取的深度动作参考与角色/场景视觉锚点协同输入，声明彻底去除灰白深度质感并补足风衣下摆、银发与水花倒影物理动态，生成最终角色动作大片。

**深度反哺驱动提示词（Seedance 1.0 Pro Fast · 5s · 16:9）**：

\`\`\`text
严格复刻深度动作参考的走廊前冲与举剑轨迹：暗夜细雨赛博长廊中，左右冷蓝与暖橙垂直霓虹立柱形成强烈空间纵深，银白短发深青立领风衣剑客稳健踏步向前移动，手臂高举发光冷蓝长剑顺势轻挥带出清透剑光残影，风衣下摆与银发随前冲惯性自然飘动，地面水花倒影流动，彻底去除灰白深度图质感，摄影机平稳低角度同步跟随，动作连贯流畅零穿模，24fps 电影级二次元质感
\`\`\`

> **实操提示**：反哺提示词必写「彻底去除灰白深度图质感」及「风衣下摆/长发随动作自然飘动」，防止把深度灰模画进成片；同时配合 MiniMax 语音解说或角色台词音轨完成视听闭环。`,
  'ch-07-scene-3d-director': `> **核心目标**：用「场景三维」内置的 **113 件真实 PBR 室内家具与硬装建筑面**，像专业室内设计师一样快速搭建完整、比例精准的 3D 样板间，再通过导演台多机位取景驱动高精出图与连贯视频——彻底消灭**房间陈设瞬移、家具比例失调与正反打越轴**。

## 7.1 室内装修素材库选件与复用

- **善用内置 113 件布景家具库**：打开项目「素材 → 场景三维 → 新建三维场景」，在左侧「素材库 → 三维素材」切到 **「布景家具」**，内置 Poly Haven 写实 PBR 模型与 Grab3D 轻量家具补库，支持关键词搜索和 **12 大室内功能分组筛选**（沙发椅凳、床与卧室、桌、柜与收纳、软装、装饰、绿植、灯具、厨房、卫浴、洗衣等）。
- **按主次清单先选件、后细化**：做客厅/卧室/书房室内装修时，先用「加入」或「存素材」收齐三大层级资产，避免一开始就堆砌零碎小摆件：
  1. **核心锚点大件（定风格与动线）**：如经典真皮三人主沙发、大理石圆形茶几、现代原木电视柜；
  2. **功能围合与收纳件（补层次与实用性）**：如中古真皮休闲单人椅 + 真皮脚凳坐墩、现代实木扶手单椅、实木沙发边几、原木展示书架、钢木抽屉收纳高柜；
  3. **生活氛围软装件（提高级感）**：如窗边复古手冲咖啡推车、落地灯与陶瓷台灯、极简装饰挂画与羊毛地毯。
- **跨集与跨镜头资产复用**：点击「存素材」将选好的高精家具沉淀到项目 GLB 素材库，后续在同一套住宅里扩建餐厅、卧室或拍摄不同集数时，直接从「项目」标签秒级复用，整季家装风格与真实米制尺寸（1:1 真实人机比例）始终统一。

![7.1 室内装修素材库选件：布景家具 113 件与 12 大室内分类筛选](/academy-media/ch7-1-studio3d-assets.png)

> **说明**：在「布景家具 113」中按沙发椅凳、桌、柜与收纳、软装、灯具等 12 个分类快速筛选，一键「加入」场景或「存素材」长期复用

### 实战案例：现代原木客厅 10 件核心 PBR 家具选件与风格统一

以「现代原木轻奢客厅」为例，在布景家具库中按「沙发椅凳 / 桌 / 柜与收纳」筛选并依次导入三人主沙发、大理石圆茶几、中古休闲单椅配脚凳、现代实木扶手椅、原木电视柜、展示书架、钢木高斗柜与手冲咖啡车，锁定胡桃木 + 真皮 + 暖灰奶油统一材质基调。

[audio:参考音频：现代原木客厅 10 件核心 PBR 家具选件与风格统一](/academy-media/ch2-pos.mp3)

\`\`\`text
室内装修 3D 选件规范：以现代原木轻奢风为基调，优先选用同色系实木/胡桃木与深棕/黑色真皮 PBR 家具（三人沙发、大理石圆茶几、中古单人椅配脚凳、实木扶手椅、原木电视柜、展示书架、钢木高斗柜、手冲咖啡车），全套保持 1:1 真实米制尺寸存入项目复用
\`\`\`

> **实操提示**：选件时先定「主色调 + 两种核心材质（如胡桃木 + 深色真皮）」，切忌把中式红木、赛博霓虹和欧式雕花混装在同一间房里。

## 7.2 室内空间布局与家具软装摆放

- **先搭硬装空间骨架（墙、地、窗、护墙）**：在「② 编排」中先用硬装面确立房间长宽高与采光方向——例如搭建 **6.8m × 5.4m 温润橡木实木地板**、**奶油白沙发背景墙**与**西侧极窄大落地窗**，在背景墙加设浅胡桃木护墙板、5 根原木格栅竖条与双幅莫兰迪装饰画，底部配深胡桃踢脚线；同时**留出南侧与东侧敞开不封墙**，方便后续导演机位自由取景不被遮挡。
- **遵循「围合会客 + 清晰动线」家具摆放法则**：
  - **视觉中心锚定**：以 **3.7m × 2.6m 暖灰卡其羊毛地毯**圈定客厅核心会客区，三人主沙发背靠北侧格栅墙，正前方居中摆大理石圆形茶几（留出 45–55cm 舒适通行间距）；
  - **三角围合构图**：西侧落地窗前斜角摆放中古真皮休闲单人椅 + 软包脚凳，东侧对称放现代实木扶手单椅，形成自然交流的半围合会客区；
  - **靠墙收纳与功能分区**：北墙左右两端分别贴墙摆钢木抽屉高柜与原木展示书架，南侧对向置入现代原木电视柜，落地窗南角放置复古手冲咖啡推车，形成「会客 + 影音 + 窗边咖啡角」三区动线。
- **用 Gizmo 与软装灯光收尾**：在「编排」对象列表点选任意家具即可调出 3D 位移/旋转 Gizmo 精细贴地防穿模，最后补上沙发左侧黄铜落地灯、右侧边几陶瓷台灯与茶几胡桃木托盘/精装画册，让空间既有建筑秩序又有真实生活烟火气。

![7.2 室内空间布局与软装搭配：硬装墙地窗与真实 PBR 家具 Gizmo 编排](/academy-media/ch7-studio3d.png)

> **说明**：在「② 编排」中组合硬装墙地窗与 10 件真实 PBR 家具，选中核心家具（如主沙发）用 Gizmo 精调位置朝向与围合间距，零穿模零漂浮

### 实战案例：6.8m × 5.4m 现代原木客厅硬装围合与软装层次编排

采用 L 型双面敞开硬装（北侧胡桃木格栅护墙 + 西侧大落地窗），在暖灰羊毛地毯上以「主沙发 + 圆茶几 + 中古单椅/脚凳 + 实木扶手椅」构建三角围合会客区，并用落地灯、台灯与茶几托盘画册点亮软装层次。

![参考图：6.8m × 5.4m 现代原木客厅硬装围合与软装层次编排](/academy-media/ch7-1-studio3d-assets.png)

[audio:参考音频：6.8m × 5.4m 现代原木客厅硬装围合与软装层次编排](/academy-media/ch2-pos.mp3)

\`\`\`text
严格遵循图1场景三维编排视图的室内装修布局：北墙为奶油白乳胶漆配浅胡桃木护墙板、右侧竖向木格栅与双幅莫兰迪装饰画，西墙为极窄深灰框晴日大落地窗；暖灰羊毛地毯居中摆放经典真皮三人主沙发、大理石圆茶几、中古休闲单椅与脚凳、现代实木扶手椅，两侧配实木边几台灯、落地灯、原木书架、钢木高斗柜、现代原木电视柜与窗边手冲咖啡车，全部家具严格贴地无穿模
\`\`\`

> **实操提示**：拍室内 3D 场景务必只封相机面向的 2 面背景墙，留出背后 2 面敞开，这样广角拉远取景时绝不会被墙体挡住镜头。

## 7.3 室内多机位导演台取景与出图参考

- **预调预览环境与多机位书签**：切到 **「③ 分镜」**，先调节**环境光与主光强度**预演室内明暗层次（建议环境光 0.9–1.05、主光 0.85–0.95 防止浅色墙面过曝），再通过方位、仰角、距离与目标点滑杆（或鼠标拖曳）一次存好 **4 组室内标准机位书签**：
  1. **机位 1 · 客厅 24mm 广角全景**：交代整体硬装拓扑、落地窗采光与全部功能分区；
  2. **机位 2 · 沙发会客区 50mm 平视中景**：模拟真人坐姿/站姿视线高度（约 0.85–1.1m），左右单椅做自然前景纵深，适合双人对话或家居展示主图；
  3. **机位 3 · 落地窗休闲单椅 85mm 特写**：聚焦窗边单椅、脚凳与复古咖啡车局部光影，拍氛围感特写与慢推空镜；
  4. **机位 4 · 室内空间动线俯视全景**：鸟瞰核对家具间距、通行走廊与动线合理性。
- **纯净视口截图 → 参考生图（照片级精装效果图）**：截图前先在「编排」里点击**「取消选中」**消除 Gizmo 坐标轴，再点右上角 **「视口截图」**导出多张机位参考图；接入生图模型时明确声明「**严格忠于图 1 三维机位的室内空间结构、门窗方位与每件家具位置比例，完全去除三维预览平光感，渲染为自然窗光漫反射、真实木纹皮革纹理与温暖柔和室内氛围光的建筑摄影级实拍效果图**」。
- **多机位参考生视频（零穿帮室内漫游与剧情戏）**：既可将定稿的高精装修效果图走图生视频（\`ratio: adaptive\`）生成缓慢推轨的室内空镜漫游，也可在分镜画布将「室内 3D 机位图 + 角色四视图 + 角色音色」连入四槽位，无论切全景、平视中景还是窗边反打，落地窗、挂画、书架与沙发位置 100% 严丝合缝。

![7.3 室内多机位导演台取景：灯光预览、视角滑杆与 4 机位书签参考](/academy-media/ch7-3-studio3d-camera.png)

> **说明**：在「③ 分镜」中消除 Gizmo 后切换 4 组已保存室内机位书签（全景 / 50mm 平视中景 / 85mm 窗边特写 / 动线俯视），一键「视口截图」或导出分镜说明驱动出图与出片

[video:7.3 室内空间纵深参考生视频示范：多机位零穿帮连贯出片](/academy-media/ch6-depth.mp4)

> **说明**：基于同一套室内 3D 场景的空间纵深与多机位参考图驱动动态出片，跨镜头门窗与家具拓扑 100% 稳定自洽

### 实战案例：现代原木客厅 4 机位书签一键取景 → 建筑摄影级效果图与慢推视频

在「③ 分镜」保存 24mm 广角全景、50mm 沙发会客平视中景、85mm 落地窗特写与俯视动线 4 个书签，取消选中 Gizmo 后导出纯净机位图，接入参考生图与图生视频产出整套风格统一的室内装修成片。

![参考图：现代原木客厅 4 机位书签一键取景 → 建筑摄影级效果图与慢推视频](/academy-media/ch7-studio3d.png)

[audio:参考音频：现代原木客厅 4 机位书签一键取景 → 建筑摄影级效果图与慢推视频](/academy-media/ch2-pos.mp3)

\`\`\`text
严格依据图1场景三维 50mm 平视中景机位图的室内透视、家具摆位与遮挡比例，将画面渲染为《安邸 AD》杂志级现代原木轻奢客厅实景摄影：保留北墙浅胡桃木护墙板、木格栅与双幅莫兰迪装饰画，右侧落地窗透入柔和午后自然斜阳在羊毛地毯与橡木地板投下细腻柔影，深棕真皮三人沙发、大理石圆茶几、中古单人椅与边几暖光台灯材质真实细腻，完全去除 3D 预览平光与塑料感，镜头极缓慢向前平推
\`\`\`

> **实操提示**：导出导演台参考图前务必先点「取消选中」隐藏 Gizmo 坐标轴，避免把红绿蓝三色箭头带进生图/生视频参考里。`,
}
function isUneditedV10SingleSourceChapterContent(row, defaultChapter) {
  const current = normalizeMarkdownText(row?.content_md)
  const legacyV10 = LEGACY_V10_SINGLE_SOURCE_CHAPTER_CONTENT_MD[defaultChapter.id]
  return Boolean(legacyV10 && current === normalizeMarkdownText(legacyV10))
}

function runInDbTxn(d, fn) {
  let isDefaultDb = false
  try {
    isDefaultDb = d === getBillingDb()
  } catch {
    isDefaultDb = false
  }
  if (isDefaultDb) return withBillingTxn(fn)
  d.exec('BEGIN IMMEDIATE')
  try {
    const out = fn(d)
    d.exec('COMMIT')
    return out
  } catch (e) {
    try {
      d.exec('ROLLBACK')
    } catch {
      /* ignore */
    }
    throw e
  }
}

/** 历史默认版本（无媒体 URL 占位版）各章标题集合，用于识别未人工改写媒体块的存量默认章节 */
const LEGACY_PLACEHOLDER_MEDIA_TITLES = {
  'ch-01-visual-consistency': new Set(['角色四视图标准资产示例', '角色绑定音色参考样本（5 秒）']),
  'ch-02-dialogue-audio': new Set(['角色 A（女侦探）冷静音色示范', '角色 B（男助手）吐槽音色示范']),
  'ch-03-video-pipeline': new Set(['多模态参考出片成品演示']),
  'ch-04-director-camera': new Set(['推轨 / 环绕 / 遮挡转场运镜对比']),
  'ch-05-scriptwriting': new Set(['60 秒爆款短剧四段式情绪曲线图']),
  'ch-06-depth-motion-ref': new Set([
    '步骤 1：DKT / yt-dlp 下载的动作原视频',
    '步骤 2：素材库深度捕捉生成的深度/白模参考视频',
  ]),
  'ch-07-scene-3d-director': new Set([
    '场景三维导演台：3D 布局与双人站位视图',
    '基于 3D 机位参考图渲染生成的多机位成片',
  ]),
}


/** 上一版（v3，有真实 /academy-media/* 媒体但尚无 sectionKey）默认媒体与案例指纹，用于精准识别未人工修改的存量默认章节 */
const LEGACY_V3_DEFAULT_MEDIA = {
  'ch-01-visual-consistency': [
    { title: '素材库角色与三视图一致性管理界面', url: '/academy-media/ch1-assets-consistency.png' },
    { title: '角色绑定音色参考样本（稳定干声示范）', url: '/academy-media/ch2-pos.mp3' },
  ],
  'ch-02-dialogue-audio': [
    { title: '项目音色库与角色音色绑定管理界面', url: '/academy-media/ch2-voice-timeline.png' },
    { title: '正例示范：同一角色稳定音色连续台词', url: '/academy-media/ch2-pos.mp3' },
    { title: '反例对比：未绑音色导致的声线拼接漂移', url: '/academy-media/ch2-neg.mp3' },
  ],
  'ch-03-video-pipeline': [
    { title: '分镜画布四槽位出片与多模态参考控制面板', url: '/academy-media/ch3-video-gen.png' },
    { title: '多模态参考出片动态示范（雨夜廊道跟拍）', url: '/academy-media/ch6-origin.mp4' },
  ],
  'ch-04-director-camera': [
    { title: '提示词透视（Prompt Lens）运镜与景别样例画廊', url: '/academy-media/ch4-camera-lens.png' },
    { title: '推轨与纵深廊道运镜动态示范', url: '/academy-media/ch6-origin.mp4' },
  ],
  'ch-05-scriptwriting': [
    { title: '剧本拆解与多智能体（Bot 协作）编排工作台', url: '/academy-media/ch5-script-bots.png' },
  ],
  'ch-06-depth-motion-ref': [
    { title: '素材库「深度捕捉」Depth Anything V2 双屏对比面板', url: '/academy-media/ch6-depth-capture.png' },
    { title: '步骤 1：动态动作参考原视频（3.5 秒）', url: '/academy-media/ch6-origin.mp4' },
    { title: '步骤 2：Depth Anything V2 真实推理生成的深度动作参考视频', url: '/academy-media/ch6-depth.mp4' },
  ],
  'ch-07-scene-3d-director': [
    { title: '场景三维（Studio3D）导演舞台：GLB 模型布局与机位编排', url: '/academy-media/ch7-studio3d.png' },
    { title: '基于空间纵深层次驱动的多机位透视参考示范', url: '/academy-media/ch6-depth.mp4' },
  ],
}

const LEGACY_V3_DEFAULT_CASES = {
  'ch-01-visual-consistency': [
    {
      title: '实战案例：雨夜侦探事务所三镜连贯出片',
      videoUrl: '/academy-media/ch1-assets-consistency.png',
      prompt:
        '参考图1角色四视图、图2侦探事务所全景图、图3古铜怀表三视图，中近景推进，银灰短发女侦探站在红木桌旁抬手打开掌心古铜怀表，左侧百叶窗冷蓝雨夜光映在风衣肩头，神情笃定低声说出线索，电影质感',
    },
  ],
  'ch-02-dialogue-audio': [
    {
      title: '实战案例：侦探与助手雨夜交锋双镜对白',
      videoUrl: '/academy-media/ch2-voice-timeline.png',
      prompt:
        '镜1（5秒，绑定女侦探音色）：中近景，女侦探推开档案夹平静说道：“线索指向码头三号仓。”；镜2（5秒，绑定男助手音色）：反打近景，男助手挠头苦笑回道：“我就知道今晚又睡不成了。”',
    },
  ],
  'ch-03-video-pipeline': [
    {
      title: '实战案例：从文生图定妆到多模态成片的完整流水线',
      videoUrl: '/academy-media/ch6-origin.mp4',
      prompt:
        '参考图1角色设定与图2雨夜霓虹街景，中景跟拍，银灰短发女侦探撑伞缓步穿行，停步侧眸低语“游戏开始了”，镜头缓推至近景，霓虹倒影随水波晃动，电影级光影',
    },
  ],
  'ch-04-director-camera': [
    {
      title: '实战案例：雨夜拔剑 3 镜导演级组合（全景 → 环绕 → 匹配转场）',
      videoUrl: '/academy-media/ch6-origin.mp4',
      prompt:
        '低角度中景 90 度缓慢环绕，青衣剑客立于雨夜屋脊，长剑微震震散剑身雨水，慢动作水滴悬浮反射远处灯火，随后镜头推进至剑锋反光处切入室内烛火，电影宽银幕构图',
    },
  ],
  'ch-05-scriptwriting': [
    {
      title: '实战案例：《仙尊的试用期》第 1 集从剧本到分镜落地',
      videoUrl: '/academy-media/ch5-script-bots.png',
      prompt:
        '中景，仙尊面无表情单指点向封口机，机器瞬间发出佛光嗡鸣自动封好二十杯奶茶，旁边店长目瞪口呆手中的扫把掉在地上，喜剧夸张光效与清脆音效卡点',
    },
  ],
  'ch-06-depth-motion-ref': [
    {
      title: '实战案例：抖音武术原片 → DKT 下载 → 深度捕捉 → 漫剧主角高燃出片',
      videoUrl: '/academy-media/ch6-depth.mp4',
      prompt:
        '严格复刻参考深度视频的拔剑转身与收势节奏，主体为图1青衣剑客，场景为图2薄雾晨光竹林，竹叶随剑气飘落，镜头平稳跟随，服饰发丝与人物面容严格忠于图1',
    },
  ],
  'ch-07-scene-3d-director': [
    {
      title: '实战案例：3D 室内审讯室搭建 → 3 机位站位图 → 连贯谈判成片',
      videoUrl: '/academy-media/ch7-studio3d.png',
      prompt:
        '严格遵循图1三维过肩机位布局与透视，替换为图2银灰短发女侦探与图3嫌疑人，顶部单一暖白吊灯在桌面投下清晰光圈，背景铁门与单面镜位置严格一致，镜头缓慢推进，映画级暗调悬疑质感',
    },
  ],
}


function hasAnyLegacyStructuredData(row) {
  if (String(row?.prompt_text || '').trim()) return true
  if (normalizeArrayInput(safeJsonParse(row?.prompts_json, []), []).length > 0) return true
  if (normalizeArrayInput(safeJsonParse(row?.showcase_media_json, []), []).length > 0) return true
  if (normalizeArrayInput(safeJsonParse(row?.media_json, []), []).length > 0) return true
  if (normalizeArrayInput(safeJsonParse(row?.positive_examples_json, []), []).length > 0) return true
  if (normalizeArrayInput(safeJsonParse(row?.negative_examples_json, []), []).length > 0) return true
  if (normalizeArrayInput(safeJsonParse(row?.cases_json, []), []).length > 0) return true
  const g = safeJsonParse(row?.good_example_json, null)
  if (g && typeof g === 'object' && !Array.isArray(g) && Object.keys(g).length > 0) return true
  const b = safeJsonParse(row?.bad_example_json, null)
  if (b && typeof b === 'object' && !Array.isArray(b) && Object.keys(b).length > 0) return true
  return false
}

function isSingleMediaListUneditedLegacy(rawJson, chapterId) {
  const mediaList = normalizeArrayInput(safeJsonParse(rawJson, []), [])
  if (mediaList.length === 0) return true

  const v3Expected = LEGACY_V3_DEFAULT_MEDIA[chapterId] || []
  const v5Expected = LEGACY_V5_DEFAULT_SNAPSHOTS[chapterId]?.showcase_media || []
  const knownTitles = new Set([
    ...(LEGACY_PLACEHOLDER_MEDIA_TITLES[chapterId] || []),
    ...v3Expected.map((m) => String(m.title || '').trim()).filter(Boolean),
    ...v5Expected.map((m) => String(m.title || '').trim()).filter(Boolean),
  ])

  // 1) v1/v2 空 URL 占位版：所有条目无真实 URL 且标题属于已知默认标题
  const allEmptyUrl = mediaList.every((m) => {
    if (typeof m === 'string') return !m.trim()
    if (!m || typeof m !== 'object') return false
    const u = String(m.url || m.src || m.mediaUrl || m.media_url || '').trim()
    if (u) return false
    const t = String(m.title || '').trim()
    return !t || knownTitles.has(t)
  })
  if (allEmptyUrl) return true

  // 2) v3 默认版（无 sectionKey，精确匹配标题 + URL）
  if (mediaList.length === v3Expected.length && v3Expected.length > 0) {
    const matchV3 = mediaList.every((m, idx) => {
      if (!m || typeof m !== 'object') return false
      if (normalizeSectionKey(m)) return false
      const exp = v3Expected[idx]
      const t = String(m.title || '').trim()
      const u = String(m.url || m.src || '').trim()
      return t === exp.title && u === exp.url
    })
    if (matchV3) return true
  }

  // 3) v4/v5 默认版（含 sectionKey，精确匹配 sectionKey + 标题 + URL）
  if (mediaList.length === v5Expected.length && v5Expected.length > 0) {
    const matchV5 = mediaList.every((m, idx) => {
      if (!m || typeof m !== 'object') return false
      const exp = v5Expected[idx]
      const sk = normalizeSectionKey(m)
      const t = String(m.title || '').trim()
      const u = String(m.url || m.src || '').trim()
      return sk === exp.sectionKey && t === exp.title && u === exp.url
    })
    if (matchV5) return true
  }

  return false
}

function isLegacyMediaUnedited(row, chapterId) {
  return (
    isSingleMediaListUneditedLegacy(row?.showcase_media_json, chapterId) &&
    isSingleMediaListUneditedLegacy(row?.media_json, chapterId)
  )
}

function isLegacyCasesUnedited(row, chapterId) {
  const caseList = normalizeArrayInput(safeJsonParse(row?.cases_json, []), [])
  if (caseList.length === 0) return true

  const v3Expected = LEGACY_V3_DEFAULT_CASES[chapterId] || []
  const v5Expected = LEGACY_V5_DEFAULT_SNAPSHOTS[chapterId]?.cases || []
  const knownTitles = new Set([
    ...v3Expected.map((c) => String(c.title || '').trim()).filter(Boolean),
    ...v5Expected.map((c) => String(c.title || '').trim()).filter(Boolean),
  ])
  const knownPrompts = new Set([
    ...v3Expected.map((c) => String(c.prompt || '').trim()).filter(Boolean),
    ...v5Expected.map((c) => String(c.prompt || '').trim()).filter(Boolean),
  ])

  // 1) v1/v2 空占位版
  const allEmptyPlaceholder = caseList.every((c) => {
    if (!c || typeof c !== 'object') return false
    const v = String(c.videoUrl || c.video_url || c.video || '').trim()
    const a = String(c.refAudioUrl || c.ref_audio_url || c.audioUrl || c.audio_url || '').trim()
    const refs = normalizeArrayInput(c.refImages ?? c.ref_images, []).filter((r) =>
      typeof r === 'string' ? Boolean(r.trim()) : Boolean(r && typeof r === 'object' && String(r.url || r.src || '').trim()),
    )
    if (v || a || refs.length > 0) return false
    const t = String(c.title || '').trim()
    const p = String(c.prompt || c.promptText || c.prompt_text || '').trim()
    return (!t || knownTitles.has(t)) && (!p || knownPrompts.has(p))
  })
  if (allEmptyPlaceholder) return true

  // 2) v3 默认版（无 sectionKey）
  if (caseList.length === v3Expected.length && v3Expected.length > 0) {
    const matchV3 = caseList.every((c, idx) => {
      if (!c || typeof c !== 'object') return false
      if (normalizeSectionKey(c)) return false
      const exp = v3Expected[idx]
      const t = String(c.title || '').trim()
      const v = String(c.videoUrl || c.video_url || c.video || '').trim()
      const p = String(c.prompt || c.promptText || c.prompt_text || '').trim()
      return t === exp.title && v === exp.videoUrl && (!p || p === exp.prompt)
    })
    if (matchV3) return true
  }

  // 3) v4/v5 默认版（含 sectionKey）
  if (caseList.length === v5Expected.length && v5Expected.length > 0) {
    const matchV5 = caseList.every((c, idx) => {
      if (!c || typeof c !== 'object') return false
      const exp = v5Expected[idx]
      const sk = normalizeSectionKey(c)
      const t = String(c.title || '').trim()
      const v = String(c.videoUrl || c.video_url || c.video || '').trim()
      const p = String(c.prompt || c.promptText || c.prompt_text || '').trim()
      return sk === exp.sectionKey && t === exp.title && v === exp.videoUrl && (!p || p === exp.prompt)
    })
    if (matchV5) return true
  }

  return false
}

function isSingleExampleUneditedLegacy(ex, expectedList) {
  if (!ex || typeof ex !== 'object' || Array.isArray(ex) || Object.keys(ex).length === 0) return true
  const exp = expectedList[0]
  if (!exp) return false
  const t = String(ex.title || '').trim()
  const u = String(
    ex.mediaUrl || ex.media_url || ex.imageUrl || ex.image_url || ex.videoUrl || ex.video_url || ex.audioUrl || ex.audio_url || ex.url || '',
  ).trim()
  const p = String(ex.prompt || ex.promptText || ex.prompt_text || '').trim()
  if (t && t !== exp.title) return false
  if (u && u !== exp.mediaUrl) return false
  if (p && p !== exp.prompt) return false
  return true
}

function isLegacyExamplesUnedited(row, chapterId) {
  const v5Pos = LEGACY_V5_DEFAULT_SNAPSHOTS[chapterId]?.positive_examples || []
  const v5Neg = LEGACY_V5_DEFAULT_SNAPSHOTS[chapterId]?.negative_examples || []

  const goodObj = safeJsonParse(row?.good_example_json, null)
  const badObj = safeJsonParse(row?.bad_example_json, null)
  const posList = normalizeArrayInput(safeJsonParse(row?.positive_examples_json, []), [])
  const negList = normalizeArrayInput(safeJsonParse(row?.negative_examples_json, []), [])

  if (!isSingleExampleUneditedLegacy(goodObj, v5Pos)) return false
  if (!isSingleExampleUneditedLegacy(badObj, v5Neg)) return false
  if (posList.length > v5Pos.length || !posList.every((item) => isSingleExampleUneditedLegacy(item, v5Pos))) {
    return false
  }
  if (negList.length > v5Neg.length || !negList.every((item) => isSingleExampleUneditedLegacy(item, v5Neg))) {
    return false
  }
  return true
}

function isLegacyPromptsUnedited(row, chapterId, isV1Md) {
  const snap = LEGACY_V5_DEFAULT_SNAPSHOTS[chapterId]
  const expectedPromptText = String(snap?.prompt_text || '').trim()
  const currentPromptText = String(row?.prompt_text || '').trim()
  const promptTextOk =
    !currentPromptText ||
    currentPromptText === expectedPromptText ||
    (isV1Md && currentPromptText === '旧版提示词')
  if (!promptTextOk) return false

  const promptsList = normalizeArrayInput(safeJsonParse(row?.prompts_json, []), [])
  if (promptsList.length === 0) return true

  const expectedPrompts = snap?.prompts || []
  if (promptsList.length !== expectedPrompts.length) return false
  return promptsList.every((item, idx) => {
    if (!item || typeof item !== 'object') return false
    const exp = expectedPrompts[idx]
    const t = String(item.title || '').trim()
    const p = String(item.prompt || item.text || item.content || '').trim()
    return t === exp.title && p === exp.prompt
  })
}

function isUneditedLegacySingleSourceTarget(row, defaultChapter) {
  const currentMd = normalizeMarkdownText(row?.content_md)
  const latestMd = normalizeMarkdownText(defaultChapter.content_md)
  const isAlreadyLatestMd = currentMd === latestMd
  const hasLegacyJson = hasAnyLegacyStructuredData(row)

  // 已为最新单源 Markdown 且旧独立 JSON 字段均已清空 -> 严格幂等跳过
  if (isAlreadyLatestMd && !hasLegacyJson) return false

  const isV1Md = isUneditedV1ChapterContent(row, defaultChapter)
  const isV2ToV5Md = isUneditedV2ToV5ChapterContent(row, defaultChapter)
  const isV6Md = isUneditedV6SingleSourceChapterContent(row, defaultChapter)
  const isV7Md = isUneditedV7SingleSourceChapterContent(row, defaultChapter)
  const isV8Md = isUneditedV8SingleSourceChapterContent(row, defaultChapter)
  const isV9Md = isUneditedV9SingleSourceChapterContent(row, defaultChapter)
  const isV10Md = isUneditedV10SingleSourceChapterContent(row, defaultChapter)

  // 正文既不是最新单源版，也不匹配任何历史默认版（v1/v2/v3/v4/v5/v6/v7/v8/v9/v10）-> 管理员手工改过正文，严格保护不覆盖
  if (!isAlreadyLatestMd && !isV1Md && !isV2ToV5Md && !isV6Md && !isV7Md && !isV8Md && !isV9Md && !isV10Md) return false

  // 若旧独立 JSON / 提示词字段中有任何一项被管理员自定义过 -> 严格保护不覆盖
  if (!isLegacyMediaUnedited(row, defaultChapter.id)) return false
  if (!isLegacyCasesUnedited(row, defaultChapter.id)) return false
  if (!isLegacyExamplesUnedited(row, defaultChapter.id)) return false
  if (!isLegacyPromptsUnedited(row, defaultChapter.id, isV1Md)) return false

  return true
}

/** 历史默认 7 大章节标题与一句话描述（用于识别未手工编辑的存量默认章节并幂等精简升级） */
export const LEGACY_DEFAULT_CHAPTER_TITLES = {
  'ch-01-visual-consistency': new Set([
    '第 1 章 视觉与一致性（三/四视图、全景/全局图、角色/场景/道具/音色一致性）',
  ]),
  'ch-02-dialogue-audio': new Set(['第 2 章 台词、字幕与音频一致性']),
  'ch-03-video-pipeline': new Set([
    '第 3 章 视频生成全链路（文生图 / 文生视频 / 图生视频 / 参考多模态）',
  ]),
  'ch-04-director-camera': new Set(['第 4 章 导演转场与分镜运镜（景别 / 动作 / 运镜 / 特效）']),
  'ch-05-scriptwriting': new Set(['第 5 章 剧本创作（剧情创意、台词流畅搞笑、情节完善）']),
  'ch-06-depth-motion-ref': new Set([
    '第 6 章 白模 / 深度动作参考视频（DKT / yt-dlp 下载视频 → 深度捕捉）',
  ]),
  'ch-07-scene-3d-director': new Set([
    '第 7 章 场景三维与导演台（3D 素材、布局与人物站位参考生成）',
  ]),
}

export const LEGACY_DEFAULT_CHAPTER_SUMMARIES = {
  'ch-01-visual-consistency': new Set([
    '建立角色四视图、道具三视图、场景全局/全景图与角色音色资产库，彻底消除跨镜头脸崩、换装、穿帮与声线漂移。',
  ]),
  'ch-02-dialogue-audio': new Set([
    '掌握台词字数与镜头时长匹配、字幕时间轴精准对齐、以及多角色分轨音色绑定与原生音轨控制技巧。',
  ]),
  'ch-03-video-pipeline': new Set([
    '掌握 T2I、T2V、I2V 与多模态参考（文+图+音+视频）四大视频工作流选型、参数搭配与提示词四要素结构。',
  ]),
  'ch-04-director-camera': new Set([
    '用电影级景别阶梯、运镜语言、无缝转场技巧与克制特效，让 AI 漫剧告别 PPT 静态感，拥有大片节奏。',
  ]),
  'ch-05-scriptwriting': new Set([
    '掌握黄金 3 秒钩子、反差萌喜剧结构、台词去 AI 味润色方法与分集卡点节奏，写出让人停不下来的好剧本。',
  ]),
  'ch-06-depth-motion-ref': new Set([
    '掌握用平台内置 DKT / yt-dlp 下载线上动作视频，经素材库「深度捕捉」转为白模/深度动作参考视频，精准复刻高难度武打与舞蹈动作。',
  ]),
  'ch-07-scene-3d-director': new Set([
    '使用平台「场景三维」搭建 3D 空间、导入道具、布置机位与人物站位，作为导演台导出精准构图参考图驱动大片级出图/出片。',
    'Sculta 3D 素材、场景站位布局与机位参考生成',
  ]),
}

function isUneditedLegacyChapterTitle(row, defaultChapter) {
  const current = String(row?.title || '').trim()
  const target = String(defaultChapter.title || '').trim()
  if (current === target) return false
  const legacySet = LEGACY_DEFAULT_CHAPTER_TITLES[defaultChapter.id]
  return Boolean(legacySet && legacySet.has(current))
}

function isUneditedLegacyChapterSummary(row, defaultChapter) {
  const current = String(row?.summary || '').trim()
  const target = String(defaultChapter.summary || '').trim()
  if (current === target) return false
  const legacySet = LEGACY_DEFAULT_CHAPTER_SUMMARIES[defaultChapter.id]
  if (legacySet && legacySet.has(current)) return true
  const createdAt = String(row?.created_at || '').trim()
  const updatedAt = String(row?.updated_at || '').trim()
  if (!current && createdAt && updatedAt && createdAt === updatedAt) return true
  return false
}

/**
 * 存量默认 7 大章节幂等升级：
 * 1) 标题与一句话描述升级：若 title / summary 仍为未手工编辑过的历史默认长文案，自动幂等升级为精简标题与描述；
 * 2) 单源 Markdown 化升级：检测未手工编辑过的旧版默认章节（v1/v2/v3/v4/v5，即使用旧版 content_md 或旧独立 JSON 字段），
 *    自动幂等升级为最新单源富媒体 Markdown 正文，并同步清空旧独立 JSON 字段与 prompt_text，避免阅读页重复渲染；
 * 3) 管理员手工编辑过的标题、描述、正文或任意 JSON 块绝不被覆盖，且重复调用严格幂等（0 条更新）。
 */
export function upgradeLegacyDefaultChapters(d = getBillingDb()) {
  const upgradedIds = []
  runInDbTxn(d, (tx) => {
    const sel = tx.prepare(
      `SELECT id, course_id, sort_order, title, summary, content_md,
              prompt_text, prompts_json,
              media_json, showcase_media_json, good_example_json, bad_example_json,
              positive_examples_json, negative_examples_json, cases_json,
              created_at, updated_at
       FROM academy_chapters WHERE id = ?`,
    )
    const ts = nowIso()

    // 若默认主课程封面仍为空且标题未人工修改，幂等补齐默认封面图
    const courseRow = tx
      .prepare('SELECT id, title, cover_url FROM academy_courses WHERE id = ?')
      .get(DEFAULT_ACADEMY_COURSE_ID)
    if (
      courseRow &&
      !String(courseRow.cover_url || '').trim() &&
      String(courseRow.title || '').trim() === DEFAULT_ACADEMY_COURSE.title &&
      DEFAULT_ACADEMY_COURSE.cover_url
    ) {
      tx.prepare('UPDATE academy_courses SET cover_url = ?, updated_at = ? WHERE id = ?').run(
        DEFAULT_ACADEMY_COURSE.cover_url,
        ts,
        DEFAULT_ACADEMY_COURSE_ID,
      )
    }

    for (const ch of DEFAULT_ACADEMY_CHAPTERS) {
      const existing = sel.get(ch.id)
      if (!existing) continue
      const needsTitle = isUneditedLegacyChapterTitle(existing, ch)
      const needsSummary = isUneditedLegacyChapterSummary(existing, ch)
      const needsSingleSource = isUneditedLegacySingleSourceTarget(existing, ch)
      if (!needsTitle && !needsSummary && !needsSingleSource) continue

      const sets = []
      const params = []
      if (needsTitle) {
        sets.push('title = ?')
        params.push(ch.title)
      }
      if (needsSummary) {
        sets.push('summary = ?')
        params.push(ch.summary)
      }
      if (needsSingleSource) {
        sets.push(
          'content_md = ?',
          'prompt_text = ?',
          'prompts_json = ?',
          'media_json = ?',
          'showcase_media_json = ?',
          'good_example_json = ?',
          'bad_example_json = ?',
          'positive_examples_json = ?',
          'negative_examples_json = ?',
          'cases_json = ?',
        )
        params.push(
          ch.content_md,
          '',
          '[]',
          '[]',
          '[]',
          'null',
          'null',
          '[]',
          '[]',
          '[]',
        )
      }
      sets.push('updated_at = ?')
      params.push(ts, ch.id)
      tx.prepare(`UPDATE academy_chapters SET ${sets.join(', ')} WHERE id = ?`).run(...params)
      upgradedIds.push(ch.id)
    }
  })
  return { upgradedCount: upgradedIds.length, upgradedIds }
}

/** 幂等预置默认主课程与 7 大核心章节，并对存量未人工改动的旧版默认章节自动升级为单源 Markdown */
export function ensureAcademySeeded(d = getBillingDb()) {
  if (seededDbs.has(d)) return false
  const row = d.prepare('SELECT COUNT(*) AS cnt FROM academy_courses').get()
  if (Number(row?.cnt || 0) > 0) {
    const { upgradedCount } = upgradeLegacyDefaultChapters(d)
    seededDbs.add(d)
    return upgradedCount > 0
  }
  runInDbTxn(d, (tx) => {
    const again = tx.prepare('SELECT COUNT(*) AS cnt FROM academy_courses').get()
    if (Number(again?.cnt || 0) > 0) return
    const ts = nowIso()
    tx.prepare(
      `INSERT OR IGNORE INTO academy_courses
       (id, title, subtitle, description, cover_url, reward_credits, duration_days, sort_order, published, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      DEFAULT_ACADEMY_COURSE.id,
      DEFAULT_ACADEMY_COURSE.title,
      DEFAULT_ACADEMY_COURSE.subtitle,
      DEFAULT_ACADEMY_COURSE.description,
      DEFAULT_ACADEMY_COURSE.cover_url,
      DEFAULT_ACADEMY_COURSE.reward_credits,
      DEFAULT_ACADEMY_COURSE.duration_days,
      DEFAULT_ACADEMY_COURSE.sort_order,
      DEFAULT_ACADEMY_COURSE.published,
      ts,
      ts,
    )

    const insertCh = tx.prepare(
      `INSERT OR IGNORE INTO academy_chapters
       (id, course_id, sort_order, title, summary, content_md, prompt_text, prompts_json,
        media_json, showcase_media_json, good_example_json, bad_example_json,
        positive_examples_json, negative_examples_json, cases_json, published, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`,
    )
    for (const ch of DEFAULT_ACADEMY_CHAPTERS) {
      const promptsArr = ch.prompt_templates || ch.prompts || []
      const promptsJson = JSON.stringify(promptsArr)
      const mediaJson = JSON.stringify(ch.showcase_media || [])
      const posArr = ch.positive_examples || []
      const negArr = ch.negative_examples || []
      const goodObj = normalizeExampleOrNull(ch.positive_example ?? posArr[0] ?? null, null)
      const badObj = normalizeExampleOrNull(ch.negative_example ?? negArr[0] ?? null, null)
      const casesJson = JSON.stringify(ch.cases || [])
      insertCh.run(
        ch.id,
        ch.course_id,
        ch.sort_order,
        ch.title,
        ch.summary,
        ch.content_md,
        String(ch.prompt_text || ''),
        promptsJson,
        mediaJson,
        mediaJson,
        JSON.stringify(goodObj),
        JSON.stringify(badObj),
        JSON.stringify(posArr),
        JSON.stringify(negArr),
        casesJson,
        ts,
        ts,
      )
    }
  })
  seededDbs.add(d)
  return true
}

/**
 * 强查 billing.sqlite 账单记录：确认用户真实成功生成过 ≥1 张图片或 ≥1 个视频。
 *
 * 兼容两条账本路径：
 * 1. usage_events 中 cap IN ('image', 'video') 且 status = 'charged'（排除失败退款 refunded）；
 * 2. ledger_entries 中 type = 'usage' 且 amount_micro < 0 且 meta_json.cap / capability 为 image / video。
 */
export function checkUserCreationEligibility(userId, d = getBillingDb()) {
  if (!userId) {
    return {
      eligible: false,
      hasCreatedMedia: false,
      imageCount: 0,
      videoCount: 0,
      totalCount: 0,
    }
  }
  let usageImage = 0
  let usageVideo = 0
  const usageRows = d
    .prepare(
      `SELECT LOWER(cap) AS cap, COUNT(*) AS cnt
       FROM usage_events
       WHERE user_id = ?
         AND LOWER(cap) IN ('image', 'video')
         AND LOWER(COALESCE(status, 'charged')) = 'charged'
       GROUP BY LOWER(cap)`,
    )
    .all(userId)
  for (const r of usageRows) {
    if (r.cap === 'image') usageImage = Number(r.cnt || 0)
    if (r.cap === 'video') usageVideo = Number(r.cnt || 0)
  }

  let ledgerImage = 0
  let ledgerVideo = 0
  const ledgerRows = d
    .prepare(
      `SELECT meta_json
       FROM ledger_entries
       WHERE user_id = ?
         AND type = 'usage'
         AND amount_micro < 0`,
    )
    .all(userId)
  for (const r of ledgerRows) {
    const meta = safeJsonParse(r.meta_json, {})
    const cap = String(meta?.cap || meta?.capability || '').trim().toLowerCase()
    if (cap === 'image') ledgerImage++
    else if (cap === 'video') ledgerVideo++
  }

  const imageCount = Math.max(usageImage, ledgerImage)
  const videoCount = Math.max(usageVideo, ledgerVideo)
  const totalCount = imageCount + videoCount
  const eligible = imageCount >= 1 || videoCount >= 1
  return {
    eligible,
    hasCreatedMedia: eligible,
    imageCount,
    videoCount,
    totalCount,
  }
}

/**
 * 惰性检查并事务性处理 30 天到期自动退订：
 * 若报名处于 active 且 expires_at <= nowMs 且课程未全部完成，则自动置为 expired 并清空章节进度。
 * 终身领奖标记 reward_claimed / reward_granted 原样保留。
 */
export function reconcileEnrollmentExpiry(userId, courseId, nowMs = Date.now(), d = getBillingDb()) {
  const row = d
    .prepare('SELECT * FROM academy_enrollments WHERE user_id = ? AND course_id = ?')
    .get(userId, courseId)
  if (!row) return { expiredNow: false, enrollment: null }
  if (row.status !== 'active') return { expiredNow: false, enrollment: row }

  const expiresMs = parseTimestampMs(row.expires_at)
  if (!Number.isFinite(expiresMs) || expiresMs > nowMs) {
    return { expiredNow: false, enrollment: row }
  }

  return withBillingTxn((tx) => {
    const fresh = tx
      .prepare('SELECT * FROM academy_enrollments WHERE id = ?')
      .get(row.id)
    if (!fresh || fresh.status !== 'active') {
      return { expiredNow: false, enrollment: fresh || row }
    }
    const freshExpMs = parseTimestampMs(fresh.expires_at)
    if (!Number.isFinite(freshExpMs) || freshExpMs > nowMs) {
      return { expiredNow: false, enrollment: fresh }
    }
    const ts = nowIso(nowMs)
    tx.prepare(
      `UPDATE academy_enrollments
       SET status = 'expired', updated_at = ?
       WHERE id = ? AND status = 'active'`,
    ).run(ts, fresh.id)
    tx.prepare(
      `DELETE FROM academy_chapter_progress
       WHERE enrollment_id = ? OR (user_id = ? AND course_id = ?)`,
    ).run(fresh.id, userId, courseId)
    const updated = tx.prepare('SELECT * FROM academy_enrollments WHERE id = ?').get(fresh.id)
    return { expiredNow: true, enrollment: updated }
  })
}

function reconcileAllUserEnrollments(userId, nowMs = Date.now(), d = getBillingDb()) {
  const rows = d
    .prepare("SELECT course_id FROM academy_enrollments WHERE user_id = ? AND status = 'active'")
    .all(userId)
  const expiredCourseIds = new Set()
  for (const r of rows) {
    const out = reconcileEnrollmentExpiry(userId, r.course_id, nowMs, d)
    if (out.expiredNow) expiredCourseIds.add(r.course_id)
  }
  return expiredCourseIds
}

function formatEnrollment(row, nowMs = Date.now(), expiredNow = false) {
  if (!row) return null
  const expiresMs = parseTimestampMs(row.expires_at)
  const isActive = row.status === 'active'
  const remainingSeconds =
    isActive && Number.isFinite(expiresMs) ? Math.max(0, Math.floor((expiresMs - nowMs) / 1000)) : 0
  const remainingDays = remainingSeconds > 0 ? Math.ceil(remainingSeconds / 86400) : 0
  const rewardClaimed = Boolean(Number(row.reward_claimed || 0) || Number(row.reward_granted || 0))
  const rewardClaimedAt = row.reward_claimed_at || row.reward_granted_at || null
  const isExpired = row.status === 'expired'
  return {
    id: Number(row.id),
    userId: Number(row.user_id),
    user_id: Number(row.user_id),
    courseId: String(row.course_id),
    course_id: String(row.course_id),
    status: String(row.status),
    enrolledAt: String(row.enrolled_at),
    enrolled_at: String(row.enrolled_at),
    expiresAt: String(row.expires_at),
    expires_at: String(row.expires_at),
    completedAt: row.completed_at || null,
    completed_at: row.completed_at || null,
    remainingSeconds,
    remaining_seconds: remainingSeconds,
    remainingDays,
    remaining_days: remainingDays,
    rewardClaimed,
    reward_claimed: rewardClaimed,
    rewardClaimedAt,
    reward_claimed_at: rewardClaimedAt,
    rewardGranted: rewardClaimed,
    reward_granted: rewardClaimed ? 1 : 0,
    rewardGrantedAt: rewardClaimedAt,
    reward_granted_at: rewardClaimedAt,
    expired: isExpired,
    expiredNow: Boolean(expiredNow),
    justExpired: Boolean(expiredNow),
    just_expired: Boolean(expiredNow),
    autoUnsubscribed: isExpired,
    notice: isExpired ? EXPIRED_NOTICE : '',
    updatedAt: String(row.updated_at || ''),
    updated_at: String(row.updated_at || ''),
  }
}

function enrichExampleForDisplay(ex) {
  if (!ex || typeof ex !== 'object' || Array.isArray(ex)) return ex
  const points = Array.isArray(ex.points)
    ? ex.points
    : Array.isArray(ex.highlights)
      ? ex.highlights
      : Array.isArray(ex.pitfalls)
        ? ex.pitfalls
        : undefined
  const descParts = []
  if (ex.description) descParts.push(String(ex.description))
  else {
    if (ex.explanation) descParts.push(String(ex.explanation))
    if (ex.fix) descParts.push(`改进建议：${String(ex.fix)}`)
  }
  const description = descParts.join(' ')
  return {
    ...ex,
    ...(description ? { description } : {}),
    ...(points && points.length > 0 ? { points } : {}),
  }
}

function formatSingleExampleOrNull(rawJson, fallbackList = []) {
  const parsed = safeJsonParse(rawJson, null)
  if (parsed && typeof parsed === 'object' && !Array.isArray(parsed) && Object.keys(parsed).length > 0) {
    return enrichExampleForDisplay(parsed)
  }
  const first = Array.isArray(fallbackList) ? fallbackList[0] : null
  if (first && typeof first === 'object' && !Array.isArray(first) && Object.keys(first).length > 0) {
    return first
  }
  return null
}

function formatChapter(row, completedMap = null) {
  const prompts = safeJsonParse(row.prompts_json, [])
  const showcaseMedia = normalizeMediaList(safeJsonParse(row.showcase_media_json || row.media_json, []), [])
  const positiveExamples = safeJsonParse(row.positive_examples_json, []).map(enrichExampleForDisplay)
  const negativeExamples = safeJsonParse(row.negative_examples_json, []).map(enrichExampleForDisplay)
  const goodExample = formatSingleExampleOrNull(row.good_example_json, positiveExamples)
  const badExample = formatSingleExampleOrNull(row.bad_example_json, negativeExamples)
  const cases = normalizeCaseList(safeJsonParse(row.cases_json, []), [])
  const completedAt = completedMap ? completedMap.get(String(row.id)) || null : null
  return {
    id: String(row.id),
    courseId: String(row.course_id),
    course_id: String(row.course_id),
    sortOrder: Number(row.sort_order || 0),
    sort_order: Number(row.sort_order || 0),
    title: String(row.title || ''),
    summary: String(row.summary || ''),
    contentMd: String(row.content_md || ''),
    content_md: String(row.content_md || ''),
    promptText: String(row.prompt_text || ''),
    prompt_text: String(row.prompt_text || ''),
    prompts,
    prompts_json: prompts,
    promptTemplates: prompts,
    prompt_templates: prompts,
    media: showcaseMedia,
    media_json: showcaseMedia,
    showcaseMedia,
    showcase_media: showcaseMedia,
    showcase_media_json: showcaseMedia,
    goodExample,
    good_example: goodExample,
    good_example_json: goodExample,
    positiveExample: goodExample,
    positive_example: goodExample,
    badExample,
    bad_example: badExample,
    bad_example_json: badExample,
    negativeExample: badExample,
    negative_example: badExample,
    positiveExamples,
    positive_examples: positiveExamples,
    positive_examples_json: positiveExamples,
    negativeExamples,
    negative_examples: negativeExamples,
    negative_examples_json: negativeExamples,
    cases,
    cases_json: cases,
    published: Boolean(Number(row.published ?? 1)),
    completed: Boolean(completedAt),
    completedAt,
    completed_at: completedAt,
    createdAt: String(row.created_at || ''),
    created_at: String(row.created_at || ''),
    updatedAt: String(row.updated_at || ''),
    updated_at: String(row.updated_at || ''),
  }
}

function formatCourseBase(row) {
  return {
    id: String(row.id),
    title: String(row.title || ''),
    subtitle: String(row.subtitle || ''),
    description: String(row.description || ''),
    coverUrl: String(row.cover_url || ''),
    cover_url: String(row.cover_url || ''),
    rewardCredits: Number(row.reward_credits ?? DEFAULT_REWARD_CREDITS),
    reward_credits: Number(row.reward_credits ?? DEFAULT_REWARD_CREDITS),
    durationDays: Number(row.duration_days ?? DEFAULT_DURATION_DAYS),
    duration_days: Number(row.duration_days ?? DEFAULT_DURATION_DAYS),
    sortOrder: Number(row.sort_order || 0),
    sort_order: Number(row.sort_order || 0),
    published: Boolean(Number(row.published ?? 1)),
    createdAt: String(row.created_at || ''),
    created_at: String(row.created_at || ''),
    updatedAt: String(row.updated_at || ''),
    updated_at: String(row.updated_at || ''),
  }
}

function getUserCourseCompletedMap(d, userId, courseId) {
  const map = new Map()
  if (!userId) return map
  const rows = d
    .prepare('SELECT chapter_id, completed_at FROM academy_chapter_progress WHERE user_id = ? AND course_id = ?')
    .all(userId, courseId)
  for (const r of rows) {
    map.set(String(r.chapter_id), String(r.completed_at))
  }
  return map
}

export function listCourses({ session = null, includeUnpublished = false, nowMs = Date.now() } = {}) {
  const d = getBillingDb()
  ensureAcademySeeded(d)

  const allowUnpublished = Boolean(includeUnpublished && session?.isAdmin)
  const userId = session?.userId || null
  const expiredNowSet = userId ? reconcileAllUserEnrollments(userId, nowMs, d) : new Set()
  const eligibility = userId ? checkUserCreationEligibility(userId, d) : null

  const courseRows = d
    .prepare(
      `SELECT * FROM academy_courses
       ${allowUnpublished ? '' : 'WHERE published = 1'}
       ORDER BY sort_order ASC, created_at ASC, id ASC`,
    )
    .all()

  const courses = courseRows.map((cRow) => {
    const chRows = d
      .prepare(
        `SELECT * FROM academy_chapters
         WHERE course_id = ? ${allowUnpublished ? '' : 'AND published = 1'}
         ORDER BY sort_order ASC, created_at ASC, id ASC`,
      )
      .all(cRow.id)
    const completedMap = userId ? getUserCourseCompletedMap(d, userId, cRow.id) : new Map()
    const chapters = chRows.map((ch) => formatChapter(ch, completedMap))
    const publishedChapterIds = new Set(chRows.filter((ch) => Number(ch.published ?? 1) === 1).map((ch) => String(ch.id)))
    const completedChapterIds = [...completedMap.keys()].filter((cid) => publishedChapterIds.has(cid))
    const totalChapters = publishedChapterIds.size
    const enrollmentRow = userId
      ? d.prepare('SELECT * FROM academy_enrollments WHERE user_id = ? AND course_id = ?').get(userId, cRow.id)
      : null
    const enrollment = formatEnrollment(enrollmentRow, nowMs, expiredNowSet.has(cRow.id))
    const percent = totalChapters > 0 ? Math.min(100, Math.round((completedChapterIds.length / totalChapters) * 100)) : 0
    return {
      ...formatCourseBase(cRow),
      chapterCount: totalChapters,
      chapter_count: totalChapters,
      completedCount: completedChapterIds.length,
      completed_count: completedChapterIds.length,
      completedChapterIds,
      completed_chapter_ids: completedChapterIds,
      percent,
      enrollment,
      chapters,
    }
  })

  return {
    ok: true,
    courses,
    eligibility,
    user: session
      ? {
          id: session.userId,
          email: session.email,
          role: resolveUserRole(session),
          isAdmin: Boolean(session.isAdmin),
        }
      : null,
  }
}

export function getCourseDetail(courseId, { session = null, includeUnpublished = false, nowMs = Date.now() } = {}) {
  const d = getBillingDb()
  ensureAcademySeeded(d)

  const allowUnpublished = Boolean(includeUnpublished && session?.isAdmin)
  const cRow = d.prepare('SELECT * FROM academy_courses WHERE id = ?').get(courseId)
  if (!cRow || (!allowUnpublished && Number(cRow.published ?? 1) !== 1)) {
    throw academyError('课程不存在', 404, 'course_not_found')
  }

  const userId = session?.userId || null
  let expiredNow = false
  let enrollmentRow = null
  if (userId) {
    const rec = reconcileEnrollmentExpiry(userId, cRow.id, nowMs, d)
    expiredNow = rec.expiredNow
    enrollmentRow = rec.enrollment
  }

  const chRows = d
    .prepare(
      `SELECT * FROM academy_chapters
       WHERE course_id = ? ${allowUnpublished ? '' : 'AND published = 1'}
       ORDER BY sort_order ASC, created_at ASC, id ASC`,
    )
    .all(cRow.id)

  const completedMap = userId ? getUserCourseCompletedMap(d, userId, cRow.id) : new Map()
  const chapters = chRows.map((ch) => formatChapter(ch, completedMap))
  const publishedIds = new Set(chRows.filter((ch) => Number(ch.published ?? 1) === 1).map((ch) => String(ch.id)))
  const completedChapterIds = [...completedMap.keys()].filter((cid) => publishedIds.has(cid))
  const totalChapters = publishedIds.size
  const percent = totalChapters > 0 ? Math.min(100, Math.round((completedChapterIds.length / totalChapters) * 100)) : 0
  const enrollment = formatEnrollment(enrollmentRow, nowMs, expiredNow)
  const eligibility = userId ? checkUserCreationEligibility(userId, d) : null

  const course = {
    ...formatCourseBase(cRow),
    chapterCount: totalChapters,
    chapter_count: totalChapters,
    completedCount: completedChapterIds.length,
    completed_count: completedChapterIds.length,
    completedChapterIds,
    completed_chapter_ids: completedChapterIds,
    percent,
    enrollment,
    chapters,
  }

  return {
    ok: true,
    course,
    chapters,
    enrollment,
    progress: {
      completedCount: completedChapterIds.length,
      completed_count: completedChapterIds.length,
      totalChapters,
      total_chapters: totalChapters,
      completedChapterIds,
      completed_chapter_ids: completedChapterIds,
      percent,
    },
    eligibility,
    expiredNow,
  }
}

export function enrollCourse(courseId, session, opts = {}) {
  const nowMs = opts.nowMs ?? Date.now()
  const restart = Boolean(opts.restart)
  const d = getBillingDb()
  ensureAcademySeeded(d)

  const cRow = d.prepare('SELECT * FROM academy_courses WHERE id = ?').get(courseId)
  if (!cRow || (!session?.isAdmin && Number(cRow.published ?? 1) !== 1)) {
    throw academyError('课程不存在', 404, 'course_not_found')
  }

  const durationDays = Math.max(1, Math.round(Number(cRow.duration_days ?? DEFAULT_DURATION_DAYS) || DEFAULT_DURATION_DAYS))

  const result = withBillingTxn((tx) => {
    reconcileEnrollmentExpiry(session.userId, cRow.id, nowMs, tx)
    const existing = tx
      .prepare('SELECT * FROM academy_enrollments WHERE user_id = ? AND course_id = ?')
      .get(session.userId, cRow.id)

    const ts = nowIso(nowMs)
    const expIso = nowIso(nowMs + durationDays * DAY_MS)

    if (!existing) {
      tx.prepare(
        `INSERT INTO academy_enrollments
         (user_id, course_id, status, enrolled_at, expires_at, completed_at,
          reward_claimed, reward_claimed_at, reward_granted, reward_granted_at, created_at, updated_at)
         VALUES (?, ?, 'active', ?, ?, NULL, 0, NULL, 0, NULL, ?, ?)`,
      ).run(session.userId, cRow.id, ts, expIso, ts, ts)
      const created = tx
        .prepare('SELECT * FROM academy_enrollments WHERE user_id = ? AND course_id = ?')
        .get(session.userId, cRow.id)
      return { enrollmentRow: created, alreadyEnrolled: false, reEnrolled: false, alreadyCompleted: false }
    }

    if (existing.status === 'active') {
      return { enrollmentRow: existing, alreadyEnrolled: true, reEnrolled: false, alreadyCompleted: false }
    }

    if (existing.status === 'completed' && !restart) {
      return { enrollmentRow: existing, alreadyEnrolled: true, reEnrolled: false, alreadyCompleted: true }
    }

    // 超期退订后重新报名（或完课后显式重学）：清零本章进度，重置 30 天有效期，终身领奖字段严格保留！
    tx.prepare(
      'DELETE FROM academy_chapter_progress WHERE enrollment_id = ? OR (user_id = ? AND course_id = ?)',
    ).run(existing.id, session.userId, cRow.id)
    tx.prepare(
      `UPDATE academy_enrollments
       SET status = 'active',
           enrolled_at = ?,
           expires_at = ?,
           completed_at = NULL,
           updated_at = ?
       WHERE id = ?`,
    ).run(ts, expIso, ts, existing.id)
    const refreshed = tx.prepare('SELECT * FROM academy_enrollments WHERE id = ?').get(existing.id)
    return { enrollmentRow: refreshed, alreadyEnrolled: false, reEnrolled: true, alreadyCompleted: false }
  })

  const completedMap = getUserCourseCompletedMap(d, session.userId, cRow.id)
  const publishedRows = d
    .prepare('SELECT id FROM academy_chapters WHERE course_id = ? AND published = 1')
    .all(cRow.id)
  const publishedSet = new Set(publishedRows.map((r) => String(r.id)))
  const completedChapterIds = [...completedMap.keys()].filter((cid) => publishedSet.has(cid))
  const totalChapters = publishedSet.size
  const percent = totalChapters > 0 ? Math.min(100, Math.round((completedChapterIds.length / totalChapters) * 100)) : 0

  return {
    ok: true,
    feeCredits: 0,
    fee_credits: 0,
    alreadyEnrolled: result.alreadyEnrolled,
    reEnrolled: result.reEnrolled,
    alreadyCompleted: result.alreadyCompleted,
    enrollment: formatEnrollment(result.enrollmentRow, nowMs, false),
    progress: {
      completedCount: completedChapterIds.length,
      completed_count: completedChapterIds.length,
      totalChapters,
      total_chapters: totalChapters,
      completedChapterIds,
      completed_chapter_ids: completedChapterIds,
      percent,
    },
    eligibility: checkUserCreationEligibility(session.userId, d),
  }
}

export function completeChapter({ courseId = '', chapterId, session, nowMs = Date.now() }) {
  const d = getBillingDb()
  ensureAcademySeeded(d)

  const chRow = courseId
    ? d.prepare('SELECT * FROM academy_chapters WHERE id = ? AND course_id = ?').get(chapterId, courseId)
    : d.prepare('SELECT * FROM academy_chapters WHERE id = ?').get(chapterId)
  if (!chRow || (!session?.isAdmin && Number(chRow.published ?? 1) !== 1)) {
    throw academyError('章节不存在', 404, 'chapter_not_found')
  }

  const resolvedCourseId = String(chRow.course_id)
  const cRow = d.prepare('SELECT * FROM academy_courses WHERE id = ?').get(resolvedCourseId)
  if (!cRow || (!session?.isAdmin && Number(cRow.published ?? 1) !== 1)) {
    throw academyError('课程不存在', 404, 'course_not_found')
  }

  // 1) 惰性校验 30 天到期：若超期则事务性自动退订并清空进度
  const rec = reconcileEnrollmentExpiry(session.userId, resolvedCourseId, nowMs, d)
  if (!rec.enrollment) {
    throw academyError('请先免费报名该课程后再标记章节完成', 400, 'not_enrolled')
  }
  if (rec.enrollment.status === 'expired') {
    throw academyError(
      '您的报名已超过 30 天未完成，系统已自动退订并清空进度，请重新免费报名后继续学习',
      400,
      'enrollment_expired',
      {
        expired: true,
        expiredNow: rec.expiredNow,
        enrollment: formatEnrollment(rec.enrollment, nowMs, rec.expiredNow),
      },
    )
  }

  // 2) 强查 billing.sqlite 账单：确认用户真实成功生成过 ≥1 张图片或 ≥1 个视频
  const eligibility = checkUserCreationEligibility(session.userId, d)
  if (!eligibility.eligible) {
    throw academyError(CREATION_REQUIRED_MSG, 400, 'creation_required', { eligibility })
  }

  // 3) 事务内打勾章节完成；若全部章节完成则自动发放 1 积分（终身幂等）
  const rewardAmount = Math.max(0, Number(cRow.reward_credits ?? DEFAULT_REWARD_CREDITS) || 0)

  const txOut = withBillingTxn((tx) => {
    const enroll = tx
      .prepare('SELECT * FROM academy_enrollments WHERE user_id = ? AND course_id = ?')
      .get(session.userId, resolvedCourseId)
    if (!enroll || enroll.status === 'expired') {
      throw academyError(
        '您的报名已超过 30 天未完成，系统已自动退订并清空进度，请重新免费报名后继续学习',
        400,
        'enrollment_expired',
      )
    }

    const ts = nowIso(nowMs)
    const existedProg = tx
      .prepare('SELECT id FROM academy_chapter_progress WHERE user_id = ? AND chapter_id = ?')
      .get(session.userId, chRow.id)
    if (!existedProg) {
      tx.prepare(
        `INSERT INTO academy_chapter_progress (enrollment_id, user_id, course_id, chapter_id, completed_at)
         VALUES (?, ?, ?, ?, ?)`,
      ).run(enroll.id, session.userId, resolvedCourseId, chRow.id, ts)
    }

    const publishedIds = tx
      .prepare('SELECT id FROM academy_chapters WHERE course_id = ? AND published = 1')
      .all(resolvedCourseId)
      .map((r) => String(r.id))
    const publishedSet = new Set(publishedIds)
    const progressRows = tx
      .prepare('SELECT chapter_id FROM academy_chapter_progress WHERE user_id = ? AND course_id = ?')
      .all(session.userId, resolvedCourseId)
    const completedChapterIds = progressRows.map((r) => String(r.chapter_id)).filter((id) => publishedSet.has(id))
    const totalChapters = publishedIds.length
    const courseCompleted = totalChapters > 0 && completedChapterIds.length >= totalChapters

    let rewardGranted = false
    let rewardCreditsGranted = 0

    if (courseCompleted) {
      tx.prepare(
        `UPDATE academy_enrollments
         SET status = 'completed',
             completed_at = COALESCE(completed_at, ?),
             updated_at = ?
         WHERE id = ?`,
      ).run(ts, ts, enroll.id)

      const alreadyLedger = tx
        .prepare(
          `SELECT id FROM ledger_entries
           WHERE user_id = ? AND type = 'academy_reward' AND ref_type = 'academy_course' AND ref_id = ?
           LIMIT 1`,
        )
        .get(session.userId, resolvedCourseId)

      const alreadyFlagged = Boolean(Number(enroll.reward_claimed || 0) || Number(enroll.reward_granted || 0))

      if (!alreadyFlagged && !alreadyLedger && rewardAmount > 0) {
        const upd = tx
          .prepare(
            `UPDATE academy_enrollments
             SET reward_claimed = 1,
                 reward_claimed_at = ?,
                 reward_granted = 1,
                 reward_granted_at = ?,
                 updated_at = ?
             WHERE id = ? AND reward_claimed = 0 AND reward_granted = 0`,
          )
          .run(ts, ts, ts, enroll.id)

        if (upd.changes === 1) {
          creditWallet(session.userId, rewardAmount, 'academy_reward', 'academy_course', resolvedCourseId, {
            reason: `学院完课奖励：${cRow.title}`,
            course_id: resolvedCourseId,
            course_title: cRow.title,
          })
          rewardGranted = true
          rewardCreditsGranted = rewardAmount
        }
      } else if (alreadyLedger && !alreadyFlagged) {
        // 防御性对齐：若账本已有记录但 enrollment 标记缺失，补齐幂等标记且绝不二次发奖
        tx.prepare(
          `UPDATE academy_enrollments
           SET reward_claimed = 1,
               reward_claimed_at = COALESCE(reward_claimed_at, ?),
               reward_granted = 1,
               reward_granted_at = COALESCE(reward_granted_at, ?),
               updated_at = ?
           WHERE id = ?`,
        ).run(ts, ts, ts, enroll.id)
      }
    }

    const freshEnroll = tx.prepare('SELECT * FROM academy_enrollments WHERE id = ?').get(enroll.id)
    return {
      alreadyCompleted: Boolean(existedProg),
      completedChapterIds,
      totalChapters,
      courseCompleted,
      rewardGranted,
      rewardCreditsGranted,
      enrollmentRow: freshEnroll,
    }
  })

  const enrollment = formatEnrollment(txOut.enrollmentRow, nowMs, false)
  const percent =
    txOut.totalChapters > 0
      ? Math.min(100, Math.round((txOut.completedChapterIds.length / txOut.totalChapters) * 100))
      : 0

  return {
    ok: true,
    completed: true,
    alreadyCompleted: txOut.alreadyCompleted,
    courseId: resolvedCourseId,
    course_id: resolvedCourseId,
    chapterId: String(chRow.id),
    chapter_id: String(chRow.id),
    completedCount: txOut.completedChapterIds.length,
    completed_count: txOut.completedChapterIds.length,
    totalChapters: txOut.totalChapters,
    total_chapters: txOut.totalChapters,
    completedChapterIds: txOut.completedChapterIds,
    completed_chapter_ids: txOut.completedChapterIds,
    percent,
    courseCompleted: txOut.courseCompleted,
    course_completed: txOut.courseCompleted,
    rewardGranted: txOut.rewardGranted,
    reward_granted: txOut.rewardGranted,
    rewardClaimed: Boolean(enrollment?.rewardClaimed),
    reward_claimed: Boolean(enrollment?.rewardClaimed),
    rewardCredits: txOut.rewardCreditsGranted,
    reward_credits: txOut.rewardCreditsGranted,
    enrollment,
    wallet: getWalletSummary(session.userId),
    eligibility,
  }
}

export function createCourse(body = {}) {
  const d = getBillingDb()
  ensureAcademySeeded(d)
  const title = String(body.title || '').trim()
  if (!title) throw academyError('课程标题不能为空', 400, 'invalid_title')

  const id = String(body.id || '').trim() || slugId('course')
  const exists = d.prepare('SELECT id FROM academy_courses WHERE id = ?').get(id)
  if (exists) throw academyError('课程 ID 已存在', 409, 'course_exists')

  const subtitle = String(body.subtitle || '')
  const description = String(body.description || '')
  const coverUrl = String(firstDefined(body.coverUrl, body.cover_url, ''))
  const rewardRaw = firstDefined(body.rewardCredits, body.reward_credits, DEFAULT_REWARD_CREDITS)
  const rewardCredits = Math.max(0, Number.isFinite(Number(rewardRaw)) ? Number(rewardRaw) : DEFAULT_REWARD_CREDITS)
  const durRaw = firstDefined(body.durationDays, body.duration_days, DEFAULT_DURATION_DAYS)
  const durationDays = Math.max(1, Math.round(Number(durRaw) || DEFAULT_DURATION_DAYS))
  const maxOrderRow = d.prepare('SELECT COALESCE(MAX(sort_order), 0) AS max_order FROM academy_courses').get()
  const sortRaw = firstDefined(body.sortOrder, body.sort_order)
  const sortOrder =
    sortRaw !== undefined ? Math.max(0, Math.round(Number(sortRaw) || 0)) : Number(maxOrderRow?.max_order || 0) + 1
  const published = toBoolInt(body.published, 1)
  const ts = nowIso()

  d.prepare(
    `INSERT INTO academy_courses
     (id, title, subtitle, description, cover_url, reward_credits, duration_days, sort_order, published, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(id, title, subtitle, description, coverUrl, rewardCredits, durationDays, sortOrder, published, ts, ts)

  const row = d.prepare('SELECT * FROM academy_courses WHERE id = ?').get(id)
  return { ok: true, course: { ...formatCourseBase(row), chapterCount: 0, chapter_count: 0, chapters: [] } }
}

export function updateCourse(courseId, body = {}) {
  const d = getBillingDb()
  ensureAcademySeeded(d)
  const existing = d.prepare('SELECT * FROM academy_courses WHERE id = ?').get(courseId)
  if (!existing) throw academyError('课程不存在', 404, 'course_not_found')

  const title = body.title !== undefined ? String(body.title || '').trim() : String(existing.title)
  if (!title) throw academyError('课程标题不能为空', 400, 'invalid_title')

  const subtitle = body.subtitle !== undefined ? String(body.subtitle ?? '') : String(existing.subtitle || '')
  const description = body.description !== undefined ? String(body.description ?? '') : String(existing.description || '')
  const coverRaw = firstDefined(body.coverUrl, body.cover_url)
  const coverUrl = coverRaw !== undefined ? String(coverRaw ?? '') : String(existing.cover_url || '')
  const rewardRaw = firstDefined(body.rewardCredits, body.reward_credits)
  const rewardCredits =
    rewardRaw !== undefined ? Math.max(0, Number(rewardRaw) || 0) : Number(existing.reward_credits ?? DEFAULT_REWARD_CREDITS)
  const durRaw = firstDefined(body.durationDays, body.duration_days)
  const durationDays =
    durRaw !== undefined ? Math.max(1, Math.round(Number(durRaw) || DEFAULT_DURATION_DAYS)) : Number(existing.duration_days ?? DEFAULT_DURATION_DAYS)
  const sortRaw = firstDefined(body.sortOrder, body.sort_order)
  const sortOrder = sortRaw !== undefined ? Math.max(0, Math.round(Number(sortRaw) || 0)) : Number(existing.sort_order || 0)
  const published = body.published !== undefined ? toBoolInt(body.published, 1) : Number(existing.published ?? 1)
  const ts = nowIso()

  d.prepare(
    `UPDATE academy_courses
     SET title = ?, subtitle = ?, description = ?, cover_url = ?, reward_credits = ?,
         duration_days = ?, sort_order = ?, published = ?, updated_at = ?
     WHERE id = ?`,
  ).run(title, subtitle, description, coverUrl, rewardCredits, durationDays, sortOrder, published, ts, courseId)

  const updated = d.prepare('SELECT * FROM academy_courses WHERE id = ?').get(courseId)
  const chCount = Number(
    d.prepare('SELECT COUNT(*) AS cnt FROM academy_chapters WHERE course_id = ?').get(courseId)?.cnt || 0,
  )
  return { ok: true, course: { ...formatCourseBase(updated), chapterCount: chCount, chapter_count: chCount } }
}

export function deleteCourse(courseId) {
  const d = getBillingDb()
  ensureAcademySeeded(d)
  const existing = d.prepare('SELECT id FROM academy_courses WHERE id = ?').get(courseId)
  if (!existing) throw academyError('课程不存在', 404, 'course_not_found')

  withBillingTxn((tx) => {
    tx.prepare('DELETE FROM academy_chapter_progress WHERE course_id = ?').run(courseId)
    tx.prepare('DELETE FROM academy_enrollments WHERE course_id = ?').run(courseId)
    tx.prepare('DELETE FROM academy_chapters WHERE course_id = ?').run(courseId)
    tx.prepare('DELETE FROM academy_courses WHERE id = ?').run(courseId)
  })
  return { ok: true, deleted: true, courseId, course_id: courseId }
}

export function createChapter(courseId, body = {}) {
  const d = getBillingDb()
  ensureAcademySeeded(d)
  const resolvedCourseId = String(courseId || firstDefined(body.courseId, body.course_id, '')).trim()
  if (!resolvedCourseId) throw academyError('缺少所属课程 ID', 400, 'course_id_required')

  const course = d.prepare('SELECT id FROM academy_courses WHERE id = ?').get(resolvedCourseId)
  if (!course) throw academyError('课程不存在', 404, 'course_not_found')

  const fields = normalizeChapterWriteFields(body, null)
  if (!fields.title) throw academyError('章节标题不能为空', 400, 'invalid_title')

  const id = String(body.id || '').trim() || slugId('ch')
  const exists = d.prepare('SELECT id FROM academy_chapters WHERE id = ?').get(id)
  if (exists) throw academyError('章节 ID 已存在', 409, 'chapter_exists')

  if (firstDefined(body.sortOrder, body.sort_order) === undefined) {
    const maxRow = d
      .prepare('SELECT COALESCE(MAX(sort_order), 0) AS max_order FROM academy_chapters WHERE course_id = ?')
      .get(resolvedCourseId)
    fields.sort_order = Number(maxRow?.max_order || 0) + 1
  }

  const ts = nowIso()
  d.prepare(
    `INSERT INTO academy_chapters
     (id, course_id, sort_order, title, summary, content_md, prompt_text, prompts_json,
      media_json, showcase_media_json, good_example_json, bad_example_json,
      positive_examples_json, negative_examples_json, cases_json, published, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    id,
    resolvedCourseId,
    fields.sort_order,
    fields.title,
    fields.summary,
    fields.content_md,
    fields.prompt_text,
    fields.prompts_json,
    fields.media_json,
    fields.showcase_media_json,
    fields.good_example_json,
    fields.bad_example_json,
    fields.positive_examples_json,
    fields.negative_examples_json,
    fields.cases_json,
    fields.published,
    ts,
    ts,
  )

  const row = d.prepare('SELECT * FROM academy_chapters WHERE id = ?').get(id)
  return { ok: true, chapter: formatChapter(row) }
}

export function updateChapter(chapterId, body = {}, courseId = '') {
  const d = getBillingDb()
  ensureAcademySeeded(d)
  const existing = courseId
    ? d.prepare('SELECT * FROM academy_chapters WHERE id = ? AND course_id = ?').get(chapterId, courseId)
    : d.prepare('SELECT * FROM academy_chapters WHERE id = ?').get(chapterId)
  if (!existing) throw academyError('章节不存在', 404, 'chapter_not_found')

  const fields = normalizeChapterWriteFields(body, existing)
  if (!fields.title) throw academyError('章节标题不能为空', 400, 'invalid_title')

  const ts = nowIso()
  d.prepare(
    `UPDATE academy_chapters
     SET sort_order = ?, title = ?, summary = ?, content_md = ?, prompt_text = ?,
         prompts_json = ?, media_json = ?, showcase_media_json = ?,
         good_example_json = ?, bad_example_json = ?,
         positive_examples_json = ?, negative_examples_json = ?,
         cases_json = ?, published = ?, updated_at = ?
     WHERE id = ?`,
  ).run(
    fields.sort_order,
    fields.title,
    fields.summary,
    fields.content_md,
    fields.prompt_text,
    fields.prompts_json,
    fields.media_json,
    fields.showcase_media_json,
    fields.good_example_json,
    fields.bad_example_json,
    fields.positive_examples_json,
    fields.negative_examples_json,
    fields.cases_json,
    fields.published,
    ts,
    existing.id,
  )

  const updated = d.prepare('SELECT * FROM academy_chapters WHERE id = ?').get(existing.id)
  return { ok: true, chapter: formatChapter(updated) }
}

export function deleteChapter(chapterId, courseId = '') {
  const d = getBillingDb()
  ensureAcademySeeded(d)
  const existing = courseId
    ? d.prepare('SELECT id, course_id FROM academy_chapters WHERE id = ? AND course_id = ?').get(chapterId, courseId)
    : d.prepare('SELECT id, course_id FROM academy_chapters WHERE id = ?').get(chapterId)
  if (!existing) throw academyError('章节不存在', 404, 'chapter_not_found')

  withBillingTxn((tx) => {
    tx.prepare('DELETE FROM academy_chapter_progress WHERE chapter_id = ?').run(existing.id)
    tx.prepare('DELETE FROM academy_chapters WHERE id = ?').run(existing.id)
  })
  return {
    ok: true,
    deleted: true,
    chapterId: String(existing.id),
    chapter_id: String(existing.id),
    courseId: String(existing.course_id),
    course_id: String(existing.course_id),
  }
}

function requireLoggedIn(req, res) {
  const session = getSessionFromRequest(req)
  if (!session) {
    json(res, 401, { ok: false, kind: 'auth', code: 'login_required', message: '请先登录' })
    return null
  }
  return session
}

function decodeSeg(seg) {
  try {
    return decodeURIComponent(String(seg || ''))
  } catch {
    return String(seg || '')
  }
}

// ==================== 管理员多模态文件上传与只读访问 ====================

const ACADEMY_UPLOAD_ALLOWLIST = {
  // image
  '.png': { kind: 'image', mime: 'image/png' },
  '.jpg': { kind: 'image', mime: 'image/jpeg' },
  '.jpeg': { kind: 'image', mime: 'image/jpeg' },
  '.webp': { kind: 'image', mime: 'image/webp' },
  '.gif': { kind: 'image', mime: 'image/gif' },
  '.svg': { kind: 'image', mime: 'image/svg+xml' },
  // audio
  '.mp3': { kind: 'audio', mime: 'audio/mpeg' },
  '.wav': { kind: 'audio', mime: 'audio/wav' },
  '.m4a': { kind: 'audio', mime: 'audio/mp4' },
  '.ogg': { kind: 'audio', mime: 'audio/ogg' },
  '.aac': { kind: 'audio', mime: 'audio/aac' },
  '.flac': { kind: 'audio', mime: 'audio/flac' },
  // video
  '.mp4': { kind: 'video', mime: 'video/mp4' },
  '.webm': { kind: 'video', mime: 'video/webm' },
  '.mov': { kind: 'video', mime: 'video/quicktime' },
  '.m4v': { kind: 'video', mime: 'video/x-m4v' },
  // file
  '.pdf': { kind: 'file', mime: 'application/pdf' },
  '.zip': { kind: 'file', mime: 'application/zip' },
  '.txt': { kind: 'file', mime: 'text/plain; charset=utf-8' },
  '.md': { kind: 'file', mime: 'text/markdown; charset=utf-8' },
  '.markdown': { kind: 'file', mime: 'text/markdown; charset=utf-8' },
  '.docx': {
    kind: 'file',
    mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  },
  '.xlsx': {
    kind: 'file',
    mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  },
  '.pptx': {
    kind: 'file',
    mime: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  },
  '.doc': { kind: 'file', mime: 'application/msword' },
  '.xls': { kind: 'file', mime: 'application/vnd.ms-excel' },
  '.ppt': { kind: 'file', mime: 'application/vnd.ms-powerpoint' },
  '.json': { kind: 'file', mime: 'application/json; charset=utf-8' },
  '.csv': { kind: 'file', mime: 'text/csv; charset=utf-8' },
  '.glb': { kind: 'file', mime: 'model/gltf-binary' },
  '.gltf': { kind: 'file', mime: 'model/gltf+json' },
  '.srt': { kind: 'file', mime: 'text/plain; charset=utf-8' },
  '.vtt': { kind: 'file', mime: 'text/vtt; charset=utf-8' },
  '.yaml': { kind: 'file', mime: 'text/plain; charset=utf-8' },
  '.yml': { kind: 'file', mime: 'text/plain; charset=utf-8' },
  '.xml': { kind: 'file', mime: 'application/xml; charset=utf-8' },
  '.rar': { kind: 'file', mime: 'application/vnd.rar' },
  '.7z': { kind: 'file', mime: 'application/x-7z-compressed' },
  '.tar': { kind: 'file', mime: 'application/x-tar' },
  '.gz': { kind: 'file', mime: 'application/gzip' },
  '.tgz': { kind: 'file', mime: 'application/gzip' },
  '.fbx': { kind: 'file', mime: 'application/octet-stream' },
  '.obj': { kind: 'file', mime: 'text/plain; charset=utf-8' },
  '.stl': { kind: 'file', mime: 'model/stl' },
  '.blend': { kind: 'file', mime: 'application/octet-stream' },
}

const ACADEMY_UPLOAD_DANGEROUS_EXTS = new Set([
  '.sh',
  '.bash',
  '.zsh',
  '.fish',
  '.csh',
  '.ksh',
  '.command',
  '.exe',
  '.dll',
  '.msi',
  '.com',
  '.scr',
  '.pif',
  '.app',
  '.dmg',
  '.pkg',
  '.deb',
  '.rpm',
  '.bat',
  '.cmd',
  '.ps1',
  '.vbs',
  '.vbe',
  '.wsf',
  '.wsh',
  '.hta',
  '.js',
  '.mjs',
  '.cjs',
  '.jsx',
  '.ts',
  '.tsx',
  '.php',
  '.phtml',
  '.py',
  '.rb',
  '.pl',
  '.cgi',
  '.jsp',
  '.asp',
  '.aspx',
  '.html',
  '.htm',
  '.xhtml',
  '.shtml',
  '.jar',
  '.war',
  '.class',
  '.so',
  '.dylib',
  '.bin',
  '.elf',
  '.run',
])

const ACADEMY_UPLOAD_MIME_TO_EXT = {
  'image/png': '.png',
  'image/jpeg': '.jpg',
  'image/jpg': '.jpg',
  'image/webp': '.webp',
  'image/gif': '.gif',
  'image/svg+xml': '.svg',
  'audio/mpeg': '.mp3',
  'audio/mp3': '.mp3',
  'audio/wav': '.wav',
  'audio/x-wav': '.wav',
  'audio/wave': '.wav',
  'audio/mp4': '.m4a',
  'audio/x-m4a': '.m4a',
  'audio/m4a': '.m4a',
  'audio/ogg': '.ogg',
  'audio/aac': '.aac',
  'audio/flac': '.flac',
  'audio/x-flac': '.flac',
  'video/mp4': '.mp4',
  'video/webm': '.webm',
  'video/quicktime': '.mov',
  'video/x-m4v': '.m4v',
  'application/pdf': '.pdf',
  'application/zip': '.zip',
  'application/x-zip-compressed': '.zip',
  'text/plain': '.txt',
  'text/markdown': '.md',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': '.docx',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': '.xlsx',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation': '.pptx',
  'application/msword': '.doc',
  'application/vnd.ms-excel': '.xls',
  'application/vnd.ms-powerpoint': '.ppt',
  'application/json': '.json',
  'text/csv': '.csv',
  'model/gltf-binary': '.glb',
  'model/gltf+json': '.gltf',
}

/** 持久化上传目录：优先与 billing.sqlite 同级目录（如 Docker 挂载的数据卷或 data/academy-uploads/） */
export function resolveAcademyUploadsDir(appRoot = process.cwd()) {
  try {
    const dbFile = billingDbPath(appRoot)
    if (dbFile) return path.resolve(path.dirname(dbFile), 'academy-uploads')
  } catch {
    /* fallback */
  }
  return path.resolve(appRoot || process.cwd(), 'data', 'academy-uploads')
}

function sanitizeOriginalUploadName(rawName, fallbackExt = '') {
  const cleaned = path
    .basename(String(rawName || '').replace(/[\0\r\n]/g, '').trim())
    .replace(/[/\\]/g, '')
    .trim()
  if (cleaned && cleaned !== '.' && cleaned !== '..') return cleaned
  return `upload${fallbackExt}`
}

function classifyAcademyUpload(rawName, rawMime) {
  const baseName = path.basename(String(rawName || '').replace(/[\0\r\n]/g, '').trim())
  let ext = path.extname(baseName).toLowerCase()
  const cleanMime = String(rawMime || '').split(';')[0].trim().toLowerCase()

  if (ext && ACADEMY_UPLOAD_DANGEROUS_EXTS.has(ext)) {
    throw academyError(`不允许上传高危可执行或脚本文件类型：${ext}`, 400, 'unsupported_file_type')
  }
  if (!ext && cleanMime) {
    ext = ACADEMY_UPLOAD_MIME_TO_EXT[cleanMime] || ''
  }
  if (!ext) {
    throw academyError('无法识别上传文件后缀，请提供受支持的文件名或 MIME 类型', 400, 'unsupported_file_type')
  }
  if (ACADEMY_UPLOAD_DANGEROUS_EXTS.has(ext)) {
    throw academyError(`不允许上传高危可执行或脚本文件类型：${ext}`, 400, 'unsupported_file_type')
  }
  const spec = ACADEMY_UPLOAD_ALLOWLIST[ext]
  if (!spec) {
    throw academyError(`不支持的文件类型：${ext}`, 400, 'unsupported_file_type')
  }
  return {
    ext,
    kind: spec.kind,
    mimeType: spec.mime,
    originalName: sanitizeOriginalUploadName(baseName, ext),
  }
}

function readRequestBuffer(req, maxBytes) {
  return new Promise((resolve, reject) => {
    const contentLen = Number(req.headers?.['content-length'])
    if (Number.isFinite(contentLen) && contentLen > maxBytes) {
      // 若请求体明显超过上限，排空后返回 413 避免客户端遇到 ECONNRESET
      let drained = 0
      const hardCap = maxBytes + 64 * 1024 * 1024
      req.on('data', (chunk) => {
        drained += chunk.length
        if (drained > hardCap) req.destroy()
      })
      req.on('end', () => reject(academyError('上传文件超过 50MB 限制', 413, 'file_too_large')))
      req.on('error', () => reject(academyError('上传文件超过 50MB 限制', 413, 'file_too_large')))
      return
    }

    const chunks = []
    let total = 0
    let overflow = false
    const hardCap = maxBytes + 64 * 1024 * 1024

    req.on('data', (chunk) => {
      total += chunk.length
      if (total > maxBytes) {
        if (!overflow) {
          overflow = true
          chunks.length = 0
        }
        if (total > hardCap) req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => {
      if (overflow) {
        reject(academyError('上传文件超过 50MB 限制', 413, 'file_too_large'))
        return
      }
      resolve(Buffer.concat(chunks))
    })
    req.on('error', (err) => {
      if (overflow) {
        reject(academyError('上传文件超过 50MB 限制', 413, 'file_too_large'))
        return
      }
      reject(err)
    })
  })
}

function parseAcademyMultipart(rawBuf, contentType) {
  const ct = String(contentType || '')
  const boundaryMatch = ct.match(/boundary=(?:"([^"]+)"|([^;\s]+))/i)
  const boundary = boundaryMatch ? boundaryMatch[1] || boundaryMatch[2] : ''
  if (!boundary) {
    throw academyError('multipart/form-data 缺少 boundary', 400, 'invalid_multipart')
  }

  const delimBuf = Buffer.from(`--${boundary}`)
  const headerSep = Buffer.from('\r\n\r\n')
  const fields = {}
  const files = []

  let offset = rawBuf.indexOf(delimBuf)
  while (offset >= 0) {
    let partStart = offset + delimBuf.length
    if (rawBuf[partStart] === 0x2d && rawBuf[partStart + 1] === 0x2d) break
    if (rawBuf[partStart] === 0x0d && rawBuf[partStart + 1] === 0x0a) partStart += 2
    const nextDelim = rawBuf.indexOf(delimBuf, partStart)
    if (nextDelim < 0) break

    let partEnd = nextDelim
    if (partEnd >= 2 && rawBuf[partEnd - 2] === 0x0d && rawBuf[partEnd - 1] === 0x0a) {
      partEnd -= 2
    }

    const sepIdx = rawBuf.indexOf(headerSep, partStart)
    if (sepIdx >= 0 && sepIdx < partEnd) {
      const headerText = rawBuf.subarray(partStart, sepIdx).toString('utf8')
      const bodySlice = rawBuf.subarray(sepIdx + 4, partEnd)
      const dispMatch = headerText.match(/content-disposition:[^\r\n]*/i)
      const disp = dispMatch ? dispMatch[0] : ''
      const nameMatch = disp.match(/\bname="([^"]*)"/i) || disp.match(/\bname=([^;\r\n]+)/i)
      const fieldName = nameMatch ? nameMatch[1].trim() : ''
      const fnStarMatch = disp.match(/filename\*=UTF-8''([^;\r\n]+)/i)
      const fnMatch = disp.match(/filename="([^"]*)"/i) || disp.match(/filename=([^;\r\n]+)/i)

      if (fnStarMatch || fnMatch) {
        let fileName = ''
        if (fnStarMatch) {
          try {
            fileName = decodeURIComponent(fnStarMatch[1].trim())
          } catch {
            fileName = fnStarMatch[1].trim()
          }
        } else if (fnMatch) {
          fileName = fnMatch[1].trim()
        }
        const ctMatch = headerText.match(/content-type:\s*([^\r\n;]+)/i)
        const mimeType = ctMatch ? ctMatch[1].trim() : ''
        files.push({
          fieldName,
          fileName,
          mimeType,
          buffer: Buffer.from(bodySlice),
        })
      } else if (fieldName) {
        fields[fieldName] = bodySlice.toString('utf8')
      }
    }
    offset = nextDelim
  }

  return { fields, files }
}

async function handleAcademyUpload(req, res, appRoot) {
  const contentType = String(req.headers?.['content-type'] || '')
  const isMultipart = contentType.toLowerCase().includes('multipart/form-data')

  let rawName = ''
  let rawMime = ''
  let fileBuf = null

  if (isMultipart) {
    const rawBuf = await readRequestBuffer(req, MAX_ACADEMY_UPLOAD_BYTES + 2 * 1024 * 1024)
    const { fields, files } = parseAcademyMultipart(rawBuf, contentType)
    const picked = files.find((f) => f.fieldName === 'file') || files[0]
    if (!picked) {
      throw academyError('缺少上传文件字段 file', 400, 'file_required')
    }
    rawName = picked.fileName || fields.fileName || fields.filename || fields.name || ''
    rawMime = picked.mimeType || fields.mimeType || fields.mime_type || ''
    fileBuf = picked.buffer
  } else {
    const maxJsonRaw = Math.ceil(MAX_ACADEMY_UPLOAD_BYTES * 1.4) + 1024 * 1024
    const rawBuf = await readRequestBuffer(req, maxJsonRaw)
    let body = {}
    try {
      body = JSON.parse(rawBuf.toString('utf8') || '{}')
    } catch {
      throw academyError('请求体不是合法 JSON', 400, 'invalid_json')
    }
    rawName = String(firstDefined(body.fileName, body.filename, body.name, '') || '')
    rawMime = String(firstDefined(body.mimeType, body.mime_type, body.contentType, body.content_type, '') || '')
    let b64 = String(firstDefined(body.dataBase64, body.data_base64, body.base64, body.data, '') || '').trim()
    if (!b64) {
      throw academyError('缺少上传文件数据（dataBase64 / base64）', 400, 'file_required')
    }
    const dataUrlMatch = b64.match(/^data:([^;,\s]+)?(?:;charset=[^;,\s]+)?;base64,([\s\S]*)$/i)
    if (dataUrlMatch) {
      if (!rawMime && dataUrlMatch[1]) rawMime = dataUrlMatch[1].trim()
      b64 = dataUrlMatch[2].trim()
    }
    const compactB64 = b64.replace(/\s+/g, '')
    if (!compactB64 || !/^[A-Za-z0-9+/=_-]+$/.test(compactB64)) {
      throw academyError('上传文件内容不是合法的 Base64 编码', 400, 'invalid_base64')
    }
    fileBuf = Buffer.from(compactB64, 'base64')
  }

  if (!fileBuf || fileBuf.length === 0) {
    throw academyError('上传文件不能为空', 400, 'empty_file')
  }
  if (fileBuf.length > MAX_ACADEMY_UPLOAD_BYTES) {
    throw academyError('上传文件超过 50MB 限制', 413, 'file_too_large')
  }

  const info = classifyAcademyUpload(rawName, rawMime)
  const uploadsDir = resolveAcademyUploadsDir(appRoot)
  await fsp.mkdir(uploadsDir, { recursive: true })

  const storedName = `${Date.now().toString(36)}-${crypto.randomBytes(8).toString('hex')}${info.ext}`
  const destPath = path.resolve(uploadsDir, storedName)
  if (path.relative(uploadsDir, destPath) !== storedName) {
    throw academyError('非法目标存储路径', 400, 'invalid_filename')
  }
  await fsp.writeFile(destPath, fileBuf)

  json(res, 201, {
    ok: true,
    url: `/api/academy/uploads/${storedName}`,
    filename: storedName,
    name: info.originalName,
    kind: info.kind,
    size: fileBuf.length,
    mimeType: info.mimeType,
    mime_type: info.mimeType,
  })
}

async function handleAcademyUploadRead(req, res, url, appRoot) {
  const method = String(req.method || 'GET').toUpperCase()
  if (method !== 'GET' && method !== 'HEAD') {
    json(res, 405, { ok: false, code: 'method_not_allowed', message: '仅支持 GET 或 HEAD 请求' })
    return
  }

  const rawTail = url.slice('/api/academy/uploads/'.length)
  if (!rawTail || rawTail.includes('/') || rawTail.includes('\\')) {
    json(res, 400, { ok: false, code: 'invalid_filename', message: '非法文件名' })
    return
  }

  let filename = ''
  try {
    filename = decodeURIComponent(rawTail)
  } catch {
    json(res, 400, { ok: false, code: 'invalid_filename', message: '非法文件名编码' })
    return
  }

  if (
    !filename ||
    filename === '.' ||
    filename === '..' ||
    filename.includes('/') ||
    filename.includes('\\') ||
    filename.includes('\0') ||
    filename.includes('..') ||
    path.basename(filename) !== filename ||
    !/^[A-Za-z0-9._-]+$/.test(filename)
  ) {
    json(res, 400, { ok: false, code: 'invalid_filename', message: '非法文件名' })
    return
  }

  const uploadsDir = resolveAcademyUploadsDir(appRoot)
  const fullPath = path.resolve(uploadsDir, filename)
  if (path.relative(uploadsDir, fullPath) !== filename) {
    json(res, 400, { ok: false, code: 'invalid_filename', message: '非法文件路径' })
    return
  }

  let stat
  try {
    stat = await fsp.stat(fullPath)
    if (!stat.isFile()) {
      json(res, 404, { ok: false, code: 'not_found', message: '文件不存在' })
      return
    }
  } catch {
    json(res, 404, { ok: false, code: 'not_found', message: '文件不存在' })
    return
  }

  const ext = path.extname(filename).toLowerCase()
  const mime = ACADEMY_UPLOAD_ALLOWLIST[ext]?.mime || 'application/octet-stream'
  const cacheControl = 'public, max-age=31536000, immutable'
  const etag = `W/"${stat.size.toString(16)}-${Math.trunc(stat.mtimeMs).toString(16)}"`
  const isHead = method === 'HEAD'

  res.setHeader('Content-Type', mime)
  res.setHeader('Cache-Control', cacheControl)
  res.setHeader('Accept-Ranges', 'bytes')
  res.setHeader('ETag', etag)
  res.setHeader('X-Content-Type-Options', 'nosniff')

  const rangeHeader = String(req.headers?.range || '')
  const ifNoneMatch = String(req.headers?.['if-none-match'] || '').trim()
  if (!rangeHeader && ifNoneMatch) {
    const stripWeak = (v) => v.trim().replace(/^W\//i, '')
    const target = stripWeak(etag)
    if (ifNoneMatch === '*' || ifNoneMatch.split(',').some((t) => stripWeak(t) === target)) {
      res.statusCode = 304
      res.end()
      return
    }
  }

  const rangeMatch = rangeHeader.match(/bytes=(\d*)-(\d*)/)
  if (rangeMatch && (rangeMatch[1] || rangeMatch[2])) {
    const size = stat.size
    let start
    let end
    if (!rangeMatch[1] && rangeMatch[2]) {
      const suffixLen = Number(rangeMatch[2])
      if (!Number.isFinite(suffixLen) || suffixLen <= 0) {
        res.statusCode = 416
        res.setHeader('Content-Range', `bytes */${size}`)
        res.end()
        return
      }
      start = Math.max(0, size - suffixLen)
      end = size - 1
    } else {
      start = Number(rangeMatch[1])
      end = rangeMatch[2] ? Math.min(Number(rangeMatch[2]), size - 1) : size - 1
    }

    if (size === 0 || !Number.isFinite(start) || !Number.isFinite(end) || start >= size || start > end) {
      res.statusCode = 416
      res.setHeader('Content-Range', `bytes */${size}`)
      res.end()
      return
    }

    res.statusCode = 206
    res.setHeader('Content-Range', `bytes ${start}-${end}/${size}`)
    res.setHeader('Content-Length', String(end - start + 1))
    if (isHead) {
      res.end()
      return
    }
    fs.createReadStream(fullPath, { start, end }).pipe(res)
    return
  }

  res.statusCode = 200
  res.setHeader('Content-Length', String(stat.size))
  if (isHead) {
    res.end()
    return
  }
  fs.createReadStream(fullPath).pipe(res)
}

export async function handleAcademyHttp(req, res, url, readJson, appRoot) {
  const isPublicPrefix = url === '/api/academy' || url.startsWith('/api/academy/')
  const isAdminPrefix = url === '/api/admin/academy' || url.startsWith('/api/admin/academy/')
  if (!isPublicPrefix && !isAdminPrefix) return false

  const method = String(req.method || 'GET').toUpperCase()
  const q = new URL(req.url || url, 'http://x')

  try {
    ensureBillingInit(appRoot)
    ensureAcademySeeded()

    // ==================== 管理员专属前缀：/api/admin/academy/* ====================
    if (isAdminPrefix) {
      const admin = requireAdmin(req, res)
      if (!admin) return true

      // POST /api/admin/academy/upload
      if (url === '/api/admin/academy/upload' && method === 'POST') {
        await handleAcademyUpload(req, res, appRoot)
        return true
      }

      // GET /api/admin/academy/courses
      if (url === '/api/admin/academy/courses' && method === 'GET') {
        json(res, 200, listCourses({ session: admin, includeUnpublished: true }))
        return true
      }
      // POST /api/admin/academy/courses
      if (url === '/api/admin/academy/courses' && method === 'POST') {
        const body = (await readJson(req)) || {}
        json(res, 201, createCourse(body))
        return true
      }
      // POST /api/admin/academy/chapters
      if (url === '/api/admin/academy/chapters' && method === 'POST') {
        const body = (await readJson(req)) || {}
        json(res, 201, createChapter('', body))
        return true
      }

      // /api/admin/academy/courses/:courseId/chapters/:chapterId
      const adminCourseChItem = url.match(/^\/api\/admin\/academy\/courses\/([^/]+)\/chapters\/([^/]+)$/)
      if (adminCourseChItem) {
        const cId = decodeSeg(adminCourseChItem[1])
        const chId = decodeSeg(adminCourseChItem[2])
        if (method === 'PUT' || method === 'PATCH') {
          const body = (await readJson(req)) || {}
          json(res, 200, updateChapter(chId, body, cId))
          return true
        }
        if (method === 'DELETE') {
          json(res, 200, deleteChapter(chId, cId))
          return true
        }
      }

      // /api/admin/academy/courses/:courseId/chapters
      const adminCourseChList = url.match(/^\/api\/admin\/academy\/courses\/([^/]+)\/chapters$/)
      if (adminCourseChList && method === 'POST') {
        const cId = decodeSeg(adminCourseChList[1])
        const body = (await readJson(req)) || {}
        json(res, 201, createChapter(cId, body))
        return true
      }

      // /api/admin/academy/chapters/:chapterId
      const adminChItem = url.match(/^\/api\/admin\/academy\/chapters\/([^/]+)$/)
      if (adminChItem) {
        const chId = decodeSeg(adminChItem[1])
        if (method === 'PUT' || method === 'PATCH') {
          const body = (await readJson(req)) || {}
          json(res, 200, updateChapter(chId, body))
          return true
        }
        if (method === 'DELETE') {
          json(res, 200, deleteChapter(chId))
          return true
        }
      }

      // /api/admin/academy/courses/:courseId
      const adminCourseItem = url.match(/^\/api\/admin\/academy\/courses\/([^/]+)$/)
      if (adminCourseItem) {
        const cId = decodeSeg(adminCourseItem[1])
        if (method === 'GET') {
          json(res, 200, getCourseDetail(cId, { session: admin, includeUnpublished: true }))
          return true
        }
        if (method === 'PUT' || method === 'PATCH') {
          const body = (await readJson(req)) || {}
          json(res, 200, updateCourse(cId, body))
          return true
        }
        if (method === 'DELETE') {
          json(res, 200, deleteCourse(cId))
          return true
        }
      }

      json(res, 404, { ok: false, code: 'not_found', message: '未知学院管理接口' })
      return true
    }

    // ==================== 学院主前缀：/api/academy/* ====================

    // GET|HEAD /api/academy/uploads/:filename（只读公开访问，支持 Range 206）
    if (url.startsWith('/api/academy/uploads/')) {
      await handleAcademyUploadRead(req, res, url, appRoot)
      return true
    }

    // 管理员子前缀：/api/academy/admin/*
    if (url === '/api/academy/admin' || url.startsWith('/api/academy/admin/')) {
      const admin = requireAdmin(req, res)
      if (!admin) return true

      // POST /api/academy/admin/upload
      if (url === '/api/academy/admin/upload' && method === 'POST') {
        await handleAcademyUpload(req, res, appRoot)
        return true
      }

      // GET|POST /api/academy/admin/courses
      if (url === '/api/academy/admin/courses' && method === 'GET') {
        json(res, 200, listCourses({ session: admin, includeUnpublished: true }))
        return true
      }
      if (url === '/api/academy/admin/courses' && method === 'POST') {
        const body = (await readJson(req)) || {}
        json(res, 201, createCourse(body))
        return true
      }

      // POST /api/academy/admin/chapters
      if (url === '/api/academy/admin/chapters' && method === 'POST') {
        const body = (await readJson(req)) || {}
        json(res, 201, createChapter('', body))
        return true
      }

      // PUT|PATCH|DELETE /api/academy/admin/courses/:courseId/chapters/:chapterId
      const academyAdminCourseChItem = url.match(
        /^\/api\/academy\/admin\/courses\/([^/]+)\/chapters\/([^/]+)$/,
      )
      if (academyAdminCourseChItem) {
        const cId = decodeSeg(academyAdminCourseChItem[1])
        const chId = decodeSeg(academyAdminCourseChItem[2])
        if (method === 'PUT' || method === 'PATCH') {
          const body = (await readJson(req)) || {}
          json(res, 200, updateChapter(chId, body, cId))
          return true
        }
        if (method === 'DELETE') {
          json(res, 200, deleteChapter(chId, cId))
          return true
        }
      }

      // POST /api/academy/admin/courses/:courseId/chapters
      const academyAdminCourseChList = url.match(/^\/api\/academy\/admin\/courses\/([^/]+)\/chapters$/)
      if (academyAdminCourseChList && method === 'POST') {
        const cId = decodeSeg(academyAdminCourseChList[1])
        const body = (await readJson(req)) || {}
        json(res, 201, createChapter(cId, body))
        return true
      }

      // PUT|PATCH|DELETE /api/academy/admin/chapters/:chapterId
      const academyAdminChItem = url.match(/^\/api\/academy\/admin\/chapters\/([^/]+)$/)
      if (academyAdminChItem) {
        const chId = decodeSeg(academyAdminChItem[1])
        if (method === 'PUT' || method === 'PATCH') {
          const body = (await readJson(req)) || {}
          json(res, 200, updateChapter(chId, body))
          return true
        }
        if (method === 'DELETE') {
          json(res, 200, deleteChapter(chId))
          return true
        }
      }

      // GET|PUT|PATCH|DELETE /api/academy/admin/courses/:courseId
      const academyAdminCourseItem = url.match(/^\/api\/academy\/admin\/courses\/([^/]+)$/)
      if (academyAdminCourseItem) {
        const cId = decodeSeg(academyAdminCourseItem[1])
        if (method === 'GET') {
          json(res, 200, getCourseDetail(cId, { session: admin, includeUnpublished: true }))
          return true
        }
        if (method === 'PUT' || method === 'PATCH') {
          const body = (await readJson(req)) || {}
          json(res, 200, updateCourse(cId, body))
          return true
        }
        if (method === 'DELETE') {
          json(res, 200, deleteCourse(cId))
          return true
        }
      }

      json(res, 404, { ok: false, code: 'not_found', message: '未知学院管理接口' })
      return true
    }

    // GET /api/academy/courses
    if (url === '/api/academy/courses' && method === 'GET') {
      const session = getSessionFromRequest(req)
      const includeUnpublished =
        q.searchParams.get('includeUnpublished') === '1' || q.searchParams.get('all') === '1'
      json(res, 200, listCourses({ session, includeUnpublished }))
      return true
    }

    // POST /api/academy/courses (Admin)
    if (url === '/api/academy/courses' && method === 'POST') {
      if (!requireAdmin(req, res)) return true
      const body = (await readJson(req)) || {}
      json(res, 201, createCourse(body))
      return true
    }

    // POST /api/academy/courses/:courseId/enroll
    const enrollMatch = url.match(/^\/api\/academy\/courses\/([^/]+)\/enroll$/)
    if (enrollMatch && method === 'POST') {
      const session = requireLoggedIn(req, res)
      if (!session) return true
      const cId = decodeSeg(enrollMatch[1])
      let body = {}
      try {
        body = (await readJson(req)) || {}
      } catch {
        body = {}
      }
      json(res, 200, enrollCourse(cId, session, { restart: Boolean(body.restart || body.reEnroll) }))
      return true
    }

    // POST /api/academy/courses/:courseId/chapters/:chapterId/complete
    const completeNestedMatch = url.match(/^\/api\/academy\/courses\/([^/]+)\/chapters\/([^/]+)\/complete$/)
    if (completeNestedMatch && method === 'POST') {
      const session = requireLoggedIn(req, res)
      if (!session) return true
      const cId = decodeSeg(completeNestedMatch[1])
      const chId = decodeSeg(completeNestedMatch[2])
      json(res, 200, completeChapter({ courseId: cId, chapterId: chId, session }))
      return true
    }

    // POST /api/academy/chapters/:chapterId/complete (PRD 5.2 兼容路径)
    const completeFlatMatch = url.match(/^\/api\/academy\/chapters\/([^/]+)\/complete$/)
    if (completeFlatMatch && method === 'POST') {
      const session = requireLoggedIn(req, res)
      if (!session) return true
      const chId = decodeSeg(completeFlatMatch[1])
      json(res, 200, completeChapter({ chapterId: chId, session }))
      return true
    }

    // POST /api/academy/courses/:courseId/chapters (Admin)
    const courseChaptersMatch = url.match(/^\/api\/academy\/courses\/([^/]+)\/chapters$/)
    if (courseChaptersMatch && method === 'POST') {
      if (!requireAdmin(req, res)) return true
      const cId = decodeSeg(courseChaptersMatch[1])
      const body = (await readJson(req)) || {}
      json(res, 201, createChapter(cId, body))
      return true
    }

    // PUT|PATCH|DELETE /api/academy/courses/:courseId/chapters/:chapterId (Admin)
    const chapterItemMatch = url.match(/^\/api\/academy\/courses\/([^/]+)\/chapters\/([^/]+)$/)
    if (chapterItemMatch) {
      const cId = decodeSeg(chapterItemMatch[1])
      const chId = decodeSeg(chapterItemMatch[2])
      if (method === 'PUT' || method === 'PATCH') {
        if (!requireAdmin(req, res)) return true
        const body = (await readJson(req)) || {}
        json(res, 200, updateChapter(chId, body, cId))
        return true
      }
      if (method === 'DELETE') {
        if (!requireAdmin(req, res)) return true
        json(res, 200, deleteChapter(chId, cId))
        return true
      }
    }

    // GET|PUT|PATCH|DELETE /api/academy/courses/:courseId
    const courseItemMatch = url.match(/^\/api\/academy\/courses\/([^/]+)$/)
    if (courseItemMatch) {
      const cId = decodeSeg(courseItemMatch[1])
      if (method === 'GET') {
        const session = getSessionFromRequest(req)
        const includeUnpublished =
          q.searchParams.get('includeUnpublished') === '1' || q.searchParams.get('all') === '1'
        json(res, 200, getCourseDetail(cId, { session, includeUnpublished }))
        return true
      }
      if (method === 'PUT' || method === 'PATCH') {
        if (!requireAdmin(req, res)) return true
        const body = (await readJson(req)) || {}
        json(res, 200, updateCourse(cId, body))
        return true
      }
      if (method === 'DELETE') {
        if (!requireAdmin(req, res)) return true
        json(res, 200, deleteCourse(cId))
        return true
      }
    }

    json(res, 404, { ok: false, code: 'not_found', message: '未知学院接口' })
    return true
  } catch (e) {
    const status = Number(e?.status) || 500
    json(res, status, {
      ok: false,
      kind: e?.kind || 'academy',
      ...(e?.code ? { code: e.code } : {}),
      message: e?.message || String(e),
      ...(e?.extra && typeof e.extra === 'object' ? e.extra : {}),
    })
    return true
  }
}
