/**
 * Build the environment-scoped Power Platform API hostname.
 *
 * Format: first 30 hex chars of GUID + "." + last 2 hex chars + ".environment.api.powerplatform.com"
 * Example: "18571ae9-2db1-e2fc-97ef-2398a6944c06" → "18571ae92db1e2fc97ef2398a6944c.06.environment.api.powerplatform.com"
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
 * Example: "f33d7d7f-d7a8-49c9-9dfe-af8c9ca30123"
 *        → "f33d7d7fd7a849c99dfeaf8c9ca301.23.tenant.api.powerplatform.com"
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
