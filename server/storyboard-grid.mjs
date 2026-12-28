/**
 * 分镜多宫格生成与智能切格核心引擎：
 * 1. 强约束多宫格总 Prompt 拼装（版式硬约束 + 去文字/边框/编号 + 全局一致 + 逐格定位指令）
 * 2. 像素级智能分割线识别与外框黑/白边切除（自动定位真实横/竖分割带，支持无损重切）
 * 3. 高速无损裁切（ffmpeg 单次 filter_complex 批裁切，缺失 ffmpeg 时纯 Node PNG 回退）
 * 4. 一键应用到画布分镜（回填已有分镜首帧 / 新建连续分镜卡片，绝不破坏原方案）
 */
import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'
import crypto from 'node:crypto'
import { execFile } from 'node:child_process'
import { resolveFfmpeg, run } from './ffmpeg-host.mjs'
import { localFileForRef, projectMediaDir, projectMediaUrl } from './media.mjs'
import { mergeShots, readProject, resolveRoot, safeProjectName, writeProject } from './db.mjs'

export const VALID_LAYOUTS = ['2x2', '2x3', '3x3']
export const VALID_ASPECTS = ['16:9', '9:16']

export function normalizeGridLayout(raw) {
  const s = String(raw || '2x2').trim().toLowerCase().replace(/×/g, 'x')
  return VALID_LAYOUTS.includes(s) ? s : '2x2'
}

export function normalizeGridAspect(raw) {
  const s = String(raw || '16:9').trim()
  return VALID_ASPECTS.includes(s) ? s : '16:9'
}

/**
 * 按版式与画幅计算行列数：
 * - 2x2: 2 列 × 2 行（4 格）
 * - 2x3: 横屏 16:9 用 3 列 × 2 行（每格横构图），竖屏 9:16 用 2 列 × 3 行（每格竖构图）
 * - 3x3: 3 列 × 3 行（9 格）
 */
export function gridDimensions(layout, aspect = '16:9') {
  const l = normalizeGridLayout(layout)
  const a = normalizeGridAspect(aspect)
  if (l === '3x3') return { layout: l, aspect: a, cols: 3, rows: 3, count: 9 }
  if (l === '2x3') {
    return a === '9:16'
      ? { layout: l, aspect: a, cols: 2, rows: 3, count: 6 }
      : { layout: l, aspect: a, cols: 3, rows: 2, count: 6 }
  }
  return { layout: '2x2', aspect: a, cols: 2, rows: 2, count: 4 }
}

/** 拼装强约束多宫格总 Prompt */
export function buildStoryboardGridPrompt({
  layout = '2x2',
  aspect = '16:9',
  globalStyle = '',
  cells = [],
  refAssets = [],
} = {}) {
  const { cols, rows, count } = gridDimensions(layout, aspect)
  const safeCells = Array.isArray(cells) ? cells : []
  const byIdx = new Map()
  for (let i = 0; i < safeCells.length; i++) {
    const c = safeCells[i]
    if (!c || typeof c !== 'object') continue
    const idx = Number.isInteger(Number(c.index)) ? Number(c.index) : i + 1
    byIdx.set(idx, c)
  }

  const lines = [
    `Create a single clean ${rows}x${cols} storyboard grid image (${count} equal-sized cinematic film frames arranged strictly in ${rows} rows by ${cols} columns, left-to-right, top-to-bottom).`,
    `STRICT LAYOUT RULES: Every panel must have identical dimensions and align cleanly on an exact uniform ${rows}x${cols} grid. Edge-to-edge full-bleed panels with NO outer borders, NO thick frames, NO text, NO captions, NO subtitles, NO speech bubbles, NO panel numbers, NO watermarks, NO UI labels.`,
    `CONTINUITY: Maintain strictly consistent character faces, hairstyles, outfits, props, lighting, color grading, and art style across all ${count} panels.`,
  ]

  const styleText = String(globalStyle || '').trim()
  if (styleText) {
    lines.push(`GLOBAL STYLE & LIGHTING: ${styleText}`)
  }

  const refs = Array.isArray(refAssets) ? refAssets.filter((r) => r && (r.label || r.url)) : []
  if (refs.length) {
    const labels = refs
      .map((r) => String(r.label || '').trim())
      .filter(Boolean)
      .slice(0, 8)
    if (labels.length) {
      lines.push(`REFERENCE IDENTITY LOCK: Match the exact appearance of reference assets (${labels.join(', ')}) in every panel where they appear.`)
    }
  }

  lines.push('PANELS:')
  for (let i = 1; i <= count; i++) {
    const r = Math.floor((i - 1) / cols) + 1
    const c = ((i - 1) % cols) + 1
    const cell = byIdx.get(i) || {}
    const shotSize = String(cell.shotSize || cell.shot_size || '').trim()
    const prompt = String(cell.prompt || '').trim() || `Continuation storyboard frame ${i} matching scene continuity`
    const dialogue = String(cell.dialogue || '').trim()
    const sizePrefix = shotSize ? `[${shotSize}] ` : ''
    const moodSuffix = dialogue ? ` (acting emotion matching line: "${dialogue}", DO NOT draw text)` : ''
    lines.push(`Panel ${i} (Row ${r}, Col ${c}): ${sizePrefix}${prompt}${moodSuffix}`)
  }

  return lines.join('\n')
}

