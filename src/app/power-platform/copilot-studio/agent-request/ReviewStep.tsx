'use client'

import { forwardRef } from 'react'
import { CheckCircleIcon } from '@heroicons/react/24/outline'
import { DEFAULT_PUBLISHER_PREFIX, MODERN_AGENT_LANGUAGE_OPTIONS, MODERN_AGENT_MODEL_OPTIONS, MODERN_AGENT_PRESETS, type ModernAgentDraft } from '@/lib/copilot-studio/modern-agent-defaults'
import type { ActiveTenant } from '@/lib/hooks/useActiveTenant'
import type { ModernAgentRequest } from '@/lib/schemas/modern-agent-request'
import AutoCreatePanel from './AutoCreatePanel'
import DownloadPanel from './DownloadPanel'

const muted = 'text-[var(--portal-standard-muted)]'
const AI_FIELDS: ReadonlyArray<keyof ModernAgentDraft> = ['audience', 'instructions', 'boundaries', 'escalation', 'acceptance']

function Source({ name, derived, aiDrafted }: { name: keyof ModernAgentDraft; derived: ReadonlySet<keyof ModernAgentDraft>; aiDrafted: boolean }) {
  const label = derived.has(name) ? 'Default' : aiDrafted && AI_FIELDS.includes(name) ? 'AI draft' : 'Yours'
  return <span className="portal-pill ml-2 align-middle text-xs">{label}</span>
}

const ReviewStep = forwardRef<HTMLHeadingElement, {
  request: ModernAgentRequest
  derived: ReadonlySet<keyof ModernAgentDraft>
  preset: ModernAgentDraft['preset']
  aiDrafted: boolean
  tenant: ActiveTenant | null
  adoptPrefix: (prefix: string) => ModernAgentRequest | null
  onBack: () => void
}>(function ReviewStep({ request, derived, preset, aiDrafted, tenant, adoptPrefix, onBack }, headingRef) {
  const model = MODERN_AGENT_MODEL_OPTIONS.find(item => item.value === request.model)?.label ?? request.model
  const language = MODERN_AGENT_LANGUAGE_OPTIONS.find(item => item.value === request.language)?.label ?? request.language
  const rows: Array<[string, string, keyof ModernAgentDraft | null]> = [
    ['Agent name', request.displayName, 'displayName'],
    ['Purpose', request.purpose, 'purpose'],
    ['Starting point', MODERN_AGENT_PRESETS.find(item => item.id === preset)?.label ?? preset, 'preset'],
    ['Environment', `${request.environment.displayName} (${request.environment.environmentId})`, null],
    ['Tenant', tenant ? `${tenant.displayName}${tenant.isHome ? ' (signed-in tenant)' : ''}` : 'Your signed-in tenant', null],
    ['Reasoning model', model, 'model'],
    ['Language', language, 'language'],
    ['Schema name', request.schemaName, 'schemaName'],
    ['Publisher prefix', request.publisherPrefix, 'publisherPrefix'],
    ['Business owner', request.owner, 'owner'],
    ['Knowledge', request.knowledgeUrl ? `${request.knowledgeName} (SharePoint folder)` : 'None', 'knowledgeUrl'],
    ['Reusable procedure', request.procedure ? request.procedureName : 'None', 'procedure'],
    ['Access', 'Microsoft sign-in required. Readers only. Not published.', null],
  ]
  const text: Array<[string, string, keyof ModernAgentDraft]> = [
    ['Intended users', request.audience, 'audience'],
    ['Working instructions', request.instructions, 'instructions'],
    ['Out of scope and safety rules', request.boundaries, 'boundaries'],
    ['Human handoff', request.escalation, 'escalation'],
    ['Acceptance scenarios', request.acceptance, 'acceptance'],
  ]
  return (
    <div className="space-y-6">
      <section className="portal-card space-y-5 rounded-2xl border p-5 sm:p-7" aria-labelledby="review-heading">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 ref={headingRef} id="review-heading" tabIndex={-1} className="flex items-center gap-2 text-xl font-semibold">
              <CheckCircleIcon className="h-6 w-6" aria-hidden="true" /> Review what will be created
            </h2>
            <p className={`mt-1 text-sm ${muted}`}>Nothing has been created or sent. Choose how to create it below.</p>
          </div>
          <button type="button" onClick={onBack} className="portal-btn portal-btn-ghost min-h-11">Back to edit</button>
        </div>
        <dl className="grid gap-x-8 gap-y-3 text-sm sm:grid-cols-2">
          {rows.map(([label, value, source]) => (
            <div key={label} className="min-w-0">
              <dt className={muted}>{label}{source && <Source name={source} derived={derived} aiDrafted={aiDrafted} />}</dt>
              <dd className="mt-1 break-words font-medium">{value}</dd>
              {label === 'Publisher prefix' && derived.has('publisherPrefix') && value === DEFAULT_PUBLISHER_PREFIX && (
                <dd className={`mt-1 text-xs ${muted}`}>Checking the environment replaces this with the prefix of its default publisher.</dd>
              )}
            </div>
          ))}
        </dl>
        <details className="rounded-xl border border-[var(--portal-standard-border)] p-4">
          <summary className="cursor-pointer text-sm font-medium">What the agent will be told</summary>
          <dl className="mt-4 space-y-4 text-sm">
            {text.map(([label, value, source]) => (
              <div key={label}>
                <dt className="font-medium">{label}<Source name={source} derived={derived} aiDrafted={aiDrafted} /></dt>
                <dd className={`mt-1 whitespace-pre-wrap break-words ${muted}`}>{value}</dd>
              </div>
            ))}
          </dl>
        </details>
      </section>
      <div className="grid items-start gap-6 lg:grid-cols-2">
        <AutoCreatePanel request={request} tenant={tenant} prefixIsDerived={derived.has('publisherPrefix')} adoptPrefix={adoptPrefix} />
        <DownloadPanel request={request} />
      </div>
    </div>
  )
})

export default ReviewStep
