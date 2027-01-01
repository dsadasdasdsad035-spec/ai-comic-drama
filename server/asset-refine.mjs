/**
 * 素材-场景/道具「标注精修」服务端核心模块与路由注册：
 *
 * 能力覆盖：
 * 1. annotate：图钉（pin）与框选（box）多处标注批量精修（① ② ③ 空间定位 + 局部保护约束）；
 * 2. inpaint：画笔涂抹局部重绘，复用 server/face-refine-blend.mjs 本地羽化像素融合，未涂抹区域 100% 保留原像素；
 * 3. preset：一键氛围/材质预设（场景 5 项 + 道具 4 项），支持独立使用或叠加于标注/局部重绘；
 * 4. 暴露标准 registerAssetRefineRoutes(app, deps) 路由注册函数（兼容 express/connect 风格与 server/app.ts 中间件风格）。
 */

import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { recordPendingAsyncTask, isRecoverablePollingError } from './billing/guard.mjs'
import { markAsyncBillingJobStatus } from './billing/wallet.mjs'
import {
  MAX_REF_BYTES,
  localFileForRef as localFileForRefDefault,
  parseProjectMediaUrl as parseProjectMediaUrlDefault,
  saveProjectImage as saveProjectImageDefault,
} from './media.mjs'
import { formatMaskRegionHint } from './face-refine.mjs'
import {
  blendFaceRefineInpaint,
  inferNearestRatio,
  inspectMaskDataUrl,
  parseImageDataUrl,
  probeImageSize,
} from './face-refine-blend.mjs'
import {
  normalizeImageQuality,
  parseImageResolutionInput,
  pixelSizeForRatioAndResolution,
  resolveImageRequestSpec,
} from './image-resolution.mjs'

let apimartModPromise = null
function loadApimartModule() {
  if (!apimartModPromise) apimartModPromise = import('./apimart.mjs')
  return apimartModPromise
}

const MAX_CUSTOM_PROMPT_CHARS = 2400
const MAX_ANNOTATION_INSTRUCTION_CHARS = 400
const MAX_ANNOTATIONS = 12
const MAX_MASK_DATA_URL_BYTES = 30 * 1024 * 1024
const DEFAULT_UPSTREAM_TIMEOUT_MS = 180_000
const DEFAULT_DOWNLOAD_TIMEOUT_MS = 60_000
const DATA_IMAGE_RE = /^data:image\/(png|jpeg|jpg|webp);base64,([A-Za-z0-9+/=\s]+)$/i
const CIRCLED_NUMBERS = ['①', '②', '③', '④', '⑤', '⑥', '⑦', '⑧', '⑨', '⑩', '⑪', '⑫']

export class AssetRefineParamError extends Error {
  constructor(message, { status = 400, kind = 'bad-request', code = '' } = {}) {
    super(String(message || '素材精修参数无效'))
    this.name = 'AssetRefineParamError'
    this.status = status
    this.kind = kind
    this.code = code
  }
}

export const ASSET_REFINE_SCENE_PRESETS = {
  rain_neon: {
    id: 'rain_neon',
    assetKind: 'scene',
    label: '雨夜霓虹',
    desc: '潮湿雨夜地面反光与霓虹冷暖辉光',
    aliases: ['rain_neon', 'rain-neon', 'neon_rain', '雨夜霓虹', '霓虹雨夜'],
    prompt:
      '将场景氛围调整为电影级雨夜霓虹质感：地面与物体表面呈现真实潮湿积水与拉长霓虹倒影，空气中带有细腻雨丝与轻微潮湿水雾散射，冷青与暖洋红/琥珀色霓虹光影交织，严格保留原场景建筑结构、机位视角与空间透视不变',
    summary: '雨夜霓虹氛围',
  },
  dusk_backlight: {
    id: 'dusk_backlight',
    assetKind: 'scene',
    label: '黄昏逆光',
    desc: '低角度黄金夕阳逆光与温暖轮廓光晕',
    aliases: ['dusk_backlight', 'dusk-backlight', 'sunset_backlight', '黄昏逆光', '夕阳逆光', '日落逆光'],
    prompt:
      '将场景光影重塑为电影级黄昏逆光黄金时刻：低角度暖琥珀色夕阳从远景斜射，建筑与景物边缘勾勒通透金色轮廓光，拉长自然柔和地面投影，空气中弥漫克制真实的丁达尔暖光薄雾，严格保持原场景构图、景物与空间结构不变',
    summary: '黄昏逆光氛围',
  },
  cool_overcast: {
    id: 'cool_overcast',
    assetKind: 'scene',
    label: '清冷阴天',
    desc: '克制冷调漫射阴天光与柔和空气透视',
    aliases: ['cool_overcast', 'cool-overcast', 'overcast_cool', '清冷阴天', '阴天冷调', '冷灰阴天'],
    prompt:
      '将场景光影调整为清冷阴天自然漫射光氛围：天空呈柔和灰蓝低饱和散射光源，消除刺眼硬影，整体色调偏克制青灰冷调且暗部层次扎实，远景带有细腻自然的空气透视感，严格保持场景构图与建筑细节不变',
    summary: '清冷阴天光影',
  },
  clean_clutter: {
    id: 'clean_clutter',
    assetKind: 'scene',
    label: '清理杂物',
    desc: '去除画面多余杂物干扰，还原干净空镜',
    aliases: ['clean_clutter', 'clean-clutter', 'declutter', '清理杂物', '去杂物', '净化空镜'],
    prompt:
      '清理场景画面中的零散杂物、多余垃圾、凌乱电线、路人残影与无关小物件，对清理后的地面、墙面与背景纹理进行自然无缝修补，使空镜构图干净利落，严格保留主体建筑、核心陈设、透视关系与原有光影一致',
    summary: '清理场景杂物',
  },
  enhance_lighting: {
    id: 'enhance_lighting',
    assetKind: 'scene',
    label: '增强光影',
    desc: '电影级明暗纵深、体积光与材质反光强化',
    aliases: ['enhance_lighting', 'enhance-lighting', 'lighting_boost', '增强光影', '光影强化', '电影布光'],
    prompt:
      '在不改变原场景构图、色调倾向与物体布局的前提下全面增强电影级光影质感：拉大主光与暗部的自然明暗纵深，强化缝隙与转角处的环境光遮蔽（AO）、细腻材质漫反射与高光层次，加入克制真实的体积光呼吸感与空气纵深',
    summary: '电影级光影强化',
  },
}

export const ASSET_REFINE_PROP_PRESETS = {
  weathered_battle: {
    id: 'weathered_battle',
    assetKind: 'prop',
    label: '做旧战损',
    desc: '岁月包浆、边缘掉漆、金属刮擦与战损痕迹',
    aliases: ['weathered_battle', 'weathered-battle', 'battle_worn', '做旧战损', '战损做旧', '旧化磨损'],
    prompt:
      '为道具表面赋予电影写实级做旧与战损质感：在受力边角与表面增加真实自然的掉漆露底、细密刮擦划痕、轻度氧化锈蚀、烟熏污渍与克制战损刻痕，整体呈现岁月包浆与使用厚重感，严格保持道具外形轮廓、比例结构与机位视角不变',
    summary: '做旧战损质感',
  },
  glow_fx: {
    id: 'glow_fx',
    assetKind: 'prop',
    label: '发光特效',
    desc: '核心纹路与能量节点自发光辉光与表面反光',
    aliases: ['glow_fx', 'glow-fx', 'emissive_glow', '发光特效', '自发光', '能量发光'],
    prompt:
      '为道具核心结构、铭文纹路、宝石或能量节点增添真实电影级自发光特效：柔和清晰的内核高亮配合细腻外溢光晕（bloom），并在道具相邻金属/材质表面投射真实的局部彩色反射光，不遮挡道具清晰结构与边缘轮廓',
    summary: '自发光特效强化',
  },
  enhance_material: {
    id: 'enhance_material',
    assetKind: 'prop',
    label: '材质强化',
    desc: '微观物理肌理增强，告别光滑塑料感',
    aliases: ['enhance_material', 'enhance-material', 'material_boost', '材质强化', '质感强化', '物理材质'],
    prompt:
      '全面强化道具的物理级微观表面材质表现，彻底去除光滑塑料与 CG 廉价感：真实还原金属拉丝与微划痕、木质导管纹理、皮革毛孔折痕、织物经纬、石材颗粒或玻璃透明折射与各向异性高光，严格保持道具造型、配色与角度不变',
    summary: '物理材质微观强化',
  },
  white_bg_standard: {
    id: 'white_bg_standard',
    assetKind: 'prop',
    label: '纯白底规范化',
    desc: '去除杂乱背景与手部，标准纯白棚拍道具设定图',
    aliases: ['white_bg_standard', 'white-bg-standard', 'white_bg', '纯白底规范化', '纯白底', '白底规范'],
    prompt:
      '将道具转换为标准电影美术纯白底设定图：彻底去除原背景杂物、手部与环境干扰，统一置于干净均匀的纯白棚拍背景中央，道具底部仅保留极其柔和克制的自然接触投影，布光均匀清晰展现全貌细节，道具自身造型、比例、纹理与色彩严格保持原样不变',
    summary: '纯白底规范设定图',
  },
}

export const ASSET_REFINE_COSTUME_PRESETS = {
  minimal_silhouette: {
    id: 'minimal_silhouette',
    assetKind: 'costume',
    label: '高级极简廓形',
    desc: '高定立体剪裁、克制极简线条与高级哑光垂坠',
    aliases: ['minimal_silhouette', 'minimal-silhouette', '极简廓形', '高级极简廓形'],
    prompt:
      '将服装整体升级为高定极简廓形美学：强化利落流畅的立体剪裁线条与克制比例，去除多余繁琐装饰，呈现高级哑光面料的自然重力垂坠与细腻走线，严格保留服装核心品类与主结构辨识度',
    summary: '高级极简廓形',
  },
  hanfu_gold: {
    id: 'hanfu_gold',
    assetKind: 'costume',
    label: '古风织金刺绣',
    desc: '华美东方暗纹织金、云纹盘扣与丝绸光泽',
    aliases: ['hanfu_gold', 'hanfu-gold', '古风织金', '古风织金刺绣'],
    prompt:
      '为服装融入高定古风织金刺绣工艺：在衣襟、袖口与下摆点缀细腻暗金云纹/缠枝刺绣与立体滚边，面料呈现温润丝绸织锦光泽与层次丰富的自然垂坠褶皱，严格保持服装主体轮廓与展示视角不变',
    summary: '古风织金刺绣',
  },
  cyber_techwear: {
    id: 'cyber_techwear',
    assetKind: 'costume',
    label: '赛博机能防水',
    desc: '哑光压胶防水布、战术织带、反光滚边与金属卡扣',
    aliases: ['cyber_techwear', 'cyber-techwear', '赛博机能', '赛博机能防水'],
    prompt:
      '将服装重塑为高阶赛博机能风质感：采用哑光压胶防水冲锋布与立体多片式剪裁，加入克制精致的压胶防水拉链、金属磁吸卡扣、机能织带与微妙低饱和反光滚边细节，呈现硬朗挺括的机能垂感',
    summary: '赛博机能防水',
  },
  vintage_washed: {
    id: 'vintage_washed',
    assetKind: 'costume',
    label: '做旧复古水洗',
    desc: '自然酶洗落色、毛边做旧质感与复古温润色调',
    aliases: ['vintage_washed', 'vintage-washed', '复古水洗', '做旧复古水洗'],
    prompt:
      '为服装赋予真实复古水洗做旧质感：在缝线、领口、袖口与褶皱受力处呈现细腻自然的酶洗落色、微磨白与柔和复古色调，增强织物肌理与穿着岁月感，严格保留原有版型结构与边缘清晰度',
    summary: '做旧复古水洗',
  },
}

