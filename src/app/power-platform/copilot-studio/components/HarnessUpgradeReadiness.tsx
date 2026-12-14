'use client'

import { useCallback, useId, useRef, useState } from 'react'

import { Callout, SeverityBadge } from '@/app/power-platform/readiness/components/Severity'
import { AccessStateNotice } from '@/components/ui/access-state'
import type { AccessState } from '@/lib/accessState'
import { classifyHarnessForUpgrade, HARNESS_UPGRADE_DOCS_AS_OF, UPGRADE_LEARN_LINKS } from '@/lib/copilot-studio/harnessUpgrade'
import {
  assessUpgradeReadiness,
  isUpgradeReadinessPayload,
  MANUAL_REVIEW_ITEMS,
  READINESS_BUCKET_LABELS,
  READINESS_ESTIMATE_NOTICE,
  type ReadinessBucket,
  type UpgradeReadinessPayload,
} from '@/lib/copilot-studio/harnessUpgradeReadiness'
import { failureFromCaught, throwPanelFailure } from '@/lib/panelFailure'
import type { Severity } from '@/lib/power-platform/readiness/severity'

export interface HarnessUpgradeReadinessAgent {
  botid: string
  instanceUrl: string
  harness?: string | null
  harnessDerived?: boolean | null
  isCLIAgent?: boolean | null
  distinctConnectors?: number | null
}

const BUCKET_SEVERITY: Record<ReadinessBucket, Severity> = {
  'carries-over': 'ok',
  'needs-attention': 'warning',
  'not-migrated': 'critical',
}
const BUCKET_ORDER: readonly ReadinessBucket[] = ['not-migrated', 'needs-attention', 'carries-over']

type LoadState =
  | { status: 'idle' }
  | { status: 'loading' }
  | { status: 'error'; message: string; access: AccessState | null }
  | { status: 'ready'; payload: UpgradeReadinessPayload }

/**
 * Read-only estimate of how an agent maps onto the Microsoft Copilot harness upgrade. The components are
 * read only when the administrator asks, and the result is labeled an estimate: Copilot Studio produces
 * the real report after the upgrade.
 */
