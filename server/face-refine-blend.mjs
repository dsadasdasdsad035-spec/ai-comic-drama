/**
 * 角色面部真实感微调（P1 局部涂抹）：
 * 图像尺寸/比例探测、PNG 无损编解码（+ ffmpeg JPEG/WebP/缩放回退）、
 * 蒙版解析、精确 2D 欧氏距离向内羽化像素融合。
 *
 * 设计保证：
 * 1. 未涂抹区域（mask === 0）严格逐字节保留原图像素，零误差、零外溢；
 * 2. 涂抹边缘使用平滑向内羽化过渡（smoothstep(dist / R)），消除硬边接缝；
 * 3. 涂抹核心区域（dist >= R 且 mask === 1）100% 采用新生成像素；
 * 4. 最终融合图以无损 PNG 输出，避免 JPEG 量化污染未涂抹区域。
 */

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import zlib from 'node:zlib'
import crypto from 'node:crypto'
import { resolveFfmpeg, run } from './ffmpeg-host.mjs'
import { FaceRefineParamError } from './face-refine.mjs'

const PNG_SIG = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])
const DATA_IMAGE_RE = /^data:image\/(png|jpeg|jpg|webp);base64,([A-Za-z0-9+/=\s]+)$/i

const STANDARD_RATIOS = [
  { key: '16:9', value: 16 / 9 },
  { key: '9:16', value: 9 / 16 },
  { key: '4:3', value: 4 / 3 },
  { key: '3:4', value: 3 / 4 },
  { key: '1:1', value: 1 },
  { key: '21:9', value: 21 / 9 },
]

// ---------------------------------------------------------------- CRC32 & PNG 编解码

const CRC_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) {
      c = (c & 1) ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    }
    table[n] = c >>> 0
  }
  return table
})()

function crc32(buf) {
  let c = 0xffffffff
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8)
  }
  return (c ^ 0xffffffff) >>> 0
}

function makePngChunk(type, data) {
  const typeBuf = Buffer.from(type, 'ascii')
  const lenBuf = Buffer.alloc(4)
  lenBuf.writeUInt32BE(data.length, 0)
  const crcInput = Buffer.concat([typeBuf, data])
  const crcBuf = Buffer.alloc(4)
  crcBuf.writeUInt32BE(crc32(crcInput), 0)
  return Buffer.concat([lenBuf, crcInput, crcBuf])
}

