import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { parse as parseYaml } from 'yaml'
import { verifyAuth, UNAUTHORIZED_RESPONSE, requirePermission, requireCsrf } from '@/lib/api-auth'
import { getDataverseTokenForUser } from '@/lib/dataverseToken'
import { isValidDataverseUrl } from '@/lib/validators'
import { logSensitiveActionSuccess, logSensitiveActionFailure } from '@/lib/securityAudit'
import { buildNativePortalLink } from '@/lib/nativePortalLinks'
import {
  buildAgentYaml,
  buildAgentComponentYaml,
  buildBotConfigurationJson,
  defaultGptSchemaName,
  buildGreetingTopicYaml,
  buildFallbackTopicYaml,
  buildQuestionTopicYaml,
  toSchemaName,
  type AgentConfig,
  type TopicConfig,
} from '@/lib/copilot-studio-yaml-builder'
import { toClientError } from '@/lib/api-errors'
import { PowerPlatformEnvironmentIdSchema } from '@/lib/schemas/power-platform-admin'
import { GuidSchema } from '@/lib/schemas/primitives'
import { logger } from '@/lib/logger'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

// ─── Validation schemas ──────────────────────────────────────────────────────

const TopicSchema = z.object({
  displayName: z.string().min(1).max(200),
  triggerPhrases: z.array(z.string().min(1)).min(1).max(50),
  responses: z.array(z.string().min(1)).min(1).max(20),
})

const BodySchema = z.object({
  /** Dataverse instance URL for the target environment */
  instanceUrl: z.string().trim().refine(isValidDataverseUrl, 'Invalid Dataverse URL'),
  /** Used only for the native portal handoff; Dataverse authorizes instanceUrl. */
  environmentId: PowerPlatformEnvironmentIdSchema.optional(),
  /** Agent display name shown in Copilot Studio (bot.name is capped at 100 chars) */
  displayName: z.string().min(1).max(100),
  description: z.string().max(500).optional(),
  /** System instructions / persona */
  instructions: z.string().min(1).max(8000),
  /** Language locale (e.g. "en-US") */
  language: z.string().min(2).max(20).default('en-US'),
  /** Conversation starters */
  conversationStarters: z
    .array(z.object({ title: z.string(), text: z.string() }))
    .max(6)
    .default([]),
  /** AI model hint */
  aiModel: z.enum(['GPT55Chat', 'GPT5Chat', 'GPT4Chat', 'GPT4OChatNew', 'GPT4MiniChat']).default('GPT55Chat'),
  /** Enable generative answers (GenAI orchestration) */
  enableGenerativeAnswers: z.boolean().default(true),
  /** Custom topics to create */
  topics: z.array(TopicSchema).max(20).default([]),
})

// ─── Language code map ───────────────────────────────────────────────────────

// Dataverse language codes (LCID)
const LANGUAGE_LCID: Record<string, number> = {
  'en-US': 1033,
  'en-GB': 2057,
  'fr-FR': 1036,
  'de-DE': 1031,
  'es-ES': 3082,
  'it-IT': 1040,
  'pt-BR': 1046,
  'ja-JP': 1041,
  'ko-KR': 1042,
  'zh-CN': 2052,
  'nl-NL': 1043,
}

// ─── Bot column defaults ─────────────────────────────────────────────────────

/**
 * `bot` columns flagged ApplicationRequired in the Dataverse schema. The Web API
 * does not apply form defaults, so a create that omits them can land a row that
 * Copilot Studio then refuses to open.
 */
const BOT_DEFAULTS = {
  /** 2 = Integrated (authenticate with Microsoft) — Copilot Studio's default for new agents. */
  authenticationmode: 2,
  /** 1 = Always require sign-in; matches Microsoft's Integrated-auth authoring fixture. */
  authenticationtrigger: 1,
  /** 1 = Copilot readers — narrower than 0 (Any), which allows anonymous access. */
  accesscontrolpolicy: 1,
  /** 0 = Power Virtual Agents */
  runtimeprovider: 0,
} as const

/** Fallback publisher prefix when the environment's Default solution can't be read. */
const FALLBACK_PUBLISHER_PREFIX = 'new'

