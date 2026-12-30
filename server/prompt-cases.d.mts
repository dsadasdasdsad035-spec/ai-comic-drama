import type http from 'node:http'

export declare const MAX_CASE_UPLOAD_BYTES: number
export declare const DEFAULT_PROMPT_CASE_CATEGORIES: Array<{
  id: string
  slug: string
  name: string
  sort_order: number
}>
export declare function getCaseMediaDir(root?: string): string
export declare function getCaseMediaBaseUrl(): string
export declare function resolveMediaUrl(rawUrl: string): string
export declare function ensurePromptCasesSchema(db: unknown): void
export declare function handleCaseMediaHttp(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  url: string,
  root: string,
): Promise<boolean>
export declare function handlePromptCasesHttp(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  url: string,
  readJson: (req: http.IncomingMessage) => Promise<any>,
  root: string,
): Promise<boolean>
