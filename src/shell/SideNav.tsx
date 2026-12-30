import type { ReactNode } from 'react'
import { ChevronLeft, PanelLeftClose, PanelLeftOpen } from 'lucide-react'
import {
  BILLING_ADMIN_NAV_ITEM,
  GLOBAL_NAV_ITEMS,
  getVisibleNavItems,
  NAV_GROUPS,
  type ViewId,
} from './nav'

export type SideNavProps = {
  view: ViewId
  onNavigate: (view: ViewId) => void
  /** 当前项目名块；由外壳注入，左栏自己不知道项目从哪来 */
  projectSlot: ReactNode
  /** 折叠状态：外壳统一持有，左栏只负责呈现 */
  collapsed: boolean
  onToggleCollapsed: () => void
  onReturnHub: () => void
  /** 角色 / 素材数量徽标 */
  counts?: Partial<Record<'characters' | 'assets', number>>
  /** 底部全局工具（主题开关等） */
  footer: ReactNode
  /** 被灰度开关关掉的视图：不渲染入口，避免点进去才报错 */
  hiddenViews?: ViewId[]
  /**
   * 入口的「提前意图」上报：指针悬停或键盘聚焦。
   *
   * 用来在点击之前预热对应的重视图（目前只有创意会话用到）。
   * 只当作加速信号，不影响导航本身；不传就是纯静态导航。
   */
  onIntent?: (view: ViewId) => void
  /**
   * 打开全局页面（知识库）。与 `onNavigate` 分开：那个只认项目视图 id，
   * 而知识库是 `#/knowledge` 这种全局 hash，不需要也不该带着项目走。
   */
  onOpenGlobal?: (hash: string) => void
  /** 当前是否停在某个全局页；用于高亮（项目视图下为空） */
  activeGlobal?: string
  /** 当前用户是否为管理员；非管理员彻底隐藏系统设置与计费管理后台入口 */
  isAdmin?: boolean
}

/**
 * 项目工作区左栏。
 *
 * 只放项目身份、项目菜单、视图导航与全局工具；视图自己的范围/设置/动作
 * 一律留在内容列的视图工具条里，避免左栏随着某个视图膨大。
 * 折叠态用 `data-collapsed` 驱动 CSS，标签隐藏但 aria-label 保留。
 */
