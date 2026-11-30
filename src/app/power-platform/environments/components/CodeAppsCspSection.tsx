'use client'

import React, { useEffect, useId, useMemo, useState } from 'react'
import { classifyAuthFailure, recoverPortalSession } from '@/lib/clientAuthRecovery'

type CspResponse = {
  enabled: boolean | null
  reportingEndpoint: string | null
  configCodeApps: string | null
}

type DirectiveMode = 'default' | 'custom' | 'disabled'

type DirectiveEditorState = {
  mode: DirectiveMode
  sources: string[]
}

type ParsedDirectiveValue = {
  sources?: Array<{ source?: unknown }> | unknown
} & Record<string, unknown>

const CSP_DIRECTIVES: Array<{ key: string; mdnUrl: string }> = [
  {
    key: 'Frame-Ancestors',
    mdnUrl:
      'https://developer.mozilla.org/docs/Web/HTTP/Headers/Content-Security-Policy/frame-ancestors',
  },
  {
    key: 'Script-Src',
    mdnUrl: 'https://developer.mozilla.org/docs/Web/HTTP/Headers/Content-Security-Policy/script-src',
  },
  {
    key: 'Img-Src',
    mdnUrl: 'https://developer.mozilla.org/docs/Web/HTTP/Headers/Content-Security-Policy/img-src',
  },
  {
    key: 'Style-Src',
    mdnUrl: 'https://developer.mozilla.org/docs/Web/HTTP/Headers/Content-Security-Policy/style-src',
  },
  {
    key: 'Font-Src',
    mdnUrl: 'https://developer.mozilla.org/docs/Web/HTTP/Headers/Content-Security-Policy/font-src',
  },
  {
    key: 'Connect-Src',
    mdnUrl: 'https://developer.mozilla.org/docs/Web/HTTP/Headers/Content-Security-Policy/connect-src',
  },
  {
    key: 'Frame-Src',
    mdnUrl: 'https://developer.mozilla.org/docs/Web/HTTP/Headers/Content-Security-Policy/frame-src',
  },
  {
    key: 'Form-Action',
    mdnUrl: 'https://developer.mozilla.org/docs/Web/HTTP/Headers/Content-Security-Policy/form-action',
  },
  {
    key: 'Base-Uri',
    mdnUrl: 'https://developer.mozilla.org/docs/Web/HTTP/Headers/Content-Security-Policy/base-uri',
  },
  {
    key: 'Child-Src',
    mdnUrl: 'https://developer.mozilla.org/docs/Web/HTTP/Headers/Content-Security-Policy/child-src',
  },
  {
    key: 'Default-Src',
    mdnUrl: 'https://developer.mozilla.org/docs/Web/HTTP/Headers/Content-Security-Policy/default-src',
  },
  {
    key: 'Manifest-Src',
    mdnUrl: 'https://developer.mozilla.org/docs/Web/HTTP/Headers/Content-Security-Policy/manifest-src',
  },
  {
    key: 'Media-Src',
    mdnUrl: 'https://developer.mozilla.org/docs/Web/HTTP/Headers/Content-Security-Policy/media-src',
  },
  {
    key: 'Object-Src',
    mdnUrl: 'https://developer.mozilla.org/docs/Web/HTTP/Headers/Content-Security-Policy/object-src',
  },
  {
    key: 'Worker-Src',
    mdnUrl: 'https://developer.mozilla.org/docs/Web/HTTP/Headers/Content-Security-Policy/worker-src',
  },
]

const CSP_DEFAULT_VALUE_BY_KEY: Record<string, string> = {
  'Frame-Ancestors': "'self' https://*.powerapps.com",
  'Script-Src': "'self' <platform>",
  'Img-Src': "'self' data: <platform>",
  'Style-Src': "'self' 'unsafe-inline'",
  'Font-Src': "'self'",
  'Connect-Src': "'none'",
  'Frame-Src': "'self'",
  'Form-Action': "'none'",
  'Base-Uri': "'self'",
  'Child-Src': "'none'",
  'Default-Src': "'self'",
  'Manifest-Src': "'none'",
  'Media-Src': "'self' data:",
  'Object-Src': "'self' data:",
  'Worker-Src': "'none'",
}

