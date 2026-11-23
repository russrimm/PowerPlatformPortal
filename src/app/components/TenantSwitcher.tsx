'use client'

import { useEffect, useState, useCallback, useId, useRef } from 'react'
import Link from 'next/link'
import { usePathname, useRouter } from 'next/navigation'
import { ArrowsRightLeftIcon, BuildingOffice2Icon, ArrowPathIcon } from '@heroicons/react/24/outline'
import { announceTenantSwitchCompleted, announceTenantSwitchStarted } from '@/lib/tenant-switch'

interface TenantListItem {
  tenantId: string
  displayName: string
  domain?: string
  isHome?: boolean
  authMode?: 'delegated' | 'app-only'
  effectiveRole: 'admin' | 'operator' | 'viewer'
  hasExplicitOverride: boolean
  lastHealth?: {
    status: 'healthy' | 'slow' | 'degraded' | 'unauthorized' | 'unknown'
    latencyMs?: number
    checkedAt?: string
    message?: string
  }
}

interface Props {
  /** Optional initial active tenant ID. If omitted, fetched client-side. */
  activeTenantId?: string
  /** Non-zero requests the option list to open and the trigger to take focus. */
  openRequest?: number
  onOpenRequestHandled?: () => void
}

const HEALTH_STYLE: Record<string, { dot: string; label: string }> = {
  healthy: { dot: 'bg-emerald-400', label: 'Healthy' },
  slow: { dot: 'bg-amber-400', label: 'Slow' },
  degraded: { dot: 'bg-rose-500', label: 'Degraded' },
  unauthorized: { dot: 'bg-rose-500', label: 'Consent needed' },
  unknown: { dot: 'bg-slate-400', label: 'Unknown' },
}

