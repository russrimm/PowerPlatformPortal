import { getUserDataverseToken } from '@/lib/dataverseDelegated'
import { withRouteTemplate } from '@/lib/routeTemplate'
import { DataversePublishXmlSchema } from '@/lib/schemas/dataverseSolutions'
import { logSensitiveAction } from '@/lib/securityAudit'

/**
 * POST /api/power-platform/dataverse/solutions/publish-xml
 *
 * Publishes specific components via PublishXml.
 *
 * Body (JSON):
 * - instanceUrl: string (required)
 * - parameterXml: string (required) — XML string specifying components to publish
 *   e.g. "<importexportxml><entities><entity>account</entity></entities></importexportxml>"
 */
export const POST = withRouteTemplate(async ({ request, session }) => {
  try {
    const parsed = DataversePublishXmlSchema.safeParse(await request.json())
    if (!parsed.success) {
      return Response.json({ error: 'Invalid publish XML request', issues: parsed.error.issues }, { status: 400 })
    }

    const { instanceUrl, parameterXml } = parsed.data
    const accessToken = await getUserDataverseToken(instanceUrl)
    const base = instanceUrl.replace(/\/$/, '')

    const publishRes = await fetch(`${base}/api/data/v9.2/PublishXml`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
        Accept: 'application/json',
        'OData-MaxVersion': '4.0',
        'OData-Version': '4.0',
      },
      body: JSON.stringify({ ParameterXml: parameterXml }),
    })

    if (!publishRes.ok) {
      await logSensitiveAction({
        request,
        session,
        operation: 'dataverse.solution.publish-xml',
        service: 'power-platform',
        resultStatus: 'failure',
        targetType: 'dataverse-environment',
        targetId: new URL(instanceUrl).hostname,
        details: { action: 'PublishXml', upstreamStatus: publishRes.status },
      })
      return Response.json({ error: 'Failed to publish components' }, { status: publishRes.status })
    }

    await logSensitiveAction({
      request,
      session,
      operation: 'dataverse.solution.publish-xml',
      service: 'power-platform',
      resultStatus: 'success',
      targetType: 'dataverse-environment',
      targetId: new URL(instanceUrl).hostname,
      details: { action: 'PublishXml', upstreamStatus: publishRes.status },
    })
    return Response.json({ instanceUrl, message: 'Components published successfully' })
  } catch (error) {
    console.error(
      '[Publish XML] Request failed:',
      error instanceof Error ? error.name : typeof error,
    )
    throw error
  }
}, {
  permission: 'portal.write',
  requireCsrf: true,
  errorMessage: 'Failed to publish components',
})
