/**
 * 角色面部真实感微调（P0+P1）：参数校验、去 AI 塑料感提示词拼装与中文特征摘要生成。
 *
 * 纯函数模块，零文件系统与网络 I/O，便于路由调用与专项回归测试。
 */

import { normalizeImageQuality, parseImageResolutionInput } from './image-resolution.mjs'

const MAX_CUSTOM_PROMPT_CHARS = 2000
const MAX_MASK_DATA_URL_BYTES = 30 * 1024 * 1024
const MAX_MAKEUP_REF_DATA_URL_BYTES = 20 * 1024 * 1024
const DATA_IMAGE_RE = /^data:image\/(png|jpeg|jpg|webp);base64,([A-Za-z0-9+/=\s]+)$/i

export class FaceRefineParamError extends Error {
  constructor(message, { status = 400, kind = 'bad-request', code = '' } = {}) {
    super(String(message || '面部微调参数无效'))
    this.name = 'FaceRefineParamError'
    this.status = status
    this.kind = kind
    this.code = code
  }
}

export const FACE_REFINE_PRESETS = {
  natural: {
    id: 'natural',
    label: '自然素颜肌',
    aliases: ['natural', 'natural_bare', 'bare', '素颜', '自然素颜', '自然素颜肌', '自然肌'],
    prompt:
      '真实自然素颜肌肤质感，去除过度磨皮与 AI 塑料假面光泽，可见细腻自然的皮肤毛孔、真实肌理起伏与轻微皮脂通透感，保留自然健康血色与真实肤色过渡',
    summary: '自然素颜肌，真实细腻皮肤纹理',
  },
  cinematic: {
    id: 'cinematic',
    label: '电影纪实感',
    aliases: ['cinematic', 'film', 'film_documentary', 'documentary', '电影感', '电影写实', '电影纪实感', '纪实感'],
    prompt:
      '35mm 电影纪实肖像质感，真实自然皮肤纹理与细腻皮下散射，柔和胶片微颗粒，克制真实的面部明暗层次与摄影机光学呼吸感，杜绝廉价 AI 磨皮与网红滤镜感',
    summary: '电影纪实感，真实皮下散射与胶片微颗粒',
  },
  mature: {
    id: 'mature',
    label: '轻熟岁月感',
    aliases: ['mature', 'aged', 'aged_authentic', '轻熟', '岁月感', '轻熟岁月感', '熟龄写实'],
    prompt:
      '轻熟龄真实岁月面部质感，皮肤纹理自然舒展不僵硬，保留克制的眼周微表情纹、自然面颊软组织走向与沉稳肤质，杜绝失真过度拉皮或塑料光滑感',
    summary: '轻熟岁月感，自然克制的熟龄皮肤纹理',
  },
  gritty: {
    id: 'gritty',
    label: '硬朗写实风',
    aliases: ['gritty', 'rugged', 'rugged_realism', 'raw', '硬朗', '粗粝写实', '硬朗写实风', '写实硬朗'],
    prompt:
      '粗粝硬朗纪实写实人像质感，清晰立体的面部骨相与下颌颧骨转折，高微反差真实皮肤颗粒与自然风霜肌理，无美颜修饰痕迹，极具真实人物厚重感',
    summary: '硬朗写实风，立体骨相与粗粝真实肤质',
  },
  editorial: {
    id: 'editorial',
    label: '胶片肖像感',
    aliases: ['editorial', 'analog', 'analog_film', '胶片', '胶片肖像', '胶片肖像感', '杂志写实'],
    prompt:
      '中画幅胶片写实肖像质感，自然克制的皮肤肌理与细微毛孔，柔和胶片色彩过渡与真实光影反差，告别 AI 瓷娃娃平滑感',
    summary: '胶片肖像感，中画幅写实肌理与柔和过渡',
  },
  soft_natural: {
    id: 'soft_natural',
    label: '清透自然肌',
    aliases: ['soft_natural', 'fresh', 'clear_natural', '清透自然', '清透自然肌', '清透日系肌'],
    prompt:
      '清透自然原生皮肤质感，保留细微绒毛、自然毛孔与水润但不油腻的真实皮脂光泽，去 AI 假白假面感，通透真实',
    summary: '清透自然肌，原生细腻肤质与柔和通透感',
  },
}

export const FACE_REFINE_BLEMISHES = {
  freckles: {
    id: 'freckles',
    label: '雀斑',
    aliases: ['freckles', 'freckle', '雀斑', '细微雀斑', '鼻梁雀斑'],
    prompt: '鼻梁与颧骨处自然散布的细微淡雀斑',
    summary: '细微雀斑',
  },
  pores: {
    id: 'pores',
    label: '可见毛孔',
    aliases: ['pores', 'pore', '毛孔', '可见毛孔', '自然毛孔', '细腻毛孔'],
    prompt: '鼻翼、T区与脸颊处真实可见的细微自然毛孔',
    summary: '可见自然毛孔',
  },
  fine_lines: {
    id: 'fine_lines',
    label: '眼周细纹',
    aliases: ['fine_lines', 'finelines', 'wrinkles', '细纹', '眼周细纹', '眼尾细纹', '表情纹'],
    prompt: '眼角与眼下自然克制的微表情细纹',
    summary: '眼周微细纹',
  },
  acne_marks: {
    id: 'acne_marks',
    label: '轻微痘印',
    aliases: ['acne_marks', 'acne', 'blemish', '痘印', '轻微痘印', '浅痘印'],
    prompt: '脸颊局部极轻微、不抢眼的真实浅淡痘印',
    summary: '轻微浅痘印',
  },
  scars: {
    id: 'scars',
    label: '细小浅疤',
    aliases: ['scars', 'scar', '疤痕', '浅疤', '细小浅疤', '小疤痕'],
    prompt: '面部自然克制的细小旧疤痕痕迹',
    summary: '细小浅疤',
  },
  dark_circles: {
    id: 'dark_circles',
    label: '轻微黑眼圈',
    aliases: ['dark_circles', 'darkcircles', 'under_eye', '黑眼圈', '轻微黑眼圈', '眼下暗沉'],
    prompt: '眼下自然轻微的生理性淡暗沉与卧蚕阴影',
    summary: '轻微眼下暗沉',
  },
  redness: {
    id: 'redness',
    label: '自然红血丝',
    aliases: ['redness', 'flushing', 'capillaries', '红血丝', '自然红血丝', '鼻翼泛红', '微泛红'],
    prompt: '鼻翼与双颊处极轻微的自然毛细血管微泛红',
    summary: '微泛红血丝',
  },
  tear_troughs: {
    id: 'tear_troughs',
    label: '轻微泪沟',
    aliases: ['tear_troughs', 'teartroughs', '泪沟', '轻微泪沟', '自然泪沟'],
    prompt: '眼下自然轻微的泪沟与软组织结构过渡',
    summary: '自然微泪沟',
  },
  nasolabial_folds: {
    id: 'nasolabial_folds',
    label: '自然法令纹',
    aliases: ['nasolabial_folds', 'nasolabial', '法令纹', '自然法令纹', '轻微法令纹'],
    prompt: '鼻翼两侧自然柔和的浅法令纹走向',
    summary: '自然浅法令纹',
  },
  moles: {
    id: 'moles',
    label: '自然小痣',
    aliases: ['moles', 'mole', 'beauty_mark', '痣', '小痣', '自然小痣', '泪痣'],
    prompt: '面部自然点缀的细小真实色素小痣',
    summary: '自然小痣',
  },
  stubble: {
    id: 'stubble',
    label: '细微胡茬',
    aliases: ['stubble', 'beard_stubble', '胡茬', '细微胡茬', '青色胡茬'],
    prompt: '下巴与唇周自然真实的细微短胡茬质感',
    summary: '细微胡茬',
  },
  sunspots: {
    id: 'sunspots',
    label: '轻微晒斑',
    aliases: ['sunspots', 'sun_spots', '晒斑', '轻微晒斑'],
    prompt: '颧骨高点处自然轻微的浅淡晒斑',
    summary: '轻微晒斑',
  },
  lip_lines: {
    id: 'lip_lines',
    label: '自然唇纹',
    aliases: ['lip_lines', 'lips', '唇纹', '自然唇纹'],
    prompt: '双唇真实细腻的自然唇纹与柔和润泽感',
    summary: '自然唇纹',
  },
  peach_fuzz: {
    id: 'peach_fuzz',
    label: '面部微绒毛',
    aliases: ['peach_fuzz', 'vellus', '绒毛', '细绒毛', '面部绒毛', '面部微绒毛'],
    prompt: '侧光下隐约可见的脸颊自然细微原生绒毛',
    summary: '细微原生绒毛',
  },
  natural_shine: {
    id: 'natural_shine',
    label: '自然皮脂光泽',
    aliases: ['natural_shine', 'sebum', '油光', '自然油光', 'T区光泽', '皮脂光泽', '自然皮脂光泽'],
    prompt: '鼻尖、额头与颧骨高点处真实克制的微弱皮脂自然反光',
    summary: '自然皮脂微光',
  },
}

