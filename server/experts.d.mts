import type { ServerResponse } from 'node:http'

export type ExpertRow = {
  id: string
  name: string
  description: string
  iconUrl?: string
  imageDescription?: string
  soul: string
  skillIds: string[]
  toolIds: string[]
  modelId?: string
  defaultKbId?: string
  mcpServerIds?: string[]
  templateId?: string
  canDelegateTo?: string[]
  memoryEnabled?: boolean
  knowledgeBaseIds?: string[]
  workspaceMode?: 'inherit' | 'sandbox_dir' | 'git_worktree'
  source: 'builtin' | 'custom'
}

export declare const DEPRECATED_BUILTIN_SKILL_IDS: Set<string>
export function safeExpertId(id: unknown): string
export function pruneStaleSkillIds(
  skillIds: unknown,
  availableIds: Iterable<string>,
  options?: { onlyDeprecated?: boolean },
): { skillIds: string[]; removed: string[]; changed: boolean }
export function reconcileStoredExpertSkillRefs(options?: {
  appRoot?: string
  removeAllMissing?: boolean
  log?: (line: string) => void
}): {
  changed: boolean
  cleanedBuiltins: string[]
  updatedExperts: Array<{ id: string; removed: string[]; skillIds: string[] }>
  availableCount: number
}
export function listBuiltinExperts(appRoot?: string): ExpertRow[]
export function getBuiltinExpert(id: string, appRoot?: string): ExpertRow
export function listAllExperts(): ExpertRow[]
export function getExpert(id: string): ExpertRow
export function createCustomExpert(input?: Record<string, unknown>): ExpertRow
export function updateCustomExpert(id: string, patch?: Record<string, unknown>): ExpertRow
export function deleteCustomExpert(id: string): { id: string; deleted: boolean }
export function deriveBotFromTemplate(templateId: string, opts?: { id?: string; name?: string }): ExpertRow
export function mergeCustomExperts(incoming: unknown[], options?: { replace?: boolean }): ExpertRow[]
export function saveCustomExperts(experts: unknown[]): ExpertRow[]
export function serveBuiltinExpertIcon(id: string, res: ServerResponse): void