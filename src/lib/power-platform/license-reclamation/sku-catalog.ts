/**
 * Maintained classification of Microsoft 365 / Power Platform license SKUs for the
 * license reclamation report.
 *
 * The identifiers and product names come from Microsoft's "Product names and service
 * plan identifiers for licensing" reference
 * (https://learn.microsoft.com/entra/identity/users/licensing-service-plan-reference).
 * `skuPartNumber` is what Graph returns in `/subscribedSkus`; the GUID is the stable
 * `skuId`. Match by GUID first because part numbers have been renamed before.
 *
 * Only SKUs that are assigned to a user and carry Power Apps or Power Automate rights
 * appear here. Anything not listed falls back to a service plan rule (see
 * {@link classifySku}) so a new Microsoft SKU is not silently ignored, but a catalog
 * entry always wins. Add or correct entries in this file and extend
 * `tests/unit/power-platform-license-reclamation-sku-catalog.test.ts`.
 */

export type PowerPlatformLicenseTier =
  /** Per-user Power Apps / Power Automate premium license. Reclaimable on its own. */
  | 'premium-per-user'
  /** Per-app Power Apps plan assigned to a user. Reclaimable on its own. */
  | 'premium-per-app'
  /** Power Automate process / per-flow plan. Normally allocated to flows, not users. */
  | 'premium-per-flow'
  /** Premium rights bundled in a Dynamics 365 license. Not reclaimable standalone. */
  | 'dynamics-included'
  /** Time-limited trial. Expires on its own. */
  | 'trial'
  /** Developer plan or free tier. Not a premium license. */
  | 'developer-free'
  /** Seeded Power Apps / Power Automate rights in a Microsoft 365 suite. Standard only. */
  | 'standard-included'
  /** Capacity or portal add-on that is not a per-user entitlement. */
  | 'add-on'
  /** Carries Power Platform service plans but its tier is not established. */
  | 'other'

export type PowerPlatformLicenseFamily = 'power-apps' | 'power-automate' | 'both'

export interface SkuClassification {
  tier: PowerPlatformLicenseTier
  family: PowerPlatformLicenseFamily
  productName: string
  /** `catalog` for a maintained entry, `service-plan` for the fallback rule. */
  basis: 'catalog' | 'service-plan'
}

interface CatalogEntry {
  skuPartNumber: string
  skuId: string
  productName: string
  tier: PowerPlatformLicenseTier
  family: PowerPlatformLicenseFamily
}

/** Tiers whose seats the report treats as reclaimable when the holder shows no use. */
export const RECLAIMABLE_TIERS: readonly PowerPlatformLicenseTier[] = [
  'premium-per-user',
  'premium-per-app',
  'premium-per-flow',
]

export const TIER_LABELS: Record<PowerPlatformLicenseTier, string> = {
  'premium-per-user': 'Premium per user',
  'premium-per-app': 'Premium per app',
  'premium-per-flow': 'Premium per flow or process',
  'dynamics-included': 'Included with Dynamics 365',
  trial: 'Trial',
  'developer-free': 'Developer or free',
  'standard-included': 'Standard rights in Microsoft 365',
  'add-on': 'Add-on',
  other: 'Other Power Platform license',
}

export const FAMILY_LABELS: Record<PowerPlatformLicenseFamily, string> = {
  'power-apps': 'Power Apps',
  'power-automate': 'Power Automate',
  both: 'Power Apps and Power Automate',
}

