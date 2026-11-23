import type { NextRequest } from 'next/server'
// GET /api/power-platform/dataverse/audit-details?instanceUrl=...&auditId=...
//
// Calls the Dataverse RetrieveAuditDetails bound function to retrieve the full change detail
// for a single audit record (old/new values, relationship changes, role privilege changes, etc.)
//
// Web API: GET {org}/api/data/v9.2/audits(<auditId>)/Microsoft.Dynamics.CRM.RetrieveAuditDetails
// Requires: prvReadRecordAuditHistory + prvReadAuditSummary privileges
//
// Reference: https://learn.microsoft.com/en-us/power-apps/developer/data-platform/auditing/retrieve-audit-data?tabs=webapi#retrieveauditdetails-message

import { getDataverseTokenForUser } from '@/lib/dataverseToken'
import { verifyAuth, UNAUTHORIZED_RESPONSE } from '@/lib/api-auth'
import { isValidDataverseUrl } from '@/lib/validators'
import { toClientError } from '@/lib/api-errors'

export async function GET(req: NextRequest) {
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()

  try {
    const { searchParams } = new URL(req.url)
    const instanceUrl = searchParams.get('instanceUrl')
    const auditId = searchParams.get('auditId')

    if (!instanceUrl) {
      return Response.json({ error: 'Missing instanceUrl parameter' }, { status: 400 })
    }
    if (!isValidDataverseUrl(instanceUrl)) {
      return Response.json({ error: 'Invalid instanceUrl. Expected canonical Dataverse URL.' }, { status: 400 })
    }
    // Validate auditId is a proper GUID to prevent injection
    if (!auditId || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(auditId)) {
      return Response.json({ error: 'Missing or invalid auditId parameter (must be a GUID)' }, { status: 400 })
    }

    const token = await getDataverseTokenForUser(instanceUrl)
    if (!token) {
      return Response.json({ error: 'Failed to acquire Dataverse token' }, { status: 401 })
    }

    const base = instanceUrl.replace(/\/$/, '')
    const url = `${base}/api/data/v9.2/audits(${auditId})/Microsoft.Dynamics.CRM.RetrieveAuditDetails`

    const res = await fetch(url, {
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/json',
        'OData-Version': '4.0',
        'OData-MaxVersion': '4.0',
        // Include all annotations so FormattedValue and type info are returned
        'Prefer': 'odata.include-annotations="*"',
      },
    })

    const rawText = await res.text()
    let json
    try { json = JSON.parse(rawText) } catch { json = { raw: rawText } }

    if (!res.ok) {
      let hint: string | undefined
      if (res.status === 403) hint = 'Requires prvReadRecordAuditHistory and prvReadAuditSummary privileges.'
      if (res.status === 404) hint = 'Audit record not found or auditing not enabled for this environment.'
      return Response.json(
        { error: 'RetrieveAuditDetails failed', status: res.status, hint, details: json },
        { status: res.status }
      )
    }

    // Response shape: { AuditDetail: { "@odata.type": "#Microsoft.Dynamics.CRM.<Type>", ... } }
    return Response.json(json)
  } catch (e) {
    console.error('[audit-details] Error:', e)
    return toClientError(e, { fallback: 'Request failed', status: 500 })
  }
}
