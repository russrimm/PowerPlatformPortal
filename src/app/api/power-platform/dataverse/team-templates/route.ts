// Access Team Templates endpoint
// GET /api/power-platform/dataverse/team-templates?instanceUrl=...
// Returns all team templates (used for Access Teams / record-level sharing) in the environment.
// Team templates apply only to automatically created access teams, not owner teams.
// defaultaccessrightsmask: bitmask (Read=1, Write=2, Append=4, AppendTo=16, Create=32, Delete=65536, Share=262144, Assign=524288)

import { verifyAuth, UNAUTHORIZED_RESPONSE } from '@/lib/api-auth'
import { NextRequest } from 'next/server'
import { getDataverseTokenForUser } from '@/lib/dataverseToken'
import { isValidDataverseUrl } from '@/lib/validators'
import { toClientErrorResponse } from '@/lib/api-errors'

// Access rights bitmask decode
const ACCESS_RIGHTS: Record<number, string> = {
  1: 'Read',
  2: 'Write',
  4: 'Append',
  16: 'AppendTo',
  32: 'Create',
  65536: 'Delete',
  262144: 'Share',
  524288: 'Assign',
}

function decodeAccessRights(mask: number): string[] {
  if (!mask) return []
  return Object.entries(ACCESS_RIGHTS)
    .filter(([bit]) => (mask & Number(bit)) !== 0)
    .map(([, name]) => name)
}

export async function GET(req: NextRequest) {
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()

  try {
    const { searchParams } = new URL(req.url)
    const instanceUrl = searchParams.get('instanceUrl')

    if (!instanceUrl) {
      return Response.json({ error: 'Missing instanceUrl parameter' }, { status: 400 })
    }
    if (!isValidDataverseUrl(instanceUrl)) {
      return Response.json({ error: 'Invalid instanceUrl. Expected canonical Dataverse URL.' }, { status: 400 })
    }

    const token = await getDataverseTokenForUser(instanceUrl)
    if (!token) throw new Error('Failed to acquire Dataverse token')
    const base = `${instanceUrl.replace(/\/$/, '')}/api/data/v9.2/teamtemplates`

    const qp = new URLSearchParams()
    qp.set(
      '$select',
      'teamtemplateid,teamtemplatename,description,objecttypecode,defaultaccessrightsmask,issystem,createdon,modifiedon'
    )
    qp.set('$orderby', 'teamtemplatename asc')

    const dvRes = await fetch(`${base}?${qp.toString()}`, {
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/json',
        'OData-MaxVersion': '4.0',
        'OData-Version': '4.0',
      },
    })

    if (!dvRes.ok) {
      await dvRes.body?.cancel()
      return toClientErrorResponse({ status: dvRes.status }, {
        fallback: 'Failed to load team templates',
        extra: { status: dvRes.status },
        logPrefix: '[TeamTemplates] Dataverse request failed',
      })
    }

    const json = await dvRes.json()
    if (!Array.isArray(json?.value)) {
      throw Object.assign(new Error('Invalid Dataverse team template collection'), { status: 502 })
    }
    const raw: Record<string, unknown>[] = json.value

    const formatted = raw.map((t) => ({
      id: t.teamtemplateid,
      name: t.teamtemplatename,
      description: t.description,
      objectTypeCode: t.objecttypecode,
      // Derived UI fields: teamtemplate has no teamtemplatetype property.
      templateType: 1,
      templateTypeLabel: 'Access',
      defaultAccessRightsMask: t.defaultaccessrightsmask,
      accessRights: decodeAccessRights(Number(t.defaultaccessrightsmask) || 0),
      isSystem: t.issystem,
      createdOn: t.createdon,
      modifiedOn: t.modifiedon,
    }))

    return Response.json({
      value: formatted,
      count: formatted.length,
      accessTeamCount: formatted.length,
    })
  } catch (e) {
    return toClientErrorResponse(e, {
      fallback: 'Failed to load team templates',
      logPrefix: '[TeamTemplates] Error',
    })
  }
}
