import 'server-only'

import { getCopilotStudioEnvInfo, getCopilotStudioPvaToken } from '@/lib/copilotStudioAppInsights'
import { logger } from '@/lib/logger'

/**
 * Per-agent Copilot Credit consumption, read from the Copilot Studio regional
 * gateway.
 *
 * This is the exact call the Copilot Studio maker portal issues to render the
 * "Copilot credits consumed" figure on an agent's Analytics → Billing view:
 *
 *   GET {pvaGateway}/api/botmanagement/v1
 *       /environments/{environmentId}/bots/{botId}/analytics/billing/summary
 *       ?utcStartTime=…&utcEndTime=…&botCreateDate=…
 *
 * ⚠️ Undocumented. There is no Microsoft Learn reference for
 * `analytics/billing/summary`; the shape below was derived from a captured
 * maker-portal session. Treat the numbers as directional and expect the
 * response to change without notice — every field is parsed defensively and a
 * missing field degrades to `null` rather than throwing.
 *
 * This complements, rather than replaces, the documented allocation reads in
 * `copilotCreditAllocations.ts`: allocations report what an environment is
 * *entitled* to, this reports what a single agent actually *consumed*.
 *
 * Host resolution and the token audience are deliberately shared with
 * `copilotStudioAppInsights.ts`, which already calls this same
 * `/api/botmanagement/` surface:
 *
 * - The gateway host is per-environment and comes from the BAP environment's
 *   `runtimeEndpoints['microsoft.PowerVirtualAgents']`. It must never be
 *   hardcoded — two environments in the same tenant resolve to different
 *   regional gateways.
 * - The token audience is the Power Virtual Agents app, not
 *   `api.powerplatform.com`. See `getPvaDelegatedToken` in `ppToken.ts`.
 * - The gateway routes by tenant via the `x-cci-tenantid` header.
 */

const BILLING_API_VERSION = 'v1'

/** Credits consumed on a single day. */
export interface AgentCreditConsumptionPoint {
  timestamp: string
  value: number
}

/** Credits attributed to a named agent feature. */
export interface AgentCreditFeatureBreakdown {
  label: string
  count: number
}

/**
 * The agent's own credit cap, as enforced by the per-agent threshold write in
 * `copilotCreditGovernance.ts`. `status` is `'NoLimit'` when no cap is set.
 */
export interface AgentCreditLimitDetails {
  limit: number | null
  usage: number | null
  status: string | null
  agentStoppedByTenant: boolean | null
  agentStoppedByLimit: boolean | null
}

export interface AgentCreditConsumption {
  environmentId: string
  botId: string
  /** Window actually requested, echoed back so the client can label the figure. */
  startTime: string
  endTime: string
  /** Total credits consumed in the window. `null` when upstream omits it. */
  totalCredits: number | null
  /** Daily series. Empty when upstream omits it. */
  overTime: AgentCreditConsumptionPoint[]
  breakdownByFeature: AgentCreditFeatureBreakdown[]
  limitDetails: AgentCreditLimitDetails | null
}

export class CopilotStudioBillingError extends Error {
  readonly status: number

