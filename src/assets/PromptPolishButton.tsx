import { useState } from 'react'
import { Loader2, RotateCcw, Sparkles } from 'lucide-react'
import { composeSkillPrompt, type ComposeSkillPromptKind } from '../skills/api'
import './promptPolishButton.css'

export type PromptPolishButtonProps = {
  kind: ComposeSkillPromptKind
  value: string
  onApply: (nextPrompt: string) => void
  skillId?: string
  modelKey?: string
  context?: string
  appearance?: string
  referenceImageUrl?: string
  disabled?: boolean
}

/**
 * 方案 1 · 描述框内置「✨ AI 润色」明盒扩写微按钮
 * - 绝对定位在 textarea 容器右下角
 * - 调用 POST /api/skills/compose-prompt（走统一 billing guard，有原图且模型支持 vision 时自动看图润色）
 * - 润色后直接回填输入框，并支持一键撤销
 */
export function PromptPolishButton({
  kind,
  value,
  onApply,
  skillId,
  modelKey,
  context,
  appearance,
  referenceImageUrl,
  disabled = false,
}: PromptPolishButtonProps) {
  const [busy, setBusy] = useState(false)
  const [prevValue, setPrevValue] = useState<string | null>(null)
  const [err, setErr] = useState('')

  const handlePolish = async () => {
    const src = value.trim()
    if (!src || busy || disabled) return
    setBusy(true)
    setErr('')
    try {
      const res = await composeSkillPrompt({
        kind,
        prompt: src,
        ...(skillId ? { skillId } : {}),
        ...(modelKey ? { modelKey } : {}),
        ...(context ? { context } : {}),
        ...(appearance ? { appearance } : {}),
        ...(referenceImageUrl ? { referenceImageUrl } : {}),
      })
      setPrevValue(value)
      onApply(res.prompt.trim())
    } catch (e: unknown) {
      setErr(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }

  const handleUndo = () => {
    if (prevValue === null) return
    onApply(prevValue)
    setPrevValue(null)
    setErr('')
  }

  return (
    <div className="ppb-anchor" data-prompt-polish-anchor>
      {err ? (
        <span className="ppb-err" title={err}>
          {err}
        </span>
      ) : null}
      {prevValue !== null && !busy ? (
        <button
          type="button"
          className="ppb-btn ppb-undo"
          onClick={handleUndo}
          title="撤销刚才的 AI 润色"
          data-prompt-polish-undo
        >
          <RotateCcw size={11} aria-hidden="true" />
          撤销
        </button>
      ) : null}
      <button
        type="button"
        className={`ppb-btn${busy ? ' is-busy' : ''}`}
        disabled={disabled || busy || !value.trim()}
        onClick={handlePolish}
        title={
          referenceImageUrl
            ? '调用当前文本模型（支持识图时自动带原图）将描述扩写为专业 Prompt 并回填'
            : '调用当前文本模型将描述扩写为专业 Prompt 并回填'
        }
        data-prompt-polish-btn
      >
        {busy ? (
          <>
            <Loader2 size={11} className="ppb-spin" aria-hidden="true" />
            润色中…
          </>
        ) : (
          <>
            <Sparkles size={11} aria-hidden="true" />
            ✨ AI 润色
          </>
        )}
      </button>
    </div>
  )
}
