'use client'

import { useEffect, useState } from 'react'

import { getClientCsrfToken } from '@/lib/clientCsrf'

import { creditFormatter, readError, type Agent } from '../governance'
import ReviewChangesDialog from './ReviewChangesDialog'

const initial = { limit: 1000, notificationThreshold: 80, notifyIfOverCapacity: true, stopIfOverCapacity: true }

export default function AgentLimitPanel({ agent, onDirtyChange, onSavingChange, onSaved }: {
  agent: Agent
  onDirtyChange: (dirty: boolean) => void
  onSavingChange: (saving: boolean) => void
  onSaved: () => void
}) {
  const [draft, setDraft] = useState(initial)
  const [saved, setSaved] = useState<typeof initial | null>(null)
  const [review, setReview] = useState<typeof initial | null>(null)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [status, setStatus] = useState<string | null>(null)
  const dirty = JSON.stringify(draft) !== JSON.stringify(saved ?? initial)

  useEffect(() => { onDirtyChange(dirty) }, [dirty, onDirtyChange])

  async function save() {
    if (!review || saving) return
    setSaving(true)
    onSavingChange(true)
    setError(null)
    setStatus(null)
    try {
      const csrfToken = await getClientCsrfToken()
      if (!csrfToken) throw new Error('Your security token is unavailable. Reload the page and try again.')
      const response = await fetch(
        `/api/power-platform/licensing/copilot-governance/thresholds/${encodeURIComponent(agent.environmentId)}/${encodeURIComponent(agent.botid)}`,
        { method: 'PUT', headers: { 'Content-Type': 'application/json', 'x-csrf-token': csrfToken }, body: JSON.stringify(review) }
      )
      if (!response.ok) throw new Error(await readError(response))
      setSaved(review)
      setStatus(`Monthly limit saved for ${agent.name}.`)
      onSaved()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Unable to save the agent limit.')
    } finally {
      setReview(null)
      setSaving(false)
      onSavingChange(false)
    }
  }

  return (
    <section className="portal-card min-w-0 rounded-xl border p-4 sm:p-6" aria-labelledby="agent-limits">
      <h3 id="agent-limits" className="text-lg font-semibold">Set a monthly limit</h3>
      <p className="mt-2 text-sm leading-6">{saved ? 'Your last saved settings are shown below.' : 'These are proposed settings, not the agent’s current configuration. Reported limits appear with consumption.'}</p>
      <form className="mt-5 space-y-5" onSubmit={(event) => { event.preventDefault(); setReview({ ...draft }) }}>
        <fieldset className="space-y-5" disabled={saving}>
          <legend className="sr-only">New monthly limit settings</legend>
          <label className="block text-sm font-medium">
            Monthly Copilot Credit limit
            <input className="portal-input mt-2 min-h-11 w-full px-3 py-2" name="limit" type="number" required
              min="0" max="1000000000" step="1" value={Number.isNaN(draft.limit) ? '' : draft.limit}
              onChange={(event) => setDraft({ ...draft, limit: event.target.valueAsNumber })} />
          </label>
          <label className="block text-sm font-medium">
            Notification threshold (%)
            <input className="portal-input mt-2 min-h-11 w-full px-3 py-2" name="notificationThreshold" type="number"
              required min="1" max="100" step="1" value={Number.isNaN(draft.notificationThreshold) ? '' : draft.notificationThreshold}
              onChange={(event) => setDraft({ ...draft, notificationThreshold: event.target.valueAsNumber })} />
          </label>
          <label className="portal-choice-row flex items-start gap-3 rounded-lg p-3 text-sm">
            <input className="mt-1 size-4 shrink-0" type="checkbox" checked={draft.notifyIfOverCapacity}
              onChange={(event) => setDraft({ ...draft, notifyIfOverCapacity: event.target.checked })} />
            Notify administrators when the threshold is reached
          </label>
          <label className="portal-choice-row flex items-start gap-3 rounded-lg p-3 text-sm">
            <input className="mt-1 size-4 shrink-0" type="checkbox" checked={draft.stopIfOverCapacity}
              onChange={(event) => setDraft({ ...draft, stopIfOverCapacity: event.target.checked })} />
            Stop usage when the agent reaches its limit
          </label>
        </fieldset>
        {error && <p className="text-sm" role="alert">{error}</p>}
        {status && <p className="text-sm" role="status">{status}</p>}
        <div className="space-y-3 border-t border-[var(--portal-standard-border)] pt-5">
          <p className="text-sm">{dirty ? 'Unsaved changes' : 'Only this agent is affected.'}</p>
          <div className="flex flex-wrap gap-2">
            <button type="submit" className="portal-btn portal-btn-primary" disabled={saving}>Review agent limit</button>
            <button type="button" className="portal-btn portal-btn-secondary" disabled={!dirty || saving}
              onClick={() => setDraft(saved ?? initial)}>Discard changes</button>
          </div>
        </div>
      </form>
      <ReviewChangesDialog open={review !== null} title="Review agent limit"
        description="This replaces the selected agent's monthly limit and notification settings. Enabling stop usage can interrupt the agent when it reaches its limit."
        saving={saving} onCancel={() => setReview(null)} onSave={() => void save()}>
        {review && <>
          <p className="font-semibold">{agent.name}</p>
          <p className="text-sm">{agent.environmentDisplayName}</p>
          <p className="break-all text-sm">Agent ID: {agent.botid} · Environment ID: {agent.environmentId}</p>
          <dl className="space-y-2 text-sm">
            <div><dt>Monthly limit</dt><dd className="font-semibold">{creditFormatter.format(review.limit)} credits</dd></div>
            <div><dt>Notification threshold</dt><dd className="font-semibold">{review.notificationThreshold}%</dd></div>
            <div><dt>Notify administrators</dt><dd className="font-semibold">{review.notifyIfOverCapacity ? 'On' : 'Off'}</dd></div>
            <div><dt>Stop at limit</dt><dd className="font-semibold">{review.stopIfOverCapacity ? 'On' : 'Off'}</dd></div>
          </dl>
        </>}
      </ReviewChangesDialog>
    </section>
  )
}
