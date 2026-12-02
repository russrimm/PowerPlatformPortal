'use client'

import {
  BellAlertIcon,
  CheckCircleIcon,
  ExclamationTriangleIcon,
  InformationCircleIcon,
} from '@heroicons/react/24/outline'
import Link from 'next/link'
import { useCallback, useEffect, useState } from 'react'

import PageHeader from '@/app/components/PageHeader'
import { AccessStateNotice } from '@/components/ui/access-state'
import { resolveAccessState, type AccessState } from '@/lib/accessState'
import {
  ALERT_LEVELS,
  MAX_REMINDER_HOURS,
  MIN_REMINDER_HOURS,
  type AlertConfig,
  type AlertDecisionKind,
  type AlertRunSummary,
} from '@/lib/power-platform/alerts'
import type { AttentionLevel } from '@/lib/power-platform/posture'
import { readFailureBody } from '@/lib/readFailureBody'
import { formatAbsoluteDateTime } from '@/lib/time'

interface AlertsResponse {
  config: AlertConfig
  channel: { configured: true; host: string; format: string } | { configured: false; reason: string }
  scheduler: { secretConfigured: boolean }
  lastRun: AlertRunSummary | null
  active: Array<{ id: string; firstRaisedAt: string; lastNotifiedAt: string | null }>
  preview: {
    items: Array<{ id: string; level: AttentionLevel; message: string; href: string; kind: AlertDecisionKind }>
    unreadSources: string[]
  }
}

interface Failure {
  message: string
  status: number
  /** The server's flags and codes, kept so the page can say why instead of guessing from the status. */
  body?: Record<string, unknown>
}

const LEVEL_LABELS: Record<AttentionLevel, string> = { critical: 'Critical', warning: 'Warning', info: 'Info' }
const LEVEL_DESCRIPTIONS: Record<AttentionLevel, string> = {
  critical: 'Critical only',
  warning: 'Warning and critical',
  info: 'Everything, including info',
}
const LEVEL_STYLES: Record<AttentionLevel, string> = {
  critical: 'border-(--portal-standard-danger-text)/60 bg-(--portal-standard-danger-text)/15 text-(--portal-standard-danger-text)',
  warning: 'border-(--portal-standard-warning-text)/60 bg-(--portal-standard-warning-text)/15 text-(--portal-standard-warning-text)',
  info: 'border-(--portal-standard-info-text)/60 bg-(--portal-standard-info-text)/15 text-(--portal-standard-info-text)',
}
const KIND_LABELS: Record<AlertDecisionKind, string> = {
  new: 'Will notify (new)',
  reminder: 'Will notify (reminder)',
  active: 'Already notified',
}
const SKIP_REASONS: Record<string, string> = {
  disabled: 'alerts are turned off',
  channel_not_configured: 'no webhook is configured',
  signals_unavailable: 'the signals could not be read',
  concurrent_run: 'another run was in progress',
  in_progress: 'another run was in progress',
}
const SOURCE_LABELS: Record<string, string> = { drift: 'tenant drift', activity: 'admin activity', review: 'human review' }

const PILL = 'portal-pill inline-flex items-center rounded-full border px-2 py-0.5 text-[11px] font-medium'
const SELECT_CLASS =
  'mt-1 w-full rounded-lg border border-(--portal-standard-border) bg-(--portal-standard-panel) px-3 py-2 text-sm text-(--portal-standard-text)'
const INPUT_CLASS = 'portal-input portal-standard-input mt-1 w-full rounded-lg px-3 py-2 text-sm'

async function readFailure(response: Response): Promise<Failure> {
  const body = await readFailureBody(response)
  const message = typeof body.error === 'string' && body.error ? body.error : `Request failed with HTTP ${response.status}`
  return { message, status: response.status, body }
}

function asFailure(error: unknown, fallback: string): Failure {
  return typeof error === 'object' && error !== null && 'status' in error && 'message' in error
    ? (error as Failure)
    : { message: fallback, status: 0 }
}

