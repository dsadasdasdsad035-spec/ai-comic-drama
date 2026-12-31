export const VALID_PANEL_REFINE_MODES: readonly string[]
export const VALID_LAYOUT_3D_SOURCES: readonly string[]
export const SHOT_REFRAME_PRESETS: Record<string, { id: string; label: string; prompt: string }>
export function normalizePanelRefineMode(raw: unknown): string
export function validateGridPanelRefineInput(body?: Record<string, any>): { ok: true; data: any } | { ok: false; message: string }
export function buildGridPanelRefinePrompt(input: Record<string, any>): { prompt: string; refImageUrls: string[] }
export function compositePanelIntoGridImage(args: {
  appRoot: string
  projectId: string
  fullImageUrl: string
  refinedPanelUrl: string
  cellIndex: number
  layout?: string
  aspect?: string
  xSplits?: number[] | null
  ySplits?: number[] | null
  trimBorderPx?: number
  crop?: { x: number; y: number; width: number; height: number } | null
}): Promise<{
  fullImageUrl: string
  panelUrl: string
  cellIndex: number
  crop: { x: number; y: number; width: number; height: number }
  width: number
  height: number
}>
export function syncRefinedPanelToShot(args: {
  appRoot: string
  projectId: string
  shotId: string
  panelUrl: string
  prompt?: string
}): string | null
