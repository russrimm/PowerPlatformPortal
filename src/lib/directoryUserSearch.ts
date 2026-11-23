import { describeDataError } from '@/lib/dataStatus'

export interface DirectoryUser {
  id: string
  displayName?: string
  userPrincipalName?: string
  mail?: string
}

/**
 * Outcome of one directory search. A failed or denied search is kept distinct
 * from a search that matched nobody, so an administrator is never told a
 * person does not exist when the directory could not be read.
 */
export type DirectoryUserSearchOutcome =
  | { status: 'results'; users: DirectoryUser[] }
  | { status: 'no-match' }
  | { status: 'failed'; message: string; signInRequired: boolean }

export const DIRECTORY_SEARCH_MIN_LENGTH = 2
const SOURCE = 'Directory search'

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function toDirectoryUser(value: unknown): DirectoryUser | null {
  if (!isRecord(value) || typeof value.id !== 'string' || !value.id) return null
  const optional = (key: 'displayName' | 'userPrincipalName' | 'mail') =>
    typeof value[key] === 'string' ? value[key] as string : undefined
  return {
    id: value.id,
    displayName: optional('displayName'),
    userPrincipalName: optional('userPrincipalName'),
    mail: optional('mail'),
  }
}

function unexpectedDirectoryResponse(): Extract<DirectoryUserSearchOutcome, { status: 'failed' }> {
  return { status: 'failed', message: `${SOURCE}: returned an unexpected response. Try again.`, signInRequired: false }
}

/** Classify a failed `/api/users` response without echoing its error text. */
export function describeUsersApiFailure(
  status: number,
  body: unknown,
  source = SOURCE,
): Extract<DirectoryUserSearchOutcome, { status: 'failed' }> {
  const consentRequired = isRecord(body) && body.consentRequired === true
  return {
    status: 'failed',
    message: describeDataError({ status, consentRequired }, source),
    // Consent gaps need an administrator first; signing in again cannot fix them.
    signInRequired: status === 401 && !consentRequired,
  }
}

/**
 * Search the directory through the portal's delegated `/api/users` route.
 * Abort errors propagate so a superseded search can be ignored by the caller.
 */
export async function searchDirectoryUsers(
  query: string,
  { signal, fetchImpl = fetch }: { signal?: AbortSignal; fetchImpl?: typeof fetch } = {},
): Promise<DirectoryUserSearchOutcome> {
  const params = new URLSearchParams({
    search: query,
    $top: '10',
    $select: 'id,displayName,userPrincipalName,mail',
  })

  let response: Response
  try {
    response = await fetchImpl(`/api/users?${params}`, { signal })
  } catch (error) {
    if (signal?.aborted) throw error
    return describeUsersApiFailure(0, null)
  }

  const body: unknown = await response.json().catch(() => null)
  if (!response.ok) return describeUsersApiFailure(response.status, body)

  if (!isRecord(body) || !Array.isArray(body.value)) {
    return unexpectedDirectoryResponse()
  }
  const users: DirectoryUser[] = []
  for (const entry of body.value) {
    const user = toDirectoryUser(entry)
    if (!user) return unexpectedDirectoryResponse()
    users.push(user)
  }
  return users.length > 0 ? { status: 'results', users } : { status: 'no-match' }
}
