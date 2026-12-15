import { NextResponse } from 'next/server'
import { summarizeUpgradeSources, type UpgradeSourceComponent } from '@/lib/copilot-studio/harnessUpgradeSources'
import { getUserDataverseToken } from '@/lib/dataverseDelegated'
import { dataverseReadFailureResponse } from '@/lib/dataverseReadResponse'
import { buildDataverseUrl, dataverseGet } from '@/lib/power-platform/dataverseRead.server'
import { withRouteTemplate } from '@/lib/routeTemplate'
import { DATAVERSE_URL_ERROR, GUID_RE, normalizeDataverseUrl } from '@/lib/validators'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'
export const maxDuration = 30

const NO_STORE = { 'Cache-Control': 'private, no-store' }

// $top returns no continuation link, so a full page is the only signal that more components exist.
const COMPONENT_READ_LIMIT = 2000

const FORBIDDEN_MESSAGE =
  'You do not have permission to read this agent\u2019s components in Dataverse. ' +
  'Ask an environment administrator for a security role that can read Copilot Studio agents, such as Bot Author.'

/**
 * GET /api/power-platform/copilot-studio/agents/[botId]/upgrade-readiness?instanceUrl=...
 *
 * Read-only input to the Microsoft Copilot harness upgrade readiness estimate. Reads the agent's
 * components live as the signed-in user and returns counts and component names only: never
 * instructions, topic bodies, or knowledge locations. It writes nothing; the upgrade itself happens
 * in Copilot Studio.
 */
export const GET = withRouteTemplate<Promise<{ botId: string }>>(async ({ request, params }) => {
  const { botId } = await params
  if (!botId || !GUID_RE.test(botId)) {
    return NextResponse.json({ error: 'Invalid botId' }, { status: 400, headers: NO_STORE })
  }

  const instanceUrl = new URL(request.url).searchParams.get('instanceUrl')
  const origin = instanceUrl ? normalizeDataverseUrl(instanceUrl) : null
  if (!origin) {
    return NextResponse.json({ error: DATAVERSE_URL_ERROR }, { status: 400, headers: NO_STORE })
  }

  try {
    const token = await getUserDataverseToken(origin)
    const page = await dataverseGet<{ value?: UpgradeSourceComponent[] }>(
      buildDataverseUrl(origin, 'botcomponents', {
        $select: 'componenttype,name,schemaname,data,content',
        $filter: `_parentbotid_value eq ${botId}`,
        $top: String(COMPONENT_READ_LIMIT),
      }),
      token,
      { formattedValues: false, timeoutMs: 25_000 },
    )
    const components = Array.isArray(page.value) ? page.value : []
    const summary = summarizeUpgradeSources(components, { truncated: components.length >= COMPONENT_READ_LIMIT })
    return NextResponse.json({ summary, readAt: new Date().toISOString() }, { headers: NO_STORE })
  } catch (error) {
    return dataverseReadFailureResponse(error, {
      logPrefix: 'copilot-studio/upgrade-readiness',
      forbiddenMessage: FORBIDDEN_MESSAGE,
      requiredRole: 'Bot Author',
    })
  }
}, { permission: 'portal.read', errorMessage: 'Failed to read the agent\u2019s components' })
