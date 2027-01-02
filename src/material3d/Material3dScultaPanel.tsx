import { useState } from 'react'
import type { AppSettings } from '../api'
import { CapModelSelect, readStoredModelKey } from '../ModelSelect'
import type { ScultaGeometryMeta } from '../scultaSceneContext'
import { createScultaTimeoutSignal, formatScultaError } from '../scultaError'

const SCULTA_MODEL_STORAGE_KEY = 'sculta-generate-model'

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
  settings = null,
  editingAsset,
  onModelReady,
  onCancelEdit,
  toast,
}: Props) {
  const [modelKey, setModelKey] = useState<string>(() => readStoredModelKey(SCULTA_MODEL_STORAGE_KEY))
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
        signal: createScultaTimeoutSignal(),
        body: JSON.stringify({
          projectName,
          modelKey: modelKey || undefined,
          messages: nextMessages,
          currentCode: code || undefined,
          assetId: assetId || undefined,
          name: name.trim() || 'Sculta 模型',
        }),
      })
      const data = await resp.json().catch(() => ({ ok: false, message: `HTTP ${resp.status}` }))
      if (!resp.ok || !data?.ok) {
        if (data?.code) {
          setCode(String(data.code))
          setShowCode(true)
        }
        throw new Error(formatScultaError(data?.message, '生成失败'))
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
      setError(formatScultaError(e, '生成失败'))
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

      <CapModelSelect
        cap="text"
        caps={['text', 'textPro']}
        label="建模模型"
        settings={settings}
        value={modelKey}
        onChange={setModelKey}
        storageKey={SCULTA_MODEL_STORAGE_KEY}
        compact
        disabled={busy}
      />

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
            background: 'var(--panel)',
            border: '1px solid var(--line)',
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
          placeholder={
            assetId
              ? '输入局部增量微调指令（如：左侧加霓虹招牌，屋檐压低 0.5 米）…'
              : '一句话生成任意风格完整 3D 场景（古风客栈 / 赛博雨夜街头 / 奇幻祭坛 / 废土基地）…'
          }
          style={{ flex: 1, fontSize: 12, padding: '4px 6px', resize: 'vertical' }}
        />
        <button type="button" className="btn btn-primary" disabled={busy || !prompt.trim()} onClick={() => void handleGenerate()}>
          {busy ? '生成中…' : assetId ? '增量微调' : '生成 3D'}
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
        <div
          style={{
            fontSize: 11,
            color: 'var(--danger)',
            background: 'var(--danger-dim)',
            border: '1px solid var(--danger)',
            padding: '4px 6px',
            borderRadius: 'var(--r-sm)',
          }}
        >
          {error}
        </div>
      )}
    </div>
  )
}
