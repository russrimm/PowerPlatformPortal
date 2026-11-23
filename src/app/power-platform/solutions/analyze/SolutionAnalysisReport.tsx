'use client'

import { useId, useMemo, useRef, useState } from 'react'
import { ArrowDownTrayIcon } from '@heroicons/react/24/outline'
import { buildAnalysisReport } from '@/lib/power-platform/solution-analysis/report'
import type { SolutionAnalysisResponse } from '@/lib/power-platform/solution-analysis/types'
import ReportBlocks from './ReportBlocks'

export default function SolutionAnalysisReport({ result, headingLevel = 2 }: { result: SolutionAnalysisResponse; headingLevel?: 2 | 3 | 4 }) {
  const report = useMemo(() => buildAnalysisReport(result), [result])
  const id = useId()
  const exportingRef = useRef(false)
  const [exporting, setExporting] = useState(false)
  const [exportError, setExportError] = useState<string | null>(null)
  const Heading = headingLevel === 2 ? 'h2' : headingLevel === 3 ? 'h3' : 'h4'
  const SectionHeading = headingLevel === 2 ? 'h3' : headingLevel === 3 ? 'h4' : 'h5'

  async function exportPdf() {
    if (exportingRef.current) return
    exportingRef.current = true
    setExporting(true)
    setExportError(null)
    try {
      const { downloadAnalysisPdf } = await import('@/lib/power-platform/solution-analysis/report-pdf')
      await downloadAnalysisPdf(report)
    } catch {
      setExportError('The PDF could not be created. Your report is still available below. Try exporting again.')
    } finally {
      exportingRef.current = false
      setExporting(false)
    }
  }

  return <div className="portal-standard-surface min-w-0 space-y-5 rounded-lg [overflow-wrap:anywhere]">
    <div className="flex flex-wrap items-start justify-between gap-4">
      <div className="min-w-0 flex-1">
        <p className="portal-standard-eyebrow text-xs font-semibold uppercase tracking-wide">Solution analysis report</p>
        <Heading className="mt-1 text-xl font-semibold">{report.title}</Heading>
        <p className="portal-standard-muted mt-2 text-sm">Review the AI recommendations alongside the deterministic evidence.</p>
      </div>
      <button type="button" onClick={exportPdf} disabled={exporting} className="portal-btn portal-btn-primary portal-btn-wrap">
        <ArrowDownTrayIcon aria-hidden="true" className="h-4 w-4" />
        {exporting ? 'Preparing PDF...' : 'Export PDF'}
      </button>
    </div>
    <p className="portal-standard-muted text-xs">The PDF includes every report section, finding, inventory item, and analysis limitation returned by the analyzer.</p>
    <div role="status" className="sr-only">{exporting ? 'Preparing the complete analysis PDF.' : ''}</div>
    {exportError && <p role="alert" className="portal-standard-status portal-standard-status-danger">{exportError}</p>}
    <dl className="grid grid-cols-1 gap-3 min-[480px]:grid-cols-2 lg:grid-cols-4" aria-label="Returned findings by severity">
      {Object.entries(report.findings).map(([severity, count]) => <div key={severity} className="portal-card p-4">
        <dt className="portal-standard-muted text-sm capitalize">{severity} findings</dt>
        <dd className="mt-1 text-2xl font-semibold">{count.toLocaleString()}</dd>
      </div>)}
    </dl>
    <nav aria-label="Report sections" className="portal-strip rounded-lg p-3">
      <p className="mb-2 text-sm font-semibold">Jump to a section</p>
      <div className="flex flex-wrap gap-2">
        {report.sections.map((section, index) => <a
          key={index} href={`#${id}-section-${index}`}
          className="portal-btn portal-btn-secondary portal-btn-sm portal-btn-wrap text-left"
        >{section.title}</a>)}
      </div>
    </nav>
    {report.sections.map((section, index) => <section
      key={index} id={`${id}-section-${index}`} aria-labelledby={`${id}-heading-${index}`}
      className="portal-card min-w-0 scroll-mt-6 p-4 sm:p-5"
    >
      <div className="mb-3">
        <p className="portal-standard-eyebrow text-xs font-semibold uppercase tracking-wide">
          {section.kind === 'ai' ? 'AI recommendation' : section.kind === 'evidence' ? 'Deterministic evidence' : 'Report context'}
        </p>
        <SectionHeading id={`${id}-heading-${index}`} className="mt-1 text-lg font-semibold">{section.title}</SectionHeading>
      </div>
      <ReportBlocks blocks={section.blocks} formatted={section.kind === 'ai'} title={section.title}
        headingLevel={headingLevel === 2 ? 4 : headingLevel === 3 ? 5 : 6} sourceHeadingLevel={section.sourceHeadingLevel} />
    </section>)}
  </div>
}
