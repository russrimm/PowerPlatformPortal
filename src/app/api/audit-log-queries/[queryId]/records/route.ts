import { verifyAuth, UNAUTHORIZED_RESPONSE } from '@/lib/api-auth'
import { saveAuditLogBatch } from '@/lib/dal/auditLogs'
import { AuditQueryIdSchema, AuditQueryPageSchema } from '@/lib/schemas/audit-query'
import {
  auditQueryJson, auditQueryErrorResponse, authorizeAuditQueryTenant,
  decodeAuditQueryCursor, encodeAuditQueryContinuation, parseAuditRecords, recordsRequestPath, requestAuditQuery,
} from '@/lib/auditQuery'

export async function GET(request: Request, context: { params: Promise<{ queryId: string }> }) {
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()
  try {
    const id = AuditQueryIdSchema.safeParse((await context.params).queryId)
    const { searchParams } = new URL(request.url)
    const parameters = Object.fromEntries(searchParams)
    delete parameters.tenant
    if (parameters.$skiptoken && !parameters.skipToken) {
      parameters.skipToken = parameters.$skiptoken
      delete parameters.$skiptoken
    }
    const page = AuditQueryPageSchema.safeParse(parameters)
    if (!id.success || !page.success || [...searchParams.keys()].some(key => searchParams.getAll(key).length > 1)) {
      return auditQueryJson({ error: 'Invalid query ID or pagination parameters' }, 400)
    }
    const cursor = decodeAuditQueryCursor(id.data, page.data.top, page.data.skipToken)
    const tenant = await authorizeAuditQueryTenant('portal.write', session, request)
    const data = parseAuditRecords(await requestAuditQuery(recordsRequestPath(cursor), { signal: request.signal }, cursor.version))
    const nextSkipToken = encodeAuditQueryContinuation(data.nextLink, id.data, cursor.top)
    const asString = (value: unknown): string | undefined => typeof value === 'string' ? value : undefined
    const records = data.value.map(record => ({
      id: asString(record.id),
      recordId: asString(record.recordId),
      activityDateTime: asString(record.activityDateTime) ?? asString(record.createdDateTime),
      operation: asString(record.operation) ?? asString(record.activityDisplayName) ?? asString(record.operationName),
      service: asString(record.service) ?? asString(record.workload) ?? asString(record.loggedByService),
      userId: asString(record.userId),
      userPrincipalName: asString(record.userPrincipalName),
      category: asString(record.category),
      resultStatus: asString(record.resultStatus) ?? asString(record.result),
      raw: record,
    }))
    let storagePersisted = true
    try {
      if (records.length) {
        const saved = await saveAuditLogBatch({ queryId: id.data, source: 'graph', records }, tenant)
        storagePersisted = saved.ok && saved.failed === 0 && saved.saved === records.length
      }
    } catch (error) {
      storagePersisted = false
      await auditQueryErrorResponse(error, 'Direct audit records could not be saved locally.')
    }
    const dates = records.map(record => Date.parse(record.activityDateTime ?? '')).filter(Number.isFinite)
    // Legacy callers extract $skiptoken from an absolute nextLink. Return only a
    // portal-owned URL carrying our bounded cursor, never the upstream URL.
    const nextLink = nextSkipToken
      ? `${new URL(request.url).origin}/api/audit-log-queries/${id.data}/records?$skiptoken=${encodeURIComponent(nextSkipToken)}&tenant=${encodeURIComponent(tenant.tenantId)}`
      : undefined
    return auditQueryJson({
      value: data.value,
      ...(nextLink ? { '@odata.nextLink': nextLink } : {}),
      nextSkipToken,
      hasMore: nextSkipToken !== null,
      complete: nextSkipToken === null,
      pagesFetched: 1,
      fetchedAt: new Date().toISOString(),
      latestEventDateTime: dates.length ? new Date(Math.max(...dates)).toISOString() : null,
      storagePersisted,
    })
  } catch (error) {
    return auditQueryErrorResponse(error, 'Unable to read audit query records.')
  }
}
