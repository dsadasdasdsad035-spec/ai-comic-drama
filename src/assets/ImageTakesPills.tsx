import './imageTakesPills.css'

export type AssetImageTake = {
  id: string
  url: string
  createdAt?: string
  label?: string
}

const MAX_TAKES = 12

/**
 * 向后兼容：旧资产无 imageTakes 时，若存在当前图片则自动迁移为 v1
 */
export function normalizeImageTakes(
  currentUrl?: string | null,
  takes?: AssetImageTake[] | null,
): AssetImageTake[] {
  const list: AssetImageTake[] = []
  const seen = new Set<string>()
  if (Array.isArray(takes)) {
    for (let i = 0; i < takes.length; i++) {
      const t = takes[i]
      const u = typeof t?.url === 'string' ? t.url.trim() : ''
      if (!u || seen.has(u)) continue
      seen.add(u)
      list.push({
        id: t.id || `v${list.length + 1}`,
        url: u,
        ...(t.createdAt ? { createdAt: t.createdAt } : {}),
        ...(t.label ? { label: t.label } : {}),
      })
    }
  }
  const cur = typeof currentUrl === 'string' ? currentUrl.trim() : ''
  if (cur && !seen.has(cur)) {
    list.push({
      id: `v${list.length + 1}`,
      url: cur,
    })
  }
  return list
}

/**
 * 重绘 / 再生成时追加新版本并保留历史版本（自动去重并保留最近 12 版）
 */
export function appendImageTake(
  currentUrl: string | undefined | null,
  takes: AssetImageTake[] | undefined | null,
  nextUrl: string,
): AssetImageTake[] {
  const cleanNext = (nextUrl || '').trim()
  const base = normalizeImageTakes(currentUrl, takes)
  if (!cleanNext) return base
  if (base.some((t) => t.url === cleanNext)) return base
  const appended: AssetImageTake[] = [
    ...base,
    {
      id: `take_${Date.now()}_${base.length + 1}`,
      url: cleanNext,
      createdAt: new Date().toISOString(),
    },
  ]
  return appended.length > MAX_TAKES ? appended.slice(appended.length - MAX_TAKES) : appended
}

export type ImageTakesPillsProps = {
  currentUrl?: string | null
  takes?: AssetImageTake[] | null
  onSelect: (url: string) => void
  className?: string
}

/**
 * 方案 4 · 资产多版本历史胶囊（v1 / v2 / v3...）
 * 仅在存在 >= 2 个版本时渲染，点击一秒切换当前生效版本
 */
export function ImageTakesPills({
  currentUrl,
  takes,
  onSelect,
  className = '',
}: ImageTakesPillsProps) {
  const list = normalizeImageTakes(currentUrl, takes)
  if (list.length < 2) return null

  const active = (currentUrl || '').trim()

  return (
    <div
      className={`itp-bar${className ? ` ${className}` : ''}`}
      role="group"
      aria-label="历史版本切换"
      data-image-takes-pills
      onClick={(e) => e.stopPropagation()}
    >
      {list.map((take, idx) => {
        const isActive = take.url === active
        const label = `v${idx + 1}`
        return (
          <button
            key={take.id || `${label}-${idx}`}
            type="button"
            className={`itp-pill${isActive ? ' is-active' : ''}`}
            aria-pressed={isActive}
            title={isActive ? `当前生效：${label}` : `切换至 ${label}`}
            data-image-take-version={label}
            onClick={(e) => {
              e.stopPropagation()
              if (!isActive) onSelect(take.url)
            }}
          >
            {label}
          </button>
        )
      })}
    </div>
  )
}
