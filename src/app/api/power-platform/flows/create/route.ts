import { toClientError } from '@/lib/api-errors'
import { createErrorResponse, UNAUTHORIZED_RESPONSE, verifyAuth, requirePermission } from '@/lib/api-auth'
import { getServerTokens } from '@/lib/getServerToken'
import { getDataverseDelegatedToken } from '@/lib/ppToken'
import { getEnvironmentInstanceUrl, normalizeDataverseWebApiBase } from '@/lib/powerPlatformDesktopFlows'
import { NextRequest, NextResponse } from 'next/server'
import { logSensitiveActionSuccess, logSensitiveActionFailure } from '@/lib/securityAudit'
import { z } from 'zod'

const CreateFlowSchema = z.object({
  environmentId: z.string().min(1),
  name: z.string().min(1).max(255).optional(),
  description: z.string().min(1).max(4000).optional(),
})

function basicSameOriginCheck(request: NextRequest) {
  const origin = request.headers.get('origin')
  if (!origin) return null

  try {
    const requestOrigin = new URL(request.url).origin
    if (origin !== requestOrigin) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
    }
  } catch {
    // If URL parsing fails, do not block by default.
  }

  return null
}

function buildClientDataExample() {
  return {
    properties: {
      connectionReferences: {
        shared_commondataserviceforapps: {
          runtimeSource: 'embedded',
          connection: {},
          api: {
            name: 'shared_commondataserviceforapps',
          },
        },
      },
      definition: {
        $schema:
          'https://schema.management.azure.com/providers/Microsoft.Logic/schemas/2016-06-01/workflowdefinition.json#',
        contentVersion: '1.0.0.0',
        parameters: {
          $connections: { defaultValue: {}, type: 'Object' },
          $authentication: { defaultValue: {}, type: 'SecureObject' },
        },
        triggers: {
          manual: {
            metadata: {},
            type: 'Request',
            kind: 'Button',
            inputs: {
              schema: { type: 'object', properties: {}, required: [] },
            },
          },
        },
        actions: {
          List_rows: {
            runAfter: {},
            metadata: {},
            type: 'OpenApiConnection',
            inputs: {
              host: {
                apiId: '/providers/Microsoft.PowerApps/apis/shared_commondataserviceforapps',
                connectionName: 'shared_commondataserviceforapps',
                operationId: 'ListRecords',
              },
              parameters: {
                entityName: 'accounts',
                $select: 'name',
                $top: 1,
              },
              authentication: "@parameters('$authentication')",
            },
          },
        },
      },
    },
    schemaVersion: '1.0.0.0',
  }
}

function extractWorkflowId(entityId: string | null) {
  if (!entityId) return null
  const match = entityId.match(/workflows\(([^)]+)\)/i)
  return match ? match[1] : null
}

export async function POST(req: NextRequest) {
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()

  const denied = requirePermission(session, 'portal.write')
  if (denied) return denied

  const originCheck = basicSameOriginCheck(req)
  if (originCheck) return originCheck

  // Hoisted so the catch block can still name the target environment.
  let auditDetails: Record<string, unknown> = {}
  let auditTargetId: string | undefined

  try {
    const body = await req.json()
    const parsed = CreateFlowSchema.safeParse(body)
    if (!parsed.success) {
      return NextResponse.json(
        { error: 'Invalid request body', details: parsed.error.flatten() },
        { status: 400 }
      )
    }

    const { environmentId, name, description } = parsed.data
    const instanceUrl = await getEnvironmentInstanceUrl(environmentId)
    if (!instanceUrl) {
      return NextResponse.json(
        {
          error: 'This environment does not have a Dataverse instance URL available',
          details:
            'Cloud flows are stored in Dataverse. Ensure this environment has Dataverse provisioned and that linkedEnvironmentMetadata.instanceUrl is available.',
        },
        { status: 400 }
      )
    }

    const webApiBase = normalizeDataverseWebApiBase(instanceUrl)

    // The flow name is caller-supplied free text, so it is not recorded; the
    // environment and Dataverse host identify what was written.
    auditTargetId = environmentId
    auditDetails = {
      environmentId,
      instanceHost: new URL(webApiBase).host,
      hasDescription: Boolean(description),
    }

    const { accessToken: userAccessToken, idToken: userIdToken, refreshToken } = await getServerTokens()

    if (!userAccessToken && !userIdToken && !refreshToken) {
      return NextResponse.json(
        { error: 'No user token available. Please sign out and sign in again.' },
        { status: 401 }
      )
    }

    const dataverseToken = await getDataverseDelegatedToken({
      userAccessToken,
      userIdToken,
      refreshToken,
      instanceUrl: webApiBase,
    })

    const clientData = buildClientDataExample()
    const payload = {
      category: 5,
      name: name || 'Sample flow name',
      type: 1,
      description: description || 'This flow reads some data from Dataverse.',
      primaryentity: 'none',
      clientdata: JSON.stringify(clientData),
    }

    const response = await fetch(`${webApiBase}/api/data/v9.2/workflows`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${dataverseToken}`,
        Accept: 'application/json',
        'Content-Type': 'application/json',
        'OData-MaxVersion': '4.0',
        'OData-Version': '4.0',
      },
      body: JSON.stringify(payload),
    })

    if (!response.ok) {
      const text = await response.text()
      await logSensitiveActionFailure({
        request: req,
        session,
        operation: 'powerplatform.flow.create',
        service: 'power-platform',
        targetType: 'flow',
        targetId: auditTargetId,
        error: new Error(`Upstream returned ${response.status}`),
        details: { ...auditDetails, upstreamStatus: response.status },
      })
      return createErrorResponse('Failed to create cloud flow', response.status, {
        upstream: text,
      })
    }

    const entityId = response.headers.get('odata-entityid') || response.headers.get('OData-EntityId')
    const workflowId = extractWorkflowId(entityId)

    await logSensitiveActionSuccess({
      request: req,
      session,
      operation: 'powerplatform.flow.create',
      service: 'power-platform',
      targetType: 'flow',
      targetId: workflowId || auditTargetId,
      details: { ...auditDetails, createdId: workflowId },
    })

    return NextResponse.json({
      success: true,
      entityId,
      workflowId,
    })
  } catch (error) {
    // A throw before the environment resolved never reached Dataverse.
    if (auditTargetId) {
      await logSensitiveActionFailure({
        request: req,
        session,
        operation: 'powerplatform.flow.create',
        service: 'power-platform',
        targetType: 'flow',
        targetId: auditTargetId,
        error,
        details: auditDetails,
      })
    }
    return toClientError(error, { fallback: 'Unexpected error creating cloud flow', status: 500 })
  }
}
