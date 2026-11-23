import { verifyAuth, UNAUTHORIZED_RESPONSE } from '@/lib/api-auth'
import { cache10min, scopeCacheKey } from '@/lib/cache'
import { getDelegatedGraphToken } from '@/lib/delegatedGraph'
import { toClientError } from '@/lib/api-errors'
import type { NextRequest } from 'next/server'

// Known Power Platform / Azure system account GUIDs that are not real Entra users
const SYSTEM_GUIDS = new Set([
  '00000000-0000-0000-0000-000000000000',
  '00000000-0000-0000-0000-5157eaa02fcd',
])

export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  // Verify authentication
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()

  try {
    // Await params to comply with Next.js 15 requirements
    const resolvedParams = await params;
    const { id } = resolvedParams;
    
    // Accept GUID or UPN/email — reject control chars and URL-breaking chars.
    if (!id || !/^[A-Za-z0-9._@-]{1,256}$/.test(id)) {
      return Response.json({ error: 'Invalid id' }, { status: 400 });
    }

    // Return a placeholder immediately for known system accounts — they are not
    // real Entra users and Graph will always return 404 for them.
    if (SYSTEM_GUIDS.has(id.toLowerCase())) {
      return Response.json({
        id,
        displayName: 'System',
        userPrincipalName: 'system@powerplatform',
        mail: null,
      });
    }

    const user = await cache10min(scopeCacheKey(`graph:user:${encodeURIComponent(id)}`, session), async () => {
      // Acquire Graph token
      const access_token = await getDelegatedGraphToken()

      // Fetch user by ID (supports both user object ID and UPN)
      const url = `https://graph.microsoft.com/v1.0/users/${encodeURIComponent(id)}?$select=id,displayName,userPrincipalName,mail`;
      const graphRes = await fetch(url, {
        headers: {
          Authorization: `Bearer ${access_token}`,
          'Content-Type': 'application/json',
        },
      });

      if (!graphRes.ok) {
        const errorText = await graphRes.text();
        throw Object.assign(new Error(`Failed to fetch user: ${graphRes.status}`), { statusCode: graphRes.status, details: errorText });
      }

      return graphRes.json();
    })
    return Response.json(user);
    
  } catch (err) {
    return toClientError(err, {
      fallback: 'Internal server error',
    })
  }
}
