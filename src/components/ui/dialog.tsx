'use client'

/**
 * Dialog — single source of truth for modal dialogs.
 *
 * Built on Radix UI's Dialog primitive. Provides:
 *  - Focus trap, `aria-modal`, `aria-labelledby`, `aria-describedby`
 *  - Focus returns to the element that opened the dialog (see ./use-return-focus)
 *  - Consistent backdrop opacity (bg-black/60) + optional blur
 *  - Consistent ESC / outside-click dismissal
 *  - portal-card glass styling baked into the content panel
 *  - Body scroll lock + ARIA stacking for modal-inside-modal
 *  - Composable header / body / footer / close
 *
 * Usage:
 *   <Dialog open={open} onOpenChange={setOpen}>
 *     <DialogContent size="lg">
 *       <DialogHeader>
 *         <DialogTitle>Edit user</DialogTitle>
 *         <DialogDescription>Update the user's role.</DialogDescription>
 *       </DialogHeader>
 *       <DialogBody>…form…</DialogBody>
 *       <DialogFooter>
 *         <DialogClose className="portal-btn portal-btn-secondary">Cancel</DialogClose>
 *         <button className="portal-btn portal-btn-primary">Save</button>
 *       </DialogFooter>
 *     </DialogContent>
 *   </Dialog>
 */

import * as React from 'react'
import * as DialogPrimitive from '@radix-ui/react-dialog'
import { XMarkIcon } from '@heroicons/react/24/outline'
import { useReturnFocus } from './use-return-focus'

// ─────────────────────────────────────────────────────────────────────────────
// Root + trigger + close
// ─────────────────────────────────────────────────────────────────────────────

export const Dialog = DialogPrimitive.Root
export const DialogTrigger = DialogPrimitive.Trigger
export const DialogPortal = DialogPrimitive.Portal
export const DialogClose = DialogPrimitive.Close

// ─────────────────────────────────────────────────────────────────────────────
// Overlay
// ─────────────────────────────────────────────────────────────────────────────

type OverlayProps = React.ComponentPropsWithoutRef<typeof DialogPrimitive.Overlay>

export const DialogOverlay = React.forwardRef<HTMLDivElement, OverlayProps>(
  ({ className, ...props }, ref) => (
    <DialogPrimitive.Overlay
      ref={ref}
      className={
        'fixed inset-0 z-50 bg-black/60 backdrop-blur-sm ' +
        'data-[state=open]:animate-in data-[state=closed]:animate-out ' +
        'data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0 ' +
        (className ?? '')
      }
      {...props}
    />
  )
)
DialogOverlay.displayName = 'DialogOverlay'

// ─────────────────────────────────────────────────────────────────────────────
// Content (the visible panel)
// ─────────────────────────────────────────────────────────────────────────────

export type DialogSize = 'sm' | 'md' | 'lg' | 'xl' | '2xl' | 'full'

const sizeClass: Record<DialogSize, string> = {
  sm: 'max-w-md',
  md: 'max-w-lg',
  lg: 'max-w-2xl',
  xl: 'max-w-4xl',
  '2xl': 'max-w-6xl',
  full: 'portal-modal-panel', // full-bleed using the existing page-aligned offsets
}

interface DialogContentProps extends React.ComponentPropsWithoutRef<typeof DialogPrimitive.Content> {
  size?: DialogSize
  /** 'right' renders a full-height side drawer; set its width with a max-w-* class. */
  placement?: 'center' | 'left' | 'right'
  showClose?: boolean
  /** Override the default portal-card glass styling. */
  unstyled?: boolean
}