export const FACE_REFINE_LIGHTING = {
  natural_window: {
    id: 'natural_window',
    label: '自然窗光',
    aliases: ['natural_window', 'window', 'natural', '自然窗光', '自然光', '窗边自然光'],
    prompt: '柔和真实的自然窗光斜射，面颊亮暗过渡细腻，呈现自然皮肤半透明感与柔和皮下散射',
    summary: '自然窗光',
  },
  cinematic_rim: {
    id: 'cinematic_rim',
    label: '电影侧逆光',
    aliases: ['cinematic_rim', 'rim', 'side_back', '电影侧逆光', '侧逆光', '电影布光'],
    prompt: '电影级侧逆光勾勒面部颧骨与下颌轮廓，保留暗部细节与真实皮肤微反差',
    summary: '电影侧逆光',
  },
  soft_studio: {
    id: 'soft_studio',
    label: '柔光棚拍',
    aliases: ['soft_studio', 'studio', 'softbox', '柔光棚拍', '棚拍柔光', '专业柔光'],
    prompt: '专业人像棚拍大面积漫射柔光，眼神光清晰自然，无过曝死白与塑料反光',
    summary: '柔光棚拍',
  },
  documentary_cool: {
    id: 'documentary_cool',
    label: '纪实冷光',
    aliases: ['documentary_cool', 'cool', 'cold', '纪实冷光', '冷调纪实', '阴冷自然光'],
    prompt: '克制沉静的纪实冷调环境光，皮肤色调真实自然不发灰，暗部层次扎实',
    summary: '纪实冷光',
  },
  warm_golden: {
    id: 'warm_golden',
    label: '暖调黄昏',
    aliases: ['warm_golden', 'golden', 'warm', 'sunset', '暖调黄昏', '黄金时刻', '暖调侧光'],
    prompt: '柔和温暖的黄昏低角度侧光，赋予皮肤自然通透的暖色皮下散射与立体轮廓光',
    summary: '暖调黄昏光',
  },
  hard_sculpt: {
    id: 'hard_sculpt',
    label: '硬光塑形',
    aliases: ['hard_sculpt', 'hard', 'rembrandt', '硬光塑形', '伦勃朗光', '戏剧侧光'],
    prompt: '经典伦勃朗式硬光塑形，强化面部骨骼立体结构与真实皮肤明暗微纹理',
    summary: '硬光塑形',
  },
  overcast: {
    id: 'overcast',
    label: '阴天漫射光',
    aliases: ['overcast', 'diffused', '阴天漫射光', '柔和散射光', '阴天光'],
    prompt: '均匀柔和的阴天自然漫射光，最大限度呈现真实皮肤色彩与细腻肌理',
    summary: '阴天漫射光',
  },
}

export const FACE_REFINE_MAKEUP_STYLES = {
  bare_makeup: {
    id: 'bare_makeup',
    label: '伪素颜',
    aliases: ['bare_makeup', 'no_makeup', 'pseudo_bare', 'clean_girl', '伪素颜', '伪素颜妆', '白开水妆', '裸妆'],
    prompt:
      '清透高级伪素颜妆感，轻薄贴肤底妆保留真实皮肤毛孔与细腻肌理，自然野生绒感眉、柔和内眼线与低饱和清透裸粉唇颊，宛如天生好气色且零假面粉感',
    summary: '伪素颜妆',
  },
  hongkong_retro: {
    id: 'hongkong_retro',
    label: '港风复古',
    aliases: ['hongkong_retro', 'hk_retro', 'retro_hk', 'vintage_hk', '港风复古', '港风', '港风妆', '复古港风'],
    prompt:
      '90年代经典港风复古妆容，柔雾高级哑光底妆保留自然骨相与肌理，利落毛流感野生剑眉、深棕烟熏微晕染眼妆与浓郁复古正红丝绒唇妆，极具胶片电影氛围感',
    summary: '港风复古妆',
  },
  ancient_huadian: {
    id: 'ancient_huadian',
    label: '古风花钿',
    aliases: ['ancient_huadian', 'huadian', 'guofeng', 'chinese_ancient', '古风花钿', '古风妆', '花钿妆', '古典妆'],
    prompt:
      '典雅东方古风花钿妆容，温润清透玉瓷底妆不失真实肤质纹理，细长远山黛眉、眼尾嫣红轻晕染与眉心精致朱红古典花钿纹饰，配柔和胭脂咬唇妆，清雅灵动',
    summary: '古风花钿妆',
  },
  cyber_neon: {
    id: 'cyber_neon',
    label: '赛博霓虹',
    aliases: ['cyber_neon', 'cyberpunk', 'neon', 'cyber', '赛博霓虹', '赛博妆', '霓虹妆', '赛博朋克妆'],
    prompt:
      '先锋赛博霓虹未来感妆容，冷调微光金属质感高光点缀颧骨与眼头，锐利上扬几何感荧光眼线与电光霓虹眼影细节，搭配冷调镜面科技感唇妆，光影锐利且保留皮肤真实微纹理',
    summary: '赛博霓虹妆',
  },
  battle_damaged: {
    id: 'battle_damaged',
    label: '战损妆',
    aliases: ['battle_damaged', 'battle_worn', 'damaged', 'wounded', '战损妆', '战损', '伤痕妆', '废土战损'],
    prompt:
      '写实电影级战损特效妆容，颧骨鼻梁与额角分布克制逼真的细微擦伤血痕、干涸暗红血迹、烟熏尘灰与凌乱汗湿肌理，眼周微红疲惫却眼神坚毅，极具银幕故事张力且不破坏面部辨识度',
    summary: '电影写实战损妆',
  },
}

