/**
 * Modal data loaders
 * Functions for loading data into modals (flows, apps, solutions, etc.)
 */

import { showResultDialog } from '@/app/components/Toast'
import { classifyAuthFailure, describeFailureMessage, recoverPortalSession } from '@/lib/clientAuthRecovery'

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
 * Fetch with automatic token refresh on 401 errors
 */
async function fetchWithRefresh(url: string, retryCount = 0): Promise<Response> {
  const response = await fetch(url)
  
  if (response.status === 401 && retryCount === 0) {
    const refreshed = await attemptTokenRefresh()
    
    if (refreshed) {
      // Token refreshed successfully, retry the original request
      return fetchWithRefresh(url, retryCount + 1)
    }
  }
  
  return response
}

/**
 * Load flows for an environment and open the flows modal
 */
export async function loadFlowsModal(
  environmentId: string,
  setFlowsModal: (modal: any) => void
): Promise<void> {
  setFlowsModal({ 
    open: true, 
    items: [], 
    title: 'Flows', 
    loading: true, 
    error: null, 
    requiresAuth: false, 
    environmentId, 
    connectors: [], 
    users: {} 
  })
  
  try {
    const flowsUrl = `/api/power-platform/flows?environmentId=${encodeURIComponent(environmentId)}`
    const [flowsResponse, connectorsResponse] = await Promise.all([
      fetchWithRefresh(flowsUrl),
      fetchWithRefresh(`/api/power-platform/connectors?environmentId=${encodeURIComponent(environmentId)}`)
    ])
    const flowsJson = await flowsResponse.json()
    const connectorsJson = await connectorsResponse.json()
    
    if (!flowsResponse.ok) {
      if (classifyAuthFailure(flowsResponse.status, flowsJson, 'flows')?.kind === 'session') {
        setFlowsModal({ 
          open: false, 
          items: [], 
          title: 'Flows', 
          loading: false, 
          error: null, 
          requiresAuth: false, 
          environmentId, 
          connectors: [] 
        })
        recoverPortalSession()
      } else if (flowsJson.isDisabledEnvironment) {
        setFlowsModal({ 
          open: true, 
          items: [], 
          title: 'Flows', 
          loading: false, 
          error: flowsJson.error || 'Environment is disabled',
          errorDetails: flowsJson.details, 
          helpText: flowsJson.helpText,
          isDisabledEnvironment: true, 
          requiresAuth: false, 
          environmentId, 
          connectors: [] 
        })
      } else {
        setFlowsModal({ 
          open: true, 
          items: [], 
          title: 'Flows', 
          loading: false, 
          error: describeFailureMessage(flowsResponse.status, flowsJson, 'flows'), 
          requiresAuth: false, 
          environmentId, 
          connectors: [] 
        })
      }
      return
    }
    
    const items = Array.isArray(flowsJson?.value) ? flowsJson.value : []
    const sorted = [...items].sort((a, b) => {
      const aName = a?.properties?.displayName || a?.name || ''
      const bName = b?.properties?.displayName || b?.name || ''
      return aName.localeCompare(bName)
    })
    const connectors = connectorsResponse.ok && Array.isArray(connectorsJson?.value) ? connectorsJson.value : []
    
    setFlowsModal({ 
      open: true, 
      items: sorted, 
      title: 'Flows', 
      loading: false, 
      error: null, 
      requiresAuth: false, 
      environmentId, 
      connectors, 
      users: {} 
    })
  } catch (e) {
    setFlowsModal({ 
      open: true, 
      items: [], 
      title: 'Flows', 
      loading: false, 
      error: e instanceof Error ? e.message : String(e), 
      requiresAuth: false, 
      environmentId, 
      connectors: [], 
      users: {} 
    })
  }
}

/**
 * Load flows using legacy API for an environment and open the flows modal
 */
