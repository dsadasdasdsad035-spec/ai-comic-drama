import { useCallback, useEffect, useMemo, useState } from 'react'
import { Shirt, SlidersHorizontal, Sparkles, Trash2, UserCheck } from 'lucide-react'
import type { AppSettings } from '../api'
import type { ImageResolution } from '../pricing'
import type { CharacterSheet } from '../characters'
import { readStoredModelKey, writeStoredModelKey } from '../ModelSelect'
import { readStoredSkillId, SKILL_STORAGE_KEYS } from '../SkillSelect'
import { AssetGenConfigBar } from './AssetGenConfigBar'
import { PromptPolishButton } from './PromptPolishButton'
import { ImageTakesPills, appendImageTake } from './ImageTakesPills'
import { AssetRefineModal, type AssetRefineApplyPayload } from '../assetRefine'
import {
  categoryLabel,
  COSTUME_CATEGORY_OPTIONS,
  COSTUME_FORMAT_OPTIONS,
  COSTUME_STYLE_OPTIONS,
  createOrGenerateCostumeAsset,
  deleteCostumeAsset,
  formatShortLabel,
  listCostumeAssets,
  updateCostumeAsset,
  type CostumeAssetItem,
  type CostumeCategory,
  type CostumeFormat,
} from './costumeApi'
import CostumeTryOnModal from './CostumeTryOnModal'
import './costumeAssets.css'

export type CostumeAssetsPanelProps = {
  projectId: string
  settings: AppSettings | null
  characters: CharacterSheet[]
  onCountChange?: (count: number) => void
  onCharacterOutfitSaved?: (charId: string, outfit: { id: string; name: string; imageUrl: string }) => void
}

