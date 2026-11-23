'use client'

import { useEffect, useState } from 'react'
import { fetcher } from '@/lib/apiClient'
import { TENANT_SWITCH_STARTED } from '@/lib/tenant-switch'
import { BracedGuidSchema } from '@/lib/schemas/primitives'
import { flowPrincipalDisplayName } from '@/lib/power-platform/flowPrincipalDisplayName'
import type { FlowRunOnlyUsersResponse } from '@/lib/schemas/flow-run-only-users'

interface Props {
  environmentId?: string
  flowId?: string
}

type Result =
  | { status: 'loading' }
  | { status: 'failed'; message: string }
  | { status: 'loaded'; data: FlowRunOnlyUsersResponse }

export function FlowRunOnlyUsersDetails({ result }: { result: Result }) {
  if (result.status === 'loading') return <p role="status">Loading run-only users...</p>
  if (result.status === 'failed') return <p role="alert">{result.message}</p>
  const { value, complete } = result.data
  return (
    <>
      {!complete && <p role="status" className="mb-3">Partial list: additional run-only users may exist. Review the full list in Power Automate.</p>}
      {value.length === 0 ? (
        <p>{complete ? 'No run-only users returned for this flow.' : 'No run-only users in the returned metadata.'}</p>
      ) : (
        <ul aria-label="Run-only sharing entries" className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
          {value.map((permission, index) => {
            const principal = permission.properties.principal
            const email = principal.email || principal.userPrincipalName
            const displayName = flowPrincipalDisplayName(principal)
            return (
              <li key={`${permission.name || principal.id}:${index}`} className="portal-card min-w-0 rounded border p-3 [overflow-wrap:anywhere]">
                <p className="font-medium">{displayName || email || 'Name unavailable'}</p>
                {displayName && email && email !== displayName && <p className="text-sm">{email}</p>}
                {principal.type && (
                  <dl className="mt-2 text-xs">
                    <dt className="font-semibold">Principal type</dt>
                    <dd>{principal.type}</dd>
                  </dl>
                )}
              </li>
            )
          })}
        </ul>
      )}
    </>
  )
}

export default function FlowRunOnlyUsers({ environmentId, flowId }: Props) {
  const parsedFlowId = BracedGuidSchema.safeParse(flowId)
  const resourceId = parsedFlowId.success ? parsedFlowId.data : flowId
  const url = environmentId && resourceId
    ? `/api/power-platform/flows/run-only-users?${new URLSearchParams({ environmentId, flowId: resourceId })}`
    : null
  const [attempt, setAttempt] = useState(0)
  const [scopeChanged, setScopeChanged] = useState(false)
  const [loaded, setLoaded] = useState<{ url: string; attempt: number; result: Result } | null>(null)
  const result: Result = scopeChanged
    ? { status: 'failed', message: 'Tenant context changed. Close and reopen the flow to load its run-only users.' }
    : !url
      ? { status: 'failed', message: 'Run-only user metadata is unavailable because the environment or flow ID is missing.' }
      : loaded?.url === url && loaded.attempt === attempt
        ? loaded.result
        : { status: 'loading' }

  useEffect(() => {
    const onTenantSwitch = () => setScopeChanged(true)
    window.addEventListener(TENANT_SWITCH_STARTED, onTenantSwitch)
    return () => window.removeEventListener(TENANT_SWITCH_STARTED, onTenantSwitch)
  }, [])

  useEffect(() => {
    if (!url || scopeChanged) return
    const controller = new AbortController()
    void fetcher<FlowRunOnlyUsersResponse>(url, { signal: controller.signal, cache: 'no-store' })
      .then(data => {
        if (!controller.signal.aborted) setLoaded({ url, attempt, result: { status: 'loaded', data } })
      })
      .catch((error: unknown) => {
        const status = error && typeof error === 'object' && 'status' in error ? error.status : null
        const consentRequired = error && typeof error === 'object' &&
          'consentRequired' in error && error.consentRequired === true
        const message = consentRequired
          ? 'Consent is required to load run-only user details. Ask your administrator to review the required delegated permissions, then sign in again and retry.'
          : status === 403
            ? 'Access to run-only user details is unavailable for this account or tenant.'
            : status === 401
              ? 'Sign in again to load run-only users.'
              : 'Unable to load run-only users. Retry or review sharing in Power Automate.'
        if (!controller.signal.aborted) setLoaded({
          url, attempt, result: { status: 'failed', message },
        })
      })
    return () => controller.abort()
  }, [url, attempt, scopeChanged])

  return (
    <section aria-label="Run-only users" className="mb-6 min-w-0 text-[var(--foreground)]">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-semibold">Run-only users</h3>
        {url && !scopeChanged && (
          <div className="flex min-w-0 max-w-full flex-wrap items-center gap-2">
            <button type="button" className="portal-btn portal-btn-secondary portal-btn-wrap" disabled={result.status === 'loading'}
              onClick={() => setAttempt(value => value + 1)}>
              {result.status === 'failed' ? 'Retry run-only users' : 'Refresh run-only users'}
            </button>
            <a className="portal-btn portal-btn-secondary portal-btn-wrap" target="_blank" rel="noopener noreferrer"
              href={`https://make.powerautomate.com/environments/${encodeURIComponent(environmentId || '')}/flows/${encodeURIComponent(resourceId || '')}/details`}>
              Open in Power Automate
            </a>
          </div>
        )}
      </div>
      <p className="mb-3 text-sm">Users and groups returned by the flow&apos;s run-only sharing metadata. Co-owners are managed separately.</p>
      <FlowRunOnlyUsersDetails result={result} />
    </section>
  )
}
