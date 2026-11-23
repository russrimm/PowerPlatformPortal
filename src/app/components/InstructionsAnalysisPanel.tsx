'use client'

import { useCallback, useState } from 'react'
import {
  SparklesIcon,
  CheckCircleIcon,
  ExclamationTriangleIcon,
  ArrowPathIcon,
  LightBulbIcon,
  ChevronDownIcon,
  ChevronUpIcon,
} from '@heroicons/react/24/outline'

interface Improvement {
  title: string
  detail: string
  category?: string
  severity?: 'low' | 'medium' | 'high'
}

interface Analysis {
  verdict: 'meets-best-practices' | 'minor-improvements' | 'significant-improvements'
  summary: string
  strengths: string[]
  improvements: Improvement[]
  rewrite?: string
}

interface Props {
  instructions: string
  agentName?: string
  modelName?: string
  fieldLabel?: string
}

const VERDICT_LABEL: Record<Analysis['verdict'], string> = {
  'meets-best-practices': 'Meets best practices',
  'minor-improvements': 'Minor improvements suggested',
  'significant-improvements': 'Significant improvements recommended',
}

const SEVERITY_BADGE: Record<NonNullable<Improvement['severity']>, string> = {
  low: 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-400',
  medium: 'bg-amber-100 text-amber-700 dark:bg-amber-900/40 dark:text-amber-300',
  high: 'bg-red-100 text-red-700 dark:bg-red-900/40 dark:text-red-300',
}

function verdictBoxClasses(verdict: Analysis['verdict']): string {
  switch (verdict) {
    case 'meets-best-practices':
      return 'border-emerald-200 dark:border-emerald-900/40 bg-emerald-50/60 dark:bg-emerald-900/20'
    case 'minor-improvements':
      return 'border-sky-200 dark:border-sky-900/40 bg-sky-50/60 dark:bg-sky-900/20'
    case 'significant-improvements':
      return 'border-amber-200 dark:border-amber-900/40 bg-amber-50/60 dark:bg-amber-900/20'
  }
}

function VerdictIcon({ verdict }: { verdict: Analysis['verdict'] }) {
  if (verdict === 'meets-best-practices') {
    return <CheckCircleIcon className="w-5 h-5 text-emerald-600 dark:text-emerald-400 flex-shrink-0" />
  }
  if (verdict === 'minor-improvements') {
    return <LightBulbIcon className="w-5 h-5 text-sky-600 dark:text-sky-400 flex-shrink-0" />
  }
  return <ExclamationTriangleIcon className="w-5 h-5 text-amber-600 dark:text-amber-400 flex-shrink-0" />
}

/**
 * Renders an "Analyze" affordance for any agent's system instructions/prompt
 * and displays an AI-generated best-practices review. Reusable across agent
 * surfaces (Copilot Studio, Azure AI Foundry, Microsoft 365 declarative
 * agents, etc.) since the underlying API only requires the raw instruction
 * text plus optional display metadata.
 */
