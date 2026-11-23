// API route: POST /api/power-platform/environments/request
//            GET  /api/power-platform/environments/request (form defaults)
//
// Forwards a validated "new environment" request payload to a configured
// Logic App. The Logic App performs the privileged Power Platform provisioning
// call (`POST /environmentmanagement/provisioning/environments`) under its own
// identity so this app does not need to hold environment-admin credentials.
//
// Required environment variables:
//   - POWER_PLATFORM_ENV_REQUEST_LOGIC_APP_URL   (HTTP trigger URL incl. SAS sig)
// Optional environment variables:
//   - POWER_PLATFORM_ENV_REQUEST_LOGIC_APP_HEADER_NAME
//   - POWER_PLATFORM_ENV_REQUEST_LOGIC_APP_HEADER_VALUE
//     (a custom header pair sent with every forwarded request; useful for
//      shared-secret validation inside the Logic App)
//   - POWER_PLATFORM_ENV_REQUEST_DEFAULT_ENVIRONMENT_GROUP_ID
//   - POWER_PLATFORM_ENV_REQUEST_DEFAULT_BILLING_POLICY_ID
//     (applied only to Production and Sandbox requests that do not select a
//      pay-as-you-go billing policy)
//   - POWER_PLATFORM_ENV_REQUEST_DEFAULT_SECURITY_GROUP_ID
//     (tenant-wide defaults injected server-side so the request form does
//      not expose these GUIDs to end users)
//   - POWER_PLATFORM_ENV_REQUEST_COPILOT_WORKFLOW_URL
//   - POWER_PLATFORM_ENV_REQUEST_COPILOT_AGENT_ID
//   - POWER_PLATFORM_ENV_REQUEST_COPILOT_TIMEZONE
//   - POWER_PLATFORM_ENV_REQUEST_COPILOT_MESSAGE
//     (optional Copilot Studio / Power Automate direct workflow invocation
//      sent after the environment request is accepted)
//
// Docs:
//   https://learn.microsoft.com/azure/logic-apps/logic-apps-http-endpoint
//   https://learn.microsoft.com/power-platform/admin/create-environment

import { NextRequest, NextResponse } from 'next/server'
import { verifyAuth, UNAUTHORIZED_RESPONSE, requireCsrf, requirePermission } from '@/lib/api-auth'
import { logSensitiveActionSuccess, logSensitiveActionFailure } from '@/lib/securityAudit'
import {
  EnvironmentRequestSchema,
  PAYG_ENVIRONMENT_TYPES,
  type EnvironmentRequest,
  type EnvironmentType,
} from '@/lib/schemas/environment-request'
import { getPowerPlatformTokenForUser } from '@/lib/graphClient'
import { toClientError } from '@/lib/api-errors'
import {
  BILLING_POLICY_INELIGIBILITY_MESSAGES,
  billingPolicyIneligibility,
  parseBillingPolicy,
} from '@/lib/power-platform/environmentBillingPolicy'

export const runtime = 'nodejs'

const LOGIC_APP_URL_ENV = 'POWER_PLATFORM_ENV_REQUEST_LOGIC_APP_URL'
const LOGIC_APP_HEADER_NAME_ENV = 'POWER_PLATFORM_ENV_REQUEST_LOGIC_APP_HEADER_NAME'
const LOGIC_APP_HEADER_VALUE_ENV = 'POWER_PLATFORM_ENV_REQUEST_LOGIC_APP_HEADER_VALUE'
const DEFAULT_ENV_GROUP_ID_ENV = 'POWER_PLATFORM_ENV_REQUEST_DEFAULT_ENVIRONMENT_GROUP_ID'
const DEFAULT_BILLING_POLICY_ID_ENV = 'POWER_PLATFORM_ENV_REQUEST_DEFAULT_BILLING_POLICY_ID'
const DEFAULT_SECURITY_GROUP_ID_ENV = 'POWER_PLATFORM_ENV_REQUEST_DEFAULT_SECURITY_GROUP_ID'
const COPILOT_WORKFLOW_URL_ENV = 'POWER_PLATFORM_ENV_REQUEST_COPILOT_WORKFLOW_URL'
const COPILOT_AGENT_ID_ENV = 'POWER_PLATFORM_ENV_REQUEST_COPILOT_AGENT_ID'
const COPILOT_TIMEZONE_ENV = 'POWER_PLATFORM_ENV_REQUEST_COPILOT_TIMEZONE'
const COPILOT_MESSAGE_ENV = 'POWER_PLATFORM_ENV_REQUEST_COPILOT_MESSAGE'

