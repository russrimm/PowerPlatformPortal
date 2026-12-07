'use client'

import { useEffect, useState } from 'react'
import { formatAbsoluteDateTime } from '@/lib/time'
import { AccessStateNotice } from '@/components/ui/access-state'
import type { AccessState } from '@/lib/accessState'
import { failureFromCaught, throwPanelFailure } from '@/lib/panelFailure'
import { DataTable, type DataTableColumn } from '@/components/ui/data-table'
import {
  RELATIONSHIP_PREVIEW_NOTICE,
  relationshipFiltersSchema,
  type InventoryRelationship,
  type InventoryRelationshipReport,
  type RelationshipFilters,
} from '@/lib/power-platform/inventoryRelationships'

const PAGE_SIZE = 25

function ResourceLabel({ name, id }: { name: string | null; id: string | null }) {
  return (
    <div className="min-w-0 space-y-1">
      <div className="font-semibold break-words">{name || 'Name not reported'}</div>
      {id && <div className="break-all font-mono text-xs">{id}</div>}
    </div>
  )
}

function buildRelationshipColumns(partial: boolean): DataTableColumn<InventoryRelationship>[] {
  return [
    {
      key: 'asset',
      header: 'Asset',
      rowHeader: true,
      className: 'align-top min-w-48 max-w-sm text-left font-normal',
      cell: asset => (
        <>
          <ResourceLabel name={asset.assetName} id={asset.assetId} />
          <p className="mt-2 break-all text-xs font-normal">{asset.assetType}</p>
          <details className="mt-2 font-normal">
            <summary className="cursor-pointer">Resource ID</summary>
            <p className="mt-1 break-all text-xs">{asset.assetArmId}</p>
          </details>
        </>
      ),
    },
    {
      key: 'environment',
      header: 'Environment',
      className: 'align-top min-w-48 max-w-sm',
      cell: asset => asset.environmentId ? (
        <>
          <ResourceLabel name={asset.environmentName} id={asset.environmentId} />
          {!asset.environmentResolved && <p className="mt-2">Environment record not returned</p>}
          {asset.environmentResolved && (
            <p className="mt-2 text-xs">
              {asset.environmentType || 'Type not reported'};{' '}
              {asset.environmentIsManaged === null ? 'managed state not reported' : asset.environmentIsManaged ? 'managed' : 'not managed'}
            </p>
          )}
        </>
      ) : 'Environment ID not reported',
    },
    {
      key: 'environmentGroup',
      header: 'Environment group',
      className: 'align-top min-w-48 max-w-sm',
      cell: asset => asset.environmentGroupId ? (
        <>
          <ResourceLabel name={asset.environmentGroupName} id={asset.environmentGroupId} />
          {!asset.groupResolved && <p className="mt-2">Group record not returned</p>}
        </>
      ) : asset.environmentResolved ? 'No group assignment reported' : 'Group relationship unresolved',
    },
    {
      key: 'rules',
      header: 'Group rules',
      className: 'align-top min-w-64 max-w-xl',
      cell: asset => (
        <>
          {asset.rules.length > 0 ? (
            <details>
              <summary className="cursor-pointer font-semibold">
                {asset.rules.length} returned {asset.rules.length === 1 ? 'rule' : 'rules'} for {asset.assetName || asset.assetId}
              </summary>
              <ul className="mt-3 space-y-3">
                {asset.rules.map(rule => (
                  <li key={rule.id} className="portal-card rounded-lg border p-3">
                    <p className="break-all font-semibold">{rule.name}</p>
                    <p className="mt-1 text-sm">{rule.enabled === null ? 'Enabled state not reported' : rule.enabled ? 'Enabled' : 'Disabled'}</p>
                    <dl className="mt-2 space-y-2 text-xs">
                      <div><dt className="font-semibold">Rule set version</dt><dd className="break-all">{rule.ruleSetVersion ?? 'Not reported'}</dd></div>
                      <div><dt className="font-semibold">Policy ID</dt><dd className="break-all">{rule.policyId ?? 'Not reported'}</dd></div>
                      <div><dt className="font-semibold">Last modified</dt><dd className="break-all">{rule.lastModified ?? 'Not reported'}</dd></div>
                      <div><dt className="font-semibold">Cluster category</dt><dd className="break-all">{rule.clusterCategory ?? 'Not reported'}</dd></div>
                      <div><dt className="font-semibold">Rule resource ID</dt><dd className="break-all">{rule.id}</dd></div>
                    </dl>
                    <p className="mt-3 text-xs font-semibold">Configuration</p>
                    <pre className="mt-1 whitespace-pre-wrap break-all text-xs">
                      {rule.configuration === undefined || rule.configuration === null
                        ? 'Not reported' : JSON.stringify(rule.configuration, null, 2)}
                    </pre>
                  </li>
                ))}
              </ul>
            </details>
          ) : (
            <p>{asset.environmentGroupId ? 'No matching rules returned; availability is unknown' : 'Rules cannot be related without a group ID'}</p>
          )}
          {partial && <p className="mt-2 text-xs">Partial inventory: additional relationships or rules may be missing.</p>}
        </>
      ),
    },
  ]
}

