import { NextRequest, NextResponse } from 'next/server'

import {
  UNAUTHORIZED_RESPONSE,
  requireCsrf,
  requirePermission,
  verifyAuth,
} from '@/lib/api-auth'
import { toClientError } from '@/lib/api-errors'
import { DataverseApiError } from '@/lib/dataverse/securityRoles'
import {
  associateTeamRole,
  disassociateTeamRole,
  getTeamSummary,
  listBusinessUnitRoles,
  listTeamRoles,
  teamCanHoldRoles,
} from '@/lib/dataverse/teamRoles'
import { isDelegatedAuthRequiredError } from '@/lib/auth/errors'
import { getUserDataverseToken } from '@/lib/dataverseDelegated'
import { createLogger } from '@/lib/logger'
import { getRoleFromSession } from '@/lib/rbac'
import { TeamRolesQuerySchema, UpdateTeamRolesSchema } from '@/lib/schemas/dataverseUserAccess'
import { logSensitiveActionFailure, logSensitiveActionSuccess } from '@/lib/securityAudit'
import { GUID_RE, normalizeDataverseUrl } from '@/lib/validators'

const log = createLogger('[dataverse-team-roles]')
const UPSTREAM = 'dataverse/teams/teamroles_association'

type RouteContext = { params: Promise<{ teamId: string }> }

type ItemOutcome = 'succeeded' | 'failed' | 'rejected' | 'skipped'
type ItemReason =
  | 'not_in_business_unit'
  | 'already_assigned'
  | 'not_assigned'
  | 'team_cannot_hold_roles'
  | 'denied'
  | 'not_found'
  | 'reauth_required'
  | 'upstream_error'

interface ItemResult {
  roleId: string
  roleName: string | null
  action: 'add' | 'remove'
  outcome: ItemOutcome
  reason?: ItemReason
  /** False when the change happened but its required audit record could not be persisted. */
  auditRecorded?: boolean
}

function invalidTeamId() {
  return NextResponse.json({ error: 'Invalid teamId (must be a GUID)' }, { status: 400 })
}

/**
 * GET /api/power-platform/dataverse/teams/{teamId}/roles?instanceUrl=...
 *
 * Returns the team, its assigned security roles, and the roles it can be
 * assigned (roles in the team's business unit).
 */
export async function GET(req: NextRequest, { params }: RouteContext) {
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()

  try {
    const { teamId } = await params
    if (!GUID_RE.test(teamId)) return invalidTeamId()
    const parsed = TeamRolesQuerySchema.safeParse(Object.fromEntries(req.nextUrl.searchParams))
    if (!parsed.success) {
      return NextResponse.json(
        { error: 'Invalid request', details: parsed.error.flatten().fieldErrors },
        { status: 400 },
      )
    }

    const instanceUrl = normalizeDataverseUrl(parsed.data.instanceUrl) as string
    const token = await getUserDataverseToken(instanceUrl)
    const team = await getTeamSummary(instanceUrl, token, teamId)
    if (!team) return NextResponse.json({ error: 'That team was not found in this environment.' }, { status: 404 })

    const canHoldRoles = teamCanHoldRoles(team.kind)
    const [assigned, assignable] = await Promise.all([
      canHoldRoles ? listTeamRoles(instanceUrl, token, teamId) : { items: [], truncated: false },
      canHoldRoles && team.businessUnitId
        ? listBusinessUnitRoles(instanceUrl, token, team.businessUnitId)
        : { items: [], truncated: false },
    ])

    return NextResponse.json(
      { team, canHoldRoles, assigned, assignable },
      { headers: { 'Cache-Control': 'no-store' } },
    )
  } catch (e) {
    return toClientError(e, { fallback: 'Failed to load team security roles', logPrefix: 'dataverse-team-roles' })
  }
}

function reasonFor(error: unknown): ItemReason {
  if (error instanceof DataverseApiError) {
    if (error.status === 403) return 'denied'
    if (error.status === 404) return 'not_found'
  }
  return 'upstream_error'
}

