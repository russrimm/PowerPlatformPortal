'use client'

import { useCallback, useEffect, useReducer, useRef, useState } from 'react'
import {
  ArrowLeftIcon,
  ArrowPathIcon,
  ArrowRightIcon,
  ArrowTopRightOnSquareIcon,
  CheckCircleIcon,
  ChevronDownIcon,
  ChevronUpIcon,
  ClipboardDocumentIcon,
  CloudArrowUpIcon,
  CodeBracketIcon,
  ExclamationTriangleIcon,
  PlusIcon,
  SparklesIcon,
  TrashIcon,
  XMarkIcon,
} from '@heroicons/react/24/outline'
import { buildAgentYaml, buildFallbackTopicYaml, buildGreetingTopicYaml, buildQuestionTopicYaml, toSchemaName } from '@/lib/copilot-studio-yaml-builder'
import type { AgentConfig, ConversationStarter, TopicConfig, ModelHint } from '@/lib/copilot-studio-yaml-builder'
import { buildNativePortalLink } from '@/lib/nativePortalLinks'
import { getClientCsrfToken } from '@/lib/clientCsrf'
import PageHeader from '@/app/components/PageHeader'

// ─── Types ───────────────────────────────────────────────────────────────────

interface Environment {
  environmentId: string
  displayName: string
  instanceUrl: string | null
}

type Step = 'environment' | 'agent' | 'topics' | 'preview' | 'publish'

const STEPS: { id: Step; label: string }[] = [
  { id: 'environment', label: 'Environment' },
  { id: 'agent', label: 'Agent config' },
  { id: 'topics', label: 'Topics' },
  { id: 'preview', label: 'YAML preview' },
  { id: 'publish', label: 'Create draft' },
]

const MODEL_OPTIONS: { value: ModelHint; label: string; description: string }[] = [
  { value: 'GPT55Chat', label: 'GPT-5.5', description: 'Copilot Studio default; availability depends on the environment' },
  { value: 'GPT5Chat', label: 'GPT-5', description: 'Availability depends on the target environment' },
  { value: 'GPT4Chat', label: 'GPT-4', description: 'Legacy; Copilot Studio may substitute its default model' },
  { value: 'GPT4OChatNew', label: 'GPT-4o', description: 'Retired in Copilot Studio; may be substituted' },
  { value: 'GPT4MiniChat', label: 'GPT-4o mini', description: 'Legacy; Copilot Studio may substitute its default model' },
]

const LANGUAGE_OPTIONS = [
  { value: 'en-US', label: 'English (US)' },
  { value: 'en-GB', label: 'English (UK)' },
  { value: 'fr-FR', label: 'French' },
  { value: 'de-DE', label: 'German' },
  { value: 'es-ES', label: 'Spanish' },
  { value: 'it-IT', label: 'Italian' },
  { value: 'pt-BR', label: 'Portuguese (Brazil)' },
  { value: 'ja-JP', label: 'Japanese' },
  { value: 'ko-KR', label: 'Korean' },
  { value: 'zh-CN', label: 'Chinese (simplified)' },
  { value: 'nl-NL', label: 'Dutch' },
]

// ─── State ───────────────────────────────────────────────────────────────────

interface WizardState {
  step: Step
  // Step 1
  environments: Environment[]
  envsLoading: boolean
  envsError: string | null
  selectedEnv: Environment | null
  // Step 2
  displayName: string
  instructions: string
  description: string
  language: string
  aiModel: ModelHint
  enableGenerativeAnswers: boolean
  conversationStarters: ConversationStarter[]
  // Step 3
  topics: TopicConfig[]
  // Step 5
  publishing: boolean
  publishError: string | null
  inspectBeforeRetry: { botId?: string; copilotStudioUrl: string } | null
  publishResult: {
    botId: string
    copilotStudioUrl: string
    topicsCreated: number
  } | null
}

type Action =
  | { type: 'SET_STEP'; step: Step }
  | { type: 'SET_ENVS'; environments: Environment[]; error: null }
  | { type: 'SET_ENVS_ERROR'; error: string }
  | { type: 'SET_ENVS_LOADING'; loading: boolean }
  | { type: 'SELECT_ENV'; env: Environment }
  | { type: 'SET_DISPLAY_NAME'; value: string }
  | { type: 'SET_INSTRUCTIONS'; value: string }
  | { type: 'SET_DESCRIPTION'; value: string }
  | { type: 'SET_LANGUAGE'; value: string }
  | { type: 'SET_AI_MODEL'; value: ModelHint }
  | { type: 'SET_GENERATIVE'; value: boolean }
  | { type: 'SET_STARTERS'; value: ConversationStarter[] }
  | { type: 'ADD_TOPIC'; topic: TopicConfig }
  | { type: 'UPDATE_TOPIC'; index: number; topic: TopicConfig }
  | { type: 'REMOVE_TOPIC'; index: number }
  | { type: 'PUBLISHING' }
  | { type: 'PUBLISH_SUCCESS'; result: WizardState['publishResult'] }
  | { type: 'PUBLISH_ERROR'; error: string; inspectBeforeRetry?: WizardState['inspectBeforeRetry'] }

