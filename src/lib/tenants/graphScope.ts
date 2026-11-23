import 'server-only'

import { getRequestedTenantId } from '@/lib/dal/tenant-context'
import { requireAccountTenantId } from '@/lib/accountTenant'
import { TenantAccessError } from '@/lib/dal/authorized-tenant'

/** Home-only Graph adapters must not ignore a secondary selection, including warm caches. */
export async function assertHomeTenantGraphScope(): Promise<void> {
  const selected = await getRequestedTenantId()
  const home = await requireAccountTenantId()
  if (selected && (!home || selected.toLowerCase() !== home.toLowerCase())) {
    throw new TenantAccessError('This Graph operation is unavailable for the selected tenant. Use its read-only Users or Groups view, or switch to the home tenant.', 409)
  }
}
