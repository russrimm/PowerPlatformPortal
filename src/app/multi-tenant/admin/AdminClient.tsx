'use client'

import { useEffect, useState } from 'react'
import { Cog6ToothIcon, PlusIcon, TrashIcon, ArrowPathIcon, ClipboardDocumentIcon, MagnifyingGlassIcon, ClipboardDocumentListIcon } from '@heroicons/react/24/outline'
import PageHeader from '@/app/components/PageHeader'
import { Alert } from '@/components/ui/alert'
import ReconsentBanner from '../components/ReconsentBanner'
import StorageHealthPanel from './StorageHealthPanel'
import PartialResultsBanner from '../../components/PartialResultsBanner'
import { useConfirm } from '@/components/ui/use-confirm'
import { DataTable, type DataTableColumn } from '@/components/ui/data-table'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'

type PortalRole = 'admin' | 'operator' | 'viewer'

interface TenantRow {
  tenantId: string
  displayName: string
  domain?: string
  isHome?: boolean
  authMode?: 'delegated' | 'app-only'
  appOnlyClientId?: string
  appOnlySecretRef?: string
  lastHealth?: { status: string; latencyMs?: number; checkedAt?: string }
}

interface RoleOverride {
  email: string
  tenantId: string
  role: PortalRole
}

const HEALTH_DOT: Record<string, string> = {
  healthy: 'bg-emerald-400',
  slow: 'bg-amber-400',
  degraded: 'bg-rose-500',
  unauthorized: 'bg-rose-500',
  unknown: 'bg-slate-400',
}

const AUDIT_NOT_RECORDED =
  'The change was saved, but its portal-wide audit record could not be saved. Check Storage and durability before making more changes.'

/** A completed change whose portal-wide audit record is missing must be said, not hidden. */
async function auditNotRecorded(res: Response): Promise<boolean> {
  const body = await res.json().catch(() => ({}))
  return body?.auditRecorded === false
}

const authLabel = (t: TenantRow) =>
  t.isHome ? 'Delegated' : t.authMode === 'delegated' ? 'Delegated inventory (read-only)' : 'App-only'
const healthLabel = (t: TenantRow) =>
  `${!t.isHome && t.authMode === 'delegated' ? 'Check access in Azure browser' : t.lastHealth?.status ?? 'unknown'}${t.lastHealth?.latencyMs ? ` · ${t.lastHealth.latencyMs}ms` : ''}`