/** 将 RGBA Uint8Array 编码为标准 8-bit RGBA 无损 PNG Buffer */
export function encodePngRgba(rgba, width, height) {
  if (!(width > 0) || !(height > 0)) throw new Error('无效的图片尺寸')
  const expected = width * height * 4
  if (rgba.length !== expected) {
    throw new Error(`RGBA 缓冲区长度不匹配：期望 ${expected}，实际 ${rgba.length}`)
  }
  const stride = width * 4
  const raw = Buffer.alloc((stride + 1) * height)
  for (let y = 0; y < height; y++) {
    const rowStart = y * (stride + 1)
    raw[rowStart] = 0 // filter type 0 (None)
    raw.set(rgba.subarray(y * stride, (y + 1) * stride), rowStart + 1)
  }
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(width, 0)
  ihdr.writeUInt32BE(height, 4)
  ihdr[8] = 8 // bit depth
  ihdr[9] = 6 // color type: RGBA
  ihdr[10] = 0 // compression
  ihdr[11] = 0 // filter
  ihdr[12] = 0 // interlace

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

/**
 * 原生无损解码标准 8-bit 非隔行 PNG（支持灰度/RGB/灰度+Alpha/RGBA）。
 * 遇到索引色、非 8-bit 或隔行 PNG 返回 null，由调用方交由 ffmpeg 回退解码。
 */
export function decodePngRgba(buffer) {
  const buf = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer)
  if (buf.length < 33 || !buf.subarray(0, 8).equals(PNG_SIG)) return null

  let offset = 8
  let width = 0
  let height = 0
  let bitDepth = 0
  let colorType = -1
  let interlace = 0
  const idats = []

  while (offset + 12 <= buf.length) {
    const len = buf.readUInt32BE(offset)
    const type = buf.subarray(offset + 4, offset + 8).toString('ascii')
    const dataStart = offset + 8
    const dataEnd = dataStart + len
    if (dataEnd + 4 > buf.length) return null

    if (type === 'IHDR') {
      if (len < 13) return null
      width = buf.readUInt32BE(dataStart)
      height = buf.readUInt32BE(dataStart + 4)
      bitDepth = buf[dataStart + 8]
      colorType = buf[dataStart + 9]
      interlace = buf[dataStart + 12]
    } else if (type === 'IDAT') {
      idats.push(buf.subarray(dataStart, dataEnd))
    } else if (type === 'IEND') {
      break
    }
    offset = dataEnd + 4
  }

  if (!(width > 0) || !(height > 0) || bitDepth !== 8 || interlace !== 0 || idats.length === 0) {
    return null
  }
  const bppMap = { 0: 1, 2: 3, 4: 2, 6: 4 }
  const bpp = bppMap[colorType]
  if (!bpp) return null

  let inflated
  try {
    inflated = zlib.inflateSync(Buffer.concat(idats))
  } catch {
    return null
  }

  const stride = width * bpp
  if (inflated.length < (stride + 1) * height) return null

  const scanlines = new Uint8Array(stride * height)
  for (let y = 0; y < height; y++) {
    const filter = inflated[y * (stride + 1)]
    const srcOff = y * (stride + 1) + 1
    const dstOff = y * stride
    const prevOff = (y - 1) * stride

    for (let x = 0; x < stride; x++) {
      const raw = inflated[srcOff + x]
      const left = x >= bpp ? scanlines[dstOff + x - bpp] : 0
      const up = y > 0 ? scanlines[prevOff + x] : 0
      const upLeft = y > 0 && x >= bpp ? scanlines[prevOff + x - bpp] : 0
      let val = raw
      if (filter === 1) val = (raw + left) & 0xff
      else if (filter === 2) val = (raw + up) & 0xff
      else if (filter === 3) val = (raw + ((left + up) >> 1)) & 0xff
      else if (filter === 4) val = (raw + paethPredictor(left, up, upLeft)) & 0xff
      else if (filter !== 0) return null
      scanlines[dstOff + x] = val
    }
  }

  const rgba = new Uint8Array(width * height * 4)
  if (colorType === 6) {
    rgba.set(scanlines)
  } else if (colorType === 2) {
    for (let i = 0, j = 0; i < scanlines.length; i += 3, j += 4) {
      rgba[j] = scanlines[i]
      rgba[j + 1] = scanlines[i + 1]
      rgba[j + 2] = scanlines[i + 2]
      rgba[j + 3] = 255
    }
  } else if (colorType === 0) {
    for (let i = 0, j = 0; i < scanlines.length; i++, j += 4) {
      const g = scanlines[i]
      rgba[j] = g
      rgba[j + 1] = g
      rgba[j + 2] = g
      rgba[j + 3] = 255
    }
  } else if (colorType === 4) {
    for (let i = 0, j = 0; i < scanlines.length; i += 2, j += 4) {
      const g = scanlines[i]
      rgba[j] = g
      rgba[j + 1] = g
      rgba[j + 2] = g
      rgba[j + 3] = scanlines[i + 1]
    }
  }
  return { width, height, rgba }
}

// ---------------------------------------------------------------- 图片尺寸探测与比例推断

