'use client'

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ComponentType,
  type ReactNode,
} from 'react'
import { Dialog, DialogClose, DialogContent, DialogTitle } from '@/components/ui/dialog'
import type { CommandPaletteModalProps } from './CommandPaletteModal'

interface CommandPaletteContextValue {
  open: () => void
  close: () => void
  toggle: () => void
  isOpen: boolean
}

const CommandPaletteContext = createContext<CommandPaletteContextValue | null>(null)

const NOOP_CONTEXT: CommandPaletteContextValue = {
  open: () => {},
  close: () => {},
  toggle: () => {},
  isOpen: false,
}

export function useCommandPalette(): CommandPaletteContextValue {
  return useContext(CommandPaletteContext) ?? NOOP_CONTEXT
}

export function CommandPaletteProvider({ children }: { children: ReactNode }) {
  const [isOpen, setIsOpen] = useState(false)
  const [Modal, setModal] = useState<ComponentType<CommandPaletteModalProps> | null>(null)
  const [loadError, setLoadError] = useState(false)
  const isOpenRef = useRef(false)
  const loadingRef = useRef(false)
  const returnFocusRef = useRef<HTMLElement | null>(null)
  const open = useCallback(() => {
    if (isOpenRef.current) return
    returnFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
    isOpenRef.current = true
    setIsOpen(true)
  }, [])
  const close = useCallback(() => {
    isOpenRef.current = false
    setIsOpen(false)
  }, [])
  const toggle = useCallback(() => {
    if (isOpenRef.current) close()
    else open()
  }, [close, open])

  const loadModal = useCallback(async () => {
    if (loadingRef.current) return
    loadingRef.current = true
    setLoadError(false)
    try {
      const paletteModule = await import('./CommandPaletteModal')
      setModal(() => paletteModule.default)
    } catch {
      setLoadError(true)
    } finally {
      loadingRef.current = false
    }
  }, [])

  useEffect(() => {
    if (isOpen && !Modal && !loadError) void loadModal()
  }, [isOpen, Modal, loadError, loadModal])

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (event.isComposing || event.keyCode === 229) return
      const cmdK = (event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k'
      if (cmdK) {
        event.preventDefault()
        toggle()
        return
      }
      if (event.key === 'Escape') {
        close()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [close, toggle])

  const contextValue = useMemo(() => ({ open, close, toggle, isOpen }), [open, close, toggle, isOpen])

  return (
    <CommandPaletteContext.Provider value={contextValue}>
      {children}
      {/* Retain the loaded modal's state for labeled stale-result recovery on reopen. */}
      {Modal ? <Modal open={isOpen} onClose={close} returnFocusTarget={returnFocusRef.current} /> : (
        <Dialog open={isOpen} onOpenChange={value => { if (!value) close() }}>
          <DialogContent
            size="lg"
            showClose={false}
            aria-describedby={undefined}
            onCloseAutoFocus={event => {
              event.preventDefault()
              // Swapping the loading dialog for the palette must not take its focus.
              if (isOpenRef.current) return
              const target = returnFocusRef.current
              if (target?.isConnected && target.getClientRects().length) target.focus()
              else document.getElementById('main-content')?.focus()
            }}
          >
            <div className="portal-header flex items-center justify-between gap-2 border-b p-3">
              <DialogTitle>Command palette</DialogTitle>
              <DialogClose className="portal-nav-link text-sm">Close search</DialogClose>
            </div>
            <div className="p-4">
              <p role="status">{loadError ? 'Search could not be loaded. Try again or reload the page.' : 'Loading search...'}</p>
              {loadError && (
                <div className="mt-3 flex flex-wrap gap-2">
                  <button type="button" className="portal-btn portal-btn-secondary portal-btn-sm" onClick={() => void loadModal()}>Retry loading search</button>
                  <button type="button" className="portal-btn portal-btn-secondary portal-btn-sm" onClick={() => window.location.reload()}>Reload page</button>
                </div>
              )}
            </div>
          </DialogContent>
        </Dialog>
      )}
    </CommandPaletteContext.Provider>
  )
}