/** Reserve room for component suffixes: botcomponent.schemaname is also capped at 100. */
const SCHEMA_NAME_MAX = 80

// ─── Botcomponent type codes ─────────────────────────────────────────────────

const COMPONENT_TYPE = {
  TOPIC: 9,        // Topic (V2)
  CUSTOM_GPT: 15,  // GptComponentMetadata (agent instructions)
} as const

// ─── Dataverse helpers ───────────────────────────────────────────────────────

class DataverseHttpError extends Error {
  readonly statusCode: number

  constructor(readonly status: number, readonly code?: string) {
    super('Dataverse rejected the agent setup request')
    this.statusCode = status
  }
}

async function dataverseRequest(
  instanceUrl: string,
  token: string,
  path: string,
  method: 'POST' | 'PATCH' | 'GET' | 'DELETE',
  body?: Record<string, unknown>,
): Promise<{ status: number; json: unknown; entityId?: string }> {
  const base = instanceUrl.replace(/\/$/, '')
  const res = await fetch(`${base}/api/data/v9.2/${path}`, {
    method,
    redirect: 'error',
    signal: AbortSignal.timeout(30_000),
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      Accept: 'application/json',
      'OData-MaxVersion': '4.0',
      'OData-Version': '4.0',
      ...(method === 'POST' ? { Prefer: 'return=representation' } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  })

  let json: unknown = null
  try {
    json = await res.json()
  } catch {
    // empty body is fine for some responses
  }

  if (!res.ok) {
    const code = z.object({ error: z.object({ code: z.string().regex(/^0x[0-9a-f]{8}$/i) }) }).safeParse(json)
    throw new DataverseHttpError(res.status, code.success ? code.data.error.code : undefined)
  }

  // Extract entity ID from OData-EntityId header (POST without Prefer: return=representation)
  const entityIdHeader = res.headers.get('OData-EntityId') ?? res.headers.get('odata-entityid')
  const entityId = entityIdHeader
    ? entityIdHeader.match(/\(([0-9a-f-]{36})\)/i)?.[1]
    : undefined

  return { status: res.status, json, entityId }
}

// ─── Bot creation ─────────────────────────────────────────────────────────────

/**
 * Reads the customization prefix of the environment's Default solution publisher.
 * `bot` is a solution-aware component, so its schema name has to carry a
 * publisher prefix rather than a bare name.
 */
async function resolvePublisherPrefix(instanceUrl: string, token: string): Promise<string> {
  try {
    const { json } = await dataverseRequest(
      instanceUrl,
      token,
      "solutions?$select=uniquename&$filter=uniquename eq 'Default'&$expand=publisherid($select=customizationprefix)&$top=1",
      'GET',
    )
    const rows = (json as { value?: Array<{ publisherid?: { customizationprefix?: string } }> })?.value
    const prefix = rows?.[0]?.publisherid?.customizationprefix
    if (typeof prefix === 'string' && /^[a-z][a-z0-9]{1,8}$/i.test(prefix)) return prefix.toLowerCase()
  } catch (error) {
    console.warn('[create-agent] Could not resolve publisher prefix, falling back:', error)
  }
  return FALLBACK_PUBLISHER_PREFIX
}

/**
 * Builds a `<prefix>_<name>` schema name. Dataverse schema names must start with
 * a letter, so a display name that begins with a digit is padded rather than
 * passed through.
 */
function toBotSchemaName(prefix: string, displayName: string): string {
  const cleaned = displayName
    .replace(/[^a-zA-Z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
  const body = /^[a-zA-Z]/.test(cleaned) ? cleaned : `agent_${cleaned}`
  const room = SCHEMA_NAME_MAX - prefix.length - 1
  return `${prefix}_${(body || 'agent').substring(0, room)}`
}

async function createBot(
  instanceUrl: string,
  token: string,
  cfg: AgentConfig,
): Promise<{ botId: string; schemaName: string }> {
  const lcid = LANGUAGE_LCID[cfg.language] ?? 1033
  const prefix = await resolvePublisherPrefix(instanceUrl, token)
  const schemaName = toBotSchemaName(prefix, cfg.displayName)

  const body = {
    // `name` is the bot's display name; the unique name lives in `schemaname`.
    // There is no `displayname` column on the bot table.
    name: cfg.displayName.substring(0, 100),
    schemaname: schemaName,
    language: lcid,
    ...BOT_DEFAULTS,
    configuration: buildBotConfigurationJson({ ...cfg, name: schemaName }),
  }

  const result = await dataverseRequest(instanceUrl, token, 'bots', 'POST', body)

  // Extract bot GUID from the returned entity or Location header
  if (typeof result.json === 'object' && result.json !== null) {
    const j = result.json as Record<string, unknown>
    const id = GuidSchema.safeParse(j.botid)
    if (id.success) return { botId: id.data, schemaName }
  }
  if (result.entityId) return { botId: result.entityId, schemaName }

  throw new Error('Could not determine created bot ID from response')
}

// ─── Bot component creation ───────────────────────────────────────────────────

async function createBotComponent(
  instanceUrl: string,
  token: string,
  botId: string,
  componentType: number,
  name: string,
  schemaName: string,
  data: string,
  description?: string,
): Promise<string> {
  const body: Record<string, unknown> = {
    name,
    schemaname: schemaName,
    componenttype: componentType,
    data,
    'parentbotid@odata.bind': `/bots(${botId})`,
    ...(description ? { description } : {}),
  }

  const result = await dataverseRequest(instanceUrl, token, 'botcomponents', 'POST', body)

  if (typeof result.json === 'object' && result.json !== null) {
    const j = result.json as Record<string, unknown>
    const id = GuidSchema.safeParse(j.botcomponentid)
    if (id.success) return id.data
  }
  if (result.entityId) return result.entityId

  throw new Error('Could not determine created component ID from response')
}

// ─── Main handler ─────────────────────────────────────────────────────────────

export async function POST(req: NextRequest) {
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()
  const denied = requirePermission(session, 'portal.write')
  if (denied) return denied
  const csrfDenied = requireCsrf(req)
  if (csrfDenied) return csrfDenied

  let rawBody: unknown
  try {
    rawBody = await req.json()
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 })
  }

  const parsed = BodySchema.safeParse(rawBody)
  if (!parsed.success) {
    return NextResponse.json(
      { error: 'Validation failed', details: parsed.error.flatten().fieldErrors },
      { status: 400 },
    )
  }

  const data = parsed.data
  const { instanceUrl } = data

  const agentCfg: AgentConfig = {
    name: toSchemaName(data.displayName),
    displayName: data.displayName,
    description: data.description,
    instructions: data.instructions,
    language: data.language,
    conversationStarters: data.conversationStarters,
    aiModel: data.aiModel,
    enableGenerativeAnswers: data.enableGenerativeAnswers,
  }

  const topics: TopicConfig[] = data.topics

  // The agent display name, instructions and topic text are all caller-supplied
  // free text, so only shape and fixed-enum settings are recorded.
  const auditDetails: Record<string, unknown> = {
    instanceHost: new URL(instanceUrl).host,
    aiModel: data.aiModel,
    language: data.language,
    enableGenerativeAnswers: data.enableGenerativeAnswers,
    topicCount: topics.length,
  }
  // Bot creation is multi-step: a throw after the bot record exists leaves a
  // partially-built agent in the environment.
  let createdBotId: string | undefined
  let agentCreationAttempted = false
  let setupStage = 'agent-record'
  let setupComplete = false
  const studioUrl = (botId?: string) => data.environmentId && botId
    ? buildNativePortalLink('copilotStudio.agent', { environmentId: data.environmentId, botId }).href
    : buildNativePortalLink('copilotStudio.home').href

  try {
    const token = await getDataverseTokenForUser(instanceUrl)
    if (!token) {
      return NextResponse.json(
        { error: 'Failed to acquire Dataverse token for this environment' },
        { status: 502 },
      )
    }

    // 1. Create the bot record
    agentCreationAttempted = true
    const { botId, schemaName } = await createBot(instanceUrl, token, agentCfg)
    createdBotId = botId

    // 2. Create the GptComponentMetadata (agent instructions + conversation starters + model)
    setupStage = 'instructions'
    const agentYaml = buildAgentComponentYaml(agentCfg)
    const gptSchemaName = defaultGptSchemaName(schemaName)
    const gptComponentId = await createBotComponent(
      instanceUrl,
      token,
      botId,
      COMPONENT_TYPE.CUSTOM_GPT,
      agentCfg.displayName,
      gptSchemaName,
      agentYaml,
      agentCfg.description ?? 'Agent instructions and AI model configuration',
    )

    // 3. Create the greeting topic
    setupStage = 'greeting'
    const greetingYaml = buildGreetingTopicYaml(agentCfg.displayName)
    await createBotComponent(
      instanceUrl,
      token,
      botId,
      COMPONENT_TYPE.TOPIC,
      'Greeting',
      `${schemaName}.topic.Greeting`,
      greetingYaml,
      'Greeting topic — fires when the conversation starts',
    )

    // 4. Create the fallback topic
    setupStage = 'fallback'
    const fallbackYaml = buildFallbackTopicYaml()
    await createBotComponent(
      instanceUrl,
      token,
      botId,
      COMPONENT_TYPE.TOPIC,
      'Fallback',
      `${schemaName}.topic.Fallback`,
      fallbackYaml,
      'Fallback topic — handles unrecognised input',
    )

    // 5. Create custom topics
    const topicResults: Array<{ displayName: string; id: string }> = []
    setupStage = 'custom-topics'
    for (const [index, t] of topics.entries()) {
      const yaml = buildQuestionTopicYaml(t)
      const id = await createBotComponent(
        instanceUrl,
        token,
        botId,
        COMPONENT_TYPE.TOPIC,
        t.displayName,
        `${schemaName}.topic.Custom${index + 1}`,
        yaml,
        `Custom topic: ${t.displayName}`,
      )
      topicResults.push({ displayName: t.displayName, id })
    }

    // Confirm platform-facing fields, not a copy of the editor YAML in `content`.
    setupStage = 'authentication'
    const { json: savedBot } = await dataverseRequest(instanceUrl, token,
      `bots(${botId})?$select=authenticationmode,authenticationtrigger,accesscontrolpolicy,configuration`, 'GET')
    const authSettings = z.object({
      authenticationmode: z.literal(BOT_DEFAULTS.authenticationmode),
      authenticationtrigger: z.literal(BOT_DEFAULTS.authenticationtrigger),
      accesscontrolpolicy: z.literal(BOT_DEFAULTS.accesscontrolpolicy),
    }).safeParse(savedBot)
    if (!authSettings.success) throw new Error('Saved authentication settings did not match the requested settings')

    setupStage = 'model-configuration'
    const configuration = z.object({ configuration: z.string() }).safeParse(savedBot)
    if (!configuration.success) throw new Error('Saved agent configuration was missing')
    let configurationJson: unknown
    try {
      configurationJson = JSON.parse(configuration.data.configuration)
    } catch {
      throw new Error('Saved agent configuration was not valid JSON')
    }
    const savedConfiguration = z.object({
      gPTSettings: z.object({ defaultSchemaName: z.literal(gptSchemaName) }),
      settings: z.object({ GenerativeActionsEnabled: z.literal(agentCfg.enableGenerativeAnswers) }),
    }).safeParse(configurationJson)
    if (!savedConfiguration.success) throw new Error('Saved default GPT configuration did not match the requested settings')
    const { json: savedGpt } = await dataverseRequest(instanceUrl, token,
      `botcomponents(${gptComponentId})?$select=componenttype,schemaname,_parentbotid_value,data`, 'GET')
    const component = z.object({
      componenttype: z.literal(COMPONENT_TYPE.CUSTOM_GPT),
      schemaname: z.literal(gptSchemaName),
      _parentbotid_value: z.string().refine(id => id.toLowerCase() === botId.toLowerCase()),
      data: z.string(),
    }).safeParse(savedGpt)
    if (!component.success) throw new Error('Saved default GPT component did not match the created agent')
    let metadataYaml: unknown
    try {
      metadataYaml = parseYaml(component.data.data)
    } catch {
      throw new Error('Saved agent metadata was not valid YAML')
    }
    const metadata = z.object({
      kind: z.literal('GptComponentMetadata'),
      instructions: z.literal(agentCfg.instructions),
      conversationStarters: z.array(z.object({ title: z.string(), text: z.string() })),
      aISettings: z.object({ model: z.object({ modelNameHint: z.literal(agentCfg.aiModel) }) }),
    }).safeParse(metadataYaml)
    if (!metadata.success ||
        JSON.stringify(metadata.data.conversationStarters) !== JSON.stringify(agentCfg.conversationStarters)) {
      throw new Error('Saved agent metadata did not match the requested model, instructions, and starters')
    }

    setupComplete = true
    setupStage = 'audit'
    const copilotStudioUrl = studioUrl(botId)

    await logSensitiveActionSuccess({
      requirePersistence: true,
      request: req,
      session,
      operation: 'powerplatform.copilotStudio.agent.create',
      service: 'power-platform',
      targetType: 'copilot_agent',
      targetId: botId,
      details: { ...auditDetails, createdId: botId },
    })

    return NextResponse.json({
      success: true,
      published: false,
      botId,
      displayName: agentCfg.displayName,
      schemaName,
      topicsCreated: topicResults.length + 2, // custom + greeting + fallback
      copilotStudioUrl,
    })
  } catch (error) {
    const creationUncertain = agentCreationAttempted && !createdBotId &&
      !(error instanceof DataverseHttpError && error.status < 500)
    let failureAuditRecorded = true
    try {
      await logSensitiveActionFailure({
        requirePersistence: true,
        request: req,
        session,
        operation: 'powerplatform.copilotStudio.agent.create',
        service: 'power-platform',
        targetType: 'copilot_agent',
        targetId: createdBotId,
        error,
        details: {
          ...auditDetails,
          createdId: createdBotId,
          // A bot record that already exists was left behind half-built.
          indeterminate: creationUncertain || (Boolean(createdBotId) && !setupComplete),
          reason: setupStage,
        },
      })
    } catch {
      failureAuditRecorded = false
      logger.error('[create-agent] Failure audit persistence failed')
    }
    return toClientError(error, {
      fallback: setupComplete
        ? 'Agent setup finished, but its audit could not be recorded. Inspect the existing agent in Copilot Studio; do not create it again.'
        : createdBotId && setupStage === 'authentication'
        ? 'Agent draft was created, but its saved authentication settings could not be confirmed. Review Security > Authentication in Copilot Studio; do not create it again.'
        : createdBotId && setupStage === 'model-configuration'
        ? 'Agent draft was created, but its selected model and configuration could not be confirmed. Inspect it in Copilot Studio; do not create it again.'
        : createdBotId
        ? 'Agent record was created, but setup did not finish. Inspect it in Copilot Studio before retrying.'
        : creationUncertain
        ? 'Agent creation could not be confirmed. Inspect the selected environment in Copilot Studio before trying again.'
        : 'Failed to create agent',
      extra: {
        agentCreated: Boolean(createdBotId),
        creationUncertain,
        setupComplete,
        setupStage,
        ...(!failureAuditRecorded ? { auditRecorded: false } : {}),
        ...(createdBotId ? { botId: createdBotId, copilotStudioUrl: studioUrl(createdBotId) } : {}),
      },
      logPrefix: 'create-agent',
    })
  }
}

// ─── YAML preview (GET with query params) ────────────────────────────────────

export async function GET(req: NextRequest) {
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()

  const { searchParams } = new URL(req.url)
  const displayName = searchParams.get('displayName') ?? 'My Agent'
  const instructions = searchParams.get('instructions') ?? 'You are a helpful assistant.'
  const language = searchParams.get('language') ?? 'en-US'
  const aiModel = (searchParams.get('aiModel') ?? 'GPT55Chat') as AgentConfig['aiModel']
  const enableGenerativeAnswers = searchParams.get('enableGenerativeAnswers') !== 'false'

  const agentCfg: AgentConfig = {
    name: toSchemaName(displayName),
    displayName,
    instructions,
    language,
    conversationStarters: [],
    aiModel,
    enableGenerativeAnswers,
  }

  return NextResponse.json({
    agentYaml: buildAgentYaml(agentCfg),
    greetingYaml: buildGreetingTopicYaml(displayName),
    fallbackYaml: buildFallbackTopicYaml(),
  })
}