/** 快速解析 PNG / JPEG / WebP 头部尺寸；无法识别返回 null */
export function probeImageSize(buffer) {
  const buf = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer)
  if (buf.length < 16) return null

  // PNG
  if (buf.length >= 24 && buf.subarray(0, 8).equals(PNG_SIG) && buf.subarray(12, 16).toString('ascii') === 'IHDR') {
    const width = buf.readUInt32BE(16)
    const height = buf.readUInt32BE(20)
    if (width > 0 && height > 0) return { width, height, format: 'png' }
  }

  // JPEG
  if (buf[0] === 0xff && buf[1] === 0xd8) {
    let i = 2
    while (i + 4 < buf.length) {
      if (buf[i] !== 0xff) {
        i++
        continue
      }
      while (i < buf.length && buf[i] === 0xff) i++
      if (i >= buf.length) break
      const marker = buf[i++]
      if (marker === 0xd8 || marker === 0xd9 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
        continue
      }
      if (i + 2 > buf.length) break
      const segLen = buf.readUInt16BE(i)
      if (segLen < 2 || i + segLen > buf.length) break
      const isSof =
        (marker >= 0xc0 && marker <= 0xc3) ||
        (marker >= 0xc5 && marker <= 0xc7) ||
        (marker >= 0xc9 && marker <= 0xcb) ||
        (marker >= 0xcd && marker <= 0xcf)
      if (isSof && segLen >= 7) {
        const height = buf.readUInt16BE(i + 3)
        const width = buf.readUInt16BE(i + 5)
        if (width > 0 && height > 0) return { width, height, format: 'jpeg' }
      }
      i += segLen
    }
  }

  // WebP
  if (
    buf.length >= 30 &&
    buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buf.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    const chunk = buf.subarray(12, 16).toString('ascii')
    if (chunk === 'VP8X' && buf.length >= 30) {
      const width = 1 + (buf[24] | (buf[25] << 8) | (buf[26] << 16))
      const height = 1 + (buf[27] | (buf[28] << 8) | (buf[29] << 16))
      if (width > 0 && height > 0) return { width, height, format: 'webp' }
    }
    if (chunk === 'VP8 ' && buf.length >= 30) {
      const width = buf.readUInt16LE(26) & 0x3fff
      const height = buf.readUInt16LE(28) & 0x3fff
      if (width > 0 && height > 0) return { width, height, format: 'webp' }
    }
    if (chunk === 'VP8L' && buf.length >= 25 && buf[20] === 0x2f) {
      const b0 = buf[21]
      const b1 = buf[22]
      const b2 = buf[23]
      const b3 = buf[24]
      const width = 1 + (((b1 & 0x3f) << 8) | b0)
      const height = 1 + (((b3 & 0x0f) << 10) | (b2 << 2) | ((b1 & 0xc0) >> 6))
      if (width > 0 && height > 0) return { width, height, format: 'webp' }
    }
  }

  return null
}

/** 根据原图宽高自动映射最接近的标准画幅，避免 3:4 人像被错误按 16:9 重绘 */
export function inferNearestRatio(width, height) {
  if (!(width > 0) || !(height > 0)) return '3:4'
  const aspect = width / height
  let best = STANDARD_RATIOS[0].key
  let bestErr = Infinity
  for (const r of STANDARD_RATIOS) {
    const err = Math.abs(Math.log(aspect / r.value))
    if (err < bestErr) {
      bestErr = err
      best = r.key
    }
  }
  return best
}

/** 解析 data:image/...;base64,... */
export function parseImageDataUrl(dataUrl) {
  const m = String(dataUrl || '').trim().match(DATA_IMAGE_RE)
  if (!m) throw new FaceRefineParamError('无效的图片 dataURL 格式')
  const rawExt = m[1].toLowerCase()
  const ext = rawExt === 'jpeg' ? 'jpg' : rawExt
  const mime = `image/${rawExt === 'jpg' ? 'jpeg' : rawExt}`
  const bytes = Buffer.from(m[2].replace(/\s+/g, ''), 'base64')
  if (!bytes.length) throw new FaceRefineParamError('图片 dataURL 解码为空')
  return { bytes, mime, ext }
}

// ---------------------------------------------------------------- 解码与尺寸对齐

