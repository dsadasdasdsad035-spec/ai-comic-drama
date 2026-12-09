import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { compileScultaModel } from './server/sculta.mjs'
import { materializeAssets } from './server/blender.mjs'

async function main() {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'verify-blender-assets-'))
  const projectsDir = path.join(tmpRoot, 'projects')
  const projectAssetsDir = path.join(projectsDir, 'demo-proj', 'assets')
  const jobDir = path.join(tmpRoot, 'job-1')
  fs.mkdirSync(projectAssetsDir, { recursive: true })
  fs.mkdirSync(jobDir, { recursive: true })

  const prevProjectsDir = process.env.SB_PROJECTS_DIR
  process.env.SB_PROJECTS_DIR = projectsDir

  try {
    // Compile a real .glb into project assets
    const glbFile = path.join(projectAssetsDir, 'sculta-room.glb')
    const compiled = await compileScultaModel('room = box(5, 4, 3)', { engine: 'wasm', outFile: glbFile })

    // 1. Materialize model + procedural character-rig + missing model
    const res = await materializeAssets(tmpRoot, jobDir, [
      { key: 'room', label: '客厅白模', kind: 'model', url: '/project-assets/demo-proj/sculta-room.glb', meta: compiled.meta },
      { key: 'hero', label: '主角占位', kind: 'character-rig', height: 1.75 },
      { key: 'broken', label: '缺失模型', kind: 'model', url: '/project-assets/demo-proj/not-exist.glb' },
    ])

    assert.equal(res.assets.length, 2, 'should materialize 2 valid assets')
    const modelAsset = res.assets.find((a) => a.key === 'room')
    assert.ok(modelAsset, 'model asset should be present')
    assert.equal(modelAsset.kind, 'model')
    assert.ok(fs.existsSync(modelAsset.path), 'model copy should exist in job dir')
    assert.equal(fs.statSync(modelAsset.path).mode & 0o222, 0, 'model copy should be read-only')
    assert.deepEqual(modelAsset.meta.bbox, compiled.meta.bbox)

    const charAsset = res.assets.find((a) => a.key === 'hero')
    assert.ok(charAsset, 'character-rig placeholder should be present')
    assert.equal(charAsset.kind, 'character-rig')
    assert.equal(charAsset.placeholder, true)
    assert.equal(charAsset.height, 1.75)

    assert.equal(res.missing.length, 1, 'missing model should be reported')
    assert.equal(res.missing[0].key, 'broken')
    assert.equal(res.missing[0].kind, 'model')

    console.log('verify-blender-model-assets: ALL PASSED')
  } finally {
    if (prevProjectsDir === undefined) delete process.env.SB_PROJECTS_DIR
    else process.env.SB_PROJECTS_DIR = prevProjectsDir
    fs.rmSync(tmpRoot, { recursive: true, force: true })
  }
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
