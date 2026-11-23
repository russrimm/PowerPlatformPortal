import { verifyAuth, UNAUTHORIZED_RESPONSE } from '@/lib/api-auth'
import { AuditQueryIdSchema } from '@/lib/schemas/audit-query'
import { auditQueryJson, auditQueryErrorResponse, authorizeAuditQueryTenant, parseAuditQuery, requestAuditQuery } from '@/lib/auditQuery'

export async function GET(request: Request, context: { params: Promise<{ queryId: string }> }) {
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()
  try {
    const parsed = AuditQueryIdSchema.safeParse((await context.params).queryId)
    if (!parsed.success) return auditQueryJson({ error: 'Invalid query ID' }, 400)
    await authorizeAuditQueryTenant('portal.read', session, request)
    const query = parseAuditQuery(await requestAuditQuery(`/security/auditLog/queries/${parsed.data}`, { signal: request.signal }))
    return auditQueryJson(query)
  } catch (error) {
    return auditQueryErrorResponse(error, 'Unable to read audit query status.')
  }
}
