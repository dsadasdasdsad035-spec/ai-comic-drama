import { useState } from 'react'
import type { DesignKind } from '../api'
import {
  describeColorTempPlain,
  PROP_CRAFT_OPTIONS,
  PROP_LIGHTING_OPTIONS,
  PROP_MATERIAL_OPTIONS,
  PROP_V2_QUICK_PRESETS,
  PROP_VIEW_STYLE_OPTIONS,
  PROP_WEAR_STEPS,
  SCENE_DOF_OPTIONS,
  SCENE_LIGHT_OPTIONS,
  SCENE_MATERIAL_OPTIONS,
  SCENE_STYLE_OPTIONS,
  SCENE_V2_QUICK_PRESETS,
  SCENE_VIEW_OPTIONS,
  SCENE_WEATHER_OPTIONS,
  type PropTuning,
  type SceneTuning,
  type StructureStrength,
} from './types'

type TuningPanelProps = {
  kind: DesignKind
  sceneTuning: SceneTuning
  propTuning: PropTuning
  disabled: boolean
  onChangeSceneTuning: (next: SceneTuning) => void
  onChangePropTuning: (next: PropTuning) => void
  onChangeStructureStrength: (next: StructureStrength) => void
}

function ViewWireframeIcon({ id }: { id: string }) {
  switch (id) {
    case 'panorama':
      return (
        <svg viewBox="0 0 28 16" className="ar-wire-icon" aria-hidden="true">
          <path d="M2 3.5C9 5.5 19 5.5 26 3.5V12.5C19 10.5 9 10.5 2 12.5Z" />
        </svg>
      )
    case 'pano_360':
      return (
        <svg viewBox="0 0 28 16" className="ar-wire-icon" aria-hidden="true">
          <ellipse cx="14" cy="8" rx="11" ry="6" />
          <ellipse cx="14" cy="8" rx="5" ry="6" />
          <line x1="3" y1="8" x2="25" y2="8" />
        </svg>
      )
    case 'ultra_wide':
      return (
        <svg viewBox="0 0 28 16" className="ar-wire-icon" aria-hidden="true">
          <rect x="2" y="3" width="24" height="10" rx="1.5" />
          <path d="M7 6L4 8L7 10M21 6L24 8L21 10" />
        </svg>
      )
    case 'bird_eye':
      return (
        <svg viewBox="0 0 28 16" className="ar-wire-icon" aria-hidden="true">
          <path d="M5 13L10 3H18L23 13Z" />
          <path d="M14 5V11M11.5 8.5L14 11L16.5 8.5" />
        </svg>
      )
    case 'low_angle':
      return (
        <svg viewBox="0 0 28 16" className="ar-wire-icon" aria-hidden="true">
          <path d="M7 13L11 3H17L21 13Z" />
          <path d="M14 11V5M11.5 7.5L14 5L16.5 7.5" />
        </svg>
      )
    default:
      return (
        <svg viewBox="0 0 28 16" className="ar-wire-icon" aria-hidden="true">
          <rect x="2" y="4.5" width="24" height="7" rx="1" />
          <line x1="2" y1="2.5" x2="26" y2="2.5" />
          <line x1="2" y1="13.5" x2="26" y2="13.5" />
        </svg>
      )
  }
}

