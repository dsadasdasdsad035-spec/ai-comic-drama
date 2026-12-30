#!/usr/bin/env node
/**
 * 提示词案例库（Prompt Case Library）专项回归验证脚本：
 * 1. 预置高频分类幂等初始化
 * 2. requireAdmin 权限隔离（匿名 401 / 普通会员 403 / 管理员 200/201）
 * 3. 分类 CRUD + 排序 + 删除迁移
 * 4. 案例 CRUD + 媒体上传 + 批量导入
 * 5. 全文搜索（流体/粒子/转场/景别）+ 多维筛选 + 详情
 * 6. /case-media/* 静态映射与 Range 206 视频拖动播放
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'verify-prompt-cases-'))
const mediaDir = path.join(tmpDir, 'case-media')
process.env.SB_STATE_ROOT = path.join(tmpDir, 'state')
process.env.CASE_MEDIA_DIR = mediaDir

process.env.BILLING_ADMIN_EMAIL = 'admin@verify.local'

const { ensureBillingDb } = await import('./server/billing/db.mjs')
const { registerUser, loginUser } = await import('./server/billing/auth.mjs')
const { handleCaseMediaHttp, handlePromptCasesHttp } = await import('./server/prompt-cases.mjs')

const db = ensureBillingDb(tmpDir)

// 创建测试用管理员与普通会员
registerUser('admin@verify.local', 'VerifyPass123!')
registerUser('member@verify.local', 'VerifyPass123!')
db.prepare("UPDATE users SET role = 'admin' WHERE email = 'admin@verify.local'").run()
db.prepare("UPDATE users SET role = 'member' WHERE email = 'member@verify.local'").run()

const adminSession = loginUser('admin@verify.local', 'VerifyPass123!')
const memberSession = loginUser('member@verify.local', 'VerifyPass123!')

function readJson(req) {
  return new Promise((resolve, reject) => {
    const chunks = []
    req.on('data', (c) => chunks.push(c))
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8').trim()
      if (!raw) return resolve({})
      try {
        resolve(JSON.parse(raw))
      } catch (e) {
        reject(e)
      }
    })
    req.on('error', reject)
  })
}

const server = http.createServer(async (req, res) => {
  const url = req.url || '/'
  if (await handleCaseMediaHttp(req, res, url, tmpDir)) return
  if (await handlePromptCasesHttp(req, res, url, readJson, tmpDir)) return
  res.statusCode = 404
  res.end('Not Found')
})

await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
const { port } = server.address()
const base = `http://127.0.0.1:${port}`

async function api(p, opts = {}) {
  const res = await fetch(`${base}${p}`, opts)
  const text = await res.text()
  let json = null
  try {
    json = JSON.parse(text)
  } catch {
    /* non-json */
  }
  return { status: res.status, headers: res.headers, text, json }
}

const adminHeaders = { Cookie: `sb_session=${adminSession.token}` }
const memberHeaders = { Cookie: `sb_session=${memberSession.token}` }

