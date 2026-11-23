/**
 * Environment-group-wide rules (Copilot, Generative AI, Lifecycle, Sharing,
 * Solution Checker, Admin Digest, Flow Automation Restrictions).
 *
 * Captured PATCH body (from PPAC, api-version 2021-10-01-preview):
 *   { "parameters": [
 *       { "type": "<Type>", "resourceType": "<ResourceType>",
 *         "value": [ { "id": "<id>", "value": "<string>" } ],
 *         "hasStagedChanges": true }
 *   ] }
 *
 * Endpoint URL was NOT in the capture the user shared. Based on PPAC's URL
 * conventions, the existing per-environment governance routes in this codebase,
 * and the matching `ruleSets` body shape, the most likely path is
 *   /governance/environmentGroups/{groupId}/ruleSets
 * If a future capture proves a different path, change ENV_GROUP_RULES_PATH —
 * everything else is the same.
 *
 * GET    reads the group's current rule set.
 * PATCH  updates it (api-version 2021-10-01-preview, from the PPAC capture).
 * POST   creates a new rule set for the group. That operation is documented at
 *        api-version 2024-10-01:
 *        https://learn.microsoft.com/rest/api/power-platform/governance/rule-sets/create-rule-set
 */

import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { toClientError } from '@/lib/api-errors'

import { requirePermission, verifyAuth, UNAUTHORIZED_RESPONSE } from '@/lib/api-auth'
import { validateCsrf } from '@/lib/csrf'
import { GUID_RE } from '@/lib/validators'
import { logSensitiveActionFailure, logSensitiveActionSuccess } from '@/lib/securityAudit'
import {
  NonEmptyStringSchema,
  RuleSetSchema,
  fetchGovernanceJson,
  proxyGovernanceRequest,
} from '../../../rule-sets/_shared'
import {
  ENV_GROUP_RULES,
  ENV_GROUP_RULE_INPUT_KEYS,
  envGroupRuleKey,
} from '@/lib/envGroupRulesRegistry'

export const runtime = 'nodejs'

const WRITE_API_VERSION = '2021-10-01-preview'
// Create Rule Set is only documented at 2024-10-01:
// https://learn.microsoft.com/rest/api/power-platform/governance/rule-sets/create-rule-set
const CREATE_API_VERSION = '2024-10-01'

function buildPath(groupId: string): string {
  return `/governance/environmentGroups/${encodeURIComponent(groupId)}/ruleSets`
}

interface RouteContext {
  params: Promise<{ groupId: string }>
}

const PathSchema = z.object({ groupId: NonEmptyStringSchema })

export async function GET(_request: NextRequest, context: RouteContext) {
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()

  const rawParams = await context.params
  const parsed = PathSchema.safeParse(rawParams)
  if (!parsed.success || !GUID_RE.test(parsed.data.groupId)) {
    return NextResponse.json(
      { error: 'Invalid groupId (must be a GUID)' },
      { status: 400 }
    )
  }

  try {
    return await proxyGovernanceRequest({
      method: 'GET',
      path: buildPath(parsed.data.groupId),
      apiVersion: WRITE_API_VERSION,
    })
  } catch (error) {
    console.error('[env-group rules] GET error:', error)
    return toClientError(error, { fallback: "Failed to read env-group rules", status: 500 })
  }
}

// Subset PATCH body — only the parameters array is allowed. Each entry must
// reference a known (type, resourceType, inputId) from the registry.
const ParametersSchema = z
  .array(
    z.object({
      type: NonEmptyStringSchema,
      resourceType: NonEmptyStringSchema,
      hasStagedChanges: z.boolean().optional().default(true),
      value: z
        .array(
          z.object({
            id: NonEmptyStringSchema,
            value: z.string(),
          })
        )
        .min(1),
    })
  )
  .min(1)

const PatchBodySchema = z.object({
  parameters: ParametersSchema,
})

const EnvironmentFilterSchema = z.object({
  type: z.enum(['NotSpecified', 'Include', 'Exclude']),
  values: z
    .array(
      z.object({
        id: NonEmptyStringSchema,
        name: z.string().optional(),
        type: z.string().optional(),
      })
    )
    .default([]),
})

