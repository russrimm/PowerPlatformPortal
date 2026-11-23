'use client'

import { MagnifyingGlassIcon } from '@heroicons/react/24/outline'
import { useCommandPalette } from '@/components/command-palette/CommandPaletteProvider'

interface GlobalAdminSearchProps {
  /** 'trigger' renders a compact nav button; 'inline' renders a fake search input */
  mode?: 'trigger' | 'inline'
}

/**
 * Thin trigger component that opens the global command palette.
 * Both modes delegate to `CommandPaletteProvider` so there is exactly one
 * modal and one global keyboard listener (Ctrl/Cmd+K) in the app.
 */
export default function GlobalAdminSearch({ mode = 'inline' }: GlobalAdminSearchProps) {
  const { open } = useCommandPalette()

  if (mode === 'trigger') {
    return (
      <button
        type="button"
        onClick={open}
        className="portal-nav-link w-full border text-sm"
        title="Search or run command (Ctrl/Cmd + K)"
        aria-label="Search / Command"
        aria-haspopup="dialog"
      >
        <MagnifyingGlassIcon className="w-4 h-4 shrink-0" aria-hidden="true" />
        <span className="flex-1 text-left text-xs">Search / Command</span>
        <kbd className="text-[10px] text-slate-600 group-hover:text-slate-500 transition-colors whitespace-nowrap rounded border border-neutral-700 px-1.5 py-0.5">
          ⌘K
        </kbd>
      </button>
    )
  }

  return (
    <button
      type="button"
      onClick={open}
      className="portal-nav-search relative w-full flex items-center rounded-xl border pl-9 pr-3 sm:pr-24 py-2 text-left text-sm hover:bg-[var(--portal-btn-ghost-bg-hover)]"
      aria-label="Search pages, cloud objects, or commands"
      aria-haspopup="dialog"
      title="Search or run command (Ctrl/Cmd + K)"
    >
      <MagnifyingGlassIcon className="pointer-events-none absolute left-3 top-2.5 h-4 w-4" aria-hidden="true" />
      <span className="min-w-0 flex-1">Search pages, cloud objects, or commands</span>
      <kbd className="portal-nav-muted pointer-events-none absolute right-3 top-2.5 hidden sm:inline text-xs" aria-hidden="true">
        Ctrl/Cmd + K
      </kbd>
    </button>
  )
}

// ---------------------------------------------------------------------------
// The full search UI now lives in <CommandPaletteModal /> mounted by
// <CommandPaletteProvider /> in ClientLayout.  This file used to embed its own
// modal + keyboard listener, which caused duplicate listeners whenever the
// LeftNav was rendered more than once (e.g. desktop + mobile drawer).
// ---------------------------------------------------------------------------
