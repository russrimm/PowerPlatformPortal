import { z } from 'zod'

import { toClientError } from '@/lib/api-errors'
import { DelegatedAuthRequiredError, isDelegatedAuthRequiredError } from '@/lib/auth/errors'
import { cache10min, scopeCacheKey } from '@/lib/cache'
import { toDataverseDateTime, transcriptApiBase } from '@/lib/copilot-studio/transcripts/loader.server'
import { classifyDataverseReadFailure, describeFailureForLog } from '@/lib/dataverseFailure'
import { fetchODataJson } from '@/lib/dataversePagination'
import { getDataverseTokenForUser } from '@/lib/dataverseToken'
import { logger } from '@/lib/logger'
import { withRouteTemplate } from '@/lib/routeTemplate'
import { GuidSchema } from '@/lib/schemas/primitives'
import { isValidDataverseUrl, normalizeDataverseUrl } from '@/lib/validators'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

// Conversation content is end-user data that depends on the caller's own roles.
const NO_STORE = { 'Cache-Control': 'private, no-store' }

// Client-safe sentences. describeClientApiError drops server detail text of 300 characters or more.
const FORBIDDEN_MESSAGE =
  'You do not have permission to read conversation transcripts in this environment. ' +
  'It needs the Bot Transcript Viewer security role. Ask an environment administrator to assign it to you.'
const REAUTH_MESSAGE = 'Dataverse did not accept the sign-in for this environment. Sign in again and retry.'
const UNAVAILABLE_MESSAGE =
  'Dataverse returned an error or did not respond, so conversation transcripts could not be read. Try again in a few minutes.'

const SELECTABLE_COLUMNS = [
  'conversationtranscriptid',
  'name',
  'createdon',
  'modifiedon',
  'conversationstarttime',
  'schematype',
  'schemaversion',
  'statecode',
  'statuscode',
  '_ownerid_value',
  '_bot_conversationtranscriptid_value',
  'metadata',
  'content',
] as const
const SELECTABLE = new Set<string>(SELECTABLE_COLUMNS)

const DEFAULT_SELECT =
  'conversationtranscriptid,name,content,createdon,modifiedon,_ownerid_value,_bot_conversationtranscriptid_value'
const DEFAULT_ORDERBY = 'createdon desc'
const DEFAULT_TOP = 50
const MAX_TOP = 100

const ALLOWED_PARAMS = new Set(['instanceUrl', '$select', '$filter', '$orderby', '$top'])

const ORDERBY_RE = /^(createdon|modifiedon|conversationstarttime)(?: (asc|desc))?$/
const BOT_CLAUSE_RE = /^_bot_conversationtranscriptid_value eq (\S+)$/
const RANGE_CLAUSE_RE =
  /^(createdon|conversationstarttime) (ge|le) (\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z)$/
const MAX_FILTER_CLAUSES = 5

/**
 * Rebuilds a `$filter` from validated clauses, or returns `null` when any part is outside the
 * supported grammar: an agent ID equality plus `ge`/`le` bounds on the two time columns, each
 * used at most once. The caller's text is never forwarded, only the rebuilt canonical form.
 */
function canonicalFilter(value: string): string | null {
  const clauses = value.split(' and ')
  if (clauses.length > MAX_FILTER_CLAUSES) return null

  const seen = new Set<string>()
  const rebuilt: string[] = []
  for (const clause of clauses) {
    const bot = BOT_CLAUSE_RE.exec(clause)
    if (bot) {
      if (!GuidSchema.safeParse(bot[1]).success || seen.has('bot')) return null
      seen.add('bot')
      rebuilt.push(`_bot_conversationtranscriptid_value eq ${bot[1]}`)
      continue
    }
    const range = RANGE_CLAUSE_RE.exec(clause)
    if (!range || !Number.isFinite(Date.parse(range[3]))) return null
    const key = `${range[1]} ${range[2]}`
    if (seen.has(key)) return null
    seen.add(key)
    rebuilt.push(`${key} ${toDataverseDateTime(range[3])}`)
  }
  return rebuilt.join(' and ')
}

const SelectSchema = z
  .string()
  .max(600)
  .transform((value, ctx) => {
    const columns = [...new Set(value.split(',').map((column) => column.trim()))]
    if (columns.length === 0 || columns.some((column) => !SELECTABLE.has(column))) {
      ctx.addIssue({ code: 'custom', message: 'Unsupported $select column' })
      return z.NEVER
    }
    return columns.join(',')
  })

const OrderBySchema = z
  .string()
  .max(60)
  .transform((value, ctx) => {
    if (!ORDERBY_RE.test(value)) {
      ctx.addIssue({ code: 'custom', message: 'Unsupported $orderby' })
      return z.NEVER
    }
    return value
  })

const FilterSchema = z
  .string()
  .max(600)
  .transform((value, ctx) => {
    const filter = canonicalFilter(value)
    if (filter === null) {
      ctx.addIssue({ code: 'custom', message: 'Unsupported $filter' })
      return z.NEVER
    }
    return filter
  })

// Above the bound is clamped, not rejected; zero, negative, and non-integer values are invalid.
const TopSchema = z
  .string()
  .regex(/^\d{1,6}$/, 'Expected a positive integer')
  .transform((value) => Number(value))
  .refine((value) => value >= 1, 'Expected a positive integer')
  .transform((value) => Math.min(value, MAX_TOP))

const QuerySchema = z.object({
  instanceUrl: z.string().trim().refine(isValidDataverseUrl, 'Invalid instanceUrl. Expected canonical Dataverse URL.'),
  $select: SelectSchema.optional(),
  $filter: FilterSchema.optional(),
  $orderby: OrderBySchema.optional(),
  $top: TopSchema.optional(),
})