export default function AdminClient() {
  const [tab, setTab] = useState<'tenants' | 'roles' | 'audit'>('tenants')
  const [tenants, setTenants] = useState<TenantRow[]>([])
  const [overrides, setOverrides] = useState<RoleOverride[]>([])
  const [error, setError] = useState<string | null>(null)
  const [showAdd, setShowAdd] = useState(false)
  const [showDiscover, setShowDiscover] = useState(false)
  const [addPrefill, setAddPrefill] = useState<{ tenantId?: string; displayName?: string; domain?: string } | null>(null)
  const [busy, setBusy] = useState(false)
  const confirm = useConfirm()

  const loadTenants = async () => {
    const res = await fetch('/api/multi-tenant/tenants', { cache: 'no-store' })
    if (res.ok) {
      const data = await res.json()
      setTenants(data.tenants)
    }
  }

  const loadOverrides = async () => {
    const res = await fetch('/api/multi-tenant/roles', { cache: 'no-store' })
    if (res.ok) {
      const data = await res.json()
      setOverrides(data.overrides)
    }
  }

  useEffect(() => {
    loadTenants()
    loadOverrides()
  }, [])

  const removeTenant = async (tenantId: string) => {
    const tenant = tenants.find(row => row.tenantId === tenantId)
    const confirmed = await confirm({
      title: `Remove ${tenant?.displayName ?? 'this tenant'} from the portal?`,
      description: `Tenant ID ${tenantId}${tenant?.domain ? ` (${tenant.domain})` : ''}. Operators will lose portal access to this tenant. This removes only the portal registration; the tenant and its Microsoft Entra data are not changed.`,
      confirmText: 'Remove tenant',
      destructive: true,
    })
    if (!confirmed) return
    setBusy(true)
    const res = await fetch(`/api/multi-tenant/tenants/${tenantId}`, { method: 'DELETE' })
    if (!res.ok) {
      const body = await res.json().catch(() => ({}))
      setError(body.error || `HTTP ${res.status}`)
    } else {
      const missing = await auditNotRecorded(res)
      setError(missing ? AUDIT_NOT_RECORDED : null)
      await loadTenants()
    }
    setBusy(false)
  }

  const runHealth = async (tenantId: string) => {
    setBusy(true)
    await fetch(`/api/multi-tenant/tenants/${tenantId}/health-check`, { method: 'POST' })
    await loadTenants()
    setBusy(false)
  }

  const revokeOverride = async (email: string, tenantId: string) => {
    const tenantName = tenants.find(row => row.tenantId === tenantId)?.displayName ?? tenantId
    const confirmed = await confirm({
      title: `Revoke ${email}'s role override?`,
      description: `In ${tenantName}, ${email} returns to their default portal role. Their Microsoft Entra roles are not changed.`,
      confirmText: 'Revoke override',
      destructive: true,
    })
    if (!confirmed) return
    setBusy(true)
    const res = await fetch(
      `/api/multi-tenant/roles?email=${encodeURIComponent(email)}&tenantId=${encodeURIComponent(tenantId)}`,
      { method: 'DELETE' }
    )
    if (!res.ok) {
      const body = await res.json().catch(() => ({}))
      setError(body.error || `HTTP ${res.status}`)
    } else {
      const missing = await auditNotRecorded(res)
      setError(missing ? AUDIT_NOT_RECORDED : null)
      await loadOverrides()
    }
    setBusy(false)
  }

  return (
    <>
      <PageHeader
        icon={<Cog6ToothIcon />}
        accent="cyan"
        eyebrow="Multi-tenant"
        title="Tenants & roles administration"
        description="Register tenants and override per-tenant portal roles. Requires admin permission."
        actions={
          <a href="/multi-tenant/admin/setup-verification" className="portal-btn portal-btn-sm portal-btn-secondary">
            Setup verification
          </a>
        }
      />

      <StorageHealthPanel />

      <div role="group" aria-label="Administration sections" className="portal-card rounded-2xl p-1 mb-4 inline-flex gap-1">
        {(['tenants', 'roles', 'audit'] as const).map((t) => (
          <button
            key={t}
            type="button"
            onClick={() => setTab(t)}
            aria-pressed={tab === t}
            className={`portal-btn portal-btn-sm capitalize ${tab === t ? 'portal-btn-primary' : 'portal-btn-ghost'}`}
          >
            {t}
          </button>
        ))}
      </div>

      <ReconsentBanner />

      {error && (
        <Alert variant="destructive" className="mb-4">
          {error}
        </Alert>
      )}

      {tab === 'tenants' && (
        <TenantsTab
          tenants={tenants}
          busy={busy}
          onAdd={() => {
            setAddPrefill(null)
            setShowAdd(true)
          }}
          onDiscover={() => setShowDiscover(true)}
          onRemove={removeTenant}
          onHealth={runHealth}
        />
      )}
      {tab === 'roles' && (
        <RolesTab
          overrides={overrides}
          tenants={tenants}
          busy={busy}
          onChanged={loadOverrides}
          onRevoke={revokeOverride}
          onError={setError}
          setBusy={setBusy}
        />
      )}
      {tab === 'audit' && <AuditTab tenants={tenants} />}

      {showAdd && (
        <AddTenantModal
          prefill={addPrefill}
          onClose={() => {
            setShowAdd(false)
            setAddPrefill(null)
          }}
          onAdded={async () => {
            setShowAdd(false)
            setAddPrefill(null)
            await loadTenants()
          }}
          onError={setError}
        />
      )}

      {showDiscover && (
        <DiscoverModal
          existingTenantIds={new Set(tenants.map((t) => t.tenantId))}
          onClose={() => setShowDiscover(false)}
          onRegister={(prefill) => {
            setShowDiscover(false)
            setAddPrefill(prefill)
            setShowAdd(true)
          }}
          onError={setError}
        />
      )}
    </>
  )
}

