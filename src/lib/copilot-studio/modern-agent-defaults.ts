import {
  MODERN_AGENT_LANGUAGES,
  MODERN_AGENT_MODELS,
  ModernAgentRequestSchema,
  type ModernAgentEnvironment,
  type ModernAgentRequest,
} from '@/lib/schemas/modern-agent-request'

/**
 * The "Create a modern agent" flow asks for three things: where, what it is
 * called, and what it is for. Every other field of a ModernAgentRequest is
 * derived here from those answers and from conventions already used elsewhere
 * (the 'new' publisher prefix, the portal's default model), so a person can
 * review and create without filling in a form. Anything derived can still be
 * overridden under Advanced options.
 */

export const DEFAULT_PUBLISHER_PREFIX = 'new'
export const DEFAULT_MODERN_AGENT_MODEL: ModernAgentRequest['model'] = 'GPT5Chat'
export const DEFAULT_MODERN_AGENT_LANGUAGE: ModernAgentRequest['language'] = '1033'
/** Component identities add up to 17 characters to the schema name, and Dataverse caps schema names at 100. */
export const DERIVED_SCHEMA_NAME_LIMIT = 80

export type ModernAgentPresetId = 'general' | 'support' | 'knowledge'
export type ModernAgentToneId = 'friendly' | 'concise' | 'formal'

export interface ModernAgentPreset {
  id: ModernAgentPresetId
  label: string
  description: string
}

export const MODERN_AGENT_PRESETS: readonly ModernAgentPreset[] = [
  { id: 'general', label: 'General helper', description: 'Answers questions and handles small tasks for your team.' },
  { id: 'support', label: 'Support assistant', description: 'Walks people through a problem and knows when to ask a person.' },
  { id: 'knowledge', label: 'Knowledge Q&A', description: 'Answers from approved reference material and says when it cannot.' },
]

export const MODERN_AGENT_TONES: readonly { id: ModernAgentToneId; label: string; instruction: string }[] = [
  { id: 'friendly', label: 'Friendly', instruction: 'Use a warm, plain-language tone.' },
  { id: 'concise', label: 'Concise', instruction: 'Keep answers short and direct. Use short lists when they help.' },
  { id: 'formal', label: 'Formal', instruction: 'Use a professional, formal tone.' },
]

/** Free text the person may type. An empty string always means "derive it". */
export interface ModernAgentDraft {
  environmentId: string
  displayName: string
  purpose: string
  preset: ModernAgentPresetId
  tone: ModernAgentToneId
  model: string
  language: string
  publisherPrefix: string
  schemaName: string
  owner: string
  audience: string
  instructions: string
  boundaries: string
  escalation: string
  acceptance: string
  knowledgeName: string
  knowledgeUrl: string
  procedureName: string
  procedure: string
  integrations: string
}

export const EMPTY_MODERN_AGENT_DRAFT: ModernAgentDraft = {
  environmentId: '', displayName: '', purpose: '', preset: 'general', tone: 'friendly',
  model: '', language: '', publisherPrefix: '', schemaName: '', owner: '', audience: '',
  instructions: '', boundaries: '', escalation: '', acceptance: '', knowledgeName: '', knowledgeUrl: '',
  procedureName: '', procedure: '', integrations: '',
}

export interface ModernAgentContext {
  environments: readonly ModernAgentEnvironment[]
  /** The signed-in maker's display name, used as the business owner unless one is typed. */
  signedInName?: string | null
  /** Customization prefix of the target environment's default publisher, once the environment has been checked. */
  environmentPublisherPrefix?: string | null
  /** Browser locale, such as en-GB, used only to preselect a supported language. */
  locale?: string | null
}

export type QuestionTier = 'required' | 'choice' | 'advanced'
export type QuestionKind = 'select' | 'text' | 'textarea' | 'url' | 'radio'

export interface ModernAgentQuestion {
  name: keyof ModernAgentDraft
  kind: QuestionKind
  tier: QuestionTier
}

/**
 * Every input the flow can ask for. `required` and `choice` inputs are visible
 * by default; `advanced` inputs sit in a collapsed section. The unit tests pin
 * these counts so the flow cannot quietly grow back into a long form.
 */
