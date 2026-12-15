import type { NextRequest } from 'next/server'
// Use Dataverse-specific credentials if available, fallback to general Azure credentials
import { verifyAuth, UNAUTHORIZED_RESPONSE, requirePermission } from '@/lib/api-auth'
import { getDataverseTokenForUser } from '@/lib/dataverseToken'
import { isValidDataverseUrl } from '@/lib/validators'
import { toClientError } from '@/lib/api-errors'
import { logSensitiveActionSuccess, logSensitiveActionFailure } from '@/lib/securityAudit'
import { getRoleFromSession } from '@/lib/rbac'
import { GUID_RE } from '@/lib/validators'
import { getTeamSummary, isEntraGroupTeam } from '@/lib/dataverse/teamRoles'
import { invalidBodyResponse } from '@/lib/invalidBodyResponse'
import { DataverseTeamMemberBodySchema } from '@/lib/schemas/power-platform-writes'
import { DataverseTeamMembersQuerySchema } from '@/lib/schemas/dataverseUserAccess'
import { logUpstreamFailure } from '@/lib/upstreamFailure'

const TEAM_MEMBERSHIP_UPSTREAM = 'dataverse/teams/teammembership_association'

type MembershipOperation = 'DataverseTeamMemberAdd' | 'DataverseTeamMemberRemove'

/**
 * Entra group teams mirror their Microsoft Entra group, so a direct membership
 * edit is rejected by Dataverse or reverted by the next sync. Refuse it here
 * with an actionable message instead of attempting the write.
 */
async function rejectUnmanagedMembership(
  req: NextRequest,
  session: NonNullable<Awaited<ReturnType<typeof verifyAuth>>>,
  operation: MembershipOperation,
  instanceUrl: string,
  token: string,
  teamId: string,
  systemuserid: string,
): Promise<Response | null> {
  const team = await getTeamSummary(instanceUrl.replace(/\/$/, ''), token, teamId)
  if (!team) return Response.json({ error: 'That team was not found in this environment.' }, { status: 404 })
  if (!isEntraGroupTeam(team.teamType)) return null

  await logSensitiveActionFailure({
    request: req,
    session,
    operation,
    service: 'PowerPlatform',
    targetType: 'dataverseTeam',
    targetId: teamId,
    error: { statusCode: 409 },
    details: {
      upstreamApi: TEAM_MEMBERSHIP_UPSTREAM,
      actorRole: getRoleFromSession(session),
      reason: 'entra_group_team',
      userId: systemuserid,
    },
  })
  return Response.json(
    {
      error: 'Membership of this team is managed in its Microsoft Entra group. Change the group membership in Microsoft Entra ID instead.',
      reason: 'entra_group_team',
    },
    { status: 409 },
  )
}

function invalidIdentifiers(teamId: string, systemuserid: unknown): Response | null {
  if (!GUID_RE.test(teamId)) return Response.json({ error: 'Invalid teamId (must be a GUID)' }, { status: 400 })
  if (typeof systemuserid !== 'string' || !GUID_RE.test(systemuserid)) {
    return Response.json({ error: 'Invalid systemuserid (must be a GUID)' }, { status: 400 })
  }
  return null
}

