'use client'

import { useEffect, useId, useRef, useState } from 'react'
import { z } from 'zod'
import { TENANT_SWITCH_STARTED } from '@/lib/tenant-switch'
import {
  EvaluationEvidenceSchema, EvaluationQuerySchema, PipelineEvidenceSchema,
  RELEASE_EVIDENCE_LINKS, ReleaseQuerySchema,
  type EvaluationEvidence, type PipelineEvidence,
} from '@/lib/power-platform/readiness/release-contracts'

import {
  evaluationOutcomeSeverity, evaluationStateSeverity, evidenceStatusSeverity, pipelineStatusSeverity, type Severity,
} from '@/lib/power-platform/readiness/severity'
import { Callout, Pending, SeverityBadge } from './Severity'
import { DataTable, type DataTableColumn } from '@/components/ui/data-table'

interface Environment {
  id: string
  displayName: string
  instanceUrl: string | null
}

interface ReleaseEvidencePanelProps {
  tenantId: string
  environments: Environment[]
  defaultEnvironmentId?: string
}

function useEvidence<T>(schema: z.ZodType<T>, matchesScope: (value: T) => boolean) {
  const [data, setData] = useState<T | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)
  const pending = useRef<AbortController | null>(null)
  const invalidated = useRef(false)
  useEffect(() => {
    const invalidate = () => {
      invalidated.current = true
      pending.current?.abort()
      pending.current = null
      setData(null)
      setError(null)
      setLoading(false)
    }
    window.addEventListener(TENANT_SWITCH_STARTED, invalidate)
    return () => {
      pending.current?.abort()
      window.removeEventListener(TENANT_SWITCH_STARTED, invalidate)
    }
  }, [])

  async function load(url: string) {
    if (invalidated.current) {
      setError('Tenant context changed. Reload the readiness workspace before loading evidence.')
      return
    }
    pending.current?.abort()
    const controller = new AbortController()
    pending.current = controller
    setData(null)
    setError(null)
    setLoading(true)
    try {
      const response = await fetch(url, { cache: 'no-store', signal: controller.signal })
      const body: unknown = await response.json()
      if (controller.signal.aborted || pending.current !== controller) return
      if (!response.ok) {
        const consent = z.object({ consentRequired: z.literal(true) }).safeParse(body).success
        setError(response.status === 401
          ? consent ? 'Delegated consent is required. Review the documented permissions with your administrator.' : 'Sign in again before loading evidence.'
          : response.status === 403 ? 'Access denied for this tenant, environment, or agent. No evidence was loaded.'
          : response.status === 404 || response.status === 409 ? 'Evidence is unavailable for this scope. Use the native experience; an unavailable result is not an empty history.'
          : 'Evidence could not be loaded. No readiness or passing result can be inferred.')
        return
      }
      const parsed = schema.safeParse(body)
      if (!parsed.success || !matchesScope(parsed.data)) {
        setError('The evidence response was invalid or did not match the selected scope.')
        return
      }
      setData(parsed.data)
    } catch {
      if (!controller.signal.aborted) setError('Evidence could not be loaded. Retry or use the native experience.')
    } finally {
      if (!controller.signal.aborted && pending.current === controller) setLoading(false)
    }
  }
  return { data, error, loading, load }
}

function EnvironmentPicker({ label, environments, defaultEnvironmentId, onChange }: {
  label: string
  environments: Environment[]
  defaultEnvironmentId?: string
  onChange: (id: string) => void
}) {
  const id = useId()
  const knownDefault = environments.some(environment => environment.id === defaultEnvironmentId)
  const [selected, setSelected] = useState(knownDefault ? defaultEnvironmentId ?? '' : '')
  const [manual, setManual] = useState(knownDefault ? '' : defaultEnvironmentId ?? '')
  return (
    <div className="space-y-2">
      <label className="block font-medium" htmlFor={id}>{label}</label>
      <select id={id} className="portal-input min-h-11 w-full" value={selected}
        onChange={event => {
          setSelected(event.target.value)
          onChange(event.target.value || manual)
        }}>
        <option value="">Enter an environment ID</option>
        {environments.map(environment => (
          <option key={environment.id} value={environment.id}>{environment.displayName} ({environment.id})</option>
        ))}
      </select>
      {!selected && <>
        <label className="block text-sm" htmlFor={`${id}-manual`}>{label} ID (GUID or Default-GUID)</label>
        <input id={`${id}-manual`} className="portal-input min-h-11 w-full" value={manual} maxLength={44}
          autoComplete="off" spellCheck={false}
          onChange={event => { setManual(event.target.value); onChange(event.target.value) }} />
      </>}
    </div>
  )
}

function RequestStatus({ loading, error }: { loading: boolean; error: string | null }) {
  if (error) return <Callout severity="critical" role="alert" prefix="Error:">{error}</Callout>
  if (loading) return <Pending>Loading evidence...</Pending>
  return <p role="status" className="sr-only" />
}

