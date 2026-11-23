'use client'

import { BuildingOffice2Icon } from '@heroicons/react/24/outline'
import { useActiveTenant } from '@/lib/hooks/useActiveTenant'
import { requestTenantSwitcher } from '@/lib/tenant-switch'

/**
 * Always-visible indicator of the directory the administrator is working in.
 * The switcher itself lives in the navigation; this chip opens it, including
 * when the navigation is collapsed or shown as a mobile drawer.
 */
export default function TenantChip() {
  const { tenant, error, isLoading } = useActiveTenant()
  const label = tenant?.displayName ?? (isLoading ? 'Loading tenant…' : error ? 'Tenant unavailable' : 'No tenant selected')

  return (
    <button
      type="button"
      onClick={requestTenantSwitcher}
      className="portal-pill inline-flex min-h-10 min-w-0 flex-1 items-center gap-2 rounded-lg border px-2.5 py-1 text-left text-xs sm:max-w-[16rem] sm:flex-none"
      aria-label={`Active tenant: ${label}${tenant?.isHome ? ' (home tenant)' : ''}. Switch tenant`}
    >
      <BuildingOffice2Icon className="h-4 w-4 shrink-0" aria-hidden="true" />
      <span className="min-w-0">
        <span className="block font-semibold leading-tight [overflow-wrap:anywhere]">{label}</span>
        {tenant ? (
          <span className="portal-nav-muted hidden leading-tight [overflow-wrap:anywhere] sm:block">
            {tenant.isHome ? 'Home tenant' : tenant.domain ?? 'Managed tenant'}
          </span>
        ) : null}
      </span>
    </button>
  )
}
