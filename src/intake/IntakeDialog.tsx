/**
 * 导入对话框：上传文件或粘贴文本，先预览再应用。
 *
 * 设计要点：
 * - 零模型路径（JSON / 表格）立即出预览，不调模型；
 * - 只有认不出的自由文本才出现「让模型整理」按钮，且必须人点；
 * - 预览里必须能看出「新增/更新/保留/跳过/系统补了什么」；
 * - 应用永远交给调用方，本组件不写项目。
 */
import { useMemo, useRef, useState } from 'react'
import {
  CapModelSelect,
  hasTextModels,
  readStoredModelKey,
  stageModelKey,
  type StagePick,
} from '../ModelSelect'
import type { AppSettings, ProjectEpisode, ProjectShot } from '../api'
import type { CharacterSheet } from '../characters'
import { buildShotsFromImport } from '../agent/shotDraft'
import { mergePromptDraft } from '../agent/promptDraft'
import { mergeShotsDraft } from '../shotSync'
import { describeDiff, diffShots, type IntakeDiff } from './diff'
import { detectFormat, isTabular, type IntakeFormat } from './format'
import { validateContract } from '../skills/contracts'
import { INTAKE_LABEL, runIntake, type IntakeTarget } from './intakeSkill'
import { rowsFromTable, rowsToShotInputs, shotIdOf } from './rows'
import { intakeNotices } from './notices'
import { resolveRowRefs, type RefIndex } from '../shotRefIndex'
import BundleDialog from './BundleDialog'

type Props = {
  target: IntakeTarget
  projectName: string
  epNo: number
  settings: AppSettings | null
  stagePick: StagePick
  shots: ProjectShot[]
  episodes: ProjectEpisode[]
  chars: Pick<CharacterSheet, 'name' | 'lookEn'>[]
  /** 完整角色卡（资料包分派角色档案时需要合并进现有角色） */
  characterSheets?: CharacterSheet[]
  /** 参考名字索引：参考列按名字解析成节点 id 时要用 */
  refIndex?: RefIndex
  toast: (m: string) => void
  onClose: () => void
  /** 应用结果：调用方负责落库与水合，返回 Promise 时失败会保留对话框 */
  onApply: (result: {
    shots?: ProjectShot[]
    episodes?: ProjectEpisode[]
    characters?: CharacterSheet[]
    summary: string
    counts: Record<string, number>
  }) => void | Promise<void>
}

const MAX_FILE_BYTES = 4 * 1024 * 1024

function readTextFile(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result || ''))
    reader.onerror = () => reject(new Error('读取文件失败'))
    reader.readAsText(file, 'utf-8')
  })
}