function TenantsTab({
  tenants,
  busy,
  onAdd,
  onDiscover,
  onRemove,
  onHealth,
}: {
  tenants: TenantRow[]
  busy: boolean
  onAdd: () => void
  onDiscover: () => void
  onRemove: (tenantId: string) => void
  onHealth: (tenantId: string) => void
}) {
  const columns: DataTableColumn<TenantRow>[] = [
    {
      key: 'tenant', header: 'Tenant', rowHeader: true, sortable: true,
      sortValue: (t) => t.displayName,
      exportValue: (t) => `${t.displayName} (${t.tenantId})${t.isHome ? ' - Home' : ''}`,
      cell: (t) => (
        <>
          <div className="font-medium wrap-anywhere">
            {t.displayName}
            {t.isHome && (
              <span className="ml-2 text-[10px] uppercase tracking-wide text-portal-accent-cyan-fg">Home</span>
            )}
          </div>
          <div className="text-[11px] portal-standard-muted break-all">{t.tenantId}</div>
        </>
      ),
    },
    {
      key: 'domain', header: 'Domain', sortable: true,
      sortValue: (t) => t.domain ?? '',
      exportValue: (t) => t.domain ?? '',
      cell: (t) => <span className="wrap-anywhere">{t.domain ?? '—'}</span>,
    },
    { key: 'auth', header: 'Auth', sortable: true, sortValue: authLabel, cell: authLabel },
    {
      key: 'health', header: 'Health', sortable: true, sortValue: healthLabel, exportValue: healthLabel,
      cell: (t) => (
        <span className="inline-flex items-center gap-1.5">
          <span aria-hidden="true" className={`h-2 w-2 rounded-full ${HEALTH_DOT[t.lastHealth?.status ?? 'unknown']}`} />
          <span className="text-xs">{healthLabel(t)}</span>
        </span>
      ),
    },
    {
      key: 'actions', header: 'Actions', exportable: false, disableHiding: true, numeric: true,
      cell: (t) => (
        <>
          <button
            type="button"
            onClick={() => onHealth(t.tenantId)}
            disabled={busy || (!t.isHome && t.authMode === 'delegated')}
            className="portal-btn portal-btn-secondary portal-btn-sm mr-1"
            title="Run health check"
            aria-label={`Run health check for ${t.displayName}`}
          >
            <ArrowPathIcon className="h-3 w-3" aria-hidden="true" />
          </button>
          {!t.isHome && (
            <button
              type="button"
              onClick={() => onRemove(t.tenantId)}
              disabled={busy}
              className="portal-btn portal-btn-danger portal-btn-sm"
              title="Remove tenant"
              aria-label={`Remove tenant ${t.displayName}`}
            >
              <TrashIcon className="h-3 w-3" aria-hidden="true" />
            </button>
          )}
        </>
      ),
    },
  ]
  return (
    <div className="portal-card rounded-2xl p-4">
      <h2 className="mb-3 text-sm font-semibold text-(--portal-standard-text)">Registered tenants ({tenants.length})</h2>
      <DataTable<TenantRow>
        caption="Tenant administration status"
        columns={columns}
        rows={tenants}
        getRowKey={(t) => t.tenantId}
        state={tenants.length ? 'ready' : 'empty'}
        emptyMessage="No tenants are registered."
        search={{
          label: 'Search registered tenants by name, domain, or ID',
          labelVisuallyHidden: true,
          placeholder: 'Search tenants',
          searchValue: (t) => `${t.displayName} ${t.domain ?? ''} ${t.tenantId}`,
        }}
        exportFileName="registered-tenants.csv"
        actions={(
          <>
            <button
              type="button"
              onClick={onDiscover}
              className="portal-btn portal-btn-secondary portal-btn-sm"
              title="Discover customer tenants from GDAP / Microsoft 365 Lighthouse"
            >
              <MagnifyingGlassIcon className="h-4 w-4" aria-hidden="true" /> Discover from Lighthouse / GDAP
            </button>
            <button type="button" onClick={onAdd} className="portal-btn portal-btn-primary portal-btn-sm">
              <PlusIcon className="h-4 w-4" aria-hidden="true" /> Register tenant
            </button>
          </>
        )}
      />
    </div>
  )
}

