import { PURVIEW_TENANT_HOST, type PurviewAccountRef } from './types'

/**
 * Input validation for everything the browser can influence. The account is the
 * only value that becomes part of an outbound host name, so it is reduced to a
 * strict allowlist and the URL is always rebuilt server-side; a user-supplied
 * URL is never fetched.
 */

const ACCOUNT_NAME = /^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/
const ACCOUNT_HOST_SUFFIX = '.purview.azure.com'
const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const SAFE_TOKEN = /^[A-Za-z0-9_.-]{1,80}$/

export function isGuid(value: unknown): value is string {
  return typeof value === 'string' && GUID.test(value)
}

/** Purview account names are 3-63 characters of lowercase letters, digits, and hyphens. */
export function isPurviewAccountName(value: unknown): boolean {
  return typeof value === 'string' && ACCOUNT_NAME.test(value)
}

/** The only hosts a Purview data-plane request may target. */
export function isAllowedPurviewHost(host: unknown): boolean {
  if (typeof host !== 'string') return false
  if (host === PURVIEW_TENANT_HOST) return true
  return host.endsWith(ACCOUNT_HOST_SUFFIX) && isPurviewAccountName(host.slice(0, -ACCOUNT_HOST_SUFFIX.length))
}

export interface AccountTarget {
  key: string
  kind: 'tenant' | 'account'
  name: string
  host: string
}

export const TENANT_TARGET: AccountTarget = {
  key: 'tenant',
  kind: 'tenant',
  name: 'Tenant endpoint',
  host: PURVIEW_TENANT_HOST,
}

/**
 * Resolves the `account` key the browser sends back: `tenant`, or a classic
 * account host name. Anything else is rejected.
 */
export function parseAccountKey(value: unknown): AccountTarget | null {
  if (typeof value !== 'string') return null
  const key = value.trim().toLowerCase()
  if (key === 'tenant' || key === PURVIEW_TENANT_HOST) return TENANT_TARGET
  if (!isAllowedPurviewHost(key)) return null
  return { key, kind: 'account', name: key.slice(0, -ACCOUNT_HOST_SUFFIX.length), host: key }
}

/**
 * Accepts what a person might paste when pointing the portal at an account: a
 * bare account name, a host name, or an https URL on an allowed host. Ports,
 * credentials, query strings, and any other host are rejected.
 */
export function parseAccountInput(input: unknown): AccountTarget | null {
  if (typeof input !== 'string') return null
  const text = input.trim().toLowerCase()
  if (!text || text.length > 300) return null

  if (isPurviewAccountName(text)) return parseAccountKey(`${text}${ACCOUNT_HOST_SUFFIX}`)
  if (isAllowedPurviewHost(text)) return parseAccountKey(text)

  if (!text.startsWith('https://')) return null
  let url: URL
  try {
    url = new URL(text)
  } catch {
    return null
  }
  if (url.protocol !== 'https:' || url.username || url.password || url.port || url.search || url.hash) return null
  return parseAccountKey(url.hostname)
}

export function toAccountRef(target: AccountTarget, source: PurviewAccountRef['source']): PurviewAccountRef {
  return {
    key: target.key,
    kind: target.kind,
    name: target.name,
    host: target.host,
    source,
    location: null,
    sku: null,
    provisioningState: null,
    publicNetworkAccess: null,
    privateEndpoints: null,
  }
}

/** A short Purview error code safe to log and show; anything else is dropped. */
export function safeErrorCode(value: unknown): string | null {
  return typeof value === 'string' && SAFE_TOKEN.test(value) ? value : null
}

function hasControlCharacter(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index)
    if (code < 32 || code === 127) return true
  }
  return false
}

/**
 * Free text from Purview, reduced to one printable line: control characters and
 * markup are removed, whitespace collapses, and the result is truncated.
 */
export function cleanText(value: unknown, max = 200): string | null {
  if (typeof value !== 'string') return null
  let text = ''
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index)
    text += code < 32 || code === 127 ? ' ' : value[index]
  }
  text = text.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim()
  if (!text) return null
  return text.length > max ? `${text.slice(0, max - 1)}…` : text
}

/** Search keywords and other short strings the browser submits. */
export function isPlainQuery(value: unknown, max: number): boolean {
  return typeof value === 'string' && value.length <= max && !hasControlCharacter(value)
}

const FILTER_VALUE = /^[A-Za-z0-9_.: -]{1,160}$/

export function isFilterValue(value: unknown): boolean {
  return typeof value === 'string' && FILTER_VALUE.test(value)
}

const SKIP_TOKEN = /^[A-Za-z0-9_=+/.%~-]{1,2000}$/

/** Continuation token from an upstream `nextLink`; the link itself is never followed. */
export function skipTokenFromLink(link: unknown): string | null {
  if (typeof link !== 'string' || !link) return null
  try {
    const token = new URL(link, 'https://placeholder.invalid').searchParams.get('$skipToken')
    return token && SKIP_TOKEN.test(token) ? token : null
  } catch {
    return null
  }
}

/** Names of types the Data Map defines for Dataverse, Power BI, and Fabric. */
const POWER_PLATFORM_TYPE = /^(?:dataverse|powerbi|power bi|fabric|trident)(?:[_\s]|$)/i

export function isPowerPlatformRelatedType(value: unknown): boolean {
  return typeof value === 'string' && POWER_PLATFORM_TYPE.test(value.trim())
}

/** Scanning data source kinds that cover Dataverse, Power BI, and Fabric (Trident is the legacy Fabric name). */
export const POWER_PLATFORM_SOURCE_KINDS: Readonly<Record<string, string>> = {
  Dataverse: 'Dataverse',
  PowerBI: 'Power BI',
  Fabric: 'Fabric',
  Trident: 'Fabric',
}
