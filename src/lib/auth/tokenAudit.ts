/**
 * Structured logging for token issuance.
 *
 * Every privileged token acquisition — delegated (OBO) or app-only
 * (client-credentials) — should call {@link logTokenIssued} so we can
 * track the **app-only-call ratio per route per day** and alert when a
 * route classified as user-triggered is silently using app-only tokens.
 *
 * This deliberately stays additive on top of `recordCall` in
 * `src/lib/diagnosticsStore.ts` (which records HTTP calls, not token
 * acquisitions). Keep payloads small — they are emitted via
 * `console.info` in JSON shape so structured log shippers (App Insights,
 * Datadog, etc.) can parse them.
 */

export type TokenType = 'delegated' | 'app-only'

export interface TokenIssuedLog {
  /** Stable schema version for downstream parsers. */
  v: 1
  ts: string
  tokenType: TokenType
  /** Resource the token is for (graph, arm, exchange, pp, dataverse, fabric, ...). */
  resource: string
  /** Scopes requested (so we can audit principle of least privilege). */
  scopes: string[]
  /** Best-effort UPN of the signed-in user (delegated only). */
  upn?: string
  /** Best-effort object id of the signed-in user (delegated only). */
  oid?: string
  /** App-only callers MUST set this to a short business reason. */
  reason?: string
  /** App-only callers SHOULD set the job id when running on a schedule. */
  jobId?: string
  /** When known, the route key (e.g. `/api/users/[id]/licenses`). */
  route?: string
  /** Whether the issuance failed; if false the rest of the record reflects a successful acquisition. */
  success: boolean
  /** Failure reason code, if any. */
  failureCode?: string
}

const ENABLED = process.env.PORTAL360_DISABLE_TOKEN_AUDIT_LOG !== '1'

export function logTokenIssued(entry: Omit<TokenIssuedLog, 'v' | 'ts'>): void {
  if (!ENABLED) return
  const record: TokenIssuedLog = { v: 1, ts: new Date().toISOString(), ...entry }
  // Single-line JSON so log shippers can pick it up structurally.
  // We avoid `console.log` so dev-console-filter (which mutes general stdout)
  // still surfaces auth-significant signals.
  // eslint-disable-next-line no-console
  console.info(`[token-audit] ${JSON.stringify(record)}`)
}

/**
 * Best-effort extraction of UPN/OID from a JWT **without verifying the
 * signature**.
 *
 * ⚠️  WARNING: The returned identity is UNTRUSTED. This function exists
 * solely to enrich `[token-audit]` log lines so an operator can correlate
 * tokens to users. It MUST NOT be used for authorization decisions, RBAC
 * checks, or anything that affects request behavior. Only call it on
 * tokens that have already been validated upstream by NextAuth or MSAL.
 */
export function extractIdentityFromJwt(token: string | undefined | null): {
  upn?: string
  oid?: string
} {
  if (!token || typeof token !== 'string') return {}
  try {
    const parts = token.split('.')
    if (parts.length !== 3) return {}
    const payload = JSON.parse(Buffer.from(parts[1], 'base64').toString()) as {
      upn?: string
      preferred_username?: string
      unique_name?: string
      oid?: string
    }
    const upn = payload.upn ?? payload.preferred_username ?? payload.unique_name
    return { upn, oid: payload.oid }
  } catch {
    return {}
  }
}
