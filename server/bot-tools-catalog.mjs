/**
 * Bot 平台内置能力/工具清单聚合器（供 GET /api/bots/options 使用）。
 *
 * 聚合四个来源并按分类去重排序，任意单源失败时独立容错不拖垮整体响应：
 * 1. server-build/studio-tools.mjs（来自 server/studio-tools.ts 的平台读写、媒体生成、技能与知识库工具）
 * 2. server/studio-tool-bridge.mjs（桥接层内置 MCP/记忆/任务/跨会话/编排工具）
 * 3. server/dsh-plugins/bots-runtime/tool-registrations.mjs（dsh 运行时编排、工件、记忆与任务工具）
 * 4. Blender 专家工具（独立分类 "Blender 专家"，便于按需勾选）
 */
import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { BRIDGE_EXTRA_BOT_TOOLS } from './studio-tool-bridge.mjs'
import { registerOrchestrationTools } from './dsh-plugins/bots-runtime/tool-registrations.mjs'

export const BOT_TOOL_CATEGORY_ORDER = [
  '分镜与画布',
  '素材库',
  '媒体生成',
  '知识库',
  '技能与扩展',
  '编排与任务',
  '记忆与跨会话',
  'Blender 专家',
]

const ASSET_LIBRARY_TOOL_SET = new Set([
  'list_costume_assets',
  'generate_costume_asset',
  'try_on_costume',
  'list_music_assets',
  'generate_music',
  'generate_sfx',
  'extract_depth_or_dwpose',
  'search_vfx_action_packs',
  'search_prompt_cases',
  'analyze_video_prompt_lens',
  'list_project_voices',
  'bind_character_voice',
  'render_whitebox_previs',
  'generate_sculta_3d',
  'fetch_hot_trends',
])

const KNOWLEDGE_TOOL_SET = new Set([
  'list_knowledge_bases',
  'search_knowledge',
  'read_knowledge_doc',
])

const SKILL_EXT_TOOL_SET = new Set([
  'read_skill',
  'read_skill_text',
  'read_skill_file',
  'list_installed_skills',
  'list_experts',
  'list_mcp_tools',
  'call_mcp_tool',
  'bot_attach_mcp',
  'bot_attach_skill',
])

const MEMORY_CHAT_TOOL_SET = new Set([
  'bot_memory_read',
  'bot_memory_append',
  'save_memory',
  'search_memory',
  'read_memory_topic',
  'forget_memory',
  'list_bot_chats',
  'read_bot_chat',
])

const ORCHESTRATION_TASK_TOOL_SET = new Set([
  'ask_owner',
  'delegate_to_bot',
  'run_bot_dag',
  'create_artifact',
  'list_my_items',
  'create_item',
  'update_item_status',
  'comment_item',
  'reply_to_bot',
  'start_bot_job',
  'get_bot_job',
  'cancel_bot_job',
])

export const BLENDER_EXPERT_TOOLS = [
  {
    id: 'blender_run',
    name: 'blender_run',
    description: '在 Blender 专家会话中运行脚本或批处理渲染任务',
    category: 'Blender 专家',
  },
  {
    id: 'blender_py',
    name: 'blender_py',
    description: '在 Blender 场景内执行 Python（bpy）代码以建模、调灯光或控制相机',
    category: 'Blender 专家',
  },
  {
    id: 'blender_inspect',
    name: 'blender_inspect',
    description: '检视当前 Blender 场景中的物体、材质、相机与层级结构',
    category: 'Blender 专家',
  },
  {
    id: 'blender_op',
    name: 'blender_op',
    description: '调用 Blender 内置算子（bpy.ops）对场景对象执行建模与变换操作',
    category: 'Blender 专家',
  },
  {
    id: 'blender_see',
    name: 'blender_see',
    description: '从指定视角渲染或截取 Blender 视口画面供视觉检查',
    category: 'Blender 专家',
  },
  {
    id: 'blender_session',
    name: 'blender_session',
    description: '管理 Blender 常驻会话（启动、重置、状态查询或关闭）',
    category: 'Blender 专家',
  },
]

