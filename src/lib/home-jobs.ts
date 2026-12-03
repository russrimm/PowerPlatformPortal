/**
 * The home page's "What do you want to do?" cards and its outside links.
 *
 * Data only, so a test can check that every destination is a registered,
 * searchable route. Titles start with a verb and descriptions say what the
 * person gets, in one line. The first destination is the card's own link;
 * `links` are shortcuts to related pages.
 */

export interface HomeJobLink {
  label: string
  href: string
}

/** A figure taken from the tenant checks, shown next to the card title. */
export type HomeJobBadge = 'pending-reviews'

export interface HomeJob {
  id: string
  title: string
  description: string
  href: string
  links: readonly HomeJobLink[]
  badge?: HomeJobBadge
}

export const HOME_JOBS: readonly HomeJob[] = [
  {
    id: 'find-environment',
    title: 'Find an environment',
    description: 'Search every environment by name, type, region, and Dataverse state.',
    href: '/power-platform/environments',
    links: [{ label: 'Request one', href: '/power-platform/environments/request' }],
  },
  {
    id: 'find-resource',
    title: 'Find an app, flow, or agent',
    description: 'Search one catalog of every app, flow, and agent across your environments.',
    href: '/power-platform/inventory-reports',
    links: [
      { label: 'Apps', href: '/power-platform/apps' },
      { label: 'Flows', href: '/power-platform/flows' },
      { label: 'Agents', href: '/power-platform/copilot-studio' },
    ],
  },
  {
    id: 'troubleshoot',
    title: 'Troubleshoot a failure',
    description: 'Step through an agent conversation, then check telemetry and run logs.',
    href: '/power-platform/copilot-studio/agent-debugger',
    links: [
      { label: 'Environment telemetry', href: '/power-platform/environment-telemetry' },
      { label: 'Flow run logs', href: '/power-platform/flow-logs' },
    ],
  },
  {
    id: 'check-access',
    title: 'See who has access',
    description: "Review a user's Dataverse roles, teams, and shares, plus Power Platform role assignments.",
    href: '/power-platform/user-access',
    links: [
      { label: 'Role assignments', href: '/power-platform/role-assignments' },
      { label: 'Security roles', href: '/power-platform/security-roles' },
    ],
  },
  {
    id: 'review-policies',
    title: 'Review data policies',
    description: 'See which connectors your policies block, and what a change would break.',
    href: '/power-platform/dlp-policies',
    links: [{ label: 'Impact analysis', href: '/power-platform/dlp-impact' }],
  },
  {
    id: 'check-capacity',
    title: 'Check capacity and cost',
    description: 'See Dataverse capacity use and the billing plans that pay for usage.',
    href: '/power-platform/licensing/tenant-capacity',
    links: [{ label: 'Billing plans', href: '/power-platform/licensing/billing-policies' }],
  },
  {
    id: 'review-changes',
    title: 'Review recent changes',
    description: 'See who changed what in the portal, and how the tenant has drifted from your baseline.',
    href: '/power-platform/governance/admin-activity',
    links: [{ label: 'Tenant drift', href: '/power-platform/tenant-drift' }],
  },
  {
    id: 'approve-request',
    title: 'Approve a request',
    description: 'Decide the connector-risk requests that are waiting for a person.',
    href: '/power-platform/governance/human-review',
    links: [],
    badge: 'pending-reviews',
  },
]

export interface HomeResource {
  id: string
  label: string
  description: string
  /** An absolute https URL. It leaves this portal, so it opens in a new tab. */
  href: string
}

/** Published, public site. It is a separate project, not a page in this portal. */
export const HOME_RESOURCES: readonly HomeResource[] = [
  {
    id: 'copilot-agentic-platform',
    label: 'Microsoft Copilot and Agentic Platform chart',
    description: "An interactive chart of Microsoft Copilot and agent products, with a link to each product's documentation.",
    href: 'https://www.russrimmerman.com/copilot-agentic-platform/',
  },
]
