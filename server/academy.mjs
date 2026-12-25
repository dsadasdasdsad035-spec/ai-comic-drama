import crypto from 'node:crypto'
import { getBillingDb, withBillingTxn } from './billing/db.mjs'
import { ensureBillingInit } from './billing/http.mjs'
import { getSessionFromRequest, requireAdmin, resolveUserRole } from './billing/auth.mjs'
import { creditWallet, getWalletSummary } from './billing/wallet.mjs'

export const DEFAULT_ACADEMY_COURSE_ID = 'course-ai-comic-mastery'
export const DEFAULT_DURATION_DAYS = 30
export const DEFAULT_REWARD_CREDITS = 1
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
  cover_url: '',
  reward_credits: DEFAULT_REWARD_CREDITS,
  duration_days: DEFAULT_DURATION_DAYS,
  sort_order: 1,
  published: 1,
}

export const DEFAULT_ACADEMY_CHAPTERS = [
  {
    id: 'ch-01-visual-consistency',
    course_id: DEFAULT_ACADEMY_COURSE_ID,
    sort_order: 1,
    title: '第 1 章 视觉与一致性（三/四视图、全景/全局图、角色/场景/道具/音色一致性）',
    summary: '建立角色四视图、道具三视图、场景全局/全景图与角色音色资产库，彻底消除跨镜头脸崩、换装、穿帮与声线漂移。',
    content_md: `## 核心目标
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
    prompt_text:
      '二次元新国风电影质感，角色四视图设定图（正面、左侧面、右侧面、背面），同一名22岁女侦探，银灰齐肩短发，琥珀色眼眸，身穿深青色修身立领风衣配暗金盘扣与棕色皮质斜挎包，站姿自然，全身比例统一，柔和棚拍平光，纯浅灰无缝背景，线条清晰锐利，色彩锚点高度一致，无文字水印，8K 高清设定稿',
    prompts: [
      {
        id: 'p-01-char-4view',
        title: '角色四视图标准设定词',
        scene: '角色定妆 / 锁脸锁服装',
        prompt:
          '二次元新国风电影质感，角色四视图设定图（正面、左侧面、右侧面、背面），同一名22岁女侦探，银灰齐肩短发，琥珀色眼眸，身穿深青色修身立领风衣配暗金盘扣与棕色皮质斜挎包，站姿自然，全身比例统一，柔和棚拍平光，纯浅灰无缝背景，线条清晰锐利，色彩锚点高度一致，无文字水印，8K 高清设定稿',
        tips: '生成后裁切或直接整张连线到所有出场镜头；避免在设定图里叠加复杂光影或强透视。',
      },
      {
        id: 'p-01-scene-pano',
        title: '场景全局图 / 全景图设定词',
        scene: '固定房间结构与光影基调',
        prompt:
          '赛博新中式侦探事务所室内全局广角全景图，木质百叶窗位于画面左侧透入雨夜冷蓝霓虹光，中央红木办公桌摆放暖黄台灯与卷宗，右侧整面旧书架与玻璃证物柜，空间纵深清晰，家具布局固定，电影级美术概念图，无人物，超高细节',
        tips: '先定无人物全局图，再用该图作为所有室内镜头的背景参考，可大幅减少家具位置乱跳。',
      },
      {
        id: 'p-01-prop-3view',
        title: '关键道具三视图设定词',
        scene: '关键道具跨镜头防变形',
        prompt:
          '关键道具三视图设定图（正面、侧面、45度立体细节），古铜色机械怀表，表盖雕刻云纹与微型蓝宝石指针，金属拉丝与做旧包浆质感，纯白棚拍背景，均匀无阴影布光，比例严格一致，产品工业设计渲染',
        tips: '道具尺寸需在分镜提示词里附带参照（如「掌心大小」）防止出片时变大或缩小。',
      },
    ],
    showcase_media: [
      {
        id: 'm-01-1',
        type: 'image',
        title: '角色四视图标准资产示例',
        url: '',
        caption: '正/侧/背四视图统一比例与服装锚点，作为全剧角色参考母本',
      },
      {
        id: 'm-01-2',
        type: 'audio',
        title: '角色绑定音色参考样本（5 秒）',
        url: '',
        caption: '干净单人干声样本，连线音频槽位保证跨镜音色不漂移',
      },
    ],
    positive_examples: [
      {
        title: '正例：四视图 + 场景全局图 + 绑定音色联合约束',
        mediaType: 'image',
        mediaUrl: '',
        prompt: '参考角色四视图与侦探事务所全局图，中景，女侦探站在红木桌前翻阅卷宗，左侧百叶窗透入冷蓝霓虹光，表情冷静专注',
        highlights: [
          '角色五官、耳扣、风衣盘扣在连续 10 个镜头中零漂移',
          '办公桌、百叶窗冷光与台灯暖光方位始终自洽',
          '出片时角色开口声线与音色设定完全一致',
        ],
        explanation: '先沉淀无透视干扰的标准化设定图，再在出片镜用多图连线统一约束，是漫剧工业化最稳的一步。',
      },
    ],
    negative_examples: [
      {
        title: '反例：每镜重新纯文字描述，导致脸崩换装与场景瞬移',
        mediaType: 'image',
        mediaUrl: '',
        prompt: '一个酷酷的短发女生在昏暗房间里看文件，赛博朋克风格',
        pitfalls: [
          '未连线四视图：第 1 镜是银发风衣，第 2 镜变成黑发皮夹克',
          '未定场景全局图：窗户与书架左右互换，光影色温前后割裂',
          '未绑定角色音色：同一角色前后镜头声音像换了两个人',
        ],
        explanation: '纯文字泛化描述每次采样随机性极高，根本无法支撑连续剧集。',
        fix: '先建角色四视图、场景全局图、道具三视图与角色音色样本，再通过画布连线进每一镜。',
      },
    ],
    cases: [
      {
        id: 'case-01-1',
        title: '实战案例：雨夜侦探事务所三镜连贯出片',
        description: '同一组角色四视图 + 场景全景图 + 怀表三视图 + 角色干声样本，连续生成远景入场、中景查案、特写开表 3 个镜头。',
        videoUrl: '',
        prompt:
          '参考图1角色四视图、图2侦探事务所全景图、图3古铜怀表三视图，中近景推进，银灰短发女侦探站在红木桌旁抬手打开掌心古铜怀表，左侧百叶窗冷蓝雨夜光映在风衣肩头，神情笃定低声说出线索，电影质感',
        refImages: [],
        refAudioUrl: '',
        tips: '出片前务必确认所有参考图清晰无裁剪错误，且音色样本时长在 2–30 秒之间。',
      },
    ],
  },
  {
    id: 'ch-02-dialogue-audio',
    course_id: DEFAULT_ACADEMY_COURSE_ID,
    sort_order: 2,
    title: '第 2 章 台词、字幕与音频一致性',
    summary: '掌握台词字数与镜头时长匹配、字幕时间轴精准对齐、以及多角色分轨音色绑定与原生音轨控制技巧。',
    content_md: `## 核心目标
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
    prompt_text:
      '中近景，银灰短发女侦探微抬下巴直视前方，嘴角带一丝冷静笑意，自然口型清晰说出中文台词：“证据从来不会撒谎，撒谎的，只有不敢看表的人。” 语气沉稳克制，语速适中，停顿分明，室内微弱雨声环境音，人声清晰突出，电影同期声质感',
    prompts: [
      {
        id: 'p-02-dialogue-single',
        title: '单人台词 + 原生音频精准提示词',
        scene: '角色特写/中近景念台词',
        prompt:
          '中近景，银灰短发女侦探微抬下巴直视前方，嘴角带一丝冷静笑意，自然口型清晰说出中文台词：“证据从来不会撒谎，撒谎的，只有不敢看表的人。” 语气沉稳克制，语速适中，停顿分明，室内微弱雨声环境音，人声清晰突出，电影同期声质感',
        tips: '连线该角色专属音色参考音频；把镜头时长设为 5–6 秒，给台词前后留出呼吸空间。',
      },
      {
        id: 'p-02-emotion-contrast',
        title: '情绪爆发/反差台词提示词',
        scene: '喜剧吐槽或冲突爆发镜头',
        prompt:
          '近景微仰拍，青年男助手瞪大眼睛手忙脚乱抱住一摞卷宗，语速加快带委屈吐槽口吻清晰说出中文台词：“老大，这已经是今晚第三起失踪案了，我加班费能翻倍吗？” 口型同步自然，情绪鲜活，环境音克制，人声饱满',
        tips: '明确标出「语速加快」「委屈吐槽口吻」等副语言提示，音色样本仍保持同一男声母本。',
      },
    ],
    showcase_media: [
      {
        id: 'm-02-1',
        type: 'audio',
        title: '角色 A（女侦探）冷静音色示范',
        url: '',
        caption: '中低音女声干声样本，适配冷静分析台词',
      },
      {
        id: 'm-02-2',
        type: 'audio',
        title: '角色 B（男助手）吐槽音色示范',
        url: '',
        caption: '清亮少年音干声样本，与角色 A 形成鲜明声线辨识度',
      },
    ],
    positive_examples: [
      {
        title: '正例：单镜单说话人 + 角色音色槽位 + 18 字配 5 秒镜',
        mediaType: 'audio',
        mediaUrl: '',
        prompt: '中近景，女侦探清晰说出：“别急着否认，你的袖口还沾着港口的盐霜。” 冷静低沉语气，自然停顿',
        highlights: [
          '台词字数与 5 秒镜头严丝合缝，尾音完整不截断',
          '人声与音色样本一致，口型动作与字幕时间轴精准贴合',
          '环境雨声轻柔不抢人声，字幕可读性极佳',
        ],
        explanation: '控制每镜字数并坚持单镜单角色绑定音色，就能稳定产出播音级同步对白。',
      },
    ],
    negative_examples: [
      {
        title: '反例：单镜塞入两人 60 字对白且未绑音色',
        mediaType: 'audio',
        mediaUrl: '',
        prompt: '两人在房间里吵架，女生说了一大堆推理然后男生反驳说不是自己干的，背景音乐很燃很震撼',
        pitfalls: [
          '没写逐字台词导致模型胡乱含糊念词，字幕完全对不上',
          '5 秒塞 60 字导致语速像快进或后半句被直接切掉',
          '同镜双人说话且未绑音色，出现男女声互串和 BGM 盖过人声',
        ],
        explanation: '原生音频模型需要明确的逐字台词、单一参考音色和克制的背景音指示。',
        fix: '拆成正反打两镜，每镜写死逐字台词（15–25 字），分别连线各自角色音色样本。',
      },
    ],
    cases: [
      {
        id: 'case-02-1',
        title: '实战案例：侦探与助手雨夜交锋双镜对白',
        description: '展示如何把一段 42 字双人对话拆成两镜（5 秒 + 5 秒），分别绑定女侦探与男助手音色，实现零串音与精准字幕对齐。',
        videoUrl: '',
        prompt:
          '镜1（5秒，绑定女侦探音色）：中近景，女侦探推开档案夹平静说道：“线索指向码头三号仓。”；镜2（5秒，绑定男助手音色）：反打近景，男助手挠头苦笑回道：“我就知道今晚又睡不成了。”',
        refImages: [],
        refAudioUrl: '',
        tips: '成片导出时配合平台字幕轨校验起止毫秒，确保每条字幕单屏不超过 16 字。',
      },
    ],
  },
  {
    id: 'ch-03-video-pipeline',
    course_id: DEFAULT_ACADEMY_COURSE_ID,
    sort_order: 3,
    title: '第 3 章 视频生成全链路（文生图 / 文生视频 / 图生视频 / 参考多模态）',
    summary: '掌握 T2I、T2V、I2V 与多模态参考（文+图+音+视频）四大视频工作流选型、参数搭配与提示词四要素结构。',
    content_md: `## 核心目标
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
    prompt_text:
      '参考图1角色与图2雨夜街头场景，中景跟拍，银灰短发女侦探撑着透明雨伞快步穿过霓虹闪烁的积水石板路，突然停下脚步微侧过头看向画外右侧，发丝与风衣下摆被夜风吹起，地面水洼倒映青红霓虹光斑，细密雨丝飘落，镜头平稳跟随随后缓慢推近至半身，24fps 电影级光影质感',
    prompts: [
      {
        id: 'p-03-i2v',
        title: '图生视频（I2V）稳帧驱动提示词',
        scene: '基于已定稿关键帧让画面自然流动',
        prompt:
          '保持首帧构图与人物外观不变，镜头极缓慢向前推进，人物轻眨双眼后微微勾起嘴角，手中咖啡杯升起袅袅热气，窗外车流光斑缓慢流动，自然微风拂动发梢，画面稳定无抖动，电影级写实动态',
        tips: 'I2V 提示词重点写「动什么、怎么动」，不要重新描述与首帧冲突的外貌和背景。',
      },
      {
        id: 'p-03-omni',
        title: '多模态参考（图+视频+音+文）全链路提示词',
        scene: '跨镜连续剧情主力出片',
        prompt:
          '参考图1角色四视图、图2古旧地铁站场景图，复刻参考视频的转身回眸节奏与运镜速度，中景镜头随女侦探脚步平推后突然定格，她停步转身望向镜头低声说道：“你跟了我三站路了。” 顶灯冷白光微闪，空气浮尘可见，角色五官与风衣细节严格保持一致',
        tips: '在画布四槽位分别接入：参考图（角色+场景）、参考视频（动作/运镜）、参考音频（音色）、本条提示词。',
      },
    ],
    showcase_media: [
      {
        id: 'm-03-1',
        type: 'video',
        title: '多模态参考出片成品演示',
        url: '',
        caption: '参考图锁角色场景 + 参考音频锁声线 + 提示词控动作与运镜',
      },
    ],
    positive_examples: [
      {
        title: '正例：四要素齐备 + 明确动作起止 + 参考素材分工清晰',
        mediaType: 'video',
        mediaUrl: '',
        prompt: '参考图1女侦探与图2雨巷，中景跟拍，她收起雨伞甩落水珠后推开木门走进暖光小店，镜头平滑跟进，细节稳定',
        highlights: [
          '起止动作连贯（收伞 → 甩水 → 推门），物理逻辑合理',
          '冷蓝雨夜到室内暖光的色温过渡自然电影感强',
          '参考图、参考音与提示词各司其职无冲突',
        ],
        explanation: '单镜聚焦 1–2 个清晰连续动作，模型生成成功率最高。',
      },
    ],
    negative_examples: [
      {
        title: '反例：5 秒塞入 5 个大场景切换与互相打架的形容词',
        mediaType: 'video',
        mediaUrl: '',
        prompt: '女孩在雨夜先跑步然后飞上屋顶打架接着瞬移到海边看日出最后大笑，唯美赛博古风水墨3D写实混合，超快节奏',
        pitfalls: [
          '跨场景跳切导致画面融化、人物肢体扭曲',
          '多种互相冲突的美术风格词导致画风闪烁崩坏',
          '动作密度严重超载，5 秒内每个动作都只演了半截',
        ],
        explanation: 'AI 视频擅长「单镜单一连续事件」，不适合在单条提示词里写整集剧情。',
        fix: '拆成多个独立分镜，每镜只保留 1 个场景、1 套画风和 1–2 个连贯动作。',
      },
    ],
    cases: [
      {
        id: 'case-03-1',
        title: '实战案例：从文生图定妆到多模态成片的完整流水线',
        description: '展示同一镜头如何先用文生图定构图，再升级为多模态参考生成带原生人声与环境雨声的 6 秒电影成片。',
        videoUrl: '',
        prompt:
          '参考图1角色设定与图2雨夜霓虹街景，中景跟拍，银灰短发女侦探撑伞缓步穿行，停步侧眸低语“游戏开始了”，镜头缓推至近景，霓虹倒影随水波晃动，电影级光影',
        refImages: [],
        refAudioUrl: '',
        tips: '先在画布跑通静帧与提示词，确认四槽位无误后再提交视频生成，效率最高。',
      },
    ],
  },
  {
    id: 'ch-04-director-camera',
    course_id: DEFAULT_ACADEMY_COURSE_ID,
    sort_order: 4,
    title: '第 4 章 导演转场与分镜运镜（景别 / 动作 / 运镜 / 特效）',
    summary: '用电影级景别阶梯、运镜语言、无缝转场技巧与克制特效，让 AI 漫剧告别 PPT 静态感，拥有大片节奏。',
    content_md: `## 核心目标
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
    prompt_text:
      '电影级动作分镜，低角度跟拍接 120 度环绕运镜，青年剑客踏碎积水飞身跃起，深色大氅猎猎翻飞，长剑出鞘瞬间划出冷冽青蓝弧光，慢动作升格展现四周飞溅的晶莹水珠与火星粒子，镜尾剑身高速擦过镜头前景形成自然遮挡转场，戏剧性逆光勾边，浅景深电影质感',
    prompts: [
      {
        id: 'p-04-orbit-fx',
        title: '决战环绕运镜 + 升格特效提示词',
        scene: '高燃打斗 / 高潮定格',
        prompt:
          '电影级动作分镜，低角度跟拍接 120 度环绕运镜，青年剑客踏碎积水飞身跃起，深色大氅猎猎翻飞，长剑出鞘瞬间划出冷冽青蓝弧光，慢动作升格展现四周飞溅的晶莹水珠与火星粒子，镜尾剑身高速擦过镜头前景形成自然遮挡转场，戏剧性逆光勾边，浅景深电影质感',
        tips: '高燃镜头建议给 6–8 秒，给升格慢放与尾帧遮挡留足动作缓冲。',
      },
      {
        id: 'p-04-whip-transition',
        title: '甩镜无缝转场双镜模板',
        scene: '快节奏场景切换 / 喜剧节奏',
        prompt:
          '中景固定起幅，角色猛然抬头望向右侧，随后摄影机极速向右高速横甩产生强烈水平动态模糊，画面顺势切入霓虹喧嚣的夜市街道并稳稳急停定格在摊位前的另一名角色身上，节奏干脆利落',
        tips: '甩镜转场也可以拆成两镜（镜A尾右甩模糊 + 镜B头左甩急停），在时间线拼接更可控。',
      },
    ],
    showcase_media: [
      {
        id: 'm-04-1',
        type: 'video',
        title: '推轨 / 环绕 / 遮挡转场运镜对比',
        url: '',
        caption: '对比固定机位与电影级运镜对情绪张力的提升',
      },
    ],
    positive_examples: [
      {
        title: '正例：明确景别 + 单一主运镜 + 前景遮挡自然转场',
        mediaType: 'video',
        mediaUrl: '',
        prompt: '中景缓慢推轨至眼部特写，角色听见异响瞳孔微缩，随后一列地铁呼啸擦过前景完成黑场遮挡转场，逆光轮廓清晰',
        highlights: [
          '景别从 MS 平滑过渡到 ECU，情绪递进精准',
          '运镜路线唯一且速度可控，画面无晕眩果冻效应',
          '前景列车天然充当转场遮罩，剪辑丝滑如院线大片',
        ],
        explanation: '好导演用运镜服务情绪，用前景与动线自然衔接上下镜。',
      },
    ],
    negative_examples: [
      {
        title: '反例：同时堆叠 4 种冲突运镜 + 光污染特效',
        mediaType: 'video',
        mediaUrl: '',
        prompt: '镜头一边推近一边拉远一边360度疯狂旋转同时俯冲航拍，满屏雷电火焰爆炸彩虹光效全开',
        pitfalls: [
          '冲突运镜指令导致摄影机抽搐抖动，观众直接看晕',
          '全屏光污染彻底淹没角色表情与主体动作',
          '镜尾缺乏动线承接，切到下一镜生硬跳切',
        ],
        explanation: '运镜不是越多越高级，每镜守住「一个核心视觉动机」才能出大片质感。',
        fix: '每镜只保留 1 个主运镜方向，特效控制在主体周围作为视觉点缀。',
      },
    ],
    cases: [
      {
        id: 'case-04-1',
        title: '实战案例：雨夜拔剑 3 镜导演级组合（全景 → 环绕 → 匹配转场）',
        description: '演示如何通过远景立氛围、环绕升格放大高潮、匹配剪辑转入下一场戏，构成完整导演段落。',
        videoUrl: '',
        prompt:
          '低角度中景 90 度缓慢环绕，青衣剑客立于雨夜屋脊，长剑微震震散剑身雨水，慢动作水滴悬浮反射远处灯火，随后镜头推进至剑锋反光处切入室内烛火，电影宽银幕构图',
        refImages: [],
        refAudioUrl: '',
        tips: '剪辑时让动作峰值落在音乐重拍上，转场观感会直接翻倍。',
      },
    ],
  },
  {
    id: 'ch-05-scriptwriting',
    course_id: DEFAULT_ACADEMY_COURSE_ID,
    sort_order: 5,
    title: '第 5 章 剧本创作（剧情创意、台词流畅搞笑、情节完善）',
    summary: '掌握黄金 3 秒钩子、反差萌喜剧结构、台词去 AI 味润色方法与分集卡点节奏，写出让人停不下来的好剧本。',
    content_md: `## 核心目标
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
    prompt_text:
      '你是一名拥有多部千万播放作品的 AI 漫剧金牌编剧。请围绕【高冷满级仙尊下山打工却被奶茶店店长当成实习生狂催摇奶茶】的设定，创作一集 60 秒喜剧漫剧剧本。要求：1）前 3 秒必须有强视觉反差钩子；2）台词高度口语化、短句有力、拒绝说教和 AI 翻译腔，至少埋入 3 个预期违背笑点；3）按【镜号｜时长(4-8s)｜景别与画面动作｜角色台词｜音效/笑点备注】输出，确保每镜台词 10-22 字可直接投入分镜出片；4）结尾留下一集强悬念卡点。',
    prompts: [
      {
        id: 'p-05-script-comedy',
        title: '爆款反差喜剧短剧剧本生成提示词',
        scene: '从脑洞创意直接生成可拍摄分镜剧本',
        prompt:
          '你是一名拥有多部千万播放作品的 AI 漫剧金牌编剧。请围绕【高冷满级仙尊下山打工却被奶茶店店长当成实习生狂催摇奶茶】的设定，创作一集 60 秒喜剧漫剧剧本。要求：1）前 3 秒必须有强视觉反差钩子；2）台词高度口语化、短句有力、拒绝说教和 AI 翻译腔，至少埋入 3 个预期违背笑点；3）按【镜号｜时长(4-8s)｜景别与画面动作｜角色台词｜音效/笑点备注】输出，确保每镜台词 10-22 字可直接投入分镜出片；4）结尾留下一集强悬念卡点。',
        tips: '把【】里的核心反差设定替换成你的题材，即可快速批量孵化高质量单集大纲与镜表。',
      },
      {
        id: 'p-05-dialogue-polish',
        title: '台词「去 AI 味 + 喜剧润色」专用提示词',
        scene: '把生硬书面初稿改造成鲜活对白',
        prompt:
          '请扮演资深喜剧台词导演，把下面这段初稿台词改写得更口语、更像真人脱口而出且更有节奏感：1）删掉所有解释性废话和书面连接词；2）每个角色保持鲜明口癖；3）把平淡陈述句改为带情绪潜台词的反问或神吐槽；4）每句严格控制在 18 字以内，方便 5 秒镜头配音。初稿如下：【粘贴原台词】',
        tips: '写完分镜台词后务必大声读一遍，凡是念着拗口或像说明书的句子立刻用此词重修。',
      },
    ],
    showcase_media: [
      {
        id: 'm-05-1',
        type: 'image',
        title: '60 秒爆款短剧四段式情绪曲线图',
        url: '',
        caption: '钩子（0-5s）→ 误会升级（5-25s）→ 反差爆发（25-50s）→ 卡点回调（50-65s）',
      },
    ],
    positive_examples: [
      {
        title: '正例：视觉先行 + 预期违背神吐槽 + 精准卡点',
        mediaType: 'image',
        mediaUrl: '',
        prompt: '【镜1·5s】特写：白衣仙尊周身金光万丈，双手结印悬空——镜头拉远，原来他在用意念同时摇十二杯芋泥波波。店长探头：“新来的，少放冰，别超灵力指标！”',
        highlights: [
          '开篇 3 秒用「金光结印 vs 摇奶茶」极强画面反差抓住注意力',
          '台词仅 14 字，一句「别超灵力指标」把世界观和笑点一次立住',
          '画面动作清晰可见，直接就能转成 AI 分镜提示词',
        ],
        explanation: '好漫剧剧本天然为镜头服务：字少、梗密、画面感强。',
      },
    ],
    negative_examples: [
      {
        title: '反例：全篇旁白流水账 + 书面说教台词',
        mediaType: 'image',
        mediaUrl: '',
        prompt: '旁白：“在一个古老的大陆上，仙尊修为达到了顶峰，因为缺少盘缠，他决定去一家名为甜蜜时光的饮品店寻找工作，他心里感到非常无奈和有趣……”',
        pitfalls: [
          '前 10 秒全是枯燥背景介绍，观众 2 秒内直接划走',
          '全靠旁白总结心理活动，画面完全不知道该拍什么',
          '台词像小学生作文，毫无喜剧节奏和角色个性',
        ],
        explanation: '漫剧不是有声小说，切忌用长篇旁白代替冲突与表演。',
        fix: '直接把人物扔进正在发生的尴尬/危机现场，用动作和短平快对白带出背景。',
      },
    ],
    cases: [
      {
        id: 'case-05-1',
        title: '实战案例：《仙尊的试用期》第 1 集从剧本到分镜落地',
        description: '完整呈现 8 镜 55 秒剧本如何把文字包袱转化为镜头语言、表情表演与节奏音效，并无缝导入平台分镜画布。',
        videoUrl: '',
        prompt:
          '中景，仙尊面无表情单指点向封口机，机器瞬间发出佛光嗡鸣自动封好二十杯奶茶，旁边店长目瞪口呆手中的扫把掉在地上，喜剧夸张光效与清脆音效卡点',
        refImages: [],
        refAudioUrl: '',
        tips: '在平台创意会话生成剧本后，可直接用分镜提交把每镜台词与画面一键落入画布。',
      },
    ],
  },
  {
    id: 'ch-06-depth-motion-ref',
    course_id: DEFAULT_ACADEMY_COURSE_ID,
    sort_order: 6,
    title: '第 6 章 白模 / 深度动作参考视频（DKT / yt-dlp 下载视频 → 深度捕捉）',
    summary: '掌握用平台内置 DKT / yt-dlp 下载线上动作视频，经素材库「深度捕捉」转为白模/深度动作参考视频，精准复刻高难度武打与舞蹈动作。',
    content_md: `## 核心目标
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
    prompt_text:
      '严格参考视频中的人物动作节奏、肢体轨迹与摄影机运镜，将画面主体替换为图1银灰短发穿深青立领风衣的女侦探，置身于图2雨夜霓虹天台场景中；动作流畅自然、衣摆随转身踢腿动作真实飘动，人物五官与服装细节严格保持图1一致，电影级雨夜逆光与湿润反光地面质感',
    prompts: [
      {
        id: 'p-06-depth-action',
        title: '深度/白模动作参考驱动角色出片提示词',
        scene: '复刻武打 / 舞蹈 / 复杂表演走位',
        prompt:
          '严格参考视频中的人物动作节奏、肢体轨迹与摄影机运镜，将画面主体替换为图1银灰短发穿深青立领风衣的女侦探，置身于图2雨夜霓虹天台场景中；动作流畅自然、衣摆随转身踢腿动作真实飘动，人物五官与服装细节严格保持图1一致，电影级雨夜逆光与湿润反光地面质感',
        tips: '一定要写清「参考动作与运镜，外观与场景以参考图为准」，避免模型把灰白深度质感画进成片。',
      },
      {
        id: 'p-06-depth-dance',
        title: '节奏舞蹈 / 偶像演出动作迁移提示词',
        scene: '抖音热门舞步迁移到原创二次元角色',
        prompt:
          '完全遵循参考视频的舞蹈节拍、手势细节与镜头推进节奏，主角为图1活力少女角色，身处图2赛博荧光舞台中央，舞台追光随动作扫过，裙摆与双马尾自然随舞姿甩动，表情自信灵动，全程不崩脸不丢手',
        tips: '如原视频超过 12 秒，先裁切出核心 5–8 秒动作段再做深度捕捉，单镜精度最高。',
      },
    ],
    showcase_media: [
      {
        id: 'm-06-1',
        type: 'video',
        title: '步骤 1：DKT / yt-dlp 下载的动作原视频',
        url: '',
        caption: '挑选 5–8 秒镜头稳定、单人主体清晰的动作片段',
      },
      {
        id: 'm-06-2',
        type: 'video',
        title: '步骤 2：素材库深度捕捉生成的深度/白模参考视频',
        url: '',
        caption: '剥离原片衣貌干扰，只保留纯净空间层次与动作轨迹',
      },
    ],
    positive_examples: [
      {
        title: '正例：单人一镜到底原片 → 深度捕捉 → 精准替换二次元主角',
        mediaType: 'video',
        mediaUrl: '',
        prompt: '参考深度视频的回旋踢轨迹与运镜，替换为图1武侠主角在图2竹林雨夜中施展凌厉招式，衣袂翻飞',
        highlights: [
          '复杂转身与重心转移零扭曲，手脚数量与透视完全正确',
          '完全保留图 1 角色颜值与服装，不被原视频真人长相污染',
          '镜头运动与动作节奏天然带实拍呼吸感',
        ],
        explanation: '好的深度参考源（稳镜头 + 清晰单主体 + 合适时长）是高难度动作戏成功的 80%。',
      },
    ],
    negative_examples: [
      {
        title: '反例：拿 0.5 秒一剪的混剪 MV 或人群遮挡视频做深度参考',
        mediaType: 'video',
        mediaUrl: '',
        prompt: '参考视频动作让角色跳舞',
        pitfalls: [
          '原视频频繁跳切导致深度图剧烈闪烁，成片画面崩坏闪屏',
          '前景多人穿梭遮挡主角，模型无法分辨该跟随谁的动作',
          '视频短于 2 秒或超 30 秒直接触发上游参考视频时长校验拦截',
        ],
        explanation: '快剪混剪和多人重叠会彻底破坏连续深度场，无法作为有效动作骨架。',
        fix: '选用 2–30 秒无剪辑跳切、主体突出的干净单镜头原片再执行深度捕捉。',
      },
    ],
    cases: [
      {
        id: 'case-06-1',
        title: '实战案例：抖音武术原片 → DKT 下载 → 深度捕捉 → 漫剧主角高燃出片',
        description: '全流程拆解：下载 6 秒回旋收剑原片 → 素材库一键深度捕捉 → 连线角色四视图与古风竹林图 → 生成电影级动作镜头。',
        videoUrl: '',
        prompt:
          '严格复刻参考深度视频的拔剑转身与收势节奏，主体为图1青衣剑客，场景为图2薄雾晨光竹林，竹叶随剑气飘落，镜头平稳跟随，服饰发丝与人物面容严格忠于图1',
        refImages: [],
        refAudioUrl: '',
        tips: '下载抖音外链若遇网络 SNI 干扰，可切换稳定网络或直接上传本地动作参考视频走同一套深度捕捉流程。',
      },
    ],
  },
  {
    id: 'ch-07-scene-3d-director',
    course_id: DEFAULT_ACADEMY_COURSE_ID,
    sort_order: 7,
    title: '第 7 章 场景三维与导演台（3D 素材、布局与人物站位参考生成）',
    summary: '使用平台「场景三维」搭建 3D 空间、导入道具、布置机位与人物站位，作为导演台导出精准构图参考图驱动大片级出图/出片。',
    content_md: `## 核心目标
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
    prompt_text:
      '严格遵循图1三维导演台机位参考图的透视关系、室内家具布局与两位人物站位朝向，将占位模型替换为图2女侦探（站在桌前左侧）与图3男助手（坐在桌对面右侧），渲染为高细节新国风赛博侦探事务所电影画面；保留左侧百叶窗冷蓝逆光与桌面台灯暖光对比，过肩中景构图自然，空间结构与人物比例精准无误，无白模塑料感',
    prompts: [
      {
        id: 'p-07-3d-render',
        title: '3D 导演台站位图 → 电影成品图/视频提示词',
        scene: '用 3D 空间参考图锁定机位与人物站位',
        prompt:
          '严格遵循图1三维导演台机位参考图的透视关系、室内家具布局与两位人物站位朝向，将占位模型替换为图2女侦探（站在桌前左侧）与图3男助手（坐在桌对面右侧），渲染为高细节新国风赛博侦探事务所电影画面；保留左侧百叶窗冷蓝逆光与桌面台灯暖光对比，过肩中景构图自然，空间结构与人物比例精准无误，无白模塑料感',
        tips: '一定要加上「去除白模塑料感、替换为真实材质与图2/图3角色外观」，避免画面保留 3D 灰模质感。',
      },
      {
        id: 'p-07-ots-sequence',
        title: '多机位正反打（OTS 过肩镜）空间统一提示词',
        scene: '双人谈判/审讯多机位零越轴',
        prompt:
          '严格依据图1三维过肩机位参考图的构图与前景遮挡比例，前景右侧虚化为男助手深色肩背轮廓，焦点清晰落在桌子对面左侧的图2女侦探脸上，背景书架与门窗位置完全忠于三维场景布局，微推镜头配合人物抬眼直视对方说话，电影级浅景深与真实皮肤光影',
        tips: '同一场对话在场景三维里一次拍出「全景建立 + A过肩 + B过肩 + 特写」4 张机位图，整场戏空间 100% 严丝合缝。',
      },
    ],
    showcase_media: [
      {
        id: 'm-07-1',
        type: 'image',
        title: '场景三维导演台：3D 布局与双人站位视图',
        url: '',
        caption: '提前锁定房间门窗方位、道具摆位、角色站位与 50mm 过肩机位',
      },
      {
        id: 'm-07-2',
        type: 'video',
        title: '基于 3D 机位参考图渲染生成的多机位成片',
        url: '',
        caption: '正反打零越轴，背景陈设与人物视线方向完全自洽',
      },
    ],
    positive_examples: [
      {
        title: '正例：先搭 3D 片场定 4 个机位，再批量渲染电影成片',
        mediaType: 'image',
        mediaUrl: '',
        prompt: '严格遵循图1 3D 机位布局，渲染为电影级雨夜侦探事务所，双人隔桌对峙，空间透视与光影真实',
        highlights: [
          '4 个机位切换时门窗、书架、台灯方位毫厘不差',
          '人物身高差、桌椅比例与眼神视线方向 100% 匹配',
          '改机位只需在 3D 里拖一下相机，不再靠文字碰运气抽卡',
        ],
        explanation: '场景三维把不可控的「文字猜透视」变成了可控的「数字片场实拍」。',
      },
    ],
    negative_examples: [
      {
        title: '反例：直接把粗糙 3D 截图喂给模型却不声明材质替换',
        mediaType: 'image',
        mediaUrl: '',
        prompt: '按这张图生成一个动画视频，两个人在说话',
        pitfalls: [
          '未要求去除白模/低模材质，结果成片像僵硬的早期 3D 塑料游戏过场',
          '未在提示词指明「哪个占位人对应哪张角色四视图」，双人外貌互换',
          '机位越过 180° 轴线，剪辑后两人像是朝着同一方向自言自语',
        ],
        explanation: '3D 截图提供的是「空间骨架与机位构图」，仍需在提示词中明确角色映射与最终美术渲染质感。',
        fix: '写清左右站位与角色图对应关系，并明确目标画风材质（如电影光影、真实布料、无白模感）。',
      },
    ],
    cases: [
      {
        id: 'case-07-1',
        title: '实战案例：3D 室内审讯室搭建 → 3 机位站位图 → 连贯谈判成片',
        description: '演示如何在场景三维里用 3 分钟摆出审讯桌、吊灯与双人站位，导出全景 + 双过肩机位参考图并驱动生成电影级对话段落。',
        videoUrl: '',
        prompt:
          '严格遵循图1三维过肩机位布局与透视，替换为图2银灰短发女侦探与图3嫌疑人，顶部单一暖白吊灯在桌面投下清晰光圈，背景铁门与单面镜位置严格一致，镜头缓慢推进，映画级暗调悬疑质感',
        refImages: [],
        refAudioUrl: '',
        tips: '把常用主场景（事务所、教室、客厅）保存为场景三维模板，整季漫剧都能反复调机位出片。',
      },
    ],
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

function normalizeChapterWriteFields(body = {}, existing = null) {
  const existingPrompts = existing ? safeJsonParse(existing.prompts_json, []) : []
  const existingMedia = existing ? safeJsonParse(existing.showcase_media_json || existing.media_json, []) : []
  const existingPos = existing ? safeJsonParse(existing.positive_examples_json, []) : []
  const existingNeg = existing ? safeJsonParse(existing.negative_examples_json, []) : []
  const existingGood = existing ? safeJsonParse(existing.good_example_json, existingPos[0] || {}) : {}
  const existingBad = existing ? safeJsonParse(existing.bad_example_json, existingNeg[0] || {}) : {}
  const existingCases = existing ? safeJsonParse(existing.cases_json, []) : []

  const rawPromptText = firstDefined(body.promptText, body.prompt_text)
  const rawPrompts = firstDefined(body.prompts, body.promptsJson, body.prompts_json)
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
        : String(first?.prompt || first?.text || first?.content || promptText || '')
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
  const media = rawMedia !== undefined ? normalizeArrayInput(rawMedia, []) : existingMedia

  const rawPos = firstDefined(
    body.positiveExamples,
    body.positive_examples,
    body.positiveExamplesJson,
    body.positive_examples_json,
  )
  const rawGood = firstDefined(body.goodExample, body.good_example, body.goodExampleJson, body.good_example_json)
  let positiveExamples = rawPos !== undefined ? normalizeArrayInput(rawPos, []) : existingPos
  let goodExample = rawGood !== undefined ? normalizeObjectInput(rawGood, {}) : existingGood
  if (rawGood !== undefined && rawPos === undefined) {
    positiveExamples = Object.keys(goodExample).length > 0 ? [goodExample] : []
  } else if (rawPos !== undefined && rawGood === undefined) {
    goodExample = positiveExamples[0] && typeof positiveExamples[0] === 'object' ? positiveExamples[0] : {}
  }

  const rawNeg = firstDefined(
    body.negativeExamples,
    body.negative_examples,
    body.negativeExamplesJson,
    body.negative_examples_json,
  )
  const rawBad = firstDefined(body.badExample, body.bad_example, body.badExampleJson, body.bad_example_json)
  let negativeExamples = rawNeg !== undefined ? normalizeArrayInput(rawNeg, []) : existingNeg
  let badExample = rawBad !== undefined ? normalizeObjectInput(rawBad, {}) : existingBad
  if (rawBad !== undefined && rawNeg === undefined) {
    negativeExamples = Object.keys(badExample).length > 0 ? [badExample] : []
  } else if (rawNeg !== undefined && rawBad === undefined) {
    badExample = negativeExamples[0] && typeof negativeExamples[0] === 'object' ? negativeExamples[0] : {}
  }

  const rawCases = firstDefined(body.cases, body.casesJson, body.cases_json)
  const cases = rawCases !== undefined ? normalizeArrayInput(rawCases, []) : existingCases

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
      firstDefined(body.contentMd, body.content_md) !== undefined
        ? String(firstDefined(body.contentMd, body.content_md) ?? '')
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

/** 幂等预置默认主课程与 7 大核心章节（仅当 academy_courses 为空时执行一次） */
export function ensureAcademySeeded(d = getBillingDb()) {
  if (seededDbs.has(d)) return false
  const row = d.prepare('SELECT COUNT(*) AS cnt FROM academy_courses').get()
  if (Number(row?.cnt || 0) > 0) {
    seededDbs.add(d)
    return false
  }
  withBillingTxn((tx) => {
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
      const promptsJson = JSON.stringify(ch.prompts || [])
      const mediaJson = JSON.stringify(ch.showcase_media || [])
      const posArr = ch.positive_examples || []
      const negArr = ch.negative_examples || []
      const goodObj = posArr[0] || {}
      const badObj = negArr[0] || {}
      const casesJson = JSON.stringify(ch.cases || [])
      insertCh.run(
        ch.id,
        ch.course_id,
        ch.sort_order,
        ch.title,
        ch.summary,
        ch.content_md,
        ch.prompt_text,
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

function formatChapter(row, completedMap = null) {
  const prompts = safeJsonParse(row.prompts_json, [])
  const showcaseMedia = safeJsonParse(row.showcase_media_json || row.media_json, [])
  const positiveExamples = safeJsonParse(row.positive_examples_json, []).map(enrichExampleForDisplay)
  const negativeExamples = safeJsonParse(row.negative_examples_json, []).map(enrichExampleForDisplay)
  const goodExample = enrichExampleForDisplay(safeJsonParse(row.good_example_json, positiveExamples[0] || {}))
  const badExample = enrichExampleForDisplay(safeJsonParse(row.bad_example_json, negativeExamples[0] || {}))
  const cases = safeJsonParse(row.cases_json, [])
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
    media: showcaseMedia,
    media_json: showcaseMedia,
    showcaseMedia,
    showcase_media: showcaseMedia,
    showcase_media_json: showcaseMedia,
    goodExample,
    good_example: goodExample,
    good_example_json: goodExample,
    badExample,
    bad_example: badExample,
    bad_example_json: badExample,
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
