/**
 * Copilot Studio external threat detection (real-time protection) settings that
 * live on the BAP admin environment resource as
 * `properties.copilotSecurityWebhookSettings`.
 *
 * Shared by the single-environment route
 * (`/api/power-platform/environments/[environmentId]/threat-detection`) and the
 * bulk route (`/api/power-platform/environments/threat-detection/bulk`) so the
 * URL shape, api-version and payload projection cannot drift apart.
 *
 * Docs (portal flow, Entra app + federated identity credential prerequisites):
 *   https://learn.microsoft.com/microsoft-copilot-studio/external-security-provider
 */

import 'server-only'

import { getBapTokenForUser } from '@/lib/graphClient'
import { logger } from '@/lib/logger'

const BAP_BASE = 'https://api.bap.microsoft.com'

// The security webhook block is only served and accepted on this api-version.
// Do not "upgrade" this constant to match the rest of the environments routes.
export const THREAT_DETECTION_API_VERSION = '2020-06-01'

export const THREAT_DETECTION_UPSTREAM =
  'Power Platform BAP /providers/Microsoft.BusinessAppPlatform/scopes/admin/environments/{environmentId}'

/**
 * Microsoft Defender's hosted protection endpoint for Copilot Studio agents.
 * Used as the default when an admin enables Defender protection in bulk; the
 * value stays editable because Defender surfaces the authoritative URL under
 * Settings → Security for AI in the Defender portal, and other providers use
 * their own endpoint entirely.
 */
export const DEFENDER_SECURITY_WEBHOOK_ENDPOINT =
  'https://mcsaiagents.security.core.microsoft/v1/protection'

/** Upper bound on environments per bulk request, mirroring the credits bulk route. */
export const MAX_BULK_THREAT_DETECTION_ENVIRONMENTS = 25

/** How many BAP calls the bulk fan-out runs at once. */
const BULK_CONCURRENCY = 4

export type ThreatDetectionSettings = {
  enabled: boolean
  appId: string
  endpoint: string
  failClose: boolean
}

export type RawSecurityWebhookSettings = {
  enableSecurityWebhook?: unknown
  securityWebhookAppId?: unknown
  securityWebhookEndpoint?: unknown
  securityWebhookIsFailClose?: unknown
}

export type BulkThreatDetectionResult = {
  environmentId: string
  status: 'success' | 'error'
  settings?: ThreatDetectionSettings
  /**
   * Upstream failure reason. The BAP API validates the Entra app, its federated
   * identity credential and the provider endpoint and explains which one is
   * wrong, so this describes the admin's own configuration rather than portal
   * internals — it is safe, and necessary, to surface.
   */
  error?: string
  upstreamStatus?: number
}

export function threatDetectionEnvironmentUrl(environmentId: string): string {
  return `${BAP_BASE}/providers/Microsoft.BusinessAppPlatform/scopes/admin/environments/${encodeURIComponent(
    environmentId
  )}?api-version=${THREAT_DETECTION_API_VERSION}`
}

/** Normalize the loosely typed upstream block into the portal's own shape. */
export function projectThreatDetectionSettings(
  raw: RawSecurityWebhookSettings | null | undefined
): ThreatDetectionSettings {
  return {
    enabled: typeof raw?.enableSecurityWebhook === 'boolean' ? raw.enableSecurityWebhook : false,
    appId: typeof raw?.securityWebhookAppId === 'string' ? raw.securityWebhookAppId : '',
    endpoint: typeof raw?.securityWebhookEndpoint === 'string' ? raw.securityWebhookEndpoint : '',
    failClose:
      typeof raw?.securityWebhookIsFailClose === 'boolean' ? raw.securityWebhookIsFailClose : false,
  }
}

/** Build the upstream `copilotSecurityWebhookSettings` block from portal input. */
export function buildSecurityWebhookPayload(settings: {
  enabled: boolean
  appId?: string
  endpoint?: string
  failClose?: boolean
}) {
  // Disabling clears the provider binding so a later re-enable cannot silently
  // reuse a stale app registration or endpoint.
  if (!settings.enabled) {
    return {
      enableSecurityWebhook: false,
      securityWebhookAppId: '',
      securityWebhookEndpoint: '',
      securityWebhookIsFailClose: false,
    }
  }

  return {
    enableSecurityWebhook: true,
    securityWebhookAppId: settings.appId ?? '',
    securityWebhookEndpoint: settings.endpoint ?? '',
    securityWebhookIsFailClose: settings.failClose ?? false,
  }
}