const GUID_RE = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/

const BILLING_POLICY_BASE_URL = 'https://api.powerplatform.com/licensing/billingPolicies'
const BILLING_POLICY_API_VERSION = '2024-10-01'
const BILLING_POLICY_TIMEOUT_MS = 10_000

function isPaygEnvironmentType(value: unknown): boolean {
  return typeof value === 'string' && PAYG_ENVIRONMENT_TYPES.has(value as EnvironmentType)
}

function billingPolicyValidationError(message: string): NextResponse {
  return NextResponse.json(
    {
      error: 'ValidationError',
      message: 'One or more fields failed validation.',
      issues: { billingPolicyId: [message] },
    },
    { status: 400 },
  )
}

/**
 * The Logic App links the billing policy under its own tenant-admin identity,
 * so a requester-selected policy is checked with the requester's delegated
 * token first. The requester must be able to read the policy, and it must be
 * usable for the requested location. Returns a response to send when the
 * policy cannot be used, or `null` when it can.
 */
async function verifyRequestedBillingPolicy(policyId: string, location: string): Promise<NextResponse | null> {
  const token = await getPowerPlatformTokenForUser()
  const url = `${BILLING_POLICY_BASE_URL}/${encodeURIComponent(policyId)}?api-version=${BILLING_POLICY_API_VERSION}`
  const res = await fetch(url, {
    method: 'GET',
    headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
    redirect: 'error',
    cache: 'no-store',
    signal: AbortSignal.timeout(BILLING_POLICY_TIMEOUT_MS),
  })

  if (res.status === 403 || res.status === 404) {
    return billingPolicyValidationError(
      'The selected billing policy was not found, or your account does not have permission to view it.',
    )
  }
  if (!res.ok) {
    throw Object.assign(new Error(`Billing policy lookup returned ${res.status}`), { status: 502 })
  }

  const policy = parseBillingPolicy(await res.json().catch(() => null))
  if (!policy) {
    throw Object.assign(new Error('Billing policy lookup returned an unexpected response'), { status: 502 })
  }
  if (policy.id.toLowerCase() !== policyId.toLowerCase()) {
    return billingPolicyValidationError('The selected billing policy could not be verified.')
  }
  const reason = billingPolicyIneligibility(policy, location)
  return reason ? billingPolicyValidationError(BILLING_POLICY_INELIGIBILITY_MESSAGES[reason]) : null
}

// Connection errors raised before any request bytes are sent, so the Logic App
// cannot have started a run.
const UNDELIVERED_NETWORK_CODES = new Set([
  'ECONNREFUSED',
  'ENOTFOUND',
  'EAI_AGAIN',
  'ENETUNREACH',
  'EHOSTUNREACH',
  'UND_ERR_CONNECT_TIMEOUT',
])

function errorCode(err: unknown): string | undefined {
  const cause = err && typeof err === 'object' ? (err as { cause?: unknown }).cause : undefined
  for (const candidate of [cause, err]) {
    const code = candidate && typeof candidate === 'object' ? (candidate as { code?: unknown }).code : undefined
    if (typeof code === 'string') return code
  }
  return undefined
}

function isUndeliveredNetworkError(err: unknown): boolean {
  const code = errorCode(err)
  return code !== undefined && UNDELIVERED_NETWORK_CODES.has(code)
}

function isTimeoutError(err: unknown): boolean {
  return err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError')
}

function readGuidEnv(name: string): string | undefined {
  const value = process.env[name]?.trim()
  if (!value) return undefined
  if (!GUID_RE.test(value)) {
    console.warn(`[env-request] Ignoring ${name}: not a valid GUID`)
    return undefined
  }
  return value
}

