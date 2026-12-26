export interface DecodedRgbaImage {
  width: number
  height: number
  rgba: Uint8Array
}

export interface ImageSizeProbe {
  width: number
  height: number
  format: 'png' | 'jpeg' | 'webp'
}

export interface MaskBbox {
  minX: number
  minY: number
  maxX: number
  maxY: number
}

export interface ExtractedMask {
  mask: Float32Array
  paintedPixels: number
  bbox: MaskBbox | null
}

export interface FeatherBlendResult {
  rgba: Uint8Array
  weights: Float32Array
  effectiveRadius: number
}

export interface InpaintBlendOutput {
  pngBytes: Buffer
  width: number
  height: number
  effectiveRadius: number
  paintedPixels: number
  bbox: MaskBbox
}

export function encodePngRgba(rgba: Uint8Array, width: number, height: number): Buffer
export function decodePngRgba(buffer: Buffer | Uint8Array): DecodedRgbaImage | null
export function probeImageSize(buffer: Buffer | Uint8Array): ImageSizeProbe | null
export function inferNearestRatio(width: number, height: number): string
export function parseImageDataUrl(dataUrl: string): { bytes: Buffer; mime: string; ext: string }
export function resizeRgbaBilinear(
  src: Uint8Array,
  srcW: number,
  srcH: number,
  dstW: number,
  dstH: number,
): Uint8Array
export function decodeImageToRgba(
  buffer: Buffer | Uint8Array,
  opts?: { targetWidth?: number; targetHeight?: number },
): Promise<DecodedRgbaImage>
export function extractMaskAlpha(rgba: Uint8Array, width: number, height: number): ExtractedMask
export function computeInwardDistanceField(
  mask: Float32Array,
  width: number,
  height: number,
): Float32Array
export function featherBlendRgba(
  origRgba: Uint8Array,
  editedRgba: Uint8Array,
  mask: Float32Array,
  width: number,
  height: number,
  opts?: { featherRadius?: number },
): FeatherBlendResult
export function inspectMaskDataUrl(maskDataUrl: string): Promise<{
  width: number
  height: number
  paintedPixels: number
  bbox: MaskBbox
}>
export function blendFaceRefineInpaint(opts: {
  sourceBytes: Buffer | Uint8Array
  generatedBytes: Buffer | Uint8Array
  maskDataUrl: string
  featherRadius?: number | null
}): Promise<InpaintBlendOutput>