export default function IntakeDialog({
  target,
  projectName,
  epNo,
  settings,
  stagePick,
  shots,
  episodes,
  chars,
  characterSheets,
  refIndex,
  toast,
  onClose,
  onApply,
}: Props) {
  const [mode, setMode] = useState<'paste' | 'file'>('paste')
  const [bundleOpen, setBundleOpen] = useState(false)
  const [raw, setRaw] = useState('')
  const [fileName, setFileName] = useState('')
  const [busy, setBusy] = useState(false)
  /** 落库中：禁止重复点击，失败时保留对话框可重试 */
  const [applying, setApplying] = useState(false)
  const [applyError, setApplyError] = useState('')
  const [error, setError] = useState('')
  const [replaceEpisode, setReplaceEpisode] = useState(false)
  /** 模型整理后的契约 JSON；有值就覆盖零模型路径的结果 */
  const [organized, setOrganized] = useState<unknown>(null)
  const [organizedBy, setOrganizedBy] = useState('')
  const fileRef = useRef<HTMLInputElement>(null)

  const format = useMemo(() => detectFormat(raw), [raw])
  const canUseModel = hasTextModels(settings)
  const stage = target === 'shots' ? 'shot' : 'prompt'
  const intakeModelStorageKey = `sb-model-intake-${target}`
  const [pickedModelKey, setPickedModelKey] = useState(() => readStoredModelKey(intakeModelStorageKey))
  const modelKey = pickedModelKey || stageModelKey(settings, stage, stagePick)

  /** 零模型路径：表格直接映射成导入行 */
  const tableResult = useMemo(() => {
    if (target !== 'shots' || !isTabular(format.kind)) return null
    const parsed = rowsFromTable(raw, format.kind as IntakeFormat, { epNo, episodes })
    // 参考列给的是名字，节点 id 只能在画布层解析，所以在这一步补上
    return { ...parsed, rows: resolveRowRefs(parsed.rows, refIndex) }
  }, [target, format, raw, epNo, episodes, refIndex])

  /** 由表格/契约 JSON 得到最终要写入的镜头与差异统计 */
  const plan = useMemo((): {
    shots?: ProjectShot[]
    episodes?: ProjectEpisode[]
    diff?: IntakeDiff
    summary: string
    counts: Record<string, number>
    notices: string[]
    blocked?: string
  } | null => {
    if (!raw.trim() && !organized) return null

    const source = organized ?? (format.kind === 'json' ? format.json : undefined)

    // 分镜表（含纯 prompts-v1 JSON：只更新提示词列）
    if (target === 'shots') {
      if (source) {
        const promptOnly = validateContract('prompts-v1', source)
        if (promptOnly.ok) {
          const j = source as { shots?: { no: string | number; keyframe_prompt?: string; video_prompt?: string }[] }
          const got = Array.isArray(j.shots) ? j.shots : []
          if (!got.length) return null
          const merged = mergePromptDraft(shots, got, epNo, chars, { partial: true })
          return {
            shots: merged.shots,
            summary: `提示词：更新 ${merged.patched} 镜${merged.missing ? ` · ${merged.missing} 镜未匹配` : ''}`,
            counts: { updated: merged.patched, skipped: merged.missing, unresolved: merged.unresolved },
            notices: merged.missing ? [`${merged.missing} 个镜号在当前集找不到，已跳过`] : [],
          }
        }
        const j = source as { shots?: unknown[] }
        const got = Array.isArray(j.shots) ? j.shots : []
        if (got.length === 0) return null
        const built = buildShotsFromImport(got, episodes, epNo)
        const merged = mergeShotsDraft(shots, built.shots, epNo, replaceEpisode ? 'replace' : 'merge')
        const diff = diffShots(shots, built.shots.map((s, i) => ({
          row: i + 1,
          no: String(s.no ?? ''),
          episode: epNo,
          filled: [] as string[],
        })), epNo)
        return {
          shots: merged.shots,
          diff: { ...diff, scenesFallback: built.sceneFallback },
          summary: `E${String(epNo).padStart(2, '0')}：新增 ${merged.added} · 更新 ${merged.updated} · 保留 ${merged.kept}`,
          counts: {
            added: merged.added,
            updated: merged.updated,
            kept: merged.kept,
            sceneFallback: built.sceneFallback,
            filledPerformance: built.filledPerformance,
          },
          notices: intakeNotices({
            filledPerformance: built.filledPerformance,
            filledPerformanceDetail: built.filledPerformanceDetail,
            ...(built.sceneFallback ? { notices: [`${built.sceneFallback} 镜的场次号对不上，已归入第一场`] } : {}),
          }),
        }
      }
      if (tableResult) {
        if (tableResult.error) return { summary: '', counts: {}, notices: [], blocked: tableResult.error }
        if (!tableResult.rows.length) return null
        const built = buildShotsFromImport(rowsToShotInputs(tableResult.rows), episodes, epNo)
        const merged = mergeShotsDraft(shots, built.shots, epNo, replaceEpisode ? 'replace' : 'merge')
        const diff = diffShots(shots, tableResult.rows, epNo, {
          ignoredColumns: tableResult.diff.ignoredColumns,
          scenesFallback: tableResult.diff.scenesFallback,
        })
        return {
          shots: merged.shots,
          diff,
          summary: `E${String(epNo).padStart(2, '0')}：${describeDiff(diff)}`,
          counts: { added: merged.added, updated: merged.updated, kept: merged.kept, skipped: diff.skipped, involved: diff.involved },
          notices: intakeNotices({
            notices: diff.notices,
            defaultsFilled: diff.defaultsFilled,
            filledPerformance: built.filledPerformance,
            filledPerformanceDetail: built.filledPerformanceDetail,
          }),
        }
      }
      return null
    }

    // 提示词
    if (target === 'prompts') {
      if (!source) return null
      const j = source as { shots?: { no: string | number; keyframe_prompt?: string; video_prompt?: string }[] }
      const got = Array.isArray(j.shots) ? j.shots : []
      if (!got.length) return null
      const merged = mergePromptDraft(shots, got, epNo, chars, { partial: true })
      return {
        shots: merged.shots,
        summary: `更新 ${merged.patched} 镜${merged.missing ? ` · ${merged.missing} 镜未匹配` : ''}`,
        counts: { updated: merged.patched, skipped: merged.missing, unresolved: merged.unresolved },
        notices: merged.missing ? [`${merged.missing} 个镜号在当前集找不到，已跳过`] : [],
      }
    }

    return null
  }, [raw, organized, format, target, tableResult, shots, episodes, epNo, chars, replaceEpisode])

  const pickFile = async (file: File | null) => {
    if (!file) return
    if (file.size > MAX_FILE_BYTES) {
      setError(`文件 ${(file.size / 1024 / 1024).toFixed(1)}MB 超过 4MB 上限；更大的内容请粘贴文本`)
      return
    }
    if (!/\.(json|md|markdown|csv|tsv|txt)$/i.test(file.name)) {
      setError('只支持 .json / .md / .csv / .tsv / .txt；docx 与 pdf 请先另存为文本')
      return
    }
    setError('')
    try {
      const text = await readTextFile(file)
      setRaw(text)
      setFileName(file.name)
      setOrganized(null)
      setOrganizedBy('')
      setMode('file')
    } catch (e) {
      setError((e as Error).message)
    }
  }

  const organize = async () => {
    setError('')
    if (!canUseModel) {
      setError('设置页还没有可用的文本模型，无法整理')
      return
    }
    setBusy(true)
    try {
      const r = await runIntake({
        target,
        raw,
        modelKey,
        context: {
          style: '',
          aspect: '16:9',
          epNo,
          episodes: episodes as ProjectEpisode[],
        },
      })
      setOrganized(r.json)
      setOrganizedBy(r.modelLabel)
      toast(`已整理 ${r.chunks} 块，请检查预览后再应用`)
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  const apply = async () => {
    if (!plan || plan.blocked || applying) return
    setApplying(true)
    setApplyError('')
    try {
      // 落库成功才关对话框；失败时画布与项目都不动，留着可以重试
      await onApply({
        shots: plan.shots,
        episodes: plan.episodes,
        summary: plan.summary,
        counts: plan.counts,
      })
      onClose()
    } catch (e) {
      setApplyError((e as Error).message || '写入项目失败')
    } finally {
      setApplying(false)
    }
  }

  const needsModel = format.kind === 'free-text' && !organized
  const blocked = Boolean(plan?.blocked)

  if (bundleOpen) {
    return (
      <BundleDialog
        projectName={projectName}
        epNo={epNo}
        settings={settings}
        stagePick={stagePick}
        shots={shots}
        episodes={episodes}
        characters={characterSheets ?? []}
        refIndex={refIndex}
        toast={toast}
        onClose={() => {
          setBundleOpen(false)
          onClose()
        }}
        onApply={onApply}
      />
    )
  }

  return (
    <div className="mp-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="mp-dialog intake-dialog" role="dialog" aria-modal="true" aria-labelledby="intake-title">
        <header className="mp-head">
          <div>
            <b id="intake-title">导入{INTAKE_LABEL[target]}</b>
            <span>先预览，确认后才写入</span>
          </div>
          <button type="button" className="mp-close" aria-label="关闭" onClick={onClose}>
            ×
          </button>
        </header>

        <div className="intake-body">
          <div className="intake-modes">
            <button type="button" className={mode === 'paste' ? 'on' : ''} onClick={() => setMode('paste')}>
              粘贴文本
            </button>
            <button type="button" className={mode === 'file' ? 'on' : ''} onClick={() => setMode('file')}>
              上传文件
            </button>
            <button
              type="button"
              data-intake-bundle
              onClick={() => setBundleOpen(true)}
              title="导入整个资料包（.zip）：解包后按内容分类，冲突需人工选择"
            >
              资料包 .zip
            </button>
            <CapModelSelect
              cap="text"
              caps={['text', 'textPro']}
              label="整理模型"
              settings={settings}
              value={pickedModelKey}
              onChange={setPickedModelKey}
              storageKey={intakeModelStorageKey}
              className="ms-field"
              compact
            />
            <span className="intake-format" data-intake-format={format.kind}>
              {raw.trim() ? `识别为：${format.reason}` : ''}
              {fileName ? ` · ${fileName}` : ''}
            </span>
          </div>

          {mode === 'paste' ? (
            <textarea
              data-intake-input
              className="intake-text"
              rows={12}
              value={raw}
              onChange={(e) => {
                setRaw(e.target.value)
                setOrganized(null)
                setOrganizedBy('')
              }}
              placeholder={
                target === 'shots'
                  ? '粘贴表格（Markdown / CSV / 从 Excel 复制的制表符分隔），或粘贴镜头契约 JSON'
                  : '粘贴提示词 JSON，或按镜号列出的提示词原文（再点「让模型整理」）'
              }
            />
          ) : (
            <div className="intake-file">
              <button type="button" className="btn" onClick={() => fileRef.current?.click()}>
                选择文件
              </button>
              <span className="st-hint">支持 .json / .md / .csv / .tsv / .txt，单文件 ≤4MB</span>
              <input
                ref={fileRef}
                type="file"
                accept=".json,.md,.markdown,.csv,.tsv,.txt"
                hidden
                onChange={(e) => {
                  void pickFile(e.target.files?.[0] ?? null)
                  e.target.value = ''
                }}
              />
              {raw.trim() ? (
                <pre className="intake-preview-text">{raw.slice(0, 1200)}{raw.length > 1200 ? '\n…' : ''}</pre>
              ) : null}
            </div>
          )}

          {needsModel ? (
            <div className="intake-model-row">
              <span>这段内容需要整理成结构化草稿</span>
              <button type="button" className="btn" disabled={busy || !canUseModel} onClick={() => void organize()}>
                {busy ? '整理中…' : canUseModel ? '让模型整理' : '未配置文本模型'}
              </button>
            </div>
          ) : null}
          {organizedBy ? <div className="st-hint">已由 {organizedBy} 整理，请核对下方预览</div> : null}

          {error ? <div className="gen-error">{error}</div> : null}
          {applyError ? (
            <div className="gen-error" data-intake-apply-error>
              写入失败：{applyError}
            </div>
          ) : null}
          {blocked ? <div className="gen-error">{plan?.blocked}</div> : null}

          {plan && !blocked ? (
            <div className="intake-plan" data-intake-plan>
              <div className="intake-summary">{plan.summary}</div>
              {target === 'shots' ? (
                <label className="intake-replace">
                  <input
                    type="checkbox"
                    checked={replaceEpisode}
                    onChange={(e) => setReplaceEpisode(e.target.checked)}
                  />
                  按此文件替换整集（默认只改文件里出现的镜号；勾选后文件外的镜头会被删除）
                </label>
              ) : null}
              {plan.notices.length ? (
                <ul className="intake-notices">
                  {plan.notices.map((n, i) => (
                    <li key={i}>{n}</li>
                  ))}
                </ul>
              ) : null}
              {target === 'shots' && plan.shots ? (
                <div className="intake-rows">
                  {plan.shots
                    .filter((s) => (Number(s.episode) || 1) === epNo)
                    .slice(0, 12)
                    .map((s) => (
                      <div className="intake-row" key={s.id}>
                        <code>{s.no || shotIdOf(epNo, s.no ?? '')}</code>
                        <span>{s.seconds ?? '—'}s</span>
                        <span>{s.size ?? '—'}</span>
                        <span>{s.move ?? '—'}</span>
                        <em>{String(s.desc ?? '').slice(0, 40)}</em>
                      </div>
                    ))}
                  {plan.shots.filter((s) => (Number(s.episode) || 1) === epNo).length > 12 ? (
                    <div className="st-hint">仅预览前 12 镜</div>
                  ) : null}
                </div>
              ) : null}
            </div>
          ) : null}
        </div>

        <footer className="intake-foot">
          <span className="st-hint">{projectName ? '' : '先选择项目'}</span>
          <div className="spacer" />
          <button type="button" className="btn-ghost" onClick={onClose}>
            取消
          </button>
          <button
            type="button"
            className="btn primary"
            disabled={!plan || blocked || !projectName || applying}
            onClick={() => void apply()}
            data-intake-apply
          >
            {applying ? '写入中…' : '写入项目'}
          </button>
        </footer>
      </div>
    </div>
  )
}
