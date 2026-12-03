/**
 * Power Platform Apps API Route
 * 
 * Retrieves Power Apps from a specific Power Platform environment using delegated user access.
 * Uses On-Behalf-Of (OBO) token exchange to maintain user security context.
 * 
 * Authentication Reference: https://learn.microsoft.com/en-us/power-platform/admin/security/authenticate-services
 * API Reference: https://learn.microsoft.com/en-us/rest/api/power-platform/powerapps/apps/list-apps
 * 
 * @route GET /api/power-platform/apps?environmentId={id}&$top={count}&$skiptoken={token}
 * @param {string} environmentId - The Power Platform environment ID (required)
 * @param {number} $top - Number of apps to return (optional, for pagination)
 * @param {string} $skiptoken - Continuation token for pagination (optional)
 * @returns {Object} Power Apps data from Power Platform API
 */

import { getServerTokens } from '@/lib/getServerToken'
import { getPowerPlatformDelegatedToken, getGraphDelegatedToken, getPowerAppsServiceDelegatedToken } from '@/lib/ppToken'
import { NextRequest, NextResponse } from 'next/server'
import { cache10min, generateCacheKey, scopeCacheKey } from '@/lib/cache'
import { verifyAuth, UNAUTHORIZED_RESPONSE } from '@/lib/api-auth'
import { INVENTORY_QUERY_URL, LAST_USED_JOIN_CLAUSE } from '@/lib/power-platform-inventory-api'
import { toClientError } from '@/lib/api-errors'
import { logger } from '@/lib/logger'

/** Thrown when the Power Platform resource query API returns 429 */
class RateLimitError extends Error {
  constructor(public readonly retryAfter: number) {
    super(`Power Platform resource query rate limited — retry after ${retryAfter}s`)
    this.name = 'RateLimitError'
  }
}

/**
 * Normalize connector data from the resource query response into a consistent
 * Record<string, ConnectionReference> shape the UI can read via Object.entries().
 *
 * The resource query may return connectors in one of three forms:
 *   1. properties.connectionReferences  – object/record  (old REST API + resource query for canvas apps)
 *   2. properties.connectionReferences  – array          (some resource query responses)
 *   3. properties.connectors            – array          (resource query connector fields)
 */
