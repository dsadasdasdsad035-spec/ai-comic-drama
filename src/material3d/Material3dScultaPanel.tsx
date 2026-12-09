import { useMemo, useState } from 'react'
import type { AppSettings } from '../api'
import type { ScultaGeometryMeta } from '../scultaSceneContext'

export type ScultaChatMessage = {
  role: 'user' | 'assistant'
  content: string
}

export type ScultaGeneratedModel = {
  id: string
  name: string
  url: string
  scultaCode: string
  meta?: ScultaGeometryMeta
  isUpdate: boolean
}

type Props = {
  projectName: string
  settings?: AppSettings | null
  editingAsset?: { id: string; name: string; url: string; scultaCode?: string } | null
  onModelReady: (model: ScultaGeneratedModel) => void
  onCancelEdit?: () => void
  toast?: (msg: string) => void
}

export default function Material3dScultaPanel({
  projectName,
  settings,
  editingAsset,
  onModelReady,
  onCancelEdit,
  toast,
}: Props) {
  const textModels = useMemo(() => {
    const list = Array.isArray((settings as any)?.models) ? (settings as any).models : []
    return list
      .filter((m: any) => m && m.enabled !== false && (m.kind === 'text' || !m.kind))
      .map((m: any) => ({
        key: String(m.key || m.id || m.model || ''),
        label: String(m.label || m.name || m.model || m.key || ''),
      }))
      .filter((m: { key: string }) => Boolean(m.key))
  }, [settings])

  const [modelKey, setModelKey] = useState<string>('')
  const [name, setName] = useState<string>(editingAsset?.name || 'Sculta 静态模型')
  const [assetId, setAssetId] = useState<string>(editingAsset?.id || '')
  const [prompt, setPrompt] = useState<string>('')
  const [messages, setMessages] = useState<ScultaChatMessage[]>([])
  const [code, setCode] = useState<string>(editingAsset?.scultaCode || '')
  const [showCode, setShowCode] = useState<boolean>(Boolean(editingAsset?.scultaCode))
  const [meta, setMeta] = useState<ScultaGeometryMeta | null>(null)
  const [busy, setBusy] = useState<boolean>(false)
  const [error, setError] = useState<string>('')

  const handleGenerate = async () => {
    const text = prompt.trim()
    if (!text || busy) return
    const nextMessages: ScultaChatMessage[] = [...messages, { role: 'user', content: text }]
    setMessages(nextMessages)
    setPrompt('')
    setBusy(true)
    setError('')
    try {
      const resp = await fetch('/api/sculta/generate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          projectName,
          modelKey: modelKey || undefined,
          messages: nextMessages,
          currentCode: code || undefined,
          assetId: assetId || undefined,
          name: name.trim() || 'Sculta 模型',
        }),
      })
      const data = await resp.json()
      if (!resp.ok || !data?.ok) {
        if (data?.code) {
          setCode(String(data.code))
          setShowCode(true)
        }
        throw new Error(data?.message || '生成失败')
      }
      const isUpdate = Boolean(assetId && assetId === data.assetId)
      setAssetId(data.assetId)
      setCode(String(data.code || ''))
      setMeta(data.meta || null)
      const reply = String(data.explanation || '已生成并编译 Sculta 模型。')
      const retryNote = data.retries > 0 ? `（自动修正 ${data.retries} 次）` : ''
      setMessages([...nextMessages, { role: 'assistant', content: `${reply}${retryNote}` }])
      if (data.url) {
        onModelReady({
          id: data.assetId,
          name: name.trim() || 'Sculta 模型',
          url: data.url,
          scultaCode: String(data.code || ''),
          meta: data.meta,
          isUpdate,
        })
      }
      toast?.(`Sculta 模型已编译（${data.engine}）并加入场景`)
    } catch (e: any) {
      setError(e?.message || '生成失败')
    } finally {
      setBusy(false)
    }
  }

  const handleManualCompile = async () => {
    if (!code.trim() || busy) return
    setBusy(true)
    setError('')
    try {
      const resp = await fetch('/api/sculta/compile', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          projectName,
          assetId: assetId || undefined,
          name: name.trim() || 'Sculta 模型',
          code,
          engine: 'auto',
        }),
      })
      const data = await resp.json()
      if (!resp.ok || !data?.ok) throw new Error(data?.message || '编译失败')
      const isUpdate = Boolean(assetId && assetId === data.assetId)
      setAssetId(data.assetId)
      setMeta(data.meta || null)
      if (data.url) {
        onModelReady({
          id: data.assetId,
          name: name.trim() || 'Sculta 模型',
          url: data.url,
          scultaCode: code,
          meta: data.meta,
          isUpdate,
        })
      }
      toast?.(`已手动重编（${data.engine}）并更新场景`)
    } catch (e: any) {
      setError(e?.message || '编译失败')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="m3d-sculta-panel" style={{ display: 'flex', flexDirection: 'column', gap: 8, padding: '6px 0' }}>
      <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
        <input
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="模型名称"
          style={{ flex: 1, fontSize: 12, padding: '4px 6px' }}
        />
        {editingAsset && onCancelEdit && (
          <button type="button" className="btn" onClick={onCancelEdit} style={{ fontSize: 11 }}>
            新建
          </button>
        )}
      </div>

      <select
        value={modelKey}
        onChange={(e) => setModelKey(e.target.value)}
        style={{ fontSize: 12, padding: '4px 6px' }}
        title="选择生成 Sculta 代码的文本模型"
      >
        <option value="">默认文本模型</option>
        {textModels.map((m: { key: string; label: string }) => (
          <option key={m.key} value={m.key}>
            {m.label}
          </option>
        ))}
      </select>

      {messages.length > 0 && (
        <div
          style={{
            maxHeight: 140,
            overflowY: 'auto',
            fontSize: 11,
            display: 'flex',
            flexDirection: 'column',
            gap: 4,
            padding: 6,
            borderRadius: 4,
            background: 'rgba(0,0,0,0.25)',
          }}
        >
          {messages.map((m, idx) => (
            <div key={idx} style={{ opacity: m.role === 'user' ? 0.95 : 0.78 }}>
              <strong>{m.role === 'user' ? '你：' : 'Sculta：'}</strong>
              {m.content}
            </div>
          ))}
        </div>
      )}

      <div style={{ display: 'flex', gap: 6 }}>
        <textarea
          value={prompt}
          onChange={(e) => setPrompt(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
              e.preventDefault()
              void handleGenerate()
            }
          }}
          rows={2}
          placeholder="描述要建的静态模型（如：2米宽书桌配两把椅子），支持多轮追问修改…"
          style={{ flex: 1, fontSize: 12, padding: '4px 6px', resize: 'vertical' }}
        />
        <button type="button" className="btn btn-primary" disabled={busy || !prompt.trim()} onClick={() => void handleGenerate()}>
          {busy ? '生成中…' : assetId ? '修改' : '生成'}
        </button>
      </div>

      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 11 }}>
        <button type="button" className="btn" onClick={() => setShowCode((v) => !v)} style={{ fontSize: 11 }}>
          {showCode ? '收起 Sculta 代码' : '展开 / 手改代码'}
        </button>
        {meta && (
          <span style={{ opacity: 0.7 }}>
            {meta.engine} · {meta.bbox.size.join('×')}m
          </span>
        )}
      </div>

      {showCode && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <textarea
            value={code}
            onChange={(e) => setCode(e.target.value)}
            rows={6}
            spellCheck={false}
            placeholder="room = box(5, 4, 2.8)"
            style={{ fontFamily: 'monospace', fontSize: 11, padding: 6 }}
          />
          <button type="button" className="btn" disabled={busy || !code.trim()} onClick={() => void handleManualCompile()}>
            {busy ? '编译中…' : '手动重编并更新 .glb'}
          </button>
        </div>
      )}

      {error && (
        <div style={{ fontSize: 11, color: '#fca5a5', background: 'rgba(127,29,29,0.35)', padding: '4px 6px', borderRadius: 4 }}>
          {error}
        </div>
      )}
    </div>
  )
}
