/**
 * 零外部依赖纯 TypeScript QR Code 生成器（ISO/IEC 18004）
 * - 支持 Byte mode UTF-8 编码
 * - 自动选择 Version 1-15 与纠错等级 M（超长自动回退 L）
 * - 完整实现 GF(256) Reed-Solomon 纠错码、分块交织、定位符/校正符/格式/版本信息与 8 掩码惩罚分评估
 * - 输出标准 4-module 静区白底黑码 SVG 路径数据
 */

export type QrEcLevel = 'L' | 'M'

export interface QrSvgData {
  version: number
  ecLevel: QrEcLevel
  size: number
  quietZone: number
  viewBox: string
  pathD: string
  modules: boolean[][]
}

interface VersionEcSpec {
  totalCodewords: number
  ecPerBlock: number
  g1Blocks: number
  g1Data: number
  g2Blocks: number
  g2Data: number
}

// ISO/IEC 18004 Table 9: Version 1..15 for EC Level L and M
const EC_SPECS: Record<QrEcLevel, readonly VersionEcSpec[]> = {
  L: [
    // V1
    { totalCodewords: 26, ecPerBlock: 7, g1Blocks: 1, g1Data: 19, g2Blocks: 0, g2Data: 0 },
    // V2
    { totalCodewords: 44, ecPerBlock: 10, g1Blocks: 1, g1Data: 34, g2Blocks: 0, g2Data: 0 },
    // V3
    { totalCodewords: 70, ecPerBlock: 15, g1Blocks: 1, g1Data: 55, g2Blocks: 0, g2Data: 0 },
    // V4
    { totalCodewords: 100, ecPerBlock: 20, g1Blocks: 1, g1Data: 80, g2Blocks: 0, g2Data: 0 },
    // V5
    { totalCodewords: 134, ecPerBlock: 26, g1Blocks: 1, g1Data: 108, g2Blocks: 0, g2Data: 0 },
    // V6
    { totalCodewords: 172, ecPerBlock: 18, g1Blocks: 2, g1Data: 68, g2Blocks: 0, g2Data: 0 },
    // V7
    { totalCodewords: 196, ecPerBlock: 20, g1Blocks: 2, g1Data: 78, g2Blocks: 0, g2Data: 0 },
    // V8
    { totalCodewords: 242, ecPerBlock: 24, g1Blocks: 2, g1Data: 97, g2Blocks: 0, g2Data: 0 },
    // V9
    { totalCodewords: 292, ecPerBlock: 30, g1Blocks: 2, g1Data: 116, g2Blocks: 0, g2Data: 0 },
    // V10
    { totalCodewords: 346, ecPerBlock: 18, g1Blocks: 2, g1Data: 68, g2Blocks: 2, g2Data: 69 },
    // V11
    { totalCodewords: 404, ecPerBlock: 20, g1Blocks: 4, g1Data: 81, g2Blocks: 0, g2Data: 0 },
    // V12
    { totalCodewords: 466, ecPerBlock: 24, g1Blocks: 2, g1Data: 92, g2Blocks: 2, g2Data: 93 },
    // V13
    { totalCodewords: 532, ecPerBlock: 26, g1Blocks: 4, g1Data: 107, g2Blocks: 0, g2Data: 0 },
    // V14
    { totalCodewords: 581, ecPerBlock: 30, g1Blocks: 3, g1Data: 115, g2Blocks: 1, g2Data: 116 },
    // V15
    { totalCodewords: 655, ecPerBlock: 22, g1Blocks: 5, g1Data: 87, g2Blocks: 1, g2Data: 88 },
  ],
  M: [
    // V1
    { totalCodewords: 26, ecPerBlock: 10, g1Blocks: 1, g1Data: 16, g2Blocks: 0, g2Data: 0 },
    // V2
    { totalCodewords: 44, ecPerBlock: 16, g1Blocks: 1, g1Data: 28, g2Blocks: 0, g2Data: 0 },
    // V3
    { totalCodewords: 70, ecPerBlock: 26, g1Blocks: 1, g1Data: 44, g2Blocks: 0, g2Data: 0 },
    // V4
    { totalCodewords: 100, ecPerBlock: 18, g1Blocks: 2, g1Data: 32, g2Blocks: 0, g2Data: 0 },
    // V5
    { totalCodewords: 134, ecPerBlock: 24, g1Blocks: 2, g1Data: 43, g2Blocks: 0, g2Data: 0 },
    // V6
    { totalCodewords: 172, ecPerBlock: 16, g1Blocks: 4, g1Data: 27, g2Blocks: 0, g2Data: 0 },
    // V7
    { totalCodewords: 196, ecPerBlock: 18, g1Blocks: 4, g1Data: 31, g2Blocks: 0, g2Data: 0 },
    // V8
    { totalCodewords: 242, ecPerBlock: 22, g1Blocks: 2, g1Data: 38, g2Blocks: 2, g2Data: 39 },
    // V9
    { totalCodewords: 292, ecPerBlock: 22, g1Blocks: 3, g1Data: 36, g2Blocks: 2, g2Data: 37 },
    // V10
    { totalCodewords: 346, ecPerBlock: 26, g1Blocks: 4, g1Data: 43, g2Blocks: 1, g2Data: 44 },
    // V11
    { totalCodewords: 404, ecPerBlock: 30, g1Blocks: 1, g1Data: 50, g2Blocks: 4, g2Data: 51 },
    // V12
    { totalCodewords: 466, ecPerBlock: 22, g1Blocks: 6, g1Data: 36, g2Blocks: 2, g2Data: 37 },
    // V13
    { totalCodewords: 532, ecPerBlock: 22, g1Blocks: 8, g1Data: 37, g2Blocks: 1, g2Data: 38 },
    // V14
    { totalCodewords: 581, ecPerBlock: 24, g1Blocks: 4, g1Data: 40, g2Blocks: 5, g2Data: 41 },
    // V15
    { totalCodewords: 655, ecPerBlock: 24, g1Blocks: 5, g1Data: 41, g2Blocks: 5, g2Data: 42 },
  ],
}

