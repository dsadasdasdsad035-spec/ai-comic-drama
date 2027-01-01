/**
 * 素材库「服装」模块服务端核心：
 * - SQLite 持久化（project_costume_assets 表）
 * - 6 大品类 × 7 类风格 × 4 种格式 + 1K/2K/4K 服装生成（接入统一 billing guard）
 * - 角色虚拟试穿（传入角色锚点图 + 服装纯净图，强约束锁死角色面部与发型身份，接入 billing guard）
 * - 一键保存为角色换装造型参考图（POST /api/projects/:id/characters/:charId/outfits）
 */

import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { recordPendingAsyncTask, isRecoverablePollingError } from './billing/guard.mjs'
import { markAsyncBillingJobStatus } from './billing/wallet.mjs'
import { openDb } from './db.mjs'
import { safeProjectName as safeProjectNameDefault } from './data.mjs'
import {
  MAX_REF_BYTES,
  localFileForRef as localFileForRefDefault,
  saveProjectImage as saveProjectImageDefault,
} from './media.mjs'
import {
  normalizeImageQuality,
  parseImageResolutionInput,
  pixelSizeForRatioAndResolution,
  resolveImageRequestSpec,
} from './image-resolution.mjs'

export const COSTUME_CATEGORIES = [
  { id: 'top', label: '上衣', defaultScope: 'upper' },
  { id: 'bottom', label: '裤子', defaultScope: 'lower' },
  { id: 'dress', label: '连衣裙', defaultScope: 'full' },
  { id: 'outerwear', label: '外套', defaultScope: 'upper' },
  { id: 'set', label: '套装 / 制服', defaultScope: 'full' },
  { id: 'accessory', label: '配饰', defaultScope: 'accessory' },
]

export const COSTUME_STYLES = [
  '现代日常',
  '古风汉服',
  '赛博机能',
  '奇幻礼服',
  '学院制服',
  '废土工装',
  '职场正装',
]

export const COSTUME_FORMATS = [
  {
    id: 'ghost_mannequin',
    label: '隐形人台',
    prompt:
      'invisible ghost mannequin studio photography, 3D structured garment volume, natural fabric drape and gravity folds, clean neutral light-gray seamless studio backdrop, soft diffused key light, sharp collar/cuff/hem silhouette, no human model, no head, no hands, no hanger',
  },
  {
    id: 'turnaround',
    label: '三视图',
    prompt:
      'orthographic fashion design turnaround sheet, front view, side view, and back view aligned side-by-side at identical scale, clean neutral seamless studio backdrop, consistent seam lines and proportions across all three angles, technical studio flat lighting',
  },
  {
    id: 'flat_lay',
    label: '平铺设定',
    prompt:
      'top-down overhead flat lay garment breakdown, main garment neatly laid flat with matching accessories arranged in clean visual zones, crisp tailoring folds, neutral studio mat, even overhead softbox lighting',
  },
  {
    id: 'detail',
    label: '工艺细节',
    prompt:
      'macro close-up fashion craftsmanship detail shot, highlighting embroidery stitching, metallic zippers and buckles, weave texture, seam piping, crisp micro-texture specular highlights, clean studio lighting',
  },
]

export const TRYON_SCOPES = {
  upper: {
    id: 'upper',
    label: '仅换上衣',
    prompt:
      '仅替换角色的上半身衣物（上衣/外套）为参考服装图中的款式，严格保留角色原有下装、鞋靴与配饰不变',
  },
  lower: {
    id: 'lower',
    label: '仅换下装',
    prompt:
      '仅替换角色的下半身衣物（裤装/半裙）为参考服装图中的款式，严格保留角色原有上衣、鞋靴与上半身造型不变',
  },
  full: {
    id: 'full',
    label: '全身套装',
    prompt:
      '完整替换角色的上下身服装为参考服装图中的套装/连衣裙，自然衔接领口、肩线、腰线与下摆',
  },
  accessory: {
    id: 'accessory',
    label: '叠加配饰',
    prompt:
      '在完整保留角色原有主体服装的前提下，自然穿戴参考图中的配饰（帽/包/围巾/腰带/鞋靴）',
  },
}

export const TRYON_POSE_MODES = {
  keep_pose: {
    id: 'keep_pose',
    label: '保持原图姿态',
    prompt: '严格保持原角色锚点图的站姿、身体朝向、镜头构图与背景光影一致，仅进行服装自然替换',
  },
  full_body: {
    id: 'full_body',
    label: '全身定妆站姿',
    prompt: '标准全身定妆正面站姿，从头到脚完整展示服装全貌与垂坠比例，干净棚拍中性背景',
  },
  half_body: {
    id: 'half_body',
    label: '半身中景',
    prompt: '半身中景定妆构图，重点呈现角色面部神态与上身服装领口、肩线与面料质感',
  },
}

