import type { NextRequest } from 'next/server'
// Use Dataverse-specific credentials if available, fallback to general Azure credentials
import { verifyAuth, UNAUTHORIZED_RESPONSE, requirePermission } from '@/lib/api-auth'
import { getDataverseTokenForUser } from '@/lib/dataverseToken'
import { isValidDataverseUrl, GUID_RE } from '@/lib/validators'
import { toClientError } from '@/lib/api-errors'
import { logSensitiveActionSuccess, logSensitiveActionFailure } from '@/lib/securityAudit'
import { getRoleFromSession } from '@/lib/rbac'
import { invalidBodyResponse } from '@/lib/invalidBodyResponse'
import { DataverseTeamPatchBodySchema } from '@/lib/schemas/power-platform-writes'

const DATAVERSE_TEAMS_UPSTREAM = 'dataverse/teams'

interface TeamPatchPayload {
  name?: string
  description?: string | null
  membershiptype?: number
  azureactivedirectoryobjectid?: string
  'administratorid@odata.bind'?: string
  'businessunitid@odata.bind'?: string
}

export async function GET(req: NextRequest, { params }: { params: Promise<{ teamId: string }> }) {
  // Verify authentication
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()

  try {
    const { searchParams } = new URL(req.url);
    const instanceUrl = searchParams.get('instanceUrl');
  const { teamId } = await params;
    if (!instanceUrl || !teamId) return Response.json({ error: 'Missing instanceUrl or teamId' }, { status: 400 });
    if (!GUID_RE.test(teamId)) return Response.json({ error: 'Invalid teamId (must be a GUID)' }, { status: 400 });
    if (!isValidDataverseUrl(instanceUrl)) return Response.json({ error: 'Invalid instanceUrl. Expected canonical Dataverse URL.' }, { status: 400 });

    const token = await getDataverseTokenForUser(instanceUrl);
    if (!token) throw new Error('Failed to acquire Dataverse token');
    const url = `${instanceUrl.replace(/\/$/, '')}/api/data/v9.2/teams(${teamId})?$select=teamid,name,description,teamtype,membershiptype,modifiedon,_administratorid_value,_businessunitid_value,azureactivedirectoryobjectid`;
    const res = await fetch(url, { headers: { Authorization: `Bearer ${token}`, Accept: 'application/json', 'OData-MaxVersion': '4.0', 'OData-Version': '4.0' } });
    const text = await res.text();
    let json; try { json = JSON.parse(text) } catch { json = { raw: text } }
    if (!res.ok) return Response.json({ error: 'Dataverse API error', details: json }, { status: res.status });
    return Response.json(json);
  } catch (e) {
    return toClientError(e, { fallback: 'Request failed', status: 500 });
  }
}