function StatusCell({ label, severity }: { label: string; severity: Severity | null }) {
  return severity ? <SeverityBadge severity={severity} label={label} /> : <>{label}</>
}

type PipelineRow = PipelineEvidence['rows'][number]
type EvaluationRun = EvaluationEvidence['runs'][number]

const PIPELINE_COLUMNS: DataTableColumn<PipelineRow>[] = [
  {
    key: 'name',
    header: 'Stage run / artifact',
    rowHeader: true,
    className: 'align-top max-w-sm break-words',
    cell: row => (
      <>
        {row.name}<span className="block">{row.artifactName ?? 'Unknown artifact'} / {row.artifactVersion ?? 'Unknown version'}</span>
        <span className="block break-all text-xs">{row.id}</span>
      </>
    ),
    exportValue: row => row.name,
  },
  {
    key: 'stageStatus',
    header: 'Stage status',
    className: 'align-top',
    cell: row => <StatusCell label={row.stageStatus} severity={pipelineStatusSeverity(row.stageStatus)} />,
    exportValue: row => row.stageStatus,
  },
  { key: 'operation', header: 'Operation', className: 'align-top', cell: row => row.operation },
  {
    key: 'operationStatus',
    header: 'Operation status',
    className: 'align-top',
    cell: row => <StatusCell label={row.operationStatus} severity={pipelineStatusSeverity(row.operationStatus)} />,
    exportValue: row => row.operationStatus,
  },
  {
    key: 'startedAt',
    header: 'Started / ended (UTC)',
    className: 'align-top',
    cell: row => <>{row.startedAt ?? 'Unknown'}<br />{row.endedAt ?? 'Not reported'}</>,
  },
]

const EVALUATION_COLUMNS: DataTableColumn<EvaluationRun>[] = [
  {
    key: 'id',
    header: 'Run / test set',
    rowHeader: true,
    className: 'align-top break-all',
    cell: run => <>{run.id}<span className="block text-xs">Test set: {run.testSetId}</span></>,
    exportValue: run => run.id,
  },
  {
    key: 'state',
    header: 'Execution state',
    className: 'align-top',
    cell: run => <StatusCell label={run.state} severity={evaluationStateSeverity(run.state)} />,
    exportValue: run => run.state,
  },
  {
    key: 'outcome',
    header: 'Case outcome',
    className: 'align-top',
    cell: run => (
      <>
        <SeverityBadge severity={evaluationOutcomeSeverity(run.outcome)} label={run.outcome} />
        {run.partial && <span className="mt-1 block text-xs">(partial evidence)</span>}
      </>
    ),
    exportValue: run => run.outcome,
  },
  {
    key: 'counts',
    header: 'Case counts',
    className: 'align-top',
    cell: run => (
      <>
        {run.passed} passed, {run.failed} failed, {run.errors} errors, {run.unknown} unknown
        <span className="block">{run.returnedTestCases} returned / {run.totalTestCases ?? 'unknown'} total</span>
      </>
    ),
  },
  {
    key: 'startedAt',
    header: 'Started / ended (UTC)',
    className: 'align-top',
    cell: run => <>{run.startedAt ?? 'Unknown'}<br />{run.endedAt ?? 'Not reported'}</>,
  },
]

function EvidenceStamp({ evidence }: { evidence: PipelineEvidence | EvaluationEvidence }) {
  return (
    <div className="space-y-2 text-sm">
      <Callout severity={evidenceStatusSeverity(evidence.status)} role="status">
        Evidence status: {evidence.status}. Retrieved <time dateTime={evidence.retrievedAt}>{evidence.retrievedAt}</time>.
      </Callout>
      <p className="break-all">Environment: {evidence.environmentId}</p>
      <p className="break-words">{evidence.notice}</p>
    </div>
  )
}

function PipelineRows({ evidence }: { evidence: PipelineEvidence }) {
  return (
    <div className="space-y-3">
      <EvidenceStamp evidence={evidence} />
      {evidence.rows.length === 0
        ? evidence.status !== 'unsupported' && <Callout severity="unknown">No caller-visible stage runs were returned. This is not proof of release readiness.</Callout>
        : <DataTable
          caption="Pipeline stage execution evidence in the selected host"
          columns={PIPELINE_COLUMNS}
          rows={evidence.rows}
          getRowKey={row => row.id}
        />}
    </div>
  )
}

