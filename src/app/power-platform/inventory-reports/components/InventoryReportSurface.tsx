'use client'

import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import type { ReactNode, RefObject } from 'react'

interface InventoryReportSurfaceProps {
  children: ReactNode
  description?: string
  modal: boolean
  onOpenChange: (open: boolean) => void
  open: boolean
  title: string
  returnFocusRef?: RefObject<HTMLButtonElement | null>
}

export default function InventoryReportSurface({
  children,
  description,
  modal,
  onOpenChange,
  open,
  title,
  returnFocusRef,
}: InventoryReportSurfaceProps) {
  if (!modal) {
    return <>{children}</>
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        size="full"
        className="portal-modal-panel-wide"
        onCloseAutoFocus={event => {
          if (returnFocusRef?.current?.isConnected) {
            event.preventDefault()
            returnFocusRef.current.focus()
          }
        }}
      >
        <DialogHeader>
          <DialogTitle className="text-pretty">{title}</DialogTitle>
          {description && <DialogDescription className="text-pretty">{description}</DialogDescription>}
        </DialogHeader>
        <DialogBody className="flex min-h-0 flex-col overscroll-contain">{children}</DialogBody>
      </DialogContent>
    </Dialog>
  )
}
