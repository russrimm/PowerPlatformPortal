'use client'

import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'
import Link from 'next/link'
import { z } from 'zod'
import { ArrowDownTrayIcon, ArrowLeftIcon, ArrowPathIcon, CheckCircleIcon, CodeBracketIcon, ShieldCheckIcon, SparklesIcon } from '@heroicons/react/24/outline'
import {
  MODERN_AGENT_LANGUAGES, MODERN_AGENT_MODELS, MODERN_PACKAGING_WARNING, ModernAgentEnvironmentSchema,
  ModernAgentRequestSchema, type ModernAgentEnvironment, type ModernAgentRequest,
} from '@/lib/schemas/modern-agent-request'
import type { ModernAgentPackage } from '@/lib/copilot-studio/modern-agent-package'
import { MAX_DISPLAY_NAME_LENGTH } from '@/lib/copilot-studio/migration-commands'
import PackageReview from './PackageReview'
import PageHeader from '@/app/components/PageHeader'

type Draft = Omit<ModernAgentRequest, 'environment'> & { environmentId: string }
type TextFieldName = Exclude<keyof Draft, 'model' | 'language' | 'environmentId'>
const INITIAL: Draft = {
  environmentId: '', displayName: '', publisherPrefix: '', schemaName: '', owner: '',
  purpose: '', audience: '', instructions: '', boundaries: '', escalation: '',
  model: 'GPT5Chat', language: '1033', knowledgeUrl: '', knowledgeName: '',
  procedureName: '', procedure: '', integrations: '', acceptance: '',
}

const EnvironmentListSchema = z.object({
  value: z.array(z.object({
    name: z.string(),
    properties: z.object({
      displayName: z.string().optional(),
      linkedEnvironmentMetadata: z.object({ instanceUrl: z.string().nullable().optional() }).nullable().optional(),
    }),
  })),
  nextLink: z.string().nullable().optional(),
  '@odata.nextLink': z.string().nullable().optional(),
})

const muted = 'text-[var(--portal-standard-muted)]'

function RequestSection({ number, title, description, children }: {
  number: string; title: string; description: string; children: ReactNode
}) {
  return (
    <section className="portal-card rounded-2xl border p-5 sm:p-7" aria-labelledby={`section-${number}`}>
      <div className="mb-6 flex items-start gap-3">
        <span aria-hidden="true" className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-[var(--portal-standard-border)] font-mono text-sm">{number}</span>
        <div>
          <h2 id={`section-${number}`} className="text-lg font-semibold">{title}</h2>
          <p className={`mt-1 text-sm ${muted}`}>{description}</p>
        </div>
      </div>
      <div className="grid gap-5 sm:grid-cols-2">{children}</div>
    </section>
  )
}

