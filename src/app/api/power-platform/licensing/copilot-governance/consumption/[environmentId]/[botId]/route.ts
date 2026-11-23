import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'

import { UNAUTHORIZED_RESPONSE, verifyAuth } from '@/lib/api-auth'
import { toClientError } from '@/lib/api-errors'
import { getAgentCreditConsumption } from '@/lib/power-platform/copilotAgentBillingSummary'
import { PowerPlatformEnvironmentIdSchema } from '@/lib/schemas/power-platform-admin'
import { GUID_RE } from '@/lib/validators'
import { authorizeInventoryTenant } from '@/lib/power-platform/inventoryAccess.server'

/**
 * Per-agent Copilot Credit consumption for a time window.
 *
 * Read-only, so no CSRF or write-permission gate — but it still authenticates
 * first, and the upstream call is delegated, so a caller only ever sees agents
 * their own Power Platform role grants them.
 */

// The default environment's ID is `Default-<tenantGuid>`, not a bare GUID, so
// it needs the shared environment schema rather than a GUID check. Bot IDs are
// genuinely GUIDs, but zod's z.string().uuid() rejects the real ones — it
// enforces RFC4122 version/variant nibbles that Microsoft-generated GUIDs
// don't reliably follow — so keep the lenient 8-4-4-4-12 hex check there.
const paramsSchema = z.object({
  environmentId: PowerPlatformEnvironmentIdSchema,
  botId: z.string().regex(GUID_RE, 'Invalid agent ID'),
})

/** Cap the window so one request cannot ask the gateway for years of data. */
const MAX_WINDOW_DAYS = 400

const isoDateTime = z
  .string()
  .refine((value) => !Number.isNaN(Date.parse(value)), 'Expected an ISO-8601 timestamp')

const querySchema = z
  .object({
    startTime: isoDateTime,
    endTime: isoDateTime,
    botCreateDate: isoDateTime.optional(),
  })
  .refine((value) => Date.parse(value.endTime) > Date.parse(value.startTime), {
    message: 'endTime must be after startTime',
  })
  .refine(
    (value) =>
      Date.parse(value.endTime) - Date.parse(value.startTime) <=
      MAX_WINDOW_DAYS * 24 * 60 * 60 * 1000,
    { message: `The reporting window cannot exceed ${MAX_WINDOW_DAYS} days` }
  )

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ environmentId: string; botId: string }> }
) {
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()

  const parsedParams = paramsSchema.safeParse(await params)
  if (!parsedParams.success) {
    return NextResponse.json({ error: 'Invalid environment or agent ID' }, { status: 400 })
  }

  const { searchParams } = new URL(request.url)
  const parsedQuery = querySchema.safeParse({
    startTime: searchParams.get('startTime') ?? undefined,
    endTime: searchParams.get('endTime') ?? undefined,
    botCreateDate: searchParams.get('botCreateDate') ?? undefined,
  })
  if (!parsedQuery.success) {
    return NextResponse.json(
      { error: 'Invalid reporting window', issues: parsedQuery.error.issues },
      { status: 400 }
    )
  }

  try {
    await authorizeInventoryTenant(searchParams.get('tenant') ?? undefined)
    return NextResponse.json(
      await getAgentCreditConsumption(
        parsedParams.data.environmentId,
        parsedParams.data.botId,
        parsedQuery.data
      ),
      { headers: { 'Cache-Control': 'private, no-store' } }
    )
  } catch (error) {
    return toClientError(error, {
      fallback: 'Unable to retrieve agent credit consumption',
      logPrefix: 'Copilot Agent Consumption',
    })
  }
}