// ---------------------------------------------------------------- 纯 Node PNG 编解码（零依赖回退 + 测试工具）

const PNG_SIG = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])

let crcTable = null
function getCrcTable() {
  if (crcTable) return crcTable
  crcTable = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    }
    crcTable[n] = c >>> 0
  }
  return crcTable
}

function crc32(buf) {
  const table = getCrcTable()
  let c = 0xffffffff
  for (let i = 0; i < buf.length; i++) {
    c = table[(c ^ buf[i]) & 0xff] ^ (c >>> 8)
  }
  return (c ^ 0xffffffff) >>> 0
}

function makePngChunk(type, data) {
  const len = Buffer.alloc(4)
  len.writeUInt32BE(data.length, 0)
  const typeBuf = Buffer.from(type, 'ascii')
  const crcBuf = Buffer.alloc(4)
  const combined = Buffer.concat([typeBuf, data])
  crcBuf.writeUInt32BE(crc32(combined), 0)
  return Buffer.concat([len, combined, crcBuf])
}

/** 将 RGB24 原始缓冲编码为标准 PNG（无损） */
export function encodePngRgb(width, height, rgb) {
  const stride = width * 3
  const raw = Buffer.alloc((stride + 1) * height)
  for (let y = 0; y < height; y++) {
    const rowStart = y * (stride + 1)
    raw[rowStart] = 0 // filter type 0 (None)
    rgb.copy(raw, rowStart + 1, y * stride, (y + 1) * stride)
  }
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(width, 0)
  ihdr.writeUInt32BE(height, 4)
  ihdr[8] = 8 // bit depth
  ihdr[9] = 2 // color type RGB
  ihdr[10] = 0
  ihdr[11] = 0
  ihdr[12] = 0
  const idat = zlib.deflateSync(raw, { level: 6 })
  return Buffer.concat([
    PNG_SIG,
    makePngChunk('IHDR', ihdr),
    makePngChunk('IDAT', idat),
    makePngChunk('IEND', Buffer.alloc(0)),
  ])
}

function paethPredictor(a, b, c) {
  const p = a + b - c
  const pa = Math.abs(p - a)
  const pb = Math.abs(p - b)
  const pc = Math.abs(p - c)
  if (pa <= pb && pa <= pc) return a
  if (pb <= pc) return b
  return c
}

