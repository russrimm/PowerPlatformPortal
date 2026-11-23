import { NextResponse } from 'next/server'
import { isDelegatedAuthRequiredError } from '@/lib/auth/errors'
import { getUserDataverseToken } from '@/lib/dataverseDelegated'
import { withRouteTemplate } from '@/lib/routeTemplate'
import {
  CopilotComponentsPatchSchema,
  CopilotComponentsRequestSchema,
} from '@/lib/schemas/copilotStudio'
import { logSensitiveAction } from '@/lib/securityAudit'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

const COMPONENT_READ_LIMIT = 2000

class ComponentReadError extends Error {
  constructor(readonly status: number) {
    super(`Dataverse component read failed (${status})`)
    this.name = 'ComponentReadError'
  }
}

export interface BotComponent {
  botcomponentid: string
  name: string
  componenttype: number
  description: string | null
  category: string | null
  language: string | null
  schemaname: string | null
  statecode: number | null
  statuscode: number | null
  componentstate: number | null
  ismanaged: boolean | null
  canmodifystate: boolean | null
  reusepolicy: number | null
  helplink: string | null
  iconurl: string | null
  createdon: string | null
  modifiedon: string | null
  ownerId: string | null
  ownerDisplayName: string | null
  createdByDisplayName: string | null
  modifiedByDisplayName: string | null
  data: string | null
  content: string | null
  // OData formatted value
  componenttype_formatted: string | null
  'componenttype@OData.Community.Display.V1.FormattedValue'?: string | null
}

export const POST = withRouteTemplate(async ({ request }) => {
  let body: unknown
  try {
    body = await request.json()
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 })
  }

  const parsed = CopilotComponentsRequestSchema.safeParse(body)
  if (!parsed.success) {
    return NextResponse.json({ error: 'Invalid request', details: parsed.error.flatten().fieldErrors }, { status: 400 })
  }

  const { instanceUrl, botId } = parsed.data

  try {
    const token = await getUserDataverseToken(instanceUrl)

    const components = await fetchComponents(instanceUrl, botId, token)
    // $top returns no continuation link, so a full page is the only signal that more components exist.
    const result = { components, truncated: components.length >= COMPONENT_READ_LIMIT }
    return NextResponse.json(result)
  } catch (e) {
    if (isDelegatedAuthRequiredError(e)) throw e
    console.error(
      '[Copilot Components] Read failed:',
      e instanceof Error ? e.name : typeof e,
    )
    // A Dataverse denial is a missing security role, not a server fault.
    if (e instanceof ComponentReadError && (e.status === 401 || e.status === 403)) {
      return NextResponse.json({ error: 'You do not have permission to read this agent\'s components in Dataverse.' }, { status: 403 })
    }
    return NextResponse.json({ error: 'Failed to load agent components' }, { status: 500 })
  }
}, {
  permission: 'portal.read',
  requireCsrf: true,
  errorMessage: 'Failed to load agent components',
})

export const PATCH = withRouteTemplate(async ({ request, session }) => {
  let body: unknown
  try {
    body = await request.json()
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 })
  }

  const parsed = CopilotComponentsPatchSchema.safeParse(body)
  if (!parsed.success) {
    return NextResponse.json({ error: 'Invalid request', details: parsed.error.flatten().fieldErrors }, { status: 400 })
  }

  const { instanceUrl, botId, componentId, enabled } = parsed.data

  try {
    const token = await getUserDataverseToken(instanceUrl)

    const base = instanceUrl.replace(/\/$/, '')
    const verifyUrl = `${base}/api/data/v9.2/botcomponents(${componentId})?$select=botcomponentid,name,componenttype,statecode,statuscode,_parentbotid_value`
    const verifyRes = await fetch(verifyUrl, {
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/json',
        'OData-MaxVersion': '4.0',
        'OData-Version': '4.0',
      },
      cache: 'no-store',
    })

    if (!verifyRes.ok) {
      return NextResponse.json({ error: 'Failed to verify agent component' }, { status: verifyRes.status })
    }

    const current = await verifyRes.json() as Record<string, unknown>
    const parentBotId = String(current['_parentbotid_value'] ?? '').toLowerCase()
    const componentType = Number(current['componenttype'] ?? -1)

    if (parentBotId !== botId.toLowerCase()) {
      return NextResponse.json({ error: 'Component does not belong to the specified agent' }, { status: 400 })
    }

    if (![1, 13].includes(componentType)) {
      return NextResponse.json({ error: 'Only Copilot Studio tool components can be enabled or disabled' }, { status: 400 })
    }

    const patchRes = await fetch(`${base}/api/data/v9.2/botcomponents(${componentId})`, {
      method: 'PATCH',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
        'OData-MaxVersion': '4.0',
        'OData-Version': '4.0',
        'If-Match': '*',
      },
      body: JSON.stringify({
        statecode: enabled ? 0 : 1,
        statuscode: enabled ? 1 : 2,
      }),
    })

    if (!patchRes.ok) {
      await logSensitiveAction({
        request,
        session,
        operation: 'copilot-studio.component.update',
        service: 'power-platform',
        resultStatus: 'failure',
        targetType: 'copilot-studio-component',
        targetId: componentId,
        details: {
          action: enabled ? 'enable' : 'disable',
          upstreamStatus: patchRes.status,
        },
      })
      return NextResponse.json({ error: 'Failed to update agent component' }, { status: patchRes.status })
    }

    await logSensitiveAction({
      request,
      session,
      operation: 'copilot-studio.component.update',
      service: 'power-platform',
      resultStatus: 'success',
      targetType: 'copilot-studio-component',
      targetId: componentId,
      details: {
        action: enabled ? 'enable' : 'disable',
        upstreamStatus: patchRes.status,
      },
    })

    return NextResponse.json({
      component: {
        botcomponentid: componentId,
        statecode: enabled ? 0 : 1,
        statuscode: enabled ? 1 : 2,
      },
    })
  } catch (e) {
    if (isDelegatedAuthRequiredError(e)) throw e
    console.error(
      '[Copilot Components] Update failed:',
      e instanceof Error ? e.name : typeof e,
    )
    await logSensitiveAction({
      request,
      session,
      operation: 'copilot-studio.component.update',
      service: 'power-platform',
      resultStatus: 'failure',
      targetType: 'copilot-studio-component',
      targetId: componentId,
      details: { action: enabled ? 'enable' : 'disable' },
    })
    return NextResponse.json({ error: 'Failed to update agent component' }, { status: 500 })
  }
}, {
  permission: 'portal.write',
  requireCsrf: true,
  errorMessage: 'Failed to update agent component',
})