function readCopilotWorkflowUrl(): string | undefined {
  const value = process.env[COPILOT_WORKFLOW_URL_ENV]?.trim()
  if (!value) return undefined

  try {
    const url = new URL(value)
    const host = url.hostname.toLowerCase()
    const isPowerPlatformWorkflow =
      url.protocol === 'https:'
      && (url.port === '' || url.port === '443')
      && host.endsWith('.environment.api.powerplatform.com')
      && url.pathname.startsWith('/powerautomate/automations/direct/workflows/')
    if (isPowerPlatformWorkflow) return url.toString()
  } catch {
    // Fall through to the shared warning below.
  }

  console.warn(`[env-request] Ignoring ${COPILOT_WORKFLOW_URL_ENV}: not a Power Platform direct workflow HTTPS URL`)
  return undefined
}

function buildCopilotStudioMessage(req: EnvironmentRequest, correlationId: string): string {
  const configured = process.env[COPILOT_MESSAGE_ENV]?.trim()
  if (configured) return configured

  const requester = req.requester.email
  const dataverse = req.provisionDataverse ? 'with Dataverse' : 'without Dataverse'
  const owner = req.ownerId ? ` Owner object ID: ${req.ownerId}.` : ''
  return [
    `New Power Platform environment request ${correlationId}.`,
    `Display name: ${req.displayName}.`,
    `Type: ${req.environmentType}.`,
    `Location: ${req.location}.`,
    `Requested by: ${requester}.`,
    `Provisioning: ${dataverse}.${owner}`,
  ].join(' ')
}

async function notifyCopilotStudioWorkflow(
  req: EnvironmentRequest,
  correlationId: string,
): Promise<{ status: 'skipped' | 'sent' | 'failed'; statusCode?: number; error?: string }> {
  const workflowUrl = readCopilotWorkflowUrl()
  if (!workflowUrl) return { status: 'skipped' }

  const agentId = process.env[COPILOT_AGENT_ID_ENV]?.trim()
  if (!agentId) {
    console.warn(`[env-request] Skipping Copilot Studio workflow: missing ${COPILOT_AGENT_ID_ENV}`, { correlationId })
    return { status: 'skipped', error: 'missing_agent_id' }
  }

  const controller = new AbortController()
  const timeoutId = setTimeout(() => controller.abort(), 10_000)
  try {
    const res = await fetch(workflowUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-correlation-id': correlationId,
      },
      body: JSON.stringify({
        'body/timezone': process.env[COPILOT_TIMEZONE_ENV]?.trim() || 'America/Chicago',
        'body/agentId': agentId,
        'body/message': buildCopilotStudioMessage(req, correlationId),
      }),
      redirect: 'error',
      signal: controller.signal,
    })

    if (!res.ok) {
      console.warn('[env-request] Copilot Studio workflow returned non-2xx', {
        correlationId,
        status: res.status,
      })
      return { status: 'failed', statusCode: res.status }
    }

    return { status: 'sent', statusCode: res.status }
  } catch (err) {
    const errorName = err instanceof Error ? err.name : 'unknown_error'
    console.warn('[env-request] Copilot Studio workflow call failed', { correlationId, errorName })
    return { status: 'failed', error: errorName }
  } finally {
    clearTimeout(timeoutId)
  }
}

/**
 * Only documented creation fields go to the provider. Legacy region/channel
 * hints and post-create settings remain in `request` for the approval workflow.
 * https://learn.microsoft.com/rest/api/power-platform/environmentmanagement/environment-provisioning/provision-new-environment
 */
function buildProvisioningPayload(req: EnvironmentRequest) {
  const dataverse = req.provisionDataverse ? req.dataverse : undefined
  return {
    displayName: req.displayName,
    environmentSku: req.environmentType,
    location: req.location,
    ...(req.description ? { description: req.description } : {}),
    ...(req.environmentGroupId ? { parentEnvironmentGroup: { id: req.environmentGroupId } } : {}),
    ...(req.billingPolicyId ? { billingPolicy: { id: req.billingPolicyId } } : {}),
    ...(req.ownerId ? { usedBy: { userId: req.ownerId, type: 'User' } } : {}),
    ...(dataverse ? {
      databaseType: 'CommonDataService',
      linkedEnvironmentMetadata: {
        baseLanguageCode: Number(dataverse.languageCode),
        currency: { code: dataverse.currencyCode },
        ...(dataverse.domain ? { domainName: dataverse.domain } : {}),
        ...(dataverse.securityGroupId ? { securityGroupId: dataverse.securityGroupId } : {}),
        ...(dataverse.templates?.length ? { templates: dataverse.templates } : {}),
      },
    } : {}),
  }
}

