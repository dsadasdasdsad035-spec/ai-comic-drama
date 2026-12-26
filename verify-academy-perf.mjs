import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import zlib from 'node:zlib'
import { createStaticHandler } from './server/static-serve.mjs'

function requestRaw(baseUrl, urlPath, headers = {}) {
  return new Promise((resolve, reject) => {
    const u = new URL(urlPath, baseUrl)
    const req = http.request(
      {
        hostname: u.hostname,
        port: u.port,
        path: u.pathname + u.search,
        method: 'GET',
        headers,
      },
      (res) => {
        const chunks = []
        res.on('data', (c) => chunks.push(c))
        res.on('end', () => {
          resolve({
            status: res.statusCode,
            headers: res.headers,
            body: Buffer.concat(chunks),
          })
        })
      },
    )
    req.on('error', reject)
    req.end()
  })
}

function listenServer(handler) {
  return new Promise((resolve, reject) => {
    const srv = http.createServer(handler)
    srv.on('error', reject)
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address()
      resolve({
        server: srv,
        base: `http://127.0.0.1:${addr.port}`,
        close: () => new Promise((r) => srv.close(() => r())),
      })
    })
  })
}

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'verify-academy-perf-'))
const prevProjectsDir = process.env.SB_PROJECTS_DIR
const prevMediaRoot = process.env.SB_MEDIA_ROOT
const prevBillingDb = process.env.BILLING_DB_PATH

