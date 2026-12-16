export function ensureActiveHomeSession(botId: string): any
export function startNewBotHomeChat(botId: string): {
  ok: boolean
  sessionId: string
  archivedSessionId: string
  session: any
}
export function sendBotHomeMessage(
  botId: string,
  options?: {
    content?: string
    attachments?: any[]
    sessionId?: string
    senderName?: string
    modelOverride?: string
    dshBaseUrl?: string
    internalToken?: string
    fetchImpl?: any
    runTurn?: any
    signal?: AbortSignal | null
  },
): Promise<{
  ok: boolean
  sessionId: string
  userMessage: any
  assistantMessage: any
}>
export function listBotSessions(botId: string): any[]
export function listBotSessionMessages(
  botId: string,
  sessionId: string,
  options?: { limit?: number },
): {
  sessionId: string
  kind: string
  groupId?: string
  jobId?: string
  messages: any[]
}
