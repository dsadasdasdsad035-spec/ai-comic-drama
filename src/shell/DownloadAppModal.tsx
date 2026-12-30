import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  AlertCircle,
  CheckCircle2,
  Copy,
  Download,
  ExternalLink,
  Globe,
  Laptop,
  Monitor,
  RefreshCw,
  X,
} from 'lucide-react'
import { isDesktopClient } from './nav'
import './downloadModal.css'

export interface DownloadPlatformInfo {
  available: boolean
  filename?: string
  version?: string
  size?: number
  url?: string
  arch?: string
}

export interface DownloadsManifest {
  macos: DownloadPlatformInfo
  windows: DownloadPlatformInfo
  web: {
    url: string
  }
}

export interface DownloadClientButtonProps {
  onClick: () => void
  /** topbar：工作区/全局页顶栏；hub：项目大厅胶囊按钮 */
  variant?: 'topbar' | 'hub'
}

/**
 * 顶栏右上角「下载客户端」入口按钮。
 * 窄屏自动隐藏文字仅保留图标，融入 ChatGPT Dark / Light 双主题。
 */
export function DownloadClientButton({
  onClick,
  variant = 'topbar',
}: DownloadClientButtonProps) {
  return (
    <button
      type="button"
      className={`dl-trigger dl-trigger--${variant}`}
      data-download-client-trigger
      onClick={onClick}
      title="下载客户端（macOS / Windows / Web）"
      aria-label="下载客户端"
    >
      <Download size={14} strokeWidth={1.9} className="dl-trigger-icon" aria-hidden="true" />
      <span className="dl-trigger-label">下载客户端</span>
    </button>
  )
}

export interface DownloadAppModalProps {
  open: boolean
  onClose: () => void
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}

function asNonEmptyString(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  return trimmed.length > 0 ? trimmed : undefined
}

function asPositiveNumber(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) return value
  if (typeof value === 'string' && value.trim()) {
    const parsed = Number(value.trim())
    if (Number.isFinite(parsed) && parsed > 0) return parsed
  }
  return undefined
}

function isSafeDownloadUrl(url: string | undefined): url is string {
  if (!url) return false
  return url.startsWith('/') || url.startsWith('https://') || url.startsWith('http://')
}

