import type { NextRequest } from 'next/server'
// Use Dataverse-specific credentials if available, fallback to general Azure credentials
import { verifyAuth, UNAUTHORIZED_RESPONSE, requirePermission } from '@/lib/api-auth'
import { getDataverseTokenForUser } from '@/lib/graphClient'
import { isValidDataverseUrl } from '@/lib/validators'
import { toClientError } from '@/lib/api-errors'
import { logSensitiveActionSuccess, logSensitiveActionFailure } from '@/lib/securityAudit'
import { invalidBodyResponse } from '@/lib/invalidBodyResponse'
import { DataverseTeamCreateBodySchema } from '@/lib/schemas/power-platform-writes'

export async function GET(req: NextRequest) {
  // Verify authentication
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()

  try {
    const { searchParams } = new URL(req.url);
    const instanceUrl = searchParams.get('instanceUrl');
    const top = searchParams.get('$top') || '100';
    const select = searchParams.get('$select') || 'name,teamid,teamtype,azureactivedirectoryobjectid,businessunitid,administratorid';
    const filter = searchParams.get('$filter');
    const orderby = searchParams.get('$orderby');

    if (!instanceUrl) {
      return Response.json({ error: 'Missing instanceUrl parameter' }, { status: 400 });
    }
    if (!isValidDataverseUrl(instanceUrl)) {
      return Response.json({ error: 'Invalid instanceUrl. Expected canonical Dataverse URL.' }, { status: 400 });
    }

    // Acquire token scoped to the Dataverse org URL
    const access_token = await getDataverseTokenForUser(instanceUrl)

    const base = `${instanceUrl.replace(/\/$/, '')}/api/data/v9.2/teams`;
    const qp = new URLSearchParams();
    if (select) qp.set('$select', select);
    if (top) qp.set('$top', top);
    if (filter) qp.set('$filter', filter);
    if (orderby) qp.set('$orderby', orderby);
    const apiUrl = `${base}?${qp.toString()}`;

    const dvRes = await fetch(apiUrl, {
      headers: {
        Authorization: `Bearer ${access_token}`,
        Accept: 'application/json',
        'OData-MaxVersion': '4.0',
        'OData-Version': '4.0',
        Prefer: 'odata.include-annotations="OData.Community.Display.V1.FormattedValue"'
      },
    });
    const text = await dvRes.text();
    let json;
    try { json = JSON.parse(text); } catch { json = { raw: text }; }
    if (!dvRes.ok) {
      return Response.json({ error: 'Dataverse API error', details: json }, { status: dvRes.status });
    }
    return Response.json(json);
  } catch (e) {
    console.error('Teams route error:', e);
    return toClientError(e, { fallback: 'Request failed', status: 500 });
  }
}

export async function POST(req: NextRequest) {
  // Verify authentication
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()
  const denied = requirePermission(session, 'portal.write')
  if (denied) return denied

  // Hoisted so the catch block can still describe the team being created.
  let auditDetails: Record<string, unknown> = {}
  let reachedUpstream = false

  try {
    const { searchParams } = new URL(req.url);
    const instanceUrl = searchParams.get('instanceUrl');
    const parsedBody = DataverseTeamCreateBodySchema.safeParse(await req.json().catch(() => null))
    if (!parsedBody.success) return invalidBodyResponse(parsedBody.error)
    const body = parsedBody.data
    if (!instanceUrl) {
      return Response.json({ error: 'Missing instanceUrl parameter' }, { status: 400 });
    }
    if (!isValidDataverseUrl(instanceUrl)) {
      return Response.json({ error: 'Invalid instanceUrl. Expected canonical Dataverse URL.' }, { status: 400 });
    }

    const access_token = await getDataverseTokenForUser(instanceUrl)

    // Construct payload: allow basic fields + odata binds for admin and businessunit
    const payload: Record<string, unknown> = {};
    if (body.name) payload.name = body.name;
    if (typeof body.teamtype === 'number') payload.teamtype = body.teamtype; // 0 Owner, 1 Access, 2 AAD Sec, 3 AAD Office
    if (typeof body.membershiptype === 'number') payload.membershiptype = body.membershiptype;
    if (body.description) payload.description = body.description;
    if (body.azureactivedirectoryobjectid) payload.azureactivedirectoryobjectid = body.azureactivedirectoryobjectid; // for AAD group teams
    if (body.administratorid) payload['administratorid@odata.bind'] = `/systemusers(${body.administratorid})`;
    if (body.businessunitid) payload['businessunitid@odata.bind'] = `/businessunits(${body.businessunitid})`;

    // teamtype decides whether this is an owner team (which can hold records and
    // security roles) or a mere access team, and the administrator and business
    // unit define who controls it -- all recorded by value. The team name and
    // description are caller free text and are not.
    auditDetails = {
      instanceHost: new URL(instanceUrl).host,
      teamtype: body.teamtype,
      membershiptype: body.membershiptype,
      administratorid: body.administratorid,
      businessunitid: body.businessunitid,
      azureactivedirectoryobjectid: body.azureactivedirectoryobjectid,
    }
    reachedUpstream = true
    const auditBase = {
      request: req,
      session,
      operation: 'powerplatform.dataverseTeam.create',
      service: 'power-platform' as const,
      targetType: 'dataverse_team',
    }

    const apiUrl = `${instanceUrl.replace(/\/$/, '')}/api/data/v9.2/teams`;
    const dvRes = await fetch(apiUrl, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${access_token}`,
        Accept: 'application/json',
        'Content-Type': 'application/json',
        'OData-MaxVersion': '4.0',
        'OData-Version': '4.0',
      },
      body: JSON.stringify(payload)
    });
    if (dvRes.status === 204) {
      await logSensitiveActionSuccess({ ...auditBase, details: auditDetails })
      return Response.json({ ok: true });
    }
    const text = await dvRes.text();
    let json; try { json = JSON.parse(text) } catch { json = { raw: text } }
    if (!dvRes.ok) {
      await logSensitiveActionFailure({
        ...auditBase,
        error: new Error(`Upstream returned ${dvRes.status}`),
        details: { ...auditDetails, upstreamStatus: dvRes.status },
      })
      return Response.json({ error: 'Dataverse API error', details: json }, { status: dvRes.status });
    }
    await logSensitiveActionSuccess({
      ...auditBase,
      targetId: json?.teamid,
      details: { ...auditDetails, createdId: json?.teamid },
    })
    return Response.json(json);
  } catch (e) {
    console.error('Teams create route error:', e);
    // A throw before the payload was assembled never reached Dataverse.
    if (reachedUpstream) {
      await logSensitiveActionFailure({
        request: req,
        session,
        operation: 'powerplatform.dataverseTeam.create',
        service: 'power-platform',
        targetType: 'dataverse_team',
        error: e,
        details: auditDetails,
      })
    }
    return toClientError(e, { fallback: 'Request failed', status: 500 });
  }
}
