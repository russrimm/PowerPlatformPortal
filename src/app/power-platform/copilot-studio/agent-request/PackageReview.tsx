'use client'

import { useState } from 'react'
import type { ModernAgentRequest } from '@/lib/schemas/modern-agent-request'
import { MODERN_PACKAGING_WARNING } from '@/lib/schemas/modern-agent-request'
import type { ModernAgentPackage } from '@/lib/copilot-studio/modern-agent-package'

export default function PackageReview({ bundle, request }: { bundle: ModernAgentPackage; request: ModernAgentRequest }) {
  const [copyStatus, setCopyStatus] = useState('')
  const [copyError, setCopyError] = useState('')
  async function copy() {
    setCopyStatus('')
    setCopyError('')
    try {
      await navigator.clipboard.writeText(bundle.commands)
      setCopyStatus('PowerShell commands copied. Review each phase before running.')
    } catch {
      setCopyError('Clipboard access was denied. Select the commands below or use README.txt in the download.')
    }
  }
  return (
    <>
      <p className="break-words text-sm"><strong>{request.displayName}</strong> in <strong>{request.environment.displayName}</strong></p>
      <p className="break-all text-sm">{request.environment.environmentId} | {request.environment.instanceUrl}</p>
      <p className="text-sm text-[var(--portal-standard-muted)]">
        The ZIP contains a native modern workspace, not an importable solution or a created agent.
        Owner, integration requests, and acceptance scenarios are in request.json only.
      </p>
      <div className="grid gap-3">
        {Object.entries(bundle.files).map(([name, content]) => (
          <details key={name} className="min-w-0 rounded-xl border border-[var(--portal-standard-border)] p-4">
            <summary className="cursor-pointer break-all text-sm font-medium">{name}</summary>
            <pre tabIndex={0} role="region" aria-label={`${name} preview`} className="mt-4 max-h-96 overflow-auto whitespace-pre-wrap break-words text-xs leading-relaxed"><code>{content}</code></pre>
          </details>
        ))}
      </div>
      <div className="space-y-3 rounded-xl border border-[var(--portal-standard-border)] p-4">
        <h3 className="font-semibold">Create in Copilot Studio with PAC</h3>
        <p role="note" className="text-sm font-medium">{MODERN_PACKAGING_WARNING}</p>
        <p className="text-sm text-[var(--portal-standard-muted)]">
          The included read-only preflight must pass before sign-in or import. Confirm this schema is new before import:
          an existing matching schema may be updated. An unconfirmed import must be inspected before retrying.
          Confirm model availability, DLP, sharing, and permissions in the selected environment.
        </p>
        <pre tabIndex={0} role="region" aria-label="PowerShell creation commands" className="max-h-96 overflow-auto whitespace-pre-wrap break-words text-xs leading-relaxed"><code>{bundle.commands}</code></pre>
        <button type="button" onClick={() => void copy()} className="portal-btn portal-btn-secondary min-h-11">Copy PowerShell commands</button>
        <p role="status" className="text-sm">{copyStatus}</p>
        {copyError && <p role="alert" className="text-sm">{copyError}</p>}
        <a href="https://learn.microsoft.com/power-platform/developer/cli/reference/copilot#pac-copilot-pack"
          target="_blank" rel="noopener noreferrer" className="inline-block text-sm underline">PAC packaging documentation (new tab)</a>
      </div>
    </>
  )
}