export async function loadFlowsLegacyModal(
  environmentId: string,
  setFlowsModal: (modal: any) => void
): Promise<void> {
  setFlowsModal({ 
    open: true, 
    items: [], 
    title: 'Flows (Legacy)', 
    loading: true, 
    error: null, 
    requiresAuth: false, 
    environmentId, 
    connectors: [], 
    users: {},
    isLegacy: true
  })
  
  try {
    const flowsUrl = `/api/power-platform/flows-legacy?environmentId=${encodeURIComponent(environmentId)}`
    const [flowsResponse, connectorsResponse] = await Promise.all([
      fetchWithRefresh(flowsUrl),
      fetchWithRefresh(`/api/power-platform/connectors?environmentId=${encodeURIComponent(environmentId)}`)
    ])
    const flowsJson = await flowsResponse.json()
    const connectorsJson = await connectorsResponse.json()
    
    if (!flowsResponse.ok) {
      if (classifyAuthFailure(flowsResponse.status, flowsJson, 'flows')?.kind === 'session') {
        setFlowsModal({ 
          open: false, 
          items: [], 
          title: 'Flows (Legacy)', 
          loading: false, 
          error: null, 
          requiresAuth: false, 
          environmentId, 
          connectors: [],
          isLegacy: true
        })
        recoverPortalSession()
      } else if (flowsJson.isDisabledEnvironment) {
        setFlowsModal({ 
          open: true, 
          items: [], 
          title: 'Flows (Legacy)', 
          loading: false, 
          error: flowsJson.error || 'Environment is disabled',
          errorDetails: flowsJson.details, 
          helpText: flowsJson.helpText,
          isDisabledEnvironment: true, 
          requiresAuth: false, 
          environmentId, 
          connectors: [],
          isLegacy: true
        })
      } else {
        setFlowsModal({ 
          open: true, 
          items: [], 
          title: 'Flows (Legacy)', 
          loading: false, 
          error: describeFailureMessage(flowsResponse.status, flowsJson, 'flows'), 
          requiresAuth: false, 
          environmentId, 
          connectors: [],
          isLegacy: true
        })
      }
      return
    }
    
    const items = Array.isArray(flowsJson?.value) ? flowsJson.value : []
    const sorted = [...items].sort((a, b) => {
      const aName = a?.properties?.displayName || a?.name || ''
      const bName = b?.properties?.displayName || b?.name || ''
      return aName.localeCompare(bName)
    })
    const connectors = connectorsResponse.ok && Array.isArray(connectorsJson?.value) ? connectorsJson.value : []
    
    setFlowsModal({ 
      open: true, 
      items: sorted, 
      title: 'Flows (Legacy)', 
      loading: false, 
      error: null, 
      requiresAuth: false, 
      environmentId, 
      connectors, 
      users: {},
      isLegacy: true
    })
  } catch (e) {
    setFlowsModal({ 
      open: true, 
      items: [], 
      title: 'Flows (Legacy)', 
      loading: false, 
      error: e instanceof Error ? e.message : String(e), 
      requiresAuth: false, 
      environmentId, 
      connectors: [], 
      users: {},
      isLegacy: true
    })
  }
}

/**
 * Load desktop flows for an environment and open the flows modal
 */
