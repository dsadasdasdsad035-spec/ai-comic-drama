/** server/apimart.mjs 的类型声明（APIMart/APIB 协议客户端） */

export type ApimartErrorKind =
  | 'auth'
  | 'billing'
  | 'rate-limit'
  | 'not-found'
  | 'bad-request'
  | 'timeout'
  | 'cancelled'
  | 'unsupported'
  | 'download'
  | 'network'
  | 'api'

export declare class ApimartError extends Error {
  kind: ApimartErrorKind
  status: number
  code: string
  taskId: string
  constructor(
    message: string,
    opts?: { kind?: ApimartErrorKind; status?: number; code?: string; taskId?: string },
  )
}

export interface ApimartCatalogEntry {
  id: string
  category: 'chat' | 'image' | 'video' | 'audio' | 'unknown'
  tags: string[]
  suggestedCaps: string[]
  runtime: 'ready' | 'catalog-only'
  reason?: string
  features?: Record<string, unknown>
}

export declare const DEFAULT_APIMART_BASE_URL: string
export declare const APIMART_DEFAULT_VOICE: string
export declare const APIMART_VOICES: { id: string; label: string }[]
export declare const APIMART_TTS_MODELS: string[]

export declare function defaultApimartBaseUrl(): string
export declare function resolveBaseUrl(baseUrl?: string): string
export declare function errorFromResponse(text: string, status: number): ApimartError
export declare function isSupportedVideoModel(model: string): boolean
export declare function videoFamilyFor(model: string): string
export declare function mapCatalogEntry(raw: any): ApimartCatalogEntry | null
/** 环境变量或 macOS 系统 HTTP/HTTPS 代理（供 APIMart 出网） */
export declare function resolveApimartHttpsProxy(): string

export declare function probeApimartReachable(opts?: {
  baseUrl?: string
  apiKey?: string
  timeoutMs?: number
  fetchImpl?: typeof fetch
}): Promise<boolean>

export declare function fetchCatalog(opts: {
  baseUrl: string
  apiKey: string
  signal?: AbortSignal
  timeoutMs?: number
  fetchImpl?: typeof fetch
}): Promise<ApimartCatalogEntry[]>

export declare function uploadImage(opts: {
  baseUrl: string
  apiKey: string
  filePath?: string
  buffer?: Buffer | Uint8Array
  mime?: string
  filename?: string
  signal?: AbortSignal
  timeoutMs?: number
  fetchImpl?: typeof fetch
}): Promise<{ url: string; filename: string; contentType: string }>

/** 参考视频上传（POST /uploads/videos，multipart）；返回保留 3 天的公网 URL */
export declare function uploadVideo(opts: {
  baseUrl: string
  apiKey: string
  filePath?: string
  buffer?: Buffer | Uint8Array
  mime?: string
  filename?: string
  signal?: AbortSignal
  timeoutMs?: number
  fetchImpl?: typeof fetch
}): Promise<{ url: string; filename: string; contentType: string }>

export declare function buildImagePayload(opts: {
  model: string
  prompt: string
  ratio?: string
  size?: string
  resolution?: string
  quality?: string
  refUrls?: string[]
  n?: number
}): Record<string, unknown>

export declare function submitImage(opts: {
  baseUrl: string
  apiKey: string
  payload: Record<string, unknown>
  signal?: AbortSignal
  timeoutMs?: number
  fetchImpl?: typeof fetch
}): Promise<{ taskId?: string; url?: string }>

export declare function buildVideoPayload(opts: {
  family: string
  model: string
  prompt: string
  ratio?: string
  seconds: number
  resolution?: string
  firstFrame?: string
  lastFrame?: string
  referenceImages?: string[]
  referenceVideos?: string[]
  audioUrl?: string
  generateAudio?: boolean
}): Record<string, unknown>

export declare function submitVideo(opts: {
  baseUrl: string
  apiKey: string
  payload: Record<string, unknown>
  signal?: AbortSignal
  timeoutMs?: number
  fetchImpl?: typeof fetch
}): Promise<{ taskId: string }>

export declare function musicEngineFor(model: string): 'flowmusic' | 'suno' | 'unknown'

export declare function buildFlowMusicPayload(opts?: {
  soundPrompt?: string
  lyrics?: string
  title?: string
  length?: number
  bpm?: string | number
  version?: string
  seed?: number | string
}): Record<string, unknown>

