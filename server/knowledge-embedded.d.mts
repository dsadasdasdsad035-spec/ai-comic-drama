/** server/knowledge-embedded.mjs 的类型声明（内置知识库引擎） */
import type { KnowledgeClient } from './knowledge.mjs'

export declare const EMBEDDED_KB_BASE_URL: string

export declare function countWords(text: string): number
export declare function extractText(
  bytes: Buffer | Uint8Array,
  filename?: string,
  mime?: string,
): string
export declare function chunkText(text: string, chunkSize?: number, overlap?: number): string[]

export interface EmbeddedKnowledgeClient extends KnowledgeClient {
  config(): { baseUrl: string; apiKey: string; enabled: boolean; mode: 'embedded' }
  test(): Promise<{
    ok: boolean
    mode: 'embedded'
    baseUrl: string
    authenticated: boolean
    workspaceCount: number
  }>
  close(): void
}

export declare function createEmbeddedKnowledgeClient(deps?: {
  dataDir?: string
  getDataDir?: () => string
  log?: (line: string) => void
}): EmbeddedKnowledgeClient
