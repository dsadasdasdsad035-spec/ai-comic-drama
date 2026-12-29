#!/usr/bin/env node
/**
 * fetch-runtime.mjs — 下载并校验桌面端随包运行时
 *
 * 为什么要自己下载而不是依赖开发机已装的东西（见 design.md 决策 3）：
 * 目标机器是「干净 macOS」，没装 Node、没装 ffmpeg、没装 Blender。随包是唯一能
 * 保证「装上就能用」的方式；同时把版本写死，避免用户在别处升级 ffmpeg 后行为漂移。
 *
 * 所有产物都落在 desktop/bin/（已进 .gitignore）：
 *   node                官方 Node 可执行文件
 *   ffmpeg / ffprobe    静态 arm64 二进制
 *   blender/Blender.app 从 dmg 里拷出的应用包
 *
 * 用法：
 *   node desktop/scripts/fetch-runtime.mjs            # 全部
 *   node desktop/scripts/fetch-runtime.mjs --only node
 *   node desktop/scripts/fetch-runtime.mjs --force    # 忽略已存在
 */
import { execFileSync } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'

const ROOT = path.resolve(import.meta.dirname, '..', '..')
const BIN = path.join(ROOT, 'desktop', 'bin')
const CACHE = path.join(os.tmpdir(), 'sb-desktop-runtime-cache')
const MANIFEST = path.join(BIN, '.runtime-manifest.json')

/**
 * 版本与校验和都写死。校验和来源：
 * - node：nodejs.org 的 SHASUMS256.txt
 * - ffmpeg/ffprobe：osxexperts.net 未提供校验文件，取首次下载时记录的 sha256
 * - blender：download.blender.org 只发布 md5（Blender4.5/*.md5）
 */
const RUNTIMES_BY_ARCH = {
  arm64: {
    node: {
      version: '24.22.3',
      url: 'https://nodejs.org/dist/v24.22.3/node-v24.22.3-darwin-arm64.tar.gz',
      sha256: 'ff6e17d4874b76d272212b908cc020d6e815fba5a6c7eaaa06add725840307fd',
      dirName: 'node-v24.22.3-darwin-arm64',
      files: ['node'],
    },
    ffmpeg: {
      version: '6.1.1',
      url: 'https://github.com/eugeneware/ffmpeg-static/releases/download/b6.1.1/ffmpeg-darwin-arm64',
      format: 'raw',
      files: ['ffmpeg'],
    },
    ffprobe: {
      version: '6.1.1',
      url: 'https://github.com/eugeneware/ffmpeg-static/releases/download/b6.1.1/ffprobe-darwin-arm64',
      format: 'raw',
      files: ['ffprobe'],
    },
    blender: {
      version: '4.5.9',
      url: 'https://download.blender.org/release/Blender4.5/blender-4.5.9-macos-arm64.dmg',
      md5: '997e64732581ea7862c1425f11fd821c',
      dmgApp: 'Blender.app',
    },
  },
  x64: {
    node: {
      version: '24.22.3',
      url: 'https://nodejs.org/dist/v24.22.3/node-v24.22.3-darwin-x64.tar.gz',
      shasumsUrl: 'https://nodejs.org/dist/v24.22.3/SHASUMS256.txt',
      archiveName: 'node-v24.22.3-darwin-x64.tar.gz',
      dirName: 'node-v24.22.3-darwin-x64',
      files: ['node'],
    },
    ffmpeg: {
      version: '6.1.1',
      url: 'https://github.com/eugeneware/ffmpeg-static/releases/download/b6.1.1/ffmpeg-darwin-x64',
      format: 'raw',
      files: ['ffmpeg'],
    },
    ffprobe: {
      version: '6.1.1',
      url: 'https://github.com/eugeneware/ffmpeg-static/releases/download/b6.1.1/ffprobe-darwin-x64',
      format: 'raw',
      files: ['ffprobe'],
    },
    blender: {
      version: '4.5.9',
      url: 'https://download.blender.org/release/Blender4.5/blender-4.5.9-macos-x64.dmg',
      dmgApp: 'Blender.app',
    },
  },
}

// ---------------------------------------------------------------- 工具

function log(msg) {
  console.log(`[runtime] ${msg}`)
}

function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true })
}

function fileHash(file, algo = 'sha256') {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash(algo)
    const stream = fs.createReadStream(file)
    stream.on('error', reject)
    stream.on('data', (chunk) => hash.update(chunk))
    stream.on('end', () => resolve(hash.digest('hex')))
  })
}

