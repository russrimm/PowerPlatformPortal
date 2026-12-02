/**
 * Power Platform tenant drift — domain model.
 *
 * Drift is the difference between an **approved baseline** (the intended state
 * an admin signed off on) and a **current snapshot** collected from live APIs.
 *
 * The model is deliberately signal-agnostic: every collector reduces its
 * upstream payload to a flat list of {@link DriftFact}, and a single differ
 * (`diffSnapshots` in `./engine`) produces findings. Adding a new signal
 * therefore needs a collector and a definition entry — never new diff logic.
 */

import type { AccessCause } from '@/lib/accessState'

/** Comparable leaf value. Collectors must flatten to these. */
export type DriftValue = string | number | boolean | null

export type DriftSignalId =
  | 'allocations'
  | 'agentLimits'
  | 'billingPolicies'
  | 'dataverseCapacity'
  | 'environments'
  | 'harnessAdoption'
  | 'azureSpend'
  | 'consumption'

export type DriftSeverity = 'info' | 'low' | 'medium' | 'high'

export type DriftChangeKind = 'added' | 'removed' | 'changed'

/**
 * How trustworthy the upstream source is. Surfaced in the UI so an operator can
 * weigh a finding that came from an undocumented endpoint differently from one
 * backed by a GA contract.
 */
export type SourceConfidence = 'documented' | 'preview' | 'undocumented'

/** Collector outcome. `unavailable` is not an error — it renders as "not collected". */
export type DriftSignalStatus = 'ok' | 'unavailable' | 'unauthorized'

/**
 * One comparable unit inside a signal — an environment's allocation, a billing
 * policy, an agent's threshold.
 */
export interface DriftFact {
  /** Stable identity within the signal. Diffing is keyed on this. */
  key: string
  /** Human-readable label for the UI. */
  label: string
  /** The only fields compared between baseline and current. */
  attributes: Record<string, DriftValue>
  /** Extra display context. Never diffed, so churn here cannot create noise. */
  context?: Record<string, DriftValue>
}

export interface DriftSignalResult {
  signal: DriftSignalId
  status: DriftSignalStatus
  facts: DriftFact[]
  /**
   * Client-safe explanation when `status !== 'ok'`. Must never carry an upstream
   * error message, URL, or stack frame.
   */
  note?: string
  /** Why this signal was not collected, so the report can say who can fix it. Absent when `status` is `ok`. */
  cause?: AccessCause
  requiredScopes?: string[]
  /** Wall-clock cost of the collector, for the freshness panel. */
  durationMs?: number
}

export interface DriftSnapshot {
  /** `snapshot|<ISO timestamp>` or `baseline` — assigned by the store. */
  id: string
  tenantId: string
  capturedAt: string
  signals: DriftSignalResult[]
}

export interface DriftBaseline extends DriftSnapshot {
  approvedBy: string
  approvedAt: string
  /** Optional operator note explaining what this baseline represents. */
  label?: string
}

export interface DriftFinding {
  signal: DriftSignalId
  kind: DriftChangeKind
  /** Fact key the finding applies to. */
  key: string
  label: string
  /** Set only when `kind === 'changed'`. */
  attribute?: string
  baselineValue?: DriftValue
  currentValue?: DriftValue
  /** Display details for an added fact. Not used to compare or date findings. */
  details?: Record<string, DriftValue>
  severity: DriftSeverity
  /**
   * Capture time of the earliest snapshot that already showed this exact
   * finding, i.e. when the change was first *observed*. Null when no snapshot
   * history is available.
   *
   * Snapshots are periodic, so this is the observation time, not the moment the
   * change was actually made upstream — the real change happened somewhere
   * between the previous snapshot and this one.
   */
  firstObservedAt?: string | null
  /**
   * True when the finding was already present in the oldest snapshot we still
   * retain, so `firstObservedAt` is an upper bound ("on or before") rather than
   * a first sighting.
   */
  firstObservedIsUpperBound?: boolean
}

