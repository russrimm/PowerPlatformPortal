export interface BotComponent {
  botcomponentid?: string
  name?: string
  componenttype?: number
  'componenttype@OData.Community.Display.V1.FormattedValue'?: string
  componenttype_formatted?: string | null
  category?: string
  language?: string | number | null
  description?: string
  schemaname?: string | null
  statecode?: number | null
  statuscode?: number | null
  componentstate?: number | null
  ismanaged?: boolean | null
  reusepolicy?: number | null
  helplink?: string | null
  iconurl?: string | null
  createdon?: string | null
  modifiedon?: string | null
  ownerId?: string | null
  ownerDisplayName?: string | null
  createdByDisplayName?: string | null
  modifiedByDisplayName?: string | null
  content?: string
  data?: string
}

// Source: https://learn.microsoft.com/en-us/power-apps/developer/data-platform/webapi/reference/bot
export interface Bot {
  botid?: string
  name?: string
  schemaname?: string
  // Lifecycle
  statecode?: number                                          // 0=Active 1=Inactive
  'statecode@OData.Community.Display.V1.FormattedValue'?: string
  statuscode?: number                                         // 1=Provisioned 2=Deprovisioned 3=Provisioning 4=ProvisionFailed 5=MissingLicense
  'statuscode@OData.Community.Display.V1.FormattedValue'?: string
  createdon?: string
  modifiedon?: string
  publishedon?: string
  'publishedon@OData.Community.Display.V1.FormattedValue'?: string
  // Ownership
  _ownerid_value?: string
  '_ownerid_value@OData.Community.Display.V1.FormattedValue'?: string
  ownerid?: { fullname?: string; systemuserid?: string }
  _createdby_value?: string
  '_createdby_value@OData.Community.Display.V1.FormattedValue'?: string
  _modifiedby_value?: string
  '_modifiedby_value@OData.Community.Display.V1.FormattedValue'?: string
  publishedby?: { fullname?: string }
  _publishedby_value?: string
  '_publishedby_value@OData.Community.Display.V1.FormattedValue'?: string
  // Runtime
  runtimeprovider?: number                                    // 0=Power Virtual Agents 1=Nuance Mix Shell
  'runtimeprovider@OData.Community.Display.V1.FormattedValue'?: string
  // Language
  language?: number                                           // LCID of primary language
  'language@OData.Community.Display.V1.FormattedValue'?: string
  // Security & access
  authenticationmode?: number                                 // 0=Unspecified 1=None 2=Integrated 3=Custom AAD 4=Generic OAuth2
  'authenticationmode@OData.Community.Display.V1.FormattedValue'?: string
  authenticationtrigger?: number                              // 0=As Needed 1=Always
  'authenticationtrigger@OData.Community.Display.V1.FormattedValue'?: string
  accesscontrolpolicy?: number                                // 0=Any 1=Copilot readers 2=Group membership 3=Any(multi-tenant)
  'accesscontrolpolicy@OData.Community.Display.V1.FormattedValue'?: string
  authorizedsecuritygroupids?: string                         // comma-delimited AAD group IDs
  ismanaged?: boolean                                         // part of a managed solution
  origin?: string                                             // authoring/source origin
  componentstate?: number                                     // 0=Published 1=Unpublished 2=Deleted 3=Deleted Unpublished
  solutionid?: string
  supportedlanguages?: string
  // Config (large fields — only include when needed)
  template?: string
  configuration?: string
  components?: BotComponent[]
}

export interface BotsModalProps {
  isOpen: boolean
  onClose: () => void
  bots: Bot[]
  title: string
  error: string | null
  environmentId?: string
  instanceUrl?: string | null
}

export type AnalyticsCallState = {
  loading: boolean
  error: string | null
  data: any | null
}

export type BotAnalyticsState = {
  conversation?: AnalyticsCallState
  session?: AnalyticsCallState
  topics?: AnalyticsCallState
  csat?: AnalyticsCallState
}

export type ConnectionRefInfo = {
  connectorid: string | null
  displayname: string | null
  statecode: number | null
  id: string | null
}

export type ConnectionRefMap = Record<string, ConnectionRefInfo>

export type ExtractedConnRef = {
  logicalName: string
  apiName: string | null
}

export type ConversationPoint = {
  label: string
  value: number
}

export type QuarantineStatus = {
  isQuarantined: boolean
  loading: boolean
  // The current state could not be read (a failed request, a missing consent, or
  // an agent Copilot Studio does not track). Showing "Active" in that case would
  // assert a posture the portal has not confirmed, so the UI shows "Unknown".
  unknown?: boolean
}

// Source: https://learn.microsoft.com/en-us/rest/api/power-platform/copilotstudio/bots/set-connector-consent-bypass
export type ConsentBypassStatus = {
  adminConsentBypass: boolean
  loading: boolean
  // The current value could not be read (for example, Power Platform API admin
  // consent is missing). Rendering "Disabled" in that case would assert a
  // security posture the portal has not actually confirmed.
  unknown: boolean
}
