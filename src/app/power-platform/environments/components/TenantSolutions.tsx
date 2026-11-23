'use client'

import { useEffect, useRef, useState } from 'react'
import { z } from 'zod'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { DataTable, type DataTableColumn } from '@/components/ui/data-table'
import {
  TenantSolutionInventorySchema,
  type InventorySolution, type SolutionEnvironment, type TenantSolutionAction, type TenantSolutionInventory,
} from '@/lib/schemas/tenantSolutions'

const API = '/api/power-platform/tenant-solutions'
const TenantsSchema = z.object({ tenants: z.array(z.object({ tenantId: z.string(), displayName: z.string() })) })
const ExportSchema = z.object({ AsyncOperationId: z.string(), ExportJobId: z.string(), auditRecorded: z.boolean() })
const ImportSchema = z.object({ AsyncOperationId: z.string(), auditRecorded: z.boolean() })
const StatusSchema = z.object({ complete: z.boolean(), succeeded: z.boolean(), auditRecorded: z.boolean().optional() })

async function readJson(response: Response): Promise<unknown> {
  if (!response.ok) {
    const body: unknown = await response.json()
    const parsed = z.object({ outcomeUnknown: z.boolean().optional() }).safeParse(body)
    const outcomeUnknown = parsed.success && parsed.data.outcomeUnknown === true
    const message = response.status === 401
      ? 'Sign-in or delegated consent is required in the selected tenant. No access changes were made.'
      : response.status === 403
        ? 'Access denied. Verify your tenant role and delegated environment permissions; no app-only retry was attempted.'
        : response.status === 409
          ? 'The package changed, is incompatible, or this solution already exists in the destination. Review the inventory and use native upgrade tools for existing solutions.'
          : response.status === 413
            ? 'The package exceeds this workflow size limit. Use native Power Apps migration tools.'
            : 'The request failed. Review permissions and native Power Apps system jobs.'
    throw Object.assign(new Error(message), { outcomeUnknown })
  }
  return response.json()
}

async function action(input: TenantSolutionAction) {
  return readJson(await fetch(API, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input),
  }))
}

interface SelectedSolution {
  scope: SolutionEnvironment
  solution: InventorySolution
}

