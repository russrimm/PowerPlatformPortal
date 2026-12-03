'use client'

import { useMemo, useRef, useState } from 'react'
import { ArrowDownTrayIcon } from '@heroicons/react/24/outline'
import { buildModernAgentPackage } from '@/lib/copilot-studio/modern-agent-package'
import type { ModernAgentRequest } from '@/lib/schemas/modern-agent-request'
import PackageReview from './PackageReview'

const muted = 'text-[var(--portal-standard-muted)]'

/** The original path, unchanged in behavior: download the workspace and create the agent with PAC. */
export default function DownloadPanel({ request }: { request: ModernAgentRequest }) {
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')
  const inFlight = useRef(false)
  const bundle = useMemo(() => {
    try {
      return buildModernAgentPackage(request)
    } catch {
      return null
    }
  }, [request])

  async function download() {
    if (!bundle || inFlight.current) return
    inFlight.current = true
    setBusy(true)
    setError('')
    setMessage('')
    try {
      const { zipModernAgentPackage } = await import('@/lib/copilot-studio/modern-agent-package')
      const blob = await zipModernAgentPackage(bundle)
      const url = URL.createObjectURL(blob)
      const link = document.createElement('a')
      link.href = url
      link.download = `${bundle.schemaName}-modern-agent.zip`
      link.click()
      setTimeout(() => URL.revokeObjectURL(url), 1000)
      setMessage('Download started. Follow the reviewed PAC steps to create the agent; it is not deployed or published yet.')
    } catch {
      setError('The download could not be prepared. Please retry; your request is still here.')
    } finally {
      inFlight.current = false
      setBusy(false)
    }
  }

  return (
    <section aria-labelledby="download-heading" className="portal-card flex min-w-0 flex-col gap-4 rounded-2xl border p-5 sm:p-6">
      <div>
        <h3 id="download-heading" className="text-lg font-semibold">Download the workspace</h3>
        <p className={`mt-1 text-sm ${muted}`}>Get the agent workspace as a ZIP, then package and import it yourself with the Power Platform CLI. Nothing is created until you run those steps.</p>
      </div>
      <div>
        <button type="button" disabled={busy || !bundle} onClick={() => void download()} className="portal-btn portal-btn-secondary min-h-11">
          <ArrowDownTrayIcon className="h-5 w-5" aria-hidden="true" /> {busy ? 'Preparing download…' : 'Download agent workspace'}
        </button>
      </div>
      <p role="status" className="text-sm">{message}</p>
      {error && <p role="alert" className="text-sm">{error}</p>}
      {bundle && (
        <details className="rounded-xl border border-[var(--portal-standard-border)] p-4">
          <summary className="cursor-pointer text-sm font-medium">Preview the files and the PAC steps</summary>
          <div className="mt-4 space-y-4"><PackageReview bundle={bundle} request={request} /></div>
        </details>
      )}
    </section>
  )
}
