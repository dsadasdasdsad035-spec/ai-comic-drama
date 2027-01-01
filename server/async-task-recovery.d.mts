import type { IncomingMessage, ServerResponse } from 'node:http'

export function handleAsyncTaskRoutes(
  req: IncomingMessage,
  res: ServerResponse,
  url: string,
  deps: {
    root: string
    readJson: (req: IncomingMessage) => Promise<any>
    resolveApimartConfig: (job: any) => { baseUrl: string; apiKey: string; fetchImpl?: typeof fetch } | null
    fetchImpl?: typeof fetch | null
    getTaskImpl?: ((opts: any) => Promise<any>) | null
    downloadImpl?: ((opts: any) => Promise<any>) | null
  },
): Promise<boolean>

export function startAsyncTaskReconciler(opts?: {
  root?: string
  resolveApimartConfig?: (job: any) => { baseUrl: string; apiKey: string; fetchImpl?: typeof fetch } | null
  delayMs?: number
  expireMs?: number
}): ReturnType<typeof setTimeout>

export function reconcilePendingAsyncTasks(opts?: any): Promise<{
  scanned: number
  recovered: number
  released: number
  stillRunning: number
  errors: number
  releasedOrphanWallets: number
}>
