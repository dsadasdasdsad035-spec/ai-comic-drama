import { useEffect, useState } from 'react'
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

type StatusInfo = {
  ok: boolean
  hasEntry: boolean
  hasVenv: boolean
  python: string
  platforms: Platform[]
  savedPlatforms?: string[]
  dtk?: {
    configured: boolean
    baseUrl: string
    hasKey: boolean
    platforms: Platform[]
  }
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

  useEffect(() => {
    if (!previewItem) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setPreviewItem(null)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [previewItem])

  useEffect(() => {
    fetch('/api/hotspot/status')
      .then((r) => r.json())
      .then((j: StatusInfo) => {
        if (j?.ok !== undefined) {
          setStatus(j)
          if (!j.dtk?.configured && j.hasEntry) {
            setSource('mediacrawler')
            setPlatform('bili')
          }
        }
      })
      .catch(() => {})
  }, [])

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
      } else {
        setItems(Array.isArray(j.items) ? j.items : [])
        toast(`已获取 ${Array.isArray(j.items) ? j.items.length : 0} 条热点`)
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
            <button
              type="button"
              className={`hs-pill-btn ${cookieOpen ? 'is-open' : ''}`}
              aria-expanded={cookieOpen}
              onClick={() => setCookieOpen((v) => !v)}
            >
              <KeyRound size={12} aria-hidden="true" />
              <span>Cookie</span>
              {cookieOpen ? <ChevronUp size={12} /> : <ChevronDown size={12} />}
            </button>
          )}

          <span className={`hs-status ${isReady ? 'is-ok' : 'is-muted'}`} title={statusTitle}>
            <span className="hs-status-dot" />
            {statusText}
          </span>
        </div>

        {source === 'mediacrawler' && cookieOpen ? (
          <div className="hs-cookie-drawer">
            <span className="hs-cookie-label">平台 Cookie（可选）</span>
            <input
              type="text"
              className="hs-input"
              placeholder="粘贴对应平台 Cookie 字符串"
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
    </div>
  )
}
