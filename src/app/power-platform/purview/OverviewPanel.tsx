'use client'

import { useMemo } from 'react'

import { DataTable, type DataTableColumn } from '@/components/ui/data-table'
import { SECTIONS, TABS, type SectionDefinition } from '@/lib/power-platform/purview/registry'
import type { AccountsPayload, PurviewAccountRef, PurviewSectionId, PurviewTabId } from '@/lib/power-platform/purview/types'

import { MaturityBadge, StatusBadge, Tag, dash, statusMeta, type DisplayStatus } from './format'
import { IDLE_SECTION, type SectionState } from './SectionTable'

interface OverviewRow {
  def: SectionDefinition
  state: SectionState
  status: DisplayStatus
  items: number | null
}

interface Props {
  sections: Partial<Record<PurviewSectionId, SectionState>>
  accounts: AccountsPayload | null
  selectedAccount: string
  onOpenTab: (tab: PurviewTabId) => void
}

const TAB_LABEL = new Map(TABS.map((tab) => [tab.id, tab.label]))

function overviewStatus(state: SectionState): DisplayStatus {
  if (state.loading && !state.payload) return 'loading'
  return state.payload?.status ?? 'unavailable'
}

function ItemCount({ row }: { row: OverviewRow }) {
  if (row.items === null) return <>{dash}</>
  return <>{row.items.toLocaleString('en-US')}{row.state.payload?.truncated ? '+' : ''}</>
}

