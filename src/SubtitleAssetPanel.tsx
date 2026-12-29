import { useCallback, useMemo, useState } from 'react'
import './audioSubtitlePolish.css'
import { callText } from './api'
import {
  isValidSubtitleSrt,
  normalizeSrtFromLlm,
  subtitleCardHasExportableSrt,
  subtitleLlmSrtSystemPrompt,
  subtitleLlmStandaloneSrtSystemPrompt,
  subtitleLlmStandaloneUserPrompt,
  subtitleLlmUserPrompt,
} from './subtitleCard'
import { resolveTextModelKey, textModelReady } from './assetCardGeneration'
import type { AssetNodeType } from './data'
import type { AppSettings, Cap } from './api'
import type { ShotNodeType } from './data'
import { CapModelSelect } from './ModelSelect'
import { resolveShotsFromSourceIds, type ShotPromptField } from './assetShotPromptRef'

export default function SubtitleAssetPanel({
  node,
  onClose,
  patch,
  onDelete,
  projectName,
  settings,
  pick,
  onPick,
  shotNodes,
}: {
  node: AssetNodeType
  onClose?: () => void
  patch: (id: string, p: Record<string, unknown>) => void
  onDelete: (id: string) => void
  projectName: string
  settings: AppSettings | null
  pick: Partial<Record<Cap, string>>
  onPick: (cap: Cap, key: string) => void
  shotNodes: ShotNodeType[]
}) {
  const d = node.data
  const [exportErr, setExportErr] = useState('')
  const [llmBusy, setLlmBusy] = useState(false)
  const [promptNote, setPromptNote] = useState('')
  const srtBody = String((d as { srtBody?: string }).srtBody ?? '')
  const sourceShotIds = d.sourceShotIds ?? []
  const promptSource = (d.promptSource || 'dialogue') as ShotPromptField

  const set = (p: Record<string, unknown>) => patch(node.id, p)

  const linkedShots = useMemo(
    () => resolveShotsFromSourceIds(shotNodes, sourceShotIds),
    [shotNodes, sourceShotIds],
  )

  const textPickKey = pick.text || pick.textPro || ''

  const downloadSrt = useCallback(
    (body: string) => {
      const srt = body.trim()
      if (!subtitleCardHasExportableSrt(srt)) {
        setExportErr(
          srt
            ? '当前正文缺少有效 SRT 时间轴（如 00:00:00,000 --> 00:00:02,000），请先点击「生成 SRT」自动生成'
            : '没有可导出的 SRT：请先输入内容并点击「生成 SRT」，或粘贴标准 SRT 正文',
        )
        return
      }
      setExportErr('')
      const label = (d.title || 'subtitle').replace(/[^\w\u4e00-\u9fff-]+/g, '_').slice(0, 40)
      const blob = new Blob(['\ufeff', srt], { type: 'text/srt;charset=utf-8' })
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = `${projectName || 'project'}-${label}.srt`
      a.click()
      window.setTimeout(() => URL.revokeObjectURL(url), 1000)
    },
    [d.title, projectName],
  )

  const exportSrt = () => downloadSrt(srtBody)

  const generateSrt = useCallback(async () => {
    const hasLinkedShots = linkedShots.length > 0
    const hasStandaloneInput = Boolean(srtBody.trim() || promptNote.trim())
    if (!hasLinkedShots && !hasStandaloneInput) {
      setExportErr(
        sourceShotIds.length
          ? '已记录分镜引用，但画布上找不到对应分镜卡（可能已删或换了项目）；请先在 SRT 正文输入台词/草稿，或重新从分镜连线到本卡'
          : '请先在 SRT 正文输入台词/草稿（或填写生成说明），或从分镜连线到本卡',
      )
      return
    }
    const models = settings?.models ?? []
    const key = resolveTextModelKey(textPickKey, settings)
    const ready = textModelReady(key, models)
    if (!ready.ok) {
      setExportErr(ready.reason)
      return
    }
    setExportErr('')
    setLlmBusy(true)
    try {
      const system = hasLinkedShots
        ? subtitleLlmSrtSystemPrompt()
        : subtitleLlmStandaloneSrtSystemPrompt()
      const prompt = hasLinkedShots
        ? subtitleLlmUserPrompt(linkedShots, promptSource, promptNote)
        : subtitleLlmStandaloneUserPrompt(srtBody, promptNote)
      const result = await callText({
        system,
        prompt,
        modelKey: ready.entry.key,
        json: false,
      })
      const normalized = normalizeSrtFromLlm(result.text || '')
      if (!isValidSubtitleSrt(normalized)) {
        setExportErr('模型返回的内容不是有效 SRT，请重试或更换模型')
        return
      }
      set({ srtBody: normalized })
    } catch (e) {
      setExportErr((e as Error).message || '文本生成失败')
    } finally {
      setLlmBusy(false)
    }
  }, [linkedShots, sourceShotIds.length, promptSource, promptNote, srtBody, settings, textPickKey, set])

  return (
    <aside className="inspector asp-panel" data-subtitle-asset-panel>
      <header className="panel-head">
        <b>字幕素材卡</b>
        <span className="panel-sid">{node.id.slice(0, 14)}</span>
        {onClose ? (
          <button type="button" className="tr-x" onClick={onClose} title="关闭检查器" aria-label="关闭检查器">
            ×
          </button>
        ) : null}
      </header>

      <label className="asp-row">
        <span className="asp-row-label">标题</span>
        <input value={d.title} onChange={(e) => set({ title: e.target.value })} placeholder="字幕卡标题" />
      </label>

      {/* 核心区：SRT 正文 + 主操作行 */}
      <div className="asp-section">
        <div className="asp-section-head">
          <span className="asp-section-title">SRT 正文</span>
          {linkedShots.length ? (
            <span className="asp-pill asp-pill--ok">已引 {linkedShots.length} 镜</span>
          ) : (
            <span className="asp-pill">独立文本</span>
          )}
        </div>
        <textarea
          className="prompt-box"
          rows={11}
          value={srtBody}
          onChange={(e) => set({ srtBody: e.target.value })}
          placeholder="粘贴台词草稿后点「生成 SRT」，或直接编辑标准 SRT 正文"
          data-subtitle-srt-body
        />
        <div className="asp-action-row">
          <button
            type="button"
            className="gen-go"
            disabled={llmBusy}
            onClick={() => void generateSrt()}
            data-subtitle-generate-srt
          >
            {llmBusy ? '生成中…' : '生成 SRT'}
          </button>
          <button type="button" className="btn-mini ghost" onClick={exportSrt} data-subtitle-export>
            下载 SRT
          </button>
        </div>
        {exportErr ? <p className="st-hint error-text" style={{ margin: 0 }}>{exportErr}</p> : null}
      </div>

      {/* 低频进阶参数默认折叠：模型、引用字段、生成说明 */}
      <details className="asp-fold">
        <summary>
          <span className="asp-fold-summary-main">
            <span>生成与引用设置</span>
            {linkedShots.length ? <span className="asp-pill">{linkedShots.length} 镜</span> : null}
          </span>
        </summary>
        <div className="asp-fold-body">
          <CapModelSelect
            cap="text"
            caps={['text', 'textPro']}
            label="文本模型"
            settings={settings}
            value={textPickKey}
            onChange={(key) => onPick('text', key)}
            compact
          />
          <label className="asp-row">
            <span className="asp-row-label">引用字段</span>
            <select
              value={promptSource}
              onChange={(e) => set({ promptSource: e.target.value as ShotPromptField })}
            >
              <option value="dialogue">台词 dialogue</option>
              <option value="video_prompt">出片提示词</option>
            </select>
          </label>
          <div className="asp-row">
            <span className="asp-row-label">引用分镜</span>
            <span className="st-hint" style={{ margin: 0 }}>
              {linkedShots.length
                ? linkedShots.map((s) => s.no || s.id).join('、')
                : '无（直接按正文/说明生成）'}
            </span>
          </div>
          <label className="field">
            <span>生成说明（可选）</span>
            <textarea
              className="prompt-box"
              rows={2}
              value={promptNote}
              onChange={(e) => setPromptNote(e.target.value)}
              placeholder="目标总时长、风格或断句要求"
            />
          </label>
          <p className="st-hint" style={{ margin: 0 }}>
            不写回镜头台词；整集导出仍使用各镜 dialogue。
          </p>
        </div>
      </details>

      <div className="asp-secondary-bar">
        <span className="st-hint" style={{ margin: 0 }}>素材操作</span>
        <button type="button" className="asp-danger-btn" onClick={() => onDelete(node.id)}>
          删除素材卡
        </button>
      </div>
    </aside>
  )
}