async function download(url, dest) {
  ensureDir(path.dirname(dest))
  log(`下载 ${url}`)
  const res = await fetch(url, { redirect: 'follow' })
  if (!res.ok) throw new Error(`下载失败 ${res.status} ${res.statusText}：${url}`)
  if (!res.body) throw new Error(`响应没有内容：${url}`)
  await pipeline(Readable.fromWeb(res.body), fs.createWriteStream(dest))
  const size = fs.statSync(dest).size
  if (size < 1024) throw new Error(`下载内容过小（${size} 字节）：${url}`)
  return dest
}

async function fetchCached(url, filename, fallbackUrls = []) {
  const cached = path.join(CACHE, filename)
  if (fs.existsSync(cached)) {
    log(`使用缓存 ${cached}`)
    return cached
  }
  const urls = [url, ...fallbackUrls].filter(Boolean)
  let lastErr = null
  for (const u of urls) {
    try {
      return await download(u, cached)
    } catch (e) {
      lastErr = e
      log(`下载失败，尝试备用地址：${e.message}`)
    }
  }
  throw lastErr || new Error(`下载失败：${url}`)
}

async function verify(file, spec) {
  if (spec.sha256) {
    const got = await fileHash(file, 'sha256')
    if (got !== spec.sha256) {
      throw new Error(`sha256 不匹配（${path.basename(file)}）\n  期望 ${spec.sha256}\n  实际 ${got}`)
    }
    log(`sha256 通过（${path.basename(file)}）`)
    return
  }
  if (spec.shasumsUrl && spec.archiveName) {
    const res = await fetch(spec.shasumsUrl, { redirect: 'follow' })
    if (!res.ok) throw new Error(`无法获取 SHASUMS256.txt：HTTP ${res.status}`)
    const text = await res.text()
    const line = text.split(/\r?\n/).find((l) => l.trim().endsWith(` ${spec.archiveName}`))
    if (!line) throw new Error(`SHASUMS256.txt 中未找到 ${spec.archiveName}`)
    const expected = line.trim().split(/\s+/)[0].toLowerCase()
    const got = (await fileHash(file, 'sha256')).toLowerCase()
    if (got !== expected) {
      throw new Error(`sha256 不匹配（${spec.archiveName}）\n  期望 ${expected}\n  实际 ${got}`)
    }
    log(`sha256 通过（${spec.archiveName}）`)
    return
  }
  if (spec.md5) {
    const got = await fileHash(file, 'md5')
    if (got !== spec.md5) {
      throw new Error(`md5 不匹配（${path.basename(file)}）\n  期望 ${spec.md5}\n  实际 ${got}`)
    }
    log(`md5 通过（${path.basename(file)}）`)
    return
  }
  log(`跳过哈希校验（${path.basename(file)} 未配置固定校验和）`)
}

/** 让 macOS 不再把下载来的二进制标成隔离文件 */
function clearQuarantine(target) {
  try {
    execFileSync('xattr', ['-dr', 'com.apple.quarantine', target], { stdio: 'ignore' })
  } catch {
    /* 没有该属性时会报错，忽略 */
  }
}

function run(cmd, args, opts = {}) {
  return execFileSync(cmd, args, { encoding: 'utf8', ...opts })
}

// ---------------------------------------------------------------- 各运行时

async function installNode({ force, targetArch, RUNTIMES }) {
  const target = path.join(BIN, 'node')
  const spec = RUNTIMES.node
  if (!force && fs.existsSync(target)) {
    const v = run(target, ['-v']).trim()
    if (v === `v${spec.version}`) {
      log(`node 已是 v${spec.version}，跳过`)
      return
    }
  }
  const archive = await fetchCached(spec.url, `node-v${spec.version}-darwin-${targetArch}.tar.gz`)
  await verify(archive, spec)
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-node-'))
  run('tar', ['-xzf', archive, '-C', tmp])
  const extracted = path.join(tmp, spec.dirName, 'bin', 'node')
  if (!fs.existsSync(extracted)) throw new Error(`压缩包结构不符合预期：${extracted}`)
  ensureDir(BIN)
  fs.copyFileSync(extracted, target)
  fs.chmodSync(target, 0o755)
  clearQuarantine(target)
  fs.rmSync(tmp, { recursive: true, force: true })
  const got = run(target, ['-v']).trim()
  if (got !== `v${spec.version}`) throw new Error(`随包 node 版本异常：${got}`)
  log(`node 就绪：${target}（${got}，${targetArch}）`)
}

