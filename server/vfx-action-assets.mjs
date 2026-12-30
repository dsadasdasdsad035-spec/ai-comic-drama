import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { openDb } from './db.mjs'
import { safeProjectName } from './data.mjs'
import { ensureBillingDb } from './billing/db.mjs'
import { ensurePromptCasesSchema, resolveMediaUrl } from './prompt-cases.mjs'
import { getDepthCaptureJob, listDepthCaptureJobs } from './depth-capture.mjs'

export const VFX_CATEGORIES = [
  '流体模拟',
  '粒子光效',
  '火焰爆破',
  '雷电能场',
  '烟雾云气',
  '破碎解体',
  '子弹时间',
  '威亚特技',
  '赛博全息',
]

export const MARTIAL_STYLE_OPTIONS = [
  '咏春近身快打',
  '传统剑术',
  '现代军警格斗',
  '跑酷追逐',
  '枪斗术',
  '仙侠轻功',
  '摔投地面技',
]

const VALID_KINDS = new Set(['vfx', 'action'])
const VALID_MEDIA_TYPES = new Set(['video', 'image'])
const VALID_SOURCE_TYPES = new Set(['case_library', 'upload', 'depth_capture', 'whitebox_previs'])
const VALID_INTENSITIES = new Set(['subtle', 'normal', 'explosive'])

const MIME_TO_EXT = {
  'video/mp4': '.mp4',
  'video/webm': '.webm',
  'video/quicktime': '.mov',
  'video/x-m4v': '.m4v',
  'image/png': '.png',
  'image/jpeg': '.jpg',
  'image/jpg': '.jpg',
  'image/webp': '.webp',
  'image/gif': '.gif',
  'image/avif': '.avif',
}

function safeJsonParse(raw, fallback) {
  if (!raw || typeof raw !== 'string') return fallback
  try {
    return JSON.parse(raw)
  } catch {
    return fallback
  }
}

function normalizeChoreoPhases(raw) {
  const src = raw && typeof raw === 'object' ? raw : {}
  return {
    setup: String(src.setup || '').trim(),
    action: String(src.action || '').trim(),
    follow: String(src.follow || '').trim(),
  }
}

function normalizeTags(raw) {
  if (!Array.isArray(raw)) return []
  return raw
    .map((x) => String(x || '').trim())
    .filter(Boolean)
    .slice(0, 20)
}

