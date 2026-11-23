import 'server-only'

import { z } from 'zod'
import { armFetch } from '@/lib/armFetch'
import { DelegatedAuthRequiredError, isDelegatedAuthRequiredError } from '@/lib/auth/errors'
import { logger } from '@/lib/logger'
import { GUID_RE, RESOURCE_GROUP_RE, SAFE_SLUG_RE } from '@/lib/validators'
import type { FoundryResource, FoundryResourceInventory } from './foundry-resources'

const ARM_ORIGIN = 'https://management.azure.com'
export const FOUNDRY_API_VERSION = '2025-06-01'
export const FOUNDRY_WORKSPACE_API_VERSION = '2025-06-01'
const SEARCH_API_VERSION = '2025-05-01'
const ACCOUNT_TYPE = 'Microsoft.CognitiveServices/accounts'
const PROJECT_TYPE = `${ACCOUNT_TYPE}/projects`
const WORKSPACE_TYPE = 'Microsoft.MachineLearningServices/workspaces'
const SEARCH_TYPE = 'Microsoft.Search/searchServices'

const ArmResourceSchema = z.object({
  id: z.string(),
  type: z.string(),
  location: z.string().optional(),
  kind: z.string().optional(),
  sku: z.object({
    name: z.string().optional(),
    tier: z.string().optional(),
    size: z.string().optional(),
    family: z.string().optional(),
    capacity: z.number().optional(),
  }).optional(),
  tags: z.record(z.string(), z.string()).optional(),
  properties: z.record(z.string(), z.unknown()).optional(),
})
const ArmPageSchema = z.object({
  value: z.array(z.unknown()),
  nextLink: z.string().nullable().optional(),
})

interface ResourceScope {
  id: string
  name: string
  subscriptionId: string
  resourceGroup: string
  type: string
  accountName?: string
  projectName?: string
  parentId?: string
}

/** Accept only the resource shapes this inventory and its detail view can read. */
export function parseFoundryResourceId(id: string, subscriptionId: string): ResourceScope | null {
  if (!GUID_RE.test(subscriptionId) || id.length > 1024) return null
  const parts = id.split('/')
  if (
    parts[0] !== '' || parts[1]?.toLowerCase() !== 'subscriptions' ||
    parts[2]?.toLowerCase() !== subscriptionId.toLowerCase() ||
    parts[3]?.toLowerCase() !== 'resourcegroups' ||
    !RESOURCE_GROUP_RE.test(parts[4] ?? '') || ['.', '..'].includes(parts[4]) ||
    parts[5]?.toLowerCase() !== 'providers' ||
    !SAFE_SLUG_RE.test(parts[7] ?? '')
  ) return null

  const providerType = `${parts[6]}/${parts[7]}`.toLowerCase()
  if (!SAFE_SLUG_RE.test(parts[8] ?? '')) return null
  const base = { id, subscriptionId: parts[2], resourceGroup: parts[4], name: parts[8] }
  if (providerType === ACCOUNT_TYPE.toLowerCase()) {
    if (parts.length === 9) return { ...base, type: ACCOUNT_TYPE, accountName: parts[8] }
    if (parts.length === 11 && parts[9].toLowerCase() === 'projects' && SAFE_SLUG_RE.test(parts[10])) {
      return {
        ...base, type: PROJECT_TYPE, name: parts[10], projectName: parts[10],
        accountName: parts[8], parentId: parts.slice(0, 9).join('/'),
      }
    }
  }
  if (parts.length === 9 && providerType === WORKSPACE_TYPE.toLowerCase()) {
    return { ...base, type: WORKSPACE_TYPE }
  }
  if (parts.length === 9 && providerType === SEARCH_TYPE.toLowerCase()) {
    return { ...base, type: SEARCH_TYPE }
  }
  return null
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined
}

function endpoint(value: unknown, projectName?: string): string | undefined {
  if (typeof value !== 'string' || value.length > 2048) return undefined
  try {
    const url = new URL(value)
    if (url.protocol !== 'https:' || url.username || url.password || url.port || url.search || url.hash) return undefined
    const host = url.hostname
    if (projectName) {
      if (!/^[a-z0-9-]+\.services\.ai\.azure\.com$/i.test(host)) return undefined
      if (url.pathname.replace(/\/$/, '') !== `/api/projects/${projectName}`) return undefined
    } else {
      if (!/^[a-z0-9-]+\.(?:services\.ai\.azure\.com|cognitiveservices\.azure\.com|openai\.azure\.com|api\.cognitive\.microsoft\.com|search\.windows\.net)$/i.test(host)) return undefined
      if (url.pathname !== '/') return undefined
    }
    return url.toString().replace(/\/$/, '')
  } catch {
    return undefined
  }
}

