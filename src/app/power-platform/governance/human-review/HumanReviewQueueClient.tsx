'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  ArrowPathIcon,
  CheckCircleIcon,
  ClockIcon,
  ExclamationTriangleIcon,
  NoSymbolIcon,
  PaperAirplaneIcon,
  QuestionMarkCircleIcon,
  ShieldExclamationIcon,
} from '@heroicons/react/24/outline'
import { formatAbsoluteDateTime } from '@/lib/time'
import PageHeader from '@/app/components/PageHeader'
import { AccessStateNotice } from '@/components/ui/access-state'
import { resolveAccessState, type AccessState } from '@/lib/accessState'
import { readFailureBody } from '@/lib/readFailureBody'

type ReviewStatus = 'pending' | 'approved' | 'rejected' | 'needs-info' | 'cancelled'
type Decision = 'approved' | 'rejected' | 'needs-info'
type Filter = ReviewStatus | 'all'

interface HitlInputField {
  id: string
  title: string
  type: 'text' | 'number' | 'date' | 'time' | 'choiceset'
  placeholder?: string
  isRequired?: boolean
  items?: string[]
  isMultiSelect?: boolean
}

interface ReviewRequest {
  id: string
  title: string
  message: string
  assignedTo: string | null
  inputs: HitlInputField[]
  metadata: Record<string, unknown>
  status: ReviewStatus
  createdAt: string
  respondedAt: string | null
  respondedBy: string | null
  responseText: string | null
  response: Record<string, unknown> | null
}

interface ConnectorRisk {
  name?: string
  displayName?: string
  risk?: string
  reason?: string
}

const FILTERS: Array<{ id: Filter; label: string }> = [
  { id: 'pending', label: 'Pending' },
  { id: 'approved', label: 'Approved' },
  { id: 'rejected', label: 'Rejected' },
  { id: 'needs-info', label: 'Needs info' },
  { id: 'all', label: 'All' },
]

function getString(metadata: Record<string, unknown>, key: string) {
  const value = metadata[key]
  return typeof value === 'string' ? value : null
}

function getConnectors(metadata: Record<string, unknown>): ConnectorRisk[] {
  const value = metadata.connectors
  if (!Array.isArray(value)) return []
  return value.filter((item): item is ConnectorRisk => typeof item === 'object' && item !== null)
}

function formatDate(value: string | null) {
  return formatAbsoluteDateTime(value)
}

function statusClasses(status: ReviewStatus) {
  switch (status) {
    case 'approved':
      return 'bg-(--portal-standard-success-bg) text-(--portal-standard-success-text) border-(--portal-standard-success-text)/30'
    case 'rejected':
      return 'bg-(--portal-standard-danger-bg) text-(--portal-standard-danger-text) border-(--portal-standard-danger-text)/30'
    case 'needs-info':
      return 'bg-(--portal-standard-warning-bg) text-(--portal-standard-warning-text) border-(--portal-standard-warning-text)/30'
    case 'cancelled':
      return 'bg-(--portal-standard-surface) text-(--portal-standard-muted) border-(--portal-standard-border)'
    default:
      return 'bg-(--portal-standard-info-bg) text-(--portal-standard-info-text) border-(--portal-standard-info-text)/30'
  }
}

function StatusPill({ status }: { status: ReviewStatus }) {
  const label = status === 'needs-info' ? 'Needs info' : status.charAt(0).toUpperCase() + status.slice(1)
  return (
    <span className={`inline-flex items-center rounded-full border px-2.5 py-1 text-xs font-medium ${statusClasses(status)}`}>
      {label}
    </span>
  )
}