export interface DriftSignalReport {
  signal: DriftSignalId
  definition: DriftSignalDefinition
  status: DriftSignalStatus
  note?: string
  /** Why the signal was not collected, decided by the server. See `AccessCause`. */
  cause?: AccessCause
  /** Scope names the server reported for a consent gap. */
  requiredScopes?: string[]
  findings: DriftFinding[]
  /** Fact count in the current snapshot. */
  currentCount: number
  /** Fact count in the baseline, or null when no baseline covers this signal. */
  baselineCount: number | null
}

export interface DriftReport {
  tenantId: string
  capturedAt: string
  /** Null when no baseline has been approved yet. */
  baselineApprovedAt: string | null
  baselineApprovedBy: string | null
  baselineLabel: string | null
  hasBaseline: boolean
  /** Capture time of the oldest retained snapshot, or null when none exist. */
  oldestSnapshotAt: string | null
  /** Number of retained snapshots used to date findings. */
  snapshotCount: number
  signals: DriftSignalReport[]
  totals: Record<DriftSeverity, number> & { findings: number }
}

/** How often the signal is expected to be reviewed. Presentational only. */
export type DriftCadence = 'continuous' | 'daily' | 'weekly' | 'monthly' | 'on-investigation'

export interface DriftSignalDefinition {
  id: DriftSignalId
  title: string
  description: string
  cadence: DriftCadence
  /** Short human description of the upstream API. */
  source: string
  confidence: SourceConfidence
  /** Severity applied when a fact appears that the baseline did not have. */
  addedSeverity: DriftSeverity
  /** Severity applied when a baseline fact has disappeared. */
  removedSeverity: DriftSeverity
  /** Per-attribute override for `changed` findings. */
  attributeSeverity?: Record<string, DriftSeverity>
  /** Severity for a `changed` finding on an attribute with no override. */
  defaultChangeSeverity: DriftSeverity
  /** Deep link to the authoritative Microsoft surface for this signal. */
  adminCenterUrl?: string
}

export const DRIFT_SEVERITIES: readonly DriftSeverity[] = ['high', 'medium', 'low', 'info'] as const

/**
 * Signal catalog. Severities encode intent: anything that changes *spend
 * exposure* or *guardrail enforcement* is high, while new environments and pure
 * usage movement are informational.
 */
