import { useEffect, useState } from 'react'
import { Flame, Search, Copy, ExternalLink } from 'lucide-react'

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

export default function HotspotTab({ projectName, toast }: Props) {
  const [status, setStatus] = useState<StatusInfo | null>(null)
  const [platform, setPlatform] = useState('bili')
  const [keyword, setKeyword] = useState('')
  const [cookie, setCookie] = useState('')
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [items, setItems] = useState<HotspotItem[]>([])

  useEffect(() => {
    fetch('/api/hotspot/status')
      .then((r) => r.json())
      .then((j: StatusInfo) => {
        if (j?.ok !== undefined) setStatus(j)
      })
      .catch(() => {})
  }, [])

  const platforms = status?.platforms?.length ? status.platforms : DEFAULT_PLATFORMS

  const handleSearch = async () => {
    const kw = keyword.trim()
    if (!kw) {
      toast('请输入搜索关键词')
      return
    }
    setLoading(true)
    setError('')
    try {
      const r = await fetch('/api/hotspot/search', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ platform, keyword: kw, cookie: cookie.trim(), projectName }),
      })
      const j = await r.json()
      if (!j.ok) {
        setError(String(j.error || j.message || '抓取失败'))
        setItems([])
      } else {
        setItems(Array.isArray(j.items) ? j.items : [])
        toast(`已抓取 ${Array.isArray(j.items) ? j.items.length : 0} 条热点`)
      }
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setLoading(false)
    }
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14, padding: '4px 0' }}>
      <div className="card" style={{ padding: 14, display: 'flex', flexDirection: 'column', gap: 10 }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontWeight: 600 }}>
            <Flame size={16} />
            <span>热点发现（MediaCrawler）</span>
          </div>
          <span style={{ fontSize: 12, color: 'var(--muted)' }}>
            {status
              ? status.hasEntry
                ? `引擎就绪 (${status.hasVenv ? '.venv' : status.python})`
                : '未检测到 vendor/MediaCrawler'
              : '正在检测引擎状态…'}
          </span>
        </div>

        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
          <select value={platform} onChange={(e) => setPlatform(e.target.value)}>
            {platforms.map((p) => {
              const hasCookie = status?.savedPlatforms?.includes(p.id)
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
              if (e.key === 'Enter') void handleSearch()
            }}
            style={{ flex: 1, minWidth: 220 }}
          />
          <button
            type="button"
            className="btn-primary"
            disabled={loading}
            onClick={() => void handleSearch()}
            style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}
          >
            <Search size={14} />
            <span>{loading ? '抓取中…' : '搜索热点'}</span>
          </button>
        </div>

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

        {error ? (
          <div style={{ fontSize: 12, color: '#ef4444', background: 'rgba(239,68,68,0.08)', padding: '8px 10px', borderRadius: 6 }}>
            {error}
          </div>
        ) : null}
      </div>

      {!items.length ? (
        <div className="card" style={{ padding: '40px 16px', textAlign: 'center', color: 'var(--muted)', fontSize: 13 }}>
          选择平台并输入关键词，点击「搜索热点」即可通过内置 MediaCrawler 抓取热门内容。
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
              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 'auto' }}>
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
                ) : null}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}
