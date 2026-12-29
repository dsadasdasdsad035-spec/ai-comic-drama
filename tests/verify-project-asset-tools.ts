import assert from 'node:assert/strict'
import { createMaterialTools, type MaterialCostRequest, type MaterialToolDeps } from '../src/agent/materialTools'
import { builtinPlatformToolNames, createBuiltinPlatformTools } from '../src/agent/builtinPlatformTools'
import { classifyExpertTool, DEFAULT_EXPERT_PLATFORM_TOOLS } from '../src/creative/expertToolGroups'
import type { DesignSheet, ProjectAsset, ProjectData } from '../src/api'

async function main() {
  // 1. 工具声明与分组一致性校验
  const names = new Set(builtinPlatformToolNames())
  assert.ok(names.has('generate_project_asset'), 'builtinPlatformToolNames 应包含 generate_project_asset')
  assert.ok(names.has('save_project_asset'), 'builtinPlatformToolNames 应包含 save_project_asset')
  assert.equal(classifyExpertTool('generate_project_asset'), 'generate')
  assert.equal(classifyExpertTool('save_project_asset'), 'project')
  assert.ok(DEFAULT_EXPERT_PLATFORM_TOOLS.includes('generate_project_asset'))
  assert.ok(DEFAULT_EXPERT_PLATFORM_TOOLS.includes('save_project_asset'))

  // 2. createBuiltinPlatformTools 一致性断言（内部会调用 assertPlatformToolConsistency）
  const platformTools = createBuiltinPlatformTools({ projectName: 'demo-proj', epNo: 1 })
  const platformNames = new Set(platformTools.map((t) => t.name))
  assert.ok(platformNames.has('generate_project_asset'))
  assert.ok(platformNames.has('save_project_asset'))
  assert.ok(platformNames.has('read_asset_inventory'))
  assert.ok(platformNames.has('read_designs'))

  // 3. 构造 MaterialToolDeps 桩，验证参数校验、0 成本入库与统一计费生图透传
  let snapshot: ProjectData = {
    name: 'demo-proj',
    designs: [],
    assets: [],
    characters: [],
    shots: [],
  }
  const costCalls: MaterialCostRequest[] = []
  const genInputs: Record<string, unknown>[] = []
  const committed: { designs: DesignSheet[]; assets: ProjectAsset[] }[] = []
  const assetsWritten: ProjectAsset[][] = []
  let changedCount = 0

  const makeDeps = (overrides?: Partial<MaterialToolDeps>): MaterialToolDeps => ({
    projectName: () => 'demo-proj',
    epNo: () => 1,
    load: async () => snapshot,
    setSnapshot: (p) => {
      snapshot = p
    },
    onChanged: () => {
      changedCount += 1
    },
    writeShot: async () => ({ ok: true }),
    askCost: async (req) => {
      costCalls.push(req)
      return { ok: true }
    },
    getCanvasAssets: () => [
      { id: 'card-1', title: '雨夜猫咖外景', url: '/generated/cat-cafe-existing.png' },
    ],
    commitProjectAssets: async (next) => {
      committed.push(next)
    },
    onAssetsWritten: async (assets) => {
      assetsWritten.push(assets)
    },
    io: {
      mediaUrls: async () => ['/generated/cat-cafe-existing.png', '/generated/prop-key.png'],
      generateImage: async (input) => {
        genInputs.push(input as unknown as Record<string, unknown>)
        return {
          url: '/generated/scene-neon-alley.png',
          urls: ['/generated/scene-neon-alley.png'],
        }
      },
    },
    ...overrides,
  })

  const tools = new Map(createMaterialTools(makeDeps()).map((t) => [t.name, t]))
  const saveTool = tools.get('save_project_asset')!
  const genTool = tools.get('generate_project_asset')!

  // 3a. save_project_asset 缺少 title/name 时报错
  const missingNameRes = (await saveTool.run({
    kind: 'scene',
    url: '/generated/cat-cafe-existing.png',
  })) as { ok: boolean; error?: string }
  assert.equal(missingNameRes.ok, false)
  assert.match(missingNameRes.error || '', /素材名称/)

  // 3b. save_project_asset 拒绝项目外地址
  const externalRes = (await saveTool.run({
    kind: 'prop',
    title: '外部图道具',
    url: 'https://example.com/external.png',
  })) as { ok: boolean; error?: string }
  assert.equal(externalRes.ok, false)
  assert.match(externalRes.error || '', /当前项目媒体/)

  // 3c. save_project_asset 0 成本入库（不触发 askCost，不调 generateImage）
  const saveOk = (await saveTool.run({
    kind: 'scene',
    name: '雨夜猫咖',
    assetTitle: '雨夜猫咖外景',
    note: '已有外景图直接入库',
  })) as { ok: boolean; kind?: string; title?: string; url?: string; designId?: string }
  assert.equal(saveOk.ok, true)
  assert.equal(saveOk.kind, 'scene')
  assert.equal(saveOk.title, '雨夜猫咖')
  assert.equal(saveOk.url, '/generated/cat-cafe-existing.png')
  assert.equal(costCalls.length, 0, 'save_project_asset 不应触发成本确认')
  assert.equal(genInputs.length, 0, 'save_project_asset 不应调用生图')
  assert.equal(committed.length, 1)
  assert.equal(snapshot.designs?.length, 1)
  assert.equal(snapshot.assets?.length, 1)
  assert.equal(assetsWritten.length, 1)

  // 3d. generate_project_asset 无成本确认通道时 fail-closed
  const noCostTools = new Map(createMaterialTools(makeDeps({ askCost: undefined })).map((t) => [t.name, t]))
  const failClosed = (await noCostTools.get('generate_project_asset')!.run({
    kind: 'prop',
    title: '青铜钥匙',
    prompt: 'antique bronze key, studio lighting',
  })) as { ok: boolean; error?: string }
  assert.equal(failClosed.ok, false)
  assert.match(failClosed.error || '', /成本确认/)
  assert.equal(genInputs.length, 0)

  // 3e. generate_project_asset 正常生图、参数透传与入库同步
  const genOk = (await genTool.run({
    kind: 'scene',
    title: '霓虹雨巷',
    prompt: 'cyberpunk rainy neon alley, cinematic wide shot',
    referenceImages: ['/generated/cat-cafe-existing.png'],
    aspectRatio: '16:9',
    resolution: '2K',
    note: '主场景',
  })) as { ok: boolean; url?: string; designId?: string; aspectRatio?: string; resolution?: string }
  assert.equal(genOk.ok, true)
  assert.equal(genOk.url, '/generated/scene-neon-alley.png')
  assert.equal(genOk.aspectRatio, '16:9')
  assert.equal(genOk.resolution, '2K')
  assert.equal(costCalls.length, 1)
  assert.equal(costCalls[0].action, 'generate_project_asset')
  assert.equal(genInputs.length, 1)
  assert.deepEqual(genInputs[0], {
    prompt: 'cyberpunk rainy neon alley, cinematic wide shot',
    ratio: '16:9',
    resolution: '2K',
    n: 1,
    cap: 'image',
    project: 'demo-proj',
    refImages: ['/generated/cat-cafe-existing.png'],
  })
  assert.equal(snapshot.designs?.length, 2)
  assert.equal(snapshot.assets?.length, 2)
  assert.equal(changedCount, 2)

  console.log('verify-project-asset-tools: ALL PASSED')
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})