const CreateBodySchema = z.object({
  parameters: ParametersSchema,
  environmentFilter: EnvironmentFilterSchema.optional(),
})

type RuleSetParameters = z.infer<typeof ParametersSchema>

/** Returns the registry keys that are not part of ENV_GROUP_RULES. */
function findUnknownParameterKeys(parameters: RuleSetParameters): string[] {
  const unknown: string[] = []
  for (const param of parameters) {
    for (const v of param.value) {
      const key = envGroupRuleKey(
        param.type as never,
        param.resourceType as never,
        v.id
      )
      if (!ENV_GROUP_RULE_INPUT_KEYS.has(key)) {
        unknown.push(key)
      }
    }
  }
  return unknown
}

/**
 * The registry keys a write touches, for the audit record. Safe to record by
 * name: `findUnknownParameterKeys` rejects anything not already in
 * ENV_GROUP_RULE_INPUT_KEYS, so every key that reaches here is a fixed
 * identifier from the registry rather than caller-supplied free text. Which
 * governance rule changed is the whole point of the record — the group id
 * alone does not say whether sharing, lifecycle, or Copilot rules moved.
 */
function auditedParameterKeys(parameters: RuleSetParameters): string[] {
  const keys: string[] = []
  for (const param of parameters) {
    for (const v of param.value) {
      keys.push(envGroupRuleKey(param.type as never, param.resourceType as never, v.id))
    }
  }
  return keys
}

const AUDIT_SERVICE = 'Power Platform'
const AUDIT_TARGET_TYPE = 'environmentGroupRuleSet'


export async function PATCH(request: NextRequest, context: RouteContext) {
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()

  const denied = requirePermission(session, 'portal.write')
  if (denied) return denied

  const csrf = validateCsrf(request)
  if (!csrf.ok) {
    return NextResponse.json({ error: 'CSRF validation failed', reason: csrf.reason }, { status: 403 })
  }

  const rawParams = await context.params
  const parsedParams = PathSchema.safeParse(rawParams)
  if (!parsedParams.success) {
    return NextResponse.json(
      { error: 'Invalid groupId', details: parsedParams.error.flatten() },
      { status: 400 }
    )
  }

  const rawBody = await request.json().catch(() => null)
  const parsedBody = PatchBodySchema.safeParse(rawBody)
  if (!parsedBody.success) {
    return NextResponse.json(
      { error: 'Invalid request body', details: parsedBody.error.flatten() },
      { status: 400 }
    )
  }

  // Allowlist check: every (type, resourceType, inputId) must be in the registry.
  const unknown = findUnknownParameterKeys(parsedBody.data.parameters)
  if (unknown.length > 0) {
    return NextResponse.json(
      {
        error: 'One or more parameters are not part of the env-group rules registry',
        unknown,
      },
      { status: 400 }
    )
  }

  const auditBase = {
    request,
    session,
    operation: 'powerplatform.environment-group-rule-set.update',
    service: AUDIT_SERVICE,
    targetType: AUDIT_TARGET_TYPE,
    targetId: parsedParams.data.groupId,
  } as const
  const auditDetails = {
    upstreamApi: `PATCH ${buildPath(parsedParams.data.groupId)}`,
    changedFields: auditedParameterKeys(parsedBody.data.parameters),
  }

  try {
    const response = await proxyGovernanceRequest({
      method: 'PATCH',
      path: buildPath(parsedParams.data.groupId),
      body: parsedBody.data,
      apiVersion: WRITE_API_VERSION,
    })

    // proxyGovernanceRequest *returns* an error response on a non-2xx upstream
    // rather than throwing, so without this the catch below would never fire
    // and a rejected rule change would be recorded as a success.
    if (!response.ok) {
      await logSensitiveActionFailure({
        ...auditBase,
        error: { statusCode: response.status },
        details: auditDetails,
      })
      return response
    }

    await logSensitiveActionSuccess({ ...auditBase, details: auditDetails })
    return response
  } catch (error) {
    console.error('[env-group rules] PATCH error:', error)
    await logSensitiveActionFailure({ ...auditBase, error, details: auditDetails })
    return toClientError(error, { fallback: "Failed to update env-group rules", status: 500 })
  }
}

