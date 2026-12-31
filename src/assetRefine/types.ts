import type { AppSettings, DesignKind, DesignSheet } from '../api'

export type AssetRefineKind = DesignKind | 'costume'
export type AssetRefineMode = 'annotate' | 'inpaint' | 'preset'
export type AssetRefineTab = 'global' | 'local'
export type StructureStrength = 'strong' | 'balanced' | 'creative'
export type AnnotationTool = 'pin' | 'box'
export type BrushTool = 'brush' | 'eraser'
export type CompareViewMode = 'curtain' | 'before' | 'after'

export type SceneTuning = {
  preset?: string
  view?: 'keep' | 'panorama' | 'pano_360' | 'ultra_wide' | 'bird_eye' | 'low_angle' | 'cinemascope_239'
  timeWeather?: string[]
  colorTempK?: number | null
  lightQuality?: 'soft' | 'hard' | 'rim_backlight'
  surfaceMaterial?: 'wet_reflection' | 'weathered_wall' | 'film_grain_35mm' | 'clean_arch' | 'tilt_shift'
  artStyle?: 'cinematic_real' | 'guoman_cyber' | 'ink_wash' | 'wasteland' | 'healing_handdrawn'
  dofLens?: 'deep_focus' | 'shallow_bokeh' | 'aerial_perspective' | 'anamorphic_flare'
}

export type PropTuning = {
  preset?: string
  materials?: string[]
  wearLevel?: 'brand_new' | 'light_wear' | 'battle_worn' | 'rusted' | 'muddy_scorched'
  lightingBg?: 'studio_clean' | 'macro_product' | 'dark_rim' | 'cyber_neon_refl'
  craftDetail?: 'minimal_industrial' | 'precision_mecha' | 'handcrafted_raw' | 'antique_patina'
  viewStyle?: 'keep_view' | 'three_view' | 'iso_45' | 'realistic_photo' | 'guoman_painted'
}

export type CostumeTuning = {
  preset?: string
  silhouette?: 'slim' | 'oversize' | 'a_line' | 'structured_shoulder' | 'asymmetric'
  primaryColor?: string
  secondaryColor?: string
  colorNote?: string
  fabric?: 'cotton_linen' | 'silk_satin' | 'heavy_denim' | 'matte_leather' | 'techwear_shell' | 'wool_knit'
  collar?: 'mandarin' | 'lapel' | 'v_neck' | 'hooded'
  sleeve?: 'puff' | 'sleeveless' | 'tech_cuff'
  hem?: 'wide_leg' | 'pleated' | 'slit' | 'train'
}

export type QuickCostumePresetV2 = {
  id: string
  label: string
  plain: string
  tuning: CostumeTuning
  structureStrength: StructureStrength
}

export type VisualOptionItem = {
  id: string
  label: string
  plain: string
  swatchClass?: string
}

export type QuickScenePresetV2 = {
  id: string
  label: string
  plain: string
  tuning: SceneTuning
  structureStrength: StructureStrength
}

export type QuickPropPresetV2 = {
  id: string
  label: string
  plain: string
  tuning: PropTuning
  structureStrength: StructureStrength
}

export type AssetAnnotation =
  | {
      id: string
      kind: 'pin'
      x: number
      y: number
      instruction: string
    }
  | {
      id: string
      kind: 'box'
      x: number
      y: number
      w: number
      h: number
      instruction: string
    }

export type BrushStroke = {
  tool: BrushTool
  size: number
  points: Array<{ x: number; y: number }>
}

export type AssetRefinePreset = {
  id: string
  assetKind: AssetRefineKind
  label: string
  desc: string
}

export type AssetRefineResponse = {
  imageUrl: string
  appliedPrompt: string
  summaryNotes: string
  mode: AssetRefineMode
  annotationCount?: number
  presetId?: string
}

