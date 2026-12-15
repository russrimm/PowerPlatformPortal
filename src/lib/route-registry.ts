import { getNavigationWorkspace } from './navigation-workspaces'

/**
 * Centralized Route Registry
 * Single source of truth for all routes, their display names, and parent relationships.
 * This replaces the scattered routeNames, pathOverrides, and nonNavigablePaths logic.
 */

export interface RouteConfig {
  /** Display name for breadcrumbs and navigation */
  title: string
  /** Whether this route has a page (true) or is just a grouping (false) */
  navigable: boolean
  /** Parent route path (for building breadcrumb hierarchy) */
  parent?: string
  /** Optional: alternate path to redirect to if this route is accessed */
  redirectTo?: string
  /**
   * Optional: dynamic segment holding public, non-tenant data (such as a CVE ID)
   * that may prefix the document title. Never use for tenant object IDs or names.
   */
  publicTitleParam?: string
}

/**
 * Route Registry
 * Key: URL path (e.g., '/azure/resources')
 * Value: Route configuration
 */
export const ROUTES: Record<string, RouteConfig> = {
'/': {
    title: 'Home',
    navigable: true,
  },
'/multi-tenant/admin': {
    title: 'Tenants & roles',
    navigable: true,
    parent: '/',
  },
'/multi-tenant/admin/setup-verification': {
    title: 'Setup verification',
    navigable: true,
    parent: '/multi-tenant/admin',
  },
'/power-platform': {
    title: 'Power Platform',
    navigable: false,
    redirectTo: '/',
  },
'/power-platform/managed-apps': {
    title: 'Managed App Builder',
    navigable: true,
    parent: '/power-platform',
  },
'/power-platform/environments': {
    title: 'Environments',
    navigable: true,
    parent: '/power-platform',
  },
'/power-platform/environments/request': {
    title: 'Request Environment',
    navigable: true,
    parent: '/power-platform/environments',
  },
'/power-platform/solutions': {
    title: 'Solutions',
    navigable: false,
    parent: '/power-platform/environments',
    redirectTo: '/power-platform/environments',
  },
'/power-platform/solutions/analyze': {
    title: 'Solution Analysis',
    navigable: true,
    parent: '/power-platform/solutions',
  },
'/power-platform/readiness': {
    title: 'Power Platform Readiness',
    navigable: true,
    parent: '/power-platform/environments',
  },
'/power-platform/solutions/[solutionId]': {
    title: 'Solution',
    navigable: false,
    parent: '/power-platform/environments',
  },
'/power-platform/solutions/[solutionId]/components': {
    title: 'Solution Details',
    navigable: true,
    parent: '/power-platform/environments',
  },
'/power-platform/grant-spn-bulk': {
    title: 'Grant SPN System Administrator',
    navigable: true,
    parent: '/power-platform',
  },
'/power-platform/copilot-studio': {
    title: 'Copilot Studio Agents',
    navigable: true,
    parent: '/power-platform',
  },
'/power-platform/copilot-governance': {
    title: 'Copilot & AI Governance',
    navigable: true,
    parent: '/power-platform',
  },
'/power-platform/copilot-studio/[agentId]': {
    title: 'Agent Detail',
    navigable: false,
    parent: '/power-platform/copilot-studio',
  },
'/power-platform/copilot-studio/connector-report': {
    title: 'Agent Connector Report',
    navigable: true,
    parent: '/power-platform/copilot-studio',
  },
'/power-platform/copilot-studio/tool-call-report': {
    title: 'Tool & Connector Call Report',
    navigable: true,
    parent: '/power-platform/copilot-studio',
  },
'/power-platform/copilot-studio/agent-debugger': {
    title: 'Agent Debugger',
    navigable: true,
    parent: '/power-platform/copilot-studio',
  },
'/power-platform/copilot-studio/credit-governance': {
    title: 'Copilot Credit Governance',
    navigable: true,
    parent: '/power-platform/copilot-studio',
  },
'/power-platform/copilot-studio/threat-protection': {
    title: 'Threat Protection',
    navigable: true,
    parent: '/power-platform/copilot-studio',
  },
'/power-platform/copilot-studio/user-prompt-report': {
    title: 'User Prompt Report',
    navigable: true,
    parent: '/power-platform/copilot-studio',
  },
'/power-platform/copilot-studio/dashboard': {
    title: 'Copilot Studio Dashboard',
    navigable: true,
    parent: '/power-platform/copilot-studio',
  },
'/power-platform/copilot-studio/monitoring': {
    title: 'Copilot Studio Monitoring',
    navigable: false,
    parent: '/power-platform/copilot-studio',
    redirectTo: '/power-platform/copilot-studio/dashboard',
  },
'/power-platform/copilot-studio/agent-builder': {
    title: 'Agent Builder',
    navigable: true,
    parent: '/power-platform/copilot-studio',
  },
'/power-platform/copilot-studio/agent-request': {
    title: 'Request a Modern Agent',
    navigable: true,
    parent: '/power-platform/copilot-studio',
  },
'/power-platform/copilot-studio/agent-review': {
    title: 'Agent Review',
    navigable: true,
    parent: '/power-platform/copilot-studio',
  },
'/power-platform/flow-logs': {
    title: 'Desktop Flow Run Logs',
    navigable: true,
    parent: '/power-platform',
  },
'/power-platform/elastic-logs': {
    title: 'Elastic Log Viewer',
    navigable: true,
    parent: '/power-platform',
  },
'/power-platform/tenant-settings': {
    title: 'Tenant Settings',
    navigable: true,
    parent: '/power-platform',
  },
'/power-platform/licensing': {
    title: 'Licensing',
    navigable: false,
    parent: '/power-platform',
    redirectTo: '/power-platform/licensing/billing-policies',
  },
'/power-platform/licensing/billing-policies': {
    title: 'Billing Plans',
    navigable: true,
  },
'/power-platform/licensing/tenant-capacity': {
    title: 'Tenant Capacity Details',
    navigable: true,
  },
'/power-platform/dataverse-storage': {
    title: 'Dataverse Storage',
    navigable: true,
    parent: '/power-platform',
  },
'/power-platform/licensing/payg-guardrails': {
      title: 'Pay-as-you-go Guardrails',
      navigable: true,
    },
'/power-platform/licensing/user-per-flow-capacity': {
    title: 'User Per Flow Capacity',
    navigable: true,
  },
'/power-platform/licensing/entitlement-insight': {
    title: 'Entitlement Insight',
    navigable: true,
  },
'/power-platform/licensing/reclamation': {
    title: 'License Reclamation',
    navigable: true,
  },
'/power-platform/tenant-drift': {
    title: 'Tenant Drift Report',
    navigable: true,
    parent: '/power-platform',
  },
'/power-platform/environment-telemetry': {
    title: 'Environment Telemetry',
    navigable: true,
    parent: '/power-platform',
  },
'/power-platform/purview': {
    title: 'Microsoft Purview',
    navigable: true,
    parent: '/power-platform',
  },
'/power-platform/connectors': {
    title: 'Connector Catalog',
    navigable: true,
    parent: '/power-platform',
  },
'/power-platform/dlp-policies': {
    title: 'DLP Policies',
    navigable: true,
    parent: '/power-platform',
  },
'/power-platform/dlp-impact': {
    title: 'DLP Impact Analysis',
    navigable: true,
    parent: '/power-platform',
  },
'/power-platform/governance': {
    title: 'Governance',
    navigable: false,
    parent: '/power-platform',
    redirectTo: '/power-platform/governance/cross-tenant-reports',
  },
'/power-platform/audit': {
    title: 'Usage & adoption',
    navigable: false,
    parent: '/power-platform',
    redirectTo: '/power-platform/audit/power-app-launches',
  },
'/power-platform/audit/power-app-launches': {
    title: 'Power App Launches',
    navigable: true,
    parent: '/power-platform/audit',
  },
'/power-platform/usage': {
    title: 'Usage',
    navigable: true,
    parent: '/power-platform',
  },
'/power-platform/dataverse-analytics': {
    title: 'Dataverse Analytics',
    navigable: true,
    parent: '/power-platform',
  },
'/power-platform/governance/cross-tenant-reports': {
    title: 'Cross Tenant Reports',
    navigable: true,
  },
'/power-platform/governance/human-review': {
    title: 'Human Review Requests',
    navigable: true,
    parent: '/power-platform/governance',
  },
'/power-platform/governance/admin-activity': {
    title: 'Admin Activity',
    navigable: true,
    parent: '/power-platform/governance',
  },
'/power-platform/governance/alerts': {
    title: 'Alerts',
    navigable: true,
    parent: '/power-platform/governance',
  },
'/power-platform/governance/rule-based-policies': {
    title: 'Rule-based Policies',
    navigable: true,
    parent: '/power-platform/governance',
  },
'/power-platform/governance/advanced-connector-policies': {
    title: 'Advanced Connector Policies',
    navigable: true,
    parent: '/power-platform/governance',
  },
'/power-platform/governance/environment-policies': {
    title: 'Environment Governance Policies',
    navigable: true,
    parent: '/power-platform/governance',
  },
'/power-platform/role-assignments': {
    title: 'Role Assignments',
    navigable: true,
    parent: '/power-platform',
  },
'/power-platform/release-planner': {
    title: 'Release Plans',
    navigable: true,
    parent: '/power-platform',
  },
'/power-platform/inventory-reports': {
    title: 'Inventory Reports',
    navigable: true,
    parent: '/power-platform',
  },
'/power-platform/inventory-reports/desktop-flows': {
    title: 'Desktop Flows',
    navigable: true,
    parent: '/power-platform/inventory-reports',
  },
'/power-platform/inventory-reports/code-apps': {
    title: 'Code Apps',
    navigable: true,
    parent: '/power-platform/inventory-reports',
  },
'/power-platform/inventory-reports/app-builder-apps': {
    title: 'App Builder Apps',
    navigable: true,
    parent: '/power-platform/inventory-reports',
  },
'/power-platform/inventory-reports/agent-flows': {
    title: 'Agent Flows',
    navigable: true,
    parent: '/power-platform/inventory-reports',
  },
'/power-platform/inventory-reports/m365-agent-flows': {
    title: 'M365 Workflow Agent Flows',
    navigable: true,
    parent: '/power-platform/inventory-reports',
  },
'/power-platform/inventory-reports/environment-groups': {
    title: 'Environment Groups Inventory',
    navigable: true,
    parent: '/power-platform/inventory-reports',
  },
'/power-platform/flow-operations': {
    title: 'Flow Operations Catalog',
    navigable: true,
    parent: '/power-platform',
  },
'/power-platform/environment-groups': {
    title: 'Environment Groups',
    navigable: false,
    parent: '/power-platform/environments',
    redirectTo: '/power-platform/environments?tab=groups',
  },
'/power-platform/environment-variables': {
    title: 'Environment Variables',
    navigable: true,
    parent: '/power-platform',
  },
'/power-platform/dataverse-admin': {
    title: 'Dataverse Admin Center',
    navigable: true,
    parent: '/power-platform',
  },
'/power-platform/global-option-sets': {
    title: 'Global Choice Sets',
    navigable: true,
    parent: '/power-platform',
  },
'/power-platform/team-templates': {
    title: 'Access Team Templates',
    navigable: true,
    parent: '/power-platform',
  },
'/power-platform/security-roles': {
    title: 'Security Roles',
    navigable: true,
    parent: '/power-platform',
  },
'/power-platform/user-access': {
    title: 'Dataverse User Access',
    navigable: true,
    parent: '/power-platform',
  },
'/power-platform/erd-generator': {
    title: 'ERD Generator',
    navigable: true,
    parent: '/power-platform',
  },
'/profile': {
    title: 'My Profile',
    navigable: true,
  },
'/signout': {
    title: 'Sign Out',
    navigable: false,
  },
'/force-signout': {
    title: 'Sign Out',
    navigable: false,
  },
'/power-platform/apps': {
    title: 'Power Apps',
    navigable: true,
    parent: '/power-platform',
  },
'/power-platform/flows': {
    title: 'Power Automate Flows',
    navigable: true,
    parent: '/power-platform',
  },
'/power-platform/flows/migration-readiness': {
    title: 'Flow Migration Readiness',
    navigable: true,
    parent: '/power-platform/flows',
  },
'/power-platform/known-issues': {
    title: 'Known Issues',
    navigable: true,
    parent: '/power-platform',
  },
'/power-platform/recommendations': {
    title: 'Recommendations',
    navigable: true,
    parent: '/power-platform',
  }
}

