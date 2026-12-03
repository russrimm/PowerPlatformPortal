/**
 * Data fetching functions for Power Platform Environments page
 * Extracted from main page component to reduce file size
 */

import { isDevelopment } from '../constants'
import type { AccessFailure } from '@/lib/accessState'
import { describeCaughtClientError } from '@/lib/clientApiError'
import { classifyAuthFailure, describeFailureMessage, recoverPortalSession } from '@/lib/clientAuthRecovery'

let powerPlatformAuthUnavailable = false

/**
 * Track if we're currently refreshing the session to prevent multiple refresh attempts
 */
let isRefreshing = false
let refreshPromise: Promise<boolean> | null = null

/**
 * Attempt to refresh the session token silently
 * @returns true if refresh succeeded, false otherwise
 */
async function attemptTokenRefresh(): Promise<boolean> {
  if (typeof window === 'undefined') return false
  
  // If already refreshing, wait for that to complete
  if (isRefreshing && refreshPromise) {
    return refreshPromise
  }
  
  isRefreshing = true
  refreshPromise = (async () => {
    try {
      // Trigger NextAuth session refresh by calling the session endpoint
      const response = await fetch('/api/auth/session', {
        method: 'GET',
        credentials: 'include',
      })
      
      if (response.ok) {
        const session = await response.json()
        // If we got a valid session back, the token was refreshed
        return !!session?.user
      }
      return false
    } catch (error) {
      console.error('[Token Refresh] Failed:', error)
      return false
    } finally {
      isRefreshing = false
      refreshPromise = null
    }
  })()
  
  return refreshPromise
}

/**
 * Thrown by `fetchJson` for a failed response. It keeps the HTTP status and the
 * parsed body, so a caller can explain the failure from the server's own flags
 * instead of showing only the message text.
 */
export class FetchJsonError extends Error {
  readonly status: number
  readonly body: unknown
  constructor(message: string, status: number, body: unknown) {
    super(message)
    this.name = 'FetchJsonError'
    this.status = status
    this.body = body
  }
}

/**
 * Fetches JSON from a URL with error handling
 * Automatically attempts token refresh on 401 errors before redirecting to sign in
 * @param url - The URL to fetch from
 * @param retryCount - Internal retry counter to prevent infinite loops
 * @returns Parsed JSON response
 * @throws FetchJsonError if response is not OK
 */
export async function fetchJson(url: string, retryCount = 0): Promise<any> {
  const res = await fetch(url)
  const contentType = res.headers.get('content-type') || ''
  const text = await res.text()
  let data = null
  if (contentType.includes('application/json')) {
    try { data = JSON.parse(text) } catch {
      // Non-parsable bodies are reported as "Non-JSON response" below
    }
  }
  if (data == null) {
    throw new FetchJsonError(`Non-JSON response (${res.status}): ${text.slice(0, 200)}`, res.status, null)
  }
  if (!res.ok) {
    const authFailure = classifyAuthFailure(res.status, data, 'this request')
    // A 401 that carries a consent or interaction flag is not a portal session
    // expiry, so it never triggers a refresh or sign-in.
    if (authFailure?.kind === 'session' && retryCount === 0) {
      const refreshed = await attemptTokenRefresh()
      
      if (refreshed) {
        // Token refreshed successfully, retry the original request
        return fetchJson(url, retryCount + 1)
      }
      
      // Refresh failed: the shared recovery signs in again and returns to this page
      if (typeof window !== 'undefined') recoverPortalSession()
      throw new FetchJsonError('Authentication required', res.status, data)
    }
    const msg = authFailure?.message || data?.error || data?.message || `HTTP ${res.status}`
    throw new FetchJsonError(msg, res.status, data)
  }
  return data
}

/**
 * Ensures environment details are loaded
 * Fetches environment details and Dataverse organization data
 */