const CSP_DESCRIPTION_BY_KEY: Record<string, string> = {
  'Frame-Ancestors': 'Controls which parent origins are allowed to embed this page (for example in iframes).',
  'Script-Src': 'Controls which sources are allowed to load and execute JavaScript (including inline handlers).',
  'Img-Src': 'Controls where images and favicons can be loaded from.',
  'Style-Src': 'Controls where stylesheets can be loaded from.',
  'Font-Src': 'Controls where fonts (via @font-face) can be loaded from.',
  'Connect-Src': 'Controls which URLs scripts can connect to (for example fetch/XHR/WebSocket/EventSource).',
  'Frame-Src': 'Controls where iframes and other nested browsing contexts can be loaded from.',
  'Form-Action': 'Restricts which URLs can be used as targets for form submissions.',
  'Base-Uri': "Restricts which URLs can be used in the document's <base> element.",
  'Child-Src': 'Defines valid sources for web workers and nested browsing contexts.',
  'Default-Src': 'Fallback for other fetch directives when a more specific directive is not present.',
  'Manifest-Src': 'Controls which web app manifest can be applied to the resource.',
  'Media-Src': 'Controls where audio/video media can be loaded from.',
  'Object-Src': 'Controls where <object> and <embed> resources can be loaded from.',
  'Worker-Src': 'Controls where Worker/SharedWorker/ServiceWorker scripts can be loaded from.',
}

const CSP_DIRECTIVE_KEY_BY_LOWER = new Map(
  CSP_DIRECTIVES.map((d) => [d.key.toLowerCase(), d.key] as const)
)

function createDefaultDirectiveState(): Record<string, DirectiveEditorState> {
  const state: Record<string, DirectiveEditorState> = {}
  for (const d of CSP_DIRECTIVES) {
    state[d.key] = { mode: 'default', sources: [] }
  }
  return state
}

function normalizeSources(sources: unknown): string[] {
  if (!Array.isArray(sources)) return []
  const out: string[] = []
  for (const item of sources) {
    if (!item || typeof item !== 'object') continue
    const src = (item as { source?: unknown }).source
    if (typeof src === 'string' && src.trim()) out.push(src.trim())
  }
  return out
}

function tryParseConfigToDirectiveState(configText: string | null): {
  ok: true
  directives: Record<string, DirectiveEditorState>
  otherConfig: Record<string, unknown>
} | {
  ok: false
  rawText: string
  errorMessage: string
} {
  const directives = createDefaultDirectiveState()
  const otherConfig: Record<string, unknown> = {}

  const trimmed = (configText ?? '').trim()
  if (!trimmed) {
    return { ok: true, directives, otherConfig }
  }

  let parsed: unknown
  try {
    parsed = JSON.parse(trimmed)
  } catch {
    return { ok: false, rawText: trimmed, errorMessage: 'Directives config is not valid JSON.' }
  }

  if (parsed == null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return {
      ok: false,
      rawText: trimmed,
      errorMessage: 'Directives config must be a JSON object.'
    }
  }

  for (const [rawKey, rawValue] of Object.entries(parsed as Record<string, unknown>)) {
    const canonical = CSP_DIRECTIVE_KEY_BY_LOWER.get(String(rawKey).toLowerCase())
    if (!canonical) {
      otherConfig[rawKey] = rawValue
      continue
    }

    const value = (rawValue ?? {}) as ParsedDirectiveValue
    const sources = normalizeSources(value.sources)

    if (sources.length === 0) {
      directives[canonical] = { mode: 'disabled', sources: [] }
    } else {
      directives[canonical] = { mode: 'custom', sources }
    }
  }

  return { ok: true, directives, otherConfig }
}