function EnvironmentInventory({ tenantId, kind, disabled, onSolution, onTarget }: {
  tenantId: string
  kind: 'source' | 'destination'
  disabled: boolean
  onSolution: (selection: SelectedSolution) => void
  onTarget: (scope: SolutionEnvironment) => void
}) {
  const [inventory, setInventory] = useState<TenantSolutionInventory | null>(null)
  const [error, setError] = useState('')
  const [search, setSearch] = useState('')
  const [groups, setGroups] = useState<Record<string, { data?: TenantSolutionInventory; error?: string; loading?: boolean }>>({})
  const controller = useRef<AbortController | null>(null)

  useEffect(() => {
    const abort = new AbortController()
    controller.current = abort
    void fetch(`${API}?${new URLSearchParams({ tenantId })}`, { signal: abort.signal, cache: 'no-store' })
      .then(readJson).then(value => {
        if (!abort.signal.aborted) {
          const data = TenantSolutionInventorySchema.parse(value)
          if (data.tenantId.toLowerCase() !== tenantId.toLowerCase()) throw new Error('Inventory tenant mismatch.')
          setInventory(data)
        }
      }).catch(() => {
        if (!abort.signal.aborted) setError('Unable to discover this tenant. Verify delegated access and use Refresh to try again.')
      })
    return () => abort.abort()
  }, [tenantId])

  async function load(environmentId: string) {
    setGroups(prev => ({ ...prev, [environmentId]: { loading: true } }))
    const signal = controller.current?.signal
    try {
      const response = await fetch(`${API}?${new URLSearchParams({ tenantId, environmentId })}`, { signal, cache: 'no-store' })
      const data = TenantSolutionInventorySchema.parse(await readJson(response))
      if (data.tenantId.toLowerCase() !== tenantId.toLowerCase()
        || data.environmentId?.toLowerCase() !== environmentId.toLowerCase()) throw new Error('Inventory scope mismatch.')
      if (!signal?.aborted) setGroups(prev => ({ ...prev, [environmentId]: { data } }))
    } catch {
      if (!signal?.aborted) setGroups(prev => ({
        ...prev, [environmentId]: { error: 'Solutions unavailable. This is not an empty inventory. Verify delegated Dataverse access.' },
      }))
    }
  }

  if (error) return <p role="alert">{error}</p>
  if (!inventory) return <p role="status">Loading environments...</p>

  const solutionColumns = (environmentId: string): DataTableColumn<InventorySolution>[] => [
    {
      key: 'friendlyname', header: 'Solution', rowHeader: true, sortable: true,
      sortValue: solution => solution.friendlyname, cell: solution => solution.friendlyname,
    },
    {
      key: 'uniquename', header: 'Unique name', sortable: true,
      sortValue: solution => solution.uniquename, cell: solution => solution.uniquename,
    },
    {
      key: 'version', header: 'Version', sortable: true,
      sortValue: solution => solution.version, cell: solution => solution.version,
    },
    {
      key: 'package', header: 'Package', sortable: true,
      sortValue: solution => (solution.ismanaged ? 'Managed' : 'Unmanaged'),
      cell: solution => (solution.ismanaged ? 'Managed' : 'Unmanaged'),
    },
    {
      key: 'migration', header: 'Migration',
      cell: solution => kind === 'source' && !solution.ismanaged && !/^(Default|Active)$/i.test(solution.uniquename)
        ? <button type="button" className="portal-btn portal-btn-secondary" disabled={disabled}
          aria-label={`Select ${solution.friendlyname} for migration`}
          onClick={() => onSolution({ scope: { tenantId, environmentId }, solution })}>Select</button>
        : kind === 'source' ? 'Not exportable here' : 'Inventory only',
    },
  ]

  return <div className="space-y-3">
    <label className="block">Search loaded {kind} solutions
      <input className="portal-surface block w-full rounded border p-2" value={search}
        onChange={event => setSearch(event.target.value)} type="search" />
    </label>
    {!inventory.complete && <p role="status">Partial environment inventory: some environments may be missing.</p>}
    {inventory.environments.length === 0 && <p>No environments returned for this tenant.</p>}
    {inventory.environments.map(environment => {
      const group = groups[environment.environmentId]
      return <details key={environment.environmentId} className="portal-card rounded border p-3">
        <summary className="cursor-pointer break-words">{environment.displayName} ({environment.environmentId})</summary>
        {!environment.hasDataverse ? <p>No supported Dataverse organization; solution migration is unavailable.</p> : <div className="mt-3 space-y-3">
          {kind === 'destination' && <button type="button" className="portal-btn portal-btn-secondary" disabled={disabled}
            onClick={() => onTarget({ tenantId, environmentId: environment.environmentId })}>Select destination</button>}
          <button type="button" className="portal-btn portal-btn-secondary" disabled={disabled || group?.loading}
            onClick={() => void load(environment.environmentId)}>{group?.data ? 'Refresh solutions' : 'Load solutions'}</button>
          {group?.loading && <p role="status">Loading solutions...</p>}
          {group?.error && <p role="alert">{group.error}</p>}
          {group?.data && <>
            <p className="text-sm">{group.data.solutions.length} returned solutions. Checked {new Date(group.data.checkedAt).toLocaleString('en-US')}.</p>
            {!group.data.complete && <p role="status">Partial inventory. Do not use this list as a complete consolidation or cleanup inventory.</p>}
            <DataTable<InventorySolution>
              caption={`Solutions in ${environment.displayName}, tenant ${tenantId}`}
              columns={solutionColumns(environment.environmentId)}
              rows={group.data.solutions.filter(solution =>
                `${solution.friendlyname} ${solution.uniquename} ${solution.version}`.toLowerCase().includes(search.toLowerCase()),
              )}
              loadedCount={group.data.solutions.length}
              getRowKey={solution => solution.solutionid}
              emptyMessage={group.data.solutions.length === 0 ? 'No solutions returned.' : 'No loaded solutions match this search.'}
            />
          </>}
        </div>}
      </details>
    })}
  </div>
}

interface Job {
  phase: 'export' | 'ready' | 'import' | 'done' | 'unknown' | 'failed'
  operationId: string
  exportJobId: string
  importJobId?: string
}

