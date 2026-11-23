'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { useConfirm } from '@/components/ui/use-confirm'

interface Props {
  botId: string
  environmentId: string
  agentName: string
  environmentName: string
  /** Adds the agent name to the control's accessible names for list views with many controls. */
  labelWithAgentName?: boolean
  /** Reports each provider-confirmed state so a parent can refresh stale inventory. */
  onStatusChange?: (isQuarantined: boolean) => void
}

interface QuarantineResponse {
  success?: boolean
  isQuarantined?: boolean
  quarantinedAt?: string | null
  quarantineStatusUnavailable?: boolean
  error?: string
}

export default function AgentQuarantineControl({
  botId, environmentId, agentName, environmentName, labelWithAgentName = false, onStatusChange,
}: Props) {
  const confirm = useConfirm()
  const statusCallback = useRef(onStatusChange)
  statusCallback.current = onStatusChange
  const [isQuarantined, setIsQuarantined] = useState<boolean | null>(null)
  const [quarantinedAt, setQuarantinedAt] = useState<string | null>(null)
  const [busy, setBusy] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState('Loading quarantine status...')
  const lifetime = useRef<AbortController | null>(null)
  const actionPending = useRef(false)
  const toggle = useRef<HTMLButtonElement>(null)
  const refresh = useRef<HTMLButtonElement>(null)
  const restoreFocus = useRef(false)

  const loadStatus = useCallback(async (signal: AbortSignal) => {
    setBusy(true)
    setError(null)
    setNotice('Loading quarantine status...')
    try {
      const response = await fetch(
        `/api/power-platform/bots/quarantine-status?botId=${encodeURIComponent(botId)}&environmentId=${encodeURIComponent(environmentId)}`,
        { cache: 'no-store', signal },
      )
      const data: QuarantineResponse = await response.json()
      if (signal.aborted) return
      if (!response.ok) throw new Error(data.error ?? 'Unable to load quarantine status.')
      if (data.quarantineStatusUnavailable) {
        setIsQuarantined(null)
        setNotice('Quarantine status is unavailable for this agent.')
        return
      }
      if (typeof data.isQuarantined !== 'boolean') throw new Error('Unable to confirm quarantine status.')
      setIsQuarantined(data.isQuarantined)
      setQuarantinedAt(data.quarantinedAt ?? null)
      setNotice(data.isQuarantined ? 'Quarantined: use of this agent is restricted.' : 'Not quarantined.')
      statusCallback.current?.(data.isQuarantined)
    } catch (err) {
      if (signal.aborted) return
      setIsQuarantined(null)
      setNotice('Quarantine status unknown.')
      setError(err instanceof Error ? err.message : 'Unable to load quarantine status.')
    } finally {
      if (!signal.aborted) setBusy(false)
    }
  }, [botId, environmentId])

  useEffect(() => {
    const controller = new AbortController()
    lifetime.current = controller
    void loadStatus(controller.signal)
    return () => controller.abort()
  }, [loadStatus])

  async function changeQuarantine() {
    const signal = lifetime.current?.signal
    if (!signal || signal.aborted || busy || actionPending.current || isQuarantined === null) return
    actionPending.current = true
    restoreFocus.current = true
    setBusy(true)
    const quarantine = !isQuarantined
    const confirmed = await confirm({
      title: `${quarantine ? 'Quarantine' : 'Unquarantine'} agent "${agentName}"?`,
      description: `Environment: ${environmentName || environmentId}. ${quarantine
        ? 'This restricts use of this agent across the environment.'
        : 'This removes the quarantine restriction from this agent.'}`,
      destructive: quarantine,
      confirmText: quarantine ? 'Quarantine' : 'Unquarantine',
    })
    if (signal.aborted) return
    if (!confirmed) {
      actionPending.current = false
      setBusy(false)
      return
    }

    setError(null)
    setNotice('Saving quarantine status...')
    try {
      const response = await fetch('/api/power-platform/bots/quarantine', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ botId, environmentId, quarantine }),
        signal,
      })
      const data: QuarantineResponse = await response.json()
      if (signal.aborted) return
      // Keep state separate from inventory metadata and other setting writes.
      // Even a failed confirmation can contain the provider's actual state.
      setIsQuarantined(typeof data.isQuarantined === 'boolean' ? data.isQuarantined : null)
      setQuarantinedAt(data.quarantinedAt ?? null)
      if (!response.ok || !data.success || data.isQuarantined !== quarantine) {
        setError(data.error ?? 'The requested quarantine state could not be confirmed. Refresh quarantine status before trying again.')
        setNotice('Quarantine change not confirmed.')
        return
      }
      setNotice(quarantine ? 'Quarantined: use of this agent is restricted.' : 'Not quarantined.')
      statusCallback.current?.(quarantine)
    } catch {
      if (signal.aborted) return
      setIsQuarantined(null)
      setNotice('Quarantine status unknown.')
      setError('The quarantine change could not be confirmed. Refresh quarantine status before trying again.')
    } finally {
      if (!signal.aborted) {
        actionPending.current = false
        setBusy(false)
      }
    }
  }

  // Restore the trigger after the shared confirmation dialog closes.
  useEffect(() => {
    if (!busy && restoreFocus.current) {
      restoreFocus.current = false
      if (toggle.current && !toggle.current.disabled) toggle.current.focus()
      else refresh.current?.focus()
    }
  }, [busy])

  return (
    <section aria-label={labelWithAgentName ? `Agent quarantine: ${agentName}` : 'Agent quarantine'} className="portal-strip rounded-xl border p-3 space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-sm font-medium">Quarantine</span>
        <button ref={toggle} type="button" role="switch" aria-label={labelWithAgentName ? `Quarantine ${agentName}` : 'Quarantine'}
          aria-checked={isQuarantined === true} disabled={busy || isQuarantined === null}
          onClick={() => void changeQuarantine()}
          className={`portal-btn ${isQuarantined ? 'portal-btn-danger' : 'portal-btn-secondary'} relative h-6 w-11 shrink-0 rounded-full disabled:opacity-50`}>
          <span aria-hidden="true" className={`absolute left-1 top-1 h-3.5 w-3.5 rounded-full bg-current transition-transform motion-reduce:transition-none ${isQuarantined ? 'translate-x-5' : ''}`} />
        </button>
        <span className="text-sm">{isQuarantined === null ? 'Unknown' : isQuarantined ? 'On' : 'Off'}</span>
        <button ref={refresh} type="button" className="portal-btn portal-btn-secondary" disabled={busy}
          onClick={() => {
            const signal = lifetime.current?.signal
            if (signal && !signal.aborted) void loadStatus(signal)
          }}>
          {labelWithAgentName ? <>Refresh<span className="sr-only"> quarantine status for {agentName}</span></> : 'Refresh quarantine status'}
        </button>
      </div>
      <p role="status" className="text-sm">{notice}</p>
      {isQuarantined && quarantinedAt && (
        <p className="text-sm">Quarantined on <time dateTime={quarantinedAt}>{quarantinedAt}</time>.</p>
      )}
      {error && <p role="alert" className="text-sm break-words">{error}</p>}
    </section>
  )
}
