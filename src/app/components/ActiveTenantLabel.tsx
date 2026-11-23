'use client'

import { useActiveTenant } from '@/lib/hooks/useActiveTenant'

/**
 * Inline label for the operator's active tenant, for use as `scope` in
 * `PageHeader`/`DataFreshness` on directory-scoped pages.
 */
export default function ActiveTenantLabel({ suffix }: { suffix?: string }) {
  const { tenant, error, isLoading } = useActiveTenant()
  if (tenant) {
    return (
      <span title={tenant.domain ?? tenant.tenantId}>
        {tenant.displayName}{tenant.isHome ? ' (home tenant)' : ''}{suffix ? ` · ${suffix}` : ''}
      </span>
    )
  }
  if (isLoading) return <span>Loading tenant…</span>
  return <span>{error ? 'Tenant unavailable' : 'Signed-in directory'}{suffix ? ` · ${suffix}` : ''}</span>
}
