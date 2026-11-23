'use client'

import { useMemo, useState } from 'react'
import { useApiData } from '@/lib/apiClient'
import { ShieldCheckIcon } from '@heroicons/react/24/outline'
import PageHeader from '@/app/components/PageHeader'
import { DataTable, type DataTableColumn } from '@/components/ui/data-table'
import { useConfirm } from '@/components/ui/use-confirm'

const DEFAULT_SPN_APP_ID = '32c72b33-a331-4545-ad5a-6d2fdf961c4c'
const GUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const CONCURRENCY = 3

interface Environment {
  name: string
  id?: string
  properties?: {
    displayName?: string
    environmentSku?: string
    linkedEnvironmentMetadata?: {
      instanceUrl?: string
      domainName?: string
    }
  }
}

interface EnvironmentsResponse {
  value?: Environment[]
}

type Status = 'idle' | 'pending' | 'running' | 'success' | 'skipped' | 'error'

interface EnvRow {
  id: string
  displayName: string
  sku: string
  instanceUrl: string | null
  status: Status
  message?: string
}

function extractEnvironmentId(env: Environment): string {
  if (env.id) {
    const tail = env.id.split('/').pop()
    if (tail) return tail
  }
  const tail = env.name?.split('/').pop()
  return tail || env.name || ''
}