export type AssetRefineVersion = {
  id: string
  beforeUrl: string
  afterUrl: string
  appliedPrompt: string
  summaryNotes: string
  mode: AssetRefineMode
  createdAt: number
}

export type AssetRefineApplyPayload = {
  imageUrl: string
  appliedPrompt: string
  summaryNotes: string
  writeBackSummary: boolean
  mode: AssetRefineMode
}

export type AssetRefineDesign = Omit<DesignSheet, 'kind'> & {
  kind: AssetRefineKind
}

export type AssetRefineModalProps = {
  open: boolean
  design: AssetRefineDesign
  projectId: string
  sourceImageUrl: string
  settings: AppSettings | null
  initialModelKey?: string
  onClose: () => void
  onApply: (payload: AssetRefineApplyPayload) => void
}

export const MAX_ANNOTATIONS = 12
export const CIRCLED_MARKERS = ['①', '②', '③', '④', '⑤', '⑥', '⑦', '⑧', '⑨', '⑩', '⑪', '⑫']

export function annotationMarker(index: number): string {
  return CIRCLED_MARKERS[index] || `(${index + 1})`
}

export const SCENE_PRESETS: AssetRefinePreset[] = [
  {
    id: 'rain_neon',
    assetKind: 'scene',
    label: '雨夜霓虹',
    desc: '潮湿雨夜反光地面、细密雨丝与冷暖霓虹辉光',
  },
  {
    id: 'dusk_backlight',
    assetKind: 'scene',
    label: '黄昏逆光',
    desc: '低角度黄金夕阳逆光、暖琥珀天光与轮廓投影',
  },
  {
    id: 'cool_overcast',
    assetKind: 'scene',
    label: '清冷阴天',
    desc: '低饱和漫射阴天光、清冷青灰空气透视层次',
  },
  {
    id: 'clean_clutter',
    assetKind: 'scene',
    label: '清理杂物',
    desc: '自动去除多余杂物与干扰物件，还原整洁空镜',
  },
  {
    id: 'enhance_lighting',
    assetKind: 'scene',
    label: '增强光影',
    desc: '强化电影明暗纵深、体积光与环境光遮蔽质感',
  },
]

export const PROP_PRESETS: AssetRefinePreset[] = [
  {
    id: 'weathered_battle',
    assetKind: 'prop',
    label: '做旧战损',
    desc: '增加岁月包浆、边角掉漆、金属划痕与战损痕迹',
  },
  {
    id: 'glow_fx',
    assetKind: 'prop',
    label: '发光特效',
    desc: '为核心纹路与能量节点增添柔和可控自发光辉光',
  },
  {
    id: 'enhance_material',
    assetKind: 'prop',
    label: '材质强化',
    desc: '强化金属/木纹/皮革等微观肌理，告别塑料平整感',
  },
  {
    id: 'white_bg_standard',
    assetKind: 'prop',
    label: '纯白底规范化',
    desc: '清除杂乱背景与手部，统一为标准纯白棚拍底',
  },
]

export function presetsForKind(kind: DesignKind): AssetRefinePreset[] {
  return kind === 'prop' ? PROP_PRESETS : SCENE_PRESETS
}

export const ANNOTATION_QUICK_HINTS: Record<AssetRefineKind, string[]> = {
  scene: [
    '把此处招牌改为发光中文霓虹灯牌',
    '清理这片区域的杂物与多余垃圾',
    '此处增加雨后积水倒影与湿润反光',
    '在窗框处补一束柔和温暖的室内溢光',
  ],
  prop: [
    '此处增加金属掉漆与细密刮擦划痕',
    '把此处纹路改为柔和微亮的能量发光',
    '去除此处的杂物遮挡并补全原有结构',
    '强化此处皮革/木纹的真实微观纹理',
  ],
  costume: [
    '把圆领改成中式立领盘扣',
    '裙摆加一圈暗金云纹刺绣',
    '袖口改为机能魔术贴束口设计',
    '胸口增加金属徽章与压胶拉链细节',
  ],
}

