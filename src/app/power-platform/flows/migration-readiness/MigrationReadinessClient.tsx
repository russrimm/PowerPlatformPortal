'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ArrowsRightLeftIcon, InformationCircleIcon } from '@heroicons/react/24/outline'
import PageHeader from '@/app/components/PageHeader'
import EmptyState from '@/app/components/ui/EmptyState'
import { AccessStateNotice } from '@/components/ui/access-state'
import type { AccessState } from '@/lib/accessState'
import { failureFromCaught, throwPanelFailure } from '@/lib/panelFailure'
import { TENANT_SWITCH_STARTED } from '@/lib/tenant-switch'
import {
  isDefaultEnvironmentId,
  READINESS_STATUS_LABEL,
  type FlowMigrationReadinessResponse,
} from '@/lib/power-platform/flow-migration-readiness'
import { EnvironmentListResponseSchema, type EnvironmentSummary } from '@/lib/power-platform/readiness/contracts'
import { Callout, Pending, SeverityIcon, SeveritySummary } from '../../readiness/components/Severity'
import FlowReadinessTable from './FlowReadinessTable'
import { STATUS_SEVERITY } from './helpers'

const DOCS_URL = 'https://github.com/russrimm/PowerPlatformPortal/blob/main/docs/REFERENCE.md#flow-migration-readiness'
const SUBJECT = 'flow migration readiness'

/** A failed read: shown as the shared access state when it is an access problem, otherwise as one sentence. */
interface LoadError {
  message: string
  access: AccessState | null
}

interface LoadResult<T> {
  key: string
  data: T | null
  error: LoadError | null
  /** ISO time the last good data was read. */
  readAt: string | null
}

async function loadJson<T>(url: string, subject: string, signal: AbortSignal): Promise<T> {
  const response = await fetch(url, { signal, cache: 'no-store' })
  if (!response.ok) await throwPanelFailure(response, subject)
  return (await response.json()) as T
}

function describeLoadError(error: unknown, subject: string): LoadError {
  const failure = failureFromCaught(error, `Unable to load ${subject}.`)
  return { message: failure.message, access: failure.access }
}

/** One failure, never an empty table: the shared access state, or a sentence with a retry. */
function LoadErrorNotice({
  error, onRetry, retrying = false, staleSince,
}: { error: LoadError; onRetry: () => void; retrying?: boolean; staleSince?: string | null }) {
  if (error.access) return <AccessStateNotice state={error.access} onRetry={onRetry} />
  return (
    <div role="alert" className="portal-severity-surface portal-severity-critical min-w-0 space-y-2 p-3 text-sm">
      <p className="font-bold wrap-anywhere">{error.message}</p>
      {staleSince !== undefined && (
        <p>
          {staleSince
            ? `The data below is from ${new Date(staleSince).toLocaleString('en-US')} and may be out of date.`
            : 'The data below is from an earlier load and may be out of date.'}
        </p>
      )}
      <button type="button" className="portal-btn portal-btn-secondary portal-btn-sm" onClick={onRetry} disabled={retrying}>
        {retrying ? 'Retrying…' : 'Try again'}
      </button>
    </div>
  )
}

function optionLabel(environment: EnvironmentSummary, all: readonly EnvironmentSummary[]): string {
  const duplicate = all.some(
    (other) => other.id !== environment.id && other.displayName.toLowerCase() === environment.displayName.toLowerCase()
  )
  const parts = [environment.displayName]
  if (isDefaultEnvironmentId(environment.id)) parts.push('(Default)')
  if (duplicate) parts.push(`(${environment.id.slice(-8)})`)
  if (!environment.instanceUrl) parts.push('(no Dataverse)')
  return parts.join(' ')
}

function replaceUrlParams(source: string, target: string) {
  const url = new URL(window.location.href)
  for (const [name, value] of [['sourceEnvironmentId', source], ['targetEnvironmentId', target]] as const) {
    if (value) url.searchParams.set(name, value)
    else url.searchParams.delete(name)
  }
  window.history.replaceState(null, '', `${url.pathname}${url.search}`)
}

