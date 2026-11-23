/**
 * Native portal deep links.
 *
 * Portal 360 deliberately does not reimplement every Microsoft admin surface.
 * When a workflow is unsupported, advanced, or only partially exposed through
 * the public APIs, the correct behavior is to hand the admin off to the native
 * portal -- pointed at the *specific object* they were looking at, not at a
 * portal home page they then have to navigate from scratch.
 *
 * This module is the single source of truth for those links. Centralising them
 * matters for three reasons:
 *
 *   1. Microsoft portal deep-link formats drift. When one breaks, it should be
 *      fixable in exactly one place rather than hunted across the app.
 *   2. Object ids reaching a URL must be encoded consistently. Several call
 *      sites previously interpolated ids raw, which breaks on any id containing
 *      a URL-significant character.
 *   3. Admins who operate more than one tenant need the link to open in the
 *      right one.
 *
 * Every path below is transcribed from a format already in use in this
 * codebase, or from the Microsoft documentation cited next to the entry, so
 * this module changes where the links live rather than inventing new ones.
 *
 * NOTE: blade-level deep links (the `#view/...` and `#blade/...` forms) are not
 * a documented, supported Microsoft contract -- they are observed formats that
 * can change without notice. Section-level links are markedly more stable.
 * `stability` records which is which so a reviewer can see the risk.
 */

export interface NativePortalDefinition {
  readonly label: string
  readonly origin: string
  /**
   * Whether this portal accepts the documented `/<tenant-domain>` hint
   * immediately after the origin, used to force a specific tenant for admins
   * who hold accounts in several.
   */
  readonly supportsTenantHint: boolean
}

export const NATIVE_PORTALS = {
  azure: {
    label: 'Azure portal',
    origin: 'https://portal.azure.com',
    supportsTenantHint: true,
  },
  copilotStudio: {
    label: 'Copilot Studio',
    origin: 'https://copilotstudio.microsoft.com',
    supportsTenantHint: false,
  },
  entra: {
    label: 'Microsoft Entra admin center',
    origin: 'https://entra.microsoft.com',
    supportsTenantHint: true,
  },
  exchange: {
    label: 'Exchange admin center',
    origin: 'https://admin.exchange.microsoft.com',
    supportsTenantHint: false,
  },
  microsoft365: {
    label: 'Microsoft 365 admin center',
    origin: 'https://admin.microsoft.com',
    supportsTenantHint: false,
  },
  powerApps: {
    label: 'Power Apps maker portal',
    origin: 'https://make.powerapps.com',
    supportsTenantHint: false,
  },
  powerPlatform: {
    label: 'Power Platform admin center',
    origin: 'https://admin.powerplatform.microsoft.com',
    supportsTenantHint: false,
  },
  purview: {
    label: 'Microsoft Purview',
    // The classic compliance.microsoft.com portal now redirects here; link
    // straight to the current domain so admins aren't bounced through a
    // retired URL. NOTE: this is only the UI deep-link target — the
    // Compliance Manager API resource/token scope is still
    // `https://compliance.microsoft.com` (see scopeMap.ts) and must not
    // be changed to match.
    origin: 'https://purview.microsoft.com',
    supportsTenantHint: false,
  },
  security: {
    label: 'Microsoft Defender portal',
    origin: 'https://security.microsoft.com',
    supportsTenantHint: false,
  },
  teams: {
    label: 'Teams admin center',
    origin: 'https://admin.teams.microsoft.com',
    supportsTenantHint: false,
  },
} as const satisfies Record<string, NativePortalDefinition>

export type NativePortalId = keyof typeof NATIVE_PORTALS

/**
 * `section` links address a stable, top-level area of a portal.
 * `blade` links address a specific object through an undocumented deep-link
 * format that Microsoft may change without notice.
 */
type TargetStability = 'section' | 'blade'

interface NativePortalTarget<P = void> {
  readonly portal: NativePortalId
  /** What the admin is being sent to, used as the link text. */
  readonly label: string
  readonly stability: TargetStability
  readonly path: (params: P) => string
}

/** Encode a single path segment supplied by data rather than by a developer. */
const seg = (value: string): string => encodeURIComponent(value)

