import { ArrowsRightLeftIcon,BoltIcon,BugAntIcon,ChartBarIcon,ChatBubbleLeftRightIcon,CircleStackIcon,ClipboardDocumentListIcon,CodeBracketSquareIcon,Cog6ToothIcon,ComputerDesktopIcon,CurrencyDollarIcon,DocumentChartBarIcon,DocumentTextIcon,ExclamationTriangleIcon,KeyIcon,LightBulbIcon,LinkIcon,MagnifyingGlassIcon,RectangleStackIcon,ServerIcon,ShieldCheckIcon,ShieldExclamationIcon,SignalIcon,SparklesIcon,UserGroupIcon } from '@heroicons/react/24/outline'
import React from 'react'
import PowerPlatformIcon from '../components/PowerPlatformIcon'
import RobotIcon from '../components/RobotIcon'
import { NAVIGATION_WORKSPACES } from '@/lib/navigation-workspaces'

type IconType = React.ComponentType<React.SVGProps<SVGSVGElement>>

export type NavChild = {
  name: string
  href?: string
  description?: string
  icon?: IconType
  external?: boolean
  children?: NavChild[]
  workspace?: string
  // Name this entry had before it was renamed or collapsed into a workspace. It seeds the saved-preference id,
  // so favorites and hidden pages survive a rename.
  formerName?: string
}

export type NavSubPage = {
  id?: string
  name: string
  href?: string
  description?: string
  icon?: IconType
  external?: boolean
  children?: NavChild[]
  workspace?: string
  formerName?: string
}

export type NavArea = {
  name: string
  icon?: IconType
  description?: string
  subpages?: NavSubPage[]
  href?: string
  external?: boolean
  workspace?: string
  catalogSubpages?: NavSubPage[]
}

