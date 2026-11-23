/**
 * Minimal, dependency-free server-side logger.
 *
 * WHY THIS EXISTS
 * ---------------
 * Portal 360° server code used bare `console.log` for routine tracing, so every
 * debug line shipped to production. That costs log volume and pushes operational
 * detail (tenant ids, resource names, request shapes) into the App Service log
 * stream, which is readable by anyone with Reader on the site. Routing tracing
 * through this module makes `debug`/`info` suppressible in production while
 * leaving the security-relevant signal untouched.
 *
 * SECURITY INVARIANTS — do not "optimize" these away
 * --------------------------------------------------
 * 1. `warn` and `error` ALWAYS emit, in every environment, at every configured
 *    level. They carry security-relevant signals (token-store misses, rate
 *    limiter fallback, CSP violations) that `instrumentation.ts` deliberately
 *    refuses to silence. Only `debug` and `info` are ever suppressed.
 * 2. Never pass tokens, access/refresh/ID tokens, session identifiers, cookie
 *    values, `Authorization` headers, or secrets to any level. This module does
 *    not redact — it is a level filter, not a scrubber.
 * 3. This is NOT an audit sink. `logSensitiveAction*`, `logSecurityEvent`,
 *    `recordAuditEvent` and `logTokenIssued` write the audit trail and must keep
 *    their own transports, because a suppressed audit line is a missing one.
 *
 * TELEMETRY NOTE
 * --------------
 * `@azure/monitor-opentelemetry` (wired in `instrumentation.ts`) only ships
 * Bunyan and Winston log instrumentation, and neither is enabled by default.
 * There is no `console` log instrumentation, so console output never reached
 * Application Insights — it only ever went to stdout/stderr. This module keeps
 * that same transport on purpose; adding a bespoke App Insights client for logs
 * would be a second, unmanaged telemetry path.
 */

export type LogLevel = 'debug' | 'info' | 'warn' | 'error'

const LEVEL_RANK: Record<LogLevel, number> = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
}

const LOG_LEVELS = Object.keys(LEVEL_RANK) as LogLevel[]

/** Env var operators can set to restore detail while debugging an incident. */
export const LOG_LEVEL_ENV_VAR = 'PORTAL360_LOG_LEVEL'

function isLogLevel(value: string): value is LogLevel {
  return (LOG_LEVELS as string[]).includes(value)
}

/**
 * Resolve the active threshold.
 *
 * Read at call time rather than module load so an operator can flip the App
 * Service setting without a redeploy, and so tests can stub the environment.
 */
export function resolveLogLevel(): LogLevel {
  const configured = process.env[LOG_LEVEL_ENV_VAR]?.trim().toLowerCase()
  if (configured && isLogLevel(configured)) return configured

  // Default: quiet in production, verbose everywhere else. An invalid override
  // falls through to this rather than failing closed on `error`, so a typo in an
  // App Service setting can never hide a warning.
  return process.env.NODE_ENV === 'production' ? 'warn' : 'debug'
}

/**
 * Whether a level currently emits.
 *
 * `warn` and `error` short-circuit to `true` — see security invariant 1. The
 * configured level only ever gates `debug` and `info`.
 */
export function isLevelEnabled(level: LogLevel): boolean {
  if (level === 'warn' || level === 'error') return true
  return LEVEL_RANK[level] >= LEVEL_RANK[resolveLogLevel()]
}

export interface Logger {
  debug(...args: unknown[]): void
  info(...args: unknown[]): void
  warn(...args: unknown[]): void
  error(...args: unknown[]): void
}

function emit(level: LogLevel, scope: string | undefined, args: unknown[]): void {
  if (!isLevelEnabled(level)) return

  // `console.debug` is an alias of `console.log` in Node, but browsers hide it
  // behind a verbosity filter. Use `log` so server output is never dropped by a
  // transport we do not control.
  const sink = level === 'debug' ? console.log : console[level]
  if (scope) sink(scope, ...args)
  else sink(...args)
}

function build(scope?: string): Logger {
  return {
    debug: (...args: unknown[]) => emit('debug', scope, args),
    info: (...args: unknown[]) => emit('info', scope, args),
    warn: (...args: unknown[]) => emit('warn', scope, args),
    error: (...args: unknown[]) => emit('error', scope, args),
  }
}

/**
 * Scoped logger. The scope is prepended verbatim to every line, so pass the
 * bracketed tag the call site already used: `createLogger('[auth]')`.
 */
export function createLogger(scope: string): Logger {
  return build(scope)
}

/** Default unscoped logger. */
export const logger: Logger = build()