export async function loadDesktopFlowsModal(
  environmentId: string,
  setFlowsModal: (modal: any) => void
): Promise<void> {
  setFlowsModal({
    open: true,
    items: [],
    title: 'Desktop Flows',
    loading: true,
    error: null,
    requiresAuth: false,
    environmentId,
    connectors: [],
    users: {},
    isDesktop: true,
  })

  try {
    const desktopFlowsUrl = `/api/power-platform/desktop-flows?environmentId=${encodeURIComponent(environmentId)}`
    const desktopFlowsResponse = await fetchWithRefresh(desktopFlowsUrl)
    const desktopFlowsJson = await desktopFlowsResponse.json()

    if (!desktopFlowsResponse.ok) {
      if (classifyAuthFailure(desktopFlowsResponse.status, desktopFlowsJson, 'desktop flows')?.kind === 'session') {
        setFlowsModal({
          open: false,
          items: [],
          title: 'Desktop Flows',
          loading: false,
          error: null,
          requiresAuth: false,
          environmentId,
          connectors: [],
          isDesktop: true,
        })
        recoverPortalSession()
      } else if (desktopFlowsJson.isDisabledEnvironment) {
        setFlowsModal({
          open: true,
          items: [],
          title: 'Desktop Flows',
          loading: false,
          error: desktopFlowsJson.error || 'Environment is disabled',
          errorDetails: desktopFlowsJson.details,
          helpText: desktopFlowsJson.helpText,
          isDisabledEnvironment: true,
          requiresAuth: false,
          environmentId,
          connectors: [],
          users: {},
          isDesktop: true,
        })
      } else {
        setFlowsModal({
          open: true,
          items: [],
          title: 'Desktop Flows',
          loading: false,
          error: describeFailureMessage(desktopFlowsResponse.status, desktopFlowsJson, 'desktop flows'),
          requiresAuth: false,
          environmentId,
          connectors: [],
          users: {},
          isDesktop: true,
        })
      }
      return
    }

    const itemsRaw = Array.isArray(desktopFlowsJson?.value) ? desktopFlowsJson.value : []
    const mapped = itemsRaw.map((f: any) => ({
      ...f,
      workflowId: f.workflowId || f.workflowid,
      createdOn: f.createdOn || f.createdon,
      modifiedOn: f.modifiedOn || f.modifiedon,
      stateCode: f.stateCode || f.statecode,
      statusCode: f.statusCode || f.statuscode,
    }))

    const sorted = [...mapped].sort((a: any, b: any) => {
      const aName = a?.name || ''
      const bName = b?.name || ''
      return aName.localeCompare(bName)
    })

    setFlowsModal({
      open: true,
      items: sorted,
      title: 'Desktop Flows',
      loading: false,
      error: null,
      requiresAuth: false,
      environmentId,
      connectors: [],
      users: {},
      isDesktop: true,
    })
  } catch (e) {
    setFlowsModal({
      open: true,
      items: [],
      title: 'Desktop Flows',
      loading: false,
      error: e instanceof Error ? e.message : String(e),
      requiresAuth: false,
      environmentId,
      connectors: [],
      users: {},
      isDesktop: true,
    })
  }
}

/**
 * Load apps for an environment and open the apps modal
 */
export async function loadAppsModal(
  environmentId: string,
  setAppsModal: (modal: any) => void
): Promise<void> {
  setAppsModal({ 
    open: true, 
    items: [], 
    title: 'Power Apps', 
    loading: true, 
    error: null, 
    requiresAuth: false, 
    environmentId, 
    users: {} 
  })
  
  try {
    const appsResponse = await fetchWithRefresh(`/api/power-platform/apps?environmentId=${encodeURIComponent(environmentId)}`)
    const appsJson = await appsResponse.json()
    
    if (!appsResponse.ok) {
      if (classifyAuthFailure(appsResponse.status, appsJson, 'apps')?.kind === 'session') {
        setAppsModal({ 
          open: false, 
          items: [], 
          title: 'Power Apps', 
          loading: false, 
          error: null, 
          requiresAuth: false, 
          environmentId, 
          users: {} 
        })
        recoverPortalSession()
      } else {
        setAppsModal({ 
          open: true, 
          items: [], 
          title: 'Power Apps', 
          loading: false, 
          error: describeFailureMessage(appsResponse.status, appsJson, 'apps'), 
          requiresAuth: false, 
          environmentId, 
          users: {} 
        })
      }
      return
    }
    
    const items = Array.isArray(appsJson?.value) ? appsJson.value : []
    const sorted = [...items].sort((a, b) => {
      const aName = a?.properties?.displayName || a?.name || ''
      const bName = b?.properties?.displayName || b?.name || ''
      return aName.localeCompare(bName)
    })
    
    // Fetch user display names for app owners
    const ownerIds = [...new Set(sorted.map(a => a.properties?.owner?.id || a.owner).filter(Boolean))]
    const users: Record<string, string> = {}
    
    if (ownerIds.length > 0) {
      try {
        const userPromises = ownerIds.map(async (userId) => {
          try {
            const userResponse = await fetch(`/api/graph/users/${encodeURIComponent(userId)}`)
            if (userResponse.ok) {
              const userData = await userResponse.json()
              return { id: userId, displayName: userData.displayName || userData.userPrincipalName || userId }
            }
          } catch (err) {
            console.error('Failed to fetch user:', userId, err)
          }
          return { id: userId, displayName: userId }
        })
        const userResults = await Promise.all(userPromises)
        userResults.forEach(u => { users[u.id] = u.displayName })
      } catch (err) {
        console.error('Failed to fetch user info:', err)
      }
    }
    
    setAppsModal({ 
      open: true, 
      items: sorted, 
      title: 'Power Apps', 
      loading: false, 
      error: null, 
      requiresAuth: false, 
      environmentId, 
      users,
      typeStatus: Array.isArray(appsJson?.typeStatus) ? appsJson.typeStatus : undefined,
    })
  } catch (e) {
    setAppsModal({ 
      open: true, 
      items: [], 
      title: 'Power Apps', 
      loading: false, 
      error: e instanceof Error ? e.message : String(e), 
      requiresAuth: false, 
      environmentId, 
      users: {} 
    })
  }
}