export const ASSET_REFINE_PRESETS = {
  ...ASSET_REFINE_SCENE_PRESETS,
  ...ASSET_REFINE_PROP_PRESETS,
  ...ASSET_REFINE_COSTUME_PRESETS,
}

export const COSTUME_SILHOUETTE_PROMPTS = {
  slim: { label: '修身剪裁', prompt: '服装版型调整为利落修身剪裁（tailored slim fit），贴合身体比例、线条干净利落' },
  oversize: { label: '宽松 Oversize', prompt: '服装版型调整为宽松 Oversize 廓形，落肩宽袖、自然空气感垂坠褶皱' },
  a_line: { label: '收腰 A 字', prompt: '服装版型调整为收腰 A 字廓形，强调高腰收束与优雅外扩下摆' },
  structured_shoulder: { label: '立体垫肩', prompt: '服装肩部强化为高定立体垫肩结构，肩线挺括有建筑感' },
  asymmetric: { label: '不对称解构', prompt: '服装版型融入克制的不对称解构剪裁，错落衣襟或斜裁下摆增强设计张力' },
}

export const COSTUME_FABRIC_PROMPTS = {
  cotton_linen: { label: '柔软棉麻', prompt: '面料材质改为天然柔软棉麻，可见细腻经纬织纹与柔和哑光垂坠' },
  silk_satin: { label: '光泽丝绸', prompt: '面料材质改为高定光泽真丝绸缎，呈现丝滑流动的高光折射与轻盈垂坠褶皱' },
  heavy_denim: { label: '重磅牛仔', prompt: '面料材质改为重磅斜纹丹宁牛仔，挺括有筋骨感，车线清晰扎实' },
  matte_leather: { label: '哑光皮革', prompt: '面料材质改为高级哑光小牛皮革，细密天然皮纹与克制柔和的漫反射高光' },
  techwear_shell: { label: '赛博机能冲锋布', prompt: '面料材质改为防风防水压胶机能冲锋布，哑光硬挺并带科技压胶接缝细节' },
  wool_knit: { label: '粗纺毛呢/针织', prompt: '面料材质改为厚实粗纺毛呢或立体针织肌理，手感温润饱满、边缘柔和' },
}

export const COSTUME_COLLAR_PROMPTS = {
  mandarin: { label: '中式立领', prompt: '领型快改为精致立领/中式立领结构，线条挺拔利落' },
  lapel: { label: '西装翻领', prompt: '领型快改为经典翻领/驳领剪裁，折角清晰利落' },
  v_neck: { label: '优雅 V 领', prompt: '领型快改为利落 V 领剪裁，拉长颈部比例' },
  hooded: { label: '机能连帽', prompt: '领部增加立体连帽结构，帽檐自然垂坠成型' },
}

export const COSTUME_SLEEVE_PROMPTS = {
  puff: { label: '泡泡袖', prompt: '袖型快改为立体泡泡袖设计，肩头微蓬、袖口自然收束' },
  sleeveless: { label: '无袖剪裁', prompt: '袖型快改为干净利落的无袖剪裁，袖窿包边工整' },
  tech_cuff: { label: '机能束口袖', prompt: '袖型快改为机能魔术贴/罗纹束口袖，袖口层次分明' },
}

export const COSTUME_HEM_PROMPTS = {
  wide_leg: { label: '阔腿垂坠', prompt: '下装/下摆快改为大气阔腿垂坠剪裁，纵向褶皱流畅' },
  pleated: { label: '立体百褶', prompt: '下摆快改为均匀工整的立体百褶设计，压褶锐利自然' },
  slit: { label: '利落开叉', prompt: '下摆加入克制利落的侧开叉或前开叉设计，增强动感层次' },
  train: { label: '优雅拖尾', prompt: '下摆延伸为优雅飘逸的礼服拖尾轮廓，垂坠感自然' },
}

export function normalizeCostumeTuning(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const out = {}
  if (typeof raw.silhouette === 'string' && COSTUME_SILHOUETTE_PROMPTS[raw.silhouette.trim()]) {
    out.silhouette = raw.silhouette.trim()
  }
  if (typeof raw.fabric === 'string' && COSTUME_FABRIC_PROMPTS[raw.fabric.trim()]) {
    out.fabric = raw.fabric.trim()
  }
  if (typeof raw.primaryColor === 'string' && raw.primaryColor.trim()) {
    out.primaryColor = raw.primaryColor.trim().slice(0, 40)
  }
  if (typeof raw.secondaryColor === 'string' && raw.secondaryColor.trim()) {
    out.secondaryColor = raw.secondaryColor.trim().slice(0, 40)
  }
  if (typeof raw.colorNote === 'string' && raw.colorNote.trim()) {
    out.colorNote = raw.colorNote.trim().slice(0, 120)
  }
  if (typeof raw.collar === 'string' && COSTUME_COLLAR_PROMPTS[raw.collar.trim()]) {
    out.collar = raw.collar.trim()
  }
  if (typeof raw.sleeve === 'string' && COSTUME_SLEEVE_PROMPTS[raw.sleeve.trim()]) {
    out.sleeve = raw.sleeve.trim()
  }
  if (typeof raw.hem === 'string' && COSTUME_HEM_PROMPTS[raw.hem.trim()]) {
    out.hem = raw.hem.trim()
  }
  return Object.keys(out).length > 0 ? out : null
}

// =========================================================================
// v2.0 可视化微调结构化字典（场景 sceneTuning / 道具 propTuning / 结构保持）
// =========================================================================

export const STRUCTURE_STRENGTH_PROMPTS = {
  strong: {
    label: '强锁定',
    prompt:
      '结构保持强度（强锁定）：严格锁定原图几何轮廓、建筑/物体外形与机位视角，仅调整光影、色彩、氛围与表面材质质感，绝不改动主体结构',
    summary: '强锁定原结构',
  },
  balanced: {
    label: '平衡微调',
    prompt:
      '结构保持强度（平衡微调）：完整保留原图主体构图、核心物体辨识度与空间透视，允许自然优化细节纹理与光影氛围',
    summary: '保持主体结构',
  },
  creative: {
    label: '大幅重塑',
    prompt:
      '结构保持强度（大幅重塑）：在保留核心场景主题/道具设计语言的前提下，允许按目标视角（如全景/360°环景/三视图）或风格要求进行合理构图延展与深度重塑',
    summary: '允许大幅重塑',
  },
}

const SCENE_VIEW_PROMPTS = {
  keep: { label: '保持原视角', prompt: '' },
  panorama: {
    label: '全景图',
    prompt: '视角与画幅：扩展为开阔的全景视野（wide panoramic view），展现更完整的环境纵深与左右延展空间',
  },
  pano_360: {
    label: '360° 环景',
    prompt:
      '视角与画幅：展开为 360° 等距柱状环景图（360-degree equirectangular panorama），四周环境无缝环绕连贯展开，深景深全画面清晰',
  },
  ultra_wide: {
    label: '超广角',
    prompt: '视角与画幅：采用电影级超广角镜头（ultra-wide 16mm lens），增强近大远小的空间张力与宏阔感',
  },
  bird_eye: {
    label: '鸟瞰俯拍',
    prompt: '视角与画幅：切换为高空鸟瞰俯拍视角（high-angle bird-eye aerial view），清晰呈现整体空间布局与纵深关系',
  },
  low_angle: {
    label: '低角度仰拍',
    prompt: '视角与画幅：采用贴地低角度仰拍镜头（dramatic low-angle upward shot），凸显建筑或景物的宏伟高耸与视觉压迫感',
  },
  cinemascope_239: {
    label: '2.39:1 宽银幕',
    prompt: '视角与画幅：呈现 2.39:1 电影变形宽银幕构图感（anamorphic 2.39:1 cinemascope framing），横向视觉更具史诗电影张力',
  },
}

const SCENE_TIME_WEATHER_PROMPTS = {
  morning_mist: {
    label: '清晨薄雾',
    prompt: '时间与天气：清晨柔光与细腻薄雾（early morning soft light with delicate mist），空气通透带微凉晨曦层次',
  },
  golden_hour: {
    label: '黄金时刻',
    prompt: '时间与天气：日落黄金时刻（golden hour sunset），低角度温暖金橙色斜射日光，柔和拉长阴影与金色边缘光',
  },
  noon_clear: {
    label: '正午晴空',
    prompt: '时间与天气：正午晴朗通透日光（clear midday sunlight），高照度自然色彩与明快清晰投影',
  },
  blue_hour: {
    label: '蓝调黄昏',
    prompt: '时间与天气：日落后蓝调黄昏时刻（cinematic blue hour twilight），天空呈深邃幽蓝，室内与街区暖灯点亮形成高级冷暖对比',
  },
  rain_neon: {
    label: '雨夜霓虹',
    prompt: '时间与天气：电影级雨夜霓虹（cyberpunk rainy night with neon reflections），湿润雨地积水倒影、细密雨丝与霓虹辉光',
  },
  tyndall_rays: {
    label: '丁达尔光束',
    prompt: '大气光效：空气中透出克制真实的丁达尔斜射体积光束（volumetric Tyndall god rays），强化空间纵深感',
  },
  snow_dust: {
    label: '雪雾沙尘',
    prompt: '大气天气：空气中弥漫细腻飘雪或沧桑风尘烟雾（atmospheric snow/dust haze），增强画面叙事氛围与层次',
  },
}

const SCENE_LIGHT_QUALITY_PROMPTS = {
  soft: {
    label: '柔和漫射',
    prompt: '光质：柔和漫射自然光（soft diffused lighting），明暗过渡细腻平滑，阴影柔和',
  },
  hard: {
    label: '强烈明暗硬光',
    prompt: '光质：高反差强烈明暗硬光（high-contrast chiaroscuro hard light），阴影边缘锐利，极具悬疑戏剧张力',
  },
  rim_backlight: {
    label: '逆光轮廓光',
    prompt: '光质：电影逆光轮廓光（dramatic rim backlighting），主体边缘勾勒通透亮边，立体感突出',
  },
}

