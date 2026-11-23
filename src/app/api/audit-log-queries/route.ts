import { NextRequest } from 'next/server'
import { verifyAuth, UNAUTHORIZED_RESPONSE, requirePermission, requireCsrf } from '@/lib/api-auth'
import { logSensitiveActionSuccess, logSensitiveActionFailure } from '@/lib/securityAudit'
import { AuditQueryCreateSchema } from '@/lib/schemas/audit-query'
import { auditQueryJson, auditQueryErrorResponse, authorizeAuditQueryTenant, parseAuditQuery, requestAuditQuery } from '@/lib/auditQuery'

export async function POST(request: NextRequest) {
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()
  const denied = requirePermission(session, 'portal.write')
  if (denied) return denied
  const csrfDenied = requireCsrf(request)
  if (csrfDenied) return csrfDenied

  const auditBase = { request, session, operation: 'audit-log-query.create', service: 'security', targetType: 'auditLogQuery' }
  let auditDetails: Record<string, unknown> = {}
  let tenantId: string | undefined
  try {
    const parsed = AuditQueryCreateSchema.safeParse(await request.json().catch(() => null))
    if (!parsed.success) return auditQueryJson({ error: 'Invalid audit query. Use valid ISO dates, a start before end, a range of at most 180 days, and supported filter fields.' }, 400)
    const tenant = await authorizeAuditQueryTenant('portal.write', session, request)
    tenantId = tenant.tenantId
    const payload = Object.fromEntries(Object.entries(parsed.data).filter(([, value]) => Array.isArray(value) ? value.length > 0 : value !== ''))
    payload.displayName ??= `Portal query ${new Date().toISOString()}`
    auditDetails = { payloadFields: Object.keys(payload).sort() }
    const query = parseAuditQuery(await requestAuditQuery('/security/auditLog/queries', {
      method: 'POST', body: JSON.stringify(payload), signal: request.signal,
    }))
    try {
      await logSensitiveActionSuccess({ ...auditBase, tenantId, targetId: query.id, details: auditDetails, requirePersistence: true })
    } catch (error) {
      // Graph has already created the job. Preserve its ID rather than invite a
      // duplicate POST when only local audit persistence failed.
      await auditQueryErrorResponse(error, 'Query created, but its audit record could not be persisted.')
      return auditQueryJson({ ...query, auditPersistenceFailed: true }, 201)
    }
    return auditQueryJson(query, 201)
  } catch (error) {
    try {
      await logSensitiveActionFailure({ ...auditBase, tenantId, error, details: auditDetails, requirePersistence: true })
    } catch (auditError) {
      await auditQueryErrorResponse(auditError, 'Unable to persist query failure audit.')
    }
    return auditQueryErrorResponse(error, 'Unable to create the audit query. Check access and try again.')
  }
}
