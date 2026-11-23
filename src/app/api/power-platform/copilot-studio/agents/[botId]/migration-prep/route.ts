import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { verifyAuth, UNAUTHORIZED_RESPONSE, requirePermission } from '@/lib/api-auth'
import { getDataverseTokenForUser } from '@/lib/dataverseToken'
import { isValidDataverseUrl } from '@/lib/validators'
import { toClientError } from '@/lib/api-errors'
import {
  buildMigrationPrepReport,
  type MigrationSourceComponent,
} from '@/lib/copilot-studio/migration-prep'
import { logger } from '@/lib/logger'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'
export const maxDuration = 30

const BodySchema = z.object({
  instanceUrl: z.string().trim().refine(isValidDataverseUrl, 'Invalid Dataverse URL'),
  environmentId: z.string().trim().min(1).max(200),
  agentDisplayName: z.string().trim().min(1).max(200),
  schemaName: z.string().trim().max(200).nullable().optional(),
})

const UUID_RE = /^[0-9a-f-]{36}$/i

async function fetchComponents(
  instanceUrl: string,
  botId: string,
  token: string,
): Promise<MigrationSourceComponent[]> {
  const base = instanceUrl.replace(/\/$/, '')
  const select = [
    'botcomponentid',
    'name',
    'schemaname',
    'description',
    'componenttype',
    'statecode',
    'content',
    'data',
  ].join(',')
  const filter = encodeURIComponent(`_parentbotid_value eq ${botId}`)
  const url = `${base}/api/data/v9.2/botcomponents?$select=${select}&$filter=${filter}&$orderby=componenttype asc,name asc&$top=2000`

  const res = await fetch(url, {
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'application/json',
      'OData-MaxVersion': '4.0',
      'OData-Version': '4.0',
    },
    cache: 'no-store',
  })

  if (!res.ok) {
    // The status is kept so a denied read surfaces as 403/429 instead of a generic failure. A Dataverse
    // 401 is reported as 403 because a 401 from this origin makes the browser sign the user out.
    throw Object.assign(new Error(`Dataverse botcomponents request failed (${res.status})`), {
      status: res.status === 401 ? 403 : res.status,
    })
  }

  const json = (await res.json()) as { value?: MigrationSourceComponent[] }
  return json.value ?? []
}

/**
 * Read-only migration pre-flight for a Classic Copilot Studio agent.
 *
 * Reports what the Power Platform CLI plus microsoft/copilot-studio-plugin will
 * be able to convert. It never writes to Dataverse and never runs pac — the
 * migration itself happens on the admin's machine under their own credentials.
 */
export async function POST(req: NextRequest, ctx: { params: Promise<{ botId: string }> }) {
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()

  const denied = requirePermission(session, 'portal.read')
  if (denied) return denied

  const { botId } = await ctx.params
  if (!botId || !UUID_RE.test(botId)) {
    return NextResponse.json({ error: 'Invalid botId' }, { status: 400 })
  }

  let body: unknown
  try {
    body = await req.json()
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 })
  }

  const parsed = BodySchema.safeParse(body)
  if (!parsed.success) {
    return NextResponse.json(
      { error: 'Invalid request', details: parsed.error.flatten().fieldErrors },
      { status: 400 },
    )
  }

  const { instanceUrl, environmentId, agentDisplayName, schemaName } = parsed.data

  try {
    const token = await getDataverseTokenForUser(instanceUrl)
    if (!token) {
      return NextResponse.json({ error: 'Failed to acquire Dataverse token' }, { status: 401 })
    }

    const components = await fetchComponents(instanceUrl, botId, token)
    const report = buildMigrationPrepReport({
      botId,
      agentDisplayName,
      schemaName: schemaName ?? null,
      environmentId,
      components,
    })

    logger.info(
      '[migration-prep]',
      JSON.stringify({
        botId,
        components: report.componentTotal,
        actions: report.actions.length,
        migrate: report.actionTotals.migrate,
        manual: report.actionTotals.manual,
      }),
    )

    return NextResponse.json(report)
  } catch (error) {
    return toClientError(error, { fallback: 'Migration pre-flight failed', logPrefix: 'Migration Prep' })
  }
}
