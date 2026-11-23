import type { NextRequest } from 'next/server'
// Use Dataverse-specific credentials if available, fallback to general Azure credentials
import { verifyAuth, UNAUTHORIZED_RESPONSE } from '@/lib/api-auth'
import { cache10min, scopeCacheKey } from '@/lib/cache'
import { getDataverseTokenForUser } from '@/lib/graphClient'
import { isValidDataverseUrl } from '@/lib/validators'
import { toClientError } from '@/lib/api-errors'

const CLIENT_ID = process.env.DATAVERSE_CLIENT_ID || process.env.AZURE_CLIENT_ID;
const CLIENT_SECRET = process.env.DATAVERSE_CLIENT_SECRET || process.env.AZURE_CLIENT_SECRET;
const TENANT_ID = process.env.DATAVERSE_TENANT_ID || process.env.AZURE_TENANT_ID;

interface DataverseErrorResponse {
  error?: {
    code?: string
    message?: string
  }
}

interface DataverseRouteError extends Error {
  status?: number
  code?: string
}

interface WhoAmIResponse {
  OrganizationId?: string
  organizationId?: string
}

export async function GET(req: NextRequest) {
  // Verify authentication
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()

  try {
    const { searchParams } = new URL(req.url);
    const instanceUrl = searchParams.get('instanceUrl');
    if (!instanceUrl) {
      return Response.json({ error: 'Missing instanceUrl parameter' }, { status: 400 });
    }
    if (!isValidDataverseUrl(instanceUrl)) {
      return Response.json({ error: 'Invalid instanceUrl. Expected canonical Dataverse URL.' }, { status: 400 });
    }

    // console.log('[Organization API] Fetching for instance:', instanceUrl)

    // Normalize the instance URL - ensure it uses the API format
    const normalizedUrl = instanceUrl.replace(/\/$/, '')
    
    // If it's using the plain .crm.dynamics.com format, don't convert it
    // The API endpoint works with both formats
    
    // console.log('[Organization API] Using URL:', normalizedUrl)

    const json = await cache10min(scopeCacheKey(`power-platform:dataverse-organization:${normalizedUrl}`, session), async () => {
      // Re-acquire token inside the cache closure so the memoized function always
      // uses a valid token (the token helper has its own cache keyed on scope).
      const access_token = await getDataverseTokenForUser(normalizedUrl)

      const buildUpstreamError = (res: Response, body: DataverseErrorResponse, label: string) => {
        const code = body?.error?.code || ''
        const message = body?.error?.message || ''
        // 0x80072560 = app/user is not a member of this Dataverse org — treat as 403
        // 0x8004a104 = org is disabled / being restored — treat as 503
        let status = res.status
        if (code === '0x80072560') status = 403
        else if (code === '0x8004a104') status = 503
        const err = new Error(message || `Dataverse ${label} error: ${res.status}`) as DataverseRouteError
        err.status = status
        err.code = code
        return err
      }

      // WhoAmI -> OrganizationId -> retrieve that single Organization row
      const whoAmIUrl = `${normalizedUrl}/api/data/v9.2/WhoAmI`;
      const whoRes = await fetch(whoAmIUrl, {
        headers: { Authorization: `Bearer ${access_token}`, Accept: 'application/json', 'OData-MaxVersion': '4.0', 'OData-Version': '4.0' },
      })
      const whoJson = await whoRes.json().catch(() => ({})) as WhoAmIResponse & DataverseErrorResponse
      if (!whoRes.ok) throw buildUpstreamError(whoRes, whoJson, 'WhoAmI')
      const organizationId = whoJson?.OrganizationId || whoJson?.organizationId
      if (!organizationId) throw new Error('WhoAmI did not return OrganizationId')

      const apiUrl = `${normalizedUrl}/api/data/v9.2/organizations(${organizationId})`;
      const dvRes = await fetch(apiUrl, {
        headers: { Authorization: `Bearer ${access_token}`, Accept: 'application/json', 'OData-MaxVersion': '4.0', 'OData-Version': '4.0' },
      });
      const result = await dvRes.json().catch(() => ({})) as DataverseErrorResponse
      if (!dvRes.ok) throw buildUpstreamError(dvRes, result, 'org')
      return result;
    });

    return Response.json(json);
  } catch (e) {
    const error = e as DataverseRouteError
    const knownCodes = ['0x80072560', '0x8004a104']
    if (error.code && knownCodes.includes(error.code)) {
      console.warn('Organization route known error:', error.code, error.message)
    } else {
      console.error('Organization route error:', e);
    }
    const status = error.status || 500
    return toClientError(e, { fallback: 'Request failed' });
  }
}
