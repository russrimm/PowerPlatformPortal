import type { NextRequest } from 'next/server'
import { verifyAuth, UNAUTHORIZED_RESPONSE } from '@/lib/api-auth'
import { cache10min, scopeCacheKey } from '@/lib/cache'
import { getDataverseTokenForUser } from '@/lib/graphClient'
import { isValidDataverseUrl } from '@/lib/validators'
import { toClientError } from '@/lib/api-errors'

const NOT_AN_ORG_MEMBER = '0x80072560'
const ORG_DISABLED = '0x8004a104'
const ORG_MEMBERSHIP_REQUIRED = 'org_membership_required'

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
        if (code === NOT_AN_ORG_MEMBER) status = 403
        else if (code === ORG_DISABLED) status = 503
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
    const knownCodes = [NOT_AN_ORG_MEMBER, ORG_DISABLED]
    if (error.code && knownCodes.includes(error.code)) {
      console.warn('Organization route known error:', error.code, error.message)
    } else {
      console.error('Organization route error:', e);
    }
    // The client cannot read the upstream error body, so the not-a-member case
    // (a 403 on this route) is reported with a fixed code, never upstream text.
    return toClientError(e, {
      fallback: 'Request failed',
      ...(error.code === NOT_AN_ORG_MEMBER ? { extra: { reason: ORG_MEMBERSHIP_REQUIRED } } : {}),
    });
  }
}
