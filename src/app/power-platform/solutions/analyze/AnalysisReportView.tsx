'use client'

import { useId, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { ArrowDownTrayIcon, ExclamationTriangleIcon, SparklesIcon } from '@heroicons/react/24/outline'
import { DataTable, type DataTableColumn } from '@/components/ui/data-table'
import { triggerDownload } from '@/lib/exportUtils'
import { AiRequestSchema, buildAiPrompt, describeDisclosure, toAiRequest } from '@/lib/power-platform/solution-analysis/ai-disclosure'
import {
  buildAnalysisReport,
  reportToHtml,
  reportToJson,
  reportToMarkdown,
} from '@/lib/power-platform/solution-analysis/report-builder'
import type { ReportSection } from '@/lib/power-platform/solution-analysis/report'
import type {
  AnalysisFinding,
  FindingCategory,
  FindingSeverity,
  Recommendation,
  SolutionAnalysisResponse,
} from '@/lib/power-platform/solution-analysis/types'
import ReportBlocks from './ReportBlocks'

const SEVERITY_CLASS: Record<FindingSeverity, string> = {
  critical: 'portal-severity-critical',
  high: 'portal-severity-critical',
  medium: 'portal-severity-warning',
  low: 'portal-severity-info',
}

const SEVERITY_ORDER: Record<FindingSeverity, number> = { critical: 0, high: 1, medium: 2, low: 3 }
const CONFIDENCE_ORDER = { high: 0, medium: 1, low: 2 } as const
const LEVEL_ORDER = { high: 0, medium: 1, low: 2 } as const

function Pill({ children, className = '' }: { children: string; className?: string }) {
  return <span className={`portal-pill px-2 py-0.5 text-xs font-medium capitalize ${className}`}>{children}</span>
}

function DocLink({ href }: { href: string }) {
  return (
    <a href={href} target="_blank" rel="noopener noreferrer" className="portal-chat-link break-all underline">
      Microsoft Learn
      <span className="sr-only"> (opens in a new tab)</span>
    </a>
  )
}

function FindingDetail({ finding }: { finding: AnalysisFinding }) {
  return (
    <div className="space-y-2 p-3 text-sm [overflow-wrap:anywhere]">
      <p>{finding.explanation}</p>
      <p><strong>Recommendation:</strong> {finding.recommendation}</p>
      <dl className="grid grid-cols-1 gap-x-6 gap-y-1 sm:grid-cols-[10rem_1fr]">
        <dt className="portal-standard-muted">Location</dt>
        <dd>{finding.locationText || 'Not available'}</dd>
        {finding.evidence && <><dt className="portal-standard-muted">Evidence</dt><dd>{finding.evidence}</dd></>}
        <dt className="portal-standard-muted">Category</dt>
        <dd className="capitalize">{finding.category}</dd>
        <dt className="portal-standard-muted">Confidence</dt>
        <dd className="capitalize">{finding.confidence}{finding.confidence === 'high' ? '' : ' (heuristic or partial evidence)'}</dd>
        <dt className="portal-standard-muted">Occurrences</dt>
        <dd>{finding.occurrences.toLocaleString('en-US')}</dd>
        <dt className="portal-standard-muted">Documentation</dt>
        <dd><DocLink href={finding.docUrl} /></dd>
      </dl>
    </div>
  )
}

/** Findings with severity, category and rule filters, text search, sorting and expandable detail. */
export function FindingsPanel({ findings, categories, caption }: {
  findings: AnalysisFinding[]
  categories?: FindingCategory[]
  caption: string
}) {
  const scoped = useMemo(
    () => (categories ? findings.filter((finding) => categories.includes(finding.category)) : findings),
    [findings, categories],
  )
  const [severity, setSeverity] = useState('')
  const [category, setCategory] = useState('')
  const [rule, setRule] = useState('')
  const filtered = useMemo(
    () => scoped.filter((finding) =>
      (!severity || finding.severity === severity) && (!category || finding.category === category) && (!rule || finding.ruleId === rule)),
    [scoped, severity, category, rule],
  )
  const categoryOptions = useMemo(() => [...new Set(scoped.map((finding) => finding.category))].sort(), [scoped])
  const ruleOptions = useMemo(() => [...new Set(scoped.map((finding) => finding.ruleId))].sort(), [scoped])
  const id = useId()

  const columns: DataTableColumn<AnalysisFinding>[] = [
    {
      key: 'severity', header: 'Severity', sortable: true,
      sortValue: (finding) => SEVERITY_ORDER[finding.severity],
      cell: (finding) => <Pill className={SEVERITY_CLASS[finding.severity]}>{finding.severity}</Pill>,
    },
    {
      key: 'confidence', header: 'Confidence', sortable: true,
      sortValue: (finding) => CONFIDENCE_ORDER[finding.confidence],
      cell: (finding) => <span className="capitalize">{finding.confidence}</span>,
    },
    { key: 'ruleId', header: 'Rule', sortable: true, sortValue: (finding) => finding.ruleId, cell: (finding) => <code>{finding.ruleId}</code> },
    { key: 'title', header: 'Finding', rowHeader: true, sortable: true, sortValue: (finding) => finding.title, cell: (finding) => finding.title },
    { key: 'location', header: 'Location', sortable: true, sortValue: (finding) => finding.locationText, cell: (finding) => finding.locationText || 'Not available' },
    { key: 'occurrences', header: 'Count', numeric: true, sortable: true, sortValue: (finding) => finding.occurrences, cell: (finding) => finding.occurrences.toLocaleString('en-US') },
  ]

  const selectClass = 'portal-surface block w-full rounded border p-2 text-sm'
  return (
    <div className="space-y-3">
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <label className="block text-sm" htmlFor={`${id}-severity`}>Severity
          <select id={`${id}-severity`} className={selectClass} value={severity} onChange={(event) => setSeverity(event.target.value)}>
            <option value="">All severities</option>
            {(['critical', 'high', 'medium', 'low'] as const).map((level) => <option key={level} value={level}>{level}</option>)}
          </select>
        </label>
        <label className="block text-sm" htmlFor={`${id}-category`}>Category
          <select id={`${id}-category`} className={selectClass} value={category} onChange={(event) => setCategory(event.target.value)}>
            <option value="">All categories</option>
            {categoryOptions.map((option) => <option key={option} value={option}>{option}</option>)}
          </select>
        </label>
        <label className="block text-sm" htmlFor={`${id}-rule`}>Rule ID
          <select id={`${id}-rule`} className={selectClass} value={rule} onChange={(event) => setRule(event.target.value)}>
            <option value="">All rules</option>
            {ruleOptions.map((option) => <option key={option} value={option}>{option}</option>)}
          </select>
        </label>
      </div>
      <DataTable<AnalysisFinding>
        caption={caption}
        columns={columns}
        rows={filtered}
        loadedCount={scoped.length}
        getRowKey={(finding, index) => `${finding.ruleId}|${finding.locationText}|${finding.evidence ?? ''}|${index}`}
        defaultSort={{ key: 'severity', direction: 'asc' }}
        search={{
          label: 'Search findings by title, component, rule or evidence',
          searchValue: (finding) => `${finding.title} ${finding.locationText} ${finding.ruleId} ${finding.evidence ?? ''}`,
        }}
        expandable={{
          rowLabel: (finding) => `${finding.ruleId} ${finding.title}`,
          renderExpandedRow: (finding) => <FindingDetail finding={finding} />,
        }}
        emptyMessage={scoped.length === 0 ? 'No findings in this area. This is not a guarantee that nothing is wrong; see the coverage table for what was analyzed.' : 'No findings match these filters.'}
        exportFileName="solution-analysis-findings"
      />
    </div>
  )
}

export function RecommendationsPanel({ recommendations, categoryOf }: {
  recommendations: Recommendation[]
  categoryOf?: (recommendation: Recommendation) => string
}) {
  const columns: DataTableColumn<Recommendation>[] = [
    { key: 'priority', header: 'Priority', numeric: true, sortable: true, sortValue: (item) => item.priority, cell: (item) => item.priority.toFixed(2) },
    { key: 'title', header: 'Recommendation', rowHeader: true, sortable: true, sortValue: (item) => item.title, cell: (item) => item.title },
    { key: 'impact', header: 'Impact', sortable: true, sortValue: (item) => LEVEL_ORDER[item.impact], cell: (item) => <span className="capitalize">{item.impact}</span> },
    { key: 'effort', header: 'Effort', sortable: true, sortValue: (item) => LEVEL_ORDER[item.effort], cell: (item) => <span className="capitalize">{item.effort}</span> },
    { key: 'confidence', header: 'Confidence', sortable: true, sortValue: (item) => LEVEL_ORDER[item.confidence], cell: (item) => <span className="capitalize">{item.confidence}</span> },
    { key: 'affected', header: 'Affected', numeric: true, sortable: true, sortValue: (item) => item.affected, cell: (item) => item.affected.toLocaleString('en-US') },
    ...(categoryOf ? [{ key: 'category', header: 'Area', sortable: true, sortValue: categoryOf, cell: (item: Recommendation) => <span className="capitalize">{categoryOf(item)}</span> }] : []),
  ]
  return (
    <DataTable<Recommendation>
      caption="Recommendations, highest priority first"
      columns={columns}
      rows={recommendations}
      getRowKey={(item) => item.id}
      defaultSort={{ key: 'priority', direction: 'desc' }}
      search={{ label: 'Search recommendations', searchValue: (item) => `${item.title} ${item.id} ${item.rationale}` }}
      expandable={{
        rowLabel: (item) => item.title,
        renderExpandedRow: (item) => (
          <div className="space-y-2 p-3 text-sm [overflow-wrap:anywhere]">
            <p>{item.rationale}</p>
            <p>Rule: <code>{item.ruleIds.join(', ')}</code>. <DocLink href={item.docUrl} /></p>
          </div>
        ),
      }}
      emptyMessage="No recommendations: the rules found nothing to report in the areas that were analyzed."
    />
  )
}

function SectionCard({ section, headingLevel }: { section: ReportSection; headingLevel: 3 | 4 | 5 }) {
  const Heading = headingLevel === 3 ? 'h3' : headingLevel === 4 ? 'h4' : 'h5'
  return (
    <section className="portal-card min-w-0 space-y-3 p-4 sm:p-5" aria-label={section.title}>
      <Heading className="text-lg font-semibold">{section.title}</Heading>
      <ReportBlocks
        blocks={section.blocks} formatted={section.kind === 'ai'} title={section.title}
        headingLevel={headingLevel === 3 ? 4 : headingLevel === 4 ? 5 : 6} sourceHeadingLevel={section.sourceHeadingLevel}
      />
    </section>
  )
}

interface AiState {
  analysis: string
  model?: string
}

function AiPanel({ result, onResult }: { result: SolutionAnalysisResponse; onResult: (value: AiState | null) => void }) {
  const [includeLocations, setIncludeLocations] = useState(false)
  const [includeEvidence, setIncludeEvidence] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notConfigured, setNotConfigured] = useState(false)
  const [hasResult, setHasResult] = useState(false)
  const controller = useRef<AbortController | null>(null)

  const request = useMemo(
    () => toAiRequest(result.metadata, { includeLocations, includeEvidence }),
    [result.metadata, includeLocations, includeEvidence],
  )
  const prompt = useMemo(() => buildAiPrompt(request), [request])
  const disclosure = useMemo(() => describeDisclosure(request), [request])
  const valid = AiRequestSchema.safeParse(request).success

  async function generate() {
    if (busy || !valid) return
    controller.current?.abort()
    const abort = new AbortController()
    controller.current = abort
    setBusy(true)
    setError('')
    try {
      const response = await fetch('/api/power-platform/solutions/analyze/ai', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(request), signal: abort.signal,
      })
      const data: unknown = await response.json().catch(() => null)
      const body = data && typeof data === 'object' ? (data as Record<string, unknown>) : {}
      if (!response.ok) {
        setNotConfigured(body.notConfigured === true)
        throw new Error(typeof body.error === 'string' ? body.error : 'The AI summary could not be generated.')
      }
      if (typeof body.analysis !== 'string' || !body.analysis.trim()) throw new Error('The AI service returned an empty summary.')
      onResult({ analysis: body.analysis, model: typeof body.model === 'string' ? body.model : undefined })
      setHasResult(true)
    } catch (failure) {
      if (!abort.signal.aborted) setError(failure instanceof Error ? failure.message : 'The AI summary could not be generated.')
    } finally {
      if (controller.current === abort) setBusy(false)
    }
  }

  return (
    <section className="portal-card space-y-3 p-4 sm:p-5" aria-label="Optional AI summary">
      <h3 className="text-lg font-semibold">Optional AI summary</h3>
      <p className="portal-standard-muted text-sm">
        The report above is complete without AI. An AI summary is sent only when you select the button, and only what is listed under &quot;What will be sent&quot;.
      </p>
      <fieldset className="space-y-2">
        <legend className="text-sm font-medium">Include in the request (off by default)</legend>
        <label className="flex items-start gap-2 text-sm">
          <input type="checkbox" checked={includeLocations} onChange={(event) => setIncludeLocations(event.target.checked)} />
          <span>Component, screen and control names</span>
        </label>
        <label className="flex items-start gap-2 text-sm">
          <input type="checkbox" checked={includeEvidence} onChange={(event) => setIncludeEvidence(event.target.checked)} />
          <span>Short evidence strings (already redacted)</span>
        </label>
      </fieldset>
      <details className="portal-strip rounded-lg p-3">
        <summary className="cursor-pointer text-sm font-medium">What will be sent</summary>
        <ul className="mt-2 list-disc space-y-1 pl-6 text-sm">
          {disclosure.map((line) => <li key={line}>{line}</li>)}
        </ul>
        <p className="mt-3 text-sm font-medium">Exact request text</p>
        <pre className="portal-surface mt-1 max-h-72 overflow-auto whitespace-pre-wrap rounded border p-2 text-xs" tabIndex={0}>{prompt}</pre>
      </details>
      <div className="flex flex-wrap items-center gap-3">
        <button type="button" className="portal-btn portal-btn-secondary" onClick={generate} disabled={busy || !valid}>
          <SparklesIcon aria-hidden="true" className="h-4 w-4" />
          {busy ? 'Generating...' : hasResult ? 'Generate again' : 'Generate AI summary'}
        </button>
        {busy && <button type="button" className="portal-btn portal-btn-ghost" onClick={() => { controller.current?.abort(); setBusy(false) }}>Cancel</button>}
      </div>
      <div role="status" className="text-sm">{busy ? 'Generating the AI summary.' : hasResult ? 'AI summary added below and to exports.' : ''}</div>
      {error && (
        <p role="alert" className="portal-standard-status portal-standard-status-danger">
          <ExclamationTriangleIcon aria-hidden="true" className="h-5 w-5 shrink-0" />
          <span>{notConfigured ? `${error}` : error}</span>
        </p>
      )}
    </section>
  )
}