/**
 * Get route configuration for a given path
 */
export function getRoute(path: string): RouteConfig | undefined {
  return ROUTES[path]
}

/**
 * Match a real pathname against registered routes, including dynamic patterns like /users/[id].
 * Returns the matching route config and the registered pattern key.
 */
export function matchRoute(pathname: string): { route: RouteConfig; pattern: string } | undefined {
  // Exact match first
  if (ROUTES[pathname]) {
    return { route: ROUTES[pathname], pattern: pathname }
  }
  // Pattern match: convert [param] segments to regex wildcards
  for (const [pattern, route] of Object.entries(ROUTES)) {
    if (!pattern.includes('[')) continue
    const regex = new RegExp(
      '^' + pattern.replace(/\[([^\]]+)\]/g, '[^/]+') + '$'
    )
    if (regex.test(pathname)) {
      return { route, pattern }
    }
  }
  return undefined
}

/**
 * Get all parent routes for a given path
 * Returns array from root to immediate parent
 */
export function getParentRoutes(path: string): string[] {
  const parents: string[] = []
  let currentPath = path
  
  while (currentPath) {
    const route = ROUTES[currentPath]
    if (!route?.parent) break
    parents.unshift(route.parent)
    currentPath = route.parent
  }
  
  return parents
}

/**
 * Extract dynamic segment values by aligning a registered pattern with a real pathname.
 * `/fabric/workspaces/[workspaceId]/items/[itemId]` + `/fabric/workspaces/abc/items/def`
 * yields `{ workspaceId: 'abc', itemId: 'def' }`.
 */