function isModelDrivenApp(app: any): boolean {
  const type = String(app.type || '').toLowerCase()
  const tags = app.tags || {}
  const primaryFormFactor = String(tags.primaryFormFactor || '').toLowerCase()
  return (
    type.includes('modeldriven') ||
    type.includes('model-driven') ||
    type.includes('dynamics') ||
    type === 'microsoft.dynamics/apps' ||
    primaryFormFactor === 'desktop' ||
    Boolean(app.appUris?.documentUri?.value?.includes('dynamics.com'))
  )
}

async function fetchAndFilterAppsModal(
  environmentId: string,
  setAppsModal: (modal: any) => void,
  title: string,
  filterFn: (app: any) => boolean
): Promise<void> {
  setAppsModal({ open: true, items: [], title, loading: true, error: null, requiresAuth: false, environmentId, users: {} })

  try {
    const appsResponse = await fetchWithRefresh(`/api/power-platform/apps?environmentId=${encodeURIComponent(environmentId)}`)
    const appsJson = await appsResponse.json()

    if (!appsResponse.ok) {
      if (classifyAuthFailure(appsResponse.status, appsJson, 'apps')?.kind === 'session') {
        setAppsModal({ open: false, items: [], title, loading: false, error: null, requiresAuth: false, environmentId, users: {} })
        recoverPortalSession()
      } else {
        setAppsModal({ open: true, items: [], title, loading: false, error: describeFailureMessage(appsResponse.status, appsJson, 'apps'), requiresAuth: false, environmentId, users: {} })
      }
      return
    }

    const allItems: any[] = Array.isArray(appsJson?.value) ? appsJson.value : []
    const filtered = allItems.filter(filterFn)
    const sorted = [...filtered].sort((a, b) => {
      const aName = a?.properties?.displayName || a?.name || ''
      const bName = b?.properties?.displayName || b?.name || ''
      return aName.localeCompare(bName)
    })

    const ownerIds = [...new Set(sorted.map((a: any) => a.properties?.owner?.id || a.owner).filter(Boolean))] as string[]
    const users: Record<string, string> = {}
    if (ownerIds.length > 0) {
      try {
        const userResults = await Promise.all(ownerIds.map(async (userId) => {
          try {
            const r = await fetch(`/api/graph/users/${encodeURIComponent(userId)}`)
            if (r.ok) {
              const d = await r.json()
              return { id: userId, displayName: d.displayName || d.userPrincipalName || userId }
            }
          } catch { /* ignore */ }
          return { id: userId, displayName: userId }
        }))
        userResults.forEach(u => { users[u.id] = u.displayName })
      } catch { /* ignore */ }
    }

    setAppsModal({ open: true, items: sorted, title, loading: false, error: null, requiresAuth: false, environmentId, users, typeStatus: Array.isArray(appsJson?.typeStatus) ? appsJson.typeStatus : undefined })
  } catch (e) {
    setAppsModal({ open: true, items: [], title, loading: false, error: e instanceof Error ? e.message : String(e), requiresAuth: false, environmentId, users: {} })
  }
}

export async function loadCanvasAppsModal(
  environmentId: string,
  setAppsModal: (modal: any) => void
): Promise<void> {
  await fetchAndFilterAppsModal(environmentId, setAppsModal, 'Canvas Apps', (app) => !isModelDrivenApp(app))
}