export default function MigrationReadinessClient({
  requestedTenantId,
  initialSourceId = '',
  initialTargetId = '',
}: {
  requestedTenantId?: string
  initialSourceId?: string
  initialTargetId?: string
}) {
  const [sourceId, setSourceId] = useState(initialSourceId)
  const [targetId, setTargetId] = useState(initialTargetId)
  const [switching, setSwitching] = useState(false)
  const [envReload, setEnvReload] = useState(0)
  const [reload, setReload] = useState(0)
  const [envResult, setEnvResult] = useState<LoadResult<{ tenantId: string; environments: EnvironmentSummary[]; complete: boolean }> | null>(null)
  const [result, setResult] = useState<LoadResult<FlowMigrationReadinessResponse> | null>(null)
  const [refreshing, setRefreshing] = useState(false)
  const forceRefresh = useRef(false)
  const controllers = useRef(new Set<AbortController>())

  useEffect(() => {
    const active = controllers.current
    const onSwitch = () => {
      setSwitching(true)
      for (const controller of active) controller.abort()
      setResult(null)
      setEnvResult(null)
    }
    window.addEventListener(TENANT_SWITCH_STARTED, onSwitch)
    return () => {
      window.removeEventListener(TENANT_SWITCH_STARTED, onSwitch)
      for (const controller of active) controller.abort()
    }
  }, [])

  // Environments
  const envKey = `${requestedTenantId ?? ''}|${envReload}`
  useEffect(() => {
    if (switching) return
    const controller = new AbortController()
    controllers.current.add(controller)
    const params = new URLSearchParams()
    if (requestedTenantId) params.set('tenant', requestedTenantId)
    loadJson<unknown>(`/api/power-platform/readiness/environments?${params}`, 'the environment list', controller.signal)
      .then((body) => {
        if (controller.signal.aborted) return
        const parsed = EnvironmentListResponseSchema.safeParse(body)
        if (!parsed.success) {
          setEnvResult({ key: envKey, data: null, error: { message: 'The environment list was not in the expected format. Try again.', access: null }, readAt: null })
          return
        }
        setEnvResult({ key: envKey, data: parsed.data, error: null, readAt: new Date().toISOString() })
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) return
        setEnvResult({ key: envKey, data: null, error: describeLoadError(error, 'the environment list'), readAt: null })
      })
      .finally(() => controllers.current.delete(controller))
    return () => controller.abort()
  }, [envKey, requestedTenantId, switching])

  const envs = envResult?.key === envKey ? envResult : null
  const environments = useMemo(() => envs?.data?.environments ?? [], [envs])
  const tenantPrefix = (envs?.data?.tenantId ?? requestedTenantId ?? '').slice(0, 8)

  // The source defaults to the tenant's Default environment until the user chooses another.
  const defaultSourceId = environments.find((environment) => isDefaultEnvironmentId(environment.id))?.id ?? ''
  const effectiveSourceId = sourceId || defaultSourceId

  const source = environments.find((environment) => environment.id.toLowerCase() === effectiveSourceId.toLowerCase()) ?? null
  const target = environments.find((environment) => environment.id.toLowerCase() === targetId.toLowerCase()) ?? null
  const sameEnvironment = !!source && !!target && source.id.toLowerCase() === target.id.toLowerCase()
  const canQuery = !!source && !!target && !sameEnvironment && !switching

  // Readiness. Results are bound to the exact tenant, source, and target that produced them.
  const sourceKey = source?.id ?? null
  const targetKey = target?.id ?? null
  const pairKey = canQuery ? `${requestedTenantId ?? ''}|${sourceKey}|${targetKey}` : null
  useEffect(() => {
    if (!pairKey || !sourceKey || !targetKey) return
    const controller = new AbortController()
    controllers.current.add(controller)
    const refresh = forceRefresh.current
    forceRefresh.current = false
    const params = new URLSearchParams({ sourceEnvironmentId: sourceKey, targetEnvironmentId: targetKey })
    if (requestedTenantId) params.set('tenant', requestedTenantId)
    if (refresh) params.set('refresh', 'true')
    loadJson<FlowMigrationReadinessResponse>(`/api/power-platform/flows/migration-readiness?${params}`, SUBJECT, controller.signal)
      .then((data) => {
        if (controller.signal.aborted) return
        if (!data || !Array.isArray(data.flows) || !data.summary) {
          throw new Error('The readiness response was not in the expected format. Try again.')
        }
        setResult({ key: pairKey, data, error: null, readAt: data.capturedAt })
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) return
        setResult((previous) => {
          const keep = refresh && previous?.key === pairKey ? previous : null
          return {
            key: pairKey,
            // A failed refresh keeps the last good data for the same pair, labeled stale.
            data: keep?.data ?? null,
            error: describeLoadError(error, SUBJECT),
            readAt: keep?.readAt ?? null,
          }
        })
      })
      .finally(() => {
        controllers.current.delete(controller)
        if (!controller.signal.aborted) setRefreshing(false)
      })
    return () => controller.abort()
  }, [pairKey, sourceKey, targetKey, requestedTenantId, reload])

  const current = pairKey !== null && result?.key === pairKey ? result : null
  const loading = canQuery && !current

  const refresh = useCallback(() => {
    forceRefresh.current = true
    setRefreshing(true)
    setReload((value) => value + 1)
  }, [])

  function select(field: 'source' | 'target', value: string) {
    const nextSource = field === 'source' ? value : effectiveSourceId
    const nextTarget = field === 'target' ? value : targetId
    // A different pair must never display the previous pair's flows.
    setResult(null)
    setRefreshing(false)
    setSourceId(nextSource)
    setTargetId(nextTarget)
    replaceUrlParams(nextSource, nextTarget)
  }

  const data = current?.data ?? null
  const scope = (
    <span>
      {tenantPrefix ? `Tenant ${tenantPrefix}` : 'Tenant not yet resolved'}
      {source && target ? ` · ${source.displayName} → ${target.displayName}` : ''}
    </span>
  )

  const summaryItems = data
    ? ([
        ['blocked', data.summary.blocked],
        ['unknown', data.summary.unknown],
        ['ready-with-manual-steps', data.summary.readyWithManualSteps],
        ['ready', data.summary.ready],
        ['out-of-scope', data.summary.outOfScope],
      ] as const).map(([status, count]) => ({ severity: STATUS_SEVERITY[status], label: READINESS_STATUS_LABEL[status], count }))
    : []

  return (
    <div className="portal-surface flex h-full min-h-0 w-full flex-col">
      <div className="container mx-auto flex-shrink-0 px-4 pt-6">
        <PageHeader
          icon={<ArrowsRightLeftIcon />}
          accent="teal"
          eyebrow="Power Platform"
          title="Flow migration readiness"
          description="Check which cloud flows could move from one environment to another, and what would still need a person. This page only reads; it changes nothing."
          scope={scope}
          updatedAt={current?.readAt ?? null}
          stale={!!current?.error && !!data}
          onRefresh={canQuery ? refresh : undefined}
          refreshing={refreshing}
        />
      </div>

      <div className="container mx-auto min-h-0 flex-1 space-y-4 overflow-y-auto px-4 pb-8">
        <div className="portal-card flex min-w-0 items-start gap-3 rounded-lg p-4 text-sm" role="note" aria-label="About this page">
          <InformationCircleIcon className="mt-0.5 h-5 w-5 shrink-0" aria-hidden="true" />
          <div className="min-w-0 space-y-1">
            <p className="wrap-anywhere">
              This is a read-only preflight. Nothing is created, moved, exported, or imported. Connections never move with a flow, so most flows will still need a person in the target environment.
            </p>
            <p className="wrap-anywhere">
              Moving a flow that is not in a solution into one is one-way for the source flow: it cannot be reverted. This page never does it.{' '}
              <a href={DOCS_URL} target="_blank" rel="noopener noreferrer" className="underline">
                What is checked and what is not
                <span className="sr-only"> (opens in a new tab)</span>
              </a>
            </p>
          </div>
        </div>

        {switching && <Pending>Switching tenant. Reload this page to continue.</Pending>}

        {!switching && !envs && <Pending>Loading environments…</Pending>}
        {envs?.error && (
          <LoadErrorNotice error={envs.error} onRetry={() => { setEnvResult(null); setEnvReload((value) => value + 1) }} />
        )}

        {envs?.data && (
          <section aria-labelledby="fmr-scope-heading" className="portal-card rounded-lg p-4">
            <h2 id="fmr-scope-heading" className="mb-3 text-base font-semibold">Choose environments</h2>
            <div className="grid grid-cols-[repeat(auto-fit,minmax(min(16rem,100%),1fr))] gap-4">
              <div className="flex min-w-0 flex-col gap-1">
                <label htmlFor="fmr-source" className="text-sm font-medium">Source environment</label>
                <select
                  id="fmr-source"
                  className="portal-input min-h-10 w-full"
                  value={source?.id ?? ''}
                  onChange={(event) => select('source', event.target.value)}
                >
                  <option value="" disabled>Select a source</option>
                  {environments.map((environment) => (
                    <option key={environment.id} value={environment.id} disabled={environment.id.toLowerCase() === targetId.toLowerCase()}>
                      {optionLabel(environment, environments)}
                    </option>
                  ))}
                </select>
              </div>
              <div className="flex min-w-0 flex-col gap-1">
                <label htmlFor="fmr-target" className="text-sm font-medium">Target environment</label>
                <select
                  id="fmr-target"
                  className="portal-input min-h-10 w-full"
                  value={target?.id ?? ''}
                  onChange={(event) => select('target', event.target.value)}
                >
                  <option value="" disabled>Select a target</option>
                  {environments.map((environment) => (
                    <option key={environment.id} value={environment.id} disabled={environment.id.toLowerCase() === effectiveSourceId.toLowerCase()}>
                      {optionLabel(environment, environments)}
                    </option>
                  ))}
                </select>
              </div>
            </div>
            {!envs.data.complete && (
              <p role="status" className="mt-3 text-sm">
                Only part of the environment list was read, so some environments may be missing from these lists.
              </p>
            )}
            {source && !source.instanceUrl && (
              <p className="mt-3 text-sm">The source environment has no Dataverse database. Flows outside a solution cannot be moved from it.</p>
            )}
            {target && !target.instanceUrl && (
              <p className="mt-3 text-sm">The target environment has no Dataverse database. A solution cannot be imported there.</p>
            )}
          </section>
        )}

        {envs?.data && environments.length < 2 && (
          <EmptyState
            headingLevel={2}
            title="No target environment available"
            description="Migration needs two environments. This tenant shows fewer than two to you."
          />
        )}

        {envs?.data && environments.length >= 2 && !canQuery && !switching && (
          <EmptyState
            headingLevel={2}
            title={!source ? 'Choose a source environment' : 'Choose a target environment'}
            description="Pick a source and a different target environment to see which flows are ready to move."
          />
        )}

        {loading && <Pending>Reading flows and data policies. This can take a minute in large environments.</Pending>}

        {current?.error && (
          <LoadErrorNotice
            error={current.error}
            onRetry={refresh}
            retrying={refreshing}
            staleSince={data ? current.readAt : undefined}
          />
        )}

        {data && (
          <>
            {data.warnings.length > 0 && (
              <div role="status" className="portal-severity-surface portal-severity-warning flex min-w-0 items-start gap-3 p-3 text-sm">
                <span className="mt-0.5"><SeverityIcon severity="warning" /></span>
                <div className="min-w-0">
                  <p className="font-bold">Partial results.</p>
                  <ul className="mt-1 list-disc space-y-1 pl-5">
                    {data.warnings.map((warning) => (
                      <li key={warning} className="wrap-anywhere">{warning}</li>
                    ))}
                  </ul>
                  <p className="mt-1">Counts and exports describe only what could be read.</p>
                </div>
              </div>
            )}
            {data.dlp.state === 'unavailable' && (
              <Callout severity="unknown" role="status" prefix="Data policy verdicts unavailable.">
                Flows that use connectors show an Unknown target data policy verdict.
              </Callout>
            )}

            <section aria-labelledby="fmr-summary-heading" className="space-y-3">
              <h2 id="fmr-summary-heading" className="text-base font-semibold">
                {data.summary.total === 0
                  ? `No cloud flows in ${data.source.displayName}`
                  : `${data.summary.total} cloud ${data.summary.total === 1 ? 'flow' : 'flows'} in ${data.source.displayName}`}
              </h2>
              <SeveritySummary label="Flows by readiness" items={summaryItems} />
              <p className="text-sm text-[color:var(--portal-standard-muted)]">
                Only tenant-level data policies and advanced connector policies are evaluated for the target. Flow definitions are not readable with admin access, so endpoint rules and child flow actions cannot be checked.
              </p>
            </section>

            <FlowReadinessTable
              flows={data.flows}
              scopeKey={`${data.source.id}|${data.target.id}`}
              sourceName={data.source.displayName}
              listComplete={data.listComplete}
              shownCount={data.flows.length}
            />
          </>
        )}
      </div>
    </div>
  )
}
