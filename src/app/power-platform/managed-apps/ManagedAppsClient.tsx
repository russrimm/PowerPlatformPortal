'use client'

import { useEffect, useRef } from 'react'
import { CubeIcon } from '@heroicons/react/24/outline'
import PageHeader from '@/app/components/PageHeader'
import { formatAbsoluteDateTime } from '@/lib/time'
import type { ManagedApp } from '@/lib/managed-apps/contracts'
import DeployConfirmation from './DeployConfirmation'
import WorkerSetupGuide from './WorkerSetupGuide'
import { canSubmitDeployment, workerStatus, workerStatusLabels } from './api'
import { useManagedApps } from './useManagedApps'

const documentation = 'https://github.com/microsoft/Managed-Apps'
const statusLabels: Record<ManagedApp['status'], string> = {
  ready: 'Ready for review', building: 'Building', creating: 'Creating app',
  deploying: 'Deploying', deployed: 'Deployed', failed: 'Failed', unknown: 'Outcome unknown',
}

function launchHref(app: ManagedApp): string | null {
  if (app.status !== 'deployed' || !app.launchUrl) return null
  try {
    const url = new URL(app.launchUrl)
    return url.protocol === 'https:' && !url.username && !url.password
      && !url.search && !url.hash && url.pathname !== '/' ? url.href : null
  } catch { return null }
}