export const NATIVE_PORTAL_TARGETS = {
  // --- Portal roots -------------------------------------------------------
  'azure.home': {
    portal: 'azure',
    label: 'Azure portal',
    stability: 'section',
    path: () => '/',
  },
  'entra.home': {
    portal: 'entra',
    label: 'Microsoft Entra admin center',
    stability: 'section',
    path: () => '/',
  },
  'exchange.home': {
    portal: 'exchange',
    label: 'Exchange admin center',
    stability: 'section',
    path: () => '/',
  },
  'microsoft365.home': {
    portal: 'microsoft365',
    label: 'Microsoft 365 admin center',
    stability: 'section',
    path: () => '/',
  },
  'powerPlatform.home': {
    portal: 'powerPlatform',
    label: 'Power Platform admin center',
    stability: 'section',
    path: () => '/',
  },
  'security.home': {
    portal: 'security',
    label: 'Microsoft Defender portal',
    stability: 'section',
    path: () => '/',
  },
  'teams.home': {
    portal: 'teams',
    label: 'Teams admin center',
    stability: 'section',
    path: () => '/',
  },

  // --- Azure --------------------------------------------------------------
  /** Any Azure resource addressed by its ARM resource id. */
  'azure.resource': {
    portal: 'azure',
    label: 'resource in the Azure portal',
    stability: 'blade',
    // ARM ids are already '/'-delimited paths and must not be encoded whole.
    path: ({ armResourceId }: { armResourceId: string }) =>
      `/#@/resource${armResourceId}/overview`,
  },
  /** An Azure resource without the trailing `/overview` segment. */
  'azure.resourceRoot': {
    portal: 'azure',
    label: 'resource in the Azure portal',
    stability: 'blade',
    path: ({ armResourceId }: { armResourceId: string }) => `/#@/resource${armResourceId}`,
  },
  'azure.newSupportRequest': {
    portal: 'azure',
    label: 'new Azure support request',
    stability: 'blade',
    path: () => '/#blade/Microsoft_Azure_Support/HelpAndSupportBlade/newsupportrequest',
  },

  // --- Entra --------------------------------------------------------------
  'entra.appRegistrations': {
    portal: 'entra',
    label: 'app registrations',
    stability: 'blade',
    path: () => '/#view/Microsoft_AAD_RegisteredApps/ApplicationsListBlade',
  },
  'entra.appRegistrationCredentials': {
    portal: 'entra',
    label: 'application credentials',
    stability: 'blade',
    path: ({ appId }: { appId: string }) =>
      `/#view/Microsoft_AAD_RegisteredApps/ApplicationMenuBlade/~/Credentials/appId/${seg(appId)}`,
  },
  'entra.enterpriseApplication': {
    portal: 'entra',
    label: 'enterprise application',
    stability: 'blade',
    path: ({ objectId, appId }: { objectId: string; appId: string }) =>
      `/#view/Microsoft_AAD_IAM/ManagedAppMenuBlade/~/Overview/objectId/${seg(objectId)}/appId/${seg(appId)}`,
  },

  // --- Microsoft 365 ------------------------------------------------------
  'microsoft365.messageCenterMessage': {
    portal: 'microsoft365',
    label: 'message center post',
    stability: 'blade',
    path: ({ messageId }: { messageId: string }) =>
      `/#/MessageCenter/:/messages/${seg(messageId)}`,
  },

  // --- Exchange -----------------------------------------------------------
  'exchange.groups': {
    portal: 'exchange',
    label: 'groups',
    stability: 'section',
    path: () => '/#/groups',
  },

  // --- Power Platform / Power Apps ---------------------------------------
  'powerPlatform.support': {
    portal: 'powerPlatform',
    label: 'Power Platform support',
    stability: 'section',
    path: () => '/support',
  },
  'powerApps.environmentApps': {
    portal: 'powerApps',
    label: 'apps in this environment',
    stability: 'section',
    path: ({ environmentId }: { environmentId: string }) =>
      `/environments/${seg(environmentId)}/apps`,
  },
  'powerApps.environmentFlows': {
    portal: 'powerApps',
    label: 'flows in this environment',
    stability: 'section',
    path: ({ environmentId }: { environmentId: string }) =>
      `/environments/${seg(environmentId)}/flows`,
  },
  'powerApps.environmentConnections': {
    portal: 'powerApps',
    label: 'connections in this environment',
    stability: 'section',
    path: ({ environmentId }: { environmentId: string }) =>
      `/environments/${seg(environmentId)}/connections`,
  },
  'powerApps.environmentSolutions': {
    portal: 'powerApps',
    label: 'solutions in this environment',
    stability: 'section',
    path: ({ environmentId }: { environmentId: string }) =>
      `/environments/${seg(environmentId)}/solutions`,
  },
  'powerApps.solution': {
    portal: 'powerApps',
    label: 'solution',
    stability: 'section',
    path: ({ environmentId, solutionId }: { environmentId: string; solutionId: string }) =>
      `/environments/${seg(environmentId)}/solutions/${seg(solutionId)}`,
  },
  'powerApps.table': {
    portal: 'powerApps',
    label: 'table',
    stability: 'section',
    path: ({ environmentId, tableId }: { environmentId: string; tableId: string }) =>
      `/environments/${seg(environmentId)}/entities/${seg(tableId)}`,
  },
  'powerApps.appDetails': {
    portal: 'powerApps',
    label: 'app',
    stability: 'section',
    path: ({ environmentId, appId }: { environmentId: string; appId: string }) =>
      `/environments/${seg(environmentId)}/apps/${seg(appId)}/details`,
  },

  // --- Copilot Studio -----------------------------------------------------
  'copilotStudio.home': {
    portal: 'copilotStudio',
    label: 'Copilot Studio',
    stability: 'section',
    path: () => '/',
  },
  'copilotStudio.agent': {
    portal: 'copilotStudio',
    label: 'agent',
    stability: 'section',
    path: ({ environmentId, botId }: { environmentId: string; botId: string }) =>
      `/environments/${seg(environmentId)}/bots/${seg(botId)}/overview`,
  },
  /** The agent without the trailing `/overview` segment. */
  'copilotStudio.agentRoot': {
    portal: 'copilotStudio',
    label: 'agent',
    stability: 'section',
    path: ({ environmentId, botId }: { environmentId: string; botId: string }) =>
      `/environments/${seg(environmentId)}/bots/${seg(botId)}`,
  },

  // --- Purview ------------------------------------------------------------
  'purview.home': {
    portal: 'purview',
    label: 'Microsoft Purview',
    stability: 'section',
    path: () => '/',
  },
  'purview.complianceManager': {
    portal: 'purview',
    label: 'Compliance Manager',
    stability: 'section',
    path: () => '/compliancemanager/overviewpage',
  },

  // --- Defender -----------------------------------------------------------
  'security.incident': {
    portal: 'security',
    label: 'incident',
    stability: 'section',
    path: ({ incidentId }: { incidentId: string }) => `/incidents/${seg(incidentId)}`,
  },
  'security.secureScore': {
    portal: 'security',
    label: 'Secure Score',
    stability: 'section',
    path: () => '/securescore',
  },
  'security.advancedHunting': {
    portal: 'security',
    label: 'Advanced hunting',
    stability: 'section',
    path: () => '/v2/advanced-hunting',
  },
  // Documented alert queue: https://learn.microsoft.com/defender-xdr/investigate-alerts
  'security.alerts': {
    portal: 'security',
    label: 'alerts queue',
    stability: 'section',
    path: () => '/alerts',
  },
} as const satisfies Record<string, NativePortalTarget<never>>

