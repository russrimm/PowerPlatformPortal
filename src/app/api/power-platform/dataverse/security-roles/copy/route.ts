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
  createSecurityRole,
  findRoleByName,
  getSecurityRole,
  hydratePrivilegeNames,
  replaceRolePrivileges,
  resolvePrivilegeIdsByName,
  retrieveRolePrivileges,
  updateSecurityRole,
} from '@/lib/dataverse/securityRoles'
import { getUserDataverseToken } from '@/lib/dataverseDelegated'
import { CopySecurityRoleSchema } from '@/lib/schemas/dataverseSecurityRoles'
import { logSensitiveActionFailure, logSensitiveActionSuccess } from '@/lib/securityAudit'
import { normalizeDataverseUrl } from '@/lib/validators'

/**
 * POST /api/power-platform/dataverse/security-roles/copy
 *
 * Copies a security role and its privilege set from one environment into another.
 *
 * Privileges are matched by name rather than GUID because custom-table privileges
 * are assigned different GUIDs in every environment. Privileges that have no
 * counterpart in the target (for example a custom table that has not been deployed
 * there yet) are reported in `skippedPrivileges` instead of failing the copy.
 */
export async function POST(req: NextRequest) {
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()
  const denied = requirePermission(session, 'portal.write')
  if (denied) return denied
  const csrf = requireCsrf(req)
  if (csrf) return csrf

  // Hoisted so a failure record still identifies which role was being copied
  // into which environment.
  let sourceRoleId: string | undefined
  let targetUrl: string | undefined

  try {
    const parsed = CopySecurityRoleSchema.safeParse(await req.json())
    if (!parsed.success) {
      return NextResponse.json(
        { error: 'Invalid request', details: parsed.error.flatten().fieldErrors },
        { status: 400 },
      )
    }

    const { sourceRoleId: requestedSourceRoleId, conflictBehavior } = parsed.data
    sourceRoleId = requestedSourceRoleId
    const sourceUrl = normalizeDataverseUrl(parsed.data.sourceInstanceUrl) as string
    targetUrl = normalizeDataverseUrl(parsed.data.targetInstanceUrl) as string

    const sourceToken = await getUserDataverseToken(sourceUrl)

    const sourceRole = await getSecurityRole(sourceUrl, sourceToken, sourceRoleId)
    if (!sourceRole) {
      return NextResponse.json(
        { error: 'The source security role was not found in that environment.' },
        { status: 404 },
      )
    }

    const sourcePrivileges = await hydratePrivilegeNames(
      sourceUrl,
      sourceToken,
      await retrieveRolePrivileges(sourceUrl, sourceToken, sourceRoleId),
    )

    const unnameable = sourcePrivileges.filter((p) => !p.privilegeName).length
    const namedPrivileges = sourcePrivileges.filter((p) => p.privilegeName)

    const targetToken =
      targetUrl === sourceUrl ? sourceToken : await getUserDataverseToken(targetUrl)
    const targetName = parsed.data.targetRoleName ?? sourceRole.name

    const existing = await findRoleByName(targetUrl, targetToken, targetName)
    if (existing && conflictBehavior === 'create') {
      return NextResponse.json(
        {
          error: `A security role named "${targetName}" already exists in the target environment.`,
          code: 'role_exists',
          existingRoleId: existing.roleId,
        },
        { status: 409 },
      )
    }

    const { found, missing } = await resolvePrivilegeIdsByName(
      targetUrl,
      targetToken,
      namedPrivileges.map((p) => p.privilegeName),
    )

    const depthByName = new Map<string, PrivilegeDepthName>()
    for (const p of namedPrivileges) depthByName.set(p.privilegeName, p.depth)

    const targetPrivileges = Array.from(found.entries()).map(([name, privilegeId]) => ({
      privilegeId,
      depth: depthByName.get(name) as PrivilegeDepthName,
    }))

    let targetRoleId: string
    let created = false

    if (existing) {
      targetRoleId = existing.roleId
      await updateSecurityRole(targetUrl, targetToken, targetRoleId, {
        description: sourceRole.description ?? undefined,
      })
    } else {
      targetRoleId = await createSecurityRole(targetUrl, targetToken, {
        name: targetName,
        description: sourceRole.description,
        isInherited: sourceRole.isInherited,
      })
      created = true
    }

    await replaceRolePrivileges(targetUrl, targetToken, targetRoleId, targetPrivileges)

    await logSensitiveActionSuccess({
      request: req,
      session,
      // `overwritten` is the case that matters: the copy replaced an existing
      // role's *entire* privilege set, changing what every user already
      // assigned to that role can do without the caller naming those users.
      operation: created
        ? 'Copy Dataverse security role (created)'
        : 'Copy Dataverse security role (overwrote existing role privileges)',
      service: 'PowerPlatform',
      targetType: 'dataverse-security-role',
      targetId: targetRoleId,
      details: {
        roleName: targetName,
        organizationUrl: targetUrl,
        sourceRoleId,
        overwritten: !created,
        privilegeCount: targetPrivileges.length,
        // Privileges with no counterpart in the target are dropped and the
        // route still returns 200, so a copy that transferred nothing is
        // otherwise indistinguishable from a complete one.
        skippedCount: missing.length + unnameable,
      },
    })

    return NextResponse.json({
      sourceRole: { roleId: sourceRoleId, name: sourceRole.name, instanceUrl: sourceUrl },
      targetRole: { roleId: targetRoleId, name: targetName, instanceUrl: targetUrl },
      created,
      overwritten: !created,
      sourcePrivilegeCount: sourcePrivileges.length,
      copiedPrivilegeCount: targetPrivileges.length,
      skippedPrivileges: missing,
      unnameablePrivilegeCount: unnameable,
    })
  } catch (e) {
    await logSensitiveActionFailure({
      request: req,
      session,
      operation: 'Copy Dataverse security role',
      service: 'PowerPlatform',
      targetType: 'dataverse-security-role',
      targetId: sourceRoleId,
      error: e,
      details: { organizationUrl: targetUrl, sourceRoleId },
    })
    if (isDelegatedAuthRequiredError(e)) return reauthRequiredResponse(e.reason, e.requiredScopes)
    if (e instanceof DataverseApiError) {
      return toClientError(e, { fallback: 'Failed to copy security role', status: e.status })
    }
    return toClientError(e, { fallback: 'Failed to copy security role', status: 500 })
  }
}