const SCENE_MATERIAL_PROMPTS = {
  wet_reflection: {
    label: '潮湿反光',
    prompt: '场景质感：地面与材质表面带真实潮湿水膜与水洼倒影（wet reflective puddles and damp surfaces）',
  },
  weathered_wall: {
    label: '风化做旧墙面',
    prompt: '场景质感：建筑墙面与设施呈现自然风化、斑驳剥落与岁月沧桑肌理（weathered aged surfaces）',
  },
  film_grain_35mm: {
    label: '35mm 胶片颗粒',
    prompt: '场景质感：叠加细腻真实的 35mm 电影胶片颗粒与胶片色彩宽容度（35mm Kodak film grain texture）',
  },
  clean_arch: {
    label: '干净建筑渲染',
    prompt: '场景质感：建筑线条利落整洁，材质干净现代，呈现高精建筑摄影质感（clean architectural photography）',
  },
  tilt_shift: {
    label: '移轴微缩感',
    prompt: '场景质感：移轴微缩模型摄影效果（tilt-shift miniature optics），上下边缘自然虚化聚焦中景',
  },
}

const SCENE_STYLE_PROMPTS = {
  cinematic_real: {
    label: '写实电影摄影',
    prompt: '画面风格：写实电影级实拍摄影（photorealistic cinematic live-action film still），杜绝廉价 CG 感',
  },
  guoman_cyber: {
    label: '国漫厚涂赛博',
    prompt: '画面风格：高端国漫厚涂赛博朋克美术风格（stylized Chinese anime painterly cyberpunk concept art）',
  },
  ink_wash: {
    label: '水墨国风意境',
    prompt: '画面风格：东方水墨国风电影意境（Chinese ink-wash poetic concept art），留白与墨韵层次雅致',
  },
  wasteland: {
    label: '废土末世',
    prompt: '画面风格：废土末世纪实美术风格（post-apocalyptic gritty wasteland realism），低饱和沧桑质感',
  },
  healing_handdrawn: {
    label: '治愈手绘',
    prompt: '画面风格：温暖治愈系手绘动画背景风格（warm healing hand-painted anime background art），色彩通透明快',
  },
}

const SCENE_DOF_PROMPTS = {
  deep_focus: {
    label: '深景深全景清晰',
    prompt: '景深与镜头：深景深（deep focus f/11），前景至远景细节均清晰锐利',
  },
  shallow_bokeh: {
    label: '浅景深前景虚化',
    prompt: '景深与镜头：电影浅景深（shallow depth of field with creamy bokeh），前后景自然虚化突出视觉焦点',
  },
  aerial_perspective: {
    label: '空气透视纵深',
    prompt: '景深与镜头：强化远中近三层空气透视纵深（strong atmospheric depth perspective）',
  },
  anamorphic_flare: {
    label: '电影镜头眩光',
    prompt: '景深与镜头：克制真实的变形宽银幕镜头横向光晕眩光（subtle anamorphic lens flare）',
  },
}

const PROP_MATERIAL_PROMPTS = {
  brushed_metal: {
    label: '拉丝金属',
    prompt: '拉丝金属材质（anisotropic brushed metal with crisp micro-scratches and realistic metallic specular highlights）',
  },
  aged_brass: {
    label: '做旧黄铜',
    prompt: '做旧古铜/黄铜材质（aged antique brass with warm bronze patina and oxidized recessed crevices）',
  },
  crystal_glass: {
    label: '透明水晶玻璃',
    prompt: '透明水晶玻璃材质（translucent crystal glass with physically accurate refraction, caustics and crisp edge specular）',
  },
  rough_wood: {
    label: '粗糙木纹',
    prompt: '天然粗糙木纹材质（organic rough wood grain with tactile pores, subtle splits and matte sheen）',
  },
  matte_ceramic: {
    label: '磨砂陶瓷',
    prompt: '细腻磨砂陶瓷材质（fine matte ceramic glaze with subtle surface micro-texture and soft diffuse roll-off）',
  },
  leather_fabric: {
    label: '皮革织物',
    prompt: '真实皮革与织物材质（tactile worn leather pores, stitched seams and woven fabric fibers）',
  },
  emissive_energy: {
    label: '发光能量体',
    prompt: '核心自发光能量体材质（controlled luminous emissive energy core with soft optical bloom and local bounce light）',
  },
}

const PROP_WEAR_PROMPTS = {
  brand_new: {
    label: '全新出厂',
    prompt: '品相与做旧：全新出厂完美状态（mint brand-new factory condition），表面整洁无划痕、质感精致',
  },
  light_wear: {
    label: '轻微使用痕迹',
    prompt: '品相与做旧：轻微自然使用痕迹（subtle everyday wear），边角略有细腻抛光磨损与生活气息，避免假新塑料感',
  },
  battle_worn: {
    label: '战损划痕缺口',
    prompt: '品相与做旧：明显战损划痕与边角磕碰缺口（battle-worn scratches, chipped paint and impact dings），充满实战沧桑感',
  },
  rusted: {
    label: '生锈斑驳氧化',
    prompt: '品相与做旧：深度氧化生锈与斑驳侵蚀（heavy oxidation, rust patches and aged corrosion patina），年代厚重感强烈',
  },
  muddy_scorched: {
    label: '泥污焦痕',
    prompt: '品相与做旧：表面沾染真实泥污、水渍与烟熏焦痕（mud splatters, damp grime and scorched burn marks）',
  },
}

const PROP_LIGHTING_BG_PROMPTS = {
  studio_clean: {
    label: '棚拍纯净底',
    prompt: '打光与背景：干净均匀的棚拍纯净纯色背景（clean neutral studio backdrop with soft contact shadow），便于作为资产参考图',
  },
  macro_product: {
    label: '电影微距产品光',
    prompt: '打光与背景：电影微距商业产品布光（cinematic macro product lighting），精准勾勒高光渐变与微观肌理',
  },
  dark_rim: {
    label: '暗黑轮廓光',
    prompt: '打光与背景：深邃暗黑背景配锐利边缘轮廓光（moody dark backdrop with dramatic rim lighting），凸显神秘主角道具气场',
  },
  cyber_neon_refl: {
    label: '赛博霓虹反光',
    prompt: '打光与背景：暗调环境叠加冷青与洋红赛博霓虹边缘反光（cyberpunk neon cyan-magenta environmental reflections）',
  },
}

const PROP_CRAFT_PROMPTS = {
  minimal_industrial: {
    label: '极简工业风',
    prompt: '工艺细节：极简现代工业设计工艺（minimalist industrial precision finish），线条克制利落',
  },
  precision_mecha: {
    label: '精密机械雕花',
    prompt: '工艺细节：精密机械结构、微雕花纹、铆钉与卡扣细节（intricate mechanical engravings, rivets and precision joinery）',
  },
  handcrafted_raw: {
    label: '手工粗犷质感',
    prompt: '工艺细节：手工锻造与粗犷锤击肌理（handcrafted artisan hammer marks and organic imperfections）',
  },
  antique_patina: {
    label: '古董包浆纹路',
    prompt: '工艺细节：传世古董温润包浆与岁月沉淀纹路（heirloom antique patina and fine aged crazing）',
  },
}

const PROP_VIEW_STYLE_PROMPTS = {
  keep_view: { label: '保持原视角', prompt: '' },
  three_view: {
    label: '三视图（正/侧/背）',
    prompt:
      '视角与设定：转换为标准道具三视图设定（orthographic front, side and back turnaround sheet），比例严格一致，便于一致性参考',
  },
  iso_45: {
    label: '45° 立体展示',
    prompt: '视角与设定：呈现经典 45° 三分之四立体展示视角（3/4 isometric hero product angle），充分展现立体结构',
  },
  realistic_photo: {
    label: '写实摄影',
    prompt: '画面风格：超高精度写实棚拍实物摄影（photorealistic physical prop photography）',
  },
  guoman_painted: {
    label: '国漫厚涂',
    prompt: '画面风格：精致国漫厚涂道具原画风格（stylized Chinese anime painterly prop concept art）',
  },
}

function describeColorTempK(kelvin) {
  if (!Number.isFinite(kelvin)) return null
  const k = Math.max(2800, Math.min(7500, Math.round(kelvin)))
  if (k <= 3100) {
    return {
      k,
      label: `${k}K 暖烛光`,
      prompt: `色温控制：${k}K 极暖烛光/钨丝灯色调（warm ${k}K amber candlelight color temperature）`,
    }
  }
  if (k <= 4000) {
    return {
      k,
      label: `${k}K 暖金电影光`,
      prompt: `色温控制：${k}K 暖金色电影色温（warm ${k}K golden tungsten cinematic color temperature）`,
    }
  }
  if (k <= 5800) {
    return {
      k,
      label: `${k}K 自然中性光`,
      prompt: `色温控制：${k}K 自然日光中性白平衡（neutral ${k}K daylight color temperature）`,
    }
  }
  return {
    k,
    label: `${k}K 清冷电影蓝`,
    prompt: `色温控制：${k}K 清冷电影青蓝色温（cool ${k}K cinematic steel-blue color temperature）`,
  }
}

function normalizeStructureStrength(raw, fallbackStrength = 70) {
  if (raw === undefined || raw === null || raw === '') return ''
  const s = String(raw).trim().toLowerCase()
  if (s === 'strong' || s === 'balanced' || s === 'creative') return s
  if (fallbackStrength <= 35) return 'strong'
  if (fallbackStrength > 75) return 'creative'
  return 'balanced'
}

function normalizeSceneTuning(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const out = {}
  if (typeof raw.preset === 'string' && raw.preset.trim()) out.preset = raw.preset.trim().slice(0, 64)
  if (typeof raw.view === 'string' && SCENE_VIEW_PROMPTS[raw.view.trim()]) {
    const v = raw.view.trim()
    if (v !== 'keep') out.view = v
  }
  if (Array.isArray(raw.timeWeather)) {
    const valid = [...new Set(raw.timeWeather.map((x) => String(x || '').trim()).filter((x) => SCENE_TIME_WEATHER_PROMPTS[x]))]
    if (valid.length) out.timeWeather = valid
  } else if (typeof raw.timeWeather === 'string' && SCENE_TIME_WEATHER_PROMPTS[raw.timeWeather.trim()]) {
    out.timeWeather = [raw.timeWeather.trim()]
  }
  if (raw.colorTempK !== undefined && raw.colorTempK !== null && raw.colorTempK !== '') {
    const n = Number(raw.colorTempK)
    if (Number.isFinite(n)) out.colorTempK = Math.max(2800, Math.min(7500, Math.round(n)))
  }
  if (typeof raw.lightQuality === 'string' && SCENE_LIGHT_QUALITY_PROMPTS[raw.lightQuality.trim()]) {
    out.lightQuality = raw.lightQuality.trim()
  }
  if (typeof raw.surfaceMaterial === 'string' && SCENE_MATERIAL_PROMPTS[raw.surfaceMaterial.trim()]) {
    out.surfaceMaterial = raw.surfaceMaterial.trim()
  }
  if (typeof raw.artStyle === 'string' && SCENE_STYLE_PROMPTS[raw.artStyle.trim()]) {
    out.artStyle = raw.artStyle.trim()
  }
  if (typeof raw.dofLens === 'string' && SCENE_DOF_PROMPTS[raw.dofLens.trim()]) {
    out.dofLens = raw.dofLens.trim()
  }
  return Object.keys(out).length > 0 ? out : null
}