function normalizeConnectors(properties: Record<string, unknown>): Record<string, unknown> {
  // Connector items from the resource query 'connectors' array have the shape:
  //   { connectionType, connectorId: "/providers/microsoft.powerapps/apis/shared_xxx", operationsUsed? }
  // Connection references from the old REST API have the shape:
  //   { displayName, iconUri, id, connectionName, type }  (flat)
  type ConnItem = {
    // Resource query shape
    connectorId?: string
    connectionType?: string
    operationsUsed?: string[]
    // Current inventory API shape (properties.powerPlatformConnectors) —
    // see https://learn.microsoft.com/power-platform/admin/inventory-schema#connector-inventory-preview
    operations?: { operationId?: string; OperationId?: string }[]
    // Old REST API / flat shape
    name?: string; id?: string; connectionName?: string; type?: string
    displayName?: string; iconUri?: string
    properties?: { displayName?: string; iconUri?: string; iconUrl?: string }
  }

  // Well-known display names keyed by the slug after "shared_"
  const KNOWN_NAMES: Record<string, string> = {
    logicflows: 'Power Automate',
    commondataserviceforapps: 'Dataverse',
    office365: 'Office 365 Outlook',
    sharepointonline: 'SharePoint',
    powerappsforappmakers: 'Power Apps for Makers',
    powerplatformadminv2: 'Power Platform Admin',
    teams: 'Microsoft Teams',
    onedrive: 'OneDrive',
    onedriveforbusiness: 'OneDrive for Business',
    azureblob: 'Azure Blob Storage',
    sql: 'SQL Server',
    azuread: 'Azure AD',
    microsoftgraph: 'Microsoft Graph',
    keyvault: 'Key Vault',
    servicebus: 'Service Bus',
    eventhubs: 'Event Hubs',
    approvals: 'Approvals',
    notifications: 'Notifications',
    planner: 'Planner',
    todo: 'Microsoft To Do',
    outlook: 'Outlook.com',
    yammer: 'Viva Engage',
    dynamicscrmonline: 'Dynamics 365',
  }

  // Stable connector icon URLs from the Power Apps connector CDN.
  // These are served from a public CDN and do not require authentication.
  // Keyed by the full shared_xxx slug (after removing the providers path prefix).
  const KNOWN_ICONS: Record<string, string> = {
    shared_logicflows:                    'https://connectoricons-prod.azureedge.net/shared_logicflows/icon.png',
    shared_commondataserviceforapps:      'https://connectoricons-prod.azureedge.net/shared_commondataserviceforapps/icon.png',
    shared_office365:                     'https://connectoricons-prod.azureedge.net/shared_office365/icon.png',
    shared_sharepointonline:              'https://connectoricons-prod.azureedge.net/shared_sharepointonline/icon.png',
    shared_powerappsforappmakers:         'https://connectoricons-prod.azureedge.net/shared_powerappsforappmakers/icon.png',
    shared_powerplatformadminv2:          'https://connectoricons-prod.azureedge.net/shared_powerplatformadminv2/icon.png',
    shared_teams:                         'https://connectoricons-prod.azureedge.net/shared_teams/icon.png',
    shared_onedrive:                      'https://connectoricons-prod.azureedge.net/shared_onedrive/icon.png',
    shared_onedriveforbusiness:           'https://connectoricons-prod.azureedge.net/shared_onedriveforbusiness/icon.png',
    shared_azureblob:                     'https://connectoricons-prod.azureedge.net/shared_azureblob/icon.png',
    shared_sql:                           'https://connectoricons-prod.azureedge.net/shared_sql/icon.png',
    shared_azuread:                       'https://connectoricons-prod.azureedge.net/shared_azuread/icon.png',
    shared_microsoftgraph:                'https://connectoricons-prod.azureedge.net/shared_microsoftgraph/icon.png',
    shared_keyvault:                      'https://connectoricons-prod.azureedge.net/shared_keyvault/icon.png',
    shared_servicebus:                    'https://connectoricons-prod.azureedge.net/shared_servicebus/icon.png',
    shared_eventhubs:                     'https://connectoricons-prod.azureedge.net/shared_eventhubs/icon.png',
    shared_approvals:                     'https://connectoricons-prod.azureedge.net/shared_approvals/icon.png',
    shared_planner:                       'https://connectoricons-prod.azureedge.net/shared_planner/icon.png',
    shared_todo:                          'https://connectoricons-prod.azureedge.net/shared_todo/icon.png',
    shared_yammer:                        'https://connectoricons-prod.azureedge.net/shared_yammer/icon.png',
    shared_dynamicscrmonline:             'https://connectoricons-prod.azureedge.net/shared_dynamicscrmonline/icon.png',
    shared_sendgrid:                      'https://connectoricons-prod.azureedge.net/shared_sendgrid/icon.png',
    shared_salesforce:                    'https://connectoricons-prod.azureedge.net/shared_salesforce/icon.png',
    shared_twitter:                       'https://connectoricons-prod.azureedge.net/shared_twitter/icon.png',
    shared_slack:                         'https://connectoricons-prod.azureedge.net/shared_slack/icon.png',
    shared_googledrive:                   'https://connectoricons-prod.azureedge.net/shared_googledrive/icon.png',
    shared_googlesheets:                  'https://connectoricons-prod.azureedge.net/shared_googlesheets/icon.png',
    shared_googlecalendar:                'https://connectoricons-prod.azureedge.net/shared_googlecalendar/icon.png',
    shared_dropbox:                       'https://connectoricons-prod.azureedge.net/shared_dropbox/icon.png',
    shared_box:                           'https://connectoricons-prod.azureedge.net/shared_box/icon.png',
    shared_github:                        'https://connectoricons-prod.azureedge.net/shared_github/icon.png',
    shared_bitbucket:                     'https://connectoricons-prod.azureedge.net/shared_bitbucket/icon.png',
    shared_jira:                          'https://connectoricons-prod.azureedge.net/shared_jira/icon.png',
    shared_zendesk:                       'https://connectoricons-prod.azureedge.net/shared_zendesk/icon.png',
    shared_mailchimp:                     'https://connectoricons-prod.azureedge.net/shared_mailchimp/icon.png',
    shared_twilio:                        'https://connectoricons-prod.azureedge.net/shared_twilio/icon.png',
    shared_smtp:                          'https://connectoricons-prod.azureedge.net/shared_smtp/icon.png',
    shared_imap:                          'https://connectoricons-prod.azureedge.net/shared_imap/icon.png',
    shared_rss:                           'https://connectoricons-prod.azureedge.net/shared_rss/icon.png',
    shared_ftp:                           'https://connectoricons-prod.azureedge.net/shared_ftp/icon.png',
    shared_sftp:                          'https://connectoricons-prod.azureedge.net/shared_sftp/icon.png',
    shared_azuretables:                   'https://connectoricons-prod.azureedge.net/shared_azuretables/icon.png',
    shared_azurequeues:                   'https://connectoricons-prod.azureedge.net/shared_azurequeues/icon.png',
    shared_azureeventgrid:                'https://connectoricons-prod.azureedge.net/shared_azureeventgrid/icon.png',
    shared_cognitiveservicestextanalytics:'https://connectoricons-prod.azureedge.net/shared_cognitiveservicestextanalytics/icon.png',
    shared_cognitiveservicescomputervision:'https://connectoricons-prod.azureedge.net/shared_cognitiveservicescomputervision/icon.png',
    shared_openai:                        'https://connectoricons-prod.azureedge.net/shared_openai/icon.png',
    shared_aibuilder:                     'https://connectoricons-prod.azureedge.net/shared_aibuilder/icon.png',
    shared_powervirtualagents:            'https://connectoricons-prod.azureedge.net/shared_powervirtualagents/icon.png',
    shared_excelonlinebusiness:           'https://connectoricons-prod.azureedge.net/shared_excelonlinebusiness/icon.png',
    shared_office365outlook:              'https://connectoricons-prod.azureedge.net/shared_office365outlook/icon.png',
    shared_office365users:                'https://connectoricons-prod.azureedge.net/shared_office365users/icon.png',
    shared_office365groups:               'https://connectoricons-prod.azureedge.net/shared_office365groups/icon.png',
    shared_microsoftforms:                'https://connectoricons-prod.azureedge.net/shared_microsoftforms/icon.png',
    shared_onenote:                       'https://connectoricons-prod.azureedge.net/shared_onenote/icon.png',
    shared_powerbi:                       'https://connectoricons-prod.azureedge.net/shared_powerbi/icon.png',
    shared_projectonline:                 'https://connectoricons-prod.azureedge.net/shared_projectonline/icon.png',
  }

  /** Derive a human-readable label from a connector ID slug */
  const slugToLabel = (slug: string): string => {
    // e.g. "/providers/microsoft.powerapps/apis/shared_logicflows" → "logicflows"
    const short = slug.split('/').pop()?.replace(/^shared_/, '') ?? slug
    return KNOWN_NAMES[short.toLowerCase()] ?? short
      // CamelCase / underscores → words: "powerPlatformAdmin" → "Power Platform Admin"
      .replace(/_/g, ' ')
      .replace(/([a-z])([A-Z])/g, '$1 $2')
      .replace(/\b\w/g, (c) => c.toUpperCase())
  }

  /** Convert an array of connector items to a deduplicated keyed record */
  const arrayToRecord = (arr: ConnItem[]): Record<string, unknown> => {
    const result: Record<string, unknown> = {}
    for (let i = 0; i < arr.length; i++) {
      const c = arr[i]
      // Resource query may return camelCase (connectorId) or lowercase (connectorid)
      // depending on the underlying KQL/OData serialization. Handle both.
      const raw = c as Record<string, unknown>
      const rawConnectorId =
        (raw.connectorId as string | undefined) ||
        (raw.connectorid as string | undefined) ||
        (raw.ConnectorId as string | undefined)
      const rawId =
        (raw.id as string | undefined) ||
        (raw.Id as string | undefined)
      const rawName =
        (raw.name as string | undefined) ||
        (raw.Name as string | undefined)
      const rawConnectionName =
        (raw.connectionName as string | undefined) ||
        (raw.connectionname as string | undefined)

      const rawKey = rawConnectorId || rawId || rawName || rawConnectionName
      if (!rawKey) {
        // Log the full item so we can see the actual field names coming back from the API
        console.warn('[Apps API] normalizeConnectors: connector item has no usable ID field:', JSON.stringify(c))
        continue  // skip instead of emitting connector_N
      }

      // Use just the last path segment as key to deduplicate
      // e.g. "/providers/microsoft.powerapps/apis/shared_office365" → "shared_office365"
      const key = rawKey.split('/').pop() ?? rawKey
      if (key in result) continue  // deduplicate

      const providerDisplayName = c.properties?.displayName || c.displayName
      // Mark slug-derived labels so clients can prefer the connectors catalog name.
      const displayName =
        providerDisplayName ||
        (rawConnectorId ? slugToLabel(rawConnectorId) : null) ||
        slugToLabel(rawKey)
      const displayNameSource = providerDisplayName ? 'provider' : 'derived'
      // Use embedded iconUri if present; otherwise fall back to the known CDN map
      const iconUri =
        c.properties?.iconUri || c.properties?.iconUrl || c.iconUri ||
        KNOWN_ICONS[key.toLowerCase()] || KNOWN_ICONS[key]
      // Preserve tier: resource query uses connectionType ("Premium"/"Standard"/"NotSpecified"),
      // old REST API uses apiTier on individual refs (handled via Case 1 pass-through)
      const tier = (raw.connectionType as string | undefined) || c.type || undefined
      // Current inventory API shape nests operations as [{ operationId }] objects
      // rather than a flat string array — flatten them into operationsUsed.
      const operationsUsed =
        c.operationsUsed ??
        (Array.isArray(c.operations)
          ? c.operations
              .map((op) => op?.operationId ?? op?.OperationId)
              .filter((id): id is string => Boolean(id))
          : undefined)
      result[key] = { displayName, displayNameSource, iconUri, id: rawKey, connectionName: rawConnectionName, type: c.type, tier, operationsUsed }
    }
    return result
  }

  // Case 0: properties.powerPlatformConnectors (array) – the current inventory API
  // field for connector usage on canvas apps, model-driven apps, and flows.
  // Shape: { connectorId: "shared_sharepointonline", operations: [{ operationId: "GetItems" }] }
  // https://learn.microsoft.com/power-platform/admin/inventory-schema#connector-inventory-preview
  const powerPlatformConnectors = properties.powerPlatformConnectors
  if (Array.isArray(powerPlatformConnectors) && powerPlatformConnectors.length > 0) {
    return { ...properties, connectionReferences: arrayToRecord(powerPlatformConnectors as ConnItem[]) }
  }

  const existingRefs = properties.connectionReferences

  // Case 1: non-empty plain object (record format) – use as-is
  if (
    existingRefs &&
    typeof existingRefs === 'object' &&
    !Array.isArray(existingRefs) &&
    Object.keys(existingRefs as object).length > 0
  ) {
    return properties
  }

  // Case 2: connectionReferences is a non-empty array
  if (Array.isArray(existingRefs) && existingRefs.length > 0) {
    return { ...properties, connectionReferences: arrayToRecord(existingRefs as ConnItem[]) }
  }

  // Case 3: resource query stores connectors in properties.connectors (array)
  // Legacy/alternate field name seen in some resource query responses.
  const connectors = properties.connectors
  if (Array.isArray(connectors) && connectors.length > 0) {
    return { ...properties, connectionReferences: arrayToRecord(connectors as ConnItem[]) }
  }

  // No connectors found – leave properties unchanged (UI shows "None detected")
  return properties
}

