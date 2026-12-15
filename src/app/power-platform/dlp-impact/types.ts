export type DlpClassification = 'General' | 'Confidential' | 'Blocked'

export interface ConnectorVerdict {
  key: string
  connectorId: string
  displayName: string
  kind: 'certified' | 'custom' | 'http' | 'virtual' | 'unknown'
  classification: DlpClassification
  fromDefaultGroup: boolean
}

export interface ResourceImpact {
  resourceId: string
  resourceName: string
  resourceType: 'Flow' | 'CanvasApp' | 'CodeApp' | 'Agent' | 'DesktopFlow'
  environmentId: string
  environmentName?: string
  owner?: string
  state?: string
  connectors: ConnectorVerdict[]
  exempt: boolean
  reliesOnDefaultGroup: boolean
  classic: {
    violated: boolean
    reason: string
    blockedConnectors: string[]
    groupsInPlay: DlpClassification[]
  }
  granular: { violated: boolean; reasons: string[] }
  acp: { violated: boolean; reason: string; skippedConnectors: string[] }
  impacted: boolean
  impactSources: string[]
  notes: string[]
}

export interface ImpactEnvironment {
  id: string
  displayName: string
  sku?: string
  hasDataverse: boolean
  acp: { assigned: boolean; enforcementMode?: 'Mixed' | 'AcpOnly'; allowedConnectorCount?: number }
}

export interface ImpactResponse {
  policy: {
    name: string
    displayName: string
    scope: 'AllEnvironments' | 'OnlyEnvironments' | 'ExceptEnvironments'
    scopedEnvironmentIds: string[]
    defaultClassification: DlpClassification
    defaultClassificationLabel: string
    classifiedConnectorCounts: { business: number; nonBusiness: number; blocked: number }
  }
  environments: ImpactEnvironment[]
  granularRulesAvailable: boolean
  exemptResourceCount: number
  summary: {
    totalResources: number
    evaluatedResources: number
    impactedResources: number
    impactedByDlp: number
    impactedByGranularDlp: number
    impactedByAcp: number
    exemptResources: number
    impactedViaDefaultGroup: number
    resourcesWithoutConnectors: number
    byType: Record<string, number>
  }
  results: ResourceImpact[]
  warnings: string[]
}

export interface DlpPolicyListItem {
  name?: string
  displayName?: string
  environmentType?: string
}

export const CLASSIFICATION_LABEL: Record<DlpClassification, string> = {
  Confidential: 'Business',
  General: 'Non-Business',
  Blocked: 'Blocked',
}

export const RESOURCE_TYPE_LABEL: Record<ResourceImpact['resourceType'], string> = {
  Flow: 'Cloud flow',
  CanvasApp: 'Canvas app',
  CodeApp: 'Code app',
  Agent: 'Copilot Studio agent',
  DesktopFlow: 'Desktop flow',
}
