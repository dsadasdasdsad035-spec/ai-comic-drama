import type { AppSettings, DesignKind, DesignSheet } from '../api'

export type AssetRefineMode = 'annotate' | 'inpaint' | 'preset'
export type AnnotationTool = 'pin' | 'box'
export type BrushTool = 'brush' | 'eraser'
export type CompareViewMode = 'curtain' | 'before' | 'after'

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
  assetKind: DesignKind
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

export type AssetRefineModalProps = {
  open: boolean
  design: DesignSheet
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

export const ANNOTATION_QUICK_HINTS: Record<DesignKind, string[]> = {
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
}

export const INPAINT_QUICK_HINTS: Record<DesignKind, string[]> = {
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
