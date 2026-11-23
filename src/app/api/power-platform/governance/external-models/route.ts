/**
 * External AI models (Anthropic/xAI/etc.) in Copilot Studio are controlled by a
 * rule-based policy rule with id `CopilotStudioExternalModels` whose single
 * boolean input `CopilotStudio_ExternalModels` enables (true) or disables
 * (false) external models for any environment the parent policy is assigned to.
 *
 * This route:
 *   GET   → lists every rule-based policy that contains the rule set, projects
 *           the current boolean per policy.
 *   PATCH → applies `{ policyId, enabled }` by PATCHing the policy with just the
 *           CopilotStudioExternalModels rule set entry.
 *
 * Captured payload (from PPAC Save):
 *   PATCH https://api.powerplatform.com/governance/ruleBasedPolicies/{policyId}
 *           ?api-version=2021-10-01-preview
 *   { "id": "...", "name": "...", "ruleSets":
 *     [{ "id": "CopilotStudioExternalModels", "version": "1.0",
 *        "inputs": { "CopilotStudio_ExternalModels": false } }] }
 *
 * NOTE on host: PPAC sends to `{tenantId}.23.tenant.api.powerplatform.com`, but
 * `api.powerplatform.com` is the documented public alias that Microsoft routes
 * to the tenant host server-side. We use the public alias to avoid having to
 * resolve the tenant-specific DNS label.
 */

import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { toClientError } from '@/lib/api-errors'

import { verifyAuth, UNAUTHORIZED_RESPONSE, requirePermission } from '@/lib/api-auth'
import { validateCsrf } from '@/lib/csrf'
import { logSensitiveActionFailure, logSensitiveActionSuccess } from '@/lib/securityAudit'
import { logger } from '@/lib/logger'
import {
  PP_API_BASE,
  getPowerPlatformTokenForUser,
  proxyRuleBasedPoliciesRequest,
} from '../rule-based-policies/_shared'

const AUDIT_OPERATION = 'powerplatform.governance.external-models.update'
const AUDIT_SERVICE = 'Power Platform'

export const runtime = 'nodejs'

export const RULE_SET_ID = 'CopilotStudioExternalModels'
export const RULE_SET_VERSION = '1.0'
export const RULE_INPUT_KEY = 'CopilotStudio_ExternalModels'
// PPAC uses this api-version for PATCH; the list/get endpoints accept the newer
// `2022-03-01-preview` so we only override on writes.
const WRITE_API_VERSION = '2021-10-01-preview'
const LIST_API_VERSION = '2022-03-01-preview'

interface RuleSet {
  id: string
  version?: string
  inputs?: Record<string, unknown>
}

interface RuleBasedPolicy {
  id: string
  name?: string
  description?: string
  ruleSets?: RuleSet[]
  // Other fields are passthrough — we don't need them for this view.
  [key: string]: unknown
}

function findExternalModelsRule(policy: RuleBasedPolicy): RuleSet | undefined {
  return (policy.ruleSets ?? []).find((rs) => rs.id === RULE_SET_ID)
}

function projectPolicy(policy: RuleBasedPolicy) {
  const rule = findExternalModelsRule(policy)
  const raw = rule?.inputs?.[RULE_INPUT_KEY]
  // Documented default for Copilot Studio external models is "enabled".
  const value = typeof raw === 'boolean' ? raw : true
  return {
    policyId: policy.id,
    policyName: policy.name ?? policy.id,
    enabled: value,
    isExplicit: typeof raw === 'boolean',
  }
}

/** A rule-based policy call was rejected; carries only the HTTP status. */
class PolicyApiError extends Error {
  constructor(readonly status: number, operation: string) {
    super(`${operation} failed (${status})`)
    this.name = 'PolicyApiError'
  }
}

/**
 * Client-safe response for a rejected Power Platform call. The upstream body is
 * never forwarded. A denial is returned as 403, never 401: a Power Platform 401
 * does not mean the portal session expired.
 */
function policyFailureResponse(status: number, action: 'read' | 'update'): NextResponse {
  if (status === 401 || status === 403) {
    return NextResponse.json(
      {
        error: 'Power Platform denied the request. Managing rule-based policies requires the Power Platform Administrator or Global Administrator role.',
        upstreamStatus: status,
      },
      { status: 403 },
    )
  }
  if (status === 404) {
    return NextResponse.json(
      { error: 'Power Platform could not find that rule-based policy.', upstreamStatus: status },
      { status: 404 },
    )
  }
  if (status === 429) {
    return NextResponse.json(
      { error: 'Power Platform is throttling requests. Wait a moment and try again.', upstreamStatus: status },
      { status: 429 },
    )
  }
  if (status >= 400 && status < 500) {
    return NextResponse.json(
      { error: `Power Platform rejected the rule-based policy ${action}.`, upstreamStatus: status },
      { status: 400 },
    )
  }
  return NextResponse.json(
    { error: `Power Platform could not complete the rule-based policy ${action}. Try again later.`, upstreamStatus: status },
    { status: 502 },
  )
}

