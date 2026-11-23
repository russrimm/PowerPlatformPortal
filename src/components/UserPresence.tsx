'use client'

import { createContext, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { useSession } from 'next-auth/react'
import { useActiveTenant } from '@/lib/hooks/useActiveTenant'
import { isTenantSwitchPending, TENANT_SWITCH_COMPLETED, TENANT_SWITCH_STARTED } from '@/lib/tenant-switch'
import { presenceIdSchema, presenceKind, presenceLabel, presenceResponseSchema, type PresenceKind } from '@/lib/presence'
import { PresenceScheduler, type PresenceState } from '@/lib/presence-scheduler'

const PresenceContext = createContext<{ scheduler: PresenceScheduler | null; unavailableLabel: string }>({
  scheduler: null, unavailableLabel: 'Presence unavailable for this scope',
})

async function loadPresence(tenantId: string, ids: string[], signal: AbortSignal) {
  if (isTenantSwitchPending()) throw Object.assign(new Error('Tenant context is changing'), { status: 409 })
  const response = await fetch(`/api/graph/presence?tenant=${tenantId}&ids=${ids.join(',')}`, {
    cache: 'no-store', signal: AbortSignal.any([signal, AbortSignal.timeout(30_000)]),
  })
  if (!response.ok) throw Object.assign(new Error('Presence request failed'), { status: response.status })
  return presenceResponseSchema.parse(await response.json()).value
}

export function UserPresenceProvider({ children }: { children: ReactNode }) {
  const { data: session, status } = useSession()
  const authenticated = status === 'authenticated' && !session?.error
  const { tenant } = useActiveTenant(authenticated)
  const [switching, setSwitching] = useState(isTenantSwitchPending)
  useEffect(() => {
    const start = () => setSwitching(true)
    const end = () => setSwitching(false)
    window.addEventListener(TENANT_SWITCH_STARTED, start)
    window.addEventListener(TENANT_SWITCH_COMPLETED, end)
    return () => {
      window.removeEventListener(TENANT_SWITCH_STARTED, start)
      window.removeEventListener(TENANT_SWITCH_COMPLETED, end)
    }
  }, [])
  const scope = authenticated && tenant?.isHome && !switching
    ? `${session.user?.email}:${tenant.tenantId}` : null
  const tenantId = tenant?.tenantId
  const scheduler = useMemo(() => scope && tenantId
    ? new PresenceScheduler((ids, signal) => loadPresence(tenantId, ids, signal))
    : null, [scope, tenantId])
  useEffect(() => {
    if (!scheduler) return
    scheduler.start()
    const onVisibility = () => scheduler.setPaused(document.visibilityState !== 'visible')
    const onSwitch = () => scheduler.dispose()
    onVisibility()
    document.addEventListener('visibilitychange', onVisibility)
    window.addEventListener(TENANT_SWITCH_STARTED, onSwitch)
    return () => {
      document.removeEventListener('visibilitychange', onVisibility)
      window.removeEventListener(TENANT_SWITCH_STARTED, onSwitch)
      scheduler.dispose()
    }
  }, [scheduler])
  const context = useMemo(() => ({
    scheduler,
    unavailableLabel: tenant?.isHome === false ? 'Presence unsupported in secondary tenants' : 'Presence unavailable for this scope',
  }), [scheduler, tenant?.isHome])
  return <PresenceContext.Provider value={context}>{children}</PresenceContext.Provider>
}

const FILLED_CLASS: Record<Exclude<PresenceKind, 'offline' | 'unknown'>, string> = {
  available: 'fill-(--portal-presence-available)',
  busy: 'fill-(--portal-presence-busy)',
  doNotDisturb: 'fill-(--portal-presence-busy)',
  away: 'fill-(--portal-presence-away)',
}
const GLYPH = 'fill-none stroke-(--portal-presence-glyph)'
const RING = 'fill-none stroke-(--portal-presence-offline)'

/** Teams-style presence badge. A null kind means presence has not been loaded, drawn as an empty ring. */
function PresenceIcon({ kind }: { kind: PresenceKind | null }) {
  const filled = kind && kind !== 'offline' && kind !== 'unknown' ? FILLED_CLASS[kind] : null
  return (
    <svg aria-hidden="true" focusable="false" viewBox="0 0 16 16" className="portal-presence-icon size-3.5 shrink-0">
      {filled ? <circle cx="8" cy="8" r="8" className={filled} /> : <circle cx="8" cy="8" r="6.9" strokeWidth="1.6" className={RING} />}
      {kind === 'available' && <path d="M4.6 8.3 7 10.7l4.4-5" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" className={GLYPH} />}
      {kind === 'doNotDisturb' && <path d="M4.5 8h7" strokeWidth="2" strokeLinecap="round" className={GLYPH} />}
      {kind === 'away' && <path d="M8 4v4.2l2.6 1.6" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" className={GLYPH} />}
      {kind === 'offline' && <path d="m5.7 5.7 4.6 4.6m0-4.6-4.6 4.6" strokeWidth="1.5" strokeLinecap="round" className={RING} />}
      {kind === 'unknown' && (
        <>
          <path d="M6.3 6.4a1.8 1.8 0 1 1 2.6 1.6c-.6.4-.9.7-.9 1.4" strokeWidth="1.4" strokeLinecap="round" className={RING} />
          <circle cx="8" cy="11.6" r=".8" className="fill-(--portal-presence-offline)" />
        </>
      )}
    </svg>
  )
}

/**
 * Renders only the status badge; the status text is the accessible name and tooltip. Only pass confirmed Entra
 * user object IDs, never a principal of unknown type. Do not render it beside a name directly: use
 * `UserNameWithPresence` so the badge sits to the left of the name instead of wrapping onto its own line.
 */
export default function UserPresence({ userId }: { userId?: string | null }) {
  const { scheduler, unavailableLabel } = useContext(PresenceContext)
  const target = useRef<HTMLSpanElement>(null)
  const [result, setResult] = useState<{ id: string; scheduler: PresenceScheduler; state: PresenceState } | null>(null)
  const id = presenceIdSchema.safeParse(userId).success ? userId?.toLowerCase() : undefined
  useEffect(() => {
    const element = target.current
    if (!id || !scheduler || !element || typeof IntersectionObserver === 'undefined') return
    let unsubscribe: (() => void) | undefined
    const isVisible = () => {
      const visibility = getComputedStyle(element).visibility
      return element.isConnected && element.getClientRects().length > 0 &&
        visibility !== 'hidden' && visibility !== 'collapse' &&
        !element.closest('[hidden], [inert], [aria-hidden="true"]')
    }
    const observer = new IntersectionObserver(entries => {
      const visible = entries.some(entry => entry.isIntersecting) && element.getClientRects().length > 0
      if (visible && !unsubscribe) {
        unsubscribe = scheduler.subscribe(id, state => setResult({ id, scheduler, state }), isVisible)
      } else if (!visible && unsubscribe) {
        unsubscribe()
        unsubscribe = undefined
      }
    })
    observer.observe(element)
    return () => { observer.disconnect(); unsubscribe?.() }
  }, [id, scheduler])
  if (!id) return null
  const state = result?.id === id && result.scheduler === scheduler ? result.state : null
  const data = state && 'data' in state ? state.data : null
  const label = !scheduler ? unavailableLabel : data ? presenceLabel(data.availability) : state && 'label' in state ? state.label : 'Presence not loaded'
  const tooltip = data && state && 'checkedAt' in state
    ? `Current Teams presence: ${label}; activity: ${data.activity}; checked ${new Date(state.checkedAt).toLocaleTimeString()}. Not historical activity.`
    : `Teams: ${label}`
  return (
    <span ref={target} role="img" aria-label={`Teams: ${label}`} title={tooltip} className="inline-flex shrink-0 items-center align-middle">
      <PresenceIcon kind={data ? presenceKind(data.availability) : null} />
    </span>
  )
}