function normalizePropTuning(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const out = {}
  if (typeof raw.preset === 'string' && raw.preset.trim()) out.preset = raw.preset.trim().slice(0, 64)
  if (Array.isArray(raw.materials)) {
    const valid = [...new Set(raw.materials.map((x) => String(x || '').trim()).filter((x) => PROP_MATERIAL_PROMPTS[x]))]
    if (valid.length) out.materials = valid
  } else if (typeof raw.material === 'string' && PROP_MATERIAL_PROMPTS[raw.material.trim()]) {
    out.materials = [raw.material.trim()]
  }
  if (typeof raw.wearLevel === 'string' && PROP_WEAR_PROMPTS[raw.wearLevel.trim()]) {
    out.wearLevel = raw.wearLevel.trim()
  } else if (typeof raw.wear === 'string' && PROP_WEAR_PROMPTS[raw.wear.trim()]) {
    out.wearLevel = raw.wear.trim()
  }
  if (typeof raw.lightingBg === 'string' && PROP_LIGHTING_BG_PROMPTS[raw.lightingBg.trim()]) {
    out.lightingBg = raw.lightingBg.trim()
  } else if (typeof raw.lighting === 'string' && PROP_LIGHTING_BG_PROMPTS[raw.lighting.trim()]) {
    out.lightingBg = raw.lighting.trim()
  }
  if (typeof raw.craftDetail === 'string' && PROP_CRAFT_PROMPTS[raw.craftDetail.trim()]) {
    out.craftDetail = raw.craftDetail.trim()
  }
  if (typeof raw.viewStyle === 'string' && PROP_VIEW_STYLE_PROMPTS[raw.viewStyle.trim()]) {
    const v = raw.viewStyle.trim()
    if (v !== 'keep_view') out.viewStyle = v
  }
  return Object.keys(out).length > 0 ? out : null
}

export function getAssetRefinePresets(assetKind) {
  if (assetKind === 'scene') return Object.values(ASSET_REFINE_SCENE_PRESETS)
  if (assetKind === 'prop') return Object.values(ASSET_REFINE_PROP_PRESETS)
  if (assetKind === 'costume') return Object.values(ASSET_REFINE_COSTUME_PRESETS)
  return Object.values(ASSET_REFINE_PRESETS)
}

function lookupPreset(assetKind, raw) {
  const s = String(raw ?? '').trim()
  if (!s) return null
  const lower = s.toLowerCase()
  const primaryCatalog =
    assetKind === 'prop'
      ? ASSET_REFINE_PROP_PRESETS
      : assetKind === 'costume'
        ? ASSET_REFINE_COSTUME_PRESETS
        : ASSET_REFINE_SCENE_PRESETS
  for (const item of Object.values(primaryCatalog)) {
    if (item.id === lower || item.label === s || item.aliases.some((a) => a.toLowerCase() === lower)) {
      return item
    }
  }
  for (const item of Object.values(ASSET_REFINE_PRESETS)) {
    if (item.id === lower || item.label === s || item.aliases.some((a) => a.toLowerCase() === lower)) {
      return item
    }
  }
  return {
    id: 'custom',
    assetKind,
    label: s,
    desc: s,
    aliases: [],
    prompt: s,
    summary: s,
    custom: true,
  }
}

function validateSourceImageUrl(raw) {
  if (typeof raw !== 'string' || !raw.trim()) {
    throw new AssetRefineParamError('缺少原图地址 sourceImageUrl')
  }
  const s = raw.trim()
  if (/^data:image\/svg/i.test(s)) {
    throw new AssetRefineParamError('不支持 SVG 占位图作为精修底图，请先生成或上传位图')
  }
  if (/^javascript:/i.test(s) || /^file:/i.test(s)) {
    throw new AssetRefineParamError('非法的原图地址协议')
  }
  if (s.startsWith('data:')) {
    if (!DATA_IMAGE_RE.test(s)) {
      throw new AssetRefineParamError('sourceImageUrl 的 dataURL 格式不支持，仅支持 png / jpg / webp')
    }
    return s
  }
  if (/^https?:\/\//i.test(s)) {
    try {
      new URL(s)
    } catch {
      throw new AssetRefineParamError('sourceImageUrl 不是合法的 HTTP(S) 地址')
    }
    return s
  }
  if (s.startsWith('/')) {
    const bare = s.split('?')[0]
    let decoded = bare
    try {
      decoded = decodeURIComponent(bare)
    } catch {
      throw new AssetRefineParamError('sourceImageUrl 包含非法的 URL 编码')
    }
    if (decoded.includes('..') || decoded.includes('\\') || decoded.includes('\0')) {
      throw new AssetRefineParamError('sourceImageUrl 包含非法路径字符')
    }
    return s
  }
  throw new AssetRefineParamError('sourceImageUrl 必须是站内路径、HTTP(S) 地址或图片 dataURL')
}

function validateMaskDataUrl(raw) {
  if (typeof raw !== 'string' || !raw.trim()) {
    throw new AssetRefineParamError('画笔局部重绘模式（inpaint）必须提供 maskDataUrl')
  }
  const s = raw.trim()
  const m = s.match(DATA_IMAGE_RE)
  if (!m) {
    throw new AssetRefineParamError('maskDataUrl 格式无效，需要 data:image/png;base64,...（或 jpg/webp）')
  }
  const b64 = m[2].replace(/\s+/g, '')
  if (!b64) {
    throw new AssetRefineParamError('maskDataUrl 内容为空')
  }
  const approxBytes = Math.floor((b64.length * 3) / 4)
  if (approxBytes > MAX_MASK_DATA_URL_BYTES) {
    throw new AssetRefineParamError('maskDataUrl 超过 30MB 上限')
  }
  return s
}

function normalizeUnitCoord(raw, fieldName) {
  const n = Number(raw)
  if (!Number.isFinite(n) || n < 0 || n > 1) {
    throw new AssetRefineParamError(`标注坐标 ${fieldName} 必须是 0~1 之间的有效数字`)
  }
  return Math.round(n * 10000) / 10000
}

function normalizeAnnotations(raw) {
  if (raw === undefined || raw === null) return []
  if (!Array.isArray(raw)) {
    throw new AssetRefineParamError('annotations 必须是数组')
  }
  if (raw.length > MAX_ANNOTATIONS) {
    throw new AssetRefineParamError(`单次最多支持 ${MAX_ANNOTATIONS} 处标注修改`)
  }
  const out = []
  for (let i = 0; i < raw.length; i++) {
    const item = raw[i]
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      throw new AssetRefineParamError(`第 ${i + 1} 条标注格式无效`)
    }
    const kind = item.kind === 'box' ? 'box' : item.kind === 'pin' ? 'pin' : ''
    if (!kind) {
      throw new AssetRefineParamError(`第 ${i + 1} 条标注类型无效（仅支持 pin / box）`)
    }
    const instruction = String(item.instruction ?? item.prompt ?? item.note ?? '').trim()
    if (!instruction) {
      throw new AssetRefineParamError(`第 ${i + 1} 处标注缺少修改指令`)
    }
    if (instruction.length > MAX_ANNOTATION_INSTRUCTION_CHARS) {
      throw new AssetRefineParamError(
        `第 ${i + 1} 处标注指令过长（最多 ${MAX_ANNOTATION_INSTRUCTION_CHARS} 字符）`,
      )
    }
    const x = normalizeUnitCoord(item.x, 'x')
    const y = normalizeUnitCoord(item.y, 'y')
    const id = String(item.id || `ann-${i + 1}`).trim().slice(0, 64)
    const index = i + 1
    const marker = CIRCLED_NUMBERS[i] || `(${index})`

    if (kind === 'box') {
      const w = normalizeUnitCoord(item.w, 'w')
      const h = normalizeUnitCoord(item.h, 'h')
      if (w <= 0 || h <= 0) {
        throw new AssetRefineParamError(`第 ${i + 1} 处框选标注的宽高必须大于 0`)
      }
      const clampedW = Math.min(w, Math.round((1 - x) * 10000) / 10000)
      const clampedH = Math.min(h, Math.round((1 - y) * 10000) / 10000)
      if (clampedW <= 0 || clampedH <= 0) {
        throw new AssetRefineParamError(`第 ${i + 1} 处框选标注超出画幅范围`)
      }
      out.push({ id, index, marker, kind: 'box', x, y, w: clampedW, h: clampedH, instruction })
    } else {
      out.push({ id, index, marker, kind: 'pin', x, y, instruction })
    }
  }
  return out
}

function normalizeStrength(raw, defaultValue = 70) {
  if (raw === undefined || raw === null || raw === '') return defaultValue
  const n = Number(raw)
  if (!Number.isFinite(n)) throw new AssetRefineParamError('strength 必须是有效数字')
  const scaled = n > 0 && n < 1 ? Math.round(n * 100) : Math.round(n)
  return Math.max(10, Math.min(100, scaled))
}

/**
 * 校验并归一化 POST /api/asset/refine 请求体。
 */
