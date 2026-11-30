'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import { ShieldCheckIcon } from '@heroicons/react/24/outline'

import PageHeader from '@/app/components/PageHeader'
import { useConfirm } from '@/components/ui/use-confirm'
import { getClientCsrfToken } from '@/lib/clientCsrf'
import { classifyAuthFailure, recoverPortalSession } from '@/lib/clientAuthRecovery'

import EnvironmentSelectList from './components/EnvironmentSelectList'
import type { BulkResult, EnvironmentOption, ThreatDetectionStatus } from './types'

const DOCS_URL = 'https://learn.microsoft.com/microsoft-copilot-studio/external-security-provider'
const BULK_API = '/api/power-platform/threat-detection/bulk'
const MAX_ENVIRONMENTS = 25

const GUID_RE = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/

// A bare GUID, or the `Default-<tenantGuid>` form the default environment uses.
// Mirrors the server's path-segment guard so a listed environment is never one
// the API would reject.
const ENVIRONMENT_ID_RE = /^(?!\.{1,2}$)[A-Za-z0-9._-]{1,128}$/

// Kept in sync with DEFENDER_SECURITY_WEBHOOK_ENDPOINT in
// src/lib/power-platform/threatDetection.ts, and confirmed against the value the
// bulk API echoes back on the status read.
const DEFENDER_ENDPOINT = 'https://mcsaiagents.security.core.microsoft/v1/protection'

type Provider = 'defender' | 'custom'

interface RawEnvironment {
  name?: string
  id?: string
  properties?: { displayName?: string }
}

async function readFailure(
  response: Response,
  fallback: string
): Promise<{ sessionExpired: boolean; message: string }> {
  const body = (await response.json().catch(() => null)) as { error?: string } | null
  const authFailure = classifyAuthFailure(response.status, body, 'threat protection')
  return {
    sessionExpired: authFailure?.kind === 'session',
    message: authFailure?.message ?? body?.error ?? `${fallback} (HTTP ${response.status})`,
  }
}

function toEnvironmentOption(environment: RawEnvironment): EnvironmentOption | null {
  const raw = environment.name || environment.id || ''
  const id = raw.split('/').pop() ?? ''
  if (!ENVIRONMENT_ID_RE.test(id)) return null
  return { id, label: environment.properties?.displayName || id }
}

/**
 * Bulk enable or disable Copilot Studio external threat detection (real-time
 * protection) across many Power Platform environments at once.
 *
 * Defaults to Microsoft Defender's hosted protection endpoint, so the admin only
 * has to supply the Microsoft Entra app registration that holds the federated
 * identity credential.
 */
