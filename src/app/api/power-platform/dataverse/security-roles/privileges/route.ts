import { NextRequest, NextResponse } from 'next/server'

import {
  UNAUTHORIZED_RESPONSE,
  requireCsrf,
  requirePermission,
  reauthRequiredResponse,
  verifyAuth,
} from '@/lib/api-auth'
import { toClientError } from '@/lib/api-errors'
import { isDelegatedAuthRequiredError } from '@/lib/auth/errors'
import {
  DataverseApiError,
  type PrivilegeDepthName,
  hydratePrivilegeNames,
  replaceRolePrivileges,
  resolvePrivilegeIdsByName,
  retrieveRolePrivileges,
} from '@/lib/dataverse/securityRoles'
import { getUserDataverseToken } from '@/lib/dataverseDelegated'
import { UpdateRolePrivilegesSchema } from '@/lib/schemas/dataverseSecurityRoles'
import { logSensitiveActionFailure, logSensitiveActionSuccess } from '@/lib/securityAudit'
import { DATAVERSE_URL_ERROR, isValidDataverseUrl, normalizeDataverseUrl } from '@/lib/validators'

const GUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/**
 * GET /api/power-platform/dataverse/security-roles/privileges?instanceUrl=...&roleId=...
 *
 * Returns the privileges currently granted to a role, keyed by privilege name so the
 * client can join them against the table privilege metadata.
 */
export async function GET(req: NextRequest) {
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()

  try {
    const instanceUrl = req.nextUrl.searchParams.get('instanceUrl')
    const roleId = req.nextUrl.searchParams.get('roleId')

    if (!instanceUrl || !isValidDataverseUrl(instanceUrl)) {
      return NextResponse.json({ error: DATAVERSE_URL_ERROR }, { status: 400 })
    }
    if (!roleId || !GUID_RE.test(roleId)) {
      return NextResponse.json({ error: 'roleId must be a GUID' }, { status: 400 })
    }

    const normalized = normalizeDataverseUrl(instanceUrl) as string
    const token = await getUserDataverseToken(normalized)
    const privileges = await hydratePrivilegeNames(
      normalized,
      token,
      await retrieveRolePrivileges(normalized, token, roleId),
    )

    return NextResponse.json({ roleId, value: privileges, count: privileges.length })
  } catch (e) {
    if (isDelegatedAuthRequiredError(e)) return reauthRequiredResponse(e.reason, e.requiredScopes)
    if (e instanceof DataverseApiError) {
      return toClientError(e, { fallback: 'Failed to load role privileges', status: e.status })
    }
    return toClientError(e, { fallback: 'Failed to load role privileges', status: 500 })
  }
}

/**
 * POST /api/power-platform/dataverse/security-roles/privileges
 *
 * Applies a set of privilege changes to a role. `depth: 'None'` removes the privilege.
 *
 * Dataverse only exposes `ReplacePrivilegesRole` for removals, which overwrites the
 * whole set, so the server re-reads the current privileges and merges the requested
 * changes into them rather than trusting a client-supplied full set.
 */
export async function POST(req: NextRequest) {
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()
  const denied = requirePermission(session, 'portal.write')
  if (denied) return denied
  const csrf = requireCsrf(req)
  if (csrf) return csrf

  // Hoisted so a failure record still names the role whose permissions were
  // being changed.
  let roleId: string | undefined
  let normalized: string | undefined

  try {
    const parsed = UpdateRolePrivilegesSchema.safeParse(await req.json())
    if (!parsed.success) {
      return NextResponse.json(
        { error: 'Invalid request', details: parsed.error.flatten().fieldErrors },
        { status: 400 },
      )
    }

    const { instanceUrl, roleId: requestedRoleId, changes } = parsed.data
    roleId = requestedRoleId
    normalized = normalizeDataverseUrl(instanceUrl) as string
    const token = await getUserDataverseToken(normalized)

    const current = await hydratePrivilegeNames(
      normalized,
      token,
      await retrieveRolePrivileges(normalized, token, roleId),
    )

    // Keyed by name so privileges we could not name-resolve still round-trip by ID.
    const desired = new Map<string, { privilegeId: string; depth: PrivilegeDepthName }>()
    for (const p of current) {
      desired.set(p.privilegeName || p.privilegeId, { privilegeId: p.privilegeId, depth: p.depth })
    }

    const grants = changes.filter((c) => c.depth !== 'None')
    const { found, missing } = grants.length
      ? await resolvePrivilegeIdsByName(
          normalized,
          token,
          grants.map((c) => c.privilegeName),
        )
      : { found: new Map<string, string>(), missing: [] as string[] }

    for (const change of changes) {
      if (change.depth === 'None') {
        desired.delete(change.privilegeName)
        continue
      }
      const privilegeId = found.get(change.privilegeName)
      if (!privilegeId) continue
      desired.set(change.privilegeName, { privilegeId, depth: change.depth })
    }

    await replaceRolePrivileges(normalized, token, roleId, Array.from(desired.values()))

    const applied = changes.filter(
      (c) => c.depth === 'None' || found.has(c.privilegeName),
    ).length

    await logSensitiveActionSuccess({
      request: req,
      session,
      operation: 'Update Dataverse security role privileges',
      service: 'PowerPlatform',
      targetType: 'dataverse-security-role',
      targetId: roleId,
      details: {
        organizationUrl: normalized,
        privilegeCount: desired.size,
        requestedCount: changes.length,
        appliedCount: applied,
        // Grants naming a privilege that does not exist in this environment are
        // dropped and the route still returns 200, so the counts are the only
        // way to see that a change was requested but never took effect.
        skippedCount: missing.length,
      },
    })

    return NextResponse.json({ roleId, privilegeCount: desired.size, applied, skipped: missing })
  } catch (e) {
    await logSensitiveActionFailure({
      request: req,
      session,
      operation: 'Update Dataverse security role privileges',
      service: 'PowerPlatform',
      targetType: 'dataverse-security-role',
      targetId: roleId,
      error: e,
      details: { organizationUrl: normalized },
    })
    if (isDelegatedAuthRequiredError(e)) return reauthRequiredResponse(e.reason, e.requiredScopes)
    if (e instanceof DataverseApiError) {
      return toClientError(e, { fallback: 'Failed to update role privileges', status: e.status })
    }
    return toClientError(e, { fallback: 'Failed to update role privileges', status: 500 })
  }
}
