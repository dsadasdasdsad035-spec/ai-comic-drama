import { Monitor, Moon, Sun } from 'lucide-react'
import { useTheme, type ThemePreference } from './theme'

const OPTIONS: Array<{
  value: ThemePreference
  label: string
  Icon: typeof Moon
}> = [
  { value: 'night', label: '暗色', Icon: Moon },
  { value: 'day', label: '亮色', Icon: Sun },
  { value: 'system', label: '系统', Icon: Monitor },
]

/**
 * 顶栏三态分段胶囊主题切换（暗色 / 亮色 / 跟随系统）。
 * 保留可见文字与 aria-pressed 语义状态。
 */
export default function ThemeToggle() {
  const { preference, setPreference } = useTheme()
  return (
    <div className="theme-toggle" role="group" aria-label="显示模式">
      {OPTIONS.map(({ value, label, Icon }) => {
        const active = preference === value
        return (
          <button
            key={value}
            type="button"
            data-theme-mode={value}
            className={active ? 'on' : ''}
            aria-pressed={active}
            onClick={() => setPreference(value)}
          >
            <Icon size={13} strokeWidth={1.9} aria-hidden="true" />
            <span>{label}</span>
          </button>
        )
      })}
    </div>
  )
}