function AddTenantModal({
  onClose,
  onAdded,
  onError,
  prefill,
}: {
  onClose: () => void
  onAdded: () => Promise<void>
  onError: (msg: string | null) => void
  prefill?: { tenantId?: string; displayName?: string; domain?: string } | null
}) {
  const [tenantId, setTenantId] = useState(prefill?.tenantId ?? '')
  const [displayName, setDisplayName] = useState(prefill?.displayName ?? '')
  const [domain, setDomain] = useState(prefill?.domain ?? '')
  const [appOnlyClientId, setAppOnlyClientId] = useState('')
  const [appOnlySecretRef, setAppOnlySecretRef] = useState('')
  const [authMode, setAuthMode] = useState<'app-only' | 'delegated'>('app-only')
  const [busy, setBusy] = useState(false)

  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    setBusy(true)
    onError(null)
    const res = await fetch('/api/multi-tenant/tenants', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        tenantId: tenantId.trim(),
        displayName: displayName.trim(),
        domain: domain.trim() || undefined,
        authMode,
        ...(authMode === 'app-only' ? {
          appOnlyClientId: appOnlyClientId.trim() || undefined,
          appOnlySecretRef: appOnlySecretRef.trim(),
        } : {}),
      }),
    })
    if (res.ok) {
      const missing = await auditNotRecorded(res)
      await onAdded()
      if (missing) onError(AUDIT_NOT_RECORDED)
    } else {
      const body = await res.json().catch(() => ({}))
      onError(body.error || `HTTP ${res.status}`)
    }
    setBusy(false)
  }

  const consentUrl =
    authMode === 'app-only' && tenantId.trim()
      ? `https://login.microsoftonline.com/${encodeURIComponent(
          tenantId.trim()
        )}/adminconsent?client_id=${encodeURIComponent(
          appOnlyClientId.trim() || '<MULTITENANT_APP_CLIENT_ID>'
        )}`
      : null

  return (
    <Dialog open onOpenChange={(open) => { if (!open && !busy) onClose() }}>
      <DialogContent
        size="md"
        showClose={!busy}
        onEscapeKeyDown={(event) => { if (busy) event.preventDefault() }}
        onInteractOutside={(event) => { if (busy) event.preventDefault() }}
      >
      <form
        onSubmit={submit}
        className="p-6 pt-4"
      >
        <DialogHeader className="px-0 pt-0 mb-4">
          <DialogTitle>Register tenant</DialogTitle>
        </DialogHeader>
        <div className="space-y-3 text-sm">
          <Field label="Tenant ID (GUID)" value={tenantId} setValue={setTenantId} required />
          <Field label="Display name" value={displayName} setValue={setDisplayName} required />
          <Field label="Primary domain (optional)" value={domain} setValue={setDomain} />
          <label className="block space-y-1">
            <span className="block">Access mode</span>
            <select className="portal-input w-full" value={authMode} disabled={busy}
              onChange={(event) => setAuthMode(event.target.value === 'delegated' ? 'delegated' : 'app-only')}>
              <option value="app-only">Existing Microsoft Graph management (app-only)</option>
              <option value="delegated">Azure, Users, and Groups (delegated, read-only)</option>
            </select>
          </label>
          {authMode === 'delegated' ? (
            <p className="text-sm">
              Uses your signed-in account. No second client secret or Key Vault setup is needed.
              The sign-in app must support this tenant, and your account must have Azure read access there.
              Registration does not grant access. Users and Groups listings need separate delegated Graph consent; Graph administration remains unavailable.
            </p>
          ) : (<>
          <Field
            label="App-only client ID (optional, defaults to MULTITENANT_APP_CLIENT_ID)"
            value={appOnlyClientId}
            setValue={setAppOnlyClientId}
          />
          <Field
            label="Key Vault secret name (client secret)"
            value={appOnlySecretRef}
            setValue={setAppOnlySecretRef}
            required
            hint="The NAME of the secret in MULTITENANT_KEYVAULT_URI. The plaintext is never stored on disk."
          />
          </>)}

          {consentUrl && (
            <div className="rounded border border-portal-accent-cyan-border bg-portal-accent-cyan-bg p-3">
              <p className="text-xs text-(--portal-standard-text) mb-1">
                After registering, grant admin consent in the target tenant:
              </p>
              <div className="flex items-center gap-2">
                <code className="block flex-1 truncate text-[11px] text-(--portal-standard-text)">{consentUrl}</code>
                <button
                  type="button"
                  onClick={() => navigator.clipboard.writeText(consentUrl)}
                  className="p-1 rounded hover:bg-black/5"
                  title="Copy"
                >
                  <ClipboardDocumentIcon className="h-4 w-4 text-(--portal-standard-text)" />
                </button>
              </div>
            </div>
          )}
        </div>
        <div className="mt-5 flex justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            disabled={busy}
            className="portal-btn portal-btn-secondary"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={busy}
            className="portal-btn portal-btn-primary disabled:opacity-40"
          >
            {busy ? 'Registering…' : 'Register'}
          </button>
        </div>
      </form>
      </DialogContent>
    </Dialog>
  )
}

function Field({
  label,
  value,
  setValue,
  required,
  hint,
}: {
  label: string
  value: string
  setValue: (v: string) => void
  required?: boolean
  hint?: string
}) {
  return (
    <label className="block">
      <span className="block text-xs text-(--portal-standard-muted) mb-1">{label}</span>
      <input
        type="text"
        value={value}
        onChange={(e) => setValue(e.target.value)}
        required={required}
        className="w-full rounded border border-(--portal-standard-border) bg-(--portal-standard-surface) px-3 py-1.5 text-sm text-(--portal-standard-text) focus:outline-none focus:ring-2 focus:ring-[color:var(--portal-standard-focus)]"
        autoComplete="off"
        spellCheck={false}
      />
      {hint && <span className="block text-[11px] text-(--portal-standard-muted) mt-1">{hint}</span>}
    </label>
  )
}