export async function loadModelDrivenAppsModal(
  environmentId: string,
  setAppsModal: (modal: any) => void,
  instanceUrl?: string | null
): Promise<void> {
  setAppsModal({ open: true, items: [], title: 'Model-Driven Apps', loading: true, error: null, requiresAuth: false, environmentId, instanceUrl: instanceUrl || null, users: {} })
  try {
    const res = await fetchWithRefresh(`/api/power-platform/dataverse/model-driven-apps?environmentId=${encodeURIComponent(environmentId)}`)
    const json = await res.json()
    if (classifyAuthFailure(res.status, json, 'model-driven apps')?.kind === 'session') {
      setAppsModal({ open: false, items: [], title: 'Model-Driven Apps', loading: false, error: null, requiresAuth: false, environmentId, users: {} })
      recoverPortalSession()
      return
    }
    if (!res.ok) {
      setAppsModal({ open: true, items: [], title: 'Model-Driven Apps', loading: false, error: describeFailureMessage(res.status, json, 'model-driven apps'), requiresAuth: false, environmentId, users: {} })
      return
    }
    // Route already normalizes to AppsModal interface shape
    const items = Array.isArray(json?.value) ? json.value : []

    // Resolve owner and lastModifiedBy GUIDs to display names via Graph
    const userIds = [
      ...new Set([
        ...items.map((a: any) => a.properties?.owner?.id).filter(Boolean),
        ...items.map((a: any) => a.properties?.lastModifiedById).filter(Boolean),
      ]),
    ] as string[]
    const users: Record<string, string> = {}
    if (userIds.length > 0) {
      await Promise.all(
        userIds.map(async (id) => {
          try {
            const r = await fetch(`/api/graph/users/${encodeURIComponent(id)}`)
            if (r.ok) {
              const d = await r.json()
              users[id] = d.displayName || d.userPrincipalName || id
            } else {
              users[id] = id
            }
          } catch {
            users[id] = id
          }
        })
      )
    }

    setAppsModal({ open: true, items, title: 'Model-Driven Apps', loading: false, error: null, requiresAuth: false, environmentId, instanceUrl: instanceUrl || null, users })
  } catch (e: any) {
    setAppsModal({ open: true, items: [], title: 'Model-Driven Apps', loading: false, error: e?.message || String(e), requiresAuth: false, environmentId, instanceUrl: instanceUrl || null, users: {} })
  }
}

/**
 * Load solutions for an environment and open the solutions modal
 */
export async function loadSolutionsModal(
  instanceUrl: string,
  setSolutionsModal: (modal: any) => void,
  environmentId?: string | null
): Promise<void> {
  try {
    const response = await fetchWithRefresh(`/api/power-platform/dataverse/solutions?instanceUrl=${encodeURIComponent(instanceUrl)}`)
    const json = await response.json()
    
    if (!response.ok) {
      if (classifyAuthFailure(response.status, json, 'solutions')?.kind === 'session') {
        recoverPortalSession()
        return
      }
      // The route now attempts a delegated (user) token first and falls back
      // to an app-only token, so it returns a fully-worded error for the
      // "neither is a member" case. Just surface whatever the server sent.
      const friendly = json?.code === '0x8004a104'
        ? 'This Dataverse organization is currently disabled or being restored. Try again once the environment is back online.'
        : describeFailureMessage(response.status, json, 'solutions')
      throw new Error(friendly)
    }
    
    const items = Array.isArray(json?.value) ? json.value : (Array.isArray(json) ? json : [])
    const sorted = [...items].sort((a, b) => (a?.friendlyname || '').localeCompare(b?.friendlyname || ''))
    
    setSolutionsModal({
      open: true,
      items: sorted,
      title: 'Solutions',
      instanceUrl,
      environmentId: environmentId ?? null,
      metadataLimited: Boolean(json?.metadataLimited),
      visibleCols: {
        friendlyname: true,
        uniquename: true,
        publisher: true,
        kind: true,
        version: true,
        ismanaged: true,
        createdon: true,
        modifiedon: true,
        installedon: true,
        createdby: true,
        modifiedby: true,
        enabledforsourcecontrolintegration: true,
        sourcecontrolsyncstatus: true,
      },
      showColPicker: false,
    })
  } catch (e) {
    showResultDialog({
      type: 'error',
      title: 'Couldn\u2019t load solutions',
      message: 'We weren\u2019t able to load the solutions for this environment.',
      details: [{ label: 'Reason', value: e instanceof Error ? e.message : String(e) }],
    })
  }
}