async function installFlat({ name, force, targetArch, RUNTIMES }) {
  const spec = RUNTIMES[name]
  const target = path.join(BIN, name)
  if (!force && fs.existsSync(target)) {
    log(`${name} 已存在，跳过`)
    return
  }
  const isRaw = spec.format === 'raw'
  const cacheName = isRaw ? `${name}-${spec.version}-${targetArch}` : `${name}-${spec.version}-${targetArch}.zip`
  const archive = await fetchCached(spec.url, cacheName, spec.fallbackUrls || [])
  await verify(archive, spec)
  ensureDir(BIN)
  if (isRaw) {
    fs.copyFileSync(archive, target)
  } else {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), `sb-${name}-`))
    run('unzip', ['-o', '-q', archive, '-d', tmp])
    const extracted = path.join(tmp, name)
    if (!fs.existsSync(extracted)) throw new Error(`压缩包内缺少 ${name}：${tmp}`)
    fs.copyFileSync(extracted, target)
    fs.rmSync(tmp, { recursive: true, force: true })
  }
  fs.chmodSync(target, 0o755)
  clearQuarantine(target)
  log(`${name} 就绪：${target}（${targetArch}）`)
}

async function installBlender({ force, targetArch, RUNTIMES }) {
  const spec = RUNTIMES.blender
  const target = path.join(BIN, 'blender', 'Blender.app')
  const binPath = path.join(target, 'Contents', 'MacOS', 'Blender')
  if (!force && fs.existsSync(binPath)) {
    log('blender 已存在，跳过')
    return
  }
  const dmg = await fetchCached(spec.url, `blender-${spec.version}-${targetArch}.dmg`)
  await verify(dmg, spec)

  // dmg 必须挂载才能取内容；挂载点用临时目录，结束后一定卸载
  const mnt = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-blender-mnt-'))
  let mounted = false
  try {
    run('hdiutil', ['attach', dmg, '-nobrowse', '-readonly', '-mountpoint', mnt], { stdio: 'pipe' })
    mounted = true
    const src = path.join(mnt, spec.dmgApp)
    if (!fs.existsSync(src)) throw new Error(`dmg 内缺少 ${spec.dmgApp}`)
    ensureDir(path.dirname(target))
    // ditto 能保留资源分支、符号链接与可执行位；rsync/cp -R 会破坏 Blender 包结构
    run('ditto', [src, target])
  } finally {
    if (mounted) {
      try {
        run('hdiutil', ['detach', mnt, '-force'], { stdio: 'pipe' })
      } catch {
        /* 卸载失败不阻塞构建 */
      }
    }
    fs.rmSync(mnt, { recursive: true, force: true })
  }
  if (!fs.existsSync(binPath)) throw new Error(`Blender 可执行文件缺失：${binPath}`)
  clearQuarantine(path.dirname(target))
  log(`blender 就绪：${binPath}`)
}

const DEPTH_MODEL_REPO = 'onnx-community/depth-anything-v2-small'
const DEPTH_MODEL_FILENAME = 'depth-anything-v2-small.onnx'
const DEPTH_ORT_VERSION = '1.21.0'
const DEPTH_MODEL_MIN_BYTES = 90_000_000

function resolveDepthModelUrl() {
  const endpoint = String(process.env.HF_ENDPOINT || 'https://huggingface.co').trim().replace(/\/+$/, '')
  return `${endpoint}/${DEPTH_MODEL_REPO}/resolve/main/onnx/model.onnx`
}

async function downloadWithProxy(url, dest) {
  ensureDir(path.dirname(dest))
  const part = `${dest}.part`
  log(`下载 ${url}`)
  const proxy = String(process.env.HTTPS_PROXY || process.env.https_proxy || process.env.HTTP_PROXY || process.env.http_proxy || '').trim()
  const curlArgs = ['-fL', '--http1.1', '-C', '-', '--retry', '5', '--retry-delay', '3']
  if (proxy) curlArgs.push('-x', proxy)
  curlArgs.push('-o', part, url)
  run('curl', curlArgs, { stdio: 'inherit' })
  const size = fs.statSync(part).size
  if (size < 1024) {
    fs.rmSync(part, { force: true })
    throw new Error(`下载内容过小（${size} 字节）：${url}`)
  }
  fs.renameSync(part, dest)
  return dest
}

