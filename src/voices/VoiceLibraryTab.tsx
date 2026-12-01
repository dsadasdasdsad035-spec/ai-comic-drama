import { useEffect, useState } from 'react'
import { Mic, Plus, Upload, Volume2 } from 'lucide-react'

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
  const [dataUrl, setDataUrl] = useState('')
  const [saving, setSaving] = useState(false)

  const loadVoices = () => {
    if (!projectName) return
    fetch(`/api/voices?name=${encodeURIComponent(projectName)}`)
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
      const r = await fetch('/api/voices/save', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          projectName,
          name: name.trim(),
          prompt: prompt.trim(),
          sampleText: sampleText.trim(),
          dataUrl,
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

        <label style={{ fontSize: 12, color: 'var(--muted)' }}>
          试听台词
          <input
            type="text"
            value={sampleText}
            onChange={(e) => setSampleText(e.target.value)}
            style={{ width: '100%', marginTop: 4 }}
          />
        </label>

        <label className="btn-ghost" style={{ cursor: 'pointer', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 6 }}>
          <Upload size={14} />
          <span>{dataUrl ? '已选择本地干声（点击替换）' : '上传参考干声（2-30s）'}</span>
          <input type="file" accept="audio/*" hidden onChange={(e) => handleFile(e.target.files?.[0])} />
        </label>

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
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontWeight: 600, fontSize: 13 }}>
                  <Volume2 size={14} />
                  <span>{v.name}</span>
                </div>
                {v.prompt ? <div style={{ fontSize: 12, color: 'var(--muted)' }}>{v.prompt}</div> : null}
                {v.sampleUrl ? <audio src={v.sampleUrl} controls style={{ width: '100%', height: 32 }} /> : null}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}