interface TranscriptPage {
  value?: unknown
  '@odata.count'?: unknown
  '@odata.nextLink'?: unknown
}

interface TranscriptResult {
  value: unknown[]
  '@odata.count'?: number
  /** True when the read returned fewer rows than exist. The continuation link is never forwarded. */
  truncated: boolean
}

/** A failed read answers with a fixed message chosen from the status and Dataverse code, never the upstream text. */
function failureResponse(error: unknown): Response {
  const failure = classifyDataverseReadFailure(error)
  logger.warn(`[dataverse/conversationtranscripts] Read failed (${describeFailureForLog(failure, error)})`)

  switch (failure.kind) {
    case 'forbidden':
      return Response.json(
        {
          error: FORBIDDEN_MESSAGE,
          code: 'dataverse_role_required',
          requiredRole: 'Bot Transcript Viewer',
          permissionError: true,
        },
        { status: 403, headers: NO_STORE },
      )
    case 'reauth_required':
      return Response.json({ error: REAUTH_MESSAGE, requiresAuth: true }, { status: 401, headers: NO_STORE })
    case 'not_applicable':
      // The table does not exist here, so the environment has no Copilot Studio data. That is not a failure.
      return Response.json({ value: [], notApplicable: true }, { headers: NO_STORE })
    default:
      return Response.json({ error: UNAVAILABLE_MESSAGE, code: 'dataverse_unavailable' }, { status: 502, headers: NO_STORE })
  }
}

export const GET = withRouteTemplate(async ({ request, session }) => {
  const { searchParams } = new URL(request.url)

  if (searchParams.has('$expand')) {
    return Response.json({ error: 'The $expand option is not supported.' }, { status: 400, headers: NO_STORE })
  }
  for (const name of new Set(searchParams.keys())) {
    if (!ALLOWED_PARAMS.has(name)) {
      return Response.json({ error: 'Unsupported query parameter.' }, { status: 400, headers: NO_STORE })
    }
    if (searchParams.getAll(name).length > 1) {
      return Response.json({ error: 'Duplicate query parameter.' }, { status: 400, headers: NO_STORE })
    }
  }
  // Each option is read by name so the generated API documentation lists it.
  const received = {
    instanceUrl: searchParams.get('instanceUrl'),
    $select: searchParams.get('$select'),
    $orderby: searchParams.get('$orderby'),
    $filter: searchParams.get('$filter'),
    $top: searchParams.get('$top'),
  }
  const input: Record<string, string> = {}
  for (const [name, value] of Object.entries(received)) {
    // An empty option means "not set", as it did before validation was added.
    if (value !== null && (name === 'instanceUrl' || value !== '')) input[name] = value
  }

  if (!input.instanceUrl) {
    return Response.json({ error: 'Missing instanceUrl parameter' }, { status: 400, headers: NO_STORE })
  }
  const parsed = QuerySchema.safeParse(input)
  if (!parsed.success) {
    return Response.json(
      { error: 'Invalid query parameters', details: parsed.error.flatten().fieldErrors },
      { status: 400, headers: NO_STORE },
    )
  }

  const instanceUrl = normalizeDataverseUrl(parsed.data.instanceUrl)
  if (!instanceUrl) {
    return Response.json({ error: 'Invalid instanceUrl. Expected canonical Dataverse URL.' }, { status: 400, headers: NO_STORE })
  }
  const select = parsed.data.$select ?? DEFAULT_SELECT
  const orderby = parsed.data.$orderby ?? DEFAULT_ORDERBY
  const top = parsed.data.$top ?? DEFAULT_TOP
  const filter = parsed.data.$filter

  try {
    // The loader throws on any failure and a rejection is never cached, so only a successful read is stored.
    const data = await cache10min<TranscriptResult>(
      scopeCacheKey(`power-platform:dataverse-conversationtranscripts:${instanceUrl}:${select}:${orderby}:${filter ?? ''}:${top}`, session),
      async () => {
        // getDataverseTokenForUser normalizes the URL scope and caches the token.
        const accessToken = await getDataverseTokenForUser(instanceUrl)
        if (!accessToken) throw new Error('Dataverse token unavailable')

        const url =
          `${transcriptApiBase(instanceUrl)}/conversationtranscripts` +
          `?$select=${select}&$orderby=${encodeURIComponent(orderby)}&$top=${top}&$count=true` +
          (filter ? `&$filter=${encodeURIComponent(filter)}` : '')
        const page = await fetchODataJson<TranscriptPage>(url, {
          headers: {
            Authorization: `Bearer ${accessToken}`,
            Accept: 'application/json',
            'OData-MaxVersion': '4.0',
            'OData-Version': '4.0',
            Prefer: 'odata.include-annotations="OData.Community.Display.V1.FormattedValue"',
          },
        })

        const value = Array.isArray(page.value) ? page.value : []
        const count = typeof page['@odata.count'] === 'number' ? page['@odata.count'] : null
        const hasNextLink =
          page['@odata.nextLink'] !== undefined && page['@odata.nextLink'] !== null && page['@odata.nextLink'] !== ''
        return {
          value,
          ...(count === null ? {} : { '@odata.count': count }),
          truncated: hasNextLink || (count !== null && count > value.length),
        }
      },
    )
    return Response.json(data, { headers: NO_STORE })
  } catch (err) {
    if (isDelegatedAuthRequiredError(err)) {
      // The original message can carry raw AADSTS text, so only its vetted fields are kept.
      const safe = new DelegatedAuthRequiredError(err.reason, undefined, err.requiredScopes, err.clientDetail)
      return toClientError(safe, { logPrefix: 'dataverse/conversationtranscripts' })
    }
    return failureResponse(err)
  }
}, { permission: 'portal.read', errorMessage: 'Request failed' })