function RolesTab({
  overrides,
  tenants,
  busy,
  onChanged,
  onRevoke,
  onError,
  setBusy,
}: {
  overrides: RoleOverride[]
  tenants: TenantRow[]
  busy: boolean
  onChanged: () => Promise<void>
  onRevoke: (email: string, tenantId: string) => void
  onError: (msg: string | null) => void
  setBusy: (b: boolean) => void
}) {
  const [email, setEmail] = useState('')
  const [tenantId, setTenantId] = useState('')
  const [role, setRole] = useState<PortalRole>('viewer')

  const tenantNameById = new Map(tenants.map((t) => [t.tenantId, t.displayName]))

  const grant = async (e: React.FormEvent) => {
    e.preventDefault()
    setBusy(true)
    onError(null)
    const res = await fetch('/api/multi-tenant/roles', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: email.trim(), tenantId, role }),
    })
    if (res.ok) {
      const missing = await auditNotRecorded(res)
      setEmail('')
      await onChanged()
      if (missing) onError(AUDIT_NOT_RECORDED)
    } else {
      const body = await res.json().catch(() => ({}))
      onError(body.error || `HTTP ${res.status}`)
    }
    setBusy(false)
  }

  return (
    <div className="space-y-4">
      <form onSubmit={grant} className="portal-card rounded-2xl p-4">
        <h2 className="text-sm font-semibold text-(--portal-standard-text) mb-3">Grant per-tenant role</h2>
        <div className="grid grid-cols-1 md:grid-cols-4 gap-2">
          <input
            aria-label="User email"
            type="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="user@example.com"
            required
            className="rounded border border-(--portal-standard-border) bg-(--portal-standard-surface) px-3 py-1.5 text-sm text-(--portal-standard-text) md:col-span-2"
          />
          <select
            aria-label="Tenant"
            value={tenantId}
            onChange={(e) => setTenantId(e.target.value)}
            required
            className="rounded border border-(--portal-standard-border) bg-(--portal-standard-surface) px-3 py-1.5 text-sm text-(--portal-standard-text)"
          >
            <option value="">— tenant —</option>
            {tenants.map((t) => (
              <option key={t.tenantId} value={t.tenantId}>
                {t.displayName}
              </option>
            ))}
          </select>
          <div className="flex gap-2">
            <select
              aria-label="Role"
              value={role}
              onChange={(e) => setRole(e.target.value as PortalRole)}
              className="flex-1 rounded border border-(--portal-standard-border) bg-(--portal-standard-surface) px-3 py-1.5 text-sm text-(--portal-standard-text)"
            >
              <option value="viewer">viewer</option>
              <option value="operator">operator</option>
              <option value="admin">admin</option>
            </select>
            <button
              type="submit"
              disabled={busy || !tenantId}
              className="rounded bg-portal-accent-cyan-solid px-4 py-1.5 text-sm font-medium text-white hover:bg-portal-accent-cyan-solid-hover disabled:opacity-40"
            >
              Grant
            </button>
          </div>
        </div>
      </form>

      <div className="portal-card rounded-2xl p-4">
        <h2 className="text-sm font-semibold text-(--portal-standard-text) mb-3">
          Existing overrides ({overrides.length})
        </h2>
        {overrides.length === 0 ? (
          <p className="text-sm text-(--portal-standard-muted)">
            No explicit overrides. Roles fall back to env-driven defaults from{' '}
            <code className="text-(--portal-standard-text)">RBAC_*_EMAILS</code> / <code className="text-(--portal-standard-text)">RBAC_*_DOMAINS</code>.
          </p>
        ) : (
          <DataTable<RoleOverride>
            caption="Per-tenant role overrides"
            columns={[
              {
                key: 'email', header: 'User', rowHeader: true, sortable: true,
                sortValue: (o) => o.email,
                cell: (o) => <span className="wrap-anywhere">{o.email}</span>,
              },
              {
                key: 'tenant', header: 'Tenant', sortable: true,
                sortValue: (o) => tenantNameById.get(o.tenantId) ?? o.tenantId,
                exportValue: (o) => tenantNameById.get(o.tenantId) ?? o.tenantId,
                cell: (o) => <span className="wrap-anywhere">{tenantNameById.get(o.tenantId) ?? o.tenantId}</span>,
              },
              {
                key: 'role', header: 'Role', sortable: true,
                sortValue: (o) => o.role,
                cell: (o) => <span className="portal-badge portal-badge-neutral portal-badge-plain">{o.role}</span>,
              },
              {
                key: 'actions', header: 'Actions', headerVisuallyHidden: true, exportable: false, disableHiding: true, numeric: true,
                cell: (o) => (
                  <button
                    type="button"
                    onClick={() => onRevoke(o.email, o.tenantId)}
                    disabled={busy}
                    aria-label={`Revoke role override for ${o.email} in ${tenantNameById.get(o.tenantId) ?? o.tenantId}`}
                    className="portal-btn portal-btn-danger portal-btn-sm"
                  >
                    Revoke
                  </button>
                ),
              },
            ]}
            rows={overrides}
            getRowKey={(o) => `${o.email}|${o.tenantId}`}
            state="ready"
            search={{
              label: 'Search role overrides by user, tenant, or role',
              labelVisuallyHidden: true,
              placeholder: 'Search overrides',
              searchValue: (o) => `${o.email} ${tenantNameById.get(o.tenantId) ?? o.tenantId} ${o.role}`,
            }}
            exportFileName="tenant-role-overrides.csv"
          />
        )}
      </div>
    </div>
  )
}