/** 纯 JS 双线性缩放回退（供无 ffmpeg 环境缩放纯 PNG 使用） */
export function resizeRgbaBilinear(src, srcW, srcH, dstW, dstH) {
  if (srcW === dstW && srcH === dstH) return new Uint8Array(src)
  const dst = new Uint8Array(dstW * dstH * 4)
  const scaleX = srcW / dstW
  const scaleY = srcH / dstH

  for (let y = 0; y < dstH; y++) {
    const fy = (y + 0.5) * scaleY - 0.5
    const y0 = Math.max(0, Math.min(srcH - 1, Math.floor(fy)))
    const y1 = Math.max(0, Math.min(srcH - 1, y0 + 1))
    const wy = Math.max(0, Math.min(1, fy - y0))

    for (let x = 0; x < dstW; x++) {
      const fx = (x + 0.5) * scaleX - 0.5
      const x0 = Math.max(0, Math.min(srcW - 1, Math.floor(fx)))
      const x1 = Math.max(0, Math.min(srcW - 1, x0 + 1))
      const wx = Math.max(0, Math.min(1, fx - x0))

      const i00 = (y0 * srcW + x0) * 4
      const i10 = (y0 * srcW + x1) * 4
      const i01 = (y1 * srcW + x0) * 4
      const i11 = (y1 * srcW + x1) * 4
      const outIdx = (y * dstW + x) * 4

      const w00 = (1 - wx) * (1 - wy)
      const w10 = wx * (1 - wy)
      const w01 = (1 - wx) * wy
      const w11 = wx * wy

      dst[outIdx] = Math.round(src[i00] * w00 + src[i10] * w10 + src[i01] * w01 + src[i11] * w11)
      dst[outIdx + 1] = Math.round(
        src[i00 + 1] * w00 + src[i10 + 1] * w10 + src[i01 + 1] * w01 + src[i11 + 1] * w11,
      )
      dst[outIdx + 2] = Math.round(
        src[i00 + 2] * w00 + src[i10 + 2] * w10 + src[i01 + 2] * w01 + src[i11 + 2] * w11,
      )
      dst[outIdx + 3] = Math.round(
        src[i00 + 3] * w00 + src[i10 + 3] * w10 + src[i01 + 3] * w01 + src[i11 + 3] * w11,
      )
    }
  }
  return dst
}

async function decodeWithFfmpeg(buffer, targetWidth, targetHeight) {
  const { ffmpeg, ffprobe } = resolveFfmpeg()
  if (!ffmpeg) {
    throw new Error('未找到 ffmpeg，无法解码非 PNG 格式图片或执行缩放对齐')
  }
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-face-refine-'))
  const inFile = path.join(tmpDir, `in-${crypto.randomBytes(3).toString('hex')}.img`)
  const outFile = path.join(tmpDir, 'out.rgba')
  try {
    fs.writeFileSync(inFile, buffer)
    let w = targetWidth || 0
    let h = targetHeight || 0
    if (!(w > 0) || !(h > 0)) {
      const probed = probeImageSize(buffer)
      if (probed) {
        w = probed.width
        h = probed.height
      } else if (ffprobe) {
        const out = await run(ffprobe, [
          '-v',
          'error',
          '-select_streams',
          'v:0',
          '-show_entries',
          'stream=width,height',
          '-of',
          'csv=p=0:s=x',
          inFile,
        ])
        const m = out.trim().match(/^(\d+)x(\d+)$/)
        if (m) {
          w = Number(m[1])
          h = Number(m[2])
        }
      }
    }
    if (!(w > 0) || !(h > 0)) {
      throw new Error('无法探测图片尺寸，图片可能已损坏')
    }
    const args = ['-hide_banner', '-loglevel', 'error', '-y', '-i', inFile]
    if (targetWidth > 0 && targetHeight > 0) {
      args.push('-vf', `scale=${targetWidth}:${targetHeight}:flags=lanczos`)
      w = targetWidth
      h = targetHeight
    }
    args.push('-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgba', outFile)
    await run(ffmpeg, args)
    const raw = fs.readFileSync(outFile)
    if (raw.length !== w * h * 4) {
      throw new Error(`ffmpeg 解码尺寸不匹配：期望 ${w * h * 4} 字节，实际 ${raw.length}`)
    }
    return { width: w, height: h, rgba: new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength) }
  } finally {
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    } catch {
      /* ignore */
    }
  }
}

