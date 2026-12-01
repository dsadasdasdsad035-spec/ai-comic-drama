import { useEffect, useState } from 'react'
import { Download, Mic, Plus, Trash2, Upload, Volume2 } from 'lucide-react'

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
  toast: (msg: string) => void
}

export default function VoiceLibraryTab({ projectName, toast }: Props) {
  const [voices, setVoices] = useState<ProjectVoice[]>([])
  const [name, setName] = useState('')
  const [prompt, setPrompt] = useState('')
  const [sampleText, setSampleText] = useState('你好，这是固定音色参考样本。')
  const [model, setModel] = useState('speech-02-hd')
  const [voiceId, setVoiceId] = useState('male-qn-qingse')
  const [dataUrl, setDataUrl] = useState('')
  const [generatedUrl, setGeneratedUrl] = useState('')
  const [generating, setGenerating] = useState(false)
  const [saving, setSaving] = useState(false)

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
          model,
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

        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
          <label style={{ fontSize: 12, color: 'var(--muted)' }}>
            TTS 模型
            <select value={model} onChange={(e) => setModel(e.target.value)} style={{ width: '100%', marginTop: 4 }}>
              <option value="speech-02-hd">MiniMax speech-02-hd</option>
              <option value="speech-02-turbo">MiniMax speech-02-turbo</option>
              <option value="speech-01-hd">MiniMax speech-01-hd</option>
            </select>
          </label>
          <label style={{ fontSize: 12, color: 'var(--muted)' }}>
            基础音色
            <select value={voiceId} onChange={(e) => setVoiceId(e.target.value)} style={{ width: '100%', marginTop: 4 }}>
              <option value="male-qn-qingse">青涩青年男声</option>
              <option value="cute_boy">小朋友（童声）</option>
              <option value="female-yujie">30岁成熟女性</option>
              <option value="female-shaonv">元气少女</option>
            </select>
          </label>
        </div>

        <label style={{ fontSize: 12, color: 'var(--muted)' }}>
          试听台词
          <input
            type="text"
            value={sampleText}
            onChange={(e) => setSampleText(e.target.value)}
            style={{ width: '100%', marginTop: 4 }}
          />
        </label>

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
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(240px, 1fr))', gap: 10 }}>
            {voices.map((v) => (
              <div key={v.id} style={{ border: '1px solid var(--line)', borderRadius: 8, padding: 10, display: 'flex', flexDirection: 'column', gap: 6 }}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontWeight: 600, fontSize: 13 }}>
                    <Volume2 size={14} />
                    <span>{v.name}</span>
                  </div>
                  <button
                    type="button"
                    className="btn-ghost"
                    title="删除音色"
                    onClick={() => void handleDelete(v.id)}
                    style={{ padding: '2px 6px', fontSize: 12 }}
                  >
                    <Trash2 size={13} />
                  </button>
                </div>
                {v.prompt ? <div style={{ fontSize: 12, color: 'var(--muted)' }}>{v.prompt}</div> : null}
                {v.sampleUrl ? <audio src={v.sampleUrl} controls style={{ width: '100%', height: 32 }} /> : null}
                {v.sampleUrl ? (
                  <div style={{ display: 'flex', gap: 6, alignItems: 'center', marginTop: 2 }}>
                    <select
                      defaultValue="mp3"
                      id={`fmt-${v.id}`}
                      style={{ fontSize: 12, padding: '2px 6px' }}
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
                      style={{ fontSize: 12, padding: '2px 8px', display: 'inline-flex', alignItems: 'center', gap: 4 }}
                    >
                      <Download size={12} />
                      <span>导出下载</span>
                    </button>
                  </div>
                ) : null}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}
