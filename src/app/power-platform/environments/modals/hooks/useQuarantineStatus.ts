import { useState, useEffect, useRef } from 'react'
import type { Bot, QuarantineStatus, ConsentBypassStatus } from '../types/botTypes'
import { useConfirm } from '@/components/ui/use-confirm'
import { classifyAuthFailure, recoverPortalSession } from '@/lib/clientAuthRecovery'

type QuarantineStatuses = Record<string, QuarantineStatus>
type ConsentBypassStatuses = Record<string, ConsentBypassStatus>

interface UseQuarantineStatusResult {
  quarantineStatuses: QuarantineStatuses
  quarantineActionLoading: string | null
  quarantineError: string | null
  quarantineSuccess: string | null
  consentBypassStatuses: ConsentBypassStatuses
  consentBypassActionLoading: string | null
  handleQuarantineAction: (botId: string, quarantine: boolean) => Promise<void>
  handleConsentBypassAction: (botId: string, adminConsentBypass: boolean) => Promise<void>
}

export function useQuarantineStatus(
  bots: Bot[],
  isOpen: boolean,
  environmentId: string | undefined,
  selectedBotId: string | null,
): UseQuarantineStatusResult {
  const [quarantineStatuses, setQuarantineStatuses] = useState<QuarantineStatuses>({})
  const [quarantineActionLoading, setQuarantineActionLoading] = useState<string | null>(null)
  const [quarantineError, setQuarantineError] = useState<string | null>(null)
  const [quarantineSuccess, setQuarantineSuccess] = useState<string | null>(null)
  const [consentBypassStatuses, setConsentBypassStatuses] = useState<ConsentBypassStatuses>({})
  const [consentBypassActionLoading, setConsentBypassActionLoading] = useState<string | null>(null)
  const confirm = useConfirm()

  // Tracks which bot IDs have already been fetched — kept in a ref so the
  // quarantine effect doesn't include quarantineStatuses in its deps.
  const fetchedBotIds = useRef<Set<string>>(new Set())
  const fetchedConsentBypassBotIds = useRef<Set<string>>(new Set())

  // Batch-fetch quarantine status for ALL bots when the modal first opens.
  useEffect(() => {
    if (!isOpen || !environmentId || !bots || bots.length === 0) return

    const botIds = bots.map((b) => b.botid).filter(Boolean) as string[]
    if (botIds.length === 0) return

    fetchedBotIds.current = new Set()
    setQuarantineStatuses({})

    let cancelled = false

    const fetchOne = async (botId: string): Promise<void> => {
      if (cancelled) return
      fetchedBotIds.current.add(botId)
      setQuarantineStatuses((prev) => ({ ...prev, [botId]: { isQuarantined: false, loading: true } }))
      try {
        const res = await fetch(
          `/api/power-platform/bots/quarantine-status?botId=${encodeURIComponent(botId)}&environmentId=${encodeURIComponent(environmentId)}`,
        )
        if (cancelled) return
        const data = await res.json().catch(() => null)
        const known = res.ok && typeof data?.isQuarantined === 'boolean' && data?.quarantineStatusUnavailable !== true
        setQuarantineStatuses((prev) => ({
          ...prev,
          [botId]: { isQuarantined: known ? data.isQuarantined : false, loading: false, unknown: !known },
        }))
      } catch {
        if (!cancelled) {
          setQuarantineStatuses((prev) => ({ ...prev, [botId]: { isQuarantined: false, loading: false, unknown: true } }))
        }
      }
    }

    const runBatch = async () => {
      const CONCURRENCY = 5
      for (let i = 0; i < botIds.length; i += CONCURRENCY) {
        if (cancelled) break
        await Promise.all(botIds.slice(i, i + CONCURRENCY).map(fetchOne))
      }
    }

    runBatch()
    return () => { cancelled = true }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen, environmentId, bots])

  // Fetch quarantine status for the selected bot if not already fetched.
  useEffect(() => {
    if (!selectedBotId || !environmentId) return
    if (fetchedBotIds.current.has(selectedBotId)) return
    fetchedBotIds.current.add(selectedBotId)

    setQuarantineStatuses((prev) => ({
      ...prev,
      [selectedBotId]: { isQuarantined: false, loading: true },
    }))

    const abortController = new AbortController()

    const fetchStatus = async () => {
      try {
        const response = await fetch(
          `/api/power-platform/bots/quarantine-status?botId=${encodeURIComponent(selectedBotId)}&environmentId=${encodeURIComponent(environmentId)}`,
          { signal: abortController.signal },
        )
        const data = await response.json().catch(() => null)

        if (!response.ok) {
          if (classifyAuthFailure(response.status, data, 'quarantine status')?.kind === 'session') {
            recoverPortalSession()
            return
          }
          setQuarantineStatuses((prev) => ({
            ...prev,
            [selectedBotId]: { isQuarantined: false, loading: false, unknown: true },
          }))
          return
        }

        const known = typeof data?.isQuarantined === 'boolean' && data?.quarantineStatusUnavailable !== true
        setQuarantineStatuses((prev) => ({
          ...prev,
          [selectedBotId]: { isQuarantined: known ? data.isQuarantined : false, loading: false, unknown: !known },
        }))
      } catch (err: any) {
        if (err?.name === 'AbortError') return
        setQuarantineStatuses((prev) => ({
          ...prev,
          [selectedBotId]: { isQuarantined: false, loading: false, unknown: true },
        }))
      }
    }

    fetchStatus()
    return () => abortController.abort()
  }, [selectedBotId, environmentId])

  // Reset cached connector consent bypass state whenever the modal reopens or
  // the environment changes. Declared before the fetch effect below so that on a
  // render where both fire, the reset runs first and the fetch survives it.
  useEffect(() => {
    fetchedConsentBypassBotIds.current = new Set()
    setConsentBypassStatuses({})
  }, [isOpen, environmentId])

  // Read the current connector consent bypass value for the selected bot. This
  // is fetched per selected bot rather than batched across every bot, because
  // the setting is only surfaced on the detail panel and the upstream Power
  // Platform API is rate limited.
  useEffect(() => {
    if (!isOpen || !selectedBotId || !environmentId) return
    if (fetchedConsentBypassBotIds.current.has(selectedBotId)) return
    fetchedConsentBypassBotIds.current.add(selectedBotId)

    setConsentBypassStatuses((prev) => ({
      ...prev,
      [selectedBotId]: { adminConsentBypass: false, loading: true, unknown: false },
    }))

    const abortController = new AbortController()

    const fetchConsentBypass = async () => {
      try {
        const response = await fetch(
          '/api/power-platform/bots/connector-consent-bypass?environmentId=' +
            encodeURIComponent(environmentId) +
            '&botId=' +
            encodeURIComponent(selectedBotId),
          { signal: abortController.signal },
        )
        const data = await response.json().catch(() => null)

        if (!response.ok) {
          // Allow the bot to be re-read on the next selection instead of
          // caching a failure for the lifetime of the modal.
          fetchedConsentBypassBotIds.current.delete(selectedBotId)
          setConsentBypassStatuses((prev) => ({
            ...prev,
            [selectedBotId]: { adminConsentBypass: false, loading: false, unknown: true },
          }))
          return
        }

        setConsentBypassStatuses((prev) => ({
          ...prev,
          [selectedBotId]: {
            adminConsentBypass: data?.adminConsentBypass === true,
            loading: false,
            unknown: typeof data?.adminConsentBypass !== 'boolean',
          },
        }))
      } catch (err: any) {
        if (err?.name === 'AbortError') return
        fetchedConsentBypassBotIds.current.delete(selectedBotId)
        setConsentBypassStatuses((prev) => ({
          ...prev,
          [selectedBotId]: { adminConsentBypass: false, loading: false, unknown: true },
        }))
      }
    }

    fetchConsentBypass()
    return () => abortController.abort()
  }, [isOpen, selectedBotId, environmentId])

  const handleQuarantineAction = async (botId: string, quarantine: boolean) => {
    if (!environmentId) {
      setQuarantineError('Environment ID not available')
      return
    }

    const action = quarantine ? 'quarantine' : 'unquarantine'
    const confirmed = await confirm({
      title: `${quarantine ? 'Quarantine' : 'Unquarantine'} agent?`,
      description: `This will ${quarantine ? 'disable' : 'enable'} the agent.`,
      destructive: quarantine,
      confirmText: quarantine ? 'Quarantine' : 'Unquarantine',
    })
    if (!confirmed) return

    setQuarantineActionLoading(botId)
    setQuarantineError(null)
    setQuarantineSuccess(null)

    try {
      const response = await fetch('/api/power-platform/bots/quarantine', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ botId, environmentId, quarantine }),
      })

      const data = await response.json()

      if (!response.ok || data.success !== true || typeof data.isQuarantined !== 'boolean') {
        setQuarantineError(data.error || `Failed to ${action} agent`)
        return
      }

      setQuarantineStatuses((prev) => ({
        ...prev,
        [botId]: { isQuarantined: data.isQuarantined, loading: false },
      }))
      setQuarantineSuccess(`Agent ${action}d successfully`)
      setTimeout(() => setQuarantineSuccess(null), 3000)
    } catch (err) {
      setQuarantineError(
        `Failed to ${action} agent: ${err instanceof Error ? err.message : 'Unknown error'}`,
      )
    } finally {
      setQuarantineActionLoading(null)
    }
  }

  const handleConsentBypassAction = async (botId: string, adminConsentBypass: boolean) => {
    if (!environmentId) {
      setQuarantineError('Environment ID not available')
      return
    }

    // Enabling the bypass suppresses the end-user connector consent prompt, so
    // it is a security decision and gets the same confirmation gate quarantine has.
    const confirmed = await confirm({
      title: adminConsentBypass ? 'Bypass connector consent?' : 'Require connector consent?',
      description: adminConsentBypass
        ? 'Users will no longer be prompted to consent to the connectors this agent uses. The agent will be able to act against those connections on their behalf without an explicit prompt.'
        : 'Users will be prompted to consent to the connectors this agent uses before it can act on their behalf.',
      destructive: adminConsentBypass,
      confirmText: adminConsentBypass ? 'Bypass consent' : 'Require consent',
    })
    if (!confirmed) return

    setConsentBypassActionLoading(botId)
    setQuarantineError(null)
    setQuarantineSuccess(null)

    try {
      const response = await fetch(
        '/api/power-platform/bots/connector-consent-bypass?environmentId=' +
          encodeURIComponent(environmentId) +
          '&botId=' +
          encodeURIComponent(botId),
        {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ adminConsentBypass }),
        },
      )

      const data = await response.json().catch(() => null)
      if (!response.ok) {
        setQuarantineError(data?.error || 'Failed to update connector consent bypass')
        return
      }

      // Prefer the value echoed back by Power Platform over the requested one.
      const applied = typeof data?.adminConsentBypass === 'boolean' ? data.adminConsentBypass : adminConsentBypass
      setConsentBypassStatuses((prev) => ({
        ...prev,
        [botId]: { adminConsentBypass: applied, loading: false, unknown: false },
      }))
      setQuarantineSuccess(`Connector consent bypass ${applied ? 'enabled' : 'disabled'} successfully`)
      setTimeout(() => setQuarantineSuccess(null), 3000)
    } catch (err) {
      setQuarantineError(
        `Failed to update connector consent bypass: ${err instanceof Error ? err.message : 'Unknown error'}`,
      )
    } finally {
      setConsentBypassActionLoading(null)
    }
  }

  return {
    quarantineStatuses,
    quarantineActionLoading,
    quarantineError,
    quarantineSuccess,
    consentBypassStatuses,
    consentBypassActionLoading,
    handleQuarantineAction,
    handleConsentBypassAction,
  }
}