interface TabDefinition {
  id: string
  label: string
}

const TABS: TabDefinition[] = [
  { id: 'overview', label: 'Overview' },
  { id: 'apps', label: 'Apps' },
  { id: 'formulas', label: 'Formulas' },
  { id: 'performance', label: 'Performance' },
  { id: 'environment', label: 'Environment variables and connections' },
  { id: 'flows', label: 'Flows' },
  { id: 'components', label: 'Components' },
  { id: 'recommendations', label: 'Recommendations' },
]

const SECTION_TABS: Record<string, string[]> = {
  overview: ['Solution overview', 'Health summary', 'Coverage and limitations'],
  apps: ['Canvas apps: engine version, publish and theme', 'Last published and last modified'],
  formulas: ['Formula analysis'],
  environment: ['Environment variables', 'Connection references and connectors'],
  flows: ['Cloud flows'],
  components: ['Components and dependencies', 'Package inventory', 'Analysis statistics'],
}

const RULE_AREA = (recommendation: Recommendation, findings: AnalysisFinding[]): string =>
  findings.find((finding) => finding.ruleId === recommendation.id)?.category ?? 'other'

export default function AnalysisReportView({ result, headingLevel = 2, environmentLabel }: {
  result: SolutionAnalysisResponse
  headingLevel?: 2 | 3 | 4
  environmentLabel?: string
}) {
  const [ai, setAi] = useState<AiState | null>(null)
  const report = useMemo(() => buildAnalysisReport(result, { environmentLabel, ai }), [result, environmentLabel, ai])
  const analysis = result.metadata
  const [active, setActive] = useState('overview')
  const [exporting, setExporting] = useState(false)
  const [exportError, setExportError] = useState('')
  const id = useId()
  const tabRefs = useRef<Record<string, HTMLButtonElement | null>>({})
  const Heading = headingLevel === 2 ? 'h2' : headingLevel === 3 ? 'h3' : 'h4'
  const cardLevel = headingLevel === 2 ? 3 : headingLevel === 3 ? 4 : 5

  const sectionsFor = (tab: string) => report.sections.filter((section) => (SECTION_TABS[tab] ?? []).includes(section.title))
  const partial = analysis.coverage.filter((entry) => entry.status !== 'analyzed')

  function onTabKeyDown(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    const last = TABS.length - 1
    const target = event.key === 'ArrowRight' ? (index === last ? 0 : index + 1)
      : event.key === 'ArrowLeft' ? (index === 0 ? last : index - 1)
        : event.key === 'Home' ? 0 : event.key === 'End' ? last : null
    if (target === null) return
    event.preventDefault()
    setActive(TABS[target].id)
    tabRefs.current[TABS[target].id]?.focus()
  }

  async function exportAs(kind: 'md' | 'html' | 'json' | 'pdf') {
    if (exporting) return
    setExporting(true)
    setExportError('')
    const base = report.fileName.replace(/\.pdf$/i, '')
    try {
      if (kind === 'pdf') {
        const { downloadAnalysisPdf } = await import('@/lib/power-platform/solution-analysis/report-pdf')
        await downloadAnalysisPdf(report)
      } else if (kind === 'md') triggerDownload(new Blob([reportToMarkdown(report)], { type: 'text/markdown;charset=utf-8' }), `${base}.md`)
      else if (kind === 'html') triggerDownload(new Blob([reportToHtml(report)], { type: 'text/html;charset=utf-8' }), `${base}.html`)
      else triggerDownload(new Blob([reportToJson(result)], { type: 'application/json;charset=utf-8' }), `${base}.json`)
    } catch {
      setExportError('The export could not be created. Your report is still available below. Try again.')
    } finally {
      setExporting(false)
    }
  }

  const findings = analysis.findings
  const performanceRecommendations = analysis.recommendations.filter((recommendation) => {
    const category = RULE_AREA(recommendation, findings)
    return category === 'performance' || category === 'delegation'
  })

  return (
    <div className="portal-standard-surface min-w-0 space-y-5 rounded-lg [overflow-wrap:anywhere]">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0 flex-1">
          <p className="portal-standard-eyebrow text-xs font-semibold uppercase tracking-wide">Solution analysis report</p>
          <Heading className="mt-1 text-xl font-semibold">{report.title}</Heading>
          <p className="portal-standard-muted mt-2 text-sm">
            Analyzer {analysis.analyzer.version}, rule set {analysis.analyzer.ruleSetVersion}, generated {new Date(analysis.analyzer.generatedAt).toLocaleString('en-US')}.
          </p>
        </div>
        <div className="flex flex-wrap gap-2" role="group" aria-label="Download the report">
          {(['pdf', 'md', 'html', 'json'] as const).map((kind) => (
            <button key={kind} type="button" onClick={() => void exportAs(kind)} disabled={exporting} className="portal-btn portal-btn-secondary portal-btn-sm">
              <ArrowDownTrayIcon aria-hidden="true" className="h-4 w-4" />
              {kind === 'md' ? 'Markdown' : kind.toUpperCase()}
            </button>
          ))}
        </div>
      </div>
      <div role="status" className="sr-only">{exporting ? 'Preparing the export.' : ''}</div>
      {exportError && <p role="alert" className="portal-standard-status portal-standard-status-danger">{exportError}</p>}
      <p className="portal-standard-muted text-xs">Exports contain every finding, coverage limit and value shown here. Secret values are never read, shown or exported.</p>

      {partial.length > 0 && (
        <div role="status" className="portal-standard-status portal-standard-status-warning">
          <ExclamationTriangleIcon aria-hidden="true" className="h-5 w-5 shrink-0" />
          <span>
            Partial coverage: {partial.map((entry) => entry.area).join('; ')}. Nothing here means &quot;checked and fine&quot; for these areas. See Coverage and limitations on the Overview tab.
          </span>
        </div>
      )}

      <dl className="grid grid-cols-1 gap-3 min-[480px]:grid-cols-2 lg:grid-cols-4" aria-label="Findings by severity">
        {(['critical', 'high', 'medium', 'low'] as const).map((severity) => (
          <div key={severity} className="portal-card p-4">
            <dt className="portal-standard-muted text-sm capitalize">{severity} findings</dt>
            <dd className="mt-1 text-2xl font-semibold">{analysis.health.counts[severity].toLocaleString('en-US')}</dd>
          </div>
        ))}
      </dl>

      <div role="tablist" aria-label="Report sections" className="portal-strip flex flex-wrap gap-1 rounded-lg p-1">
        {TABS.map((tab, index) => (
          <button
            key={tab.id} ref={(element) => { tabRefs.current[tab.id] = element }} type="button" role="tab"
            id={`${id}-tab-${tab.id}`} aria-selected={active === tab.id} aria-controls={`${id}-panel-${tab.id}`}
            tabIndex={active === tab.id ? 0 : -1} onClick={() => setActive(tab.id)} onKeyDown={(event) => onTabKeyDown(event, index)}
            className={`portal-btn portal-btn-sm portal-btn-wrap ${active === tab.id ? 'portal-btn-primary' : 'portal-btn-ghost'}`}
          >{tab.label}</button>
        ))}
      </div>

      {TABS.map((tab) => (
        <div
          key={tab.id} role="tabpanel" id={`${id}-panel-${tab.id}`} aria-labelledby={`${id}-tab-${tab.id}`}
          hidden={active !== tab.id} tabIndex={0} className="min-w-0 space-y-4"
        >
          {active === tab.id && <>
            {sectionsFor(tab.id).map((section) => <SectionCard key={section.title} section={section} headingLevel={cardLevel} />)}

            {tab.id === 'overview' && (
              <section className="portal-card space-y-3 p-4 sm:p-5" aria-label="All findings">
                <h3 className="text-lg font-semibold">All findings</h3>
                <FindingsPanel findings={findings} caption="All findings" />
              </section>
            )}
            {tab.id === 'apps' && (
              <section className="portal-card space-y-3 p-4 sm:p-5" aria-label="Theme, accessibility and engine findings">
                <h3 className="text-lg font-semibold">Theme, accessibility and engine findings</h3>
                <FindingsPanel findings={findings} categories={['theme', 'accessibility', 'engine', 'publishing']} caption="Theme, accessibility, engine and publishing findings" />
              </section>
            )}
            {tab.id === 'formulas' && (
              <section className="portal-card space-y-3 p-4 sm:p-5" aria-label="Formula findings">
                <h3 className="text-lg font-semibold">Formula findings</h3>
                <FindingsPanel findings={findings} categories={['formula', 'delegation']} caption="Formula and delegation findings" />
              </section>
            )}
            {tab.id === 'performance' && <>
              <section className="portal-card space-y-3 p-4 sm:p-5" aria-label="Structural signals">
                <h3 className="text-lg font-semibold">Structural signals</h3>
                {analysis.canvasApps.length === 0
                  ? <p className="text-sm">No canvas app packages were analyzed, so structural signals are not available. See Coverage and limitations.</p>
                  : <div className="max-w-full overflow-x-auto" role="region" aria-label="Structural signals table" tabIndex={0}>
                    <table className="w-full min-w-[40rem] border-collapse text-left text-sm">
                      <caption className="sr-only">Per-app structural signals</caption>
                      <thead className="portal-strip"><tr>
                        {['App', 'Screens', 'Controls', 'Formulas', 'Data sources', 'Connections', 'Data row limit', 'Media', 'Package'].map((header) => <th key={header} scope="col" className="px-3 py-2 font-semibold">{header}</th>)}
                      </tr></thead>
                      <tbody>{analysis.canvasApps.map((app) => (
                        <tr key={app.path} className="portal-standard-divider border-t">
                          <th scope="row" className="px-3 py-2 font-medium">{app.name}</th>
                          <td className="px-3 py-2">{app.screens.length}</td>
                          <td className="px-3 py-2">{app.controlStats.total}</td>
                          <td className="px-3 py-2">{app.formulasAnalyzed}</td>
                          <td className="px-3 py-2">{app.dataSources.length}</td>
                          <td className="px-3 py-2">{app.connections.length}</td>
                          <td className="px-3 py-2">{app.layout.dataRowLimit ?? 'Not available'}</td>
                          <td className="px-3 py-2">{app.media.count} file(s), {(app.media.totalBytes / 1024 / 1024).toFixed(1)} MB</td>
                          <td className="px-3 py-2">{(app.packageBytes / 1024 / 1024).toFixed(1)} MB</td>
                        </tr>))}
                      </tbody>
                    </table>
                  </div>}
              </section>
              <section className="portal-card space-y-3 p-4 sm:p-5" aria-label="Performance recommendations">
                <h3 className="text-lg font-semibold">Prioritized performance recommendations</h3>
                <RecommendationsPanel recommendations={performanceRecommendations} />
              </section>
              <section className="portal-card space-y-3 p-4 sm:p-5" aria-label="Performance findings">
                <h3 className="text-lg font-semibold">Performance findings</h3>
                <FindingsPanel findings={findings} categories={['performance', 'delegation']} caption="Performance and delegation findings" />
              </section>
            </>}
            {tab.id === 'environment' && (
              <section className="portal-card space-y-3 p-4 sm:p-5" aria-label="Environment variable and connection findings">
                <h3 className="text-lg font-semibold">Environment variable, connection and security findings</h3>
                <FindingsPanel findings={findings} categories={['environment', 'connections', 'security']} caption="Environment variable, connection and security findings" />
              </section>
            )}
            {tab.id === 'flows' && (
              <section className="portal-card space-y-3 p-4 sm:p-5" aria-label="Flow findings">
                <h3 className="text-lg font-semibold">Flow findings</h3>
                <FindingsPanel findings={findings} categories={['flows']} caption="Flow findings" />
              </section>
            )}
            {tab.id === 'components' && (
              <section className="portal-card space-y-3 p-4 sm:p-5" aria-label="ALM and publishing findings">
                <h3 className="text-lg font-semibold">ALM and publishing findings</h3>
                <FindingsPanel findings={findings} categories={['alm', 'publishing']} caption="ALM and publishing findings" />
              </section>
            )}
            {tab.id === 'recommendations' && <>
              <section className="portal-card space-y-3 p-4 sm:p-5" aria-label="Prioritized recommendations">
                <h3 className="text-lg font-semibold">Prioritized recommendations</h3>
                <p className="portal-standard-muted text-sm">Priority = impact x confidence x reach, divided by effort. Heuristic findings carry a lower confidence factor.</p>
                <RecommendationsPanel recommendations={analysis.recommendations} categoryOf={(recommendation) => RULE_AREA(recommendation, findings)} />
              </section>
              <AiPanel result={result} onResult={setAi} />
              {report.sections.filter((section) => section.kind === 'ai').map((section, index) => <SectionCard key={`${section.title}-${index}`} section={section} headingLevel={cardLevel} />)}
            </>}
          </>}
        </div>
      ))}
    </div>
  )
}