export const INPAINT_QUICK_HINTS: Record<AssetRefineKind, string[]> = {
  scene: [
    '清理涂抹区域的杂物并自然补全地面纹理',
    '将涂抹区域改为温暖亮灯的落地橱窗',
    '给涂抹区域加上细密雨痕与潮湿反光',
    '将涂抹区域替换为爬满藤蔓的老砖墙',
  ],
  prop: [
    '为涂抹区域添加战损缺口与金属磨白痕迹',
    '让涂抹区域的符文发出柔和青蓝色微光',
    '清理涂抹区域的污渍并强化金属拉丝质感',
    '修复涂抹区域的边缘畸变，保持对称工整',
  ],
  costume: [
    '把涂抹的衣领区域改为立领盘扣剪裁',
    '在涂抹的裙摆/下摆区域加入暗金刺绣滚边',
    '将涂抹区域的面料改为哑光机能冲锋布',
    '在涂抹的袖口区域增加银灰反光压胶条',
  ],
}

export const SCENE_V2_QUICK_PRESETS: QuickScenePresetV2[] = [
  {
    id: 'cyber_rain_night',
    label: '电影雨夜',
    plain: '雨夜霓虹 + 7200K 清冷电影光 + 潮湿镜面反光',
    tuning: {
      preset: 'cyber_rain_night',
      timeWeather: ['rain_neon'],
      colorTempK: 7200,
      lightQuality: 'rim_backlight',
      surfaceMaterial: 'wet_reflection',
    },
    structureStrength: 'balanced',
  },
  {
    id: 'golden_sunset',
    label: '黄金日落',
    plain: '黄金时刻 + 3200K 暖金电影光 + 丁达尔光束',
    tuning: {
      preset: 'golden_sunset',
      timeWeather: ['golden_hour', 'tyndall_rays'],
      colorTempK: 3200,
      lightQuality: 'rim_backlight',
      view: 'cinemascope_239',
    },
    structureStrength: 'balanced',
  },
  {
    id: 'morning_mist',
    label: '清晨薄雾',
    plain: '清晨薄雾 + 5500K 自然柔光 + 空气透视纵深',
    tuning: {
      preset: 'morning_mist',
      timeWeather: ['morning_mist'],
      colorTempK: 5500,
      lightQuality: 'soft',
      dofLens: 'aerial_perspective',
    },
    structureStrength: 'balanced',
  },
  {
    id: 'pano_360',
    label: '360° 全景',
    plain: '360° 环景展开 + 深景深全景清晰，适合全局参考',
    tuning: {
      preset: 'pano_360',
      view: 'pano_360',
      dofLens: 'deep_focus',
    },
    structureStrength: 'creative',
  },
]

export const SCENE_VIEW_OPTIONS: VisualOptionItem[] = [
  { id: 'panorama', label: '全景图', plain: '横向开阔视野，展现更完整环境' },
  { id: 'pano_360', label: '360° 环景', plain: '把四周环境展开成一整张环绕全景' },
  { id: 'ultra_wide', label: '超广角', plain: '16mm 广角张力，空间更宏阔深邃' },
  { id: 'bird_eye', label: '鸟瞰俯拍', plain: '高空俯视全局，清晰呈现空间布局' },
  { id: 'low_angle', label: '低角仰拍', plain: '镜头贴地往上拍，建筑更宏伟有压迫感' },
  { id: 'cinemascope_239', label: '2.39:1', plain: '电影宽银幕构图，史诗大片氛围' },
]

