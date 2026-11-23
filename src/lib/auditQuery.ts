import 'server-only'

import type { Session } from 'next-auth'
import { z } from 'zod'
import { getDelegatedGraphToken } from '@/lib/delegatedGraph'
import { fetchGraphWithRetry } from '@/lib/graphFetch'
import { toClientErrorResponse } from '@/lib/api-errors'
import { authorizeTenant, resolveRegisteredTenantId } from '@/lib/dal/authorized-tenant'
import { requireAccountTenantId } from '@/lib/accountTenant'
import { AuditQueryIdSchema, type AuditQuery, type AuditQueryRecord } from '@/lib/schemas/audit-query'
import type { Permission } from '@/lib/rbac'

const GRAPH_ORIGIN = 'https://graph.microsoft.com'
const ROOT = '/security/auditLog/queries'
const tokenSchema = z.string().min(1).max(16000).refine(value => [...value].every(character => {
  const code = character.charCodeAt(0)
  return code >= 0x20 && code !== 0x7f
}))
const cursorSchema = z.object({
  queryId: AuditQueryIdSchema,
  version: z.enum(['v1.0', 'beta']),
  skipToken: tokenSchema,
  top: z.number().int().min(1).max(1000),
}).strict()
type Cursor = z.infer<typeof cursorSchema>

export class AuditQueryError extends Error {
  constructor(readonly status: number, readonly retryAfter?: string) {
    super('Audit query request failed')
    this.name = 'AuditQueryError'
  }
}

export function auditQueryJson(body: unknown, status = 200): Response {
  return Response.json(body, { status, headers: { 'Cache-Control': 'private, no-store' } })
}

export async function auditQueryErrorResponse(error: unknown, fallback: string): Promise<Response> {
  // The shared helper preserves typed consent errors. Its development diagnostics
  // are never part of this endpoint's browser contract.
  const response = toClientErrorResponse(error, {
    fallback, logPrefix: 'Audit query',
    ...(error instanceof Error && error.name === 'DelegatedAuthError' ? { status: 401 } : {}),
  })
  const headers = new Headers(response.headers)
  headers.set('Cache-Control', 'private, no-store')
  if (error instanceof AuditQueryError && error.retryAfter && /^\d{1,6}$/.test(error.retryAfter)) {
    headers.set('Retry-After', error.retryAfter)
  }
  const body: Record<string, unknown> = await response.json()
  delete body.message
  delete body.stack
  delete body.code
  delete body.details
  return Response.json(body, { status: response.status, headers })
}

export async function authorizeAuditQueryTenant(permission: Permission, session: Session, request: Request) {
  const home = await requireAccountTenantId()
  if (!home || !AuditQueryIdSchema.safeParse(home).success) throw new AuditQueryError(500)
  const parameters = new URL(request.url).searchParams
  if (parameters.getAll('tenant').length > 1) throw new AuditQueryError(400)
  // Resolve the actual selection (explicit query, request context, cookie, then
  // configured home), never replace an invalid/foreign selection with home.
  const selected = await resolveRegisteredTenantId(parameters.get('tenant'))
  if (selected.toLowerCase() !== home) throw new AuditQueryError(403)
  const sessionTenants: unknown[] = [
    session.user && 'tenantId' in session.user ? session.user.tenantId : undefined,
    session.user && 'tid' in session.user ? session.user.tid : undefined,
    'tenantId' in session ? session.tenantId : undefined,
  ]
  for (const candidate of sessionTenants) {
    if (candidate !== undefined && candidate !== null &&
      (typeof candidate !== 'string' || !AuditQueryIdSchema.safeParse(candidate).success || candidate.toLowerCase() !== home)) {
      throw new AuditQueryError(403)
    }
  }
  const authorized = await authorizeTenant(permission, selected)
  if (!session.user?.email || authorized.userId.toLowerCase() !== session.user.email.toLowerCase()) throw new AuditQueryError(401)
  return authorized
}

function recordsPath(queryId: string): string {
  if (!AuditQueryIdSchema.safeParse(queryId).success) throw new AuditQueryError(400)
  return `${ROOT}/${queryId}/records`
}

export function decodeAuditQueryCursor(queryId: string, top: number, skipToken?: string): Cursor {
  if (!skipToken) return { queryId, version: 'v1.0', top, skipToken: '' }
  if (!skipToken.startsWith('aq1.')) {
    if (!tokenSchema.safeParse(skipToken).success) throw new AuditQueryError(400)
    return { queryId, version: 'v1.0', top, skipToken }
  }
  try {
    const parsed = cursorSchema.safeParse(JSON.parse(Buffer.from(skipToken.slice(4), 'base64url').toString('utf8')))
    if (!parsed.success || parsed.data.queryId.toLowerCase() !== queryId.toLowerCase()) throw new AuditQueryError(400)
    return parsed.data
  } catch {
    throw new AuditQueryError(400)
  }
}

