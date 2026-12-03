import 'server-only'

import { DelegatedAuthRequiredError, isDelegatedAuthRequiredError } from '@/lib/auth/errors'

/**
 * Client-safe consent text for the Environment telemetry reads. Each message
 * names the missing delegated permission and stays under 300 characters, because
 * `describeClientApiError` drops longer details and shows a generic message.
 */
export const CONSENT_DETAIL = {
  logAnalytics:
    'Azure Monitor Logs consent is missing. An administrator must grant this app the Log Analytics API delegated ' +
    'permission Data.Read (https://api.loganalytics.io). See docs/power-platform-api-permissions.md.',
  arm:
    'Azure Resource Manager consent is missing. An administrator must grant this app the Azure Service Management ' +
    'delegated permission user_impersonation. See docs/power-platform-api-permissions.md.',
  powerApps:
    'PowerApps Service consent is missing. An administrator must grant this app the PowerApps Service delegated ' +
    'permission user_impersonation so environments can be listed. See docs/power-platform-api-permissions.md.',
  flows:
    'Power Automate consent is missing. An administrator must grant this app the Microsoft Flow Service delegated ' +
    'permission Flows.Read.All so flow names can be read. See docs/power-platform-api-permissions.md.',
  powerPlatformApi:
    'Power Platform API consent is missing. An administrator must grant this app the Power Platform API delegated ' +
    'permission ResourceQuery.Resources.Read so agents can be listed. See docs/power-platform-api-permissions.md.',
  pva:
    'Copilot Studio (Power Virtual Agents) consent is missing. An administrator must grant this app delegated access ' +
    'to that API so the Application Insights setting of each agent can be read. See docs/power-platform-api-permissions.md.',
} as const

export type ConsentDetailKey = keyof typeof CONSENT_DETAIL

/** Adds vetted client text to a consent failure that has none, so the browser can name the missing grant. */
export async function withConsentDetail<T>(detail: ConsentDetailKey, operation: () => Promise<T>): Promise<T> {
  try {
    return await operation()
  } catch (error) {
    throw withConsentDetailOnError(detail, error)
  }
}

/** The same decoration for an error already in hand; returns non-consent errors unchanged. */
export function withConsentDetailOnError(detail: ConsentDetailKey, error: unknown): unknown {
  if (isDelegatedAuthRequiredError(error) && error.consentRequired && !error.clientDetail) {
    return new DelegatedAuthRequiredError('consent_required', error.message, error.requiredScopes, CONSENT_DETAIL[detail])
  }
  return error
}