export type NativePortalTargetId = keyof typeof NATIVE_PORTAL_TARGETS

/**
 * Parameters required by a given target, inferred from its path builder.
 *
 * This reads the parameter *tuple* rather than inferring a single type, because
 * a zero-argument function is assignable to a one-argument function type: an
 * `infer P` here would resolve to `unknown` for parameterless targets and make
 * them look like they took an argument.
 */
type ParamsTupleOf<K extends NativePortalTargetId> = Parameters<
  (typeof NATIVE_PORTAL_TARGETS)[K]['path']
>

export interface NativePortalLinkOptions {
  /**
   * Verified domain hint (for example `contoso.onmicrosoft.com`) that forces
   * the portal to open in a specific tenant. Ignored by portals that do not
   * support it, so it is always safe to pass.
   */
  readonly tenantDomain?: string
}

export interface NativePortalLink {
  readonly href: string
  /** Portal name, for example "Azure portal". */
  readonly portalLabel: string
  /** What the link points at, for example "solution". */
  readonly targetLabel: string
  /** Ready-to-render call to action, for example "Open solution in Azure portal". */
  readonly linkText: string
  readonly stability: TargetStability
}

/**
 * Build a deep link into a native Microsoft admin portal.
 *
 * Targets that need no parameters are called with just the target id; targets
 * that need parameters will not compile without them.
 */
export function buildNativePortalLink<K extends NativePortalTargetId>(
  target: K,
  ...args: ParamsTupleOf<K> extends []
    ? [options?: NativePortalLinkOptions]
    : [params: ParamsTupleOf<K>[0], options?: NativePortalLinkOptions]
): NativePortalLink {
  const definition = NATIVE_PORTAL_TARGETS[target] as NativePortalTarget<unknown>
  const portal = NATIVE_PORTALS[definition.portal]

  const [first, second] = args as [unknown, NativePortalLinkOptions | undefined]
  // A no-parameter target receives its options in the first slot.
  const hasParams = definition.path.length > 0
  const params = hasParams ? first : undefined
  const options = (hasParams ? second : (first as NativePortalLinkOptions | undefined)) ?? {}

  const path = definition.path(params)

  // The tenant hint sits between the origin and the path, and only some
  // portals honor it.
  const tenantSegment =
    portal.supportsTenantHint && options.tenantDomain
      ? `/${encodeURIComponent(options.tenantDomain)}`
      : ''

  // path() returns '/' for portal roots, which would otherwise produce a
  // trailing slash after a tenant hint.
  const normalizedPath = path === '/' ? '' : path

  return {
    href: `${portal.origin}${tenantSegment}${normalizedPath}`,
    portalLabel: portal.label,
    targetLabel: definition.label,
    linkText:
      definition.label === portal.label
        ? `Open ${portal.label}`
        : `Open ${definition.label} in ${portal.label}`,
    stability: definition.stability,
  }
}
