import { useEffect, useState } from 'react'
import { Flame, Search, Copy, ExternalLink, Download } from 'lucide-react'

type Platform = { id: string; label: string }

type HotspotItem = {
  id: string
  title: string
  author: string
  likes: number
  comments: number
  url: string
  coverUrl: string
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

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14, padding: '4px 0' }}>
      <div className="card" style={{ padding: 14, display: 'flex', flexDirection: 'column', gap: 10 }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontWeight: 600 }}>
            <Flame size={16} />
            <span>热点发现</span>
          </div>
          <span style={{ fontSize: 12, color: 'var(--muted)' }}>
            {source === 'dtk'
              ? status?.dtk?.configured
                ? `DTK 就绪 (${status.dtk.baseUrl})`
                : 'DTK 未配置'
              : status?.hasEntry
                ? `MediaCrawler 就绪 (${status.hasVenv ? '.venv' : status.python})`
                : '未检测到 vendor/MediaCrawler'}
          </span>
        </div>

        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
          <select value={source} onChange={(e) => handleSourceChange(e.target.value as 'dtk' | 'mediacrawler')}>
            <option value="dtk">DTK 搜索 (抖音/TikTok/B站)</option>
            <option value="mediacrawler">MediaCrawler (全平台)</option>
          </select>
          <select value={platform} onChange={(e) => setPlatform(e.target.value)}>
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
            placeholder="输入热点关键词，如：赛博朋克、短剧爆款"
            value={keyword}
            onChange={(e) => setKeyword(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') void runQuery('search')
            }}
            style={{ flex: 1, minWidth: 200 }}
          />
          <button
            type="button"
            className="btn-primary"
            disabled={loading}
            onClick={() => void runQuery('search')}
            style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}
          >
            <Search size={14} />
            <span>{loading ? '查询中…' : '搜索热点'}</span>
          </button>
          {source === 'dtk' ? (
            <>
              <button
                type="button"
                className="btn-ghost"
                disabled={loading}
                onClick={() => void runQuery('popular')}
              >
                热门视频
              </button>
              <button
                type="button"
                className="btn-ghost"
                disabled={loading}
                onClick={() => void runQuery('trending')}
              >
                热搜榜
              </button>
            </>
          ) : null}
        </div>

        {source === 'mediacrawler' ? (
          <details style={{ fontSize: 12, color: 'var(--muted)' }}>
            <summary style={{ cursor: 'pointer' }}>可选：填入平台 Cookie（用于需要登录态的平台）</summary>
            <input
              type="text"
              placeholder="粘贴对应平台 Cookie 字符串"
              value={cookie}
              onChange={(e) => setCookie(e.target.value)}
              style={{ width: '100%', marginTop: 8 }}
            />
          </details>
        ) : null}

        {error ? (
          <div style={{ fontSize: 12, color: '#ef4444', background: 'rgba(239,68,68,0.08)', padding: '8px 10px', borderRadius: 6 }}>
            {error}
          </div>
        ) : null}
      </div>

      {!items.length ? (
        <div className="card" style={{ padding: '40px 16px', textAlign: 'center', color: 'var(--muted)', fontSize: 13 }}>
          {source === 'dtk'
            ? '选择 DTK 平台后，可输入关键词搜索，或直接点击「热门视频 / 热搜榜」获取最新热点。'
            : '选择平台并输入关键词，点击「搜索热点」即可通过内置 MediaCrawler 抓取热门内容。'}
        </div>
      ) : (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(280px, 1fr))', gap: 12 }}>
          {items.map((it) => (
            <div key={it.id} className="card" style={{ padding: 12, display: 'flex', flexDirection: 'column', gap: 8 }}>
              <div style={{ fontWeight: 600, fontSize: 13, lineHeight: 1.4 }}>{it.title}</div>
              <div style={{ fontSize: 12, color: 'var(--muted)', display: 'flex', justifyContent: 'space-between' }}>
                <span>{it.author || '未知作者'}</span>
                <span>👍 {it.likes} · 💬 {it.comments}</span>
              </div>
              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 6, marginTop: 'auto', flexWrap: 'wrap' }}>
                <button
                  type="button"
                  className="btn-ghost"
                  onClick={() => {
                    navigator.clipboard?.writeText(it.title)
                    toast('已复制热点文案')
                  }}
                  style={{ fontSize: 12, display: 'inline-flex', alignItems: 'center', gap: 4 }}
                >
                  <Copy size={12} />
                  复制文案
                </button>
                {it.url ? (
                  <>
                    <button
                      type="button"
                      className="btn-ghost"
                      disabled={importingId === it.id}
                      onClick={() => void handleImport(it)}
                      style={{ fontSize: 12, display: 'inline-flex', alignItems: 'center', gap: 4 }}
                    >
                      <Download size={12} />
                      <span>{importingId === it.id ? '导入中…' : '导入素材'}</span>
                    </button>
                    <a
                      href={it.url}
                      target="_blank"
                      rel="noreferrer"
                      className="btn-ghost"
                      style={{ fontSize: 12, display: 'inline-flex', alignItems: 'center', gap: 4, textDecoration: 'none' }}
                    >
                      <ExternalLink size={12} />
                      原链接
                    </a>
                  </>
                ) : null}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}