export const FACE_REFINE_LIP_COLORS = {
  nude_peach: {
    id: 'nude_peach',
    label: '裸杏蜜桃',
    aliases: ['nude_peach', 'nude', 'peach', '裸杏蜜桃', '裸杏', '蜜桃裸', '裸色'],
    prompt: '低饱和裸杏蜜桃色唇妆，自然提气色且贴合原生唇色过渡',
    summary: '裸杏蜜桃',
  },
  rose_bean: {
    id: 'rose_bean',
    label: '温柔豆沙',
    aliases: ['rose_bean', 'dusty_rose', 'rose', '温柔豆沙', '豆沙', '干枯玫瑰', '玫瑰豆沙'],
    prompt: '温柔干枯玫瑰豆沙色唇妆，沉稳显气质且唇缘自然柔化',
    summary: '温柔豆沙',
  },
  coral_orange: {
    id: 'coral_orange',
    label: '元气珊瑚橘',
    aliases: ['coral_orange', 'coral', 'tomato', '元气珊瑚橘', '珊瑚橘', '橘红', '烂番茄'],
    prompt: '明快元气珊瑚橘红唇妆，提亮肤色且不显荧光生硬',
    summary: '珊瑚橘',
  },
  classic_red: {
    id: 'classic_red',
    label: '复古正红',
    aliases: ['classic_red', 'vintage_red', 'red', '复古正红', '正红', '复古红', '红唇'],
    prompt: '浓郁饱和复古正红唇妆，唇峰清晰立体、色彩高级醇正',
    summary: '复古正红',
  },
  berry_plum: {
    id: 'berry_plum',
    label: '浆果梅子',
    aliases: ['berry_plum', 'berry', 'plum', '浆果梅子', '梅子色', '浆果色', '暗红'],
    prompt: '冷调浓郁浆果梅子色唇妆，极具先锋冷艳与戏剧氛围感',
    summary: '浆果梅子',
  },
  brick_terracotta: {
    id: 'brick_terracotta',
    label: '焦糖红棕',
    aliases: ['brick_terracotta', 'brick', 'terracotta', '焦糖红棕', '红棕', '砖红', '棕红'],
    prompt: '醇厚焦糖红棕色唇妆，自带胶片复古与高级轮廓感',
    summary: '焦糖红棕',
  },
  bare_balm: {
    id: 'bare_balm',
    label: '原生润唇',
    aliases: ['bare_balm', 'balm', 'sheer_bare', '原生润唇', '无色润唇', '透明润唇'],
    prompt: '近乎原生唇色的清透润唇妆感，保留真实自然唇纹与柔和血色',
    summary: '原生润唇',
  },
}

export const FACE_REFINE_LIP_FINISHES = {
  velvet_matte: {
    id: 'velvet_matte',
    label: '丝绒哑光',
    aliases: ['velvet_matte', 'matte', 'velvet', '丝绒哑光', '哑光', '雾面', '丝绒'],
    prompt: '高级丝绒哑光柔雾质地，细腻服帖且保留真实自然唇纹',
    summary: '丝绒哑光',
  },
  satin: {
    id: 'satin',
    label: '缎光柔润',
    aliases: ['satin', 'creamy', 'semi_matte', '缎光柔润', '缎光', '奶油质地', '半哑光'],
    prompt: '细腻缎光柔润质地，自带克制高级的自然柔焦微光',
    summary: '缎光柔润',
  },
  glossy: {
    id: 'glossy',
    label: '镜面水光',
    aliases: ['glossy', 'glass', 'dewy', '镜面水光', '水光', '镜面', '唇釉'],
    prompt: '清透饱满镜面水光质地，唇珠呈现真实晶莹高光反射',
    summary: '镜面水光',
  },
  sheer_mist: {
    id: 'sheer_mist',
    label: '轻薄柔雾',
    aliases: ['sheer_mist', 'sheer', 'mist', 'gradient', '轻薄柔雾', '柔雾', '咬唇', '轻薄'],
    prompt: '轻薄晕染柔雾咬唇质地，唇周边界柔和自然过渡',
    summary: '轻薄柔雾',
  },
}

export const FACE_REFINE_EYE_MAKEUP = {
  natural_inner: {
    id: 'natural_inner',
    label: '自然内眼线',
    aliases: ['natural_inner', 'inner_liner', 'bare_eye', '自然内眼线', '内眼线', '心机内眼线', '裸眼妆'],
    prompt: '极细贴合睫毛根部的自然内眼线配清透大地微阴影与根根分明纤长睫毛，放大双眼神采却不显浓妆',
    summary: '自然内眼线',
  },
  cat_wing: {
    id: 'cat_wing',
    label: '上扬猫眼线',
    aliases: ['cat_wing', 'winged', 'cat_eye', '上扬猫眼线', '猫眼线', '上挑眼线'],
    prompt: '利落精致的微上扬猫眼眼线，流畅拉长眼尾轮廓，搭配层次分明的深邃眼窝晕染',
    summary: '上扬猫眼线',
  },
  smoky_brown: {
    id: 'smoky_brown',
    label: '大地烟熏',
    aliases: ['smoky_brown', 'smoky', 'brown_smoky', '大地烟熏', '烟熏眼妆', '棕调烟熏'],
    prompt: '电影感深棕大地色微烟熏眼妆，上下眼睑自然深邃晕染并强化眼神光，高级不显脏',
    summary: '大地烟熏眼妆',
  },
  peach_shimmer: {
    id: 'peach_shimmer',
    label: '细闪卧蚕',
    aliases: ['peach_shimmer', 'shimmer', 'aegyo_sal', '细闪卧蚕', '卧蚕眼妆', '桃花眼妆'],
    prompt: '柔和杏粉眼影打底配眼头与下眼睑细腻珠光提亮卧蚕，眼神清澈灵动有光泽',
    summary: '细闪卧蚕眼妆',
  },
  red_tail: {
    id: 'red_tail',
    label: '嫣红眼尾',
    aliases: ['red_tail', 'ancient_eye', 'phoenix_red', '嫣红眼尾', '红眼尾', '丹凤红晕', '古风眼妆'],
    prompt: '古典东方嫣红与暖棕渐变晕染眼尾，微挑细长墨色眼线勾勒丹凤韵味，清丽含情',
    summary: '嫣红眼尾眼妆',
  },
  neon_graphic: {
    id: 'neon_graphic',
    label: '霓虹线条眼线',
    aliases: ['neon_graphic', 'graphic_liner', 'cyber_eye', '霓虹线条眼线', '霓虹眼线', '几何眼线', '赛博眼妆'],
    prompt: '前卫赛博几何感电光霓虹线条眼线与冷调金属微闪眼影，锐利精准极具未来科技感',
    summary: '霓虹线条眼线',
  },
}

