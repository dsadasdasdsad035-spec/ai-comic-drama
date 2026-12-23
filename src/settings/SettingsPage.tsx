import { useEffect, useMemo, useRef, useState } from 'react'
import {
  AlertTriangle,
  ArrowLeft,
  Blocks,
  ChevronRight,
  Clapperboard,
  Cpu,
  Database,
  HardDrive,
  LogIn,
  Search,
  ShieldAlert,
  X,
} from 'lucide-react'
import CatalogDialog from './CatalogDialog'
import { SettingsPaneSwitch } from './hubs/SettingsPaneSwitch'
import {
  HUB_NAV,
  searchSettingsEntries,
  type SettingsHubIcon,
  type SettingsInitialSection,
  type SettingsSearchEntry,
} from './settingsNav'
import { useSettingsWorkbench } from './useSettingsWorkbench'
import '../billing/billing.css'

export type { SettingsInitialSection }

type Props = {
  toast: (m: string) => void
  onSaved?: () => void
  currentProjectName?: string
  onProjectsDeleted?: (names: string[]) => void | Promise<void>
  initialSection?: SettingsInitialSection
  /** 仅管理员允许加载与修改系统设置；非管理员直访时拦截，不发起配置读写请求 */
  isAdmin?: boolean
  /** 会话权限探测中：等待确定后再决定渲染守卫还是工作台 */
  authLoading?: boolean
  /** 是否已登录；用于未登录时额外提供「前往登录」快捷按钮 */
  isAuthenticated?: boolean
  /** 一键返回创作（画布/概览） */
  onBackToCreate?: () => void
  /** 前往登录/账号页 */
  onOpenAccount?: () => void
}

function HubIcon({ name }: { name: SettingsHubIcon }) {
  const props = { size: 15, className: 'st-nav-icon', 'aria-hidden': true as const }
  switch (name) {
    case 'Cpu':
      return <Cpu {...props} />
    case 'Clapperboard':
      return <Clapperboard {...props} />
    case 'Blocks':
      return <Blocks {...props} />
    case 'Database':
      return <Database {...props} />
    case 'HardDrive':
      return <HardDrive {...props} />
  }
}

export default function SettingsPage(props: Props) {
  if (props.authLoading) {
    return (
      <main className="settings">
        <div className="wb-empty">正在验证访问权限…</div>
      </main>
    )
  }

  if (!props.isAdmin) {
    return (
      <main className="settings bp-guard-page" data-settings-forbidden>
        <section className="bp-guard-card" role="region" aria-labelledby="settings-guard-title">
          <div className="bp-guard-icon" aria-hidden="true">
            <ShieldAlert size={24} />
          </div>
          <h2 id="settings-guard-title" className="bp-guard-title">
            仅管理员可访问系统设置
          </h2>
          <p className="bp-guard-desc">
            模型渠道、API Key、默认模型路由与系统级配置仅对平台管理员开放。您的个人余额、在线充值与消费明细均可在顶部账户中心直接查看与操作。
          </p>
          <div className="bp-guard-actions">
            {props.onBackToCreate && (
              <button
                type="button"
                className="bp-btn bp-btn-primary"
                data-settings-guard-back
                onClick={props.onBackToCreate}
              >
                <ArrowLeft size={14} aria-hidden />
                返回创作
              </button>
            )}
            {!props.isAuthenticated && props.onOpenAccount && (
              <button
                type="button"
                className="bp-btn"
                onClick={props.onOpenAccount}
              >
                <LogIn size={14} aria-hidden />
                前往登录
              </button>
            )}
          </div>
        </section>
      </main>
    )
  }

  return <SettingsWorkbenchView {...props} />
}

