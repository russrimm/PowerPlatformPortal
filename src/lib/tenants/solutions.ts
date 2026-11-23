import 'server-only'

import { z } from 'zod'
import { authorizeTenant, TenantAccessError } from '@/lib/dal/authorized-tenant'
import { getTenantDelegatedTokenForUser } from '@/lib/tenants/delegatedToken'
import { resolveScopes } from '@/lib/auth/scopeMap'
import { DelegatedAuthRequiredError } from '@/lib/auth/errors'
import { normalizeDataverseUrl } from '@/lib/validators'
import { collectGraphPages } from '@/lib/graphPagination'
import { fetchWithRetry } from '@/lib/graphFetch'
import {
  InventorySolutionSchema, SolutionEnvironmentSchema,
  type SolutionEnvironment, type TenantSolutionInventory, type TenantSolutionAction,
} from '@/lib/schemas/tenantSolutions'
import { GuidSchema } from '@/lib/schemas/primitives'
import { extractSolution } from '@/lib/power-platform/solution-analysis/extract'
import { parseManifest } from '@/lib/power-platform/solution-analysis/components'

const BAP_COLLECTION = '/providers/Microsoft.BusinessAppPlatform/scopes/admin/environments'
export class UnconfirmedSolutionActionError extends Error {
  constructor() {
    super('The provider action outcome is unknown. Reconcile system jobs before retrying.')
    this.name = 'UnconfirmedSolutionActionError'
  }
}
const EnvironmentSchema = z.object({
  name: SolutionEnvironmentSchema.shape.environmentId,
  properties: z.object({
    displayName: z.string(),
    linkedEnvironmentMetadata: z.object({ instanceUrl: z.string().optional() }).nullish(),
  }),
})

async function requestJson(url: string, token: string, body?: object, options: { large?: boolean; dispatch?: boolean } = {}) {
  // Reads may retry transient failures; action dispatch is never retried.
  let response: Response
  try {
    response = await fetchWithRetry(url, {
      method: body ? 'POST' : 'GET',
      headers: {
        Authorization: `Bearer ${token}`, Accept: 'application/json',
        'Content-Type': 'application/json', 'OData-Version': '4.0',
      },
      body: body ? JSON.stringify(body) : undefined,
      redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(30000),
    }, {
      maxAttempts: body ? 1 : 2, timeoutMs: 30000, maxDelayMs: 3000,
      maxResponseBytes: options.large ? 14_100_000 : 2_000_000, label: 'tenant-solutions', recordDiagnostics: false,
    })
  } catch (error) {
    if (options.dispatch) throw new UnconfirmedSolutionActionError()
    throw error
  }
  if (!response.ok) {
    if (response.status === 401) throw new DelegatedAuthRequiredError('token_expired')
    throw Object.assign(new Error('The provider rejected the selected-tenant solution request.'), { status: response.status })
  }
  try {
    return await response.json() as unknown
  } catch (error) {
    if (options.dispatch) throw new UnconfirmedSolutionActionError()
    throw error
  }
}

async function dispatch<T>(url: string, token: string, body: object, schema: z.ZodType<T>): Promise<T> {
  const json = await requestJson(url, token, body, { dispatch: true })
  const result = schema.safeParse(json)
  if (!result.success) throw new UnconfirmedSolutionActionError()
  return result.data
}

async function collection<T>(initial: string, token: string, schema: z.ZodType<T>) {
  const initialUrl = new URL(initial)
  const page = z.object({
    value: z.array(schema),
    nextLink: z.string().nullish(),
    '@odata.nextLink': z.string().nullish(),
  })
  const result = await collectGraphPages<T>(async next => {
    const url = new URL(next ?? initial)
    if (url.origin !== initialUrl.origin || url.pathname !== initialUrl.pathname
      || url.username || url.password || url.hash) {
      throw new Error('The provider returned an invalid inventory continuation.')
    }
    const data = page.parse(await requestJson(url.href, token))
    return { value: data.value, '@odata.nextLink': data['@odata.nextLink'] ?? data.nextLink ?? undefined }
  }, { maxPages: 10, maxItems: 5000, laterPageFailure: 'throw', label: 'tenant-solutions' })
  return { items: result.items.slice(0, 5000), complete: result.complete && result.items.length <= 5000 }
}

async function environments(tenantId: string) {
  await authorizeTenant('portal.read', tenantId)
  const token = await getTenantDelegatedTokenForUser(tenantId, resolveScopes('bapDefault'), 'Power Platform')
  return collection(
    `https://api.bap.microsoft.com${BAP_COLLECTION}?api-version=2020-10-01`,
    token, EnvironmentSchema,
  )
}

/** Resolve the org from fresh, exact-tenant discovery, never a browser-supplied URL. */
export async function resolveTenantSolutionEnvironment(scope: SolutionEnvironment, write = false) {
  await authorizeTenant(write ? 'portal.write' : 'portal.read', scope.tenantId)
  const inventory = await environments(scope.tenantId)
  const environment = inventory.items.find(item => item.name.toLowerCase() === scope.environmentId.toLowerCase())
  if (!environment) throw new TenantAccessError('Environment unavailable in the selected tenant.', 403)
  const origin = normalizeDataverseUrl(environment.properties.linkedEnvironmentMetadata?.instanceUrl ?? '')
  if (!origin) throw new TenantAccessError('Environment has no supported Dataverse organization.', 409)
  const token = await getTenantDelegatedTokenForUser(scope.tenantId, [`${origin}/.default`], 'Dataverse')
  return { origin, token }
}

