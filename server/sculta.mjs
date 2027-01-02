import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)

const DEFAULT_TIMEOUT_MS = 15_000
const MAX_CODE_BYTES = 128 * 1024

export function hashScultaCode(code) {
  return crypto.createHash('sha256').update(String(code || ''), 'utf8').digest('hex').slice(0, 16)
}

/**
 * 探测本机 sculta CLI 可执行文件。
 * 优先级：explicitPath > 环境变量 SCULTA_BIN > PATH 中的 sculta。
 */
export async function detectScultaCli(explicitPath = '') {
  const candidates = []
  const trimmed = String(explicitPath || '').trim()
  if (trimmed) candidates.push(trimmed)
  if (process.env.SCULTA_BIN && process.env.SCULTA_BIN.trim()) {
    candidates.push(process.env.SCULTA_BIN.trim())
  }
  candidates.push('sculta')

  for (const bin of candidates) {
    try {
      const { stdout } = await execFileAsync(bin, ['--version'], { timeout: 3000 })
      const version = String(stdout || '').trim() || 'unknown'
      return { available: true, bin, version }
    } catch {
      // try next candidate
    }
  }
  return { available: false, bin: null, version: null }
}

/**
 * 返回当前 Sculta 双引擎状态（CLI 探测 + 内置 WASM 可用性）。
 */
export async function getScultaStatus(options = {}) {
  const cli = await detectScultaCli(options.cliPath || '')
  let wasmAvailable = false
  let wasmVersion = null
  try {
    await import('sculta-3d')
    wasmAvailable = true
    wasmVersion = 'sculta-3d'
  } catch {
    wasmAvailable = false
  }
  const preferredEngine = cli.available ? 'cli' : (wasmAvailable ? 'wasm' : null)
  return {
    available: Boolean(preferredEngine),
    preferredEngine,
    cli,
    wasm: { available: wasmAvailable, version: wasmVersion },
  }
}

const LOCAL_SYSTEM_ERR_CODES = new Set([
  'ENOENT',
  'EACCES',
  'EPERM',
  'ENOEXEC',
  'ENOTDIR',
  'EISDIR',
  'EMFILE',
  'ENFILE',
  'ENOMEM',
  'EAGAIN',
  'ENOSPC',
  'EROFS',
  'EIO',
  'EPIPE',
  'ETXTBSY',
  'EBUSY',
  'ENAMETOOLONG',
  'ELOOP',
  'EFAULT',
  'EINVAL',
  'UNKNOWN',
])

function isLocalSystemError(err) {
  if (!err || typeof err !== 'object') return false
  if (err.isSystemError === true) return true
  const code = err.code
  if (typeof code === 'string' && LOCAL_SYSTEM_ERR_CODES.has(code)) {
    return true
  }
  const syscall = typeof err.syscall === 'string' ? err.syscall : ''
  if (syscall && (syscall.startsWith('spawn') || typeof err.errno === 'number')) {
    return true
  }
  if (typeof err.errno === 'number' && code !== 'ETIMEDOUT') {
    return true
  }
  if (err.signal && !err.killed && err.signal !== 'SIGTERM') {
    return true
  }
  return false
}

/**
 * 解析可用的临时目录，防止继承失效的 TMPDIR 导致 fs.mkdtempSync 抛出 ENOENT。
 * 优先级：os.tmpdir()（不存在时尝试递归创建） -> "/tmp"（确保存在）。
 */
export function resolveSafeTmpDir() {
  const candidates = []
  const primary = os.tmpdir()
  if (primary && typeof primary === 'string') {
    candidates.push(primary)
  }
  if (!candidates.includes('/tmp')) {
    candidates.push('/tmp')
  }
  for (const dir of candidates) {
    try {
      if (fs.existsSync(dir)) {
        if (fs.statSync(dir).isDirectory()) {
          fs.accessSync(dir, fs.constants.W_OK)
          return dir
        }
        continue
      }
      fs.mkdirSync(dir, { recursive: true })
      fs.accessSync(dir, fs.constants.W_OK)
      return dir
    } catch {
      // try next fallback
    }
  }
  if (!fs.existsSync('/tmp')) {
    fs.mkdirSync('/tmp', { recursive: true })
  }
  return '/tmp'
}

