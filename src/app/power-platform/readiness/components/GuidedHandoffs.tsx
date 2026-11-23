'use client'

import { useEffect, useId, useRef, useState } from 'react'
import { PAC_CAPABILITIES, PAC_CATALOG_REVIEW_NOTICE, PAC_DOCUMENTATION, type PacCapability } from '@/lib/power-platform/readiness/capabilities'
import {
  getHandoffRequirements, handoffScopeKey, prepareHandoff,
  type HandoffRequest, type HandoffScope, type PreparedHandoff,
} from '@/lib/power-platform/readiness/handoffs'
import { Callout, SeverityIcon } from './Severity'

const controlClass = 'portal-input mt-2 min-h-11 w-full min-w-0 rounded-lg border p-2'
const buttonClass = 'portal-btn portal-btn-wrap portal-btn-secondary min-h-11 text-left'
const linkClass = 'inline-flex min-h-11 items-center break-words underline'

function GuidanceList({ items }: { items: readonly string[] }) {
  return <ul className="list-disc space-y-1 pl-5">{items.map(item => <li key={item}>{item}</li>)}</ul>
}

function CapabilityDetails({ capability }: { capability: PacCapability }) {
  return (
    <div className="min-w-0 space-y-4 break-words">
      <div>
        <h3 className="text-lg font-semibold">{capability.task}</h3>
        <p className="mt-1">{capability.description}</p>
        <p className="mt-2 text-sm">
          <strong>{capability.status === 'preview' ? 'Preview' : 'GA'}</strong>: {capability.statusNote}
        </p>
      </div>
      <dl className="grid min-w-0 gap-4 text-sm sm:grid-cols-2">
        <div><dt className="font-semibold">Identity</dt><dd className="mt-1">{capability.delegatedIdentity}</dd></div>
        <div><dt className="font-semibold">Prerequisites</dt><dd className="mt-1"><GuidanceList items={capability.prerequisites} /></dd></div>
        <div><dt className="font-semibold">Side effects</dt><dd className="mt-1"><GuidanceList items={capability.sideEffects} /></dd></div>
        <div><dt className="font-semibold">Version validation</dt><dd className="mt-1">{capability.versionValidation}</dd></div>
        <div><dt className="font-semibold">Expected postconditions to inspect</dt><dd className="mt-1"><GuidanceList items={capability.expectedPostconditions} /></dd></div>
        <div><dt className="font-semibold">Limits</dt><dd className="mt-1"><GuidanceList items={capability.limits} /></dd></div>
      </dl>
      <p className="text-xs">Documentation last reviewed <time dateTime={capability.lastReviewed}>{capability.lastReviewed}</time>.
        {' '}Documentation review is not validation of an installed PAC version or tenant operation.</p>
      <div className="flex flex-wrap gap-x-5 gap-y-1 text-sm">
        <a className={linkClass} href={capability.documentationUrl} target="_blank" rel="noopener noreferrer">Microsoft command reference (new tab)</a>
        <a className={linkClass} href={capability.pageAnchor}>Related readiness evidence</a>
        <a className={linkClass} href={capability.nativeUrl} target="_blank" rel="noopener noreferrer">Open native portal for review (new tab)</a>
      </div>
    </div>
  )
}

