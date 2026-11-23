'use client'

import { useCallback, useMemo, useRef, useState } from 'react'
import {
  ArrowDownTrayIcon,
  ArrowPathIcon,
  ArrowUpTrayIcon,
  DocumentMagnifyingGlassIcon,
  ExclamationTriangleIcon,
} from '@heroicons/react/24/outline'
import type { SolutionReviewResponse } from '@/lib/copilot-studio/agent-review/types'
import { buildCsv } from '@/lib/dataverse/auditExport'
import AgentReviewCard from './components/AgentReviewCard'
import PageHeader from '@/app/components/PageHeader'
import EmptyState from '@/app/components/ui/EmptyState'

const MAX_UPLOAD_MB = 9

function exportCsv(result: SolutionReviewResponse) {
  const header = ['Agent', 'PatternId', 'Pattern', 'Category', 'Severity', 'Status', 'Detail', 'AffectedTopics']
  const rows = result.agents.flatMap((agent) =>
    agent.patterns.map((pattern) => [
      agent.botName,
      pattern.patternId,
      pattern.patternName,
      pattern.category,
      pattern.severity,
      pattern.status ? 'Pass' : 'Fail',
      pattern.description,
      pattern.topics.join('; '),
    ]),
  )
  const blob = new Blob([buildCsv(header, rows)], { type: 'text/csv;charset=utf-8;' })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = 'agent-review.csv'
  link.click()
  URL.revokeObjectURL(url)
}

