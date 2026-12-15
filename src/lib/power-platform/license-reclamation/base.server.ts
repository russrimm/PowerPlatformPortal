import 'server-only'

import { z } from 'zod'
import { getGraphClientForUser, nextLinkToClientPath } from '@/lib/graphClient'
import { collectGraphPages } from '@/lib/graphPagination'
import { createLogger } from '@/lib/logger'
import { GuidSchema } from '@/lib/schemas/primitives'
import { classifySku, isReclaimableTier, type SkuClassification } from './sku-catalog'
import type {
  ReclamationBaseDataset,
  ReclamationHolder,
  ReclamationLicense,
  ReclamationSkuSummary,
  SourceAvailability,
} from './types'

const logger = createLogger('[License Reclamation]')

const PAGE_SIZE = 500
const MAX_PAGES_PER_SKU = 10
const DEADLINE_MS = 45_000
const GROUP_LOOKUP_CHUNK = 1000

const nullableTime = z.string().nullish()

const GraphSkuSchema = z.object({
  skuId: GuidSchema,
  skuPartNumber: z.string().min(1).max(200),
  consumedUnits: z.number().nonnegative().nullish(),
  prepaidUnits: z.object({ enabled: z.number().nonnegative().nullish() }).nullish(),
  servicePlans: z.array(z.object({ servicePlanName: z.string().nullish() })).nullish(),
})
const GraphSkusSchema = z.object({ value: z.array(GraphSkuSchema) })

const GraphUserSchema = z.object({
  id: z.string().min(1),
  displayName: z.string().nullish(),
  userPrincipalName: z.string().nullish(),
  department: z.string().nullish(),
  jobTitle: z.string().nullish(),
  accountEnabled: z.boolean().nullish(),
  userType: z.string().nullish(),
  createdDateTime: nullableTime,
  licenseAssignmentStates: z
    .array(
      z.object({
        skuId: z.string(),
        assignedByGroup: z.string().nullish(),
        state: z.string().nullish(),
      }),
    )
    .nullish(),
  signInActivity: z
    .object({
      lastSignInDateTime: nullableTime,
      lastNonInteractiveSignInDateTime: nullableTime,
      lastSuccessfulSignInDateTime: nullableTime,
    })
    .nullish(),
})
const GraphUsersPageSchema = z.object({
  value: z.array(GraphUserSchema),
  '@odata.nextLink': z.string().optional(),
})
type GraphUser = z.infer<typeof GraphUserSchema>

const GroupNamesSchema = z.object({
  value: z.array(z.object({ id: z.string(), displayName: z.string().nullish() })),
})

function invalidResponse(): Error {
  return Object.assign(new Error('Microsoft Graph returned an unexpected response.'), { status: 502 })
}

function statusOf(error: unknown): number | undefined {
  const candidate = error as { statusCode?: unknown; status?: unknown } | null
  const status = candidate?.statusCode ?? candidate?.status
  return typeof status === 'number' ? status : undefined
}

/** The Graph error body names a missing Entra ID P1 license; it is read here and never returned. */
function signInDeniedReason(error: unknown): 'permission' | 'license' {
  const body = (error as { body?: unknown } | null)?.body
  return typeof body === 'string' && /NonPremium/i.test(body) ? 'license' : 'permission'
}

type GraphClientLike = Awaited<ReturnType<typeof getGraphClientForUser>>

async function readSubscribedSkus(client: GraphClientLike) {
  // subscribedSkus rejects $top, so it is read once, without paging parameters.
  const response = await client
    .api('/subscribedSkus')
    .select('skuId,skuPartNumber,consumedUnits,prepaidUnits,servicePlans')
    .timeout(20_000)
    .retryBudget(8_000)
    .get<unknown>()
  const parsed = GraphSkusSchema.safeParse(response)
  if (!parsed.success) throw invalidResponse()
  return parsed.data.value
}

interface UsersForSku {
  users: GraphUser[]
  complete: boolean
}

