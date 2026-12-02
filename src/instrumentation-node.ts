/**
 * Node-only startup work, loaded by src/instrumentation.ts.
 *
 * Configures OpenTelemetry to send telemetry to Azure Application Insights.
 * Follows the Azure Core telemetry policy:
 *   https://azure.github.io/azure-sdk/general_azurecore.html#telemetry-policy
 *
 * Key behaviors:
 *  - Respects AZURE_TELEMETRY_DISABLED env var (per Azure Core spec)
 *  - Sets OTel resource attributes so App Insights shows meaningful service info
 *  - Enables Azure SDK and Node HTTP/HTTPS instrumentation
 *
 * References:
 * - https://nextjs.org/docs/app/building-your-application/optimizing/instrumentation
 * - https://learn.microsoft.com/en-us/azure/azure-monitor/app/opentelemetry-enable?tabs=nodejs
 */

export async function registerNode() {
  const isDev = process.env.NODE_ENV === 'development'
  const verboseDevLogs = process.env.ENABLE_API_LOGGING === 'true'

  // SECURITY: warn (or fail) when the token store and rate limiter are running
  // on their silent in-memory fallbacks, independently of optional telemetry.
  await checkRedisConfiguration()

  // COMPLIANCE: warn (or fail) when durable audit persistence is unavailable.
  // Same placement rationale as the Redis check above.
  await checkCosmosConfiguration()

  // In development, keep terminal output focused on real errors unless explicitly overridden.
  // SECURITY: do NOT silence console.warn or console.error — they carry security-relevant
  // signals (token-store misses, rate-limiter fallback, CSP violations).
  if (isDev && !verboseDevLogs) {
    const g = globalThis as typeof globalThis & { __portalConsoleFiltered?: boolean }
    if (!g.__portalConsoleFiltered) {
      g.__portalConsoleFiltered = true
      console.log = () => {}
      console.info = () => {}
      console.debug = () => {}
    }
  }

  await initializeTelemetry()

  // Optional work must not depend on whether telemetry initialized.
  scheduleTenantHealthRefresh()

  // Opt-in (PORTAL360_STORAGE_HEALTH_INTERVAL_MIN): logs backend status changes without anyone opening the admin page.
  const { scheduleStorageHealthChecks } = await import('./lib/storageHealth/scheduler')
  scheduleStorageHealthChecks()
}

async function initializeTelemetry(): Promise<void> {
  // Skip instrumentation in development mode to avoid Turbopack/OpenTelemetry conflicts
  if (process.env.NODE_ENV === 'development') {
    return
  }

  // Azure Core telemetry policy: respect AZURE_TELEMETRY_DISABLED
  if (process.env.AZURE_TELEMETRY_DISABLED === 'true') {
    console.log('[OpenTelemetry] Disabled via AZURE_TELEMETRY_DISABLED')
    return
  }

  const connectionString = process.env.APPLICATIONINSIGHTS_CONNECTION_STRING
  if (!connectionString) {
    console.warn('[OpenTelemetry] APPLICATIONINSIGHTS_CONNECTION_STRING not set — telemetry disabled')
    return
  }

  try {
    const { useAzureMonitor: initializeAzureMonitor } = await import('@azure/monitor-opentelemetry')
    const { resourceFromAttributes } = await import('@opentelemetry/resources')
    const { ATTR_SERVICE_NAME, ATTR_SERVICE_VERSION } = await import('@opentelemetry/semantic-conventions')

    const { resolveTelemetryRoleName } = await import('./lib/telemetryRoleName')

    // Keep the existing service identity unless the deployment sets its own role name.
    const APPLICATION_ID = resolveTelemetryRoleName(process.env.PORTAL360_TELEMETRY_ROLE_NAME, 'PowerPlatformPortal')
    const APP_VERSION = process.env.npm_package_version ?? '0.1.0'

    // OTel resource attributes — visible in App Insights as cloud_RoleName,
    // application_Version, and the Application Map node label.
    const resource = resourceFromAttributes({
      [ATTR_SERVICE_NAME]: APPLICATION_ID,
      [ATTR_SERVICE_VERSION]: APP_VERSION,
      // cloud.role maps to the App Insights "cloud role name" field
      'cloud.role': APPLICATION_ID,
      'cloud.roleInstance': process.env.WEBSITE_INSTANCE_ID ?? process.env.HOSTNAME ?? 'local',
      'deployment.environment': process.env.NODE_ENV ?? 'production',
    })

    initializeAzureMonitor({
      azureMonitorExporterOptions: { connectionString },
      resource,
      instrumentationOptions: {
        // Instrument Node HTTP/HTTPS requests.
        http: { enabled: true },
        // Instrument supported Azure SDK calls.
        azureSdk: { enabled: true },
      },
    })

    console.log(`[OpenTelemetry] Azure Monitor initialized — service=${APPLICATION_ID} v${APP_VERSION}`)
  } catch {
    // SDK errors can contain exporter configuration. Keep the failure signal,
    // but never log connection strings or raw upstream exception payloads.
    console.error('[OpenTelemetry] Failed to initialize; check the exporter configuration and package compatibility.')
  }
}