/** 解码标准 8-bit RGB/RGBA/Gray PNG 为 { width, height, rgb } */
export function decodePngToRgb(buffer) {
  const buf = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer)
  if (buf.length < 24 || !buf.subarray(0, 8).equals(PNG_SIG)) {
    throw new Error('不是有效的 PNG 图片')
  }
  let pos = 8
  let width = 0
  let height = 0
  let bitDepth = 8
  let colorType = 2
  let interlace = 0
  const idatChunks = []
  while (pos + 8 <= buf.length) {
    const len = buf.readUInt32BE(pos)
    const type = buf.subarray(pos + 4, pos + 8).toString('ascii')
    const dataStart = pos + 8
    const dataEnd = dataStart + len
    if (dataEnd > buf.length) break
    if (type === 'IHDR') {
      width = buf.readUInt32BE(dataStart)
      height = buf.readUInt32BE(dataStart + 4)
      bitDepth = buf[dataStart + 8]
      colorType = buf[dataStart + 9]
      interlace = buf[dataStart + 12]
    } else if (type === 'IDAT') {
      idatChunks.push(buf.subarray(dataStart, dataEnd))
    } else if (type === 'IEND') {
      break
    }
    pos = dataEnd + 4
  }
  if (!width || !height || bitDepth !== 8 || interlace !== 0) {
    throw new Error(`不支持的 PNG 格式（${width}x${height} depth=${bitDepth} interlace=${interlace}）`)
  }
  const bpp = colorType === 6 ? 4 : colorType === 2 ? 3 : colorType === 0 ? 1 : colorType === 4 ? 2 : 0
  if (!bpp) throw new Error(`不支持的 PNG 色彩类型：${colorType}`)

  const inflated = zlib.inflateSync(Buffer.concat(idatChunks))
  const stride = width * bpp
  const recon = Buffer.alloc(stride * height)
  for (let y = 0; y < height; y++) {
    const filter = inflated[y * (stride + 1)]
    const srcOff = y * (stride + 1) + 1
    const dstOff = y * stride
    const prevOff = (y - 1) * stride
    for (let x = 0; x < stride; x++) {
      const raw = inflated[srcOff + x]
      const a = x >= bpp ? recon[dstOff + x - bpp] : 0
      const b = y > 0 ? recon[prevOff + x] : 0
      const c = y > 0 && x >= bpp ? recon[prevOff + x - bpp] : 0
      let val = raw
      if (filter === 1) val = (raw + a) & 0xff
      else if (filter === 2) val = (raw + b) & 0xff
      else if (filter === 3) val = (raw + ((a + b) >> 1)) & 0xff
      else if (filter === 4) val = (raw + paethPredictor(a, b, c)) & 0xff
      recon[dstOff + x] = val
    }
  }

  if (bpp === 3) return { width, height, rgb: recon }
  const rgb = Buffer.alloc(width * height * 3)
  for (let i = 0; i < width * height; i++) {
    if (bpp === 4) {
      rgb[i * 3] = recon[i * 4]
      rgb[i * 3 + 1] = recon[i * 4 + 1]
      rgb[i * 3 + 2] = recon[i * 4 + 2]
    } else if (bpp === 2) {
      const g = recon[i * 2]
      rgb[i * 3] = g
      rgb[i * 3 + 1] = g
      rgb[i * 3 + 2] = g
    } else {
      const g = recon[i]
      rgb[i * 3] = g
      rgb[i * 3 + 1] = g
      rgb[i * 3 + 2] = g
    }
  }
  return { width, height, rgb }
}

/** 轻量读取图片原始宽高（PNG/JPEG 头部优先，兜底 ffprobe） */
export async function probeImageDimensions(filePath) {
  const fd = fs.openSync(filePath, 'r')
  try {
    const head = Buffer.alloc(65536)
    const n = fs.readSync(fd, head, 0, head.length, 0)
    const buf = head.subarray(0, n)
    if (n >= 24 && buf.subarray(0, 8).equals(PNG_SIG)) {
      return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) }
    }
    if (n >= 4 && buf[0] === 0xff && buf[1] === 0xd8) {
      let i = 2
      while (i + 9 < n) {
        if (buf[i] !== 0xff) {
          i++
          continue
        }
        const marker = buf[i + 1]
        if (
          marker === 0xc0 ||
          marker === 0xc1 ||
          marker === 0xc2 ||
          marker === 0xc3 ||
          marker === 0xc5 ||
          marker === 0xc6 ||
          marker === 0xc7 ||
          marker === 0xc9 ||
          marker === 0xca ||
          marker === 0xcb
        ) {
          return { height: buf.readUInt16BE(i + 5), width: buf.readUInt16BE(i + 7) }
        }
        if (marker === 0xd8 || marker === 0xd9 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
          i += 2
          continue
        }
        const segLen = buf.readUInt16BE(i + 2)
        if (segLen < 2) break
        i += 2 + segLen
      }
    }
  } finally {
    fs.closeSync(fd)
  }

  const { ffprobe } = resolveFfmpeg()
  if (ffprobe) {
    const out = await run(ffprobe, [
      '-v',
      'error',
      '-select_streams',
      'v:0',
      '-show_entries',
      'stream=width,height',
      '-of',
      'csv=s=x:p=0',
      filePath,
    ])
    const m = out.trim().match(/^(\d+)x(\d+)/)
    if (m) return { width: Number(m[1]), height: Number(m[2]) }
  }
  throw new Error(`无法读取图片尺寸：${path.basename(filePath)}`)
}

