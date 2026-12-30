export type AssetRefineKind = 'scene' | 'prop'
export type AssetRefineMode = 'annotate' | 'inpaint' | 'preset'
export type StructureStrength = 'strong' | 'balanced' | 'creative'

export interface SceneTuningInput {
  preset?: string
  view?: 'keep' | 'panorama' | 'pano_360' | 'ultra_wide' | 'bird_eye' | 'low_angle' | 'cinemascope_239'
  timeWeather?: string[]
  colorTempK?: number
  lightQuality?: 'soft' | 'hard' | 'rim_backlight'
  surfaceMaterial?: 'wet_reflection' | 'weathered_wall' | 'film_grain_35mm' | 'clean_arch' | 'tilt_shift'
  artStyle?: 'cinematic_real' | 'guoman_cyber' | 'ink_wash' | 'wasteland' | 'healing_handdrawn'
  dofLens?: 'deep_focus' | 'shallow_bokeh' | 'aerial_perspective' | 'anamorphic_flare'
}

export interface PropTuningInput {
  preset?: string
  materials?: string[]
  wearLevel?: 'brand_new' | 'light_wear' | 'battle_worn' | 'rusted' | 'muddy_scorched'
  lightingBg?: 'studio_clean' | 'macro_product' | 'dark_rim' | 'cyber_neon_refl'
  craftDetail?: 'minimal_industrial' | 'precision_mecha' | 'handcrafted_raw' | 'antique_patina'
  viewStyle?: 'keep_view' | 'three_view' | 'iso_45' | 'realistic_photo' | 'guoman_painted'
}

export class AssetRefineParamError extends Error {
  status: number
  kind: string
  code: string
  constructor(message: string, opts?: { status?: number; kind?: string; code?: string })
}

export interface AssetRefinePresetEntry {
  id: string
  assetKind: AssetRefineKind
  label: string
  desc: string
  aliases: string[]
  prompt: string
  summary: string
  custom?: boolean
}

export interface AssetRefinePinAnnotation {
  id: string
  index: number
  marker: string
  kind: 'pin'
  x: number
  y: number
  instruction: string
}

export interface AssetRefineBoxAnnotation {
  id: string
  index: number
  marker: string
  kind: 'box'
  x: number
  y: number
  w: number
  h: number
  instruction: string
}

export type AssetRefineAnnotation = AssetRefinePinAnnotation | AssetRefineBoxAnnotation

export interface ValidatedAssetRefineInput {
  projectId: string
  assetId: string
  assetName: string
  assetKind: AssetRefineKind
  sourceImageUrl: string
  modelKey: string
  mode: AssetRefineMode
  annotations: AssetRefineAnnotation[]
  preset: AssetRefinePresetEntry | null
  strength: number
  structureStrength: StructureStrength | ''
  sceneTuning: SceneTuningInput | null
  propTuning: PropTuningInput | null
  customPrompt: string
  maskDataUrl: string
  ratio: string
  resolution: string
  quality: string
  featherRadius: number | null
}

export interface AssetRefinePromptResult {
  appliedPrompt: string
  summaryNotes: string
  normalized: ValidatedAssetRefineInput
}

export interface AssetRefineSourceImage {
  bytes: Buffer
  mime: string
  ext: string
  dataUrl: string
}

export interface AssetRefineDeps {
  root?: string
  outDir?: string
  defaultImageModel?: string
  upstreamTimeoutMs?: number
  readJson?: (req: any) => Promise<any>
  safeProjectName?: (name: string) => string
  parseProjectMediaUrl?: (ref: string) => { name: string; file: string } | null
  localFileForRef?: (ref: string, root: string) => string | null
  resolveCreativeFile?: (root: string, url: string) => string
  saveProjectImage?: (
    root: string,
    project: string,
    bytes: Buffer,
    ext?: string,
    prefix?: string,
  ) => { url: string; file?: string }
  pickModel?: (modelKey?: string) => {
    entry?: any
    provider?: any
    error?: { status?: number; kind?: string; message: string }
  }
  billingDecision?: (provider: any, req: any) => { error?: { status?: number; [k: string]: any } } | null
  guardImage?: (opts: {
    provider: any
    providerKind: string
    req: any
    model: string
    n: number
    specKey?: string
    projectId: string
  }) => any
  finalizeImage?: (ctx: any, opts: { produced: number; taskDatas: unknown[] }) => void
  releaseHold?: (ctx: any, reason: string) => void
  providerKey?: (provider: any) => string
  missingKeyMessage?: (provider: any) => string
  generateEditedImage?: (ctx: {
    prompt: string
    ratio: string
    resolution?: string
    quality?: string
    pixelSize?: string
    specKey?: string
    sourceImg: AssetRefineSourceImage
    sourceImageUrl: string
    modelKey: string
    entry?: any
    provider?: any
    apiKey?: string
    signal?: AbortSignal
  }) => Promise<{ bytes: Buffer | Uint8Array; ext?: string; taskData?: unknown }>
  resolveApimartBaseUrl?: (baseUrl?: string) => string
  probeApimartReachable?: (opts: any) => Promise<boolean>
  resolveApimartHttpsProxy?: () => string
  uploadApimartImage?: (opts: any) => Promise<{ url: string }>
  buildApimartImagePayload?: (opts: any) => any
  submitApimartImage?: (opts: any) => Promise<{ url?: string; taskId?: string }>
  pollApimartTask?: (opts: any) => Promise<any>
  imageUrlsFromTask?: (taskData: any) => string[]
  downloadApimartResult?: (opts: any) => Promise<{ bytes: Buffer; contentType?: string }>
  fetchImpl?: typeof fetch
}

export type AssetRefineHttpHandler = (
  req: any,
  res: any,
  urlOverride?: string,
) => Promise<boolean>

export const ASSET_REFINE_SCENE_PRESETS: Record<string, AssetRefinePresetEntry>
export const ASSET_REFINE_PROP_PRESETS: Record<string, AssetRefinePresetEntry>
export const ASSET_REFINE_PRESETS: Record<string, AssetRefinePresetEntry>

export function getAssetRefinePresets(assetKind?: AssetRefineKind): AssetRefinePresetEntry[]
export function validateAssetRefineInput(body: unknown): ValidatedAssetRefineInput
export function formatAnnotationLocation(ann: AssetRefineAnnotation): string
export function buildAssetRefinePrompt(
  rawInput: unknown,
  opts?: { maskRegionHint?: string },
): AssetRefinePromptResult
export function sanitizeAssetPrefix(assetId?: string, assetKind?: AssetRefineKind): string
export function loadAssetRefineSourceImage(
  sourceImageUrl: string,
  deps?: AssetRefineDeps,
  signal?: AbortSignal,
): Promise<AssetRefineSourceImage>
export function registerAssetRefineRoutes(
  app: any,
  deps?: AssetRefineDeps,
): AssetRefineHttpHandler