export function validateAssetRefineInput(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new AssetRefineParamError('请求体必须是 JSON 对象')
  }

  const rawProject = body.projectId !== undefined ? body.projectId : body.project
  if (rawProject !== undefined && rawProject !== null && typeof rawProject !== 'string') {
    throw new AssetRefineParamError('projectId 必须是字符串')
  }
  const projectId = String(rawProject || '').trim()
  if (projectId && (projectId.includes('..') || /[\\/\0]/.test(projectId))) {
    throw new AssetRefineParamError('projectId 包含非法路径字符')
  }

  if (body.assetId !== undefined && body.assetId !== null && typeof body.assetId !== 'string') {
    throw new AssetRefineParamError('assetId 必须是字符串')
  }
  const assetId = String(body.assetId || body.designId || '').trim().slice(0, 128)

  if (body.assetName !== undefined && body.assetName !== null && typeof body.assetName !== 'string') {
    throw new AssetRefineParamError('assetName 必须是字符串')
  }
  const assetName = String(body.assetName || '').trim().slice(0, 120)

  const rawKind = body.assetKind === undefined || body.assetKind === null || body.assetKind === ''
    ? 'scene'
    : body.assetKind
  if (rawKind !== 'scene' && rawKind !== 'prop' && rawKind !== 'costume') {
    throw new AssetRefineParamError(`不支持的素材类型 assetKind：${String(rawKind)}（仅支持 scene / prop / costume）`)
  }
  const assetKind = rawKind

  const sourceImageUrl = validateSourceImageUrl(body.sourceImageUrl)

  const rawModelKey = body.modelKey !== undefined ? body.modelKey : body.model
  if (rawModelKey !== undefined && rawModelKey !== null && typeof rawModelKey !== 'string') {
    throw new AssetRefineParamError('modelKey 必须是字符串')
  }
  const modelKeyTrimmed = String(rawModelKey || '').trim()
  const modelKey = /^(default|auto)$/i.test(modelKeyTrimmed) ? '' : modelKeyTrimmed

  const rawMode = body.mode === undefined || body.mode === null || body.mode === ''
    ? 'annotate'
    : body.mode
  if (rawMode !== 'annotate' && rawMode !== 'inpaint' && rawMode !== 'preset') {
    throw new AssetRefineParamError(
      `不支持的精修模式 mode：${String(rawMode)}（仅支持 annotate / inpaint / preset）`,
    )
  }
  const mode = rawMode

  if (body.preset !== undefined && body.preset !== null && typeof body.preset !== 'string') {
    throw new AssetRefineParamError('preset 必须是字符串')
  }
  const preset = lookupPreset(assetKind, body.preset)

  const annotations = normalizeAnnotations(body.annotations)
  const maskDataUrl = mode === 'inpaint' ? validateMaskDataUrl(body.maskDataUrl) : ''
  const strength = normalizeStrength(body.strength, 70)

  // v2.0 结构化微调参数（兼容 sceneTuning / propTuning / costumeTuning / adjustments）
  const rawAdj = body.adjustments && typeof body.adjustments === 'object' ? body.adjustments : null
  const sceneTuning =
    assetKind === 'scene'
      ? normalizeSceneTuning(body.sceneTuning || (rawAdj ? rawAdj : null))
      : null
  const propTuning =
    assetKind === 'prop'
      ? normalizePropTuning(body.propTuning || (rawAdj ? rawAdj : null))
      : null
  const costumeTuning =
    assetKind === 'costume'
      ? normalizeCostumeTuning(body.costumeTuning || (rawAdj ? rawAdj : null))
      : null
  const structureStrength = normalizeStructureStrength(
    body.structureStrength ?? rawAdj?.preserveStrength,
    strength,
  )
  const hasStructuredTuning = Boolean(sceneTuning || propTuning || costumeTuning)

  if (body.customPrompt !== undefined && body.customPrompt !== null && typeof body.customPrompt !== 'string') {
    throw new AssetRefineParamError('customPrompt 必须是字符串')
  }
  const customPrompt = String(body.customPrompt || '').trim()
  if (customPrompt.length > MAX_CUSTOM_PROMPT_CHARS) {
    throw new AssetRefineParamError(`customPrompt 过长（最多 ${MAX_CUSTOM_PROMPT_CHARS} 字符）`)
  }

  let ratio = ''
  if (body.ratio !== undefined && body.ratio !== null && String(body.ratio).trim() !== '') {
    const r = String(body.ratio).trim()
    if (!['16:9', '9:16', '4:3', '3:4', '1:1', '21:9'].includes(r)) {
      throw new AssetRefineParamError(`不支持的画幅 ratio：${r}`)
    }
    ratio = r
  }

  let featherRadius = null
  if (body.featherRadius !== undefined && body.featherRadius !== null && body.featherRadius !== '') {
    const fr = Number(body.featherRadius)
    if (!Number.isFinite(fr) || fr < 0 || fr > 64) {
      throw new AssetRefineParamError('featherRadius 必须是 0~64 之间的数字')
    }
    featherRadius = Math.round(fr)
  }

  const resParsed = parseImageResolutionInput(body.resolution)
  if (!resParsed.ok) {
    throw new AssetRefineParamError(resParsed.error)
  }
  const resolution = resParsed.resolution
  const quality = normalizeImageQuality(body.quality)

  // 模式级必填检查，防止空白提交白扣费
  if (mode === 'annotate' && annotations.length === 0 && !preset && !customPrompt && !hasStructuredTuning) {
    throw new AssetRefineParamError('请至少在图上添加一处图钉或框选标注，或选择全局微调参数 / 填写修改指令')
  }
  if (mode === 'inpaint' && !customPrompt && !preset && !hasStructuredTuning) {
    throw new AssetRefineParamError('画笔局部重绘模式需要输入修改指令或选择全局微调参数 / 预设')
  }
  if (mode === 'preset' && !preset && !customPrompt && !hasStructuredTuning) {
    throw new AssetRefineParamError('请选择一项全局微调参数或氛围/材质预设，或填写补充修改指令')
  }

  return {
    projectId,
    assetId,
    assetName,
    assetKind,
    sourceImageUrl,
    modelKey,
    mode,
    annotations,
    preset,
    strength,
    structureStrength,
    sceneTuning,
    propTuning,
    costumeTuning,
    customPrompt,
    maskDataUrl,
    ratio,
    resolution,
    quality,
    featherRadius,
  }
}

/**
 * 将归一化坐标（pin / box）翻译为精确且对图像编辑模型友好的中文空间位置描述。
 */
export function formatAnnotationLocation(ann) {
  if (!ann) return ''
  const hWord = (cx) => (cx < 0.33 ? '左侧' : cx > 0.67 ? '右侧' : '中部')
  const vWord = (cy) => (cy < 0.33 ? '上方' : cy > 0.67 ? '下方' : '中部')
  const regionName = (cx, cy) => {
    const h = hWord(cx)
    const v = vWord(cy)
    if (h === '中部' && v === '中部') return '画面中央区域'
    if (h === '中部') return `画面中${v}区域`
    if (v === '中部') return `画面${h}中部区域`
    return `画面${h}${v}区域`
  }

  if (ann.kind === 'box') {
    const x1 = Math.round(ann.x * 100)
    const y1 = Math.round(ann.y * 100)
    const x2 = Math.min(100, Math.round((ann.x + ann.w) * 100))
    const y2 = Math.min(100, Math.round((ann.y + ann.h) * 100))
    const cx = ann.x + ann.w / 2
    const cy = ann.y + ann.h / 2
    return `${regionName(cx, cy)}的框选范围（横向约 ${x1}%~${x2}%、纵向约 ${y1}%~${y2}%）`
  }

  const px = Math.round(ann.x * 100)
  const py = Math.round(ann.y * 100)
  return `${regionName(ann.x, ann.y)}的图钉定位点附近（约横向 ${px}%、纵向 ${py}% 处）`
}

function describeStrength(strength) {
  if (strength <= 35) {
    return '精修幅度偏克制（轻度微调）：最大限度忠于原图色彩、材质与构图，仅做细腻自然的修正'
  }
  if (strength <= 75) {
    return '精修幅度适中（均衡精修）：明确落实各项修改要求，同时保持原图主体结构、透视与视觉风格连贯'
  }
  return '精修幅度较强（深度重塑）：充分表现目标材质与光影变化，但仍保持原图主体轮廓、构图与机位透视一致'
}

/**
 * 拼装高质量场景/道具标注精修提示词，并生成中文修改摘要 summaryNotes。
 */
