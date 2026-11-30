'use client'

import React, { useCallback, useEffect, useMemo, useState } from 'react'

import { getClientCsrfToken } from '@/lib/clientCsrf'
import { classifyAuthFailure, recoverPortalSession } from '@/lib/clientAuthRecovery'

const DOCS_URL = 'https://learn.microsoft.com/microsoft-copilot-studio/external-security-provider'

const GUID_RE = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/

type ThreatDetectionSettings = {
  enabled: boolean
  appId: string
  endpoint: string
  failClose: boolean
}

type ErrorBody = {
  error?: string
  message?: string
  upstreamMessage?: string | null
}

function messageFrom(body: ErrorBody | null | undefined, fallback: string): string {
  const base = body?.error || body?.message || fallback
  const upstream = body?.upstreamMessage?.trim()
  return upstream ? `${base}: ${upstream}` : base
}

export function ThreatDetectionSection({ environmentId }: { environmentId: string }) {
  const [loading, setLoading] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [success, setSuccess] = useState<string | null>(null)

  const [enabled, setEnabled] = useState(false)
  const [appId, setAppId] = useState('')
  const [endpoint, setEndpoint] = useState('')
  const [failClose, setFailClose] = useState(false)

  const apiUrl = useMemo(
    () => `/api/power-platform/environments/${encodeURIComponent(environmentId)}/threat-detection`,
    [environmentId]
  )

  const applySettings = useCallback((settings: ThreatDetectionSettings) => {
    setEnabled(settings.enabled)
    setAppId(settings.appId ?? '')
    setEndpoint(settings.endpoint ?? '')
    setFailClose(settings.failClose ?? false)
  }, [])

  useEffect(() => {
    if (!environmentId) return
    let alive = true

    async function load() {
      setLoading(true)
      setError(null)
      setSuccess(null)

      try {
        const res = await fetch(apiUrl, { method: 'GET', credentials: 'include' })
        const json = (await res.json().catch(() => ({}))) as ThreatDetectionSettings & ErrorBody
        if (!res.ok) {
          const authFailure = classifyAuthFailure(res.status, json, 'threat detection settings')
          if (authFailure?.kind === 'session') {
            recoverPortalSession()
            return
          }
          throw new Error(authFailure?.message ?? messageFrom(json, 'Failed to load threat detection settings'))
        }
        if (!alive) return

        applySettings(json)
      } catch (e) {
        if (!alive) return
        setError(e instanceof Error ? e.message : 'Failed to load threat detection settings')
      } finally {
        if (alive) setLoading(false)
      }
    }

    load()
    return () => {
      alive = false
    }
  }, [apiUrl, environmentId, applySettings])

  const trimmedAppId = appId.trim()
  const trimmedEndpoint = endpoint.trim()

  const appIdError =
    enabled && trimmedAppId && !GUID_RE.test(trimmedAppId)
      ? 'App ID must be a GUID, for example 00001111-aaaa-2222-bbbb-3333cccc4444.'
      : null

  const endpointError = (() => {
    if (!enabled || !trimmedEndpoint) return null
    try {
      return new URL(trimmedEndpoint).protocol === 'https:' ? null : 'Endpoint link must use https.'
    } catch {
      return 'Endpoint link must be a valid URL.'
    }
  })()

  const canSave =
    !saving && !loading && (!enabled || (!!trimmedAppId && !!trimmedEndpoint && !appIdError && !endpointError))

  async function onSave() {
    setSaving(true)
    setError(null)
    setSuccess(null)

    try {
      const csrfToken = await getClientCsrfToken()
      if (!csrfToken) throw new Error('CSRF token missing. Refresh the page and try again.')

      const res = await fetch(apiUrl, {
        method: 'PATCH',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json', 'x-csrf-token': csrfToken },
        body: JSON.stringify(
          enabled
            ? { enabled: true, appId: trimmedAppId, endpoint: trimmedEndpoint, failClose }
            : { enabled: false }
        ),
      })

      const json = (await res.json().catch(() => ({}))) as ThreatDetectionSettings & ErrorBody
      if (!res.ok) {
        const authFailure = classifyAuthFailure(res.status, json, 'threat detection settings')
        if (authFailure?.kind === 'session') {
          recoverPortalSession()
          return
        }
        throw new Error(authFailure?.message ?? messageFrom(json, 'Failed to save threat detection settings'))
      }

      applySettings(json)
      setSuccess(
        json.enabled
          ? 'Threat detection is on for this environment.'
          : 'Threat detection is off for this environment.'
      )
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to save threat detection settings')
    } finally {
      setSaving(false)
    }
  }

  const inputClass =
    'w-full px-3 py-2 border border-(--portal-standard-border) rounded-md bg-(--portal-standard-panel) text-(--portal-standard-text) text-sm'

  return (
    <div className="mb-6">
      <h4 className="text-xl font-semibold text-(--portal-standard-text) mb-2 flex items-center gap-2">
        <span aria-hidden="true">🚨</span>
        <span>Real-time threat protection (Copilot Studio)</span>
      </h4>

      <p className="text-sm text-(--portal-standard-muted) mb-4">
        Sends every proposed tool invocation from generative agents in this environment to an external
        threat detection provider for an allow or block decision. Requires a Microsoft Entra app
        registration with a federated identity credential that your provider has authorized.{' '}
        <a
          href={DOCS_URL}
          target="_blank"
          rel="noopener noreferrer"
          className="text-(--portal-standard-info-text) underline"
        >
          Setup guide
        </a>
        .
      </p>

      {loading && (
        <div className="text-sm text-(--portal-standard-muted) italic">
          Loading threat detection settings…
        </div>
      )}

      {!loading && error && (
        <div
          role="alert"
          className="p-4 bg-(--portal-standard-danger-bg) border border-(--portal-standard-danger-text)/30 rounded-md mb-4"
        >
          <div className="text-sm font-medium text-(--portal-standard-danger-text)">Error</div>
          <div className="text-sm text-(--portal-standard-danger-text) mt-1 whitespace-pre-wrap break-words">
            {error}
          </div>
        </div>
      )}

      {!loading && success && (
        <div
          role="status"
          className="p-4 bg-(--portal-standard-success-bg) border border-(--portal-standard-success-text)/30 rounded-md mb-4"
        >
          <div className="text-sm text-(--portal-standard-success-text)">{success}</div>
        </div>
      )}

      {!loading && (
        <div className="border border-(--portal-standard-border) rounded-lg overflow-hidden">
          <div className="p-4 grid grid-cols-1 gap-4">
            <label className="flex items-start gap-3">
              <input
                type="checkbox"
                checked={enabled}
                onChange={(e) => setEnabled(e.target.checked)}
                className="mt-0.5 h-4 w-4"
              />
              <span>
                <span className="block text-sm font-medium text-(--portal-standard-text)">
                  Allow Copilot Studio to share data with a threat detection provider
                </span>
                <span className="block text-xs text-(--portal-standard-muted) mt-1">
                  Shares the user prompt, recent chat history, prior tool outputs, conversation
                  metadata, and the proposed tool call with the provider at runtime.
                </span>
              </span>
            </label>

            <div>
              <label
                htmlFor="threat-detection-app-id"
                className="block text-xs font-medium text-(--portal-standard-muted) mb-1"
              >
                Microsoft Entra App ID {enabled ? '(required)' : ''}
              </label>
              <input
                id="threat-detection-app-id"
                type="text"
                value={appId}
                disabled={!enabled}
                onChange={(e) => setAppId(e.target.value)}
                placeholder="00001111-aaaa-2222-bbbb-3333cccc4444"
                aria-invalid={appIdError ? true : undefined}
                aria-describedby="threat-detection-app-id-help"
                className={`${inputClass} disabled:opacity-50`}
              />
              <div
                id="threat-detection-app-id-help"
                className={`text-xs mt-1 ${appIdError ? 'text-(--portal-standard-danger-text)' : 'text-(--portal-standard-muted)'}`}
              >
                {appIdError ??
                  'Application (client) ID of the single-tenant app registration that holds the federated identity credential.'}
              </div>
            </div>

            <div>
              <label
                htmlFor="threat-detection-endpoint"
                className="block text-xs font-medium text-(--portal-standard-muted) mb-1"
              >
                Endpoint link {enabled ? '(required)' : ''}
              </label>
              <input
                id="threat-detection-endpoint"
                type="url"
                value={endpoint}
                disabled={!enabled}
                onChange={(e) => setEndpoint(e.target.value)}
                placeholder="https://provider.example.com/threat_detection/copilot"
                aria-invalid={endpointError ? true : undefined}
                aria-describedby="threat-detection-endpoint-help"
                className={`${inputClass} disabled:opacity-50`}
              />
              <div
                id="threat-detection-endpoint-help"
                className={`text-xs mt-1 ${endpointError ? 'text-(--portal-standard-danger-text)' : 'text-(--portal-standard-muted)'}`}
              >
                {endpointError ??
                  'Base URL supplied by your provider. It must match the URL encoded in the federated identity credential subject.'}
              </div>
            </div>

            <fieldset disabled={!enabled} className="disabled:opacity-50">
              <legend className="block text-xs font-medium text-(--portal-standard-muted) mb-2">
                Error behavior
              </legend>
              <div className="flex flex-col gap-2">
                <label className="flex items-start gap-3 text-sm text-(--portal-standard-text)">
                  <input
                    type="radio"
                    name="threat-detection-fail-mode"
                    checked={!failClose}
                    onChange={() => setFailClose(false)}
                    className="mt-0.5 h-4 w-4"
                  />
                  <span>
                    Allow the agent to respond
                    <span className="block text-xs text-(--portal-standard-muted)">
                      Default. If the provider does not answer within one second, or errors, the tool
                      runs anyway.
                    </span>
                  </span>
                </label>
                <label className="flex items-start gap-3 text-sm text-(--portal-standard-text)">
                  <input
                    type="radio"
                    name="threat-detection-fail-mode"
                    checked={failClose}
                    onChange={() => setFailClose(true)}
                    className="mt-0.5 h-4 w-4"
                  />
                  <span>
                    Block the query
                    <span className="block text-xs text-(--portal-standard-muted)">
                      Fail closed. A provider timeout or error blocks the tool call.
                    </span>
                  </span>
                </label>
              </div>
            </fieldset>
          </div>

          <div className="px-4 py-3 border-t border-(--portal-standard-border) bg-(--portal-standard-surface) flex flex-col sm:flex-row sm:items-center items-start gap-3">
            <button
              type="button"
              onClick={onSave}
              disabled={!canSave}
              className="shrink-0 px-4 py-2 text-sm font-medium rounded-md bg-(--portal-standard-action) text-white hover:bg-(--portal-standard-action-hover) disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {saving ? 'Saving…' : 'Save'}
            </button>
            <span className="text-xs text-(--portal-standard-muted)">
              Saving validates the Entra app, its federated identity credential, and the provider
              endpoint before the setting is applied.
            </span>
          </div>
        </div>
      )}
    </div>
  )
}
