/**
 * DLP impact evaluation — pure logic, no I/O.
 *
 * Given a data policy, a set of governed resources and their connectors, decide
 * which resources the policy would break. Everything here is deterministic so it
 * can be unit tested without a tenant.
 *
 * Four correctness rules that naive impact scripts get wrong, and that this
 * module exists to encode:
 *
 * 1. There is no "unclassified" connector. `GET .../v1/policies` returns *only*
 *    the connectors that were explicitly classified; every other connector is
 *    governed by the policy's `defaultConnectorsClassification` (a new policy
 *    defaults to Non-Business). Treating an unlisted connector as ungoverned
 *    produces a false negative on exactly the connectors most likely to have
 *    been introduced since the policy was written.
 *    https://learn.microsoft.com/power-platform/admin/dlp-connector-classification
 *
 * 2. The wire enum is General | Confidential | Blocked, where `Confidential`
 *    means **Business** and `General` means **Non-Business**. Filtering on the
 *    UI labels silently matches nothing.
 *
 * 3. Policy scope is `environmentType` (AllEnvironments / OnlyEnvironments /
 *    ExceptEnvironments). A non-empty `environments` array means the opposite
 *    thing under `ExceptEnvironments`, so scope must be resolved before any
 *    resource is evaluated.
 *
 * 4. ACP governs **certified connectors only** — custom, HTTP and virtual
 *    connectors are out of its scope, so default-deny must not be applied to
 *    them. ACP also has two enforcement modes, and under ACP-only the classic
 *    policy verdict is not enforced at all.
 *    https://learn.microsoft.com/power-platform/admin/advanced-connector-policies
 */

// ---------------------------------------------------------------------------
// Classification
// ---------------------------------------------------------------------------

export type DlpClassification = 'General' | 'Confidential' | 'Blocked'

/** UI label for a wire classification. `General` is Non-Business, not "general". */
export const CLASSIFICATION_LABEL: Record<DlpClassification, string> = {
  Confidential: 'Business',
  General: 'Non-Business',
  Blocked: 'Blocked',
}

/** Per the docs, a policy with no explicit default classifies new connectors as Non-Business. */
export const FALLBACK_DEFAULT_CLASSIFICATION: DlpClassification = 'General'

function normalizeClassification(value: unknown): DlpClassification | null {
  if (typeof value !== 'string') return null
  switch (value.trim().toLowerCase()) {
    case 'general':
    case 'nonbusiness':
    case 'non-business':
      return 'General'
    case 'confidential':
    case 'business':
      return 'Confidential'
    case 'blocked':
      return 'Blocked'
    default:
      return null
  }
}

// ---------------------------------------------------------------------------
// Input shapes (tolerant of the casing drift across BAP / Power Platform API)
// ---------------------------------------------------------------------------

export interface RawConnectorGroup {
  classification?: string
  connectors?: Array<{ id?: string; name?: string; type?: string }>
}

export interface RawDlpPolicy {
  name?: string
  displayName?: string
  defaultConnectorsClassification?: string
  environmentType?: string
  environments?: Array<{ name?: string; id?: string }>
  connectorGroups?: RawConnectorGroup[]
}

export interface RawExemptResource {
  /** Resource id as the service reports it; shape varies by resource type. */
  id?: string
  resourceId?: string
  name?: string
  type?: string
}

/** `connectorActionConfigurations` / `endpointConfigurations` from policyconnectorconfigurations. */
export interface RawConnectorConfigurations {
  connectorActionConfigurations?: Array<{
    connectorId?: string
    defaultConnectorActionRuleBehavior?: string
    actionRules?: Array<{ actionId?: string; behavior?: string }>
  }>
  endpointConfigurations?: Array<{
    connectorId?: string
    defaultEndpointRuleBehavior?: string
    endpointRules?: Array<{ order?: number; endpoint?: string; behavior?: string }>
  }>
}

export interface AcpAllowedConnector {
  connectorId: string
  connectorName: string
  actionsMode: string
  allowedActions: string[]
}