function TextField({ name, label, hint, value, onChange, error, maxLength, multiline, optional }: {
  name: TextFieldName; label: string; hint: string; value: string; onChange: (value: string) => void
  error?: string; maxLength: number; multiline?: boolean; optional?: boolean
}) {
  const props = {
    id: name, name, value, maxLength, required: !optional,
    'aria-invalid': Boolean(error),
    'aria-describedby': `${name}-hint${error ? ` ${name}-error` : ''}`,
    className: 'portal-input mt-2 min-h-11 w-full rounded-lg border px-3 py-2 text-sm',
    onChange: (event: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => onChange(event.target.value),
  }
  return (
    <div className={multiline ? 'sm:col-span-2' : ''}>
      <label htmlFor={name} className="text-sm font-medium">{label}{optional ? ' (optional)' : ' *'}</label>
      {multiline ? <textarea {...props} rows={4} /> : <input {...props} type={name === 'knowledgeUrl' ? 'url' : 'text'} />}
      <p id={`${name}-hint`} className={`mt-1 text-xs ${muted}`}>{hint}</p>
      {error && <p id={`${name}-error`} className="mt-1 text-sm text-[var(--portal-standard-danger-text)]">{error}</p>}
    </div>
  )
}

export default function AgentRequestForm() {
  const [draft, setDraft] = useState<Draft>(INITIAL)
  const [environments, setEnvironments] = useState<ModernAgentEnvironment[]>([])
  const [loading, setLoading] = useState(true)
  const [envError, setEnvError] = useState<string | null>(null)
  const [partial, setPartial] = useState(false)
  const [reload, setReload] = useState(0)
  const [errors, setErrors] = useState<Record<string, string>>({})
  const [message, setMessage] = useState('')
  const [actionError, setActionError] = useState('')
  const [busy, setBusy] = useState(false)
  const [review, setReview] = useState<{ bundle: ModernAgentPackage; request: ModernAgentRequest } | null>(null)
  const errorRef = useRef<HTMLDivElement>(null)
  const reviewRef = useRef<HTMLHeadingElement>(null)
  const operation = useRef(0)
  const inFlight = useRef(false)
  const selected = environments.find(env => env.environmentId === draft.environmentId)

  useEffect(() => () => { operation.current += 1 }, [])
  useEffect(() => {
    const controller = new AbortController()
    async function load() {
      setLoading(true)
      setEnvError(null)
      setPartial(false)
      try {
        const response = await fetch('/api/power-platform/environments', { signal: controller.signal })
        if (controller.signal.aborted) return
        if (!response.ok) {
          setEnvError(response.status === 401 ? 'Sign in again to load your environments.'
            : response.status === 403 ? 'Your account cannot list these environments. Ask your administrator to confirm access.'
              : 'Environments could not be loaded. Retry before preparing a package.')
          return
        }
        const parsed = EnvironmentListSchema.safeParse(await response.json())
        if (controller.signal.aborted) return
        if (!parsed.success) {
          setEnvError('The environment response was incomplete or invalid. Retry before selecting a target.')
          return
        }
        const rows = parsed.data.value.filter(env => env.properties.linkedEnvironmentMetadata?.instanceUrl)
        const normalized = z.array(ModernAgentEnvironmentSchema).safeParse(rows.map(env => ({
          environmentId: env.name, displayName: env.properties.displayName ?? env.name,
          instanceUrl: env.properties.linkedEnvironmentMetadata?.instanceUrl,
        })))
        if (!normalized.success) {
          setEnvError('An environment has invalid target metadata. No package was prepared.')
          return
        }
        setEnvironments(normalized.data)
        setPartial(Boolean(parsed.data.nextLink || parsed.data['@odata.nextLink']))
      } catch {
        if (!controller.signal.aborted) setEnvError('Environments could not be loaded. Check your connection and retry.')
      } finally {
        if (!controller.signal.aborted) setLoading(false)
      }
    }
    void load()
    return () => controller.abort()
  }, [reload])

  useEffect(() => { if (review) reviewRef.current?.focus() }, [review])
  useEffect(() => { if (Object.keys(errors).length) errorRef.current?.focus() }, [errors])

  function update<K extends keyof Draft>(name: K, value: Draft[K]) {
    operation.current += 1
    setDraft(current => ({ ...current, [name]: value }))
    setReview(null)
    setErrors({})
    setActionError('')
    setMessage('')
  }

  function field(name: TextFieldName, label: string, hint: string, maxLength: number, multiline = false, optional = false) {
    return <TextField name={name} label={label} hint={hint} maxLength={maxLength} multiline={multiline} optional={optional}
      value={draft[name]} onChange={value => update(name, value)} error={errors[name]} />
  }

  async function prepare(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (inFlight.current || loading || envError) return
    const { environmentId: _environmentId, ...inputs } = draft
    const parsed = ModernAgentRequestSchema.safeParse({ ...inputs, environment: selected })
    if (!parsed.success) {
      setErrors(Object.fromEntries(parsed.error.issues.map(issue => [String(issue.path[0]), issue.message])))
      return
    }
    inFlight.current = true
    setBusy(true)
    setActionError('')
    setMessage('')
    const version = operation.current
    try {
      const { buildModernAgentPackage } = await import('@/lib/copilot-studio/modern-agent-package')
      const bundle = buildModernAgentPackage(parsed.data)
      if (version !== operation.current) return
      setReview({ bundle, request: parsed.data })
      setMessage('Package prepared locally. No agent has been created or published.')
    } catch {
      if (version === operation.current) setActionError('The package could not be prepared. Your inputs are unchanged; please retry.')
    } finally {
      inFlight.current = false
      setBusy(false)
    }
  }

  async function download() {
    if (!review || inFlight.current) return
    inFlight.current = true
    setBusy(true)
    setActionError('')
    const version = operation.current
    try {
      const { zipModernAgentPackage } = await import('@/lib/copilot-studio/modern-agent-package')
      const blob = await zipModernAgentPackage(review.bundle)
      if (version !== operation.current) return
      const url = URL.createObjectURL(blob)
      const link = document.createElement('a')
      link.href = url
      link.download = `${review.bundle.schemaName}-modern-agent.zip`
      link.click()
      setTimeout(() => URL.revokeObjectURL(url), 1000)
      setMessage('Download started. Follow the reviewed PAC steps to create the agent; it is not deployed or published yet.')
    } catch {
      if (version === operation.current) setActionError('The download could not be prepared. Please retry; your request is still here.')
    } finally {
      inFlight.current = false
      setBusy(false)
    }
  }

  const completed = [
    Boolean(selected && draft.displayName.trim() && draft.publisherPrefix.trim() && draft.schemaName.trim() && draft.owner.trim()),
    Boolean(draft.purpose.trim() && draft.audience.trim() && draft.instructions.trim()),
    Boolean(draft.boundaries.trim() && draft.escalation.trim() && draft.acceptance.trim()),
  ].filter(Boolean).length

  return (
    <div className="portal-surface min-h-screen text-[var(--portal-standard-text)]">
      <div className="mx-auto max-w-7xl space-y-7 p-4 sm:p-7">
        <Link href="/power-platform/copilot-studio" className="portal-btn portal-btn-ghost inline-flex gap-2">
          <ArrowLeftIcon className="h-4 w-4" aria-hidden="true" /> All agents
        </Link>
        <PageHeader
          className="mb-0!"
          eyebrow="Copilot Studio"
          title="Request a modern agent"
          icon={SparklesIcon}
          accent="teal"
          description={
            <>
              Describe the job, its users, and its limits. Build a GHCP agent workspace with instructions,
              optional knowledge and a reusable skill, then create it using the Power Platform CLI.{' '}
              <span className="block mt-1">Local preparation only. No tenant writes, automatic publication, or AI service calls. Required fields are marked *.</span>
            </>
          }
          actions={<span className="portal-pill text-xs">GitHub Copilot harness</span>}
        />
        <div role="note" className="rounded-xl border border-[var(--portal-standard-border)] p-4 text-sm">
          <h2 className="font-semibold">Creation tooling limitation</h2>
          <p className="mt-1">{MODERN_PACKAGING_WARNING}</p>
        </div>

        <div className="grid items-start gap-7 xl:grid-cols-[minmax(0,1fr)_22rem]">
          <form onSubmit={prepare} noValidate className="min-w-0 space-y-5" aria-label="Modern agent request">
            {Object.keys(errors).length > 0 && <div ref={errorRef} tabIndex={-1} role="alert" className="portal-card rounded-xl border p-4">
              <h2 className="font-semibold">Review the highlighted inputs</h2>
              <ul className="mt-2 list-inside list-disc text-sm">
                {Object.entries(errors).map(([name, error]) => <li key={name}><a className="underline" href={`#${name === 'environment' ? 'environmentId' : name}`}>{name === 'environment' ? 'Select a target environment.' : error}</a></li>)}
              </ul>
            </div>}
            <fieldset disabled={busy} className="min-w-0 space-y-5">
              <legend className="sr-only">Agent requirements</legend>
              <RequestSection number="01" title="Identity and destination" description="Choose a target and a unique identity. Nothing is created in this environment yet.">
                <div className="sm:col-span-2">
                  <label htmlFor="environmentId" className="text-sm font-medium">Target environment *</label>
                  <select id="environmentId" value={draft.environmentId} onChange={event => update('environmentId', event.target.value)}
                    disabled={loading || Boolean(envError)} required aria-invalid={Boolean(errors.environment)}
                    aria-describedby="environment-hint" className="portal-input mt-2 min-h-11 w-full rounded-lg border px-3 py-2 text-sm">
                    <option value="">{loading ? 'Loading environments...' : 'Choose an environment'}</option>
                    {environments.map(env => <option key={env.environmentId} value={env.environmentId}>{env.displayName} ({env.environmentId})</option>)}
                  </select>
                  <p id="environment-hint" className={`mt-2 break-words text-xs ${muted}`}>
                    {selected ? `${selected.displayName} | ${selected.environmentId} | ${selected.instanceUrl}` : 'Only returned environments with Dataverse are listed. Inventory access does not grant creation permission.'}
                  </p>
                  {loading && <p role="status" className="mt-2 text-sm">Loading accessible environments...</p>}
                  {envError && <div role="alert" className="mt-2 text-sm">{envError} <button type="button" className="portal-btn portal-btn-secondary mt-2" onClick={() => {
                    update('environmentId', '')
                    setEnvironments([])
                    setReload(value => value + 1)
                  }}><ArrowPathIcon className="h-4 w-4" aria-hidden="true" /> Retry environments</button></div>}
                  {!loading && !envError && environments.length === 0 && <p role="status" className="mt-2 text-sm">No accessible Dataverse environments were returned.</p>}
                  {partial && <p className="mt-2 text-sm">This is a partial environment list. If your target is missing, use the native Copilot Studio workflow.</p>}
                </div>
                {field('displayName', 'Agent name', `A recognizable name, up to ${MAX_DISPLAY_NAME_LENGTH} characters.`, MAX_DISPLAY_NAME_LENGTH)}
                {field('owner', 'Business owner', 'Person or team accountable for this request. This does not assign a platform role.', 200)}
                {field('publisherPrefix', 'Publisher prefix', 'Use your solution publisher prefix: 2-8 letters or digits, starting with a letter.', 8)}
                {field('schemaName', 'Unique schema name', 'For example, contoso_ServiceHelper. Start with your publisher prefix; confirm the full name is not already in use.', 100)}
                <div>
                  <label htmlFor="model" className="text-sm font-medium">Reasoning model *</label>
                  <select id="model" value={draft.model} onChange={event => {
                    const model = MODERN_AGENT_MODELS.find(item => item.value === event.target.value)
                    if (model) update('model', model.value)
                  }} className="portal-input mt-2 min-h-11 w-full rounded-lg border px-3 py-2 text-sm" aria-describedby="model-hint">
                    {MODERN_AGENT_MODELS.map(model => <option key={model.value} value={model.value}>{model.label}</option>)}
                  </select>
                  <p id="model-hint" className={`mt-1 text-xs ${muted}`}>Verified authoring identifiers, not a live availability list. Confirm region, entitlement, and tenant controls before import.</p>
                </div>
                <div>
                  <label htmlFor="language" className="text-sm font-medium">Primary language *</label>
                  <select id="language" value={draft.language} onChange={event => {
                    const language = MODERN_AGENT_LANGUAGES.find(item => item.value === event.target.value)
                    if (language) update('language', language.value)
                  }} className="portal-input mt-2 min-h-11 w-full rounded-lg border px-3 py-2 text-sm">
                    {MODERN_AGENT_LANGUAGES.map(language => <option key={language.value} value={language.value}>{language.label}</option>)}
                  </select>
                </div>
              </RequestSection>
              <RequestSection number="02" title="The job to be done" description="Specific inputs produce a useful agent. These requirements become its global instructions.">
                {field('purpose', 'Purpose and expected outcome', 'What should this agent help someone accomplish?', 1500, true)}
                {field('audience', 'Intended users', 'Who will use it, and what level of expertise should it assume?', 1000, true)}
                {field('instructions', 'Working instructions', 'Describe the steps, questions to ask, tone, and expected response format.', 6000, true)}
              </RequestSection>
              <RequestSection number="03" title="Knowledge and capabilities" description="Optional, concrete sources and procedures. Modern agents use knowledge, tools, and skills rather than classic topics.">
                {field('knowledgeName', 'Knowledge source name', 'A short name that describes the reference material.', 100, false, true)}
                {field('knowledgeUrl', 'SharePoint folder URL', 'Direct folder URL, not a sharing link. Retrieval permissions and availability must be confirmed after import.', 2000, false, true)}
                {field('procedureName', 'Reusable procedure name', 'A focused task, such as Prepare a support summary.', 100, false, true)}
                {field('procedure', 'Reusable procedure steps', 'Include when to use it, required inputs, ordered steps, output, and escalation. Generates an InlineAgentSkill.', 4000, true, true)}
                {field('integrations', 'Integrations to configure later', 'List systems, operations, inputs, and needed connections. Captured in request.json only; no tools or connections are provisioned.', 3000, true, true)}
              </RequestSection>
              <RequestSection number="04" title="Guardrails and acceptance" description="Define safe boundaries and what a successful result looks like before anyone publishes.">
                {field('boundaries', 'Out of scope and safety rules', 'What must the agent never do? Include sensitive data restrictions and approval requirements.', 2000, true)}
                {field('escalation', 'Human handoff', 'When should it stop, and which person, team, or process should it refer users to?', 1000, true)}
                {field('acceptance', 'Acceptance scenarios', 'Example requests and expected outcomes, including denied access or unavailable data. Saved for maker evaluation, not automatically executed.', 3000, true)}
              </RequestSection>
              <button type="submit" disabled={busy || loading || Boolean(envError) || environments.length === 0}
                className="portal-btn portal-btn-primary min-h-11 w-full justify-center sm:w-auto">
                <SparklesIcon className="h-5 w-5" aria-hidden="true" /> {busy ? 'Preparing...' : 'Build agent package'}
              </button>
            </fieldset>
          </form>

          <aside aria-label="Request summary" className="min-w-0 space-y-5 xl:sticky xl:top-6">
            <div className="portal-card rounded-2xl border p-6">
              <h2 className="text-lg font-semibold">Your agent, by design</h2>
              <p className={`mt-2 text-sm ${muted}`}>{completed} of 3 required input groups filled</p>
              <progress className="mt-3 h-2 w-full accent-[var(--portal-standard-accent)]" value={completed} max={3} aria-label="Required input groups filled" />
              <dl className="mt-5 space-y-4 text-sm">
                <div><dt className={muted}>Agent</dt><dd className="mt-1 break-words font-medium">{draft.displayName || 'Not named yet'}</dd></div>
                <div><dt className={muted}>Environment</dt><dd className="mt-1 break-words">{selected?.displayName ?? 'Not selected'}</dd></div>
                <div><dt className={muted}>Harness</dt><dd className="mt-1">GitHub Copilot (GHCP / CliCopilot)</dd></div>
                <div><dt className={muted}>Authentication</dt><dd className="mt-1">Microsoft sign-in required</dd></div>
              </dl>
            </div>
            <div className="portal-card space-y-3 rounded-2xl border p-6 text-sm">
              <ShieldCheckIcon className="h-6 w-6 text-[var(--portal-standard-accent)]" aria-hidden="true" />
              <h2 className="font-semibold">A safe starting point</h2>
              <p className={muted}>Authenticated access, explicit boundaries, and no action tools by default. Instructions do not replace platform permissions or approval controls.</p>
              <p className={muted}>Requirements stay in this tab until downloaded. Do not enter secrets. Leaving or refreshing the page discards the request.</p>
            </div>
            <div className="portal-card space-y-3 rounded-2xl border p-6 text-sm">
              <CodeBracketIcon className="h-6 w-6 text-[var(--portal-standard-accent)]" aria-hidden="true" />
              <h2 className="font-semibold">Prepare, create, then publish</h2>
              <p className={muted}>Download the workspace, package and import it with PAC as an authorized maker, then configure connections and evaluate in Studio. Publication is separate.</p>
              <Link href="/power-platform/copilot-studio/agent-builder" className="inline-block underline">Need the classic agent builder?</Link>
            </div>
          </aside>
        </div>
        {actionError && <p role="alert" className="portal-card rounded-xl border p-4">{actionError}</p>}
        <p role="status" className="text-sm">{message}</p>
        {review && <section className="portal-card space-y-5 rounded-2xl border p-5 sm:p-7" aria-labelledby="package-review">
          <h2 ref={reviewRef} id="package-review" tabIndex={-1} className="flex items-center gap-2 text-xl font-semibold">
            <CheckCircleIcon className="h-6 w-6" aria-hidden="true" /> Review your modern agent package
          </h2>
          <PackageReview bundle={review.bundle} request={review.request} />
          <button type="button" disabled={busy} onClick={() => void download()} className="portal-btn portal-btn-primary min-h-11">
            <ArrowDownTrayIcon className="h-5 w-5" aria-hidden="true" /> {busy ? 'Preparing download...' : 'Download agent workspace'}
          </button>
          <p className={`text-sm ${muted}`}>Prepared, not created. Changing any input clears this review so an outdated target or configuration cannot be downloaded.</p>
        </section>}
      </div>
    </div>
  )
}
