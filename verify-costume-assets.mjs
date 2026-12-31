/**
 * 服装资产全链路验证脚本（零真实上游扣费）：
 * 1. 技能包完整性 + SkillSelect costume 场景白名单校验
 * 2. 服装资产 CRUD（SQLite project_costume_assets 表 + GET/POST/PUT/DELETE）
 * 3. /api/assets/refine 支持 assetKind: 'costume' + costumeTuning（含 presets & prompt 编译）
 * 4. 角色虚拟试穿（/try-on）+ 身份锁定提示词 + 试穿历史记录 + 角色换装造型沉淀（/characters/:charId/outfits）
 * 5. Billing Guard（积分不足 402 拦截 + 成功 finalize + 失败自动冲正 releaseHold）
 * 6. 零硬编码色值静态检查（src/assets/costumeAssets.css）
 */

import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { EventEmitter } from 'node:events'
import { openDb } from './server/db.mjs'
import {
  buildCostumeGeneratePrompt,
  buildCostumeTryOnPrompt,
  registerCostumeAssetRoutes,
} from './server/costume-assets.mjs'
import {
  ASSET_REFINE_COSTUME_PRESETS,
  buildAssetRefinePrompt,
  validateAssetRefineInput,
} from './server/asset-refine.mjs'

function makeReq(method, url, body = null) {
  const req = new EventEmitter()
  req.method = method
  req.url = url
  req.headers = { 'content-type': 'application/json' }
  req._body = body
  return req
}

function makeRes() {
  const res = {
    statusCode: 200,
    headers: {},
    writableEnded: false,
    bodyText: '',
    setHeader(k, v) {
      this.headers[k.toLowerCase()] = v
    },
    end(chunk = '') {
      this.bodyText += String(chunk)
      this.writableEnded = true
    },
    json() {
      return JSON.parse(this.bodyText || '{}')
    },
  }
  return res
}

