'use client'

import { getCsrfCookieCandidates } from '@/lib/authCookies'

export const ENVIRONMENT_GROUPS_ENDPOINT = '/api/power-platform/environmentmanagement/environment-groups'

export const GUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

export interface EnvironmentGroup {
  id?: string
  displayName?: string
  description?: string
  parentGroupId?: string
  childrenGroupIds?: string[]
  [key: string]: unknown
}

export interface EnvironmentSummary {
  id: string
  displayName: string
  environmentGroupId?: string
}

export interface MutationResult {
  ok: boolean
  error?: string
  operationIds: string[]
}

export function collectOperationIds(payload: unknown): string[] {
  const found = new Set<string>()

  function visit(value: unknown, keyHint?: string): void {
    if (value == null) return

    if (typeof value === 'string') {
      const normalized = value.trim()
      const fromPath = normalized.match(
        /[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}/i
      )?.[0]
      const likelyOperationId = (keyHint === 'operationId' || keyHint === 'id') && GUID_REGEX.test(normalized)
      if (likelyOperationId) {
        found.add(normalized)
      } else if (fromPath && GUID_REGEX.test(fromPath)) {
        found.add(fromPath)
      }
      return
    }

    if (Array.isArray(value)) {
      for (const item of value) visit(item)
      return
    }

    if (typeof value === 'object') {
      for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
        visit(v, k)
      }
    }
  }

  visit(payload)
  return Array.from(found)
}

function getCsrfTokenFromCookie(): string | null {
  if (typeof document === 'undefined') return null

  for (const name of getCsrfCookieCandidates()) {
    const cookie = document.cookie.split('; ').find((entry) => entry.startsWith(`${name}=`))

    if (cookie) {
      const value = decodeURIComponent(cookie.split('=')[1] ?? '')
      const token = value.split('|')[0] || null
      if (token) return token
    }
  }

  return null
}

export async function getCsrfToken(): Promise<string | null> {
  const cookieToken = getCsrfTokenFromCookie()
  if (cookieToken) return cookieToken

  try {
    const response = await fetch('/api/auth/csrf')
    if (!response.ok) return null

    const data = (await response.json()) as { csrfToken?: string }
    return data.csrfToken || null
  } catch {
    return null
  }
}

/**
 * Runs a CSRF-protected environment group mutation and surfaces any long-running
 * operation IDs the response carries so callers can poll them afterwards.
 */
export async function mutateEnvironmentGroup(
  path: string,
  method: 'POST' | 'PUT' | 'DELETE',
  body?: unknown
): Promise<MutationResult> {
  const csrf = await getCsrfToken()
  if (!csrf) {
    return { ok: false, error: 'CSRF token missing. Refresh the page and try again.', operationIds: [] }
  }

  try {
    const response = await fetch(path, {
      method,
      headers: {
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        'x-csrf-token': csrf,
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    })

    const contentType = response.headers.get('content-type') || ''
    const payload = contentType.includes('application/json')
      ? await response.json().catch(() => null)
      : await response.text().catch(() => null)

    const operationIds = payload ? collectOperationIds(payload) : []

    if (!response.ok) {
      const data = typeof payload === 'object' && payload !== null ? (payload as { error?: string }) : {}
      return { ok: false, error: data.error || `HTTP ${response.status}`, operationIds }
    }

    return { ok: true, operationIds }
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Operation failed',
      operationIds: [],
    }
  }
}

/**
 * The environments API returns either a flat record or an ARM-style record with a
 * nested `properties` bag, so read both shapes.
 */
export function normalizeEnvironments(payload: unknown): EnvironmentSummary[] {
  const value = (payload as { value?: unknown })?.value
  if (!Array.isArray(value)) return []

  return value.flatMap((raw) => {
    if (!raw || typeof raw !== 'object') return []
    const record = raw as Record<string, unknown>
    const properties = (record.properties as Record<string, unknown> | undefined) ?? {}

    const id = typeof record.id === 'string' ? record.id.trim() : ''
    if (!id) return []

    const displayName =
      (typeof record.displayName === 'string' && record.displayName) ||
      (typeof properties.displayName === 'string' && properties.displayName) ||
      id

    const parentGroup = properties.parentEnvironmentGroup as Record<string, unknown> | undefined
    const environmentGroupId =
      (typeof record.environmentGroupId === 'string' && record.environmentGroupId) ||
      (typeof properties.environmentGroupId === 'string' && properties.environmentGroupId) ||
      (typeof parentGroup?.id === 'string' && parentGroup.id) ||
      undefined

    return [{ id, displayName, environmentGroupId }]
  })
}