// ISO/IEC 18004 Annex E: Alignment pattern center coordinates (Version 1..15)
const ALIGNMENT_PATTERNS: readonly (readonly number[])[] = [
  [],
  [6, 18],
  [6, 22],
  [6, 26],
  [6, 30],
  [6, 34],
  [6, 22, 38],
  [6, 24, 42],
  [6, 26, 46],
  [6, 28, 50],
  [6, 30, 54],
  [6, 32, 58],
  [6, 34, 62],
  [6, 26, 46, 66],
  [6, 26, 48, 70],
]

// Remainder bits after all codewords (Version 1..15)
const REMAINDER_BITS = [0, 7, 7, 7, 7, 7, 0, 0, 0, 0, 0, 0, 0, 3, 3]

// GF(256) exp/log tables with primitive polynomial 0x11d
const GF_EXP = new Uint8Array(512)
const GF_LOG = new Uint8Array(256)
{
  let x = 1
  for (let i = 0; i < 255; i++) {
    GF_EXP[i] = x
    GF_LOG[x] = i
    x <<= 1
    if (x & 0x100) x ^= 0x11d
  }
  for (let i = 255; i < 512; i++) {
    GF_EXP[i] = GF_EXP[i - 255]
  }
}

function gfMul(a: number, b: number): number {
  if (a === 0 || b === 0) return 0
  return GF_EXP[GF_LOG[a] + GF_LOG[b]]
}

function rsGeneratorPoly(degree: number): Uint8Array {
  let poly = new Uint8Array([1])
  for (let i = 0; i < degree; i++) {
    const next = new Uint8Array(poly.length + 1)
    const factor = GF_EXP[i]
    for (let j = 0; j < poly.length; j++) {
      next[j] ^= poly[j]
      next[j + 1] ^= gfMul(poly[j], factor)
    }
    poly = next
  }
  return poly
}

function rsComputeRemainder(data: Uint8Array, ecCount: number): Uint8Array {
  const gen = rsGeneratorPoly(ecCount)
  const rem = new Uint8Array(ecCount)
  for (let i = 0; i < data.length; i++) {
    const factor = data[i] ^ rem[0]
    rem.copyWithin(0, 1)
    rem[ecCount - 1] = 0
    if (factor !== 0) {
      for (let j = 0; j < ecCount; j++) {
        rem[j] ^= gfMul(gen[j + 1], factor)
      }
    }
  }
  return rem
}

function chooseVersionAndLevel(byteLength: number): { version: number; ecLevel: QrEcLevel; spec: VersionEcSpec } {
  const levels: QrEcLevel[] = ['M', 'L']
  for (const ecLevel of levels) {
    const specs = EC_SPECS[ecLevel]
    for (let idx = 0; idx < specs.length; idx++) {
      const version = idx + 1
      const spec = specs[idx]
      const dataCapacityBytes = spec.g1Blocks * spec.g1Data + spec.g2Blocks * spec.g2Data
      const countBits = version <= 9 ? 8 : 16
      const totalBitsNeeded = 4 + countBits + byteLength * 8
      if (totalBitsNeeded <= dataCapacityBytes * 8) {
        return { version, ecLevel, spec }
      }
    }
  }
  throw new Error(`二维码内容过长（${byteLength} 字节），超出 Version 15 容量上限`)
}