function SettingsWorkbenchView(props: Props) {
  const wb = useSettingsWorkbench(props)
  const [searchQuery, setSearchQuery] = useState('')
  const [searchOpen, setSearchOpen] = useState(false)
  const [activeIdx, setActiveIdx] = useState(0)
  const searchWrapRef = useRef<HTMLDivElement | null>(null)
  const searchInputRef = useRef<HTMLInputElement | null>(null)

  // 动态补充当前已配置的渠道名，方便用户直接搜渠道名定位
  const dynamicEntries = useMemo<SettingsSearchEntry[]>(() => {
    return wb.providers.map((p) => ({
      targetId: `provider-${p.id}`,
      hub: 'models',
      hubLabel: '模型与渠道',
      anchor: 'providers',
      sectionLabel: '渠道与 API Key',
      title: `渠道 · ${p.label}`,
      subtitle: `${p.baseUrl || p.kind}（API Key 与连通测试）`,
      keywords: [p.id, p.label, p.kind, p.note || '', '渠道', 'key'],
    }))
  }, [wb.providers])

  const searchResults = useMemo(
    () => searchSettingsEntries(searchQuery, dynamicEntries),
    [searchQuery, dynamicEntries],
  )

  useEffect(() => {
    setActiveIdx(0)
  }, [searchQuery])

  // 全局快捷键 ⌘K / Ctrl+K 聚焦设置搜索；点击外部或按 Esc 关闭下拉
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        searchInputRef.current?.focus()
        searchInputRef.current?.select()
        setSearchOpen(true)
      }
    }
    const onPointerDown = (e: MouseEvent) => {
      if (searchWrapRef.current && !searchWrapRef.current.contains(e.target as Node)) {
        setSearchOpen(false)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    document.addEventListener('mousedown', onPointerDown)
    return () => {
      window.removeEventListener('keydown', onKeyDown)
      document.removeEventListener('mousedown', onPointerDown)
    }
  }, [])

  const pickSearchResult = (entry: SettingsSearchEntry) => {
    setSearchOpen(false)
    setSearchQuery('')
    wb.jumpToTarget({ hub: entry.hub, anchor: entry.anchor, targetId: entry.targetId })
  }

  if (wb.loading) {
    return (
      <main className="settings">
        <div className="wb-empty">加载中…</div>
      </main>
    )
  }

  const hasAnomalies =
    wb.missingKeys.length > 0 || wb.billing.length > 0 || wb.invalidDefaults.length > 0

  return (
    <main className="settings settings-shell" data-settings-hub={wb.hub}>
      {/* 左侧 220px 极简一级导航 */}
      <aside className="st-nav" aria-label="设置分组">
        <div className="st-nav-head">
          <h2>设置</h2>
        </div>
        <nav className="st-nav-list">
          {HUB_NAV.map((h) => {
            const active = wb.hub === h.id
            return (
              <button
                key={h.id}
                type="button"
                data-settings-hub={h.id}
                className={active ? 'on' : ''}
                aria-current={active ? 'page' : undefined}
                onClick={() => wb.openHub(h.id)}
              >
                <HubIcon name={h.icon} />
                <span className="st-nav-label">{h.label}</span>
                {h.id === 'models' && (
                  <span className="st-nav-counts" title="渠道 · 模型">
                    {wb.providers.length}·{wb.models.length}
                  </span>
                )}
              </button>
            )
          })}
        </nav>
      </aside>

      {/* 右侧主区域：52px 搜索顶栏 + 720px 单列居中表单流 + 吸底保存条 */}
      <div className="st-main" data-settings-pane={wb.pane}>
        <header className="st-search-topbar">
          <div className="st-search-inner" ref={searchWrapRef}>
            <div className={`st-global-search${searchOpen ? ' is-open' : ''}`}>
              <Search size={14} className="st-global-search-icon" aria-hidden />
              <input
                ref={searchInputRef}
                type="text"
                role="combobox"
                aria-expanded={searchOpen && Boolean(searchQuery.trim())}
                aria-controls="st-search-listbox"
                aria-label="全局搜索设置项"
                data-settings-global-search
                className="st-global-search-input"
                placeholder="搜索设置项（如：模型、Key、音色、口型、MCP、清理…）"
                value={searchQuery}
                onFocus={() => setSearchOpen(true)}
                onChange={(e) => {
                  setSearchQuery(e.target.value)
                  setSearchOpen(true)
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Escape') {
                    e.preventDefault()
                    setSearchOpen(false)
                    searchInputRef.current?.blur()
                  } else if (e.key === 'ArrowDown' && searchResults.length > 0) {
                    e.preventDefault()
                    setActiveIdx((i) => (i + 1) % searchResults.length)
                  } else if (e.key === 'ArrowUp' && searchResults.length > 0) {
                    e.preventDefault()
                    setActiveIdx((i) => (i - 1 + searchResults.length) % searchResults.length)
                  } else if (e.key === 'Enter' && searchResults.length > 0) {
                    e.preventDefault()
                    pickSearchResult(searchResults[activeIdx] || searchResults[0])
                  }
                }}
              />
              {searchQuery ? (
                <button
                  type="button"
                  className="st-global-search-clear"
                  aria-label="清空搜索"
                  onClick={() => {
                    setSearchQuery('')
                    searchInputRef.current?.focus()
                  }}
                >
                  <X size={13} aria-hidden />
                </button>
              ) : (
                <kbd className="st-global-search-kbd" aria-hidden>
                  ⌘K
                </kbd>
              )}
            </div>

            {searchOpen && searchQuery.trim() ? (
              <div
                id="st-search-listbox"
                role="listbox"
                className="st-search-dropdown"
                data-settings-search-results
              >
                {searchResults.length === 0 ? (
                  <div className="st-search-empty">未找到匹配「{searchQuery.trim()}」的设置项</div>
                ) : (
                  searchResults.map((entry, idx) => (
                    <button
                      key={`${entry.hub}-${entry.targetId}-${idx}`}
                      type="button"
                      role="option"
                      aria-selected={idx === activeIdx}
                      className={`st-search-option${idx === activeIdx ? ' is-active' : ''}`}
                      onMouseEnter={() => setActiveIdx(idx)}
                      onClick={() => pickSearchResult(entry)}
                    >
                      <div className="st-search-option-top">
                        <span className="st-search-option-group">{entry.hubLabel}</span>
                        <ChevronRight size={12} className="st-search-option-sep" aria-hidden />
                        <span className="st-search-option-title">{entry.title}</span>
                      </div>
                      <div className="st-search-option-sub">{entry.subtitle}</div>
                    </button>
                  ))
                )}
              </div>
            ) : null}
          </div>
        </header>

        <div
          ref={wb.scrollContainerRef}
          className={`st-scroll${wb.dirty ? ' has-dirty-bar' : ''}`}
        >
          <div className="st-content">
            {/* 轻量异常条：正常态彻底隐藏，仅存在异常时显露 */}
            {hasAnomalies ? (
              <div className="st-alert-bar" role="status" data-settings-alert-bar>
                <AlertTriangle size={14} className="st-alert-bar-icon" aria-hidden />
                {wb.missingKeys.length > 0 && (
                  <button
                    type="button"
                    className="st-status-chip bad"
                    onClick={() => wb.openSettingsPane('providers')}
                  >
                    缺 Key {wb.missingKeys.length}
                  </button>
                )}
                {wb.billing.length > 0 && (
                  <button
                    type="button"
                    className="st-status-chip bad"
                    onClick={() => wb.openSettingsPane('providers')}
                  >
                    余额不足 {wb.billing.length}
                  </button>
                )}
                {wb.invalidDefaults.length > 0 && (
                  <button
                    type="button"
                    className="st-status-chip warn"
                    onClick={() => wb.openSettingsPane('routing')}
                  >
                    失效默认 {wb.invalidDefaults.length}
                  </button>
                )}
              </div>
            ) : null}

            <SettingsPaneSwitch hub={wb.hub} wb={wb} />
          </div>
        </div>

        {/* 吸底保存条（Dirty Bar）：仅存在未保存更改时浮现 */}
        {wb.dirty ? (
          <div className="st-dirty-bar" role="region" aria-label="未保存更改" data-settings-dirty-bar>
            <div className="st-dirty-bar-inner">
              <div className="st-dirty-bar-status">
                <span className="st-dirty-dot" aria-hidden />
                <span>有未保存的更改</span>
              </div>
              <div className="st-dirty-bar-actions">
                <button
                  type="button"
                  className="st-btn st-btn--secondary"
                  disabled={wb.saving}
                  onClick={wb.resetDraft}
                >
                  放弃更改
                </button>
                <button
                  type="button"
                  className="st-btn st-btn--primary"
                  disabled={wb.saving}
                  onClick={() => void wb.save()}
                >
                  {wb.saving ? '保存中…' : '保存设置'}
                </button>
              </div>
            </div>
          </div>
        ) : null}
      </div>

      {wb.catalogProvider && (
        <CatalogDialog
          provider={wb.catalogProvider}
          models={wb.models}
          onClose={() => wb.setCatalogProvider(null)}
          onApply={wb.applyCatalog}
        />
      )}
    </main>
  )
}
