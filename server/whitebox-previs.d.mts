export declare const PREVIS_SCENE_PRESETS: string[]
export declare const PREVIS_ACTIONS: string[]
export declare const PREVIS_CAMERA_MOVES: string[]

export declare function resolveWhiteboxBlenderBin(appRoot?: string): string | null
export declare function normalizePrevisJson(input: unknown, defaults?: Record<string, unknown>): Record<string, unknown>
export declare function buildFallbackPrevisJson(shot?: Record<string, unknown>, opts?: { aspect?: string }): Record<string, unknown>

export type CompleteTextFn = (opts: {
  system?: string
  prompt: string
  json?: boolean
  maxTokens?: number
  temperature?: number
  modelKey?: string
}) => Promise<string>

export declare function handleGenerateShotWhiteboxPrevis(opts: {
  appRoot: string
  projectName: string
  shotId: string
  body?: Record<string, unknown>
  completeText?: CompleteTextFn
}): Promise<Record<string, unknown>>

export declare function handleRerenderShotWhiteboxPrevis(opts: {
  appRoot: string
  projectName: string
  shotId: string
  body?: Record<string, unknown>
}): Promise<Record<string, unknown>>

export declare function handleBuildEpisodeWhiteboxAnimatic(opts: {
  appRoot: string
  projectName: string
  epId: string
  body?: Record<string, unknown>
  completeText?: CompleteTextFn
}): Promise<Record<string, unknown>>