function extractFilenameFromUrl(url: string | undefined): string | undefined {
  if (!url) return undefined
  try {
    const clean = url.split(/[?#]/)[0]
    const last = clean.split('/').pop()
    if (!last) return undefined
    return decodeURIComponent(last)
  } catch {
    return undefined
  }
}

function normalizePlatform(raw: unknown, fallbackVersion?: string): DownloadPlatformInfo {
  const obj = asRecord(raw)
  if (!obj) return { available: false }

  const rawFilename = asNonEmptyString(obj.filename) ?? asNonEmptyString(obj.fileName)
  const rawUrl =
    asNonEmptyString(obj.url) ??
    asNonEmptyString(obj.downloadUrl) ??
    asNonEmptyString(obj.href) ??
    (rawFilename ? `/downloads/${encodeURIComponent(rawFilename)}` : undefined)

  const url = isSafeDownloadUrl(rawUrl) ? rawUrl : undefined
  const explicitAvailable = typeof obj.available === 'boolean' ? obj.available : undefined
  // 只有同时满足可用且具备有效下载地址时才放行下载，避免触发 404
  const available = explicitAvailable !== undefined ? explicitAvailable && Boolean(url) : Boolean(url)

  const filename = rawFilename ?? extractFilenameFromUrl(url)
  const version = asNonEmptyString(obj.version) ?? fallbackVersion
  const size = asPositiveNumber(obj.size) ?? asPositiveNumber(obj.sizeBytes)
  const arch = asNonEmptyString(obj.arch)

  return {
    available,
    filename,
    version,
    size,
    url,
    arch,
  }
}

function getFallbackWebUrl(): string {
  if (typeof window === 'undefined') return ''
  return window.location.origin
}

function normalizeManifest(raw: unknown): DownloadsManifest {
  const root = asRecord(raw) ?? {}
  // 兼容 { ok: true, data: { macos, windows, web } } 与顶层平铺两种响应形态
  const source =
    !root.macos && !root.mac && !root.windows && !root.win && !root.web && asRecord(root.data)
      ? (root.data as Record<string, unknown>)
      : root

  const sharedVersion = asNonEmptyString(source.version)
  const macos = normalizePlatform(source.macos ?? source.mac ?? source.darwin, sharedVersion)
  const windows = normalizePlatform(source.windows ?? source.win ?? source.win32, sharedVersion)

  const webObj = asRecord(source.web)
  const webUrl = asNonEmptyString(webObj?.url) ?? getFallbackWebUrl()

  return {
    macos,
    windows,
    web: { url: webUrl },
  }
}

function formatFileSize(bytes?: number): string {
  if (!bytes || !Number.isFinite(bytes) || bytes <= 0) return '—'
  const units = ['B', 'KB', 'MB', 'GB']
  let value = bytes
  let idx = 0
  while (value >= 1024 && idx < units.length - 1) {
    value /= 1024
    idx += 1
  }
  const digits = idx === 0 ? 0 : idx >= 3 ? 2 : 1
  return `${value.toFixed(digits)} ${units[idx]}`
}

function formatVersion(version?: string): string {
  if (!version) return '—'
  return /^v/i.test(version) ? version : `v${version}`
}

function formatArch(arch: string | undefined, platform: 'macos' | 'windows'): string {
  if (!arch) return '—'
  const lower = arch.toLowerCase()
  if (platform === 'macos') {
    if (lower === 'arm64' || lower === 'aarch64') return 'Apple Silicon (arm64)'
    if (lower === 'x64' || lower === 'amd64' || lower === 'x86_64') return 'Intel (x64)'
    if (lower === 'universal') return 'Universal (arm64 + x64)'
  } else {
    if (lower === 'x64' || lower === 'amd64' || lower === 'x86_64') return '64 位 (x64)'
    if (lower === 'arm64' || lower === 'aarch64') return 'ARM64'
  }
  return arch
}

function detectMacPlatform(): boolean {
  if (typeof navigator === 'undefined') return false
  return /Mac|Macintosh/i.test(navigator.userAgent || '')
}

async function copyTextWithFallback(text: string): Promise<boolean> {
  if (!text) return false
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text)
      return true
    } catch {
      // 降级到 execCommand（非 HTTPS 局域网地址或浏览器权限受限时常见）
    }
  }
  if (typeof document === 'undefined') return false
  const textarea = document.createElement('textarea')
  textarea.value = text
  textarea.setAttribute('readonly', '')
  textarea.style.position = 'fixed'
  textarea.style.top = '-9999px'
  textarea.style.left = '-9999px'
  textarea.style.opacity = '0'
  document.body.appendChild(textarea)
  textarea.focus()
  textarea.select()
  let copied = false
  try {
    copied = document.execCommand('copy')
  } catch {
    copied = false
  } finally {
    document.body.removeChild(textarea)
  }
  return copied
}