export const NAV_CATALOG_AREAS: NavArea[] = [
{
    name: 'Power Platform',
    icon: PowerPlatformIcon,
    description: 'Low-code platform management',
    subpages: [
      {
        name: 'Environments',
        description: 'Environment lifecycle, groups, and configuration',
        icon: ServerIcon,
        children: [
          { name: 'Environments', href: '/power-platform/environments', description: 'All Power Platform environments, their type, region, and Dataverse state', icon: ServerIcon },
          { name: 'Power Platform Readiness', href: '/power-platform/readiness', description: 'Prepare solutions for deployment: prerequisites, connection impact, Checker reports, guided PAC actions, pipelines, and agent evaluation evidence', icon: ClipboardDocumentListIcon },
          { name: 'Release planner', href: '/power-platform/release-planner', description: 'Plan for upcoming Power Platform releases', icon: ClipboardDocumentListIcon },
        ]
      },
      {
        name: 'Inventory',
        href: '/power-platform/inventory-reports',
        description: 'One catalog for every app, flow, and agent across environments',
        icon: DocumentChartBarIcon,
        children: [
          { name: 'All Inventory Reports', href: '/power-platform/inventory-reports', description: 'Cross-environment catalog of apps, flows, agents, connectors, owners, and stale resources', icon: DocumentChartBarIcon },
          { name: 'Environment groups', href: '/power-platform/inventory-reports/environment-groups', description: 'Inventory of Power Platform environment groups', icon: ServerIcon },
          { name: 'Power Apps', href: '/power-platform/apps', description: 'Canvas and model-driven app inventory across environments', icon: RectangleStackIcon },
          { name: 'Code Apps', href: '/power-platform/inventory-reports/code-apps', description: 'BYOC and Vibe code app inventory', icon: CodeBracketSquareIcon },
          { name: 'App Builder Apps', href: '/power-platform/inventory-reports/app-builder-apps', description: 'App Builder app inventory', icon: RectangleStackIcon },
          { name: 'Managed App Builder', href: '/power-platform/managed-apps', description: 'Generate standalone app source, review, and approve deployment with an enrolled worker', icon: CodeBracketSquareIcon },
          { name: 'Power Automate Flows', href: '/power-platform/flows', description: 'Cloud flow inventory across environments', icon: BoltIcon },
          { name: 'Flow migration readiness', href: '/power-platform/flows/migration-readiness', description: 'Read-only check of which cloud flows could move to another environment and what would still need a person', icon: ArrowsRightLeftIcon },
          { name: 'Desktop Flows', href: '/power-platform/inventory-reports/desktop-flows', description: 'Desktop automation flow inventory', icon: ComputerDesktopIcon },
          { name: 'Agent Flows', href: '/power-platform/inventory-reports/agent-flows', description: 'AI-orchestrated agent flow inventory', icon: BoltIcon },
          { name: 'M365 Workflow Agent Flows', href: '/power-platform/inventory-reports/m365-agent-flows', description: 'Microsoft 365 workflow agent flow inventory', icon: BoltIcon },
          { name: 'Desktop Flow Run Logs', href: '/power-platform/flow-logs', description: 'Browse, bulk-edit, and purge desktop flow run action logs', icon: DocumentTextIcon },
          { name: 'Elastic Log Viewer', href: '/power-platform/elastic-logs', description: 'Browse rows in any Dataverse elastic table', icon: CircleStackIcon },
        ]
      },
      {
        name: 'Copilot Studio & agents',
        href: '/power-platform/copilot-studio',
        description: 'Agent inventory, authoring, review, and consumption',
        icon: RobotIcon,
        children: [
          { name: 'Copilot Studio Agents', href: '/power-platform/copilot-studio', description: 'Analytics dashboard for all Copilot Studio agents', icon: RobotIcon },
          { name: 'Copilot Studio Dashboard', href: '/power-platform/copilot-studio/dashboard', description: 'Report pages for telemetry, environments, publish status, auth types, and connector usage', icon: ChartBarIcon },
          { name: 'Request a Modern Agent', href: '/power-platform/copilot-studio/agent-request', description: 'Prepare a GitHub Copilot harness agent workspace from requirements, with a reviewed PAC creation handoff', icon: SparklesIcon },
          { name: 'Agent Builder', href: '/power-platform/copilot-studio/agent-builder', description: 'Create classic Copilot Studio agent drafts from a guided wizard', icon: SparklesIcon },
          { name: 'Agent Review', href: '/power-platform/copilot-studio/agent-review', description: 'Review an exported agent solution against ten design anti-patterns from the Copilot Agent Kit', icon: ClipboardDocumentListIcon },
          { name: 'Agent Connector Report', href: '/power-platform/copilot-studio/connector-report', description: 'Flattened report of agent to connector relationships', icon: LinkIcon },
          { name: 'Tool & Connector Call Report', href: '/power-platform/copilot-studio/tool-call-report', description: 'Runtime report of which connectors and tools each agent invoked, and when, from environment-level agent telemetry', icon: ChartBarIcon },
          { name: 'Agent Debugger', href: '/power-platform/copilot-studio/agent-debugger', description: 'Step-by-step breakdown of one agent conversation: timed plan steps, arguments, observations, errors, and recommendations', icon: BugAntIcon },
          { name: 'Copilot Credit Governance', href: '/power-platform/copilot-studio/credit-governance', description: 'Configure environment credit allocations, overage controls, and GitHub Copilot harness agent limits', icon: ShieldCheckIcon },
          { name: 'Threat Protection', href: '/power-platform/copilot-studio/threat-protection', description: 'Enable Microsoft Defender real-time protection for Copilot Studio agents across many environments at once', icon: ShieldCheckIcon },
          { name: 'User Prompt Report', href: '/power-platform/copilot-studio/user-prompt-report', description: 'Prompts sent to each agent by each Entra user, per day, from Dataverse conversation transcripts', icon: ChatBubbleLeftRightIcon },
          { name: 'Copilot & AI Governance', href: '/power-platform/copilot-governance', description: 'Tenant Copilot settings and external model governance', icon: ShieldCheckIcon },
        ]
      },
      {
        name: 'Dataverse',
        description: 'Data model, security roles, and Dataverse administration',
        icon: CircleStackIcon,
        children: [
          { name: 'Dataverse Admin Center', href: '/power-platform/dataverse-admin', description: 'Readiness snapshot for metadata, audit, solutions, users, teams, and operations', icon: ShieldCheckIcon },
          { name: 'Dataverse Analytics', href: '/power-platform/dataverse-analytics', description: 'Unified Dataverse and Power Platform analytics dashboard', icon: ChartBarIcon },
          { name: 'Security Roles', href: '/power-platform/security-roles', description: 'Create security roles, edit table permissions, and copy roles between environments', icon: ShieldCheckIcon },
          { name: 'User Access', href: '/power-platform/user-access', description: "Review a user's direct and team-inherited roles, teams, record shares, and field security profiles", icon: UserGroupIcon },
          { name: 'Access Team Templates', href: '/power-platform/team-templates', description: 'Team templates for record-level sharing in Dataverse', icon: UserGroupIcon },
          { name: 'Global Choice Sets', href: '/power-platform/global-option-sets', description: 'Browse global option sets (choices) reused across Dataverse tables', icon: CircleStackIcon },
          { name: 'ERD Generator', href: '/power-platform/erd-generator', description: 'Generate Entity Relationship Diagrams from Dataverse solutions', icon: CircleStackIcon },
          { name: 'Environment variables', href: '/power-platform/environment-variables', description: 'Review solution environment variables and their values', icon: Cog6ToothIcon },
        ]
      },
      {
        name: 'Governance & policy',
        description: 'Tenant policy, connector control, and access',
        icon: ShieldExclamationIcon,
        children: [
          { name: 'Tenant Settings', href: '/power-platform/tenant-settings', description: 'Power Platform tenant settings', icon: Cog6ToothIcon },
          { name: 'DLP Policies', href: '/power-platform/dlp-policies', description: 'Data Loss Prevention policies', icon: ShieldExclamationIcon },
          { name: 'DLP Impact Analysis', href: '/power-platform/dlp-impact', description: 'Which apps and flows a data policy would break, before you enforce it', icon: ShieldExclamationIcon },
          { name: 'Rule-based Policies', href: '/power-platform/governance/rule-based-policies', description: 'Tenant rule-based governance policies', icon: ShieldExclamationIcon },
          { name: 'Connector Catalog', href: '/power-platform/connectors', description: 'Gallery and table of every connector, with icon, publisher, tier, description, and Learn docs', icon: LinkIcon },
          { name: 'Advanced Connector Policies', href: '/power-platform/governance/advanced-connector-policies', description: 'Connector allowlists, allowed actions, and where each ACP is enforced', icon: LinkIcon },
          { name: 'Environment Governance Policies', href: '/power-platform/governance/environment-policies', description: 'Every ACP and DLP policy applied to each environment, in one matrix', icon: ShieldExclamationIcon },
          { name: 'Flow Operations Catalog', href: '/power-platform/flow-operations', description: 'Browse connector operations available in your environment', icon: BoltIcon },
          { name: 'Human Review Requests', formerName: 'Human Review Queue', href: '/power-platform/governance/human-review', description: 'Review Copilot Studio connector-risk requests before workflows resume', icon: ClipboardDocumentListIcon },
          { name: 'Cross Tenant Reports', href: '/power-platform/governance/cross-tenant-reports', description: 'Cross-tenant connection reports', icon: ArrowsRightLeftIcon },
          { name: 'Role Assignments', href: '/power-platform/role-assignments', description: 'Power Platform role-based access control', icon: UserGroupIcon },
          { name: 'Admin Activity', href: '/power-platform/governance/admin-activity', description: 'Who changed what in the portal, what changed before an incident, and change freeze windows', icon: ClipboardDocumentListIcon },
          { name: 'Alerts', href: '/power-platform/governance/alerts', description: 'Teams or webhook notifications for drift, failed admin actions, and pending reviews', icon: ExclamationTriangleIcon },
          { name: 'Microsoft Purview', href: '/power-platform/purview', description: 'Data Map collections, sources and scans, glossary, lineage, and Unified Catalog from the Microsoft Purview data governance APIs, read with your own roles', icon: ShieldCheckIcon },
        ]
      },
      {
        name: 'Licensing & capacity',
        description: 'Billing plans, capacity, credits, and storage',
        icon: CurrencyDollarIcon,
        children: [
          { name: 'Billing Plans', href: '/power-platform/licensing/billing-policies', description: 'Environment billing plans', icon: CurrencyDollarIcon },
          { name: 'Tenant Capacity Details', href: '/power-platform/licensing/tenant-capacity', description: 'Tenant capacity and consumption', icon: ChartBarIcon },
          { name: 'Pay-as-you-go Guardrails', href: '/power-platform/licensing/payg-guardrails', description: 'Optional add-on: cap pay-as-you-go spend and auto-unlink environments from a billing plan when the cap is reached', icon: ShieldExclamationIcon },
          { name: 'User Per Flow Capacity', href: '/power-platform/licensing/user-per-flow-capacity', description: 'Per-user per-flow capacity license consumption', icon: UserGroupIcon },
          { name: 'Entitlement Insight', href: '/power-platform/licensing/entitlement-insight', description: 'Tenant user consumption and resource-level usage for a selected user', icon: MagnifyingGlassIcon },
          { name: 'License reclamation', href: '/power-platform/licensing/reclamation', description: 'Read-only list of premium Power Apps and Power Automate license holders who are disabled or show no sign-in', icon: KeyIcon },
          { name: 'Dataverse Storage', href: '/power-platform/dataverse-storage', description: 'Top environments by Dataverse Database, File, and Log consumption', icon: CircleStackIcon },
        ]
      },
      {
        name: 'Usage & insights',
        description: 'Adoption trends, recommendations, and known issues',
        icon: ChartBarIcon,
        children: [
          { name: 'Usage', href: '/power-platform/usage', description: 'Power Apps, Power Automate, and Copilot Studio tenant usage trends', icon: ChartBarIcon },
          { name: 'Power App Launches', href: '/power-platform/audit/power-app-launches', description: 'LaunchPowerApp activity counts by app', icon: ChartBarIcon },
          { name: 'Recommendations', href: '/power-platform/recommendations', description: 'Power Platform governance recommendations', icon: LightBulbIcon },
          { name: 'Tenant Drift Report', href: '/power-platform/tenant-drift', description: 'Drift in allocations, agent limits, billing plans, capacity, environments, and Azure spend against an approved baseline', icon: ExclamationTriangleIcon },
          { name: 'Environment Telemetry', href: '/power-platform/environment-telemetry', description: 'Errors and metrics from the Application Insights resource each environment reports to: Dataverse API calls, plug-ins, flow runs, and agent turns', icon: SignalIcon },
          { name: 'Known Issues', href: '/power-platform/known-issues', description: 'Power Platform known issues tracker', icon: ExclamationTriangleIcon },
        ]
      },
    ],
  }
]