export async function ensureEnvDetails(
  env: any,
  envTransient: any,
  setEnvTransient: (updater: (prev: any) => any) => void
): Promise<void> {
  const key = env.id || env.name
  if (!key) return
  if (envTransient[key]?.detailsLoaded) return
  
  try {
    let detail = null
    let lastErr = null
    
    for (const attempt of [
      env.name ? { url: `/api/power-platform/environments?name=${encodeURIComponent(env.name)}` } : null,
      env.id ? { url: `/api/power-platform/environments?id=${encodeURIComponent(env.id)}` } : null,
    ].filter(Boolean)) {
      try {
        const res = await fetch((attempt as any).url)
        if (!res.ok) { lastErr = new Error(`HTTP ${res.status}`); continue }
        const json = await res.json()
        if (json?.error) { lastErr = new Error(json.error); continue }
        detail = json
        break
      } catch (e) {
        lastErr = e
      }
    }
    
    if (!detail) throw lastErr || new Error(`Failed to load details for ${key}`)
    
    // Fetch additional organization data from Dataverse if available
    let orgData = null
    if (detail?.properties?.linkedEnvironmentMetadata?.instanceUrl) {
      try {
        const instanceUrl = detail.properties.linkedEnvironmentMetadata.instanceUrl
        const orgRes = await fetch(`/api/power-platform/dataverse/organization?instanceUrl=${encodeURIComponent(instanceUrl)}`)
        
        if (orgRes.ok) {
          orgData = await orgRes.json()
        } else {
          const errorData = await orgRes.json().catch(() => ({ error: 'Unknown error' }))
          // Handle 403 Forbidden - application doesn't have Dataverse permissions or user not authorized
          if (orgRes.status === 403) {
            if (isDevelopment) console.log('[Dataverse Org] 403 Forbidden - insufficient permissions or access denied')
            orgData = { accessDenied: true, reason: errorData.helpText || 'Access denied to Dataverse organization' }
          } else {
            // Check for "not a member" error - this is expected for environments you don't have access to
            const isAccessDenied = errorData?.details?.error?.message?.includes('not a member of the organization') ||
                                   errorData?.details?.error?.code === '0x80072560'
            if (isAccessDenied) {
              if (isDevelopment) console.log('[Dataverse Org] Access denied (user not a member) - skipping org data')
              // Store a flag indicating access was denied
              orgData = { accessDenied: true, reason: 'User is not a member of this organization' }
            }
          }
        }
      } catch {
        // Org data is optional; the card renders without it
      }
    }

    // Fetch environment management settings and keep them at the top level of detail.
    // This keeps rendering simple for environment-level views without drilling into nested objects.
    let environmentManagementSettings: Record<string, unknown> | null = null
    try {
      const settingsEnvId = detail?.name || env?.name || env?.id
      if (settingsEnvId && !String(settingsEnvId).startsWith('Default-')) {
        const settingsRes = await fetch(
          `/api/power-platform/environment-management-settings?environmentId=${encodeURIComponent(String(settingsEnvId))}`
        )

        if (settingsRes.ok) {
          const settingsJson = await settingsRes.json()
          const firstItem = Array.isArray(settingsJson?.value)
            ? settingsJson.value[0]
            : (settingsJson?.value || settingsJson)

          if (firstItem && typeof firstItem === 'object') {
            environmentManagementSettings = firstItem as Record<string, unknown>
          }
        }
      }
    } catch {
      // Best effort only; settings are optional and should not block environment rendering.
    }
    
    setEnvTransient(prev => ({ 
      ...prev, 
      [key]: { 
        ...(prev[key] || {}), 
        detailsLoaded: true, 
        detail: environmentManagementSettings
          ? { ...detail, environmentManagementSettings }
          : detail,
        environmentManagementSettings,
        orgData 
      } 
    }))
  } catch (e) {
    // detailsLoaded stays unset so a later expand retries; leave a diagnostic trail
    console.warn('[Environments] Failed to load environment details:', e instanceof Error ? e.message : e)
  }
}

