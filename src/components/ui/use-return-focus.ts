'use client'

/**
 * Focus return for Radix dialogs that are opened through state.
 *
 * Radix returns focus only to its own `Trigger`. A dialog opened from a table
 * row, menu, or toolbar button through state would otherwise drop focus to
 * <body> on close, so keyboard and screen-reader users lose their place.
 * `DialogContent` and `AlertDialogContent` apply this for every consumer.
 *
 * On close, focus returns to the element that was focused when the dialog
 * opened, if it is still on the page, unless the consumer's own
 * `onCloseAutoFocus` placed focus (called `preventDefault()`) or focus has
 * already moved elsewhere.
 */

import * as React from 'react'

type AutoFocusHandler = (event: Event) => void

export function useReturnFocus({
  onOpenAutoFocus,
  onCloseAutoFocus,
}: { onOpenAutoFocus?: AutoFocusHandler; onCloseAutoFocus?: AutoFocusHandler } = {}) {
  const returnFocusRef = React.useRef<HTMLElement | null>(null)

  const handleOpenAutoFocus = React.useCallback((event: Event) => {
    // Runs before Radix or the consumer moves focus into the dialog.
    returnFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
    onOpenAutoFocus?.(event)
  }, [onOpenAutoFocus])

  const handleCloseAutoFocus = React.useCallback((event: Event) => {
    const target = returnFocusRef.current
    returnFocusRef.current = null
    onCloseAutoFocus?.(event)
    if (event.defaultPrevented) return
    const active = document.activeElement
    if (active && active !== document.body) return
    if (!target || target === document.body || !target.isConnected) return
    event.preventDefault()
    target.focus()
  }, [onCloseAutoFocus])

  return { onOpenAutoFocus: handleOpenAutoFocus, onCloseAutoFocus: handleCloseAutoFocus }
}
