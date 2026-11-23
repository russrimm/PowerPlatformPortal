import type { NextRequest } from 'next/server'
import { verifyAuth, UNAUTHORIZED_RESPONSE } from '@/lib/api-auth'
import { getDataverseTokenForUser } from '@/lib/dataverseToken'
import { parseConnectionRefs } from '@/lib/power-platform/agent-connection-refs'
import { isValidDataverseUrl } from '@/lib/validators'
import { toClientError } from '@/lib/api-errors'
import { fetchODataJson, walkODataPages, type ODataPage } from '@/lib/dataversePagination'
import { mapWithConcurrency } from '@/lib/dataverse/auditExport'
import { logger } from '@/lib/logger'

// Dataverse pages at 5000 rows here, so this bound is far above any real table.
const MAX_DATAVERSE_PAGES = 200
const BOT_COMPONENT_CONCURRENCY = 6

/**
 * GET /api/power-platform/dataverse/agent-connector-report?instanceUrl={instanceUrl}
 *
 * Builds a flattened table: Copilot Studio agent -> connection reference -> connector.
 *
 * Strategy:
 *   1. Fetch all bots + all connectionreferences (in parallel)
 *   2. For each bot, fetch its botcomponents (same per-bot pattern as bots route)
 *   3. Parse each component's `data` (JSON) and `content` (YAML) to extract
 *      connectionReferenceLogicalName values - mirrors extractConnectionRefLogicalNames
 *      in botParsers.ts
 *   4. Join extracted logical names against connectionreferences lookup
 */

export interface AgentConnectorRow {
  agentName: string
  agentId: string
  connectionReferenceName: string | null
  connectionReferenceId: string | null
  connectorName: string | null
  connectorId: string | null
  solutionName: string | null
  solutionId: string | null
  environmentInstanceUrl: string
}

interface BotComponent {
  botcomponentid: string
  data: string | null
  content: string | null
  name: string | null
  componenttype: number | null
}

interface BotWithComponents {
  bot: { botid: string; name: string }
  comps: BotComponent[]
  fetchFailed?: boolean
}

async function dvFetch<T>(
  base: string,
  token: string,
  entitySet: string,
  select: string[],
  filter?: string,
): Promise<T[]> {
  const params = new URLSearchParams()
  if (select.length) params.set('$select', select.join(','))
  if (filter) params.set('$filter', filter)

  const initialUrl = `${base}/api/data/v9.2/${entitySet}?${params.toString()}`

  const walk = await walkODataPages<T>({
    initialUrl,
    pathPrefix: '/api/data/',
    maxPages: MAX_DATAVERSE_PAGES,
    label: `agent-connector-report:${entitySet}`,
    fetchPage: (url) =>
      fetchODataJson<ODataPage<T>>(url, {
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/json',
        'OData-MaxVersion': '4.0',
        'OData-Version': '4.0',
        Prefer: 'odata.maxpagesize=5000',
      },
      timeoutMs: 30000,
      errorFactory: (status) => new Error(`Dataverse [${entitySet}] HTTP ${status}`),
      }),
  })

  // The report joins bots to connection references, so a truncated or partial
  // list would silently drop rows; fail instead of returning a subset.
  if (!walk.complete) {
    throw new Error(`Dataverse [${entitySet}] exceeded ${MAX_DATAVERSE_PAGES} pages or returned an unexpected continuation link`)
  }
  return walk.items
}

