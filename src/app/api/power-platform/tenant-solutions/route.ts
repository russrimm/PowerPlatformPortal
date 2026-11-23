import { NextRequest, NextResponse } from 'next/server'
import { verifyAuth, UNAUTHORIZED_RESPONSE, requireCsrf } from '@/lib/api-auth'
import { authorizeTenant } from '@/lib/dal/authorized-tenant'
import { toClientError } from '@/lib/api-errors'
import { logSensitiveAction } from '@/lib/securityAudit'
import { logger } from '@/lib/logger'
import { readBoundedJson } from '@/lib/http/boundedJson'
import { TenantSolutionsQuerySchema, TenantSolutionActionSchema } from '@/lib/schemas/tenantSolutions'
import { readTenantSolutionInventory, readTenantSolutionOperation, runTenantSolutionAction, UnconfirmedSolutionActionError } from '@/lib/tenants/solutions'

const headers = { 'Cache-Control': 'private, no-store' }

export async function GET(request: NextRequest) {
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()
  const params = request.nextUrl.searchParams
  const parsed = TenantSolutionsQuerySchema.safeParse(Object.fromEntries(params))
  if (!parsed.success || [...params.keys()].some(key => params.getAll(key).length !== 1)) {
    return NextResponse.json({ error: 'Invalid tenant solution query.' }, { status: 400, headers })
  }
  try {
    const { tenantId, environmentId, operationId } = parsed.data
    if (operationId && environmentId) {
      const result = await readTenantSolutionOperation({ tenantId, environmentId }, operationId)
      let auditRecorded = true
      if (result.complete) {
        try {
          await logSensitiveAction({
            request, session, tenantId, operation: 'dataverse.solution.cross-tenant.operation.completed',
            service: 'power-platform', targetType: 'environment', targetId: environmentId,
            resultStatus: result.succeeded ? 'success' : 'failure', requirePersistence: true,
            details: { correlationId: operationId, action: 'system-job.completed' },
          })
        } catch {
          auditRecorded = false
          logger.error('[Tenant solutions] Completed operation status audit could not be persisted.')
        }
      }
      return NextResponse.json({ ...result, auditRecorded }, { headers })
    }
    const result = await readTenantSolutionInventory(parsed.data)
    return NextResponse.json(result, { headers })
  } catch (error) {
    return toClientError(error, { fallback: 'Unable to read solutions in the selected scope.', logPrefix: '[Tenant solutions]' })
  }
}

export async function POST(request: NextRequest) {
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()
  const csrf = requireCsrf(request)
  if (csrf) return csrf
  try {
    const body = await readBoundedJson(request, 14_000_000, {
      status: 400,
      createError: (_reason, status) => Object.assign(new Error('Invalid or oversized migration body.'), { status }),
    })
    const parsed = TenantSolutionActionSchema.safeParse(body)
    if (!parsed.success) return NextResponse.json({ error: 'Invalid solution migration request.' }, { status: 400, headers })
    const input = parsed.data
    await authorizeTenant('portal.write', input.scope.tenantId)
    if (input.action === 'import') await authorizeTenant('portal.write', input.source.tenantId)
    const audit = {
      request, session, operation: `dataverse.solution.cross-tenant.${input.action}`,
      tenantId: input.scope.tenantId,
      service: 'power-platform' as const, targetType: 'environment',
      targetId: input.scope.environmentId,
      details: {
        tenantId: input.scope.tenantId, action: `${input.action}.attempted`,
        ...(input.action === 'import' ? {
          sourceTenantId: input.source.tenantId, sourceEnvironmentId: input.source.environmentId,
          resourceId: input.importJobId, solutionName: input.solutionName, solutionVersion: input.version,
        } : input.action === 'export' ? { resourceId: input.solutionId, solutionVersion: input.version }
          : { resourceId: input.exportJobId }),
      },
    }
    // Persist the attempt before dispatch. A failed result audit must not erase a known acceptance.
    await logSensitiveAction({ ...audit, resultStatus: 'requested', requirePersistence: true })
    let result: Awaited<ReturnType<typeof runTenantSolutionAction>>
    try {
      result = await runTenantSolutionAction(input)
    } catch (error) {
      try {
        await logSensitiveAction({
          ...audit, resultStatus: error instanceof UnconfirmedSolutionActionError ? 'unknown' : 'failure', requirePersistence: true,
          details: { ...audit.details, action: `${input.action}.not-confirmed` },
        })
      } catch {
        logger.error('[Tenant solutions] Unconfirmed action result audit could not be persisted.')
      }
      throw error
    }
    let auditRecorded = true
    try {
      await logSensitiveAction({
        ...audit, resultStatus: input.action === 'download' ? 'success' : 'accepted', requirePersistence: true,
        details: {
          ...audit.details, action: `${input.action}.accepted`,
          ...('AsyncOperationId' in result ? { correlationId: result.AsyncOperationId } : {}),
        },
      })
    } catch {
      auditRecorded = false
      logger.error('[Tenant solutions] Accepted action result audit could not be persisted.')
    }
    return NextResponse.json({ ...result, auditRecorded }, { status: input.action === 'download' ? 200 : 202, headers })
  } catch (error) {
    return toClientError(error, {
      fallback: 'The solution migration request failed. Review access, package identity, and destination inventory.',
      logPrefix: '[Tenant solutions]', extra: { outcomeUnknown: error instanceof UnconfirmedSolutionActionError },
    })
  }
}