/** GUID pattern for Entra Object IDs */
const GUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** Extract the Entra Object ID GUID from an owner.id value.
 *  Handles both bare GUIDs and path formats like
 *  "/providers/Microsoft.PowerApps/scopes/admin/users/{guid}"
 */
function extractOwnerGuid(id: unknown): string | null {
  if (typeof id !== 'string') return null
  const last = id.split('/').pop() ?? ''
  return GUID_RE.test(last) ? last : null
}

/**
 * Batch-resolve Entra display names for a set of user GUIDs via Graph $batch.
 * Accepts the caller's Graph token so delegated permissions are used.
 * Falls back silently on error — callers should treat missing entries as unknown.
 */
async function resolveOwnerNames(guids: string[], graphToken: string): Promise<Map<string, { displayName: string; mail?: string }>> {
  const result = new Map<string, { displayName: string; mail?: string }>()
  if (guids.length === 0) return result

  try {
    // Graph $batch supports up to 20 requests per call
    const BATCH_SIZE = 20
    for (let i = 0; i < guids.length; i += BATCH_SIZE) {
      const chunk = guids.slice(i, i + BATCH_SIZE)
      const batchBody = {
        requests: chunk.map((guid, idx) => ({
          id: String(idx),
          method: 'GET',
          url: `/users/${guid}?$select=id,displayName,mail`,
        })),
      }
      const res = await fetch('https://graph.microsoft.com/v1.0/$batch', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${graphToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(batchBody),
      })
      if (!res.ok) continue
      const batchData = await res.json() as { responses: { id: string; status: number; body: { id?: string; displayName?: string; mail?: string } }[] }
      for (const response of batchData.responses ?? []) {
        if (response.status === 200 && response.body?.id) {
          result.set(response.body.id, {
            displayName: response.body.displayName ?? response.body.id,
            mail: response.body.mail,
          })
        }
      }
    }
  } catch (err) {
    console.warn('[Apps API] Owner Graph lookup failed (non-fatal):', err instanceof Error ? err.message : err)
  }

  return result
}

