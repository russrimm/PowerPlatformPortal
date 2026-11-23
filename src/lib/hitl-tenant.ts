import 'server-only'

import type { Session } from 'next-auth'

import { getActiveTenantId } from '@/lib/dal/tenant-context'
import { getHomeTenantId, getTenant } from '@/lib/tenants/registry'
import { GUID_RE } from '@/lib/validators'

export async function resolveHitlTenantId(
  request: Request,
  session: Session | null,
): Promise<string> {
  if (session) {
    return getActiveTenantId()
  }

  const requestedTenantId = request.headers.get('x-portal360-tenant-id')?.trim()
  if (requestedTenantId) {
    if (!GUID_RE.test(requestedTenantId)) {
      throw new Error('Invalid HITL tenant id')
    }
    const tenant = await getTenant(requestedTenantId)
    if (!tenant) {
      throw new Error('Unknown HITL tenant id')
    }
    return tenant.tenantId
  }

  const homeTenantId = getHomeTenantId()
  if (!homeTenantId) {
    throw new Error('No HITL tenant is configured')
  }
  return homeTenantId
}
