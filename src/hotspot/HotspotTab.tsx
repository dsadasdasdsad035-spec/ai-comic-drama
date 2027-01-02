import { useCallback, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import QRCode from 'qrcode'
import {
  Flame,
  Search,
  Copy,
  ExternalLink,
  Download,
  KeyRound,
  ChevronDown,
  ChevronUp,
  Play,
  X,
  Film,
  QrCode,
  RefreshCw,
  LogOut,
  AlertTriangle,
  CheckCircle2,
  Monitor,
} from 'lucide-react'
import './hotspot.css'

type Platform = { id: string; label: string }

type HotspotItem = {
  id: string
  title: string
  author: string
  likes: number
  comments: number
  plays?: number
  url: string
  coverUrl: string
  durationSec?: number
  bvid?: string
  videoUrl?: string
  platform?: string
}

function formatDuration(sec?: number): string {
  const s = Math.max(0, Math.round(Number(sec) || 0))
  if (!s) return ''
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  const r = s % 60
  const pad = (n: number) => String(n).padStart(2, '0')
  return h > 0 ? `${h}:${pad(m)}:${pad(r)}` : `${pad(m)}:${pad(r)}`
}

function formatCount(n?: number): string {
  const v = Number(n) || 0
  if (v >= 10000) return `${(v / 10000).toFixed(1).replace(/\.0$/, '')}万`
  return String(v)
}

function normalizeCoverSrc(raw?: string): string {
  const s = String(raw || '').trim()
  if (!s) return ''
  if (s.startsWith('//')) return `https:${s}`
  return s
}

function coverProxyUrl(raw: string): string {
  return `/api/hotspot/cover?url=${encodeURIComponent(raw)}`
}

function HotspotCover({
  item,
  onPreview,
}: {
  item: HotspotItem
  onPreview: (it: HotspotItem) => void
}) {
  const direct = normalizeCoverSrc(item.coverUrl)
  const [stage, setStage] = useState<'direct' | 'proxy' | 'failed'>(direct ? 'direct' : 'failed')

  useEffect(() => {
    setStage(direct ? 'direct' : 'failed')
  }, [direct])

  const src = stage === 'direct' ? direct : stage === 'proxy' ? coverProxyUrl(direct) : ''
  const dur = formatDuration(item.durationSec)
  const canPlay = Boolean(item.videoUrl || item.bvid || item.coverUrl)

  return (
    <button
      type="button"
      className="hs-card-thumb"
      onClick={() => onPreview(item)}
      title={canPlay ? '点击预览视频' : item.title}
      aria-label={`预览：${item.title}`}
    >
      {src ? (
        <img
          src={src}
          alt={item.title}
          loading="lazy"
          referrerPolicy="no-referrer"
          className="hs-card-img"
          onError={() => {
            if (stage === 'direct') setStage('proxy')
            else setStage('failed')
          }}
        />
      ) : (
        <div className="hs-card-placeholder">
          <Film size={24} aria-hidden="true" />
        </div>
      )}
      <span className="hs-play-overlay" aria-hidden="true">
        <span className="hs-play-circle">
          <Play size={16} fill="currentColor" />
        </span>
      </span>
      {dur ? <span className="hs-duration-badge">{dur}</span> : null}
    </button>
  )
}

type CookieState = {
  hasCookie: boolean
  status: 'none' | 'valid' | 'expired'
  updatedAt: string | null
}

type StatusInfo = {
  ok: boolean
  hasEntry: boolean
  hasVenv: boolean
  desktopQrSupported?: boolean
  python: string
  platforms: Platform[]
  savedPlatforms?: string[]
  cookieStatus?: Record<string, CookieState>
  dtk?: {
    configured: boolean
    baseUrl: string
    hasKey: boolean
    platforms: Platform[]
  }
}

type QrModalState = {
  open: boolean
  platform: string
  platformLabel: string
  sessionId: string
  mode: 'bili_http' | 'desktop_browser' | ''
  qrDataUrl: string
  status: 'loading' | 'pending' | 'scanned' | 'expired' | 'confirmed' | 'error' | 'degraded'
  message: string
}

type Props = {
  projectName: string
  toast: (msg: string) => void
}

const DEFAULT_PLATFORMS: Platform[] = [
  { id: 'bili', label: 'B站' },
  { id: 'dy', label: '抖音' },
  { id: 'xhs', label: '小红书' },
  { id: 'ks', label: '快手' },
  { id: 'wb', label: '微博' },
  { id: 'zhihu', label: '知乎' },
  { id: 'tieba', label: '贴吧' },
]

const DTK_DEFAULT_PLATFORMS: Platform[] = [
  { id: 'bilibili', label: 'B站 (DTK · 搜索/热门/热榜)' },
  { id: 'tiktok', label: 'TikTok (DTK · 搜索)' },
  { id: 'douyin', label: '抖音 (DTK · 仅热搜榜)' },
]

export default function HotspotTab({ projectName, toast }: Props) {
  const [status, setStatus] = useState<StatusInfo | null>(null)
  const [source, setSource] = useState<'dtk' | 'mediacrawler'>('dtk')
  const [platform, setPlatform] = useState('bilibili')
  const [keyword, setKeyword] = useState('')
  const [cookie, setCookie] = useState('')
  const [loading, setLoading] = useState(false)
  const [importingId, setImportingId] = useState('')
  const [error, setError] = useState('')
  const [items, setItems] = useState<HotspotItem[]>([])
  const [cookieOpen, setCookieOpen] = useState(false)
  const [previewItem, setPreviewItem] = useState<HotspotItem | null>(null)
  const [clearingCookie, setClearingCookie] = useState(false)
  const [qrModal, setQrModal] = useState<QrModalState>({
    open: false,
    platform: '',
    platformLabel: '',
    sessionId: '',
    mode: '',
    qrDataUrl: '',
    status: 'loading',
    message: '',
  })
  const qrSessionRef = useRef('')

  useEffect(() => {
    if (!previewItem) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setPreviewItem(null)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [previewItem])

  const refreshStatus = useCallback(() => {
    return fetch('/api/hotspot/status')
      .then((r) => r.json())
      .then((j: StatusInfo) => {
        if (j?.ok !== undefined) {
          setStatus(j)
          return j
        }
        return null
      })
      .catch(() => null)
  }, [])

  useEffect(() => {
    void refreshStatus().then((j) => {
      if (j && !j.dtk?.configured && j.hasEntry) {
        setSource('mediacrawler')
        setPlatform('bili')
      }
    })
  }, [refreshStatus])

  const cancelQrSession = useCallback((sid?: string) => {
    const target = sid ?? qrSessionRef.current
    if (!target) return
    qrSessionRef.current = ''
    void fetch('/api/hotspot/qr/cancel', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId: target }),
    }).catch(() => {})
  }, [])

  const closeQrModal = useCallback(() => {
    cancelQrSession()
    setQrModal((prev) => ({ ...prev, open: false, sessionId: '', qrDataUrl: '' }))
  }, [cancelQrSession])

  const startQrLogin = useCallback(
    async (targetPlatform: string) => {
      cancelQrSession()
      const label =
        (status?.platforms?.length ? status.platforms : DEFAULT_PLATFORMS).find((p) => p.id === targetPlatform)
          ?.label || targetPlatform
      setQrModal({
        open: true,
        platform: targetPlatform,
        platformLabel: label,
        sessionId: '',
        mode: '',
        qrDataUrl: '',
        status: 'loading',
        message: '正在初始化扫码会话…',
      })
      try {
        const r = await fetch('/api/hotspot/qr/start', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ platform: targetPlatform }),
        })
        const j = await r.json()
        if (!j.ok) {
          setQrModal((prev) => ({
            ...prev,
            status: j.degraded ? 'degraded' : 'error',
            message: String(j.message || '启动扫码失败'),
          }))
          return
        }
        let dataUrl = ''
        if (j.qrUrl) {
          dataUrl = await QRCode.toDataURL(String(j.qrUrl), {
            width: 220,
            margin: 2,
            errorCorrectionLevel: 'M',
          })
        }
        qrSessionRef.current = String(j.sessionId || '')
        setQrModal((prev) => ({
          ...prev,
          sessionId: String(j.sessionId || ''),
          mode: j.mode === 'desktop_browser' ? 'desktop_browser' : 'bili_http',
          qrDataUrl: dataUrl,
          status: 'pending',
          message: String(j.message || '请扫码登录'),
        }))
      } catch (e: unknown) {
        setQrModal((prev) => ({
          ...prev,
          status: 'error',
          message: e instanceof Error ? e.message : String(e),
        }))
      }
    },
    [cancelQrSession, status?.platforms],
  )

  useEffect(() => {
    if (!qrModal.open || !qrModal.sessionId) return
    if (qrModal.status !== 'pending' && qrModal.status !== 'scanned') return
    let active = true
    const intervalMs = qrModal.mode === 'desktop_browser' ? 1500 : 2000
    const timer = window.setInterval(async () => {
      try {
        const r = await fetch(`/api/hotspot/qr/poll?sessionId=${encodeURIComponent(qrModal.sessionId)}`)
        const j = await r.json()
        if (!active) return
        const st = String(j.status || 'pending')
        if (st === 'confirmed') {
          qrSessionRef.current = ''
          setQrModal((prev) => ({
            ...prev,
            status: 'confirmed',
            message: String(j.message || '登录成功，Cookie 已加密保存'),
          }))
          toast(`${qrModal.platformLabel} 登录成功`)
          void refreshStatus()
          window.setTimeout(() => {
            setQrModal((prev) => (prev.status === 'confirmed' ? { ...prev, open: false } : prev))
          }, 900)
        } else if (st === 'scanned' || st === 'expired' || st === 'error' || st === 'pending') {
          if (st === 'expired' || st === 'error') qrSessionRef.current = ''
          setQrModal((prev) => ({
            ...prev,
            status: st as QrModalState['status'],
            message: String(j.message || prev.message),
          }))
        }
      } catch {
        /* ignore transient poll error */
      }
    }, intervalMs)
    return () => {
      active = false
      window.clearInterval(timer)
    }
  }, [qrModal.open, qrModal.sessionId, qrModal.status, qrModal.mode, qrModal.platformLabel, refreshStatus, toast])

  useEffect(() => {
    if (!qrModal.open) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') closeQrModal()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [qrModal.open, closeQrModal])

  useEffect(() => {
    return () => cancelQrSession()
  }, [cancelQrSession])

  const handleClearCookie = async (targetPlatform: string) => {
    setClearingCookie(true)
    try {
      const r = await fetch(`/api/hotspot/cookie?platform=${encodeURIComponent(targetPlatform)}`, {
        method: 'DELETE',
      })
      const j = await r.json()
      if (j.ok) {
        toast('已清除该平台登录态')
        await refreshStatus()
      } else {
        toast(j.error || '清除失败')
      }
    } catch (e: unknown) {
      toast(e instanceof Error ? e.message : String(e))
    } finally {
      setClearingCookie(false)
    }
  }

  const platforms =
    source === 'dtk'
      ? status?.dtk?.platforms?.length
        ? status.dtk.platforms
        : DTK_DEFAULT_PLATFORMS
      : status?.platforms?.length
        ? status.platforms
        : DEFAULT_PLATFORMS

  const handleSourceChange = (next: 'dtk' | 'mediacrawler') => {
    setSource(next)
    setPlatform(next === 'dtk' ? 'bilibili' : 'bili')
    setError('')
  }

  const runQuery = async (mode: 'search' | 'popular' | 'trending') => {
    const kw = keyword.trim()
    if (mode === 'search' && !kw) {
      toast('请输入搜索关键词')
      return
    }
    setLoading(true)
    setError('')
    try {
      const r = await fetch('/api/hotspot/search', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          source,
          mode,
          platform,
          keyword: kw,
          cookie: cookie.trim(),
          projectName,
        }),
      })
      const j = await r.json()
      if (!j.ok) {
        setError(String(j.error || j.message || '抓取失败'))
        setItems([])
        if (j.cookieExpired) void refreshStatus()
      } else {
        setItems(Array.isArray(j.items) ? j.items : [])
        toast(`已获取 ${Array.isArray(j.items) ? j.items.length : 0} 条热点`)
        if (cookie.trim()) {
          setCookie('')
          void refreshStatus()
        }
      }
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setLoading(false)
    }
  }

  const handleImport = async (item: HotspotItem) => {
    if (!projectName) {
      toast('请先选择项目')
      return
    }
    if (!item.url) {
      toast('该条目没有可导入的视频链接')
      return
    }
    setImportingId(item.id)
    try {
      const r = await fetch('/api/hotspot/import', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ projectName, url: item.url, title: item.title }),
      })
      const j = await r.json()
      if (!j.ok) {
        toast(j.message || '导入失败')
      } else {
        toast(`已导入项目视频库：${j.file}`)
      }
    } catch (e: unknown) {
      toast(e instanceof Error ? e.message : String(e))
    } finally {
      setImportingId('')
    }
  }

  const isReady =
    source === 'dtk' ? Boolean(status?.dtk?.configured) : Boolean(status?.hasEntry)
  const statusText =
    source === 'dtk'
      ? status?.dtk?.configured
        ? 'DTK 就绪'
        : 'DTK 未配置'
      : status?.hasEntry
        ? 'MediaCrawler 就绪'
        : '未检测到 MediaCrawler'
  const statusTitle =
    source === 'dtk'
      ? status?.dtk?.configured
        ? `DTK 就绪 (${status.dtk.baseUrl})`
        : 'DTK 未配置'
      : status?.hasEntry
        ? `MediaCrawler 就绪 (${status.hasVenv ? '.venv' : status.python})`
        : '未检测到 vendor/MediaCrawler'

  return (
    <div className="hs-root">
      <div className="hs-bar-card">
        <div className="hs-bar">
          <span className="hs-title">
            <Flame size={14} aria-hidden="true" />
            热点
          </span>

          <div className="hs-segmented" role="tablist" aria-label="数据源">
            <button
              type="button"
              role="tab"
              aria-selected={source === 'dtk'}
              className={`hs-seg-btn ${source === 'dtk' ? 'is-active' : ''}`}
              onClick={() => handleSourceChange('dtk')}
            >
              DTK
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={source === 'mediacrawler'}
              className={`hs-seg-btn ${source === 'mediacrawler' ? 'is-active' : ''}`}
              onClick={() => handleSourceChange('mediacrawler')}
            >
              MediaCrawler
            </button>
          </div>

          <select
            className="hs-select"
            aria-label="选择平台"
            value={platform}
            onChange={(e) => setPlatform(e.target.value)}
          >
            {platforms.map((p) => {
              const hasCookie = source === 'mediacrawler' && status?.savedPlatforms?.includes(p.id)
              return (
                <option key={p.id} value={p.id}>
                  {p.label}{hasCookie ? ' (已配 Cookie)' : ''}
                </option>
              )
            })}
          </select>

          <input
            type="text"
            className="hs-input"
            placeholder="输入热点关键词，如：赛博朋克、短剧爆款"
            value={keyword}
            onChange={(e) => setKeyword(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') void runQuery('search')
            }}
          />

          <button
            type="button"
            className="hs-pill-btn is-primary"
            disabled={loading}
            onClick={() => void runQuery('search')}
          >
            <Search size={13} aria-hidden="true" />
            <span>{loading ? '查询中…' : '搜索'}</span>
          </button>

          {source === 'dtk' ? (
            <>
              <button
                type="button"
                className="hs-pill-btn"
                disabled={loading}
                onClick={() => void runQuery('popular')}
              >
                热门
              </button>
              <button
                type="button"
                className="hs-pill-btn"
                disabled={loading}
                onClick={() => void runQuery('trending')}
              >
                热搜榜
              </button>
            </>
          ) : (
            <>
              <button
                type="button"
                className="hs-pill-btn is-primary"
                onClick={() => void startQrLogin(platform)}
              >
                <QrCode size={12} aria-hidden="true" />
                <span>扫码登录</span>
              </button>
              {(() => {
                const cs = status?.cookieStatus?.[platform]
                const st = cs?.status || (status?.savedPlatforms?.includes(platform) ? 'valid' : 'none')
                const has = Boolean(cs?.hasCookie || status?.savedPlatforms?.includes(platform))
                return (
                  <>
                    <span
                      className={`hs-status ${
                        st === 'valid' ? 'is-ok' : st === 'expired' ? 'is-warn' : 'is-muted'
                      }`}
                      style={{ marginLeft: 0 }}
                      title={cs?.updatedAt ? `更新于 ${new Date(cs.updatedAt).toLocaleString()}` : undefined}
                    >
                      <span className="hs-status-dot" />
                      {st === 'valid' ? '已登录' : st === 'expired' ? '已过期' : '未登录'}
                    </span>
                    {has ? (
                      <button
                        type="button"
                        className="hs-pill-btn"
                        disabled={clearingCookie}
                        title="清除当前平台登录态"
                        onClick={() => void handleClearCookie(platform)}
                      >
                        <LogOut size={12} aria-hidden="true" />
                        <span>清除</span>
                      </button>
                    ) : null}
                  </>
                )
              })()}
              <button
                type="button"
                className={`hs-pill-btn ${cookieOpen ? 'is-open' : ''}`}
                aria-expanded={cookieOpen}
                onClick={() => setCookieOpen((v) => !v)}
              >
                <KeyRound size={12} aria-hidden="true" />
                <span>手动粘贴 Cookie（备用）</span>
                {cookieOpen ? <ChevronUp size={12} /> : <ChevronDown size={12} />}
              </button>
            </>
          )}

          <span className={`hs-status ${isReady ? 'is-ok' : 'is-muted'}`} title={statusTitle}>
            <span className="hs-status-dot" />
            {statusText}
          </span>
        </div>

        {source === 'mediacrawler' && status?.cookieStatus?.[platform]?.status === 'expired' ? (
          <div className="hs-expired-banner">
            <span className="hs-expired-text">
              <AlertTriangle size={13} aria-hidden="true" />
              登录已过期，请重新扫码
            </span>
            <button
              type="button"
              className="hs-pill-btn is-primary"
              onClick={() => void startQrLogin(platform)}
            >
              <QrCode size={12} aria-hidden="true" />
              <span>重新扫码</span>
            </button>
          </div>
        ) : null}

        {source === 'mediacrawler' && cookieOpen ? (
          <div className="hs-cookie-drawer">
            <span className="hs-cookie-label">手动粘贴 Cookie（备用）</span>
            <input
              type="password"
              className="hs-input"
              placeholder="粘贴对应平台 Cookie 字符串（搜索时自动加密保存）"
              value={cookie}
              onChange={(e) => setCookie(e.target.value)}
            />
          </div>
        ) : null}

        {error ? <div className="hs-error">{error}</div> : null}
      </div>

      {!items.length ? (
        <div className="hs-empty">
          {source === 'dtk'
            ? '选择 DTK 平台后，可输入关键词搜索，或直接点击「热门 / 热搜榜」获取最新热点。'
            : '选择平台并输入关键词，点击「搜索」即可通过内置 MediaCrawler 抓取热门内容。'}
        </div>
      ) : (
        <div className="hs-grid">
          {items.map((it) => (
            <div key={it.id} className="hs-card">
              <HotspotCover item={it} onPreview={setPreviewItem} />
              <div className="hs-card-body">
                <div className="hs-card-title" title={it.title}>
                  {it.title}
                </div>
                <div className="hs-card-meta">
                  <span className="hs-card-author">{it.author || '未知作者'}</span>
                  <span className="hs-card-stats">
                    👍 {formatCount(it.likes)} · 💬 {formatCount(it.comments)}
                  </span>
                </div>
                <div className="hs-card-actions">
                  <button
                    type="button"
                    className="hs-pill-btn"
                    onClick={() => {
                      navigator.clipboard?.writeText(it.title)
                      toast('已复制热点文案')
                    }}
                  >
                    <Copy size={12} />
                    复制
                  </button>
                  {it.url ? (
                    <>
                      <button
                        type="button"
                        className="hs-pill-btn"
                        disabled={importingId === it.id}
                        onClick={() => void handleImport(it)}
                      >
                        <Download size={12} />
                        <span>{importingId === it.id ? '导入中…' : '导入'}</span>
                      </button>
                      <a
                        href={it.url}
                        target="_blank"
                        rel="noreferrer"
                        className="hs-pill-btn"
                      >
                        <ExternalLink size={12} />
                        原链接
                      </a>
                    </>
                  ) : null}
                </div>
              </div>
            </div>
          ))}
        </div>
      )}

      {previewItem ? (
        <div
          className="hs-preview-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label={previewItem.title}
          onClick={(e) => {
            if (e.target === e.currentTarget) setPreviewItem(null)
          }}
        >
          <div className="hs-preview-modal">
            <div className="hs-preview-head">
              <div className="hs-preview-title" title={previewItem.title}>
                {previewItem.title}
              </div>
              <button
                type="button"
                className="hs-preview-close"
                aria-label="关闭预览"
                onClick={() => setPreviewItem(null)}
              >
                <X size={15} />
              </button>
            </div>
            <div className="hs-preview-stage">
              {previewItem.videoUrl ? (
                <video
                  key={previewItem.videoUrl}
                  src={previewItem.videoUrl}
                  poster={normalizeCoverSrc(previewItem.coverUrl) || undefined}
                  controls
                  autoPlay
                  playsInline
                  className="hs-preview-video"
                />
              ) : previewItem.bvid ? (
                <iframe
                  key={previewItem.bvid}
                  src={`https://player.bilibili.com/player.html?bvid=${encodeURIComponent(previewItem.bvid)}&autoplay=1&high_quality=1`}
                  title={previewItem.title}
                  allow="autoplay; fullscreen"
                  allowFullScreen
                  referrerPolicy="no-referrer"
                  className="hs-preview-iframe"
                />
              ) : (
                <div className="hs-preview-fallback">
                  {previewItem.coverUrl ? (
                    <img
                      src={normalizeCoverSrc(previewItem.coverUrl)}
                      alt={previewItem.title}
                      referrerPolicy="no-referrer"
                      className="hs-preview-fallback-img"
                    />
                  ) : null}
                  <div className="hs-preview-fallback-tip">
                    该热点暂无可直接内嵌播放的视频源，可点击下方「导入」或「原链接」查看。
                  </div>
                </div>
              )}
            </div>
            <div className="hs-preview-foot">
              <div className="hs-preview-meta">
                <span>{previewItem.author || '未知作者'}</span>
                <span>👍 {formatCount(previewItem.likes)}</span>
                <span>💬 {formatCount(previewItem.comments)}</span>
                {previewItem.durationSec ? <span>⏱ {formatDuration(previewItem.durationSec)}</span> : null}
              </div>
              <div className="hs-preview-actions">
                {previewItem.url ? (
                  <>
                    <button
                      type="button"
                      className="hs-pill-btn is-primary"
                      disabled={importingId === previewItem.id}
                      onClick={() => void handleImport(previewItem)}
                    >
                      <Download size={12} />
                      <span>{importingId === previewItem.id ? '导入中…' : '导入项目'}</span>
                    </button>
                    <a
                      href={previewItem.url}
                      target="_blank"
                      rel="noreferrer"
                      className="hs-pill-btn"
                    >
                      <ExternalLink size={12} />
                      原链接
                    </a>
                  </>
                ) : null}
              </div>
            </div>
          </div>
        </div>
      ) : null}
      {qrModal.open && typeof document !== 'undefined'
        ? createPortal(
            <div
              className="hs-preview-backdrop"
              role="dialog"
              aria-modal="true"
              aria-label={`${qrModal.platformLabel} 扫码登录`}
              onClick={(e) => {
                if (e.target === e.currentTarget) closeQrModal()
              }}
            >
              <div className="hs-qr-modal">
                <div className="hs-preview-head">
                  <div className="hs-preview-title">{qrModal.platformLabel} · 扫码登录</div>
                  <button
                    type="button"
                    className="hs-preview-close"
                    aria-label="关闭扫码弹窗"
                    onClick={closeQrModal}
                  >
                    <X size={15} />
                  </button>
                </div>

                <div className="hs-qr-body">
                  {qrModal.status === 'confirmed' ? (
                    <div className="hs-qr-icon-stage is-ok">
                      <CheckCircle2 size={32} />
                    </div>
                  ) : qrModal.status === 'degraded' || qrModal.status === 'error' ? (
                    <div className="hs-qr-icon-stage is-warn">
                      <AlertTriangle size={30} />
                    </div>
                  ) : qrModal.mode === 'desktop_browser' ? (
                    <div className="hs-qr-icon-stage">
                      <Monitor size={30} />
                    </div>
                  ) : qrModal.qrDataUrl ? (
                    <div className="hs-qr-box">
                      <img src={qrModal.qrDataUrl} alt="登录二维码" className="hs-qr-img" />
                      {qrModal.status === 'expired' ? (
                        <div className="hs-qr-mask">
                          <span>二维码已过期</span>
                          <button
                            type="button"
                            className="hs-pill-btn is-primary"
                            onClick={() => void startQrLogin(qrModal.platform)}
                          >
                            <RefreshCw size={12} />
                            <span>刷新二维码</span>
                          </button>
                        </div>
                      ) : null}
                    </div>
                  ) : (
                    <div className="hs-qr-icon-stage">
                      <QrCode size={30} />
                    </div>
                  )}

                  <div className="hs-qr-msg">{qrModal.message}</div>
                  {qrModal.mode === 'bili_http' && qrModal.status === 'pending' ? (
                    <div className="hs-qr-sub">登录态将使用 AES-256-GCM 加密保存在服务端，不会明文暴露。</div>
                  ) : null}
                </div>

                <div className="hs-qr-foot">
                  {qrModal.status === 'degraded' ? (
                    <button
                      type="button"
                      className="hs-pill-btn is-primary"
                      onClick={() => {
                        closeQrModal()
                        setCookieOpen(true)
                      }}
                    >
                      <KeyRound size={12} />
                      <span>去手动粘贴 Cookie</span>
                    </button>
                  ) : qrModal.status === 'expired' || qrModal.status === 'error' ? (
                    <button
                      type="button"
                      className="hs-pill-btn is-primary"
                      onClick={() => void startQrLogin(qrModal.platform)}
                    >
                      <RefreshCw size={12} />
                      <span>重新发起</span>
                    </button>
                  ) : null}
                  <button type="button" className="hs-pill-btn" onClick={closeQrModal}>
                    关闭
                  </button>
                </div>
              </div>
            </div>,
            document.body,
          )
        : null}
    </div>
  )
}