export async function readTenantSolutionInventory(input: { tenantId: string; environmentId?: string }): Promise<TenantSolutionInventory> {
  const inventory = await environments(input.tenantId)
  const result: TenantSolutionInventory = {
    tenantId: input.tenantId, environmentId: input.environmentId,
    environments: inventory.items.map(item => ({
      environmentId: item.name, displayName: item.properties.displayName,
      hasDataverse: !!normalizeDataverseUrl(item.properties.linkedEnvironmentMetadata?.instanceUrl ?? ''),
    })),
    solutions: [], complete: inventory.complete, checkedAt: new Date().toISOString(),
  }
  if (input.environmentId) {
    const { origin, token } = await resolveTenantSolutionEnvironment({
      tenantId: input.tenantId, environmentId: input.environmentId,
    })
    const solutions = await collection(
      `${origin}/api/data/v9.2/solutions?$select=solutionid,uniquename,friendlyname,version,ismanaged`,
      token, InventorySolutionSchema,
    )
    result.solutions = solutions.items
    result.complete = inventory.complete && solutions.complete
  }
  return result
}

export async function readTenantSolutionOperation(scope: SolutionEnvironment, operationId: string) {
  const { origin, token } = await resolveTenantSolutionEnvironment(scope)
  const status = z.object({ statecode: z.number().int(), statuscode: z.number().int() }).parse(
    await requestJson(`${origin}/api/data/v9.2/asyncoperations(${operationId})?$select=statecode,statuscode`, token),
  )
  return { complete: status.statecode === 3, succeeded: status.statecode === 3 && status.statuscode === 30 }
}

export async function runTenantSolutionAction(input: TenantSolutionAction) {
  if (input.action === 'import') {
    await authorizeTenant('portal.write', input.source.tenantId)
    if (input.confirmedEnvironmentId !== input.scope.environmentId
      || input.source.tenantId.toLowerCase() === input.scope.tenantId.toLowerCase()) {
      throw new TenantAccessError('Review the source and destination tenant and environment.', 400)
    }
    await resolveTenantSolutionEnvironment(input.source, true)
  }
  const { origin, token } = await resolveTenantSolutionEnvironment(input.scope, true)
  if (input.action === 'export') {
    const solution = InventorySolutionSchema.parse(await requestJson(
      `${origin}/api/data/v9.2/solutions(${input.solutionId})?$select=solutionid,uniquename,friendlyname,version,ismanaged`, token,
    ))
    if (solution.ismanaged || /^(Default|Active)$/i.test(solution.uniquename)
      || solution.uniquename !== input.solutionName || solution.version !== input.version) {
      throw new TenantAccessError('Only the reviewed, unchanged unmanaged source solution can be exported.', 409)
    }
    return dispatch(`${origin}/api/data/v9.2/ExportSolutionAsync`, token, {
      SolutionName: solution.uniquename, Managed: true,
    }, z.object({ AsyncOperationId: GuidSchema, ExportJobId: GuidSchema }))
  }
  if (input.action === 'download') {
    return z.object({ ExportSolutionFile: z.base64().min(4).max(13_981_016) }).parse(
      await requestJson(`${origin}/api/data/v9.2/DownloadSolutionExportData`, token, { ExportJobId: input.exportJobId }, { large: true }),
    )
  }
  const buffer = Buffer.from(input.customizationFile, 'base64')
  if (buffer.length > 10 * 1024 * 1024) throw new TenantAccessError('Solution package exceeds the migration size limit.', 413)
  const manifest = parseManifest(extractSolution(buffer))
  if (!manifest.managed || manifest.uniqueName !== input.solutionName || manifest.version !== input.version) {
    throw new TenantAccessError('The managed package does not match the reviewed solution.', 409)
  }
  // Refuse known collisions instead of requesting an existing solution upgrade.
  const existing = await collection(
    `${origin}/api/data/v9.2/solutions?$select=solutionid,uniquename,friendlyname,version,ismanaged`,
    token, InventorySolutionSchema,
  )
  if (!existing.complete || existing.items.some(item => item.uniquename.toLowerCase() === input.solutionName.toLowerCase())) {
    throw new TenantAccessError('Destination inventory is incomplete or this solution already exists. Use native deployment readiness and upgrade tools.', 409)
  }
  return dispatch(`${origin}/api/data/v9.2/ImportSolutionAsync`, token, {
    CustomizationFile: input.customizationFile, ImportJobId: input.importJobId,
    OverwriteUnmanagedCustomizations: false, PublishWorkflows: false,
    SkipProductUpdateDependencies: false, HoldingSolution: false, ComponentParameters: [],
  }, z.object({ AsyncOperationId: GuidSchema }))
}