function describeRun(run: AlertRunSummary): string {
  const when = formatAbsoluteDateTime(run.at)
  const source = run.trigger === 'scheduled' ? 'Scheduled run' : 'Manual run'
  if (run.status === 'sent') return `${source} on ${when}: sent ${run.notified} notification${run.notified === 1 ? '' : 's'}.`
  if (run.status === 'nothing-to-send') return `${source} on ${when}: nothing new to send.`
  if (run.status === 'failed') {
    return `${source} on ${when}: the destination did not accept the notification${run.statusCode ? ` (HTTP ${run.statusCode})` : ''}. It will be retried on the next run.`
  }
  return `${source} on ${when}: skipped because ${SKIP_REASONS[run.reason ?? ''] ?? 'it could not run'}.`
}

export default function AlertsClient() {
  const [data, setData] = useState<AlertsResponse | null>(null)
  const [loading, setLoading] = useState(true)
  const [failure, setFailure] = useState<Failure | null>(null)
  const [form, setForm] = useState<{ enabled: boolean; minLevel: AttentionLevel; reminderHours: string } | null>(null)
  const [busy, setBusy] = useState<'save' | 'test' | 'run' | null>(null)
  const [status, setStatus] = useState<string | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  const [actionAccess, setActionAccess] = useState<AccessState | null>(null)
  const [origin, setOrigin] = useState('https://<your-portal>')
  const [updatedAt, setUpdatedAt] = useState<string | null>(null)

  const load = useCallback(async () => {
    setLoading(true)
    setFailure(null)
    try {
      const response = await fetch('/api/power-platform/alerts', { cache: 'no-store' })
      if (!response.ok) throw await readFailure(response)
      const next = (await response.json()) as AlertsResponse
      setData(next)
      setUpdatedAt(new Date().toISOString())
      setForm({
        enabled: next.config.enabled,
        minLevel: next.config.minLevel,
        reminderHours: String(next.config.reminderHours),
      })
    } catch (error) {
      setFailure(asFailure(error, 'Unable to load alert settings.'))
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    setOrigin(window.location.origin)
    void load()
  }, [load])

  const send = useCallback(
    async (kind: 'save' | 'test' | 'run') => {
      if (!form) return
      setBusy(kind)
      setStatus(null)
      setActionError(null)
      setActionAccess(null)
      try {
        const hours = Number(form.reminderHours)
        const request =
          kind === 'save'
            ? fetch('/api/power-platform/alerts', {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ enabled: form.enabled, minLevel: form.minLevel, reminderHours: hours }),
              })
            : fetch(`/api/power-platform/alerts/${kind}`, { method: 'POST' })
        const response = await request
        if (!response.ok) throw await readFailure(response)
        if (kind === 'save') setStatus('Alert settings saved.')
        if (kind === 'test') setStatus('Test notification sent. Check the destination channel.')
        if (kind === 'run') {
          const body = (await response.json()) as { summary: AlertRunSummary }
          setStatus(describeRun(body.summary))
        }
        await load()
      } catch (error) {
        const failed = asFailure(error, 'The request could not be completed.')
        setActionAccess(resolveAccessState({ status: failed.status, body: failed.body }, { subject: 'alert settings' }))
        setActionError(failed.message)
      } finally {
        setBusy(null)
      }
    },
    [form, load],
  )

  // Decided by the server's own flags and codes (see `resolveAccessState`); never guessed from a status alone.
  const access = failure
    ? resolveAccessState({ status: failure.status, body: failure.body }, { subject: 'alert settings', canRetry: true })
    : null
  const hoursValid =
    form !== null &&
    Number.isInteger(Number(form.reminderHours)) &&
    Number(form.reminderHours) >= MIN_REMINDER_HOURS &&
    Number(form.reminderHours) <= MAX_REMINDER_HOURS

  return (
    <div className="portal-surface min-w-0 p-4 md:p-6">
      <div className="mx-auto max-w-[1920px] space-y-6">
        <PageHeader
          eyebrow="Power Platform"
          title="Alerts"
          description="Get a Teams or webhook notification when drift, failed admin actions, or pending reviews need attention, without anyone having to open the portal."
          icon={BellAlertIcon}
          accent="amber"
          className="mb-0"
          updatedAt={updatedAt}
          stale={Boolean(failure && data)}
          onRefresh={() => void load()}
          refreshing={loading}
        />

        {failure && access && <AccessStateNotice state={access} onRetry={() => void load()} />}
        {failure && !access && (
          <div role="alert" className="portal-standard-status portal-standard-status-danger flex items-start gap-2 rounded-lg p-3 text-sm">
            <ExclamationTriangleIcon className="portal-standard-status-icon h-5 w-5 flex-shrink-0" aria-hidden="true" />
            <span>{failure.message}</span>
          </div>
        )}
        {loading && !data && (
          <div className="portal-card rounded-xl p-6" role="status" aria-busy="true">
            <p className="text-sm">Loading alert settings…</p>
          </div>
        )}

        {data && form && (
          <>
            <section aria-labelledby="alerts-status-heading">
              <h2 id="alerts-status-heading" className="sr-only">Status</h2>
              <div className="grid gap-3 md:grid-cols-3">
                <div className="portal-tile rounded-xl p-4">
                  <p className="portal-standard-eyebrow text-xs">Notifications</p>
                  <p className="mt-1 text-lg font-semibold">{data.config.enabled ? 'On' : 'Off'}</p>
                  <p className="portal-standard-muted mt-1 text-xs">
                    {data.config.enabled
                      ? `Sending ${LEVEL_DESCRIPTIONS[data.config.minLevel].toLowerCase()}.`
                      : 'Nothing is sent until you turn alerts on.'}
                  </p>
                </div>
                <div className="portal-tile rounded-xl p-4">
                  <p className="portal-standard-eyebrow text-xs">Destination</p>
                  {data.channel.configured ? (
                    <>
                      <p className="mt-1 break-words text-lg font-semibold">{data.channel.host}</p>
                      <p className="portal-standard-muted mt-1 text-xs">
                        {data.channel.format === 'teams' ? 'Teams Workflows card' : 'Generic JSON'}
                      </p>
                    </>
                  ) : (
                    <>
                      <p className="mt-1 text-lg font-semibold">Not configured</p>
                      <p className="portal-standard-muted mt-1 text-xs">{data.channel.reason}</p>
                    </>
                  )}
                </div>
                <div className="portal-tile rounded-xl p-4">
                  <p className="portal-standard-eyebrow text-xs">Scheduler</p>
                  <p className="mt-1 text-lg font-semibold">{data.scheduler.secretConfigured ? 'Ready' : 'Not configured'}</p>
                  <p className="portal-standard-muted mt-1 text-xs break-words">
                    {data.lastRun ? describeRun(data.lastRun) : 'No run has been recorded yet.'}
                  </p>
                </div>
              </div>
            </section>

            <form
              className="portal-card space-y-4 rounded-xl p-5"
              aria-labelledby="alerts-settings-heading"
              onSubmit={(event) => {
                event.preventDefault()
                void send('save')
              }}
            >
              <h2 id="alerts-settings-heading" className="portal-section-title text-lg font-semibold">Settings</h2>
              <label className="flex items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  checked={form.enabled}
                  onChange={(event) => setForm({ ...form, enabled: event.target.checked })}
                  className="rounded"
                />
                Send alerts for this tenant
              </label>
              <div className="grid gap-4 sm:grid-cols-2">
                <div>
                  <label htmlFor="alert-level" className="portal-standard-eyebrow text-xs">Notify for</label>
                  <select
                    id="alert-level"
                    value={form.minLevel}
                    onChange={(event) => setForm({ ...form, minLevel: event.target.value as AttentionLevel })}
                    className={SELECT_CLASS}
                  >
                    {ALERT_LEVELS.map((level) => (
                      <option key={level} value={level}>{LEVEL_DESCRIPTIONS[level]}</option>
                    ))}
                  </select>
                </div>
                <div>
                  <label htmlFor="alert-reminder" className="portal-standard-eyebrow text-xs">
                    Remind me every (hours)
                  </label>
                  <input
                    id="alert-reminder"
                    type="number"
                    min={MIN_REMINDER_HOURS}
                    max={MAX_REMINDER_HOURS}
                    value={form.reminderHours}
                    onChange={(event) => setForm({ ...form, reminderHours: event.target.value })}
                    className={INPUT_CLASS}
                    aria-describedby="alert-reminder-help"
                  />
                  <p id="alert-reminder-help" className="portal-standard-muted mt-1 text-xs">
                    An open alert is sent once, then repeated at this interval until it clears.
                  </p>
                </div>
              </div>

              {form.enabled && !data.channel.configured && (
                <p role="status" className="flex items-start gap-2 text-sm">
                  <InformationCircleIcon className="h-5 w-5 flex-shrink-0" aria-hidden="true" />
                  Alerts are on, but no webhook is configured, so nothing can be delivered yet.
                </p>
              )}
              {!hoursValid && (
                <p role="alert" className="text-sm text-(--portal-standard-danger-text)">
                  Enter a whole number of hours from {MIN_REMINDER_HOURS} to {MAX_REMINDER_HOURS}.
                </p>
              )}
              {status && (
                <p role="status" className="flex items-start gap-2 text-sm text-(--portal-standard-success-text)">
                  <CheckCircleIcon className="h-5 w-5 flex-shrink-0" aria-hidden="true" />
                  {status}
                </p>
              )}
              {actionError && (actionAccess
                ? <AccessStateNotice state={actionAccess} headingLevel={3} />
                : <p role="alert" className="text-sm text-(--portal-standard-danger-text)">{actionError}</p>)}

              <div className="flex flex-wrap gap-3">
                <button type="submit" disabled={busy !== null || !hoursValid} className="portal-btn portal-btn-primary portal-btn-sm">
                  {busy === 'save' ? 'Saving…' : 'Save settings'}
                </button>
                <button
                  type="button"
                  disabled={busy !== null || !data.channel.configured}
                  onClick={() => void send('test')}
                  className="portal-btn portal-btn-secondary portal-btn-sm"
                >
                  {busy === 'test' ? 'Sending…' : 'Send test notification'}
                </button>
                <button
                  type="button"
                  disabled={busy !== null || !data.config.enabled || !data.channel.configured}
                  onClick={() => void send('run')}
                  className="portal-btn portal-btn-secondary portal-btn-sm"
                >
                  {busy === 'run' ? 'Running…' : 'Run now'}
                </button>
              </div>
            </form>

            <section className="portal-card space-y-3 rounded-xl p-5" aria-labelledby="alerts-current-heading">
              <h2 id="alerts-current-heading" className="portal-section-title text-lg font-semibold">Current alerts</h2>
              <p className="portal-standard-muted text-sm">
                What the next run would raise for the selected notification level.
              </p>
              {data.preview.unreadSources.length > 0 && (
                <p role="status" className="flex items-start gap-2 text-sm">
                  <InformationCircleIcon className="h-5 w-5 flex-shrink-0" aria-hidden="true" />
                  Could not read {data.preview.unreadSources.map((source) => SOURCE_LABELS[source] ?? source).join(', ')}.
                  Alerts from those sources are held until they can be read.
                </p>
              )}
              {data.preview.items.length > 0 ? (
                <ul className="divide-y divide-(--portal-standard-border)/40">
                  {data.preview.items.map((item) => (
                    <li key={item.id} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 py-2">
                      <span className="flex min-w-0 flex-wrap items-center gap-2 text-sm">
                        <span className={`${PILL} ${LEVEL_STYLES[item.level]}`}>{LEVEL_LABELS[item.level]}</span>
                        <span className="min-w-0 break-words">{item.message}</span>
                        <span className="portal-standard-muted text-xs">{KIND_LABELS[item.kind]}</span>
                      </span>
                      <Link href={item.href} prefetch={false} className="portal-nav-link min-h-8 text-sm">
                        View<span aria-hidden="true"> &rarr;</span>
                      </Link>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-sm" role="status">Nothing would be sent right now.</p>
              )}
            </section>

            <section className="portal-card space-y-3 rounded-xl p-5" aria-labelledby="alerts-schedule-heading">
              <h2 id="alerts-schedule-heading" className="portal-section-title text-lg font-semibold">Run it on a schedule</h2>
              <p className="portal-standard-muted text-sm">
                Call this endpoint from a scheduler such as an Azure Container Apps job, a Logic App, or a cron service,
                every 15 to 60 minutes. It uses the shared <code>PORTAL360_CRON_SECRET</code> and only ever reads data
                the portal already stores. No Microsoft API access is added.
              </p>
              <pre className="overflow-x-auto rounded-lg border border-(--portal-standard-border) p-3 text-xs">
                <code>{`curl -X POST ${origin}/api/power-platform/alerts/run \\\n  -H "x-portal360-cron-secret: <secret>"`}</code>
              </pre>
              <p className="portal-standard-muted text-xs">
                Scheduled runs cover drift (the latest saved snapshot), human review, and admin activity. Environment and
                capacity checks appear on the home page only, because they need your sign-in. Notifications contain
                counts and fixed text, never names.
              </p>
            </section>
          </>
        )}
      </div>
    </div>
  )
}
