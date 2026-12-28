export type StudioSessionStoreLike = {
  remember: (args: { req?: unknown; body?: unknown; sessionId?: string; sessionToken?: string }) => void
  resolve: (args: { req?: unknown; body?: unknown; sessionId?: string }) => string
  forgetToken?: (token: string) => void
}

export function registerStudioSessionStore(store: StudioSessionStoreLike | null): void
export function getStudioSessionStore(): StudioSessionStoreLike | null
export function rememberStudioSessionToken(args: {
  req?: unknown
  body?: unknown
  sessionId?: string
  sessionToken?: string
}): boolean
export function resolveStudioSessionToken(args: {
  req?: unknown
  body?: unknown
  sessionId?: string
}): string