export default function ManagedAppsClient() {
  const state = useManagedApps()
  const reviewHeading = useRef<HTMLHeadingElement>(null)
  const deployButton = useRef<HTMLButtonElement>(null)
  const focusedId = useRef<string | null>(null)
  const { config, detail, operation } = state
  const worker = config?.worker
  const workerState = workerStatus(config, state.overviewFailure ?? (state.overviewError ? { status: 0, code: '' } : null))
  const generationSetup = config?.setup?.generation
  const generationNames = config?.setup?.canViewSettingNames
    ? [...(generationSetup?.missing ?? []), ...(generationSetup?.invalid ?? [])].join(', ') : ''
  const disabled = state.locked || state.loading || Boolean(operation) || Boolean(state.overviewError)
  const generating = operation === 'generate'
  const launch = detail && launchHref(detail)

  useEffect(() => {
    if (detail && focusedId.current !== detail.id) {
      focusedId.current = detail.id
      reviewHeading.current?.focus()
    }
  }, [detail])

  return (
    <div className="portal-surface min-w-0 space-y-6 p-4 sm:p-6">
      <header className="portal-card space-y-1 rounded-xl p-5">
        <PageHeader
          eyebrow="Power Platform"
          title="Managed app builder"
          icon={CubeIcon}
          accent="purple"
          className="mb-2"
          actions={<span className="portal-pill rounded-full px-3 py-1 text-sm">SDK: Public preview</span>}
        />
        <p className="max-w-3xl">
          Describe a standalone frontend app, generate its source, review it, then explicitly approve
          deployment. Portal 360° orchestrates generation; the Microsoft Managed Apps SDK does not
          generate the app.
        </p>
        <p className="mt-2 max-w-3xl text-sm">
          First release: apps are designed for local state or localStorage. The fixed runtime
          supplies the signed-in App Player user&apos;s identity.
          No connector provisioning, shared database, or custom backend. Do not include secrets or
          live tenant exports in prompts. Only the enrolled home-tenant owner can use this worker.
        </p>
        <p className="mt-2 max-w-3xl text-sm">
          Network isolation applies to the build, not the deployed browser app. Generated code can
          make external requests and send data it can access. Review the source before deployment.
        </p>
        <a className="mt-3 inline-block underline" href={documentation} target="_blank" rel="noopener noreferrer">
          Official Managed Apps documentation (opens in a new tab)
        </a>
      </header>

      {state.locked ? (
        <section className="portal-card space-y-3 rounded-xl p-5">
          <h2 className="text-lg font-semibold">Tenant context changed</h2>
          <p role="alert">Previous selections and confirmations were cleared. Reload to verify the current tenant before continuing.</p>
          <button type="button" className="portal-btn portal-btn-secondary" onClick={() => window.location.reload()}>Reload builder</button>
        </section>
      ) : (
        <>
          <section aria-labelledby="managed-app-target" className="portal-card space-y-3 rounded-xl p-5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h2 id="managed-app-target" className="text-lg font-semibold">Worker and target environment</h2>
              <button type="button" className="portal-btn portal-btn-secondary" disabled={state.loading || Boolean(operation)}
                onClick={() => { void state.refresh() }}>{state.loading ? 'Refreshing…' : 'Refresh configuration and catalog'}</button>
            </div>
            {state.loading && <p role="status">Refreshing saved app data…</p>}
            {workerState !== 'checking' && <p>Worker status: <strong>{workerStatusLabels[workerState]}</strong>
              {state.overviewError && config ? ' (last known, may be stale)' : ''}</p>}
            {state.overviewError && <div role="alert" className="space-y-2">
              <p>{state.overviewError}</p>
              <button type="button" className="portal-btn portal-btn-secondary" disabled={state.loading || Boolean(operation)}
                onClick={() => { void state.refresh() }}>Retry configuration and catalog</button>
            </div>}
            {config && !config.configured && <WorkerSetupGuide setup={config.setup} />}
            {worker && <dl className="grid min-w-0 gap-3 sm:grid-cols-2">
              <div><dt className="font-semibold">Environment name</dt><dd className="break-words">{worker.environmentName}</dd></div>
              <div><dt className="font-semibold">Environment ID</dt><dd className="break-all">{worker.environmentId}</dd></div>
              <div><dt className="font-semibold">Worker CLI</dt><dd>{worker.cliVersion}</dd></div>
              <div><dt className="font-semibold">Cached worker account selection</dt><dd>{worker.signedIn ? 'Account selected (cached)' : 'Reconnection required'}</dd></div>
            </dl>}
            {worker && <p className="text-sm">Cached CLI account selection is not proof of live environment authorization.</p>}
            {config?.configured && !worker?.signedIn && <p role="alert">
              The enrolled operator must reconnect the worker CLI account. Signing out of the portal will not reconnect the worker.
            </p>}
            {config?.configured && !config.generationConfigured && <p>
              Generation setup required: a portal administrator must explicitly configure the Azure OpenAI v1 endpoint
              and the model deployment{generationNames ? <> in <code>{generationNames}</code></> : ''}.
              Existing saved apps remain available for review.
            </p>}
          </section>

          {config?.configured && <>
            <section aria-labelledby="managed-app-describe" className="portal-card space-y-4 rounded-xl p-5">
              <h2 id="managed-app-describe" className="text-lg font-semibold">1. Describe your standalone app</h2>
              <form className="space-y-3" onSubmit={event => { event.preventDefault(); void state.generate() }}>
                <label htmlFor="managed-app-prompt" className="block font-medium">App requirements</label>
                <p id="managed-app-prompt-help" className="text-sm">
                  Describe screens, interactions, and local data. Use 10–8,000 characters. For example:
                  “Create a personal task tracker with priorities and a local browser checklist.”
                </p>
                <textarea id="managed-app-prompt" aria-describedby="managed-app-prompt-help" required minLength={10} maxLength={8000}
                  rows={5} value={state.prompt} disabled={Boolean(operation) || Boolean(state.pendingGeneration)}
                  onChange={event => state.setPrompt(event.target.value)}
                  className="portal-surface w-full min-w-0 rounded-lg border p-3" />
                <div className="flex flex-wrap items-center gap-3">
                  <button type="submit" className="portal-btn portal-btn-primary"
                    disabled={disabled || Boolean(state.pendingGeneration?.generationClaimed) || !worker?.signedIn || !config.generationConfigured || state.prompt.trim().length < 10}>
                    {generating ? 'Checking generation…' : state.pendingGeneration?.generationClaimed
                      ? 'Generation request cannot be repeated' : state.pendingGeneration ? 'Retry same generation request' : 'Generate source'}
                  </button>
                  <span className="text-sm">{state.prompt.length.toLocaleString()} / 8,000 characters</span>
                </div>
              </form>
              {state.pendingGeneration && !operation && <div className="space-y-2">
                <p className="break-words">The previous request is unresolved. Check its saved result.
                  {state.pendingGeneration.generationClaimed
                    ? ' Generation may already have been billed. This request ID cannot start another generation.'
                    : ' Only requests that have not claimed generation can retry the same ID and unchanged prompt.'}</p>
                <p className="break-all text-sm">Request ID: {state.pendingGeneration.requestId}</p>
                <button type="button" className="portal-btn portal-btn-secondary" onClick={() => { void state.reconcileGeneration() }}>Check saved generation result</button>
                <p className="text-sm">Starting a new request is a separate action and may incur another model charge.</p>
                <button type="button" className="portal-btn portal-btn-secondary" onClick={state.startNewGeneration}>Start a new request</button>
              </div>}
            </section>

            <div role="status" aria-live="polite">
              {operation === 'generate' ? 'Generating or reconciling the saved source. Nothing is deployed yet.'
                : operation === 'deploy' ? 'Verifying the reviewed target and submitting deployment…' : state.notice}
            </div>
            {state.operationError && <p role="alert" className="portal-card rounded-xl p-4">{state.operationError}</p>}

            <section aria-labelledby="managed-app-catalog" className="portal-card space-y-4 rounded-xl p-5">
              <h2 id="managed-app-catalog" className="text-lg font-semibold">Saved app catalog</h2>
              <p className="text-sm">Persisted apps for this enrolled owner and environment. Apps created elsewhere are not imported.</p>
              {state.apps === null ? <p>Catalog has not loaded.</p>
                : state.apps.length === 0 ? <p>No saved apps in this catalog.</p>
                  : <ul className="space-y-3">
                    {state.apps.map(app => <li key={app.id} className="portal-surface flex min-w-0 flex-wrap items-center justify-between gap-3 rounded-lg border p-3">
                      <div className="min-w-0 flex-1 basis-48">
                        <h3 className="break-words font-semibold">{app.displayName}</h3>
                        <p className="break-all text-sm">App record ID: {app.id}</p>
                        <p className="break-all text-sm">Environment ID: {app.environmentId}</p>
                        <p className="mt-1 text-sm">{statusLabels[app.status]}</p>
                      </div>
                      <button type="button" className="portal-btn portal-btn-secondary" disabled={Boolean(operation)}
                        aria-pressed={state.selectedId === app.id} onClick={() => { void state.loadDetail(app.id) }}>
                        Review {app.displayName}
                      </button>
                    </li>)}
                  </ul>}
            </section>

            <section aria-labelledby="managed-app-review" className="portal-card min-w-0 space-y-4 rounded-xl p-5">
              <h2 id="managed-app-review" ref={reviewHeading} tabIndex={-1} className="text-lg font-semibold">2. Review source and deployment</h2>
              {state.detailLoading && <p role="status">Loading app details…</p>}
              {state.detailError && <div role="alert" className="space-y-2">
                <p>{state.detailError}</p>
                <button type="button" className="portal-btn portal-btn-secondary" disabled={state.detailLoading || Boolean(operation)}
                  onClick={() => { if (state.selectedId) void state.loadDetail(state.selectedId, true) }}>Retry source review</button>
              </div>}
              {!detail && !state.detailLoading && <p>Generate source or select a saved app to review. Source is displayed as text, never run in the portal.</p>}
              {detail && <>
                <h3 className="break-words text-lg font-semibold">{detail.displayName}</h3>
                <p className="break-words">{detail.description}</p>
                <dl className="space-y-2 text-sm">
                  <div><dt className="font-semibold">App record ID</dt><dd className="break-all">{detail.id}</dd></div>
                  <div><dt className="font-semibold">Target environment ID</dt><dd className="break-all">{detail.environmentId}</dd></div>
                  <div><dt className="font-semibold">Source revision</dt><dd className="break-all font-mono">{detail.revision}</dd></div>
                  <div><dt className="font-semibold">Last service update</dt><dd>{formatAbsoluteDateTime(detail.updatedAt)}</dd></div>
                </dl>
                {detail.environmentId !== worker?.environmentId && <p role="alert">
                  This app&apos;s environment no longer matches the configured worker. Deployment is unavailable.
                </p>}
                <p role="status">Lifecycle status: {statusLabels[detail.status]}{state.detailError || state.overviewError ? ' (stale)' : ''}</p>
                {detail.status === 'unknown' && <p>
                  The deployment outcome is unknown. An operator must reconcile it in the worker and Microsoft service
                  before any new deployment. Refresh status; do not automatically retry a possibly completed write.
                </p>}
                {detail.status === 'failed' && (canSubmitDeployment(detail) ? <p>
                  The service reported a failure before remote app creation. Review the source and worker
                  condition before explicitly retrying the same artifact. This does not generate new source.
                </p> : <p>
                  This failure is not confirmed to be before remote writes. An operator must reconcile the
                  service result before another deployment; no retry is offered.
                </p>)}
                {detail.failureCode === 'cli_signin_required' || detail.failureCode === 'cli_identity_mismatch'
                  ? <p>The enrolled operator must reconnect the worker account before another attempt.</p> : null}
                <p className="text-sm">Generated source is untrusted. Review both files below; it is not previewed or executed on the portal origin.</p>
                <details className="min-w-0">
                  <summary className="cursor-pointer py-2 font-medium">App.tsx source</summary>
                  <pre aria-label="App.tsx source text" tabIndex={0} className="portal-surface max-h-96 max-w-full overflow-auto rounded-lg border p-3 text-xs"><code>{detail.source.appTsx}</code></pre>
                </details>
                <details className="min-w-0">
                  <summary className="cursor-pointer py-2 font-medium">CSS source</summary>
                  <pre aria-label="CSS source text" tabIndex={0} className="portal-surface max-h-96 max-w-full overflow-auto rounded-lg border p-3 text-xs"><code>{detail.source.css || '/* No additional CSS */'}</code></pre>
                </details>
                {canSubmitDeployment(detail) && <button ref={deployButton} type="button"
                  className="portal-btn portal-btn-primary" disabled={!state.canDeploy} onClick={state.prepareDeploy}>
                  {detail.status === 'failed' ? 'Review deployment retry' : 'Deploy reviewed app'}
                </button>}
                {launch && !state.detailError && !state.overviewError && detail.environmentId === worker?.environmentId
                  && <a href={launch} target="_blank" rel="noopener noreferrer"
                  className="portal-btn portal-btn-primary">Launch app (opens in a new tab)</a>}
                {detail.status === 'deployed' && !launch && <p>
                  Deployment completed, but a validated launch URL is unavailable. Ask the operator to reconcile the service result.
                </p>}
              </>}
            </section>
          </>}
        </>
      )}
      <DeployConfirmation review={state.review} onClose={() => state.setReview(null)}
        onConfirm={snapshot => { void state.deploy(snapshot) }}
        returnFocus={() => { (deployButton.current ?? reviewHeading.current)?.focus() }} />
    </div>
  )
}
