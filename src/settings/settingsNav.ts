/** 设置页信息架构（v4 扁平化：5 个一级分组 + 锚点直达 + 跨分组全局搜索） */

export type SettingsHub = 'models' | 'media' | 'extensions' | 'knowledge' | 'data'

export type SettingsAnchor =
  | 'providers'
  | 'routing'
  | 'models'
  | 'voices'
  | 'lipsync'
  | 'stock'
  | 'agent'
  | 'creative'
  | 'skills'
  | 'mcp'
  | 'experts'
  | 'knowledge'
  | 'pricing'
  | 'data'

export type SettingsLegacySection = SettingsAnchor | 'billing'

export type SettingsPane = SettingsLegacySection

/** 深链与历史 API 仍使用 legacy section id */
export type SettingsInitialSection = SettingsLegacySection

export type SettingsHubIcon = 'Cpu' | 'Clapperboard' | 'Blocks' | 'Database' | 'HardDrive'

export const ALL_LEGACY_SECTIONS: SettingsLegacySection[] = [
  'providers',
  'models',
  'routing',
  'agent',
  'creative',
  'stock',
  'pricing',
  'billing',
  'lipsync',
  'voices',
  'skills',
  'experts',
  'mcp',
  'knowledge',
  'data',
]

export const LEGACY_SECTION_TO_NAV: Record<
  SettingsLegacySection,
  { hub: SettingsHub; anchor: SettingsAnchor; pane: SettingsAnchor }
> = {
  // 1. 模型与渠道
  providers: { hub: 'models', anchor: 'providers', pane: 'providers' },
  routing: { hub: 'models', anchor: 'routing', pane: 'routing' },
  models: { hub: 'models', anchor: 'models', pane: 'models' },
  // 2. 创作与媒体
  voices: { hub: 'media', anchor: 'voices', pane: 'voices' },
  lipsync: { hub: 'media', anchor: 'lipsync', pane: 'lipsync' },
  stock: { hub: 'media', anchor: 'stock', pane: 'stock' },
  // 3. AI 与扩展
  agent: { hub: 'extensions', anchor: 'agent', pane: 'agent' },
  creative: { hub: 'extensions', anchor: 'creative', pane: 'creative' },
  skills: { hub: 'extensions', anchor: 'skills', pane: 'skills' },
  mcp: { hub: 'extensions', anchor: 'mcp', pane: 'mcp' },
  experts: { hub: 'extensions', anchor: 'experts', pane: 'experts' },
  // 4. 知识库连接
  knowledge: { hub: 'knowledge', anchor: 'knowledge', pane: 'knowledge' },
  // 5. 费用与数据
  pricing: { hub: 'data', anchor: 'pricing', pane: 'pricing' },
  // 账户与充值已提升为顶层「账户」视图；旧深链继续落到估算单价区块
  billing: { hub: 'data', anchor: 'pricing', pane: 'pricing' },
  data: { hub: 'data', anchor: 'data', pane: 'data' },
}

export const HUB_NAV: {
  id: SettingsHub
  label: string
  icon: SettingsHubIcon
  anchors: SettingsAnchor[]
}[] = [
  { id: 'models', label: '模型与渠道', icon: 'Cpu', anchors: ['providers', 'routing', 'models'] },
  { id: 'media', label: '创作与媒体', icon: 'Clapperboard', anchors: ['voices', 'lipsync', 'stock'] },
  { id: 'extensions', label: 'AI 与扩展', icon: 'Blocks', anchors: ['agent', 'creative', 'skills', 'mcp', 'experts'] },
  { id: 'knowledge', label: '知识库连接', icon: 'Database', anchors: ['knowledge'] },
  { id: 'data', label: '费用与数据', icon: 'HardDrive', anchors: ['pricing', 'data'] },
]

