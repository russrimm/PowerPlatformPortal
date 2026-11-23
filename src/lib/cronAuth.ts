import crypto from 'crypto'

/**
 * Authenticates a scheduler (for example an Azure Container Apps job, a Logic
 * App, or a cron service) calling a background endpoint. The shared secret is
 * `PORTAL360_CRON_SECRET`, sent as `x-portal360-cron-secret` or as a Bearer
 * token. A browser never holds it, so a request that passes is not a user.
 *
 * Fails closed: with no secret configured, no request is treated as scheduled.
 */
export function isCronRequest(request: Request): boolean {
  const configured = process.env.PORTAL360_CRON_SECRET?.trim()
  if (!configured) return false

  const headerSecret = request.headers.get('x-portal360-cron-secret')?.trim()
  const auth = request.headers.get('authorization')?.trim()
  const bearer = auth?.toLowerCase().startsWith('bearer ') ? auth.slice(7).trim() : null
  const provided = headerSecret || bearer
  if (!provided) return false

  const expected = Buffer.from(configured)
  const actual = Buffer.from(provided)
  if (expected.length !== actual.length) return false
  return crypto.timingSafeEqual(expected, actual)
}
