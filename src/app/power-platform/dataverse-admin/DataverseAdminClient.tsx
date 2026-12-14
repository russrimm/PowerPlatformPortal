'use client'

import { useCallback, useEffect, useMemo, useRef, useState, useTransition } from 'react'
import { useRouter } from 'next/navigation'
import {
  CircleStackIcon,
  ExclamationTriangleIcon,
  LinkIcon,
  RectangleStackIcon,
  ShieldCheckIcon,
  UserGroupIcon,
} from '@heroicons/react/24/outline'

import PageHeader from '@/app/components/PageHeader'
import { DataTable, type DataTableColumn } from '@/components/ui/data-table'
import type { PowerPlatformEnvironmentsFailure } from '@/lib/dal/power-platform-environments'
import { describeDataError } from '@/lib/dataStatus'
import {
  ENVIRONMENT_LOAD_FAILURE_MESSAGES,
  type DataverseEnvironmentOption as EnvironmentOption,
} from '@/lib/power-platform/dataverseEnvironmentOptions'

const REFRESH_URL = '/power-platform/dataverse-admin?refresh=true'

type SnapshotIssue = {
  severity: 'critical' | 'warning' | 'info'
  title: string
  detail: string
}

type SnapshotSample = Record<string, unknown>

type AdminSnapshot = {
  success: boolean
  partial?: boolean
  instanceUrl: string
  collectedAt: string
  errors?: Array<{ name: string; status: number; message?: string; hint?: string }>
  whoami?: Record<string, unknown> | null
  organization?: Record<string, unknown>
  summary: Record<string, number>
  issues: SnapshotIssue[]
  samples: {
    customTables: SnapshotSample[]
    solutions: SnapshotSample[]
    connectionReferences: SnapshotSample[]
    recentOperations: SnapshotSample[]
  }
}

const issueTone: Record<SnapshotIssue['severity'], string> = {
  critical: 'border-(--portal-standard-danger-text)/40 bg-(--portal-standard-danger-bg) text-(--portal-standard-danger-text)',
  warning: 'border-(--portal-standard-warning-text)/40 bg-(--portal-standard-warning-bg) text-(--portal-standard-warning-text)',
  info: 'border-(--portal-standard-info-text)/40 bg-(--portal-standard-info-bg) text-(--portal-standard-info-text)',
}

const formatValue = (value: unknown): string => {
  if (value === null || value === undefined || value === '') return '-'
  if (typeof value === 'boolean') return value ? 'Yes' : 'No'
  return String(value)
}