async function readUsersForSku(
  client: GraphClientLike,
  skuId: string,
  withSignIn: boolean,
  deadlineAt: number,
): Promise<UsersForSku> {
  // `skuId` is a validated GUID, so interpolating it into the lambda filter cannot add syntax.
  const filter = `assignedLicenses/any(s:s/skuId eq ${skuId})`
  const select = [
    'id',
    'displayName',
    'userPrincipalName',
    'department',
    'jobTitle',
    'accountEnabled',
    'userType',
    'createdDateTime',
    'licenseAssignmentStates',
    ...(withSignIn ? ['signInActivity'] : []),
  ].join(',')

  const { items, complete } = await collectGraphPages<GraphUser>(
    async (nextLink) => {
      if (nextLink && Date.now() > deadlineAt) throw new Error('License reclamation read deadline reached')
      const request = nextLink
        ? client.api(nextLinkToClientPath(nextLink))
        : client.api('/users').query({ $count: 'true' }).select(select).filter(filter).top(PAGE_SIZE)
      const response = await request.header('ConsistencyLevel', 'eventual').timeout(30_000).retryBudget(10_000).get<unknown>()
      const parsed = GraphUsersPageSchema.safeParse(response)
      if (!parsed.success) throw invalidResponse()
      return parsed.data
    },
    { maxPages: MAX_PAGES_PER_SKU, label: 'license-reclamation-holders' },
  )
  return { users: items, complete }
}

function buildLicense(
  sku: ReclamationSkuSummary,
  user: GraphUser,
): ReclamationLicense {
  const wanted = sku.skuId.toLowerCase()
  const states = (user.licenseAssignmentStates ?? []).filter((state) => state.skuId.toLowerCase() === wanted)
  const groupIds = [...new Set(states.map((state) => state.assignedByGroup).filter((id): id is string => Boolean(id)))]
  const direct = states.some((state) => !state.assignedByGroup)
  const source: ReclamationLicense['source'] =
    states.length === 0 ? 'unknown' : direct && groupIds.length > 0 ? 'direct-and-group' : direct ? 'direct' : 'group'
  const problem = states.find((state) => state.state && state.state !== 'Active')
  return {
    skuId: sku.skuId,
    skuPartNumber: sku.skuPartNumber,
    productName: sku.productName,
    tier: sku.tier,
    family: sku.family,
    source,
    groups: groupIds.map((id) => ({ id: id.toLowerCase(), displayName: null })),
    state: (problem ?? states[0])?.state ?? null,
  }
}

async function resolveGroupNames(client: GraphClientLike, holders: ReclamationHolder[]): Promise<boolean> {
  const ids = new Set<string>()
  for (const holder of holders) {
    for (const license of holder.licenses) for (const group of license.groups) ids.add(group.id)
  }
  if (ids.size === 0) return true

  const names = new Map<string, string | null>()
  const all = [...ids]
  try {
    for (let start = 0; start < all.length; start += GROUP_LOOKUP_CHUNK) {
      const response = await client
        .api('/directoryObjects/getByIds')
        .timeout(15_000)
        .retryBudget(5_000)
        .post<unknown>({ ids: all.slice(start, start + GROUP_LOOKUP_CHUNK), types: ['group'] })
      const parsed = GroupNamesSchema.safeParse(response)
      if (!parsed.success) return false
      for (const entry of parsed.data.value) names.set(entry.id.toLowerCase(), entry.displayName ?? null)
    }
  } catch {
    // Group names only label the "assigned by group" rows. Without them the group ID still identifies the group.
    return false
  }
  for (const holder of holders) {
    for (const license of holder.licenses) {
      for (const group of license.groups) group.displayName = names.get(group.id) ?? null
    }
  }
  return true
}

export interface BaseLoadResult {
  dataset: ReclamationBaseDataset
  /** False when the dataset is partial, so the response cache must not keep it. */
  cacheable: boolean
}

/**
 * Reads the premium Power Platform license holders for the signed-in administrator.
 *
 * Delegated Graph only: `/subscribedSkus` for the SKU catalog and seat counts, then one
 * `/users` read per premium SKU, filtered server-side on `assignedLicenses`, with
 * `licenseAssignmentStates` (direct versus group) and `signInActivity` where the caller may read it.
 * Every call is read-only, bounded by a page cap and a wall-clock deadline, and a holder list that
 * hit either bound is reported as incomplete rather than presented as the whole tenant.
 */