/** Every Purview API surface in one table: what it returned for you and the role it needs. */
export default function OverviewPanel({ sections, accounts, selectedAccount, onOpenTab }: Props) {
  const rows = useMemo<OverviewRow[]>(
    () => SECTIONS.map((def) => {
      const state = sections[def.id] ?? IDLE_SECTION
      return { def, state, status: overviewStatus(state), items: state.payload && state.payload.status !== 'unavailable' ? state.payload.rows.length : null }
    }),
    [sections],
  )

  const counts = useMemo(() => {
    const tally = new Map<DisplayStatus, number>()
    for (const row of rows) tally.set(row.status, (tally.get(row.status) ?? 0) + 1)
    return tally
  }, [rows])

  const columns = useMemo<DataTableColumn<OverviewRow>[]>(() => [
    {
      key: 'section', header: 'Section', rowHeader: true, sortable: true, sortValue: (row) => row.def.title, exportValue: (row) => row.def.title,
      className: 'max-w-[260px]',
      cell: (row) => (
        <>
          <button
            type="button"
            onClick={() => onOpenTab(row.def.tab)}
            aria-label={`Open ${row.def.title} in ${TAB_LABEL.get(row.def.tab)}`}
            className="max-w-full rounded text-left font-medium text-(--portal-standard-info-text) underline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2"
          >
            {row.def.title}
          </button>
          <span className="block text-xs text-(--portal-standard-muted)">{TAB_LABEL.get(row.def.tab)}</span>
        </>
      ),
    },
    {
      key: 'status', header: 'Status', sortable: true, sortValue: (row) => statusMeta(row.status).rank,
      exportValue: (row) => statusMeta(row.status).label, className: 'max-w-[320px]',
      cell: (row) => (
        <>
          <StatusBadge status={row.status} />
          {row.state.payload?.note && row.status !== 'available' && row.status !== 'empty' && (
            <span className="mt-1 block text-xs text-(--portal-standard-muted) [overflow-wrap:anywhere]">{row.state.payload.note}</span>
          )}
        </>
      ),
    },
    { key: 'items', header: 'Items', numeric: true, sortable: true, sortValue: (row) => row.items ?? -1, exportValue: (row) => row.items ?? '', cell: (row) => <ItemCount row={row} /> },
    { key: 'surface', header: 'API surface', sortable: true, sortValue: (row) => row.def.surface, exportValue: (row) => row.def.surface, cell: (row) => row.def.surface },
    { key: 'version', header: 'API version', sortable: true, sortValue: (row) => row.def.apiVersion, exportValue: (row) => row.def.apiVersion, className: 'whitespace-nowrap text-xs', cell: (row) => row.def.apiVersion },
    { key: 'maturity', header: 'Maturity', sortable: true, sortValue: (row) => row.def.maturity, exportValue: (row) => (row.def.maturity === 'ga' ? 'GA' : 'Preview'), cell: (row) => <MaturityBadge maturity={row.def.maturity} /> },
    {
      key: 'scope', header: 'Endpoint', sortable: true, sortValue: (row) => row.def.scope,
      exportValue: (row) => (row.def.scope === 'tenant' ? 'Tenant endpoint' : 'Selected account'),
      cell: (row) => <Tag>{row.def.scope === 'tenant' ? 'Tenant endpoint' : 'Selected account'}</Tag>,
    },
    { key: 'role', header: 'Purview role needed', sortable: true, sortValue: (row) => row.def.role, exportValue: (row) => row.def.role, className: 'max-w-[320px] text-xs', cell: (row) => row.def.role },
  ], [onOpenTab])

  const accountColumns = useMemo<DataTableColumn<PurviewAccountRef>[]>(() => [
    { key: 'name', header: 'Account', rowHeader: true, sortable: true, sortValue: (row) => row.name, exportValue: (row) => row.name, cell: (row) => (
      <>
        {row.name}
        {row.key === selectedAccount && <span className="ml-1.5"><Tag>Selected</Tag></span>}
      </>
    ) },
    { key: 'source', header: 'Found through', sortable: true, sortValue: (row) => row.source, exportValue: (row) => row.source,
      cell: (row) => (row.source === 'tenant' ? 'Tenant endpoint' : row.source === 'manual' ? 'Entered by you' : 'Azure Resource Graph') },
    { key: 'location', header: 'Region', sortable: true, sortValue: (row) => row.location ?? '', exportValue: (row) => row.location ?? '', cell: (row) => row.location ?? dash },
    { key: 'sku', header: 'SKU', sortable: true, sortValue: (row) => row.sku ?? '', exportValue: (row) => row.sku ?? '', cell: (row) => row.sku ?? dash },
    { key: 'state', header: 'Provisioning', sortable: true, sortValue: (row) => row.provisioningState ?? '', exportValue: (row) => row.provisioningState ?? '', cell: (row) => row.provisioningState ?? dash },
    { key: 'network', header: 'Public network access', sortable: true, sortValue: (row) => row.publicNetworkAccess ?? '', exportValue: (row) => row.publicNetworkAccess ?? '', cell: (row) => row.publicNetworkAccess ?? dash },
    { key: 'pe', header: 'Private endpoints', numeric: true, sortable: true, sortValue: (row) => row.privateEndpoints ?? -1, exportValue: (row) => row.privateEndpoints ?? '', cell: (row) => row.privateEndpoints ?? dash },
  ], [selectedAccount])

  return (
    <div className="space-y-6">
      <ul className="flex flex-wrap gap-2" aria-label="Section status summary">
        {(['available', 'empty', 'no_access', 'not_provisioned', 'unavailable', 'loading'] as const).map((status) => {
          const total = counts.get(status) ?? 0
          if (!total) return null
          return (
            <li key={status} className="portal-card flex items-center gap-2 px-3 py-2">
              <StatusBadge status={status} />
              <span className="text-sm font-semibold text-(--portal-standard-text)">{total}</span>
            </li>
          )
        })}
      </ul>

      <DataTable
        caption="Microsoft Purview API surfaces"
        columns={columns}
        rows={rows}
        getRowKey={(row) => row.def.id}
        defaultSort={{ key: 'status', direction: 'asc' }}
        search={{ label: 'Search Purview sections', searchValue: (row) => `${row.def.title} ${row.def.surface} ${row.def.role}` }}
        exportFileName="purview-sections"
        emptyMessage="No sections."
      />

      <section aria-labelledby="purview-accounts" className="portal-card space-y-3 p-4">
        <div>
          <h2 id="purview-accounts" className="text-base font-semibold text-(--portal-standard-text)">Purview accounts</h2>
          <p className="mt-0.5 text-xs text-(--portal-standard-muted)">
            The tenant endpoint serves the tenant account and every Unified Catalog API. Classic accounts are listed from Azure with your own access (Microsoft.Purview/accounts, read-only).
          </p>
        </div>
        {accounts?.discovery && (
          <p role="status" className="text-xs text-(--portal-standard-muted)">
            {accounts.discovery.note}
            {accounts.discovery.truncated && ' More accounts exist than are listed.'}
          </p>
        )}
        <DataTable
          caption="Purview accounts"
          columns={accountColumns}
          rows={accounts?.accounts ?? []}
          getRowKey={(row) => row.key}
          loading={!accounts}
          exportFileName="purview-accounts"
          emptyMessage="No accounts."
        />
      </section>
    </div>
  )
}