export const DRIFT_SIGNALS: readonly DriftSignalDefinition[] = [
  {
    id: 'allocations',
    title: 'Allocation and TenantPool drift',
    description:
      'Copilot credit allocation per environment and which enforcement rules are armed. Turning TenantPool or PayGo on silently changes who absorbs overage.',
    cadence: 'daily',
    source: 'GET /licensing/allocationsByEnvironment/{environmentId}',
    confidence: 'documented',
    addedSeverity: 'medium',
    removedSeverity: 'high',
    attributeSeverity: {
      allocated: 'medium',
      tenantPool: 'high',
      payGo: 'high',
      deny: 'high',
      throttle: 'high',
      alert: 'low',
    },
    defaultChangeSeverity: 'medium',
    adminCenterUrl: 'https://admin.powerplatform.microsoft.com/licensing/copilotstudio',
  },
  {
    id: 'agentLimits',
    title: 'Agent limit drift',
    description:
      'Per-agent credit thresholds. A raised or removed cap is the most direct path to unplanned consumption.',
    cadence: 'weekly',
    source: 'GET /licensing/environments/{id}/entitlements/MCSMessages/resources',
    confidence: 'documented',
    addedSeverity: 'low',
    removedSeverity: 'high',
    attributeSeverity: {
      limit: 'high',
      stopIfOverCapacity: 'high',
      notifyIfOverCapacity: 'medium',
      notificationThreshold: 'low',
    },
    defaultChangeSeverity: 'medium',
    adminCenterUrl: 'https://admin.powerplatform.microsoft.com/licensing/copilotstudio',
  },
  {
    id: 'billingPolicies',
    title: 'New or changed billing plans',
    description:
      'Pay-as-you-go billing policies and the Azure subscription each one bills to. A new policy creates a new spend channel.',
    cadence: 'weekly',
    source: 'GET /licensing/billingPolicies',
    confidence: 'documented',
    addedSeverity: 'high',
    removedSeverity: 'high',
    attributeSeverity: {
      status: 'high',
      billingInstrumentSubscriptionId: 'high',
      billingInstrumentResourceGroup: 'medium',
      environmentCount: 'medium',
    },
    defaultChangeSeverity: 'medium',
    adminCenterUrl: 'https://admin.powerplatform.microsoft.com/billing/policies',
  },
  {
    id: 'dataverseCapacity',
    title: 'Dataverse capacity position',
    description:
      'Tenant database, file, and log capacity — entitled versus consumed. Overage here is billed as metered storage.',
    cadence: 'weekly',
    source: 'GET /licensing/tenantCapacity',
    confidence: 'documented',
    addedSeverity: 'info',
    removedSeverity: 'info',
    attributeSeverity: {
      consumptionPercent: 'medium',
      isOverage: 'high',
    },
    defaultChangeSeverity: 'low',
    adminCenterUrl: 'https://admin.powerplatform.microsoft.com/analytics/capacity',
  },
  {
    id: 'environments',
    title: 'New environment creation',
    description:
      'Environment inventory with type, Dataverse status, and managed state. Newly observed environments are informational.',
    cadence: 'weekly',
    source: 'GET /providers/Microsoft.BusinessAppPlatform/scopes/admin/environments',
    confidence: 'documented',
    addedSeverity: 'info',
    removedSeverity: 'medium',
    attributeSeverity: {
      environmentSku: 'medium',
      isManaged: 'medium',
      state: 'low',
    },
    defaultChangeSeverity: 'low',
    adminCenterUrl: 'https://admin.powerplatform.microsoft.com/environments',
  },
  {
    id: 'harnessAdoption',
    title: 'Harness adoption',
    description:
      'Agent counts split by generation using the inventory `isCLIAgent` property, which marks harness-built (Modern) agents.',
    cadence: 'weekly',
    source: 'POST /resourcequery/resources/query — microsoft.copilotstudio/agents',
    confidence: 'documented',
    addedSeverity: 'info',
    removedSeverity: 'info',
    attributeSeverity: {
      quarantinedAgents: 'medium',
    },
    defaultChangeSeverity: 'info',
  },
  {
    id: 'azureSpend',
    title: 'Azure spend against billing plans',
    description:
      'Month-to-date Azure cost for Power Platform meters. This is the only signal for metered Dataverse storage, which never raises an overage notification.',
    cadence: 'continuous',
    source: 'POST /providers/Microsoft.CostManagement/query',
    confidence: 'documented',
    addedSeverity: 'medium',
    removedSeverity: 'low',
    attributeSeverity: {
      monthToDateCost: 'medium',
    },
    defaultChangeSeverity: 'low',
    adminCenterUrl:
      'https://portal.azure.com/#view/Microsoft_Azure_CostManagement/Menu/~/costanalysis',
  },
  {
    id: 'consumption',
    title: 'Copilot credit consumption',
    description:
      'Billed and non-billed credit consumption per agent, from the documented Entitlement Insight API.',
    cadence: 'weekly',
    source: 'GET api.powerplatform.com/licensing/entitlements/MCSMessages/resources',
    confidence: 'documented',
    addedSeverity: 'info',
    removedSeverity: 'info',
    attributeSeverity: {
      billedCredits: 'medium',
    },
    defaultChangeSeverity: 'info',
    adminCenterUrl: 'https://admin.powerplatform.microsoft.com/licensing/copilotstudio',
  },
] as const

const SIGNAL_INDEX = new Map<DriftSignalId, DriftSignalDefinition>(
  DRIFT_SIGNALS.map((definition) => [definition.id, definition])
)

export function getDriftSignalDefinition(id: DriftSignalId): DriftSignalDefinition {
  const definition = SIGNAL_INDEX.get(id)
  if (!definition) throw new Error(`Unknown drift signal: ${id}`)
  return definition
}
