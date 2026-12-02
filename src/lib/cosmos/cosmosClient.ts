import "server-only"

import { CosmosClient, type Container } from "@azure/cosmos"
import { cache } from "react"

import { buildCosmosCredential } from "@/lib/cosmos/credential"

const cosmosEndpoint = process.env.COSMOS_DB_ENDPOINT
const cosmosDatabaseId = process.env.COSMOS_DB_DATABASE_ID || "portal360"
const auditContainerId = process.env.COSMOS_DB_AUDIT_CONTAINER_ID || "audit-logs"
const userSettingsContainerId =
  process.env.COSMOS_DB_USER_SETTINGS_CONTAINER_ID || "user-settings"
const kpiSnapshotsContainerId =
  process.env.COSMOS_DB_KPI_SNAPSHOTS_CONTAINER_ID || "kpi-snapshots"
const driftSnapshotsContainerId =
  process.env.COSMOS_DB_DRIFT_SNAPSHOTS_CONTAINER_ID || "drift-snapshots"
const paygGuardrailsContainerId =
  process.env.COSMOS_DB_PAYG_GUARDRAILS_CONTAINER_ID || "payg-guardrails"

const KPI_SNAPSHOT_DEFAULT_RETENTION_DAYS = 90
const KPI_SNAPSHOT_MIN_RETENTION_DAYS = 7
const KPI_SNAPSHOT_MAX_RETENTION_DAYS = 730

const DRIFT_SNAPSHOT_DEFAULT_RETENTION_DAYS = 180
const DRIFT_SNAPSHOT_MIN_RETENTION_DAYS = 30
const DRIFT_SNAPSHOT_MAX_RETENTION_DAYS = 730

const PAYG_EVALUATION_DEFAULT_RETENTION_DAYS = 180
const PAYG_EVALUATION_MIN_RETENTION_DAYS = 30
const PAYG_EVALUATION_MAX_RETENTION_DAYS = 730

/**
 * Retention for KPI snapshots, enforced by Cosmos native TTL rather than a
 * cleanup job. Bounded so a typo cannot set retention to a decade.
 */
export function getKpiSnapshotRetentionDays(): number {
  const raw = Number.parseInt(process.env.KPI_SNAPSHOT_RETENTION_DAYS ?? "", 10)
  if (!Number.isFinite(raw)) return KPI_SNAPSHOT_DEFAULT_RETENTION_DAYS
  return Math.min(
    KPI_SNAPSHOT_MAX_RETENTION_DAYS,
    Math.max(KPI_SNAPSHOT_MIN_RETENTION_DAYS, raw)
  )
}

export function getKpiSnapshotTtlSeconds(): number {
  return getKpiSnapshotRetentionDays() * 24 * 60 * 60
}

/**
 * Retention for tenant drift snapshots. Longer than KPI snapshots because a
 * drift investigation routinely reaches back a couple of quarters to answer
 * "when did this allocation actually change?".
 *
 * The approved baseline is written with `ttl: -1` so it never expires — only
 * historical snapshots age out.
 */
export function getDriftSnapshotRetentionDays(): number {
  const raw = Number.parseInt(process.env.DRIFT_SNAPSHOT_RETENTION_DAYS ?? "", 10)
  if (!Number.isFinite(raw)) return DRIFT_SNAPSHOT_DEFAULT_RETENTION_DAYS
  return Math.min(
    DRIFT_SNAPSHOT_MAX_RETENTION_DAYS,
    Math.max(DRIFT_SNAPSHOT_MIN_RETENTION_DAYS, raw)
  )
}

export function getDriftSnapshotTtlSeconds(): number {
  return getDriftSnapshotRetentionDays() * 24 * 60 * 60
}

/**
 * Retention for pay-as-you-go guardrail evaluation records. These are the
 * evidence trail for "why did this environment stop being billable?", so the
 * default matches the drift window rather than the shorter KPI one.
 *
 * Guardrail *configuration* documents are written with `ttl: -1` and are not
 * affected by this value.
 */
export function getPaygEvaluationRetentionDays(): number {
  const raw = Number.parseInt(process.env.PAYG_EVALUATION_RETENTION_DAYS ?? "", 10)
  if (!Number.isFinite(raw)) return PAYG_EVALUATION_DEFAULT_RETENTION_DAYS
  return Math.min(
    PAYG_EVALUATION_MAX_RETENTION_DAYS,
    Math.max(PAYG_EVALUATION_MIN_RETENTION_DAYS, raw)
  )
}

export function getPaygEvaluationTtlSeconds(): number {
  return getPaygEvaluationRetentionDays() * 24 * 60 * 60
}

/**
 * True when Cosmos is configured. Callers that can degrade gracefully (e.g. the
 * KPI snapshot store falling back to local disk in dev) should check this rather
 * than catching the throw from `assertCosmosConfigured`.
 */
export function isCosmosConfigured(): boolean {
  return Boolean(cosmosEndpoint)
}

function assertCosmosConfigured(): void {
  if (!cosmosEndpoint) {
    throw new Error("COSMOS_DB_ENDPOINT is not configured")
  }
}

export const getCosmosClient = cache(() => {
  assertCosmosConfigured()

  const credential = buildCosmosCredential()
  return new CosmosClient({
    endpoint: cosmosEndpoint as string,
    aadCredentials: credential,
    connectionPolicy: { requestTimeout: 8000 },
  })
})