export default function HumanReviewQueueClient() {
  const [requests, setRequests] = useState<ReviewRequest[]>([])
  const [filter, setFilter] = useState<Filter>('pending')
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  // Why the queue could not load, from the server's own flags and codes (never guessed from the status).
  const [access, setAccess] = useState<AccessState | null>(null)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [decision, setDecision] = useState<Decision>('approved')
  const [responseText, setResponseText] = useState('')
  const [submittingId, setSubmittingId] = useState<string | null>(null)

  const loadRequests = useCallback(async () => {
    setLoading(true)
    setError(null)
    setAccess(null)
    try {
      const response = await fetch('/api/hitl/requests')
      if (!response.ok) {
        const body = await readFailureBody(response)
        const state = resolveAccessState({ status: response.status, body }, { subject: 'human review requests', canRetry: true })
        setAccess(state)
        throw new Error(typeof body.error === 'string' && body.error ? body.error : `HTTP ${response.status}`)
      }

      const data = (await response.json()) as { requests?: ReviewRequest[] }
      setRequests(data.requests ?? [])
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load human review requests')
      setRequests([])
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void loadRequests()
  }, [loadRequests])

  // Counts and filtering use the full list so each tab shows its true total.
  const counts = useMemo(() => {
    return requests.reduce(
      (acc, request) => {
        acc[request.status] += 1
        acc.all += 1
        return acc
      },
      { pending: 0, approved: 0, rejected: 0, 'needs-info': 0, cancelled: 0, all: 0 } as Record<Filter | 'cancelled', number>,
    )
  }, [requests])

  const visibleRequests = useMemo(
    () => (filter === 'all' ? requests : requests.filter((request) => request.status === filter)),
    [requests, filter],
  )

  const beginResponse = (request: ReviewRequest, nextDecision: Decision) => {
    setSelectedId(request.id)
    setDecision(nextDecision)
    setResponseText(
      nextDecision === 'approved'
        ? 'Approved for this connector-risk review.'
        : nextDecision === 'rejected'
          ? 'Rejected. The connector risk requires remediation before continuing.'
          : 'More information is required before this workflow can continue.',
    )
  }

  const submitResponse = async (request: ReviewRequest) => {
    setSubmittingId(request.id)
    setError(null)
    try {
      const response = await fetch(`/api/hitl/requests/${encodeURIComponent(request.id)}/respond`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          decision,
          responseText,
          response: {
            title: request.title,
            agentName: getString(request.metadata, 'agentName'),
            environmentName: getString(request.metadata, 'environmentName'),
          },
        }),
      })

      if (!response.ok) {
        const body = await response.json().catch(() => ({}))
        throw new Error(body?.error ?? `HTTP ${response.status}`)
      }

      setSelectedId(null)
      setResponseText('')
      await loadRequests()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to submit response')
    } finally {
      setSubmittingId(null)
    }
  }

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Power Platform"
        title="Human review requests"
        description="Central queue for Copilot Studio connector-risk reviews created by human-in-the-loop custom connector actions."
        icon={ShieldExclamationIcon}
        accent="amber"
        onRefresh={loadRequests}
        refreshing={loading}
        className="mb-0"
      />

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
        <div className="portal-card rounded-xl border p-4">
          <div className="flex items-center justify-between gap-3">
            <div>
              <p className="text-sm text-(--portal-standard-muted)">Pending</p>
              <p className="mt-1 text-2xl font-bold text-(--portal-standard-text)">{counts.pending}</p>
            </div>
            <ClockIcon className="h-8 w-8 text-(--portal-standard-info-text)" />
          </div>
        </div>
        <div className="portal-card rounded-xl border p-4">
          <div className="flex items-center justify-between gap-3">
            <div>
              <p className="text-sm text-(--portal-standard-muted)">Completed</p>
              <p className="mt-1 text-2xl font-bold text-(--portal-standard-text)">
                {counts.approved + counts.rejected + counts['needs-info']}
              </p>
            </div>
            <CheckCircleIcon className="h-8 w-8 text-(--portal-standard-success-text)" />
          </div>
        </div>
        <div className="portal-card rounded-xl border p-4">
          <div className="flex items-center justify-between gap-3">
            <div>
              <p className="text-sm text-(--portal-standard-muted)">Cancelled</p>
              <p className="mt-1 text-2xl font-bold text-(--portal-standard-text)">{counts.cancelled}</p>
            </div>
            <NoSymbolIcon className="h-8 w-8 text-(--portal-standard-muted)" />
          </div>
        </div>
      </div>

      <div className="portal-card rounded-xl border p-2">
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
          {FILTERS.map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => setFilter(item.id)}
              aria-pressed={filter === item.id}
              className={`rounded-lg px-3 py-2 text-sm font-medium transition ${
                filter === item.id
                  ? 'bg-(--portal-standard-action) text-white shadow-sm'
                  : 'text-(--portal-standard-muted) hover:bg-(--portal-standard-border)/30'
              }`}
            >
              {item.label}
              {!loading && !error ? ` (${counts[item.id]})` : ''}
            </button>
          ))}
        </div>
      </div>

      {error && access && <AccessStateNotice state={access} onRetry={() => void loadRequests()} />}
      {error && !access && (
        <div role="alert" className="rounded-xl border border-(--portal-standard-danger-text)/30 bg-(--portal-standard-danger-bg) p-4 text-sm text-(--portal-standard-danger-text)">
          {error}
        </div>
      )}

      {loading && (
        <div role="status" className="portal-card rounded-xl border p-10 text-center text-(--portal-standard-muted)">
          <ArrowPathIcon className="mx-auto mb-3 h-8 w-8 animate-spin text-(--portal-standard-info-text)" aria-hidden="true" />
          Loading human review requests…
        </div>
      )}

      {!loading && !error && visibleRequests.length === 0 && (
        <div className="portal-card rounded-xl border p-10 text-center">
          <QuestionMarkCircleIcon className="mx-auto h-10 w-10 text-(--portal-standard-muted)" aria-hidden="true" />
          {requests.length === 0 ? (
            <>
              <h2 className="mt-3 text-lg font-semibold text-(--portal-standard-text)">No review requests</h2>
              <p className="mx-auto mt-2 max-w-2xl text-sm leading-6 text-(--portal-standard-muted)">
                Add the Portal 360 human-in-the-loop custom connector action to a Copilot Studio workflow and point it at the HITL subscription endpoint to populate this queue.
              </p>
            </>
          ) : (
            <>
              <h2 className="mt-3 text-lg font-semibold text-(--portal-standard-text)">
                No {filter === 'needs-info' ? 'needs info' : filter} requests
              </h2>
              <p className="mx-auto mt-2 max-w-2xl text-sm leading-6 text-(--portal-standard-muted)">
                Choose another tab to see the other {requests.length} request{requests.length === 1 ? '' : 's'}.
              </p>
            </>
          )}
        </div>
      )}

      <div className="space-y-4">
        {!loading && visibleRequests.map((request) => {
          const agentName = getString(request.metadata, 'agentName')
          const environmentName = getString(request.metadata, 'environmentName')
          const riskLevel = getString(request.metadata, 'riskLevel')
          const connectors = getConnectors(request.metadata)
          const isSelected = selectedId === request.id
          const isSubmitting = submittingId === request.id

          return (
            <article key={request.id} className="portal-card rounded-xl border p-5">
              <div className="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <StatusPill status={request.status} />
                    {riskLevel && (
                      <span className="inline-flex items-center rounded-full border border-(--portal-standard-warning-text)/30 bg-(--portal-standard-warning-bg) px-2.5 py-1 text-xs font-medium text-(--portal-standard-warning-text)">
                        {riskLevel} risk
                      </span>
                    )}
                  </div>
                  <h2 className="mt-3 text-lg font-semibold text-(--portal-standard-text)">{request.title}</h2>
                  {request.message && (
                    <p className="mt-2 text-sm leading-6 text-(--portal-standard-muted)">{request.message}</p>
                  )}
                </div>
                <div className="text-left text-xs text-(--portal-standard-muted) lg:text-right">
                  <div>Created {formatDate(request.createdAt)}</div>
                  {request.respondedAt && <div>Responded {formatDate(request.respondedAt)}</div>}
                  {request.assignedTo && <div>Assigned to {request.assignedTo}</div>}
                </div>
              </div>

              <div className="mt-4 grid grid-cols-1 gap-3 md:grid-cols-3">
                <div className="rounded-lg border border-(--portal-standard-border)/70 p-3">
                  <p className="text-xs font-medium uppercase tracking-wide text-(--portal-standard-muted)">Agent</p>
                  <p className="mt-1 truncate text-sm font-medium text-(--portal-standard-text)">{agentName ?? 'Not provided'}</p>
                </div>
                <div className="rounded-lg border border-(--portal-standard-border)/70 p-3">
                  <p className="text-xs font-medium uppercase tracking-wide text-(--portal-standard-muted)">Environment</p>
                  <p className="mt-1 truncate text-sm font-medium text-(--portal-standard-text)">{environmentName ?? 'Not provided'}</p>
                </div>
                <div className="rounded-lg border border-(--portal-standard-border)/70 p-3">
                  <p className="text-xs font-medium uppercase tracking-wide text-(--portal-standard-muted)">Request ID</p>
                  <p className="mt-1 truncate font-mono text-xs text-(--portal-standard-text)">{request.id}</p>
                </div>
              </div>

              {connectors.length > 0 && (
                <div className="mt-4 overflow-hidden rounded-lg border border-(--portal-standard-border)/70">
                  <div className="bg-(--portal-standard-surface) px-3 py-2 text-xs font-medium uppercase tracking-wide text-(--portal-standard-muted)">
                    Connectors under review
                  </div>
                  <div className="divide-y divide-(--portal-standard-border)">
                    {connectors.map((connector, index) => (
                      <div key={`${connector.name ?? connector.displayName ?? 'connector'}-${index}`} className="grid grid-cols-1 gap-2 px-3 py-3 text-sm md:grid-cols-[1fr_auto_2fr]">
                        <span className="font-medium text-(--portal-standard-text)">{connector.displayName ?? connector.name ?? 'Unknown connector'}</span>
                        <span className="text-(--portal-standard-muted)">{connector.risk ?? 'Unclassified'}</span>
                        <span className="text-(--portal-standard-muted)">{connector.reason ?? 'No reason supplied'}</span>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {request.status === 'pending' && !isSelected && (
                <div className="mt-4 flex flex-wrap gap-2">
                  <button type="button" onClick={() => beginResponse(request, 'approved')} className="portal-btn portal-btn-success">
                    <CheckCircleIcon className="h-4 w-4" aria-hidden="true" />
                    Approve
                  </button>
                  <button type="button" onClick={() => beginResponse(request, 'rejected')} className="portal-btn portal-btn-danger">
                    <ExclamationTriangleIcon className="h-4 w-4" aria-hidden="true" />
                    Reject
                  </button>
                  <button type="button" onClick={() => beginResponse(request, 'needs-info')} className="portal-btn portal-btn-secondary">
                    <QuestionMarkCircleIcon className="h-4 w-4" aria-hidden="true" />
                    Needs info
                  </button>
                </div>
              )}

              {isSelected && (
                <div className="mt-4 rounded-lg border border-(--portal-standard-info-text)/30 bg-(--portal-standard-info-bg)/70 p-4">
                  <div className="grid grid-cols-1 gap-3 md:grid-cols-[14rem_1fr]">
                    <label className="text-sm font-medium text-(--portal-standard-text)" htmlFor={`decision-${request.id}`}>Decision</label>
                    <select
                      id={`decision-${request.id}`}
                      value={decision}
                      onChange={(event) => setDecision(event.target.value as Decision)}
                      className="rounded-lg border border-(--portal-standard-border) bg-(--portal-standard-panel) px-3 py-2 text-sm text-(--portal-standard-text) focus:outline-none focus:ring-2 focus:ring-(--portal-standard-focus)"
                    >
                      <option value="approved">Approve</option>
                      <option value="rejected">Reject</option>
                      <option value="needs-info">Needs info</option>
                    </select>
                    <label className="text-sm font-medium text-(--portal-standard-text)" htmlFor={`response-${request.id}`}>Response</label>
                    <textarea
                      id={`response-${request.id}`}
                      value={responseText}
                      onChange={(event) => setResponseText(event.target.value)}
                      rows={4}
                      className="rounded-lg border border-(--portal-standard-border) bg-(--portal-standard-panel) px-3 py-2 text-sm text-(--portal-standard-text) focus:outline-none focus:ring-2 focus:ring-(--portal-standard-focus)"
                    />
                  </div>
                  <div className="mt-4 flex flex-wrap justify-end gap-2">
                    <button type="button" onClick={() => setSelectedId(null)} className="portal-btn portal-btn-secondary">
                      Cancel
                    </button>
                    <button
                      type="button"
                      onClick={() => void submitResponse(request)}
                      disabled={isSubmitting || responseText.trim().length === 0}
                      className="portal-btn portal-btn-primary"
                    >
                      <PaperAirplaneIcon className="h-4 w-4" aria-hidden="true" />
                      {isSubmitting ? 'Submitting…' : 'Submit response'}
                    </button>
                  </div>
                </div>
              )}

              {request.responseText && request.status !== 'pending' && (
                <div className="mt-4 rounded-lg border border-(--portal-standard-border)/70 bg-(--portal-standard-surface) p-3 text-sm text-(--portal-standard-text)">
                  <p className="font-medium text-(--portal-standard-text)">Response</p>
                  <p className="mt-1 leading-6">{request.responseText}</p>
                  {request.respondedBy && <p className="mt-2 text-xs text-(--portal-standard-muted)">By {request.respondedBy}</p>}
                </div>
              )}
            </article>
          )
        })}
      </div>
    </div>
  )
}