try {
  // 1. 公开分类列表（幂等预置）
  const catsRes = await api('/api/prompt-cases/categories')
  assert.equal(catsRes.status, 200)
  assert.equal(catsRes.json.ok, true)
  assert.ok(catsRes.json.categories.length >= 8, '应预置至少 8 个高频分类')
  const fluidCat = catsRes.json.categories.find((c) => c.name === '流体粒子')
  assert.ok(fluidCat, '应包含预置分类「流体粒子」')

  // 2. requireAdmin 权限隔离
  const anonCreate = await api('/api/admin/prompt-cases/categories', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: '非法分类' }),
  })
  assert.equal(anonCreate.status, 401, '未登录调管理员接口应返回 401')

  const memberCreate = await api('/api/admin/prompt-cases/categories', {
    method: 'POST',
    headers: { ...memberHeaders, 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: '越权分类' }),
  })
  assert.equal(memberCreate.status, 403, '普通会员调管理员接口应返回 403')

  // 3. 管理员分类 CRUD + 排序
  const newCatRes = await api('/api/admin/prompt-cases/categories', {
    method: 'POST',
    headers: { ...adminHeaders, 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: '测试自定义特效' }),
  })
  assert.equal(newCatRes.status, 201)
  const customCatId = newCatRes.json.category.id

  const renameCatRes = await api(`/api/admin/prompt-cases/categories/${customCatId}`, {
    method: 'PUT',
    headers: { ...adminHeaders, 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: '测试重命名特效' }),
  })
  assert.equal(renameCatRes.status, 200)
  assert.equal(renameCatRes.json.category.name, '测试重命名特效')

  const reorderRes = await api('/api/admin/prompt-cases/categories/reorder', {
    method: 'PUT',
    headers: { ...adminHeaders, 'Content-Type': 'application/json' },
    body: JSON.stringify({ ids: [customCatId, fluidCat.id] }),
  })
  assert.equal(reorderRes.status, 200)

  // 4. 管理员上传媒体 + Range 206 验证
  const fakeMp4 = Buffer.from('0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz')
  const uploadRes = await api('/api/admin/prompt-cases/upload', {
    method: 'POST',
    headers: {
      ...adminHeaders,
      'Content-Type': 'video/mp4',
      'X-File-Name': encodeURIComponent('demo-fluid.mp4'),
    },
    body: fakeMp4,
  })
  assert.equal(uploadRes.status, 201)
  assert.ok(uploadRes.json.url.startsWith('/case-media/'), '上传 URL 应以 /case-media/ 开头')

  const fullMedia = await fetch(`${base}${uploadRes.json.url}`)
  assert.equal(fullMedia.status, 200)
  assert.equal(fullMedia.headers.get('accept-ranges'), 'bytes')
  assert.equal(await fullMedia.text(), fakeMp4.toString())

  const rangeMedia = await fetch(`${base}${uploadRes.json.url}`, {
    headers: { Range: 'bytes=10-19' },
  })
  assert.equal(rangeMedia.status, 206, '带 Range 头应返回 206 Partial Content')
  assert.equal(rangeMedia.headers.get('content-range'), `bytes 10-19/${fakeMp4.length}`)
  assert.equal(await rangeMedia.text(), 'ABCDEFGHIJ')

  const invalidRange = await fetch(`${base}${uploadRes.json.url}`, {
    headers: { Range: 'bytes=9999-10000' },
  })
  assert.equal(invalidRange.status, 416, '越界 Range 应返回 416')

  // 5. 管理员案例 CRUD + 批量导入
  const createCaseRes = await api('/api/admin/prompt-cases', {
    method: 'POST',
    headers: { ...adminHeaders, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      title: '液态金属流体粒子炸裂',
      category_id: fluidCat.id,
      media_type: 'video',
      media_url: uploadRes.json.url,
      duration_sec: 5.0,
      aspect_ratio: '16:9',
      model_hint: 'Seedance 2.5',
      tags: ['流体', '粒子', '微距'],
      video_prompt: '高速摄影微距镜头，液态银色金属流体在暗黑摄影棚中炸裂成金色粒子',
      image_prompt: '暗黑棚拍，悬浮的液态金属球体，极致镜面反射',
      ref_assets: [
        { kind: 'image_ref', label: '首帧风格图', url: '/case-media/ref-1.png' },
        { kind: 'ref_audio', label: '金属粒子音效', url: '/case-media/ref-1.mp3' },
      ],
    }),
  })
  assert.equal(createCaseRes.status, 201)
  const caseId = createCaseRes.json.item.id

  const importRes = await api('/api/admin/prompt-cases/import', {
    method: 'POST',
    headers: { ...adminHeaders, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      items: [
        {
          title: '一镜到底导演转场穿梭',
          category: '导演转场',
          media_type: 'video',
          media_url: uploadRes.json.url,
          tags: ['转场', '景别', '一镜到底'],
          video_prompt: '无缝遮挡转场，大远景快速推镜至特写景别',
          source_url: 'https://higgsfield.ai/example/transition-1',
        },
        {
          title: '赛博朋克流体霓虹静帧',
          category: '场景视觉',
          media_type: 'image',
          media_url: '/case-media/cyber-fluid.png',
          tags: ['流体', '赛博朋克'],
          image_prompt: '霓虹流体光影反射在潮湿的赛博街道',
        },
        {
          title: '史诗管弦乐转场配乐',
          category: '配乐与音效',
          media_type: 'music',
          media_url: '/case-media/epic-music.mp3',
          tags: ['配乐', '转场'],
          video_prompt: '宏大交响乐推高情绪',
        },
        {
          title: '液态金属流体碰撞音效',
          category: '配乐与音效',
          media_type: 'audio',
          media_url: '/case-media/fluid-sfx.wav',
          tags: ['流体', '音效'],
          video_prompt: '清脆的金属流体碰撞与粒子消散声',
        },
      ],
    }),
  })
  assert.equal(importRes.status, 200)
  assert.equal(importRes.json.inserted, 4)

  // 6. 公开全文搜索 + 多维筛选（q / mediaType / type / categoryId 组合）+ 详情
  const searchFluid = await api('/api/prompt-cases?q=' + encodeURIComponent('流体'))
  assert.equal(searchFluid.status, 200)
  assert.equal(searchFluid.json.total, 3, '搜索「流体」应命中 video/image/audio 共 3 条')

  const searchTransition = await api('/api/prompt-cases?q=' + encodeURIComponent('转场'))
  assert.equal(searchTransition.status, 200)
  assert.equal(searchTransition.json.total, 2, '搜索「转场」应命中 2 条')

  const searchShot = await api('/api/prompt-cases?q=' + encodeURIComponent('景别'))
  assert.equal(searchShot.status, 200)
  assert.equal(searchShot.json.total, 1)
  assert.equal(searchShot.json.items[0].title, '一镜到底导演转场穿梭')

  // mediaType 筛选（video / image / music / audio）
  for (const [mt, expectedCount] of [
    ['video', 2],
    ['image', 1],
    ['music', 1],
    ['audio', 1],
  ]) {
    const byMediaType = await api(`/api/prompt-cases?mediaType=${mt}`)
    assert.equal(byMediaType.status, 200)
    assert.equal(byMediaType.json.total, expectedCount, `mediaType=${mt} 应返回 ${expectedCount} 条`)
    assert.ok(byMediaType.json.items.every((it) => it.media_type === mt), `mediaType=${mt} 返回项类型必须一致`)
  }

  // 兼容旧参数 type=image
  const byLegacyType = await api('/api/prompt-cases?type=image')
  assert.equal(byLegacyType.status, 200)
  assert.equal(byLegacyType.json.total, 1)
  assert.equal(byLegacyType.json.items[0].media_type, 'image')

  // categoryId 筛选（含 category 别名兼容）
  const byCat = await api(`/api/prompt-cases?categoryId=${encodeURIComponent(fluidCat.id)}`)
  assert.equal(byCat.status, 200)
  assert.equal(byCat.json.total, 1)
  assert.equal(byCat.json.items[0].id, caseId)

  const byCatAlias = await api(`/api/prompt-cases?category=${encodeURIComponent(fluidCat.id)}`)
  assert.equal(byCatAlias.status, 200)
  assert.equal(byCatAlias.json.total, 1)
  assert.equal(byCatAlias.json.items[0].id, caseId)

  // 按 mediaType / type 动态统计分类 case_count，且每个 count > 0 的分类筛选结果与计数一致
  const catsAll = await api('/api/prompt-cases/categories')
  assert.equal(catsAll.status, 200)
  assert.equal(catsAll.json.totalCount, 5)

  const catsVideo = await api('/api/prompt-cases/categories?mediaType=video')
  assert.equal(catsVideo.status, 200)
  assert.equal(catsVideo.json.totalCount, 2, 'video 类型总计数应为 2')
  const videoNonEmpty = catsVideo.json.categories.filter((c) => c.case_count > 0)
  assert.equal(videoNonEmpty.length, 2, 'video 类型下应有 2 个非空分类（流体粒子、导演转场）')
  for (const cat of videoNonEmpty) {
    const checkList = await api(`/api/prompt-cases?mediaType=video&categoryId=${encodeURIComponent(cat.id)}`)
    assert.equal(checkList.status, 200)
    assert.equal(checkList.json.total, cat.case_count, `video 分类 ${cat.name} 列表数应与 case_count 一致`)
  }

  const catsImage = await api('/api/prompt-cases/categories?type=image')
  assert.equal(catsImage.status, 200)
  assert.equal(catsImage.json.totalCount, 1, 'image 类型总计数应为 1')
  const imageNonEmpty = catsImage.json.categories.filter((c) => c.case_count > 0)
  assert.equal(imageNonEmpty.length, 1, 'image 类型下应仅有 1 个非空分类（场景视觉）')
  assert.equal(imageNonEmpty[0].name, '场景视觉')
  const fluidInImage = catsImage.json.categories.find((c) => c.id === fluidCat.id)
  assert.equal(fluidInImage?.case_count, 0, 'image 类型下「流体粒子」计数应为 0')

  // 组合筛选：q + mediaType + categoryId
  const combined = await api(
    `/api/prompt-cases?q=${encodeURIComponent('流体')}&mediaType=video&categoryId=${encodeURIComponent(fluidCat.id)}`,
  )
  assert.equal(combined.status, 200)
  assert.equal(combined.json.total, 1)
  assert.equal(combined.json.items[0].id, caseId)

  const combinedMismatch = await api(
    `/api/prompt-cases?q=${encodeURIComponent('流体')}&mediaType=image&categoryId=${encodeURIComponent(fluidCat.id)}`,
  )
  assert.equal(combinedMismatch.status, 200)
  assert.equal(combinedMismatch.json.total, 0, '组合条件不匹配时应返回 0 条')

  // 回归断言：server/app.ts 调用 handlePromptCasesHttp 必须传入保留 query 的 req.url
  const appSource = fs.readFileSync(path.join(process.cwd(), 'server', 'app.ts'), 'utf8')
  assert.match(
    appSource,
    /handlePromptCasesHttp\(\s*req\s*,\s*res\s*,\s*req\.url\b/,
    'server/app.ts 调用 handlePromptCasesHttp 必须传入包含 query string 的 req.url',
  )

  const detailRes = await api(`/api/prompt-cases/${caseId}`)
  assert.equal(detailRes.status, 200)
  assert.equal(detailRes.json.item.ref_assets.length, 2)

  // 更新与删除
  const updateCaseRes = await api(`/api/admin/prompt-cases/${caseId}`, {
    method: 'PUT',
    headers: { ...adminHeaders, 'Content-Type': 'application/json' },
    body: JSON.stringify({ title: '液态金属流体粒子炸裂（精修版）' }),
  })
  assert.equal(updateCaseRes.status, 200)
  assert.equal(updateCaseRes.json.item.title, '液态金属流体粒子炸裂（精修版）')

  const delCaseRes = await api(`/api/admin/prompt-cases/${caseId}`, {
    method: 'DELETE',
    headers: adminHeaders,
  })
  assert.equal(delCaseRes.status, 200)

  const delCatRes = await api(`/api/admin/prompt-cases/categories/${customCatId}`, {
    method: 'DELETE',
    headers: adminHeaders,
  })
  assert.equal(delCatRes.status, 200)

  console.log('✅ verify-prompt-cases.mjs 全部断言通过（分类 CRUD / 案例 CRUD / 批量导入 / 全文搜索 / requireAdmin 权限隔离 / Range 206）')
} finally {
  server.close()
  fs.rmSync(tmpDir, { recursive: true, force: true })
}
