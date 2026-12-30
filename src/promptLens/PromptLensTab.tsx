import { useState } from 'react'
import type { AppSettings } from '../api'
import ReferenceVideoPanel from './ReferenceVideoPanel'
import VideoEditPanel from './VideoEditPanel'
import AudioAnalyzePanel from './AudioAnalyzePanel'
import SamplesGalleryPanel from './SamplesGalleryPanel'
import './promptLens.css'

type SubTab = 'reference' | 'edit' | 'audio' | 'samples'

type Props = {
  projectName: string
  settings?: AppSettings | null
  toast: (msg: string) => void
}

const SUB_TABS: { id: SubTab; label: string }[] = [
  { id: 'reference', label: '参考视频拆解' },
  { id: 'edit', label: '视频剪辑' },
  { id: 'audio', label: '音频分析' },
  { id: 'samples', label: '提示词案例库' },
]

export default function PromptLensTab({ projectName, settings = null, toast }: Props) {
  const [subTab, setSubTab] = useState<SubTab>('reference')

  return (
    <div className="pl-root">
      <div className="pl-subnav" role="tablist" aria-label="提示词与反推镜子模块">
        {SUB_TABS.map((t) => (
          <button
            key={t.id}
            type="button"
            role="tab"
            aria-selected={subTab === t.id}
            className={`pl-subnav-btn ${subTab === t.id ? 'is-active' : ''}`}
            onClick={() => setSubTab(t.id)}
          >
            {t.label}
          </button>
        ))}
      </div>

      {subTab === 'reference' && (
        <ReferenceVideoPanel projectName={projectName} settings={settings} toast={toast} />
      )}
      {subTab === 'edit' && <VideoEditPanel projectName={projectName} toast={toast} />}
      {subTab === 'audio' && <AudioAnalyzePanel toast={toast} />}
      {subTab === 'samples' && <SamplesGalleryPanel toast={toast} projectName={projectName} />}
    </div>
  )
}
