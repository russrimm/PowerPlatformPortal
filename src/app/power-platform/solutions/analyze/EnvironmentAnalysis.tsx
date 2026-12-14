'use client'

import { useCallback, useEffect, useId, useRef, useState } from 'react'
import { z } from 'zod'
import { ArrowPathIcon, DocumentMagnifyingGlassIcon, ExclamationTriangleIcon, XMarkIcon } from '@heroicons/react/24/outline'
import { AccessStateNotice } from '@/components/ui/access-state'
import { DataTable, type DataTableColumn } from '@/components/ui/data-table'
import { resolveAccessState, type AccessState } from '@/lib/accessState'
import { describeFailureMessage } from '@/lib/clientAuthRecovery'
import { maskDisplayName } from '@/lib/power-platform/solution-analysis/report-builder'
import type { SolutionAnalysisResponse } from '@/lib/power-platform/solution-analysis/types'
import {
  AnalysisCatalogSchema,
  AnalysisStageSchema,
  type AnalysisCatalog,
  type CatalogSolution,
} from '@/lib/schemas/solutionAnalysis'
import { TenantSolutionInventorySchema, type TenantSolutionInventory } from '@/lib/schemas/tenantSolutions'
import SolutionAnalysisReport from './SolutionAnalysisReport'

const TenantsSchema = z.object({ tenants: z.array(z.object({ tenantId: z.string(), displayName: z.string() })) })
const StageEventSchema = z.object({ type: z.literal('stage'), stage: AnalysisStageSchema, detail: z.string() })
const ErrorEventSchema = z.object({ type: z.literal('error'), status: z.number(), body: z.record(z.string(), z.unknown()) })

interface Failure {
  state: AccessState | null
  message: string
}

const STAGE_LABELS: Record<string, string> = {
  connect: 'Check access',
  metadata: 'Read metadata',
  export: 'Export package',
  analyze: 'Analyze',
  done: 'Done',
}

function describe(status: number, body: unknown, subject: string): Failure {
  return {
    state: resolveAccessState({ status, body }, { subject, canRetry: true }),
    message: describeFailureMessage(status, body, subject),
  }
}

async function readError(response: Response, subject: string): Promise<Failure> {
  const body: unknown = await response.json().catch(() => null)
  return describe(response.status, body, subject)
}

function isReport(value: unknown): value is SolutionAnalysisResponse {
  const record = value as { success?: unknown; metadata?: { findings?: unknown; analyzer?: unknown; health?: unknown } } | null
  return Boolean(record && record.success === true && record.metadata && Array.isArray(record.metadata.findings) && record.metadata.analyzer && record.metadata.health)
}

function formatDate(value: string | undefined): string {
  if (!value) return 'Not available'
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? 'Not available' : date.toLocaleDateString('en-US')
}