/**
 * SharePoint list/site details for a canvas app created by "Customize forms" on a
 * SharePoint list. Sourced from the classic Power Apps admin app-listing API's
 * undocumented `properties.embeddedApp` field — this is NOT part of the
 * Power Platform inventory (Resource Query) schema used elsewhere in this route,
 * and is not documented at
 * https://learn.microsoft.com/power-platform/admin/inventory-schema. It is,
 * however, the same field the Microsoft.PowerApps.Administration.PowerShell
 * module surfaces via `(Get-AdminPowerApp).Internal.Properties.EmbeddedApp`, and
 * is corroborated by the Power Apps admin connector's "Get App as Admin" action
 * (`body/properties/embeddedApp/listUrl`) used in Microsoft's CoE Starter Kit
 * flows. Field casing may vary by API version, so lookups below check multiple
 * casings defensively.
 */
interface EmbeddedAppInfo {
  /** SharePoint site URL the app was created against (despite the "Id" suffix in the source field). */
  siteUrl?: string
  listUrl?: string
  listId?: string
  /** e.g. "SharepointFormApp" */
  type?: string
}

/**
 * Fetches `properties.embeddedApp` for every app in an environment via the
 * classic Power Apps admin listing API, keyed by app ID (GUID).
 *
 * Endpoint: GET {api.powerapps.com}/providers/Microsoft.PowerApps/scopes/admin/environments/{environmentId}/apps?api-version=2016-11-01
 * Auth: delegated token for resource https://service.powerapps.com (see getPowerAppsServiceDelegatedToken).
 *
 * Non-fatal by design — SharePoint site/list info is enrichment only, so any
 * failure here (missing consent, transient error) must not break the apps list.
 */