  constructor(status: number, message: string) {
    super(message)
    this.name = 'CopilotStudioBillingError'
    this.status = status
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function toFiniteNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

function toBoolOrNull(value: unknown): boolean | null {
  return typeof value === 'boolean' ? value : null
}

function toStringOrNull(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value : null
}

/** Upstream wraps scalars as `{ value: n }`; tolerate a bare number too. */
function unwrapValue(value: unknown): number | null {
  if (isRecord(value)) return toFiniteNumber(value.value)
  return toFiniteNumber(value)
}

/** Upstream wraps collections as `{ data: [...] }`; tolerate a bare array too. */
function unwrapData(value: unknown): unknown[] {
  if (value === undefined || value === null) return []
  if (Array.isArray(value)) return value
  if (isRecord(value) && Array.isArray(value.data)) return value.data
  throw new CopilotStudioBillingError(502, 'Invalid Copilot Studio credit breakdown response')
}

function parseLimitDetails(value: unknown): AgentCreditLimitDetails | null {
  if (!isRecord(value)) return null
  return {
    limit: unwrapValue(value.limit),
    usage: unwrapValue(value.usage),
    status: toStringOrNull(value.status),
    agentStoppedByTenant: toBoolOrNull(value.agentStoppedByTenant),
    agentStoppedByLimit: toBoolOrNull(value.agentStoppedByLimit),
  }
}

export interface AgentCreditConsumptionWindow {
  /** Inclusive ISO-8601 start of the reporting window. */
  startTime: string
  /** Exclusive ISO-8601 end of the reporting window. */
  endTime: string
  /**
   * The agent's `createdon` timestamp. The maker portal always sends it and the
   * gateway uses it to clamp the series to the agent's lifetime, so pass it
   * whenever the caller has it.
   */
  botCreateDate?: string
}

/**
 * Read one agent's Copilot Credit consumption for a time window.
 *
 * Not cached: the caller controls the window, and consumption is the number an
 * operator refreshes to watch a runaway agent. Caching it would defeat that.
 * The environment lookup underneath is cached for 10 minutes already.
 */
export async function getAgentCreditConsumption(
  environmentId: string,
  botId: string,
  window: AgentCreditConsumptionWindow
): Promise<AgentCreditConsumption> {
  const { pvaHost, tenantId } = await getCopilotStudioEnvInfo(environmentId)
  const token = await getCopilotStudioPvaToken()

  const query = new URLSearchParams({
    utcStartTime: window.startTime,
    utcEndTime: window.endTime,
  })
  if (window.botCreateDate) query.set('botCreateDate', window.botCreateDate)

  const url =
    `https://${pvaHost}/api/botmanagement/${BILLING_API_VERSION}` +
    `/environments/${encodeURIComponent(environmentId)}` +
    `/bots/${encodeURIComponent(botId)}/analytics/billing/summary?${query.toString()}`

  logger.debug(
    '[Copilot Agent Billing] Reading consumption for bot %s in environment %s',
    botId,
    environmentId
  )

  const response = await fetch(url, {
    cache: 'no-store',
    redirect: 'error',
    signal: AbortSignal.timeout(30_000),
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'application/json',
      // The regional gateway routes by tenant via the CCI header, the same way
      // the Application Insights configuration read does.
      'x-cci-tenantid': tenantId,
    },
  })

  if (!response.ok) {
    // Body is read for the server-side log only; it never reaches the client.
    await response.body?.cancel()
    logger.warn(
      '[Copilot Agent Billing] Gateway returned HTTP %d for bot %s',
      response.status,
      botId
    )
    throw new CopilotStudioBillingError(
      response.status,
      `Copilot Studio billing summary returned HTTP ${response.status}`
    )
  }

  let body: unknown
  try { body = await response.json() } catch {
    throw new CopilotStudioBillingError(502, 'Invalid Copilot Studio billing response')
  }
  const messages = isRecord(body) && isRecord(body.messages) ? body.messages : null
  if (!messages) throw new CopilotStudioBillingError(502, 'Missing Copilot Studio billing response')

  const overTime = unwrapData(messages.overTime).map(point => {
    if (!isRecord(point) || !toStringOrNull(point.timestamp) || toFiniteNumber(point.value) === null) {
      throw new CopilotStudioBillingError(502, 'Invalid Copilot Studio daily credit quantity')
    }
    return { timestamp: String(point.timestamp), value: Number(point.value) }
  })
  const breakdownByFeature = unwrapData(messages.breakdownByFeature).map(entry => {
    if (!isRecord(entry) || toFiniteNumber(entry.count) === null) {
      throw new CopilotStudioBillingError(502, 'Invalid Copilot Studio feature credit quantity')
    }
    return { label: toStringOrNull(entry.label) ?? 'Unknown', count: Number(entry.count) }
  })

  return {
    environmentId,
    botId,
    startTime: window.startTime,
    endTime: window.endTime,
    totalCredits: messages ? unwrapValue(messages.total) : null,
    overTime,
    breakdownByFeature,
    limitDetails: messages ? parseLimitDetails(messages.limitDetails) : null,
  }
}