export interface AcpContext {
  /** No ACP assigned to the environment → ACP contributes nothing. */
  assigned: boolean
  /** Under `AcpOnly` the classic policy verdict is reported but not enforced. */
  enforcementMode: 'Mixed' | 'AcpOnly'
  allowedConnectors: AcpAllowedConnector[]
  policyIds: string[]
}

export type ConnectorKind = 'certified' | 'custom' | 'http' | 'virtual' | 'unknown'

export interface ResourceConnector {
  /** `/providers/Microsoft.PowerApps/apis/shared_office365` or a bare `shared_office365`. */
  id: string
  displayName?: string
  kind?: ConnectorKind
  /** Operation ids referenced by the resource, when the definition exposed them. */
  actions?: string[]
  /** Static endpoints referenced by the resource (hosts / URLs). */
  endpoints?: string[]
}

export interface GovernedResource {
  id: string
  name: string
  type: 'Flow' | 'CanvasApp' | 'CodeApp' | 'Agent' | 'DesktopFlow'
  environmentId: string
  environmentName?: string
  owner?: string
  state?: string
  connectors: ResourceConnector[]
}

// ---------------------------------------------------------------------------
// Connector identity
// ---------------------------------------------------------------------------

/** Lowercased last path segment, e.g. `shared_office365`. Comparison key everywhere. */
export function connectorKey(connectorId: string): string {
  if (!connectorId) return ''
  const trimmed = connectorId.trim().replace(/\/+$/, '')
  const segment = trimmed.split('/').filter(Boolean).pop() ?? trimmed
  return segment.toLowerCase()
}

const HTTP_CONNECTOR_KEYS = new Set([
  'shared_webcontents',
  'shared_uiflow',
  'http',
  'shared_http',
  'shared_httpwithazuread',
  'shared_httpwebhook',
  'shared_request',
])

/**
 * ACP applies to certified connectors only, so anything we can identify as
 * custom / HTTP / virtual must be excluded from its default-deny verdict.
 * `unknown` is treated as certified — the connector catalog is the authority and
 * when it is unavailable we would rather report than silently drop a connector.
 */
export function classifyConnectorKind(
  connector: ResourceConnector,
  certifiedKeys?: Set<string>
): ConnectorKind {
  if (connector.kind) return connector.kind
  const key = connectorKey(connector.id)
  if (!key) return 'unknown'
  if (HTTP_CONNECTOR_KEYS.has(key)) return 'http'
  // Copilot Studio knowledge capabilities are modelled as virtual connectors and
  // carry dedicated ids rather than the `shared_` prefix.
  if (key.startsWith('cs') && !key.startsWith('shared_')) return 'virtual'
  if (!key.startsWith('shared_')) return 'custom'
  if (certifiedKeys && certifiedKeys.size > 0) {
    return certifiedKeys.has(key) ? 'certified' : 'custom'
  }
  return 'certified'
}

export function isAcpGoverned(kind: ConnectorKind): boolean {
  return kind === 'certified' || kind === 'unknown'
}

// ---------------------------------------------------------------------------
// Policy normalization
// ---------------------------------------------------------------------------

export type PolicyEnvironmentScope = 'AllEnvironments' | 'OnlyEnvironments' | 'ExceptEnvironments'

export interface NormalizedPolicy {
  name: string
  displayName: string
  scope: PolicyEnvironmentScope
  scopedEnvironmentIds: string[]
  defaultClassification: DlpClassification
  /** connector key → classification, for connectors the policy lists explicitly. */
  explicit: Map<string, DlpClassification>
  /** connector key → display name, harvested from the policy payload. */
  displayNames: Map<string, string>
  counts: Record<DlpClassification, number>
}

function normalizeScope(value: unknown): PolicyEnvironmentScope {
  if (typeof value === 'string') {
    switch (value.trim().toLowerCase()) {
      case 'onlyenvironments':
        return 'OnlyEnvironments'
      case 'exceptenvironments':
        return 'ExceptEnvironments'
      case 'allenvironments':
        return 'AllEnvironments'
    }
  }
  return 'AllEnvironments'
}

