import { NextRequest, NextResponse } from 'next/server'

import {
  UNAUTHORIZED_RESPONSE,
  requireCsrf,
  requirePermission,
  reauthRequiredResponse,
  verifyAuth,
} from '@/lib/api-auth'
import { toClientError } from '@/lib/api-errors'
import { isDelegatedAuthRequiredError } from '@/lib/auth/errors'
import {
  DataverseApiError,
  createSecurityRole,
  findRoleByName,
  listSecurityRoles,
} from '@/lib/dataverse/securityRoles'
import { getUserDataverseToken } from '@/lib/dataverseDelegated'
import { CreateSecurityRoleSchema } from '@/lib/schemas/dataverseSecurityRoles'
import { logSensitiveActionFailure, logSensitiveActionSuccess } from '@/lib/securityAudit'
import { DATAVERSE_URL_ERROR, isValidDataverseUrl, normalizeDataverseUrl } from '@/lib/validators'

/**
 * GET /api/power-platform/dataverse/security-roles?instanceUrl=...
 *
 * Lists the root business unit security roles in a Dataverse environment.
 */
export async function GET(req: NextRequest) {
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()

  try {
    const instanceUrl = req.nextUrl.searchParams.get('instanceUrl')
    if (!instanceUrl || !isValidDataverseUrl(instanceUrl)) {
      return NextResponse.json({ error: DATAVERSE_URL_ERROR }, { status: 400 })
    }

    const normalized = normalizeDataverseUrl(instanceUrl) as string
    const token = await getUserDataverseToken(normalized)
    const roles = await listSecurityRoles(normalized, token)

    return NextResponse.json({ value: roles, count: roles.length })
  } catch (e) {
    if (isDelegatedAuthRequiredError(e)) return reauthRequiredResponse(e.reason, e.requiredScopes)
    if (e instanceof DataverseApiError) {
      return toClientError(e, { fallback: 'Failed to list security roles', status: e.status })
    }
    return toClientError(e, { fallback: 'Failed to list security roles', status: 500 })
  }
}

/**
 * POST /api/power-platform/dataverse/security-roles
 *
 * Creates an empty security role in the environment's root business unit.
 * Privileges are applied separately via the `/privileges` route.
 */
export async function POST(req: NextRequest) {
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()
  const denied = requirePermission(session, 'portal.write')
  if (denied) return denied
  const csrf = requireCsrf(req)
  if (csrf) return csrf

  // Hoisted so a failure record still names the role and environment that the
  // caller was attempting to change.
  let roleName: string | undefined
  let normalized: string | undefined

  try {
    const parsed = CreateSecurityRoleSchema.safeParse(await req.json())
    if (!parsed.success) {
      return NextResponse.json(
        { error: 'Invalid request', details: parsed.error.flatten().fieldErrors },
        { status: 400 },
      )
    }

    const { instanceUrl, name, description, businessUnitId, isInherited } = parsed.data
    roleName = name
    normalized = normalizeDataverseUrl(instanceUrl) as string
    const token = await getUserDataverseToken(normalized)

    const existing = await findRoleByName(normalized, token, name)
    if (existing) {
      return NextResponse.json(
        { error: `A security role named "${name}" already exists in this environment.` },
        { status: 409 },
      )
    }

    const roleId = await createSecurityRole(normalized, token, {
      name,
      description: description ?? null,
      businessUnitId: businessUnitId ?? null,
      isInherited,
    })

    await logSensitiveActionSuccess({
      request: req,
      session,
      operation: 'Create Dataverse security role',
      service: 'PowerPlatform',
      targetType: 'dataverse-security-role',
      targetId: roleId,
      details: { roleName: name, organizationUrl: normalized },
    })

    return NextResponse.json({ roleId, name, instanceUrl: normalized })
  } catch (e) {
    await logSensitiveActionFailure({
      request: req,
      session,
      operation: 'Create Dataverse security role',
      service: 'PowerPlatform',
      targetType: 'dataverse-security-role',
      targetId: roleName,
      error: e,
      details: { organizationUrl: normalized },
    })
    if (isDelegatedAuthRequiredError(e)) return reauthRequiredResponse(e.reason, e.requiredScopes)
    if (e instanceof DataverseApiError) {
      return toClientError(e, { fallback: 'Failed to create security role', status: e.status })
    }
    return toClientError(e, { fallback: 'Failed to create security role', status: 500 })
  }
}
