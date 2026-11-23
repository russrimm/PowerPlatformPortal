import type { NextRequest } from 'next/server'
// Generic Dataverse table data query endpoint
// GET /api/power-platform/dataverse/query?instanceUrl=...&entitySet=accounts&$select=name&$filter=statecode eq 0&$orderby=createdon desc&$expand=createdby($select=fullname)&$top=25
// Supports pagination via opaque `next` token (base64-encoded @odata.nextLink) and debug diagnostics.
// Ensures the correct per-environment Dataverse Web API base URL pattern:
//   https://<org>.api.crm.dynamics.com/api/data/v9.2/<EntitySet>
// (Accepts other regional host variations already contained in instanceUrl which must be supplied.)
//
// References: Official Dataverse OData query docs (select, filter, orderby, expand, top, count, max page size):
// https://learn.microsoft.com/en-us/power-apps/developer/data-platform/webapi/query/overview
//
// Notes / Guardrails:
// - Only read operations supported (GET).
// - `entitySet` is required and restricted to safe characters (alphanumeric + underscore).
// - Caller must pass a valid environment `instanceUrl` (e.g., https://orgXXXX.api.crm.dynamics.com) which we scope the AAD token to with `.default`.
// - Supports $expand for lookup fields (e.g., createdby, modifiedby) with nested $select.
// - If you need $apply later, extend the whitelist explicitly (kept minimal initially).

import { getDataverseTokenForUser } from '@/lib/dataverseToken';
import { verifyAuth, UNAUTHORIZED_RESPONSE } from '@/lib/api-auth';
import { isSameCollectionUrl, normalizeDataverseUrl } from '@/lib/validators'
import { toClientError } from '@/lib/api-errors'

function sanitizeEntitySet(val: string | null) {
  if (!val) return null;
  if (!/^[A-Za-z0-9_]+$/.test(val)) return null; // conservative allowlist
  return val;
}

function b64Encode(str: string) {
  return Buffer.from(str, 'utf8').toString('base64');
}
function b64Decode(str: string) {
  try { return Buffer.from(str, 'base64').toString('utf8'); } catch { return null; }
}

