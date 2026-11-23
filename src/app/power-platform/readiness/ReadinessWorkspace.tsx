'use client'

import { lazy, Suspense, useEffect, useRef, useState, type FormEvent } from 'react'
import { TENANT_SWITCH_STARTED } from '@/lib/tenant-switch'
import { ClipboardDocumentCheckIcon } from '@heroicons/react/24/outline'
import PageHeader from '@/app/components/PageHeader'
import {
  EnvironmentListResponseSchema, SolutionListResponseSchema, ReadinessAssessmentSchema,
  type EnvironmentListResponse, type SolutionListResponse, type ReadinessAssessment,
} from '@/lib/power-platform/readiness/contracts'
import type { CheckerReport } from '@/lib/power-platform/readiness/checker-report'
import CheckerEvidence from './components/CheckerEvidence'
import GuidedHandoffs from './components/GuidedHandoffs'
import ReleaseEvidencePanel from './components/ReleaseEvidencePanel'
import { Callout, Pending, SeverityBadge, SeveritySummary } from './components/Severity'
import { countBySeverity, sortBySeverity, statusSeverity, type Severity } from '@/lib/power-platform/readiness/severity'
import type { SolutionAnalysisResponse } from '@/lib/power-platform/solution-analysis/types'

const SolutionAnalysisClient = lazy(() => import('../solutions/analyze/SolutionAnalysisClient'))

const statusLabels = {
  blocked: 'Blocked',
  'needs-configuration': 'Needs configuration',
  'evidence-incomplete': 'Evidence incomplete',
  'ready-for-review': 'Ready for review',
  incomplete: 'Evidence incomplete',
  info: 'Information',
}

function requestError(status: number): string {
  if (status === 401) return 'Sign in again or complete the required delegated consent before reloading evidence.'
  if (status === 403) return 'Your account cannot access the selected tenant or environment. No broader identity was used.'
  if (status === 409) return 'This tenant or environment is not supported by the current delegated provider connection.'
  if (status === 400) return 'The selected scope is invalid. Choose the source, solution, and target again.'
  return 'Evidence could not be loaded. Retry or review the resource in its native portal.'
}

function endpoint(path: string, params: Record<string, string | undefined>): string {
  const search = new URLSearchParams()
  for (const [key, value] of Object.entries(params)) if (value) search.set(key, value)
  return `/api/power-platform/readiness/${path}?${search}`
}

