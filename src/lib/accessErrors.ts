import type { Permission } from '@/lib/rbac'

/**
 * Client-safe 401/403 body for a tenant access failure.
 *
 * The body names the missing permission only when the caller's own role lacks
 * it (the error carries `requiredPermission`), and never for an unknown or
 * unregistered tenant, so it cannot be used to probe which tenants exist.
 */
export function tenantAccessErrorBody(
  error: { status: number; requiredPermission?: Permission },
  deniedMessage: string,
): Record<string, unknown> {
  if (error.status === 401) return { error: 'Unauthorized' }
  return {
    error: deniedMessage,
    ...(error.requiredPermission ? { code: 'portal_permission_required', requiredPermission: error.requiredPermission } : {}),
  }
}
