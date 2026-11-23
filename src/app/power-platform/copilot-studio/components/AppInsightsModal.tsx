'use client'

import { buildNativePortalLink } from '@/lib/nativePortalLinks'
import { useEffect, useState } from 'react'
import { XMarkIcon, BeakerIcon, CheckCircleIcon, ExclamationTriangleIcon, ArrowTopRightOnSquareIcon } from '@heroicons/react/24/outline'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import type { AppInsightsConfig, AppInsightsResource } from '@/app/api/power-platform/copilot-studio/agents/[botId]/appinsights/route'

interface Props {
  botId: string
  environmentId: string
  agentName: string
  isOpen: boolean
  onClose: () => void
}

type SaveState = 'idle' | 'saving' | 'saved' | 'error'

function Toggle({
  id,
  label,
  description,
  checked,
  onChange,
  disabled,
}: {
  id: string
  label: string
  description: string
  checked: boolean
  onChange: (v: boolean) => void
  disabled?: boolean
}) {
  return (
    <label htmlFor={id} className={`flex items-start gap-3 cursor-pointer ${disabled ? 'opacity-50' : ''}`}>
      <div className="flex-shrink-0 mt-0.5">
        <input
          id={id}
          type="checkbox"
          checked={checked}
          onChange={(e) => onChange(e.target.checked)}
          disabled={disabled}
          className="h-4 w-4 rounded border-(--portal-standard-border) text-(--portal-standard-info-text) focus:ring-(--portal-standard-focus) cursor-pointer"
        />
      </div>
      <div>
        <div className="text-sm font-medium text-(--portal-standard-text)">{label}</div>
        <div className="text-xs text-(--portal-standard-muted) mt-0.5">{description}</div>
      </div>
    </label>
  )
}