/**
 * Tells the request form which billing policy an empty selection resolves to,
 * so it can label that choice truthfully instead of implying a pay-as-you-go
 * default exists when the environment would draw on prepaid tenant capacity.
 */
export async function GET() {
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()

  return NextResponse.json(
    { tenantDefaultBillingPolicyId: readGuidEnv(DEFAULT_BILLING_POLICY_ID_ENV) ?? null },
    { headers: { 'Cache-Control': 'private, no-store' } },
  )
}

export async function POST(request: NextRequest) {
  // 1. Authentication first.
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()

  // 2. CSRF protection for mutations.
  const csrfResponse = requireCsrf(request)
  if (csrfResponse) return csrfResponse

  // 3. Environment creation is a privileged tenant write even though the Logic
  //    App performs the provisioning call, so it needs an authorization
  //    decision and not just a same-origin check.
  const denied = requirePermission(session, 'portal.write')
  if (denied) return denied

  // 3. Confirm the Logic App URL is configured before reading the body so
  //    misconfigured deployments fail fast and don't accept partial input.
  const logicAppUrl = process.env[LOGIC_APP_URL_ENV]
  if (!logicAppUrl || !/^https:\/\//i.test(logicAppUrl)) {
    return NextResponse.json(
      {
        error: 'NotConfigured',
        message: `Server is missing ${LOGIC_APP_URL_ENV}. Ask an administrator to configure the Logic App URL.`,
      },
      { status: 503 },
    )
  }

  // 4. Parse the body, then merge in server-controlled values (identity from
  //    the authenticated Entra session, tenant-wide policy IDs from env vars)
  //    BEFORE validation. This keeps the request form free of GUIDs and
  //    contact fields that the BFF can derive itself.
  let raw: unknown
  try {
    raw = await request.json()
  } catch {
    return NextResponse.json({ error: 'InvalidBody', message: 'Request body must be JSON.' }, { status: 400 })
  }

  const sessionUser = session.user as { name?: string | null; email?: string | null; id?: string } | undefined
  const requesterName = sessionUser?.name?.trim()
  const requesterEmail = sessionUser?.email?.trim()
  if (!requesterName || !requesterEmail) {
    return NextResponse.json(
      {
        error: 'IdentityMissing',
        message:
          'Your account is missing a name or email in Entra ID. Ask an administrator to populate your profile before requesting an environment.',
      },
      { status: 400 },
    )
  }

  const defaultEnvironmentGroupId = readGuidEnv(DEFAULT_ENV_GROUP_ID_ENV)
  const defaultBillingPolicyId = readGuidEnv(DEFAULT_BILLING_POLICY_ID_ENV)
  const defaultSecurityGroupId = readGuidEnv(DEFAULT_SECURITY_GROUP_ID_ENV)

  const rawObj = (raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {})
  const incomingRequester = (rawObj.requester && typeof rawObj.requester === 'object'
    ? (rawObj.requester as Record<string, unknown>)
    : {})
  const incomingDataverse = (rawObj.dataverse && typeof rawObj.dataverse === 'object'
    ? (rawObj.dataverse as Record<string, unknown>)
    : undefined)

  const clientSuppliedBillingPolicy = Boolean(rawObj.billingPolicyId)
  // The tenant default applies only where pay-as-you-go is supported, so a
  // configured default does not break Trial and Developer requests.
  const injectedBillingPolicyId = !clientSuppliedBillingPolicy && isPaygEnvironmentType(rawObj.environmentType)
    ? defaultBillingPolicyId
    : undefined

  const merged: Record<string, unknown> = {
    ...rawObj,
    // Identity is server-controlled — the client cannot override it.
    requester: {
      ...incomingRequester,
      name: requesterName,
      email: requesterEmail,
    },
    // Inject tenant defaults when the client did not supply a value.
    environmentGroupId: rawObj.environmentGroupId || defaultEnvironmentGroupId,
    billingPolicyId: rawObj.billingPolicyId || injectedBillingPolicyId,
  }
  if (incomingDataverse) {
    merged.dataverse = {
      ...incomingDataverse,
      securityGroupId: incomingDataverse.securityGroupId || defaultSecurityGroupId,
    }
  } else if (rawObj.provisionDataverse && defaultSecurityGroupId) {
    merged.dataverse = { securityGroupId: defaultSecurityGroupId }
  }

  const parsed = EnvironmentRequestSchema.safeParse(merged)
  if (!parsed.success) {
    return NextResponse.json(
      {
        error: 'ValidationError',
        message: 'One or more fields failed validation.',
        issues: parsed.error.flatten().fieldErrors,
      },
      { status: 400 },
    )
  }

  // 5. A requester-selected billing policy must be verified before the Logic
  //    App links it, even when it matches the configured default. Only the
  //    default injected server-side is trusted as administrator input.
  const billingPolicyId = parsed.data.billingPolicyId || undefined
  const billingPolicySource = !billingPolicyId
    ? 'none'
    : clientSuppliedBillingPolicy ? 'requester' : 'tenant_default'
  if (billingPolicyId && billingPolicySource === 'requester') {
    try {
      const rejected = await verifyRequestedBillingPolicy(billingPolicyId, parsed.data.location)
      if (rejected) return rejected
    } catch (err) {
      return toClientError(err, {
        fallback: 'Could not verify the selected billing policy. Try again, or choose the tenant default.',
        status: 502,
        logPrefix: 'env-request',
      })
    }
  }

  // 6. Build the Logic App payload. We embed requester identity from the
  //    authenticated session rather than trusting the body so the Logic App
  //    can audit who triggered the request. The Logic App's provisioning HTTP
  //    action should use `@triggerBody()?['provisioningPayload']` as its body.
  //    `request` is kept for auditing / notifications.
  const correlationId = crypto.randomUUID()
  const provisioningPayload = buildProvisioningPayload(parsed.data)
  const payload = {
    correlationId,
    submittedAt: new Date().toISOString(),
    submittedBy: {
      name: session.user?.name ?? null,
      email: session.user?.email ?? null,
      id: (session.user as { id?: string } | undefined)?.id ?? null,
    },
    request: parsed.data,
    provisioningPayload,
  }

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'x-correlation-id': correlationId,
  }
  const sharedHeaderName = process.env[LOGIC_APP_HEADER_NAME_ENV]
  const sharedHeaderValue = process.env[LOGIC_APP_HEADER_VALUE_ENV]
  if (sharedHeaderName && sharedHeaderValue) {
    headers[sharedHeaderName] = sharedHeaderValue
  }

  // 7. Forward to the Logic App exactly once. Its HTTP trigger starts a run as
  //    soon as the request arrives, and the run waits for approval before it
  //    responds, so a timeout, dropped connection, 504, or `NoResponse` does
  //    not mean the request failed. Resending would start a second approval
  //    and possibly a second environment, so those outcomes are reported as
  //    unknown instead of retried. Only errors raised before the request left
  //    this server are reported as undelivered.
  const LOGIC_APP_TIMEOUT_MS = 30_000

  const auditBase = {
    request,
    session,
    operation: 'power_platform.environment.request_create',
    service: 'power-platform' as const,
    targetType: 'environment-request',
    targetId: correlationId,
  }
  // The request body is provisioning input, so record the security-relevant
  // enums and the fields supplied rather than free-text names and descriptions.
  const auditDetails = {
    correlationId,
    environmentType: parsed.data.environmentType,
    azureRegion: parsed.data.azureRegion ?? null,
    billingPolicyId: billingPolicyId ?? null,
    billingPolicySource,
    changedFields: Object.keys(parsed.data as Record<string, unknown>),
  }

  const outcomeUnknown = async (reason: string, upstreamStatus?: number) => {
    console.warn('[env-request] Logic App outcome unknown', { correlationId, reason, upstreamStatus })
    await logSensitiveActionFailure({
      ...auditBase,
      error: new Error(`Logic App outcome unknown: ${reason}`),
      details: { ...auditDetails, indeterminate: true, timedOut: reason === 'timeout', upstreamStatus },
    })
    return NextResponse.json(
      {
        error: 'OutcomeUnknown',
        message:
          'The request was sent to the approval workflow, which did not confirm the outcome in time. It may be waiting for approval. Do not submit it again; check the approval request or the environments list first.',
        correlationId,
      },
      { status: 504 },
    )
  }

  let upstreamRes: Response
  try {
    upstreamRes = await fetch(logicAppUrl, {
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
      redirect: 'error',
      signal: AbortSignal.timeout(LOGIC_APP_TIMEOUT_MS),
    })
  } catch (err) {
    if (!isUndeliveredNetworkError(err)) {
      return outcomeUnknown(isTimeoutError(err) ? 'timeout' : 'connection_lost')
    }
    console.error('[env-request] Logic App was not reached', { correlationId, err })
    await logSensitiveActionFailure({ ...auditBase, error: err, details: auditDetails })
    return NextResponse.json(
      {
        error: 'UpstreamUnavailable',
        message: 'Could not reach the environment-request Logic App, so the request was not sent. Please try again shortly.',
        correlationId,
      },
      { status: 502 },
    )
  }

  let upstreamBody: unknown = null
  try {
    const ct = upstreamRes.headers.get('content-type') || ''
    if (ct.includes('application/json')) upstreamBody = await upstreamRes.json()
    else upstreamBody = { text: (await upstreamRes.text()).slice(0, 500) }
  } catch {
    upstreamBody = null
  }

  // Logic Apps returns 504 when the run outlives the synchronous response
  // window and 502 `NoResponse` when the run ends without a Response action;
  // in both cases the run executed and may have created the environment.
  const bodyObj = upstreamBody && typeof upstreamBody === 'object' ? (upstreamBody as Record<string, unknown>) : null
  const errObj = bodyObj && typeof bodyObj.error === 'object' && bodyObj.error
    ? (bodyObj.error as Record<string, unknown>)
    : null
  if (!upstreamRes.ok && (upstreamRes.status === 504 || errObj?.code === 'NoResponse')) {
    return outcomeUnknown('no_response', upstreamRes.status)
  }

  // 7. Pass the Logic App's status through with a sanitised body so we don't
  //    accidentally leak internal Logic App diagnostics. The Logic App should
  //    return JSON like `{ "status": "queued", "trackingId": "..." }`.

  if (!upstreamRes.ok) {
    // Log the upstream failure so an admin can correlate the user-visible
    // error with what the Logic App actually said. The details are also
    // passed through to the client so the form can surface them.
    console.error('[env-request] Logic App returned non-2xx', {
      correlationId,
      status: upstreamRes.status,
      details: upstreamBody,
    })
    await logSensitiveActionFailure({
      ...auditBase,
      error: new Error(`Logic App returned ${upstreamRes.status}`),
      details: { ...auditDetails, upstreamStatus: upstreamRes.status },
    })
    return NextResponse.json(
      {
        error: 'UpstreamError',
        message: 'The Logic App rejected the request.',
        correlationId,
        status: upstreamRes.status,
        details: upstreamBody,
      },
      { status: 502 },
    )
  }

  const copilotStudio = await notifyCopilotStudioWorkflow(parsed.data, correlationId)

  await logSensitiveActionSuccess({
    ...auditBase,
    details: {
      ...auditDetails,
      copilotStudioStatus: copilotStudio.status,
      copilotStudioStatusCode: copilotStudio.statusCode ?? null,
    },
  })

  return NextResponse.json(
    {
      status: 'submitted',
      message: 'Your environment request has been queued for processing.',
      correlationId,
      upstream: upstreamBody,
      copilotStudio,
    },
    { status: 202 },
  )
}