const catalogPages = NAV_CATALOG_AREAS.flatMap(area =>
  (area.subpages ?? []).flatMap(section => section.children ?? [section]))

function page(href: string, name?: string, description?: string): NavChild {
  const original = catalogPages.find(item => item.href === href)
  if (!original) throw new Error(`Missing navigation page: ${href}`)
  return {
    ...original, name: name ?? original.name, description: description ?? original.description,
    formerName: original.name, children: undefined,
  }
}

function workspace(id: string, name: string, description: string): NavChild {
  const entry = NAVIGATION_WORKSPACES.find(item => item.id === id)
  if (!entry) throw new Error(`Missing navigation workspace: ${id}`)
  return { name, href: entry.href, workspace: id, description }
}

// Group ids, workspace ids, and `formerName` seeds stay fixed: saved favorites, hidden pages, and collapsed
// groups are keyed by them. Labels and descriptions are shown on the home page, so each link says what is inside.
export const NAV_TASKS: NavSubPage[] = [
  {
    id: 'agents', name: 'Agents', icon: RobotIcon,
    description: 'See every Copilot Studio agent, build new ones, and debug conversations.',
    children: [
      workspace('copilot-studio-analytics', 'All agents', 'Agent inventory, dashboard, connector and tool-call reports, and user prompts'),
      page('/power-platform/copilot-studio/agent-request', 'Create a modern agent'),
      workspace('copilot-studio-build', 'Build, review & debug', 'Create a classic agent draft, review an export, or debug a conversation'),
      workspace('copilot-studio-governance', 'Agent safety & credits', 'Agent credit limits, threat protection, and AI governance'),
    ],
  },
  {
    id: 'environments', name: 'Environments & releases', icon: ServerIcon,
    description: 'Find environments, request new ones, and check solutions before you deploy.',
    children: [
      page('/power-platform/environments'),
      { name: 'Request an environment', href: '/power-platform/environments/request', description: 'Submit a new environment request' },
      page('/power-platform/readiness', 'Check deployment readiness', 'Check prerequisites, connection impact, Checker results, and pipelines before you deploy'),
      { name: 'Analyze a solution', href: '/power-platform/solutions/analyze', description: 'Read-only deep analysis: versions, publish dates, variables, formulas, theme, performance' },
      page('/power-platform/release-planner'),
    ],
  },
  {
    id: 'apps-flows', name: 'Apps & flows', icon: BoltIcon,
    description: 'Inventory of apps and flows, run logs and telemetry, and the managed app builder.',
    children: [
      workspace('inventory-reports', 'Inventory reports', 'Reports for apps, code apps, desktop flows, and agent flows'),
      page('/power-platform/apps'),
      page('/power-platform/flows', 'Cloud flows'),
      page('/power-platform/managed-apps', 'Managed app builder'),
      workspace('power-run-logs', 'Run logs & telemetry', 'Desktop flow run logs, Dataverse elastic table logs, and errors and metrics from each environment'),
    ],
  },
  {
    id: 'data-access', name: 'Dataverse & security', icon: CircleStackIcon,
    description: 'Dataverse admin, security roles, and who can access data.',
    children: [
      workspace('dataverse-administration', 'Dataverse admin & analytics', 'Dataverse administration, analytics, choice sets, and relationship diagrams'),
      workspace('dataverse-access', 'Security roles & user access', 'Dataverse security roles, user access, and access teams'),
      { name: 'Grant service principal access', formerName: 'Service principal access', href: '/power-platform/grant-spn-bulk', description: 'Grant application identities Dataverse System Administrator access' },
    ],
  },
  {
    id: 'governance', name: 'Governance & audit', icon: ShieldCheckIcon,
    description: 'Data policies, connectors and reviews, tenant settings, the audit trail, and alerts.',
    children: [
      workspace('power-data-policies', 'Data policies (DLP)', 'Data loss prevention policies, impact analysis, and environment policies'),
      workspace('power-connector-governance', 'Connectors & human review', 'Browse every connector with its icon and description, then manage connector policies, flow operations, and human review requests'),
      workspace('power-tenant-administration', 'Tenant settings & roles', 'Tenant settings, role assignments, and cross-tenant reports'),
      workspace('power-audit-alerts', 'Audit & alerts', 'Who changed what, how the tenant has drifted from your baseline, and alert rules'),
      page('/power-platform/purview', 'Microsoft Purview', 'Data Map, scans, glossary, lineage, and Unified Catalog, read with your own roles'),
    ],
  },
  {
    id: 'costs-usage', name: 'Costs, capacity & usage', icon: CurrencyDollarIcon,
    description: 'Billing, capacity, and adoption trends.',
    children: [
      workspace('power-billing', 'Billing & pay-as-you-go', 'Billing plans and pay-as-you-go spending controls'),
      workspace('power-capacity', 'Capacity & storage', 'Tenant capacity, Dataverse storage, and license entitlements'),
      workspace('power-usage', 'Usage & adoption', 'Usage trends, app launches, recommendations, and known issues'),
    ],
  },
]

export const AREAS: NavArea[] = NAV_CATALOG_AREAS.map(area => ({
  ...area, subpages: NAV_TASKS, catalogSubpages: area.subpages,
}))
export default AREAS
