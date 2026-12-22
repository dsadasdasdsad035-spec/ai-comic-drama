import { useState } from 'react'
import { Copy, LayoutGrid } from 'lucide-react'

type Props = {
  toast: (msg: string) => void
}

const SAMPLES = [
  {
    id: 'neon-chase',
    title: '霓虹雨夜追逐',
    category: '动作运镜',
    duration: '4 秒 · 24 帧/秒',
    prompt: '低角度手持跟拍，赛博朋克雨夜巷道，霓虹倒影在积水路面闪烁，人物疾跑穿过镜头，电影级动态模糊',
  },
  {
    id: 'product-orbit',
    title: '产品环绕特写',
    category: '商业广告',
    duration: '3 秒 · 30 帧/秒',
    prompt: '微距环绕推镜，极简暗调摄影棚，柔和轮廓光勾勒金属纹理，浅景深缓缓聚焦品牌标识',
  },
  {
    id: 'ink-landscape',
    title: '水墨山水航拍',
    category: '国风意境',
    duration: '5 秒 · 24 帧/秒',
    prompt: '无人机俯冲航拍，云雾缭绕的青绿山水峰林，水墨晕染质感，晨曦金光穿透薄雾',
  },
]

export default function SamplesGalleryPanel({ toast }: Props) {
  const [cat, setCat] = useState('全部')
  const categories = ['全部', '动作运镜', '商业广告', '国风意境']
  const items = cat === '全部' ? SAMPLES : SAMPLES.filter((s) => s.category === cat)

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontWeight: 600 }}>
          <LayoutGrid size={16} />
          <span>样例画廊</span>
        </div>
        <div style={{ display: 'flex', gap: 6 }}>
          {categories.map((c) => (
            <button
              key={c}
              type="button"
              className={cat === c ? 'btn-primary' : 'btn-ghost'}
              onClick={() => setCat(c)}
              style={{ fontSize: 12, padding: '4px 10px' }}
            >
              {c}
            </button>
          ))}
        </div>
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(280px, 1fr))', gap: 12 }}>
        {items.map((item) => (
          <div
            key={item.id}
            className="card"
            style={{ padding: 14, display: 'flex', flexDirection: 'column', gap: 8, justifyContent: 'space-between' }}
          >
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                <strong style={{ fontSize: 14 }}>{item.title}</strong>
                <span style={{ fontSize: 11, color: 'var(--muted)' }}>{item.duration}</span>
              </div>
              <span style={{ fontSize: 11, color: 'var(--accent, #2563eb)' }}>{item.category}</span>
              <p style={{ margin: 0, fontSize: 13, lineHeight: 1.5, color: 'var(--fg)' }}>{item.prompt}</p>
            </div>
            <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: 4 }}>
              <button
                type="button"
                className="btn-ghost"
                onClick={() => {
                  navigator.clipboard?.writeText(item.prompt)
                  toast(`已复制「${item.title}」提示词`)
                }}
                style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 12 }}
              >
                <Copy size={12} />
                复制提示词
              </button>
            </div>
          </div>
        ))}
      </div>
    </div>
  )
}