export default function TenantSwitcher({ activeTenantId: initialActive, openRequest = 0, onOpenRequestHandled }: Props) {
  const router = useRouter()
  const pathname = usePathname()
  const [tenants, setTenants] = useState<TenantListItem[] | null>(null)
  const [activeTenantId, setActiveTenantId] = useState<string | null>(initialActive ?? null)
  const [open, setOpen] = useState(false)
  const [switching, setSwitching] = useState(false)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [checkingId, setCheckingId] = useState<string | null>(null)
  const optionsId = useId()
  const triggerRef = useRef<HTMLButtonElement>(null)
  const loadVersion = useRef(0)

  const load = useCallback(async () => {
    const version = ++loadVersion.current
    setLoading(true)
    setError('')
    try {
      const [tenantsRes, activeRes] = await Promise.all([
        fetch('/api/multi-tenant/tenants', { cache: 'no-store' }),
        initialActive
          ? Promise.resolve(null)
          : fetch('/api/multi-tenant/active-tenant', { cache: 'no-store' }),
      ])
      if (!tenantsRes.ok || (activeRes && !activeRes.ok)) {
        throw new Error('Tenant context request failed')
      }
      const data = (await tenantsRes.json()) as { tenants: TenantListItem[] }
      if (!Array.isArray(data.tenants)) throw new Error('Invalid tenant list response')
      let nextActive = initialActive ?? null
      if (activeRes) {
        const activeData = (await activeRes.json()) as { tenantId: string }
        nextActive = activeData.tenantId
      }
      if (version !== loadVersion.current) return
      setTenants(data.tenants)
      setActiveTenantId(nextActive)
    } catch (loadError) {
      console.error('[TenantSwitcher] Failed to load tenant context:', loadError)
      if (version === loadVersion.current) {
        setTenants(null)
        setError('Unable to load tenants. Try again.')
      }
    } finally {
      if (version === loadVersion.current) setLoading(false)
    }
  }, [initialActive])

  useEffect(() => {
    load()
  }, [load])

  const handledRef = useRef(onOpenRequestHandled)
  useEffect(() => { handledRef.current = onOpenRequestHandled })
  useEffect(() => {
    if (!openRequest || switching) return
    setOpen(true)
    void load()
    // Defer so container auto-focus (e.g., the drawer dialog opening) settles first.
    requestAnimationFrame(() => {
      triggerRef.current?.focus()
      handledRef.current?.()
    })
  }, [openRequest, load, switching])

  const active = tenants?.find((t) => t.tenantId === activeTenantId)

  const handleSwitch = async (tenantId: string) => {
    if (loading || switching || checkingId !== null) return
    if (tenantId === activeTenantId) {
      setOpen(false)
      return
    }
    loadVersion.current += 1
    setSwitching(true)
    setError('')
    announceTenantSwitchStarted()
    try {
      const res = await fetch('/api/multi-tenant/active-tenant', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ tenantId }),
      })
      if (!res.ok) throw new Error('Tenant switch request failed')
      setActiveTenantId(tenantId)
      setOpen(false)
      if (pathname === '/users' || pathname.startsWith('/users/')) router.replace('/users')
      else if (pathname === '/groups' || pathname.startsWith('/groups/')) router.replace('/groups')
      router.refresh()
    } catch (switchError) {
      console.error('[TenantSwitcher] Failed to switch tenant:', switchError)
      setError('Unable to confirm the tenant switch. Refresh before continuing.')
    } finally {
      setSwitching(false)
      // Also after a failure: tenant-context displays must re-read whichever tenant is actually active.
      announceTenantSwitchCompleted()
    }
  }

  const handleHealthCheck = async (tenantId: string, event: React.MouseEvent) => {
    event.stopPropagation()
    setCheckingId(tenantId)
    setError('')
    try {
      const response = await fetch(`/api/multi-tenant/tenants/${tenantId}/health-check`, { method: 'POST' })
      if (!response.ok) throw new Error('Tenant health request failed')
      await load()
    } catch (healthError) {
      console.error('[TenantSwitcher] Failed to check tenant health:', healthError)
      setError('Unable to check tenant health. Try again.')
    } finally {
      setCheckingId(null)
    }
  }

  return (
    <div className="portal-nav-header border-b px-1 pb-3" data-nav-escape-boundary={open || undefined} onKeyDown={event => {
      if (event.key === 'Escape' && open) {
        event.stopPropagation()
        setOpen(false)
        triggerRef.current?.focus()
      }
    }}>
      <button
        ref={triggerRef}
        type="button"
        onClick={() => {
          if (!open) void load()
          setOpen((v) => !v)
        }}
        disabled={switching || checkingId !== null}
        aria-controls={optionsId}
        aria-expanded={open}
        className="portal-nav-link portal-nav-search w-full border text-left text-sm"
        title="Switch tenant"
      >
        <BuildingOffice2Icon className="h-5 w-5 shrink-0" aria-hidden="true" />
        <span className="min-w-0 flex-1 break-words">
          <span className="block font-medium">
            {active?.displayName ?? (loading ? 'Loading tenants...' : error ? 'Tenant unavailable' : 'Select tenant')}
          </span>
          <span className="portal-nav-muted block break-all text-xs">
            {active?.domain ?? active?.tenantId.slice(0, 8) ?? '—'}
          </span>
        </span>
        {active?.lastHealth && (
          <span
            className={`h-2.5 w-2.5 rounded-full ${HEALTH_STYLE[active.lastHealth.status].dot}`}
            role="img"
            aria-label={`${HEALTH_STYLE[active.lastHealth.status].label}${active.lastHealth.latencyMs ? `, ${active.lastHealth.latencyMs} milliseconds` : ''}`}
            title={`${HEALTH_STYLE[active.lastHealth.status].label}${
              active.lastHealth.latencyMs ? ` · ${active.lastHealth.latencyMs}ms` : ''
            }`}
          />
        )}
        <ArrowsRightLeftIcon className="portal-nav-muted h-4 w-4 shrink-0" aria-hidden="true" />
      </button>

      <p role="status" className="portal-nav-muted mt-1 text-xs">{error || (switching ? 'Switching tenant...' : '')}</p>
      {error && <button type="button" onClick={() => { void load() }} disabled={loading || switching || checkingId !== null} className="portal-btn portal-btn-secondary mt-1 text-xs">Retry tenant loading</button>}
      <div hidden={!open} id={optionsId}>
      {open && (
        <div
          className="portal-nav-search mt-2 max-h-80 overflow-y-auto rounded-lg border"
          role="group"
          aria-label="Available tenants"
        >
          {loading && (
            <div className="portal-nav-muted px-3 py-4 text-xs">Loading tenants...</div>
          )}
          {!loading && tenants && tenants.length === 0 && (
            <div className="portal-nav-muted px-3 py-4 text-xs">No tenants registered.</div>
          )}
          {tenants?.map((t) => {
            const health = t.lastHealth?.status ?? 'unknown'
            const isActive = t.tenantId === activeTenantId
            return (
              <div
                key={t.tenantId}
                className={`flex items-center gap-1 pr-1 text-xs ${
                  isActive ? 'portal-nav-current' : ''
                }`}
              >
                <button
                  type="button"
                  disabled={loading || switching || checkingId !== null}
                  onClick={() => handleSwitch(t.tenantId)}
                  aria-current={isActive ? 'true' : undefined}
                  className="portal-nav-link min-w-0 flex-1 text-left disabled:opacity-50"
                >
                  <span
                    className={`h-2 w-2 rounded-full ${HEALTH_STYLE[health].dot}`}
                    title={HEALTH_STYLE[health].label}
                  />
                  <span className="flex-1 min-w-0">
                    <span className="block break-words font-medium">
                      {t.displayName}
                      {t.isHome && (
                        <span className="portal-nav-muted ml-1 text-xs">
                          Home
                        </span>
                      )}
                      {!t.isHome && t.authMode === 'delegated' && (
                        <span className="portal-nav-muted ml-1 text-xs">Azure and directory read-only</span>
                      )}
                    </span>
                    <span className="portal-nav-muted block break-all text-xs">
                      {t.domain ?? t.tenantId}
                    </span>
                  </span>
                  <span className="portal-nav-muted text-xs">
                    {t.effectiveRole}
                  </span>
                </button>
                <button
                  type="button"
                  onClick={(e) => handleHealthCheck(t.tenantId, e)}
                  disabled={loading || checkingId !== null || switching || (!t.isHome && t.authMode === 'delegated')}
                  className="portal-nav-icon shrink-0 disabled:opacity-50"
                  title="Run health check"
                  aria-label={`Run health check for ${t.displayName}`}
                >
                  <ArrowPathIcon className={`h-4 w-4 ${checkingId === t.tenantId ? 'animate-spin motion-reduce:animate-none' : ''}`} aria-hidden="true" />
                </button>
              </div>
            )
          })}
          <div className="border-t px-3 py-3 text-xs">
            {!loading && tenants && tenants.every((tenant) => tenant.isHome) && tenants.length > 0 && (
              <p className="mb-2 font-medium">No other tenants are registered.</p>
            )}
            <p className="portal-nav-muted mb-2">
              Only registered tenants appear here. Membership in another Microsoft directory does not add it automatically.
            </p>
            <Link
              href="/multi-tenant/admin"
              onClick={() => setOpen(false)}
              className="portal-nav-link"
            >
              Add or manage tenants
            </Link>
            <p className="portal-nav-muted mt-2">
              A portal admin must register additional tenants in Tenants &amp; roles.
            </p>
          </div>
        </div>
      )}
      </div>
    </div>
  )
}
