/**
 * Resolves the Application Insights cloud role name for this deployment.
 *
 * The defaults keep the existing server and browser identities. An operator can
 * set a different role name per deployment so two apps that share one
 * Application Insights resource stay distinguishable in `cloud_RoleName`.
 * Unsafe or oversized values fall back to the default instead of failing startup.
 */
const ROLE_NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,62}$/

export function resolveTelemetryRoleName(configured: string | undefined, fallback: string): string {
  const candidate = configured?.trim()
  return candidate && ROLE_NAME_PATTERN.test(candidate) ? candidate : fallback
}
