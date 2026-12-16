import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react'

export type ThemeMode = 'day' | 'night'
export type ThemePreference = 'night' | 'day' | 'system'

export const THEME_KEY = 'storyboard-theme'

export type ThemeColors = {
  canvasDot: string
  minimapBg: string
  minimapNode: string
  minimapMask: string
  konvaBlank: string
  konvaGuide: string
  edgeCut: string
  edgeTransition: string
  edgeFlashback: string
  edgeBranch: string
  /** 边界已变需要重生成的转场线描边：刻意用橙而非 --warn 的琥珀，避免与「分支」线撞色 */
  edgeStale: string
}

/** React Flow / Konva 不解析 CSS 变量，这些颜色必须给出具体值（ChatGPT 中性灰双主题） */
export const THEME_COLORS: Record<ThemeMode, ThemeColors> = {
  night: {
    canvasDot: '#333333',
    minimapBg: '#171717',
    minimapNode: '#3a3a3a',
    minimapMask: 'rgba(15, 15, 15, 0.72)',
    konvaBlank: '#171717',
    konvaGuide: '#ececec',
    edgeCut: '#10a37f',
    edgeTransition: '#22c55e',
    edgeFlashback: '#c084fc',
    edgeBranch: '#f59e0b',
    edgeStale: '#f97316',
  },
  day: {
    canvasDot: '#d4d4d8',
    minimapBg: '#f9f9f9',
    minimapNode: '#d1d5db',
    minimapMask: 'rgba(255, 255, 255, 0.72)',
    konvaBlank: '#f4f4f4',
    konvaGuide: 'rgba(13, 13, 13, 0.55)',
    edgeCut: '#0d8f6f',
    edgeTransition: '#15803d',
    edgeFlashback: '#7e22ce',
    edgeBranch: '#b45309',
    edgeStale: '#c2410c',
  },
}

export function applyTheme(mode: ThemeMode) {
  document.documentElement.dataset.theme = mode
  document.documentElement.style.colorScheme = mode === 'day' ? 'light' : 'dark'
}

function readStoredPreference(): ThemePreference {
  try {
    const v = localStorage.getItem(THEME_KEY)
    if (v === 'day' || v === 'night' || v === 'system') return v
  } catch {
    /* ignore */
  }
  return 'night'
}

function getSystemTheme(): ThemeMode {
  try {
    return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'night' : 'day'
  } catch {
    return 'night'
  }
}

function resolveTheme(pref: ThemePreference): ThemeMode {
  return pref === 'system' ? getSystemTheme() : pref
}

type ThemeContextValue = {
  theme: ThemeMode
  preference: ThemePreference
  colors: ThemeColors
  setTheme: (pref: ThemePreference) => void
  setPreference: (pref: ThemePreference) => void
}

const ThemeContext = createContext<ThemeContextValue>({
  theme: 'night',
  preference: 'night',
  colors: THEME_COLORS.night,
  setTheme: () => {},
  setPreference: () => {},
})

export function ThemeProvider({ children }: { children: ReactNode }) {
  const [preference, setPreferenceState] = useState<ThemePreference>(readStoredPreference)
  const [systemMode, setSystemMode] = useState<ThemeMode>(getSystemTheme)

  const theme: ThemeMode = preference === 'system' ? systemMode : preference

  useEffect(() => {
    applyTheme(theme)
  }, [theme])

  useEffect(() => {
    let mq: MediaQueryList
    try {
      mq = window.matchMedia('(prefers-color-scheme: dark)')
    } catch {
      return
    }
    const onChange = (e: MediaQueryListEvent) => {
      setSystemMode(e.matches ? 'night' : 'day')
    }
    setSystemMode(mq.matches ? 'night' : 'day')
    mq.addEventListener?.('change', onChange)
    return () => mq.removeEventListener?.('change', onChange)
  }, [])

  const setPreference = useCallback((pref: ThemePreference) => {
    setPreferenceState(pref)
    applyTheme(resolveTheme(pref))
    try {
      localStorage.setItem(THEME_KEY, pref)
    } catch {
      /* 本地存储不可用时当前会话仍然有效 */
    }
  }, [])

  const value = useMemo(
    () => ({
      theme,
      preference,
      colors: THEME_COLORS[theme],
      setTheme: setPreference,
      setPreference,
    }),
    [theme, preference, setPreference],
  )

  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>
}

export function useTheme() {
  return useContext(ThemeContext)
}