const initialState: WizardState = {
  step: 'environment',
  environments: [],
  envsLoading: false,
  envsError: null,
  selectedEnv: null,
  displayName: '',
  instructions: `You are a helpful and friendly assistant. You provide accurate, concise responses and ask clarifying questions when needed. If you cannot answer a question, say so clearly and offer to escalate to a human agent.`,
  description: '',
  language: 'en-US',
  aiModel: 'GPT55Chat',
  enableGenerativeAnswers: true,
  conversationStarters: [
    { title: 'Get Started', text: 'How can you help me?' },
    { title: 'FAQ', text: 'What questions can you answer?' },
  ],
  topics: [],
  publishing: false,
  publishError: null,
  inspectBeforeRetry: null,
  publishResult: null,
}

function reducer(state: WizardState, action: Action): WizardState {
  switch (action.type) {
    case 'SET_STEP': return { ...state, step: action.step }
    case 'SET_ENVS': return { ...state, environments: action.environments, envsError: null, envsLoading: false }
    case 'SET_ENVS_ERROR': return { ...state, envsError: action.error, envsLoading: false }
    case 'SET_ENVS_LOADING': return { ...state, envsLoading: action.loading }
    case 'SELECT_ENV': return { ...state, selectedEnv: action.env }
    case 'SET_DISPLAY_NAME': return { ...state, displayName: action.value }
    case 'SET_INSTRUCTIONS': return { ...state, instructions: action.value }
    case 'SET_DESCRIPTION': return { ...state, description: action.value }
    case 'SET_LANGUAGE': return { ...state, language: action.value }
    case 'SET_AI_MODEL': return { ...state, aiModel: action.value }
    case 'SET_GENERATIVE': return { ...state, enableGenerativeAnswers: action.value }
    case 'SET_STARTERS': return { ...state, conversationStarters: action.value }
    case 'ADD_TOPIC': return { ...state, topics: [...state.topics, action.topic] }
    case 'UPDATE_TOPIC': {
      const t = [...state.topics]
      t[action.index] = action.topic
      return { ...state, topics: t }
    }
    case 'REMOVE_TOPIC': return { ...state, topics: state.topics.filter((_, i) => i !== action.index) }
    case 'PUBLISHING': return { ...state, publishing: true, publishError: null }
    case 'PUBLISH_SUCCESS': return { ...state, publishing: false, publishResult: action.result }
    case 'PUBLISH_ERROR': return {
      ...state, publishing: false, publishError: action.error,
      inspectBeforeRetry: action.inspectBeforeRetry ?? null,
    }
    default: return state
  }
}

// ─── Utility ─────────────────────────────────────────────────────────────────

function copyToClipboard(text: string) {
  if (navigator.clipboard) void navigator.clipboard.writeText(text)
}

// ─── Step indicator ──────────────────────────────────────────────────────────

function StepIndicator({ current }: { current: Step }) {
  const idx = STEPS.findIndex((s) => s.id === current)
  return (
    <div className="flex items-center gap-0 mb-8">
      {STEPS.map((s, i) => (
        <div key={s.id} className="flex items-center flex-1 last:flex-none">
          <div className={`flex items-center justify-center w-8 h-8 rounded-full text-sm font-bold shrink-0 transition-colors
            ${i < idx ? 'bg-emerald-500 text-white' : i === idx ? 'bg-(--portal-standard-action) text-white' : 'bg-(--portal-standard-border)/50 text-(--portal-standard-muted)'}`}>
            {i < idx ? <CheckCircleIcon className="w-4 h-4" /> : i + 1}
          </div>
          <span className={`hidden sm:block ml-2 text-xs font-medium whitespace-nowrap
            ${i === idx ? 'text-(--portal-standard-info-text)' : 'text-(--portal-standard-muted)'}`}>
            {s.label}
          </span>
          {i < STEPS.length - 1 && (
            <div className={`flex-1 h-0.5 mx-2 transition-colors ${i < idx ? 'bg-emerald-400' : 'bg-(--portal-standard-border)/50'}`} />
          )}
        </div>
      ))}
    </div>
  )
}

// ─── YAML code block ─────────────────────────────────────────────────────────

function YamlBlock({ title, yaml }: { title: string; yaml: string }) {
  const [copied, setCopied] = useState(false)

  function handleCopy() {
    copyToClipboard(yaml)
    setCopied(true)
    setTimeout(() => setCopied(false), 2000)
  }

  return (
    <div className="border border-(--portal-standard-border) rounded-lg overflow-hidden">
      <div className="flex items-center justify-between px-3 py-2 bg-(--portal-standard-surface) border-b border-(--portal-standard-border)">
        <div className="flex items-center gap-2">
          <CodeBracketIcon className="w-4 h-4 text-(--portal-standard-muted)" />
          <span className="text-xs font-mono font-semibold text-(--portal-standard-muted)">{title}</span>
        </div>
        <button
          onClick={handleCopy}
          className="flex items-center gap-1 text-xs text-(--portal-standard-muted) hover:text-(--portal-standard-info-text) transition-colors"
        >
          <ClipboardDocumentIcon className="w-3.5 h-3.5" />
          {copied ? 'Copied!' : 'Copy'}
        </button>
      </div>
      <pre className="p-4 text-xs font-mono text-(--portal-standard-text) bg-(--portal-standard-panel) overflow-x-auto whitespace-pre max-h-64 overflow-y-auto">
        {yaml}
      </pre>
    </div>
  )
}

// ─── Topic form ───────────────────────────────────────────────────────────────