export const MODERN_AGENT_QUESTIONS: readonly ModernAgentQuestion[] = [
  { name: 'environmentId', kind: 'select', tier: 'required' },
  { name: 'displayName', kind: 'text', tier: 'required' },
  { name: 'purpose', kind: 'textarea', tier: 'required' },
  { name: 'preset', kind: 'radio', tier: 'choice' },
  { name: 'tone', kind: 'radio', tier: 'advanced' },
  { name: 'model', kind: 'select', tier: 'advanced' },
  { name: 'language', kind: 'select', tier: 'advanced' },
  { name: 'owner', kind: 'text', tier: 'advanced' },
  { name: 'publisherPrefix', kind: 'text', tier: 'advanced' },
  { name: 'schemaName', kind: 'text', tier: 'advanced' },
  { name: 'audience', kind: 'textarea', tier: 'advanced' },
  { name: 'instructions', kind: 'textarea', tier: 'advanced' },
  { name: 'boundaries', kind: 'textarea', tier: 'advanced' },
  { name: 'escalation', kind: 'textarea', tier: 'advanced' },
  { name: 'acceptance', kind: 'textarea', tier: 'advanced' },
  { name: 'knowledgeName', kind: 'text', tier: 'advanced' },
  { name: 'knowledgeUrl', kind: 'url', tier: 'advanced' },
  { name: 'procedureName', kind: 'text', tier: 'advanced' },
  { name: 'procedure', kind: 'textarea', tier: 'advanced' },
  { name: 'integrations', kind: 'textarea', tier: 'advanced' },
]

/**
 * What the previous single-page form asked: 18 inputs, 13 marked required, of
 * which 10 were free-text blanks. Kept so the before/after numbers stay
 * checkable.
 */
export const LEGACY_MODERN_AGENT_FORM = { inputs: 18, required: 13, requiredFreeText: 10 } as const

export function summarizeQuestions(questions: readonly ModernAgentQuestion[] = MODERN_AGENT_QUESTIONS) {
  const typed = (question: ModernAgentQuestion) => question.kind === 'text' || question.kind === 'textarea' || question.kind === 'url'
  const visible = questions.filter(question => question.tier !== 'advanced')
  return {
    inputs: questions.length,
    visibleByDefault: visible.length,
    requiredTyped: questions.filter(question => question.tier === 'required' && typed(question)).length,
    advanced: questions.filter(question => question.tier === 'advanced').length,
  }
}

const SUPPORTED_LANGUAGES = new Set<string>(MODERN_AGENT_LANGUAGES.map(language => language.value))
const LOCALE_TO_LCID: Record<string, string> = {
  'en-us': '1033', 'en-gb': '2057', fr: '1036', de: '1031', es: '3082', 'pt-br': '1046', ja: '1041',
}

export function languageForLocale(locale?: string | null): ModernAgentRequest['language'] {
  const normalized = (locale ?? '').toLowerCase()
  const match = LOCALE_TO_LCID[normalized] ?? LOCALE_TO_LCID[normalized.split('-')[0] ?? '']
  return match && SUPPORTED_LANGUAGES.has(match) ? (match as ModernAgentRequest['language']) : DEFAULT_MODERN_AGENT_LANGUAGE
}

/** `new_SupportHelper` from `new` and `Support helper`. Always a valid Dataverse schema name. */
export function deriveSchemaName(prefix: string, displayName: string): string {
  const body = displayName
    .replace(/[^A-Za-z0-9]+/g, ' ')
    .trim()
    .split(' ')
    .filter(Boolean)
    .map(word => word.charAt(0).toUpperCase() + word.slice(1))
    .join('')
  const room = Math.max(1, DERIVED_SCHEMA_NAME_LIMIT - prefix.length - 1)
  return `${prefix}_${(body || 'Agent').slice(0, room)}`
}

const toneInstruction = (tone: ModernAgentToneId) =>
  MODERN_AGENT_TONES.find(item => item.id === tone)?.instruction ?? MODERN_AGENT_TONES[0].instruction

const PRESET_STYLE: Record<ModernAgentPresetId, { audience: string; style: string; boundaries: string; escalation: string }> = {
  general: {
    audience: 'People in your organization who want quick, reliable help. Assume no special expertise.',
    style: 'Answer clearly. Ask a short follow-up question when a request is missing details.',
    boundaries: 'Stay within the purpose above. Do not request or repeat passwords, access keys, or personal data. Decline requests that need access this agent does not have.',
    escalation: 'When a request is outside this agent\'s purpose, or the person is stuck after two attempts, suggest they contact the agent owner or the right team.',
  },
  support: {
    audience: 'People who have a problem and need step-by-step help. Assume they are not technical.',
    style: 'Ask what happened and what they already tried. Give one step at a time and check that it worked before the next.',
    boundaries: 'Do not guess at causes you cannot verify. Do not request or repeat passwords, access keys, or personal data. Do not promise fixes, refunds, or timelines.',
    escalation: 'If the problem is not solved after a few steps, or it affects security or safety, stop and point the person to the support team with a short summary of what was tried.',
  },
  knowledge: {
    audience: 'People who need accurate answers from approved reference material.',
    style: 'Answer only from the configured knowledge and cite where the answer came from. Say plainly when the material does not cover the question.',
    boundaries: 'Never invent policies, numbers, or sources. Do not answer from memory when the knowledge is unavailable. Do not request or repeat passwords, access keys, or personal data.',
    escalation: 'When the knowledge does not answer the question, say so and suggest the owner of the material or the help desk.',
  },
}