/** 将任意支持的图片 Buffer 解码为 RGBA，并按需对齐到 targetWidth × targetHeight */
export async function decodeImageToRgba(buffer, { targetWidth = 0, targetHeight = 0 } = {}) {
  const buf = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer)
  const nativePng = decodePngRgba(buf)
  if (nativePng) {
    if (
      targetWidth > 0 &&
      targetHeight > 0 &&
      (nativePng.width !== targetWidth || nativePng.height !== targetHeight)
    ) {
      const { ffmpeg } = resolveFfmpeg()
      if (ffmpeg) {
        try {
          return await decodeWithFfmpeg(buf, targetWidth, targetHeight)
        } catch {
          /* 回落纯 JS 双线性缩放 */
        }
      }
      return {
        width: targetWidth,
        height: targetHeight,
        rgba: resizeRgbaBilinear(nativePng.rgba, nativePng.width, nativePng.height, targetWidth, targetHeight),
      }
    }
    return nativePng
  }
  return decodeWithFfmpeg(buf, targetWidth, targetHeight)
}

// ---------------------------------------------------------------- 蒙版提取与精确向内羽化

/**
 * 从 RGBA 蒙版缓冲提取归一化 [0, 1] 浮点蒙版。
 * 同时兼容：
 * - 透明底画笔蒙版（未涂抹 alpha === 0，涂抹处 alpha > 0，支持半透明红色/白色画笔自动归一化到 1.0）
 * - 黑底白涂不透明蒙版（全图 alpha === 255，按亮度提取，极低暗噪声 < 8/255 归零）
 */
export function extractMaskAlpha(rgba, width, height) {
  const total = width * height
  const mask = new Float32Array(total)

  let minAlpha = 255
  let maxAlpha = 0
  for (let i = 0; i < total; i++) {
    const a = rgba[i * 4 + 3]
    if (a < minAlpha) minAlpha = a
    if (a > maxAlpha) maxAlpha = a
  }

  const useAlphaChannel = minAlpha < 255 && maxAlpha > minAlpha
  let paintedPixels = 0
  let minX = width
  let minY = height
  let maxX = -1
  let maxY = -1

  if (useAlphaChannel) {
    const normMax = maxAlpha > 0 && maxAlpha < 240 ? maxAlpha : 255
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const idx = y * width + x
        const a = rgba[idx * 4 + 3]
        if (a <= 0) {
          mask[idx] = 0
          continue
        }
        const v = Math.min(1, a / normMax)
        mask[idx] = v
        paintedPixels++
        if (x < minX) minX = x
        if (x > maxX) maxX = x
        if (y < minY) minY = y
        if (y > maxY) maxY = y
      }
    }
  } else {
    let maxLuma = 0
    const lumas = new Float32Array(total)
    for (let i = 0; i < total; i++) {
      const o = i * 4
      const l = 0.299 * rgba[o] + 0.587 * rgba[o + 1] + 0.114 * rgba[o + 2]
      lumas[i] = l
      if (l > maxLuma) maxLuma = l
    }
    const normMax = maxLuma > 8 && maxLuma < 240 ? maxLuma : 255
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const idx = y * width + x
        const l = lumas[idx]
        if (l < 8) {
          mask[idx] = 0
          continue
        }
        const v = Math.min(1, l / normMax)
        mask[idx] = v
        paintedPixels++
        if (x < minX) minX = x
        if (x > maxX) maxX = x
        if (y < minY) minY = y
        if (y > maxY) maxY = y
      }
    }
  }

  return {
    mask,
    paintedPixels,
    bbox: paintedPixels > 0 ? { minX, minY, maxX, maxY } : null,
  }
}