function pruneOnnxRuntimeBins(runtimeDir, keepPlatform, keepArch) {
  const napiRoot = path.join(runtimeDir, 'node_modules', 'onnxruntime-node', 'bin', 'napi-v3')
  if (!fs.existsSync(napiRoot)) return
  for (const plat of fs.readdirSync(napiRoot)) {
    const platDir = path.join(napiRoot, plat)
    if (!fs.statSync(platDir).isDirectory()) continue
    if (plat !== keepPlatform) {
      fs.rmSync(platDir, { recursive: true, force: true })
      continue
    }
    for (const arch of fs.readdirSync(platDir)) {
      if (arch !== keepArch) {
        fs.rmSync(path.join(platDir, arch), { recursive: true, force: true })
      }
    }
  }
}

async function installDepthRuntime({ force, targetArch }) {
  const runtimeDir = path.join(BIN, 'depth-runtime')
  const ortPkg = path.join(runtimeDir, 'node_modules', 'onnxruntime-node', 'package.json')
  const modelDir = path.join(runtimeDir, 'models')
  const modelPath = path.join(modelDir, DEPTH_MODEL_FILENAME)

  if (force) {
    fs.rmSync(path.join(runtimeDir, 'node_modules'), { recursive: true, force: true })
  }

  ensureDir(runtimeDir)
  ensureDir(modelDir)

  if (!fs.existsSync(ortPkg)) {
    const pkgJson = path.join(runtimeDir, 'package.json')
    fs.writeFileSync(
      pkgJson,
      JSON.stringify(
        {
          name: 'sb-depth-runtime',
          private: true,
          dependencies: { 'onnxruntime-node': DEPTH_ORT_VERSION },
        },
        null,
        2,
      ) + '\n',
    )
    log(`安装 onnxruntime-node@${DEPTH_ORT_VERSION}（darwin-${targetArch}）...`)
    execFileSync('npm', ['install', '--omit=dev', '--no-audit', '--no-fund', '--ignore-scripts=false'], {
      cwd: runtimeDir,
      stdio: 'inherit',
      env: { ...process.env, npm_config_arch: targetArch, npm_config_platform: 'darwin' },
    })
  } else {
    log('onnxruntime-node 已存在，跳过安装')
  }

  pruneOnnxRuntimeBins(runtimeDir, 'darwin', targetArch)
  clearQuarantine(path.join(runtimeDir, 'node_modules', 'onnxruntime-node'))

  const cachedModel = path.join(CACHE, DEPTH_MODEL_FILENAME)
  if (!force && fs.existsSync(modelPath) && fs.statSync(modelPath).size >= DEPTH_MODEL_MIN_BYTES) {
    log(`深度模型已存在（${(fs.statSync(modelPath).size / 1024 / 1024).toFixed(1)} MB），跳过`)
  } else {
    if (!fs.existsSync(cachedModel) || fs.statSync(cachedModel).size < DEPTH_MODEL_MIN_BYTES) {
      await downloadWithProxy(resolveDepthModelUrl(), cachedModel)
    } else {
      log(`使用缓存模型 ${cachedModel}`)
    }
    fs.copyFileSync(cachedModel, modelPath)
  }

  const modelBytes = fs.statSync(modelPath).size
  if (modelBytes < DEPTH_MODEL_MIN_BYTES) {
    throw new Error(`深度模型文件不完整（${modelBytes} 字节）：${modelPath}`)
  }

  fs.writeFileSync(
    path.join(runtimeDir, 'manifest.json'),
    JSON.stringify(
      {
        generatedAt: new Date().toISOString(),
        platform: 'darwin',
        arch: targetArch,
        onnxruntimeNode: DEPTH_ORT_VERSION,
        modelRepo: DEPTH_MODEL_REPO,
        modelFile: DEPTH_MODEL_FILENAME,
        modelBytes,
      },
      null,
      2,
    ) + '\n',
  )
  log(`深度捕捉运行时就绪：${runtimeDir}（模型 ${(modelBytes / 1024 / 1024).toFixed(1)} MB）`)
}

