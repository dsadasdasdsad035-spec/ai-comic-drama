/** server/downloads.mjs 的类型声明 */

export interface PlatformDownloadInfo {
  available: boolean
  filename: string | null
  size: number
  url: string | null
  updatedAt: string | null
  arch: string | null
}

export interface DownloadsManifest {
  ok: true
  version: string
  macos: PlatformDownloadInfo
  windows: PlatformDownloadInfo
  web: {
    available: true
    url: string
  }
}

export function resolveDownloadsDir(appRoot?: string): string

export function readPackageVersion(appRoot?: string): string

export function parseSemverFromFilename(filename: string): [number, number, number] | null

export function detectArchFromFilename(filename: string): string | null

export function downloadMimeFor(filename: string): string

export function buildContentDisposition(filename: string): string

export function resolveWebOrigin(req: any): string

export function buildDownloadsManifest(req: any, appRoot?: string): Promise<DownloadsManifest>

export function parseSafeDownloadFilename(rawSegment: string): string | null

export function handleDownloadsHttp(req: any, res: any, url: string, appRoot?: string): Promise<boolean>
