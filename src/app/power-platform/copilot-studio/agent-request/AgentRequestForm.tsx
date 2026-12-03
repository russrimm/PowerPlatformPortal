'use client'

import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import Link from 'next/link'
import { useSession } from 'next-auth/react'
import { z } from 'zod'
import { ArrowLeftIcon, ArrowPathIcon, SparklesIcon } from '@heroicons/react/24/outline'
import {
  EMPTY_MODERN_AGENT_DRAFT, MODERN_AGENT_PRESETS, previewModernAgentDefaults, resolveModernAgentRequest,
  type ModernAgentDraft,
} from '@/lib/copilot-studio/modern-agent-defaults'
import { requestModernAgentDraft } from '@/lib/copilot-studio/modern-agent-client'
import { ModernAgentEnvironmentSchema, type ModernAgentEnvironment, type ModernAgentRequest } from '@/lib/schemas/modern-agent-request'
import { MAX_DISPLAY_NAME_LENGTH } from '@/lib/copilot-studio/migration-commands'
import { useActiveTenant } from '@/lib/hooks/useActiveTenant'
import PageHeader from '@/app/components/PageHeader'
import AdvancedOptions from './AdvancedOptions'
import ReviewStep from './ReviewStep'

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
const input = 'portal-input mt-2 min-h-11 w-full rounded-lg border px-3 py-2 text-sm'
const LAST_ENVIRONMENT_KEY = 'portal360:modern-agent:environment'
const AI_FIELDS = ['audience', 'instructions', 'boundaries', 'escalation', 'acceptance'] as const
const BASIC_FIELDS = ['environmentId', 'displayName', 'purpose']

type Step = 'describe' | 'review'
type AiState = { phase: 'idle' } | { phase: 'working' } | { phase: 'done' } | { phase: 'error'; message: string }

function errorFor(name: string, errors: Record<string, string>) {
  const message = errors[name]
  return message ? <p id={`${name}-error`} className="mt-1 text-sm text-[var(--portal-standard-danger-text)]">{message}</p> : null
}