export default function ThreatProtectionClient() {
  const confirm = useConfirm()
  const [environments, setEnvironments] = useState<EnvironmentOption[]>([])
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set())
  const [statuses, setStatuses] = useState<Record<string, ThreatDetectionStatus>>({})

  const [provider, setProvider] = useState<Provider>('defender')
  const [appId, setAppId] = useState('')
  const [customEndpoint, setCustomEndpoint] = useState('')
  const [failClose, setFailClose] = useState(false)

  const [loading, setLoading] = useState(true)
  const [checkingStatus, setCheckingStatus] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [results, setResults] = useState<BulkResult[] | null>(null)
  const [resultHeading, setResultHeading] = useState<string | null>(null)

  const endpoint = provider === 'defender' ? DEFENDER_ENDPOINT : customEndpoint.trim()
  const trimmedAppId = appId.trim()
  const selectedCount = selectedIds.size

  const labelFor = useCallback(
    (environmentId: string) =>
      environments.find((environment) => environment.id === environmentId)?.label ?? environmentId,
    [environments]
  )

  useEffect(() => {
    let alive = true

    async function load() {
      setLoading(true)
      setError(null)
      try {
        const response = await fetch('/api/power-platform/environments', {
          credentials: 'include',
        })
        if (!response.ok) {
          const failure = await readFailure(response, 'Unable to load environments')
          if (failure.sessionExpired) {
            recoverPortalSession()
            return
          }
          throw new Error(failure.message)
        }

        const body = (await response.json()) as { value?: RawEnvironment[] }
        const options = (body.value ?? [])
          .map(toEnvironmentOption)
          .filter((option): option is EnvironmentOption => option !== null)
          .sort((a, b) => a.label.localeCompare(b.label))

        if (!alive) return
        setEnvironments(options)
      } catch (loadError) {
        if (!alive) return
        setError(loadError instanceof Error ? loadError.message : 'Unable to load environments')
      } finally {
        if (alive) setLoading(false)
      }
    }

    void load()
    return () => {
      alive = false
    }
  }, [])

  const appIdError =
    trimmedAppId && !GUID_RE.test(trimmedAppId)
      ? 'App ID must be a GUID, for example 00001111-aaaa-2222-bbbb-3333cccc4444.'
      : null

  const endpointError = useMemo(() => {
    if (provider === 'defender' || !customEndpoint.trim()) return null
    try {
      return new URL(customEndpoint.trim()).protocol === 'https:'
        ? null
        : 'Endpoint link must use https.'
    } catch {
      return 'Endpoint link must be a valid URL.'
    }
  }, [customEndpoint, provider])

  const busy = loading || submitting || checkingStatus
  const overLimit = selectedCount > MAX_ENVIRONMENTS
  const canEnable =
    !busy &&
    selectedCount > 0 &&
    !overLimit &&
    !!trimmedAppId &&
    !appIdError &&
    !!endpoint &&
    !endpointError
  const canDisable = !busy && selectedCount > 0 && !overLimit

  const toggleEnvironment = (environmentId: string, checked: boolean) => {
    setSelectedIds((current) => {
      const next = new Set(current)
      if (checked) next.add(environmentId)
      else next.delete(environmentId)
      return next
    })
  }

  const selectAll = (environmentIds: string[]) => {
    setSelectedIds(new Set(environmentIds))
  }

  const clearSelection = () => setSelectedIds(new Set())

  const checkStatus = async () => {
    if (selectedCount === 0 || overLimit) return
    setCheckingStatus(true)
    setError(null)
    setResults(null)
    setResultHeading(null)

    try {
      const query = new URLSearchParams({ environmentIds: Array.from(selectedIds).join(',') })
      const response = await fetch(`${BULK_API}?${query.toString()}`, { credentials: 'include' })
      if (!response.ok) {
        const failure = await readFailure(response, 'Unable to read threat protection status')
        if (failure.sessionExpired) {
          recoverPortalSession()
          return
        }
        throw new Error(failure.message)
      }

      const body = (await response.json()) as { results?: BulkResult[] }
      setStatuses((current) => {
        const next = { ...current }
        for (const result of body.results ?? []) {
          next[result.environmentId] =
            result.status === 'success' && result.settings
              ? { state: 'known', ...result.settings }
              : { state: 'error', message: result.error ?? 'Status unavailable' }
        }
        return next
      })
    } catch (statusError) {
      setError(
        statusError instanceof Error
          ? statusError.message
          : 'Unable to read threat protection status'
      )
    } finally {
      setCheckingStatus(false)
    }
  }

  const apply = async (enabled: boolean) => {
    if (selectedCount === 0 || overLimit) return

    const targets = Array.from(selectedIds)
    const listed = targets.slice(0, 8).map(labelFor).join(', ')
    const more = targets.length > 8 ? ` and ${targets.length - 8} more` : ''
    const confirmed = await confirm({
      title: enabled
        ? `Enable threat protection on ${targets.length} environment${targets.length === 1 ? '' : 's'}?`
        : `Turn off threat protection on ${targets.length} environment${targets.length === 1 ? '' : 's'}?`,
      description: enabled
        ? `Generative agents in ${listed}${more} will send their conversation context and proposed tool calls to ${endpoint}. If the provider cannot answer in time, tool calls ${failClose ? 'are blocked' : 'are allowed'}. The provider's data handling may differ from Microsoft's.`
        : `Generative agents in ${listed}${more} will no longer have their tool calls checked by an external provider. The stored app ID and endpoint are cleared for these environments.`,
      confirmText: enabled ? 'Enable protection' : 'Turn protection off',
      destructive: !enabled,
    })
    if (!confirmed) return

    setSubmitting(true)
    setError(null)
    setResults(null)
    setResultHeading(null)

    try {
      const csrfToken = await getClientCsrfToken()
      if (!csrfToken) throw new Error('CSRF token missing. Refresh the page and try again.')

      const response = await fetch(BULK_API, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json', 'x-csrf-token': csrfToken },
        body: JSON.stringify(
          enabled
            ? {
                environmentIds: targets,
                enabled: true,
                appId: trimmedAppId,
                endpoint,
                failClose,
              }
            : { environmentIds: targets, enabled: false }
        ),
      })

      if (!response.ok) {
        const failure = await readFailure(response, 'Unable to update threat protection')
        if (failure.sessionExpired) {
          recoverPortalSession()
          return
        }
        throw new Error(failure.message)
      }

      const body = (await response.json()) as {
        results: BulkResult[]
        succeeded: number
        failed: number
      }

      setResults(body.results)
      setResultHeading(
        `${enabled ? 'Enabled' : 'Turned off'} on ${body.succeeded} of ${body.results.length} environment${
          body.results.length === 1 ? '' : 's'
        }${body.failed ? `, ${body.failed} failed. Only the failed environments stay selected so a retry does not resubmit the others` : ''}.`
      )
      // Keep only environments that did not succeed (or were not reported) selected.
      const succeededIds = new Set(
        body.results.filter((result) => result.status === 'success').map((result) => result.environmentId)
      )
      setSelectedIds(new Set(targets.filter((id) => !succeededIds.has(id))))
      setStatuses((current) => {
        const next = { ...current }
        for (const result of body.results) {
          if (result.status === 'success' && result.settings) {
            next[result.environmentId] = { state: 'known', ...result.settings }
          } else if (!next[result.environmentId]) {
            next[result.environmentId] = { state: 'error', message: result.error ?? 'Update failed' }
          }
        }
        return next
      })
    } catch (applyError) {
      setError(
        applyError instanceof Error ? applyError.message : 'Unable to update threat protection'
      )
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <div className="portal-surface mx-auto flex max-w-6xl flex-col gap-6 p-6">
      <PageHeader
        className="mb-0!"
        eyebrow="Copilot Studio"
        title="Copilot Studio threat protection"
        icon={ShieldCheckIcon}
        accent="teal"
        description={
          <>
            Turn Microsoft Defender real-time protection on for many Power Platform environments at
            once. Every proposed tool invocation from a generative agent in a protected environment
            is sent to the provider for an allow or block decision. Classic agents and agents
            without generative orchestration are not checked. Each environment needs a
            Microsoft Entra app registration with a federated identity credential that the provider
            has authorized.{' '}
            <a href={DOCS_URL} target="_blank" rel="noopener noreferrer" className="underline">
              Setup guide
              <span className="sr-only"> (opens in a new tab)</span>
            </a>
            .
          </>
        }
      />

      <p className="portal-card rounded-xl p-4 text-xs">
        <strong>Preview.</strong> Microsoft documents this capability as a preview and publishes only the admin center
        steps, not a REST API. This page reads and writes the same environment setting the admin center uses, so its
        behavior can change without notice. To use the admin center instead, open Security → Threat detection →
        Additional threat detection.
      </p>

      {error && (
        <div className="portal-strip rounded-lg p-4" role="alert">
          <span className="font-medium">Request failed: </span>
          <span className="whitespace-pre-wrap break-words">{error}</span>
        </div>
      )}

      <section className="portal-card rounded-xl p-6" aria-labelledby="threat-protection-provider">
        <h2 id="threat-protection-provider" className="text-lg font-semibold">
          Protection provider
        </h2>

        <fieldset className="mt-4">
          <legend className="sr-only">Provider</legend>
          <div className="flex flex-col gap-2">
            <label className="portal-choice-row flex items-start gap-3 rounded-md p-3 text-sm">
              <input
                type="radio"
                name="threat-protection-provider"
                className="mt-1"
                checked={provider === 'defender'}
                onChange={() => setProvider('defender')}
              />
              <span>
                Microsoft Defender
                <span className="block text-xs opacity-70">
                  Uses Defender&apos;s hosted protection endpoint. Turn on real-time protection in
                  the Defender portal under Settings → Security for AI first.
                </span>
              </span>
            </label>
            <label className="portal-choice-row flex items-start gap-3 rounded-md p-3 text-sm">
              <input
                type="radio"
                name="threat-protection-provider"
                className="mt-1"
                checked={provider === 'custom'}
                onChange={() => setProvider('custom')}
              />
              <span>
                Other provider
                <span className="block text-xs opacity-70">
                  Supply the endpoint link your provider gave you.
                </span>
              </span>
            </label>
          </div>
        </fieldset>

        <div className="mt-5 grid gap-4 md:grid-cols-2">
          <div>
            <label
              htmlFor="threat-protection-app-id"
              className="block text-sm font-medium"
            >
              Microsoft Entra App ID (required)
            </label>
            <input
              id="threat-protection-app-id"
              type="text"
              className="portal-input mt-1 w-full rounded-md p-2"
              value={appId}
              onChange={(event) => setAppId(event.target.value)}
              placeholder="00001111-aaaa-2222-bbbb-3333cccc4444"
              aria-invalid={appIdError ? true : undefined}
              aria-describedby="threat-protection-app-id-help"
              autoComplete="off"
              spellCheck={false}
            />
            <p
              id="threat-protection-app-id-help"
              className={`mt-1 text-xs ${appIdError ? 'font-medium' : 'opacity-70'}`}
            >
              {appIdError ??
                'Application (client) ID of the single-tenant app registration that holds the federated identity credential.'}
            </p>
          </div>

          <div>
            <label htmlFor="threat-protection-endpoint" className="block text-sm font-medium">
              Endpoint link
            </label>
            <input
              id="threat-protection-endpoint"
              type="url"
              className="portal-input mt-1 w-full rounded-md p-2"
              value={provider === 'defender' ? DEFENDER_ENDPOINT : customEndpoint}
              onChange={(event) => setCustomEndpoint(event.target.value)}
              readOnly={provider === 'defender'}
              placeholder="https://provider.example.com/threat_detection/copilot"
              aria-invalid={endpointError ? true : undefined}
              aria-describedby="threat-protection-endpoint-help"
              autoComplete="off"
              spellCheck={false}
            />
            <p
              id="threat-protection-endpoint-help"
              className={`mt-1 text-xs ${endpointError ? 'font-medium' : 'opacity-70'}`}
            >
              {endpointError ??
                (provider === 'defender'
                  ? "Defender's hosted endpoint. Choose Other provider to enter a different URL."
                  : 'Must match the URL encoded in the federated identity credential subject.')}
            </p>
          </div>
        </div>

        <fieldset className="mt-5">
          <legend className="text-sm font-medium">
            If the provider times out or errors
          </legend>
          <div className="mt-2 flex flex-col gap-2">
            <label className="portal-choice-row flex items-start gap-3 rounded-md p-3 text-sm">
              <input
                type="radio"
                name="threat-protection-fail-mode"
                className="mt-1"
                checked={!failClose}
                onChange={() => setFailClose(false)}
              />
              <span>
                Allow the agent to respond
                <span className="block text-xs opacity-70">
                  Default. The tool call runs anyway if the provider does not answer in time.
                </span>
              </span>
            </label>
            <label className="portal-choice-row flex items-start gap-3 rounded-md p-3 text-sm">
              <input
                type="radio"
                name="threat-protection-fail-mode"
                className="mt-1"
                checked={failClose}
                onChange={() => setFailClose(true)}
              />
              <span>
                Block the query
                <span className="block text-xs opacity-70">
                  Fail closed. A provider timeout or error blocks the tool call.
                </span>
              </span>
            </label>
          </div>
        </fieldset>
      </section>

      <section
        className="portal-card rounded-xl p-6"
        aria-labelledby="threat-protection-environments"
      >
        <h2 id="threat-protection-environments" className="text-lg font-semibold">
          Environments
        </h2>
        <p className="mt-1 text-sm">
          Select up to {MAX_ENVIRONMENTS} environments per request. Check status first to see which
          ones are already protected.
        </p>

        <div className="mt-4">
          <EnvironmentSelectList
            environments={environments}
            selectedIds={selectedIds}
            statuses={statuses}
            loading={loading}
            maxSelectable={MAX_ENVIRONMENTS}
            onToggle={toggleEnvironment}
            onSelectAll={selectAll}
            onClear={clearSelection}
          />
        </div>

        <div className="mt-6 flex flex-wrap gap-3">
          <button
            type="button"
            className="portal-btn portal-btn-secondary"
            onClick={() => void checkStatus()}
            disabled={busy || selectedCount === 0 || overLimit}
          >
            {checkingStatus ? 'Checking…' : 'Check current status'}
          </button>
          <button
            type="button"
            className="portal-btn portal-btn-primary"
            onClick={() => void apply(true)}
            disabled={!canEnable}
          >
            {submitting ? 'Applying…' : `Enable protection on ${selectedCount || 0}`}
          </button>
          <button
            type="button"
            className="portal-btn portal-btn-danger"
            onClick={() => void apply(false)}
            disabled={!canDisable}
          >
            Turn protection off
          </button>
        </div>
        <p className="mt-3 text-xs opacity-70">
          Power Platform validates the Entra app, its federated identity credential, and the
          provider endpoint before applying each environment. Turning protection off clears the
          stored app ID and endpoint for the selected environments.
        </p>
      </section>

      {results && (
        <section className="portal-card rounded-xl p-6" aria-labelledby="threat-protection-results">
          <h2 id="threat-protection-results" className="text-lg font-semibold">
            Results
          </h2>
          <p className="mt-1 text-sm" role="status">
            {resultHeading}
          </p>
          <ul className="mt-3 space-y-2">
            {results.map((result) => (
              <li key={result.environmentId} className="portal-choice-row rounded-md p-3 text-sm">
                <span className="font-medium">{labelFor(result.environmentId)}</span>
                {': '}
                {result.status === 'success' ? (
                  result.settings?.enabled ? (
                    'Protection enabled'
                  ) : (
                    'Protection turned off'
                  )
                ) : (
                  <span className="whitespace-pre-wrap break-words">
                    {result.error ?? 'Update failed'}
                  </span>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  )
}