/**
 * Load connectors for an environment and open the connectors modal
 */
export async function loadConnectorsModal(
  environmentId: string,
  setConnectorsModal: (modal: any) => void
): Promise<void> {
  setConnectorsModal({ 
    open: true, 
    items: [], 
    title: 'Connectors', 
    loading: true, 
    error: null, 
    environmentId 
  })
  
  try {
    const response = await fetchWithRefresh(`/api/power-platform/connectors?environmentId=${encodeURIComponent(environmentId)}`)
    const json = await response.json()
    
    if (!response.ok) {
      if (classifyAuthFailure(response.status, json, 'connectors')?.kind === 'session') recoverPortalSession()
      throw new Error(describeFailureMessage(response.status, json, 'connectors'))
    }
    
    const items = Array.isArray(json?.value) ? json.value : []
    const sorted = [...items].sort((a, b) => {
      const aName = a?.properties?.displayName || a?.name || ''
      const bName = b?.properties?.displayName || b?.name || ''
      return aName.localeCompare(bName)
    })
    
    setConnectorsModal({ 
      open: true, 
      items: sorted, 
      title: 'Connectors', 
      loading: false, 
      error: null, 
      environmentId 
    })
  } catch (e) {
    setConnectorsModal({ 
      open: true, 
      items: [], 
      title: 'Connectors', 
      loading: false, 
      error: e instanceof Error ? e.message : String(e), 
      environmentId 
    })
  }
}

export async function loadConnectionsModal(
  environmentId: string,
  setConnectionsModal: (modal: any) => void
): Promise<void> {
  setConnectionsModal({ open: true, items: [], title: 'Connections', loading: true, error: null, environmentId })
  try {
    const response = await fetchWithRefresh(`/api/power-platform/connections?environmentId=${encodeURIComponent(environmentId)}`)
    const json = await response.json()
    if (!response.ok) {
      if (classifyAuthFailure(response.status, json, 'connections')?.kind === 'session') recoverPortalSession()
      throw new Error(describeFailureMessage(response.status, json, 'connections'))
    }
    const items = Array.isArray(json?.value) ? json.value : []
    const sorted = [...items].sort((a, b) => {
      const aName = a?.properties?.displayName || a?.name || ''
      const bName = b?.properties?.displayName || b?.name || ''
      return aName.localeCompare(bName)
    })
    setConnectionsModal({ open: true, items: sorted, title: 'Connections', loading: false, error: null, environmentId })
  } catch (e) {
    setConnectionsModal({ open: true, items: [], title: 'Connections', loading: false, error: e instanceof Error ? e.message : String(e), environmentId })
  }
}

/**
 * Load Power Pages sites for an environment and open the Power Pages modal
 */
export async function loadPowerPagesModal(
  environmentId: string,
  setPowerPagesModal: (modal: any) => void
): Promise<void> {
  setPowerPagesModal({ 
    open: true, 
    items: [], 
    title: 'Power Pages Sites', 
    loading: true, 
    error: null, 
    environmentId 
  })
  
  try {
    const response = await fetchWithRefresh(`/api/power-platform/environments/${encodeURIComponent(environmentId)}/power-pages`)
    const json = await response.json()
    
    if (!response.ok) {
      if (classifyAuthFailure(response.status, json, 'Power Pages sites')?.kind === 'session') {
        setPowerPagesModal({ open: false, items: [], title: 'Power Pages Sites', loading: false, error: null, environmentId })
        recoverPortalSession()
        return
      }
      setPowerPagesModal({ 
        open: true, 
        items: [], 
        title: 'Power Pages Sites', 
        loading: false, 
        error: describeFailureMessage(response.status, json, 'Power Pages sites'), 
        environmentId 
      })
      return
    }
    
    const items = Array.isArray(json?.value) ? json.value : []
    const sorted = [...items].sort((a, b) => {
      const aName = a?.name || ''
      const bName = b?.name || ''
      return aName.localeCompare(bName)
    })
    
    setPowerPagesModal({ 
      open: true, 
      items: sorted, 
      title: 'Power Pages Sites', 
      loading: false, 
      error: null, 
      environmentId 
    })
  } catch (e) {
    setPowerPagesModal({ 
      open: true, 
      items: [], 
      title: 'Power Pages Sites', 
      loading: false, 
      error: e instanceof Error ? e.message : String(e), 
      environmentId 
    })
  }
}

