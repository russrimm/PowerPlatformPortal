/**
 * Shared Cosmos DB configuration detection.
 *
 * Durable audit persistence, KPI snapshots, drift snapshots and per-user
 * settings all live in Cosmos DB, but Cosmos is optional so the app can run
 * locally without it. That fallback is silent by design, and for audit it is a
 * compliance problem rather than a convenience:
 *
 *  - Audit trail: `logSensitiveAction` in `src/lib/securityAudit.ts` wraps its
 *    write in a try/catch that only `console.error`s the failure. With no
 *    Cosmos endpoint, `assertCosmosConfigured()` throws, the catch swallows it,
 *    and the originating request still succeeds. The privileged action happens
 *    and no durable record of it is kept.
 *  - Scheduled jobs: the `audit-log-ingest` and `kpi-snapshot` WebJobs write
 *    their output to Cosmos, so without it they run to completion and persist
 *    nothing.
 *
 * This module centralizes the env-var detection so the startup check in
 * `instrumentation.ts` cannot drift from the client. It deliberately does NOT
 * import `@azure/cosmos` or `src/lib/cosmos/cosmosClient.ts`: instrumentation
 * runs on every boot, and pulling the SDK in just to read an env var would add
 * startup cost for no benefit.
 */

/** Env var that, when set, indicates a Cosmos DB backend is configured. */
export const COSMOS_ENV_VARS = ['COSMOS_DB_ENDPOINT'] as const

/**
 * True when the process has enough configuration to reach Cosmos DB.
 *
 * Mirrors `isCosmosConfigured()` / `assertCosmosConfigured()` in
 * `src/lib/cosmos/cosmosClient.ts`, both of which gate on the endpoint alone.
 * The database and container IDs all have defaults, so the endpoint is the only
 * value that decides whether Cosmos is reachable.
 */
export function isCosmosConfigured(env: NodeJS.ProcessEnv = process.env): boolean {
  return Boolean(env.COSMOS_DB_ENDPOINT)
}

/**
 * True when the operator has opted into failing startup rather than running
 * without durable audit persistence. Set `PORTAL360_REQUIRE_COSMOS=1`.
 */
export function isCosmosRequired(env: NodeJS.ProcessEnv = process.env): boolean {
  const raw = env.PORTAL360_REQUIRE_COSMOS?.trim().toLowerCase()
  return raw === '1' || raw === 'true'
}