export default function AgentRequestForm() {
  const [draft, setDraft] = useState<ModernAgentDraft>(EMPTY_MODERN_AGENT_DRAFT)
  const [environments, setEnvironments] = useState<ModernAgentEnvironment[]>([])
  const [loading, setLoading] = useState(true)
  const [envError, setEnvError] = useState<string | null>(null)
  const [partial, setPartial] = useState(false)
  const [reload, setReload] = useState(0)
  const [errors, setErrors] = useState<Record<string, string>>({})
  const [step, setStep] = useState<Step>('describe')
  const [advancedOpen, setAdvancedOpen] = useState(false)
  const [environmentPrefix, setEnvironmentPrefix] = useState<string | null>(null)
  const [locale, setLocale] = useState<string | null>(null)
  const [aiDrafted, setAiDrafted] = useState(false)
  const [ai, setAi] = useState<AiState>({ phase: 'idle' })
  const errorRef = useRef<HTMLDivElement>(null)
  const reviewRef = useRef<HTMLHeadingElement>(null)
  const aiController = useRef<AbortController | null>(null)
  const { data: session } = useSession()
  const { tenant } = useActiveTenant()
  const selected = environments.find(env => env.environmentId === draft.environmentId)
  const signedInName = session?.user?.name ?? null

  const context = useMemo(() => ({ environments, signedInName, environmentPublisherPrefix: environmentPrefix, locale }),
    [environments, signedInName, environmentPrefix, locale])
  const resolved = useMemo(() => resolveModernAgentRequest(draft, context), [draft, context])
  const defaults = useMemo(
    () => previewModernAgentDefaults(draft, { signedInName, environmentPublisherPrefix: environmentPrefix }),
    [draft, signedInName, environmentPrefix],
  )

  useEffect(() => () => aiController.current?.abort(), [])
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
              : 'Environments could not be loaded. Retry before creating an agent.')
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
          setEnvError('An environment has invalid target metadata. No agent was prepared.')
          return
        }
        setEnvironments(normalized.data)
        setPartial(Boolean(parsed.data.nextLink || parsed.data['@odata.nextLink']))
        // One environment is chosen for you; otherwise the one used last time, if it is still listed.
        let remembered: string | null = null
        try { remembered = localStorage.getItem(LAST_ENVIRONMENT_KEY) } catch { remembered = null }
        const preselected = normalized.data.length === 1 ? normalized.data[0]!.environmentId
          : normalized.data.find(env => env.environmentId === remembered)?.environmentId ?? ''
        if (preselected) setDraft(current => (current.environmentId ? current : { ...current, environmentId: preselected }))
      } catch {
        if (!controller.signal.aborted) setEnvError('Environments could not be loaded. Check your connection and retry.')
      } finally {
        if (!controller.signal.aborted) setLoading(false)
      }
    }
    void load()
    return () => controller.abort()
  }, [reload])

  useEffect(() => { if (step === 'review') reviewRef.current?.focus() }, [step])
  useEffect(() => { if (Object.keys(errors).length) errorRef.current?.focus() }, [errors])

  function update<K extends keyof ModernAgentDraft>(name: K, value: ModernAgentDraft[K]) {
    setDraft(current => ({ ...current, [name]: value }))
    setErrors(current => {
      if (!(name in current)) return current
      const { [name]: _removed, ...rest } = current
      return rest
    })
    if (name === 'environmentId') {
      setEnvironmentPrefix(null)
      try { localStorage.setItem(LAST_ENVIRONMENT_KEY, String(value)) } catch { /* the choice just is not remembered */ }
    }
  }

  function review(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (loading || envError) return
    const nextLocale = typeof navigator === 'undefined' ? null : navigator.language
    const result = resolveModernAgentRequest(draft, { ...context, locale: nextLocale })
    if (!result.ok) {
      setErrors(result.errors)
      if (Object.keys(result.errors).some(name => !BASIC_FIELDS.includes(name))) setAdvancedOpen(true)
      return
    }
    setErrors({})
    setLocale(nextLocale)
    setStep('review')
  }

  function adoptPrefix(prefix: string): ModernAgentRequest | null {
    setEnvironmentPrefix(prefix)
    const next = resolveModernAgentRequest(draft, { ...context, environmentPublisherPrefix: prefix })
    return next.ok ? next.request : null
  }

  async function draftWithAi() {
    const name = draft.displayName.trim()
    const purpose = draft.purpose.trim()
    if (!name || !purpose) {
      setErrors({ ...(name ? {} : { displayName: 'Enter a name first.' }), ...(purpose ? {} : { purpose: 'Describe what it should do first.' }) })
      return
    }
    aiController.current?.abort()
    const controller = new AbortController()
    aiController.current = controller
    setAi({ phase: 'working' })
    try {
      const result = await requestModernAgentDraft({ displayName: name, purpose, preset: draft.preset }, controller.signal)
      if (controller.signal.aborted) return
      const body = result.body as { draft?: Partial<Record<(typeof AI_FIELDS)[number], string>>; error?: string } | null
      if (result.ok && body?.draft) {
        const suggested = body.draft
        setDraft(current => ({ ...current, ...Object.fromEntries(AI_FIELDS.map(field => [field, suggested[field] ?? current[field]])) }))
        setAiDrafted(true)
        setAdvancedOpen(true)
        setAi({ phase: 'done' })
      } else {
        setAi({ phase: 'error', message: typeof body?.error === 'string' && body.error.length < 300 ? body.error : 'The draft could not be created. Nothing was changed. Try again, or use the defaults.' })
      }
    } catch {
      // Aborted because the page was left.
    }
  }

  const summaryErrors = Object.entries(errors)

  return (
    <div className="portal-surface min-h-screen text-[var(--portal-standard-text)]">
      <div className="mx-auto max-w-5xl space-y-6 p-4 sm:p-7">
        <Link href="/power-platform/copilot-studio" className="portal-btn portal-btn-ghost inline-flex gap-2">
          <ArrowLeftIcon className="h-4 w-4" aria-hidden="true" /> All agents
        </Link>
        <PageHeader
          className="mb-0!"
          eyebrow="Copilot Studio"
          title="Create a modern agent"
          icon={SparklesIcon}
          accent="teal"
          description={
            <>
              Name the agent and say what it is for. Everything else has a sensible default that you can review and change.{' '}
              <span className="mt-1 block">Nothing leaves your browser until you check the environment, ask for an AI draft, or choose to create the agent.</span>
            </>
          }
          actions={<span className="portal-pill text-xs">GitHub Copilot harness</span>}
        />

        {step === 'review' && resolved.ok ? (
          <ReviewStep ref={reviewRef} request={resolved.request} derived={resolved.derived} preset={draft.preset} aiDrafted={aiDrafted}
            tenant={tenant} adoptPrefix={adoptPrefix} onBack={() => setStep('describe')} />
        ) : (
          <form onSubmit={review} noValidate className="min-w-0 space-y-6" aria-label="Create a modern agent">
            {summaryErrors.length > 0 && (
              <div ref={errorRef} tabIndex={-1} role="alert" className="portal-card rounded-xl border p-4">
                <h2 className="font-semibold">Fix {summaryErrors.length === 1 ? 'this' : 'these'} before you continue</h2>
                <ul className="mt-2 list-inside list-disc text-sm">
                  {summaryErrors.map(([name, message]) => (
                    <li key={name}><a className="underline" href={`#${BASIC_FIELDS.includes(name) ? name : `adv-${name}`}`}>{message}</a></li>
                  ))}
                </ul>
              </div>
            )}

            <section className="portal-card space-y-5 rounded-2xl border p-5 sm:p-7" aria-labelledby="basics-heading">
              <div>
                <h2 id="basics-heading" className="text-lg font-semibold">What do you want to create?</h2>
                <p className={`mt-1 text-sm ${muted}`}>Three answers are enough. Required fields are marked *.</p>
              </div>

              <div>
                <label htmlFor="environmentId" className="text-sm font-medium">Where should it be created? *</label>
                <select id="environmentId" value={draft.environmentId} onChange={event => update('environmentId', event.target.value)}
                  disabled={loading || Boolean(envError)} required aria-invalid={Boolean(errors.environmentId)}
                  aria-describedby={`environment-hint${errors.environmentId ? ' environmentId-error' : ''}`} className={input}>
                  <option value="">{loading ? 'Loading environments…' : 'Choose an environment'}</option>
                  {environments.map(env => <option key={env.environmentId} value={env.environmentId}>{env.displayName}</option>)}
                </select>
                <p id="environment-hint" className={`mt-1 break-words text-xs ${muted}`}>
                  {selected ? `${selected.environmentId}${tenant ? ` · Tenant: ${tenant.displayName}` : ''}` : 'Only environments with Dataverse are listed. Seeing an environment does not mean you can create agents in it.'}
                </p>
                {errorFor('environmentId', errors)}
                {loading && <p role="status" className="mt-2 text-sm">Loading accessible environments…</p>}
                {envError && (
                  <div role="alert" className="mt-2 text-sm">{envError}{' '}
                    <button type="button" className="portal-btn portal-btn-secondary mt-2" onClick={() => { update('environmentId', ''); setEnvironments([]); setReload(value => value + 1) }}>
                      <ArrowPathIcon className="h-4 w-4" aria-hidden="true" /> Retry environments
                    </button>
                  </div>
                )}
                {!loading && !envError && environments.length === 0 && <p role="status" className="mt-2 text-sm">No accessible Dataverse environments were returned.</p>}
                {partial && <p className="mt-2 text-sm">This is a partial environment list. If your target is missing, use the native Copilot Studio workflow.</p>}
              </div>

              <div>
                <label htmlFor="displayName" className="text-sm font-medium">Agent name *</label>
                <input id="displayName" name="displayName" type="text" value={draft.displayName} maxLength={MAX_DISPLAY_NAME_LENGTH} required
                  onChange={event => update('displayName', event.target.value)} aria-invalid={Boolean(errors.displayName)}
                  aria-describedby={`displayName-hint${errors.displayName ? ' displayName-error' : ''}`} className={input} />
                <p id="displayName-hint" className={`mt-1 text-xs ${muted}`}>A recognizable name, up to {MAX_DISPLAY_NAME_LENGTH} characters.</p>
                {errorFor('displayName', errors)}
              </div>

              <div>
                <label htmlFor="purpose" className="text-sm font-medium">What should it do? *</label>
                <textarea id="purpose" name="purpose" rows={3} value={draft.purpose} maxLength={500} required
                  onChange={event => update('purpose', event.target.value)} aria-invalid={Boolean(errors.purpose)}
                  aria-describedby={`purpose-hint${errors.purpose ? ' purpose-error' : ''}`} className={input} />
                <p id="purpose-hint" className={`mt-1 text-xs ${muted}`}>One or two sentences. For example: Help staff reset their VPN access and know when to call the help desk.</p>
                {errorFor('purpose', errors)}
              </div>

              <fieldset>
                <legend className="text-sm font-medium">Starting point</legend>
                <div className="mt-2 grid gap-3 sm:grid-cols-3">
                  {MODERN_AGENT_PRESETS.map(preset => (
                    <label key={preset.id} className="flex min-h-11 cursor-pointer gap-3 rounded-xl border border-[var(--portal-standard-border)] p-3 text-sm has-[:checked]:border-[var(--portal-standard-accent)] has-[:checked]:ring-1 has-[:checked]:ring-[var(--portal-standard-accent)]">
                      <input type="radio" name="preset" value={preset.id} checked={draft.preset === preset.id} onChange={() => update('preset', preset.id)} className="mt-1" />
                      <span><span className="block font-medium">{preset.label}</span><span className={`mt-1 block text-xs ${muted}`}>{preset.description}</span></span>
                    </label>
                  ))}
                </div>
              </fieldset>

              <div className="space-y-2 rounded-xl border border-[var(--portal-standard-border)] p-4">
                <button type="button" onClick={() => void draftWithAi()} disabled={ai.phase === 'working'} aria-describedby="ai-help" className="portal-btn portal-btn-secondary min-h-11">
                  <SparklesIcon className="h-5 w-5" aria-hidden="true" /> {ai.phase === 'working' ? 'Drafting…' : 'Draft the details for me'}
                </button>
                <p id="ai-help" className={`text-xs ${muted}`}>Optional. Sends only the name and purpose to this portal&apos;s configured Azure AI endpoint, then fills in the instructions for you to review. Nothing is sent unless you press the button.</p>
                <div role="status" className="text-sm">
                  {ai.phase === 'done' && 'The draft was added under Advanced options. Review it before you continue.'}
                  {ai.phase === 'error' && ai.message}
                </div>
              </div>
            </section>

            <AdvancedOptions draft={draft} defaults={defaults} errors={errors} open={advancedOpen} aiDrafted={aiDrafted}
              onToggle={setAdvancedOpen} onChange={update} />

            <div className="flex flex-wrap items-center gap-4">
              <button type="submit" disabled={loading || Boolean(envError) || environments.length === 0} className="portal-btn portal-btn-primary min-h-11 w-full justify-center sm:w-auto">
                Review
              </button>
              <p className={`text-sm ${muted}`}>You will see exactly what will be created before anything happens.</p>
            </div>
            <p className={`text-xs ${muted}`}>Need the classic builder? <Link href="/power-platform/copilot-studio/agent-builder" className="underline">Open the classic agent builder</Link>.</p>
          </form>
        )}
      </div>
    </div>
  )
}