export default function AppInsightsModal({ botId, environmentId, agentName, isOpen, onClose }: Props) {
  const [loading, setLoading] = useState(false)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [config, setConfig] = useState<AppInsightsConfig | null>(null)
  const [resource, setResource] = useState<AppInsightsResource | null>(null)
  const [resourceError, setResourceError] = useState<string | null>(null)
  const [saveState, setSaveState] = useState<SaveState>('idle')
  const [saveError, setSaveError] = useState<string | null>(null)

  // Load config when modal opens
  useEffect(() => {
    if (!isOpen) {
      setConfig(null)
      setResource(null)
      setResourceError(null)
      setLoadError(null)
      setSaveState('idle')
      setSaveError(null)
      return
    }
    setLoading(true)
    setLoadError(null)
    let cancelled = false
    const url = `/api/power-platform/copilot-studio/agents/${encodeURIComponent(botId)}/appinsights?environmentId=${encodeURIComponent(environmentId)}`
    fetch(url)
      .then(async (res) => {
        const data = await res.json() as { config?: AppInsightsConfig; resource?: AppInsightsResource | null; resourceError?: string | null; error?: string }
        if (!res.ok || data.error) throw new Error(data.error ?? `HTTP ${res.status}`)
        if (cancelled) return
        setConfig(data.config ?? null)
        setResource(data.resource ?? null)
        setResourceError(data.resourceError ?? null)
      })
      .catch((e: Error) => { if (!cancelled) setLoadError(e.message) })
      .finally(() => { if (!cancelled) setLoading(false) })
    return () => { cancelled = true }
  }, [isOpen, botId, environmentId])

  async function handleSave() {
    if (!config) return
    setSaveState('saving')
    setSaveError(null)
    try {
      const url = `/api/power-platform/copilot-studio/agents/${encodeURIComponent(botId)}/appinsights?environmentId=${encodeURIComponent(environmentId)}`
      const res = await fetch(url, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(config),
      })
      const data = await res.json() as { config?: AppInsightsConfig; error?: string }
      if (!res.ok || data.error) throw new Error(data.error ?? `HTTP ${res.status}`)
      if (data.config) setConfig(data.config)
      setSaveState('saved')

      // Re-resolve the Application Insights resource since the connection string may have changed.
      setResource(null)
      setResourceError(null)
      try {
        const refresh = await fetch(url)
        const refreshed = await refresh.json() as { resource?: AppInsightsResource | null; resourceError?: string | null }
        setResource(refreshed.resource ?? null)
        setResourceError(refreshed.resourceError ?? null)
      } catch {
        setResourceError('Saved, but the Application Insights resource could not be re-resolved. Reopen this dialog to check.')
      }
    } catch (e) {
      setSaveError(e instanceof Error ? e.message : String(e))
      setSaveState('error')
    }
  }

  function update(partial: Partial<AppInsightsConfig>) {
    setConfig((prev) => prev ? { ...prev, ...partial } : prev)
    setSaveState('idle')
    setSaveError(null)
  }

  if (!isOpen) return null

  const isBusy = loading || saveState === 'saving'
  const hasConnection = !!config?.appInsightsConnectionString?.trim()

  return (
    <Dialog open={isOpen} onOpenChange={(open) => { if (!open && !isBusy) onClose() }}>
      <DialogContent
        unstyled
        showClose={false}
        className="w-full max-w-lg portal-card border rounded-2xl shadow-2xl flex flex-col max-h-[90vh] overflow-hidden"
        onEscapeKeyDown={(event) => { if (isBusy) event.preventDefault() }}
        onInteractOutside={(event) => { if (isBusy) event.preventDefault() }}
    >
        {/* Header */}
        <div className="flex items-start justify-between px-6 py-4 border-b border-(--portal-standard-border)">
          <div className="flex items-center gap-3 min-w-0">
            <BeakerIcon className="w-5 h-5 text-(--portal-standard-info-text) flex-shrink-0" />
            <div className="min-w-0">
              <DialogTitle className="text-sm font-semibold text-(--portal-standard-text) dark:text-white truncate">App Insights configuration</DialogTitle>
              <DialogDescription className="text-xs text-(--portal-standard-muted) truncate">{agentName}</DialogDescription>
            </div>
          </div>
          <button
            onClick={onClose}
            disabled={isBusy}
            className="flex-shrink-0 p-1 rounded-lg hover:bg-(--portal-standard-border)/30 text-(--portal-standard-muted) hover:text-(--portal-standard-text) ml-3"
            aria-label="Close"
          >
            <XMarkIcon className="w-5 h-5" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto px-6 py-5 flex flex-col gap-5">
          {loading && (
            <div className="flex justify-center items-center py-12">
              <div className="h-7 w-7 animate-spin rounded-full border-2 border-(--portal-standard-info-text) border-t-transparent" />
            </div>
          )}

          {loadError && (
            <div className="rounded-xl border border-(--portal-standard-danger-text)/30 bg-(--portal-standard-danger-bg) px-4 py-3 text-sm text-(--portal-standard-danger-text)">
              <strong>Failed to load configuration:</strong> {loadError}
            </div>
          )}

          {!loading && !loadError && config && (
            <>
              {/* Resolved Application Insights resource */}
              {hasConnection && (
                <div className="rounded-xl border border-(--portal-standard-border) bg-(--portal-standard-surface) p-4">
                  <div className="flex items-center justify-between gap-2 mb-2">
                    <label className="text-xs font-medium text-(--portal-standard-text)">
                      Application Insights Resource
                    </label>
                    {resource && (
                      <a
                        href={buildNativePortalLink('azure.resource', { armResourceId: resource.id }).href}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 text-xs text-(--portal-standard-info-text) hover:underline"
                      >
                        Open in Azure Portal
                        <ArrowTopRightOnSquareIcon className="w-3 h-3" />
                      </a>
                    )}
                  </div>
                  {resource ? (
                    <dl className="grid grid-cols-1 sm:grid-cols-2 gap-x-4 gap-y-2 text-xs">
                      <div>
                        <dt className="text-(--portal-standard-muted)">Name</dt>
                        <dd className="text-(--portal-standard-text) font-medium font-mono break-all">{resource.name}</dd>
                      </div>
                      <div>
                        <dt className="text-(--portal-standard-muted)">Resource group</dt>
                        <dd className="text-(--portal-standard-text) font-mono break-all">{resource.resourceGroup}</dd>
                      </div>
                      <div>
                        <dt className="text-(--portal-standard-muted)">Subscription</dt>
                        <dd className="text-(--portal-standard-text) font-mono break-all">{resource.subscriptionId}</dd>
                      </div>
                      <div>
                        <dt className="text-(--portal-standard-muted)">Application ID</dt>
                        <dd className="text-(--portal-standard-text) font-mono break-all">{resource.appId}</dd>
                      </div>
                    </dl>
                  ) : (
                    <p className="text-xs text-(--portal-standard-muted)">
                      {resourceError
                        ? `Could not resolve the Application Insights resource in Azure: ${resourceError}`
                        : 'Resolving the Application Insights resource in Azure…'}
                    </p>
                  )}
                </div>
              )}

              {/* Connection string */}
              <div className="flex flex-col gap-1.5">
                <label className="text-xs font-medium text-(--portal-standard-text)">
                  Application Insights connection string
                </label>
                <textarea
                  aria-label="Application Insights connection string"
                  rows={4}
                  value={config.appInsightsConnectionString}
                  onChange={(e) => update({ appInsightsConnectionString: e.target.value })}
                  disabled={isBusy}
                  placeholder="InstrumentationKey=00000000-...;IngestionEndpoint=https://..."
                  className="w-full rounded-lg border border-(--portal-standard-border) bg-(--portal-standard-panel) px-3 py-2 text-xs text-(--portal-standard-text) placeholder:text-(--portal-standard-muted) font-mono focus:outline-none focus:ring-2 focus:ring-(--portal-standard-focus) resize-none disabled:opacity-50"
                />
                {!hasConnection && (
                  <p className="text-xs text-(--portal-standard-warning-text) flex items-center gap-1">
                    <ExclamationTriangleIcon className="w-3.5 h-3.5" />
                    No connection string — App Insights telemetry is currently disabled for this agent.
                  </p>
                )}
              </div>

              {/* Toggles — only enabled when there's a connection string */}
              <div className="flex flex-col gap-4">
                <p className="text-xs font-medium text-(--portal-standard-text)">What to send to App Insights</p>
                <Toggle
                  id="includeActivities"
                  label="Include activities"
                  description="Send conversation turn-by-turn activity logs (messages, events, intents)."
                  checked={config.includeActivities}
                  onChange={(v) => update({ includeActivities: v })}
                  disabled={isBusy || !hasConnection}
                />
                <Toggle
                  id="includeActions"
                  label="Include actions"
                  description="Send action execution telemetry (Power Fx, connectors, HTTP calls)."
                  checked={config.includeActions}
                  onChange={(v) => update({ includeActions: v })}
                  disabled={isBusy || !hasConnection}
                />
                <Toggle
                  id="includeSensitiveInformation"
                  label="Include sensitive information"
                  description="Include full message content and variable values. Only enable if your App Insights workspace is appropriately secured."
                  checked={config.includeSensitiveInformation}
                  onChange={(v) => update({ includeSensitiveInformation: v })}
                  disabled={isBusy || !hasConnection}
                />
              </div>

              {/* Save feedback */}
              {saveState === 'saved' && (
                <div className="flex items-center gap-2 text-sm text-(--portal-standard-success-text)">
                  <CheckCircleIcon className="w-4 h-4" />
                  Configuration saved successfully.
                </div>
              )}
              {saveState === 'error' && saveError && (
                <div className="rounded-xl border border-(--portal-standard-danger-text)/30 bg-(--portal-standard-danger-bg) px-4 py-3 text-sm text-(--portal-standard-danger-text)">
                  <strong>Save failed:</strong> {saveError}
                </div>
              )}
            </>
          )}
        </div>

        {/* Footer */}
        {!loading && !loadError && config && (
          <div className="flex items-center justify-end gap-3 px-6 py-4 border-t border-(--portal-standard-border)">
            <button
              onClick={onClose}
              disabled={isBusy}
              className="portal-btn portal-btn-secondary"
            >
              Close
            </button>
            <button
              onClick={handleSave}
              disabled={isBusy}
              className="portal-btn portal-btn-primary disabled:opacity-50 flex items-center gap-2"
            >
              {saveState === 'saving' && (
                <span className="h-3.5 w-3.5 animate-spin rounded-full border-2 border-white border-t-transparent" />
              )}
              {saveState === 'saving' ? 'Saving…' : 'Save'}
            </button>
          </div>
        )}
      </DialogContent>
    </Dialog>
  )
}