/**
 * Startup guard for the shared-state backends.
 *
 * `src/lib/tokenStore.ts` and `src/lib/rateLimiter.ts` both degrade silently to
 * a process-local in-memory Map when no Redis is configured. That is fine for a
 * single process, but on a multi-instance deployment it means OAuth/OBO tokens
 * are not shared across instances (users get spurious re-auth prompts or 401s)
 * and rate limits are enforced per-instance (the effective limit is multiplied
 * by the instance count).
 *
 * In production with no Redis config we log a prominent warning naming both
 * subsystems. Setting `PORTAL360_REQUIRE_REDIS=1` turns that into a hard
 * startup failure so a misconfigured deployment never serves traffic.
 */
async function checkRedisConfiguration(): Promise<void> {
  const { isRedisConfigured, isRedisRequired } = await import('./lib/redisConfig')

  if (isRedisConfigured()) return

  const required = isRedisRequired()
  const isProduction = process.env.NODE_ENV === 'production'

  // Explicit opt-in fails closed regardless of NODE_ENV; the automatic warning
  // is production-only because local dev intentionally skips Redis (the Azure
  // IMDS probe used by DefaultAzureCredential hangs outside Azure).
  if (!required && !isProduction) return

  const detail = [
    'No Redis configuration detected (set AZURE_REDIS_HOST + AZURE_REDIS_USE_ENTRA_ID=true, or REDIS_URL / AZURE_REDIS_CONNECTION_STRING).',
    'DEGRADED: token store (src/lib/tokenStore.ts) — OAuth/OBO tokens are held in process memory and are NOT shared across instances. A request routed to another instance will fail to find the session tokens.',
    'DEGRADED: rate limiter (src/lib/rateLimiter.ts) — limits are counted per process, so the effective limit is multiplied by the number of instances.',
    'Redis is REQUIRED for any multi-instance deployment. A single-instance deployment without Redis must enable App Service ARR affinity (Settings > Configuration > General settings > Session affinity: On).',
  ].join('\n  - ')

  if (required) {
    throw new Error(
      `PORTAL360_REQUIRE_REDIS=1 but Redis is not configured. Refusing to start.\n  - ${detail}`
    )
  }

  if (process.env.AZURE_REDIS_HOST && process.env.AZURE_REDIS_USE_ENTRA_ID !== 'true') {
    console.warn(
      '[redis][cfg] AZURE_REDIS_HOST is set but AZURE_REDIS_USE_ENTRA_ID is not "true" — Entra ID auth will not be used and the host is ignored.'
    )
  }

  console.warn(
    '='.repeat(80) +
      '\n[redis][cfg] WARNING: running with in-memory fallbacks — UNSAFE FOR MULTI-INSTANCE.\n  - ' +
      detail +
      '\n  Set PORTAL360_REQUIRE_REDIS=1 to make this a hard startup failure instead.\n' +
      '='.repeat(80)
  )
}

