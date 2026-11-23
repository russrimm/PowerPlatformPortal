import 'server-only'
import { cache } from 'react'
import { isOrganizationTenant } from './entraIdentity'
import { createHash } from 'node:crypto'

/** Only auth() may supply the account's verified organization, never a request hint. */
export const getAccountTenantId = cache(async (): Promise<string | null> => {
  const { auth } = await import('./auth')
  const session = await auth()
  return session?.user && !session.error && isOrganizationTenant(session.user.tenantId)
    ? session.user.tenantId.toLowerCase() : null
})

export async function requireAccountTenantId(): Promise<string> {
  const tenantId = await getAccountTenantId()
  if (!tenantId) throw Object.assign(new Error('Sign in again to establish the account organization.'), { status: 401 })
  return tenantId
}

export const getAccountPreferenceKey = cache(async (): Promise<string | null> => {
  const { auth } = await import('./auth')
  const session = await auth()
  if (!session?.user?.accountId || session.error || !isOrganizationTenant(session.user.tenantId)) return null
  const subject = createHash('sha256').update(session.user.accountId).digest('hex').slice(0, 24)
  return `${session.user.tenantId.toLowerCase()}.${subject}`
})
