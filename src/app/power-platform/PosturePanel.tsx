'use client'

import { ArrowPathIcon, ExclamationTriangleIcon, InformationCircleIcon } from '@heroicons/react/24/outline'
import Link from 'next/link'
import { useState } from 'react'

import { AccessStateNotice } from '@/components/ui/access-state'
import type { AccessState } from '@/lib/accessState'
import { recoverPortalSession } from '@/lib/clientAuthRecovery'
import {
  POSTURE_SIGNALS,
  buildAttentionItems,
  countPostureChecks,
  describeNoAttention,
  describeRequestFailure,
  pickFixAccess,
  type AttentionItem,
  type AttentionLevel,
  type CheckProblem,
  type FixAccess,
  type PostureChecks,
  type PostureSignal,
  type PostureSignals,
} from '@/lib/power-platform/posture'
import { formatRelativeTime } from '@/lib/time'

import { usePosture } from './PostureProvider'

const LEVEL_LABELS: Record<AttentionLevel, string> = { critical: 'Critical', warning: 'Warning', info: 'Info' }
const LEVEL_STYLES: Record<AttentionLevel, string> = {
  critical: 'border-(--portal-standard-danger-text)/60 bg-(--portal-standard-danger-text)/15 text-(--portal-standard-danger-text)',
  warning: 'border-(--portal-standard-warning-text)/60 bg-(--portal-standard-warning-text)/15 text-(--portal-standard-warning-text)',
  info: 'border-(--portal-standard-info-text)/60 bg-(--portal-standard-info-text)/15 text-(--portal-standard-info-text)',
}

/** Rows shown before "Show all". */
export const ATTENTION_ROWS_SHOWN = 3

/** Recovery for consent lives where administrators manage tenants, roles, and consent links. */
export const CONSENT_RECOVERY_HREF = '/multi-tenant/admin'

function AttentionRow({ item }: { item: AttentionItem }) {
  const Icon = item.level === 'info' ? InformationCircleIcon : ExclamationTriangleIcon
  return (
    <li className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 py-2">
      <span className="flex min-w-0 items-start gap-2 text-sm">
        <Icon className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
        <span
          className={`portal-pill inline-flex shrink-0 items-center rounded-full border px-2 py-0.5 text-[11px] font-medium ${LEVEL_STYLES[item.level]}`}
        >
          {LEVEL_LABELS[item.level]}
        </span>
        <span className="min-w-0 break-words">{item.message}</span>
      </span>
      <Link href={item.href} prefetch={false} className="portal-nav-link min-h-8 text-sm">
        {item.linkLabel}
        <span aria-hidden="true"> &rarr;</span>
      </Link>
    </li>
  )
}

function checkCount(count: number): string {
  return `${count} ${count === 1 ? 'check' : 'checks'}`
}

/** The one action for checks that need consent or a new sign-in. */
function FixAccessAction({ fix }: { fix: FixAccess }) {
  const count = fix.affected.length
  const button = 'portal-btn portal-btn-secondary portal-btn-sm'
  return (
    <p className="flex flex-wrap items-center gap-x-3 gap-y-2 border-t border-(--portal-standard-border)/40 py-2 text-sm">
      {fix.kind === 'consent' ? (
        <>
          <span>{checkCount(count)} {count === 1 ? 'needs' : 'need'} admin consent before {count === 1 ? 'it' : 'they'} can run.</span>
          <Link href={CONSENT_RECOVERY_HREF} prefetch={false} className={button}>Fix access</Link>
        </>
      ) : (
        <>
          <span>{checkCount(count)} {count === 1 ? 'needs' : 'need'} you to sign in again.</span>
          <button type="button" className={button} onClick={() => recoverPortalSession()}>Fix access</button>
        </>
      )}
    </p>
  )
}

export interface AttentionStripProps {
  signals: PostureSignals
  checks: PostureChecks
  problems: readonly CheckProblem[]
  updatedAt: string | null
  loading: boolean
  /** A refresh failed for a check whose earlier figures are still shown. */
  staleFigures?: boolean
  onRefresh: () => void
  /** Asks again for only the checks that failed. Shown beside the out-of-date notice. */
  onRetry?: () => void
  now?: Date
}