interface DiscoveredTenant {
  tenantId: string
  displayName: string
  domain?: string
  source: 'gdap' | 'lighthouse'
  relationshipStatus?: string
  alreadyRegistered: boolean
}

function DiscoverModal({
  existingTenantIds,
  onClose,
  onRegister,
  onError,
}: {
  existingTenantIds: Set<string>
  onClose: () => void
  onRegister: (prefill: { tenantId: string; displayName: string; domain?: string }) => void
  onError: (msg: string | null) => void
}) {
  const [loading, setLoading] = useState(true)
  const [discovered, setDiscovered] = useState<DiscoveredTenant[]>([])
  const [complete, setComplete] = useState<boolean | undefined>(undefined)
  const [errors, setErrors] = useState<Array<{ source: string; error: string }>>([])

  useEffect(() => {
    let cancelled = false
    ;(async () => {
      try {
        const res = await fetch('/api/multi-tenant/lighthouse/discover', { cache: 'no-store' })
        const data = await res.json().catch(() => ({}))
        if (!res.ok) {
          if (!cancelled) onError(data.error || `HTTP ${res.status}`)
          return
        }
        if (!cancelled) {
          // Refresh alreadyRegistered against current local state too.
          const merged = (data.discovered as DiscoveredTenant[]).map((t) => ({
            ...t,
            alreadyRegistered: t.alreadyRegistered || existingTenantIds.has(t.tenantId),
          }))
          setDiscovered(merged)
          setComplete(data.complete)
          setErrors(data.errors ?? [])
        }
      } catch (err) {
        if (!cancelled) {
          onError(err instanceof Error ? err.message : 'Discovery failed')
        }
      } finally {
        if (!cancelled) setLoading(false)
      }
    })()
    return () => {
      cancelled = true
    }
  }, [existingTenantIds, onError])

  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose() }}>
      <DialogContent size="lg">
        <DialogHeader>
          <DialogTitle>
            Discover tenants from Lighthouse / GDAP
          </DialogTitle>
          <DialogDescription>
          Customer tenants discovered from active GDAP relationships and Microsoft 365 Lighthouse.
          Registering still requires entering the Key Vault secret name for app-only credentials.
          </DialogDescription>
        </DialogHeader>
        <div className="p-6 pt-4">

        {errors.length > 0 && (
          <div className="mb-3 rounded border border-(--portal-standard-warning-fg)/40 bg-(--portal-standard-warning-fg)/10 p-2 text-xs text-(--portal-standard-warning-fg)">
            {errors.map((e, i) => (
              <div key={i}>
                {e.source}: {e.error}
              </div>
            ))}
          </div>
        )}

        {!loading && (
          <PartialResultsBanner
            complete={complete}
            shownCount={discovered.length}
            noun="customer tenants"
            action="Tenants not listed here can still be registered manually."
            className="mb-3"
          />
        )}

        {loading ? (
          <div className="py-8 text-center text-sm text-(--portal-standard-muted)">Querying Graph…</div>
        ) : discovered.length === 0 ? (
          <div className="py-8 text-center text-sm text-(--portal-standard-muted)">
            No tenants discovered. Confirm the home tenant has active GDAP relationships or
            Microsoft 365 Lighthouse onboarded customers.
          </div>
        ) : (
          <DataTable<DiscoveredTenant>
            caption="Discovered tenants"
            columns={[
              {
                key: 'tenant', header: 'Tenant', rowHeader: true, sortable: true,
                sortValue: (t) => t.displayName,
                exportValue: (t) => `${t.displayName} (${t.tenantId})`,
                cell: (t) => (
                  <>
                    <div className="font-medium wrap-anywhere">{t.displayName}</div>
                    <div className="text-[11px] portal-standard-muted break-all">
                      {t.domain ? `${t.domain} · ` : ''}
                      {t.tenantId}
                    </div>
                  </>
                ),
              },
              {
                key: 'source', header: 'Source', sortable: true,
                sortValue: (t) => t.source,
                exportValue: (t) => (t.relationshipStatus ? `${t.source} (${t.relationshipStatus})` : t.source),
                cell: (t) => (
                  <>
                    <span className="portal-badge portal-badge-neutral portal-badge-plain uppercase">{t.source}</span>
                    {t.relationshipStatus && (
                      <span className="ml-1 text-[10px] portal-standard-muted">{t.relationshipStatus}</span>
                    )}
                  </>
                ),
              },
              {
                key: 'actions', header: 'Actions', headerVisuallyHidden: true, disableHiding: true, numeric: true,
                exportValue: (t) => (t.alreadyRegistered ? 'Registered' : 'Not registered'),
                cell: (t) => t.alreadyRegistered ? (
                  <span className="portal-standard-status portal-standard-status-success">Registered</span>
                ) : (
                  <button
                    type="button"
                    onClick={() =>
                      onRegister({
                        tenantId: t.tenantId,
                        displayName: t.displayName,
                        domain: t.domain,
                      })
                    }
                    aria-label={`Register ${t.displayName}`}
                    className="portal-btn portal-btn-primary portal-btn-sm"
                  >
                    Register…
                  </button>
                ),
              },
            ]}
            rows={discovered}
            getRowKey={(t) => t.tenantId}
            state="ready"
            search={{
              label: 'Search discovered tenants by name, domain, or ID',
              labelVisuallyHidden: true,
              placeholder: 'Search discovered tenants',
              searchValue: (t) => `${t.displayName} ${t.domain ?? ''} ${t.tenantId} ${t.source}`,
            }}
            exportFileName="discovered-tenants.csv"
            scrollRegion={{ label: 'Discovered tenants table scroll area', maxHeight: '24rem' }}
          />
        )}

        <div className="mt-4 flex justify-end">
          <button
            type="button"
            onClick={onClose}
            className="rounded border border-(--portal-standard-border) px-3 py-1.5 text-sm text-(--portal-standard-text) hover:bg-black/5 dark:hover:bg-white/10"
          >
            Close
          </button>
        </div>
        </div>
      </DialogContent>
    </Dialog>
  )
}