export const FACE_REFINE_BLUSH = {
  natural_flush: {
    id: 'natural_flush',
    label: '微醺自然红晕',
    aliases: ['natural_flush', 'natural', 'soft_blush', '微醺自然红晕', '自然腮红', '微醺腮红'],
    prompt: '面颊由内而外透出的微醺低饱和自然红晕，与真实皮肤肌理无缝融合',
    summary: '自然微醺腮红',
  },
  sun_kissed: {
    id: 'sun_kissed',
    label: '日晒晒伤腮红',
    aliases: ['sun_kissed', 'sunkissed', 'sunburn', '日晒晒伤腮红', '晒伤妆', '晒伤腮红', '横扫腮红'],
    prompt: '横扫鼻梁与双颊高点的暖调日晒晒伤氛围腮红，呈现通透真实阳光气色',
    summary: '日晒晒伤腮红',
  },
  under_eye: {
    id: 'under_eye',
    label: '眼下氛围腮红',
    aliases: ['under_eye', 'igari', 'drunk_blush', '眼下氛围腮红', '眼下腮红', '宿醉腮红'],
    prompt: '柔和落于眼下与颧骨上方的清透氛围感腮红，过渡细腻自带娇柔故事感',
    summary: '眼下氛围腮红',
  },
  sculpt_contour: {
    id: 'sculpt_contour',
    label: '颧骨修容腮红',
    aliases: ['sculpt_contour', 'contour', 'cheekbone', '颧骨修容腮红', '颧骨修容', '收缩色腮红'],
    prompt: '沿颧骨斜向轻扫的克制收缩色修容腮红，强化立体骨相与侧颜光影层次',
    summary: '颧骨修容腮红',
  },
  peach_apple: {
    id: 'peach_apple',
    label: '苹果肌元气粉',
    aliases: ['peach_apple', 'apple', 'peach_blush', '苹果肌元气粉', '苹果肌腮红', '蜜桃粉腮红'],
    prompt: '轻扫苹果肌的清透蜜桃粉红晕，饱满减龄且保留真实皮肤颗粒感',
    summary: '苹果肌蜜桃腮红',
  },
}

export const FACE_REFINE_EYEBROW = {
  wild_natural: {
    id: 'wild_natural',
    label: '野生绒感眉',
    aliases: ['wild_natural', 'wild', 'feathery', '野生绒感眉', '野生眉', '原生眉', '自然毛流'],
    prompt: '根根分明立体毛流感的自然野生绒感眉，眉头微耸舒展、宛如原生浓密眉毛',
    summary: '野生绒感眉',
  },
  arched_sword: {
    id: 'arched_sword',
    label: '利落英气剑眉',
    aliases: ['arched_sword', 'sword', 'hk_brow', '利落英气剑眉', '剑眉', '英气眉', '港风眉'],
    prompt: '浓淡得宜、眉峰利落微挑的英气剑眉，保留真实毛流质感，凸显港风与电影骨相气场',
    summary: '英气剑眉',
  },
  distant_willow: {
    id: 'distant_willow',
    label: '细长远山黛眉',
    aliases: ['distant_willow', 'willow', 'ancient_brow', '细长远山黛眉', '远山眉', '柳叶眉', '古风眉'],
    prompt: '纤细柔长、弧度清雅如黛的古典远山柳叶眉，眉尾轻挑收尖，极具东方温婉韵味',
    summary: '远山黛眉',
  },
  soft_flat: {
    id: 'soft_flat',
    label: '温柔平直眉',
    aliases: ['soft_flat', 'flat', 'straight', '温柔平直眉', '平眉', '柔雾平眉', '温婉眉'],
    prompt: '舒缓柔和的低落差柔雾平直眉，线条温润自然、弱化锐利攻击感',
    summary: '温柔平直眉',
  },
  sharp_sculpt: {
    id: 'sharp_sculpt',
    label: '立体欧美挑眉',
    aliases: ['sharp_sculpt', 'arched', 'western_brow', '立体欧美挑眉', '欧美挑眉', '高挑眉', '锋利眉'],
    prompt: '眉峰鲜明利落的立体高挑眉形，清晰提拉眉眼走势，增强深邃混血与先锋轮廓感',
    summary: '立体挑眉',
  },
}

function lookupCatalog(catalog, raw) {
  const s = String(raw ?? '').trim()
  if (!s) return null
  const lower = s.toLowerCase()
  for (const item of Object.values(catalog)) {
    if (item.id === lower || item.label === s) return item
    if (item.aliases.some((a) => a.toLowerCase() === lower)) return item
  }
  return { id: 'custom', label: s, prompt: s, summary: s, custom: true }
}

/**
 * 归一化 0~100 的强度值，兼容数值（含 0~1 小数）与语义字符串。
 * 未提供时返回 defaultValue（可为 null）。
 */
function normalizeLevel(raw, defaultValue = null, { allowBoolean = false } = {}) {
  if (raw === undefined || raw === null || raw === '') return defaultValue
  if (typeof raw === 'boolean') {
    if (!allowBoolean) return defaultValue
    return raw ? 95 : 50
  }
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw)) throw new FaceRefineParamError('强度参数必须是有效数字')
    // 严格 (0, 1) 小数按 0..1 百分比换算，避免把 0..100 里的 1 误判为 100
    const scaled = raw > 0 && raw < 1 ? Math.round(raw * 100) : Math.round(raw)
    return Math.max(0, Math.min(100, scaled))
  }
  const s = String(raw).trim()
  if (!s) return defaultValue
  const num = Number(s)
  if (Number.isFinite(num)) {
    const scaled = num > 0 && num < 1 ? Math.round(num * 100) : Math.round(num)
    return Math.max(0, Math.min(100, scaled))
  }
  const lower = s.toLowerCase()
  if (/^(none|off|zero|无|关闭)$/.test(lower)) return 0
  if (/^(low|subtle|light|mild|loose|弱|轻|轻微|低|细腻)$/.test(lower)) return 35
  if (/^(medium|moderate|normal|balanced|mid|中|中等|适中|自然|真实)$/.test(lower)) return 65
  if (/^(pronounced|high|strong|heavy|strict|max|强|高|严格|粗糙|强烈|明显)$/.test(lower)) return 85
  return { customText: s }
}

const BONE_TAG_MAP = {
  remove_influencer_face: '去网红脸标准化骨相，呈现立体自然的骨骼转折',
  slight_asymmetry: '轻微自然的真实人类面部微不对称',
}

