/** Browser-safe inventory contract. ARM credentials and raw provider properties never belong here. */
export type FoundryResourceType =
  | 'foundry'
  | 'project'
  | 'hub'
  | 'hub-project'
  | 'openai'
  | 'search'
  | 'ai-service'

export interface FoundryResource {
  id: string
  name: string
  type: string
  resourceType: FoundryResourceType
  resourceTypeLabel: string
  subscriptionId: string
  resourceGroup: string
  location: string
  parentId?: string
  parentName?: string
  accountName?: string
  projectName?: string
  endpoint?: string
  kind?: string
  sku?: {
    name?: string
    tier?: string
    size?: string
    family?: string
    capacity?: number
  }
  tags?: Record<string, string>
  properties?: {
    displayName?: string
    description?: string
    provisioningState?: string
    publicNetworkAccess?: string
    allowProjectManagement?: boolean
  }
}

export interface FoundryResourceInventory {
  value: FoundryResource[]
  partial: boolean
  warnings: string[]
}

export function isFoundryProject(resource: FoundryResource): boolean {
  return resource.resourceType === 'project' || resource.resourceType === 'hub-project'
}

/** These describe supported portal views, not the caller's upstream permissions. */
export function getFoundryResourceCapabilities(resource: FoundryResource) {
  const account = resource.resourceType === 'foundry' || resource.resourceType === 'openai'
  const accountProject = resource.resourceType === 'project' && !!resource.accountName
  return {
    deployments: account || accountProject,
    projects: resource.resourceType === 'foundry' || resource.resourceType === 'hub',
    // The portal's agent API accepts a Foundry project endpoint, not a classic ML workspace.
    agents: resource.resourceType === 'project' && !!resource.endpoint,
    models: account || accountProject,
    usage: account || accountProject || resource.resourceType === 'ai-service',
    details: isFoundryProject(resource),
  }
}
