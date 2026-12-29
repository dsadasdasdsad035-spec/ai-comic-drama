#!/usr/bin/env node
/**
 * fetch-runtime-win.mjs — 下载并校验 Windows x64 桌面端随包运行时
 *
 * 产物落在 desktop/bin/（已进 .gitignore）：
 *   node.exe          官方 Node x64 可执行文件
 *   ffmpeg.exe        静态 x64 ffmpeg
 *   ffprobe.exe       静态 x64 ffprobe
 *
 * 用法：
 *   node desktop/scripts/fetch-runtime-win.mjs
 *   node desktop/scripts/fetch-runtime-win.mjs --only node
 *   node desktop/scripts/fetch-runtime-win.mjs --force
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
const CACHE = path.join(os.tmpdir(), 'sb-desktop-runtime-win-cache')
const MANIFEST = path.join(BIN, '.runtime-manifest.json')

const NODE_VERSION = '24.22.3'
const NODE_ARCHIVE_NAME = `node-v${NODE_VERSION}-win-x64.zip`
const NODE_URL = `https://nodejs.org/dist/v${NODE_VERSION}/${NODE_ARCHIVE_NAME}`
const NODE_SHASUMS_URL = `https://nodejs.org/dist/v${NODE_VERSION}/SHASUMS256.txt`

const FFMPEG_URL = 'https://www.gyan.dev/ffmpeg/builds/ffmpeg-release-essentials.zip'

const DEPTH_MODEL_REPO = 'onnx-community/depth-anything-v2-small'
const DEPTH_MODEL_FILENAME = 'depth-anything-v2-small.onnx'
const DEPTH_ORT_VERSION = '1.21.0'
const DEPTH_MODEL_MIN_BYTES = 90_000_000

function resolveDepthModelUrl() {
  const endpoint = String(process.env.HF_ENDPOINT || 'https://huggingface.co').trim().replace(/\/+$/, '')
  return `${endpoint}/${DEPTH_MODEL_REPO}/resolve/main/onnx/model.onnx`
}

function log(msg) {
  console.log(`[runtime-win] ${msg}`)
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

async function fetchCached(url, filename) {
  const cached = path.join(CACHE, filename)
  if (fs.existsSync(cached)) {
    log(`使用缓存 ${cached}`)
    return cached
  }
  return download(url, cached)
}

function run(cmd, args, opts = {}) {
  return execFileSync(cmd, args, { encoding: 'utf8', ...opts })
}

function extractZip(archive, destDir) {
  ensureDir(destDir)
  // Windows 10/11 与 GitHub Actions windows-latest 均内置 bsdtar，支持直接解压 zip
  try {
    run('tar', ['-xf', archive, '-C', destDir])
    return
  } catch {
    // 回退到 PowerShell Expand-Archive
    run('powershell', [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      `Expand-Archive -LiteralPath '${archive.replace(/'/g, "''")}' -DestinationPath '${destDir.replace(/'/g, "''")}' -Force`,
    ])
  }
}

function findFileRecursive(dir, targetName) {
  const lower = targetName.toLowerCase()
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isFile() && entry.name.toLowerCase() === lower) return full
    if (entry.isDirectory()) {
      const hit = findFileRecursive(full, targetName)
      if (hit) return hit
    }
  }
  return ''
}

/** 清理可能残留的非 Windows 二进制，避免误打进 Windows 包 */
function cleanNonWindowsBinaries() {
  for (const name of ['node', 'ffmpeg', 'ffprobe']) {
    const p = path.join(BIN, name)
    if (fs.existsSync(p) && fs.statSync(p).isFile()) {
      fs.rmSync(p, { force: true })
      log(`已清理非 Windows 二进制：${p}`)
    }
  }
}

async function verifyNodeSha256(archive) {
  const res = await fetch(NODE_SHASUMS_URL, { redirect: 'follow' })
  if (!res.ok) throw new Error(`无法获取 Node SHASUMS256.txt：HTTP ${res.status}`)
  const text = await res.text()
  const line = text.split(/\r?\n/).find((l) => l.trim().endsWith(` ${NODE_ARCHIVE_NAME}`))
  if (!line) throw new Error(`SHASUMS256.txt 中未找到 ${NODE_ARCHIVE_NAME}`)
  const expected = line.trim().split(/\s+/)[0].toLowerCase()
  const got = (await fileHash(archive, 'sha256')).toLowerCase()
  if (got !== expected) {
    throw new Error(`sha256 不匹配（${NODE_ARCHIVE_NAME}）\n  期望 ${expected}\n  实际 ${got}`)
  }
  log(`sha256 通过（${NODE_ARCHIVE_NAME}）`)
}

async function installNode({ force }) {
  const target = path.join(BIN, 'node.exe')
  if (!force && fs.existsSync(target)) {
    const v = run(target, ['-v']).trim()
    if (v === `v${NODE_VERSION}`) {
      log(`node.exe 已是 v${NODE_VERSION}，跳过`)
      return
    }
  }
  const archive = await fetchCached(NODE_URL, NODE_ARCHIVE_NAME)
  await verifyNodeSha256(archive)
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-node-win-'))
  try {
    extractZip(archive, tmp)
    const extracted = findFileRecursive(tmp, 'node.exe')
    if (!extracted) throw new Error(`压缩包内缺少 node.exe：${tmp}`)
    ensureDir(BIN)
    fs.copyFileSync(extracted, target)
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }
  const got = run(target, ['-v']).trim()
  if (got !== `v${NODE_VERSION}`) throw new Error(`随包 node.exe 版本异常：${got}`)
  log(`node.exe 就绪：${target}（${got}）`)
}