export default function SideNav({
  view,
  onNavigate,
  projectSlot,
  collapsed,
  onToggleCollapsed,
  onReturnHub,
  counts = {},
  footer,
  hiddenViews = [],
  onIntent,
  onOpenGlobal,
  activeGlobal = '',
  isAdmin = false,
}: SideNavProps) {
  const visibleNavItems = getVisibleNavItems({ isAdmin, hiddenViews })
  const mainGroups = NAV_GROUPS.filter((g) => g.id !== 'system')
  const systemGroup = NAV_GROUPS.find((g) => g.id === 'system')
  const systemNavItems = visibleNavItems.filter((i) => i.group === 'system')
  const showBillingAdmin = Boolean(onOpenGlobal && isAdmin)

  return (
    <aside className="rail" data-collapsed={collapsed ? 'true' : 'false'} aria-label="项目导航">
      <div className="rail-head">
        {projectSlot}
        <button
          type="button"
          className="rail-hub-back"
          onClick={onReturnHub}
          title="返回项目大厅"
          aria-label="返回项目大厅"
        >
          <ChevronLeft size={14} aria-hidden />
          <span className="rail-label">项目大厅</span>
        </button>
      </div>

      <nav className="rail-nav viewtabs" aria-label="项目视图">
        {mainGroups.map((group) => {
          const items = visibleNavItems.filter((i) => i.group === group.id)
          if (!items.length) return null
          return (
            <div className="rail-group" role="group" aria-label={group.label} key={group.id}>
              <div className="rail-group-title" aria-hidden>
                {group.label}
              </div>
              {items.map((item) => {
                const count = item.countKey ? counts[item.countKey] : undefined
                const active = !activeGlobal && item.id === view
                const Icon = item.icon
                return (
                  <button
                    key={item.id}
                    type="button"
                    className={active ? 'rail-item on' : 'rail-item'}
                    aria-current={active ? 'page' : undefined}
                    aria-label={item.label}
                    title={item.label}
                    onPointerEnter={() => onIntent?.(item.id)}
                    // 键盘用户不会触发 pointerenter：没有这一条就等于把无障碍用户排除在预热之外
                    onFocus={() => onIntent?.(item.id)}
                    onClick={() => onNavigate(item.id)}
                  >
                    <Icon size={16} aria-hidden className="rail-icon" />
                    <span className="rail-label">{item.label}</span>
                    {typeof count === 'number' && count > 0 ? (
                      <span className="rail-count">{count}</span>
                    ) : null}
                  </button>
                )
              })}
            </div>
          )
        })}
        {onOpenGlobal && GLOBAL_NAV_ITEMS.length ? (
          <div className="rail-group" role="group" aria-label="创作辅助" key="global">
            <div className="rail-group-title" aria-hidden>
              创作辅助
            </div>
            {GLOBAL_NAV_ITEMS.map((item) => {
              const Icon = item.icon
              const active = Boolean(activeGlobal) && item.hash === activeGlobal
              return (
                <button
                  key={item.id}
                  type="button"
                  className={active ? 'rail-item on' : 'rail-item'}
                  data-global-nav={item.id}
                  aria-current={active ? 'page' : undefined}
                  aria-label={item.label}
                  title={item.label}
                  onClick={() => onOpenGlobal(item.hash)}
                >
                  <Icon size={16} aria-hidden className="rail-icon" />
                  <span className="rail-label">{item.label}</span>
                </button>
              )
            })}
          </div>
        ) : null}
        {systemGroup && (systemNavItems.length > 0 || showBillingAdmin) ? (
          <div className="rail-group" role="group" aria-label={systemGroup.label} key={systemGroup.id}>
            <div className="rail-group-title" aria-hidden>
              {systemGroup.label}
            </div>
            {systemNavItems.map((item) => {
              const active = !activeGlobal && item.id === view
              const Icon = item.icon
              return (
                <button
                  key={item.id}
                  type="button"
                  className={active ? 'rail-item on' : 'rail-item'}
                  aria-current={active ? 'page' : undefined}
                  aria-label={item.label}
                  title={item.label}
                  onClick={() => onNavigate(item.id)}
                >
                  <Icon size={16} aria-hidden className="rail-icon" />
                  <span className="rail-label">{item.label}</span>
                </button>
              )
            })}
            {showBillingAdmin && onOpenGlobal ? (
              <button
                key={BILLING_ADMIN_NAV_ITEM.id}
                type="button"
                className={
                  Boolean(activeGlobal) && BILLING_ADMIN_NAV_ITEM.hash === activeGlobal
                    ? 'rail-item on'
                    : 'rail-item'
                }
                data-global-nav={BILLING_ADMIN_NAV_ITEM.id}
                aria-current={
                  Boolean(activeGlobal) && BILLING_ADMIN_NAV_ITEM.hash === activeGlobal
                    ? 'page'
                    : undefined
                }
                aria-label={BILLING_ADMIN_NAV_ITEM.label}
                title={BILLING_ADMIN_NAV_ITEM.label}
                onClick={() => onOpenGlobal(BILLING_ADMIN_NAV_ITEM.hash)}
              >
                <BILLING_ADMIN_NAV_ITEM.icon size={16} aria-hidden className="rail-icon" />
                <span className="rail-label">{BILLING_ADMIN_NAV_ITEM.label}</span>
              </button>
            ) : null}
          </div>
        ) : null}
      </nav>

      <div className="rail-foot">
        {footer}
        <button
          type="button"
          className="rail-collapse"
          onClick={onToggleCollapsed}
          aria-pressed={collapsed}
          title={collapsed ? '展开侧栏 [ ' : '折叠侧栏 [ '}
          aria-label={collapsed ? '展开侧栏' : '折叠侧栏'}
        >
          {collapsed ? (
            <PanelLeftOpen size={15} aria-hidden />
          ) : (
            <PanelLeftClose size={15} aria-hidden />
          )}
          <span className="rail-label">折叠</span>
        </button>
      </div>
    </aside>
  )
}