export function recordsRequestPath(cursor: Cursor): string {
  const params = new URLSearchParams({ $top: String(cursor.top) })
  if (cursor.skipToken) params.set('$skiptoken', cursor.skipToken)
  return `${recordsPath(cursor.queryId)}?${params}`
}

export function encodeAuditQueryContinuation(nextLink: unknown, queryId: string, top: number): string | null {
  if (nextLink === undefined || nextLink === null) return null
  if (typeof nextLink !== 'string' || !nextLink || nextLink.length > 24000) throw new AuditQueryError(502)
  try {
    const url = new URL(nextLink)
    const version = url.pathname.split('/')[1]
    if (url.origin !== GRAPH_ORIGIN || url.username || url.password || url.hash ||
      !['v1.0', 'beta'].includes(version) ||
      url.pathname.toLowerCase() !== `/${version}${recordsPath(queryId)}`.toLowerCase()) throw new AuditQueryError(502)
    const allowed = new Set(['$skiptoken', '$skipToken', '$top'])
    if ([...url.searchParams.keys()].some(key => !allowed.has(key)) ||
      url.searchParams.getAll('$top').length > 1 ||
      url.searchParams.getAll('$skiptoken').length + url.searchParams.getAll('$skipToken').length !== 1) throw new AuditQueryError(502)
    const parsed = cursorSchema.safeParse({
      queryId,
      version,
      skipToken: url.searchParams.get('$skiptoken') ?? url.searchParams.get('$skipToken'),
      top: url.searchParams.has('$top') ? Number(url.searchParams.get('$top')) : top,
    })
    if (!parsed.success) throw new AuditQueryError(502)
    return `aq1.${Buffer.from(JSON.stringify(parsed.data)).toString('base64url')}`
  } catch {
    throw new AuditQueryError(502)
  }
}

export async function requestAuditQuery(
  path: string,
  init: RequestInit,
  version: 'v1.0' | 'beta' = 'v1.0',
): Promise<unknown> {
  // The caller constructs paths, never forwards arbitrary continuation URLs.
  if (!/^\/security\/auditLog\/queries(?:\/[0-9a-f-]{36}(?:\/records(?:\?[^#]*)?)?)?$/i.test(path)) throw new AuditQueryError(400)
  const token = await getDelegatedGraphToken()
  const request = async (apiVersion: string) => {
    const response = await fetchGraphWithRetry(`${GRAPH_ORIGIN}/${apiVersion}${path}`, {
      ...init,
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      redirect: 'error',
      cache: 'no-store',
    }, {
      // A created search is not idempotent; only reads may be retried.
      maxAttempts: init.method === 'POST' ? 1 : 2,
      timeoutMs: 25000,
      maxResponseBytes: 8 * 1024 * 1024,
      label: 'audit-query',
    })
    return { response, text: await response.text() }
  }
  let result = await request(version)
  if (version === 'v1.0' && result.response.status === 400 && result.text.includes("segment 'auditLog'")) {
    result = await request('beta')
  }
  if (!result.response.ok) throw new AuditQueryError(result.response.status, result.response.headers.get('retry-after') ?? undefined)
  try {
    return JSON.parse(result.text) as unknown
  } catch {
    throw new AuditQueryError(502)
  }
}

const queryResponseSchema = z.object({
  id: AuditQueryIdSchema,
  status: z.string().min(1).max(64),
  displayName: z.string().optional(),
  filterStartDateTime: z.string().optional(),
  filterEndDateTime: z.string().optional(),
})

export function parseAuditQuery(value: unknown): AuditQuery {
  const wrapped = z.object({ value: queryResponseSchema }).safeParse(value)
  const parsed = queryResponseSchema.safeParse(wrapped.success ? wrapped.data.value : value)
  if (!parsed.success) throw new AuditQueryError(502)
  return parsed.data
}

export function parseAuditRecords(value: unknown): { value: AuditQueryRecord[]; nextLink?: unknown } {
  const parsed = z.object({
    value: z.array(z.record(z.string(), z.unknown())).max(1000),
    '@odata.nextLink': z.unknown().optional(),
  }).safeParse(value)
  if (!parsed.success) throw new AuditQueryError(502)
  return { value: parsed.data.value, nextLink: parsed.data['@odata.nextLink'] }
}