export async function loadReclamationBase(options: { now?: Date } = {}): Promise<BaseLoadResult> {
  const now = options.now ?? new Date()
  const deadlineAt = Date.now() + DEADLINE_MS
  const client = await getGraphClientForUser()

  const rawSkus = await readSubscribedSkus(client)

  const summaries: ReclamationSkuSummary[] = []
  let dynamicsIncludedSeats = 0
  for (const sku of rawSkus) {
    const classification: SkuClassification | null = classifySku(sku)
    if (!classification) continue
    const assigned = Math.round(sku.consumedUnits ?? 0)
    if (classification.tier === 'dynamics-included') dynamicsIncludedSeats += assigned
    if (!isReclaimableTier(classification.tier)) continue
    summaries.push({
      skuId: sku.skuId.toLowerCase(),
      skuPartNumber: sku.skuPartNumber,
      productName: classification.productName,
      tier: classification.tier,
      family: classification.family,
      assigned,
      purchased: Math.round(sku.prepaidUnits?.enabled ?? 0),
      holdersRead: 0,
    })
  }

  const holders = new Map<string, ReclamationHolder>()
  let signIn: SourceAvailability = { status: 'available' }
  let complete = true

  for (const sku of summaries) {
    if (sku.assigned === 0) continue
    if (Date.now() > deadlineAt) {
      complete = false
      continue
    }

    let result: UsersForSku
    if (signIn.status === 'available') {
      try {
        result = await readUsersForSku(client, sku.skuId, true, deadlineAt)
      } catch (error) {
        if (statusOf(error) !== 403) throw error
        // A 403 with signInActivity selected means the sign-in data is not readable. Read the
        // holders again without it, so a missing AuditLog.Read.All or Entra ID P1 license costs
        // one column, not the report. If this read also fails, the failure propagates.
        signIn = { status: 'unavailable', reason: signInDeniedReason(error) }
        logger.warn('Sign-in activity is not readable; continuing without it', { reason: signIn.reason })
        result = await readUsersForSku(client, sku.skuId, false, deadlineAt)
      }
    } else {
      result = await readUsersForSku(client, sku.skuId, false, deadlineAt)
    }

    sku.holdersRead = result.users.length
    if (!result.complete) complete = false

    for (const user of result.users) {
      const userPrincipalName = user.userPrincipalName?.trim()
      if (!userPrincipalName) continue
      const license = buildLicense(sku, user)
      const existing = holders.get(user.id)
      if (existing) {
        if (!existing.licenses.some((entry) => entry.skuId === license.skuId)) existing.licenses.push(license)
        continue
      }
      holders.set(user.id, {
        userId: user.id,
        displayName: user.displayName?.trim() || userPrincipalName,
        userPrincipalName,
        department: user.department?.trim() || null,
        jobTitle: user.jobTitle?.trim() || null,
        accountEnabled: user.accountEnabled ?? null,
        userType: user.userType ?? null,
        createdDateTime: user.createdDateTime ?? null,
        licenses: [license],
        signIn:
          signIn.status === 'available'
            ? {
                lastInteractive: user.signInActivity?.lastSignInDateTime ?? null,
                lastNonInteractive: user.signInActivity?.lastNonInteractiveSignInDateTime ?? null,
                lastSuccessful: user.signInActivity?.lastSuccessfulSignInDateTime ?? null,
              }
            : null,
      })
    }
  }

  // A holder read before a 403 switched sign-in off still carries sign-in values, but the first
  // SKU decides availability for the whole report: mixed availability would compare users unevenly.
  const holderList = [...holders.values()]
  if (signIn.status === 'unavailable') for (const holder of holderList) holder.signIn = null

  const groupNamesResolved = await resolveGroupNames(client, holderList)

  return {
    dataset: {
      generatedAt: now.toISOString(),
      skus: summaries,
      holders: holderList,
      holdersComplete: complete,
      signIn,
      dynamicsIncludedSeats,
      groupNamesResolved,
    },
    cacheable: complete,
  }
}