function ScriptPreparation({ request }: { request: HandoffRequest }) {
  const [prepared, setPrepared] = useState<PreparedHandoff | null>(null)
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')
  const [copying, setCopying] = useState(false)
  const mounted = useRef(true)
  const id = useId()
  const requirements = getHandoffRequirements(request)
  useEffect(() => {
    mounted.current = true
    return () => { mounted.current = false }
  }, [])

  function prepare() {
    setError('')
    setNotice('')
    setPrepared(null)
    try {
      setPrepared(prepareHandoff(request))
      setNotice('Script prepared for review only. Nothing has been executed.')
    } catch {
      setError('This script could not be prepared. Review the requirements and current scope before trying again.')
    }
  }

  async function copy() {
    if (!prepared || copying) return
    setError('')
    setNotice('')
    setCopying(true)
    try {
      if (!navigator.clipboard?.writeText) throw new Error('Clipboard unavailable')
      await navigator.clipboard.writeText(prepared.script)
      if (mounted.current) setNotice('Script copied. Review it before running locally; no operation has been executed by Portal 360.')
    } catch {
      if (mounted.current) setError('The script could not be copied. Use the download button or select the script text instead.')
    } finally {
      if (mounted.current) setCopying(false)
    }
  }

  function download() {
    if (!prepared) return
    setError('')
    setNotice('')
    try {
      const url = URL.createObjectURL(new Blob([prepared.script], { type: 'text/plain;charset=utf-8' }))
      try {
        const link = document.createElement('a')
        link.href = url
        link.download = prepared.filename
        document.body.appendChild(link)
        try { link.click() } finally { link.remove() }
      } finally {
        URL.revokeObjectURL(url)
      }
      setNotice('Script download requested. Confirm your browser saved it; downloading does not execute it.')
    } catch {
      setError('The script download could not be prepared. The script remains available to copy or select.')
    }
  }

  return (
    <div className="min-w-0 space-y-3">
      <div id={`${id}-requirements`} className="space-y-2 text-sm">
        {requirements.length > 0
          ? <><p className="flex items-center gap-2 font-medium"><SeverityIcon severity="warning" />Before you can prepare this script:</p><GuidanceList items={requirements} /></>
          : <p>Preparation only creates text in this tab. Review every step before running it on your own workstation.</p>}
      </div>
      <button type="button" className="portal-btn portal-btn-wrap portal-btn-primary min-h-11" onClick={prepare}
        disabled={requirements.length > 0} aria-describedby={`${id}-requirements`}>
        Prepare PowerShell handoff
      </button>
      {prepared && <div className="min-w-0 space-y-3">
        <h4 id={`${id}-script`} className="font-semibold">PowerShell script - not executed</h4>
        <p className="text-sm">The download contains only commands and reviewed identifiers or file paths, not portal credentials.
          Keep it private. Changing a scope, task, or input discards this script and its copy status.</p>
        <pre role="region" tabIndex={0} aria-labelledby={`${id}-script`}
          className="portal-strip max-h-96 min-w-0 max-w-full overflow-auto whitespace-pre-wrap rounded-lg border p-3 text-xs [overflow-wrap:anywhere] focus-visible:outline-2 focus-visible:outline-offset-2">
          <code>{prepared.script}</code>
        </pre>
        <div className="flex flex-wrap gap-3">
          <button type="button" className={buttonClass} onClick={() => void copy()} disabled={copying}>
            {copying ? 'Copying script...' : 'Copy script'}
          </button>
          <button type="button" className={buttonClass} onClick={download}>Download PowerShell script</button>
        </div>
      </div>}
      <p role="status" aria-live="polite" className="break-words text-sm">{notice}</p>
      {error && <Callout severity="critical" role="alert" prefix="Error:">{error}</Callout>}
    </div>
  )
}