/** 解码图片到 RGB24 扫描缓冲（优先 ffmpeg 缩放至 maxDim 提速，无 ffmpeg 回退纯 Node PNG） */
async function decodeImageForScan(filePath, maxDim = 640) {
  const orig = await probeImageDimensions(filePath)
  const scale = Math.min(1, maxDim / Math.max(orig.width, orig.height))
  const sw = Math.max(16, Math.round(orig.width * scale))
  const sh = Math.max(16, Math.round(orig.height * scale))
  const { ffmpeg } = resolveFfmpeg()

  if (ffmpeg) {
    const rgb = await new Promise((resolve, reject) => {
      execFile(
        ffmpeg,
        [
          '-hide_banner',
          '-loglevel',
          'error',
          '-i',
          filePath,
          '-vf',
          `scale=${sw}:${sh}:flags=area`,
          '-frames:v',
          '1',
          '-f',
          'rawvideo',
          '-pix_fmt',
          'rgb24',
          'pipe:1',
        ],
        { encoding: 'buffer', maxBuffer: sw * sh * 3 + 1024 * 1024, timeout: 30_000 },
        (err, stdout) => {
          if (err) reject(err)
          else resolve(Buffer.isBuffer(stdout) ? stdout : Buffer.from(stdout))
        },
      )
    })
    if (rgb.length >= sw * sh * 3) {
      return { origWidth: orig.width, origHeight: orig.height, width: sw, height: sh, rgb }
    }
  }

  // 回退：纯 Node PNG 解码
  const decoded = decodePngToRgb(fs.readFileSync(filePath))
  return {
    origWidth: decoded.width,
    origHeight: decoded.height,
    width: decoded.width,
    height: decoded.height,
    rgb: decoded.rgb,
  }
}

// ---------------------------------------------------------------- 智能像素分割线检测 + 去黑/白边

function lineStats(rgb, width, height, axis, pos, start, end) {
  let sumL = 0
  let sumL2 = 0
  let sumR = 0
  let sumG = 0
  let sumB = 0
  let count = 0
  const step = Math.max(1, Math.floor((end - start) / 240))
  for (let i = start; i < end; i += step) {
    const x = axis === 'x' ? pos : i
    const y = axis === 'x' ? i : pos
    const off = (y * width + x) * 3
    const r = rgb[off]
    const g = rgb[off + 1]
    const b = rgb[off + 2]
    const lum = 0.299 * r + 0.587 * g + 0.114 * b
    sumL += lum
    sumL2 += lum * lum
    sumR += r
    sumG += g
    sumB += b
    count++
  }
  if (!count) return { meanL: 128, stdL: 99, chromaSpread: 99 }
  const meanL = sumL / count
  const variance = Math.max(0, sumL2 / count - meanL * meanL)
  const stdL = Math.sqrt(variance)
  const meanR = sumR / count
  const meanG = sumG / count
  const meanB = sumB / count
  const chromaSpread = Math.max(Math.abs(meanR - meanG), Math.abs(meanG - meanB), Math.abs(meanR - meanB))
  return { meanL, stdL, chromaSpread }
}

/** 判定一行/一列是否属于纯黑/纯白/纯灰边框或分割线 */
function isBorderOrGutterLine(stats) {
  const isNeutral = stats.chromaSpread <= 18
  const isDark = stats.meanL <= 28 && stats.stdL <= 14 && isNeutral
  const isLight = stats.meanL >= 232 && stats.stdL <= 14 && isNeutral
  const isFlatNeutral = stats.stdL <= 5.5 && isNeutral && (stats.meanL <= 48 || stats.meanL >= 210)
  return isDark || isLight || isFlatNeutral
}

/**
 * 纯函数：在 RGB24 缓冲上扫描四周黑/白外边框与内部横/竖分割线。
 * 返回归一化坐标（0..1）与估算分割线半宽（按原图分辨率缩放）。
 */
