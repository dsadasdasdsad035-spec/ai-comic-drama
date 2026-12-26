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
  featherRadius: number | null
}

export interface FaceRefinePromptResult {
  appliedPrompt: string
  summaryTraits: string
  normalized: ValidatedFaceRefineInput
}

export const FACE_REFINE_PRESETS: Record<string, FaceRefineCatalogEntry>
export const FACE_REFINE_BLEMISHES: Record<string, FaceRefineCatalogEntry>
export const FACE_REFINE_LIGHTING: Record<string, FaceRefineCatalogEntry>

export function validateFaceRefineInput(body: unknown): ValidatedFaceRefineInput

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