async function main() {
  // 1. 技能包与 SkillSelect 白名单
  const conceptSkill = fs.readFileSync(path.resolve('skills/costume-concept-sheet/SKILL.md'), 'utf8')
  const vtonSkill = fs.readFileSync(path.resolve('skills/costume-vton-styling/SKILL.md'), 'utf8')
  assert.match(conceptSkill, /name:\s*costume-concept-sheet/)
  assert.match(vtonSkill, /name:\s*costume-vton-styling/)
  const skillSelectSrc = fs.readFileSync(path.resolve('src/SkillSelect.tsx'), 'utf8')
  assert.match(skillSelectSrc, /costume:\s*\['costume-concept-sheet',\s*'costume-vton-styling'\]/)
  console.log('✓ 1. 服装技能包与 SkillSelect costume 白名单校验通过')

  // 2. 零硬编码色值检查
  const cssText = fs.readFileSync(path.resolve('src/assets/costumeAssets.css'), 'utf8')
  const hexMatch = cssText.match(/#[0-9a-fA-F]{3,8}\b/g)
  const rgbMatch = cssText.match(/\brgba?\s*\(/gi)
  const hslMatch = cssText.match(/\bhsla?\s*\(/gi)
  assert.equal(hexMatch, null, `costumeAssets.css 发现硬编码 hex 色值: ${hexMatch}`)
  assert.equal(rgbMatch, null, `costumeAssets.css 发现硬编码 rgb 色值: ${rgbMatch}`)
  assert.equal(hslMatch, null, `costumeAssets.css 发现硬编码 hsl 色值: ${hslMatch}`)
  console.log('✓ 2. src/assets/costumeAssets.css 零硬编码色值校验通过')

  // 3. refine costumeTuning 与 presets 校验
  assert.equal(Object.keys(ASSET_REFINE_COSTUME_PRESETS).length, 4)
  const rawRefineBody = {
    projectId: 'demo',
    assetId: 'c1',
    assetName: '赛博机能风衣',
    assetKind: 'costume',
    sourceImageUrl: '/generated/costume-demo.png',
    mode: 'preset',
    preset: 'cyber_techwear',
    costumeTuning: {
      silhouette: 'structured_shoulder',
      primaryColor: '雾霾蓝',
      secondaryColor: '银灰滚边',
      fabric: 'techwear_shell',
      collar: 'mandarin',
      sleeve: 'tech_cuff',
      hem: 'slit',
    },
  }
  const refineInput = validateAssetRefineInput(rawRefineBody)
  assert.equal(refineInput.assetKind, 'costume')
  assert.equal(refineInput.costumeTuning?.fabric, 'techwear_shell')
  const compiledRefine = buildAssetRefinePrompt(rawRefineBody)
  const refinePromptText = String(compiledRefine.appliedPrompt || compiledRefine.prompt || '')
  assert.match(refinePromptText, /立体垫肩/)
  assert.match(refinePromptText, /雾霾蓝/)
  assert.match(refinePromptText, /冲锋布/)
  assert.match(refinePromptText, /立领/)
  console.log('✓ 3. asset-refine costumeTuning 与 4 套服装预设编译校验通过')

  // 4. 临时 SQLite 环境测试 CRUD + try-on + outfits + billing guard
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'costume-verify-'))
  const db = openDb(tmpRoot)
  const now = new Date().toISOString()
  const projInfo = db
    .prepare(`INSERT INTO projects (name, created_at, updated_at) VALUES (?, ?, ?)`)
    .run('proj1', now, now)
  const projIntId = Number(projInfo.lastInsertRowid)
  const charInfo = db
    .prepare(`INSERT INTO characters (project_id, name, image, sort) VALUES (?, ?, ?, ?)`)
    .run(projIntId, '林小橘', '/generated/char-anchor.png', 0)
  const charId = String(charInfo.lastInsertRowid)

  let guardMode = 'allow'
  const billingEvents = []
  const handler = registerCostumeAssetRoutes(null, {
    root: tmpRoot,
    readJson: async (req) => req._body,
    billingDecision: () => ({ shouldCharge: true, userId: 'u1' }),
    guardImage: (ctx) => {
      billingEvents.push({ type: 'guard', purpose: ctx.purpose })
      if (guardMode === 'insufficient') {
        return { ok: false, status: 402, code: 'INSUFFICIENT_CREDITS', message: '积分余额不足' }
      }
      return { ok: true, holdId: `hold_${billingEvents.length}` }
    },
    finalizeImage: (ctx) => {
      billingEvents.push({ type: 'finalize', holdId: ctx.holdId })
    },
    releaseHold: (ctx, reason) => {
      billingEvents.push({ type: 'release', holdId: ctx.holdId, reason })
    },
    mockGenerateImage: async ({ purpose }) => {
      if (guardMode === 'fail_gen') throw new Error('mock upstream failure')
      return {
        imageUrl: purpose === 'costume-tryon' ? '/generated/tryon-result.png' : '/generated/costume-1.png',
        model: 'mock-image',
        resolution: '2K',
      }
    },
  })

  // 4a. POST 生成服装（成功 + billing guard finalize）
  const genReq = makeReq('POST', '/api/projects/proj1/costume-assets', {
    name: '赛博机能风衣',
    category: 'outerwear',
    style: '赛博机能',
    format: 'ghost_mannequin',
    prompt: '暗黑哑光冲锋布长款机能风衣',
    resolution: '2K',
    generate: true,
  })
  const genRes = makeRes()
  assert.equal(await handler(genReq, genRes), true)
  assert.equal(genRes.statusCode, 201)
  const created = genRes.json().asset
  assert.equal(created.name, '赛博机能风衣')
  assert.equal(created.imageUrl, '/generated/costume-1.png')
  assert.equal(billingEvents.filter((e) => e.type === 'finalize').length, 1)

  // 4b. GET 列表与筛选
  const listRes = makeRes()
  await handler(makeReq('GET', '/api/projects/proj1/costume-assets?category=outerwear&format=ghost_mannequin'), listRes)
  assert.equal(listRes.statusCode, 200)
  assert.equal(listRes.json().assets.length, 1)

  // 4c. PUT 更新
  const putRes = makeRes()
  await handler(
    makeReq('PUT', `/api/projects/proj1/costume-assets/${created.id}`, { name: '赛博机能风衣 Pro' }),
    putRes,
  )
  assert.equal(putRes.statusCode, 200)
  assert.equal(putRes.json().asset.name, '赛博机能风衣 Pro')

  // 4d. POST 虚拟试穿（验证身份锁定提示词 + 试穿历史写入）
  const tryOnPrompt = buildCostumeTryOnPrompt({
    characterName: '林小橘',
    costumeName: '赛博机能风衣 Pro',
    category: 'outerwear',
    scope: 'upper',
    poseMode: 'keep_pose',
  })
  assert.match(tryOnPrompt, /身份绝对锁定/)
  assert.match(tryOnPrompt, /仅换上衣/)

  const tryOnRes = makeRes()
  await handler(
    makeReq('POST', `/api/projects/proj1/costume-assets/${created.id}/try-on`, {
      characterId: charId,
      scope: 'upper',
      poseMode: 'keep_pose',
      resolution: '2K',
    }),
    tryOnRes,
  )
  assert.equal(tryOnRes.statusCode, 200)
  const tryOnData = tryOnRes.json()
  assert.equal(tryOnData.imageUrl, '/generated/tryon-result.png')
  assert.equal(tryOnData.asset.tryOnRecords.length, 1)

  // 4e. POST 一键保存为角色换装造型
  const outfitRes = makeRes()
  await handler(
    makeReq('POST', `/api/projects/proj1/characters/${charId}/outfits`, {
      name: '赛博机能风衣 Pro',
      costumeId: created.id,
      imageUrl: tryOnData.imageUrl,
      scope: 'upper',
    }),
    outfitRes,
  )
  assert.equal(outfitRes.statusCode, 201)
  const outfitData = outfitRes.json()
  assert.equal(outfitData.character.outfits.length, 1)
  assert.ok(outfitData.character.referenceImages.includes('/generated/tryon-result.png'))

  // 4f. Billing guard 拦截（402）与失败自动冲正（releaseHold）
  guardMode = 'insufficient'
  const blockedRes = makeRes()
  await handler(
    makeReq('POST', `/api/projects/proj1/costume-assets/${created.id}/try-on`, {
      characterId: charId,
    }),
    blockedRes,
  )
  assert.equal(blockedRes.statusCode, 402)
  assert.equal(blockedRes.json().code, 'INSUFFICIENT_CREDITS')

  guardMode = 'fail_gen'
  const failRes = makeRes()
  await handler(
    makeReq('POST', `/api/projects/proj1/costume-assets/${created.id}/try-on`, {
      characterId: charId,
    }),
    failRes,
  )
  assert.equal(failRes.statusCode, 500)
  assert.equal(billingEvents.filter((e) => e.type === 'release').length, 1)

  // 4g. DELETE 删除
  const delRes = makeRes()
  await handler(makeReq('DELETE', `/api/projects/proj1/costume-assets/${created.id}`), delRes)
  assert.equal(delRes.statusCode, 200)
  assert.equal(delRes.json().deleted, true)

  // 清理临时目录
  fs.rmSync(tmpRoot, { recursive: true, force: true })
  console.log('✓ 4. CRUD / try-on / outfits / billing guard（拦截+冲正）全部通过')
  console.log('ALL COSTUME ASSET CHECKS PASSED')
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