async function compileViaCli(code, bin, timeoutMs) {
  let tmpDir = null
  try {
    tmpDir = fs.mkdtempSync(path.join(resolveSafeTmpDir(), 'sculta-eval-'))
    const inFile = path.join(tmpDir, 'model.sculta')
    const outFile = path.join(tmpDir, 'model.glb')
    fs.writeFileSync(inFile, code, 'utf8')
    await execFileAsync(bin, ['eval', '--strict', '--out', outFile, inFile], {
      timeout: timeoutMs,
      maxBuffer: 4 * 1024 * 1024,
    })
    if (!fs.existsSync(outFile)) {
      throw new Error('sculta CLI 未生成 .glb 文件')
    }
    const buf = fs.readFileSync(outFile)
    return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength)
  } catch (err) {
    if (err?.killed || err?.signal === 'SIGTERM' || err?.code === 'ETIMEDOUT') {
      throw new Error(`Sculta CLI 编译超时（>${timeoutMs}ms）`)
    }
    const stderr = String(err?.stderr || '').trim()
    const wrapped = new Error(stderr || err?.message || 'Sculta CLI 编译失败')
    if (isLocalSystemError(err)) {
      wrapped.isSystemError = true
      if (err?.code !== undefined) wrapped.code = err.code
      if (err?.errno !== undefined) wrapped.errno = err.errno
      if (err?.syscall !== undefined) wrapped.syscall = err.syscall
      if (err?.signal !== undefined) wrapped.signal = err.signal
    }
    wrapped.cause = err
    throw wrapped
  } finally {
    if (tmpDir) {
      try {
        fs.rmSync(tmpDir, { recursive: true, force: true })
      } catch {
        // ignore cleanup error
      }
    }
  }
}

async function compileViaWasm(code, timeoutMs) {
  const mod = await import('sculta-3d')
  if (typeof mod.exportMesh !== 'function') {
    throw new Error('sculta-3d 缺少 exportMesh 导出')
  }
  let timer = null
  try {
    const work = Promise.resolve().then(() => mod.exportMesh(code, 'glb'))
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(`Sculta WASM 编译超时（>${timeoutMs}ms）`)), timeoutMs)
    })
    const result = await Promise.race([work, timeout])
    if (!(result instanceof Uint8Array) || result.byteLength < 20) {
      throw new Error('Sculta WASM 未返回有效的 .glb 数据')
    }
    return result
  } finally {
    if (timer) clearTimeout(timer)
  }
}

/**
 * 解析 glTF 2.0 .glb 二进制头部的 JSON chunk，按 Blender Z-up 坐标系提取
 * bbox / center / parts。
 *
 * glTF 使用 Y-up；Blender import_scene.gltf 自动映射 (x, y, z)_gltf -> (x, -z, y)_blender。
 */
