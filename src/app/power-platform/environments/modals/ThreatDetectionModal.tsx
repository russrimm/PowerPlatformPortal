'use client'

import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog'
import { ThreatDetectionSection } from '../components/ThreatDetectionSection'

interface ThreatDetectionModalProps {
  isOpen: boolean
  onClose: () => void
  title: string
  environmentId: string | null
}

export default function ThreatDetectionModal({
  isOpen,
  onClose,
  title,
  environmentId,
}: ThreatDetectionModalProps) {
  if (!isOpen) return null

  return (
    <Dialog open={isOpen} onOpenChange={(open) => { if (!open) onClose() }}>
      <DialogContent
        size="full"
        unstyled
        showClose={false}
        aria-describedby={undefined}
        className="bg-(--portal-standard-panel) rounded-lg shadow-2xl overflow-hidden flex flex-col"
      >
        <div className="bg-gradient-to-r from-slate-700 to-slate-800 dark:from-slate-900 dark:to-slate-950 text-white px-6 py-4 flex items-center justify-between shrink-0">
          <DialogTitle className="text-xl font-semibold">{title}</DialogTitle>
          <button
            type="button"
            onClick={onClose}
            className="text-white hover:text-gray-200 text-2xl leading-none"
            aria-label="Close"
          >
            ×
          </button>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto p-6">
          {environmentId ? (
            <ThreatDetectionSection environmentId={environmentId} />
          ) : (
            <div className="text-sm text-(--portal-standard-muted) italic">
              No environment selected.
            </div>
          )}
        </div>
      </DialogContent>
    </Dialog>
  )
}
