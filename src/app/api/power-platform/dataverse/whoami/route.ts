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

    // Acquire token scoped to the Dataverse org URL
    const access_token = await getDataverseTokenForUser(instanceUrl)

    const json = await cache10min(scopeCacheKey(`power-platform:dataverse-whoami:${instanceUrl}`, session), async () => {
      const apiUrl = `${instanceUrl.replace(/\/$/, '')}/api/data/v9.2/WhoAmI`;
      const dvRes = await fetch(apiUrl, {
        headers: { Authorization: `Bearer ${access_token}`, Accept: 'application/json', 'OData-MaxVersion': '4.0', 'OData-Version': '4.0' },
      });
      const result = await dvRes.json().catch(() => ({}));
      if (!dvRes.ok) throw new Error(JSON.stringify(result));
      return result;
    });
    return Response.json(json);
  } catch (e) {
    console.error('WhoAmI route error:', e);
    return toClientError(e, { fallback: 'Request failed', status: 500 });
  }
}
