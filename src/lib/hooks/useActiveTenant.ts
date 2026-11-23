'use client'

import { useEffect } from 'react'
import useSWR from 'swr'
import { TENANT_SWITCH_COMPLETED, TENANT_SWITCH_STARTED } from '@/lib/tenant-switch'

export interface ActiveTenant {
  tenantId: string
  displayName: string
  domain?: string
  isHome: boolean
}

interface TenantListResponse {
  tenants?: Array<{ tenantId: string; displayName: string; domain?: string; isHome?: boolean }>
}

export const ACTIVE_TENANT_KEY = 'portal360:active-tenant'

async function loadActiveTenant(): Promise<ActiveTenant | null> {
  const [tenantsRes, activeRes] = await Promise.all([
    fetch('/api/multi-tenant/tenants', { cache: 'no-store' }),
    fetch('/api/multi-tenant/active-tenant', { cache: 'no-store' }),
  ])
  if (!tenantsRes.ok || !activeRes.ok) throw new Error('Tenant context request failed')
  const list = (await tenantsRes.json()) as TenantListResponse
  const active = (await activeRes.json()) as { tenantId?: string }
  if (!active.tenantId || !Array.isArray(list.tenants)) return null
  const match = list.tenants.find(tenant => tenant.tenantId === active.tenantId)
  return {
    tenantId: active.tenantId,
    displayName: match?.displayName ?? active.tenantId,
    domain: match?.domain,
    isHome: Boolean(match?.isHome),
  }
}

/**
 * Shared read of the operator's active tenant for display purposes (header
 * chip, page scope lines). Authorization is still enforced server-side; this
 * only tells the administrator which directory they are looking at.
 */
export function useActiveTenant(enabled = true) {
  const { data, error, isLoading, mutate } = useSWR(enabled ? ACTIVE_TENANT_KEY : null, loadActiveTenant, {
    revalidateOnFocus: false,
    dedupingInterval: 30_000,
  })

  useEffect(() => {
    if (!enabled || typeof window === 'undefined') return
    // Clear immediately on switch start so the old tenant is never shown as current.
    const onStart = () => { void mutate(undefined, { revalidate: false }) }
    const onComplete = () => { void mutate() }
    window.addEventListener(TENANT_SWITCH_STARTED, onStart)
    window.addEventListener(TENANT_SWITCH_COMPLETED, onComplete)
    return () => {
      window.removeEventListener(TENANT_SWITCH_STARTED, onStart)
      window.removeEventListener(TENANT_SWITCH_COMPLETED, onComplete)
    }
  }, [enabled, mutate])

  return { tenant: data ?? null, error: error as Error | undefined, isLoading, reload: mutate }
}
