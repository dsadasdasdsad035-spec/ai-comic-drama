import QRCode from 'qrcode'

export type QrEcLevel = 'L' | 'M' | 'Q' | 'H'

export interface QrSvgData {
  version: number
  ecLevel: QrEcLevel
  size: number
  quietZone: number
  viewBox: string
  pathD: string
  modules: boolean[][]
}

export interface QrRenderOptions {
  errorCorrectionLevel?: QrEcLevel
  margin?: number
  scale?: number
  width?: number
  dark?: string
  light?: string
}

/**
 * 使用标准 qrcode 库生成清晰可扫描的 PNG Data URL（默认整数倍 scale=6，避免非整数缩放导致模块模糊）
 */
export async function renderQrDataUrl(text: string, options: QrRenderOptions = {}): Promise<string> {
  return QRCode.toDataURL(text, {
    errorCorrectionLevel: options.errorCorrectionLevel ?? 'M',
    margin: options.margin ?? 4,
    ...(options.width ? { width: options.width } : { scale: options.scale ?? 6 }),
    color: {
      dark: options.dark ?? '#000000',
      light: options.light ?? '#ffffff',
    },
  })
}

/**
 * 使用标准 qrcode 库生成标准 SVG 字符串
 */
export async function renderQrSvgString(text: string, options: QrRenderOptions = {}): Promise<string> {
  return QRCode.toString(text, {
    type: 'svg',
    errorCorrectionLevel: options.errorCorrectionLevel ?? 'M',
    margin: options.margin ?? 4,
    color: {
      dark: options.dark ?? '#000000',
      light: options.light ?? '#ffffff',
    },
  })
}

/**
 * 使用标准 qrcode 库同步生成 QR 矩阵
 */
export function encodeQrMatrix(
  text: string,
  ecLevel: QrEcLevel = 'M',
): {
  version: number
  ecLevel: QrEcLevel
  size: number
  modules: boolean[][]
} {
  const qr = QRCode.create(text, { errorCorrectionLevel: ecLevel })
  const size = qr.modules.size
  const modules: boolean[][] = Array.from({ length: size }, (_, r) =>
    Array.from({ length: size }, (_, c) => Boolean(qr.modules.get(r, c))),
  )
  return {
    version: qr.version,
    ecLevel,
    size,
    modules,
  }
}

/**
 * 将文本编码为带静区的 SVG 路径数据（基于标准 qrcode 库）
 */
export function renderQrSvgData(text: string, quietZone = 4, ecLevel: QrEcLevel = 'M'): QrSvgData {
  const { version, size, modules } = encodeQrMatrix(text, ecLevel)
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