function accountFoundryEndpoint(properties: Record<string, unknown>): string | undefined {
  const domain = text(properties.customSubDomainName)
  if (domain && /^[a-z0-9-]+$/i.test(domain)) return endpoint(`https://${domain}.services.ai.azure.com`)
  const published = endpoint(properties.endpoint)
  if (!published) return undefined
  const host = new URL(published).hostname
  if (!/\.(?:services\.ai\.azure\.com|cognitiveservices\.azure\.com)$/i.test(host)) return undefined
  return endpoint(`https://${host.split('.')[0]}.services.ai.azure.com`)
}

export function normalizeFoundryResource(raw: unknown, subscriptionId: string, parent?: FoundryResource): FoundryResource | null {
  const parsed = ArmResourceSchema.safeParse(raw)
  if (!parsed.success) throw inventoryError('Azure returned an invalid resource.')
  const source = parsed.data
  const scope = parseFoundryResourceId(source.id, subscriptionId)
  if (!scope || source.type.toLowerCase() !== scope.type.toLowerCase()) throw inventoryError('Azure returned an invalid resource scope.')
  const properties = source.properties ?? {}
  const kind = source.kind?.toLowerCase()
  let resourceType: FoundryResource['resourceType']
  let resourceTypeLabel: string
  if (scope.type === ACCOUNT_TYPE) {
    resourceType = kind === 'aiservices' ? 'foundry' : kind === 'openai' ? 'openai' : 'ai-service'
    resourceTypeLabel = resourceType === 'foundry' ? 'Foundry' : resourceType === 'openai' ? 'Azure OpenAI endpoint' : `AI service${source.kind ? ` (${source.kind})` : ''}`
  } else if (scope.type === PROJECT_TYPE) {
    resourceType = 'project'
    resourceTypeLabel = 'Project'
    if (parent && scope.parentId?.toLowerCase() !== parent.id.toLowerCase()) throw inventoryError('Azure returned an invalid project scope.')
  } else if (scope.type === WORKSPACE_TYPE) {
    if (kind !== 'hub' && kind !== 'project') return null
    resourceType = kind === 'hub' ? 'hub' : 'hub-project'
    resourceTypeLabel = kind === 'hub' ? 'Hub' : 'Hub project'
  } else {
    resourceType = 'search'
    resourceTypeLabel = 'AI Search'
  }

  let resourceEndpoint = endpoint(properties.endpoint)
  if (resourceType === 'foundry') resourceEndpoint = accountFoundryEndpoint(properties) ?? resourceEndpoint
  if (resourceType === 'project') {
    resourceEndpoint = undefined
    const endpoints = properties.endpoints
    if (endpoints && typeof endpoints === 'object' && !Array.isArray(endpoints)) {
      for (const value of Object.values(endpoints)) {
        resourceEndpoint = endpoint(value, scope.projectName)
        if (resourceEndpoint) break
      }
    }
    if (!resourceEndpoint && parent?.resourceType === 'foundry' && parent.endpoint) {
      resourceEndpoint = endpoint(`${parent.endpoint}/api/projects/${scope.projectName}`, scope.projectName)
    }
  }

  const hubId = text(properties.hubResourceId)
  const hubScope = hubId ? parseFoundryResourceId(hubId, hubId.split('/')[2] ?? '') : null
  const parentId = scope.parentId ?? (resourceType === 'hub-project' && hubScope?.type === WORKSPACE_TYPE ? hubScope.id : undefined)
  const parentName = scope.accountName && scope.type === PROJECT_TYPE ? scope.accountName :
    resourceType === 'hub-project' && hubScope?.type === WORKSPACE_TYPE ? hubScope.name : undefined
  return {
    ...scope,
    type: source.type,
    location: source.location ?? parent?.location ?? '',
    resourceType,
    resourceTypeLabel,
    parentId,
    parentName,
    projectName: resourceType === 'hub-project' ? scope.name : scope.projectName,
    endpoint: resourceEndpoint,
    kind: source.kind,
    sku: source.sku,
    tags: source.tags,
    properties: {
      displayName: text(properties.displayName) ?? text(properties.friendlyName),
      description: text(properties.description),
      provisioningState: text(properties.provisioningState),
      publicNetworkAccess: text(properties.publicNetworkAccess),
      allowProjectManagement: typeof properties.allowProjectManagement === 'boolean' ? properties.allowProjectManagement : undefined,
    },
  }
}

function inventoryError(message: string, status = 502): Error & { status: number } {
  return Object.assign(new Error(message), { status })
}

function isAuthorizationError(error: unknown): boolean {
  if (isDelegatedAuthRequiredError(error)) return true
  if (!error || typeof error !== 'object') return false
  const details = error as { status?: number; statusCode?: number; consentRequired?: boolean }
  return details.consentRequired === true || [401, 403].includes(details.status ?? details.statusCode ?? 0)
}