// GET: list members for a team
export async function GET(req: NextRequest) {
  // Verify authentication
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()

  try {
    const { searchParams } = new URL(req.url);
    // teamId is interpolated into the Web API path, so it is validated as a GUID before any token or upstream work.
    const parsedQuery = DataverseTeamMembersQuerySchema.safeParse({
      instanceUrl: searchParams.get('instanceUrl') ?? undefined,
      teamId: searchParams.get('teamId') ?? undefined,
      $top: searchParams.get('$top') ?? undefined,
      $select: searchParams.get('$select') ?? undefined,
      $orderby: searchParams.get('$orderby') ?? undefined,
      count: searchParams.get('count') ?? undefined,
      countOnly: searchParams.get('countOnly') ?? undefined,
    });
    if (!parsedQuery.success) {
      return Response.json(
        { error: 'Invalid request', details: parsedQuery.error.flatten().fieldErrors },
        { status: 400 },
      );
    }
    const { instanceUrl, teamId } = parsedQuery.data;
    const top = parsedQuery.data.$top ?? '100';
    const select = parsedQuery.data.$select ?? 'systemuserid,fullname,internalemailaddress,title,domainname';
    const orderby = parsedQuery.data.$orderby ?? 'fullname asc';

  const token = await getDataverseTokenForUser(instanceUrl);
  if (!token) throw new Error('Failed to acquire Dataverse token');
  const base = `${instanceUrl.replace(/\/$/, '')}/api/data/v9.2/teams(${teamId})/teammembership_association`;
    // Count-only mode for fast membership counts
    const countOnly = parsedQuery.data.count === 'true' || parsedQuery.data.countOnly === 'true';
    if (countOnly) {
      const url = `${base}/$count`;
      const res = await fetch(url, { headers: { Authorization: `Bearer ${token}`, Accept: 'text/plain', 'OData-MaxVersion': '4.0', 'OData-Version': '4.0' } });
      const text = await res.text();
      if (!res.ok) {
        logUpstreamFailure('Dataverse Team Members', res, text);
        return Response.json({ error: 'Dataverse API error' }, { status: res.status });
      }
      const n = parseInt(String(text).trim(), 10);
      const count = Number.isFinite(n) ? n : 0;
      return Response.json({ count });
    }

    // Otherwise, return a list of members
    const qp = new URLSearchParams();
    if (select) qp.set('$select', select);
    if (orderby) qp.set('$orderby', orderby);
    if (top) qp.set('$top', top);
    const url = `${base}?${qp.toString()}`;
    const res = await fetch(url, {
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/json',
        'Content-Type': 'application/json; charset=utf-8',
        'OData-MaxVersion': '4.0',
        'OData-Version': '4.0'
      }
    });
    const text = await res.text();
    let json; try { json = JSON.parse(text) } catch { json = { raw: text } }
    if (!res.ok) {
      logUpstreamFailure('Dataverse Team Members', res, text);
      return Response.json({ error: 'Dataverse API error' }, { status: res.status });
    }
    return Response.json(json);
  } catch (e) {
    return toClientError(e, { fallback: 'Request failed', status: 500 });
  }
}

