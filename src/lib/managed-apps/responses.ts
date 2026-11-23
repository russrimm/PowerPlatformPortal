import 'server-only'
import { toClientError } from '@/lib/api-errors'
import { ManagedAppsError } from './config'

export const managedAppsResponseHeaders = { 'Cache-Control': 'private, no-store' }

export function managedAppsFailure(error: unknown, extra: Record<string, unknown> = {}) {
  const response = toClientError(error, {
    fallback: 'Managed Apps could not complete the request. Check the worker connection, selected tenant, and your access.',
    logPrefix: 'Managed Apps',
    extra: { ...extra, ...(error instanceof ManagedAppsError ? {
      code: error.code,
      ...(error.code === 'generation_already_started' ? { generationClaimed: true } : {}),
    } : {}) },
  })
  response.headers.set('Cache-Control', 'private, no-store')
  // Typed consent responses intentionally keep their own body shape.
  if (extra.generationClaimed === true
    || (error instanceof ManagedAppsError && error.code === 'generation_already_started')) {
    response.headers.set('X-Managed-Apps-Generation-Claimed', '1')
  }
  return response
}
