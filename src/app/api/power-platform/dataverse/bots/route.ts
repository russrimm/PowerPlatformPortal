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

export async function GET(req: NextRequest) {
  // Verify authentication
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()

  try {
    // Get instanceUrl from query parameters
    const url = new URL(req.url);
    const instanceUrl = url.searchParams.get('instanceUrl');
    
    if (!instanceUrl) {
      console.error('[Bots API] Missing instanceUrl parameter. URL:', req.url);
      return Response.json({ error: 'Missing instanceUrl parameter' }, { status: 400 });
    }

    if (!isValidDataverseUrl(instanceUrl)) {
      return Response.json({ error: 'Invalid instanceUrl. Expected canonical Dataverse URL.' }, { status: 400 });
    }
    
    // console.log('[Bots API] Fetching bots for instance:', instanceUrl);

    const json = await cache10min(scopeCacheKey(`power-platform:dataverse-bots:${instanceUrl}`, session), async () => {
      // Re-acquire token inside the cache closure so the memoized function always
      // uses a valid token (the token helper has its own cache keyed on scope).
      const access_token = await getDataverseTokenForUser(instanceUrl)

      // Retrieve list of Copilot Studio Agents (bot entity)
      const base = instanceUrl.replace(/\/$/, '');
      const select = [
          'botid', 'name', 'schemaname', 'runtimeprovider',
          'publishedon', 'statecode', 'statuscode',
          'createdon', 'modifiedon', '_ownerid_value', '_createdby_value', '_modifiedby_value', '_publishedby_value',
          // Security & access fields from official bot entity schema
          'authenticationmode', 'authenticationtrigger', 'accesscontrolpolicy',
          'authorizedsecuritygroupids', 'language', 'ismanaged',
          // Source/provenance fields useful for agent inventory governance
          'origin', 'componentstate', 'solutionid', 'supportedlanguages',
          // Config & template
          'template', 'configuration',
        ].join(',');
      const orderby = encodeURIComponent('name asc');
      const apiUrl = `${base}/api/data/v9.2/bots?$select=${select}&$orderby=${orderby}`;
      const dvRes = await fetch(apiUrl, {
        headers: { Authorization: `Bearer ${access_token}`, Accept: 'application/json', 'OData-MaxVersion': '4.0', 'OData-Version': '4.0', Prefer: 'odata.include-annotations="OData.Community.Display.V1.FormattedValue"' },
      });
      const result = await dvRes.json().catch(() => ({})) as DataverseErrorResponse;
      if (!dvRes.ok) {
        const code = result?.error?.code || ''
        const message = result?.error?.message || ''
        // 0x80072560 = app is not a member of this Dataverse org — treat as 403
        // 0x8004a104 = org is disabled / being restored — treat as 503
        let status = dvRes.status
        if (code === '0x80072560') status = 403
        else if (code === '0x8004a104') status = 503
        const err = new Error(message || JSON.stringify(result)) as DataverseRouteError
        err.status = status
        err.code = code
        console.error(`[Bots API] Dataverse ${dvRes.status} for ${base}: code=${code || '(none)'} message=${message || '(none)'}`)
        throw err
      }

      // NOTE: Components are intentionally NOT fetched inline here.
      // Embedding all component content/data fields per bot easily exceeds the
      // Next.js 2MB unstable_cache limit. Components are available on demand
      // via /api/power-platform/copilot-studio/components.
      return result;
    });
    return Response.json(json);
  } catch (e) {
    const error = e as DataverseRouteError
    // Known upstream Dataverse conditions — return a friendly, client-safe
    // payload with `code` preserved so the UI can render an actionable message
    // even in production (where toClientError strips diagnostic fields).
    if (error.code === '0x80072560') {
      console.warn('Bots route: user/app is not a member of the Dataverse org')
      return Response.json(
        {
          error: 'You do not have access to this Dataverse organization. Grant the app access in the environment admin settings.',
          code: '0x80072560',
          accessDenied: true,
        },
        { status: 403 },
      )
    }
    if (error.code === '0x8004a104') {
      console.warn('Bots route: Dataverse org is disabled or being restored')
      return Response.json(
        {
          error: 'This Dataverse organization is currently disabled or being restored. Try again once the environment is back online.',
          code: '0x8004a104',
          unavailable: true,
        },
        { status: 503 },
      )
    }
    console.error('Bots route error:', e)
    return toClientError(e, { fallback: 'Failed to fetch agents' });
  }
}
