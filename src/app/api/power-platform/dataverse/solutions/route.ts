import type { NextRequest } from 'next/server'
// Prefer the signed-in user's delegated Dataverse token (OBO). The app-only
// client-credentials token only works if the Azure AD app is registered as an
// Application User in the target Dataverse environment, which is often not set
// up for the Default environment. The delegated flow uses the admin user's own
// Dataverse membership, which almost always works.
import { verifyAuth, UNAUTHORIZED_RESPONSE } from '@/lib/api-auth'
import { cache10min } from '@/lib/cache'
import { readSolutionCache, solutionListCacheKey } from '@/lib/power-platform/solutionCache.server'
import { getDataverseTokenForUser } from '@/lib/graphClient'
import { getServerTokens } from '@/lib/getServerToken'
import { getDataverseDelegatedToken } from '@/lib/ppToken'
import { isValidDataverseUrl } from '@/lib/validators'
import { toClientError } from '@/lib/api-errors'

interface DataverseErrorResponse {
  error?: {
    code?: string
    message?: string
  }
  raw?: string
  /** Set when this organization rejected the extended columns and only the legacy set was read. */
  metadataLimited?: boolean
}

interface DataverseRouteError extends Error {
  status?: number
  code?: string
}

const LEGACY_SOLUTION_COLUMNS = [
  'friendlyname',
  'version',
  'uniquename',
  'solutionid',
  'ismanaged',
  'isvisible',
  'createdon',
  'modifiedon',
  'updatedon',
  'installedon',
  'enabledforsourcecontrolintegration',
  'sourcecontrolsyncstatus',
]

// Documented columns beyond the legacy set. An older organization can reject one, so the
// route retries with the legacy select instead of failing the whole list.
const EXTENDED_SOLUTION_COLUMNS = [
  ...LEGACY_SOLUTION_COLUMNS,
  'description',
  'isapimanaged',
  'solutiontype',
  'solutionpackageversion',
  'templatesuffix',
  '_parentsolutionid_value',
  '_publisherid_value',
]

async function fetchSolutions(instanceUrl: string, accessToken: string, extended = true): Promise<DataverseErrorResponse> {
  const base = instanceUrl.replace(/\/$/, '')
  const select = (extended ? EXTENDED_SOLUTION_COLUMNS : LEGACY_SOLUTION_COLUMNS).join(',')
  const expand = encodeURIComponent(
    extended
      ? 'createdby($select=fullname,systemuserid),modifiedby($select=fullname,systemuserid),publisherid($select=publisherid,friendlyname,uniquename,customizationprefix)'
      : 'createdby($select=fullname,systemuserid)',
  )
  const filter = encodeURIComponent('(solutiontype ne 2) and (isvisible eq true)')
  const orderby = encodeURIComponent('friendlyname asc')
  const apiUrl = `${base}/api/data/v9.2/solutions?$select=${select}&$expand=${expand}&$filter=${filter}&$orderby=${orderby}`
  const dvRes = await fetch(apiUrl, {
    headers: {
      Authorization: `Bearer ${accessToken}`,
      Accept: 'application/json',
      'OData-MaxVersion': '4.0',
      'OData-Version': '4.0',
      Prefer: 'odata.include-annotations="OData.Community.Display.V1.FormattedValue"'
    },
  })
  const text = await dvRes.text()
  let result: DataverseErrorResponse
  try { result = JSON.parse(text) as DataverseErrorResponse } catch { result = { raw: text } }
  if (!dvRes.ok) {
    const code = result?.error?.code || ''
    const message = result?.error?.message || ''
    // 0x80072560 = principal is not a member of this Dataverse org — treat as 403
    // 0x8004a104 = org is disabled / being restored — treat as 503
    let status = dvRes.status
    if (code === '0x80072560') status = 403
    else if (code === '0x8004a104') status = 503
    const err = new Error(message || JSON.stringify(result)) as DataverseRouteError
    err.status = status
    err.code = code
    throw err
  }
  return result
}

async function fetchSolutionsWithFallback(instanceUrl: string, accessToken: string): Promise<DataverseErrorResponse> {
  try {
    return await fetchSolutions(instanceUrl, accessToken, true)
  } catch (error) {
    if ((error as DataverseRouteError).status !== 400) throw error
    const legacy = await fetchSolutions(instanceUrl, accessToken, false)
    return { ...legacy, metadataLimited: true }
  }
}

export async function GET(req: NextRequest) {
  // Verify authentication
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()

  try {
    const { searchParams } = new URL(req.url)
    const instanceUrl = searchParams.get('instanceUrl')
    if (!instanceUrl) {
      return Response.json({ error: 'Missing instanceUrl parameter' }, { status: 400 })
    }
    if (!isValidDataverseUrl(instanceUrl)) {
      return Response.json({ error: 'Invalid instanceUrl. Expected canonical Dataverse URL.' }, { status: 400 })
    }

    const forceRefresh = searchParams.get('refresh') === 'true'
    const json = await readSolutionCache(solutionListCacheKey(session, instanceUrl), { refresh: forceRefresh, cache: cache10min }, async () => {
      let delegatedError: DataverseRouteError | null = null

      // 1) Prefer the signed-in user's delegated token (OBO)
      try {
        const { accessToken, idToken, refreshToken } = await getServerTokens()
        if (accessToken || idToken || refreshToken) {
          const userToken = await getDataverseDelegatedToken({
            userAccessToken: accessToken ?? undefined,
            userIdToken: idToken ?? undefined,
            refreshToken: refreshToken ?? undefined,
            instanceUrl,
          })
          if (userToken) return await fetchSolutionsWithFallback(instanceUrl, userToken)
        }
      } catch (err) {
        delegatedError = err as DataverseRouteError
        // 0x8004a104 (org disabled) is environment state, not auth — propagate immediately
        if (delegatedError.code === '0x8004a104') throw err
        console.warn('[Solutions] Delegated token attempt failed, falling back to app-only:', delegatedError.code || delegatedError.message || err)
      }

      // 2) Fall back to app-only client credentials token
      try {
        const appToken = await getDataverseTokenForUser(instanceUrl)
        return await fetchSolutionsWithFallback(instanceUrl, appToken)
      } catch (err) {
        const appError = err as DataverseRouteError
        // If both flows failed with "not a member" (0x80072560), surface a richer error
        // that tells the admin which fix to apply.
        if (delegatedError?.code === '0x80072560' && appError.code === '0x80072560') {
          const combined = new Error(
            'Neither the signed-in user nor the app registration is a member of this Dataverse organization. Add yourself (or the app) as an Application User in the environment (Power Platform admin center → Environment → Settings → Users + permissions → Application users) and assign a security role.'
          ) as DataverseRouteError
          combined.status = 403
          combined.code = '0x80072560'
          throw combined
        }
        // Re-throw the most actionable error (prefer the app-token error since it ran last)
        throw err
      }
    })
    return Response.json(json)
  } catch (e) {
    const error = e as DataverseRouteError
    const knownCodes = ['0x80072560', '0x8004a104']
    if (error.code && knownCodes.includes(error.code)) {
      console.warn('Solutions route known error:', error.code, error.message)
    } else {
      console.error('Solutions route error:', e)
    }
    const status = error.status || 500
    return toClientError(e, { fallback: 'Request failed' });
  }
}
