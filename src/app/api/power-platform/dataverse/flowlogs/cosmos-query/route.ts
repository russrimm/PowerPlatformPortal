import { NextRequest, NextResponse } from 'next/server'
import { verifyAuth, UNAUTHORIZED_RESPONSE, requirePermission } from '@/lib/api-auth'
import { getCosmosContainersReadOnly } from '@/lib/cosmos/cosmosClient'
import { getDataverseTokenForUser } from '@/lib/graphClient'
import { toClientError } from '@/lib/api-errors'
import { invalidBodyResponse } from '@/lib/invalidBodyResponse'
import { DataverseFlowLogCosmosQueryBodySchema } from '@/lib/schemas/power-platform-writes'

export const runtime = 'nodejs'

function normalizeInstanceUrl(raw: string): string {
  return raw.replace(/\/$/, '')
}

async function resolveOrganizationId(instanceUrl: string): Promise<string> {
  const token = await getDataverseTokenForUser(instanceUrl)
  const whoAmIUrl = `${instanceUrl}/api/data/v9.2/WhoAmI`

  const response = await fetch(whoAmIUrl, {
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'application/json',
      'OData-MaxVersion': '4.0',
      'OData-Version': '4.0',
    },
  })

  if (!response.ok) {
    const text = await response.text()
    throw new Error(`Failed to resolve Dataverse organization id: ${text}`)
  }

  const json = (await response.json()) as { OrganizationId?: string }
  if (!json.OrganizationId) {
    throw new Error('WhoAmI response did not include OrganizationId')
  }

  return json.OrganizationId
}

export async function POST(request: NextRequest) {
  // ALWAYS FIRST: Verify authentication
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()

  const denied = requirePermission(session, 'portal.read')
  if (denied) return denied

  try {
    const parsedBody = DataverseFlowLogCosmosQueryBodySchema.safeParse(await request.json().catch(() => null))
    if (!parsedBody.success) return invalidBodyResponse(parsedBody.error)

    const instanceUrl = normalizeInstanceUrl(parsedBody.data.instanceUrl)
    const { limit } = parsedBody.data

    const organizationId = await resolveOrganizationId(instanceUrl)

    const { auditContainer } = getCosmosContainersReadOnly()
    const querySpec = {
      query: `SELECT TOP @limit * FROM c
              WHERE c.otc = @otc
                AND c.orgId = @orgId
                AND c.isdel = false
                AND c.ttl = -1`,
      parameters: [
        { name: '@limit', value: limit },
        { name: '@otc', value: 10124 },
        { name: '@orgId', value: organizationId },
      ],
    }

    const result = await auditContainer.items.query(querySpec, { maxItemCount: limit }).fetchAll()

    return NextResponse.json({
      success: true,
      organizationId,
      query: `SELECT * FROM c WHERE c.otc = 10124 AND c.orgId = '${organizationId}' AND c.isdel = false AND c.ttl = -1`,
      count: result.resources.length,
      value: result.resources,
    })
  } catch (error) {
    return toClientError(error, {
      fallback: 'Failed to query Dataverse flow logs',
      logPrefix: 'Flow Logs Cosmos Query',
      extra: { success: false },
    })
  }
}