const LIGHTING_TAG_MAP = {
  remove_studio_retouch: '去除影楼过度磨皮高光，呈现真实皮肤漫反射',
  natural_ambient_light: '自然环境散射光，保留柔和真实的皮下散射与暗部层次',
}

function normalizeBoneAsymmetry(raw) {
  if (Array.isArray(raw)) {
    const items = raw
      .map((x) => String(x ?? '').trim())
      .filter(Boolean)
      .map((k) => BONE_TAG_MAP[k.toLowerCase()] || k)
    return items.length ? { customText: [...new Set(items)].join('，') } : 0
  }
  return normalizeLevel(raw, null)
}

function normalizeLighting(raw) {
  if (Array.isArray(raw)) {
    const items = raw
      .map((x) => String(x ?? '').trim())
      .filter(Boolean)
      .map((k) => {
        const hit = lookupCatalog(FACE_REFINE_LIGHTING, k)
        if (hit && !hit.custom) return hit.summary
        return LIGHTING_TAG_MAP[k.toLowerCase()] || k
      })
    if (!items.length) return null
    const joined = [...new Set(items)].join('，')
    return { id: 'custom', label: joined, prompt: joined, summary: joined, custom: true }
  }
  if (raw !== undefined && raw !== null && typeof raw !== 'string') {
    throw new FaceRefineParamError('lighting 必须是字符串或字符串数组')
  }
  return lookupCatalog(FACE_REFINE_LIGHTING, raw)
}

function normalizeBlemishes(raw) {
  if (raw === undefined || raw === null) return []
  let list
  if (Array.isArray(raw)) {
    list = raw
  } else if (typeof raw === 'string') {
    list = raw.split(/[,，、;；]/).map((s) => s.trim())
  } else {
    throw new FaceRefineParamError('blemishes 必须是字符串数组')
  }
  const out = []
  const seen = new Set()
  for (const entry of list) {
    if (entry === undefined || entry === null) continue
    if (typeof entry !== 'string') {
      throw new FaceRefineParamError('blemishes 数组元素必须是字符串')
    }
    const trimmed = entry.trim()
    if (!trimmed) continue
    const item = lookupCatalog(FACE_REFINE_BLEMISHES, trimmed)
    if (!item) continue
    const dedupKey = item.custom ? `custom:${item.label.toLowerCase()}` : item.id
    if (seen.has(dedupKey)) continue
    seen.add(dedupKey)
    out.push(item)
    if (out.length >= 16) break
  }
  return out
}

function validateSourceImageUrl(raw) {
  if (typeof raw !== 'string') {
    throw new FaceRefineParamError('缺少原图地址 sourceImageUrl')
  }
  const s = raw.trim()
  if (!s) {
    throw new FaceRefineParamError('缺少原图地址 sourceImageUrl')
  }
  if (/^data:image\/svg/i.test(s)) {
    throw new FaceRefineParamError('不支持 SVG 占位图作为面部微调底图，请先生成或上传位图')
  }
  if (/^javascript:/i.test(s) || /^file:/i.test(s)) {
    throw new FaceRefineParamError('非法的原图地址协议')
  }
  if (s.startsWith('data:')) {
    if (!DATA_IMAGE_RE.test(s)) {
      throw new FaceRefineParamError('sourceImageUrl 的 dataURL 格式不支持，仅支持 png / jpg / webp')
    }
    return s
  }
  if (/^https?:\/\//i.test(s)) {
    try {
      new URL(s)
    } catch {
      throw new FaceRefineParamError('sourceImageUrl 不是合法的 HTTP(S) 地址')
    }
    return s
  }
  if (s.startsWith('/')) {
    const bare = s.split('?')[0]
    let decoded = bare
    try {
      decoded = decodeURIComponent(bare)
    } catch {
      throw new FaceRefineParamError('sourceImageUrl 包含非法的 URL 编码')
    }
    if (decoded.includes('..') || decoded.includes('\\') || decoded.includes('\0')) {
      throw new FaceRefineParamError('sourceImageUrl 包含非法路径字符')
    }
    return s
  }
  throw new FaceRefineParamError('sourceImageUrl 必须是站内路径、HTTP(S) 地址或图片 dataURL')
}

function validateMaskDataUrl(raw) {
  if (typeof raw !== 'string' || !raw.trim()) {
    throw new FaceRefineParamError('局部涂抹模式（inpaint）必须提供 maskDataUrl')
  }
  const s = raw.trim()
  const m = s.match(DATA_IMAGE_RE)
  if (!m) {
    throw new FaceRefineParamError('maskDataUrl 格式无效，需要 data:image/png;base64,...（或 jpg/webp）')
  }
  const b64 = m[2].replace(/\s+/g, '')
  if (!b64) {
    throw new FaceRefineParamError('maskDataUrl 内容为空')
  }
  const approxBytes = Math.floor((b64.length * 3) / 4)
  if (approxBytes > MAX_MASK_DATA_URL_BYTES) {
    throw new FaceRefineParamError('maskDataUrl 超过 30MB 上限')
  }
  return s
}

function validateOptionalMakeupRefImageUrl(raw) {
  if (raw === undefined || raw === null || raw === '') return ''
  if (typeof raw !== 'string') {
    throw new FaceRefineParamError('参考妆容图地址 makeupRefImageUrl 必须是字符串')
  }
  const s = raw.trim()
  if (!s) return ''
  if (/^data:image\/svg/i.test(s)) {
    throw new FaceRefineParamError('不支持 SVG 图片作为参考妆容图，请上传 png / jpg / webp 位图')
  }
  if (/^javascript:/i.test(s) || /^file:/i.test(s)) {
    throw new FaceRefineParamError('参考妆容图包含非法协议')
  }
  if (s.startsWith('data:')) {
    const m = s.match(DATA_IMAGE_RE)
    if (!m) {
      throw new FaceRefineParamError('参考妆容图的 dataURL 格式不支持，仅支持 png / jpg / webp')
    }
    const b64 = m[2].replace(/\s+/g, '')
    if (!b64) {
      throw new FaceRefineParamError('参考妆容图 dataURL 内容为空')
    }
    const approxBytes = Math.floor((b64.length * 3) / 4)
    if (approxBytes > MAX_MAKEUP_REF_DATA_URL_BYTES) {
      throw new FaceRefineParamError('参考妆容图超过 20MB 上限')
    }
    return s
  }
  if (/^https?:\/\//i.test(s)) {
    try {
      new URL(s)
    } catch {
      throw new FaceRefineParamError('参考妆容图不是合法的 HTTP(S) 地址')
    }
    return s
  }
  if (s.startsWith('/')) {
    const bare = s.split('?')[0]
    let decoded = bare
    try {
      decoded = decodeURIComponent(bare)
    } catch {
      throw new FaceRefineParamError('参考妆容图包含非法的 URL 编码')
    }
    if (decoded.includes('..') || decoded.includes('\\') || decoded.includes('\0')) {
      throw new FaceRefineParamError('参考妆容图包含非法路径字符')
    }
    return s
  }
  throw new FaceRefineParamError('参考妆容图必须是站内路径、HTTP(S) 地址或图片 dataURL')
}

