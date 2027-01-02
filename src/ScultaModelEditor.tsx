import React, { useEffect, useState } from 'react'
import type { AppSettings } from './api'
import { CapModelSelect, readStoredModelKey } from './ModelSelect'
import { ScultaModelPreview } from './ScultaModelPreview'
import type { ScultaGeometryMeta } from './scultaSceneContext'
import { createScultaTimeoutSignal, formatScultaError } from './scultaError'

const SCULTA_MODEL_STORAGE_KEY = 'sculta-generate-model'

export type ScultaModelAssetRecord = {
  id: string
  name: string
  kind: 'model'
  url: string
  scultaCode: string
  meta?: ScultaGeometryMeta
}

export type ScultaModelEditorProps = {
  projectName: string
  settings?: AppSettings | null
  asset?: ScultaModelAssetRecord
  onSaved?: (record: ScultaModelAssetRecord) => void
}

const DEFAULT_SCULTA_CODE = `room = box(5, 4, 2.8)
table = box(1.4, 0.8, 0.75)`

export const ScultaModelEditor: React.FC<ScultaModelEditorProps> = ({
  projectName,
  settings = null,
  asset,
  onSaved,
}) => {
  const [name, setName] = useState(asset?.name || '静态场景白模')
  const [code, setCode] = useState(asset?.scultaCode || DEFAULT_SCULTA_CODE)
  const [assetId, setAssetId] = useState(asset?.id || '')
  const [url, setUrl] = useState(asset?.url || '')
  const [meta, setMeta] = useState<ScultaGeometryMeta | undefined>(asset?.meta)
  const [modelKey, setModelKey] = useState<string>(() => readStoredModelKey(SCULTA_MODEL_STORAGE_KEY))
  const [prompt, setPrompt] = useState('')
  const [generating, setGenerating] = useState(false)
  const [engineStatus, setEngineStatus] = useState<{ preferredEngine: string | null; cliAvailable: boolean; wasmAvailable: boolean } | null>(null)
  const [compiling, setCompiling] = useState(false)
  const [error, setError] = useState('')
  const [cacheBust, setCacheBust] = useState(0)

  useEffect(() => {
    fetch('/api/sculta/status')
      .then((r) => r.json())
      .then((d) => {
        if (d?.ok) {
          setEngineStatus({
            preferredEngine: d.preferredEngine || null,
            cliAvailable: Boolean(d.cli?.available),
            wasmAvailable: Boolean(d.wasm?.available),
          })
        }
      })
      .catch(() => {})
  }, [])

  const handleGenerate = async () => {
    const text = prompt.trim()
    if (!text || generating || compiling) return
    setGenerating(true)
    setError('')
    try {
      const resp = await fetch('/api/sculta/generate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: createScultaTimeoutSignal(),
        body: JSON.stringify({
          projectName,
          modelKey: modelKey || undefined,
          messages: [{ role: 'user', content: text }],
          currentCode: code.trim() || undefined,
          assetId: assetId || undefined,
          name: name.trim() || '静态模型',
        }),
      })
      const data = await resp.json().catch(() => ({ ok: false, message: `HTTP ${resp.status}` }))
      if (!resp.ok || !data?.ok) {
        if (data?.code) setCode(String(data.code))
        throw new Error(formatScultaError(data?.message, 'AI 生成模型失败'))
      }
      const nextId = data.assetId || assetId || `model-${Date.now().toString(36)}`
      const nextCode = String(data.code || code)
      setAssetId(nextId)
      setCode(nextCode)
      if (data.url) setUrl(data.url)
      if (data.meta) setMeta(data.meta)
      setPrompt('')
      setCacheBust((n) => n + 1)
      if (data.url) {
        onSaved?.({
          id: nextId,
          name: name.trim() || '静态模型',
          kind: 'model',
          url: data.url,
          scultaCode: nextCode,
          meta: data.meta,
        })
      }
    } catch (e: any) {
      setError(formatScultaError(e, 'AI 生成模型失败'))
    } finally {
      setGenerating(false)
    }
  }

  const handleCompile = async () => {
    setCompiling(true)
    setError('')
    try {
      const resp = await fetch('/api/sculta/compile', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          projectName,
          assetId: assetId || undefined,
          name,
          code,
          engine: 'auto',
        }),
      })
      const data = await resp.json()
      if (!resp.ok || !data?.ok) {
        throw new Error(data?.message || '编译失败')
      }
      const nextId = data.assetId || assetId || `model-${Date.now().toString(36)}`
      setAssetId(nextId)
      setUrl(data.url || url)
      setMeta(data.meta)
      setCacheBust((n) => n + 1)
      onSaved?.({
        id: nextId,
        name: name.trim() || '静态模型',
        kind: 'model',
        url: data.url || url,
        scultaCode: code,
        meta: data.meta,
      })
    } catch (e: any) {
      // 编译失败时保留上一版 url 与 meta
      setError(e?.message || '编译失败')
    } finally {
      setCompiling(false)
    }
  }

  const previewUrl = url ? `${url}${url.includes('?') ? '&' : '?'}v=${cacheBust}` : ''

  return (
    <div className="flex flex-col gap-3 p-3 rounded border border-white/10 bg-black/20 text-sm">
      <div className="flex items-center justify-between gap-2">
        <input
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="模型名称"
          className="px-2 py-1 rounded bg-black/40 border border-white/15 text-white flex-1"
        />
        <span className="text-xs text-white/60">
          引擎：{meta?.engine || engineStatus?.preferredEngine || '检测中'}
        </span>
        <button
          type="button"
          onClick={handleCompile}
          disabled={compiling || generating}
          className="px-3 py-1 rounded bg-blue-600 hover:bg-blue-500 disabled:opacity-50 text-white text-xs"
        >
          {compiling ? '编译中...' : '编译并保存 .glb'}
        </button>
      </div>

      <div className="flex flex-col gap-2">
        <CapModelSelect
          cap="text"
          caps={['text', 'textPro']}
          label="建模模型"
          settings={settings}
          value={modelKey}
          onChange={setModelKey}
          storageKey={SCULTA_MODEL_STORAGE_KEY}
          compact
          disabled={generating || compiling}
        />
        <div className="flex items-center gap-2">
          <input
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
                e.preventDefault()
                void handleGenerate()
              }
            }}
            placeholder="输入中文建模描述，AI 生成或增量修改 Sculta 代码…"
            className="px-2 py-1 rounded bg-black/40 border border-white/15 text-white flex-1 text-xs"
            disabled={generating || compiling}
          />
          <button
            type="button"
            onClick={() => void handleGenerate()}
            disabled={generating || compiling || !prompt.trim()}
            className="px-3 py-1 rounded bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white text-xs"
          >
            {generating ? '生成中...' : 'AI 生成'}
          </button>
        </div>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
        <textarea
          value={code}
          onChange={(e) => setCode(e.target.value)}
          rows={10}
          spellCheck={false}
          className="font-mono text-xs p-2 rounded bg-black/50 border border-white/15 text-emerald-200 resize-y"
          placeholder="输入 Sculta-Pipe 建模代码..."
        />
        <div className="flex flex-col gap-2">
          <ScultaModelPreview url={previewUrl} width={360} height={220} />
          {meta && (
            <div className="text-xs text-white/70 space-y-1">
              <div>
                尺寸（米）：{meta.bbox.size.join(' × ')} | 中心：{meta.center.join(', ')}
              </div>
              <div>
                部件（{meta.parts.length}）：{meta.parts.map((p) => p.name).join('、') || '无'}
              </div>
              <div className="text-white/40">hash: {meta.codeHash}</div>
            </div>
          )}
        </div>
      </div>

      {error && (
        <div className="text-xs text-red-300 bg-red-950/50 border border-red-500/30 rounded px-2 py-1.5">
          {error}（已保留上一版有效模型）
        </div>
      )}
    </div>
  )
}