export function extractRouteParams(pattern: string, pathname: string): Record<string, string> {
  const params: Record<string, string> = {}
  const patternSegments = pattern.split('/')
  const pathSegments = pathname.split('/')
  if (patternSegments.length !== pathSegments.length) return params

  patternSegments.forEach((segment, index) => {
    const match = segment.match(/^\[(?:\.\.\.)?([^\]]+)\]$/)
    const value = pathSegments[index]
    if (match && value) params[match[1]] = value
  })

  return params
}

/**
 * Substitute known params into a route template. Segments with no matching param are
 * left as-is so callers can detect an unresolved template rather than silently linking
 * to a literal `[param]` path, which the App Router rejects outright.
 */
export function resolveRoutePath(template: string, params: Record<string, string>): string {
  return template.replace(/\[(?:\.\.\.)?([^\]]+)\]/g, (segment, name: string) =>
    params[name] ?? segment
  )
}

export const APP_DOCUMENT_TITLE = 'Power Platform & Copilot Studio'

/**
 * Browser tab/history title for a pathname, e.g. "Groups - Azure DevOps - Portal 360°".
 * Built only from registry titles so tenant data (names, IDs) never reaches tab
 * titles, history, or page-view telemetry. Unregistered paths keep the app title.
 */
export function buildDocumentTitle(pathname: string): string {
  const matched = pathname === '/' ? undefined : matchRoute(pathname)
  if (!matched) return APP_DOCUMENT_TITLE
  const current = matched.route.title
  // The nearest registry ancestor, including non-navigable groupings such as
  // "Azure DevOps", distinguishes pages that share a name ("Groups").
  const context = [
    ...getParentRoutes(matched.pattern).reverse().map(parentPath => ROUTES[parentPath]?.title),
    getNavigationWorkspace(pathname)?.label,
  ].find(title => title && title !== current)
  const parts = context ? [current, context] : [current]
  const publicParam = matched.route.publicTitleParam
  const publicValue = publicParam ? extractRouteParams(matched.pattern, pathname)[publicParam] : undefined
  if (publicValue) {
    try {
      parts.unshift(decodeURIComponent(publicValue))
    } catch {
      // Malformed escape sequences fall back to the registry-only title.
    }
  }
  return `${parts.join(' - ')} - Power Platform & Copilot Studio`
}