export default function DataverseAdminClient({
  initialEnvironments,
  loadFailure = null,
  truncated = false,
  totalEnvironments = initialEnvironments.length,
}: {
  initialEnvironments: EnvironmentOption[]
  loadFailure?: PowerPlatformEnvironmentsFailure | null
  truncated?: boolean
  totalEnvironments?: number
}) {
  const router = useRouter()
  const [reloading, startReload] = useTransition()
  const reloadEnvironments = useCallback(() => {
    // refresh=true makes the server skip its per-caller cache for this load.
    startReload(() => router.replace(REFRESH_URL))
  }, [router])

  const [chosenUrl, setSelectedUrl] = useState('')
  // A reload can change the list; honor the choice only while it is still present.
  const selectedUrl = initialEnvironments.some((env) => env.instanceUrl === chosenUrl)
    ? chosenUrl
    : initialEnvironments[0]?.instanceUrl ?? ''

  const [snapshot, setSnapshot] = useState<AdminSnapshot | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const selectedEnvironment = useMemo(
    () => initialEnvironments.find((env) => env.instanceUrl === selectedUrl),
    [initialEnvironments, selectedUrl]
  )

  const latestRequest = useRef(0)

  const loadSnapshot = useCallback(async () => {
    if (!selectedUrl) {
      setError('Select a Dataverse environment first')
      return
    }

    // Ignore responses from a previously selected environment.
    const requestId = ++latestRequest.current
    setLoading(true)
    setError(null)
    try {
      const params = new URLSearchParams({ instanceUrl: selectedUrl })
      const response = await fetch(`/api/power-platform/dataverse/admin-snapshot?${params.toString()}`)
      const rawText = await response.text()
      let data: AdminSnapshot | { error?: string; details?: string } | null = null
      if (rawText) {
        try {
          data = JSON.parse(rawText)
        } catch {
          data = null
        }
      }
      if (!response.ok) {
        const errPayload = data as { error?: string; details?: string } | null
        const msg =
          errPayload?.error ||
          errPayload?.details ||
          (rawText && rawText.length < 500 ? rawText : null) ||
          `Failed to load Dataverse admin snapshot (HTTP ${response.status})`
        throw new Error(
          response.status === 401 || response.status === 403 || response.status === 429 || errPayload?.error === 'reauth_required'
            ? describeDataError(
                { status: response.status, consentRequired: (data as { consentRequired?: boolean } | null)?.consentRequired },
                'Dataverse admin snapshot'
              )
            : msg
        )
      }
      if (!data) {
        throw new Error('Dataverse admin snapshot returned an empty response')
      }
      if (requestId !== latestRequest.current) return
      setSnapshot(data as AdminSnapshot)
    } catch (err) {
      if (requestId !== latestRequest.current) return
      setError(err instanceof Error ? err.message : 'Failed to load Dataverse admin snapshot')
    } finally {
      if (requestId === latestRequest.current) setLoading(false)
    }
  }, [selectedUrl])

  useEffect(() => {
    if (selectedUrl) void loadSnapshot()
  }, [selectedUrl, loadSnapshot])

  return (
    <div className="px-4 sm:px-6 lg:px-8 xl:px-12 py-6 lg:py-8 min-w-0">
      <div className="max-w-[1920px] mx-auto flex flex-col gap-4">
        <PageHeader
          eyebrow="Power Platform"
          title="Dataverse admin center"
          description="Environment readiness, metadata, solutions, users, teams, and operations."
          icon={CircleStackIcon}
          accent="teal"
          className="mb-0"
          scope={selectedEnvironment?.displayName}
          updatedAt={snapshot?.collectedAt ?? null}
          stale={Boolean(error && snapshot)}
          onRefresh={selectedUrl ? loadSnapshot : undefined}
          refreshing={loading}
        />

        <section className="portal-card rounded-xl border p-4">
          <label htmlFor="dataverse-admin-environment" className="block text-xs font-medium text-(--portal-standard-muted) mb-1">Dataverse environment</label>
          <select
            id="dataverse-admin-environment"
            value={selectedUrl}
            disabled={initialEnvironments.length === 0}
            onChange={(event) => {
              setSnapshot(null)
              setError(null)
              setSelectedUrl(event.target.value)
            }}
            className="portal-input w-full"
          >
            {initialEnvironments.length === 0 && (
              <option value="">{loadFailure ? 'Environments could not be loaded' : 'No Dataverse environments found'}</option>
            )}
            {initialEnvironments.map((environment) => (
              <option key={environment.id} value={environment.instanceUrl}>{environment.displayName}</option>
            ))}
          </select>
          {selectedEnvironment && <p className="mt-1 text-xs text-(--portal-standard-muted) break-all">{selectedEnvironment.instanceUrl}</p>}
        </section>

        {loadFailure && (
          <div role="alert" className="rounded-xl border border-(--portal-standard-danger-text)/40 bg-(--portal-standard-danger-bg) p-4 text-sm text-(--portal-standard-danger-text) flex gap-3">
            <ExclamationTriangleIcon className="h-5 w-5 shrink-0" aria-hidden="true" />
            <div className="min-w-0">
              <p className="font-medium">{ENVIRONMENT_LOAD_FAILURE_MESSAGES[loadFailure].title}</p>
              <p className="mt-1">{ENVIRONMENT_LOAD_FAILURE_MESSAGES[loadFailure].detail}</p>
              <button
                type="button"
                onClick={reloadEnvironments}
                disabled={reloading}
                className="mt-3 rounded-md border border-current px-3 py-1.5 text-xs font-medium disabled:opacity-60"
              >
                {reloading ? 'Trying again…' : 'Try again'}
              </button>
            </div>
          </div>
        )}

        {!loadFailure && truncated && (
          <div role="status" className="rounded-xl border border-(--portal-standard-warning-text)/40 bg-(--portal-standard-warning-bg) p-4 text-sm text-(--portal-standard-warning-text) flex gap-3">
            <ExclamationTriangleIcon className="h-5 w-5 shrink-0" aria-hidden="true" />
            <div className="min-w-0">
              <p>The environment list may be incomplete: Power Platform returned only part of it. Environments missing from the list are not confirmed absent.</p>
              <button
                type="button"
                onClick={reloadEnvironments}
                disabled={reloading}
                className="mt-3 rounded-md border border-current px-3 py-1.5 text-xs font-medium disabled:opacity-60"
              >
                {reloading ? 'Trying again…' : 'Try again'}
              </button>
            </div>
          </div>
        )}

        {error && (
          <div role="alert" className="rounded-xl border border-(--portal-standard-danger-text)/40 bg-(--portal-standard-danger-bg) p-4 text-sm text-(--portal-standard-danger-text) flex gap-2">
            <ExclamationTriangleIcon className="h-5 w-5 shrink-0" aria-hidden="true" />
            <span>{error}</span>
          </div>
        )}

        {!snapshot && loading && (
          <p role="status" className="text-sm text-(--portal-standard-muted)">Collecting the environment snapshot…</p>
        )}

        {!selectedUrl && !loadFailure && (
          <div className="portal-card rounded-xl border p-6 text-sm text-(--portal-standard-muted)">
            <p className="font-medium text-(--portal-standard-text)">No Dataverse environments found</p>
            <p className="mt-1">
              {totalEnvironments === 0
                ? 'Power Platform returned no environments for your account.'
                : `Power Platform returned ${totalEnvironments.toLocaleString()} ${totalEnvironments === 1 ? 'environment' : 'environments'}, but none has a linked Dataverse database.`}{' '}
              An environment counts as Dataverse-enabled when Power Platform reports a linked database for it.
            </p>
          </div>
        )}

        {snapshot && (
          <>
            <section className="grid grid-cols-2 lg:grid-cols-4 xl:grid-cols-6 gap-3">
              <SummaryTile icon={RectangleStackIcon} label="Tables" value={snapshot.summary.tables} detail={`${snapshot.summary.customTables} custom`} />
              <SummaryTile icon={ShieldCheckIcon} label="Audited tables" value={snapshot.summary.auditedTables} detail={`${snapshot.summary.elasticTables} elastic`} />
              <SummaryTile icon={CircleStackIcon} label="Solutions" value={snapshot.summary.solutions} detail={`${snapshot.summary.unmanagedSolutions} unmanaged`} />
              <SummaryTile icon={UserGroupIcon} label="Users" value={snapshot.summary.users} detail={`${snapshot.summary.applicationUsers} app users`} />
              <SummaryTile icon={UserGroupIcon} label="Teams" value={snapshot.summary.teams} detail={`${snapshot.summary.aadTeams} AAD-linked`} />
              <SummaryTile icon={LinkIcon} label="Connections" value={snapshot.summary.connectionReferences} detail={`${snapshot.summary.inactiveConnectionReferences} inactive`} />
            </section>

            <section className="grid grid-cols-1 xl:grid-cols-[1fr_1fr] gap-4">
              <div className="portal-card rounded-xl border p-4">
                <h2 className="text-sm font-semibold text-(--portal-standard-text) mb-3">Admin recommendations</h2>
                <div className="space-y-3">
                  {snapshot.issues.length === 0 && (
                    <p className="text-sm text-(--portal-standard-muted)">No recommendations were returned for this environment.</p>
                  )}
                  {snapshot.issues.map((issue) => (
                    <div key={`${issue.severity}-${issue.title}`} className={`rounded-lg border p-3 ${issueTone[issue.severity]}`}>
                      <div className="text-sm font-medium">{issue.title}</div>
                      <div className="mt-1 text-xs opacity-85">{issue.detail}</div>
                    </div>
                  ))}
                </div>
              </div>

              <div className="portal-card rounded-xl border p-4">
                <h2 className="text-sm font-semibold text-(--portal-standard-text) mb-3">Organization and identity</h2>
                <dl className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-sm">
                  <InfoPair label="Organization" value={snapshot.organization?.name} />
                  <InfoPair label="Version" value={snapshot.organization?.versionnumber} />
                  <InfoPair label="Auditing" value={snapshot.organization?.isauditenabled} />
                  <InfoPair label="Audit retention" value={snapshot.organization?.auditretentionperiodv2 ? `${snapshot.organization.auditretentionperiodv2} days` : '-'} />
                  <InfoPair label="User access audit" value={snapshot.organization?.isuseraccessauditenabled} />
                  <InfoPair label="Caller user ID" value={snapshot.whoami?.UserId} />
                </dl>
              </div>
            </section>

            {(snapshot.partial || (snapshot.errors && snapshot.errors.length > 0)) && (
              <section role="status" className="rounded-xl border border-(--portal-standard-warning-text)/40 bg-(--portal-standard-warning-bg) p-4">
                <h2 className="text-sm font-semibold text-(--portal-standard-warning-text) mb-1">Partial data</h2>
                <p className="text-xs text-(--portal-standard-warning-text) mb-3">
                  Some sources could not be read. Counts below may be missing or incomplete.
                </p>
                <div className="space-y-2">
                  {(snapshot.errors ?? []).map((item) => (
                    <div key={item.name} className="text-xs text-(--portal-standard-warning-text)">
                      <span className="font-medium">{item.name}</span>: HTTP {item.status} {item.message} {item.hint ? `(${item.hint})` : ''}
                    </div>
                  ))}
                </div>
              </section>
            )}

            <section className="grid grid-cols-1 xl:grid-cols-2 gap-4">
              <SampleTable title="Custom table sample" rows={snapshot.samples.customTables} columns={['displayName', 'logicalName', 'audited', 'managed', 'tableType']} />
              <SampleTable title="Solution sample" rows={snapshot.samples.solutions} columns={['name', 'uniqueName', 'version', 'managed', 'sourceControlEnabled']} />
              <SampleTable title="Connection references" rows={snapshot.samples.connectionReferences} columns={['name', 'logicalName', 'stateCode', 'connectorId']} />
              <SampleTable title="Recent async operations" rows={snapshot.samples.recentOperations} columns={['name', 'stateCode', 'statusCode', 'operationType', 'createdOn']} />
            </section>
          </>
        )}
      </div>
    </div>
  )
}