function buildDataCodewords(bytes: Uint8Array, version: number, spec: VersionEcSpec): Uint8Array {
  const dataCapacity = spec.g1Blocks * spec.g1Data + spec.g2Blocks * spec.g2Data
  const bits: number[] = []
  const pushBits = (val: number, len: number) => {
    for (let i = len - 1; i >= 0; i--) {
      bits.push((val >>> i) & 1)
    }
  }

  // Mode indicator: Byte = 0100
  pushBits(0b0100, 4)
  // Character count indicator
  pushBits(bytes.length, version <= 9 ? 8 : 16)
  // Payload bytes
  for (let i = 0; i < bytes.length; i++) {
    pushBits(bytes[i], 8)
  }

  const maxBits = dataCapacity * 8
  // Terminator (up to 4 zero bits)
  const termLen = Math.min(4, maxBits - bits.length)
  for (let i = 0; i < termLen; i++) bits.push(0)
  // Pad to byte boundary
  while (bits.length % 8 !== 0) bits.push(0)

  const out = new Uint8Array(dataCapacity)
  const writtenBytes = bits.length / 8
  for (let i = 0; i < writtenBytes; i++) {
    let b = 0
    for (let j = 0; j < 8; j++) {
      b = (b << 1) | bits[i * 8 + j]
    }
    out[i] = b
  }

  // Pad codewords: 0xEC, 0x11 alternating
  let padToggle = true
  for (let i = writtenBytes; i < dataCapacity; i++) {
    out[i] = padToggle ? 0xec : 0x11
    padToggle = !padToggle
  }
  return out
}

function interleaveCodewords(data: Uint8Array, spec: VersionEcSpec): Uint8Array {
  const dataBlocks: Uint8Array[] = []
  const ecBlocks: Uint8Array[] = []
  let offset = 0

  for (let i = 0; i < spec.g1Blocks; i++) {
    const block = data.slice(offset, offset + spec.g1Data)
    offset += spec.g1Data
    dataBlocks.push(block)
    ecBlocks.push(rsComputeRemainder(block, spec.ecPerBlock))
  }
  for (let i = 0; i < spec.g2Blocks; i++) {
    const block = data.slice(offset, offset + spec.g2Data)
    offset += spec.g2Data
    dataBlocks.push(block)
    ecBlocks.push(rsComputeRemainder(block, spec.ecPerBlock))
  }

  const result = new Uint8Array(spec.totalCodewords)
  let pos = 0
  const maxDataLen = Math.max(spec.g1Data, spec.g2Data)
  for (let col = 0; col < maxDataLen; col++) {
    for (let b = 0; b < dataBlocks.length; b++) {
      if (col < dataBlocks[b].length) {
        result[pos++] = dataBlocks[b][col]
      }
    }
  }
  for (let col = 0; col < spec.ecPerBlock; col++) {
    for (let b = 0; b < ecBlocks.length; b++) {
      result[pos++] = ecBlocks[b][col]
    }
  }
  return result
}

function computeFormatBits(ecLevel: QrEcLevel, mask: number): number {
  // Format EC indicator: L = 01, M = 00
  const ecBits = ecLevel === 'L' ? 0b01 : 0b00
  const data = (ecBits << 3) | mask
  let rem = data << 10
  for (let i = 14; i >= 10; i--) {
    if ((rem >>> i) & 1) {
      rem ^= 0b10100110111 << (i - 10)
    }
  }
  return ((data << 10) | rem) ^ 0b101010000010010
}

function computeVersionBits(version: number): number {
  let rem = version << 12
  for (let i = 17; i >= 12; i--) {
    if ((rem >>> i) & 1) {
      rem ^= 0b1111100100101 << (i - 12)
    }
  }
  return (version << 12) | rem
}

