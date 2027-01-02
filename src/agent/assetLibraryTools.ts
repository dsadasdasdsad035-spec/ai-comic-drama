import { z } from 'zod'
import { defineTool, type ToolDef } from './tool'
import { listMedia, patchProject, type ProjectData } from '../api'
import { readCharacters, toProject, type ProjectChar } from '../charMap'

/**
 * 素材库扩展工具集（15 个，Studio 创意会话 & Bot 协作共享）。
 *
 * 所有工具均直接复用现有后端 HTTP API，通过相对路径 `/api/...` + `credentials: 'include'`
 * 发起请求：浏览器侧自动携带登录 Cookie，Node 桥接侧由 `studio-tool-bridge.mjs` 的
 * `installFetchShim` 自动透传当前用户 `sb_session` Cookie，严格经过统一 billing guard，
 * 绝不绕过计费。
 */

export type AssetLibraryToolDeps = {
  /** 当前项目名；空串表示未选项目 */
  projectName: () => string
  /** 当前集号 */
  epNo: () => number
  /** 加载当前项目快照 */
  load: () => Promise<ProjectData>
  /** 更新本地项目快照 */
  setSnapshot: (p: ProjectData) => void
  /** 项目数据变更回调 */
  onChanged?: () => void
  /** 角色写回通道（缺省回退 patchProject） */
  commitCharacters?: (next: ProjectChar[]) => void | Promise<void>
}

export const ASSET_LIBRARY_READ_TOOL_NAMES = [
  'list_costume_assets',
  'list_music_assets',
  'search_vfx_action_packs',
  'search_prompt_cases',
  'list_project_voices',
  'fetch_hot_trends',
] as const

export const ASSET_LIBRARY_ACTION_TOOL_NAMES = [
  'generate_costume_asset',
  'try_on_costume',
  'generate_music',
  'generate_sfx',
  'extract_depth_or_dwpose',
  'analyze_video_prompt_lens',
  'bind_character_voice',
  'render_whitebox_previs',
  'generate_sculta_3d',
] as const

export const ASSET_LIBRARY_ALL_TOOL_NAMES = [
  ...ASSET_LIBRARY_READ_TOOL_NAMES,
  ...ASSET_LIBRARY_ACTION_TOOL_NAMES,
] as const

const NO_PROJECT = '请先选择项目或通过 project 参数指定项目名；可用 list_projects 查看已有项目'

function resolveProject(deps: AssetLibraryToolDeps, override?: string): string {
  return String(override ?? deps.projectName() ?? '').trim()
}

