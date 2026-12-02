'use client'

import { ArrowPathIcon, ExclamationTriangleIcon, InformationCircleIcon } from '@heroicons/react/24/outline'
import Link from 'next/link'
import { useCallback, useEffect, useRef, useState } from 'react'

import { AccessStateNotice } from '@/components/ui/access-state'
import { accessStateForCause, resolveAccessState, type AccessState } from '@/lib/accessState'
import { readFailureBody } from '@/lib/readFailureBody'
import {
  buildAttentionItems,
  hasUnavailableSignals,
  type AttentionItem,
  type AttentionLevel,
  type PostureReport,
  type PostureTileBase,
} from '@/lib/power-platform/posture'
import { formatRelativeTime } from '@/lib/time'

const LEVEL_LABELS: Record<AttentionLevel, string> = { critical: 'Critical', warning: 'Warning', info: 'Info' }
const LEVEL_STYLES: Record<AttentionLevel, string> = {
  critical: 'border-(--portal-standard-danger-text)/60 bg-(--portal-standard-danger-text)/15 text-(--portal-standard-danger-text)',
  warning: 'border-(--portal-standard-warning-text)/60 bg-(--portal-standard-warning-text)/15 text-(--portal-standard-warning-text)',
  info: 'border-(--portal-standard-info-text)/60 bg-(--portal-standard-info-text)/15 text-(--portal-standard-info-text)',
}

interface TileProps {
  title: string
  href: string
  tile: PostureTileBase
  value: string
  detail?: string
}

export function PostureTile({ title, href, tile, value, detail }: TileProps) {
  const available = tile.status === 'ok'
  return (
    <Link
      href={href}
      prefetch={false}
      className="portal-tile flex min-h-28 min-w-0 flex-col justify-between rounded-xl p-4"
    >
      <span className="portal-standard-eyebrow text-xs">{title}</span>
      {available ? (
        <>
          <span className="mt-1 text-2xl font-semibold">{value}</span>
          {detail && <span className="portal-standard-muted mt-1 text-xs break-words">{detail}</span>}
        </>
      ) : (
        <AccessStateNotice
          variant="compact"
          state={accessStateForCause(
            {
              cause: tile.cause ?? 'service_unavailable',
              requiredPermission: tile.requiredPermission,
              requiredScopes: tile.requiredScopes,
            },
            { subject: title.toLowerCase() },
          )}
        />
      )}
    </Link>
  )
}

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

function capacityDetail(report: PostureReport): string | undefined {
  const known = report.capacity.buckets.filter(bucket => bucket.consumptionPercent !== null)
  if (known.length === 0) return undefined
  return known.map(bucket => `${bucket.label.replace(/ capacity$/i, '')} ${bucket.consumptionPercent}%`).join(' · ')
}

function environmentsDetail(report: PostureReport): string {
  const { managed, unknownManaged, bySku } = report.environments
  const skus = Object.entries(bySku)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 3)
    .map(([sku, count]) => `${count} ${sku.toLowerCase()}`)
    .join(' · ')
  const managedText = unknownManaged > 0 ? `${managed} managed, ${unknownManaged} unknown` : `${managed} managed`
  return skus ? `${managedText} · ${skus}` : managedText
}