/**
 * COMPLIANCE: audit events are written to Cosmos DB, but `logSensitiveAction`
 * swallows write failures (it catches and `console.error`s) so the originating
 * request still succeeds. With no Cosmos endpoint the privileged action happens
 * and no durable record survives, which is a compliance gap rather than a
 * degraded-performance one. Surface it at boot instead of at audit time.
 */
async function checkCosmosConfiguration(): Promise<void> {
  const { isCosmosConfigured, isCosmosRequired } = await import('./lib/cosmosConfig')

  if (isCosmosConfigured()) return

  const required = isCosmosRequired()
  const isProduction = process.env.NODE_ENV === 'production'

  // Explicit opt-in fails closed regardless of NODE_ENV; the automatic warning
  // is production-only because local dev intentionally runs without Cosmos.
  if (!required && !isProduction) return

  const detail = [
    'No Cosmos DB configuration detected (set COSMOS_DB_ENDPOINT).',
    'NOT PERSISTED: security audit trail (src/lib/securityAudit.ts) — logSensitiveAction catches and logs write failures, so privileged actions still succeed but leave no durable audit record.',
    'NOT PERSISTED: scheduled jobs — the audit-log-ingest and kpi-snapshot WebJobs run to completion and write nothing.',
    'Durable audit storage is REQUIRED for any deployment with a compliance or retention obligation. See docs/DEPLOYMENT-CHECKLIST.md ("Scheduled jobs").',
  ].join('\n  - ')

  if (required) {
    throw new Error(
      `PORTAL360_REQUIRE_COSMOS=1 but Cosmos DB is not configured. Refusing to start.\n  - ${detail}`
    )
  }

  console.warn(
    '='.repeat(80) +
      '\n[cosmos][cfg] WARNING: audit events are NOT being durably persisted.\n  - ' +
      detail +
      '\n  Set PORTAL360_REQUIRE_COSMOS=1 to make this a hard startup failure instead.\n' +
      '='.repeat(80)
  )
}

function scheduleTenantHealthRefresh(): void {
  const configuredInterval = process.env.MULTITENANT_HEALTH_INTERVAL_MIN?.trim() ?? ''
  const intervalMin = Number(configuredInterval)
  if (!configuredInterval || intervalMin === 0) return
  // Node clamps overflowing timer delays to 1 ms. Reject them rather than
  // accidentally turning an opt-in health probe into a request flood.
  if (!/^\d+$/.test(configuredInterval) || !Number.isSafeInteger(intervalMin) || intervalMin > 35_791) {
    console.warn('[multi-tenant] In-process health scheduler disabled - MULTITENANT_HEALTH_INTERVAL_MIN must be a whole number from 1 to 35791, or 0 to disable.')
    return
  }

  const g = globalThis as typeof globalThis & { __portalHealthRefreshTimer?: NodeJS.Timeout }
  if (g.__portalHealthRefreshTimer) return // Already scheduled.

  const baseUrl =
    process.env.AUTH_URL ||
    process.env.NEXTAUTH_URL ||
    (process.env.WEBSITE_HOSTNAME ? `https://${process.env.WEBSITE_HOSTNAME}` : null)
  const cronSecret = process.env.PORTAL360_CRON_SECRET?.trim()

  if (!baseUrl || !cronSecret) {
    console.warn(
      '[multi-tenant] In-process health scheduler disabled — set AUTH_URL/NEXTAUTH_URL + PORTAL360_CRON_SECRET, or rely on an external cron.'
    )
    return
  }

  const url = `${baseUrl.replace(/\/$/, '')}/api/multi-tenant/health-refresh`
  const intervalMs = intervalMin * 60_000

  const run = async () => {
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'x-portal360-cron-secret': cronSecret },
        redirect: 'error',
      })
      if (!res.ok) {
        console.warn(`[multi-tenant] health-refresh returned ${res.status}`)
      }
    } catch {
      console.warn('[multi-tenant] health-refresh failed; check endpoint availability and scheduler configuration.')
    }
  }

  // Delay first run by 30s so the server is fully up.
  setTimeout(run, 30_000)
  g.__portalHealthRefreshTimer = setInterval(run, intervalMs)
  console.log(`[multi-tenant] Health refresh scheduled every ${intervalMin}m`)
}