export const SCENE_WEATHER_OPTIONS: VisualOptionItem[] = [
  { id: 'rain_neon', label: '雨夜霓虹', plain: '湿润积水倒影与冷暖霓虹辉光', swatchClass: 'is-sw-neon' },
  { id: 'golden_hour', label: '黄金时刻', plain: '日落暖金斜射光与柔和拉长投影', swatchClass: 'is-sw-golden' },
  { id: 'blue_hour', label: '蓝调黄昏', plain: '日落后幽蓝天空，室内暖灯点亮最显高级', swatchClass: 'is-sw-blue' },
  { id: 'morning_mist', label: '清晨薄雾', plain: '微凉晨曦柔光与细腻空气薄雾', swatchClass: 'is-sw-mist' },
  { id: 'tyndall_rays', label: '丁达尔光', plain: '空气中透出明显斜射体积光柱', swatchClass: 'is-sw-tyndall' },
  { id: 'snow_dust', label: '雪雾沙尘', plain: '飘雪或沧桑风尘，强化叙事质感', swatchClass: 'is-sw-dust' },
]

export const SCENE_LIGHT_OPTIONS: VisualOptionItem[] = [
  { id: 'soft', label: '柔光', plain: '柔和漫射光，明暗过渡自然平滑' },
  { id: 'hard', label: '硬光', plain: '阴影边缘锐利，悬疑戏剧张力强' },
  { id: 'rim_backlight', label: '逆光轮廓', plain: '主体边缘勾勒通透亮边，立体感强' },
]

export const SCENE_MATERIAL_OPTIONS: VisualOptionItem[] = [
  { id: 'wet_reflection', label: '潮湿反光', plain: '地面带水洼倒影，画面立刻变高级' },
  { id: 'weathered_wall', label: '风化做旧', plain: '墙面斑驳剥落，自带岁月沧桑感' },
  { id: 'film_grain_35mm', label: '35mm 胶片', plain: '细腻电影胶片颗粒与温润宽容度' },
  { id: 'clean_arch', label: '干净建筑', plain: '线条利落整洁，现代建筑摄影质感' },
  { id: 'tilt_shift', label: '移轴微缩', plain: '上下边缘自然虚化，微缩模型视效' },
]

export const SCENE_STYLE_OPTIONS: VisualOptionItem[] = [
  { id: 'cinematic_real', label: '写实电影', plain: '电影实拍摄影质感，杜绝廉价 CG 感' },
  { id: 'guoman_cyber', label: '国漫赛博', plain: '高端国漫厚涂赛博朋克概念美术' },
  { id: 'ink_wash', label: '水墨国风', plain: '东方水墨留白意境，雅致电影韵味' },
  { id: 'wasteland', label: '废土末世', plain: '低饱和纪实废土，粗砺沧桑氛围' },
  { id: 'healing_handdrawn', label: '治愈手绘', plain: '温暖通透的手绘动画背景质感' },
]

export const SCENE_DOF_OPTIONS: VisualOptionItem[] = [
  { id: 'deep_focus', label: '深景深清晰', plain: '前景到远景全清晰，适合背景参考' },
  { id: 'shallow_bokeh', label: '浅景深虚化', plain: '背景柔和模糊，更有电影镜头感' },
  { id: 'aerial_perspective', label: '空气透视', plain: '远中近层次分明，增强纵深立体感' },
  { id: 'anamorphic_flare', label: '镜头眩光', plain: '电影宽银幕横向光晕眩光' },
]

export const PROP_V2_QUICK_PRESETS: QuickPropPresetV2[] = [
  {
    id: 'battle_antique',
    label: '战损古铜',
    plain: '做旧黄铜 + 战损划痕 + 暗黑轮廓光',
    tuning: {
      preset: 'battle_antique',
      materials: ['aged_brass'],
      wearLevel: 'battle_worn',
      lightingBg: 'dark_rim',
      craftDetail: 'antique_patina',
    },
    structureStrength: 'balanced',
  },
  {
    id: 'studio_new',
    label: '全新棚拍',
    plain: '全新出厂 + 棚拍纯净底 + 电影微距光',
    tuning: {
      preset: 'studio_new',
      wearLevel: 'brand_new',
      lightingBg: 'studio_clean',
    },
    structureStrength: 'strong',
  },
  {
    id: 'cyber_glow',
    label: '发光圣器',
    plain: '拉丝金属 + 发光能量体 + 赛博霓虹反光',
    tuning: {
      preset: 'cyber_glow',
      materials: ['brushed_metal', 'emissive_energy'],
      lightingBg: 'cyber_neon_refl',
    },
    structureStrength: 'balanced',
  },
  {
    id: 'three_view',
    label: '一键三视图',
    plain: '正/侧/背标准三视图 + 棚拍纯净底，方便一致性参考',
    tuning: {
      preset: 'three_view',
      lightingBg: 'studio_clean',
      viewStyle: 'three_view',
    },
    structureStrength: 'creative',
  },
]

