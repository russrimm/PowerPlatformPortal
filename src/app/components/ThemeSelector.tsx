'use client'

import {
  CheckIcon,
  ComputerDesktopIcon,
  MoonIcon,
  SunIcon,
} from '@heroicons/react/24/outline'
import type { ComponentType, SVGProps } from 'react'
import { useTheme, type ThemeMode } from './ThemeProvider'

interface ThemeOption {
  mode: ThemeMode
  label: string
  icon: ComponentType<SVGProps<SVGSVGElement>>
}

const THEME_OPTIONS: readonly ThemeOption[] = [
  { mode: 'system', label: 'System', icon: ComputerDesktopIcon },
  { mode: 'light', label: 'Light', icon: SunIcon },
  { mode: 'dark', label: 'Dark', icon: MoonIcon },
]

export default function ThemeSelector() {
  const { themeMode, setThemeMode } = useTheme()

  return (
    <div className="portal-theme-selector" role="group" aria-label="Color theme">
      {THEME_OPTIONS.map(({ mode, label, icon: Icon }) => {
        const selected = themeMode === mode

        return (
          <button
            key={mode}
            type="button"
            className="portal-theme-mode-button"
            aria-pressed={selected}
            // The beforeInteractive theme script updates aria-pressed before hydration to avoid a flash.
            suppressHydrationWarning
            data-theme-value={mode}
            onClick={() => setThemeMode(mode)}
          >
            <Icon className="h-4 w-4" aria-hidden="true" focusable="false" />
            <span>{label}</span>
            <CheckIcon
              className="portal-theme-mode-check"
              aria-hidden="true"
              focusable="false"
            />
          </button>
        )
      })}
    </div>
  )
}