export declare function buildSunoMusicPayload(opts?: {
  prompt?: string
  style?: string
  lyrics?: string
  title?: string
  instrumental?: boolean
  version?: string
  duration?: number
  negativeTags?: string
  vocalGender?: string
  audioFormat?: string
  variety?: string
  styleWeight?: number
  weirdnessConstraint?: number
  audioWeight?: number
  maxMode?: boolean
  custom?: boolean
}): Record<string, unknown>

export declare function buildSunoSoundsPayload(opts?: {
  prompt?: string
  category?: 'ambience' | 'sfx' | string
  loopHint?: boolean
  version?: string
  bpm?: number | string
  key?: string
  audioFormat?: string
}): Record<string, unknown>

export declare function buildSunoLyricsPayload(opts?: {
  prompt?: string
  lyricsModel?: string
}): Record<string, unknown>

export declare function submitMusic(opts: {
  baseUrl: string
  apiKey: string
  payload: Record<string, unknown>
  signal?: AbortSignal
  timeoutMs?: number
  fetchImpl?: typeof fetch
}): Promise<{ taskId: string }>

export declare function submitSunoSounds(opts: {
  baseUrl: string
  apiKey: string
  payload: Record<string, unknown>
  signal?: AbortSignal
  timeoutMs?: number
  fetchImpl?: typeof fetch
}): Promise<{ taskId: string }>

export declare function submitSunoLyrics(opts: {
  baseUrl: string
  apiKey: string
  payload: Record<string, unknown>
  signal?: AbortSignal
  timeoutMs?: number
  fetchImpl?: typeof fetch
}): Promise<{ taskId: string }>

export interface ApimartMusicTrack {
  index: number
  clipId: string
  audioUrl: string
  wavUrl: string
  coverUrl: string
  title: string
  duration: number
  lyrics: string
  tags: string
  lyricsTimingMarkers?: unknown[]
  bpm?: number
}

export declare function musicTracksFromTask(data: any): ApimartMusicTrack[]
export declare function musicUrlFromTask(data: any): string
export declare function lyricsFromTask(data: any): { title: string; lyrics: string; tags: string }

export declare function pollMusicTask(opts: {
  baseUrl: string
  apiKey: string
  taskId: string
  signal?: AbortSignal
  timeoutMs?: number
  intervalMs?: number
  fetchImpl?: typeof fetch
  onProgress?: (p: { status: string; progress: number }) => void
}): Promise<any>

export declare function getTask(opts: {
  baseUrl: string
  apiKey: string
  taskId: string
  signal?: AbortSignal
  timeoutMs?: number
  fetchImpl?: typeof fetch
}): Promise<any>

export declare function pollTask(opts: {
  baseUrl: string
  apiKey: string
  taskId: string
  signal?: AbortSignal
  timeoutMs?: number
  intervalMs?: number
  fetchImpl?: typeof fetch
  onProgress?: (p: { status: string; progress: number }) => void
}): Promise<any>

export declare function downloadResult(opts: {
  url: string
  signal?: AbortSignal
  timeoutMs?: number
  fetchImpl?: typeof fetch
}): Promise<{ bytes: Buffer; contentType: string }>

export declare function imageUrlsFromTask(data: any): string[]
export declare function videoUrlFromTask(data: any): string
export declare function apimartUsesResponsesForTools(model: string): boolean
export declare function toApimartResponseTools(chatTools: any[]): any[]
export declare function chatMessagesToApimartResponseInput(messages: any[]): any[]
export declare function apimartResponseToChatCompletion(response: any): any
export declare function buildApimartResponsesBody(opts: {
  model: string
  messages: any[]
  tools: any[]
  /** 不传就不带 max_output_tokens */
  maxTokens?: number
  toolChoice?: unknown
}): Record<string, unknown>
export declare function parseApimartResponsesRaw(raw: string): any
/** @deprecated */
export declare function apimartChatExtras(opts?: { toolMode?: boolean }): Record<string, unknown>
export declare function normalizeChatPayload(j: any): any
export declare function parseChatBody(raw: string, contentType?: string): any
export declare function normalizeSseChunk(raw: any): any
export declare function normalizeVoice(voice?: string): string

export declare function synthesizeSpeech(opts: {
  baseUrl: string
  apiKey: string
  text: string
  voice?: string
  model?: string
  format?: string
  speed?: number
  instructions?: string
  strictVoice?: boolean
  signal?: AbortSignal
  timeoutMs?: number
  fetchImpl?: typeof fetch
}): Promise<{ audio: Buffer; contentType: string; voice: string }>