/**
 * Turns a failed transcripts request into the modal's error state: a plain-language
 * message for display, plus the status and body so the modal can explain an access
 * problem (for example a missing Dataverse security role) from the server's own flags.
 */
function describeTranscriptsFailure(error: unknown): { message: string; failure: AccessFailure | null } {
  const subject = 'conversation transcripts'
  if (error instanceof FetchJsonError) {
    return {
      message: describeFailureMessage(error.status, error.body, subject),
      failure: { status: error.status, body: error.body },
    }
  }
  return { message: describeCaughtClientError(error, subject).message, failure: null }
}

/**
 * Fetches conversation transcripts from Dataverse
 */
export async function fetchConversationTranscripts(
  instanceUrl: string,
  setConversationModal: (updater: any) => void
): Promise<void> {
  setConversationModal((prev: any) => ({ ...prev, loading: true, error: null, failure: null, instanceUrl }))
  
  try {
    const params = new URLSearchParams({
      instanceUrl,
      '$select': 'conversationtranscriptid,name,content,createdon,modifiedon,_ownerid_value,_bot_conversationtranscriptid_value',
      '$orderby': 'createdon desc'
    })
    const json = await fetchJson(`/api/power-platform/dataverse/conversationtranscripts?${params.toString()}`)
    const items = Array.isArray(json?.value) ? json.value : []
    setConversationModal({ 
      open: true, 
      items, 
      title: 'Conversation Transcripts', 
      loading: false, 
      error: null, 
      failure: null,
      instanceUrl 
    })
  } catch (e: unknown) {
    const { message, failure } = describeTranscriptsFailure(e)
    setConversationModal({ 
      open: true, 
      items: [], 
      title: 'Conversation Transcripts', 
      loading: false, 
      error: message, 
      failure,
      instanceUrl 
    })
  }
}

/**
 * Loads all inventory query results automatically
 * Fetches environment counts, owner counts, and recent resources
 */