/**
 * Load teams for an environment and open the teams modal
 */
export async function loadTeamsModal(
  envKey: string,
  instanceUrl: string,
  setTeamsModal: (modal: any) => void,
  setEnvTransient: (updater: (prev: any) => any) => void,
  fetchJson: (url: string) => Promise<any>
): Promise<void> {
  try {
    const params = new URLSearchParams({
      instanceUrl,
      '$select': 'teamid,name,description,_businessunitid_value,modifiedon,_administratorid_value,teamtype,membershiptype,isdefault,azureactivedirectoryobjectid',
      '$orderby': 'name asc'
    })
    const json = await fetchJson(`/api/power-platform/dataverse/teams?${params.toString()}`)
    const teams = Array.isArray(json?.value) ? json.value : []

    const adminIds = new Set<string>()
    for (const t of teams) {
      if (t._administratorid_value) adminIds.add(t._administratorid_value)
    }

    const fetchUsers = async (filter: string) => {
      const uparams = new URLSearchParams({
        instanceUrl,
        '$select': 'systemuserid,fullname,domainname,azureactivedirectoryobjectid,internalemailaddress,title',
        '$top': '100'
      })
      uparams.set('$filter', filter)
      const res = await fetchJson(`/api/power-platform/dataverse/systemusers?${uparams.toString()}`)
      return Array.isArray(res?.value) ? res.value : []
    }

    const usersById = new Map()
    if (adminIds.size > 0) {
      const clauses = Array.from(adminIds).map(id => `(systemuserid eq ${id})`)
      const filter = clauses.join(' or ')
      const list = await fetchUsers(filter)
      for (const u of list) {
        if (u.systemuserid) usersById.set(String(u.systemuserid).toLowerCase(), u)
      }
    }

    const enriched = teams.map((t: any) => {
      const out = { ...t }
      const adminKey = t._administratorid_value ? String(t._administratorid_value).toLowerCase() : null
      const adminUser = adminKey ? usersById.get(adminKey) : null
      if (adminUser) out._adminuser = { fullname: adminUser.fullname, email: adminUser.internalemailaddress, title: adminUser.title }
      return out
    })

    const sorted = [...enriched].sort((a, b) => {
      const at = typeof a.teamtype === 'number' ? a.teamtype : -1
      const bt = typeof b.teamtype === 'number' ? b.teamtype : -1
      if (bt !== at) return bt - at
      const an = (a.name || '').toLowerCase()
      const bn = (b.name || '').toLowerCase()
      return an.localeCompare(bn)
    })

    setEnvTransient(prev => ({
      ...prev,
      [envKey]: { ...(prev[envKey] || {}), teams: sorted, teamCounts: { ...(prev[envKey]?.teamCounts || {}) } }
    }))

    // Load first page of member counts asynchronously
    ;(async () => {
      try {
        const pageSize = 10
        const firstSlice = sorted.slice(0, pageSize)
        const updates: Record<string, number> = {}
        await Promise.all(firstSlice.map(async (t) => {
          if (!t.teamid) return
          const p = new URLSearchParams({ instanceUrl, teamId: t.teamid, count: 'true' })
          try {
            const c = await fetchJson(`/api/power-platform/dataverse/teams/members?${p.toString()}`)
            if (typeof c?.count === 'number') updates[t.teamid] = c.count
          } catch {
            // A missing count renders as unavailable for that team; the rest still load
          }
        }))
        if (Object.keys(updates).length > 0) {
          setEnvTransient(prev => ({
            ...prev,
            [envKey]: { ...(prev[envKey] || {}), teamCounts: { ...(prev[envKey]?.teamCounts || {}), ...updates } }
          }))
        }
      } catch {
        // Member counts are supplementary; the teams list is already shown
      }
    })()

    setTeamsModal({ 
      open: true, 
      envKey, 
      instanceUrl, 
      items: sorted, 
      title: 'Teams', 
      page: 1, 
      pageSize: 10, 
      sortKey: 'name', 
      sortDir: 'asc' 
    })
  } catch (e) {
    showResultDialog({
      type: 'error',
      title: 'Couldn\u2019t load teams',
      message: 'We weren\u2019t able to load the teams for this environment.',
      details: [{ label: 'Reason', value: e instanceof Error ? e.message : String(e) }],
    })
  }
}