export default function AgentReviewClient() {
  const inputRef = useRef<HTMLInputElement>(null)
  const [file, setFile] = useState<File | null>(null)
  const [result, setResult] = useState<SolutionReviewResponse | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [dragging, setDragging] = useState(false)

  const selectFile = useCallback((candidate: File | null | undefined) => {
    setError(null)
    setResult(null)
    if (!candidate) return
    if (!candidate.name.toLowerCase().endsWith('.zip')) {
      setError('Select a solution export with a .zip extension.')
      return
    }
    if (candidate.size > MAX_UPLOAD_MB * 1024 * 1024) {
      setError(`That export is larger than the ${MAX_UPLOAD_MB} MB limit.`)
      return
    }
    setFile(candidate)
  }, [])

  const runReview = useCallback(async () => {
    if (!file) return
    setLoading(true)
    setError(null)
    try {
      const body = new FormData()
      body.append('file', file)
      const response = await fetch('/api/power-platform/copilot-studio/agent-review', {
        method: 'POST',
        body,
      })
      const data = await response.json().catch(() => null)
      if (!response.ok) {
        throw new Error(data?.details || data?.error || `Review failed (HTTP ${response.status})`)
      }
      setResult(data as SolutionReviewResponse)
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setLoading(false)
    }
  }, [file])

  const summary = useMemo(() => {
    if (!result) return null
    const patterns = result.agents.flatMap((agent) => agent.patterns)
    const failing = patterns.filter((pattern) => !pattern.status)
    return {
      agents: result.agents.length,
      checks: patterns.length,
      failing: failing.length,
      high: failing.filter((pattern) => pattern.severity === 'High').length,
    }
  }, [result])

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Copilot Studio"
        title="Agent Review"
        icon={DocumentMagnifyingGlassIcon}
        accent="teal"
        description={
          <>
            Upload an exported Copilot Studio solution to check its agents against ten design
            anti-patterns. Everything runs on the server — no Dataverse calls and no AI Builder credits.
          </>
        }
        actions={
          result && result.agents.length > 0 ? (
            <button
              type="button"
              onClick={() => exportCsv(result)}
              className="portal-btn portal-btn-secondary inline-flex items-center gap-1.5"
            >
              <ArrowDownTrayIcon aria-hidden="true" className="h-4 w-4" />
              Export CSV
            </button>
          ) : undefined
        }
      />

      <div
        onDragOver={(event) => {
          event.preventDefault()
          setDragging(true)
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={(event) => {
          event.preventDefault()
          setDragging(false)
          selectFile(event.dataTransfer.files?.[0])
        }}
        className={`portal-card p-6 border-2 border-dashed transition-colors ${
          dragging ? 'border-(--portal-standard-info-text) bg-(--portal-standard-info-bg)/50' : 'border-(--portal-standard-border)'
        }`}
      >
        <div className="flex flex-col items-center text-center gap-3">
          <ArrowUpTrayIcon className="h-8 w-8 text-(--portal-standard-muted)" />
          <div>
            <p className="text-sm font-medium text-(--portal-standard-text)">
              Drop a solution .zip here, or
              <button
                type="button"
                onClick={() => inputRef.current?.click()}
                className="ml-1 text-(--portal-standard-info-text) hover:underline"
              >
                browse
              </button>
            </p>
            <p className="mt-1 text-xs text-(--portal-standard-muted)">
              In Copilot Studio, open the agent, then Settings &rarr; Advanced &rarr; Metadata to find the
              solution, and export it as unmanaged from the Power Apps maker portal. Maximum {MAX_UPLOAD_MB} MB.
            </p>
          </div>
          <input
            aria-label="Upload solution ZIP file"
            ref={inputRef}
            type="file"
            accept=".zip,application/zip"
            className="hidden"
            onChange={(event) => selectFile(event.target.files?.[0])}
          />
          {file && (
            <div className="flex flex-wrap items-center justify-center gap-3 pt-1">
              <span className="text-sm text-(--portal-standard-muted)">
                {file.name} ({(file.size / 1024 / 1024).toFixed(1)} MB)
              </span>
              <button
                type="button"
                onClick={runReview}
                disabled={loading}
                className="portal-btn portal-btn-primary inline-flex items-center gap-1.5"
              >
                {loading ? (
                  <ArrowPathIcon aria-hidden="true" className="h-4 w-4 animate-spin motion-reduce:animate-none" />
                ) : (
                  <DocumentMagnifyingGlassIcon aria-hidden="true" className="h-4 w-4" />
                )}
                {loading ? 'Reviewing…' : 'Review agents'}
              </button>
            </div>
          )}
        </div>
      </div>

      {error && (
        <div role="alert" className="portal-card p-4 border border-(--portal-standard-danger-text)/30 bg-(--portal-standard-danger-bg)">
          <div className="flex items-start gap-2 text-sm text-(--portal-standard-danger-text)">
            <ExclamationTriangleIcon aria-hidden="true" className="h-5 w-5 flex-shrink-0" />
            <span>{error}</span>
          </div>
        </div>
      )}

      {result?.warnings.map((warning) => (
        <div
          key={warning}
          role="status"
          className="portal-card p-4 border border-(--portal-standard-warning-text)/30 bg-(--portal-standard-warning-bg) text-sm text-(--portal-standard-warning-text)"
        >
          {warning}
        </div>
      ))}

      {result && result.agents.length === 0 && (
        <EmptyState
          title="No agents found in this solution"
          description="The export did not contain any Copilot Studio agents. Export the solution that contains your agent as unmanaged and try again."
          action={{ label: 'Choose another file', onClick: () => inputRef.current?.click() }}
        />
      )}

      {summary && (
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
          {[
            { label: 'Agents reviewed', value: summary.agents },
            { label: 'Checks run', value: summary.checks },
            { label: 'Findings', value: summary.failing },
            { label: 'High severity', value: summary.high },
          ].map((stat) => (
            <div key={stat.label} className="portal-card p-4 text-center">
              <div className="text-2xl font-semibold text-(--portal-standard-text)">{stat.value}</div>
              <div className="mt-1 text-xs text-(--portal-standard-muted)">{stat.label}</div>
            </div>
          ))}
        </div>
      )}

      {result?.agents.map((agent) => (
        <AgentReviewCard key={agent.botId} agent={agent} />
      ))}
    </div>
  )
}