export default function GrantSpnBulkPage() {
  const confirm = useConfirm()
  const [spnAppId, setSpnAppId] = useState<string>(DEFAULT_SPN_APP_ID)
  const [selected, setSelected] = useState<Record<string, boolean>>({})
  const [rows, setRows] = useState<Record<string, EnvRow>>({})
  const [running, setRunning] = useState<boolean>(false)
  const [globalError, setGlobalError] = useState<string | null>(null)
  const [initialized, setInitialized] = useState<boolean>(false)

  const {
    data: environmentsData,
    error: environmentsError,
    isLoading: environmentsLoading,
  } = useApiData<EnvironmentsResponse>('/api/power-platform/environments', {
    revalidateOnFocus: false,
    dedupingInterval: 30000,
  })

  const environments = useMemo<EnvRow[]>(() => {
    const list = environmentsData?.value || []
    return list
      .map((env) => {
        const id = extractEnvironmentId(env)
        const meta = env.properties?.linkedEnvironmentMetadata
        return {
          id,
          displayName: env.properties?.displayName || id,
          sku: env.properties?.environmentSku || 'Unknown',
          instanceUrl: meta?.instanceUrl || (meta?.domainName ? `https://${meta.domainName}.crm.dynamics.com` : null),
          status: (rows[id]?.status ?? 'idle') as Status,
          message: rows[id]?.message,
        } satisfies EnvRow
      })
      .filter((e) => !!e.id)
  }, [environmentsData, rows])

  // Default: select all once when environments first load
  if (!initialized && environments.length > 0) {
    const initial: Record<string, boolean> = {}
    for (const env of environments) initial[env.id] = true
    setSelected(initial)
    setInitialized(true)
  }

  const selectedCount = Object.values(selected).filter(Boolean).length
  const dataverseSelectedCount = environments.filter((e) => selected[e.id] && e.instanceUrl).length
  const selectedKeys = useMemo(
    () => environments.filter((e) => selected[e.id]).map((e) => e.id),
    [environments, selected],
  )

  // Every environment stays visible (no table search), so DataTable's visible-row pruning never hides a reviewed target.
  function setSelectedKeys(keys: string[]) {
    if (running) return
    const chosen = new Set(keys)
    const next: Record<string, boolean> = {}
    for (const env of environments) next[env.id] = chosen.has(env.id)
    setSelected(next)
  }

  function setAll(value: boolean) {
    const next: Record<string, boolean> = {}
    for (const env of environments) next[env.id] = value
    setSelected(next)
  }

  function updateRow(id: string, patch: Partial<EnvRow>) {
    setRows((prev) => ({
      ...prev,
      [id]: { ...(prev[id] ?? environments.find((e) => e.id === id)!), ...patch },
    }))
  }

  async function grantOne(env: EnvRow): Promise<void> {
    updateRow(env.id, { ...env, status: 'running', message: 'Calling Power Platform addAppUser...' })
    try {
      const res = await fetch('/api/power-platform/create-app-user', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          environmentId: env.id,
          servicePrincipalAppId: spnAppId,
        }),
      })
      const data = await res.json().catch(() => ({}))
      if (res.ok) {
        updateRow(env.id, { ...env, status: 'success', message: 'System Administrator assigned' })
        return
      }
      const detail =
        data?.details || data?.error || data?.apiResponse?.error?.message || `HTTP ${res.status}`
      const text = typeof detail === 'string' ? detail : JSON.stringify(detail)
      const alreadyExists = /already (exists|has access)|duplicate/i.test(text)
      updateRow(env.id, {
        ...env,
        status: alreadyExists ? 'skipped' : 'error',
        message: text.slice(0, 400),
      })
    } catch (e) {
      updateRow(env.id, { ...env, status: 'error', message: (e as Error).message })
    }
  }

  async function confirmGrant(targets: EnvRow[]): Promise<boolean> {
    const withoutDataverse = targets.filter((e) => !e.instanceUrl).length
    return Boolean(
      await confirm({
        title: targets.length === 1 ? `Grant System Administrator on ${targets[0].displayName}?` : `Grant System Administrator on ${targets.length} environments?`,
        description: (
          <>
            Service principal <span className="font-mono">{spnAppId}</span> will be added as an application user with the
            System Administrator role on {targets.length === 1 ? 'this environment' : `${targets.length} environments`}.
            It gains full access to the data and customizations in each one.
            {withoutDataverse > 0
              ? ` ${withoutDataverse} of them show no Dataverse database, so those requests are expected to fail.`
              : ''}
          </>
        ),
        confirmText: targets.length === 1 ? 'Grant access' : `Grant on ${targets.length} environments`,
        destructive: true,
        requireText: targets.length > 1 ? { label: 'Type GRANT to confirm', expected: 'GRANT' } : undefined,
      })
    )
  }

  async function grantSingle(env: EnvRow) {
    if (running || !GUID_REGEX.test(spnAppId)) return
    if (!(await confirmGrant([env]))) return
    await grantOne(env)
  }

  async function runBulk(scope: 'selected' | 'all' | 'failed') {
    if (running) return
    setGlobalError(null)
    if (!GUID_REGEX.test(spnAppId)) {
      setGlobalError('Service principal Application ID must be a valid GUID')
      return
    }
    const targets =
      scope === 'all'
        ? environments
        : scope === 'failed'
          ? environments.filter((e) => rows[e.id]?.status === 'error')
          : environments.filter((e) => selected[e.id])
    if (targets.length === 0) {
      setGlobalError('No environments selected')
      return
    }
    if (!(await confirmGrant(targets))) return
    setRunning(true)
    // mark all targets pending
    setRows((prev) => {
      const next = { ...prev }
      for (const env of targets) next[env.id] = { ...env, status: 'pending', message: 'Queued' }
      return next
    })

    // simple concurrency limiter
    const queue = [...targets]
    async function worker() {
      while (queue.length) {
        const env = queue.shift()
        if (!env) return
        await grantOne(env)
      }
    }
    await Promise.all(Array.from({ length: Math.min(CONCURRENCY, queue.length) }, worker))
    setRunning(false)
  }

  const summary = useMemo(() => {
    const counts = { success: 0, skipped: 0, error: 0, running: 0, pending: 0 }
    for (const env of environments) {
      const s = rows[env.id]?.status
      if (s && s in counts) counts[s as keyof typeof counts]++
    }
    return counts
  }, [rows, environments])

  const columns: DataTableColumn<EnvRow>[] = [
    {
      key: 'environment',
      header: 'Environment',
      cell: (env) => (
        <>
          <div className="font-medium">{env.displayName}</div>
          <div className="text-xs text-(--portal-standard-muted) font-mono">{env.id}</div>
        </>
      ),
      exportValue: (env) => env.displayName,
      sortable: true,
      sortValue: (env) => env.displayName,
      rowHeader: true,
      disableHiding: true,
    },
    {
      key: 'sku',
      header: 'SKU',
      cell: (env) => env.sku,
      sortable: true,
      sortValue: (env) => env.sku,
    },
    {
      key: 'dataverse',
      header: 'Dataverse',
      cell: (env) =>
        env.instanceUrl ? (
          <a
            className="text-(--portal-standard-info-text) hover:underline text-xs break-all"
            href={env.instanceUrl}
            target="_blank"
            rel="noopener noreferrer"
          >
            {env.instanceUrl.replace(/^https?:\/\//, '')}
          </a>
        ) : (
          <span className="text-xs text-(--portal-standard-muted)">none</span>
        ),
      sortable: true,
      sortValue: (env) => (env.instanceUrl ? 1 : 0),
    },
    {
      key: 'status',
      header: 'Status',
      cell: (env) => (
        <>
          <StatusBadge status={env.status} />
          {env.message && (
            <div
              className={`mt-1 text-xs ${
                env.status === 'error'
                  ? 'text-(--portal-standard-danger-text)'
                  : 'text-(--portal-standard-muted)'
              }`}
            >
              {env.message}
            </div>
          )}
        </>
      ),
      sortable: true,
      sortValue: (env) => env.status,
    },
    {
      key: 'action',
      header: 'Action',
      cell: (env) => (
        <button
          type="button"
          onClick={() => void grantSingle(env)}
          disabled={running || env.status === 'running' || env.status === 'pending' || !GUID_REGEX.test(spnAppId)}
          aria-label={`Grant System Administrator on ${env.displayName}`}
          className="px-3 py-1 text-xs rounded bg-(--portal-standard-action) text-white hover:bg-(--portal-standard-action-hover) disabled:opacity-50"
        >
          Grant
        </button>
      ),
      exportable: false,
      disableHiding: true,
    },
  ]

  return (
    <div className="max-w-5xl mx-auto p-4 sm:p-6 space-y-6">
      <PageHeader
        title="Grant service principal System Administrator"
        description="Add a Microsoft Entra service principal as an application user with the System Administrator security role on one, several, or all Power Platform environments with a Dataverse database."
        icon={ShieldCheckIcon}
        accent="blue"
        className="!mb-0"
      />

      <section className="portal-card p-4 sm:p-6 space-y-4">
        <div>
          <label
            htmlFor="spn-app-id"
            className="block text-sm font-semibold text-(--portal-standard-text) mb-1"
          >
            Service principal application (client) ID
          </label>
          <input
            id="spn-app-id"
            type="text"
            value={spnAppId}
            onChange={(e) => setSpnAppId(e.target.value.trim())}
            className="w-full border border-(--portal-standard-border) rounded px-3 py-2 bg-(--portal-standard-panel) text-(--portal-standard-text) font-mono text-sm"
            placeholder="00000000-0000-0000-0000-000000000000"
            pattern="[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}"
            disabled={running}
            aria-label="Service principal Application ID"
          />
          <p className="mt-1 text-xs text-(--portal-standard-muted)">
            GUID of the Entra app registration. Pre-filled with{' '}
            <code className="font-mono">{DEFAULT_SPN_APP_ID}</code>; change it to grant a different
            service principal.
          </p>
        </div>

        <div className="rounded border border-(--portal-standard-warning-text)/30 bg-(--portal-standard-warning-bg) p-3 text-sm text-(--portal-standard-warning-text)">
          <strong>Heads up:</strong> The service principal will be granted full <strong>System
          Administrator</strong> rights on every selected environment. You must hold a Power
          Platform / Dynamics 365 Administrator role for the API call to succeed.
        </div>
      </section>

      <section className="portal-card p-4 sm:p-6">
        <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
          <div>
            <h2 className="text-lg font-semibold text-(--portal-standard-text)">Environments</h2>
            <p className="text-xs text-(--portal-standard-muted)">
              {environmentsLoading
                ? 'Loading environments...'
                : `${environments.length} total · ${selectedCount} selected · ${dataverseSelectedCount} with Dataverse`}
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => setAll(true)}
              disabled={running || environmentsLoading}
              className="px-3 py-1.5 text-sm rounded border border-(--portal-standard-border) text-(--portal-standard-text) hover:bg-(--portal-standard-border)/30 disabled:opacity-50"
            >
              Select all
            </button>
            <button
              type="button"
              onClick={() => setAll(false)}
              disabled={running || environmentsLoading}
              className="px-3 py-1.5 text-sm rounded border border-(--portal-standard-border) text-(--portal-standard-text) hover:bg-(--portal-standard-border)/30 disabled:opacity-50"
            >
              Clear
            </button>
            <button
              type="button"
              onClick={() => runBulk('selected')}
              disabled={running || environmentsLoading || selectedCount === 0}
              className="px-4 py-1.5 text-sm rounded bg-(--portal-standard-action) text-white font-semibold hover:bg-(--portal-standard-action-hover) disabled:opacity-50"
            >
              {running ? 'Granting…' : `Grant to selected (${selectedCount})`}
            </button>
            <button
              type="button"
              onClick={() => runBulk('all')}
              disabled={running || environmentsLoading || environments.length === 0}
              className="portal-btn portal-btn-danger px-4 py-1.5 text-sm font-semibold"
              title="Grant to every environment in the tenant"
            >
              Grant to all environments
            </button>
          </div>
        </div>

        {globalError && (
          <div role="alert" className="mb-3 rounded border border-(--portal-standard-danger-text)/30 bg-(--portal-standard-danger-bg) p-3 text-sm text-(--portal-standard-danger-text)">
            {globalError}
          </div>
        )}

        {environmentsError && (
          <div role="alert" className="rounded border border-(--portal-standard-danger-text)/30 bg-(--portal-standard-danger-bg) p-3 text-sm text-(--portal-standard-danger-text)">
            Failed to load environments: {environmentsError.message}
          </div>
        )}

        {!environmentsLoading && !environmentsError && environments.length === 0 && (
          <div className="text-sm text-(--portal-standard-muted)">
            No environments returned. You may not have Power Platform admin permissions in this
            tenant.
          </div>
        )}

        {environments.length > 0 && (
          <DataTable<EnvRow>
            caption="Service principal grant results"
            columns={columns}
            rows={environments}
            getRowKey={(env) => env.id}
            state="ready"
            defaultSort={{ key: 'environment', direction: 'asc' }}
            columnPicker={{ storageKey: 'portal360.power-platform.grant-spn-bulk.columns' }}
            selection={{
              selectedKeys,
              onSelectionChange: setSelectedKeys,
              rowLabel: (env) => `Select ${env.displayName}`,
            }}
          />
        )}

        {(summary.success > 0 || summary.skipped > 0 || summary.error > 0) && (
          <div role="status" className="mt-4 flex flex-wrap items-center gap-3 text-sm text-(--portal-standard-muted)">
            <span>
              <strong>Run summary:</strong> {summary.success} succeeded · {summary.skipped} already
              present · {summary.error} failed
              {summary.pending > 0 ? ` · ${summary.pending} queued` : ''}
              {summary.running > 0 ? ` · ${summary.running} running` : ''}
            </span>
            {summary.error > 0 && !running && (
              <button
                type="button"
                onClick={() => runBulk('failed')}
                className="portal-btn portal-btn-secondary portal-btn-sm"
              >
                Retry {summary.error} failed
              </button>
            )}
          </div>
        )}
      </section>
    </div>
  )
}

function StatusBadge({ status }: { status: Status }) {
  const map: Record<Status, { label: string; cls: string }> = {
    idle: { label: '—', cls: 'text-(--portal-standard-muted)' },
    pending: { label: 'Queued', cls: 'bg-(--portal-standard-surface) text-(--portal-standard-text)' },
    running: { label: 'Running', cls: 'bg-(--portal-standard-info-bg) text-(--portal-standard-info-text)' },
    success: { label: 'Granted', cls: 'bg-(--portal-standard-success-bg) text-(--portal-standard-success-text)' },
    skipped: { label: 'Already present', cls: 'bg-(--portal-standard-warning-bg) text-(--portal-standard-warning-text)' },
    error: { label: 'Failed', cls: 'bg-(--portal-standard-danger-bg) text-(--portal-standard-danger-text)' },
  }
  const { label, cls } = map[status]
  return (
    <span className={`inline-block px-2 py-0.5 rounded text-xs font-medium ${cls}`}>{label}</span>
  )
}
