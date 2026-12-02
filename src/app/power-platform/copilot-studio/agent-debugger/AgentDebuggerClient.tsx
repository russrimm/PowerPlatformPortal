'use client'

import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import { usePathname, useRouter, useSearchParams } from 'next/navigation'
import { BugAntIcon } from '@heroicons/react/24/outline'
import PageHeader from '@/app/components/PageHeader'
import { fetcher } from '@/lib/apiClient'
import { describeClientApiError } from '@/lib/clientApiError'
import type { DebugReport } from '@/lib/copilot-studio/debugger/types'
import { isValidDataverseUrl } from '@/lib/validators'
import DebugReportView, { type DebugTarget } from './components/DebugReportView'

interface AgentOption {
  botid: string
  name: string
  environmentId: string
  environmentDisplayName: string
  instanceUrl: string
}

interface TranscriptOption {
  id: string
  createdOn: string
  userMessages: number
  botMessages: number
  durationSeconds: number | null
  wasEscalated: boolean
  hasErrors?: boolean
}

const TIME_RANGES = [
  { value: '30m', label: 'Last 30 minutes', ms: 30 * 60_000 },
  { value: '1h', label: 'Last hour', ms: 60 * 60_000 },
  { value: '4h', label: 'Last 4 hours', ms: 4 * 60 * 60_000 },
  { value: '24h', label: 'Last 24 hours', ms: 24 * 60 * 60_000 },
  { value: '7d', label: 'Last 7 days', ms: 7 * 24 * 60 * 60_000 },
  { value: '30d', label: 'Last 30 days', ms: 30 * 24 * 60 * 60_000 },
] as const

type TimeRange = (typeof TIME_RANGES)[number]['value']

const RECENT_CONVERSATIONS = 50
const LOOKUP_DAYS = 30
const MAX_UPLOAD_BYTES = 10 * 1024 * 1024

interface LoadedReport {
  report: DebugReport
  target: DebugTarget | null
  uploadedActivities?: unknown[] | null
  sourceLabel?: string
}
const GUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

type LoadState<T> =
  | { status: 'idle' }
  | { status: 'loading' }
  | { status: 'error'; message: string }
  | { status: 'ready'; data: T }

function describeError(error: unknown, fallback: string): string {
  const status = (error as { status?: number })?.status
  const details = (error as { details?: unknown })?.details
  // The shared fetcher reports a consent gap as a 403. It is a tenant task, not a missing Dataverse role.
  const flags = error as { consentRequired?: boolean; interactionRequired?: boolean } | null
  if (flags?.consentRequired || flags?.interactionRequired) return describeClientApiError(error, 'Dataverse').message
  if (status === 403) return 'You do not have access to read this data in Dataverse.'
  if (status === 404) return 'That transcript was not found for this agent.'
  if (status === 413) return 'This conversation is too large to analyze.'
  if (status === 401) return 'Your session has expired. Sign in again to continue.'
  return typeof details === 'string' && details.length < 300 ? details : fallback
}

function formatOptionDate(iso: string): string {
  const date = new Date(iso)
  return Number.isNaN(date.getTime())
    ? iso
    : date.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })
}

function transcriptLabel(transcript: TranscriptOption): string {
  const duration =
    transcript.durationSeconds === null
      ? ''
      : transcript.durationSeconds < 60
        ? ` · ${transcript.durationSeconds}s`
        : ` · ${Math.round(transcript.durationSeconds / 60)} min`
  return `${formatOptionDate(transcript.createdOn)} · ${transcript.userMessages} user ${
    transcript.userMessages === 1 ? 'message' : 'messages'
  }${duration}${transcript.wasEscalated ? ' · escalated' : ''}`
}