try {
  process.env.SB_PROJECTS_DIR = path.join(tmpDir, 'projects')
  process.env.SB_MEDIA_ROOT = path.join(tmpDir, 'media')
  process.env.BILLING_DB_PATH = path.join(tmpDir, 'billing.sqlite')
  fs.mkdirSync(process.env.SB_PROJECTS_DIR, { recursive: true })
  fs.mkdirSync(process.env.SB_MEDIA_ROOT, { recursive: true })

  const { createAppHandler } = await import('./server-build/app.mjs')
  const appHandler = createAppHandler({ root: process.cwd() })
  const appSrv = await listenServer((req, res) => {
    void appHandler(req, res, () => {
      res.statusCode = 404
      res.end('Not Found')
    })
  })

  try {
    // 1. 无压缩
    const rawRes = await requestRaw(appSrv.base, '/api/academy/courses/course-ai-comic-mastery', {
      'accept-encoding': 'identity',
    })
    assert.equal(rawRes.status, 200)
    assert.equal(rawRes.headers['content-encoding'], undefined)
    assert.equal(Number(rawRes.headers['content-length']), rawRes.body.length)
    assert.match(String(rawRes.headers['etag'] || ''), /^W\/"[0-9a-f]{16}"$/)
    assert.equal(rawRes.headers['cache-control'], 'private, no-cache')
    assert.ok(String(rawRes.headers['vary'] || '').toLowerCase().includes('accept-encoding'))
    assert.ok(rawRes.body.length > 512, '课程详情响应体应大于 512B')
    const rawJson = JSON.parse(rawRes.body.toString('utf8'))
    assert.equal(rawJson.ok, true)

    // 2. Brotli 压缩
    const brRes = await requestRaw(appSrv.base, '/api/academy/courses/course-ai-comic-mastery', {
      'accept-encoding': 'gzip, deflate, br',
    })
    assert.equal(brRes.status, 200)
    assert.equal(brRes.headers['content-encoding'], 'br')
    assert.equal(Number(brRes.headers['content-length']), brRes.body.length)
    assert.equal(brRes.headers['etag'], rawRes.headers['etag'])
    assert.ok(brRes.body.length < rawRes.body.length, 'br 压缩后应更小')
    const brDecoded = zlib.brotliDecompressSync(brRes.body)
    assert.deepEqual(JSON.parse(brDecoded.toString('utf8')), rawJson)

    // 3. Gzip 压缩
    const gzRes = await requestRaw(appSrv.base, '/api/academy/courses/course-ai-comic-mastery', {
      'accept-encoding': 'gzip',
    })
    assert.equal(gzRes.status, 200)
    assert.equal(gzRes.headers['content-encoding'], 'gzip')
    assert.equal(Number(gzRes.headers['content-length']), gzRes.body.length)
    assert.equal(gzRes.headers['etag'], rawRes.headers['etag'])
    assert.ok(gzRes.body.length < rawRes.body.length, 'gzip 压缩后应更小')
    const gzDecoded = zlib.gunzipSync(gzRes.body)
    assert.deepEqual(JSON.parse(gzDecoded.toString('utf8')), rawJson)

    // 4. If-None-Match 命中 → 304
    const notModRes = await requestRaw(appSrv.base, '/api/academy/courses/course-ai-comic-mastery', {
      'accept-encoding': 'br',
      'if-none-match': rawRes.headers['etag'],
    })
    assert.equal(notModRes.status, 304)
    assert.equal(notModRes.body.length, 0)
    assert.equal(notModRes.headers['etag'], rawRes.headers['etag'])
    assert.ok(String(notModRes.headers['vary'] || '').toLowerCase().includes('accept-encoding'))
    assert.equal(notModRes.headers['content-encoding'], undefined)

    // 5. If-None-Match 未命中 → 200
    const missRes = await requestRaw(appSrv.base, '/api/academy/courses/course-ai-comic-mastery', {
      'accept-encoding': 'br',
      'if-none-match': 'W/"0000000000000000"',
    })
    assert.equal(missRes.status, 200)
    assert.equal(missRes.headers['content-encoding'], 'br')

    // 6. 非 200 响应不走 ETag / 压缩
    const errRes = await requestRaw(appSrv.base, '/api/academy/courses/not-existing-course-id', {
      'accept-encoding': 'br, gzip',
    })
    assert.equal(errRes.status, 404)
    assert.equal(errRes.headers['content-encoding'], undefined)
    assert.equal(errRes.headers['etag'], undefined)

    console.log(
      `[API] raw=${rawRes.body.length}B, br=${brRes.body.length}B (${((1 - brRes.body.length / rawRes.body.length) * 100).toFixed(1)}%), gzip=${gzRes.body.length}B (${((1 - gzRes.body.length / rawRes.body.length) * 100).toFixed(1)}%), ETag=${rawRes.headers['etag']}`,
    )
  } finally {
    await appSrv.close()
  }

  // 7. /academy-media/* 强缓存 + ETag 304 + Range 206
  const emptyDist = path.join(tmpDir, 'empty-dist')
  fs.mkdirSync(emptyDist, { recursive: true })
  fs.writeFileSync(path.join(emptyDist, 'index.html'), '<!doctype html><html><body>SPA</body></html>')
  const staticHandler = createStaticHandler({
    distDir: emptyDist,
    staticRoot: path.resolve(process.cwd(), 'public'),
    publicDirs: ['presets'],
  })
  const staticSrv = await listenServer((req, res) => {
    void staticHandler(req, res)
  })
  try {
    const pngRes = await requestRaw(staticSrv.base, '/academy-media/ch1-1-char-turnaround.png')
    assert.equal(pngRes.status, 200)
    assert.equal(pngRes.headers['content-type'], 'image/png')
    assert.equal(pngRes.headers['cache-control'], 'public, max-age=604800, stale-while-revalidate=86400')
    assert.ok(pngRes.headers['etag'])
    assert.ok(pngRes.headers['last-modified'])

    const png304 = await requestRaw(staticSrv.base, '/academy-media/ch1-1-char-turnaround.png', {
      'if-none-match': pngRes.headers['etag'],
    })
    assert.equal(png304.status, 304)
    assert.equal(png304.body.length, 0)
    assert.equal(png304.headers['etag'], pngRes.headers['etag'])
    assert.equal(png304.headers['cache-control'], 'public, max-age=604800, stale-while-revalidate=86400')

    const mp4Path = path.resolve(process.cwd(), 'public/academy-media/ch4-1-shot-sizes.mp4')
    const mp4Size = fs.statSync(mp4Path).size
    const mp4Range = await requestRaw(staticSrv.base, '/academy-media/ch4-1-shot-sizes.mp4', {
      range: 'bytes=0-1023',
    })
    assert.equal(mp4Range.status, 206)
    assert.equal(mp4Range.headers['content-type'], 'video/mp4')
    assert.equal(mp4Range.headers['content-range'], `bytes 0-1023/${mp4Size}`)
    assert.equal(mp4Range.body.length, 1024)
    assert.equal(mp4Range.headers['cache-control'], 'public, max-age=604800, stale-while-revalidate=86400')
    assert.ok(mp4Range.headers['etag'])

    console.log(`[STATIC] png=${pngRes.body.length}B ETag=${pngRes.headers['etag']} 304=OK mp4-range-206=OK`)
  } finally {
    await staticSrv.close()
  }

  console.log('verify-academy-perf: ALL PASSED')
} finally {
  if (prevProjectsDir === undefined) delete process.env.SB_PROJECTS_DIR
  else process.env.SB_PROJECTS_DIR = prevProjectsDir
  if (prevMediaRoot === undefined) delete process.env.SB_MEDIA_ROOT
  else process.env.SB_MEDIA_ROOT = prevMediaRoot
  if (prevBillingDb === undefined) delete process.env.BILLING_DB_PATH
  else process.env.BILLING_DB_PATH = prevBillingDb
  fs.rmSync(tmpDir, { recursive: true, force: true })
}
