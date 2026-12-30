import type { CSSProperties, ReactNode } from 'react'
import SideNav from './SideNav'
import { globalNavItemOf, navItemOf, type ViewId } from './nav'

export type AppShellProps = {
  view: ViewId
  projectTitle: string
  onNavigate: (view: ViewId) => void
  onReturnHub: () => void
  /** 左栏顶部的项目身份块（含项目菜单） */
  projectSlot: ReactNode
  /** 头部的集选择器；没有集概念的视图传 null */
  episodeSlot: ReactNode | null
  /** 头部右端全局工具（任务中心、导出等） */
  globalTools: ReactNode
  /** 左栏底部全局工具（主题开关） */
  railFooter: ReactNode
  counts?: Partial<Record<'characters' | 'assets', number>>
  collapsed: boolean
  onToggleCollapsed: () => void
  /** 灰度关闭的视图：左栏不显示入口 */
  hiddenViews?: ViewId[]
  /** 入口的提前意图（指针悬停 / 键盘聚焦），用于预热重视图 */
  onIntent?: (view: ViewId) => void
  /** 全局页面入口（案例库 / 知识库 / Bot 协作 / 学院 / 计费与账单）：目标 hash */
  onOpenGlobal?: (hash: string) => void
  /** 当前全局页的 hash（项目视图下为空），用于左栏高亮与顶栏面包屑 */
  activeGlobal?: string
  /** 全局页自定义面包屑文案；不传则回落到全局导航项 label */
  globalCrumb?: string
  /** 附加到最外层 .app 容器的 className（如 cases-global / academy-global） */
  shellClassName?: string
  /** 附加到最外层 .app 容器的 data-* 属性 */
  shellDataAttrs?: Record<string, string | boolean | undefined>
  /** 附加到 .app-main 内容区的内联样式 */
  mainStyle?: CSSProperties
  /** 当前用户是否为管理员；控制左栏系统设置与计费后台入口可见性 */
  isAdmin?: boolean
  children: ReactNode
}

/**
 * 工作区外壳：头部（面包屑 + 集选择器 + 全局工具）+ 左栏 + 内容列。
 *
 * 项目视图与高频全局页（案例库 / 知识库 / Bot 协作 / 学院）统一共用此外壳，
 * 切换时保留同一套左侧导航栏与一致的顶栏框架，避免跳出壳子产生割裂感。
 */
export default function AppShell({
  view,
  projectTitle,
  onNavigate,
  onReturnHub,
  projectSlot,
  episodeSlot,
  globalTools,
  railFooter,
  counts,
  collapsed,
  onToggleCollapsed,
  hiddenViews = [],
  onIntent,
  onOpenGlobal,
  activeGlobal,
  globalCrumb,
  shellClassName,
  shellDataAttrs,
  mainStyle,
  isAdmin = false,
  children,
}: AppShellProps) {
  const item = navItemOf(view)
  const globalItem = activeGlobal ? globalNavItemOf(activeGlobal) : undefined
  const isGlobalPage = Boolean(activeGlobal)
  const appClassName = shellClassName ? `app ${shellClassName}` : 'app'

  return (
    <div
      className={appClassName}
      data-rail={collapsed ? 'collapsed' : 'expanded'}
      {...shellDataAttrs}
    >
      <header className="topbar">
        <nav className="crumbs" aria-label="位置">
          <button type="button" className="crumb crumb-hub" onClick={onReturnHub} title="返回项目大厅">
            项目
          </button>
          <span className="crumb-sep" aria-hidden>
            /
          </span>
          {isGlobalPage ? (
            <span className="crumb crumb-view" aria-current="page">
              {globalCrumb || globalItem?.label || ''}
            </span>
          ) : (
            <>
              <span className="crumb crumb-project" title={projectTitle}>
                {projectTitle}
              </span>
              <span className="crumb-sep" aria-hidden>
                /
              </span>
              <span className="crumb crumb-view" aria-current="page">
                {item.crumb}
              </span>
            </>
          )}
        </nav>

        {!isGlobalPage && episodeSlot && <div className="topbar-ep">{episodeSlot}</div>}

        <div className="spacer" />
        <div className="topbar-tools">{globalTools}</div>
      </header>

      <div className="app-body">
        <SideNav
          view={view}
          hiddenViews={hiddenViews}
          onIntent={onIntent}
          onNavigate={onNavigate}
          onOpenGlobal={onOpenGlobal}
          activeGlobal={activeGlobal}
          isAdmin={isAdmin}
          projectSlot={projectSlot}
          collapsed={collapsed}
          onToggleCollapsed={onToggleCollapsed}
          onReturnHub={onReturnHub}
          counts={counts}
          footer={railFooter}
        />
        <div className="app-main" style={mainStyle}>
          {children}
        </div>
      </div>
    </div>
  )
}
