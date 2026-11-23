import type { NextRequest } from 'next/server'
// Power Platform Environment Variables Update API
// Updates or creates environment variable values in Dataverse
// POST /api/power-platform/environment-variables/update

import { getDataverseTokenForUser } from '@/lib/dataverseToken';
import { verifyAuth, UNAUTHORIZED_RESPONSE, requirePermission } from '@/lib/api-auth'
import { revalidateTag } from 'next/cache'
import { generateCacheKey } from '@/lib/cache'
import { toClientError } from '@/lib/api-errors'
import { logSensitiveActionSuccess, logSensitiveActionFailure } from '@/lib/securityAudit'
import { invalidBodyResponse } from '@/lib/invalidBodyResponse'
import { EnvironmentVariableUpdateBodySchema } from '@/lib/schemas/power-platform-writes'

export async function POST(req: NextRequest) {
  // Verify authentication
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()
  const denied = requirePermission(session, 'portal.write')
  if (denied) return denied

  // Hoisted so the catch block can still name the variable being written.
  let auditDetails: Record<string, unknown> = {}
  let auditTargetId: string | undefined

  try {
    const parsedBody = EnvironmentVariableUpdateBodySchema.safeParse(await req.json().catch(() => null))
    if (!parsedBody.success) return invalidBodyResponse(parsedBody.error)
    const { instanceUrl, definitionId, value, valueId } = parsedBody.data
    const normalizedInstanceUrl = instanceUrl ? instanceUrl.replace(/\/$/, '').toLowerCase() : ''
    const instanceTag = generateCacheKey('pp-env-vars-instance', { instanceUrl: normalizedInstanceUrl })

    // An environment variable value routinely holds a connection string or API
    // key, so its length is recorded but never its content.
    auditTargetId = String(definitionId)
    auditDetails = {
      instanceHost: new URL(instanceUrl).host,
      definitionId: String(definitionId),
      valueId: valueId ? String(valueId) : undefined,
      valueLength: String(value).length,
    }

    const token = await getDataverseTokenForUser(instanceUrl);
    if (!token) {
      return Response.json({ error: 'Failed to acquire Dataverse token' }, { status: 401 });
    }

    const baseUrl = `${instanceUrl.replace(/\/$/, '')}/api/data/v9.2`;
    const headers = {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      Accept: 'application/json',
      'OData-Version': '4.0',
      'OData-MaxVersion': '4.0',
    };

    // If valueId exists, update the existing value
    if (valueId) {
      const updateUrl = `${baseUrl}/environmentvariablevalues(${valueId})`;
      const updateBody = {
        value: String(value)
      };

      const updateRes = await fetch(updateUrl, {
        method: 'PATCH',
        headers,
        body: JSON.stringify(updateBody)
      });

      if (!updateRes.ok) {
        const error = await updateRes.text();
        console.error('Failed to update environment variable value:', error);
        await logSensitiveActionFailure({
          request: req,
          session,
          operation: 'powerplatform.environmentVariable.update',
          service: 'power-platform',
          targetType: 'environment_variable',
          targetId: auditTargetId,
          error: new Error(`Upstream returned ${updateRes.status}`),
          details: { ...auditDetails, upstreamStatus: updateRes.status },
        })
        return Response.json({ 
          error: 'Failed to update environment variable value',
          status: updateRes.status,
          details: error
        }, { status: updateRes.status });
      }

      revalidateTag('environment-variables', 'max')
      revalidateTag('dataverse', 'max')
      revalidateTag(instanceTag, 'max')

      await logSensitiveActionSuccess({
        request: req,
        session,
        operation: 'powerplatform.environmentVariable.update',
        service: 'power-platform',
        targetType: 'environment_variable',
        targetId: auditTargetId,
        details: auditDetails,
      })

      return Response.json({ 
        success: true, 
        message: 'Environment variable value updated successfully',
        updated: true
      });
    } 
    // Otherwise, create a new value
    else {
      const createUrl = `${baseUrl}/environmentvariablevalues`;
      const createBody = {
        value: String(value),
        'EnvironmentVariableDefinitionId@odata.bind': `/environmentvariabledefinitions(${definitionId})`
      };

      const createRes = await fetch(createUrl, {
        method: 'POST',
        headers,
        body: JSON.stringify(createBody)
      });

      if (!createRes.ok) {
        const error = await createRes.text();
        console.error('Failed to create environment variable value:', error);
        await logSensitiveActionFailure({
          request: req,
          session,
          operation: 'powerplatform.environmentVariable.create',
          service: 'power-platform',
          targetType: 'environment_variable',
          targetId: auditTargetId,
          error: new Error(`Upstream returned ${createRes.status}`),
          details: { ...auditDetails, upstreamStatus: createRes.status },
        })
        return Response.json({ 
          error: 'Failed to create environment variable value',
          status: createRes.status,
          details: error
        }, { status: createRes.status });
      }

      revalidateTag('environment-variables', 'max')
      revalidateTag('dataverse', 'max')
      revalidateTag(instanceTag, 'max')

      const created = await createRes.json();

      await logSensitiveActionSuccess({
        request: req,
        session,
        operation: 'powerplatform.environmentVariable.create',
        service: 'power-platform',
        targetType: 'environment_variable',
        targetId: auditTargetId,
        details: { ...auditDetails, createdId: created?.environmentvariablevalueid },
      })

      return Response.json({ 
        success: true, 
        message: 'Environment variable value created successfully',
        created: true,
        valueId: created.environmentvariablevalueid
      });
    }

  } catch (e) {
    console.error('Environment variables update route error:', e);
    // A throw before the ids were validated never reached Dataverse.
    if (auditTargetId) {
      await logSensitiveActionFailure({
        request: req,
        session,
        operation: 'powerplatform.environmentVariable.update',
        service: 'power-platform',
        targetType: 'environment_variable',
        targetId: auditTargetId,
        error: e,
        details: auditDetails,
      })
    }
    return toClientError(e, { fallback: 'Request failed', status: 500 });
  }
}
