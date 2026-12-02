/**
 * What Setup verification knows about the portal, in one place.
 *
 * - `AREAS`: the sections of docs/LIVE-ACCEPTANCE.md. An area's `id` is the
 *   heading's anchor, and a docs guard test fails if one goes missing.
 * - `RESOURCES`: the Microsoft services the portal asks for delegated tokens.
 * - `PROBES`: the automated, read-only checks and what each one does.
 * - `MANUAL_STEPS`: steps this page lists but never runs, because they write,
 *   cost money, change state or need a person.
 * - `INVENTORY`: every integration and feature area, derived from the routes,
 *   token helpers and settings in this repository.
 *
 * Safe for client and server code. Nothing here is a secret.
 */

import type { ProbeRequirement, RiskClass, SetupVerificationCatalog } from './types'

export interface Area {
  id: string
  title: string
}

export const AREAS: readonly Area[] = [
  { id: 'sign-in-account-switching-and-tenant-persistence', title: 'Sign-in, account switching and tenant persistence' },
  { id: 'environments-inventory-agents-reports-and-exports', title: 'Environments, inventory, agents, reports and exports' },
  { id: 'apps-flows-and-dataverse', title: 'Apps, flows and Dataverse' },
  { id: 'copilot-credit-reports', title: 'Copilot credit reports' },
  { id: 'settings-approvals-callbacks-and-alerts', title: 'Settings, approvals, callbacks and alerts' },
  { id: 'governance-and-provider-writes', title: 'Governance and provider writes' },
  { id: 'assistant-inference', title: 'Assistant inference' },
  { id: 'managed-apps', title: 'Managed Apps' },
  { id: 'storage-restart-durability-redis-and-cosmos-db', title: 'Storage restart durability (Redis and Cosmos DB)' },
  { id: 'environment-telemetry', title: 'Environment telemetry' },
  { id: 'microsoft-purview', title: 'Microsoft Purview' },
]

export const AREA_TITLES: Readonly<Record<string, string>> = Object.fromEntries(AREAS.map(area => [area.id, area.title]))

export const RESOURCE_IDS = [
  'graph',
  'powerAppsService',
  'powerPlatformApi',
  'flowService',
  'dataverse',
  'arm',
  'logAnalytics',
  'pva',
  'purview',
  'cognitiveServices',
] as const
export type ResourceId = (typeof RESOURCE_IDS)[number]

export interface Resource {
  id: ResourceId
  name: string
  /**
   * The audience the portal requests. Each value is a key `accessState` knows, so
   * a missing grant is explained by name. The Dataverse value is a documented
   * placeholder: real hosts name an organization and are never shown.
   */
  audience: string
  /** The first-party application ID, only where this repository or its docs already state it. */
  appId: string | null
  /** The delegated permission an administrator approves, as the permissions guide states it. */
  delegated: string
}

export const RESOURCES: Readonly<Record<ResourceId, Resource>> = {
  graph: {
    id: 'graph', name: 'Microsoft Graph', audience: 'https://graph.microsoft.com/.default', appId: null,
    delegated: 'User.Read at sign-in; feature-appropriate read scopes',
  },
  powerAppsService: {
    id: 'powerAppsService', name: 'PowerApps Service', audience: 'https://service.powerapps.com/.default',
    appId: '475226c6-020e-4fb2-8a90-7a972cbfc1d4', delegated: 'user_impersonation',
  },
  powerPlatformApi: {
    id: 'powerPlatformApi', name: 'Power Platform API', audience: 'https://api.powerplatform.com/.default',
    appId: '8578e004-a5c6-46e7-913e-12f58912df43', delegated: 'Granular scopes such as ResourceQuery.Resources.Read',
  },
  flowService: {
    id: 'flowService', name: 'Microsoft Flow Service', audience: 'https://service.flow.microsoft.com//.default',
    appId: '7df0a125-d3be-4c96-aa54-591f83ff541c', delegated: 'Flows.Read.All (Flows.Manage.All only to delete or share)',
  },
  dataverse: {
    id: 'dataverse', name: 'Dataverse', audience: 'https://org.crm.dynamics.com/.default',
    appId: '00000007-0000-0000-c000-000000000000', delegated: 'user_impersonation, tenant-wide',
  },
  arm: {
    id: 'arm', name: 'Azure Service Management', audience: 'https://management.azure.com/.default', appId: null,
    delegated: 'user_impersonation',
  },
  logAnalytics: {
    id: 'logAnalytics', name: 'Azure Monitor Logs', audience: 'https://api.loganalytics.io/.default', appId: null,
    delegated: 'Data.Read',
  },
  pva: {
    id: 'pva', name: 'Power Virtual Agents (Copilot Studio)', audience: '96ff4394-9197-43aa-b393-6a41652e21f8/.default',
    appId: '96ff4394-9197-43aa-b393-6a41652e21f8', delegated: 'user_impersonation, provider-approved',
  },
  purview: {
    id: 'purview', name: 'Microsoft Purview', audience: 'https://purview.azure.net/.default',
    appId: '73c2949e-da2d-457a-9607-fcc665198967', delegated: 'Purview.DelegatedAccess',
  },
  cognitiveServices: {
    id: 'cognitiveServices', name: 'Azure AI inference', audience: 'https://cognitiveservices.azure.com/.default', appId: null,
    delegated: 'Delegated access plus an Azure RBAC inference role',
  },
}