/** What needs attention, at most three rows at a time, built only from checks that ran. */
export function AttentionStrip({ signals, checks, problems, updatedAt, loading, staleFigures = false, onRefresh, onRetry, now }: AttentionStripProps) {
  const [expanded, setExpanded] = useState(false)
  const attention = buildAttentionItems(signals, now)
  const { couldNotRun, pending, total } = countPostureChecks(checks)
  const shown = expanded ? attention : attention.slice(0, ATTENTION_ROWS_SHOWN)
  const fix = pickFixAccess(problems)

  return (
    <section aria-labelledby="posture-heading" className="mb-10" aria-busy={loading}>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 id="posture-heading" className="text-lg font-semibold">Needs attention</h2>
          <p className="portal-standard-muted text-xs">
            {updatedAt ? `Updated ${formatRelativeTime(updatedAt)}` : 'Checking your tenant...'}
          </p>
        </div>
        <button
          type="button"
          onClick={onRefresh}
          disabled={loading}
          className="portal-btn portal-btn-secondary portal-btn-sm inline-flex items-center gap-2"
        >
          <ArrowPathIcon className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} aria-hidden="true" />
          Refresh
        </button>
      </div>

      {staleFigures && (
        <p role="status" className="portal-standard-muted mb-3 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
          <span>Refreshing failed, so some of these figures may be out of date.</span>
          {onRetry && !loading && (
            <button type="button" className={RETRY_BUTTON} onClick={onRetry}>
              <ArrowPathIcon className="h-4 w-4" aria-hidden="true" />
              Try again
            </button>
          )}
        </p>
      )}

      {/* Reserves room for the loaded list, so the page below does not jump. */}
      <div className="portal-card mb-3 min-h-24 rounded-xl px-4 py-2">
        {attention.length > 0 ? (
          <>
            <ul className="divide-y divide-(--portal-standard-border)/40">
              {shown.map(item => <AttentionRow key={item.id} item={item} />)}
            </ul>
            {attention.length > ATTENTION_ROWS_SHOWN && (
              <button
                type="button"
                aria-expanded={expanded}
                onClick={() => setExpanded(value => !value)}
                className="portal-nav-link min-h-8 text-sm"
              >
                {expanded ? 'Show fewer' : `Show all ${attention.length}`}
              </button>
            )}
            {pending > 0 && (
              <p className="portal-standard-muted border-t border-(--portal-standard-border)/40 py-2 text-xs" role="status">
                Still checking {pending} of {total} checks.
              </p>
            )}
            {couldNotRun > 0 && (
              <p className="portal-standard-muted border-t border-(--portal-standard-border)/40 py-2 text-xs">
                {couldNotRun} of {total} checks could not run, so this list may be incomplete.
              </p>
            )}
          </>
        ) : (
          <p className="py-2 text-sm" role="status">{describeNoAttention(checks)}</p>
        )}
        {fix && <FixAccessAction fix={fix} />}
      </div>
    </section>
  )
}

export interface GlanceStat {
  value: string
  /** Read instead of `value` by screen readers, when the symbol alone would not say it. */
  spokenValue?: string
  label: string
  href: string
}

/** The value and label for one check that ran, or null when it has no figure to show. */
export function glanceStat(signal: PostureSignal, signals: PostureSignals): GlanceStat | null {
  const count = (value: number) => value.toLocaleString('en-US')
  switch (signal) {
    case 'environments': {
      const tile = signals.environments
      return tile?.status === 'ok'
        ? { value: count(tile.total), label: 'Environments', href: '/power-platform/environments' }
        : null
    }
    case 'capacity': {
      const tile = signals.capacity
      if (tile?.status !== 'ok') return null
      return {
        value: tile.highestPercent === null ? '—' : `${tile.highestPercent}%`,
        ...(tile.highestPercent === null ? { spokenValue: 'No figure reported for' } : {}),
        label: 'Dataverse capacity',
        href: '/power-platform/licensing/tenant-capacity',
      }
    }
    case 'drift': {
      const tile = signals.drift
      if (tile?.status !== 'ok') return null
      return tile.hasBaseline
        ? { value: count(tile.findings), label: 'Drift findings', href: '/power-platform/tenant-drift' }
        : { value: 'None set', label: 'Drift baseline', href: '/power-platform/tenant-drift' }
    }
    case 'review': {
      const tile = signals.review
      return tile?.status === 'ok'
        ? { value: count(tile.pending), label: 'Pending review requests', href: '/power-platform/governance/human-review' }
        : null
    }
    case 'activity': {
      const tile = signals.activity
      return tile?.status === 'ok'
        ? {
          value: `${count(tile.actions)}${tile.capped ? '+' : ''}`,
          label: 'Admin actions, 24 hours',
          href: '/power-platform/governance/admin-activity',
        }
        : null
    }
  }
}

function GlanceTile({ stat }: { stat: GlanceStat }) {
  return (
    <Link
      href={stat.href}
      prefetch={false}
      className="portal-tile flex min-h-16 min-w-0 flex-col justify-center rounded-xl px-3 py-2"
    >
      <span className="text-xl font-semibold">
        <span aria-hidden={stat.spokenValue ? true : undefined}>{stat.value}</span>
        {stat.spokenValue && <span className="sr-only">{stat.spokenValue}</span>}
      </span>
      <span className="portal-standard-muted text-xs break-words">{stat.label}</span>
    </Link>
  )
}

