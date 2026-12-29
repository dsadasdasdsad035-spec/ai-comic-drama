import { useEffect, useMemo, useRef, useState } from 'react'
import { ChevronDown, ChevronRight, Download, Mic, Pause, Play, Plus, Trash2, Upload, Volume2 } from 'lucide-react'
import { listVoicesCached, type AppSettings, type VoiceOption } from '../api'
import { CapModelSelect, readStoredModelKey } from '../ModelSelect'

const VOICE_LIBRARY_MODEL_STORAGE_KEY = 'sb-model-voice-library'

const FALLBACK_VOICES: VoiceOption[] = [
  { id: 'male-qn-qingse', label: '青涩青年男声' },
  { id: 'cute_boy', label: '小朋友（童声）' },
  { id: 'female-yujie', label: '30岁成熟女性' },
  { id: 'female-shaonv', label: '元气少女' },
]

export type ProjectVoice = {
  id: string
  name: string
  prompt: string
  sampleText?: string
  sampleUrl: string
  createdAt: string
}

type Props = {
  projectName: string
  settings?: AppSettings | null
  toast: (msg: string) => void
}

export default function VoiceLibraryTab({ projectName, settings = null, toast }: Props) {
  const [voices, setVoices] = useState<ProjectVoice[]>([])
  const [name, setName] = useState('')
  const [prompt, setPrompt] = useState('')
  const [sampleText, setSampleText] = useState('你好，这是固定音色参考样本。')
  const [modelKey, setModelKey] = useState(() => readStoredModelKey(VOICE_LIBRARY_MODEL_STORAGE_KEY))
  const [voiceOptions, setVoiceOptions] = useState<VoiceOption[]>(FALLBACK_VOICES)
  const [voiceId, setVoiceId] = useState('male-qn-qingse')
  const [dataUrl, setDataUrl] = useState('')
  const [generatedUrl, setGeneratedUrl] = useState('')
  const [generating, setGenerating] = useState(false)
  const [saving, setSaving] = useState(false)
  const [createAdvOpen, setCreateAdvOpen] = useState(false)
  const [expandedId, setExpandedId] = useState<string>('')
  const [playingId, setPlayingId] = useState<string>('')
  const audioRef = useRef<HTMLAudioElement | null>(null)

  const togglePlayVoice = (v: ProjectVoice) => {
    if (!v.sampleUrl) return
    if (playingId === v.id) {
      audioRef.current?.pause()
      setPlayingId('')
      return
    }
    if (audioRef.current) {
      audioRef.current.pause()
    }
    const audio = new Audio(v.sampleUrl)
    audioRef.current = audio
    setPlayingId(v.id)
    audio.onended = () => setPlayingId((cur) => (cur === v.id ? '' : cur))
    audio.onerror = () => setPlayingId((cur) => (cur === v.id ? '' : cur))
    void audio.play().catch(() => setPlayingId(''))
  }

  useEffect(() => {
    return () => {
      audioRef.current?.pause()
    }
  }, [])

  const effectiveAudioKey = useMemo(
    () => modelKey || settings?.defaults?.audio || '',
    [modelKey, settings?.defaults?.audio],
  )

  useEffect(() => {
    let alive = true
    if (!effectiveAudioKey) {
      setVoiceOptions(FALLBACK_VOICES)
      return () => {
        alive = false
      }
    }
    listVoicesCached(effectiveAudioKey)
      .then((res) => {
        if (!alive) return
        const list = Array.isArray(res.voices) && res.voices.length > 0 ? res.voices : FALLBACK_VOICES
        setVoiceOptions(list)
        if (!list.some((v) => v.id === voiceId)) {
          setVoiceId(list[0].id)
        }
      })
      .catch(() => {
        if (alive) setVoiceOptions(FALLBACK_VOICES)
      })
    return () => {
      alive = false
    }
  }, [effectiveAudioKey])

  const loadVoices = () => {
    if (!projectName) return
    fetch(`/api/voice-library?name=${encodeURIComponent(projectName)}`)
      .then((r) => r.json())
      .then((j) => {
        if (j?.ok && Array.isArray(j.voices)) setVoices(j.voices)
      })
      .catch(() => {})
  }

  useEffect(() => {
    loadVoices()
  }, [projectName])

  const handleFile = (file: File | undefined) => {
    if (!file) return
    const reader = new FileReader()
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        setDataUrl(reader.result)
        if (!name.trim()) setName(file.name.replace(/\.[^.]+$/, ''))
        toast(`已加载干声：${file.name}`)
      }
    }
    reader.readAsDataURL(file)
  }

  const handleGenerate = async () => {
    if (!projectName) {
      toast('请先选择项目')
      return
    }
    setGenerating(true)
    try {
      const r = await fetch('/api/voice-library/generate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          projectName,
          modelKey: modelKey || undefined,
          voiceId,
          prompt: prompt.trim(),
          sampleText: sampleText.trim() || '你好，这是固定音色参考样本。',
        }),
      })
      const j = await r.json()
      if (!j.ok) {
        toast(j.message || '模型生成失败')
      } else {
        setGeneratedUrl(String(j.sampleUrl || ''))
        setDataUrl('')
        toast('已生成试听音频，可试听或重新生成')
      }
    } catch (e: unknown) {
      toast(e instanceof Error ? e.message : String(e))
    } finally {
      setGenerating(false)
    }
  }

  const handleDelete = async (id: string) => {
    if (!projectName || !id) return
    try {
      const r = await fetch('/api/voice-library/delete', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ projectName, id }),
      })
      const j = await r.json()
      if (!j.ok) {
        toast(j.message || '删除音色失败')
      } else {
        setVoices(Array.isArray(j.voices) ? j.voices : [])
        toast('已删除音色')
      }
    } catch (e: unknown) {
      toast(e instanceof Error ? e.message : String(e))
    }
  }

  const handleSave = async () => {
    if (!projectName) {
      toast('请先选择项目')
      return
    }
    if (!name.trim()) {
      toast('请输入音色名称')
      return
    }
    setSaving(true)
    try {
      const r = await fetch('/api/voice-library/save', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          projectName,
          name: name.trim(),
          prompt: prompt.trim(),
          sampleText: sampleText.trim(),
          dataUrl,
          sampleUrl: generatedUrl,
        }),
      })
      const j = await r.json()
      if (!j.ok) {
        toast(j.message || '保存音色失败')
      } else {
        setVoices(Array.isArray(j.voices) ? j.voices : [])
        setName('')
        setPrompt('')
        setDataUrl('')
        setGeneratedUrl('')
        toast('已保存到项目音色库')
      }
    } catch (e: unknown) {
      toast(e instanceof Error ? e.message : String(e))
    } finally {
      setSaving(false)
    }
  }

  return (
    <div style={{ display: 'grid', gridTemplateColumns: '340px 1fr', gap: 16, alignItems: 'start', padding: '4px 0' }}>
      <div className="card" style={{ padding: 14, display: 'flex', flexDirection: 'column', gap: 10 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontWeight: 600 }}>
          <Mic size={16} />
          <span>新建固定音色</span>
        </div>

        <label style={{ fontSize: 12, color: 'var(--muted)' }}>
          音色名称
          <input
            type="text"
            placeholder="例如：沉稳男主 / 元气少女"
            value={name}
            onChange={(e) => setName(e.target.value)}
            style={{ width: '100%', marginTop: 4 }}
          />
        </label>

        <CapModelSelect
          cap="voice"
          label="TTS 模型"
          settings={settings}
          value={modelKey}
          onChange={setModelKey}
          storageKey={VOICE_LIBRARY_MODEL_STORAGE_KEY}
        />

        <label style={{ fontSize: 12, color: 'var(--muted)' }}>
          基础音色
          <select value={voiceId} onChange={(e) => setVoiceId(e.target.value)} style={{ width: '100%', marginTop: 4 }}>
            {voiceOptions.map((v) => (
              <option key={v.id} value={v.id}>
                {v.label || v.id}
              </option>
            ))}
          </select>
        </label>

        <button
          type="button"
          className="btn-ghost"
          onClick={() => setCreateAdvOpen((o) => !o)}
          style={{
            height: 28,
            padding: '0 8px',
            fontSize: 12,
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            color: 'var(--text-2)',
          }}
        >
          <span>调参（音色描述 / 试听台词）</span>
          {createAdvOpen ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
        </button>

        {createAdvOpen ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8, padding: '6px 8px', background: 'var(--bg-2)', borderRadius: 7, border: '1px solid var(--line)' }}>
            <label style={{ fontSize: 12, color: 'var(--muted)' }}>
              音色描述（供大模型参考）
              <textarea
                rows={2}
                placeholder="例如：低沉沙哑的中年男性，语速沉稳，带轻微磁性"
                value={prompt}
                onChange={(e) => setPrompt(e.target.value)}
                style={{ width: '100%', marginTop: 4 }}
              />
            </label>

            <label style={{ fontSize: 12, color: 'var(--muted)' }}>
              试听台词
              <input
                type="text"
                value={sampleText}
                onChange={(e) => setSampleText(e.target.value)}
                style={{ width: '100%', marginTop: 4 }}
              />
            </label>
          </div>
        ) : null}

        <div style={{ display: 'flex', gap: 8 }}>
          <button
            type="button"
            className="btn-ghost"
            disabled={generating}
            onClick={() => void handleGenerate()}
            style={{ flex: 1, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 6 }}
          >
            <Volume2 size={14} />
            <span>{generating ? '生成中…' : generatedUrl ? '重新生成' : '调用模型生成'}</span>
          </button>
          <label className="btn-ghost" style={{ flex: 1, cursor: 'pointer', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 6 }}>
            <Upload size={14} />
            <span>{dataUrl ? '已选干声' : '上传干声'}</span>
            <input type="file" accept="audio/*" hidden onChange={(e) => handleFile(e.target.files?.[0])} />
          </label>
        </div>

        {generatedUrl ? <audio src={generatedUrl} controls style={{ width: '100%', height: 32 }} /> : null}

        <button
          type="button"
          className="btn-primary"
          disabled={saving}
          onClick={() => void handleSave()}
          style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 6 }}
        >
          <Plus size={14} />
          <span>{saving ? '保存中…' : '保存到音色库'}</span>
        </button>
      </div>

      <div className="card" style={{ padding: 14, display: 'flex', flexDirection: 'column', gap: 12 }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
          <span style={{ fontWeight: 600 }}>项目音色库</span>
          <span style={{ fontSize: 12, color: 'var(--muted)' }}>{voices.length} 个音色</span>
        </div>

        {!voices.length ? (
          <div style={{ padding: '40px 0', textAlign: 'center', color: 'var(--muted)', fontSize: 13 }}>
            暂无固定音色，请在左侧创建或上传干声。
          </div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            {voices.map((v) => {
              const isPlaying = playingId === v.id
              const isOpen = expandedId === v.id
              return (
                <div
                  key={v.id}
                  style={{
                    border: '1px solid var(--line)',
                    borderRadius: 8,
                    background: 'var(--bg-2)',
                    overflow: 'hidden',
                  }}
                >
                  <div
                    style={{
                      minHeight: 52,
                      padding: '6px 10px',
                      display: 'flex',
                      alignItems: 'center',
                      gap: 10,
                    }}
                  >
                    <button
                      type="button"
                      disabled={!v.sampleUrl}
                      onClick={() => togglePlayVoice(v)}
                      title={isPlaying ? '暂停试听' : '试听音色'}
                      style={{
                        width: 28,
                        height: 28,
                        borderRadius: '999px',
                        border: '1px solid var(--line-2)',
                        background: isPlaying ? 'var(--accent)' : 'var(--panel)',
                        color: isPlaying ? 'var(--accent-ink)' : 'var(--text)',
                        display: 'inline-flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        flexShrink: 0,
                        cursor: v.sampleUrl ? 'pointer' : 'not-allowed',
                      }}
                    >
                      {isPlaying ? <Pause size={12} /> : <Play size={12} />}
                    </button>

                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontWeight: 600, fontSize: 13, color: 'var(--text)' }}>
                        <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{v.name}</span>
                      </div>
                      {v.prompt ? (
                        <div style={{ fontSize: 11.5, color: 'var(--muted)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                          {v.prompt}
                        </div>
                      ) : null}
                    </div>

                    <button
                      type="button"
                      className="btn-ghost"
                      onClick={() => setExpandedId((cur) => (cur === v.id ? '' : v.id))}
                      style={{ height: 24, padding: '0 8px', fontSize: 11.5, display: 'inline-flex', alignItems: 'center', gap: 3, flexShrink: 0 }}
                    >
                      <span>调参</span>
                      {isOpen ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
                    </button>

                    <button
                      type="button"
                      className="btn-ghost"
                      title="删除音色"
                      onClick={() => void handleDelete(v.id)}
                      style={{ width: 24, height: 24, padding: 0, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}
                    >
                      <Trash2 size={13} />
                    </button>
                  </div>

                  {isOpen ? (
                    <div
                      style={{
                        padding: '8px 10px 10px',
                        borderTop: '1px solid var(--line)',
                        background: 'var(--panel)',
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 8,
                      }}
                    >
                      {v.prompt ? <div style={{ fontSize: 12, color: 'var(--text-2)' }}>{v.prompt}</div> : null}
                      {v.sampleUrl ? <audio src={v.sampleUrl} controls style={{ width: '100%', height: 32 }} /> : null}
                      {v.sampleUrl ? (
                        <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                          <select
                            defaultValue="mp3"
                            id={`fmt-${v.id}`}
                            style={{ fontSize: 12, height: 26, padding: '0 6px' }}
                          >
                            <option value="mp3">MP3</option>
                            <option value="wav">WAV</option>
                            <option value="m4a">M4A</option>
                            <option value="ogg">OGG</option>
                            <option value="flac">FLAC</option>
                          </select>
                          <button
                            type="button"
                            className="btn-ghost"
                            onClick={() => {
                              const sel = document.getElementById(`fmt-${v.id}`) as HTMLSelectElement | null
                              const fmt = sel?.value || 'mp3'
                              window.open(
                                `/api/voice-library/export?name=${encodeURIComponent(projectName)}&id=${encodeURIComponent(v.id)}&format=${encodeURIComponent(fmt)}`,
                                '_blank',
                              )
                            }}
                            style={{ height: 26, fontSize: 12, padding: '0 8px', display: 'inline-flex', alignItems: 'center', gap: 4 }}
                          >
                            <Download size={12} />
                            <span>导出下载</span>
                          </button>
                        </div>
                      ) : null}
                    </div>
                  ) : null}
                </div>
              )
            })}
          </div>
        )}
      </div>
    </div>
  )
}
