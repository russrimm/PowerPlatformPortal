'use client'

import { useEffect, useState } from 'react'
import {
  ClipboardDocumentIcon,
  ExclamationTriangleIcon,
  XMarkIcon,
} from '@heroicons/react/24/outline'

interface TenantSummary {
  tenantId: string
  displayName: string
  lastHealth?: { status: string; message?: string }
}

interface Props {
  /** When true, render a compact one-line variant suitable for sub-pages. */
  compact?: boolean
}

/**
 * Loads registered tenants and shows a re-consent banner for any tenant whose
 * last health probe returned `unauthorized`. Dismissible per session.
 */
export default function ReconsentBanner({ compact = false }: Props) {
  const [unauthorized, setUnauthorized] = useState<TenantSummary[]>([])
  const [dismissed, setDismissed] = useState(false)

  useEffect(() => {
    let cancelled = false
    fetch('/api/multi-tenant/tenants', { cache: 'no-store' })
      .then(async (res) => {
        if (!res.ok) return
        const data = (await res.json()) as { tenants: TenantSummary[] }
        if (cancelled) return
        setUnauthorized(
          (data.tenants ?? []).filter((t) => t.lastHealth?.status === 'unauthorized')
        )
      })
      .catch(() => {
        /* silently ignore — banner is best-effort */
      })
    return () => {
      cancelled = true
    }
  }, [])

  if (dismissed || unauthorized.length === 0) return null

  if (compact) {
    return (
      <div className="rounded-xl border border-(--portal-standard-warning-fg)/40 bg-(--portal-standard-warning-fg)/15 px-3 py-2 mb-3 flex items-center gap-2 text-xs text-(--portal-standard-warning-fg)">
        <ExclamationTriangleIcon className="h-4 w-4 text-(--portal-standard-warning-fg) shrink-0" />
        <span className="flex-1">
          {unauthorized.length} tenant(s) need admin re-consent. See the{' '}
          <a href="/multi-tenant/admin" className="underline hover:text-(--portal-standard-warning-fg)">
            admin page
          </a>{' '}
          for the consent URL.
        </span>
        <button
          type="button"
          onClick={() => setDismissed(true)}
          className="p-1 rounded hover:bg-(--portal-standard-warning-fg)/40"
          aria-label="Dismiss"
        >
          <XMarkIcon className="h-3 w-3" />
        </button>
      </div>
    )
  }

  return (
    <div className="portal-card rounded-2xl p-4 mb-4 border border-(--portal-standard-warning-fg)/40 bg-(--portal-standard-warning-fg)/10">
      <div className="flex items-start gap-3">
        <ExclamationTriangleIcon className="h-6 w-6 text-(--portal-standard-warning-fg) shrink-0 mt-0.5" />
        <div className="flex-1 min-w-0">
          <h3 className="text-sm font-semibold text-(--portal-standard-warning-fg) mb-1">
            {unauthorized.length} tenant(s) need admin re-consent
          </h3>
          <p className="text-xs text-(--portal-standard-warning-fg)/80 mb-2">
            The multi-tenant Entra app no longer has consent in these tenants. Send the
            admin consent URL to a tenant admin to restore access. Heal status will refresh
            on the next probe.
          </p>
          <ul className="space-y-1">
            {unauthorized.map((t) => {
              const consentUrl = `https://login.microsoftonline.com/${t.tenantId}/adminconsent?client_id=<MULTITENANT_APP_CLIENT_ID>`
              return (
                <li key={t.tenantId} className="flex items-center gap-2 text-xs">
                  <span className="font-medium text-(--portal-standard-text)">{t.displayName}</span>
                  <span className="text-(--portal-standard-muted)">·</span>
                  <code className="flex-1 truncate text-[10px] text-(--portal-standard-warning-fg)/90">
                    {consentUrl}
                  </code>
                  <button
                    type="button"
                    onClick={() => navigator.clipboard.writeText(consentUrl).catch(() => {})}
                    className="p-1 rounded hover:bg-(--portal-standard-warning-fg)/40"
                    title="Copy consent URL" aria-label="Copy consent URL"
                  >
                    <ClipboardDocumentIcon className="h-3 w-3 text-(--portal-standard-warning-fg)" />
                  </button>
                </li>
              )
            })}
          </ul>
          <p className="mt-2 text-[11px] text-(--portal-standard-warning-fg)/60">
            Replace <code>&lt;MULTITENANT_APP_CLIENT_ID&gt;</code> with your app
            registration&apos;s client ID before sending.
          </p>
        </div>
        <button
          type="button"
          onClick={() => setDismissed(true)}
          className="p-1 rounded hover:bg-(--portal-standard-warning-fg)/40"
          aria-label="Dismiss"
        >
          <XMarkIcon className="h-4 w-4 text-(--portal-standard-warning-fg)" />
        </button>
      </div>
    </div>
  )
}