async function auditTeamRoleRefusal({
  req,
  session,
  teamId,
  roleId,
  action,
  reason,
  responseStatus,
}: {
  req: NextRequest
  session: NonNullable<Awaited<ReturnType<typeof verifyAuth>>>
  teamId: string
  roleId: string
  action: 'add' | 'remove'
  reason: ItemReason
  responseStatus: number
}): Promise<boolean> {
  // A refusal changes nothing in Dataverse. If its audit record cannot be saved,
  // report that per item instead of throwing, which would hide earlier changes in
  // the same request behind a generic error.
  try {
    await logSensitiveActionFailure({
      request: req,
      session,
      operation: action === 'add' ? 'DataverseTeamRoleAdd' : 'DataverseTeamRoleRemove',
      service: 'PowerPlatform',
      targetType: 'dataverseTeam',
      targetId: teamId,
      error: { statusCode: responseStatus },
      requirePersistence: true,
      details: {
        upstreamApi: UPSTREAM,
        actorRole: getRoleFromSession(session),
        action,
        resourceType: 'dataverseRole',
        resourceId: roleId,
        reason,
        responseStatus,
      },
    })
    return true
  } catch (error) {
    log.error('Required audit record for a refused team role change was not persisted', error)
    return false
  }
}

/**
 * POST /api/power-platform/dataverse/teams/{teamId}/roles
 * Body: { instanceUrl, add: roleId[], remove: roleId[] }
 *
 * Applies each change independently and reports a per-role outcome. Returns
 * 200 when every change succeeded and 207 otherwise; callers must read
 * `results` rather than trusting the status alone.
 */
