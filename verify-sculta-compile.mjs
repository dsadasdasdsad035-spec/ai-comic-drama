import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { compileScultaModel, detectScultaCli, extractScultaCodeBlock, getScultaSpecText, getScultaStatus, parseGlbGeometryMeta } from './server/sculta.mjs'

async function main() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'verify-sculta-'))
  try {
    // 1. Status check
    const status = await getScultaStatus()
    assert.equal(status.available, true, 'Sculta should be available via WASM')
    assert.equal(status.wasm.available, true, 'WASM engine should be available')

    // 2. WASM compile + atomic write + geometry meta
    const outFile = path.join(tmpDir, 'scene.glb')
    const code = `
room = box(4, 3, 2.5)
table = box(1.2, 0.6, 0.8)
`
    const res = await compileScultaModel(code, { engine: 'wasm', outFile })
    assert.equal(res.engine, 'wasm')
    assert.ok(res.glb instanceof Uint8Array && res.glb.byteLength > 100)
    assert.ok(fs.existsSync(outFile), 'outFile should be written')
    assert.equal(res.meta.coordSystem, 'blender-z-up-meters')
    assert.equal(res.meta.bbox.size.length, 3)
    assert.ok(res.meta.bbox.size[0] > 0 && res.meta.bbox.size[1] > 0 && res.meta.bbox.size[2] > 0, 'bbox size should be positive')
    assert.ok(res.meta.parts.length >= 1, 'should extract at least 1 part')
    assert.equal(res.meta.codeHash.length, 16)

    // 3. Syntax error must NOT overwrite existing valid .glb
    const prevBytes = fs.readFileSync(outFile)
    let failed = false
    try {
      await compileScultaModel('this_is_invalid_syntax === (((', { engine: 'wasm', outFile })
    } catch (err) {
      failed = true
      assert.ok(err instanceof Error && err.message.length > 0)
    }
    assert.equal(failed, true, 'invalid syntax should throw')
    assert.deepEqual(fs.readFileSync(outFile), prevBytes, 'failed compile must preserve previous .glb')

    // 4. Mock CLI path: test detectScultaCli + compileViaCli
    const mockCli = path.join(tmpDir, 'mock-sculta.sh')
    const sampleGlb = path.join(tmpDir, 'sample.glb')
    fs.writeFileSync(sampleGlb, res.glb)
    fs.writeFileSync(
      mockCli,
      `#!/bin/sh
if [ "$1" = "--version" ]; then
  echo "sculta 0.4.6-mock"
  exit 0
fi
while [ $# -gt 0 ]; do
  if [ "$1" = "--out" ]; then
    cp "${sampleGlb}" "$2"
    exit 0
  fi
  shift
done
exit 1
`,
      { mode: 0o755 }
    )
    const cliInfo = await detectScultaCli(mockCli)
    assert.equal(cliInfo.available, true)
    assert.equal(cliInfo.version, 'sculta 0.4.6-mock')

    const cliRes = await compileScultaModel(code, { engine: 'auto', cliPath: mockCli })
    assert.equal(cliRes.engine, 'cli')
    assert.equal(cliRes.engineVersion, 'sculta 0.4.6-mock')
    assert.equal(cliRes.meta.codeHash, res.meta.codeHash)

    // 5. CLI timeout handling
    const slowCli = path.join(tmpDir, 'slow-sculta.sh')
    fs.writeFileSync(
      slowCli,
      `#!/bin/sh
if [ "$1" = "--version" ]; then
  echo "sculta slow"
  exit 0
fi
sleep 5
exit 0
`,
      { mode: 0o755 }
    )
    let timedOut = false
    try {
      await compileScultaModel(code, { engine: 'cli', cliPath: slowCli, timeoutMs: 200 })
    } catch (err) {
      timedOut = true
      assert.match(err.message, /超时/)
    }
    assert.equal(timedOut, true, 'slow CLI should time out')

    // 6. Direct glTF Y-up -> Blender Z-up mapping check
    const mockJson = JSON.stringify({
      asset: { version: '2.0' },
      accessors: [{ min: [0, 0, -2], max: [4, 2.5, 1] }],
      meshes: [{ name: 'room', primitives: [{ attributes: { POSITION: 0 } }] }],
      nodes: [{ name: 'room_node', mesh: 0 }],
    })
    const jsonPadLen = Math.ceil(Buffer.byteLength(mockJson, 'utf8') / 4) * 4
    const jsonBuf = Buffer.alloc(jsonPadLen, 0x20)
    jsonBuf.write(mockJson, 'utf8')
    const header = Buffer.alloc(20)
    header.writeUInt32LE(0x46546C67, 0) // glTF
    header.writeUInt32LE(2, 4)
    header.writeUInt32LE(20 + jsonPadLen, 8)
    header.writeUInt32LE(jsonPadLen, 12)
    header.writeUInt32LE(0x4E4F534A, 16) // JSON
    const syntheticGlb = Buffer.concat([header, jsonBuf])
    const mapped = parseGlbGeometryMeta(syntheticGlb, 'synthetic')
    // glTF (x: 0..4, y: 0..2.5, z: -2..1) -> Blender (x: 0..4, y: -1..2, z: 0..2.5)
    assert.deepEqual(mapped.bbox.min, [0, -1, 0])
    assert.deepEqual(mapped.bbox.max, [4, 2, 2.5])
    assert.deepEqual(mapped.bbox.size, [4, 3, 2.5])
    assert.equal(mapped.parts[0].name, 'room_node')

    // 7. getScultaSpecText + extractScultaCodeBlock
    const specText = await getScultaSpecText(2000)
    assert.ok(typeof specText === 'string' && specText.length > 20 && specText.length <= 2000, 'spec text should be non-empty and bounded')
    const extracted = extractScultaCodeBlock('好的，已生成一张书桌：\n```sculta\ndesk = box(1.6, 0.8, 0.75)\n```\n尺寸为 1.6m x 0.8m。')
    assert.equal(extracted.code, 'desk = box(1.6, 0.8, 0.75)')
    assert.match(extracted.explanation, /书桌/)

    console.log('verify-sculta-compile: ALL PASSED')
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