function validateOptionalCatalogString(catalog, raw, fieldName) {
  if (raw === undefined || raw === null || raw === '') return null
  if (typeof raw !== 'string') {
    throw new FaceRefineParamError(`makeup.${fieldName} 必须是字符串`)
  }
  return lookupCatalog(catalog, raw)
}

function normalizeMakeup(rawMakeup, rawTopLevelRef) {
  if (rawMakeup !== undefined && rawMakeup !== null && (typeof rawMakeup !== 'object' || Array.isArray(rawMakeup))) {
    throw new FaceRefineParamError('makeup 必须是 JSON 对象')
  }
  const m = rawMakeup && typeof rawMakeup === 'object' ? rawMakeup : {}
  const style = validateOptionalCatalogString(FACE_REFINE_MAKEUP_STYLES, m.style, 'style')
  const lipColor = validateOptionalCatalogString(FACE_REFINE_LIP_COLORS, m.lipColor, 'lipColor')
  const lipFinish = validateOptionalCatalogString(FACE_REFINE_LIP_FINISHES, m.lipFinish, 'lipFinish')
  const eyeMakeup = validateOptionalCatalogString(FACE_REFINE_EYE_MAKEUP, m.eyeMakeup, 'eyeMakeup')
  const blush = validateOptionalCatalogString(FACE_REFINE_BLUSH, m.blush, 'blush')
  const eyebrow = validateOptionalCatalogString(FACE_REFINE_EYEBROW, m.eyebrow, 'eyebrow')
  const intensity = normalizeLevel(m.intensity, null)

  const rawRef =
    rawTopLevelRef !== undefined && rawTopLevelRef !== null && rawTopLevelRef !== ''
      ? rawTopLevelRef
      : m.referenceImage !== undefined
        ? m.referenceImage
        : m.refImageUrl
  const referenceImage = validateOptionalMakeupRefImageUrl(rawRef)

  const hasAny = Boolean(
    style ||
      lipColor ||
      lipFinish ||
      eyeMakeup ||
      blush ||
      eyebrow ||
      referenceImage ||
      (intensity !== null && intensity !== 0),
  )

  return {
    makeupRefImageUrl: referenceImage,
    makeup: hasAny
      ? {
          style,
          lipColor,
          lipFinish,
          eyeMakeup,
          blush,
          eyebrow,
          intensity,
          referenceImage,
        }
      : null,
  }
}

/**
 * 校验并归一化 POST /api/character/face-refine 请求体。
 */
export function validateFaceRefineInput(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new FaceRefineParamError('请求体必须是 JSON 对象')
  }

  const rawProject = body.projectId !== undefined ? body.projectId : body.project
  if (rawProject !== undefined && rawProject !== null && typeof rawProject !== 'string') {
    throw new FaceRefineParamError('projectId 必须是字符串')
  }
  const projectId = String(rawProject || '').trim()
  if (projectId && (projectId.includes('..') || /[\\/\0]/.test(projectId))) {
    throw new FaceRefineParamError('projectId 包含非法路径字符')
  }

  if (body.characterId !== undefined && body.characterId !== null && typeof body.characterId !== 'string') {
    throw new FaceRefineParamError('characterId 必须是字符串')
  }
  const characterId = String(body.characterId || '').trim().slice(0, 128)

  const sourceImageUrl = validateSourceImageUrl(body.sourceImageUrl)

  const rawModelKey = body.modelKey !== undefined ? body.modelKey : body.model
  if (rawModelKey !== undefined && rawModelKey !== null && typeof rawModelKey !== 'string') {
    throw new FaceRefineParamError('modelKey 必须是字符串')
  }
  const modelKeyTrimmed = String(rawModelKey || '').trim()
  const modelKey = /^(default|auto)$/i.test(modelKeyTrimmed) ? '' : modelKeyTrimmed

  const rawMode = body.mode === undefined || body.mode === null || body.mode === '' ? 'global' : body.mode
  if (rawMode !== 'global' && rawMode !== 'inpaint') {
    throw new FaceRefineParamError(`不支持的微调模式 mode：${String(rawMode)}（仅支持 global / inpaint）`)
  }
  const mode = rawMode

  const maskDataUrl = mode === 'inpaint' ? validateMaskDataUrl(body.maskDataUrl) : ''

  if (body.preset !== undefined && body.preset !== null && typeof body.preset !== 'string') {
    throw new FaceRefineParamError('preset 必须是字符串')
  }
  const preset = lookupCatalog(FACE_REFINE_PRESETS, body.preset)

  const skinTexture = normalizeLevel(body.skinTexture, null)
  const blemishes = normalizeBlemishes(body.blemishes)
  const boneAsymmetry = normalizeBoneAsymmetry(body.boneAsymmetry)
  const lighting = normalizeLighting(body.lighting)

  const identityLock = normalizeLevel(body.identityLock, 90, { allowBoolean: true })

  if (body.customPrompt !== undefined && body.customPrompt !== null && typeof body.customPrompt !== 'string') {
    throw new FaceRefineParamError('customPrompt 必须是字符串')
  }
  const customPrompt = String(body.customPrompt || '').trim()
  if (customPrompt.length > MAX_CUSTOM_PROMPT_CHARS) {
    throw new FaceRefineParamError(`customPrompt 过长（最多 ${MAX_CUSTOM_PROMPT_CHARS} 字符）`)
  }

  let ratio = ''
  if (body.ratio !== undefined && body.ratio !== null && String(body.ratio).trim() !== '') {
    const r = String(body.ratio).trim()
    if (!['16:9', '9:16', '4:3', '3:4', '1:1', '21:9'].includes(r)) {
      throw new FaceRefineParamError(`不支持的画幅 ratio：${r}`)
    }
    ratio = r
  }

  let featherRadius = null
  if (body.featherRadius !== undefined && body.featherRadius !== null && body.featherRadius !== '') {
    const fr = Number(body.featherRadius)
    if (!Number.isFinite(fr) || fr < 0 || fr > 64) {
      throw new FaceRefineParamError('featherRadius 必须是 0~64 之间的数字')
    }
    featherRadius = Math.round(fr)
  }

  const resParsed = parseImageResolutionInput(body.resolution)
  if (!resParsed.ok) {
    throw new FaceRefineParamError(resParsed.error)
  }
  const resolution = resParsed.resolution
  const quality = normalizeImageQuality(body.quality)

  const rawTopLevelMakeupRef =
    body.makeupRefImageUrl !== undefined
      ? body.makeupRefImageUrl
      : body.makeupReferenceImage
  const { makeup, makeupRefImageUrl } = normalizeMakeup(body.makeup, rawTopLevelMakeupRef)

  return {
    projectId,
    characterId,
    sourceImageUrl,
    modelKey,
    mode,
    preset,
    skinTexture,
    blemishes,
    boneAsymmetry,
    lighting,
    identityLock,
    customPrompt,
    maskDataUrl,
    ratio,
    resolution,
    quality,
    featherRadius,
    makeup,
    makeupRefImageUrl,
  }
}