/**
 * 1D 精确平方欧氏距离变换（Felzenszwalb & Huttenlocher 2012, O(n)）。
 */
function edt1d(f, n, out, v, z) {
  let k = 0
  v[0] = 0
  z[0] = -Infinity
  z[1] = Infinity
  for (let q = 1; q < n; q++) {
    let s = ((f[q] + q * q) - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k])
    while (s <= z[k]) {
      k--
      s = ((f[q] + q * q) - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k])
    }
    k++
    v[k] = q
    z[k] = s
    z[k + 1] = Infinity
  }
  k = 0
  for (let q = 0; q < n; q++) {
    while (z[k + 1] < q) k++
    const d = q - v[k]
    out[q] = d * d + f[v[k]]
  }
}

/**
 * 计算每个涂抹像素到最近未涂抹像素（mask <= 0）的精确 2D 欧氏距离。
 */
export function computeInwardDistanceField(mask, width, height) {
  const total = width * height
  const INF = 1e20
  const grid = new Float64Array(total)
  let hasZero = false
  for (let i = 0; i < total; i++) {
    if (mask[i] <= 0) {
      grid[i] = 0
      hasZero = true
    } else {
      grid[i] = INF
    }
  }
  if (!hasZero) {
    // 整张蒙版全满时无外部边界，全部返回足够大的距离
    const full = new Float32Array(total)
    full.fill(Math.max(width, height))
    return full
  }

  const maxDim = Math.max(width, height)
  const f = new Float64Array(maxDim)
  const d = new Float64Array(maxDim)
  const v = new Int32Array(maxDim)
  const z = new Float64Array(maxDim + 1)

  // 列方向变换
  for (let x = 0; x < width; x++) {
    for (let y = 0; y < height; y++) f[y] = grid[y * width + x]
    edt1d(f, height, d, v, z)
    for (let y = 0; y < height; y++) grid[y * width + x] = d[y]
  }
  // 行方向变换
  for (let y = 0; y < height; y++) {
    const row = y * width
    for (let x = 0; x < width; x++) f[x] = grid[row + x]
    edt1d(f, width, d, v, z)
    for (let x = 0; x < width; x++) grid[row + x] = d[x]
  }

  const dist = new Float32Array(total)
  for (let i = 0; i < total; i++) {
    dist[i] = grid[i] <= 0 ? 0 : Math.sqrt(grid[i])
  }
  return dist
}

/**
 * 纯函数向内羽化像素融合：
 * - mask <= 0（非涂抹区）：严格原样拷贝 origRgba（100% 像素不变）；
 * - mask > 0 且 0 < dist < effectiveRadius（内边缘）：按 smoothstep(dist / R) 平滑过渡；
 * - mask === 1 且 dist >= effectiveRadius（核心区）：100% 采用 editedRgba。
 */
