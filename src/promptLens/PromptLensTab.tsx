import { useState } from 'react'
import type { AppSettings } from '../api'
import ReferenceVideoPanel from './ReferenceVideoPanel'
import VideoEditPanel from './VideoEditPanel'
import AudioAnalyzePanel from './AudioAnalyzePanel'
import SamplesGalleryPanel from './SamplesGalleryPanel'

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
  { id: 'samples', label: '样例画廊' },
]

export default function PromptLensTab({ projectName, settings = null, toast }: Props) {
  const [subTab, setSubTab] = useState<SubTab>('reference')

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14, padding: '4px 0' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
        {SUB_TABS.map((t) => (
          <button
            key={t.id}
            type="button"
            className={subTab === t.id ? 'btn-primary' : 'btn-ghost'}
            onClick={() => setSubTab(t.id)}
            style={{ fontSize: 13, padding: '6px 12px' }}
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
      {subTab === 'samples' && <SamplesGalleryPanel toast={toast} />}
    </div>
  )
}