export async function POST(req: NextRequest, { params }: RouteContext) {
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()
  const denied = requirePermission(session, 'portal.write')
  if (denied) return denied
  const csrf = requireCsrf(req)
  if (csrf) return csrf

  const { teamId } = await params
  if (!GUID_RE.test(teamId)) return invalidTeamId()

  try {
    const parsed = UpdateTeamRolesSchema.safeParse(await req.json().catch(() => null))
    if (!parsed.success) {
      return NextResponse.json(
        { error: 'Invalid request', details: parsed.error.flatten().fieldErrors },
        { status: 400 },
      )
    }

    const instanceUrl = normalizeDataverseUrl(parsed.data.instanceUrl) as string
    const token = await getUserDataverseToken(instanceUrl)
    const team = await getTeamSummary(instanceUrl, token, teamId)
    if (!team) return NextResponse.json({ error: 'That team was not found in this environment.' }, { status: 404 })
    if (!teamCanHoldRoles(team.kind)) {
      for (const roleId of parsed.data.remove) {
        await auditTeamRoleRefusal({
          req,
          session,
          teamId,
          roleId,
          action: 'remove',
          reason: 'team_cannot_hold_roles',
          responseStatus: 409,
        })
      }
      for (const roleId of parsed.data.add) {
        await auditTeamRoleRefusal({
          req,
          session,
          teamId,
          roleId,
          action: 'add',
          reason: 'team_cannot_hold_roles',
          responseStatus: 409,
        })
      }
      return NextResponse.json(
        { error: 'Access teams cannot be assigned security roles.', reason: 'team_cannot_hold_roles' },
        { status: 409 },
      )
    }

    const [assigned, businessUnitRoles] = await Promise.all([
      listTeamRoles(instanceUrl, token, teamId),
      parsed.data.add.length > 0 && team.businessUnitId
        ? listBusinessUnitRoles(instanceUrl, token, team.businessUnitId)
        : Promise.resolve({ items: [], truncated: false }),
    ])
    const assignedById = new Map(assigned.items.map((role) => [role.roleId.toLowerCase(), role]))
    const assignableById = new Map(businessUnitRoles.items.map((role) => [role.roleId.toLowerCase(), role]))

    const results: ItemResult[] = []
    const changes = [
      ...parsed.data.remove.map((roleId) => ({ roleId, action: 'remove' as const })),
      ...parsed.data.add.map((roleId) => ({ roleId, action: 'add' as const })),
    ]

    for (let index = 0; index < changes.length; index++) {
      const { roleId, action } = changes[index]
      const key = roleId.toLowerCase()
      const known = assignedById.get(key) ?? assignableById.get(key)
      const roleName = known?.name ?? null

      if (action === 'add' && assignedById.has(key)) {
        const auditRecorded = await auditTeamRoleRefusal({
          req,
          session,
          teamId,
          roleId,
          action,
          reason: 'already_assigned',
          responseStatus: 207,
        })
        results.push({ roleId, roleName, action, outcome: 'rejected', reason: 'already_assigned', auditRecorded })
        continue
      }
      if (action === 'add' && !assignableById.has(key)) {
        const auditRecorded = await auditTeamRoleRefusal({
          req,
          session,
          teamId,
          roleId,
          action,
          reason: 'not_in_business_unit',
          responseStatus: 207,
        })
        results.push({ roleId, roleName, action, outcome: 'rejected', reason: 'not_in_business_unit', auditRecorded })
        continue
      }
      if (action === 'remove' && !assignedById.has(key) && !assigned.truncated) {
        const auditRecorded = await auditTeamRoleRefusal({
          req,
          session,
          teamId,
          roleId,
          action,
          reason: 'not_assigned',
          responseStatus: 207,
        })
        results.push({ roleId, roleName, action, outcome: 'rejected', reason: 'not_assigned', auditRecorded })
        continue
      }

      const auditBase = {
        request: req,
        session,
        operation: action === 'add' ? 'DataverseTeamRoleAdd' : 'DataverseTeamRoleRemove',
        service: 'PowerPlatform',
        targetType: 'dataverseTeam',
        targetId: teamId,
        requirePersistence: true,
      }
      const auditDetails = {
        upstreamApi: UPSTREAM,
        actorRole: getRoleFromSession(session),
        action,
        resourceType: 'dataverseRole',
        resourceId: roleId,
      }

      try {
        if (action === 'add') await associateTeamRole(instanceUrl, token, teamId, roleId)
        else await disassociateTeamRole(instanceUrl, token, teamId, roleId)
      } catch (error) {
        if (isDelegatedAuthRequiredError(error)) {
          // Nothing has changed yet: surface the standard reauth response.
          if (!results.some((r) => r.outcome === 'succeeded')) throw error
          // Earlier changes already landed; report them rather than hiding them behind a 401.
          results.push({ roleId, roleName, action, outcome: 'failed', reason: 'reauth_required' })
          for (const rest of changes.slice(index + 1)) {
            results.push({ ...rest, roleName: null, outcome: 'skipped' })
          }
          break
        }
        const reason = reasonFor(error)
        const status = error instanceof DataverseApiError ? error.status : undefined
        log.warn('Team role change failed', { action, status: status ?? 'error' })
        let auditRecorded = true
        try {
          await logSensitiveActionFailure({
            ...auditBase,
            error: { statusCode: status },
            details: { ...auditDetails, reason, responseStatus: status },
          })
        } catch {
          auditRecorded = false
        }
        results.push({ roleId, roleName, action, outcome: 'failed', reason, auditRecorded })
        continue
      }

      // The provider change is done; an audit failure must not report it as failed.
      let auditRecorded = true
      try {
        await logSensitiveActionSuccess({ ...auditBase, details: auditDetails })
      } catch (error) {
        auditRecorded = false
        log.error('Required audit record for a team role change was not persisted', error)
      }
      results.push({ roleId, roleName, action, outcome: 'succeeded', auditRecorded })
    }

    const succeeded = results.filter((r) => r.outcome === 'succeeded').length
    return NextResponse.json(
      { teamId, results, succeeded, failed: results.length - succeeded },
      { status: succeeded === results.length ? 200 : 207 },
    )
  } catch (e) {
    try {
      await logSensitiveActionFailure({
        request: req,
        session,
        operation: 'DataverseTeamRoleUpdate',
        service: 'PowerPlatform',
        targetType: 'dataverseTeam',
        targetId: teamId,
        error: e,
        details: { upstreamApi: UPSTREAM, actorRole: getRoleFromSession(session) },
      })
    } catch {
      // The failure response below is the caller's signal; the audit helper already logged.
    }
    return toClientError(e, { fallback: 'Failed to update team security roles', logPrefix: 'dataverse-team-roles' })
  }
}