/**
 * 汇总需要透传给上游生图编辑通道的参考图序列（底图始终首位，参考妆容图紧随其后）。
 */
export function collectFaceRefineReferenceImages(validated) {
  if (!validated || typeof validated !== 'object') return []
  const refs = []
  if (typeof validated.sourceImageUrl === 'string' && validated.sourceImageUrl.trim()) {
    refs.push(validated.sourceImageUrl.trim())
  }
  const makeupRef =
    typeof validated.makeupRefImageUrl === 'string' && validated.makeupRefImageUrl.trim()
      ? validated.makeupRefImageUrl.trim()
      : typeof validated.makeup?.referenceImage === 'string' && validated.makeup.referenceImage.trim()
        ? validated.makeup.referenceImage.trim()
        : ''
  if (makeupRef && makeupRef !== refs[0]) {
    refs.push(makeupRef)
  }
  return refs
}

/**
 * 根据蒙版边界框生成精确的中文画面区域聚焦提示，帮助上游图像编辑模型将改动收敛在涂抹区域。
 */
export function formatMaskRegionHint(bbox, width, height) {
  if (!bbox || !(width > 0) || !(height > 0)) return ''
  const x1 = Math.max(0, Math.min(100, Math.round((bbox.minX / width) * 100)))
  const x2 = Math.max(x1, Math.min(100, Math.round(((bbox.maxX + 1) / width) * 100)))
  const y1 = Math.max(0, Math.min(100, Math.round((bbox.minY / height) * 100)))
  const y2 = Math.max(y1, Math.min(100, Math.round(((bbox.maxY + 1) / height) * 100)))
  const cx = (x1 + x2) / 2
  const cy = (y1 + y2) / 2
  const hPos = cx < 38 ? '偏左' : cx > 62 ? '偏右' : '居中'
  const vPos = cy < 38 ? '上部' : cy > 62 ? '下部' : '中部'
  return `画面${vPos}${hPos}区域（横向约 ${x1}%~${x2}%、纵向约 ${y1}%~${y2}%）`
}

function describeIdentityLock(identityLock) {
  if (identityLock && typeof identityLock === 'object' && identityLock.customText) {
    return `身份一致性要求：${identityLock.customText}；严禁换脸，保持参考图人物构图、姿态、发型、服装与背景一致`
  }
  const score = typeof identityLock === 'number' ? identityLock : 90
  if (score >= 80) {
    return '严格锁定参考图人物身份与五官辨识度（高强度身份一致性）：完全保持原图人物的眼距鼻型唇形、脸型比例、表情神态、发型发际线、服装配饰、画面构图与背景环境不变，严禁换脸或五官漂移'
  }
  if (score >= 50) {
    return '保持参考图人物核心身份辨识度、五官特征、表情、发型服装与整体构图一致，仅对面部写实质感与微细节进行自然化微调，避免换脸'
  }
  return '以参考图人物与构图为基础进行面部真实感微调，保留人物基本外观与画面布局，允许适度自然化面部微结构调整'
}

function describeSkinTexture(skinTexture) {
  if (skinTexture === null || skinTexture === undefined) return { prompt: '', summary: '' }
  if (typeof skinTexture === 'object' && skinTexture.customText) {
    return {
      prompt: `皮肤质感：${skinTexture.customText}，彻底去除 AI 蜡质磨皮与塑料假面反光`,
      summary: `${skinTexture.customText}肤质`,
    }
  }
  if (skinTexture <= 0) return { prompt: '', summary: '' }
  if (skinTexture <= 15) {
    return {
      prompt: '轻度去塑料感微调：在保留干净通透肤质的同时去除 AI 硅胶光泽，呈现极细腻的真实肌肤微纹理与自然肤色过渡',
      summary: '细腻自然肤质',
    }
  }
  if (skinTexture <= 45) {
    return {
      prompt: '真实自然皮肤质感：明显去除 AI 过度磨皮与均匀假面感，呈现自然细腻的毛孔纹理、轻度皮脂光泽与真实皮下血色过渡',
      summary: '自然真实肌理',
    }
  }
  if (skinTexture <= 75) {
    return {
      prompt: '高真实感摄影级皮肤肌理：清晰可见面部自然毛孔、细腻皮纹起伏、原生皮脂微光与真实局部肤色差异，完全消除 AI 塑料光滑感',
      summary: '清晰自然毛孔与真实肌理',
    }
  }
  return {
    prompt: '强纪实微距级真实皮肤纹理：高度还原真实人类皮肤的粗糙颗粒、清晰毛孔分布、自然纹路起伏与真实肤质质感，彻底告别人工美颜痕迹',
    summary: '强写实粗粝毛孔肌理',
  }
}

function describeBoneAsymmetry(boneAsymmetry) {
  if (boneAsymmetry === null || boneAsymmetry === undefined) return { prompt: '', summary: '' }
  if (typeof boneAsymmetry === 'object' && boneAsymmetry.customText) {
    return {
      prompt: `骨相与面部结构：${boneAsymmetry.customText}，破除 AI 绝对镜像假脸感`,
      summary: boneAsymmetry.customText,
    }
  }
  if (boneAsymmetry <= 10) return { prompt: '', summary: '' }
  if (boneAsymmetry <= 40) {
    return {
      prompt: '轻微自然骨相与微不对称：保留极克制的真实人类面部细微不对称与自然颧骨下颌骨肉过渡，消除 AI 绝对左右镜像假面感',
      summary: '轻微自然面部不对称',
    }
  }
  if (boneAsymmetry <= 75) {
    return {
      prompt: '真实人类骨相结构与自然不对称：立体自然的颧骨、眉弓、鼻梁与下颌骨转折，配合克制自然的左右眉眼与嘴角微不对称，极具真人实拍辨识度',
      summary: '立体自然骨相与微不对称',
    }
  }
  return {
    prompt: '鲜明写实骨相与明显自然不对称：突出真实人物的骨骼转折层次、面颊软组织体积感与自然非对称特征，彻底打破 AI 标准化网红模版脸',
    summary: '鲜明写实骨相与自然非对称',
  }
}

