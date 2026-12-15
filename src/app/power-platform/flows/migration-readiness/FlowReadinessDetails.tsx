'use client'

import { ChipList } from '@/components/ui/chip-list'
import { formatCalendarDate } from '@/lib/time'
import type { FlowReadiness } from '@/lib/power-platform/flow-migration-readiness'
import { SeverityBadge } from '../../readiness/components/Severity'
import { childFlowText, REASON_SEVERITY, REASON_SEVERITY_LABEL, solutionText, triggerText } from './helpers'

function Fact({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="text-xs font-semibold uppercase tracking-wide text-[color:var(--portal-standard-muted)]">{label}</dt>
      <dd className="mt-0.5 text-sm wrap-anywhere">{children}</dd>
    </div>
  )
}

/** Per-flow reasons, remaining manual steps, and the signals behind the status. */
export default function FlowReadinessDetails({ flow }: { flow: FlowReadiness }) {
  const reasons = flow.reasons
  return (
    <div className="grid gap-4 p-3 text-sm lg:grid-cols-2">
      <section aria-label="Why this status" className="min-w-0 space-y-2">
        <h3 className="font-semibold">Why this status</h3>
        {reasons.length === 0 ? (
          <p>No blockers, unknowns, or manual steps were found.</p>
        ) : (
          <ul className="space-y-2">
            {reasons.map((reason) => (
              <li key={`${reason.code}-${reason.message}`} className="flex min-w-0 flex-wrap items-start gap-2">
                <SeverityBadge severity={REASON_SEVERITY[reason.severity]} label={REASON_SEVERITY_LABEL[reason.severity]} />
                <span className="min-w-0 flex-1 basis-48 wrap-anywhere">{reason.message}</span>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section aria-label="Manual steps that remain" className="min-w-0 space-y-2">
        <h3 className="font-semibold">Manual steps that would remain</h3>
        {flow.manualSteps.length === 0 ? (
          <p>None found.</p>
        ) : (
          <ol className="list-decimal space-y-1 pl-5">
            {flow.manualSteps.map((step) => (
              <li key={step} className="wrap-anywhere">{step}</li>
            ))}
          </ol>
        )}
      </section>

      <section aria-label="Flow facts" className="min-w-0 lg:col-span-2">
        <h3 className="sr-only">Flow facts</h3>
        <dl className="grid grid-cols-[repeat(auto-fit,minmax(min(14rem,100%),1fr))] gap-3">
          <Fact label="Solution">{solutionText(flow)}</Fact>
          <Fact label="Trigger">{triggerText(flow)}</Fact>
          <Fact label="Other flows referenced">{childFlowText(flow)}</Fact>
          <Fact label="Owner">{flow.owner ?? 'Not reported'}</Fact>
          <Fact label="Last modified">{formatCalendarDate(flow.lastModified, 'Not reported')}</Fact>
          <Fact label="State">
            {flow.state ?? 'Not reported'}
            {flow.suspensionReason ? ` (${flow.suspensionReason})` : ''}
          </Fact>
          <Fact label="Containing solutions">
            <ChipList
              label="Containing solutions"
              items={flow.solutions?.map((solution) => `${solution.displayName}${solution.isManaged ? ' (managed)' : ''}`) ?? []}
              emptyText={flow.solutionAware === 'yes' ? 'Not read' : 'None'}
            />
          </Fact>
        </dl>
      </section>

      <section aria-label="Connectors" className="min-w-0 lg:col-span-2">
        <h3 className="mb-2 font-semibold">Connectors and target data policy</h3>
        {flow.connectors === null ? (
          <p>Connection details are unavailable for this flow, so connectors and the target data policy are Unknown.</p>
        ) : flow.connectors.length === 0 ? (
          <p>This flow reports no connections.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="portal-table w-full text-left text-sm">
              <caption className="sr-only">Connectors used by {flow.displayName}</caption>
              <thead>
                <tr>
                  <th scope="col">Connector</th>
                  <th scope="col">Tier</th>
                  <th scope="col">Kind</th>
                  <th scope="col">Target data policy</th>
                </tr>
              </thead>
              <tbody>
                {flow.connectors.map((connector) => (
                  <tr key={connector.key}>
                    <th scope="row" className="font-medium wrap-anywhere">{connector.displayName}</th>
                    <td>{connector.tier === 'Unknown' ? 'Not reported' : connector.tier}</td>
                    <td className="capitalize">{connector.kind}</td>
                    <td className="wrap-anywhere">
                      {connector.dlp === 'blocked' ? 'Blocked' : connector.dlp === 'allowed' ? 'Allowed' : 'Unknown'}
                      {connector.dlpDetail ? ` (${connector.dlpDetail})` : ''}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  )
}
