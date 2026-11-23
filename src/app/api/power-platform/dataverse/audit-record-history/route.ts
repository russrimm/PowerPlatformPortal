import type { NextRequest } from 'next/server'
// GET /api/power-platform/dataverse/audit-record-history?instanceUrl=...&entitySet=...&recordId=...&top=50&pageNumber=1
//
// Calls the Dataverse RetrieveRecordChangeHistory unbound function to retrieve all audited
// data changes for a specific record.  Returns AttributeAuditDetail items with OldValue/NewValue.
//
// Web API:
//   GET {org}/api/data/v9.2/RetrieveRecordChangeHistory(
//     Target=@target,PagingInfo=@paginginfo)?
//     @target={'@odata.id':'<entitySet>(<recordId>)'}
//     &@paginginfo={"PageNumber":1,"Count":50,"ReturnTotalRecordCount":true}
//
// Requires: prvReadRecordAuditHistory + prvReadAuditSummary privileges
// Reference: https://learn.microsoft.com/en-us/power-apps/developer/data-platform/auditing/retrieve-audit-data?tabs=webapi#retrieverecordchangehistory-message

import { getDataverseTokenForUser } from '@/lib/dataverseToken'
import { verifyAuth, UNAUTHORIZED_RESPONSE } from '@/lib/api-auth'
import { isValidDataverseUrl } from '@/lib/validators'
import { toClientError } from '@/lib/api-errors'

function sanitizeEntitySet(val: string | null): string | null {
  if (!val) return null
  if (!/^[A-Za-z0-9_]+$/.test(val)) return null
  return val
}

export async function GET(req: NextRequest) {
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()

  try {
    const { searchParams } = new URL(req.url)
    const instanceUrl = searchParams.get('instanceUrl')
    const entitySetRaw = searchParams.get('entitySet')
    const entitySet = sanitizeEntitySet(entitySetRaw)
    const recordId = searchParams.get('recordId')
    const top = parseInt(searchParams.get('top') || '50', 10)
    const pageNumber = parseInt(searchParams.get('pageNumber') || '1', 10)
    const pagingCookie = searchParams.get('pagingCookie') // base64-encoded cookie from previous page

    if (!instanceUrl) {
      return Response.json({ error: 'Missing instanceUrl parameter' }, { status: 400 })
    }
    if (!isValidDataverseUrl(instanceUrl)) {
      return Response.json({ error: 'Invalid instanceUrl. Expected canonical Dataverse URL.' }, { status: 400 })
    }
    if (!entitySet) {
      return Response.json({ error: 'Missing or invalid entitySet parameter' }, { status: 400 })
    }
    // Validate recordId is a GUID
    if (!recordId || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(recordId)) {
      return Response.json({ error: 'Missing or invalid recordId parameter (must be a GUID)' }, { status: 400 })
    }
    if (isNaN(top) || top <= 0 || top > 500) {
      return Response.json({ error: 'Invalid top parameter (1–500)' }, { status: 400 })
    }

    const token = await getDataverseTokenForUser(instanceUrl)
    if (!token) {
      return Response.json({ error: 'Failed to acquire Dataverse token' }, { status: 401 })
    }

    const pagingInfo: Record<string, unknown> = {
      PageNumber: pageNumber,
      Count: top,
      ReturnTotalRecordCount: true,
    }
    if (pagingCookie) {
      try {
        pagingInfo.PagingCookie = Buffer.from(pagingCookie, 'base64').toString('utf8')
      } catch {
        return Response.json({ error: 'Invalid pagingCookie' }, { status: 400 })
      }
    }

    const targetParam = JSON.stringify({ '@odata.id': `${entitySet}(${recordId})` })
    const pagingParam = JSON.stringify(pagingInfo)

    const base = instanceUrl.replace(/\/$/, '')
    const qp = new URLSearchParams({
      '@target': targetParam,
      '@paginginfo': pagingParam,
    })
    const url = `${base}/api/data/v9.2/RetrieveRecordChangeHistory(Target=@target,PagingInfo=@paginginfo)?${qp.toString()}`

    const res = await fetch(url, {
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/json',
        'OData-Version': '4.0',
        'OData-MaxVersion': '4.0',
        'Prefer': 'odata.include-annotations="*"',
      },
    })

    const rawText = await res.text()
    let json
    try { json = JSON.parse(rawText) } catch { json = { raw: rawText } }

    if (!res.ok) {
      let hint: string | undefined
      if (res.status === 403) hint = 'Requires prvReadRecordAuditHistory and prvReadAuditSummary privileges.'
      if (res.status === 404) hint = 'Record not found or auditing not enabled.'
      return Response.json(
        { error: 'RetrieveRecordChangeHistory failed', status: res.status, hint, details: json },
        { status: res.status }
      )
    }

    // Response: { AuditDetailCollection: { MoreRecords, PagingCookie, TotalRecordCount, AuditDetails: [...] } }
    const collection = json?.AuditDetailCollection || {}
    const nextPagingCookie = collection.PagingCookie
      ? Buffer.from(collection.PagingCookie, 'utf8').toString('base64')
      : null

    return Response.json({
      moreRecords: collection.MoreRecords ?? false,
      totalRecordCount: collection.TotalRecordCount ?? null,
      nextPagingCookie,
      auditDetails: collection.AuditDetails ?? [],
    })
  } catch (e) {
    console.error('[audit-record-history] Error:', e)
    return toClientError(e, { fallback: 'Request failed', status: 500 })
  }
}