export default function CostumeAssetsPanel({
  projectId,
  settings,
  characters,
  onCountChange,
  onCharacterOutfitSaved,
}: CostumeAssetsPanelProps) {
  const [assets, setAssets] = useState<CostumeAssetItem[]>([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')

  // 筛选状态
  const [filterCategory, setFilterCategory] = useState<string>('all')
  const [filterFormat, setFilterFormat] = useState<string>('all')

  // 顶栏生成配置
  const [modelKey, setModelKey] = useState<string>('')
  const [resolution, setResolution] = useState<ImageResolution>('2K')
  const [skillId, setSkillId] = useState<string>(() =>
    readStoredSkillId(SKILL_STORAGE_KEYS.costume, 'costume-concept-sheet'),
  )
  const [textModelKey, setTextModelKey] = useState<string>(() =>
    readStoredModelKey('storyboard-skill-text-model-costume'),
  )
  const handlePickTextModel = useCallback((k: string) => {
    setTextModelKey(k)
    writeStoredModelKey('storyboard-skill-text-model-costume', k)
  }, [])

  // 生成表单抽屉
  const [genOpen, setGenOpen] = useState(false)
  const [genName, setGenName] = useState('')
  const [genCategory, setGenCategory] = useState<CostumeCategory>('outerwear')
  const [genStyle, setGenStyle] = useState<string>('赛博机能')
  const [genFormat, setGenFormat] = useState<CostumeFormat>('ghost_mannequin')
  const [genPrompt, setGenPrompt] = useState('')
  const [generating, setGenerating] = useState(false)

  // 微调 & 试穿弹窗目标
  const [refineTarget, setRefineTarget] = useState<CostumeAssetItem | null>(null)
  const [tryOnTarget, setTryOnTarget] = useState<CostumeAssetItem | null>(null)

  const refresh = useCallback(async () => {
    if (!projectId) return
    setLoading(true)
    setError('')
    try {
      const list = await listCostumeAssets(projectId)
      setAssets(list)
      onCountChange?.(list.length)
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setLoading(false)
    }
  }, [projectId, onCountChange])

  useEffect(() => {
    void refresh()
  }, [refresh])

  const filtered = useMemo(() => {
    return assets.filter((item) => {
      if (filterCategory !== 'all' && item.category !== filterCategory) return false
      if (filterFormat !== 'all' && item.format !== filterFormat) return false
      return true
    })
  }, [assets, filterCategory, filterFormat])

  const handleGenerate = async () => {
    if (!genPrompt.trim()) {
      setError('请先填写服装设计描述提示词')
      return
    }
    setGenerating(true)
    setError('')
    try {
      const created = await createOrGenerateCostumeAsset(projectId, {
        name: genName.trim() || `${genStyle}${categoryLabel(genCategory)}`,
        category: genCategory,
        style: genStyle,
        format: genFormat,
        prompt: genPrompt.trim(),
        skillId,
        modelKey,
        resolution,
        generate: true,
      })
      setAssets((prev) => {
        const next = [created, ...prev]
        onCountChange?.(next.length)
        return next
      })
      setGenName('')
      setGenPrompt('')
      setGenOpen(false)
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setGenerating(false)
    }
  }

  const handleDelete = async (assetId: string) => {
    try {
      await deleteCostumeAsset(projectId, assetId)
      setAssets((prev) => {
        const next = prev.filter((a) => a.id !== assetId)
        onCountChange?.(next.length)
        return next
      })
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : String(e))
    }
  }

  const handleRefineApply = async (payload: AssetRefineApplyPayload) => {
    if (!refineTarget) return
    try {
      const nextTakes = appendImageTake(
        refineTarget.imageUrl,
        refineTarget.imageTakes,
        payload.imageUrl,
      )
      const updated = await updateCostumeAsset(projectId, refineTarget.id, {
        imageUrl: payload.imageUrl,
        tuning: { ...(refineTarget.tuning || {}), imageTakes: nextTakes },
        ...(payload.writeBackSummary && payload.summaryNotes
          ? { prompt: `${refineTarget.prompt}\n[微调] ${payload.summaryNotes}`.trim() }
          : {}),
      })
      setAssets((prev) => prev.map((a) => (a.id === updated.id ? updated : a)))
      setRefineTarget(null)
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : String(e))
    }
  }

  const handleSelectTake = async (item: CostumeAssetItem, url: string) => {
    try {
      const updated = await updateCostumeAsset(projectId, item.id, {
        imageUrl: url,
      })
      setAssets((prev) => prev.map((a) => (a.id === updated.id ? updated : a)))
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : String(e))
    }
  }

  return (
    <div className="cst-root" data-costume-assets-panel>
      {/* 顶部极简控制条 */}
      <div className="cst-topbar">
        <div className="cst-topbar-left">
          <Shirt size={14} aria-hidden="true" />
          <span className="cst-title">服装资产库</span>
          <span className="cst-count">{assets.length} 套</span>
        </div>

        <div className="cst-topbar-right">
          <AssetGenConfigBar
            settings={settings}
            imageCap="image"
            imageModelLabel="生图模型"
            imageModelKey={modelKey}
            onPickImageModel={setModelKey}
            resolution={resolution}
            onResolutionChange={setResolution}
            resolutionStorageKey="storyboard-costume-res"
            skillKind="costume"
            skillId={skillId}
            onSkillChange={setSkillId}
            skillStorageKey={SKILL_STORAGE_KEYS.costume}
            textModelKey={textModelKey}
            onPickTextModel={handlePickTextModel}
            textModelStorageKey="storyboard-skill-text-model-costume"
          />
          <button
            type="button"
            className="cst-primary-btn"
            onClick={() => setGenOpen((v) => !v)}
            data-costume-open-gen
          >
            <Sparkles size={14} />
            生成服装
          </button>
        </div>
      </div>

      {error ? <div className="cst-error">{error}</div> : null}

      {/* 生成服装面板 */}
      {genOpen ? (
        <div className="cst-gen-drawer" data-costume-gen-drawer>
          <div className="cst-gen-row">
            <input
              type="text"
              className="cst-input"
              style={{ width: 200 }}
              value={genName}
              onChange={(e) => setGenName(e.target.value)}
              placeholder="服装名称（如：赛博机能风衣）"
            />
            <select
              className="cst-select"
              value={genCategory}
              onChange={(e) => setGenCategory(e.target.value as CostumeCategory)}
              aria-label="服装品类"
            >
              {COSTUME_CATEGORY_OPTIONS.map((c) => (
                <option key={c.id} value={c.id}>
                  品类：{c.label}
                </option>
              ))}
            </select>
            <select
              className="cst-select"
              value={genStyle}
              onChange={(e) => setGenStyle(e.target.value)}
              aria-label="时代风格"
            >
              {COSTUME_STYLE_OPTIONS.map((s) => (
                <option key={s} value={s}>
                  风格：{s}
                </option>
              ))}
            </select>
            <select
              className="cst-select"
              value={genFormat}
              onChange={(e) => setGenFormat(e.target.value as CostumeFormat)}
              aria-label="展示格式"
            >
              {COSTUME_FORMAT_OPTIONS.map((f) => (
                <option key={f.id} value={f.id}>
                  格式：{f.label}
                </option>
              ))}
            </select>
          </div>
          <div className="ppb-field-wrap">
            <textarea
              className="cst-textarea"
              value={genPrompt}
              onChange={(e) => setGenPrompt(e.target.value)}
              placeholder="描述服装廓形、主辅配色、面料材质与工艺细节（如：暗黑哑光冲锋布长款机能风衣，高立领配银灰压胶拉链与磁吸卡扣）"
            />
            <PromptPolishButton
              kind="costume"
              value={genPrompt}
              onApply={setGenPrompt}
              skillId={skillId}
              modelKey={textModelKey}
              context={[genName, genStyle, categoryLabel(genCategory)].filter(Boolean).join(' · ')}
            />
          </div>
          <div className="cst-gen-row" style={{ justifyContent: 'flex-end' }}>
            <button type="button" className="cst-ghost-btn" onClick={() => setGenOpen(false)}>
              取消
            </button>
            <button
              type="button"
              className="cst-primary-btn"
              disabled={generating || !genPrompt.trim()}
              onClick={handleGenerate}
              data-costume-gen-submit
            >
              <Sparkles size={14} />
              {generating ? '正在生成…' : '立即生成'}
            </button>
          </div>
        </div>
      ) : null}

      {/* 双维筛选流：品类 × 格式 */}
      <div className="cst-filter-bar">
        <div className="cst-pills" role="tablist" aria-label="服装品类筛选">
          <button
            type="button"
            className={`cst-pill${filterCategory === 'all' ? ' is-on' : ''}`}
            onClick={() => setFilterCategory('all')}
          >
            全部
          </button>
          {COSTUME_CATEGORY_OPTIONS.map((c) => (
            <button
              key={c.id}
              type="button"
              className={`cst-pill${filterCategory === c.id ? ' is-on' : ''}`}
              onClick={() => setFilterCategory(c.id)}
            >
              {c.label}
            </button>
          ))}
        </div>

        <div className="cst-pills" role="tablist" aria-label="服装格式筛选">
          <button
            type="button"
            className={`cst-pill${filterFormat === 'all' ? ' is-on' : ''}`}
            onClick={() => setFilterFormat('all')}
          >
            全部格式
          </button>
          {COSTUME_FORMAT_OPTIONS.map((f) => (
            <button
              key={f.id}
              type="button"
              className={`cst-pill${filterFormat === f.id ? ' is-on' : ''}`}
              onClick={() => setFilterFormat(f.id)}
            >
              {f.shortLabel}
            </button>
          ))}
        </div>
      </div>

      {/* 3:4 服装画廊 */}
      {loading && assets.length === 0 ? (
        <div className="cst-empty">正在加载服装资产…</div>
      ) : filtered.length === 0 ? (
        <div className="cst-empty">
          <Shirt size={24} />
          <div>暂无服装资产，点击右上角「生成服装」创建第一套角色戏服</div>
        </div>
      ) : (
        <div className="cst-grid">
          {filtered.map((item) => (
            <article key={item.id} className="costume-card" data-costume-card={item.id}>
              <div className="cst-card-media">
                {item.imageUrl ? (
                  <img src={item.imageUrl} alt={item.name} loading="lazy" />
                ) : (
                  <div className="cst-card-placeholder">
                    <Shirt size={22} />
                    <span>暂无成图</span>
                  </div>
                )}
                <span className="cst-format-badge">{formatShortLabel(item.format)}</span>
                <ImageTakesPills
                  currentUrl={item.imageUrl}
                  takes={item.imageTakes}
                  onSelect={(url) => void handleSelectTake(item, url)}
                />
                <button
                  type="button"
                  className="cst-card-del"
                  title="删除服装"
                  onClick={() => handleDelete(item.id)}
                >
                  <Trash2 size={13} />
                </button>
              </div>
              <div className="cst-card-foot">
                <div className="cst-card-meta">
                  <div className="cst-card-name" title={item.name}>
                    {item.name}
                  </div>
                  <div className="cst-card-sub">
                    {categoryLabel(item.category)} · {item.style} · {item.resolution}
                  </div>
                </div>
                <div className="cst-card-actions">
                  <button
                    type="button"
                    className="cst-ghost-btn"
                    disabled={!item.imageUrl}
                    onClick={() => setRefineTarget(item)}
                    data-costume-refine-btn
                  >
                    <SlidersHorizontal size={13} />
                    微调
                  </button>
                  <button
                    type="button"
                    className="cst-primary-btn"
                    disabled={!item.imageUrl}
                    onClick={() => setTryOnTarget(item)}
                    data-costume-tryon-btn
                  >
                    <UserCheck size={13} />
                    角色试穿
                  </button>
                </div>
              </div>
            </article>
          ))}
        </div>
      )}

      {/* 服装可视化微调弹窗（复用 AssetRefineModal v2.0） */}
      {refineTarget && refineTarget.imageUrl ? (
        <AssetRefineModal
          open={Boolean(refineTarget)}
          design={{
            id: refineTarget.id,
            kind: 'costume',
            name: refineTarget.name,
            summaryCn: refineTarget.prompt,
            promptEn: refineTarget.prompt,
            keywords: [refineTarget.style, categoryLabel(refineTarget.category)],
            refs: [],
            image: refineTarget.imageUrl,
          }}
          projectId={projectId}
          sourceImageUrl={refineTarget.imageUrl}
          settings={settings}
          initialModelKey={modelKey}
          onClose={() => setRefineTarget(null)}
          onApply={handleRefineApply}
        />
      ) : null}

      {/* 角色虚拟试穿预览弹窗 */}
      <CostumeTryOnModal
        open={Boolean(tryOnTarget)}
        projectId={projectId}
        costume={tryOnTarget}
        characters={characters}
        settings={settings}
        modelKey={modelKey}
        onClose={() => setTryOnTarget(null)}
        onAssetUpdated={(updated) => {
          setAssets((prev) => prev.map((a) => (a.id === updated.id ? updated : a)))
          setTryOnTarget(updated)
        }}
        onCharacterOutfitSaved={onCharacterOutfitSaved}
      />
    </div>
  )
}
