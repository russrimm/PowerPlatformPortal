'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { ArrowDownTrayIcon, ArrowPathIcon, ArrowUpTrayIcon, DocumentMagnifyingGlassIcon, ExclamationTriangleIcon } from '@heroicons/react/24/outline'
import type { SolutionAnalysisResponse } from '@/lib/power-platform/solution-analysis/types'
import PageHeader from '@/app/components/PageHeader'
import EnvironmentAnalysis from './EnvironmentAnalysis'
import SolutionAnalysisReport from './SolutionAnalysisReport'

const MAX_UPLOAD_MB = 100

function csvCell(value: unknown): string {
  let text = String(value ?? '')
  // A cell that starts with =, +, - or @ would run as a formula in a spreadsheet.
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`
  return `"${text.replace(/"/g, '""')}"`
}

function exportCsv(result: SolutionAnalysisResponse) {
  const { metadata } = result
  const header = ['Rule', 'Category', 'Severity', 'Confidence', 'Finding', 'Location', 'Evidence', 'Occurrences', 'Recommendation', 'Documentation']
  const rows = metadata.findings.map((finding) => [
    finding.ruleId, finding.category, finding.severity, finding.confidence, finding.title, finding.locationText,
    finding.evidence ?? '', String(finding.occurrences), finding.recommendation, finding.docUrl,
  ])
  const csv = [header, ...rows].map(row => row.map(csvCell).join(',')).join('\n')
  const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8;' }))
  const link = document.createElement('a')
  link.href = url
  link.download = `${(metadata.manifest.uniqueName ?? 'solution').replace(/[^a-z0-9_-]/gi, '-')}-analysis.csv`
  link.click()
  URL.revokeObjectURL(url)
}

