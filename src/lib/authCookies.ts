type AuthCookieConfig = {
  sessionToken: string
  callbackUrl: string
  csrfToken: string
  pkceCodeVerifier: string
  state: string
  nonce: string
}

function normalizeNamespace(value: string | undefined): string {
  if (!value) return ''
  return value.trim().toLowerCase().replace(/[^a-z0-9_-]/g, '')
}

function getNamespace(): string {
  return normalizeNamespace(
    process.env.NEXT_PUBLIC_AUTH_COOKIE_NAMESPACE ||
      process.env.AUTH_COOKIE_NAMESPACE ||
      process.env.NEXTAUTH_COOKIE_NAMESPACE
  )
}

function getCookieBaseName(): string {
  const namespace = getNamespace()
  return namespace ? `next-auth-${namespace}` : 'next-auth'
}

function unique(values: string[]): string[] {
  return Array.from(new Set(values.filter(Boolean)))
}

export function getActiveTenantCookieNames(): { secure: string; insecure: string } {
  const namespace = getNamespace()
  const base = namespace ? `portal-${namespace}_active_tenant` : 'portal_active_tenant'
  return { secure: `__Host-${base}`, insecure: base }
}

export function getAuthCookieConfig(isProduction: boolean): AuthCookieConfig {
  const base = getCookieBaseName()

  // Use __Secure- prefix (not __Host-) for CSRF in production.
  // __Host- requires the Set-Cookie to originate from a secure origin with no Domain
  // attribute. Azure App Service terminates TLS at the load balancer and forwards HTTP
  // internally, which can prevent __Host- cookies from being accepted by strict browsers.
  // __Secure- still requires HTTPS but works reliably behind reverse proxies.
  return {
    sessionToken: isProduction ? `__Secure-${base}.session-token` : `${base}.session-token`,
    callbackUrl: isProduction ? `__Secure-${base}.callback-url` : `${base}.callback-url`,
    csrfToken: isProduction ? `__Secure-${base}.csrf-token` : `${base}.csrf-token`,
    pkceCodeVerifier: isProduction ? `__Secure-${base}.pkce.code_verifier` : `${base}.pkce.code_verifier`,
    state: isProduction ? `__Secure-${base}.state` : `${base}.state`,
    nonce: isProduction ? `__Secure-${base}.nonce` : `${base}.nonce`,
  }
}

export function getSessionCookieCandidates(): string[] {
  const base = getCookieBaseName()
  return unique([
    `__Secure-${base}.session-token`,
    `${base}.session-token`,
    ...(getNamespace() ? [] : ['__Secure-next-auth.session-token',
    'next-auth.session-token',
    '__Secure-authjs.session-token',
    'authjs.session-token']),
  ])
}

export function getCsrfCookieCandidates(): string[] {
  const base = getCookieBaseName()
  return unique([
    `__Secure-${base}.csrf-token`,
    `__Host-${base}.csrf-token`,
    `${base}.csrf-token`,
    ...(getNamespace() ? [] : ['__Secure-next-auth.csrf-token',
    '__Host-next-auth.csrf-token',
    'next-auth.csrf-token',
    '__Host-authjs.csrf-token',
    'authjs.csrf-token']),
  ])
}

export function getAuthCleanupCookieNames(): string[] {
  const base = getCookieBaseName()
  return unique([
    `__Secure-${base}.session-token`,
    `${base}.session-token`,
    `__Secure-${base}.callback-url`,
    `${base}.callback-url`,
    `__Secure-${base}.csrf-token`,
    `__Host-${base}.csrf-token`,
    `${base}.csrf-token`,
    `__Secure-${base}.pkce.code_verifier`,
    `${base}.pkce.code_verifier`,
    `__Secure-${base}.state`,
    `${base}.state`,
    `__Secure-${base}.nonce`,
    `${base}.nonce`,
    ...(getNamespace() ? [] : ['__Secure-next-auth.session-token',
    'next-auth.session-token',
    '__Secure-next-auth.callback-url',
    'next-auth.callback-url',
    '__Secure-next-auth.csrf-token',
    '__Host-next-auth.csrf-token',
    'next-auth.csrf-token',
    '__Secure-next-auth.pkce.code_verifier',
    'next-auth.pkce.code_verifier',
    '__Secure-next-auth.state',
    'next-auth.state',
    '__Secure-next-auth.nonce',
    'next-auth.nonce',
    '__Secure-authjs.session-token',
    'authjs.session-token',
    '__Secure-authjs.callback-url',
    'authjs.callback-url',
    '__Secure-authjs.csrf-token',
    '__Host-authjs.csrf-token',
    'authjs.csrf-token',
    '__Secure-authjs.pkce.code_verifier',
    'authjs.pkce.code_verifier',
    '__Secure-authjs.state',
    'authjs.state',
    '__Secure-authjs.nonce',
    'authjs.nonce']),
  ])
}
