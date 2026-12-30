import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  listVfxActionAssets,
  getVfxActionAsset,
  createVfxActionAsset,
  updateVfxActionAsset,
  deleteVfxActionAsset,
  getProjectMartialStyles,
  setProjectMartialStyles,
  importCaseToVfxAction,
  importDepthCaptureToAction,
  importWhiteboxToAction,
  saveUploadedVfxActionMedia,
  listPublicVfxActionPacks,
  importPackItemToVfxAction,
} from './server/vfx-action-assets.mjs'

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'vfx-action-verify-'))
const projectId = 'verify_vfx_action_proj'

try {
  // 1. 严守红线：0 内置假预设，新项目初始为空
  const initAll = listVfxActionAssets(tmpRoot, projectId)
  assert.equal(initAll.length, 0, '新项目初始应为 0 条资产，不允许内置假预设')
  const initStyles = getProjectMartialStyles(tmpRoot, projectId)
  assert.deepEqual(initStyles, [], '新项目武术体系初始应为空数组')

  // 2. 项目级武术体系定调
  const savedStyles = setProjectMartialStyles(tmpRoot, projectId, ['咏春近身快打', '传统剑术', '咏春近身快打'])
  assert.deepEqual(savedStyles, ['咏春近身快打', '传统剑术'])
  assert.deepEqual(getProjectMartialStyles(tmpRoot, projectId), ['咏春近身快打', '传统剑术'])

  // 3. 特效资产 CRUD
  const vfx = createVfxActionAsset(tmpRoot, projectId, {
    kind: 'vfx',
    name: '青蓝能量流体爆发',
    category: '流体模拟',
    mediaType: 'video',
    mediaUrl: '/project-assets/demo/fluid.mp4',
    prompt: 'cyan glowing fluid burst with volumetric lighting',
    intensity: 'explosive',
    sourceType: 'upload',
  })
  assert.equal(vfx.kind, 'vfx')
  assert.equal(vfx.category, '流体模拟')
  assert.equal(vfx.intensity, 'explosive')

  const fetched = getVfxActionAsset(tmpRoot, projectId, vfx.id)
  assert.equal(fetched?.name, '青蓝能量流体爆发')

  const updatedVfx = updateVfxActionAsset(tmpRoot, projectId, vfx.id, {
    intensity: 'subtle',
    prompt: 'subtle cyan energy mist',
  })
  assert.equal(updatedVfx?.intensity, 'subtle')
  assert.equal(updatedVfx?.prompt, 'subtle cyan energy mist')

  // 4. 案例库一键收编（不依赖外部网络，验证收编落库）
  const fromCase = importCaseToVfxAction(tmpRoot, projectId, {
    caseId: 'case_test_001',
    kind: 'vfx',
    name: '雷电电弧环绕',
    mediaType: 'video',
    mediaUrl: '/case-media/thunder.mp4',
    posterUrl: '/case-media/thunder.jpg',
    prompt: 'high voltage lightning arcs around silhouette',
    durationSec: 5,
  })
  assert.equal(fromCase.sourceType, 'case_library')
  assert.equal(fromCase.sourceCaseId, 'case_test_001')
  assert.equal(fromCase.category, '雷电能场')

  // 5. 深度捕捉 & 白模预演一键收入动作库 + 三段式拆解更新
  const fromDepth = importDepthCaptureToAction(tmpRoot, projectId, {
    jobId: 'depth_job_01',
    mediaUrl: '/depth-capture/out.mp4',
    name: '寸劲连环肘击',
    martialStyle: '咏春近身快打',
    tempo: '极速连击',
  })
  assert.equal(fromDepth.kind, 'action')
  assert.equal(fromDepth.sourceType, 'depth_capture')

  const updatedAction = updateVfxActionAsset(tmpRoot, projectId, fromDepth.id, {
    choreoPhases: {
      setup: '重心下沉，双肘护胸',
      action: '拧腰短桥发力，连续贴身肘击',
      follow: '卸力稳步，目光锁定对手',
    },
  })
  assert.equal(updatedAction?.choreoPhases.setup, '重心下沉，双肘护胸')
  assert.equal(updatedAction?.choreoPhases.action, '拧腰短桥发力，连续贴身肘击')
  assert.equal(updatedAction?.choreoPhases.follow, '卸力稳步，目光锁定对手')

  const fromWhitebox = importWhiteboxToAction(tmpRoot, projectId, {
    shotId: 'shot_03',
    shotNo: '03',
    mediaUrl: '/videos/wb_03.mp4',
    name: '屋顶翻越起跳',
    martialStyle: '跑酷追逐',
  })
  assert.equal(fromWhitebox.kind, 'action')
  assert.equal(fromWhitebox.sourceType, 'whitebox_previs')

  // 6. 过滤与搜索
  assert.equal(listVfxActionAssets(tmpRoot, projectId, { kind: 'vfx' }).length, 2)
  assert.equal(listVfxActionAssets(tmpRoot, projectId, { kind: 'action' }).length, 2)
  assert.equal(listVfxActionAssets(tmpRoot, projectId, { kind: 'vfx', category: '雷电能场' }).length, 1)
  assert.equal(listVfxActionAssets(tmpRoot, projectId, { q: '贴身肘击' }).length, 1)

  // 7. 本地上传落盘
  const uploaded = saveUploadedVfxActionMedia(tmpRoot, projectId, {
    filename: 'stunt_demo.mp4',
    mimeType: 'video/mp4',
    buffer: Buffer.from('fake-mp4-bytes'),
  })
  assert.equal(uploaded.mediaType, 'video')
  assert.ok(uploaded.mediaUrl.includes('/project-assets/'))

  // 8. 公共真实素材包检索与一键收编
  const allPacks = listPublicVfxActionPacks()
  assert.ok(allPacks.items.length >= 19, `公共素材包应至少含 19 条真实素材，实际 ${allPacks.items.length}`)
  const punchSearch = listPublicVfxActionPacks({ kind: 'action', q: '直拳 白模' })
  assert.ok(punchSearch.items.some((x) => x.id === 'cmu-punch-combo'), '按特点关键词搜索应命中 cmu-punch-combo')
  const importedPack = importPackItemToVfxAction(tmpRoot, projectId, { packId: 'cmu-punch-combo', kind: 'action' })
  assert.equal(importedPack.kind, 'action')
  assert.equal(importedPack.sourceType, 'whitebox_previs')
  assert.ok(importedPack.mediaUrl.includes('/case-media/action-presets/cmu-punch-combo.mp4'))

  // 9. 删除
  assert.equal(deleteVfxActionAsset(tmpRoot, projectId, vfx.id), true)
  assert.equal(getVfxActionAsset(tmpRoot, projectId, vfx.id), null)

  console.log('[verify-vfx-action-assets] ALL PASSED (9/9)')
} finally {
  fs.rmSync(tmpRoot, { recursive: true, force: true })
}