export default function SolutionAnalysisClient({ embedded = false, onResult }: {
  embedded?: boolean
  onResult?: (result: SolutionAnalysisResponse | null) => void
}) {
  const inputRef = useRef<HTMLInputElement>(null)
  const requestRef = useRef(0)
  const controllerRef = useRef<AbortController | null>(null)
  const [file, setFile] = useState<File | null>(null)
  const [result, setResult] = useState<SolutionAnalysisResponse | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [dragging, setDragging] = useState(false)
  const [mode, setMode] = useState<'environment' | 'upload'>(embedded ? 'upload' : 'environment')
  useEffect(() => () => {
    requestRef.current += 1
    controllerRef.current?.abort()
  }, [])

  const selectFile = useCallback((candidate: File | null | undefined) => {
    if (!candidate) return
    requestRef.current += 1
    controllerRef.current?.abort()
    setLoading(false)
    setError(null)
    setResult(null)
    onResult?.(null)
    setFile(null)
    if (!candidate.name.toLowerCase().endsWith('.zip')) {
      setError('Select a solution export with a .zip extension.')
      return
    }
    if (candidate.size > MAX_UPLOAD_MB * 1024 * 1024) {
      setError(`That export is larger than the ${MAX_UPLOAD_MB} MB limit.`)
      return
    }
    setFile(candidate)
  }, [onResult])

  const runAnalysis = useCallback(async () => {
    if (!file || loading) return
    const request = ++requestRef.current
    const controller = new AbortController()
    controllerRef.current = controller
    setLoading(true)
    setError(null)
    setResult(null)
    onResult?.(null)
    try {
      const body = new FormData()
      body.append('file', file)
      const response = await fetch('/api/power-platform/solutions/analyze/upload', { method: 'POST', body, signal: controller.signal })
      const data = await response.json().catch(() => null)
      if (!response.ok) throw new Error(data?.error || `Analysis failed (HTTP ${response.status})`)
      if (!data?.success || !data.metadata) throw new Error('The analyzer returned an invalid report.')
      if (request === requestRef.current) {
        setResult(data as SolutionAnalysisResponse)
        onResult?.(data)
      }
    } catch (err) {
      if (request === requestRef.current) setError(err instanceof Error ? err.message : 'Analysis failed.')
    } finally {
      if (request === requestRef.current) setLoading(false)
    }
  }, [file, loading, onResult])

  const actions = <>
    {!embedded && <a href="/power-platform/readiness" className="portal-btn portal-btn-wrap portal-btn-secondary min-h-11">Review deployment readiness</a>}
    {result && <button type="button" onClick={() => exportCsv(result)} className="portal-btn portal-btn-secondary">
      <ArrowDownTrayIcon aria-hidden="true" className="h-4 w-4" />Export CSV
    </button>}
  </>
  const description = 'Select a solution in an environment, or upload an export, to see its engine and publish details, environment variables, formulas, theme, performance and ALM findings. The analysis is read-only and deterministic; an AI summary is optional and only runs when you ask for it.'

  return (
    <div className="space-y-6">
      {embedded ? (
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="min-w-0 flex-1">
            <h3 className="text-xl font-bold">Portal 360 solution analysis</h3>
            <p className="portal-standard-muted mt-1 text-sm">{description}</p>
          </div>
          {actions}
        </div>
      ) : (
        <PageHeader
          eyebrow="Power Platform"
          title="Solution analysis"
          description={description}
          icon={DocumentMagnifyingGlassIcon}
          accent="blue"
          className="mb-0"
          actions={actions}
        />
      )}
      {!embedded && (
        <div role="group" aria-label="Analysis source" className="portal-strip flex flex-wrap gap-1 rounded-lg p-1">
          <button type="button" aria-pressed={mode === 'environment'} onClick={() => setMode('environment')}
            className={`portal-btn portal-btn-sm ${mode === 'environment' ? 'portal-btn-primary' : 'portal-btn-ghost'}`}>From an environment</button>
          <button type="button" aria-pressed={mode === 'upload'} onClick={() => setMode('upload')}
            className={`portal-btn portal-btn-sm ${mode === 'upload' ? 'portal-btn-primary' : 'portal-btn-ghost'}`}>Upload a ZIP</button>
        </div>
      )}
      {mode === 'environment' && !embedded ? <EnvironmentAnalysis /> : <>
      <div
        onDragLeave={() => setDragging(false)}
        onDrop={event => { event.preventDefault(); setDragging(false); selectFile(event.dataTransfer.files?.[0]) }}
        className={`portal-card border-2 border-dashed p-6 ${dragging ? 'outline-2 outline-offset-2' : ''}`}
      >
        <div className="flex flex-col items-center gap-3 text-center">
          <ArrowUpTrayIcon aria-hidden="true" className="h-8 w-8" />
          <p className="text-sm font-medium">
            Drop a solution .zip here, or <button type="button" onClick={() => inputRef.current?.click()} className="portal-btn portal-btn-secondary">Browse files</button>
          </p>
          <p className="portal-standard-muted text-xs">
            Export from the Power Apps maker portal, or analyze directly from an environment on the Solutions page. Maximum {MAX_UPLOAD_MB} MB.
          </p>
          <input ref={inputRef} type="file" accept=".zip,application/zip" aria-label="Solution ZIP file" className="hidden"
            onChange={event => selectFile(event.target.files?.[0])} />
          {file && <div className="flex flex-wrap items-center justify-center gap-3 pt-1">
            <span className="break-all text-sm">{file.name} ({(file.size / 1024 / 1024).toFixed(1)} MB)</span>
            <button type="button" onClick={runAnalysis} disabled={loading} className="portal-btn portal-btn-primary">
              {loading ? <ArrowPathIcon aria-hidden="true" className="h-4 w-4 animate-spin motion-reduce:animate-none" /> : <DocumentMagnifyingGlassIcon aria-hidden="true" className="h-4 w-4" />}
              {loading ? 'Analyzing...' : 'Analyze solution'}
            </button>
          </div>}
        </div>
      </div>
      {loading && <p role="status" className="portal-standard-muted text-sm">Analyzing the solution. The report will appear when analysis finishes.</p>}
      {error && <div role="alert" className="portal-standard-status portal-standard-status-danger">
        <ExclamationTriangleIcon aria-hidden="true" className="h-5 w-5 shrink-0" /><span>{error}</span>
      </div>}
      {result && <SolutionAnalysisReport result={result} headingLevel={embedded ? 4 : 2} />}
      </>}
    </div>
  )
}