async function fetchComponents(instanceUrl: string, botId: string, token: string): Promise<BotComponent[]> {
  const base = instanceUrl.replace(/\/$/, '')
  const select = [
    'botcomponentid',
    'name',
    'componenttype',
    'description',
    'category',
    'language',
    'schemaname',
    'statecode',
    'statuscode',
    'componentstate',
    'ismanaged',
    'canmodifystate',
    'reusepolicy',
    'helplink',
    'iconurl',
    'createdon',
    'modifiedon',
    '_ownerid_value',
    '_createdby_value',
    '_modifiedby_value',
    'data',
    'content',
  ].join(',')

  const filter = encodeURIComponent(`_parentbotid_value eq ${botId}`)
  const url = `${base}/api/data/v9.2/botcomponents?$select=${select}&$filter=${filter}&$orderby=componenttype asc,name asc&$top=${COMPONENT_READ_LIMIT}`

  const res = await fetch(url, {
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'application/json',
      'OData-MaxVersion': '4.0',
      'OData-Version': '4.0',
      Prefer: 'odata.include-annotations="OData.Community.Display.V1.FormattedValue"',
    },
    cache: 'no-store',
  })

  if (!res.ok) throw new ComponentReadError(res.status)

  const raw = await res.json() as { value: Record<string, unknown>[] }
  return (raw.value ?? []).map((c) => ({
    botcomponentid: String(c['botcomponentid'] ?? ''),
    name: String(c['name'] ?? ''),
    componenttype: Number(c['componenttype'] ?? -1),
    description: c['description'] != null ? String(c['description']) : null,
    category: c['category'] != null ? String(c['category']) : null,
    language: c['language'] != null ? String(c['language']) : null,
    schemaname: c['schemaname'] != null ? String(c['schemaname']) : null,
    statecode: c['statecode'] != null ? Number(c['statecode']) : null,
    statuscode: c['statuscode'] != null ? Number(c['statuscode']) : null,
    componentstate: c['componentstate'] != null ? Number(c['componentstate']) : null,
    ismanaged: c['ismanaged'] != null ? Boolean(c['ismanaged']) : null,
    canmodifystate: c['canmodifystate'] != null ? Boolean(c['canmodifystate']) : null,
    reusepolicy: c['reusepolicy'] != null ? Number(c['reusepolicy']) : null,
    helplink: c['helplink'] != null ? String(c['helplink']) : null,
    iconurl: c['iconurl'] != null ? String(c['iconurl']) : null,
    createdon: c['createdon'] != null ? String(c['createdon']) : null,
    modifiedon: c['modifiedon'] != null ? String(c['modifiedon']) : null,
    ownerId: c['_ownerid_value'] != null ? String(c['_ownerid_value']) : null,
    ownerDisplayName: c['_ownerid_value@OData.Community.Display.V1.FormattedValue'] != null
      ? String(c['_ownerid_value@OData.Community.Display.V1.FormattedValue'])
      : null,
    createdByDisplayName: c['_createdby_value@OData.Community.Display.V1.FormattedValue'] != null
      ? String(c['_createdby_value@OData.Community.Display.V1.FormattedValue'])
      : null,
    modifiedByDisplayName: c['_modifiedby_value@OData.Community.Display.V1.FormattedValue'] != null
      ? String(c['_modifiedby_value@OData.Community.Display.V1.FormattedValue'])
      : null,
    data: c['data'] != null ? String(c['data']) : null,
    content: c['content'] != null ? String(c['content']) : null,
    componenttype_formatted: c['componenttype@OData.Community.Display.V1.FormattedValue'] != null
      ? String(c['componenttype@OData.Community.Display.V1.FormattedValue'])
      : null,
    'componenttype@OData.Community.Display.V1.FormattedValue': c['componenttype@OData.Community.Display.V1.FormattedValue'] != null
      ? String(c['componenttype@OData.Community.Display.V1.FormattedValue'])
      : null,
  }))
}
