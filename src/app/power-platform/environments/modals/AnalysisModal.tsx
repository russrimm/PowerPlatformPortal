'use client'

import { useRef } from 'react'
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import type { SolutionAnalysisResponse } from '@/lib/power-platform/solution-analysis/types'
import SolutionAnalysisReport from '../../solutions/analyze/SolutionAnalysisReport'

interface AnalysisModalProps {
  isOpen: boolean
  onClose: () => void
  analysis: string
  metadata: SolutionAnalysisResponse['metadata'] | null
  loading: boolean
  error: string | null
}

export default function AnalysisModal({ isOpen, onClose, analysis, metadata, loading, error }: AnalysisModalProps) {
  const returnFocus = useRef<HTMLElement | null>(null)
  return (
    <Dialog open={isOpen} onOpenChange={open => { if (!open) onClose() }}>
      <DialogContent size="2xl"
        onOpenAutoFocus={() => {
          returnFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
        }}
        onCloseAutoFocus={event => {
          if (returnFocus.current?.isConnected) {
            event.preventDefault()
            returnFocus.current.focus()
          }
        }}
      >
        <DialogHeader>
          <DialogTitle className="[overflow-wrap:anywhere]">AI Solution Analysis</DialogTitle>
          <DialogDescription className="[overflow-wrap:anywhere]">Review recommendations and supporting evidence, or export the entire report to PDF.</DialogDescription>
        </DialogHeader>
        <DialogBody className="min-w-0">
          {loading ? (
            <p role="status" className="portal-standard-muted py-12 text-center">Exporting and analyzing your solution. This may take a few minutes.</p>
          ) : metadata ? (
            <SolutionAnalysisReport headingLevel={3} result={{ success: true, analysis: analysis || null, metadata, analysisError: error ?? undefined }} />
          ) : error ? (
            <p role="alert" className="portal-standard-status portal-standard-status-danger">{error}</p>
          ) : (
            <p className="portal-standard-muted">No analysis results are available.</p>
          )}
        </DialogBody>
      </DialogContent>
    </Dialog>
  )
}
