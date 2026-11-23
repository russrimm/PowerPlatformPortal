import { getUserDataverseToken } from '@/lib/dataverseDelegated'
import { withRouteTemplate } from '@/lib/routeTemplate'
import { DataverseSourceAppsQuerySchema } from '@/lib/schemas/dataverseSolutions'
import { NextResponse } from 'next/server'

const GUID_RE = /^[0-9a-f]{8}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{12}$/i
const CANVAS_APP_COMPONENT_TYPE = 300
const APP_LOOKUP_CONCURRENCY = 5

interface SolutionComponentRow {
  objectid?: string
}

interface CanvasAppRow {
  canvasappid?: string
  name?: string
  displayname?: string
}

function cleanGuid(value: string): string {
  return value.replace(/[{}]/g, '').toLowerCase()
}

export const GET = withRouteTemplate(async ({ request }) => {
  const { searchParams } = new URL(request.url)
  const parsed = DataverseSourceAppsQuerySchema.safeParse(Object.fromEntries(searchParams))
  if (!parsed.success) {
    return NextResponse.json({ error: 'Invalid source apps request', issues: parsed.error.issues }, { status: 400 })
  }

  const { instanceUrl, solutionId: cleanSolutionId } = parsed.data
  try {
    const token = await getUserDataverseToken(instanceUrl)
    const base = instanceUrl.replace(/\/$/, '')
    const componentFilter = encodeURIComponent(`_solutionid_value eq ${cleanSolutionId} and componenttype eq ${CANVAS_APP_COMPONENT_TYPE}`)
    const componentsUrl = `${base}/api/data/v9.2/solutioncomponents?$select=objectid&$filter=${componentFilter}`

    const componentsRes = await fetch(componentsUrl, {
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/json',
        'OData-MaxVersion': '4.0',
        'OData-Version': '4.0',
      },
    })

    if (!componentsRes.ok) {
      const text = await componentsRes.text()
      return NextResponse.json(
        { error: 'Failed to query solution components', details: text.slice(0, 1000) },
        { status: componentsRes.status }
      )
    }

    const componentsData = await componentsRes.json() as { value?: SolutionComponentRow[] }
    const appIds = [...new Set((componentsData.value ?? []).map(row => row.objectid).filter((id): id is string => !!id))]

    const apps: Array<{ appId: string; canvasAppId: string; displayName?: string; name?: string }> = []
    const fetchSourceApp = async (cleanAppId: string) => {
      const appRes = await fetch(`${base}/api/data/v9.2/canvasapps(${cleanAppId})?$select=canvasappid,name,displayname`, {
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: 'application/json',
          'OData-MaxVersion': '4.0',
          'OData-Version': '4.0',
        },
      })

      if (appRes.status === 404) return { cleanAppId, notFound: true as const }
      if (!appRes.ok) return { cleanAppId, failedStatus: appRes.status }
      return { cleanAppId, app: await appRes.json() as CanvasAppRow }
    }

    // Bounded parallel batches replace one sequential round trip per app. Batches are
    // consumed in order, so response order and first-error behavior are unchanged.
    const validAppIds = appIds.map(cleanGuid).filter(id => GUID_RE.test(id))
    for (let i = 0; i < validAppIds.length; i += APP_LOOKUP_CONCURRENCY) {
      const results = await Promise.allSettled(validAppIds.slice(i, i + APP_LOOKUP_CONCURRENCY).map(fetchSourceApp))
      for (const outcome of results) {
        if (outcome.status === 'rejected') throw outcome.reason
        const result = outcome.value
        if ('notFound' in result) continue
        if ('failedStatus' in result) {
          return NextResponse.json(
            { error: `Failed to load source app ${result.cleanAppId}` },
            { status: result.failedStatus }
          )
        }
        const canvasAppId = result.app.canvasappid || result.cleanAppId
        apps.push({
          appId: result.app.name || canvasAppId,
          canvasAppId,
          displayName: result.app.displayname,
          name: result.app.name,
        })
      }
    }

    return NextResponse.json({ apps })
  } catch (error) {
    console.error('[Solution Source Apps] Request failed:', error instanceof Error ? error.name : typeof error)
    throw error
  }
}, {
  permission: 'portal.read',
  errorMessage: 'Failed to load source apps',
})
