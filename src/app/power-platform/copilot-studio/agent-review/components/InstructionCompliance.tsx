'use client'

import { useCallback, useState } from 'react'
import { ArrowPathIcon, ChevronDownIcon, SparklesIcon } from '@heroicons/react/24/outline'
import { COMPLIANCE_CRITERIA } from '@/lib/copilot-studio/agent-review/criteria'
import type { InstructionEvaluation, ReviewSeverity } from '@/lib/copilot-studio/agent-review/types'

const SEVERITY_STYLES: Record<ReviewSeverity, string> = {
  High: 'bg-(--portal-standard-danger-bg) text-(--portal-standard-danger-text)',
  Medium: 'bg-(--portal-standard-warning-bg) text-(--portal-standard-warning-text)',
  Low: 'bg-(--portal-standard-info-bg) text-(--portal-standard-info-text)',
}

interface Props {
  agentName: string
  instructions?: string
}

/**
 * Grades the agent's system instructions against the fifteen compliance
 * criteria. This is the only part of the review that calls a language model, so
 * it stays opt-in behind a button.
 */
export default function InstructionCompliance({ agentName, instructions }: Props) {
  const [open, setOpen] = useState(false)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [evaluation, setEvaluation] = useState<InstructionEvaluation | null>(null)

  const evaluate = useCallback(async () => {
    if (!instructions) return
    setLoading(true)
    setError(null)
    try {
      const response = await fetch('/api/power-platform/copilot-studio/agent-review/instructions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ instructions, agentName }),
      })
      const data = await response.json().catch(() => null)
      if (!response.ok) {
        throw new Error(data?.error || `Evaluation failed (HTTP ${response.status})`)
      }
      setEvaluation(data as InstructionEvaluation)
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setLoading(false)
    }
  }, [agentName, instructions])

  if (!instructions) {
    return (
      <p className="text-sm text-(--portal-standard-muted)">
        No agent instructions were found in this export, so the instruction rubric could not be applied.
      </p>
    )
  }

  return (
    <div className="border-t border-(--portal-standard-border) pt-4 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <button
          onClick={() => setOpen((value) => !value)}
          className="flex items-center gap-1.5 text-sm text-(--portal-standard-muted) hover:text-(--portal-standard-text)"
        >
          <ChevronDownIcon className={`h-4 w-4 transition-transform ${open ? 'rotate-180' : ''}`} />
          Agent instructions ({instructions.length.toLocaleString()} characters)
        </button>
        <button
          onClick={evaluate}
          disabled={loading}
          className="flex items-center gap-1.5 px-3 py-1.5 text-sm rounded-lg border border-(--portal-standard-border) hover:bg-(--portal-standard-border)/30 disabled:opacity-50 transition-colors"
        >
          {loading ? <ArrowPathIcon className="h-4 w-4 animate-spin" /> : <SparklesIcon className="h-4 w-4" />}
          {loading ? 'Checking…' : `Check against ${COMPLIANCE_CRITERIA.length} criteria`}
        </button>
      </div>

      {open && (
        <pre className="portal-strip p-3 text-xs whitespace-pre-wrap break-words max-h-64 overflow-auto text-slate-300">
          {instructions}
        </pre>
      )}

      {error && <p className="text-sm text-(--portal-standard-danger-text)">{error}</p>}

      {evaluation && (
        <div className="space-y-3">
          <p className="text-sm text-(--portal-standard-muted)">
            Instruction score <span className="font-semibold">{evaluation.instructionScore}%</span> —{' '}
            {evaluation.passedCriteria.length} of {COMPLIANCE_CRITERIA.length} criteria met, graded by{' '}
            {evaluation.model}.
          </p>
          {evaluation.unmappedIssueCount ? (
            <p role="status" className="text-sm text-[color:var(--portal-severity-warning-text)]">
              The model also reported {evaluation.unmappedIssueCount} finding
              {evaluation.unmappedIssueCount === 1 ? '' : 's'} that did not match a rubric criterion. They are not
              shown or scored, so treat this result as a minimum.
            </p>
          ) : null}
          {evaluation.issues.length === 0 ? (
            <p className="text-sm text-(--portal-standard-success-text)">
              These instructions satisfy every criterion in the rubric.
            </p>
          ) : (
            <ul className="space-y-2">
              {evaluation.issues.map((issue) => (
                <li key={issue.id} className="rounded-lg border border-(--portal-standard-border) p-3">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-sm font-medium text-(--portal-standard-text)">{issue.title}</span>
                    <span className={`px-2 py-0.5 rounded-full text-[11px] font-medium ${SEVERITY_STYLES[issue.severity]}`}>
                      {issue.severity}
                    </span>
                  </div>
                  <p className="mt-1 text-sm text-(--portal-standard-muted)">{issue.description}</p>
                  {issue.recommendation && (
                    <p className="mt-1.5 text-sm text-(--portal-standard-muted)">{issue.recommendation}</p>
                  )}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  )
}