export function detectGridSplitsFromRgb({
  rgb,
  width,
  height,
  cols,
  rows,
  origWidth = width,
  origHeight = height,
}) {
  const maxTrimX = Math.floor(width * 0.08)
  const maxTrimY = Math.floor(height * 0.08)

  let left = 0
  while (left < maxTrimX && isBorderOrGutterLine(lineStats(rgb, width, height, 'x', left, 0, height))) left++

  let right = width - 1
  while (right > width - 1 - maxTrimX && isBorderOrGutterLine(lineStats(rgb, width, height, 'x', right, 0, height))) right--

  let top = 0
  while (top < maxTrimY && isBorderOrGutterLine(lineStats(rgb, width, height, 'y', top, 0, width))) top++

  let bottom = height - 1
  while (bottom > height - 1 - maxTrimY && isBorderOrGutterLine(lineStats(rgb, width, height, 'y', bottom, 0, width))) bottom--

  // 安全保护：若整图都是纯色（如测试空图），不裁光
  if (right - left < width * 0.5) {
    left = 0
    right = width - 1
  }
  if (bottom - top < height * 0.5) {
    top = 0
    bottom = height - 1
  }

  const innerW = right - left + 1
  const innerH = bottom - top + 1

  const findSplits = (axis, count, origin, span, crossStart, crossEnd, fullDim, origDim) => {
    const splits = []
    let maxHalfGutterOrig = 0
    const searchRadius = Math.max(4, Math.round(span * 0.08))

    for (let k = 1; k < count; k++) {
      const ideal = origin + (span * k) / count
      const lo = Math.max(origin + 2, Math.floor(ideal - searchRadius))
      const hi = Math.min(origin + span - 2, Math.ceil(ideal + searchRadius))

      // 寻找窗口内最强的连续分割带（黑/白/纯灰低方差带）
      let bestRunStart = -1
      let bestRunEnd = -1
      let bestRunScore = -1
      let runStart = -1
      for (let p = lo; p <= hi + 1; p++) {
        const hit = p <= hi && isBorderOrGutterLine(lineStats(rgb, width, height, axis, p, crossStart, crossEnd))
        if (hit) {
          if (runStart < 0) runStart = p
        } else if (runStart >= 0) {
          const runEnd = p - 1
          const runLen = runEnd - runStart + 1
          const center = (runStart + runEnd) / 2
          const distPenalty = Math.abs(center - ideal) / Math.max(1, searchRadius)
          const score = runLen * 10 - distPenalty * 4
          if (score > bestRunScore) {
            bestRunScore = score
            bestRunStart = runStart
            bestRunEnd = runEnd
          }
          runStart = -1
        }
      }

      if (bestRunStart >= 0) {
        const centerPx = (bestRunStart + bestRunEnd + 1) / 2
        const halfBand = (bestRunEnd - bestRunStart + 1) / 2
        const halfOrig = Math.ceil((halfBand * origDim) / fullDim)
        if (halfOrig > maxHalfGutterOrig) maxHalfGutterOrig = halfOrig
        splits.push(Number((centerPx / fullDim).toFixed(5)))
      } else {
        // 无明显边框带时，用最均匀位置或精确等分点
        splits.push(Number((ideal / fullDim).toFixed(5)))
      }
    }
    return { splits, gutterHalfPx: maxHalfGutterOrig }
  }

  const vx = findSplits('x', cols, left, innerW, top, bottom + 1, width, origWidth)
  const hy = findSplits('y', rows, top, innerH, left, right + 1, height, origHeight)

  const scaleX = origWidth / width
  const scaleY = origHeight / height
  const outerTrim = {
    left: Math.round(left * scaleX),
    top: Math.round(top * scaleY),
    right: Math.round((width - 1 - right) * scaleX),
    bottom: Math.round((height - 1 - bottom) * scaleY),
  }
  const gutterPx = Math.max(vx.gutterHalfPx, hy.gutterHalfPx)

  return {
    x: vx.splits,
    y: hy.splits,
    outerTrim,
    gutterPx,
  }
}

function clampSortedSplits(splits, expectedLen) {
  const arr = Array.isArray(splits) ? splits.map(Number).filter((n) => Number.isFinite(n)) : []
  if (arr.length !== expectedLen) {
    return Array.from({ length: expectedLen }, (_, i) => Number(((i + 1) / (expectedLen + 1)).toFixed(5)))
  }
  const clamped = arr.map((v) => Math.max(0.02, Math.min(0.98, v))).sort((a, b) => a - b)
  // 保证相邻分割线至少留出 3% 宽度，避免 0px 裁切崩溃
  for (let i = 1; i < clamped.length; i++) {
    if (clamped[i] - clamped[i - 1] < 0.03) {
      clamped[i] = Math.min(0.98, clamped[i - 1] + 0.03)
    }
  }
  return clamped.map((v) => Number(v.toFixed(5)))
}