const VALID_CATEGORIES = new Set(COSTUME_CATEGORIES.map((c) => c.id))
const VALID_FORMATS = new Set(COSTUME_FORMATS.map((f) => f.id))
const VALID_SCOPES = new Set(Object.keys(TRYON_SCOPES))
const VALID_POSES = new Set(Object.keys(TRYON_POSE_MODES))

function safeJsonParse(raw, fallback) {
  if (!raw || typeof raw !== 'string') return fallback
  try {
    return JSON.parse(raw)
  } catch {
    return fallback
  }
}

export function normalizeCategory(raw) {
  const s = String(raw || '').trim().toLowerCase()
  return VALID_CATEGORIES.has(s) ? s : 'outerwear'
}

export function normalizeFormat(raw) {
  const s = String(raw || '').trim().toLowerCase()
  return VALID_FORMATS.has(s) ? s : 'ghost_mannequin'
}

export function normalizeStyle(raw) {
  const s = String(raw || '').trim()
  return COSTUME_STYLES.includes(s) ? s : s || '现代日常'
}

export function defaultScopeForCategory(category) {
  const hit = COSTUME_CATEGORIES.find((c) => c.id === normalizeCategory(category))
  return hit ? hit.defaultScope : 'full'
}

function rowToCostumeAsset(row) {
  if (!row) return null
  const tuning = safeJsonParse(row.tuning_json, {})
  const tryOnRecords = safeJsonParse(row.tryon_records_json, [])
  const safeTuning = tuning && typeof tuning === 'object' ? tuning : {}
  const rawTakes = Array.isArray(safeTuning.imageTakes) ? safeTuning.imageTakes : []
  const imageUrl = row.image_url || ''
  const imageTakes =
    rawTakes.length > 0
      ? rawTakes
      : imageUrl
        ? [{ id: 'v1', url: imageUrl, createdAt: row.created_at }]
        : []
  return {
    id: row.id,
    projectId: row.project_id,
    name: row.name || '',
    category: normalizeCategory(row.category),
    style: row.style || '现代日常',
    format: normalizeFormat(row.format),
    prompt: row.prompt || '',
    skillId: row.skill_id || 'costume-concept-sheet',
    imageUrl,
    imageTakes,
    resolution: row.resolution || '2K',
    tuning: safeTuning,
    tryOnRecords: Array.isArray(tryOnRecords) ? tryOnRecords : [],
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

export function buildCostumeGeneratePrompt({
  name = '',
  category = 'outerwear',
  style = '现代日常',
  format = 'ghost_mannequin',
  prompt = '',
  skillId = 'costume-concept-sheet',
} = {}) {
  const catObj = COSTUME_CATEGORIES.find((c) => c.id === normalizeCategory(category)) || COSTUME_CATEGORIES[3]
  const fmtObj = COSTUME_FORMATS.find((f) => f.id === normalizeFormat(format)) || COSTUME_FORMATS[0]
  const parts = [
    `高定漫剧服装资产设定图：${name ? `「${name}」，` : ''}品类为「${catObj.label}」，时代与美术风格为「${normalizeStyle(style)}」。`,
    prompt ? `核心服装设计描述：${String(prompt).trim()}。` : '',
    `画面展示格式（${fmtObj.label}）：${fmtObj.prompt}。`,
    skillId === 'costume-concept-sheet'
      ? '严格保证版型结构准确、物理面料纹理清晰、走线工艺精致、边缘轮廓干净利落，便于后续虚拟试穿精准贴合。'
      : '',
    '禁止出现任何文字、水印、价格吊牌、多余杂物或塑料反光感。',
  ]
  return parts.filter(Boolean).join('\n')
}

export function buildCostumeTryOnPrompt({
  characterName = '',
  costumeName = '',
  category = 'outerwear',
  scope = '',
  poseMode = 'keep_pose',
  skillId = 'costume-vton-styling',
} = {}) {
  const effScope = VALID_SCOPES.has(scope) ? scope : defaultScopeForCategory(category)
  const scopeObj = TRYON_SCOPES[effScope] || TRYON_SCOPES.full
  const poseObj = TRYON_POSE_MODES[VALID_POSES.has(poseMode) ? poseMode : 'keep_pose']
  const parts = [
    `角色虚拟试穿（Virtual Try-On）：将图 2 中的目标服装${costumeName ? `「${costumeName}」` : ''}精准穿戴到图 1 的目标角色${characterName ? `「${characterName}」` : ''}身上。`,
    '【身份绝对锁定】：100% 保留图 1 角色的面部五官、神态、瞳色、眉眼比例、发型发色、肤色、体型与原始美术画风完全不变，严禁换脸或画风漂移。',
    `【分区替换范围（${scopeObj.label}）】：${scopeObj.prompt}。`,
    `【站姿与画幅（${poseObj.label}）】：${poseObj.prompt}。`,
    skillId === 'costume-vton-styling'
      ? '【IDM-VTON / CatVTON 融合规范】：100% 忠实还原图 2 服装的配色、剪裁、刺绣、扣件与面料纹理，依据角色肩宽腰线与肢体姿态生成真实自然的布料垂坠褶皱（natural fabric drape），受光方向与色温与角色面部环境光完全统一，杜绝贴图塑料感。'
      : '',
    '禁止出现文字、水印、多余肢体或服装边缘破损。',
  ]
  return parts.filter(Boolean).join('\n')
}

export function listCostumeAssets(root, projectId, { category = '', format = '', style = '', q = '' } = {}) {
  const pid = safeProjectNameDefault(projectId)
  const d = openDb(root)
  const clauses = ['project_id = ?']
  const params = [pid]

  const cat = String(category || '').trim().toLowerCase()
  if (cat && cat !== 'all' && cat !== '全部' && VALID_CATEGORIES.has(cat)) {
    clauses.push('category = ?')
    params.push(cat)
  }
  const fmt = String(format || '').trim().toLowerCase()
  if (fmt && fmt !== 'all' && fmt !== '全部' && VALID_FORMATS.has(fmt)) {
    clauses.push('format = ?')
    params.push(fmt)
  }
  const st = String(style || '').trim()
  if (st && st !== 'all' && st !== '全部') {
    clauses.push('style = ?')
    params.push(st)
  }

  const rows = d
    .prepare(
      `SELECT * FROM project_costume_assets WHERE ${clauses.join(' AND ')} ORDER BY created_at DESC`,
    )
    .all(...params)

  let list = rows.map(rowToCostumeAsset)
  const kw = String(q || '').trim().toLowerCase()
  if (kw) {
    list = list.filter((item) =>
      [item.name, item.category, item.style, item.format, item.prompt]
        .filter(Boolean)
        .join(' ')
        .toLowerCase()
        .includes(kw),
    )
  }
  return list
}

export function getCostumeAsset(root, projectId, assetId) {
  const pid = safeProjectNameDefault(projectId)
  const d = openDb(root)
  const row = d
    .prepare('SELECT * FROM project_costume_assets WHERE project_id = ? AND id = ?')
    .get(pid, String(assetId || ''))
  return rowToCostumeAsset(row)
}

export function createCostumeAsset(root, projectId, input = {}) {
  const pid = safeProjectNameDefault(projectId)
  const d = openDb(root)
  const now = new Date().toISOString()
  const id = String(input.id || `costume_${crypto.randomBytes(6).toString('hex')}`)
  const name = String(input.name || '').trim() || '未命名服装'
  const category = normalizeCategory(input.category)
  const style = normalizeStyle(input.style)
  const format = normalizeFormat(input.format)
  const prompt = String(input.prompt || '').trim()
  const skillId = String(input.skillId ?? 'costume-concept-sheet').trim()
  const imageUrl = String(input.imageUrl || '').trim()
  const resolution = String(input.resolution || '2K').trim().toUpperCase() || '2K'
  const tuningJson = JSON.stringify(input.tuning && typeof input.tuning === 'object' ? input.tuning : {})
  const tryOnRecordsJson = JSON.stringify(Array.isArray(input.tryOnRecords) ? input.tryOnRecords : [])

  d.prepare(
    `INSERT INTO project_costume_assets
     (id, project_id, name, category, style, format, prompt, skill_id, image_url, resolution, tuning_json, tryon_records_json, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    id,
    pid,
    name,
    category,
    style,
    format,
    prompt,
    skillId,
    imageUrl,
    resolution,
    tuningJson,
    tryOnRecordsJson,
    now,
    now,
  )
  return getCostumeAsset(root, pid, id)
}

export function updateCostumeAsset(root, projectId, assetId, patch = {}) {
  const pid = safeProjectNameDefault(projectId)
  const existing = getCostumeAsset(root, pid, assetId)
  if (!existing) return null
  const d = openDb(root)
  const now = new Date().toISOString()

  const next = {
    name: patch.name !== undefined ? String(patch.name).trim() || existing.name : existing.name,
    category: patch.category !== undefined ? normalizeCategory(patch.category) : existing.category,
    style: patch.style !== undefined ? normalizeStyle(patch.style) : existing.style,
    format: patch.format !== undefined ? normalizeFormat(patch.format) : existing.format,
    prompt: patch.prompt !== undefined ? String(patch.prompt).trim() : existing.prompt,
    skillId: patch.skillId !== undefined ? String(patch.skillId).trim() : existing.skillId,
    imageUrl: patch.imageUrl !== undefined ? String(patch.imageUrl).trim() : existing.imageUrl,
    resolution:
      patch.resolution !== undefined
        ? String(patch.resolution).trim().toUpperCase() || existing.resolution
        : existing.resolution,
    tuning: patch.tuning !== undefined && typeof patch.tuning === 'object' ? patch.tuning : existing.tuning,
    tryOnRecords: Array.isArray(patch.tryOnRecords) ? patch.tryOnRecords : existing.tryOnRecords,
  }

  d.prepare(
    `UPDATE project_costume_assets
     SET name = ?, category = ?, style = ?, format = ?, prompt = ?, skill_id = ?, image_url = ?, resolution = ?, tuning_json = ?, tryon_records_json = ?, updated_at = ?
     WHERE project_id = ? AND id = ?`,
  ).run(
    next.name,
    next.category,
    next.style,
    next.format,
    next.prompt,
    next.skillId,
    next.imageUrl,
    next.resolution,
    JSON.stringify(next.tuning || {}),
    JSON.stringify(next.tryOnRecords || []),
    now,
    pid,
    existing.id,
  )
  return getCostumeAsset(root, pid, existing.id)
}

export function deleteCostumeAsset(root, projectId, assetId) {
  const pid = safeProjectNameDefault(projectId)
  const d = openDb(root)
  const r = d
    .prepare('DELETE FROM project_costume_assets WHERE project_id = ? AND id = ?')
    .run(pid, String(assetId || ''))
  return (r?.changes || 0) > 0
}

export function appendCostumeTryOnRecord(root, projectId, assetId, record) {
  const existing = getCostumeAsset(root, projectId, assetId)
  if (!existing) return null
  const nextRecord = {
    id: record.id || `tryon_${crypto.randomBytes(5).toString('hex')}`,
    characterId: String(record.characterId || ''),
    characterName: String(record.characterName || ''),
    scope: String(record.scope || 'full'),
    poseMode: String(record.poseMode || 'keep_pose'),
    imageUrl: String(record.imageUrl || ''),
    createdAt: record.createdAt || new Date().toISOString(),
  }
  const records = [nextRecord, ...(existing.tryOnRecords || [])].slice(0, 30)
  return updateCostumeAsset(root, projectId, assetId, { tryOnRecords: records })
}

function resolveProjectIntId(d, projectNameOrId) {
  const pid = safeProjectNameDefault(projectNameOrId)
  const row = d.prepare('SELECT id FROM projects WHERE name = ?').get(pid)
  if (row && row.id != null) return row.id
  if (/^\d+$/.test(String(projectNameOrId || '').trim())) {
    return Number(String(projectNameOrId).trim())
  }
  return null
}

export function getProjectCharacter(root, projectId, charId) {
  const d = openDb(root)
  const projIntId = resolveProjectIntId(d, projectId)
  if (projIntId == null) return null
  const cid = String(charId || '').trim()
  if (!cid) return null
  let row = null
  if (/^\d+$/.test(cid)) {
    row = d.prepare('SELECT * FROM characters WHERE project_id = ? AND id = ?').get(projIntId, Number(cid))
  }
  if (!row) {
    row = d.prepare('SELECT * FROM characters WHERE project_id = ? AND name = ?').get(projIntId, cid)
  }
  if (!row) return null
  const referenceImages = safeJsonParse(row.reference_images, [])
  const candidates = safeJsonParse(row.candidates, [])
  return {
    row,
    projIntId,
    id: String(row.id),
    name: row.name || '',
    image: row.image || '',
    referenceImages: Array.isArray(referenceImages) ? referenceImages : [],
    candidates: Array.isArray(candidates) ? candidates : [],
  }
}

export function saveCharacterOutfit(root, projectId, charId, { name = '', costumeId = '', imageUrl = '', scope = 'full' } = {}) {
  const d = openDb(root)
  const found = getProjectCharacter(root, projectId, charId)
  if (!found) return null
  const cleanUrl = String(imageUrl || '').trim()
  if (!cleanUrl) throw new Error('imageUrl 不能为空')

  const outfit = {
    id: `outfit_${crypto.randomBytes(5).toString('hex')}`,
    name: String(name || '').trim() || '换装造型',
    costumeId: String(costumeId || '').trim(),
    imageUrl: cleanUrl,
    scope: String(scope || 'full'),
    createdAt: new Date().toISOString(),
  }

  const nextRefs = [cleanUrl, ...found.referenceImages.filter((u) => u !== cleanUrl)].slice(0, 24)
  const nextCands = [cleanUrl, ...found.candidates.filter((u) => u !== cleanUrl)].slice(0, 24)

  d.prepare('UPDATE characters SET reference_images = ?, candidates = ? WHERE project_id = ? AND id = ?').run(
    JSON.stringify(nextRefs),
    JSON.stringify(nextCands),
    found.projIntId,
    found.row.id,
  )

  return {
    outfit,
    character: {
      id: found.id,
      name: found.name,
      image: found.image,
      outfits: [outfit],
      referenceImages: nextRefs,
      candidates: nextCands,
    },
  }
}

function sendJson(res, statusCode, body) {
  if (res.writableEnded) return
  res.statusCode = statusCode
  res.setHeader('Content-Type', 'application/json; charset=utf-8')
  res.end(JSON.stringify(body))
}

async function resolveImageUrlToUploadable(refUrl, { root, localFileForRef, uploadApimartImage, apiKey, baseUrl, httpsProxy }) {
  const s = String(refUrl || '').trim()
  if (!s) throw new Error('参考图地址为空')
  if (/^https?:\/\//i.test(s)) return s
  const localPath = localFileForRef(s, root)
  if (!localPath || !fs.existsSync(localPath)) {
    throw new Error(`参考图本地文件不存在：${s}`)
  }
  const buf = fs.readFileSync(localPath)
  if (buf.length > MAX_REF_BYTES) {
    throw new Error('参考图体积超过上限')
  }
  const ext = path.extname(localPath).toLowerCase()
  const mime = ext === '.jpg' || ext === '.jpeg' ? 'image/jpeg' : ext === '.webp' ? 'image/webp' : 'image/png'
  const uploaded = await uploadApimartImage({
    apiKey,
    baseUrl,
    httpsProxy,
    buffer: buf,
    filename: path.basename(localPath),
    mime,
  })
  return typeof uploaded === 'string' ? uploaded : uploaded?.url || uploaded?.image_url || ''
}

/**
 * 注册服装资产与角色虚拟试穿路由（与 registerAssetRefineRoutes 同构）
 */
export function registerCostumeAssetRoutes(app, deps = {}) {
  const root = deps.root || process.cwd()
  const readJson = deps.readJson
  const safeProjectName = deps.safeProjectName || safeProjectNameDefault
  const localFileForRef = deps.localFileForRef || localFileForRefDefault
  const saveProjectImage = deps.saveProjectImage || saveProjectImageDefault

  async function runGuardedImageGen(req, {
    projectId,
    prompt,
    modelKey = '',
    resolution = '2K',
    ratio = '3:4',
    imageUrls = [],
    purpose = 'costume-generate',
  }) {
    const resParsed = parseImageResolutionInput(resolution)
    if (!resParsed.ok) {
      const err = new Error(resParsed.error)
      err.status = 400
      throw err
    }
    const effResolution = resParsed.resolution || '2K'
    const quality = normalizeImageQuality(effResolution)
    const picked = typeof deps.pickModel === 'function' ? deps.pickModel(modelKey) : null
    const effModel = picked?.entry?.model || picked?.model || deps.defaultImageModel || 'gemini-3-pro-image-preview'
    const providerObj =
      picked?.provider && typeof picked.provider === 'object'
        ? picked.provider
        : { id: 'apimart', label: 'APIMart', kind: 'apimart', baseUrl: '' }
    const provider = typeof picked?.provider === 'string' ? picked.provider : providerObj.id || 'apimart'

    let billCtx = null
    if (typeof deps.billingDecision === 'function' && typeof deps.guardImage === 'function') {
      const decision = deps.billingDecision(req, { provider, model: effModel, purpose })
      if (decision?.shouldCharge) {
        billCtx = deps.guardImage({
          req,
          userId: decision.userId,
          projectId,
          model: effModel,
          resolution: effResolution,
          count: 1,
          purpose,
        })
        if (billCtx && billCtx.ok === false) {
          const err = new Error(billCtx.message || '积分余额不足')
          err.status = billCtx.status || 402
          err.code = billCtx.code || 'INSUFFICIENT_CREDITS'
          err.billing = billCtx
          throw err
        }
      }
    }

    try {
      // 允许测试环境注入 mockGenerateImage，避免真实扣费
      if (typeof deps.mockGenerateImage === 'function') {
        const mocked = await deps.mockGenerateImage({
          projectId,
          prompt,
          model: effModel,
          resolution: effResolution,
          ratio,
          imageUrls,
          purpose,
        })
        if (billCtx && typeof deps.finalizeImage === 'function') {
          deps.finalizeImage(billCtx, { count: 1 })
        }
        return mocked
      }

      const apiKey = typeof deps.providerKey === 'function' ? deps.providerKey(providerObj) : ''
      if (!apiKey) {
        const msg =
          typeof deps.missingKeyMessage === 'function'
            ? deps.missingKeyMessage(providerObj)
            : '缺少 APIMart API Key'
        const err = new Error(msg)
        err.status = 400
        throw err
      }
      const baseUrl = typeof deps.resolveApimartBaseUrl === 'function' ? deps.resolveApimartBaseUrl() : 'https://api.apimart.ai'
      const httpsProxy = typeof deps.resolveApimartHttpsProxy === 'function' ? deps.resolveApimartHttpsProxy() : ''

      const uploadedUrls = []
      for (const u of imageUrls) {
        const resolved = await resolveImageUrlToUploadable(u, {
          root,
          localFileForRef,
          uploadApimartImage: deps.uploadApimartImage,
          apiKey,
          baseUrl,
          httpsProxy,
        })
        if (resolved) uploadedUrls.push(resolved)
      }

      const spec = resolveImageRequestSpec({
        model: effModel,
        ratio,
        resolution: effResolution,
        quality,
      })
      const payload = deps.buildApimartImagePayload({
        model: effModel,
        prompt,
        ratio,
        resolution: spec?.apimartResolution || effResolution,
        quality: spec?.apimartQuality || quality,
        refUrls: uploadedUrls,
        n: 1,
      })
      const submitted = await deps.submitApimartImage({ apiKey, baseUrl, httpsProxy, payload })
      const taskId = submitted?.taskId || submitted?.task_id || submitted?.id || submitted?.data?.task_id
      const submittedTaskId = String(taskId || '').trim()
      if (submittedTaskId && billCtx && !billCtx.skipBilling) {
        recordPendingAsyncTask(billCtx, {
          upstreamTaskId: submittedTaskId,
          kind: 'costume',
          pollEndpoint: '/v1/tasks/',
          model: effModel,
          res: spec?.billingSpecKey || effResolution,
          projectId,
          targetMeta: { purpose, prefix: purpose === 'costume-tryon' ? 'costume-tryon' : 'costume' },
        })
      }
      const done = submitted?.url
        ? { result: { images: [{ url: [submitted.url] }] } }
        : await deps.pollApimartTask({
            apiKey,
            baseUrl,
            httpsProxy,
            taskId,
            timeoutMs: deps.upstreamTimeoutMs || 180_000,
          })
      const urls = deps.imageUrlsFromTask(done)
      if (!urls || !urls.length) throw new Error('上游未返回生成图片地址')
      const dl = await deps.downloadApimartResult({
        url: urls[0],
        httpsProxy,
      })
      const imgBytes = dl?.bytes || dl?.buf || dl?.buffer
      const ext = /jpeg|jpg/i.test(dl?.contentType || '')
        ? 'jpg'
        : /webp/i.test(dl?.contentType || '')
          ? 'webp'
          : String(dl?.ext || 'png').replace(/^\./, '') || 'png'
      const prefix = purpose === 'costume-tryon' ? 'costume-tryon' : 'costume'
      const saved = saveProjectImage(root, projectId, imgBytes, ext, prefix)
      if (billCtx && typeof deps.finalizeImage === 'function') {
        deps.finalizeImage(billCtx, { count: 1, taskData: done })
      }
      if (submittedTaskId) {
        try {
          markAsyncBillingJobStatus(submittedTaskId, 'settled', { resultUrl: saved.url || saved })
        } catch {
          /* ignore */
        }
      }
      return {
        imageUrl: saved.url || saved,
        model: effModel,
        resolution: effResolution,
        ...(submittedTaskId ? { upstreamTaskId: submittedTaskId, taskId: submittedTaskId } : {}),
      }
    } catch (err) {
      const errTaskId = String(err?.taskId || err?.upstreamTaskId || '').trim()
      const recoverable = Boolean(errTaskId) && isRecoverablePollingError(err, false)
      if (!recoverable && billCtx && typeof deps.releaseHold === 'function') {
        try {
          deps.releaseHold(billCtx, err?.message || 'costume-gen-failed')
        } catch {
          /* ignore release error */
        }
        if (errTaskId) {
          try {
            markAsyncBillingJobStatus(errTaskId, 'released', { errorMessage: err?.message || 'costume-gen-failed' })
          } catch {
            /* ignore */
          }
        }
      }
      throw err
    }
  }

  async function handleHttp(req, res, urlOverride) {
    const rawUrl = urlOverride || req.url || ''
    const pathname = String(rawUrl).split('?')[0]

    // 1) POST /api/projects/:id/characters/:charId/outfits
    const outfitMatch = pathname.match(/^\/api\/projects\/([^/]+)\/characters\/([^/]+)\/outfits$/)
    if (outfitMatch) {
      if (req.method !== 'POST') {
        sendJson(res, 405, { ok: false, message: '只支持 POST' })
        return true
      }
      try {
        const projectId = safeProjectName(decodeURIComponent(outfitMatch[1]))
        const charId = decodeURIComponent(outfitMatch[2])
        const body = (await readJson(req)) || {}
        const result = saveCharacterOutfit(root, projectId, charId, {
          name: body.name || body.costumeName || '换装造型',
          costumeId: body.costumeId || '',
          imageUrl: body.imageUrl || '',
          scope: body.scope || 'full',
        })
        if (!result) {
          sendJson(res, 404, { ok: false, message: `角色不存在：${charId}` })
          return true
        }
        sendJson(res, 201, { ok: true, ...result })
      } catch (e) {
        sendJson(res, e?.status || 400, { ok: false, message: e?.message || String(e) })
      }
      return true
    }

    // 2) POST /api/projects/:id/costume-assets/:assetId/try-on
    const tryOnMatch = pathname.match(/^\/api\/projects\/([^/]+)\/costume-assets\/([^/]+)\/try-on$/)
    if (tryOnMatch) {
      if (req.method !== 'POST') {
        sendJson(res, 405, { ok: false, message: '只支持 POST' })
        return true
      }
      try {
        const projectId = safeProjectName(decodeURIComponent(tryOnMatch[1]))
        const assetId = decodeURIComponent(tryOnMatch[2])
        const body = (await readJson(req)) || {}
        const costume = getCostumeAsset(root, projectId, assetId)
        if (!costume) {
          sendJson(res, 404, { ok: false, message: '服装资产不存在' })
          return true
        }
        if (!costume.imageUrl) {
          sendJson(res, 400, { ok: false, message: '该服装尚未生成图片，无法试穿' })
          return true
        }
        const charId = String(body.characterId || '').trim()
        if (!charId) {
          sendJson(res, 400, { ok: false, message: '请先选择试穿角色（characterId）' })
          return true
        }
        const character = getProjectCharacter(root, projectId, charId)
        if (!character) {
          sendJson(res, 404, { ok: false, message: `角色不存在：${charId}` })
          return true
        }
        const charAnchorUrl = String(body.characterImageUrl || character.image || '').trim()
        if (!charAnchorUrl) {
          sendJson(res, 400, { ok: false, message: `角色「${character.name || charId}」缺少参考锚点图，请先生成角色图` })
          return true
        }

        const scope = VALID_SCOPES.has(body.scope) ? body.scope : defaultScopeForCategory(costume.category)
        const poseMode = VALID_POSES.has(body.poseMode) ? body.poseMode : 'keep_pose'
        const skillId = String(body.skillId ?? 'costume-vton-styling').trim()
        const resolution = String(body.resolution || '2K').trim().toUpperCase()
        const prompt = buildCostumeTryOnPrompt({
          characterName: character.name,
          costumeName: costume.name,
          category: costume.category,
          scope,
          poseMode,
          skillId,
        })

        const gen = await runGuardedImageGen(req, {
          projectId,
          prompt,
          modelKey: String(body.modelKey || body.model || ''),
          resolution,
          ratio: poseMode === 'half_body' ? '3:4' : '3:4',
          imageUrls: [charAnchorUrl, costume.imageUrl],
          purpose: 'costume-tryon',
        })

        const record = {
          id: `tryon_${crypto.randomBytes(5).toString('hex')}`,
          characterId: character.id,
          characterName: character.name,
          scope,
          poseMode,
          imageUrl: gen.imageUrl,
          createdAt: new Date().toISOString(),
        }
        const updatedAsset = appendCostumeTryOnRecord(root, projectId, assetId, record)
        sendJson(res, 200, {
          ok: true,
          imageUrl: gen.imageUrl,
          record,
          asset: updatedAsset,
          prompt,
        })
      } catch (e) {
        sendJson(res, e?.status || 500, {
          ok: false,
          code: e?.code || undefined,
          message: e?.message || String(e),
        })
      }
      return true
    }

    // 3) GET/POST/PUT/DELETE /api/projects/:id/costume-assets/:assetId?
    const assetMatch = pathname.match(/^\/api\/projects\/([^/]+)\/costume-assets(?:\/([^/]+))?$/)
    if (!assetMatch) return false

    try {
      const projectId = safeProjectName(decodeURIComponent(assetMatch[1]))
      const assetId = assetMatch[2] ? decodeURIComponent(assetMatch[2]) : ''
      const q = new URL(rawUrl, 'http://x').searchParams

      if (!assetId && req.method === 'GET') {
        const assets = listCostumeAssets(root, projectId, {
          category: q.get('category') || '',
          format: q.get('format') || '',
          style: q.get('style') || '',
          q: q.get('q') || '',
        })
        sendJson(res, 200, {
          ok: true,
          projectId,
          assets,
          categories: COSTUME_CATEGORIES,
          styles: COSTUME_STYLES,
          formats: COSTUME_FORMATS,
        })
        return true
      }

      if (!assetId && req.method === 'POST') {
        const body = (await readJson(req)) || {}
        const shouldGenerate = Boolean(body.generate) || (!body.imageUrl && Boolean(String(body.prompt || '').trim()))
        let imageUrl = String(body.imageUrl || '').trim()
        const resolution = String(body.resolution || '2K').trim().toUpperCase() || '2K'
        const category = normalizeCategory(body.category)
        const style = normalizeStyle(body.style)
        const format = normalizeFormat(body.format)
        const skillId = String(body.skillId ?? 'costume-concept-sheet').trim()

        if (shouldGenerate) {
          const compiledPrompt = buildCostumeGeneratePrompt({
            name: body.name || '',
            category,
            style,
            format,
            prompt: body.prompt || '',
            skillId,
          })
          const gen = await runGuardedImageGen(req, {
            projectId,
            prompt: compiledPrompt,
            modelKey: String(body.modelKey || body.model || ''),
            resolution,
            ratio: format === 'turnaround' ? '16:9' : '3:4',
            imageUrls: [],
            purpose: 'costume-generate',
          })
          imageUrl = gen.imageUrl
        }

        const asset = createCostumeAsset(root, projectId, {
          name: body.name || `${style}${COSTUME_CATEGORIES.find((c) => c.id === category)?.label || '服装'}`,
          category,
          style,
          format,
          prompt: body.prompt || '',
          skillId,
          imageUrl,
          resolution,
          tuning: body.tuning || {},
        })
        sendJson(res, 201, { ok: true, asset })
        return true
      }

      if (assetId && req.method === 'GET') {
        const asset = getCostumeAsset(root, projectId, assetId)
        if (!asset) {
          sendJson(res, 404, { ok: false, message: '服装资产不存在' })
          return true
        }
        sendJson(res, 200, { ok: true, asset })
        return true
      }

      if (assetId && (req.method === 'PUT' || req.method === 'PATCH')) {
        const body = (await readJson(req)) || {}
        const asset = updateCostumeAsset(root, projectId, assetId, body)
        if (!asset) {
          sendJson(res, 404, { ok: false, message: '服装资产不存在' })
          return true
        }
        sendJson(res, 200, { ok: true, asset })
        return true
      }

      if (assetId && req.method === 'DELETE') {
        const deleted = deleteCostumeAsset(root, projectId, assetId)
        if (!deleted) {
          sendJson(res, 404, { ok: false, message: '服装资产不存在' })
          return true
        }
        sendJson(res, 200, { ok: true, deleted: true, id: assetId })
        return true
      }

      sendJson(res, 405, { ok: false, message: '不支持的请求方法' })
      return true
    } catch (e) {
      sendJson(res, e?.status || 500, {
        ok: false,
        code: e?.code || undefined,
        message: e?.message || String(e),
      })
      return true
    }
  }

  return handleHttp
}
