export type ImageResolution = '1K' | '2K' | '4K'

export declare const IMAGE_RESOLUTIONS: readonly ImageResolution[]
export declare const RATIO_SIZE_BY_RESOLUTION: Readonly<Record<ImageResolution, Readonly<Record<string, string>>>>

export interface ImageResolutionParseResult {
  ok: boolean
  resolution: ImageResolution | ''
  error?: string
}

export interface ResolvedImageRequestSpec {
  providerKind: string
  ratio: string
  requestedResolution: ImageResolution | ''
  effectiveResolution: ImageResolution | ''
  billingSpecKey: string
  apimartResolution?: ImageResolution
  apimartQuality?: string
  pixelSize: string
  clamped: boolean
}

export declare function normalizeImageResolution(raw: unknown): ImageResolution | ''
export declare function parseImageResolutionInput(raw: unknown): ImageResolutionParseResult
export declare function normalizeImageQuality(raw: unknown): string
export declare function arkModelMinResolution(model: string): ImageResolution
export declare function pixelSizeForRatioAndResolution(ratio?: string, resolution?: string): string
export declare function resolveImageRequestSpec(opts?: {
  providerKind?: string
  model?: string
  ratio?: string
  resolution?: unknown
  size?: unknown
  quality?: unknown
  defaultArkResolution?: string
}): ResolvedImageRequestSpec
