/**
 * Diagnostics Store
 *
 * Server-side in-memory circular buffer recording outgoing Graph API calls.
 * Lives in globalThis so it survives Next.js Turbopack hot-reloads and is
 * shared across all concurrent requests in a single Node.js process.
 *
 * Data is intentionally non-persistent (process memory only) — suitable for
 * live diagnostics and debugging, not long-term audit logging.
 */

export interface GraphApiCall {
  id: string
  url: string
  /** Relative Graph path (e.g. /me/mailFolders/Inbox/messages) */
  path: string
  method: string
  status: number | null
  durationMs: number
  timestamp: string // ISO 8601
  category: ApiCategory
  /** Non-null only on network-level failure (not HTTP errors) */
  error?: string
}

export type ApiCategory =
  | 'email'
  | 'calendar'
  | 'teams'
  | 'onedrive'
  | 'users'
  | 'groups'
  | 'devices'
  | 'identity'
  | 'security'
  | 'reports'
  | 'other'

interface DiagnosticsState {
  calls: GraphApiCall[]
  maxCalls: number
  /** Monotonically increasing counter for IDs */
  counter: number
}

// Augment globalThis so TypeScript is happy
declare global {
  // eslint-disable-next-line no-var
  var __diagnosticsStore: DiagnosticsState | undefined
}

const MAX_CALLS = 100

function getStore(): DiagnosticsState {
  if (!globalThis.__diagnosticsStore) {
    globalThis.__diagnosticsStore = { calls: [], maxCalls: MAX_CALLS, counter: 0 }
  }
  return globalThis.__diagnosticsStore
}

/** Derive a short display path from a full Graph URL */
function extractPath(url: string): string {
  try {
    const u = new URL(url)
    return u.pathname + (u.search ? u.search.slice(0, 120) : '')
  } catch {
    return url.slice(0, 200)
  }
}

/** Map a Graph path to a high-level category */
export function categorize(path: string): ApiCategory {
  const p = path.toLowerCase()
  if (
    p.includes('/mailfolder') ||
    p.includes('/messages') ||
    p.includes('/me/mail') ||
    p.includes('/mail/')
  )
    return 'email'
  if (p.includes('/calendarview') || p.includes('/calendar'))
    return 'calendar'
  if (
    p.includes('/joinedteams') ||
    p.startsWith('/teams') ||
    p.includes('/team/') ||
    p.includes('/chats')
  )
    return 'teams'
  if (p.includes('/drive') || p.includes('/onedrive'))
    return 'onedrive'
  if (p.startsWith('/users') || p.includes('/me/') || p === '/me')
    return 'users'
  if (p.startsWith('/groups') || p.includes('/group/'))
    return 'groups'
  if (
    p.includes('/devicemanagement') ||
    p.includes('/manageddevice') ||
    p.startsWith('/devices')
  )
    return 'devices'
  if (
    p.startsWith('/identity') ||
    p.includes('/conditionalacc') ||
    p.includes('/identitygovernance') ||
    p.includes('/riskyuser')
  )
    return 'identity'
  if (p.startsWith('/security') || p.includes('/securescore') || p.includes('/alerts'))
    return 'security'
  if (p.startsWith('/reports') || p.includes('/authenticationmethods/userregistration'))
    return 'reports'
  return 'other'
}

/** Record a completed (or failed) Graph API call */
export function recordCall(params: {
  url: string
  method: string
  status: number | null
  durationMs: number
  error?: string
}): void {
  const store = getStore()
  const path = extractPath(params.url)
  const call: GraphApiCall = {
    id: String(++store.counter),
    url: params.url,
    path,
    method: params.method.toUpperCase(),
    status: params.status,
    durationMs: Math.round(params.durationMs),
    timestamp: new Date().toISOString(),
    category: categorize(path),
    ...(params.error ? { error: params.error } : {}),
  }

  store.calls.unshift(call) // newest first
  if (store.calls.length > store.maxCalls) {
    store.calls.length = store.maxCalls
  }
}

/** Return a snapshot of the current diagnostics state */
export function getSnapshot(): {
  calls: GraphApiCall[]
  lastPerCategory: Partial<Record<ApiCategory, GraphApiCall>>
  totalCalls: number
  errorCalls: number
} {
  const store = getStore()
  const calls = [...store.calls]

  const lastPerCategory: Partial<Record<ApiCategory, GraphApiCall>> = {}
  for (const c of calls) {
    if (!lastPerCategory[c.category]) {
      lastPerCategory[c.category] = c
    }
  }

  return {
    calls,
    lastPerCategory,
    totalCalls: store.counter,
    errorCalls: calls.filter((c) => c.status !== null && c.status >= 400).length,
  }
}

/** Clear all recorded calls */
export function clearDiagnostics(): void {
  const store = getStore()
  store.calls = []
  store.counter = 0
}
