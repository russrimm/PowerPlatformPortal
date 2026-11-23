'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { ArrowDownTrayIcon, ArrowPathIcon, ArrowUpTrayIcon, DocumentMagnifyingGlassIcon, ExclamationTriangleIcon } from '@heroicons/react/24/outline'
import type { SolutionAnalysisResponse } from '@/lib/power-platform/solution-analysis/types'
import PageHeader from '@/app/components/PageHeader'
import SolutionAnalysisReport from './SolutionAnalysisReport'

const MAX_UPLOAD_MB = 100

function csvCell(value: unknown): string {
  return `"${String(value ?? '').replace(/"/g, '""')}"`
}

function exportCsv(result: SolutionAnalysisResponse) {
  const { metadata } = result
  const header = ['Area', 'Severity', 'Subject', 'Detail', 'Location']
  const rows: string[][] = []
  for (const finding of metadata.security) {
    rows.push(['Security', finding.severity, finding.subject, finding.detail, finding.file])
  }
  for (const flow of metadata.flowLint) {
    for (const finding of flow.findings) {
      rows.push(['Flow', finding.severity, flow.flowName, finding.message, finding.path ?? flow.fileName])
    }
  }
  for (const app of metadata.canvasApps) {
    for (const finding of app.findings) {
      rows.push(['Canvas app', finding.severity, app.name, finding.message, finding.context])
    }
  }
  const csv = [header, ...rows].map(row => row.map(csvCell).join(',')).join('\n')
  const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8;' }))
  const link = document.createElement('a')
  link.href = url
  link.download = `${metadata.manifest.uniqueName ?? 'solution'}-analysis.csv`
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
  const description = 'Upload an exported Power Platform solution to inventory its components and check flows, canvas apps, and connections for security, performance, and ALM problems. Findings are produced deterministically on the server, then summarized with AI.'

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
      <div
        onDragOver={event => { event.preventDefault(); setDragging(true) }}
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
    </div>
  )
}
