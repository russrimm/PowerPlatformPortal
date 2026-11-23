import type { NextRequest } from 'next/server'
import { verifyAuth, UNAUTHORIZED_RESPONSE, requirePermission } from '@/lib/api-auth'
import { getDelegatedGraphToken } from '@/lib/delegatedGraph'
import { toClientError } from '@/lib/api-errors'
import { GetUsersByIdsSchema } from '@/lib/schemas/directory'

interface GraphDirectoryObject {
  id?: string
  displayName?: string
  userPrincipalName?: string
  mail?: string
}

interface GraphDirectoryObjectsResponse {
  value?: GraphDirectoryObject[]
}

interface UserLookup {
  displayName?: string
  userPrincipalName?: string
  mail?: string
}

export async function POST(req: NextRequest) {
  // Verify authentication
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()

  const denied = requirePermission(session, 'portal.read')
  if (denied) return denied

  try {
    const parsed = GetUsersByIdsSchema.safeParse(await req.json());
    if (!parsed.success) {
      return Response.json(
        { error: 'Invalid request', issues: parsed.error.issues },
        { status: 400 }
      );
    }
    const ids = parsed.data.ids ?? [];
    if (!ids.length) return Response.json({ value: [] });

    // Get Graph token
    const access_token = await getDelegatedGraphToken()

    // Use getByIds to resolve users (supports up to 100 per call)
    const graphRes = await fetch('https://graph.microsoft.com/v1.0/directoryObjects/getByIds', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${access_token}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ ids, types: ['user'] })
    });
    const text = await graphRes.text();
    let json: GraphDirectoryObjectsResponse | { raw: string };
    try { json = JSON.parse(text); } catch { json = { raw: text }; }
    if (!graphRes.ok) {
      return Response.json({ error: 'Graph API error', details: json }, { status: graphRes.status });
    }

    // Normalize into { id -> {displayName, userPrincipalName, mail} }
    const map: Record<string, UserLookup> = {};
    for (const obj of 'value' in json ? json.value || [] : []) {
      if (!obj?.id) continue;
      map[obj.id.toLowerCase()] = {
        displayName: obj.displayName,
        userPrincipalName: obj.userPrincipalName,
        mail: obj.mail
      };
    }
    return Response.json({ map });
  } catch (e) {
    console.error('get-users-by-ids route error:', e);
    return toClientError(e, { fallback: 'Request failed', status: 500 });
  }
}