// POST: add a member to a team (systemuserid)
export async function POST(req: NextRequest) {
  // Verify authentication
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()
  const denied = requirePermission(session, 'portal.write')
  if (denied) return denied

  let auditTeamId: string | null = null
  let auditUserId: string | null = null

  try {
    const { searchParams } = new URL(req.url);
    const instanceUrl = searchParams.get('instanceUrl');
    const teamId = searchParams.get('teamId');
    const parsedBody = DataverseTeamMemberBodySchema.safeParse(await req.json().catch(() => null))
    if (!parsedBody.success) return invalidBodyResponse(parsedBody.error)
    const { systemuserid } = parsedBody.data
    auditTeamId = teamId
    auditUserId = systemuserid
    if (!instanceUrl || !teamId || !systemuserid) return Response.json({ error: 'Missing required parameters' }, { status: 400 });
    if (!isValidDataverseUrl(instanceUrl)) return Response.json({ error: 'Invalid instanceUrl. Expected canonical Dataverse URL.' }, { status: 400 });
    const invalidAdd = invalidIdentifiers(teamId, systemuserid)
    if (invalidAdd) return invalidAdd

    const token = await getDataverseTokenForUser(instanceUrl);
    if (!token) throw new Error('Failed to acquire Dataverse token');
    const rejectedAdd = await rejectUnmanagedMembership(req, session, 'DataverseTeamMemberAdd', instanceUrl, token, teamId, systemuserid)
    if (rejectedAdd) return rejectedAdd
  const url = `${instanceUrl.replace(/\/$/, '')}/api/data/v9.2/teams(${teamId})/teammembership_association/$ref`;
    const body = {
      '@odata.id': `${instanceUrl.replace(/\/$/, '')}/api/data/v9.2/systemusers(${systemuserid})`
    };
    const res = await fetch(url, { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    if (res.status === 204) {
      // Dataverse team membership carries the team's security roles, so adding
      // a member is an access grant inside the environment.
      await logSensitiveActionSuccess({
        request: req,
        session,
        operation: 'DataverseTeamMemberAdd',
        service: 'PowerPlatform',
        targetType: 'dataverseTeam',
        targetId: teamId,
        details: {
          upstreamApi: TEAM_MEMBERSHIP_UPSTREAM,
          actorRole: getRoleFromSession(session),
          responseStatus: res.status,
          userId: systemuserid,
        },
      })
      return Response.json({ ok: true });
    }
    const text = await res.text();
    let json; try { json = JSON.parse(text) } catch { json = { raw: text } }
    if (!res.ok) {
      await logSensitiveActionFailure({
        request: req,
        session,
        operation: 'DataverseTeamMemberAdd',
        service: 'PowerPlatform',
        targetType: 'dataverseTeam',
        targetId: teamId,
        error: { statusCode: res.status },
        details: {
          upstreamApi: TEAM_MEMBERSHIP_UPSTREAM,
          actorRole: getRoleFromSession(session),
          responseStatus: res.status,
          userId: systemuserid,
        },
      })
      return Response.json({ error: 'Dataverse API error', details: json }, { status: res.status });
    }
    return Response.json(json);
  } catch (e) {
    await logSensitiveActionFailure({
      request: req,
      session,
      operation: 'DataverseTeamMemberAdd',
      service: 'PowerPlatform',
      targetType: 'dataverseTeam',
      targetId: auditTeamId ?? undefined,
      error: e,
      details: {
        upstreamApi: TEAM_MEMBERSHIP_UPSTREAM,
        actorRole: getRoleFromSession(session),
        userId: auditUserId ?? undefined,
      },
    })
    return toClientError(e, { fallback: 'Request failed', status: 500 });
  }
}

// DELETE: remove a member (systemuserid)
export async function DELETE(req: NextRequest) {
  // Verify authentication
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()
  const denied = requirePermission(session, 'portal.write')
  if (denied) return denied

  let auditTeamId: string | null = null
  let auditUserId: string | null = null

  try {
    const { searchParams } = new URL(req.url);
    const instanceUrl = searchParams.get('instanceUrl');
    const teamId = searchParams.get('teamId');
    const systemuserid = searchParams.get('systemuserid');
    auditTeamId = teamId
    auditUserId = systemuserid
    if (!instanceUrl || !teamId || !systemuserid) return Response.json({ error: 'Missing required parameters' }, { status: 400 });
    if (!isValidDataverseUrl(instanceUrl)) return Response.json({ error: 'Invalid instanceUrl. Expected canonical Dataverse URL.' }, { status: 400 });
    const invalidRemove = invalidIdentifiers(teamId, systemuserid)
    if (invalidRemove) return invalidRemove

    const token = await getDataverseTokenForUser(instanceUrl);
    if (!token) throw new Error('Failed to acquire Dataverse token');
    const rejectedRemove = await rejectUnmanagedMembership(req, session, 'DataverseTeamMemberRemove', instanceUrl, token, teamId, systemuserid)
    if (rejectedRemove) return rejectedRemove
  const base = instanceUrl.replace(/\/$/, '')
  const url = `${base}/api/data/v9.2/teams(${teamId})/teammembership_association/$ref?$id=${encodeURIComponent(`${base}/api/data/v9.2/systemusers(${systemuserid})`)}`;
  const res = await fetch(url, { method: 'DELETE', headers: { Authorization: `Bearer ${token}` } });
    if (res.status === 204) {
      // Removing a member revokes the security roles the team conferred.
      await logSensitiveActionSuccess({
        request: req,
        session,
        operation: 'DataverseTeamMemberRemove',
        service: 'PowerPlatform',
        targetType: 'dataverseTeam',
        targetId: teamId,
        details: {
          upstreamApi: TEAM_MEMBERSHIP_UPSTREAM,
          actorRole: getRoleFromSession(session),
          responseStatus: res.status,
          userId: systemuserid,
        },
      })
      return Response.json({ ok: true });
    }
    const text = await res.text();
    let json; try { json = JSON.parse(text) } catch { json = { raw: text } }
    if (!res.ok) {
      await logSensitiveActionFailure({
        request: req,
        session,
        operation: 'DataverseTeamMemberRemove',
        service: 'PowerPlatform',
        targetType: 'dataverseTeam',
        targetId: teamId,
        error: { statusCode: res.status },
        details: {
          upstreamApi: TEAM_MEMBERSHIP_UPSTREAM,
          actorRole: getRoleFromSession(session),
          responseStatus: res.status,
          userId: systemuserid,
        },
      })
      return Response.json({ error: 'Dataverse API error', details: json }, { status: res.status });
    }
    return Response.json(json);
  } catch (e) {
    await logSensitiveActionFailure({
      request: req,
      session,
      operation: 'DataverseTeamMemberRemove',
      service: 'PowerPlatform',
      targetType: 'dataverseTeam',
      targetId: auditTeamId ?? undefined,
      error: e,
      details: {
        upstreamApi: TEAM_MEMBERSHIP_UPSTREAM,
        actorRole: getRoleFromSession(session),
        userId: auditUserId ?? undefined,
      },
    })
    return toClientError(e, { fallback: 'Request failed', status: 500 });
  }
}