/** 计算每一格的像素裁切矩形（含外框与分割线安全收边） */
export function computeCellCrops({
  width,
  height,
  cols,
  rows,
  xSplits,
  ySplits,
  outerTrim = null,
  trimBorderPx = 0,
}) {
  const xs = clampSortedSplits(xSplits, cols - 1)
  const ys = clampSortedSplits(ySplits, rows - 1)
  const trim = Math.max(0, Math.round(Number(trimBorderPx) || 0))
  const outer = {
    left: Math.max(0, Math.round(Number(outerTrim?.left) || 0)),
    top: Math.max(0, Math.round(Number(outerTrim?.top) || 0)),
    right: Math.max(0, Math.round(Number(outerTrim?.right) || 0)),
    bottom: Math.max(0, Math.round(Number(outerTrim?.bottom) || 0)),
  }

  const xBounds = [outer.left, ...xs.map((f) => Math.round(f * width)), width - outer.right]
  const yBounds = [outer.top, ...ys.map((f) => Math.round(f * height)), height - outer.bottom]

  const crops = []
  let index = 1
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const rawX0 = xBounds[c]
      const rawX1 = xBounds[c + 1]
      const rawY0 = yBounds[r]
      const rawY1 = yBounds[r + 1]
      // 内侧分割线两边各收 trim 像素；外侧已经用 outerTrim 收过，仍允许额外 trim
      const padL = c > 0 ? trim : Math.min(trim, Math.floor((rawX1 - rawX0) * 0.1))
      const padR = c < cols - 1 ? trim : Math.min(trim, Math.floor((rawX1 - rawX0) * 0.1))
      const padT = r > 0 ? trim : Math.min(trim, Math.floor((rawY1 - rawY0) * 0.1))
      const padB = r < rows - 1 ? trim : Math.min(trim, Math.floor((rawY1 - rawY0) * 0.1))

      const maxPadX = Math.max(0, Math.floor((rawX1 - rawX0 - 8) / 2))
      const maxPadY = Math.max(0, Math.floor((rawY1 - rawY0 - 8) / 2))
      const x0 = Math.max(0, Math.min(width - 4, rawX0 + Math.min(padL, maxPadX)))
      const x1 = Math.max(x0 + 4, Math.min(width, rawX1 - Math.min(padR, maxPadX)))
      const y0 = Math.max(0, Math.min(height - 4, rawY0 + Math.min(padT, maxPadY)))
      const y1 = Math.max(y0 + 4, Math.min(height, rawY1 - Math.min(padB, maxPadY)))

      crops.push({
        index,
        row: r,
        col: c,
        x: x0,
        y: y0,
        width: x1 - x0,
        height: y1 - y0,
      })
      index++
    }
  }
  return { xSplits: xs, ySplits: ys, crops }
}

