import type { CreativeExpert } from './expertTypes'

async function readJson(res: Response): Promise<Record<string, unknown>> {
  const j = await res.json().catch(() => ({}))
  if (!res.ok || j.ok === false) throw new Error(String(j.message || `HTTP ${res.status}`))
  return j as Record<string, unknown>
}

export async function fetchExperts(): Promise<CreativeExpert[]> {
  const j = await readJson(await fetch('/api/experts'))
  return Array.isArray(j.experts) ? (j.experts as CreativeExpert[]) : []
}

export async function fetchExpert(id: string): Promise<CreativeExpert> {
  const j = await readJson(await fetch(`/api/experts/${encodeURIComponent(id)}`))
  if (!j.expert) throw new Error('专家不存在')
  return j.expert as CreativeExpert
}

export function expertExportZipUrl(id: string): string {
  return `/api/experts/${encodeURIComponent(id)}/export-zip`
}

export async function importExpertsZip(file: File): Promise<CreativeExpert[]> {
  const res = await fetch('/api/experts/import-zip', {
    method: 'POST',
    headers: { 'Content-Type': 'application/zip' },
    body: await file.arrayBuffer(),
  })
  const j = await readJson(res)
  return Array.isArray(j.experts) ? (j.experts as CreativeExpert[]) : []
}

/**
 * 保存自定义专家。
 *
 * 服务端收到后会把专家集合重编译成宿主 preset，并在宿主运行时重启一次；
 * 因此这里不再派发任何前端事件——「生效」的判定权只留在服务端。
 */
export async function saveCustomExperts(experts: CreativeExpert[]): Promise<CreativeExpert[]> {
  const j = await readJson(
    await fetch('/api/experts', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        experts: experts
          .filter((e) => e.source === 'custom')
          .map(
            ({
              id,
              name,
              description,
              iconUrl,
              imageDescription,
              soul,
              skillIds,
              toolIds,
              modelId,
              defaultKbId,
              mcpServerIds,
              templateId,
              canDelegateTo,
            }) => ({
              id,
              name,
              description,
              ...(iconUrl ? { iconUrl } : {}),
              ...(imageDescription ? { imageDescription } : {}),
              soul,
              skillIds,
              toolIds,
              ...(modelId ? { modelId } : {}),
              ...(defaultKbId ? { defaultKbId } : {}),
              ...(mcpServerIds?.length ? { mcpServerIds } : {}),
              ...(templateId ? { templateId } : {}),
              ...(canDelegateTo?.length ? { canDelegateTo } : {}),
            }),
          ),
      }),
    }),
  )
  return Array.isArray(j.experts) ? (j.experts as CreativeExpert[]) : []
}

export async function fetchBotTemplates(): Promise<CreativeExpert[]> {
  const j = await readJson(await fetch('/api/bots/templates'))
  return Array.isArray(j.templates) ? (j.templates as CreativeExpert[]) : []
}

export async function deriveBotFromTemplateApi(
  templateId: string,
  opts?: { id?: string; name?: string },
): Promise<CreativeExpert> {
  const j = await readJson(
    await fetch('/api/bots/derive', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ templateId, ...opts }),
    }),
  )
  if (!j.bot) throw new Error('模板派生失败')
  return j.bot as CreativeExpert
}

export async function fetchSessionBot(sessionId: string): Promise<{ botId: string; bot: CreativeExpert | null }> {
  const j = await readJson(await fetch(`/api/bots/session?sessionId=${encodeURIComponent(sessionId)}`))
  return {
    botId: String(j.botId || ''),
    bot: (j.bot as CreativeExpert | null) || null,
  }
}

export async function setSessionBot(sessionId: string, botId: string): Promise<{
  botId: string
  bot: CreativeExpert | null
  syncedKbId: string
  modelId: string
}> {
  const j = await readJson(
    await fetch('/api/bots/session', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId, botId }),
    }),
  )
  return {
    botId: String(j.botId || ''),
    bot: (j.bot as CreativeExpert | null) || null,
    syncedKbId: String(j.syncedKbId || ''),
    modelId: String(j.modelId || ''),
  }
}