export function normalizePolicy(policy: RawDlpPolicy): NormalizedPolicy {
  const explicit = new Map<string, DlpClassification>()
  const displayNames = new Map<string, string>()
  const counts: Record<DlpClassification, number> = { General: 0, Confidential: 0, Blocked: 0 }

  for (const group of policy.connectorGroups ?? []) {
    const classification = normalizeClassification(group.classification)
    if (!classification) continue
    for (const connector of group.connectors ?? []) {
      const key = connectorKey(connector.id ?? connector.name ?? '')
      if (!key) continue
      // First classification wins; a connector should not appear in two groups.
      if (!explicit.has(key)) {
        explicit.set(key, classification)
        counts[classification] += 1
      }
      if (connector.name && !displayNames.has(key)) displayNames.set(key, connector.name)
    }
  }

  return {
    name: policy.name ?? '',
    displayName: policy.displayName ?? policy.name ?? 'Unnamed policy',
    scope: normalizeScope(policy.environmentType),
    scopedEnvironmentIds: (policy.environments ?? [])
      .map((environment) => environment.name ?? environment.id ?? '')
      .filter(Boolean),
    defaultClassification:
      normalizeClassification(policy.defaultConnectorsClassification) ??
      FALLBACK_DEFAULT_CLASSIFICATION,
    explicit,
    displayNames,
    counts,
  }
}

/** Resolve scope before evaluating anything — `ExceptEnvironments` inverts the list. */
export function isEnvironmentInScope(policy: NormalizedPolicy, environmentId: string): boolean {
  if (policy.scope === 'AllEnvironments') return true
  const listed = policy.scopedEnvironmentIds.some(
    (id) => id.toLowerCase() === environmentId.toLowerCase()
  )
  return policy.scope === 'OnlyEnvironments' ? listed : !listed
}

export interface ConnectorVerdict {
  key: string
  connectorId: string
  displayName: string
  kind: ConnectorKind
  classification: DlpClassification
  /** True when the classification came from the policy default rather than an explicit entry. */
  fromDefaultGroup: boolean
}

export function resolveConnector(
  policy: NormalizedPolicy,
  connector: ResourceConnector,
  certifiedKeys?: Set<string>
): ConnectorVerdict {
  const key = connectorKey(connector.id)
  const explicit = policy.explicit.get(key)
  return {
    key,
    connectorId: connector.id,
    displayName:
      connector.displayName ??
      policy.displayNames.get(key) ??
      key.replace(/^shared_/, '') ??
      key,
    kind: classifyConnectorKind(connector, certifiedKeys),
    classification: explicit ?? policy.defaultClassification,
    fromDefaultGroup: explicit === undefined,
  }
}

// ---------------------------------------------------------------------------
// Classic DLP
// ---------------------------------------------------------------------------

export interface ClassicVerdict {
  violated: boolean
  reason: string
  blockedConnectors: string[]
  /** The distinct non-blocked groups in play — >1 is a cross-group violation. */
  groupsInPlay: DlpClassification[]
}

export function evaluateClassicDlp(connectors: ConnectorVerdict[]): ClassicVerdict {
  const blocked = connectors.filter((connector) => connector.classification === 'Blocked')
  const groups = new Set<DlpClassification>()
  for (const connector of connectors) {
    if (connector.classification !== 'Blocked') groups.add(connector.classification)
  }
  const groupsInPlay = [...groups]

  if (blocked.length > 0) {
    const names = [...new Set(blocked.map((connector) => connector.displayName))]
    return {
      violated: true,
      reason: `Blocked connector: ${names.join(', ')}`,
      blockedConnectors: names,
      groupsInPlay,
    }
  }

  if (groupsInPlay.length > 1) {
    // Note which side of the mix came from the default group — that is the part
    // an admin reading the policy in the portal will not see listed anywhere.
    const viaDefault = connectors.filter((connector) => connector.fromDefaultGroup)
    const labels = groupsInPlay.map((group) => CLASSIFICATION_LABEL[group]).sort()
    const suffix =
      viaDefault.length > 0
        ? ` (via default group: ${[...new Set(viaDefault.map((c) => c.displayName))].join(', ')})`
        : ''
    return {
      violated: true,
      reason: `Cross-group data sharing: ${labels.join(' + ')}${suffix}`,
      blockedConnectors: [],
      groupsInPlay,
    }
  }

  return { violated: false, reason: '', blockedConnectors: [], groupsInPlay }
}

