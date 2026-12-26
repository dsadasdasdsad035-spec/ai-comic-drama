/**
 * 角色面部真实感微调（P0+P1）：参数校验、去 AI 塑料感提示词拼装与中文特征摘要生成。
 *
 * 纯函数模块，零文件系统与网络 I/O，便于路由调用与专项回归测试。
 */

const MAX_CUSTOM_PROMPT_CHARS = 2000
const MAX_MASK_DATA_URL_BYTES = 30 * 1024 * 1024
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
    featherRadius,
  }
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
    (rawInput.blemishes.length === 0 || typeof rawInput.blemishes[0] === 'object')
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
