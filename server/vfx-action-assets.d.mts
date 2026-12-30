export declare const VFX_CATEGORIES: string[]
export declare const MARTIAL_STYLE_OPTIONS: string[]

export interface ChoreoPhases {
  setup: string
  action: string
  follow: string
}

export interface VfxActionAsset {
  id: string
  projectId: string
  kind: 'vfx' | 'action'
  name: string
  category: string
  mediaType: 'video' | 'image'
  mediaUrl: string
  posterUrl: string
  prompt: string
  sourceType: 'case_library' | 'upload' | 'depth_capture' | 'whitebox_previs'
  sourceCaseId: string
  colorHex: string
  intensity: 'subtle' | 'normal' | 'explosive'
  martialStyle: string
  tempo: string
  choreoPhases: ChoreoPhases
  tags: string[]
  durationSec: number
  meta: Record<string, unknown>
  createdAt: string
  updatedAt: string
}

export declare function listVfxActionAssets(
  root: string,
  projectId: string,
  opts?: { kind?: string; category?: string; q?: string },
): VfxActionAsset[]

export declare function getVfxActionAsset(
  root: string,
  projectId: string,
  assetId: string,
): VfxActionAsset | null

export declare function createVfxActionAsset(
  root: string,
  projectId: string,
  input?: Record<string, unknown>,
): VfxActionAsset

export declare function updateVfxActionAsset(
  root: string,
  projectId: string,
  assetId: string,
  patch?: Record<string, unknown>,
): VfxActionAsset | null

export declare function deleteVfxActionAsset(
  root: string,
  projectId: string,
  assetId: string,
): boolean

export declare function getProjectMartialStyles(root: string, projectId: string): string[]
export declare function setProjectMartialStyles(
  root: string,
  projectId: string,
  styles: string[],
): string[]

export declare function importCaseToVfxAction(
  root: string,
  projectId: string,
  input?: Record<string, unknown>,
): VfxActionAsset

export declare function importDepthCaptureToAction(
  root: string,
  projectId: string,
  input?: Record<string, unknown>,
): VfxActionAsset

export declare function importWhiteboxToAction(
  root: string,
  projectId: string,
  input?: Record<string, unknown>,
): VfxActionAsset

export declare function listImportableActionSources(
  root: string,
  projectId: string,
): {
  depthCaptures: Array<Record<string, unknown>>
  whiteboxPrevis: Array<Record<string, unknown>>
}

export declare function saveUploadedVfxActionMedia(
  root: string,
  projectId: string,
  input: { filename?: string; mimeType?: string; buffer: Buffer },
): { mediaType: 'image' | 'video'; mediaUrl: string; filename: string }

export declare function listPublicVfxActionPacks(opts?: {
  kind?: string
  category?: string
  q?: string
}): {
  summary: Record<string, unknown>
  categories: string[]
  items: Array<Record<string, unknown>>
}

export declare function importPackItemToVfxAction(
  root: string,
  projectId: string,
  input?: Record<string, unknown>,
): VfxActionAsset