/** Delegated scopes a token's `scp` claim is checked for. Only names from the permissions guide. */
export interface ScopeExpectation {
  /** Without these the feature cannot work. */
  required: readonly string[]
  /** Nice to have: their absence is reported as partial coverage, not a failure. */
  recommended: readonly string[]
}

export const SCOPE_EXPECTATIONS: Readonly<Partial<Record<ResourceId, ScopeExpectation>>> = {
  graph: { required: ['User.Read'], recommended: [] },
  powerAppsService: { required: ['user_impersonation'], recommended: [] },
  powerPlatformApi: {
    required: ['ResourceQuery.Resources.Read'],
    recommended: [
      'EnvironmentManagement.Environments.Read',
      'EnvironmentManagement.Settings.Read',
      'Licensing.Allocations.Read',
      'Licensing.BillingPolicies.Read',
      'Connectivity.Connectors.Read',
    ],
  },
  flowService: { required: ['Flows.Read.All'], recommended: ['Flows.Manage.All'] },
  arm: { required: ['user_impersonation'], recommended: [] },
  logAnalytics: { required: ['Data.Read'], recommended: [] },
  purview: { required: ['Purview.DelegatedAccess'], recommended: [] },
}

/** Entra directory roles that may generate Copilot credit reports (template IDs, stable across tenants). */
export const CREDIT_REPORT_ADMIN_ROLES: Readonly<Record<string, string>> = {
  '62e90394-69f5-4237-9190-012177145e10': 'Global Administrator',
  '11648597-926c-4cf3-9c36-bcebb0ba8dcc': 'Power Platform Administrator',
  '44367163-eba1-44c3-98af-f5787879f96a': 'Dynamics 365 Administrator',
}

export interface ProbeDefinition {
  id: string
  label: string
  /** What the page calls the thing in an access message: "Showing {subject} needs ...". */
  subject: string
  area: string
  requirement: ProbeRequirement
  /** The service this probe obtains a delegated token for, when it does. */
  resource?: ResourceId
  /** Probes that must finish first. Order only: a probe still decides for itself what to do. */
  after: readonly string[]
  /** One sentence for the docs and the page: exactly what the probe does. */
  does: string
  risk: RiskClass
}