function evaluateMaskPenalty(grid: boolean[][]): number {
  const n = grid.length
  let penalty = 0

  // Rule 1: 5+ consecutive same-color modules in row/column
  for (let r = 0; r < n; r++) {
    let runColor = grid[r][0]
    let runLen = 1
    for (let c = 1; c < n; c++) {
      if (grid[r][c] === runColor) {
        runLen++
      } else {
        if (runLen >= 5) penalty += 3 + (runLen - 5)
        runColor = grid[r][c]
        runLen = 1
      }
    }
    if (runLen >= 5) penalty += 3 + (runLen - 5)
  }
  for (let c = 0; c < n; c++) {
    let runColor = grid[0][c]
    let runLen = 1
    for (let r = 1; r < n; r++) {
      if (grid[r][c] === runColor) {
        runLen++
      } else {
        if (runLen >= 5) penalty += 3 + (runLen - 5)
        runColor = grid[r][c]
        runLen = 1
      }
    }
    if (runLen >= 5) penalty += 3 + (runLen - 5)
  }

  // Rule 2: 2x2 blocks of same color
  for (let r = 0; r < n - 1; r++) {
    for (let c = 0; c < n - 1; c++) {
      const v = grid[r][c]
      if (v === grid[r][c + 1] && v === grid[r + 1][c] && v === grid[r + 1][c + 1]) {
        penalty += 3
      }
    }
  }

  // Rule 3: finder-like patterns 10111010000 or 00001011101
  const matchPattern = (arr: boolean[], i: number): boolean => {
    const p1 = [true, false, true, true, true, false, true, false, false, false, false]
    const p2 = [false, false, false, false, true, false, true, true, true, false, true]
    let ok1 = true
    let ok2 = true
    for (let k = 0; k < 11; k++) {
      if (arr[i + k] !== p1[k]) ok1 = false
      if (arr[i + k] !== p2[k]) ok2 = false
    }
    return ok1 || ok2
  }

  for (let r = 0; r < n; r++) {
    for (let c = 0; c <= n - 11; c++) {
      if (matchPattern(grid[r], c)) penalty += 40
    }
  }
  const colBuf = new Array<boolean>(n)
  for (let c = 0; c < n; c++) {
    for (let r = 0; r < n; r++) colBuf[r] = grid[r][c]
    for (let r = 0; r <= n - 11; r++) {
      if (matchPattern(colBuf, r)) penalty += 40
    }
  }

  // Rule 4: balance of dark/light modules
  let dark = 0
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) {
      if (grid[r][c]) dark++
    }
  }
  const total = n * n
  const k = Math.floor(Math.abs(dark * 20 - total * 10) / total)
  penalty += k * 10

  return penalty
}