const CATALOG: readonly CatalogEntry[] = [
  // Premium per user: Power Apps
  { skuPartNumber: 'POWERAPPS_PER_USER', skuId: 'b30411f5-fea1-4a59-9ad9-3db7c7ead579', productName: 'Power Apps Premium', tier: 'premium-per-user', family: 'power-apps' },
  { skuPartNumber: 'POWERAPPS_PER_USER_GCC', skuId: '8e4c6baa-f2ff-4884-9c38-93785d0d7ba1', productName: 'Power Apps Premium for Government', tier: 'premium-per-user', family: 'power-apps' },
  { skuPartNumber: 'POWERAPPS_PER_USER_BD_ONLY', skuId: '2ced8a00-3ed1-4295-ab7c-57170ff28e58', productName: 'Power Apps Per User BD Only', tier: 'premium-per-user', family: 'power-apps' },
  { skuPartNumber: 'POWERFLOW_P2', skuId: 'ddfae3e3-fcb2-4174-8ebd-3023cb213c8b', productName: 'Power Apps Plan 2 (Qualified Offer)', tier: 'premium-per-user', family: 'power-apps' },
  // Premium per user: Power Automate
  { skuPartNumber: 'FLOW_PER_USER', skuId: '4a51bf65-409c-4a91-b845-1121b571cc9d', productName: 'Power Automate per user plan', tier: 'premium-per-user', family: 'power-automate' },
  { skuPartNumber: 'FLOW_PER_USER_DEPT', skuId: 'd80a4c5d-8f05-4b64-9926-6574b9e6aee4', productName: 'Power Automate per user plan dept', tier: 'premium-per-user', family: 'power-automate' },
  { skuPartNumber: 'FLOW_PER_USER_GCC', skuId: 'c8803586-c136-479a-8ff3-f5f32d23a68e', productName: 'Power Automate per user plan for Government', tier: 'premium-per-user', family: 'power-automate' },
  { skuPartNumber: 'POWERAUTOMATE_ATTENDED_RPA', skuId: 'eda1941c-3c4f-4995-b5eb-e85a42175ab9', productName: 'Power Automate Premium', tier: 'premium-per-user', family: 'power-automate' },
  { skuPartNumber: 'POWERAUTOMATE_ATTENDED_RPA_GCC', skuId: 'd3987516-4b53-4dc0-8335-411260bf5626', productName: 'Power Automate Premium for Government', tier: 'premium-per-user', family: 'power-automate' },
  { skuPartNumber: 'FLOW_P2', skuId: '4755df59-3f73-41ab-a249-596ad72b5504', productName: 'Power Automate Plan 2', tier: 'premium-per-user', family: 'power-automate' },
  // Premium per app
  { skuPartNumber: 'POWERAPPS_PER_APP', skuId: 'a8ad7d2b-b8cf-49d6-b25a-69094a0be206', productName: 'Power Apps per app plan', tier: 'premium-per-app', family: 'power-apps' },
  { skuPartNumber: 'POWERAPPS_PER_APP_NEW', skuId: 'b4d7b828-e8dc-4518-91f9-e123ae48440d', productName: 'Power Apps per app plan (1 app or portal)', tier: 'premium-per-app', family: 'power-apps' },
  { skuPartNumber: 'POWERAPPS_PER_APP_GCC', skuId: '8623b2d7-5e24-4281-b6b7-086a5f3b0b1c', productName: 'Power Apps per app plan for Government', tier: 'premium-per-app', family: 'power-apps' },
  { skuPartNumber: 'POWERAPPS_PER_APP_GCC_NEW', skuId: 'c14d7f00-457c-4e3e-8960-48f35459b3c9', productName: 'Power Apps per app plan (1 app or website) for Government', tier: 'premium-per-app', family: 'power-apps' },
  { skuPartNumber: 'POWERAPPS_PER_APP_BD_ONLY_GCC', skuId: 'cdc8d0fc-fd16-4954-aae6-ed89a99f5620', productName: 'Power Apps Per App BD Only for GCC', tier: 'premium-per-app', family: 'power-apps' },
  { skuPartNumber: 'Power_Apps_per_app_plan_(1_app_or_portal)_BD_Only_GCC', skuId: '816ee058-f70c-42ad-b433-d6171984ea20', productName: 'Power Apps per app plan (1 app or website) BD Only - GCC', tier: 'premium-per-app', family: 'power-apps' },
  // Premium per flow or process
  { skuPartNumber: 'FLOW_BUSINESS_PROCESS', skuId: 'b3a42176-0a8c-4c3f-ba4e-f2b37fe5be6b', productName: 'Power Automate per flow plan', tier: 'premium-per-flow', family: 'power-automate' },
  { skuPartNumber: 'FLOW_BUSINESS_PROCESS_GCC', skuId: 'd9de51e5-d8cd-45bb-8da3-1d55e28c52e6', productName: 'Power Automate per flow plan for Government', tier: 'premium-per-flow', family: 'power-automate' },
  { skuPartNumber: 'Power_Automate_per_process', skuId: '253ce8d3-6122-4240-8b04-f434a8fa831f', productName: 'Power Automate Process', tier: 'premium-per-flow', family: 'power-automate' },
  // Trial, developer, and free
  { skuPartNumber: 'POWERAPPS_VIRAL', skuId: 'dcb1a3ae-b33f-4487-846a-a640262fadf4', productName: 'Microsoft Power Apps Plan 2 Trial', tier: 'trial', family: 'power-apps' },
  { skuPartNumber: 'POWERAPPS_DEV', skuId: '5b631642-bd26-49fe-bd20-1daaa972ef80', productName: 'Microsoft Power Apps for Developer', tier: 'developer-free', family: 'power-apps' },
  { skuPartNumber: 'FLOW_FREE', skuId: 'f30db892-07e9-47e9-837c-80727f46fd3d', productName: 'Microsoft Power Automate Free', tier: 'developer-free', family: 'power-automate' },
  // Capacity and unattended add-ons, and licenses whose tier is not established
  { skuPartNumber: 'POWERAUTOMATE_UNATTENDED_RPA', skuId: '3539d28c-6e35-4a30-b3a9-cd43d5d3e0e2', productName: 'Power Automate unattended RPA add-on', tier: 'add-on', family: 'power-automate' },
  { skuPartNumber: 'POWERAUTOMATE_UNATTENDED_RPA_GCC', skuId: '086e9b70-4720-4442-ab6d-3ef32bfb4721', productName: 'Power Automate unattended RPA add-on for Government', tier: 'add-on', family: 'power-automate' },
  { skuPartNumber: 'POWERAPPS_PORTALS_LOGIN_T2', skuId: '57f3babd-73ce-40de-bcb2-dadbfbfff9f7', productName: 'Power Apps Portals login capacity add-on Tier 2 (10 unit min)', tier: 'add-on', family: 'power-apps' },
  { skuPartNumber: 'POWERAPPS_PORTALS_LOGIN_T3', skuId: '927d8402-8d3b-40e8-b779-34e859f7b497', productName: 'Power Apps Portals login capacity add-on Tier 3 (50 unit min)', tier: 'add-on', family: 'power-apps' },
  { skuPartNumber: 'POWERAPPS_PORTALS_PAGEVIEW', skuId: 'a0de5e3a-2500-4a19-b8f4-ec1c64692d22', productName: 'Power Apps Portals page view capacity add-on', tier: 'add-on', family: 'power-apps' },
  { skuPartNumber: 'POWERAPPS_PER_USER_ISVEMB', skuId: '2a6fb3c6-30cc-4558-a69d-032425c1a3ba', productName: 'Power Apps Premium embedded', tier: 'other', family: 'power-apps' },
  { skuPartNumber: 'POWERAPPS_PER_APP_IW', skuId: 'bf666882-9c9b-4b2e-aa2f-4789b0a52ba2', productName: 'PowerApps per app baseline access', tier: 'other', family: 'power-apps' },
  { skuPartNumber: 'POWERAPPS_INDIVIDUAL_USER', skuId: '87bbbc60-4754-4998-8c88-227dca264858', productName: 'Power Apps and Logic Flows', tier: 'other', family: 'both' },
]

