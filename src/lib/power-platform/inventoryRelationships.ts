import { z } from 'zod'

export const relationshipFiltersSchema = z.object({
  asset: z.string().max(512).default(''),
  category: z.enum(['All', 'Apps', 'Flows', 'Agents', 'Environments']).default('All'),
  scenario: z.enum(['all', 'direct-line', 'owner-connections']).default('all'),
  includeDisabled: z.enum(['false', 'true']).default('false'),
}).strict()

export type RelationshipFilters = z.infer<typeof relationshipFiltersSchema>

export interface InventoryRule {
  id: string
  name: string
  enabled: boolean | null
  ruleSetVersion: string | null
  policyId: string | null
  lastModified: string | null
  clusterCategory: string | null
  configuration: unknown
}

export interface InventoryRelationship {
  tenantId: string
  assetId: string
  assetArmId: string
  assetName: string | null
  assetType: string
  environmentId: string | null
  environmentName: string | null
  environmentResolved: boolean
  environmentType: string | null
  environmentIsManaged: boolean | null
  environmentGroupId: string | null
  environmentGroupName: string | null
  groupResolved: boolean
  rules: InventoryRule[]
}

export interface InventoryRelationshipReport {
  data: InventoryRelationship[]
  resultTruncated: boolean
  retrievedAt: string
  tenantId: string
}

export const RELATIONSHIP_PREVIEW_NOTICE =
  'Environment group rule inventory is in private preview and requires tenant enablement. ' +
  'Inventory changes are delayed. No returned rules does not prove that no rules are configured. ' +
  'These relationships do not calculate effective policy or compliance across other governance layers.'
