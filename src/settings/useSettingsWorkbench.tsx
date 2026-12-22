import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  getSettings,
  saveSettings,
  testProvider,
  type AppSettings,
  type Cap,
  type ModelEntry,
  type ModelFeatureSet,
  type Provider,
  type ProviderCap,
  type ProviderTestResult,
  listVoices,
  type LipSyncSettings,
  type CustomVoice,
  type VoiceList,
  type RulePack,
  type Stage,
  type KnowledgeSettingsView,
  type KnowledgeTestResult,
  getKnowledgeSettings,
  testKnowledge,
} from '../api'
import { CAP_ORDER, isRunnableModel, modelCaps, modelHasCap } from '../modelCaps'
import { normalizeRules } from '../skills/legacyPrompts'
import { listSkillTexts, resetSkillOverride, saveSkillOverride } from '../skills/api'
import { uninstallSkill } from '../skills/skillhubApi'
import { reloadSkills } from '../skills/registry'
import { composeSkillBody } from '../skills/parse'
import type { SkillTextRecord } from '../skills/types'
import {
  normalizeAgentLimits,
  type AgentLimitSettings,
} from '../agent/agentLimits'
import { normalizeAgentHostMode, type AgentHostMode } from '../agent/agentHostMode'
import { normalizeCreativeSettings, type CreativeSettings } from '../creative/settings'
import { listCreativeAdapters, type AdapterInfo } from '../creative/mediaApi'
import { getReverseHealth } from '../reverseApi'
import type { ReaHealth } from '../reverseApi'
import { findToolCapability } from '../agent/toolCapabilities'
import { resolveStageModel } from '../ModelSelect'
import { DEFAULT_PRICING, normalizePricing, type Pricing } from '../pricing'
import { type CatalogEntry } from './CatalogDialog'
import { fetchStockProviders } from '../stock/api'
import type { StockProviderId, StockSettings } from '../stock/types'
import {
  hubDefaultAnchor,
  readSettingsDeepLinkFromLocation,
  resolveLegacySection,
  type SettingsAnchor,
  type SettingsHub,
  type SettingsInitialSection,
  type SettingsPane,
} from './settingsNav'
import {
  DEFAULT_LIP_SYNC,
  cleanHash,
  normalizeLipSyncSettings,
  toSkillRow,
  type SkillRow,
  CAP_META,
  type AddPreset,
  capsOf,
  CAP_TO_PC,
} from './settingsMeta'

export type SettingsWorkbenchProps = {
  toast: (m: string) => void
  onSaved?: () => void
  onProjectsDeleted?: (names: string[]) => void | Promise<void>
  currentProjectName?: string
  initialSection?: SettingsInitialSection
}

type DraftSnapshot = {
  providers: Provider[]
  models: ModelEntry[]
  defaults: Partial<Record<Cap, string>>
  stageModels: Partial<Record<Stage, string>>
  stageMaxTokens: Partial<Record<Stage, number>>
  pricing: Pricing
  agentLimits: Required<AgentLimitSettings>
  agentHostMode: AgentHostMode
  creative: CreativeSettings
  stock: StockSettings
  knowledge: KnowledgeSettingsView
  lipSync: LipSyncSettings
  customVoices: CustomVoice[]
  apiKey: string
  rules: Record<string, RulePack>
}

function cloneSnapshot<T>(v: T): T {
  return JSON.parse(JSON.stringify(v)) as T
}

function computeDraftHash(snap: {
  providers: Provider[]
  models: ModelEntry[]
  defaults: Partial<Record<Cap, string>>
  stageModels: Partial<Record<Stage, string>>
  stageMaxTokens: Partial<Record<Stage, number>>
  pricing: Pricing
  agentLimits: Required<AgentLimitSettings>
  agentHostMode: AgentHostMode
  creative: CreativeSettings
  stock: StockSettings
  knowledge: KnowledgeSettingsView
  knowledgeKeyInput: string
  lipSync: LipSyncSettings
  customVoices: CustomVoice[]
  apiKey: string
  rules: Record<string, RulePack>
}): string {
  const base = cleanHash({
    providers: snap.providers,
    models: snap.models,
    defaults: snap.defaults,
    stageModels: snap.stageModels,
    stageMaxTokens: snap.stageMaxTokens,
    pricing: snap.pricing,
    agentLimits: snap.agentLimits,
    agentHostMode: snap.agentHostMode,
    creative: snap.creative,
    stock: snap.stock,
    lipSync: snap.lipSync,
    customVoices: snap.customVoices,
    apiKey: snap.apiKey,
    rules: snap.rules,
  })
  return JSON.stringify({
    base,
    kb: {
      baseUrl: snap.knowledge.baseUrl || '',
      llmModel: snap.knowledge.llmModel || '',
      enabled: Boolean(snap.knowledge.enabled),
      keyInput: snap.knowledgeKeyInput || '',
    },
  })
}