export const getCosmosContainers = cache(async () => {
  const client = getCosmosClient()
  const database = client.database(cosmosDatabaseId)

  const { container: auditContainer } = await database.containers.createIfNotExists({
    id: auditContainerId,
    partitionKey: {
      paths: ["/tenantId"],
    },
  })

  const { container: userSettingsContainer } =
    await database.containers.createIfNotExists({
      id: userSettingsContainerId,
      partitionKey: {
        paths: ["/userId"],
      },
    })

  return {
    auditContainer,
    userSettingsContainer,
    databaseId: cosmosDatabaseId,
  } satisfies {
    auditContainer: Container
    userSettingsContainer: Container
    databaseId: string
  }
})

/**
 * KPI snapshot container, provisioned separately from `getCosmosContainers` so
 * the audit-log write path does not pay for a container it never touches.
 *
 * Documents expire via Cosmos native TTL (`defaultTtl`), so retention needs no
 * cleanup job. `createIfNotExists` will not retune TTL on an existing container
 * — change `defaultTtl` in the portal or via IaC if retention is adjusted after
 * first provisioning.
 */
export const getKpiSnapshotsContainer = cache(async () => {
  assertCosmosConfigured()

  const client = getCosmosClient()
  const database = client.database(cosmosDatabaseId)

  const { container } = await database.containers.createIfNotExists({
    id: kpiSnapshotsContainerId,
    partitionKey: {
      paths: ["/tenantId"],
    },
    defaultTtl: getKpiSnapshotTtlSeconds(),
  })

  return container
})

export const getKpiSnapshotsContainerReadOnly = cache((): Container => {
  assertCosmosConfigured()
  return getCosmosClient().database(cosmosDatabaseId).container(kpiSnapshotsContainerId)
})

/**
 * Tenant drift snapshot container.
 *
 * Holds both the approved baseline (`ttl: -1`, one document per tenant) and the
 * rolling history of captured snapshots, which expire via the container's
 * `defaultTtl`. `createIfNotExists` will not retune TTL on an existing
 * container — adjust `defaultTtl` in the portal or IaC if retention changes
 * after first provisioning.
 */
export const getDriftSnapshotsContainer = cache(async () => {
  assertCosmosConfigured()

  const client = getCosmosClient()
  const database = client.database(cosmosDatabaseId)

  const { container } = await database.containers.createIfNotExists({
    id: driftSnapshotsContainerId,
    partitionKey: {
      paths: ["/tenantId"],
    },
    defaultTtl: getDriftSnapshotTtlSeconds(),
  })

  return container
})

export const getDriftSnapshotsContainerReadOnly = cache((): Container => {
  assertCosmosConfigured()
  return getCosmosClient().database(cosmosDatabaseId).container(driftSnapshotsContainerId)
})

/**
 * Pay-as-you-go budget guardrail container.
 *
 * Holds two document types partitioned by `/tenantId`: the guardrail
 * configuration for each billing policy (`ttl: -1`, never expires — losing it
 * silently disarms a spend ceiling, which is strictly worse than stale data)
 * and the rolling evaluation history, which ages out via the container's
 * `defaultTtl`.
 *
 * `createIfNotExists` will not retune TTL on an existing container — adjust
 * `defaultTtl` in the portal or IaC if retention changes after provisioning.
 */
export const getPaygGuardrailsContainer = cache(async () => {
  assertCosmosConfigured()

  const client = getCosmosClient()
  const database = client.database(cosmosDatabaseId)

  const { container } = await database.containers.createIfNotExists({
    id: paygGuardrailsContainerId,
    partitionKey: {
      paths: ["/tenantId"],
    },
    defaultTtl: getPaygEvaluationTtlSeconds(),
  })

  return container
})

export const getPaygGuardrailsContainerReadOnly = cache((): Container => {
  assertCosmosConfigured()
  return getCosmosClient().database(cosmosDatabaseId).container(paygGuardrailsContainerId)
})

export const getCosmosContainersReadOnly = cache(() => {
  const client = getCosmosClient()
  const database = client.database(cosmosDatabaseId)

  return {
    auditContainer: database.container(auditContainerId),
    userSettingsContainer: database.container(userSettingsContainerId),
    databaseId: cosmosDatabaseId,
  } satisfies {
    auditContainer: Container
    userSettingsContainer: Container
    databaseId: string
  }
})

/**
 * The database and the containers the portal reads and writes at runtime, for
 * read-only health probes. Logical names are stable; the values are the
 * configured IDs. The KPI snapshot container is not listed because no code in
 * this standalone portal uses it.
 */
export function getCosmosProbeTargets(): { databaseId: string; containers: Record<string, string> } {
  return {
    databaseId: cosmosDatabaseId,
    containers: {
      audit: auditContainerId,
      "user-settings": userSettingsContainerId,
      "drift-snapshots": driftSnapshotsContainerId,
      "payg-guardrails": paygGuardrailsContainerId,
    },
  }
}

export function getCosmosTenantId(): string {
  return (
    process.env.AUTH_AZURE_AD_TENANT_ID ||
    process.env.AZURE_TENANT_ID ||
    "unknown-tenant"
  )
}