export default function DownloadAppModal({ open, onClose }: DownloadAppModalProps) {
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [manifest, setManifest] = useState<DownloadsManifest | null>(null)
  const [copied, setCopied] = useState(false)

  const dialogRef = useRef<HTMLDivElement | null>(null)
  const abortRef = useRef<AbortController | null>(null)
  const copyTimerRef = useRef<number | null>(null)

  const inElectron = useMemo(() => isDesktopClient(), [])
  const onMacBrowser = useMemo(() => !inElectron && detectMacPlatform(), [inElectron])

  const fetchManifest = useCallback(async () => {
    abortRef.current?.abort()
    const controller = new AbortController()
    abortRef.current = controller

    setLoading(true)
    setError(null)
    try {
      const res = await fetch('/api/downloads/manifest', {
        method: 'GET',
        cache: 'no-store',
        signal: controller.signal,
      })
      if (!res.ok) {
        throw new Error(`获取客户端下载清单失败（HTTP ${res.status}）`)
      }
      const data: unknown = await res.json()
      if (controller.signal.aborted) return
      setManifest(normalizeManifest(data))
    } catch (err) {
      if (controller.signal.aborted) return
      setError(err instanceof Error ? err.message : '网络异常，无法加载下载信息')
    } finally {
      if (!controller.signal.aborted) {
        setLoading(false)
      }
    }
  }, [])

  useEffect(() => {
    if (!open) {
      abortRef.current?.abort()
      setCopied(false)
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current)
        copyTimerRef.current = null
      }
      return
    }
    void fetchManifest()
    dialogRef.current?.focus()
    return () => {
      abortRef.current?.abort()
    }
  }, [open, fetchManifest])

  useEffect(() => {
    if (!open) return
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        onClose()
      }
    }
    document.addEventListener('keydown', handleKeyDown)
    return () => document.removeEventListener('keydown', handleKeyDown)
  }, [open, onClose])

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current)
      }
    }
  }, [])

  if (!open) return null

  const macos = manifest?.macos ?? { available: false }
  const windows = manifest?.windows ?? { available: false }
  const webUrl = manifest?.web?.url || getFallbackWebUrl()

  const handleCopyWebUrl = async () => {
    const ok = await copyTextWithFallback(webUrl)
    if (!ok) return
    setCopied(true)
    if (copyTimerRef.current !== null) {
      window.clearTimeout(copyTimerRef.current)
    }
    copyTimerRef.current = window.setTimeout(() => {
      setCopied(false)
      copyTimerRef.current = null
    }, 1500)
  }

  return (
    <div
      className="dl-modal-backdrop"
      role="presentation"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <div
        ref={dialogRef}
        className="dl-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="dl-modal-title"
        aria-describedby="dl-modal-subtitle"
        tabIndex={-1}
        data-download-app-modal
      >
        <div className="dl-modal-head">
          <div className="dl-modal-title-group">
            <div className="dl-modal-brand-icon" aria-hidden="true">
              <Download size={17} strokeWidth={2} />
            </div>
            <div>
              <h2 id="dl-modal-title" className="dl-modal-title">
                下载豆镜客户端
              </h2>
              <p id="dl-modal-subtitle" className="dl-modal-subtitle">
                选择适合你设备的豆镜（BeanLens）桌面客户端或直接使用 Web 网页版，跨端同步分镜与创作资产。
              </p>
            </div>
          </div>

          <div className="dl-modal-head-actions">
            <button
              type="button"
              className="dl-icon-btn"
              onClick={() => void fetchManifest()}
              disabled={loading}
              title="刷新版本信息"
              aria-label="刷新版本信息"
            >
              <RefreshCw size={14} className={loading ? 'dl-spin' : ''} aria-hidden="true" />
            </button>
            <button
              type="button"
              className="dl-icon-btn"
              onClick={onClose}
              title="关闭 (Esc)"
              aria-label="关闭"
            >
              <X size={15} aria-hidden="true" />
            </button>
          </div>
        </div>

        <div className="dl-modal-body">
          {error && (
            <div className="dl-error-banner" role="alert">
              <div className="dl-error-main">
                <AlertCircle size={15} aria-hidden="true" />
                <span className="dl-error-text">{error}</span>
              </div>
              <button
                type="button"
                className="dl-btn dl-btn--compact"
                onClick={() => void fetchManifest()}
                disabled={loading}
              >
                <RefreshCw size={12} className={loading ? 'dl-spin' : ''} aria-hidden="true" />
                <span>重试</span>
              </button>
            </div>
          )}

          {loading && !manifest ? (
            <div className="dl-cards-grid" aria-busy="true" aria-label="正在获取下载清单">
              {[0, 1, 2].map((idx) => (
                <div className="dl-card" key={idx}>
                  <div className="dl-card-head">
                    <div className="dl-card-icon" aria-hidden="true" />
                    <span className="dl-skel-line is-short" />
                  </div>
                  <span className="dl-skel-line is-title" />
                  <div className="dl-skel-box" />
                  <div className="dl-skel-btn" />
                </div>
              ))}
            </div>
          ) : (
            <div className="dl-cards-grid">
              {/* macOS 桌面版 */}
              <section
                className={`dl-card ${macos.available && onMacBrowser ? 'is-featured' : ''}`}
                aria-label="macOS 桌面版"
                data-platform-card="macos"
              >
                <div className="dl-card-head">
                  <div className="dl-card-icon" aria-hidden="true">
                    <Laptop size={18} strokeWidth={1.85} />
                  </div>
                  <div className="dl-card-badges">
                    {macos.available && onMacBrowser && (
                      <span className="dl-badge dl-badge--accent">推荐</span>
                    )}
                    <span
                      className={`dl-badge ${macos.available ? 'dl-badge--ok' : 'dl-badge--muted'}`}
                    >
                      {macos.available ? '可下载' : '准备中'}
                    </span>
                  </div>
                </div>

                <div className="dl-card-heading">
                  <h3 className="dl-card-title">macOS 桌面版</h3>
                  <p className="dl-card-desc">原生桌面窗口与本地媒体目录，适合长时分镜创作。</p>
                </div>

                {macos.available ? (
                  <dl className="dl-meta-list">
                    <div className="dl-meta-row">
                      <dt className="dl-meta-key">版本</dt>
                      <dd className="dl-meta-val dl-mono">{formatVersion(macos.version)}</dd>
                    </div>
                    <div className="dl-meta-row">
                      <dt className="dl-meta-key">大小</dt>
                      <dd className="dl-meta-val dl-mono">{formatFileSize(macos.size)}</dd>
                    </div>
                    {macos.arch && (
                      <div className="dl-meta-row">
                        <dt className="dl-meta-key">架构</dt>
                        <dd className="dl-meta-val dl-mono" title={macos.arch}>
                          {formatArch(macos.arch, 'macos')}
                        </dd>
                      </div>
                    )}
                    {macos.filename && (
                      <div className="dl-meta-row">
                        <dt className="dl-meta-key">安装包</dt>
                        <dd className="dl-meta-val dl-mono" title={macos.filename}>
                          {macos.filename}
                        </dd>
                      </div>
                    )}
                  </dl>
                ) : (
                  <div className="dl-placeholder-box">
                    macOS 安装包正在构建或暂未发布，请稍后刷新重试。
                  </div>
                )}

                <div className="dl-card-actions">
                  {macos.available && macos.url ? (
                    <a
                      className="dl-btn dl-btn-primary"
                      href={macos.url}
                      download={macos.filename || true}
                      data-download-macos
                    >
                      <Download size={14} aria-hidden="true" />
                      <span>下载 macOS 版</span>
                    </a>
                  ) : (
                    <button
                      type="button"
                      className="dl-btn dl-btn-disabled"
                      disabled
                      data-download-macos-disabled
                    >
                      <span>macOS 版准备中</span>
                    </button>
                  )}
                </div>
              </section>

              {/* Windows 桌面版 */}
              <section
                className="dl-card"
                aria-label="Windows 桌面版"
                data-platform-card="windows"
              >
                <div className="dl-card-head">
                  <div className="dl-card-icon" aria-hidden="true">
                    <Monitor size={18} strokeWidth={1.85} />
                  </div>
                  <div className="dl-card-badges">
                    <span
                      className={`dl-badge ${
                        windows.available ? 'dl-badge--ok' : 'dl-badge--warn'
                      }`}
                    >
                      {windows.available ? '可下载' : '敬请期待'}
                    </span>
                  </div>
                </div>

                <div className="dl-card-heading">
                  <h3 className="dl-card-title">Windows 桌面版</h3>
                  <p className="dl-card-desc">支持 Windows 10 / 11 桌面环境独立运行与本地缓存。</p>
                </div>

                {windows.available ? (
                  <dl className="dl-meta-list">
                    <div className="dl-meta-row">
                      <dt className="dl-meta-key">版本</dt>
                      <dd className="dl-meta-val dl-mono">{formatVersion(windows.version)}</dd>
                    </div>
                    <div className="dl-meta-row">
                      <dt className="dl-meta-key">大小</dt>
                      <dd className="dl-meta-val dl-mono">{formatFileSize(windows.size)}</dd>
                    </div>
                    {windows.arch && (
                      <div className="dl-meta-row">
                        <dt className="dl-meta-key">架构</dt>
                        <dd className="dl-meta-val dl-mono" title={windows.arch}>
                          {formatArch(windows.arch, 'windows')}
                        </dd>
                      </div>
                    )}
                    {windows.filename && (
                      <div className="dl-meta-row">
                        <dt className="dl-meta-key">安装包</dt>
                        <dd className="dl-meta-val dl-mono" title={windows.filename}>
                          {windows.filename}
                        </dd>
                      </div>
                    )}
                  </dl>
                ) : (
                  <div className="dl-placeholder-box">
                    Windows 客户端正在打包适配中，发布后将在此提供官方直链下载。
                  </div>
                )}

                <div className="dl-card-actions">
                  {windows.available && windows.url ? (
                    <a
                      className="dl-btn dl-btn-primary"
                      href={windows.url}
                      download={windows.filename || true}
                      data-download-windows
                    >
                      <Download size={14} aria-hidden="true" />
                      <span>下载 Windows 版</span>
                    </a>
                  ) : (
                    <button
                      type="button"
                      className="dl-btn dl-btn-disabled"
                      disabled
                      data-download-windows-disabled
                    >
                      <span>Windows 版打包中 / 敬请期待</span>
                    </button>
                  )}
                </div>
              </section>

              {/* Web 网页版 */}
              <section
                className={`dl-card ${!inElectron ? 'is-featured' : ''}`}
                aria-label="Web 网页版"
                data-platform-card="web"
              >
                <div className="dl-card-head">
                  <div className="dl-card-icon" aria-hidden="true">
                    <Globe size={18} strokeWidth={1.85} />
                  </div>
                  <div className="dl-card-badges">
                    {!inElectron ? (
                      <span className="dl-badge dl-badge--ok">
                        <CheckCircle2 size={11} aria-hidden="true" />
                        <span>当前正在使用</span>
                      </span>
                    ) : (
                      <span className="dl-badge dl-badge--accent">免安装</span>
                    )}
                  </div>
                </div>

                <div className="dl-card-heading">
                  <h3 className="dl-card-title">Web 网页版</h3>
                  <p className="dl-card-desc">
                    {inElectron
                      ? '无需安装，随时在任意现代浏览器打开继续协作。'
                      : '打开浏览器即可创作，复制链接分享给团队成员或切换设备。'}
                  </p>
                </div>

                <div className="dl-url-box" title={webUrl}>
                  {webUrl || '—'}
                </div>

                <div className="dl-card-actions">
                  {inElectron && webUrl ? (
                    <a
                      className="dl-btn dl-btn-primary"
                      href={webUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      data-open-web-client
                    >
                      <ExternalLink size={14} aria-hidden="true" />
                      <span>打开 Web 网页版</span>
                    </a>
                  ) : null}

                  <button
                    type="button"
                    className={`dl-btn ${copied ? 'dl-btn-copied' : !inElectron ? 'dl-btn-primary' : ''}`}
                    onClick={() => void handleCopyWebUrl()}
                    disabled={!webUrl}
                    data-copy-web-url
                  >
                    {copied ? (
                      <span>✓ 链接已复制</span>
                    ) : (
                      <>
                        <Copy size={14} aria-hidden="true" />
                        <span>复制网页版链接</span>
                      </>
                    )}
                  </button>
                </div>
              </section>
            </div>
          )}
        </div>

        <div className="dl-modal-foot">
          <span className="dl-foot-note">
            桌面端与网页版共用同一账号体系，按 Esc 或点击空白区域关闭窗口。
          </span>
          <button type="button" className="dl-btn dl-btn--compact" onClick={onClose}>
            关闭
          </button>
        </div>
      </div>
    </div>
  )
}
