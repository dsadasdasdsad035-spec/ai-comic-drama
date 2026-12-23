/**
 * 账号与会话模块的类型声明。
 * 只覆盖服务端实际用到的导出；新增导出时请同步这里，否则 app.ts 会报隐式 any。
 */
import type { IncomingMessage, ServerResponse } from 'node:http'

export type UserRole = 'member' | 'admin'

export type BillingSession = {
  userId: number
  email: string
  role: UserRole
  dbRole?: UserRole
  isAdmin: boolean
  emailVerified: boolean
  rawToken?: string
}

export function registerUser(email: string, password: string): { userId: number; email: string; role: 'member' }
export function ensureVerifyStore(): unknown
export function createVerifyToken(userId: number): string
export function verifyEmail(token: string): unknown
export function grantSignupBonusOnce(userId: number): unknown
export function registerAndNotify(email: string, password: string, publicBaseUrl: string): Promise<unknown>
export function resendVerification(email: string, publicBaseUrl: string): Promise<unknown>
export function loginUser(
  email: string,
  password: string,
): {
  token: string
  expiresAt?: number
  user: { id: number; email: string; role: UserRole; isAdmin: boolean; is_admin: boolean; email_verified: boolean }
} | null
export function logoutToken(rawToken: string): void
export function sessionFromToken(rawToken: string | null | undefined): BillingSession | null
export function parseAdminEmails(envValue?: string): string[]
export function isAdminUser(user: string | { email?: string | null; role?: string | null } | null | undefined): boolean
export function resolveUserRole(user: string | { email?: string | null; role?: string | null } | null | undefined): UserRole
export function isBillingAdmin(emailOrUser: string | { email?: string | null; role?: string | null } | null | undefined): boolean
export function parseSessionCookie(cookieHeader: string | string[] | undefined): string | null
export function parseBearer(authHeader: string | string[] | undefined): string | null
export function extractSessionToken(req: IncomingMessage | { headers?: Record<string, string | string[] | undefined> }): string | null
export function getSessionFromRequest(req: IncomingMessage | { headers?: Record<string, string | string[] | undefined> }): BillingSession | null
export function requireAdmin(
  req: IncomingMessage | { headers?: Record<string, string | string[] | undefined> },
  res?: ServerResponse | null,
): BillingSession | null