export function useSettingsWorkbench({
  toast,
  onSaved,
  onProjectsDeleted,
  currentProjectName = '',
  initialSection,
}: SettingsWorkbenchProps) {
  const [providers, setProviders] = useState<Provider[]>([])
  const [models, setModels] = useState<ModelEntry[]>([])
  const [defaults, setDefaults] = useState<Partial<Record<Cap, string>>>({})
  const [stageModels, setStageModels] = useState<Partial<Record<Stage, string>>>({})
  const [stageMaxTokens, setStageMaxTokens] = useState<Partial<Record<Stage, number>>>({})
  const [pricing, setPricing] = useState<Pricing>(DEFAULT_PRICING)
  const [agentLimits, setAgentLimits] = useState<Required<AgentLimitSettings>>(() => normalizeAgentLimits(undefined))
  const [agentHostMode, setAgentHostMode] = useState<AgentHostMode>('full_host')
  const [creative, setCreative] = useState<CreativeSettings>(() => normalizeCreativeSettings(undefined))
  /** 只读派生：创意摄取里哪些项由 .env 兜底（服务端算，不参与保存） */
  const [creativeFromEnv, setCreativeFromEnv] = useState<{ dtk?: boolean; ytdlp?: boolean }>({})
  const [stock, setStock] = useState<StockSettings>({ providers: {} })
  const [stockStatus, setStockStatus] = useState<Record<string, { ok: boolean; reason?: string; keyFromEnv?: boolean }>>({})
  const [stockTesting, setStockTesting] = useState(false)
  const [knowledge, setKnowledge] = useState<KnowledgeSettingsView>({
    baseUrl: '',
    enabled: false,
    hasApiKey: false,
    llmModel: '',
    builtin: false,
  })
  const [knowledgeKeyInput, setKnowledgeKeyInput] = useState('')
  const [knowledgeTesting, setKnowledgeTesting] = useState(false)
  const [knowledgeTestResult, setKnowledgeTestResult] = useState<KnowledgeTestResult | null>(null)
  const [knowledgeTestError, setKnowledgeTestError] = useState('')
  const [adapters, setAdapters] = useState<AdapterInfo[] | null>(null)
  const [reverseHealth, setReverseHealth] = useState<ReaHealth | null>(null)
  const [reverseProbing, setReverseProbing] = useState(false)
  const [adapterError, setAdapterError] = useState('')
  const [lipSync, setLipSync] = useState<LipSyncSettings>(DEFAULT_LIP_SYNC)
  const [customVoices, setCustomVoices] = useState<CustomVoice[]>([])
  const [voiceModelKey, setVoiceModelKey] = useState('')
  const [voiceList, setVoiceList] = useState<VoiceList | null>(null)
  const [voiceLoading, setVoiceLoading] = useState(false)
  const [voiceError, setVoiceError] = useState('')
  const [voicePreview, setVoicePreview] = useState('')
  const [voiceForm, setVoiceForm] = useState({ label: '', voiceId: '', note: '' })
  const [apiKey, setApiKey] = useState('')
  const [rules, setRules] = useState<Record<string, RulePack>>(() => normalizeRules())
  const [skillRows, setSkillRows] = useState<SkillRow[]>([])
  const [skillEdits, setSkillEdits] = useState<Record<string, { role: string; task: string }>>({})
  const [skillBusy, setSkillBusy] = useState<Record<string, boolean>>({})
  const [skillsSubview, setSkillsSubview] = useState<'catalog' | 'market'>('catalog')
  const [dbFile, setDbFile] = useState('')
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [testing, setTesting] = useState<Record<string, boolean>>({})
  const [tested, setTested] = useState<Record<string, ProviderTestResult>>({})
  const [baseline, setBaseline] = useState('')
  const savedSnapshotRef = useRef<DraftSnapshot | null>(null)

  const [hub, setHub] = useState<SettingsHub>('models')
  const [pane, setPane] = useState<SettingsPane>('providers')
  const [highlightedId, setHighlightedId] = useState('')
  const [pendingScrollTarget, setPendingScrollTarget] = useState<{ id: string; seq: number } | null>(null)
  const scrollContainerRef = useRef<HTMLDivElement | null>(null)
  const highlightTimerRef = useRef<number | null>(null)
  const seqRef = useRef(0)

  const triggerHighlight = useCallback((targetId: string) => {
    if (highlightTimerRef.current) {
      window.clearTimeout(highlightTimerRef.current)
      highlightTimerRef.current = null
    }
    // 先清空再置值，确保重复点击同一目标也能重新播放 1.5s 脉冲
    setHighlightedId('')
    window.requestAnimationFrame(() => {
      setHighlightedId(targetId)
      highlightTimerRef.current = window.setTimeout(() => {
        setHighlightedId('')
        highlightTimerRef.current = null
      }, 1500)
    })
  }, [])

  useEffect(() => {
    return () => {
      if (highlightTimerRef.current) window.clearTimeout(highlightTimerRef.current)
    }
  }, [])

  const jumpToTarget = useCallback(
    (target: { hub: SettingsHub; anchor?: SettingsAnchor; targetId?: string }) => {
      const nextAnchor = target.anchor || hubDefaultAnchor(target.hub)
      const domId = target.targetId || nextAnchor
      setHub(target.hub)
      setPane(nextAnchor)
      seqRef.current += 1
      setPendingScrollTarget({ id: domId, seq: seqRef.current })
    },
    [],
  )

  const openHub = useCallback((next: SettingsHub) => {
    setHub(next)
    setPane(hubDefaultAnchor(next))
    setPendingScrollTarget(null)
    window.requestAnimationFrame(() => {
      scrollContainerRef.current?.scrollTo({ top: 0, behavior: 'smooth' })
    })
  }, [])

  const openSettingsPane = useCallback(
    (next: SettingsPane | string) => {
      const resolved = resolveLegacySection(next)
      if (!resolved) return
      if (resolved.isSkillsMarket) setSkillsSubview('market')
      jumpToTarget({ hub: resolved.hub, anchor: resolved.anchor, targetId: resolved.anchor })
    },
    [jumpToTarget],
  )

  // 当 pendingScrollTarget 变化或加载完成时执行平滑滚动与 1.5s 定位高亮
  useEffect(() => {
    if (loading || !pendingScrollTarget) return
    let raf1 = 0
    let raf2 = 0
    let tries = 0
    const run = () => {
      const el =
        document.getElementById(pendingScrollTarget.id) ||
        document.querySelector<HTMLElement>(`[data-settings-anchor="${pendingScrollTarget.id}"]`) ||
        document.querySelector<HTMLElement>(`[data-settings-pane="${pendingScrollTarget.id}"]`)
      if (el) {
        el.scrollIntoView({ behavior: 'smooth', block: 'center' })
        triggerHighlight(pendingScrollTarget.id)
        setPendingScrollTarget(null)
        return
      }
      tries += 1
      if (tries < 6) {
        raf2 = window.requestAnimationFrame(run)
      }
    }
    raf1 = window.requestAnimationFrame(run)
    return () => {
      window.cancelAnimationFrame(raf1)
      window.cancelAnimationFrame(raf2)
    }
  }, [loading, hub, pendingScrollTarget, triggerHighlight])

  // 兼容 initialSection prop 与 URL 深链（?section=xxx / ?pane=xxx / #/p/.../settings/<legacy>）
  useEffect(() => {
    const raw = initialSection || readSettingsDeepLinkFromLocation()
    if (!raw) return
    const resolved = resolveLegacySection(raw)
    if (!resolved) return
    if (resolved.isSkillsMarket) setSkillsSubview('market')
    jumpToTarget({ hub: resolved.hub, anchor: resolved.anchor, targetId: resolved.anchor })
  }, [initialSection, jumpToTarget])

  useEffect(() => {
    const onHash = () => {
      const raw = readSettingsDeepLinkFromLocation()
      if (!raw) return
      const resolved = resolveLegacySection(raw)
      if (!resolved) return
      if (resolved.isSkillsMarket) setSkillsSubview('market')
      jumpToTarget({ hub: resolved.hub, anchor: resolved.anchor, targetId: resolved.anchor })
    }
    window.addEventListener('hashchange', onHash)
    return () => window.removeEventListener('hashchange', onHash)
  }, [jumpToTarget])

  const [addMenu, setAddMenu] = useState(false)
  const [catalogProvider, setCatalogProvider] = useState<Provider | null>(null)
  const [modelSearch, setModelSearch] = useState('')
  const [providerFilter, setProviderFilter] = useState('all')
  const [capFilter, setCapFilter] = useState<'all' | Cap>('all')
  const [expandedModel, setExpandedModel] = useState('')

  const hash = computeDraftHash({
    providers,
    models,
    defaults,
    stageModels,
    stageMaxTokens,
    pricing,
    agentLimits,
    agentHostMode,
    creative,
    stock,
    knowledge,
    knowledgeKeyInput,
    lipSync,
    customVoices,
    apiKey,
    rules,
  })
  const dirty = Boolean(baseline) && hash !== baseline

  const applySnapshot = useCallback((snap: DraftSnapshot) => {
    const copy = cloneSnapshot(snap)
    setProviders(copy.providers)
    setModels(copy.models)
    setDefaults(copy.defaults)
    setStageModels(copy.stageModels)
    setStageMaxTokens(copy.stageMaxTokens)
    setPricing(copy.pricing)
    setAgentLimits(copy.agentLimits)
    setAgentHostMode(copy.agentHostMode)
    setCreative(copy.creative)
    setStock(copy.stock)
    setKnowledge(copy.knowledge)
    setKnowledgeKeyInput('')
    setLipSync(copy.lipSync)
    setCustomVoices(copy.customVoices)
    setApiKey(copy.apiKey)
    setRules(copy.rules)
  }, [])

  const resetDraft = useCallback(() => {
    if (!savedSnapshotRef.current) return
    applySnapshot(savedSnapshotRef.current)
    toast('已放弃未保存的更改')
  }, [applySnapshot, toast])

  const refreshVoices = async (force = false) => {
    if (!voiceModelKey) return
    setVoiceLoading(true)
    setVoiceError('')
    try {
      const list = await listVoices(voiceModelKey, force)
      setVoiceList(list)
      if (list.error) setVoiceError(list.error)
    } catch (e) {
      setVoiceError((e as Error).message)
    } finally {
      setVoiceLoading(false)
    }
  }

  useEffect(() => {
    if (voiceModelKey) void refreshVoices(false)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [voiceModelKey])

  useEffect(() => {
    getSettings()
      .then(({ settings, db }) => {
        const s = settings as AppSettings
        const snap: DraftSnapshot = {
          providers: s.providers || [],
          models: s.models || [],
          defaults: s.defaults || {},
          stageModels: s.stageModels || {},
          stageMaxTokens: s.stageMaxTokens || {},
          pricing: normalizePricing(s.pricing),
          agentLimits: normalizeAgentLimits(s.agentLimits),
          agentHostMode: normalizeAgentHostMode(s.agentHostMode),
          creative: normalizeCreativeSettings(s.creative),
          stock: { providers: { ...((s.stock?.providers || {}) as StockSettings['providers']) } },
          knowledge: {
            baseUrl: s.knowledge?.baseUrl || '',
            enabled: Boolean(s.knowledge?.enabled),
            hasApiKey: Boolean(s.knowledge?.hasApiKey),
            llmModel: s.knowledge?.llmModel || '',
            builtin: Boolean(s.knowledge?.builtin),
            compact: s.knowledge?.compact,
            defaultBaseUrl: s.knowledge?.defaultBaseUrl,
          },
          lipSync: normalizeLipSyncSettings(s.lipSync),
          customVoices: Array.isArray(s.customVoices) ? s.customVoices : [],
          apiKey: s.apiKey || '',
          rules: normalizeRules(s.rules),
        }
        savedSnapshotRef.current = cloneSnapshot(snap)
        applySnapshot(snap)
        setCreativeFromEnv(s.creativeFromEnv || {})
        setVoiceModelKey(s.defaults?.audio || '')
        setDbFile(db || '')
        setBaseline(computeDraftHash({ ...snap, knowledgeKeyInput: '' }))
      })
      .catch((e) => toast(e.message || '读取设置失败'))
      .finally(() => setLoading(false))
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  const refreshSkills = async () => {
    try {
      const records = await listSkillTexts()
      const rows = records.map(toSkillRow)
      setSkillRows(rows)
      setSkillEdits(
        Object.fromEntries(
          rows
            .filter((row) => row.skill)
            .map((row) => [row.record.id, { role: row.skill!.role, task: row.skill!.task }]),
        ),
      )
    } catch (e) {
      toast((e as Error).message || '读取技能失败')
    }
  }

  useEffect(() => {
    void refreshSkills()
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  const applySkillRecord = (record: SkillTextRecord) => {
    const row = toSkillRow(record)
    setSkillRows((prev) => {
      const i = prev.findIndex((x) => x.record.id === record.id)
      if (i >= 0) {
        const next = [...prev]
        next[i] = row
        return next
      }
      return [...prev, row].sort((a, b) => a.record.id.localeCompare(b.record.id))
    })
    if (row.skill) {
      setSkillEdits((prev) => ({
        ...prev,
        [record.id]: { role: row.skill!.role, task: row.skill!.task },
      }))
    }
  }

  const patchSkillEdit = (id: string, field: 'role' | 'task', value: string) => {
    setSkillEdits((prev) => ({ ...prev, [id]: { ...(prev[id] || { role: '', task: '' }), [field]: value } }))
  }

  const uninstallOneSkill = async (row: SkillRow) => {
    if (row.record.source !== 'skillhub' && row.record.source !== 'upload') return
    setSkillBusy((prev) => ({ ...prev, [row.record.id]: true }))
    try {
      await uninstallSkill(row.record.id)
      await reloadSkills()
      await refreshSkills()
      toast(`已卸载技能「${row.record.id}」`)
    } catch (e) {
      toast((e as Error).message || '卸载失败')
    } finally {
      setSkillBusy((prev) => ({ ...prev, [row.record.id]: false }))
    }
  }

  const saveOneSkill = async (row: SkillRow) => {
    if (row.record.source === 'skillhub' || row.record.source === 'upload') {
      toast('市场来源技能只读，请卸载后重新安装或更新版本')
      return
    }
    const edit = skillEdits[row.record.id]
    if (!row.skill || !edit) return
    setSkillBusy((prev) => ({ ...prev, [row.record.id]: true }))
    try {
      const record = await saveSkillOverride(
        row.record.id,
        composeSkillBody(edit.role, edit.task),
        row.skill.manifest.version,
      )
      applySkillRecord(record)
      toast(`技能「${row.record.id}」已保存为用户覆盖`)
    } catch (e) {
      toast((e as Error).message || '保存技能失败')
    } finally {
      setSkillBusy((prev) => ({ ...prev, [row.record.id]: false }))
    }
  }

  const resetOneSkill = async (row: SkillRow) => {
    setSkillBusy((prev) => ({ ...prev, [row.record.id]: true }))
    try {
      const record = await resetSkillOverride(row.record.id)
      applySkillRecord(record)
      toast(`技能「${row.record.id}」已恢复内置默认`)
    } catch (e) {
      toast((e as Error).message || '恢复默认失败')
    } finally {
      setSkillBusy((prev) => ({ ...prev, [row.record.id]: false }))
    }
  }

  const save = async () => {
    setSaving(true)
    try {
      const saved = await saveSettings({
        providers,
        models,
        defaults,
        stageModels,
        stageMaxTokens,
        pricing,
        agentLimits,
        agentHostMode,
        creative,
        stock,
        knowledge: {
          baseUrl: knowledge.baseUrl,
          enabled: knowledge.enabled,
          ...(knowledge.llmModel ? { llmModel: knowledge.llmModel } : {}),
          ...(knowledgeKeyInput.trim() ? { apiKey: knowledgeKeyInput.trim() } : {}),
        },
        lipSync,
        customVoices,
        apiKey,
        rules,
      } as Partial<AppSettings>)
      const nextKnowledge: KnowledgeSettingsView = {
        baseUrl: saved.knowledge?.baseUrl || '',
        enabled: Boolean(saved.knowledge?.enabled),
        hasApiKey: Boolean(saved.knowledge?.hasApiKey),
        llmModel: saved.knowledge?.llmModel || '',
        builtin: Boolean(saved.knowledge?.builtin),
        compact: saved.knowledge?.compact,
        defaultBaseUrl: saved.knowledge?.defaultBaseUrl,
      }
      const snap: DraftSnapshot = {
        providers: saved.providers || providers,
        models: saved.models || models,
        defaults: saved.defaults || defaults,
        stageModels: saved.stageModels || stageModels,
        stageMaxTokens: saved.stageMaxTokens || stageMaxTokens,
        pricing: normalizePricing(saved.pricing),
        agentLimits: normalizeAgentLimits(saved.agentLimits),
        agentHostMode: normalizeAgentHostMode(saved.agentHostMode),
        creative: normalizeCreativeSettings(saved.creative),
        stock: { providers: { ...((saved.stock?.providers || {}) as StockSettings['providers']) } },
        knowledge: nextKnowledge,
        lipSync: normalizeLipSyncSettings(saved.lipSync),
        customVoices: Array.isArray(saved.customVoices) ? saved.customVoices : customVoices,
        apiKey: saved.apiKey || apiKey,
        rules: normalizeRules(saved.rules),
      }
      savedSnapshotRef.current = cloneSnapshot(snap)
      applySnapshot(snap)
      setCreativeFromEnv((saved as AppSettings).creativeFromEnv || {})
      setBaseline(computeDraftHash({ ...snap, knowledgeKeyInput: '' }))
      toast('设置已保存')
      onSaved?.()
    } catch (e: any) {
      toast(e.message || '保存失败')
    } finally {
      setSaving(false)
    }
  }

  const patchProvider = (id: string, p: Partial<Provider>) =>
    setProviders((ps) => ps.map((x) => (x.id === id ? { ...x, ...p } : x)))

  const patchModel = (key: string, p: Partial<ModelEntry>) =>
    setModels((ms) => ms.map((x) => (x.key === key ? { ...x, ...p } : x)))

  const runTest = async (p: Provider) => {
    setTesting((t) => ({ ...t, [p.id]: true }))
    const r = await testProvider(p.id, p)
    setTesting((t) => ({ ...t, [p.id]: false }))
    setTested((t) => ({ ...t, [p.id]: r }))
    if (r.kind === 'billing') toast(`余额不足：${r.message || '充值后再试'}`)
  }

  const addProviderFromPreset = (preset: AddPreset) => {
    const id = preset.id || `custom-${Date.now().toString(36).slice(-4)}`
    if (providers.some((p) => p.id === id)) {
      toast(`渠道「${preset.label}」已存在`)
      setAddMenu(false)
      return
    }
    setProviders((ps) => [
      ...ps,
      {
        id,
        label: preset.label,
        kind: preset.kind,
        baseUrl: preset.baseUrl,
        note: preset.note,
        caps: preset.caps,
        apiKey: '',
        keyAvailable: false,
      },
    ])
    setAddMenu(false)
    jumpToTarget({ hub: 'models', anchor: 'providers', targetId: `provider-${id}` })
  }

  const toggleProviderCap = (p: Provider, pc: ProviderCap) => {
    const cur = capsOf(p)
    if (cur.includes(pc)) {
      const affected = models.filter(
        (m) => m.provider === p.id && modelCaps(m).some((c) => CAP_TO_PC[c] === pc),
      ).length
      if (affected && !window.confirm(`该用途下有 ${affected} 个模型，取消后它们将不可选。继续？`)) return
      const next = cur.filter((x) => x !== pc)
      if (!next.length) {
        toast('至少保留一个用途')
        return
      }
      patchProvider(p.id, { caps: next })
      return
    }
    patchProvider(p.id, { caps: [...cur, pc] })
  }

  const removeProvider = (p: Provider) => {
    const affected = models.filter((m) => m.provider === p.id)
    if (!window.confirm(`删除渠道「${p.label}」会同时移除 ${affected.length} 个模型，继续？`)) return
    const removed = new Set(affected.map((m) => m.key))
    setProviders((ps) => ps.filter((x) => x.id !== p.id))
    setModels((ms) => ms.filter((m) => m.provider !== p.id))
    setDefaults((d) => {
      const next: Partial<Record<Cap, string>> = {}
      for (const [cap, key] of Object.entries(d)) {
        if (!key || !removed.has(key)) next[cap as Cap] = key
      }
      return next
    })
    setStageModels((s) => {
      const next: Partial<Record<Stage, string>> = {}
      for (const [stage, key] of Object.entries(s)) {
        if (!key || !removed.has(key)) next[stage as Stage] = key
      }
      return next
    })
  }

  const removeModel = (m: ModelEntry) => {
    if (!window.confirm(`删除模型「${m.label || m.model}」？`)) return
    setModels((ms) => ms.filter((x) => x.key !== m.key))
    setDefaults((d) => {
      const next: Partial<Record<Cap, string>> = {}
      for (const [cap, key] of Object.entries(d)) {
        if (key !== m.key) next[cap as Cap] = key
      }
      return next
    })
    setStageModels((s) => {
      const next: Partial<Record<Stage, string>> = {}
      for (const [stage, key] of Object.entries(s)) {
        if (key !== m.key) next[stage as Stage] = key
      }
      return next
    })
  }

  const toggleModelCap = (m: ModelEntry, cap: Cap) => {
    const cur = modelCaps(m)
    const next = cur.includes(cap) ? cur.filter((c) => c !== cap) : [...cur, cap]
    if (!next.length) {
      toast('至少保留一个能力')
      return
    }
    patchModel(m.key, { caps: next, cap: next.includes(m.cap) ? m.cap : next[0] })
  }

  const addModel = () => {
    const provider = providers[0]?.id || 'ark'
    const key = `m-${Date.now().toString(36).slice(-5)}`
    setModels((ms) => [
      ...ms,
      { key, label: '新模型', cap: 'text', caps: ['text'], provider, model: '', source: 'manual', runtime: 'ready' },
    ])
    setExpandedModel(key)
    jumpToTarget({ hub: 'models', anchor: 'models', targetId: `model-${key}` })
  }

  const openCatalog = (p?: Provider) => {
    const target = p || providers.find((x) => x.kind === 'apimart')
    if (!target) {
      toast('先添加一个 APIMart 渠道')
      return
    }
    if (target.kind !== 'apimart') {
      toast('只有 APIMart 渠道支持模型目录同步')
      return
    }
    setCatalogProvider(target)
  }

  const applyCatalog = (entries: CatalogEntry[]) => {
    const provider = catalogProvider
    if (!provider) return { added: 0, updated: 0, skipped: 0 }
    let added = 0
    let updated = 0
    let skipped = 0
    const next = [...models]
    for (const e of entries) {
      const caps = (e.suggestedCaps || []).filter((c): c is Cap => CAP_ORDER.includes(c))
      if (!caps.length) {
        skipped++
        continue
      }
      const idx = next.findIndex((m) => m.provider === provider.id && m.model === e.id)
      if (idx >= 0) {
        const cur = next[idx]
        next[idx] = {
          ...cur,
          caps,
          cap: caps.includes(cur.cap) ? cur.cap : caps[0],
          runtime: e.runtime,
          features: { ...cur.features, ...(e.features as ModelFeatureSet | undefined) },
          ...(e.runtime === 'catalog-only' && !cur.note
            ? { note: e.reason || '未接入运行时' }
            : {}),
        }
        updated++
        continue
      }
      const baseKey = `catalog-${provider.id}-${e.id}`.replace(/[^a-zA-Z0-9_-]+/g, '-').toLowerCase()
      let key = baseKey
      let n = 2
      while (next.some((m) => m.key === key)) key = `${baseKey}-${n++}`
      next.push({
        key,
        label: e.id,
        cap: caps[0],
        caps,
        provider: provider.id,
        model: e.id,
        source: 'catalog',
        runtime: e.runtime,
        features: e.features as ModelFeatureSet | undefined,
        ...(e.runtime === 'catalog-only'
          ? { note: e.reason || '未接入运行时' }
          : {}),
      })
      added++
    }
    setModels(next)
    return { added, updated, skipped }
  }

  const sceneResolution = useMemo(
    () => resolveStageModel({ providers, models, defaults, stageModels } as AppSettings, 'sceneCode'),
    [providers, models, defaults, stageModels],
  )
  const sceneCapability = sceneResolution.entry
    ? findToolCapability(
        providers.find((p) => p.id === sceneResolution.entry!.provider)?.id,
        sceneResolution.entry.model,
      )
    : undefined
  const sceneCapabilityText = !sceneResolution.entry
    ? '未配置白模 3D 代码模型'
    : sceneCapability?.nativeTools
      ? `当前 ${sceneResolution.entry.label} · 支持原生工具调用（thinking ${sceneCapability.thinking === 'disable' ? '关闭' : '不设置'}）`
      : `当前 ${sceneResolution.entry.label} · 未验证，聊天不可用`

  const missingKeys = providers.filter((p) => p.keyAvailable === false)
  const billing = providers.filter((p) => tested[p.id] && !tested[p.id].ok && tested[p.id].kind === 'billing')
  const invalidDefaults = CAP_META.filter((c) => {
    const key = defaults[c.cap]
    if (!key) return false
    const m = models.find((x) => x.key === key)
    return !m || !modelHasCap(m, c.cap) || !isRunnableModel(m)
  })

  const filteredModels = useMemo(() => {
    const q = modelSearch.trim().toLowerCase()
    return models.filter((m) => {
      if (q && !`${m.label} ${m.model}`.toLowerCase().includes(q)) return false
      if (providerFilter !== 'all' && m.provider !== providerFilter) return false
      if (capFilter !== 'all' && !modelHasCap(m, capFilter)) return false
      return true
    })
  }, [models, modelSearch, providerFilter, capFilter])

  const settingsDraft = useMemo(
    () => ({ providers, models, defaults, stageModels } as AppSettings),
    [providers, models, defaults, stageModels],
  )

  const installedSkillIds = useMemo(() => new Set(skillRows.map((r) => r.record.id)), [skillRows])
  const installedSkillSlugs = useMemo(() => {
    const s = new Set<string>()
    for (const r of skillRows) {
      const h = r.record.skillhub
      if (h?.slug) s.add(`${h.namespace || ''}:${h.slug}`)
    }
    return s
  }, [skillRows])

  const refreshAdapters = async () => {
    setAdapterError('')
    try {
      const r = await listCreativeAdapters()
      setAdapters(r.adapters)
    } catch (e) {
      setAdapterError((e as Error).message || String(e))
    }
  }

  const setIngest = (patch: Partial<NonNullable<CreativeSettings['ingest']>>) => {
    setCreative((prev) => ({
      ...prev,
      ingest: {
        ...(prev.ingest || {}),
        ...patch,
        ytdlp: { ...(prev.ingest?.ytdlp || {}), ...(patch.ytdlp || {}) },
        dtk: { ...(prev.ingest?.dtk || {}), ...(patch.dtk || {}) },
      },
    }))
  }

  const detectReverseTool = async (force = true) => {
    setReverseProbing(true)
    try {
      const r = await getReverseHealth({ bin: creative.reverseTool?.bin || '', force })
      setReverseHealth(r.health)
      if (!r.health.ok && r.health.reason === 'not-installed') {
        toast('未找到 rea-video；反推功能不可用，其它功能不受影响')
      }
    } catch (e) {
      setReverseHealth({
        ok: false,
        path: null,
        reason: 'probe-failed',
        message: (e as Error).message || String(e),
        version: '',
      })
    } finally {
      setReverseProbing(false)
    }
  }

  const setReverseTool = (patch: Partial<NonNullable<CreativeSettings['reverseTool']>>) => {
    setCreative((prev) => ({
      ...prev,
      reverseTool: { ...(prev.reverseTool || {}), ...patch },
    }))
  }

  const patchStock = (id: StockProviderId, patch: Partial<NonNullable<StockSettings['providers'][StockProviderId]>>) =>
    setStock((prev) => ({
      providers: {
        ...prev.providers,
        [id]: { enabled: false, baseUrl: '', hasApiKey: false, ...(prev.providers[id] || {}), ...patch },
      },
    }))

  const testStock = async () => {
    setStockTesting(true)
    try {
      await saveSettings({ stock } as Partial<AppSettings>)
      const list = await fetchStockProviders()
      setStockStatus(Object.fromEntries(list.map((p) => [p.id, { ok: p.ok, reason: p.reason, keyFromEnv: p.keyFromEnv }])))
      const bad = list.filter((p) => !p.ok)
      toast(bad.length ? `${bad.length} 个来源不可用` : '全部来源可用')
    } catch (e) {
      toast((e as Error).message || '检测失败')
    } finally {
      setStockTesting(false)
    }
  }

  const testKnowledgeConnection = async () => {
    setKnowledgeTesting(true)
    setKnowledgeTestResult(null)
    setKnowledgeTestError('')
    try {
      const saved = await saveSettings({
        knowledge: {
          baseUrl: knowledge.baseUrl,
          enabled: knowledge.enabled,
          ...(knowledge.llmModel ? { llmModel: knowledge.llmModel } : {}),
          ...(knowledgeKeyInput.trim() ? { apiKey: knowledgeKeyInput.trim() } : {}),
        },
      } as Partial<AppSettings>)
      const nextKnowledge: KnowledgeSettingsView = {
        baseUrl: saved.knowledge?.baseUrl || '',
        enabled: Boolean(saved.knowledge?.enabled),
        hasApiKey: Boolean(saved.knowledge?.hasApiKey),
        llmModel: saved.knowledge?.llmModel || '',
        builtin: Boolean(saved.knowledge?.builtin),
        compact: saved.knowledge?.compact,
        defaultBaseUrl: saved.knowledge?.defaultBaseUrl,
      }
      setKnowledge(nextKnowledge)
      setKnowledgeKeyInput('')
      if (savedSnapshotRef.current) {
        savedSnapshotRef.current = {
          ...savedSnapshotRef.current,
          knowledge: cloneSnapshot(nextKnowledge),
        }
        setBaseline(
          computeDraftHash({
            ...savedSnapshotRef.current,
            knowledgeKeyInput: '',
          }),
        )
      }
      const r = await testKnowledge()
      setKnowledgeTestResult(r)
      toast(`连接成功：上游有 ${r.workspaceCount} 个知识库`)
    } catch (e) {
      setKnowledgeTestError((e as Error).message || '检测失败')
    } finally {
      setKnowledgeTesting(false)
    }
  }

  const refreshKnowledgeSettings = async () => {
    try {
      const view = await getKnowledgeSettings()
      setKnowledge(view)
      if (savedSnapshotRef.current && !dirty) {
        savedSnapshotRef.current = {
          ...savedSnapshotRef.current,
          knowledge: cloneSnapshot(view),
        }
        setBaseline(computeDraftHash({ ...savedSnapshotRef.current, knowledgeKeyInput: '' }))
      }
    } catch {
      /* 读取失败不阻塞面板；保存时会再报一次 */
    }
  }

  const saveWithKnowledge = async (patch: {
    baseUrl?: string
    apiKey?: string
    clearApiKey?: boolean
    enabled?: boolean
  }) => {
    try {
      const saved = await saveSettings({ knowledge: patch } as Partial<AppSettings>)
      const nextKnowledge: KnowledgeSettingsView = {
        baseUrl: saved.knowledge?.baseUrl || '',
        enabled: Boolean(saved.knowledge?.enabled),
        hasApiKey: Boolean(saved.knowledge?.hasApiKey),
        llmModel: saved.knowledge?.llmModel || '',
        builtin: Boolean(saved.knowledge?.builtin),
        compact: saved.knowledge?.compact,
        defaultBaseUrl: saved.knowledge?.defaultBaseUrl,
      }
      setKnowledge(nextKnowledge)
      setKnowledgeKeyInput('')
      if (savedSnapshotRef.current) {
        savedSnapshotRef.current = {
          ...savedSnapshotRef.current,
          knowledge: cloneSnapshot(nextKnowledge),
        }
        setBaseline(computeDraftHash({ ...savedSnapshotRef.current, knowledgeKeyInput: '' }))
      }
      onSaved?.()
    } catch (e) {
      toast((e as Error).message || '知识库设置保存失败')
    }
  }

  const skillSourceLabel = (source: SkillTextRecord['source']) => {
    if (source === 'override') return '用户覆盖'
    if (source === 'skillhub') return 'SkillHub'
    if (source === 'upload') return '本地上传'
    return '内置'
  }

  return {
    providers,
    setProviders,
    models,
    setModels,
    defaults,
    setDefaults,
    stageModels,
    setStageModels,
    stageMaxTokens,
    setStageMaxTokens,
    pricing,
    setPricing,
    agentLimits,
    setAgentLimits,
    agentHostMode,
    setAgentHostMode,
    creative,
    setCreative,
    creativeFromEnv,
    stock,
    setStock,
    stockStatus,
    setStockStatus,
    stockTesting,
    setStockTesting,
    knowledge,
    setKnowledge,
    knowledgeKeyInput,
    setKnowledgeKeyInput,
    knowledgeTesting,
    knowledgeTestResult,
    knowledgeTestError,
    testKnowledgeConnection,
    refreshKnowledgeSettings,
    saveWithKnowledge,
    adapters,
    setAdapters,
    adapterError,
    setAdapterError,
    lipSync,
    setLipSync,
    customVoices,
    setCustomVoices,
    voiceModelKey,
    setVoiceModelKey,
    voiceList,
    setVoiceList,
    voiceLoading,
    setVoiceLoading,
    voiceError,
    setVoiceError,
    voicePreview,
    setVoicePreview,
    voiceForm,
    setVoiceForm,
    apiKey,
    setApiKey,
    rules,
    setRules,
    skillRows,
    setSkillRows,
    skillEdits,
    setSkillEdits,
    skillBusy,
    setSkillBusy,
    skillsSubview,
    setSkillsSubview,
    skillSourceLabel,
    dbFile,
    setDbFile,
    loading,
    setLoading,
    saving,
    setSaving,
    testing,
    setTesting,
    tested,
    setTested,
    baseline,
    setBaseline,
    hub,
    setHub,
    pane,
    setPane,
    highlightedId,
    scrollContainerRef,
    openHub,
    openSettingsPane,
    jumpToTarget,
    resetDraft,
    addMenu,
    setAddMenu,
    catalogProvider,
    setCatalogProvider,
    modelSearch,
    setModelSearch,
    providerFilter,
    setProviderFilter,
    capFilter,
    setCapFilter,
    expandedModel,
    setExpandedModel,
    refreshVoices,
    refreshSkills,
    applySkillRecord,
    patchSkillEdit,
    saveOneSkill,
    resetOneSkill,
    uninstallOneSkill,
    save,
    patchProvider,
    patchModel,
    runTest,
    addProviderFromPreset,
    toggleProviderCap,
    removeProvider,
    removeModel,
    toggleModelCap,
    addModel,
    openCatalog,
    applyCatalog,
    refreshAdapters,
    setIngest,
    setReverseTool,
    reverseHealth,
    reverseProbing,
    detectReverseTool,
    patchStock,
    testStock,
    sceneResolution,
    sceneCapability,
    sceneCapabilityText,
    missingKeys,
    billing,
    invalidDefaults,
    filteredModels,
    settingsDraft,
    installedSkillIds,
    installedSkillSlugs,
    dirty,
    hash,
    currentProjectName,
    onProjectsDeleted,
    toast,
    onSaved,
    initialSection,
  }
}

export type SettingsWorkbench = ReturnType<typeof useSettingsWorkbench>