async function readOne(token: string, environmentId: string): Promise<BulkThreatDetectionResult> {
  const response = await fetch(threatDetectionEnvironmentUrl(environmentId), {
    method: 'GET',
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'application/json',
      'x-ms-client-request-id': crypto.randomUUID(),
    },
    cache: 'no-store',
  })

  if (!response.ok) {
    const text = await response.text()
    logger.warn(
      '[Threat Detection] bulk GET upstream returned %d: %s',
      response.status,
      text.slice(0, 500)
    )
    return {
      environmentId,
      status: 'error',
      upstreamStatus: response.status,
      error: text.slice(0, 500) || `Upstream returned ${response.status}`,
    }
  }

  const json = (await response.json().catch(() => null)) as {
    properties?: { copilotSecurityWebhookSettings?: RawSecurityWebhookSettings }
  } | null

  // An unreadable body must not be shown as "not protected".
  if (typeof json !== 'object' || json === null || typeof json.properties !== 'object' || json.properties === null) {
    return {
      environmentId,
      status: 'error',
      upstreamStatus: response.status,
      error: 'Power Platform returned an unreadable response for this environment.',
    }
  }

  return {
    environmentId,
    status: 'success',
    settings: projectThreatDetectionSettings(json.properties.copilotSecurityWebhookSettings),
  }
}

async function writeOne(
  token: string,
  environmentId: string,
  payload: ReturnType<typeof buildSecurityWebhookPayload>
): Promise<BulkThreatDetectionResult> {
  const response = await fetch(threatDetectionEnvironmentUrl(environmentId), {
    method: 'PATCH',
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'application/json',
      'Content-Type': 'application/json',
      'x-ms-client-request-id': crypto.randomUUID(),
    },
    body: JSON.stringify({ properties: { copilotSecurityWebhookSettings: payload } }),
  })

  const text = await response.text()

  if (!response.ok) {
    logger.warn(
      '[Threat Detection] bulk PATCH upstream returned %d: %s',
      response.status,
      text.slice(0, 500)
    )
    return {
      environmentId,
      status: 'error',
      upstreamStatus: response.status,
      error: text.slice(0, 500) || `Upstream returned ${response.status}`,
    }
  }

  return {
    environmentId,
    status: 'success',
    settings: projectThreatDetectionSettings(payload),
  }
}

/**
 * Run `worker` over every environment with bounded concurrency, preserving the
 * caller's ordering. One environment failing never aborts the rest of the batch
 * — every outcome is reported so the admin can retry only what failed.
 */
async function mapWithConcurrency(
  environmentIds: string[],
  worker: (environmentId: string) => Promise<BulkThreatDetectionResult>
): Promise<BulkThreatDetectionResult[]> {
  const results = new Array<BulkThreatDetectionResult>(environmentIds.length)
  let cursor = 0

  const runners = Array.from({ length: Math.min(BULK_CONCURRENCY, environmentIds.length) }, () =>
    (async () => {
      for (;;) {
        const index = cursor
        cursor += 1
        if (index >= environmentIds.length) return

        const environmentId = environmentIds[index]
        try {
          results[index] = await worker(environmentId)
        } catch (error) {
          logger.warn(
            '[Threat Detection] bulk operation threw for one environment: %s',
            error instanceof Error ? error.message : String(error)
          )
          results[index] = {
            environmentId,
            status: 'error',
            error: 'Request to Power Platform failed',
          }
        }
      }
    })()
  )

  await Promise.all(runners)
  return results
}

/** Read the current threat detection settings for many environments. */
export async function readThreatDetectionBulk(
  environmentIds: string[]
): Promise<BulkThreatDetectionResult[]> {
  const token = await getBapTokenForUser()
  return mapWithConcurrency(environmentIds, (environmentId) => readOne(token, environmentId))
}

/** Apply the same threat detection settings to many environments. */
export async function setThreatDetectionBulk(
  environmentIds: string[],
  settings: { enabled: boolean; appId?: string; endpoint?: string; failClose?: boolean }
): Promise<BulkThreatDetectionResult[]> {
  const token = await getBapTokenForUser()
  const payload = buildSecurityWebhookPayload(settings)
  return mapWithConcurrency(environmentIds, (environmentId) =>
    writeOne(token, environmentId, payload)
  )
}