export default function HarnessUpgradeReadiness({ agent }: { agent: HarnessUpgradeReadinessAgent }) {
  const headingId = useId()
  const [state, setState] = useState<LoadState>({ status: 'idle' })
  const requestRef = useRef(0)
  const eligibility = classifyHarnessForUpgrade(agent)

  const load = useCallback(async () => {
    const request = ++requestRef.current
    setState({ status: 'loading' })
    try {
      const response = await fetch(
        `/api/power-platform/copilot-studio/agents/${encodeURIComponent(agent.botid)}/upgrade-readiness?instanceUrl=${encodeURIComponent(agent.instanceUrl)}`,
        { cache: 'no-store' },
      )
      if (!response.ok) await throwPanelFailure(response, 'the upgrade readiness estimate')
      const body: unknown = await response.json().catch(() => null)
      if (requestRef.current !== request) return
      if (!isUpgradeReadinessPayload(body)) {
        setState({ status: 'error', message: 'The readiness estimate came back in an unexpected shape. Try again.', access: null })
        return
      }
      setState({ status: 'ready', payload: body })
    } catch (error) {
      if (requestRef.current !== request) return
      const failure = failureFromCaught(error, 'Unable to read the agent\u2019s components.')
      setState({ status: 'error', message: failure.message, access: failure.access })
    }
  }, [agent.botid, agent.instanceUrl])

  const assessment = state.status === 'ready'
    ? assessUpgradeReadiness(state.payload.summary, { distinctConnectors: agent.distinctConnectors })
    : null

  return (
    <section aria-labelledby={headingId} className="portal-card border rounded-2xl p-5 sm:p-6 space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 id={headingId} className="text-base font-semibold text-(--portal-standard-text) uppercase tracking-wider">
            Copilot harness upgrade readiness
          </h2>
          <p className="mt-1 text-sm text-(--portal-standard-muted)">
            Estimates what carries over when this agent is upgraded from the standard harness to the Microsoft Copilot
            harness (preview). It reads the agent&apos;s components and changes nothing.
          </p>
        </div>
        {eligibility.canUpgrade && (
          <button
            type="button"
            className="portal-btn portal-btn-secondary portal-btn-sm"
            disabled={state.status === 'loading'}
            onClick={() => void load()}
          >
            {state.status === 'ready' ? 'Check again' : 'Check readiness'}
          </button>
        )}
      </div>

      {!eligibility.canUpgrade && (
        <Callout severity="info" role="status">
          {eligibility.reason}
          {eligibility.harnessLabel ? ` Harness: ${eligibility.harnessLabel}.` : ''}
        </Callout>
      )}

      {state.status === 'loading' && <p role="status" className="text-sm">Reading the agent&apos;s components…</p>}
      {state.status === 'error' && (state.access
        ? <AccessStateNotice state={state.access} onRetry={() => void load()} />
        : <Callout severity="critical" role="alert">{state.message}</Callout>)}

      {state.status === 'ready' && assessment && (
        <div className="space-y-4">
          <Callout severity="info" role="status">{READINESS_ESTIMATE_NOTICE}</Callout>

          <ul className="flex flex-wrap gap-2" aria-label="Estimate summary">
            {BUCKET_ORDER.map((bucket) => (
              <li key={bucket}>
                <SeverityBadge
                  severity={BUCKET_SEVERITY[bucket]}
                  label={`${READINESS_BUCKET_LABELS[bucket]}: ${assessment.counts[bucket]}`}
                />
              </li>
            ))}
          </ul>

          {assessment.basis === 'inventory-only' && (
            <Callout severity="warning" role="status">
              The agent&apos;s components could not be read, so this estimate uses inventory counts only.
            </Callout>
          )}

          {BUCKET_ORDER.map((bucket) => {
            const items = assessment.items.filter((item) => item.bucket === bucket)
            if (items.length === 0) return null
            return (
              <div key={bucket} className="space-y-2">
                <h3 className="text-sm font-semibold">{READINESS_BUCKET_LABELS[bucket]}</h3>
                <ul className="space-y-2">
                  {items.map((item) => (
                    <li key={item.id} className="rounded-lg border border-(--portal-standard-border) p-3 text-sm">
                      <p className="font-medium">
                        {item.title}
                        {item.blocking && (
                          <span className="ml-2"><SeverityBadge severity="critical" label="May block the upgrade" /></span>
                        )}
                      </p>
                      <p className="mt-1 text-(--portal-standard-muted)">{item.detail}</p>
                      {item.names && item.names.length > 0 && (
                        <p className="mt-1 text-xs wrap-anywhere">
                          <span className="font-medium">Components:</span> {item.names.join(', ')}
                        </p>
                      )}
                      <p className="mt-1 text-xs text-(--portal-standard-muted)">
                        Source: {item.evidence === 'components' ? 'agent components' : 'inventory counts'}
                      </p>
                      {item.links && item.links.length > 0 && (
                        <ul className="mt-1 flex flex-wrap gap-x-4 gap-y-1 text-xs">
                          {item.links.map((link) => (
                            <li key={link.href}>
                              <a className="underline" href={link.href} target="_blank" rel="noopener noreferrer">
                                {link.label}<span className="sr-only"> (opens in a new tab)</span>
                              </a>
                            </li>
                          ))}
                        </ul>
                      )}
                    </li>
                  ))}
                </ul>
              </div>
            )
          })}

          {assessment.notDetected.length > 0 && (
            <p className="text-sm">
              <span className="font-medium">Read and not found:</span> {assessment.notDetected.join(', ')}.
            </p>
          )}
          {assessment.unread.length > 0 && (
            <p className="text-sm">
              <span className="font-medium">Not read, so nothing is claimed:</span> {assessment.unread.join(', ')}.
            </p>
          )}
          {assessment.caveats.length > 0 && (
            <ul className="list-disc space-y-1 pl-5 text-sm text-(--portal-standard-muted)">
              {assessment.caveats.map((caveat) => <li key={caveat}>{caveat}</li>)}
            </ul>
          )}

          <details className="text-sm">
            <summary className="cursor-pointer font-medium">Review manually: no portal data can show these</summary>
            <ul className="mt-2 space-y-2">
              {MANUAL_REVIEW_ITEMS.map((item) => (
                <li key={item.id}>
                  <p className="font-medium">{item.title}</p>
                  <p className="text-(--portal-standard-muted)">{item.detail}</p>
                </li>
              ))}
            </ul>
          </details>

          <p className="text-xs text-(--portal-standard-muted)">
            Read at {new Date(state.payload.readAt).toISOString().replace('T', ' ').slice(0, 16)} UTC. Based on Microsoft
            documentation as of {HARNESS_UPGRADE_DOCS_AS_OF}.{' '}
            <a className="underline" href={UPGRADE_LEARN_LINKS.upgrade.href} target="_blank" rel="noopener noreferrer">
              {UPGRADE_LEARN_LINKS.upgrade.label}<span className="sr-only"> (opens in a new tab)</span>
            </a>
          </p>
        </div>
      )}
    </section>
  )
}