/** Prevent continuation links from changing the host, subscription, or collection. */
export function collectionUrl(link: string, initialUrl: string): string {
  try {
    const initial = new URL(initialUrl)
    const url = new URL(link, initial)
    if (
      url.origin !== ARM_ORIGIN || url.username || url.password || url.hash ||
      url.pathname.toLowerCase() !== initial.pathname.toLowerCase()
    ) throw new Error()
    return url.toString()
  } catch {
    throw inventoryError('Azure returned an invalid continuation link.')
  }
}

export async function fetchFoundryArmResource(url: string, accessToken: string): Promise<unknown> {
  let response: Response
  try {
    response = await armFetch(url, {
      headers: { Authorization: `Bearer ${accessToken}` },
      redirect: 'error',
      cache: 'no-store',
      signal: AbortSignal.timeout(30_000),
    })
  } catch (error) {
    if (isAuthorizationError(error)) throw error
    throw inventoryError('Azure resource request could not be completed.')
  }
  if (response.status === 401) throw new DelegatedAuthRequiredError('token_expired')
  if (!response.ok) throw inventoryError('Azure resource request failed.', response.status)
  try {
    return await response.json()
  } catch {
    throw inventoryError('Azure returned an invalid response.')
  }
}

interface CollectionResult {
  value: unknown[]
  error?: unknown
  successfulPages: number
}

async function listCollection(path: string, apiVersion: string, accessToken: string): Promise<CollectionResult> {
  const result: CollectionResult = { value: [], successfulPages: 0 }
  const initialUrl = `${ARM_ORIGIN}${path}?api-version=${apiVersion}`
  let nextLink: string | null = initialUrl
  const visited = new Set<string>()
  try {
    while (nextLink) {
      const url = collectionUrl(nextLink, initialUrl)
      if (visited.has(url)) throw inventoryError('Azure returned a repeated continuation link.')
      visited.add(url)
      const parsed = ArmPageSchema.safeParse(await fetchFoundryArmResource(url, accessToken))
      if (!parsed.success) throw inventoryError('Azure returned an invalid resource list.')
      result.value.push(...parsed.data.value)
      result.successfulPages++
      nextLink = parsed.data.nextLink || null
    }
  } catch (error) {
    result.error = error
  }
  return result
}

export async function listFoundryResources(subscriptionId: string, accessToken: string): Promise<FoundryResourceInventory> {
  if (!GUID_RE.test(subscriptionId)) throw inventoryError('Invalid subscription ID.', 400)
  const sources = [
    { type: ACCOUNT_TYPE, version: FOUNDRY_API_VERSION, warning: 'Some Foundry and AI service accounts could not be listed.' },
    { type: WORKSPACE_TYPE, version: FOUNDRY_WORKSPACE_API_VERSION, warning: 'Some hubs and hub projects could not be listed.' },
    { type: SEARCH_TYPE, version: SEARCH_API_VERSION, warning: 'Some AI Search services could not be listed.' },
  ]
  const results = await Promise.all(sources.map(source =>
    listCollection(`/subscriptions/${subscriptionId}/providers/${source.type}`, source.version, accessToken)))
  const fatalError = results.find(result => isAuthorizationError(result.error))?.error
  if (fatalError) throw fatalError
  if (results.every(result => result.successfulPages === 0)) {
    throw results[0].error ?? inventoryError('Azure resource inventory is unavailable.')
  }

  const warnings = new Set<string>()
  const resources = new Map<string, FoundryResource>()
  const addResources = (result: CollectionResult, expectedType: string, parent?: FoundryResource) => {
    for (const raw of result.value) {
      try {
        const resource = normalizeFoundryResource(raw, subscriptionId, parent)
        if (!resource) continue
        if (resource.type.toLowerCase() !== expectedType.toLowerCase()) throw inventoryError('Azure returned an unexpected resource type.')
        resources.set(resource.id.toLowerCase(), resource)
      } catch {
        warnings.add('Some resources returned by Azure could not be read.')
      }
    }
  }
  results.forEach((result, index) => {
    if (result.error) warnings.add(sources[index].warning)
    addResources(result, sources[index].type)
  })

  const accounts = [...resources.values()].filter(resource =>
    resource.resourceType === 'foundry' || resource.properties?.allowProjectManagement === true)
  let cursor = 0
  // Provider lists above run three at a time; child requests run at most five at a time.
  await Promise.all(Array.from({ length: Math.min(5, accounts.length) }, async () => {
    while (cursor < accounts.length) {
      const account = accounts[cursor++]
      const result = await listCollection(`${account.id}/projects`, FOUNDRY_API_VERSION, accessToken)
      if (isAuthorizationError(result.error)) throw result.error
      if (result.error) warnings.add('Some projects could not be listed. The project inventory may be incomplete.')
      addResources(result, PROJECT_TYPE, account)
    }
  }))
  if (warnings.size) logger.warn('[Foundry inventory] One or more resource collections were incomplete.')
  return {
    value: [...resources.values()].sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id)),
    partial: warnings.size > 0,
    warnings: [...warnings],
  }
}