export async function GET(req: NextRequest) {
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()

  const { searchParams } = new URL(req.url)
  const instanceUrl = searchParams.get('instanceUrl')

  if (!instanceUrl) {
    return Response.json({ error: 'Missing instanceUrl parameter' }, { status: 400 })
  }
  if (!isValidDataverseUrl(instanceUrl)) {
    return Response.json({ error: 'Invalid instanceUrl. Expected canonical Dataverse URL.' }, { status: 400 })
  }

  try {
    const token = await getDataverseTokenForUser(instanceUrl)
    if (!token) {
      return Response.json(
        { error: 'Could not acquire a Dataverse token for this environment. Confirm your account has access to it.' },
        { status: 502 },
      )
    }

    const base = instanceUrl.replace(/\/$/, '')

    // Step 1: fetch bots + connectionreferences in parallel
    const [bots, connectionRefs] = await Promise.all([
      dvFetch<{ botid: string; name: string }>(
        base, token, 'bots', ['botid', 'name'],
      ),
      dvFetch<{
        connectionreferenceid: string
        connectionreferencelogicalname: string
        connectionreferencedisplayname: string | null
        connectorid: string | null
      }>(
        base, token, 'connectionreferences',
        ['connectionreferenceid', 'connectionreferencelogicalname', 'connectionreferencedisplayname', 'connectorid'],
      ),
    ])

    // Step 1b: build solution map for connection references
    // Fetch solutions, then look up solutioncomponents by objectid (= connectionreferenceid).
    // Uses direct fetch (not dvFetch) to avoid URL construction issues with complex query params.
    const connRefSolutionMap = new Map<string, { id: string; name: string }>()
    // Solution names are enrichment only; a failed lookup leaves them blank and is reported, not hidden.
    let solutionLookupComplete = true
    const dvHeaders = {
      Authorization: `Bearer ${token}`,
      Accept: 'application/json',
      'OData-MaxVersion': '4.0',
      'OData-Version': '4.0',
    }
    try {
      // Fetch visible non-patch solutions → id → friendlyname map
      const solRes = await fetch(
        `${base}/api/data/v9.2/solutions?$select=solutionid,friendlyname,ismanaged&$filter=isvisible eq true and solutiontype ne 2&$orderby=friendlyname asc`,
        { headers: dvHeaders, signal: AbortSignal.timeout(15000) },
      )
      const solutionById = new Map<string, string>()
      if (solRes.ok) {
        const solData = await solRes.json()
        for (const s of solData.value ?? []) {
          const name: string = s.friendlyname ?? ''
          if (name && name !== 'Default Solution' && name !== 'Active Solution') {
            solutionById.set((s.solutionid ?? '').toLowerCase(), name)
          }
        }
      } else {
        solutionLookupComplete = false
      }

      // Fetch solutioncomponents for connection ref IDs in batches of 15
      const refIds = connectionRefs.map((r) => r.connectionreferenceid).filter(Boolean)
      const CHUNK = 15
      for (let i = 0; i < refIds.length; i += CHUNK) {
        const chunk = refIds.slice(i, i + CHUNK)
        const orFilter = chunk.map((id) => `objectid eq ${id}`).join(' or ')
        const scRes = await fetch(
          `${base}/api/data/v9.2/solutioncomponents?$select=objectid,_solutionid_value&$filter=${encodeURIComponent(orFilter)}`,
          { headers: dvHeaders, signal: AbortSignal.timeout(15000) },
        )
        if (!scRes.ok) {
          solutionLookupComplete = false
          continue
        }
        const scData = await scRes.json()
        for (const sc of scData.value ?? []) {
          const refId = (sc.objectid ?? '').toLowerCase()
          const solId = (sc._solutionid_value ?? '').toLowerCase()
          if (!refId || !solId || connRefSolutionMap.has(refId)) continue
          const solName = solutionById.get(solId)
          if (solName) connRefSolutionMap.set(refId, { id: solId, name: solName })
        }
      }
    } catch {
      solutionLookupComplete = false
      logger.warn('[agent-connector-report] Solution lookup failed')
    }

    // connectionref lookup: logicalName (lowercased) -> row
    const connRefByLogicalName = new Map<string, typeof connectionRefs[0]>()
    for (const ref of connectionRefs) {
      if (ref.connectionreferencelogicalname) {
        connRefByLogicalName.set(ref.connectionreferencelogicalname.toLowerCase(), ref)
      }
    }

    // Step 2: fetch botcomponents per bot, a few agents at a time so a large environment
    // does not open hundreds of concurrent Dataverse requests.
    const compResults = await mapWithConcurrency(bots, BOT_COMPONENT_CONCURRENCY, (bot) =>
      dvFetch<BotComponent>(
        base, token, 'botcomponents',
        ['botcomponentid', 'name', 'componenttype', 'data', 'content'],
        `_parentbotid_value eq ${bot.botid}`,
      ),
    )
    const botWithComps: BotWithComponents[] = bots.map((bot, index) => {
      const result = compResults[index]
      return result?.ok ? { bot, comps: result.value } : { bot, comps: [], fetchFailed: true }
    })
    // An agent whose components could not be read has unknown connectors, which is
    // not the same as an agent that uses none.
    const failedAgents = botWithComps
      .filter((entry) => entry.fetchFailed)
      .map(({ bot }) => ({ agentId: bot.botid, agentName: bot.name ?? '(unnamed)' }))

    // Diagnostics: counts only. Component content and upstream error text stay server-side.
    const debug = {
      botsCount: bots.length,
      connRefsCount: connectionRefs.length,
      compsTotal: 0,
      compsWithData: 0,
      compsWithContent: 0,
      refsExtracted: 0,
      fetchErrorCount: failedAgents.length,
    }
    for (const { comps } of botWithComps) {
      debug.compsTotal += comps.length
      for (const c of comps) {
        if (c.data) debug.compsWithData++
        if (c.content) debug.compsWithContent++
      }
    }

    // Step 3+4: parse, join, build rows
    const seen = new Set<string>()
    const rows: AgentConnectorRow[] = []

    for (const { bot, comps } of botWithComps) {
      for (const comp of comps) {
        const extracted = parseConnectionRefs(comp.data, comp.content)
        debug.refsExtracted += extracted.length
        for (const { logicalName, apiName } of extracted) {
          const connRef = connRefByLogicalName.get(logicalName.toLowerCase())

          const dedupeKey = `${bot.botid}::${connRef?.connectionreferenceid ?? logicalName}`
          if (seen.has(dedupeKey)) continue
          seen.add(dedupeKey)

          const rawConnectorId = connRef?.connectorid ?? apiName ?? null
          const refId = (connRef?.connectionreferenceid ?? '').toLowerCase()
          const solution = refId ? connRefSolutionMap.get(refId) : undefined
          rows.push({
            agentName: bot.name ?? '(unnamed)',
            agentId: bot.botid,
            connectionReferenceName:
              connRef?.connectionreferencedisplayname ??
              connRef?.connectionreferencelogicalname ??
              logicalName,
            connectionReferenceId: connRef?.connectionreferenceid ?? null,
            connectorName: rawConnectorId
              ? rawConnectorId.replace(/^\/providers\/Microsoft\.PowerApps\/apis\//i, '')
              : null,
            connectorId: rawConnectorId,
            solutionName: solution?.name ?? null,
            solutionId: solution?.id ?? null,
            environmentInstanceUrl: instanceUrl,
          })
        }
      }
    }

    rows.sort((a, b) => {
      const an = a.agentName.toLowerCase()
      const bn = b.agentName.toLowerCase()
      if (an !== bn) return an < bn ? -1 : 1
      return (a.connectorName ?? '').toLowerCase() < (b.connectorName ?? '').toLowerCase() ? -1 : 1
    })

    return Response.json({
      rows,
      counts: {
        agents: bots.length,
        connectionReferences: connectionRefs.length,
        mappings: rows.length,
      },
      // `partial` is true when any agent's components could not be read; those agents are listed
      // so the UI never presents them as having no connectors.
      partial: failedAgents.length > 0,
      failedAgents,
      solutionLookupComplete,
      debug,
    })
  } catch (e) {
    return toClientError(e, { fallback: "Request failed", status: 500, logPrefix: 'agent-connector-report' })
  }
}
