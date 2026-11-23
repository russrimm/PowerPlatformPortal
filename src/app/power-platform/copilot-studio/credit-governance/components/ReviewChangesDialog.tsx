'use client'

import { useEffect, useRef, type ReactNode } from 'react'

import {
  AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from '@/components/ui/alert-dialog'

export default function ReviewChangesDialog({ open, title, description, children, saving, onCancel, onSave }: {
  open: boolean
  title: string
  description: string
  children: ReactNode
  saving: boolean
  onCancel: () => void
  onSave: () => void
}) {
  const returnFocus = useRef<HTMLElement | null>(null)
  useEffect(() => {
    if (open) returnFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
  }, [open])

  return (
    <AlertDialog open={open} onOpenChange={(value) => { if (!value && !saving) onCancel() }}>
      <AlertDialogContent className="max-h-[85dvh] overflow-y-auto overscroll-contain"
        onCloseAutoFocus={(event) => {
          event.preventDefault()
          if (returnFocus.current?.isConnected) returnFocus.current.focus()
        }}>
        <AlertDialogHeader>
          <AlertDialogTitle>{title}</AlertDialogTitle>
          <AlertDialogDescription>{description}</AlertDialogDescription>
        </AlertDialogHeader>
        <div className="space-y-4 break-words px-6 pt-4">{children}</div>
        <AlertDialogFooter>
          <button type="button" className="portal-btn portal-btn-primary" disabled={saving} onClick={onSave}>
            {saving ? 'Saving…' : 'Confirm changes'}
          </button>
          <AlertDialogCancel disabled={saving} onClick={onCancel}>Cancel</AlertDialogCancel>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