export async function PATCH(req: NextRequest, { params }: { params: Promise<{ teamId: string }> }) {
  // Verify authentication
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()
  const denied = requirePermission(session, 'portal.write')
  if (denied) return denied

  let auditTeamId: string | null = null

  try {
    const { searchParams } = new URL(req.url);
    const instanceUrl = searchParams.get('instanceUrl');
  const { teamId } = await params;
    const parsedBody = DataverseTeamPatchBodySchema.safeParse(await req.json().catch(() => null))
    if (!parsedBody.success) return invalidBodyResponse(parsedBody.error)
    const body = parsedBody.data
    auditTeamId = teamId
    if (!instanceUrl || !teamId) return Response.json({ error: 'Missing instanceUrl or teamId' }, { status: 400 });
    if (!GUID_RE.test(teamId)) return Response.json({ error: 'Invalid teamId (must be a GUID)' }, { status: 400 });
    if (!isValidDataverseUrl(instanceUrl)) return Response.json({ error: 'Invalid instanceUrl. Expected canonical Dataverse URL.' }, { status: 400 });

    const token = await getDataverseTokenForUser(instanceUrl);
    if (!token) throw new Error('Failed to acquire Dataverse token');
    const url = `${instanceUrl.replace(/\/$/, '')}/api/data/v9.2/teams(${teamId})`;

    // Accept a friendlier payload and translate lookups to @odata.bind.
    const payload: TeamPatchPayload = {}
    if (typeof body?.name === 'string') payload.name = body.name
    if (typeof body?.description === 'string') {
      const d = body.description.trim()
      payload.description = d.length ? d : null
    }
    if (typeof body?.membershiptype === 'number') payload.membershiptype = body.membershiptype
    if (typeof body?.azureactivedirectoryobjectid === 'string') payload.azureactivedirectoryobjectid = body.azureactivedirectoryobjectid
    if (typeof body?.administratorid === 'string' && body.administratorid.trim()) {
      payload['administratorid@odata.bind'] = `/systemusers(${body.administratorid.trim()})`
    }
    if (typeof body?.businessunitid === 'string' && body.businessunitid.trim()) {
      payload['businessunitid@odata.bind'] = `/businessunits(${body.businessunitid.trim()})`
    }

    if (Object.keys(payload).length === 0) {
      return Response.json({ error: 'No updatable fields provided' }, { status: 400 })
    }

    const res = await fetch(url, {
      method: 'PATCH',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
        'If-Match': '*'
      },
      body: JSON.stringify(payload)
    });
    if (res.status === 204) {
      // A team's administrator and business unit determine which records its
      // members can reach, so a team edit is a change to Dataverse access scope.
      await logSensitiveActionSuccess({
        request: req,
        session,
        operation: 'DataverseTeamUpdate',
        service: 'PowerPlatform',
        targetType: 'dataverseTeam',
        targetId: teamId,
        details: {
          upstreamApi: DATAVERSE_TEAMS_UPSTREAM,
          actorRole: getRoleFromSession(session),
          responseStatus: res.status,
          changedFields: Object.keys(payload),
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
        operation: 'DataverseTeamUpdate',
        service: 'PowerPlatform',
        targetType: 'dataverseTeam',
        targetId: teamId,
        error: { statusCode: res.status },
        details: {
          upstreamApi: DATAVERSE_TEAMS_UPSTREAM,
          actorRole: getRoleFromSession(session),
          responseStatus: res.status,
          changedFields: Object.keys(payload),
        },
      })
      return Response.json({ error: 'Dataverse API error', details: json }, { status: res.status });
    }
    return Response.json(json);
  } catch (e) {
    await logSensitiveActionFailure({
      request: req,
      session,
      operation: 'DataverseTeamUpdate',
      service: 'PowerPlatform',
      targetType: 'dataverseTeam',
      targetId: auditTeamId ?? undefined,
      error: e,
      details: {
        upstreamApi: DATAVERSE_TEAMS_UPSTREAM,
        actorRole: getRoleFromSession(session),
      },
    })
    return toClientError(e, { fallback: 'Request failed', status: 500 });
  }
}

export async function DELETE(req: NextRequest, { params }: { params: Promise<{ teamId: string }> }) {
  // Verify authentication
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()
  const denied = requirePermission(session, 'portal.write')
  if (denied) return denied

  let auditTeamId: string | null = null

  try {
    const { searchParams } = new URL(req.url);
    const instanceUrl = searchParams.get('instanceUrl');
  const { teamId } = await params;
    if (!instanceUrl || !teamId) return Response.json({ error: 'Missing instanceUrl or teamId' }, { status: 400 });
    auditTeamId = teamId
    if (!GUID_RE.test(teamId)) return Response.json({ error: 'Invalid teamId (must be a GUID)' }, { status: 400 });
    if (!isValidDataverseUrl(instanceUrl)) return Response.json({ error: 'Invalid instanceUrl. Expected canonical Dataverse URL.' }, { status: 400 });

    const token = await getDataverseTokenForUser(instanceUrl);
    if (!token) throw new Error('Failed to acquire Dataverse token');
    const url = `${instanceUrl.replace(/\/$/, '')}/api/data/v9.2/teams(${teamId})`;
    const res = await fetch(url, { method: 'DELETE', headers: { Authorization: `Bearer ${token}` } });
    if (res.status === 204) {
      // Deleting a team removes every membership it conferred at once.
      await logSensitiveActionSuccess({
        request: req,
        session,
        operation: 'DataverseTeamDelete',
        service: 'PowerPlatform',
        targetType: 'dataverseTeam',
        targetId: teamId,
        details: {
          upstreamApi: DATAVERSE_TEAMS_UPSTREAM,
          actorRole: getRoleFromSession(session),
          responseStatus: res.status,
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
        operation: 'DataverseTeamDelete',
        service: 'PowerPlatform',
        targetType: 'dataverseTeam',
        targetId: teamId,
        error: { statusCode: res.status },
        details: {
          upstreamApi: DATAVERSE_TEAMS_UPSTREAM,
          actorRole: getRoleFromSession(session),
          responseStatus: res.status,
        },
      })
      return Response.json({ error: 'Dataverse API error', details: json }, { status: res.status });
    }
    return Response.json(json);
  } catch (e) {
    await logSensitiveActionFailure({
      request: req,
      session,
      operation: 'DataverseTeamDelete',
      service: 'PowerPlatform',
      targetType: 'dataverseTeam',
      targetId: auditTeamId ?? undefined,
      error: e,
      details: {
        upstreamApi: DATAVERSE_TEAMS_UPSTREAM,
        actorRole: getRoleFromSession(session),
      },
    })
    return toClientError(e, { fallback: 'Request failed', status: 500 });
  }
}