export const PROBES: readonly ProbeDefinition[] = [
  {
    id: 'sign-in', label: 'Signed-in identity and tenant binding', subject: 'your signed-in session',
    area: AREAS[0].id, requirement: 'core', after: [], risk: 'read-only',
    does: 'Checks the session, the verified organization, the selected tenant and which tokens exist. Reports yes or no only.',
  },
  {
    id: 'config-auth', label: 'Sign-in configuration', subject: 'sign-in settings',
    area: AREAS[0].id, requirement: 'core', after: [], risk: 'read-only',
    does: 'Checks that the sign-in settings are present and that AUTH_URL matches the address of this page. Reports presence only.',
  },
  {
    id: 'graph', label: 'Microsoft Graph', subject: 'Microsoft Graph data',
    area: AREAS[0].id, requirement: 'core', resource: 'graph', after: ['sign-in'], risk: 'read-only',
    does: 'Acquires a Graph token, checks it belongs to the signed-in organization, and reads the signed-in user (GET /me, id only).',
  },
  {
    id: 'power-apps-bap', label: 'Environment discovery (PowerApps Service, BAP)', subject: 'environment discovery',
    area: AREAS[1].id, requirement: 'core', resource: 'powerAppsService', after: ['sign-in'], risk: 'read-only',
    does: 'Acquires a PowerApps Service token and lists environments through the admin BAP endpoint (GET). Keeps one environment for the checks that follow.',
  },
  {
    id: 'power-platform-api', label: 'Power Platform API (Resource Query)', subject: 'Power Platform inventory',
    area: AREAS[1].id, requirement: 'core', resource: 'powerPlatformApi', after: ['sign-in'], risk: 'read-only',
    does: 'Acquires a Power Platform API token, lists which granular scopes it carries, and runs one top-1 Resource Query (a documented read-only POST).',
  },
  {
    id: 'arm', label: 'Azure Resource Manager', subject: 'Azure subscriptions',
    area: AREAS[1].id, requirement: 'feature', resource: 'arm', after: ['sign-in'], risk: 'read-only',
    does: 'Acquires an Azure Resource Manager token, which is where interactive MFA shows up, and lists subscriptions (GET, status only).',
  },
  {
    id: 'pva', label: 'Copilot Studio agent configuration (Power Virtual Agents)', subject: 'Copilot Studio agent configuration',
    area: AREAS[1].id, requirement: 'optional', resource: 'pva', after: ['sign-in'], risk: 'read-only',
    does: 'Acquires a Power Virtual Agents token only. No call is made, because every endpoint needs a specific environment.',
  },
  {
    id: 'flow-service', label: 'Power Automate (Flow Service)', subject: 'Power Automate flows',
    area: AREAS[2].id, requirement: 'feature', resource: 'flowService', after: ['sign-in', 'power-apps-bap'], risk: 'read-only',
    does: 'Acquires a Flow Service token, checks Flows.Read.All and Flows.Manage.All, and lists at most one flow in the sampled environment (GET, status only).',
  },
  {
    id: 'dataverse', label: 'Dataverse', subject: 'Dataverse data',
    area: AREAS[2].id, requirement: 'feature', resource: 'dataverse', after: ['sign-in', 'power-apps-bap'], risk: 'read-only',
    does: 'Acquires a Dataverse token for the sampled environment and calls WhoAmI (GET, status only). One environment is sampled.',
  },
  {
    id: 'credit-readiness', label: 'Copilot credit report readiness', subject: 'Copilot credit report access',
    area: AREAS[3].id, requirement: 'feature', resource: 'powerPlatformApi', after: ['sign-in', 'power-platform-api'], risk: 'read-only',
    does: 'Reuses the Power Platform API token and checks it carries an administrator role the report API requires. It never submits, polls or downloads a report.',
  },
  {
    id: 'config-human-review', label: 'Human review connector secret', subject: 'human review callbacks',
    area: AREAS[4].id, requirement: 'feature', after: [], risk: 'read-only',
    does: 'Checks that PORTAL360_HITL_CONNECTOR_SECRET is set. Reports presence only; callbacks are a manual step.',
  },
  {
    id: 'config-alerts', label: 'Alert notifications and scheduled jobs', subject: 'alert notifications',
    area: AREAS[4].id, requirement: 'optional', after: [], risk: 'read-only',
    does: 'Checks whether the alert webhook and the scheduler secret are set. Reports presence only; nothing is sent.',
  },
  {
    id: 'config-assistant', label: 'Assistant settings', subject: 'the assistant',
    area: AREAS[6].id, requirement: 'optional', after: [], risk: 'read-only',
    does: 'Checks that the assistant endpoint and deployment are both set. Reports presence only; inference is a manual step.',
  },
  {
    id: 'config-managed-apps', label: 'Managed Apps settings', subject: 'Managed Apps',
    area: AREAS[7].id, requirement: 'optional', after: [], risk: 'read-only',
    does: 'Checks that the worker and generation settings are set. Reports presence only; the worker is a manual step.',
  },
  {
    id: 'storage-redis', label: 'Redis', subject: 'Redis',
    area: AREAS[8].id, requirement: 'feature', after: [], risk: 'read-only',
    does: 'Reuses the storage health classifier: writes, reads and deletes one short-lived canary key.',
  },
  {
    id: 'storage-cosmos', label: 'Cosmos DB', subject: 'Cosmos DB',
    area: AREAS[8].id, requirement: 'feature', after: [], risk: 'read-only',
    does: 'Reuses the storage health classifier: reads the database and containers and point-reads a missing item. Writes nothing.',
  },
  {
    id: 'storage-app-data', label: 'Local data files (App_Data)', subject: 'local data files',
    area: AREAS[8].id, requirement: 'feature', after: [], risk: 'read-only',
    does: 'Reuses the storage health classifier: writes and deletes one canary file and checks the data files still parse.',
  },
  {
    id: 'storage-history', label: 'Storage history files', subject: 'storage history files',
    area: AREAS[8].id, requirement: 'optional', after: [], risk: 'read-only',
    does: 'Reuses the storage health classifier for the storage history directory.',
  },
  {
    id: 'storage-runtime', label: 'Fallbacks seen by this process', subject: 'storage fallbacks',
    area: AREAS[8].id, requirement: 'feature', after: [], risk: 'read-only',
    does: 'Reports whether this process has fallen back to memory or failed a write since it started.',
  },
  {
    id: 'app-insights', label: 'Application Insights queries (Azure Monitor Logs)', subject: 'Application Insights queries',
    area: AREAS[9].id, requirement: 'optional', resource: 'logAnalytics', after: ['sign-in'], risk: 'read-only',
    does: 'Acquires an Azure Monitor Logs token and checks Data.Read. No query is run, because every query needs a resource you choose.',
  },
  {
    id: 'purview', label: 'Microsoft Purview data governance', subject: 'Microsoft Purview data',
    area: AREAS[10].id, requirement: 'optional', resource: 'purview', after: ['sign-in'], risk: 'read-only',
    does: 'Acquires an Azure Purview token and checks Purview.DelegatedAccess. No call is made, because roles are per collection.',
  },
]