export default function AgentDebuggerClient() {
  const searchParams = useSearchParams()
  const router = useRouter()
  const pathname = usePathname()
  const ids = { environment: useId(), agent: useId(), range: useId(), conversation: useId(), lookup: useId(), upload: useId(), errorsOnly: useId() }

  const linked = useMemo(() => {
    const instanceUrl = searchParams.get('instanceUrl') ?? ''
    const botId = searchParams.get('botId') ?? ''
    const transcriptId = searchParams.get('transcriptId') ?? ''
    return {
      instanceUrl: isValidDataverseUrl(instanceUrl) ? instanceUrl.replace(/\/+$/, '') : '',
      botId: GUID_RE.test(botId) ? botId : '',
      transcriptId: GUID_RE.test(transcriptId) ? transcriptId : '',
      environmentId: searchParams.get('environmentId') ?? '',
      agentName: searchParams.get('agentName') ?? '',
    }
  }, [searchParams])

  const [agents, setAgents] = useState<LoadState<AgentOption[]>>({ status: 'loading' })
  const [environmentId, setEnvironmentId] = useState(linked.environmentId)
  const [agent, setAgent] = useState<{ botId: string; instanceUrl: string; name: string }>({
    botId: linked.botId,
    instanceUrl: linked.botId ? linked.instanceUrl : '',
    name: linked.agentName,
  })
  const [range, setRange] = useState<TimeRange>('7d')
  const [transcripts, setTranscripts] = useState<LoadState<TranscriptOption[]>>({ status: 'idle' })
  const [transcriptId, setTranscriptId] = useState(linked.transcriptId)
  const [report, setReport] = useState<LoadState<LoadedReport>>({ status: 'idle' })
  const [errorsOnly, setErrorsOnly] = useState(false)
  const [lookupId, setLookupId] = useState('')
  const [lookup, setLookup] = useState<LoadState<string>>({ status: 'idle' })
  const [found, setFound] = useState<Array<{ transcriptId: string; createdOn?: string }>>([])
  const fileInput = useRef<HTMLInputElement | null>(null)
  const reportRequest = useRef<AbortController | null>(null)
  const [initialLink] = useState(linked)
  const selection = useRef({ environmentId, agentName: agent.name, botId: agent.botId, instanceUrl: agent.instanceUrl })
  const lookupRequest = useRef<AbortController | null>(null)
  useEffect(() => {
    selection.current = { environmentId, agentName: agent.name, botId: agent.botId, instanceUrl: agent.instanceUrl }
  }, [environmentId, agent.name, agent.botId, agent.instanceUrl])

  useEffect(() => {
    const controller = new AbortController()
    fetcher<{ agents?: AgentOption[] }>('/api/power-platform/copilot-studio/agents', { signal: controller.signal })
      .then((data) => {
        if (controller.signal.aborted) return
        setAgents({ status: 'ready', data: (data.agents ?? []).filter((item) => item.botid && item.instanceUrl) })
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) return
        setAgents({ status: 'error', message: describeError(error, 'Agents could not be loaded. Refresh the page to try again.') })
      })
    return () => controller.abort()
  }, [])

  const agentList = useMemo(() => (agents.status === 'ready' ? agents.data : []), [agents])

  // A deep-linked environment is resolved from the agent once the inventory arrives.
  useEffect(() => {
    if (environmentId || !agent.botId || agents.status !== 'ready') return
    const match = agents.data.find((item) => item.botid.toLowerCase() === agent.botId.toLowerCase())
    if (match) setEnvironmentId(match.environmentId)
  }, [agents, agent.botId, environmentId])

  const environments = useMemo(() => {
    const map = new Map<string, string>()
    for (const item of agentList) map.set(item.environmentId, item.environmentDisplayName || item.environmentId)
    if (environmentId && !map.has(environmentId)) map.set(environmentId, environmentId)
    return [...map.entries()].sort((a, b) => a[1].localeCompare(b[1]))
  }, [agentList, environmentId])

  const agentsInEnvironment = useMemo(() => {
    const list = agentList.filter((item) => item.environmentId === environmentId)
    if (agent.botId && !list.some((item) => item.botid.toLowerCase() === agent.botId.toLowerCase())) {
      list.unshift({
        botid: agent.botId,
        name: agent.name || 'Linked agent',
        environmentId,
        environmentDisplayName: environmentId,
        instanceUrl: agent.instanceUrl,
      })
    }
    return list.sort((a, b) => a.name.localeCompare(b.name))
  }, [agentList, environmentId, agent])

  useEffect(() => {
    if (!agent.botId || !agent.instanceUrl) {
      setTranscripts({ status: 'idle' })
      return
    }
    const controller = new AbortController()
    setTranscripts({ status: 'loading' })
    const windowMs = TIME_RANGES.find((item) => item.value === range)?.ms ?? TIME_RANGES[4].ms
    fetcher<{ transcripts?: TranscriptOption[] }>('/api/power-platform/dataverse/transcripts', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: controller.signal,
      body: JSON.stringify({
        instanceUrl: agent.instanceUrl,
        botId: agent.botId,
        top: RECENT_CONVERSATIONS,
        startDate: new Date(Date.now() - windowMs).toISOString(),
        endDate: new Date().toISOString(),
      }),
    })
      .then((data) => {
        if (!controller.signal.aborted) setTranscripts({ status: 'ready', data: data.transcripts ?? [] })
      })
      .catch((error: unknown) => {
        if (!controller.signal.aborted) {
          setTranscripts({ status: 'error', message: describeError(error, 'Conversations could not be loaded. Try another time range.') })
        }
      })
    return () => controller.abort()
  }, [agent.botId, agent.instanceUrl, range])

  const resetReport = () => {
    reportRequest.current?.abort()
    reportRequest.current = null
    setReport({ status: 'idle' })
  }

  const analyze = useCallback(
    async (target: { instanceUrl: string; botId: string; transcriptId: string }, updateUrl: boolean) => {
      reportRequest.current?.abort()
      const controller = new AbortController()
      reportRequest.current = controller
      setReport({ status: 'loading' })
      const { environmentId: currentEnvironmentId, agentName } = selection.current
      if (updateUrl) {
        const params = new URLSearchParams({ instanceUrl: target.instanceUrl, botId: target.botId, transcriptId: target.transcriptId })
        if (currentEnvironmentId) params.set('environmentId', currentEnvironmentId)
        if (agentName) params.set('agentName', agentName)
        router.replace(`${pathname}?${params.toString()}`, { scroll: false })
      }
      try {
        const data = await fetcher<DebugReport>('/api/power-platform/copilot-studio/debugger', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          signal: controller.signal,
          body: JSON.stringify({ ...target, ...(currentEnvironmentId ? { environmentId: currentEnvironmentId } : {}) }),
        })
        if (controller.signal.aborted) return
        setReport({ status: 'ready', data: { report: data, target } })
      } catch (error) {
        if (controller.signal.aborted) return
        setReport({ status: 'error', message: describeError(error, 'The debug report could not be built. Try again.') })
      } finally {
        if (reportRequest.current === controller) reportRequest.current = null
      }
    },
    [pathname, router],
  )

  // Runs once per mount for a deep link. The cleanup aborts the request so a
  // development Strict Mode remount, or leaving the page, never leaves a stale
  // request able to overwrite newer state.
  useEffect(() => {
    if (!initialLink.instanceUrl || !initialLink.botId || !initialLink.transcriptId) return
    void analyze({ instanceUrl: initialLink.instanceUrl, botId: initialLink.botId, transcriptId: initialLink.transcriptId }, false)
    return () => reportRequest.current?.abort()
  }, [analyze, initialLink])

  useEffect(() => () => {
    reportRequest.current?.abort()
    lookupRequest.current?.abort()
  }, [])

  // Scope changes cancel an in-flight lookup so its result cannot land under another agent.
  useEffect(() => {
    lookupRequest.current?.abort()
    lookupRequest.current = null
    setLookup((current) => (current.status === 'loading' ? { status: 'idle' } : current))
  }, [agent.botId, agent.instanceUrl])

  const findConversation = async () => {
    const id = lookupId.trim()
    const scope = { botId: agent.botId, instanceUrl: agent.instanceUrl }
    if (!id || !scope.botId || !scope.instanceUrl) return
    lookupRequest.current?.abort()
    const controller = new AbortController()
    lookupRequest.current = controller
    setLookup({ status: 'loading' })
    try {
      const data = await fetcher<{ matches: Array<{ transcriptId: string; createdOn?: string }>; capped: boolean; matchedBy: string }>(
        '/api/power-platform/copilot-studio/debugger/lookup',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          signal: controller.signal,
          body: JSON.stringify({ instanceUrl: scope.instanceUrl, botId: scope.botId, id, days: LOOKUP_DAYS }),
        },
      )
      const current = selection.current
      if (controller.signal.aborted || current.botId !== scope.botId || current.instanceUrl !== scope.instanceUrl) return
      if (data.matches.length === 0) {
        setLookup({
          status: 'error',
          message: `No transcript for this agent matches that ID in the last ${LOOKUP_DAYS} days.${
            data.capped ? ' The search stopped at its row limit, so check the ID and try again.' : ''
          }`,
        })
        return
      }
      setFound(data.matches)
      setTranscriptId(data.matches[0].transcriptId)
      resetReport()
      setLookup({
        status: 'ready',
        data: data.matches.length === 1
          ? 'Found 1 transcript. It is selected in Conversation; select Analyze.'
          : `Found ${data.matches.length} transcripts for that conversation. The newest is selected; select Analyze.`,
      })
    } catch (error) {
      if (controller.signal.aborted) return
      setLookup({ status: 'error', message: describeError(error, 'The lookup failed. Try again.') })
    } finally {
      if (lookupRequest.current === controller) lookupRequest.current = null
    }
  }

  const analyzeFile = async (file: File) => {
    const lower = file.name.toLowerCase()
    const contentType = lower.endsWith('.zip') ? 'application/zip' : lower.endsWith('.json') ? 'application/json' : null
    if (!contentType) {
      setReport({ status: 'error', message: 'Choose a snapshot .zip or a transcript .json file.' })
      return
    }
    if (file.size > MAX_UPLOAD_BYTES) {
      setReport({ status: 'error', message: 'The file is larger than the 10 MB limit.' })
      return
    }
    reportRequest.current?.abort()
    const controller = new AbortController()
    reportRequest.current = controller
    setReport({ status: 'loading' })
    // A file is not addressable by URL, so drop any deep link that no longer describes the view.
    router.replace(pathname, { scroll: false })
    try {
      const data = await fetcher<{ report: DebugReport; activities: unknown[] | null }>(
        '/api/power-platform/copilot-studio/debugger/snapshot',
        { method: 'POST', headers: { 'Content-Type': contentType }, body: file, signal: controller.signal },
      )
      if (controller.signal.aborted) return
      setReport({
        status: 'ready',
        data: { report: data.report, target: null, uploadedActivities: data.activities, sourceLabel: `Uploaded file: ${file.name}` },
      })
    } catch (error) {
      if (controller.signal.aborted) return
      setReport({ status: 'error', message: describeError(error, 'The file could not be analyzed.') })
    } finally {
      if (reportRequest.current === controller) reportRequest.current = null
    }
  }

  const loadedOptions = transcripts.status === 'ready' ? transcripts.data : []
  const transcriptOptions = errorsOnly ? loadedOptions.filter((item) => item.hasErrors) : loadedOptions
  const extraOptions = [
    ...found.filter((item) => !transcriptOptions.some((option) => option.id === item.transcriptId)),
    ...(transcriptId &&
    !transcriptOptions.some((option) => option.id === transcriptId) &&
    !found.some((item) => item.transcriptId === transcriptId)
      ? [{ transcriptId, createdOn: undefined }]
      : []),
  ]
  const canAnalyze = !!agent.botId && !!agent.instanceUrl && GUID_RE.test(transcriptId) && report.status !== 'loading'

  return (
    <div className="space-y-6">
      <PageHeader
        className="mb-0!"
        eyebrow="Copilot Studio"
        title="Agent Debugger"
        icon={BugAntIcon}
        accent="teal"
        description="Break one Copilot Studio conversation into turns and timed steps. See what the agent planned, which tools and knowledge it used, what each step received and returned, and where it was slow or failed."
      />

      <form
        className="portal-card space-y-3 rounded-xl border p-4"
        aria-label="Choose a conversation"
        onSubmit={(event) => {
          event.preventDefault()
          if (canAnalyze) void analyze({ instanceUrl: agent.instanceUrl, botId: agent.botId, transcriptId }, true)
        }}
      >
        <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-4">
          <div className="space-y-1">
            <label htmlFor={ids.environment} className="text-sm font-medium">Environment</label>
            <select
              id={ids.environment}
              className="portal-input w-full"
              value={environmentId}
              disabled={agents.status === 'loading' && environments.length === 0}
              onChange={(event) => {
                setEnvironmentId(event.target.value)
                setAgent({ botId: '', instanceUrl: '', name: '' })
                setTranscriptId('')
                setFound([])
                setLookup({ status: 'idle' })
                resetReport()
              }}
            >
              <option value="">{agents.status === 'loading' ? 'Loading environments…' : 'Select an environment'}</option>
              {environments.map(([id, name]) => (
                <option key={id} value={id}>{name}</option>
              ))}
            </select>
          </div>

          <div className="space-y-1">
            <label htmlFor={ids.agent} className="text-sm font-medium">Agent</label>
            <select
              id={ids.agent}
              className="portal-input w-full"
              value={agent.botId}
              disabled={!environmentId}
              onChange={(event) => {
                const match = agentsInEnvironment.find((item) => item.botid === event.target.value)
                setAgent(match ? { botId: match.botid, instanceUrl: match.instanceUrl, name: match.name } : { botId: '', instanceUrl: '', name: '' })
                setTranscriptId('')
                setFound([])
                setLookup({ status: 'idle' })
                resetReport()
              }}
            >
              <option value="">{environmentId ? 'Select an agent' : 'Select an environment first'}</option>
              {agentsInEnvironment.map((item) => (
                <option key={item.botid} value={item.botid}>{item.name}</option>
              ))}
            </select>
          </div>

          <div className="space-y-1">
            <label htmlFor={ids.range} className="text-sm font-medium">Time range</label>
            <select
              id={ids.range}
              className="portal-input w-full"
              value={range}
              onChange={(event) => setRange(event.target.value as TimeRange)}
            >
              {TIME_RANGES.map((item) => (
                <option key={item.value} value={item.value}>{item.label}</option>
              ))}
            </select>
          </div>

          <div className="space-y-1">
            <label htmlFor={ids.conversation} className="text-sm font-medium">Conversation</label>
            <select
              id={ids.conversation}
              className="portal-input w-full"
              value={transcriptId}
              disabled={!agent.botId}
              onChange={(event) => {
                setTranscriptId(event.target.value)
                resetReport()
              }}
            >
              <option value="">
                {transcripts.status === 'loading'
                  ? 'Loading conversations…'
                  : transcripts.status === 'ready' && transcriptOptions.length === 0 && extraOptions.length === 0
                    ? errorsOnly ? 'No conversations with errors in this range' : 'No conversations in this time range'
                    : 'Select a conversation'}
              </option>
              {extraOptions.map((item) => (
                <option key={item.transcriptId} value={item.transcriptId}>
                  {item.createdOn ? `Found by ID · ${formatOptionDate(item.createdOn)}` : `Linked transcript ${item.transcriptId.slice(0, 8)}…`}
                </option>
              ))}
              {transcriptOptions.map((item) => (
                <option key={item.id} value={item.id}>{transcriptLabel(item)}{item.hasErrors ? ' · has errors' : ''}</option>
              ))}
            </select>
          </div>
        </div>

        <div className="flex flex-wrap items-end gap-4">
          <div className="flex items-center gap-2">
            <input
              id={ids.errorsOnly}
              type="checkbox"
              className="h-4 w-4"
              checked={errorsOnly}
              disabled={!agent.botId}
              onChange={(event) => setErrorsOnly(event.target.checked)}
            />
            <label htmlFor={ids.errorsOnly} className="text-sm">Error conversations only</label>
          </div>
          <div className="flex min-w-0 flex-1 flex-wrap items-end gap-2">
            <div className="min-w-[16rem] flex-1 space-y-1">
              <label htmlFor={ids.lookup} className="text-sm font-medium">Find by transcript ID or conversation ID</label>
              <input
                id={ids.lookup}
                className="portal-input w-full font-mono"
                value={lookupId}
                maxLength={200}
                autoComplete="off"
                spellCheck={false}
                disabled={!agent.botId}
                onChange={(event) => setLookupId(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') {
                    event.preventDefault()
                    void findConversation()
                  }
                }}
              />
            </div>
            <button
              type="button"
              className="portal-btn portal-btn-secondary"
              disabled={!agent.botId || !lookupId.trim() || lookup.status === 'loading'}
              onClick={() => void findConversation()}
            >
              {lookup.status === 'loading' ? 'Finding…' : 'Find'}
            </button>
          </div>
        </div>
        {lookup.status === 'ready' && <p role="status" className="text-sm">{lookup.data}</p>}
        {lookup.status === 'error' && (
          <p role="alert" className="portal-standard-status-warning block rounded-md px-3 py-2 text-sm">{lookup.message}</p>
        )}

        <div className="flex flex-wrap items-center gap-3">
          <button type="submit" className="portal-btn portal-btn-primary" disabled={!canAnalyze}>
            {report.status === 'loading' ? 'Analyzing…' : 'Analyze'}
          </button>
          <p role="status" className="portal-standard-muted text-xs">
            {agents.status === 'loading'
              ? 'Loading agent inventory…'
              : transcripts.status === 'loading'
                ? 'Loading conversations…'
                : transcripts.status === 'ready'
                  ? errorsOnly
                    ? `${transcriptOptions.length} of the ${loadedOptions.length} most recent conversations have errors.`
                    : `Showing up to ${RECENT_CONVERSATIONS} of the most recent conversations (${loadedOptions.length} found).`
                  : ''}
          </p>
        </div>

        {agents.status === 'error' && (
          <p role="alert" className="portal-standard-status-danger block rounded-md px-3 py-2 text-sm">{agents.message}</p>
        )}
        {transcripts.status === 'error' && (
          <p role="alert" className="portal-standard-status-danger block rounded-md px-3 py-2 text-sm">{transcripts.message}</p>
        )}
      </form>

      <section aria-labelledby={`${ids.upload}-heading`} className="portal-card space-y-2 rounded-xl border p-4">
        <h2 id={`${ids.upload}-heading`} className="text-base font-semibold">Analyze a file instead</h2>
        <p className="portal-standard-muted text-sm">
          Upload a snapshot .zip downloaded from the Copilot Studio test pane, or a transcript .json file. The file is
          analyzed in memory and is not stored. No environment access is needed.
        </p>
        <input
          ref={fileInput}
          id={ids.upload}
          type="file"
          accept=".zip,.json,application/zip,application/json"
          hidden
          onChange={(event) => {
            const file = event.target.files?.[0]
            event.target.value = ''
            if (file) void analyzeFile(file)
          }}
        />
        <button
          type="button"
          className="portal-btn portal-btn-secondary"
          disabled={report.status === 'loading'}
          onClick={() => fileInput.current?.click()}
        >
          Choose a snapshot or transcript file
        </button>
      </section>

      {report.status === 'loading' && (
        <p role="status" className="portal-card rounded-xl border p-6 text-center text-sm">Building the debug report…</p>
      )}
      {report.status === 'error' && (
        <div role="alert" className="portal-standard-status-danger block rounded-xl p-4 text-sm">
          {report.message}
        </div>
      )}
      {report.status === 'idle' && (
        <p className="portal-standard-muted text-sm">
          Choose an environment, agent, and conversation, then select Analyze. You can also analyze a file.
        </p>
      )}
      {report.status === 'ready' && (
        <DebugReportView
          key={report.data.target?.transcriptId ?? report.data.sourceLabel}
          report={report.data.report}
          target={report.data.target}
          uploadedActivities={report.data.uploadedActivities}
          sourceLabel={report.data.sourceLabel}
          telemetryScope={report.data.target && environmentId ? { botId: report.data.target.botId, environmentId } : null}
        />
      )}
    </div>
  )
}