function rowToAsset(row) {
  if (!row) return null
  const choreo = normalizeChoreoPhases(safeJsonParse(row.choreo_phases, {}))
  const tags = normalizeTags(safeJsonParse(row.tags_json, []))
  const meta = safeJsonParse(row.meta, {})
  return {
    id: row.id,
    projectId: row.project_id,
    kind: row.kind === 'action' ? 'action' : 'vfx',
    name: row.name || '',
    category: row.category || '',
    mediaType: row.media_type === 'image' ? 'image' : 'video',
    mediaUrl: row.media_url || '',
    posterUrl: row.poster_url || '',
    prompt: row.prompt || '',
    sourceType: VALID_SOURCE_TYPES.has(row.source_type) ? row.source_type : 'upload',
    sourceCaseId: row.source_case_id || '',
    colorHex: row.color_hex || '',
    intensity: VALID_INTENSITIES.has(row.intensity) ? row.intensity : 'normal',
    martialStyle: row.martial_style || '',
    tempo: row.tempo || '',
    choreoPhases: choreo,
    tags,
    durationSec: Number(row.duration_sec || 0) || 0,
    meta: meta && typeof meta === 'object' ? meta : {},
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

export function listVfxActionAssets(root, projectId, { kind = '', category = '', q = '' } = {}) {
  const pid = safeProjectName(projectId)
  const d = openDb(root)
  const clauses = ['project_id = ?']
  const params = [pid]

  const k = String(kind || '').trim().toLowerCase()
  if (VALID_KINDS.has(k)) {
    clauses.push('kind = ?')
    params.push(k)
  }

  const cat = String(category || '').trim()
  if (cat && cat !== '全部' && cat !== 'all') {
    clauses.push('category = ?')
    params.push(cat)
  }

  const rows = d
    .prepare(
      `SELECT * FROM project_vfx_action_assets WHERE ${clauses.join(' AND ')} ORDER BY created_at DESC`,
    )
    .all(...params)

  let list = rows.map(rowToAsset)
  const kw = String(q || '').trim().toLowerCase()
  if (kw) {
    list = list.filter((item) => {
      const hay = [
        item.name,
        item.category,
        item.prompt,
        item.martialStyle,
        item.tempo,
        item.choreoPhases?.setup,
        item.choreoPhases?.action,
        item.choreoPhases?.follow,
        ...(item.tags || []),
      ]
        .filter(Boolean)
        .join(' ')
        .toLowerCase()
      return hay.includes(kw)
    })
  }
  return list
}

export function getVfxActionAsset(root, projectId, assetId) {
  const pid = safeProjectName(projectId)
  const id = String(assetId || '').trim()
  if (!id) return null
  const d = openDb(root)
  const row = d
    .prepare('SELECT * FROM project_vfx_action_assets WHERE project_id = ? AND id = ?')
    .get(pid, id)
  return rowToAsset(row)
}

export function createVfxActionAsset(root, projectId, input = {}) {
  const pid = safeProjectName(projectId)
  const d = openDb(root)
  const kind = VALID_KINDS.has(String(input.kind || '').toLowerCase())
    ? String(input.kind).toLowerCase()
    : 'vfx'
  const name = String(input.name || '').trim()
  if (!name) throw new Error('资产名称不能为空')

  const mediaType = VALID_MEDIA_TYPES.has(String(input.mediaType || '').toLowerCase())
    ? String(input.mediaType).toLowerCase()
    : 'video'
  const sourceType = VALID_SOURCE_TYPES.has(String(input.sourceType || '').toLowerCase())
    ? String(input.sourceType).toLowerCase()
    : 'upload'
  const intensity = VALID_INTENSITIES.has(String(input.intensity || '').toLowerCase())
    ? String(input.intensity).toLowerCase()
    : 'normal'

  const id = String(input.id || '').trim() || `${kind}_${crypto.randomUUID().slice(0, 12)}`
  const now = new Date().toISOString()

  const category = String(input.category || '').trim() || (kind === 'vfx' ? VFX_CATEGORIES[0] : '')
  const mediaUrl = String(input.mediaUrl || '').trim()
  const posterUrl = String(input.posterUrl || '').trim()
  const prompt = String(input.prompt || '').trim()
  const sourceCaseId = String(input.sourceCaseId || '').trim()
  const colorHex = String(input.colorHex || '').trim()
  const martialStyle = String(input.martialStyle || '').trim()
  const tempo = String(input.tempo || '').trim()
  const choreoPhases = normalizeChoreoPhases(input.choreoPhases)
  const tags = normalizeTags(input.tags)
  const durationSec = Number(input.durationSec || 0) || 0
  const meta = input.meta && typeof input.meta === 'object' ? input.meta : {}

  d.prepare(
    `INSERT INTO project_vfx_action_assets (
      id, project_id, kind, name, category, media_type, media_url, poster_url,
      prompt, source_type, source_case_id, color_hex, intensity, martial_style,
      tempo, choreo_phases, tags_json, duration_sec, meta, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    id,
    pid,
    kind,
    name,
    category,
    mediaType,
    mediaUrl,
    posterUrl,
    prompt,
    sourceType,
    sourceCaseId,
    colorHex,
    intensity,
    martialStyle,
    tempo,
    JSON.stringify(choreoPhases),
    JSON.stringify(tags),
    durationSec,
    JSON.stringify(meta),
    now,
    now,
  )

  return getVfxActionAsset(root, pid, id)
}

export function updateVfxActionAsset(root, projectId, assetId, patch = {}) {
  const pid = safeProjectName(projectId)
  const existing = getVfxActionAsset(root, pid, assetId)
  if (!existing) return null

  const next = {
    name: patch.name !== undefined ? String(patch.name || '').trim() || existing.name : existing.name,
    category: patch.category !== undefined ? String(patch.category || '').trim() : existing.category,
    mediaType:
      patch.mediaType !== undefined && VALID_MEDIA_TYPES.has(String(patch.mediaType).toLowerCase())
        ? String(patch.mediaType).toLowerCase()
        : existing.mediaType,
    mediaUrl: patch.mediaUrl !== undefined ? String(patch.mediaUrl || '').trim() : existing.mediaUrl,
    posterUrl: patch.posterUrl !== undefined ? String(patch.posterUrl || '').trim() : existing.posterUrl,
    prompt: patch.prompt !== undefined ? String(patch.prompt || '').trim() : existing.prompt,
    sourceType:
      patch.sourceType !== undefined && VALID_SOURCE_TYPES.has(String(patch.sourceType).toLowerCase())
        ? String(patch.sourceType).toLowerCase()
        : existing.sourceType,
    colorHex: patch.colorHex !== undefined ? String(patch.colorHex || '').trim() : existing.colorHex,
    intensity:
      patch.intensity !== undefined && VALID_INTENSITIES.has(String(patch.intensity).toLowerCase())
        ? String(patch.intensity).toLowerCase()
        : existing.intensity,
    martialStyle:
      patch.martialStyle !== undefined ? String(patch.martialStyle || '').trim() : existing.martialStyle,
    tempo: patch.tempo !== undefined ? String(patch.tempo || '').trim() : existing.tempo,
    choreoPhases:
      patch.choreoPhases !== undefined ? normalizeChoreoPhases(patch.choreoPhases) : existing.choreoPhases,
    tags: patch.tags !== undefined ? normalizeTags(patch.tags) : existing.tags,
    durationSec:
      patch.durationSec !== undefined ? Number(patch.durationSec || 0) || 0 : existing.durationSec,
    meta: patch.meta && typeof patch.meta === 'object' ? patch.meta : existing.meta,
  }

  const now = new Date().toISOString()
  const d = openDb(root)
  d.prepare(
    `UPDATE project_vfx_action_assets
     SET name = ?, category = ?, media_type = ?, media_url = ?, poster_url = ?,
         prompt = ?, source_type = ?, color_hex = ?, intensity = ?, martial_style = ?,
         tempo = ?, choreo_phases = ?, tags_json = ?, duration_sec = ?, meta = ?, updated_at = ?
     WHERE project_id = ? AND id = ?`,
  ).run(
    next.name,
    next.category,
    next.mediaType,
    next.mediaUrl,
    next.posterUrl,
    next.prompt,
    next.sourceType,
    next.colorHex,
    next.intensity,
    next.martialStyle,
    next.tempo,
    JSON.stringify(next.choreoPhases),
    JSON.stringify(next.tags),
    next.durationSec,
    JSON.stringify(next.meta),
    now,
    pid,
    existing.id,
  )

  return getVfxActionAsset(root, pid, existing.id)
}

export function deleteVfxActionAsset(root, projectId, assetId) {
  const pid = safeProjectName(projectId)
  const id = String(assetId || '').trim()
  if (!id) return false
  const d = openDb(root)
  const info = d
    .prepare('DELETE FROM project_vfx_action_assets WHERE project_id = ? AND id = ?')
    .run(pid, id)
  return Number(info?.changes || 0) > 0
}

export function getProjectMartialStyles(root, projectId) {
  const pid = safeProjectName(projectId)
  const d = openDb(root)
  const row = d
    .prepare('SELECT styles_json, updated_at FROM project_martial_styles WHERE project_id = ?')
    .get(pid)
  if (!row) return []
  const parsed = safeJsonParse(row.styles_json, [])
  return Array.isArray(parsed) ? parsed.map((s) => String(s || '').trim()).filter(Boolean) : []
}

export function setProjectMartialStyles(root, projectId, styles) {
  const pid = safeProjectName(projectId)
  const list = Array.isArray(styles)
    ? Array.from(new Set(styles.map((s) => String(s || '').trim()).filter(Boolean))).slice(0, 12)
    : []
  const now = new Date().toISOString()
  const d = openDb(root)
  d.prepare(
    `INSERT INTO project_martial_styles (project_id, styles_json, updated_at)
     VALUES (?, ?, ?)
     ON CONFLICT(project_id) DO UPDATE SET styles_json = excluded.styles_json, updated_at = excluded.updated_at`,
  ).run(pid, JSON.stringify(list), now)
  return list
}

function inferVfxCategoryFromCase(caseRow) {
  const text = `${caseRow?.title || ''} ${caseRow?.category_name || ''} ${caseRow?.prompt || ''}`.toLowerCase()
  if (/流体|液态|水流|岩浆|雨滴|fluid|liquid|water/.test(text)) return '流体模拟'
  if (/粒子|星尘|火花|光尾|particle|spark/.test(text)) return '粒子光效'
  if (/火|爆|烈焰|fire|explosion|flame/.test(text)) return '火焰爆破'
  if (/雷|电|电弧|等离子|lightning|electric|thunder/.test(text)) return '雷电能场'
  if (/烟|雾|云|smoke|fog|cloud/.test(text)) return '烟雾云气'
  if (/碎|崩塌|撕裂|冰晶|shatter|debris|fracture/.test(text)) return '破碎解体'
  if (/子弹时间|慢镜|高速|bullet time|slow motion/.test(text)) return '子弹时间'
  if (/威亚|飞檐|高空|坠落|飞车|stunt|wire/.test(text)) return '威亚特技'
  if (/赛博|全息|符文|传送门|glitch|hologram|cyber/.test(text)) return '赛博全息'
  return VFX_CATEGORIES[0]
}

export function importCaseToVfxAction(root, projectId, input = {}) {
  const pid = safeProjectName(projectId)
  const kind = input.kind === 'action' ? 'action' : 'vfx'
  const packId = String(input.packId || '').trim()
  if (packId) {
    return importPackItemToVfxAction(root, pid, { ...input, packId, kind })
  }
  const caseId = String(input.caseId || '').trim()

  let caseRow = null
  if (caseId) {
    try {
      const bdb = ensureBillingDb()
      ensurePromptCasesSchema(bdb)
      caseRow = bdb
        .prepare(
          `SELECT c.*, cat.name AS category_name
           FROM prompt_cases c
           LEFT JOIN prompt_case_categories cat ON cat.id = c.category_id
           WHERE c.id = ?`,
        )
        .get(caseId)
    } catch {
      caseRow = null
    }
  }

  const title = String(input.name || caseRow?.title || '').trim()
  if (!title) throw new Error('未找到目标案例或缺少资产名称')

  const rawMediaType = String(input.mediaType || caseRow?.media_type || 'video').toLowerCase()
  const mediaType = rawMediaType === 'image' ? 'image' : 'video'
  const mediaUrl = resolveMediaUrl(String(input.mediaUrl || caseRow?.media_url || '').trim())
  const posterUrl = resolveMediaUrl(String(input.posterUrl || caseRow?.cover_url || '').trim())
  const prompt = String(
    input.prompt ?? caseRow?.video_prompt ?? caseRow?.image_prompt ?? caseRow?.prompt ?? '',
  ).trim()
  const durationSec = Number(input.durationSec ?? caseRow?.duration_sec ?? 0) || 0
  const category =
    kind === 'vfx'
      ? String(input.category || '').trim() || inferVfxCategoryFromCase(caseRow || { title, prompt })
      : String(input.category || '').trim()
  const martialStyle =
    kind === 'action' ? String(input.martialStyle || '').trim() : ''

  return createVfxActionAsset(root, pid, {
    kind,
    name: title,
    category,
    mediaType,
    mediaUrl,
    posterUrl,
    prompt,
    sourceType: 'case_library',
    sourceCaseId: caseId || String(caseRow?.id || ''),
    martialStyle,
    tempo: String(input.tempo || '').trim(),
    choreoPhases: input.choreoPhases,
    durationSec,
    tags: Array.isArray(input.tags) ? input.tags : caseRow?.category_name ? [caseRow.category_name] : [],
    meta: {
      caseModelHint: caseRow?.model_hint || '',
      caseAspectRatio: caseRow?.aspect_ratio || '',
    },
  })
}

export function importDepthCaptureToAction(root, projectId, input = {}) {
  const pid = safeProjectName(projectId)
  const jobId = String(input.jobId || '').trim()
  const job = jobId ? getDepthCaptureJob(jobId) : null

  const mediaUrl = String(input.mediaUrl || job?.outputUrl || job?.inputUrl || '').trim()
  if (!mediaUrl) throw new Error('未找到深度捕捉成片地址')

  const name =
    String(input.name || '').trim() ||
    (job?.inputName ? `深度动作 · ${job.inputName.replace(/\.[^.]+$/, '')}` : `深度动作 ${jobId.slice(0, 6)}`)

  return createVfxActionAsset(root, pid, {
    kind: 'action',
    name,
    category: '深度捕捉',
    mediaType: 'video',
    mediaUrl,
    posterUrl: String(input.posterUrl || '').trim(),
    prompt: String(input.prompt || '').trim(),
    sourceType: 'depth_capture',
    martialStyle: String(input.martialStyle || '').trim(),
    tempo: String(input.tempo || '').trim(),
    choreoPhases: input.choreoPhases,
    meta: {
      depthJobId: job?.id || jobId,
      depthInputUrl: job?.inputUrl || '',
    },
  })
}

export function importWhiteboxToAction(root, projectId, input = {}) {
  const pid = safeProjectName(projectId)
  const mediaUrl = String(input.mediaUrl || '').trim()
  if (!mediaUrl) throw new Error('缺少白模预演视频地址')

  const name = String(input.name || '').trim() || '白模预演动作'

  return createVfxActionAsset(root, pid, {
    kind: 'action',
    name,
    category: '白模预演',
    mediaType: 'video',
    mediaUrl,
    posterUrl: String(input.posterUrl || '').trim(),
    prompt: String(input.prompt || '').trim(),
    sourceType: 'whitebox_previs',
    martialStyle: String(input.martialStyle || '').trim(),
    tempo: String(input.tempo || '').trim(),
    choreoPhases: input.choreoPhases,
    meta: {
      shotId: String(input.shotId || '').trim(),
      shotNo: String(input.shotNo || '').trim(),
    },
  })
}

export function listImportableActionSources(root, projectId) {
  const pid = safeProjectName(projectId)
  const depthJobs = (listDepthCaptureJobs() || [])
    .filter((j) => j && (j.status === 'done' || j.outputUrl) && (!j.projectName || j.projectName === pid))
    .map((j) => ({
      id: j.id,
      sourceType: 'depth_capture',
      name: j.inputName ? j.inputName.replace(/\.[^.]+$/, '') : `深度捕捉 ${j.id.slice(0, 6)}`,
      mediaUrl: j.outputUrl || j.inputUrl || '',
      posterUrl: '',
      createdAt: j.createdAt || '',
    }))
    .filter((x) => x.mediaUrl)

  const whiteboxList = []
  try {
    const d = openDb(root)
    const rows = d
      .prepare('SELECT shot_id, episode, no, desc, extra FROM shots WHERE project_id = ?')
      .all(pid)
    for (const r of rows) {
      const extra = safeJsonParse(r.extra, {})
      const wbUrl =
        extra?.whiteboxPrevis?.videoUrl ||
        extra?.whiteboxPrevisUrl ||
        extra?.whiteboxVideoUrl ||
        ''
      if (wbUrl) {
        whiteboxList.push({
          id: r.shot_id,
          shotId: r.shot_id,
          shotNo: r.no || '',
          sourceType: 'whitebox_previs',
          name: `白模预演 · 镜${r.no || r.shot_id}${r.desc ? ` ${String(r.desc).slice(0, 14)}` : ''}`,
          mediaUrl: wbUrl,
          posterUrl: extra?.whiteboxPrevis?.posterUrl || '',
        })
      }
    }
  } catch {
    /* ignore */
  }

  return {
    depthCaptures: depthJobs,
    whiteboxPrevis: whiteboxList,
  }
}

export function saveUploadedVfxActionMedia(root, projectId, { filename = '', mimeType = '', buffer }) {
  const pid = safeProjectName(projectId)
  if (!buffer || !Buffer.isBuffer(buffer) || buffer.length === 0) {
    throw new Error('上传文件为空')
  }
  const origExt = path.extname(String(filename || '')).toLowerCase()
  const mimeExt = MIME_TO_EXT[String(mimeType || '').toLowerCase()] || ''
  const ext = origExt && /^\.[a-z0-9]{2,5}$/.test(origExt) ? origExt : mimeExt || '.mp4'
  const isImage = ['.png', '.jpg', '.jpeg', '.webp', '.gif', '.avif'].includes(ext)
  const dir = path.join(root, pid, 'assets', 'vfx-action')
  fs.mkdirSync(dir, { recursive: true })
  const outName = `${Date.now()}_${crypto.randomBytes(4).toString('hex')}${ext}`
  const outPath = path.join(dir, outName)
  fs.writeFileSync(outPath, buffer)
  return {
    mediaType: isImage ? 'image' : 'video',
    mediaUrl: `/project-assets/${encodeURIComponent(pid)}/vfx-action/${encodeURIComponent(outName)}`,
    filename: outName,
  }
}

function resolvePacksJsonPath() {
  const candidates = [
    path.join(process.cwd(), 'data', 'case-media', 'seed-vfx-action-packs.json'),
    path.join(path.dirname(new URL(import.meta.url).pathname), '..', 'data', 'case-media', 'seed-vfx-action-packs.json'),
  ]
  for (const p of candidates) {
    if (fs.existsSync(p)) return p
  }
  return ''
}

function readPublicPacksManifest() {
  const filePath = resolvePacksJsonPath()
  if (!filePath) {
    return { schemaVersion: 1, summary: { total: 0 }, items: [] }
  }
  try {
    const raw = fs.readFileSync(filePath, 'utf8')
    const parsed = JSON.parse(raw)
    return {
      schemaVersion: parsed.schemaVersion || 1,
      generatedAt: parsed.generatedAt || '',
      summary: parsed.summary || { total: Array.isArray(parsed.items) ? parsed.items.length : 0 },
      items: Array.isArray(parsed.items) ? parsed.items : [],
    }
  } catch {
    return { schemaVersion: 1, summary: { total: 0 }, items: [] }
  }
}

export function listPublicVfxActionPacks({ kind = '', category = '', q = '' } = {}) {
  const manifest = readPublicPacksManifest()
  const k = String(kind || '').trim().toLowerCase()
  const cat = String(category || '').trim()
  const tokens = String(q || '')
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean)

  let items = manifest.items.map((item) => ({
    ...item,
    mediaUrl: resolveMediaUrl(item.mediaUrl || ''),
    posterUrl: resolveMediaUrl(item.posterUrl || ''),
  }))

  if (VALID_KINDS.has(k)) {
    items = items.filter((item) => String(item.kind || '').toLowerCase() === k)
  }
  const categories = Array.from(new Set(items.map((i) => String(i.category || '').trim()).filter(Boolean)))

  if (cat && cat !== '全部' && cat !== 'all') {
    items = items.filter((item) => String(item.category || '').trim() === cat)
  }

  if (tokens.length > 0) {
    items = items.filter((item) => {
      const hay = [
        item.name,
        item.category,
        item.martialStyle,
        item.prompt,
        item.description,
        item.sourceType,
        ...(Array.isArray(item.tags) ? item.tags : []),
      ]
        .filter(Boolean)
        .join(' ')
        .toLowerCase()
      return tokens.every((t) => hay.includes(t))
    })
  }

  return {
    summary: manifest.summary,
    categories,
    items,
  }
}

export function importPackItemToVfxAction(root, projectId, input = {}) {
  const pid = safeProjectName(projectId)
  const packId = String(input.packId || '').trim()
  if (!packId) throw new Error('缺少公共素材包条目 packId')

  const manifest = readPublicPacksManifest()
  const item = manifest.items.find((x) => x && x.id === packId)
  if (!item) throw new Error(`未找到公共素材包条目：${packId}`)

  const kind = VALID_KINDS.has(String(input.kind || '').toLowerCase())
    ? String(input.kind).toLowerCase()
    : item.kind === 'action'
      ? 'action'
      : 'vfx'

  const mappedSourceType =
    String(item.sourceType || '').includes('bvh') || String(item.sourceType || '').includes('blender')
      ? 'whitebox_previs'
      : 'case_library'

  return createVfxActionAsset(root, pid, {
    kind,
    name: String(input.name || item.name || '').trim(),
    category: String(input.category || item.category || '').trim(),
    mediaType: 'video',
    mediaUrl: resolveMediaUrl(item.mediaUrl || ''),
    posterUrl: resolveMediaUrl(item.posterUrl || ''),
    prompt: String(input.prompt ?? item.prompt ?? '').trim(),
    sourceType: mappedSourceType,
    sourceCaseId: `pack:${item.id}`,
    martialStyle: String(input.martialStyle || item.martialStyle || '').trim(),
    tempo: String(input.tempo || '').trim(),
    durationSec: Number(item.duration || 0) || 0,
    tags: Array.isArray(item.tags) ? item.tags : [],
    meta: {
      packId: item.id,
      packSourceType: item.sourceType || '',
      license: item.license || '',
    },
  })
}
