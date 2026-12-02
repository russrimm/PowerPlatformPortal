import { logger } from '@/lib/logger'

/**
 * Optional in-process periodic storage health check.
 *
 * Off by default. Set `PORTAL360_STORAGE_HEALTH_INTERVAL_MIN` to a whole number
 * of minutes (1 to 1440) to run a check on that interval. Its value is that a
 * backend that fails or recovers is logged (once per change) even when nobody
 * has the admin page open, so log-based alerting can see it.
 *
 * It follows the pattern of the existing tenant health timer in
 * `instrumentation-node.ts`: an in-process timer started from `register()`, no
 * new dependency and no external scheduler. It calls the health service
 * directly, so it needs no cron secret, no HTTP request and no extra auth
 * surface, and it goes through the same cache as on-demand checks.
 *
 * It does not run in local development, where Cosmos DB credential discovery
 * can stall on the unreachable Azure identity endpoint.
 */

export const STORAGE_HEALTH_INTERVAL_ENV = 'PORTAL360_STORAGE_HEALTH_INTERVAL_MIN'
const MAX_INTERVAL_MIN = 1_440
const FIRST_RUN_DELAY_MS = 30_000

declare global {
  var __portal360StorageHealthTimer: ReturnType<typeof setInterval> | undefined
}

export function parseStorageHealthInterval(raw: string | undefined): { minutes: number } | { error: string } | null {
  const value = raw?.trim() ?? ''
  if (!value || value === '0') return null
  if (!/^\d+$/.test(value)) return { error: 'not a whole number' }
  const minutes = Number(value)
  if (!Number.isSafeInteger(minutes) || minutes < 1 || minutes > MAX_INTERVAL_MIN) return { error: 'out of range' }
  return { minutes }
}

export function scheduleStorageHealthChecks(env: NodeJS.ProcessEnv = process.env): boolean {
  const parsed = parseStorageHealthInterval(env[STORAGE_HEALTH_INTERVAL_ENV])
  if (!parsed) return false
  if ('error' in parsed) {
    logger.warn(`[StorageHealth] Periodic check disabled: ${STORAGE_HEALTH_INTERVAL_ENV} must be a whole number of minutes from 1 to ${MAX_INTERVAL_MIN}, or 0 to disable.`)
    return false
  }
  if (env.NODE_ENV === 'development') return false
  if (globalThis.__portal360StorageHealthTimer) return true

  const run = async () => {
    try {
      const { getStorageHealth } = await import('./service')
      await getStorageHealth({ refresh: true })
    } catch {
      // The service reports every backend failure as a status. Nothing here may stop the timer.
      logger.warn('[StorageHealth] A periodic check failed unexpectedly.')
    }
  }

  const first = setTimeout(run, FIRST_RUN_DELAY_MS)
  first.unref?.()
  globalThis.__portal360StorageHealthTimer = setInterval(run, parsed.minutes * 60_000)
  globalThis.__portal360StorageHealthTimer.unref?.()
  logger.info(`[StorageHealth] Periodic check scheduled every ${parsed.minutes} minute(s).`)
  return true
}

/** Exposed for tests. */
export function _stopStorageHealthSchedulerForTests(): void {
  if (globalThis.__portal360StorageHealthTimer) clearInterval(globalThis.__portal360StorageHealthTimer)
  globalThis.__portal360StorageHealthTimer = undefined
}