export async function loadAllInventoryQueries(
  environmentsData: any,
  setInventoryQueryResults: (updater: any) => void
): Promise<void> {
  if (powerPlatformAuthUnavailable) {
    setInventoryQueryResults({
      environmentCount: { loading: false, data: null, error: 'Authentication required' },
      ownerCount: { loading: false, data: null, error: 'Authentication required' },
      recentResources: { loading: false, data: null, error: 'Authentication required' },
    })
    return
  }

  const queryTypes = ['environmentCount', 'ownerCount', 'recentResources']
  
  // Set loading state immediately
  const loadingState: Record<string, any> = {}
  queryTypes.forEach(qt => {
    loadingState[qt] = { loading: true, data: null, error: null }
  })
  setInventoryQueryResults(loadingState)
  
  // Create environment name lookup from current environments data
  const environmentLookup: Record<string, string> = {}
  if (environmentsData?.value) {
    environmentsData.value.forEach((env: any) => {
      const envId = env.name || env.id
      if (envId) {
        environmentLookup[envId.toLowerCase()] = env.properties?.displayName || env.displayName || envId
      }
    })
  }
  
  // Load all queries in parallel
  const promises = queryTypes.map(async (queryType) => {
    try {
      const response = await fetch('/api/power-platform/inventory-query', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ queryType })
      })
      const json = await response.json()
      
      // Handle authentication errors gracefully
      if (!response.ok) {
        if (response.status === 401 && (json.requiresAuth || json.error === 'reauth_required')) {
          const message = json.consentRequired
            ? 'Power Platform API consent is required. Ask a Microsoft Entra administrator to grant the required delegated permissions.'
            : 'Authentication required'
          console.log(`[Inventory Query] ${queryType}: ${message}`)
          powerPlatformAuthUnavailable = true
          return {
            queryType,
            data: null,
            error: message,
            requiresAuth: true
          }
        }
        if ((response.status === 403 || response.status === 400) && json.notAvailable) {
          // No admin permission or unsupported query — treat as non-fatal
          console.log(`[Inventory Query] ${queryType}: ${json.message}`)
          return {
            queryType,
            data: null,
            error: json.message || json.error,
            notAvailable: true
          }
        }
        throw new Error(json.error || 'Failed to fetch data')
      }
      
      // Translate GUIDs to friendly names
      let processedData = Array.isArray(json.data) ? json.data : []
      
      if (queryType === 'environmentCount') {
        // Translate environment GUIDs to display names
        processedData = processedData.map((item: any) => ({
          ...item,
          friendlyName: environmentLookup[item.environmentId?.toLowerCase()] || item.environmentId || 'Unknown'
        }))
      } else if (queryType === 'ownerCount') {
        // For owners, try to fetch display names from Graph API
        const ownerIds = processedData.map((item: any) => item.ownerId).filter(Boolean)
        const ownerNames: Record<string, string> = {}
        
        // Fetch owner names in batch if possible
        try {
          const batchResponse = await fetch('/api/graph/get-users-by-ids', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ ids: ownerIds })
          })
          if (batchResponse.ok) {
            const batchJson = await batchResponse.json()
            if (batchJson.map) {
              // API returns { map: { id -> { displayName, userPrincipalName, mail } } }
              Object.entries(batchJson.map).forEach(([id, user]: [string, any]) => {
                ownerNames[id] = user.displayName || user.userPrincipalName || id
              })
            }
          }
        } catch {
          // Owner names are optional; rows fall back to the owner ID
        }
        
        processedData = processedData.map((item: any) => ({
          ...item,
          friendlyName: ownerNames[item.ownerId] || item.ownerId || 'Unknown'
        }))
      }
      
      return { queryType, data: processedData, error: null }
    } catch (e: any) {
      return { queryType, data: null, error: e.message }
    }
  })
  
  const results = await Promise.all(promises)
  
  // Update state with all results
  const newState: Record<string, any> = {}
  results.forEach((result) => {
    // Guard against undefined results
    if (result && result.queryType) {
      const { queryType, data, error } = result
      newState[queryType] = { loading: false, data, error }
    }
  })
  
  setInventoryQueryResults(newState)
}

/**
 * Logs storage snapshots for all environments
 * Called after data load to track storage consumption over time
 */
export async function logStorageSnapshots(data: any): Promise<void> {
  if (powerPlatformAuthUnavailable) {
    return
  }

  if (!data?.value || !Array.isArray(data.value)) {
    return
  }
  
  const snapshots: any[] = []
  for (const env of data.value) {
    const hasCapacity = Array.isArray(env.properties?.capacity)
    if (!hasCapacity) continue
    
    const storageData = { database: null as number | null, log: null as number | null, file: null as number | null }
    env.properties.capacity.forEach((cap: any) => {
      const type = String(cap.capacityType || '').toLowerCase()
      const actual = Number(cap.actualConsumption) || 0
      if (type.includes('database')) storageData.database = actual
      else if (type.includes('log')) storageData.log = actual
      else if (type.includes('file')) storageData.file = actual
    })

    snapshots.push({
      envId: env.name || env.id,
      envName: env.properties?.displayName || env.properties?.friendlyName || 'Unknown',
      database: storageData.database,
      log: storageData.log,
      file: storageData.file
    })
  }

  if (snapshots.length > 0) {
    try {
      const response = await fetch('/api/power-platform/storage-history', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ snapshots })
      })
      if (response.status === 401) {
        powerPlatformAuthUnavailable = true
      }
      if (response.ok) {
        const result = await response.json()
        if (isDevelopment) console.log('[Storage] Storage snapshots logged successfully:', result.message)
      } else {
        if (isDevelopment) {
          console.warn('[Storage] Storage history API unavailable (status:', response.status + '). This is non-critical.')
        }
      }
    } catch (err: any) {
      if (isDevelopment) {
        console.warn('[Storage] Storage history logging skipped:', err.message)
      }
    }
  }
}
