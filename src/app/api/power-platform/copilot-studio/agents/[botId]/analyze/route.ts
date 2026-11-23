import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { verifyAuth, UNAUTHORIZED_RESPONSE, requirePermission } from '@/lib/api-auth'
import { getDataverseTokenForUser } from '@/lib/dataverseToken'
import { isValidDataverseUrl } from '@/lib/validators'
import { GuidSchema } from '@/lib/schemas/primitives'
import { toClientError } from '@/lib/api-errors'
import {
  analyze,
  parseBotDefinition,
  parseDataverseActivities,
  parseModernTranscript,
} from '@/lib/copilot-studio/analyzer'
import { logger } from '@/lib/logger'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'
export const maxDuration = 30

const BodySchema = z
  .object({
    instanceUrl: z.string().trim().refine(isValidDataverseUrl, 'Invalid Dataverse URL'),
    botName: z.string().optional(),
    template: z.string().nullable().optional(),
    orchestration: z.string().nullable().optional(),
    authenticationMode: z.string().nullable().optional(),
    // GuidSchema, not z.uuid(): conversationtranscriptid is a Dataverse row ID,
    // which is a GUID by shape but not always RFC 4122 by content. Zod 4's
    // uuid() enforces the version and variant nibbles and rejects real values.
    transcriptId: GuidSchema.optional(),
    uploadedTranscript: z.unknown().optional(),
  })
  .refine((v) => !!v.transcriptId || v.uploadedTranscript !== undefined, {
    message: 'Provide either transcriptId or uploadedTranscript',
  })

const UUID_RE = /^[0-9a-f-]{36}$/i

interface RawComponent {
  componenttype?: number | null
  name?: string | null
  data?: string | null
  content?: string | null
  description?: string | null
}

/**
 * Carries the upstream status so `toClientError` keeps a 403/404/429 rather than reporting a generic 500.
 * A Dataverse 401 is reported as 403: the portal session is valid, and a 401 from this origin
 * makes the browser treat the portal session as expired and sign the user out.
 */
function upstreamError(what: string, status: number): Error {
  return Object.assign(new Error(`Dataverse ${what} request failed (${status})`), {
    status: status === 401 ? 403 : status,
  })
}

async function fetchComponents(instanceUrl: string, botId: string, token: string): Promise<RawComponent[]> {
  const base = instanceUrl.replace(/\/$/, '')
  const select = ['componenttype', 'name', 'data', 'content', 'description'].join(',')
  const filter = encodeURIComponent(`_parentbotid_value eq ${botId}`)
  const url = `${base}/api/data/v9.2/botcomponents?$select=${select}&$filter=${filter}&$top=2000`

  const res = await fetch(url, {
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'application/json',
      'OData-MaxVersion': '4.0',
      'OData-Version': '4.0',
    },
    cache: 'no-store',
  })
  if (!res.ok) throw upstreamError('components', res.status)
  const json = (await res.json()) as { value?: RawComponent[] }
  return json.value ?? []
}

function extractActivities(content: string | null | undefined): unknown[] {
  if (!content) return []
  let parsed: unknown
  try {
    parsed = JSON.parse(content)
  } catch {
    return []
  }
  if (!parsed || typeof parsed !== 'object') return []
  const obj = parsed as Record<string, unknown>
  if (Array.isArray(obj.activities)) return obj.activities
  if (typeof obj.text === 'string') {
    try {
      const inner = JSON.parse(obj.text)
      if (inner && typeof inner === 'object' && Array.isArray((inner as Record<string, unknown>).activities)) {
        return (inner as { activities: unknown[] }).activities
      }
    } catch {
      // ignore — inner text isn't JSON
    }
  }
  return []
}

