import type { GridAspect, GridLayout, GridSliceRecord } from './db.mjs'

export declare function normalizeGridLayout(raw?: unknown): GridLayout
export declare function normalizeGridAspect(raw?: unknown): GridAspect
export declare function gridDimensions(
  layout?: unknown,
  aspect?: unknown,
): { layout: GridLayout; aspect: GridAspect; cols: number; rows: number; count: number }

export declare function buildStoryboardGridPrompt(input?: {
  layout?: string
  aspect?: string
  globalStyle?: string
  cells?: Array<{ index?: number; shotSize?: string; prompt?: string; dialogue?: string }>
  refAssets?: Array<{ id?: string; kind?: string; label?: string; url?: string }>
}): string

export declare function detectAndSliceGridImage(input: {
  appRoot: string
  projectId: string
  fullImageUrl: string
  layout: string
  aspect: string
  jobTag?: string
}): Promise<{
  width: number
  height: number
  cols: number
  rows: number
  detectedSplits: {
    x: number[]
    y: number[]
    outerTrim: { left: number; top: number; right: number; bottom: number }
    gutterPx: number
  }
  trimBorderPx: number
  slices: GridSliceRecord[]
}>

export declare function resliceGridImage(input: {
  appRoot: string
  projectId: string
  fullImageUrl: string
  layout: string
  aspect: string
  xSplits: number[]
  ySplits: number[]
  outerTrim?: { left: number; top: number; right: number; bottom: number } | null
  trimBorderPx?: number
  jobTag?: string
}): Promise<{
  width: number
  height: number
  cols: number
  rows: number
  xSplits: number[]
  ySplits: number[]
  trimBorderPx: number
  slices: GridSliceRecord[]
}>

export declare function applyGridSlicesToProject(input: {
  appRoot: string
  projectId: string
  episode?: number
  mode?: 'fill_existing' | 'create_new' | string
  mappings: Array<{
    cellIndex?: number
    shotId?: string
    imageUrl: string
    prompt?: string
    shotSize?: string
    dialogue?: string
    updatePrompt?: boolean
  }>
}): {
  ok: true
  projectId: string
  episode: number
  mode: 'fill_existing' | 'create_new'
  appliedCount: number
  shotIds: string[]
  shots: Record<string, unknown>[]
}