// ---------------------------------------------------------------------------
// Granular DLP — connector action control + endpoint filtering
// ---------------------------------------------------------------------------

export interface GranularRules {
  available: boolean
  actions: Map<string, { defaultBehavior: string; rules: Map<string, string> }>
  endpoints: Map<string, Array<{ order: number; endpoint: string; behavior: string }>>
}

export function normalizeGranularRules(raw: RawConnectorConfigurations | null): GranularRules {
  const actions = new Map<string, { defaultBehavior: string; rules: Map<string, string> }>()
  const endpoints = new Map<string, Array<{ order: number; endpoint: string; behavior: string }>>()

  for (const configuration of raw?.connectorActionConfigurations ?? []) {
    const key = connectorKey(configuration.connectorId ?? '')
    if (!key) continue
    const rules = new Map<string, string>()
    for (const rule of configuration.actionRules ?? []) {
      if (rule.actionId) rules.set(rule.actionId.toLowerCase(), rule.behavior ?? 'Allow')
    }
    actions.set(key, {
      defaultBehavior: configuration.defaultConnectorActionRuleBehavior ?? 'Allow',
      rules,
    })
  }

  for (const configuration of raw?.endpointConfigurations ?? []) {
    const key = connectorKey(configuration.connectorId ?? '')
    if (!key) continue
    endpoints.set(
      key,
      (configuration.endpointRules ?? [])
        .map((rule, index) => ({
          order: typeof rule.order === 'number' ? rule.order : index,
          endpoint: rule.endpoint ?? '',
          behavior: rule.behavior ?? 'Allow',
        }))
        .filter((rule) => rule.endpoint)
        .sort((a, b) => a.order - b.order)
    )
  }

  return { available: actions.size > 0 || endpoints.size > 0, actions, endpoints }
}

function isDenyBehavior(behavior: string): boolean {
  return /deny|block/i.test(behavior)
}

/** First matching rule wins, in `order`. `*` is the only wildcard the service supports. */
export function resolveEndpointBehavior(
  endpoint: string,
  rules: Array<{ order: number; endpoint: string; behavior: string }>
): string | null {
  for (const rule of rules) {
    const pattern = new RegExp(
      `^${rule.endpoint.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\\\*/g, '.*')}$`,
      'i'
    )
    if (pattern.test(endpoint)) return rule.behavior
  }
  return null
}

export interface GranularVerdict {
  violated: boolean
  reasons: string[]
}

export function evaluateGranularDlp(
  connectors: ConnectorVerdict[],
  resourceConnectors: ResourceConnector[],
  rules: GranularRules
): GranularVerdict {
  if (!rules.available) return { violated: false, reasons: [] }

  const reasons: string[] = []
  const byKey = new Map(resourceConnectors.map((c) => [connectorKey(c.id), c]))

  for (const connector of connectors) {
    const usage = byKey.get(connector.key)

    const actionConfig = rules.actions.get(connector.key)
    if (actionConfig && usage?.actions?.length) {
      const blocked = usage.actions.filter((action) => {
        const behavior = actionConfig.rules.get(action.toLowerCase())
        // Only report actions we can prove are denied. An action with no rule
        // falls to the connector default, which we report only when it denies.
        return behavior ? isDenyBehavior(behavior) : isDenyBehavior(actionConfig.defaultBehavior)
      })
      if (blocked.length > 0) {
        reasons.push(`${connector.displayName}: blocked action ${[...new Set(blocked)].join(', ')}`)
      }
    }

    const endpointRules = rules.endpoints.get(connector.key)
    if (endpointRules?.length && usage?.endpoints?.length) {
      const denied = usage.endpoints.filter((endpoint) => {
        const behavior = resolveEndpointBehavior(endpoint, endpointRules)
        return behavior ? isDenyBehavior(behavior) : false
      })
      if (denied.length > 0) {
        reasons.push(`${connector.displayName}: denied endpoint ${[...new Set(denied)].join(', ')}`)
      }
    }
  }

  return { violated: reasons.length > 0, reasons }
}