export default function InstructionsAnalysisPanel({ instructions, agentName, modelName, fieldLabel }: Props) {
  const [loading, setLoading] = useState(false)
  const [analysis, setAnalysis] = useState<Analysis | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [model, setModel] = useState<string | null>(null)
  const [showRewrite, setShowRewrite] = useState(false)

  const runAnalysis = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const res = await fetch('/api/agents/analyze-instructions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ instructions, agentName, modelName, fieldLabel }),
      })
      const data = await res.json().catch(() => ({})) as { analysis?: Analysis; model?: string; error?: string }
      if (!res.ok) {
        setError(data?.error || `Analysis failed (${res.status})`)
        setAnalysis(null)
        setModel(null)
      } else if (data.analysis) {
        setAnalysis(data.analysis)
        setModel(data.model ?? null)
        setShowRewrite(false)
      } else {
        setError('Unexpected response from analysis service')
      }
    } catch (e) {
      setError((e as Error)?.message || 'Network error')
    } finally {
      setLoading(false)
    }
  }, [instructions, agentName, modelName, fieldLabel])

  // Empty state — no analysis yet
  if (!analysis && !loading && !error) {
    return (
      <div className="mb-3 rounded-xl border border-dashed border-slate-300 dark:border-slate-700 bg-slate-50/50 dark:bg-slate-800/30 p-3 flex items-center justify-between gap-3">
        <div className="flex items-center gap-2 text-sm text-slate-600 dark:text-slate-400">
          <SparklesIcon className="w-4 h-4 text-portal-accent-violet-fg" />
          <span>Run an AI review of these instructions against prompting best practices.</span>
        </div>
        <button
          type="button"
          onClick={runAnalysis}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg bg-portal-accent-violet-solid hover:bg-portal-accent-violet-solid-hover text-white transition-colors"
        >
          <SparklesIcon className="w-3.5 h-3.5" />
          Analyze
        </button>
      </div>
    )
  }

  // Loading state
  if (loading) {
    return (
      <div className="mb-3 rounded-xl border border-portal-accent-violet-border bg-portal-accent-violet-bg/60 p-4 flex items-center gap-3">
        <span className="inline-block w-4 h-4 border-2 border-portal-accent-violet-border border-t-transparent rounded-full animate-spin" />
        <span className="text-sm text-portal-accent-violet-fg">Analyzing instructions with the connected LLM…</span>
      </div>
    )
  }

  // Error state
  if (error && !analysis) {
    return (
      <div className="mb-3 rounded-xl border border-red-200 dark:border-red-900/40 bg-red-50/60 dark:bg-red-900/20 p-3">
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-start gap-2 min-w-0">
            <ExclamationTriangleIcon className="w-5 h-5 text-red-600 dark:text-red-400 flex-shrink-0 mt-0.5" />
            <div className="min-w-0">
              <div className="text-sm font-medium text-red-700 dark:text-red-300">Analysis unavailable</div>
              <div className="text-xs text-red-600/80 dark:text-red-400/80 break-words">{error}</div>
            </div>
          </div>
          <button
            type="button"
            onClick={runAnalysis}
            className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium rounded-lg border border-red-300 dark:border-red-700 text-red-700 dark:text-red-300 hover:bg-red-100 dark:hover:bg-red-900/40 transition-colors flex-shrink-0"
          >
            <ArrowPathIcon className="w-3.5 h-3.5" />
            Retry
          </button>
        </div>
      </div>
    )
  }

  // Results
  if (!analysis) return null
  const hasImprovements = analysis.improvements.length > 0

  return (
    <div className={`mb-3 rounded-xl border ${verdictBoxClasses(analysis.verdict)}`}>
      <div className="px-4 py-3 flex items-start justify-between gap-3">
        <div className="flex items-start gap-2.5 min-w-0">
          <VerdictIcon verdict={analysis.verdict} />
          <div className="min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <span className="text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                AI Instruction Review
              </span>
              <span className="text-[11px] px-1.5 py-0.5 rounded-md bg-white/70 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300">
                {VERDICT_LABEL[analysis.verdict]}
              </span>
            </div>
            {analysis.summary && (
              <p className="mt-1.5 text-sm text-slate-700 dark:text-slate-200 leading-relaxed">{analysis.summary}</p>
            )}
          </div>
        </div>
        <button
          type="button"
          onClick={runAnalysis}
          disabled={loading}
          title="Re-run analysis"
          className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium rounded-lg border border-slate-300 dark:border-slate-600 text-slate-600 dark:text-slate-300 hover:bg-white/60 dark:hover:bg-slate-800/60 transition-colors flex-shrink-0 disabled:opacity-60"
        >
          <ArrowPathIcon className="w-3.5 h-3.5" />
          Re-run
        </button>
      </div>

      {(analysis.strengths.length > 0 || hasImprovements || analysis.rewrite) && (
        <div className="border-t border-slate-200/70 dark:border-slate-700/60 px-4 py-3 space-y-3">
          {analysis.strengths.length > 0 && (
            <div>
              <div className="text-[11px] font-semibold uppercase tracking-wider text-emerald-700 dark:text-emerald-300 mb-1.5">
                What&apos;s working
              </div>
              <ul className="space-y-1">
                {analysis.strengths.map((s, i) => (
                  <li key={i} className="text-sm text-slate-700 dark:text-slate-200 flex gap-2">
                    <span className="text-emerald-500 dark:text-emerald-400 flex-shrink-0">✓</span>
                    <span>{s}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}

          {hasImprovements && (
            <div>
              <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-1.5">
                Recommended improvements
              </div>
              <ul className="space-y-2">
                {analysis.improvements.map((imp, i) => (
                  <li key={i} className="rounded-lg bg-white/70 dark:bg-slate-800/40 border border-slate-200 dark:border-slate-700 p-2.5">
                    <div className="flex items-center gap-2 flex-wrap mb-1">
                      <span className="text-sm font-medium text-slate-800 dark:text-slate-100">{imp.title}</span>
                      {imp.severity && (
                        <span className={`text-[10px] px-1.5 py-0.5 rounded-md font-medium uppercase tracking-wide ${SEVERITY_BADGE[imp.severity]}`}>
                          {imp.severity}
                        </span>
                      )}
                      {imp.category && (
                        <span className="text-[10px] px-1.5 py-0.5 rounded-md font-medium uppercase tracking-wide bg-slate-100 text-slate-600 dark:bg-slate-700 dark:text-slate-300">
                          {imp.category}
                        </span>
                      )}
                    </div>
                    {imp.detail && (
                      <p className="text-sm text-slate-600 dark:text-slate-300 leading-relaxed">{imp.detail}</p>
                    )}
                  </li>
                ))}
              </ul>
            </div>
          )}

          {!hasImprovements && analysis.verdict === 'meets-best-practices' && (
            <p className="text-sm text-emerald-700 dark:text-emerald-300 flex items-center gap-1.5">
              <CheckCircleIcon className="w-4 h-4" />
              No changes recommended — these instructions already follow LLM prompting best practices.
            </p>
          )}

          {analysis.rewrite && (
            <div>
              <button
                type="button"
                onClick={() => setShowRewrite((v) => !v)}
                className="inline-flex items-center gap-1.5 text-xs font-medium text-portal-accent-violet-fg hover:underline"
              >
                {showRewrite ? <ChevronUpIcon className="w-3.5 h-3.5" /> : <ChevronDownIcon className="w-3.5 h-3.5" />}
                {showRewrite ? 'Hide suggested rewrite' : 'Show suggested rewrite'}
              </button>
              {showRewrite && (
                <pre className="mt-2 whitespace-pre-wrap break-words text-sm text-slate-700 dark:text-slate-200 bg-white/70 dark:bg-slate-900/60 border border-slate-200 dark:border-slate-700 rounded-lg p-3 font-sans leading-relaxed max-h-80 overflow-y-auto">
                  {analysis.rewrite}
                </pre>
              )}
            </div>
          )}
        </div>
      )}

      {model && (
        <div className="border-t border-slate-200/70 dark:border-slate-700/60 px-4 py-1.5 text-[10px] text-slate-400 dark:text-slate-500 uppercase tracking-wider">
          Reviewed by {model}
        </div>
      )}
    </div>
  )
}
