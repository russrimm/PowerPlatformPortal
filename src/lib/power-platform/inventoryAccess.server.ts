import 'server-only'

import { authorizeTenant } from '@/lib/dal/authorized-tenant'
import { requireAccountTenantId } from '@/lib/accountTenant'

export class UnsupportedInventoryTenantError extends Error {
  readonly status = 409

  constructor() {
    super('Secondary-tenant delegated inventory reporting is not supported.')
  }
}

export async function authorizeInventoryTenant(requestedTenantId?: string) {
  const context = await authorizeTenant('reports.view', requestedTenantId)
  // Delegated tokens belong to the verified account, not an arbitrary selection.
  // Reject secondary scope rather than substitute account or app-only data.
  if (context.tenantId.toLowerCase() !== await requireAccountTenantId()) {
    throw new UnsupportedInventoryTenantError()
  }
  return context
}
