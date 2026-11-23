/**
 * Permission checking utilities for role-based access control
 */

import { Session } from 'next-auth';

export type UserRole = 'admin' | 'operator' | 'viewer';

/**
 * Check if the user has permission to perform destructive operations
 */
export function canDelete(session: Session | null): boolean {
  if (!session?.user?.role) return false;
  return session.user.role === 'admin';
}

/**
 * Check if the user has permission to create resources
 */
export function canCreate(session: Session | null): boolean {
  if (!session?.user?.role) return false;
  return session.user.role === 'admin' || session.user.role === 'operator';
}

/**
 * Check if the user has permission to update resources
 */
export function canUpdate(session: Session | null): boolean {
  if (!session?.user?.role) return false;
  return session.user.role === 'admin' || session.user.role === 'operator';
}

/**
 * Check if the user is in read-only mode
 */
export function isReadOnly(session: Session | null): boolean {
  if (!session?.user?.role) return true; // Default to read-only if no role
  return session.user.role === 'viewer';
}

/**
 * Get a user-friendly message for denied actions
 */
export function getReadOnlyMessage(): string {
  return 'This action is disabled in read-only mode. Please log in with an admin account to perform this operation.';
}
