/**
 * Active tenant context for the current request.
 *
 * Resolution order:
 *   1. `?tenant=<id>` query param (per-call override)
 *   2. app-namespaced active-tenant cookie (sticky preference)
 *   3. verified signed-in organization (env home only without an account)
 *
 * The cookie is HttpOnly + Secure + SameSite=Lax so the browser can include it
 * on top-level navigations but JS cannot read it. The cookie holds only a
 * tenant GUID; no secrets.
 */

import 'server-only'
import { cache } from 'react'
import { cookies, headers } from 'next/headers'
import { getActiveTenantCookieNames } from '@/lib/authCookies'
import { getHomeTenantId, getTenant } from '@/lib/tenants/registry'
import { getAccountPreferenceKey, getAccountTenantId } from '@/lib/accountTenant'

const TENANT_ID_PATTERN = /^[0-9a-fA-F-]{32,36}$/

function isValidTenantId(value: string | null | undefined): value is string {
  return !!value && TENANT_ID_PATTERN.test(value)
}

async function selectionCookieName(): Promise<string> {
  const names = getActiveTenantCookieNames()
  const name = process.env.NODE_ENV === 'production' ? names.secure : names.insecure
  const account = await getAccountPreferenceKey()
  return account ? `${name}.${account}` : name
}

async function readCookie(jar: Awaited<ReturnType<typeof cookies>>): Promise<string | null> {
  // Cookies are shared across localhost ports; never import another app's
  // legacy selection or let a stale cookie from another runtime mode win.
  return jar.get(await selectionCookieName())?.value ?? null
}

async function readQueryParam(): Promise<string | null> {
  // `headers()` carries the original request URL via the `referer` and
  // `next-url` headers, but neither is reliable for query params in App Router
  // server components. Callers that need explicit-override semantics should
  // pass tenantId in via function args. We keep the query-param hop for
  // server actions / route handlers using `URL(request.url)`.
  const h = await headers()
  const url = h.get('x-portal-request-url')
  if (!url) return null
  try {
    return new URL(url).searchParams.get('tenant')
  } catch {
    return null
  }
}

export const getActiveTenantId = cache(async (): Promise<string> => {
  const fromQuery = await readQueryParam()
  if (isValidTenantId(fromQuery)) return fromQuery

  const jar = await cookies()
  const fromCookie = await readCookie(jar)
  if (isValidTenantId(fromCookie)) {
    // Confirm the tenant still exists in the registry (or is the home tenant).
    const tenant = await getTenant(fromCookie)
    if (tenant) return tenant.tenantId
  }

  const home = await getAccountTenantId() ?? getHomeTenantId()
  if (home) return home

  throw new Error('No active tenant — HOME_TENANT_ID is not configured')
})

/** Selection only. Storage callers must validate and authorize the returned tenant. */
export async function getRequestedTenantId(explicit?: string | null): Promise<string | null> {
  if (explicit != null) return explicit
  const fromQuery = await readQueryParam()
  if (fromQuery != null) return fromQuery
  return await readCookie(await cookies()) ?? await getAccountTenantId() ?? getHomeTenantId()
}

/**
 * Active tenant for stores that key data by tenant without calling
 * `authorizeTenant()`. The `?tenant=` value and the selection cookie are both
 * client-controlled, so a selection other than the signed-in organization is
 * honored only for a registered tenant the verified identity is admitted to;
 * anything else is ignored in favor of the signed-in organization.
 */
export async function getAuthorizedActiveTenantId(): Promise<string> {
  const selected = await getActiveTenantId()
  const account = await getAccountTenantId()
  if (!account || selected.toLowerCase() === account) return selected
  try {
    const [{ auth }, { resolveRoleForSession }, tenant] = await Promise.all([
      import('@/lib/auth'), import('@/lib/rbac/tenant-rbac'), getTenant(selected),
    ])
    const session = await auth()
    if (tenant && session?.user && !session.error && await resolveRoleForSession(session, tenant.tenantId) !== null) {
      return tenant.tenantId
    }
  } catch {
    // Fail closed to the signed-in organization.
  }
  return account
}

/** Write the active-tenant cookie. Server-action / route-handler only. */
export async function setActiveTenantCookie(tenantId: string): Promise<void> {
  if (!isValidTenantId(tenantId)) {
    throw new Error('Invalid tenantId')
  }
  const jar = await cookies()
  const isProd = process.env.NODE_ENV === 'production'
  jar.set({
    name: await selectionCookieName(),
    value: tenantId,
    httpOnly: true,
    secure: isProd,
    sameSite: 'lax',
    path: '/',
    maxAge: 60 * 60 * 24 * 30,
  })
}

export async function clearActiveTenantCookie(): Promise<void> {
  const jar = await cookies()
  const names = getActiveTenantCookieNames()
  jar.delete(await selectionCookieName())
  jar.delete(names.secure)
  jar.delete(names.insecure)
}