async function installFfmpeg({ force }) {
  const ffmpegTarget = path.join(BIN, 'ffmpeg.exe')
  const ffprobeTarget = path.join(BIN, 'ffprobe.exe')
  if (!force && fs.existsSync(ffmpegTarget) && fs.existsSync(ffprobeTarget)) {
    log('ffmpeg.exe 与 ffprobe.exe 已存在，跳过')
    return
  }
  const archive = await fetchCached(FFMPEG_URL, 'ffmpeg-release-essentials.zip')
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-ffmpeg-win-'))
  try {
    extractZip(archive, tmp)
    const ffmpegSrc = findFileRecursive(tmp, 'ffmpeg.exe')
    const ffprobeSrc = findFileRecursive(tmp, 'ffprobe.exe')
    if (!ffmpegSrc || !ffprobeSrc) {
      throw new Error(`压缩包内缺少 ffmpeg.exe 或 ffprobe.exe：${tmp}`)
    }
    ensureDir(BIN)
    fs.copyFileSync(ffmpegSrc, ffmpegTarget)
    fs.copyFileSync(ffprobeSrc, ffprobeTarget)
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }
  run(ffmpegTarget, ['-version'], { stdio: 'ignore' })
  run(ffprobeTarget, ['-version'], { stdio: 'ignore' })
  log(`ffmpeg.exe / ffprobe.exe 就绪：${BIN}`)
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

async function installDepthRuntime({ force }) {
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
    log(`安装 onnxruntime-node@${DEPTH_ORT_VERSION}（win32-x64）...`)
    const npmCmd = process.platform === 'win32' ? 'npm.cmd' : 'npm'
    execFileSync(npmCmd, ['install', '--omit=dev', '--no-audit', '--no-fund'], {
      cwd: runtimeDir,
      stdio: 'inherit',
      shell: process.platform === 'win32',
      env: { ...process.env, npm_config_arch: 'x64', npm_config_platform: 'win32' },
    })
  } else {
    log('onnxruntime-node 已存在，跳过安装')
  }

  pruneOnnxRuntimeBins(runtimeDir, 'win32', 'x64')

  const cachedModel = path.join(CACHE, DEPTH_MODEL_FILENAME)
  if (!force && fs.existsSync(modelPath) && fs.statSync(modelPath).size >= DEPTH_MODEL_MIN_BYTES) {
    log(`深度模型已存在（${(fs.statSync(modelPath).size / 1024 / 1024).toFixed(1)} MB），跳过`)
  } else {
    if (!fs.existsSync(cachedModel) || fs.statSync(cachedModel).size < DEPTH_MODEL_MIN_BYTES) {
      const part = `${cachedModel}.part`
      await download(resolveDepthModelUrl(), part)
      fs.renameSync(part, cachedModel)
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
        platform: 'win32',
        arch: 'x64',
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

function rebuildNativeIfNeeded() {
  const betterSqliteDir = path.join(ROOT, 'node_modules', 'better-sqlite3')
  if (!fs.existsSync(betterSqliteDir)) {
    log('未检测到 better-sqlite3（当前服务端使用 node:sqlite），跳过原生重建')
    return
  }
  log('检测到 better-sqlite3，执行原生模块重建...')
  const npmCmd = process.platform === 'win32' ? 'npm.cmd' : 'npm'
  execFileSync(npmCmd, ['rebuild', 'better-sqlite3'], {
    cwd: ROOT,
    stdio: 'inherit',
    shell: process.platform === 'win32',
  })
}

function writeManifest() {
  ensureDir(BIN)
  fs.writeFileSync(
    MANIFEST,
    JSON.stringify(
      {
        generatedAt: new Date().toISOString(),
        platform: process.platform,
        arch: process.arch,
        node: NODE_VERSION,
        ffmpeg: fs.existsSync(path.join(BIN, 'ffmpeg.exe')),
        ffprobe: fs.existsSync(path.join(BIN, 'ffprobe.exe')),
        depthRuntime: fs.existsSync(path.join(BIN, 'depth-runtime', 'models', DEPTH_MODEL_FILENAME)),
      },
      null,
      2,
    ) + '\n',
  )
}

// ---------------------------------------------------------------- 入口

const argv = process.argv.slice(2)
const force = argv.includes('--force')
const onlyIdx = argv.indexOf('--only')
const only = onlyIdx >= 0 ? String(argv[onlyIdx + 1] || '').split(',') : []

function wants(name) {
  return only.length === 0 || only.includes(name)
}

if (process.platform !== 'win32') {
  console.error('[runtime-win] 当前脚本仅用于 Windows x64 构建环境')
  process.exit(1)
}

try {
  cleanNonWindowsBinaries()
  if (wants('node')) await installNode({ force })
  if (wants('ffmpeg')) await installFfmpeg({ force })
  if (wants('depth')) await installDepthRuntime({ force })
  rebuildNativeIfNeeded()
  writeManifest()
  log('全部完成')
} catch (e) {
  console.error(`[runtime-win] 失败：${e.message}`)
  process.exit(1)
}
