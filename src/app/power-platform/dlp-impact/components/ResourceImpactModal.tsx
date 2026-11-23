'use client'

import { XMarkIcon } from '@heroicons/react/24/outline'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { DataTable, type DataTableColumn } from '@/components/ui/data-table'

import {
  CLASSIFICATION_LABEL,
  RESOURCE_TYPE_LABEL,
  type DlpClassification,
  type ResourceImpact,
} from '../types'

const CLASSIFICATION_TONE: Record<DlpClassification, string> = {
  Confidential:
    'bg-(--portal-standard-info-bg) text-(--portal-standard-info-text) border-(--portal-standard-info-text)/30',
  General:
    'bg-(--portal-standard-success-bg) text-(--portal-standard-success-text) border-(--portal-standard-success-text)/30',
  Blocked:
    'bg-(--portal-standard-danger-bg) text-(--portal-standard-danger-text) border-(--portal-standard-danger-text)/30',
}

type ImpactConnector = ResourceImpact['connectors'][number]
type ConnectorKind = ImpactConnector['kind']

const KIND_LABEL: Record<ConnectorKind, string> = {
  certified: 'Certified',
  custom: 'Custom',
  http: 'HTTP',
  virtual: 'Virtual',
  unknown: 'Unknown',
}

const CONNECTOR_COLUMNS: DataTableColumn<ImpactConnector>[] = [
  {
    key: 'connector',
    header: 'Connector',
    cell: (connector) => connector.displayName,
    sortable: true,
    sortValue: (connector) => connector.displayName,
    rowHeader: true,
  },
  {
    key: 'group',
    header: 'Group',
    cell: (connector) => (
      <span
        className={`inline-flex rounded-full border px-2 py-0.5 text-xs font-medium ${CLASSIFICATION_TONE[connector.classification]}`}
      >
        {CLASSIFICATION_LABEL[connector.classification]}
      </span>
    ),
    sortable: true,
    sortValue: (connector) => CLASSIFICATION_LABEL[connector.classification],
  },
  {
    key: 'type',
    header: 'Type',
    cell: (connector) => KIND_LABEL[connector.kind],
    sortable: true,
    sortValue: (connector) => KIND_LABEL[connector.kind],
  },
  {
    key: 'source',
    header: 'Source',
    cell: (connector) =>
      connector.fromDefaultGroup ? (
        <span className="text-(--portal-standard-warning-text)">Policy default group</span>
      ) : (
        'Explicitly classified'
      ),
    sortable: true,
    sortValue: (connector) => (connector.fromDefaultGroup ? 'Policy default group' : 'Explicitly classified'),
  },
]

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="space-y-2">
      <h3 className="text-xs font-semibold uppercase tracking-wide text-(--portal-standard-muted)">
        {title}
      </h3>
      {children}
    </section>
  )
}

export default function ResourceImpactModal({
  impact,
  isOpen,
  onClose,
}: {
  impact: ResourceImpact | null
  isOpen: boolean
  onClose: () => void
}) {
  if (!isOpen || !impact) return null

  const verdicts: Array<{ label: string; violated: boolean; detail: string }> = [
    { label: 'Data policy', violated: impact.classic.violated, detail: impact.classic.reason },
    {
      label: 'Action & endpoint rules',
      violated: impact.granular.violated,
      detail: impact.granular.reasons.join(' | '),
    },
    { label: 'Advanced connector policy', violated: impact.acp.violated, detail: impact.acp.reason },
  ]

  return (
    <Dialog open={isOpen && !!impact} onOpenChange={(open) => { if (!open) onClose() }}>
      <DialogContent
        size="full"
        unstyled
        showClose={false}
        className="portal-modal-panel-wide overflow-y-auto"
      >
        <div className="flex items-start justify-between gap-4 border-b border-(--portal-standard-border) p-5">
          <div className="min-w-0">
            <p className="text-xs uppercase tracking-wide text-(--portal-standard-muted)">
              {RESOURCE_TYPE_LABEL[impact.resourceType]}
              {impact.environmentName ? ` · ${impact.environmentName}` : ''}
            </p>
            <DialogTitle
              className="truncate text-lg font-semibold text-(--portal-standard-text)"
            >
              {impact.resourceName}
            </DialogTitle>
            {impact.owner && (
              <DialogDescription className="mt-1 truncate text-sm text-(--portal-standard-muted)">
                Owner: {impact.owner}
              </DialogDescription>
            )}
          </div>
          <button type="button" onClick={onClose} className="portal-btn portal-btn-ghost portal-btn-icon" aria-label="Close">
            <XMarkIcon className="h-5 w-5" />
          </button>
        </div>

        <div className="space-y-5 p-5">
          <Section title="Verdict">
            <ul className="space-y-2">
              {verdicts.map((verdict) => (
                <li
                  key={verdict.label}
                  className={`rounded-lg border p-3 text-sm ${
                    verdict.violated
                      ? 'border-(--portal-standard-danger-text)/30 bg-(--portal-standard-danger-bg)'
                      : 'border-(--portal-standard-border) bg-(--portal-standard-surface)'
                  }`}
                >
                  <div className="flex items-center justify-between gap-3">
                    <span className="font-medium text-(--portal-standard-text)">
                      {verdict.label}
                    </span>
                    <span
                      className={
                        verdict.violated
                          ? 'text-(--portal-standard-danger-text)'
                          : 'text-(--portal-standard-muted)'
                      }
                    >
                      {verdict.violated ? 'Would break' : 'No violation'}
                    </span>
                  </div>
                  {verdict.detail && (
                    <p className="mt-1 text-(--portal-standard-muted)">{verdict.detail}</p>
                  )}
                </li>
              ))}
            </ul>
          </Section>

          <Section title={`Connectors (${impact.connectors.length})`}>
            <DataTable<ImpactConnector>
              caption="Impacted connectors"
              columns={CONNECTOR_COLUMNS}
              rows={impact.connectors}
              getRowKey={(connector) => connector.key}
              state={impact.connectors.length === 0 ? 'empty' : 'ready'}
              emptyMessage="No connectors were recorded for this resource."
            />
            {impact.reliesOnDefaultGroup && (
              <p className="text-xs text-(--portal-standard-warning-text)">
                Connectors marked &ldquo;Policy default group&rdquo; are not listed in the policy.
                They inherit its default classification, so they still count toward cross-group
                violations even though the policy never names them.
              </p>
            )}
          </Section>

          {impact.notes.length > 0 && (
            <Section title="Notes">
              <ul className="list-inside list-disc space-y-1 text-sm text-(--portal-standard-muted)">
                {impact.notes.map((note) => (
                  <li key={note}>{note}</li>
                ))}
              </ul>
            </Section>
          )}
        </div>
      </DialogContent>
    </Dialog>
  )
}
