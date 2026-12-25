#!/usr/bin/env node
/**
 * 回归验证：桌面端安装包下载直链服务（server/downloads.mjs + server/app.ts 挂载）
 *
 * 覆盖：
 * 1. resolveDownloadsDir 优先级（DOWNLOADS_DIR > 容器/数据目录约定 > 默认 data/downloads）
 * 2. GET /api/downloads/manifest（空目录、多文件按版本/时间挑选最新 macOS/Windows、web.url 推导）
 * 3. GET / HEAD /downloads/:filename（Content-Type、Content-Disposition、Accept-Ranges、流式全文）
 * 4. HTTP 206 Range 断点续传（闭区间、开区间、后缀区间、HEAD+Range、416 越界）
 * 5. 严格防路径穿越（../、%2F、%5C、子路径、符号链接逃逸 → 400；缺失文件 → 404；非 GET/HEAD → 405）
 * 6. server-build/app.mjs 挂载端到端集成（若 bundle 存在且当前 Node 支持 node:sqlite）
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { handleDownloadsHttp, resolveDownloadsDir } from './server/downloads.mjs'

const ROOT = path.resolve(import.meta.dirname)
const PKG_VERSION = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version

let passed = 0
function check(label, fn) {
  return Promise.resolve()
    .then(fn)
    .then(() => {
      passed += 1
      console.log(`  ✓ ${label}`)
    })
}

function rawRequest(port, { method = 'GET', reqPath = '/', headers = {} } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port,
        method,
        path: reqPath,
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

async function withServer(handler, fn) {
  const srv = http.createServer((req, res) => {
    Promise.resolve(handler(req, res)).catch((err) => {
      if (!res.headersSent) {
        res.statusCode = 500
        res.end(String(err?.message || err))
      }
    })
  })
  await new Promise((resolve) => srv.listen(0, '127.0.0.1', resolve))
  const { port } = srv.address()
  try {
    await fn(port)
  } finally {
    await new Promise((resolve) => srv.close(resolve))
  }
}

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-verify-downloads-'))
const savedEnv = {
  DOWNLOADS_DIR: process.env.DOWNLOADS_DIR,
  SB_PROJECTS_DIR: process.env.SB_PROJECTS_DIR,
  SB_MEDIA_ROOT: process.env.SB_MEDIA_ROOT,
  BILLING_DB_PATH: process.env.BILLING_DB_PATH,
}

function restoreEnv() {
  for (const [k, v] of Object.entries(savedEnv)) {
    if (v === undefined) delete process.env[k]
    else process.env[k] = v
  }
}

try {
  console.log('[verify-downloads] 开始校验下载直链服务')

  // 1. resolveDownloadsDir 优先级
  await check('resolveDownloadsDir 优先使用 DOWNLOADS_DIR', () => {
    const customDir = path.join(tmpRoot, 'explicit-dl')
    process.env.DOWNLOADS_DIR = customDir
    assert.equal(resolveDownloadsDir(tmpRoot), path.resolve(customDir))
    delete process.env.DOWNLOADS_DIR
  })

  await check('resolveDownloadsDir 按容器/数据目录约定命中同级 downloads', () => {
    delete process.env.DOWNLOADS_DIR
    const fakeData = path.join(tmpRoot, 'container-data')
    const fakeProjects = path.join(fakeData, 'projects')
    const fakeDownloads = path.join(fakeData, 'downloads')
    fs.mkdirSync(fakeProjects, { recursive: true })
    fs.mkdirSync(fakeDownloads, { recursive: true })
    fs.writeFileSync(path.join(fakeDownloads, 'StoryboardCanvas-0.1.0-arm64.dmg'), 'dmg-placeholder')
    process.env.SB_PROJECTS_DIR = fakeProjects
    delete process.env.SB_MEDIA_ROOT
    delete process.env.BILLING_DB_PATH
    assert.equal(resolveDownloadsDir(tmpRoot), path.resolve(fakeDownloads))
  })

  await check('resolveDownloadsDir 按 BILLING_DB_PATH 同级 downloads 命中', () => {
    delete process.env.DOWNLOADS_DIR
    delete process.env.SB_PROJECTS_DIR
    delete process.env.SB_MEDIA_ROOT
    const fakeBillingBase = path.join(tmpRoot, 'billing-base')
    const fakeDownloads = path.join(fakeBillingBase, 'downloads')
    fs.mkdirSync(fakeDownloads, { recursive: true })
    fs.writeFileSync(path.join(fakeDownloads, 'App-0.1.0-x64.exe'), 'exe-placeholder')
    process.env.BILLING_DB_PATH = path.join(fakeBillingBase, 'billing.sqlite')
    assert.equal(resolveDownloadsDir(tmpRoot), path.resolve(fakeDownloads))
  })

  // 2-5. HTTP 接口契约测试
  const dlDir = path.join(tmpRoot, 'http-downloads')
  fs.mkdirSync(dlDir, { recursive: true })
  process.env.DOWNLOADS_DIR = dlDir

  const outsideFile = path.join(tmpRoot, 'secret.txt')
  fs.writeFileSync(outsideFile, 'TOP_SECRET_SHOULD_NOT_LEAK')
  fs.symlinkSync(outsideFile, path.join(dlDir, 'escape-link.dmg'))

  await withServer(
    async (req, res) => {
      const url = (req.url || '/').split('?')[0]
      const handled = await handleDownloadsHttp(req, res, url, ROOT)
      if (!handled) {
        res.statusCode = 404
        res.end('unhandled')
      }
    },
    async (port) => {
      await check('空目录 GET /api/downloads/manifest 返回 available=false 及正确 web.url', async () => {
        const r = await rawRequest(port, {
          reqPath: '/api/downloads/manifest',
          headers: {
            'x-forwarded-proto': 'https',
            'x-forwarded-host': 'rechargeai.cn',
          },
        })
        assert.equal(r.status, 200)
        const json = JSON.parse(r.body.toString('utf8'))
        assert.equal(json.ok, true)
        assert.equal(json.version, PKG_VERSION)
        assert.equal(json.macos.available, false)
        assert.equal(json.macos.filename, null)
        assert.equal(json.windows.available, false)
        assert.equal(json.web.available, true)
        assert.equal(json.web.url, 'https://rechargeai.cn')
      })

      // 写入测试安装包（含旧版本与新版本）
      const oldDmg = path.join(dlDir, 'StoryboardCanvas-0.1.0-arm64.dmg')
      const newDmg = path.join(dlDir, 'StoryboardCanvas-0.2.0-arm64.dmg')
      const winExe = path.join(dlDir, 'StoryboardCanvas-Setup-0.2.0-x64.exe')
      const dmgContent = Buffer.alloc(4096)
      for (let i = 0; i < dmgContent.length; i++) dmgContent[i] = i % 251
      const exeContent = Buffer.from('MZ-FAKE-PE-PAYLOAD-FOR-TEST-1234567890')

      fs.writeFileSync(oldDmg, 'old-dmg')
      fs.writeFileSync(newDmg, dmgContent)
      fs.writeFileSync(winExe, exeContent)
      // 故意把旧版本 mtime 调晚，验证高版本号仍优先
      const nowSec = Date.now() / 1000
      fs.utimesSync(newDmg, nowSec - 60, nowSec - 60)
      fs.utimesSync(oldDmg, nowSec, nowSec)

      await check('有安装包时 GET /api/downloads/manifest 挑选最新版本并解析 arch/size/url', async () => {
        const r = await rawRequest(port, {
          reqPath: '/api/downloads/manifest',
          headers: { host: '127.0.0.1:5273' },
        })
        assert.equal(r.status, 200)
        const json = JSON.parse(r.body.toString('utf8'))
        assert.equal(json.ok, true)
        assert.equal(json.macos.available, true)
        assert.equal(json.macos.filename, 'StoryboardCanvas-0.2.0-arm64.dmg')
        assert.equal(json.macos.size, dmgContent.length)
        assert.equal(json.macos.url, '/downloads/StoryboardCanvas-0.2.0-arm64.dmg')
        assert.equal(json.macos.arch, 'arm64')
        assert.ok(Date.parse(json.macos.updatedAt) > 0)

        assert.equal(json.windows.available, true)
        assert.equal(json.windows.filename, 'StoryboardCanvas-Setup-0.2.0-x64.exe')
        assert.equal(json.windows.size, exeContent.length)
        assert.equal(json.windows.url, '/downloads/StoryboardCanvas-Setup-0.2.0-x64.exe')
        assert.equal(json.windows.arch, 'x64')
        assert.equal(json.web.url, 'http://127.0.0.1:5273')
      })

      await check('GET /downloads/:filename 返回正确响应头与完整内容', async () => {
        const r = await rawRequest(port, { reqPath: '/downloads/StoryboardCanvas-0.2.0-arm64.dmg' })
        assert.equal(r.status, 200)
        assert.equal(r.headers['content-type'], 'application/x-apple-diskimage')
        assert.equal(r.headers['content-disposition'], 'attachment; filename="StoryboardCanvas-0.2.0-arm64.dmg"')
        assert.equal(r.headers['accept-ranges'], 'bytes')
        assert.equal(Number(r.headers['content-length']), dmgContent.length)
        assert.deepEqual(r.body, dmgContent)
      })

      await check('GET /downloads/:filename 对 .exe 返回正确的 Content-Type', async () => {
        const r = await rawRequest(port, { reqPath: '/downloads/StoryboardCanvas-Setup-0.2.0-x64.exe' })
        assert.equal(r.status, 200)
        assert.equal(r.headers['content-type'], 'application/vnd.microsoft.portable-executable')
        assert.deepEqual(r.body, exeContent)
      })

      await check('HEAD /downloads/:filename 返回 200 与头信息且无响应体', async () => {
        const r = await rawRequest(port, {
          method: 'HEAD',
          reqPath: '/downloads/StoryboardCanvas-0.2.0-arm64.dmg',
        })
        assert.equal(r.status, 200)
        assert.equal(r.headers['content-type'], 'application/x-apple-diskimage')
        assert.equal(r.headers['accept-ranges'], 'bytes')
        assert.equal(Number(r.headers['content-length']), dmgContent.length)
        assert.equal(r.body.length, 0)
      })

      await check('HTTP 206 Range 闭区间 bytes=0-127', async () => {
        const r = await rawRequest(port, {
          reqPath: '/downloads/StoryboardCanvas-0.2.0-arm64.dmg',
          headers: { range: 'bytes=0-127' },
        })
        assert.equal(r.status, 206)
        assert.equal(r.headers['content-range'], `bytes 0-127/${dmgContent.length}`)
        assert.equal(Number(r.headers['content-length']), 128)
        assert.deepEqual(r.body, dmgContent.subarray(0, 128))
      })

      await check('HTTP 206 Range 开区间 bytes=4000- 与后缀 bytes=-32', async () => {
        const r1 = await rawRequest(port, {
          reqPath: '/downloads/StoryboardCanvas-0.2.0-arm64.dmg',
          headers: { range: 'bytes=4000-' },
        })
        assert.equal(r1.status, 206)
        assert.equal(r1.headers['content-range'], `bytes 4000-${dmgContent.length - 1}/${dmgContent.length}`)
        assert.deepEqual(r1.body, dmgContent.subarray(4000))

        const r2 = await rawRequest(port, {
          reqPath: '/downloads/StoryboardCanvas-0.2.0-arm64.dmg',
          headers: { range: 'bytes=-32' },
        })
        assert.equal(r2.status, 206)
        assert.equal(r2.headers['content-range'], `bytes ${dmgContent.length - 32}-${dmgContent.length - 1}/${dmgContent.length}`)
        assert.deepEqual(r2.body, dmgContent.subarray(dmgContent.length - 32))
      })

      await check('HEAD + Range 返回 206 且无响应体，越界 Range 返回 416', async () => {
        const rHead = await rawRequest(port, {
          method: 'HEAD',
          reqPath: '/downloads/StoryboardCanvas-0.2.0-arm64.dmg',
          headers: { range: 'bytes=10-19' },
        })
        assert.equal(rHead.status, 206)
        assert.equal(Number(rHead.headers['content-length']), 10)
        assert.equal(rHead.body.length, 0)

        const r416 = await rawRequest(port, {
          reqPath: '/downloads/StoryboardCanvas-0.2.0-arm64.dmg',
          headers: { range: 'bytes=999999-' },
        })
        assert.equal(r416.status, 416)
        assert.equal(r416.headers['content-range'], `bytes */${dmgContent.length}`)
      })

      await check('路径穿越与非法文件名一律拦截返回 400，缺失文件返回 404', async () => {
        const badPaths = [
          '/downloads/../secret.txt',
          '/downloads/..%2Fsecret.txt',
          '/downloads/..%5Csecret.txt',
          '/downloads/sub/file.dmg',
          '/downloads/..',
          '/downloads/.',
          '/downloads/',
          '/downloads/escape-link.dmg',
        ]
        for (const p of badPaths) {
          const r = await rawRequest(port, { reqPath: p })
          assert.equal(r.status, 400, `期望 ${p} 返回 400，实际 ${r.status}`)
        }

        const rMissing = await rawRequest(port, { reqPath: '/downloads/does-not-exist.dmg' })
        assert.equal(rMissing.status, 404)

        const rMethod = await rawRequest(port, { method: 'POST', reqPath: '/api/downloads/manifest' })
        assert.equal(rMethod.status, 405)
      })
    },
  )

  // 6. 通过 server-build/app.mjs 的 createAppHandler 做端到端挂载验证
  const bundleEntry = path.join(ROOT, 'server-build', 'app.mjs')
  if (fs.existsSync(bundleEntry)) {
    await check('server-build/app.mjs createAppHandler 端到端挂载验证', async () => {
      const appMod = await import(pathToFileURL(bundleEntry).href)
      const appHandler = appMod.createAppHandler({ root: ROOT })
      await withServer(
        (req, res) =>
          appHandler(req, res, () => {
            res.statusCode = 404
            res.end('fallthrough')
          }),
        async (port) => {
          const r1 = await rawRequest(port, {
            reqPath: '/api/downloads/manifest',
            headers: { 'x-forwarded-proto': 'https', 'x-forwarded-host': 'demo.example.com' },
          })
          assert.equal(r1.status, 200)
          const json = JSON.parse(r1.body.toString('utf8'))
          assert.equal(json.ok, true)
          assert.equal(json.macos.available, true)
          assert.equal(json.macos.filename, 'StoryboardCanvas-0.2.0-arm64.dmg')
          assert.equal(json.web.url, 'https://demo.example.com')

          const r2 = await rawRequest(port, {
            reqPath: '/downloads/StoryboardCanvas-0.2.0-arm64.dmg',
            headers: { range: 'bytes=0-15' },
          })
          assert.equal(r2.status, 206)
          assert.equal(Number(r2.headers['content-length']), 16)

          const r3 = await rawRequest(port, { reqPath: '/downloads/..%2Fpackage.json' })
          assert.equal(r3.status, 400)
        },
      )
    })
  }

  console.log(`[verify-downloads] 全部通过（${passed} 项断言）`)
} finally {
  restoreEnv()
  fs.rmSync(tmpRoot, { recursive: true, force: true })
}