export function featherBlendRgba(origRgba, editedRgba, mask, width, height, opts = {}) {
  const total = width * height
  const expected = total * 4
  if (origRgba.length !== expected || editedRgba.length !== expected) {
    throw new Error('原图与新图 RGBA 尺寸不匹配')
  }
  if (mask.length !== total) {
    throw new Error('蒙版尺寸与图像不匹配')
  }

  const dist = computeInwardDistanceField(mask, width, height)
  let maxDist = 0
  for (let i = 0; i < total; i++) {
    if (mask[i] > 0 && dist[i] > maxDist) maxDist = dist[i]
  }

  let effectiveRadius
  if (typeof opts.featherRadius === 'number' && Number.isFinite(opts.featherRadius)) {
    effectiveRadius = Math.max(0, opts.featherRadius)
  } else {
    const baseR = Math.max(4, Math.min(24, Math.round(Math.min(width, height) * 0.015)))
    effectiveRadius = maxDist > 0 ? Math.min(baseR, Math.max(1, maxDist * 0.65)) : baseR
  }

  const out = new Uint8Array(expected)
  const weights = new Float32Array(total)

  for (let i = 0; i < total; i++) {
    const o = i * 4
    const m = mask[i]
    if (m <= 0) {
      // 未涂抹区域：直接逐字节拷贝原图，100% 无损不变
      out[o] = origRgba[o]
      out[o + 1] = origRgba[o + 1]
      out[o + 2] = origRgba[o + 2]
      out[o + 3] = origRgba[o + 3]
      weights[i] = 0
      continue
    }

    let w
    if (effectiveRadius <= 0) {
      w = Math.min(1, m)
    } else {
      const t = Math.min(1, dist[i] / effectiveRadius)
      const smooth = t * t * (3 - 2 * t)
      w = Math.max(0, Math.min(1, smooth * m))
    }
    weights[i] = w

    if (w <= 0) {
      out[o] = origRgba[o]
      out[o + 1] = origRgba[o + 1]
      out[o + 2] = origRgba[o + 2]
      out[o + 3] = origRgba[o + 3]
    } else if (w >= 1) {
      out[o] = editedRgba[o]
      out[o + 1] = editedRgba[o + 1]
      out[o + 2] = editedRgba[o + 2]
      out[o + 3] = editedRgba[o + 3]
    } else {
      const inv = 1 - w
      out[o] = Math.round(origRgba[o] * inv + editedRgba[o] * w)
      out[o + 1] = Math.round(origRgba[o + 1] * inv + editedRgba[o + 1] * w)
      out[o + 2] = Math.round(origRgba[o + 2] * inv + editedRgba[o + 2] * w)
      out[o + 3] = Math.round(origRgba[o + 3] * inv + editedRgba[o + 3] * w)
    }
  }

  return { rgba: out, weights, effectiveRadius }
}

/**
 * 预检 P1 蒙版 dataURL（调用上游模型前执行，避免空白蒙版白扣费）。
 */
export async function inspectMaskDataUrl(maskDataUrl) {
  const { bytes } = parseImageDataUrl(maskDataUrl)
  const decoded = await decodeImageToRgba(bytes)
  const { paintedPixels, bbox } = extractMaskAlpha(decoded.rgba, decoded.width, decoded.height)
  if (paintedPixels === 0 || !bbox) {
    throw new FaceRefineParamError('涂抹蒙版为空，请先在面部涂抹需要微调的区域')
  }
  return {
    width: decoded.width,
    height: decoded.height,
    paintedPixels,
    bbox,
  }
}

/**
 * P1 完整局部涂抹融合管线：
 * 将原图、上游新图、蒙版解码并严格对齐至原图分辨率，执行向内羽化融合并输出无损 PNG Buffer。
 */
export async function blendFaceRefineInpaint({
  sourceBytes,
  generatedBytes,
  maskDataUrl,
  featherRadius = null,
}) {
  const orig = await decodeImageToRgba(sourceBytes)
  const { width, height } = orig

  const maskParsed = parseImageDataUrl(maskDataUrl)
  const [edited, maskImg] = await Promise.all([
    decodeImageToRgba(generatedBytes, { targetWidth: width, targetHeight: height }),
    decodeImageToRgba(maskParsed.bytes, { targetWidth: width, targetHeight: height }),
  ])

  const { mask, paintedPixels, bbox } = extractMaskAlpha(maskImg.rgba, width, height)
  if (paintedPixels === 0 || !bbox) {
    throw new FaceRefineParamError('涂抹蒙版为空，请先在面部涂抹需要微调的区域')
  }

  const blended = featherBlendRgba(orig.rgba, edited.rgba, mask, width, height, {
    ...(featherRadius !== null && featherRadius !== undefined ? { featherRadius } : {}),
  })
  const pngBytes = encodePngRgba(blended.rgba, width, height)

  return {
    pngBytes,
    width,
    height,
    effectiveRadius: blended.effectiveRadius,
    paintedPixels,
    bbox,
  }
}
