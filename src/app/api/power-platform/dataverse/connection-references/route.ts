import type { NextRequest } from 'next/server'
import { verifyAuth, UNAUTHORIZED_RESPONSE } from '@/lib/api-auth'
import { cache10min, scopeCacheKey } from '@/lib/cache'
import { getDataverseTokenForUser } from '@/lib/graphClient'
import { isValidDataverseUrl } from '@/lib/validators'
import { toClientError } from '@/lib/api-errors'

const CLIENT_ID = process.env.DATAVERSE_CLIENT_ID || process.env.AZURE_CLIENT_ID
const CLIENT_SECRET = process.env.DATAVERSE_CLIENT_SECRET || process.env.AZURE_CLIENT_SECRET
const TENANT_ID = process.env.DATAVERSE_TENANT_ID || process.env.AZURE_TENANT_ID

interface DataverseErrorResponse {
  error?: {
    code?: string
    message?: string
  }
}

interface DataverseConnectionReference {
  connectionreferenceid?: string
  connectionreferencelogicalname?: string
  connectorid?: string
  connectionreferencedisplayname?: string
  statecode?: number
}

interface DataverseConnectionReferenceResponse extends DataverseErrorResponse {
  value?: DataverseConnectionReference[]
}

interface DataverseRouteError extends Error {
  status?: number
  code?: string
}

interface ConnectionReferenceSummary {
  connectorid: string | null
  displayname: string | null
  statecode: number | null
  id: string | null
}

/**
 * GET /api/power-platform/dataverse/connection-references?instanceUrl={instanceUrl}
 * Fetches all connectionreferences from a Dataverse org.
 * Returns a map of connectionreferencelogicalname → { connectorid, displayname, statecode }
 */
export async function GET(req: NextRequest) {
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()

  const url = new URL(req.url)
  const instanceUrl = url.searchParams.get('instanceUrl')

  if (!instanceUrl) {
    return Response.json({ error: 'Missing instanceUrl parameter' }, { status: 400 })
  }
  if (!isValidDataverseUrl(instanceUrl)) {
    return Response.json({ error: 'Invalid instanceUrl. Expected canonical Dataverse URL.' }, { status: 400 })
  }

  try {
    const access_token = await getDataverseTokenForUser(instanceUrl)

    const data = await cache10min(
      scopeCacheKey(`power-platform:dataverse-connectionrefs:${instanceUrl}`, session),
      async () => {
        const base = instanceUrl.replace(/\/$/, '')
        const select = [
          'connectionreferenceid',
          'connectionreferencelogicalname',
          'connectorid',
          'connectionreferencedisplayname',
          'statecode',
        ].join(',')
        const apiUrl = `${base}/api/data/v9.2/connectionreferences?$select=${select}`

        const dvRes = await fetch(apiUrl, {
          headers: {
            Authorization: `Bearer ${access_token}`,
            Accept: 'application/json',
            'OData-MaxVersion': '4.0',
            'OData-Version': '4.0',
          },
        })

        const result = await dvRes.json().catch(() => ({})) as DataverseConnectionReferenceResponse
        if (!dvRes.ok) {
          const code = result?.error?.code || ''
          const message = result?.error?.message || ''
          const err = new Error(message || JSON.stringify(result)) as DataverseRouteError
          err.status = dvRes.status
          err.code = code
          throw err
        }

        // Build a lookup map: logicalName → { connectorid, displayname, statecode, id }
        const map: Record<string, ConnectionReferenceSummary> = {}
        if (Array.isArray(result.value)) {
          for (const ref of result.value) {
            const logicalName = ref.connectionreferencelogicalname
            if (logicalName) {
              map[logicalName] = {
                connectorid: ref.connectorid || null,
                displayname: ref.connectionreferencedisplayname || null,
                statecode: ref.statecode ?? null,
                id: ref.connectionreferenceid || null,
              }
            }
          }
        }
        return map
      }
    )

    return Response.json(data)
  } catch (e) {
    console.error('[Connection References API] Error:', e)
    return toClientError(e, { fallback: 'Request failed' });
  }
}