export default function InventoryRelationshipsReport({
  requestedTenantId,
  initialScenario = 'all',
}: {
  requestedTenantId?: string
  initialScenario?: RelationshipFilters['scenario']
}) {
  const [filters, setFilters] = useState<RelationshipFilters>(() => relationshipFiltersSchema.parse({ scenario: initialScenario }))
  const [submitted, setSubmitted] = useState(filters)
  const [report, setReport] = useState<InventoryRelationshipReport | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [access, setAccess] = useState<AccessState | null>(null)
  const [loading, setLoading] = useState(true)
  const [page, setPage] = useState(0)

  useEffect(() => {
    const controller = new AbortController()
    const timeout = window.setTimeout(() => controller.abort(), 120_000)
    let active = true
    setLoading(true)
    setReport(null)
    setError(null)
    setAccess(null)
    setPage(0)
    void (async () => {
      await Promise.resolve()
      if (!active) return
      try {
        const params = new URLSearchParams(submitted)
        if (requestedTenantId) params.set('tenant', requestedTenantId)
        const response = await fetch(`/api/power-platform/inventory-reports/environment-group-relationships?${params}`, {
          signal: controller.signal, cache: 'no-store',
        })
        if (!response.ok) await throwPanelFailure(response, 'inventory relationships')
        const payload: InventoryRelationshipReport = await response.json()
        if (requestedTenantId && payload.tenantId.toLowerCase() !== requestedTenantId.toLowerCase()) {
          throw new Error('The report tenant changed. Refresh before continuing.')
        }
        if (active) setReport(payload)
      } catch (failure) {
        if (active) {
          const shown = failureFromCaught(failure, 'Unable to load inventory relationships.')
          setError(controller.signal.aborted
            ? 'The report timed out. Narrow the asset filter and try again.'
            : shown.access ? null : shown.message)
          setAccess(controller.signal.aborted ? null : shown.access)
        }
      } finally {
        window.clearTimeout(timeout)
        if (active) setLoading(false)
      }
    })()
    return () => {
      active = false
      window.clearTimeout(timeout)
      controller.abort()
    }
  }, [submitted, requestedTenantId])

  const dirty = JSON.stringify(filters) !== JSON.stringify(submitted)
  const rows = report?.data.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE) ?? []

  return (
    <section aria-label="Environment group relationships" className="min-w-0 space-y-4">
      <div className="portal-strip rounded-xl border p-4 text-sm">
        <p className="font-semibold">Asset → Environment → Environment group → Rules</p>
        <p className="mt-2">{RELATIONSHIP_PREVIEW_NOTICE}</p>
        <p className="mt-2">Matches use tenant and resource identifiers, never display names. All creators are included; creator IDs are not treated as an audit classification.</p>
      </div>
      <form
        className="portal-card grid gap-4 rounded-xl border p-4 sm:grid-cols-2"
        onSubmit={event => {
          event.preventDefault()
          setSubmitted({ ...filters })
        }}
      >
        <label className="min-w-0 text-sm font-semibold">
          Exact asset ID, resource ID, or display name
          <input className="portal-input mt-2 w-full" maxLength={512} value={filters.asset} disabled={loading}
            onChange={event => setFilters({ ...filters, asset: event.target.value })} />
        </label>
        <label className="min-w-0 text-sm font-semibold">
          Asset category
          <select className="portal-input mt-2 w-full" value={filters.category} disabled={loading || filters.scenario !== 'all'}
            onChange={event => setFilters({ ...filters, category: relationshipFiltersSchema.shape.category.parse(event.target.value) })}>
            {['All', 'Apps', 'Flows', 'Agents', 'Environments'].map(value => <option key={value}>{value}</option>)}
          </select>
        </label>
        <label className="min-w-0 text-sm font-semibold">
          Rule scenario
          <select className="portal-input mt-2 w-full" value={filters.scenario} disabled={loading}
            onChange={event => setFilters({ ...filters, scenario: relationshipFiltersSchema.shape.scenario.parse(event.target.value) })}>
            <option value="all">All relationships</option>
            <option value="direct-line">Agents: Direct Line publishing allowed</option>
            <option value="owner-connections">Flows: owner-owned connections required</option>
          </select>
        </label>
        <div className="flex flex-wrap items-end gap-4">
          <label className="inline-flex items-center gap-2 text-sm">
            <input type="checkbox" checked={filters.includeDisabled === 'true'} disabled={loading}
              onChange={event => setFilters({ ...filters, includeDisabled: event.target.checked ? 'true' : 'false' })} />
            Include disabled and unknown-state rules
          </label>
          <button type="submit" disabled={loading} className="portal-btn portal-btn-primary">
            {loading ? 'Loading relationships...' : dirty || !report ? 'Run report' : 'Refresh'}
          </button>
        </div>
        {filters.scenario !== 'all' && <p className="text-sm sm:col-span-2">The scenario selects its asset category and returns only matching enabled rules. Use All relationships to inspect other rules for an asset.</p>}
        {dirty && report && <p className="text-sm sm:col-span-2">Filters changed. Run the report to apply them; results below use the previous filters.</p>}
      </form>
      {loading && <p role="status">Loading inventory relationships...</p>}
      {access && <AccessStateNotice state={access} headingLevel={3} onRetry={() => setSubmitted({ ...submitted })} />}
      {error && <p role="alert" className="portal-strip rounded-xl border p-4">{error}</p>}
      {report && (
        <>
          <div className="text-sm">
            <p className="break-all">Tenant: {report.tenantId}</p>
            <p>Retrieved: {formatAbsoluteDateTime(report.retrievedAt)}. This is retrieval time, not the inventory update time.</p>
            <p role="status">{report.data.length} returned {report.data.length === 1 ? 'asset' : 'assets'}{report.resultTruncated ? ' (partial inventory)' : ''}</p>
          </div>
          {report.resultTruncated && (
            <p role="status" className="portal-strip rounded-xl border p-4 text-sm">
              Partial results: the inventory continuation limit was reached or the provider reported truncation.
              Counts and rule lists may be incomplete. Narrow the asset filter; missing matches are not proof of absence.
            </p>
          )}
          {report.data.length === 0 ? (
            <p className="portal-card rounded-xl border p-4">
              No matching assets returned in this inventory snapshot.
              {submitted.scenario !== 'all' && ' The selected rule scenario requires available enabled rule metadata; private-preview availability may explain an empty result.'}
            </p>
          ) : (
            <>
              <DataTable
                caption="Asset, environment, environment group, and rule relationships"
                columns={buildRelationshipColumns(report.resultTruncated)}
                rows={rows}
                getRowKey={asset => JSON.stringify([asset.tenantId, asset.assetArmId])}
                scrollRegion={{ label: 'Relationship results', maxHeight: 'none' }}
              />
              <div className="flex flex-wrap items-center justify-between gap-3">
                <p className="text-sm">Assets {page * PAGE_SIZE + 1}-{Math.min((page + 1) * PAGE_SIZE, report.data.length)} of {report.data.length} returned</p>
                <div className="flex gap-2">
                  <button type="button" className="portal-btn portal-btn-secondary" disabled={page === 0} onClick={() => setPage(page - 1)}>Previous assets</button>
                  <button type="button" className="portal-btn portal-btn-secondary" disabled={(page + 1) * PAGE_SIZE >= report.data.length} onClick={() => setPage(page + 1)}>Next assets</button>
                </div>
              </div>
            </>
          )}
        </>
      )}
    </section>
  )
}