export const HUB_COPY: Record<SettingsHub, { title: string; subtitle: string }> = {
  models: {
    title: '模型与渠道',
    subtitle: '渠道 API Key、各环节默认模型路由与模型库同步',
  },
  media: {
    title: '创作与媒体',
    subtitle: '配音音色、口型同步、平台链接下载与在线图库',
  },
  extensions: {
    title: 'AI 与扩展',
    subtitle: 'Agent 限制、创意助手、技能管理、MCP 服务与创意专家',
  },
  knowledge: {
    title: '知识库连接',
    subtitle: '外部/内置文档知识服务地址、开关与连通性检测',
  },
  data: {
    title: '费用与数据',
    subtitle: '本地估算单价、数据库路径与项目清理危险区',
  },
}

/** 兼容旧版路由/参数（含历史 hub 名称与已移除的 overview） */
const EXTRA_LEGACY_ALIASES: Record<string, { hub: SettingsHub; anchor: SettingsAnchor }> = {
  connections: { hub: 'models', anchor: 'providers' },
  pipeline: { hub: 'models', anchor: 'routing' },
  overview: { hub: 'extensions', anchor: 'agent' },
  extensions: { hub: 'extensions', anchor: 'agent' },
  media: { hub: 'media', anchor: 'voices' },
}

export function resolveLegacySection(
  raw?: string | null,
): { hub: SettingsHub; anchor: SettingsAnchor; isSkillsMarket?: boolean } | null {
  const key = String(raw || '')
    .trim()
    .toLowerCase()
  if (!key) return null
  if (key in LEGACY_SECTION_TO_NAV) {
    const nav = LEGACY_SECTION_TO_NAV[key as SettingsLegacySection]
    return {
      hub: nav.hub,
      anchor: nav.anchor,
      isSkillsMarket: key === 'skills',
    }
  }
  if (key in EXTRA_LEGACY_ALIASES) {
    return EXTRA_LEGACY_ALIASES[key]
  }
  return null
}