/** 裁切并落盘到项目 assets 目录（ffmpeg 单次批裁切优先，无 ffmpeg 纯 Node PNG 回退） */
export async function sliceImageToProjectAssets({
  appRoot,
  projectId,
  sourceFile,
  jobTag,
  crops,
}) {
  const safeName = safeProjectName(projectId)
  const dir = projectMediaDir(appRoot, safeName)
  fs.mkdirSync(dir, { recursive: true })
  const stamp = `${Date.now().toString(36)}-${crypto.randomBytes(2).toString('hex')}`
  const outputs = crops.map((c) => {
    const file = `grid-slice-${jobTag}-${stamp}-${String(c.index).padStart(2, '0')}.png`
    return {
      ...c,
      file,
      fullPath: path.join(dir, file),
      url: projectMediaUrl(safeName, file),
    }
  })

  const { ffmpeg } = resolveFfmpeg()
  if (ffmpeg) {
    const n = outputs.length
    const splitLabels = outputs.map((_, i) => `[s${i}]`).join('')
    const filterParts = [`[0:v]split=${n}${splitLabels}`]
    const mapArgs = []
    for (let i = 0; i < n; i++) {
      const o = outputs[i]
      filterParts.push(`[s${i}]crop=${o.width}:${o.height}:${o.x}:${o.y}[o${i}]`)
      mapArgs.push('-map', `[o${i}]`, '-frames:v', '1', '-c:v', 'png', o.fullPath)
    }
    await run(ffmpeg, [
      '-hide_banner',
      '-loglevel',
      'error',
      '-y',
      '-i',
      sourceFile,
      '-filter_complex',
      filterParts.join(';'),
      ...mapArgs,
    ])
  } else {
    const decoded = decodePngToRgb(fs.readFileSync(sourceFile))
    for (const o of outputs) {
      const sliceRgb = Buffer.alloc(o.width * o.height * 3)
      for (let row = 0; row < o.height; row++) {
        const srcStart = ((o.y + row) * decoded.width + o.x) * 3
        decoded.rgb.copy(sliceRgb, row * o.width * 3, srcStart, srcStart + o.width * 3)
      }
      fs.writeFileSync(o.fullPath, encodePngRgb(o.width, o.height, sliceRgb))
    }
  }

  return outputs.map((o) => ({
    index: o.index,
    row: o.row,
    col: o.col,
    url: o.url,
    width: o.width,
    height: o.height,
    crop: { x: o.x, y: o.y, width: o.width, height: o.height },
  }))
}

/** 端到端：扫描已保存的大图 → 自动定位分割线与外框 → 切出 N 张干净单图 */
export async function detectAndSliceGridImage({
  appRoot,
  projectId,
  fullImageUrl,
  layout,
  aspect,
  jobTag = 'auto',
}) {
  const sourceFile = localFileForRef(fullImageUrl, appRoot)
  if (!sourceFile || !fs.existsSync(sourceFile)) {
    throw new Error(`未找到多宫格原图文件：${fullImageUrl}`)
  }
  const dims = gridDimensions(layout, aspect)
  const scan = await decodeImageForScan(sourceFile)
  const detected = detectGridSplitsFromRgb({
    rgb: scan.rgb,
    width: scan.width,
    height: scan.height,
    cols: dims.cols,
    rows: dims.rows,
    origWidth: scan.origWidth,
    origHeight: scan.origHeight,
  })
  // 若识别到内部黑/白分割带，自动按检测到的半宽再多收 1px，杜绝残留细线
  const trimBorderPx = detected.gutterPx > 0 ? detected.gutterPx + 1 : 0
  const { xSplits, ySplits, crops } = computeCellCrops({
    width: scan.origWidth,
    height: scan.origHeight,
    cols: dims.cols,
    rows: dims.rows,
    xSplits: detected.x,
    ySplits: detected.y,
    outerTrim: detected.outerTrim,
    trimBorderPx,
  })
  const slices = await sliceImageToProjectAssets({
    appRoot,
    projectId,
    sourceFile,
    jobTag,
    crops,
  })
  return {
    width: scan.origWidth,
    height: scan.origHeight,
    cols: dims.cols,
    rows: dims.rows,
    detectedSplits: {
      x: xSplits,
      y: ySplits,
      outerTrim: detected.outerTrim,
      gutterPx: detected.gutterPx,
    },
    trimBorderPx,
    slices,
  }
}

/** 按用户手动微调的网格线坐标无损重切（0 额外积分） */
export async function resliceGridImage({
  appRoot,
  projectId,
  fullImageUrl,
  layout,
  aspect,
  xSplits,
  ySplits,
  outerTrim = null,
  trimBorderPx = 0,
  jobTag = 'reslice',
}) {
  const sourceFile = localFileForRef(fullImageUrl, appRoot)
  if (!sourceFile || !fs.existsSync(sourceFile)) {
    throw new Error(`未找到多宫格原图文件：${fullImageUrl}`)
  }
  const dims = gridDimensions(layout, aspect)
  const { width, height } = await probeImageDimensions(sourceFile)
  const { xSplits: cleanX, ySplits: cleanY, crops } = computeCellCrops({
    width,
    height,
    cols: dims.cols,
    rows: dims.rows,
    xSplits,
    ySplits,
    outerTrim,
    trimBorderPx,
  })
  const slices = await sliceImageToProjectAssets({
    appRoot,
    projectId,
    sourceFile,
    jobTag,
    crops,
  })
  return {
    width,
    height,
    cols: dims.cols,
    rows: dims.rows,
    xSplits: cleanX,
    ySplits: cleanY,
    trimBorderPx: Math.max(0, Math.round(Number(trimBorderPx) || 0)),
    slices,
  }
}