export function buildAssetRefinePrompt(rawInput, opts = {}) {
  const input =
    rawInput &&
    typeof rawInput === 'object' &&
    (rawInput.assetKind === 'scene' || rawInput.assetKind === 'prop') &&
    Array.isArray(rawInput.annotations) &&
    (rawInput.preset === null || typeof rawInput.preset === 'object')
      ? rawInput
      : validateAssetRefineInput(rawInput)

  const kindCn = input.assetKind === 'prop' ? '道具设定图' : '场景空镜设定图'
  const maskRegionHint = String(opts.maskRegionHint || '').trim()
  const segments = []
  const notes = []

  // 1. 总任务声明与底图一致性锁定
  const subjectPrefix = input.assetName ? `「${input.assetName}」` : ''
  segments.push(
    `基于参考${kindCn}${subjectPrefix}进行精准美术精修编辑，严格保持参考图主体结构、构图机位、空间透视与比例关系稳定不变`,
  )
  if (input.assetKind === 'scene') {
    segments.push('保持纯场景空镜规范，除非标注明确要求，否则不要擅自添加人物或改变建筑主体布局')
  } else {
    segments.push('保持单道具设定规范，不出现无关手部或杂乱人物元素，完整保留道具主体辨识度与核心结构')
  }

  // 2. 模式专属核心指令
  if (input.mode === 'annotate' && input.annotations.length > 0) {
    const lines = input.annotations.map((ann) => {
      const loc = formatAnnotationLocation(ann)
      return `${ann.marker} 位于${loc}：${ann.instruction}`
    })
    segments.push(
      `多处定点标注批量修改（共 ${input.annotations.length} 处，请一次性全部精准落实，且严格保持所有未标注区域与原图一致）：${lines.join('；')}`,
    )
    const compactNotes = input.annotations.map((ann) => {
      const text = ann.instruction.replace(/\s+/g, ' ').trim()
      const clipped = text.length > 24 ? `${text.slice(0, 24)}…` : text
      return `${ann.marker}${clipped}`
    })
    notes.push(`标注修改 ${input.annotations.length} 处（${compactNotes.join('；')}）`)
  } else if (input.mode === 'inpaint') {
    const region = maskRegionHint ? `（重点聚焦于${maskRegionHint}）` : ''
    segments.push(
      `画笔局部重绘模式${region}：严格保持原图构图、像素位置、视角透视与分辨率比例完全对齐，仅对涂抹区域进行精准重绘，确保新生成内容与周围原图的色彩、光照方向、阴影与材质纹理无缝自然过渡，未涂抹区域维持原貌不变`,
    )
    notes.push(maskRegionHint ? `局部重绘（${maskRegionHint}）` : '画笔局部重绘')
  }

  // 3. 氛围 / 材质预设
  if (input.preset) {
    segments.push(`氛围与材质预设（${input.preset.label}）：${input.preset.prompt}`)
    notes.push(input.preset.summary || input.preset.label)
  }

  // 3.5 v2.0 结构化全局微调编译（sceneTuning / propTuning）
  if (input.assetKind === 'scene' && input.sceneTuning) {
    const st = input.sceneTuning
    if (st.view && SCENE_VIEW_PROMPTS[st.view]?.prompt) {
      segments.push(SCENE_VIEW_PROMPTS[st.view].prompt)
      notes.push(SCENE_VIEW_PROMPTS[st.view].label)
    }
    if (Array.isArray(st.timeWeather) && st.timeWeather.length > 0) {
      for (const tw of st.timeWeather) {
        if (SCENE_TIME_WEATHER_PROMPTS[tw]?.prompt) {
          segments.push(SCENE_TIME_WEATHER_PROMPTS[tw].prompt)
          notes.push(SCENE_TIME_WEATHER_PROMPTS[tw].label)
        }
      }
    }
    if (typeof st.colorTempK === 'number') {
      const ct = describeColorTempK(st.colorTempK)
      if (ct) {
        segments.push(ct.prompt)
        notes.push(ct.label)
      }
    }
    if (st.lightQuality && SCENE_LIGHT_QUALITY_PROMPTS[st.lightQuality]?.prompt) {
      segments.push(SCENE_LIGHT_QUALITY_PROMPTS[st.lightQuality].prompt)
      notes.push(SCENE_LIGHT_QUALITY_PROMPTS[st.lightQuality].label)
    }
    if (st.surfaceMaterial && SCENE_MATERIAL_PROMPTS[st.surfaceMaterial]?.prompt) {
      segments.push(SCENE_MATERIAL_PROMPTS[st.surfaceMaterial].prompt)
      notes.push(SCENE_MATERIAL_PROMPTS[st.surfaceMaterial].label)
    }
    if (st.artStyle && SCENE_STYLE_PROMPTS[st.artStyle]?.prompt) {
      segments.push(SCENE_STYLE_PROMPTS[st.artStyle].prompt)
      notes.push(SCENE_STYLE_PROMPTS[st.artStyle].label)
    }
    if (st.dofLens && SCENE_DOF_PROMPTS[st.dofLens]?.prompt) {
      segments.push(SCENE_DOF_PROMPTS[st.dofLens].prompt)
      notes.push(SCENE_DOF_PROMPTS[st.dofLens].label)
    }
  } else if (input.assetKind === 'prop' && input.propTuning) {
    const pt = input.propTuning
    if (Array.isArray(pt.materials) && pt.materials.length > 0) {
      const matPrompts = pt.materials
        .map((m) => PROP_MATERIAL_PROMPTS[m]?.prompt)
        .filter(Boolean)
      const matLabels = pt.materials
        .map((m) => PROP_MATERIAL_PROMPTS[m]?.label)
        .filter(Boolean)
      if (matPrompts.length) {
        segments.push(`核心材质升级：${matPrompts.join('；')}`)
        notes.push(matLabels.join('+'))
      }
    }
    if (pt.wearLevel && PROP_WEAR_PROMPTS[pt.wearLevel]?.prompt) {
      segments.push(PROP_WEAR_PROMPTS[pt.wearLevel].prompt)
      notes.push(PROP_WEAR_PROMPTS[pt.wearLevel].label)
    }
    if (pt.lightingBg && PROP_LIGHTING_BG_PROMPTS[pt.lightingBg]?.prompt) {
      segments.push(PROP_LIGHTING_BG_PROMPTS[pt.lightingBg].prompt)
      notes.push(PROP_LIGHTING_BG_PROMPTS[pt.lightingBg].label)
    }
    if (pt.craftDetail && PROP_CRAFT_PROMPTS[pt.craftDetail]?.prompt) {
      segments.push(PROP_CRAFT_PROMPTS[pt.craftDetail].prompt)
      notes.push(PROP_CRAFT_PROMPTS[pt.craftDetail].label)
    }
    if (pt.viewStyle && PROP_VIEW_STYLE_PROMPTS[pt.viewStyle]?.prompt) {
      segments.push(PROP_VIEW_STYLE_PROMPTS[pt.viewStyle].prompt)
      notes.push(PROP_VIEW_STYLE_PROMPTS[pt.viewStyle].label)
    }
  } else if (input.assetKind === 'costume' && input.costumeTuning) {
    const ct = input.costumeTuning
    if (ct.silhouette && COSTUME_SILHOUETTE_PROMPTS[ct.silhouette]?.prompt) {
      segments.push(COSTUME_SILHOUETTE_PROMPTS[ct.silhouette].prompt)
      notes.push(COSTUME_SILHOUETTE_PROMPTS[ct.silhouette].label)
    }
    if (ct.primaryColor || ct.secondaryColor || ct.colorNote) {
      const colorParts = []
      if (ct.primaryColor) colorParts.push(`主色调调整为「${ct.primaryColor}」`)
      if (ct.secondaryColor) colorParts.push(`辅色/滚边调整为「${ct.secondaryColor}」`)
      if (ct.colorNote) colorParts.push(ct.colorNote)
      segments.push(`服装配色重塑：${colorParts.join('，')}，色彩过渡自然高级，保留面料真实质感与明暗层次`)
      notes.push(ct.colorNote || [ct.primaryColor, ct.secondaryColor].filter(Boolean).join('配'))
    }
    if (ct.fabric && COSTUME_FABRIC_PROMPTS[ct.fabric]?.prompt) {
      segments.push(COSTUME_FABRIC_PROMPTS[ct.fabric].prompt)
      notes.push(COSTUME_FABRIC_PROMPTS[ct.fabric].label)
    }
    if (ct.collar && COSTUME_COLLAR_PROMPTS[ct.collar]?.prompt) {
      segments.push(COSTUME_COLLAR_PROMPTS[ct.collar].prompt)
      notes.push(COSTUME_COLLAR_PROMPTS[ct.collar].label)
    }
    if (ct.sleeve && COSTUME_SLEEVE_PROMPTS[ct.sleeve]?.prompt) {
      segments.push(COSTUME_SLEEVE_PROMPTS[ct.sleeve].prompt)
      notes.push(COSTUME_SLEEVE_PROMPTS[ct.sleeve].label)
    }
    if (ct.hem && COSTUME_HEM_PROMPTS[ct.hem]?.prompt) {
      segments.push(COSTUME_HEM_PROMPTS[ct.hem].prompt)
      notes.push(COSTUME_HEM_PROMPTS[ct.hem].label)
    }
  }

  // 4. 结构保持强度 / 精修幅度
  if (input.structureStrength && STRUCTURE_STRENGTH_PROMPTS[input.structureStrength]) {
    segments.push(STRUCTURE_STRENGTH_PROMPTS[input.structureStrength].prompt)
    notes.push(STRUCTURE_STRENGTH_PROMPTS[input.structureStrength].summary)
  } else {
    segments.push(describeStrength(input.strength))
  }

  // 5. 补充指令
  if (input.customPrompt) {
    segments.push(`补充精修指令：${input.customPrompt}`)
    const compact = input.customPrompt.replace(/\s+/g, ' ').trim()
    if (compact) {
      notes.push(compact.length > 36 ? `${compact.slice(0, 36)}…` : compact)
    }
  }

  // 6. 防呆负向约束
  segments.push(
    '严格避免：在画面中绘制任何数字编号、圆圈图钉、虚线框选框、箭头或文字水印；避免构图偏移缩放、透视畸变、廉价塑料反光或破坏未修改区域的原有细节',
  )

  const appliedPrompt = segments.join('。') + '。'
  const dedupNotes = [...new Set(notes.filter(Boolean))]
  const summaryNotes = dedupNotes.length ? dedupNotes.join('，') : `${kindCn}精修完成`

  return {
    appliedPrompt,
    summaryNotes,
    normalized: input,
  }
}

export function sanitizeAssetPrefix(assetId, assetKind = 'scene') {
  const kindPart = assetKind === 'prop' ? 'prop' : 'scene'
  const clean = String(assetId || '')
    .replace(/[^a-z0-9-]/gi, '')
    .slice(0, 24)
  return clean ? `asset-refine-${kindPart}-${clean}` : `asset-refine-${kindPart}`
}

function defaultReadJson(req, limitBytes = 40 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let total = 0
    req.on('data', (chunk) => {
      total += chunk.length
      if (total > limitBytes) {
        reject(new AssetRefineParamError('请求体过大', { status: 413 }))
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => {
      try {
        const text = Buffer.concat(chunks).toString('utf8').trim()
        resolve(text ? JSON.parse(text) : {})
      } catch {
        reject(new AssetRefineParamError('请求体不是合法 JSON'))
      }
    })
    req.on('error', (err) => reject(err))
  })
}

function defaultSafeProjectName(raw) {
  const s = String(raw || '').trim()
  if (!s || s.includes('..') || /[\\/\0]/.test(s)) {
    throw new AssetRefineParamError('projectId 包含非法路径字符')
  }
  return s
}

function linkedTimeout(parentSignal, ms) {
  const ctrl = new AbortController()
  let didTimeout = false
  const onParentAbort = () => ctrl.abort()
  if (parentSignal) {
    if (parentSignal.aborted) ctrl.abort()
    else parentSignal.addEventListener('abort', onParentAbort, { once: true })
  }
  const timer = setTimeout(() => {
    didTimeout = true
    ctrl.abort()
  }, ms)
  return {
    signal: ctrl.signal,
    timedOut: () => didTimeout,
    dispose: () => {
      clearTimeout(timer)
      if (parentSignal) parentSignal.removeEventListener('abort', onParentAbort)
    },
  }
}

/**
 * 读取素材精修底图（支持站内项目媒体 / generated / creative / dataURL / http(s)）。
 */
export async function loadAssetRefineSourceImage(sourceImageUrl, deps = {}, signal) {
  const root = deps.root || process.cwd()
  const localFileForRef = deps.localFileForRef || localFileForRefDefault
  const resolveCreativeFile = deps.resolveCreativeFile
  const fetchImpl = deps.fetchImpl || fetch
  const s = String(sourceImageUrl || '').trim()

  if (s.startsWith('data:')) {
    const parsed = parseImageDataUrl(s)
    if (parsed.bytes.length > MAX_REF_BYTES) {
      throw new AssetRefineParamError('原图超过 30MB 上限')
    }
    return { ...parsed, dataUrl: s }
  }

  if (/^https?:\/\//i.test(s)) {
    const lt = linkedTimeout(signal, DEFAULT_DOWNLOAD_TIMEOUT_MS)
    try {
      const r = await fetchImpl(s, { signal: lt.signal })
      if (!r.ok) {
        throw new AssetRefineParamError(`无法读取原图（HTTP ${r.status}）`)
      }
      const bytes = Buffer.from(await r.arrayBuffer())
      if (!bytes.length) throw new AssetRefineParamError('原图内容为空')
      if (bytes.length > MAX_REF_BYTES) throw new AssetRefineParamError('原图超过 30MB 上限')
      const ct = String(r.headers.get('content-type') || '').toLowerCase()
      const probed = probeImageSize(bytes)
      const ext =
        probed?.format === 'jpeg' || /jpe?g/.test(ct)
          ? 'jpg'
          : probed?.format === 'webp' || /webp/.test(ct)
            ? 'webp'
            : 'png'
      const mime = ext === 'jpg' ? 'image/jpeg' : `image/${ext}`
      return { bytes, mime, ext, dataUrl: `data:${mime};base64,${bytes.toString('base64')}` }
    } catch (e) {
      if (e instanceof AssetRefineParamError) throw e
      throw new AssetRefineParamError(`下载原图失败：${e?.message || String(e)}`)
    } finally {
      lt.dispose()
    }
  }

  let localFile = localFileForRef(s, root)
  if (!localFile && s.startsWith('/creative/') && typeof resolveCreativeFile === 'function') {
    try {
      const candidate = resolveCreativeFile(root, decodeURIComponent(s.split('?')[0]))
      if (fs.existsSync(candidate)) localFile = candidate
    } catch {
      /* ignore */
    }
  }
  if (!localFile || !fs.existsSync(localFile)) {
    throw new AssetRefineParamError(`原图不存在：${s}`)
  }
  const st = fs.statSync(localFile)
  if (st.size <= 0) throw new AssetRefineParamError('原图文件为空')
  if (st.size > MAX_REF_BYTES) throw new AssetRefineParamError('原图超过 30MB 上限')
  const bytes = fs.readFileSync(localFile)
  const probed = probeImageSize(bytes)
  const fileExt = path.extname(localFile).slice(1).toLowerCase()
  const ext =
    probed?.format === 'jpeg' || fileExt === 'jpg' || fileExt === 'jpeg'
      ? 'jpg'
      : probed?.format === 'webp' || fileExt === 'webp'
        ? 'webp'
        : 'png'
  const mime = ext === 'jpg' ? 'image/jpeg' : `image/${ext}`
  return { bytes, mime, ext, dataUrl: `data:${mime};base64,${bytes.toString('base64')}` }
}

function sendJson(res, status, payload) {
  if (res.writableEnded || res.destroyed) return
  res.statusCode = status
  res.setHeader('Content-Type', 'application/json; charset=utf-8')
  res.end(JSON.stringify(payload))
}