/**
 * Create Rule Set for an environment group.
 *
 *   POST /governance/environmentGroups/{groupId}/ruleSets?api-version=2024-10-01
 *
 * The upstream API answers with either 201 + RuleSetDto or 204 No Content. The
 * caller needs the new rule set id to attach it to a rule-based policy, so when
 * the body carries no id we resolve it with a follow-up read of the group's
 * rule set.
 */
export async function POST(request: NextRequest, context: RouteContext) {
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()
  const permissionResponse = requirePermission(session, 'portal.write')
  if (permissionResponse) return permissionResponse

  const csrf = validateCsrf(request)
  if (!csrf.ok) {
    return NextResponse.json({ error: 'CSRF validation failed', reason: csrf.reason }, { status: 403 })
  }

  const rawParams = await context.params
  const parsedParams = PathSchema.safeParse(rawParams)
  if (!parsedParams.success || !GUID_RE.test(parsedParams.data.groupId)) {
    return NextResponse.json({ error: 'Invalid groupId (must be a GUID)' }, { status: 400 })
  }

  const rawBody = await request.json().catch(() => null)
  const parsedBody = CreateBodySchema.safeParse(rawBody)
  if (!parsedBody.success) {
    return NextResponse.json(
      { error: 'Invalid request body', details: parsedBody.error.flatten() },
      { status: 400 }
    )
  }

  const unknown = findUnknownParameterKeys(parsedBody.data.parameters)
  if (unknown.length > 0) {
    return NextResponse.json(
      {
        error: 'One or more parameters are not part of the env-group rules registry',
        unknown,
      },
      { status: 400 }
    )
  }

  const path = buildPath(parsedParams.data.groupId)

  const auditBase = {
    request,
    session,
    operation: 'powerplatform.environment-group-rule-set.create',
    service: AUDIT_SERVICE,
    targetType: AUDIT_TARGET_TYPE,
    targetId: parsedParams.data.groupId,
  } as const
  const auditDetails = {
    upstreamApi: `POST ${path}`,
    changedFields: auditedParameterKeys(parsedBody.data.parameters),
    // Which environments the new rule set applies to is the scope of the
    // control. Fixed enum: NotSpecified | Include | Exclude.
    environmentFilterType: parsedBody.data.environmentFilter?.type ?? 'NotSpecified',
  }

  try {
    const created = await fetchGovernanceJson<{ id?: string }>({
      method: 'POST',
      path,
      body: parsedBody.data,
      apiVersion: CREATE_API_VERSION,
    })

    if (!created.ok) {
      await logSensitiveActionFailure({
        ...auditBase,
        error: { statusCode: created.status },
        details: auditDetails,
      })
      return NextResponse.json(
        {
          error: `Power Platform API error: ${created.status}`,
          details: created.body,
          status: created.status,
        },
        { status: created.status }
      )
    }

    const createdBody =
      created.body && typeof created.body === 'object' ? (created.body as { id?: string }) : null
    let ruleSetId = typeof createdBody?.id === 'string' ? createdBody.id : null

    if (!ruleSetId) {
      const resolved = await fetchGovernanceJson<{ id?: string }>({
        method: 'GET',
        path,
        apiVersion: CREATE_API_VERSION,
      })
      const resolvedBody =
        resolved.ok && resolved.body && typeof resolved.body === 'object'
          ? (resolved.body as { id?: string })
          : null
      if (typeof resolvedBody?.id === 'string') ruleSetId = resolvedBody.id
    }

    await logSensitiveActionSuccess({
      ...auditBase,
      details: { ...auditDetails, ruleSetId: ruleSetId ?? undefined },
    })

    return NextResponse.json(
      { ...(createdBody ?? {}), id: ruleSetId, groupId: parsedParams.data.groupId },
      { status: 201 }
    )
  } catch (error) {
    console.error('[env-group rules] POST error:', error)
    await logSensitiveActionFailure({ ...auditBase, error, details: auditDetails })
    return toClientError(error, { fallback: 'Failed to create env-group rule set', status: 500 })
  }
}

// Re-export for callers that want a quick reference (unused at runtime).
export const _registry = { ENV_GROUP_RULES, RuleSetSchema }