function PipelineLoader({ tenantId, environmentId }: { tenantId: string; environmentId: string }) {
  const evidence = useEvidence(PipelineEvidenceSchema, value => value.environmentId.toLowerCase() === environmentId.toLowerCase())
  const query = ReleaseQuerySchema.safeParse({ tenant: tenantId, environmentId })
  return <>
    <button type="button" className="portal-btn portal-btn-wrap portal-btn-secondary min-h-11" disabled={!query.success || evidence.loading}
      onClick={() => void evidence.load(`/api/power-platform/readiness/releases?${new URLSearchParams({ tenant: tenantId, environmentId })}`)}>
      Load pipeline history
    </button>
    <RequestStatus loading={evidence.loading} error={evidence.error} />
    {evidence.data && <PipelineRows evidence={evidence.data} />}
  </>
}

function EvaluationRows({ evidence }: { evidence: EvaluationEvidence }) {
  return (
    <div className="space-y-3">
      <EvidenceStamp evidence={evidence} />
      <p className="break-all text-sm">Agent: {evidence.botId}</p>
      {evidence.runs.length === 0
        ? <Callout severity="unknown">No matching caller-visible evaluation runs were returned in this bounded evidence. The agent is not thereby evaluated or ready.</Callout>
        : <DataTable
          caption="Existing Copilot Studio evaluation results, not new test runs"
          columns={EVALUATION_COLUMNS}
          rows={evidence.runs}
          getRowKey={run => run.id}
        />}
    </div>
  )
}

function SelectedEvaluation({ tenantId, environmentId, botId, testSetId, runId }: {
  tenantId: string; environmentId: string; botId: string; testSetId: string; runId: string
}) {
  const evidence = useEvidence(EvaluationEvidenceSchema, value =>
    value.environmentId.toLowerCase() === environmentId.toLowerCase() && value.botId.toLowerCase() === botId.toLowerCase())
  const params = {
    tenant: tenantId, environmentId, botId,
    ...(testSetId ? { testSetId } : {}), ...(runId ? { runId } : {}),
  }
  const valid = EvaluationQuerySchema.safeParse(params).success
  return <>
    <button type="button" className="portal-btn portal-btn-wrap portal-btn-secondary min-h-11" disabled={!valid || evidence.loading}
      onClick={() => void evidence.load(`/api/power-platform/readiness/evaluations?${new URLSearchParams(params)}`)}>
      Load selected evaluation evidence
    </button>
    <RequestStatus loading={evidence.loading} error={evidence.error} />
    {evidence.data && <EvaluationRows evidence={evidence.data} />}
  </>
}

function EvaluationBrowser({ tenantId, environmentId, botId }: { tenantId: string; environmentId: string; botId: string }) {
  const id = useId()
  const [testSetId, setTestSetId] = useState('')
  const [runId, setRunId] = useState('')
  const index = useEvidence(EvaluationEvidenceSchema, value =>
    value.environmentId.toLowerCase() === environmentId.toLowerCase() && value.botId.toLowerCase() === botId.toLowerCase())
  const params = { tenant: tenantId, environmentId, botId }
  const valid = EvaluationQuerySchema.safeParse(params).success
  return <div className="space-y-3">
    <button type="button" className="portal-btn portal-btn-wrap portal-btn-secondary min-h-11" disabled={!valid || index.loading}
      onClick={() => void index.load(`/api/power-platform/readiness/evaluations?${new URLSearchParams(params)}`)}>
      Load existing evaluation sets and runs
    </button>
    <RequestStatus loading={index.loading} error={index.error} />
    <p className="text-sm">Select a discovered ID or enter a known GUID. Test-set filtering applies only to returned runs. Leave both blank to view the bounded run list.</p>
    <label className="block font-medium" htmlFor={`${id}-set`}>Evaluation test set ID (optional)</label>
    <input id={`${id}-set`} list={`${id}-sets`} className="portal-input min-h-11 w-full" value={testSetId}
      autoComplete="off" spellCheck={false} maxLength={36}
      onChange={event => { setTestSetId(event.target.value); setRunId('') }} />
    <datalist id={`${id}-sets`}>{index.data?.testSets.map(set => (
      <option key={set.id} value={set.id}>{set.displayName} ({set.state})</option>
    ))}</datalist>
    <label className="block font-medium" htmlFor={`${id}-run`}>Evaluation run ID (optional)</label>
    <input id={`${id}-run`} list={`${id}-runs`} className="portal-input min-h-11 w-full" value={runId}
      autoComplete="off" spellCheck={false} maxLength={36} onChange={event => setRunId(event.target.value)} />
    <datalist id={`${id}-runs`}>{index.data?.runs.filter(run => !testSetId || run.testSetId.toLowerCase() === testSetId.toLowerCase()).map(run => (
      <option key={run.id} value={run.id}>{run.state} / {run.outcome}</option>
    ))}</datalist>
    {testSetId || runId
      ? <SelectedEvaluation key={`${testSetId}:${runId}`} tenantId={tenantId} environmentId={environmentId} botId={botId} testSetId={testSetId} runId={runId} />
      : index.data && <EvaluationRows evidence={index.data} />}
  </div>
}

