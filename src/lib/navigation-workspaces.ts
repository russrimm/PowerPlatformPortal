export interface WorkspaceView {
  label: string
  href: string
  options?: readonly { label: string; href: string }[]
}

export interface NavigationWorkspace {
  id: string
  label: string
  href: string
  members: readonly string[]
  views: readonly WorkspaceView[]
  navigation: 'shell' | 'page'
  scopeNote?: string
  queryKeys?: readonly string[]
}

/** Routes remain independent data/authorization boundaries; only navigation is shared. */
export const NAVIGATION_WORKSPACES: readonly NavigationWorkspace[] = [
  {
    id: 'power-run-logs', label: 'Run logs & telemetry', href: '/power-platform/flow-logs',
    members: ['/power-platform/flow-logs', '/power-platform/elastic-logs', '/power-platform/environment-telemetry'],
    navigation: 'shell',
    views: [
      { label: 'Desktop flow runs', href: '/power-platform/flow-logs' },
      { label: 'Dataverse logs', href: '/power-platform/elastic-logs' },
      { label: 'Environment telemetry', href: '/power-platform/environment-telemetry' },
    ],
  },
{
    id: 'inventory-reports', label: 'Inventory reports', href: '/power-platform/inventory-reports',
    members: [
      '/power-platform/inventory-reports',
      '/power-platform/inventory-reports/code-apps',
      '/power-platform/inventory-reports/app-builder-apps',
      '/power-platform/inventory-reports/desktop-flows',
      '/power-platform/inventory-reports/agent-flows',
      '/power-platform/inventory-reports/m365-agent-flows',
      '/power-platform/inventory-reports/environment-groups',
      '/power-platform/flows/migration-readiness',
    ],
    navigation: 'page', views: [],
  },
{
    id: 'copilot-studio-analytics', label: 'All agents', href: '/power-platform/copilot-studio',
    members: [
      '/power-platform/copilot-studio', '/power-platform/copilot-studio/dashboard',
      '/power-platform/copilot-studio/connector-report', '/power-platform/copilot-studio/tool-call-report',
      '/power-platform/copilot-studio/user-prompt-report',
    ],
    navigation: 'shell',
    views: [
      { label: 'Agents', href: '/power-platform/copilot-studio' },
      { label: 'Dashboard', href: '/power-platform/copilot-studio/dashboard' },
      { label: 'Connectors', href: '/power-platform/copilot-studio/connector-report' },
      { label: 'Tool calls', href: '/power-platform/copilot-studio/tool-call-report' },
      { label: 'User prompts', href: '/power-platform/copilot-studio/user-prompt-report' },
    ],
  },
{
    id: 'copilot-studio-build', label: 'Build, review & debug', href: '/power-platform/copilot-studio/agent-builder',
    members: [
      '/power-platform/copilot-studio/agent-builder', '/power-platform/copilot-studio/agent-review',
      '/power-platform/copilot-studio/agent-debugger',
    ],
    navigation: 'shell',
    views: [
      { label: 'Agent builder', href: '/power-platform/copilot-studio/agent-builder' },
      { label: 'Agent review', href: '/power-platform/copilot-studio/agent-review' },
      { label: 'Agent debugger', href: '/power-platform/copilot-studio/agent-debugger' },
    ],
  },
{
    id: 'copilot-studio-governance', label: 'Agent safety & credits', href: '/power-platform/copilot-studio/credit-governance',
    members: [
      '/power-platform/copilot-studio/credit-governance', '/power-platform/copilot-studio/threat-protection',
      '/power-platform/copilot-governance',
    ],
    navigation: 'shell',
    views: [
      { label: 'Credit governance', href: '/power-platform/copilot-studio/credit-governance' },
      { label: 'Threat protection', href: '/power-platform/copilot-studio/threat-protection' },
      { label: 'Copilot & AI governance', href: '/power-platform/copilot-governance' },
    ],
  },
{
    id: 'dataverse-administration', label: 'Dataverse admin & analytics', href: '/power-platform/dataverse-admin',
    members: [
      '/power-platform/dataverse-admin', '/power-platform/dataverse-analytics',
      '/power-platform/global-option-sets', '/power-platform/erd-generator',
      '/power-platform/environment-variables',
    ],
    navigation: 'shell',
    views: [
      { label: 'Admin center', href: '/power-platform/dataverse-admin' },
      { label: 'Analytics', href: '/power-platform/dataverse-analytics' },
      { label: 'Global choice sets', href: '/power-platform/global-option-sets' },
      { label: 'ERD generator', href: '/power-platform/erd-generator' },
      { label: 'Environment variables', href: '/power-platform/environment-variables' },
    ],
  },
{
    id: 'dataverse-access', label: 'Security roles & user access', href: '/power-platform/security-roles',
    members: ['/power-platform/security-roles', '/power-platform/user-access', '/power-platform/team-templates'],
    navigation: 'shell',
    views: [
      { label: 'Security roles', href: '/power-platform/security-roles' },
      { label: 'User access', href: '/power-platform/user-access' },
      { label: 'Access team templates', href: '/power-platform/team-templates' },
    ],
  },
{
    id: 'power-tenant-administration', label: 'Tenant settings & roles', href: '/power-platform/tenant-settings',
    members: [
      '/power-platform/tenant-settings', '/power-platform/role-assignments',
      '/power-platform/governance/cross-tenant-reports',
    ],
    navigation: 'shell',
    views: [
      { label: 'Tenant settings', href: '/power-platform/tenant-settings' },
      { label: 'Role assignments', href: '/power-platform/role-assignments' },
      { label: 'Cross-tenant reports', href: '/power-platform/governance/cross-tenant-reports' },
    ],
  },
{
    id: 'power-audit-alerts', label: 'Audit & alerts', href: '/power-platform/governance/admin-activity',
    members: [
      '/power-platform/governance/admin-activity', '/power-platform/tenant-drift',
      '/power-platform/governance/alerts',
    ],
    navigation: 'shell',
    views: [
      { label: 'Admin activity', href: '/power-platform/governance/admin-activity' },
      { label: 'Tenant drift', href: '/power-platform/tenant-drift' },
      { label: 'Alerts', href: '/power-platform/governance/alerts' },
    ],
  },
{
    id: 'power-data-policies', label: 'Data policies (DLP)', href: '/power-platform/dlp-policies',
    members: [
      '/power-platform/dlp-policies', '/power-platform/dlp-impact',
      '/power-platform/governance/rule-based-policies', '/power-platform/governance/environment-policies',
    ],
    navigation: 'shell',
    views: [
      { label: 'DLP policies', href: '/power-platform/dlp-policies' },
      { label: 'DLP impact', href: '/power-platform/dlp-impact' },
      { label: 'Rule-based policies', href: '/power-platform/governance/rule-based-policies' },
      { label: 'Environment policies', href: '/power-platform/governance/environment-policies' },
    ],
  },
{
    id: 'power-connector-governance', label: 'Connectors & human review', href: '/power-platform/connectors',
    members: [
      '/power-platform/connectors', '/power-platform/governance/advanced-connector-policies',
      '/power-platform/flow-operations', '/power-platform/governance/human-review',
    ],
    navigation: 'shell',
    views: [
      { label: 'Connector catalog', href: '/power-platform/connectors' },
      { label: 'Advanced policies', href: '/power-platform/governance/advanced-connector-policies' },
      { label: 'Flow operations', href: '/power-platform/flow-operations' },
      { label: 'Human review requests', href: '/power-platform/governance/human-review' },
    ],
  },
{
    id: 'power-billing', label: 'Billing & pay-as-you-go', href: '/power-platform/licensing/billing-policies',
    members: ['/power-platform/licensing/billing-policies', '/power-platform/licensing/payg-guardrails'],
    navigation: 'shell',
    views: [
      { label: 'Billing plans', href: '/power-platform/licensing/billing-policies' },
      { label: 'Pay-as-you-go guardrails', href: '/power-platform/licensing/payg-guardrails' },
    ],
  },
{
    id: 'power-capacity', label: 'Capacity & storage', href: '/power-platform/licensing/tenant-capacity',
    members: [
      '/power-platform/licensing/tenant-capacity', '/power-platform/dataverse-storage',
      '/power-platform/licensing/user-per-flow-capacity', '/power-platform/licensing/entitlement-insight',
      '/power-platform/licensing/reclamation',
    ],
    navigation: 'shell',
    views: [
      { label: 'Tenant capacity', href: '/power-platform/licensing/tenant-capacity' },
      { label: 'Dataverse storage', href: '/power-platform/dataverse-storage' },
      { label: 'User per flow', href: '/power-platform/licensing/user-per-flow-capacity' },
      { label: 'Entitlement insight', href: '/power-platform/licensing/entitlement-insight' },
      { label: 'License reclamation', href: '/power-platform/licensing/reclamation' },
    ],
  },
{
    id: 'power-usage', label: 'Usage & adoption', href: '/power-platform/usage',
    members: [
      '/power-platform/usage', '/power-platform/audit/power-app-launches', '/power-platform/recommendations',
      '/power-platform/known-issues',
    ],
    navigation: 'shell',
    views: [
      { label: 'Usage', href: '/power-platform/usage' },
      { label: 'App launches', href: '/power-platform/audit/power-app-launches' },
      { label: 'Recommendations', href: '/power-platform/recommendations' },
      { label: 'Known issues', href: '/power-platform/known-issues' },
    ],
  }
]

export function getNavigationWorkspace(pathname: string): NavigationWorkspace | undefined {
  return NAVIGATION_WORKSPACES.find(workspace => workspace.members.includes(pathname))
}

export function getWorkspaceView(workspace: NavigationWorkspace, pathname: string): WorkspaceView | undefined {
  return workspace.views.find(view => view.href === pathname || view.options?.some(option => option.href === pathname))
}

export function workspaceViewHref(workspace: NavigationWorkspace, href: string, search: string): string {
  const query = new URLSearchParams()
  const current = new URLSearchParams(search)
  for (const key of workspace.queryKeys ?? []) {
    // Repeated values must remain repeated so destination validation can reject ambiguity.
    for (const value of current.getAll(key)) query.append(key, value)
  }
  return query.size ? `${href}?${query}` : href
}