// ---------------------------------------------------------------- 一键应用到画布（新建 / 回填分镜首帧）

function parseShotNoNumber(no) {
  const m = String(no || '').match(/(\d+)/)
  return m ? Number(m[1]) : 0
}

function formatShotNo(num) {
  return `S${String(Math.max(1, num)).padStart(2, '0')}`
}

/**
 * 将切出的单镜图与提示词复制落盘到画布分镜表（互不污染原方案）。
 * - fill_existing：按 shotId 回填首帧（可选 updatePrompt 是否覆盖首帧提示词）
 * - create_new：在指定分集末尾批量新建连续分镜卡片
 */
export function applyGridSlicesToProject({
  appRoot,
  projectId,
  episode = 1,
  mode = 'create_new',
  mappings = [],
}) {
  const pid = safeProjectName(projectId)
  const ep = Math.max(1, Math.floor(Number(episode) || 1))
  const list = Array.isArray(mappings) ? mappings.filter((m) => m && String(m.imageUrl || '').trim()) : []
  if (!list.length) {
    throw new Error('请至少勾选 1 张切格图片再应用到画布')
  }

  const rootDir = resolveRoot(appRoot)
  const project = readProject(rootDir, pid)
  const existingShots = Array.isArray(project.shots) ? project.shots : []
  const byId = new Map(existingShots.map((s) => [String(s.id), s]))
  const incoming = []
  const appliedIds = []

  if (mode === 'fill_existing') {
    for (const item of list) {
      const shotId = String(item.shotId || '').trim()
      if (!shotId || !byId.has(shotId)) continue
      const target = byId.get(shotId)
      const updatePrompt = item.updatePrompt !== false
      const nextPatch = {
        id: shotId,
        keyframe: String(item.imageUrl).trim(),
      }
      if (updatePrompt && typeof item.prompt === 'string' && item.prompt.trim()) {
        nextPatch.keyframe_prompt = item.prompt.trim()
      }
      if (typeof item.shotSize === 'string' && item.shotSize.trim() && !String(target.size || '').trim()) {
        nextPatch.size = item.shotSize.trim()
      }
      incoming.push(nextPatch)
      appliedIds.push(shotId)
    }
    if (!incoming.length) {
      throw new Error('未匹配到可回填的画布分镜节点，请先在画布选择分镜或改用「新建连续分镜卡片」')
    }
  } else {
    // create_new：按当前集已有最大镜号递增创建连续分镜
    const epShots = existingShots.filter((s) => Number(s.episode) === ep && !s.orphan)
    const usedIds = new Set(existingShots.map((s) => String(s.id)))
    let nextNum = epShots.reduce((max, s) => Math.max(max, parseShotNoNumber(s.no)), 0) + 1
    const epPrefix = `E${String(ep).padStart(2, '0')}`

    for (const item of list) {
      let no = formatShotNo(nextNum)
      let id = `${epPrefix}-${no}`
      while (usedIds.has(id)) {
        nextNum++
        no = formatShotNo(nextNum)
        id = `${epPrefix}-${no}`
      }
      usedIds.add(id)
      nextNum++

      const prompt = String(item.prompt || '').trim()
      const dialogue = String(item.dialogue || '').trim()
      const size = String(item.shotSize || '').trim() || '中景'
      incoming.push({
        id,
        episode: ep,
        no,
        seconds: 4,
        size,
        move: '固定',
        desc: prompt,
        dialogue,
        keyframe: String(item.imageUrl).trim(),
        keyframe_prompt: prompt,
        video_prompt: prompt,
      })
      appliedIds.push(id)
    }
  }

  const mergedShots = mergeShots(existingShots, incoming, 'partial')
  const saved = writeProject(rootDir, pid, { shots: mergedShots })
  return {
    ok: true,
    projectId: pid,
    episode: ep,
    mode: mode === 'fill_existing' ? 'fill_existing' : 'create_new',
    appliedCount: appliedIds.length,
    shotIds: appliedIds,
    shots: saved.shots || mergedShots,
  }
}