export const PROP_MATERIAL_OPTIONS: VisualOptionItem[] = [
  { id: 'brushed_metal', label: '拉丝金属', plain: '细腻金属拉丝反光，更有科技分量感', swatchClass: 'is-orb-metal' },
  { id: 'aged_brass', label: '做旧黄铜', plain: '泛温润古铜色，自带年代厚重感', swatchClass: 'is-orb-brass' },
  { id: 'crystal_glass', label: '透明水晶', plain: '清透折射与锐利边缘高光', swatchClass: 'is-orb-crystal' },
  { id: 'rough_wood', label: '粗糙木纹', plain: '天然木质导管纹理与温润哑光', swatchClass: 'is-orb-wood' },
  { id: 'matte_ceramic', label: '磨砂陶瓷', plain: '细腻釉面微颗粒，柔和漫反射', swatchClass: 'is-orb-ceramic' },
  { id: 'emissive_energy', label: '发光能量体', plain: '核心自发光辉光与邻面反光', swatchClass: 'is-orb-emissive' },
]

export const PROP_WEAR_STEPS: VisualOptionItem[] = [
  { id: 'brand_new', label: '全新', plain: '全新出厂完美状态，整洁无划痕' },
  { id: 'light_wear', label: '轻磨', plain: '轻微使用痕迹，告别塑料假新感' },
  { id: 'battle_worn', label: '战损', plain: '增加磕碰、掉漆与细小实战划痕' },
  { id: 'rusted', label: '生锈', plain: '深度氧化锈蚀与岁月斑驳包浆' },
  { id: 'muddy_scorched', label: '泥污', plain: '沾染真实泥污、水渍与烟熏焦痕' },
]

export const PROP_LIGHTING_OPTIONS: VisualOptionItem[] = [
  { id: 'dark_rim', label: '暗黑轮廓光', plain: '边缘打亮，凸显神秘主角道具气场' },
  { id: 'macro_product', label: '微距产品光', plain: '商业级布光，清晰勾勒微观肌理' },
  { id: 'studio_clean', label: '棚拍纯底', plain: '干净纯色背景，最方便做参考图/抠图' },
  { id: 'cyber_neon_refl', label: '霓虹反光', plain: '冷青/洋红赛博环境边缘反光' },
]

export const PROP_CRAFT_OPTIONS: VisualOptionItem[] = [
  { id: 'minimal_industrial', label: '极简工业风', plain: '现代利落线条，克制工业精工' },
  { id: 'precision_mecha', label: '精密雕花', plain: '机械微雕纹路、铆钉与卡扣细节' },
  { id: 'handcrafted_raw', label: '手工粗犷', plain: '手工锻造锤击肌理与原始手感' },
  { id: 'antique_patina', label: '古董包浆', plain: '传世器物温润包浆与岁月纹路' },
]

export const PROP_VIEW_STYLE_OPTIONS: VisualOptionItem[] = [
  { id: 'three_view', label: '三视图', plain: '正/侧/背标准设定图，方便跨镜一致' },
  { id: 'iso_45', label: '45° 立体', plain: '经典三分之四立体英雄展示视角' },
  { id: 'realistic_photo', label: '写实摄影', plain: '高精度实物棚拍摄影质感' },
  { id: 'guoman_painted', label: '国漫厚涂', plain: '精致国漫厚涂道具原画风格' },
]

