import type { NextRequest } from 'next/server'
import { verifyAuth, UNAUTHORIZED_RESPONSE } from '@/lib/api-auth'
import { cache10min, scopeCacheKey } from '@/lib/cache'
import { getDataverseTokenForUser } from '@/lib/dataverseToken'
import { isValidDataverseUrl } from '@/lib/validators'
import { toClientError } from '@/lib/api-errors'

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
    const select = searchParams.get('$select') || 'conversationtranscriptid,name,content,createdon,modifiedon,_ownerid_value';
    const orderby = searchParams.get('$orderby') || 'createdon desc';
    const filter = searchParams.get('$filter') || '';
    const top = searchParams.get('$top') || '50';
    const expand = searchParams.get('$expand') || '';

    const data = await cache10min(
      scopeCacheKey(`power-platform:dataverse-conversationtranscripts:${instanceUrl}:${select}:${orderby}:${filter}:${top}:${expand}`, session),
      async () => {
        // Use getDataverseTokenForUser which correctly normalizes the URL scope
        // (.api.crm.dynamics.com → .crm.dynamics.com) and caches the token
        const access_token = await getDataverseTokenForUser(instanceUrl);
        if (!access_token) {
          throw new Error('Failed to acquire Dataverse token. Check DATAVERSE_CLIENT_ID, DATAVERSE_CLIENT_SECRET, and DATAVERSE_TENANT_ID environment variables.');
        }

        const base = instanceUrl.replace(/\/$/, '');
        const params = new URLSearchParams();
        params.set('$select', select);
        params.set('$orderby', orderby);
        params.set('$top', top);
        if (filter) params.set('$filter', filter);
        if (expand) params.set('$expand', expand);
        const apiUrl = `${base}/api/data/v9.2/conversationtranscripts?${params.toString()}`;
        const dvRes = await fetch(apiUrl, {
          headers: {
            Authorization: `Bearer ${access_token}`,
            Accept: 'application/json',
            'OData-MaxVersion': '4.0',
            'OData-Version': '4.0',
            'Prefer': 'odata.include-annotations="OData.Community.Display.V1.FormattedValue"',
          },
        });
        if (!dvRes.ok) {
          const text = await dvRes.text();
          throw new Error(`Dataverse API error: ${dvRes.status} ${text.substring(0, 200)}`);
        }
        return await dvRes.json();
      }
    );
    return Response.json(data);
  } catch (err) {
    console.error('Conversation transcripts route error:', err);
    return toClientError(err, { fallback: 'Request failed', status: 500 });
  }
}