export function TuningPanel({
  kind,
  sceneTuning,
  propTuning,
  disabled,
  onChangeSceneTuning,
  onChangePropTuning,
  onChangeStructureStrength,
}: TuningPanelProps) {
  const [moreOpen, setMoreOpen] = useState(false)

  if (kind === 'scene') {
    const activeWeather = sceneTuning.timeWeather || []
    const colorTempVal = typeof sceneTuning.colorTempK === 'number' ? sceneTuning.colorTempK : 5500
    const colorTempEnabled = typeof sceneTuning.colorTempK === 'number'

    const toggleWeather = (id: string) => {
      const exists = activeWeather.includes(id)
      const next = exists ? activeWeather.filter((x) => x !== id) : [...activeWeather, id]
      onChangeSceneTuning({
        ...sceneTuning,
        preset: undefined,
        timeWeather: next.length ? next : undefined,
      })
    }

    const hasAdvancedScene = Boolean(
      sceneTuning.surfaceMaterial || sceneTuning.artStyle || sceneTuning.dofLens,
    )

    return (
      <div className="ar-v2-tuning">
        {/* 1. 一键情景预设（4 枚轻胶囊） */}
        <section className="ar-v2-sec">
          <div className="ar-v2-sec-head">
            <span className="ar-v2-sec-title">一键情景预设</span>
            {Object.keys(sceneTuning).length > 0 ? (
              <button
                type="button"
                className="ar-v2-reset-link"
                disabled={disabled}
                onClick={() => onChangeSceneTuning({})}
              >
                重置
              </button>
            ) : null}
          </div>
          <div className="ar-v2-preset-row">
            {SCENE_V2_QUICK_PRESETS.map((p) => {
              const active = sceneTuning.preset === p.id
              return (
                <button
                  key={p.id}
                  type="button"
                  className={`ar-v2-preset-pill${active ? ' is-active' : ''}`}
                  title={p.plain}
                  disabled={disabled}
                  onClick={() => {
                    if (active) {
                      onChangeSceneTuning({})
                    } else {
                      onChangeSceneTuning({ ...p.tuning })
                      onChangeStructureStrength(p.structureStrength)
                    }
                  }}
                >
                  {p.label}
                </button>
              )
            })}
          </div>
        </section>

        {/* 2. 视角与画幅（2×3 线框微卡） */}
        <section className="ar-v2-sec">
          <div className="ar-v2-sec-head">
            <span className="ar-v2-sec-title">视角与画幅</span>
            <span className="ar-v2-sec-sub">
              {SCENE_VIEW_OPTIONS.find((x) => x.id === sceneTuning.view)?.plain || '保持原视角'}
            </span>
          </div>
          <div className="ar-v2-grid-3">
            {SCENE_VIEW_OPTIONS.map((opt) => {
              const active = sceneTuning.view === opt.id
              return (
                <button
                  key={opt.id}
                  type="button"
                  className={`ar-v2-wire-card${active ? ' is-active' : ''}`}
                  title={opt.plain}
                  disabled={disabled}
                  onClick={() => {
                    const nextView = active ? undefined : (opt.id as SceneTuning['view'])
                    onChangeSceneTuning({ ...sceneTuning, preset: undefined, view: nextView })
                    if (nextView === 'pano_360' || nextView === 'panorama') {
                      onChangeStructureStrength('creative')
                    }
                  }}
                >
                  <ViewWireframeIcon id={opt.id} />
                  <span>{opt.label}</span>
                </button>
              )
            })}
          </div>
        </section>

        {/* 3. 时间与天气氛围（氛围色卡微点） */}
        <section className="ar-v2-sec">
          <div className="ar-v2-sec-head">
            <span className="ar-v2-sec-title">时间与天气氛围</span>
            <span className="ar-v2-sec-sub">可叠加</span>
          </div>
          <div className="ar-v2-grid-2">
            {SCENE_WEATHER_OPTIONS.map((opt) => {
              const active = activeWeather.includes(opt.id)
              return (
                <button
                  key={opt.id}
                  type="button"
                  className={`ar-v2-swatch-card${active ? ' is-active' : ''}`}
                  title={opt.plain}
                  disabled={disabled}
                  onClick={() => toggleWeather(opt.id)}
                >
                  <span className={`ar-v2-swatch-dot ${opt.swatchClass || ''}`} aria-hidden="true" />
                  <span className="ar-v2-swatch-label">{opt.label}</span>
                </button>
              )
            })}
          </div>
        </section>

        {/* 4. 色温与光影 */}
        <section className="ar-v2-sec">
          <div className="ar-v2-sec-head">
            <span className="ar-v2-sec-title">色温与光影</span>
            <span className="ar-v2-sec-sub">
              {describeColorTempPlain(sceneTuning.colorTempK)}
            </span>
          </div>
          <div className="ar-v2-kelvin-wrap">
            <input
              type="range"
              className="ar-v2-kelvin-slider"
              min={2800}
              max={7500}
              step={100}
              value={colorTempVal}
              disabled={disabled}
              aria-label="色温 Kelvin"
              onChange={(e) =>
                onChangeSceneTuning({
                  ...sceneTuning,
                  preset: undefined,
                  colorTempK: Number(e.target.value),
                })
              }
            />
            <div className="ar-v2-kelvin-ticks">
              <span>2800K 暖金</span>
              <span>5500K 自然</span>
              <span>7500K 冷蓝</span>
              {colorTempEnabled ? (
                <button
                  type="button"
                  className="ar-v2-reset-link"
                  disabled={disabled}
                  onClick={() =>
                    onChangeSceneTuning({ ...sceneTuning, preset: undefined, colorTempK: null })
                  }
                >
                  清除
                </button>
              ) : null}
            </div>
          </div>
          <div className="ar-v2-pill-row-3">
            {SCENE_LIGHT_OPTIONS.map((opt) => {
              const active = sceneTuning.lightQuality === opt.id
              return (
                <button
                  key={opt.id}
                  type="button"
                  className={`ar-v2-mini-pill${active ? ' is-active' : ''}`}
                  title={opt.plain}
                  disabled={disabled}
                  onClick={() =>
                    onChangeSceneTuning({
                      ...sceneTuning,
                      preset: undefined,
                      lightQuality: active ? undefined : (opt.id as SceneTuning['lightQuality']),
                    })
                  }
                >
                  {opt.label}
                </button>
              )
            })}
          </div>
        </section>

        {/* 5. 折叠区：更多专业参数 */}
        <div className="ar-v2-more-wrap">
          <button
            type="button"
            className="ar-v2-more-toggle"
            aria-expanded={moreOpen}
            onClick={() => setMoreOpen((v) => !v)}
          >
            <span>
              更多专业参数（材质质感 / 画面风格 / 景深镜头）
              {hasAdvancedScene ? ' · 已选' : ''}
            </span>
            <span className={`ar-v2-caret${moreOpen ? ' is-open' : ''}`}>▾</span>
          </button>

          {moreOpen ? (
            <div className="ar-v2-more-body">
              <div className="ar-v2-sub-group">
                <span className="ar-v2-sub-label">材质与质感</span>
                <div className="ar-v2-chip-wrap">
                  {SCENE_MATERIAL_OPTIONS.map((opt) => {
                    const active = sceneTuning.surfaceMaterial === opt.id
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        className={`ar-v2-mini-pill${active ? ' is-active' : ''}`}
                        title={opt.plain}
                        disabled={disabled}
                        onClick={() =>
                          onChangeSceneTuning({
                            ...sceneTuning,
                            preset: undefined,
                            surfaceMaterial: active
                              ? undefined
                              : (opt.id as SceneTuning['surfaceMaterial']),
                          })
                        }
                      >
                        {opt.label}
                      </button>
                    )
                  })}
                </div>
              </div>

              <div className="ar-v2-sub-group">
                <span className="ar-v2-sub-label">画面风格</span>
                <div className="ar-v2-chip-wrap">
                  {SCENE_STYLE_OPTIONS.map((opt) => {
                    const active = sceneTuning.artStyle === opt.id
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        className={`ar-v2-mini-pill${active ? ' is-active' : ''}`}
                        title={opt.plain}
                        disabled={disabled}
                        onClick={() =>
                          onChangeSceneTuning({
                            ...sceneTuning,
                            preset: undefined,
                            artStyle: active ? undefined : (opt.id as SceneTuning['artStyle']),
                          })
                        }
                      >
                        {opt.label}
                      </button>
                    )
                  })}
                </div>
              </div>

              <div className="ar-v2-sub-group">
                <span className="ar-v2-sub-label">景深与镜头</span>
                <div className="ar-v2-chip-wrap">
                  {SCENE_DOF_OPTIONS.map((opt) => {
                    const active = sceneTuning.dofLens === opt.id
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        className={`ar-v2-mini-pill${active ? ' is-active' : ''}`}
                        title={opt.plain}
                        disabled={disabled}
                        onClick={() =>
                          onChangeSceneTuning({
                            ...sceneTuning,
                            preset: undefined,
                            dofLens: active ? undefined : (opt.id as SceneTuning['dofLens']),
                          })
                        }
                      >
                        {opt.label}
                      </button>
                    )
                  })}
                </div>
              </div>
            </div>
          ) : null}
        </div>
      </div>
    )
  }

  // ==================== 道具图模式（prop） ====================
  const activeMaterials = propTuning.materials || []
  const toggleMaterial = (id: string) => {
    const exists = activeMaterials.includes(id)
    const next = exists ? activeMaterials.filter((x) => x !== id) : [...activeMaterials, id]
    onChangePropTuning({
      ...propTuning,
      preset: undefined,
      materials: next.length ? next : undefined,
    })
  }
  const hasAdvancedProp = Boolean(propTuning.craftDetail || propTuning.viewStyle)

  return (
    <div className="ar-v2-tuning">
      {/* 1. 一键质感预设（4 枚轻胶囊） */}
      <section className="ar-v2-sec">
        <div className="ar-v2-sec-head">
          <span className="ar-v2-sec-title">一键质感预设</span>
          {Object.keys(propTuning).length > 0 ? (
            <button
              type="button"
              className="ar-v2-reset-link"
              disabled={disabled}
              onClick={() => onChangePropTuning({})}
            >
              重置
            </button>
          ) : null}
        </div>
        <div className="ar-v2-preset-row">
          {PROP_V2_QUICK_PRESETS.map((p) => {
            const active = propTuning.preset === p.id
            return (
              <button
                key={p.id}
                type="button"
                className={`ar-v2-preset-pill${active ? ' is-active' : ''}`}
                title={p.plain}
                disabled={disabled}
                onClick={() => {
                  if (active) {
                    onChangePropTuning({})
                  } else {
                    onChangePropTuning({ ...p.tuning })
                    onChangeStructureStrength(p.structureStrength)
                  }
                }}
              >
                {p.label}
              </button>
            )
          })}
        </div>
      </section>

      {/* 2. 核心材质（2×3 高光材质质感色球卡） */}
      <section className="ar-v2-sec">
        <div className="ar-v2-sec-head">
          <span className="ar-v2-sec-title">核心材质</span>
          <span className="ar-v2-sec-sub">可多选组合</span>
        </div>
        <div className="ar-v2-grid-3">
          {PROP_MATERIAL_OPTIONS.map((opt) => {
            const active = activeMaterials.includes(opt.id)
            return (
              <button
                key={opt.id}
                type="button"
                className={`ar-v2-orb-card${active ? ' is-active' : ''}`}
                title={opt.plain}
                disabled={disabled}
                onClick={() => toggleMaterial(opt.id)}
              >
                <span className={`ar-v2-orb ${opt.swatchClass || ''}`} aria-hidden="true" />
                <span>{opt.label}</span>
              </button>
            )
          })}
        </div>
      </section>

      {/* 3. 品相与做旧（5 阶横向阶梯条） */}
      <section className="ar-v2-sec">
        <div className="ar-v2-sec-head">
          <span className="ar-v2-sec-title">品相与做旧</span>
          <span className="ar-v2-sec-sub">
            {PROP_WEAR_STEPS.find((x) => x.id === propTuning.wearLevel)?.plain || '保持原品相'}
          </span>
        </div>
        <div className="ar-v2-wear-bar" role="group" aria-label="品相与做旧五阶选择">
          {PROP_WEAR_STEPS.map((step) => {
            const active = propTuning.wearLevel === step.id
            return (
              <button
                key={step.id}
                type="button"
                className={`ar-v2-wear-step${active ? ' is-active' : ''}`}
                title={step.plain}
                disabled={disabled}
                onClick={() =>
                  onChangePropTuning({
                    ...propTuning,
                    preset: undefined,
                    wearLevel: active ? undefined : (step.id as PropTuning['wearLevel']),
                  })
                }
              >
                {step.label}
              </button>
            )
          })}
        </div>
      </section>

      {/* 4. 摄影打光与背景（2×2 微卡） */}
      <section className="ar-v2-sec">
        <div className="ar-v2-sec-head">
          <span className="ar-v2-sec-title">摄影打光与背景</span>
          <span className="ar-v2-sec-sub">单选</span>
        </div>
        <div className="ar-v2-grid-2">
          {PROP_LIGHTING_OPTIONS.map((opt) => {
            const active = propTuning.lightingBg === opt.id
            return (
              <button
                key={opt.id}
                type="button"
                className={`ar-v2-light-card${active ? ' is-active' : ''}`}
                title={opt.plain}
                disabled={disabled}
                onClick={() =>
                  onChangePropTuning({
                    ...propTuning,
                    preset: undefined,
                    lightingBg: active ? undefined : (opt.id as PropTuning['lightingBg']),
                  })
                }
              >
                <span className="ar-v2-light-title">{opt.label}</span>
                <span className="ar-v2-light-desc">{opt.plain}</span>
              </button>
            )
          })}
        </div>
      </section>

      {/* 5. 折叠区：更多专业参数 */}
      <div className="ar-v2-more-wrap">
        <button
          type="button"
          className="ar-v2-more-toggle"
          aria-expanded={moreOpen}
          onClick={() => setMoreOpen((v) => !v)}
        >
          <span>
            更多专业参数（工艺细节 / 视角与风格）
            {hasAdvancedProp ? ' · 已选' : ''}
          </span>
          <span className={`ar-v2-caret${moreOpen ? ' is-open' : ''}`}>▾</span>
        </button>

        {moreOpen ? (
          <div className="ar-v2-more-body">
            <div className="ar-v2-sub-group">
              <span className="ar-v2-sub-label">工艺与细节精度</span>
              <div className="ar-v2-chip-wrap">
                {PROP_CRAFT_OPTIONS.map((opt) => {
                  const active = propTuning.craftDetail === opt.id
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      className={`ar-v2-mini-pill${active ? ' is-active' : ''}`}
                      title={opt.plain}
                      disabled={disabled}
                      onClick={() =>
                        onChangePropTuning({
                          ...propTuning,
                          preset: undefined,
                          craftDetail: active ? undefined : (opt.id as PropTuning['craftDetail']),
                        })
                      }
                    >
                      {opt.label}
                    </button>
                  )
                })}
              </div>
            </div>

            <div className="ar-v2-sub-group">
              <span className="ar-v2-sub-label">视角与风格</span>
              <div className="ar-v2-chip-wrap">
                {PROP_VIEW_STYLE_OPTIONS.map((opt) => {
                  const active = propTuning.viewStyle === opt.id
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      className={`ar-v2-mini-pill${active ? ' is-active' : ''}`}
                      title={opt.plain}
                      disabled={disabled}
                      onClick={() => {
                        const nextView = active ? undefined : (opt.id as PropTuning['viewStyle'])
                        onChangePropTuning({
                          ...propTuning,
                          preset: undefined,
                          viewStyle: nextView,
                        })
                        if (nextView === 'three_view') {
                          onChangeStructureStrength('creative')
                        }
                      }}
                    >
                      {opt.label}
                    </button>
                  )
                })}
              </div>
            </div>
          </div>
        ) : null}
      </div>
    </div>
  )
}