async function apiJsonFetch<T = Record<string, unknown>>(
  url: string,
  init: { method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'; body?: unknown; timeoutMs?: number } = {},
): Promise<{ ok: true; status: number; data: T } | { ok: false; status: number; error: string; code?: string }> {
  const method = init.method || 'GET'
  const headers: Record<string, string> = {}
  let body: string | undefined
  if (init.body !== undefined) {
    headers['Content-Type'] = 'application/json'
    body = JSON.stringify(init.body)
  }
  const signal =
    init.timeoutMs && typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
      ? AbortSignal.timeout(init.timeoutMs)
      : undefined
  let res: Response
  try {
    res = await fetch(url, {
      method,
      credentials: 'include',
      headers,
      ...(signal ? { signal } : {}),
      ...(body !== undefined ? { body } : {}),
    })
  } catch (e) {
    return { ok: false, status: 0, error: `请求 ${url} 失败：${(e as Error)?.message || String(e)}` }
  }
  const raw = await res.text()
  let parsed: Record<string, unknown> = {}
  if (raw) {
    try {
      parsed = JSON.parse(raw) as Record<string, unknown>
    } catch {
      parsed = { message: raw.slice(0, 300) }
    }
  }
  if (!res.ok || parsed.ok === false) {
    const msg =
      String(parsed.message || parsed.error || '').trim() ||
      `接口 ${url} 返回 HTTP ${res.status}`
    return {
      ok: false,
      status: res.status,
      error: msg,
      ...(typeof parsed.code === 'string' ? { code: parsed.code } : {}),
    }
  }
  return { ok: true, status: res.status, data: parsed as T }
}

// ---------------------------------------------------------------------------
// 1. 服装（3 个）：list_costume_assets / generate_costume_asset / try_on_costume
// ---------------------------------------------------------------------------

function createListCostumeAssetsTool(deps: AssetLibraryToolDeps): ToolDef {
  return defineTool({
    name: 'list_costume_assets',
    description:
      '查询当前项目的服装资产列表，支持按品类（top/bottom/dress/outerwear/set/accessory）、风格、版式或关键词筛选。',
    schema: z.object({
      project: z.string().optional().describe('项目名；省略则使用当前项目'),
      category: z
        .enum(['top', 'bottom', 'dress', 'outerwear', 'set', 'accessory'])
        .optional()
        .describe('服装品类过滤'),
      style: z.string().optional().describe('服装风格过滤，如 现代日常 / 古风汉服 / 赛博机能'),
      format: z
        .enum(['ghost_mannequin', 'turnaround', 'flat_lay', 'detail'])
        .optional()
        .describe('展示版式过滤'),
      q: z.string().optional().describe('名称或提示词关键词'),
    }),
    run: async ({ project, category, style, format, q }) => {
      const projectId = resolveProject(deps, project)
      if (!projectId) return { ok: false, error: NO_PROJECT }
      const sp = new URLSearchParams()
      if (category) sp.set('category', category)
      if (style) sp.set('style', style)
      if (format) sp.set('format', format)
      if (q) sp.set('q', q)
      const qs = sp.toString()
      const url = `/api/projects/${encodeURIComponent(projectId)}/costume-assets${qs ? `?${qs}` : ''}`
      const res = await apiJsonFetch<{ assets?: unknown[]; categories?: unknown[]; styles?: unknown[]; formats?: unknown[] }>(url)
      if (!res.ok) return res
      const assets = Array.isArray(res.data.assets) ? res.data.assets : []
      return {
        ok: true,
        project: projectId,
        count: assets.length,
        assets,
      }
    },
  })
}

function createGenerateCostumeAssetTool(deps: AssetLibraryToolDeps): ToolDef {
  return defineTool({
    name: 'generate_costume_asset',
    description:
      '【有成本】为项目生成服装设定图并入库（走统一计费守卫）。支持 6 大品类、7 类风格、4 种版式及 1K/2K/4K 分辨率。',
    schema: z.object({
      project: z.string().optional().describe('项目名；省略则使用当前项目'),
      name: z.string().min(1).describe('服装名称，例如 暗黑机能风冲锋衣'),
      prompt: z.string().min(1).describe('服装设计描述（版型、面料、配色、细节）'),
      category: z
        .enum(['top', 'bottom', 'dress', 'outerwear', 'set', 'accessory'])
        .optional()
        .describe('服装品类，默认 outerwear'),
      style: z.string().optional().describe('服装风格，如 现代日常 / 古风汉服 / 赛博机能'),
      format: z
        .enum(['ghost_mannequin', 'turnaround', 'flat_lay', 'detail'])
        .optional()
        .describe('出图版式，默认 ghost_mannequin（隐形人台）'),
      resolution: z.enum(['1K', '2K', '4K']).optional().describe('分辨率，默认 2K'),
      modelKey: z.string().optional().describe('可选指定生图模型 key'),
    }),
    run: async ({ project, name, prompt, category, style, format, resolution, modelKey }) => {
      const projectId = resolveProject(deps, project)
      if (!projectId) return { ok: false, error: NO_PROJECT }
      const url = `/api/projects/${encodeURIComponent(projectId)}/costume-assets`
      const res = await apiJsonFetch<{ asset?: Record<string, unknown> }>(url, {
        method: 'POST',
        body: {
          name,
          prompt,
          generate: true,
          ...(category ? { category } : {}),
          ...(style ? { style } : {}),
          ...(format ? { format } : {}),
          ...(resolution ? { resolution } : {}),
          ...(modelKey ? { modelKey } : {}),
        },
      })
      if (!res.ok) return res
      deps.onChanged?.()
      return {
        ok: true,
        project: projectId,
        asset: res.data.asset ?? res.data,
      }
    },
  })
}

function createTryOnCostumeTool(deps: AssetLibraryToolDeps): ToolDef {
  return defineTool({
    name: 'try_on_costume',
    description:
      '【有成本】为指定角色虚拟试穿项目中的某件服装（走统一计费守卫），并可选将试穿结果一键保存为角色换装造型参考图。',
    schema: z.object({
      project: z.string().optional().describe('项目名；省略则使用当前项目'),
      costumeId: z.string().min(1).describe('服装资产 ID（来自 list_costume_assets 或 generate_costume_asset）'),
      characterId: z.string().min(1).describe('试穿角色 ID'),
      characterImageUrl: z.string().optional().describe('可选：覆盖角色默认锚点图地址'),
      scope: z.enum(['upper', 'lower', 'full', 'accessory']).optional().describe('换装范围，默认按服装品类自动推断'),
      poseMode: z.enum(['keep_pose', 'full_body', 'half_body']).optional().describe('试穿姿态，默认 keep_pose'),
      resolution: z.enum(['1K', '2K', '4K']).optional().describe('分辨率，默认 2K'),
      modelKey: z.string().optional().describe('可选指定生图模型 key'),
      saveAsOutfit: z.boolean().optional().describe('true 时自动将试穿图保存为角色换装造型参考图'),
      outfitName: z.string().optional().describe('saveAsOutfit 为 true 时的造型名称'),
    }),
    run: async ({
      project,
      costumeId,
      characterId,
      characterImageUrl,
      scope,
      poseMode,
      resolution,
      modelKey,
      saveAsOutfit,
      outfitName,
    }) => {
      const projectId = resolveProject(deps, project)
      if (!projectId) return { ok: false, error: NO_PROJECT }
      const tryOnUrl = `/api/projects/${encodeURIComponent(projectId)}/costume-assets/${encodeURIComponent(costumeId)}/try-on`
      const tryOnRes = await apiJsonFetch<{
        imageUrl?: string
        record?: Record<string, unknown>
        asset?: Record<string, unknown>
      }>(tryOnUrl, {
        method: 'POST',
        body: {
          characterId,
          ...(characterImageUrl ? { characterImageUrl } : {}),
          ...(scope ? { scope } : {}),
          ...(poseMode ? { poseMode } : {}),
          ...(resolution ? { resolution } : {}),
          ...(modelKey ? { modelKey } : {}),
        },
      })
      if (!tryOnRes.ok) return tryOnRes

      let savedOutfit: Record<string, unknown> | undefined
      if (saveAsOutfit && tryOnRes.data.imageUrl) {
        const outfitUrl = `/api/projects/${encodeURIComponent(projectId)}/characters/${encodeURIComponent(characterId)}/outfits`
        const outfitRes = await apiJsonFetch<Record<string, unknown>>(outfitUrl, {
          method: 'POST',
          body: {
            name: outfitName || String(tryOnRes.data.asset?.name || '换装造型'),
            costumeId,
            imageUrl: tryOnRes.data.imageUrl,
            scope: scope || 'full',
          },
        })
        if (outfitRes.ok) {
          savedOutfit = outfitRes.data
        } else {
          return {
            ok: true,
            project: projectId,
            imageUrl: tryOnRes.data.imageUrl,
            record: tryOnRes.data.record,
            outfitSaveWarning: `试穿成功，但保存角色换装造型失败：${outfitRes.error}`,
          }
        }
      }

      deps.onChanged?.()
      return {
        ok: true,
        project: projectId,
        imageUrl: tryOnRes.data.imageUrl,
        record: tryOnRes.data.record,
        ...(savedOutfit ? { savedOutfit } : {}),
      }
    },
  })
}

// ---------------------------------------------------------------------------
// 2. 音乐与音效（3 个）：list_music_assets / generate_music / generate_sfx
// ---------------------------------------------------------------------------

function createListMusicAssetsTool(deps: AssetLibraryToolDeps): ToolDef {
  return defineTool({
    name: 'list_music_assets',
    description:
      '查询当前项目中的音频、音乐（BGM/主题曲）与音效素材列表，支持关键词过滤。',
    schema: z.object({
      project: z.string().optional().describe('项目名；省略则使用当前项目'),
      q: z.string().optional().describe('标题或地址关键词过滤'),
    }),
    run: async ({ project, q }) => {
      const projectId = resolveProject(deps, project)
      if (!projectId) return { ok: false, error: NO_PROJECT }
      const query = String(q || '').trim().toLowerCase()
      const items: Array<{ title: string; url: string; kind: string; source: string }> = []
      const seen = new Set<string>()

      try {
        const snap = await deps.load()
        const assets = Array.isArray(snap.assets) ? snap.assets : []
        for (const a of assets) {
          const kind = String((a as Record<string, unknown>).kind || '')
          const url = String((a as Record<string, unknown>).url || '')
          const title = String((a as Record<string, unknown>).title || (a as Record<string, unknown>).name || '')
          if (!url) continue
          const isAudio =
            kind === 'audio' ||
            kind === 'music' ||
            kind === 'sfx' ||
            /\.(mp3|wav|m4a|ogg|flac|aac)(\?|$)/i.test(url)
          if (!isAudio || seen.has(url)) continue
          seen.add(url)
          items.push({ title: title || url.split('/').pop() || '音频', url, kind: kind || 'audio', source: 'project.assets' })
        }
      } catch {
        /* 忽略快照读取失败，继续拉取媒体清单 */
      }

      try {
        const bundle = await listMedia(projectId)
        const allMedia = [...(bundle.images || []), ...(bundle.videos || [])]
        for (const m of allMedia) {
          const url = String(m.url || '')
          if (!url || seen.has(url)) continue
          if (!/\.(mp3|wav|m4a|ogg|flac|aac)(\?|$)/i.test(url)) continue
          seen.add(url)
          items.push({ title: String(m.name || url.split('/').pop() || '音频'), url, kind: 'audio', source: 'media' })
        }
      } catch {
        /* 忽略媒体清单拉取失败 */
      }

      const filtered = query
        ? items.filter((it) => it.title.toLowerCase().includes(query) || it.url.toLowerCase().includes(query))
        : items
      return {
        ok: true,
        project: projectId,
        count: filtered.length,
        items: filtered,
      }
    },
  })
}

function createGenerateMusicTool(deps: AssetLibraryToolDeps): ToolDef {
  return defineTool({
    name: 'generate_music',
    description:
      '【有成本】生成 BGM 配乐、主题曲或带歌词演唱的音乐（走统一计费守卫）。支持纯音乐与歌词演唱模式。',
    schema: z.object({
      project: z.string().optional().describe('项目名；省略则使用当前项目'),
      prompt: z.string().min(1).describe('音乐风格、情绪、配器与氛围描述'),
      title: z.string().optional().describe('曲目标题'),
      style: z.string().optional().describe('曲风标签，如 cinematic orchestral / synthwave'),
      lyrics: z.string().optional().describe('可选歌词正文；提供歌词且 instrumental=false 时生成人声演唱'),
      instrumental: z.boolean().optional().describe('是否纯音乐；省略时按是否提供 lyrics 自动决定'),
      engine: z.enum(['flowmusic', 'suno']).optional().describe('生成引擎，默认 flowmusic'),
      duration: z.number().int().min(5).max(300).optional().describe('目标时长（秒）'),
      bpm: z.number().int().min(40).max(240).optional().describe('节拍 BPM'),
      vocalGender: z.enum(['m', 'f']).optional().describe('人声性别（仅 Suno 演唱模式）'),
    }),
    run: async ({ project, prompt, title, style, lyrics, instrumental, engine, duration, bpm, vocalGender }) => {
      const projectId = resolveProject(deps, project)
      const res = await apiJsonFetch<Record<string, unknown>>('/api/music', {
        method: 'POST',
        body: {
          prompt,
          sound_prompt: prompt,
          ...(title ? { title } : {}),
          ...(style ? { style } : {}),
          ...(lyrics ? { lyrics } : {}),
          ...(instrumental !== undefined ? { instrumental } : {}),
          ...(engine ? { engine } : {}),
          ...(duration !== undefined ? { duration } : {}),
          ...(bpm !== undefined ? { bpm } : {}),
          ...(vocalGender ? { vocal_gender: vocalGender } : {}),
          ...(projectId ? { projectId, project: projectId } : {}),
        },
      })
      if (!res.ok) return res
      deps.onChanged?.()
      return { ok: true, project: projectId, ...res.data }
    },
  })
}

function createGenerateSfxTool(deps: AssetLibraryToolDeps): ToolDef {
  return defineTool({
    name: 'generate_sfx',
    description:
      '【有成本】生成环境底噪（ambience）或动作音效（sfx）（走统一计费守卫）。',
    schema: z.object({
      project: z.string().optional().describe('项目名；省略则使用当前项目'),
      prompt: z.string().min(1).describe('音效或环境音描述，如 暴雨雷声与木窗敲击声 / 宝剑出鞘金属摩擦音'),
      category: z.enum(['sfx', 'ambience']).optional().describe('类型：sfx 动作音效（默认）或 ambience 环境底噪'),
      title: z.string().optional().describe('音效名称'),
      loopHint: z.boolean().optional().describe('是否适合无缝循环（环境音常用）'),
      bpm: z.number().int().min(40).max(240).optional().describe('可选节拍 BPM'),
      key: z.string().optional().describe('可选调性'),
    }),
    run: async ({ project, prompt, category, title, loopHint, bpm, key }) => {
      const projectId = resolveProject(deps, project)
      const res = await apiJsonFetch<Record<string, unknown>>('/api/sfx', {
        method: 'POST',
        body: {
          prompt,
          category: category || 'sfx',
          ...(title ? { title } : {}),
          ...(loopHint !== undefined ? { loopHint } : {}),
          ...(bpm !== undefined ? { bpm } : {}),
          ...(key ? { key } : {}),
          ...(projectId ? { projectId, project: projectId } : {}),
        },
      })
      if (!res.ok) return res
      deps.onChanged?.()
      return { ok: true, project: projectId, ...res.data }
    },
  })
}

// ---------------------------------------------------------------------------
// 3. 离线深度捕捉 & DWPose 骨骼（1 个）：extract_depth_or_dwpose
// ---------------------------------------------------------------------------

function createExtractDepthOrDwposeTool(deps: AssetLibraryToolDeps): ToolDef {
  return defineTool({
    name: 'extract_depth_or_dwpose',
    description:
      '【0 积分本地离线】从视频提取深度图（depth）或 DWPose 骨骼姿态（dwpose）作业，支持可选将完成后的结果一键存入项目视频库。',
    schema: z.object({
      project: z.string().optional().describe('项目名；省略则使用当前项目'),
      videoUrl: z.string().min(1).describe('源视频地址（项目内路径或公网 URL）'),
      mode: z.enum(['depth', 'dwpose']).describe('提取模式：depth 深度视频 / dwpose 骨骼姿态'),
      title: z.string().optional().describe('输出作业或入库素材标题'),
      model: z.string().optional().describe('可选深度模型规格，如 small / base / large'),
      saveToLibrary: z.boolean().optional().describe('true 且作业同步完成时一键存入项目视频库'),
    }),
    run: async ({ project, videoUrl, mode, title, model, saveToLibrary }) => {
      const projectId = resolveProject(deps, project)
      const createRes = await apiJsonFetch<{ job?: Record<string, unknown> }>('/api/depth-capture/jobs', {
        method: 'POST',
        body: {
          videoUrl,
          mode,
          ...(projectId ? { projectId, project: projectId } : {}),
          ...(title ? { title } : {}),
          ...(model ? { model } : {}),
        },
      })
      if (!createRes.ok) return createRes
      const job = createRes.data.job || {}
      const jobId = String(job.id || '')

      let savedLibrary: Record<string, unknown> | undefined
      if (saveToLibrary && jobId && projectId && String(job.status || '') === 'done') {
        const saveRes = await apiJsonFetch<Record<string, unknown>>(
          `/api/depth-capture/jobs/${encodeURIComponent(jobId)}/save-to-library`,
          {
            method: 'POST',
            body: { projectId, ...(title ? { title } : {}) },
          },
        )
        if (saveRes.ok) savedLibrary = saveRes.data
      }

      deps.onChanged?.()
      return {
        ok: true,
        project: projectId,
        mode,
        job,
        ...(savedLibrary ? { savedLibrary } : {}),
        ...(saveToLibrary && !savedLibrary
          ? { note: '作业已创建并在后台运行，完成后可调用 save-to-library 接口入库' }
          : {}),
      }
    },
  })
}

// ---------------------------------------------------------------------------
// 4. 特效 / 动作 / 案例库 / 拉片（3 个）
// ---------------------------------------------------------------------------

function createSearchVfxActionPacksTool(deps: AssetLibraryToolDeps): ToolDef {
  return defineTool({
    name: 'search_vfx_action_packs',
    description:
      '检索内置 64 段公共特效/动作参考视频素材包；可选传 importPackId 将指定参考视频收编至当前项目特效/动作库。',
    schema: z.object({
      project: z.string().optional().describe('项目名（收编素材时使用）；省略则用当前项目'),
      kind: z.enum(['vfx', 'action']).optional().describe('过滤类型：vfx 特效 / action 动作'),
      category: z.string().optional().describe('细分分类过滤'),
      q: z.string().optional().describe('名称或标签关键词'),
      importPackId: z.string().optional().describe('可选：指定要收编入当前项目的素材包 ID'),
    }),
    run: async ({ project, kind, category, q, importPackId }) => {
      const sp = new URLSearchParams()
      if (kind) sp.set('kind', kind)
      if (category) sp.set('category', category)
      if (q) sp.set('q', q)
      const qs = sp.toString()
      const res = await apiJsonFetch<{ items?: Array<Record<string, unknown>>; packs?: Array<Record<string, unknown>> }>(
        `/api/vfx-action-packs${qs ? `?${qs}` : ''}`,
      )
      if (!res.ok) return res
      const list = Array.isArray(res.data.items)
        ? res.data.items
        : Array.isArray(res.data.packs)
          ? res.data.packs
          : []

      let imported: Record<string, unknown> | undefined
      if (importPackId) {
        const projectId = resolveProject(deps, project)
        if (!projectId) return { ok: false, error: NO_PROJECT }
        const hit = list.find((p) => String(p.id || '') === importPackId)
        const importRes = await apiJsonFetch<Record<string, unknown>>(
          `/api/projects/${encodeURIComponent(projectId)}/vfx-action-assets`,
          {
            method: 'POST',
            body: hit
              ? {
                  packId: importPackId,
                  kind: hit.kind || kind || 'vfx',
                  name: hit.name || hit.title || importPackId,
                  videoUrl: hit.videoUrl || hit.url || '',
                  category: hit.category || category || '',
                  tags: hit.tags || [],
                }
              : { packId: importPackId, kind: kind || 'vfx' },
          },
        )
        if (!importRes.ok) return importRes
        imported = importRes.data
        deps.onChanged?.()
      }

      return {
        ok: true,
        count: list.length,
        items: list,
        ...(imported ? { imported } : {}),
      }
    },
  })
}

function createSearchPromptCasesTool(): ToolDef {
  return defineTool({
    name: 'search_prompt_cases',
    description:
      '检索内置 272 条提示词案例库（PromptLens 案例），支持按关键词、分类、标签与分页查询。',
    schema: z.object({
      q: z.string().optional().describe('提示词、标题或运镜关键词'),
      category: z.string().optional().describe('案例分类过滤'),
      tag: z.string().optional().describe('标签过滤'),
      limit: z.number().int().min(1).max(50).optional().describe('返回条数，默认 20'),
      page: z.number().int().min(1).optional().describe('页码，默认 1'),
    }),
    run: async ({ q, category, tag, limit, page }) => {
      const sp = new URLSearchParams()
      if (q) sp.set('q', q)
      if (category) sp.set('category', category)
      if (tag) sp.set('tag', tag)
      if (limit !== undefined) sp.set('limit', String(limit))
      if (page !== undefined) sp.set('page', String(page))
      const qs = sp.toString()
      const res = await apiJsonFetch<Record<string, unknown>>(`/api/prompt-cases${qs ? `?${qs}` : ''}`)
      if (!res.ok) return res
      return { ok: true, ...res.data }
    },
  })
}

function createAnalyzeVideoPromptLensTool(): ToolDef {
  return defineTool({
    name: 'analyze_video_prompt_lens',
    description:
      '【有成本】视频拉片拆解（PromptLens，走统一视觉模型计费守卫）。传入分析提示词与关键帧图片地址列表，输出景别、运镜、光影与可复用视频提示词。',
    schema: z.object({
      prompt: z.string().min(1).describe('拉片分析指令，例如 拆解这组视频帧的景别、运镜轨迹、光影氛围与可复用生视频提示词'),
      frames: z.array(z.string().min(1)).optional().describe('视频关键帧图片 URL 列表'),
      modelKey: z.string().optional().describe('可选指定视觉分析模型 key'),
    }),
    run: async ({ prompt, frames, modelKey }) => {
      const res = await apiJsonFetch<Record<string, unknown>>('/api/video/analyze', {
        method: 'POST',
        body: {
          prompt,
          ...(frames?.length ? { frames } : {}),
          ...(modelKey ? { modelKey } : {}),
        },
      })
      if (!res.ok) return res
      return { ok: true, ...res.data }
    },
  })
}

// ---------------------------------------------------------------------------
// 5. 音色库 / 场景三维 & 白模 / 热点（5 个）
// ---------------------------------------------------------------------------

function createListProjectVoicesTool(deps: AssetLibraryToolDeps): ToolDef {
  return defineTool({
    name: 'list_project_voices',
    description:
      '查询平台可用音色库（含系统音色与项目固定音色库）以及当前项目各角色的音色绑定状态。',
    schema: z.object({
      project: z.string().optional().describe('项目名；省略则使用当前项目'),
    }),
    run: async ({ project }) => {
      const projectId = resolveProject(deps, project)
      const [sysRes, libRes] = await Promise.all([
        apiJsonFetch<Record<string, unknown>>('/api/voices'),
        apiJsonFetch<Record<string, unknown>>(
          `/api/voice-library${projectId ? `?project=${encodeURIComponent(projectId)}` : ''}`,
        ),
      ])
      let characterBindings: Array<{ id: string; name: string; voiceId: string }> = []
      if (projectId) {
        try {
          const snap = await deps.load()
          characterBindings = readCharacters(snap.characters).map((c) => ({
            id: c.id,
            name: c.name,
            voiceId: String((c as Record<string, unknown>).voiceId || (c as Record<string, unknown>).voice || ''),
          }))
        } catch {
          /* 忽略角色表读取异常 */
        }
      }
      return {
        ok: true,
        project: projectId,
        systemVoices: sysRes.ok ? sysRes.data : { error: sysRes.error },
        voiceLibrary: libRes.ok ? libRes.data : { error: libRes.error },
        characterBindings,
      }
    },
  })
}

function createBindCharacterVoiceTool(deps: AssetLibraryToolDeps): ToolDef {
  return defineTool({
    name: 'bind_character_voice',
    description:
      '为当前项目中的指定角色绑定音色 ID（来自 list_project_voices），写回项目角色表以便配音与原生音频自动复用。',
    schema: z.object({
      project: z.string().optional().describe('项目名；省略则使用当前项目'),
      character: z.string().min(1).describe('角色 ID 或角色名'),
      voiceId: z.string().min(1).describe('要绑定的音色 ID'),
    }),
    run: async ({ project, character, voiceId }) => {
      const projectId = resolveProject(deps, project)
      if (!projectId) return { ok: false, error: NO_PROJECT }
      let snap: ProjectData
      try {
        snap = await deps.load()
      } catch (e) {
        return { ok: false, error: `读取项目失败：${(e as Error)?.message || String(e)}` }
      }
      const roster = readCharacters(snap.characters)
      const targetKey = character.trim()
      const hit = roster.find((c) => c.id === targetKey || c.name === targetKey)
      if (!hit) {
        return {
          ok: false,
          error: `找不到角色「${targetKey}」`,
          availableCharacters: roster.map((c) => ({ id: c.id, name: c.name })),
        }
      }
      const updatedRoster = roster.map((c) =>
        c.id === hit.id ? ({ ...c, voiceId: voiceId.trim(), voice: voiceId.trim() } as typeof c) : c,
      )
      const payload = updatedRoster.map((c) => ({
        ...toProject(c),
        voice: c.id === hit.id ? voiceId.trim() : (c as Record<string, unknown>).voice,
        voice_id: c.id === hit.id ? voiceId.trim() : (c as Record<string, unknown>).voiceId,
      }))
      try {
        if (deps.commitCharacters) {
          await deps.commitCharacters(payload as ProjectChar[])
        } else {
          await patchProject(projectId, { characters: payload as ProjectChar[] })
        }
      } catch (e) {
        return { ok: false, error: `绑定音色写回失败：${(e as Error)?.message || String(e)}` }
      }
      deps.setSnapshot({ ...snap, characters: payload as ProjectChar[] })
      deps.onChanged?.()
      return {
        ok: true,
        project: projectId,
        characterId: hit.id,
        characterName: hit.name,
        voiceId: voiceId.trim(),
      }
    },
  })
}

function createRenderWhiteboxPrevisTool(deps: AssetLibraryToolDeps): ToolDef {
  return defineTool({
    name: 'render_whitebox_previs',
    description:
      '【有成本】直调后端白模预演渲染接口，为指定镜头生成或重渲 3D 白模预演图（走统一计费守卫）。',
    schema: z.object({
      project: z.string().optional().describe('项目名；省略则使用当前项目'),
      shotId: z.string().min(1).describe('镜头 ID 或镜号'),
      rerender: z.boolean().optional().describe('true 时走 /whitebox-previs/rerender 仅重渲'),
      prompt: z.string().optional().describe('可选附加场景/机位描述'),
      modelKey: z.string().optional().describe('可选指定文本模型 key'),
    }),
    run: async ({ project, shotId, rerender, prompt, modelKey }) => {
      const projectId = resolveProject(deps, project)
      if (!projectId) return { ok: false, error: NO_PROJECT }
      const suffix = rerender ? '/whitebox-previs/rerender' : '/whitebox-previs'
      const url = `/api/projects/${encodeURIComponent(projectId)}/shots/${encodeURIComponent(shotId)}${suffix}`
      const res = await apiJsonFetch<Record<string, unknown>>(url, {
        method: 'POST',
        body: {
          ...(prompt ? { prompt } : {}),
          ...(modelKey ? { modelKey } : {}),
        },
      })
      if (!res.ok) return res
      deps.onChanged?.()
      return { ok: true, project: projectId, shotId, ...res.data }
    },
  })
}

function createGenerateSculta3dTool(deps: AssetLibraryToolDeps): ToolDef {
  return defineTool({
    name: 'generate_sculta_3d',
    description:
      '【有成本】调用 Sculta 引擎根据文本描述生成或增量微调静态 3D 场景/物体并编译为 GLB 模型（走统一计费守卫）。',
    schema: z.object({
      project: z.string().optional().describe('项目名；省略则使用当前项目'),
      prompt: z.string().min(1).describe('3D 场景或物体的自然语言描述/微调指令'),
      previousCode: z.string().optional().describe('可选：增量微调时传入上一版 Sculta 代码'),
      assetId: z.string().optional().describe('可选：自定义模型资产 ID'),
      engine: z.enum(['auto', 'cli', 'wasm']).optional().describe('编译引擎，默认 auto'),
      modelKey: z.string().optional().describe('可选指定文本模型 key'),
    }),
    run: async ({ project, prompt, previousCode, assetId, engine, modelKey }) => {
      const projectId = resolveProject(deps, project)
      const res = await apiJsonFetch<Record<string, unknown>>('/api/sculta/generate', {
        method: 'POST',
        timeoutMs: 180_000,
        body: {
          prompt,
          ...(projectId ? { projectName: projectId } : {}),
          ...(previousCode ? { previousCode } : {}),
          ...(assetId ? { assetId } : {}),
          ...(engine ? { engine } : {}),
          ...(modelKey ? { modelKey } : {}),
        },
      })
      if (!res.ok) {
        if (/aborted due to timeout|TimeoutError|AbortError|timed?\s*out/i.test(res.error)) {
          return { ...res, error: '3D 场景生成超时，建议切换更快的模型如 Flash 重试' }
        }
        return res
      }
      deps.onChanged?.()
      return { ok: true, project: projectId, ...res.data }
    },
  })
}

function createFetchHotTrendsTool(): ToolDef {
  return defineTool({
    name: 'fetch_hot_trends',
    description:
      '热点榜单检索（支持 MediaCrawler / DTK 热点发现），按关键词与平台抓取最新爆款内容与趋势数据。',
    schema: z.object({
      keyword: z.string().min(1).describe('检索关键词，如 赛博短剧 / 古风逆袭'),
      platform: z.enum(['dy', 'xhs', 'bili', 'ks', 'wb', 'zhihu']).optional().describe('目标平台，默认 dy（抖音）'),
      source: z.enum(['mediacrawler', 'dtk']).optional().describe('抓取源，默认 mediacrawler'),
      limit: z.number().int().min(1).max(50).optional().describe('返回条数上限，默认 20'),
    }),
    run: async ({ keyword, platform, source, limit }) => {
      const res = await apiJsonFetch<Record<string, unknown>>('/api/hotspot/search', {
        method: 'POST',
        body: {
          keyword,
          keywords: keyword,
          platform: platform || 'dy',
          ...(source ? { source } : {}),
          ...(limit !== undefined ? { limit, maxCount: limit } : {}),
        },
      })
      if (!res.ok) return res
      return { ok: true, ...res.data }
    },
  })
}

/** 创建全部 15 个素材库扩展内置工具 */
export function createAssetLibraryTools(deps: AssetLibraryToolDeps): ToolDef[] {
  return [
    // 1. 服装（3）
    createListCostumeAssetsTool(deps),
    createGenerateCostumeAssetTool(deps),
    createTryOnCostumeTool(deps),
    // 2. 音乐与音效（3）
    createListMusicAssetsTool(deps),
    createGenerateMusicTool(deps),
    createGenerateSfxTool(deps),
    // 3. 离线深度捕捉 & DWPose（1）
    createExtractDepthOrDwposeTool(deps),
    // 4. 特效 / 动作 / 案例库 / 拉片（3）
    createSearchVfxActionPacksTool(deps),
    createSearchPromptCasesTool(),
    createAnalyzeVideoPromptLensTool(),
    // 5. 音色库 / 场景三维 & 白模 / 热点（5）
    createListProjectVoicesTool(deps),
    createBindCharacterVoiceTool(deps),
    createRenderWhiteboxPrevisTool(deps),
    createGenerateSculta3dTool(deps),
    createFetchHotTrendsTool(),
  ]
}