export function CodeAppsCspSection({ environmentId }: { environmentId: string }) {
  const fieldId = useId()
  const [loading, setLoading] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [success, setSuccess] = useState<string | null>(null)

  const [enabled, setEnabled] = useState<boolean>(true)
  const [reportingEndpoint, setReportingEndpoint] = useState<string>('')

  const [directiveParseError, setDirectiveParseError] = useState<string | null>(null)
  const [rawConfigText, setRawConfigText] = useState<string>('')
  const [directives, setDirectives] = useState<Record<string, DirectiveEditorState>>(
    createDefaultDirectiveState
  )
  const [otherConfig, setOtherConfig] = useState<Record<string, unknown>>({})

  const apiUrl = useMemo(() => {
    const env = encodeURIComponent(environmentId)
    return `/api/power-platform/environments/${env}/csp`
  }, [environmentId])

  useEffect(() => {
    let alive = true

    async function load() {
      setLoading(true)
      setError(null)
      setSuccess(null)

      try {
        const res = await fetch(apiUrl, { method: 'GET', credentials: 'include' })
        const json = (await res.json().catch(() => ({}))) as CspResponse & { message?: string }
        if (!res.ok) {
          const authFailure = classifyAuthFailure(res.status, json, 'CSP settings')
          if (authFailure?.kind === 'session') {
            recoverPortalSession()
            return
          }
          throw new Error(authFailure?.message || json?.message || 'Failed to load CSP settings')
        }

        if (!alive) return

        setEnabled(json.enabled ?? true)
        setReportingEndpoint(json.reportingEndpoint ?? '')
        const parsed = tryParseConfigToDirectiveState(json.configCodeApps)
        if (parsed.ok) {
          setDirectiveParseError(null)
          setDirectives(parsed.directives)
          setOtherConfig(parsed.otherConfig)
          setRawConfigText('')
        } else {
          setDirectiveParseError(parsed.errorMessage)
          setRawConfigText(parsed.rawText)
          setDirectives(createDefaultDirectiveState())
          setOtherConfig({})
        }
      } catch (e) {
        if (!alive) return
        setError(e instanceof Error ? e.message : 'Failed to load CSP settings')
      } finally {
        if (alive) setLoading(false)
      }
    }

    if (environmentId) load()

    return () => {
      alive = false
    }
  }, [apiUrl, environmentId])

  async function onSave() {
    setSaving(true)
    setError(null)
    setSuccess(null)

    try {
      const trimmedReportingEndpoint = reportingEndpoint.trim()
      if (!enabled && !trimmedReportingEndpoint) {
        throw new Error('Report-only mode requires a reporting endpoint')
      }

      let normalizedConfig: string | null = null
      if (directiveParseError) {
        const trimmed = rawConfigText.trim()
        if (trimmed) {
          try {
            const parsed = JSON.parse(trimmed)
            if (parsed == null || typeof parsed !== 'object' || Array.isArray(parsed)) {
              throw new Error('Directives must be a JSON object')
            }
            normalizedConfig = JSON.stringify(parsed)
          } catch (e) {
            throw new Error(e instanceof Error ? e.message : 'Directives must be valid JSON')
          }
        } else {
          normalizedConfig = null
        }
      } else {
        const config: Record<string, unknown> = { ...otherConfig }

        for (const d of CSP_DIRECTIVES) {
          const state = directives[d.key] ?? { mode: 'default', sources: [] }

          if (state.mode === 'default') continue

          const sources = (state.sources ?? []).map((s) => s.trim()).filter(Boolean)
          if (state.mode === 'disabled' || sources.length === 0) {
            config[d.key] = { sources: [] }
          } else {
            config[d.key] = { sources: sources.map((s) => ({ source: s })) }
          }
        }

        normalizedConfig = Object.keys(config).length === 0 ? null : JSON.stringify(config)
      }

      const payload = {
        enabled,
        reportingEndpoint: trimmedReportingEndpoint ? trimmedReportingEndpoint : null,
        configCodeApps: normalizedConfig,
      }

      const res = await fetch(apiUrl, {
        method: 'PATCH',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      })

      const json = (await res.json().catch(() => ({}))) as { error?: string; message?: string }
      if (!res.ok) {
        const authFailure = classifyAuthFailure(res.status, json, 'CSP settings')
        if (authFailure?.kind === 'session') {
          recoverPortalSession()
          return
        }
        throw new Error(authFailure?.message || json?.error || json?.message || 'Failed to save CSP settings')
      }

      setSuccess('Saved.')
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to save CSP settings')
    } finally {
      setSaving(false)
    }
  }

  function updateDirectiveMode(key: string, mode: DirectiveMode) {
    setDirectives((prev) => {
      const current = prev[key] ?? { mode: 'default', sources: [] }
      const next: Record<string, DirectiveEditorState> = { ...prev }
      next[key] = { ...current, mode, sources: mode === 'custom' ? current.sources : [] }
      return next
    })
  }

  function updateDirectiveSources(key: string, sourcesText: string) {
    const sources = sourcesText
      .split('\n')
      .map((s) => s.trim())
      .filter(Boolean)

    setDirectives((prev) => {
      const current = prev[key] ?? { mode: 'default', sources: [] }
      const next: Record<string, DirectiveEditorState> = { ...prev }
      next[key] = { ...current, sources, mode: sources.length ? 'custom' : 'disabled' }
      return next
    })
  }

  function resetDirectivesToDefault() {
    setDirectiveParseError(null)
    setRawConfigText('')
    setDirectives(createDefaultDirectiveState())
    setOtherConfig({})
  }

  return (
    <div className="mb-6">
      <h4 className="text-xl font-semibold text-(--portal-standard-text) mb-4 flex items-center gap-2">
        <span>🛡️</span>
        <span>Content Security Policy (Code Apps)</span>
      </h4>

      <div className="text-sm text-(--portal-standard-muted) mb-4">
        These settings are stored per environment and apply to all code apps in that environment.
      </div>

      {loading && (
        <div className="text-sm text-(--portal-standard-muted) italic">Loading CSP settings…</div>
      )}

      {!loading && error && (
        <div className="p-4 bg-(--portal-standard-danger-bg) border border-(--portal-standard-danger-text)/30 rounded-md mb-4">
          <div className="text-sm font-medium text-(--portal-standard-danger-text)">Error</div>
          <div className="text-sm text-(--portal-standard-danger-text) mt-1">{error}</div>
        </div>
      )}

      {!loading && (
        <div className="border border-(--portal-standard-border) rounded-lg overflow-hidden">
          <div className="p-4 grid grid-cols-1 gap-4">
            <div>
              <div className="block text-xs font-medium text-(--portal-standard-muted) mb-2">Mode</div>
              <div className="inline-flex items-center gap-1" role="group" aria-label="CSP enforcement mode">
                <button
                  type="button"
                  onClick={() => setEnabled(true)}
                  aria-pressed={enabled}
                  className={`px-3 py-1.5 text-xs font-medium border rounded-md transition-colors ${
                    enabled
                      ? 'bg-(--portal-standard-info-text)/10 border-(--portal-standard-info-text) text-(--portal-standard-info-text)'
                      : 'border-(--portal-standard-border) text-(--portal-standard-text) hover:bg-(--portal-standard-border)/30'
                  }`}
                >
                  Enforce
                </button>
                <button
                  type="button"
                  onClick={() => setEnabled(false)}
                  aria-pressed={!enabled}
                  className={`px-3 py-1.5 text-xs font-medium border rounded-md transition-colors ${
                    !enabled
                      ? 'bg-(--portal-standard-info-text)/10 border-(--portal-standard-info-text) text-(--portal-standard-info-text)'
                      : 'border-(--portal-standard-border) text-(--portal-standard-text) hover:bg-(--portal-standard-border)/30'
                  }`}
                  title="Uses Content-Security-Policy-Report-Only when reporting is configured"
                >
                  Report-only
                </button>
              </div>
              <div className="text-xs text-(--portal-standard-muted) mt-2">
                This maps to the environment setting <span className="font-mono">PowerApps_CSPEnabledCodeApps</span>. When set to Report-only,
                reporting must be enabled.
              </div>
            </div>

            <div>
              <label htmlFor={`${fieldId}-reporting-endpoint`} className="block text-xs font-medium text-(--portal-standard-muted) mb-1">
                Reporting endpoint {enabled ? '(optional)' : '(required for report-only)'}
              </label>
              <input
                id={`${fieldId}-reporting-endpoint`}
                type="url"
                value={reportingEndpoint}
                onChange={(e) => setReportingEndpoint(e.target.value)}
                placeholder="https://contoso.com/csp-report"
                className="w-full px-3 py-2 border border-(--portal-standard-border) rounded-md bg-(--portal-standard-panel) text-(--portal-standard-text) text-sm"
              />
              <div className="text-xs text-(--portal-standard-muted) mt-1">
                Sends CSP violation reports to this endpoint. In report-only mode, the policy is reported but not enforced.
              </div>
            </div>

            <div>
              <div className="flex items-center justify-between gap-3 mb-2">
                <div className="min-w-0">
                  <div className="text-xs font-medium text-(--portal-standard-muted)">Directives</div>
                  <div className="text-xs text-(--portal-standard-muted) mt-1">
                    Default = omit directive (use platform defaults). Disabled = empty sources array. Custom values are applied per directive.
                  </div>
                </div>

                <button
                  type="button"
                  onClick={resetDirectivesToDefault}
                  className="px-3 py-1.5 text-xs font-medium border rounded-md transition-colors border-(--portal-standard-border) text-(--portal-standard-text) hover:bg-(--portal-standard-border)/30 shrink-0"
                  title="Resets directive configuration to platform defaults"
                >
                  Reset directives
                </button>
              </div>

              {directiveParseError ? (
                <div className="p-3 bg-(--portal-standard-warning-bg) border border-(--portal-standard-warning-text)/30 rounded-md">
                  <div className="text-xs font-medium text-(--portal-standard-warning-text)">
                    Can’t parse existing directive configuration
                  </div>
                  <div className="text-xs text-(--portal-standard-warning-text) mt-1">{directiveParseError}</div>
                  <div className="text-xs text-(--portal-standard-warning-text) mt-2">
                    Fix the JSON below or click “Reset directives” to revert to defaults.
                  </div>
                  <textarea
                    aria-label="Raw CSP directive configuration"
                    value={rawConfigText}
                    onChange={(e) => setRawConfigText(e.target.value)}
                    rows={10}
                    className="mt-3 w-full px-3 py-2 border border-(--portal-standard-warning-text)/30 rounded-md bg-(--portal-standard-panel) text-(--portal-standard-text) text-sm font-mono"
                    placeholder="{}"
                  />
                </div>
              ) : (
                <div className="space-y-3">
                  {CSP_DIRECTIVES.map((d) => {
                    const state = directives[d.key] ?? { mode: 'default', sources: [] }
                    const sourcesText = (state.sources ?? []).join('\n')
                    const defaultValue = CSP_DEFAULT_VALUE_BY_KEY[d.key]
                    const description = CSP_DESCRIPTION_BY_KEY[d.key]

                    return (
                      <div
                        key={d.key}
                        className="border border-(--portal-standard-border) rounded-md p-3 bg-white/50 dark:bg-(--portal-standard-panel)/20"
                      >
                        <div className="flex items-center justify-between gap-3">
                          <div className="min-w-0">
                            <div className="text-sm font-medium text-(--portal-standard-text) truncate">
                              {d.key}
                            </div>
                            <a
                              href={d.mdnUrl}
                              target="_blank"
                              rel="noreferrer"
                              className="text-xs text-(--portal-standard-info-text) hover:underline"
                            >
                              MDN reference
                            </a>

                            {description && (
                              <div className="text-xs text-(--portal-standard-muted) mt-1">
                                {description}
                              </div>
                            )}

                            {defaultValue && (
                              <div className="text-xs text-(--portal-standard-muted) mt-1">
                                Default:{' '}
                                <span className="font-mono">{defaultValue}</span>
                                {defaultValue.includes('<platform>') && (
                                  <span className="ml-2">
                                    (<span className="font-mono">&lt;platform&gt;</span> = platform-required sources)
                                  </span>
                                )}
                              </div>
                            )}
                          </div>

                          <div className="flex items-center gap-1 shrink-0" role="group" aria-label={`${d.key} mode`}>
                            {(['default', 'custom', 'disabled'] as const).map((mode) => (
                              <button
                                key={mode}
                                type="button"
                                onClick={() => updateDirectiveMode(d.key, mode)}
                                aria-pressed={state.mode === mode}
                                className={`px-2 py-1 text-xs font-medium border rounded-md transition-colors ${
                                  state.mode === mode
                                    ? 'bg-(--portal-standard-info-text)/10 border-(--portal-standard-info-text) text-(--portal-standard-info-text)'
                                    : 'border-(--portal-standard-border) text-(--portal-standard-text) hover:bg-(--portal-standard-border)/30'
                                }`}
                              >
                                {mode === 'default' ? 'Default' : mode === 'custom' ? 'Custom' : 'Disabled'}
                              </button>
                            ))}
                          </div>
                        </div>

                        {state.mode === 'custom' && (
                          <div className="mt-3">
                            <label htmlFor={`${fieldId}-${d.key.toLowerCase()}-sources`} className="block text-xs font-medium text-(--portal-standard-muted) mb-1">
                              Sources (one per line)
                            </label>
                            <textarea
                              id={`${fieldId}-${d.key.toLowerCase()}-sources`}
                              value={sourcesText}
                              onChange={(e) => updateDirectiveSources(d.key, e.target.value)}
                              rows={4}
                              className="w-full px-3 py-2 border border-(--portal-standard-border) rounded-md bg-(--portal-standard-panel) text-(--portal-standard-text) text-sm font-mono"
                              placeholder={`'self'\nhttps://contoso.com`}
                            />
                            <div className="text-xs text-(--portal-standard-muted) mt-1">
                              Empty = disabled. Values are saved exactly as entered.
                            </div>
                          </div>
                        )}
                      </div>
                    )
                  })}
                </div>
              )}
            </div>

            <div className="flex items-center gap-3">
              <button
                type="button"
                onClick={onSave}
                disabled={saving}
                className="px-4 py-2 rounded-md bg-slate-800 hover:bg-slate-700 disabled:opacity-50 text-white text-sm"
              >
                {saving ? 'Saving…' : 'Save'}
              </button>

              {!loading && success && (
                <div className="text-sm font-medium text-(--portal-standard-success-text)">{success}</div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