export const PROBE_BY_ID: Readonly<Record<string, ProbeDefinition>> = Object.fromEntries(PROBES.map(probe => [probe.id, probe]))

export interface ManualStep {
  id: string
  label: string
  area: string
  risk: RiskClass
  requirement: ProbeRequirement
}

/** Listed on the page as "not run". Each has a section in docs/LIVE-ACCEPTANCE.md. */
export const MANUAL_STEPS: readonly ManualStep[] = [
  { id: 'manual-account-switching', label: 'Account switching, refresh and tenant persistence', area: AREAS[0].id, risk: 'read-only', requirement: 'core' },
  { id: 'manual-inventory-exports', label: 'Inventory, environments, agents and report exports', area: AREAS[1].id, risk: 'read-only', requirement: 'core' },
  { id: 'manual-credit-report-job', label: 'Credit report submit, status, resume and download', area: AREAS[3].id, risk: 'async-job', requirement: 'feature' },
  { id: 'manual-credit-import', label: 'Credit report import and coverage semantics', area: AREAS[3].id, risk: 'write', requirement: 'feature' },
  { id: 'manual-settings-approvals', label: 'Saved settings, approvals, callbacks and alerts', area: AREAS[4].id, risk: 'write', requirement: 'feature' },
  { id: 'manual-governance-writes', label: 'Governance and provider writes (disposable environment only)', area: AREAS[5].id, risk: 'write', requirement: 'optional' },
  { id: 'manual-assistant', label: 'Assistant inference', area: AREAS[6].id, risk: 'write', requirement: 'optional' },
  { id: 'manual-managed-apps', label: 'Managed Apps worker and generation', area: AREAS[7].id, risk: 'async-job', requirement: 'optional' },
  { id: 'manual-restart-durability', label: 'Restart durability of Redis and Cosmos DB data', area: AREAS[8].id, risk: 'write', requirement: 'feature' },
  { id: 'manual-environment-telemetry', label: 'Environment telemetry page', area: AREAS[9].id, risk: 'read-only', requirement: 'optional' },
  { id: 'manual-purview', label: 'Microsoft Purview page', area: AREAS[10].id, risk: 'read-only', requirement: 'optional' },
]

