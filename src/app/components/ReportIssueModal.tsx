'use client'

import { buildIssueReport, getIssuesRepo, type ErrorReportContext } from '@/lib/errorReport'
import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog'

interface ReportIssueModalProps {
  isOpen: boolean
  error: Error & { digest?: string }
  boundary?: string
  onClose: () => void
}

/**
 * Preview and submit flow for filing an error as a GitHub issue.
 *
 * The report is opened as a prefilled GitHub URL in a new tab, so the user posts
 * it under their own account and can edit it before submitting. The portal never
 * transmits the report itself and holds no GitHub credentials.
 */
export default function ReportIssueModal({
  isOpen,
  error,
  boundary,
  onClose,
}: ReportIssueModalProps) {
  const [userNotes, setUserNotes] = useState('')
  const [copied, setCopied] = useState(false)
  const titleId = useId()
  const descriptionId = useId()
  const notesId = useId()
  const closeButtonRef = useRef<HTMLButtonElement>(null)

  const context: ErrorReportContext = useMemo(
    () => ({ error, boundary, userNotes }),
    [error, boundary, userNotes],
  )
  const report = useMemo(() => (isOpen ? buildIssueReport(context) : null), [isOpen, context])

  // State resets naturally: the parent unmounts this component when closed.
  useEffect(() => {
    if (!isOpen) return
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose()
    }
    document.addEventListener('keydown', handleKeyDown)
    closeButtonRef.current?.focus()
    return () => document.removeEventListener('keydown', handleKeyDown)
  }, [isOpen, onClose])

  if (!isOpen || !report) return null

  const handleCopy = () => {
    navigator.clipboard.writeText(`${report.title}\n\n${report.body}`).then(() => {
      setCopied(true)
      setTimeout(() => setCopied(false), 2000)
    }).catch(() => {})
  }

  const handleOpenGitHub = () => {
    window.open(report.url, '_blank', 'noopener,noreferrer')
    onClose()
  }

  return (
    <Dialog open={isOpen} onOpenChange={(open) => { if (!open) onClose() }}>
      <DialogContent size="md" showClose={false} unstyled aria-describedby={undefined} className="bg-white dark:bg-neutral-800 rounded-lg p-6 max-w-2xl w-full max-h-[90vh] overflow-y-auto">
        <DialogTitle id={titleId} className="text-lg font-semibold text-gray-900 dark:text-gray-100">
          Report this error
        </DialogTitle>
        <p id={descriptionId} className="mt-1 text-sm text-gray-600 dark:text-slate-300/80">
          This opens a prefilled issue in <code>{getIssuesRepo()}</code> on GitHub. You can edit it
          before posting, and it is filed under your own account.
        </p>

        <label
          htmlFor={notesId}
          className="block mt-4 text-sm font-medium text-gray-900 dark:text-gray-100"
        >
          What were you doing when this happened? <span className="font-normal text-gray-500 dark:text-slate-400">(optional)</span>
        </label>
        <textarea
          id={notesId}
          value={userNotes}
          onChange={(event) => setUserNotes(event.target.value)}
          rows={3}
          placeholder="e.g. Clicked Export on the device compliance report"
          className="mt-1 w-full rounded-md border border-gray-300 dark:border-neutral-600 bg-white dark:bg-neutral-900 px-3 py-2 text-sm text-gray-900 dark:text-gray-100 focus:outline-none focus:ring-2 focus:ring-blue-500"
        />

        <div className="mt-4">
          <div className="flex items-center justify-between">
            <span className="text-sm font-medium text-gray-900 dark:text-gray-100">Preview</span>
            <span className="text-xs text-green-700 dark:text-green-400">
              Identifiers and credentials redacted
            </span>
          </div>
          <pre className="mt-1 max-h-60 overflow-auto rounded-md bg-gray-50 dark:bg-neutral-900 border border-gray-200 dark:border-neutral-700 p-3 text-xs text-gray-800 dark:text-slate-200 whitespace-pre-wrap break-words">
            {report.body}
          </pre>
        </div>

        {report.truncated && (
          <p className="mt-2 text-xs text-amber-700 dark:text-amber-400">
            This report is long and was shortened to fit the GitHub link. Use “Copy details” for the
            full text.
          </p>
        )}

        <div className="mt-6 flex flex-wrap items-center justify-end gap-3">
          <button ref={closeButtonRef} onClick={onClose} className="portal-btn portal-btn-secondary portal-btn-sm">
            Cancel
          </button>
          <button onClick={handleCopy} className="portal-btn portal-btn-secondary portal-btn-sm">
            {copied ? '✓ Copied' : 'Copy details'}
          </button>
          <button onClick={handleOpenGitHub} className="portal-btn portal-btn-primary portal-btn-sm">
            Open GitHub issue
          </button>
        </div>
      </DialogContent>
    </Dialog>
  )
}
