import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { compileScultaModel, detectScultaCli, extractScultaCodeBlock, getScultaSpecText, getScultaStatus, parseGlbGeometryMeta, resolveSafeTmpDir } from './server/sculta.mjs'

const ROOT = path.dirname(fileURLToPath(import.meta.url))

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

    // 5.1 Safe tmpdir fallback: missing TMPDIR (auto-created) and uncreatable TMPDIR (fallback to /tmp)
    const prevTmpDir = process.env.TMPDIR
    try {
      const missingTmp = path.join(tmpDir, 'nonexistent-tmp', 'nested')
      assert.equal(fs.existsSync(missingTmp), false)
      process.env.TMPDIR = missingTmp
      const resolvedMissing = resolveSafeTmpDir()
      assert.equal(resolvedMissing, missingTmp, 'resolveSafeTmpDir should create missing TMPDIR when creatable')
      assert.equal(fs.existsSync(missingTmp), true)
      const cliMissingTmpRes = await compileScultaModel(code, { engine: 'cli', cliPath: mockCli })
      assert.equal(cliMissingTmpRes.engine, 'cli')

      const blockerFile = path.join(tmpDir, 'not-a-dir')
      fs.writeFileSync(blockerFile, 'file')
      process.env.TMPDIR = path.join(blockerFile, 'impossible-subdir')
      const resolvedFallback = resolveSafeTmpDir()
      assert.equal(resolvedFallback, '/tmp', 'resolveSafeTmpDir should fall back to /tmp when TMPDIR cannot be created')
      assert.equal(fs.existsSync('/tmp'), true)
      const cliFallbackTmpRes = await compileScultaModel(code, { engine: 'cli', cliPath: mockCli })
      assert.equal(cliFallbackTmpRes.engine, 'cli')
    } finally {
      if (prevTmpDir === undefined) delete process.env.TMPDIR
      else process.env.TMPDIR = prevTmpDir
    }

    // 5.2 engine="auto" CLI local system error (ENOENT / EACCES) -> warn & fallback to wasm;
    //     CLI syntax error -> still throws (no silent fallback);
    //     engine="cli" local system error -> still throws.
    const origWarn = console.warn
    const warnMessages = []
    console.warn = (...args) => {
      warnMessages.push(args.map((a) => String(a)).join(' '))
    }
    const noExecCli = path.join(tmpDir, 'noexec-sculta.sh')
    try {
      // (a) ENOENT after detectScultaCli succeeds
      const vanishCli = path.join(tmpDir, 'vanish-sculta.sh')
      fs.writeFileSync(
        vanishCli,
        `#!/bin/sh
if [ "$1" = "--version" ]; then
  echo "sculta 0.4.6-vanish"
  rm -f "$0"
  exit 0
fi
exit 1
`,
        { mode: 0o755 }
      )
      warnMessages.length = 0
      const enoentFallbackRes = await compileScultaModel(code, { engine: 'auto', cliPath: vanishCli })
      assert.equal(enoentFallbackRes.engine, 'wasm', 'engine=auto should fall back to wasm on CLI ENOENT')
      assert.ok(enoentFallbackRes.glb instanceof Uint8Array && enoentFallbackRes.glb.byteLength > 100)
      assert.ok(
        warnMessages.some((m) => /ENOENT/.test(m) && /WASM/i.test(m)),
        `expected warning mentioning ENOENT and WASM fallback, got: ${JSON.stringify(warnMessages)}`
      )

      // (b) EACCES after detectScultaCli succeeds
      fs.writeFileSync(
        noExecCli,
        `#!/bin/sh
if [ "$1" = "--version" ]; then
  echo "sculta 0.4.6-noexec"
  chmod 000 "$0"
  exit 0
fi
exit 1
`,
        { mode: 0o755 }
      )
      warnMessages.length = 0
      const eaccesFallbackRes = await compileScultaModel(code, { engine: 'auto', cliPath: noExecCli })
      assert.equal(eaccesFallbackRes.engine, 'wasm', 'engine=auto should fall back to wasm on CLI EACCES')
      assert.ok(
        warnMessages.some((m) => /EACCES/.test(m) && /WASM/i.test(m)),
        `expected warning mentioning EACCES and WASM fallback, got: ${JSON.stringify(warnMessages)}`
      )

      // (c) Explicit engine="cli" must NOT fall back to wasm on ENOENT
      const vanishCliStrict = path.join(tmpDir, 'vanish-strict-sculta.sh')
      fs.writeFileSync(
        vanishCliStrict,
        `#!/bin/sh
if [ "$1" = "--version" ]; then
  echo "sculta 0.4.6-vanish-strict"
  rm -f "$0"
  exit 0
fi
exit 1
`,
        { mode: 0o755 }
      )
      let strictFailed = false
      try {
        await compileScultaModel(code, { engine: 'cli', cliPath: vanishCliStrict })
      } catch (err) {
        strictFailed = true
        assert.equal(err.code, 'ENOENT')
      }
      assert.equal(strictFailed, true, 'engine=cli must throw on CLI ENOENT without falling back to wasm')

      // (d) Script syntax error from CLI in engine="auto" must NOT fall back to wasm
      const syntaxErrCli = path.join(tmpDir, 'syntax-err-sculta.sh')
      fs.writeFileSync(
        syntaxErrCli,
        `#!/bin/sh
if [ "$1" = "--version" ]; then
  echo "sculta 0.4.6-syntax"
  exit 0
fi
echo "SyntaxError: unexpected token near line 1" >&2
exit 1
`,
        { mode: 0o755 }
      )
      warnMessages.length = 0
      let syntaxFailed = false
      try {
        await compileScultaModel(code, { engine: 'auto', cliPath: syntaxErrCli })
      } catch (err) {
        syntaxFailed = true
        assert.match(err.message, /SyntaxError/)
      }
      assert.equal(syntaxFailed, true, 'engine=auto must surface CLI script syntax errors directly')
      assert.equal(warnMessages.length, 0, 'CLI syntax error must not trigger system-error fallback warning')
    } finally {
      console.warn = origWarn
      try { fs.chmodSync(noExecCli, 0o644) } catch { /* ignore */ }
    }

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

    // 8. Route regression: /api/sculta/compile must resolve writable path (not locateProjectMediaFile)
    //    when target .glb does not exist yet, write under <projects>/<project>/assets/, and serve via /project-assets/
    const appSource = fs.readFileSync(path.join(ROOT, 'server', 'app.ts'), 'utf8')
    const scultaBlockMatch = appSource.match(/if \(url\.startsWith\('\/api\/sculta\/'\)\) \{[\s\S]*?return\n\s*\}\n\n\s*\/\/ ---- 3D 镜头参考视频摄取/)
    assert.ok(scultaBlockMatch, 'should locate /api/sculta/ route block in server/app.ts')
    assert.equal(
      scultaBlockMatch[0].includes('locateProjectMediaFile'),
      false,
      '/api/sculta/ routes must use resolveProjectMediaPath instead of locateProjectMediaFile'
    )
    assert.equal(
      scultaBlockMatch[0].includes("provider.kind === 'apimart' ? getApimartFetch() : fetch"),
      true,
      '/api/sculta/generate must use getApimartFetch() when provider.kind === apimart'
    )
    assert.equal(
      /\bawait\s+fetch\s*\(/.test(scultaBlockMatch[0]),
      false,
      '/api/sculta/ routes must not call bare fetch() directly'
    )

    const bundlePath = path.join(ROOT, 'server-build', 'app.mjs')
    if (fs.existsSync(bundlePath)) {
      const prevProjectsDir = process.env.SB_PROJECTS_DIR
      const prevMediaRoot = process.env.SB_MEDIA_ROOT
      const prevStateRoot = process.env.SB_STATE_ROOT
      const isolatedProjects = path.join(tmpDir, 'projects')
      const isolatedMedia = path.join(tmpDir, 'media')
      const isolatedState = path.join(tmpDir, 'state')
      process.env.SB_PROJECTS_DIR = isolatedProjects
      process.env.SB_MEDIA_ROOT = isolatedMedia
      process.env.SB_STATE_ROOT = isolatedState

      const { createAppHandler } = await import(bundlePath)
      const handler = createAppHandler({ root: ROOT })
      const server = http.createServer((req, res) => {
        handler(req, res, () => {
          res.statusCode = 404
          res.end('not found')
        })
      })
      await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
      try {
        const { port } = server.address()
        const base = `http://127.0.0.1:${port}`
        const compileResp = await fetch(`${base}/api/sculta/compile`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            projectName: 'a',
            assetId: 'model-mxyao8ik',
            code,
            engine: 'wasm',
          }),
        })
        const compileJson = await compileResp.json()
        assert.equal(compileResp.status, 200, `expected 200, got ${compileResp.status}: ${JSON.stringify(compileJson)}`)
        assert.equal(compileJson.ok, true)
        assert.equal(compileJson.url, '/project-assets/a/sculta-model-mxyao8ik.glb')

        const expectedFile = path.join(isolatedProjects, 'a', 'assets', 'sculta-model-mxyao8ik.glb')
        assert.ok(fs.existsSync(expectedFile), 'compiled .glb should exist under <projects>/a/assets/')

        const assetResp = await fetch(`${base}${compileJson.url}`)
        assert.equal(assetResp.status, 200, 'compiled .glb should be served by /project-assets/')
        assert.match(String(assetResp.headers.get('content-type') || ''), /model\/gltf-binary/)
        const fetchedBytes = new Uint8Array(await assetResp.arrayBuffer())
        assert.equal(new DataView(fetchedBytes.buffer, fetchedBytes.byteOffset, fetchedBytes.byteLength).getUint32(0, true), 0x46546C67)
      } finally {
        await new Promise((resolve) => server.close(resolve))
        if (prevProjectsDir === undefined) delete process.env.SB_PROJECTS_DIR
        else process.env.SB_PROJECTS_DIR = prevProjectsDir
        if (prevMediaRoot === undefined) delete process.env.SB_MEDIA_ROOT
        else process.env.SB_MEDIA_ROOT = prevMediaRoot
        if (prevStateRoot === undefined) delete process.env.SB_STATE_ROOT
        else process.env.SB_STATE_ROOT = prevStateRoot
      }
    }

    console.log('verify-sculta-compile: ALL PASSED')
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