function describeMakeup(makeup) {
  if (!makeup || typeof makeup !== 'object') return { prompts: [], summaries: [] }
  const prompts = []
  const summaries = []

  if (makeup.style) {
    prompts.push(`妆容风格基调（${makeup.style.label}）：${makeup.style.prompt}`)
    summaries.push(makeup.style.summary)
  }

  if (makeup.lipColor && makeup.lipFinish) {
    prompts.push(`口红与唇妆：${makeup.lipColor.prompt}，并呈现${makeup.lipFinish.prompt}`)
    summaries.push(`${makeup.lipColor.summary}${makeup.lipFinish.summary}唇妆`)
  } else if (makeup.lipColor) {
    prompts.push(`口红与唇妆：${makeup.lipColor.prompt}`)
    summaries.push(`${makeup.lipColor.summary}唇妆`)
  } else if (makeup.lipFinish) {
    prompts.push(`唇妆质地：${makeup.lipFinish.prompt}`)
    summaries.push(`${makeup.lipFinish.summary}唇妆`)
  }

  if (makeup.eyeMakeup) {
    prompts.push(`眼妆与眼线：${makeup.eyeMakeup.prompt}`)
    summaries.push(makeup.eyeMakeup.summary)
  }

  if (makeup.blush) {
    prompts.push(`腮红晕染：${makeup.blush.prompt}`)
    summaries.push(makeup.blush.summary)
  }

  if (makeup.eyebrow) {
    prompts.push(`眉形刻画：${makeup.eyebrow.prompt}`)
    summaries.push(makeup.eyebrow.summary)
  }

  if (makeup.intensity !== null && makeup.intensity !== undefined) {
    if (typeof makeup.intensity === 'object' && makeup.intensity.customText) {
      prompts.push(`妆感浓度控制：${makeup.intensity.customText}`)
    } else if (typeof makeup.intensity === 'number' && makeup.intensity > 0) {
      if (makeup.intensity <= 35) {
        prompts.push('妆感浓度控制：轻透克制、贴近皮肤原生透光感')
      } else if (makeup.intensity <= 70) {
        prompts.push('妆感浓度控制：层次适中、立体自然不厚重')
      } else {
        prompts.push('妆感浓度控制：妆效鲜明饱满、极具镜头表现力')
      }
    }
  }

  if (makeup.referenceImage) {
    prompts.push(
      '参考妆容图迁移约束：以附带的妆容参考图为视觉参照，精准提取其妆面色彩搭配、眼唇晕染层次、腮红落位与质地光泽并自然贴合到原图人物面部，严禁复制参考图人物的五官、脸型、发型或替换角色身份',
    )
    summaries.push('含参考妆容图迁移')
  }

  if (prompts.length > 0) {
    prompts.push('妆面质感要求：粉质与色彩自然贴合真实皮肤肌理与毛孔起伏，杜绝浮粉厚重、假面滤镜与五官失真')
  }

  return { prompts, summaries }
}

/**
 * 拼装高质量「去 AI 塑料感 + 锁身份」图像编辑提示词，并生成简短中文特征摘要 summaryTraits。
 *
 * 既可接受 validateFaceRefineInput 后的归一化对象，也可直接接受原始请求体对象。
 */
export function buildFaceRefinePrompt(rawInput, opts = {}) {
  const input =
    rawInput &&
    typeof rawInput === 'object' &&
    (rawInput.preset === null || typeof rawInput.preset === 'object') &&
    Array.isArray(rawInput.blemishes) &&
    (rawInput.blemishes.length === 0 || typeof rawInput.blemishes[0] === 'object') &&
    'makeupRefImageUrl' in rawInput
      ? rawInput
      : validateFaceRefineInput(rawInput)

  const maskRegionHint = String(opts.maskRegionHint || '').trim()
  const segments = []
  const traits = []

  // 1. 编辑任务与身份锁定声明
  segments.push('基于参考人像进行电影级面部真实感精修编辑，彻底去除 AI 生成常见的磨皮塑料感、蜡质油光与假面感')
  segments.push(describeIdentityLock(input.identityLock))

  // 2. P1 局部重绘空间约束
  if (input.mode === 'inpaint') {
    const region = maskRegionHint ? `（重点聚焦于${maskRegionHint}）` : ''
    segments.push(
      `局部精准微调模式${region}：严格保持原图构图、像素位置、头部角度与人物姿态完全对齐，重点对局部面部区域进行真实感肌理精修，确保新纹理与周围原图肤色、色温、光照方向及画面颗粒无缝融合，未涂抹区域的五官、发型、服饰与背景维持原貌`,
    )
  }

  // 3. P0 预设基调
  if (input.preset) {
    segments.push(`整体写实基调（${input.preset.label}）：${input.preset.prompt}`)
    traits.push(input.preset.summary)
  } else {
    segments.push('整体写实基调：真实摄影级人物皮肤与面部光学表现，告别过度磨皮与 AI 塑料光泽')
  }

  // 4. 皮肤质感
  const skinDesc = describeSkinTexture(input.skinTexture)
  if (skinDesc.prompt) {
    segments.push(skinDesc.prompt)
    traits.push(skinDesc.summary)
  } else if (!input.preset) {
    traits.push('自然去塑料感真实肤质')
  }

  // 5. 瑕疵与生理肌理细节
  if (input.blemishes.length > 0) {
    const detailPrompts = input.blemishes.map((b) => b.prompt).join('、')
    const detailSummaries = input.blemishes.map((b) => b.summary).join('、')
    segments.push(`真实细节与自然瑕疵（克制自然、符合人体生理分布）：保留或呈现${detailPrompts}`)
    traits.push(`面部带${detailSummaries}`)
  }

  // 6. 骨相与自然不对称
  const boneDesc = describeBoneAsymmetry(input.boneAsymmetry)
  if (boneDesc.prompt) {
    segments.push(boneDesc.prompt)
    traits.push(boneDesc.summary)
  }

  // 7. 光影质感
  if (input.lighting) {
    segments.push(`面部光影与质感（${input.lighting.label}）：${input.lighting.prompt}`)
    traits.push(`${input.lighting.summary}质感`)
  } else {
    segments.push('面部光影：保持参考图原有主光方向与环境色温，强化真实皮下散射与柔和皮肤漫反射高光，避免僵硬塑料反光')
  }

  // 7.5 妆容 / 美妆结构化精调与参考妆容图
  const makeupDesc = describeMakeup(input.makeup)
  if (makeupDesc.prompts.length > 0) {
    segments.push(...makeupDesc.prompts)
    traits.push(...makeupDesc.summaries)
  }

  // 8. 自定义补充指令
  if (input.customPrompt) {
    segments.push(`补充微调要求：${input.customPrompt}`)
    const compactCustom = input.customPrompt.replace(/\s+/g, ' ').trim()
    if (compactCustom) {
      const clipped = compactCustom.length > 36 ? `${compactCustom.slice(0, 36)}…` : compactCustom
      traits.push(clipped)
    }
  }

  // 9. 负向质量防呆
  segments.push(
    '严格避免：过度磨皮、硅胶蜡像皮肤、廉价塑料反光、过度锐化、AI 网红滤镜感、色彩断层、人物换脸、五官错位变形、构图缩放或背景偏移',
  )

  const appliedPrompt = segments.join('。') + '。'
  const dedupTraits = [...new Set(traits.filter(Boolean))]
  const summaryTraits = dedupTraits.length ? dedupTraits.join('，') : '自然写实肤质，真实面部肌理与光影层次'

  return {
    appliedPrompt,
    summaryTraits,
    normalized: input,
  }
}

/** 根据 characterId 生成安全的文件名前缀 */
export function sanitizeCharacterPrefix(characterId) {
  const clean = String(characterId || '')
    .replace(/[^a-z0-9-]/gi, '')
    .slice(0, 24)
  return clean ? `face-refine-${clean}` : 'face-refine'
}