function TopicForm({
  topic,
  onChange,
  onRemove,
  index,
}: {
  topic: TopicConfig
  onChange: (t: TopicConfig) => void
  onRemove: () => void
  index: number
}) {
  const [open, setOpen] = useState(index === 0)
  const [phraseDraft, setPhraseDraft] = useState('')
  const [responseDraft, setResponseDraft] = useState('')

  function addPhrase() {
    const p = phraseDraft.trim()
    if (!p) return
    onChange({ ...topic, triggerPhrases: [...topic.triggerPhrases, p] })
    setPhraseDraft('')
  }

  function removePhrase(i: number) {
    onChange({ ...topic, triggerPhrases: topic.triggerPhrases.filter((_, idx) => idx !== i) })
  }

  function addResponse() {
    const r = responseDraft.trim()
    if (!r) return
    onChange({ ...topic, responses: [...topic.responses, r] })
    setResponseDraft('')
  }

  function removeResponse(i: number) {
    onChange({ ...topic, responses: topic.responses.filter((_, idx) => idx !== i) })
  }

  return (
    <div className="border border-(--portal-standard-border) rounded-lg overflow-hidden">
      <button
        className="w-full flex items-center justify-between px-4 py-3 bg-(--portal-standard-surface) hover:bg-(--portal-standard-border)/30 transition-colors"
        onClick={() => setOpen((o) => !o)}
        type="button"
      >
        <div className="flex items-center gap-2">
          <span className="w-5 h-5 rounded-full bg-(--portal-standard-info-bg) text-(--portal-standard-info-text) text-xs flex items-center justify-center font-bold">{index + 1}</span>
          <span className="font-medium text-sm text-(--portal-standard-text)">{topic.displayName || `Topic ${index + 1}`}</span>
        </div>
        <div className="flex items-center gap-2">
          <button
            onClick={(e) => { e.stopPropagation(); onRemove() }}
            className="p-1 rounded hover:bg-(--portal-standard-danger-bg) text-(--portal-standard-muted) hover:text-(--portal-standard-danger-text) transition-colors"
            type="button"
            aria-label="Remove topic"
          >
            <TrashIcon className="w-4 h-4" />
          </button>
          {open ? <ChevronUpIcon className="w-4 h-4 text-(--portal-standard-muted)" /> : <ChevronDownIcon className="w-4 h-4 text-(--portal-standard-muted)" />}
        </div>
      </button>

      {open && (
        <div className="p-4 space-y-4 bg-(--portal-standard-panel)">
          {/* Display name */}
          <div>
            <label className="block text-xs font-semibold text-(--portal-standard-muted) mb-1">
              Topic Name *
            </label>
            <input
              aria-label="Topic name"
              type="text"
              value={topic.displayName}
              onChange={(e) => onChange({ ...topic, displayName: e.target.value })}
              className="w-full px-3 py-2 text-sm border border-(--portal-standard-border) rounded-md bg-(--portal-standard-panel) text-(--portal-standard-text) focus:ring-2 focus:ring-(--portal-standard-focus) focus:border-transparent outline-none"
              placeholder="e.g. IT Support Request"
            />
          </div>

          {/* Trigger phrases */}
          <div>
            <label className="block text-xs font-semibold text-(--portal-standard-muted) mb-1">
              Trigger Phrases ({topic.triggerPhrases.length}) — 5–10 recommended
            </label>
            <div className="flex gap-2 mb-2">
              <input
                aria-label="Add trigger phrase"
                type="text"
                value={phraseDraft}
                onChange={(e) => setPhraseDraft(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && (e.preventDefault(), addPhrase())}
                className="flex-1 px-3 py-1.5 text-sm border border-(--portal-standard-border) rounded-md bg-(--portal-standard-panel) text-(--portal-standard-text) focus:ring-2 focus:ring-(--portal-standard-focus) focus:border-transparent outline-none"
                placeholder="Add a phrase and press Enter"
              />
              <button onClick={addPhrase} type="button" className="px-3 py-1.5 text-sm bg-(--portal-standard-action) text-white rounded-md hover:bg-(--portal-standard-action-hover) transition-colors">
                Add
              </button>
            </div>
            <div className="flex flex-wrap gap-1.5">
              {topic.triggerPhrases.map((p, i) => (
                <span key={i} className="flex items-center gap-1 px-2 py-0.5 bg-(--portal-standard-info-bg) text-(--portal-standard-info-text) text-xs rounded-full">
                  {p}
                  <button onClick={() => removePhrase(i)} type="button" className="hover:text-(--portal-standard-danger-text)"
                    aria-label={`Remove trigger phrase ${p}`}
                  >
                    <XMarkIcon className="w-3 h-3" aria-hidden="true" />
                  </button>
                </span>
              ))}
            </div>
          </div>

          {/* Responses */}
          <div>
            <label className="block text-xs font-semibold text-(--portal-standard-muted) mb-1">
              Responses ({topic.responses.length}) — agent picks one at random
            </label>
            <div className="flex gap-2 mb-2">
              <input
                aria-label="Add response"
                type="text"
                value={responseDraft}
                onChange={(e) => setResponseDraft(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && (e.preventDefault(), addResponse())}
                className="flex-1 px-3 py-1.5 text-sm border border-(--portal-standard-border) rounded-md bg-(--portal-standard-panel) text-(--portal-standard-text) focus:ring-2 focus:ring-(--portal-standard-focus) focus:border-transparent outline-none"
                placeholder="Add a response and press Enter"
              />
              <button onClick={addResponse} type="button" className="px-3 py-1.5 text-sm bg-(--portal-standard-action) text-white rounded-md hover:bg-(--portal-standard-action-hover) transition-colors">
                Add
              </button>
            </div>
            <ul className="space-y-1">
              {topic.responses.map((r, i) => (
                <li key={i} className="flex items-start gap-2 text-sm text-(--portal-standard-text)">
                  <span className="text-(--portal-standard-muted) mt-0.5">▸</span>
                  <span className="flex-1">{r}</span>
                  <button onClick={() => removeResponse(i)} type="button" className="text-(--portal-standard-muted) hover:text-(--portal-standard-danger-text) shrink-0 mt-0.5"
                    aria-label={`Remove response ${i + 1}`}
                  >
                    <XMarkIcon className="w-3.5 h-3.5" aria-hidden="true" />
                  </button>
                </li>
              ))}
            </ul>
          </div>
        </div>
      )}
    </div>
  )
}

// ─── Main Wizard ──────────────────────────────────────────────────────────────

export default function AgentBuilderWizard() {
  const [state, dispatch] = useReducer(reducer, initialState)
  const createInFlight = useRef(false)

  // ─── Load environments ──────────────────────────────────────────────────

  const loadEnvironments = useCallback(async () => {
    dispatch({ type: 'SET_ENVS_LOADING', loading: true })
    try {
      const res = await fetch('/api/power-platform/environments?summary=false')
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      const data = await res.json() as { value?: unknown[] } | unknown[]
      const items: unknown[] = Array.isArray(data) ? data : (data as { value?: unknown[] }).value ?? []
      const envs: Environment[] = items
        .filter((e): e is Record<string, unknown> => typeof e === 'object' && e !== null)
        .map((e) => {
          const props = (e.properties as Record<string, unknown>) ?? {}
          const linked = (props.linkedEnvironmentMetadata as Record<string, unknown>) ?? {}
          return {
            environmentId: String(e.name ?? ''),
            displayName: String(props.displayName ?? e.name ?? ''),
            instanceUrl: typeof linked.instanceUrl === 'string'
              ? linked.instanceUrl.replace(/\/$/, '')
              : null,
          }
        })
        .filter((e) => e.instanceUrl)
      dispatch({ type: 'SET_ENVS', environments: envs, error: null })
    } catch (e) {
      dispatch({ type: 'SET_ENVS_ERROR', error: e instanceof Error ? e.message : 'Failed to load environments' })
    }
  }, [])

  useEffect(() => { void loadEnvironments() }, [loadEnvironments])

  // ─── Derived YAML preview ───────────────────────────────────────────────

  const agentCfg: AgentConfig = {
    name: toSchemaName(state.displayName || 'my_agent'),
    displayName: state.displayName || 'My agent',
    description: state.description,
    instructions: state.instructions,
    language: state.language,
    conversationStarters: state.conversationStarters,
    aiModel: state.aiModel,
    enableGenerativeAnswers: state.enableGenerativeAnswers,
  }

  const previewYamls = {
    'agent.mcs.yml': buildAgentYaml(agentCfg),
    'greeting.topic.mcs.yml': buildGreetingTopicYaml(agentCfg.displayName),
    'fallback.topic.mcs.yml': buildFallbackTopicYaml(),
    ...Object.fromEntries(
      state.topics.map((t) => [`${toSchemaName(t.displayName)}.topic.mcs.yml`, buildQuestionTopicYaml(t)])
    ),
  }

  // ─── Navigation ─────────────────────────────────────────────────────────

  const stepIdx = STEPS.findIndex((s) => s.id === state.step)
  const canGoBack = stepIdx > 0 && state.step !== 'publish'
  const canGoNext =
    (state.step === 'environment' && !!state.selectedEnv) ||
    (state.step === 'agent' && !!state.displayName.trim() && !!state.instructions.trim()) ||
    state.step === 'topics' ||
    state.step === 'preview'

  function goNext() {
    const next = STEPS[stepIdx + 1]
    if (next) dispatch({ type: 'SET_STEP', step: next.id })
  }

  function goBack() {
    const prev = STEPS[stepIdx - 1]
    if (prev) dispatch({ type: 'SET_STEP', step: prev.id })
  }

  // ─── Publish ────────────────────────────────────────────────────────────

  async function publish() {
    if (createInFlight.current || state.inspectBeforeRetry || state.publishResult) return
    if (!state.selectedEnv?.instanceUrl) {
      dispatch({ type: 'PUBLISH_ERROR', error: 'Select an environment before creating an agent.' })
      return
    }
    createInFlight.current = true
    dispatch({ type: 'PUBLISHING' })
    let creationDispatched = false
    try {
      const csrfToken = await getClientCsrfToken()
      if (!csrfToken) {
        dispatch({ type: 'PUBLISH_ERROR', error: 'The security token is unavailable. Reload the page and try again. No agent creation was sent.' })
        return
      }
      creationDispatched = true
      const res = await fetch('/api/power-platform/copilot-studio/create-agent', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-csrf-token': csrfToken },
        body: JSON.stringify({
          instanceUrl: state.selectedEnv.instanceUrl,
          environmentId: state.selectedEnv.environmentId,
          displayName: state.displayName,
          description: state.description,
          instructions: state.instructions,
          language: state.language,
          conversationStarters: state.conversationStarters,
          aiModel: state.aiModel,
          enableGenerativeAnswers: state.enableGenerativeAnswers,
          topics: state.topics,
        }),
      })
      const data = await res.json() as {
        success?: boolean
        botId?: string
        copilotStudioUrl?: string
        topicsCreated?: number
        error?: string
        agentCreated?: boolean
        creationUncertain?: boolean
        auditRecorded?: boolean
        setupComplete?: boolean
        setupStage?: string
      }
      if (!res.ok || !data.success) {
        dispatch({
          type: 'PUBLISH_ERROR',
          error: (typeof data.error === 'string' ? data.error : `Agent creation failed (HTTP ${res.status}).`) +
            (data.auditRecorded === false ? ' The failure audit could not be recorded.' : ''),
          inspectBeforeRetry: data.agentCreated || data.creationUncertain ? {
            botId: data.botId,
            copilotStudioUrl: data.botId
              ? buildNativePortalLink('copilotStudio.agent', {
                environmentId: state.selectedEnv.environmentId, botId: data.botId,
              }).href
              : buildNativePortalLink('copilotStudio.home').href,
          } : null,
        })
        return
      }
      if (!data.botId || typeof data.topicsCreated !== 'number') {
        throw new Error('Incomplete creation response')
      }
      dispatch({
        type: 'PUBLISH_SUCCESS',
        result: {
          botId: data.botId,
          copilotStudioUrl: buildNativePortalLink('copilotStudio.agent', {
            environmentId: state.selectedEnv.environmentId, botId: data.botId,
          }).href,
          topicsCreated: data.topicsCreated,
        },
      })
    } catch {
      dispatch({
        type: 'PUBLISH_ERROR',
        error: creationDispatched
          ? 'The creation result could not be confirmed. Inspect the selected environment in Copilot Studio before trying again.'
          : 'The secure request could not be prepared. Reload the page and try again. No agent creation was sent.',
        inspectBeforeRetry: creationDispatched
          ? { copilotStudioUrl: buildNativePortalLink('copilotStudio.home').href }
          : null,
      })
    } finally {
      createInFlight.current = false
    }
  }

  // ─── Render ──────────────────────────────────────────────────────────────

  return (
    <div>
      <PageHeader
        eyebrow="Copilot Studio"
        title="Agent Builder"
        icon={SparklesIcon}
        accent="teal"
        description={
          <>
            Build a Copilot Studio agent with a guided wizard — generates YAML using the{' '}
            <a
              href="https://github.com/microsoft/skills-for-copilot-studio"
              target="_blank"
              rel="noopener noreferrer"
              className="text-(--portal-standard-info-text) hover:underline"
            >
              skills-for-copilot-studio
              <span className="sr-only"> (opens in a new tab)</span>
            </a>{' '}
            schema and creates a draft in your Power Platform environment. Review and publish it in Copilot Studio.
          </>
        }
        className="mb-6"
      />

      <div className="portal-card p-6">
        <StepIndicator current={state.step} />

        {/* ── Step 1: Environment ─────────────────────────────────────────── */}
        {state.step === 'environment' && (
          <div className="space-y-4">
            <h2 className="text-lg font-semibold text-(--portal-standard-text) dark:text-white">Select an environment</h2>
            <p className="text-sm text-(--portal-standard-muted)">
              Choose the Power Platform environment where the agent will be created.
            </p>

            {state.envsLoading && (
              <div role="status" className="flex items-center gap-2 text-sm text-(--portal-standard-muted)">
                <ArrowPathIcon aria-hidden="true" className="w-4 h-4 animate-spin motion-reduce:animate-none" />
                Loading environments…
              </div>
            )}

            {state.envsError && (
              <div role="alert" className="flex items-center gap-2 text-sm text-(--portal-standard-danger-text)">
                <ExclamationTriangleIcon aria-hidden="true" className="w-4 h-4" />
                {state.envsError}
                <button type="button" onClick={() => void loadEnvironments()} className="underline hover:no-underline">Retry</button>
              </div>
            )}

            {!state.envsLoading && !state.envsError && state.environments.length === 0 && (
              <p className="text-sm text-(--portal-standard-muted)">No environments with Dataverse found. Ensure the service principal has environment access.</p>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 max-h-96 overflow-y-auto pr-1">
              {state.environments.map((env) => (
                <button
                  key={env.environmentId}
                  type="button"
                  aria-pressed={state.selectedEnv?.environmentId === env.environmentId}
                  onClick={() => dispatch({ type: 'SELECT_ENV', env })}
                  className={`text-left p-4 rounded-lg border-2 transition-all ${
                    state.selectedEnv?.environmentId === env.environmentId
                      ? 'border-(--portal-standard-info-text) bg-(--portal-standard-info-bg)'
                      : 'border-(--portal-standard-border) hover:border-(--portal-standard-info-text)/30'
                  }`}
                >
                  <div className="font-medium text-sm text-(--portal-standard-text)">{env.displayName}</div>
                  <div className="text-xs text-(--portal-standard-muted) mt-1 truncate">{env.instanceUrl}</div>
                </button>
              ))}
            </div>
          </div>
        )}

        {/* ── Step 2: Agent Config ────────────────────────────────────────── */}
        {state.step === 'agent' && (
          <div className="space-y-5">
            <h2 className="text-lg font-semibold text-(--portal-standard-text) dark:text-white">Configure your agent</h2>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label htmlFor="agent-display-name" className="block text-xs font-semibold text-(--portal-standard-muted) mb-1">
                  Display Name *
                </label>
                <input
                  id="agent-display-name"
                  type="text"
                  value={state.displayName}
                  onChange={(e) => dispatch({ type: 'SET_DISPLAY_NAME', value: e.target.value })}
                  className="w-full px-3 py-2 text-sm border border-(--portal-standard-border) rounded-md bg-(--portal-standard-panel) text-(--portal-standard-text) focus:ring-2 focus:ring-(--portal-standard-focus) focus:border-transparent outline-none"
                  placeholder="e.g. IT Help Desk"
                  maxLength={100}
                />
                {state.displayName && (
                  <div className="text-xs text-(--portal-standard-muted) mt-1">Schema name: <code className="font-mono">{toSchemaName(state.displayName)}</code></div>
                )}
              </div>

              <div>
                <label className="block text-xs font-semibold text-(--portal-standard-muted) mb-1">
                  Language
                </label>
                <select
                  aria-label="Language"
                  value={state.language}
                  onChange={(e) => dispatch({ type: 'SET_LANGUAGE', value: e.target.value })}
                  className="w-full px-3 py-2 text-sm border border-(--portal-standard-border) rounded-md bg-(--portal-standard-panel) text-(--portal-standard-text) focus:ring-2 focus:ring-(--portal-standard-focus) focus:border-transparent outline-none"
                >
                  {LANGUAGE_OPTIONS.map((l) => (
                    <option key={l.value} value={l.value}>{l.label}</option>
                  ))}
                </select>
              </div>
            </div>

            <div>
              <label htmlFor="agent-description" className="block text-xs font-semibold text-(--portal-standard-muted) mb-1">
                Description (optional)
              </label>
              <input
                id="agent-description"
                type="text"
                value={state.description}
                onChange={(e) => dispatch({ type: 'SET_DESCRIPTION', value: e.target.value })}
                className="w-full px-3 py-2 text-sm border border-(--portal-standard-border) rounded-md bg-(--portal-standard-panel) text-(--portal-standard-text) focus:ring-2 focus:ring-(--portal-standard-focus) focus:border-transparent outline-none"
                placeholder="Brief description of what this agent does"
                maxLength={500}
              />
            </div>

            <div>
              <label htmlFor="agent-instructions" className="block text-xs font-semibold text-(--portal-standard-muted) mb-1">
                System Instructions (GPT Prompt) *
              </label>
              <textarea
                id="agent-instructions"
                value={state.instructions}
                onChange={(e) => dispatch({ type: 'SET_INSTRUCTIONS', value: e.target.value })}
                rows={8}
                className="w-full px-3 py-2 text-sm border border-(--portal-standard-border) rounded-md bg-(--portal-standard-panel) text-(--portal-standard-text) focus:ring-2 focus:ring-(--portal-standard-focus) focus:border-transparent outline-none font-mono resize-y"
                placeholder="You are a helpful assistant..."
                maxLength={8000}
              />
              <div className="text-xs text-(--portal-standard-muted) mt-1 text-right">{state.instructions.length}/8000</div>
            </div>

            <p className="portal-strip rounded-lg p-3 text-sm">
              Authentication: <strong>Authenticate with Microsoft</strong>, with sign-in always required. Environment data policies still apply.
              Model availability and any additional authentication requirements must be reviewed in Copilot Studio.
            </p>

            {/* AI Model */}
            <div>
              <label className="block text-xs font-semibold text-(--portal-standard-muted) mb-2">
                AI model
              </label>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                {MODEL_OPTIONS.map((m) => (
                  <label key={m.value} className={`flex items-start gap-3 p-3 rounded-lg border-2 cursor-pointer transition-all ${
                    state.aiModel === m.value
                      ? 'border-(--portal-standard-info-text) bg-(--portal-standard-info-bg)'
                      : 'border-(--portal-standard-border) hover:border-(--portal-standard-info-text)/30'
                  }`}>
                    <input
                      type="radio"
                      name="aiModel"
                      value={m.value}
                      checked={state.aiModel === m.value}
                      onChange={() => dispatch({ type: 'SET_AI_MODEL', value: m.value })}
                      className="mt-0.5"
                    />
                    <div>
                      <div className="text-sm font-medium text-(--portal-standard-text)">{m.label}</div>
                      <div className="text-xs text-(--portal-standard-muted)">{m.description}</div>
                    </div>
                  </label>
                ))}
              </div>
            </div>

            {/* Options */}
            <div className="flex items-center gap-3 p-3 rounded-lg bg-(--portal-standard-surface)">
              <input
                type="checkbox"
                id="generative"
                checked={state.enableGenerativeAnswers}
                onChange={(e) => dispatch({ type: 'SET_GENERATIVE', value: e.target.checked })}
                className="rounded"
              />
              <label htmlFor="generative" className="text-sm text-(--portal-standard-text) cursor-pointer">
                Enable generative AI answers (recommended — lets the agent answer from knowledge sources)
              </label>
            </div>

            {/* Conversation starters */}
            <div>
              <label className="block text-xs font-semibold text-(--portal-standard-muted) mb-2">
                Conversation starters
              </label>
              <div className="space-y-2">
                {state.conversationStarters.map((s, i) => (
                  <div key={i} className="flex gap-2 items-center">
                    <input
                      aria-label={`Title for conversation starter ${i + 1}`}
                      type="text"
                      value={s.title}
                      onChange={(e) => {
                        const updated = [...state.conversationStarters]
                        updated[i] = { ...s, title: e.target.value }
                        dispatch({ type: 'SET_STARTERS', value: updated })
                      }}
                      className="w-32 shrink-0 px-2 py-1.5 text-sm border border-(--portal-standard-border) rounded-md bg-(--portal-standard-panel) text-(--portal-standard-text) focus:ring-2 focus:ring-(--portal-standard-focus) focus:border-transparent outline-none"
                      placeholder="Title"
                    />
                    <input
                      aria-label={`Text for conversation starter ${i + 1}`}
                      type="text"
                      value={s.text}
                      onChange={(e) => {
                        const updated = [...state.conversationStarters]
                        updated[i] = { ...s, text: e.target.value }
                        dispatch({ type: 'SET_STARTERS', value: updated })
                      }}
                      className="flex-1 px-2 py-1.5 text-sm border border-(--portal-standard-border) rounded-md bg-(--portal-standard-panel) text-(--portal-standard-text) focus:ring-2 focus:ring-(--portal-standard-focus) focus:border-transparent outline-none"
                      placeholder="Starter text"
                    />
                    <button
                      aria-label={`Remove conversation starter ${i + 1}`}
                      type="button"
                      onClick={() => dispatch({ type: 'SET_STARTERS', value: state.conversationStarters.filter((_, idx) => idx !== i) })}
                      className="p-1.5 text-(--portal-standard-muted) hover:text-(--portal-standard-danger-text) transition-colors"
                    >
                      <XMarkIcon className="w-4 h-4" aria-hidden="true" />
                    </button>
                  </div>
                ))}
                {state.conversationStarters.length < 6 && (
                  <button
                    type="button"
                    onClick={() => dispatch({ type: 'SET_STARTERS', value: [...state.conversationStarters, { title: '', text: '' }] })}
                    className="flex items-center gap-1.5 text-sm text-(--portal-standard-info-text) hover:underline"
                  >
                    <PlusIcon className="w-4 h-4" />
                    Add starter
                  </button>
                )}
              </div>
            </div>
          </div>
        )}

        {/* ── Step 3: Topics ──────────────────────────────────────────────── */}
        {state.step === 'topics' && (
          <div className="space-y-4">
            <div className="flex items-center justify-between">
              <div>
                <h2 className="text-lg font-semibold text-(--portal-standard-text) dark:text-white">Custom topics</h2>
                <p className="text-sm text-(--portal-standard-muted) mt-0.5">
                  Topics are conversation paths triggered by user phrases. Greeting and fallback topics are added automatically.
                </p>
              </div>
              <button
                type="button"
                onClick={() =>
                  dispatch({
                    type: 'ADD_TOPIC',
                    topic: { displayName: '', triggerPhrases: [], responses: [] },
                  })
                }
                className="flex items-center gap-1.5 px-3 py-2 bg-(--portal-standard-action) text-white text-sm rounded-lg hover:bg-(--portal-standard-action-hover) transition-colors shrink-0"
              >
                <PlusIcon className="w-4 h-4" />
                Add topic
              </button>
            </div>

            {/* Auto-included topics callout */}
            <div className="p-3 rounded-lg bg-(--portal-standard-success-bg) border border-(--portal-standard-success-text)/30 text-sm text-(--portal-standard-success-text)">
              <div className="font-semibold mb-1">Automatically included</div>
              <ul className="space-y-0.5 text-xs">
                <li>✦ <strong>Greeting</strong> — fires when the conversation starts</li>
                <li>✦ <strong>Fallback</strong> — handles unrecognized input with support guidance</li>
              </ul>
            </div>

            {state.topics.length === 0 && (
              <div className="text-center py-8 text-(--portal-standard-muted) text-sm border-2 border-dashed border-(--portal-standard-border) rounded-lg">
                No custom topics yet — select &quot;Add topic&quot; to create one, or continue without adding any.
              </div>
            )}

            <div className="space-y-3">
              {state.topics.map((t, i) => (
                <TopicForm
                  key={i}
                  topic={t}
                  index={i}
                  onChange={(updated) => dispatch({ type: 'UPDATE_TOPIC', index: i, topic: updated })}
                  onRemove={() => dispatch({ type: 'REMOVE_TOPIC', index: i })}
                />
              ))}
            </div>
          </div>
        )}

        {/* ── Step 4: Preview ─────────────────────────────────────────────── */}
        {state.step === 'preview' && (
          <div className="space-y-4">
            <div>
              <h2 className="text-lg font-semibold text-(--portal-standard-text) dark:text-white">YAML preview</h2>
              <p className="text-sm text-(--portal-standard-muted) mt-0.5">
                These files follow the{' '}
                <a href="https://github.com/microsoft/skills-for-copilot-studio" target="_blank" rel="noopener noreferrer" className="text-(--portal-standard-info-text) hover:underline">
                  skills-for-copilot-studio
                </a>{' '}
                schema. Compatible with the Copilot Studio VS Code extension and Power Platform CLI.
              </p>
            </div>

            <div className="p-3 rounded-lg bg-(--portal-standard-info-bg) border border-(--portal-standard-info-text)/30 text-sm">
              <div className="font-semibold text-(--portal-standard-info-text) mb-1">Agent summary</div>
              <div className="grid grid-cols-2 gap-1 text-xs text-(--portal-standard-info-text)">
                <span>Name:</span><span className="font-mono">{toSchemaName(state.displayName)}</span>
                <span>Display:</span><span>{state.displayName}</span>
                <span>Language:</span><span>{state.language}</span>
                <span>Model:</span><span>{state.aiModel}</span>
                <span>Authentication:</span><span>Authenticate with Microsoft</span>
                <span>Topics:</span><span>{state.topics.length + 2} (incl. greeting + fallback)</span>
                <span>Environment:</span><span className="truncate">{state.selectedEnv?.displayName}</span>
              </div>
            </div>

            <div className="space-y-3">
              {Object.entries(previewYamls).map(([filename, yaml]) => (
                <YamlBlock key={filename} title={filename} yaml={yaml} />
              ))}
            </div>
          </div>
        )}

        {/* ── Step 5: Publish ─────────────────────────────────────────────── */}
        {state.step === 'publish' && (
          <div className="space-y-6">
            <h2 className="text-lg font-semibold text-(--portal-standard-text) dark:text-white">Create a draft in Copilot Studio</h2>

            {!state.publishResult && !state.publishing && (
              <>
                <div className="p-4 rounded-lg border border-(--portal-standard-border) bg-(--portal-standard-surface) space-y-2 text-sm">
                  <div className="font-semibold text-(--portal-standard-text)">Draft settings</div>
                  <div className="text-(--portal-standard-muted) space-y-1">
                    <div>✦ Agent: <strong>{state.displayName}</strong></div>
                    <div>✦ Environment: <strong>{state.selectedEnv?.displayName}</strong></div>
                    <div>✦ Topics: <strong>{state.topics.length + 2}</strong> (greeting + fallback + {state.topics.length} custom)</div>
                    <div>✦ Model: <strong>{state.aiModel}</strong></div>
                    <div>Authentication: <strong>Authenticate with Microsoft</strong></div>
                    <div>Sign-in: <strong>Always required</strong></div>
                    <div>This creates an unpublished draft, not a live agent.</div>
                  </div>
                </div>

                {state.publishError && (
                  <div role="alert" className="flex items-start gap-2 p-3 rounded-lg border text-sm bg-[var(--portal-standard-danger-bg)] text-[var(--portal-standard-danger-text)]">
                    <ExclamationTriangleIcon className="w-4 h-4 mt-0.5 shrink-0" />
                    <div>
                      <div className="font-semibold">Agent creation needs attention</div>
                      <div>{state.publishError}</div>
                      {state.inspectBeforeRetry && (
                        <a
                          href={state.inspectBeforeRetry.copilotStudioUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="mt-2 inline-block underline"
                        >
                          Inspect in Copilot Studio (new tab)
                        </a>
                      )}
                    </div>
                  </div>
                )}

                <button
                  type="button"
                  onClick={() => void publish()}
                  disabled={Boolean(state.inspectBeforeRetry)}
                  className="portal-btn portal-btn-primary flex items-center gap-2 px-6 py-3 rounded-lg font-medium disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  <CloudArrowUpIcon className="w-5 h-5" />
                  <span className="whitespace-normal">Create draft in Copilot Studio</span>
                </button>
              </>
            )}

            {state.publishing && (
              <div role="status" className="flex items-center gap-3 py-8 justify-center text-(--portal-standard-info-text)">
                <ArrowPathIcon className="w-6 h-6 animate-spin" />
                <span className="text-base font-medium">Creating agent in Copilot Studio…</span>
              </div>
            )}

            {state.publishResult && (
              <div className="space-y-4">
                <div role="status" className="flex items-start gap-3 p-4 rounded-xl bg-(--portal-standard-success-bg) border border-(--portal-standard-success-text)/30">
                  <CheckCircleIcon className="w-6 h-6 text-(--portal-standard-success-text) shrink-0 mt-0.5" />
                  <div>
                    <div className="font-semibold text-(--portal-standard-success-text) text-base">Agent draft created</div>
                    <div className="text-sm text-(--portal-standard-success-text) mt-1">
                      <strong>{state.publishResult.topicsCreated}</strong> topics created including greeting and fallback. The agent is not published.
                    </div>
                    <div className="text-xs text-(--portal-standard-success-text) mt-1 font-mono">
                      Bot ID: {state.publishResult.botId}
                    </div>
                  </div>
                </div>

                <a
                  href={state.publishResult.copilotStudioUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="flex items-center gap-2 px-6 py-3 bg-(--portal-standard-action) text-white rounded-lg hover:bg-(--portal-standard-action-hover) transition-colors font-medium w-fit"
                >
                  <ArrowTopRightOnSquareIcon className="w-5 h-5" />
                  Open in Copilot Studio
                </a>

                <div className="text-sm text-(--portal-standard-muted) p-3 rounded-lg bg-(--portal-standard-surface) border border-(--portal-standard-border)">
                  <div className="font-semibold mb-1">Next steps</div>
                  <ul className="space-y-1 text-xs">
                    <li>1. Open the agent in Copilot Studio to review and test it</li>
                    <li>2. Add knowledge sources (SharePoint, websites, documents)</li>
                    <li>3. Review authentication, data-policy requirements, and channel settings</li>
                    <li>4. Publish the agent to make it live</li>
                    <li>5. Use the <code className="font-mono bg-(--portal-standard-border)/50 px-1 rounded">skills-for-copilot-studio</code> CLI for ongoing edits via YAML</li>
                  </ul>
                </div>
              </div>
            )}
          </div>
        )}

        {/* ── Navigation buttons ──────────────────────────────────────────── */}
        {!state.publishResult && (
          <div className="flex items-center justify-between mt-8 pt-6 border-t border-(--portal-standard-border)">
            <button
              type="button"
              onClick={goBack}
              disabled={!canGoBack}
              className="flex items-center gap-2 px-4 py-2 text-sm font-medium text-(--portal-standard-muted) hover:text-(--portal-standard-text) disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
            >
              <ArrowLeftIcon className="w-4 h-4" />
              Back
            </button>

            {state.step !== 'publish' && (
              <button
                type="button"
                onClick={goNext}
                disabled={!canGoNext}
                className="flex items-center gap-2 px-5 py-2 bg-(--portal-standard-action) text-white text-sm font-medium rounded-lg hover:bg-(--portal-standard-action-hover) disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
              >
                Next
                <ArrowRightIcon className="w-4 h-4" />
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  )
}