async function runDefaultUpstreamEdit({
  deps,
  imgEntry,
  imgProvider,
  imgKey,
  sourceImg,
  sourceImageUrl,
  appliedPrompt,
  ratio,
  imgSpec,
  signal,
}) {
  const kind = imgProvider?.kind || 'ark'
  const model = imgEntry?.model || deps.defaultImageModel || ''
  const fetchImpl = deps.fetchImpl || fetch

  if (kind === 'apimart') {
    const needsDefaultApimart =
      !deps.resolveApimartBaseUrl ||
      !deps.probeApimartReachable ||
      !deps.resolveApimartHttpsProxy ||
      !deps.uploadApimartImage ||
      !deps.buildApimartImagePayload ||
      !deps.submitApimartImage ||
      !deps.pollApimartTask ||
      !deps.imageUrlsFromTask ||
      !deps.downloadApimartResult
    const apimartMod = needsDefaultApimart ? await loadApimartModule() : null
    const resolveApimartBaseUrl = deps.resolveApimartBaseUrl || apimartMod.resolveBaseUrl
    const probeApimartReachable = deps.probeApimartReachable || apimartMod.probeApimartReachable
    const resolveApimartHttpsProxy = deps.resolveApimartHttpsProxy || apimartMod.resolveApimartHttpsProxy
    const uploadApimartImage = deps.uploadApimartImage || apimartMod.uploadImage
    const buildApimartImagePayload = deps.buildApimartImagePayload || apimartMod.buildImagePayload
    const submitApimartImage = deps.submitApimartImage || apimartMod.submitImage
    const pollApimartTask = deps.pollApimartTask || apimartMod.pollTask
    const imageUrlsFromTask = deps.imageUrlsFromTask || apimartMod.imageUrlsFromTask
    const downloadApimartResult = deps.downloadApimartResult || apimartMod.downloadResult

    const base = resolveApimartBaseUrl(imgProvider?.baseUrl)
    const apimartFetchOpt = deps.fetchImpl ? { fetchImpl: deps.fetchImpl } : {}
    let refUrl = ''
    if (/^https?:\/\//i.test(sourceImageUrl)) {
      refUrl = sourceImageUrl
    } else {
      if (
        /apimart\.ai/i.test(base) &&
        !(await probeApimartReachable({ baseUrl: base, apiKey: imgKey, ...apimartFetchOpt }))
      ) {
        const px = resolveApimartHttpsProxy()
        const err = new Error(
          px
            ? `无法经代理 ${px} 连接 APIMart，请检查代理规则是否放行 api.apib.ai`
            : '无法连接 APIMart：请开启系统 HTTP/HTTPS 代理，或设置环境变量 HTTPS_PROXY',
        )
        err.kind = 'network'
        err.status = 400
        throw err
      }
      const up = await uploadApimartImage({
        baseUrl: base,
        apiKey: imgKey,
        buffer: sourceImg.bytes,
        mime: sourceImg.mime,
        filename: `asset-source.${sourceImg.ext}`,
        signal,
        ...apimartFetchOpt,
      })
      refUrl = up.url
    }

    const payload = buildApimartImagePayload({
      model,
      prompt: appliedPrompt,
      ratio,
      resolution: imgSpec?.apimartResolution,
      quality: imgSpec?.apimartQuality,
      refUrls: [refUrl],
      n: 1,
    })
    const submitted = await submitApimartImage({
      baseUrl: base,
      apiKey: imgKey,
      payload,
      signal,
      ...apimartFetchOpt,
    })
    if (submitted?.taskId && typeof deps.onTaskSubmitted === 'function') {
      try {
        deps.onTaskSubmitted(submitted.taskId)
      } catch {
        /* ignore persistence hook error */
      }
    }
    const taskData = submitted.url
      ? { result: { images: [{ url: [submitted.url] }] } }
      : await pollApimartTask({
          baseUrl: base,
          apiKey: imgKey,
          taskId: submitted.taskId || '',
          signal,
          ...apimartFetchOpt,
        })
    const urls = imageUrlsFromTask(taskData)
    if (!urls.length) {
      const err = new Error('图像精修任务未返回图片')
      err.kind = 'api'
      err.status = 502
      throw err
    }
    const dl = await downloadApimartResult({ url: urls[0], signal, ...apimartFetchOpt })
    const ext = /jpeg|jpg/i.test(dl.contentType || '')
      ? 'jpg'
      : /webp/i.test(dl.contentType || '')
        ? 'webp'
        : 'png'
    return { bytes: dl.bytes, ext, taskData, upstreamTaskId: submitted?.taskId || '' }
  }

  // Ark / OpenAI-compatible images/generations
  const base = String(imgProvider?.baseUrl || 'https://ark.cn-beijing.volces.com/api/v3').replace(
    /\/+$/,
    '',
  )
  const imgEndpoint = `${base}/images/generations`
  const size = imgSpec?.pixelSize || pixelSizeForRatioAndResolution(ratio, imgSpec?.effectiveResolution || '1K')
  const payload = {
    model,
    prompt: appliedPrompt,
    size,
    ...(imgSpec?.apimartQuality ? { quality: imgSpec.apimartQuality } : {}),
    response_format: 'url',
    watermark: false,
    image: sourceImg.dataUrl,
  }
  const lt = linkedTimeout(signal, deps.upstreamTimeoutMs || DEFAULT_UPSTREAM_TIMEOUT_MS)
  let rawResp
  try {
    const r = await fetchImpl(imgEndpoint, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${imgKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(payload),
      signal: lt.signal,
    })
    const text = await r.text()
    if (!r.ok) {
      let msg = text.slice(0, 300)
      try {
        const j = JSON.parse(text)
        msg = `${j?.error?.code ?? ''} — ${j?.error?.message ?? msg}`
      } catch {
        /* keep raw */
      }
      const errKind = /overdue|arrear|balance|insufficient|欠费/.test(text.toLowerCase())
        ? 'billing'
        : r.status === 401
          ? 'auth'
          : 'api'
      const err = new Error(msg)
      err.kind = errKind
      err.status = r.status
      throw err
    }
    rawResp = JSON.parse(text)
  } catch (e) {
    if (e?.name === 'AbortError') {
      const err = new Error(lt.timedOut() ? '素材精修生成超时' : '请求已取消')
      err.kind = lt.timedOut() ? 'timeout' : 'aborted'
      err.status = lt.timedOut() ? 504 : 499
      throw err
    }
    throw e
  } finally {
    lt.dispose()
  }

  const firstItem = (Array.isArray(rawResp?.data) ? rawResp.data : []).find(
    (it) => it?.url || it?.b64_json,
  )
  if (!firstItem) {
    const err = new Error('上游图像接口未返回图片')
    err.kind = 'api'
    err.status = 502
    throw err
  }
  if (firstItem.url) {
    const dlt = linkedTimeout(signal, DEFAULT_DOWNLOAD_TIMEOUT_MS)
    try {
      const ir = await fetchImpl(firstItem.url, { signal: dlt.signal })
      if (!ir.ok) throw new Error(`下载精修图片失败 HTTP ${ir.status}`)
      const ct = ir.headers.get('content-type') || ''
      const ext = /jpeg|jpg/i.test(ct) ? 'jpg' : /webp/i.test(ct) ? 'webp' : 'png'
      return { bytes: Buffer.from(await ir.arrayBuffer()), ext, taskData: rawResp }
    } finally {
      dlt.dispose()
    }
  }
  return {
    bytes: Buffer.from(firstItem.b64_json, 'base64'),
    ext: 'png',
    taskData: rawResp,
  }
}

/**
 * 标准路由注册函数：供 server/app.ts 或任意 Express / Connect / Node HTTP 服务合流挂载。
 *
 * - 若 app 暴露 `post`/`get`（Express 风格）或 `use`（Connect 风格），自动挂载路由；
 * - 同时返回标准异步处理器 `(req, res, urlOverride?) => Promise<boolean>`，
 *   便于 server/app.ts 的中间件主干一行接入：`if (await handleAssetRefine(req, res, url)) return`。
 */