// ---------------------------------------------------------------------------
// Advanced connector policies
// ---------------------------------------------------------------------------

export interface AcpVerdict {
  violated: boolean
  reason: string
  /** Connectors ACP does not govern, so default-deny was deliberately not applied. */
  skippedConnectors: string[]
}

export function evaluateAcp(connectors: ConnectorVerdict[], acp: AcpContext | null): AcpVerdict {
  if (!acp?.assigned) return { violated: false, reason: '', skippedConnectors: [] }

  const allowed = new Map(
    acp.allowedConnectors.map((connector) => [connectorKey(connector.connectorId), connector])
  )

  const blocked: string[] = []
  const restricted: string[] = []
  const skipped: string[] = []

  for (const connector of connectors) {
    if (!isAcpGoverned(connector.kind)) {
      skipped.push(connector.displayName)
      continue
    }
    const entry = allowed.get(connector.key)
    if (!entry) {
      blocked.push(connector.displayName)
      continue
    }
    // A connector can be on the allowlist but with only some of its actions
    // permitted — the allowlist alone is not the whole verdict.
    if (entry.actionsMode.toLowerCase() === 'someallowed' && entry.allowedActions.length > 0) {
      restricted.push(`${connector.displayName} (only ${entry.allowedActions.join(', ')})`)
    }
  }

  const reasons: string[] = []
  if (blocked.length > 0) {
    reasons.push(`Not on ACP allowlist (default-deny): ${[...new Set(blocked)].join(', ')}`)
  }
  if (restricted.length > 0) {
    reasons.push(`Action-restricted by ACP: ${[...new Set(restricted)].join('; ')}`)
  }

  return {
    violated: blocked.length > 0,
    reason: reasons.join(' | '),
    skippedConnectors: [...new Set(skipped)],
  }
}

// ---------------------------------------------------------------------------
// Combined verdict
// ---------------------------------------------------------------------------

export interface ResourceImpact {
  resourceId: string
  resourceName: string
  resourceType: GovernedResource['type']
  environmentId: string
  environmentName?: string
  owner?: string
  state?: string
  connectors: ConnectorVerdict[]
  exempt: boolean
  /** True when a connector was classified by the policy default rather than explicitly. */
  reliesOnDefaultGroup: boolean
  classic: ClassicVerdict
  granular: GranularVerdict
  acp: AcpVerdict
  impacted: boolean
  impactSources: string[]
  /** Populated when a verdict was computed but is not enforced in this environment. */
  notes: string[]
}

export interface EvaluateOptions {
  policy: NormalizedPolicy
  granular: GranularRules
  /** environment id (lowercased) → ACP context. */
  acpByEnvironment: Map<string, AcpContext>
  /** Lowercased resource ids exempted from this policy. */
  exemptResourceIds: Set<string>
  /** Connector keys known to be certified, from the connector catalog. */
  certifiedKeys?: Set<string>
}