/**
 * Build complete breadcrumb trail for a given path
 * Returns array of {path, title, navigable} from root to current page
 * Filters out non-navigable parents for consistent UX (all breadcrumb items are clickable)
 */
export function buildBreadcrumbTrail(pathname: string): Array<{
  path: string
  title: string
  navigable: boolean
  isLast: boolean
}> {
  const trail: Array<{ path: string; title: string; navigable: boolean; isLast: boolean }> = []
  
  // Match the route using exact or dynamic-pattern lookup
  const matched = matchRoute(pathname)
  const workspace = getNavigationWorkspace(pathname)

  if (workspace && matched) {
    return [
      {
        path: workspace.href,
        title: workspace.label,
        navigable: true,
        isLast: workspace.href === pathname,
      },
      ...(workspace.href === pathname ? [] : [{
        path: pathname,
        title: matched.route.title,
        navigable: matched.route.navigable,
        isLast: true,
      }]),
    ]
  }
  
  if (!matched) {
    // Fallback for unknown routes: build from URL segments
    const segments = pathname.split('/').filter(Boolean)
    segments.forEach((segment, index) => {
      const path = '/' + segments.slice(0, index + 1).join('/')
      const segMatched = matchRoute(path)
      trail.push({
        path,
        title: segMatched?.route.title || segment.charAt(0).toUpperCase() + segment.slice(1),
        navigable: segMatched?.route.navigable ?? true,
        isLast: index === segments.length - 1,
      })
    })
    // Filter out non-navigable parents
    return trail.filter(item => item.navigable || item.isLast)
  }
  
  // Build trail using parent relationships from the registered pattern key
  const parents = getParentRoutes(matched.pattern)
  const params = extractRouteParams(matched.pattern, pathname)

  // Add all parents (only navigable ones for cleaner breadcrumbs). Parent keys are
  // registry templates, so any dynamic segment must be resolved against the current
  // pathname before it reaches a <Link href>.
  parents.forEach(parentPath => {
    const route = ROUTES[parentPath]
    if (route && route.navigable) {
      trail.push({
        path: resolveRoutePath(parentPath, params),
        title: route.title,
        navigable: route.navigable,
        isLast: false,
      })
    }
  })
  
  // Add current page
  trail.push({
    path: pathname,
    title: matched.route.title,
    navigable: matched.route.navigable,
    isLast: true,
  })
  
  return trail
}