const BY_PART_NUMBER = new Map(CATALOG.map((entry) => [entry.skuPartNumber.toLowerCase(), entry]))
const BY_SKU_ID = new Map(CATALOG.map((entry) => [entry.skuId.toLowerCase(), entry]))

/**
 * Service plans that carry per-user or per-app premium rights, used only when a SKU is
 * not in the catalog. Names are from the same Microsoft reference.
 */
const PREMIUM_PER_USER_PLANS = new Set(
  ['POWERAPPS_PER_USER', 'Flow_PowerApps_PerUser', 'FLOW_PER_USER', 'POWER_AUTOMATE_ATTENDED_RPA'].map((name) => name.toLowerCase()),
)
const PREMIUM_PER_APP_PLANS = new Set(['POWERAPPS_PER_APP', 'POWERAPPS_PER_APP_NEW', 'Flow_Per_APP'].map((name) => name.toLowerCase()))
const DYNAMICS_INCLUDED_PLAN = /^(powerapps|flow)_dyn_(apps|p2|team)(_gov)?$/i
const M365_SEEDED_PLAN = /^(powerapps|flow)_o365_(p1|p2|p3|s1)(_gov|_gcchigh)?$/i

interface ServicePlanLike {
  servicePlanName?: string | null
}

export interface SkuLike {
  skuId: string
  skuPartNumber: string
  servicePlans?: readonly ServicePlanLike[] | null
}

function familyFromPlans(names: readonly string[]): PowerPlatformLicenseFamily {
  const apps = names.some((name) => /powerapps|power_apps/i.test(name))
  const flows = names.some((name) => /flow|power_?automate/i.test(name))
  if (apps && flows) return 'both'
  return flows ? 'power-automate' : 'power-apps'
}

/**
 * Classifies one tenant SKU. Returns `null` when the SKU carries no Power Apps or
 * Power Automate rights, so callers can drop it from the report.
 */
export function classifySku(sku: SkuLike): SkuClassification | null {
  const entry = BY_SKU_ID.get(sku.skuId.toLowerCase()) ?? BY_PART_NUMBER.get(sku.skuPartNumber.toLowerCase())
  if (entry) {
    return { tier: entry.tier, family: entry.family, productName: entry.productName, basis: 'catalog' }
  }

  const names = (sku.servicePlans ?? [])
    .map((plan) => plan.servicePlanName?.trim() ?? '')
    .filter((name) => name.length > 0)
  if (names.length === 0) return null

  const family = familyFromPlans(names)
  const fallback = (tier: PowerPlatformLicenseTier): SkuClassification => ({
    tier,
    family,
    productName: sku.skuPartNumber,
    basis: 'service-plan',
  })

  if (names.some((name) => DYNAMICS_INCLUDED_PLAN.test(name))) return fallback('dynamics-included')
  if (names.some((name) => PREMIUM_PER_USER_PLANS.has(name.toLowerCase()))) return fallback('premium-per-user')
  if (names.some((name) => PREMIUM_PER_APP_PLANS.has(name.toLowerCase()))) return fallback('premium-per-app')
  if (names.some((name) => M365_SEEDED_PLAN.test(name))) return fallback('standard-included')
  return null
}

export function isReclaimableTier(tier: PowerPlatformLicenseTier): boolean {
  return RECLAIMABLE_TIERS.includes(tier)
}

/** The maintained entries, exposed for the catalog unit test and the documentation. */
export function listCatalogEntries(): readonly CatalogEntry[] {
  return CATALOG
}