export function describeColorTempPlain(k: number | null | undefined): string {
  if (typeof k !== 'number' || !Number.isFinite(k)) return '保持原色温'
  const clamped = Math.max(2800, Math.min(7500, Math.round(k)))
  if (clamped <= 3100) return `${clamped}K · 暖烛氛围`
  if (clamped <= 4000) return `${clamped}K · 暖金电影感`
  if (clamped <= 5800) return `${clamped}K · 自然中性光`
  return `${clamped}K · 清冷电影感`
}

export const COSTUME_V2_QUICK_PRESETS: QuickCostumePresetV2[] = [
  {
    id: 'minimal_silhouette',
    label: '高级极简廓形',
    plain: '极简高定立体剪裁',
    tuning: { preset: 'minimal_silhouette', silhouette: 'structured_shoulder', fabric: 'wool_knit' },
    structureStrength: 'balanced',
  },
  {
    id: 'hanfu_gold',
    label: '古风织金刺绣',
    plain: '古风织金与丝绸光泽',
    tuning: { preset: 'hanfu_gold', fabric: 'silk_satin', collar: 'mandarin' },
    structureStrength: 'balanced',
  },
  {
    id: 'cyber_techwear',
    label: '赛博机能防水',
    plain: '压胶冲锋布与机能卡扣',
    tuning: { preset: 'cyber_techwear', fabric: 'techwear_shell', sleeve: 'tech_cuff' },
    structureStrength: 'balanced',
  },
  {
    id: 'vintage_washed',
    label: '做旧复古水洗',
    plain: '复古酶洗落色质感',
    tuning: { preset: 'vintage_washed', fabric: 'heavy_denim' },
    structureStrength: 'strong',
  },
]

export const COSTUME_SILHOUETTE_OPTIONS: VisualOptionItem[] = [
  { id: 'slim', label: '修身剪裁', plain: '修身剪裁廓形' },
  { id: 'oversize', label: 'Oversize', plain: '宽松 Oversize 廓形' },
  { id: 'a_line', label: '收腰 A 字', plain: '收腰 A 字廓形' },
  { id: 'structured_shoulder', label: '立体垫肩', plain: '立体垫肩廓形' },
  { id: 'asymmetric', label: '不对称解构', plain: '不对称解构剪裁' },
]

export const COSTUME_COLOR_SWATCHES: Array<{ id: string; label: string; swatchClass: string }> = [
  { id: '曜石黑', label: '曜石黑', swatchClass: 'is-c-obsidian' },
  { id: '月光白', label: '月光白', swatchClass: 'is-c-ivory' },
  { id: '雾霾蓝', label: '雾霾蓝', swatchClass: 'is-c-haze-blue' },
  { id: '绯红朱砂', label: '绯红', swatchClass: 'is-c-crimson' },
  { id: '玄青墨绿', label: '玄青', swatchClass: 'is-c-pine' },
  { id: '流光香槟金', label: '香槟金', swatchClass: 'is-c-gold' },
  { id: '银灰滚边', label: '银灰', swatchClass: 'is-c-silver' },
]

export const COSTUME_FABRIC_OPTIONS: VisualOptionItem[] = [
  { id: 'cotton_linen', label: '柔软棉麻', plain: '柔软棉麻', swatchClass: 'is-f-linen' },
  { id: 'silk_satin', label: '光泽丝绸', plain: '光泽丝绸', swatchClass: 'is-f-silk' },
  { id: 'heavy_denim', label: '重磅牛仔', plain: '重磅牛仔', swatchClass: 'is-f-denim' },
  { id: 'matte_leather', label: '哑光皮革', plain: '哑光皮革', swatchClass: 'is-f-leather' },
  { id: 'techwear_shell', label: '机能冲锋布', plain: '赛博机能冲锋布', swatchClass: 'is-f-tech' },
  { id: 'wool_knit', label: '粗纺毛呢', plain: '粗纺毛呢/针织', swatchClass: 'is-f-wool' },
]

