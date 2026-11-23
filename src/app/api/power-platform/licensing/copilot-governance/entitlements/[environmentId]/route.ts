import { NextRequest, NextResponse } from 'next/server'

import { UNAUTHORIZED_RESPONSE, verifyAuth } from '@/lib/api-auth'
import { toClientError } from '@/lib/api-errors'
import { getEnvironmentEntitlements } from '@/lib/power-platform/copilotCreditGovernance'
import { PowerPlatformEnvironmentIdSchema } from '@/lib/schemas/power-platform-admin'

// The default environment's ID is `Default-<tenantGuid>`, not a bare GUID; see
// the allocations route for details.
const environmentIdSchema = PowerPlatformEnvironmentIdSchema

export async function GET(
  _request: NextRequest,
  { params }: { params: Promise<{ environmentId: string }> }
) {
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()

  const parsedParams = environmentIdSchema.safeParse((await params).environmentId)
  if (!parsedParams.success) return NextResponse.json({ error: 'Invalid environment ID' }, { status: 400 })

  try {
    return NextResponse.json(await getEnvironmentEntitlements(parsedParams.data))
  } catch (error) {
    return toClientError(error, {
      fallback: 'Unable to retrieve environment entitlements',
      logPrefix: 'Copilot Environment Entitlements',
    })
  }
}
