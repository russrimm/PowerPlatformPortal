type AuthConfigValidation = {
  errors: string[]
  warnings: string[]
  resolvedAuthUrl?: string
}

function isValidUrl(value: string): boolean {
  try {
    const parsed = new URL(value)
    return parsed.protocol === 'http:' || parsed.protocol === 'https:'
  } catch {
    return false
  }
}

function getLocalhostUrlFromPort(port?: string): string | undefined {
  if (!port) return undefined
  return `http://localhost:${port}`
}

export function getResolvedAuthUrl(): string | undefined {
  const configured = process.env.AUTH_URL || process.env.NEXTAUTH_URL

  if (configured && isValidUrl(configured)) {
    return configured
  }

  if (process.env.NODE_ENV !== 'production') {
    return getLocalhostUrlFromPort(process.env.PORT)
  }

  return undefined
}

/**
 * Resolve the Entra credentials NextAuth builds its provider from, honoring the
 * NextAuth v5 environment-variable precedence.
 *
 * Exported so the deployment readiness probe (`/api/ready`) inspects exactly the
 * variables `src/lib/auth.ts` reads. If the two lists ever drifted, the probe
 * could report a deployment slot ready while `auth.ts` registers no sign-in
 * provider at all, and the slot would be swapped into production unusable.
 */
export function resolveEntraCredentials(env: NodeJS.ProcessEnv = process.env): {
  clientId?: string
  clientSecret?: string
  tenantId?: string
} {
  return {
    clientId: env.AUTH_MICROSOFT_ENTRA_ID_ID || env.AUTH_AZURE_AD_CLIENT_ID || env.AZURE_CLIENT_ID,
    clientSecret:
      env.AUTH_MICROSOFT_ENTRA_ID_SECRET || env.AUTH_AZURE_AD_CLIENT_SECRET || env.AZURE_CLIENT_SECRET,
    tenantId: env.AUTH_SIGNIN_TENANT_ID || 'organizations',
  }
}

export function resolveAuthProviderCredentials(provider: string, env: NodeJS.ProcessEnv = process.env) {
  const primary = resolveEntraCredentials(env)
  if (provider === 'azure-ad') return primary
  if (provider !== 'azure-devops') return null

  const clientId = env.AZURE_DEVOPS_CLIENT_ID
  return {
    clientId,
    clientSecret: env.AZURE_DEVOPS_CLIENT_SECRET
      || (clientId && clientId === primary.clientId ? primary.clientSecret : undefined),
    tenantId: primary.tenantId,
  }
}

export function ensureAuthRuntimeUrlAlignment(): void {
  if (process.env.NODE_ENV === 'production') return

  const configured = process.env.AUTH_URL || process.env.NEXTAUTH_URL
  const localhostTarget = getLocalhostUrlFromPort(process.env.PORT)
  if (!localhostTarget) return

  if (!configured) {
    process.env.AUTH_URL = localhostTarget
    process.env.NEXTAUTH_URL = localhostTarget
    return
  }

  if (!isValidUrl(configured)) return

  const parsed = new URL(configured)
  const target = new URL(localhostTarget)

  if (parsed.hostname === 'localhost' && parsed.port !== target.port) {
    process.env.AUTH_URL = localhostTarget
    process.env.NEXTAUTH_URL = localhostTarget
    console.warn(
      `[auth] Adjusted local auth base URL from ${configured} to ${localhostTarget} to match PORT=${target.port}.`
    )
  }
}