export function registerAssetRefineRoutes(app, deps = {}) {
  const root = deps.root || process.cwd()
  const outDir = deps.outDir || path.join(root, 'public', 'generated')
  const readJson = deps.readJson || defaultReadJson
  const safeProjectName = deps.safeProjectName || defaultSafeProjectName
  const parseProjectMediaUrl = deps.parseProjectMediaUrl || parseProjectMediaUrlDefault
  const saveProjectImage = deps.saveProjectImage || saveProjectImageDefault

  async function handlePresets(req, res) {
    if (req.method !== 'GET') {
      sendJson(res, 405, { ok: false, message: '只支持 GET' })
      return
    }
    const queryStr = String(req.url || '').split('?')[1] || ''
    const params = new URLSearchParams(queryStr)
    const kind = params.get('kind') || params.get('assetKind') || ''
    if (kind && kind !== 'scene' && kind !== 'prop' && kind !== 'costume') {
      sendJson(res, 400, { ok: false, kind: 'bad-request', message: `不支持的素材类型：${kind}` })
      return
    }
    sendJson(res, 200, {
      ok: true,
      scene: Object.values(ASSET_REFINE_SCENE_PRESETS),
      prop: Object.values(ASSET_REFINE_PROP_PRESETS),
      costume: Object.values(ASSET_REFINE_COSTUME_PRESETS),
      presets: getAssetRefinePresets(kind || undefined),
    })
  }

  async function handleAssetRefinePost(req, res) {
    if (req.method !== 'POST') {
      sendJson(res, 405, { ok: false, message: '只支持 POST' })
      return
    }

    const routeAbort = new AbortController()
    const onClientClose = () => {
      if (!res.writableEnded) routeAbort.abort()
    }
    res.on?.('close', onClientClose)
    req.on?.('aborted', onClientClose)
    res.socket?.on?.('close', onClientClose)

    let billCtx = null
    try {
      let body
      if (req.body && typeof req.body === 'object') {
        body = req.body
      } else {
        try {
          body = await readJson(req)
        } catch (e) {
          sendJson(res, e?.status || 400, {
            ok: false,
            kind: 'bad-request',
            message: e?.message || '请求体不是合法 JSON',
          })
          return
        }
      }

      const validated = validateAssetRefineInput(body)

      let mediaProject = ''
      if (validated.projectId) {
        try {
          mediaProject = safeProjectName(validated.projectId)
        } catch (e) {
          sendJson(res, 400, { ok: false, kind: 'bad-request', message: e?.message || '项目名非法' })
          return
        }
      } else {
        const parsedPm = parseProjectMediaUrl(validated.sourceImageUrl)
        if (parsedPm) mediaProject = parsedPm.name
      }

      // 模型挑选（若外部注入了 generateEditedImage 且未注入 pickModel，则走轻量直通）
      let imgEntry = null
      let imgProvider = null
      let imgKey = ''
      if (typeof deps.pickModel === 'function') {
        const picked = deps.pickModel(validated.modelKey)
        if (picked?.error || !picked?.entry) {
          sendJson(res, picked?.error?.status || 400, {
            ok: false,
            kind: picked?.error?.kind || 'no-image-model',
            message: picked?.error?.message || '没有可用的图像编辑模型',
          })
          return
        }
        imgEntry = picked.entry
        imgProvider = picked.provider
      } else if (typeof deps.generateEditedImage !== 'function') {
        sendJson(res, 500, {
          ok: false,
          kind: 'misconfigured',
          message: '素材标注精修路由尚未注入模型挑选器或图像编辑通道（pickModel / generateEditedImage）',
        })
        return
      }

      // 只读鉴权前置检查（先于读图与扣费，与 face-refine 保持一致）
      if (typeof deps.billingDecision === 'function') {
        const authPrecheck = deps.billingDecision(imgProvider, req)
        if (authPrecheck?.error) {
          sendJson(res, authPrecheck.error.status || 401, { ok: false, ...authPrecheck.error })
          return
        }
      }

      if (typeof deps.providerKey === 'function') {
        imgKey = deps.providerKey(imgProvider)
        if (!imgKey && typeof deps.generateEditedImage !== 'function') {
          const msg =
            typeof deps.missingKeyMessage === 'function'
              ? deps.missingKeyMessage(imgProvider)
              : '渠道缺少 API Key，请在设置页配置'
          sendJson(res, 400, { ok: false, kind: 'no-key', message: msg })
          return
        }
      }

      // 加载底图并推断标准画幅
      const sourceImg = await loadAssetRefineSourceImage(
        validated.sourceImageUrl,
        { ...deps, root },
        routeAbort.signal,
      )
      const sourceSize = probeImageSize(sourceImg.bytes)
      const defaultRatio = validated.assetKind === 'prop' ? '1:1' : '16:9'
      const ratio =
        validated.ratio ||
        (sourceSize ? inferNearestRatio(sourceSize.width, sourceSize.height) : defaultRatio)

      // 画笔局部重绘模式先做蒙版非空预检，避免白扣费
      let maskRegionHint = ''
      if (validated.mode === 'inpaint') {
        const maskMeta = await inspectMaskDataUrl(validated.maskDataUrl)
        maskRegionHint = formatMaskRegionHint(maskMeta.bbox, maskMeta.width, maskMeta.height)
      }

      const { appliedPrompt, summaryNotes } = buildAssetRefinePrompt(validated, {
        maskRegionHint,
      })

      // 单一事实源：先解析实际规格，确保上游请求参数与计费 specKey 100% 对齐
      const kind = imgProvider?.kind || 'ark'
      const model = imgEntry?.model || deps.defaultImageModel || ''
      const imgSpec = resolveImageRequestSpec({
        providerKind: kind,
        model,
        ratio,
        resolution: validated.resolution,
        quality: validated.quality,
      })

      // 正式预扣平台积分
      if (typeof deps.guardImage === 'function') {
        billCtx = deps.guardImage({
          provider: imgProvider,
          providerKind: imgProvider?.kind || '*',
          req,
          model,
          n: 1,
          specKey: imgSpec.billingSpecKey,
          projectId: mediaProject,
        })
        if (billCtx?.error) {
          const errObj = billCtx.error
          billCtx = null
          sendJson(res, errObj.status || 402, { ok: false, ...errObj })
          return
        }
      }

      const t0 = Date.now()
      let generatedBytes
      let submittedTaskId = ''
      let generatedExt = 'png'
      let taskDataForBilling = null

      if (typeof deps.generateEditedImage === 'function') {
        const out = await deps.generateEditedImage({
          prompt: appliedPrompt,
          ratio,
          resolution: imgSpec.effectiveResolution || '',
          quality: imgSpec.apimartQuality || '',
          pixelSize: imgSpec.pixelSize,
          specKey: imgSpec.billingSpecKey,
          sourceImg,
          sourceImageUrl: validated.sourceImageUrl,
          modelKey: validated.modelKey,
          entry: imgEntry,
          provider: imgProvider,
          apiKey: imgKey,
          signal: routeAbort.signal,
        })
        generatedBytes = Buffer.isBuffer(out.bytes) ? out.bytes : Buffer.from(out.bytes)
        generatedExt = out.ext || 'png'
        taskDataForBilling = out.taskData ?? null
      } else {
        const out = await runDefaultUpstreamEdit({
          deps: {
            ...deps,
            onTaskSubmitted: (tid) => {
              submittedTaskId = String(tid || '').trim()
              if (submittedTaskId && billCtx && !billCtx.skipBilling) {
                recordPendingAsyncTask(billCtx, {
                  upstreamTaskId: submittedTaskId,
                  kind: 'refine',
                  pollEndpoint: '/v1/tasks/',
                  model: imgEntry?.model || validated.modelKey || '',
                  res: imgSpec.billingSpecKey,
                  projectId: mediaProject,
                  targetMeta: {
                    assetKind: validated.assetKind,
                    assetId: validated.assetId || '',
                    mode: validated.mode,
                    prefix: sanitizeAssetPrefix(validated.assetId, validated.assetKind),
                  },
                })
              }
            },
          },
          imgEntry,
          imgProvider,
          imgKey,
          sourceImg,
          sourceImageUrl: validated.sourceImageUrl,
          appliedPrompt,
          ratio,
          imgSpec,
          signal: routeAbort.signal,
        })
        generatedBytes = out.bytes
        generatedExt = out.ext || 'png'
        taskDataForBilling = out.taskData ?? null
        if (out.upstreamTaskId) submittedTaskId = out.upstreamTaskId
      }

      if (routeAbort.signal.aborted) {
        if (!submittedTaskId && billCtx && typeof deps.releaseHold === 'function') {
          deps.releaseHold(billCtx, 'client_aborted')
          billCtx = null
        }
        sendJson(res, 499, {
          ok: false,
          kind: 'aborted',
          message: submittedTaskId ? '请求已取消，上游任务仍在执行，可通过恢复接口取回产物' : '请求已取消',
          ...(submittedTaskId ? { upstreamTaskId: submittedTaskId, taskId: submittedTaskId } : {}),
        })
        return
      }

      // 画笔局部重绘：复用 server/face-refine-blend.mjs 执行本地向内羽化像素融合，保证未涂抹区 100% 保留原像素
      let finalBytes = generatedBytes
      let finalExt = generatedExt
      let blendMeta = null
      if (validated.mode === 'inpaint') {
        const blended = await blendFaceRefineInpaint({
          sourceBytes: sourceImg.bytes,
          generatedBytes,
          maskDataUrl: validated.maskDataUrl,
          featherRadius: validated.featherRadius,
        })
        finalBytes = blended.pngBytes
        finalExt = 'png'
        blendMeta = {
          width: blended.width,
          height: blended.height,
          effectiveRadius: blended.effectiveRadius,
          paintedPixels: blended.paintedPixels,
        }
      }

      // 结算平台积分
      if (billCtx && !billCtx.skipBilling && typeof deps.finalizeImage === 'function') {
        try {
          deps.finalizeImage(billCtx, {
            produced: 1,
            taskDatas: taskDataForBilling ? [taskDataForBilling] : [],
          })
          billCtx = null
        } catch (billErr) {
          billCtx = null
          sendJson(res, 402, {
            ok: false,
            kind: 'billing',
            message: billErr?.message || String(billErr),
          })
          return
        }
      }

      // 落盘保存
      const filePrefix = sanitizeAssetPrefix(validated.assetId, validated.assetKind)
      let imageUrl = ''
      if (mediaProject) {
        const saved = saveProjectImage(root, mediaProject, finalBytes, finalExt, filePrefix)
        imageUrl = saved.url
      } else {
        fs.mkdirSync(outDir, { recursive: true })
        const name = `${filePrefix}-${Date.now()}-${crypto.randomBytes(3).toString('hex')}.${finalExt}`
        fs.writeFileSync(path.join(outDir, name), finalBytes)
        imageUrl = `/generated/${name}`
      }

      if (submittedTaskId) {
        try {
          markAsyncBillingJobStatus(submittedTaskId, 'settled', { resultUrl: imageUrl })
        } catch {
          /* ignore */
        }
      }

      sendJson(res, 200, {
        ok: true,
        imageUrl,
        ...(submittedTaskId ? { upstreamTaskId: submittedTaskId, taskId: submittedTaskId } : {}),
        appliedPrompt,
        summaryNotes,
        mode: validated.mode,
        assetKind: validated.assetKind,
        ratio,
        ...(imgSpec.effectiveResolution ? { resolution: imgSpec.effectiveResolution } : {}),
        specKey: imgSpec.billingSpecKey,
        annotationCount: validated.annotations.length,
        presetId: validated.preset?.id || '',
        ...(blendMeta ? { blend: blendMeta } : {}),
        model: imgEntry?.model || validated.modelKey || '',
        provider: imgProvider?.label || imgProvider?.kind || '',
        elapsed: Date.now() - t0,
      })
    } catch (e) {
      const errTaskId = String(e?.taskId || e?.upstreamTaskId || '').trim()
      const recoverable = Boolean(errTaskId) && isRecoverablePollingError(e, routeAbort.signal.aborted)
      if (!recoverable && billCtx && typeof deps.releaseHold === 'function') {
        try {
          deps.releaseHold(billCtx, 'asset_refine_failed')
        } catch {
          /* ignore */
        }
        if (errTaskId) {
          try {
            markAsyncBillingJobStatus(errTaskId, 'released', { errorMessage: e?.message || 'asset_refine_failed' })
          } catch {
            /* ignore */
          }
        }
        billCtx = null
      }
      const status =
        e instanceof AssetRefineParamError || e?.name === 'FaceRefineParamError'
          ? e.status || 400
          : e?.status || (e?.kind === 'timeout' ? 504 : e?.kind === 'aborted' ? 499 : 500)
      const kind =
        e instanceof AssetRefineParamError || e?.name === 'FaceRefineParamError'
          ? e.kind || 'bad-request'
          : e?.kind || 'api'
      sendJson(res, status, {
        ok: false,
        kind,
        ...(e?.code ? { code: e.code } : {}),
        message: e?.message || '素材标注精修失败',
      })
    } finally {
      res.off?.('close', onClientClose)
      req.off?.('aborted', onClientClose)
      res.socket?.off?.('close', onClientClose)
    }
  }

  async function handleAssetRefineHttp(req, res, urlOverride) {
    const rawUrl = urlOverride || req.url || ''
    const pathname = String(rawUrl).split('?')[0]
    if (pathname === '/api/asset/refine/presets' || pathname === '/api/assets/refine/presets') {
      await handlePresets(req, res)
      return true
    }
    if (pathname === '/api/asset/refine' || pathname === '/api/assets/refine') {
      await handleAssetRefinePost(req, res)
      return true
    }
    return false
  }

  // 兼容 Express / Router（app.get / app.post）或 Connect（app.use）
  if (app && typeof app === 'object') {
    if (typeof app.get === 'function' && typeof app.post === 'function') {
      app.get('/api/asset/refine/presets', (req, res) => {
        void handlePresets(req, res)
      })
      app.get('/api/assets/refine/presets', (req, res) => {
        void handlePresets(req, res)
      })
      app.post('/api/asset/refine', (req, res) => {
        void handleAssetRefinePost(req, res)
      })
      app.post('/api/assets/refine', (req, res) => {
        void handleAssetRefinePost(req, res)
      })
    } else if (typeof app.use === 'function') {
      app.use((req, res, next) => {
        void handleAssetRefineHttp(req, res).then((handled) => {
          if (!handled && typeof next === 'function') next()
        })
      })
    }
  }

  return handleAssetRefineHttp
}