/** 从 URL hash 或 search 参数提取旧深链参数（如 ?section=mcp / ?pane=voices / ?tab=routing / #...） */
export function readSettingsDeepLinkFromLocation(): string | null {
  if (typeof window === 'undefined') return null
  const tryParams = (qs: string): string | null => {
    if (!qs) return null
    const sp = new URLSearchParams(qs)
    for (const k of ['section', 'pane', 'tab', 'anchor']) {
      const v = sp.get(k)
      if (v) return v
    }
    return null
  }
  const hash = window.location.hash || ''
  const qIdx = hash.indexOf('?')
  if (qIdx >= 0) {
    const fromHashQuery = tryParams(hash.slice(qIdx + 1))
    if (fromHashQuery) return fromHashQuery
  }
  const cleanHashPath = qIdx >= 0 ? hash.slice(0, qIdx) : hash
  const matchSub = cleanHashPath.match(/\/settings\/([^/?#]+)/i)
  if (matchSub?.[1]) return decodeURIComponent(matchSub[1])
  if (window.location.search) {
    const fromSearch = tryParams(window.location.search.slice(1))
    if (fromSearch) return fromSearch
  }
  return null
}

export function hubDefaultAnchor(hub: SettingsHub): SettingsAnchor {
  return HUB_NAV.find((h) => h.id === hub)?.anchors[0] ?? 'providers'
}

export function assertLegacySectionNavCoverage(): void {
  for (const id of ALL_LEGACY_SECTIONS) {
    if (!LEGACY_SECTION_TO_NAV[id]) {
      throw new Error(`LEGACY_SECTION_TO_NAV 缺少 ${id}`)
    }
  }
}

assertLegacySectionNavCoverage()

/* ---------------------------------------------------------------- 全局设置搜索索引 */

export type SettingsSearchEntry = {
  /** 目标 DOM 元素 id（用于平滑滚动与 1.5s 脉冲高亮） */
  targetId: string
  hub: SettingsHub
  hubLabel: string
  anchor: SettingsAnchor
  sectionLabel: string
  title: string
  subtitle: string
  keywords: string[]
}

export const SETTINGS_SEARCH_INDEX: SettingsSearchEntry[] = [
  // 1. 模型与渠道
  {
    targetId: 'providers',
    hub: 'models',
    hubLabel: '模型与渠道',
    anchor: 'providers',
    sectionLabel: '渠道与 API Key',
    title: '渠道与 API Key 管理',
    subtitle: '配置 APIMart、字节方舟、DeepSeek、MiniMax、ElevenLabs、OpenAI 等渠道密钥与连通测试',
    keywords: ['渠道', 'provider', 'api', 'key', '密钥', 'apimart', 'ark', '方舟', 'deepseek', 'minimax', 'elevenlabs', 'openai', 'base url', '余额', '测试'],
  },
  {
    targetId: 'routing',
    hub: 'models',
    hubLabel: '模型与渠道',
    anchor: 'routing',
    sectionLabel: '默认模型路由',
    title: '各能力默认模型路由',
    subtitle: '配置文本、视觉、生图、角色三视图、视频出片、配音与音乐的默认渠道与模型',
    keywords: ['路由', 'routing', '默认模型', '模型路由', '文本', '视觉', '图像', '三视图', '视频', '音频', '音乐', '管线'],
  },
  {
    targetId: 'row-routing-text',
    hub: 'models',
    hubLabel: '模型与渠道',
    anchor: 'routing',
    sectionLabel: '默认模型路由',
    title: '默认文本模型（常规 / 高质量）',
    subtitle: '拆镜、拆角色、提示词与批量文本生成的默认模型',
    keywords: ['文本', 'text', 'textpro', 'llm', '拆镜', '拆角色'],
  },
  {
    targetId: 'row-routing-image',
    hub: 'models',
    hubLabel: '模型与渠道',
    anchor: 'routing',
    sectionLabel: '默认模型路由',
    title: '默认图像模型（出画面 / 三视图）',
    subtitle: '画布出图与角色三视图默认生图模型',
    keywords: ['图像', '生图', 'image', 'view', '三视图', 'seedream', '出画面'],
  },
  {
    targetId: 'row-routing-video',
    hub: 'models',
    hubLabel: '模型与渠道',
    anchor: 'routing',
    sectionLabel: '默认模型路由',
    title: '默认视频模型（首帧 / 多参考图）',
    subtitle: '图生视频、多参考图与参考视频默认模型（Seedance 等）',
    keywords: ['视频', 'video', 'videoref', 'seedance', '出片', '首帧', '参考视频'],
  },
  {
    targetId: 'row-routing-audio',
    hub: 'models',
    hubLabel: '模型与渠道',
    anchor: 'routing',
    sectionLabel: '默认模型路由',
    title: '默认音频与音乐模型',
    subtitle: '台词配音与画布音乐素材默认模型',
    keywords: ['音频', '配音', 'tts', 'audio', 'music', '音乐', '语音'],
  },
  {
    targetId: 'row-stage-defaults',
    hub: 'models',
    hubLabel: '模型与渠道',
    anchor: 'routing',
    sectionLabel: '默认模型路由',
    title: '生成环节默认与输出上限（max_tokens）',
    subtitle: '按角色、拆镜、提示词、白模 3D 代码、视觉、创意助手细调默认模型与输出上限',
    keywords: ['环节', 'stage', 'max_tokens', '输出上限', '白模', '3d', 'scenecode', '创意助手'],
  },
  {
    targetId: 'models',
    hub: 'models',
    hubLabel: '模型与渠道',
    anchor: 'models',
    sectionLabel: '模型库同步',
    title: '模型库管理与目录同步',
    subtitle: '同步 APIMart 模型目录、手动添加模型、编辑能力标签与视频参考任务类型',
    keywords: ['模型库', 'models', '同步', '目录', 'catalog', '手动添加', '能力标签', '视频参考', 'videoRefTaskType'],
  },

  // 2. 创作与媒体
  {
    targetId: 'voices',
    hub: 'media',
    hubLabel: '创作与媒体',
    anchor: 'voices',
    sectionLabel: '配音音色',
    title: '配音音色与试听管理',
    subtitle: '切换音频模型、刷新渠道音色目录、试听及添加自定义 voice_id',
    keywords: ['音色', 'voices', '配音', 'tts', 'voice_id', '试听', '自定义音色', '克隆', 'elevenlabs', 'minimax'],
  },
  {
    targetId: 'lipsync',
    hub: 'media',
    hubLabel: '创作与媒体',
    anchor: 'lipsync',
    sectionLabel: '口型同步',
    title: '口型同步（Sync Labs）',
    subtitle: '配置口型同步 Provider、Base URL、API Key 与每秒成本估算',
    keywords: ['口型', 'lipsync', '口型同步', 'sync labs', 'sync.so', 'api key', '说话人'],
  },
  {
    targetId: 'row-lipsync-key',
    hub: 'media',
    hubLabel: '创作与媒体',
    anchor: 'lipsync',
    sectionLabel: '口型同步',
    title: '口型同步 API Key',
    subtitle: 'Sync Labs API Key（留空沿用环境变量 SYNC_LABS_API_KEY）',
    keywords: ['口型', 'key', 'sync_labs_api_key', '密钥'],
  },
  {
    targetId: 'stock',
    hub: 'media',
    hubLabel: '创作与媒体',
    anchor: 'stock',
    sectionLabel: '素材库接入',
    title: '素材库接入与平台链接下载',
    subtitle: '配置 yt-dlp、DTK 视频下载服务与 Pexels / Pixabay / Unsplash 等在线图库',
    keywords: ['素材', '素材库', 'stock', '图库', '下载', 'yt-dlp', 'dtk', '抖音', 'b站', 'tiktok', 'pexels', 'pixabay', 'unsplash', 'openverse', 'coverr', 'mixkit', 'vjshi', 'cookies'],
  },
  {
    targetId: 'row-stock-ytdlp',
    hub: 'media',
    hubLabel: '创作与媒体',
    anchor: 'stock',
    sectionLabel: '素材库接入',
    title: 'yt-dlp 平台链接下载与 Cookies',
    subtitle: '配置 yt-dlp 路径、启用开关及浏览器 cookies 来源',
    keywords: ['yt-dlp', 'ytdlp', 'cookies', 'chrome', 'safari', '链接下载', '抖音', 'b站'],
  },
  {
    targetId: 'row-stock-dtk',
    hub: 'media',
    hubLabel: '创作与媒体',
    anchor: 'stock',
    sectionLabel: '素材库接入',
    title: 'DTK 独立解析下载服务',
    subtitle: '配置 DTK 服务地址、API Key、启用状态与适配器连通检测',
    keywords: ['dtk', '解析', '下载', 'key', '适配器'],
  },
  {
    targetId: 'row-stock-providers',
    hub: 'media',
    hubLabel: '创作与媒体',
    anchor: 'stock',
    sectionLabel: '素材库接入',
    title: '公开在线图库（Pexels / Pixabay / Unsplash 等）',
    subtitle: '开关各在线图库来源、配置 API Key 与 Base URL',
    keywords: ['图库', 'pexels', 'pixabay', 'openverse', 'unsplash', 'coverr', 'mixkit', 'vjshi', '光厂', 'key'],
  },

  // 3. AI 与扩展
  {
    targetId: 'agent',
    hub: 'extensions',
    hubLabel: 'AI 与扩展',
    anchor: 'agent',
    sectionLabel: 'Agent 限制',
    title: 'Agent 运行上限与宿主权限',
    subtitle: '配置聊天总运行时长、白模工作台宿主权限（full_host / restricted）及兼容 Key',
    keywords: ['agent', '限制', '超时', '时长', '宿主', '沙箱', 'blender', 'full_host', 'restricted', '工具能力'],
  },
  {
    targetId: 'row-agent-timeout',
    hub: 'extensions',
    hubLabel: 'AI 与扩展',
    anchor: 'agent',
    sectionLabel: 'Agent 限制',
    title: 'Agent 总运行时长（秒）',
    subtitle: '所有聊天与白模工作台单轮运行总时长上限',
    keywords: ['时长', '超时', 'timeout', 'seconds', 'agent'],
  },
  {
    targetId: 'row-agent-host-mode',
    hub: 'extensions',
    hubLabel: 'AI 与扩展',
    anchor: 'agent',
    sectionLabel: 'Agent 限制',
    title: '白模工作台 Agent 宿主权限',
    subtitle: '切换 full_host（沙箱 bash/文件）与 restricted（仅 set_scene_code）',
    keywords: ['宿主', '权限', 'full_host', 'restricted', '沙箱', '白模'],
  },
  {
    targetId: 'row-agent-legacy-key',
    hub: 'extensions',
    hubLabel: 'AI 与扩展',
    anchor: 'agent',
    sectionLabel: 'Agent 限制',
    title: 'ARK API Key（旧兼容字段）',
    subtitle: '历史兼容字段，留空沿用 ~/.canghe-skills/.env',
    keywords: ['ark', 'key', '兼容', 'api key'],
  },
  {
    targetId: 'creative',
    hub: 'extensions',
    hubLabel: 'AI 与扩展',
    anchor: 'creative',
    sectionLabel: '创意助手',
    title: '创意助手与视频反推工具（rea-video）',
    subtitle: '创意会话快捷配置入口、rea-video 可执行文件路径、反推档位与视觉模型复核开关',
    keywords: ['创意', 'creative', '助手', '反推', 'rea-video', '档位', 'vlm', '视觉复核', '提示词案例'],
  },
  {
    targetId: 'row-creative-reverse-bin',
    hub: 'extensions',
    hubLabel: 'AI 与扩展',
    anchor: 'creative',
    sectionLabel: '创意助手',
    title: '反推工具 rea-video 路径与检测',
    subtitle: '配置 rea-video 可执行文件路径并检测可用性',
    keywords: ['rea-video', '反推', '路径', '检测', 'cli'],
  },
  {
    targetId: 'skills',
    hub: 'extensions',
    hubLabel: 'AI 与扩展',
    anchor: 'skills',
    sectionLabel: '技能管理',
    title: '技能管理（SkillHub 市场 / 已安装）',
    subtitle: '浏览安装 SkillHub Agent 技能包、上传 zip 包及编辑已安装技能覆盖',
    keywords: ['技能', 'skills', 'skillhub', '市场', '已安装', 'zip', 'agent包', '覆盖'],
  },
  {
    targetId: 'mcp',
    hub: 'extensions',
    hubLabel: 'AI 与扩展',
    anchor: 'mcp',
    sectionLabel: 'MCP 服务',
    title: 'MCP 服务市场与凭据管理',
    subtitle: '从市场添加 MCP 服务、配置认证凭据并接入创意聊天循环',
    keywords: ['mcp', '服务', '市场', '凭据', '工具', '创意聊天', 'http', 'bearer', 'github'],
  },
  {
    targetId: 'experts',
    hub: 'extensions',
    hubLabel: 'AI 与扩展',
    anchor: 'experts',
    sectionLabel: '创意专家',
    title: '创意专家 / 自定义 Bot 管理',
    subtitle: '编辑 Soul、专属模型、默认知识库、技能与工具白名单，支持 JSON / zip 导入导出',
    keywords: ['专家', 'experts', 'bot', 'bots', 'soul', '模板', '白名单', '导入', '导出'],
  },

  // 4. 知识库连接
  {
    targetId: 'knowledge',
    hub: 'knowledge',
    hubLabel: '知识库连接',
    anchor: 'knowledge',
    sectionLabel: '知识库连接',
    title: '知识库连接与连通性检测',
    subtitle: '配置 AnythingLLM 服务地址、启用开关、上游对话模型、API Key 与连接测试',
    keywords: ['知识库', 'knowledge', 'anythingllm', '服务地址', '连通性', '检测', '测试', 'key', '上游模型', 'embedder'],
  },
  {
    targetId: 'row-knowledge-url',
    hub: 'knowledge',
    hubLabel: '知识库连接',
    anchor: 'knowledge',
    sectionLabel: '知识库连接',
    title: '知识库服务地址与开关',
    subtitle: '查看内置状态或配置外部 AnythingLLM 地址（不带 /api）',
    keywords: ['知识库', '地址', 'url', '端口', '开关', '内置'],
  },
  {
    targetId: 'row-knowledge-key',
    hub: 'knowledge',
    hubLabel: '知识库连接',
    anchor: 'knowledge',
    sectionLabel: '知识库连接',
    title: '知识库 API Key 与清除',
    subtitle: '配置或清除服务端保存的知识库 API Key',
    keywords: ['知识库', 'key', 'api key', '清除', '密钥'],
  },

  // 5. 费用与数据
  {
    targetId: 'pricing',
    hub: 'data',
    hubLabel: '费用与数据',
    anchor: 'pricing',
    sectionLabel: '本地估算单价',
    title: '本地估算单价（图片 / 视频 / 配音）',
    subtitle: '设置图片每张、视频 480p/720p 每秒及配音每次的本地预估单价',
    keywords: ['费用', '计价', '单价', 'pricing', 'billing', '成本', '估算', '图片', '视频', '480p', '720p', '配音'],
  },
  {
    targetId: 'data',
    hub: 'data',
    hubLabel: '费用与数据',
    anchor: 'data',
    sectionLabel: '数据库路径',
    title: '存储目录与 SQLite 数据库路径',
    subtitle: '查看并复制本机项目库目录与 storyboard.sqlite 文件路径',
    keywords: ['数据', 'data', '数据库', 'sqlite', '路径', '存储目录', '备份'],
  },
  {
    targetId: 'row-data-cleanup',
    hub: 'data',
    hubLabel: '费用与数据',
    anchor: 'data',
    sectionLabel: '项目清理（危险区）',
    title: '项目清理与释放磁盘空间',
    subtitle: '勾选闲置项目并永久删除其关联媒体，释放本地磁盘空间',
    keywords: ['清理', '删除', '项目清理', '危险区', '释放空间', '磁盘', '媒体', 'cleanup', 'delete'],
  },
]

export function searchSettingsEntries(
  query: string,
  extraEntries: SettingsSearchEntry[] = [],
): SettingsSearchEntry[] {
  const q = query.trim().toLowerCase()
  if (!q) return []
  const tokens = q.split(/\s+/).filter(Boolean)
  const pool = [...SETTINGS_SEARCH_INDEX, ...extraEntries]
  const scored: { entry: SettingsSearchEntry; score: number }[] = []

  for (const entry of pool) {
    const title = entry.title.toLowerCase()
    const section = entry.sectionLabel.toLowerCase()
    const hub = entry.hubLabel.toLowerCase()
    const sub = entry.subtitle.toLowerCase()
    const kws = entry.keywords.join(' ').toLowerCase()
    const full = `${hub} ${section} ${title} ${sub} ${kws}`

    if (!tokens.every((t) => full.includes(t))) continue

    let score = 0
    for (const t of tokens) {
      if (title.includes(t)) score += 10
      else if (section.includes(t)) score += 8
      else if (kws.includes(t)) score += 6
      else if (hub.includes(t)) score += 4
      else if (sub.includes(t)) score += 2
    }
    scored.push({ entry, score })
  }

  scored.sort((a, b) => b.score - a.score)
  return scored.slice(0, 12).map((x) => x.entry)
}