async function fetchEmbeddedAppMap(environmentId: string, paToken: string): Promise<Map<string, EmbeddedAppInfo>> {
  const result = new Map<string, EmbeddedAppInfo>()
  try {
    const url = `https://api.powerapps.com/providers/Microsoft.PowerApps/scopes/admin/environments/${environmentId}/apps?api-version=2016-11-01`
    const res = await fetch(url, {
      method: 'GET',
      headers: { Authorization: `Bearer ${paToken}`, Accept: 'application/json' },
      signal: AbortSignal.timeout(30_000),
    })
    if (!res.ok) {
      logger.debug('[Apps API] Classic admin apps listing failed (non-fatal):', res.status, res.statusText)
      return result
    }
    const body = await res.json() as { value?: Record<string, unknown>[] }
    for (const item of body.value ?? []) {
      const appId = (item.name as string | undefined) ?? (item.id as string | undefined)
      if (!appId) continue
      const props = (item.properties as Record<string, unknown> | undefined) ?? {}
      const embedded =
        (props.embeddedApp as Record<string, unknown> | undefined) ??
        (props.EmbeddedApp as Record<string, unknown> | undefined)
      if (!embedded) continue
      const siteUrl = (embedded.siteId ?? embedded.SiteId ?? embedded.siteUrl ?? embedded.SiteUrl) as string | undefined
      const listUrl = (embedded.listUrl ?? embedded.ListUrl) as string | undefined
      const listId = (embedded.listId ?? embedded.ListId) as string | undefined
      const type = (embedded.type ?? embedded.Type) as string | undefined
      if (!siteUrl && !listUrl) continue
      result.set(appId.split('/').pop() ?? appId, { siteUrl, listUrl, listId, type })
    }
  } catch (err) {
    logger.debug('[Apps API] Classic admin apps listing threw (non-fatal):', err instanceof Error ? err.message : err)
  }
  return result
}