export const COSTUME_COLLAR_OPTIONS: VisualOptionItem[] = [
  { id: 'mandarin', label: '中式立领', plain: '中式立领' },
  { id: 'lapel', label: '西装翻领', plain: '西装翻领' },
  { id: 'v_neck', label: '优雅 V 领', plain: '优雅 V 领' },
  { id: 'hooded', label: '机能连帽', plain: '机能连帽' },
]

export const COSTUME_SLEEVE_OPTIONS: VisualOptionItem[] = [
  { id: 'puff', label: '泡泡袖', plain: '泡泡袖' },
  { id: 'sleeveless', label: '无袖', plain: '无袖剪裁' },
  { id: 'tech_cuff', label: '机能束口袖', plain: '机能束口袖' },
]

export const COSTUME_HEM_OPTIONS: VisualOptionItem[] = [
  { id: 'wide_leg', label: '阔腿', plain: '阔腿垂坠' },
  { id: 'pleated', label: '百褶', plain: '立体百褶' },
  { id: 'slit', label: '开叉', plain: '利落开叉' },
  { id: 'train', label: '拖尾', plain: '优雅拖尾' },
]

export function buildPlainEffectSummary(opts: {
  kind: AssetRefineKind
  sceneTuning: SceneTuning
  propTuning: PropTuning
  costumeTuning?: CostumeTuning
  structureStrength: StructureStrength
  annotationCount: number
  hasMask: boolean
}): string {
  const parts: string[] = []
  if (opts.kind === 'scene') {
    const st = opts.sceneTuning
    const viewItem = SCENE_VIEW_OPTIONS.find((x) => x.id === st.view)
    if (viewItem) parts.push(viewItem.label)
    if (st.timeWeather?.length) {
      for (const tw of st.timeWeather) {
        const item = SCENE_WEATHER_OPTIONS.find((x) => x.id === tw)
        if (item) parts.push(item.label)
      }
    }
    if (typeof st.colorTempK === 'number') {
      parts.push(describeColorTempPlain(st.colorTempK).replace(' · ', ' '))
    }
    const lightItem = SCENE_LIGHT_OPTIONS.find((x) => x.id === st.lightQuality)
    if (lightItem) parts.push(lightItem.label)
    const matItem = SCENE_MATERIAL_OPTIONS.find((x) => x.id === st.surfaceMaterial)
    if (matItem) parts.push(matItem.label)
    const styleItem = SCENE_STYLE_OPTIONS.find((x) => x.id === st.artStyle)
    if (styleItem) parts.push(styleItem.label)
    const dofItem = SCENE_DOF_OPTIONS.find((x) => x.id === st.dofLens)
    if (dofItem) parts.push(dofItem.label)
  } else if (opts.kind === 'prop') {
    const pt = opts.propTuning
    if (pt.materials?.length) {
      const names = pt.materials
        .map((id) => PROP_MATERIAL_OPTIONS.find((x) => x.id === id)?.label)
        .filter(Boolean)
      if (names.length) parts.push(`${names.join('+')}材质`)
    }
    const wearItem = PROP_WEAR_STEPS.find((x) => x.id === pt.wearLevel)
    if (wearItem) parts.push(`${wearItem.label}品相`)
    const lightItem = PROP_LIGHTING_OPTIONS.find((x) => x.id === pt.lightingBg)
    if (lightItem) parts.push(lightItem.label)
    const craftItem = PROP_CRAFT_OPTIONS.find((x) => x.id === pt.craftDetail)
    if (craftItem) parts.push(craftItem.label)
    const viewItem = PROP_VIEW_STYLE_OPTIONS.find((x) => x.id === pt.viewStyle)
    if (viewItem) parts.push(viewItem.label)
  } else if (opts.kind === 'costume' && opts.costumeTuning) {
    const ct = opts.costumeTuning
    const presetItem = COSTUME_V2_QUICK_PRESETS.find((x) => x.id === ct.preset)
    if (presetItem) parts.push(presetItem.label)
    const silItem = COSTUME_SILHOUETTE_OPTIONS.find((x) => x.id === ct.silhouette)
    if (silItem) parts.push(silItem.plain)
    if (ct.colorNote) {
      parts.push(ct.colorNote)
    } else if (ct.primaryColor || ct.secondaryColor) {
      parts.push([ct.primaryColor, ct.secondaryColor ? `配${ct.secondaryColor}` : ''].filter(Boolean).join(''))
    }
    const fabItem = COSTUME_FABRIC_OPTIONS.find((x) => x.id === ct.fabric)
    if (fabItem) parts.push(fabItem.plain)
    const collarItem = COSTUME_COLLAR_OPTIONS.find((x) => x.id === ct.collar)
    if (collarItem) parts.push(collarItem.plain)
    const sleeveItem = COSTUME_SLEEVE_OPTIONS.find((x) => x.id === ct.sleeve)
    if (sleeveItem) parts.push(sleeveItem.plain)
    const hemItem = COSTUME_HEM_OPTIONS.find((x) => x.id === ct.hem)
    if (hemItem) parts.push(hemItem.plain)
  }

  if (opts.annotationCount > 0) parts.push(`叠加 ${opts.annotationCount} 处局部标注`)
  if (opts.hasMask) parts.push('叠加画笔局部重绘')

  const strengthText =
    opts.structureStrength === 'strong'
      ? '强锁定原结构'
      : opts.structureStrength === 'creative'
        ? '允许大幅重塑'
        : '保持主体结构不变'

  if (parts.length === 0) {
    return `点选右侧可视化预设或左侧标注，实时预览精修效果（当前：${strengthText}）`
  }
  return `即将生效：${parts.join(' · ')} · ${strengthText}`
}