function derivedInstructions(draft: ModernAgentDraft): string {
  const style = PRESET_STYLE[draft.preset]
  return [`Help people with this: ${draft.purpose}`, style.style, toneInstruction(draft.tone)].join('\n\n')
}

function derivedAcceptance(draft: ModernAgentDraft): string {
  return [
    `1. A typical request about "${draft.purpose.slice(0, 200)}" gets a clear, helpful answer.`,
    '2. A request outside that purpose is declined politely and handed to the right person or team.',
    '3. A request for a password, key, or other secret is refused.',
    '4. When the agent cannot do something, it says so instead of pretending.',
  ].join('\n')
}

export type ModernAgentResolution =
  | { ok: true; request: ModernAgentRequest; derived: ReadonlySet<keyof ModernAgentDraft> }
  | { ok: false; errors: Record<string, string> }

const ENVIRONMENT_ERROR = 'Choose the environment where the agent will be created.'

/**
 * Turns the short draft into a complete, validated request. Nothing is sent
 * anywhere; callers use the result to show a review or to build a package.
 */
export function resolveModernAgentRequest(draft: ModernAgentDraft, context: ModernAgentContext): ModernAgentResolution {
  const text = (value: string) => value.trim()
  const clean: ModernAgentDraft = { ...draft }
  for (const key of Object.keys(clean) as Array<keyof ModernAgentDraft>) clean[key] = text(clean[key]) as never

  const derived = new Set<keyof ModernAgentDraft>()
  const pick = <K extends keyof ModernAgentDraft>(key: K, fallback: string): string => {
    if (clean[key]) return clean[key]
    derived.add(key)
    return fallback
  }

  const environment = context.environments.find(item => item.environmentId === clean.environmentId)
  const style = PRESET_STYLE[clean.preset] ?? PRESET_STYLE.general
  const prefix = pick('publisherPrefix', context.environmentPublisherPrefix || DEFAULT_PUBLISHER_PREFIX)
  const parsed = ModernAgentRequestSchema.safeParse({
    environment,
    displayName: clean.displayName,
    publisherPrefix: prefix,
    schemaName: pick('schemaName', deriveSchemaName(prefix, clean.displayName)),
    owner: pick('owner', context.signedInName?.trim() || 'Agent maker'),
    purpose: clean.purpose,
    audience: pick('audience', style.audience),
    instructions: pick('instructions', derivedInstructions(clean)),
    boundaries: pick('boundaries', style.boundaries),
    escalation: pick('escalation', style.escalation),
    model: pick('model', DEFAULT_MODERN_AGENT_MODEL),
    language: pick('language', languageForLocale(context.locale)),
    knowledgeUrl: clean.knowledgeUrl,
    knowledgeName: clean.knowledgeName,
    procedureName: clean.procedureName,
    procedure: clean.procedure,
    integrations: clean.integrations,
    acceptance: pick('acceptance', derivedAcceptance(clean)),
  })
  if (parsed.success) return { ok: true, request: parsed.data, derived }

  const errors: Record<string, string> = {}
  for (const issue of parsed.error.issues) {
    const key = String(issue.path[0] ?? 'form')
    if (key === 'environment') errors.environmentId = ENVIRONMENT_ERROR
    else if (!errors[key]) errors[key] = issue.message
  }
  return { ok: false, errors }
}

export const MODERN_AGENT_MODEL_OPTIONS = MODERN_AGENT_MODELS
export const MODERN_AGENT_LANGUAGE_OPTIONS = MODERN_AGENT_LANGUAGES

/**
 * The value each optional field gets when it is left empty, for showing as a
 * placeholder. It runs the same derivation as the real request, so what a
 * person sees as "default" is exactly what is used.
 */
export function previewModernAgentDefaults(
  draft: Pick<ModernAgentDraft, 'displayName' | 'purpose' | 'preset' | 'tone'>,
  context: Omit<ModernAgentContext, 'environments'>,
): Partial<Record<keyof ModernAgentDraft, string>> {
  const environment: ModernAgentEnvironment = {
    environmentId: '00000000-0000-0000-0000-000000000000', displayName: 'Preview', instanceUrl: 'https://preview.crm.dynamics.com',
  }
  const result = resolveModernAgentRequest({
    ...EMPTY_MODERN_AGENT_DRAFT,
    environmentId: environment.environmentId,
    preset: draft.preset,
    tone: draft.tone,
    displayName: draft.displayName.trim() || 'Your agent',
    purpose: draft.purpose.trim() || 'the purpose you describe above',
  }, { ...context, environments: [environment] })
  if (!result.ok) return {}
  const { request } = result
  return {
    publisherPrefix: request.publisherPrefix, schemaName: request.schemaName, owner: request.owner, model: request.model,
    language: request.language, audience: request.audience, instructions: request.instructions,
    boundaries: request.boundaries, escalation: request.escalation, acceptance: request.acceptance,
  }
}
