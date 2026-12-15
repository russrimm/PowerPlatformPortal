import type { PowerPlatformEnvironmentsFailure } from '@/lib/dal/power-platform-environments'

export interface DataverseEnvironmentOption {
  id: string
  name: string
  displayName: string
  instanceUrl: string
}

export interface DataverseEnvironmentOptions {
  options: DataverseEnvironmentOption[]
  /** Environments Power Platform returned that have no linked Dataverse database. */
  withoutDataverse: number
  /** Everything Power Platform returned, with or without Dataverse. */
  total: number
}

/** Convert a maker/admin `crm` instance URL to its `api.crm` Web API host. */
export function toDataverseApiUrl(instanceUrl: string): string {
  const cleaned = instanceUrl.replace(/\/+$/, '')
  if (/\.api\.crm\d*\.dynamics\.com/i.test(cleaned)) return cleaned
  return cleaned.replace(/\.crm(\d*)\.dynamics\.com/i, '.api.crm$1.dynamics.com')
}

interface RawEnvironment {
  id?: unknown
  name?: unknown
  properties?: {
    displayName?: unknown
    linkedEnvironmentMetadata?: { instanceApiUrl?: unknown; instanceUrl?: unknown } | null
  } | null
}

const nonEmpty = (value: unknown): value is string => typeof value === 'string' && value.trim() !== ''

/**
 * An environment has Dataverse when Power Platform reports a linked database
 * (`properties.linkedEnvironmentMetadata` with an instance URL).
 */
export function toDataverseEnvironmentOptions(raw: readonly unknown[]): DataverseEnvironmentOptions {
  const options: DataverseEnvironmentOption[] = []
  for (const entry of raw) {
    const env = (entry ?? {}) as RawEnvironment
    const linked = env.properties?.linkedEnvironmentMetadata
    const instanceUrl = nonEmpty(linked?.instanceApiUrl) ? linked.instanceApiUrl : linked?.instanceUrl
    if (!nonEmpty(env.id) || !nonEmpty(env.name) || !nonEmpty(instanceUrl)) continue
    options.push({
      id: env.id,
      name: env.name,
      displayName: nonEmpty(env.properties?.displayName) ? env.properties.displayName : env.name,
      instanceUrl: toDataverseApiUrl(instanceUrl),
    })
  }
  options.sort((a, b) => a.displayName.localeCompare(b.displayName))
  return { options, withoutDataverse: raw.length - options.length, total: raw.length }
}

/** Fixed, client-safe copy for each failure category. */
export const ENVIRONMENT_LOAD_FAILURE_MESSAGES: Record<PowerPlatformEnvironmentsFailure, { title: string; detail: string }> = {
  reauth: {
    title: 'Sign-in could not be confirmed',
    detail: 'Your session expired or Power Platform could not be reached on your behalf. Sign in again, then try again.',
  },
  consent: {
    title: 'Power Platform consent is required',
    detail: 'The portal has not been approved to read Power Platform environments for your account. A tenant administrator must grant delegated consent for the Power Platform API; then sign in again.',
  },
  permission: {
    title: 'Power Platform denied access',
    detail: 'Your account is not allowed to list environments. It needs a Power Platform administrator role (for example Power Platform Administrator or Dynamics 365 Administrator).',
  },
  throttled: {
    title: 'Power Platform is rate limiting requests',
    detail: 'Wait a moment, then try again.',
  },
  unavailable: {
    title: 'Environments could not be loaded',
    detail: 'Power Platform did not return the environment list. This is not an empty result. Try again.',
  },
}
