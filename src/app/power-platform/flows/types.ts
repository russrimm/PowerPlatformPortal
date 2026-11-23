import type { DesktopFlowListItem } from './components/DesktopFlowDetailsModal'

export interface Environment {
  name: string
  properties?: {
    displayName?: string
    linkedEnvironmentMetadata?: { instanceUrl?: string }
    [key: string]: unknown
  }
  [key: string]: unknown
}

export interface Flow {
  name: string
  workflowId?: string
  statusCode?: string
  stateCode?: string
  modernFlowType?: string
  description?: string
  createdOn?: string
  modifiedOn?: string
  properties?: {
    displayName?: string
    state?: string
    definition?: Record<string, unknown>
    flowLastRunTime?: string
    description?: string
    [key: string]: unknown
  }
  [key: string]: unknown
}

export interface EnvironmentsResponse { value?: Environment[] }
export interface FlowsResponse { value?: Flow[] }
export interface DesktopFlowsResponse { value?: DesktopFlowListItem[] }
export interface ConnectorResponse { value?: { name?: string; id?: string; type?: string; properties?: Record<string, unknown>; [key: string]: unknown }[] }
export type FlowView = 'cloud' | 'desktop'
export type FlowListItem = Flow | DesktopFlowListItem