export async function GET(req: NextRequest) {
  const session = await verifyAuth();
  if (!session) return UNAUTHORIZED_RESPONSE();

  const started = Date.now();
  try {
    const { searchParams } = new URL(req.url);
    const rawInstanceUrl = searchParams.get('instanceUrl');
    const instanceUrl = rawInstanceUrl ? normalizeDataverseUrl(rawInstanceUrl) : null;
    const entitySetRaw = searchParams.get('entitySet');
    const entitySet = sanitizeEntitySet(entitySetRaw);
    const select = searchParams.get('$select');
    const filter = searchParams.get('$filter');
    const orderby = searchParams.get('$orderby');
    const expand = searchParams.get('$expand');
    const top = searchParams.get('$top');
    const count = searchParams.get('$count'); // true/false
    const pageSize = searchParams.get('pageSize'); // prefer odata.maxpagesize
    const next = searchParams.get('next'); // opaque pagination token (base64 nextLink)
    const debug = searchParams.get('debug') === 'true';
    const includeAllAnnotations = searchParams.get('includeAnnotations') === 'true';

    if (!rawInstanceUrl) {
      return Response.json({ error: 'Missing instanceUrl parameter' }, { status: 400 });
    }
    if (!instanceUrl) {
      return Response.json({ error: 'Invalid instanceUrl. Expected canonical Dataverse URL.' }, { status: 400 });
    }
    if (!entitySet) {
      console.error('[Dataverse Query] Entity set validation failed:', { entitySetRaw, entitySet });
      return Response.json({ 
        error: 'Missing or invalid entitySet parameter', 
        received: entitySetRaw,
        hint: 'Entity set name must contain only alphanumeric characters and underscores'
      }, { status: 400 });
    }
    if (top && (isNaN(Number(top)) || Number(top) <= 0)) {
      return Response.json({ error: 'Invalid $top value' }, { status: 400 });
    }
    if (pageSize && (isNaN(Number(pageSize)) || Number(pageSize) <= 0)) {
      return Response.json({ error: 'Invalid pageSize value' }, { status: 400 });
    }

    const collectionUrl = `${instanceUrl}/api/data/v9.2/${entitySet}`;
    let requestUrl;
    let mode = 'initial';
    if (next) {
      const decoded = b64Decode(next);
      if (!decoded) {
        return Response.json({ error: 'Invalid next token' }, { status: 400 });
      }
      if (!isSameCollectionUrl(collectionUrl, decoded)
        || new URL(decoded).username || new URL(decoded).password || new URL(decoded).hash) {
        return Response.json({ error: 'next token does not belong to supplied instanceUrl' }, { status: 400 });
      }
      requestUrl = decoded;
      mode = 'next';
    } else {
      const base = collectionUrl;
      const qp = new URLSearchParams();
      // Whitelisted query options
      if (select) qp.set('$select', select);
      if (filter) qp.set('$filter', filter);
      if (orderby) qp.set('$orderby', orderby);
      if (expand) qp.set('$expand', expand);
      if (top) qp.set('$top', top);
      if (count === 'true') qp.set('$count', 'true');
      requestUrl = qp.size > 0 ? `${base}?${qp.toString()}` : base;
    }

    const token = await getDataverseTokenForUser(instanceUrl);
    if (!token) {
      console.error('[Dataverse Query] Token acquisition failed');
      return Response.json({ error: 'Failed to acquire Dataverse token' }, { status: 401 });
    }

    // Build Prefer header
    const prefers = [];
    if (includeAllAnnotations) {
      prefers.push('odata.include-annotations="*"');
    } else {
      // Default: include formatted values only (consistent with other routes)
      prefers.push('odata.include-annotations="OData.Community.Display.V1.FormattedValue"');
    }
    if (pageSize) {
      prefers.push(`odata.maxpagesize=${Number(pageSize)}`);
    }

    const headers = {
      Authorization: `Bearer ${token}`,
      Accept: 'application/json',
      'OData-Version': '4.0',
      'OData-MaxVersion': '4.0',
      Prefer: prefers.join(', '),
    };

    const dvRes = await fetch(requestUrl, { headers, redirect: 'error', cache: 'no-store' });
    const rawText = await dvRes.text();
    let json; try { json = JSON.parse(rawText); } catch { json = { raw: rawText }; }
    if (!dvRes.ok) {
      console.error('[Dataverse Query] Error response:', JSON.stringify(json, null, 2));
    }

    if (!dvRes.ok) {
      const status = dvRes.status || 500;
      // Provide friendlier hints for common statuses
      let hint = undefined;
      if (status === 401) hint = 'Unauthorized: verify application user exists in the environment and token scope matches instanceUrl.';
      if (status === 403) hint = 'Forbidden: ensure the application user security role grants read privileges to this table.';
      if (status === 404) hint = 'Not found: confirm the entitySet name is correct (check service document) and table exists.';
      if (status === 400) hint = 'Bad request: validate $select/$filter/$orderby syntax against Dataverse OData v9.2 capabilities.';
      return Response.json({ error: 'Dataverse query failed', status, hint, details: debug ? json : undefined }, { status });
    }

    if (!Array.isArray(json) && !Array.isArray(json?.value)) {
      console.error('[Dataverse Query] Invalid upstream collection response');
      return Response.json({ error: 'Dataverse returned an invalid collection response' }, { status: 502 });
    }
    const value = Array.isArray(json) ? json : json.value;
    const nextLink = json['@odata.nextLink'] || null;
    const encodedNext = nextLink ? b64Encode(nextLink) : null;
    const countValue = json['@odata.count'];

    return Response.json({
      entitySet,
      mode,
      source: requestUrl,
      value,
      count: typeof countValue === 'number' ? countValue : undefined,
      next: encodedNext,
      debugInfo: debug ? {
        durationMs: Date.now() - started,
        valueLength: value.length,
        hasNext: !!nextLink,
      } : undefined
    });
  } catch (e) {
    console.error('Dataverse query route error:', e);
    return toClientError(e, { fallback: 'Request failed', status: 500 });
  }
}