export function evaluateResource(
  resource: GovernedResource,
  options: EvaluateOptions
): ResourceImpact | null {
  const { policy, granular, acpByEnvironment, exemptResourceIds, certifiedKeys } = options

  const acp = acpByEnvironment.get(resource.environmentId.toLowerCase()) ?? null
  const policyApplies = isEnvironmentInScope(policy, resource.environmentId)

  // Out of scope for the classic policy and no ACP either → nothing governs it.
  if (!policyApplies && !acp?.assigned) return null

  const connectors = resource.connectors.map((connector) =>
    resolveConnector(policy, connector, certifiedKeys)
  )

  const exempt = exemptResourceIds.has(resource.id.toLowerCase())
  const notes: string[] = []

  const classic =
    policyApplies && !exempt
      ? evaluateClassicDlp(connectors)
      : { violated: false, reason: '', blockedConnectors: [], groupsInPlay: [] }

  if (!policyApplies) {
    notes.push(`Policy scope (${policy.scope}) excludes this environment.`)
  }
  if (exempt) {
    notes.push('Resource is on the policy exemption list.')
  }

  const granularVerdict =
    policyApplies && !exempt
      ? evaluateGranularDlp(connectors, resource.connectors, granular)
      : { violated: false, reasons: [] }

  const acpVerdict = evaluateAcp(connectors, acp)

  // Under ACP-only the classic policy is not evaluated by the service at all.
  const classicEnforced = acp?.enforcementMode !== 'AcpOnly'
  if (!classicEnforced && (classic.violated || granularVerdict.violated)) {
    notes.push('Environment is in ACP-only mode — the classic policy verdict is not enforced.')
  }
  if (acpVerdict.skippedConnectors.length > 0) {
    notes.push(
      `ACP governs certified connectors only; not evaluated: ${acpVerdict.skippedConnectors.join(', ')}.`
    )
  }

  const impactSources: string[] = []
  if (classic.violated && classicEnforced) impactSources.push('DLP')
  if (granularVerdict.violated && classicEnforced) impactSources.push('Granular DLP')
  if (acpVerdict.violated) impactSources.push('ACP')

  return {
    resourceId: resource.id,
    resourceName: resource.name,
    resourceType: resource.type,
    environmentId: resource.environmentId,
    environmentName: resource.environmentName,
    owner: resource.owner,
    state: resource.state,
    connectors,
    exempt,
    reliesOnDefaultGroup: connectors.some((connector) => connector.fromDefaultGroup),
    classic,
    granular: granularVerdict,
    acp: acpVerdict,
    impacted: impactSources.length > 0,
    impactSources,
    notes,
  }
}

export interface ImpactSummary {
  totalResources: number
  evaluatedResources: number
  impactedResources: number
  impactedByDlp: number
  impactedByGranularDlp: number
  impactedByAcp: number
  exemptResources: number
  /** Impacted only because a connector fell into the policy's default group. */
  impactedViaDefaultGroup: number
  resourcesWithoutConnectors: number
  byType: Record<string, number>
}

export function summarize(
  impacts: ResourceImpact[],
  totalResources: number,
  resourcesWithoutConnectors: number
): ImpactSummary {
  const byType: Record<string, number> = {}
  let impacted = 0
  let dlp = 0
  let granular = 0
  let acp = 0
  let exempt = 0
  let viaDefault = 0

  for (const impact of impacts) {
    if (impact.exempt) exempt += 1
    if (!impact.impacted) continue
    impacted += 1
    byType[impact.resourceType] = (byType[impact.resourceType] ?? 0) + 1
    if (impact.impactSources.includes('DLP')) dlp += 1
    if (impact.impactSources.includes('Granular DLP')) granular += 1
    if (impact.impactSources.includes('ACP')) acp += 1
    // Would this still be a violation if the default group were ignored, the way
    // most impact scripts ignore it?
    if (impact.classic.violated && impact.classic.blockedConnectors.length === 0) {
      const explicitGroups = new Set(
        impact.connectors
          .filter((connector) => !connector.fromDefaultGroup && connector.classification !== 'Blocked')
          .map((connector) => connector.classification)
      )
      if (explicitGroups.size <= 1) viaDefault += 1
    }
  }

  return {
    totalResources,
    evaluatedResources: impacts.length,
    impactedResources: impacted,
    impactedByDlp: dlp,
    impactedByGranularDlp: granular,
    impactedByAcp: acp,
    exemptResources: exempt,
    impactedViaDefaultGroup: viaDefault,
    resourcesWithoutConnectors,
    byType,
  }
}