export default function EnvironmentAnalysis() {
  const id = useId()
  const [tenants, setTenants] = useState<{ tenantId: string; displayName: string }[]>([])
  const [tenantsError, setTenantsError] = useState('')
  const [tenantId, setTenantId] = useState('')
  const [inventory, setInventory] = useState<TenantSolutionInventory | null>(null)
  const [environmentId, setEnvironmentId] = useState('')
  const [catalog, setCatalog] = useState<AnalysisCatalog | null>(null)
  const [loading, setLoading] = useState<'environments' | 'solutions' | null>(null)
  const [failure, setFailure] = useState<Failure | null>(null)
  const [selected, setSelected] = useState<CatalogSolution | null>(null)
  const [includePackage, setIncludePackage] = useState(true)
  const [running, setRunning] = useState(false)
  const [stages, setStages] = useState<{ stage: string; detail: string }[]>([])
  const [elapsed, setElapsed] = useState(0)
  const [result, setResult] = useState<SolutionAnalysisResponse | null>(null)
  const [notice, setNotice] = useState('')
  const [environmentLabel, setEnvironmentLabel] = useState<string | undefined>()
  const loadRef = useRef<AbortController | null>(null)
  const runRef = useRef<AbortController | null>(null)
  const startedAt = useRef(0)

  useEffect(() => {
    const abort = new AbortController()
    void fetch('/api/multi-tenant/tenants', { signal: abort.signal, cache: 'no-store' })
      .then(async (response) => {
        if (!response.ok) throw new Error('tenants')
        const parsed = TenantsSchema.parse(await response.json())
        if (!abort.signal.aborted) setTenants(parsed.tenants)
      })
      .catch(() => {
        if (!abort.signal.aborted) setTenantsError('Registered tenants could not be loaded. Reload the page to try again.')
      })
    return () => abort.abort()
  }, [])

  useEffect(() => {
    if (!running) return
    const timer = window.setInterval(() => setElapsed(Math.floor((Date.now() - startedAt.current) / 1000)), 1000)
    return () => window.clearInterval(timer)
  }, [running])

  useEffect(() => () => {
    loadRef.current?.abort()
    runRef.current?.abort()
  }, [])

  const resetSelection = useCallback(() => {
    setSelected(null)
    setResult(null)
    setStages([])
    setNotice('')
    setFailure(null)
  }, [])

  const chooseTenant = useCallback(async (next: string) => {
    loadRef.current?.abort()
    resetSelection()
    setTenantId(next)
    setEnvironmentId('')
    setInventory(null)
    setCatalog(null)
    if (!next) return
    const abort = new AbortController()
    loadRef.current = abort
    setLoading('environments')
    try {
      const response = await fetch(`/api/power-platform/tenant-solutions?${new URLSearchParams({ tenantId: next })}`, { signal: abort.signal, cache: 'no-store' })
      if (!response.ok) {
        if (!abort.signal.aborted) setFailure(await readError(response, 'the environments in this tenant'))
        return
      }
      const parsed = TenantSolutionInventorySchema.parse(await response.json())
      if (!abort.signal.aborted && parsed.tenantId.toLowerCase() === next.toLowerCase()) setInventory(parsed)
    } catch {
      if (!abort.signal.aborted) setFailure({ state: null, message: 'The environments could not be read. This is not an empty tenant. Try again.' })
    } finally {
      if (loadRef.current === abort) setLoading(null)
    }
  }, [resetSelection])

  const chooseEnvironment = useCallback(async (next: string) => {
    loadRef.current?.abort()
    resetSelection()
    setEnvironmentId(next)
    setCatalog(null)
    if (!next || !tenantId) return
    const environment = inventory?.environments.find((entry) => entry.environmentId === next)
    setEnvironmentLabel(maskDisplayName(environment?.displayName))
    const abort = new AbortController()
    loadRef.current = abort
    setLoading('solutions')
    try {
      const response = await fetch(`/api/power-platform/solutions/analyze/catalog?${new URLSearchParams({ tenantId, environmentId: next })}`, { signal: abort.signal, cache: 'no-store' })
      if (!response.ok) {
        if (!abort.signal.aborted) setFailure(await readError(response, 'the solutions in this environment'))
        return
      }
      const parsed = AnalysisCatalogSchema.parse(await response.json())
      if (!abort.signal.aborted) setCatalog(parsed)
    } catch {
      if (!abort.signal.aborted) setFailure({ state: null, message: 'The solutions could not be read. This is not an empty environment. Try again.' })
    } finally {
      if (loadRef.current === abort) setLoading(null)
    }
  }, [inventory, resetSelection, tenantId])

  const run = useCallback(async () => {
    if (!selected || !tenantId || !environmentId || running) return
    const controller = new AbortController()
    runRef.current = controller
    startedAt.current = Date.now()
    setElapsed(0)
    setRunning(true)
    setResult(null)
    setFailure(null)
    setNotice('')
    setStages([])
    try {
      const response = await fetch('/api/power-platform/solutions/analyze/run', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: controller.signal,
        body: JSON.stringify({ tenantId, environmentId, solutionId: selected.solutionId, includePackage: includePackage && !selected.managed }),
      })
      if (!response.ok || !response.body) {
        setFailure(await readError(response, 'the solution analysis'))
        return
      }
      const reader = response.body.getReader()
      const decoder = new TextDecoder()
      let buffer = ''
      let finished = false
      const handle = (line: string) => {
        if (!line.trim()) return
        let event: unknown
        try { event = JSON.parse(line) } catch { return }
        const stage = StageEventSchema.safeParse(event)
        if (stage.success) {
          setStages((previous) => [...previous, { stage: stage.data.stage, detail: stage.data.detail }])
          return
        }
        const error = ErrorEventSchema.safeParse(event)
        if (error.success) {
          finished = true
          setFailure(describe(error.data.status, error.data.body, 'the solution analysis'))
          return
        }
        const candidate = (event as { type?: string; result?: unknown } | null)
        if (candidate?.type === 'result' && isReport(candidate.result)) {
          finished = true
          setResult(candidate.result)
        }
      }
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        buffer += decoder.decode(value, { stream: true })
        const lines = buffer.split('\n')
        buffer = lines.pop() ?? ''
        lines.forEach(handle)
      }
      handle(buffer)
      if (!finished && !controller.signal.aborted) {
        setFailure({ state: null, message: 'The analysis ended before it returned a report. Nothing was changed. Run it again.' })
      }
    } catch {
      if (controller.signal.aborted) setNotice('Analysis cancelled. Nothing in the environment was changed.')
      else setFailure({ state: null, message: 'The analysis could not be completed. Check your connection and run it again.' })
    } finally {
      if (runRef.current === controller) setRunning(false)
    }
  }, [environmentId, includePackage, running, selected, tenantId])

  const cancel = useCallback(() => {
    runRef.current?.abort()
  }, [])

  const columns: DataTableColumn<CatalogSolution>[] = [
    {
      key: 'displayName', header: 'Solution', rowHeader: true, sortable: true,
      sortValue: (solution) => solution.displayName.toLowerCase(), cell: (solution) => solution.displayName,
    },
    { key: 'uniqueName', header: 'Unique name', sortable: true, sortValue: (solution) => solution.uniqueName.toLowerCase(), cell: (solution) => solution.uniqueName },
    { key: 'publisher', header: 'Publisher', sortable: true, sortValue: (solution) => solution.publisher ?? '', cell: (solution) => solution.publisher ?? 'Not available' },
    { key: 'version', header: 'Version', sortable: true, sortValue: (solution) => solution.version, cell: (solution) => solution.version || 'Not available' },
    { key: 'package', header: 'Package', sortable: true, sortValue: (solution) => (solution.managed ? 'Managed' : 'Unmanaged'), cell: (solution) => (solution.managed ? 'Managed' : 'Unmanaged') },
    { key: 'installedOn', header: 'Installed', sortable: true, sortValue: (solution) => solution.installedOn ?? '', cell: (solution) => formatDate(solution.installedOn) },
    { key: 'modifiedOn', header: 'Modified', sortable: true, sortValue: (solution) => solution.modifiedOn ?? '', cell: (solution) => formatDate(solution.modifiedOn) },
    {
      key: 'componentCount', header: 'Components', numeric: true, sortable: true,
      sortValue: (solution) => solution.componentCount ?? -1,
      cell: (solution) => (solution.componentCount === undefined ? 'Not available' : solution.componentCount.toLocaleString('en-US')),
    },
    {
      key: 'select', header: 'Analyze', headerVisuallyHidden: true,
      cell: (solution) => (
        <button
          type="button" className="portal-btn portal-btn-secondary portal-btn-sm" disabled={running}
          aria-pressed={selected?.solutionId === solution.solutionId}
          aria-label={`Select ${solution.displayName} for analysis`}
          onClick={() => { setSelected(solution); setResult(null); setStages([]); setFailure(null); setNotice('') }}
        >{selected?.solutionId === solution.solutionId ? 'Selected' : 'Select'}</button>
      ),
    },
  ]

  const selectClass = 'portal-surface block w-full rounded border p-2 text-sm'
  const environments = inventory?.environments ?? []

  return (
    <div className="space-y-5">
      <section className="portal-card space-y-4 p-4 sm:p-5" aria-label="Choose a solution">
        <h2 className="text-lg font-semibold">1. Choose a tenant, environment and solution</h2>
        <p className="portal-standard-muted text-sm">
          The analysis is read-only. It uses your own delegated access. A tenant, environment or solution you cannot read is never replaced by another one.
        </p>
        {tenantsError && <p role="alert" className="portal-standard-status portal-standard-status-danger"><ExclamationTriangleIcon aria-hidden="true" className="h-5 w-5 shrink-0" /><span>{tenantsError}</span></p>}
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
          <label className="block text-sm" htmlFor={`${id}-tenant`}>Tenant
            <select id={`${id}-tenant`} className={selectClass} value={tenantId} disabled={running} onChange={(event) => void chooseTenant(event.target.value)}>
              <option value="">Select a registered tenant</option>
              {tenants.map((tenant) => <option key={tenant.tenantId} value={tenant.tenantId}>{tenant.displayName} ({tenant.tenantId})</option>)}
            </select>
          </label>
          <label className="block text-sm" htmlFor={`${id}-environment`}>Environment
            <select id={`${id}-environment`} className={selectClass} value={environmentId} disabled={running || !inventory} onChange={(event) => void chooseEnvironment(event.target.value)}>
              <option value="">{loading === 'environments' ? 'Loading environments...' : 'Select an environment'}</option>
              {environments.map((environment) => (
                <option key={environment.environmentId} value={environment.environmentId} disabled={!environment.hasDataverse}>
                  {environment.displayName}{environment.hasDataverse ? '' : ' (no Dataverse organization)'}
                </option>
              ))}
            </select>
          </label>
        </div>
        {inventory && !inventory.complete && <p role="status" className="text-sm">Partial environment list: some environments may be missing.</p>}
        <div role="status" className="text-sm">{loading === 'solutions' ? 'Loading solutions...' : ''}</div>
        {failure && !running && (failure.state
          ? <AccessStateNotice state={failure.state} headingLevel={3} onRetry={() => (selected ? void run() : environmentId ? void chooseEnvironment(environmentId) : tenantId ? void chooseTenant(tenantId) : undefined)} />
          : <p role="alert" className="portal-standard-status portal-standard-status-danger"><ExclamationTriangleIcon aria-hidden="true" className="h-5 w-5 shrink-0" /><span>{failure.message}</span></p>)}
        {catalog && (
          <>
            {!catalog.complete && <p role="status" className="text-sm">Partial list: the solution list was cut short. Do not read it as the full inventory.</p>}
            {catalog.componentCounts === 'unavailable' && <p role="status" className="text-sm">Component counts could not be read for the list. They are shown in the report after analysis.</p>}
            <DataTable<CatalogSolution>
              caption={`Solutions in the selected environment, checked ${new Date(catalog.checkedAt).toLocaleString('en-US')}`}
              columns={columns}
              rows={catalog.solutions}
              getRowKey={(solution) => solution.solutionId}
              defaultSort={{ key: 'displayName', direction: 'asc' }}
              search={{
                label: 'Search solutions by name, unique name, publisher or version',
                searchValue: (solution) => `${solution.displayName} ${solution.uniqueName} ${solution.publisher ?? ''} ${solution.version}`,
              }}
              emptyMessage="This environment returned no solutions."
            />
          </>
        )}
      </section>

      <section className="portal-card space-y-4 p-4 sm:p-5" aria-label="Run the analysis">
        <h2 className="text-lg font-semibold">2. Analyze</h2>
        {selected ? (
          <p className="text-sm [overflow-wrap:anywhere]">
            Selected: <strong>{selected.displayName}</strong> ({selected.uniqueName}), version {selected.version || 'not available'}, {selected.managed ? 'managed' : 'unmanaged'}.
          </p>
        ) : <p className="portal-standard-muted text-sm">Select a solution above to enable the analysis.</p>}
        <label className="flex items-start gap-2 text-sm">
          <input type="checkbox" checked={includePackage && !(selected?.managed ?? false)} disabled={running || !selected || selected.managed} onChange={(event) => setIncludePackage(event.target.checked)} />
          <span>
            Also analyze the solution package (formulas, flows, themes, hard-coded values). This asks Dataverse to export the unmanaged solution (ExportSolution, read-only) and downloads it to this server for the request only.
            {selected?.managed ? ' Installed managed solutions cannot be exported, so only Dataverse metadata is analyzed.' : ''}
          </span>
        </label>
        <div className="flex flex-wrap items-center gap-3">
          <button type="button" className="portal-btn portal-btn-primary" onClick={() => void run()} disabled={!selected || running}>
            {running ? <ArrowPathIcon aria-hidden="true" className="h-4 w-4 animate-spin motion-reduce:animate-none" /> : <DocumentMagnifyingGlassIcon aria-hidden="true" className="h-4 w-4" />}
            {running ? 'Analyzing...' : 'Analyze solution'}
          </button>
          {running && <button type="button" className="portal-btn portal-btn-secondary" onClick={cancel}><XMarkIcon aria-hidden="true" className="h-4 w-4" />Cancel</button>}
        </div>
        <p className="portal-standard-muted text-xs">One analysis runs at a time. A run cannot resume after a refresh because no solution content is stored; run it again.</p>
        <div role="status" aria-live="polite" className="space-y-2 text-sm">
          {running && <p>Working for {elapsed} second(s). The export can take a few minutes for a large solution.</p>}
          {notice && <p>{notice}</p>}
          {stages.length > 0 && (
            <ol className="list-decimal space-y-1 pl-6" aria-label="Analysis progress">
              {stages.map((entry, index) => (
                <li key={`${entry.stage}-${index}`} aria-current={running && index === stages.length - 1 ? 'step' : undefined}>
                  <strong>{STAGE_LABELS[entry.stage] ?? entry.stage}:</strong> {entry.detail}
                </li>
              ))}
            </ol>
          )}
        </div>
      </section>

      {result && <SolutionAnalysisReport result={result} headingLevel={2} environmentLabel={environmentLabel} />}
    </div>
  )
}