async function fetchAllPolicies(): Promise<RuleBasedPolicy[]> {
  const token = await getPowerPlatformTokenForUser()
  const url = `${PP_API_BASE}/governance/ruleBasedPolicies?api-version=${LIST_API_VERSION}`
  const res = await fetch(url, {
    method: 'GET',
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'application/json',
    },
  })
  if (!res.ok) {
    await res.body?.cancel().catch(() => undefined)
    throw new PolicyApiError(res.status, 'List rule-based policies')
  }
  const payload = (await res.json()) as { value?: RuleBasedPolicy[] } | RuleBasedPolicy[]
  if (Array.isArray(payload)) return payload
  return payload.value ?? []
}

async function fetchPolicy(policyId: string): Promise<RuleBasedPolicy> {
  const token = await getPowerPlatformTokenForUser()
  const url = `${PP_API_BASE}/governance/ruleBasedPolicies/${encodeURIComponent(policyId)}?api-version=${LIST_API_VERSION}`
  const res = await fetch(url, {
    method: 'GET',
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'application/json',
    },
  })
  if (!res.ok) {
    await res.body?.cancel().catch(() => undefined)
    throw new PolicyApiError(res.status, 'Read rule-based policy')
  }
  return (await res.json()) as RuleBasedPolicy
}

export async function GET() {
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()

  try {
    const policies = await fetchAllPolicies()
    const matches = policies
      .filter((p) => !!findExternalModelsRule(p))
      .map(projectPolicy)
    return NextResponse.json({
      policies: matches,
      ruleSetId: RULE_SET_ID,
      ruleInputKey: RULE_INPUT_KEY,
      retrievedAt: new Date().toISOString(),
    })
  } catch (error) {
    logger.error('[external-models] GET error', { status: error instanceof PolicyApiError ? error.status : undefined })
    if (error instanceof PolicyApiError) return policyFailureResponse(error.status, 'read')
    return toClientError(error, { fallback: "Failed to list external-model policies", status: 500 })
  }
}

const PatchBody = z.object({
  policyId: z.string().trim().min(1),
  enabled: z.boolean(),
})

export async function PATCH(request: NextRequest) {
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()

  const denied = requirePermission(session, 'portal.write')
  if (denied) return denied

  const csrf = validateCsrf(request)
  if (!csrf.ok) {
    return NextResponse.json({ error: 'CSRF validation failed', reason: csrf.reason }, { status: 403 })
  }

  const rawBody = await request.json().catch(() => null)
  const parsed = PatchBody.safeParse(rawBody)
  if (!parsed.success) {
    return NextResponse.json(
      { error: 'Invalid request body', details: parsed.error.flatten() },
      { status: 400 }
    )
  }

  const { policyId, enabled } = parsed.data

  // `enabled` is recorded by value: this boolean is the whole security
  // decision — whether Copilot Studio agents in every environment the policy
  // covers may call third-party (Anthropic/xAI/etc.) models.
  const auditBase = {
    request,
    session,
    operation: AUDIT_OPERATION,
    service: AUDIT_SERVICE,
    targetType: 'ruleBasedPolicy',
    targetId: policyId,
  } as const
  const auditDetails = {
    upstreamApi: `PATCH ${PP_API_BASE}/governance/ruleBasedPolicies/{policyId}`,
    ruleSetId: RULE_SET_ID,
    enabled,
  }

  try {
    // Fetch the policy so we can preserve its name and existing rule sets.
    const current = await fetchPolicy(policyId)

    const existingRuleSets = current.ruleSets ?? []
    const withoutExternalModels = existingRuleSets.filter((rs) => rs.id !== RULE_SET_ID)
    const externalModelsRuleSet: RuleSet = {
      id: RULE_SET_ID,
      version: RULE_SET_VERSION,
      inputs: { [RULE_INPUT_KEY]: enabled },
    }

    const payload = {
      id: current.id,
      name: current.name ?? 'Default Policy Name',
      ruleSets: [...withoutExternalModels, externalModelsRuleSet],
    }

    const response = await proxyRuleBasedPoliciesRequest({
      method: 'PATCH',
      path: `/governance/ruleBasedPolicies/${encodeURIComponent(policyId)}`,
      body: payload,
      apiVersion: WRITE_API_VERSION,
    })

    // proxyRuleBasedPoliciesRequest *returns* an error response on a non-2xx
    // upstream rather than throwing, so the catch below would otherwise never
    // fire and this would be recorded as a success. Its body carries the raw
    // upstream payload, so a client-safe response replaces it.
    if (!response.ok) {
      await logSensitiveActionFailure({
        ...auditBase,
        error: { statusCode: response.status },
        details: auditDetails,
      })
      return policyFailureResponse(response.status, 'update')
    }

    await logSensitiveActionSuccess({ ...auditBase, details: auditDetails })
    return NextResponse.json({ policyId, enabled, appliedAt: new Date().toISOString() })
  } catch (error) {
    logger.error('[external-models] PATCH error', { status: error instanceof PolicyApiError ? error.status : undefined })
    await logSensitiveActionFailure({ ...auditBase, error, details: auditDetails })
    if (error instanceof PolicyApiError) return policyFailureResponse(error.status, 'update')
    return toClientError(error, { fallback: "Failed to update external-models rule", status: 500 })
  }
}