export function validateAuthConfig(): AuthConfigValidation {
  const errors: string[] = []
  const warnings: string[] = []
  if (process.env.AUTH_SIGNIN_TENANT_ID && process.env.AUTH_SIGNIN_TENANT_ID !== 'organizations'
    && !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(process.env.AUTH_SIGNIN_TENANT_ID)) {
    errors.push('AUTH_SIGNIN_TENANT_ID must be organizations or an explicit organization tenant GUID.')
  }

  const authSecret = process.env.AUTH_SECRET
  const nextAuthSecret = process.env.NEXTAUTH_SECRET
  const resolvedAuthUrl = getResolvedAuthUrl()

  if (!authSecret && !nextAuthSecret) {
    errors.push('Missing AUTH_SECRET/NEXTAUTH_SECRET.')
  }

  if (authSecret && nextAuthSecret && authSecret !== nextAuthSecret) {
    warnings.push('AUTH_SECRET and NEXTAUTH_SECRET differ. Keep them identical to avoid session inconsistencies.')
  }

  if (
    process.env.NODE_ENV === 'production' &&
    process.env.PORTAL360_ALLOW_SYNTHETIC_AUTH === '1'
  ) {
    errors.push(
      'PORTAL360_ALLOW_SYNTHETIC_AUTH=1 must never be set in production. ' +
        'This flag lets any actor with AUTH_SECRET mint an admin session without OAuth.'
    )
  }

  if (!resolvedAuthUrl) {
    errors.push('Missing AUTH_URL/NEXTAUTH_URL (or PORT in development) for callback origin resolution.')
  } else if (!isValidUrl(resolvedAuthUrl)) {
    errors.push(`Resolved auth URL is invalid: ${resolvedAuthUrl}`)
  }

  if (process.env.NODE_ENV !== 'production') {
    const configured = process.env.AUTH_URL || process.env.NEXTAUTH_URL
    const port = process.env.PORT

    if (configured && port && isValidUrl(configured)) {
      const parsed = new URL(configured)
      if (parsed.hostname === 'localhost' && parsed.port !== port) {
        warnings.push(
          `Configured auth URL port (${parsed.port || 'default'}) does not match PORT=${port}. Runtime will auto-align to localhost:${port}.`
        )
      }
    }
  }

  // In production on Azure App Service, WEBSITE_HOSTNAME is automatically set to the
  // app's public hostname (e.g., portal365-xxx.westcentralus-01.azurewebsites.net).
  // If AUTH_URL/NEXTAUTH_URL is explicitly set to a DIFFERENT hostname, every OAuth
  // callback redirect will go to the wrong application — a common "repos mixed up"
  // misconfiguration where env vars from one deployment slot or another app are used.
  //
  // WARNING, not error: this app deploys via slot swap
  // (.github/workflows/azure-app-service-deploy.yml), and WEBSITE_HOSTNAME does not
  // reliably update on the running worker process after a swap. Azure re-injects
  // app settings (including sticky ones like AUTH_URL/NEXTAUTH_URL) into the live
  // process without a restart, but WEBSITE_HOSTNAME is a platform-computed value
  // fixed at container boot — so immediately after every swap into production, the
  // already-warm process still reports the *staging* slot's WEBSITE_HOSTNAME while
  // AUTH_URL correctly reflects production's own sticky value. Treating that as an
  // error made this check fail on every single deploy (confirmed via
  // AppServiceConsoleLogs: "does not match this app's WEBSITE_HOSTNAME
  // portal365-test-...") and instrumentation.ts's production fail-closed boot check
  // (which shares this function) would have crashed the process on the very first
  // cold boot after onboarding this check, forcing a rollback every time. Keeping it
  // as a warning still surfaces a genuine "repos mixed up" misconfiguration in logs
  // (instrumentation.ts logs every warning via console.warn) without permanently
  // blocking this app's chosen deployment strategy. See docs/DEPLOYMENT-CHECKLIST.md
  // ("Slot Deployment & Health Check" § Slot-sticky settings).
  if (process.env.NODE_ENV === 'production') {
    const configured = process.env.AUTH_URL || process.env.NEXTAUTH_URL
    const websiteHostname = process.env.WEBSITE_HOSTNAME
    if (configured && websiteHostname && isValidUrl(configured)) {
      const parsedConfigured = new URL(configured)
      if (parsedConfigured.hostname !== websiteHostname) {
        warnings.push(
          `AUTH_URL/NEXTAUTH_URL hostname "${parsedConfigured.hostname}" does not match this app's ` +
          `WEBSITE_HOSTNAME "${websiteHostname}". This is expected for a few seconds right after a ` +
          `slot swap (WEBSITE_HOSTNAME lags the live process). If it persists outside a swap window, ` +
          `OAuth callbacks will redirect to "${parsedConfigured.hostname}" instead of this application — ` +
          `set AUTH_URL=https://${websiteHostname} (or remove it to let the server auto-detect).`
        )
      }
    }
  }

  return { errors, warnings, resolvedAuthUrl }
}