export function categorizeBotTool(toolId = '') {
  const id = String(toolId || '').trim()
  if (!id) return '分镜与画布'
  if (id.startsWith('blender_')) return 'Blender 专家'
  if (ASSET_LIBRARY_TOOL_SET.has(id)) return '素材库'
  if (id.startsWith('generate_')) return '媒体生成'
  if (KNOWLEDGE_TOOL_SET.has(id)) return '知识库'
  if (SKILL_EXT_TOOL_SET.has(id)) return '技能与扩展'
  if (MEMORY_CHAT_TOOL_SET.has(id)) return '记忆与跨会话'
  if (ORCHESTRATION_TASK_TOOL_SET.has(id)) return '编排与任务'
  return '分镜与画布'
}

function cleanDescription(raw = '') {
  return String(raw || '')
    .replace(/\s+/g, ' ')
    .trim()
}

function addToolEntry(map, raw, fallbackCategory) {
  const id = String(raw?.id || raw?.name || '').trim()
  if (!id) return
  const name = String(raw?.name || id).trim() || id
  const description = cleanDescription(raw?.description || '')
  const category = String(raw?.category || '').trim() || fallbackCategory || categorizeBotTool(id)

  const existing = map.get(id)
  if (!existing) {
    map.set(id, { id, name, description, category })
    return
  }
  // 去重时优先保留更完整的 description
  if (!existing.description && description) {
    existing.description = description
  } else if (description.length > existing.description.length) {
    existing.description = description
  }
}

/**
 * 聚合全部内置平台工具、编排/记忆工具及 Blender 专家工具。
 * @param {string} rootDir 仓库根目录（用于定位 server-build/studio-tools.mjs）
 * @returns {Promise<Array<{ id: string; name: string; description: string; category: string }>>}
 */
export async function listBotPlatformTools(rootDir = process.cwd()) {
  const byId = new Map()

  // 1. 分镜与画布 / 媒体生成 / 知识库 / 技能（来自 server/studio-tools.ts 编译产物）
  try {
    const bundlePath = path.join(rootDir, 'server-build', 'studio-tools.mjs')
    if (fs.existsSync(bundlePath)) {
      const mod = await import(pathToFileURL(bundlePath).href)
      if (typeof mod?.createBuiltinPlatformTools === 'function') {
        const platformTools = mod.createBuiltinPlatformTools({ projectId: '', sessionId: '' }) || []
        for (const t of platformTools) addToolEntry(byId, t)
      }
      if (typeof mod?.createPiNativeToolSet === 'function') {
        const piSet = mod.createPiNativeToolSet({ expertAllowlist: () => [] })
        const piTools = piSet?.byName && typeof piSet.byName.values === 'function' ? [...piSet.byName.values()] : []
        for (const t of piTools) addToolEntry(byId, t)
      }
      if (typeof mod?.createKnowledgeTools === 'function') {
        const kbTools = mod.createKnowledgeTools({ sessionId: '' }) || []
        for (const t of kbTools) addToolEntry(byId, t, '知识库')
      }
    }
  } catch {
    /* 单源容错：studio-tools 不可用时不拖垮 /api/bots/options */
  }

  // 2. 桥接层内置工具（来自 server/studio-tool-bridge.mjs）
  try {
    if (Array.isArray(BRIDGE_EXTRA_BOT_TOOLS)) {
      for (const t of BRIDGE_EXTRA_BOT_TOOLS) addToolEntry(byId, t)
    }
  } catch {
    /* 单源容错 */
  }

  // 3. 编排与任务 / 记忆与跨会话（来自 server/dsh-plugins/bots-runtime/tool-registrations.mjs）
  try {
    const collected = []
    const collectorCtx = {
      tools: {
        register(def) {
          if (def && typeof def === 'object') collected.push(def)
        },
      },
    }
    registerOrchestrationTools(collectorCtx, null, {})
    for (const t of collected) addToolEntry(byId, t)
  } catch {
    /* 单源容错 */
  }

  // 4. Blender 专家工具（独立分类，便于按需勾选）
  try {
    for (const t of BLENDER_EXPERT_TOOLS) addToolEntry(byId, t, 'Blender 专家')
  } catch {
    /* 单源容错 */
  }

  const orderIndex = (cat) => {
    const idx = BOT_TOOL_CATEGORY_ORDER.indexOf(cat)
    return idx >= 0 ? idx : BOT_TOOL_CATEGORY_ORDER.length
  }

  return [...byId.values()].sort((a, b) => {
    const catDiff = orderIndex(a.category) - orderIndex(b.category)
    if (catDiff !== 0) return catDiff
    return a.id.localeCompare(b.id)
  })
}
