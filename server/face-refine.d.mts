export class FaceRefineParamError extends Error {
  status: number
  kind: string
  code: string
  constructor(message: string, opts?: { status?: number; kind?: string; code?: string })
}

export interface FaceRefineCatalogEntry {
  id: string
  label: string
  aliases?: string[]
  prompt: string
  summary: string
  custom?: boolean
}

export interface ValidatedFaceRefineMakeup {
  style: FaceRefineCatalogEntry | null
  lipColor: FaceRefineCatalogEntry | null
  lipFinish: FaceRefineCatalogEntry | null
  eyeMakeup: FaceRefineCatalogEntry | null
  blush: FaceRefineCatalogEntry | null
  eyebrow: FaceRefineCatalogEntry | null
  intensity: number | { customText: string } | null
  referenceImage: string
}

export interface ValidatedFaceRefineInput {
  projectId: string
  characterId: string
  sourceImageUrl: string
  modelKey: string
  mode: 'global' | 'inpaint'
  preset: FaceRefineCatalogEntry | null
  skinTexture: number | { customText: string } | null
  blemishes: FaceRefineCatalogEntry[]
  boneAsymmetry: number | { customText: string } | null
  lighting: FaceRefineCatalogEntry | null
  identityLock: number | { customText: string }
  customPrompt: string
  maskDataUrl: string
  ratio: string
  resolution: string
  quality: string
  featherRadius: number | null
  makeup: ValidatedFaceRefineMakeup | null
  makeupRefImageUrl: string
}

export interface FaceRefinePromptResult {
  appliedPrompt: string
  summaryTraits: string
  normalized: ValidatedFaceRefineInput
}

export const FACE_REFINE_PRESETS: Record<string, FaceRefineCatalogEntry>
export const FACE_REFINE_BLEMISHES: Record<string, FaceRefineCatalogEntry>
export const FACE_REFINE_LIGHTING: Record<string, FaceRefineCatalogEntry>
export const FACE_REFINE_MAKEUP_STYLES: Record<string, FaceRefineCatalogEntry>
export const FACE_REFINE_LIP_COLORS: Record<string, FaceRefineCatalogEntry>
export const FACE_REFINE_LIP_FINISHES: Record<string, FaceRefineCatalogEntry>
export const FACE_REFINE_EYE_MAKEUP: Record<string, FaceRefineCatalogEntry>
export const FACE_REFINE_BLUSH: Record<string, FaceRefineCatalogEntry>
export const FACE_REFINE_EYEBROW: Record<string, FaceRefineCatalogEntry>

export function validateFaceRefineInput(body: unknown): ValidatedFaceRefineInput

export function collectFaceRefineReferenceImages(
  validated: Pick<ValidatedFaceRefineInput, 'sourceImageUrl' | 'makeupRefImageUrl' | 'makeup'> | null | undefined,
): string[]

export function formatMaskRegionHint(
  bbox: { minX: number; minY: number; maxX: number; maxY: number } | null | undefined,
  width: number,
  height: number,
): string

export function buildFaceRefinePrompt(
  rawInput: unknown,
  opts?: { maskRegionHint?: string },
): FaceRefinePromptResult

export function sanitizeCharacterPrefix(characterId?: string): string