export default function TenantSolutions() {
  const [open, setOpen] = useState(false)
  const [tenants, setTenants] = useState<z.infer<typeof TenantsSchema>['tenants']>([])
  const [sourceTenant, setSourceTenant] = useState('')
  const [destinationTenant, setDestinationTenant] = useState('')
  const [source, setSource] = useState<SelectedSolution | null>(null)
  const [destination, setDestination] = useState<SolutionEnvironment | null>(null)
  const [job, setJob] = useState<Job | null>(null)
  const [confirmation, setConfirmation] = useState('')
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [revision, setRevision] = useState(0)
  const archive = useRef<string | null>(null)
  const inFlight = useRef(false)

  useEffect(() => {
    if (!open || tenants.length) return
    const abort = new AbortController()
    void fetch('/api/multi-tenant/tenants', { signal: abort.signal }).then(readJson).then(value => {
      if (!abort.signal.aborted) setTenants(TenantsSchema.parse(value).tenants)
    }).catch(() => {
      if (!abort.signal.aborted) setError('Unable to load registered tenants. Close and reopen to retry.')
    })
    return () => abort.abort()
  }, [open, tenants.length])
  useEffect(() => () => { archive.current = null }, [])

  function reset() {
    archive.current = null
    setSource(null); setDestination(null); setConfirmation(''); setError(''); setMessage(''); setJob(null)
    setRevision(value => value + 1)
  }

  async function run(operation: () => Promise<void>) {
    if (inFlight.current) return
    inFlight.current = true
    setBusy(true); setError('')
    try { await operation() } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Request could not be confirmed.')
      if (failure && typeof failure === 'object' && 'outcomeUnknown' in failure && failure.outcomeUnknown === false) {
        setJob(previous => previous?.phase === 'unknown' ? { ...previous, phase: 'failed' } : previous)
      }
    } finally { inFlight.current = false; setBusy(false) }
  }

  async function exportSolution() {
    if (!source || !destination) return
    setJob({ phase: 'unknown', operationId: '', exportJobId: '' })
    setMessage('Export dispatch pending. Do not submit a duplicate export.')
    const data = ExportSchema.parse(await action({
      action: 'export', scope: source.scope, solutionId: source.solution.solutionid,
      solutionName: source.solution.uniquename, version: source.solution.version,
    }))
    setJob({ phase: 'export', operationId: data.AsyncOperationId, exportJobId: data.ExportJobId })
    setMessage(`Export accepted, not completed.${data.auditRecorded ? '' : ' Result audit persistence failed; the attempt was recorded.'}`)
  }

  async function checkStatus() {
    if (!source || !destination || !job) return
    const scope = job.phase === 'import' ? destination : source.scope
    const data = StatusSchema.parse(await readJson(await fetch(
      `${API}?${new URLSearchParams({ ...scope, operationId: job.operationId })}`, { cache: 'no-store' },
    )))
    if (!data.complete) { setMessage('Operation is still running. Check again later; do not resubmit.'); return }
    if (!data.succeeded) {
      archive.current = null
      setJob({ ...job, phase: 'failed' })
      setMessage('Operation failed or was canceled. Inspect the native environment system job before starting another migration.')
      return
    }
    if (job.phase === 'import') {
      setJob({ ...job, phase: 'done' })
      setMessage(`Dataverse confirms import completed. Source apps were kept. Review destination connections, environment variables, and activation in Power Apps.${data.auditRecorded === false ? ' Completion audit persistence failed.' : ''}`)
      return
    }
    const exported = z.object({ ExportSolutionFile: z.string() }).parse(await action({
      action: 'download', scope: source.scope, exportJobId: job.exportJobId,
    }))
    archive.current = exported.ExportSolutionFile
    setJob({ ...job, phase: 'ready' })
    setMessage(`Managed package exported. Review the destination and type its environment ID to authorize import.${data.auditRecorded === false ? ' Completion audit persistence failed.' : ''}`)
  }

  async function importSolution() {
    if (!source || !destination || !job || !archive.current || confirmation !== destination.environmentId) return
    const importJobId = crypto.randomUUID()
    setJob({ ...job, phase: 'unknown', importJobId })
    setMessage('Import dispatch pending. If the response is lost, reconcile this import job in the destination before retrying.')
    const packageData = archive.current
    archive.current = null
    const data = ImportSchema.parse(await action({
      action: 'import', source: source.scope, scope: destination, importJobId,
      solutionName: source.solution.uniquename, version: source.solution.version,
      customizationFile: packageData, confirmedEnvironmentId: confirmation,
    }))
    setJob({ ...job, phase: 'import', operationId: data.AsyncOperationId, importJobId })
    setMessage(`Import accepted, not completed.${data.auditRecorded ? '' : ' Result audit persistence failed; the attempt was recorded.'}`)
  }

  const locked = busy || !!job
  return <>
    <button type="button" className="portal-btn portal-btn-secondary" onClick={() => setOpen(true)}>Solutions across tenants</button>
    <Dialog open={open} onOpenChange={next => { if (!busy) setOpen(next) }}>
      <DialogContent size="full" className="overflow-y-auto portal-surface p-6 space-y-4">
        <DialogTitle>Solutions across tenants</DialogTitle>
        <DialogDescription>Browse registered tenants by environment and migrate one unmanaged solution as a managed package. Source apps stay intact. A tenant ID alone never grants access.</DialogDescription>
        <p>Requires delegated access in both tenants. This workflow installs new solutions only; use Power Apps for existing solution upgrades. Connections and environment-variable values are not remapped; package defaults may carry source settings. Review package configuration before importing. Business data and ownership are not migrated. Workflows are not activated and dependency checks are not skipped. Packages are limited to 10 MiB; use Power Apps for larger or advanced migrations.</p>
        <div className="grid gap-4 lg:grid-cols-2">
          {(['source', 'destination'] as const).map(kind => {
            const tenantId = kind === 'source' ? sourceTenant : destinationTenant
            return <section key={kind} className="min-w-0 space-y-3">
              <h3 className="font-semibold">{kind === 'source' ? 'Source' : 'Destination'} tenant</h3>
              <label className="block">
                <span>Choose {kind} tenant</span>
                <select className="portal-surface w-full rounded border p-2" value={tenantId} disabled={locked}
                  onChange={event => {
                    reset()
                    if (kind === 'source') setSourceTenant(event.target.value)
                    else setDestinationTenant(event.target.value)
                  }}>
                  <option value="">Select a registered tenant</option>
                  {tenants.map(tenant => <option key={tenant.tenantId} value={tenant.tenantId}
                    disabled={tenant.tenantId === (kind === 'source' ? destinationTenant : sourceTenant)}>
                    {tenant.displayName} ({tenant.tenantId})
                  </option>)}
                </select>
              </label>
              {tenantId && <EnvironmentInventory key={`${kind}-${tenantId}-${revision}`} tenantId={tenantId} kind={kind}
                disabled={locked} onSolution={setSource} onTarget={scope => { setDestination(scope); setConfirmation('') }} />}
            </section>
          })}
        </div>
        <section className="portal-card space-y-3 rounded border p-3" aria-label="Migration review">
          <h3 className="font-semibold">Migration review</h3>
          <p className="break-all">Source: {source ? `${source.solution.friendlyname} / ${source.solution.uniquename} / ${source.solution.version} / ${source.scope.tenantId} / ${source.scope.environmentId}` : 'No solution selected'}</p>
          <p className="break-all">Destination: {destination ? `${destination.tenantId} / ${destination.environmentId}` : 'No environment selected'}</p>
          <p>Import can change existing destination components. Source applications will not be deleted or quarantined.</p>
          {!job && <button type="button" className="portal-btn portal-btn-primary" disabled={busy || !source || !destination}
            onClick={() => void run(exportSolution)}>Export reviewed solution as managed</button>}
          {job?.phase === 'ready' && destination && <>
            <label className="block">Type destination environment ID to confirm import
              <input className="portal-surface block w-full rounded border p-2" value={confirmation}
                disabled={busy} onChange={event => setConfirmation(event.target.value)} autoComplete="off" />
            </label>
            <button type="button" className="portal-btn portal-btn-primary" disabled={busy || confirmation !== destination.environmentId}
              onClick={() => void run(importSolution)}>Confirm import to reviewed destination</button>
          </>}
          {(job?.phase === 'export' || job?.phase === 'import') && <button type="button" className="portal-btn portal-btn-secondary"
            disabled={busy} onClick={() => void run(checkStatus)}>Check {job.phase} status</button>}
          {job && <p className="break-all">System job: {job.operationId || 'Response not confirmed'}. {job.importJobId && `Import job: ${job.importJobId}`}</p>}
          {job?.phase === 'unknown' && <p role="alert">Outcome unknown. Do not retry. Reconcile system jobs in the native source or destination environment first. Reloading this page does not cancel provider work.</p>}
          {destination && <a className="portal-btn portal-btn-secondary" target="_blank" rel="noopener noreferrer"
            href={`https://make.powerapps.com/environments/${encodeURIComponent(destination.environmentId)}/solutions?tenantId=${encodeURIComponent(destination.tenantId)}`}>Open destination in Power Apps</a>}
          <button type="button" className="portal-btn portal-btn-secondary" disabled={busy || (!!job && job.phase !== 'done' && job.phase !== 'failed')}
            onClick={reset}>{job ? 'Start another migration' : 'Refresh inventories and clear selection'}</button>
        </section>
        {message && <p role="status">{message}</p>}
        {error && <p role="alert">{error}</p>}
        <p className="text-sm">Closing does not cancel accepted provider work. This tab retains job IDs, but reloading loses this local draft. No background polling runs.</p>
      </DialogContent>
    </Dialog>
  </>
}
