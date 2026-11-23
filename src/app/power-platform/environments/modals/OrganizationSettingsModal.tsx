'use client'

import { useEffect, useRef, useState } from 'react'
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { TENANT_SWITCH_STARTED } from '@/lib/tenant-switch'
import { EnvironmentSettingsSection } from '../components/EnvironmentSettingsSection'
import EnvironmentManagementSettingsEditor from '../components/EnvironmentManagementSettingsEditor'

interface OrganizationSettingsModalProps {
  isOpen: boolean
  onClose: () => void
  title: string
  environmentId: string
  hasDataverse: boolean
  orgData: Record<string, unknown> | null
}

export default function OrganizationSettingsModal({
  isOpen,
  onClose,
  title,
  environmentId,
  hasDataverse,
  orgData,
}: OrganizationSettingsModalProps) {
  const [busy, setBusy] = useState(false)
  const trigger = useRef<HTMLElement | null>(null)
  useEffect(() => {
    if (!isOpen) return
    window.addEventListener(TENANT_SWITCH_STARTED, onClose)
    return () => window.removeEventListener(TENANT_SWITCH_STARTED, onClose)
  }, [isOpen, onClose])

  return (
    <Dialog open={isOpen} onOpenChange={open => { if (!open && !busy) onClose() }}>
      <DialogContent size="xl" showClose={!busy}
        onOpenAutoFocus={() => {
          if (document.activeElement instanceof HTMLElement) trigger.current = document.activeElement
        }}
        onCloseAutoFocus={event => {
          event.preventDefault()
          trigger.current?.focus()
        }}>
        <DialogHeader>
          <DialogTitle className="break-words">{title}</DialogTitle>
          <DialogDescription className="break-all">View and configure settings for environment {environmentId}.</DialogDescription>
        </DialogHeader>
        <DialogBody className="min-h-0 space-y-6">
          <EnvironmentManagementSettingsEditor key={environmentId} environmentId={environmentId} onBusyChange={setBusy} />
          <EnvironmentSettingsSection hasDataverse={hasDataverse} orgData={orgData} />
        </DialogBody>
      </DialogContent>
    </Dialog>
  )
}