/**
 * Load tables for an environment and open the tables modal
 */
export async function loadTablesModal(
  envKey: string,
  instanceUrl: string,
  environmentId: string | null,
  setTablesModal: (modal: any) => void,
  setEnvTransient: (updater: (prev: any) => any) => void,
  fetchJson: (url: string) => Promise<any>
): Promise<void> {
  try {
    const json = await fetchJson(`/api/power-platform/dataverse/tables?instanceUrl=${encodeURIComponent(instanceUrl)}`)
    const items = Array.isArray(json?.value) ? json.value : []
    const sorted = [...items].sort((a: any, b: any) => (a?.logicalName || '').localeCompare(b?.logicalName || ''))
    
    const hasConversationTranscript = items.some((t: any) => t?.logicalName === 'conversationtranscript')
    setEnvTransient(prev => ({
      ...prev,
      [envKey]: { ...(prev[envKey] || {}), hasConversationTranscript }
    }))
    
    const nextLink = json['@odata.nextLink'] || json.nextLink
    
    // Debug logging
    if (process.env.NODE_ENV === 'development') {
      console.log('[Tables Modal] Loaded tables:', {
        count: items.length,
        hasNextLink: !!nextLink,
        nextLinkPreview: nextLink ? nextLink.substring(0, 100) + '...' : null
      })
    }
    
    setTablesModal({
      open: true,
      items: sorted,
      title: 'Dataverse Tables',
      instanceUrl,
      environmentId,
      nextLink: nextLink,
      previousLinks: [],
      currentPage: 1,
      loading: false,
      visibleCols: {
        logicalName: true,
        displayName: true,
        schemaName: true,
        tableType: true,
        isActivity: true,
        ownershipType: true,
        primaryIdAttribute: true,
        primaryNameAttribute: true,
        actions: true
      },
      showColPicker: false,
    })
  } catch (e) {
    showResultDialog({
      type: 'error',
      title: 'Couldn\u2019t load tables',
      message: 'We weren\u2019t able to load the Dataverse tables for this environment.',
      details: [{ label: 'Reason', value: e instanceof Error ? e.message : String(e) }],
    })
  }
}

/**
 * Load bots/agents for an environment and open the bots modal
 */
export async function loadBotsModal(
  instanceUrl: string,
  instanceApiUrl: string | undefined,
  setBotsModal: (modal: any) => void,
  fetchJson: (url: string) => Promise<any>,
  environmentId?: string
): Promise<void> {
  try {
    const apiInstanceUrl = instanceApiUrl || instanceUrl
    
    // Use the new /bots endpoint that includes components
    const json = await fetchJson(`/api/power-platform/dataverse/bots?instanceUrl=${encodeURIComponent(apiInstanceUrl)}`)
    const items = Array.isArray(json?.value) ? json.value : []
    
    // Debug logging
    console.log('[Bots Modal] Fetched bots:', items.length)
    if (items.length > 0 && items[0].components) {
      console.log('[Bots Modal] Components included:', items[0].components.length, 'components in first bot')
    }
    
    const sorted = [...items].sort((a, b) => {
      const aName = a?.name || ''
      const bName = b?.name || ''
      return aName.localeCompare(bName)
    })
    
    setBotsModal({ 
      open: true, 
      items: sorted, 
      title: 'Copilot Studio Agents',
      error: null,
      environmentId,
      instanceUrl: apiInstanceUrl
    })
  } catch (e) {
    setBotsModal({ 
      open: true, 
      items: [], 
      title: 'Copilot Studio Agents',
      error: e instanceof Error ? e.message : String(e),
      environmentId,
      instanceUrl: instanceApiUrl || instanceUrl
    })
  }
}