function HandoffPanel(scope: HandoffScope) {
  const [selectedId, setSelectedId] = useState('deployment-settings')
  const [artifactPath, setArtifactPath] = useState('.\\solution.zip')
  const [settingsPath, setSettingsPath] = useState('.\\deployment-settings.json')
  const [exportPath, setExportPath] = useState('.\\solution-export.zip')
  const id = useId()
  const capability = PAC_CAPABILITIES.find(item => item.id === selectedId)
  if (!capability) return <Callout severity="critical" role="alert" prefix="Error:">This guided task is unavailable. Reload the readiness workspace.</Callout>
  const environment = capability.scope === 'source' ? scope.source : capability.scope === 'target' ? scope.target : null
  const request: HandoffRequest | null = capability.recipe ? {
    ...scope, recipe: capability.recipe,
    artifactPath: capability.recipe === 'deployment-settings' ? artifactPath : '',
    destinationPath: capability.recipe === 'deployment-settings' ? settingsPath : capability.recipe === 'source-solution-export' ? exportPath : '',
  } : null

  return (
    <section className="portal-card min-w-0 space-y-5 rounded-xl border p-5 sm:p-6" aria-labelledby={`${id}-heading`}>
      <div>
        <h2 id={`${id}-heading`} className="text-xl font-semibold">Guided PAC tasks and safe handoffs</h2>
        <p className="mt-2 text-sm">Browse tasks before choosing an environment. Only the four reviewed script recipes are available;
          there is no command box, automatic execution, or direct deployment from this workspace.</p>
        <p className="mt-2 text-sm">{PAC_CATALOG_REVIEW_NOTICE}</p>
      </div>
      <div>
        <label htmlFor={`${id}-task`} className="block font-medium">Guided task</label>
        <select id={`${id}-task`} className={controlClass} value={selectedId} onChange={event => setSelectedId(event.target.value)}>
          {PAC_CAPABILITIES.map(item => <option key={item.id} value={item.id}>{item.task}{item.status === 'preview' ? ' (preview)' : ''}</option>)}
        </select>
      </div>
      <CapabilityDetails capability={capability} />
      <div className="portal-strip min-w-0 space-y-2 rounded-lg border p-3 text-sm [overflow-wrap:anywhere]">
        <h3 className="font-semibold">{capability.scope === 'local' ? 'Local-only scope' : `${capability.scope === 'source' ? 'Source' : 'Target'} environment scope`}</h3>
        {capability.scope === 'local'
          ? <p>No sign-in, upload, or tenant operation. Review the local input and output paths below.</p>
          : <>
            <p>Tenant: {scope.tenantId || 'Not selected'}</p>
            <p>{capability.scope === 'source' ? 'Source' : 'Target'}: {environment ? `${environment.displayName} (${environment.id})` : 'Not selected'}</p>
            <p>Dataverse URL: {environment?.instanceUrl ?? 'Not available'}</p>
          </>}
        {capability.id === 'source-solution-export' && <p>Source solution: {scope.solution
          ? `${scope.solution.displayName} / ${scope.solution.uniqueName} / ${scope.solution.version} (${scope.solution.isManaged ? 'installed managed - export blocked' : 'unmanaged'})`
          : 'Not selected'}</p>}
        <p>Native links open a fixed Microsoft portal, not a tenant-specific deep link. Verify the account, tenant, environment,
          and exact resource there before acting; your existing browser session may point elsewhere.</p>
      </div>
      {request ? <div className="min-w-0 space-y-4">
        {capability.recipe === 'deployment-settings' && <div>
          <label htmlFor={`${id}-artifact`} className="block font-medium">Local solution ZIP path</label>
          <input id={`${id}-artifact`} className={controlClass} value={artifactPath} maxLength={240} spellCheck={false}
            onChange={event => setArtifactPath(event.target.value)} aria-describedby={`${id}-path-help`} />
        </div>}
        {(capability.recipe === 'deployment-settings' || capability.recipe === 'source-solution-export') && <div>
          <label htmlFor={`${id}-destination`} className="block font-medium">
            {capability.recipe === 'deployment-settings' ? 'New local settings JSON path' : 'New local export ZIP path'}
          </label>
          <input id={`${id}-destination`} className={controlClass} maxLength={240} spellCheck={false}
            value={capability.recipe === 'deployment-settings' ? settingsPath : exportPath}
            onChange={event => capability.recipe === 'deployment-settings' ? setSettingsPath(event.target.value) : setExportPath(event.target.value)}
            aria-describedby={`${id}-path-help`} />
          <p id={`${id}-path-help`} className="mt-2 text-sm">
            Use a literal local path beginning with .\ or a drive letter. No network paths, traversal, wildcards, or credentials.
            The destination folder must already exist and the output file must not exist. The script asks you to confirm the write.
          </p>
        </div>}
        {capability.scope !== 'local' && <p className="text-sm">
          Connected scripts create a unique local user profile with explicit tenant and environment arguments. You must compare
          PAC&apos;s displayed identity and environment and confirm them before the scoped operation. If either cannot be verified, stop.
          Do not switch PAC profiles or run another PAC process during the handoff.
        </p>}
        <div className="flex flex-wrap gap-x-5 text-sm">
          <a className={linkClass} href={PAC_DOCUMENTATION.installation} target="_blank" rel="noopener noreferrer">PAC installation and version guidance (new tab)</a>
          {capability.scope !== 'local' && <a className={linkClass} href={PAC_DOCUMENTATION.auth} target="_blank" rel="noopener noreferrer">Delegated sign-in and profiles (new tab)</a>}
        </div>
        <ScriptPreparation key={JSON.stringify(request)} request={request} />
      </div> : <p className="text-sm">
        Native review only: no script can be prepared for this task. Use the Microsoft reference and native portal links above,
        then return to the related evidence section. Import, publication, policy changes, and deployment still require their existing controls.
      </p>}
    </section>
  )
}

export default function GuidedHandoffs(props: HandoffScope) {
  return <HandoffPanel key={handoffScopeKey(props)} {...props} />
}
