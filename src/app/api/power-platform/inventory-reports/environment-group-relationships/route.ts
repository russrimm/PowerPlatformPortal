import type { NextRequest } from 'next/server'
import { z } from 'zod'
import { verifyAuth, UNAUTHORIZED_RESPONSE } from '@/lib/api-auth'
import { toClientError } from '@/lib/api-errors'
import { relationshipFiltersSchema } from '@/lib/power-platform/inventoryRelationships'
import { getInventoryRelationships } from '@/lib/power-platform/inventoryRelationships.server'
import { UnsupportedInventoryTenantError } from '@/lib/power-platform/inventoryAccess.server'

const requestSchema = relationshipFiltersSchema.extend({ tenant: z.uuid().optional() })

export async function GET(request: NextRequest) {
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()

  try {
    const params = request.nextUrl.searchParams
    const filters = requestSchema.safeParse(Object.fromEntries(params))
    if (!filters.success || [...params.keys()].some(key => params.getAll(key).length !== 1)) {
      return Response.json({ error: 'Invalid relationship report filters.' }, { status: 400 })
    }
    return Response.json(await getInventoryRelationships(filters.data, request.signal, filters.data.tenant), {
      headers: { 'Cache-Control': 'private, no-store' },
    })
  } catch (error) {
    return toClientError(error, {
      fallback: error instanceof UnsupportedInventoryTenantError
        ? 'Select the home tenant to run this report. Secondary-tenant delegated inventory reporting is not supported.'
        : 'Unable to load inventory relationships.',
      logPrefix: 'Inventory relationships',
    })
  }
}
