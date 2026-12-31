import { useEffect, useMemo, useState } from 'react'
import { Check, RefreshCw, Sparkles, Star, UserRound, X } from 'lucide-react'
import type { AppSettings } from '../api'
import type { ImageResolution } from '../pricing'
import type { CharacterSheet } from '../characters'
import { ImageResolutionSelect } from '../ImageResolutionSelect'
import { SkillSelect } from '../SkillSelect'
import {
  defaultTryOnScopeForCategory,
  runCostumeTryOn,
  saveCharacterOutfitLook,
  TRYON_POSE_OPTIONS,
  TRYON_SCOPE_OPTIONS,
  type CostumeAssetItem,
  type TryOnPoseMode,
  type TryOnScope,
} from './costumeApi'

export type CostumeTryOnModalProps = {
  open: boolean
  projectId: string
  costume: CostumeAssetItem | null
  characters: CharacterSheet[]
  settings: AppSettings | null
  modelKey: string
  onClose: () => void
  onAssetUpdated: (asset: CostumeAssetItem) => void
  onCharacterOutfitSaved?: (charId: string, outfit: { id: string; name: string; imageUrl: string }) => void
}

export default function CostumeTryOnModal({
  open,
  projectId,
  costume,
  characters,
  settings,
  modelKey,
  onClose,
  onAssetUpdated,
  onCharacterOutfitSaved,
}: CostumeTryOnModalProps) {
  const [selectedCharId, setSelectedCharId] = useState<string>('')
  const [scope, setScope] = useState<TryOnScope>('full')
  const [poseMode, setPoseMode] = useState<TryOnPoseMode>('keep_pose')
  const [resolution, setResolution] = useState<ImageResolution>('2K')
  const [skillId, setSkillId] = useState<string>('costume-vton-styling')
  const [running, setRunning] = useState(false)
  const [saving, setSaving] = useState(false)
  const [savedOk, setSavedOk] = useState(false)
  const [resultUrl, setResultUrl] = useState<string>('')
  const [error, setError] = useState<string>('')

  useEffect(() => {
    if (!open || !costume) return
    setScope(defaultTryOnScopeForCategory(costume.category))
    setPoseMode('keep_pose')
    setSkillId('costume-vton-styling')
    setError('')
    setSavedOk(false)
    const firstWithImage = characters.find((c) => c.image) || characters[0]
    setSelectedCharId((prev) =>
      prev && characters.some((c) => c.id === prev) ? prev : firstWithImage?.id || '',
    )
    const latest = costume.tryOnRecords?.[0]
    setResultUrl(latest?.imageUrl || '')
  }, [open, costume, characters])

  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, onClose])

  const selectedChar = useMemo(
    () => characters.find((c) => c.id === selectedCharId) || null,
    [characters, selectedCharId],
  )

  if (!open || !costume) return null

  const handleRunTryOn = async () => {
    if (!selectedChar) {
      setError('请先选择一位项目角色')
      return
    }
    if (!selectedChar.image) {
      setError(`角色「${selectedChar.name}」尚未生成参考锚点图，请先在角色库出图`)
      return
    }
    setRunning(true)
    setError('')
    setSavedOk(false)
    try {
      const res = await runCostumeTryOn(projectId, costume.id, {
        characterId: selectedChar.id,
        characterImageUrl: selectedChar.image,
        scope,
        poseMode,
        modelKey,
        resolution,
        skillId,
      })
      setResultUrl(res.imageUrl)
      if (res.asset) onAssetUpdated(res.asset)
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setRunning(false)
    }
  }

  const handleSaveOutfit = async () => {
    if (!selectedChar || !resultUrl) return
    setSaving(true)
    setError('')
    try {
      const { outfit } = await saveCharacterOutfitLook(projectId, selectedChar.id, {
        name: `${costume.name}`,
        costumeId: costume.id,
        imageUrl: resultUrl,
        scope,
      })
      setSavedOk(true)
      onCharacterOutfitSaved?.(selectedChar.id, outfit)
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setSaving(false)
    }
  }

  const scopeLabel = TRYON_SCOPE_OPTIONS.find((s) => s.id === scope)?.label || scope

  return (
    <div
      className="cst-tryon-mask"
      role="dialog"
      aria-modal="true"
      aria-label="角色虚拟试穿"
      data-costume-tryon-modal
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <div className="cst-tryon-modal">
        {/* 左栏：角色快选 & 极简配置 */}
        <aside className="cst-tryon-left">
          <div className="cst-tryon-sec-title">1. 选择试穿角色</div>
          <div className="cst-char-list">
            {characters.length === 0 ? (
              <div className="cst-card-sub">当前项目暂无角色，请先在角色库创建</div>
            ) : (
              characters.map((ch) => {
                const on = ch.id === selectedCharId
                return (
                  <button
                    key={ch.id}
                    type="button"
                    className={`cst-char-item${on ? ' is-on' : ''}`}
                    onClick={() => {
                      setSelectedCharId(ch.id)
                      setSavedOk(false)
                    }}
                  >
                    {ch.image ? (
                      <img className="cst-char-avatar" src={ch.image} alt={ch.name} />
                    ) : (
                      <span className="cst-char-avatar" style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center' }}>
                        <UserRound size={14} />
                      </span>
                    )}
                    <span className="cst-card-name">{ch.name || ch.id}</span>
                  </button>
                )
              })
            )}
          </div>

          <div className="cst-tryon-sec-title">2. 替换范围</div>
          <div className="cst-pills">
            {TRYON_SCOPE_OPTIONS.map((opt) => (
              <button
                key={opt.id}
                type="button"
                className={`cst-pill${scope === opt.id ? ' is-on' : ''}`}
                onClick={() => setScope(opt.id)}
              >
                {opt.label}
              </button>
            ))}
          </div>

          <div className="cst-tryon-sec-title">3. 站姿与画幅</div>
          <div className="cst-pills">
            {TRYON_POSE_OPTIONS.map((opt) => (
              <button
                key={opt.id}
                type="button"
                className={`cst-pill${poseMode === opt.id ? ' is-on' : ''}`}
                onClick={() => setPoseMode(opt.id)}
              >
                {opt.label}
              </button>
            ))}
          </div>

          <div className="cst-tryon-sec-title">4. 试穿技能与规格</div>
          <SkillSelect
            kind="costume"
            value={skillId}
            onChange={setSkillId}
            label=""
            compact
            ariaLabel="选择试穿技能"
          />
          <ImageResolutionSelect
            value={resolution}
            onChange={setResolution}
            settings={settings}
            modelKey={modelKey}
            compact
          />

          <button
            type="button"
            className="cst-primary-btn"
            style={{ width: '100%', justifyContent: 'center', marginTop: 'auto' }}
            disabled={running || !selectedChar}
            onClick={handleRunTryOn}
            data-costume-tryon-submit
          >
            <Sparkles size={14} />
            {running ? '正在生成试穿…' : '生成试穿'}
          </button>
        </aside>

        {/* 右栏：上身试穿对比与沉淀 */}
        <section className="cst-tryon-right">
          <header className="cst-tryon-head">
            <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
              <span className="cst-title">角色虚拟试穿 · {costume.name}</span>
              <span className="cst-id-lock-badge">
                <span className="cst-id-lock-dot" />
                面部身份已锁定
              </span>
            </div>
            <button type="button" className="cst-ghost-btn" onClick={onClose} aria-label="关闭">
              <X size={14} />
            </button>
          </header>

          {error ? (
            <div style={{ padding: '10px 16px 0' }}>
              <div className="cst-error">{error}</div>
            </div>
          ) : null}

          <div className="cst-tryon-stage">
            <div className="cst-tryon-pane">
              <span className="cst-format-badge">原角色锚点</span>
              {selectedChar?.image ? (
                <img src={selectedChar.image} alt={selectedChar.name} />
              ) : (
                <div className="cst-card-placeholder">
                  <UserRound size={22} />
                  <span>请选择带参考图的角色</span>
                </div>
              )}
            </div>
            <div className="cst-tryon-pane">
              <span className="cst-format-badge">上身试穿预览</span>
              {resultUrl ? (
                <img src={resultUrl} alt="试穿结果" />
              ) : (
                <div className="cst-card-placeholder">
                  <Sparkles size={22} />
                  <span>点击左下角「生成试穿」查看上身效果</span>
                </div>
              )}
            </div>
          </div>

          <footer className="cst-tryon-foot">
            <div className="cst-card-sub">
              {selectedChar?.name || '未选角色'} · {scopeLabel} · {costume.name}
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <button
                type="button"
                className="cst-ghost-btn"
                disabled={running || !selectedChar}
                onClick={handleRunTryOn}
              >
                <RefreshCw size={13} />
                重新试穿
              </button>
              <button
                type="button"
                className="cst-primary-btn"
                disabled={!resultUrl || !selectedChar || saving}
                onClick={handleSaveOutfit}
                data-costume-save-outfit
              >
                {savedOk ? <Check size={14} /> : <Star size={14} />}
                {savedOk ? '已保存为角色换装造型' : saving ? '保存中…' : '保存为角色换装造型'}
              </button>
            </div>
          </footer>
        </section>
      </div>
    </div>
  )
}