export default function PosturePanel() {
  const [report, setReport] = useState<PostureReport | null>(null)
  const [loading, setLoading] = useState(true)
  const [failed, setFailed] = useState(false)
  const [failure, setFailure] = useState<AccessState | null>(null)
  const controller = useRef<AbortController | null>(null)

  const load = useCallback(async () => {
    controller.current?.abort()
    const current = new AbortController()
    controller.current = current
    setLoading(true)
    setFailed(false)
    setFailure(null)
    try {
      const response = await fetch('/api/power-platform/posture', { cache: 'no-store', signal: current.signal })
      if (!response.ok) {
        const body = await readFailureBody(response)
        // Only the server's own signals decide the cause; any other failure keeps the generic message.
        setFailure(resolveAccessState({ status: response.status, body }, { subject: 'tenant posture', canRetry: true }))
        throw new Error(`HTTP ${response.status}`)
      }
      setReport((await response.json()) as PostureReport)
    } catch {
      if (current.signal.aborted) return
      setFailed(true)
    } finally {
      if (!current.signal.aborted) setLoading(false)
    }
  }, [])

  useEffect(() => {
    void load()
    return () => controller.current?.abort()
  }, [load])

  const attention = report ? buildAttentionItems(report) : []

  return (
    <section aria-labelledby="posture-heading" className="mb-10" aria-busy={loading}>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 id="posture-heading" className="text-lg font-semibold">Tenant posture</h2>
          <p className="portal-standard-muted text-xs">
            {report ? `Updated ${formatRelativeTime(report.generatedAt)}` : 'Live signals from your tenant'}
          </p>
        </div>
        <button
          type="button"
          onClick={() => void load()}
          disabled={loading}
          className="portal-btn portal-btn-secondary portal-btn-sm inline-flex items-center gap-2"
        >
          <ArrowPathIcon className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} aria-hidden="true" />
          Refresh
        </button>
      </div>

      {failed && report && (
        <p role="status" className="portal-standard-muted mb-3 text-xs">
          Refreshing failed, so these figures may be out of date.
        </p>
      )}

      {failed && !report && (failure
        ? <AccessStateNotice state={failure} onRetry={() => void load()} />
        : (
          <p role="alert" className="portal-standard-status portal-standard-status-danger rounded-lg p-3 text-sm">
            Tenant posture could not be loaded. Try refreshing.
          </p>
        ))}

      {!report && loading && (
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-5" role="status">
          <span className="sr-only">Loading tenant posture</span>
          {Array.from({ length: 5 }, (_, index) => (
            <div key={index} className="portal-tile min-h-28 animate-pulse rounded-xl" aria-hidden="true" />
          ))}
        </div>
      )}

      {report && (
        <>
          <div className="portal-card mb-3 rounded-xl px-4 py-2">
            <h3 className="sr-only">Needs attention</h3>
            {attention.length > 0 ? (
              <ul className="divide-y divide-(--portal-standard-border)/40">
                {attention.map(item => <AttentionRow key={item.id} item={item} />)}
              </ul>
            ) : (
              <p className="py-2 text-sm" role="status">
                Nothing needs attention based on the signals available.
                {hasUnavailableSignals(report) && ' Some signals are unavailable.'}
              </p>
            )}
          </div>

          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-5">
            <PostureTile
              title="Environments" href="/power-platform/environments" tile={report.environments}
              value={report.environments.total.toLocaleString('en-US')} detail={environmentsDetail(report)}
            />
            <PostureTile
              title="Dataverse capacity" href="/power-platform/licensing/tenant-capacity" tile={report.capacity}
              value={report.capacity.highestPercent === null ? '—' : `${report.capacity.highestPercent}%`}
              detail={capacityDetail(report)}
            />
            <PostureTile
              title="Tenant drift" href="/power-platform/tenant-drift" tile={report.drift}
              value={report.drift.hasBaseline ? `${report.drift.findings.toLocaleString('en-US')} findings` : 'No baseline'}
              detail={[
                report.drift.hasBaseline ? `${report.drift.high} high · ${report.drift.medium} medium` : null,
                report.drift.capturedAt ? `Checked ${formatRelativeTime(report.drift.capturedAt)}` : null,
              ].filter(Boolean).join(' · ')}
            />
            <PostureTile
              title="Human review" href="/power-platform/governance/human-review" tile={report.review}
              value={`${report.review.pending.toLocaleString('en-US')} pending`}
              detail={report.review.pending === 0 ? 'No requests waiting' : 'Requests waiting for a decision'}
            />
            <PostureTile
              title="Admin activity, 24 hours" href="/power-platform/governance/admin-activity" tile={report.activity}
              value={`${report.activity.actions.toLocaleString('en-US')}${report.activity.capped ? '+' : ''} actions`}
              detail={`${report.activity.failures} failed · ${report.activity.freezeOverrides} during a freeze`}
            />
          </div>
        </>
      )}
    </section>
  )
}
