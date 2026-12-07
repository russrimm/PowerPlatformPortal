/**
 * Build the environment-scoped Power Platform API hostname.
 *
 * Format: first 30 hex chars of GUID + "." + last 2 hex chars + ".environment.api.powerplatform.com"
 * Example: "00000000-0000-0000-0000-0000000000ab" → "000000000000000000000000000000.ab.environment.api.powerplatform.com"
 *
 * Reference: https://dev.to/wyattdave/the-4-apis-of-the-power-platform-1mm8
 */
export function buildEnvApiHost(environmentId: string): string {
  const clean = environmentId.replace(/-/g, '')
  if (clean.length !== 32) {
    throw new Error(
      `Invalid environmentId length after stripping dashes: expected 32, got ${clean.length}`
    )
  }
  const prefix = clean.slice(0, 30)
  const suffix = clean.slice(30)
  return `${prefix}.${suffix}.environment.api.powerplatform.com`
}

/**
 * Build the tenant-scoped Power Platform API hostname.
 *
 * Same GUID split as {@link buildEnvApiHost}, but suffixed with
 * ".tenant.api.powerplatform.com". This is the host PPAC calls for tenant-wide
 * surfaces such as `/usage/PowerAppsUsage(...)`, which are not served by the
 * public `api.powerplatform.com` alias.
 *
 * Example: "00000000-0000-0000-0000-0000000000cd"
 *        → "000000000000000000000000000000.cd.tenant.api.powerplatform.com"
 */
export function buildTenantApiHost(tenantId: string): string {
  const clean = tenantId.replace(/-/g, '').toLowerCase()
  if (!/^[0-9a-f]{32}$/.test(clean)) {
    throw new Error(
      `Invalid tenantId: expected a 32 hex-character GUID after stripping dashes, got "${tenantId}"`
    )
  }
  return `${clean.slice(0, 30)}.${clean.slice(30)}.tenant.api.powerplatform.com`
}
