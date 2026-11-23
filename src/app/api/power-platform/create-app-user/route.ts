import type { NextRequest } from 'next/server'
import { verifyAuth, UNAUTHORIZED_RESPONSE, requirePermission } from '@/lib/api-auth'
import { getBapTokenForUser } from '@/lib/graphClient'
import { toClientError } from '@/lib/api-errors'
import { CreateApplicationUserSchema } from '@/lib/schemas/power-platform-admin'
import { logSensitiveActionFailure, logSensitiveActionSuccess } from '@/lib/securityAudit'
import { logger } from '@/lib/logger'

const AUDIT_SERVICE = 'Power Platform'
const AUDIT_TARGET_TYPE = 'dataverseApplicationUser'
const AUDIT_OPERATION = 'power-platform.dataverse.create-application-user'

export async function POST(request: NextRequest) {
  // Verify authentication
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()
  const denied = requirePermission(session, 'rbac.manage')
  if (denied) return denied

  try {
    // Parse request body
    const body = await request.json().catch(() => null)
    const parsedBody = CreateApplicationUserSchema.safeParse(body)
    const environmentId = body && typeof body === 'object' && typeof (body as { environmentId?: unknown }).environmentId === 'string'
      ? (body as { environmentId: string }).environmentId
      : undefined
    const servicePrincipalAppId = body && typeof body === 'object' && typeof (body as { servicePrincipalAppId?: unknown }).servicePrincipalAppId === 'string'
      ? (body as { servicePrincipalAppId: string }).servicePrincipalAppId
      : undefined

    if (!environmentId) {
      return Response.json({
        error: 'Environment ID is required',
        details: 'Please provide a valid environment ID'
      }, { status: 400 });
    }

    if (!servicePrincipalAppId) {
      return Response.json({
        error: 'Service Principal Application ID is required',
        details: 'Please provide the Application (Client) ID from your Azure AD App Registration'
      }, { status: 400 });
    }

    if (!parsedBody.success) {
      const invalidFields = new Set(parsedBody.error.issues.map(issue => issue.path[0]))
      if (invalidFields.has('servicePrincipalAppId')) {
        return Response.json({
          error: 'Invalid Application ID format',
          details: 'The Application (Client) ID must be a valid GUID'
        }, { status: 400 });
      }
      return Response.json({
        error: 'Invalid Environment ID format',
        details: 'Please provide a valid environment ID'
      }, { status: 400 });
    }
    const {
      environmentId: validatedEnvironmentId,
      servicePrincipalAppId: validatedServicePrincipalAppId,
    } = parsedBody.data

    // BAP uses the PowerApps Service delegated permission and evaluates the
    // signed-in user's Power Platform admin role.
    let accessToken
    try {
      accessToken = await getBapTokenForUser()
    } catch (tokenError) {
      const message = tokenError instanceof Error ? tokenError.message : String(tokenError)
      const needsConsent =
        (tokenError && typeof tokenError === 'object' && 'reason' in tokenError && tokenError.reason === 'consent_required') ||
        message.includes('AADSTS65001') ||
        message.toLowerCase().includes('has not consented')
      if (needsConsent) {
        return Response.json({
          error: 'Admin consent required for PowerApps Service',
          consentRequired: true,
          requiredScope: 'https://service.powerapps.com/.default',
        }, { status: 403 })
      }
      return toClientError(tokenError, {
        fallback: 'Failed to acquire BAP API token',
        status: 401,
        extra: { requiredScope: 'https://service.powerapps.com/.default' },
        logPrefix: 'Create App User API',
      })
    }
    
    // Call Power Platform Business Application Platform API to create app user
    const apiUrl = `https://api.bap.microsoft.com/providers/Microsoft.BusinessAppPlatform/scopes/admin/environments/${validatedEnvironmentId}/addAppUser?api-version=2020-10-01`;
    
    logger.debug('[Create App User API] Creating application user for environment:', validatedEnvironmentId);
    logger.debug('[Create App User API] Service Principal App ID:', validatedServicePrincipalAppId);
    
    const response = await fetch(apiUrl, {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${accessToken}`,
        'Accept': 'application/json',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        servicePrincipalAppId: validatedServicePrincipalAppId
      })
    });

    logger.debug('[Create App User API] Response status:', response.status);

    // Read response body
    const responseText = await response.text();
    let responseData;
    
    try {
      responseData = responseText ? JSON.parse(responseText) : {};
    } catch {
      console.error('[Create App User API] Failed to parse response:', responseText);
      responseData = { rawResponse: responseText };
    }

    if (!response.ok) {
      console.error('[Create App User API] Failed to create app user:', response.status, responseData);

      // One record covers every branch below: they differ only in the message
      // returned to the caller, not in what was attempted or whether it landed.
      await logSensitiveActionFailure({
        request,
        session,
        operation: AUDIT_OPERATION,
        service: AUDIT_SERVICE,
        targetType: AUDIT_TARGET_TYPE,
        targetId: validatedServicePrincipalAppId,
        error: { statusCode: response.status, message: responseText.slice(0, 400) },
        details: { environmentId: validatedEnvironmentId },
      })
      
      // Handle specific error cases.
      // The upstream Dataverse/BAP response body can carry environment URLs,
      // org IDs and other tenant-identifying detail, so it is logged server-side
      // rather than echoed back. Every branch below already sets `details`, and
      // the only caller reads `details || error || …`, so nothing is lost.
      console.error('[Create App User API] Upstream error response:', responseData)

      if (response.status === 401 || response.status === 403) {
        return Response.json({
          error: 'Access denied',
          details: 'You must be a Power Platform administrator to create application users. Please ensure you have the required permissions.',
          statusCode: response.status
        }, { status: response.status });
      }

      if (response.status === 404) {
        return Response.json({
          error: 'Environment not found',
          details: 'The specified environment does not exist or does not have a Dataverse database.',
          statusCode: response.status
        }, { status: 404 });
      }

      if (response.status === 400) {
        return Response.json({
          error: 'Bad request',
          details: 'The service principal may not exist in your tenant, or the request is invalid.',
          statusCode: response.status
        }, { status: 400 });
      }

      return Response.json({
        error: 'Failed to create application user',
        details: `API returned status ${response.status}`,
        statusCode: response.status
      }, { status: response.status });
    }

    logger.debug('[Create App User API] Application user created successfully');

    // Creating an application user gives a service principal a non-interactive
    // identity inside the environment's Dataverse database. It is the first half
    // of a standing machine grant, so it is recorded against the app id.
    await logSensitiveActionSuccess({
      request,
      session,
      operation: AUDIT_OPERATION,
      service: AUDIT_SERVICE,
      targetType: AUDIT_TARGET_TYPE,
      targetId: validatedServicePrincipalAppId,
      details: { environmentId: validatedEnvironmentId },
    })

    return Response.json({
      success: true,
      message: 'Application user created successfully',
      data: responseData
    }, { status: 200 });

  } catch (error) {
    console.error('[Create App User API] Unexpected error:', error);
    await logSensitiveActionFailure({
      request,
      session,
      operation: AUDIT_OPERATION,
      service: AUDIT_SERVICE,
      targetType: AUDIT_TARGET_TYPE,
      error,
    })
    return toClientError(error, { fallback: "Internal server error", status: 500 });
  }
}
