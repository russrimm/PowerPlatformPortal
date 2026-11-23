import { NextRequest, NextResponse } from 'next/server'
import { getServerTokens } from '@/lib/getServerToken'
import { getDataverseDelegatedToken } from '@/lib/dataverseToken'
import { verifyAuth, UNAUTHORIZED_RESPONSE, requirePermission } from '@/lib/api-auth'
import { normalizeDataverseUrl } from '@/lib/validators'
import { toClientError } from '@/lib/api-errors'
import { GrantSpnAccessSchema } from '@/lib/schemas/power-platform-admin'
import { logSensitiveActionFailure, logSensitiveActionSuccess } from '@/lib/securityAudit'
import { logger } from '@/lib/logger'

const AUDIT_SERVICE = 'Power Platform'
const AUDIT_TARGET_TYPE = 'dataverseApplicationUser'

/**
 * POST /api/power-platform/grant-spn-access
 * Grants a service principal System Administrator access to a Dataverse environment
 * 
 * Process:
 * 1. Creates an application user (S2S account) for the service principal
 * 2. Assigns the System Administrator security role
 * 
 * Requires: User must have Power Platform Administrator role (delegated context)
 */
export async function POST(request: NextRequest) {
  // Verify authentication
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()

  const denied = requirePermission(session, 'portal.write')
  if (denied) return denied

  try {
    const body: unknown = await request.json().catch(() => null)
    if (!body || typeof body !== 'object') {
      return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 })
    }

    const parsedBody = GrantSpnAccessSchema.safeParse(body)
    const rawDataverseUrl = typeof (body as { dataverseUrl?: unknown }).dataverseUrl === 'string'
      ? (body as { dataverseUrl: string }).dataverseUrl
      : undefined
    const rawApplicationId = typeof (body as { applicationId?: unknown }).applicationId === 'string'
      ? (body as { applicationId: string }).applicationId
      : undefined

    if (!rawDataverseUrl || !rawApplicationId) {
      return NextResponse.json(
        { error: 'dataverseUrl and applicationId are required' },
        { status: 400 }
      )
    }

    if (!parsedBody.success) {
      const invalidFields = new Set(parsedBody.error.issues.map(issue => issue.path[0]))
      if (invalidFields.has('dataverseUrl')) {
        return NextResponse.json(
          { error: 'Invalid dataverseUrl. Expected https://<org>.crm[N].dynamics.com' },
          { status: 400 }
        )
      }
      return NextResponse.json(
        { error: 'Invalid applicationId (must be a GUID)' },
        { status: 400 }
      )
    }
    const dataverseUrl = normalizeDataverseUrl(parsedBody.data.dataverseUrl)
    if (!dataverseUrl) {
      return NextResponse.json(
        { error: 'Invalid dataverseUrl. Expected https://<org>.crm[N].dynamics.com' },
        { status: 400 }
      )
    }
    const { applicationId } = parsedBody.data

    const { accessToken, idToken, refreshToken } = await getServerTokens()
    if (!accessToken) {
      return NextResponse.json(
        { error: 'Unauthorized', message: 'No access token available. Please sign in again.' },
        { status: 401 }
      )
    }
    const dataverseToken = await getDataverseDelegatedToken({
      userAccessToken: accessToken,
      userIdToken: idToken ?? undefined,
      refreshToken: refreshToken ?? undefined,
      dataverseUrl,
    })

    if (!dataverseToken) {
      return NextResponse.json(
        { 
          error: 'Failed to acquire Dataverse token',
          message: 'Unable to get delegated access to Dataverse. You may need Power Platform Administrator permissions or your session may have expired.'
        },
        { status: 401 }
      )
    }

    const apiUrl = `${dataverseUrl}/api/data/v9.2`

    // Every early return below is a failed privileged grant, and each one
    // returns rather than throwing, so the outer catch would never see them.
    const auditBase = {
      request,
      session,
      operation: 'power-platform.dataverse.grant-spn-system-administrator',
      service: AUDIT_SERVICE,
      targetType: AUDIT_TARGET_TYPE,
      targetId: applicationId,
    } as const
    const auditFailure = (error: unknown, applicationUserId?: string | null) =>
      logSensitiveActionFailure({
        ...auditBase,
        error,
        details: { organizationUrl: dataverseUrl, applicationUserId: applicationUserId ?? undefined },
      })

    const headers = {
      'Authorization': `Bearer ${dataverseToken}`,
      'Content-Type': 'application/json',
      'Accept': 'application/json',
      'OData-MaxVersion': '4.0',
      'OData-Version': '4.0',
    }

    // Step 1: Check if application user already exists
    logger.debug(`[Grant SPN Access] Checking for existing application user with app ID ${applicationId}`)
    const checkResponse = await fetch(
      `${apiUrl}/systemusers?$filter=applicationid eq ${applicationId}&$select=systemuserid,fullname,isdisabled`,
      { headers }
    )

    let applicationUserId: string | null = null

    if (checkResponse.ok) {
      const checkData = await checkResponse.json()
      if (checkData.value && checkData.value.length > 0) {
        applicationUserId = checkData.value[0].systemuserid
        logger.debug(`[Grant SPN Access] Found existing application user: ${applicationUserId}`)
        
        // If disabled, enable it
        if (checkData.value[0].isdisabled) {
          logger.debug(`[Grant SPN Access] Enabling disabled application user`)
          await fetch(`${apiUrl}/systemusers(${applicationUserId})`, {
            method: 'PATCH',
            headers,
            body: JSON.stringify({ isdisabled: false })
          })
        }
      }
    }

    // Step 2: Create application user if it doesn't exist
    if (!applicationUserId) {
      logger.debug(`[Grant SPN Access] Creating new application user`)
      const createUserPayload = {
        applicationid: applicationId,
        businessunitid: null, // Will use root business unit
        // Note: fullname and other fields are optional and will be populated from Azure AD
      }

      const createResponse = await fetch(`${apiUrl}/systemusers`, {
        method: 'POST',
        headers,
        body: JSON.stringify(createUserPayload),
      })

      if (!createResponse.ok) {
        const errorText = await createResponse.text()
        console.error('[Grant SPN Access] Failed to create application user:', errorText)
        await auditFailure({ statusCode: createResponse.status, message: errorText.slice(0, 400) })
        return NextResponse.json(
          {
            error: 'Failed to create application user',
            details: errorText,
            status: createResponse.status,
          },
          { status: createResponse.status }
        )
      }

      // Get the created user ID from response header
      const locationHeader = createResponse.headers.get('OData-EntityId')
      if (locationHeader) {
        const match = locationHeader.match(/systemusers\(([^)]+)\)/)
        if (match) {
          applicationUserId = match[1]
        }
      }

      if (!applicationUserId) {
        // Fallback: query for the user we just created
        const retryCheck = await fetch(
          `${apiUrl}/systemusers?$filter=applicationid eq ${applicationId}&$select=systemuserid`,
          { headers }
        )
        if (retryCheck.ok) {
          const retryData = await retryCheck.json()
          if (retryData.value && retryData.value.length > 0) {
            applicationUserId = retryData.value[0].systemuserid
          }
        }
      }

      if (!applicationUserId) {
        await auditFailure({
          statusCode: 500,
          message: 'Application user was created but its id could not be resolved',
        })
        return NextResponse.json(
          { error: 'Failed to retrieve created application user ID' },
          { status: 500 }
        )
      }

      logger.debug(`[Grant SPN Access] Created application user: ${applicationUserId}`)
    }

    // Step 3: Get System Administrator role ID
    logger.debug(`[Grant SPN Access] Looking up System Administrator role`)
    const roleResponse = await fetch(
      `${apiUrl}/roles?$filter=name eq 'System Administrator'&$select=roleid,name`,
      { headers }
    )

    if (!roleResponse.ok) {
      const errorText = await roleResponse.text()
      console.error('[Grant SPN Access] Failed to query roles:', errorText)
      await auditFailure(
        { statusCode: roleResponse.status, message: errorText.slice(0, 400) },
        applicationUserId
      )
      return NextResponse.json(
        {
          error: 'Failed to query System Administrator role',
          details: errorText,
        },
        { status: roleResponse.status }
      )
    }

    const roleData = await roleResponse.json()
    if (!roleData.value || roleData.value.length === 0) {
      await auditFailure(
        { statusCode: 404, message: 'System Administrator role not found in this environment' },
        applicationUserId
      )
      return NextResponse.json(
        { error: 'System Administrator role not found in this environment' },
        { status: 404 }
      )
    }

    const systemAdminRoleId = roleData.value[0].roleid
    logger.debug(`[Grant SPN Access] Found System Administrator role: ${systemAdminRoleId}`)

    // Step 4: Check if role is already assigned
    const existingRoleResponse = await fetch(
      `${apiUrl}/systemusers(${applicationUserId})/systemuserroles_association?$select=roleid`,
      { headers }
    )

    let roleAlreadyAssigned = false
    if (existingRoleResponse.ok) {
      const existingRoles = await existingRoleResponse.json() as { value?: Array<{ roleid?: unknown }> }
      roleAlreadyAssigned = existingRoles.value?.some((role) => role.roleid === systemAdminRoleId) ?? false
    }

    // Step 5: Assign System Administrator role to application user
    if (roleAlreadyAssigned) {
      logger.debug(`[Grant SPN Access] System Administrator role already assigned`)
    } else {
      logger.debug(`[Grant SPN Access] Assigning System Administrator role`)
      const assignRoleResponse = await fetch(
        `${apiUrl}/systemusers(${applicationUserId})/systemuserroles_association/$ref`,
        {
          method: 'POST',
          headers,
          body: JSON.stringify({
            '@odata.id': `${apiUrl}/roles(${systemAdminRoleId})`
          }),
        }
      )

      if (!assignRoleResponse.ok) {
        const errorText = await assignRoleResponse.text()
        console.error('[Grant SPN Access] Failed to assign role:', errorText)
        
        // Check if it's already assigned (204 or 400 with "already exists" message)
        if (assignRoleResponse.status === 400 && errorText.includes('already exists')) {
          logger.debug('[Grant SPN Access] Role was already assigned (concurrent operation)')
        } else {
          await auditFailure(
            { statusCode: assignRoleResponse.status, message: errorText.slice(0, 400) },
            applicationUserId
          )
          return NextResponse.json(
            {
              error: 'Failed to assign System Administrator role',
              details: errorText,
              status: assignRoleResponse.status,
            },
            { status: assignRoleResponse.status }
          )
        }
      } else {
        logger.debug(`[Grant SPN Access] Successfully assigned System Administrator role`)
      }
    }

    // Granting a service principal System Administrator on a Dataverse
    // environment is a standing, non-interactive grant of full control. The
    // record names the application, the resulting application user and the
    // environment so the grant can be traced back and revoked.
    await logSensitiveActionSuccess({
      ...auditBase,
      details: {
        organizationUrl: dataverseUrl,
        applicationUserId,
        roleName: 'System Administrator',
      },
    })

    return NextResponse.json({
      success: true,
      message: 'Service principal granted System Administrator access',
      applicationUserId,
      applicationId,
    })

  } catch (error) {
    console.error('[Grant SPN Access] Error:', error)
    await logSensitiveActionFailure({
      request,
      session,
      operation: 'power-platform.dataverse.grant-spn-system-administrator',
      service: AUDIT_SERVICE,
      targetType: AUDIT_TARGET_TYPE,
      error,
    })
    return toClientError(error, { fallback: "Internal server error", status: 500 })
  }
}