export const DialogContent = React.forwardRef<HTMLDivElement, DialogContentProps>(
  ({ className, size = 'md', placement = 'center', showClose = true, unstyled = false, children, onOpenAutoFocus, onCloseAutoFocus, ...props }, ref) => {
    const returnFocus = useReturnFocus({ onOpenAutoFocus, onCloseAutoFocus })
    const isFullBleed = size === 'full'
    const base = unstyled
      ? ''
      : 'portal-card border shadow-2xl overflow-hidden flex flex-col'
    // Tailwind resolves conflicting utilities by stylesheet order, not class order,
    // so a consumer's own width/height limits replace the defaults instead of racing them.
    // A centered panel keeps its viewport gutter: `w-full` (a leftover from old
    // padded overlay wrappers) would otherwise touch the screen edges.
    const isCentered = placement === 'center' && !isFullBleed
    const classes = (className ?? '').split(/\s+/).filter(token => token && !(isCentered && token === 'w-full'))
    const hasOwn = (prefix: string) => classes.some(token => token.replace(/^!/, '').startsWith(prefix))
    const centerWidth = hasOwn('w-') ? '' : 'w-[calc(100vw-2rem)]'
    const centerMaxWidth = hasOwn('max-w-') ? '' : sizeClass[size]
    const centerMaxHeight = hasOwn('max-h-') ? '' : 'max-h-[calc(100vh-4rem)]'
    const sizing = placement === 'left'
      ? 'fixed inset-y-0 left-0 h-dvh w-64 max-w-[calc(100vw-1rem)]'
      : placement === 'right'
      ? `fixed inset-y-0 right-0 h-dvh w-full ${hasOwn('max-w-') ? '' : 'max-w-xl'}`
      : isFullBleed
      ? sizeClass.full
      : `fixed left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 ${centerWidth} ${centerMaxWidth} ${centerMaxHeight}`
    return (
      <DialogPortal>
        <DialogOverlay />
        <DialogPrimitive.Content
          ref={ref}
          className={
            `z-50 ${sizing} ${base} ` +
            'data-[state=open]:animate-in data-[state=closed]:animate-out ' +
            'data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0 ' +
            'data-[state=closed]:zoom-out-95 data-[state=open]:zoom-in-95 ' +
            classes.join(' ')
          }
          {...props}
          {...returnFocus}
        >
          {children}
          {showClose && (
            <DialogPrimitive.Close
              className="absolute right-3 top-3 rounded-md p-1.5 text-[color:var(--portal-standard-muted)] hover:bg-[color:var(--portal-standard-surface)] hover:text-[color:var(--portal-standard-text)]"
              aria-label="Close"
            >
              <XMarkIcon className="h-5 w-5" />
            </DialogPrimitive.Close>
          )}
        </DialogPrimitive.Content>
      </DialogPortal>
    )
  }
)
DialogContent.displayName = 'DialogContent'

// ─────────────────────────────────────────────────────────────────────────────
// Sub-parts
// ─────────────────────────────────────────────────────────────────────────────

export function DialogHeader({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      className={
        'flex flex-col gap-1 border-b border-[color:var(--portal-standard-border)] px-6 py-4 pr-12 ' +
        (className ?? '')
      }
      {...props}
    />
  )
}

export const DialogTitle = React.forwardRef<
  HTMLHeadingElement,
  React.ComponentPropsWithoutRef<typeof DialogPrimitive.Title>
>(({ className, ...props }, ref) => (
  <DialogPrimitive.Title
    ref={ref}
    className={'portal-subheading ' + (className ?? '')}
    {...props}
  />
))
DialogTitle.displayName = 'DialogTitle'

export const DialogDescription = React.forwardRef<
  HTMLParagraphElement,
  React.ComponentPropsWithoutRef<typeof DialogPrimitive.Description>
>(({ className, ...props }, ref) => (
  <DialogPrimitive.Description
    ref={ref}
    className={'text-sm text-[color:var(--portal-standard-muted)] ' + (className ?? '')}
    {...props}
  />
))
DialogDescription.displayName = 'DialogDescription'

export function DialogBody({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      className={'flex-1 overflow-y-auto px-6 py-4 ' + (className ?? '')}
      {...props}
    />
  )
}

export function DialogFooter({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      className={
        'flex flex-wrap items-center justify-end gap-2 border-t border-[color:var(--portal-standard-border)] px-6 py-3 ' +
        (className ?? '')
      }
      {...props}
    />
  )
}
