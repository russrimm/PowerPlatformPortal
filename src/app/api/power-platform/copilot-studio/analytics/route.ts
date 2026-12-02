import { NextResponse } from 'next/server'
import { isDelegatedAuthRequiredError } from '@/lib/auth/errors'
import { cache5min, scopeCacheKey } from '@/lib/cache'
import { getUserDataverseToken } from '@/lib/dataverseDelegated'
import { deriveAnalytics, getRecommendations } from '@/lib/power-platform/agentAnalytics'
import { withRouteTemplate } from '@/lib/routeTemplate'
import { CopilotAnalyticsRequestSchema } from '@/lib/schemas/copilotStudio'
import { logSensitiveAction } from '@/lib/securityAudit'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

class TranscriptReadError extends Error {
  constructor(readonly status: number) {
    super(`Dataverse transcript read failed (${status})`)
    this.name = 'TranscriptReadError'
  }
}

export const POST = withRouteTemplate(async ({ request, session }) => {
  let body: unknown
  try {
    body = await request.json()
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 })
  }

  const parsed = CopilotAnalyticsRequestSchema.safeParse(body)
  if (!parsed.success) {
    return NextResponse.json({ error: 'Invalid request', details: parsed.error.flatten().fieldErrors }, { status: 400 })
  }

  const { instanceUrl, botId, windowDays, includeTests } = parsed.data

  try {
    const result = await cache5min(
      scopeCacheKey('copilot-studio:analytics', session, {
        instanceUrl,
        botId,
        windowDays,
        includeTests,
      }),
      async () => {
        const token = await getUserDataverseToken(instanceUrl)

        const base = instanceUrl.replace(/\/$/, '')
        const cutoff = new Date(Date.now() - windowDays * 24 * 60 * 60 * 1000)
          .toISOString()
          .replace(/\.\d{3}Z$/, 'Z')

        // Expanded $select pulls everything needed for session-key merging
        // (name + conversationstarttime), batch detection (metadata.BatchId),
        // schema drift (schematype/schemaversion), write latency (createdon
        // vs conversationstarttime), and tamper detection (modifiedon).
        const select = [
          'conversationtranscriptid',
          'name',
          'createdon',
          'modifiedon',
          'conversationstarttime',
          'schematype',
          'schemaversion',
          'metadata',
          'content',
        ].join(',')

        const filter = encodeURIComponent(
          `_bot_conversationtranscriptid_value eq ${botId} and createdon ge ${cutoff}`
        )

        const url = `${base}/api/data/v9.2/conversationtranscripts?$select=${select}&$filter=${filter}&$orderby=createdon desc&$top=500`

        const res = await fetch(url, {
          headers: {
            Authorization: `Bearer ${token}`,
            Accept: 'application/json',
            'OData-MaxVersion': '4.0',
            'OData-Version': '4.0',
          },
        })

        if (!res.ok) throw new TranscriptReadError(res.status)

        const data = await res.json() as {
          value: Array<{
            conversationtranscriptid: string
            name?: string
            createdon: string
            modifiedon?: string
            conversationstarttime?: string
            schematype?: string
            schemaversion?: string
            metadata?: string | null
            content: string | null
          }>
        }

        const transcripts = data.value ?? []

        // Best-effort env-wide retention probe — counts bulk-delete failures
        // regarding conversationtranscript records. Non-fatal if it fails
        // (the principal may not have access to bulkdeletefailure). The Web API
        // entity set is `bulkdeletefailures`; the polymorphic `regardingobjectid`
        // lookup is filtered through `regardingobjecttypecode`.
        let bulkDeleteFailureCount: number | null = null
        try {
          const bdUrl = `${base}/api/data/v9.2/bulkdeletefailures?$filter=${encodeURIComponent("regardingobjecttypecode eq 'conversationtranscript'")}&$select=bulkdeletefailureid&$top=200`
          const bdRes = await fetch(bdUrl, {
            headers: {
              Authorization: `Bearer ${token}`,
              Accept: 'application/json',
              'OData-MaxVersion': '4.0',
              'OData-Version': '4.0',
            },
          })
          if (bdRes.ok) {
            const bdData = await bdRes.json() as { value?: unknown[] }
            bulkDeleteFailureCount = Array.isArray(bdData.value) ? bdData.value.length : 0
          }
        } catch {
          // Leave bulkDeleteFailureCount null
        }

        const { analytics, sessions } = deriveAnalytics(transcripts, {
          chartWindowDays: windowDays,
          includeTests,
          bulkDeleteFailureCount,
        })
        const recommendations = getRecommendations(analytics)

        return {
          analytics,
          sessions,
          recommendations,
          transcriptCount: transcripts.length,
          cappedAt500: transcripts.length >= 500,
        }
      }
    )

    await logSensitiveAction({
      request,
      session,
      operation: 'copilot-studio.analytics.read',
      service: 'power-platform',
      resultStatus: 'success',
      targetType: 'copilot-studio-agent',
      targetId: botId,
      details: { action: 'conversation-transcripts.read' },
    })

    return NextResponse.json(result)
  } catch (err) {
    if (isDelegatedAuthRequiredError(err)) throw err

    console.error(
      '[copilot-studio/analytics] Failed:',
      err instanceof Error ? err.name : typeof err,
    )
    await logSensitiveAction({
      request,
      session,
      operation: 'copilot-studio.analytics.read',
      service: 'power-platform',
      resultStatus: 'failure',
      targetType: 'copilot-studio-agent',
      targetId: botId,
      details: { action: 'conversation-transcripts.read' },
    })
    // A Dataverse denial is a missing security role, not a server fault.
    if (err instanceof TranscriptReadError && (err.status === 401 || err.status === 403)) {
      return NextResponse.json(
        { error: 'You do not have permission to read conversation transcripts in this environment. The Bot Transcript Viewer security role is required.' },
        { status: 403 },
      )
    }
    return NextResponse.json({ error: 'Failed to compute analytics' }, { status: 500 })
  }
}, {
  permission: 'portal.read',
  requireCsrf: true,
  errorMessage: 'Failed to compute analytics',
})