interface AuditEntry {
  ts: string
  action: string
  actor: string | null
  target: string
  tenantId: string
  from: string | null
  to: string | null
}

function AuditTab({ tenants }: { tenants: TenantRow[] }) {
  const [entries, setEntries] = useState<AuditEntry[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [tenantFilter, setTenantFilter] = useState('')
  const [actionFilter, setActionFilter] = useState('')
  const [targetFilter, setTargetFilter] = useState('')

  const load = async () => {
    setLoading(true)
    setError(null)
    const params = new URLSearchParams()
    if (tenantFilter) params.set('tenantId', tenantFilter)
    if (actionFilter) params.set('action', actionFilter)
    if (targetFilter) params.set('target', targetFilter)
    params.set('limit', '500')
    try {
      const res = await fetch(`/api/multi-tenant/audit?${params.toString()}`, { cache: 'no-store' })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) {
        setError(data.error || `HTTP ${res.status}`)
      } else {
        setEntries(data.entries ?? [])
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load audit log')
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    load()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tenantFilter, actionFilter])

  const tenantNameById = new Map(tenants.map((t) => [t.tenantId, t.displayName]))

  return (
    <div className="portal-card rounded-2xl p-4">
      <div className="flex items-center justify-between mb-3">
        <h2 className="text-sm font-semibold text-(--portal-standard-text)">RBAC audit log</h2>
        <button
          type="button"
          onClick={load}
          className="rounded border border-(--portal-standard-border) px-3 py-1 text-xs text-(--portal-standard-text) hover:bg-black/5 dark:hover:bg-white/10"
        >
          <ArrowPathIcon className="h-3 w-3 inline mr-1" /> Refresh
        </button>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-3 gap-2 mb-3 text-sm">
        <select
          aria-label="Filter by tenant"
          value={tenantFilter}
          onChange={(e) => setTenantFilter(e.target.value)}
          className="rounded border border-(--portal-standard-border) bg-(--portal-standard-surface) px-3 py-1.5 text-(--portal-standard-text)"
        >
          <option value="">All tenants</option>
          {tenants.map((t) => (
            <option key={t.tenantId} value={t.tenantId}>
              {t.displayName}
            </option>
          ))}
        </select>
        <select
          aria-label="Filter by action"
          value={actionFilter}
          onChange={(e) => setActionFilter(e.target.value)}
          className="rounded border border-(--portal-standard-border) bg-(--portal-standard-surface) px-3 py-1.5 text-(--portal-standard-text)"
        >
          <option value="">All actions</option>
          <option value="grant">grant</option>
          <option value="revoke">revoke</option>
        </select>
        <div className="flex gap-2">
          <input
            aria-label="Filter target email"
            type="text"
            value={targetFilter}
            onChange={(e) => setTargetFilter(e.target.value)}
            placeholder="Filter target email…"
            className="flex-1 rounded border border-(--portal-standard-border) bg-(--portal-standard-surface) px-3 py-1.5 text-(--portal-standard-text)"
          />
          <button
            type="button"
            onClick={load}
            className="rounded bg-portal-accent-cyan-solid px-3 py-1.5 text-xs text-white hover:bg-portal-accent-cyan-solid-hover"
          >
            Apply
          </button>
        </div>
      </div>

      {error && (
        <div className="mb-3 rounded border border-(--portal-standard-danger-fg)/40 bg-(--portal-standard-danger-fg)/10 p-2 text-sm text-(--portal-standard-danger-fg)">
          {error}
        </div>
      )}

      {loading ? (
        <div className="py-6 text-center text-sm text-(--portal-standard-muted)">Loading…</div>
      ) : entries.length === 0 ? (
        <div className="py-6 text-center text-sm text-(--portal-standard-muted)">
          <ClipboardDocumentListIcon className="h-6 w-6 mx-auto mb-2 text-(--portal-standard-muted)" />
          No audit entries match the filter.
        </div>
      ) : (
        <DataTable<AuditEntry>
          caption="Role audit entries"
          columns={[
            {
              key: 'ts', header: 'When', rowHeader: true, sortable: true,
              sortValue: (e) => Date.parse(e.ts) || null,
              exportValue: (e) => e.ts,
              cell: (e) => <span className="text-xs">{new Date(e.ts).toLocaleString()}</span>,
            },
            {
              key: 'action', header: 'Action', sortable: true,
              sortValue: (e) => e.action,
              cell: (e) => (
                <span className={`portal-badge portal-badge-plain uppercase ${e.action === 'grant' ? 'portal-badge-success' : 'portal-badge-danger'}`}>
                  {e.action}
                </span>
              ),
            },
            {
              key: 'actor', header: 'Actor', sortable: true,
              sortValue: (e) => e.actor ?? '',
              exportValue: (e) => e.actor ?? '',
              cell: (e) => <span className="wrap-anywhere">{e.actor ?? '—'}</span>,
            },
            {
              key: 'target', header: 'Target', sortable: true,
              sortValue: (e) => e.target,
              cell: (e) => <span className="wrap-anywhere">{e.target}</span>,
            },
            {
              key: 'tenant', header: 'Tenant', sortable: true,
              sortValue: (e) => tenantNameById.get(e.tenantId) ?? e.tenantId,
              exportValue: (e) => tenantNameById.get(e.tenantId) ?? e.tenantId,
              cell: (e) => <span className="wrap-anywhere">{tenantNameById.get(e.tenantId) ?? e.tenantId}</span>,
            },
            {
              key: 'change', header: 'Change',
              exportValue: (e) => `${e.from ?? ''} -> ${e.to ?? ''}`,
              cell: (e) => <span className="text-xs">{e.from ?? '∅'} → {e.to ?? '∅'}</span>,
            },
          ]}
          rows={entries}
          getRowKey={(e, i) => `${e.ts}-${i}`}
          state="ready"
          defaultSort={{ key: 'ts', direction: 'desc' }}
          search={{
            label: 'Search loaded audit entries',
            labelVisuallyHidden: true,
            placeholder: 'Search loaded entries',
            searchValue: (e) => `${e.action} ${e.actor ?? ''} ${e.target} ${tenantNameById.get(e.tenantId) ?? e.tenantId} ${e.from ?? ''} ${e.to ?? ''}`,
          }}
          exportFileName="role-audit-entries.csv"
        />
      )}
    </div>
  )
}
