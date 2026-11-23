'use client'

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'

export type ThemeMode = 'system' | 'light' | 'dark'
type ResolvedTheme = 'light' | 'dark'

interface ThemeContextType {
  themeMode: ThemeMode
  resolvedTheme: ResolvedTheme
  setThemeMode: (mode: ThemeMode) => void
}

const STORAGE_KEY = 'pulseTheme'
const VALID_THEME_MODES: readonly ThemeMode[] = ['system', 'light', 'dark']

const isThemeMode = (value: string | null | undefined): value is ThemeMode =>
  VALID_THEME_MODES.includes(value as ThemeMode)

const resolveTheme = (mode: ThemeMode): ResolvedTheme => {
  if (mode !== 'system') return mode
  return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
}

const ThemeContext = createContext<ThemeContextType>({
  themeMode: 'system',
  resolvedTheme: 'light',
  setThemeMode: () => {},
})

export const useTheme = () => {
  return useContext(ThemeContext)
}

interface ThemeProviderProps {
  children: React.ReactNode
}

export default function ThemeProvider({ children }: ThemeProviderProps) {
  const [themeMode, setThemeModeState] = useState<ThemeMode>('system')
  const [resolvedTheme, setResolvedTheme] = useState<ResolvedTheme>('light')
  const userSelectedMode = useRef(false)

  const applyTheme = useCallback((mode: ThemeMode) => {
    const resolved = resolveTheme(mode)
    const root = document.documentElement

    root.classList.toggle('dark', resolved === 'dark')
    root.dataset.themeMode = mode
    root.dataset.theme = resolved
    setThemeModeState(mode)
    setResolvedTheme(resolved)
  }, [])

  const persistTheme = useCallback((mode: ThemeMode) => {
    try {
      window.localStorage.setItem(STORAGE_KEY, mode)
    } catch {
      // Storage can be unavailable in privacy-restricted browsing contexts.
    }

    try {
      document.cookie = `${STORAGE_KEY}=${encodeURIComponent(mode)}; path=/; max-age=31536000; SameSite=Lax`
    } catch {
      // The current page still uses the selected mode when cookies are unavailable.
    }
  }, [])

  const setThemeMode = useCallback((mode: ThemeMode) => {
    userSelectedMode.current = true
    persistTheme(mode)
    applyTheme(mode)
  }, [applyTheme, persistTheme])

  useEffect(() => {
    const rootMode = document.documentElement.dataset.themeMode
    let savedMode: string | null = null

    try {
      savedMode = window.localStorage.getItem(STORAGE_KEY)
    } catch {
      // The early initializer may still have applied a valid root mode.
    }

    const initialMode = isThemeMode(rootMode)
      ? rootMode
      : isThemeMode(savedMode)
        ? savedMode
        : 'system'
    const syncTimer = window.setTimeout(() => {
      if (!userSelectedMode.current) applyTheme(initialMode)
      document.documentElement.dataset.themeControlReady = 'true'
    }, 0)
    return () => window.clearTimeout(syncTimer)
  }, [applyTheme])

  useEffect(() => {
    if (themeMode !== 'system') return

    const preference = window.matchMedia('(prefers-color-scheme: dark)')
    const handlePreferenceChange = () => applyTheme('system')
    preference.addEventListener('change', handlePreferenceChange)
    return () => preference.removeEventListener('change', handlePreferenceChange)
  }, [applyTheme, themeMode])

  const contextValue = useMemo(
    () => ({ themeMode, resolvedTheme, setThemeMode }),
    [themeMode, resolvedTheme, setThemeMode],
  )

  return (
    <ThemeContext.Provider value={contextValue}>
      {children}
    </ThemeContext.Provider>
  )
}
