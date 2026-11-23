'use client'

import { useEffect, useMemo, useRef, useState } from 'react'
import { MAX_CHECKER_REPORT_BYTES, parseCheckerReport, type CheckerReport } from '@/lib/power-platform/readiness/checker-report'
import { checkerSeverity } from '@/lib/power-platform/readiness/severity'
import { Callout, Pending, SeverityBadge, SeveritySummary } from './Severity'
import { DataTable, type DataTableColumn } from '@/components/ui/data-table'

type CheckerFindingRow = CheckerReport['findings'][number] & { index: number }

const CHECKER_FINDING_COLUMNS: DataTableColumn<CheckerFindingRow>[] = [
  {
    key: 'rule',
    header: 'Rule',
    sortable: true,
    className: 'align-top break-words [overflow-wrap:anywhere]',
    cell: (finding) => `${finding.rule}${finding.suppressed ? ' (suppressed in source)' : ''}`,
    sortValue: (finding) => finding.rule,
    exportValue: (finding) => `${finding.rule}${finding.suppressed ? ' (suppressed in source)' : ''}`,
  },
  {
    key: 'level',
    header: 'Level',
    sortable: true,
    className: 'align-top',
    cell: (finding) => <SeverityBadge severity={checkerSeverity(finding.level)} label={finding.level} />,
    sortValue: (finding) => finding.level,
    exportValue: (finding) => finding.level,
  },
  {
    key: 'message',
    header: 'Finding',
    className: 'align-top min-w-48 whitespace-pre-wrap break-words [overflow-wrap:anywhere]',
    cell: (finding) => finding.message,
    exportValue: (finding) => finding.message,
  },
  {
    key: 'location',
    header: 'Location',
    className: 'align-top break-all',
    cell: (finding) => finding.location || 'Not supplied',
    exportValue: (finding) => finding.location,
  },
]

export default function CheckerEvidence({ onChange }: { onChange: (report: CheckerReport | null) => void }) {
  const [report, setReport] = useState<CheckerReport | null>(null)
  const levelCounts = useMemo(() => {
    const counts = { error: 0, warning: 0, note: 0, none: 0 }
    for (const finding of report?.findings ?? []) counts[finding.level] += 1
    return counts
  }, [report])
  const findingRows = useMemo<CheckerFindingRow[]>(
    () => (report?.findings ?? []).map((finding, index) => ({ ...finding, index })),
    [report],
  )
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)
  const request = useRef(0)
  useEffect(() => () => { request.current += 1 }, [])

  async function load(file?: File) {
    const version = ++request.current
    setError('')
    setReport(null)
    onChange(null)
    setLoading(false)
    if (!file) return
    if (file.size > MAX_CHECKER_REPORT_BYTES) {
      setError('Select a SARIF or JSON report no larger than 8 MB.')
      return
    }
    setLoading(true)
    try {
      const parsed = parseCheckerReport(await file.text())
      if (request.current !== version) return
      setReport(parsed)
      onChange(parsed)
    } catch (failure) {
      if (request.current === version) {
        setError(failure instanceof Error ? failure.message : 'The Checker report could not be read.')
      }
    } finally {
      if (request.current === version) setLoading(false)
    }
  }

  return (
    <section className="portal-card min-w-0 space-y-4 rounded-xl border p-5 sm:p-6" aria-labelledby="checker-title">
      <h2 id="checker-title" className="text-xl font-semibold">Microsoft Checker evidence</h2>
      <p className="text-sm">
        Import an existing SARIF report from Power Apps Checker. Extract the SARIF file from the results ZIP first.
        The file is read in this tab only; it is not uploaded or sent to an AI model.
        Portal 360 analysis and Microsoft Checker findings are separate evidence sources.
      </p>
      <div>
        <label htmlFor="checker-file" className="block font-medium">Checker SARIF report (optional, up to 8 MB)</label>
        <input id="checker-file" type="file" accept=".sarif,.json,application/json"
          className="portal-input mt-2 min-h-11 w-full max-w-full rounded-lg border p-2"
          onChange={event => void load(event.target.files?.[0])} />
      </div>
      <p className="text-sm">
        New Checker submissions transfer solution content to Microsoft and require an approved geography and identity flow.
        This workspace does not submit solutions, change enforcement, or clear Checker caches.
      </p>
      <a className="underline" href="https://learn.microsoft.com/en-us/power-platform/alm/checker-api/check-status"
        target="_blank" rel="noopener noreferrer">Microsoft Checker results and completion semantics</a>
      {loading && <Pending>Reading Checker report...</Pending>}
      {error && <Callout severity="critical" role="alert" prefix="Error:">{error}</Callout>}
      {report && <div className="space-y-4">
        <Callout severity={report.status === 'partial' ? 'warning' : 'info'} role="status">
          {report.totalFindings} findings. {report.status === 'partial' ? 'Evidence incomplete.' : 'Imported evidence: provenance unverified.'}
        </Callout>
        <SeveritySummary label="Checker findings by level" items={[
          { severity: 'critical', label: 'Error', count: levelCounts.error },
          { severity: 'warning', label: 'Warning', count: levelCounts.warning },
          { severity: 'info', label: 'Note or none', count: levelCounts.note + levelCounts.none },
        ]} />
        <p className="break-words text-sm [overflow-wrap:anywhere]">Reported tool: {report.tools.join(', ')}</p>
        {report.warnings.length > 0 && <ul className="list-disc space-y-2 pl-5 text-sm">{report.warnings.map(warning => <li key={warning} className="break-words [overflow-wrap:anywhere]">{warning}</li>)}</ul>}
        <DataTable
          caption="Imported Checker findings (not a deployment approval)"
          captionVisuallyHidden={false}
          columns={CHECKER_FINDING_COLUMNS}
          rows={findingRows}
          getRowKey={(finding) => String(finding.index)}
          search={{
            label: 'Search Checker findings',
            labelVisuallyHidden: true,
            placeholder: 'Search rule, finding, or location',
            searchValue: (finding) => `${finding.rule} ${finding.message} ${finding.location}`,
          }}
          exportFileName="checker-findings.csv"
          scrollRegion={{ label: 'Checker findings table', maxHeight: '32rem' }}
        />
      </div>}
    </section>
  )
}