/** Fixed notes about what a run cannot prove. Shown on the page and in the copied summary. */
export const LIMITS: readonly string[] = [
  'Passed means a read-only check succeeded just now, for this account, in the organization you signed in to. It does not prove the manual steps, other accounts, other roles or other environments.',
  'Token checks ask Microsoft for a delegated token on your behalf. They grant no consent, change no role and call no write endpoint.',
  'Environment-scoped checks (flows, Dataverse) sample one environment, so they show partial coverage by design.',
  'Copilot credit reports are never submitted, polled or downloaded here. Readiness is a token and role check only.',
  'Writes, approvals, callbacks, assistant inference and the Managed Apps worker are manual steps in docs/LIVE-ACCEPTANCE.md.',
  'A selected secondary tenant is never checked with the signed-in organization\'s tokens. Its delegated checks fail explicitly.',
]

export function getSetupVerificationCatalog(): SetupVerificationCatalog {
  return {
    version: 1,
    probes: [
      ...PROBES.map(probe => ({
        id: probe.id, area: probe.area, label: probe.label, requirement: probe.requirement, automated: true, risk: probe.risk,
      })),
      ...MANUAL_STEPS.map(step => ({
        id: step.id, area: step.area, label: step.label, requirement: step.requirement, automated: false, risk: step.risk,
      })),
    ],
    limits: [...LIMITS],
  }
}

export interface InventoryEntry {
  id: string
  name: string
  /** The docs/LIVE-ACCEPTANCE.md section that covers it. */
  area: string
  pages: readonly string[]
  apiRoutes: readonly string[]
  /** The portal permission the routes check, as the code states it. */
  permission: string
  resources: readonly ResourceId[]
  consent: string
  mfa: string
  /** Settings the feature reads, by name. Never values. */
  envFlags: readonly string[]
  store: string
  risk: readonly RiskClass[]
  /** Automated probes that cover part of it. Empty means manual only. */
  probes: readonly string[]
  /** `main-only` entries come from commits that are not in this branch yet. */
  availability: 'branch' | 'main-only'
}