function EvaluationAgent({ tenantId, environmentId }: { tenantId: string; environmentId: string }) {
  const id = useId()
  const [botId, setBotId] = useState('')
  return <div className="space-y-3">
    <label className="block font-medium" htmlFor={id}>Copilot Studio agent ID (GUID)</label>
    <input id={id} className="portal-input min-h-11 w-full" value={botId} maxLength={36} autoComplete="off" spellCheck={false}
      onChange={event => setBotId(event.target.value)} />
    <p className="text-sm">Use the agent ID from Copilot Studio. Agent discovery is not performed by this read-only evidence panel.</p>
    <EvaluationBrowser key={botId} tenantId={tenantId} environmentId={environmentId} botId={botId} />
  </div>
}

function ScopedReleaseEvidence({ tenantId, environments, defaultEnvironmentId }: ReleaseEvidencePanelProps) {
  const [hostId, setHostId] = useState(defaultEnvironmentId ?? '')
  const [evaluationEnvironmentId, setEvaluationEnvironmentId] = useState(defaultEnvironmentId ?? '')
  const id = useId()
  return <section aria-labelledby={`${id}-heading`} className="space-y-5">
    <h2 id={`${id}-heading`} className="text-xl font-semibold">Release and evaluation evidence</h2>
    <p className="break-all text-sm">Read-only evidence for tenant {tenantId}. No deployments or evaluation runs are started.</p>
    <section aria-labelledby={`${id}-pipeline`} className="portal-card space-y-3 p-4">
      <h3 id={`${id}-pipeline`} className="text-lg font-semibold">Power Platform pipeline history</h3>
      <p>Select the pipeline host, not its deployment target. Native platform-host history may not be accessible through a Dataverse host.</p>
      <EnvironmentPicker label="Pipeline host environment" environments={environments} defaultEnvironmentId={defaultEnvironmentId} onChange={setHostId} />
      <PipelineLoader key={hostId} tenantId={tenantId} environmentId={hostId} />
      <p className="text-sm">
        <a className="underline" href={RELEASE_EVIDENCE_LINKS.pipelines} target="_blank" rel="noopener noreferrer">Open Power Apps (new tab)</a>
        {' - select the host and open Solutions > Pipelines > Manage pipelines. '}
        <a className="underline" href={RELEASE_EVIDENCE_LINKS.pipelineDocs} target="_blank" rel="noopener noreferrer">Pipeline evidence reference (new tab)</a>
        {' / '}
        <a className="underline" href={RELEASE_EVIDENCE_LINKS.pipelineHostDocs} target="_blank" rel="noopener noreferrer">Host access and roles (new tab)</a>
      </p>
    </section>
    <section aria-labelledby={`${id}-evaluation`} className="portal-card space-y-3 p-4">
      <h3 id={`${id}-evaluation`} className="text-lg font-semibold">Copilot Studio evaluation evidence (preview)</h3>
      <p>Inspect existing test results. A completed run, successful deployment, or HTTP response does not establish that an agent passed evaluation.</p>
      <EnvironmentPicker label="Evaluation environment" environments={environments} defaultEnvironmentId={defaultEnvironmentId} onChange={setEvaluationEnvironmentId} />
      <EvaluationAgent key={evaluationEnvironmentId} tenantId={tenantId} environmentId={evaluationEnvironmentId} />
      <p className="text-sm">
        <a className="underline" href={RELEASE_EVIDENCE_LINKS.evaluations} target="_blank" rel="noopener noreferrer">Open Copilot Studio (new tab)</a>
        {' - select the same environment and agent. '}
        <a className="underline" href={RELEASE_EVIDENCE_LINKS.evaluationDocs} target="_blank" rel="noopener noreferrer">Evaluation API reference (new tab)</a>
        {' / '}
        <a className="underline" href={RELEASE_EVIDENCE_LINKS.evaluationCliDocs} target="_blank" rel="noopener noreferrer">Preview CLI reference (new tab)</a>
      </p>
    </section>
  </section>
}

export default function ReleaseEvidencePanel(props: ReleaseEvidencePanelProps) {
  const [tenantSwitchBlocked, setTenantSwitchBlocked] = useState(false)
  useEffect(() => {
    const invalidate = () => setTenantSwitchBlocked(true)
    window.addEventListener(TENANT_SWITCH_STARTED, invalidate)
    return () => window.removeEventListener(TENANT_SWITCH_STARTED, invalidate)
  }, [])
  if (tenantSwitchBlocked) {
    return <Callout severity="warning" role="status">Tenant context changed. Reload the readiness workspace before loading release evidence.</Callout>
  }
  return <ScopedReleaseEvidence key={`${props.tenantId}:${props.defaultEnvironmentId ?? ''}`} {...props} />
}