interface ProblemGroup {
  key: string
  kind: CheckProblem['kind']
  state: AccessState | null
  labels: string[]
}

/** One entry per distinct reason, so five checks that failed the same way read as one explanation. */
function groupProblems(problems: readonly CheckProblem[]): ProblemGroup[] {
  const groups = new Map<string, ProblemGroup>()
  for (const problem of problems) {
    const key = problem.state ? `${problem.state.cause}|${problem.state.requirement ?? ''}` : problem.kind
    const group = groups.get(key)
    if (group) group.labels.push(problem.label)
    else groups.set(key, { key, kind: problem.kind, state: problem.state, labels: [problem.label] })
  }
  return [...groups.values()]
}

const RETRY_BUTTON = 'portal-btn portal-btn-secondary portal-btn-sm inline-flex items-center gap-2'

/**
 * Checks that could not run are one line, with the reasons a click away. Checks that
 * failed for the same reason share one explanation, and a Try again button asks again
 * for only the ones a second request could fix.
 */
export function UnavailableChecks({
  problems, open, onRetry,
}: { problems: readonly CheckProblem[]; open?: boolean; onRetry?: () => void }) {
  if (problems.length === 0) return null
  const count = problems.length
  const retryable = problems.filter(problem => problem.retryable).length
  return (
    <div className="mt-3 text-sm" data-unavailable-checks={count}>
      <details open={open}>
        <summary className="cursor-pointer py-1 font-medium">
          {count} {count === 1 ? 'check' : 'checks'} unavailable: why?
        </summary>
        <div className="mt-3 space-y-4">
          {groupProblems(problems).map(group => {
            const everything = group.labels.length >= POSTURE_SIGNALS.length
            return (
              <div key={group.key}>
                {(group.state || !everything) && (
                  <p className="mb-1 text-xs font-medium">
                    Affects: {everything ? `all ${POSTURE_SIGNALS.length} checks` : group.labels.join(', ')}
                  </p>
                )}
                {group.state ? (
                  <AccessStateNotice state={group.state} headingLevel={3} onRetry={onRetry} />
                ) : (
                  <p role="alert" data-failure-kind={group.kind} className="portal-standard-status portal-standard-status-danger rounded-lg p-3 text-sm">
                    {describeRequestFailure(group.kind === 'network' ? 'network' : 'portal', group.labels.length)}
                  </p>
                )}
              </div>
            )
          })}
        </div>
      </details>
      {onRetry && retryable > 0 && (
        <button type="button" className={`${RETRY_BUTTON} mt-2`} onClick={onRetry}>
          <ArrowPathIcon className="h-4 w-4" aria-hidden="true" />
          Try again
          <span className="sr-only"> for {checkCount(retryable)}</span>
        </button>
      )}
    </div>
  )
}

export interface GlanceRowProps {
  signals: PostureSignals
  checks: PostureChecks
  problems: readonly CheckProblem[]
  onRetry?: () => void
}

/** A compact row of figures from the checks that ran, with a placeholder for each that is still loading. */
export function GlanceRow({ signals, checks, problems, onRetry }: GlanceRowProps) {
  const { ran, pending } = countPostureChecks(checks)
  const tiles = POSTURE_SIGNALS.flatMap(signal => {
    const stat = glanceStat(signal, signals)
    if (stat) return [<li key={signal} className="min-w-0"><GlanceTile stat={stat} /></li>]
    if (checks[signal] === undefined) {
      return [<li key={signal} className="portal-tile min-h-16 animate-pulse rounded-xl" aria-hidden="true" />]
    }
    return []
  })
  return (
    <section aria-labelledby="glance-heading" className="mb-10" aria-busy={pending > 0}>
      <h2 id="glance-heading" className="mb-3 text-lg font-semibold">At a glance</h2>
      {pending > 0 && <p role="status" className="sr-only">Loading tenant posture</p>}
      {tiles.length > 0 && (
        <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-5">{tiles}</ul>
      )}
      <UnavailableChecks problems={problems} open={ran === 0 && pending === 0} onRetry={onRetry} />
    </section>
  )
}

export function NeedsAttention() {
  const posture = usePosture()
  return (
    <AttentionStrip
      signals={posture.signals}
      checks={posture.checks}
      problems={posture.problems}
      updatedAt={posture.updatedAt}
      loading={posture.loading}
      staleFigures={posture.staleFigures}
      onRefresh={posture.refresh}
      onRetry={posture.retry}
    />
  )
}

export function AtAGlance() {
  const posture = usePosture()
  return <GlanceRow signals={posture.signals} checks={posture.checks} problems={posture.problems} onRetry={posture.retry} />
}