export async function GET(req: NextRequest) {
  // Verify authentication
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()

  try {
    // Get Power Platform + Graph + PowerApps service delegated tokens
    const { accessToken, idToken, refreshToken } = await getServerTokens()
    const [ppToken, graphToken, paToken] = await Promise.allSettled([
      getPowerPlatformDelegatedToken({ userAccessToken: accessToken, userIdToken: idToken, refreshToken }),
      getGraphDelegatedToken({ userAccessToken: accessToken, userIdToken: idToken, refreshToken }),
      getPowerAppsServiceDelegatedToken({ userAccessToken: accessToken, userIdToken: idToken, refreshToken }),
    ])

    const resolvedPpToken = ppToken.status === 'fulfilled' ? ppToken.value : null
    const resolvedGraphToken = graphToken.status === 'fulfilled' ? graphToken.value : null
    const resolvedPaToken = paToken.status === 'fulfilled' ? paToken.value : null

    if (!resolvedPpToken) {
      return NextResponse.json(
        { error: 'Failed to obtain Power Platform token', requiresAuth: true },
        { status: 401 }
      )
    }
    if (!resolvedGraphToken) {
      console.warn('[Apps API] No delegated Graph token — owner names will not be resolved')
    }
    if (!resolvedPaToken) {
      console.warn('[Apps API] No delegated PowerApps service token — SharePoint site/list details will not be resolved')
    }

    // Parse query parameters
    const { searchParams } = new URL(req.url)
    const environmentId = searchParams.get('environmentId')
    const top = searchParams.get('$top')
    const skiptoken = searchParams.get('$skiptoken')
    const noCache = searchParams.get('noCache') === 'true'

    if (!environmentId) {
      return NextResponse.json(
        { error: 'environmentId parameter is required' },
        { status: 400 }
      )
    }

    // Generate cache key
    const cacheKey = scopeCacheKey(generateCacheKey('power-platform-apps', { environmentId, top, skiptoken }), session)

    const fetchApps = async (token: string, gToken: string | null, saToken: string | null) => {
      const resourceQueryUrl = INVENTORY_QUERY_URL

      const topCount = top ? parseInt(top, 10) : 250

      const buildQuery = (type: string) => ({
        TableName: 'PowerPlatformResources',
        Options: { Top: topCount },
        Clauses: [
          {
            $type: 'where',
            FieldName: 'type',
            Operator: '==',
            Values: [`'${type}'`],
          },
          {
            $type: 'where',
            FieldName: 'properties.environmentId',
            Operator: '==',
            Values: [`'${environmentId}'`],
          },
          // Enrich each app with its lastUsed timestamp (null when no usage record exists).
          LAST_USED_JOIN_CLAUSE,
        ],
      })

      // Sequential requests to avoid doubling rate-limit pressure.
      // Canvas first — if rate-limited, bail immediately.
      const headers = {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      }

      const canvasRes = await fetch(resourceQueryUrl, {
        method: 'POST',
        headers,
        body: JSON.stringify(buildQuery('microsoft.powerapps/canvasapps')),
      })

      if (!canvasRes.ok) {
        const errorText = await canvasRes.text()
        console.error('[Apps API] Canvas apps query error:', canvasRes.status, errorText)
        if (canvasRes.status === 429) {
          const retryAfter = parseInt(canvasRes.headers.get('Retry-After') ?? '60', 10)
          throw new RateLimitError(retryAfter)
        }
        if (canvasRes.status === 401 || canvasRes.status === 403) {
          throw new Error(`Power Platform access denied: ${canvasRes.statusText || String(canvasRes.status)}`)
        }
        throw new Error(`Power Platform resource query error: ${canvasRes.statusText}`)
      }

      const modelRes = await fetch(resourceQueryUrl, {
        method: 'POST',
        headers,
        body: JSON.stringify(buildQuery('microsoft.powerapps/modeldrivenapps')),
      })

      // SharePoint "Customize forms" details (Site/List URL) for canvas apps — sourced
      // from the classic admin API rather than the resource query above, since the
      // inventory schema doesn't expose it. Non-fatal: an empty map just means no
      // SharePoint enrichment, not a failed apps list.
      const embeddedAppMap = saToken
        ? await fetchEmbeddedAppMap(environmentId, saToken)
        : new Map<string, EmbeddedAppInfo>()

      const canvasData = await canvasRes.json()
      // Debug: log raw connector shape for the first canvas app that has connectors
      if (canvasData.data?.length > 0) {
        const canvasConnApp = (canvasData.data as Record<string, unknown>[]).find((a) => {
          const p = (a.properties || {}) as Record<string, unknown>
          return (
            (Array.isArray(p.powerPlatformConnectors) && (p.powerPlatformConnectors as unknown[]).length > 0) ||
            (Array.isArray(p.connectors) && (p.connectors as unknown[]).length > 0) ||
            (Array.isArray(p.connectionReferences) && (p.connectionReferences as unknown[]).length > 0) ||
            (p.connectionReferences && typeof p.connectionReferences === 'object' &&
              !Array.isArray(p.connectionReferences) &&
              Object.keys(p.connectionReferences as object).length > 0)
          )
        })
        if (canvasConnApp) {
          const p = canvasConnApp.properties as Record<string, unknown>
          const connArray = Array.isArray(p.powerPlatformConnectors)
            ? p.powerPlatformConnectors as unknown[]
            : Array.isArray(p.connectors) ? p.connectors as unknown[] : []
          logger.debug('[Apps API] Canvas app connector shape sample:', {
            name: canvasConnApp.name,
            connectionReferencesType: Array.isArray(p.connectionReferences) ? 'array' : typeof p.connectionReferences,
            connectorCount: connArray.length,
            firstConnectorItem: connArray[0] ? JSON.stringify(connArray[0]) : null,
          })
        } else {
          logger.debug('[Apps API] No canvas apps with connectors found in this batch')
        }
      }
      const canvasApps = (canvasData.data || []).map((app: Record<string, unknown>) => {
        const props = (app.properties as Record<string, unknown>) || {}
        // Normalize timestamp field names: the resource query uses createdAt/lastModifiedAt
        // but the UI expects createdTime/lastModifiedTime.
        if (props.createdAt && !props.createdTime) props.createdTime = props.createdAt
        if (props.lastModifiedAt && !props.lastModifiedTime) props.lastModifiedTime = props.lastModifiedAt
        // Surface lastUsed (added by LAST_USED_JOIN_CLAUSE) on properties so the UI
        // can render it next to createdTime/lastModifiedTime without a separate lookup.
        const lastUsed = (app as Record<string, unknown>).lastUsed
        if (lastUsed != null) props.lastUsed = lastUsed
        // Attach SharePoint site/list details for apps created via "Customize forms"
        // on a SharePoint list, when the classic admin API reported them.
        const appGuid = ((app.name as string | undefined) ?? '').split('/').pop() ?? ''
        const embeddedApp = embeddedAppMap.get(appGuid)
        if (embeddedApp) props.embeddedApp = embeddedApp
        return {
          ...app,
          properties: normalizeConnectors(props),
          _appKind: 'Canvas',
        }
      })

      let modelApps: Record<string, unknown>[] = []
      if (modelRes.ok) {
        const modelData = await modelRes.json()
        // Debug: log raw property keys for the first model-driven app so we can
        // see the actual connector field names returned by the resource query API
        if (modelData.data?.length > 0) {
          const sampleProps = (modelData.data[0].properties || {}) as Record<string, unknown>
          logger.debug('[Apps API] Model-driven app property keys:', Object.keys(sampleProps))
          // Log connector-related keys in detail for the first app that has them
          const connectorApp = (modelData.data as Record<string, unknown>[]).find((a) => {
            const p = (a.properties || {}) as Record<string, unknown>
            return p.powerPlatformConnectors || p.connectionReferences || p.connectors || p.dependencies || p.apiConnectors
          })
          if (connectorApp) {
            const p = connectorApp.properties as Record<string, unknown>
            logger.debug('[Apps API] Sample model-driven connector fields:', {
              name: connectorApp.name,
              powerPlatformConnectors: p.powerPlatformConnectors,
              connectionReferences: p.connectionReferences,
              connectors: p.connectors,
              dependencies: p.dependencies,
              apiConnectors: p.apiConnectors,
            })
          } else {
            logger.debug('[Apps API] No model-driven apps with known connector fields found in this batch')
          }
        }
        modelApps = (modelData.data || []).map((app: Record<string, unknown>) => {
          const props = (app.properties as Record<string, unknown>) || {}
          if (props.createdAt && !props.createdTime) props.createdTime = props.createdAt
          if (props.lastModifiedAt && !props.lastModifiedTime) props.lastModifiedTime = props.lastModifiedAt
          const lastUsed = (app as Record<string, unknown>).lastUsed
          if (lastUsed != null) props.lastUsed = lastUsed
          return {
            ...app,
            properties: normalizeConnectors(props),
            _appKind: 'ModelDriven',
          }
        })
      } else {
        const errorText = await modelRes.text()
        if (modelRes.status === 429) {
          console.warn('[Apps API] Model-driven apps query rate limited (429) — returning canvas apps only')
        } else {
          console.error('[Apps API] Model-driven apps query error:', modelRes.status, errorText)
        }
      }

      const allApps = [...canvasApps, ...modelApps]

      // Collect unique owner/modifier GUIDs so we can enrich them with real names from
      // Microsoft Graph.  The resource query may surface the creator in several
      // different fields depending on the app type and API version:
      //   • properties.createdBy           – bare GUID (most common for canvas apps)
      //   • properties.owner.id            – GUID or path-style ID
      //   • properties.author              – bare GUID (some canvas apps)
      //   • properties.lastModifiedBy      – bare GUID of the last editor
      const missingNameGuids = new Set<string>()
      for (const app of allApps) {
        const props = app.properties as Record<string, unknown>

        // Helper: extract a GUID from various possible locations and return it,
        // or null if none found.
        const findOwnerGuid = (): string | null => {
          // 1. properties.createdBy (bare GUID string)
          const createdBy = extractOwnerGuid(props?.createdBy)
          if (createdBy) return createdBy
          // 2. properties.owner.id (may be a path like /…/users/{guid})
          const ownerObj = props?.owner as Record<string, unknown> | undefined
          const ownerId = extractOwnerGuid(ownerObj?.id)
          if (ownerId) return ownerId
          // 3. properties.author (some canvas apps)
          const author = extractOwnerGuid(props?.author)
          if (author) return author
          return null
        }

        const guid = findOwnerGuid()
        if (!guid) continue

        // Ensure there is an owner object with the normalized GUID
        const ownerObj = props.owner as Record<string, unknown> | undefined
        if (!ownerObj) {
          // Synthesise one so the merge pass below can write displayName/email
          props.owner = { id: guid }
        } else {
          ownerObj.id = guid
        }

        if (!(props.owner as Record<string, unknown>).displayName) {
          missingNameGuids.add(guid)
        }

        // Also queue lastModifiedBy for resolution
        const lastModifiedByGuid = extractOwnerGuid(props.lastModifiedBy)
        if (lastModifiedByGuid) missingNameGuids.add(lastModifiedByGuid)
      }

      const ownerNames = gToken
        ? await resolveOwnerNames([...missingNameGuids], gToken)
        : new Map<string, { displayName: string; mail?: string }>()

      // Merge resolved names back into props.owner
      for (const app of allApps) {
        const props = app.properties as Record<string, unknown>
        const owner = props?.owner as Record<string, unknown> | undefined
        if (!owner) continue
        const guid = extractOwnerGuid(owner.id)
        if (!guid) continue
        owner.id = guid  // ensure it's a bare GUID
        const resolved = ownerNames.get(guid)
        if (resolved) {
          if (!owner.displayName) owner.displayName = resolved.displayName
          if (!owner.email && resolved.mail) owner.email = resolved.mail
        }

        // Resolve lastModifiedBy → lastModifiedByUser
        const lastModifiedByGuid = extractOwnerGuid(props.lastModifiedBy)
        if (lastModifiedByGuid) {
          const resolvedModifier = ownerNames.get(lastModifiedByGuid)
          if (resolvedModifier) {
            props.lastModifiedByUser = {
              id: lastModifiedByGuid,
              displayName: resolvedModifier.displayName,
              email: resolvedModifier.mail,
            }
          } else {
            // At minimum expose the GUID
            if (!props.lastModifiedByUser) {
              props.lastModifiedByUser = { id: lastModifiedByGuid }
            }
          }
        }
      }

      return {
        value: allApps,
        nextLink: canvasData.skipToken || null,
      }
    }

    try {
      const data = noCache
        ? await fetchApps(resolvedPpToken, resolvedGraphToken, resolvedPaToken)
        : await cache10min(cacheKey, () => fetchApps(resolvedPpToken, resolvedGraphToken, resolvedPaToken), ['power-platform', 'apps'])

      return NextResponse.json(data, {
        headers: {
          'Cache-Control': 'private, max-age=600',
          'X-Cache': noCache ? 'BYPASS' : 'HIT'
        }
      })
    } catch (error) {
      if (error instanceof RateLimitError) {
        console.warn('[Apps API] Rate limited by Power Platform resource query API — returning 429 to client')
        return NextResponse.json(
          { error: 'Power Platform is rate limiting requests. Please wait and try again.' },
          {
            status: 429,
            headers: { 'Retry-After': String(error.retryAfter) },
          }
        )
      }
      // PP auth/permission errors — surface as 401 so the SWR provider suppresses them gracefully
      if (error instanceof Error && error.message.startsWith('Power Platform access denied')) {
        return toClientError(error, { fallback: "Request failed", status: 401, extra: { requiresAuth: true } })
      }
      console.error('Error fetching Power Apps:', error)
      return toClientError(error, { fallback: "Internal server error", status: 500 })
    }

  } catch (error) {
    console.error('Error fetching Power Apps:', error)
    return toClientError(error, { fallback: "Internal server error", status: 500 })
  }
}
