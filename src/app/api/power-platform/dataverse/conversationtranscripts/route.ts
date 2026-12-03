import type { NextRequest } from 'next/server'
import { verifyAuth, UNAUTHORIZED_RESPONSE } from '@/lib/api-auth'
import { cache10min, scopeCacheKey } from '@/lib/cache'
import { getDataverseTokenForUser } from '@/lib/dataverseToken'
import { isValidDataverseUrl } from '@/lib/validators'
import { toClientError } from '@/lib/api-errors'
import { DelegatedAuthRequiredError, isDelegatedAuthRequiredError } from '@/lib/auth/errors'
import { fetchODataJson } from '@/lib/dataversePagination'
import { classifyDataverseReadFailure, describeFailureForLog } from '@/lib/dataverseFailure'
import { logger } from '@/lib/logger'

// Conversation content is end-user data that depends on the caller's own roles.
const NO_STORE = { 'Cache-Control': 'private, no-store' }

// Client-safe sentences. describeClientApiError drops server detail text of 300 characters or more.
const FORBIDDEN_MESSAGE =
  'You do not have permission to read conversation transcripts in this environment. ' +
  'It needs the Bot Transcript Viewer security role. Ask an environment administrator to assign it to you.'
const REAUTH_MESSAGE = 'Dataverse did not accept the sign-in for this environment. Sign in again and retry.'
const UNAVAILABLE_MESSAGE =
  'Dataverse returned an error or did not respond, so conversation transcripts could not be read. Try again in a few minutes.'

/** A failed read answers with a fixed message chosen from the status and Dataverse code, never the upstream text. */
function failureResponse(error: unknown): Response {
  const failure = classifyDataverseReadFailure(error)
  logger.warn(`[dataverse/conversationtranscripts] Read failed (${describeFailureForLog(failure, error)})`)

  switch (failure.kind) {
    case 'forbidden':
      return Response.json(
        {
          error: FORBIDDEN_MESSAGE,
          code: 'dataverse_role_required',
          requiredRole: 'Bot Transcript Viewer',
          permissionError: true,
        },
        { status: 403, headers: NO_STORE },
      )
    case 'reauth_required':
      return Response.json({ error: REAUTH_MESSAGE, requiresAuth: true }, { status: 401, headers: NO_STORE })
    case 'not_applicable':
      // The table does not exist here, so the environment has no Copilot Studio data. That is not a failure.
      return Response.json({ value: [], notApplicable: true }, { headers: NO_STORE })
    default:
      return Response.json({ error: UNAVAILABLE_MESSAGE, code: 'dataverse_unavailable' }, { status: 502, headers: NO_STORE })
  }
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
    const select = searchParams.get('$select') || 'conversationtranscriptid,name,content,createdon,modifiedon,_ownerid_value';
    const orderby = searchParams.get('$orderby') || 'createdon desc';
    const filter = searchParams.get('$filter') || '';
    const top = searchParams.get('$top') || '50';
    const expand = searchParams.get('$expand') || '';

    // The loader throws on any failure and a rejection is never cached, so only a successful read is stored.
    const data = await cache10min(
      scopeCacheKey(`power-platform:dataverse-conversationtranscripts:${instanceUrl}:${select}:${orderby}:${filter}:${top}:${expand}`, session),
      async () => {
        // Use getDataverseTokenForUser which correctly normalizes the URL scope
        // (.api.crm.dynamics.com → .crm.dynamics.com) and caches the token
        const access_token = await getDataverseTokenForUser(instanceUrl);
        if (!access_token) throw new Error('Dataverse token unavailable');

        const base = instanceUrl.replace(/\/$/, '');
        const params = new URLSearchParams();
        params.set('$select', select);
        params.set('$orderby', orderby);
        params.set('$top', top);
        if (filter) params.set('$filter', filter);
        if (expand) params.set('$expand', expand);
        const apiUrl = `${base}/api/data/v9.2/conversationtranscripts?${params.toString()}`;
        return await fetchODataJson<unknown>(apiUrl, {
          headers: {
            Authorization: `Bearer ${access_token}`,
            Accept: 'application/json',
            'OData-MaxVersion': '4.0',
            'OData-Version': '4.0',
            'Prefer': 'odata.include-annotations="OData.Community.Display.V1.FormattedValue"',
          },
        });
      }
    );
    return Response.json(data, { headers: NO_STORE });
  } catch (err) {
    if (isDelegatedAuthRequiredError(err)) {
      // The original message can carry raw AADSTS text, so only its vetted fields are kept.
      const safe = new DelegatedAuthRequiredError(err.reason, undefined, err.requiredScopes, err.clientDetail);
      return toClientError(safe, { logPrefix: 'dataverse/conversationtranscripts' });
    }
    return failureResponse(err);
  }
}