export default function ReadinessWorkspace({
  requestedTenantId, initialSourceId = '', initialTargetId = '', initialSolutionId = '',
}: {
  requestedTenantId?: string
  initialSourceId?: string
  initialTargetId?: string
  initialSolutionId?: string
}) {
  const [environments, setEnvironments] = useState<EnvironmentListResponse | null>(null)
  const [solutions, setSolutions] = useState<SolutionListResponse | null>(null)
  const [sourceId, setSourceId] = useState(initialSourceId)
  const [targetId, setTargetId] = useState(initialTargetId)
  const [solutionId, setSolutionId] = useState(initialSolutionId)
  const [assessment, setAssessment] = useState<ReadinessAssessment | null>(null)
  const [checker, setChecker] = useState<CheckerReport | null>(null)
  const [envError, setEnvError] = useState('')
  const [solutionError, setSolutionError] = useState('')
  const [assessmentError, setAssessmentError] = useState('')
  const [exportError, setExportError] = useState('')
  const [loadingEnvs, setLoadingEnvs] = useState(true)
  const [loadingSolutions, setLoadingSolutions] = useState(false)
  const [assessing, setAssessing] = useState(false)
  const [blocked, setBlocked] = useState(false)
  const [reload, setReload] = useState(0)
  const [showReleaseEvidence, setShowReleaseEvidence] = useState(false)
  const [showPortalAnalysis, setShowPortalAnalysis] = useState(false)
  const [portalAnalysis, setPortalAnalysis] = useState<SolutionAnalysisResponse | null>(null)
  const version = useRef(0)
  const requests = useRef(new Set<AbortController>())
  const assessmentRequest = useRef<AbortController | null>(null)
  const solutionRequest = useRef<AbortController | null>(null)
  const resultHeading = useRef<HTMLHeadingElement>(null)

  const tenantId = environments?.tenantId ?? requestedTenantId ?? ''
  const source = environments?.environments.find(env => env.id === sourceId) ?? null
  const target = environments?.environments.find(env => env.id === targetId) ?? null
  const solution = solutions?.solutions.find(item => item.id === solutionId) ?? null
  const scopeKey = `${tenantId}|${sourceId}|${targetId}|${solutionId}`

  useEffect(() => {
    const activeRequests = requests.current
    const invalidate = () => {
      version.current += 1
      for (const controller of activeRequests) controller.abort()
      setBlocked(true)
      setAssessment(null)
      setChecker(null)
      setEnvironments(null)
      setSolutions(null)
      setShowReleaseEvidence(false)
      setPortalAnalysis(null)
      setShowPortalAnalysis(false)
    }
    const restoreScope = () => {
      version.current += 1
      for (const controller of activeRequests) controller.abort()
      const params = new URLSearchParams(window.location.search)
      const value = (name: string) => params.getAll(name).length === 1 ? params.get(name) ?? '' : ''
      setSourceId(value('sourceEnvironmentId'))
      setTargetId(value('targetEnvironmentId'))
      setSolutionId(value('solutionId'))
      setAssessment(null)
      setChecker(null)
      setSolutions(null)
      setAssessing(false)
      setAssessmentError('')
      setExportError('')
      setShowReleaseEvidence(false)
      setPortalAnalysis(null)
      setShowPortalAnalysis(false)
      setReload(current => current + 1)
    }
    window.addEventListener(TENANT_SWITCH_STARTED, invalidate)
    window.addEventListener('popstate', restoreScope)
    return () => {
      window.removeEventListener(TENANT_SWITCH_STARTED, invalidate)
      window.removeEventListener('popstate', restoreScope)
      for (const controller of activeRequests) controller.abort()
    }
  }, [])

  useEffect(() => {
    if (blocked) return
    const controller = new AbortController()
    requests.current.add(controller)
    async function load() {
      setLoadingEnvs(true)
      setEnvError('')
      setEnvironments(null)
      try {
        const response = await fetch(endpoint('environments', { tenant: requestedTenantId }), { signal: controller.signal, cache: 'no-store' })
        if (!response.ok) throw new Error(requestError(response.status))
        const parsed = EnvironmentListResponseSchema.safeParse(await response.json())
        if (!parsed.success) throw new Error('The environment inventory was invalid. No target can be selected from it.')
        if (!controller.signal.aborted) setEnvironments(parsed.data)
      } catch (error) {
        if (!controller.signal.aborted) setEnvError(error instanceof Error ? error.message : 'Unable to load environments.')
      } finally {
        requests.current.delete(controller)
        if (!controller.signal.aborted) setLoadingEnvs(false)
      }
    }
    void load()
    return () => controller.abort()
  }, [requestedTenantId, reload, blocked])

  useEffect(() => {
    if (!source || blocked) return
    const controller = new AbortController()
    solutionRequest.current = controller
    requests.current.add(controller)
    async function load() {
      setLoadingSolutions(true)
      setSolutionError('')
      setSolutions(null)
      try {
        const response = await fetch(endpoint('solutions', { tenant: tenantId, environmentId: sourceId }), { signal: controller.signal, cache: 'no-store' })
        if (!response.ok) throw new Error(requestError(response.status))
        const parsed = SolutionListResponseSchema.safeParse(await response.json())
        if (!parsed.success) throw new Error('The solution inventory was invalid. Refresh before continuing.')
        if (!controller.signal.aborted) setSolutions(parsed.data)
      } catch (error) {
        if (!controller.signal.aborted) setSolutionError(error instanceof Error ? error.message : 'Unable to load solutions.')
      } finally {
        requests.current.delete(controller)
        if (!controller.signal.aborted) setLoadingSolutions(false)
      }
    }
    void load()
    return () => controller.abort()
  }, [source, sourceId, tenantId, blocked, reload])

  function clearAssessment() {
    version.current += 1
    assessmentRequest.current?.abort()
    setAssessment(null)
    setAssessing(false)
    setAssessmentError('')
    setExportError('')
  }

  function selectScope(field: 'sourceEnvironmentId' | 'targetEnvironmentId' | 'solutionId', value: string) {
    clearAssessment()
    setChecker(null)
    setPortalAnalysis(null)
    setShowPortalAnalysis(false)
    if (field === 'sourceEnvironmentId') {
      solutionRequest.current?.abort()
      setSourceId(value)
      setSolutionId('')
      setSolutions(null)
      setSolutionError('')
      setLoadingSolutions(false)
    } else if (field === 'targetEnvironmentId') setTargetId(value)
    else setSolutionId(value)
    const url = new URL(window.location.href)
    if (value) url.searchParams.set(field, value)
    else url.searchParams.delete(field)
    if (field === 'sourceEnvironmentId') url.searchParams.delete('solutionId')
    window.history.replaceState(null, '', url)
  }

  async function assess(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!source || !target || !solution || assessing || blocked) return
    clearAssessment()
    const requestVersion = version.current
    const controller = new AbortController()
    assessmentRequest.current = controller
    requests.current.add(controller)
    setAssessing(true)
    try {
      const response = await fetch(endpoint('assessment', {
        tenant: tenantId, sourceEnvironmentId: source.id, targetEnvironmentId: target.id, solutionId: solution.id,
      }), { signal: controller.signal, cache: 'no-store' })
      if (!response.ok) throw new Error(requestError(response.status))
      const parsed = ReadinessAssessmentSchema.safeParse(await response.json())
      if (!parsed.success) throw new Error('The assessment response was invalid. No readiness conclusion is available.')
      if (parsed.data.tenantId !== tenantId || parsed.data.source.id !== source.id ||
          parsed.data.target.id !== target.id || parsed.data.solution.id !== solution.id) {
        throw new Error('The returned evidence did not match the reviewed scope. Refresh before continuing.')
      }
      if (!controller.signal.aborted && requestVersion === version.current) setAssessment(parsed.data)
    } catch (error) {
      if (!controller.signal.aborted && requestVersion === version.current) {
        setAssessmentError(error instanceof Error ? error.message : 'Unable to assess this solution.')
      }
    } finally {
      requests.current.delete(controller)
      if (!controller.signal.aborted && requestVersion === version.current) setAssessing(false)
    }
  }

  useEffect(() => { if (assessment) resultHeading.current?.focus() }, [assessment])

  function exportEvidence() {
    if (!assessment) return
    setExportError('')
    try {
      const data = {
        format: 'portal360.readiness.v1', assessment, importedChecker: checker,
        portalAnalysis: portalAnalysis ? {
          manifest: portalAnalysis.metadata.manifest,
          statistics: portalAnalysis.metadata.statistics,
          warnings: portalAnalysis.metadata.warnings,
          analysisError: portalAnalysis.analysisError,
          matchesSelectedNameAndVersion: portalAnalysis.metadata.manifest.uniqueName === assessment.solution.uniqueName &&
            portalAnalysis.metadata.manifest.version === assessment.solution.version,
          notice: 'Name/version matching does not prove the uploaded bytes match the current source solution.',
        } : null,
        notice: 'Point-in-time evidence, not deployment approval. Imported Checker scope and provenance are unverified. Keep this file private.',
      }
      const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }))
      try {
        const link = document.createElement('a')
        link.href = url
        link.download = 'portal360-readiness.json'
        link.click()
      } finally {
        URL.revokeObjectURL(url)
      }
    } catch {
      setExportError('The evidence file could not be downloaded. The report remains available.')
    }
  }

  if (blocked) return <section className="portal-card mx-auto my-6 max-w-3xl space-y-4 rounded-xl border p-6">
    <PageHeader eyebrow="Power Platform" title="Power Platform readiness" icon={ClipboardDocumentCheckIcon} accent="emerald" className="mb-0" />
    <Callout severity="warning" role="alert">Tenant selection changed. Previous evidence and handoffs have been discarded. Reload after the switch completes.</Callout>
    <a className="portal-btn portal-btn-wrap portal-btn-primary min-h-11" href="/power-platform/readiness">Reload readiness workspace</a>
  </section>

  const severityCounts = assessment ? countBySeverity(assessment.findings) : null
  const overallSeverity: Severity | null = assessment ? statusSeverity(assessment.status) : null
  const analysisCritical = portalAnalysis?.metadata.statistics.criticalFindings ?? 0
  const analysisHigh = portalAnalysis?.metadata.statistics.highFindings ?? 0
  const analysisMatches = !!portalAnalysis && portalAnalysis.metadata.manifest.uniqueName === solution?.uniqueName &&
    portalAnalysis.metadata.manifest.version === solution?.version
  const analysisSeverity: Severity = analysisCritical > 0 ? 'critical' : analysisHigh > 0 || !analysisMatches ? 'warning' : 'info'
  const navLinkClass = 'portal-pill inline-flex min-h-11 items-center rounded-full border px-4 py-2 font-medium no-underline hover:underline'

  return (
    <div className="portal-surface mx-auto min-w-0 max-w-7xl space-y-6 p-4 sm:p-6">
      <div className="space-y-3">
        <PageHeader
          eyebrow="Power Platform"
          title="Power Platform readiness"
          description="Review deployment prerequisites, configuration differences, and connection impact before changing an environment. Prepare reviewed handoffs and inspect release evidence without running commands or deploying from this workspace."
          icon={ClipboardDocumentCheckIcon}
          accent="emerald"
          className="mb-0"
          scope={tenantId ? `Tenant ${tenantId}` : undefined}
        />
        <nav aria-label="Readiness sections" className="flex flex-wrap gap-2 text-sm">
          <a className={navLinkClass} href="#readiness-scope">Solution assessment</a>
          <a className={navLinkClass} href="#checker-evidence">Checker evidence</a>
          <a className={navLinkClass} href="#portal-analysis">Portal analysis</a>
          <a className={navLinkClass} href="#guided-handoffs">Guided actions</a>
          <a className={navLinkClass} href="#release-evidence">Release and evaluation evidence</a>
        </nav>
      </div>
      <form onSubmit={event => void assess(event)} id="readiness-scope" className="portal-card scroll-mt-24 space-y-5 rounded-xl border p-5 sm:p-6">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0"><h2 className="text-xl font-semibold">Choose the exact deployment scope</h2>
            <p className="mt-1 break-all text-sm">Tenant: {tenantId || 'Loading authorized tenant...'}</p></div>
          <button type="button" className="portal-btn portal-btn-wrap portal-btn-secondary min-h-11" disabled={loadingEnvs}
            onClick={() => { clearAssessment(); setSolutions(null); setReload(value => value + 1) }}>Refresh inventory</button>
        </div>
        {loadingEnvs && <Pending>Loading authorized environments...</Pending>}
        {envError && <Callout severity="critical" role="alert" prefix="Error:">{envError}</Callout>}
        {environments && !environments.complete && <Callout severity="warning" role="status" prefix="Partial inventory:">Environment inventory is partial. Missing environments are not proof of missing access or resources.</Callout>}
        {environments?.environments.length === 0 && <Callout severity="unknown">No environments are available to this delegated identity.</Callout>}
        <div className="grid min-w-0 gap-4 md:grid-cols-2 xl:grid-cols-3">
          <div className="min-w-0">
            <label htmlFor="readiness-source" className="block font-medium">Source environment</label>
            <select id="readiness-source" className="portal-input mt-2 min-h-11 w-full rounded-lg border p-2" value={sourceId}
              disabled={loadingEnvs || !environments} onChange={event => selectScope('sourceEnvironmentId', event.target.value)}>
              <option value="">Select source</option>
              {sourceId && !source && <option value={sourceId} disabled>Requested source is not available</option>}
              {environments?.environments.map(env => <option key={env.id} value={env.id} disabled={!env.instanceUrl}>{env.displayName} ({env.id}){!env.instanceUrl ? ' - no Dataverse' : ''}</option>)}
            </select>
            {source && <p className="mt-1 break-all text-xs">{source.id}</p>}
          </div>
          <div className="min-w-0">
            <label htmlFor="readiness-solution" className="block font-medium">Source solution</label>
            <select id="readiness-solution" className="portal-input mt-2 min-h-11 w-full rounded-lg border p-2" value={solutionId}
              disabled={!source || loadingSolutions || !solutions} onChange={event => selectScope('solutionId', event.target.value)}>
              <option value="">Select solution</option>
              {solutionId && !solution && <option value={solutionId} disabled>Requested solution is not available</option>}
              {solutions?.solutions.map(item => <option key={item.id} value={item.id}>{item.displayName} ({item.version}){item.isManaged ? ' - managed' : ''}</option>)}
            </select>
            <div className="mt-2 space-y-2">
              {loadingSolutions && <Pending>Loading source solutions...</Pending>}
              {solutionError && <Callout severity="critical" role="alert" prefix="Error:">{solutionError}</Callout>}
              {solutions && !solutions.complete && <Callout severity="warning" prefix="Partial inventory:">Solution inventory is partial.</Callout>}
            </div>
          </div>
          <div className="min-w-0 md:col-span-2 xl:col-span-1">
            <label htmlFor="readiness-target" className="block font-medium">Target environment</label>
            <select id="readiness-target" className="portal-input mt-2 min-h-11 w-full rounded-lg border p-2" value={targetId}
              disabled={loadingEnvs || !environments} onChange={event => selectScope('targetEnvironmentId', event.target.value)}>
              <option value="">Select target</option>
              {targetId && !target && <option value={targetId} disabled>Requested target is not available</option>}
              {environments?.environments.map(env => <option key={env.id} value={env.id} disabled={!env.instanceUrl}>{env.displayName} ({env.id}){!env.instanceUrl ? ' - no Dataverse' : ''}</option>)}
            </select>
            {target && <p className="mt-1 break-all text-xs">{target.id}</p>}
          </div>
        </div>
        <Callout severity="info">Reads run as you. Missing permission, unsupported APIs, and truncated data are not treated as a clean assessment.
          Configuration differences are source-to-target observations, not compliance against an approved baseline.</Callout>
        <button className="portal-btn portal-btn-wrap portal-btn-primary min-h-11" disabled={!source || !target || !solution || assessing || loadingEnvs || loadingSolutions}
          type="submit"
        >
          {assessing ? 'Assessing selected scope...' : 'Assess deployment readiness'}
        </button>
        {assessing && <Pending>Collecting fresh evidence for the selected solution and environments...</Pending>}
        {assessmentError && <Callout severity="critical" role="alert" prefix="Assessment failed:">{assessmentError}</Callout>}
      </form>
      {assessment && severityCounts && overallSeverity && <section className="portal-card scroll-mt-24 space-y-5 rounded-xl border p-5 sm:p-6" aria-labelledby="assessment-heading">
        <div className={`portal-severity-surface portal-severity-${overallSeverity} space-y-2 p-4`}>
          <SeverityBadge severity={overallSeverity} />
          <h2 id="assessment-heading" ref={resultHeading} tabIndex={-1} className="break-words text-xl font-semibold [overflow-wrap:anywhere]">
            {statusLabels[assessment.status]}: {assessment.solution.displayName}
          </h2>
          <p className="break-words [overflow-wrap:anywhere]">{assessment.source.displayName} to {assessment.target.displayName} / version {assessment.solution.version}</p>
          <p className="text-sm">Collected {new Date(assessment.capturedAt).toLocaleString()}. {assessment.complete ? 'Collected evidence is complete within the reported coverage.' : 'Some evidence is unavailable or incomplete.'}
            {' '}This is not a deployment approval or guarantee of import success.</p>
        </div>
        <SeveritySummary label="Findings by severity" items={[
          { severity: 'critical', label: 'Critical (blocked)', count: severityCounts.critical },
          { severity: 'warning', label: 'Needs configuration', count: severityCounts.warning },
          { severity: 'unknown', label: 'Evidence incomplete', count: severityCounts.unknown },
          { severity: 'info', label: 'Information', count: severityCounts.info },
        ]} />
        <div className="flex flex-wrap gap-3">
          <button type="button" className="portal-btn portal-btn-wrap portal-btn-secondary min-h-11" onClick={exportEvidence}>Download evidence JSON</button>
          <a className="portal-btn portal-btn-wrap portal-btn-secondary min-h-11" href="/power-platform/solutions/analyze">Analyze a solution ZIP</a>
        </div>
        <p className="text-xs">Downloaded evidence contains environment and component metadata. Keep it private.</p>
        {exportError && <Callout severity="critical" role="alert" prefix="Download failed:">{exportError}</Callout>}
        {assessment.findings.length === 0
          ? <Callout severity={assessment.complete ? 'info' : 'unknown'}>
            {assessment.complete
              ? 'No findings were reported for this scope. This is not a deployment approval.'
              : 'No findings were returned, but evidence is incomplete. Do not treat this as a clean result.'}
          </Callout>
          : <ol aria-label="Findings, most severe first" className="space-y-3">{sortBySeverity(assessment.findings).map(finding => {
            const severity = statusSeverity(finding.status)
            return <li key={finding.id} className={`portal-severity-surface portal-severity-${severity} min-w-0 space-y-2 p-4`}>
              <div className="flex flex-wrap items-start gap-x-3 gap-y-2">
                <SeverityBadge severity={severity} />
                <h3 className="min-w-0 flex-1 basis-56 break-words font-semibold [overflow-wrap:anywhere]">{statusLabels[finding.status]}: {finding.title}</h3>
              </div>
              <p className="whitespace-pre-wrap break-words text-sm [overflow-wrap:anywhere]">{finding.detail}</p>
              <p className="break-words text-xs [overflow-wrap:anywhere]">Evidence: {finding.source} / {finding.category}</p>
              {finding.affectedComponents.length > 0 && <p className="break-words text-sm [overflow-wrap:anywhere]">Affected components: {finding.affectedComponents.join(', ')}</p>}
            </li>
          })}</ol>}
        <div className="flex flex-wrap gap-x-6 gap-y-2 text-sm">
          <a href="/power-platform/dlp-impact" className="underline">Review DLP impact</a>
          <a href="/power-platform/tenant-drift" className="underline">Review approved tenant baseline</a>
          <a href="/power-platform/environments" className="underline">Existing environment and solution operations</a>
        </div>
      </section>}
      <div id="checker-evidence" className="scroll-mt-24">
        <CheckerEvidence key={scopeKey} onChange={setChecker} />
      </div>
      <section id="portal-analysis" className="portal-card scroll-mt-24 space-y-4 rounded-xl border p-5 sm:p-6">
        <h2 className="text-xl font-semibold">Solution artifact review</h2>
        <p className="text-sm">Optionally analyze a solution ZIP using the existing Portal 360 analyzer.
          Unlike SARIF import, this uploads your solution to the portal and sends its bounded analysis brief to the configured AI service.
          It does not submit the solution to Microsoft Checker or deploy it.</p>
        <button type="button" className="portal-btn portal-btn-wrap portal-btn-secondary min-h-11" aria-expanded={showPortalAnalysis}
          aria-controls="portal-analysis-content" onClick={() => setShowPortalAnalysis(value => !value)}>
          {showPortalAnalysis ? 'Close solution analyzer' : 'Open solution analyzer'}
        </button>
        {portalAnalysis && <Callout severity={analysisSeverity} role="status">
          {analysisMatches
            ? 'The artifact name and version match the selected solution; identical source bytes have not been established.'
            : 'The analyzed artifact has not been matched to the selected solution and version. Do not use it to approve this deployment.'}
          {' '}{analysisCritical} critical and {analysisHigh} high findings reported.
        </Callout>}
        {showPortalAnalysis && <div id="portal-analysis-content">
          <Suspense fallback={<Pending>Loading solution analyzer...</Pending>}>
            <SolutionAnalysisClient key={scopeKey} embedded onResult={setPortalAnalysis} />
          </Suspense>
        </div>}
      </section>
      <div id="guided-handoffs" className="scroll-mt-24">
        <GuidedHandoffs key={scopeKey} tenantId={tenantId} source={source} target={target} solution={solution} />
      </div>
      <section id="release-evidence" className="portal-card scroll-mt-24 space-y-4 rounded-xl border p-5 sm:p-6">
        <h2 className="text-xl font-semibold">Release and agent-evaluation evidence</h2>
        <p className="text-sm">Inspect existing pipeline deployments and Copilot Studio evaluation results. Opening this panel does not deploy, publish, or run an evaluation.</p>
        <button type="button" className="portal-btn portal-btn-wrap portal-btn-secondary min-h-11" aria-expanded={showReleaseEvidence}
          aria-controls="release-evidence-content" disabled={!environments}
          onClick={() => setShowReleaseEvidence(value => !value)}>{showReleaseEvidence ? 'Close release evidence' : 'Open release evidence'}</button>
        {showReleaseEvidence && environments && <div id="release-evidence-content">
          <ReleaseEvidencePanel key={scopeKey} tenantId={tenantId} environments={environments.environments} defaultEnvironmentId={targetId || sourceId} />
        </div>}
      </section>
    </div>
  )
}