export function parseGlbGeometryMeta(glbBytes, code = '') {
  const bytes = glbBytes instanceof Uint8Array ? glbBytes : new Uint8Array(glbBytes)
  if (bytes.byteLength < 20) {
    throw new Error('无效的 .glb 文件：长度不足')
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const magic = view.getUint32(0, true)
  if (magic !== 0x46546C67) {
    throw new Error('无效的 .glb 文件：缺少 glTF 魔数')
  }
  const chunk0Len = view.getUint32(12, true)
  const chunk0Type = view.getUint32(16, true)
  if (chunk0Type !== 0x4E4F534A) {
    throw new Error('无效的 .glb 文件：首个 chunk 非 JSON')
  }
  const jsonBytes = bytes.subarray(20, 20 + chunk0Len)
  const gltf = JSON.parse(new TextDecoder('utf-8').decode(jsonBytes))

  const accessors = Array.isArray(gltf.accessors) ? gltf.accessors : []
  const meshes = Array.isArray(gltf.meshes) ? gltf.meshes : []
  const nodes = Array.isArray(gltf.nodes) ? gltf.nodes : []

  const toBlenderAxis = (p) => [
    Number(p[0]) || 0,
    -(Number(p[2]) || 0),
    Number(p[1]) || 0,
  ]

  const meshBounds = (meshIndex, translation = [0, 0, 0]) => {
    const mesh = meshes[meshIndex]
    if (!mesh || !Array.isArray(mesh.primitives)) return null
    let min = [Infinity, Infinity, Infinity]
    let max = [-Infinity, -Infinity, -Infinity]
    let found = false
    for (const prim of mesh.primitives) {
      const posIdx = prim?.attributes?.POSITION
      if (posIdx == null) continue
      const acc = accessors[posIdx]
      if (!acc || !Array.isArray(acc.min) || !Array.isArray(acc.max)) continue
      const corners = [
        [acc.min[0], acc.min[1], acc.min[2]],
        [acc.max[0], acc.max[1], acc.max[2]],
      ]
      for (const c of corners) {
        const shifted = [
          (Number(c[0]) || 0) + (Number(translation[0]) || 0),
          (Number(c[1]) || 0) + (Number(translation[1]) || 0),
          (Number(c[2]) || 0) + (Number(translation[2]) || 0),
        ]
        const b = toBlenderAxis(shifted)
        for (let i = 0; i < 3; i++) {
          if (b[i] < min[i]) min[i] = b[i]
          if (b[i] > max[i]) max[i] = b[i]
        }
        found = true
      }
    }
    return found ? { min, max } : null
  }

  let globalMin = [Infinity, Infinity, Infinity]
  let globalMax = [-Infinity, -Infinity, -Infinity]
  const parts = []

  const addBox = (name, box) => {
    if (!box) return
    for (let i = 0; i < 3; i++) {
      if (box.min[i] < globalMin[i]) globalMin[i] = box.min[i]
      if (box.max[i] > globalMax[i]) globalMax[i] = box.max[i]
    }
    const size = [
      Number((box.max[0] - box.min[0]).toFixed(4)),
      Number((box.max[1] - box.min[1]).toFixed(4)),
      Number((box.max[2] - box.min[2]).toFixed(4)),
    ]
    const center = [
      Number(((box.min[0] + box.max[0]) / 2).toFixed(4)),
      Number(((box.min[1] + box.max[1]) / 2).toFixed(4)),
      Number(((box.min[2] + box.max[2]) / 2).toFixed(4)),
    ]
    parts.push({
      name: String(name || `part_${parts.length}`),
      bbox: {
        min: box.min.map((v) => Number(v.toFixed(4))),
        max: box.max.map((v) => Number(v.toFixed(4))),
        size,
      },
      center,
    })
  }

  if (nodes.length > 0) {
    for (let i = 0; i < nodes.length; i++) {
      const node = nodes[i]
      if (node && node.mesh != null) {
        const box = meshBounds(node.mesh, Array.isArray(node.translation) ? node.translation : [0, 0, 0])
        addBox(node.name || meshes[node.mesh]?.name || `node_${i}`, box)
      }
    }
  } else {
    for (let i = 0; i < meshes.length; i++) {
      addBox(meshes[i]?.name || `mesh_${i}`, meshBounds(i))
    }
  }

  if (!Number.isFinite(globalMin[0])) {
    globalMin = [0, 0, 0]
    globalMax = [0, 0, 0]
  }

  const size = [
    Number((globalMax[0] - globalMin[0]).toFixed(4)),
    Number((globalMax[1] - globalMin[1]).toFixed(4)),
    Number((globalMax[2] - globalMin[2]).toFixed(4)),
  ]
  const center = [
    Number(((globalMin[0] + globalMax[0]) / 2).toFixed(4)),
    Number(((globalMin[1] + globalMax[1]) / 2).toFixed(4)),
    Number(((globalMin[2] + globalMax[2]) / 2).toFixed(4)),
  ]

  return {
    coordSystem: 'blender-z-up-meters',
    bbox: {
      min: globalMin.map((v) => Number(v.toFixed(4))),
      max: globalMax.map((v) => Number(v.toFixed(4))),
      size,
    },
    center,
    parts,
    codeHash: hashScultaCode(code),
    byteLength: bytes.byteLength,
  }
}

/**
 * 编译 Sculta-Pipe 源码为 .glb 并提取空间元数据。
 *
 * options:
 *   - cliPath?: string        显式指定本机 sculta CLI 路径
 *   - engine?: 'auto'|'cli'|'wasm'  默认 'auto'（优先 CLI，失败/缺失回退 WASM）
 *   - timeoutMs?: number      默认 15000ms
 *   - outFile?: string        若提供，仅在编译与校验成功后原子写入目标路径（失败不覆写旧文件）
 */
export async function compileScultaModel(code, options = {}) {
  const source = String(code || '').trim()
  if (!source) {
    throw new Error('Sculta 源码不能为空')
  }
  if (Buffer.byteLength(source, 'utf8') > MAX_CODE_BYTES) {
    throw new Error(`Sculta 源码超过大小上限（${MAX_CODE_BYTES} 字节）`)
  }
  const timeoutMs = Number(options.timeoutMs) > 0 ? Number(options.timeoutMs) : DEFAULT_TIMEOUT_MS
  const requestedEngine = options.engine || 'auto'

  let glbBytes = null
  let usedEngine = null
  let engineVersion = null

  if (requestedEngine === 'cli' || requestedEngine === 'auto') {
    const cli = await detectScultaCli(options.cliPath || '')
    if (cli.available && cli.bin) {
      try {
        glbBytes = await compileViaCli(source, cli.bin, timeoutMs)
        usedEngine = 'cli'
        engineVersion = cli.version
      } catch (cliErr) {
        if (requestedEngine === 'auto' && isLocalSystemError(cliErr)) {
          const codeTag = cliErr?.code ? ` (${cliErr.code})` : (cliErr?.signal ? ` (${cliErr.signal})` : '')
          console.warn(
            `[sculta] CLI 编译遭遇本地系统异常${codeTag}，已自动回退至 WASM 引擎:`,
            cliErr?.message || cliErr
          )
        } else {
          throw cliErr
        }
      }
    } else if (requestedEngine === 'cli') {
      throw new Error('未检测到本机 sculta CLI 可执行文件')
    }
  }

  if (!glbBytes) {
    glbBytes = await compileViaWasm(source, timeoutMs)
    usedEngine = 'wasm'
    engineVersion = 'sculta-3d'
  }

  const meta = parseGlbGeometryMeta(glbBytes, source)
  meta.engine = usedEngine
  meta.engineVersion = engineVersion

  if (options.outFile) {
    const dir = path.dirname(options.outFile)
    fs.mkdirSync(dir, { recursive: true })
    const tmpOut = `${options.outFile}.tmp-${process.pid}-${Date.now()}`
    try {
      fs.writeFileSync(tmpOut, glbBytes)
      fs.renameSync(tmpOut, options.outFile)
    } catch (err) {
      try { fs.rmSync(tmpOut, { force: true }) } catch { /* ignore */ }
      throw err
    }
  }

  return {
    glb: glbBytes,
    engine: usedEngine,
    engineVersion,
    meta,
  }
}

let cachedScultaSpecText = null

/**
 * 读取并缓存 sculta-3d 内置的官方语法手册（安全截断至 ~6000 字符），供 LLM 提示词注入。
 */
export async function getScultaSpecText(maxChars = 6000) {
  if (cachedScultaSpecText !== null) return cachedScultaSpecText.slice(0, maxChars)
  try {
    const mod = await import('sculta-3d')
    if (typeof mod.getSpec === 'function') {
      const raw = await mod.getSpec()
      const text = typeof raw === 'string' ? raw : JSON.stringify(raw, null, 2)
      cachedScultaSpecText = text
      return text.slice(0, maxChars)
    }
  } catch {
    /* fallback below */
  }
  cachedScultaSpecText =
    'Sculta-Pipe syntax: assign named primitives with `name = box(w, d, h)`, `cyl(r, h)`, `sphere(r)`, and chain transforms/booleans with `| translate(x, y, z) | rotate(rx, ry, rz) | cut(...) | union(...)`. Units are meters.'
  return cachedScultaSpecText.slice(0, maxChars)
}

/**
 * 经过真实 Sculta 编译器校验 100% 可编译通过的 3D 场景 Few-shot 示例。
 */
export const SCULTA_FEW_SHOT_EXAMPLE = [
  'floor = box(6, 5, 0.1) | move(0, 0, -0.05) | mat("floor", color=(0.28, 0.28, 0.32), roughness=0.85)',
  'back_wall = box(6, 0.15, 3) | move(0, 2.5, 1.5) | mat("wall", color=(0.75, 0.72, 0.68), roughness=0.9)',
  'table_top = box(1.6, 0.8, 0.06) | move(0, 0.3, 0.75) | mat("wood", color=(0.52, 0.34, 0.20), roughness=0.6)',
  'hero_body = cyl(0.22, 1.35) | move(0, -0.6, 0.675) | mat("subject", color=(0.25, 0.45, 0.75), roughness=0.6)',
  'hero_head = sphere(0.14) | move(0, -0.6, 1.52) | mat("skin", color=(0.88, 0.72, 0.60), roughness=0.5)',
  'scene = floor | add(back_wall) | add(table_top) | add(hero_body) | add(hero_head)',
].join('\n')

/**
 * 经过真实 Sculta WASM 编译器校验 100% 可编译通过的 3D 角色白模（风格化低模人偶）Few-shot 示例。
 * Sculta 采用 Z-up 坐标系（编译导出 glTF 时自动映射为 Y-up），脚底贴合 z=0。
 */
export const SCULTA_CHARACTER_FEW_SHOT_EXAMPLE = [
  'leg_l = cyl(0.065, 0.82) | move(-0.11, 0, 0.41) | mat("pants", color=(0.18, 0.22, 0.30), roughness=0.75)',
  'leg_r = cyl(0.065, 0.82) | move(0.11, 0, 0.41) | mat("pants", color=(0.18, 0.22, 0.30), roughness=0.75)',
  'shoe_l = box(0.11, 0.22, 0.07) | move(-0.11, -0.03, 0.035) | mat("shoes", color=(0.12, 0.12, 0.14), roughness=0.6)',
  'shoe_r = box(0.11, 0.22, 0.07) | move(0.11, -0.03, 0.035) | mat("shoes", color=(0.12, 0.12, 0.14), roughness=0.6)',
  'torso = box(0.36, 0.20, 0.56) | move(0, 0, 1.10) | mat("coat", color=(0.24, 0.46, 0.72), roughness=0.65)',
  'arm_l = cyl(0.048, 0.54) | move(-0.24, 0, 1.08) | mat("coat", color=(0.24, 0.46, 0.72), roughness=0.65)',
  'arm_r = cyl(0.048, 0.54) | move(0.24, 0, 1.08) | mat("coat", color=(0.24, 0.46, 0.72), roughness=0.65)',
  'scarf = cyl(0.11, 0.08) | move(0, 0, 1.40) | mat("scarf", color=(0.82, 0.22, 0.24), roughness=0.7)',
  'head = sphere(0.125) | move(0, 0, 1.56) | mat("skin", color=(0.90, 0.75, 0.64), roughness=0.55)',
  'hair = sphere(0.138) | move(0, 0.02, 1.61) | mat("hair", color=(0.14, 0.13, 0.16), roughness=0.6)',
  'character = leg_l | add(leg_r) | add(shoe_l) | add(shoe_r) | add(torso) | add(arm_l) | add(arm_r) | add(scarf) | add(head) | add(hair)',
].join('\n')

/**
 * 针对常见 Sculta 编译错误生成精准的 LLM 纠错提示。
 */
export function buildScultaCompileErrorHint(errorMessage) {
  const msg = String(errorMessage || '')
  const hints = []
  if (/mat\(\)\s*:\s*expected mesh|color\(\)\s*:\s*expected mesh/i.test(msg)) {
    hints.push(
      '【关键语法纠错】`mat(...)` 和 `color(...)` 是网格管道操作符（Op），绝对不能在顶层单独声明材质变量（例如 `mat("wood", color=...)` 或 `wood = mat(...)` 都会报 `expected mesh`）！',
      '请删除所有独立的 `mat(...)` 声明行，改为紧跟在几何体后面通过 `|` 管道附加材质，例如：`table = box(1.6, 0.8, 0.06) | move(0, 0.3, 0.75) | mat("wood", color=(0.52, 0.34, 0.20), roughness=0.6)`。',
    )
  } else if (/expected mesh/i.test(msg)) {
    hints.push(
      '【关键语法纠错】报错 `expected mesh` 表示某个管道操作符（如 `mat`/`color`/`move`/`rot`/`scale`/`add`/`cut`）左侧缺少几何体（mesh）输入。请确保所有操作符都通过 `|` 接在合法的几何体表达式之后，不要顶层单独调用。',
    )
  }
  return hints.join('\n')
}

/**
 * 从 LLM 回复中提取 Sculta-Pipe 代码块与自然语言说明。
 * 会先剥离 <think>...</think> 思考标签，防止推理模型输出干扰代码提取。
 */
export function extractScultaCodeBlock(text) {
  const raw = String(text || '')
    .replace(/<think>[\s\S]*?<\/think>/gi, '')
    .trim()
  const fenceRe = /```(?:sculta|pipe|text|)?\s*\n([\s\S]*?)```/i
  const match = raw.match(fenceRe)
  if (match) {
    const code = match[1].trim()
    const explanation = raw.replace(match[0], '').trim()
    return { code, explanation }
  }
  return { code: raw, explanation: '' }
}
