import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { verifyAuth, UNAUTHORIZED_RESPONSE, requirePermission } from '@/lib/api-auth'
import { getDataverseTokenForUser } from '@/lib/dataverseToken'
import { isValidDataverseUrl } from '@/lib/validators'
import { logSensitiveActionSuccess, logSensitiveActionFailure } from '@/lib/securityAudit'
import { getRoleFromSession } from '@/lib/rbac'
import { toClientError } from '@/lib/api-errors'

const BOT_UPDATE_OPERATION = 'CopilotStudioAgentUpdate'
const BOT_UPSTREAM = 'Dataverse /api/data/v9.2/bots'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

/**
 * PATCH /api/power-platform/copilot-studio/agents/[botId]
 *
 * Updates togglable / writable fields on the Dataverse `bot` entity for a single
 * Copilot Studio agent. Restricted to fields that:
 *   1. Are documented as writable per the official `bot` entity schema
 *      (https://learn.microsoft.com/power-apps/developer/data-platform/reference/entities/bot)
 *   2. Are safe to expose as a simple admin toggle without complex coordinated changes.
 *
 * Currently supported:
 *   - statecode (Active=0 / Inactive=1) — paired with statuscode (Provisioned=1 / Deprovisioned=2)
 *   - authenticationtrigger (As Needed=0 / Always=1) — only meaningful when authenticationmode != None
 */

const PatchSchema = z
  .object({
    instanceUrl: z.string().trim().refine(isValidDataverseUrl, 'Invalid Dataverse URL'),
    // Active toggle: true = Active (statecode=0, statuscode=1), false = Inactive (statecode=1, statuscode=2)
    active: z.boolean().optional(),
    // Authentication trigger toggle: true = Always (1), false = As Needed (0)
    authenticationtrigger: z.union([z.literal(0), z.literal(1)]).optional(),
  })
  .refine((v) => v.active !== undefined || v.authenticationtrigger !== undefined, {
    message: 'At least one updatable field must be supplied',
  })

export async function PATCH(req: NextRequest, ctx: { params: Promise<{ botId: string }> }) {
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()
  const denied = requirePermission(session, 'portal.write')
  if (denied) return denied

  const { botId } = await ctx.params
  if (!botId || !/^[0-9a-f-]{36}$/i.test(botId)) {
    return NextResponse.json({ error: 'Invalid botId' }, { status: 400 })
  }

  let body: unknown
  try {
    body = await req.json()
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 })
  }

  const parsed = PatchSchema.safeParse(body)
  if (!parsed.success) {
    return NextResponse.json(
      { error: 'Invalid request', details: parsed.error.flatten().fieldErrors },
      { status: 400 },
    )
  }

  const { instanceUrl, active, authenticationtrigger } = parsed.data

  const auditBase = {
    request: req,
    session,
    operation: BOT_UPDATE_OPERATION,
    service: 'PowerPlatform',
    targetType: 'copilotStudioAgent',
    targetId: botId,
  } as const
  const auditDetails = {
    upstreamApi: BOT_UPSTREAM,
    actorRole: getRoleFromSession(session),
    active,
    authenticationtrigger,
  }

  try {
    const token = await getDataverseTokenForUser(instanceUrl)
    if (!token) {
      await logSensitiveActionFailure({ ...auditBase, error: { statusCode: 401 }, details: auditDetails })
      return NextResponse.json({ error: 'Failed to acquire Dataverse token' }, { status: 401 })
    }

    const base = instanceUrl.replace(/\/$/, '')

    const payload: Record<string, number> = {}
    if (active !== undefined) {
      payload.statecode = active ? 0 : 1
      payload.statuscode = active ? 1 : 2
    }
    if (authenticationtrigger !== undefined) {
      payload.authenticationtrigger = authenticationtrigger
    }

    const patchRes = await fetch(`${base}/api/data/v9.2/bots(${botId})`, {
      method: 'PATCH',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
        'OData-MaxVersion': '4.0',
        'OData-Version': '4.0',
        'If-Match': '*',
      },
      body: JSON.stringify(payload),
    })

    // Raw fetch: an upstream rejection returns rather than throwing, so the
    // catch below would otherwise record nothing for a refused update.
    if (!patchRes.ok) {
      await logSensitiveActionFailure({ ...auditBase, error: { statusCode: patchRes.status }, details: auditDetails })
      // The upstream body is not forwarded: it can carry record names and internal detail.
      if (patchRes.status === 401 || patchRes.status === 403) {
        return NextResponse.json(
          { error: 'Dataverse denied the update. Your account needs write access to this agent.' },
          { status: 403 },
        )
      }
      if (patchRes.status === 404) {
        return NextResponse.json({ error: 'Agent not found in this environment.' }, { status: 404 })
      }
      return NextResponse.json(
        { error: `Dataverse rejected the update (HTTP ${patchRes.status}).` },
        { status: patchRes.status },
      )
    }

    await logSensitiveActionSuccess({ ...auditBase, details: auditDetails })

    // Read back to return canonical values
    const verifyRes = await fetch(
      `${base}/api/data/v9.2/bots(${botId})?$select=botid,statecode,statuscode,authenticationmode,authenticationtrigger`,
      {
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: 'application/json',
          'OData-MaxVersion': '4.0',
          'OData-Version': '4.0',
        },
        cache: 'no-store',
      },
    )

    if (verifyRes.ok) {
      const bot = (await verifyRes.json()) as {
        botid?: string
        statecode?: number
        statuscode?: number
        authenticationmode?: number
        authenticationtrigger?: number
      }
      return NextResponse.json({
        botid: bot.botid,
        statecode: bot.statecode ?? null,
        statuscode: bot.statuscode ?? null,
        authenticationmode: bot.authenticationmode ?? null,
        authenticationtrigger: bot.authenticationtrigger ?? null,
      })
    }

    return NextResponse.json({ botid: botId, ...payload })
  } catch (e) {
    await logSensitiveActionFailure({ ...auditBase, error: e, details: auditDetails })
    return toClientError(e, { fallback: 'Failed to update agent', logPrefix: BOT_UPDATE_OPERATION })
  }
}
