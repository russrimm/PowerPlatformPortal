import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'

import { UNAUTHORIZED_RESPONSE, verifyAuth } from '@/lib/api-auth'
import { toClientError } from '@/lib/api-errors'
import { PowerPlatformEnvironmentIdSchema, PowerPlatformResourceIdSchema } from '@/lib/schemas/power-platform-admin'
import { GUID_RE, ODATA_SELECT_RE } from '@/lib/validators'

/**
 * Shared Zod schemas for the Entitlement Insight API routes.
 *
 * Prefixed with `_` so Next.js treats this as a private, non-routed module
 * inside `app/api/**`.
 *
 * Reference: https://learn.microsoft.com/en-us/rest/api/power-platform/licensing/entitlement-insight
 */

/**
 * Entitlement IDs are short upstream identifiers (e.g. `MCSMessages`,
 * `DBStorage`), not GUIDs. Any tenant-licensed entitlement ID is accepted
 * here; the UI offers a curated list of common ones as suggestions only.
 */
export const entitlementIdSchema = z
  .string()
  .trim()
  .regex(/^[A-Za-z0-9_.-]{1,100}$/, 'Invalid entitlement ID')

/**
 * The API docs describe `fromDate`/`toDate` only as `string`. Accept a plain
 * ISO date or a full ISO date-time and forward it upstream unchanged; the
 * upstream API is the final authority on the exact format it expects.
 */
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})?)?$/

export const isoDateSchema = z.string().trim().regex(ISO_DATE_RE, 'Expected an ISO-8601 date or date-time')
  .refine(value => {
    const day = value.slice(0, 10)
    const parsed = new Date(`${day}T00:00:00Z`)
    return Number.isFinite(Date.parse(value)) && Number.isFinite(parsed.getTime()) &&
      parsed.toISOString().slice(0, 10) === day
  }, 'Invalid calendar date')

export const dateRangeSchema = z.object({
  fromDate: isoDateSchema,
  toDate: isoDateSchema,
})

/**
 * A Power Platform environment ID.
 *
 * Not a bare GUID: the default environment's BAP name is `Default-<tenantGuid>`,
 * which is the value the UI's environment picker submits, so a GUID-only guard
 * rejected the one environment every tenant has. Reuses the shared
 * path-segment schema the rest of the Power Platform routes validate against;
 * the value is `encodeURIComponent`-escaped before it reaches the upstream path.
 */
export const environmentIdSchema = PowerPlatformEnvironmentIdSchema
export const userIdSchema = z.string().regex(GUID_RE, 'Invalid user ID')

/**
 * Resource IDs are usually GUIDs, but the live API also reports friendly
 * identifiers (for example `Copilot Agent` under `MCSMessages`), so a
 * GUID-only guard rejects resources the tenant genuinely has.
 */
export const resourceIdSchema = PowerPlatformResourceIdSchema

export const pageSizeSchema = z.coerce.number().int().min(1).max(5000).optional()
export const continuationTokenSchema = z.string().max(4000).optional()
export const nextPageSchema = z.string().startsWith('?').max(16000).optional()
export const searchRequestSchema = z.string().max(500).optional()
export const includeFieldsSchema = z.string().regex(ODATA_SELECT_RE, 'Invalid includeFields').max(500).optional()
/** Documented only as "order by consumed [field/date] if specified" — format is opaque upstream, so keep this bounded rather than enum-constrained. */
export const orderbyConsumedSchema = z.string().max(100).optional()
export const topSchema = z.coerce.number().int().min(1).max(1000).optional()
export const filterSchema = z.string().max(1000).optional()

/** Pulls an optional query param, returning `undefined` (not `null`) so it drops out of zod's `.optional()` fields cleanly. */
export function optionalParam(searchParams: URLSearchParams, key: string): string | undefined {
  const value = searchParams.get(key)
  return value === null ? undefined : value
}

interface EntitlementInsightRouteOptions<TShape extends z.ZodRawShape> {
  /** Query schema. Its keys drive which search params are read, so they must match the upstream query names. */
  schema: z.ZodObject<TShape>
  /** Invokes the upstream client with the validated query. */
  handler: (data: z.infer<z.ZodObject<TShape>>) => Promise<unknown>
  /** Client-facing message when the upstream call fails. */
  fallback: string
  /** Server-side log tag, e.g. `Entitlement Insight Tenant Users`. */
  logPrefix: string
}

/**
 * Builds a GET handler for an Entitlement Insight read.
 *
 * Every one of these routes is the same pipeline — authenticate, read the query
 * params named by the schema, validate, call one upstream client function, and
 * funnel failures through `toClientError`. Only the schema, the client call and
 * the error text actually differ, so the shared steps live here and the params
 * are derived from the schema rather than restated per route.
 */
export function createEntitlementInsightRoute<TShape extends z.ZodRawShape>({
  schema,
  handler,
  fallback,
  logPrefix,
}: EntitlementInsightRouteOptions<TShape>) {
  const keys = Object.keys(schema.shape)

  return async function GET(request: NextRequest): Promise<Response> {
    const session = await verifyAuth()
    if (!session) return UNAUTHORIZED_RESPONSE()

    const { searchParams } = new URL(request.url)
    const query: Record<string, string | undefined> = {}
    for (const key of keys) {
      query[key] = optionalParam(searchParams, key)
    }

    const parsed = schema.safeParse(query)
    if (!parsed.success) {
      return NextResponse.json(
        { error: 'Invalid query parameters', issues: parsed.error.issues },
        { status: 400 }
      )
    }
    if (query.fromDate && query.toDate && Date.parse(query.fromDate) > Date.parse(query.toDate)) {
      return NextResponse.json({ error: 'From Date must be on or before To Date' }, { status: 400 })
    }

    try {
      return NextResponse.json(await handler(parsed.data), { headers: { 'Cache-Control': 'private, no-store' } })
    } catch (error) {
      return toClientError(error, { fallback, logPrefix })
    }
  }
}