export const INVENTORY: readonly InventoryEntry[] = [
  {
    id: 'sign-in-tenants', name: 'Sign-in, accounts and tenants', area: AREAS[0].id,
    pages: ['/', '/profile', '/multi-tenant/admin'],
    apiRoutes: ['/api/auth/[...nextauth]', '/api/auth/check', '/api/graph/me', '/api/multi-tenant/active-tenant', '/api/multi-tenant/tenants', '/api/multi-tenant/roles'],
    permission: 'Sign-in; rbac.manage for tenant registration and role overrides',
    resources: ['graph'],
    consent: 'Delegated Graph User.Read plus openid, profile, email and offline_access at sign-in. Tenant admission and per-tenant roles are portal configuration, not consent.',
    mfa: 'Per Conditional Access at sign-in',
    envFlags: ['AUTH_URL', 'AUTH_SECRET', 'AZURE_TENANT_ID', 'AZURE_CLIENT_ID', 'AZURE_CLIENT_SECRET', 'AUTH_SIGNIN_TENANT_ID', 'AUTH_COOKIE_NAMESPACE', 'RBAC_DEFAULT_ROLE'],
    store: 'Sessions: Redis, else process memory. Tenants and roles: App_Data files (single writer).',
    risk: ['read-only', 'write'], probes: ['sign-in', 'config-auth', 'graph'], availability: 'branch',
  },
  {
    id: 'environments-inventory', name: 'Environments, inventory and agents', area: AREAS[1].id,
    pages: ['/power-platform', '/power-platform/environments', '/power-platform/inventory-reports', '/power-platform/copilot-studio'],
    apiRoutes: ['/api/power-platform/environments', '/api/power-platform/inventory', '/api/power-platform/inventory-query', '/api/power-platform/inventory-reports/[reportId]', '/api/power-platform/copilot-studio/agents'],
    permission: 'Sign-in for reads; portal.write for environment and agent changes',
    resources: ['powerAppsService', 'powerPlatformApi', 'arm', 'pva', 'dataverse'],
    consent: 'Delegated PowerApps Service user_impersonation (environment discovery), Power Platform API ResourceQuery.Resources.Read and related read scopes, Azure Service Management user_impersonation for ARM-backed reports.',
    mfa: 'ARM-backed reports (M365 agent flows) can require interactive MFA (AADSTS50076, S2S33107)',
    envFlags: [],
    store: 'Response cache (process memory, Redis when available). Nothing is persisted.',
    risk: ['read-only', 'write'], probes: ['power-apps-bap', 'power-platform-api', 'arm', 'pva'], availability: 'branch',
  },
  {
    id: 'data-policies-connectors', name: 'Data policies, connectors and impact analysis', area: AREAS[1].id,
    pages: ['/power-platform/dlp-policies', '/power-platform/dlp-impact', '/power-platform/connectors'],
    apiRoutes: ['/api/power-platform/dlp-policies', '/api/power-platform/dlp-impact', '/api/power-platform/connectors'],
    permission: 'Sign-in for policies and connectors; portal.read for impact analysis',
    resources: ['powerAppsService', 'powerPlatformApi'],
    consent: 'PowerApps Service user_impersonation and the Power Platform API read scopes. This portal reads data policies; it does not create them.',
    mfa: 'Not expected',
    envFlags: [],
    store: 'Nothing is persisted',
    risk: ['read-only'], probes: ['power-apps-bap'], availability: 'branch',
  },
  {
    id: 'apps-flows-dataverse', name: 'Apps, flows and Dataverse', area: AREAS[2].id,
    pages: ['/power-platform/flows', '/power-platform/apps', '/power-platform/dataverse-admin', '/power-platform/dataverse-analytics', '/power-platform/dataverse-storage'],
    apiRoutes: ['/api/power-platform/flows', '/api/power-platform/flows-legacy', '/api/power-platform/flow-runs', '/api/power-platform/apps', '/api/power-platform/dataverse/whoami', '/api/power-platform/dataverse/query'],
    permission: 'Sign-in for reads; portal.write for flow and Dataverse changes',
    resources: ['powerPlatformApi', 'flowService', 'dataverse', 'powerAppsService'],
    consent: 'Flow Service Flows.Read.All (Flows.Manage.All only to delete or share). Dataverse user_impersonation, granted once per organization. Dataverse security roles are separate and per environment.',
    mfa: 'Not expected',
    envFlags: ['DATAVERSE_TENANT_ID', 'DATAVERSE_CLIENT_ID', 'DATAVERSE_CLIENT_SECRET'],
    store: 'Nothing is persisted. The optional Dataverse application identity is never a fallback for a signed-in user.',
    risk: ['read-only', 'write'], probes: ['flow-service', 'dataverse'], availability: 'branch',
  },
  {
    id: 'copilot-credit-reports', name: 'Copilot credit reports and pay-as-you-go guardrails', area: AREAS[3].id,
    pages: ['/power-platform/copilot-studio/credit-governance', '/power-platform/licensing/payg-guardrails'],
    apiRoutes: ['/api/power-platform/copilot-studio/licensing-reports', '/api/power-platform/licensing/copilot-credits', '/api/power-platform/licensing/payg-guardrails'],
    permission: 'reports.view for report submit, status and download; portal.write for guardrail changes',
    resources: ['powerPlatformApi', 'arm'],
    consent: 'Power Platform API delegated .default and an authorized delegated Global, Power Platform or Dynamics 365 administrator. Service principals are not supported.',
    mfa: 'Pay-as-you-go spend reads use Azure Resource Manager and can require MFA',
    envFlags: ['COSMOS_DB_ENDPOINT', 'COSMOS_DB_PAYG_GUARDRAILS_CONTAINER_ID'],
    store: 'Guardrails and credit imports: Cosmos DB, else App_Data JSON',
    risk: ['async-job', 'write'], probes: ['credit-readiness'], availability: 'branch',
  },
  {
    id: 'settings-approvals-alerts', name: 'Settings, approvals, callbacks and alerts', area: AREAS[4].id,
    pages: ['/power-platform/governance/human-review', '/power-platform/governance/alerts', '/power-platform/governance/admin-activity'],
    apiRoutes: ['/api/user-settings', '/api/hitl/requests', '/api/hitl/requests/$subscriptions', '/api/power-platform/alerts', '/api/power-platform/alerts/test', '/api/power-platform/alerts/run', '/api/power-platform/admin-activity/freeze-windows'],
    permission: 'portal.read for settings and the review queue; portal.write to respond, change alerts and freeze windows',
    resources: [],
    consent: 'None. The human review connector authenticates with a shared secret and scheduled runs with another.',
    mfa: 'Not applicable',
    envFlags: ['COSMOS_DB_ENDPOINT', 'REDIS_URL', 'PORTAL360_HITL_CONNECTOR_SECRET', 'PORTAL360_CRON_SECRET', 'PORTAL360_ALERT_WEBHOOK_URL', 'PORTAL360_ALERT_WEBHOOK_FORMAT', 'PORTAL360_ALERT_WEBHOOK_ALLOWED_HOSTS', 'CHANGE_FREEZE_WINDOWS_JSON'],
    store: 'Settings and audit: Cosmos DB. Review requests: Redis. Alert settings: Cosmos DB, else App_Data. Freeze windows: Cosmos DB, else memory.',
    risk: ['write'], probes: ['config-human-review', 'config-alerts'], availability: 'branch',
  },
  {
    id: 'audit-drift-posture', name: 'Admin activity, tenant drift and posture', area: AREAS[4].id,
    pages: ['/power-platform/governance/admin-activity', '/power-platform/tenant-drift'],
    apiRoutes: ['/api/power-platform/admin-activity', '/api/power-platform/posture', '/api/power-platform/tenant-drift', '/api/power-platform/tenant-drift/baseline', '/api/power-platform/storage-history'],
    permission: 'audit.view for admin activity; portal.read to read drift and posture; portal.write to approve a baseline',
    resources: ['powerPlatformApi', 'powerAppsService'],
    consent: 'The same read scopes as environments and licensing',
    mfa: 'Not expected',
    envFlags: ['COSMOS_DB_ENDPOINT', 'PORTAL_STORAGE_HISTORY_DIR'],
    store: 'Drift, alert and audit data: Cosmos DB, else App_Data JSON. Storage history: files.',
    risk: ['read-only', 'write'], probes: [], availability: 'branch',
  },
  {
    id: 'governance-writes', name: 'Governance and provider writes', area: AREAS[5].id,
    pages: ['/power-platform/tenant-settings', '/power-platform/role-assignments', '/power-platform/governance/environment-policies', '/power-platform/governance/rule-based-policies', '/power-platform/governance/advanced-connector-policies', '/power-platform/licensing/billing-policies'],
    apiRoutes: ['/api/power-platform/tenant-settings', '/api/power-platform/environment-management-settings', '/api/power-platform/governance/rule-based-policies', '/api/power-platform/role-assignments', '/api/power-platform/flows/delete', '/api/power-platform/flows/share', '/api/power-platform/licensing/billing-policies'],
    permission: 'portal.write; rbac.manage to create an application user',
    resources: ['powerPlatformApi', 'powerAppsService', 'flowService'],
    consent: 'Write-capable delegated scopes (for example EnvironmentManagement.Settings.ReadWrite, Licensing.BillingPolicies.ReadWrite, Flows.Manage.All) plus the provider role. Read-only grants are not enough.',
    mfa: 'Possible',
    envFlags: [],
    store: 'Audit trail: Cosmos DB, best effort',
    risk: ['write'], probes: [], availability: 'branch',
  },
  {
    id: 'assistant', name: 'Portal assistant', area: AREAS[6].id,
    pages: [],
    apiRoutes: ['/api/chat'],
    permission: 'Sign-in; write tools need portal.write and explicit approval',
    resources: ['cognitiveServices', 'graph', 'powerPlatformApi', 'powerAppsService', 'dataverse'],
    consent: 'Delegated inference access plus an Azure RBAC inference role. Tool calls use the signed-in user\'s own Power Platform and Dataverse tokens.',
    mfa: 'Not expected',
    envFlags: ['AZURE_ENDPOINT', 'AZURE_AI_DEPLOYMENT'],
    store: 'Nothing is persisted',
    risk: ['write'], probes: ['config-assistant'], availability: 'branch',
  },
  {
    id: 'managed-apps', name: 'Managed Apps', area: AREAS[7].id,
    pages: ['/power-platform/managed-apps'],
    apiRoutes: ['/api/managed-apps', '/api/managed-apps/config', '/api/managed-apps/[id]', '/api/managed-apps/[id]/deploy'],
    permission: 'portal.write',
    resources: ['cognitiveServices'],
    consent: 'Inference access for the generation endpoint; the dedicated worker has its own sign-in and enrollment (see the worker runbook)',
    mfa: 'Not applicable',
    envFlags: ['MANAGED_APPS_AI_ENDPOINT', 'MANAGED_APPS_AI_MODEL', 'MANAGED_APPS_WORKER_URL', 'MANAGED_APPS_WORKER_SECRET', 'MANAGED_APPS_TENANT_ID', 'MANAGED_APPS_USER_ID', 'MANAGED_APPS_ENVIRONMENT_ID', 'MANAGED_APPS_PLAYER_ORIGIN'],
    store: 'Drafts and claims are kept through the worker contract; see docs/managed-apps.md',
    risk: ['async-job', 'write'], probes: ['config-managed-apps'], availability: 'branch',
  },
  {
    id: 'storage', name: 'Storage durability and health', area: AREAS[8].id,
    pages: ['/multi-tenant/admin'],
    apiRoutes: ['/api/admin/storage-health'],
    permission: 'rbac.manage',
    resources: [],
    consent: 'None. Redis and Cosmos DB use the runtime identity; Cosmos DB needs the Data Contributor data-plane role.',
    mfa: 'Not applicable',
    envFlags: ['REDIS_URL', 'AZURE_REDIS_CONNECTION_STRING', 'AZURE_REDIS_HOST', 'AZURE_REDIS_USE_ENTRA_ID', 'COSMOS_DB_ENDPOINT', 'COSMOS_DB_DATABASE_ID', 'PORTAL_STORAGE_HISTORY_DIR', 'PORTAL360_REQUIRE_REDIS', 'PORTAL360_REQUIRE_COSMOS', 'PORTAL360_STORAGE_HEALTH_INTERVAL_MIN'],
    store: 'Redis, Cosmos DB, App_Data files and the storage history directory',
    risk: ['read-only'],
    probes: ['storage-redis', 'storage-cosmos', 'storage-app-data', 'storage-history', 'storage-runtime'], availability: 'branch',
  },
  {
    id: 'setup-verification', name: 'Setup verification', area: AREAS[0].id,
    pages: ['/multi-tenant/admin/setup-verification'],
    apiRoutes: ['/api/admin/setup-verification'],
    permission: 'rbac.manage',
    resources: [],
    consent: 'Uses your own delegated tokens for the services above. It grants no consent and changes no role.',
    mfa: 'Can surface the MFA that Azure Resource Manager requires',
    envFlags: [],
    store: 'Nothing stored',
    risk: ['read-only'], probes: [], availability: 'branch',
  },
  {
    id: 'environment-telemetry', name: 'Environment telemetry (Application Insights)', area: AREAS[9].id,
    pages: ['/power-platform/environment-telemetry'],
    apiRoutes: ['/api/power-platform/environment-telemetry/overview', '/api/power-platform/environment-telemetry/drilldown', '/api/power-platform/environment-telemetry/destinations'],
    permission: 'portal.read',
    resources: ['arm', 'logAnalytics', 'powerAppsService'],
    consent: 'Azure Monitor Logs Data.Read, Azure Service Management user_impersonation and PowerApps Service user_impersonation. The Power Platform admin analytics audience is optional. Your own Azure RBAC decides what is readable.',
    mfa: 'Azure Resource Manager can require MFA',
    envFlags: [],
    store: 'Nothing is stored',
    risk: ['read-only'], probes: ['app-insights'], availability: 'main-only',
  },
  {
    id: 'microsoft-purview', name: 'Microsoft Purview', area: AREAS[10].id,
    pages: ['/power-platform/purview'],
    apiRoutes: ['/api/power-platform/purview/accounts', '/api/power-platform/purview/lineage', '/api/power-platform/purview/search', '/api/power-platform/purview/section'],
    permission: 'portal.read',
    resources: ['purview', 'arm'],
    consent: 'Azure Purview API Purview.DelegatedAccess plus your own Purview collection and Unified Catalog roles. Azure Service Management user_impersonation lists classic accounts.',
    mfa: 'Azure Resource Manager can require MFA',
    envFlags: [],
    store: 'Nothing is stored',
    risk: ['read-only'], probes: ['purview'], availability: 'main-only',
  },
]