export function formatAnnotationCoordSummary(ann: AssetAnnotation): string {
  if (ann.kind === 'box') {
    const x1 = Math.round(ann.x * 100)
    const y1 = Math.round(ann.y * 100)
    const x2 = Math.min(100, Math.round((ann.x + ann.w) * 100))
    const y2 = Math.min(100, Math.round((ann.y + ann.h) * 100))
    return `框选 X:${x1}%–${x2}% · Y:${y1}%–${y2}%`
  }
  const px = Math.round(ann.x * 100)
  const py = Math.round(ann.y * 100)
  return `图钉 X:${px}% · Y:${py}%`
}

export type ProxyErrBody = {
  ok?: boolean
  message?: string
  error?: string
  kind?: string
  code?: string
}

export function formatAssetRefineError(body: ProxyErrBody | null, status: number): string {
  const base = String(body?.message || body?.error || '').trim()
  if (body?.kind === 'billing' || status === 402) {
    if (body?.code === 'user_insufficient_credits') {
      return `${base || '平台积分不足'}（请到「账号与充值」页充值）`
    }
    if (body?.code === 'upstream_apimart_balance') {
      return `${base || '上游渠道余额不足'}（请联系管理员）`
    }
    return base || '余额不足，无法完成素材精修'
  }
  if (body?.kind === 'auth' || status === 401) {
    if (body?.code === 'login_required') return `${base || '需要登录'}（请先在「账号与充值」页登录）`
    if (body?.code === 'email_unverified') return `${base || '邮箱未验证'}（请先完成邮箱验证）`
    return base || '鉴权失败，请检查登录状态或渠道密钥'
  }
  if (status === 404) {
    return base || '精修接口尚未挂载（POST /api/asset/refine），请联系集成方合流路由'
  }
  return base || `素材精修请求失败（HTTP ${status}）`
}
