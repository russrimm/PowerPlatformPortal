/**
 * Shared Redis configuration detection.
 *
 * Both `src/lib/tokenStore.ts` (OAuth/OBO token storage) and
 * `src/lib/rateLimiter.ts` (sliding-window rate limiting) fall back to a
 * process-local in-memory store when Redis is not configured. That fallback is
 * silent by design so local development works without a cache, but it is unsafe
 * for any multi-instance deployment:
 *
 *  - Token store: a session's tokens live on whichever instance handled the
 *    sign-in. A request routed to a different instance sees no tokens and the
 *    user is forced to re-authenticate (or gets a hard 401).
 *  - Rate limiter: each instance counts independently, so the effective limit is
 *    multiplied by the instance count and the limits stop being meaningful.
 *
 * This module centralizes the env-var detection those two modules use so the
 * startup check in `instrumentation.ts` cannot drift from them. The shared
 * connection itself lives in `src/lib/redis/client.ts`.
 */

/** Env vars that, when set, indicate a Redis backend is configured. */
export const REDIS_ENV_VARS = [
  'AZURE_REDIS_HOST',
  'REDIS_URL',
  'AZURE_REDIS_CONNECTION_STRING',
] as const

/**
 * True when the process has enough configuration to reach a Redis instance.
 *
 * Mirrors the constructor logic in `TokenStore` and `initRedis()` in
 * `rateLimiter.ts`: either an Entra-ID host (`AZURE_REDIS_HOST` +
 * `AZURE_REDIS_USE_ENTRA_ID=true`) or a connection string
 * (`REDIS_URL` / `AZURE_REDIS_CONNECTION_STRING`).
 */
export function isRedisConfigured(env: NodeJS.ProcessEnv = process.env): boolean {
  const entraIdHost = Boolean(env.AZURE_REDIS_HOST) && env.AZURE_REDIS_USE_ENTRA_ID === 'true'
  const connectionString = Boolean(env.REDIS_URL || env.AZURE_REDIS_CONNECTION_STRING)
  return entraIdHost || connectionString
}

/** True when Redis should be used: configured, and not local development. */
export function isRedisEnabledForRuntime(env: NodeJS.ProcessEnv = process.env): boolean {
  // DefaultAzureCredential probes the Azure IMDS endpoint, which is unreachable
  // locally and hangs dev-server startup.
  return env.NODE_ENV !== 'development' && isRedisConfigured(env)
}

/**
 * True when the operator has opted into failing startup rather than running
 * with the degraded in-memory fallback. Set `PORTAL360_REQUIRE_REDIS=1`.
 */
export function isRedisRequired(env: NodeJS.ProcessEnv = process.env): boolean {
  const raw = env.PORTAL360_REQUIRE_REDIS?.trim().toLowerCase()
  return raw === '1' || raw === 'true'
}