function maskCondition(mask: number, r: number, c: number): boolean {
  switch (mask) {
    case 0:
      return (r + c) % 2 === 0
    case 1:
      return r % 2 === 0
    case 2:
      return c % 3 === 0
    case 3:
      return (r + c) % 3 === 0
    case 4:
      return (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0
    case 5:
      return ((r * c) % 2) + ((r * c) % 3) === 0
    case 6:
      return (((r * c) % 2) + ((r * c) % 3)) % 2 === 0
    case 7:
      return (((r + c) % 2) + ((r * c) % 3)) % 2 === 0
    default:
      return false
  }
}

export function encodeQrMatrix(text: string): {
  version: number
  ecLevel: QrEcLevel
  size: number
  modules: boolean[][]
} {
  const bytes = new TextEncoder().encode(text)
  const { version, ecLevel, spec } = chooseVersionAndLevel(bytes.length)
  const dataCodewords = buildDataCodewords(bytes, version, spec)
  const finalCodewords = interleaveCodewords(dataCodewords, spec)

  const size = version * 4 + 17
  const modules: boolean[][] = Array.from({ length: size }, () => Array<boolean>(size).fill(false))
  const isFunction: boolean[][] = Array.from({ length: size }, () => Array<boolean>(size).fill(false))

  const setFunc = (r: number, c: number, dark: boolean) => {
    if (r < 0 || r >= size || c < 0 || c >= size) return
    modules[r][c] = dark
    isFunction[r][c] = true
  }

  // 1. Finder patterns + separators
  const drawFinder = (top: number, left: number) => {
    for (let dr = -1; dr <= 7; dr++) {
      for (let dc = -1; dc <= 7; dc++) {
        const r = top + dr
        const c = left + dc
        if (r < 0 || r >= size || c < 0 || c >= size) continue
        const inOuter = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6
        const onBorder = dr === 0 || dr === 6 || dc === 0 || dc === 6
        const inCore = dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4
        setFunc(r, c, inOuter && (onBorder || inCore))
      }
    }
  }
  drawFinder(0, 0)
  drawFinder(0, size - 7)
  drawFinder(size - 7, 0)

  // 2. Timing patterns
  for (let i = 8; i < size - 8; i++) {
    const dark = i % 2 === 0
    if (!isFunction[6][i]) setFunc(6, i, dark)
    if (!isFunction[i][6]) setFunc(i, 6, dark)
  }

  // 3. Alignment patterns
  const centers = ALIGNMENT_PATTERNS[version - 1]
  for (const cr of centers) {
    for (const cc of centers) {
      if (isFunction[cr][cc]) continue
      for (let dr = -2; dr <= 2; dr++) {
        for (let dc = -2; dc <= 2; dc++) {
          const dist = Math.max(Math.abs(dr), Math.abs(dc))
          setFunc(cr + dr, cc + dc, dist !== 1)
        }
      }
    }
  }

  // 4. Reserve format info areas & dark module
  for (let i = 0; i <= 8; i++) {
    if (i !== 6) {
      isFunction[8][i] = true
      isFunction[i][8] = true
    }
  }
  for (let i = size - 8; i < size; i++) {
    isFunction[8][i] = true
    isFunction[i][8] = true
  }
  setFunc(size - 8, 8, true)

  // 5. Version info (Version >= 7)
  if (version >= 7) {
    const vBits = computeVersionBits(version)
    for (let i = 0; i < 18; i++) {
      const bit = ((vBits >>> i) & 1) === 1
      const a = size - 11 + (i % 3)
      const b = Math.floor(i / 3)
      setFunc(a, b, bit)
      setFunc(b, a, bit)
    }
  }

  // 6. Place data bits in zig-zag columns
  const totalBits = finalCodewords.length * 8 + REMAINDER_BITS[version - 1]
  let bitIdx = 0
  let upward = true
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5
    for (let step = 0; step < size; step++) {
      const r = upward ? size - 1 - step : step
      for (let dx = 0; dx < 2; dx++) {
        const c = right - dx
        if (isFunction[r][c]) continue
        let dark = false
        if (bitIdx < finalCodewords.length * 8) {
          const byteVal = finalCodewords[bitIdx >>> 3]
          dark = ((byteVal >>> (7 - (bitIdx & 7))) & 1) === 1
        }
        if (bitIdx < totalBits) bitIdx++
        modules[r][c] = dark
      }
    }
    upward = !upward
  }

  // 7. Apply format info helper
  const writeFormat = (grid: boolean[][], mask: number) => {
    const fBits = computeFormatBits(ecLevel, mask)
    // Copy 1: around top-left finder
    for (let i = 0; i <= 5; i++) grid[8][i] = ((fBits >>> (14 - i)) & 1) === 1
    grid[8][7] = ((fBits >>> 8) & 1) === 1
    grid[8][8] = ((fBits >>> 7) & 1) === 1
    grid[7][8] = ((fBits >>> 6) & 1) === 1
    for (let i = 9; i < 15; i++) grid[14 - i][8] = ((fBits >>> (14 - i)) & 1) === 1

    // Copy 2: bottom-left & top-right
    for (let i = 0; i < 7; i++) grid[size - 1 - i][8] = ((fBits >>> (14 - i)) & 1) === 1
    for (let i = 7; i < 15; i++) grid[8][size - 15 + i] = ((fBits >>> (14 - i)) & 1) === 1
  }

  // 8. Evaluate all 8 masks and pick the lowest penalty
  let bestMask = 0
  let bestPenalty = Number.POSITIVE_INFINITY
  let bestGrid: boolean[][] = modules

  for (let mask = 0; mask < 8; mask++) {
    const candidate = modules.map((row, r) =>
      row.map((val, c) => (isFunction[r][c] ? val : maskCondition(mask, r, c) ? !val : val)),
    )
    writeFormat(candidate, mask)
    const penalty = evaluateMaskPenalty(candidate)
    if (penalty < bestPenalty) {
      bestPenalty = penalty
      bestMask = mask
      bestGrid = candidate
    }
  }
  void bestMask

  return { version, ecLevel, size, modules: bestGrid }
}

/**
 * 将文本编码为带 4-module 静区的 SVG 路径数据
 */
export function renderQrSvgData(text: string, quietZone = 4): QrSvgData {
  const { version, ecLevel, size, modules } = encodeQrMatrix(text)
  const total = size + quietZone * 2
  const segments: string[] = []
  for (let r = 0; r < size; r++) {
    let c = 0
    while (c < size) {
      if (!modules[r][c]) {
        c++
        continue
      }
      const start = c
      while (c < size && modules[r][c]) c++
      const width = c - start
      segments.push(`M${start + quietZone},${r + quietZone}h${width}v1h-${width}z`)
    }
  }

  return {
    version,
    ecLevel,
    size,
    quietZone,
    viewBox: `0 0 ${total} ${total}`,
    pathD: segments.join(''),
    modules,
  }
}