function SummaryTile({ icon: Icon, label, value, detail }: { icon: typeof CircleStackIcon; label: string; value?: number; detail: string }) {
  return (
    <div className="portal-card rounded-xl border p-4">
      <div className="flex items-center gap-2 text-(--portal-standard-muted)">
        <Icon className="h-4 w-4" aria-hidden="true" />
        <span className="text-xs">{label}</span>
      </div>
      <div className="mt-2 text-2xl font-semibold text-(--portal-standard-text)">{(value ?? 0).toLocaleString()}</div>
      <div className="mt-1 text-xs text-(--portal-standard-muted)">{detail}</div>
    </div>
  )
}

function InfoPair({ label, value }: { label: string; value: unknown }) {
  return (
    <div className="rounded-lg border border-(--portal-standard-border) bg-(--portal-standard-surface) p-3 min-w-0">
      <dt className="text-xs text-(--portal-standard-muted)">{label}</dt>
      <dd className="mt-1 text-(--portal-standard-text) break-all">{formatValue(value)}</dd>
    </div>
  )
}

function SampleTable({ title, rows, columns }: { title: string; rows: SnapshotSample[]; columns: string[] }) {
  const tableColumns: DataTableColumn<SnapshotSample>[] = columns.map((column) => ({
    key: column,
    header: column,
    className: 'max-w-[22rem]',
    exportValue: (row) => formatValue(row[column]),
    cell: (row) => (
      <span className="block truncate" title={formatValue(row[column])}>
        {formatValue(row[column])}
      </span>
    ),
  }))

  return (
    <div className="portal-card rounded-xl border overflow-hidden">
      <div className="px-4 py-3 border-b border-(--portal-standard-border) bg-(--portal-standard-surface)">
        <h2 className="text-sm font-semibold text-(--portal-standard-text)">{title}</h2>
      </div>
      <DataTable<SnapshotSample>
        caption={title}
        columns={tableColumns}
        rows={rows}
        getRowKey={(_, index) => String(index)}
        emptyMessage="No sample rows returned."
      />
    </div>
  )
}