async function fetchTranscript(
  instanceUrl: string,
  botId: string,
  transcriptId: string,
  token: string,
): Promise<{ activities: unknown[]; rawContent: string | null }> {
  const base = instanceUrl.replace(/\/$/, '').replace('.crm.dynamics.com', '.api.crm.dynamics.com')
  const url = `${base}/api/data/v9.2/conversationtranscripts(${transcriptId})?$select=content,_bot_conversationtranscriptid_value`
  const res = await fetch(url, {
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'application/json',
      'OData-MaxVersion': '4.0',
      'OData-Version': '4.0',
    },
    cache: 'no-store',
  })
  if (!res.ok) throw upstreamError('transcript', res.status)
  const json = (await res.json()) as { content?: string; _bot_conversationtranscriptid_value?: string }
  // The transcript must belong to the agent being analyzed, or its conversation
  // would be scored against another agent's definition.
  if (json._bot_conversationtranscriptid_value?.toLowerCase() !== botId.toLowerCase()) {
    throw upstreamError('transcript', 404)
  }
  const activities = extractActivities(json.content)
  return { activities, rawContent: json.content ?? null }
}

function isModernTranscriptShape(raw: unknown): boolean {
  if (!raw) return false
  const list = Array.isArray(raw)
    ? raw
    : (raw && typeof raw === 'object' && Array.isArray((raw as Record<string, unknown>).messages))
      ? ((raw as { messages: unknown[] }).messages)
      : null
  if (!list || list.length === 0) return false
  const first = list.find((m) => m && typeof m === 'object') as Record<string, unknown> | undefined
  if (!first) return false
  return typeof first.role === 'string' && ('text' in first || 'toolCalls' in first || 'thoughts' in first)
}

export async function POST(req: NextRequest, ctx: { params: Promise<{ botId: string }> }) {
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()

  const denied = requirePermission(session, 'portal.read')
  if (denied) return denied

  const { botId } = await ctx.params
  if (!botId || !UUID_RE.test(botId)) {
    return NextResponse.json({ error: 'Invalid botId' }, { status: 400 })
  }

  let body: unknown
  try {
    body = await req.json()
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 })
  }

  const parsed = BodySchema.safeParse(body)
  if (!parsed.success) {
    return NextResponse.json(
      { error: 'Invalid request', details: parsed.error.flatten().fieldErrors },
      { status: 400 },
    )
  }
  const { instanceUrl, botName, template, orchestration, authenticationMode, transcriptId, uploadedTranscript } = parsed.data

  try {
    const token = await getDataverseTokenForUser(instanceUrl)
    if (!token) return NextResponse.json({ error: 'Failed to acquire Dataverse token' }, { status: 401 })

    const components = await fetchComponents(instanceUrl, botId, token)
    const profile = parseBotDefinition({
      displayName: botName,
      template,
      orchestration,
      authenticationMode,
      components,
    })

    let conversation = null
    if (uploadedTranscript !== undefined) {
      if (isModernTranscriptShape(uploadedTranscript)) {
        conversation = parseModernTranscript(uploadedTranscript)
      } else if (Array.isArray(uploadedTranscript)) {
        conversation = parseDataverseActivities(uploadedTranscript)
      } else if (
        uploadedTranscript &&
        typeof uploadedTranscript === 'object' &&
        Array.isArray((uploadedTranscript as Record<string, unknown>).activities)
      ) {
        const activities = (uploadedTranscript as { activities: unknown[] }).activities
        conversation = parseDataverseActivities(activities)
      } else {
        return NextResponse.json(
          { error: 'Unrecognised transcript shape. Expected a modern conversation-details.json or an activities array.' },
          { status: 400 },
        )
      }
    } else if (transcriptId) {
      const { rawContent, activities } = await fetchTranscript(instanceUrl, botId, transcriptId, token)
      if (rawContent) {
        try {
          const asJson = JSON.parse(rawContent)
          if (isModernTranscriptShape(asJson)) {
            conversation = parseModernTranscript(asJson)
          }
        } catch {
          // fall through to activities
        }
      }
      if (!conversation) conversation = parseDataverseActivities(activities)
    }

    const report = analyze({ profile, conversation })

    logger.info(
      '[analyze]',
      JSON.stringify({
        botId,
        transcriptSource: report.transcriptSource,
        turns: report.overview?.turnCount ?? 0,
        findings: report.findings.length,
      }),
    )

    return NextResponse.json(report)
  } catch (error) {
    return toClientError(error, { fallback: 'Analysis failed', logPrefix: 'Agent Analyze' })
  }
}
