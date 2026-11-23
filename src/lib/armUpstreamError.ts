/**
 * Build a client-safe error for a failed Azure Resource Manager response.
 *
 * ARM error bodies carry correlation IDs, resource paths, and principal details,
 * so the body is never forwarded. Only the ARM error `code` (for example
 * `AuthorizationFailed`) is kept, and only in the server-side error message that
 * `toClientError` logs; production responses carry the route's static fallback.
 *
 * The returned `status` preserves caller-actionable 4xx statuses. An upstream
 * 401 means ARM rejected an already-acquired delegated token, which is not the
 * same as a portal session or consent failure, so it and every 5xx are reported
 * as 502 rather than being mistaken for "sign in again".
 */
export interface ArmUpstreamError extends Error {
  status: number
  upstreamStatus: number
  upstreamCode?: string
}

const ARM_ERROR_CODE_RE = /^[A-Za-z0-9._-]{1,100}$/

export function mapArmUpstreamStatus(status: number): number {
  return status >= 400 && status < 500 && status !== 401 ? status : 502
}

export async function armUpstreamError(res: Response, operation: string): Promise<ArmUpstreamError> {
  let upstreamCode: string | undefined
  try {
    const body: unknown = await res.json()
    const code = (body as { error?: { code?: unknown } } | null)?.error?.code
    if (typeof code === 'string' && ARM_ERROR_CODE_RE.test(code)) upstreamCode = code
  } catch {
    // Non-JSON or empty body: the status alone is recorded.
  }

  const status = mapArmUpstreamStatus(res.status)
  const error = new Error(
    `ARM ${operation} failed with HTTP ${res.status}${upstreamCode ? ` (${upstreamCode})` : ''}`,
  ) as ArmUpstreamError
  error.name = 'ArmUpstreamError'
  error.status = status
  error.upstreamStatus = res.status
  if (upstreamCode) error.upstreamCode = upstreamCode
  return error
}
