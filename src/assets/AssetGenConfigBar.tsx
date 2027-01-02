import { useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { ChevronDown, SlidersHorizontal, Sparkles } from 'lucide-react'
import type { AppSettings, Cap } from '../api'
import type { ImageResolution, Pricing } from '../pricing'
import {
  CapModelSelect,
  MODEL_PREF_CHANGE_EVENT,
  capModelEntries,
  isLegacyCompletionModel,
  readGlobalModelPref,
  readPreferredModelKey,
  resolveModelAvailability,
  textModelEntries,
  writeStoredModelKey,
} from '../ModelSelect'
import { ImageResolutionSelect } from '../ImageResolutionSelect'
import { SkillSelect, type SkillAssetKind } from '../SkillSelect'
import { listSkillTexts } from '../skills/api'
import './assetGenConfigBar.css'

const IMAGE_CAPS: Cap[] = ['image', 'view']
const TEXT_CAPS: Cap[] = ['text', 'textPro']

let cachedSkillNames: Map<string, string> | null = null
let skillNamesPromise: Promise<Map<string, string>> | null = null

function loadSkillNames(): Promise<Map<string, string>> {
  if (cachedSkillNames) return Promise.resolve(cachedSkillNames)
  if (!skillNamesPromise) {
    skillNamesPromise = listSkillTexts()
      .then((list) => {
        const map = new Map<string, string>()
        for (const s of list) {
          const rec = s as { id: string; title?: string; name?: string }
          map.set(rec.id, (rec.title || rec.name || rec.id).trim())
        }
        cachedSkillNames = map
        return map
      })
      .catch(() => new Map<string, string>())
  }
  return skillNamesPromise
}

function resolveModelDisplayName(
  settings: AppSettings | null,
  modelKey: string | undefined,
  fallbackCap: Cap,
  fallbackLabel: string,
  storageKey?: string,
): string {
  const isText = fallbackCap === 'text' || fallbackCap === 'textPro'
  const models = isText ? textModelEntries(settings) : (settings?.models ?? [])
  const explicitKey = (modelKey || '').trim()
  if (explicitKey) {
    const found = models.find((m) => m.key === explicitKey)
    if (found) return (found.label || found.model || found.key).trim()
    if (!isText) {
      const idx = explicitKey.indexOf(':')
      return idx >= 0 ? explicitKey.slice(idx + 1) : explicitKey
    }
  }
  const prefKey = readPreferredModelKey(fallbackCap, storageKey)
  if (prefKey) {
    const found = models.find((m) => m.key === prefKey)
    if (found && resolveModelAvailability(found, settings)) {
      return (found.label || found.model || found.key).trim()
    }
  }
  const defKey = settings?.defaults?.[fallbackCap] || (isText ? settings?.defaults?.textPro : undefined)
  if (defKey) {
    const found = models.find((m) => m.key === defKey)
    if (found) return (found.label || found.model || found.key).trim()
    const rawFound = (settings?.models ?? []).find((m) => m.key === defKey)
    if (rawFound && (!isText || !isLegacyCompletionModel(rawFound))) {
      return (rawFound.label || rawFound.model || rawFound.key).trim()
    }
  }
  const firstByCap = isText
    ? models[0]
    : models.find((m) => Array.isArray(m.caps) && m.caps.includes(fallbackCap))
  if (firstByCap) return (firstByCap.label || firstByCap.model || firstByCap.key).trim()
  return fallbackLabel
}

export type AssetGenConfigBarProps = {
  settings: AppSettings | null
  /** 生图能力类型：角色为 view，场景/道具/服装为 image */
  imageCap: 'image' | 'view'
  imageModelLabel?: string
  imageModelKey?: string
  onPickImageModel: (key: string) => void
  resolution: ImageResolution
  onResolutionChange: (res: ImageResolution) => void
  resolutionStorageKey?: string
  fallbackPricing?: Pricing
  skillKind: SkillAssetKind
  skillId: string
  onSkillChange: (id: string) => void
  skillStorageKey?: string
  textModelKey?: string
  onPickTextModel: (key: string) => void
  textModelStorageKey?: string
  /** 可选额外说明（如：默认 2 张候选） */
  hint?: string
}

/**
 * 素材库顶栏 v2.0（去套娃高级极简版）：
 * - 顶栏收敛为 1 条无套娃组合摘要胶囊（模型 · 分辨率 | 技能 | 润色模型）
 * - 点击展开 368px 磨砂配置浮层（createPortal 防裁切）
 */
export function AssetGenConfigBar({
  settings,
  imageCap,
  imageModelLabel = '生图模型',
  imageModelKey,
  onPickImageModel,
  resolution,
  onResolutionChange,
  resolutionStorageKey,
  fallbackPricing,
  skillKind,
  skillId,
  onSkillChange,
  skillStorageKey,
  textModelKey,
  onPickTextModel,
  textModelStorageKey,
  hint,
}: AssetGenConfigBarProps) {
  const [open, setOpen] = useState(false)
  const [skillNames, setSkillNames] = useState<Map<string, string>>(
    () => cachedSkillNames ?? new Map(),
  )
  const triggerRef = useRef<HTMLButtonElement | null>(null)
  const popRef = useRef<HTMLDivElement | null>(null)
  const [pos, setPos] = useState<{ top: number; right: number; maxHeight: number } | null>(null)

  useEffect(() => {
    let alive = true
    loadSkillNames().then((map) => {
      if (alive) setSkillNames(map)
    })
    return () => {
      alive = false
    }
  }, [skillId])

  useEffect(() => {
    if (!open) return
    const updatePos = () => {
      const el = triggerRef.current
      if (!el) return
      const rect = el.getBoundingClientRect()
      const vw = window.innerWidth
      const vh = window.innerHeight
      const popWidth = 368
      const desiredRight = Math.max(12, vw - rect.right)
      const right = vw - desiredRight - popWidth < 12 ? Math.max(12, vw - popWidth - 12) : desiredRight
      const top = Math.min(vh - 120, rect.bottom + 8)
      const maxHeight = Math.max(220, vh - top - 16)
      setPos({ top, right, maxHeight })
    }
    updatePos()
    window.addEventListener('resize', updatePos)
    window.addEventListener('scroll', updatePos, true)
    return () => {
      window.removeEventListener('resize', updatePos)
      window.removeEventListener('scroll', updatePos, true)
    }
  }, [open])

  useEffect(() => {
    if (!open) return
    const onPointerDown = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null
      if (!target) return
      if (triggerRef.current?.contains(target)) return
      if (popRef.current?.contains(target)) return
      // 浮层内部的 CapModelSelect / SkillSelect 自身下拉通过 portal 渲染在 body
      if (
        target.closest(
          '.ms-popover, .ms-pop, .ms-pop-portal, .skill-select-pop, .sks-pop, .sks-pop-portal, [role="listbox"], [data-asset-gen-popover]',
        )
      ) {
        return
      }
      setOpen(false)
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false)
    }
    document.addEventListener('mousedown', onPointerDown)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('mousedown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [open])

  const imageModels = useMemo(
    () => capModelEntries(settings, imageCap, IMAGE_CAPS, imageModelKey),
    [settings, imageCap, imageModelKey],
  )
  const textModels = useMemo(
    () => capModelEntries(settings, 'text', TEXT_CAPS, textModelKey),
    [settings, textModelKey],
  )

  // 折叠态下内部 CapModelSelect 尚未挂载，顶栏主动回填一次用户偏好并监听同页偏好联动
  const hydratedImageRef = useRef(false)
  useEffect(() => {
    if (hydratedImageRef.current || !imageModels.length) return
    hydratedImageRef.current = true
    if (imageModelKey) return
    const pref = readGlobalModelPref(imageCap)
    if (!pref) return
    const hit = imageModels.find((m) => m.key === pref)
    if (hit && resolveModelAvailability(hit, settings)) {
      onPickImageModel(pref)
    }
  }, [imageModels, imageModelKey, imageCap, settings, onPickImageModel])

  const hydratedTextRef = useRef(false)
  useEffect(() => {
    if (hydratedTextRef.current || !textModels.length) return
    hydratedTextRef.current = true
    if (textModelKey) return
    const pref = readPreferredModelKey('text', textModelStorageKey)
    if (!pref) return
    const hit = textModels.find((m) => m.key === pref)
    if (hit && resolveModelAvailability(hit, settings)) {
      onPickTextModel(pref)
    }
  }, [textModels, textModelKey, textModelStorageKey, settings, onPickTextModel])

  useEffect(() => {
    if (typeof window === 'undefined') return
    const syncGroup = (group: string, nextKey: string) => {
      if (!nextKey) return
      if (group === 'image' && nextKey !== (imageModelKey || '')) {
        const hit = imageModels.find((m) => m.key === nextKey)
        if (hit && resolveModelAvailability(hit, settings)) {
          hydratedImageRef.current = true
          onPickImageModel(nextKey)
        }
      } else if (group === 'text' && nextKey !== (textModelKey || '')) {
        const hit = textModels.find((m) => m.key === nextKey)
        if (hit && resolveModelAvailability(hit, settings)) {
          hydratedTextRef.current = true
          if (textModelStorageKey) writeStoredModelKey(textModelStorageKey, nextKey)
          onPickTextModel(nextKey)
        }
      }
    }
    const onPrefEvent = (e: Event) => {
      const detail = (e as CustomEvent<{ group?: string; key?: string }>).detail
      if (!detail?.group) return
      syncGroup(detail.group, String(detail.key || '').trim())
    }
    const onStorage = (e: StorageEvent) => {
      if (e.key === 'sb-model-pref-image') syncGroup('image', String(e.newValue || '').trim())
      if (e.key === 'sb-model-pref-text') syncGroup('text', String(e.newValue || '').trim())
    }
    window.addEventListener(MODEL_PREF_CHANGE_EVENT, onPrefEvent)
    window.addEventListener('storage', onStorage)
    return () => {
      window.removeEventListener(MODEL_PREF_CHANGE_EVENT, onPrefEvent)
      window.removeEventListener('storage', onStorage)
    }
  }, [
    imageModels,
    textModels,
    imageModelKey,
    textModelKey,
    textModelStorageKey,
    settings,
    onPickImageModel,
    onPickTextModel,
  ])

  const imageModelName = useMemo(
    () => resolveModelDisplayName(settings, imageModelKey, imageCap, '默认生图'),
    [settings, imageModelKey, imageCap],
  )
  const textModelName = useMemo(
    () => resolveModelDisplayName(settings, textModelKey, 'text', '默认文本', textModelStorageKey),
    [settings, textModelKey, textModelStorageKey],
  )
  const skillLabel = useMemo(() => {
    if (!skillId) return '默认'
    return skillNames.get(skillId) || skillId
  }, [skillId, skillNames])

  return (
    <div className="agc-wrap" data-asset-gen-config-bar>
      <button
        ref={triggerRef}
        type="button"
        className={`agc-pill${open ? ' is-open' : ''}`}
        aria-expanded={open}
        aria-haspopup="dialog"
        onClick={() => setOpen((v) => !v)}
        title="点击展开生成与润色配置"
        data-asset-gen-pill
      >
        <span className="agc-seg agc-seg-model">
          <span className="agc-mono">{imageModelName}</span>
          <span className="agc-dot" aria-hidden="true">·</span>
          <span className="agc-mono agc-res">{resolution}</span>
        </span>
        <span className="agc-sep" aria-hidden="true" />
        <span className="agc-seg">
          <span className="agc-k">技能：</span>
          <span className="agc-v">{skillLabel}</span>
        </span>
        <span className="agc-sep" aria-hidden="true" />
        <span className="agc-seg">
          <span className="agc-k">润色：</span>
          <span className="agc-v agc-mono">{textModelName}</span>
        </span>
        <ChevronDown
          size={13}
          className={`agc-chev${open ? ' is-open' : ''}`}
          aria-hidden="true"
        />
      </button>

      {open && pos && typeof document !== 'undefined'
        ? createPortal(
            <div
              ref={popRef}
              className="agc-popover"
              role="dialog"
              aria-label="生成与润色配置"
              data-asset-gen-popover
              style={{
                position: 'fixed',
                top: `${pos.top}px`,
                right: `${pos.right}px`,
                maxHeight: `${pos.maxHeight}px`,
                zIndex: 1100,
              }}
            >
              <div className="agc-pop-head">
                <span className="agc-pop-title">
                  <SlidersHorizontal size={13} aria-hidden="true" />
                  生成与润色配置
                </span>
                {hint ? <span className="agc-pop-hint">{hint}</span> : null}
              </div>

              <div className="agc-pop-section">
                <div className="agc-pop-label">{imageModelLabel}</div>
                <CapModelSelect
                  cap={imageCap}
                  caps={IMAGE_CAPS}
                  label=""
                  settings={settings}
                  value={imageModelKey}
                  activeSpec={resolution}
                  onChange={onPickImageModel}
                  className="agc-pop-select"
                />
                <div className="agc-pop-res">
                  <ImageResolutionSelect
                    block
                    cap={imageCap}
                    settings={settings}
                    modelKey={imageModelKey}
                    value={resolution}
                    onChange={onResolutionChange}
                    fallbackPricing={fallbackPricing}
                    storageKey={resolutionStorageKey}
                  />
                </div>
              </div>

              <div className="agc-pop-divider" />

              <div className="agc-pop-section">
                <div className="agc-pop-label">出图技能</div>
                <SkillSelect
                  kind={skillKind}
                  value={skillId}
                  onChange={onSkillChange}
                  storageKey={skillStorageKey}
                  label=""
                  className="agc-pop-select"
                />
              </div>

              <div className="agc-pop-divider" />

              <div className="agc-pop-section">
                <div className="agc-pop-label">
                  <Sparkles size={12} aria-hidden="true" />
                  文本润色模型
                  <span className="agc-pop-sub">用于「✨ AI 润色」与技能扩写</span>
                </div>
                <CapModelSelect
                  cap="text"
                  caps={TEXT_CAPS}
                  label=""
                  settings={settings}
                  value={textModelKey}
                  onChange={onPickTextModel}
                  storageKey={textModelStorageKey}
                  className="agc-pop-select"
                />
              </div>
            </div>,
            document.body,
          )
        : null}
    </div>
  )
}