/** 随包 DSH Blender Bridge 扩展（与 npm dsh-blender-plugin 同源） */
function installBlenderBridgeZip() {
  const src = path.join(ROOT, 'node_modules', 'dsh-blender-plugin', 'extension', 'dsh_blender_bridge.zip')
  const destDir = path.join(BIN, 'blender-bridge')
  const dest = path.join(destDir, 'dsh_blender_bridge.zip')
  if (!fs.existsSync(src)) {
    log('dsh_blender_bridge.zip 缺失（先 npm install dsh-blender-plugin），跳过随包扩展')
    return false
  }
  ensureDir(destDir)
  fs.copyFileSync(src, dest)
  log(`Blender Bridge 扩展 zip 就绪：${dest}`)
  return true
}

function rebuildNativeIfNeeded() {
  const betterSqliteDir = path.join(ROOT, 'node_modules', 'better-sqlite3')
  if (!fs.existsSync(betterSqliteDir)) {
    log('未检测到 better-sqlite3（当前服务端使用 node:sqlite），跳过原生重建')
    return
  }
  log('检测到 better-sqlite3，执行原生模块重建...')
  execFileSync('npm', ['rebuild', 'better-sqlite3'], { cwd: ROOT, stdio: 'inherit' })
}

function cleanMismatchedArch(targetArch) {
  if (!fs.existsSync(MANIFEST)) return false
  try {
    const prev = JSON.parse(fs.readFileSync(MANIFEST, 'utf8'))
    if (prev.arch && prev.arch !== targetArch) {
      log(`检测到架构切换（${prev.arch} -> ${targetArch}），清理旧二进制避免混用`)
      for (const name of ['node', 'ffmpeg', 'ffprobe']) {
        fs.rmSync(path.join(BIN, name), { force: true })
      }
      fs.rmSync(path.join(BIN, 'blender', 'Blender.app'), { recursive: true, force: true })
      fs.rmSync(path.join(BIN, 'depth-runtime', 'node_modules'), { recursive: true, force: true })
      return true
    }
  } catch {
    /* ignore */
  }
  return false
}

function writeManifest(targetArch, RUNTIMES) {
  ensureDir(BIN)
  fs.writeFileSync(
    MANIFEST,
    JSON.stringify(
      {
        generatedAt: new Date().toISOString(),
        arch: targetArch,
        node: RUNTIMES.node.version,
        ffmpeg: RUNTIMES.ffmpeg.version,
        ffprobe: RUNTIMES.ffprobe.version,
        blender: RUNTIMES.blender.version,
        blenderBridge: fs.existsSync(path.join(BIN, 'blender-bridge', 'dsh_blender_bridge.zip')),
        depthRuntime: fs.existsSync(path.join(BIN, 'depth-runtime', 'models', DEPTH_MODEL_FILENAME)),
      },
      null,
      2,
    ) + '\n',
  )
}

// ---------------------------------------------------------------- 入口

const argv = process.argv.slice(2)
const forceFlag = argv.includes('--force')
const onlyIdx = argv.indexOf('--only')
const only = onlyIdx >= 0 ? String(argv[onlyIdx + 1] || '').split(',') : []
const archIdx = argv.indexOf('--arch')
const targetArch = archIdx >= 0 ? String(argv[archIdx + 1] || '').trim() : process.arch

function wants(name) {
  return only.length === 0 || only.includes(name)
}

if (process.platform !== 'darwin') {
  console.error('[runtime] 当前脚本仅支持 macOS 打包')
  process.exit(1)
}
if (!RUNTIMES_BY_ARCH[targetArch]) {
  console.error(`[runtime] 不支持的 macOS 架构：${targetArch}（支持 arm64 / x64）`)
  process.exit(1)
}

const RUNTIMES = RUNTIMES_BY_ARCH[targetArch]
const force = forceFlag || cleanMismatchedArch(targetArch)

try {
  if (wants('node')) await installNode({ force, targetArch, RUNTIMES })
  if (wants('ffmpeg')) await installFlat({ name: 'ffmpeg', force, targetArch, RUNTIMES })
  if (wants('ffprobe')) await installFlat({ name: 'ffprobe', force, targetArch, RUNTIMES })
  if (wants('blender')) {
    await installBlender({ force, targetArch, RUNTIMES })
    installBlenderBridgeZip()
  }
  if (wants('bridge') && !wants('blender')) installBlenderBridgeZip()
  if (wants('depth')) await installDepthRuntime({ force, targetArch })
  rebuildNativeIfNeeded()
  writeManifest(targetArch, RUNTIMES)
  log(`全部完成（darwin-${targetArch}）`)
} catch (e) {
  console.error(`[runtime] 失败：${e.message}`)
  process.exit(1)
}
